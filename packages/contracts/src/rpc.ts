import { Schema } from "effect";
import * as Rpc from "effect/unstable/rpc/Rpc";
import * as RpcGroup from "effect/unstable/rpc/RpcGroup";

import { EnvironmentId, NonNegativeInt } from "./baseSchemas.ts";
import {
  SkillsAddInput,
  SkillsAddResult,
  SkillsError,
  SkillsInstallInput,
  SkillsInstallResult,
  SkillsScanInput,
  SkillsScanResult,
  SkillsSetEnabledInput,
  SkillsSetEnabledResult,
  SkillsSetPluginEnabledInput,
  SkillsStageInput,
  SkillsStageResult,
  SkillsStatusInput,
  SkillsStatusResult,
  SkillsUploadChunkInput,
  SkillsUploadChunkResult,
} from "./skills.ts";
import {
  UnoBoxConnection,
  UnoBoxCreateJobStatus,
  UnoCloudState,
  UnoMachineClass,
  WorkspaceInstructions,
  WorkspaceMachineKind,
  WorkspaceMachineScope,
  WorkspaceState,
} from "./workspace.ts";
import {
  AppAiModels,
  AppAiModelsInput,
  AppAiOverview,
  AppAiUpdateInput,
  UnoAiSpend,
  UnoAiStatus,
} from "./appSdk.ts";
import { InboxError, InboxSnapshot, InboxUpdateInput } from "./inbox.ts";
import {
  PlanLimits,
  PlanLimitsInput,
  PlanResumeCancelInput,
  PlanResumeCancelResult,
} from "./planLimits.ts";
import { OpenError, OpenInEditorInput } from "./editor.ts";
import {
  UnoComputerActivity,
  UnoComputerActivityInput,
  UnoComputerApps,
  UnoComputerInstallAppInput,
  UnoComputerInstallAppResult,
  UnoComputerRemoveAppInput,
  UnoComputerRemoveAppResult,
  UnoComputerSetAppAiLimitInput,
  UnoComputerSetAppAiLimitResult,
  UnoComputerOpenAppInput,
  UnoComputerOpenAppResult,
  UnoComputerAppAccess,
  UnoComputerAppAccessInput,
  UnoComputerShareAppInput,
  UnoComputerUnshareAppInput,
  UnoComputerInstallStatus,
  UnoComputerInstallStatusInput,
  UnoComputerMetrics,
  UnoComputerLocalMetrics,
  UnoComputerPowerInput,
  UnoComputerSetEconomyInput,
  UnoEconomyPresence,
  UnoEconomyPresenceInput,
  UnoComputerResizeInput,
  UnoComputerResizeOptions,
  UnoComputerResizeResult,
  UnoComputerBoostInput,
  UnoComputerBoostResult,
  UnoComputerState,
  UnoComputerTargetInput,
  UnoEmbedCheck,
  UnoEmbedCheckInput,
  UnoMachineAppActionInput,
  UnoMachineApps,
  UnoWorkSites,
  UnoWorkSiteAccess,
  UnoWorkSiteAccessInput,
  UnoWorkSiteSetAccessInput,
  UnoWorkSiteUnpublishInput,
  UnoWorkSiteUnpublishResult,
} from "./unoComputer.ts";
import {
  UnoComputerResources,
  UnoDiskCleanInput,
  UnoDiskCleanResult,
  UnoDiskUsage,
  UnoDiskUsageInput,
  UnoResourceActionInput,
  UnoResourceActionResult,
} from "./unoComputerResources.ts";
import {
  FilesCreateFolderInput,
  FilesDeleteInput,
  FilesDeleteResult,
  FilesEntry,
  FilesError,
  FilesListInput,
  FilesListResult,
  FilesMoveInput,
  FilesMoveResult,
  FilesPublishSiteInput,
  FilesPublishSiteResult,
  FilesRenameInput,
  FilesRecentListInput,
  FilesRecentListResult,
  FilesRecentRecordInput,
  FilesRecentRecordResult,
  FilesResolveMentionsInput,
  FilesResolveMentionsResult,
  FilesSearchInput,
  FilesSearchResult,
  FilesShare,
  FilesShareCreateInput,
  FilesShareListInput,
  FilesShareListResult,
  FilesShareRevokeInput,
  FilesStatInput,
  FilesCloudState,
  FilesDriveBot,
  FilesDriveBotConnectInput,
  FilesDriveFileList,
  FilesDriveIdInput,
  FilesDriveOk,
  FilesDriveRecentInput,
  FilesDriveSearchInput,
  FilesDriveShare,
  FilesDriveShareCreateInput,
  FilesDriveShareList,
  FilesDriveState,
  FilesDriveTelegramLink,
  FilesDriveTelegramLinkInput,
  FilesCloudListInput,
  FilesCloudListResult,
  FilesCloudBucket,
  FilesCloudCreateBucketInput,
  FilesCloudObjectInput,
  FilesCloudDeleteResult,
  FilesCloudDownloadUrl,
  FilesCloudCopyToCloudInput,
  FilesCloudUploadStepInput,
  FilesCloudUploadStepResult,
  FilesEnsureSpaceInput,
  FilesCloudCopyToComputerInput,
  FilesCloudOfficeOpenInput,
  FilesCloudOfficeOpened,
  FilesCloudOfficeSaveInput,
  FilesCloudOfficeSaveResult,
  FilesOfficeVersionList,
  FilesCloudTransferResult,
} from "./files.ts";
import { AuthAccessStreamEvent, AuthLinkRequestStreamEvent } from "./auth.ts";
import {
  FilesystemBrowseInput,
  FilesystemBrowseResult,
  FilesystemBrowseError,
  FilesystemReadFileInput,
  FilesystemReadFileResult,
  FilesystemReadFileError,
  FilesystemWatchFileInput,
  FilesystemWatchFileEvent,
  FilesystemWatchFileError,
} from "./filesystem.ts";
import {
  GitActionProgressEvent,
  VcsSwitchRefInput,
  VcsSwitchRefResult,
  GitCommandError,
  VcsCreateRefInput,
  VcsCreateRefResult,
  VcsCreateWorktreeInput,
  VcsCreateWorktreeResult,
  VcsInitInput,
  VcsListRefsInput,
  VcsListRefsResult,
  GitManagerServiceError,
  GitPreparePullRequestThreadInput,
  GitPreparePullRequestThreadResult,
  VcsPullInput,
  GitPullRequestRefInput,
  VcsPullResult,
  VcsRemoveWorktreeInput,
  GitResolvePullRequestResult,
  GitRunStackedActionInput,
  VcsStatusInput,
  VcsStatusResult,
  VcsStatusStreamEvent,
} from "./git.ts";
import {
  ThreadContinueCleanupInput,
  ThreadContinueCleanupResult,
  ThreadContinueCompleteInput,
  ThreadContinueCompleteResult,
  ThreadContinueDiscardInput,
  ThreadContinueDiscardResult,
  ThreadContinueError,
  ThreadContinueInspectInput,
  ThreadContinueInspectResult,
  ThreadContinueLandInput,
  ThreadContinueLandResult,
  ThreadContinuePrepareInput,
  ThreadContinuePrepareResult,
  ThreadContinueReadChunkInput,
  ThreadContinueReadChunkResult,
  ThreadContinueReceiveInput,
  ThreadContinueReceiveResult,
  ThreadContinueSnapshotInput,
  ThreadContinueSnapshotResult,
  ThreadContinueWriteChunkInput,
  ThreadContinueWriteChunkResult,
} from "./threadContinue.ts";
import { KeybindingsConfigError } from "./keybindings.ts";
import {
  ClientOrchestrationCommand,
  ORCHESTRATION_WS_METHODS,
  OrchestrationDispatchCommandError,
  OrchestrationGetFullThreadDiffError,
  OrchestrationGetFullThreadDiffInput,
  OrchestrationGetSnapshotError,
  OrchestrationGetThreadTranscriptError,
  OrchestrationGetThreadTranscriptInput,
  OrchestrationGetTurnDiffError,
  OrchestrationGetTurnDiffInput,
  OrchestrationRegenerateThreadTitleError,
  OrchestrationRegenerateThreadTitleInput,
  OrchestrationReplayEventsError,
  OrchestrationReplayEventsInput,
  OrchestrationRpcSchemas,
} from "./orchestration.ts";
import {
  OrchestrationSetThreadGoalInput,
  OrchestrationStopThreadGoalInput,
  OrchestrationThreadGoalError,
} from "./threadGoal.ts";
import {
  OrchestrationFindInThreadError,
  OrchestrationFindInThreadInput,
  OrchestrationSearchThreadsError,
  OrchestrationSearchThreadsInput,
} from "./threadSearch.ts";
import {
  PluginIssuePanelUrlInput,
  PluginIssuePanelUrlResult,
  PluginResolvePanelThreadInput,
  PluginResolvePanelThreadResult,
  PluginSendToThreadInput,
  PluginSendToThreadResult,
  PluginsError,
  PluginsSnapshot,
  SetPluginEnabledInput,
  ApprovePluginInput,
} from "./plugins.ts";
import { ProviderInstanceId } from "./providerInstance.ts";
import {
  ProviderAuthJobStatus,
  ProviderAccountAddInput,
  ProviderAccountAddResult,
  ProviderAccountRemoveInput,
  ProviderAccountRemoveResult,
  ProviderAuthCancelInput,
  ProviderAuthCancelResult,
  ProviderAuthSignOutInput,
  ProviderAuthSignOutResult,
  ProviderAuthStartInput,
  ProviderAuthStartResult,
  ProviderAuthStatusInput,
  ProviderAuthSubmitCodeInput,
  ProviderInstallJobStatus,
  ProviderInstallStartInput,
  ProviderInstallStartResult,
  ProviderInstallStatusInput,
  ProviderSetupRpcError,
} from "./providerSetup.ts";
import {
  CustomHarnessInstallStartInput,
  CustomHarnessInstallStatus,
  CustomHarnessInstallStatusInput,
  CustomHarnessListResult,
  CustomHarnessRpcError,
  CustomHarnessSetSecretInput,
  CustomHarnessTestInput,
  CustomHarnessTestResult,
} from "./customHarness.ts";
import {
  ProjectSearchEntriesError,
  ProjectSearchEntriesInput,
  ProjectSearchEntriesResult,
  ProjectWriteFileError,
  ProjectWriteFileInput,
  ProjectWriteFileResult,
} from "./project.ts";
import {
  TerminalClearInput,
  TerminalCloseInput,
  TerminalError,
  TerminalEvent,
  TerminalOpenInput,
  TerminalResizeInput,
  TerminalRestartInput,
  TerminalSessionSnapshot,
  TerminalWriteInput,
} from "./terminal.ts";
import {
  BrowserBridgeStreamEvent,
  ServerConfigStreamEvent,
  ServerConfig,
  ServerLifecycleStreamEvent,
  ServerProviderUpdatedPayload,
  ServerTraceDiagnosticsResult,
  ServerRemoveKeybindingInput,
  ServerUpsertKeybindingInput,
  ServerUpsertKeybindingResult,
} from "./server.ts";
import {
  ServerSettings,
  ServerSettingsError,
  ServerSettingsPatch,
  StorageCleanupStatus,
} from "./settings.ts";
import {
  BrowserLiveCloseInput,
  BrowserLiveCaptureInput,
  BrowserLiveCaptureResult,
  BrowserLiveCopyInput,
  BrowserLiveCopyResult,
  BrowserLiveError,
  BrowserLiveEvaluateInput,
  BrowserLiveEvaluateResult,
  BrowserLiveFrame,
  BrowserLiveFramesInput,
  BrowserLiveInputPayload,
  BrowserLiveNavigateInput,
  BrowserLiveOpenInput,
  BrowserLiveOpenResult,
  BrowserLiveResizeInput,
  BrowserLiveSetControlInput,
  BrowserLiveSetProxyInput,
  BrowserLiveState,
} from "./browserLive.ts";
import {
  CredentialDeletePayload,
  CredentialFillPayload,
  CredentialFillResult,
  CredentialSyncPayload,
  CredentialSyncResult,
  CredentialImportPayload,
  CredentialImportResult,
  CredentialListResult,
  CredentialMetadata,
  CredentialUpsertPayload,
  CredentialsVaultError,
} from "./credentialsVault.ts";
import {
  ProjectSecretRemoveInput,
  ProjectSecretSetInput,
  ProjectEnvCopy,
  ProjectKeysChooseInput,
  ProjectKeysForgetInput,
  ProjectKeysLook,
  ProjectKeysLookInput,
  ProjectSecretsList,
  ProjectSyncAnswerInput,
  ProjectSyncConnectHostInput,
  ProjectSyncEntry,
  ProjectSyncError,
  ProjectSyncFiles,
  ProjectSyncArrival,
  ProjectSyncArriveInput,
  ProjectSyncGetHereInput,
  ProjectSyncGetHereResult,
  ProjectSyncHistory,
  ProjectSyncHistoryInput,
  ProjectSyncIntroSeenInput,
  ProjectSyncProjectInput,
  ProjectSyncResolveInput,
  ProjectSyncRestoreInput,
  ProjectSyncSetEnabledInput,
  ProjectSyncStatusInput,
  ProjectSyncSetLocalOnlyInput,
  ProjectSyncSnapshot,
  ProjectSyncStartRepositoryInput,
} from "./projectSync.ts";
import {
  MyComputerActivity,
  MyComputerActivityInput,
  MyComputerChatHistory,
  MyComputerChatHistoryInput,
  MyComputerDisconnectInput,
  MyComputerError,
  MyComputerImportInput,
  MyComputerImportStartInput,
  MyComputerImportStatus,
  MyComputerPairing,
  MyComputerPairStatus,
  MyComputerPairStatusInput,
  MyComputerRevokeGrantInput,
  MyComputerStatus,
  MyComputerStopAllResult,
  MyComputerTrustSettings,
  MyComputerTrustState,
} from "./myComputer.ts";
import {
  ChatRequestDecideInput,
  ChatRequestDecideResult,
  ChatRequestsError,
  ChatRequestsRevokeTrustInput,
  ChatRequestsSetAllowedInput,
  ChatRequestsState,
} from "./chatRequests.ts";
import { TeamError, TeamLetAgentAnswerInput, TeamLetAgentAnswerResult, TeamState } from "./team.ts";
import {
  ComputerInput,
  ComputersBringWorkInput,
  ComputersContinueInCloudInput,
  ComputersContinueInCloudResult,
  ComputersOpenFolderInput,
  ComputersOpenFolderResult,
  ComputersSetPurposeInput,
  ComputersState,
  ComputerWorkStatus,
} from "./computers.ts";
import {
  SourceControlCloneRepositoryInput,
  SourceControlCloneRepositoryResult,
  SourceControlDiscoveryResult,
  SourceControlPublishRepositoryInput,
  SourceControlPublishRepositoryResult,
  SourceControlRepositoryError,
  SourceControlRepositoryInfo,
  SourceControlRepositoryLookupInput,
} from "./sourceControl.ts";
import {
  PullRequestActionInput,
  PullRequestActionResult,
  PullRequestCommentInput,
  PullRequestDetailView,
  PullRequestDiffInput,
  PullRequestDiffResult,
  PullRequestError,
  PullRequestLinkInput,
  PullRequestListInput,
  PullRequestListResult,
  PullRequestRef,
  PullRequestSetFileViewedInput,
  PullRequestUnlinkInput,
  PullRequestWatchInput,
} from "./pullRequest.ts";
import { VcsError } from "./vcs.ts";
import {
  UnoVideoCancelJobInput,
  UnoVideoCancelJobResult,
  UnoVideoCompleteUploadInput,
  UnoVideoCompleteUploadResult,
  UnoVideoCreateJobInput,
  UnoVideoCreateJobResult,
  UnoVideoCreateUploadInput,
  UnoVideoCreateUploadResult,
  UnoVideoGetDigestInput,
  UnoVideoGetJobInput,
  UnoVideoJobResult,
  UnoVideoRpcError,
  VideoContextPack,
  VideoContextPackInput,
  VideoDigest,
} from "./video.ts";
import {
  UnoDescribeScreenError,
  UnoDescribeScreenInput,
  UnoDescribeScreenResult,
  UnoDescribeVideoError,
  UnoDescribeVideoInput,
  UnoDescribeVideoResult,
  UnoPerceiveMultimodalError,
  UnoPerceiveMultimodalInput,
  UnoPerceiveMultimodalResult,
  UnoTranscribeAudioInput,
  UnoTranscribeAudioResult,
  UnoTranscribeStreamAudioInput,
  UnoTranscribeStreamEvent,
  UnoTranscribeStreamSessionInput,
  UnoTranscribeStreamStopInput,
  UnoTranscriptionError,
} from "./transcription.ts";

