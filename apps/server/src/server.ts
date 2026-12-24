import { Effect, Layer } from "effect";
import { FetchHttpClient, HttpRouter, HttpServer } from "effect/unstable/http";

import { ServerConfig } from "./config.ts";
import {
  attachmentsRouteLayer,
  officeEngineRouteLayer,
  officeEngineStatusRouteLayer,
  officeEngineInstallRouteLayer,
  browserBridgeCommandResultRouteLayer,
  browserBridgeCommandRouteLayer,
  browserBridgeLoginRouteLayer,
  browserBridgeOpenRouteLayer,
  healthRouteLayer,
  otlpTracesProxyRouteLayer,
  projectFaviconRouteLayer,
  secretsRequestRouteLayer,
  secretsResultRouteLayer,
  serverEnvironmentRouteLayer,
  staticAndDevRouteLayer,
  browserApiCorsLayer,
} from "./http.ts";
import { BrowserBridgeLive } from "./browserBridge.ts";
import { UnoAgentAccessLive } from "./unoAgentAccess.ts";
import { UnoGatewayKeyLive } from "./unoGatewayKey.ts";
import { UnoBoxIdentityLive } from "./unoBoxIdentity.ts";
import { HealthCheck } from "./health.ts";
import { SelfWatchdogLive, takeWatchdogExitFlagAtStart } from "./selfWatchdog.ts";
import { EconomyPresenceLive } from "./economy/EconomyPresence.ts";
import { ServerBrowserLive } from "./serverBrowser.ts";
import { homeSuggestionsRouteLayer } from "./homeSuggestionsHttp.ts";
import { jarvisStreamRouteLayer } from "./jarvisStream.ts";
import { jarvisVisualRouteLayer } from "./jarvisVisual.ts";
import { fixWorkPrepareRouteLayer } from "./fixWork/fixWorkHttp.ts";
import {
  selfUpdateAgentsRouteLayer,
  selfUpdateCancelRouteLayer,
  selfUpdateStartRouteLayer,
  selfUpdateStatusRouteLayer,
} from "./selfUpdateHttp.ts";
import * as OS from "node:os";

