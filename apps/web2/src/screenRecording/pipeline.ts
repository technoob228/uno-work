/**
 * After Stop (Loom Work): two independent steps, each with its own Retry.
 *
 * - **Save** — the video goes to Uno Drive `Recordings/`: staged on the chat's
 *   computer (chunked `projects.writeFile`, like chat uploads), moved into the
 *   Drive bucket (`files.cloud.copyToCloud` with removeSource), then a share
 *   link. Drive's free space is checked first.
 * - **Watch** — the small agent copy (5-minute parts) is staged too. One part:
 *   the daemon sends it to the gateway's `/video/describe` (speech + what was
 *   on screen). Several (a recording over 5 minutes, up to 60): the parts go
 *   to Uno Drive (`Recordings/.agent-<id>/`), the gateway reads them there
 *   (`/video/describe/drive`) and glues the answer; the parts are deleted after.
 *
 * The browser keeps the recording in memory until the card is sent or
 * removed, so a Retry never needs the person to record again.
 */
import type { ProjectUploadWriteInput } from "../projectUpload";
import { syncRawMediaToDrive, writeRawMediaLocal } from "../mediaCapture/rawMediaWriter";
import {
  type KeyFrameCandidate,
  type RecordingEvent,
  type TimelineEntry,
  clockSec,
  clicksForDescribe,
  keyFrameBudget,
  normalizeTimeline,
  pointingMoments,
  recordingEventsFile,
  recordingEventsName,
  selectKeyFrames,
} from "./agentView";
import type { StreamedRecording } from "./liveRecording";
import type { LiveKeyFrame } from "./recorder";
import { uploadFilesIntoDirectory } from "../projectUpload";
import { copyToMeetings, newMeetingId } from "./meetingCopy";
import {
  AGENT_COPY_MAX_BYTES,
  RECORDING_MAX_MS,
  agentPartsDrivePrefix,
  RECORDING_STAGING_DIR,
  driveSpaceProblem,
  extensionForMime,
} from "./recordingLogic";

export type StepStatus = "waiting" | "running" | "done" | "failed" | "skipped";

export interface SaveStep {
  readonly status: StepStatus;
  /** 0..1 of the save pipeline (local write first, then Uno Drive sync). */
  readonly progress: number;
  readonly error: string | null;
  /** Full-quality raw recording kept on disk (project `.uno/media/YYYY-MM/` or `~/Recordings/YYYY-MM/`). */
  readonly localPath: string | null;
  readonly inProject?: boolean;
  readonly driveKey: string | null;
  readonly shareUrl: string | null;
  /** When the share link stops working (Uno Drive's default: 7 days). */
  readonly shareExpiresAt?: string | null;
  /** Separate raw uncropped webcam track kept on disk alongside screen+camera recordings. */
  readonly cameraLocalPath?: string | null;
  readonly cameraDriveKey?: string | null;
  readonly cameraShareUrl?: string | null;
}

export interface WatchStep {
  readonly status: StepStatus;
  readonly error: string | null;
  readonly speech: string;
  readonly visual: string;
  /** Second by second (empty from an older daemon/gateway). */
  readonly timeline: ReadonlyArray<TimelineEntry>;
  /** The key frames that go with the message as pictures (selected, in order). */
  readonly frames: ReadonlyArray<LiveKeyFrame>;
  /** Stretches that couldn't be watched ("1:30–3:00") while the rest was. */
  readonly missed?: ReadonlyArray<string>;
}

