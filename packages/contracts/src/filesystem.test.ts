import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import {
  EXACT_FILESYSTEM_PATH_MAX_LENGTH,
  ExactFilesystemPath,
  FilesystemBrowseInput,
  FilesystemConflict,
  FilesystemReadFileInput,
  FilesystemReadFileResult,
  FilesystemWatchFileInput,
} from "./filesystem.ts";
import {
  ExactProjectRelativePath,
  ProjectWriteFileError,
  ProjectWriteFileInput,
  ProjectWriteFileResult,
} from "./project.ts";

describe("filesystem & project write contracts", () => {
  it("keeps the release 512-char limit on existing schemas and allows 4096 only on Exact* schemas", () => {
    expect(EXACT_FILESYSTEM_PATH_MAX_LENGTH).toBe(4096);

    const releaseMaxPath = `/${"a".repeat(511)}`;
    const overReleasePath = `/${"a".repeat(512)}`;

    expect(Schema.decodeUnknownSync(FilesystemReadFileInput)({ path: releaseMaxPath }).path).toBe(
      releaseMaxPath,
    );
    expect(() =>
      Schema.decodeUnknownSync(FilesystemReadFileInput)({ path: overReleasePath }),
    ).toThrow();

    expect(Schema.decodeUnknownSync(FilesystemWatchFileInput)({ path: releaseMaxPath }).path).toBe(
      releaseMaxPath,
    );
    expect(() =>
      Schema.decodeUnknownSync(FilesystemWatchFileInput)({ path: overReleasePath }),
    ).toThrow();

    expect(
      Schema.decodeUnknownSync(FilesystemBrowseInput)({
        partialPath: releaseMaxPath,
        cwd: releaseMaxPath,
      }).partialPath,
    ).toBe(releaseMaxPath);
    expect(() =>
      Schema.decodeUnknownSync(FilesystemBrowseInput)({ partialPath: overReleasePath }),
    ).toThrow();
    expect(() =>
      Schema.decodeUnknownSync(FilesystemBrowseInput)({
        partialPath: "/tmp",
        cwd: overReleasePath,
      }),
    ).toThrow();

    const releaseMaxRelative = "a".repeat(512);
    const overReleaseRelative = "a".repeat(513);
    expect(
      Schema.decodeUnknownSync(ProjectWriteFileInput)({
        cwd: "/tmp/project",
        relativePath: releaseMaxRelative,
        contents: "ok",
      }).relativePath,
    ).toBe(releaseMaxRelative);
    expect(() =>
      Schema.decodeUnknownSync(ProjectWriteFileInput)({
        cwd: "/tmp/project",
        relativePath: overReleaseRelative,
        contents: "ok",
      }),
    ).toThrow();

    const exactMaxPath = `/${"a".repeat(4095)}`;
    const exactTooLongPath = `/${"a".repeat(4096)}`;
    expect(Schema.decodeUnknownSync(ExactFilesystemPath)(exactMaxPath)).toBe(exactMaxPath);
    expect(() => Schema.decodeUnknownSync(ExactFilesystemPath)(exactTooLongPath)).toThrow();

    const exactMaxRelative = "a".repeat(4096);
    const exactTooLongRelative = "a".repeat(4097);
    expect(Schema.decodeUnknownSync(ExactProjectRelativePath)(exactMaxRelative)).toBe(
      exactMaxRelative,
    );
    expect(() =>
      Schema.decodeUnknownSync(ExactProjectRelativePath)(exactTooLongRelative),
    ).toThrow();
  });

  it("keeps trimming on existing path schemas and preserves spaces on Exact* schemas", () => {
    expect(Schema.decodeUnknownSync(FilesystemReadFileInput)({ path: "/tmp/notes.md " }).path).toBe(
      "/tmp/notes.md",
    );
    expect(
      Schema.decodeUnknownSync(FilesystemWatchFileInput)({ path: "/tmp/ draft.md " }).path,
    ).toBe("/tmp/ draft.md");
    expect(
      Schema.decodeUnknownSync(ProjectWriteFileInput)({
        cwd: "/tmp/project",
        relativePath: " draft.md ",
        contents: "hello",
      }).relativePath,
    ).toBe("draft.md");
    expect(
      Schema.decodeUnknownSync(ProjectWriteFileResult)({
        relativePath: " draft.md ",
      }).relativePath,
    ).toBe("draft.md");

    expect(Schema.decodeUnknownSync(ExactFilesystemPath)("/tmp/notes.md ")).toBe("/tmp/notes.md ");
    expect(Schema.decodeUnknownSync(ExactProjectRelativePath)(" draft.md ")).toBe(" draft.md ");

    expect(() => Schema.decodeUnknownSync(ExactFilesystemPath)("   ")).toThrow();
    expect(() => Schema.decodeUnknownSync(ExactProjectRelativePath)("   ")).toThrow();
    expect(() => Schema.decodeUnknownSync(FilesystemReadFileInput)({ path: "   " })).toThrow();
    expect(() =>
      Schema.decodeUnknownSync(ProjectWriteFileInput)({
        cwd: "/tmp/project",
        relativePath: "   ",
        contents: "x",
      }),
    ).toThrow();
  });

  it("backwards-compatibly decodes extended read/write/conflict schemas", () => {
    const legacyRead = Schema.decodeUnknownSync(FilesystemReadFileResult)({
      content: "hello",
      encoding: "utf8",
      size: 5,
      truncated: false,
    });
    expect(legacyRead.unchanged).toBeUndefined();
    expect(legacyRead.sha256).toBeUndefined();

    const extendedRead = Schema.decodeUnknownSync(FilesystemReadFileResult)({
      content: "",
      encoding: "utf8",
      size: 42,
      truncated: false,
      mtimeMs: 1_734_400_000_123.5,
      sha256: "a".repeat(64),
      writable: true,
      unchanged: true,
    });
    expect(extendedRead).toMatchObject({
      size: 42,
      mtimeMs: 1_734_400_000_123.5,
      sha256: "a".repeat(64),
      writable: true,
      unchanged: true,
    });

    const readInput = Schema.decodeUnknownSync(FilesystemReadFileInput)({
      path: "/tmp/file.md",
      ifModifiedSinceMs: 1_734_400_000_000,
      expectedSha256: "b".repeat(64),
    });
    expect(readInput.ifModifiedSinceMs).toBe(1_734_400_000_000);
    expect(readInput.expectedSha256).toBe("b".repeat(64));

    const conflict = Schema.decodeUnknownSync(FilesystemConflict)({
      currentSha256: "c".repeat(64),
      currentMtimeMs: 1_734_400_000_999,
      size: 128,
    });
    const writeErr = new ProjectWriteFileError({
      message: "File changed on disk since it was read.",
      code: "CONFLICT",
      conflict,
    });
    expect(writeErr.code).toBe("CONFLICT");
    expect(writeErr.conflict).toEqual(conflict);
  });
});
