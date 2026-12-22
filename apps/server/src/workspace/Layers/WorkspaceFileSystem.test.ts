import { createHash } from "node:crypto";
import fs from "node:fs";
import fsPromises from "node:fs/promises";
import * as OS from "node:os";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { it, describe, expect } from "@effect/vitest";
import { Effect, Fiber, FileSystem, Layer, Path, Stream } from "effect";

import { ServerConfig } from "../../config.ts";
import { invalidateCachedFileSha256 } from "../../files/filesCaches.ts";
import * as VcsDriverRegistry from "../../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../../vcs/VcsProcess.ts";
import { WorkspaceEntries } from "../Services/WorkspaceEntries.ts";
import { WorkspaceFileSystem } from "../Services/WorkspaceFileSystem.ts";
import { WorkspaceEntriesLive } from "./WorkspaceEntries.ts";
import {
  matchesWatchedFileName,
  trimIncompleteTrailingUtf8,
  WorkspaceFileSystemLive,
} from "./WorkspaceFileSystem.ts";
import { WorkspacePathsLive } from "./WorkspacePaths.ts";

const ProjectLayer = WorkspaceFileSystemLive.pipe(
  Layer.provide(WorkspacePathsLive),
  Layer.provide(WorkspaceEntriesLive.pipe(Layer.provide(WorkspacePathsLive))),
);

const TestLayer = Layer.empty.pipe(
  Layer.provideMerge(ProjectLayer),
  Layer.provideMerge(WorkspaceEntriesLive.pipe(Layer.provide(WorkspacePathsLive))),
  Layer.provideMerge(WorkspacePathsLive),
  Layer.provideMerge(VcsDriverRegistry.layer.pipe(Layer.provide(VcsProcess.layer))),
  Layer.provide(
    ServerConfig.layerTest(process.cwd(), {
      prefix: "t3-workspace-files-test-",
    }),
  ),
  Layer.provideMerge(NodeServices.layer),
);

let counter = 0;

const makeTempDir = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  return yield* fileSystem.makeTempDirectoryScoped({
    prefix: "t3code-workspace-files-",
  });
});

const writeTextFile = Effect.fn("writeTextFile")(function* (
  cwd: string,
  relativePath: string,
  contents = "",
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const absolutePath = path.join(cwd, relativePath);
  yield* fileSystem
    .makeDirectory(path.dirname(absolutePath), { recursive: true })
    .pipe(Effect.orDie);
  yield* fileSystem.writeFileString(absolutePath, contents).pipe(Effect.orDie);
});

