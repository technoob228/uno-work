import {
  type GitActionProgressEvent,
  type GitRunStackedActionInput,
  type GitRunStackedActionResult,
  type VcsStatusResult,
  type VcsStatusStreamEvent,
  type LocalApi,
  ORCHESTRATION_WS_METHODS,
  type ServerSettingsPatch,
  type UnoTranscribeStreamEvent,
  type UnoTranscribeStreamSessionInput,
  WS_METHODS,
} from "@t3tools/contracts";
import { applyGitStatusStreamEvent } from "@t3tools/shared/git";
import { Effect, Stream } from "effect";

import { type WsRpcProtocolClient } from "./protocol";
import { resetWsReconnectBackoff } from "./wsConnectionState";
import { WsTransport } from "./wsTransport";

type RpcTag = keyof WsRpcProtocolClient & string;
type RpcMethod<TTag extends RpcTag> = WsRpcProtocolClient[TTag];
type RpcInput<TTag extends RpcTag> = Parameters<RpcMethod<TTag>>[0];

interface StreamSubscriptionOptions {
  readonly onResubscribe?: () => void;
  /**
   * Asked before re-subscribing after the connection dropped. Returning false
   * parks the subscription instead (`onSuspended` fires); its owner re-opens
   * it when it is needed again.
   */
  readonly shouldResubscribe?: () => boolean;
  readonly onSuspended?: () => void;
}

interface ResumableStreamSubscriptionOptions extends StreamSubscriptionOptions {
  /**
   * Read before every (re)subscribe: the last sequence this subscriber applied.
   * The server then replays only the gap (or sends a snapshot when it cannot).
   */
  readonly resumeFrom?: () => number | null;
}

type ResumableStreamEvent<TTag extends RpcTag> =
  RpcMethod<TTag> extends (input: any, options?: any) => Stream.Stream<infer TEvent, any, any>
    ? TEvent
    : never;

function withResumeCursor<TInput extends object>(
  input: TInput,
  resumeFrom: (() => number | null) | undefined,
): TInput & { readonly fromSequenceExclusive?: number } {
  const cursor = resumeFrom?.() ?? null;
  return cursor !== null && cursor > 0 ? { ...input, fromSequenceExclusive: cursor } : input;
}

type RpcUnaryMethod<TTag extends RpcTag> =
  RpcMethod<TTag> extends (input: any, options?: any) => Effect.Effect<infer TSuccess, any, any>
    ? (input: RpcInput<TTag>) => Promise<TSuccess>
    : never;

type RpcUnaryNoArgMethod<TTag extends RpcTag> =
  RpcMethod<TTag> extends (input: any, options?: any) => Effect.Effect<infer TSuccess, any, any>
    ? () => Promise<TSuccess>
    : never;

type RpcStreamMethod<TTag extends RpcTag> =
  RpcMethod<TTag> extends (input: any, options?: any) => Stream.Stream<infer TEvent, any, any>
    ? (listener: (event: TEvent) => void, options?: StreamSubscriptionOptions) => () => void
    : never;

type RpcInputStreamMethod<TTag extends RpcTag> =
  RpcMethod<TTag> extends (input: any, options?: any) => Stream.Stream<infer TEvent, any, any>
    ? (
        input: RpcInput<TTag>,
        listener: (event: TEvent) => void,
        options?: StreamSubscriptionOptions,
      ) => () => void
    : never;

interface GitRunStackedActionOptions {
  readonly onProgress?: (event: GitActionProgressEvent) => void;
}

