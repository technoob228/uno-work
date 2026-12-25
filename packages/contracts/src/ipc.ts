import type {
  PullRequestActionInput,
  PullRequestActionResult,
  PullRequestCommentInput,
  PullRequestDetailView,
  PullRequestDiffInput,
  PullRequestDiffResult,
  PullRequestLinkInput,
  PullRequestListInput,
  PullRequestListResult,
  PullRequestRef,
  PullRequestSetFileViewedInput,
  PullRequestUnlinkInput,
  PullRequestWatchInput,
} from "./pullRequest.ts";
import type {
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
  ProjectSyncFiles,
  ProjectSyncArrival,
  ProjectSyncArriveInput,
  ProjectSyncGetHereInput,
  ProjectSyncGetHereResult,
  ProjectSyncHistory,
  ProjectSyncHistoryInput,
  ProjectSyncProjectInput,
  ProjectSyncResolveInput,
  ProjectSyncRestoreInput,
  ProjectSyncSetEnabledInput,
  ProjectSyncSetLocalOnlyInput,
  ProjectSyncSnapshot,
  ProjectSyncStartRepositoryInput,
} from "./projectSync.ts";
import type {
  MyComputerActivity,
  MyComputerActivityInput,
  MyComputerChatHistory,
  MyComputerChatHistoryInput,
  MyComputerDisconnectInput,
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
import type {
  ChatRequestDecideInput,
  ChatRequestDecideResult,
  ChatRequestsRevokeTrustInput,
  ChatRequestsSetAllowedInput,
  ChatRequestsState,
} from "./chatRequests.ts";
import type { TeamLetAgentAnswerInput, TeamLetAgentAnswerResult, TeamState } from "./team.ts";
import type {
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
import type {
  SkillsAddInput,
  SkillsAddResult,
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
import type {
  VcsSwitchRefInput,
  VcsSwitchRefResult,
  VcsCreateRefInput,
  GitPreparePullRequestThreadInput,
  GitPreparePullRequestThreadResult,
  GitPullRequestRefInput,
  VcsCreateWorktreeInput,
  VcsCreateWorktreeResult,
  VcsInitInput,
  VcsListRefsInput,
  VcsListRefsResult,
  VcsPullInput,
  VcsPullResult,
  VcsRemoveWorktreeInput,
  GitResolvePullRequestResult,
  VcsStatusInput,
  VcsStatusResult,
  VcsCreateRefResult,
} from "./git.ts";
import type {
  FilesystemBrowseInput,
  FilesystemBrowseResult,
  FilesystemReadFileInput,
  FilesystemReadFileResult,
  FilesystemWatchFileEvent,
  FilesystemWatchFileInput,
} from "./filesystem.ts";
import type {
  ProjectSearchEntriesInput,
  ProjectSearchEntriesResult,
  ProjectWriteFileInput,
  ProjectWriteFileResult,
} from "./project.ts";
import type { ProviderInstanceId } from "./providerInstance.ts";
import type {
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
} from "./providerSetup.ts";
import type {
  CustomHarnessInstallStartInput,
  CustomHarnessInstallStatus,
  CustomHarnessInstallStatusInput,
  CustomHarnessListResult,
  CustomHarnessSetSecretInput,
  CustomHarnessTestInput,
  CustomHarnessTestResult,
} from "./customHarness.ts";
import type {
  BrowserBridgeStreamEvent,
  ServerConfig,
  ServerProviderUpdatedPayload,
  ServerUpsertKeybindingResult,
} from "./server.ts";
import type {
  BrowserLiveCloseInput,
  BrowserLiveCaptureInput,
  BrowserLiveCaptureResult,
  BrowserLiveCopyInput,
  BrowserLiveCopyResult,
  BrowserLiveEvaluateInput,
  BrowserLiveEvaluateResult,
  BrowserLiveResizeInput,
  BrowserLiveSetProxyInput,
  BrowserLiveFrame,
  BrowserLiveFramesInput,
  BrowserLiveInputPayload,
  BrowserLiveNavigateInput,
  BrowserLiveOpenInput,
  BrowserLiveOpenResult,
  BrowserLiveSetControlInput,
  BrowserLiveState,
} from "./browserLive.ts";
import type {
  TerminalClearInput,
  TerminalCloseInput,
  TerminalEvent,
  TerminalOpenInput,
  TerminalResizeInput,
  TerminalRestartInput,
  TerminalSessionSnapshot,
  TerminalWriteInput,
} from "./terminal.ts";
import type { ServerRemoveKeybindingInput, ServerUpsertKeybindingInput } from "./server.ts";
import type {
  OrchestrationSetThreadGoalInput,
  OrchestrationStopThreadGoalInput,
  OrchestrationStopThreadGoalResult,
  ThreadGoalState,
} from "./threadGoal.ts";
import type {
  OrchestrationFindInThreadInput,
  OrchestrationFindInThreadResult,
  OrchestrationSearchThreadsInput,
  OrchestrationSearchThreadsResult,
} from "./threadSearch.ts";
import type {
  ClientOrchestrationCommand,
  OrchestrationGetFullThreadDiffInput,
  OrchestrationGetFullThreadDiffResult,
  OrchestrationGetThreadTranscriptInput,
  OrchestrationGetThreadTranscriptResult,
  OrchestrationGetTurnDiffInput,
  OrchestrationGetTurnDiffResult,
  OrchestrationRegenerateThreadTitleInput,
  OrchestrationRegenerateThreadTitleResult,
  OrchestrationShellStreamItem,
  OrchestrationPromptSuggestion,
  OrchestrationSubscribePromptSuggestionInput,
  OrchestrationSubscribeThreadInput,
  OrchestrationThreadStreamItem,
} from "./orchestration.ts";
import type { EnvironmentId } from "./baseSchemas.ts";
import type {
  AuthBearerBootstrapResult,
  AuthSessionState,
  AuthWebSocketTokenResult,
} from "./auth.ts";
import type { AdvertisedEndpoint } from "./remoteAccess.ts";
import type {
  UnoBoxConnection,
  UnoBoxCreateJobStatus,
  UnoCloudState,
  WorkspaceInstructions,
  WorkspaceState,
} from "./workspace.ts";
import type {
  UnoCloudBoxPowerInput,
  UnoCloudConnectBoxInput,
  UnoCloudCreateBoxInput,
  UnoCloudCreateBoxResult,
  UnoCloudCreateBoxStatusInput,
  UnoCloudGetStateInput,
  WorkspaceApplyInstructionsInput,
  WorkspaceApplyInstructionsResult,
  WorkspaceGetInstructionsInput,
  WorkspaceRenameInput,
  WorkspaceRemoveMachineInput,
  WorkspaceSetInstructionsInput,
  WorkspaceSyncMachinesInput,
  WorkspaceUpdateMachineInput,
} from "./rpc.ts";
import { EditorId } from "./editor.ts";
import type { ExecutionEnvironmentDescriptor } from "./environment.ts";
import type {
  ClientSettings,
  ServerSettings,
  ServerSettingsPatch,
  StorageCleanupStatus,
} from "./settings.ts";
import type {
  CredentialFillPayload,
  CredentialFillResult,
  CredentialSyncPayload,
  CredentialSyncResult,
  CredentialImportItem,
  CredentialImportResult,
  CredentialInput,
  CredentialId,
  CredentialMetadata,
} from "./credentialsVault.ts";
import type {
  PersonalAiListResult,
  PersonalAiModel,
  PersonalAiModelInput,
  UnoCreateLlmTopUpActionResult,
} from "./rpc.ts";
import type {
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
import type {
  AppAiModels,
  AppAiModelsInput,
  AppAiOverview,
  AppAiUpdateInput,
  UnoAiSpend,
  UnoAiStatus,
} from "./appSdk.ts";
import type {
  PlanLimits,
  PlanLimitsInput,
  PlanResumeCancelInput,
  PlanResumeCancelResult,
} from "./planLimits.ts";
import type {
  UnoComputerResources,
  UnoDiskCleanInput,
  UnoDiskCleanResult,
  UnoDiskUsage,
  UnoDiskUsageInput,
  UnoResourceActionInput,
  UnoResourceActionResult,
} from "./unoComputerResources.ts";
import type {
  FilesCreateFolderInput,
  FilesDeleteInput,
  FilesDeleteResult,
  FilesEntry,
  FilesListInput,
  FilesListResult,
  FilesMoveInput,
  FilesMoveResult,
  FilesPublishSiteInput,
  FilesPublishSiteResult,
  FilesRecentListInput,
  FilesRecentListResult,
  FilesRecentRecordInput,
  FilesRecentRecordResult,
  FilesRenameInput,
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
  FilesCloudTransferResult,
} from "./files.ts";
import type {
  SourceControlCloneRepositoryInput,
  SourceControlCloneRepositoryResult,
  SourceControlDiscoveryResult,
  SourceControlPublishRepositoryInput,
  SourceControlPublishRepositoryResult,
  SourceControlRepositoryInfo,
  SourceControlRepositoryLookupInput,
} from "./sourceControl.ts";
import type {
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
  VideoContextPack,
  VideoContextPackInput,
  VideoDigest,
} from "./video.ts";
import type {
  UnoDescribeScreenInput,
  UnoDescribeScreenResult,
  UnoDescribeVideoInput,
  UnoDescribeVideoResult,
  UnoPerceiveMultimodalInput,
  UnoPerceiveMultimodalResult,
  UnoTranscribeAudioInput,
  UnoTranscribeAudioResult,
  UnoTranscribeStreamAudioInput,
  UnoTranscribeStreamEvent,
  UnoTranscribeStreamSessionInput,
  UnoTranscribeStreamStopInput,
} from "./transcription.ts";
import type {
  ThreadContinueCompleteInput,
  ThreadContinueCompleteResult,
  ThreadContinueDiscardInput,
  ThreadContinueDiscardResult,
  ThreadContinueInspectInput,
  ThreadContinueInspectResult,
  ThreadContinueLandInput,
  ThreadContinueLandResult,
  ThreadContinueReadChunkInput,
  ThreadContinueReadChunkResult,
  ThreadContinueSnapshotInput,
  ThreadContinueSnapshotResult,
  ThreadContinueWriteChunkInput,
  ThreadContinueWriteChunkResult,
} from "./threadContinue.ts";

export interface ContextMenuItem<T extends string = string> {
  id: T;
  label: string;
  destructive?: boolean;
  disabled?: boolean;
  children?: readonly ContextMenuItem<T>[];
}

export type DesktopUpdateStatus =
  | "disabled"
  | "idle"
  | "checking"
  | "up-to-date"
  | "available"
  | "downloading"
  | "downloaded"
  | "error";

export type DesktopRuntimeArch = "arm64" | "x64" | "other";
export type DesktopTheme = "light" | "dark" | "system";
export type DesktopUpdateChannel = "latest" | "nightly";
/** "Stage": the "Uno Work Stage" app next to the release one (16.10). */
export type DesktopAppStageLabel = "Alpha" | "Dev" | "Nightly" | "Stage";

export interface DesktopAppBranding {
  baseName: string;
  stageLabel: DesktopAppStageLabel;
  displayName: string;
}

export interface DesktopRuntimeInfo {
  hostArch: DesktopRuntimeArch;
  appArch: DesktopRuntimeArch;
  runningUnderArm64Translation: boolean;
}

export interface DesktopUpdateState {
  enabled: boolean;
  status: DesktopUpdateStatus;
  channel: DesktopUpdateChannel;
  currentVersion: string;
  hostArch: DesktopRuntimeArch;
  appArch: DesktopRuntimeArch;
  runningUnderArm64Translation: boolean;
  availableVersion: string | null;
  downloadedVersion: string | null;
  downloadPercent: number | null;
  checkedAt: string | null;
  message: string | null;
  errorContext: "check" | "download" | "install" | null;
  canRetry: boolean;
}

export interface DesktopUpdateActionResult {
  accepted: boolean;
  completed: boolean;
  state: DesktopUpdateState;
}

export interface DesktopUpdateCheckResult {
  checked: boolean;
  state: DesktopUpdateState;
}

export interface DesktopEnvironmentBootstrap {
  label: string;
  httpBaseUrl: string | null;
  wsBaseUrl: string | null;
  bootstrapToken?: string;
}

export interface DesktopSshEnvironmentTarget {
  alias: string;
  hostname: string;
  username: string | null;
  port: number | null;
}

export type DesktopSshHostSource = "ssh-config" | "known-hosts";

export interface DesktopDiscoveredSshHost extends DesktopSshEnvironmentTarget {
  source: DesktopSshHostSource;
}

export interface DesktopSshEnvironmentBootstrap {
  target: DesktopSshEnvironmentTarget;
  httpBaseUrl: string;
  wsBaseUrl: string;
  pairingToken: string | null;
  remotePort?: number;
  remoteServerKind?: "external" | "managed";
}

export interface DesktopSshPasswordPromptRequest {
  requestId: string;
  destination: string;
  username: string | null;
  prompt: string;
  expiresAt: string;
}

export type DesktopSshTunnelStateKind =
  /** Tunnel process is running and the forwarded endpoint answered. */
  | "up"
  /** Tunnel died; the desktop supervisor is respawning it with backoff. */
  | "reconnecting"
  /**
   * Supervisor stopped: reconnecting needs credentials the desktop cannot
   * supply non-interactively. A manual reconnect is required.
   */
  | "auth-required"
  /** Tunnel is down and no further automatic attempts are scheduled. */
  | "down";

export interface DesktopSshTunnelState {
  target: DesktopSshEnvironmentTarget;
  state: DesktopSshTunnelStateKind;
  /** Consecutive failed respawn attempts (0 when up). */
  attempt: number;
  localPort: number | null;
  httpBaseUrl: string | null;
  wsBaseUrl: string | null;
  error: string | null;
}

export interface PersistedSavedEnvironmentRecord {
  environmentId: EnvironmentId;
  label: string;
  wsBaseUrl: string;
  httpBaseUrl: string;
  createdAt: string;
  lastConnectedAt: string | null;
  desktopSsh?: DesktopSshEnvironmentTarget;
  /**
   * The Uno box behind this connection, when it was connected from the Uno
   * account (Connect / Create a box). Lets the app show the box's own name and
   * wake it, even when the daemon inside does not know which box it is.
   */
  unoBoxId?: number;
  /**
   * Uno Work connected this account computer by itself and the person has not
   * opened it yet: it stays in the background (never woken, never driving this
   * device). Absent once the person opens it or connects it themselves.
   */
  autoConnected?: boolean;
}

export type DesktopServerExposureMode = "local-only" | "network-accessible";

export interface DesktopServerExposureState {
  mode: DesktopServerExposureMode;
  endpointUrl: string | null;
  advertisedHost: string | null;
  tailscaleServeEnabled: boolean;
  tailscaleServePort: number;
}

export type BrowserCredentialScope = "account" | "project";

/**
 * Site credential metadata for the built-in browser. The password itself is
 * never returned by list calls — it is stored encrypted (Electron safeStorage)
 * and only decrypted on demand via `revealBrowserCredentialPassword`.
 */
export interface BrowserCredentialRecord {
  readonly id: string;
  /** Origin the credential applies to, e.g. "https://github.com". */
  readonly origin: string;
  readonly username: string;
  readonly scope: BrowserCredentialScope;
  /** Logical project key when scope is "project". */
  readonly projectKey?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface BrowserCredentialInput {
  readonly id?: string;
  readonly origin: string;
  readonly username: string;
  readonly password: string;
  readonly scope: BrowserCredentialScope;
  readonly projectKey?: string;
}

export interface BrowserClearDataInput {
  readonly partition: string;
  readonly origin?: string;
  readonly cookies?: boolean;
  readonly cache?: boolean;
}

export interface PickFolderOptions {
  initialPath?: string | null;
}

/** The person signed in to Uno in the desktop app ("Sign in with Uno"). */
export interface DesktopUnoAccountStatus {
  readonly signedIn: boolean;
  readonly email: string | null;
}

export interface DesktopUnoAccountRequest {
  readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** Console API path, e.g. `/api/v1/boxes`. The main process allowlists it. */
  readonly path: string;
  readonly body?: unknown;
  /** Extra headers the main process passes on (only `Idempotency-Key`). */
  readonly headers?: Readonly<Record<string, string>>;
}

export interface DesktopUnoAccountResponse {
  readonly status: number;
  readonly body: unknown;
  /** Seconds from the console's `Retry-After` header, when it sent one. */
  readonly retryAfterS?: number;
}

export interface DesktopUnoAccountStreamEvent {
  readonly streamId: string;
  readonly chunk?: string;
  readonly status?: number;
  readonly contentType?: string;
  readonly done?: boolean;
  readonly error?: string;
}

/**
 * Account calls from the desktop app. The token lives in the OS keychain and
 * stays in the main process; the renderer only sees responses.
 */
export interface DesktopUnoAccountBridge {
  status: () => Promise<DesktopUnoAccountStatus>;
  signIn: () => Promise<DesktopUnoAccountStatus>;
  signOut: () => Promise<DesktopUnoAccountStatus>;
  request: (input: DesktopUnoAccountRequest) => Promise<DesktopUnoAccountResponse>;
  /** Opens a streaming (SSE) request through the main-process account proxy. */
  streamStart?: (input: DesktopUnoAccountRequest) => Promise<{ readonly streamId: string }>;
  /** Receives chunks and completion events for streams opened via `streamStart`. */
  onStreamEvent?: (listener: (event: DesktopUnoAccountStreamEvent) => void) => () => void;
}

/** "Share with a link…" for a file on this computer (desktop, w0139). */
export interface DesktopUnoDriveShareFileInput {
  /** Absolute path of a file in the home folder. */
  path: string;
  /** Its computer's environment id: Share finds the link by it (0.0.228+). */
  computer?: string;
  expiresInHours?: number;
  /** The visitor enters it before the file opens; absent = no password. */
  password?: string;
  /** Only these people open it (Uno sign-in by email); not with a password. */
  emails?: ReadonlyArray<string>;
  /** Everyone with an email at these company domains. */
  domains?: ReadonlyArray<string>;
}

export type DesktopUnoDriveShareFileResult =
  | {
      ok: true;
      key: string;
      url: string;
      expiresAt: string | null;
      /** The link's id (Uno Drive → Shared links); absent from older apps. */
      id?: number;
      /**
       * Who opens it, as the console answered. "Only these people" is shown
       * only when this says `people` (absent: an older app or console).
       */
      access?: "link" | "password" | "people";
      emails?: ReadonlyArray<string>;
      domains?: ReadonlyArray<string>;
    }
  | { ok: false; error: string };

export interface DesktopUnoDriveBridge {
  /** Uploads a copy to Uno Drive → Shared/ with the app's Uno sign-in and links to it. */
  shareLocalFile: (input: DesktopUnoDriveShareFileInput) => Promise<DesktopUnoDriveShareFileResult>;
  /** This app passes `password` on (0.0.195+); older ones would drop it. */
  readonly sharePassword?: boolean;
  /** This app passes `emails` / `domains` on (share-people, 18.12); older ones would drop them. */
  readonly sharePeople?: boolean;
}

/** What the desktop app knows about Uno's helper on this computer (`~/.uno-connect`). */
export interface DesktopConnectHelperState {
  readonly installed: boolean;
  /** From the helper's config: this computer's id among the person's computers. */
  readonly computerId: string | null;
  readonly name: string | null;
}

export interface DesktopConnectHelperInstallInput {
  /** The pairing's install address (`/c/<code>`): its script names the console and the download. */
  readonly url: string;
  readonly code: string;
  readonly api?: string;
  readonly download?: string;
}

export type DesktopConnectHelperInstallResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly step: string; readonly message: string };

/** Computers lifecycle: the app makes this computer one of the person's computers itself. */
export interface DesktopConnectHelperBridge {
  state: () => Promise<DesktopConnectHelperState>;
  install: (input: DesktopConnectHelperInstallInput) => Promise<DesktopConnectHelperInstallResult>;
}

export type DesktopSummonShortcutGesture = "smart" | "listen" | "open";
export type DesktopTtsProviderId = "auto" | "elevenlabs" | "system";

export interface DesktopTtsAudioChunkEvent {
  readonly sessionId: string;
  readonly pcmBase64: string;
  readonly sampleRate: number;
  readonly isFinal: boolean;
}

/** Global Quick Bar (summon overlay) shortcut configuration persisted by the desktop shell. */
export interface DesktopSummonShortcutsConfig {
  readonly enabled: boolean;
  /** Opens or hides the Quick Bar (tap to open, hold to listen; e.g. "right-option"). Empty disables. */
  readonly toggleShortcut: string;
  /** Opens the Quick Bar listening immediately / push-to-talk (optional secondary shortcut). Empty disables. */
  readonly voiceShortcut: string;
  /** Opens the Quick Bar with the current screen attached (e.g. "ctrl+shift+space"). Empty disables. */
  readonly screenShortcut: string;
  /** Per-bot global shortcuts (`botId` → one or more shortcuts, e.g. `{ scout: ["alt+c", "alt+m"] }`). */
  readonly botShortcuts: Readonly<Record<string, string | readonly string[]>>;
  /** Optional per-shortcut gesture override (`normalizedShortcut` → "smart" | "listen" | "open"). Default is "smart". */
  readonly shortcutGestures?: Readonly<Record<string, DesktopSummonShortcutGesture>>;
  /** Preferred voice reply provider ("auto" uses ElevenLabs when key configured, else macOS system voice). */
  readonly ttsProvider?: DesktopTtsProviderId;
  /** Preferred ElevenLabs voice ID (same voice handles both Russian and English). */
  readonly ttsVoiceId?: string;
}

export type DesktopSummonShortcutTarget =
  | { readonly kind: "toggle" }
  | { readonly kind: "voice" }
  | { readonly kind: "screen" }
  | { readonly kind: "bot"; readonly botId: string; readonly index?: number };

export type DesktopSummonRegistrationIssue =
  | "invalid"
  | "duplicate"
  | "os-conflict"
  | "system-conflict"
  /** A lone modifier (Right ⌘ / Right ⌥ / Fn) needs macOS keyboard monitoring (Input Monitoring). */
  | "needs-permission"
  /** A lone typing key (letter, digit, punctuation) would stop typing in every app. */
  | "single-key";

export interface DesktopSummonRegistrationEntry {
  readonly target: DesktopSummonShortcutTarget;
  readonly shortcut: string;
  readonly accelerator: string | null;
  readonly registered: boolean;
  readonly issue?: DesktopSummonRegistrationIssue;
  /** Human label of the conflicting target when `issue === "duplicate"`. */
  readonly conflictWith?: string;
}

export interface DesktopSummonMetrics {
  readonly lastOpenMs: number | null;
  readonly avgOpenMs: number | null;
  readonly sampleCount: number;
}

export interface DesktopSummonPermissions {
  readonly screen: "granted" | "denied" | "restricted" | "not-determined" | "unknown";
  readonly microphone: "granted" | "denied" | "restricted" | "not-determined" | "unknown";
  readonly accessibility?: "granted" | "denied" | "unknown";
  /**
   * macOS keyboard monitoring (Input Monitoring): key-up for hold-to-talk and lone-modifier
   * hotkeys. "unavailable" when the native key helper could not start on this Mac.
   */
  readonly inputMonitoring?: "granted" | "denied" | "unknown" | "unavailable";
  /** Actual app name shown in macOS System Settings Privacy lists ("Electron" in unpackaged dev/test builds, "Uno Work" when packaged). */
  readonly appNameForPermissions?: string;
}

export interface DesktopAxNode {
  readonly role: string;
  readonly name: string;
  readonly value?: string;
  readonly path: string;
}

export interface DesktopFrontmostAppInfo {
  readonly appName: string;
  readonly windowTitle: string;
  readonly axTree?: readonly DesktopAxNode[];
  readonly capturedAt: string;
}

export type DesktopComputerAction =
  | {
      readonly type: "open_app";
      readonly app: string;
      readonly confirm?: boolean;
      readonly reason?: string;
    }
  | {
      readonly type: "open_url";
      readonly url: string;
      readonly confirm?: boolean;
      readonly reason?: string;
    }
  | {
      readonly type: "focus_window";
      readonly app: string;
      readonly target?: string;
      readonly confirm?: boolean;
      readonly reason?: string;
    }
  | {
      readonly type: "type_text";
      readonly text: string;
      readonly app?: string;
      readonly confirm?: boolean;
      readonly reason?: string;
    }
  | {
      readonly type: "press_key";
      readonly key: string;
      readonly modifiers?: readonly ("command" | "shift" | "option" | "control")[];
      readonly app?: string;
      readonly confirm?: boolean;
      readonly reason?: string;
    }
  | {
      readonly type: "click_element";
      readonly target: string;
      readonly role?: string;
      readonly app?: string;
      readonly confirm?: boolean;
      readonly reason?: string;
    }
  | {
      readonly type: "highlight_element";
      /** AX element name/label to highlight in `app` without clicking (optional if `rect` is given). */
      readonly target?: string;
      /** Explicit screen coordinates `{ x, y, width, height }` to highlight with a glass ring. */
      readonly rect?: {
        readonly x: number;
        readonly y: number;
        readonly width: number;
        readonly height: number;
      };
      /** Callout text displayed in the translucent glass badge next to the ring. */
      readonly label?: string;
      readonly app?: string;
      /** Auto-dismiss timeout in milliseconds (default ~8000). */
      readonly durationMs?: number;
      readonly confirm?: boolean;
      readonly reason?: string;
    }
  | {
      readonly type: "clear_annotations";
      readonly confirm?: boolean;
      readonly reason?: string;
    }
  | {
      readonly type: "run_shell";
      readonly command: string;
      readonly cwd?: string;
      readonly confirm?: boolean;
      readonly reason?: string;
    };

/** How a computer action was approved; never part of the action the model sends. */
export interface DesktopComputerActionOptions {
  readonly userConfirmed?: boolean;
}

export interface DesktopComputerPlan {
  readonly planId: string;
  readonly app?: string;
  readonly goal?: string;
  /** True when executing these steps completes the user's goal without another observe-plan round. */
  readonly done?: boolean;
  readonly steps: readonly DesktopComputerAction[];
}

export interface DesktopJarvisTelemetryEntry {
  readonly commandId: string;
  readonly inputKind: "text" | "voice" | "screen" | "voice+screen";
  readonly directiveKind?:
    | "answer"
    | "delegate"
    | "action"
    | "plan"
    | "open_work"
    | "visual"
    | "error";
  readonly model?: string;
  readonly keydownMs?: number | null;
  readonly keyupMs?: number | null;
  readonly sttMs?: number | null;
  readonly transcriptFinalMs?: number | null;
  readonly firstTokenMs?: number | null;
  readonly firstTextPaintedMs?: number | null;
  readonly firstAudioMs?: number | null;
  readonly planReceivedMs?: number | null;
  readonly stepDoneMs?: readonly number[];
  readonly loopRounds?: number;
  readonly totalMs?: number | null;
  readonly createdAt: string;
  /** App command / dictation timings (`appCommands/voiceMetrics.ts`), no words. */
  readonly voice?: Readonly<Record<string, unknown>>;
}

export type DesktopComputerActionResult =
  | {
      readonly ok: true;
      readonly summary: string;
      readonly app?: string;
      readonly target?: string;
      /** Compact trimmed output (e.g. stdout/stderr from `run_shell`). */
      readonly output?: string;
      readonly durationMs: number;
    }
  | {
      readonly ok: false;
      readonly reason: "permission-denied" | "cancelled" | "not-found" | "unsupported" | "failed";
      readonly permission?: "accessibility" | "screen";
      readonly message: string;
    };

export interface DesktopSummonState {
  readonly shortcuts: DesktopSummonShortcutsConfig;
  readonly registrations: readonly DesktopSummonRegistrationEntry[];
  readonly metrics: DesktopSummonMetrics;
  readonly permissions: DesktopSummonPermissions;
  /**
   * Native macOS key monitor: "listen-tap" (key-up + lone modifiers work), "no-permission"
   * (helper runs, keyboard monitoring not allowed yet), "fallback" (helper unavailable:
   * combos only, tap to start / tap again to send). Old builds reported the other values.
   */
  readonly nativeHotkeyStatus?:
    | "listen-tap"
    | "no-permission"
    | "fallback"
    | "active-tap"
    | "global-monitor";
  /** Active voice reply provider diagnostics (never contains secrets). */
  readonly ttsStatus?: {
    readonly preferredProvider: DesktopTtsProviderId;
    readonly activeProvider: "elevenlabs" | "system";
    readonly elevenLabsConfigured: boolean;
    readonly voiceId: string;
  };
  /** True only when a stage/debug build is explicitly pointed at a local dev bots server. */
  readonly localBotsMode?: boolean;
}

export type DesktopSummonOpenMode = "type" | "voice" | "screen";

export type DesktopSummonEvent =
  | {
      readonly type: "open";
      readonly mode: DesktopSummonOpenMode;
      readonly botId?: string | null;
      readonly triggeredAtMs: number;
      /** Electron accelerator modifiers that triggered the open (for push-to-talk release detection). */
      readonly triggerKey?: string;
      /** True when a shortcut opened in smart tap/hold mode: quick tap types, holding starts voice push-to-talk. */
      readonly holdToTalkArmed?: boolean;
      /** The second key: this take also sees the screen and the camera. */
      readonly withScreen?: boolean;
    }
  | { readonly type: "hide" }
  | { readonly type: "ptt-key-up"; readonly key: string }
  | {
      readonly type: "ptt-start";
      readonly triggeredAtMs: number;
      readonly botId?: string | null;
      /**
       * The bar stays hidden for now (a lone modifier like Right ⌘ may still turn into ⌘C):
       * start the microphone only; an `open` follows once the press is clean, else `ptt-cancel`.
       */
      readonly deferReveal?: boolean;
    }
  /** The second key while listening: the screen and the camera join the take. */
  | { readonly type: "add-screen" }
  | { readonly type: "ptt-hands-free" }
  | { readonly type: "ptt-release" }
  /** Drop the take silently (the hotkey turned out to be part of another shortcut). */
  | { readonly type: "ptt-cancel" }
  | { readonly type: "stt-partial"; readonly text: string }
  | { readonly type: "tts-audio"; readonly chunk: DesktopTtsAudioChunkEvent }
  | { readonly type: "tts-stop" };

/**
 * A bot hotkey pressed while the main Uno Work window is focused: the desktop shell drives
 * dictation in that bot's chat instead of opening the Quick Bar. `botId: null` = the chat
 * that is open now (or the last bot).
 */
export interface DesktopWorkDictationCommand {
  readonly action:
    | "start"
    | "send"
    | "cancel"
    | "retarget"
    | "focus"
    | "hands-free"
    /** The second key: the chat's take also sees the screen and the camera. */
    | "add-screen";
  readonly botId: string | null;
  readonly ts: number;
}

export type DesktopSummonPermissionKind =
  | "screen"
  | "microphone"
  | "accessibility"
  | "input-monitoring";

export type DesktopSummonCaptureMode = "window" | "screen";

export type DesktopSummonCaptureResult =
  | {
      readonly ok: true;
      readonly mode: DesktopSummonCaptureMode;
      readonly sourceTitle: string;
      readonly width: number;
      readonly height: number;
      readonly mimeType: "image/jpeg";
      readonly imageBase64: string;
      readonly capturedAt: string;
    }
  | {
      readonly ok: false;
      readonly reason: "permission-denied" | "no-source" | "failed";
      readonly message: string;
    };

export interface DesktopSummonVisualPayload {
  readonly id: string;
  readonly botId: string;
  readonly kind: "image" | "html" | "diagram";
  readonly title: string;
  readonly prompt?: string;
  readonly imageUrl?: string;
  readonly html?: string;
  readonly openWork?: boolean;
  readonly focus?: "chat" | "panel";
  readonly createdAt: string;
}

/** An exact spoken command the Quick Bar recognised; the main window runs it (spec §4.8). */
export interface DesktopAppCommandRequest {
  /** An `AppCommandId` from `@t3tools/shared/appCommands`. */
  readonly id: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly phrase: string;
  readonly botId: string | null;
  /** Bring Uno Work to the front once the command ran (places, documents). */
  readonly reveal: boolean;
  /** The quick bar's brain called it: the phrase is already the brain's, don't pass it on again. */
  readonly fromBrain?: boolean;
}

export type DesktopAppCommandResult =
  | { readonly ok: true; readonly summary: string }
  | {
      readonly ok: false;
      /** `no-handler`: nothing on screen runs it now, the phrase goes to the brain. */
      readonly reason: "no-handler" | "failed" | "timeout" | "no-window";
      readonly message?: string;
    };

/** Main window: the Quick Bar was just shown (onboarding waits for the person's own key press). */
export interface DesktopQuickBarShownEvent {
  /** "hotkey": a global summon shortcut opened it; "other": a click, a command, the app itself. */
  readonly reason: "hotkey" | "other";
  /** Which shortcut, when `reason === "hotkey"` ("toggle" is the main summon key). */
  readonly shortcut?: "toggle" | "voice" | "screen" | "bot";
  /** When it was shown (ms since epoch). */
  readonly ts: number;
}

export interface DesktopSummonBridge {
  getState: () => Promise<DesktopSummonState>;
  setShortcuts: (config: DesktopSummonShortcutsConfig) => Promise<DesktopSummonState>;
  open: (options?: {
    readonly botId?: string | null;
    readonly mode?: DesktopSummonOpenMode;
  }) => Promise<void>;
  hide: () => Promise<void>;
  resize: (input: { readonly height: number; readonly width?: number }) => Promise<void>;
  setPinned: (pinned: boolean) => Promise<void>;
  setListening?: (listening: boolean) => Promise<void>;
  openInMainWindow: (
    botId: string,
    options?: { readonly focus?: "chat" | "panel"; readonly keepOverlayOpen?: boolean },
  ) => Promise<void>;
  showVisualInMainWindow?: (payload: DesktopSummonVisualPayload) => Promise<void>;
  /** Quick Bar: run an exact command in the Uno Work window, without a model. */
  runAppCommandInMain?: (request: DesktopAppCommandRequest) => Promise<DesktopAppCommandResult>;
  clearAnnotations?: () => Promise<void>;
  openSettings?: (section?: string) => Promise<void>;
  notifyBotUpdated: (botId: string) => Promise<void>;
  captureScreen: (mode?: DesktopSummonCaptureMode) => Promise<DesktopSummonCaptureResult>;
  openPermissionSettings: (kind: DesktopSummonPermissionKind) => Promise<boolean>;
  getFrontmostApp?: () => Promise<DesktopFrontmostAppInfo | null>;
  /**
   * Reports the human-selected local project folder (Quick Bar bot or main chat).
   * The desktop main process verifies it exists on disk and belongs to the app's
   * registered project list; unverified values fail closed to `null`.
   */
  setProjectRoot?: (projectRoot: string | null) => Promise<string | null>;
  /**
   * `userConfirmed` is set only by the pill's Run tap / Enter on the waiting step,
   * never from model output: the main process then skips its own macOS dialog for
   * that one command (it still checks the tap was a real input in the pill).
   */
  executeComputerAction?: (
    action: DesktopComputerAction,
    options?: DesktopComputerActionOptions,
  ) => Promise<DesktopComputerActionResult>;
  cancelComputerAction?: () => Promise<void>;
  speak?: (text: string) => Promise<boolean>;
  speakStreamStart?: () => Promise<string>;
  speakStreamDelta?: (input: {
    readonly sessionId: string;
    readonly delta: string;
  }) => Promise<void>;
  speakStreamFinish?: (sessionId: string) => Promise<void>;
  stopSpeaking?: () => Promise<void>;
  logTelemetry?: (entry: DesktopJarvisTelemetryEntry) => Promise<void>;
  reportReadyMetric: (openMs: number) => Promise<void>;
  onEvent: (listener: (event: DesktopSummonEvent) => void) => () => void;
  /** Main window listener: the Quick Bar asked to focus a bot conversation. */
  onOpenBotInMain: (listener: (botId: string) => void) => () => void;
  /** Main window listener: the Quick Bar pushed a live image/HTML/diagram visual for a bot. */
  onShowVisualInMain?: (listener: (payload: DesktopSummonVisualPayload) => void) => () => void;
  /** Main window listener: run an exact command from the Quick Bar and answer with its result. */
  onAppCommand?: (
    listener: (
      request: DesktopAppCommandRequest,
      /**
       * Call before running: true = the pill now waits for this window and will not give
       * the phrase to the brain; false = too late, the pill gave up — do not run it.
       */
      accept: () => boolean,
    ) => Promise<DesktopAppCommandResult>,
  ) => () => void;
  /** Main window listener: the Quick Bar sent a message to a bot (refresh stream). */
  onBotUpdated: (listener: (botId: string) => void) => () => void;
  /** Main window listener: a bot hotkey while Uno Work is focused (dictate in that chat). */
  onWorkDictation?: (listener: (command: DesktopWorkDictationCommand) => void) => () => void;
  /**
   * Main window listener: the Quick Bar was shown. Absent in web builds and desktop builds
   * before the magic onboarding — check `typeof bridge.onQuickBarShown === "function"`.
   */
  onQuickBarShown?: (listener: (event: DesktopQuickBarShownEvent) => void) => () => void;
}

export interface DesktopUno2State {
  /** Saved preference. The running mode stays fixed until quit. */
  readonly enabled: boolean;
  readonly restartRequired: boolean;
  readonly lastError: string | null;
}

export interface DesktopUno2Bridge {
  setEnabled: (enabled: boolean) => Promise<DesktopUno2State>;
  getState: () => Promise<DesktopUno2State>;
  getEligibility: () => Promise<boolean>;
  restart: () => Promise<void>;
  acknowledgeFirstEnable: () => Promise<void>;
}

export interface DesktopBridge {
  /** Hidden Uno Work 2.0 feature switch (default false). */
  uno2?: DesktopUno2Bridge;
  /** Global Quick Bar overlay & shortcuts (Work 2.0). */
  summon?: DesktopSummonBridge;
  /** Absent before the computers lifecycle wave (0.0.180). */
  connectHelper?: DesktopConnectHelperBridge;
  /** Absent in desktop builds before 0.0.70. */
  unoAccount?: DesktopUnoAccountBridge;
  /**
   * Comment / Debug of the panel browser run in the desktop's page preload
   * (pageTools.ts wire). Absent before 0.0.139: the app puts its in-page
   * script in instead.
   */
  pageTools?: { readonly version: number };
  /**
   * The recording bar's own window takes the size of the bar drawn in it.
   * Absent before 0.0.226: such a desktop has no window for the bar.
   */
  fitRecordingBar?: (size: { readonly width: number; readonly height: number }) => Promise<void>;
  /**
   * True while this window has a recording that isn't saved and sent yet: closing it only
   * puts it out of sight. Absent before 0.0.226.
   */
  keepWindowForRecording?: (on: boolean) => Promise<void>;
  /** Absent before 0.0.139. */
  unoDrive?: DesktopUnoDriveBridge;
  getAppBranding: () => DesktopAppBranding | null;
  getLocalEnvironmentBootstrap: () => DesktopEnvironmentBootstrap | null;
  getClientSettings: () => Promise<ClientSettings | null>;
  setClientSettings: (settings: ClientSettings) => Promise<void>;
  getSavedEnvironmentRegistry: () => Promise<readonly PersistedSavedEnvironmentRecord[]>;
  setSavedEnvironmentRegistry: (
    records: readonly PersistedSavedEnvironmentRecord[],
  ) => Promise<void>;
  getSavedEnvironmentSecret: (environmentId: EnvironmentId) => Promise<string | null>;
  setSavedEnvironmentSecret: (environmentId: EnvironmentId, secret: string) => Promise<boolean>;
  removeSavedEnvironmentSecret: (environmentId: EnvironmentId) => Promise<void>;
  discoverSshHosts: () => Promise<readonly DesktopDiscoveredSshHost[]>;
  ensureSshEnvironment: (
    target: DesktopSshEnvironmentTarget,
    options?: { issuePairingToken?: boolean; nonInteractive?: boolean },
  ) => Promise<DesktopSshEnvironmentBootstrap>;
  disconnectSshEnvironment: (target: DesktopSshEnvironmentTarget) => Promise<void>;
  fetchSshEnvironmentDescriptor: (httpBaseUrl: string) => Promise<ExecutionEnvironmentDescriptor>;
  bootstrapSshBearerSession: (
    httpBaseUrl: string,
    credential: string,
  ) => Promise<AuthBearerBootstrapResult>;
  fetchSshSessionState: (httpBaseUrl: string, bearerToken: string) => Promise<AuthSessionState>;
  issueSshWebSocketToken: (
    httpBaseUrl: string,
    bearerToken: string,
  ) => Promise<AuthWebSocketTokenResult>;
  onSshPasswordPrompt: (listener: (request: DesktopSshPasswordPromptRequest) => void) => () => void;
  resolveSshPasswordPrompt: (requestId: string, password: string | null) => Promise<void>;
  onSshTunnelState: (listener: (state: DesktopSshTunnelState) => void) => () => void;
  getServerExposureState: () => Promise<DesktopServerExposureState>;
  setServerExposureMode: (mode: DesktopServerExposureMode) => Promise<DesktopServerExposureState>;
  setTailscaleServeEnabled: (input: {
    readonly enabled: boolean;
    readonly port?: number;
  }) => Promise<DesktopServerExposureState>;
  getAdvertisedEndpoints: () => Promise<readonly AdvertisedEndpoint[]>;
  pickFolder: (options?: PickFolderOptions) => Promise<string | null>;
  /**
   * The person's skills folder on this laptop, picked in the system dialog
   * and read whole (25 MB cap); null when they cancel. Absent before the
   * skills import (Oct 2026).
   */
  readSkillsFolder?: () => Promise<{
    readonly folder: string;
    readonly files: ReadonlyArray<{ readonly path: string; readonly data: Uint8Array }>;
  } | null>;
  confirm: (message: string) => Promise<boolean>;
  setTheme: (theme: DesktopTheme) => Promise<void>;
  /** The number on the app's Dock icon (chats waiting on the person); 0 clears it. Absent before 0.0.105. */
  setBadgeCount?: (count: number) => Promise<void>;
  showContextMenu: <T extends string>(
    items: readonly ContextMenuItem<T>[],
    position?: { x: number; y: number },
  ) => Promise<T | null>;
  openExternal: (url: string) => Promise<boolean>;
  /**
   * Bring the desktop window to the front. Used when the daemon needs a human
   * decision (a browser asking to use this computer) and the window is hidden
   * behind that browser.
   */
  focusWindow: () => Promise<void>;
  onMenuAction: (listener: (action: string) => void) => () => void;
  getWindowFullscreenState: () => boolean;
  onWindowFullscreenChange: (listener: (isFullscreen: boolean) => void) => () => void;
  getUpdateState: () => Promise<DesktopUpdateState>;
  setUpdateChannel: (channel: DesktopUpdateChannel) => Promise<DesktopUpdateState>;
  checkForUpdate: () => Promise<DesktopUpdateCheckResult>;
  downloadUpdate: () => Promise<DesktopUpdateActionResult>;
  installUpdate: () => Promise<DesktopUpdateActionResult>;
  onUpdateState: (listener: (state: DesktopUpdateState) => void) => () => void;
  getUnoCodeInstallState: () => Promise<UnoCodeInstallState>;
  retryUnoCodeInstall: () => Promise<void>;
  onUnoCodeInstallState: (listener: (state: UnoCodeInstallState) => void) => () => void;
  listBrowserCredentials: () => Promise<readonly BrowserCredentialRecord[]>;
  /** Returns null when OS-level encryption is unavailable. */
  saveBrowserCredential: (input: BrowserCredentialInput) => Promise<BrowserCredentialRecord | null>;
  deleteBrowserCredential: (id: string) => Promise<void>;
  /** Returns the decrypted password, or null if missing/undecryptable. */
  revealBrowserCredentialPassword: (id: string) => Promise<string | null>;
  clearBrowserData: (input: BrowserClearDataInput) => Promise<void>;
  /** Fired when a page inside the embedded browser asks to open a new window. */
  onBrowserOpenUrlRequest: (listener: (url: string) => void) => () => void;
  /** Fired when the OS is about to suspend (e.g. closing the laptop lid). Absent before 0.0.208. */
  onSystemSuspend?: (listener: () => void) => () => void;
  /**
   * `uno-work://new?prompt=…` opened from outside: the app path to go to. The
   * listener also gets a link that arrived before the window was ready.
   */
  onPromptLink: (listener: (appPath: string) => void) => () => void;
  /**
   * Fired on `before-quit` right before the desktop shell stops the local
   * backend. Listeners should flush any pending unsaved editor drafts and
   * resolve; the shell waits up to 1.5s before exiting.
   */
  onFlushUnsavedDrafts?: (listener: () => void | Promise<void>) => () => void;
}

export type UnoCodeInstallPhase =
  | "fetching-release"
  | "downloading"
  | "extracting"
  | "verifying"
  | "done";

export type UnoCodeInstallState =
  | { readonly status: "idle" }
  | {
      readonly status: "installing";
      readonly phase: UnoCodeInstallPhase;
      readonly percent?: number;
      readonly message?: string;
    }
  | { readonly status: "installed"; readonly binaryPath: string; readonly version: string }
  | {
      readonly status: "failed";
      readonly error: string;
      readonly code?: string;
      /** True when the desktop shell will retry the install automatically (transient error). */
      readonly willRetry?: boolean;
      /** Epoch ms of the next scheduled automatic retry, when {@link willRetry} is set. */
      readonly nextRetryAt?: number;
    };

/**
 * APIs bound to the local app shell, not to any particular backend environment.
 *
 * These capabilities describe the desktop/browser host that the user is
 * currently running: dialogs, editor/external-link opening, context menus, and
 * app-level settings/config access. They must not be used as a proxy for
 * "whatever environment the user is targeting", because in a multi-environment
 * world the local shell and a selected backend environment are distinct
 * concepts.
 */
export interface LocalApi {
  dialogs: {
    pickFolder: (options?: PickFolderOptions) => Promise<string | null>;
    confirm: (message: string) => Promise<boolean>;
  };
  shell: {
    openInEditor: (cwd: string, editor: EditorId) => Promise<void>;
    openExternal: (url: string) => Promise<void>;
  };
  contextMenu: {
    show: <T extends string>(
      items: readonly ContextMenuItem<T>[],
      position?: { x: number; y: number },
    ) => Promise<T | null>;
  };
  persistence: {
    getClientSettings: () => Promise<ClientSettings | null>;
    setClientSettings: (settings: ClientSettings) => Promise<void>;
    getSavedEnvironmentRegistry: () => Promise<readonly PersistedSavedEnvironmentRecord[]>;
    setSavedEnvironmentRegistry: (
      records: readonly PersistedSavedEnvironmentRecord[],
    ) => Promise<void>;
    getSavedEnvironmentSecret: (environmentId: EnvironmentId) => Promise<string | null>;
    setSavedEnvironmentSecret: (environmentId: EnvironmentId, secret: string) => Promise<boolean>;
    removeSavedEnvironmentSecret: (environmentId: EnvironmentId) => Promise<void>;
  };
  server: {
    getConfig: () => Promise<ServerConfig>;
    /**
     * Refresh provider snapshots. When `input.instanceId` is supplied only that
     * configured instance is probed; otherwise every configured instance is
     * refreshed (legacy untargeted refresh).
     */
    refreshProviders: (input?: {
      readonly instanceId?: ProviderInstanceId;
    }) => Promise<ServerProviderUpdatedPayload>;
    upsertKeybinding: (input: ServerUpsertKeybindingInput) => Promise<ServerUpsertKeybindingResult>;
    removeKeybinding: (input: ServerRemoveKeybindingInput) => Promise<ServerUpsertKeybindingResult>;
    getSettings: () => Promise<ServerSettings>;
    updateSettings: (patch: ServerSettingsPatch) => Promise<ServerSettings>;
    discoverSourceControl: () => Promise<SourceControlDiscoveryResult>;
    createUnoLlmTopUpAction: (input?: {
      readonly amount?: number;
    }) => Promise<UnoCreateLlmTopUpActionResult>;
    listPersonalAi: () => Promise<PersonalAiListResult>;
    startPersonalAi: (input: PersonalAiModelInput) => Promise<PersonalAiModel>;
    stopPersonalAi: (input: PersonalAiModelInput) => Promise<PersonalAiModel>;
    createUnoVideoUpload: (input: UnoVideoCreateUploadInput) => Promise<UnoVideoCreateUploadResult>;
    completeUnoVideoUpload: (
      input: UnoVideoCompleteUploadInput,
    ) => Promise<UnoVideoCompleteUploadResult>;
    createUnoVideoJob: (input: UnoVideoCreateJobInput) => Promise<UnoVideoCreateJobResult>;
    getUnoVideoJob: (input: UnoVideoGetJobInput) => Promise<UnoVideoJobResult>;
    cancelUnoVideoJob: (input: UnoVideoCancelJobInput) => Promise<UnoVideoCancelJobResult>;
    getUnoVideoDigest: (input: UnoVideoGetDigestInput) => Promise<VideoDigest>;
    packUnoVideoDigest: (input: VideoContextPackInput) => Promise<VideoContextPack>;
    /** Dictation: audio is transcribed server-side via the Uno Gateway. */
    transcribeAudio: (input: UnoTranscribeAudioInput) => Promise<UnoTranscribeAudioResult>;
    /** Live streaming dictation (`elevenlabs/scribe-v3-live`) via Uno Gateway or OpenRouter realtime WS. */
    streamTranscribeAudio: (
      input: UnoTranscribeStreamSessionInput,
      onEvent: (event: UnoTranscribeStreamEvent) => void,
    ) => Promise<void>;
    sendTranscribeAudioChunk: (input: UnoTranscribeStreamAudioInput) => Promise<void>;
    stopTranscribeAudioStream: (input: UnoTranscribeStreamStopInput) => Promise<void>;
    /** Loom Work: a staged screen recording watched by the gateway (speech + screen). */
    describeVideo: (input: UnoDescribeVideoInput) => Promise<UnoDescribeVideoResult>;
    /** Quick Bar: a single captured screen/window frame described by the gateway. */
    describeScreen?: (input: UnoDescribeScreenInput) => Promise<UnoDescribeScreenResult>;
    /** Quick Bar: native audio + screen perception in a single multimodal call (falls back if unavailable). */
    perceiveMultimodal?: (
      input: UnoPerceiveMultimodalInput,
    ) => Promise<UnoPerceiveMultimodalResult>;
  };
  /**
   * Credentials vault. Website logins managed from Settings instead of being
   * pasted into chat — доступен в обеих оболочках (браузер и десктоп), потому
   * что хранилище держит демон, а не оболочка. Passwords are stored server-side
   * and never returned by `list` — entries carry metadata only; `fill` просит
   * сервер подставить пароль в открытую вкладку, тоже не возвращая его.
   */
  vault: {
    list: () => Promise<readonly CredentialMetadata[]>;
    upsert: (payload: {
      readonly id?: CredentialId;
      readonly input: CredentialInput;
    }) => Promise<CredentialMetadata>;
    delete: (payload: { readonly id: CredentialId }) => Promise<void>;
    import: (payload: {
      readonly items: readonly CredentialImportItem[];
    }) => Promise<CredentialImportResult>;
    fill: (payload: CredentialFillPayload) => Promise<CredentialFillResult>;
    /** Обмен хранилищем с аккаунтом Uno: целиком в одну или другую сторону. */
    sync: (payload: CredentialSyncPayload) => Promise<CredentialSyncResult>;
  };
}

/**
 * APIs bound to a specific backend environment connection.
 *
 * These operations must always be routed with explicit environment context.
 * They represent remote stateful capabilities such as orchestration, terminal,
 * project, VCS, and provider operations. In multi-environment mode, each environment gets
 * its own instance of this surface, and callers should resolve it by
 * `environmentId` rather than reaching through the local desktop bridge.
 */
export interface EnvironmentApi {
  /**
   * Loom Work: a screen recording staged on this computer, watched by the
   * gateway (speech + screen). Optional: older test doubles leave it out.
   */
  media?: {
    describeVideo: (input: UnoDescribeVideoInput) => Promise<UnoDescribeVideoResult>;
  };
  terminal: {
    open: (input: typeof TerminalOpenInput.Encoded) => Promise<TerminalSessionSnapshot>;
    write: (input: typeof TerminalWriteInput.Encoded) => Promise<void>;
    resize: (input: typeof TerminalResizeInput.Encoded) => Promise<void>;
    clear: (input: typeof TerminalClearInput.Encoded) => Promise<void>;
    restart: (input: typeof TerminalRestartInput.Encoded) => Promise<TerminalSessionSnapshot>;
    close: (input: typeof TerminalCloseInput.Encoded) => Promise<void>;
    onEvent: (callback: (event: TerminalEvent) => void) => () => void;
  };
  projects: {
    searchEntries: (input: ProjectSearchEntriesInput) => Promise<ProjectSearchEntriesResult>;
    writeFile: (input: ProjectWriteFileInput) => Promise<ProjectWriteFileResult>;
  };
  skills: {
    status: (input: SkillsStatusInput) => Promise<SkillsStatusResult>;
    install: (input: SkillsInstallInput) => Promise<SkillsInstallResult>;
    remove: (input: SkillsInstallInput) => Promise<void>;
    scan: (input: SkillsScanInput) => Promise<SkillsScanResult>;
    uploadChunk: (input: SkillsUploadChunkInput) => Promise<SkillsUploadChunkResult>;
    stage: (input: SkillsStageInput) => Promise<SkillsStageResult>;
    add: (input: SkillsAddInput) => Promise<SkillsAddResult>;
    setEnabled: (input: SkillsSetEnabledInput) => Promise<SkillsSetEnabledResult>;
    setPluginEnabled: (input: SkillsSetPluginEnabledInput) => Promise<void>;
  };
  filesystem: {
    browse: (input: FilesystemBrowseInput) => Promise<FilesystemBrowseResult>;
    readFile: (input: FilesystemReadFileInput) => Promise<FilesystemReadFileResult>;
    watchFile: (
      input: FilesystemWatchFileInput,
      callback: (event: FilesystemWatchFileEvent) => void,
      options?: {
        onResubscribe?: () => void;
      },
    ) => () => void;
  };
  sourceControl: {
    lookupRepository: (
      input: SourceControlRepositoryLookupInput,
    ) => Promise<SourceControlRepositoryInfo>;
    cloneRepository: (
      input: SourceControlCloneRepositoryInput,
    ) => Promise<SourceControlCloneRepositoryResult>;
    publishRepository: (
      input: SourceControlPublishRepositoryInput,
    ) => Promise<SourceControlPublishRepositoryResult>;
  };
  vcs: {
    listRefs: (input: VcsListRefsInput) => Promise<VcsListRefsResult>;
    createWorktree: (input: VcsCreateWorktreeInput) => Promise<VcsCreateWorktreeResult>;
    removeWorktree: (input: VcsRemoveWorktreeInput) => Promise<void>;
    createRef: (input: VcsCreateRefInput) => Promise<VcsCreateRefResult>;
    switchRef: (input: VcsSwitchRefInput) => Promise<VcsSwitchRefResult>;
    init: (input: VcsInitInput) => Promise<void>;
    pull: (input: VcsPullInput) => Promise<VcsPullResult>;
    refreshStatus: (input: VcsStatusInput) => Promise<VcsStatusResult>;
    onStatus: (
      input: VcsStatusInput,
      callback: (status: VcsStatusResult) => void,
      options?: {
        onResubscribe?: () => void;
      },
    ) => () => void;
  };
  git: {
    resolvePullRequest: (input: GitPullRequestRefInput) => Promise<GitResolvePullRequestResult>;
    preparePullRequestThread: (
      input: GitPreparePullRequestThreadInput,
    ) => Promise<GitPreparePullRequestThreadResult>;
  };
  /** Dev mode's pull requests. Optional: older test doubles leave it out. */
  pullRequests?: {
    list: (input: PullRequestListInput) => Promise<PullRequestListResult>;
    detail: (input: PullRequestRef) => Promise<PullRequestDetailView>;
    diff: (input: PullRequestDiffInput) => Promise<PullRequestDiffResult>;
    runAction: (input: PullRequestActionInput) => Promise<PullRequestActionResult>;
    setFileViewed: (input: PullRequestSetFileViewedInput) => Promise<void>;
    comment: (input: PullRequestCommentInput) => Promise<void>;
    setWatch: (input: PullRequestWatchInput) => Promise<void>;
    link: (input: PullRequestLinkInput) => Promise<void>;
    unlink: (input: PullRequestUnlinkInput) => Promise<void>;
  };
  /**
   * "Continue on <machine>": `snapshot`, `readChunk` and `complete` are
   * called on the daemon the chat lives on, `inspect`, `writeChunk` and
   * `land` on the daemon it moves to, `discard` on either. The client carries
   * the bundle between them; nothing goes through a git remote.
   */
  threadContinue: {
    inspect: (input: ThreadContinueInspectInput) => Promise<ThreadContinueInspectResult>;
    snapshot: (input: ThreadContinueSnapshotInput) => Promise<ThreadContinueSnapshotResult>;
    readChunk: (input: ThreadContinueReadChunkInput) => Promise<ThreadContinueReadChunkResult>;
    writeChunk: (input: ThreadContinueWriteChunkInput) => Promise<ThreadContinueWriteChunkResult>;
    land: (input: ThreadContinueLandInput) => Promise<ThreadContinueLandResult>;
    discard: (input: ThreadContinueDiscardInput) => Promise<ThreadContinueDiscardResult>;
    complete: (input: ThreadContinueCompleteInput) => Promise<ThreadContinueCompleteResult>;
  };
  orchestration: {
    dispatchCommand: (command: ClientOrchestrationCommand) => Promise<{ sequence: number }>;
    getTurnDiff: (input: OrchestrationGetTurnDiffInput) => Promise<OrchestrationGetTurnDiffResult>;
    regenerateThreadTitle: (
      input: OrchestrationRegenerateThreadTitleInput,
    ) => Promise<OrchestrationRegenerateThreadTitleResult>;
    getThreadTranscript: (
      input: OrchestrationGetThreadTranscriptInput,
    ) => Promise<OrchestrationGetThreadTranscriptResult>;
    searchThreads: (
      input: OrchestrationSearchThreadsInput,
    ) => Promise<OrchestrationSearchThreadsResult>;
    findInThread: (
      input: OrchestrationFindInThreadInput,
    ) => Promise<OrchestrationFindInThreadResult>;
    setThreadGoal: (input: OrchestrationSetThreadGoalInput) => Promise<ThreadGoalState>;
    stopThreadGoal: (
      input: OrchestrationStopThreadGoalInput,
    ) => Promise<OrchestrationStopThreadGoalResult>;
    getFullThreadDiff: (
      input: OrchestrationGetFullThreadDiffInput,
    ) => Promise<OrchestrationGetFullThreadDiffResult>;
    subscribeShell: (
      callback: (event: OrchestrationShellStreamItem) => void,
      options?: {
        onResubscribe?: () => void;
      },
    ) => () => void;
    subscribeThread: (
      input: OrchestrationSubscribeThreadInput,
      callback: (event: OrchestrationThreadStreamItem) => void,
      options?: {
        onResubscribe?: () => void;
      },
    ) => () => void;
    subscribePromptSuggestion?: (
      input: OrchestrationSubscribePromptSuggestionInput,
      callback: (suggestion: OrchestrationPromptSuggestion) => void,
    ) => () => void;
  };
  browser: {
    /** Live "open this URL in the built-in browser pane" pushes from harnesses. */
    subscribeBridge: (
      callback: (event: BrowserBridgeStreamEvent) => void,
      /** Last event sequence seen, read on every (re)subscribe: reconnects get what they missed. */
      options?: {
        readonly resumeFrom?: () => number | null;
        readonly onResubscribe?: () => void;
      },
    ) => () => void;
  };
  /**
   * The machine's own browser, shown live (browserLive.ts). Logins fill from the
   * vault of the same machine: the browser runs there, not on this device.
   */
  browserLive: {
    subscribe: (callback: (state: BrowserLiveState) => void) => () => void;
    subscribeFrames: (
      input: BrowserLiveFramesInput,
      callback: (frame: BrowserLiveFrame) => void,
    ) => () => void;
    input: (input: BrowserLiveInputPayload) => Promise<void>;
    setControl: (input: BrowserLiveSetControlInput) => Promise<BrowserLiveState>;
    navigate: (input: BrowserLiveNavigateInput) => Promise<void>;
    open: (input: BrowserLiveOpenInput) => Promise<BrowserLiveOpenResult>;
    close: (input: BrowserLiveCloseInput) => Promise<void>;
    resize: (input: BrowserLiveResizeInput) => Promise<void>;
    copySelection: (input: BrowserLiveCopyInput) => Promise<BrowserLiveCopyResult>;
    setProxy: (input: BrowserLiveSetProxyInput) => Promise<BrowserLiveState>;
    /** Set up the machine's browser now (retry after a failed setup). */
    setup: () => Promise<BrowserLiveState>;
    /** Comment mode: run the page script's call in the page (its JSON result). */
    evaluate: (input: BrowserLiveEvaluateInput) => Promise<BrowserLiveEvaluateResult>;
    /** A PNG of part of the page, for a comment. */
    capture: (input: BrowserLiveCaptureInput) => Promise<BrowserLiveCaptureResult>;
    listLogins: () => Promise<readonly CredentialMetadata[]>;
    fillLogin: (payload: CredentialFillPayload) => Promise<CredentialFillResult>;
  };
  /**
   * Workspace registry, served by whichever daemon holds it. Reachable through
   * every environment connection because "which machine is the registry" is a
   * setting, not a property of the transport.
   */
  /** "On all my computers": this computer's projects synced through the Uno cloud, and their keys. */
  projectSync: {
    status: () => Promise<ProjectSyncSnapshot>;
    setEnabled: (input: ProjectSyncSetEnabledInput) => Promise<ProjectSyncEntry>;
    syncNow: (input: ProjectSyncProjectInput) => Promise<ProjectSyncEntry>;
    resolve: (input: ProjectSyncResolveInput) => Promise<ProjectSyncEntry>;
    getHere: (input: ProjectSyncGetHereInput) => Promise<ProjectSyncGetHereResult>;
    arrive: (input: ProjectSyncArriveInput) => Promise<ProjectSyncArrival>;
    opened: (input: ProjectSyncProjectInput) => Promise<void>;
    history: (input: ProjectSyncHistoryInput) => Promise<ProjectSyncHistory>;
    restore: (input: ProjectSyncRestoreInput) => Promise<ProjectSyncEntry>;
    files: (input: ProjectSyncProjectInput) => Promise<ProjectSyncFiles>;
    setLocalOnly: (input: ProjectSyncSetLocalOnlyInput) => Promise<ProjectSyncFiles>;
    introSeen: () => Promise<void>;
    answerOld: (input: ProjectSyncAnswerInput) => Promise<void>;
    startRepository: (input: ProjectSyncStartRepositoryInput) => Promise<void>;
    connectHost: (input: ProjectSyncConnectHostInput) => Promise<ProjectSyncEntry>;
    secretsList: (input: ProjectSyncProjectInput) => Promise<ProjectSecretsList>;
    secretsSet: (input: ProjectSecretSetInput) => Promise<ProjectSecretsList>;
    secretsRemove: (input: ProjectSecretRemoveInput) => Promise<ProjectSecretsList>;
    /** Key names of projects and folders, before anything is sent. */
    keysLook: (input: ProjectKeysLookInput) => Promise<ProjectKeysLook>;
    keysChoose: (input: ProjectKeysChooseInput) => Promise<ProjectSecretsList>;
    /** Out of the vault, only by the person's own confirmation. */
    keysForget: (input: ProjectKeysForgetInput) => Promise<ProjectSecretsList>;
    envCopy: (input: ProjectSyncProjectInput) => Promise<ProjectEnvCopy>;
  };
  /** "Connect my computer": the person's own computers, reached through the Uno console. */
  myComputer: {
    status: () => Promise<MyComputerStatus>;
    pair: () => Promise<MyComputerPairing>;
    pairStatus: (input: MyComputerPairStatusInput) => Promise<MyComputerPairStatus>;
    disconnect: (input: MyComputerDisconnectInput) => Promise<void>;
    activity: (input: MyComputerActivityInput) => Promise<MyComputerActivity>;
    importStatus: (input: MyComputerImportInput) => Promise<MyComputerImportStatus>;
    importScan: (input: MyComputerImportInput) => Promise<MyComputerImportStatus>;
    importStart: (input: MyComputerImportStartInput) => Promise<MyComputerImportStatus>;
    importDecline: (input: MyComputerImportInput) => Promise<MyComputerImportStatus>;
    chatHistory: (input: MyComputerChatHistoryInput) => Promise<MyComputerChatHistory>;
    /** What agents may do there without asking (Settings → My computer). */
    trust: () => Promise<MyComputerTrustState>;
    setTrust: (input: MyComputerTrustSettings) => Promise<MyComputerTrustState>;
    revokeGrant: (input: MyComputerRevokeGrantInput) => Promise<MyComputerTrustState>;
    /** Stop every agent call on the person's computers and disconnect them. */
    stopAll: () => Promise<MyComputerStopAllResult>;
    resume: () => Promise<MyComputerTrustState>;
  };
  /** A cloud chat asks to start a chat on this computer (chatRequests.ts). */
  chatRequests: {
    state: () => Promise<ChatRequestsState>;
    decide: (input: ChatRequestDecideInput) => Promise<ChatRequestDecideResult>;
    setAllowed: (input: ChatRequestsSetAllowedInput) => Promise<ChatRequestsState>;
    revokeTrust: (input: ChatRequestsRevokeTrustInput) => Promise<ChatRequestsState>;
  };
  /**
   * T51: what this computer does for the people of a project (team.ts).
   * Optional: test doubles of this API needn't have it.
   */
  team?: {
    state: () => Promise<TeamState>;
    refresh: () => Promise<TeamState>;
    letAgentAnswer: (input: TeamLetAgentAnswerInput) => Promise<TeamLetAgentAnswerResult>;
  };
  /** Computers lifecycle (computers.ts): what each own computer is for, its work, chats on it. */
  computers: {
    state: () => Promise<ComputersState>;
    setPurpose: (input: ComputersSetPurposeInput) => Promise<ComputersState>;
    workStatus: (input: ComputerInput) => Promise<ComputerWorkStatus>;
    workScan: (input: ComputerInput) => Promise<ComputerWorkStatus>;
    bringWork: (input: ComputersBringWorkInput) => Promise<ComputerWorkStatus>;
    openFolder: (input: ComputersOpenFolderInput) => Promise<ComputersOpenFolderResult>;
    continueInCloud: (
      input: ComputersContinueInCloudInput,
    ) => Promise<ComputersContinueInCloudResult>;
  };
  workspace: {
    getState: () => Promise<WorkspaceState>;
    rename: (input: WorkspaceRenameInput) => Promise<WorkspaceState>;
    syncMachines: (input: WorkspaceSyncMachinesInput) => Promise<WorkspaceState>;
    updateMachine: (input: WorkspaceUpdateMachineInput) => Promise<WorkspaceState>;
    removeMachine: (input: WorkspaceRemoveMachineInput) => Promise<WorkspaceState>;
    getInstructions: (input: WorkspaceGetInstructionsInput) => Promise<WorkspaceInstructions>;
    setInstructions: (input: WorkspaceSetInstructionsInput) => Promise<WorkspaceState>;
    applyInstructions: (
      input: WorkspaceApplyInstructionsInput,
    ) => Promise<WorkspaceApplyInstructionsResult>;
  };
  unoCloud: {
    getState: (input?: UnoCloudGetStateInput) => Promise<UnoCloudState>;
    boxPower: (input: UnoCloudBoxPowerInput) => Promise<UnoCloudState>;
    connectBox: (input: UnoCloudConnectBoxInput) => Promise<UnoBoxConnection>;
    createBox: (input: UnoCloudCreateBoxInput) => Promise<UnoCloudCreateBoxResult>;
    createBoxStatus: (input: UnoCloudCreateBoxStatusInput) => Promise<UnoBoxCreateJobStatus>;
  };
  /** "This computer": the desktop view of the machine behind this environment. */
  unoComputer: {
    getState: (input?: UnoComputerTargetInput) => Promise<UnoComputerState>;
    metrics: (input?: UnoComputerTargetInput) => Promise<UnoComputerMetrics>;
    activity: (input?: UnoComputerActivityInput) => Promise<UnoComputerActivity>;
    apps: (input?: UnoComputerTargetInput) => Promise<UnoComputerApps>;
    installApp: (input: UnoComputerInstallAppInput) => Promise<UnoComputerInstallAppResult>;
    installStatus: (input: UnoComputerInstallStatusInput) => Promise<UnoComputerInstallStatus>;
    removeApp: (input: UnoComputerRemoveAppInput) => Promise<UnoComputerRemoveAppResult>;
    setAppAiLimit: (
      input: UnoComputerSetAppAiLimitInput,
    ) => Promise<UnoComputerSetAppAiLimitResult>;
    /** A one-time link that opens the app already signed in with Uno. */
    openApp: (input: UnoComputerOpenAppInput) => Promise<UnoComputerOpenAppResult>;
    appAccess: (input: UnoComputerAppAccessInput) => Promise<UnoComputerAppAccess>;
    shareApp: (input: UnoComputerShareAppInput) => Promise<UnoComputerAppAccess>;
    unshareApp: (input: UnoComputerUnshareAppInput) => Promise<UnoComputerAppAccess>;
    power: (input: UnoComputerPowerInput) => Promise<UnoComputerState>;
    /** Economy mode: on/off and the idle timer. */
    setEconomy: (input: UnoComputerSetEconomyInput) => Promise<UnoComputerState>;
    /** "The person is here" (throttled) + the latest economy picture. */
    economyPresence: (input: UnoEconomyPresenceInput) => Promise<UnoEconomyPresence>;
    /** Programs found on this machine (manifests, docker, systemd, open ports). */
    machineApps: () => Promise<UnoMachineApps>;
    appAction: (input: UnoMachineAppActionInput) => Promise<UnoMachineApps>;
    /** Apps that use this machine's AI through the App SDK (Settings → Apps). */
    appAiList: () => Promise<AppAiOverview>;
    appAiUpdate: (input: AppAiUpdateInput) => Promise<AppAiOverview>;
    appAiModels: (input: AppAiModelsInput) => Promise<AppAiModels>;
    /** Home's "Uno AI spend": credits left and the running total over the last days. */
    appAiSpend: () => Promise<UnoAiSpend>;
    /** Uno AI hours right now — polled while a chat works (the busy notice). */
    appAiStatus: () => Promise<UnoAiStatus>;
    /** Home's "AI plan limits": this computer's Claude / ChatGPT plan sign-ins and their limits. */
    planLimits: (input: PlanLimitsInput) => Promise<PlanLimits>;
    planResumeCancel: (input: PlanResumeCancelInput) => Promise<PlanResumeCancelResult>;
    providerAccountAdd: (input: ProviderAccountAddInput) => Promise<ProviderAccountAddResult>;
    providerAccountRemove: (
      input: ProviderAccountRemoveInput,
    ) => Promise<ProviderAccountRemoveResult>;
    /** The person's sites on Uno Hosting, read by this computer's daemon. */
    workSites: () => Promise<UnoWorkSites>;
    /** Take one of the person's sites off the internet (their click, with a confirm). */
    workSiteUnpublish: (input: UnoWorkSiteUnpublishInput) => Promise<UnoWorkSiteUnpublishResult>;
    /** Who can open a site: everyone, by password, or listed people. */
    workSiteAccess: (input: UnoWorkSiteAccessInput) => Promise<UnoWorkSiteAccess>;
    /** Open a site only to listed people, change them, or open it to all (`remove`). */
    workSiteSetAccess: (input: UnoWorkSiteSetAccessInput) => Promise<UnoWorkSiteAccess>;
    localMetrics: () => Promise<UnoComputerLocalMetrics>;
    resizeOptions: (input?: UnoComputerTargetInput) => Promise<UnoComputerResizeOptions>;
    resize: (input: UnoComputerResizeInput) => Promise<UnoComputerResizeResult>;
    /** Boost ×2 for an hour: the computer restarts into the bigger size. */
    boost: (input: UnoComputerBoostInput) => Promise<UnoComputerBoostResult>;
    /** End a boost early: the computer restarts back to its normal size. */
    endBoost: (input?: UnoComputerTargetInput) => Promise<UnoComputerBoostResult>;
    /** Whether a web app can be shown inside Uno Work (frame headers). */
    embedCheck: (input: UnoEmbedCheckInput) => Promise<UnoEmbedCheck>;
    /** What is using the processor and memory, grouped (apps, containers, chats, system). */
    resources: () => Promise<UnoComputerResources>;
    /** What takes the disk; measured in the background, `scanning` until done. */
    diskUsage: (input: UnoDiskUsageInput) => Promise<UnoDiskUsage>;
    diskClean: (input: UnoDiskCleanInput) => Promise<UnoDiskCleanResult>;
    /** Chat copies (worktrees): the last automatic cleanup. Needs `worktreeCleanup`. */
    worktreeCleanupStatus: () => Promise<StorageCleanupStatus>;
    /** Clean chat copies now with the current settings. */
    worktreeCleanupRun: () => Promise<StorageCleanupStatus>;
    resourceAction: (input: UnoResourceActionInput) => Promise<UnoResourceActionResult>;
  };
  /** Files: the computer's file manager and its public share links. */
  files: {
    list: (input: FilesListInput) => Promise<FilesListResult>;
    stat: (input: FilesStatInput) => Promise<FilesEntry>;
    createFolder: (input: FilesCreateFolderInput) => Promise<FilesEntry>;
    rename: (input: FilesRenameInput) => Promise<FilesEntry>;
    move: (input: FilesMoveInput) => Promise<FilesMoveResult>;
    delete: (input: FilesDeleteInput) => Promise<FilesDeleteResult>;
    search: (input: FilesSearchInput) => Promise<FilesSearchResult>;
    resolveMentions: (input: FilesResolveMentionsInput) => Promise<FilesResolveMentionsResult>;
    recentList: (input: FilesRecentListInput) => Promise<FilesRecentListResult>;
    recentRecord: (input: FilesRecentRecordInput) => Promise<FilesRecentRecordResult>;
    createShare: (input: FilesShareCreateInput) => Promise<FilesShare>;
    listShares: (input: FilesShareListInput) => Promise<FilesShareListResult>;
    revokeShare: (input: FilesShareRevokeInput) => Promise<FilesShare>;
    publishSite: (input: FilesPublishSiteInput) => Promise<FilesPublishSiteResult>;
    cloudState: () => Promise<FilesCloudState>;
    cloudList: (input: FilesCloudListInput) => Promise<FilesCloudListResult>;
    cloudCreateBucket: (input: FilesCloudCreateBucketInput) => Promise<FilesCloudBucket>;
    cloudDelete: (input: FilesCloudObjectInput) => Promise<FilesCloudDeleteResult>;
    cloudDownloadUrl: (input: FilesCloudObjectInput) => Promise<FilesCloudDownloadUrl>;
    cloudCopyToCloud: (input: FilesCloudCopyToCloudInput) => Promise<FilesCloudTransferResult>;
    cloudUploadStep: (input: FilesCloudUploadStepInput) => Promise<FilesCloudUploadStepResult>;
    ensureSpace: (input: FilesEnsureSpaceInput) => Promise<Record<string, never>>;
    cloudCopyToComputer: (
      input: FilesCloudCopyToComputerInput,
    ) => Promise<FilesCloudTransferResult>;
    cloudOfficeOpen: (input: FilesCloudOfficeOpenInput) => Promise<FilesCloudOfficeOpened>;
    cloudOfficeSave: (input: FilesCloudOfficeSaveInput) => Promise<FilesCloudOfficeSaveResult>;
    cloudOfficeVersions: (input: FilesCloudOfficeOpenInput) => Promise<FilesOfficeVersionList>;
    driveState: () => Promise<FilesDriveState>;
    driveSearch: (input: FilesDriveSearchInput) => Promise<FilesDriveFileList>;
    driveRecent: (input: FilesDriveRecentInput) => Promise<FilesDriveFileList>;
    driveShareCreate: (input: FilesDriveShareCreateInput) => Promise<FilesDriveShare>;
    driveShareList: () => Promise<FilesDriveShareList>;
    driveShareRevoke: (input: FilesDriveIdInput) => Promise<FilesDriveOk>;
    driveTelegramLink: (input: FilesDriveTelegramLinkInput) => Promise<FilesDriveTelegramLink>;
    driveTelegramUnlink: (input: FilesDriveIdInput) => Promise<FilesDriveOk>;
    driveBotConnect: (input: FilesDriveBotConnectInput) => Promise<FilesDriveBot>;
    driveBotDisconnect: () => Promise<FilesDriveOk>;
  };
  /** Install a harness CLI or sign it in on this environment's machine. */
  providerSetup: {
    installStart: (input: ProviderInstallStartInput) => Promise<ProviderInstallStartResult>;
    installStatus: (input: ProviderInstallStatusInput) => Promise<ProviderInstallJobStatus>;
    authStart: (input: ProviderAuthStartInput) => Promise<ProviderAuthStartResult>;
    authStatus: (input: ProviderAuthStatusInput) => Promise<ProviderAuthJobStatus>;
    authSubmitCode: (input: ProviderAuthSubmitCodeInput) => Promise<ProviderAuthJobStatus>;
    authSignOut: (input: ProviderAuthSignOutInput) => Promise<ProviderAuthSignOutResult>;
    authCancel: (input: ProviderAuthCancelInput) => Promise<ProviderAuthCancelResult>;
  };
  /** Custom (ACP) harnesses on this environment's machine. */
  customHarness: {
    list: () => Promise<CustomHarnessListResult>;
    test: (input: CustomHarnessTestInput) => Promise<CustomHarnessTestResult>;
    setSecret: (input: CustomHarnessSetSecretInput) => Promise<void>;
    installStart: (input: CustomHarnessInstallStartInput) => Promise<CustomHarnessInstallStatus>;
    installStatus: (input: CustomHarnessInstallStatusInput) => Promise<CustomHarnessInstallStatus>;
  };
}
