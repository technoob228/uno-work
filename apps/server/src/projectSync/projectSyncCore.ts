/**
 * "On all my computers" on this computer: which projects sync, when, what
 * their row says, and their keys. The sync itself is the engine in the App
 * SDK (`~/.uno/sdk/js/uno-sync.mjs`, the same one `uno project sync` runs);
 * keys go to the Uno vault (`vaultProjectSecrets.ts`) and land in the
 * project's `.env` (0600) on every computer — never in the synced files.
 *
 * New folders in ~/projects sync by themselves; older ones get one question.
 * Once the console keeps projects in the cloud (`cloudLink.ts`), every project
 * syncs by itself except the home and system folders and one inside another
 * (`syncByDefault.ts`); one the engine finds too big, but able to go with the
 * person's yes (`tooBig.canAllow`), gets the question; new versions
 * made elsewhere come in seconds, and projects made in the cloud come here.
 * A project can also live in a private GitHub or GitLab repository (`host`):
 * it is a git project, and each sync pushes and pulls what's committed there.
 *
 * A project someone shared with this person (`team`) lives in the owner's Uno
 * cloud and syncs through the team routes. Its keys only come in: the ones the
 * owner ticked land in `.env`; a key added here stays here. Once accepted it
 * comes by itself to the first computer the person opens Work on (`arrive`); the
 * others keep it under "Projects on your other computers".
 *
 * Plain promises with every dependency injected (tests use fakes); the
 * Effect service around it is `ProjectSyncService.ts`.
 *
 * @module projectSync/projectSyncCore
 */
import { chmod, mkdir, readFile, readdir, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  isAssistantProjectId,
  type ProjectKeysLook,
  type ProjectSecretsList,
  type ProjectSyncArrival,
  type ProjectSyncConflict,
  type ProjectSyncElsewhere,
  type ProjectSyncEntry,
  type ProjectSyncFiles,
  type ProjectSyncHistory,
  type ProjectSyncHost,
  type ProjectSyncMode,
  type ProjectSyncProjectRef,
  type ProjectSyncSnapshot,
  type ProjectSyncState,
  type ProjectSyncTeam,
} from "@t3tools/contracts";

import { NO_PROJECT_FOLDER } from "@t3tools/shared/noProject";

import { projectFolderOfCopy } from "../parallelChats/parallelGit.ts";
import { secretNameProblem, upsertEnvContent } from "../secretsEnv.ts";
import { otherKeyFiles } from "./projectKeyFiles.ts";
import {
  choiceOf,
  chosen,
  emptyRecord,
  mayLeave,
  parseKeyRecords,
  privateValues,
  sendableKeys,
  withoutName,
  type KeyRecord,
} from "./projectKeyChoice.ts";
import type { CloudProjectsApi } from "./cloudApi.ts";
import { createCloudLink, type CloudLink } from "./cloudLink.ts";
import {
  CLOUD_SAVE_TIMING,
  MAX_WAIT_FOR_TURNS_MS,
  OWN_WRITES_QUIET_MS,
  POLL_EVERY_MS,
  createSyncScheduler,
  envNames,
  envValue,
  mergeEnvContent,
  withoutEnvNames,
  type SchedulerTimers,
  type SyncTrigger,
} from "./projectSyncRules.ts";
import { notByDefault } from "./syncByDefault.ts";
import type { ProjectTeams, ProjectVault, SharedProject } from "./vaultProjectSecrets.ts";

// ── The engine, as this module uses it (uno-sync.d.mts) ─────────────────

export type EngineState =
  | "synced"
  | "conflict"
  | "too-big"
  | "blocked"
  | "busy"
  | "error"
  | "empty";

export interface EngineResult {
  readonly ok: boolean;
  readonly name: string;
  readonly dir: string;
  readonly mode: ProjectSyncMode;
  readonly state: EngineState;
  readonly pushed: boolean;
  readonly pulled: boolean;
  readonly conflict: {
    readonly files: ReadonlyArray<string>;
    readonly kept: Readonly<Record<string, "mine" | "theirs">>;
    readonly theirsFrom: string | null;
    readonly theirsPerson?: string | null;
    readonly at: string;
  } | null;
  readonly held?: ReadonlyArray<string>;
  readonly message: string;
  readonly host?: { readonly state: EngineState; readonly message: string };
  /** The cloud's version this copy is on after the sync (engines that know it). */
  readonly cloud?: { readonly seq: number; readonly version: string | null } | null;
  /**
   * `state: "too-big"` because of the whole project (not one file): its size,
   * the limit, and whether the person's yes (`allowBig`) would let it go.
   */
  readonly tooBig?: TooBig | null;
}

export interface TooBig {
  readonly bytes: number;
  readonly limit: number;
  readonly canAllow: boolean;
}

export interface EngineCtx {
  readonly home: string;
  readonly env: NodeJS.ProcessEnv;
  readonly hostname?: string;
  readonly person?: string | null;
  /** Repositories: "hidden" (history untouched, cloud mode) or "legacy" (Uno's merges). */
  readonly track?: "hidden" | "legacy";
}

export interface SyncEngine {
  readonly syncProject: (
    input: {
      dir: string;
      name?: string | null;
      adopt?: boolean;
      hostRemote?: string | null;
      skipCloud?: boolean;
      team?: number | null;
      /** The person said "keep it everywhere" though it is big: asked on every call. */
      allowBig?: boolean;
    },
    ctx: EngineCtx,
  ) => Promise<EngineResult>;
  readonly startRepository: (input: { dir: string; name: string }, ctx: EngineCtx) => Promise<void>;
  readonly keysBeforePublish: (
    input: { dir: string },
    ctx: EngineCtx,
  ) => Promise<ReadonlyArray<string>>;
  readonly heldFromPublishMessage: (files: ReadonlyArray<string>) => string;
  readonly getProject: (
    input: { name: string; dir?: string | null; team?: number | null; allowBig?: boolean },
    ctx: EngineCtx,
  ) => Promise<EngineResult>;
  readonly resolveConflict: (
    input: {
      dir: string;
      name: string;
      keep: "mine" | "theirs" | "dismiss";
      allowBig?: boolean;
    },
    ctx: EngineCtx,
  ) => Promise<EngineResult>;
  readonly projectHistory: (
    input: { dir: string; skip?: number; limit?: number },
    ctx: EngineCtx,
  ) => Promise<ProjectSyncHistory>;
  readonly restoreVersion: (
    input: {
      dir: string;
      name: string;
      version: string;
      files?: ReadonlyArray<string> | null;
      allowBig?: boolean;
    },
    ctx: EngineCtx,
  ) => Promise<EngineResult>;
  readonly projectFiles: (input: { dir: string }, ctx: EngineCtx) => Promise<ProjectSyncFiles>;
  readonly setLocalOnly: (
    input: { dir: string; path: string; localOnly: boolean },
    ctx: EngineCtx,
  ) => Promise<void>;
  readonly listCloudProjects: (ctx: EngineCtx) => Promise<
    ReadonlyArray<{
      readonly name: string;
      readonly updatedAt: string | null;
      readonly updatedBy: { readonly hostname: string } | null;
      readonly mode: ProjectSyncMode;
    }>
  >;
  readonly peekSharedProject: (
    input: { name: string; team: number },
    ctx: EngineCtx,
  ) => Promise<{
    readonly name: string;
    readonly updatedAt: string | null;
    readonly mode: ProjectSyncMode;
  } | null>;
  readonly claimSharedArrival: (
    input: { name: string; team: number; membership: string },
    ctx: EngineCtx,
  ) => Promise<boolean>;
  readonly defaultName: (dir: string) => string;
  /** Runs a sync that also holds back files with one of these values inside. */
  readonly withPrivateValues: <A>(
    values: ReadonlyArray<string>,
    run: () => Promise<A>,
  ) => Promise<A>;
}

export interface ProjectRef {
  readonly id: string;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly createdAt?: string;
}

export interface ProjectSyncDeps {
  readonly home: string;
  readonly stateDir: string;
  readonly hostname: string;
  readonly env: NodeJS.ProcessEnv;
  readonly engine: () => Promise<SyncEngine>;
  /** A key to the person's Uno cloud is on this computer. */
  readonly available: () => Promise<boolean>;
  /** The name on the versions this computer saves, when known. */
  readonly person?: () => Promise<string | null>;
  /** A chat is working in the project's folder right now. */
  readonly turnRunning?: (projectId: string) => Promise<boolean>;
  readonly vault: ProjectVault;
  /** Projects other people shared with this person; none when teams aren't on. */
  readonly teams?: ProjectTeams;
  readonly projects: () => Promise<ReadonlyArray<ProjectRef>>;
  readonly createProject: (input: { title: string; workspaceRoot: string }) => Promise<string>;
  readonly timers: SchedulerTimers;
  readonly watch?: (dir: string, onChange: (relative: string | null) => void) => () => void;
  readonly log: (level: "info" | "warn", message: string, data?: Record<string, unknown>) => void;
  /** The console's project routes (projects in the cloud); absent — the old ways only. */
  readonly cloud?: {
    readonly api: CloudProjectsApi;
    /** This computer's stable id in Work and its name. */
    readonly computer: () => Promise<{ readonly id: string; readonly name: string } | null>;
    /** An Uno cloud computer: cloud projects come only when opened there. */
    readonly cloudComputer: () => Promise<boolean>;
    readonly random?: () => number;
  };
}

