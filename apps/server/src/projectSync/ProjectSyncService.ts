/**
 * ProjectSyncService — "On all my computers" in the daemon: the core
 * (`projectSyncCore.ts`) wired to this computer — the engine from the App
 * SDK on disk, the Uno vault with this computer's key, the projects of the
 * orchestration read model, and agents' turns (a turn's end syncs its
 * edits out; a turn's start brings the other computers' changes in). With
 * the console's project routes (`cloudApi.ts`) this computer is also a hand
 * of each project: it hears new versions and says what it has.
 *
 * @module projectSync/ProjectSyncService
 */
import os from "node:os";

import {
  CommandId,
  ProjectId,
  ProjectSyncError,
  type ProjectKeysLook,
  type ProjectKeysLookInput,
  type ProjectSecretsList,
  type ProjectSyncArrival,
  type ProjectSyncEntry,
  type ProjectSyncStatusInput,
  type ProjectSyncFiles,
  type ProjectSyncGetHereResult,
  type ProjectSyncHistory,
  type ProjectSyncHost,
  type ProjectSyncSnapshot,
  ThreadId,
} from "@t3tools/contracts";
import { Context, Effect, Layer, Option, Stream } from "effect";

import { ServerConfig } from "../config.ts";
import { ServerEnvironment } from "../environment/Services/ServerEnvironment.ts";
import { UnoBoxIdentity } from "../unoBoxIdentity.ts";
import { systemCommandOrigin } from "../orchestration/commandOrigin.ts";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { UnoCloudService } from "../workspaceRegistry/UnoCloudService.ts";
import { controlPlaneBaseUrl } from "../workspaceRegistry/unoCloudParse.ts";
import { createCloudProjectsApi } from "./cloudApi.ts";
import { watchProjectFolder } from "./folderWatch.ts";
import {
  createProjectSyncCore,
  personName,
  type ProjectSyncCore,
  type SyncEngine,
} from "./projectSyncCore.ts";
import { loadEngine } from "./syncEngine.ts";
import { consoleProjectTeams, consoleProjectVault } from "./vaultProjectSecrets.ts";

