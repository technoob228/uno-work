import { Schema } from "effect";
import { NonNegativeInt, PositiveInt, TrimmedNonEmptyString } from "./baseSchemas.ts";

const FILESYSTEM_PATH_MAX_LENGTH = 512;
export const EXACT_FILESYSTEM_PATH_MAX_LENGTH = 4096;
const READ_FILE_DEFAULT_MAX_BYTES = 5 * 1024 * 1024;
const READ_FILE_HARD_MAX_BYTES = 25 * 1024 * 1024;

/**
 * Exact file path that rejects blank/empty strings without trimming leading or
 * trailing spaces (filenames like `" draft.md"` or `"notes.md "` are valid POSIX
 * names and must not silently point to another file). Separate additive schema
 * for Uno Work 2.0 (up to 4096 chars); existing schemas keep release 512-char
 * `TrimmedNonEmptyString` auto-trimming.
 */
export const ExactFilesystemPath = Schema.String.check(
  Schema.isNonEmpty(),
  Schema.isPattern(/\S/),
  Schema.isMaxLength(EXACT_FILESYSTEM_PATH_MAX_LENGTH),
);
export type ExactFilesystemPath = typeof ExactFilesystemPath.Type;

export const FilesystemConflict = Schema.Struct({
  currentSha256: Schema.String,
  currentMtimeMs: Schema.Number,
  size: NonNegativeInt,
});
export type FilesystemConflict = typeof FilesystemConflict.Type;

export const FilesystemEntryKind = Schema.Literals(["file", "directory"]);
export type FilesystemEntryKind = typeof FilesystemEntryKind.Type;

export const FilesystemBrowseInput = Schema.Struct({
  partialPath: TrimmedNonEmptyString.check(Schema.isMaxLength(FILESYSTEM_PATH_MAX_LENGTH)),
  cwd: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(FILESYSTEM_PATH_MAX_LENGTH))),
  includeFiles: Schema.optional(Schema.Boolean),
});
export type FilesystemBrowseInput = typeof FilesystemBrowseInput.Type;

export const FilesystemBrowseEntry = Schema.Struct({
  name: TrimmedNonEmptyString,
  fullPath: TrimmedNonEmptyString,
  kind: FilesystemEntryKind,
});
export type FilesystemBrowseEntry = typeof FilesystemBrowseEntry.Type;

export const FilesystemBrowseResult = Schema.Struct({
  parentPath: TrimmedNonEmptyString,
  entries: Schema.Array(FilesystemBrowseEntry),
});
export type FilesystemBrowseResult = typeof FilesystemBrowseResult.Type;

export class FilesystemBrowseError extends Schema.TaggedErrorClass<FilesystemBrowseError>()(
  "FilesystemBrowseError",
  {
    message: TrimmedNonEmptyString,
    cause: Schema.optional(Schema.Defect),
  },
) {}

export const FILESYSTEM_READ_FILE_DEFAULT_MAX_BYTES = READ_FILE_DEFAULT_MAX_BYTES;
export const FILESYSTEM_READ_FILE_HARD_MAX_BYTES = READ_FILE_HARD_MAX_BYTES;

export const FilesystemReadFileEncoding = Schema.Literals(["utf8", "base64"]);
export type FilesystemReadFileEncoding = typeof FilesystemReadFileEncoding.Type;

export const FilesystemReadFileInput = Schema.Struct({
  path: TrimmedNonEmptyString.check(Schema.isMaxLength(FILESYSTEM_PATH_MAX_LENGTH)),
  maxBytes: Schema.optional(
    PositiveInt.check(Schema.isLessThanOrEqualTo(READ_FILE_HARD_MAX_BYTES)),
  ),
  /** Conditional read fast-path: skip reading bytes when `stat.mtimeMs <= ifModifiedSinceMs`. */
  ifModifiedSinceMs: Schema.optional(Schema.Number),
  /** Conditional read fast-path: skip returning content when file SHA-256 matches. */
  expectedSha256: Schema.optional(TrimmedNonEmptyString),
});
export type FilesystemReadFileInput = typeof FilesystemReadFileInput.Type;

export const FilesystemReadFileResult = Schema.Struct({
  content: Schema.String,
  encoding: FilesystemReadFileEncoding,
  size: NonNegativeInt,
  truncated: Schema.Boolean,
  mimeType: Schema.optional(TrimmedNonEmptyString),
  mtimeMs: Schema.optional(Schema.Number),
  sha256: Schema.optional(TrimmedNonEmptyString),
  writable: Schema.optional(Schema.Boolean),
  unchanged: Schema.optional(Schema.Boolean),
});
export type FilesystemReadFileResult = typeof FilesystemReadFileResult.Type;

export class FilesystemReadFileError extends Schema.TaggedErrorClass<FilesystemReadFileError>()(
  "FilesystemReadFileError",
  {
    message: TrimmedNonEmptyString,
    cause: Schema.optional(Schema.Defect),
  },
) {}

export const FilesystemWatchFileInput = Schema.Struct({
  path: TrimmedNonEmptyString.check(Schema.isMaxLength(FILESYSTEM_PATH_MAX_LENGTH)),
});
export type FilesystemWatchFileInput = typeof FilesystemWatchFileInput.Type;

export const FilesystemWatchFileEventKind = Schema.Literals(["changed", "removed"]);
export type FilesystemWatchFileEventKind = typeof FilesystemWatchFileEventKind.Type;

export const FilesystemWatchFileEvent = Schema.Struct({
  path: TrimmedNonEmptyString,
  kind: FilesystemWatchFileEventKind,
});
export type FilesystemWatchFileEvent = typeof FilesystemWatchFileEvent.Type;

export class FilesystemWatchFileError extends Schema.TaggedErrorClass<FilesystemWatchFileError>()(
  "FilesystemWatchFileError",
  {
    message: TrimmedNonEmptyString,
    cause: Schema.optional(Schema.Defect),
  },
) {}