it.layer(TestLayer)("WorkspaceFileSystemLive", (it) => {
  describe("writeFile", () => {
    it.effect("writes files relative to the workspace root", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem;
        const cwd = yield* makeTempDir;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const result = yield* workspaceFileSystem.writeFile({
          cwd,
          relativePath: "plans/effect-rpc.md",
          contents: "# Plan\n",
        });
        const saved = yield* fileSystem
          .readFileString(path.join(cwd, "plans/effect-rpc.md"))
          .pipe(Effect.orDie);

        expect(result.relativePath).toBe("plans/effect-rpc.md");
        expect(result.sha256).toBe(createHash("sha256").update("# Plan\n").digest("hex"));
        expect(result.size).toBe(Buffer.byteLength("# Plan\n"));
        expect(typeof result.mtimeMs).toBe("number");
        expect(saved).toBe("# Plan\n");
        expect(fs.readdirSync(path.join(cwd, "plans"))).toEqual(["effect-rpc.md"]);
      }),
    );

    it.effect("appends base64 chunks to an existing file", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem;
        const cwd = yield* makeTempDir;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;

        const chunkA = Buffer.from([0, 1, 2, 255]);
        const chunkB = Buffer.from([42, 0, 7]);
        yield* workspaceFileSystem.writeFile({
          cwd,
          relativePath: "data/upload.bin",
          contents: chunkA.toString("base64"),
          encoding: "base64",
        });
        yield* workspaceFileSystem.writeFile({
          cwd,
          relativePath: "data/upload.bin",
          contents: chunkB.toString("base64"),
          encoding: "base64",
          mode: "append",
        });

        const saved = yield* fileSystem
          .readFile(path.join(cwd, "data/upload.bin"))
          .pipe(Effect.orDie);
        expect(Buffer.from(saved)).toEqual(Buffer.concat([chunkA, chunkB]));
      }),
    );

    it.effect("append creates the file and parent directories when missing", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem;
        const cwd = yield* makeTempDir;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;

        yield* workspaceFileSystem.writeFile({
          cwd,
          relativePath: "fresh/dir/chunked.txt",
          contents: "first",
          mode: "append",
        });

        const saved = yield* fileSystem
          .readFileString(path.join(cwd, "fresh/dir/chunked.txt"))
          .pipe(Effect.orDie);
        expect(saved).toBe("first");
      }),
    );

    it.effect("expands a home-relative workspace root", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = OS.homedir();
        const projectName = `t3code-home-write-${process.pid}-${counter++}`;

        // The second path is where a regression puts the file: a directory
        // literally named "~" next to the process. Clean both so a failing run
        // does not leave junk in the repo.
        yield* Effect.addFinalizer(() =>
          Effect.forEach([path.join(home, projectName), path.join(process.cwd(), "~")], (target) =>
            fileSystem
              .remove(target, { recursive: true })
              .pipe(Effect.catchCause(() => Effect.void)),
          ).pipe(Effect.asVoid),
        );

        yield* workspaceFileSystem.writeFile({
          cwd: `~/${projectName}`,
          relativePath: "README.md",
          contents: "# Home\n",
        });

        const saved = yield* fileSystem
          .readFileString(path.join(home, projectName, "README.md"))
          .pipe(Effect.orDie);
        expect(saved).toBe("# Home\n");
      }).pipe(Effect.scoped),
    );

    it.effect("invalidates workspace entry search cache after writes", () =>
      Effect.gen(function* () {
        const workspaceEntries = yield* WorkspaceEntries;
        const workspaceFileSystem = yield* WorkspaceFileSystem;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "src/existing.ts", "export {};\n");

        const beforeWrite = yield* workspaceEntries.search({
          cwd,
          query: "rpc",
          limit: 10,
        });
        expect(beforeWrite).toEqual({
          entries: [],
          truncated: false,
        });

        yield* workspaceFileSystem.writeFile({
          cwd,
          relativePath: "plans/effect-rpc.md",
          contents: "# Plan\n",
        });

        const afterWrite = yield* workspaceEntries.search({
          cwd,
          query: "rpc",
          limit: 10,
        });
        expect(afterWrite.entries).toEqual(
          expect.arrayContaining([expect.objectContaining({ path: "plans/effect-rpc.md" })]),
        );
        expect(afterWrite.truncated).toBe(false);
      }),
    );

    it.effect("rejects writes outside the workspace root", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem;
        const cwd = yield* makeTempDir;
        const path = yield* Path.Path;
        const fileSystem = yield* FileSystem.FileSystem;

        const error = yield* workspaceFileSystem
          .writeFile({
            cwd,
            relativePath: "../escape.md",
            contents: "# nope\n",
          })
          .pipe(Effect.flip);

        expect(error.message).toContain(
          "Workspace file path must be relative to the project root: ../escape.md",
        );

        const escapedPath = path.resolve(cwd, "..", "escape.md");
        const escapedStat = yield* fileSystem
          .stat(escapedPath)
          .pipe(Effect.catch(() => Effect.succeed(null)));
        expect(escapedStat).toBeNull();
      }),
    );

    it.effect("writes binary contents when encoding is base64", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem;
        const cwd = yield* makeTempDir;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const original = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0xff]);

        yield* workspaceFileSystem.writeFile({
          cwd,
          relativePath: "data/table.xlsx",
          contents: original.toString("base64"),
          encoding: "base64",
        });

        const saved = yield* fileSystem
          .readFile(path.join(cwd, "data/table.xlsx"))
          .pipe(Effect.orDie);
        expect(Buffer.from(saved)).toEqual(original);
      }),
    );

    it.effect("preserves symlink target and POSIX file mode during atomic writes", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem;
        const cwd = yield* makeTempDir;
        const path = yield* Path.Path;

        const targetPath = path.join(cwd, "real", "script.sh");
        const linkPath = path.join(cwd, "link.sh");
        yield* writeTextFile(cwd, "real/script.sh", "#!/bin/sh\necho v1\n");
        yield* Effect.promise(() => fsPromises.chmod(targetPath, 0o755));
        yield* Effect.promise(() => fsPromises.symlink(targetPath, linkPath));

        const res = yield* workspaceFileSystem.writeFile({
          cwd,
          relativePath: "link.sh",
          contents: "#!/bin/sh\necho v2\n",
        });

        expect(res.relativePath).toBe("link.sh");
        // Symlink itself must remain a symlink, not be replaced by a regular file.
        const linkStat = yield* Effect.promise(() => fsPromises.lstat(linkPath));
        expect(linkStat.isSymbolicLink()).toBe(true);
        // Target receives the new contents and preserves 0o755 executable bits.
        const targetStat = yield* Effect.promise(() => fsPromises.stat(targetPath));
        expect(targetStat.mode & 0o777).toBe(0o755);
        expect(fs.readFileSync(targetPath, "utf8")).toBe("#!/bin/sh\necho v2\n");
        // No leftover temp files in either directory.
        expect(fs.readdirSync(path.join(cwd, "real"))).toEqual(["script.sh"]);
      }),
    );

    it.effect("preserves leading and trailing spaces in filenames on write and read", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem;
        const cwd = yield* makeTempDir;
        const path = yield* Path.Path;

        for (const name of [" leading.md", "trailing.md ", " both .md "]) {
          yield* workspaceFileSystem.writeFile({
            cwd,
            relativePath: name,
            contents: `content:${name}`,
          });
          expect(fs.existsSync(path.join(cwd, name))).toBe(true);
          expect(fs.existsSync(path.join(cwd, name.trim()))).toBe(false);
          const read = yield* workspaceFileSystem.readFile({ path: path.join(cwd, name) });
          expect(read.content).toBe(`content:${name}`);
        }
      }),
    );

    it.effect(
      "enforces expectedSha256 optimistic concurrency and returns structured CONFLICT",
      () =>
        Effect.gen(function* () {
          const workspaceFileSystem = yield* WorkspaceFileSystem;
          const cwd = yield* makeTempDir;
          const path = yield* Path.Path;

          const first = yield* workspaceFileSystem.writeFile({
            cwd,
            relativePath: "spec.md",
            contents: "v1",
          });
          expect(first.sha256).toBeTruthy();

          // Matching expectedSha256 succeeds.
          const second = yield* workspaceFileSystem.writeFile({
            cwd,
            relativePath: "spec.md",
            contents: "v2",
            expectedSha256: first.sha256,
          });
          expect(second.sha256).toBe(createHash("sha256").update("v2").digest("hex"));

          // Stale expectedSha256 fails with WorkspaceFileConflictError and preserves v2.
          const conflict = yield* workspaceFileSystem
            .writeFile({
              cwd,
              relativePath: "spec.md",
              contents: "v3-stale",
              expectedSha256: first.sha256,
            })
            .pipe(Effect.flip);

          expect(conflict._tag).toBe("WorkspaceFileConflictError");
          if (conflict._tag === "WorkspaceFileConflictError") {
            expect(conflict.code).toBe("CONFLICT");
            expect(conflict.conflict.currentSha256).toBe(second.sha256);
            expect(conflict.conflict.size).toBe(2);
            expect(typeof conflict.conflict.currentMtimeMs).toBe("number");
          }
          expect(fs.readFileSync(path.join(cwd, "spec.md"), "utf8")).toBe("v2");

          // Deleted file with expectedSha256 also returns CONFLICT instead of silently recreating.
          yield* Effect.promise(() => fsPromises.rm(path.join(cwd, "spec.md")));
          const deletedConflict = yield* workspaceFileSystem
            .writeFile({
              cwd,
              relativePath: "spec.md",
              contents: "v4",
              expectedSha256: second.sha256,
            })
            .pipe(Effect.flip);
          expect(deletedConflict._tag).toBe("WorkspaceFileConflictError");
          if (deletedConflict._tag === "WorkspaceFileConflictError") {
            expect(deletedConflict.conflict).toEqual({
              currentSha256: "",
              currentMtimeMs: 0,
              size: 0,
            });
          }
          expect(fs.existsSync(path.join(cwd, "spec.md"))).toBe(false);
        }),
    );

    it.effect("refuses to silently overwrite read-only files", () =>
      Effect.gen(function* () {
        if (typeof process.getuid === "function" && process.getuid() === 0) return;
        const workspaceFileSystem = yield* WorkspaceFileSystem;
        const cwd = yield* makeTempDir;
        const path = yield* Path.Path;
        const filePath = path.join(cwd, "readonly.md");
        yield* writeTextFile(cwd, "readonly.md", "locked");
        yield* Effect.promise(() => fsPromises.chmod(filePath, 0o444));
        yield* Effect.addFinalizer(() =>
          Effect.promise(() => fsPromises.chmod(filePath, 0o644).catch(() => undefined)),
        );

        const error = yield* workspaceFileSystem
          .writeFile({
            cwd,
            relativePath: "readonly.md",
            contents: "overwritten",
          })
          .pipe(Effect.flip);

        expect(error._tag).toBe("WorkspaceFileSystemError");
        expect(fs.readFileSync(filePath, "utf8")).toBe("locked");
      }).pipe(Effect.scoped),
    );
  });

  describe("readFile", () => {
    it.effect("returns mtimeMs, sha256, writable, and fast-paths unchanged reads", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem;
        const cwd = yield* makeTempDir;
        const path = yield* Path.Path;
        const filePath = path.join(cwd, "doc.md");
        yield* writeTextFile(cwd, "doc.md", "# Привет\n");

        const initial = yield* workspaceFileSystem.readFile({ path: filePath });
        expect(initial.content).toBe("# Привет\n");
        expect(initial.encoding).toBe("utf8");
        expect(initial.truncated).toBe(false);
        expect(initial.writable).toBe(true);
        expect(typeof initial.mtimeMs).toBe("number");
        expect(initial.sha256).toBe(createHash("sha256").update("# Привет\n").digest("hex"));
        expect(initial.unchanged).toBeUndefined();

        // Fast-path via ifModifiedSinceMs returns unchanged: true without content.
        const unchangedByMtime = yield* workspaceFileSystem.readFile({
          path: filePath,
          ifModifiedSinceMs: initial.mtimeMs,
        });
        expect(unchangedByMtime.unchanged).toBe(true);
        expect(unchangedByMtime.content).toBe("");
        expect(unchangedByMtime.size).toBe(initial.size);
        expect(unchangedByMtime.mtimeMs).toBe(initial.mtimeMs);

        // Fast-path via expectedSha256 (warm cache hit + cold cache miss).
        const unchangedWarm = yield* workspaceFileSystem.readFile({
          path: filePath,
          expectedSha256: initial.sha256,
        });
        expect(unchangedWarm.unchanged).toBe(true);
        expect(unchangedWarm.content).toBe("");

        invalidateCachedFileSha256(filePath);
        const unchangedCold = yield* workspaceFileSystem.readFile({
          path: filePath,
          expectedSha256: initial.sha256,
        });
        expect(unchangedCold.unchanged).toBe(true);
        expect(unchangedCold.content).toBe("");

        // After disk modification with newer mtime, full content is returned.
        const newerMs = (initial.mtimeMs ?? Date.now()) + 5_000;
        yield* writeTextFile(cwd, "doc.md", "# Обновлено\n");
        yield* Effect.promise(() =>
          fsPromises.utimes(filePath, new Date(newerMs), new Date(newerMs)),
        );
        const updated = yield* workspaceFileSystem.readFile({
          path: filePath,
          ifModifiedSinceMs: initial.mtimeMs,
          expectedSha256: initial.sha256,
        });
        expect(updated.unchanged).toBeUndefined();
        expect(updated.content).toBe("# Обновлено\n");
      }),
    );

    it.effect("trims incomplete multibyte UTF-8 trailing bytes on truncation", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem;
        const cwd = yield* makeTempDir;
        const path = yield* Path.Path;
        const text = "Привет, ёлка — 🚀 конец!";
        const filePath = path.join(cwd, "russian.md");
        yield* writeTextFile(cwd, "russian.md", text);
        const totalBytes = Buffer.byteLength(text, "utf8");

        for (let maxBytes = 1; maxBytes < totalBytes; maxBytes += 1) {
          const result = yield* workspaceFileSystem.readFile({ path: filePath, maxBytes });
          expect(result.truncated).toBe(true);
          expect(result.content).not.toContain("\uFFFD");
          expect(text.startsWith(result.content)).toBe(true);
        }
      }),
    );
  });
});