export interface ProjectSyncShape {
  readonly status: Effect.Effect<ProjectSyncSnapshot, ProjectSyncError>;
  /** The same for a window, which also says whether keys can be chosen in it. */
  readonly statusFor: (
    window: ProjectSyncStatusInput,
  ) => Effect.Effect<ProjectSyncSnapshot, ProjectSyncError>;
  readonly setEnabled: (
    projectId: string,
    enabled: boolean,
  ) => Effect.Effect<ProjectSyncEntry, ProjectSyncError>;
  readonly syncNow: (projectId: string) => Effect.Effect<ProjectSyncEntry, ProjectSyncError>;
  readonly resolve: (
    projectId: string,
    keep: "mine" | "theirs" | "dismiss",
  ) => Effect.Effect<ProjectSyncEntry, ProjectSyncError>;
  readonly getHere: (
    name: string,
    teamId?: number,
  ) => Effect.Effect<ProjectSyncGetHereResult, ProjectSyncError>;
  readonly arrive: (
    name: string,
    teamId: number,
  ) => Effect.Effect<ProjectSyncArrival, ProjectSyncError>;
  readonly opened: (projectId: string) => Effect.Effect<void>;
  readonly history: (
    projectId: string,
    skip?: number,
  ) => Effect.Effect<ProjectSyncHistory, ProjectSyncError>;
  readonly restore: (
    projectId: string,
    version: string,
    files?: ReadonlyArray<string>,
  ) => Effect.Effect<ProjectSyncEntry, ProjectSyncError>;
  readonly files: (projectId: string) => Effect.Effect<ProjectSyncFiles, ProjectSyncError>;
  readonly setLocalOnly: (
    projectId: string,
    path: string,
    localOnly: boolean,
  ) => Effect.Effect<ProjectSyncFiles, ProjectSyncError>;
  readonly introSeen: Effect.Effect<void, ProjectSyncError>;
  readonly startRepository: (folder: string, name: string) => Effect.Effect<void, ProjectSyncError>;
  readonly folderOf: (projectId: string) => Effect.Effect<string, ProjectSyncError>;
  readonly hostConnected: (
    projectId: string,
    host: ProjectSyncHost,
  ) => Effect.Effect<ProjectSyncEntry, ProjectSyncError>;
  readonly answerOld: (turnOn: boolean) => Effect.Effect<void, ProjectSyncError>;
  readonly secretsList: (projectId: string) => Effect.Effect<ProjectSecretsList, ProjectSyncError>;
  readonly secretSet: (
    projectId: string,
    name: string,
    value: string,
  ) => Effect.Effect<ProjectSecretsList, ProjectSyncError>;
  readonly secretRemove: (
    projectId: string,
    name: string,
  ) => Effect.Effect<ProjectSecretsList, ProjectSyncError>;
  /** Key names of projects and folders, before anything is sent. */
  readonly keysLook: (
    targets: ProjectKeysLookInput["targets"],
  ) => Effect.Effect<ProjectKeysLook, ProjectSyncError>;
  /** Which keys may leave this computer; every way out goes by it. */
  readonly keysChoose: (
    projectId: string,
    answer: { readonly send: ReadonlyArray<string>; readonly keep: ReadonlyArray<string> },
  ) => Effect.Effect<ProjectSecretsList, ProjectSyncError>;
  /** Kept keys out of the vault; `.env` here stays as it is. */
  readonly keysForget: (
    projectId: string,
    names: ReadonlyArray<string>,
  ) => Effect.Effect<ProjectSecretsList, ProjectSyncError>;
  /** The project's `.env` for a copy the person asked for, without the kept keys. */
  readonly envCopy: (
    projectId: string,
  ) => Effect.Effect<{ readonly text: string | null }, ProjectSyncError>;
  /** A `.env*` text that goes to another computer with a chat, without the kept keys. */
  readonly withoutKept: (folder: string, text: string) => Effect.Effect<string, ProjectSyncError>;
  /** The person sent a key another computer had: is it in this folder's `.env` now. */
  readonly keyArrived: (folder: string, name: string) => Effect.Effect<boolean, ProjectSyncError>;
  /** `request_secret` wrote a key into a folder's `.env` (best-effort, never fails). */
  readonly secretWritten: (input: {
    cwd: string;
    file: string;
    name: string;
    value: string;
  }) => Effect.Effect<void>;
  /** For agents' `project_keys`: the project of a folder, its key names, re-reading the vault. */
  readonly keysForFolder: (
    cwd: string,
  ) => Effect.Effect<ProjectSecretsList | null, ProjectSyncError>;
  readonly loadKeysForFolder: (cwd: string) => Effect.Effect<ProjectSecretsList, ProjectSyncError>;
}

export class ProjectSyncService extends Context.Service<ProjectSyncService, ProjectSyncShape>()(
  "t3/projectSync/ProjectSyncService",
) {}

const failure = (error: unknown) =>
  new ProjectSyncError({
    message:
      (error instanceof Error ? error.message : String(error)).trim() || "Project sync failed.",
  });

