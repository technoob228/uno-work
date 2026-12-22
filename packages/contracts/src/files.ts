/**
 * Files — the file manager of "This computer" (the `/files` screen).
 *
 * Every path is absolute and must stay inside the daemon's files root (the
 * Work user's home directory); the daemon re-checks that with `realpath`, so
 * `..` and symlinks cannot walk out of it. Shares are public links served by
 * the daemon at `/s/<token>` — one file, or one folder (as a listing or a
 * static website) — and nothing else on the machine.
 */
import { Schema } from "effect";

import { NonNegativeInt, PositiveInt, TrimmedNonEmptyString } from "./baseSchemas.ts";

const FILES_PATH_MAX_LENGTH = 4096;
const FILES_NAME_MAX_LENGTH = 255;
export const FILES_SHARE_PASSWORD_MIN_LENGTH = 4;
export const FILES_SHARE_PASSWORD_MAX_LENGTH = 128;
/** Longest link lifetime a share can ask for: one year. */
export const FILES_SHARE_MAX_TTL_SECONDS = 365 * 24 * 60 * 60;
/** Where the daemon serves public share links. */
export const FILES_SHARE_ROUTE_PREFIX = "/s";
/** Owner-only raw bytes of a file (Range-capable); `?path=…&download=1`. */
export const FILES_RAW_ROUTE_PATH = "/api/files/raw";
/**
 * Older copies of an Office document on the computer (kept by share-link
 * saves): `?path=<file>` → `{versions}`; `&version=<id>` → that copy's bytes.
 */
export const FILES_OFFICE_VERSIONS_ROUTE_PATH = "/api/files/office-versions";
/**
 * A web page previewed in the right panel, with its CSS, images and fonts:
 * `POST` (owner) `{path}` → `{url}`; `GET <prefix>/<token>/<relative path>`
 * serves files of that page's folder only (the token names the folder).
 */
export const PREVIEW_SITE_ROUTE_PREFIX = "/api/preview-site";

const FilesPath = TrimmedNonEmptyString.check(Schema.isMaxLength(FILES_PATH_MAX_LENGTH));
const FilesName = TrimmedNonEmptyString.check(Schema.isMaxLength(FILES_NAME_MAX_LENGTH));

export const FilesEntryKind = Schema.Literals(["file", "directory"]);
export type FilesEntryKind = typeof FilesEntryKind.Type;

export const FilesEntry = Schema.Struct({
  name: Schema.String,
  path: Schema.String,
  kind: FilesEntryKind,
  /** Bytes for files; 0 for folders. */
  size: NonNegativeInt,
  /** ISO timestamp of the last content change. */
  modifiedAt: Schema.String,
  /** Dotfile, or inside a dot-folder. Hidden entries can't be shared. */
  hidden: Schema.Boolean,
  isSymlink: Schema.Boolean,
});
export type FilesEntry = typeof FilesEntry.Type;

export const FilesConflictPolicy = Schema.Literals(["fail", "replace", "keepBoth"]);
export type FilesConflictPolicy = typeof FilesConflictPolicy.Type;

export const FilesListInput = Schema.Struct({
  /** Folder to list; the files root when absent. */
  path: Schema.optional(FilesPath),
  showHidden: Schema.optional(Schema.Boolean),
});
export type FilesListInput = typeof FilesListInput.Type;

export const FilesListResult = Schema.Struct({
  path: Schema.String,
  /** The files root (the Work user's home). */
  rootPath: Schema.String,
  /** Null at the root. */
  parentPath: Schema.NullOr(Schema.String),
  entries: Schema.Array(FilesEntry),
});
export type FilesListResult = typeof FilesListResult.Type;

export const FilesStatInput = Schema.Struct({ path: FilesPath });
export type FilesStatInput = typeof FilesStatInput.Type;

export const FilesCreateFolderInput = Schema.Struct({
  parentPath: FilesPath,
  name: FilesName,
});
export type FilesCreateFolderInput = typeof FilesCreateFolderInput.Type;

export const FilesRenameInput = Schema.Struct({
  path: FilesPath,
  newName: FilesName,
  /** Defaults to `fail`. */
  onConflict: Schema.optional(FilesConflictPolicy),
});
export type FilesRenameInput = typeof FilesRenameInput.Type;

