import * as OS from "node:os";
import * as NFS from "node:fs";
import fsPromises from "node:fs/promises";

import { Cause, Duration, Effect, FileSystem, Layer, Path, Queue, Stream } from "effect";

import {
  FILESYSTEM_READ_FILE_DEFAULT_MAX_BYTES,
  type FilesystemWatchFileEvent,
} from "@t3tools/contracts";

import { atomicWriteFile, sha256Hex } from "../../files/atomicWrite.ts";
import { invalidateListFolderCache } from "../../files/fileManager.ts";
import {
  invalidateCachedFileSha256,
  invalidateFilesRecentCache,
  lookupCachedFileSha256,
  rememberCachedFileSha256,
} from "../../files/filesCaches.ts";
import { MIME_BY_EXT } from "../../files/mimeTypes.ts";
import {
  WorkspaceFileConflictError,
  WorkspaceFileSystem,
  WorkspaceFileSystemError,
  WorkspaceReadFileError,
  WorkspaceWatchFileError,
  type WorkspaceFileSystemShape,
} from "../Services/WorkspaceFileSystem.ts";
import { WorkspaceEntries } from "../Services/WorkspaceEntries.ts";
import { WorkspacePaths } from "../Services/WorkspacePaths.ts";

const TEXT_EXTENSIONS = new Set([
  ".md",
  ".markdown",
  ".txt",
  ".log",
  ".csv",
  ".tsv",
  ".json",
  ".yaml",
  ".yml",
  ".toml",
  ".ini",
  ".cfg",
  ".conf",
  ".env",
  ".html",
  ".htm",
  ".xml",
  ".svg",
  ".css",
  ".scss",
  ".less",
  ".js",
  ".cjs",
  ".mjs",
  ".jsx",
  ".ts",
  ".tsx",
  ".py",
  ".go",
  ".rs",
  ".rb",
  ".java",
  ".kt",
  ".swift",
  ".c",
  ".h",
  ".cpp",
  ".hpp",
  ".cs",
  ".php",
  ".sh",
  ".bash",
  ".zsh",
  ".fish",
  ".sql",
  ".graphql",
  ".vue",
  ".svelte",
  ".dockerfile",
  ".gitignore",
  ".editorconfig",
]);

function expandHomePath(input: string, path: Path.Path): string {
  if (input === "~") {
    return OS.homedir();
  }
  if (input.startsWith("~/") || input.startsWith("~\\")) {
    return path.join(OS.homedir(), input.slice(2));
  }
  return input;
}

function guessEncodingByExt(ext: string): "utf8" | "base64" {
  if (TEXT_EXTENSIONS.has(ext)) {
    return "utf8";
  }
  if (ext in MIME_BY_EXT) {
    return MIME_BY_EXT[ext]!.startsWith("text/") ? "utf8" : "base64";
  }
  return "utf8";
}

function detectEncoding(buffer: Buffer, ext: string): "utf8" | "base64" {
  if (TEXT_EXTENSIONS.has(ext)) {
    return "utf8";
  }
  if (ext in MIME_BY_EXT) {
    return MIME_BY_EXT[ext]!.startsWith("text/") ? "utf8" : "base64";
  }
  const sample = buffer.subarray(0, Math.min(buffer.length, 8192));
  for (let i = 0; i < sample.length; i += 1) {
    if (sample[i] === 0) {
      return "base64";
    }
  }
  return "utf8";
}

/**
 * Trim an incomplete trailing multibyte UTF-8 sequence created when slicing a
 * file at an arbitrary byte limit, so Cyrillic/CJK/emoji text never ends with
 * the replacement character `\uFFFD`.
 */