import { fixPath } from "./os-jank.ts";
import { withManagedNodeOnPath } from "./provider/setup/npmRuntime.ts";
import { websocketRpcRouteLayer } from "./ws.ts";
import { unoWorkRouteLayers } from "./unoWork/http.ts";
import { remoteComputersRouteLayers } from "./remoteComputers/http.ts";
import { RemoteComputersServiceLive } from "./remoteComputers/RemoteComputers.ts";
import { warmStatusRouteLayer } from "./warmStatus.ts";
import { AssistantPrewarmLive } from "./manager/assistantPrewarm.ts";
import { localPairingRouteLayer } from "./auth/localPairing.ts";
import { setupToolsRouteLayers } from "./setupTools/http.ts";
import { assistantCallsRouteLayers } from "./assistants/assistantCallsHttp.ts";
import { AssistantCallsServiceLive } from "./assistants/AssistantCallsService.ts";
import { automationsRouteLayers } from "./automations/http.ts";
import { networkRouteLayers } from "./network/http.ts";
import { NetworkServiceLive } from "./network/NetworkService.ts";
import { assistantMoveRouteLayers } from "./assistants/assistantMoveHttp.ts";
import { onboardingRouteLayers } from "./onboarding/http.ts";
import { botHandsRouteLayer } from "./myComputer/botHandsHttp.ts";
import { computerTicketRouteLayer } from "./myComputer/ticketHttp.ts";
import { AutomationEventLoopLive } from "./automations/eventLoop.ts";
import { AssistantDraftServiceLive } from "./setupTools/AssistantDraftService.ts";
import { AssistantTeamLive } from "./assistants/assistantTeamLive.ts";
import { ConnectorsServiceLive } from "./setupTools/ConnectorsService.ts";
import { GithubAccountServiceLive } from "./setupTools/GithubAccountService.ts";
import { AgentMailServiceLive } from "./setupTools/AgentMailService.ts";
import { MaterialsServiceLive } from "./setupTools/MaterialsService.ts";
import {
  filesOfficeVersionsRouteLayer,
  filesRawPutRouteLayer,
  filesRawRouteLayer,
  filesShareRouteLayers,
  previewSiteFileRouteLayer,
  previewSiteIssueRouteLayer,
} from "./files/http.ts";
import { FilesServiceLive } from "./files/FilesService.ts";
import { FilesRecentServiceLive } from "./files/FilesRecentService.ts";
import { FileSharesRepositoryLive } from "./persistence/Layers/FileShares.ts";
import { OpenLive } from "./open.ts";
import { layerConfig as SqlitePersistenceLayerLive } from "./persistence/Layers/Sqlite.ts";
import { ServerLifecycleEventsLive } from "./serverLifecycleEvents.ts";
import { AnalyticsServiceLayerLive } from "./telemetry/Layers/AnalyticsService.ts";
import { ProviderSessionDirectoryLive } from "./provider/Layers/ProviderSessionDirectory.ts";
import { ProviderSessionRuntimeRepositoryLive } from "./persistence/Layers/ProviderSessionRuntime.ts";
import { WorkspaceRegistryRepositoryLive } from "./persistence/Layers/WorkspaceRegistry.ts";
import { WorkspaceServiceLive } from "./workspaceRegistry/WorkspaceService.ts";
import { UnoCloudServiceLive } from "./workspaceRegistry/UnoCloudService.ts";
import { UnoComputerServiceLive } from "./workspaceRegistry/UnoComputerService.ts";
import { MachineAppsServiceLive } from "./machineApps/MachineAppsService.ts";
import { AppSdkServiceLive } from "./appSdk/AppSdkService.ts";
import { PlanLimitsServiceLive } from "./planLimits/PlanLimitsService.ts";
import { PlanResumeLive } from "./planResume/PlanResumeService.ts";
import { ThreadGoalLive } from "./goal/ThreadGoalService.ts";
import { DatabaseCompactorLive } from "./maintenance/DatabaseCompactor.ts";
import { ThreadSearchLive } from "./search/ThreadSearch.ts";
import { PullRequestsLive } from "./pullRequests/PullRequestService.ts";
import { ThreadPullRequestsLive } from "./threadPullRequests/ThreadPullRequestService.ts";
import { InboxServiceLive } from "./inbox/InboxService.ts";
import { ComputerResourcesServiceLive } from "./computerResources/ComputerResourcesService.ts";
import { HarnessSetupLive } from "./provider/setup/HarnessSetupService.ts";
import { AgentAutoUpdateLive } from "./agentAutoUpdate.ts";
import { CustomHarnessServiceLive } from "./provider/customHarness/CustomHarnessService.ts";
import { CustomHarnessFilesLive } from "./provider/customHarness/CustomHarnessFiles.ts";
import { ProviderAdapterRegistryLive } from "./provider/Layers/ProviderAdapterRegistry.ts";
import { ProviderEventLoggersLive } from "./provider/Layers/ProviderEventLoggers.ts";
import { CustomMcpServersLive } from "./mcp/customMcpServers.ts";
import { AssistantProjectsLive } from "./assistants/assistantProjects.ts";
import { makeProviderServiceLive } from "./provider/Layers/ProviderService.ts";
import { PromptSuggestionStoreLive } from "./provider/promptSuggestion.ts";
import { AssistantHarnessSandboxPolicyLive } from "./assistants/assistantSandboxPolicy.ts";
import { currentHarnessBudget } from "./provider/harnessBudget.ts";
import { ProviderSessionReaperLive } from "./provider/Layers/ProviderSessionReaper.ts";
import { OpenCodeRuntimeLive } from "./provider/opencodeRuntime.ts";
import { CheckpointDiffQueryLive } from "./checkpointing/Layers/CheckpointDiffQuery.ts";
import { CheckpointStoreLive } from "./checkpointing/Layers/CheckpointStore.ts";
import { ContinueTransportLive } from "./git/continueTransport.ts";
import * as AzureDevOpsCli from "./sourceControl/AzureDevOpsCli.ts";
import * as BitbucketApi from "./sourceControl/BitbucketApi.ts";
import * as GitHubCli from "./sourceControl/GitHubCli.ts";
import * as GitLabCli from "./sourceControl/GitLabCli.ts";
import * as TextGeneration from "./textGeneration/TextGeneration.ts";
import { ProviderInstanceRegistryHydrationLive } from "./provider/Layers/ProviderInstanceRegistryHydration.ts";
import { TerminalManagerLive } from "./terminal/Layers/Manager.ts";
import * as GitManager from "./git/GitManager.ts";
import { KeybindingsLive } from "./keybindings.ts";
import { ServerRuntimeStartup, ServerRuntimeStartupLive } from "./serverRuntimeStartup.ts";
import { OrchestrationReactorLive } from "./orchestration/Layers/OrchestrationReactor.ts";
import { RuntimeReceiptBusLive } from "./orchestration/Layers/RuntimeReceiptBus.ts";
import { ProviderRuntimeIngestionLive } from "./orchestration/Layers/ProviderRuntimeIngestion.ts";
import { TurnAutoRetryLive } from "./orchestration/Layers/TurnAutoRetry.ts";
import { ParallelChatsLive } from "./parallelChats/ParallelChats.ts";
import { ProviderCommandReactorLive } from "./orchestration/Layers/ProviderCommandReactor.ts";
import { CheckpointReactorLive } from "./orchestration/Layers/CheckpointReactor.ts";
import { ThreadDeletionReactorLive } from "./orchestration/Layers/ThreadDeletionReactor.ts";
import { ProviderRegistryLive } from "./provider/Layers/ProviderRegistry.ts";
import { ServerSettingsLive } from "./serverSettings.ts";
import { CredentialsVaultLive } from "./credentialsVault.ts";
import { ProjectSyncServiceLive } from "./projectSync/ProjectSyncService.ts";
import { ChatImportServiceLive } from "./myComputer/import/ChatImportService.ts";
import { MyComputerServiceLive } from "./myComputer/MyComputerService.ts";
import { ComputersLifecycleLive } from "./myComputer/ComputersLifecycleLive.ts";
import { ComputerWorkspacePolicyLive } from "./myComputer/ComputerWorkspaces.ts";
import { ChatRequestsLive } from "./chatRequests/ChatRequests.ts";
import { TeamCollabLive } from "./team/TeamCollab.ts";
import { CommandGuardPolicyLive } from "./chatRequests/commandGuardPolicy.ts";
import { ProjectFaviconResolverLive } from "./project/Layers/ProjectFaviconResolver.ts";
import { RepositoryIdentityResolverLive } from "./project/Layers/RepositoryIdentityResolver.ts";
import { WorkspaceEntriesLive } from "./workspace/Layers/WorkspaceEntries.ts";
import { WorkspaceFileSystemLive } from "./workspace/Layers/WorkspaceFileSystem.ts";
import { WorkspacePathsLive } from "./workspace/Layers/WorkspacePaths.ts";
import { WorktreeCleanupLive } from "./worktreeCleanup/WorktreeCleanup.ts";
import * as GitVcsDriver from "./vcs/GitVcsDriver.ts";
import * as VcsDriverRegistry from "./vcs/VcsDriverRegistry.ts";
import * as VcsProjectConfig from "./vcs/VcsProjectConfig.ts";
import * as VcsProcess from "./vcs/VcsProcess.ts";
import * as VcsProvisioningService from "./vcs/VcsProvisioningService.ts";
import * as VcsStatusBroadcaster from "./vcs/VcsStatusBroadcaster.ts";
import * as GitWorkflowService from "./git/GitWorkflowService.ts";
import * as SourceControlProviderRegistry from "./sourceControl/SourceControlProviderRegistry.ts";
import * as PublishKeyCheck from "./projectSync/publishKeyCheck.ts";
import * as SourceControlRepositoryService from "./sourceControl/SourceControlRepositoryService.ts";
import { ProjectSetupScriptRunnerLive } from "./project/Layers/ProjectSetupScriptRunner.ts";
import { ObservabilityLive } from "./observability/Layers/Observability.ts";
import { ServerEnvironmentLive } from "./environment/Layers/ServerEnvironment.ts";
import {
  authBearerBootstrapRouteLayer,
  authBootstrapRouteLayer,
  authClientsRevokeOthersRouteLayer,
  authClientsRevokeRouteLayer,
  authClientsRouteLayer,
  authLinkRequestCreateRouteLayer,
  authLinkRequestDecideRouteLayer,
  authLinkRequestPollRouteLayer,
  authPairingLinksRevokeRouteLayer,
  authPairingLinksRouteLayer,
  authPairingCredentialRouteLayer,
  authSessionRouteLayer,
  authWebSocketTokenRouteLayer,
} from "./auth/http.ts";
import { ServerSecretStoreLive } from "./auth/Layers/ServerSecretStore.ts";
import { ServerAuthLive } from "./auth/Layers/ServerAuth.ts";
import { OrchestrationLayerLive } from "./orchestration/runtimeLayer.ts";
import {
  clearPersistedServerRuntimeState,
  makePersistedServerRuntimeState,
  persistServerRuntimeState,
} from "./serverRuntimeState.ts";
import {
  agentThreadsCreateRouteLayer,
  agentThreadsGetRouteLayer,
  agentThreadsListRouteLayer,
  agentThreadsReleaseRouteLayer,
  agentThreadsCallPersonRouteLayer,
  agentThreadsPersonNotNeededRouteLayer,
  agentThreadsSendMessageRouteLayer,
} from "./agentThreads/http.ts";
import {
  orchestrationDispatchRouteLayer,
  orchestrationSnapshotRouteLayer,
} from "./orchestration/http.ts";
import {
  authWebSocketTicketRouteLayer,
  oauthTokenRouteLayer,
  orchestrationShellRouteLayer,
  orchestrationThreadDetailRouteLayer,
  orchestrationThreadBoundedRouteLayer,
  orchestrationThreadHistoryRouteLayer,
} from "./compat/mobileCompatRoutes.ts";
import {
  channelsNotifyRouteLayer,
  managerAssistantAccessRouteLayer,
  managerAssistantPresetRouteLayer,
  managerAssistantTeamUpdateRouteLayer,
  managerAssistantRevokeRouteLayer,
  managerAssistantSetupChatRouteLayer,
  managerAssistantFileReadRouteLayer,
  managerAssistantFileWriteRouteLayer,
  managerAssistantOverviewRouteLayer,
  managerAssistantsCreateRouteLayer,
  managerAssistantChatRouteLayer,
  managerAssistantConversationCreateRouteLayer,
  managerAssistantTelegramPairRouteLayer,
  managerAssistantTelegramGroupsGetRouteLayer,
  managerAssistantTelegramGroupsSetRouteLayer,
  managerAssistantTelegramSharedRouteLayer,
  managerAssistantSlackInstallStartRouteLayer,
  managerAssistantSlackInstallStatusRouteLayer,
  managerAssistantSlackInstallDeleteRouteLayer,
  managerAssistantSlackDeviceSyncRouteLayer,
  managerAssistantSlackDeviceDeleteRouteLayer,
  managerAssistantTelegramTestRouteLayer,
  managerAssistantsListRouteLayer,
  managerAssistantTelegramRouteLayer,
  managerAssistantSlackRouteLayer,
  managerConnectorBindingsListRouteLayer,
  managerConnectorBindingsRemoveRouteLayer,
  managerConnectorBindingsUpsertRouteLayer,
  managerMcpDeleteRouteLayer,
  managerMcpGetRouteLayer,
  managerMcpRouteLayer,
  managerAssistantScheduledTurnRouteLayer,
  managerAssistantChatsRouteLayer,
  managerAssistantDeleteRouteLayer,
  managerAssistantsDeletedRouteLayer,
  managerAssistantRestoreRouteLayer,
  managerAssistantAppsGetRouteLayer,
  managerAssistantMailRouteLayer,
  managerAssistantAvatarGetRouteLayer,
  managerAssistantAvatarSetRouteLayer,
  managerAssistantAvatarGenerateRouteLayer,
  managerAssistantAppsPutRouteLayer,
  managerAssistantInstructionsGetRouteLayer,
  managerAssistantInstructionsResolveRouteLayer,
  managerAssistantSlackChannelsGetRouteLayer,
  managerAssistantSlackChannelsPutRouteLayer,
  managerAssistantSlackDefaultRouteLayer,
  managerProposalResolveRouteLayer,
  managerProposalsRouteLayer,
  managerTokensCreateRouteLayer,
  managerTokensListRouteLayer,
  managerTokensRevokeRouteLayer,
} from "./manager/http.ts";
import { ManagerAssistantBootstrapLive, ManagerLayerLive } from "./manager/runtimeLayer.ts";
import { HarnessAsksLive } from "./personAsks/harnessAsks.ts";
import { PersonAsksLive } from "./personAsks/PersonAsks.ts";
import { PersonAsksRestoreLive } from "./personAsks/restoreLive.ts";
import { CloneIdentityRotationLive } from "./cloneIdentity.ts";
import { AiProviderKeysLive } from "./aiProviders/AiProviderKeys.ts";
import {
  aiProvidersListRouteLayer,
  aiProvidersRemoveRouteLayer,
  aiProvidersSetRouteLayer,
  aiProvidersTestRouteLayer,
  assistantDefaultAiRouteLayer,
  assistantLlmHarnessRouteLayer,
  assistantSignInStartRouteLayer,
  assistantSignInStatusRouteLayer,
  assistantSignInCancelRouteLayer,
  assistantHermesUpdateRouteLayer,
  assistantLlmModelsRouteLayer,
  assistantLlmSetRouteLayer,
  assistantLlmStatusRouteLayer,
} from "./manager/assistantLlmHttp.ts";
import { pluginPanelRouteLayer } from "./plugins/http.ts";
import { PluginRegistryLive } from "./plugins/PluginRegistry.ts";
import { PluginRuntimeLive } from "./plugins/PluginRuntime.ts";
import { ReminderSchedulerLive } from "./reminders/Layers/ReminderScheduler.ts";
import { NetService } from "@t3tools/shared/Net";
import { installStartupGate } from "./startupGate.ts";
import { guardUpgradeSockets } from "./networkErrorGuard.ts";
import { portPreviewLayer } from "./portPreviewHttp.ts";
import { warmOfficeEngineCompression } from "./officeEngineAssets.ts";
import { disableTailscaleServe, ensureTailscaleServe } from "@t3tools/tailscale";