export const FilesMoveInput = Schema.Struct({
  paths: Schema.Array(FilesPath).check(Schema.isMinLength(1), Schema.isMaxLength(1000)),
  destinationPath: FilesPath,
  /** Defaults to `keepBoth`. */
  onConflict: Schema.optional(FilesConflictPolicy),
});
export type FilesMoveInput = typeof FilesMoveInput.Type;

export const FilesMoveResult = Schema.Struct({ entries: Schema.Array(FilesEntry) });
export type FilesMoveResult = typeof FilesMoveResult.Type;

export const FilesDeleteInput = Schema.Struct({
  paths: Schema.Array(FilesPath).check(Schema.isMinLength(1), Schema.isMaxLength(1000)),
});
export type FilesDeleteInput = typeof FilesDeleteInput.Type;

export const FilesDeleteResult = Schema.Struct({
  deleted: NonNegativeInt,
  /** Share links that pointed into what was deleted and were switched off. */
  revokedShares: NonNegativeInt,
});
export type FilesDeleteResult = typeof FilesDeleteResult.Type;

export const FilesSearchInput = Schema.Struct({
  /** Folder to search under; the files root when absent. */
  path: Schema.optional(FilesPath),
  query: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  showHidden: Schema.optional(Schema.Boolean),
  limit: Schema.optional(PositiveInt.check(Schema.isLessThanOrEqualTo(500))),
});
export type FilesSearchInput = typeof FilesSearchInput.Type;

export const FilesSearchResult = Schema.Struct({
  entries: Schema.Array(FilesEntry),
  /** The walk stopped early (result limit or time budget). */
  truncated: Schema.Boolean,
  /**
   * Folders of the home folder the walk did not enter (macOS asks the person
   * before an app may read them), so "nothing found" can say where it didn't look.
   */
  notSearched: Schema.optional(Schema.Array(Schema.String)),
});
export type FilesSearchResult = typeof FilesSearchResult.Type;

/** Most mentions one call checks: a batch of a chat's answers. */
export const FILES_MENTIONS_MAX = 64;

/**
 * What an agent's answer names as a file — `~/report.md`, `web/index.html`,
 * `index.html` — turned into a real file of this computer, or nothing. Called
 * in batches by the chat to decide what becomes a clickable chip.
 */
export const FilesResolveMentionsInput = Schema.Struct({
  /** The chat's folder: relative mentions start here. The files root when absent. */
  cwd: Schema.optional(FilesPath),
  mentions: Schema.Array(FilesPath).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(FILES_MENTIONS_MAX),
  ),
});
export type FilesResolveMentionsInput = typeof FilesResolveMentionsInput.Type;

export const FilesResolvedMention = Schema.Struct({
  /** The mention as it was asked for. */
  mention: Schema.String,
  /** Absolute path of what it names; null when there is no such file. */
  path: Schema.NullOr(Schema.String),
  kind: Schema.NullOr(FilesEntryKind),
});
export type FilesResolvedMention = typeof FilesResolvedMention.Type;

export const FilesResolveMentionsResult = Schema.Struct({
  results: Schema.Array(FilesResolvedMention),
});
export type FilesResolveMentionsResult = typeof FilesResolveMentionsResult.Type;

/**
 * Recent files of this computer (Files → Recent): what the person opened in
 * Uno Work, and what agents changed in chats. Kept by the daemon (the opened
 * list in its state dir, the changes from the chats' turn summaries), so the
 * same list shows on every device. Only files that still exist are returned.
 */
export const FilesRecentSource = Schema.Literals(["opened", "agent"]);
export type FilesRecentSource = typeof FilesRecentSource.Type;

export const FilesRecentItem = Schema.Struct({
  entry: FilesEntry,
  source: FilesRecentSource,
  /** ISO time it was opened, or the time the agent's turn finished. */
  at: Schema.String,
  /** The chat whose agent changed it (`source: "agent"`). */
  threadId: Schema.NullOr(Schema.String),
  threadTitle: Schema.NullOr(Schema.String),
});
export type FilesRecentItem = typeof FilesRecentItem.Type;

export const FilesRecentListInput = Schema.Struct({
  limit: Schema.optional(PositiveInt.check(Schema.isLessThanOrEqualTo(200))),
});
export type FilesRecentListInput = typeof FilesRecentListInput.Type;

