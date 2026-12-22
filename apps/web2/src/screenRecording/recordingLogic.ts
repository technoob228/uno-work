/**
 * Loom Work (28.10, Misha): one button in the composer records the screen
 * (a whole screen, a window or a browser tab), the voice and — if wanted — the
 * camera in a circle in the corner. The video goes to Uno Drive
 * (`Recordings/`), the agent watches it (speech + what was on screen) and
 * gets it as a task: "do what I showed and said".
 *
 * This file is the pure part: names, limits, error wording, the block the
 * message carries for the agent and its parsing back for the chat.
 */

import {
  type KeyFrameCandidate,
  type TimelineEntry,
  formatTimeline,
  keyFrameLegend,
} from "./agentView";

/**
 * A recording stops at 60 minutes (Misha 28.10: longer than 10 right away;
 * the gateway's /video/describe/drive takes up to 60). Watching is billed
 * like dictation, ~$0.0025 a minute upstream — $0.15 for a full hour.
 */
export const RECORDING_MAX_MS = 60 * 60 * 1000;
/** A minute before the limit the bar says so. */
export const RECORDING_WARN_MS = RECORDING_MAX_MS - 60 * 1000;
/** Each part of the agent copy must fit the gateway's 25 MB. */
export const AGENT_COPY_MAX_BYTES = 25 * 1024 * 1024;
/** Where the agent copy's parts wait in Drive while the gateway reads them. */
export function agentPartsDrivePrefix(itemId: string): string {
  return `${RECORDINGS_FOLDER}.agent-${itemId}/`;
}
export const RECORDINGS_FOLDER = "Recordings/";
/** Where the browser stages the files on the computer before Drive takes them. */
export const RECORDING_STAGING_DIR = ".uno-recordings";

export type CaptureSource = "screen" | "window" | "tab" | "camera";

export interface RecordingOptions {
  readonly source: CaptureSource;
  readonly camera: boolean;
  readonly microphone: boolean;
  /**
   * When recording the screen with camera enabled, also capture an uncropped
   * standalone raw webcam track alongside the composited bubble video.
   * Defaults to true.
   */
  readonly separateCameraTrack?: boolean;
  /**
   * Save the file and let the agent watch it while the recording is still
   * going, so only the tail is left after Done. Off: everything after Done.
   */
  readonly sendWhileRecording?: boolean;
}

export const DEFAULT_RECORDING_OPTIONS: RecordingOptions = {
  source: "screen",
  camera: true,
  microphone: true,
  separateCameraTrack: true,
  sendWhileRecording: true,
};

/**
 * WebM first where it records (Chrome, Edge, Firefox): MediaRecorder's MP4
 * leans on a platform H.264 encoder, and where there is none (headless,
 * some Linux/VMs) it writes a header and no frames — silently. Safari records
 * only MP4. (A share link playing everywhere is a server-side MP4 copy later.)
 */
export const RECORDER_MIME_CANDIDATES = [
  "video/webm;codecs=vp9,opus",
  "video/webm;codecs=vp8,opus",
  "video/webm",
  "video/mp4;codecs=avc1.42E01F,mp4a.40.2",
  "video/mp4;codecs=avc1,opus",
  "video/mp4",
] as const;

export function pickRecorderMimeType(isTypeSupported: (type: string) => boolean): string | null {
  for (const candidate of RECORDER_MIME_CANDIDATES) {
    try {
      if (isTypeSupported(candidate)) return candidate;
    } catch {
      // Some engines throw on codec strings they don't parse.
    }
  }
  return null;
}

/** `video/mp4;codecs=…` → `video/mp4`. */
export function baseMimeType(mimeType: string): string {
  return (mimeType.split(";")[0] ?? mimeType).trim() || "video/webm";
}

export function extensionForMime(mimeType: string): "mp4" | "webm" {
  return baseMimeType(mimeType) === "video/mp4" ? "mp4" : "webm";
}

const pad = (value: number) => String(value).padStart(2, "0");

