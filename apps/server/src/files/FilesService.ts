/**
 * FilesService — the daemon side of the Files app.
 *
 * Wraps the file-manager operations (confined to the Work user's home), the
 * public share links (`/s/<token>`, rows in `file_shares`) and publishing a
 * page or folder to Uno Hosting. Errors reaching the client are `FilesError`
 * with a message written for a person, never a stack or an errno dump.
 *
 * @module files/FilesService
 */
import type { Stats } from "node:fs";
import fsPromises from "node:fs/promises";
import os from "node:os";
import nodePath from "node:path";

import {
  FilesError,
  type FilesDeleteInput,
  type FilesDeleteResult,
  type FilesEntry,
  type FilesListInput,
  type FilesListResult,
  type FilesMoveInput,
  type FilesMoveResult,
  type FilesPublishSiteInput,
  type FilesPublishSiteResult,
  type FilesRenameInput,
  type FilesResolveMentionsInput,
  type FilesResolveMentionsResult,
  type FilesSearchInput,
  type FilesSearchResult,
  type FilesShare,
  type FilesShareCreateInput,
  type FilesShareListInput,
  type FilesShareListResult,
  type FilesShareRevokeInput,
  type FilesCreateFolderInput,
  type FilesStatInput,
  type FilesCloudBucket,
  type FilesCloudCopyToCloudInput,
  type FilesCloudUploadStepInput,
  type FilesCloudUploadStepResult,
  type FilesEnsureSpaceInput,
  type FilesCloudCopyToComputerInput,
  type FilesCloudCreateBucketInput,
  type FilesCloudDeleteResult,
  type FilesCloudDownloadUrl,
  type FilesCloudListInput,
  type FilesCloudListResult,
  type FilesCloudObjectInput,
  type FilesCloudState,
  type FilesCloudTransferResult,
  type FilesCloudOfficeOpenInput,
  type FilesCloudOfficeOpened,
  type FilesCloudOfficeSaveInput,
  type FilesCloudOfficeSaveResult,
  type FilesOfficeVersionList,
  type FilesDriveBot,
  type FilesDriveBotConnectInput,
  type FilesDriveFileList,
  type FilesDriveIdInput,
  type FilesDriveOk,
  type FilesDriveRecentInput,
  type FilesDriveSearchInput,
  type FilesDriveShare,
  type FilesDriveShareCreateInput,
  type FilesDriveShareList,
  type FilesDriveState,
  type FilesDriveTelegramLink,
  type FilesDriveTelegramLinkInput,
  FILES_SHARE_ROUTE_PREFIX,
} from "@t3tools/contracts";
import { Context, Effect, Layer, Option, Result } from "effect";

import { FileSharesRepository, type FileShareRow } from "../persistence/Services/FileShares.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { atomicWriteFile, type AtomicWriteConflict } from "./atomicWrite.ts";
import {
  createFolder,
  deleteEntries,
  invalidateListFolderCache,
  listFolder,
  moveEntries,
  type MovedEntry,
  renameEntry,
  searchByName,
  statPath,
  statResolved,
  toFilesEntry,
} from "./fileManager.ts";
import { weakFileEtag } from "./filesCaches.ts";
import { resolveFileMentions } from "./fileMentions.ts";
import {
  configuredFilesRoot,
  FilesPathError,
  isHiddenPath,
  resolveFilesRoot,
  resolveInsideRoot,
} from "./filesPaths.ts";
import {
  driveBotConnect,
  driveBotDisconnect,
  driveRecent,
  driveSearch,
  driveShareCreate,
  driveShareList,
  driveShareRevoke,
  driveState,
  driveTelegramLink,
  driveTelegramUnlink,
  unavailableDriveState,
} from "./drive.ts";
import {
  cloudCreateBucket,
  cloudDelete,
  cloudList,
  cloudPresign,
  cloudState,
  cloudUploadStep,
  copyToCloud,
  copyToComputer,
  type CloudDeps,
} from "./cloudStorage.ts";
import { ensureDiskSpace, spaceCheckPath } from "./diskSpace.ts";
import { CLOUD_OFFICE_STAGING_DIR, openCloudOffice, saveCloudOffice } from "./cloudOffice.ts";
import { listCloudOfficeVersions } from "./officeVersions.ts";
import { publishToUnoHosting, SiteHostingLimitError } from "./sitePublish.ts";
import {
  generateShareToken,
  hashSharePassword,
  shareExpiresAt,
  shareStatus,
} from "./shareTokens.ts";
import { officeShareInfo } from "./shareOffice.ts";

