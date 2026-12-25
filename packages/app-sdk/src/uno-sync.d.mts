// Types of uno-sync.mjs — "a project lives on all your computers".
import type { Storage } from "./git-remote-uno.mjs";

export declare const SYNC_DIR: string;
export declare const MAX_PROJECT_BYTES: number;
/** The ceiling for a project the person chose to keep everywhere (`allowBig`): 2 GiB − 128 MiB. */
export declare const MAX_BIG_PROJECT_BYTES: number;
export declare const MAX_FILE_BYTES: number;
export declare const LOCK_STALE_MS: number;
export declare const DEFAULT_EXCLUDES: ReadonlyArray<string>;
export declare const SECRET_PATTERN: RegExp;
export declare const BUILD_FOLDERS: ReadonlyArray<string>;

/** Run a sync that also holds back files with one of these values inside (kept in memory only). */
export declare function withPrivateValues<A>(
  values: ReadonlyArray<string>,
  run: () => Promise<A>,
): Promise<A>;
export declare function isKeyFile(relative: string): boolean;
export declare function builtFolders(files: string[]): string[];
export declare function heldMessage(files: string[]): string;
export declare function safeRelative(raw: unknown): string | null;
export declare function safeRemoteUrl(raw: unknown): string | null;
export declare const SNAPSHOT_GIT_DIR: string;
export declare function snapshotGitDir(dir: string): string;
export declare function defaultName(dir: string): string;
export declare function ensureHelperLauncher(home: string): Promise<string>;
export declare function ownGit(
  dir: string,
  env: NodeJS.ProcessEnv,
): Promise<{ top: string; gitDir: string } | null>;

export type SyncState = "synced" | "conflict" | "too-big" | "blocked" | "busy" | "error" | "empty";

export interface ConflictRecord {
  files: string[];
  kept: Record<string, "mine" | "theirs">;
  mine: string;
  theirs: string;
  theirsFrom: string | null;
  /** Someone else's name, when another person changed the file. */
  theirsPerson?: string | null;
  at: string;
  /**
   * Set in a repository synced on the hidden track: the branch whose working
   * folder changed in the same place on two computers. Nothing was overwritten:
   * this computer keeps its version until the person picks one.
   */
  track?: string;
}

/** A branch with new commits on two computers: the other side, next to it. */
export interface DivergedBranch {
  branch: string;
  /** The branch Uno made next to it, e.g. `feature-x-from-cloud`. */
  neighbor: string;
  /** Whose side it is: a computer's name, or `cloud`. */
  from: string;
}

export interface SyncResult {
  ok: boolean;
  name: string;
  dir: string;
  mode: "snapshot" | "git";
  state: SyncState;
  pushed: boolean;
  pulled: boolean;
  changedFiles: number;
  head: string | null;
  conflict: ConflictRecord | null;
  /** Files with something that looks like a key inside: they wait on this computer. */
  held: string[];
  message: string;
  /** The project's GitHub or GitLab side of this sync, when it has one. */
  host?: HostSync;
  /** The cloud's version this copy last saw or saved (`seq`, the commit it shows). */
  cloud?: { seq: number; version: string | null } | null;
  /**
   * State "too-big" because of the whole project's size (not one file's):
   * `bytes` now, the `limit` it hit, and whether the person can still choose to
   * keep it everywhere (`canAllow`: over MAX_PROJECT_BYTES, within
   * MAX_BIG_PROJECT_BYTES, not allowed yet). Folders without git only.
   */
  tooBig?: { bytes: number; limit: number; canAllow: boolean };
  /** A repository: its branches with new commits on two computers (state "blocked"). */
  diverged?: DivergedBranch[];
  /**
   * A repository whose sync has waited 10 minutes or more for something that
   * doesn't heal by itself (state "error"); null when it syncs.
   */
  stuck?: { since: string; reason: string } | null;
}

export interface HostSync {
  remote: string;
  /** Its name for people: "GitHub", "GitLab" or the remote's name. */
  place: string;
  state: SyncState;
  pushed: boolean;
  pulled: boolean;
  message: string;
}

export interface ProjectMeta {
  mode: "snapshot" | "git";
  remotes?: Record<string, string>;
  folderName?: string;
  createdBy?: string;
  createdAt?: string;
}