/** "Screen recording 2026-10-28 at 14.05.32.mp4" (or "Camera recording …" for camera-only). */
export function recordingFileName(
  date: Date,
  mimeType: string,
  mode: "screen" | "camera" = "screen",
): string {
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const time = `${pad(date.getHours())}.${pad(date.getMinutes())}.${pad(date.getSeconds())}`;
  const prefix = mode === "camera" ? "Camera recording" : "Screen recording";
  return `${prefix} ${day} at ${time}.${extensionForMime(mimeType)}`;
}

/** Standalone raw webcam track filename: `camera-2026-12-16-20-15-05.webm`. */
export function cameraTrackFileName(date: Date, mimeType: string): string {
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const time = `${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
  return `camera-${day}-${time}.${extensionForMime(mimeType)}`;
}

/** The recording's key in Uno Drive (optional YYYY-MM subfolder). */
export function recordingDriveKey(name: string, yearMonth?: string): string {
  return yearMonth ? `${RECORDINGS_FOLDER}${yearMonth}/${name}` : `${RECORDINGS_FOLDER}${name}`;
}

/** "0:07", "4:05", "1:02:03". */
export function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/**
 * What getDisplayMedia is asked for. The browser's own picker decides; the
 * hint only opens it on the right tab of the picker (Chrome) — "window" and
 * "tab" are not promises.
 */
export function displayMediaOptions(options: RecordingOptions): DisplayMediaStreamOptions {
  const displaySurface =
    options.source === "tab" ? "browser" : options.source === "window" ? "window" : "monitor";
  return {
    video: { displaySurface, frameRate: { ideal: 30, max: 30 } } as MediaTrackConstraints,
    // Tab/system sound when the browser offers it (Chrome: tabs, Windows: screen).
    audio: true,
    // Chrome-only hints; other browsers ignore unknown members.
    ...({
      selfBrowserSurface: "include",
      surfaceSwitching: "include",
      systemAudio: "include",
      monitorTypeSurfaces: "include",
    } as Record<string, string>),
  };
}

export type CaptureErrorKind = "cancelled" | "denied" | "unsupported" | "busy" | "failed";

export interface CaptureProblem {
  readonly kind: CaptureErrorKind;
  /** For the person; null when there is nothing to say (they closed the picker). */
  readonly message: string | null;
}

/**
 * getDisplayMedia / getUserMedia errors in words. Closing the picker is
 * `NotAllowedError` too — Chrome says "Permission denied by system" only when
 * macOS itself blocks screen recording.
 */
export function describeCaptureError(
  error: unknown,
  what: "screen" | "camera" | "microphone",
  platform: { readonly mac: boolean; readonly desktopApp: boolean } = {
    mac: false,
    desktopApp: false,
  },
  options: { readonly required?: boolean } = {},
): CaptureProblem {
  const required = options.required ?? what === "screen";
  const name = error instanceof DOMException || error instanceof Error ? error.name : "";
  const text = error instanceof Error ? error.message : String(error ?? "");
  if (name === "NotAllowedError" || name === "SecurityError" || name === "PermissionDeniedError") {
    if (what === "screen") {
      if (/system/i.test(text)) {
        return {
          kind: "denied",
          message: platform.mac
            ? `macOS blocks screen recording for ${platform.desktopApp ? "Uno Work" : "your browser"}. Turn it on in System Settings → Privacy & Security → Screen & System Audio Recording, then reopen ${platform.desktopApp ? "Uno Work" : "the browser"}.`
            : "Your system blocked screen recording. Allow it for this app and try again.",
        };
      }
      return { kind: "cancelled", message: null };
    }
    return {
      kind: "denied",
      message: required
        ? `No access to the ${what}. Allow it in your browser or system settings and try again.`
        : `No access to the ${what}. Allow it in the address bar (or system settings) — recording goes on without it.`,
    };
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") {
    return {
      kind: "unsupported",
      message: required
        ? `No ${what} found — connect a ${what} and try again.`
        : `No ${what} found — recording goes on without it.`,
    };
  }
  if (name === "NotReadableError" || name === "AbortError") {
    return {
      kind: "busy",
      message: required
        ? `The ${what} is busy in another app — close it there and try again.`
        : `The ${what} is busy in another app — recording goes on without it.`,
    };
  }
  if (name === "NotSupportedError" || name === "TypeError") {
    return {
      kind: "unsupported",
      message:
        what === "screen"
          ? "This browser can't record the screen. Use Chrome, Edge, Firefox or Safari on a computer (https)."
          : `This browser can't use the ${what}.`,
    };
  }
  return { kind: "failed", message: text || `Couldn't start the ${what}.` };
}