describe("UTF-8 truncation & NFC watch helpers", () => {
  it("trimIncompleteTrailingUtf8 handles 2-, 3-, and 4-byte UTF-8 boundaries", () => {
    const sample = Buffer.from("Привет—🚀", "utf8");
    for (let len = 0; len <= sample.length; len += 1) {
      const trimmed = trimIncompleteTrailingUtf8(sample.subarray(0, len)).toString("utf8");
      expect(trimmed).not.toContain("\uFFFD");
      expect("Привет—🚀".startsWith(trimmed)).toBe(true);
    }
  });

  it("matchesWatchedFileName normalizes macOS NFD Russian filenames to NFC", () => {
    const nfc = "мой-отчёт-ёлка.md";
    const nfd = nfc.normalize("NFD");
    expect(nfd).not.toBe(nfc);
    expect(matchesWatchedFileName(nfd, nfc)).toBe(true);
    expect(matchesWatchedFileName(Buffer.from(nfd, "utf8"), nfc)).toBe(true);
    expect(matchesWatchedFileName(nfc, nfd)).toBe(true);
    expect(matchesWatchedFileName(null, nfc)).toBe(true);
    expect(matchesWatchedFileName("другой.md", nfc)).toBe(false);
  });
});

describe("WorkspaceFileSystemLive watchFile", () => {
  // Отдельный it.live вне it.layer: watchFile использует Stream.debounce и
  // реальные события fs.watch — под TestClock из it.effect событие не уйдёт
  // никогда, а it.live не наследует слои из обёртки it.layer.
  it.live(
    "emits a changed event when the watched file is rewritten",
    () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem;
        const cwd = yield* makeTempDir;
        const path = yield* Path.Path;
        yield* writeTextFile(cwd, "data.csv", "a,b\n1,2\n");
        const absolutePath = path.join(cwd, "data.csv");

        const firstEvent = yield* workspaceFileSystem
          .watchFile({ path: absolutePath })
          .pipe(Stream.take(1), Stream.runCollect, Effect.forkChild);

        // Даём watcher'у успеть зарегистрироваться, затем меняем файл.
        yield* Effect.sleep("150 millis");
        yield* writeTextFile(cwd, "data.csv", "a,b\n1,3\n");

        const events = yield* Fiber.join(firstEvent).pipe(
          Effect.timeout("12 seconds"),
          Effect.orDie,
        );
        expect(events).toEqual([{ path: absolutePath, kind: "changed" }]);
      }).pipe(Effect.provide(TestLayer)),
    { timeout: 15_000 },
  );

  it.live(
    "watches Russian filenames with й/ё reliably via NFC normalization",
    () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem;
        const cwd = yield* makeTempDir;
        const path = yield* Path.Path;
        const russianName = "мой-отчёт-ёлка.md";
        yield* writeTextFile(cwd, russianName, "версия 1\n");
        const absolutePath = path.join(cwd, russianName);

        const firstEvent = yield* workspaceFileSystem
          .watchFile({ path: absolutePath })
          .pipe(Stream.take(1), Stream.runCollect, Effect.forkChild);

        yield* Effect.sleep("150 millis");
        yield* writeTextFile(cwd, russianName, "версия 2\n");

        const events = yield* Fiber.join(firstEvent).pipe(
          Effect.timeout("12 seconds"),
          Effect.orDie,
        );
        expect(events).toEqual([{ path: absolutePath, kind: "changed" }]);
      }).pipe(Effect.provide(TestLayer)),
    { timeout: 15_000 },
  );

  it.live("fails cleanly with WorkspaceWatchFileError when parent directory does not exist", () =>
    Effect.gen(function* () {
      const workspaceFileSystem = yield* WorkspaceFileSystem;
      const cwd = yield* makeTempDir;
      const path = yield* Path.Path;

      const error = yield* workspaceFileSystem
        .watchFile({ path: path.join(cwd, "nonexistent-dir", "file.md") })
        .pipe(Stream.runCollect, Effect.flip);

      expect(error._tag).toBe("WorkspaceWatchFileError");
    }).pipe(Effect.provide(TestLayer)),
  );
});
