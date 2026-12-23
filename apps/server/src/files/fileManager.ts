/**
 * File-manager operations behind the Files app: list, stat, create folder,
 * rename, move, delete, search. Plain async functions over `node:fs` taking the
 * already-resolved root; every incoming path goes through `resolveInsideRoot`.
 *
 * @module files/fileManager
 */
import type { Dirent, Stats } from "node:fs";
import fsPromises from "node:fs/promises";
import os from "node:os";
import nodePath from "node:path";

import { fileNameMatches, fileNameNeedles } from "@t3tools/shared/fileNameSearch";
import type {
  FilesConflictPolicy,
  FilesEntry,
  FilesListResult,
  FilesSearchResult,
} from "@t3tools/contracts";

import { invalidateFilesRecentCache } from "./filesCaches.ts";
import {
  FilesPathError,
  isHiddenPath,
  isSameOrInside,
  resolveInsideRoot,
  uniqueDestination,
  validateEntryName,
} from "./filesPaths.ts";

/** Folders a name search never walks into: noise, not documents. */
export const SEARCH_SKIP_DIRS: ReadonlySet<string> = new Set([
  "node_modules",
  ".git",
  "__pycache__",
  ".venv",
  "venv",
]);

/**
 * macOS TCC-protected top-level home subdirectories.
 * Never entered automatically when searching from `os.homedir()`, because
 * concurrent `readdir` calls into them can deadlock Node's libuv worker pool
 * waiting on macOS TCC dialogs. Searching explicitly inside e.g. `~/Desktop`
 * still works normally.
 */
export const MACOS_HOME_TCC_SKIP_DIRS: ReadonlySet<string> = new Set([
  "Desktop",
  "Documents",
  "Downloads",
  "Library",
  "Movies",
  "Music",
  "Pictures",
  "Applications",
  ".Trash",
  "Public",
]);

/** Those of them where a person keeps files: a search that skipped them says so. */
const MACOS_HOME_PERSONAL_DIRS: ReadonlySet<string> = new Set([
  "Desktop",
  "Documents",
  "Downloads",
  "Movies",
  "Music",
  "Pictures",
]);

async function resolveMacOsHomePaths(): Promise<{
  readonly resolved: string;
  readonly real: string;
} | null> {
  if (process.platform !== "darwin") return null;
  const resolved = nodePath.resolve(os.homedir());
  const real = await fsPromises.realpath(resolved).catch(() => resolved);
  return { resolved, real };
}

function isMacOsHomeDirectory(
  directory: string,
  homePaths: { readonly resolved: string; readonly real: string } | null,
): boolean {
  if (!homePaths) return false;
  const normalized = nodePath.resolve(directory);
  return normalized === homePaths.resolved || normalized === homePaths.real;
}
const SEARCH_DEFAULT_LIMIT = 200;
const SEARCH_MAX_VISITED = 50_000;
const SEARCH_BUDGET_MS = 2_500;
const SEARCH_READDIR_CONCURRENCY = 16;
const SEARCH_STAT_CONCURRENCY = 16;

/** Module-level collator so sorting doesn't rebuild Intl.Collator per comparison. */
const ENTRY_NAME_COLLATOR = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});

const LIST_CACHE_TTL_MS = 5_000;
const LIST_CACHE_MAX_ENTRIES = 256;

interface CachedFolderListing {
  readonly rootReal: string;
  readonly mtimeMs: number;
  readonly ctimeMs: number;
  readonly cachedAt: number;
  readonly entries: ReadonlyArray<FilesEntry>;
}

const listFolderCache = new Map<string, CachedFolderListing>();

function listCacheKey(directory: string, showHidden: boolean): string {
  return `${directory}\0${showHidden ? "1" : "0"}`;
}

/**
 * Drop cached `listFolder` entries for `directory` (and any cached child
 * folders under it), or clear the entire cache when called with no argument.
 */