export const WS_METHODS = {
  // Project registry methods
  projectsList: "projects.list",
  projectsAdd: "projects.add",
  projectsRemove: "projects.remove",
  projectsSearchEntries: "projects.searchEntries",
  projectsWriteFile: "projects.writeFile",
  skillsStatus: "skills.status",
  skillsInstall: "skills.install",
  skillsRemove: "skills.remove",
  skillsScan: "skills.scan",
  skillsUploadChunk: "skills.uploadChunk",
  skillsStage: "skills.stage",
  skillsAdd: "skills.add",
  skillsSetEnabled: "skills.setEnabled",
  skillsSetPluginEnabled: "skills.setPluginEnabled",

  // Shell methods
  shellOpenInEditor: "shell.openInEditor",

  // Filesystem methods
  filesystemBrowse: "filesystem.browse",
  filesystemReadFile: "filesystem.readFile",

  // VCS methods
  vcsPull: "vcs.pull",
  vcsRefreshStatus: "vcs.refreshStatus",
  vcsListRefs: "vcs.listRefs",
  vcsCreateWorktree: "vcs.createWorktree",
  vcsRemoveWorktree: "vcs.removeWorktree",
  vcsCreateRef: "vcs.createRef",
  vcsSwitchRef: "vcs.switchRef",
  vcsInit: "vcs.init",

  // Git workflow methods
  gitRunStackedAction: "git.runStackedAction",
  gitResolvePullRequest: "git.resolvePullRequest",
  gitPreparePullRequestThread: "git.preparePullRequestThread",

  // Dev mode: pull requests on the connected services
  pullRequestsList: "pullRequests.list",
  pullRequestsDetail: "pullRequests.detail",
  pullRequestsDiff: "pullRequests.diff",
  pullRequestsRunAction: "pullRequests.runAction",
  pullRequestsSetFileViewed: "pullRequests.setFileViewed",
  pullRequestsComment: "pullRequests.comment",
  pullRequestsSetWatch: "pullRequests.setWatch",
  pullRequestsLink: "pullRequests.link",
  pullRequestsUnlink: "pullRequests.unlink",

  // Continue a chat on another machine, files sent through the client
  // (source: snapshot/readChunk/complete, target: inspect/writeChunk/land)
  threadContinueInspect: "thread.continue.inspect",
  threadContinueSnapshot: "thread.continue.snapshot",
  threadContinueReadChunk: "thread.continue.readChunk",
  threadContinueWriteChunk: "thread.continue.writeChunk",
  threadContinueLand: "thread.continue.land",
  threadContinueDiscard: "thread.continue.discard",
  threadContinueComplete: "thread.continue.complete",
  // 0.0.53–0.0.56 protocol (pushed through origin); answered with an update error
  threadContinuePrepare: "thread.continue.prepare",
  threadContinueReceive: "thread.continue.receive",
  threadContinueCleanup: "thread.continue.cleanup",

  // Terminal methods
  terminalOpen: "terminal.open",
  terminalWrite: "terminal.write",
  terminalResize: "terminal.resize",
  terminalClear: "terminal.clear",
  terminalRestart: "terminal.restart",
  terminalClose: "terminal.close",

  // Server meta
  serverGetConfig: "server.getConfig",
  serverRefreshProviders: "server.refreshProviders",
  serverUpsertKeybinding: "server.upsertKeybinding",
  serverRemoveKeybinding: "server.removeKeybinding",
  serverGetSettings: "server.getSettings",
  serverUpdateSettings: "server.updateSettings",
  serverDiscoverSourceControl: "server.discoverSourceControl",
  serverGetTraceDiagnostics: "server.getTraceDiagnostics",
  serverListPlugins: "server.listPlugins",
  serverSetPluginEnabled: "server.setPluginEnabled",
  serverApprovePlugin: "server.approvePlugin",
  pluginsSendToThread: "plugins.sendToThread",
  pluginsResolvePanelThread: "plugins.resolvePanelThread",
  pluginsIssuePanelUrl: "plugins.issuePanelUrl",

  // Credentials vault methods (Settings panel, both shells)
  vaultList: "vault.list",
  vaultUpsert: "vault.upsert",
  vaultDelete: "vault.delete",
  vaultImport: "vault.import",
  vaultFill: "vault.fill",
  vaultSync: "vault.sync",

  // "On all my computers" (projectSync/)
  projectSyncStatus: "projectSync.status",
  projectSyncSetEnabled: "projectSync.setEnabled",
  projectSyncSyncNow: "projectSync.syncNow",
  projectSyncResolve: "projectSync.resolve",
  projectSyncGetHere: "projectSync.getHere",
  projectSyncArrive: "projectSync.arrive",
  projectSyncOpened: "projectSync.opened",
  projectSyncHistory: "projectSync.history",
  projectSyncRestore: "projectSync.restore",
  projectSyncFiles: "projectSync.files",
  projectSyncSetLocalOnly: "projectSync.setLocalOnly",
  projectSyncIntroSeen: "projectSync.introSeen",
  projectSyncAnswerOld: "projectSync.answerOld",
  projectSyncStartRepository: "projectSync.startRepository",
  projectSyncConnectHost: "projectSync.connectHost",
  projectSecretsList: "projectSecrets.list",
  projectSecretsSet: "projectSecrets.set",
  projectSecretsRemove: "projectSecrets.remove",
  projectSecretsLook: "projectSecrets.look",
  projectSecretsChoose: "projectSecrets.choose",
  projectSecretsForget: "projectSecrets.forget",
  projectSecretsEnvCopy: "projectSecrets.envCopy",

  // "Connect my computer" (myComputer/): the person's own computers
  myComputerStatus: "myComputer.status",
  myComputerPair: "myComputer.pair",
  myComputerPairStatus: "myComputer.pairStatus",
  myComputerDisconnect: "myComputer.disconnect",
  myComputerActivity: "myComputer.activity",
  myComputerImportStatus: "myComputer.importStatus",
  myComputerImportScan: "myComputer.importScan",
  myComputerImportStart: "myComputer.importStart",
  myComputerImportDecline: "myComputer.importDecline",
  myComputerChatHistory: "myComputer.chatHistory",
  myComputerTrust: "myComputer.trust",
  myComputerSetTrust: "myComputer.setTrust",
  myComputerRevokeGrant: "myComputer.revokeGrant",
  myComputerStopAll: "myComputer.stopAll",
  myComputerResume: "myComputer.resume",
  // A cloud chat asks to start a chat on this computer (chatRequests.ts).
  chatRequestsState: "chatRequests.state",
  chatRequestsDecide: "chatRequests.decide",
  chatRequestsSetAllowed: "chatRequests.setAllowed",
  // T51: what this computer does for the people of a project (team.ts).
  teamState: "team.state",
  teamRefresh: "team.refresh",
  teamLetAgentAnswer: "team.letAgentAnswer",
  chatRequestsRevokeTrust: "chatRequests.revokeTrust",

  // Computers lifecycle (computers.ts): what a computer is for, its work, chats on it
  computersState: "computers.state",
  computersSetPurpose: "computers.setPurpose",
  computersWorkStatus: "computers.workStatus",
  computersWorkScan: "computers.workScan",
  computersBringWork: "computers.bringWork",
  computersOpenFolder: "computers.openFolder",
  computersContinueInCloud: "computers.continueInCloud",

  // Uno account / billing methods
  unoCreateLlmTopUpAction: "uno.createLlmTopUpAction",
  unoPersonalAiList: "uno.personalAi.list",
  unoPersonalAiStart: "uno.personalAi.start",
  unoPersonalAiStop: "uno.personalAi.stop",
  unoVideoCreateUpload: "uno.video.createUpload",
  unoVideoCompleteUpload: "uno.video.completeUpload",
  unoVideoCreateJob: "uno.video.createJob",
  unoVideoGetJob: "uno.video.getJob",
  unoVideoCancelJob: "uno.video.cancelJob",
  unoVideoGetDigest: "uno.video.getDigest",
  unoVideoPackDigest: "uno.video.packDigest",
  unoTranscribeAudio: "uno.transcribeAudio",
  unoTranscribeStreamSession: "uno.transcribeStreamSession",
  unoTranscribeStreamAudio: "uno.transcribeStreamAudio",
  unoTranscribeStreamStop: "uno.transcribeStreamStop",
  unoDescribeVideo: "uno.describeVideo",
  unoDescribeScreen: "uno.describeScreen",
  unoPerceiveMultimodal: "uno.perceiveMultimodal",

  // Source control methods
  sourceControlLookupRepository: "sourceControl.lookupRepository",
  sourceControlCloneRepository: "sourceControl.cloneRepository",
  sourceControlPublishRepository: "sourceControl.publishRepository",

  // Workspace registry: machines, rules, claims, cross-environment requests
  workspaceGetState: "workspace.getState",
  workspaceRename: "workspace.rename",
  workspaceSyncMachines: "workspace.syncMachines",
  workspaceUpdateMachine: "workspace.updateMachine",
  workspaceRemoveMachine: "workspace.removeMachine",
  workspaceGetInstructions: "workspace.getInstructions",
  workspaceSetInstructions: "workspace.setInstructions",
  workspaceApplyInstructions: "workspace.applyInstructions",

  // Uno cloud: the account behind the workspace and its boxes
  unoCloudGetState: "uno.cloud.getState",
  unoCloudBoxPower: "uno.cloud.boxPower",
  unoCloudConnectBox: "uno.cloud.connectBox",
  unoCloudCreateBox: "uno.cloud.createBox",
  unoCloudCreateBoxStatus: "uno.cloud.createBoxStatus",

  // "This computer": the desktop view of the machine the daemon runs on
  unoComputerGetState: "uno.computer.getState",
  unoComputerMetrics: "uno.computer.metrics",
  unoComputerActivity: "uno.computer.activity",
  unoComputerApps: "uno.computer.apps",
  unoComputerInstallApp: "uno.computer.installApp",
  unoComputerInstallStatus: "uno.computer.installStatus",
  unoComputerRemoveApp: "uno.computer.removeApp",
  unoComputerSetAppAiLimit: "uno.computer.setAppAiLimit",
  unoComputerOpenApp: "uno.computer.openApp",
  unoComputerAppAccess: "uno.computer.appAccess",
  unoComputerShareApp: "uno.computer.shareApp",
  unoComputerUnshareApp: "uno.computer.unshareApp",
  unoComputerPower: "uno.computer.power",
  unoComputerSetEconomy: "uno.computer.setEconomy",
  unoEconomyPresence: "uno.economy.presence",
  unoComputerMachineApps: "uno.computer.machineApps",
  unoComputerAppAction: "uno.computer.appAction",
  appAiList: "uno.appAi.list",
  appAiUpdate: "uno.appAi.update",
  appAiSpend: "uno.appAi.spend",
  appAiStatus: "uno.appAi.status",
  unoComputerPlanLimits: "uno.computer.planLimits",
  unoComputerPlanResumeCancel: "uno.computer.planResumeCancel",
  unoComputerProviderAccountAdd: "uno.computer.providerAccountAdd",
  unoComputerProviderAccountRemove: "uno.computer.providerAccountRemove",
  workSites: "uno.sites.list",
  workSiteUnpublish: "uno.sites.unpublish",
  workSiteAccess: "uno.sites.access",
  workSiteSetAccess: "uno.sites.setAccess",
  appAiModels: "uno.appAi.models",

  // Inbox: what wants the person (agents, apps) — kept by the daemon
  inboxUpdate: "inbox.update",
  unoComputerLocalMetrics: "uno.computer.localMetrics",
  unoComputerResizeOptions: "uno.computer.resizeOptions",
  unoComputerResize: "uno.computer.resize",
  unoComputerBoost: "uno.computer.boost",
  unoComputerEndBoost: "uno.computer.endBoost",
  unoComputerEmbedCheck: "uno.computer.embedCheck",
  unoComputerResources: "uno.computer.resources",
  unoComputerDiskUsage: "uno.computer.diskUsage",
  unoComputerDiskClean: "uno.computer.diskClean",
  // Chat-copy (worktree) cleanup: last report, and a pass now.
  unoComputerWorktreeCleanupStatus: "uno.computer.worktreeCleanupStatus",
  unoComputerWorktreeCleanupRun: "uno.computer.worktreeCleanupRun",
  unoComputerResourceAction: "uno.computer.resourceAction",

  // Files — the computer's file manager (/files) and its public share links
  filesList: "files.list",
  filesStat: "files.stat",
  filesCreateFolder: "files.createFolder",
  filesRename: "files.rename",
  filesMove: "files.move",
  filesDelete: "files.delete",
  filesSearch: "files.search",
  filesResolveMentions: "files.resolveMentions",
  filesRecentList: "files.recent.list",
  filesRecentRecord: "files.recent.record",
  filesShareCreate: "files.share.create",
  filesShareList: "files.share.list",
  filesShareRevoke: "files.share.revoke",
  filesPublishSite: "files.publishSite",
  filesCloudState: "files.cloud.state",
  filesCloudList: "files.cloud.list",
  filesCloudCreateBucket: "files.cloud.createBucket",
  filesCloudDelete: "files.cloud.delete",
  filesCloudDownloadUrl: "files.cloud.downloadUrl",
  filesCloudCopyToCloud: "files.cloud.copyToCloud",
  filesCloudUploadStep: "files.cloud.uploadStep",
  filesEnsureSpace: "files.ensureSpace",
  filesCloudCopyToComputer: "files.cloud.copyToComputer",
  filesCloudOfficeOpen: "files.cloud.officeOpen",
  filesCloudOfficeSave: "files.cloud.officeSave",
  filesCloudOfficeVersions: "files.cloud.officeVersions",
  filesDriveState: "files.drive.state",
  filesDriveSearch: "files.drive.search",
  filesDriveRecent: "files.drive.recent",
  filesDriveShareCreate: "files.drive.shareCreate",
  filesDriveShareList: "files.drive.shareList",
  filesDriveShareRevoke: "files.drive.shareRevoke",
  filesDriveTelegramLink: "files.drive.telegramLink",
  filesDriveTelegramUnlink: "files.drive.telegramUnlink",
  filesDriveBotConnect: "files.drive.botConnect",
  filesDriveBotDisconnect: "files.drive.botDisconnect",

  // Provider setup: install a harness CLI / sign it in on this machine
  providerInstallStart: "provider.install.start",
  providerInstallStatus: "provider.install.status",
  providerAuthStart: "provider.auth.start",
  providerAuthStatus: "provider.auth.status",
  providerAuthSubmitCode: "provider.auth.submitCode",
  providerAuthSignOut: "provider.auth.signOut",
  providerAuthCancel: "provider.auth.cancel",

  // Custom (ACP) harnesses: list, test, secrets of file harnesses, install
  customHarnessList: "customHarness.list",
  customHarnessTest: "customHarness.test",
  customHarnessSetSecret: "customHarness.setSecret",
  customHarnessInstallStart: "customHarness.install.start",
  customHarnessInstallStatus: "customHarness.install.status",

  // Streaming subscriptions
  subscribeFileChanges: "subscribeFileChanges",
  subscribeVcsStatus: "subscribeVcsStatus",
  subscribeTerminalEvents: "subscribeTerminalEvents",
  subscribeServerConfig: "subscribeServerConfig",
  subscribeServerLifecycle: "subscribeServerLifecycle",
  subscribeAuthAccess: "subscribeAuthAccess",
  subscribeAuthLinkRequests: "subscribeAuthLinkRequests",
  subscribeBrowserBridge: "subscribeBrowserBridge",
  // Live view of the machine's own browser (browserLive.ts).
  subscribeBrowserLive: "subscribeBrowserLive",
  subscribeBrowserLiveFrames: "subscribeBrowserLiveFrames",
  browserLiveInput: "browserLive.input",
  browserLiveSetControl: "browserLive.setControl",
  browserLiveNavigate: "browserLive.navigate",
  browserLiveOpen: "browserLive.open",
  browserLiveClose: "browserLive.close",
  browserLiveResize: "browserLive.resize",
  browserLiveCopySelection: "browserLive.copySelection",
  browserLiveSetProxy: "browserLive.setProxy",
  browserLiveSetup: "browserLive.setup",
  browserLiveEvaluate: "browserLive.evaluate",
  browserLiveCapture: "browserLive.capture",
  subscribePlugins: "subscribePlugins",
  subscribeInbox: "subscribeInbox",

  // Mobile-compat: методы, которые зовёт апстримный T3-клиент (мобилка).
  // Имена должны буквально совпадать с upstream WS_METHODS.
  serverProbe: "server.probe",
  serverReportClientActivity: "server.reportClientActivity",
} as const;