export const FilesRecentListResult = Schema.Struct({
  items: Schema.Array(FilesRecentItem),
});
export type FilesRecentListResult = typeof FilesRecentListResult.Type;

export const FilesRecentRecordInput = Schema.Struct({ path: FilesPath });
export type FilesRecentRecordInput = typeof FilesRecentRecordInput.Type;

export const FilesRecentRecordResult = Schema.Struct({
  /** False when the path is not a file inside the files root (nothing kept). */
  recorded: Schema.Boolean,
});
export type FilesRecentRecordResult = typeof FilesRecentRecordResult.Type;

export const FilesShareKind = Schema.Literals(["file", "folder"]);
export type FilesShareKind = typeof FilesShareKind.Type;

/**
 * What a link lets people do with a Word/Excel/PowerPoint file, like Google
 * Docs' "Viewer / Commenter / Editor". Anything that isn't an office document
 * (and every folder) is view-only.
 */
export const FilesShareAccess = Schema.Literals(["view", "comment", "edit"]);
export type FilesShareAccess = typeof FilesShareAccess.Type;

export const FilesShare = Schema.Struct({
  id: Schema.String,
  token: Schema.String,
  path: Schema.String,
  name: Schema.String,
  kind: FilesShareKind,
  createdAt: Schema.String,
  expiresAt: Schema.NullOr(Schema.String),
  revokedAt: Schema.NullOr(Schema.String),
  hasPassword: Schema.Boolean,
  access: FilesShareAccess,
  accessCount: NonNegativeInt,
  lastAccessedAt: Schema.NullOr(Schema.String),
  /** Path on the machine's address, e.g. `/s/<token>`. */
  urlPath: Schema.String,
});
export type FilesShare = typeof FilesShare.Type;

export const FilesShareCreateInput = Schema.Struct({
  path: FilesPath,
  /** Default "view". "comment"/"edit" only for office documents. */
  access: Schema.optional(FilesShareAccess),
  /** Link lifetime; null or absent = until revoked. */
  expiresInSeconds: Schema.optional(
    Schema.NullOr(PositiveInt.check(Schema.isLessThanOrEqualTo(FILES_SHARE_MAX_TTL_SECONDS))),
  ),
  password: Schema.optional(
    Schema.NullOr(
      Schema.String.check(
        Schema.isMinLength(FILES_SHARE_PASSWORD_MIN_LENGTH),
        Schema.isMaxLength(FILES_SHARE_PASSWORD_MAX_LENGTH),
      ),
    ),
  ),
});
export type FilesShareCreateInput = typeof FilesShareCreateInput.Type;

export const FilesShareListInput = Schema.Struct({
  /** Only links for this exact path. */
  path: Schema.optional(FilesPath),
  /** Also return revoked and expired links. */
  includeInactive: Schema.optional(Schema.Boolean),
});
export type FilesShareListInput = typeof FilesShareListInput.Type;

export const FilesShareListResult = Schema.Struct({ shares: Schema.Array(FilesShare) });
export type FilesShareListResult = typeof FilesShareListResult.Type;

export const FilesShareRevokeInput = Schema.Struct({ id: TrimmedNonEmptyString });
export type FilesShareRevokeInput = typeof FilesShareRevokeInput.Type;

export const FilesPublishSiteInput = Schema.Struct({
  /** An HTML file (published with its folder) or a folder. */
  path: FilesPath,
  /** Optional site name: lowercase letters, digits and dashes. */
  slug: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(30))),
  /**
   * Protect the site with this password (10–128 characters). Sent with the
   * upload itself, so the site is never open, not even for a moment.
   */
  password: Schema.optional(Schema.String.check(Schema.isMinLength(10), Schema.isMaxLength(128))),
  /** Only these IPs or networks (CIDR) may open the site. Sent with the upload. */
  ipAllowlist: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  /**
   * Only these people may open it (they sign in with Uno by that email): the
   * addresses and company domains (`acme.com`). Sent with the upload; not
   * together with `password`.
   */
  accessEmails: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  accessDomains: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
});
export type FilesPublishSiteInput = typeof FilesPublishSiteInput.Type;