export function isScreenRecordingSupported(env: {
  readonly mediaDevices?: { getDisplayMedia?: unknown } | undefined;
  readonly MediaRecorder?: unknown;
  readonly isSecureContext?: boolean;
}): boolean {
  return (
    env.isSecureContext !== false &&
    typeof env.mediaDevices?.getDisplayMedia === "function" &&
    typeof env.MediaRecorder === "function"
  );
}

export function isCameraRecordingSupported(env: {
  readonly mediaDevices?: { getUserMedia?: unknown } | undefined;
  readonly MediaRecorder?: unknown;
  readonly isSecureContext?: boolean;
}): boolean {
  return (
    env.isSecureContext !== false &&
    typeof env.mediaDevices?.getUserMedia === "function" &&
    typeof env.MediaRecorder === "function"
  );
}

/** The person's Uno Drive has room for `size` more bytes; else what to say. */
export function driveSpaceProblem(
  drive: {
    readonly available: boolean;
    readonly usedBytes: number;
    readonly quotaBytes: number;
    readonly message?: string | null;
  },
  size: number,
): string | null {
  if (!drive.available) {
    return drive.message || "Uno Drive isn't connected on the computer.";
  }
  if (drive.quotaBytes > 0 && drive.usedBytes + size > drive.quotaBytes) {
    const free = Math.max(0, drive.quotaBytes - drive.usedBytes);
    return `Uno Drive is full: the recording is ${formatBytes(size)}, ${formatBytes(free)} left. Free some space or upgrade the plan.`;
  }
  return null;
}

/** Where the camera circle goes on a frame of `width`×`height` (bottom-left, like Loom). */
export function cameraBubbleRect(width: number, height: number) {
  const size = Math.round(Math.max(96, Math.min(width, height) * 0.22));
  const margin = Math.round(size * 0.18);
  return { x: margin, y: height - size - margin, size };
}

/** Canvas size for compositing: the screen's own size, at most 1920 wide. */
export function compositeSize(width: number, height: number) {
  const w = width > 0 ? width : 1280;
  const h = height > 0 ? height : 720;
  if (w <= 1920) return { width: even(w), height: even(h) };
  const scale = 1920 / w;
  return { width: 1920, height: even(h * scale) };
}

function even(value: number): number {
  const rounded = Math.round(value);
  return rounded % 2 === 0 ? rounded : rounded + 1;
}

// ── The message the agent gets ───────────────────────────────────────────

export interface RecordingForAgent {
  readonly name: string;
  readonly durationMs: number;
  /** ISO-8601 timestamp when capture started. */
  readonly startedAtIso?: string | null;
  /** Absolute path to the full-quality raw file kept on disk (project or Recordings). */
  readonly localPath?: string | null;
  readonly driveKey: string | null;
  readonly shareUrl: string | null;
  /** Separate raw uncropped webcam track on disk (when screen + camera recorded). */
  readonly cameraLocalPath?: string | null;
  /** Separate raw uncropped webcam track key in Uno Drive. */
  readonly cameraDriveKey?: string | null;
  /** Screen recording (default) or standalone camera-only recording. */
  readonly mode?: "screen" | "camera";
  readonly speech: string;
  readonly visual: string;
  /** Second by second (the gateway's timeline mode); empty for older daemons. */
  readonly timeline?: ReadonlyArray<TimelineEntry>;
  /** The key frames that go with the message as pictures, in order. */
  readonly frames?: ReadonlyArray<KeyFrameCandidate>;
  /**
   * Why nobody listened to it, when the watch step didn't finish. Without it
   * an empty speech reads as "they said nothing" (Misha 01.11: 33 seconds of
   * talk went out as "the recording has no speech").
   */
  readonly notWatched?: string | null;
}

