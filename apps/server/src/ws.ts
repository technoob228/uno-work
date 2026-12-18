import os from "node:os";

import { Cause, Duration, Effect, Layer, Option, Queue, Ref, Schema, Stream } from "effect";
import {
  type AuthAccessStreamEvent,
  type AuthLinkRequestStreamEvent,
  AuthSessionId,
  CommandId,
  type EnvironmentId as EnvironmentIdType,
  EventId,
  WorkspaceRpcError,
  type OrchestrationCommand,
  type GitActionProgressEvent,
  type GitManagerServiceError,
  OrchestrationDispatchCommandError,
  type OrchestrationEvent,
  type OrchestrationShellStreamEvent,
  type OrchestrationShellStreamItem,
  type OrchestrationThreadStreamItem,
  OrchestrationGetFullThreadDiffError,
  OrchestrationGetSnapshotError,
  OrchestrationFindInThreadError,
  OrchestrationGetThreadTranscriptError,
  OrchestrationSearchThreadsError,
  OrchestrationThreadGoalError,
  OrchestrationGetTurnDiffError,
  OrchestrationRegenerateThreadTitleError,
  ORCHESTRATION_WS_METHODS,
  ProjectSearchEntriesError,
  ProjectWriteFileError,
  OrchestrationReplayEventsError,
  FilesystemBrowseError,
  FilesystemReadFileError,
  FilesystemWatchFileError,
  type ProjectId,
  ProjectSyncError,
  ThreadId,
  type TerminalEvent,
  UnoBillingRpcError,
  PersonalAiRpcError,
  UnoCloudRpcError,
  InboxError,
  UNO_GATEWAY_BASE_URL,
  WS_METHODS,
  DEFAULT_SERVER_SETTINGS,
  SkillsError,
  WsMainRpcGroup,
  WsRpcGroup,
  isCarriedEnvFileName,
} from "@t3tools/contracts";
import { clamp } from "effect/Number";
import { HttpRouter, HttpServerRequest } from "effect/unstable/http";
import { RpcServer } from "effect/unstable/rpc";

import { layerJsonMobileCompat } from "./compat/rpcSerializationMobileCompat.ts";
import { translateAuthDescriptorForUpstream } from "./compat/mobileScopes.ts";
import { isOrchestrationV2Upgrade, serveOrchestrationV2Socket } from "./compat/v2/socket.ts";

import { CheckpointDiffQuery } from "./checkpointing/Services/CheckpointDiffQuery.ts";
import { ServerConfig, resolveStaticDir } from "./config.ts";
import {
  installSkill,
  installedSkills,
  listCatalogSkills,
  removeSkill,
  skillTargetRoots,
} from "./skills/skillInstaller.ts";
import {
  addStagedSkills,
  appendUploadChunk,
  projectTargetRoots,
  stageSkills,
} from "./skills/skillImport.ts";
import {
  agentHomes,
  scanComputerSkills,
  scanRootsFor,
  setClaudePluginEnabled,
  setSkillsEnabled,
} from "./skills/skillScan.ts";
import { Keybindings } from "./keybindings.ts";
import { Open, resolveAvailableEditors } from "./open.ts";
import { normalizeDispatchCommand } from "./orchestration/Normalizer.ts";
import { OrchestrationEngineService } from "./orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "./orchestration/Services/ProjectionSnapshotQuery.ts";
import { buildThreadTranscript, threadTitleSource } from "./orchestration/threadTranscript.ts";
import { ThreadGoal } from "./goal/ThreadGoalService.ts";
import { ThreadSearch } from "./search/ThreadSearch.ts";
import { TextGeneration } from "./textGeneration/TextGeneration.ts";
import {
  liveAfter,
  planShellResume,
  planThreadResume,
  subscribeNow,
} from "./orchestration/subscriptionResume.ts";
import {
  observeRpcEffect,
  observeRpcStream,
  observeRpcStreamEffect,
} from "./observability/RpcInstrumentation.ts";
import { makePanelThreadResolver, makePanelThreadSender } from "./plugins/panelThread.ts";
import { PluginRegistry } from "./plugins/PluginRegistry.ts";
import { ProviderRegistry } from "./provider/Services/ProviderRegistry.ts";
import { PromptSuggestionStore } from "./provider/promptSuggestion.ts";
import { staleProviderInstanceIds } from "./provider/staleProviders.ts";
import { ServerLifecycleEvents, withCurrentEnvironment } from "./serverLifecycleEvents.ts";
import { BrowserBridge } from "./browserBridge.ts";
import { ServerBrowser } from "./serverBrowser.ts";
import { fillCredentialInBrowser } from "./credentialsFill.ts";
import {
  pullVaultFromAccount,
  pushVaultToAccount,
  pushVaultToAccountInBackground,
} from "./credentialsAccountSync.ts";
import { ServerRuntimeStartup } from "./serverRuntimeStartup.ts";
import { redactServerSettingsForClient, ServerSettingsService } from "./serverSettings.ts";
import { listWorkSites, unpublishWorkSite, workSiteAccess } from "./sites/workSites.ts";
import {
  PersonalAiRequestError,
  fetchPersonalAiModels,
  personalAiAction,
} from "./unoPersonalAi.ts";
import { CredentialsVaultService } from "./credentialsVault.ts";
import { ProjectSyncService } from "./projectSync/ProjectSyncService.ts";
import { MyComputerRpcLayer } from "./myComputer/wsHandlers.ts";
import { ComputersRpcLayer } from "./computers/wsHandlers.ts";
import { ChatRequestsRpcLayer } from "./chatRequests/wsHandlers.ts";
import { TeamRpcLayer } from "./team/wsHandlers.ts";
import { PullRequestsRpcLayer } from "./pullRequests/wsHandlers.ts";
import { TranscriptionStreamRpcLayer } from "./unoTranscriptionWsHandlers.ts";
import { TerminalManager } from "./terminal/Services/Manager.ts";
import { WorkspaceEntries } from "./workspace/Services/WorkspaceEntries.ts";
import {
  WorkspaceFileConflictError,
  WorkspaceFileSystem,
} from "./workspace/Services/WorkspaceFileSystem.ts";
import * as TraceDiagnostics from "./diagnostics/TraceDiagnostics.ts";
import { WorkspacePathOutsideRootError } from "./workspace/Services/WorkspacePaths.ts";
import { WorkspaceService } from "./workspaceRegistry/WorkspaceService.ts";
import { UnoCloudService } from "./workspaceRegistry/UnoCloudService.ts";
import { UnoComputerService } from "./workspaceRegistry/UnoComputerService.ts";
import { WorktreeCleanup } from "./worktreeCleanup/WorktreeCleanup.ts";
import { EconomyPresence } from "./economy/EconomyPresence.ts";
import { PRESENCE_OFF } from "./economy/economyReport.ts";
import { DISK_FULL_MESSAGE, isDiskFullError } from "./files/diskSpace.ts";
import { FilesService } from "./files/FilesService.ts";
import { FilesRecentService } from "./files/FilesRecentService.ts";
import { MachineAppsService } from "./machineApps/MachineAppsService.ts";
import { ComputerResourcesService } from "./computerResources/ComputerResourcesService.ts";
import { checkEmbed } from "./machineApps/embedCheck.ts";
import { AppSdkService } from "./appSdk/AppSdkService.ts";
import { PlanLimitsService } from "./planLimits/PlanLimitsService.ts";
import { PlanResume } from "./planResume/PlanResumeService.ts";
import { InboxService } from "./inbox/InboxService.ts";
import { HarnessSetup } from "./provider/setup/HarnessSetupService.ts";
import { CustomHarnessService } from "./provider/customHarness/CustomHarnessService.ts";
import {
  GENERATED_INSTRUCTIONS_RELATIVE_PATH,
  WORKSPACE_INSTRUCTIONS_SCOPE,
  mergeInstructionLayers,
  readRepositoryInstructions,
  writeInstructionFiles,
} from "./workspaceRegistry/instructionLayers.ts";
import { VcsStatusBroadcaster } from "./vcs/VcsStatusBroadcaster.ts";
import { VcsProvisioningService } from "./vcs/VcsProvisioningService.ts";
import { GitWorkflowService } from "./git/GitWorkflowService.ts";
import { ContinueTransport } from "./git/continueTransport.ts";
import { makeContinueTransferStore } from "./git/continueTransferStore.ts";
import { resolveAttachmentRelativePath } from "./attachmentPaths.ts";
import { storePage } from "./htmlRender/htmlRender.ts";
import {
  makeThreadContinueComplete,
  makeThreadContinueDiscard,
  makeThreadContinueInspect,
  makeThreadContinueLand,
  makeThreadContinueLegacyRefusal,
  makeThreadContinueReadChunk,
  makeThreadContinueSnapshot,
  makeThreadContinueWriteChunk,
  StorePageError,
} from "./orchestration/continueOnMachine.ts";
import { expandHomePath } from "./pathExpansion.ts";
import * as fsPromises from "node:fs/promises";
import * as nodePath from "node:path";
import { isNoProjectRoot } from "@t3tools/shared/noProject";

import { claimChatFolder } from "./project/noProjectFolder.ts";
import { ProjectSetupScriptRunner } from "./project/Services/ProjectSetupScriptRunner.ts";
import { RepositoryIdentityResolver } from "./project/Services/RepositoryIdentityResolver.ts";
import { ServerEnvironment } from "./environment/Services/ServerEnvironment.ts";
import { ServerAuth } from "./auth/Services/ServerAuth.ts";
import { LinkRequestService } from "./auth/Services/LinkRequestService.ts";
import * as SourceControlDiscoveryLayer from "./sourceControl/SourceControlDiscovery.ts";
import { SourceControlRepositoryService } from "./sourceControl/SourceControlRepositoryService.ts";
import * as AzureDevOpsCli from "./sourceControl/AzureDevOpsCli.ts";
import * as BitbucketApi from "./sourceControl/BitbucketApi.ts";
import * as GitHubCli from "./sourceControl/GitHubCli.ts";
import * as GitLabCli from "./sourceControl/GitLabCli.ts";
import * as SourceControlProviderRegistry from "./sourceControl/SourceControlProviderRegistry.ts";
import * as GitVcsDriver from "./vcs/GitVcsDriver.ts";
import * as VcsDriverRegistry from "./vcs/VcsDriverRegistry.ts";
import * as VcsProjectConfig from "./vcs/VcsProjectConfig.ts";
import * as VcsProcess from "./vcs/VcsProcess.ts";
import {
  BootstrapCredentialService,
  type BootstrapCredentialChange,
} from "./auth/Services/BootstrapCredentialService.ts";
import {
  SessionCredentialService,
  type SessionCredentialChange,
  type SessionRole,
} from "./auth/Services/SessionCredentialService.ts";
import { respondToAuthError } from "./auth/http.ts";
import {
  cancelUnoVideoJob,
  completeUnoVideoUpload,
  createUnoVideoJob,
  createUnoVideoUpload,
  getUnoVideoDigest,
  getUnoVideoJob,
  packUnoVideoDigest,
} from "./unoVideoGateway.ts";
import { transcribeUnoAudio } from "./unoTranscription.ts";
import { perceiveUnoMultimodal } from "./unoPerceive.ts";
import { describeUnoScreen } from "./unoScreenDescribe.ts";
import { describeUnoVideo } from "./unoVideoDescribe.ts";

function isThreadDetailEvent(event: OrchestrationEvent): event is Extract<
  OrchestrationEvent,
  {
    type:
      | "thread.message-sent"
      | "thread.proposed-plan-upserted"
      | "thread.activity-appended"
      | "thread.turn-diff-completed"
      | "thread.reverted"
      | "thread.session-set";
  }
> {
  return (
    event.type === "thread.message-sent" ||
    event.type === "thread.proposed-plan-upserted" ||
    event.type === "thread.activity-appended" ||
    event.type === "thread.turn-diff-completed" ||
    event.type === "thread.reverted" ||
    event.type === "thread.session-set"
  );
}

const PROVIDER_STATUS_DEBOUNCE_MS = 200;

function toAuthAccessStreamEvent(
  change: BootstrapCredentialChange | SessionCredentialChange,
  revision: number,
  currentSessionId: AuthSessionId,
): AuthAccessStreamEvent {
  switch (change.type) {
    case "pairingLinkUpserted":
      return {
        version: 1,
        revision,
        type: "pairingLinkUpserted",
        payload: change.pairingLink,
      };
    case "pairingLinkRemoved":
      return {
        version: 1,
        revision,
        type: "pairingLinkRemoved",
        payload: { id: change.id },
      };
    case "clientUpserted":
      return {
        version: 1,
        revision,
        type: "clientUpserted",
        payload: {
          ...change.clientSession,
          current: change.clientSession.sessionId === currentSessionId,
        },
      };
    case "clientRemoved":
      return {
        version: 1,
        revision,
        type: "clientRemoved",
        payload: { sessionId: change.sessionId },
      };
  }
}