export function trimIncompleteTrailingUtf8(buffer: Buffer): Buffer {
  if (buffer.length === 0) return buffer;
  let leadIndex = buffer.length - 1;
  let continuationCount = 0;
  while (leadIndex >= 0 && continuationCount < 4 && (buffer[leadIndex]! & 0xc0) === 0x80) {
    leadIndex -= 1;
    continuationCount += 1;
  }
  if (leadIndex < 0) {
    return continuationCount <= 3 ? buffer.subarray(0, 0) : buffer;
  }
  const lead = buffer[leadIndex]!;
  let expectedLength = 1;
  if ((lead & 0x80) === 0x00) {
    expectedLength = 1;
  } else if ((lead & 0xe0) === 0xc0) {
    expectedLength = 2;
  } else if ((lead & 0xf0) === 0xe0) {
    expectedLength = 3;
  } else if ((lead & 0xf8) === 0xf0) {
    expectedLength = 4;
  } else {
    return buffer;
  }
  const actualLength = buffer.length - leadIndex;
  return actualLength < expectedLength ? buffer.subarray(0, leadIndex) : buffer;
}

/**
 * Compare an `fs.watch` event filename against the watched basename using
 * Unicode NFC normalization so macOS APFS/HFS+ NFD events (`мои\u0306.md`,
 * `отче\u0308т.md`) match NFC paths (`мой.md`, `отчёт.md`).
 */
export function matchesWatchedFileName(
  changed: string | Buffer | null,
  targetFileName: string,
): boolean {
  if (changed == null) return true;
  return changed.toString().normalize("NFC") === targetFileName.normalize("NFC");
}

