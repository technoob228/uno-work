/**
 * Atomic, symlink-preserving, conflict-checked file writer shared across
 * `WorkspaceFileSystem` (WS RPC `projects.writeFile`) and `PUT /api/files/raw`.
 *
 * Guarantees:
 * - Writes to an exclusively-created sibling temp file in the real target
 *   directory, then performs an atomic `rename(2)` — eliminates 0-byte or
 *   half-written files on crash, dropped connection, or `ENOSPC`.
 * - Resolves symlink targets before writing so symlinks remain symlinks instead
 *   of being replaced by regular files.
 * - Preserves POSIX mode bits (e.g. `0755`, `0600`) and refuses to overwrite
 *   read-only files (`access(W_OK)`).
 * - Serializes concurrent writes to the same target path in-process and checks
 *   optional `expectedSha256` / `If-Match` before writing to return a clean
 *   conflict instead of silently clobbering concurrent edits.
 *
 * @module files/atomicWrite
 */
import { createHash, randomBytes } from "node:crypto";
import * as NFS from "node:fs";
import type { Stats } from "node:fs";
import fsPromises from "node:fs/promises";
import nodePath from "node:path";

import { invalidateListFolderCache } from "./fileManager.ts";
import {
  etagMatches,
  invalidateFilesRecentCache,
  lookupCachedFileSha256,
  rememberCachedFileSha256,
  weakFileEtag,
} from "./filesCaches.ts";

const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/i;

export function sha256Hex(data: Uint8Array | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

export interface AtomicWriteConflict {
  readonly currentSha256: string;
  readonly currentMtimeMs: number;
  readonly size: number;
}

export type AtomicWriteResult =
  | {
      readonly kind: "written";
      readonly realPath: string;
      readonly mtimeMs: number;
      readonly sha256: string;
      readonly size: number;
      readonly stats: Stats;
    }
  | {
      readonly kind: "conflict";
      readonly conflict: AtomicWriteConflict;
    };

const fileLocks = new Map<string, Promise<unknown>>();

async function withFileLock<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = fileLocks.get(key) ?? Promise.resolve();
  const run = previous.then(task, task);
  const tail = run.catch(() => undefined);
  fileLocks.set(key, tail);
  try {
    return await run;
  } finally {
    if (fileLocks.get(key) === tail) {
      fileLocks.delete(key);
    }
  }
}

async function resolveSymlinkTarget(targetPath: string): Promise<string> {
  try {
    const linkStat = await fsPromises.lstat(targetPath);
    if (!linkStat.isSymbolicLink()) {
      return targetPath;
    }
    try {
      return await fsPromises.realpath(targetPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        // Dangling symlink: resolve relative to the symlink's own directory so
        // creating the file populates the symlink target instead of replacing
        // the symlink itself.
        const rawTarget = await fsPromises.readlink(targetPath);
        return nodePath.resolve(nodePath.dirname(targetPath), rawTarget);
      }
      throw error;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return targetPath;
    }
    throw error;
  }
}

async function readOrLookupSha256(filePath: string, stats: Stats): Promise<string> {
  const cached = lookupCachedFileSha256(filePath, stats);
  if (cached !== null) return cached;
  const bytes = await fsPromises.readFile(filePath);
  const digest = sha256Hex(bytes);
  rememberCachedFileSha256(filePath, stats, digest);
  return digest;
}

function extractIfMatchSha256(ifMatch: string): string | null {
  let candidate = ifMatch.trim();
  if (candidate.startsWith("W/") || candidate.startsWith("w/")) {
    candidate = candidate.slice(2).trim();
  }
  if (candidate.startsWith('"') && candidate.endsWith('"') && candidate.length >= 2) {
    candidate = candidate.slice(1, -1).trim();
  }
  return SHA256_HEX_PATTERN.test(candidate) ? candidate.toLowerCase() : null;
}