const makeWsRpcLayer = (
  currentSessionId: AuthSessionId,
  currentSessionRole: SessionRole,
  // Mobile-compat: коннект пришёл от апстримного клиента (query wsTicket) —
  // в отдаваемых конфигах транслируем литералы session-методов в апстримные.
  mobileCompat = false,
) =>
  WsMainRpcGroup.toLayer(
    Effect.gen(function* () {
      const linkRequests = yield* LinkRequestService;
      const projectionSnapshotQuery = yield* ProjectionSnapshotQuery;
      const threadSearch = yield* ThreadSearch;
      const threadGoal = yield* ThreadGoal;
      const orchestrationEngine = yield* OrchestrationEngineService;
      const checkpointDiffQuery = yield* CheckpointDiffQuery;
      const keybindings = yield* Keybindings;
      const open = yield* Open;
      const gitWorkflow = yield* GitWorkflowService;
      const vcsProvisioning = yield* VcsProvisioningService;
      const vcsStatusBroadcaster = yield* VcsStatusBroadcaster;
      const terminalManager = yield* TerminalManager;
      const providerRegistry = yield* ProviderRegistry;
      const pluginRegistry = yield* PluginRegistry;
      const config = yield* ServerConfig;
      const lifecycleEvents = yield* ServerLifecycleEvents;
      const browserBridge = yield* BrowserBridge;
      const serverBrowser = yield* ServerBrowser;
      const serverSettings = yield* ServerSettingsService;
      const textGeneration = yield* TextGeneration;
      const credentialsVault = yield* CredentialsVaultService;
      const projectSync = yield* ProjectSyncService;
      const startup = yield* ServerRuntimeStartup;
      const workspaceEntries = yield* WorkspaceEntries;
      const workspaceFileSystem = yield* WorkspaceFileSystem;
      const traceDiagnostics = yield* TraceDiagnostics.make;
      // Skills: the catalog ships in the UI's own dist (`<static>/skills`).
      const skillsCatalogDir = yield* (
        config.staticDir
          ? Effect.succeed(config.staticDir)
          : resolveStaticDir().pipe(Effect.orElseSucceed(() => undefined))
      ).pipe(Effect.map((dir) => (dir ? nodePath.join(dir, "skills") : undefined)));
      const skillsContext = serverSettings.getSettings.pipe(
        Effect.orElseSucceed(() => DEFAULT_SERVER_SETTINGS),
        Effect.map((settings) => ({
          settings,
          catalogDir: skillsCatalogDir,
          roots: skillTargetRoots(settings),
        })),
      );
      /** A project folder the person picked: absolute and there. */
      const skillsProjectDir = async (path: string | undefined): Promise<string> => {
        const dir = path?.trim();
        const stat =
          dir && nodePath.isAbsolute(dir) ? await fsPromises.stat(dir).catch(() => null) : null;
        if (!dir || !stat?.isDirectory()) throw new Error("Open a project first.");
        return dir;
      };
      const toSkillsError = (cause: unknown) =>
        new SkillsError({
          message: cause instanceof Error ? cause.message : "Couldn't change the skill.",
          cause,
        });
      const projectSetupScriptRunner = yield* ProjectSetupScriptRunner;
      const repositoryIdentityResolver = yield* RepositoryIdentityResolver;
      const serverEnvironment = yield* ServerEnvironment;
      const serverAuth = yield* ServerAuth;
      const sourceControlDiscovery = yield* SourceControlDiscoveryLayer.SourceControlDiscovery;
      const sourceControlRepositories = yield* SourceControlRepositoryService;
      const bootstrapCredentials = yield* BootstrapCredentialService;
      const sessions = yield* SessionCredentialService;
      const workspaceRegistry = yield* WorkspaceService;
      const unoCloud = yield* UnoCloudService;
      const unoComputer = yield* UnoComputerService;
      // Optional: test layers and older compositions run without it (answers "off").
      const economyPresence = Option.getOrUndefined(yield* Effect.serviceOption(EconomyPresence));
      const worktreeCleanup = Option.getOrUndefined(yield* Effect.serviceOption(WorktreeCleanup));
      const promptSuggestions = Option.getOrUndefined(
        yield* Effect.serviceOption(PromptSuggestionStore),
      );
      const worktreeCleanupUnavailable = Effect.fail(
        new UnoCloudRpcError({ message: "Chat copy cleanup isn't available on this computer." }),
      );
      // Opening a chat's terminal brings its cleaned-up copy back first.
      const prepareTerminal = (input: {
        readonly threadId: string;
        readonly cwd: string;
        readonly worktreePath?: string | null | undefined;
      }) => (worktreeCleanup === undefined ? Effect.void : worktreeCleanup.prepareTerminal(input));
      const files = yield* FilesService;
      const filesRecent = yield* FilesRecentService;
      const machineApps = yield* MachineAppsService;
      const appSdk = yield* AppSdkService;
      const planLimits = yield* PlanLimitsService;
      const planResume = yield* PlanResume;
      const inbox = yield* InboxService;
      const computerResources = yield* ComputerResourcesService;
      const harnessSetup = yield* HarnessSetup;
      const customHarness = yield* CustomHarnessService;
      const serverCommandId = (tag: string) =>
        CommandId.make(`server:${tag}:${crypto.randomUUID()}`);

      const panelThreadDeps = {
        registry: pluginRegistry,
        engine: orchestrationEngine,
        projections: projectionSnapshotQuery,
      };
      const sendPluginPanelToThread = makePanelThreadSender(panelThreadDeps);
      const resolvePluginPanelThread = makePanelThreadResolver(panelThreadDeps);

      const continueTransport = yield* ContinueTransport;
      const continueOnMachineDeps = {
        transport: continueTransport,
        transfers: makeContinueTransferStore({
          rootDir: nodePath.join(config.tempDir, "continue"),
        }),
        worktreesDir: config.worktreesDir,
        projections: projectionSnapshotQuery,
        engine: orchestrationEngine,
        getProviders: providerRegistry.getProviders,
        getMachineLabel: serverEnvironment.getDescriptor.pipe(
          Effect.map((descriptor) => descriptor.label),
        ),
        readEnvFile: (folder: string, name = ".env") =>
          workspaceFileSystem.readFile({ path: nodePath.join(folder, name) }).pipe(
            Effect.map((file) =>
              file.encoding === "utf8"
                ? file.content
                : Buffer.from(file.content, "base64").toString("utf8"),
            ),
            Effect.catch(() => Effect.succeed(null)),
          ),
        writeEnvFile: (folder: string, text: string, name = ".env") =>
          workspaceFileSystem
            .writeFile({ cwd: folder, relativePath: name, contents: text, encoding: "utf8" })
            .pipe(Effect.asVoid),
        listEnvFiles: (folder: string) =>
          Effect.promise(() =>
            fsPromises
              .readdir(folder)
              .then((names) => names.filter(isCarriedEnvFileName))
              .catch(() => []),
          ),
        readPage: (attachmentId: string) =>
          Effect.promise(async () => {
            const filePath = resolveAttachmentRelativePath({
              attachmentsDir: config.attachmentsDir,
              relativePath: `${attachmentId}.html`,
            });
            return filePath === null
              ? null
              : fsPromises.readFile(filePath, "utf8").catch(() => null);
          }),
        storePage: (input: { readonly threadId: ThreadId; readonly html: string }) =>
          Effect.tryPromise({
            try: () => storePage({ attachmentsDir: config.attachmentsDir, ...input }),
            catch: (cause) =>
              new StorePageError({
                message: cause instanceof Error ? cause.message : String(cause),
              }),
          }),
        cloneRepository: (input: {
          readonly remoteUrl: string;
          readonly destinationPath: string;
        }) => sourceControlRepositories.cloneRepository(input),
        directoryExists: (path: string) =>
          Effect.tryPromise(() => fsPromises.stat(path)).pipe(
            Effect.map((stats) => stats.isDirectory()),
            Effect.catch(() => Effect.succeed(false)),
          ),
        makeDirectory: (path: string) =>
          Effect.tryPromise(() => fsPromises.mkdir(path, { recursive: true })).pipe(Effect.asVoid),
        expandPath: expandHomePath,
      };
      const threadContinueInspect = makeThreadContinueInspect(continueOnMachineDeps);
      const threadContinueSnapshot = makeThreadContinueSnapshot(continueOnMachineDeps);
      const threadContinueReadChunk = makeThreadContinueReadChunk(continueOnMachineDeps);
      const threadContinueWriteChunk = makeThreadContinueWriteChunk(continueOnMachineDeps);
      const threadContinueLand = makeThreadContinueLand(continueOnMachineDeps);
      const threadContinueDiscard = makeThreadContinueDiscard(continueOnMachineDeps);
      const threadContinueComplete = makeThreadContinueComplete(continueOnMachineDeps);

      const loadAuthAccessSnapshot = () =>
        Effect.all({
          pairingLinks: serverAuth.listPairingLinks().pipe(Effect.orDie),
          clientSessions: serverAuth.listClientSessions(currentSessionId).pipe(Effect.orDie),
        });

      const appendSetupScriptActivity = (input: {
        readonly threadId: ThreadId;
        readonly kind: "setup-script.requested" | "setup-script.started" | "setup-script.failed";
        readonly summary: string;
        readonly createdAt: string;
        readonly payload: Record<string, unknown>;
        readonly tone: "info" | "error";
      }) =>
        orchestrationEngine.dispatch({
          type: "thread.activity.append",
          commandId: serverCommandId("setup-script-activity"),
          threadId: input.threadId,
          activity: {
            id: EventId.make(crypto.randomUUID()),
            tone: input.tone,
            kind: input.kind,
            summary: input.summary,
            payload: input.payload,
            turnId: null,
            createdAt: input.createdAt,
          },
          createdAt: input.createdAt,
        });

      const toDispatchCommandError = (cause: unknown, fallbackMessage: string) =>
        Schema.is(OrchestrationDispatchCommandError)(cause)
          ? cause
          : new OrchestrationDispatchCommandError({
              message: cause instanceof Error ? cause.message : fallbackMessage,
              cause,
            });

      const toBootstrapDispatchCommandCauseError = (cause: Cause.Cause<unknown>) => {
        const error = Cause.squash(cause);
        return Schema.is(OrchestrationDispatchCommandError)(error)
          ? error
          : new OrchestrationDispatchCommandError({
              message:
                error instanceof Error ? error.message : "Failed to bootstrap thread turn start.",
              cause,
            });
      };

      const enrichProjectEvent = (
        event: OrchestrationEvent,
      ): Effect.Effect<OrchestrationEvent, never, never> => {
        switch (event.type) {
          case "project.created":
            return repositoryIdentityResolver.resolve(event.payload.workspaceRoot).pipe(
              Effect.map((repositoryIdentity) => ({
                ...event,
                payload: {
                  ...event.payload,
                  repositoryIdentity,
                },
              })),
            );
          case "project.meta-updated":
            return Effect.gen(function* () {
              const workspaceRoot =
                event.payload.workspaceRoot ??
                Option.match(
                  yield* projectionSnapshotQuery.getProjectShellById(event.payload.projectId),
                  {
                    onNone: () => null,
                    onSome: (project) => project.workspaceRoot,
                  },
                ) ??
                null;
              if (workspaceRoot === null) {
                return event;
              }

              const repositoryIdentity = yield* repositoryIdentityResolver.resolve(workspaceRoot);
              return {
                ...event,
                payload: {
                  ...event.payload,
                  repositoryIdentity,
                },
              } satisfies OrchestrationEvent;
            }).pipe(Effect.catch(() => Effect.succeed(event)));
          default:
            return Effect.succeed(event);
        }
      };

      const enrichOrchestrationEvents = (events: ReadonlyArray<OrchestrationEvent>) =>
        Effect.forEach(events, enrichProjectEvent, { concurrency: 4 });

      const toShellStreamEvent = (
        event: OrchestrationEvent,
      ): Effect.Effect<Option.Option<OrchestrationShellStreamEvent>, never, never> => {
        switch (event.type) {
          case "project.created":
          case "project.meta-updated":
          case "project.computer-set":
            return projectionSnapshotQuery.getProjectShellById(event.payload.projectId).pipe(
              Effect.map((project) =>
                Option.map(project, (nextProject) => ({
                  kind: "project-upserted" as const,
                  sequence: event.sequence,
                  project: nextProject,
                })),
              ),
              Effect.catch(() => Effect.succeed(Option.none())),
            );
          case "project.deleted":
            return Effect.succeed(
              Option.some({
                kind: "project-removed" as const,
                sequence: event.sequence,
                projectId: event.payload.projectId,
              }),
            );
          case "thread.deleted":
            return Effect.succeed(
              Option.some({
                kind: "thread-removed" as const,
                sequence: event.sequence,
                threadId: event.payload.threadId,
              }),
            );
          default:
            if (event.aggregateKind !== "thread") {
              return Effect.succeed(Option.none());
            }
            return projectionSnapshotQuery
              .getThreadShellById(ThreadId.make(event.aggregateId))
              .pipe(
                Effect.map((thread) =>
                  Option.map(thread, (nextThread) => ({
                    kind: "thread-upserted" as const,
                    sequence: event.sequence,
                    thread: nextThread,
                  })),
                ),
                Effect.catch(() => Effect.succeed(Option.none())),
              );
        }
      };

      /**
       * A chat without a project gets a folder of its own when it starts. A
       * folder that can't be made never stops the message: the chat works in
       * `~/chats` itself.
       */
      const noProjectChatFolder = (input: {
        readonly projectId: ProjectId;
        readonly threadId: ThreadId;
        readonly text: string;
      }): Effect.Effect<string | null> =>
        projectionSnapshotQuery.getProjectShellById(input.projectId).pipe(
          Effect.flatMap((project) =>
            Option.isSome(project) && isNoProjectRoot(project.value.workspaceRoot, os.homedir())
              ? Effect.tryPromise(() =>
                  claimChatFolder({
                    root: project.value.workspaceRoot,
                    threadId: input.threadId,
                    text: input.text,
                  }),
                )
              : Effect.succeed(null),
          ),
          Effect.catch((error) =>
            Effect.logWarning("a chat without a project got no folder of its own", {
              threadId: input.threadId,
              detail: String(error),
            }).pipe(Effect.as(null)),
          ),
        );

      const dispatchBootstrapTurnStart = (
        command: Extract<OrchestrationCommand, { type: "thread.turn.start" }>,
      ): Effect.Effect<{ readonly sequence: number }, OrchestrationDispatchCommandError> =>
        Effect.gen(function* () {
          const bootstrap = command.bootstrap;
          const { bootstrap: _bootstrap, ...finalTurnStartCommand } = command;
          let createdThread = false;
          let targetProjectId = bootstrap?.createThread?.projectId;
          let targetProjectCwd = bootstrap?.prepareWorktree?.projectCwd;
          let targetWorktreePath = bootstrap?.createThread?.worktreePath ?? null;

          const cleanupCreatedThread = () =>
            createdThread
              ? orchestrationEngine
                  .dispatch({
                    type: "thread.delete",
                    commandId: serverCommandId("bootstrap-thread-delete"),
                    threadId: command.threadId,
                  })
                  .pipe(Effect.ignoreCause({ log: true }))
              : Effect.void;

          const recordSetupScriptLaunchFailure = (input: {
            readonly error: unknown;
            readonly requestedAt: string;
            readonly worktreePath: string;
          }) => {
            const detail =
              input.error instanceof Error ? input.error.message : "Unknown setup failure.";
            return appendSetupScriptActivity({
              threadId: command.threadId,
              kind: "setup-script.failed",
              summary: "Setup script failed to start",
              createdAt: input.requestedAt,
              payload: {
                detail,
                worktreePath: input.worktreePath,
              },
              tone: "error",
            }).pipe(
              Effect.ignoreCause({ log: false }),
              Effect.flatMap(() =>
                Effect.logWarning("bootstrap turn start failed to launch setup script", {
                  threadId: command.threadId,
                  worktreePath: input.worktreePath,
                  detail,
                }),
              ),
            );
          };

          const recordSetupScriptStarted = (input: {
            readonly requestedAt: string;
            readonly worktreePath: string;
            readonly scriptId: string;
            readonly scriptName: string;
            readonly terminalId: string;
          }) => {
            const payload = {
              scriptId: input.scriptId,
              scriptName: input.scriptName,
              terminalId: input.terminalId,
              worktreePath: input.worktreePath,
            };
            return Effect.all([
              appendSetupScriptActivity({
                threadId: command.threadId,
                kind: "setup-script.requested",
                summary: "Starting setup script",
                createdAt: input.requestedAt,
                payload,
                tone: "info",
              }),
              appendSetupScriptActivity({
                threadId: command.threadId,
                kind: "setup-script.started",
                summary: "Setup script started",
                createdAt: new Date().toISOString(),
                payload,
                tone: "info",
              }),
            ]).pipe(
              Effect.asVoid,
              Effect.catch((error) =>
                Effect.logWarning(
                  "bootstrap turn start launched setup script but failed to record setup activity",
                  {
                    threadId: command.threadId,
                    worktreePath: input.worktreePath,
                    scriptId: input.scriptId,
                    terminalId: input.terminalId,
                    detail: error.message,
                  },
                ),
              ),
            );
          };

          const runSetupProgram = () =>
            bootstrap?.runSetupScript && targetWorktreePath
              ? (() => {
                  const worktreePath = targetWorktreePath;
                  const requestedAt = new Date().toISOString();
                  return projectSetupScriptRunner
                    .runForThread({
                      threadId: command.threadId,
                      ...(targetProjectId ? { projectId: targetProjectId } : {}),
                      ...(targetProjectCwd ? { projectCwd: targetProjectCwd } : {}),
                      worktreePath,
                    })
                    .pipe(
                      Effect.matchEffect({
                        onFailure: (error) =>
                          recordSetupScriptLaunchFailure({
                            error,
                            requestedAt,
                            worktreePath,
                          }),
                        onSuccess: (setupResult) => {
                          if (setupResult.status !== "started") {
                            return Effect.void;
                          }
                          return recordSetupScriptStarted({
                            requestedAt,
                            worktreePath,
                            scriptId: setupResult.scriptId,
                            scriptName: setupResult.scriptName,
                            terminalId: setupResult.terminalId,
                          });
                        },
                      }),
                    );
                })()
              : Effect.void;

          const bootstrapProgram = Effect.gen(function* () {
            if (bootstrap?.createThread) {
              // A stale/persisted client draft can re-send bootstrap.createThread
              // with a thread id that was already created (the composer draft
              // pins its server thread id and survives reloads). Treat an
              // already-existing thread as a benign no-op and proceed to the
              // turn instead of aborting the whole send with a hard
              // "already exists" invariant failure the user sees as an error.
              const alreadyExists = yield* projectionSnapshotQuery
                .getThreadShellById(command.threadId)
                .pipe(
                  Effect.map(Option.isSome),
                  Effect.catch(() => Effect.succeed(false)),
                );
              if (alreadyExists) {
                yield* Effect.logWarning(
                  "bootstrap turn start reused an existing thread id; skipping thread.create",
                  { threadId: command.threadId },
                );
              } else {
                const worktreePath =
                  bootstrap.createThread.worktreePath ??
                  (yield* noProjectChatFolder({
                    projectId: bootstrap.createThread.projectId,
                    threadId: command.threadId,
                    text: command.message.text,
                  }));
                yield* orchestrationEngine.dispatch({
                  type: "thread.create",
                  commandId: serverCommandId("bootstrap-thread-create"),
                  threadId: command.threadId,
                  projectId: bootstrap.createThread.projectId,
                  title: bootstrap.createThread.title,
                  modelSelection: bootstrap.createThread.modelSelection,
                  runtimeMode: bootstrap.createThread.runtimeMode,
                  interactionMode: bootstrap.createThread.interactionMode,
                  branch: bootstrap.createThread.branch,
                  worktreePath,
                  createdAt: bootstrap.createThread.createdAt,
                });
                createdThread = true;
              }
            }

            if (bootstrap?.prepareWorktree) {
              const worktree = yield* gitWorkflow.createWorktree({
                cwd: bootstrap.prepareWorktree.projectCwd,
                refName: bootstrap.prepareWorktree.baseBranch,
                newRefName: bootstrap.prepareWorktree.branch,
                path: null,
              });
              targetWorktreePath = worktree.worktree.path;
              yield* orchestrationEngine.dispatch({
                type: "thread.meta.update",
                commandId: serverCommandId("bootstrap-thread-meta-update"),
                threadId: command.threadId,
                branch: worktree.worktree.refName,
                worktreePath: targetWorktreePath,
              });
              yield* refreshGitStatus(targetWorktreePath);
            }

            yield* runSetupProgram();

            return yield* orchestrationEngine.dispatch(finalTurnStartCommand);
          });

          return yield* bootstrapProgram.pipe(
            Effect.catchCause((cause) => {
              const dispatchError = toBootstrapDispatchCommandCauseError(cause);
              if (Cause.hasInterruptsOnly(cause)) {
                return Effect.fail(dispatchError);
              }
              return cleanupCreatedThread().pipe(Effect.flatMap(() => Effect.fail(dispatchError)));
            }),
          );
        });

      const dispatchNormalizedCommand = (
        normalizedCommand: OrchestrationCommand,
      ): Effect.Effect<{ readonly sequence: number }, OrchestrationDispatchCommandError> => {
        const dispatchEffect =
          normalizedCommand.type === "thread.turn.start" && normalizedCommand.bootstrap
            ? dispatchBootstrapTurnStart(normalizedCommand)
            : orchestrationEngine
                .dispatch(normalizedCommand)
                .pipe(
                  Effect.mapError((cause) =>
                    toDispatchCommandError(cause, "Failed to dispatch orchestration command"),
                  ),
                );

        return startup
          .enqueueCommand(dispatchEffect)
          .pipe(
            Effect.mapError((cause) =>
              toDispatchCommandError(cause, "Failed to dispatch orchestration command"),
            ),
          );
      };

      const loadServerConfig = Effect.gen(function* () {
        const keybindingsConfig = yield* keybindings.loadConfigState;
        const providers = yield* providerRegistry.getProviders;
        const settings = redactServerSettingsForClient(yield* serverSettings.getSettings);
        const environment = yield* serverEnvironment.getDescriptor;
        const rawAuth = yield* serverAuth.getDescriptor();
        const auth = mobileCompat ? translateAuthDescriptorForUpstream(rawAuth) : rawAuth;

        return {
          environment,
          auth,
          cwd: config.cwd,
          keybindingsConfigPath: config.keybindingsConfigPath,
          keybindings: keybindingsConfig.keybindings,
          issues: keybindingsConfig.issues,
          providers,
          availableEditors: resolveAvailableEditors(),
          observability: {
            logsDirectoryPath: config.logsDir,
            localTracingEnabled: true,
            ...(config.otlpTracesUrl !== undefined ? { otlpTracesUrl: config.otlpTracesUrl } : {}),
            otlpTracesEnabled: config.otlpTracesUrl !== undefined,
            ...(config.otlpMetricsUrl !== undefined
              ? { otlpMetricsUrl: config.otlpMetricsUrl }
              : {}),
            otlpMetricsEnabled: config.otlpMetricsUrl !== undefined,
          },
          settings,
        };
      });

      // Personal AI: ключ — тот же, что у пополнения (ключ аккаунта или шлюза;
      // бэкенд пускает оба). Ошибки — человеческим текстом для тоста.
      const personalAiKey = serverSettings.getSettings.pipe(
        Effect.map((settings) => settings.uno.apiKey.trim()),
        Effect.orElseSucceed(() => ""),
      );
      const toPersonalAiError = (cause: unknown) =>
        new PersonalAiRpcError({
          message: cause instanceof Error ? cause.message : String(cause),
          ...(cause instanceof PersonalAiRequestError && cause.code ? { code: cause.code } : {}),
        });
      const listPersonalAi = () =>
        Effect.flatMap(personalAiKey, (key) =>
          Effect.tryPromise({ try: () => fetchPersonalAiModels(key), catch: toPersonalAiError }),
        );
      const personalAiDo = (modelId: string, action: "start" | "stop") =>
        Effect.flatMap(personalAiKey, (key) =>
          Effect.tryPromise({
            try: () => personalAiAction(key, modelId, action),
            catch: toPersonalAiError,
          }),
        );

      const createUnoLlmTopUpAction = (input: { readonly amount?: number | undefined }) =>
        Effect.gen(function* () {
          const amount =
            typeof input.amount === "number" && Number.isFinite(input.amount) && input.amount > 0
              ? input.amount
              : 10;
          const settings = yield* serverSettings.getSettings.pipe(
            Effect.mapError(
              () =>
                new UnoBillingRpcError({
                  message: "Unable to read Uno billing settings.",
                }),
            ),
          );
          const apiKey = settings.uno.apiKey.trim();
          if (apiKey.length === 0) {
            return yield* new UnoBillingRpcError({
              message: "Connect your Uno account before topping up.",
            });
          }
          const apiBaseUrl = UNO_GATEWAY_BASE_URL.replace(/\/v1\/?$/, "");
          const authHeaders = {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          };
          const buyResponse = yield* Effect.tryPromise({
            try: () =>
              fetch(`${apiBaseUrl}/llm/credits/buy`, {
                method: "POST",
                headers: authHeaders,
                body: JSON.stringify({ amount }),
              }),
            catch: (cause) =>
              new UnoBillingRpcError({
                message: cause instanceof Error ? cause.message : String(cause),
              }),
          });
          if (buyResponse.ok) {
            const body = (yield* Effect.tryPromise({
              try: () => buyResponse.json(),
              catch: () => new UnoBillingRpcError({ message: "Uno top-up response was invalid." }),
            })) as {
              readonly llm_balance?: unknown;
              readonly charged_from_balance?: unknown;
            };
            return {
              kind: "credits_bought" as const,
              llmBalance: typeof body.llm_balance === "number" ? body.llm_balance : 0,
              chargedFromBalance:
                typeof body.charged_from_balance === "number" ? body.charged_from_balance : amount,
            };
          }
          // 402: not enough on the balance, or (one wallet) the AI wallet is
          // gone — `{"error":{"code":"one_wallet"}}`. Either way: a payment link.
          if (buyResponse.status !== 402) {
            const detail = yield* Effect.promise(() =>
              buyResponse.text().catch(() => `HTTP ${buyResponse.status}`),
            );
            return yield* new UnoBillingRpcError({
              message: detail || `Uno top-up failed with HTTP ${buyResponse.status}.`,
            });
          }
          const linkResponse = yield* Effect.tryPromise({
            try: () =>
              fetch(`${apiBaseUrl}/pay/create-link`, {
                method: "POST",
                headers: authHeaders,
                body: JSON.stringify({ amount }),
              }),
            catch: (cause) =>
              new UnoBillingRpcError({
                message: cause instanceof Error ? cause.message : String(cause),
              }),
          });
          if (!linkResponse.ok) {
            const detail = yield* Effect.promise(() =>
              linkResponse.text().catch(() => `HTTP ${linkResponse.status}`),
            );
            return yield* new UnoBillingRpcError({
              message:
                detail || `Uno payment link creation failed with HTTP ${linkResponse.status}.`,
            });
          }
          const body = (yield* Effect.tryPromise({
            try: () => linkResponse.json(),
            catch: () =>
              new UnoBillingRpcError({ message: "Uno payment link response was invalid." }),
          })) as { readonly payment_url?: unknown; readonly amount?: unknown };
          if (typeof body.payment_url !== "string" || body.payment_url.length === 0) {
            return yield* new UnoBillingRpcError({
              message: "Uno payment link response did not include a payment URL.",
            });
          }
          return {
            kind: "payment_link" as const,
            paymentUrl: body.payment_url,
            amount: typeof body.amount === "number" ? body.amount : amount,
          };
        });

      const refreshGitStatus = (cwd: string) =>
        vcsStatusBroadcaster
          .refreshStatus(cwd)
          .pipe(Effect.ignoreCause({ log: true }), Effect.forkDetach, Effect.asVoid);

      const readInstructionLayers = (input: {
        readonly environmentId: string;
        readonly projectPath?: string | undefined;
      }) =>
        Effect.gen(function* () {
          const workspaceText = yield* workspaceRegistry.getInstructionText({
            scope: WORKSPACE_INSTRUCTIONS_SCOPE,
          });
          const machineText = yield* workspaceRegistry.getInstructionText({
            scope: input.environmentId,
          });
          const repositoryText = input.projectPath
            ? yield* Effect.promise(() => readRepositoryInstructions(input.projectPath ?? "")).pipe(
                Effect.orElseSucceed(() => ""),
              )
            : "";
          return { repository: repositoryText, workspace: workspaceText, machine: machineText };
        });

      const getWorkspaceInstructions = (input: {
        readonly environmentId: EnvironmentIdType;
        readonly projectPath?: string | undefined;
      }) =>
        Effect.gen(function* () {
          const layers = yield* readInstructionLayers(input);
          return {
            environmentId: input.environmentId,
            layers: [
              {
                kind: "repository" as const,
                text: layers.repository,
                editable: false,
                source: input.projectPath ? "AGENTS.md from git" : "no project selected",
              },
              {
                kind: "workspace" as const,
                text: layers.workspace,
                editable: true,
                source: "workspace manifest",
              },
              {
                kind: "machine" as const,
                text: layers.machine,
                editable: true,
                source: "this machine — overrides the workspace",
              },
            ],
            merged: mergeInstructionLayers(layers),
          };
        });

      const applyWorkspaceInstructions = (input: {
        readonly environmentId: EnvironmentIdType;
        readonly projectPath: string;
      }) =>
        Effect.gen(function* () {
          const layers = yield* readInstructionLayers(input);
          const result = yield* Effect.tryPromise({
            try: () =>
              writeInstructionFiles({
                projectPath: input.projectPath,
                layers,
                createPointerIfMissing: true,
              }),
            catch: (cause) =>
              new WorkspaceRpcError({
                message:
                  cause instanceof Error
                    ? `Unable to write ${GENERATED_INSTRUCTIONS_RELATIVE_PATH}: ${cause.message}`
                    : `Unable to write ${GENERATED_INSTRUCTIONS_RELATIVE_PATH}.`,
              }),
          });
          return result;
        });

      return WsMainRpcGroup.of({
        [ORCHESTRATION_WS_METHODS.dispatchCommand]: (command) =>
          observeRpcEffect(
            ORCHESTRATION_WS_METHODS.dispatchCommand,
            Effect.gen(function* () {
              const needsVideoMaterialization =
                command.type === "thread.turn.start" &&
                command.message.attachments.some(
                  (attachment) => attachment.type === "video_digest",
                );
              const unoApiKey = needsVideoMaterialization
                ? yield* serverSettings.getSettings.pipe(
                    Effect.map((settings) => settings.uno.apiKey),
                    Effect.catch(() => Effect.succeed("")),
                  )
                : null;
              const normalizedCommand = yield* normalizeDispatchCommand(command, { unoApiKey });
              const shouldStopSessionAfterArchive =
                normalizedCommand.type === "thread.archive"
                  ? yield* projectionSnapshotQuery
                      .getThreadShellById(normalizedCommand.threadId)
                      .pipe(
                        Effect.map(
                          Option.match({
                            onNone: () => false,
                            onSome: (thread) =>
                              thread.session !== null && thread.session.status !== "stopped",
                          }),
                        ),
                        Effect.catch(() => Effect.succeed(false)),
                      )
                  : false;
              const result = yield* dispatchNormalizedCommand(normalizedCommand);
              if (normalizedCommand.type === "thread.archive") {
                if (shouldStopSessionAfterArchive) {
                  yield* Effect.gen(function* () {
                    const stopCommand = yield* normalizeDispatchCommand({
                      type: "thread.session.stop",
                      commandId: CommandId.make(
                        `session-stop-for-archive:${normalizedCommand.commandId}`,
                      ),
                      threadId: normalizedCommand.threadId,
                      createdAt: new Date().toISOString(),
                    });

                    yield* dispatchNormalizedCommand(stopCommand);
                  }).pipe(
                    Effect.catchCause((cause) =>
                      Effect.logWarning("failed to stop provider session during archive", {
                        threadId: normalizedCommand.threadId,
                        cause,
                      }),
                    ),
                  );
                }

                yield* terminalManager.close({ threadId: normalizedCommand.threadId }).pipe(
                  Effect.catch((error) =>
                    Effect.logWarning("failed to close thread terminals after archive", {
                      threadId: normalizedCommand.threadId,
                      error: error.message,
                    }),
                  ),
                );
              }
              return result;
            }).pipe(
              Effect.mapError((cause) =>
                Schema.is(OrchestrationDispatchCommandError)(cause)
                  ? cause
                  : new OrchestrationDispatchCommandError({
                      message: "Failed to dispatch orchestration command",
                      cause,
                    }),
              ),
            ),
            { "rpc.aggregate": "orchestration" },
          ),
        [ORCHESTRATION_WS_METHODS.getTurnDiff]: (input) =>
          observeRpcEffect(
            ORCHESTRATION_WS_METHODS.getTurnDiff,
            checkpointDiffQuery.getTurnDiff(input).pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestrationGetTurnDiffError({
                    message: "Failed to load turn diff",
                    cause,
                  }),
              ),
            ),
            { "rpc.aggregate": "orchestration" },
          ),
        [ORCHESTRATION_WS_METHODS.getFullThreadDiff]: (input) =>
          observeRpcEffect(
            ORCHESTRATION_WS_METHODS.getFullThreadDiff,
            checkpointDiffQuery.getFullThreadDiff(input).pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestrationGetFullThreadDiffError({
                    message: "Failed to load full thread diff",
                    cause,
                  }),
              ),
            ),
            { "rpc.aggregate": "orchestration" },
          ),
        [ORCHESTRATION_WS_METHODS.regenerateThreadTitle]: (input) =>
          observeRpcEffect(
            ORCHESTRATION_WS_METHODS.regenerateThreadTitle,
            Effect.gen(function* () {
              const thread = yield* projectionSnapshotQuery.getThreadDetailById(input.threadId);
              if (Option.isNone(thread)) {
                return yield* new OrchestrationRegenerateThreadTitleError({
                  message: "This chat is gone.",
                });
              }
              const source = threadTitleSource(thread.value.messages);
              if (source === null) {
                return yield* new OrchestrationRegenerateThreadTitleError({
                  message: "Nothing to name yet: this chat has no messages.",
                });
              }
              const project = yield* projectionSnapshotQuery.getProjectShellById(
                thread.value.projectId,
              );
              const { textGenerationModelSelection: modelSelection } =
                yield* serverSettings.getSettings;
              const generated = yield* textGeneration.generateThreadTitle({
                cwd:
                  thread.value.worktreePath ??
                  Option.getOrUndefined(project)?.workspaceRoot ??
                  config.cwd,
                message: source,
                modelSelection,
              });
              yield* orchestrationEngine.dispatch({
                type: "thread.meta.update",
                commandId: serverCommandId("thread-title-regenerate"),
                threadId: input.threadId,
                title: generated.title,
              });
              return { title: generated.title };
            }).pipe(
              Effect.mapError((cause) =>
                Schema.is(OrchestrationRegenerateThreadTitleError)(cause)
                  ? cause
                  : new OrchestrationRegenerateThreadTitleError({
                      message: "Couldn't make a new title. Try again.",
                      cause,
                    }),
              ),
            ),
            { "rpc.aggregate": "orchestration" },
          ),
        [ORCHESTRATION_WS_METHODS.searchThreads]: (input) =>
          observeRpcEffect(
            ORCHESTRATION_WS_METHODS.searchThreads,
            threadSearch.search(input).pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestrationSearchThreadsError({
                    message: "Search failed. Try again.",
                    cause,
                  }),
              ),
            ),
            { "rpc.aggregate": "orchestration" },
          ),
        [ORCHESTRATION_WS_METHODS.findInThread]: (input) =>
          observeRpcEffect(
            ORCHESTRATION_WS_METHODS.findInThread,
            threadSearch.findInThread(input).pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestrationFindInThreadError({
                    message: "Search failed. Try again.",
                    cause,
                  }),
              ),
            ),
            { "rpc.aggregate": "orchestration" },
          ),
        [ORCHESTRATION_WS_METHODS.setThreadGoal]: (input) =>
          observeRpcEffect(
            ORCHESTRATION_WS_METHODS.setThreadGoal,
            threadGoal
              .set(input)
              .pipe(
                Effect.mapError(
                  (refused) => new OrchestrationThreadGoalError({ message: refused.message }),
                ),
              ),
            { "rpc.aggregate": "orchestration" },
          ),
        [ORCHESTRATION_WS_METHODS.stopThreadGoal]: (input) =>
          observeRpcEffect(
            ORCHESTRATION_WS_METHODS.stopThreadGoal,
            threadGoal.stop(input.threadId),
            { "rpc.aggregate": "orchestration" },
          ),
        [ORCHESTRATION_WS_METHODS.getThreadTranscript]: (input) =>
          observeRpcEffect(
            ORCHESTRATION_WS_METHODS.getThreadTranscript,
            projectionSnapshotQuery.getThreadDetailById(input.threadId).pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestrationGetThreadTranscriptError({
                    message: "Couldn't read that chat.",
                    cause,
                  }),
              ),
              Effect.flatMap((thread) =>
                Option.isNone(thread)
                  ? Effect.fail(
                      new OrchestrationGetThreadTranscriptError({ message: "This chat is gone." }),
                    )
                  : Effect.succeed({
                      title: thread.value.title,
                      markdown: buildThreadTranscript(thread.value),
                    }),
              ),
            ),
            { "rpc.aggregate": "orchestration" },
          ),
        [ORCHESTRATION_WS_METHODS.replayEvents]: (input) =>
          observeRpcEffect(
            ORCHESTRATION_WS_METHODS.replayEvents,
            Stream.runCollect(
              orchestrationEngine.readEvents(
                clamp(input.fromSequenceExclusive, {
                  maximum: Number.MAX_SAFE_INTEGER,
                  minimum: 0,
                }),
              ),
            ).pipe(
              Effect.map((events) => Array.from(events)),
              Effect.flatMap(enrichOrchestrationEvents),
              Effect.mapError(
                (cause) =>
                  new OrchestrationReplayEventsError({
                    message: "Failed to replay orchestration events",
                    cause,
                  }),
              ),
            ),
            { "rpc.aggregate": "orchestration" },
          ),
        [ORCHESTRATION_WS_METHODS.subscribeShell]: (input) =>
          observeRpcStreamEffect(
            ORCHESTRATION_WS_METHODS.subscribeShell,
            Effect.succeed(
              Stream.unwrap(
                Effect.gen(function* () {
                  // Live first, then history: nothing committed in between is lost.
                  const live = yield* subscribeNow(orchestrationEngine.streamDomainEvents);
                  const toShellItems = (afterSequence: number) =>
                    liveAfter(live, afterSequence).pipe(
                      Stream.mapEffect(toShellStreamEvent),
                      Stream.flatMap((event) =>
                        Option.isSome(event) ? Stream.succeed(event.value) : Stream.empty,
                      ),
                    );

                  const plan =
                    input.fromSequenceExclusive === undefined
                      ? ({ kind: "snapshot", reason: "no-cursor" } as const)
                      : yield* projectionSnapshotQuery.getSnapshotSequence().pipe(
                          Effect.flatMap(({ snapshotSequence }) =>
                            planShellResume({
                              cursor: input.fromSequenceExclusive,
                              currentSequence: snapshotSequence,
                              readEvents: (cursor, limit) =>
                                Stream.runCollect(
                                  orchestrationEngine.readEvents(cursor, { limit }),
                                ).pipe(Effect.map((events) => Array.from(events))),
                              toShellEvent: toShellStreamEvent,
                            }),
                          ),
                          Effect.tapError((cause) =>
                            Effect.logWarning("orchestration shell resume failed", { cause }),
                          ),
                          // A failed resume is never fatal: a snapshot always works.
                          Effect.orElseSucceed(
                            () => ({ kind: "snapshot", reason: "gap-too-large" }) as const,
                          ),
                        );

                  if (plan.kind === "replay") {
                    return Stream.concat(
                      Stream.fromIterable<OrchestrationShellStreamItem>([
                        ...plan.items,
                        { kind: "resumed", sequence: plan.lastSequence },
                      ]),
                      toShellItems(plan.lastSequence),
                    );
                  }

                  const snapshot = yield* projectionSnapshotQuery.getShellSnapshot().pipe(
                    Effect.tapError((cause) =>
                      Effect.logError("orchestration shell snapshot load failed", { cause }),
                    ),
                    Effect.mapError(
                      (cause) =>
                        new OrchestrationGetSnapshotError({
                          message: "Failed to load orchestration shell snapshot",
                          cause,
                        }),
                    ),
                  );

                  return Stream.concat(
                    Stream.succeed<OrchestrationShellStreamItem>({
                      kind: "snapshot" as const,
                      snapshot,
                    }),
                    toShellItems(snapshot.snapshotSequence),
                  );
                }),
              ),
            ),
            { "rpc.aggregate": "orchestration" },
          ),
        [ORCHESTRATION_WS_METHODS.subscribeThread]: (input) =>
          observeRpcStreamEffect(
            ORCHESTRATION_WS_METHODS.subscribeThread,
            Effect.succeed(
              Stream.unwrap(
                Effect.gen(function* () {
                  const live = yield* subscribeNow(orchestrationEngine.streamDomainEvents);
                  const toThreadItems = (afterSequence: number) =>
                    liveAfter(live, afterSequence).pipe(
                      Stream.filter(
                        (event) =>
                          event.aggregateKind === "thread" &&
                          event.aggregateId === input.threadId &&
                          isThreadDetailEvent(event),
                      ),
                      Stream.map(
                        (event): OrchestrationThreadStreamItem => ({
                          kind: "event" as const,
                          event,
                        }),
                      ),
                    );

                  const plan =
                    input.fromSequenceExclusive === undefined
                      ? ({ kind: "snapshot", reason: "no-cursor" } as const)
                      : yield* projectionSnapshotQuery.getSnapshotSequence().pipe(
                          Effect.flatMap(({ snapshotSequence }) =>
                            planThreadResume({
                              threadId: input.threadId,
                              cursor: input.fromSequenceExclusive,
                              currentSequence: snapshotSequence,
                              threadExists: projectionSnapshotQuery
                                .getThreadShellById(input.threadId)
                                .pipe(Effect.map(Option.isSome)),
                              readThreadEvents: (cursor, limit) =>
                                Stream.runCollect(
                                  orchestrationEngine.readEvents(cursor, {
                                    limit,
                                    aggregate: { kind: "thread", id: input.threadId },
                                  }),
                                ).pipe(Effect.map((events) => Array.from(events))),
                              isDetailEvent: isThreadDetailEvent,
                            }),
                          ),
                          Effect.tapError((cause) =>
                            Effect.logWarning("orchestration thread resume failed", {
                              cause,
                              threadId: input.threadId,
                            }),
                          ),
                          Effect.orElseSucceed(
                            () => ({ kind: "snapshot", reason: "gap-too-large" }) as const,
                          ),
                        );

                  if (plan.kind === "replay") {
                    return Stream.concat(
                      Stream.fromIterable<OrchestrationThreadStreamItem>([
                        ...plan.items.map((event) => ({ kind: "event" as const, event })),
                        { kind: "resumed", sequence: plan.lastSequence },
                      ]),
                      toThreadItems(plan.lastSequence),
                    );
                  }

                  const readThreadDetail = projectionSnapshotQuery
                    .getThreadDetailById(input.threadId)
                    .pipe(
                      Effect.mapError(
                        (cause) =>
                          new OrchestrationGetSnapshotError({
                            message: `Failed to load thread ${input.threadId}`,
                            cause,
                          }),
                      ),
                    );
                  const readSnapshotSequence = projectionSnapshotQuery.getSnapshotSequence().pipe(
                    Effect.map(({ snapshotSequence }) => snapshotSequence),
                    Effect.mapError(
                      (cause) =>
                        new OrchestrationGetSnapshotError({
                          message: "Failed to load orchestration snapshot sequence",
                          cause,
                        }),
                    ),
                  );
                  // Detail and sequence are two reads. If an event commits
                  // between them, a sequence read after the detail would drop
                  // that event from the live tail (lost delta). Read the
                  // sequence before and after the detail; if it moved, re-read,
                  // and if it keeps moving keep the sequence read *before* the
                  // detail (a duplicate beats a lost event). From t3p S1
                  // 3343b4ae1f, kept on top of the 0.0.163 resume logic.
                  let snapshotSequence = yield* readSnapshotSequence;
                  let threadDetail = yield* readThreadDetail;
                  for (let attempt = 0; attempt < 2; attempt += 1) {
                    const sequenceAfter = yield* readSnapshotSequence;
                    if (sequenceAfter === snapshotSequence) break;
                    snapshotSequence = sequenceAfter;
                    threadDetail = yield* readThreadDetail;
                  }

                  if (Option.isNone(threadDetail)) {
                    return yield* new OrchestrationGetSnapshotError({
                      message: `Thread ${input.threadId} was not found`,
                      cause: input.threadId,
                    });
                  }

                  return Stream.concat(
                    Stream.succeed<OrchestrationThreadStreamItem>({
                      kind: "snapshot" as const,
                      snapshot: {
                        snapshotSequence,
                        thread: threadDetail.value,
                      },
                    }),
                    toThreadItems(snapshotSequence),
                  );
                }),
              ),
            ),
            { "rpc.aggregate": "orchestration" },
          ),
        [ORCHESTRATION_WS_METHODS.subscribePromptSuggestion]: (input) =>
          observeRpcStream(
            ORCHESTRATION_WS_METHODS.subscribePromptSuggestion,
            promptSuggestions ? promptSuggestions.subscribe(input.threadId) : Stream.make(null),
            { "rpc.aggregate": "orchestration" },
          ),
        [WS_METHODS.serverGetConfig]: (_input) =>
          observeRpcEffect(WS_METHODS.serverGetConfig, loadServerConfig, {
            "rpc.aggregate": "server",
          }),
        // Mobile-compat: заглушки методов апстримного клиента. Смысл — не дать
        // вызову свалиться в defect "Unknown request tag" (он в effect/rpc не
        // привязан к requestId и рушит все in-flight запросы клиента).
        [WS_METHODS.serverProbe]: (_input) =>
          observeRpcEffect(WS_METHODS.serverProbe, Effect.succeed({}), {
            "rpc.aggregate": "server",
          }),
        [WS_METHODS.serverReportClientActivity]: (_input) =>
          observeRpcEffect(WS_METHODS.serverReportClientActivity, Effect.void, {
            "rpc.aggregate": "server",
          }),
        [WS_METHODS.serverRefreshProviders]: (input) =>
          observeRpcEffect(
            WS_METHODS.serverRefreshProviders,
            (input.instanceId !== undefined
              ? providerRegistry.refreshInstance(input.instanceId)
              : providerRegistry.refresh()
            ).pipe(Effect.map((providers) => ({ providers }))),
            { "rpc.aggregate": "server" },
          ),
        [WS_METHODS.serverUpsertKeybinding]: (rule) =>
          observeRpcEffect(
            WS_METHODS.serverUpsertKeybinding,
            Effect.gen(function* () {
              const keybindingsConfig = yield* keybindings.upsertKeybindingRule(rule);
              return { keybindings: keybindingsConfig, issues: [] };
            }),
            { "rpc.aggregate": "server" },
          ),
        [WS_METHODS.serverRemoveKeybinding]: ({ command }) =>
          observeRpcEffect(
            WS_METHODS.serverRemoveKeybinding,
            Effect.gen(function* () {
              const keybindingsConfig = yield* keybindings.removeKeybindingRules(command);
              return { keybindings: keybindingsConfig, issues: [] };
            }),
            { "rpc.aggregate": "server" },
          ),
        [WS_METHODS.serverGetSettings]: (_input) =>
          observeRpcEffect(
            WS_METHODS.serverGetSettings,
            serverSettings.getSettings.pipe(Effect.map(redactServerSettingsForClient)),
            {
              "rpc.aggregate": "server",
            },
          ),
        [WS_METHODS.serverUpdateSettings]: ({ patch }) =>
          observeRpcEffect(
            WS_METHODS.serverUpdateSettings,
            serverSettings.updateSettings(patch).pipe(Effect.map(redactServerSettingsForClient)),
            {
              "rpc.aggregate": "server",
            },
          ),
        [WS_METHODS.serverDiscoverSourceControl]: (_input) =>
          observeRpcEffect(
            WS_METHODS.serverDiscoverSourceControl,
            sourceControlDiscovery.discover,
            {
              "rpc.aggregate": "server",
            },
          ),
        [WS_METHODS.serverGetTraceDiagnostics]: (_input) =>
          observeRpcEffect(
            WS_METHODS.serverGetTraceDiagnostics,
            traceDiagnostics.read({
              traceFilePath: config.serverTracePath,
              maxFiles: config.traceMaxFiles,
            }),
            { "rpc.aggregate": "server" },
          ),
        [WS_METHODS.vaultList]: (_input) =>
          observeRpcEffect(WS_METHODS.vaultList, credentialsVault.list, {
            "rpc.aggregate": "vault",
          }),
        // Каждая мутация хранилища тянет за собой фоновый push в аккаунт Uno
        // (если синк включён): иначе правка осталась бы только на этой машине.
        [WS_METHODS.vaultUpsert]: (input) =>
          observeRpcEffect(
            WS_METHODS.vaultUpsert,
            credentialsVault.upsert(input).pipe(Effect.tap(() => pushVaultToAccountInBackground)),
            { "rpc.aggregate": "vault" },
          ),
        [WS_METHODS.vaultDelete]: ({ id }) =>
          observeRpcEffect(
            WS_METHODS.vaultDelete,
            credentialsVault.remove(id).pipe(Effect.tap(() => pushVaultToAccountInBackground)),
            { "rpc.aggregate": "vault" },
          ),
        [WS_METHODS.vaultImport]: ({ items }) =>
          observeRpcEffect(
            WS_METHODS.vaultImport,
            credentialsVault
              .importItems(items)
              .pipe(Effect.tap(() => pushVaultToAccountInBackground)),
            { "rpc.aggregate": "vault" },
          ),
        [WS_METHODS.vaultSync]: ({ direction }) =>
          observeRpcEffect(
            WS_METHODS.vaultSync,
            direction === "push" ? pushVaultToAccount : pullVaultFromAccount,
            { "rpc.aggregate": "vault" },
          ),
        [WS_METHODS.vaultFill]: (input) =>
          observeRpcEffect(WS_METHODS.vaultFill, fillCredentialInBrowser(input), {
            "rpc.aggregate": "vault",
          }),
        [WS_METHODS.projectSyncStatus]: (_input) =>
          observeRpcEffect(WS_METHODS.projectSyncStatus, projectSync.status, {
            "rpc.aggregate": "projectSync",
          }),
        [WS_METHODS.projectSyncSetEnabled]: ({ projectId, enabled }) =>
          observeRpcEffect(
            WS_METHODS.projectSyncSetEnabled,
            projectSync.setEnabled(projectId, enabled),
            { "rpc.aggregate": "projectSync" },
          ),
        [WS_METHODS.projectSyncStartRepository]: ({ folder, name }) =>
          observeRpcEffect(
            WS_METHODS.projectSyncStartRepository,
            projectSync.startRepository(folder, name),
            { "rpc.aggregate": "projectSync" },
          ),
        // Always private; the key check runs inside `publishRepository`.
        [WS_METHODS.projectSyncConnectHost]: ({ projectId, provider, repository }) =>
          observeRpcEffect(
            WS_METHODS.projectSyncConnectHost,
            projectSync.folderOf(projectId).pipe(
              Effect.flatMap((cwd) =>
                sourceControlRepositories
                  .publishRepository({ cwd, provider, repository, visibility: "private" })
                  .pipe(
                    Effect.mapError((error) => new ProjectSyncError({ message: error.detail })),
                    Effect.tap(() => refreshGitStatus(cwd)),
                  ),
              ),
              Effect.flatMap((published) =>
                projectSync.hostConnected(projectId, {
                  provider,
                  repository: published.repository.nameWithOwner,
                  url: published.repository.url,
                  remote: published.remoteName,
                }),
              ),
            ),
            { "rpc.aggregate": "projectSync" },
          ),
        [WS_METHODS.projectSyncSyncNow]: ({ projectId }) =>
          observeRpcEffect(WS_METHODS.projectSyncSyncNow, projectSync.syncNow(projectId), {
            "rpc.aggregate": "projectSync",
          }),
        [WS_METHODS.projectSyncResolve]: ({ projectId, keep }) =>
          observeRpcEffect(WS_METHODS.projectSyncResolve, projectSync.resolve(projectId, keep), {
            "rpc.aggregate": "projectSync",
          }),
        [WS_METHODS.projectSyncGetHere]: ({ name, teamId }) =>
          observeRpcEffect(WS_METHODS.projectSyncGetHere, projectSync.getHere(name, teamId), {
            "rpc.aggregate": "projectSync",
          }),
        [WS_METHODS.projectSyncArrive]: ({ name, teamId }) =>
          observeRpcEffect(WS_METHODS.projectSyncArrive, projectSync.arrive(name, teamId), {
            "rpc.aggregate": "projectSync",
          }),
        [WS_METHODS.projectSyncOpened]: ({ projectId }) =>
          observeRpcEffect(WS_METHODS.projectSyncOpened, projectSync.opened(projectId), {
            "rpc.aggregate": "projectSync",
          }),
        // Values go in (set) and never come back out: the list has names only.
        [WS_METHODS.projectSyncHistory]: ({ projectId, skip }) =>
          observeRpcEffect(WS_METHODS.projectSyncHistory, projectSync.history(projectId, skip), {
            "rpc.aggregate": "projectSync",
          }),
        [WS_METHODS.projectSyncRestore]: ({ projectId, version, files }) =>
          observeRpcEffect(
            WS_METHODS.projectSyncRestore,
            projectSync.restore(projectId, version, files),
            { "rpc.aggregate": "projectSync" },
          ),
        [WS_METHODS.projectSyncFiles]: ({ projectId }) =>
          observeRpcEffect(WS_METHODS.projectSyncFiles, projectSync.files(projectId), {
            "rpc.aggregate": "projectSync",
          }),
        [WS_METHODS.projectSyncSetLocalOnly]: ({ projectId, path, localOnly }) =>
          observeRpcEffect(
            WS_METHODS.projectSyncSetLocalOnly,
            projectSync.setLocalOnly(projectId, path, localOnly),
            { "rpc.aggregate": "projectSync" },
          ),
        [WS_METHODS.projectSyncIntroSeen]: (_input) =>
          observeRpcEffect(WS_METHODS.projectSyncIntroSeen, projectSync.introSeen, {
            "rpc.aggregate": "projectSync",
          }),
        [WS_METHODS.projectSyncAnswerOld]: ({ turnOn }) =>
          observeRpcEffect(WS_METHODS.projectSyncAnswerOld, projectSync.answerOld(turnOn), {
            "rpc.aggregate": "projectSync",
          }),
        [WS_METHODS.projectSecretsList]: ({ projectId }) =>
          observeRpcEffect(WS_METHODS.projectSecretsList, projectSync.secretsList(projectId), {
            "rpc.aggregate": "projectSync",
          }),
        [WS_METHODS.projectSecretsSet]: ({ projectId, name, value }) =>
          observeRpcEffect(
            WS_METHODS.projectSecretsSet,
            projectSync.secretSet(projectId, name, value),
            { "rpc.aggregate": "projectSync" },
          ),
        [WS_METHODS.projectSecretsRemove]: ({ projectId, name }) =>
          observeRpcEffect(
            WS_METHODS.projectSecretsRemove,
            projectSync.secretRemove(projectId, name),
            { "rpc.aggregate": "projectSync" },
          ),
        [WS_METHODS.workspaceGetState]: (_input) =>
          observeRpcEffect(WS_METHODS.workspaceGetState, workspaceRegistry.getState, {
            "rpc.aggregate": "workspace",
          }),
        [WS_METHODS.workspaceRename]: (input) =>
          observeRpcEffect(WS_METHODS.workspaceRename, workspaceRegistry.rename(input), {
            "rpc.aggregate": "workspace",
          }),
        [WS_METHODS.workspaceSyncMachines]: (input) =>
          observeRpcEffect(
            WS_METHODS.workspaceSyncMachines,
            workspaceRegistry.syncMachines(input),
            { "rpc.aggregate": "workspace" },
          ),
        [WS_METHODS.workspaceUpdateMachine]: (input) =>
          observeRpcEffect(
            WS_METHODS.workspaceUpdateMachine,
            workspaceRegistry.updateMachine(input),
            { "rpc.aggregate": "workspace" },
          ),
        [WS_METHODS.workspaceRemoveMachine]: (input) =>
          observeRpcEffect(
            WS_METHODS.workspaceRemoveMachine,
            workspaceRegistry.removeMachine(input),
            { "rpc.aggregate": "workspace" },
          ),
        [WS_METHODS.workspaceGetInstructions]: (input) =>
          observeRpcEffect(WS_METHODS.workspaceGetInstructions, getWorkspaceInstructions(input), {
            "rpc.aggregate": "workspace",
          }),
        [WS_METHODS.workspaceSetInstructions]: (input) =>
          observeRpcEffect(
            WS_METHODS.workspaceSetInstructions,
            workspaceRegistry.setInstructionText(input),
            { "rpc.aggregate": "workspace" },
          ),
        [WS_METHODS.workspaceApplyInstructions]: (input) =>
          observeRpcEffect(
            WS_METHODS.workspaceApplyInstructions,
            applyWorkspaceInstructions(input),
            { "rpc.aggregate": "workspace" },
          ),
        // Both cloud calls answer with state rather than failing: an
        // unreachable control plane is reported inside `UnoCloudState.error`,
        // so the panel keeps rendering the machines it already knows about.
        [WS_METHODS.unoCloudGetState]: (input) =>
          observeRpcEffect(WS_METHODS.unoCloudGetState, unoCloud.getState(input), {
            "rpc.aggregate": "uno-cloud",
          }),
        [WS_METHODS.unoCloudBoxPower]: (input) =>
          observeRpcEffect(WS_METHODS.unoCloudBoxPower, unoCloud.boxPower(input), {
            "rpc.aggregate": "uno-cloud",
          }),
        [WS_METHODS.unoCloudConnectBox]: (input) =>
          observeRpcEffect(
            WS_METHODS.unoCloudConnectBox,
            unoCloud
              .connectBox(input)
              .pipe(Effect.mapError((cause) => new UnoCloudRpcError({ message: cause.message }))),
            { "rpc.aggregate": "uno-cloud" },
          ),
        // Creating a box is billable: the RPC starts one background job and
        // answers with its id; the client polls `createBoxStatus`.
        [WS_METHODS.unoCloudCreateBox]: (input) =>
          observeRpcEffect(
            WS_METHODS.unoCloudCreateBox,
            unoCloud
              .createBox(input)
              .pipe(Effect.mapError((cause) => new UnoCloudRpcError({ message: cause.message }))),
            { "rpc.aggregate": "uno-cloud" },
          ),
        [WS_METHODS.unoCloudCreateBoxStatus]: (input) =>
          observeRpcEffect(
            WS_METHODS.unoCloudCreateBoxStatus,
            unoCloud
              .createBoxStatus(input)
              .pipe(Effect.mapError((cause) => new UnoCloudRpcError({ message: cause.message }))),
            { "rpc.aggregate": "uno-cloud" },
          ),
        // "This computer": reads answer with an availability instead of failing,
        // so a control-plane route that is not deployed yet reads as "coming soon".
        // Files app: the computer's file manager and its public share links.
        [WS_METHODS.filesList]: (input) =>
          observeRpcEffect(WS_METHODS.filesList, files.list(input), { "rpc.aggregate": "files" }),
        [WS_METHODS.filesStat]: (input) =>
          observeRpcEffect(WS_METHODS.filesStat, files.stat(input), { "rpc.aggregate": "files" }),
        [WS_METHODS.filesCreateFolder]: (input) =>
          observeRpcEffect(WS_METHODS.filesCreateFolder, files.createFolder(input), {
            "rpc.aggregate": "files",
          }),
        [WS_METHODS.filesRename]: (input) =>
          observeRpcEffect(WS_METHODS.filesRename, files.rename(input), {
            "rpc.aggregate": "files",
          }),
        [WS_METHODS.filesMove]: (input) =>
          observeRpcEffect(WS_METHODS.filesMove, files.move(input), { "rpc.aggregate": "files" }),
        [WS_METHODS.filesDelete]: (input) =>
          observeRpcEffect(WS_METHODS.filesDelete, files.remove(input), {
            "rpc.aggregate": "files",
          }),
        [WS_METHODS.filesSearch]: (input) =>
          observeRpcEffect(WS_METHODS.filesSearch, files.search(input), {
            "rpc.aggregate": "files",
          }),
        [WS_METHODS.filesResolveMentions]: (input) =>
          observeRpcEffect(WS_METHODS.filesResolveMentions, files.resolveMentions(input), {
            "rpc.aggregate": "files",
          }),
        [WS_METHODS.filesRecentList]: (input) =>
          observeRpcEffect(WS_METHODS.filesRecentList, filesRecent.list(input), {
            "rpc.aggregate": "files",
          }),
        [WS_METHODS.filesRecentRecord]: (input) =>
          observeRpcEffect(WS_METHODS.filesRecentRecord, filesRecent.record(input), {
            "rpc.aggregate": "files",
          }),
        [WS_METHODS.filesShareCreate]: (input) =>
          observeRpcEffect(WS_METHODS.filesShareCreate, files.createShare(input), {
            "rpc.aggregate": "files",
          }),
        [WS_METHODS.filesShareList]: (input) =>
          observeRpcEffect(WS_METHODS.filesShareList, files.listShares(input), {
            "rpc.aggregate": "files",
          }),
        [WS_METHODS.filesShareRevoke]: (input) =>
          observeRpcEffect(WS_METHODS.filesShareRevoke, files.revokeShare(input), {
            "rpc.aggregate": "files",
          }),
        [WS_METHODS.filesCloudState]: (input) =>
          observeRpcEffect(WS_METHODS.filesCloudState, files.cloudState, {
            "rpc.aggregate": "files",
          }),
        [WS_METHODS.filesCloudList]: (input) =>
          observeRpcEffect(WS_METHODS.filesCloudList, files.cloudList(input), {
            "rpc.aggregate": "files",
          }),
        [WS_METHODS.filesCloudCreateBucket]: (input) =>
          observeRpcEffect(WS_METHODS.filesCloudCreateBucket, files.cloudCreateBucket(input), {
            "rpc.aggregate": "files",
          }),
        [WS_METHODS.filesCloudDelete]: (input) =>
          observeRpcEffect(WS_METHODS.filesCloudDelete, files.cloudDelete(input), {
            "rpc.aggregate": "files",
          }),
        [WS_METHODS.filesCloudDownloadUrl]: (input) =>
          observeRpcEffect(WS_METHODS.filesCloudDownloadUrl, files.cloudDownloadUrl(input), {
            "rpc.aggregate": "files",
          }),
        [WS_METHODS.filesCloudCopyToCloud]: (input) =>
          observeRpcEffect(WS_METHODS.filesCloudCopyToCloud, files.cloudCopyToCloud(input), {
            "rpc.aggregate": "files",
          }),
        [WS_METHODS.filesCloudUploadStep]: (input) =>
          observeRpcEffect(WS_METHODS.filesCloudUploadStep, files.cloudUploadStep(input), {
            "rpc.aggregate": "files",
          }),
        [WS_METHODS.filesEnsureSpace]: (input) =>
          observeRpcEffect(WS_METHODS.filesEnsureSpace, files.ensureSpace(input), {
            "rpc.aggregate": "files",
          }),
        [WS_METHODS.filesCloudCopyToComputer]: (input) =>
          observeRpcEffect(WS_METHODS.filesCloudCopyToComputer, files.cloudCopyToComputer(input), {
            "rpc.aggregate": "files",
          }),
        [WS_METHODS.filesCloudOfficeOpen]: (input) =>
          observeRpcEffect(WS_METHODS.filesCloudOfficeOpen, files.cloudOfficeOpen(input), {
            "rpc.aggregate": "files",
          }),
        [WS_METHODS.filesCloudOfficeVersions]: (input) =>
          observeRpcEffect(WS_METHODS.filesCloudOfficeVersions, files.cloudOfficeVersions(input), {
            "rpc.aggregate": "files",
          }),
        [WS_METHODS.filesCloudOfficeSave]: (input) =>
          observeRpcEffect(WS_METHODS.filesCloudOfficeSave, files.cloudOfficeSave(input), {
            "rpc.aggregate": "files",
          }),
        [WS_METHODS.filesDriveState]: () =>
          observeRpcEffect(WS_METHODS.filesDriveState, files.driveState, {
            "rpc.aggregate": "files",
          }),
        [WS_METHODS.filesDriveSearch]: (input) =>
          observeRpcEffect(WS_METHODS.filesDriveSearch, files.driveSearch(input), {
            "rpc.aggregate": "files",
          }),
        [WS_METHODS.filesDriveRecent]: (input) =>
          observeRpcEffect(WS_METHODS.filesDriveRecent, files.driveRecent(input), {
            "rpc.aggregate": "files",
          }),
        [WS_METHODS.filesDriveShareCreate]: (input) =>
          observeRpcEffect(WS_METHODS.filesDriveShareCreate, files.driveShareCreate(input), {
            "rpc.aggregate": "files",
          }),
        [WS_METHODS.filesDriveShareList]: () =>
          observeRpcEffect(WS_METHODS.filesDriveShareList, files.driveShareList, {
            "rpc.aggregate": "files",
          }),
        [WS_METHODS.filesDriveShareRevoke]: (input) =>
          observeRpcEffect(WS_METHODS.filesDriveShareRevoke, files.driveShareRevoke(input), {
            "rpc.aggregate": "files",
          }),
        [WS_METHODS.filesDriveTelegramLink]: (input) =>
          observeRpcEffect(WS_METHODS.filesDriveTelegramLink, files.driveTelegramLink(input), {
            "rpc.aggregate": "files",
          }),
        [WS_METHODS.filesDriveTelegramUnlink]: (input) =>
          observeRpcEffect(WS_METHODS.filesDriveTelegramUnlink, files.driveTelegramUnlink(input), {
            "rpc.aggregate": "files",
          }),
        [WS_METHODS.filesDriveBotConnect]: (input) =>
          observeRpcEffect(WS_METHODS.filesDriveBotConnect, files.driveBotConnect(input), {
            "rpc.aggregate": "files",
          }),
        [WS_METHODS.filesDriveBotDisconnect]: () =>
          observeRpcEffect(WS_METHODS.filesDriveBotDisconnect, files.driveBotDisconnect, {
            "rpc.aggregate": "files",
          }),
        [WS_METHODS.filesPublishSite]: (input) =>
          observeRpcEffect(WS_METHODS.filesPublishSite, files.publishSite(input), {
            "rpc.aggregate": "files",
          }),
        [WS_METHODS.unoComputerGetState]: (input) =>
          observeRpcEffect(WS_METHODS.unoComputerGetState, unoComputer.getState(input), {
            "rpc.aggregate": "uno-computer",
          }),
        [WS_METHODS.unoComputerMetrics]: (input) =>
          observeRpcEffect(WS_METHODS.unoComputerMetrics, unoComputer.metrics(input), {
            "rpc.aggregate": "uno-computer",
          }),
        [WS_METHODS.unoComputerActivity]: (input) =>
          observeRpcEffect(WS_METHODS.unoComputerActivity, unoComputer.activity(input), {
            "rpc.aggregate": "uno-computer",
          }),
        [WS_METHODS.unoComputerApps]: (input) =>
          observeRpcEffect(WS_METHODS.unoComputerApps, unoComputer.apps(input), {
            "rpc.aggregate": "uno-computer",
          }),
        [WS_METHODS.unoComputerInstallApp]: (input) =>
          observeRpcEffect(
            WS_METHODS.unoComputerInstallApp,
            unoComputer
              .installApp(input)
              .pipe(Effect.mapError((cause) => new UnoCloudRpcError({ message: cause.message }))),
            { "rpc.aggregate": "uno-computer" },
          ),
        [WS_METHODS.unoComputerInstallStatus]: (input) =>
          observeRpcEffect(
            WS_METHODS.unoComputerInstallStatus,
            unoComputer
              .installStatus(input)
              .pipe(Effect.mapError((cause) => new UnoCloudRpcError({ message: cause.message }))),
            { "rpc.aggregate": "uno-computer" },
          ),
        [WS_METHODS.unoComputerRemoveApp]: (input) =>
          observeRpcEffect(
            WS_METHODS.unoComputerRemoveApp,
            unoComputer
              .removeApp(input)
              .pipe(Effect.mapError((cause) => new UnoCloudRpcError({ message: cause.message }))),
            { "rpc.aggregate": "uno-computer" },
          ),
        [WS_METHODS.unoComputerSetAppAiLimit]: (input) =>
          observeRpcEffect(
            WS_METHODS.unoComputerSetAppAiLimit,
            unoComputer
              .setAppAiLimit(input)
              .pipe(Effect.mapError((cause) => new UnoCloudRpcError({ message: cause.message }))),
            { "rpc.aggregate": "uno-computer" },
          ),
        [WS_METHODS.unoComputerOpenApp]: (input) =>
          observeRpcEffect(
            WS_METHODS.unoComputerOpenApp,
            unoComputer
              .openApp(input)
              .pipe(Effect.mapError((cause) => new UnoCloudRpcError({ message: cause.message }))),
            { "rpc.aggregate": "uno-computer" },
          ),
        [WS_METHODS.unoComputerAppAccess]: (input) =>
          observeRpcEffect(
            WS_METHODS.unoComputerAppAccess,
            unoComputer
              .appAccess(input)
              .pipe(Effect.mapError((cause) => new UnoCloudRpcError({ message: cause.message }))),
            { "rpc.aggregate": "uno-computer" },
          ),
        [WS_METHODS.unoComputerShareApp]: (input) =>
          observeRpcEffect(
            WS_METHODS.unoComputerShareApp,
            unoComputer
              .shareApp(input)
              .pipe(Effect.mapError((cause) => new UnoCloudRpcError({ message: cause.message }))),
            { "rpc.aggregate": "uno-computer" },
          ),
        [WS_METHODS.unoComputerUnshareApp]: (input) =>
          observeRpcEffect(
            WS_METHODS.unoComputerUnshareApp,
            unoComputer
              .unshareApp(input)
              .pipe(Effect.mapError((cause) => new UnoCloudRpcError({ message: cause.message }))),
            { "rpc.aggregate": "uno-computer" },
          ),
        // Power reuses `uno.cloud.boxPower` (same key, same control-plane call)
        // and answers with the refreshed computer.
        [WS_METHODS.unoComputerPower]: (input) =>
          observeRpcEffect(
            WS_METHODS.unoComputerPower,
            Effect.gen(function* () {
              const boxId = yield* unoComputer.resolveBoxId(input);
              if (boxId === null) {
                return yield* new UnoCloudRpcError({
                  message: "This machine isn't an Uno computer.",
                });
              }
              // Своя машина — её же токеном (на Work-машине ключа аккаунта нет,
              // а ключ ИИ консоль не принимает). Иначе — ключом аккаунта.
              const viaBoxToken = yield* unoComputer
                .powerOwnBox(boxId, input.action)
                .pipe(Effect.mapError((cause) => new UnoCloudRpcError({ message: cause.message })));
              if (viaBoxToken) return yield* unoComputer.getState({ boxId });
              const cloud = yield* unoCloud.boxPower({ boxId, action: input.action });
              if (!cloud.connected) {
                return yield* new UnoCloudRpcError({
                  message: cloud.error ?? "Connect your Uno account first.",
                });
              }
              if (cloud.error !== null) {
                return yield* new UnoCloudRpcError({ message: cloud.error });
              }
              return yield* unoComputer.getState({ boxId });
            }),
            { "rpc.aggregate": "uno-computer" },
          ),
        // Economy mode: on/off and the idle timer (console decides the rest).
        [WS_METHODS.unoComputerSetEconomy]: (input) =>
          observeRpcEffect(
            WS_METHODS.unoComputerSetEconomy,
            unoComputer
              .setEconomy(input)
              .pipe(Effect.mapError((cause) => new UnoCloudRpcError({ message: cause.message }))),
            { "rpc.aggregate": "uno-computer" },
          ),
        // "The person is here" + when the computer plans to sleep.
        [WS_METHODS.unoEconomyPresence]: (input) =>
          observeRpcEffect(
            WS_METHODS.unoEconomyPresence,
            economyPresence ? economyPresence.presence(input.input) : Effect.succeed(PRESENCE_OFF),
            { "rpc.aggregate": "uno-computer" },
          ),
        [WS_METHODS.unoComputerResizeOptions]: (input) =>
          observeRpcEffect(WS_METHODS.unoComputerResizeOptions, unoComputer.resizeOptions(input), {
            "rpc.aggregate": "uno-computer",
          }),
        [WS_METHODS.unoComputerResize]: (input) =>
          observeRpcEffect(
            WS_METHODS.unoComputerResize,
            unoComputer
              .resize(input)
              .pipe(Effect.mapError((cause) => new UnoCloudRpcError({ message: cause.message }))),
            { "rpc.aggregate": "uno-computer" },
          ),
        [WS_METHODS.unoComputerBoost]: (input) =>
          observeRpcEffect(
            WS_METHODS.unoComputerBoost,
            unoComputer
              .boost(input)
              .pipe(Effect.mapError((cause) => new UnoCloudRpcError({ message: cause.message }))),
            { "rpc.aggregate": "uno-computer" },
          ),
        [WS_METHODS.unoComputerEndBoost]: (input) =>
          observeRpcEffect(
            WS_METHODS.unoComputerEndBoost,
            unoComputer
              .endBoost(input)
              .pipe(Effect.mapError((cause) => new UnoCloudRpcError({ message: cause.message }))),
            { "rpc.aggregate": "uno-computer" },
          ),
        [WS_METHODS.unoComputerMachineApps]: (_input) =>
          observeRpcEffect(WS_METHODS.unoComputerMachineApps, machineApps.list, {
            "rpc.aggregate": "uno-computer",
          }),
        [WS_METHODS.unoComputerAppAction]: (input) =>
          observeRpcEffect(
            WS_METHODS.unoComputerAppAction,
            machineApps
              .action(input)
              .pipe(Effect.mapError((cause) => new UnoCloudRpcError({ message: cause.message }))),
            { "rpc.aggregate": "uno-computer" },
          ),
        [WS_METHODS.unoComputerEmbedCheck]: (input) =>
          observeRpcEffect(
            WS_METHODS.unoComputerEmbedCheck,
            Effect.promise(() => checkEmbed(input)),
            { "rpc.aggregate": "uno-computer" },
          ),
        [WS_METHODS.appAiList]: (_input) =>
          observeRpcEffect(WS_METHODS.appAiList, appSdk.overview, {
            "rpc.aggregate": "app-sdk",
          }),
        [WS_METHODS.appAiModels]: (input) =>
          observeRpcEffect(WS_METHODS.appAiModels, appSdk.models(input), {
            "rpc.aggregate": "app-sdk",
          }),
        [WS_METHODS.appAiSpend]: (_input) =>
          observeRpcEffect(WS_METHODS.appAiSpend, appSdk.spend, {
            "rpc.aggregate": "app-sdk",
          }),
        [WS_METHODS.unoComputerPlanLimits]: (input) =>
          observeRpcEffect(WS_METHODS.unoComputerPlanLimits, planLimits.read(input), {
            "rpc.aggregate": "uno-computer",
          }),
        [WS_METHODS.unoComputerPlanResumeCancel]: (input) =>
          observeRpcEffect(
            WS_METHODS.unoComputerPlanResumeCancel,
            planResume
              .cancel(input.threadId, "person-cancelled")
              .pipe(Effect.map((cancelled) => ({ cancelled }))),
            { "rpc.aggregate": "uno-computer" },
          ),
        [WS_METHODS.workSites]: (_input) =>
          observeRpcEffect(
            WS_METHODS.workSites,
            serverSettings.getSettings.pipe(
              Effect.flatMap((settings) =>
                Effect.promise(() => listWorkSites(settings, { home: os.homedir() })),
              ),
              Effect.mapError((cause) => new UnoCloudRpcError({ message: String(cause) })),
            ),
            { "rpc.aggregate": "uno-cloud" },
          ),
        [WS_METHODS.workSiteUnpublish]: (input) =>
          observeRpcEffect(
            WS_METHODS.workSiteUnpublish,
            serverSettings.getSettings.pipe(
              Effect.flatMap((settings) =>
                Effect.promise(() =>
                  unpublishWorkSite(settings, input.slug, { home: os.homedir() }),
                ),
              ),
              Effect.mapError((cause) => new UnoCloudRpcError({ message: String(cause) })),
            ),
            { "rpc.aggregate": "uno-cloud" },
          ),
        [WS_METHODS.workSiteAccess]: (input) =>
          observeRpcEffect(
            WS_METHODS.workSiteAccess,
            serverSettings.getSettings.pipe(
              Effect.flatMap((settings) =>
                Effect.promise(() => workSiteAccess(settings, input.slug)),
              ),
              Effect.mapError((cause) => new UnoCloudRpcError({ message: String(cause) })),
            ),
            { "rpc.aggregate": "uno-cloud" },
          ),
        [WS_METHODS.workSiteSetAccess]: (input) =>
          observeRpcEffect(
            WS_METHODS.workSiteSetAccess,
            serverSettings.getSettings.pipe(
              Effect.flatMap((settings) =>
                Effect.promise(() =>
                  workSiteAccess(settings, input.slug, {
                    emails: input.emails,
                    domains: input.domains,
                    remove: input.remove,
                    add: input.add,
                  }),
                ),
              ),
              Effect.mapError((cause) => new UnoCloudRpcError({ message: String(cause) })),
            ),
            { "rpc.aggregate": "uno-cloud" },
          ),
        [WS_METHODS.appAiStatus]: (_input) =>
          observeRpcEffect(WS_METHODS.appAiStatus, appSdk.aiStatus, {
            "rpc.aggregate": "app-sdk",
          }),
        [WS_METHODS.appAiUpdate]: (input) =>
          observeRpcEffect(
            WS_METHODS.appAiUpdate,
            appSdk
              .update(input)
              .pipe(Effect.mapError((cause) => new UnoCloudRpcError({ message: cause.message }))),
            { "rpc.aggregate": "app-sdk" },
          ),
        [WS_METHODS.inboxUpdate]: (input) =>
          observeRpcEffect(
            WS_METHODS.inboxUpdate,
            inbox
              .update(input)
              .pipe(Effect.mapError((cause) => new InboxError({ message: cause.message }))),
            { "rpc.aggregate": "inbox" },
          ),
        [WS_METHODS.unoComputerLocalMetrics]: (_input) =>
          observeRpcEffect(WS_METHODS.unoComputerLocalMetrics, machineApps.localMetrics, {
            "rpc.aggregate": "uno-computer",
          }),
        [WS_METHODS.unoComputerResources]: (_input) =>
          observeRpcEffect(WS_METHODS.unoComputerResources, computerResources.snapshot, {
            "rpc.aggregate": "uno-computer",
          }),
        [WS_METHODS.unoComputerDiskUsage]: (input) =>
          observeRpcEffect(
            WS_METHODS.unoComputerDiskUsage,
            computerResources
              .diskUsage(input)
              .pipe(Effect.mapError((cause) => new UnoCloudRpcError({ message: cause.message }))),
            { "rpc.aggregate": "uno-computer" },
          ),
        [WS_METHODS.unoComputerDiskClean]: (input) =>
          observeRpcEffect(
            WS_METHODS.unoComputerDiskClean,
            computerResources
              .clean(input)
              .pipe(Effect.mapError((cause) => new UnoCloudRpcError({ message: cause.message }))),
            { "rpc.aggregate": "uno-computer" },
          ),
        [WS_METHODS.unoComputerWorktreeCleanupStatus]: (_input) =>
          observeRpcEffect(
            WS_METHODS.unoComputerWorktreeCleanupStatus,
            worktreeCleanup === undefined ? worktreeCleanupUnavailable : worktreeCleanup.status,
            { "rpc.aggregate": "uno-computer" },
          ),
        [WS_METHODS.unoComputerWorktreeCleanupRun]: (_input) =>
          observeRpcEffect(
            WS_METHODS.unoComputerWorktreeCleanupRun,
            worktreeCleanup === undefined
              ? worktreeCleanupUnavailable
              : worktreeCleanup.runNow.pipe(Effect.andThen(worktreeCleanup.status)),
            { "rpc.aggregate": "uno-computer" },
          ),
        [WS_METHODS.unoComputerResourceAction]: (input) =>
          observeRpcEffect(
            WS_METHODS.unoComputerResourceAction,
            computerResources
              .action(input)
              .pipe(Effect.mapError((cause) => new UnoCloudRpcError({ message: cause.message }))),
            { "rpc.aggregate": "uno-computer" },
          ),
        [WS_METHODS.serverListPlugins]: (_input) =>
          observeRpcEffect(WS_METHODS.serverListPlugins, pluginRegistry.getSnapshot, {
            "rpc.aggregate": "server",
          }),
        [WS_METHODS.serverSetPluginEnabled]: (input) =>
          observeRpcEffect(
            WS_METHODS.serverSetPluginEnabled,
            pluginRegistry.setPluginEnabled(input),
            {
              "rpc.aggregate": "server",
            },
          ),
        [WS_METHODS.serverApprovePlugin]: (input) =>
          observeRpcEffect(WS_METHODS.serverApprovePlugin, pluginRegistry.approvePlugin(input), {
            "rpc.aggregate": "server",
          }),
        [WS_METHODS.pluginsSendToThread]: (input) =>
          observeRpcEffect(WS_METHODS.pluginsSendToThread, sendPluginPanelToThread(input), {
            "rpc.aggregate": "server",
          }),
        [WS_METHODS.pluginsResolvePanelThread]: (input) =>
          observeRpcEffect(WS_METHODS.pluginsResolvePanelThread, resolvePluginPanelThread(input), {
            "rpc.aggregate": "server",
          }),
        [WS_METHODS.pluginsIssuePanelUrl]: (input) =>
          observeRpcEffect(
            WS_METHODS.pluginsIssuePanelUrl,
            pluginRegistry.issuePanelUrl(input.pluginId),
            { "rpc.aggregate": "server" },
          ),
        [WS_METHODS.unoPersonalAiList]: () =>
          observeRpcEffect(WS_METHODS.unoPersonalAiList, listPersonalAi(), {
            "rpc.aggregate": "uno",
          }),
        [WS_METHODS.unoPersonalAiStart]: (input) =>
          observeRpcEffect(WS_METHODS.unoPersonalAiStart, personalAiDo(input.modelId, "start"), {
            "rpc.aggregate": "uno",
          }),
        [WS_METHODS.unoPersonalAiStop]: (input) =>
          observeRpcEffect(WS_METHODS.unoPersonalAiStop, personalAiDo(input.modelId, "stop"), {
            "rpc.aggregate": "uno",
          }),
        [WS_METHODS.unoCreateLlmTopUpAction]: (input) =>
          observeRpcEffect(WS_METHODS.unoCreateLlmTopUpAction, createUnoLlmTopUpAction(input), {
            "rpc.aggregate": "uno",
          }),
        [WS_METHODS.unoVideoCreateUpload]: (input) =>
          observeRpcEffect(WS_METHODS.unoVideoCreateUpload, createUnoVideoUpload(input), {
            "rpc.aggregate": "uno-video",
          }),
        [WS_METHODS.unoVideoCompleteUpload]: (input) =>
          observeRpcEffect(WS_METHODS.unoVideoCompleteUpload, completeUnoVideoUpload(input), {
            "rpc.aggregate": "uno-video",
          }),
        [WS_METHODS.unoVideoCreateJob]: (input) =>
          observeRpcEffect(WS_METHODS.unoVideoCreateJob, createUnoVideoJob(input), {
            "rpc.aggregate": "uno-video",
          }),
        [WS_METHODS.unoVideoGetJob]: (input) =>
          observeRpcEffect(WS_METHODS.unoVideoGetJob, getUnoVideoJob(input), {
            "rpc.aggregate": "uno-video",
          }),
        [WS_METHODS.unoVideoCancelJob]: (input) =>
          observeRpcEffect(WS_METHODS.unoVideoCancelJob, cancelUnoVideoJob(input), {
            "rpc.aggregate": "uno-video",
          }),
        [WS_METHODS.unoVideoGetDigest]: (input) =>
          observeRpcEffect(WS_METHODS.unoVideoGetDigest, getUnoVideoDigest(input), {
            "rpc.aggregate": "uno-video",
          }),
        [WS_METHODS.unoVideoPackDigest]: (input) =>
          observeRpcEffect(WS_METHODS.unoVideoPackDigest, packUnoVideoDigest(input), {
            "rpc.aggregate": "uno-video",
          }),
        [WS_METHODS.unoTranscribeAudio]: (input) =>
          observeRpcEffect(WS_METHODS.unoTranscribeAudio, transcribeUnoAudio(input), {
            "rpc.aggregate": "uno",
          }),
        [WS_METHODS.unoDescribeVideo]: (input) =>
          observeRpcEffect(WS_METHODS.unoDescribeVideo, describeUnoVideo(input), {
            "rpc.aggregate": "uno",
          }),
        [WS_METHODS.unoDescribeScreen]: (input) =>
          observeRpcEffect(WS_METHODS.unoDescribeScreen, describeUnoScreen(input), {
            "rpc.aggregate": "uno",
          }),
        [WS_METHODS.unoPerceiveMultimodal]: (input) =>
          observeRpcEffect(WS_METHODS.unoPerceiveMultimodal, perceiveUnoMultimodal(input), {
            "rpc.aggregate": "uno",
          }),
        [WS_METHODS.sourceControlLookupRepository]: (input) =>
          observeRpcEffect(
            WS_METHODS.sourceControlLookupRepository,
            sourceControlRepositories.lookupRepository(input),
            {
              "rpc.aggregate": "source-control",
            },
          ),
        [WS_METHODS.sourceControlCloneRepository]: (input) =>
          observeRpcEffect(
            WS_METHODS.sourceControlCloneRepository,
            sourceControlRepositories.cloneRepository(input),
            {
              "rpc.aggregate": "source-control",
            },
          ),
        [WS_METHODS.sourceControlPublishRepository]: (input) =>
          observeRpcEffect(
            WS_METHODS.sourceControlPublishRepository,
            sourceControlRepositories
              .publishRepository(input)
              .pipe(Effect.tap(() => refreshGitStatus(input.cwd))),
            {
              "rpc.aggregate": "source-control",
            },
          ),
        [WS_METHODS.projectsSearchEntries]: (input) =>
          observeRpcEffect(
            WS_METHODS.projectsSearchEntries,
            workspaceEntries.search(input).pipe(
              Effect.mapError(
                (cause) =>
                  new ProjectSearchEntriesError({
                    message: `Failed to search workspace entries: ${cause.detail}`,
                    cause,
                  }),
              ),
            ),
            { "rpc.aggregate": "workspace" },
          ),
        [WS_METHODS.projectsWriteFile]: (input) =>
          observeRpcEffect(
            WS_METHODS.projectsWriteFile,
            workspaceFileSystem.writeFile(input).pipe(
              Effect.mapError((cause) => {
                if (Schema.is(WorkspaceFileConflictError)(cause)) {
                  return new ProjectWriteFileError({
                    message: cause.message,
                    code: cause.code,
                    conflict: cause.conflict,
                  });
                }
                const message = Schema.is(WorkspacePathOutsideRootError)(cause)
                  ? "Workspace file path must stay within the project root."
                  : isDiskFullError(cause)
                    ? DISK_FULL_MESSAGE
                    : "Failed to write workspace file";
                return new ProjectWriteFileError({
                  message,
                  cause,
                });
              }),
            ),
            { "rpc.aggregate": "workspace" },
          ),
        [WS_METHODS.skillsStatus]: (input) =>
          observeRpcEffect(
            WS_METHODS.skillsStatus,
            skillsContext.pipe(
              Effect.flatMap(({ catalogDir, roots }) =>
                Effect.tryPromise({
                  try: async () => ({
                    installed: await installedSkills(input.ids, roots),
                    available: await listCatalogSkills(catalogDir),
                  }),
                  catch: toSkillsError,
                }),
              ),
            ),
            { "rpc.aggregate": "skills" },
          ),
        [WS_METHODS.skillsInstall]: (input) =>
          observeRpcEffect(
            WS_METHODS.skillsInstall,
            skillsContext.pipe(
              Effect.flatMap(({ catalogDir, roots }) =>
                Effect.tryPromise({
                  try: async () => ({
                    id: input.id,
                    paths: await installSkill({ id: input.id, catalogDir, roots }),
                  }),
                  catch: toSkillsError,
                }),
              ),
            ),
            { "rpc.aggregate": "skills" },
          ),
        [WS_METHODS.skillsRemove]: (input) =>
          observeRpcEffect(
            WS_METHODS.skillsRemove,
            skillsContext.pipe(
              Effect.flatMap(({ roots }) =>
                Effect.tryPromise({
                  try: () => removeSkill({ id: input.id, roots }),
                  catch: toSkillsError,
                }),
              ),
            ),
            { "rpc.aggregate": "skills" },
          ),
        [WS_METHODS.skillsScan]: (input) =>
          observeRpcEffect(
            WS_METHODS.skillsScan,
            skillsContext.pipe(
              Effect.flatMap(({ settings }) =>
                Effect.tryPromise({
                  try: async () => ({
                    skills: await scanComputerSkills({ settings, projectPath: input.projectPath }),
                  }),
                  catch: toSkillsError,
                }),
              ),
            ),
            { "rpc.aggregate": "skills" },
          ),
        [WS_METHODS.skillsUploadChunk]: (input) =>
          observeRpcEffect(
            WS_METHODS.skillsUploadChunk,
            Effect.tryPromise({
              try: async () => ({ bytes: await appendUploadChunk(input) }),
              catch: toSkillsError,
            }),
            { "rpc.aggregate": "skills" },
          ),
        [WS_METHODS.skillsStage]: (input) =>
          observeRpcEffect(
            WS_METHODS.skillsStage,
            Effect.tryPromise({
              try: () => stageSkills(input),
              catch: toSkillsError,
            }),
            { "rpc.aggregate": "skills" },
          ),
        [WS_METHODS.skillsAdd]: (input) =>
          observeRpcEffect(
            WS_METHODS.skillsAdd,
            skillsContext.pipe(
              Effect.flatMap(({ roots }) =>
                Effect.tryPromise({
                  try: async () => ({
                    added: await addStagedSkills({
                      token: input.token,
                      keys: input.keys,
                      roots:
                        input.scope === "project"
                          ? projectTargetRoots(await skillsProjectDir(input.projectPath))
                          : roots,
                    }),
                  }),
                  catch: toSkillsError,
                }),
              ),
            ),
            { "rpc.aggregate": "skills" },
          ),
        [WS_METHODS.skillsSetEnabled]: (input) =>
          observeRpcEffect(
            WS_METHODS.skillsSetEnabled,
            skillsContext.pipe(
              Effect.flatMap(({ settings }) =>
                Effect.tryPromise({
                  try: async () => {
                    const { roots } = await scanRootsFor({
                      settings,
                      projectPath: input.projectPath,
                    });
                    return {
                      paths: await setSkillsEnabled({
                        paths: input.paths,
                        enabled: input.enabled,
                        roots,
                      }),
                    };
                  },
                  catch: toSkillsError,
                }),
              ),
            ),
            { "rpc.aggregate": "skills" },
          ),
        [WS_METHODS.skillsSetPluginEnabled]: (input) =>
          observeRpcEffect(
            WS_METHODS.skillsSetPluginEnabled,
            skillsContext.pipe(
              Effect.flatMap(({ settings }) =>
                Effect.tryPromise({
                  try: () =>
                    setClaudePluginEnabled({
                      claudeDir: agentHomes(settings, os.homedir(), process.env).claudeDir,
                      pluginId: input.pluginId,
                      enabled: input.enabled,
                    }),
                  catch: toSkillsError,
                }),
              ),
            ),
            { "rpc.aggregate": "skills" },
          ),
        [WS_METHODS.shellOpenInEditor]: (input) =>
          observeRpcEffect(WS_METHODS.shellOpenInEditor, open.openInEditor(input), {
            "rpc.aggregate": "workspace",
          }),
        [WS_METHODS.filesystemBrowse]: (input) =>
          observeRpcEffect(
            WS_METHODS.filesystemBrowse,
            workspaceEntries.browse(input).pipe(
              Effect.mapError(
                (cause) =>
                  new FilesystemBrowseError({
                    message: cause.detail,
                    cause,
                  }),
              ),
            ),
            { "rpc.aggregate": "workspace" },
          ),
        [WS_METHODS.filesystemReadFile]: (input) =>
          observeRpcEffect(
            WS_METHODS.filesystemReadFile,
            workspaceFileSystem.readFile(input).pipe(
              Effect.mapError(
                (cause) =>
                  new FilesystemReadFileError({
                    message: cause.detail,
                    cause,
                  }),
              ),
            ),
            { "rpc.aggregate": "workspace" },
          ),
        [WS_METHODS.subscribeFileChanges]: (input) =>
          observeRpcStream(
            WS_METHODS.subscribeFileChanges,
            workspaceFileSystem.watchFile(input).pipe(
              Stream.mapError(
                (cause) =>
                  new FilesystemWatchFileError({
                    message: cause.detail,
                    cause,
                  }),
              ),
            ),
            { "rpc.aggregate": "workspace" },
          ),
        [WS_METHODS.subscribeVcsStatus]: (input) =>
          observeRpcStream(
            WS_METHODS.subscribeVcsStatus,
            vcsStatusBroadcaster.streamStatus(input),
            {
              "rpc.aggregate": "vcs",
            },
          ),
        [WS_METHODS.vcsRefreshStatus]: (input) =>
          observeRpcEffect(
            WS_METHODS.vcsRefreshStatus,
            vcsStatusBroadcaster.refreshStatus(input.cwd),
            {
              "rpc.aggregate": "vcs",
            },
          ),
        [WS_METHODS.vcsPull]: (input) =>
          observeRpcEffect(
            WS_METHODS.vcsPull,
            gitWorkflow.pullCurrentBranch(input.cwd).pipe(
              Effect.matchCauseEffect({
                onFailure: (cause) => Effect.failCause(cause),
                onSuccess: (result) =>
                  refreshGitStatus(input.cwd).pipe(Effect.ignore({ log: true }), Effect.as(result)),
              }),
            ),
            { "rpc.aggregate": "git" },
          ),
        [WS_METHODS.gitRunStackedAction]: (input) =>
          observeRpcStream(
            WS_METHODS.gitRunStackedAction,
            Stream.callback<GitActionProgressEvent, GitManagerServiceError>((queue) =>
              gitWorkflow
                .runStackedAction(input, {
                  actionId: input.actionId,
                  progressReporter: {
                    publish: (event) => Queue.offer(queue, event).pipe(Effect.asVoid),
                  },
                })
                .pipe(
                  Effect.matchCauseEffect({
                    onFailure: (cause) => Queue.failCause(queue, cause),
                    onSuccess: () =>
                      refreshGitStatus(input.cwd).pipe(
                        Effect.andThen(Queue.end(queue).pipe(Effect.asVoid)),
                      ),
                  }),
                ),
            ),
            { "rpc.aggregate": "vcs" },
          ),
        [WS_METHODS.gitResolvePullRequest]: (input) =>
          observeRpcEffect(
            WS_METHODS.gitResolvePullRequest,
            gitWorkflow.resolvePullRequest(input),
            {
              "rpc.aggregate": "git",
            },
          ),
        [WS_METHODS.gitPreparePullRequestThread]: (input) =>
          observeRpcEffect(
            WS_METHODS.gitPreparePullRequestThread,
            gitWorkflow
              .preparePullRequestThread(input)
              .pipe(Effect.tap(() => refreshGitStatus(input.cwd))),
            { "rpc.aggregate": "git" },
          ),
        [WS_METHODS.threadContinueInspect]: (input) =>
          observeRpcEffect(WS_METHODS.threadContinueInspect, threadContinueInspect(input), {
            "rpc.aggregate": "thread-continue",
          }),
        [WS_METHODS.threadContinueSnapshot]: (input) =>
          observeRpcEffect(WS_METHODS.threadContinueSnapshot, threadContinueSnapshot(input), {
            "rpc.aggregate": "thread-continue",
          }),
        [WS_METHODS.threadContinueReadChunk]: (input) =>
          observeRpcEffect(WS_METHODS.threadContinueReadChunk, threadContinueReadChunk(input), {
            "rpc.aggregate": "thread-continue",
          }),
        [WS_METHODS.threadContinueWriteChunk]: (input) =>
          observeRpcEffect(WS_METHODS.threadContinueWriteChunk, threadContinueWriteChunk(input), {
            "rpc.aggregate": "thread-continue",
          }),
        [WS_METHODS.threadContinueLand]: (input) =>
          observeRpcEffect(
            WS_METHODS.threadContinueLand,
            threadContinueLand(input).pipe(
              Effect.tap((result) => refreshGitStatus(result.worktreePath)),
            ),
            { "rpc.aggregate": "thread-continue" },
          ),
        [WS_METHODS.threadContinueDiscard]: (input) =>
          observeRpcEffect(WS_METHODS.threadContinueDiscard, threadContinueDiscard(input), {
            "rpc.aggregate": "thread-continue",
          }),
        [WS_METHODS.threadContinuePrepare]: (input) =>
          observeRpcEffect(
            WS_METHODS.threadContinuePrepare,
            makeThreadContinueLegacyRefusal(WS_METHODS.threadContinuePrepare)(input),
            { "rpc.aggregate": "thread-continue" },
          ),
        [WS_METHODS.threadContinueReceive]: (input) =>
          observeRpcEffect(
            WS_METHODS.threadContinueReceive,
            makeThreadContinueLegacyRefusal(WS_METHODS.threadContinueReceive)(input),
            { "rpc.aggregate": "thread-continue" },
          ),
        [WS_METHODS.threadContinueCleanup]: (input) =>
          observeRpcEffect(
            WS_METHODS.threadContinueCleanup,
            makeThreadContinueLegacyRefusal(WS_METHODS.threadContinueCleanup)(input),
            { "rpc.aggregate": "thread-continue" },
          ),
        [WS_METHODS.threadContinueComplete]: (input) =>
          observeRpcEffect(
            WS_METHODS.threadContinueComplete,
            threadContinueComplete(input).pipe(
              // The chat went on on another computer: it doesn't go on here too.
              Effect.tap(() => planResume.cancel(input.threadId, "moved-to-another-computer")),
            ),
            { "rpc.aggregate": "thread-continue" },
          ),
        [WS_METHODS.vcsListRefs]: (input) =>
          observeRpcEffect(WS_METHODS.vcsListRefs, gitWorkflow.listRefs(input), {
            "rpc.aggregate": "vcs",
          }),
        [WS_METHODS.vcsCreateWorktree]: (input) =>
          observeRpcEffect(
            WS_METHODS.vcsCreateWorktree,
            gitWorkflow.createWorktree(input).pipe(Effect.tap(() => refreshGitStatus(input.cwd))),
            { "rpc.aggregate": "vcs" },
          ),
        [WS_METHODS.vcsRemoveWorktree]: (input) =>
          observeRpcEffect(
            WS_METHODS.vcsRemoveWorktree,
            gitWorkflow.removeWorktree(input).pipe(Effect.tap(() => refreshGitStatus(input.cwd))),
            { "rpc.aggregate": "vcs" },
          ),
        [WS_METHODS.vcsCreateRef]: (input) =>
          observeRpcEffect(
            WS_METHODS.vcsCreateRef,
            gitWorkflow.createRef(input).pipe(Effect.tap(() => refreshGitStatus(input.cwd))),
            { "rpc.aggregate": "vcs" },
          ),
        [WS_METHODS.vcsSwitchRef]: (input) =>
          observeRpcEffect(
            WS_METHODS.vcsSwitchRef,
            gitWorkflow.switchRef(input).pipe(Effect.tap(() => refreshGitStatus(input.cwd))),
            { "rpc.aggregate": "vcs" },
          ),
        [WS_METHODS.vcsInit]: (input) =>
          observeRpcEffect(
            WS_METHODS.vcsInit,
            vcsProvisioning
              .initRepository(input)
              .pipe(Effect.tap(() => refreshGitStatus(input.cwd))),
            { "rpc.aggregate": "vcs" },
          ),
        [WS_METHODS.terminalOpen]: (input) =>
          observeRpcEffect(
            WS_METHODS.terminalOpen,
            prepareTerminal(input).pipe(Effect.andThen(terminalManager.open(input))),
            { "rpc.aggregate": "terminal" },
          ),
        [WS_METHODS.terminalWrite]: (input) =>
          observeRpcEffect(WS_METHODS.terminalWrite, terminalManager.write(input), {
            "rpc.aggregate": "terminal",
          }),
        [WS_METHODS.terminalResize]: (input) =>
          observeRpcEffect(WS_METHODS.terminalResize, terminalManager.resize(input), {
            "rpc.aggregate": "terminal",
          }),
        [WS_METHODS.terminalClear]: (input) =>
          observeRpcEffect(WS_METHODS.terminalClear, terminalManager.clear(input), {
            "rpc.aggregate": "terminal",
          }),
        [WS_METHODS.terminalRestart]: (input) =>
          observeRpcEffect(
            WS_METHODS.terminalRestart,
            prepareTerminal(input).pipe(Effect.andThen(terminalManager.restart(input))),
            { "rpc.aggregate": "terminal" },
          ),
        [WS_METHODS.terminalClose]: (input) =>
          observeRpcEffect(WS_METHODS.terminalClose, terminalManager.close(input), {
            "rpc.aggregate": "terminal",
          }),
        [WS_METHODS.subscribeTerminalEvents]: (_input) =>
          observeRpcStream(
            WS_METHODS.subscribeTerminalEvents,
            Stream.callback<TerminalEvent>((queue) =>
              Effect.acquireRelease(
                terminalManager.subscribe((event) => Queue.offer(queue, event)),
                (unsubscribe) => Effect.sync(unsubscribe),
              ),
            ),
            { "rpc.aggregate": "terminal" },
          ),
        [WS_METHODS.subscribeServerConfig]: (_input) =>
          observeRpcStreamEffect(
            WS_METHODS.subscribeServerConfig,
            Effect.gen(function* () {
              const keybindingsUpdates = keybindings.streamChanges.pipe(
                Stream.map((event) => ({
                  version: 1 as const,
                  type: "keybindingsUpdated" as const,
                  payload: {
                    keybindings: event.keybindings,
                    issues: event.issues,
                  },
                })),
              );
              const providerStatuses = providerRegistry.streamChanges.pipe(
                Stream.map((providers) => ({
                  version: 1 as const,
                  type: "providerStatuses" as const,
                  payload: { providers },
                })),
                Stream.debounce(Duration.millis(PROVIDER_STATUS_DEBOUNCE_MS)),
              );
              const settingsUpdates = serverSettings.streamChanges.pipe(
                Stream.map((settings) => redactServerSettingsForClient(settings)),
                Stream.map((settings) => ({
                  version: 1 as const,
                  type: "settingsUpdated" as const,
                  payload: { settings },
                })),
              );

              // Re-probe only what the periodic refresh has clearly missed:
              // probing every harness on each connect cost several seconds
              // of a full processor per page open (see staleProviders.ts).
              yield* (providerRegistry.awaitBootProbes ?? Effect.void).pipe(
                Effect.andThen(providerRegistry.getProviders),
                Effect.flatMap((providers) =>
                  Effect.forEach(
                    staleProviderInstanceIds(providers, Date.now()),
                    (instanceId) => providerRegistry.refreshInstance(instanceId),
                    { concurrency: "unbounded", discard: true },
                  ),
                ),
                Effect.ignoreCause({ log: true }),
                Effect.forkScoped,
              );

              const liveUpdates = Stream.merge(
                keybindingsUpdates,
                Stream.merge(providerStatuses, settingsUpdates),
              );

              return Stream.concat(
                Stream.make({
                  version: 1 as const,
                  type: "snapshot" as const,
                  config: yield* loadServerConfig,
                }),
                liveUpdates,
              );
            }),
            { "rpc.aggregate": "server" },
          ),
        [WS_METHODS.subscribeServerLifecycle]: (_input) =>
          observeRpcStreamEffect(
            WS_METHODS.subscribeServerLifecycle,
            Effect.gen(function* () {
              const snapshot = yield* lifecycleEvents.snapshot;
              // The environment as it is now, not as it was at startup: a
              // memory-snapshot clone rotated its id since (withCurrentEnvironment).
              const environment = yield* serverEnvironment.getDescriptor;
              const snapshotEvents = Array.from(snapshot.events)
                .toSorted((left, right) => left.sequence - right.sequence)
                .map((event) => withCurrentEnvironment(event, environment));
              const liveEvents = lifecycleEvents.stream.pipe(
                Stream.filter((event) => event.sequence > snapshot.sequence),
              );
              return Stream.concat(Stream.fromIterable(snapshotEvents), liveEvents);
            }),
            { "rpc.aggregate": "server" },
          ),
        [WS_METHODS.subscribeAuthAccess]: (_input) =>
          observeRpcStreamEffect(
            WS_METHODS.subscribeAuthAccess,
            Effect.gen(function* () {
              const initialSnapshot = yield* loadAuthAccessSnapshot();
              const revisionRef = yield* Ref.make(1);
              const accessChanges: Stream.Stream<
                BootstrapCredentialChange | SessionCredentialChange
              > = Stream.merge(bootstrapCredentials.streamChanges, sessions.streamChanges);

              const liveEvents: Stream.Stream<AuthAccessStreamEvent> = accessChanges.pipe(
                Stream.mapEffect((change) =>
                  Ref.updateAndGet(revisionRef, (revision) => revision + 1).pipe(
                    Effect.map((revision) =>
                      toAuthAccessStreamEvent(change, revision, currentSessionId),
                    ),
                  ),
                ),
              );

              return Stream.concat(
                Stream.make({
                  version: 1 as const,
                  revision: 1,
                  type: "snapshot" as const,
                  payload: initialSnapshot,
                }),
                liveEvents,
              );
            }),
            { "rpc.aggregate": "auth" },
          ),
        [WS_METHODS.subscribeAuthLinkRequests]: (_input) =>
          observeRpcStreamEffect(
            WS_METHODS.subscribeAuthLinkRequests,
            Effect.gen(function* () {
              // Only the owner (the desktop renderer) may see who is asking
              // to use this computer; a paired client gets an empty, silent
              // stream rather than an error the RPC schema cannot express.
              if (currentSessionRole !== "owner") {
                return Stream.make({
                  type: "snapshot" as const,
                  payload: { pending: [] },
                } satisfies AuthLinkRequestStreamEvent);
              }
              const pending = yield* linkRequests.listPending();
              return Stream.concat(
                Stream.make({
                  type: "snapshot" as const,
                  payload: { pending },
                } satisfies AuthLinkRequestStreamEvent),
                linkRequests.streamChanges,
              );
            }),
            { "rpc.aggregate": "auth" },
          ),
        [WS_METHODS.providerInstallStart]: (input) =>
          observeRpcEffect(WS_METHODS.providerInstallStart, harnessSetup.installStart(input), {
            "rpc.aggregate": "provider-setup",
          }),
        [WS_METHODS.providerInstallStatus]: (input) =>
          observeRpcEffect(WS_METHODS.providerInstallStatus, harnessSetup.installStatus(input), {
            "rpc.aggregate": "provider-setup",
          }),
        [WS_METHODS.providerAuthStart]: (input) =>
          observeRpcEffect(WS_METHODS.providerAuthStart, harnessSetup.authStart(input), {
            "rpc.aggregate": "provider-setup",
          }),
        [WS_METHODS.providerAuthStatus]: (input) =>
          observeRpcEffect(WS_METHODS.providerAuthStatus, harnessSetup.authStatus(input), {
            "rpc.aggregate": "provider-setup",
          }),
        [WS_METHODS.providerAuthSubmitCode]: (input) =>
          observeRpcEffect(WS_METHODS.providerAuthSubmitCode, harnessSetup.authSubmitCode(input), {
            "rpc.aggregate": "provider-setup",
          }),
        [WS_METHODS.providerAuthSignOut]: (input) =>
          observeRpcEffect(WS_METHODS.providerAuthSignOut, harnessSetup.authSignOut(input), {
            "rpc.aggregate": "provider-setup",
          }),
        [WS_METHODS.unoComputerProviderAccountAdd]: (input) =>
          observeRpcEffect(
            WS_METHODS.unoComputerProviderAccountAdd,
            harnessSetup.accountAdd(input),
            { "rpc.aggregate": "provider-setup" },
          ),
        [WS_METHODS.unoComputerProviderAccountRemove]: (input) =>
          observeRpcEffect(
            WS_METHODS.unoComputerProviderAccountRemove,
            harnessSetup.accountRemove(input),
            { "rpc.aggregate": "provider-setup" },
          ),
        [WS_METHODS.providerAuthCancel]: (input) =>
          observeRpcEffect(WS_METHODS.providerAuthCancel, harnessSetup.authCancel(input), {
            "rpc.aggregate": "provider-setup",
          }),
        [WS_METHODS.customHarnessList]: (_input) =>
          observeRpcEffect(WS_METHODS.customHarnessList, customHarness.list, {
            "rpc.aggregate": "custom-harness",
          }),
        [WS_METHODS.customHarnessTest]: (input) =>
          observeRpcEffect(WS_METHODS.customHarnessTest, customHarness.test(input), {
            "rpc.aggregate": "custom-harness",
          }),
        [WS_METHODS.customHarnessSetSecret]: (input) =>
          observeRpcEffect(
            WS_METHODS.customHarnessSetSecret,
            customHarness.setSecret(input).pipe(Effect.as({})),
            { "rpc.aggregate": "custom-harness" },
          ),
        [WS_METHODS.customHarnessInstallStart]: (input) =>
          observeRpcEffect(
            WS_METHODS.customHarnessInstallStart,
            customHarness.installStart(input),
            {
              "rpc.aggregate": "custom-harness",
            },
          ),
        [WS_METHODS.customHarnessInstallStatus]: (input) =>
          observeRpcEffect(
            WS_METHODS.customHarnessInstallStatus,
            customHarness.installStatus(input),
            { "rpc.aggregate": "custom-harness" },
          ),
        [WS_METHODS.subscribeBrowserBridge]: (input) =>
          observeRpcStreamEffect(
            WS_METHODS.subscribeBrowserBridge,
            Effect.succeed(browserBridge.streamFrom(input.fromSequenceExclusive)),
            { "rpc.aggregate": "browser" },
          ),
        [WS_METHODS.subscribeBrowserLive]: (_input) =>
          observeRpcStream(WS_METHODS.subscribeBrowserLive, serverBrowser.live.changes, {
            "rpc.aggregate": "browser",
          }),
        [WS_METHODS.subscribeBrowserLiveFrames]: (input) =>
          observeRpcStream(
            WS_METHODS.subscribeBrowserLiveFrames,
            serverBrowser.live.frames(input.pageId),
            { "rpc.aggregate": "browser" },
          ),
        [WS_METHODS.browserLiveInput]: (input) =>
          observeRpcEffect(
            WS_METHODS.browserLiveInput,
            serverBrowser.live.input(input.pageId, input.event),
            { "rpc.aggregate": "browser" },
          ),
        [WS_METHODS.browserLiveSetControl]: (input) =>
          observeRpcEffect(
            WS_METHODS.browserLiveSetControl,
            serverBrowser.live.setControl(input.pageId, input.control),
            { "rpc.aggregate": "browser" },
          ),
        [WS_METHODS.browserLiveNavigate]: (input) =>
          observeRpcEffect(WS_METHODS.browserLiveNavigate, serverBrowser.live.navigate(input), {
            "rpc.aggregate": "browser",
          }),
        [WS_METHODS.browserLiveOpen]: (input) =>
          observeRpcEffect(
            WS_METHODS.browserLiveOpen,
            serverBrowser.live.open(input.context, input.url, input.tab, input.forAgent),
            { "rpc.aggregate": "browser" },
          ),
        [WS_METHODS.browserLiveResize]: (input) =>
          observeRpcEffect(
            WS_METHODS.browserLiveResize,
            serverBrowser.live.resize(input.pageId, input.width, input.height),
            { "rpc.aggregate": "browser" },
          ),
        [WS_METHODS.browserLiveCopySelection]: (input) =>
          observeRpcEffect(
            WS_METHODS.browserLiveCopySelection,
            serverBrowser.live.copySelection(input.pageId).pipe(Effect.map((text) => ({ text }))),
            { "rpc.aggregate": "browser" },
          ),
        [WS_METHODS.browserLiveSetProxy]: (input) =>
          observeRpcEffect(WS_METHODS.browserLiveSetProxy, serverBrowser.live.setProxy(input), {
            "rpc.aggregate": "browser",
          }),
        [WS_METHODS.browserLiveSetup]: (_input) =>
          observeRpcEffect(WS_METHODS.browserLiveSetup, serverBrowser.live.setup, {
            "rpc.aggregate": "browser",
          }),
        [WS_METHODS.browserLiveEvaluate]: (input) =>
          observeRpcEffect(
            WS_METHODS.browserLiveEvaluate,
            serverBrowser.live.evaluate(input.pageId, input.expression),
            { "rpc.aggregate": "browser" },
          ),
        [WS_METHODS.browserLiveCapture]: (input) =>
          observeRpcEffect(
            WS_METHODS.browserLiveCapture,
            serverBrowser.live.capture(input.pageId, input),
            { "rpc.aggregate": "browser" },
          ),
        [WS_METHODS.browserLiveClose]: (input) =>
          observeRpcEffect(WS_METHODS.browserLiveClose, serverBrowser.live.close(input.pageId), {
            "rpc.aggregate": "browser",
          }),
        [WS_METHODS.subscribeInbox]: (_input) =>
          observeRpcStreamEffect(
            WS_METHODS.subscribeInbox,
            Effect.gen(function* () {
              const current = yield* inbox.snapshot;
              return Stream.concat(Stream.make(current), inbox.changes);
            }),
            { "rpc.aggregate": "inbox" },
          ),
        [WS_METHODS.subscribePlugins]: (_input) =>
          observeRpcStreamEffect(
            WS_METHODS.subscribePlugins,
            Effect.gen(function* () {
              const snapshot = yield* pluginRegistry.getSnapshot;
              return Stream.concat(Stream.make(snapshot), pluginRegistry.streamChanges);
            }),
            { "rpc.aggregate": "server" },
          ),
      });
    }),
  );