export const FilesPublishSiteResult = Schema.Struct({
  slug: Schema.String,
  url: Schema.String,
  filesCount: NonNegativeInt,
  sizeBytes: NonNegativeInt,
  /**
   * Files of the folder that did not go up, with the reason ("key file",
   * "hidden", "packages"…): kept on the computer (keys and .env never leave
   * it). At most 20; `skippedCount` is the full number.
   */
  skipped: Schema.optional(Schema.Array(Schema.String)),
  skippedCount: Schema.optional(NonNegativeInt),
  /** The folder of the upload that became the site (`dist`, `public`…), when hosting chose one. */
  siteFolder: Schema.optional(Schema.String),
  /** How many uploaded files hosting left out of the site (an app's source around its site folder). */
  leftOut: Schema.optional(NonNegativeInt),
  /** A password protects the site (as Uno Hosting answered). */
  hasPassword: Schema.optional(Schema.Boolean),
  /** The networks that may open the site, when it is limited to some. */
  ipAllowlist: Schema.optional(Schema.Array(Schema.String)),
  /** Only the listed people open it (as Uno Hosting answered or as asked). */
  access: Schema.optional(
    Schema.Struct({
      mode: Schema.Literals(["public", "password", "people"]),
      emails: Schema.Array(Schema.String),
      domains: Schema.Array(Schema.String),
    }),
  ),
});
export type FilesPublishSiteResult = typeof FilesPublishSiteResult.Type;

/** "Will `bytes` more fit on the disk of `path`?" before an upload starts. */
export const FilesEnsureSpaceInput = Schema.Struct({
  /** Where the bytes will land: absolute, or `~`-relative; may not exist yet. */
  path: FilesPath,
  bytes: NonNegativeInt,
});
export type FilesEnsureSpaceInput = typeof FilesEnsureSpaceInput.Type;

export class FilesError extends Schema.TaggedErrorClass<FilesError>()("FilesError", {
  message: TrimmedNonEmptyString,
  cause: Schema.optional(Schema.Defect),
}) {}

/* ------------------------------------------------------------------
 * Cloud storage — the Uno account's S3 buckets, shown as a second disk.
 * The daemon talks to the console with this computer's own token; files
 * move between the computer and S3 through short-lived presigned URLs.
 * ------------------------------------------------------------------ */

export const FilesCloudBucket = Schema.Struct({
  id: Schema.Number,
  name: Schema.String,
  usedBytes: NonNegativeInt,
});
export type FilesCloudBucket = typeof FilesCloudBucket.Type;

export const FilesCloudState = Schema.Struct({
  /** False when this computer isn't connected to an Uno account. */
  available: Schema.Boolean,
  /** Why it's unavailable, in words for a person. */
  message: Schema.NullOr(Schema.String),
  usedBytes: NonNegativeInt,
  /**
   * The part of `usedBytes` taken by backups of the account's computers: they
   * count toward the plan but aren't files, so no list shows them. Absent on
   * older servers.
   */
  backupsBytes: Schema.optional(NonNegativeInt),
  /** 0 when the console didn't report a quota. */
  quotaBytes: NonNegativeInt,
  overQuota: Schema.Boolean,
  buckets: Schema.Array(FilesCloudBucket),
});
export type FilesCloudState = typeof FilesCloudState.Type;

/** A replaced cloud file bigger than this isn't kept (one copy of a video would eat the space). */
export const CLOUD_VERSION_MAX_BYTES = 200 * 1024 * 1024;

const CloudKey = TrimmedNonEmptyString.check(Schema.isMaxLength(1024));
/** A folder inside a bucket: "" (root) or a path ending in "/". */
const CloudPrefix = Schema.String.check(Schema.isMaxLength(1024));

export const FilesCloudObject = Schema.Struct({
  key: Schema.String,
  name: Schema.String,
  size: NonNegativeInt,
  modifiedAt: Schema.NullOr(Schema.String),
});
export type FilesCloudObject = typeof FilesCloudObject.Type;

export const FilesCloudFolder = Schema.Struct({
  prefix: Schema.String,
  name: Schema.String,
});
export type FilesCloudFolder = typeof FilesCloudFolder.Type;

export const FilesCloudListInput = Schema.Struct({
  bucketId: Schema.Number,
  prefix: Schema.optional(CloudPrefix),
});
export type FilesCloudListInput = typeof FilesCloudListInput.Type;