export async function atomicWriteFile(input: {
  readonly targetPath: string;
  readonly data: Uint8Array | Buffer;
  readonly expectedSha256?: string | undefined;
  readonly ifMatch?: string | undefined;
  readonly createParentDirs?: boolean | undefined;
}): Promise<AtomicWriteResult> {
  const realPath = await resolveSymlinkTarget(input.targetPath);
  const realDir = nodePath.dirname(realPath);
  if (input.createParentDirs) {
    await fsPromises.mkdir(realDir, { recursive: true });
  }

  return withFileLock(realPath, async () => {
    let existingStat: Stats | null = null;
    try {
      existingStat = await fsPromises.stat(realPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error;
      }
    }

    if (existingStat?.isDirectory()) {
      const err = new Error(
        `EISDIR: illegal operation on a directory, open '${realPath}'`,
      ) as NodeJS.ErrnoException;
      err.code = "EISDIR";
      throw err;
    }

    if (existingStat) {
      // `rename(2)` only checks write permission on the parent directory, so
      // check `W_OK` explicitly to avoid silently overwriting read-only files.
      await fsPromises.access(realPath, NFS.constants.W_OK);
    }

    const expectedSha = input.expectedSha256?.trim().toLowerCase() || undefined;
    const rawIfMatch = input.ifMatch?.trim() || undefined;

    if (expectedSha !== undefined || rawIfMatch !== undefined) {
      if (!existingStat) {
        return {
          kind: "conflict",
          conflict: { currentSha256: "", currentMtimeMs: 0, size: 0 },
        };
      }

      const ifMatchSha = rawIfMatch && rawIfMatch !== "*" ? extractIfMatchSha256(rawIfMatch) : null;
      if (rawIfMatch && rawIfMatch !== "*" && ifMatchSha === null) {
        const currentEtag = weakFileEtag(existingStat);
        if (!etagMatches(rawIfMatch, currentEtag)) {
          const currentSha256 = await readOrLookupSha256(realPath, existingStat);
          return {
            kind: "conflict",
            conflict: {
              currentSha256,
              currentMtimeMs: existingStat.mtimeMs,
              size: Math.max(0, Math.trunc(existingStat.size)),
            },
          };
        }
      }

      const requiredSha = expectedSha ?? ifMatchSha;
      if (requiredSha !== undefined && requiredSha !== null) {
        const currentSha256 = await readOrLookupSha256(realPath, existingStat);
        if (
          (expectedSha !== undefined && currentSha256 !== expectedSha) ||
          (ifMatchSha !== null && currentSha256 !== ifMatchSha)
        ) {
          return {
            kind: "conflict",
            conflict: {
              currentSha256,
              currentMtimeMs: existingStat.mtimeMs,
              size: Math.max(0, Math.trunc(existingStat.size)),
            },
          };
        }
      }
    }

    const existingMode = existingStat ? existingStat.mode & 0o777 : undefined;
    // Short ASCII temp name stays well below NAME_MAX (255 bytes) even when the
    // target file has a long multibyte UTF-8 (e.g. Cyrillic) filename.
    const tempPath = nodePath.join(
      realDir,
      `.uno-tmp-${process.pid}-${randomBytes(8).toString("hex")}`,
    );

    try {
      await fsPromises.writeFile(tempPath, input.data, {
        flag: "wx",
        ...(existingMode !== undefined ? { mode: existingMode } : {}),
      });
      if (existingMode !== undefined) {
        await fsPromises.chmod(tempPath, existingMode);
      }
      await fsPromises.rename(tempPath, realPath);
    } catch (error) {
      await fsPromises.rm(tempPath, { force: true }).catch(() => undefined);
      throw error;
    }

    const afterStat = await fsPromises.stat(realPath);
    const sha256 = sha256Hex(input.data);
    rememberCachedFileSha256(realPath, afterStat, sha256);
    if (input.targetPath !== realPath) {
      rememberCachedFileSha256(input.targetPath, afterStat, sha256);
    }

    invalidateListFolderCache(realDir);
    const originalDir = nodePath.dirname(input.targetPath);
    if (originalDir !== realDir) {
      invalidateListFolderCache(originalDir);
    }
    invalidateFilesRecentCache();

    return {
      kind: "written",
      realPath,
      mtimeMs: afterStat.mtimeMs,
      sha256,
      size: Math.max(0, Math.trunc(afterStat.size)),
      stats: afterStat,
    };
  });
}