/**
 * Per-socket v1 handlers with their source-control deps. Shared by the web
 * socket below and by the T3 v2 phone adapter (compat/v2/socket.ts), which
 * reuses these handlers in-process for the phone's writes.
 */
export const makeWsRpcHandlersLayer = (
  sessionId: AuthSessionId,
  role: SessionRole,
  mobileCompat: boolean,
) =>
  makeWsRpcLayer(sessionId, role, mobileCompat).pipe(
    Layer.merge(MyComputerRpcLayer),
    Layer.merge(ComputersRpcLayer),
    Layer.merge(ChatRequestsRpcLayer),
    Layer.merge(TeamRpcLayer),
    Layer.merge(PullRequestsRpcLayer),
    Layer.merge(TranscriptionStreamRpcLayer),
    Layer.provide(
      SourceControlDiscoveryLayer.layer.pipe(
        Layer.provide(
          SourceControlProviderRegistry.layer.pipe(
            Layer.provide(
              Layer.mergeAll(
                AzureDevOpsCli.layer,
                BitbucketApi.layer,
                GitHubCli.layer,
                GitLabCli.layer,
              ),
            ),
            Layer.provideMerge(GitVcsDriver.layer),
            Layer.provide(VcsDriverRegistry.layer.pipe(Layer.provide(VcsProjectConfig.layer))),
          ),
        ),
        Layer.provide(VcsProcess.layer),
      ),
    ),
  );

