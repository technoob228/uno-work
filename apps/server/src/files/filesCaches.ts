/**
 * Shared in-process cache helpers for the Files and Workspace file layers.
 *
 * Kept dependency-free so `WorkspaceFileSystem`, `atomicWrite`, `fileManager`,
 * `FilesService`, and `FilesRecentService` can share invalidation hooks and
 * stat-validated SHA-256 memos without circular imports.
 *
 * @module files/filesCaches
 */
import type { Stats } from "node:fs";

const SHA256_CACHE_MAX_ENTRIES = 512;

interface CachedSha256Entry {
  readonly ino: number;
  readonly size: number;
  readonly mtimeMs: number;
  readonly sha256: string;
}

const sha256Cache = new Map<string, CachedSha256Entry>();

/** Monotonic epoch bumped whenever files are written, renamed, moved, or deleted. */
let filesRecentCacheEpoch = 0;

export function getFilesRecentCacheEpoch(): number {
  return filesRecentCacheEpoch;
}

export function invalidateFilesRecentCache(): void {
  filesRecentCacheEpoch += 1;
}

export function lookupCachedFileSha256(
  filePath: string,
  stats: Pick<Stats, "ino" | "size" | "mtimeMs">,
): string | null {
  const entry = sha256Cache.get(filePath);
  if (!entry) return null;
  if (entry.ino !== stats.ino || entry.size !== stats.size || entry.mtimeMs !== stats.mtimeMs) {
    sha256Cache.delete(filePath);
    return null;
  }
  // Refresh LRU recency.
  sha256Cache.delete(filePath);
  sha256Cache.set(filePath, entry);
  return entry.sha256;
}

export function rememberCachedFileSha256(
  filePath: string,
  stats: Pick<Stats, "ino" | "size" | "mtimeMs">,
  sha256: string,
): void {
  sha256Cache.delete(filePath);
  sha256Cache.set(filePath, {
    ino: stats.ino,
    size: stats.size,
    mtimeMs: stats.mtimeMs,
    sha256,
  });
  if (sha256Cache.size > SHA256_CACHE_MAX_ENTRIES) {
    const oldest = sha256Cache.keys().next().value;
    if (oldest !== undefined) {
      sha256Cache.delete(oldest);
    }
  }
}

export function invalidateCachedFileSha256(filePath?: string): void {
  if (filePath === undefined) {
    sha256Cache.clear();
    return;
  }
  sha256Cache.delete(filePath);
}

/** Weak ETag derived purely from file stat metadata (zero content read). */
export function weakFileEtag(stats: Pick<Stats, "ino" | "size" | "mtimeMs">): string {
  return `W/"${stats.ino}-${stats.size}-${Math.trunc(stats.mtimeMs)}"`;
}

function stripWeakPrefix(tag: string): string {
  const trimmed = tag.trim();
  if (trimmed.startsWith("W/") || trimmed.startsWith("w/")) {
    return trimmed.slice(2).trim();
  }
  return trimmed;
}

/**
 * Weak ETag comparison per RFC 9110 §8.8.3.2 & §13.1.2 (`If-None-Match` /
 * `If-Match`). Handles `*`, comma-separated tag lists, and weak/strong forms.
 */
export function etagMatches(header: string | undefined, currentEtag: string): boolean {
  if (!header) return false;
  const trimmed = header.trim();
  if (trimmed === "*") return true;
  const currentOpaque = stripWeakPrefix(currentEtag);
  for (const part of trimmed.split(",")) {
    const candidate = stripWeakPrefix(part);
    if (candidate.length > 0 && candidate === currentOpaque) {
      return true;
    }
  }
  return false;
}