const OFFICE_ENGINE_WARM_DELAY_MS = 20_000;

const PtyAdapterLive = Layer.unwrap(
  Effect.gen(function* () {
    if (typeof Bun !== "undefined") {
      const BunPTY = yield* Effect.promise(() => import("./terminal/Layers/BunPTY.ts"));
      return BunPTY.layer;
    } else {
      const NodePTY = yield* Effect.promise(() => import("./terminal/Layers/NodePTY.ts"));
      return NodePTY.layer;
    }
  }),
);

const HttpServerLive = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig;
    if (typeof Bun !== "undefined") {
      const BunHttpServer = yield* Effect.promise(
        () => import("@effect/platform-bun/BunHttpServer"),
      );
      return BunHttpServer.layer({
        port: config.port,
        ...(config.host ? { hostname: config.host } : {}),
      });
    } else {
      const [NodeHttpServer, NodeHttp] = yield* Effect.all([
        Effect.promise(() => import("@effect/platform-node/NodeHttpServer")),
        Effect.promise(() => import("node:http")),
      ]);
      // Шлюз отвечает «Starting your computer…», пока демон собирает сервисы:
      // иначе запросы, пришедшие между listen() и serve(), висят без ответа.
      return NodeHttpServer.layer(
        () => {
          const server = NodeHttp.createServer();
          // First: an upgrade socket reset before `ws` takes it must not kill the daemon.
          guardUpgradeSockets(server);
          installStartupGate(server);
          return server;
        },
        {
          host: config.host,
          port: config.port,
        },
      );
    }
  }),
);

