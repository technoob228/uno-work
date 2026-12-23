/**
 * Sending while recording ("With the agent", the default): the video
 * is written to its place on the chat's computer second by second, and every
 * closed part of the agent copy (recorder.ts LIVE_AGENT_PART_MS) is watched by
 * the gateway at once. After Done only the tail is left to write and watch.
 *
 * Nothing here can lose the recording: the browser keeps the whole video in
 * memory as before, and anything that didn't make it while recording (no
 * connection, an old computer) is done the usual way after Done.
 *
 * Discard means gone: the part on its way is stopped, nothing more is sent to
 * be watched, and the file is deleted, however long the connection is away.
 */
import { prepareRawMediaLocal, type RawMediaLocalResult } from "../mediaCapture/rawMediaWriter";
import { GrowingFile } from "./growingFile";
import {
  cleanupStaging,
  type DescribeAnswer,
  type PipelineDeps,
  describePart,
  stagingRelativeDir,
} from "./pipeline";
import type { LiveAgentPart } from "./recorder";

/** What the pipeline asks of a recording that was sent while it went on. */
export interface StreamedRecording {
  /** The video already on disk, byte for byte; null: write it whole now. */
  readonly savedMain: (expectedBytes: number) => Promise<RawMediaLocalResult | null>;
  /** The same for the separate camera track. */
  readonly savedCamera: (expectedBytes: number) => Promise<RawMediaLocalResult | null>;
  /** The gateway's answer for the part that starts at `startMs`; null: watch it now. */
  readonly watchedPart: (startMs: number) => Promise<DescribeAnswer | null>;
  /** The card was removed: parts still on their way aren't needed any more. */
  readonly stopWatching: () => void;
}

const DELETE_RETRY_MIN_MS = 1_000;
const DELETE_RETRY_MAX_MS = 30_000;
/** Tries before giving up on deleting a discarded recording (about an hour offline). */
const DELETE_ATTEMPTS = 125;

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
/** The computer's answers (filesPaths.ts): already gone is what Discard wants; */
const ALREADY_GONE = /no longer exists/i;
/** and outside the home folder it deletes nothing, however often it is asked. */
const NEVER_ALLOWED = /(outside|inside) your home folder/i;

/**
 * Deletes one path, trying again while the connection is away. One path per
 * call: the computer refuses the whole list over one missing file. False: it
 * stayed on the computer.
 */