export interface WsRpcClient {
  readonly dispose: () => Promise<void>;
  readonly reconnect: () => Promise<void>;
  readonly isConnectionHealthy: () => boolean;
  /** Any frame arrived on the socket recently (see WsTransport.hasRecentInbound). */
  readonly hasRecentInbound: () => boolean;
  /** Waits for any inbound frame without touching the socket (see WsTransport.probeLiveness). */
  readonly probeLiveness: (timeoutMs?: number) => Promise<boolean>;
  readonly terminal: {
    readonly open: RpcUnaryMethod<typeof WS_METHODS.terminalOpen>;
    readonly write: RpcUnaryMethod<typeof WS_METHODS.terminalWrite>;
    readonly resize: RpcUnaryMethod<typeof WS_METHODS.terminalResize>;
    readonly clear: RpcUnaryMethod<typeof WS_METHODS.terminalClear>;
    readonly restart: RpcUnaryMethod<typeof WS_METHODS.terminalRestart>;
    readonly close: RpcUnaryMethod<typeof WS_METHODS.terminalClose>;
    readonly onEvent: RpcStreamMethod<typeof WS_METHODS.subscribeTerminalEvents>;
  };
  readonly projects: {
    readonly searchEntries: RpcUnaryMethod<typeof WS_METHODS.projectsSearchEntries>;
    readonly writeFile: RpcUnaryMethod<typeof WS_METHODS.projectsWriteFile>;
  };
  readonly skills: {
    readonly status: RpcUnaryMethod<typeof WS_METHODS.skillsStatus>;
    readonly install: RpcUnaryMethod<typeof WS_METHODS.skillsInstall>;
    readonly remove: RpcUnaryMethod<typeof WS_METHODS.skillsRemove>;
    readonly scan: RpcUnaryMethod<typeof WS_METHODS.skillsScan>;
    readonly uploadChunk: RpcUnaryMethod<typeof WS_METHODS.skillsUploadChunk>;
    readonly stage: RpcUnaryMethod<typeof WS_METHODS.skillsStage>;
    readonly add: RpcUnaryMethod<typeof WS_METHODS.skillsAdd>;
    readonly setEnabled: RpcUnaryMethod<typeof WS_METHODS.skillsSetEnabled>;
    readonly setPluginEnabled: RpcUnaryMethod<typeof WS_METHODS.skillsSetPluginEnabled>;
  };
  readonly filesystem: {
    readonly browse: RpcUnaryMethod<typeof WS_METHODS.filesystemBrowse>;
    readonly readFile: RpcUnaryMethod<typeof WS_METHODS.filesystemReadFile>;
    readonly watchFile: RpcInputStreamMethod<typeof WS_METHODS.subscribeFileChanges>;
  };
  readonly sourceControl: {
    readonly lookupRepository: RpcUnaryMethod<typeof WS_METHODS.sourceControlLookupRepository>;
    readonly cloneRepository: RpcUnaryMethod<typeof WS_METHODS.sourceControlCloneRepository>;
    readonly publishRepository: RpcUnaryMethod<typeof WS_METHODS.sourceControlPublishRepository>;
  };
  readonly shell: {
    readonly openInEditor: (input: {
      readonly cwd: Parameters<LocalApi["shell"]["openInEditor"]>[0];
      readonly editor: Parameters<LocalApi["shell"]["openInEditor"]>[1];
    }) => ReturnType<LocalApi["shell"]["openInEditor"]>;
  };
  readonly vcs: {
    readonly pull: RpcUnaryMethod<typeof WS_METHODS.vcsPull>;
    readonly refreshStatus: RpcUnaryMethod<typeof WS_METHODS.vcsRefreshStatus>;
    readonly onStatus: (
      input: RpcInput<typeof WS_METHODS.subscribeVcsStatus>,
      listener: (status: VcsStatusResult) => void,
      options?: StreamSubscriptionOptions,
    ) => () => void;
    readonly listRefs: RpcUnaryMethod<typeof WS_METHODS.vcsListRefs>;
    readonly createWorktree: RpcUnaryMethod<typeof WS_METHODS.vcsCreateWorktree>;
    readonly removeWorktree: RpcUnaryMethod<typeof WS_METHODS.vcsRemoveWorktree>;
    readonly createRef: RpcUnaryMethod<typeof WS_METHODS.vcsCreateRef>;
    readonly switchRef: RpcUnaryMethod<typeof WS_METHODS.vcsSwitchRef>;
    readonly init: RpcUnaryMethod<typeof WS_METHODS.vcsInit>;
  };
  /**
   * Git-specific workflows. Local repository mechanics live under `vcs`.
   */
  readonly git: {
    readonly runStackedAction: (
      input: GitRunStackedActionInput,
      options?: GitRunStackedActionOptions,
    ) => Promise<GitRunStackedActionResult>;
    readonly resolvePullRequest: RpcUnaryMethod<typeof WS_METHODS.gitResolvePullRequest>;
    readonly preparePullRequestThread: RpcUnaryMethod<
      typeof WS_METHODS.gitPreparePullRequestThread
    >;
  };
  /** Dev mode's pull requests, on the service each project's remote points at. */
  readonly pullRequests: {
    readonly list: RpcUnaryMethod<typeof WS_METHODS.pullRequestsList>;
    readonly detail: RpcUnaryMethod<typeof WS_METHODS.pullRequestsDetail>;
    readonly diff: RpcUnaryMethod<typeof WS_METHODS.pullRequestsDiff>;
    readonly runAction: RpcUnaryMethod<typeof WS_METHODS.pullRequestsRunAction>;
    readonly setFileViewed: RpcUnaryMethod<typeof WS_METHODS.pullRequestsSetFileViewed>;
    readonly comment: RpcUnaryMethod<typeof WS_METHODS.pullRequestsComment>;
    readonly setWatch: RpcUnaryMethod<typeof WS_METHODS.pullRequestsSetWatch>;
    readonly link: RpcUnaryMethod<typeof WS_METHODS.pullRequestsLink>;
    readonly unlink: RpcUnaryMethod<typeof WS_METHODS.pullRequestsUnlink>;
  };
  /** "Continue on <machine>": prepare/complete on the source daemon, receive on the target. */
  readonly threadContinue: {
    readonly inspect: RpcUnaryMethod<typeof WS_METHODS.threadContinueInspect>;
    readonly snapshot: RpcUnaryMethod<typeof WS_METHODS.threadContinueSnapshot>;
    readonly readChunk: RpcUnaryMethod<typeof WS_METHODS.threadContinueReadChunk>;
    readonly writeChunk: RpcUnaryMethod<typeof WS_METHODS.threadContinueWriteChunk>;
    readonly land: RpcUnaryMethod<typeof WS_METHODS.threadContinueLand>;
    readonly discard: RpcUnaryMethod<typeof WS_METHODS.threadContinueDiscard>;
    readonly complete: RpcUnaryMethod<typeof WS_METHODS.threadContinueComplete>;
  };
  readonly server: {
    readonly getConfig: RpcUnaryNoArgMethod<typeof WS_METHODS.serverGetConfig>;
    /**
     * Refresh provider snapshots. Pass `{ instanceId }` to refresh a single
     * configured instance; pass no argument (or `{}`) to refresh all.
     */
    readonly refreshProviders: (
      input?: RpcInput<typeof WS_METHODS.serverRefreshProviders>,
    ) => ReturnType<RpcUnaryMethod<typeof WS_METHODS.serverRefreshProviders>>;
    readonly upsertKeybinding: RpcUnaryMethod<typeof WS_METHODS.serverUpsertKeybinding>;
    readonly removeKeybinding: RpcUnaryMethod<typeof WS_METHODS.serverRemoveKeybinding>;
    readonly getSettings: RpcUnaryNoArgMethod<typeof WS_METHODS.serverGetSettings>;
    readonly updateSettings: (
      patch: ServerSettingsPatch,
    ) => ReturnType<RpcUnaryMethod<typeof WS_METHODS.serverUpdateSettings>>;
    readonly discoverSourceControl: RpcUnaryNoArgMethod<
      typeof WS_METHODS.serverDiscoverSourceControl
    >;
    readonly getTraceDiagnostics: RpcUnaryNoArgMethod<typeof WS_METHODS.serverGetTraceDiagnostics>;
    readonly listPlugins: RpcUnaryNoArgMethod<typeof WS_METHODS.serverListPlugins>;
    readonly setPluginEnabled: RpcUnaryMethod<typeof WS_METHODS.serverSetPluginEnabled>;
    readonly approvePlugin: RpcUnaryMethod<typeof WS_METHODS.serverApprovePlugin>;
    /** Мост панели плагина: «спроси агента» из sandbox-iframe. */
    readonly sendPluginToThread: RpcUnaryMethod<typeof WS_METHODS.pluginsSendToThread>;
    /** Тред встроенного чата панели — тот же mapping, что у sendToThread. */
    readonly resolvePluginPanelThread: RpcUnaryMethod<typeof WS_METHODS.pluginsResolvePanelThread>;
    /** Подписанный короткоживущий URL iframe панели плагина. */
    readonly issuePluginPanelUrl: RpcUnaryMethod<typeof WS_METHODS.pluginsIssuePanelUrl>;
    readonly subscribePlugins: RpcStreamMethod<typeof WS_METHODS.subscribePlugins>;
    readonly createUnoLlmTopUpAction: RpcUnaryMethod<typeof WS_METHODS.unoCreateLlmTopUpAction>;
    readonly listPersonalAi: RpcUnaryNoArgMethod<typeof WS_METHODS.unoPersonalAiList>;
    readonly startPersonalAi: RpcUnaryMethod<typeof WS_METHODS.unoPersonalAiStart>;
    readonly stopPersonalAi: RpcUnaryMethod<typeof WS_METHODS.unoPersonalAiStop>;
    readonly createUnoVideoUpload: RpcUnaryMethod<typeof WS_METHODS.unoVideoCreateUpload>;
    readonly completeUnoVideoUpload: RpcUnaryMethod<typeof WS_METHODS.unoVideoCompleteUpload>;
    readonly createUnoVideoJob: RpcUnaryMethod<typeof WS_METHODS.unoVideoCreateJob>;
    readonly getUnoVideoJob: RpcUnaryMethod<typeof WS_METHODS.unoVideoGetJob>;
    readonly cancelUnoVideoJob: RpcUnaryMethod<typeof WS_METHODS.unoVideoCancelJob>;
    readonly getUnoVideoDigest: RpcUnaryMethod<typeof WS_METHODS.unoVideoGetDigest>;
    readonly packUnoVideoDigest: RpcUnaryMethod<typeof WS_METHODS.unoVideoPackDigest>;
    readonly transcribeAudio: RpcUnaryMethod<typeof WS_METHODS.unoTranscribeAudio>;
    readonly streamTranscribeAudio: (
      input: UnoTranscribeStreamSessionInput,
      onEvent: (event: UnoTranscribeStreamEvent) => void,
    ) => Promise<void>;
    readonly sendTranscribeAudioChunk: RpcUnaryMethod<typeof WS_METHODS.unoTranscribeStreamAudio>;
    readonly stopTranscribeAudioStream: RpcUnaryMethod<typeof WS_METHODS.unoTranscribeStreamStop>;
    readonly describeVideo: RpcUnaryMethod<typeof WS_METHODS.unoDescribeVideo>;
    readonly describeScreen: RpcUnaryMethod<typeof WS_METHODS.unoDescribeScreen>;
    readonly perceiveMultimodal: RpcUnaryMethod<typeof WS_METHODS.unoPerceiveMultimodal>;
    readonly subscribeConfig: RpcStreamMethod<typeof WS_METHODS.subscribeServerConfig>;
    readonly subscribeLifecycle: RpcStreamMethod<typeof WS_METHODS.subscribeServerLifecycle>;
    readonly subscribeAuthAccess: RpcStreamMethod<typeof WS_METHODS.subscribeAuthAccess>;
    /** Pending "use this computer" approvals; empty for non-owner sessions. */
    readonly subscribeAuthLinkRequests: RpcStreamMethod<
      typeof WS_METHODS.subscribeAuthLinkRequests
    >;
  };
  readonly orchestration: {
    readonly dispatchCommand: RpcUnaryMethod<typeof ORCHESTRATION_WS_METHODS.dispatchCommand>;
    readonly getTurnDiff: RpcUnaryMethod<typeof ORCHESTRATION_WS_METHODS.getTurnDiff>;
    readonly regenerateThreadTitle: RpcUnaryMethod<
      typeof ORCHESTRATION_WS_METHODS.regenerateThreadTitle
    >;
    readonly searchThreads: RpcUnaryMethod<typeof ORCHESTRATION_WS_METHODS.searchThreads>;
    readonly findInThread: RpcUnaryMethod<typeof ORCHESTRATION_WS_METHODS.findInThread>;
    readonly setThreadGoal: RpcUnaryMethod<typeof ORCHESTRATION_WS_METHODS.setThreadGoal>;
    readonly stopThreadGoal: RpcUnaryMethod<typeof ORCHESTRATION_WS_METHODS.stopThreadGoal>;
    readonly getThreadTranscript: RpcUnaryMethod<
      typeof ORCHESTRATION_WS_METHODS.getThreadTranscript
    >;
    readonly getFullThreadDiff: RpcUnaryMethod<typeof ORCHESTRATION_WS_METHODS.getFullThreadDiff>;
    readonly subscribeShell: (
      listener: (
        event: ResumableStreamEvent<typeof ORCHESTRATION_WS_METHODS.subscribeShell>,
      ) => void,
      options?: ResumableStreamSubscriptionOptions,
    ) => () => void;
    readonly subscribeThread: (
      input: {
        readonly threadId: RpcInput<typeof ORCHESTRATION_WS_METHODS.subscribeThread>["threadId"];
      },
      listener: (
        event: ResumableStreamEvent<typeof ORCHESTRATION_WS_METHODS.subscribeThread>,
      ) => void,
      options?: ResumableStreamSubscriptionOptions,
    ) => () => void;
  };
  readonly browser: {
    readonly subscribeBridge: (
      listener: (event: ResumableStreamEvent<typeof WS_METHODS.subscribeBrowserBridge>) => void,
      options?: ResumableStreamSubscriptionOptions,
    ) => () => void;
  };
  readonly browserLive: {
    readonly subscribe: RpcStreamMethod<typeof WS_METHODS.subscribeBrowserLive>;
    readonly subscribeFrames: RpcInputStreamMethod<typeof WS_METHODS.subscribeBrowserLiveFrames>;
    readonly input: RpcUnaryMethod<typeof WS_METHODS.browserLiveInput>;
    readonly setControl: RpcUnaryMethod<typeof WS_METHODS.browserLiveSetControl>;
    readonly navigate: RpcUnaryMethod<typeof WS_METHODS.browserLiveNavigate>;
    readonly open: RpcUnaryMethod<typeof WS_METHODS.browserLiveOpen>;
    readonly close: RpcUnaryMethod<typeof WS_METHODS.browserLiveClose>;
    readonly resize: RpcUnaryMethod<typeof WS_METHODS.browserLiveResize>;
    readonly copySelection: RpcUnaryMethod<typeof WS_METHODS.browserLiveCopySelection>;
    readonly setProxy: RpcUnaryMethod<typeof WS_METHODS.browserLiveSetProxy>;
    readonly setup: RpcUnaryMethod<typeof WS_METHODS.browserLiveSetup>;
    readonly evaluate: RpcUnaryMethod<typeof WS_METHODS.browserLiveEvaluate>;
    readonly capture: RpcUnaryMethod<typeof WS_METHODS.browserLiveCapture>;
  };
  /** What wants the person on this computer (agents, apps) — kept by the daemon. */
  readonly inbox: {
    readonly subscribe: RpcStreamMethod<typeof WS_METHODS.subscribeInbox>;
    readonly update: RpcUnaryMethod<typeof WS_METHODS.inboxUpdate>;
  };
  readonly vault: {
    readonly list: RpcUnaryNoArgMethod<typeof WS_METHODS.vaultList>;
    readonly upsert: RpcUnaryMethod<typeof WS_METHODS.vaultUpsert>;
    readonly delete: RpcUnaryMethod<typeof WS_METHODS.vaultDelete>;
    readonly import: RpcUnaryMethod<typeof WS_METHODS.vaultImport>;
    readonly fill: RpcUnaryMethod<typeof WS_METHODS.vaultFill>;
    readonly sync: RpcUnaryMethod<typeof WS_METHODS.vaultSync>;
  };
  /** "Connect my computer": the person's own computers, through this daemon. */
  readonly myComputer: {
    readonly status: RpcUnaryNoArgMethod<typeof WS_METHODS.myComputerStatus>;
    readonly pair: RpcUnaryNoArgMethod<typeof WS_METHODS.myComputerPair>;
    readonly pairStatus: RpcUnaryMethod<typeof WS_METHODS.myComputerPairStatus>;
    readonly disconnect: RpcUnaryMethod<typeof WS_METHODS.myComputerDisconnect>;
    readonly activity: RpcUnaryMethod<typeof WS_METHODS.myComputerActivity>;
    readonly importStatus: RpcUnaryMethod<typeof WS_METHODS.myComputerImportStatus>;
    readonly importScan: RpcUnaryMethod<typeof WS_METHODS.myComputerImportScan>;
    readonly importStart: RpcUnaryMethod<typeof WS_METHODS.myComputerImportStart>;
    readonly importDecline: RpcUnaryMethod<typeof WS_METHODS.myComputerImportDecline>;
    readonly chatHistory: RpcUnaryMethod<typeof WS_METHODS.myComputerChatHistory>;
    readonly trust: RpcUnaryNoArgMethod<typeof WS_METHODS.myComputerTrust>;
    readonly setTrust: RpcUnaryMethod<typeof WS_METHODS.myComputerSetTrust>;
    readonly revokeGrant: RpcUnaryMethod<typeof WS_METHODS.myComputerRevokeGrant>;
    readonly stopAll: RpcUnaryNoArgMethod<typeof WS_METHODS.myComputerStopAll>;
    readonly resume: RpcUnaryNoArgMethod<typeof WS_METHODS.myComputerResume>;
  };
  /** A cloud chat asks to start a chat on this computer (contracts chatRequests.ts). */
  readonly chatRequests: {
    readonly state: RpcUnaryNoArgMethod<typeof WS_METHODS.chatRequestsState>;
    readonly decide: RpcUnaryMethod<typeof WS_METHODS.chatRequestsDecide>;
    readonly setAllowed: RpcUnaryMethod<typeof WS_METHODS.chatRequestsSetAllowed>;
    readonly revokeTrust: RpcUnaryMethod<typeof WS_METHODS.chatRequestsRevokeTrust>;
  };
  /** T51: what this computer does for the people of a project (contracts team.ts). */
  readonly team: {
    readonly state: RpcUnaryNoArgMethod<typeof WS_METHODS.teamState>;
    readonly refresh: RpcUnaryNoArgMethod<typeof WS_METHODS.teamRefresh>;
    readonly letAgentAnswer: RpcUnaryMethod<typeof WS_METHODS.teamLetAgentAnswer>;
  };
  /** Computers lifecycle (contracts computers.ts). */
  readonly computers: {
    readonly state: RpcUnaryNoArgMethod<typeof WS_METHODS.computersState>;
    readonly setPurpose: RpcUnaryMethod<typeof WS_METHODS.computersSetPurpose>;
    readonly workStatus: RpcUnaryMethod<typeof WS_METHODS.computersWorkStatus>;
    readonly workScan: RpcUnaryMethod<typeof WS_METHODS.computersWorkScan>;
    readonly bringWork: RpcUnaryMethod<typeof WS_METHODS.computersBringWork>;
    readonly openFolder: RpcUnaryMethod<typeof WS_METHODS.computersOpenFolder>;
    readonly continueInCloud: RpcUnaryMethod<typeof WS_METHODS.computersContinueInCloud>;
  };
  /** "On all my computers" on this daemon: sync status and choices, the projects' keys. */
  readonly projectSync: {
    readonly status: RpcUnaryNoArgMethod<typeof WS_METHODS.projectSyncStatus>;
    readonly setEnabled: RpcUnaryMethod<typeof WS_METHODS.projectSyncSetEnabled>;
    readonly syncNow: RpcUnaryMethod<typeof WS_METHODS.projectSyncSyncNow>;
    readonly resolve: RpcUnaryMethod<typeof WS_METHODS.projectSyncResolve>;
    readonly getHere: RpcUnaryMethod<typeof WS_METHODS.projectSyncGetHere>;
    readonly arrive: RpcUnaryMethod<typeof WS_METHODS.projectSyncArrive>;
    readonly opened: RpcUnaryMethod<typeof WS_METHODS.projectSyncOpened>;
    readonly history: RpcUnaryMethod<typeof WS_METHODS.projectSyncHistory>;
    readonly restore: RpcUnaryMethod<typeof WS_METHODS.projectSyncRestore>;
    readonly files: RpcUnaryMethod<typeof WS_METHODS.projectSyncFiles>;
    readonly setLocalOnly: RpcUnaryMethod<typeof WS_METHODS.projectSyncSetLocalOnly>;
    readonly introSeen: RpcUnaryNoArgMethod<typeof WS_METHODS.projectSyncIntroSeen>;
    readonly answerOld: RpcUnaryMethod<typeof WS_METHODS.projectSyncAnswerOld>;
    readonly startRepository: RpcUnaryMethod<typeof WS_METHODS.projectSyncStartRepository>;
    readonly connectHost: RpcUnaryMethod<typeof WS_METHODS.projectSyncConnectHost>;
    readonly secretsList: RpcUnaryMethod<typeof WS_METHODS.projectSecretsList>;
    readonly secretsSet: RpcUnaryMethod<typeof WS_METHODS.projectSecretsSet>;
    readonly secretsRemove: RpcUnaryMethod<typeof WS_METHODS.projectSecretsRemove>;
    readonly keysLook: RpcUnaryMethod<typeof WS_METHODS.projectSecretsLook>;
    readonly keysChoose: RpcUnaryMethod<typeof WS_METHODS.projectSecretsChoose>;
    readonly keysForget: RpcUnaryMethod<typeof WS_METHODS.projectSecretsForget>;
    readonly envCopy: RpcUnaryMethod<typeof WS_METHODS.projectSecretsEnvCopy>;
  };
  /**
   * Workspace registry. Every mutating call answers with the full state, so a
   * caller never has to reconcile a local delta against the daemon's epoch.
   */
  readonly workspace: {
    readonly getState: RpcUnaryNoArgMethod<typeof WS_METHODS.workspaceGetState>;
    readonly rename: RpcUnaryMethod<typeof WS_METHODS.workspaceRename>;
    readonly syncMachines: RpcUnaryMethod<typeof WS_METHODS.workspaceSyncMachines>;
    readonly updateMachine: RpcUnaryMethod<typeof WS_METHODS.workspaceUpdateMachine>;
    readonly removeMachine: RpcUnaryMethod<typeof WS_METHODS.workspaceRemoveMachine>;
    readonly getInstructions: RpcUnaryMethod<typeof WS_METHODS.workspaceGetInstructions>;
    readonly setInstructions: RpcUnaryMethod<typeof WS_METHODS.workspaceSetInstructions>;
    readonly applyInstructions: RpcUnaryMethod<typeof WS_METHODS.workspaceApplyInstructions>;
  };
  readonly providerSetup: {
    readonly installStart: RpcUnaryMethod<typeof WS_METHODS.providerInstallStart>;
    readonly installStatus: RpcUnaryMethod<typeof WS_METHODS.providerInstallStatus>;
    readonly authStart: RpcUnaryMethod<typeof WS_METHODS.providerAuthStart>;
    readonly authStatus: RpcUnaryMethod<typeof WS_METHODS.providerAuthStatus>;
    readonly authSubmitCode: RpcUnaryMethod<typeof WS_METHODS.providerAuthSubmitCode>;
    readonly authSignOut: RpcUnaryMethod<typeof WS_METHODS.providerAuthSignOut>;
    readonly authCancel: RpcUnaryMethod<typeof WS_METHODS.providerAuthCancel>;
  };
  readonly customHarness: {
    readonly list: RpcUnaryNoArgMethod<typeof WS_METHODS.customHarnessList>;
    readonly test: RpcUnaryMethod<typeof WS_METHODS.customHarnessTest>;
    readonly setSecret: RpcUnaryMethod<typeof WS_METHODS.customHarnessSetSecret>;
    readonly installStart: RpcUnaryMethod<typeof WS_METHODS.customHarnessInstallStart>;
    readonly installStatus: RpcUnaryMethod<typeof WS_METHODS.customHarnessInstallStatus>;
  };
  readonly unoCloud: {
    readonly getState: (
      input?: RpcInput<typeof WS_METHODS.unoCloudGetState>,
    ) => ReturnType<RpcUnaryMethod<typeof WS_METHODS.unoCloudGetState>>;
    readonly boxPower: RpcUnaryMethod<typeof WS_METHODS.unoCloudBoxPower>;
    readonly connectBox: RpcUnaryMethod<typeof WS_METHODS.unoCloudConnectBox>;
    readonly createBox: RpcUnaryMethod<typeof WS_METHODS.unoCloudCreateBox>;
    readonly createBoxStatus: RpcUnaryMethod<typeof WS_METHODS.unoCloudCreateBoxStatus>;
  };
  readonly unoComputer: {
    readonly getState: (
      input?: RpcInput<typeof WS_METHODS.unoComputerGetState>,
    ) => ReturnType<RpcUnaryMethod<typeof WS_METHODS.unoComputerGetState>>;
    readonly metrics: (
      input?: RpcInput<typeof WS_METHODS.unoComputerMetrics>,
    ) => ReturnType<RpcUnaryMethod<typeof WS_METHODS.unoComputerMetrics>>;
    readonly activity: (
      input?: RpcInput<typeof WS_METHODS.unoComputerActivity>,
    ) => ReturnType<RpcUnaryMethod<typeof WS_METHODS.unoComputerActivity>>;
    readonly apps: (
      input?: RpcInput<typeof WS_METHODS.unoComputerApps>,
    ) => ReturnType<RpcUnaryMethod<typeof WS_METHODS.unoComputerApps>>;
    readonly installApp: RpcUnaryMethod<typeof WS_METHODS.unoComputerInstallApp>;
    readonly installStatus: RpcUnaryMethod<typeof WS_METHODS.unoComputerInstallStatus>;
    readonly removeApp: RpcUnaryMethod<typeof WS_METHODS.unoComputerRemoveApp>;
    readonly setAppAiLimit: RpcUnaryMethod<typeof WS_METHODS.unoComputerSetAppAiLimit>;
    readonly openApp: RpcUnaryMethod<typeof WS_METHODS.unoComputerOpenApp>;
    readonly appAccess: RpcUnaryMethod<typeof WS_METHODS.unoComputerAppAccess>;
    readonly shareApp: RpcUnaryMethod<typeof WS_METHODS.unoComputerShareApp>;
    readonly unshareApp: RpcUnaryMethod<typeof WS_METHODS.unoComputerUnshareApp>;
    readonly power: RpcUnaryMethod<typeof WS_METHODS.unoComputerPower>;
    readonly setEconomy: RpcUnaryMethod<typeof WS_METHODS.unoComputerSetEconomy>;
    readonly economyPresence: RpcUnaryMethod<typeof WS_METHODS.unoEconomyPresence>;
    readonly machineApps: () => ReturnType<
      RpcUnaryMethod<typeof WS_METHODS.unoComputerMachineApps>
    >;
    readonly appAction: RpcUnaryMethod<typeof WS_METHODS.unoComputerAppAction>;
    readonly appAiList: () => ReturnType<RpcUnaryMethod<typeof WS_METHODS.appAiList>>;
    readonly appAiUpdate: RpcUnaryMethod<typeof WS_METHODS.appAiUpdate>;
    readonly appAiModels: RpcUnaryMethod<typeof WS_METHODS.appAiModels>;
    readonly appAiSpend: () => ReturnType<RpcUnaryMethod<typeof WS_METHODS.appAiSpend>>;
    readonly appAiStatus: () => ReturnType<RpcUnaryMethod<typeof WS_METHODS.appAiStatus>>;
    readonly planLimits: RpcUnaryMethod<typeof WS_METHODS.unoComputerPlanLimits>;
    readonly planResumeCancel: RpcUnaryMethod<typeof WS_METHODS.unoComputerPlanResumeCancel>;
    readonly providerAccountAdd: RpcUnaryMethod<typeof WS_METHODS.unoComputerProviderAccountAdd>;
    readonly providerAccountRemove: RpcUnaryMethod<
      typeof WS_METHODS.unoComputerProviderAccountRemove
    >;
    readonly workSites: () => ReturnType<RpcUnaryMethod<typeof WS_METHODS.workSites>>;
    readonly workSiteUnpublish: RpcUnaryMethod<typeof WS_METHODS.workSiteUnpublish>;
    readonly workSiteAccess: RpcUnaryMethod<typeof WS_METHODS.workSiteAccess>;
    readonly workSiteSetAccess: RpcUnaryMethod<typeof WS_METHODS.workSiteSetAccess>;
    readonly resizeOptions: (
      input?: RpcInput<typeof WS_METHODS.unoComputerResizeOptions>,
    ) => ReturnType<RpcUnaryMethod<typeof WS_METHODS.unoComputerResizeOptions>>;
    readonly resize: RpcUnaryMethod<typeof WS_METHODS.unoComputerResize>;
    readonly boost: RpcUnaryMethod<typeof WS_METHODS.unoComputerBoost>;
    readonly endBoost: (
      input?: RpcInput<typeof WS_METHODS.unoComputerEndBoost>,
    ) => ReturnType<RpcUnaryMethod<typeof WS_METHODS.unoComputerEndBoost>>;
    readonly embedCheck: RpcUnaryMethod<typeof WS_METHODS.unoComputerEmbedCheck>;
    readonly localMetrics: () => ReturnType<
      RpcUnaryMethod<typeof WS_METHODS.unoComputerLocalMetrics>
    >;
    readonly resources: () => ReturnType<RpcUnaryMethod<typeof WS_METHODS.unoComputerResources>>;
    readonly diskUsage: RpcUnaryMethod<typeof WS_METHODS.unoComputerDiskUsage>;
    readonly diskClean: RpcUnaryMethod<typeof WS_METHODS.unoComputerDiskClean>;
    readonly worktreeCleanupStatus: RpcUnaryNoArgMethod<
      typeof WS_METHODS.unoComputerWorktreeCleanupStatus
    >;
    readonly worktreeCleanupRun: RpcUnaryNoArgMethod<
      typeof WS_METHODS.unoComputerWorktreeCleanupRun
    >;
    readonly resourceAction: RpcUnaryMethod<typeof WS_METHODS.unoComputerResourceAction>;
  };
  readonly files: {
    readonly list: RpcUnaryMethod<typeof WS_METHODS.filesList>;
    readonly stat: RpcUnaryMethod<typeof WS_METHODS.filesStat>;
    readonly createFolder: RpcUnaryMethod<typeof WS_METHODS.filesCreateFolder>;
    readonly rename: RpcUnaryMethod<typeof WS_METHODS.filesRename>;
    readonly move: RpcUnaryMethod<typeof WS_METHODS.filesMove>;
    readonly delete: RpcUnaryMethod<typeof WS_METHODS.filesDelete>;
    readonly search: RpcUnaryMethod<typeof WS_METHODS.filesSearch>;
    readonly resolveMentions: RpcUnaryMethod<typeof WS_METHODS.filesResolveMentions>;
    readonly recentList: RpcUnaryMethod<typeof WS_METHODS.filesRecentList>;
    readonly recentRecord: RpcUnaryMethod<typeof WS_METHODS.filesRecentRecord>;
    readonly createShare: RpcUnaryMethod<typeof WS_METHODS.filesShareCreate>;
    readonly listShares: RpcUnaryMethod<typeof WS_METHODS.filesShareList>;
    readonly revokeShare: RpcUnaryMethod<typeof WS_METHODS.filesShareRevoke>;
    readonly publishSite: RpcUnaryMethod<typeof WS_METHODS.filesPublishSite>;
    readonly cloudState: () => ReturnType<RpcUnaryMethod<typeof WS_METHODS.filesCloudState>>;
    readonly cloudList: RpcUnaryMethod<typeof WS_METHODS.filesCloudList>;
    readonly cloudCreateBucket: RpcUnaryMethod<typeof WS_METHODS.filesCloudCreateBucket>;
    readonly cloudDelete: RpcUnaryMethod<typeof WS_METHODS.filesCloudDelete>;
    readonly cloudDownloadUrl: RpcUnaryMethod<typeof WS_METHODS.filesCloudDownloadUrl>;
    readonly cloudCopyToCloud: RpcUnaryMethod<typeof WS_METHODS.filesCloudCopyToCloud>;
    readonly cloudUploadStep: RpcUnaryMethod<typeof WS_METHODS.filesCloudUploadStep>;
    readonly ensureSpace: RpcUnaryMethod<typeof WS_METHODS.filesEnsureSpace>;
    readonly cloudCopyToComputer: RpcUnaryMethod<typeof WS_METHODS.filesCloudCopyToComputer>;
    readonly cloudOfficeOpen: RpcUnaryMethod<typeof WS_METHODS.filesCloudOfficeOpen>;
    readonly cloudOfficeSave: RpcUnaryMethod<typeof WS_METHODS.filesCloudOfficeSave>;
    readonly cloudOfficeVersions: RpcUnaryMethod<typeof WS_METHODS.filesCloudOfficeVersions>;
    readonly driveState: () => ReturnType<RpcUnaryMethod<typeof WS_METHODS.filesDriveState>>;
    readonly driveSearch: RpcUnaryMethod<typeof WS_METHODS.filesDriveSearch>;
    readonly driveRecent: RpcUnaryMethod<typeof WS_METHODS.filesDriveRecent>;
    readonly driveShareCreate: RpcUnaryMethod<typeof WS_METHODS.filesDriveShareCreate>;
    readonly driveShareList: () => ReturnType<
      RpcUnaryMethod<typeof WS_METHODS.filesDriveShareList>
    >;
    readonly driveShareRevoke: RpcUnaryMethod<typeof WS_METHODS.filesDriveShareRevoke>;
    readonly driveTelegramLink: RpcUnaryMethod<typeof WS_METHODS.filesDriveTelegramLink>;
    readonly driveTelegramUnlink: RpcUnaryMethod<typeof WS_METHODS.filesDriveTelegramUnlink>;
    readonly driveBotConnect: RpcUnaryMethod<typeof WS_METHODS.filesDriveBotConnect>;
    readonly driveBotDisconnect: () => ReturnType<
      RpcUnaryMethod<typeof WS_METHODS.filesDriveBotDisconnect>
    >;
  };
}