const PlatformServicesLive = Layer.unwrap(
  Effect.gen(function* () {
    if (typeof Bun !== "undefined") {
      const { layer } = yield* Effect.promise(() => import("@effect/platform-bun/BunServices"));
      return layer;
    } else {
      const { layer } = yield* Effect.promise(() => import("@effect/platform-node/NodeServices"));
      return layer;
    }
  }),
);

const ReactorLayerLive = Layer.empty.pipe(
  // The Uno chat's Hermes, started before its first message; rides the
  // provider command reactor's queue (manager/assistantPrewarm.ts).
  Layer.provideMerge(AssistantPrewarmLive),
  Layer.provideMerge(OrchestrationReactorLive),
  Layer.provideMerge(ProviderRuntimeIngestionLive),
  // Continues a "busy" / "didn't answer" turn by itself (ingestion asks it).
  Layer.provideMerge(TurnAutoRetryLive),
  Layer.provideMerge(ProviderCommandReactorLive),
  // Chats next to a busy one get their own copy, joined back after the turn
  // (parallelChats/). Below the provider command reactor, which asks it first.
  Layer.provideMerge(ParallelChatsLive),
  Layer.provideMerge(CheckpointReactorLive),
  Layer.provideMerge(ThreadDeletionReactorLive),
  Layer.provideMerge(RuntimeReceiptBusLive),
);

const ProviderSessionDirectoryLayerLive = ProviderSessionDirectoryLive.pipe(
  Layer.provide(ProviderSessionRuntimeRepositoryLive),
);

// `ProviderAdapterRegistryLive` is now a facade that resolves kind → adapter
// by looking up the default `ProviderInstance` per driver in the instance
// registry. Adapter construction itself moved inside each driver's
// `create()`; `ProviderEventLoggersLive` owns the shared native/canonical
// NDJSON writers and is provided at the outer runtime layer so both
// `ProviderService` and the per-instance drivers read the same logger pair.
// The live-harness cap follows the machine's RAM (`harnessBudget.ts`).
const ProviderServiceBudgetedLive = Layer.unwrap(
  Effect.sync(() =>
    makeProviderServiceLive({ maxLiveProcesses: currentHarnessBudget().maxLiveProcesses }),
  ),
);

const ProviderLayerLive = ProviderServiceBudgetedLive.pipe(
  // Restricted assistants' chats run their harness in the sandbox, or not at
  // all (assistants/assistantSandboxPolicy.ts). Without this layer every chat
  // would run open: keep it here. Merged: the provider command reactor asks
  // it too (no harness title runs for sandboxed chats).
  Layer.provideMerge(AssistantHarnessSandboxPolicyLive),
  // A chat whose project is on the person's computer runs its harness here
  // with the workspace_* tools there, or is refused (computers lifecycle).
  Layer.provideMerge(ComputerWorkspacePolicyLive.pipe(Layer.provide(MyComputerServiceLive))),
  // A chat started here at a cloud chat's request is held to the rules of
  // this computer by its harness, or not run (chatRequests/).
  Layer.provideMerge(CommandGuardPolicyLive),
  Layer.provide(ProviderAdapterRegistryLive),
  Layer.provideMerge(ProviderSessionDirectoryLayerLive),
);

const PersistenceLayerLive = Layer.empty.pipe(Layer.provideMerge(SqlitePersistenceLayerLive));

const VcsDriverRegistryLayerLive = VcsDriverRegistry.layer.pipe(
  Layer.provide(VcsProjectConfig.layer),
);

const SourceControlProviderRegistryLayerLive = SourceControlProviderRegistry.layer.pipe(
  Layer.provide(
    Layer.mergeAll(AzureDevOpsCli.layer, BitbucketApi.layer, GitHubCli.layer, GitLabCli.layer),
  ),
  Layer.provideMerge(GitVcsDriver.layer),
  Layer.provideMerge(VcsDriverRegistryLayerLive),
);

const GitManagerLayerLive = GitManager.layer.pipe(
  Layer.provideMerge(ProjectSetupScriptRunnerLive),
  Layer.provideMerge(GitVcsDriver.layer),
  Layer.provideMerge(SourceControlProviderRegistryLayerLive),
  Layer.provideMerge(TextGeneration.layer),
);

const GitLayerLive = Layer.empty.pipe(
  Layer.provideMerge(GitManagerLayerLive),
  Layer.provideMerge(GitVcsDriver.layer),
);

const GitWorkflowLayerLive = GitWorkflowService.layer.pipe(
  Layer.provideMerge(VcsDriverRegistryLayerLive),
  Layer.provideMerge(GitLayerLive),
);

const SourceControlRepositoryServiceLayerLive = SourceControlRepositoryService.layer.pipe(
  Layer.provide(PublishKeyCheck.layer),
  Layer.provideMerge(GitVcsDriver.layer),
  Layer.provideMerge(SourceControlProviderRegistryLayerLive),
);

const VcsLayerLive = Layer.empty.pipe(
  Layer.provideMerge(VcsProjectConfig.layer),
  Layer.provideMerge(VcsDriverRegistryLayerLive),
  Layer.provideMerge(VcsProvisioningService.layer.pipe(Layer.provide(VcsDriverRegistryLayerLive))),
  Layer.provideMerge(GitWorkflowLayerLive),
  Layer.provideMerge(SourceControlRepositoryServiceLayerLive),
  Layer.provideMerge(VcsStatusBroadcaster.layer.pipe(Layer.provide(GitWorkflowLayerLive))),
);

const CheckpointStoreLayerLive = CheckpointStoreLive.pipe(
  Layer.provide(VcsDriverRegistryLayerLive),
);