export { FILES_ROOT_ENV } from "./filesPaths.ts";

export interface ResolvedOwnerFile {
  readonly resolved: string;
  readonly stats: Stats;
}

export type WriteOwnerFileResult =
  | {
      readonly kind: "written";
      readonly entry: FilesEntry;
      readonly sha256: string;
      readonly mtimeMs: number;
      readonly etag: string;
    }
  | {
      readonly kind: "conflict";
      readonly conflict: AtomicWriteConflict;
    };

export interface FilesServiceShape {
  readonly rootPath: Effect.Effect<string, FilesError>;
  readonly list: (input: FilesListInput) => Effect.Effect<FilesListResult, FilesError>;
  readonly stat: (input: FilesStatInput) => Effect.Effect<FilesEntry, FilesError>;
  readonly createFolder: (input: FilesCreateFolderInput) => Effect.Effect<FilesEntry, FilesError>;
  readonly rename: (input: FilesRenameInput) => Effect.Effect<FilesEntry, FilesError>;
  readonly move: (input: FilesMoveInput) => Effect.Effect<FilesMoveResult, FilesError>;
  readonly remove: (input: FilesDeleteInput) => Effect.Effect<FilesDeleteResult, FilesError>;
  readonly search: (input: FilesSearchInput) => Effect.Effect<FilesSearchResult, FilesError>;
  readonly resolveMentions: (
    input: FilesResolveMentionsInput,
  ) => Effect.Effect<FilesResolveMentionsResult, FilesError>;
  readonly createShare: (input: FilesShareCreateInput) => Effect.Effect<FilesShare, FilesError>;
  readonly listShares: (
    input: FilesShareListInput,
  ) => Effect.Effect<FilesShareListResult, FilesError>;
  readonly revokeShare: (input: FilesShareRevokeInput) => Effect.Effect<FilesShare, FilesError>;
  readonly publishSite: (
    input: FilesPublishSiteInput,
  ) => Effect.Effect<FilesPublishSiteResult, FilesError>;
  /**
   * A page the server made itself (a report), not a folder of the person's:
   * published with a password from its first second. `fallbackSlug`: taken
   * when the account's limit refuses a new site.
   */
  readonly publishGeneratedSite: (input: {
    readonly html: string;
    readonly slug: string;
    /** A random password (opened by a key link), or… */
    readonly password?: string;
    /** …only these people, signed in with Uno by email (no password, no key link). */
    readonly people?: {
      readonly emails: ReadonlyArray<string>;
      readonly domains: ReadonlyArray<string>;
    };
    readonly fallbackSlug?: string;
  }) => Effect.Effect<FilesPublishSiteResult, FilesError>;
  /** Owner download route: a file path resolved inside the root together with its stat. */
  readonly resolveOwnerFile: (path: string) => Effect.Effect<ResolvedOwnerFile, FilesError>;
  /** Owner raw write route (`PUT /api/files/raw`): atomic, path-jailed, conflict-checked write. */
  readonly writeOwnerFile: (input: {
    readonly path: string;
    readonly bytes: Uint8Array;
    readonly expectedSha256?: string | undefined;
    readonly ifMatch?: string | undefined;
  }) => Effect.Effect<WriteOwnerFileResult, FilesError>;
  /** Public route: the share behind a token (any status; the caller decides). */
  readonly findShareByToken: (token: string) => Effect.Effect<FileShareRow | null, FilesError>;
  readonly recordShareAccess: (shareId: string) => Effect.Effect<void>;
  readonly cloudState: Effect.Effect<FilesCloudState, FilesError>;
  readonly cloudList: (
    input: FilesCloudListInput,
  ) => Effect.Effect<FilesCloudListResult, FilesError>;
  readonly cloudCreateBucket: (
    input: FilesCloudCreateBucketInput,
  ) => Effect.Effect<FilesCloudBucket, FilesError>;
  readonly cloudDelete: (
    input: FilesCloudObjectInput,
  ) => Effect.Effect<FilesCloudDeleteResult, FilesError>;
  readonly cloudDownloadUrl: (
    input: FilesCloudObjectInput,
  ) => Effect.Effect<FilesCloudDownloadUrl, FilesError>;
  readonly cloudCopyToCloud: (
    input: FilesCloudCopyToCloudInput,
  ) => Effect.Effect<FilesCloudTransferResult, FilesError>;
  /** One step of a browser's upload straight to storage (cloudStorage.ts). */
  readonly cloudUploadStep: (
    input: FilesCloudUploadStepInput,
  ) => Effect.Effect<FilesCloudUploadStepResult, FilesError>;
  /** Fails with a message for the person when the bytes won't fit (diskSpace.ts). */
  readonly ensureSpace: (input: FilesEnsureSpaceInput) => Effect.Effect<{}, FilesError>;
  readonly cloudCopyToComputer: (
    input: FilesCloudCopyToComputerInput,
  ) => Effect.Effect<FilesCloudTransferResult, FilesError>;
  readonly cloudOfficeOpen: (
    input: FilesCloudOfficeOpenInput,
  ) => Effect.Effect<FilesCloudOfficeOpened, FilesError>;
  readonly cloudOfficeSave: (
    input: FilesCloudOfficeSaveInput,
  ) => Effect.Effect<FilesCloudOfficeSaveResult, FilesError>;
  readonly cloudOfficeVersions: (
    input: FilesCloudOfficeOpenInput,
  ) => Effect.Effect<FilesOfficeVersionList, FilesError>;
  /** Uno Drive (bucket "drive" + share links + Telegram), see files/drive.ts. */
  readonly driveState: Effect.Effect<FilesDriveState, FilesError>;
  readonly driveSearch: (
    input: FilesDriveSearchInput,
  ) => Effect.Effect<FilesDriveFileList, FilesError>;
  readonly driveRecent: (
    input: FilesDriveRecentInput,
  ) => Effect.Effect<FilesDriveFileList, FilesError>;
  readonly driveShareCreate: (
    input: FilesDriveShareCreateInput & { readonly via?: "app" | "agent" },
  ) => Effect.Effect<FilesDriveShare, FilesError>;
  readonly driveShareList: Effect.Effect<FilesDriveShareList, FilesError>;
  readonly driveShareRevoke: (input: FilesDriveIdInput) => Effect.Effect<FilesDriveOk, FilesError>;
  readonly driveTelegramLink: (
    input: FilesDriveTelegramLinkInput,
  ) => Effect.Effect<FilesDriveTelegramLink, FilesError>;
  readonly driveTelegramUnlink: (
    input: FilesDriveIdInput,
  ) => Effect.Effect<FilesDriveOk, FilesError>;
  readonly driveBotConnect: (
    input: FilesDriveBotConnectInput,
  ) => Effect.Effect<FilesDriveBot, FilesError>;
  readonly driveBotDisconnect: Effect.Effect<FilesDriveOk, FilesError>;
  /** Ids of every link (live or not) ever made to this exact path. */
  readonly shareIdsForPath: (path: string) => Effect.Effect<ReadonlyArray<string>, FilesError>;
}