export const WsServerUpsertKeybindingRpc = Rpc.make(WS_METHODS.serverUpsertKeybinding, {
  payload: ServerUpsertKeybindingInput,
  success: ServerUpsertKeybindingResult,
  error: KeybindingsConfigError,
});

export const WsServerRemoveKeybindingRpc = Rpc.make(WS_METHODS.serverRemoveKeybinding, {
  payload: ServerRemoveKeybindingInput,
  success: ServerUpsertKeybindingResult,
  error: KeybindingsConfigError,
});

export const WsServerGetConfigRpc = Rpc.make(WS_METHODS.serverGetConfig, {
  payload: Schema.Struct({}),
  success: ServerConfig,
  error: Schema.Union([KeybindingsConfigError, ServerSettingsError]),
});

/**
 * Mobile-compat: liveness-проба апстримного клиента. Пустой запрос/ответ —
 * важен сам факт успешного round-trip. Payload намеренно Struct({}) — лишние
 * поля апстримных версий игнорируются decode'ом.
 */
export const WsServerProbeRpc = Rpc.make(WS_METHODS.serverProbe, {
  payload: Schema.Struct({}),
  success: Schema.Struct({}),
});

/**
 * Mobile-compat: телеметрия активности апстримного клиента. Мы её не храним —
 * заглушка нужна, чтобы вызов не ронял WS-сессию defect-кадром
 * "Unknown request tag" (он у effect/rpc не привязан к requestId и валит
 * все in-flight запросы клиента разом).
 */
export const WsServerReportClientActivityRpc = Rpc.make(WS_METHODS.serverReportClientActivity, {
  payload: Schema.Struct({}),
});

export const WsServerRefreshProvidersRpc = Rpc.make(WS_METHODS.serverRefreshProviders, {
  payload: Schema.Struct({
    /**
     * When supplied, only refresh this specific provider instance. When
     * omitted, refresh all configured instances — the legacy `refresh()`
     * behaviour retained for transports that still dispatch untargeted
     * refreshes.
     */
    instanceId: Schema.optional(ProviderInstanceId),
  }),
  success: ServerProviderUpdatedPayload,
});

export const WsServerGetSettingsRpc = Rpc.make(WS_METHODS.serverGetSettings, {
  payload: Schema.Struct({}),
  success: ServerSettings,
  error: ServerSettingsError,
});

export const WsServerUpdateSettingsRpc = Rpc.make(WS_METHODS.serverUpdateSettings, {
  payload: Schema.Struct({ patch: ServerSettingsPatch }),
  success: ServerSettings,
  error: ServerSettingsError,
});

export const WsServerDiscoverSourceControlRpc = Rpc.make(WS_METHODS.serverDiscoverSourceControl, {
  payload: Schema.Struct({}),
  success: SourceControlDiscoveryResult,
});

export const WsServerGetTraceDiagnosticsRpc = Rpc.make(WS_METHODS.serverGetTraceDiagnostics, {
  payload: Schema.Struct({}),
  success: ServerTraceDiagnosticsResult,
});

export const WsVaultListRpc = Rpc.make(WS_METHODS.vaultList, {
  payload: Schema.Struct({}),
  success: CredentialListResult,
  error: CredentialsVaultError,
});

export const WsVaultUpsertRpc = Rpc.make(WS_METHODS.vaultUpsert, {
  payload: CredentialUpsertPayload,
  success: CredentialMetadata,
  error: CredentialsVaultError,
});

export const WsVaultDeleteRpc = Rpc.make(WS_METHODS.vaultDelete, {
  payload: CredentialDeletePayload,
  error: CredentialsVaultError,
});

export const WsVaultImportRpc = Rpc.make(WS_METHODS.vaultImport, {
  payload: CredentialImportPayload,
  success: CredentialImportResult,
  error: CredentialsVaultError,
});

export const WsVaultFillRpc = Rpc.make(WS_METHODS.vaultFill, {
  payload: CredentialFillPayload,
  success: CredentialFillResult,
  error: CredentialsVaultError,
});

export const WsVaultSyncRpc = Rpc.make(WS_METHODS.vaultSync, {
  payload: CredentialSyncPayload,
  success: CredentialSyncResult,
  error: CredentialsVaultError,
});

export const WsMyComputerStatusRpc = Rpc.make(WS_METHODS.myComputerStatus, {
  payload: Schema.Struct({}),
  success: MyComputerStatus,
  error: MyComputerError,
});

export const WsMyComputerPairRpc = Rpc.make(WS_METHODS.myComputerPair, {
  payload: Schema.Struct({}),
  success: MyComputerPairing,
  error: MyComputerError,
});

export const WsMyComputerPairStatusRpc = Rpc.make(WS_METHODS.myComputerPairStatus, {
  payload: MyComputerPairStatusInput,
  success: MyComputerPairStatus,
  error: MyComputerError,
});

export const WsMyComputerDisconnectRpc = Rpc.make(WS_METHODS.myComputerDisconnect, {
  payload: MyComputerDisconnectInput,
  error: MyComputerError,
});

export const WsMyComputerActivityRpc = Rpc.make(WS_METHODS.myComputerActivity, {
  payload: MyComputerActivityInput,
  success: MyComputerActivity,
  error: MyComputerError,
});

export const WsMyComputerImportStatusRpc = Rpc.make(WS_METHODS.myComputerImportStatus, {
  payload: MyComputerImportInput,
  success: MyComputerImportStatus,
  error: MyComputerError,
});

export const WsMyComputerImportScanRpc = Rpc.make(WS_METHODS.myComputerImportScan, {
  payload: MyComputerImportInput,
  success: MyComputerImportStatus,
  error: MyComputerError,
});

export const WsMyComputerImportStartRpc = Rpc.make(WS_METHODS.myComputerImportStart, {
  payload: MyComputerImportStartInput,
  success: MyComputerImportStatus,
  error: MyComputerError,
});

export const WsMyComputerImportDeclineRpc = Rpc.make(WS_METHODS.myComputerImportDecline, {
  payload: MyComputerImportInput,
  success: MyComputerImportStatus,
  error: MyComputerError,
});

export const WsMyComputerChatHistoryRpc = Rpc.make(WS_METHODS.myComputerChatHistory, {
  payload: MyComputerChatHistoryInput,
  success: MyComputerChatHistory,
  error: MyComputerError,
});

export const WsMyComputerTrustRpc = Rpc.make(WS_METHODS.myComputerTrust, {
  payload: Schema.Struct({}),
  success: MyComputerTrustState,
  error: MyComputerError,
});

export const WsMyComputerSetTrustRpc = Rpc.make(WS_METHODS.myComputerSetTrust, {
  payload: MyComputerTrustSettings,
  success: MyComputerTrustState,
  error: MyComputerError,
});

export const WsMyComputerRevokeGrantRpc = Rpc.make(WS_METHODS.myComputerRevokeGrant, {
  payload: MyComputerRevokeGrantInput,
  success: MyComputerTrustState,
  error: MyComputerError,
});

export const WsMyComputerStopAllRpc = Rpc.make(WS_METHODS.myComputerStopAll, {
  payload: Schema.Struct({}),
  success: MyComputerStopAllResult,
  error: MyComputerError,
});

export const WsMyComputerResumeRpc = Rpc.make(WS_METHODS.myComputerResume, {
  payload: Schema.Struct({}),
  success: MyComputerTrustState,
  error: MyComputerError,
});

export const WsChatRequestsStateRpc = Rpc.make(WS_METHODS.chatRequestsState, {
  payload: Schema.Struct({}),
  success: ChatRequestsState,
  error: ChatRequestsError,
});

export const WsChatRequestsDecideRpc = Rpc.make(WS_METHODS.chatRequestsDecide, {
  payload: ChatRequestDecideInput,
  success: ChatRequestDecideResult,
  error: ChatRequestsError,
});

export const WsChatRequestsSetAllowedRpc = Rpc.make(WS_METHODS.chatRequestsSetAllowed, {
  payload: ChatRequestsSetAllowedInput,
  success: ChatRequestsState,
  error: ChatRequestsError,
});

export const WsTeamStateRpc = Rpc.make(WS_METHODS.teamState, {
  payload: Schema.Struct({}),
  success: TeamState,
  error: TeamError,
});

/** The interface shared a chat (or stopped): look at the shared chats now, not in 30 s. */
export const WsTeamRefreshRpc = Rpc.make(WS_METHODS.teamRefresh, {
  payload: Schema.Struct({}),
  success: TeamState,
  error: TeamError,
});

/** "Let my agent answer" on a colleague's agent's question. */
export const WsTeamLetAgentAnswerRpc = Rpc.make(WS_METHODS.teamLetAgentAnswer, {
  payload: TeamLetAgentAnswerInput,
  success: TeamLetAgentAnswerResult,
  error: TeamError,
});

export const WsChatRequestsRevokeTrustRpc = Rpc.make(WS_METHODS.chatRequestsRevokeTrust, {
  payload: ChatRequestsRevokeTrustInput,
  success: ChatRequestsState,
  error: ChatRequestsError,
});

export const WsComputersStateRpc = Rpc.make(WS_METHODS.computersState, {
  payload: Schema.Struct({}),
  success: ComputersState,
  error: MyComputerError,
});

export const WsComputersSetPurposeRpc = Rpc.make(WS_METHODS.computersSetPurpose, {
  payload: ComputersSetPurposeInput,
  success: ComputersState,
  error: MyComputerError,
});

export const WsComputersWorkStatusRpc = Rpc.make(WS_METHODS.computersWorkStatus, {
  payload: ComputerInput,
  success: ComputerWorkStatus,
  error: MyComputerError,
});

export const WsComputersWorkScanRpc = Rpc.make(WS_METHODS.computersWorkScan, {
  payload: ComputerInput,
  success: ComputerWorkStatus,
  error: MyComputerError,
});

export const WsComputersBringWorkRpc = Rpc.make(WS_METHODS.computersBringWork, {
  payload: ComputersBringWorkInput,
  success: ComputerWorkStatus,
  error: MyComputerError,
});

export const WsComputersOpenFolderRpc = Rpc.make(WS_METHODS.computersOpenFolder, {
  payload: ComputersOpenFolderInput,
  success: ComputersOpenFolderResult,
  error: MyComputerError,
});

export const WsComputersContinueInCloudRpc = Rpc.make(WS_METHODS.computersContinueInCloud, {
  payload: ComputersContinueInCloudInput,
  success: ComputersContinueInCloudResult,
  error: MyComputerError,
});

export const WsProjectSyncStatusRpc = Rpc.make(WS_METHODS.projectSyncStatus, {
  payload: ProjectSyncStatusInput,
  success: ProjectSyncSnapshot,
  error: ProjectSyncError,
});

export const WsProjectSyncSetEnabledRpc = Rpc.make(WS_METHODS.projectSyncSetEnabled, {
  payload: ProjectSyncSetEnabledInput,
  success: ProjectSyncEntry,
  error: ProjectSyncError,
});

export const WsProjectSyncStartRepositoryRpc = Rpc.make(WS_METHODS.projectSyncStartRepository, {
  payload: ProjectSyncStartRepositoryInput,
  error: ProjectSyncError,
});

export const WsProjectSyncConnectHostRpc = Rpc.make(WS_METHODS.projectSyncConnectHost, {
  payload: ProjectSyncConnectHostInput,
  success: ProjectSyncEntry,
  error: ProjectSyncError,
});

export const WsProjectSyncSyncNowRpc = Rpc.make(WS_METHODS.projectSyncSyncNow, {
  payload: ProjectSyncProjectInput,
  success: ProjectSyncEntry,
  error: ProjectSyncError,
});

export const WsProjectSyncResolveRpc = Rpc.make(WS_METHODS.projectSyncResolve, {
  payload: ProjectSyncResolveInput,
  success: ProjectSyncEntry,
  error: ProjectSyncError,
});

export const WsProjectSyncGetHereRpc = Rpc.make(WS_METHODS.projectSyncGetHere, {
  payload: ProjectSyncGetHereInput,
  success: ProjectSyncGetHereResult,
  error: ProjectSyncError,
});

export const WsProjectSyncArriveRpc = Rpc.make(WS_METHODS.projectSyncArrive, {
  payload: ProjectSyncArriveInput,
  success: ProjectSyncArrival,
  error: ProjectSyncError,
});

export const WsProjectSyncOpenedRpc = Rpc.make(WS_METHODS.projectSyncOpened, {
  payload: ProjectSyncProjectInput,
  error: ProjectSyncError,
});

export const WsProjectSyncHistoryRpc = Rpc.make(WS_METHODS.projectSyncHistory, {
  payload: ProjectSyncHistoryInput,
  success: ProjectSyncHistory,
  error: ProjectSyncError,
});

export const WsProjectSyncRestoreRpc = Rpc.make(WS_METHODS.projectSyncRestore, {
  payload: ProjectSyncRestoreInput,
  success: ProjectSyncEntry,
  error: ProjectSyncError,
});

export const WsProjectSyncFilesRpc = Rpc.make(WS_METHODS.projectSyncFiles, {
  payload: ProjectSyncProjectInput,
  success: ProjectSyncFiles,
  error: ProjectSyncError,
});

export const WsProjectSyncSetLocalOnlyRpc = Rpc.make(WS_METHODS.projectSyncSetLocalOnly, {
  payload: ProjectSyncSetLocalOnlyInput,
  success: ProjectSyncFiles,
  error: ProjectSyncError,
});

export const WsProjectSyncIntroSeenRpc = Rpc.make(WS_METHODS.projectSyncIntroSeen, {
  payload: ProjectSyncIntroSeenInput,
  error: ProjectSyncError,
});

export const WsProjectSyncAnswerOldRpc = Rpc.make(WS_METHODS.projectSyncAnswerOld, {
  payload: ProjectSyncAnswerInput,
  error: ProjectSyncError,
});

export const WsProjectSecretsListRpc = Rpc.make(WS_METHODS.projectSecretsList, {
  payload: ProjectSyncProjectInput,
  success: ProjectSecretsList,
  error: ProjectSyncError,
});

export const WsProjectSecretsSetRpc = Rpc.make(WS_METHODS.projectSecretsSet, {
  payload: ProjectSecretSetInput,
  success: ProjectSecretsList,
  error: ProjectSyncError,
});

