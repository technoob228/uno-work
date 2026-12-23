/**
 * The window's address is `http://127.0.0.1:<port>`, and the browser keeps
 * drafts, set-aside messages and view settings per address. When the usual
 * port is taken by another program the app moves to the next one — and all of
 * that seemed gone until the next launch ("window first" only; the usual start
 * still behaves that way).
 *
 * Here what the person has moves with the window. The rules, so that nothing
 * is lost or comes back from the dead:
 *   - never merge two places: a merge brings back what was deleted;
 *   - write only where the person has nothing of their own: an empty place, one
 *     we left ourselves and nobody has touched since, or an unfinished copy;
 *   - otherwise stay at the old address if it can be had, else change nothing;
 *   - "could not read" is not "nothing there";
 *   - the old place is never cleared, and the new one is remembered only after
 *     it was read back and is the same. One exception, after that: messages that
 *     wait to be sent. Left there, one deleted here would go out from there, the
 *     day the app opens at the old address again.
 */
import * as Crypto from "node:crypto";
import * as FS from "node:fs";

import { type PageStorage, withoutLocal } from "./pageStorage.ts";

/** Written by the interface (web2: outboxStore.ts, queuedMessageStore.ts); a test holds them together. */
export const UNSENT_MESSAGES_KEYS = ["uno.outbox.v1", "uno.queued-messages.v1"] as const;

export interface StoragePlaces {
  read(port: number): Promise<PageStorage>;
  /** Replaces what is there; safe on the disk when it returns. */
  write(port: number, storage: PageStorage): Promise<void>;
  /** Removes these keys and nothing else. */
  forget(port: number, keys: readonly string[]): Promise<void>;
}

export interface CarryStorageOptions {
  readonly places: StoragePlaces;
  /** Where the record is kept (STATE_DIR/window-storage.json). */
  readonly recordPath: string;
  /** The port the app was about to take. */
  readonly port: number;
  /** Where the window lived before there was a record. */
  readonly usualPort: number;
  /** Keys that must be in one place only. */
  readonly toSend: readonly string[];
  /** Whether the app may live at this port instead. */
  readonly canUse: (port: number) => Promise<boolean>;
  readonly log: (message: string, details?: Record<string, unknown>) => void;
}

interface StorageRecord {
  /** The port whose storage is the person's. */
  readonly home: number;
  /** Places we moved away from → what they held then. */
  readonly left: Readonly<Record<string, string>>;
}

const NOTHING: PageStorage = {
  text: JSON.stringify({ local: [], databases: [] }),
  empty: true,
  skipped: 0,
  unfinished: false,
};

const digest = (storage: PageStorage) =>
  Crypto.createHash("sha256").update(storage.text).digest("hex");

function readRecord(path: string): StorageRecord | null {
  try {
    const value = JSON.parse(FS.readFileSync(path, "utf8")) as Partial<StorageRecord>;
    return Number.isInteger(value.home) && typeof value.left === "object" && value.left !== null
      ? { home: value.home!, left: value.left }
      : null;
  } catch {
    return null;
  }
}

function writeRecord(path: string, record: StorageRecord): void {
  const temporary = `${path}.${process.pid}.tmp`;
  FS.writeFileSync(temporary, `${JSON.stringify(record)}\n`, { mode: 0o600 });
  FS.renameSync(temporary, path);
}

/** Returns the port to live at: the given one, or the old one when moving would lose something. */
export async function carryWindowStorage(options: CarryStorageOptions): Promise<number> {
  const { places, recordPath, port, log } = options;
  const known = readRecord(recordPath);
  const record: StorageRecord = known ?? { home: options.usualPort, left: {} };
  const { home } = record;
  const settle = (left = record.left) => {
    writeRecord(recordPath, { home: port, left });
    return port;
  };
  if (home === port) return known ? port : settle();

  const stay = async (why: string, details: Record<string, unknown> = {}) => {
    const back = await options.canUse(home);
    log(`[window-storage] not carried: ${why}`, { from: home, to: port, back, ...details });
    // Not recorded: what the person has is still at home, and that is where the
    // window goes as soon as it can.
    return back ? home : port;
  };

  try {
    const source = await places.read(home);
    if (source.empty || source.unfinished) {
      return source.empty ? settle() : await stay("the old place is an unfinished copy");
    }
    const target = await places.read(port);
    const sourceDigest = digest(source);
    const left = { ...record.left, [home]: sourceDigest };
    if (!target.unfinished && digest(target) === sourceDigest) return settle(left);
    const replaceable = target.empty || target.unfinished || record.left[port] === digest(target);
    if (!replaceable) return await stay("both places have something of their own");

    try {
      await places.write(port, source);
      const written = await places.read(port);
      if (written.unfinished || digest(written) !== sourceDigest) {
        throw new Error("what was written is not what was read");
      }
    } catch (error) {
      // The app may still have to open here: as it was, not half of something.
      await places.write(port, target.unfinished ? NOTHING : target).catch((problem: unknown) => {
        log("[window-storage] could not put it back", { port, error: String(problem) });
      });
      throw error;
    }
    log("[window-storage] carried", { from: home, to: port, skipped: source.skipped });
    settle(left);
    const rest = withoutLocal(source, options.toSend);
    if (rest.text === source.text) return port;
    return await places.forget(home, options.toSend).then(
      () => settle({ ...left, [home]: digest(rest) }),
      (error: unknown) => {
        log("[window-storage] unsent messages stay in the old place too", { error: String(error) });
        return port;
      },
    );
  } catch (error) {
    return await stay("failed", { error: String(error) }).catch(() => port);
  }
}