export const FilesCloudListResult = Schema.Struct({
  bucket: FilesCloudBucket,
  prefix: Schema.String,
  folders: Schema.Array(FilesCloudFolder),
  objects: Schema.Array(FilesCloudObject),
  truncated: Schema.Boolean,
  /** False on a console that can't list bucket contents yet. */
  listingSupported: Schema.Boolean,
});
export type FilesCloudListResult = typeof FilesCloudListResult.Type;

export const FilesCloudCreateBucketInput = Schema.Struct({
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(63)),
});
export type FilesCloudCreateBucketInput = typeof FilesCloudCreateBucketInput.Type;

export const FilesCloudObjectInput = Schema.Struct({
  bucketId: Schema.Number,
  /** An object key, or a folder prefix ending in "/". */
  key: CloudKey,
});
export type FilesCloudObjectInput = typeof FilesCloudObjectInput.Type;

export const FilesCloudDeleteResult = Schema.Struct({ deleted: NonNegativeInt });
export type FilesCloudDeleteResult = typeof FilesCloudDeleteResult.Type;

export const FilesCloudDownloadUrl = Schema.Struct({ url: Schema.String });
export type FilesCloudDownloadUrl = typeof FilesCloudDownloadUrl.Type;

export const FilesCloudCopyToCloudInput = Schema.Struct({
  /** Files or folders on the computer. */
  paths: Schema.Array(FilesPath).check(Schema.isMinLength(1), Schema.isMaxLength(1000)),
  bucketId: Schema.Number,
  prefix: Schema.optional(CloudPrefix),
  /** Remove the originals afterwards (a move, e.g. after a browser upload). */
  removeSource: Schema.optional(Schema.Boolean),
});
export type FilesCloudCopyToCloudInput = typeof FilesCloudCopyToCloudInput.Type;

/**
 * One step of an upload the browser sends straight to storage: what it would
 * ask the console's `POST /buckets/{id}/presign` (hence the console's own
 * field names), asked through the daemon because only the daemon holds the
 * token. `put` starts an upload (`size`) or signs part links again
 * (`upload_id`, `first`, `last`); `complete` and `abort` finish one in parts.
 */
export const FilesCloudUploadStepInput = Schema.Struct({
  bucketId: Schema.Number,
  key: CloudKey,
  method: Schema.Literals(["put", "complete", "abort"]),
  size: Schema.optional(NonNegativeInt),
  ttl: Schema.optional(PositiveInt),
  upload_id: Schema.optional(TrimmedNonEmptyString),
  first: Schema.optional(PositiveInt),
  last: Schema.optional(PositiveInt),
});
export type FilesCloudUploadStepInput = typeof FilesCloudUploadStepInput.Type;

export const FilesCloudUploadStepResult = Schema.Struct({
  /** The console's answer, as it came (`@t3tools/shared/cloudUpload` reads it). */
  answer: Schema.optional(Schema.Unknown),
  /**
   * The console said no, or didn't answer (`status` null). `message` is for
   * the person; `detail` is the console's own words, which name the parts it
   * still misses. An answer rather than a `FilesError`, which has neither.
   */
  refusal: Schema.optional(
    Schema.Struct({
      status: Schema.NullOr(Schema.Number),
      message: TrimmedNonEmptyString,
      detail: Schema.String,
    }),
  ),
});
export type FilesCloudUploadStepResult = typeof FilesCloudUploadStepResult.Type;

export const FilesCloudCopyToComputerInput = Schema.Struct({
  bucketId: Schema.Number,
  keys: Schema.Array(CloudKey).check(Schema.isMinLength(1), Schema.isMaxLength(1000)),
  destinationPath: FilesPath,
});
export type FilesCloudCopyToComputerInput = typeof FilesCloudCopyToComputerInput.Type;

export const FilesCloudTransferResult = Schema.Struct({
  files: NonNegativeInt,
  bytes: NonNegativeInt,
  /** Files left out, with the reason (too big, hidden, …). */
  skipped: Schema.Array(Schema.Struct({ name: Schema.String, reason: Schema.String })),
  /**
   * Copy to this computer: where each requested key landed (the file, or the
   * new folder for a folder key), absolute paths. Absent for uploads.
   */
  paths: Schema.optional(Schema.Array(Schema.String)),
  /**
   * Copy to the cloud: files that replaced one already there. `versionKept`:
   * the old one is kept under `<folder>/.versions/<name>/`; else `reason`.
   */
  overwritten: Schema.optional(
    Schema.Array(
      Schema.Struct({
        key: Schema.String,
        versionKept: Schema.Boolean,
        reason: Schema.optional(Schema.String),
      }),
    ),
  ),
});
export type FilesCloudTransferResult = typeof FilesCloudTransferResult.Type;