export function invalidateListFolderCache(directory?: string): void {
  if (directory === undefined) {
    listFolderCache.clear();
    return;
  }
  const normalized = nodePath.resolve(directory);
  listFolderCache.delete(listCacheKey(normalized, false));
  listFolderCache.delete(listCacheKey(normalized, true));
  const prefix = normalized.endsWith(nodePath.sep) ? normalized : `${normalized}${nodePath.sep}`;
  for (const key of listFolderCache.keys()) {
    if (key.startsWith(prefix)) {
      listFolderCache.delete(key);
    }
  }
}

function storeListCache(key: string, value: CachedFolderListing): void {
  listFolderCache.delete(key);
  listFolderCache.set(key, value);
  if (listFolderCache.size > LIST_CACHE_MAX_ENTRIES) {
    const oldest = listFolderCache.keys().next().value;
    if (oldest !== undefined) {
      listFolderCache.delete(oldest);
    }
  }
}

export function toFilesEntry(
  rootReal: string,
  fullPath: string,
  stats: Stats,
  isSymlink: boolean,
): FilesEntry {
  const isDirectory = stats.isDirectory();
  return {
    name: nodePath.basename(fullPath),
    path: fullPath,
    kind: isDirectory ? "directory" : "file",
    size: isDirectory ? 0 : Math.max(0, Math.trunc(stats.size)),
    // mtimeMs, not the lazy `mtime` getter (see nodeStatsGuard.ts).
    modifiedAt: new Date(Math.round(stats.mtimeMs)).toISOString(),
    hidden: isHiddenPath(rootReal, fullPath),
    isSymlink,
  };
}

/** Entry for a path that is already resolved inside the root. */
export async function statResolved(rootReal: string, resolved: string): Promise<FilesEntry> {
  const stats = await fsPromises.stat(resolved);
  return toFilesEntry(rootReal, resolved, stats, false);
}

async function entryForDirent(
  rootReal: string,
  directory: string,
  dirent: Dirent,
): Promise<FilesEntry | null> {
  const fullPath = nodePath.join(directory, dirent.name);
  try {
    if (dirent.isSymbolicLink()) {
      // Show the link as what it points to; a dangling link is left out.
      const stats = await fsPromises.stat(fullPath);
      return toFilesEntry(rootReal, fullPath, stats, true);
    }
    if (!dirent.isFile() && !dirent.isDirectory()) return null; // sockets, fifos, devices
    const stats = await fsPromises.lstat(fullPath);
    return toFilesEntry(rootReal, fullPath, stats, false);
  } catch {
    return null;
  }
}

/**
 * Checks per folder item at a time: a folder of thousands (Downloads, a photo
 * dump) used to queue them all at once on Node's few I/O threads, and every
 * other file call of the daemon waited behind them.
 */
const LIST_STAT_CONCURRENCY = 32;