/** The account/computer key in settings that reaches the person's Uno cloud (not an Uno AI key). */
export function cloudKeyOf(uno: {
  readonly boxToken?: string | undefined;
  readonly apiKey: string;
}): string | null {
  const box = uno.boxToken?.trim() ?? "";
  if (box) return box;
  const key = uno.apiKey.trim();
  return key && !key.startsWith("unollm_") ? key : null;
}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig;
  const settings = yield* ServerSettingsService;
  const projections = yield* ProjectionSnapshotQuery;
  const orchestration = yield* OrchestrationEngineService;
  const cloud = yield* Effect.serviceOption(UnoCloudService);
  const environment = yield* Effect.serviceOption(ServerEnvironment);
  const boxIdentity = yield* Effect.serviceOption(UnoBoxIdentity);
  const home = os.homedir();
  const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);

  const cloudKey = () =>
    run(
      settings.getSettings.pipe(
        Effect.map((current) => cloudKeyOf(current.uno)),
        Effect.orElseSucceed(() => null),
      ),
    );

  /** The Uno box this daemon runs on, if it does. */
  const boxId = () =>
    Option.isSome(boxIdentity)
      ? run(boxIdentity.value.current.pipe(Effect.orElseSucceed(() => null)))
      : Promise.resolve(null);

  /** This computer as a hand of a project: `box-<id>` on an Uno box, else Work's own id here. */
  const thisComputer = async () => {
    const box = await boxId();
    const descriptor = Option.isSome(environment)
      ? await run(environment.value.getDescriptor.pipe(Effect.orElseSucceed(() => null)))
      : null;
    const name = descriptor?.label?.trim() || os.hostname();
    if (box !== null) return { id: `box-${box}`, name };
    const id = descriptor?.environmentId?.toLowerCase() ?? "";
    return /^[a-z0-9][a-z0-9._:-]{0,63}$/.test(id) ? { id, name } : null;
  };

  let engine: Promise<SyncEngine> | null = null;
  const core: ProjectSyncCore = createProjectSyncCore({
    home,
    stateDir: config.stateDir,
    hostname: os.hostname(),
    env: process.env,
    engine: () =>
      (engine ??= loadEngine(home).catch((error) => {
        engine = null;
        throw error;
      })),
    available: async () => (await cloudKey()) !== null,
    person: () =>
      Option.isSome(cloud)
        ? run(
            cloud.value.getState().pipe(
              Effect.map((state) => (state.account ? personName(state.account) : null)),
              Effect.orElseSucceed(() => null),
            ),
          )
        : Promise.resolve(null),
    turnRunning: (projectId) =>
      run(
        projections.getShellSnapshot().pipe(
          Effect.map((snapshot) =>
            snapshot.threads.some(
              (thread) =>
                thread.projectId === projectId &&
                // A chat in its own copy of the project isn't touching this folder.
                thread.worktreePath === null &&
                thread.session?.status === "running",
            ),
          ),
          Effect.orElseSucceed(() => false),
        ),
      ),
    vault: consoleProjectVault({ baseUrl: controlPlaneBaseUrl(), token: cloudKey }),
    teams: consoleProjectTeams({ baseUrl: controlPlaneBaseUrl(), token: cloudKey }),
    projects: () =>
      run(
        projections.getShellSnapshot().pipe(
          Effect.map((snapshot) =>
            snapshot.projects.map((project) => ({
              id: project.id,
              title: project.title,
              workspaceRoot: project.workspaceRoot,
              createdAt: project.createdAt,
            })),
          ),
          Effect.orElseSucceed(() => []),
        ),
      ),
    createProject: (input) =>
      run(
        Effect.gen(function* () {
          const existing = yield* projections
            .getActiveProjectByWorkspaceRoot(input.workspaceRoot)
            .pipe(Effect.orElseSucceed(() => Option.none()));
          if (Option.isSome(existing)) return existing.value.id as string;
          const projectId = ProjectId.make(crypto.randomUUID());
          yield* orchestration.dispatch(
            {
              type: "project.create",
              commandId: CommandId.make(crypto.randomUUID()),
              projectId,
              title: input.title,
              workspaceRoot: input.workspaceRoot,
              createdAt: new Date().toISOString(),
            },
            { origin: systemCommandOrigin("project-sync", "get-it-here") },
          );
          return projectId as string;
        }),
      ),
    timers: {
      setTimeout: (callback, ms) => {
        const timer = setTimeout(callback, ms);
        timer.unref?.();
        return timer;
      },
      clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
      now: () => Date.now(),
    },
    watch: (dir, onChange) => watchProjectFolder(dir, onChange),
    cloud: {
      api: createCloudProjectsApi({ baseUrl: controlPlaneBaseUrl(), token: cloudKey }),
      computer: thisComputer,
      cloudComputer: async () => (await boxId()) !== null,
    },
    log: (level, message, data) =>
      void Effect.runFork(
        level === "warn" ? Effect.logWarning(message, data) : Effect.logInfo(message, data),
      ),
  });

  yield* Effect.acquireRelease(
    Effect.promise(() => core.start().catch(() => undefined)),
    () => Effect.sync(() => core.stop()),
  );

  // Agents' turns: the end sends their edits out; the start brings the other computers' changes in.
  // A new project starts syncing by itself.
  yield* Effect.forkScoped(
    Stream.runForEach(orchestration.streamDomainEvents, (event) => {
      if (event.type === "project.created") {
        return Effect.sync(() => {
          void core.adoptNewProjects().catch(() => undefined);
        });
      }
      const trigger =
        event.type === "thread.turn-diff-completed"
          ? ("turn-end" as const)
          : event.type === "thread.turn-start-requested"
            ? ("turn-start" as const)
            : null;
      if (trigger === null) return Effect.void;
      const threadId = (event.payload as { threadId?: string }).threadId;
      if (!threadId) return Effect.void;
      return projections.getThreadShellById(ThreadId.make(threadId)).pipe(
        Effect.map((thread) => {
          if (Option.isSome(thread)) core.touched(thread.value.projectId, trigger);
        }),
        Effect.orElseSucceed(() => undefined),
      );
    }),
  );

  const attempt = <A>(work: () => Promise<A>) => Effect.tryPromise({ try: work, catch: failure });

  const keysForFolder = (cwd: string) =>
    attempt(async () => {
      const projectId = await core.projectForFolder(cwd);
      return projectId ? core.secretsList(projectId) : null;
    });

  return {
    status: attempt(() => core.status()),
    statusFor: (window) => attempt(() => core.status({ asksKeys: window.asksKeys === true })),
    setEnabled: (projectId, enabled) => attempt(() => core.setEnabled(projectId, enabled)),
    syncNow: (projectId) => attempt(() => core.syncNow(projectId)),
    resolve: (projectId, keep) => attempt(() => core.resolve(projectId, keep)),
    getHere: (name, teamId) =>
      attempt(async () => {
        const result = await core.getHere(name, teamId);
        return { projectId: ProjectId.make(result.projectId), entry: result.entry };
      }),
    arrive: (name, teamId) => attempt(() => core.arrive(name, teamId)),
    opened: (projectId) => Effect.sync(() => core.touched(projectId, "opened")),
    history: (projectId, skip) => attempt(() => core.history(projectId, skip)),
    restore: (projectId, version, files) => attempt(() => core.restore(projectId, version, files)),
    files: (projectId) => attempt(() => core.files(projectId)),
    setLocalOnly: (projectId, relative, localOnly) =>
      attempt(() => core.setLocalOnly(projectId, relative, localOnly)),
    introSeen: attempt(() => core.introSeen()),
    startRepository: (folder, name) => attempt(() => core.startRepository(folder, name)),
    folderOf: (projectId) => attempt(() => core.folderOf(projectId)),
    hostConnected: (projectId, host) => attempt(() => core.hostConnected(projectId, host)),
    answerOld: (turnOn) => attempt(() => core.answerOld(turnOn)),
    secretsList: (projectId) => attempt(() => core.secretsList(projectId)),
    secretSet: (projectId, name, value) =>
      attempt(async () => {
        await core.secretSet(projectId, name, value);
        return core.secretsList(projectId);
      }),
    secretRemove: (projectId, name) =>
      attempt(async () => {
        await core.secretRemove(projectId, name);
        return core.secretsList(projectId);
      }),
    keysLook: (targets) => attempt(() => core.keysLook(targets)),
    keysChoose: (projectId, answer) =>
      attempt(
        async () =>
          (await core.keysChoose(projectId, answer)) ?? {
            projectId: ProjectId.make(projectId),
            synced: false,
            secrets: [],
            vaultError: null,
          },
      ),
    keysForget: (projectId, names) =>
      attempt(async () => {
        await core.keysForget(projectId, names);
        return core.secretsList(projectId);
      }),
    envCopy: (projectId) => attempt(() => core.envCopy(projectId)),
    withoutKept: (folder, text) => attempt(() => core.withoutKept(folder, text)),
    keyArrived: (folder, name) => attempt(() => core.keyArrived(folder, name)),
    secretWritten: (input) =>
      Effect.promise(() => core.secretWritten(input).catch(() => undefined)),
    keysForFolder,
    loadKeysForFolder: (cwd) =>
      attempt(async () => {
        const projectId = await core.projectForFolder(cwd);
        if (!projectId) throw new Error("This chat's folder isn't a project in Uno Work.");
        await core.loadKeys(projectId);
        return core.secretsList(projectId);
      }),
  } satisfies ProjectSyncShape;
});

export const ProjectSyncServiceLive = Layer.effect(ProjectSyncService, make);