export interface RecordingItem {
  readonly id: string;
  /** The chat (thread id) the card belongs to. */
  readonly threadKey: string;
  readonly environmentId: string;
  /** Active project cwd on the environment (if known) for `.uno/media/YYYY-MM/`. */
  readonly projectCwd?: string | null;
  /** Screen recording (default) or standalone camera-only recording. */
  readonly mode?: "screen" | "camera";
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly durationMs: number;
  readonly blob: Blob;
  readonly previewUrl: string;
  /** Separate uncropped raw webcam track when camera was enabled during screen capture. */
  readonly cameraBlob?: Blob | null;
  readonly cameraMimeType?: string | null;
  readonly cameraName?: string | null;
  /** The agent copy in self-contained parts (recorder.ts AGENT_PART_MS). */
  readonly agentParts: ReadonlyArray<{
    readonly blob: Blob;
    readonly durationMs: number;
    /** Where the part starts in the recording (absent from older recorders). */
    readonly startMs?: number;
  }>;
  readonly agentCopyMimeType: string | null;
  readonly hasVoice: boolean;
  /** The video frame's size (the event track's x/y are fractions of it). */
  readonly width: number;
  readonly height: number;
  /** Clicks, cursor moves and screen changes Work saw while recording. */
  readonly events: ReadonlyArray<RecordingEvent>;
  /** Pictures grabbed while recording (clicks, screen changes, the start). */
  readonly liveFrames: ReadonlyArray<LiveKeyFrame>;
  /** ISO-8601 timestamp when capture started. */
  readonly startedAtIso?: string;
  readonly createdAt: string;
  readonly save: SaveStep;
  readonly watch: WatchStep;
  /** The words were put into the box once (not again after the person edits). */
  readonly prefilled: boolean;
  /**
   * "With the agent": the recording goes to the bot by itself once watched
   * (homeRecording.ts recordingGoesNow). Cleared when it went or must wait.
   */
  readonly sendWhenReady?: boolean;
  /**
   * Also in Notetaker's library (`Meetings/<folder>`), once saved and watched:
   * undefined until tried, "" while writing, null when not there (no Notetaker).
   */
  readonly meetingFolder?: string | null;
  /** Sent while recording (liveRecording.ts): only the tail is left to save and watch. */
  readonly streamed?: StreamedRecording | null;
}

/** What the gateway says about a video (or a part of it). */
export interface DescribeAnswer {
  readonly speech: string;
  readonly visual: string;
  readonly timeline?: unknown;
}

export interface DriveInfo {
  readonly available: boolean;
  readonly message: string | null;
  readonly bucketId: number | null;
  readonly usedBytes: number;
  readonly quotaBytes: number;
}

export interface PipelineDeps {
  /** The computer's home folder, absolute (`/home/me`). */
  readonly homePath: () => Promise<string>;
  readonly writeFile: (input: ProjectUploadWriteInput) => Promise<unknown>;
  /** Optional text/file reader for checking git exclude metadata cleanly. */
  readonly readFile?: (input: {
    path: string;
    maxBytes?: number;
  }) => Promise<{ content: string; encoding: "utf8" | "base64" }>;
  readonly driveState: () => Promise<DriveInfo>;
  readonly copyToCloud: (input: {
    paths: string[];
    bucketId: number;
    prefix: string;
    removeSource: boolean;
  }) => Promise<{ files: number; skipped: ReadonlyArray<{ name: string; reason: string }> }>;
  readonly shareCreate: (input: {
    key: string;
    expiresInHours?: number;
  }) => Promise<{ url: string | null; expiresAt?: string | null }>;
  readonly describe: (input: {
    path?: string;
    driveParts?: Array<{ key: string; durationSec: number }>;
    mimeType: string;
    durationSec: number;
    /** Second by second, with where the cursor is (the gateway's timeline mode). */
    mode?: "timeline";
    /** Clicks Work saw (seconds from the start, x/y fractions of the frame). */
    events?: Array<{ t: number; kind: "click"; x?: number; y?: number }>;
  }) => Promise<DescribeAnswer>;
  /**
   * Pictures of the video at the given moments (ms), ≤ maxWidth wide —
   * the browser seeks its own copy. Absent: only the live key frames.
   */
  readonly grabFrames?: (
    blob: Blob,
    timesMs: number[],
    maxWidth: number,
  ) => Promise<Array<{ t: number; blob: Blob; width: number; height: number }>>;
  readonly removePaths: (paths: string[]) => Promise<unknown>;
  /** Deletes a key or a folder prefix ("…/") from a bucket. */
  readonly deleteCloud: (input: { bucketId: number; key: string }) => Promise<unknown>;
  /**
   * A file's size on the computer (absolute path), null when it can't be told.
   * Absent: the video isn't written while recording, only after Done.
   */
  readonly fileSize?: (path: string) => Promise<number | null>;
  /** Whether a folder exists on the computer (absolute path). Absent: no Notetaker copy. */
  readonly folderExists?: (path: string) => Promise<boolean>;
}