async function deletePath(deps: PipelineDeps, path: string): Promise<boolean> {
  for (let attempt = 0; attempt < DELETE_ATTEMPTS; attempt += 1) {
    try {
      await deps.removePaths([path]);
      return true;
    } catch (error) {
      if (ALREADY_GONE.test(messageOf(error))) return true;
      if (NEVER_ALLOWED.test(messageOf(error))) return false;
      const wait = Math.min(DELETE_RETRY_MAX_MS, DELETE_RETRY_MIN_MS * 2 ** attempt);
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
  return false;
}

const slashed = (path: string) => path.replace(/\\/g, "/").replace(/\/+$/, "");

/** Only what Discard can delete is written while recording: files in the home folder. */
async function canBeDeleted(deps: PipelineDeps, localPath: string): Promise<boolean> {
  return slashed(localPath).startsWith(`${slashed(await deps.homePath())}/`);
}

class LiveTrack {
  private early: Blob[] = [];
  private file: GrowingFile | null = null;
  private dest: Promise<RawMediaLocalResult | null> | null = null;
  private dropped = false;
  private sizeOnDisk: PipelineDeps["fileSize"];

  push(chunk: Blob): void {
    if (this.dropped) return;
    if (this.file) this.file.push(chunk);
    else this.early.push(chunk);
  }

  /** The file gets its place (a name needs the recorder's format, known after start). */
  open(
    deps: PipelineDeps,
    input: { fileName: string; projectCwd: string | null; date: Date },
  ): void {
    const fileSize = deps.fileSize;
    if (this.dropped || this.dest || !fileSize) {
      this.early = [];
      return;
    }
    this.sizeOnDisk = fileSize;
    this.dest = prepareRawMediaLocal(deps, input).then(
      async (dest) => {
        // On another disk the video is saved the usual way, whole, after Done.
        if (!(await canBeDeleted(deps, dest.localPath).catch(() => false)) || this.dropped) {
          this.early = [];
          return null;
        }
        this.file = new GrowingFile(
          { cwd: dest.targetRoot, relativePath: dest.relativePath },
          { writeFile: deps.writeFile, fileSize: () => fileSize(dest.localPath) },
        );
        for (const chunk of this.early) this.file.push(chunk);
        this.early = [];
        return dest;
      },
      () => {
        this.early = [];
        return null;
      },
    );
  }

  async finish(expectedBytes: number): Promise<RawMediaLocalResult | null> {
    const dest = await this.dest;
    if (!dest || !this.file) return null;
    return (await this.file.finish(expectedBytes)) ? dest : null;
  }

  /** Writes what is left; the path when something is there, whole or not. */
  async keep(): Promise<string | null> {
    const dest = await this.dest;
    if (!dest || !this.file || !this.sizeOnDisk) return null;
    await this.file.finish(Number.NaN);
    const size = await this.sizeOnDisk(dest.localPath).catch(() => null);
    return size ? dest.localPath : null;
  }

  /** Stops writing; the path of what was written so far (to delete), if any. */
  async drop(): Promise<string | null> {
    this.dropped = true;
    this.early = [];
    const dest = await this.dest;
    await this.file?.abandon();
    return dest?.localPath ?? null;
  }
}

export class LiveRecording implements StreamedRecording {
  private readonly main = new LiveTrack();
  private readonly camera = new LiveTrack();
  private readonly parts = new Map<number, Promise<DescribeAnswer | null>>();
  private readonly watching = new AbortController();
  mainName: string | null = null;
  cameraName: string | null = null;

  constructor(
    /** The recording's id (its card keeps it): the staging folder is named by it. */
    readonly id: string,
    private readonly deps: PipelineDeps,
  ) {}

  /** Recorder events (the recorder starts before the names are known). */
  readonly pushMain = (chunk: Blob) => this.main.push(chunk);
  readonly pushCamera = (chunk: Blob) => this.camera.push(chunk);
  readonly addPart = (part: LiveAgentPart) => {
    if (this.watching.signal.aborted) return;
    this.parts.set(
      part.startMs,
      describePart(this.deps, { itemId: this.id, ...part }, this.watching.signal).catch(() => null),
    );
  };

  /** Called right after the recorder started. */
  begin(input: {
    mainName: string;
    cameraName: string | null;
    projectCwd: string | null;
    date: Date;
  }): void {
    this.mainName = input.mainName;
    this.cameraName = input.cameraName;
    this.main.open(this.deps, { ...input, fileName: input.mainName });
    if (input.cameraName) {
      this.camera.open(this.deps, { ...input, fileName: input.cameraName });
    } else {
      void this.camera.drop();
    }
  }

  readonly savedMain = (expectedBytes: number) => this.main.finish(expectedBytes);
  readonly savedCamera = (expectedBytes: number) => this.camera.finish(expectedBytes);
  readonly watchedPart = async (startMs: number) => (await this.parts.get(startMs)) ?? null;

  /** The recorder failed at Done: what was sent while recording stays; where, if anything did. */
  keep(): Promise<string | null> {
    this.stopWatching();
    return this.main.keep();
  }

  /** Nothing more is sent to be watched, and the part on its way is stopped. */
  stopWatching(): void {
    this.watching.abort();
  }

  /** Discard: stop sending and delete what was written. False: a file stayed on the computer. */
  async cancel(): Promise<boolean> {
    this.stopWatching();
    const sending = [...this.parts.values()];
    this.parts.clear();
    // The staged part goes first: what the computer hasn't read yet can't be sent on.
    void cleanupStaging({ id: this.id }, this.deps);
    const written = (await Promise.all([this.main.drop(), this.camera.drop()])).filter(
      (path): path is string => path !== null,
    );
    const deleted = await Promise.all(written.map((path) => deletePath(this.deps, path)));
    await Promise.all(sending);
    if (sending.length > 0) {
      const home = await this.deps.homePath().catch(() => null);
      if (home === null) return false;
      deleted.push(await deletePath(this.deps, `${slashed(home)}/${stagingRelativeDir(this.id)}`));
    }
    return deleted.every(Boolean);
  }
}
