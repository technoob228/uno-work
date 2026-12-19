import { Schema } from "effect";
import { NonNegativeInt, PositiveInt, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { EXACT_FILESYSTEM_PATH_MAX_LENGTH, FilesystemConflict } from "./filesystem.ts";

const PROJECT_SEARCH_ENTRIES_MAX_LIMIT = 200;
const PROJECT_WRITE_FILE_PATH_MAX_LENGTH = 512;

/**
 * Exact relative path that rejects blank/empty strings without trimming leading
 * or trailing spaces. Separate additive schema for Uno Work 2.0 (up to 4096
 * chars); existing schemas keep release 512-char `TrimmedNonEmptyString`
 * auto-trimming.
 */
export const ExactProjectRelativePath = Schema.String.check(
  Schema.isNonEmpty(),
  Schema.isPattern(/\S/),
  Schema.isMaxLength(EXACT_FILESYSTEM_PATH_MAX_LENGTH),
);
export type ExactProjectRelativePath = typeof ExactProjectRelativePath.Type;

export const ProjectSearchEntriesInput = Schema.Struct({
  cwd: TrimmedNonEmptyString,
  query: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  limit: PositiveInt.check(Schema.isLessThanOrEqualTo(PROJECT_SEARCH_ENTRIES_MAX_LIMIT)),
});
export type ProjectSearchEntriesInput = typeof ProjectSearchEntriesInput.Type;

const ProjectEntryKind = Schema.Literals(["file", "directory"]);

export const ProjectEntry = Schema.Struct({
  path: TrimmedNonEmptyString,
  kind: ProjectEntryKind,
  parentPath: Schema.optional(TrimmedNonEmptyString),
});
export type ProjectEntry = typeof ProjectEntry.Type;

export const ProjectSearchEntriesResult = Schema.Struct({
  entries: Schema.Array(ProjectEntry),
  truncated: Schema.Boolean,
});
export type ProjectSearchEntriesResult = typeof ProjectSearchEntriesResult.Type;

export class ProjectSearchEntriesError extends Schema.TaggedErrorClass<ProjectSearchEntriesError>()(
  "ProjectSearchEntriesError",
  {
    message: TrimmedNonEmptyString,
    cause: Schema.optional(Schema.Defect),
  },
) {}

export const ProjectWriteFileEncoding = Schema.Literals(["utf8", "base64"]);
export type ProjectWriteFileEncoding = typeof ProjectWriteFileEncoding.Type;

export const ProjectWriteFileMode = Schema.Literals(["replace", "append"]);
export type ProjectWriteFileMode = typeof ProjectWriteFileMode.Type;

export const ProjectWriteFileInput = Schema.Struct({
  cwd: TrimmedNonEmptyString,
  relativePath: TrimmedNonEmptyString.check(Schema.isMaxLength(PROJECT_WRITE_FILE_PATH_MAX_LENGTH)),
  contents: Schema.String,
  /** Defaults to utf8. Pass base64 to write binary files (e.g. xlsx). */
  encoding: Schema.optional(ProjectWriteFileEncoding),
  /**
   * Defaults to replace. Append dописывает contents в конец существующего
   * файла — так браузерный аплоад шлёт большие файлы чанками, не читая их в
   * память целиком и не упираясь в размер одного WS-сообщения.
   */
  mode: Schema.optional(ProjectWriteFileMode),
  /** Optimistic concurrency guard: fail with CONFLICT if current on-disk SHA-256 differs. */
  expectedSha256: Schema.optional(TrimmedNonEmptyString),
});
export type ProjectWriteFileInput = typeof ProjectWriteFileInput.Type;

export const ProjectWriteFileResult = Schema.Struct({
  relativePath: TrimmedNonEmptyString,
  mtimeMs: Schema.optional(Schema.Number),
  sha256: Schema.optional(TrimmedNonEmptyString),
  size: Schema.optional(NonNegativeInt),
});
export type ProjectWriteFileResult = typeof ProjectWriteFileResult.Type;

export const ProjectWriteFileErrorCode = Schema.Literals(["CONFLICT"]);
export type ProjectWriteFileErrorCode = typeof ProjectWriteFileErrorCode.Type;

export class ProjectWriteFileError extends Schema.TaggedErrorClass<ProjectWriteFileError>()(
  "ProjectWriteFileError",
  {
    message: TrimmedNonEmptyString,
    code: Schema.optional(ProjectWriteFileErrorCode),
    conflict: Schema.optional(FilesystemConflict),
    cause: Schema.optional(Schema.Defect),
  },
) {}