export class FilesService extends Context.Service<FilesService, FilesServiceShape>()(
  "t3/files/FilesService",
) {}

const nowIso = () => new Date().toISOString();

function describe(cause: unknown, fallback: string): string {
  if (cause instanceof FilesPathError) return cause.message;
  const code = (cause as NodeJS.ErrnoException | undefined)?.code;
  if (code === "EACCES" || code === "EPERM") return "You don't have permission to do that here.";
  if (code === "ENOSPC") return "The disk is full.";
  if (code === "ENOENT") return "This file or folder no longer exists.";
  if (code === "ENOTEMPTY") return "The folder isn't empty.";
  const detail = cause instanceof Error ? cause.message : null;
  return detail ? `${fallback} (${detail})` : fallback;
}

function attempt<A>(run: () => Promise<A>, fallback: string): Effect.Effect<A, FilesError> {
  return Effect.tryPromise({
    try: run,
    catch: (cause) => new FilesError({ message: describe(cause, fallback), cause }),
  });
}

/** Several items, and it stopped at one of them: how many are done, and why not the rest. */
function stoppedMidway(
  error: FilesError,
  paths: ReadonlyArray<string>,
  done: number,
  verb: "moved" | "deleted",
): FilesError {
  const at = paths[done];
  if (done === 0 || at === undefined) return error;
  const name = `“${nodePath.basename(at)}”`;
  const why = error.message.includes(name) ? error.message : `${name}: ${error.message}`;
  return new FilesError({
    message: `${done} of ${paths.length} ${verb}, the rest stayed. ${why}`,
    cause: error.cause,
  });
}

function persistenceError(cause: unknown): FilesError {
  return new FilesError({ message: "Couldn't update share links. Try again.", cause });
}