async function mapLimited<T, R>(
  items: ReadonlyArray<T>,
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = Array.from<R>({ length: items.length });
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

function sortEntries(entries: FilesEntry[]): FilesEntry[] {
  return entries.toSorted((left, right) => {
    if (left.kind !== right.kind) return left.kind === "directory" ? -1 : 1;
    return ENTRY_NAME_COLLATOR.compare(left.name, right.name);
  });
}

export async function listFolder(
  rootReal: string,
  input: { readonly path?: string | undefined; readonly showHidden?: boolean | undefined },
): Promise<FilesListResult> {
  const directory = await resolveInsideRoot(rootReal, input.path ?? rootReal);
  const stats = await fsPromises.stat(directory);
  if (!stats.isDirectory()) {
    throw new FilesPathError("not_a_folder", "This is a file, not a folder.");
  }

  const showHidden = input.showHidden === true;
  const cacheKey = listCacheKey(directory, showHidden);
  const now = Date.now();
  const cached = listFolderCache.get(cacheKey);
  if (
    cached &&
    cached.rootReal === rootReal &&
    cached.mtimeMs === stats.mtimeMs &&
    cached.ctimeMs === stats.ctimeMs &&
    now - cached.cachedAt < LIST_CACHE_TTL_MS
  ) {
    // Refresh LRU recency.
    listFolderCache.delete(cacheKey);
    listFolderCache.set(cacheKey, cached);
    return {
      path: directory,
      rootPath: rootReal,
      parentPath: directory === rootReal ? null : nodePath.dirname(directory),
      entries: [...cached.entries],
    };
  }

  let dirents: Dirent[];
  try {
    dirents = await fsPromises.readdir(directory, { withFileTypes: true });
  } catch (cause) {
    throw new FilesPathError(
      "forbidden",
      `Can't open this folder${cause instanceof Error && "code" in cause ? ` (${String((cause as NodeJS.ErrnoException).code)})` : ""}.`,
    );
  }
  const visible = showHidden ? dirents : dirents.filter((dirent) => !dirent.name.startsWith("."));
  const entries = (
    await mapLimited(visible, LIST_STAT_CONCURRENCY, (dirent) =>
      entryForDirent(rootReal, directory, dirent),
    )
  ).filter((entry): entry is FilesEntry => entry !== null);
  const sorted = sortEntries(entries);
  storeListCache(cacheKey, {
    rootReal,
    mtimeMs: stats.mtimeMs,
    ctimeMs: stats.ctimeMs,
    cachedAt: Date.now(),
    entries: sorted,
  });

  return {
    path: directory,
    rootPath: rootReal,
    parentPath: directory === rootReal ? null : nodePath.dirname(directory),
    entries: [...sorted],
  };
}

export async function statPath(rootReal: string, target: string): Promise<FilesEntry> {
  return statResolved(rootReal, await resolveInsideRoot(rootReal, target));
}

export async function createFolder(
  rootReal: string,
  input: { readonly parentPath: string; readonly name: string },
): Promise<FilesEntry> {
  const name = validateEntryName(input.name);
  const parent = await resolveInsideRoot(rootReal, input.parentPath);
  const destination = nodePath.join(parent, name);
  try {
    await fsPromises.mkdir(destination);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "EEXIST") {
      throw new FilesPathError("exists", `“${name}” already exists here.`);
    }
    throw cause;
  }
  invalidateListFolderCache(parent);
  return statResolved(rootReal, destination);
}

async function sameFile(left: string, right: string): Promise<boolean> {
  try {
    const [a, b] = await Promise.all([fsPromises.stat(left), fsPromises.stat(right)]);
    return a.ino === b.ino && a.dev === b.dev;
  } catch {
    return false;
  }
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await fsPromises.lstat(target);
    return true;
  } catch {
    return false;
  }
}

/** Rename across devices: copy, then remove the original. */
async function renameOrCopy(source: string, destination: string): Promise<void> {
  try {
    await fsPromises.rename(source, destination);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== "EXDEV") throw cause;
    await fsPromises.cp(source, destination, { recursive: true, errorOnExist: true, force: false });
    await fsPromises.rm(source, { recursive: true, force: true });
  }
}

/**
 * Put `source` at `destination` honouring the conflict policy. Returns the
 * path it actually landed at (differs under `keepBoth`).
 */
async function placeAt(
  source: string,
  destination: string,
  onConflict: FilesConflictPolicy,
): Promise<string> {
  if (source === destination) return destination;
  // Case-only rename on a case-insensitive disk: the "existing" file is itself.
  if ((await pathExists(destination)) && !(await sameFile(source, destination))) {
    const name = nodePath.basename(destination);
    if (onConflict === "fail") {
      throw new FilesPathError("exists", `“${name}” already exists here.`);
    }
    if (onConflict === "keepBoth") {
      const free = await uniqueDestination(nodePath.dirname(destination), name);
      await renameOrCopy(source, free);
      return free;
    }
    const [sourceStats, destinationStats] = await Promise.all([
      fsPromises.stat(source),
      fsPromises.stat(destination),
    ]);
    if (sourceStats.isDirectory() || destinationStats.isDirectory()) {
      throw new FilesPathError(
        "exists",
        `“${name}” already exists here, and folders can't be replaced. Rename one of them first.`,
      );
    }
    // rename(2) over an existing file is atomic: readers see old or new, never half.
  }
  await renameOrCopy(source, destination);
  return destination;
}