export class ProjectSyncFailure extends Error {}

interface GotHere {
  readonly projectId: string;
  readonly entry: ProjectSyncEntry;
}

/** What this computer remembers per project (`<stateDir>/project-sync.json`). */
interface Stored {
  name: string | null;
  dir: string;
  enabled: boolean;
  mode: ProjectSyncMode | null;
  state: ProjectSyncState;
  message: string;
  lastSyncedAt: string | null;
  conflict: ProjectSyncConflict | null;
  /** Vault version of each key last written into `.env` here. */
  keyVersions: Record<string, number>;
  /** Turned on where nobody is asked about keys: all of `.env` goes with the first sync. */
  allKeys?: true;
  /** Keys of `.env` nobody has decided about yet (see `projectKeyChoice.ts`). */
  keysWaiting?: number;
  /** Files with something that looks like a key inside, waiting here (names only). */
  held?: ReadonlyArray<string>;
  /** Turned on by itself (a new folder in ~/projects), not by the person. */
  auto?: boolean;
  /** The project's GitHub or GitLab repository: pushed to and pulled from on each sync. */
  host?: ProjectSyncHost;
  /** Someone else's project, shared with this person. */
  team?: ProjectSyncTeam;
  /** Edits here not in the cloud yet, since (ISO). */
  dirtySince?: string | null;
  /** The cloud's version this copy has: journal number and commit. */
  cloudSeq?: number;
  cloudVersion?: string | null;
  /** The person said "keep it everywhere" to a project over the usual size. */
  allowBig?: boolean;
  /** The last sync found it too big (the engine's words), while it is. */
  tooBig?: TooBig | null;
}

/** What this computer remembers across projects. */
interface Notes {
  /** When this computer started syncing by default: older projects are asked about once. */
  since: string | null;
  /** The one line about the first project was shown. */
  introSeen: boolean;
  /** The one question to older projects was answered. */
  askedOld: boolean;
  /** Projects in the cloud when this computer first looked (they don't come by themselves). */
  cloudSeen: string[] | null;
  /** The last window of Uno Work lets the person choose keys (`ProjectSyncStatusInput`). */
  asksKeys: boolean;
}

const STORE_FILE = "project-sync.json";
const UNAVAILABLE =
  "Sign in to your Uno account on this computer (Settings → Uno account) to keep projects on all your computers.";
const ELSEWHERE_TTL_MS = 2 * 60_000;
/** Turn starts and opens don't need a fresh look more often than this. */
const FRESH_ENOUGH_MS = 60_000;
/** How long Keep only here / Sync it wait for a running sync to let go of the folder. */
const LOCAL_ONLY_WAIT_MS = 20_000;
const LOCAL_ONLY_POLL_MS = 200;
const HISTORY_PAGE = 100;
/** How long the first look at the cloud may hold the first answers. */
const FIRST_LOOK_WAIT_MS = 4_000;

const expandHome = (home: string, dir: string) =>
  dir === "~" ? home : dir.startsWith("~/") ? path.join(home, dir.slice(2)) : dir;

/** The name to sign versions with: the account's, never the generated `uno_1234`. */
export function personName(account: {
  readonly username?: string | null;
  readonly email?: string | null;
}): string | null {
  const username = account.username?.trim() ?? "";
  if (username && !/^uno_\d+$/.test(username)) return username;
  return account.email?.split("@")[0]?.trim() || null;
}

/** Remove every active assignment of `name` from a dotenv file. */
export const removeEnvName = (content: string, name: string): string =>
  withoutEnvNames(content, new Set([name]));

let tmpCounter = 0;

async function writePrivate(file: string, contents: string) {
  await mkdir(path.dirname(file), { recursive: true });
  // Unique per call: two saves in the same millisecond (bringing several
  // projects at once) shared one temp name, and the second rename failed.
  const tmp = `${file}.${process.pid}.${Date.now()}.${++tmpCounter}.tmp`;
  await writeFile(tmp, contents, { mode: 0o600 });
  await chmod(tmp, 0o600);
  await rename(tmp, file);
}

/**
 * Direct children of `~` that are OS bulk/system folders rather than projects
 * (used by Uno Work 2.0 onboarding scanner to flag auto-sync-eligible folders).
 */
export const UNSAFE_HOME_CHILDREN: ReadonlySet<string> = new Set([
  "downloads",
  "library",
  "applications",
  "movies",
  "music",
  "pictures",
  "public",
  "projects",
  NO_PROJECT_FOLDER.toLowerCase(),
]);

export const SYSTEM_DIR_PREFIXES: ReadonlyArray<string> = [
  "/etc",
  "/usr",
  "/bin",
  "/sbin",
  "/system",
  "/library",
  "/applications",
  "/proc",
  "/sys",
  "/dev",
];

/**
 * Whether a folder is eligible for Uno Work 2.0 auto-sync — excluding root,
 * `$HOME` itself, hidden config dirs under `$HOME`, OS bulk folders
 * (`~/Downloads`, `~/Library`, …), and system paths outside `$HOME`.
 * Exported additively for onboarding scanner; release `undecided()` behavior
 * stays governed by `cloudLink` + `syncByDefault.ts` / `inProjectsFolder`.
 */
export function isAutoSyncableFolderPath(dirPath: string, homePath: string): boolean {
  const dir = dirPath ? path.resolve(dirPath) : "";
  const home = path.resolve(homePath);
  if (!dir || dir === home || path.dirname(dir) === dir) return false;
  const rel = path.relative(home, dir);
  const insideHome = rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
  if (insideHome) {
    const topSegment = rel.split(path.sep)[0] ?? "";
    if (!topSegment || topSegment.startsWith(".")) return false;
    if (rel === topSegment && UNSAFE_HOME_CHILDREN.has(topSegment.toLowerCase())) return false;
    return true;
  }
  const lower = dir.toLowerCase();
  return !SYSTEM_DIR_PREFIXES.some((prefix) => lower === prefix || lower.startsWith(`${prefix}/`));
}