export const INITIAL_SAVE: SaveStep = {
  status: "waiting",
  progress: 0,
  error: null,
  localPath: null,
  driveKey: null,
  shareUrl: null,
};

export const INITIAL_WATCH: WatchStep = {
  status: "waiting",
  error: null,
  speech: "",
  visual: "",
  timeline: [],
  frames: [],
};

function errorText(error: unknown, fallback: string): string {
  if (error instanceof DOMException && error.name === "AbortError") return "Stopped.";
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  if (typeof error === "object" && error && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message.trim()) return message.trim();
  }
  return fallback;
}

function joinPath(base: string, rel: string): string {
  return `${base.replace(/\/+$/, "")}/${rel}`;
}

async function stageBlob(
  deps: PipelineDeps,
  home: string,
  relativePath: string,
  blob: Blob,
  onProgress: (fraction: number) => void,
  signal?: AbortSignal,
): Promise<string> {
  const result = await uploadFilesIntoDirectory(
    { writeFile: deps.writeFile },
    {
      targetDir: home,
      files: [{ relativePath, size: blob.size, blob }],
      filterIgnored: false,
      onProgress: (progress) =>
        onProgress(progress.totalBytes > 0 ? progress.sentBytes / progress.totalBytes : 1),
      ...(signal ? { signal } : {}),
    },
  );
  if (result.uploadedFiles !== 1) throw new Error("Couldn't copy the recording to the computer.");
  return joinPath(home, relativePath);
}

export function stagingRelativeDir(itemId: string): string {
  return `${RECORDING_STAGING_DIR}/${itemId}`;
}

/**
 * Save: writes the full-quality recording (+ `.events.json` + optional raw
 * camera track) locally first into `<projectCwd>/.uno/media/YYYY-MM/` (or
 * `~/Recordings/YYYY-MM/`), keeping the local copy on disk (`removeSource:
 * false`), then syncs to Uno Drive (`Recordings/YYYY-MM/`) and creates a link.
 */