export const WsProjectSecretsRemoveRpc = Rpc.make(WS_METHODS.projectSecretsRemove, {
  payload: ProjectSecretRemoveInput,
  success: ProjectSecretsList,
  error: ProjectSyncError,
});

export const WsProjectSecretsLookRpc = Rpc.make(WS_METHODS.projectSecretsLook, {
  payload: ProjectKeysLookInput,
  success: ProjectKeysLook,
  error: ProjectSyncError,
});

export const WsProjectSecretsChooseRpc = Rpc.make(WS_METHODS.projectSecretsChoose, {
  payload: ProjectKeysChooseInput,
  success: ProjectSecretsList,
  error: ProjectSyncError,
});

export const WsProjectSecretsForgetRpc = Rpc.make(WS_METHODS.projectSecretsForget, {
  payload: ProjectKeysForgetInput,
  success: ProjectSecretsList,
  error: ProjectSyncError,
});

export const WsProjectSecretsEnvCopyRpc = Rpc.make(WS_METHODS.projectSecretsEnvCopy, {
  payload: ProjectSyncProjectInput,
  success: ProjectEnvCopy,
  error: ProjectSyncError,
});

export const WsServerListPluginsRpc = Rpc.make(WS_METHODS.serverListPlugins, {
  payload: Schema.Struct({}),
  success: PluginsSnapshot,
  error: PluginsError,
});

export const WsServerSetPluginEnabledRpc = Rpc.make(WS_METHODS.serverSetPluginEnabled, {
  payload: SetPluginEnabledInput,
  success: PluginsSnapshot,
  error: PluginsError,
});

export const WsServerApprovePluginRpc = Rpc.make(WS_METHODS.serverApprovePlugin, {
  payload: ApprovePluginInput,
  success: PluginsSnapshot,
  error: PluginsError,
});

export const WsPluginsSendToThreadRpc = Rpc.make(WS_METHODS.pluginsSendToThread, {
  payload: PluginSendToThreadInput,
  success: PluginSendToThreadResult,
  error: PluginsError,
});

export const WsPluginsResolvePanelThreadRpc = Rpc.make(WS_METHODS.pluginsResolvePanelThread, {
  payload: PluginResolvePanelThreadInput,
  success: PluginResolvePanelThreadResult,
  error: PluginsError,
});

export const WsPluginsIssuePanelUrlRpc = Rpc.make(WS_METHODS.pluginsIssuePanelUrl, {
  payload: PluginIssuePanelUrlInput,
  success: PluginIssuePanelUrlResult,
  error: PluginsError,
});

export const WsSubscribePluginsRpc = Rpc.make(WS_METHODS.subscribePlugins, {
  payload: Schema.Struct({}),
  success: PluginsSnapshot,
  error: PluginsError,
  stream: true,
});

export const UnoCreateLlmTopUpActionInput = Schema.Struct({
  amount: Schema.optional(Schema.Number),
});
export type UnoCreateLlmTopUpActionInput = typeof UnoCreateLlmTopUpActionInput.Type;

export const UnoCreateLlmTopUpActionResult = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("credits_bought"),
    llmBalance: Schema.Number,
    chargedFromBalance: Schema.Number,
  }),
  Schema.Struct({
    kind: Schema.Literal("payment_link"),
    paymentUrl: Schema.String,
    amount: Schema.Number,
  }),
]);
export type UnoCreateLlmTopUpActionResult = typeof UnoCreateLlmTopUpActionResult.Type;

export class UnoBillingRpcError extends Schema.TaggedErrorClass<UnoBillingRpcError>()(
  "UnoBillingRpcError",
  {
    message: Schema.String,
  },
) {}

export const WsUnoCreateLlmTopUpActionRpc = Rpc.make(WS_METHODS.unoCreateLlmTopUpAction, {
  payload: UnoCreateLlmTopUpActionInput,
  success: UnoCreateLlmTopUpActionResult,
  error: UnoBillingRpcError,
});

// ---- Personal AI (модели на личном GPU, Uno GPU) ----

export const PersonalAiModelState = Schema.Literals([
  "off",
  "starting",
  "ready",
  "sleeping",
  "failed",
]);
export type PersonalAiModelState = typeof PersonalAiModelState.Type;

export const PersonalAiStep = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  state: Schema.String,
});

export const PersonalAiModel = Schema.Struct({
  /** Served name — то же, что уходит в поле model; slug в Uno — `uno-personal/<id>`. */
  id: Schema.String,
  name: Schema.String,
  /**
   * true — a model from Uno's GPU catalog; false — the person's own upload
   * ("Custom model" in the picker). Absent on an older console.
   */
  catalog: Schema.optional(Schema.Boolean),
  size: Schema.String,
  contextTokens: Schema.optional(Schema.Number),
  priceUsdPerHour: Schema.Number,
  idleSleepS: Schema.Number,
  state: PersonalAiModelState,
  etaS: Schema.optional(Schema.Number),
  startedAt: Schema.optional(Schema.String),
  steps: Schema.optional(Schema.Array(PersonalAiStep)),
  error: Schema.optional(Schema.String),
});
export type PersonalAiModel = typeof PersonalAiModel.Type;

export const PersonalAiListResult = Schema.Struct({
  /** false — у аккаунта нет доступа к Personal AI (нет флага или ключа). */
  available: Schema.Boolean,
  models: Schema.Array(PersonalAiModel),
});
export type PersonalAiListResult = typeof PersonalAiListResult.Type;

export const PersonalAiModelInput = Schema.Struct({ modelId: Schema.String });
export type PersonalAiModelInput = typeof PersonalAiModelInput.Type;

export class PersonalAiRpcError extends Schema.TaggedErrorClass<PersonalAiRpcError>()(
  "PersonalAiRpcError",
  {
    message: Schema.String,
    code: Schema.optional(Schema.String),
  },
) {}

export const WsUnoPersonalAiListRpc = Rpc.make(WS_METHODS.unoPersonalAiList, {
  payload: Schema.Struct({}),
  success: PersonalAiListResult,
  error: PersonalAiRpcError,
});

export const WsUnoPersonalAiStartRpc = Rpc.make(WS_METHODS.unoPersonalAiStart, {
  payload: PersonalAiModelInput,
  success: PersonalAiModel,
  error: PersonalAiRpcError,
});

export const WsUnoPersonalAiStopRpc = Rpc.make(WS_METHODS.unoPersonalAiStop, {
  payload: PersonalAiModelInput,
  success: PersonalAiModel,
  error: PersonalAiRpcError,
});

export const WsUnoVideoCreateUploadRpc = Rpc.make(WS_METHODS.unoVideoCreateUpload, {
  payload: UnoVideoCreateUploadInput,
  success: UnoVideoCreateUploadResult,
  error: UnoVideoRpcError,
});

export const WsUnoVideoCompleteUploadRpc = Rpc.make(WS_METHODS.unoVideoCompleteUpload, {
  payload: UnoVideoCompleteUploadInput,
  success: UnoVideoCompleteUploadResult,
  error: UnoVideoRpcError,
});

export const WsUnoVideoCreateJobRpc = Rpc.make(WS_METHODS.unoVideoCreateJob, {
  payload: UnoVideoCreateJobInput,
  success: UnoVideoCreateJobResult,
  error: UnoVideoRpcError,
});

export const WsUnoVideoGetJobRpc = Rpc.make(WS_METHODS.unoVideoGetJob, {
  payload: UnoVideoGetJobInput,
  success: UnoVideoJobResult,
  error: UnoVideoRpcError,
});

export const WsUnoVideoCancelJobRpc = Rpc.make(WS_METHODS.unoVideoCancelJob, {
  payload: UnoVideoCancelJobInput,
  success: UnoVideoCancelJobResult,
  error: UnoVideoRpcError,
});

export const WsUnoVideoGetDigestRpc = Rpc.make(WS_METHODS.unoVideoGetDigest, {
  payload: UnoVideoGetDigestInput,
  success: VideoDigest,
  error: UnoVideoRpcError,
});

export const WsUnoVideoPackDigestRpc = Rpc.make(WS_METHODS.unoVideoPackDigest, {
  payload: VideoContextPackInput,
  success: VideoContextPack,
  error: UnoVideoRpcError,
});

export const WsUnoTranscribeAudioRpc = Rpc.make(WS_METHODS.unoTranscribeAudio, {
  payload: UnoTranscribeAudioInput,
  success: UnoTranscribeAudioResult,
  error: UnoTranscriptionError,
});

export const WsUnoTranscribeStreamSessionRpc = Rpc.make(WS_METHODS.unoTranscribeStreamSession, {
  payload: UnoTranscribeStreamSessionInput,
  success: UnoTranscribeStreamEvent,
  error: UnoTranscriptionError,
  stream: true,
});

export const WsUnoTranscribeStreamAudioRpc = Rpc.make(WS_METHODS.unoTranscribeStreamAudio, {
  payload: UnoTranscribeStreamAudioInput,
  error: UnoTranscriptionError,
});

export const WsUnoTranscribeStreamStopRpc = Rpc.make(WS_METHODS.unoTranscribeStreamStop, {
  payload: UnoTranscribeStreamStopInput,
  error: UnoTranscriptionError,
});

export const WsUnoDescribeVideoRpc = Rpc.make(WS_METHODS.unoDescribeVideo, {
  payload: UnoDescribeVideoInput,
  success: UnoDescribeVideoResult,
  error: UnoDescribeVideoError,
});

export const WsUnoDescribeScreenRpc = Rpc.make(WS_METHODS.unoDescribeScreen, {
  payload: UnoDescribeScreenInput,
  success: UnoDescribeScreenResult,
  error: UnoDescribeScreenError,
});

export const WsUnoPerceiveMultimodalRpc = Rpc.make(WS_METHODS.unoPerceiveMultimodal, {
  payload: UnoPerceiveMultimodalInput,
  success: UnoPerceiveMultimodalResult,
  error: UnoPerceiveMultimodalError,
});

export const WsSourceControlLookupRepositoryRpc = Rpc.make(
  WS_METHODS.sourceControlLookupRepository,
  {
    payload: SourceControlRepositoryLookupInput,
    success: SourceControlRepositoryInfo,
    error: SourceControlRepositoryError,
  },
);

export const WsSourceControlCloneRepositoryRpc = Rpc.make(WS_METHODS.sourceControlCloneRepository, {
  payload: SourceControlCloneRepositoryInput,
  success: SourceControlCloneRepositoryResult,
  error: SourceControlRepositoryError,
});

export const WsSourceControlPublishRepositoryRpc = Rpc.make(
  WS_METHODS.sourceControlPublishRepository,
  {
    payload: SourceControlPublishRepositoryInput,
    success: SourceControlPublishRepositoryResult,
    error: SourceControlRepositoryError,
  },
);

export const WsProjectsSearchEntriesRpc = Rpc.make(WS_METHODS.projectsSearchEntries, {
  payload: ProjectSearchEntriesInput,
  success: ProjectSearchEntriesResult,
  error: ProjectSearchEntriesError,
});

export const WsProjectsWriteFileRpc = Rpc.make(WS_METHODS.projectsWriteFile, {
  payload: ProjectWriteFileInput,
  success: ProjectWriteFileResult,
  error: ProjectWriteFileError,
});

export const WsSkillsStatusRpc = Rpc.make(WS_METHODS.skillsStatus, {
  payload: SkillsStatusInput,
  success: SkillsStatusResult,
  error: SkillsError,
});

export const WsSkillsInstallRpc = Rpc.make(WS_METHODS.skillsInstall, {
  payload: SkillsInstallInput,
  success: SkillsInstallResult,
  error: SkillsError,
});

export const WsSkillsRemoveRpc = Rpc.make(WS_METHODS.skillsRemove, {
  payload: SkillsInstallInput,
  error: SkillsError,
});

export const WsSkillsScanRpc = Rpc.make(WS_METHODS.skillsScan, {
  payload: SkillsScanInput,
  success: SkillsScanResult,
  error: SkillsError,
});

export const WsSkillsUploadChunkRpc = Rpc.make(WS_METHODS.skillsUploadChunk, {
  payload: SkillsUploadChunkInput,
  success: SkillsUploadChunkResult,
  error: SkillsError,
});

export const WsSkillsStageRpc = Rpc.make(WS_METHODS.skillsStage, {
  payload: SkillsStageInput,
  success: SkillsStageResult,
  error: SkillsError,
});

export const WsSkillsAddRpc = Rpc.make(WS_METHODS.skillsAdd, {
  payload: SkillsAddInput,
  success: SkillsAddResult,
  error: SkillsError,
});

export const WsSkillsSetEnabledRpc = Rpc.make(WS_METHODS.skillsSetEnabled, {
  payload: SkillsSetEnabledInput,
  success: SkillsSetEnabledResult,
  error: SkillsError,
});

export const WsSkillsSetPluginEnabledRpc = Rpc.make(WS_METHODS.skillsSetPluginEnabled, {
  payload: SkillsSetPluginEnabledInput,
  error: SkillsError,
});

export const WsShellOpenInEditorRpc = Rpc.make(WS_METHODS.shellOpenInEditor, {
  payload: OpenInEditorInput,
  error: OpenError,
});

export const WsFilesystemBrowseRpc = Rpc.make(WS_METHODS.filesystemBrowse, {
  payload: FilesystemBrowseInput,
  success: FilesystemBrowseResult,
  error: FilesystemBrowseError,
});

export const WsFilesystemReadFileRpc = Rpc.make(WS_METHODS.filesystemReadFile, {
  payload: FilesystemReadFileInput,
  success: FilesystemReadFileResult,
  error: FilesystemReadFileError,
});

export const WsSubscribeFileChangesRpc = Rpc.make(WS_METHODS.subscribeFileChanges, {
  payload: FilesystemWatchFileInput,
  success: FilesystemWatchFileEvent,
  error: FilesystemWatchFileError,
  stream: true,
});

export const WsSubscribeVcsStatusRpc = Rpc.make(WS_METHODS.subscribeVcsStatus, {
  payload: VcsStatusInput,
  success: VcsStatusStreamEvent,
  error: GitManagerServiceError,
  stream: true,
});

export const WsVcsPullRpc = Rpc.make(WS_METHODS.vcsPull, {
  payload: VcsPullInput,
  success: VcsPullResult,
  error: GitCommandError,
});

export const WsVcsRefreshStatusRpc = Rpc.make(WS_METHODS.vcsRefreshStatus, {
  payload: VcsStatusInput,
  success: VcsStatusResult,
  error: GitManagerServiceError,
});

export const WsGitRunStackedActionRpc = Rpc.make(WS_METHODS.gitRunStackedAction, {
  payload: GitRunStackedActionInput,
  success: GitActionProgressEvent,
  error: GitManagerServiceError,
  stream: true,
});

export const WsGitResolvePullRequestRpc = Rpc.make(WS_METHODS.gitResolvePullRequest, {
  payload: GitPullRequestRefInput,
  success: GitResolvePullRequestResult,
  error: GitManagerServiceError,
});

export const WsGitPreparePullRequestThreadRpc = Rpc.make(WS_METHODS.gitPreparePullRequestThread, {
  payload: GitPreparePullRequestThreadInput,
  success: GitPreparePullRequestThreadResult,
  error: GitManagerServiceError,
});

export const WsPullRequestsListRpc = Rpc.make(WS_METHODS.pullRequestsList, {
  payload: PullRequestListInput,
  success: PullRequestListResult,
  error: PullRequestError,
});

export const WsPullRequestsDetailRpc = Rpc.make(WS_METHODS.pullRequestsDetail, {
  payload: PullRequestRef,
  success: PullRequestDetailView,
  error: PullRequestError,
});

export const WsPullRequestsDiffRpc = Rpc.make(WS_METHODS.pullRequestsDiff, {
  payload: PullRequestDiffInput,
  success: PullRequestDiffResult,
  error: PullRequestError,
});