const OPEN = "<screen_recording";
const CLOSE = "</screen_recording>";

const SAID = "What they said:";
const SEEN = "What was on screen:";
const TIMELINE = "Timeline (time from the start; where the cursor is and what happens):";
const FRAMES = "Key frames attached as pictures, in this order:";
const LOOK_CLOSER = "To look closer at any moment";
const RAW_FILE = "Raw recording on disk:";
const CAMERA_TRACK = "Separate raw camera track:";
const FULL_VIDEO = "The full video is in";
const CO_DIRECTOR = "Raw original audio/video files are saved above.";

function attr(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

function unattr(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");
}

/**
 * The block after the person's words. Plain text the agent reads (no tool
 * needed): speech, the picture, the timeline with time marks, the legend of
 * the attached key frames, local/Drive raw file paths, and how to look closer
 * (`recording_frames`).
 */
export function buildRecordingBlock(recording: RecordingForAgent): string {
  const frames = recording.frames ?? [];
  const timeline = recording.timeline ?? [];
  const mode = recording.mode ?? "screen";
  const attrs = [
    `name="${attr(recording.name)}"`,
    `duration="${formatClock(recording.durationMs)}"`,
    recording.startedAtIso ? `timestamp="${attr(recording.startedAtIso)}"` : null,
    recording.localPath ? `path="${attr(recording.localPath)}"` : null,
    recording.driveKey ? `drive_key="${attr(recording.driveKey)}"` : null,
    recording.shareUrl ? `link="${attr(recording.shareUrl)}"` : null,
    recording.cameraLocalPath ? `camera_path="${attr(recording.cameraLocalPath)}"` : null,
    recording.cameraDriveKey ? `camera_drive_key="${attr(recording.cameraDriveKey)}"` : null,
    mode === "camera" ? 'mode="camera"' : null,
    frames.length > 0 ? `frames="${frames.length}"` : null,
  ]
    .filter(Boolean)
    .join(" ");
  const intro =
    mode === "camera"
      ? "The person recorded themselves on camera and talked to you. Respond to what they showed and asked; if something is unclear, ask before acting."
      : "The person recorded their screen and talked you through it. Do what they showed and asked; if something is unclear, ask before acting.";
  const lines = [
    `${OPEN} ${attrs}>`,
    intro,
    "",
    SAID,
    recording.notWatched
      ? `(not transcribed: ${recording.notWatched} They may well have talked. Don't guess what they said: ask them, or look at the frames.)`
      : recording.speech.trim() || "(nothing — the recording has no speech)",
    "",
    SEEN,
    recording.visual.trim() || (recording.notWatched ? "(not described)" : "(no description)"),
  ];
  if (timeline.length > 0) {
    lines.push("", TIMELINE, formatTimeline(timeline));
  }
  if (frames.length > 0) {
    lines.push("", FRAMES, keyFrameLegend(frames));
  }
  const locationLines: string[] = [];
  if (recording.localPath) {
    locationLines.push(`${RAW_FILE} ${recording.localPath}`);
  }
  if (recording.cameraLocalPath || recording.cameraDriveKey) {
    const parts = [
      recording.cameraLocalPath ? recording.cameraLocalPath : null,
      recording.cameraDriveKey ? `Uno Drive: ${recording.cameraDriveKey}` : null,
    ].filter(Boolean);
    locationLines.push(`${CAMERA_TRACK} ${parts.join(" · ")}`);
  }
  if (recording.driveKey) {
    locationLines.push(
      `${LOOK_CLOSER}, call the uno-work tool recording_frames with recording="${recording.driveKey}", from and to (e.g. "0:12" and "0:15") and fps — the frames come back as pictures (about 1.2k tokens each, so ask for a few). The cursor is in the picture; a yellow ring marks a click.`,
      `${FULL_VIDEO} their Uno Drive at ${recording.driveKey}${recording.shareUrl ? ` (link: ${recording.shareUrl})` : ""}.`,
    );
  }
  if (locationLines.length > 0) {
    lines.push("", ...locationLines);
    lines.push(
      `${CO_DIRECTOR} If the person is recording takes or mixing editing instructions with spoken takes, react immediately as a co-director (note what landed well, what to re-record, suggest exact cuts/timestamps) and use these raw media files directly for editing/rendering.`,
    );
  }
  lines.push(CLOSE);
  return lines.join("\n");
}

export function appendRecordingToPrompt(
  prompt: string,
  recording: RecordingForAgent | null,
): string {
  if (!recording) return prompt;
  const block = buildRecordingBlock(recording);
  const trimmed = prompt.trimEnd();
  return trimmed.length > 0 ? `${trimmed}\n\n${block}` : block;
}

export interface ParsedRecording {
  readonly name: string;
  readonly duration: string;
  readonly timestamp: string | null;
  readonly localPath: string | null;
  readonly driveKey: string | null;
  readonly shareUrl: string | null;
  readonly cameraLocalPath: string | null;
  readonly cameraDriveKey: string | null;
  readonly mode: "screen" | "camera";
  readonly speech: string;
  readonly visual: string;
  /** The timeline lines as the agent got them ("" when none). */
  readonly timeline: string;
}

const SECTION_STARTS = [
  SAID,
  SEEN,
  TIMELINE,
  FRAMES,
  RAW_FILE,
  CAMERA_TRACK,
  LOOK_CLOSER,
  FULL_VIDEO,
  CO_DIRECTOR,
];

/** The person's own words and the recording block, as the chat shows them. */
export function extractRecordingBlock(text: string): {
  readonly text: string;
  readonly recording: ParsedRecording | null;
} {
  const start = text.lastIndexOf(`${OPEN} `);
  if (start === -1) return { text, recording: null };
  const end = text.indexOf(CLOSE, start);
  if (end === -1) return { text, recording: null };
  const headerEnd = text.indexOf(">", start);
  if (headerEnd === -1 || headerEnd > end) return { text, recording: null };
  const header = text.slice(start + OPEN.length, headerEnd);
  const read = (key: string) => {
    const match = new RegExp(`(?:^|\\s)${key}="([^"]*)"`).exec(header);
    return match ? unattr(match[1] ?? "") : null;
  };
  const body = text.slice(headerEnd + 1, end);
  // A section runs from its label to the next known label at a line start.
  const section = (label: string) => {
    const at = body.startsWith(label) ? 0 : body.indexOf(`\n${label}`);
    if (at === -1) return "";
    const from = (at === 0 ? 0 : at + 1) + label.length;
    let to = body.length;
    for (const other of SECTION_STARTS) {
      if (other === label) continue;
      const next = body.indexOf(`\n${other}`, from);
      if (next !== -1 && next < to) to = next;
    }
    const raw = body.slice(from, to).trim();
    return raw.startsWith("(") && raw.endsWith(")") ? "" : raw;
  };
  const before = text.slice(0, start).replace(/\s+$/, "");
  const after = text.slice(end + CLOSE.length).replace(/^\s+/, "");
  return {
    text: after ? `${before}\n\n${after}`.trim() : before,
    recording: {
      name: read("name") ?? "Screen recording",
      duration: read("duration") ?? "",
      timestamp: read("timestamp"),
      localPath: read("path"),
      driveKey: read("drive_key"),
      shareUrl: read("link"),
      cameraLocalPath: read("camera_path"),
      cameraDriveKey: read("camera_drive_key"),
      mode: read("mode") === "camera" ? "camera" : "screen",
      speech: section(SAID),
      visual: section(SEEN),
      timeline: section(TIMELINE),
    },
  };
}

/**
 * What the box says once the agent watched it: the person's own words become
 * the task (they can edit before sending). Without speech — a neutral ask.
 */
export function prefilledInstruction(speech: string): string {
  const said = speech.trim();
  return said.length > 0 ? said : "Do what I showed in this recording.";
}