const CheckpointingLayerLive = Layer.empty.pipe(
  Layer.provideMerge(CheckpointDiffQueryLive),
  // "Continue on <machine>" snapshots and restores working trees through the
  // checkpoint store, so its transport lives next to it.
  Layer.provideMerge(
    ContinueTransportLive.pipe(
      Layer.provide(CheckpointStoreLayerLive),
      Layer.provide(VcsDriverRegistryLayerLive),
    ),
  ),
  Layer.provideMerge(CheckpointStoreLayerLive),
);

const TerminalLayerLive = TerminalManagerLive.pipe(Layer.provide(PtyAdapterLive));

const WorkspaceEntriesLayerLive = WorkspaceEntriesLive.pipe(
  Layer.provide(WorkspacePathsLive),
  Layer.provideMerge(VcsDriverRegistryLayerLive),
);

const WorkspaceFileSystemLayerLive = WorkspaceFileSystemLive.pipe(
  Layer.provide(WorkspacePathsLive),
  Layer.provide(WorkspaceEntriesLayerLive),
);

const WorkspaceLayerLive = Layer.mergeAll(
  WorkspacePathsLive,
  WorkspaceEntriesLayerLive,
  WorkspaceFileSystemLayerLive,
);

/**
 * The workspace registry (machines, grants, claims, cross-environment requests)
 * and the Uno cloud client for the account behind it. Both sit above
 * persistence and server settings in the runtime pipe: the registry needs the
 * same `SqlClient` as everything else, and the cloud client reads the account
 * API key out of settings.
 */
const WorkspaceRegistryLayerLive = Layer.mergeAll(
  WorkspaceServiceLive.pipe(Layer.provideMerge(WorkspaceRegistryRepositoryLive)),
  // The account's computers; chats on another computer go through it
  // (remoteComputers/, assistants D) — the manager and the agent bridge read it.
  RemoteComputersServiceLive.pipe(Layer.provideMerge(UnoCloudServiceLive)),
  // "This computer" reads the same account key and this machine's box id
  // (UnoBoxIdentity, provided further down the runtime pipe).
  UnoComputerServiceLive,
  // Files app: file manager + public share links (`file_shares` table), and
  // Files → Recent on top of it (state dir + the chats' turn summaries).
  FilesRecentServiceLive.pipe(
    Layer.provideMerge(FilesServiceLive.pipe(Layer.provide(FileSharesRepositoryLive))),
  ),
  // Programs found on this machine: same key and box id, plus ServerConfig.
  // "What is using my computer" reads the same scan to name apps and containers.
  ComputerResourcesServiceLive.pipe(Layer.provideMerge(MachineAppsServiceLive)),
  // Home's "AI plan limits": the Claude Code / Codex sign-ins on this machine
  // (settings for their homes, the state dir for the last numbers).
  PlanLimitsServiceLive,
);

const AuthLayerLive = ServerAuthLive.pipe(
  Layer.provideMerge(PersistenceLayerLive),
  Layer.provide(ServerSecretStoreLive),
);

const ProviderRuntimeLayerLive = Layer.mergeAll(
  ProviderSessionReaperLive,
  PromptSuggestionStoreLive,
).pipe(Layer.provideMerge(ProviderLayerLive), Layer.provideMerge(OrchestrationLayerLive));