export function createWsRpcClient(transport: WsTransport): WsRpcClient {
  return {
    dispose: () => transport.dispose(),
    reconnect: async () => {
      resetWsReconnectBackoff();
      await transport.reconnect();
    },
    isConnectionHealthy: () => transport.isConnectionHealthy(),
    hasRecentInbound: () => transport.hasRecentInbound(),
    probeLiveness: (timeoutMs) => transport.probeLiveness(timeoutMs),
    terminal: {
      open: (input) => transport.request((client) => client[WS_METHODS.terminalOpen](input)),
      write: (input) => transport.request((client) => client[WS_METHODS.terminalWrite](input)),
      resize: (input) => transport.request((client) => client[WS_METHODS.terminalResize](input)),
      clear: (input) => transport.request((client) => client[WS_METHODS.terminalClear](input)),
      restart: (input) => transport.request((client) => client[WS_METHODS.terminalRestart](input)),
      close: (input) => transport.request((client) => client[WS_METHODS.terminalClose](input)),
      onEvent: (listener, options) =>
        transport.subscribe((client) => client[WS_METHODS.subscribeTerminalEvents]({}), listener, {
          ...options,
          tag: WS_METHODS.subscribeTerminalEvents,
        }),
    },
    projects: {
      searchEntries: (input) =>
        transport.request((client) => client[WS_METHODS.projectsSearchEntries](input)),
      writeFile: (input) =>
        transport.request((client) => client[WS_METHODS.projectsWriteFile](input)),
    },
    skills: {
      status: (input) => transport.request((client) => client[WS_METHODS.skillsStatus](input)),
      install: (input) => transport.request((client) => client[WS_METHODS.skillsInstall](input)),
      remove: (input) => transport.request((client) => client[WS_METHODS.skillsRemove](input)),
      scan: (input) => transport.request((client) => client[WS_METHODS.skillsScan](input)),
      uploadChunk: (input) =>
        transport.request((client) => client[WS_METHODS.skillsUploadChunk](input)),
      stage: (input) => transport.request((client) => client[WS_METHODS.skillsStage](input)),
      add: (input) => transport.request((client) => client[WS_METHODS.skillsAdd](input)),
      setEnabled: (input) =>
        transport.request((client) => client[WS_METHODS.skillsSetEnabled](input)),
      setPluginEnabled: (input) =>
        transport.request((client) => client[WS_METHODS.skillsSetPluginEnabled](input)),
    },
    filesystem: {
      browse: (input) => transport.request((client) => client[WS_METHODS.filesystemBrowse](input)),
      readFile: (input) =>
        transport.request((client) => client[WS_METHODS.filesystemReadFile](input)),
      watchFile: (input, listener, options) =>
        transport.subscribe((client) => client[WS_METHODS.subscribeFileChanges](input), listener, {
          ...options,
          tag: WS_METHODS.subscribeFileChanges,
        }),
    },
    sourceControl: {
      lookupRepository: (input) =>
        transport.request((client) => client[WS_METHODS.sourceControlLookupRepository](input)),
      cloneRepository: (input) =>
        transport.request((client) => client[WS_METHODS.sourceControlCloneRepository](input)),
      publishRepository: (input) =>
        transport.request((client) => client[WS_METHODS.sourceControlPublishRepository](input)),
    },
    shell: {
      openInEditor: (input) =>
        transport.request((client) => client[WS_METHODS.shellOpenInEditor](input)),
    },
    vcs: {
      pull: (input) => transport.request((client) => client[WS_METHODS.vcsPull](input)),
      refreshStatus: (input) =>
        transport.request((client) => client[WS_METHODS.vcsRefreshStatus](input)),
      onStatus: (input, listener, options) => {
        let current: VcsStatusResult | null = null;
        return transport.subscribe(
          (client) => client[WS_METHODS.subscribeVcsStatus](input),
          (event: VcsStatusStreamEvent) => {
            current = applyGitStatusStreamEvent(current, event);
            listener(current);
          },
          { ...options, tag: WS_METHODS.subscribeVcsStatus },
        );
      },
      listRefs: (input) => transport.request((client) => client[WS_METHODS.vcsListRefs](input)),
      createWorktree: (input) =>
        transport.request((client) => client[WS_METHODS.vcsCreateWorktree](input)),
      removeWorktree: (input) =>
        transport.request((client) => client[WS_METHODS.vcsRemoveWorktree](input)),
      createRef: (input) => transport.request((client) => client[WS_METHODS.vcsCreateRef](input)),
      switchRef: (input) => transport.request((client) => client[WS_METHODS.vcsSwitchRef](input)),
      init: (input) => transport.request((client) => client[WS_METHODS.vcsInit](input)),
    },
    git: {
      runStackedAction: async (input, options) => {
        let result: GitRunStackedActionResult | null = null;

        await transport.requestStream(
          (client) => client[WS_METHODS.gitRunStackedAction](input),
          (event) => {
            options?.onProgress?.(event);
            if (event.kind === "action_finished") {
              result = event.result;
            }
          },
        );

        if (result) {
          return result;
        }

        throw new Error("Git action stream completed without a final result.");
      },
      resolvePullRequest: (input) =>
        transport.request((client) => client[WS_METHODS.gitResolvePullRequest](input)),
      preparePullRequestThread: (input) =>
        transport.request((client) => client[WS_METHODS.gitPreparePullRequestThread](input)),
    },
    pullRequests: {
      list: (input) => transport.request((client) => client[WS_METHODS.pullRequestsList](input)),
      detail: (input) =>
        transport.request((client) => client[WS_METHODS.pullRequestsDetail](input)),
      diff: (input) => transport.request((client) => client[WS_METHODS.pullRequestsDiff](input)),
      runAction: (input) =>
        transport.request((client) => client[WS_METHODS.pullRequestsRunAction](input)),
      setFileViewed: (input) =>
        transport.request((client) => client[WS_METHODS.pullRequestsSetFileViewed](input)),
      comment: (input) =>
        transport.request((client) => client[WS_METHODS.pullRequestsComment](input)),
      setWatch: (input) =>
        transport.request((client) => client[WS_METHODS.pullRequestsSetWatch](input)),
      link: (input) => transport.request((client) => client[WS_METHODS.pullRequestsLink](input)),
      unlink: (input) =>
        transport.request((client) => client[WS_METHODS.pullRequestsUnlink](input)),
    },
    threadContinue: {
      inspect: (input) =>
        transport.request((client) => client[WS_METHODS.threadContinueInspect](input)),
      snapshot: (input) =>
        transport.request((client) => client[WS_METHODS.threadContinueSnapshot](input)),
      readChunk: (input) =>
        transport.request((client) => client[WS_METHODS.threadContinueReadChunk](input)),
      writeChunk: (input) =>
        transport.request((client) => client[WS_METHODS.threadContinueWriteChunk](input)),
      land: (input) => transport.request((client) => client[WS_METHODS.threadContinueLand](input)),
      discard: (input) =>
        transport.request((client) => client[WS_METHODS.threadContinueDiscard](input)),
      complete: (input) =>
        transport.request((client) => client[WS_METHODS.threadContinueComplete](input)),
    },
    server: {
      getConfig: () => transport.request((client) => client[WS_METHODS.serverGetConfig]({})),
      refreshProviders: (input) =>
        transport.request((client) => client[WS_METHODS.serverRefreshProviders](input ?? {})),
      upsertKeybinding: (input) =>
        transport.request((client) => client[WS_METHODS.serverUpsertKeybinding](input)),
      removeKeybinding: (input) =>
        transport.request((client) => client[WS_METHODS.serverRemoveKeybinding](input)),
      getSettings: () => transport.request((client) => client[WS_METHODS.serverGetSettings]({})),
      updateSettings: (patch) =>
        transport.request((client) => client[WS_METHODS.serverUpdateSettings]({ patch })),
      discoverSourceControl: () =>
        transport.request((client) => client[WS_METHODS.serverDiscoverSourceControl]({})),
      getTraceDiagnostics: () =>
        transport.request((client) => client[WS_METHODS.serverGetTraceDiagnostics]({})),
      listPlugins: () => transport.request((client) => client[WS_METHODS.serverListPlugins]({})),
      setPluginEnabled: (input) =>
        transport.request((client) => client[WS_METHODS.serverSetPluginEnabled](input)),
      approvePlugin: (input) =>
        transport.request((client) => client[WS_METHODS.serverApprovePlugin](input)),
      sendPluginToThread: (input) =>
        transport.request((client) => client[WS_METHODS.pluginsSendToThread](input)),
      resolvePluginPanelThread: (input) =>
        transport.request((client) => client[WS_METHODS.pluginsResolvePanelThread](input)),
      issuePluginPanelUrl: (input) =>
        transport.request((client) => client[WS_METHODS.pluginsIssuePanelUrl](input)),
      subscribePlugins: (listener, options) =>
        transport.subscribe((client) => client[WS_METHODS.subscribePlugins]({}), listener, {
          ...options,
          tag: WS_METHODS.subscribePlugins,
        }),
      createUnoLlmTopUpAction: (input) =>
        transport.request((client) => client[WS_METHODS.unoCreateLlmTopUpAction](input)),
      listPersonalAi: () => transport.request((client) => client[WS_METHODS.unoPersonalAiList]({})),
      startPersonalAi: (input) =>
        transport.request((client) => client[WS_METHODS.unoPersonalAiStart](input)),
      stopPersonalAi: (input) =>
        transport.request((client) => client[WS_METHODS.unoPersonalAiStop](input)),
      createUnoVideoUpload: (input) =>
        transport.request((client) => client[WS_METHODS.unoVideoCreateUpload](input)),
      completeUnoVideoUpload: (input) =>
        transport.request((client) => client[WS_METHODS.unoVideoCompleteUpload](input)),
      createUnoVideoJob: (input) =>
        transport.request((client) => client[WS_METHODS.unoVideoCreateJob](input)),
      getUnoVideoJob: (input) =>
        transport.request((client) => client[WS_METHODS.unoVideoGetJob](input)),
      cancelUnoVideoJob: (input) =>
        transport.request((client) => client[WS_METHODS.unoVideoCancelJob](input)),
      getUnoVideoDigest: (input) =>
        transport.request((client) => client[WS_METHODS.unoVideoGetDigest](input)),
      packUnoVideoDigest: (input) =>
        transport.request((client) => client[WS_METHODS.unoVideoPackDigest](input)),
      transcribeAudio: (input) =>
        transport.request((client) => client[WS_METHODS.unoTranscribeAudio](input)),
      streamTranscribeAudio: (input, onEvent) =>
        transport.requestStream(
          (client) => client[WS_METHODS.unoTranscribeStreamSession](input),
          onEvent,
        ),
      sendTranscribeAudioChunk: (input) =>
        transport.request((client) => client[WS_METHODS.unoTranscribeStreamAudio](input)),
      stopTranscribeAudioStream: (input) =>
        transport.request((client) => client[WS_METHODS.unoTranscribeStreamStop](input)),
      describeVideo: (input) =>
        transport.request((client) => client[WS_METHODS.unoDescribeVideo](input)),
      describeScreen: (input) =>
        transport.request((client) => client[WS_METHODS.unoDescribeScreen](input)),
      perceiveMultimodal: (input) =>
        transport.request((client) => client[WS_METHODS.unoPerceiveMultimodal](input)),
      subscribeConfig: (listener, options) =>
        transport.subscribe((client) => client[WS_METHODS.subscribeServerConfig]({}), listener, {
          ...options,
          tag: WS_METHODS.subscribeServerConfig,
        }),
      subscribeLifecycle: (listener, options) =>
        transport.subscribe((client) => client[WS_METHODS.subscribeServerLifecycle]({}), listener, {
          ...options,
          tag: WS_METHODS.subscribeServerLifecycle,
        }),
      subscribeAuthAccess: (listener, options) =>
        transport.subscribe((client) => client[WS_METHODS.subscribeAuthAccess]({}), listener, {
          ...options,
          tag: WS_METHODS.subscribeAuthAccess,
        }),
      subscribeAuthLinkRequests: (listener, options) =>
        transport.subscribe(
          (client) => client[WS_METHODS.subscribeAuthLinkRequests]({}),
          listener,
          {
            ...options,
            tag: WS_METHODS.subscribeAuthLinkRequests,
          },
        ),
    },
    orchestration: {
      dispatchCommand: (input) =>
        transport.request((client) => client[ORCHESTRATION_WS_METHODS.dispatchCommand](input), {
          // Every orchestration command carries commandId and the server
          // persists command receipts, so replay after an ambiguous socket
          // failure is safe and cannot start the same turn twice.
          retryOnConnectionLoss: true,
        }),
      getTurnDiff: (input) =>
        transport.request((client) => client[ORCHESTRATION_WS_METHODS.getTurnDiff](input)),
      regenerateThreadTitle: (input) =>
        transport.request((client) =>
          client[ORCHESTRATION_WS_METHODS.regenerateThreadTitle](input),
        ),
      getThreadTranscript: (input) =>
        transport.request((client) => client[ORCHESTRATION_WS_METHODS.getThreadTranscript](input)),
      searchThreads: (input) =>
        transport.request((client) => client[ORCHESTRATION_WS_METHODS.searchThreads](input)),
      findInThread: (input) =>
        transport.request((client) => client[ORCHESTRATION_WS_METHODS.findInThread](input)),
      setThreadGoal: (input) =>
        transport.request((client) => client[ORCHESTRATION_WS_METHODS.setThreadGoal](input)),
      stopThreadGoal: (input) =>
        transport.request((client) => client[ORCHESTRATION_WS_METHODS.stopThreadGoal](input)),
      getFullThreadDiff: (input) =>
        transport.request((client) => client[ORCHESTRATION_WS_METHODS.getFullThreadDiff](input)),
      subscribeShell: (listener, options) =>
        transport.subscribe(
          (client) =>
            client[ORCHESTRATION_WS_METHODS.subscribeShell](
              withResumeCursor({}, options?.resumeFrom),
            ),
          listener,
          { ...options, tag: ORCHESTRATION_WS_METHODS.subscribeShell },
        ),
      subscribeThread: (input, listener, options) =>
        transport.subscribe(
          (client) =>
            client[ORCHESTRATION_WS_METHODS.subscribeThread](
              withResumeCursor({ threadId: input.threadId }, options?.resumeFrom),
            ),
          listener,
          { ...options, tag: ORCHESTRATION_WS_METHODS.subscribeThread },
        ),
    },
    browser: {
      subscribeBridge: (listener, options) =>
        transport.subscribe(
          (client) =>
            client[WS_METHODS.subscribeBrowserBridge](withResumeCursor({}, options?.resumeFrom)),
          listener,
          { ...options, tag: WS_METHODS.subscribeBrowserBridge },
        ),
    },
    browserLive: {
      subscribe: (listener, options) =>
        transport.subscribe((client) => client[WS_METHODS.subscribeBrowserLive]({}), listener, {
          ...options,
          tag: WS_METHODS.subscribeBrowserLive,
        }),
      subscribeFrames: (input, listener, options) =>
        transport.subscribe(
          (client) => client[WS_METHODS.subscribeBrowserLiveFrames](input),
          listener,
          { ...options, tag: WS_METHODS.subscribeBrowserLiveFrames },
        ),
      input: (input) => transport.request((client) => client[WS_METHODS.browserLiveInput](input)),
      setControl: (input) =>
        transport.request((client) => client[WS_METHODS.browserLiveSetControl](input)),
      navigate: (input) =>
        transport.request((client) => client[WS_METHODS.browserLiveNavigate](input)),
      open: (input) => transport.request((client) => client[WS_METHODS.browserLiveOpen](input)),
      close: (input) => transport.request((client) => client[WS_METHODS.browserLiveClose](input)),
      resize: (input) => transport.request((client) => client[WS_METHODS.browserLiveResize](input)),
      copySelection: (input) =>
        transport.request((client) => client[WS_METHODS.browserLiveCopySelection](input)),
      setProxy: (input) =>
        transport.request((client) => client[WS_METHODS.browserLiveSetProxy](input)),
      setup: (input) => transport.request((client) => client[WS_METHODS.browserLiveSetup](input)),
      evaluate: (input) =>
        transport.request((client) => client[WS_METHODS.browserLiveEvaluate](input)),
      capture: (input) =>
        transport.request((client) => client[WS_METHODS.browserLiveCapture](input)),
    },
    inbox: {
      subscribe: (listener, options) =>
        transport.subscribe((client) => client[WS_METHODS.subscribeInbox]({}), listener, {
          ...options,
          tag: WS_METHODS.subscribeInbox,
        }),
      update: (input) => transport.request((client) => client[WS_METHODS.inboxUpdate](input)),
    },
    vault: {
      list: () => transport.request((client) => client[WS_METHODS.vaultList]({})),
      upsert: (input) => transport.request((client) => client[WS_METHODS.vaultUpsert](input)),
      delete: (input) => transport.request((client) => client[WS_METHODS.vaultDelete](input)),
      import: (input) => transport.request((client) => client[WS_METHODS.vaultImport](input)),
      fill: (input) => transport.request((client) => client[WS_METHODS.vaultFill](input)),
      sync: (input) => transport.request((client) => client[WS_METHODS.vaultSync](input)),
    },
    myComputer: {
      status: () => transport.request((client) => client[WS_METHODS.myComputerStatus]({})),
      pair: () => transport.request((client) => client[WS_METHODS.myComputerPair]({})),
      pairStatus: (input) =>
        transport.request((client) => client[WS_METHODS.myComputerPairStatus](input)),
      disconnect: (input) =>
        transport.request((client) => client[WS_METHODS.myComputerDisconnect](input)),
      activity: (input) =>
        transport.request((client) => client[WS_METHODS.myComputerActivity](input)),
      importStatus: (input) =>
        transport.request((client) => client[WS_METHODS.myComputerImportStatus](input)),
      importScan: (input) =>
        transport.request((client) => client[WS_METHODS.myComputerImportScan](input)),
      importStart: (input) =>
        transport.request((client) => client[WS_METHODS.myComputerImportStart](input)),
      importDecline: (input) =>
        transport.request((client) => client[WS_METHODS.myComputerImportDecline](input)),
      chatHistory: (input) =>
        transport.request((client) => client[WS_METHODS.myComputerChatHistory](input)),
      trust: () => transport.request((client) => client[WS_METHODS.myComputerTrust]({})),
      setTrust: (input) =>
        transport.request((client) => client[WS_METHODS.myComputerSetTrust](input)),
      revokeGrant: (input) =>
        transport.request((client) => client[WS_METHODS.myComputerRevokeGrant](input)),
      stopAll: () => transport.request((client) => client[WS_METHODS.myComputerStopAll]({})),
      resume: () => transport.request((client) => client[WS_METHODS.myComputerResume]({})),
    },
    chatRequests: {
      state: () => transport.request((client) => client[WS_METHODS.chatRequestsState]({})),
      decide: (input) =>
        transport.request((client) => client[WS_METHODS.chatRequestsDecide](input)),
      setAllowed: (input) =>
        transport.request((client) => client[WS_METHODS.chatRequestsSetAllowed](input)),
      revokeTrust: (input) =>
        transport.request((client) => client[WS_METHODS.chatRequestsRevokeTrust](input)),
    },
    team: {
      state: () => transport.request((client) => client[WS_METHODS.teamState]({})),
      refresh: () => transport.request((client) => client[WS_METHODS.teamRefresh]({})),
      letAgentAnswer: (input) =>
        transport.request((client) => client[WS_METHODS.teamLetAgentAnswer](input)),
    },
    computers: {
      state: () => transport.request((client) => client[WS_METHODS.computersState]({})),
      setPurpose: (input) =>
        transport.request((client) => client[WS_METHODS.computersSetPurpose](input)),
      workStatus: (input) =>
        transport.request((client) => client[WS_METHODS.computersWorkStatus](input)),
      workScan: (input) =>
        transport.request((client) => client[WS_METHODS.computersWorkScan](input)),
      bringWork: (input) =>
        transport.request((client) => client[WS_METHODS.computersBringWork](input)),
      openFolder: (input) =>
        transport.request((client) => client[WS_METHODS.computersOpenFolder](input)),
      continueInCloud: (input) =>
        transport.request((client) => client[WS_METHODS.computersContinueInCloud](input)),
    },
    projectSync: {
      status: () => transport.request((client) => client[WS_METHODS.projectSyncStatus]({ asksKeys: true })),
      setEnabled: (input) =>
        transport.request((client) => client[WS_METHODS.projectSyncSetEnabled](input)),
      syncNow: (input) =>
        transport.request((client) => client[WS_METHODS.projectSyncSyncNow](input)),
      resolve: (input) =>
        transport.request((client) => client[WS_METHODS.projectSyncResolve](input)),
      getHere: (input) =>
        transport.request((client) => client[WS_METHODS.projectSyncGetHere](input)),
      arrive: (input) => transport.request((client) => client[WS_METHODS.projectSyncArrive](input)),
      opened: (input) => transport.request((client) => client[WS_METHODS.projectSyncOpened](input)),
      history: (input) =>
        transport.request((client) => client[WS_METHODS.projectSyncHistory](input)),
      restore: (input) =>
        transport.request((client) => client[WS_METHODS.projectSyncRestore](input)),
      files: (input) => transport.request((client) => client[WS_METHODS.projectSyncFiles](input)),
      setLocalOnly: (input) =>
        transport.request((client) => client[WS_METHODS.projectSyncSetLocalOnly](input)),
      introSeen: () => transport.request((client) => client[WS_METHODS.projectSyncIntroSeen]({})),
      startRepository: (input) =>
        transport.request((client) => client[WS_METHODS.projectSyncStartRepository](input)),
      connectHost: (input) =>
        transport.request((client) => client[WS_METHODS.projectSyncConnectHost](input)),
      answerOld: (input) =>
        transport.request((client) => client[WS_METHODS.projectSyncAnswerOld](input)),
      secretsList: (input) =>
        transport.request((client) => client[WS_METHODS.projectSecretsList](input)),
      secretsSet: (input) =>
        transport.request((client) => client[WS_METHODS.projectSecretsSet](input)),
      secretsRemove: (input) =>
        transport.request((client) => client[WS_METHODS.projectSecretsRemove](input)),
      keysLook: (input) =>
        transport.request((client) => client[WS_METHODS.projectSecretsLook](input)),
      keysChoose: (input) =>
        transport.request((client) => client[WS_METHODS.projectSecretsChoose](input)),
      keysForget: (input) =>
        transport.request((client) => client[WS_METHODS.projectSecretsForget](input)),
      envCopy: (input) =>
        transport.request((client) => client[WS_METHODS.projectSecretsEnvCopy](input)),
    },
    workspace: {
      getState: () => transport.request((client) => client[WS_METHODS.workspaceGetState]({})),
      rename: (input) => transport.request((client) => client[WS_METHODS.workspaceRename](input)),
      syncMachines: (input) =>
        transport.request((client) => client[WS_METHODS.workspaceSyncMachines](input)),
      updateMachine: (input) =>
        transport.request((client) => client[WS_METHODS.workspaceUpdateMachine](input)),
      removeMachine: (input) =>
        transport.request((client) => client[WS_METHODS.workspaceRemoveMachine](input)),
      getInstructions: (input) =>
        transport.request((client) => client[WS_METHODS.workspaceGetInstructions](input)),
      setInstructions: (input) =>
        transport.request((client) => client[WS_METHODS.workspaceSetInstructions](input)),
      applyInstructions: (input) =>
        transport.request((client) => client[WS_METHODS.workspaceApplyInstructions](input)),
    },
    providerSetup: {
      installStart: (input) =>
        transport.request((client) => client[WS_METHODS.providerInstallStart](input)),
      installStatus: (input) =>
        transport.request((client) => client[WS_METHODS.providerInstallStatus](input)),
      authStart: (input) =>
        transport.request((client) => client[WS_METHODS.providerAuthStart](input)),
      authStatus: (input) =>
        transport.request((client) => client[WS_METHODS.providerAuthStatus](input)),
      authSubmitCode: (input) =>
        transport.request((client) => client[WS_METHODS.providerAuthSubmitCode](input)),
      authSignOut: (input) =>
        transport.request((client) => client[WS_METHODS.providerAuthSignOut](input)),
      authCancel: (input) =>
        transport.request((client) => client[WS_METHODS.providerAuthCancel](input)),
    },
    customHarness: {
      list: () => transport.request((client) => client[WS_METHODS.customHarnessList]({})),
      test: (input) => transport.request((client) => client[WS_METHODS.customHarnessTest](input)),
      setSecret: (input) =>
        transport.request((client) => client[WS_METHODS.customHarnessSetSecret](input)),
      installStart: (input) =>
        transport.request((client) => client[WS_METHODS.customHarnessInstallStart](input)),
      installStatus: (input) =>
        transport.request((client) => client[WS_METHODS.customHarnessInstallStatus](input)),
    },
    unoCloud: {
      getState: (input) =>
        transport.request((client) => client[WS_METHODS.unoCloudGetState](input ?? {})),
      boxPower: (input) =>
        transport.request((client) => client[WS_METHODS.unoCloudBoxPower](input)),
      connectBox: (input) =>
        transport.request((client) => client[WS_METHODS.unoCloudConnectBox](input)),
      createBox: (input) =>
        transport.request((client) => client[WS_METHODS.unoCloudCreateBox](input)),
      createBoxStatus: (input) =>
        transport.request((client) => client[WS_METHODS.unoCloudCreateBoxStatus](input)),
    },
    unoComputer: {
      getState: (input) =>
        transport.request((client) => client[WS_METHODS.unoComputerGetState](input ?? {})),
      metrics: (input) =>
        transport.request((client) => client[WS_METHODS.unoComputerMetrics](input ?? {})),
      activity: (input) =>
        transport.request((client) => client[WS_METHODS.unoComputerActivity](input ?? {})),
      apps: (input) =>
        transport.request((client) => client[WS_METHODS.unoComputerApps](input ?? {})),
      installApp: (input) =>
        transport.request((client) => client[WS_METHODS.unoComputerInstallApp](input)),
      installStatus: (input) =>
        transport.request((client) => client[WS_METHODS.unoComputerInstallStatus](input)),
      removeApp: (input) =>
        transport.request((client) => client[WS_METHODS.unoComputerRemoveApp](input)),
      setAppAiLimit: (input) =>
        transport.request((client) => client[WS_METHODS.unoComputerSetAppAiLimit](input)),
      openApp: (input) =>
        transport.request((client) => client[WS_METHODS.unoComputerOpenApp](input)),
      appAccess: (input) =>
        transport.request((client) => client[WS_METHODS.unoComputerAppAccess](input)),
      shareApp: (input) =>
        transport.request((client) => client[WS_METHODS.unoComputerShareApp](input)),
      unshareApp: (input) =>
        transport.request((client) => client[WS_METHODS.unoComputerUnshareApp](input)),
      power: (input) => transport.request((client) => client[WS_METHODS.unoComputerPower](input)),
      setEconomy: (input) =>
        transport.request((client) => client[WS_METHODS.unoComputerSetEconomy](input)),
      economyPresence: (input) =>
        transport.request((client) => client[WS_METHODS.unoEconomyPresence](input)),
      machineApps: () =>
        transport.request((client) => client[WS_METHODS.unoComputerMachineApps]({})),
      appAction: (input) =>
        transport.request((client) => client[WS_METHODS.unoComputerAppAction](input)),
      appAiList: () => transport.request((client) => client[WS_METHODS.appAiList]({})),
      appAiUpdate: (input) => transport.request((client) => client[WS_METHODS.appAiUpdate](input)),
      appAiModels: (input) => transport.request((client) => client[WS_METHODS.appAiModels](input)),
      appAiSpend: () => transport.request((client) => client[WS_METHODS.appAiSpend]({})),
      appAiStatus: () => transport.request((client) => client[WS_METHODS.appAiStatus]({})),
      planLimits: (input) =>
        transport.request((client) => client[WS_METHODS.unoComputerPlanLimits](input)),
      planResumeCancel: (input) =>
        transport.request((client) => client[WS_METHODS.unoComputerPlanResumeCancel](input)),
      providerAccountAdd: (input) =>
        transport.request((client) => client[WS_METHODS.unoComputerProviderAccountAdd](input)),
      providerAccountRemove: (input) =>
        transport.request((client) => client[WS_METHODS.unoComputerProviderAccountRemove](input)),
      workSites: () => transport.request((client) => client[WS_METHODS.workSites]({})),
      workSiteUnpublish: (input) =>
        transport.request((client) => client[WS_METHODS.workSiteUnpublish](input)),
      workSiteAccess: (input) =>
        transport.request((client) => client[WS_METHODS.workSiteAccess](input)),
      workSiteSetAccess: (input) =>
        transport.request((client) => client[WS_METHODS.workSiteSetAccess](input)),
      localMetrics: () =>
        transport.request((client) => client[WS_METHODS.unoComputerLocalMetrics]({})),
      resizeOptions: (input) =>
        transport.request((client) => client[WS_METHODS.unoComputerResizeOptions](input ?? {})),
      resize: (input) => transport.request((client) => client[WS_METHODS.unoComputerResize](input)),
      boost: (input) => transport.request((client) => client[WS_METHODS.unoComputerBoost](input)),
      endBoost: (input) =>
        transport.request((client) => client[WS_METHODS.unoComputerEndBoost](input ?? {})),
      embedCheck: (input) =>
        transport.request((client) => client[WS_METHODS.unoComputerEmbedCheck](input)),
      resources: () => transport.request((client) => client[WS_METHODS.unoComputerResources]({})),
      diskUsage: (input) =>
        transport.request((client) => client[WS_METHODS.unoComputerDiskUsage](input)),
      diskClean: (input) =>
        transport.request((client) => client[WS_METHODS.unoComputerDiskClean](input)),
      worktreeCleanupStatus: () =>
        transport.request((client) => client[WS_METHODS.unoComputerWorktreeCleanupStatus]({})),
      worktreeCleanupRun: () =>
        transport.request((client) => client[WS_METHODS.unoComputerWorktreeCleanupRun]({})),
      resourceAction: (input) =>
        transport.request((client) => client[WS_METHODS.unoComputerResourceAction](input)),
    },
    files: {
      list: (input) => transport.request((client) => client[WS_METHODS.filesList](input)),
      stat: (input) => transport.request((client) => client[WS_METHODS.filesStat](input)),
      createFolder: (input) =>
        transport.request((client) => client[WS_METHODS.filesCreateFolder](input)),
      rename: (input) => transport.request((client) => client[WS_METHODS.filesRename](input)),
      move: (input) => transport.request((client) => client[WS_METHODS.filesMove](input)),
      delete: (input) => transport.request((client) => client[WS_METHODS.filesDelete](input)),
      search: (input) => transport.request((client) => client[WS_METHODS.filesSearch](input)),
      resolveMentions: (input) =>
        transport.request((client) => client[WS_METHODS.filesResolveMentions](input)),
      recentList: (input) =>
        transport.request((client) => client[WS_METHODS.filesRecentList](input)),
      recentRecord: (input) =>
        transport.request((client) => client[WS_METHODS.filesRecentRecord](input)),
      createShare: (input) =>
        transport.request((client) => client[WS_METHODS.filesShareCreate](input)),
      listShares: (input) =>
        transport.request((client) => client[WS_METHODS.filesShareList](input)),
      revokeShare: (input) =>
        transport.request((client) => client[WS_METHODS.filesShareRevoke](input)),
      publishSite: (input) =>
        transport.request((client) => client[WS_METHODS.filesPublishSite](input)),
      cloudState: () => transport.request((client) => client[WS_METHODS.filesCloudState]({})),
      cloudList: (input) => transport.request((client) => client[WS_METHODS.filesCloudList](input)),
      cloudCreateBucket: (input) =>
        transport.request((client) => client[WS_METHODS.filesCloudCreateBucket](input)),
      cloudDelete: (input) =>
        transport.request((client) => client[WS_METHODS.filesCloudDelete](input)),
      cloudDownloadUrl: (input) =>
        transport.request((client) => client[WS_METHODS.filesCloudDownloadUrl](input)),
      cloudCopyToCloud: (input) =>
        transport.request((client) => client[WS_METHODS.filesCloudCopyToCloud](input)),
      cloudUploadStep: (input) =>
        transport.request((client) => client[WS_METHODS.filesCloudUploadStep](input)),
      ensureSpace: (input) =>
        transport.request((client) => client[WS_METHODS.filesEnsureSpace](input)),
      cloudCopyToComputer: (input) =>
        transport.request((client) => client[WS_METHODS.filesCloudCopyToComputer](input)),
      cloudOfficeOpen: (input) =>
        transport.request((client) => client[WS_METHODS.filesCloudOfficeOpen](input)),
      cloudOfficeSave: (input) =>
        transport.request((client) => client[WS_METHODS.filesCloudOfficeSave](input)),
      cloudOfficeVersions: (input) =>
        transport.request((client) => client[WS_METHODS.filesCloudOfficeVersions](input)),
      driveState: () => transport.request((client) => client[WS_METHODS.filesDriveState]({})),
      driveSearch: (input) =>
        transport.request((client) => client[WS_METHODS.filesDriveSearch](input)),
      driveRecent: (input) =>
        transport.request((client) => client[WS_METHODS.filesDriveRecent](input)),
      driveShareCreate: (input) =>
        transport.request((client) => client[WS_METHODS.filesDriveShareCreate](input)),
      driveShareList: () =>
        transport.request((client) => client[WS_METHODS.filesDriveShareList]({})),
      driveShareRevoke: (input) =>
        transport.request((client) => client[WS_METHODS.filesDriveShareRevoke](input)),
      driveTelegramLink: (input) =>
        transport.request((client) => client[WS_METHODS.filesDriveTelegramLink](input)),
      driveTelegramUnlink: (input) =>
        transport.request((client) => client[WS_METHODS.filesDriveTelegramUnlink](input)),
      driveBotConnect: (input) =>
        transport.request((client) => client[WS_METHODS.filesDriveBotConnect](input)),
      driveBotDisconnect: () =>
        transport.request((client) => client[WS_METHODS.filesDriveBotDisconnect]({})),
    },
  };
}