export interface SyncCtx {
  home: string;
  env: NodeJS.ProcessEnv;
  hostname?: string;
  /** The name on the versions this computer saves. */
  person?: string | null;
  now?: () => number;
  storage?: Storage;
  /**
   * How a person's own repository syncs. "hidden": as it is, with Uno's state on
   * refs/uno/*; "legacy" (default): Uno merges branches itself, as before.
   */
  track?: "hidden" | "legacy";
}

export declare class SyncError extends Error {
  readonly state: SyncState;
}

export declare function readMeta(storage: Storage, name: string): Promise<ProjectMeta | null>;
export declare function writeMeta(storage: Storage, name: string, meta: ProjectMeta): Promise<void>;
export declare function readConflict(gitDir: string): Promise<ConflictRecord | null>;

export declare function syncProject(
  input: {
    dir: string;
    name?: string | null;
    adopt?: boolean;
    reason?: string;
    /** A remote that is pulled from and pushed to on each sync, next to the Uno cloud. */
    hostRemote?: string | null;
    /** This computer has no way to the Uno cloud: only `hostRemote` syncs. */
    skipCloud?: boolean;
    /** Someone else's project, shared with this person. */
    team?: number | null;
    /**
     * The person chose to keep this project everywhere though it is over
     * MAX_PROJECT_BYTES: it syncs up to MAX_BIG_PROJECT_BYTES. Not remembered by
     * the engine: the daemon passes it on every call for that project.
     */
    allowBig?: boolean;
  },
  ctx: SyncCtx,
): Promise<SyncResult>;

/** The files with a key in everything a push of this folder's HEAD to a new place would carry. */
export declare function keysBeforePublish(input: { dir: string }, ctx: SyncCtx): Promise<string[]>;
export declare function heldFromPublishMessage(files: string[]): string;

/** A new folder with its own git and a first version, ready for a host. */
export declare function startRepository(
  input: { dir: string; name: string },
  ctx: SyncCtx,
): Promise<void>;

export declare function resolveConflict(
  input: { dir: string; name: string; keep: "mine" | "theirs" | "dismiss"; allowBig?: boolean },
  ctx: SyncCtx,
): Promise<SyncResult>;

export declare function versionAuthor(ctx: SyncCtx): string;

export interface ProjectVersion {
  id: string;
  at: string;
  person: string | null;
  computer: string | null;
  /** This person saved it. */
  mine: boolean;
  note: string | null;
  files: Array<{ path: string; change: "added" | "changed" | "removed" }>;
  moreFiles: number;
}

export declare function projectHistory(
  input: { dir: string; skip?: number; limit?: number },
  ctx: SyncCtx,
): Promise<{ mode: "snapshot" | "git"; versions: ProjectVersion[]; more: boolean }>;

export declare function restoreVersion(
  input: {
    dir: string;
    name: string;
    version: string;
    files?: string[] | null;
    allowBig?: boolean;
  },
  ctx: SyncCtx,
): Promise<SyncResult>;

export declare function projectFiles(
  input: { dir: string },
  ctx: SyncCtx,
): Promise<{
  mode: "snapshot" | "git";
  synced: number;
  localOnly: Array<{ path: string; yours: boolean }>;
  keyFiles: string[];
  more: number;
}>;

export declare function setLocalOnly(
  input: { dir: string; path: string; localOnly: boolean },
  ctx: SyncCtx,
): Promise<void>;

export declare function getProject(
  input: { name: string; dir?: string | null; team?: number | null; allowBig?: boolean },
  ctx: SyncCtx,
): Promise<SyncResult>;

export declare function peekSharedProject(
  input: { name: string; team: number },
  ctx: SyncCtx,
): Promise<{
  name: string;
  updatedAt: string | null;
  updatedBy: { boxId: number | null; hostname: string } | null;
  mode: "snapshot" | "git";
} | null>;

export declare function claimSharedArrival(
  input: { name: string; team: number; membership: string },
  ctx: SyncCtx,
): Promise<boolean>;

export declare function listCloudProjects(ctx: SyncCtx): Promise<
  Array<{
    name: string;
    branches: number;
    head: string | null;
    updatedAt: string | null;
    updatedBy: { boxId: number | null; hostname: string } | null;
    mode: "snapshot" | "git";
  }>
>;