export async function runSave(
  item: RecordingItem,
  deps: PipelineDeps,
  patch: (save: Partial<SaveStep>) => void,
  signal?: AbortSignal,
): Promise<void> {
  patch({ status: "running", progress: 0, error: null });
  let localPath: string | null = item.save.localPath;
  let inProject = item.save.inProject ?? false;
  let cameraLocalPath: string | null = item.save.cameraLocalPath ?? null;
  try {
    const rawDate = new Date(item.startedAtIso ?? item.createdAt);
    const recordingDate = Number.isNaN(rawDate.getTime()) ? new Date() : rawDate;

    // 1. Write full-quality recording locally first so localPath is guaranteed even if Drive is offline.
    //    Sent while recording: it is already there unless a byte is missing.
    const streamedMain = item.streamed
      ? await item.streamed.savedMain(item.blob.size).catch(() => null)
      : null;
    const mainLocal = streamedMain ?? await writeRawMediaLocal(deps, {
      blob: item.blob,
      fileName: item.name,
      projectCwd: item.projectCwd,
      date: recordingDate,
      onProgress: (fraction) => patch({ progress: Math.min(0.75, fraction * 0.75) }),
      ...(signal ? { signal } : {}),
    });
    localPath = mainLocal.localPath;
    inProject = mainLocal.inProject;
    patch({ localPath, inProject, progress: 0.78 });

    // 2. Write the click/cursor event track next to the video locally (best effort).
    let eventsLocal: { readonly path: string; readonly blob: Blob; readonly name: string } | null =
      null;
    if (item.events.length > 0) {
      try {
        const eventsName = recordingEventsName(item.name);
        const json = JSON.stringify(
          recordingEventsFile({
            videoName: item.name,
            width: item.width,
            height: item.height,
            durationMs: item.durationMs,
            events: item.events,
          }),
        );
        const eventsBlob = new Blob([json], { type: "application/json" });
        const written = await writeRawMediaLocal(deps, {
          blob: eventsBlob,
          fileName: eventsName,
          projectCwd: item.projectCwd,
          date: recordingDate,
          ...(signal ? { signal } : {}),
        });
        eventsLocal = { path: written.localPath, blob: eventsBlob, name: eventsName };
      } catch {
        eventsLocal = null;
      }
    }

    // 3. Write standalone raw uncropped camera track next to the video locally (best effort).
    let cameraLocal: { readonly path: string; readonly blob: Blob; readonly name: string } | null =
      null;
    if (item.cameraBlob && item.cameraBlob.size > 0 && item.cameraName) {
      try {
        const cameraBlob = item.cameraBlob;
        const streamedCam = item.streamed
          ? await item.streamed.savedCamera(cameraBlob.size).catch(() => null)
          : null;
        const writtenCam = streamedCam ?? await writeRawMediaLocal(deps, {
          blob: item.cameraBlob,
          fileName: item.cameraName,
          projectCwd: item.projectCwd,
          date: recordingDate,
          ...(signal ? { signal } : {}),
        });
        cameraLocal = {
          path: writtenCam.localPath,
          blob: item.cameraBlob,
          name: item.cameraName,
        };
        cameraLocalPath = writtenCam.localPath;
        patch({ cameraLocalPath, progress: 0.86 });
      } catch {
        cameraLocal = null;
      }
    }

    // 4. Sync main recording to Uno Drive keeping the local copy on disk (`removeSource: false`).
    const mainDrive = await syncRawMediaToDrive(deps, {
      localPath: mainLocal.localPath,
      fileName: item.name,
      sizeBytes: item.sizeBytes,
      blob: item.blob,
      homePath: mainLocal.homePath,
      drivePrefix: mainLocal.drivePrefix,
      createShareLink: true,
      ...(signal ? { signal } : {}),
    });
    if (mainDrive.error || !mainDrive.driveKey) {
      patch({
        status: "failed",
        localPath,
        inProject,
        cameraLocalPath,
        error: mainDrive.error ?? "Couldn't save the recording to Uno Drive.",
      });
      return;
    }

    patch({ progress: 0.94, driveKey: mainDrive.driveKey });

    // 5. Sync `.events.json` and raw camera track to Uno Drive (best effort, keep local copies).
    if (eventsLocal) {
      await syncRawMediaToDrive(deps, {
        localPath: eventsLocal.path,
        fileName: eventsLocal.name,
        sizeBytes: eventsLocal.blob.size,
        blob: eventsLocal.blob,
        homePath: mainLocal.homePath,
        drivePrefix: mainLocal.drivePrefix,
        createShareLink: false,
        ...(signal ? { signal } : {}),
      }).catch(() => undefined);
    }

    let cameraDriveKey: string | null = null;
    let cameraShareUrl: string | null = null;
    if (cameraLocal) {
      const camDrive = await syncRawMediaToDrive(deps, {
        localPath: cameraLocal.path,
        fileName: cameraLocal.name,
        sizeBytes: cameraLocal.blob.size,
        blob: cameraLocal.blob,
        homePath: mainLocal.homePath,
        drivePrefix: mainLocal.drivePrefix,
        createShareLink: true,
        ...(signal ? { signal } : {}),
      }).catch(() => null);
      if (camDrive?.driveKey) {
        cameraDriveKey = camDrive.driveKey;
        cameraShareUrl = camDrive.shareUrl;
      }
    }

    patch({
      status: "done",
      progress: 1,
      localPath,
      inProject,
      driveKey: mainDrive.driveKey,
      shareUrl: mainDrive.shareUrl,
      shareExpiresAt: mainDrive.shareExpiresAt,
      cameraLocalPath,
      cameraDriveKey,
      cameraShareUrl,
      error: null,
    });
  } catch (error) {
    patch({
      status: "failed",
      localPath,
      inProject,
      cameraLocalPath,
      error: errorText(error, "Couldn't save the recording."),
    });
  }
}

