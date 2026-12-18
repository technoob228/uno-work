/**
 * Keeps `<stateDir>/logs/provider` bounded so per-thread logs never fill a disk.
 *
 * Each thread gets its own rotating log file (`<threadId>.log`, `.log.1`, ...).
 * Rotation alone caps a single thread, not the total across hundreds of threads.
 * This module enforces both an age limit and a directory-wide size cap, and lets
 * `computer_cleanup` see and clear rotated/idle provider logs on demand.
 */
import { lstat, readdir, rm } from "node:fs/promises";
import path from "node:path";

const DAY_MS = 24 * 60 * 60 * 1000;

export const PROVIDER_LOG_MAX_AGE_MS = 7 * DAY_MS;
export const PROVIDER_LOG_MAX_TOTAL_BYTES = 150 * 1024 * 1024;
export const PROVIDER_LOG_ACTIVE_GRACE_MS = 5 * 60 * 1000;
export const PROVIDER_LOG_CLEANUP_AGE_MS = DAY_MS;

const ROTATED_LOG_RE = /\.log\.\d+$/;

export function isRotatedProviderLogFile(name: string): boolean {
  return ROTATED_LOG_RE.test(name);
}

export function isProviderLogFile(name: string): boolean {
  return name.endsWith(".log") || isRotatedProviderLogFile(name);
}

interface ProviderLogEntry {
  readonly filePath: string;
  readonly size: number;
  readonly mtimeMs: number;
  readonly rotated: boolean;
}

async function scanProviderLogEntries(providerLogsDir: string): Promise<ProviderLogEntry[]> {
  let names: string[];
  try {
    names = await readdir(providerLogsDir);
  } catch {
    return [];
  }

  const entries: ProviderLogEntry[] = [];
  for (const name of names) {
    if (!isProviderLogFile(name)) continue;
    const filePath = path.join(providerLogsDir, name);
    try {
      const info = await lstat(filePath);
      if (!info.isFile()) continue;
      entries.push({
        filePath,
        size: info.size,
        mtimeMs: info.mtimeMs,
        rotated: isRotatedProviderLogFile(name),
      });
    } catch {
      // File disappeared or cannot be read.
    }
  }
  return entries;
}

export interface ListCleanableProviderLogsOptions {
  readonly now?: number;
  readonly minAgeMs?: number;
}

/**
 * Provider log files safe to remove on manual cleanup: all rotated archives
 * (`*.log.<n>`) and idle `.log` files older than `minAgeMs` (default 24h).
 */
export async function listCleanableProviderLogs(
  providerLogsDir: string,
  options: ListCleanableProviderLogsOptions = {},
): Promise<string[]> {
  const now = options.now ?? Date.now();
  const minAgeMs = options.minAgeMs ?? PROVIDER_LOG_CLEANUP_AGE_MS;
  const entries = await scanProviderLogEntries(providerLogsDir);
  return entries
    .filter((entry) => entry.rotated || now - entry.mtimeMs >= minAgeMs)
    .map((entry) => entry.filePath);
}

export interface PruneProviderLogsOptions {
  readonly now?: number;
  readonly maxAgeMs?: number;
  readonly maxTotalBytes?: number;
  readonly activeGraceMs?: number;
}

export interface PruneProviderLogsResult {
  readonly removedFiles: number;
  readonly freedBytes: number;
}

/**
 * Removes provider log files older than `maxAgeMs` and then trims oldest files
 * until total size is at or below `maxTotalBytes`. Active `.log` files modified
 * within `activeGraceMs` are never removed.
 */
export async function pruneProviderLogs(
  providerLogsDir: string,
  options: PruneProviderLogsOptions = {},
): Promise<PruneProviderLogsResult> {
  const now = options.now ?? Date.now();
  const maxAgeMs = options.maxAgeMs ?? PROVIDER_LOG_MAX_AGE_MS;
  const maxTotalBytes = options.maxTotalBytes ?? PROVIDER_LOG_MAX_TOTAL_BYTES;
  const activeGraceMs = options.activeGraceMs ?? PROVIDER_LOG_ACTIVE_GRACE_MS;

  const entries = await scanProviderLogEntries(providerLogsDir);
  if (entries.length === 0) {
    return { removedFiles: 0, freedBytes: 0 };
  }

  let removedFiles = 0;
  let freedBytes = 0;
  const kept: ProviderLogEntry[] = [];

  const isEligible = (entry: ProviderLogEntry) =>
    entry.rotated || now - entry.mtimeMs >= activeGraceMs;

  const tryRemove = async (entry: ProviderLogEntry): Promise<boolean> => {
    try {
      await rm(entry.filePath, { force: true });
      removedFiles += 1;
      freedBytes += entry.size;
      return true;
    } catch {
      return false;
    }
  };

  for (const entry of entries) {
    if (isEligible(entry) && now - entry.mtimeMs >= maxAgeMs) {
      const removed = await tryRemove(entry);
      if (!removed) kept.push(entry);
    } else {
      kept.push(entry);
    }
  }

  let totalBytes = kept.reduce((sum, entry) => sum + entry.size, 0);
  if (totalBytes > maxTotalBytes) {
    // Oldest files go first; rotated archives break ties before current logs.
    const candidates = kept
      .filter(isEligible)
      .toSorted((a, b) => a.mtimeMs - b.mtimeMs || Number(b.rotated) - Number(a.rotated));
    for (const entry of candidates) {
      if (totalBytes <= maxTotalBytes) break;
      const removed = await tryRemove(entry);
      if (removed) {
        totalBytes -= entry.size;
      }
    }
  }

  return { removedFiles, freedBytes };
}