const RuntimeCoreDependenciesLive = ReactorLayerLive.pipe(
  // Assistant bootstrap (project/workspace/token) runs above the manager
  // layer so it can consume its services during startup. The reminder
  // scheduler is merged in here (rather than as its own pipe step, which would
  // exceed `.pipe`'s 20-arg limit); both need ManagerLayerLive + persistence
  // provided further down this pipe to satisfy their requirements.
  Layer.provideMerge(
    Layer.mergeAll(
      ManagerAssistantBootstrapLive,
      // Memory-snapshot clones: rotate the cookie key + environment id in
      // place on SIGUSR2 from uno-work-identity (cloneIdentity.ts).
      CloneIdentityRotationLive,
      ReminderSchedulerLive,
      // A chat stopped at the plan's limit goes on after the reset; needs the
      // engine and plan limits provided further down this pipe.
      PlanResumeLive,
      ThreadSearchLive,
      // `/goal`: turns on until the goal is met; needs the engine and providers.
      ThreadGoalLive,
      DatabaseCompactorLive,
      // Dev mode: a chat's PR row and auto-settle after the merge; reads
      // through the source-control providers provided further down this pipe.
      // The Pull requests page (list, viewer, actions) over the same providers.
      PullRequestsLive.pipe(Layer.provideMerge(ThreadPullRequestsLive)),
      SelfWatchdogLive,
      // Economy mode: tells the console what is going on inside (clients,
      // agent turns, always-on apps, next reminder); needs auth sessions,
      // providers and settings provided further down this pipe.
      EconomyPresenceLive,
      // Plugin runtime consumes the registry plus the orchestration engine
      // provided further down this pipe (same positioning as the manager).
      PluginRuntimeLive,
      // App SDK: local App API for apps on this machine (docs/app-sdk.md) —
      // starts tasks through the same engine, forwards chat with the gateway key.
      AppSdkServiceLive,
      // "On all my computers": projects synced through the Uno cloud, keys
      // through the Uno vault (projectSync/); listens to agents' turns.
      ProjectSyncServiceLive,
      // "Connect my computer": the person's own computers through the console,
      // and their chats from Claude Code, Codex and OpenCode through that tunnel.
      // Computers lifecycle (computers/): what each own computer is for, its work.
      Layer.mergeAll(
        ChatImportServiceLive,
        // A cloud chat asks to start a chat on the person's computer: the
        // request folder there, Start / Decline here (chatRequests/). T51:
        // the people of a project — shared chats, colleagues' requests (team/).
        TeamCollabLive.pipe(
          Layer.provide(ProjectSyncServiceLive),
          Layer.provideMerge(ChatRequestsLive),
        ),
        // computers lifecycle: the backend's live layer (CONTRACT.md §2, §7):
        // purposes at the console, open a folder there, continue in the
        // cloud, bring work over (myComputer/ComputersLifecycleLive.ts).
        ComputersLifecycleLive.pipe(
          Layer.provide(ChatImportServiceLive),
          Layer.provide(ProjectSyncServiceLive),
        ),
      ).pipe(Layer.provideMerge(MyComputerServiceLive)),
      // Onboarding "Connect your tools" (console connectors, machine token) and
      // "Give it your material" (reading jobs, gateway key + Cloud storage).
      ConnectorsServiceLive,
      // GitHub of the account for git on this computer: state, "Connect
      // GitHub", and the git credential helper on a cloud computer.
      GithubAccountServiceLive,
      // "Email for your AI": the computer's mailbox address and its rename.
      AgentMailServiceLive,
      MaterialsServiceLive,
      // "New assistant": Uno AI drafts the assistant from one sentence.
      AssistantDraftServiceLive,
      // The team of assistants: their profiles, helpers within their rights,
      // question cards and the setup chat (manager + Inbox further down);
      // the mailbox address for each assistant's own email.
      AssistantTeamLive.pipe(Layer.provide(AgentMailServiceLive)),
      // "Join my calls": an assistant sends the Notetaker to the person's
      // calls (Google Calendar → the App Store app → events back over the
      // App API, which finds it through appSdk/appCallsBridge.ts).
      AssistantCallsServiceLive,
      // Automations: pulls this computer's queue of events from the console
      // (machine token, long-poll) and wakes the assistant for each one.
      AutomationEventLoopLive,
      // What the chats' harnesses ask the person, on their other devices too.
      HarnessAsksLive,
      // Chat-copy (worktree) cleanup; sits below the reactors so the provider
      // command reactor can bring a removed copy back on the next message.
      WorktreeCleanupLive,
    ),
  ),
  // Manager tool layer (MCP surface for the manager brain). Sits above the
  // orchestration/persistence layers provided further down this pipe so it
  // shares the same engine and SqlClient instances.
  Layer.provideMerge(
    // Inbox: agents' and apps' news for the person. Below the App SDK (apps
    // post through it) and above orchestration (it listens to the events).
    // Above the manager layer: a chat whose assistant reports its outcome
    // gets no "Finished" item of its own (AssistantPushService).
    // Requests to the person across the account (personAsks/) are below the
    // manager layer: its messenger buttons and theirs must not double.
    InboxServiceLive.pipe(
      Layer.provideMerge(ManagerLayerLive.pipe(Layer.provideMerge(PersonAsksLive))),
    ),
  ),
  // Core Services
  Layer.provideMerge(CheckpointingLayerLive),
  Layer.provideMerge(SourceControlProviderRegistryLayerLive),
  Layer.provideMerge(GitLayerLive),
  Layer.provideMerge(VcsLayerLive),
  Layer.provideMerge(
    Layer.mergeAll(
      ProviderRuntimeLayerLive,
      // Keeps Claude Code and Codex current (agentAutoUpdate.ts). Above the
      // provider registry, settings and network layers it reads.
      AgentAutoUpdateLive,
    ),
  ),
  // Health probe shares the persistence SqlClient provided below; merged with
  // the terminal layer and the plugin registry (consumed by ws.ts and the
  // plugin runtime above) to stay inside `.pipe`'s 20-arg limit.
  Layer.provideMerge(
    Layer.mergeAll(
      TerminalLayerLive,
      HealthCheck.layer,
      PluginRegistryLive,
      WorkspaceRegistryLayerLive,
      // Install / sign-in jobs for harness CLIs; reads settings and re-probes
      // through the provider registry, both provided further down this pipe.
      HarnessSetupLive,
      // Settings → Harnesses RPCs (list / test / secrets / install).
      CustomHarnessServiceLive,
    ),
  ),
  Layer.provideMerge(PersistenceLayerLive),
  Layer.provideMerge(KeybindingsLive),
  Layer.provideMerge(ProviderRegistryLive),
  // The instance registry is the new routing keystone — text generation,
  // adapter lookup, and runtime ingestion all resolve `ProviderInstanceId`
  // through this layer. Built-in drivers come from `BUILT_IN_DRIVERS`;
  // `providerInstances` hydration merges `settings.providers.<kind>`
  // with explicit `providerInstances` entries on boot.
  // `~/.uno/harnesses/*.json` (custom harnesses registered as files) is
  // provided into the hydration, which merges them into the registry.
  Layer.provideMerge(
    ProviderInstanceRegistryHydrationLive.pipe(
      Layer.provideMerge(CustomHarnessFilesLive.pipe(Layer.provide(ServerSecretStoreLive))),
    ),
  ),
  // Shared native/canonical NDJSON writers used by both the per-instance
  // drivers (native stream, written from inside each `<X>Adapter`) and
  // `ProviderService` (canonical stream, written after event normalization).
  // Provided once at the runtime level so every consumer sees the same
  // logger instances.
  // Custom MCP servers (settings.mcpServers) share the slot: every driver
  // reads the live list when it starts a session.
  // So do an assistant's projects (assistants/assistantProjects.ts): the
  // Hermes driver puts them into its system prompt. It reads two tables, so
  // it takes the persistence layer itself (the same instance: memoized).
  Layer.provideMerge(
    Layer.mergeAll(
      ProviderEventLoggersLive,
      CustomMcpServersLive,
      AssistantProjectsLive.pipe(Layer.provide(PersistenceLayerLive)),
    ),
  ),
  // `OpenCodeDriver.create()` yields `OpenCodeRuntime`; previously the old
  // `ProviderRegistryLive` pulled `OpenCodeRuntimeLive` in for itself, but
  // the rewritten registry reads snapshots off the instance registry and
  // no longer transitively provides it. Exposing it at the runtime level
  // keeps a single Live for all opencode consumers.
  Layer.provideMerge(OpenCodeRuntimeLive),
  // Vault shares this slot with settings to stay inside `.pipe`'s 20-arg limit.
  Layer.provideMerge(Layer.mergeAll(ServerSettingsLive, CredentialsVaultLive)),
  Layer.provideMerge(WorkspaceLayerLive),
  Layer.provideMerge(ProjectFaviconResolverLive),
  Layer.provideMerge(RepositoryIdentityResolverLive),
  // The descriptor reports the machine kind, which on a box comes from the
  // box identity. Its dependencies are the same memoized Live layers the
  // runtime builds further down this pipe.
  Layer.provideMerge(
    ServerEnvironmentLive.pipe(
      Layer.provideMerge(
        UnoBoxIdentityLive.pipe(
          Layer.provide(ServerSettingsLive),
          Layer.provide(ServerSecretStoreLive),
        ),
      ),
    ),
  ),
  Layer.provideMerge(AuthLayerLive),
);