/* ------------------------------------------------------------------
 * Office documents in Cloud storage: opened from a bucket, saved back
 * there, older copies kept under `<folder>/.versions/<name>/`. Bytes pass
 * through a hidden staging folder in the home (the page reads/writes it
 * with the usual file calls); the version is a content hash, so a save
 * over someone else's newer save is a conflict, never an overwrite.
 * ------------------------------------------------------------------ */

export const FilesCloudOfficeOpenInput = Schema.Struct({
  bucketId: Schema.Number,
  key: CloudKey,
});
export type FilesCloudOfficeOpenInput = typeof FilesCloudOfficeOpenInput.Type;

export const FilesCloudOfficeOpened = Schema.Struct({
  /** Hidden copy on the computer to read the bytes from; the page deletes it. */
  stagedPath: Schema.String,
  version: Schema.String,
  name: Schema.String,
  size: NonNegativeInt,
  /** False for doc/xls/ppt: Office reads them, but can't save them back as they are. */
  writable: Schema.Boolean,
});
export type FilesCloudOfficeOpened = typeof FilesCloudOfficeOpened.Type;

export const FilesCloudOfficeSaveInput = Schema.Struct({
  bucketId: Schema.Number,
  key: CloudKey,
  /** The new bytes, already written to a file in the staging folder. */
  stagedPath: FilesPath,
  /** The version the page opened (or last saved). */
  baseVersion: Schema.NullOr(Schema.String),
  /** Replace even if someone saved in between (the person chose to). */
  force: Schema.optional(Schema.Boolean),
});
export type FilesCloudOfficeSaveInput = typeof FilesCloudOfficeSaveInput.Type;

export const FilesCloudOfficeSaveResult = Schema.Struct({
  kind: Schema.Literals(["saved", "conflict"]),
  /** saved: the new version. conflict: the version in the cloud now (null = deleted). */
  version: Schema.NullOr(Schema.String),
});
export type FilesCloudOfficeSaveResult = typeof FilesCloudOfficeSaveResult.Type;

/** One older copy of an Office document, newest first in a list. */
export const FilesOfficeVersion = Schema.Struct({
  /** Cloud: the object key (download it with cloud.downloadUrl). Computer: an opaque id. */
  id: Schema.String,
  /** When it was replaced by a newer save. */
  createdAt: Schema.NullOr(Schema.String),
  size: NonNegativeInt,
});
export type FilesOfficeVersion = typeof FilesOfficeVersion.Type;

export const FilesOfficeVersionList = Schema.Struct({
  versions: Schema.Array(FilesOfficeVersion),
});
export type FilesOfficeVersionList = typeof FilesOfficeVersionList.Type;

/* ------------------------------------------------------------------
 * Uno Drive — the account's cloud storage as an app (bucket "drive"):
 * search, share links, and a Telegram bot that saves files sent to it.
 * The console does the work; the daemon calls it with this computer's
 * token, so it all keeps working while the computer is asleep.
 * ------------------------------------------------------------------ */

export const FilesDriveFile = Schema.Struct({
  key: Schema.String,
  name: Schema.String,
  size: NonNegativeInt,
  modifiedAt: Schema.NullOr(Schema.String),
});
export type FilesDriveFile = typeof FilesDriveFile.Type;

export const FilesDriveTelegramChat = Schema.Struct({
  id: Schema.Number,
  /** 0 = the shared Uno bot, otherwise the account's own bot. */
  botId: Schema.Number,
  username: Schema.String,
  linkedAt: Schema.NullOr(Schema.String),
});
export type FilesDriveTelegramChat = typeof FilesDriveTelegramChat.Type;

