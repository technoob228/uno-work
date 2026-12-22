/**
 * Sending while recording ("Send while recording", on by default): the video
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

/** Tries again until it works: the connection may be away for a while. False: it never did. */
async function untilDone(action: () => Promise<unknown>): Promise<boolean> {
  for (let attempt = 0; attempt < DELETE_ATTEMPTS; attempt += 1) {
    try {
      await action();
      return true;
    } catch {
      const wait = Math.min(DELETE_RETRY_MAX_MS, DELETE_RETRY_MIN_MS * 2 ** attempt);
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
  return false;
}

class LiveTrack {
  private early: Blob[] = [];
  private file: GrowingFile | null = null;
  private dest: Promise<RawMediaLocalResult | null> | null = null;
  private dropped = false;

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
    this.dest = prepareRawMediaLocal(deps, input).then(
      (dest) => {
        if (this.dropped) return null;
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
    const deleted =
      written.length === 0 || (await untilDone(() => this.deps.removePaths(written)));
    await Promise.all(sending);
    if (sending.length === 0) return deleted;
    const staged = await untilDone(async () => {
      const home = await this.deps.homePath();
      await this.deps.removePaths([`${home.replace(/\/+$/, "")}/${stagingRelativeDir(this.id)}`]);
    });
    return deleted && staged;
  }
}