export function toFilesShare(row: FileShareRow): FilesShare {
  return {
    id: row.shareId,
    token: row.token,
    path: row.path,
    name: row.path.split("/").findLast((segment) => segment.length > 0) ?? row.path,
    kind: row.kind,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    revokedAt: row.revokedAt,
    hasPassword: row.passwordHash !== null,
    access: row.access,
    accessCount: row.accessCount,
    lastAccessedAt: row.lastAccessedAt,
    urlPath: `${FILES_SHARE_ROUTE_PREFIX}/${row.token}`,
  };
}

const NOT_LINKED =
  "Connect this computer to your Uno account to use Uno Drive (Settings → Account).";

export const makeFilesService = (
  options: { readonly root?: string; readonly cloud?: Partial<CloudDeps> } = {},
) =>
  Effect.gen(function* () {
    const shares = yield* FileSharesRepository;
    const settings = yield* ServerSettingsService;
    const configuredRoot = options.root ?? configuredFilesRoot();

    // Resolved on first use (the home may be created after the daemon starts).
    const rootPath = yield* Effect.cached(
      attempt(() => resolveFilesRoot(configuredRoot), "The home folder isn't available."),
    );

    const withRoot = <A>(fallback: string, run: (root: string) => Promise<A>) =>
      rootPath.pipe(Effect.flatMap((root) => attempt(() => run(root), fallback)));

    const list: FilesServiceShape["list"] = (input) =>
      withRoot("Couldn't open this folder.", (root) => listFolder(root, input));

    const stat: FilesServiceShape["stat"] = (input) =>
      withRoot("Couldn't read this item.", (root) => statPath(root, input.path));

    const create: FilesServiceShape["createFolder"] = (input) =>
      withRoot("Couldn't create the folder.", (root) => createFolder(root, input));

    const rename: FilesServiceShape["rename"] = (input) =>
      Effect.gen(function* () {
        const result = yield* withRoot("Couldn't rename it.", (root) => renameEntry(root, input));
        if (result.from !== result.entry.path) {
          yield* shares
            .repointPath({ fromPath: result.from, toPath: result.entry.path })
            .pipe(Effect.mapError(persistenceError));
        }
        return result.entry;
      });

    const move: FilesServiceShape["move"] = (input) =>
      Effect.gen(function* () {
        const moved: MovedEntry[] = [];
        const outcome = yield* Effect.result(
          withRoot("Couldn't move it.", (root) => moveEntries(root, input, moved)),
        );
        // The links follow what has moved, also when it stopped midway.
        for (const item of moved) {
          if (item.from === item.entry.path) continue;
          yield* shares
            .repointPath({ fromPath: item.from, toPath: item.entry.path })
            .pipe(Effect.mapError(persistenceError));
        }
        if (Result.isFailure(outcome)) {
          return yield* stoppedMidway(outcome.failure, input.paths, moved.length, "moved");
        }
        return { entries: moved.map((item) => item.entry) };
      });

    const remove: FilesServiceShape["remove"] = (input) =>
      Effect.gen(function* () {
        const deleted: string[] = [];
        const outcome = yield* Effect.result(
          withRoot("Couldn't delete it.", (root) => deleteEntries(root, input.paths, deleted)),
        );
        let revokedShares = 0;
        for (const path of deleted) {
          revokedShares += yield* shares
            .revokeUnder({ path, revokedAt: nowIso() })
            .pipe(Effect.mapError(persistenceError));
        }
        if (Result.isFailure(outcome)) {
          return yield* stoppedMidway(outcome.failure, input.paths, deleted.length, "deleted");
        }
        return { deleted: deleted.length, revokedShares };
      });

    const search: FilesServiceShape["search"] = (input) =>
      withRoot("Search didn't finish.", (root) => searchByName(root, input));

    const resolveMentions: FilesServiceShape["resolveMentions"] = (input) =>
      withRoot("Couldn't check these files.", (root) => resolveFileMentions(root, input));

    const createShare: FilesServiceShape["createShare"] = (input) =>
      Effect.gen(function* () {
        const root = yield* rootPath;
        const target = yield* attempt(
          () => resolveInsideRoot(root, input.path),
          "Couldn't share this item.",
        );
        if (target === root) {
          return yield* new FilesError({
            message: "Your whole home folder can't be shared. Share a file or a folder inside it.",
          });
        }
        if (isHiddenPath(root, target)) {
          return yield* new FilesError({
            message: "Hidden files and folders (names starting with a dot) can't be shared.",
          });
        }
        const entry = yield* attempt(() => statResolved(root, target), "Couldn't share this item.");
        const access = input.access ?? "view";
        if (access !== "view") {
          const office = entry.kind === "directory" ? null : officeShareInfo(target);
          if (!office) {
            return yield* new FilesError({
              message:
                "Only Word, Excel and PowerPoint files can be shared for commenting or editing.",
            });
          }
          if (!office.writable) {
            return yield* new FilesError({
              message: `Old .${office.extension} files can only be shared to view. Save it as .docx, .xlsx or .pptx to let people edit.`,
            });
          }
          if (access === "comment" && !office.commentable) {
            return yield* new FilesError({
              message:
                "Comment links work for Word documents (.docx) for now. Share this file to view or to edit.",
            });
          }
        }
        const passwordHash =
          input.password === null || input.password === undefined
            ? null
            : yield* attempt(
                () => hashSharePassword(input.password!),
                "Couldn't set the password.",
              );
        const now = new Date();
        const row: FileShareRow = {
          shareId: crypto.randomUUID(),
          token: generateShareToken(),
          path: target,
          kind: entry.kind === "directory" ? "folder" : "file",
          createdAt: now.toISOString(),
          expiresAt: shareExpiresAt(now, input.expiresInSeconds),
          revokedAt: null,
          passwordHash,
          access,
          accessCount: 0,
          lastAccessedAt: null,
        };
        yield* shares.create(row).pipe(Effect.mapError(persistenceError));
        yield* Effect.logInfo("files.share.created", {
          shareId: row.shareId,
          kind: row.kind,
          expiresAt: row.expiresAt,
          password: passwordHash !== null,
          access,
        });
        return toFilesShare(row);
      });

    const listShares: FilesServiceShape["listShares"] = (input) =>
      Effect.gen(function* () {
        const rows = yield* shares
          .list({ path: input.path })
          .pipe(Effect.mapError(persistenceError));
        const now = new Date();
        const visible = input.includeInactive
          ? rows
          : rows.filter((row) => shareStatus(row, now) === "active");
        return { shares: visible.map(toFilesShare) };
      });

    const revokeShare: FilesServiceShape["revokeShare"] = (input) =>
      Effect.gen(function* () {
        yield* shares
          .revoke({ shareId: input.id, revokedAt: nowIso() })
          .pipe(Effect.mapError(persistenceError));
        const row = yield* shares.getById(input.id).pipe(Effect.mapError(persistenceError));
        if (Option.isNone(row)) {
          return yield* new FilesError({ message: "This link doesn't exist anymore." });
        }
        yield* Effect.logInfo("files.share.revoked", { shareId: input.id });
        return toFilesShare(row.value);
      });

    const publishSite: FilesServiceShape["publishSite"] = (input) =>
      Effect.gen(function* () {
        const root = yield* rootPath;
        const target = yield* attempt(
          () => resolveInsideRoot(root, input.path),
          "Couldn't publish this.",
        );
        if (target === root || isHiddenPath(root, target)) {
          return yield* new FilesError({
            message: "Pick a web page or a folder with a website inside your home folder.",
          });
        }
        const current = yield* settings.getSettings.pipe(Effect.orElseSucceed(() => null));
        // The machine's own token (hosting:publish); the account key only
        // when a person put one in Settings.
        const apiKey = current?.uno.boxToken?.trim() || current?.uno.apiKey.trim() || "";
        if (apiKey.length === 0) {
          return yield* new FilesError({
            message:
              "Publishing needs this computer to be connected to your Uno account (Settings → Uno account).",
          });
        }
        const result = yield* attempt(
          () =>
            publishToUnoHosting({
              path: target,
              slug: input.slug,
              password: input.password,
              ipAllowlist: input.ipAllowlist,
              accessEmails: input.accessEmails,
              accessDomains: input.accessDomains,
              apiKey,
            }),
          "Publishing didn't work.",
        );
        yield* Effect.logInfo("files.site.published", {
          slug: result.slug,
          files: result.filesCount,
          bytes: result.sizeBytes,
          password: result.hasPassword === true,
          ipAllowlist: result.ipAllowlist?.length ?? 0,
          people: result.access?.mode === "people",
        });
        return result;
      });

    const publishGeneratedSite: FilesServiceShape["publishGeneratedSite"] = (input) =>
      Effect.gen(function* () {
        const current = yield* settings.getSettings.pipe(Effect.orElseSucceed(() => null));
        const apiKey = current?.uno.boxToken?.trim() || current?.uno.apiKey.trim() || "";
        if (apiKey.length === 0) {
          return yield* new FilesError({
            message:
              "Publishing needs this computer to be connected to your Uno account (Settings → Uno account).",
          });
        }
        return yield* attempt(async () => {
          const folder = await fsPromises.mkdtemp(nodePath.join(os.tmpdir(), "uno-site-"));
          try {
            const page = nodePath.join(folder, "index.html");
            await fsPromises.writeFile(page, input.html, { mode: 0o600 });
            const publish = (slug: string) =>
              publishToUnoHosting({
                path: page,
                slug,
                password: input.password,
                accessEmails: input.people?.emails,
                accessDomains: input.people?.domains,
                apiKey,
              });
            try {
              return await publish(input.slug);
            } catch (error) {
              // The day's limit counts new sites only: an old slug still goes up.
              if (error instanceof SiteHostingLimitError && input.fallbackSlug !== undefined) {
                return await publish(input.fallbackSlug);
              }
              throw error;
            }
          } finally {
            await fsPromises.rm(folder, { recursive: true, force: true });
          }
        }, "Publishing didn't work.");
      });

    const resolveOwnerFile: FilesServiceShape["resolveOwnerFile"] = (path) =>
      withRoot("Couldn't open this file.", async (root) => {
        const resolved = await resolveInsideRoot(root, path);
        const stats = await fsPromises.stat(resolved);
        if (!stats.isFile()) throw new FilesPathError("not_a_file", "This is a folder.");
        return { resolved, stats };
      });

    const writeOwnerFile: FilesServiceShape["writeOwnerFile"] = (input) =>
      withRoot("Couldn't save this file.", async (root) => {
        let target = await resolveInsideRoot(root, input.path, { mustExist: false });
        if (target === root) {
          throw new FilesPathError("not_a_file", "This is a folder.");
        }

        // Guard dangling symlinks: `resolveInsideRoot(..., { mustExist: false })`
        // returns `realpath(parent)/basename` when `realpath(target)` fails, so
        // if that path is itself a dangling symlink we must verify its target
        // stays inside the files root before writing through it.
        let isSymlink = false;
        try {
          const linkStat = await fsPromises.lstat(target);
          if (linkStat.isSymbolicLink()) {
            isSymlink = true;
            const rawTarget = await fsPromises.readlink(target);
            const resolvedLink = nodePath.resolve(nodePath.dirname(target), rawTarget);
            target = await resolveInsideRoot(root, resolvedLink, { mustExist: false });
            if (target === root) {
              throw new FilesPathError("not_a_file", "This is a folder.");
            }
          }
        } catch (error) {
          if (error instanceof FilesPathError) throw error;
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }

        const result = await atomicWriteFile({
          targetPath: target,
          data: input.bytes,
          expectedSha256: input.expectedSha256,
          ifMatch: input.ifMatch,
          createParentDirs: false,
        });

        if (result.kind === "conflict") {
          return { kind: "conflict" as const, conflict: result.conflict };
        }

        const lexicalDir = nodePath.dirname(nodePath.resolve(input.path));
        invalidateListFolderCache(lexicalDir);

        return {
          kind: "written" as const,
          entry: toFilesEntry(root, result.realPath, result.stats, isSymlink),
          sha256: result.sha256,
          mtimeMs: result.mtimeMs,
          etag: weakFileEtag(result.stats),
        };
      });

    const findShareByToken: FilesServiceShape["findShareByToken"] = (token) =>
      shares
        .getByToken(token)
        .pipe(Effect.map(Option.getOrNull), Effect.mapError(persistenceError));

    const recordShareAccess: FilesServiceShape["recordShareAccess"] = (shareId) =>
      shares.recordAccess({ shareId, at: nowIso() }).pipe(Effect.ignore);

    // This computer's own console token (work-machine token); the account
    // key only when a person put one in Settings.
    const cloudDeps = settings.getSettings.pipe(
      Effect.map((current) => current.uno.boxToken?.trim() || current.uno.apiKey.trim()),
      Effect.orElseSucceed(() => ""),
      Effect.flatMap((token) =>
        token.length > 0
          ? Effect.succeed<CloudDeps>({ ...options.cloud, token })
          : Effect.fail(new FilesError({ message: NOT_LINKED })),
      ),
    );
    const withCloud = <A>(fallback: string, run: (deps: CloudDeps) => Promise<A>) =>
      cloudDeps.pipe(Effect.flatMap((deps) => attempt(() => run(deps), fallback)));

    const cloudStateEffect: FilesServiceShape["cloudState"] = settings.getSettings.pipe(
      Effect.map((current) => current.uno.boxToken?.trim() || current.uno.apiKey.trim()),
      Effect.orElseSucceed(() => ""),
      Effect.flatMap((token) =>
        token.length === 0
          ? Effect.succeed<FilesCloudState>({
              available: false,
              message: NOT_LINKED,
              usedBytes: 0,
              quotaBytes: 0,
              overQuota: false,
              buckets: [],
            })
          : attempt(
              () => cloudState({ ...options.cloud, token }),
              "Couldn't reach Cloud storage.",
            ).pipe(
              Effect.catch((error) =>
                Effect.succeed<FilesCloudState>({
                  available: false,
                  message: error.message,
                  usedBytes: 0,
                  quotaBytes: 0,
                  overQuota: false,
                  buckets: [],
                }),
              ),
            ),
      ),
    );

    const cloudCopyToCloudEffect: FilesServiceShape["cloudCopyToCloud"] = (input) =>
      Effect.gen(function* () {
        const root = yield* rootPath;
        const resolved: string[] = [];
        for (const path of input.paths) {
          const target = yield* attempt(() => resolveInsideRoot(root, path), "Couldn't copy it.");
          if (target === root) {
            return yield* new FilesError({
              message: "Pick files or folders inside your home folder.",
            });
          }
          resolved.push(target);
        }
        const result = yield* withCloud("Copying to Cloud storage didn't finish.", (deps) =>
          copyToCloud(deps, { paths: resolved, bucketId: input.bucketId, prefix: input.prefix }),
        );
        if (input.removeSource) {
          // A move: drop only what actually arrived in the cloud.
          for (const path of result.uploadedPaths) {
            yield* attempt(() => fsPromises.rm(path, { force: true }), "Couldn't clean up.").pipe(
              Effect.ignore,
            );
          }
        }
        yield* Effect.logInfo("files.cloud.upload", {
          files: result.files,
          bytes: result.bytes,
          replaced: result.overwritten.length,
        });
        return {
          files: result.files,
          bytes: result.bytes,
          skipped: result.skipped,
          ...(result.overwritten.length > 0 ? { overwritten: result.overwritten } : {}),
        };
      });

    const cloudCopyToComputerEffect: FilesServiceShape["cloudCopyToComputer"] = (input) =>
      Effect.gen(function* () {
        const root = yield* rootPath;
        const destination = yield* attempt(
          () => resolveInsideRoot(root, input.destinationPath),
          "Couldn't copy here.",
        );
        const result = yield* withCloud("Copying to this computer didn't finish.", (deps) =>
          copyToComputer(deps, {
            bucketId: input.bucketId,
            keys: input.keys,
            destinationDir: destination,
          }),
        );
        yield* Effect.logInfo("files.cloud.download", { files: result.files, bytes: result.bytes });
        return result;
      });

    const cloudOfficeOpenEffect: FilesServiceShape["cloudOfficeOpen"] = (input) =>
      Effect.gen(function* () {
        const root = yield* rootPath;
        const opened = yield* withCloud("Couldn't open the document from Cloud storage.", (deps) =>
          openCloudOffice(deps, { bucketId: input.bucketId, key: input.key, homeDir: root }),
        );
        yield* Effect.logInfo("files.cloud.office.open", {
          bucketId: input.bucketId,
          bytes: opened.size,
        });
        return opened;
      });

    const cloudOfficeSaveEffect: FilesServiceShape["cloudOfficeSave"] = (input) =>
      Effect.gen(function* () {
        const root = yield* rootPath;
        const staged = yield* attempt(
          () => resolveInsideRoot(root, input.stagedPath),
          "Couldn't read the document to save.",
        );
        const stagingRoot = nodePath.join(root, CLOUD_OFFICE_STAGING_DIR) + nodePath.sep;
        if (!staged.startsWith(stagingRoot)) {
          return yield* new FilesError({ message: "Couldn't read the document to save." });
        }
        const bytes = yield* attempt(
          () => fsPromises.readFile(staged),
          "Couldn't read the document to save.",
        ).pipe(Effect.ensuring(Effect.promise(() => fsPromises.rm(staged, { force: true }))));
        const result = yield* withCloud("Couldn't save to Cloud storage.", (deps) =>
          saveCloudOffice(deps, {
            bucketId: input.bucketId,
            key: input.key,
            bytes: new Uint8Array(bytes),
            baseVersion: input.baseVersion,
            force: input.force === true,
          }),
        );
        yield* Effect.logInfo("files.cloud.office.save", {
          bucketId: input.bucketId,
          result: result.kind,
          bytes: bytes.length,
          forced: input.force === true,
        });
        return result.kind === "saved"
          ? { kind: "saved" as const, version: result.version }
          : { kind: "conflict" as const, version: result.currentVersion };
      });

    const driveStateEffect: FilesServiceShape["driveState"] = cloudDeps.pipe(
      Effect.flatMap((deps) => attempt(() => driveState(deps), "Couldn't reach Uno Drive.")),
      Effect.catch((error) => Effect.succeed(unavailableDriveState(error.message))),
    );

    return {
      driveState: driveStateEffect,
      driveSearch: (input) =>
        withCloud("Couldn't search Uno Drive.", (deps) => driveSearch(deps, input)),
      driveRecent: (input) =>
        withCloud("Couldn't read Uno Drive.", (deps) => driveRecent(deps, input)),
      driveShareCreate: (input) =>
        withCloud("Couldn't make a link.", (deps) => driveShareCreate(deps, input)).pipe(
          Effect.tap((share) => Effect.logInfo("files.drive.share", { id: share.id })),
        ),
      driveShareList: withCloud("Couldn't list the links.", (deps) => driveShareList(deps)),
      driveShareRevoke: (input) =>
        withCloud("Couldn't turn the link off.", (deps) => driveShareRevoke(deps, input.id)),
      driveTelegramLink: (input) =>
        withCloud("Couldn't make a Telegram link.", (deps) => driveTelegramLink(deps, input)),
      driveTelegramUnlink: (input) =>
        withCloud("Couldn't disconnect the chat.", (deps) => driveTelegramUnlink(deps, input.id)),
      driveBotConnect: (input) =>
        withCloud("Couldn't connect the bot.", (deps) => driveBotConnect(deps, input.token)),
      driveBotDisconnect: withCloud("Couldn't disconnect the bot.", (deps) =>
        driveBotDisconnect(deps),
      ),
      cloudOfficeVersions: (input) =>
        withCloud("Couldn't list the older versions.", async (deps) => ({
          versions: await listCloudOfficeVersions(deps, input),
        })),
      shareIdsForPath: (path) =>
        shares.list({ path }).pipe(
          Effect.map((rows) => rows.map((row) => row.shareId)),
          Effect.mapError(persistenceError),
        ),
      cloudOfficeOpen: cloudOfficeOpenEffect,
      cloudOfficeSave: cloudOfficeSaveEffect,
      cloudState: cloudStateEffect,
      cloudList: (input) =>
        withCloud("Couldn't open this bucket.", (deps) => cloudList(deps, input)),
      cloudCreateBucket: (input) =>
        withCloud("Couldn't create the bucket.", (deps) => cloudCreateBucket(deps, input.name)),
      cloudDelete: (input) =>
        withCloud("Couldn't delete it.", async (deps) => ({
          deleted: await cloudDelete(deps, input.bucketId, input.key),
        })),
      cloudDownloadUrl: (input) =>
        withCloud("Couldn't prepare the download.", async (deps) => ({
          url: await cloudPresign(deps, input.bucketId, input.key, "get"),
        })),
      cloudCopyToCloud: cloudCopyToCloudEffect,
      cloudUploadStep: (input) =>
        withCloud("Couldn't reach Cloud storage.", (deps) => cloudUploadStep(deps, input)),
      ensureSpace: (input) =>
        withRoot("Couldn't check the free space.", async (root) => {
          await ensureDiskSpace(spaceCheckPath(root, input.path), input.bytes);
          return {};
        }),
      cloudCopyToComputer: cloudCopyToComputerEffect,
      rootPath,
      list,
      stat,
      createFolder: create,
      rename,
      move,
      remove,
      search,
      resolveMentions,
      createShare,
      listShares,
      revokeShare,
      publishSite,
      publishGeneratedSite,
      resolveOwnerFile,
      writeOwnerFile,
      findShareByToken,
      recordShareAccess,
    } satisfies FilesServiceShape;
  });

export const FilesServiceLive = Layer.effect(FilesService, makeFilesService());