/**
 * What the agent watches: its small copy, or — when this browser made none —
 * the recording itself if it's small enough (a short one usually is).
 */
function watchParts(
  item: Pick<RecordingItem, "agentParts" | "durationMs" | "blob">,
): ReadonlyArray<{ readonly blob: Blob; readonly durationMs: number }> {
  if (item.agentParts.length > 0) return item.agentParts;
  return item.blob.size > 0 && item.blob.size <= AGENT_COPY_MAX_BYTES
    ? [{ blob: item.blob, durationMs: item.durationMs }]
    : [];
}

/** Why the agent copy can't be watched, or null. */
export function watchSkipReason(
  item: Pick<RecordingItem, "agentParts" | "durationMs" | "blob">,
): string | null {
  if (watchParts(item).length === 0) {
    return "This browser couldn't make the small copy the agent watches.";
  }
  if (watchParts(item).some((part) => part.blob.size > AGENT_COPY_MAX_BYTES)) {
    return "The recording is too big for the agent to watch.";
  }
  if (item.durationMs > RECORDING_MAX_MS + 5_000) {
    return "Recordings up to 60 minutes can be watched.";
  }
  return null;
}

const pad2 = (n: number) => String(n).padStart(2, "0");

function timelineRequest(item: RecordingItem): {
  mode: "timeline";
  events?: Array<{ t: number; kind: "click"; x?: number; y?: number }>;
} {
  const clicks = clicksForDescribe(item.events);
  return clicks.length > 0 ? { mode: "timeline", events: clicks } : { mode: "timeline" };
}

/**
 * The key frames for the message: the live ones (clicks, screen changes, the
 * start) and the moments the person points with words (from the timeline,
 * grabbed from the video now) — a few, by priority (agentView.ts).
 */
export async function pickKeyFrames(
  item: RecordingItem,
  deps: PipelineDeps,
  timeline: ReadonlyArray<TimelineEntry>,
): Promise<LiveKeyFrame[]> {
  type Candidate = KeyFrameCandidate & { frame?: LiveKeyFrame };
  const candidates: Candidate[] = item.liveFrames.map((frame) => ({
    t: frame.t,
    reason: frame.reason,
    frame,
  }));
  for (const seconds of pointingMoments(timeline)) {
    const t = Math.round(seconds * 1000);
    if (t <= item.durationMs) candidates.push({ t, reason: "pointing" });
  }
  const selected = selectKeyFrames(candidates, keyFrameBudget(item.durationMs));
  const toGrab = selected.filter((candidate) => !candidate.frame).map((candidate) => candidate.t);
  const grabbed = new Map<number, LiveKeyFrame>();
  if (toGrab.length > 0 && deps.grabFrames) {
    try {
      for (const shot of await deps.grabFrames(item.blob, toGrab, 1280)) {
        grabbed.set(shot.t, { ...shot, reason: "pointing" });
      }
    } catch {
      // The pictures of the pointing moments are a bonus; the timeline stays.
    }
  }
  const used = new Set<LiveKeyFrame>();
  const out: LiveKeyFrame[] = [];
  for (const candidate of selected) {
    let frame = candidate.frame ?? grabbed.get(candidate.t) ?? null;
    if (!frame) {
      // No picture of that moment: the live one taken within the same moment, if any.
      frame =
        item.liveFrames
          .filter((live) => Math.abs(live.t - candidate.t) < 1500 && !used.has(live))
          .toSorted((a, b) => Math.abs(a.t - candidate.t) - Math.abs(b.t - candidate.t))[0] ?? null;
    }
    if (frame && !used.has(frame)) {
      used.add(frame);
      out.push(frame);
    }
  }
  return out;
}

async function watched(
  item: RecordingItem,
  deps: PipelineDeps,
  result: DescribeAnswer,
): Promise<Partial<WatchStep>> {
  const timeline = normalizeTimeline(result.timeline);
  const frames = await pickKeyFrames(item, deps, timeline);
  return {
    status: "done",
    speech: result.speech,
    visual: result.visual,
    timeline,
    frames,
    error: null,
  };
}