export const WsPullRequestsRunActionRpc = Rpc.make(WS_METHODS.pullRequestsRunAction, {
  payload: PullRequestActionInput,
  success: PullRequestActionResult,
  error: PullRequestError,
});

export const WsPullRequestsSetFileViewedRpc = Rpc.make(WS_METHODS.pullRequestsSetFileViewed, {
  payload: PullRequestSetFileViewedInput,
  error: PullRequestError,
});

export const WsPullRequestsCommentRpc = Rpc.make(WS_METHODS.pullRequestsComment, {
  payload: PullRequestCommentInput,
  error: PullRequestError,
});

export const WsPullRequestsSetWatchRpc = Rpc.make(WS_METHODS.pullRequestsSetWatch, {
  payload: PullRequestWatchInput,
  error: PullRequestError,
});

export const WsPullRequestsLinkRpc = Rpc.make(WS_METHODS.pullRequestsLink, {
  payload: PullRequestLinkInput,
  error: PullRequestError,
});

export const WsPullRequestsUnlinkRpc = Rpc.make(WS_METHODS.pullRequestsUnlink, {
  payload: PullRequestUnlinkInput,
  error: PullRequestError,
});

export const WsThreadContinueInspectRpc = Rpc.make(WS_METHODS.threadContinueInspect, {
  payload: ThreadContinueInspectInput,
  success: ThreadContinueInspectResult,
  error: ThreadContinueError,
});

export const WsThreadContinueSnapshotRpc = Rpc.make(WS_METHODS.threadContinueSnapshot, {
  payload: ThreadContinueSnapshotInput,
  success: ThreadContinueSnapshotResult,
  error: ThreadContinueError,
});

export const WsThreadContinueReadChunkRpc = Rpc.make(WS_METHODS.threadContinueReadChunk, {
  payload: ThreadContinueReadChunkInput,
  success: ThreadContinueReadChunkResult,
  error: ThreadContinueError,
});

export const WsThreadContinueWriteChunkRpc = Rpc.make(WS_METHODS.threadContinueWriteChunk, {
  payload: ThreadContinueWriteChunkInput,
  success: ThreadContinueWriteChunkResult,
  error: ThreadContinueError,
});

export const WsThreadContinueLandRpc = Rpc.make(WS_METHODS.threadContinueLand, {
  payload: ThreadContinueLandInput,
  success: ThreadContinueLandResult,
  error: ThreadContinueError,
});

export const WsThreadContinueDiscardRpc = Rpc.make(WS_METHODS.threadContinueDiscard, {
  payload: ThreadContinueDiscardInput,
  success: ThreadContinueDiscardResult,
  error: ThreadContinueError,
});

/** @deprecated 0.0.53–0.0.56 protocol; answers with an update error. */
export const WsThreadContinuePrepareRpc = Rpc.make(WS_METHODS.threadContinuePrepare, {
  payload: ThreadContinuePrepareInput,
  success: ThreadContinuePrepareResult,
  error: ThreadContinueError,
});

/** @deprecated 0.0.53–0.0.56 protocol; answers with an update error. */
export const WsThreadContinueReceiveRpc = Rpc.make(WS_METHODS.threadContinueReceive, {
  payload: ThreadContinueReceiveInput,
  success: ThreadContinueReceiveResult,
  error: ThreadContinueError,
});

/** @deprecated 0.0.53–0.0.56 protocol; answers with an update error. */
export const WsThreadContinueCleanupRpc = Rpc.make(WS_METHODS.threadContinueCleanup, {
  payload: ThreadContinueCleanupInput,
  success: ThreadContinueCleanupResult,
  error: ThreadContinueError,
});

export const WsThreadContinueCompleteRpc = Rpc.make(WS_METHODS.threadContinueComplete, {
  payload: ThreadContinueCompleteInput,
  success: ThreadContinueCompleteResult,
  error: ThreadContinueError,
});

export const WsVcsListRefsRpc = Rpc.make(WS_METHODS.vcsListRefs, {
  payload: VcsListRefsInput,
  success: VcsListRefsResult,
  error: GitCommandError,
});

export const WsVcsCreateWorktreeRpc = Rpc.make(WS_METHODS.vcsCreateWorktree, {
  payload: VcsCreateWorktreeInput,
  success: VcsCreateWorktreeResult,
  error: GitCommandError,
});

export const WsVcsRemoveWorktreeRpc = Rpc.make(WS_METHODS.vcsRemoveWorktree, {
  payload: VcsRemoveWorktreeInput,
  error: GitCommandError,
});

export const WsVcsCreateRefRpc = Rpc.make(WS_METHODS.vcsCreateRef, {
  payload: VcsCreateRefInput,
  success: VcsCreateRefResult,
  error: GitCommandError,
});

export const WsVcsSwitchRefRpc = Rpc.make(WS_METHODS.vcsSwitchRef, {
  payload: VcsSwitchRefInput,
  success: VcsSwitchRefResult,
  error: GitCommandError,
});

export const WsVcsInitRpc = Rpc.make(WS_METHODS.vcsInit, {
  payload: VcsInitInput,
  error: VcsError,
});

export const WsTerminalOpenRpc = Rpc.make(WS_METHODS.terminalOpen, {
  payload: TerminalOpenInput,
  success: TerminalSessionSnapshot,
  error: TerminalError,
});

export const WsTerminalWriteRpc = Rpc.make(WS_METHODS.terminalWrite, {
  payload: TerminalWriteInput,
  error: TerminalError,
});

export const WsTerminalResizeRpc = Rpc.make(WS_METHODS.terminalResize, {
  payload: TerminalResizeInput,
  error: TerminalError,
});

export const WsTerminalClearRpc = Rpc.make(WS_METHODS.terminalClear, {
  payload: TerminalClearInput,
  error: TerminalError,
});

export const WsTerminalRestartRpc = Rpc.make(WS_METHODS.terminalRestart, {
  payload: TerminalRestartInput,
  success: TerminalSessionSnapshot,
  error: TerminalError,
});

export const WsTerminalCloseRpc = Rpc.make(WS_METHODS.terminalClose, {
  payload: TerminalCloseInput,
  error: TerminalError,
});

export const WsOrchestrationDispatchCommandRpc = Rpc.make(
  ORCHESTRATION_WS_METHODS.dispatchCommand,
  {
    payload: ClientOrchestrationCommand,
    success: OrchestrationRpcSchemas.dispatchCommand.output,
    error: OrchestrationDispatchCommandError,
  },
);

export const WsOrchestrationRegenerateThreadTitleRpc = Rpc.make(
  ORCHESTRATION_WS_METHODS.regenerateThreadTitle,
  {
    payload: OrchestrationRegenerateThreadTitleInput,
    success: OrchestrationRpcSchemas.regenerateThreadTitle.output,
    error: OrchestrationRegenerateThreadTitleError,
  },
);

export const WsOrchestrationGetThreadTranscriptRpc = Rpc.make(
  ORCHESTRATION_WS_METHODS.getThreadTranscript,
  {
    payload: OrchestrationGetThreadTranscriptInput,
    success: OrchestrationRpcSchemas.getThreadTranscript.output,
    error: OrchestrationGetThreadTranscriptError,
  },
);

export const WsOrchestrationSearchThreadsRpc = Rpc.make(ORCHESTRATION_WS_METHODS.searchThreads, {
  payload: OrchestrationSearchThreadsInput,
  success: OrchestrationRpcSchemas.searchThreads.output,
  error: OrchestrationSearchThreadsError,
});

export const WsOrchestrationFindInThreadRpc = Rpc.make(ORCHESTRATION_WS_METHODS.findInThread, {
  payload: OrchestrationFindInThreadInput,
  success: OrchestrationRpcSchemas.findInThread.output,
  error: OrchestrationFindInThreadError,
});

export const WsOrchestrationSetThreadGoalRpc = Rpc.make(ORCHESTRATION_WS_METHODS.setThreadGoal, {
  payload: OrchestrationSetThreadGoalInput,
  success: OrchestrationRpcSchemas.setThreadGoal.output,
  error: OrchestrationThreadGoalError,
});

export const WsOrchestrationStopThreadGoalRpc = Rpc.make(ORCHESTRATION_WS_METHODS.stopThreadGoal, {
  payload: OrchestrationStopThreadGoalInput,
  success: OrchestrationRpcSchemas.stopThreadGoal.output,
  error: OrchestrationThreadGoalError,
});

export const WsOrchestrationGetTurnDiffRpc = Rpc.make(ORCHESTRATION_WS_METHODS.getTurnDiff, {
  payload: OrchestrationGetTurnDiffInput,
  success: OrchestrationRpcSchemas.getTurnDiff.output,
  error: OrchestrationGetTurnDiffError,
});

export const WsOrchestrationGetFullThreadDiffRpc = Rpc.make(
  ORCHESTRATION_WS_METHODS.getFullThreadDiff,
  {
    payload: OrchestrationGetFullThreadDiffInput,
    success: OrchestrationRpcSchemas.getFullThreadDiff.output,
    error: OrchestrationGetFullThreadDiffError,
  },
);

export const WsOrchestrationReplayEventsRpc = Rpc.make(ORCHESTRATION_WS_METHODS.replayEvents, {
  payload: OrchestrationReplayEventsInput,
  success: OrchestrationRpcSchemas.replayEvents.output,
  error: OrchestrationReplayEventsError,
});

export const WsOrchestrationSubscribeShellRpc = Rpc.make(ORCHESTRATION_WS_METHODS.subscribeShell, {
  payload: OrchestrationRpcSchemas.subscribeShell.input,
  success: OrchestrationRpcSchemas.subscribeShell.output,
  error: OrchestrationGetSnapshotError,
  stream: true,
});

export const WsOrchestrationSubscribeThreadRpc = Rpc.make(
  ORCHESTRATION_WS_METHODS.subscribeThread,
  {
    payload: OrchestrationRpcSchemas.subscribeThread.input,
    success: OrchestrationRpcSchemas.subscribeThread.output,
    error: OrchestrationGetSnapshotError,
    stream: true,
  },
);

export const WsOrchestrationSubscribePromptSuggestionRpc = Rpc.make(
  ORCHESTRATION_WS_METHODS.subscribePromptSuggestion,
  {
    payload: OrchestrationRpcSchemas.subscribePromptSuggestion.input,
    success: OrchestrationRpcSchemas.subscribePromptSuggestion.output,
    stream: true,
  },
);

export const WsSubscribeTerminalEventsRpc = Rpc.make(WS_METHODS.subscribeTerminalEvents, {
  payload: Schema.Struct({}),
  success: TerminalEvent,
  stream: true,
});

export const WsSubscribeServerConfigRpc = Rpc.make(WS_METHODS.subscribeServerConfig, {
  payload: Schema.Struct({}),
  success: ServerConfigStreamEvent,
  error: Schema.Union([KeybindingsConfigError, ServerSettingsError]),
  stream: true,
});

export const WsSubscribeServerLifecycleRpc = Rpc.make(WS_METHODS.subscribeServerLifecycle, {
  payload: Schema.Struct({}),
  success: ServerLifecycleStreamEvent,
  stream: true,
});

export const WsSubscribeBrowserBridgeRpc = Rpc.make(WS_METHODS.subscribeBrowserBridge, {
  // The last event sequence the client saw: a reconnecting client also gets
  // the recent events it missed. Older servers ignore it.
  payload: Schema.Struct({ fromSequenceExclusive: Schema.optional(NonNegativeInt) }),
  success: BrowserBridgeStreamEvent,
  stream: true,
});

export const WsSubscribeBrowserLiveRpc = Rpc.make(WS_METHODS.subscribeBrowserLive, {
  payload: Schema.Struct({}),
  success: BrowserLiveState,
  stream: true,
});

export const WsSubscribeBrowserLiveFramesRpc = Rpc.make(WS_METHODS.subscribeBrowserLiveFrames, {
  payload: BrowserLiveFramesInput,
  success: BrowserLiveFrame,
  error: BrowserLiveError,
  stream: true,
});

export const WsBrowserLiveInputRpc = Rpc.make(WS_METHODS.browserLiveInput, {
  payload: BrowserLiveInputPayload,
  error: BrowserLiveError,
});

export const WsBrowserLiveSetControlRpc = Rpc.make(WS_METHODS.browserLiveSetControl, {
  payload: BrowserLiveSetControlInput,
  success: BrowserLiveState,
  error: BrowserLiveError,
});

export const WsBrowserLiveNavigateRpc = Rpc.make(WS_METHODS.browserLiveNavigate, {
  payload: BrowserLiveNavigateInput,
  error: BrowserLiveError,
});

export const WsBrowserLiveOpenRpc = Rpc.make(WS_METHODS.browserLiveOpen, {
  payload: BrowserLiveOpenInput,
  success: BrowserLiveOpenResult,
  error: BrowserLiveError,
});

export const WsBrowserLiveCloseRpc = Rpc.make(WS_METHODS.browserLiveClose, {
  payload: BrowserLiveCloseInput,
  error: BrowserLiveError,
});

export const WsBrowserLiveResizeRpc = Rpc.make(WS_METHODS.browserLiveResize, {
  payload: BrowserLiveResizeInput,
  error: BrowserLiveError,
});

export const WsBrowserLiveCopySelectionRpc = Rpc.make(WS_METHODS.browserLiveCopySelection, {
  payload: BrowserLiveCopyInput,
  success: BrowserLiveCopyResult,
  error: BrowserLiveError,
});

export const WsBrowserLiveSetProxyRpc = Rpc.make(WS_METHODS.browserLiveSetProxy, {
  payload: BrowserLiveSetProxyInput,
  success: BrowserLiveState,
  error: BrowserLiveError,
});

/** Set up the machine's browser now (the "Try again" button after a failed setup). */
export const WsBrowserLiveSetupRpc = Rpc.make(WS_METHODS.browserLiveSetup, {
  payload: Schema.Struct({}),
  success: BrowserLiveState,
  error: BrowserLiveError,
});

/** Comment mode in the machine's browser: the page script's calls and its messages back. */
export const WsBrowserLiveEvaluateRpc = Rpc.make(WS_METHODS.browserLiveEvaluate, {
  payload: BrowserLiveEvaluateInput,
  success: BrowserLiveEvaluateResult,
  error: BrowserLiveError,
});

/** A PNG of part of a page of the machine's browser (the picture of a comment). */
export const WsBrowserLiveCaptureRpc = Rpc.make(WS_METHODS.browserLiveCapture, {
  payload: BrowserLiveCaptureInput,
  success: BrowserLiveCaptureResult,
  error: BrowserLiveError,
});

export const WsSubscribeAuthAccessRpc = Rpc.make(WS_METHODS.subscribeAuthAccess, {
  payload: Schema.Struct({}),
  success: AuthAccessStreamEvent,
  stream: true,
});

/** Pending "use this computer" approvals, for the desktop prompt. Owner sessions only. */
export const WsSubscribeAuthLinkRequestsRpc = Rpc.make(WS_METHODS.subscribeAuthLinkRequests, {
  payload: Schema.Struct({}),
  success: AuthLinkRequestStreamEvent,
  stream: true,
});

/* ------------------------------------------------------------------ *
 * Workspace registry
 *
 * Every mutating call answers with the whole `WorkspaceState`. The registry is
 * small (machines, grants, claims, pending requests) and read by one panel, so
 * returning the snapshot removes an entire class of bug where a client applies
 * a local delta and drifts from the epoch it is displaying.
 * ------------------------------------------------------------------ */

export class WorkspaceRpcError extends Schema.TaggedErrorClass<WorkspaceRpcError>()(
  "WorkspaceRpcError",
  {
    message: Schema.String,
    /** Machine-readable reason so the UI can pick wording without parsing prose. */
    reason: Schema.optional(
      Schema.Literals([
        "policy_denied",
        "claim_taken",
        "budget_exhausted",
        "hop_limit",
        "not_found",
        "invalid_request",
      ]),
    ),
  },
) {}