export async function renameEntry(
  rootReal: string,
  input: {
    readonly path: string;
    readonly newName: string;
    readonly onConflict?: FilesConflictPolicy | undefined;
  },
): Promise<{ readonly from: string; readonly entry: FilesEntry }> {
  const name = validateEntryName(input.newName);
  const source = await resolveInsideRoot(rootReal, input.path);
  if (source === rootReal) {
    throw new FilesPathError("forbidden", "The home folder can't be renamed.");
  }
  const destination = nodePath.join(nodePath.dirname(source), name);
  const landed = await placeAt(source, destination, input.onConflict ?? "fail");
  invalidateListFolderCache(nodePath.dirname(source));
  invalidateListFolderCache(source);
  invalidateListFolderCache(nodePath.dirname(landed));
  invalidateFilesRecentCache();
  return { from: source, entry: await statResolved(rootReal, landed) };
}

export interface MovedEntry {
  readonly from: string;
  readonly entry: FilesEntry;
}

/** One after another; `moved` has those already there, also when it stops midway. */
export async function moveEntries(
  rootReal: string,
  input: {
    readonly paths: ReadonlyArray<string>;
    readonly destinationPath: string;
    readonly onConflict?: FilesConflictPolicy | undefined;
  },
  moved: Array<MovedEntry> = [],
): Promise<ReadonlyArray<MovedEntry>> {
  const destinationDir = await resolveInsideRoot(rootReal, input.destinationPath);
  if (!(await fsPromises.stat(destinationDir)).isDirectory()) {
    throw new FilesPathError("not_a_folder", "Items can only be moved into a folder.");
  }
  try {
    for (const rawPath of input.paths) {
      const source = await resolveInsideRoot(rootReal, rawPath);
      if (source === rootReal) {
        throw new FilesPathError("forbidden", "The home folder can't be moved.");
      }
      if (isSameOrInside(destinationDir, source)) {
        throw new FilesPathError(
          "forbidden",
          `“${nodePath.basename(source)}” can't be moved into itself.`,
        );
      }
      if (nodePath.dirname(source) === destinationDir) {
        moved.push({ from: source, entry: await statResolved(rootReal, source) });
        continue;
      }
      const landed = await placeAt(
        source,
        nodePath.join(destinationDir, nodePath.basename(source)),
        input.onConflict ?? "keepBoth",
      );
      invalidateListFolderCache(nodePath.dirname(source));
      invalidateListFolderCache(source);
      moved.push({ from: source, entry: await statResolved(rootReal, landed) });
    }
  } finally {
    invalidateListFolderCache(destinationDir);
    invalidateFilesRecentCache();
  }
  return moved;
}

/** One after another; `deleted` has those already gone, also when it stops midway. */
export async function deleteEntries(
  rootReal: string,
  paths: ReadonlyArray<string>,
  deleted: Array<string> = [],
): Promise<ReadonlyArray<string>> {
  const resolved: string[] = [];
  for (const rawPath of paths) {
    const target = await resolveInsideRoot(rootReal, rawPath);
    if (target === rootReal) {
      throw new FilesPathError("forbidden", "The home folder can't be deleted.");
    }
    resolved.push(target);
  }
  for (const target of resolved) {
    try {
      await fsPromises.rm(target, { recursive: true, force: true });
    } finally {
      // Also when it failed: a part of the folder may be gone.
      invalidateListFolderCache(nodePath.dirname(target));
      invalidateListFolderCache(target);
      invalidateFilesRecentCache();
    }
    deleted.push(target);
  }
  return deleted;
}

