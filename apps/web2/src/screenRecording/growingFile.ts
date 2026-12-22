/**
 * A file on the chat's computer that grows while it is recorded.
 *
 * Bytes go in order with `projects.writeFile` (`append`). An append whose
 * answer got lost may or may not have landed, so after any failure the file's
 * real size is asked before going on: nothing is written twice and nothing is
 * skipped. While the connection is down the bytes wait here (the recorder holds
 * them in memory anyway) and go out when it is back.
 *
 * `finish` answers true only when the file on disk is byte for byte as long as
 * the recording; anything else and the caller writes the whole file as before.
 */
import { readFileAsBase64 } from "../firstProjectFiles";
import type { ProjectUploadWriteInput } from "../projectUpload";
import { PROJECT_UPLOAD_CHUNK_BYTES } from "../projectUpload";

/** Less than this waits for more while recording (~3 s of video)... */
const MIN_WRITE_BYTES = 1024 * 1024;
/** ...but not longer than this: a still screen makes a megabyte a minute, and a crash would lose it. */
const MAX_WAIT_MS = 5_000;
const RETRY_MIN_MS = 1_000;
const RETRY_MAX_MS = 15_000;
/** Tries in a row after Done before the whole file is written instead. */
const FINISH_ATTEMPTS = 3;

export interface GrowingFileDeps {
  readonly writeFile: (input: ProjectUploadWriteInput) => Promise<unknown>;
  /** The file's size on disk now; null when it can't be told (no connection). */
  readonly fileSize: () => Promise<number | null>;
  readonly sleep?: (ms: number) => Promise<void>;
}

export class GrowingFile {
  private chunks: Blob[] = [];
  /** Bytes of the file before `chunks[0]` (already on disk, let go of here). */
  private base = 0;
  private size = 0;
  private written = 0;
  private closing = false;
  private broken = false;
  private failures = 0;
  private running: Promise<void> | null = null;
  private wake: (() => void) | null = null;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  /** What is waiting has waited long enough: write it however small. */
  private due = false;

  constructor(
    private readonly target: { readonly cwd: string; readonly relativePath: string },
    private readonly deps: GrowingFileDeps,
  ) {}

  push(chunk: Blob): void {
    if (this.closing || this.broken || chunk.size === 0) return;
    this.chunks.push(chunk);
    this.size += chunk.size;
    this.flushTimer ??= setTimeout(() => {
      this.flushTimer = null;
      this.due = true;
      this.run();
    }, MAX_WAIT_MS);
    this.run();
  }

  /** Writes the tail; true when the whole file is on disk. */
  async finish(expectedBytes: number): Promise<boolean> {
    this.closing = true;
    this.stopTimer();
    this.failures = 0;
    this.wake?.();
    // A pass that is just ending doesn't take the tail: then one more.
    await this.running;
    this.run();
    await this.running;
    if (this.broken || this.written !== expectedBytes) return false;
    return (await this.sizeOnDisk()) === expectedBytes;
  }

  /** Stops writing; resolves when nothing is on its way to the disk any more. */
  async abandon(): Promise<void> {
    this.broken = true;
    this.stopTimer();
    this.chunks = [];
    this.wake?.();
    await this.running;
  }

  private stopTimer(): void {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
  }

  private run(): void {
    this.running ??= this.drain().finally(() => {
      this.running = null;
    });
  }

  private async sizeOnDisk(): Promise<number | null> {
    try {
      return await this.deps.fileSize();
    } catch {
      return null;
    }
  }

  private async drain(): Promise<void> {
    while (!this.broken) {
      const waiting = this.size - this.written;
      if (waiting === 0) this.due = false;
      if (waiting === 0 || (!this.closing && !this.due && waiting < MIN_WRITE_BYTES)) return;
      const from = this.written - this.base;
      const piece = new Blob(this.chunks).slice(from, from + PROJECT_UPLOAD_CHUNK_BYTES);
      try {
        const contents = await readFileAsBase64(piece);
        await this.deps.writeFile({
          ...this.target,
          contents,
          encoding: "base64",
          ...(this.written === 0 ? {} : { mode: "append" as const }),
        });
        this.wrote(piece.size);
      } catch {
        await this.recover(piece.size);
      }
    }
  }

  private wrote(bytes: number): void {
    this.written += bytes;
    this.failures = 0;
    while (this.chunks[0] && this.base + this.chunks[0].size <= this.written) {
      this.base += this.chunks.shift()!.size;
    }
  }

  private async recover(pieceBytes: number): Promise<void> {
    this.failures += 1;
    if (this.closing && this.failures >= FINISH_ATTEMPTS) {
      this.broken = true;
      return;
    }
    await this.pause(Math.min(RETRY_MAX_MS, RETRY_MIN_MS * 2 ** (this.failures - 1)));
    if (this.broken || this.written === 0) return; // the first write replaces: safe to repeat
    const onDisk = await this.sizeOnDisk();
    if (onDisk === null || onDisk === this.written) return;
    if (onDisk === this.written + pieceBytes) this.wrote(pieceBytes);
    else this.broken = true; // someone else touched it, or half a write
  }

  private async pause(ms: number): Promise<void> {
    await Promise.race([
      (this.deps.sleep ?? ((wait) => new Promise<void>((resolve) => setTimeout(resolve, wait))))(
        ms,
      ),
      new Promise<void>((resolve) => {
        this.wake = resolve;
      }),
    ]);
    this.wake = null;
  }
}