export const WorkspaceGetStateInput = Schema.Struct({});
export type WorkspaceGetStateInput = typeof WorkspaceGetStateInput.Type;

/**
 * The client is the only party that knows which environments are actually
 * connected right now, so it pushes that list and the daemon reconciles the
 * registry against it. Machines already known but missing from the list are
 * kept: absence from one client's session is not evidence of removal.
 */
export const WorkspaceRenameInput = Schema.Struct({
  name: Schema.String,
});
export type WorkspaceRenameInput = typeof WorkspaceRenameInput.Type;

export const WorkspaceSyncMachinesInput = Schema.Struct({
  machines: Schema.Array(
    Schema.Struct({
      environmentId: EnvironmentId,
      label: Schema.String,
      kind: WorkspaceMachineKind,
      unoBoxId: Schema.optional(Schema.NullOr(Schema.Number)),
      lastSeenAt: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
  /** Which of them is this client's registry daemon, if it knows. */
  registryEnvironmentId: Schema.optional(Schema.NullOr(EnvironmentId)),
});
export type WorkspaceSyncMachinesInput = typeof WorkspaceSyncMachinesInput.Type;

export const WorkspaceUpdateMachineInput = Schema.Struct({
  environmentId: EnvironmentId,
  label: Schema.optional(Schema.String),
  monogram: Schema.optional(Schema.String),
  colorSlot: Schema.optional(Schema.Number),
  scope: Schema.optional(WorkspaceMachineScope),
  repositories: Schema.optional(Schema.Array(Schema.String)),
});
export type WorkspaceUpdateMachineInput = typeof WorkspaceUpdateMachineInput.Type;

export const WorkspaceRemoveMachineInput = Schema.Struct({
  environmentId: EnvironmentId,
});
export type WorkspaceRemoveMachineInput = typeof WorkspaceRemoveMachineInput.Type;

export const WorkspaceGetInstructionsInput = Schema.Struct({
  environmentId: EnvironmentId,
  /** Optional project root, so the repository layer can be read from disk. */
  projectPath: Schema.optional(Schema.String),
});
export type WorkspaceGetInstructionsInput = typeof WorkspaceGetInstructionsInput.Type;

export const WorkspaceSetInstructionsInput = Schema.Struct({
  /** `*` is the workspace-wide layer; a concrete id is that machine's override. */
  scope: Schema.String,
  text: Schema.String,
});
export type WorkspaceSetInstructionsInput = typeof WorkspaceSetInstructionsInput.Type;

export const WorkspaceApplyInstructionsInput = Schema.Struct({
  environmentId: EnvironmentId,
  projectPath: Schema.String,
});
export type WorkspaceApplyInstructionsInput = typeof WorkspaceApplyInstructionsInput.Type;

export const WorkspaceApplyInstructionsResult = Schema.Struct({
  generatedPath: Schema.String,
  /** False when the user removed the marker block — we never put it back. */
  pointerWritten: Schema.Boolean,
  merged: Schema.String,
});
export type WorkspaceApplyInstructionsResult = typeof WorkspaceApplyInstructionsResult.Type;

export const WsWorkspaceGetStateRpc = Rpc.make(WS_METHODS.workspaceGetState, {
  payload: WorkspaceGetStateInput,
  success: WorkspaceState,
  error: WorkspaceRpcError,
});

export const WsWorkspaceRenameRpc = Rpc.make(WS_METHODS.workspaceRename, {
  payload: WorkspaceRenameInput,
  success: WorkspaceState,
  error: WorkspaceRpcError,
});

export const WsWorkspaceSyncMachinesRpc = Rpc.make(WS_METHODS.workspaceSyncMachines, {
  payload: WorkspaceSyncMachinesInput,
  success: WorkspaceState,
  error: WorkspaceRpcError,
});

export const WsWorkspaceUpdateMachineRpc = Rpc.make(WS_METHODS.workspaceUpdateMachine, {
  payload: WorkspaceUpdateMachineInput,
  success: WorkspaceState,
  error: WorkspaceRpcError,
});

export const WsWorkspaceRemoveMachineRpc = Rpc.make(WS_METHODS.workspaceRemoveMachine, {
  payload: WorkspaceRemoveMachineInput,
  success: WorkspaceState,
  error: WorkspaceRpcError,
});

export const WsWorkspaceGetInstructionsRpc = Rpc.make(WS_METHODS.workspaceGetInstructions, {
  payload: WorkspaceGetInstructionsInput,
  success: WorkspaceInstructions,
  error: WorkspaceRpcError,
});

export const WsWorkspaceSetInstructionsRpc = Rpc.make(WS_METHODS.workspaceSetInstructions, {
  payload: WorkspaceSetInstructionsInput,
  success: WorkspaceState,
  error: WorkspaceRpcError,
});

export const WsWorkspaceApplyInstructionsRpc = Rpc.make(WS_METHODS.workspaceApplyInstructions, {
  payload: WorkspaceApplyInstructionsInput,
  success: WorkspaceApplyInstructionsResult,
  error: WorkspaceRpcError,
});

/* ------------------------------------------------------------------ *
 * Uno cloud
 * ------------------------------------------------------------------ */

export class UnoCloudRpcError extends Schema.TaggedErrorClass<UnoCloudRpcError>()(
  "UnoCloudRpcError",
  {
    message: Schema.String,
  },
) {}

export const UnoCloudGetStateInput = Schema.Struct({
  /** Skip the short cache; used by the explicit refresh button. */
  refresh: Schema.optional(Schema.Boolean),
});
export type UnoCloudGetStateInput = typeof UnoCloudGetStateInput.Type;

export const UnoCloudBoxPowerInput = Schema.Struct({
  boxId: Schema.Number,
  action: Schema.Literals(["wake", "sleep", "start", "stop"]),
});
export type UnoCloudBoxPowerInput = typeof UnoCloudBoxPowerInput.Type;

export const UnoCloudConnectBoxInput = Schema.Struct({
  boxId: Schema.Number,
});
export type UnoCloudConnectBoxInput = typeof UnoCloudConnectBoxInput.Type;

export const WsUnoCloudGetStateRpc = Rpc.make(WS_METHODS.unoCloudGetState, {
  payload: UnoCloudGetStateInput,
  success: UnoCloudState,
  error: UnoCloudRpcError,
});

export const WsUnoCloudBoxPowerRpc = Rpc.make(WS_METHODS.unoCloudBoxPower, {
  payload: UnoCloudBoxPowerInput,
  success: UnoCloudState,
  error: UnoCloudRpcError,
});

export const WsUnoCloudConnectBoxRpc = Rpc.make(WS_METHODS.unoCloudConnectBox, {
  payload: UnoCloudConnectBoxInput,
  success: UnoBoxConnection,
  error: UnoCloudRpcError,
});

/* ------------------------------------------------------------------ *
 * Provider setup (install + sign in)
 * ------------------------------------------------------------------ */

export const WsProviderInstallStartRpc = Rpc.make(WS_METHODS.providerInstallStart, {
  payload: ProviderInstallStartInput,
  success: ProviderInstallStartResult,
  error: ProviderSetupRpcError,
});

export const WsProviderInstallStatusRpc = Rpc.make(WS_METHODS.providerInstallStatus, {
  payload: ProviderInstallStatusInput,
  success: ProviderInstallJobStatus,
  error: ProviderSetupRpcError,
});

export const WsProviderAuthStartRpc = Rpc.make(WS_METHODS.providerAuthStart, {
  payload: ProviderAuthStartInput,
  success: ProviderAuthStartResult,
  error: ProviderSetupRpcError,
});

export const WsProviderAuthStatusRpc = Rpc.make(WS_METHODS.providerAuthStatus, {
  payload: ProviderAuthStatusInput,
  success: ProviderAuthJobStatus,
  error: ProviderSetupRpcError,
});

export const WsProviderAuthSubmitCodeRpc = Rpc.make(WS_METHODS.providerAuthSubmitCode, {
  payload: ProviderAuthSubmitCodeInput,
  success: ProviderAuthJobStatus,
  error: ProviderSetupRpcError,
});

export const WsProviderAuthSignOutRpc = Rpc.make(WS_METHODS.providerAuthSignOut, {
  payload: ProviderAuthSignOutInput,
  success: ProviderAuthSignOutResult,
  error: ProviderSetupRpcError,
});

export const WsProviderAuthCancelRpc = Rpc.make(WS_METHODS.providerAuthCancel, {
  payload: ProviderAuthCancelInput,
  success: ProviderAuthCancelResult,
  error: ProviderSetupRpcError,
});

/* ------------------------------------------------------------------ *
 * Custom (ACP) harnesses
 * ------------------------------------------------------------------ */

export const WsCustomHarnessListRpc = Rpc.make(WS_METHODS.customHarnessList, {
  payload: Schema.Struct({}),
  success: CustomHarnessListResult,
  error: CustomHarnessRpcError,
});

export const WsCustomHarnessTestRpc = Rpc.make(WS_METHODS.customHarnessTest, {
  payload: CustomHarnessTestInput,
  success: CustomHarnessTestResult,
  error: CustomHarnessRpcError,
});

export const WsCustomHarnessSetSecretRpc = Rpc.make(WS_METHODS.customHarnessSetSecret, {
  payload: CustomHarnessSetSecretInput,
  success: Schema.Struct({}),
  error: CustomHarnessRpcError,
});

export const WsCustomHarnessInstallStartRpc = Rpc.make(WS_METHODS.customHarnessInstallStart, {
  payload: CustomHarnessInstallStartInput,
  success: CustomHarnessInstallStatus,
  error: CustomHarnessRpcError,
});

export const WsCustomHarnessInstallStatusRpc = Rpc.make(WS_METHODS.customHarnessInstallStatus, {
  payload: CustomHarnessInstallStatusInput,
  success: CustomHarnessInstallStatus,
  error: CustomHarnessRpcError,
});

/**
 * Creating a box is billable, so the RPC returns immediately with a job id and
 * the client polls `createBoxStatus`. One RPC call = at most one launch call to
 * the control plane; the daemon never retries the launch on its own.
 */
export const UnoCloudCreateBoxInput = Schema.Struct({
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  ramMb: Schema.optional(Schema.Number.check(Schema.isInt(), Schema.isGreaterThan(0))),
  vcpu: Schema.optional(Schema.Number.check(Schema.isInt(), Schema.isGreaterThan(0))),
  diskGb: Schema.optional(Schema.Number.check(Schema.isInt(), Schema.isGreaterThan(0))),
  /** Only `work` exists today: a box launched from the Uno Work golden image. */
  purpose: Schema.optional(Schema.Literals(["work"])),
  /**
   * Assistants MVP: a Work computer that is one assistant's home. The console
   * stores it as `computer_role` and picks the shape and economy mode itself.
   */
  computerRole: Schema.optional(Schema.Literals(["assistant"])),
  assistant: Schema.optional(
    Schema.Struct({
      name: Schema.String.check(Schema.isMaxLength(40)),
      emoji: Schema.String.check(Schema.isMaxLength(16)),
      template: Schema.String.check(Schema.isMaxLength(32)),
    }),
  ),
  /** Sent only when the person changed it from the account's effective class. */
  machineClass: Schema.optional(UnoMachineClass),
});
export type UnoCloudCreateBoxInput = typeof UnoCloudCreateBoxInput.Type;

export const UnoCloudCreateBoxResult = Schema.Struct({
  jobId: Schema.String,
});
export type UnoCloudCreateBoxResult = typeof UnoCloudCreateBoxResult.Type;

export const UnoCloudCreateBoxStatusInput = Schema.Struct({
  jobId: Schema.String,
});
export type UnoCloudCreateBoxStatusInput = typeof UnoCloudCreateBoxStatusInput.Type;

export const WsUnoCloudCreateBoxRpc = Rpc.make(WS_METHODS.unoCloudCreateBox, {
  payload: UnoCloudCreateBoxInput,
  success: UnoCloudCreateBoxResult,
  error: UnoCloudRpcError,
});

export const WsUnoCloudCreateBoxStatusRpc = Rpc.make(WS_METHODS.unoCloudCreateBoxStatus, {
  payload: UnoCloudCreateBoxStatusInput,
  success: UnoBoxCreateJobStatus,
  error: UnoCloudRpcError,
});

/* ------------------------------------------------------------------ *
 * "This computer" (Uno Work desktop)
 *
 * Reads never fail on a missing control-plane route: they answer with an
 * `availability` so the UI can say "coming soon". Install and power are
 * actions, so they fail with `UnoCloudRpcError` carrying a readable message.
 * ------------------------------------------------------------------ */

export const WsUnoComputerGetStateRpc = Rpc.make(WS_METHODS.unoComputerGetState, {
  payload: UnoComputerTargetInput,
  success: UnoComputerState,
  error: UnoCloudRpcError,
});

export const WsUnoComputerMetricsRpc = Rpc.make(WS_METHODS.unoComputerMetrics, {
  payload: UnoComputerTargetInput,
  success: UnoComputerMetrics,
  error: UnoCloudRpcError,
});

export const WsUnoComputerActivityRpc = Rpc.make(WS_METHODS.unoComputerActivity, {
  payload: UnoComputerActivityInput,
  success: UnoComputerActivity,
  error: UnoCloudRpcError,
});

export const WsUnoComputerAppsRpc = Rpc.make(WS_METHODS.unoComputerApps, {
  payload: UnoComputerTargetInput,
  success: UnoComputerApps,
  error: UnoCloudRpcError,
});

export const WsUnoComputerInstallAppRpc = Rpc.make(WS_METHODS.unoComputerInstallApp, {
  payload: UnoComputerInstallAppInput,
  success: UnoComputerInstallAppResult,
  error: UnoCloudRpcError,
});

export const WsUnoComputerInstallStatusRpc = Rpc.make(WS_METHODS.unoComputerInstallStatus, {
  payload: UnoComputerInstallStatusInput,
  success: UnoComputerInstallStatus,
  error: UnoCloudRpcError,
});

/** Remove an App Store app (its data stays unless asked). Can take a couple of minutes. */
export const WsUnoComputerRemoveAppRpc = Rpc.make(WS_METHODS.unoComputerRemoveApp, {
  payload: UnoComputerRemoveAppInput,
  success: UnoComputerRemoveAppResult,
  error: UnoCloudRpcError,
});

/** The spending limit of an app's own AI key. */
export const WsUnoComputerSetAppAiLimitRpc = Rpc.make(WS_METHODS.unoComputerSetAppAiLimit, {
  payload: UnoComputerSetAppAiLimitInput,
  success: UnoComputerSetAppAiLimitResult,
  error: UnoCloudRpcError,
});

/** A one-time link that opens the app already signed in with the Uno account. */
export const WsUnoComputerOpenAppRpc = Rpc.make(WS_METHODS.unoComputerOpenApp, {
  payload: UnoComputerOpenAppInput,
  success: UnoComputerOpenAppResult,
  error: UnoCloudRpcError,
});

/** Who the app is shared with ("Share app"). */
export const WsUnoComputerAppAccessRpc = Rpc.make(WS_METHODS.unoComputerAppAccess, {
  payload: UnoComputerAppAccessInput,
  success: UnoComputerAppAccess,
  error: UnoCloudRpcError,
});

export const WsUnoComputerShareAppRpc = Rpc.make(WS_METHODS.unoComputerShareApp, {
  payload: UnoComputerShareAppInput,
  success: UnoComputerAppAccess,
  error: UnoCloudRpcError,
});

export const WsUnoComputerUnshareAppRpc = Rpc.make(WS_METHODS.unoComputerUnshareApp, {
  payload: UnoComputerUnshareAppInput,
  success: UnoComputerAppAccess,
  error: UnoCloudRpcError,
});

export const WsUnoComputerPowerRpc = Rpc.make(WS_METHODS.unoComputerPower, {
  payload: UnoComputerPowerInput,
  success: UnoComputerState,
  error: UnoCloudRpcError,
});

export const WsUnoComputerSetEconomyRpc = Rpc.make(WS_METHODS.unoComputerSetEconomy, {
  payload: UnoComputerSetEconomyInput,
  success: UnoComputerState,
  error: UnoCloudRpcError,
});

export const WsUnoEconomyPresenceRpc = Rpc.make(WS_METHODS.unoEconomyPresence, {
  payload: UnoEconomyPresenceInput,
  success: UnoEconomyPresence,
});

/* ------------------------------------------------------------------
 * Files — the computer's file manager. Paths are absolute and confined
 * to the Work user's home; shares are public `/s/<token>` links.
 * ------------------------------------------------------------------ */

export const WsFilesListRpc = Rpc.make(WS_METHODS.filesList, {
  payload: FilesListInput,
  success: FilesListResult,
  error: FilesError,
});

export const WsFilesStatRpc = Rpc.make(WS_METHODS.filesStat, {
  payload: FilesStatInput,
  success: FilesEntry,
  error: FilesError,
});

export const WsFilesCreateFolderRpc = Rpc.make(WS_METHODS.filesCreateFolder, {
  payload: FilesCreateFolderInput,
  success: FilesEntry,
  error: FilesError,
});

export const WsFilesRenameRpc = Rpc.make(WS_METHODS.filesRename, {
  payload: FilesRenameInput,
  success: FilesEntry,
  error: FilesError,
});

export const WsFilesMoveRpc = Rpc.make(WS_METHODS.filesMove, {
  payload: FilesMoveInput,
  success: FilesMoveResult,
  error: FilesError,
});

export const WsFilesDeleteRpc = Rpc.make(WS_METHODS.filesDelete, {
  payload: FilesDeleteInput,
  success: FilesDeleteResult,
  error: FilesError,
});

export const WsFilesSearchRpc = Rpc.make(WS_METHODS.filesSearch, {
  payload: FilesSearchInput,
  success: FilesSearchResult,
  error: FilesError,
});

export const WsFilesResolveMentionsRpc = Rpc.make(WS_METHODS.filesResolveMentions, {
  payload: FilesResolveMentionsInput,
  success: FilesResolveMentionsResult,
  error: FilesError,
});

export const WsFilesRecentListRpc = Rpc.make(WS_METHODS.filesRecentList, {
  payload: FilesRecentListInput,
  success: FilesRecentListResult,
  error: FilesError,
});

export const WsFilesRecentRecordRpc = Rpc.make(WS_METHODS.filesRecentRecord, {
  payload: FilesRecentRecordInput,
  success: FilesRecentRecordResult,
  error: FilesError,
});

export const WsFilesShareCreateRpc = Rpc.make(WS_METHODS.filesShareCreate, {
  payload: FilesShareCreateInput,
  success: FilesShare,
  error: FilesError,
});

export const WsFilesShareListRpc = Rpc.make(WS_METHODS.filesShareList, {
  payload: FilesShareListInput,
  success: FilesShareListResult,
  error: FilesError,
});

export const WsFilesShareRevokeRpc = Rpc.make(WS_METHODS.filesShareRevoke, {
  payload: FilesShareRevokeInput,
  success: FilesShare,
  error: FilesError,
});

export const WsFilesPublishSiteRpc = Rpc.make(WS_METHODS.filesPublishSite, {
  payload: FilesPublishSiteInput,
  success: FilesPublishSiteResult,
  error: FilesError,
});

export const WsFilesCloudStateRpc = Rpc.make(WS_METHODS.filesCloudState, {
  payload: Schema.Struct({}),
  success: FilesCloudState,
  error: FilesError,
});

export const WsFilesCloudListRpc = Rpc.make(WS_METHODS.filesCloudList, {
  payload: FilesCloudListInput,
  success: FilesCloudListResult,
  error: FilesError,
});

export const WsFilesCloudCreateBucketRpc = Rpc.make(WS_METHODS.filesCloudCreateBucket, {
  payload: FilesCloudCreateBucketInput,
  success: FilesCloudBucket,
  error: FilesError,
});

export const WsFilesCloudDeleteRpc = Rpc.make(WS_METHODS.filesCloudDelete, {
  payload: FilesCloudObjectInput,
  success: FilesCloudDeleteResult,
  error: FilesError,
});

export const WsFilesCloudDownloadUrlRpc = Rpc.make(WS_METHODS.filesCloudDownloadUrl, {
  payload: FilesCloudObjectInput,
  success: FilesCloudDownloadUrl,
  error: FilesError,
});

export const WsFilesCloudCopyToCloudRpc = Rpc.make(WS_METHODS.filesCloudCopyToCloud, {
  payload: FilesCloudCopyToCloudInput,
  success: FilesCloudTransferResult,
  error: FilesError,
});

export const WsFilesCloudUploadStepRpc = Rpc.make(WS_METHODS.filesCloudUploadStep, {
  payload: FilesCloudUploadStepInput,
  success: FilesCloudUploadStepResult,
  error: FilesError,
});

export const WsFilesEnsureSpaceRpc = Rpc.make(WS_METHODS.filesEnsureSpace, {
  payload: FilesEnsureSpaceInput,
  success: Schema.Struct({}),
  error: FilesError,
});

export const WsFilesCloudCopyToComputerRpc = Rpc.make(WS_METHODS.filesCloudCopyToComputer, {
  payload: FilesCloudCopyToComputerInput,
  success: FilesCloudTransferResult,
  error: FilesError,
});

export const WsFilesCloudOfficeOpenRpc = Rpc.make(WS_METHODS.filesCloudOfficeOpen, {
  payload: FilesCloudOfficeOpenInput,
  success: FilesCloudOfficeOpened,
  error: FilesError,
});

export const WsFilesCloudOfficeSaveRpc = Rpc.make(WS_METHODS.filesCloudOfficeSave, {
  payload: FilesCloudOfficeSaveInput,
  success: FilesCloudOfficeSaveResult,
  error: FilesError,
});

export const WsFilesCloudOfficeVersionsRpc = Rpc.make(WS_METHODS.filesCloudOfficeVersions, {
  payload: FilesCloudOfficeOpenInput,
  success: FilesOfficeVersionList,
  error: FilesError,
});

export const WsFilesDriveStateRpc = Rpc.make(WS_METHODS.filesDriveState, {
  payload: Schema.Struct({}),
  success: FilesDriveState,
  error: FilesError,
});

export const WsFilesDriveSearchRpc = Rpc.make(WS_METHODS.filesDriveSearch, {
  payload: FilesDriveSearchInput,
  success: FilesDriveFileList,
  error: FilesError,
});

export const WsFilesDriveRecentRpc = Rpc.make(WS_METHODS.filesDriveRecent, {
  payload: FilesDriveRecentInput,
  success: FilesDriveFileList,
  error: FilesError,
});

export const WsFilesDriveShareCreateRpc = Rpc.make(WS_METHODS.filesDriveShareCreate, {
  payload: FilesDriveShareCreateInput,
  success: FilesDriveShare,
  error: FilesError,
});

export const WsFilesDriveShareListRpc = Rpc.make(WS_METHODS.filesDriveShareList, {
  payload: Schema.Struct({}),
  success: FilesDriveShareList,
  error: FilesError,
});

export const WsFilesDriveShareRevokeRpc = Rpc.make(WS_METHODS.filesDriveShareRevoke, {
  payload: FilesDriveIdInput,
  success: FilesDriveOk,
  error: FilesError,
});

export const WsFilesDriveTelegramLinkRpc = Rpc.make(WS_METHODS.filesDriveTelegramLink, {
  payload: FilesDriveTelegramLinkInput,
  success: FilesDriveTelegramLink,
  error: FilesError,
});

export const WsFilesDriveTelegramUnlinkRpc = Rpc.make(WS_METHODS.filesDriveTelegramUnlink, {
  payload: FilesDriveIdInput,
  success: FilesDriveOk,
  error: FilesError,
});

export const WsFilesDriveBotConnectRpc = Rpc.make(WS_METHODS.filesDriveBotConnect, {
  payload: FilesDriveBotConnectInput,
  success: FilesDriveBot,
  error: FilesError,
});

export const WsFilesDriveBotDisconnectRpc = Rpc.make(WS_METHODS.filesDriveBotDisconnect, {
  payload: Schema.Struct({}),
  success: FilesDriveOk,
  error: FilesError,
});

/** Programs found on the machine this daemon runs on. Never fails: see `warnings`. */
export const WsUnoComputerMachineAppsRpc = Rpc.make(WS_METHODS.unoComputerMachineApps, {
  payload: Schema.Struct({}),
  success: UnoMachineApps,
  error: UnoCloudRpcError,
});

/** Can a web app be shown inside Uno Work? Never fails: `unknown` when unsure. */
export const WsUnoComputerEmbedCheckRpc = Rpc.make(WS_METHODS.unoComputerEmbedCheck, {
  payload: UnoEmbedCheckInput,
  success: UnoEmbedCheck,
  error: UnoCloudRpcError,
});

/** Start / stop / show on the internet / hide one of them. */
export const WsUnoComputerAppActionRpc = Rpc.make(WS_METHODS.unoComputerAppAction, {
  payload: UnoMachineAppActionInput,
  success: UnoMachineApps,
  error: UnoCloudRpcError,
});

/** Apps that use the machine's AI through the App SDK (Settings → Apps). */
export const WsAppAiListRpc = Rpc.make(WS_METHODS.appAiList, {
  payload: Schema.Struct({}),
  success: AppAiOverview,
  error: UnoCloudRpcError,
});

/** Home's "Uno AI spend": credits left and the running total over the last days. */
export const WsAppAiSpendRpc = Rpc.make(WS_METHODS.appAiSpend, {
  payload: Schema.Struct({}),
  success: UnoAiSpend,
  error: UnoCloudRpcError,
});

/**
 * Home's "AI plan limits": how much of this computer's Claude / ChatGPT plan
 * sign-ins is used. Never fails: problems come back in the accounts.
 */
export const WsUnoComputerPlanLimitsRpc = Rpc.make(WS_METHODS.unoComputerPlanLimits, {
  payload: PlanLimitsInput,
  success: PlanLimits,
  error: UnoCloudRpcError,
});

export const WsUnoComputerPlanResumeCancelRpc = Rpc.make(WS_METHODS.unoComputerPlanResumeCancel, {
  payload: PlanResumeCancelInput,
  success: PlanResumeCancelResult,
  error: UnoCloudRpcError,
});

export const WsUnoComputerProviderAccountAddRpc = Rpc.make(
  WS_METHODS.unoComputerProviderAccountAdd,
  {
    payload: ProviderAccountAddInput,
    success: ProviderAccountAddResult,
    error: ProviderSetupRpcError,
  },
);

export const WsUnoComputerProviderAccountRemoveRpc = Rpc.make(
  WS_METHODS.unoComputerProviderAccountRemove,
  {
    payload: ProviderAccountRemoveInput,
    success: ProviderAccountRemoveResult,
    error: ProviderSetupRpcError,
  },
);

/** The person's sites on Uno Hosting, read by this computer (works on its direct address). */
export const WsWorkSitesRpc = Rpc.make(WS_METHODS.workSites, {
  payload: Schema.Struct({}),
  success: UnoWorkSites,
  error: UnoCloudRpcError,
});

/** Take a site off the internet — the person's click on the Sites screen. */
export const WsWorkSiteUnpublishRpc = Rpc.make(WS_METHODS.workSiteUnpublish, {
  payload: UnoWorkSiteUnpublishInput,
  success: UnoWorkSiteUnpublishResult,
  error: UnoCloudRpcError,
});

/** Who can open a site (everyone / password / listed people) — the Sites screen. */
export const WsWorkSiteAccessRpc = Rpc.make(WS_METHODS.workSiteAccess, {
  payload: UnoWorkSiteAccessInput,
  success: UnoWorkSiteAccess,
  error: UnoCloudRpcError,
});

/** Open a site only to listed people, change the list, or open it to all — the person's click. */
export const WsWorkSiteSetAccessRpc = Rpc.make(WS_METHODS.workSiteSetAccess, {
  payload: UnoWorkSiteSetAccessInput,
  success: UnoWorkSiteAccess,
  error: UnoCloudRpcError,
});

/** Uno AI hours right now: hours left, AI power, slowed down or not. */
export const WsAppAiStatusRpc = Rpc.make(WS_METHODS.appAiStatus, {
  payload: Schema.Struct({}),
  success: UnoAiStatus,
  error: UnoCloudRpcError,
});

/** Models of one provider an app could use (Settings → Apps). */
export const WsAppAiModelsRpc = Rpc.make(WS_METHODS.appAiModels, {
  payload: AppAiModelsInput,
  success: AppAiModels,
  error: UnoCloudRpcError,
});

/** Limit / revoke / task autonomy of one app. */
export const WsAppAiUpdateRpc = Rpc.make(WS_METHODS.appAiUpdate, {
  payload: AppAiUpdateInput,
  success: AppAiOverview,
  error: UnoCloudRpcError,
});

/** Mark read / snooze / dismiss Inbox items; answers with the new list. */
export const WsInboxUpdateRpc = Rpc.make(WS_METHODS.inboxUpdate, {
  payload: InboxUpdateInput,
  success: InboxSnapshot,
  error: InboxError,
});

/** The Inbox now, then again on every change. */
export const WsSubscribeInboxRpc = Rpc.make(WS_METHODS.subscribeInbox, {
  payload: Schema.Struct({}),
  success: InboxSnapshot,
  error: InboxError,
  stream: true,
});

export const WsUnoComputerLocalMetricsRpc = Rpc.make(WS_METHODS.unoComputerLocalMetrics, {
  payload: Schema.Struct({}),
  success: UnoComputerLocalMetrics,
  error: UnoCloudRpcError,
});

/** Sizes this computer can take on its plan. Never fails: see `availability`. */
export const WsUnoComputerResizeOptionsRpc = Rpc.make(WS_METHODS.unoComputerResizeOptions, {
  payload: UnoComputerTargetInput,
  success: UnoComputerResizeOptions,
  error: UnoCloudRpcError,
});

/** Add memory / cores / disk. A plan limit is an answer (`plan_limit`), not an error. */
export const WsUnoComputerResizeRpc = Rpc.make(WS_METHODS.unoComputerResize, {
  payload: UnoComputerResizeInput,
  success: UnoComputerResizeResult,
  error: UnoCloudRpcError,
});

/** Boost ×2 for an hour. A refusal is an answer (`refused`), not an error. */
export const WsUnoComputerBoostRpc = Rpc.make(WS_METHODS.unoComputerBoost, {
  payload: UnoComputerBoostInput,
  success: UnoComputerBoostResult,
  error: UnoCloudRpcError,
});

/** End a boost early: the computer restarts back to its normal size. */
export const WsUnoComputerEndBoostRpc = Rpc.make(WS_METHODS.unoComputerEndBoost, {
  payload: UnoComputerTargetInput,
  success: UnoComputerBoostResult,
  error: UnoCloudRpcError,
});

/** What is using the processor and memory, grouped for a person. Never fails. */
export const WsUnoComputerResourcesRpc = Rpc.make(WS_METHODS.unoComputerResources, {
  payload: Schema.Struct({}),
  success: UnoComputerResources,
  error: UnoCloudRpcError,
});

/** What takes the disk: folders of home (measured in the background), docker, caches. */
export const WsUnoComputerDiskUsageRpc = Rpc.make(WS_METHODS.unoComputerDiskUsage, {
  payload: UnoDiskUsageInput,
  success: UnoDiskUsage,
  error: UnoCloudRpcError,
});

/** Empty one of the fixed, safe clean-up targets the disk answer offered. */
export const WsUnoComputerDiskCleanRpc = Rpc.make(WS_METHODS.unoComputerDiskClean, {
  payload: UnoDiskCleanInput,
  success: UnoDiskCleanResult,
  error: UnoCloudRpcError,
});

/** Chat copies: the last cleanup report (Settings → Computer). */
export const WsUnoComputerWorktreeCleanupStatusRpc = Rpc.make(
  WS_METHODS.unoComputerWorktreeCleanupStatus,
  {
    payload: Schema.Struct({}),
    success: StorageCleanupStatus,
    error: UnoCloudRpcError,
  },
);

/** "Clean up now": a pass with the current settings; answers with its report. */
export const WsUnoComputerWorktreeCleanupRunRpc = Rpc.make(
  WS_METHODS.unoComputerWorktreeCleanupRun,
  {
    payload: Schema.Struct({}),
    success: StorageCleanupStatus,
    error: UnoCloudRpcError,
  },
);

/** Quit a process of this user, or stop / start / restart a group the daemon found. */
export const WsUnoComputerResourceActionRpc = Rpc.make(WS_METHODS.unoComputerResourceAction, {
  payload: UnoResourceActionInput,
  success: UnoResourceActionResult,
  error: UnoCloudRpcError,
});

/**
 * "Connect my computer" apart from the main group: what `toLayer` costs the
 * compiler grows with the square of the methods, and ten more in one group
 * pass TypeScript's instantiation limit (TS2589 on a clean, non-incremental tsc).
 */
export const WsMyComputerRpcGroup = RpcGroup.make(
  WsMyComputerStatusRpc,
  WsMyComputerPairRpc,
  WsMyComputerPairStatusRpc,
  WsMyComputerDisconnectRpc,
  WsMyComputerActivityRpc,
  WsMyComputerImportStatusRpc,
  WsMyComputerImportScanRpc,
  WsMyComputerImportStartRpc,
  WsMyComputerImportDeclineRpc,
  WsMyComputerChatHistoryRpc,
  WsMyComputerTrustRpc,
  WsMyComputerSetTrustRpc,
  WsMyComputerRevokeGrantRpc,
  WsMyComputerStopAllRpc,
  WsMyComputerResumeRpc,
);

/** Chat requests from the cloud (chatRequests.ts), apart from the main group for the same reason. */
export const WsChatRequestsRpcGroup = RpcGroup.make(
  WsChatRequestsStateRpc,
  WsChatRequestsDecideRpc,
  WsChatRequestsSetAllowedRpc,
  WsChatRequestsRevokeTrustRpc,
);

/** T51: the team's methods (team.ts), apart from the main group for the same reason. */
export const WsTeamRpcGroup = RpcGroup.make(
  WsTeamStateRpc,
  WsTeamRefreshRpc,
  WsTeamLetAgentAnswerRpc,
);

/** Computers lifecycle (computers.ts), apart from the main group for the same reason. */
export const WsComputersRpcGroup = RpcGroup.make(
  WsComputersStateRpc,
  WsComputersSetPurposeRpc,
  WsComputersWorkStatusRpc,
  WsComputersWorkScanRpc,
  WsComputersBringWorkRpc,
  WsComputersOpenFolderRpc,
  WsComputersContinueInCloudRpc,
);

/** Pull requests in Dev mode, apart from the main group for the same reason. */
export const WsPullRequestsRpcGroup = RpcGroup.make(
  WsPullRequestsListRpc,
  WsPullRequestsDetailRpc,
  WsPullRequestsDiffRpc,
  WsPullRequestsRunActionRpc,
  WsPullRequestsSetFileViewedRpc,
  WsPullRequestsCommentRpc,
  WsPullRequestsSetWatchRpc,
  WsPullRequestsLinkRpc,
  WsPullRequestsUnlinkRpc,
);

/** A project's keys, by name (projectSync.ts), apart from the main group for the same reason. */
export const WsProjectKeysRpcGroup = RpcGroup.make(
  WsProjectSecretsListRpc,
  WsProjectSecretsSetRpc,
  WsProjectSecretsRemoveRpc,
  WsProjectSecretsLookRpc,
  WsProjectSecretsChooseRpc,
  WsProjectSecretsForgetRpc,
  WsProjectSecretsEnvCopyRpc,
);

/** Live voice dictation streaming, apart from the main group to keep WsMainRpcGroup below TS recursion limits. */
export const WsTranscriptionStreamRpcGroup = RpcGroup.make(
  WsUnoTranscribeStreamSessionRpc,
  WsUnoTranscribeStreamAudioRpc,
  WsUnoTranscribeStreamStopRpc,
);

/** Screen description and multimodal perception (Uno Work 2.0), apart from WsMainRpcGroup to stay below TS recursion limits. */
export const WsUnoVisionRpcGroup = RpcGroup.make(
  WsUnoDescribeScreenRpc,
  WsUnoPerceiveMultimodalRpc,
);

export const WsMainRpcGroup = RpcGroup.make(
  WsServerGetConfigRpc,
  WsServerProbeRpc,
  WsServerReportClientActivityRpc,
  WsServerRefreshProvidersRpc,
  WsServerUpsertKeybindingRpc,
  WsServerRemoveKeybindingRpc,
  WsServerGetSettingsRpc,
  WsServerUpdateSettingsRpc,
  WsServerDiscoverSourceControlRpc,
  WsServerGetTraceDiagnosticsRpc,
  WsVaultListRpc,
  WsVaultUpsertRpc,
  WsVaultDeleteRpc,
  WsVaultImportRpc,
  WsVaultFillRpc,
  WsVaultSyncRpc,
  WsProjectSyncStatusRpc,
  WsProjectSyncSetEnabledRpc,
  WsProjectSyncSyncNowRpc,
  WsProjectSyncResolveRpc,
  WsProjectSyncGetHereRpc,
  WsProjectSyncArriveRpc,
  WsProjectSyncOpenedRpc,
  WsProjectSyncHistoryRpc,
  WsProjectSyncRestoreRpc,
  WsProjectSyncFilesRpc,
  WsProjectSyncSetLocalOnlyRpc,
  WsProjectSyncIntroSeenRpc,
  WsProjectSyncAnswerOldRpc,
  WsProjectSyncStartRepositoryRpc,
  WsProjectSyncConnectHostRpc,
  WsWorkspaceGetStateRpc,
  WsWorkspaceRenameRpc,
  WsWorkspaceSyncMachinesRpc,
  WsWorkspaceUpdateMachineRpc,
  WsWorkspaceRemoveMachineRpc,
  WsWorkspaceGetInstructionsRpc,
  WsWorkspaceSetInstructionsRpc,
  WsWorkspaceApplyInstructionsRpc,
  WsUnoCloudGetStateRpc,
  WsUnoCloudBoxPowerRpc,
  WsUnoCloudConnectBoxRpc,
  WsUnoCloudCreateBoxRpc,
  WsUnoCloudCreateBoxStatusRpc,
  WsUnoComputerGetStateRpc,
  WsUnoComputerMetricsRpc,
  WsUnoComputerActivityRpc,
  WsUnoComputerAppsRpc,
  WsUnoComputerInstallAppRpc,
  WsUnoComputerInstallStatusRpc,
  WsUnoComputerRemoveAppRpc,
  WsUnoComputerSetAppAiLimitRpc,
  WsUnoComputerOpenAppRpc,
  WsUnoComputerAppAccessRpc,
  WsUnoComputerShareAppRpc,
  WsUnoComputerUnshareAppRpc,
  WsUnoComputerPowerRpc,
  WsUnoComputerSetEconomyRpc,
  WsUnoEconomyPresenceRpc,
  WsFilesListRpc,
  WsFilesStatRpc,
  WsFilesCreateFolderRpc,
  WsFilesRenameRpc,
  WsFilesMoveRpc,
  WsFilesDeleteRpc,
  WsFilesSearchRpc,
  WsFilesResolveMentionsRpc,
  WsFilesRecentListRpc,
  WsFilesRecentRecordRpc,
  WsFilesShareCreateRpc,
  WsFilesShareListRpc,
  WsFilesShareRevokeRpc,
  WsFilesPublishSiteRpc,
  WsFilesCloudStateRpc,
  WsFilesCloudListRpc,
  WsFilesCloudCreateBucketRpc,
  WsFilesCloudDeleteRpc,
  WsFilesCloudDownloadUrlRpc,
  WsFilesCloudCopyToCloudRpc,
  WsFilesCloudUploadStepRpc,
  WsFilesEnsureSpaceRpc,
  WsFilesCloudCopyToComputerRpc,
  WsFilesCloudOfficeOpenRpc,
  WsFilesCloudOfficeSaveRpc,
  WsFilesCloudOfficeVersionsRpc,
  WsFilesDriveStateRpc,
  WsFilesDriveSearchRpc,
  WsFilesDriveRecentRpc,
  WsFilesDriveShareCreateRpc,
  WsFilesDriveShareListRpc,
  WsFilesDriveShareRevokeRpc,
  WsFilesDriveTelegramLinkRpc,
  WsFilesDriveTelegramUnlinkRpc,
  WsFilesDriveBotConnectRpc,
  WsFilesDriveBotDisconnectRpc,
  WsUnoComputerMachineAppsRpc,
  WsUnoComputerAppActionRpc,
  WsUnoComputerEmbedCheckRpc,
  WsAppAiListRpc,
  WsAppAiUpdateRpc,
  WsAppAiSpendRpc,
  WsAppAiStatusRpc,
  WsUnoComputerPlanLimitsRpc,
  WsUnoComputerPlanResumeCancelRpc,
  WsUnoComputerProviderAccountAddRpc,
  WsUnoComputerProviderAccountRemoveRpc,
  WsWorkSitesRpc,
  WsWorkSiteUnpublishRpc,
  WsWorkSiteAccessRpc,
  WsWorkSiteSetAccessRpc,
  WsAppAiModelsRpc,
  WsInboxUpdateRpc,
  WsSubscribeInboxRpc,
  WsUnoComputerLocalMetricsRpc,
  WsUnoComputerResizeOptionsRpc,
  WsUnoComputerResizeRpc,
  WsUnoComputerBoostRpc,
  WsUnoComputerEndBoostRpc,
  WsUnoComputerResourcesRpc,
  WsUnoComputerDiskUsageRpc,
  WsUnoComputerDiskCleanRpc,
  WsUnoComputerWorktreeCleanupStatusRpc,
  WsUnoComputerWorktreeCleanupRunRpc,
  WsUnoComputerResourceActionRpc,
  WsProviderInstallStartRpc,
  WsProviderInstallStatusRpc,
  WsProviderAuthStartRpc,
  WsProviderAuthStatusRpc,
  WsProviderAuthSubmitCodeRpc,
  WsProviderAuthSignOutRpc,
  WsProviderAuthCancelRpc,
  WsCustomHarnessListRpc,
  WsCustomHarnessTestRpc,
  WsCustomHarnessSetSecretRpc,
  WsCustomHarnessInstallStartRpc,
  WsCustomHarnessInstallStatusRpc,
  WsServerListPluginsRpc,
  WsServerSetPluginEnabledRpc,
  WsServerApprovePluginRpc,
  WsPluginsSendToThreadRpc,
  WsPluginsResolvePanelThreadRpc,
  WsPluginsIssuePanelUrlRpc,
  WsSubscribePluginsRpc,
  WsUnoCreateLlmTopUpActionRpc,
  WsUnoPersonalAiListRpc,
  WsUnoPersonalAiStartRpc,
  WsUnoPersonalAiStopRpc,
  WsUnoVideoCreateUploadRpc,
  WsUnoVideoCompleteUploadRpc,
  WsUnoVideoCreateJobRpc,
  WsUnoVideoGetJobRpc,
  WsUnoVideoCancelJobRpc,
  WsUnoVideoGetDigestRpc,
  WsUnoVideoPackDigestRpc,
  WsUnoTranscribeAudioRpc,
  WsUnoDescribeVideoRpc,
  WsSourceControlLookupRepositoryRpc,
  WsSourceControlCloneRepositoryRpc,
  WsSourceControlPublishRepositoryRpc,
  WsProjectsSearchEntriesRpc,
  WsProjectsWriteFileRpc,
  WsSkillsStatusRpc,
  WsSkillsInstallRpc,
  WsSkillsRemoveRpc,
  WsSkillsScanRpc,
  WsSkillsUploadChunkRpc,
  WsSkillsStageRpc,
  WsSkillsAddRpc,
  WsSkillsSetEnabledRpc,
  WsSkillsSetPluginEnabledRpc,
  WsShellOpenInEditorRpc,
  WsFilesystemBrowseRpc,
  WsFilesystemReadFileRpc,
  WsSubscribeFileChangesRpc,
  WsSubscribeVcsStatusRpc,
  WsVcsPullRpc,
  WsVcsRefreshStatusRpc,
  WsGitRunStackedActionRpc,
  WsGitResolvePullRequestRpc,
  WsGitPreparePullRequestThreadRpc,
  WsThreadContinueInspectRpc,
  WsThreadContinueSnapshotRpc,
  WsThreadContinueReadChunkRpc,
  WsThreadContinueWriteChunkRpc,
  WsThreadContinueLandRpc,
  WsThreadContinueDiscardRpc,
  WsThreadContinuePrepareRpc,
  WsThreadContinueReceiveRpc,
  WsThreadContinueCleanupRpc,
  WsThreadContinueCompleteRpc,
  WsVcsListRefsRpc,
  WsVcsCreateWorktreeRpc,
  WsVcsRemoveWorktreeRpc,
  WsVcsCreateRefRpc,
  WsVcsSwitchRefRpc,
  WsVcsInitRpc,
  WsTerminalOpenRpc,
  WsTerminalWriteRpc,
  WsTerminalResizeRpc,
  WsTerminalClearRpc,
  WsTerminalRestartRpc,
  WsTerminalCloseRpc,
  WsSubscribeTerminalEventsRpc,
  WsSubscribeServerConfigRpc,
  WsSubscribeServerLifecycleRpc,
  WsSubscribeAuthAccessRpc,
  WsSubscribeAuthLinkRequestsRpc,
  WsSubscribeBrowserBridgeRpc,
  WsSubscribeBrowserLiveRpc,
  WsSubscribeBrowserLiveFramesRpc,
  WsBrowserLiveInputRpc,
  WsBrowserLiveSetControlRpc,
  WsBrowserLiveNavigateRpc,
  WsBrowserLiveOpenRpc,
  WsBrowserLiveCloseRpc,
  WsBrowserLiveResizeRpc,
  WsBrowserLiveCopySelectionRpc,
  WsBrowserLiveSetProxyRpc,
  WsBrowserLiveSetupRpc,
  WsBrowserLiveEvaluateRpc,
  WsBrowserLiveCaptureRpc,
  WsOrchestrationDispatchCommandRpc,
  WsOrchestrationGetTurnDiffRpc,
  WsOrchestrationRegenerateThreadTitleRpc,
  WsOrchestrationGetThreadTranscriptRpc,
  WsOrchestrationSearchThreadsRpc,
  WsOrchestrationFindInThreadRpc,
  WsOrchestrationSetThreadGoalRpc,
  WsOrchestrationStopThreadGoalRpc,
  WsOrchestrationGetFullThreadDiffRpc,
  WsOrchestrationReplayEventsRpc,
  WsOrchestrationSubscribeShellRpc,
  WsOrchestrationSubscribeThreadRpc,
  WsOrchestrationSubscribePromptSuggestionRpc,
);

export const WsRpcGroup = WsMainRpcGroup.merge(
  WsMyComputerRpcGroup,
  WsChatRequestsRpcGroup,
  WsTeamRpcGroup,
  WsComputersRpcGroup,
  WsPullRequestsRpcGroup,
  WsProjectKeysRpcGroup,
  WsTranscriptionStreamRpcGroup,
);

/** Uno Work 2.0 WebSocket RPC group (release group plus Uno 2.0 vision/multimodal RPCs). */
export const WsUno2RpcGroup = WsRpcGroup.merge(WsUnoVisionRpcGroup);