export async function searchByName(
  rootReal: string,
  input: {
    readonly path?: string | undefined;
    readonly query: string;
    readonly showHidden?: boolean | undefined;
    readonly limit?: number | undefined;
  },
): Promise<FilesSearchResult> {
  const start = await resolveInsideRoot(rootReal, input.path ?? rootReal);
  const macOsHomePaths = await resolveMacOsHomePaths();
  const needles = fileNameNeedles(input.query);
  const limit = input.limit ?? SEARCH_DEFAULT_LIMIT;
  const deadline = Date.now() + SEARCH_BUDGET_MS;
  const results: FilesEntry[] = [];
  const queue: string[] = [start];
  let head = 0;
  let visited = 0;
  let truncated = false;
  const notSearched: string[] = [];

  while (head < queue.length) {
    if (results.length >= limit || visited >= SEARCH_MAX_VISITED || Date.now() > deadline) {
      truncated = true;
      break;
    }

    const batchEnd = Math.min(queue.length, head + SEARCH_READDIR_CONCURRENCY);
    const batch = queue.slice(head, batchEnd);
    head = batchEnd;

    const direntLists = await Promise.all(
      batch.map((directory) =>
        fsPromises.readdir(directory, { withFileTypes: true }).catch(() => null),
      ),
    );

    const waveMatches: Array<{ readonly directory: string; readonly dirent: Dirent }> = [];
    for (let batchIndex = 0; batchIndex < batch.length; batchIndex += 1) {
      const directory = batch[batchIndex]!;
      const dirents = direntLists[batchIndex];
      if (!dirents) continue;

      for (const dirent of dirents) {
        if (visited >= SEARCH_MAX_VISITED || Date.now() > deadline) {
          truncated = true;
          break;
        }
        visited += 1;
        if (!input.showHidden && dirent.name.startsWith(".")) continue;
        const fullPath = nodePath.join(directory, dirent.name);
        // Real folders only: following symlinked folders could loop or leave the root.
        if (dirent.isDirectory() && !SEARCH_SKIP_DIRS.has(dirent.name)) {
          if (
            isMacOsHomeDirectory(directory, macOsHomePaths) &&
            MACOS_HOME_TCC_SKIP_DIRS.has(dirent.name)
          ) {
            if (MACOS_HOME_PERSONAL_DIRS.has(dirent.name)) notSearched.push(dirent.name);
          } else {
            queue.push(fullPath);
          }
        }
        if (fileNameMatches(dirent.name, needles)) {
          waveMatches.push({ directory, dirent });
        }
      }
      if (truncated) break;
    }

    if (waveMatches.length > 0 && results.length < limit) {
      // Stat matches in bounded parallel chunks so we never over-stat thousands
      // of matches past `limit` while still staying fast on large result sets.
      let matchCursor = 0;
      while (matchCursor < waveMatches.length && results.length < limit) {
        const remaining = limit - results.length;
        const chunkSize = Math.min(
          waveMatches.length - matchCursor,
          Math.max(remaining, SEARCH_STAT_CONCURRENCY),
        );
        const chunk = waveMatches.slice(matchCursor, matchCursor + chunkSize);
        matchCursor += chunkSize;

        const entries = await mapLimited(chunk, SEARCH_STAT_CONCURRENCY, ({ directory, dirent }) =>
          entryForDirent(rootReal, directory, dirent),
        );
        for (let i = 0; i < entries.length; i += 1) {
          const entry = entries[i];
          if (!entry) continue;
          if (results.length < limit) {
            results.push(entry);
          } else {
            truncated = true;
            break;
          }
        }
        if (results.length >= limit && matchCursor < waveMatches.length) {
          truncated = true;
          break;
        }
      }
    }

    if (truncated) break;
  }

  return {
    entries: sortEntries(results),
    truncated,
    ...(notSearched.length > 0 ? { notSearched: notSearched.toSorted() } : {}),
  };
}