/** Watch: the agent copy → speech + what was on screen. */
export async function runWatch(
  item: RecordingItem,
  deps: PipelineDeps,
  patch: (watch: Partial<WatchStep>) => void,
  signal?: AbortSignal,
): Promise<void> {
  const skip = watchSkipReason(item);
  if (skip) {
    patch({ status: "skipped", error: skip, frames: await pickKeyFrames(item, deps, []) });
    return;
  }
  patch({ status: "running", error: null });
  // A hiccup (the computer busy, the network) shouldn't leave the agent deaf:
  // one more try before the card says it failed.
  for (let attempt = 0; ; attempt += 1) {
    try {
      patch(await watchOnce(item, deps, signal));
      return;
    } catch (error) {
      if (attempt >= 1 || signal?.aborted) {
        patch({
          status: "failed",
          error: errorText(error, "The agent couldn't watch the recording."),
          // Nobody described it, but the pictures taken while recording are here: they still go.
          frames: await pickKeyFrames(item, deps, []),
        });
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, WATCH_RETRY_MS));
    }
  }
}

const WATCH_RETRY_MS = 2_000;

/** Clicks of one part, with times from the part's start. */
function partEvents(
  events: ReadonlyArray<RecordingEvent>,
  startMs: number,
  endMs: number,
): RecordingEvent[] {
  return events
    .filter((event) => event.t >= startMs && event.t < endMs)
    .map((event) => ({ ...event, t: event.t - startMs }));
}

/**
 * One part of the agent copy watched on its own (sending while recording):
 * staged on the computer, described, the staged file removed. One more try
 * after a hiccup.
 */
export async function describePart(
  deps: PipelineDeps,
  part: {
    readonly itemId: string;
    readonly blob: Blob;
    readonly mimeType: string;
    readonly startMs: number;
    readonly durationMs: number;
    /** Clicks and moves, times from the recording's start. */
    readonly events: ReadonlyArray<RecordingEvent>;
  },
  signal?: AbortSignal,
  attempts = 2,
): Promise<DescribeAnswer> {
  const clicks = clicksForDescribe(
    partEvents(part.events, part.startMs, part.startMs + part.durationMs),
  );
  for (let attempt = 0; ; attempt += 1) {
    let staged: string | null = null;
    try {
      signal?.throwIfAborted();
      const home = await deps.homePath();
      staged = await stageBlob(
        deps,
        home,
        `${stagingRelativeDir(part.itemId)}/live/part-${part.startMs}.${extensionForMime(part.mimeType)}`,
        part.blob,
        () => undefined,
        signal,
      );
      signal?.throwIfAborted();
      return await deps.describe({
        path: staged,
        mimeType: part.mimeType,
        durationSec: Math.max(1, Math.round(part.durationMs / 1000)),
        mode: "timeline",
        ...(clicks.length > 0 ? { events: clicks } : {}),
      });
    } catch (error) {
      if (attempt + 1 >= attempts || signal?.aborted) throw error;
      await new Promise((resolve) => setTimeout(resolve, WATCH_RETRY_MS));
    } finally {
      if (staged) await deps.removePaths([staged]).catch(() => undefined);
    }
  }
}

/** A tail this short has nothing in it to miss: Done a second after a part was cut. */
const SHORT_PART_MS = 3_000;

/**
 * What stands in the answer for a part nobody could watch, so the agent doesn't
 * guess. Not in `speech`: those are the person's words, they go into their box.
 */
function missingPart(span: string): DescribeAnswer {
  const note = `[${span} couldn't be watched or heard: ask the person, or look at the frames]`;
  return { speech: "", visual: note, timeline: [{ t: 0, see: note }] };
}

/** The parts' answers as one: words and pictures in order, the timeline on the recording's clock. */
export function glueAnswers(
  parts: ReadonlyArray<{ readonly startMs: number; readonly answer: DescribeAnswer }>,
): DescribeAnswer {
  const ordered = parts.toSorted((a, b) => a.startMs - b.startMs);
  return {
    speech: ordered
      .map((part) => part.answer.speech.trim())
      .filter(Boolean)
      .join(" "),
    visual: ordered
      .map((part) => part.answer.visual.trim())
      .filter(Boolean)
      .join("\n\n"),
    timeline: ordered.flatMap((part) =>
      normalizeTimeline(part.answer.timeline).map((entry) => ({
        ...entry,
        t: Math.round((entry.t + part.startMs / 1000) * 10) / 10,
      })),
    ),
  };
}