export const FilesDriveState = Schema.Struct({
  /** False when this computer isn't connected to an Uno account or the console has no Drive. */
  available: Schema.Boolean,
  message: Schema.NullOr(Schema.String),
  bucketId: Schema.NullOr(Schema.Number),
  usedBytes: NonNegativeInt,
  /** See FilesCloudState.backupsBytes. */
  backupsBytes: Schema.optional(NonNegativeInt),
  quotaBytes: NonNegativeInt,
  telegram: Schema.Struct({
    sharedBot: Schema.String,
    sharedBotReady: Schema.Boolean,
    ownBot: Schema.NullOr(Schema.Struct({ id: Schema.Number, username: Schema.String })),
    ownBotsAvailable: Schema.Boolean,
    chats: Schema.Array(FilesDriveTelegramChat),
    downloadLimitBytes: NonNegativeInt,
  }),
});
export type FilesDriveState = typeof FilesDriveState.Type;

export const FilesDriveSearchInput = Schema.Struct({
  query: Schema.String.check(Schema.isMaxLength(300)),
  /** Ask a model when nothing matched by name (billed as AI usage). */
  smart: Schema.optional(Schema.Boolean),
});
export type FilesDriveSearchInput = typeof FilesDriveSearchInput.Type;

export const FilesDriveFileList = Schema.Struct({
  files: Schema.Array(FilesDriveFile),
  smart: Schema.Boolean,
});
export type FilesDriveFileList = typeof FilesDriveFileList.Type;

export const FilesDriveRecentInput = Schema.Struct({
  limit: Schema.optional(NonNegativeInt),
});
export type FilesDriveRecentInput = typeof FilesDriveRecentInput.Type;

export const FilesDriveShare = Schema.Struct({
  id: Schema.Number,
  key: Schema.String,
  /** Only right after creating: the console keeps a hash, never the link. */
  url: Schema.NullOr(Schema.String),
  expiresAt: Schema.NullOr(Schema.String),
  downloads: NonNegativeInt,
  createdVia: Schema.String,
  createdAt: Schema.NullOr(Schema.String),
  /** The link asks for a password (the console keeps only its hash). */
  hasPassword: Schema.Boolean,
  /**
   * Who opens it: anyone with the link, with its password, or only the listed
   * people (signed in with Uno by that email). Absent: an older console (link
   * or password, by `hasPassword`).
   */
  access: Schema.optional(Schema.Literals(["link", "password", "people"])),
  emails: Schema.optional(Schema.Array(Schema.String)),
  domains: Schema.optional(Schema.Array(Schema.String)),
});
export type FilesDriveShare = typeof FilesDriveShare.Type;

export const FilesDriveShareCreateInput = Schema.Struct({
  key: CloudKey,
  /** 0/absent = 7 days; at most 90 days. */
  expiresInHours: Schema.optional(NonNegativeInt),
  /** The visitor enters it before the file opens (4–72 bytes); absent = none. */
  password: Schema.optional(Schema.String),
  /** Only these people open it (Uno sign-in by email); not together with `password`. */
  emails: Schema.optional(Schema.Array(Schema.String)),
  /** Everyone with an email at these company domains (`acme.com`). */
  domains: Schema.optional(Schema.Array(Schema.String)),
});
export type FilesDriveShareCreateInput = typeof FilesDriveShareCreateInput.Type;

export const FilesDriveShareList = Schema.Struct({ shares: Schema.Array(FilesDriveShare) });
export type FilesDriveShareList = typeof FilesDriveShareList.Type;

export const FilesDriveIdInput = Schema.Struct({ id: Schema.Number });
export type FilesDriveIdInput = typeof FilesDriveIdInput.Type;

export const FilesDriveTelegramLinkInput = Schema.Struct({
  ownBot: Schema.optional(Schema.Boolean),
});
export type FilesDriveTelegramLinkInput = typeof FilesDriveTelegramLinkInput.Type;

export const FilesDriveTelegramLink = Schema.Struct({
  url: Schema.String,
  expiresAt: Schema.NullOr(Schema.String),
});
export type FilesDriveTelegramLink = typeof FilesDriveTelegramLink.Type;

export const FilesDriveBotConnectInput = Schema.Struct({
  token: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
});
export type FilesDriveBotConnectInput = typeof FilesDriveBotConnectInput.Type;

export const FilesDriveBot = Schema.Struct({ id: Schema.Number, username: Schema.String });
export type FilesDriveBot = typeof FilesDriveBot.Type;

export const FilesDriveOk = Schema.Struct({ ok: Schema.Boolean });
export type FilesDriveOk = typeof FilesDriveOk.Type;
