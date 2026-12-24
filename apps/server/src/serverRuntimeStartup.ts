import {
  CommandId,
  isAssistantProjectId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  type ModelSelection,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import {
  Cause,
  Data,
  Deferred,
  Effect,
  Exit,
  Layer,
  Option,
  Path,
  Queue,
  Ref,
  Scope,
  Context,
  Console,
} from "effect";

import { ServerConfig } from "./config.ts";
import { hydrateVaultFromAccountOnStartup } from "./credentialsAccountSync.ts";
import { Keybindings } from "./keybindings.ts";
import { Open } from "./open.ts";
import { systemCommandOrigin } from "./orchestration/commandOrigin.ts";
import { OrchestrationEngineService } from "./orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "./orchestration/Services/ProjectionSnapshotQuery.ts";
import { OrchestrationReactor } from "./orchestration/Services/OrchestrationReactor.ts";
import { ReactorReadiness } from "./orchestration/Services/ReactorReadiness.ts";
import { ServerLifecycleEvents } from "./serverLifecycleEvents.ts";
import { ServerSettingsService } from "./serverSettings.ts";
import { ServerEnvironment } from "./environment/Services/ServerEnvironment.ts";
import { UnoBoxIdentity } from "./unoBoxIdentity.ts";
import { reportSelfUpdateAfterStartToConsole } from "./selfUpdateHttp.ts";
import {
  continueTurnsAfterRestart,
  continueTurnsAfterSelfUpdate,
  rememberTurnsCutByDesktopRestart,
  rememberWorkingTurnsAtStop,
  runSelfUpdateAuto,
  runSelfUpdateWatcher,
} from "./selfUpdateTurnsRuntime.ts";
import { isDaemonStopping, watchDaemonStop } from "./daemonStopping.ts";
import {
  chatsLeftWaiting,
  readMessagesLeftUnsent,
  sendMessagesLeftUnsent,
} from "./orchestration/unsentMessages.ts";
import { ManagerConnectorPendingReplyRepositoryLive } from "./persistence/Layers/ManagerConnectorPendingReplies.ts";
import { AnalyticsService } from "./telemetry/Services/AnalyticsService.ts";
import { ServerAuth } from "./auth/Services/ServerAuth.ts";
import { PluginRegistry } from "./plugins/PluginRegistry.ts";
import { PluginRuntime } from "./plugins/PluginRuntime.ts";
import { ProviderRegistry } from "./provider/Services/ProviderRegistry.ts";
import { ProviderService } from "./provider/Services/ProviderService.ts";
import { ProviderSessionDirectory } from "./provider/Services/ProviderSessionDirectory.ts";
import { ProviderSessionReaper } from "./provider/Services/ProviderSessionReaper.ts";
import {
  FALLBACK_AUTO_BOOTSTRAP_MODEL_SELECTION,
  isSignedOutAutoBootstrapDefault,
  selectAutoBootstrapModelSelection,
} from "./provider/autoBootstrapModelSelection.ts";
import { awaitUsableBootDefault, bootProbesFinished } from "./provider/awaitUsableBootDefault.ts";
import { PlanResume } from "./planResume/PlanResumeService.ts";
import { ThreadGoal } from "./goal/ThreadGoalService.ts";
import { DatabaseCompactor } from "./maintenance/DatabaseCompactor.ts";
import { ThreadSearch } from "./search/ThreadSearch.ts";
import { ThreadPullRequests } from "./threadPullRequests/ThreadPullRequestService.ts";
import { ReminderScheduler } from "./reminders/Services/ReminderScheduler.ts";
import { WorktreeCleanup } from "./worktreeCleanup/WorktreeCleanup.ts";
import {
  formatHeadlessServeOutput,
  formatHostForUrl,
  isWildcardHost,
  issueHeadlessServeAccessInfo,
} from "./startupAccess.ts";
import { ORPHANED_PROVIDER_SESSION_ERROR } from "./orchestration/orphanedSession.ts";

const BACKFILL_START_DELAY = "20 seconds";

export class ServerRuntimeStartupError extends Data.TaggedError("ServerRuntimeStartupError")<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

export interface ServerRuntimeStartupShape {
  readonly awaitCommandReady: Effect.Effect<void, ServerRuntimeStartupError>;
  readonly markHttpListening: Effect.Effect<void>;
  readonly enqueueCommand: <A, E>(
    effect: Effect.Effect<A, E>,
  ) => Effect.Effect<A, E | ServerRuntimeStartupError>;
}

export class ServerRuntimeStartup extends Context.Service<
  ServerRuntimeStartup,
  ServerRuntimeStartupShape
>()("t3/serverRuntimeStartup") {}

interface QueuedCommand {
  readonly run: Effect.Effect<void, never>;
}

type CommandReadinessState = "pending" | "ready" | ServerRuntimeStartupError;

interface CommandGate {
  readonly awaitCommandReady: Effect.Effect<void, ServerRuntimeStartupError>;
  readonly signalCommandReady: Effect.Effect<void>;
  readonly failCommandReady: (error: ServerRuntimeStartupError) => Effect.Effect<void>;
  readonly enqueueCommand: <A, E>(
    effect: Effect.Effect<A, E>,
  ) => Effect.Effect<A, E | ServerRuntimeStartupError>;
}

const settleQueuedCommand = <A, E>(deferred: Deferred.Deferred<A, E>, exit: Exit.Exit<A, E>) =>
  Exit.isSuccess(exit)
    ? Deferred.succeed(deferred, exit.value)
    : Deferred.failCause(deferred, exit.cause);

export const makeCommandGate = Effect.gen(function* () {
  const commandReady = yield* Deferred.make<void, ServerRuntimeStartupError>();
  const commandQueue = yield* Queue.unbounded<QueuedCommand>();
  const commandReadinessState = yield* Ref.make<CommandReadinessState>("pending");

  const commandWorker = Effect.forever(
    Queue.take(commandQueue).pipe(Effect.flatMap((command) => command.run)),
  );
  yield* Effect.forkScoped(commandWorker);

  return {
    awaitCommandReady: Deferred.await(commandReady),
    signalCommandReady: Effect.gen(function* () {
      yield* Ref.set(commandReadinessState, "ready");
      yield* Deferred.succeed(commandReady, undefined).pipe(Effect.orDie);
    }),
    failCommandReady: (error) =>
      Effect.gen(function* () {
        yield* Ref.set(commandReadinessState, error);
        yield* Deferred.fail(commandReady, error).pipe(Effect.orDie);
      }),
    enqueueCommand: <A, E>(effect: Effect.Effect<A, E>) =>
      Effect.gen(function* () {
        const readinessState = yield* Ref.get(commandReadinessState);
        if (readinessState === "ready") {
          return yield* effect;
        }
        if (readinessState !== "pending") {
          return yield* readinessState;
        }

        const result = yield* Deferred.make<A, E | ServerRuntimeStartupError>();
        yield* Queue.offer(commandQueue, {
          run: Deferred.await(commandReady).pipe(
            Effect.flatMap(() => effect),
            Effect.exit,
            Effect.flatMap((exit) => settleQueuedCommand(result, exit)),
          ),
        });
        return yield* Deferred.await(result);
      }),
  } satisfies CommandGate;
});

export const recordStartupHeartbeat = Effect.gen(function* () {
  const analytics = yield* AnalyticsService;
  const projectionSnapshotQuery = yield* ProjectionSnapshotQuery;

  const { threadCount, projectCount } = yield* projectionSnapshotQuery.getCounts().pipe(
    Effect.catch((cause) =>
      Effect.logWarning("failed to gather startup projection counts for telemetry", {
        cause,
      }).pipe(
        Effect.as({
          threadCount: 0,
          projectCount: 0,
        }),
      ),
    ),
  );

  yield* analytics.record("server.boot.heartbeat", {
    threadCount,
    projectCount,
  });
});

export const launchStartupHeartbeat = recordStartupHeartbeat.pipe(
  Effect.annotateSpans({ "startup.phase": "heartbeat.record" }),
  Effect.withSpan("server.startup.heartbeat.record"),
  Effect.ignoreCause({ log: true }),
  Effect.forkScoped,
  Effect.asVoid,
);

/**
 * Default model for projects the server creates on its own. Follows what is
 * actually installed and authenticated on this machine — see
 * {@link selectAutoBootstrapModelSelection}. Falls back to the historical
 * codex pair when the provider snapshot is unusable or not probed yet.
 */
export const getAutoBootstrapDefaultModelSelection: Effect.Effect<
  ModelSelection,
  never,
  ProviderRegistry
> = Effect.gen(function* () {
  const providerRegistry = yield* ProviderRegistry;
  yield* awaitUsableBootDefault();
  const providers = yield* providerRegistry.getProviders;
  return selectAutoBootstrapModelSelection(providers) ?? FALLBACK_AUTO_BOOTSTRAP_MODEL_SELECTION;
});

/**
 * Projects added with `uno-work project add` (or created before the harness
 * probes landed) carry the server's fallback — Codex — as their default, and
 * every new chat and every thread an assistant spawns there starts on it. On a
 * computer where Codex isn't signed in that is a "Sign in to Codex" card the
 * person never asked for (Misha 19.10, uno-product). Once the boot probes are
 * in, re-point such defaults to what runs here; a default someone picked is
 * never touched, and neither is the assistant's (AssistantService does it).
 */
export const repairSignedOutProjectDefaults = Effect.gen(function* () {
  const providerRegistry = yield* ProviderRegistry;
  const projectionReadModelQuery = yield* ProjectionSnapshotQuery;
  const orchestrationEngine = yield* OrchestrationEngineService;
  yield* awaitUsableBootDefault();
  // Cached snapshots from before the probes can't say what is signed in.
  if (!(yield* bootProbesFinished(providerRegistry))) return;
  const providers = yield* providerRegistry.getProviders;
  const usable = selectAutoBootstrapModelSelection(providers);
  if (usable === null) return;
  const snapshot = yield* projectionReadModelQuery.getShellSnapshot();
  for (const project of snapshot.projects) {
    if (isAssistantProjectId(project.id)) continue;
    if (!isSignedOutAutoBootstrapDefault(project.defaultModelSelection, providers)) continue;
    yield* orchestrationEngine.dispatch(
      {
        type: "project.meta.update",
        commandId: CommandId.make(crypto.randomUUID()),
        projectId: project.id,
        defaultModelSelection: usable,
      },
      { origin: systemCommandOrigin("runtime-startup", "project-default-repair") },
    );
    yield* Effect.logInfo("project default model re-pointed to a usable harness").pipe(
      Effect.annotateLogs({ projectId: project.id, ...usable }),
    );
  }
});

export const resolveWelcomeBase = Effect.gen(function* () {
  const serverConfig = yield* ServerConfig;
  const segments = serverConfig.cwd.split(/[/\\]/).filter(Boolean);
  const projectName = segments[segments.length - 1] ?? "project";

  return {
    cwd: serverConfig.cwd,
    projectName,
  } as const;
});

export const resolveAutoBootstrapWelcomeTargets = Effect.gen(function* () {
  const serverConfig = yield* ServerConfig;
  const projectionReadModelQuery = yield* ProjectionSnapshotQuery;
  const orchestrationEngine = yield* OrchestrationEngineService;
  const path = yield* Path.Path;

  let bootstrapProjectId: ProjectId | undefined;
  let bootstrapThreadId: ThreadId | undefined;

  if (serverConfig.autoBootstrapProjectFromCwd) {
    yield* Effect.gen(function* () {
      const existingProject = yield* projectionReadModelQuery.getActiveProjectByWorkspaceRoot(
        serverConfig.cwd,
      );
      let nextProjectId: ProjectId;
      let nextProjectDefaultModelSelection: ModelSelection;

      if (Option.isNone(existingProject)) {
        const createdAt = new Date().toISOString();
        nextProjectId = ProjectId.make(crypto.randomUUID());
        const bootstrapProjectTitle = path.basename(serverConfig.cwd) || "project";
        nextProjectDefaultModelSelection = yield* getAutoBootstrapDefaultModelSelection;
        yield* orchestrationEngine.dispatch(
          {
            type: "project.create",
            commandId: CommandId.make(crypto.randomUUID()),
            projectId: nextProjectId,
            title: bootstrapProjectTitle,
            workspaceRoot: serverConfig.cwd,
            defaultModelSelection: nextProjectDefaultModelSelection,
            createdAt,
          },
          { origin: systemCommandOrigin("runtime-startup", "auto-bootstrap") },
        );
      } else {
        nextProjectId = existingProject.value.id;
        nextProjectDefaultModelSelection =
          existingProject.value.defaultModelSelection ??
          (yield* getAutoBootstrapDefaultModelSelection);
      }

      const existingThreadId =
        yield* projectionReadModelQuery.getFirstActiveThreadIdByProjectId(nextProjectId);
      if (Option.isNone(existingThreadId)) {
        const createdAt = new Date().toISOString();
        const createdThreadId = ThreadId.make(crypto.randomUUID());
        yield* orchestrationEngine.dispatch(
          {
            type: "thread.create",
            commandId: CommandId.make(crypto.randomUUID()),
            threadId: createdThreadId,
            projectId: nextProjectId,
            title: "New thread",
            modelSelection: nextProjectDefaultModelSelection,
            interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
            runtimeMode: "full-access",
            branch: null,
            worktreePath: null,
            createdAt,
          },
          { origin: systemCommandOrigin("runtime-startup", "auto-bootstrap") },
        );
        bootstrapProjectId = nextProjectId;
        bootstrapThreadId = createdThreadId;
      } else {
        bootstrapProjectId = nextProjectId;
        bootstrapThreadId = existingThreadId.value;
      }
    });
  }

  return {
    ...(bootstrapProjectId ? { bootstrapProjectId } : {}),
    ...(bootstrapThreadId ? { bootstrapThreadId } : {}),
  } as const;
});

const resolveStartupBrowserTarget = Effect.gen(function* () {
  const serverConfig = yield* ServerConfig;
  const serverAuth = yield* ServerAuth;
  const localUrl = `http://localhost:${serverConfig.port}`;
  const bindUrl =
    serverConfig.host && !isWildcardHost(serverConfig.host)
      ? `http://${formatHostForUrl(serverConfig.host)}:${serverConfig.port}`
      : localUrl;
  const baseTarget = serverConfig.devUrl?.toString() ?? bindUrl;
  return yield* Effect.succeed(serverConfig.mode === "desktop" ? baseTarget : undefined).pipe(
    Effect.flatMap((target) =>
      target ? Effect.succeed(target) : serverAuth.issueStartupPairingUrl(baseTarget),
    ),
  );
});

const maybeOpenBrowser = (target: string) =>
  Effect.gen(function* () {
    const serverConfig = yield* ServerConfig;
    if (serverConfig.noBrowser) {
      return;
    }
    const { openBrowser } = yield* Open;

    yield* openBrowser(target).pipe(
      Effect.catch(() =>
        Effect.logInfo("browser auto-open unavailable", {
          hint: `Open ${target} in your browser.`,
        }),
      ),
    );
  });

const runStartupPhase = <A, E, R>(phase: string, effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.annotateSpans({ "startup.phase": phase }),
    Effect.withSpan(`server.startup.${phase}`),
  );

export const reconcileProviderSessions = Effect.gen(function* () {
  const directory = yield* ProviderSessionDirectory;
  const orchestrationEngine = yield* OrchestrationEngineService;
  const providerService = yield* ProviderService;
  const query = yield* ProjectionSnapshotQuery;

  const liveThreadIds = new Set(
    (yield* providerService.listSessions()).map((session) => session.threadId),
  );
  const { threads } = yield* query.getCommandReadModel();
  const orphanedThreads = threads.filter(
    (thread) =>
      thread.session !== null &&
      (thread.session.status === "starting" ||
        thread.session.status === "running" ||
        thread.session.activeTurnId !== null) &&
      !liveThreadIds.has(thread.id),
  );

  for (const thread of orphanedThreads) {
    const session = thread.session;
    if (session === null) {
      continue;
    }
    yield* Effect.gen(function* () {
      const binding = yield* directory.getBinding(thread.id);
      if (Option.isSome(binding)) {
        yield* directory.upsert({
          ...binding.value,
          status: "stopped",
          runtimePayload: { activeTurnId: null },
        });
      }
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterrupts(cause)
          ? Effect.failCause(cause)
          : Effect.logWarning("failed to reconcile orphaned provider session directory binding", {
              threadId: thread.id,
              cause,
            }),
      ),
    );

    yield* Effect.gen(function* () {
      const reconciledAt = new Date().toISOString();
      yield* orchestrationEngine.dispatch({
        type: "thread.session.set",
        commandId: CommandId.make(crypto.randomUUID()),
        threadId: thread.id,
        session: {
          ...session,
          status: "error",
          activeTurnId: null,
          lastError: ORPHANED_PROVIDER_SESSION_ERROR,
          updatedAt: reconciledAt,
        },
        createdAt: reconciledAt,
      });
    }).pipe(
      Effect.retry({ times: 1 }),
      Effect.catchCause((cause) =>
        Cause.hasInterrupts(cause)
          ? Effect.failCause(cause)
          : Effect.logWarning("failed to settle orphaned provider session projection", {
              threadId: thread.id,
              cause,
            }),
      ),
    );
  }
}).pipe(
  Effect.catchCause((cause) =>
    Cause.hasInterrupts(cause)
      ? Effect.failCause(cause)
      : Effect.logWarning("provider session startup reconciliation failed", { cause }),
  ),
);

export const makeServerRuntimeStartup = Effect.gen(function* () {
  watchDaemonStop();
  const serverConfig = yield* ServerConfig;
  const keybindings = yield* Keybindings;
  const orchestrationReactor = yield* OrchestrationReactor;
  const providerSessionReaper = yield* ProviderSessionReaper;
  const reminderScheduler = yield* ReminderScheduler;
  const planResume = yield* PlanResume;
  const threadSearch = yield* ThreadSearch;
  const threadGoal = yield* ThreadGoal;
  const databaseCompactor = yield* DatabaseCompactor;
  const threadPullRequests = yield* ThreadPullRequests;
  const pluginRegistry = yield* PluginRegistry;
  const pluginRuntime = yield* PluginRuntime;
  const lifecycleEvents = yield* ServerLifecycleEvents;
  const serverSettings = yield* ServerSettingsService;
  const serverEnvironment = yield* ServerEnvironment;
  const unoBoxIdentity = yield* UnoBoxIdentity;
  const worktreeCleanup = Option.getOrUndefined(yield* Effect.serviceOption(WorktreeCleanup));
  const reactorReadiness = Option.getOrUndefined(yield* Effect.serviceOption(ReactorReadiness));

  const commandGate = yield* makeCommandGate;
  const httpListening = yield* Deferred.make<void>();
  const reactorScope = yield* Scope.make("sequential");

  yield* Effect.addFinalizer(() => Scope.close(reactorScope, Exit.void));

  const startup = Effect.gen(function* () {
    yield* Effect.logDebug("startup phase: starting keybindings runtime");
    yield* runStartupPhase(
      "keybindings.start",
      keybindings.start.pipe(
        Effect.catch((error) =>
          Effect.logWarning("failed to start keybindings runtime", {
            path: error.configPath,
            detail: error.detail,
            cause: error.cause,
          }),
        ),
        Effect.forkScoped,
      ),
    );

    yield* Effect.logDebug("startup phase: starting server settings runtime");
    yield* runStartupPhase(
      "settings.start",
      serverSettings.start.pipe(
        Effect.catch((error) =>
          Effect.logWarning("failed to start server settings runtime", {
            path: error.settingsPath,
            detail: error.detail,
            cause: error.cause,
          }),
        ),
        Effect.forkScoped,
      ),
    );

    yield* Effect.logDebug("startup phase: starting plugin registry");
    yield* runStartupPhase(
      "plugins.start",
      pluginRegistry.start.pipe(
        Effect.catch((error) =>
          Effect.logWarning("failed to start plugin registry", {
            detail: error.detail,
            cause: error.cause,
          }),
        ),
        Effect.forkScoped,
      ),
    );

    // Before anything touches the turns the last server left as working.
    yield* rememberTurnsCutByDesktopRestart.pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause)
          : Effect.logWarning("restart: could not read the chats it cut off", { cause }),
      ),
    );

    // And before a new message can be told from the ones it still held.
    const leftUnsent = yield* readMessagesLeftUnsent.pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause)
          : Effect.logWarning("restart: could not read the messages it still held", {
              cause,
            }).pipe(
              Effect.as({
                messages: [],
                working: new Set<string>(),
                downSince: 0,
                lastSequence: 0,
              }),
            ),
      ),
    );

    yield* Effect.logDebug("startup phase: starting orchestration reactors");
    yield* runStartupPhase(
      "reactors.start",
      Effect.gen(function* () {
        yield* orchestrationReactor.start().pipe(Scope.provide(reactorScope));
        yield* providerSessionReaper.start().pipe(Scope.provide(reactorScope));
        yield* reminderScheduler.start().pipe(Scope.provide(reactorScope));
        yield* planResume.start().pipe(Scope.provide(reactorScope));
        yield* threadGoal.start().pipe(Scope.provide(reactorScope));
        yield* databaseCompactor.start().pipe(Scope.provide(reactorScope));
        // Messages from before the search index, once startup has settled.
        yield* Effect.sleep(BACKFILL_START_DELAY).pipe(
          Effect.andThen(threadSearch.backfill),
          Effect.catch((cause) => Effect.logWarning("message search backfill failed", { cause })),
          Effect.forkIn(reactorScope),
        );
        yield* threadPullRequests.start().pipe(Scope.provide(reactorScope));
        yield* pluginRuntime.start().pipe(Scope.provide(reactorScope));
        // Chat-copy cleanup: first pass ~10 minutes after start, then hourly.
        if (worktreeCleanup !== undefined) {
          yield* worktreeCleanup.start().pipe(Scope.provide(reactorScope));
        }
      }),
    );

    yield* runStartupPhase("provider-sessions.reconcile", reconcileProviderSessions);
    // Reactors are subscribed and orphaned sessions are settled: connector reply
    // watchers can now resume cut-off turns without losing the first retry.
    if (reactorReadiness !== undefined) {
      yield* reactorReadiness.markReady;
    }
    // An update of Uno Work cut agents off: each gets one continuation, once
    // the updater is happy with this daemon (selfUpdateTurns.ts). Then the
    // watcher holds "Update when they finish" and, while an update is on its
    // way, remembers who is working. Forked: neither may hold the start.
    yield* Effect.forkScoped(
      runStartupPhase(
        "self-update.continue",
        continueTurnsAfterSelfUpdate(chatsLeftWaiting(leftUnsent)).pipe(
          Effect.andThen(continueTurnsAfterRestart(chatsLeftWaiting(leftUnsent))),
          Effect.andThen(sendMessagesLeftUnsent(leftUnsent)),
          Effect.provide(ManagerConnectorPendingReplyRepositoryLive),
          Effect.ignore,
        ),
      ),
    );
    yield* Effect.forkScoped(runSelfUpdateWatcher.pipe(Effect.ignore));
    yield* Effect.forkScoped(runSelfUpdateAuto.pipe(Effect.ignore));
    yield* Effect.addFinalizer(() =>
      isDaemonStopping() ? rememberWorkingTurnsAtStop.pipe(Effect.ignore) : Effect.void,
    );

    // Логины из аккаунта Uno: новый бокс/новая машина подхватывает сохранённые
    // входы сама, не дожидаясь, пока пользователь введёт их заново. Работает
    // только при включённом синке и ПУСТОМ локальном хранилище — см.
    // credentialsAccountSync. Форк: сеть до control plane не должна задерживать
    // старт демона.
    yield* Effect.forkScoped(
      runStartupPhase("credentials.hydrate", hydrateVaultFromAccountOnStartup),
    );
    // Off the request path: the descriptor answers with local signals at once
    // and upgrades to "Uno box" when the control plane confirms the box id.
    yield* Effect.forkScoped(runStartupPhase("machine-kind.probe", unoBoxIdentity.probe));
    // Uno Work has just updated itself (selfUpdate.ts): one line for the
    // owner's Security journal, once the updater has finished checking this
    // daemon. Forked — neither the console nor the updater may hold the start.
    yield* Effect.forkScoped(
      runStartupPhase(
        "self-update.report",
        reportSelfUpdateAfterStartToConsole.pipe(Effect.ignore),
      ),
    );

    // Forked: waits for the harness probes, which must not hold the start.
    yield* Effect.forkScoped(
      runStartupPhase(
        "projects.default-model.repair",
        repairSignedOutProjectDefaults.pipe(
          Effect.catch((cause) =>
            Effect.logWarning("project default model repair failed", { cause }),
          ),
        ),
      ),
    );

    const welcomeBase = yield* resolveWelcomeBase;
    const environment = yield* serverEnvironment.getDescriptor;
    yield* Effect.logDebug("startup phase: preparing welcome payload");
    yield* Effect.logDebug("startup phase: publishing welcome event", {
      environmentId: environment.environmentId,
      cwd: welcomeBase.cwd,
      projectName: welcomeBase.projectName,
    });
    yield* runStartupPhase(
      "welcome.publish",
      lifecycleEvents.publish({
        version: 1,
        type: "welcome",
        payload: {
          environment,
          ...welcomeBase,
        },
      }),
    );

    if (serverConfig.autoBootstrapProjectFromCwd) {
      yield* Effect.forkScoped(
        runStartupPhase(
          "welcome.autobootstrap",
          Effect.gen(function* () {
            const bootstrapTargets = yield* resolveAutoBootstrapWelcomeTargets;
            if (!bootstrapTargets.bootstrapProjectId && !bootstrapTargets.bootstrapThreadId) {
              return;
            }

            yield* Effect.logDebug("startup phase: publishing bootstrapped welcome event", {
              environmentId: environment.environmentId,
              cwd: welcomeBase.cwd,
              projectName: welcomeBase.projectName,
              bootstrapProjectId: bootstrapTargets.bootstrapProjectId,
              bootstrapThreadId: bootstrapTargets.bootstrapThreadId,
            });
            yield* lifecycleEvents.publish({
              version: 1,
              type: "welcome",
              payload: {
                environment,
                ...welcomeBase,
                ...bootstrapTargets,
              },
            });
          }).pipe(
            Effect.catch((cause) =>
              Effect.logWarning("startup auto-bootstrap welcome failed", {
                cause,
              }),
            ),
          ),
        ),
      );
    }
  }).pipe(
    Effect.annotateSpans({
      "server.mode": serverConfig.mode,
      "server.port": serverConfig.port,
      "server.host": serverConfig.host ?? "default",
    }),
    Effect.withSpan("server.startup", { kind: "server", root: true }),
  );

  yield* Effect.forkScoped(
    Effect.gen(function* () {
      const startupExit = yield* Effect.exit(startup);
      if (Exit.isFailure(startupExit)) {
        const error = new ServerRuntimeStartupError({
          message: "Server runtime startup failed before command readiness.",
          cause: startupExit.cause,
        });
        yield* Effect.logError("server runtime startup failed", { cause: startupExit.cause });
        yield* commandGate.failCommandReady(error);
        return;
      }

      yield* Effect.logDebug("Accepting commands");
      yield* commandGate.signalCommandReady;
      yield* Effect.logDebug("startup phase: waiting for http listener");
      yield* runStartupPhase("http.wait", Deferred.await(httpListening));
      yield* Effect.logDebug("startup phase: publishing ready event");
      yield* runStartupPhase(
        "ready.publish",
        lifecycleEvents.publish({
          version: 1,
          type: "ready",
          payload: {
            at: new Date().toISOString(),
            environment: yield* serverEnvironment.getDescriptor,
          },
        }),
      );

      yield* Effect.logDebug("startup phase: recording startup heartbeat");
      yield* launchStartupHeartbeat;
      // Под супервизором stdout уезжает в journald, и печатать туда живой
      // owner-токен на каждом рестарте (Restart=always) нельзя: журнал читают
      // шире, чем каталог секретов. T3CODE_STARTUP_PAIRING_OUTPUT=0 глушит
      // выпуск и печать стартового pairing-токена; вход остаётся через
      // `uno-work auth pairing create` или внешний бутстрап.
      const startupPairingOutputDisabled = process.env.T3CODE_STARTUP_PAIRING_OUTPUT === "0";
      if (serverConfig.startupPresentation === "headless") {
        if (startupPairingOutputDisabled) {
          yield* Effect.logInfo("Startup pairing output disabled; create tokens on demand.");
        } else {
          yield* Effect.logDebug("startup phase: headless access info");
          const accessInfo = yield* issueHeadlessServeAccessInfo();
          yield* runStartupPhase(
            "headless.output",
            Console.log(formatHeadlessServeOutput(accessInfo)),
          );
        }
      } else if (startupPairingOutputDisabled && serverConfig.mode !== "desktop") {
        yield* Effect.logInfo("Startup pairing output disabled; create tokens on demand.");
      } else {
        yield* Effect.logDebug("startup phase: browser open check");
        const startupBrowserTarget = yield* resolveStartupBrowserTarget;
        if (serverConfig.mode !== "desktop") {
          yield* Effect.logInfo(
            "Authentication required. Open T3 Code using the pairing URL.",
          ).pipe(Effect.annotateLogs({ pairingUrl: startupBrowserTarget }));
        }
        yield* runStartupPhase("browser.open", maybeOpenBrowser(startupBrowserTarget));
      }
      yield* Effect.logDebug("startup phase: complete");
    }),
  );

  return {
    awaitCommandReady: commandGate.awaitCommandReady,
    markHttpListening: Deferred.succeed(httpListening, undefined),
    enqueueCommand: commandGate.enqueueCommand,
  } satisfies ServerRuntimeStartupShape;
});

export const ServerRuntimeStartupLive = Layer.effect(
  ServerRuntimeStartup,
  makeServerRuntimeStartup,
);