/**
 * A recording sent while it went on: the parts watched already are taken as
 * they are, the rest (the tail, any that failed) are watched now, each alone.
 * One part that can't be watched doesn't take the others with it: its place is
 * marked. Only when nothing at all was watched does the whole step fail.
 */
async function watchStreamed(
  item: RecordingItem,
  streamed: StreamedRecording,
  deps: PipelineDeps,
  signal?: AbortSignal,
): Promise<Partial<WatchStep>> {
  const mime = item.agentCopyMimeType ?? item.mimeType;
  let clock = 0;
  const parts = item.agentParts.map((part) => {
    const startMs = part.startMs ?? clock;
    clock = startMs + part.durationMs;
    return { ...part, startMs };
  });
  const isShort = (part: { readonly durationMs: number }) => part.durationMs < SHORT_PART_MS;
  const results = await Promise.allSettled(
    parts.map(
      async (part) =>
        (await streamed.watchedPart(part.startMs)) ??
        (await describePart(
          deps,
          { itemId: item.id, mimeType: mime, events: item.events, ...part },
          signal,
          isShort(part) ? 1 : 2,
        )),
    ),
  );
  signal?.throwIfAborted();
  const failure = results.find((result) => result.status === "rejected");
  if (failure && !results.some((result) => result.status === "fulfilled")) throw failure.reason;
  const missed: string[] = [];
  const answers = parts.flatMap((part, index) => {
    const result = results[index]!;
    if (result.status === "fulfilled") return { startMs: part.startMs, answer: result.value };
    if (isShort(part)) return [];
    const span = `${clockSec(part.startMs / 1000)}–${clockSec((part.startMs + part.durationMs) / 1000)}`;
    missed.push(span);
    return { startMs: part.startMs, answer: missingPart(span) };
  });
  return { ...(await watched(item, deps, glueAnswers(answers))), missed };
}

async function watchOnce(
  item: RecordingItem,
  deps: PipelineDeps,
  signal?: AbortSignal,
): Promise<Partial<WatchStep>> {
  const parts = watchParts(item);
  if (item.streamed && item.agentParts.length > 1) {
    return await watchStreamed(item, item.streamed, deps, signal);
  }
  const mime =
    item.agentParts.length > 0 ? (item.agentCopyMimeType ?? item.mimeType) : item.mimeType;
  const ext = extensionForMime(mime);
  const staged: string[] = [];
  let driveFolder: { bucketId: number; key: string } | null = null;
  try {
    const home = await deps.homePath();
    if (parts.length === 1) {
      const part = parts[0]!;
      const path = await stageBlob(
        deps,
        home,
        `${stagingRelativeDir(item.id)}/agent-copy.${ext}`,
        part.blob,
        () => undefined,
        signal,
      );
      staged.push(path);
      const result = await deps.describe({
        path,
        mimeType: mime,
        durationSec: Math.max(1, Math.round(item.durationMs / 1000)),
        ...timelineRequest(item),
      });
      return await watched(item, deps, result);
    }
    // A long recording: its parts through Uno Drive.
    const drive = await deps.driveState();
    const partsBytes = parts.reduce((sum, part) => sum + part.blob.size, 0);
    const problem = driveSpaceProblem(drive, partsBytes);
    if (problem) throw new Error(`The agent watches long recordings through Uno Drive. ${problem}`);
    if (drive.bucketId === null)
      throw new Error("Uno Drive isn't ready yet. Try again in a minute.");
    const names = parts.map((_, index) => `part-${pad2(index + 1)}.${ext}`);
    for (const [index, part] of parts.entries()) {
      staged.push(
        await stageBlob(
          deps,
          home,
          `${stagingRelativeDir(item.id)}/agent/${names[index]}`,
          part.blob,
          () => undefined,
          signal,
        ),
      );
    }
    const prefix = agentPartsDrivePrefix(item.id);
    driveFolder = { bucketId: drive.bucketId, key: prefix };
    const copied = await deps.copyToCloud({
      paths: [...staged],
      bucketId: drive.bucketId,
      prefix,
      removeSource: true,
    });
    staged.length = 0;
    if (copied.files < parts.length) {
      throw new Error("Uno Drive didn't take the parts the agent watches.");
    }
    const result = await deps.describe({
      driveParts: parts.map((part, index) => ({
        key: `${prefix}${names[index]}`,
        durationSec: Math.max(1, Math.round(part.durationMs / 1000)),
      })),
      mimeType: mime,
      durationSec: Math.max(1, Math.round(item.durationMs / 1000)),
      ...timelineRequest(item),
    });
    return await watched(item, deps, result);
  } finally {
    if (staged.length > 0) await deps.removePaths(staged).catch(() => undefined);
    if (driveFolder) await deps.deleteCloud(driveFolder).catch(() => undefined);
  }
}