const RuntimeDependenciesLive = RuntimeCoreDependenciesLive.pipe(
  // Misc.
  // Usage events go to the Uno console with this computer's token (TELEMETRY.md).
  Layer.provideMerge(AnalyticsServiceLayerLive.pipe(Layer.provide(ServerSettingsLive))),
  Layer.provideMerge(OpenLive),
  Layer.provideMerge(ServerLifecycleEventsLive),
  Layer.provideMerge(BrowserBridgeLive),
  // Uno-идентичность агентских сессий: scoped agent-токен бокса в env
  // харнесов. Зависимости даём тем же экземплярам Live-слоёв (memoized).
  Layer.provideMerge(
    UnoAgentAccessLive.pipe(
      Layer.provide(ServerSettingsLive),
      Layer.provide(ServerSecretStoreLive),
    ),
  ),
  // Ключ шлюза для окружения харнессов — ключ аккаунта агенту не отдаём.
  Layer.provideMerge(
    UnoGatewayKeyLive.pipe(Layer.provide(ServerSettingsLive), Layer.provide(ServerSecretStoreLive)),
  ),
  // Keys the person brought for other AI providers (the assistant's "Your
  // key"): same secret store; read by the Hermes driver and the routes.
  Layer.provideMerge(AiProviderKeysLive.pipe(Layer.provide(ServerSecretStoreLive))),
  // Network (the sidebar's shield): the person's proxy in the environment of
  // everything Uno Work starts. Built before the layers that spawn children.
  Layer.provideMerge(
    NetworkServiceLive.pipe(
      Layer.provide(ServerSettingsLive),
      Layer.provide(ServerSecretStoreLive),
    ),
  ),
  Layer.provideMerge(ServerBrowserLive),
  Layer.provide(NetService.layer),
);

const RuntimeServicesLive = ServerRuntimeStartupLive.pipe(
  Layer.provideMerge(RuntimeDependenciesLive),
);

const jarvisRoutesLayer = Layer.merge(jarvisStreamRouteLayer, jarvisVisualRouteLayer);

export const makeRoutesLayer = Layer.mergeAll(
  authBearerBootstrapRouteLayer,
  authBootstrapRouteLayer,
  authClientsRevokeOthersRouteLayer,
  authClientsRevokeRouteLayer,
  authClientsRouteLayer,
  authLinkRequestCreateRouteLayer,
  authLinkRequestDecideRouteLayer,
  authLinkRequestPollRouteLayer,
  authPairingLinksRevokeRouteLayer,
  authPairingLinksRouteLayer,
  authPairingCredentialRouteLayer,
  authSessionRouteLayer,
  authWebSocketTokenRouteLayer,
  // Root on the box mints a browser session without starting the CLI.
  localPairingRouteLayer,
  // Mobile-compat: поверхность апстримного T3-клиента (мобилка из сторов).
  authWebSocketTicketRouteLayer,
  oauthTokenRouteLayer,
  orchestrationShellRouteLayer,
  orchestrationThreadDetailRouteLayer,
  orchestrationThreadBoundedRouteLayer,
  orchestrationThreadHistoryRouteLayer,
  agentThreadsCreateRouteLayer,
  agentThreadsGetRouteLayer,
  agentThreadsListRouteLayer,
  agentThreadsReleaseRouteLayer,
  agentThreadsCallPersonRouteLayer,
  agentThreadsPersonNotNeededRouteLayer,
  agentThreadsSendMessageRouteLayer,
  attachmentsRouteLayer,
  officeEngineRouteLayer,
  officeEngineStatusRouteLayer,
  officeEngineInstallRouteLayer,
  selfUpdateStatusRouteLayer,
  selfUpdateAgentsRouteLayer,
  selfUpdateStartRouteLayer,
  selfUpdateCancelRouteLayer,
  fixWorkPrepareRouteLayer,
  homeSuggestionsRouteLayer,
  jarvisRoutesLayer,
  browserBridgeCommandRouteLayer,
  browserBridgeLoginRouteLayer,
  browserBridgeCommandResultRouteLayer,
  browserBridgeOpenRouteLayer,
  channelsNotifyRouteLayer,
  managerAssistantAccessRouteLayer,
  managerAssistantPresetRouteLayer,
  managerAssistantTeamUpdateRouteLayer,
  managerAssistantRevokeRouteLayer,
  managerAssistantSetupChatRouteLayer,
  managerAssistantFileReadRouteLayer,
  managerAssistantFileWriteRouteLayer,
  managerAssistantOverviewRouteLayer,
  managerAssistantsCreateRouteLayer,
  managerAssistantChatRouteLayer,
  managerAssistantConversationCreateRouteLayer,
  managerAssistantTelegramPairRouteLayer,
  managerAssistantTelegramGroupsGetRouteLayer,
  managerAssistantTelegramGroupsSetRouteLayer,
  managerAssistantTelegramSharedRouteLayer,
  managerAssistantSlackInstallStartRouteLayer,
  managerAssistantSlackInstallStatusRouteLayer,
  managerAssistantSlackInstallDeleteRouteLayer,
  managerAssistantSlackDeviceSyncRouteLayer,
  managerAssistantSlackDeviceDeleteRouteLayer,
  managerAssistantTelegramTestRouteLayer,
  assistantLlmStatusRouteLayer,
  assistantLlmSetRouteLayer,
  assistantLlmModelsRouteLayer,
  assistantLlmHarnessRouteLayer,
  assistantSignInStartRouteLayer,
  assistantSignInStatusRouteLayer,
  assistantSignInCancelRouteLayer,
  assistantHermesUpdateRouteLayer,
  assistantDefaultAiRouteLayer,
  aiProvidersListRouteLayer,
  aiProvidersSetRouteLayer,
  aiProvidersRemoveRouteLayer,
  aiProvidersTestRouteLayer,
  managerAssistantsListRouteLayer,
  managerAssistantTelegramRouteLayer,
  managerAssistantSlackRouteLayer,
  managerConnectorBindingsListRouteLayer,
  managerConnectorBindingsRemoveRouteLayer,
  managerConnectorBindingsUpsertRouteLayer,
  managerMcpDeleteRouteLayer,
  managerMcpGetRouteLayer,
  managerMcpRouteLayer,
  managerAssistantScheduledTurnRouteLayer,
  managerAssistantChatsRouteLayer,
  managerAssistantDeleteRouteLayer,
  managerAssistantsDeletedRouteLayer,
  managerAssistantRestoreRouteLayer,
  managerAssistantAppsGetRouteLayer,
  managerAssistantMailRouteLayer,
  managerAssistantAvatarGetRouteLayer,
  managerAssistantAvatarSetRouteLayer,
  managerAssistantAvatarGenerateRouteLayer,
  managerAssistantAppsPutRouteLayer,
  managerAssistantInstructionsGetRouteLayer,
  managerAssistantInstructionsResolveRouteLayer,
  managerAssistantSlackChannelsGetRouteLayer,
  managerAssistantSlackChannelsPutRouteLayer,
  managerAssistantSlackDefaultRouteLayer,
  managerProposalResolveRouteLayer,
  managerProposalsRouteLayer,
  managerTokensCreateRouteLayer,
  managerTokensListRouteLayer,
  managerTokensRevokeRouteLayer,
  orchestrationDispatchRouteLayer,
  orchestrationSnapshotRouteLayer,
  healthRouteLayer,
  otlpTracesProxyRouteLayer,
  pluginPanelRouteLayer,
  projectFaviconRouteLayer,
  secretsRequestRouteLayer,
  secretsResultRouteLayer,
  serverEnvironmentRouteLayer,
  staticAndDevRouteLayer,
  websocketRpcRouteLayer,
  filesRawRouteLayer,
  filesRawPutRouteLayer,
  filesOfficeVersionsRouteLayer,
  previewSiteIssueRouteLayer,
  previewSiteFileRouteLayer,
  ...filesShareRouteLayers,
  ...unoWorkRouteLayers,
  // Chats an assistant of another computer of the account starts here, and
  // the sidebar's "started by <assistant>" (assistants D).
  ...remoteComputersRouteLayers,
  warmStatusRouteLayer,
  ...setupToolsRouteLayers,
  ...assistantCallsRouteLayers,
  ...automationsRouteLayers,
  ...networkRouteLayers,
  // An assistant moves to another computer of the account (10.11).
  ...assistantMoveRouteLayers,
  // Canonical Onboarding metadata-only local scanner (Wave 2 Track 2A).
  ...onboardingRouteLayers,
  // The console knocks with a one-time ticket: a bot reads on the person's computer.
  computerTicketRouteLayer,
  // …and the executor of its task works there, with the pass of that task.
  botHandsRouteLayer,
).pipe(
  Layer.provide(browserApiCorsLayer),
  // Provided last, so built first: the outermost global middleware. A request
  // for a port's address ("Your site", portPreviewHttp.ts) never reaches the
  // routes or the CORS answers.
  Layer.provide(portPreviewLayer),
);