export const websocketRpcRouteLayer = Layer.unwrap(
  Effect.succeed(
    HttpRouter.add(
      "GET",
      "/ws",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const serverAuth = yield* ServerAuth;
        const sessions = yield* SessionCredentialService;
        const session = yield* serverAuth.authenticateWebSocketUpgrade(request);
        // Mobile-compat: апстримный клиент передаёт тикет как ?wsTicket=
        // (наши клиенты — ?wsToken=). По этому признаку включаем трансляцию
        // литералов в отдаваемых конфигах.
        const mobileCompat = Option.match(HttpServerRequest.toURL(request), {
          onNone: () => false,
          onSome: (url) => url.searchParams.has("wsTicket"),
        });
        // T3 v2 compat: the store phone app asks for orchestration protocol 2.
        // Its socket gets the v2 adapter (compat/v2); everything else below
        // is the unchanged web path.
        const rpcWebSocketHttpEffect = isOrchestrationV2Upgrade(request)
          ? serveOrchestrationV2Socket(
              makeWsRpcHandlersLayer(session.sessionId, session.role, true),
            )
          : yield* RpcServer.toHttpEffectWebsocket(WsRpcGroup, {
              spanPrefix: "ws.rpc",
              spanAttributes: {
                "rpc.transport": "websocket",
                "rpc.system": "effect-rpc",
              },
            }).pipe(
              Effect.provide(
                makeWsRpcHandlersLayer(session.sessionId, session.role, mobileCompat).pipe(
                  // Mobile-compat: JSON-сериализация с коерсией числовых request id
                  // апстримного клиента (effect rc.115) к нашим строковым (beta.59).
                  Layer.provideMerge(layerJsonMobileCompat),
                ),
              ),
            );
        return yield* Effect.acquireUseRelease(
          sessions.markConnected(session.sessionId),
          () => rpcWebSocketHttpEffect,
          () => sessions.markDisconnected(session.sessionId),
        );
      }).pipe(Effect.catchTag("AuthError", respondToAuthError)),
    ),
  ),
);