/** Both steps side by side; the staging folder is removed after both. */
export async function runPipeline(
  item: RecordingItem,
  deps: PipelineDeps,
  patch: (update: { save?: Partial<SaveStep>; watch?: Partial<WatchStep> }) => void,
  signal?: AbortSignal,
): Promise<void> {
  await Promise.all([
    runSave(item, deps, (save) => patch({ save }), signal),
    runWatch(item, deps, (watch) => patch({ watch }), signal),
  ]);
  await cleanupStaging(item, deps);
}

/**
 * Notetaker's library: the saved and watched recording as a meeting folder in
 * `~/Meetings` (meetingCopy.ts). Null when Notetaker isn't on the computer,
 * there was nothing to write notes from, or it failed — never an error: the
 * recording is already in Drive.
 */
export async function fileRecordingMeeting(
  item: RecordingItem,
  deps: PipelineDeps,
  newMeetingIdFn: () => string = newMeetingId,
): Promise<string | null> {
  const folderExists = deps.folderExists;
  if (!folderExists || item.save.status !== "done" || !item.save.driveKey) return null;
  if (item.watch.status !== "done") return null;
  try {
    return await copyToMeetings(
      {
        id: newMeetingIdFn(),
        createdAt: new Date(item.createdAt),
        durationMs: item.durationMs,
        width: item.width,
        height: item.height,
        driveKey: item.save.driveKey,
        shareUrl: item.save.shareUrl,
        shareExpiresAt: item.save.shareExpiresAt ?? null,
        speech: item.watch.speech,
        visual: item.watch.visual,
        timeline: item.watch.timeline,
      },
      { homePath: deps.homePath, folderExists, writeFile: deps.writeFile },
    );
  } catch {
    return null;
  }
}

export async function cleanupStaging(item: Pick<RecordingItem, "id">, deps: PipelineDeps) {
  try {
    const home = await deps.homePath();
    await deps.removePaths([joinPath(home, stagingRelativeDir(item.id))]);
  } catch {
    // best effort: an empty hidden folder is harmless
  }
}

/** The card can go with the message once local save succeeded (Drive never blocks) and watched or skipped. */
export function recordingReadiness(item: RecordingItem): {
  readonly ready: boolean;
  readonly busy: boolean;
  readonly blocking: string | null;
} {
  const localSaved = item.save.localPath !== null;
  const saveBusy =
    (item.save.status === "running" || item.save.status === "waiting") && !localSaved;
  const watchBusy = item.watch.status === "running" || item.watch.status === "waiting";
  const busy = saveBusy || watchBusy;
  if (busy) {
    return {
      ready: false,
      busy: true,
      blocking: watchBusy
        ? "Wait until the agent has watched the recording."
        : "Wait until the recording is saved to Uno Drive.",
    };
  }
  if (item.save.status === "failed" && !localSaved && item.watch.status !== "done") {
    return {
      ready: false,
      busy: false,
      blocking: "The recording wasn't saved or watched. Retry, or remove it.",
    };
  }
  return { ready: true, busy: false, blocking: null };
}