export const makeServerLayer = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig;

    fixPath();
    // Uno Work's own Node.js (~/.uno/node, brought by Install when the
    // machine has none) last on PATH, before any provider copies the env.
    process.env.PATH = withManagedNodeOnPath(process.env, OS.homedir()).PATH;
    // Before any layer can start a child: the flag must not reach them.
    takeWatchdogExitFlagAtStart();

    const httpListeningLayer = Layer.effectDiscard(
      Effect.gen(function* () {
        yield* HttpServer.HttpServer;
        const startup = yield* ServerRuntimeStartup;
        yield* startup.markHttpListening;
        // Compressed copies of the office engine's big files, made in the
        // background once the machine has settled (officeEngineAssets.ts).
        setTimeout(
          () => void warmOfficeEngineCompression(config.officeEngineDir),
          OFFICE_ENGINE_WARM_DELAY_MS,
        ).unref();
      }),
    );
    const runtimeStateLayer = Layer.effectDiscard(
      Effect.acquireRelease(
        Effect.gen(function* () {
          const server = yield* HttpServer.HttpServer;
          const address = server.address;
          if (typeof address === "string" || !("port" in address)) {
            return;
          }

          const state = makePersistedServerRuntimeState({
            config,
            port: address.port,
          });
          yield* persistServerRuntimeState({
            path: config.serverRuntimeStatePath,
            state,
          });
        }),
        () => clearPersistedServerRuntimeState(config.serverRuntimeStatePath),
      ),
    );
    const tailscaleServeLayer = config.tailscaleServeEnabled
      ? Layer.effectDiscard(
          Effect.acquireRelease(
            Effect.gen(function* () {
              const server = yield* HttpServer.HttpServer;
              const address = server.address;
              if (typeof address === "string" || !("port" in address)) {
                return null;
              }

              const localPort = address.port;
              return yield* ensureTailscaleServe({
                localPort,
                servePort: config.tailscaleServePort,
                localHost: "127.0.0.1",
              }).pipe(
                Effect.as({ localPort, servePort: config.tailscaleServePort }),
                Effect.tap(() =>
                  Effect.logInfo("Tailscale Serve configured", {
                    localPort,
                    servePort: config.tailscaleServePort,
                  }),
                ),
                Effect.catch((cause) =>
                  Effect.logWarning("Failed to configure Tailscale Serve", {
                    cause,
                    localPort,
                    servePort: config.tailscaleServePort,
                  }).pipe(Effect.as(null)),
                ),
              );
            }),
            (configured) =>
              configured
                ? disableTailscaleServe({ servePort: configured.servePort }).pipe(
                    Effect.tap(() =>
                      Effect.logInfo("Tailscale Serve disabled", {
                        servePort: configured.servePort,
                      }),
                    ),
                    Effect.catch((cause) =>
                      Effect.logWarning("Failed to disable Tailscale Serve", {
                        cause,
                        servePort: configured.servePort,
                      }),
                    ),
                  )
                : Effect.void,
          ),
        )
      : Layer.empty;

    const serverApplicationLayer = Layer.mergeAll(
      HttpRouter.serve(makeRoutesLayer, {
        disableLogger: !config.logWebSocketEvents,
      }),
      httpListeningLayer,
      runtimeStateLayer,
      tailscaleServeLayer,
      // Requests from before a restart: needs the tools the routes use.
      PersonAsksRestoreLive,
    );

    return serverApplicationLayer.pipe(
      Layer.provideMerge(RuntimeServicesLive),
      Layer.provideMerge(HttpServerLive),
      Layer.provide(ObservabilityLive),
      Layer.provideMerge(FetchHttpClient.layer),
      Layer.provideMerge(VcsProcess.layer),
      Layer.provideMerge(PlatformServicesLive),
    );
  }),
);

// Important: Only `ServerConfig` should be provided by the CLI layer!!! Don't let other requirements leak into the launch layer.
export const runServer = Layer.launch(makeServerLayer) satisfies Effect.Effect<
  never,
  any,
  ServerConfig
>;