export const makeWorkspaceFileSystem = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const workspacePaths = yield* WorkspacePaths;
  const workspaceEntries = yield* WorkspaceEntries;

  const writeFile: WorkspaceFileSystemShape["writeFile"] = Effect.fn(
    "WorkspaceFileSystem.writeFile",
  )(function* (input) {
    // `~` is expanded here for the same reason readFile does it: clients hand
    // us the project root they were given, and project roots may be stored with
    // a home-relative prefix. Without this the write lands in a directory
    // literally named "~" next to the server process.
    const target = yield* workspacePaths.resolveRelativePathWithinRoot({
      workspaceRoot: expandHomePath(input.cwd, path),
      relativePath: input.relativePath,
    });

    const toWriteError = (cause: unknown) =>
      new WorkspaceFileSystemError({
        cwd: input.cwd,
        relativePath: input.relativePath,
        operation: "workspaceFileSystem.writeFile",
        detail: cause instanceof Error ? cause.message : String(cause),
        cause,
      });

    const data = Buffer.from(input.contents, input.encoding === "base64" ? "base64" : "utf8");

    if (input.mode === "append") {
      yield* fileSystem.makeDirectory(path.dirname(target.absolutePath), { recursive: true }).pipe(
        Effect.mapError(
          (cause) =>
            new WorkspaceFileSystemError({
              cwd: input.cwd,
              relativePath: input.relativePath,
              operation: "workspaceFileSystem.makeDirectory",
              detail: cause.message,
              cause,
            }),
        ),
      );
      const stat = yield* Effect.tryPromise({
        try: async () => {
          await fsPromises.appendFile(target.absolutePath, data);
          invalidateCachedFileSha256(target.absolutePath);
          invalidateListFolderCache(path.dirname(target.absolutePath));
          invalidateFilesRecentCache();
          return fsPromises.stat(target.absolutePath);
        },
        catch: toWriteError,
      });
      yield* workspaceEntries.invalidate(input.cwd);
      return {
        relativePath: target.relativePath,
        mtimeMs: stat.mtimeMs,
        size: Math.max(0, Math.trunc(stat.size)),
      };
    }

    const result = yield* Effect.tryPromise({
      try: () =>
        atomicWriteFile({
          targetPath: target.absolutePath,
          data,
          expectedSha256: input.expectedSha256,
          createParentDirs: true,
        }),
      catch: toWriteError,
    });

    if (result.kind === "conflict") {
      return yield* new WorkspaceFileConflictError({
        cwd: input.cwd,
        relativePath: target.relativePath,
        message: "File changed on disk since it was read.",
        code: "CONFLICT",
        conflict: result.conflict,
      });
    }

    yield* workspaceEntries.invalidate(input.cwd);
    return {
      relativePath: target.relativePath,
      mtimeMs: result.mtimeMs,
      sha256: result.sha256,
      size: result.size,
    };
  });

  const readFile: WorkspaceFileSystemShape["readFile"] = Effect.fn("WorkspaceFileSystem.readFile")(
    function* (input) {
      const expanded = expandHomePath(input.path, path);
      const absolutePath = path.resolve(expanded);
      const maxBytes = input.maxBytes ?? FILESYSTEM_READ_FILE_DEFAULT_MAX_BYTES;

      const stat = yield* Effect.tryPromise({
        try: () => fsPromises.stat(absolutePath),
        catch: (cause) =>
          new WorkspaceReadFileError({
            path: absolutePath,
            operation: "workspaceFileSystem.readFile.stat",
            detail: `Unable to stat '${absolutePath}': ${cause instanceof Error ? cause.message : String(cause)}`,
            cause,
          }),
      });

      if (!stat.isFile()) {
        return yield* new WorkspaceReadFileError({
          path: absolutePath,
          operation: "workspaceFileSystem.readFile.notFile",
          detail: `Path '${absolutePath}' is not a file.`,
        });
      }

      const writable = yield* Effect.promise(() =>
        fsPromises.access(absolutePath, NFS.constants.W_OK).then(
          () => true,
          () => false,
        ),
      );

      const size = Math.max(0, Math.trunc(stat.size));
      const mtimeMs = stat.mtimeMs;
      const truncated = size > maxBytes;
      const bytesToRead = truncated ? maxBytes : size;
      const ext = path.extname(absolutePath).toLowerCase();
      const mimeType = MIME_BY_EXT[ext];
      const expectedSha = input.expectedSha256?.trim().toLowerCase() || undefined;
      const cachedSha256 = lookupCachedFileSha256(absolutePath, stat);

      // Fast-path: skip reading/base64-encoding the file when `ifModifiedSinceMs`
      // or a stat-validated `expectedSha256` matches current disk state.
      if (
        input.ifModifiedSinceMs !== undefined &&
        mtimeMs <= input.ifModifiedSinceMs &&
        (expectedSha === undefined || cachedSha256 === null || cachedSha256 === expectedSha)
      ) {
        return {
          content: "",
          encoding: guessEncodingByExt(ext),
          size,
          truncated,
          ...(mimeType ? { mimeType } : {}),
          mtimeMs,
          ...(cachedSha256 !== null ? { sha256: cachedSha256 } : {}),
          writable,
          unchanged: true,
        };
      }

      if (expectedSha !== undefined && cachedSha256 !== null && cachedSha256 === expectedSha) {
        return {
          content: "",
          encoding: guessEncodingByExt(ext),
          size,
          truncated,
          ...(mimeType ? { mimeType } : {}),
          mtimeMs,
          sha256: cachedSha256,
          writable,
          unchanged: true,
        };
      }

      const buffer = yield* Effect.tryPromise({
        try: async () => {
          const handle = await fsPromises.open(absolutePath, "r");
          try {
            const target = Buffer.alloc(bytesToRead);
            const { bytesRead } = await handle.read(target, 0, bytesToRead, 0);
            return bytesRead === bytesToRead ? target : target.subarray(0, bytesRead);
          } finally {
            await handle.close();
          }
        },
        catch: (cause) =>
          new WorkspaceReadFileError({
            path: absolutePath,
            operation: "workspaceFileSystem.readFile.read",
            detail: `Unable to read '${absolutePath}': ${cause instanceof Error ? cause.message : String(cause)}`,
            cause,
          }),
      });

      let sha256: string | undefined;
      if (!truncated) {
        sha256 = sha256Hex(buffer);
        rememberCachedFileSha256(absolutePath, stat, sha256);
      }

      const encoding = detectEncoding(buffer, ext);

      if (expectedSha !== undefined && sha256 !== undefined && sha256 === expectedSha) {
        return {
          content: "",
          encoding,
          size,
          truncated: false,
          ...(mimeType ? { mimeType } : {}),
          mtimeMs,
          sha256,
          writable,
          unchanged: true,
        };
      }

      const decodeBuffer =
        encoding === "utf8" && truncated ? trimIncompleteTrailingUtf8(buffer) : buffer;
      const content =
        encoding === "utf8" ? decodeBuffer.toString("utf8") : decodeBuffer.toString("base64");

      return {
        content,
        encoding,
        size,
        truncated,
        ...(mimeType ? { mimeType } : {}),
        mtimeMs,
        ...(sha256 !== undefined ? { sha256 } : {}),
        writable,
      };
    },
  );

  // Наблюдаем родительскую директорию, а не сам файл: редакторы и атомарные
  // записи (rename поверх файла) ломают watch, повешенный на сам inode.
  //
  // Важно для перформанса: watch строго НЕ рекурсивный. effect-овский
  // fileSystem.watch включает recursive:true, из-за чего watch на файле в
  // корне проекта потянул бы за собой node_modules и всё поддерево (тысячи
  // лишних событий, упор в лимит inotify на Linux). Здесь следим только за
  // содержимым самой директории файла.
  const watchFile: WorkspaceFileSystemShape["watchFile"] = (input) => {
    const expanded = expandHomePath(input.path, path);
    const absolutePath = path.resolve(expanded);
    const parentDir = path.dirname(absolutePath);
    const normalizedFileName = path.basename(absolutePath).normalize("NFC");

    const rawEvents = Stream.callback<string, WorkspaceWatchFileError>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          try {
            const watcher = NFS.watch(parentDir, { recursive: false }, (_event, changed) => {
              // На части платформ имя файла может прийти null — на всякий случай
              // будим только когда событие относится к нашему файлу.
              // На macOS APFS/HFS+ имена приходят в NFD (например, "отче\u0308т.md"),
              // поэтому сравниваем после `.normalize("NFC")`.
              if (matchesWatchedFileName(changed, normalizedFileName)) {
                Queue.offerUnsafe(queue, absolutePath);
              }
            });
            watcher.on("error", (error) => {
              Queue.failCauseUnsafe(
                queue,
                Cause.fail(
                  new WorkspaceWatchFileError({
                    path: absolutePath,
                    operation: "workspaceFileSystem.watchFile",
                    detail: `Watcher error for '${absolutePath}': ${
                      error instanceof Error ? error.message : String(error)
                    }`,
                    cause: error,
                  }),
                ),
              );
            });
            return watcher;
          } catch (error) {
            Queue.failCauseUnsafe(
              queue,
              Cause.fail(
                new WorkspaceWatchFileError({
                  path: absolutePath,
                  operation: "workspaceFileSystem.watchFile",
                  detail: `Unable to watch '${absolutePath}': ${
                    error instanceof Error ? error.message : String(error)
                  }`,
                  cause: error,
                }),
              ),
            );
            return null;
          }
        }),
        (watcher) => Effect.sync(() => watcher?.close()),
      ),
    );

    return rawEvents.pipe(
      Stream.debounce(Duration.millis(80)),
      Stream.mapEffect(() =>
        Effect.promise(async (): Promise<FilesystemWatchFileEvent> => {
          try {
            const stat = await fsPromises.stat(absolutePath);
            return { path: absolutePath, kind: stat.isFile() ? "changed" : "removed" };
          } catch {
            return { path: absolutePath, kind: "removed" };
          }
        }),
      ),
    );
  };

  return { writeFile, readFile, watchFile } satisfies WorkspaceFileSystemShape;
});

export const WorkspaceFileSystemLive = Layer.effect(WorkspaceFileSystem, makeWorkspaceFileSystem);