export function createProjectSyncCore(deps: ProjectSyncDeps) {
  const storeFile = path.join(deps.stateDir, STORE_FILE);
  let store: Record<string, Stored> = {};
  /** What the person said about each project's keys, by project id. */
  let keyRecords: Record<string, KeyRecord> = {};
  /** Each project's keys are read, sent and written by one at a time. */
  const keyWork = new Map<string, Promise<unknown>>();
  const notes: Notes = {
    since: null,
    introSeen: false,
    askedOld: false,
    cloudSeen: null,
    asksKeys: false,
  };
  let loading: Promise<void> | null = null;
  const watchers = new Map<string, () => void>();
  const quietUntil = new Map<string, number>();
  const pendingResolve = new Map<string, "mine" | "theirs" | "dismiss">();
  const pendingRestore = new Map<
    string,
    { version: string; files: ReadonlyArray<string> | null }
  >();
  const lastRun = new Map<string, EngineResult>();
  /** Folders "Get it here" is filling: not new projects to adopt. */
  const arriving = new Set<string>();
  /** Projects on their way here: asked twice (two windows, a click meanwhile), they come once. */
  const gettingHere = new Map<string, Promise<GotHere>>();
  /** Since when a project's syncs have been waiting for chats to finish. */
  const waitingSince = new Map<string, number>();
  /** The answer "turn on" to the question about older projects, working through them. */
  let adopting: Promise<void> = Promise.resolve();
  let elsewhere: { at: number; list: ReadonlyArray<ProjectSyncElsewhere> } | null = null;
  let elsewhereLoading: Promise<void> | null = null;
  let pollTimer: unknown = null;
  let stopped = false;
  /** Projects in the cloud (set up below, once everything it calls exists). */
  let link: CloudLink | null = null;
  const engineCtx = async (): Promise<EngineCtx> => {
    // Projects live in the cloud (the console answered): repositories sync on the
    // hidden track, and the console hears which computer saved a version (the
    // helper reads it from git's env). Otherwise: as before.
    const live = link?.live() === true;
    const me = live && deps.cloud ? await deps.cloud.computer().catch(() => null) : null;
    return {
      home: deps.home,
      env: { ...deps.env, HOME: deps.home, ...(me ? { UNO_COMPUTER_ID: me.id } : {}) },
      hostname: deps.hostname,
      person: (await deps.person?.().catch(() => null)) ?? null,
      track: live ? "hidden" : "legacy",
    };
  };

  /** The owner as this project's words name them. */
  const teamOf = (project: SharedProject): ProjectSyncTeam => ({
    id: project.id,
    owner: personName(project.owner) ?? project.owner.username ?? "The owner",
  });

  /** Projects other people shared with this person, as the console says now. */
  const sharedWithMe = async () =>
    ((await deps.teams?.projects()) ?? []).filter((project) => project.role === "editor");

  const sharedProject = async (teamId: number, name: string) =>
    (await sharedWithMe()).find((project) => project.id === teamId && project.name === name) ??
    null;

  /** A shared project is on this computer. */
  const arrived = (teamId: number) =>
    Object.values(store).some((entry) => entry.team?.id === teamId);

  /** "The project owner's…" from the engine, with their name in it. */
  const ownerNamed = (entry: Pick<Stored, "team">, message: string) =>
    entry.team ? message.replace("The project owner's", `${entry.team.owner}'s`) : message;

  /** Why a project didn't get here, in the person's words: no system error goes to them. */
  const notHere = (name: string, team: ProjectSyncTeam | null, error: unknown) => {
    const reason = error instanceof Error ? error.message : String(error);
    return new ProjectSyncFailure(
      /ENOSPC|no space left/i.test(reason)
        ? `There isn't enough free space on this computer for ${name}. Free some up, then choose Get it here.`
        : ownerNamed(team ? { team } : {}, reason),
    );
  };

  // Every caller waits for the same first read: a second caller used to go on
  // at once, add its project to `store`, and the read then replaced `store`.
  const load = () => (loading ??= readStore());
  const readStore = async () => {
    try {
      const raw = JSON.parse(await readFile(storeFile, "utf8")) as Partial<Notes> & {
        projects?: unknown;
        keys?: unknown;
      };
      keyRecords = parseKeyRecords(raw.keys);
      if (raw.projects && typeof raw.projects === "object") {
        store = raw.projects as Record<string, Stored>;
      }
      notes.since = typeof raw.since === "string" ? raw.since : null;
      notes.introSeen = raw.introSeen === true;
      notes.askedOld = raw.askedOld === true;
      notes.asksKeys = raw.asksKeys === true;
      notes.cloudSeen = Array.isArray(raw.cloudSeen)
        ? raw.cloudSeen.filter((name): name is string => typeof name === "string")
        : null;
    } catch {
      store = {};
    }
    if (notes.since === null) {
      notes.since = new Date(deps.timers.now()).toISOString();
      await persist();
    }
  };
  // One save at a time, each writing the state as it is when its turn comes:
  // the file always ends with the latest state.
  let saving: Promise<void> = Promise.resolve();
  const persist = () => {
    saving = saving.then(() =>
      writePrivate(
        storeFile,
        `${JSON.stringify({ version: 1, ...notes, projects: store, keys: keyRecords }, null, 2)}\n`,
      ).catch((error) =>
        deps.log("warn", "project sync: couldn't save its state", { error: String(error) }),
      ),
    );
    return saving;
  };

  const scheduler = createSyncScheduler({
    run: (key, manual) =>
      runSync(key, manual).catch(async (error) => {
        // Never silent: the row says it, the log has it.
        const reason = error instanceof Error ? error.message : String(error);
        deps.log("warn", "project sync failed", { projectId: key, reason });
        const entry = store[key];
        if (entry) {
          entry.state = "error";
          entry.message = `Couldn't sync: ${reason}`;
          await persist();
        }
      }),
    timers: deps.timers,
    saveTiming: () => (link?.live() ? CLOUD_SAVE_TIMING : null),
  });

  const projectOf = async (projectId: string) =>
    (await deps.projects()).find((project) => project.id === projectId) ?? null;

  const folderOf = (project: ProjectRef) =>
    path.resolve(expandHome(deps.home, project.workspaceRoot));

  /**
   * A folder of its own right in ~/projects, or a chat without a project that
   * became one (~/chats): what syncs without being asked.
   */
  const inProjectsFolder = (project: ProjectRef) => {
    const parent = path.dirname(folderOf(project));
    const home = path.resolve(deps.home);
    return parent === path.join(home, "projects") || parent === path.join(home, NO_PROJECT_FOLDER);
  };

  const syncedDirs = () =>
    Object.values(store)
      .filter((entry) => entry.enabled)
      .map((entry) => entry.dir);

  /**
   * Projects of this computer nobody decided about yet. The old rules: ones in
   * ~/projects, by whether they came after `since`. Projects in the cloud: all
   * of them but the folders `syncByDefault.ts` keeps out.
   */
  const undecided = async () => {
    const open = (await deps.projects()).filter(
      (project) =>
        !store[project.id] && !isAssistantProjectId(project.id) && !arriving.has(folderOf(project)),
    );
    if (link?.live()) {
      // Outer folders first: a project inside one that syncs stays out of it.
      const fresh = open
        .filter((project) => notByDefault(folderOf(project), deps.home, syncedDirs()) === null)
        .toSorted((a, b) => folderOf(a).length - folderOf(b).length);
      return { fresh, old: [] as ProjectRef[] };
    }
    const since = Date.parse(notes.since ?? "");
    const inFolder = open.filter(inProjectsFolder);
    const isNew = (project: ProjectRef) => Date.parse(project.createdAt ?? "") >= since;
    return {
      fresh: inFolder.filter(isNew),
      old: inFolder.filter((project) => !isNew(project)),
    };
  };

  /**
   * Projects the engine found too big that the person's yes would let go:
   * the question, once (Only on this computer turns it off; yes is kept).
   */
  const askingBig = () =>
    Object.entries(store).filter(
      ([, entry]) =>
        entry.enabled && !entry.allowBig && entry.state === "too-big" && entry.tooBig?.canAllow,
    );

  const newEntry = (dir: string): Stored => ({
    name: null,
    dir,
    enabled: false,
    mode: null,
    state: "off",
    message: "",
    lastSyncedAt: null,
    conflict: null,
    keyVersions: {},
  });

  /** The first look at the cloud's projects, waited for a little: it decides the rules. */
  const firstLook = () =>
    link
      ? Promise.race([
          link.start(),
          new Promise<void>((resolve) =>
            deps.timers.setTimeout(() => resolve(), FIRST_LOOK_WAIT_MS),
          ),
        ])
      : Promise.resolve();

  /** A new folder in ~/projects starts syncing by itself, after it settles (a clone may be running). */
  const adoptNewProjects = async () => {
    await load();
    await firstLook();
    if (stopped) return;
    const { fresh } = await undecided();
    if (fresh.length === 0 || !(await deps.available())) return;
    for (const project of fresh) {
      const dir = folderOf(project);
      if (!(await stat(dir).catch(() => null))?.isDirectory()) continue;
      // The awaits above leave time for "Only on this computer" to arrive: it stands.
      if (store[project.id]) continue;
      // Inside (or around) one that started syncing a moment ago.
      if (link?.live() && notByDefault(dir, deps.home, syncedDirs()) !== null) continue;
      store[project.id] = { ...newEntry(dir), enabled: true, state: "empty", auto: true };
      if (!notes.asksKeys) store[project.id]!.allKeys = true;
      startWatch(project.id, dir);
      scheduler.schedule(project.id, "app-start");
    }
    await persist();
  };

  const view = (projectId: string): ProjectSyncEntry => {
    const entry = store[projectId];
    if (!entry) {
      return {
        projectId: projectId as ProjectSyncEntry["projectId"],
        enabled: false,
        name: null,
        mode: null,
        state: "off",
        message: "",
        lastSyncedAt: null,
        conflict: null,
      };
    }
    return {
      projectId: projectId as ProjectSyncEntry["projectId"],
      enabled: entry.enabled,
      name: entry.name,
      mode: entry.mode,
      state: !entry.enabled ? "off" : scheduler.isRunning(projectId) ? "syncing" : entry.state,
      message: entry.enabled ? entry.message : "",
      lastSyncedAt: entry.lastSyncedAt,
      conflict: entry.enabled ? entry.conflict : null,
      dirtySince: entry.enabled ? (entry.dirtySince ?? null) : null,
      held: entry.enabled ? (entry.held ?? []) : [],
      host: entry.host ?? null,
      ...(entry.team ? { team: entry.team } : {}),
      keysWaiting: entry.enabled && !entry.team ? (entry.keysWaiting ?? 0) : 0,
    };
  };

  const startWatch = (projectId: string, dir: string) => {
    if (!deps.watch || watchers.has(projectId)) return;
    watchers.set(
      projectId,
      deps.watch(dir, () => {
        if ((quietUntil.get(projectId) ?? 0) > deps.timers.now()) return;
        link?.changed(projectId);
        scheduler.schedule(projectId, "file-save");
      }),
    );
  };
  const stopWatch = (projectId: string) => {
    watchers.get(projectId)?.();
    watchers.delete(projectId);
  };

  // ── One sync ──────────────────────────────────────────────────────────

  async function runSync(projectId: string, manual: boolean): Promise<void> {
    await load();
    const entry = store[projectId];
    if (!entry?.enabled || stopped) return;
    if (!manual && (await deps.turnRunning?.(projectId))) {
      // A chat is mid-way: its turn's end, or the next poll, runs this again.
      const since = waitingSince.get(projectId) ?? deps.timers.now();
      waitingSince.set(projectId, since);
      if (deps.timers.now() - since < MAX_WAIT_FOR_TURNS_MS) return;
    }
    waitingSince.delete(projectId);
    const startedAt = deps.timers.now();
    const project = await projectOf(projectId);
    if (!project) {
      // The project was removed from Uno Work: stop syncing it (the cloud copy stays).
      entry.enabled = false;
      stopWatch(projectId);
      await persist();
      return;
    }
    const dir = path.resolve(expandHome(deps.home, project.workspaceRoot));
    if (dir !== entry.dir) {
      stopWatch(projectId);
      entry.dir = dir;
      startWatch(projectId, dir);
    }
    const engine = await deps.engine();
    const ctx = await engineCtx();
    // Without a way to the Uno cloud a project with a repository still goes there.
    const cloud = await deps.available();
    const allowBig = entry.allowBig ? { allowBig: true } : {};
    const toHost = {
      ...(entry.host ? { hostRemote: entry.host.remote, skipCloud: !cloud } : {}),
      ...(entry.team ? { team: entry.team.id } : {}),
      ...allowBig,
    };
    // Keys the person keeps here stay out of the files that leave, too.
    const hidden = entry.team
      ? []
      : privateValues(
          await readEnv(dir),
          keyRecords[projectId],
          (name) => entry.keyVersions[name] !== undefined,
        );
    const run = (sync: () => Promise<EngineResult>) => engine.withPrivateValues(hidden, sync);
    let result: EngineResult;
    const keep = pendingResolve.get(projectId);
    pendingResolve.delete(projectId);
    const restore = pendingRestore.get(projectId);
    pendingRestore.delete(projectId);
    if (keep && entry.name) {
      const name = entry.name;
      result = await run(() => engine.resolveConflict({ dir, name, keep, ...allowBig }, ctx));
    } else if (restore && entry.name) {
      const name = entry.name;
      result = await run(() => engine.restoreVersion({ dir, name, ...restore, ...allowBig }, ctx));
      // The person's click is answered directly: it says nothing about the project's sync.
      if (!result.ok) {
        lastRun.set(projectId, result);
        return;
      }
    } else if (entry.name) {
      // Ours already: it may (re)join the cloud's history (a moved folder).
      const name = entry.name;
      result = await run(() => engine.syncProject({ dir, name, adopt: true, ...toHost }, ctx));
    } else {
      result = await run(() => firstSync(engine, dir, ctx, toHost));
    }
    lastRun.set(projectId, result);
    quietUntil.set(projectId, deps.timers.now() + OWN_WRITES_QUIET_MS);
    if (result.name) entry.name = result.name;
    entry.mode = result.mode;
    if (result.state === "busy") {
      // The folder changed mid-sync: once more in a moment.
      deps.timers.setTimeout(() => scheduler.schedule(projectId, "poll"), 10_000);
    } else {
      entry.state = result.state;
      entry.message = ownerNamed(entry, result.message);
      entry.tooBig = result.state === "too-big" ? (result.tooBig ?? null) : null;
    }
    entry.conflict = result.conflict
      ? {
          files: [...result.conflict.files],
          kept: { ...result.conflict.kept },
          from: result.conflict.theirsFrom,
          person: result.conflict.theirsPerson ?? null,
          at: result.conflict.at,
        }
      : null;
    if (result.state !== "busy") entry.held = [...(result.held ?? [])];
    if (result.ok) entry.lastSyncedAt = new Date(deps.timers.now()).toISOString();
    link?.ran(projectId, startedAt, result);
    // Turned off while the copy was on its way ("Only on this computer"): its keys stay here.
    if (result.ok && entry.name && cloud && stillOn(entry)) {
      await syncKeys(projectId, entry).catch((error) =>
        deps.log("warn", "project sync: keys didn't sync", {
          project: entry.name,
          reason: error instanceof Error ? error.message : String(error),
        }),
      );
    }
    await persist();
  }

  /** A project's first sync: its folder's name, or name-2… when that name is another project. */
  async function firstSync(
    engine: SyncEngine,
    dir: string,
    ctx: EngineCtx,
    toHost: {
      readonly hostRemote?: string;
      readonly skipCloud?: boolean;
      readonly team?: number;
      readonly allowBig?: boolean;
    },
  ) {
    let result = await engine.syncProject({ dir, name: null, ...toHost }, ctx);
    const base = result.name || engine.defaultName(dir);
    for (
      let n = 2;
      n <= 6 && result.state === "blocked" && /different project/.test(result.message);
      n += 1
    ) {
      result = await engine.syncProject({ dir, name: `${base}-${n}`.slice(0, 64), ...toHost }, ctx);
    }
    return result;
  }

  /** Where a project's keys come from: the person's vault, or what its owner gave them. */
  const keysOf = (entry: Stored): Pick<ProjectVault, "list" | "reveal"> => {
    if (!entry.team) return deps.vault;
    if (!deps.teams) throw new ProjectSyncFailure("Shared projects aren't available right now.");
    return deps.teams.keys(entry.team.id);
  };

  /** Asked anew after every wait: "Only on this computer" may come at any moment. */
  const stillOn = (entry: Stored): boolean => entry.enabled;

  const readEnv = (dir: string) => readFile(path.join(dir, ".env"), "utf8").catch(() => "");

  const oneAtATime = <A>(projectId: string, work: () => Promise<A>): Promise<A> => {
    const next = (keyWork.get(projectId) ?? Promise.resolve()).then(work, work);
    keyWork.set(
      projectId,
      next.catch(() => undefined),
    );
    return next;
  };

  /**
   * The only way a key gets out of this computer. Asked right before each
   * send: the person may have said "keep it here", or turned the project off,
   * while the one before was on its way. False: it stayed.
   */
  async function sendKey(projectId: string, entry: Stored, name: string, value: string) {
    if (!entry.name || entry.team || !stillOn(entry)) return false;
    if (!mayLeave(keyRecords[projectId], name)) return false;
    const saved = await deps.vault.set(entry.name, name, value);
    entry.keyVersions[name] = saved.version;
    const due = keyRecords[projectId]?.due;
    if (due) delete due[name];
    return true;
  }

  /**
   * A copy of `.env` without the keys the person keeps here and the new ones
   * they haven't seen. Never asked about this project's keys: the whole copy,
   * as they asked for it.
   */
  const onlyLetGo = (projectId: string, text: string): string => {
    const record = keyRecords[projectId];
    if (!record?.asked) return text;
    const travelled = store[projectId]?.keyVersions ?? {};
    const stay = envNames(text).filter(
      (name) =>
        record.keep.includes(name) ||
        (notes.asksKeys && !(mayLeave(record, name) || travelled[name] !== undefined)),
    );
    return withoutEnvNames(text, new Set(stay));
  };

  /** The person gave this key by hand (typed it in): it may go, unless they keep it here. */
  const letGo = (projectId: string, name: string) => {
    const record = keyRecords[projectId] ?? emptyRecord();
    keyRecords[projectId] = record;
    if (record.keep.includes(name)) return false;
    if (!record.send.includes(name)) record.send.push(name);
    return true;
  };

  /** Keys they let go that the vault doesn't have yet. True: something went. */
  async function sendDue(
    projectId: string,
    entry: Stored,
    local: string,
    there: ReadonlySet<string>,
  ) {
    let went = false;
    for (const [name, how] of Object.entries(keyRecords[projectId]?.due ?? {})) {
      const value = envValue(local, name);
      if (!value || secretNameProblem(name) !== null || (how === "fill" && there.has(name))) {
        delete keyRecords[projectId]?.due[name];
        continue;
      }
      if (await sendKey(projectId, entry, name, value)) went = true;
    }
    return went;
  }

  const countWaiting = (projectId: string, entry: Stored, local: string, vault: Set<string>) => {
    entry.keysWaiting = entry.team
      ? 0
      : sendableKeys(local).filter(
          (name) =>
            choiceOf(name, {
              record: keyRecords[projectId],
              vault,
              travelled: entry.keyVersions[name] !== undefined,
            }) === "new",
        ).length;
  };

  /**
   * Keys of the project between this computer and the vault. Out: those the
   * person let go. In: new or changed keys of the vault are written into `.env`
   * (merging: keys only this computer has stay, and so do the ones they keep
   * here). Nothing goes out to someone else's project, whose keys are its
   * owner's to add. `all`: read every key of the vault again.
   */
  const syncKeys = (projectId: string, entry: Stored, all = false) =>
    oneAtATime(projectId, async () => {
      const name = entry.name;
      if (!name) return;
      const envFile = path.join(entry.dir, ".env");
      const local = await readEnv(entry.dir);
      const vault = keysOf(entry);
      let remote = await vault.list(name);
      if (entry.allKeys) {
        delete entry.allKeys;
        // The vault's own value wins, and a key they once kept here still stays.
        for (const key of entry.team ? [] : sendableKeys(local)) {
          if (letGo(projectId, key)) keyRecords[projectId]!.due[key] ??= "fill";
        }
      }
      if (
        !entry.team &&
        (await sendDue(projectId, entry, local, new Set(remote.map((secret) => secret.name))))
      ) {
        remote = await vault.list(name);
      }
      countWaiting(projectId, entry, local, new Set(remote.map((secret) => secret.name)));
      if (!stillOn(entry)) return;
      const present = new Set(envNames(local));
      const record = keyRecords[projectId];
      const changed = remote
        .filter((secret) => !record?.keep.includes(secret.name) && !record?.due[secret.name])
        .filter(
          (secret) =>
            all || entry.keyVersions[secret.name] !== secret.version || !present.has(secret.name),
        )
        .map((secret) => secret.name);
      if (changed.length === 0) return;
      const values = await vault.reveal(name, changed);
      const merged = mergeEnvContent(local, values);
      if (merged.content !== local) {
        await writePrivate(envFile, merged.content);
        await keepEnvOutOfGit(entry.dir);
      }
      for (const secret of remote) {
        if (changed.includes(secret.name) && secret.name in values) {
          entry.keyVersions[secret.name] = secret.version;
        }
      }
    });

  /** A folder with its own git: make sure `.env` can't be committed by accident. */
  async function keepEnvOutOfGit(dir: string) {
    const gitDir = path.join(dir, ".git");
    const info = await stat(gitDir).catch(() => null);
    if (!info?.isDirectory()) return;
    const exclude = path.join(gitDir, "info", "exclude");
    const current = await readFile(exclude, "utf8").catch(() => "");
    if (current.split("\n").some((line) => line.trim() === ".env" || line.trim() === ".env*"))
      return;
    await mkdir(path.dirname(exclude), { recursive: true });
    await writeFile(
      exclude,
      `${current}${current.endsWith("\n") || current === "" ? "" : "\n"}# Uno: keys travel through the Uno vault\n.env\n.env.*\n`,
    );
  }

  const secretsList = async (projectId: string): Promise<ProjectSecretsList> => {
    await load();
    const project = await projectOf(projectId);
    if (!project) throw new ProjectSyncFailure("This project isn't on this computer.");
    const entry = store[projectId];
    const local = await readEnv(folderOf(project));
    const fileNames = new Set(envNames(local));
    const synced = !!entry?.enabled && !!entry.name;
    let vaultNames: Set<string> | null = null;
    let vaultError: string | null = null;
    if (synced) {
      try {
        vaultNames = new Set((await keysOf(entry).list(entry.name!)).map((secret) => secret.name));
        countWaiting(projectId, entry, local, vaultNames);
      } catch (error) {
        vaultError = error instanceof Error ? error.message : String(error);
      }
    }
    const sendable = new Set(sendableKeys(local));
    const names = [...new Set([...fileNames, ...(vaultNames ?? [])])].toSorted();
    return {
      projectId: projectId as ProjectSecretsList["projectId"],
      synced,
      secrets: names.map((name) => ({
        name,
        inVault: vaultNames?.has(name) ?? false,
        inFile: fileNames.has(name),
        // Someone else's project: its owner chooses. An empty or reserved name never travels.
        ...(entry?.team || !sendable.has(name)
          ? {}
          : {
              choice: choiceOf(name, {
                record: keyRecords[projectId],
                vault: vaultNames,
                travelled: entry?.keyVersions[name] !== undefined,
              }),
            }),
      })),
      vaultError,
    };
  };

  /** The project a folder belongs to, a chat's own copy of it included. */
  const projectForFolder = async (cwd: string) => {
    await load();
    const asked = path.resolve(expandHome(deps.home, cwd));
    const folder = (await projectFolderOfCopy(asked)) ?? asked;
    for (const project of await deps.projects()) {
      const dir = folderOf(project);
      if (folder === dir || folder.startsWith(`${dir}${path.sep}`)) return project.id;
    }
    return null;
  };

  const ensureAvailable = async () => {
    if (!(await deps.available())) throw new ProjectSyncFailure(UNAVAILABLE);
  };

  /**
   * Also for a project that doesn't exist yet: "Only on this computer" is said
   * before it is created, so nothing ever finds it undecided and starts syncing it.
   */
  const disable = async (projectId: string): Promise<ProjectSyncEntry> => {
    await load();
    const project = await projectOf(projectId);
    const entry: Stored = store[projectId] ?? newEntry(project ? folderOf(project) : "");
    store[projectId] = entry;
    entry.enabled = false;
    entry.state = "off";
    delete entry.allKeys;
    scheduler.cancel(projectId);
    stopWatch(projectId);
    await persist();
    return view(projectId);
  };

  const enable = async (projectId: string): Promise<ProjectSyncEntry> => {
    await load();
    const project = await projectOf(projectId);
    if (!project) throw new ProjectSyncFailure("This project isn't on this computer.");
    const dir = folderOf(project);
    const entry: Stored = store[projectId] ?? newEntry(dir);
    store[projectId] = entry;
    await ensureAvailable();
    if (dir === path.resolve(deps.home)) {
      throw new ProjectSyncFailure(
        "The home folder itself can't be on all computers. Put the project in its own folder.",
      );
    }
    const info = await stat(dir).catch(() => null);
    if (!info?.isDirectory())
      throw new ProjectSyncFailure(`${dir} isn't a folder on this computer.`);
    entry.enabled = true;
    entry.dir = dir;
    entry.state = "syncing";
    // What they let go before goes along again; the vault's own value wins.
    const record = keyRecords[projectId];
    for (const name of record?.send ?? []) record!.due[name] ??= "fill";
    if (!notes.asksKeys) entry.allKeys = true;
    await persist();
    startWatch(projectId, dir);
    await scheduler.runNow(projectId);
    elsewhere = null;
    return view(projectId);
  };

  const refreshElsewhere = () => {
    if (elsewhereLoading) return elsewhereLoading;
    elsewhereLoading = (async () => {
      try {
        const engine = await deps.engine();
        const ctx = await engineCtx();
        const list = await engine.listCloudProjects(ctx);
        elsewhere = {
          at: deps.timers.now(),
          list: [
            ...list.map((project) => ({
              name: project.name,
              updatedAt: project.updatedAt,
              from: project.updatedBy?.hostname ?? null,
              mode: project.mode,
            })),
            ...(await sharedElsewhere(engine, ctx)),
          ],
        };
      } catch (error) {
        deps.log("warn", "project sync: couldn't list the cloud's projects", {
          reason: error instanceof Error ? error.message : String(error),
        });
      } finally {
        elsewhereLoading = null;
      }
    })();
    return elsewhereLoading;
  };

  /** Projects shared with this person that aren't on this computer yet. */
  const sharedElsewhere = async (
    engine: SyncEngine,
    ctx: EngineCtx,
  ): Promise<ReadonlyArray<ProjectSyncElsewhere>> => {
    // A look that fails says nothing new: the rows stay as they were.
    const shownBefore = (elsewhere?.list ?? []).filter((project) => project.team);
    const shared = await sharedWithMe().catch((error) => {
      deps.log("warn", "project sync: couldn't list the shared projects", {
        reason: error instanceof Error ? error.message : String(error),
      });
      return null;
    });
    if (shared === null) return shownBefore;
    const rows = await Promise.all(
      shared
        .filter((project) => !arrived(project.id))
        .map(async (project) => {
          const team = teamOf(project);
          const peek = await engine
            .peekSharedProject({ name: project.name, team: project.id }, ctx)
            .catch(() => undefined);
          if (peek === undefined) {
            return shownBefore.filter((shown) => shown.team?.id === project.id);
          }
          return [
            peek
              ? {
                  name: project.name,
                  updatedAt: peek.updatedAt,
                  from: team.owner,
                  mode: peek.mode,
                  team,
                }
              : {
                  name: project.name,
                  updatedAt: null,
                  from: team.owner,
                  mode: "git" as const,
                  team,
                  waiting: true,
                },
          ];
        }),
    );
    return rows.flat();
  };

  /** This computer is the first of the person's to take a shared project. */
  const claimArrival = async (project: SharedProject) => {
    if (!project.joinedAt) return false;
    const engine = await deps.engine();
    return engine.claimSharedArrival(
      { name: project.name, team: project.id, membership: project.joinedAt },
      await engineCtx(),
    );
  };

  /** A project this person accepted has something in it to bring. */
  const hasVersion = async (project: SharedProject) => {
    const engine = await deps.engine();
    const peek = await engine.peekSharedProject(
      { name: project.name, team: project.id },
      await engineCtx(),
    );
    return peek !== null;
  };

  /** Not an empty project: it can still come to whichever computer is open when it fills. */
  const noteArrival = async (project: SharedProject) =>
    (await hasVersion(project)) && claimArrival(project);

  /** A row that has to show now: the next look at the cloud could be two minutes away. */
  const showRow = (teamId: number) => {
    if (!elsewhere?.list.some((project) => project.team?.id === teamId)) elsewhere = null;
  };

  const schedulePolls = () => {
    if (stopped) return;
    pollTimer = deps.timers.setTimeout(() => {
      for (const [projectId, entry] of Object.entries(store)) {
        if (entry.enabled) scheduler.schedule(projectId, "poll");
      }
      void adoptNewProjects().catch((error) =>
        deps.log("warn", "project sync: couldn't look for new projects", { error: String(error) }),
      );
      link?.poll();
      schedulePolls();
    }, POLL_EVERY_MS);
  };

  const fresh = (projectId: string) => {
    const at = scheduler.lastFinishedAt(projectId);
    return at !== null && deps.timers.now() - at < FRESH_ENOUGH_MS;
  };

  async function getHereNow(name: string, team: ProjectSyncTeam | null): Promise<GotHere> {
    const linked = Object.entries(store).find(
      ([, entry]) => entry.name === name && (entry.team?.id ?? null) === (team?.id ?? null),
    );
    if (linked) {
      const [projectId, entry] = linked;
      if (!entry.enabled) {
        entry.enabled = true;
        await persist();
        startWatch(projectId, entry.dir);
      }
      await scheduler.runNow(projectId);
      return { projectId, entry: view(projectId) };
    }
    const root = path.join(deps.home, "projects");
    let dir = path.join(root, name);
    for (let n = 2; n < 50; n += 1) {
      const entries = await readdir(dir).catch(() => null);
      if (entries === null || entries.length === 0) break;
      dir = path.join(root, `${name}-${n}`);
    }
    const engine = await deps.engine();
    const result = await engine
      .getProject({ name, dir, ...(team ? { team: team.id } : {}) }, await engineCtx())
      .catch((error) => {
        throw notHere(name, team, error);
      });
    if (!result.ok) throw notHere(name, team, result.message);
    const entry: Stored = {
      name,
      dir,
      enabled: true,
      mode: result.mode,
      state: result.state === "busy" ? "syncing" : result.state,
      message: result.message,
      lastSyncedAt: new Date(deps.timers.now()).toISOString(),
      conflict: null,
      keyVersions: {},
      ...(team ? { team } : {}),
    };
    arriving.add(dir);
    const projectId = await deps
      .createProject({ title: name, workspaceRoot: dir })
      .then((id) => {
        store[id] = entry;
        return id;
      })
      .finally(() => arriving.delete(dir));
    quietUntil.set(projectId, deps.timers.now() + OWN_WRITES_QUIET_MS);
    await syncKeys(projectId, entry).catch((error) =>
      deps.log("warn", "project sync: keys didn't arrive", {
        project: name,
        reason: error instanceof Error ? error.message : String(error),
      }),
    );
    await persist();
    startWatch(projectId, dir);
    elsewhere = null;
    return { projectId, entry: view(projectId) };
  }

  const getHereOnce = (name: string, team: ProjectSyncTeam | null) => {
    const key = `${team?.id ?? ""}/${name}`;
    const running = gettingHere.get(key);
    if (running) return running;
    const work = getHereNow(name, team).finally(() => gettingHere.delete(key));
    gettingHere.set(key, work);
    return work;
  };

  if (deps.cloud) {
    link = createCloudLink({
      api: deps.cloud.api,
      computer: deps.cloud.computer,
      cloudComputer: deps.cloud.cloudComputer,
      timers: deps.timers,
      log: deps.log,
      ...(deps.cloud.random ? { random: deps.cloud.random } : {}),
      entries: () => store,
      notes,
      persist,
      pull: (projectId) => scheduler.schedule(projectId, "cloud"),
      isRunning: (projectId) => scheduler.isRunning(projectId),
      bringHere: async (name) => {
        await load();
        await getHereOnce(name, null);
      },
      liveChanged: (live) => {
        elsewhere = null;
        if (live) {
          void adoptNewProjects().catch((error) =>
            deps.log("warn", "project sync: couldn't look for new projects", {
              error: String(error),
            }),
          );
        }
      },
    });
  }

  return {
    /** Load, sync every enabled project soon, watch their folders, poll the cloud. */
    start: async () => {
      await load();
      for (const [projectId, entry] of Object.entries(store)) {
        if (!entry.enabled) continue;
        startWatch(projectId, entry.dir);
        scheduler.schedule(projectId, "app-start");
      }
      const adopted = adoptNewProjects().catch((error) =>
        deps.log("warn", "project sync: couldn't look for new projects", { error: String(error) }),
      );
      // With the cloud's routes the first look may take a moment: Work doesn't wait for it.
      if (!link) await adopted;
      schedulePolls();
    },

    adoptNewProjects,

    stop: () => {
      stopped = true;
      link?.stop();
      scheduler.stop();
      if (pollTimer !== null) deps.timers.clearTimeout(pollTimer);
      for (const projectId of [...watchers.keys()]) stopWatch(projectId);
    },

    /** `window`: a window of Uno Work asks, and says whether keys can be chosen in it. */
    status: async (window?: { readonly asksKeys: boolean }): Promise<ProjectSyncSnapshot> => {
      await load();
      if (window && window.asksKeys !== notes.asksKeys) {
        notes.asksKeys = window.asksKeys;
        await persist();
      }
      const available = await deps.available();
      if (available) await firstLook();
      const live = link?.live() ?? false;
      if (available && (!elsewhere || deps.timers.now() - elsewhere.at > ELSEWHERE_TTL_MS)) {
        // Wait a little for it: Work opened right after an Accept should know at
        // once, and a cloud computer's list is old by the time someone looks.
        await Promise.race([
          refreshElsewhere(),
          new Promise((resolve) => deps.timers.setTimeout(() => resolve(null), 4_000)),
        ]);
      }
      const here = new Set(
        Object.values(store)
          .filter((entry) => !entry.team)
          .map((entry) => entry.name)
          .filter((name): name is string => !!name),
      );
      const introProject = notes.introSeen
        ? null
        : Object.entries(store).find(([, entry]) => entry.auto && entry.lastSyncedAt)?.[0];
      const titles = (list: ReadonlyArray<ProjectRef>): ReadonlyArray<ProjectSyncProjectRef> =>
        list.map((project) => ({
          projectId: project.id as ProjectSyncProjectRef["projectId"],
          title: project.title,
        }));
      return {
        available,
        unavailableReason: available ? null : UNAVAILABLE,
        projects: Object.keys(store).map(view),
        elsewhere: available
          ? (elsewhere?.list ?? []).filter((project) =>
              project.team ? !arrived(project.team.id) : !here.has(project.name),
            )
          : [],
        intro: introProject
          ? (titles((await deps.projects()).filter((item) => item.id === introProject))[0] ?? null)
          : null,
        askAbout: !available
          ? []
          : live
            ? await (async () => {
                const asked = askingBig();
                const here = new Map((await deps.projects()).map((item) => [item.id, item]));
                return asked.flatMap(([projectId, entry]) => {
                  const project = here.get(projectId);
                  return project
                    ? [
                        {
                          ...titles([project])[0]!,
                          ...(entry.tooBig ? { sizeBytes: entry.tooBig.bytes } : {}),
                        },
                      ]
                    : [];
                });
              })()
            : !notes.askedOld
              ? titles((await undecided()).old)
              : [],
        askKind: live ? "big" : "older",
        cloudLive: live,
      };
    },

    /** The first project's one line was shown: never again on this computer. */
    introSeen: async () => {
      await load();
      notes.introSeen = true;
      await persist();
    },

    /**
     * The one question to older projects. Whatever the answer, it isn't asked
     * again; "yes" turns them on one after another, in the background.
     */
    answerOld: async (turnOn: boolean) => {
      await load();
      if (link?.live()) {
        // Too big without a yes: on all computers (kept, passed on every sync), or only here.
        const asked = askingBig();
        for (const [, entry] of asked) if (turnOn) entry.allowBig = true;
        await persist();
        adopting = (async () => {
          for (const [projectId, entry] of asked) {
            const decided = turnOn ? scheduler.runNow(projectId) : disable(projectId);
            await decided.catch((error) =>
              deps.log("warn", "project sync: a big project's answer didn't apply", {
                project: entry.name,
                reason: error instanceof Error ? error.message : String(error),
              }),
            );
          }
        })();
        return;
      }
      const { old } = await undecided();
      notes.askedOld = true;
      await persist();
      if (!turnOn) return;
      adopting = (async () => {
        for (const project of old) {
          await enable(project.id).catch((error) =>
            deps.log("warn", "project sync: an older project didn't turn on", {
              project: project.title,
              reason: error instanceof Error ? error.message : String(error),
            }),
          );
        }
      })();
    },

    /** Tests: the older projects are all on. */
    adoptionDone: () => adopting,

    entry: async (projectId: string) => {
      await load();
      return view(projectId);
    },

    setEnabled: (projectId: string, enabled: boolean): Promise<ProjectSyncEntry> =>
      enabled ? enable(projectId) : disable(projectId),

    /**
     * A new project's folder, its own git and first version, before it is a
     * project: it syncs as a repository from its first moment (a folder Uno
     * saw without git stays a snapshot).
     */
    startRepository: async (folder: string, name: string) => {
      const dir = path.resolve(expandHome(deps.home, folder));
      if (dir === path.resolve(deps.home)) {
        throw new ProjectSyncFailure("Pick a folder inside your home folder.");
      }
      const engine = await deps.engine();
      await engine.startRepository({ dir, name }, await engineCtx());
    },

    /** Where the project's folder is, for what publishes it. */
    folderOf: async (projectId: string) => {
      const project = await projectOf(projectId);
      if (!project) throw new ProjectSyncFailure("This project isn't on this computer.");
      return folderOf(project);
    },

    /** The project was published: from now on its repository is kept in step too. */
    hostConnected: async (projectId: string, host: ProjectSyncHost) => {
      await load();
      const project = await projectOf(projectId);
      if (!project) throw new ProjectSyncFailure("This project isn't on this computer.");
      const dir = folderOf(project);
      const entry: Stored = store[projectId] ?? newEntry(dir);
      store[projectId] = entry;
      entry.enabled = true;
      entry.dir = dir;
      entry.host = host;
      await persist();
      startWatch(projectId, dir);
      await scheduler.runNow(projectId);
      elsewhere = null;
      return view(projectId);
    },

    syncNow: async (projectId: string) => {
      await load();
      if (!store[projectId]?.enabled)
        throw new ProjectSyncFailure("This project isn't on all your computers.");
      await scheduler.runNow(projectId);
      return view(projectId);
    },

    resolve: async (projectId: string, keep: "mine" | "theirs" | "dismiss") => {
      await load();
      if (!store[projectId]?.enabled)
        throw new ProjectSyncFailure("This project isn't on all your computers.");
      pendingResolve.set(projectId, keep);
      await scheduler.runNow(projectId);
      return view(projectId);
    },

    /**
     * A project from "Projects on your other computers", here: a folder in
     * ~/projects and a project row. `teamId`: someone else's project, shared
     * with this person; checked with the console, not taken on trust.
     */
    getHere: async (name: string, teamId?: number) => {
      await load();
      await ensureAvailable();
      const shared = teamId === undefined ? null : await sharedProject(teamId, name);
      if (teamId !== undefined && !shared) {
        throw new ProjectSyncFailure(`${name} isn't shared with you.`);
      }
      if (shared) {
        // Asked for by hand: the person's other computers shouldn't bring it as well.
        await noteArrival(shared).catch((error) =>
          deps.log("warn", "project sync: couldn't note a shared project's arrival", {
            project: name,
            reason: error instanceof Error ? error.message : String(error),
          }),
        );
      }
      return getHereOnce(name, shared ? teamOf(shared) : null);
    },

    /**
     * A shared project coming to the computer the person just opened (the
     * interface asks, a daemon runs whether anyone is there or not). Only the
     * first computer takes it, so a project someone deleted here doesn't come
     * back. A project with nothing saved takes no turn: it can still come once it
     * has a first version.
     */
    arrive: async (name: string, teamId: number): Promise<ProjectSyncArrival> => {
      await load();
      await ensureAvailable();
      const shared = await sharedProject(teamId, name);
      if (!shared) return { outcome: "gone" };
      const team = teamOf(shared);
      const known = Object.entries(store).find(([, entry]) => entry.team?.id === teamId)?.[0];
      if (known) {
        return (await projectOf(known))
          ? { outcome: "here", entry: view(known) }
          : { outcome: "taken" };
      }
      try {
        if (!(await hasVersion(shared))) {
          showRow(teamId);
          return { outcome: "waiting" };
        }
        if (!(await claimArrival(shared))) {
          showRow(teamId);
          return { outcome: "taken" };
        }
        return { outcome: "here", entry: (await getHereOnce(name, team)).entry };
      } catch (error) {
        showRow(teamId);
        const failure = notHere(name, team, error);
        deps.log("warn", "project sync: a shared project didn't arrive", {
          project: name,
          reason: failure.message,
        });
        throw failure;
      }
    },

    /** The person opened the project here, or a turn starts in it: bring the other computers' changes. */
    touched: (
      projectId: string,
      trigger: Extract<SyncTrigger, "opened" | "turn-start" | "turn-end">,
    ) => {
      const entry = store[projectId];
      if (!entry?.enabled) return;
      if (trigger !== "turn-end" && fresh(projectId)) return;
      scheduler.schedule(projectId, trigger);
    },

    // ── Versions ────────────────────────────────────────────────────────

    history: async (projectId: string, skip?: number): Promise<ProjectSyncHistory> => {
      await load();
      const project = await projectOf(projectId);
      if (!project) throw new ProjectSyncFailure("This project isn't on this computer.");
      const engine = await deps.engine();
      return engine.projectHistory(
        { dir: folderOf(project), limit: HISTORY_PAGE, ...(skip ? { skip } : {}) },
        await engineCtx(),
      );
    },

    /** Bring a version back: the whole project, or `files` of it. Only by the person's click. */
    restore: async (projectId: string, version: string, files?: ReadonlyArray<string>) => {
      await load();
      if (!store[projectId]?.enabled)
        throw new ProjectSyncFailure("This project isn't on all your computers.");
      if (await deps.turnRunning?.(projectId)) {
        throw new ProjectSyncFailure(
          "A chat is working in this project. Try again when it's done.",
        );
      }
      pendingRestore.set(projectId, { version, files: files ?? null });
      await scheduler.runNow(projectId);
      const result = lastRun.get(projectId);
      if (result && !result.ok) throw new ProjectSyncFailure(result.message);
      return view(projectId);
    },

    // ── What travels ────────────────────────────────────────────────────

    files: async (projectId: string): Promise<ProjectSyncFiles> => {
      await load();
      const project = await projectOf(projectId);
      if (!project) throw new ProjectSyncFailure("This project isn't on this computer.");
      const engine = await deps.engine();
      return engine.projectFiles({ dir: folderOf(project) }, await engineCtx());
    },

    setLocalOnly: async (
      projectId: string,
      relative: string,
      localOnly: boolean,
    ): Promise<ProjectSyncFiles> => {
      await load();
      const project = await projectOf(projectId);
      if (!project) throw new ProjectSyncFailure("This project isn't on this computer.");
      if (!store[projectId]?.enabled)
        throw new ProjectSyncFailure("This project isn't on all your computers.");
      const engine = await deps.engine();
      const dir = folderOf(project);
      if (localOnly) {
        // Paths out of the project stay the engine's to refuse.
        const target = path.resolve(dir, relative);
        const inside = target.startsWith(`${path.resolve(dir)}${path.sep}`);
        if (
          inside &&
          !(await stat(target).then(
            () => true,
            () => false,
          ))
        ) {
          throw new ProjectSyncFailure("There's no file or folder with that name in this project.");
        }
      }
      const ctx = await engineCtx();
      // The engine refuses while a sync holds the folder: the choice waits its turn.
      for (let waited = 0; scheduler.isRunning(projectId) && waited < LOCAL_ONLY_WAIT_MS; ) {
        await new Promise<void>((resolve) =>
          deps.timers.setTimeout(() => resolve(), LOCAL_ONLY_POLL_MS),
        );
        waited += LOCAL_ONLY_POLL_MS;
      }
      await engine.setLocalOnly({ dir, path: relative, localOnly }, ctx);
      // The list answers now; the other computers follow in the background
      // (it took seconds on the person's click, with nothing on screen).
      void scheduler.runNow(projectId);
      return engine.projectFiles({ dir }, ctx);
    },

    // ── Keys ────────────────────────────────────────────────────────────

    secretsList,

    /** Key names of projects and folders before anything goes: `.env`'s, and which files never do. */
    keysLook: async (
      targets: ReadonlyArray<{
        readonly projectId?: string | undefined;
        readonly folder?: string | undefined;
      }>,
    ): Promise<ProjectKeysLook> => {
      await load();
      const known = new Map((await deps.projects()).map((project) => [project.id, project]));
      return {
        projects: await Promise.all(
          targets.map(async ({ projectId, folder }) => {
            const project = projectId ? known.get(projectId) : undefined;
            const asked = project
              ? folderOf(project)
              : folder
                ? path.resolve(expandHome(deps.home, folder))
                : null;
            if (asked === null) return { keys: [], stay: [] };
            const id =
              project?.id ?? [...known.values()].find((one) => folderOf(one) === asked)?.id;
            const entry = id ? store[id] : undefined;
            const names = sendableKeys(await readEnv(asked));
            return {
              keys: names.map((name) => ({
                name,
                choice: choiceOf(name, {
                  record: id ? keyRecords[id] : undefined,
                  vault: null,
                  travelled: entry?.keyVersions[name] !== undefined,
                }),
              })),
              stay: await otherKeyFiles(asked),
            };
          }),
        ),
      };
    },

    /**
     * The person's answer about a project's keys. Also for a project that
     * isn't made yet: what they said is there before anything finds the
     * project and starts syncing it.
     */
    keysChoose: async (
      projectId: string,
      answer: { readonly send: ReadonlyArray<string>; readonly keep: ReadonlyArray<string> },
    ): Promise<ProjectSecretsList | null> => {
      await load();
      const entry = store[projectId];
      if (entry?.team) {
        throw new ProjectSyncFailure(`${entry.team.owner} chooses this project's keys.`);
      }
      const synced = !!entry?.enabled && !!entry.lastSyncedAt;
      const before = keyRecords[projectId];
      keyRecords[projectId] = chosen(before, answer, (name) =>
        // A key that travels already keeps the value it travels with; one that was
        // held here goes with the value it has here.
        synced && (before?.keep.includes(name) || entry.keyVersions[name] === undefined)
          ? "replace"
          : "fill",
      );
      // Kept before anything is sent: a crash in between must not lose a "keep it here".
      await persist();
      if (entry?.enabled && entry.name) {
        await syncKeys(projectId, entry).catch((error) =>
          deps.log("warn", "project sync: chosen keys didn't go yet", {
            project: entry.name,
            reason: error instanceof Error ? error.message : String(error),
          }),
        );
        await persist();
      }
      return (await projectOf(projectId)) ? secretsList(projectId) : null;
    },

    /** Take kept keys out of the vault, by the person's own yes. `.env` here isn't touched. */
    keysForget: async (projectId: string, names: ReadonlyArray<string>) => {
      await load();
      const entry = store[projectId];
      if (!entry?.name || entry.team) return;
      const project = entry.name;
      await oneAtATime(projectId, async () => {
        for (const name of names) {
          if (!keyRecords[projectId]?.keep.includes(name)) {
            throw new ProjectSyncFailure(`Keep ${name} on this computer first, then remove it.`);
          }
          await deps.vault.remove(project, name);
          delete entry.keyVersions[name];
        }
      });
      await persist();
    },

    /** The `.env` for a copy the person asked for ("Move project"), without the kept keys. */
    envCopy: async (projectId: string): Promise<{ readonly text: string | null }> => {
      await load();
      const project = await projectOf(projectId);
      if (!project) throw new ProjectSyncFailure("This project isn't on this computer.");
      const text = await readFile(path.join(folderOf(project), ".env"), "utf8").catch(() => null);
      return { text: text === null ? null : onlyLetGo(projectId, text) };
    },

    /** A `.env*` text that goes along with a chat to another computer. */
    withoutKept: async (folder: string, text: string): Promise<string> => {
      const projectId = await projectForFolder(folder);
      return projectId ? onlyLetGo(projectId, text) : text;
    },

    /** The key is in the project's `.env` here after a look at the vault (a request it answers). */
    keyArrived: async (folder: string, name: string): Promise<boolean> => {
      const projectId = await projectForFolder(folder);
      const entry = projectId ? store[projectId] : undefined;
      if (!projectId || !entry?.enabled || !entry.name) return false;
      await syncKeys(projectId, entry);
      await persist();
      return !!envValue(await readEnv(entry.dir), name);
    },

    /** Settings → project keys, and `request_secret`'s answer: the `.env` here and, when synced, the vault. */
    secretSet: async (projectId: string, name: string, value: string) => {
      await load();
      const problemText = secretNameProblem(name);
      if (problemText !== null) throw new ProjectSyncFailure(problemText);
      const project = await projectOf(projectId);
      if (!project) throw new ProjectSyncFailure("This project isn't on this computer.");
      const dir = path.resolve(expandHome(deps.home, project.workspaceRoot));
      const envFile = path.join(dir, ".env");
      const local = await readFile(envFile, "utf8").catch(() => "");
      await writePrivate(envFile, upsertEnvContent(local, name, value));
      await keepEnvOutOfGit(dir);
      const entry = store[projectId];
      if (entry?.enabled && !entry.team && letGo(projectId, name)) {
        // Before the project's first copy there is no name to keep it under yet.
        if (!entry.name) keyRecords[projectId]!.due[name] = "replace";
        await persist();
        await sendKey(projectId, entry, name, value).catch((error) => {
          throw new ProjectSyncFailure(
            `Saved on this computer, but not for your other computers: ${error instanceof Error ? error.message : String(error)}`,
          );
        });
        await persist();
      }
    },

    secretRemove: async (projectId: string, name: string) => {
      await load();
      const project = await projectOf(projectId);
      if (!project) throw new ProjectSyncFailure("This project isn't on this computer.");
      const dir = path.resolve(expandHome(deps.home, project.workspaceRoot));
      const entry = store[projectId];
      if (entry?.team) {
        const given = await keysOf(entry)
          .list(entry.name!)
          .catch(() => []);
        // The next sync would only bring it back.
        if (given.some((key) => key.name === name)) {
          throw new ProjectSyncFailure(
            `${entry.team.owner} gave you this key. Ask them to take it off.`,
          );
        }
      }
      const envFile = path.join(dir, ".env");
      const local = await readFile(envFile, "utf8").catch(() => null);
      if (local !== null && /^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
        await writePrivate(envFile, removeEnvName(local, name));
      }
      if (entry?.enabled && entry.name && !entry.team) {
        await deps.vault.remove(entry.name, name);
        delete entry.keyVersions[name];
      }
      const record = keyRecords[projectId];
      if (record) keyRecords[projectId] = withoutName(record, name);
      await persist();
    },

    /**
     * A secret `request_secret` just wrote into a folder: when that folder is
     * a synced project and the file its `.env`, it travels too, unless the
     * person has chosen this project's keys and not this one. Best-effort.
     */
    secretWritten: async (input: { cwd: string; file: string; name: string; value: string }) => {
      await load();
      if (input.file !== ".env") return;
      // A chat working in its own copy of the project (parallelChats/): the project's key.
      const asked = path.resolve(expandHome(deps.home, input.cwd));
      const cwd = (await projectFolderOfCopy(asked)) ?? asked;
      const found = Object.entries(store).find(
        ([, entry]) => entry.enabled && entry.name && !entry.team && entry.dir === cwd,
      );
      if (!found) return;
      const [projectId, entry] = found;
      const record = keyRecords[projectId];
      if (notes.asksKeys && record?.asked && !record.send.includes(input.name)) {
        // Shown on the project as a new key: it waits for their word.
        if (!record.keep.includes(input.name)) await secretsList(projectId);
        await persist();
        return;
      }
      if (!letGo(projectId, input.name)) return;
      try {
        await sendKey(projectId, entry, input.name, input.value);
        await persist();
      } catch (error) {
        deps.log("warn", "project sync: a requested key didn't reach the vault", {
          project: entry.name,
          key: input.name,
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    },

    projectForFolder,

    /** Re-read the vault into `.env` now (agents' `project_keys load`). */
    loadKeys: async (projectId: string) => {
      await load();
      const entry = store[projectId];
      if (!entry?.enabled || !entry.name) {
        throw new ProjectSyncFailure(
          "This project isn't on all your computers, so its keys are only in its .env here.",
        );
      }
      await syncKeys(projectId, entry, true);
      await persist();
    },

    /** Tests and diagnostics. */
    lastResult: (projectId: string) => lastRun.get(projectId) ?? null,
  };
}

export type ProjectSyncCore = ReturnType<typeof createProjectSyncCore>;
