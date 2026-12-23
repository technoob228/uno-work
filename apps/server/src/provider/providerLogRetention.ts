/**
 * Keeps `logs/provider` from growing without end.
 *
 * Each chat rotates its own log (EventNdjsonLogger: 10 files of 10 MB), but
 * nothing limited the folder: a few hundred chats came to 2 GB. The oldest
 * files go first, once they are too old or the folder is over its limit. A
 * file written to within the last hour stays, and so do its rotated ones: the
 * chat is probably running and may be renaming them right now.
 */
import fs from "node:fs/promises";
import path from "node:path";

import { Effect } from "effect";

const DAY_MS = 86_400_000;
export const PROVIDER_LOGS_MAX_BYTES = 500 * 1024 * 1024;
export const PROVIDER_LOGS_MAX_AGE_MS = 14 * DAY_MS;
const RECENT_MS = 60 * 60_000;
const SWEEP_EVERY = "6 hours";

/** `<chat>.log` and its rotated `<chat>.log.N`; nothing else is ours to delete. */
const PROVIDER_LOG_FILE = /^.+\.log(\.\d+)?$/;

export interface ProviderLogFile {
  readonly name: string;
  readonly bytes: number;
  readonly modifiedAtMs: number;
}

export function providerLogsToDelete(
  files: ReadonlyArray<ProviderLogFile>,
  nowMs: number,
  limits = { maxBytes: PROVIDER_LOGS_MAX_BYTES, maxAgeMs: PROVIDER_LOGS_MAX_AGE_MS },
): ReadonlyArray<string> {
  const ours = files.filter((file) => PROVIDER_LOG_FILE.test(file.name));
  let total = ours.reduce((sum, file) => sum + file.bytes, 0);
  const chatOf = (name: string) => name.replace(/\.\d+$/, "");
  const running = new Set(
    ours.filter((file) => nowMs - file.modifiedAtMs < RECENT_MS).map((file) => chatOf(file.name)),
  );
  const gone: string[] = [];
  for (const file of ours.toSorted((a, b) => a.modifiedAtMs - b.modifiedAtMs)) {
    if (running.has(chatOf(file.name))) continue;
    if (nowMs - file.modifiedAtMs < limits.maxAgeMs && total <= limits.maxBytes) break;
    gone.push(file.name);
    total -= file.bytes;
  }
  return gone;
}

export async function sweepProviderLogs(dir: string, nowMs = Date.now()): Promise<number> {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  const files = await Promise.all(
    entries
      .filter((entry) => entry.isFile())
      .map(async (entry): Promise<ProviderLogFile | null> => {
        // Rotation renames files while we look: a missing one is just skipped.
        const stat = await fs.stat(path.join(dir, entry.name)).catch(() => null);
        return stat ? { name: entry.name, bytes: stat.size, modifiedAtMs: stat.mtimeMs } : null;
      }),
  );
  const names = providerLogsToDelete(
    files.filter((file) => file !== null),
    nowMs,
  );
  for (const name of names) {
    await fs.rm(path.join(dir, name), { force: true }).catch(() => undefined);
  }
  return names.length;
}

/** Sweeps now and then every few hours, for as long as the server runs. */
export const keepProviderLogsSmall = (dir: string) =>
  Effect.promise(() => sweepProviderLogs(dir)).pipe(
    Effect.tap((removed) =>
      removed > 0 ? Effect.logInfo(`provider logs: removed ${removed} old files`) : Effect.void,
    ),
    Effect.andThen(Effect.sleep(SWEEP_EVERY)),
    Effect.forever,
  );
