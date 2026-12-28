/**
 * The `uno-work` MCP server: what every AI in Uno Work can do with the
 * environment, whatever harness it runs in (built-in Uno, OpenCode, Claude,
 * Codex, Cursor, Hermes, custom ACP harnesses).
 *
 * Tools act for ONE chat: the caller is the thread named by the per-thread
 * bridge token the harness was started with — never an id from arguments.
 * Everything already reachable over the bridge HTTP API (open in the panel,
 * browser commands, secrets, chats) is called through that same API with the
 * same token, so rules live in one place. The rest (apps, files, cloud,
 * Inbox, account, settings) calls the daemon's services directly.
 *
 * Every tool declares a level (see `policy.ts`); the gate runs here, before
 * the tool, so the approval rules are the same in every harness.
 */
import { randomInt } from "node:crypto";
import os from "node:os";
import path from "node:path";

import { boundaryDenial } from "./pathBoundary.ts";
import { promises as fsp } from "node:fs";

import type {
  ManagerTelegramGroupMembers,
  ManagerTelegramGroupsResult,
  FilesCloudListResult,
  FilesCloudTransferResult,
  FilesDriveFileList,
  FilesDriveShare,
  FilesDriveShareList,
  FilesDriveState,
  FilesCloudState,
  FilesEntry,
  FilesListResult,
  FilesPublishSiteResult,
  FilesShare,
  InboxOpenTarget,
  RuntimeMode,
  ServerProvider,
  ServerSettings,
  StorageCleanupReport,
  ThreadPendingForYou,
  UnoBoxCreateJobStatus,
  UnoCloudCreateBoxResult,
  UnoCloudState,
  UnoComputerResizeOptions,
  UnoComputerResources,
  UnoDiskCleanResult,
  UnoDiskUsage,
  UnoComputerState,
  UnoMachineApp,
  UnoMachineAppActionInput,
  UnoMachineApps,
} from "@t3tools/contracts";
import {
  AUTOMATION_INSTRUCTION_MAX_CHARS,
  UNO_BOX_DEFAULT_DISK_GB,
  UNO_BOX_DEFAULT_RAM_MB,
  UNO_BOX_DEFAULT_VCPU,
  clampUnoAgentAccessLevel,
} from "@t3tools/contracts";
import { assessComputePoolCreate, type UnoComputePoolState } from "@t3tools/shared/unoCloud";
import { Data, Duration, Effect } from "effect";

import {
  IMAGE_DEFAULT_MODEL,
  IMAGE_MODELS,
  IMAGE_PROMPT_MAX_CHARS,
  IMAGE_SIZES,
  saveGeneratedImage,
  type GeneratedImage,
} from "../assistants/imageGenerate.ts";
import { uploadsMonthDir } from "../files/chatUploads.ts";
import { agentDiskSpaceMessage } from "../files/diskSpace.ts";
import {
  liveSiteUrl,
  siteSlugOfUrl,
  parseSiteOpenLink,
  SITE_OPEN_LINK_TTL_SECONDS,
  siteOpenLinkPath,
} from "../files/sitePublish.ts";
import type { ConnectorOutgoingFile } from "../manager/connectorOutgoingFiles.ts";
import {
  buildReportPage,
  isReportSource,
  newReportPassword,
  markReportPeople,
  newReportSlug,
  pickReportSlug,
  readReports,
  recordReport,
  refreshReportLink,
  REPORT_MAX_BYTES,
  forgetReport,
  peopleReportsFull,
  type ReportEntry,
} from "../sites/reports.ts";
import {
  APP_TYPE_TELEGRAM_BOT,
  envFileHasValue,
  validateManifest,
} from "../machineApps/appManifest.ts";
import { displayManifestDir } from "../machineApps/manifestDir.ts";
import { REPORT_APP_ID_MAX } from "../economy/economyReport.ts";
import type { MachineAppAccess, MachineAppAccessInput } from "../machineApps/MachineAppsService.ts";
import { computerSleepInfo } from "../workspaceRegistry/unoComputerEconomy.ts";
import { formatBytes } from "../computerResources/ComputerResourcesService.ts";
import { diskUsedPct, resourceWarnings } from "../computerResources/resourceWarnings.ts";
import { WORK_SITES_PATH, parseWorkSites } from "../sites/workSites.ts";
import type { InboxPost } from "../inbox/inboxModel.ts";
import type { HtmlRenderReference, HtmlRenderSource } from "@t3tools/shared/htmlRender";
import type { ToolApprovalOutcome } from "../browserBridge.ts";
import {
  lateApprovalNote,
  queuedApprovalMessage,
  type LateApprovalResult,
} from "../personApproval.ts";
import type { ApprovalPlace } from "../personAsks/askWords.ts";
import { McpContent, type McpServerDefinition } from "../mcp/mcpJsonRpc.ts";
import {
  buildUnoWorkGuide,
  UNO_WORK_GUIDE_TOPICS,
  isUnoWorkGuideTopic,
} from "../agentContext/guides.ts";
import type { ConnectorCallResult, ConnectorTool } from "../setupTools/connectors.ts";
import {
  isValidSecretTargetFile,
  resolveSecretTargetDirectory,
  secretNameProblem,
  upsertEnvContent,
} from "../secretsEnv.ts";
import { saysTelegramBot, scanFolderForTelegramBot } from "../machineApps/telegramBotHint.ts";
import { forgetSiteChat, recordSiteChat } from "../sites/siteChats.ts";
import { validateArgs, type ObjectSchema } from "./argsSchema.ts";
import { appServerTools } from "./appServerTools.ts";
import { copyForLink, olderLinksNote, replacedLinksNote } from "./driveShareCopy.ts";
import {
  CONTENT_FILE_ARG,
  describeContentFile,
  readContentFile,
  takesContent,
  withContentFile,
  type ContentFile,
} from "./connectorContentFile.ts";
import { mailTools, type MailOwner } from "./mailTools.ts";
import { isMailSendTool, recordTurnToolOutcome } from "./turnToolOutcomes.ts";
import { automationChatTools } from "../automations/chatTools.ts";
import type { AutomationChatTools } from "../automations/AutomationsService.ts";
import type { MyComputerShape } from "../myComputer/MyComputerService.ts";
import type { CallTrust } from "../myComputer/myComputerCore.ts";
import { myComputerTools } from "../myComputer/myComputerTools.ts";
import type { TeamCollabShape } from "../team/TeamCollab.ts";
import { teamTools } from "../team/teamTools.ts";
import type { Outgoing } from "../chatRequests/outgoing.ts";
import { workspaceTools, type WorkspaceToolDeps } from "../myComputer/workspaceTools.ts";
import { githubPrCommentTool } from "../automations/githubPrComment.ts";
import type { ConsoleReply, ConsoleRequest } from "./consoleClient.ts";
import type { SparkReply, SparkRequest } from "./sparkClient.ts";
import { sparkTools } from "./sparkTools.ts";
import { htmlRenderTools } from "./htmlTools.ts";
import { sharedScreenDriver } from "../screenControl/sharedScreenDriver.ts";
import { screenTools } from "../screenControl/screenTools.ts";
import {
  confirmSitePeople,
  describePeopleArgs,
  listedAccess,
  namesPeople,
  PEOPLE_ACCESS_ON_MESSAGE,
  PEOPLE_ARG_SCHEMA,
  PEOPLE_NO_LINK_MESSAGE,
  PEOPLE_RULE,
  peopleOfArgs,
  peopleResult,
  PEOPLE_NO_PASSWORD_NOTE,
  PEOPLE_TO_PASSWORD_UNSUPPORTED_MESSAGE,
  PASSWORD_REPLACED_NOTE,
  probeSiteAccess,
  requirePeopleMode,
  sharePeopleTools,
} from "./sharePeopleTools.ts";
import { personCardTools } from "./cardTool.ts";
import type { PersonCard } from "@t3tools/shared/personCard";
import { supportDraftTool } from "./supportDraftTool.ts";
import { RECORDING_FRAMES, recordingFrames, recordingFramesSummary } from "./recordingFrames.ts";
import {
  decideUnoWorkGate,
  ASKED_FOR_NOTE,
  LETTER_NOTE,
  letterAsks,
  letterAsksConnector,
  namesAnotherComputer,
  OUTSIDE_TEXT_NOTE,
  outsideTextAsks,
  readsLetters,
  refusalMessage,
  type UnoWorkToolLevel,
} from "./policy.ts";
import {
  ASKS_FIRST_CATEGORY_LABEL,
  asksFirstCategory,
  type AsksFirstCategory,
} from "@t3tools/shared/assistantPreset";

import { UNO_WORK_MCP_SERVER_NAME } from "./constants.ts";
import { normalizeButtonRows, type ButtonSpec } from "../manager/connectorButtons.ts";
import {
  validateAgentWidget,
  widgetStateProblem,
  type AgentWidgetInput,
} from "../manager/telegramWidgetCard.ts";
import { workAppLink } from "../workAddress.ts";
import { resolveGroupPeople } from "../manager/telegramGroups.ts";

export {
  UNO_WORK_APPROVAL_FROM_INBOX_PATH,
  UNO_WORK_APPROVAL_RESULT_PATH,
  UNO_WORK_GUIDE_PATH,
  UNO_WORK_MCP_PATH,
  UNO_WORK_MCP_SERVER_NAME,
} from "./constants.ts";

export class UnoWorkToolError extends Data.TaggedError("UnoWorkToolError")<{
  readonly message: string;
}> {}

const toolError = (message: string) => new UnoWorkToolError({ message });

/** What an Observer's chat reads when it reaches for a tool that changes something. */
export const observerRefusal = (assistant: string) =>
  `${assistant} only reads and reports (its access): it changes nothing. Tell the person what you would change; they can give ${assistant} more access on its page in Uno Work. Don't retry or work around it.`;

/** Any failure with a message → a tool error the model can read. */
const asToolError = <A, E extends { readonly message: string }, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, UnoWorkToolError, R> =>
  effect.pipe(Effect.mapError((cause) => toolError(cause.message)));

// ── Dependencies ───────────────────────────────────────────────────────

/** Done by the person's Uno Work on Allow (their own Uno session), before the tool runs. */
export type ToolApprovalClientAction = {
  readonly kind: "site-unpublish";
  readonly slug: string;
  /** The site's address: the app closes the panel tabs still showing it. */
  readonly url?: string;
};

export interface UnoWorkCaller {
  readonly threadId: string;
  readonly threadTitle: string;
  readonly runtimeMode: RuntimeMode;
  /** The chat's working folder, when known. */
  readonly cwd: string | undefined;
  /**
   * The chat belongs to an assistant held to selected projects (the sandbox):
   * the folders it may reach (its projects, its own folder, the chat's cwd)
   * and its name. These tools run in the daemon, outside the sandbox, so
   * every path they take is checked against the same boundary here — else
   * `files_list`, `site_publish`, `file_share_link` or a mail attachment would
   * reach what the sandbox hides. Absent / null: the person's own chat, or an
   * assistant that sees everything.
   */
  readonly boundary?: { readonly roots: ReadonlyArray<string>; readonly name: string } | null;
}

export { boundaryDenial, isWithinRoot } from "./pathBoundary.ts";

/** What `project_keys` shows: names and where they are, never values. */
export interface ProjectKeysView {
  readonly synced: boolean;
  readonly secrets: ReadonlyArray<{
    readonly name: string;
    readonly inVault: boolean;
    readonly inFile: boolean;
  }>;
  readonly vaultError: string | null;
}

export interface BridgeReply {
  readonly status: number;
  readonly body: unknown;
}

/** What `html_preview` learned about a page, with its picture. */
export interface HtmlPageCapture {
  /** PNG, base64. */
  readonly png: string;
  readonly contentHeight: number;
  readonly capturedHeight: number;
  readonly consoleMessages: ReadonlyArray<{ readonly level: string; readonly text: string }>;
  /** Addresses the page tried to reach and wasn't allowed to. */
  readonly blockedRequests: ReadonlyArray<string>;
}

export interface UnoWorkToolDeps extends WorkspaceToolDeps {
  readonly caller: UnoWorkCaller;
  /** Dev mode's pull requests of this chat. Absent: not on this daemon. */
  readonly pullRequests?: {
    readonly setWatch: (input: {
      readonly threadId: string;
      readonly repository: string;
      readonly number: number;
      readonly watching: boolean;
    }) => Effect.Effect<void, { readonly message: string }>;
    readonly link: (input: {
      readonly threadId: string;
      readonly reference: string;
    }) => Effect.Effect<void, { readonly message: string }>;
    /** The chat's PRs, to name one when the agent gives no number. */
    readonly linked: (threadId: string) => Effect.Effect<
      ReadonlyArray<{
        readonly repository: string;
        readonly number: number;
        readonly open: boolean;
      }>,
      { readonly message: string }
    >;
  };
  /** A page in this chat (`html_render`, `html_preview`). Absent: not on this daemon. */
  readonly htmlRender?: {
    readonly publish: (input: {
      readonly html: string;
      readonly title: string;
      readonly height: number;
      /**
       * "card": Uno drew it (`show_card` only — never from a tool's input):
       * its presses answer the agent at once. Any other page only fills the
       * person's message box (`HtmlRenderReference.source`).
       */
      readonly source?: HtmlRenderSource;
      /** show_card only (T52): it waits for the person's answer. */
      readonly waitsForAnswer?: boolean;
      /** show_card only: the page (card_id) of an earlier card this one replaces. */
      readonly replaces?: string;
    }) => Effect.Effect<HtmlRenderReference, UnoWorkToolError>;
    readonly capture: (input: {
      readonly html: string;
      readonly width: number;
      readonly appearance: "dark" | "light";
    }) => Effect.Effect<HtmlPageCapture, UnoWorkToolError>;
  };
  /**
   * What waits for the person in this chat (T52 "Waiting for you"), for
   * show_card's note to the agent. Absent: not on this daemon.
   */
  readonly pendingForYou?: Effect.Effect<ThreadPendingForYou | null>;
  /** A letter to support as a card in this chat (`support_draft`). Absent: not on this daemon. */
  readonly supportDraft?: {
    readonly publish: (input: {
      readonly subject: string;
      readonly body: string;
    }) => Effect.Effect<{ readonly redactions: number }, UnoWorkToolError>;
  };
  /**
   * The calling chat's assistant preset refuses tools that change things
   * (an Observer's chats): the text the model reads, or null. Absent: no
   * assistant rules.
   */
  readonly presetRefusal?: Effect.Effect<string | null>;
  /**
   * The calling chat belongs to an assistant in "Cautious" mode: its name
   * (for the approval card), or null. Outward-acting calls then always wait
   * for the person's Allow (`asksFirstCategory`). Absent: no assistant rules.
   */
  readonly asksFirst?: Effect.Effect<{ readonly name: string } | null>;
  /**
   * What the person switched on in Settings → AI → "Ask me first": these kinds
   * of calls wait for their Allow in every chat here. Absent: none.
   */
  readonly askBefore?: Effect.Effect<ReadonlyArray<AsksFirstCategory>>;
  /**
   * The calling chat holds a stranger's text (a site form, a webhook, in Ask
   * mode): every tool but a few reads waits for the person's Allow. Absent:
   * no such chats here.
   */
  readonly outsideText?: Effect.Effect<boolean>;
  /**
   * The calling chat's agent has read someone's letter (`held`): what goes out
   * of it waits for the person's Allow (`letterAsks`). `mark` is called before
   * a letter is handed to the agent. Absent: no such marks here.
   */
  readonly letters?: {
    readonly held: Effect.Effect<boolean>;
    readonly mark: Effect.Effect<void>;
    /**
     * The chat isn't one of this computer: `chat_message` there can't take the
     * mark along, so it asks. Absent: every chat counts as this computer's.
     */
    readonly elsewhere?: (threadId: string) => Effect.Effect<boolean>;
    /**
     * The calling chat is an assistant's own conversation: the automations it
     * sets up run as the assistant, not in this chat, so they ask. Absent: no.
     */
    readonly assistantRuns?: Effect.Effect<boolean>;
  };
  /**
   * The calling chat was started on this computer at a cloud chat's request
   * (chatRequests/): it keeps a few tools that only show things to the
   * person here (GUARDED_CHAT_TOOLS); the rest — other chats, mail, sites,
   * apps, the account — are refused. Absent: no such chats here.
   */
  readonly guardedChat?: Effect.Effect<boolean>;
  /**
   * The keys of the chat's project ("On all my computers": kept in the Uno
   * vault, written into its `.env` on every computer). `refusal`: the
   * caller's assistant preset doesn't get project keys (Observer). Absent:
   * this daemon has no project sync.
   */
  readonly projectKeys?: {
    readonly refusal: Effect.Effect<string | null>;
    readonly list: (
      cwd: string,
    ) => Effect.Effect<ProjectKeysView | null, { readonly message: string }>;
    readonly load: (cwd: string) => Effect.Effect<ProjectKeysView, { readonly message: string }>;
  };
  readonly home: string;
  /** `~/.uno/apps` (absolute). */
  readonly manifestDir: string;
  /** The daemon's plugins folder (for `uno_guide("plugins")`). */
  readonly pluginsDir: string;
  /** The bridge HTTP API of this daemon, called with the caller's own token. */
  readonly bridge: (input: {
    readonly method: "GET" | "POST";
    readonly path: string;
    readonly body?: unknown;
    readonly timeoutMs?: number;
  }) => Effect.Effect<BridgeReply, UnoWorkToolError>;
  /** Tests: how long to wait for the person's app after an Allow with a client action. */
  readonly clientActionWaitMs?: number;
  readonly requestApproval: (input: {
    readonly tool: string;
    readonly title: string;
    readonly detail?: string;
    readonly sensitive: boolean;
    readonly clientAction?: ToolApprovalClientAction;
    /**
     * The person answered after the call returned `queued`: run the call
     * then (and tell the chat). Absent: the call waits for the answer.
     */
    readonly later?: (outcome: LateApprovalResult) => Effect.Effect<void>;
    /** The call as it came: what a restarted daemon runs on a late Allow. */
    readonly args?: Record<string, unknown>;
    /** Called before `queued` returns: where the person can answer. */
    readonly onQueued?: (place: ApprovalPlace) => void;
  }) => Effect.Effect<ToolApprovalOutcome>;
  /** A note from Uno Work into this chat as a new turn (late answers). Absent: none. */
  readonly tellChat?: (text: string) => Effect.Effect<void>;
  /**
   * The caller is an assistant's own conversation (its name): it hands heavy
   * or outward work to a chat it starts instead of doing it (Misha 28.10).
   */
  readonly orchestratorOnly?: Effect.Effect<{ readonly name: string } | null>;
  readonly machineApps: {
    readonly list: Effect.Effect<UnoMachineApps>;
    readonly action: (
      input: UnoMachineAppActionInput,
    ) => Effect.Effect<UnoMachineApps, { readonly message: string }>;
    /** Share an own app with people (app_share / app_unshare). Absent: not on this build. */
    readonly access?: (
      input: MachineAppAccessInput,
    ) => Effect.Effect<MachineAppAccess, { readonly message: string }>;
  };
  readonly resources: Effect.Effect<UnoComputerResources>;
  /** What fills the home disk and the caches that can be emptied (Computer → Disk). */
  readonly disk?: {
    readonly usage: Effect.Effect<UnoDiskUsage, { readonly message: string }>;
    readonly clean: (input: {
      readonly id: string;
    }) => Effect.Effect<UnoDiskCleanResult, { readonly message: string }>;
    /** Chat copies (git worktrees) Uno Work cleans by itself (worktreeCleanup/). */
    readonly chatCopies?: {
      readonly onDisk: Effect.Effect<{
        readonly worktreesDir: string;
        readonly copies: number;
        readonly bytes: number | null;
      }>;
      readonly lastReport: Effect.Effect<StorageCleanupReport | null>;
      readonly runNow: Effect.Effect<StorageCleanupReport>;
    };
  };
  readonly computerState: Effect.Effect<UnoComputerState>;
  readonly files: {
    readonly list: (input: {
      readonly path?: string;
      readonly showHidden?: boolean;
    }) => Effect.Effect<FilesListResult, { readonly message: string }>;
    readonly stat: (input: {
      readonly path: string;
    }) => Effect.Effect<FilesEntry, { readonly message: string }>;
    readonly createShare: (input: {
      readonly path: string;
      readonly access?: "view" | "comment" | "edit";
      readonly expiresInSeconds?: number | null;
    }) => Effect.Effect<FilesShare, { readonly message: string }>;
    readonly publishSite: (input: {
      readonly path: string;
      readonly slug?: string;
      readonly password?: string;
      readonly ipAllowlist?: ReadonlyArray<string>;
      readonly accessEmails?: ReadonlyArray<string>;
      readonly accessDomains?: ReadonlyArray<string>;
    }) => Effect.Effect<FilesPublishSiteResult, { readonly message: string }>;
    readonly cloudState: Effect.Effect<FilesCloudState, { readonly message: string }>;
    readonly cloudList: (input: {
      readonly bucketId: number;
      readonly prefix?: string;
    }) => Effect.Effect<FilesCloudListResult, { readonly message: string }>;
    /** Uno Drive = the bucket "drive" (see files/drive.ts). Optional: older wiring. */
    readonly driveState?: Effect.Effect<FilesDriveState, { readonly message: string }>;
    readonly driveSearch?: (input: {
      readonly query: string;
      readonly smart?: boolean;
    }) => Effect.Effect<FilesDriveFileList, { readonly message: string }>;
    readonly driveRecent?: (input: {
      readonly limit?: number;
    }) => Effect.Effect<FilesDriveFileList, { readonly message: string }>;
    readonly driveShareCreate?: (input: {
      readonly key: string;
      readonly expiresInHours?: number;
      readonly via?: "app" | "agent";
      readonly password?: string;
      readonly emails?: ReadonlyArray<string>;
      readonly domains?: ReadonlyArray<string>;
    }) => Effect.Effect<FilesDriveShare, { readonly message: string }>;
    readonly driveShareList?: Effect.Effect<FilesDriveShareList, { readonly message: string }>;
    readonly cloudCopyToCloud?: (input: {
      readonly paths: ReadonlyArray<string>;
      readonly bucketId: number;
      readonly prefix?: string;
    }) => Effect.Effect<FilesCloudTransferResult, { readonly message: string }>;
    /** Cloud → this computer; `destinationPath` must be an existing folder in the home. */
    readonly cloudCopyToComputer?: (input: {
      readonly bucketId: number;
      readonly keys: ReadonlyArray<string>;
      readonly destinationPath: string;
    }) => Effect.Effect<FilesCloudTransferResult, { readonly message: string }>;
  };
  readonly inboxPost: (post: InboxPost) => Effect.Effect<{ readonly id: string }>;
  readonly messengerNotify: (input: {
    readonly text: string;
    readonly kind: "info" | "warning" | "error";
  }) => Effect.Effect<{ readonly delivered: number }>;
  /**
   * `messenger_send`: this chat writes to the person's Telegram / Slack
   * (ConnectorNotifyService.sendToPerson). Absent: older wiring, tests.
   */
  readonly messengerSend?: (input: {
    readonly text: string;
    readonly file?: string;
    readonly buttons?: ReadonlyArray<ReadonlyArray<ButtonSpec>>;
    /** `show_card`: the card drawn natively there (`text` is its plain fallback). */
    readonly card?: PersonCard;
    readonly cardImages?: ReadonlyArray<string>;
    readonly cardFiles?: ReadonlyArray<string>;
    /** `messenger_send` `rich`: a Telegram Rich Message (Markdown or HTML). */
    readonly rich?: { readonly markdown?: string; readonly html?: string };
    /** `messenger_send` `widget`: the agent's own Telegram widget (checked). */
    readonly widget?: AgentWidgetInput;
    /** `messenger_send` `widget_update`: the last widget's new state. */
    readonly widgetUpdate?: { readonly state: string };
  }) => Effect.Effect<{
    readonly delivered: number;
    readonly via: "telegram" | "slack" | "uno-bot" | "none";
    readonly note: string | null;
    readonly drawn?: "widget" | "rich" | "poll" | "text";
  }>;
  /**
   * This turn answers the person's Telegram / Slack message (an open
   * connector reply of this chat): `show_card` "auto" draws there. Absent:
   * never.
   */
  readonly answeringMessenger?: Effect.Effect<boolean>;
  readonly openInApp: (input: {
    readonly view: "office" | "files";
    readonly path: string;
  }) => Effect.Effect<{ readonly ok: boolean; readonly error?: string }>;
  /**
   * Show an app's public address in this chat's panel as the app itself (the
   * client frames it, or offers it in a new tab) — not in the computer's own
   * browser. ok: false when no window is open.
   */
  readonly openAppInPanel: (input: {
    readonly url: string;
    readonly name: string;
  }) => Effect.Effect<{ readonly ok: boolean }>;
  /** Uno Work runs on a cloud computer (the panel's browser is the machine's). */
  readonly hostedMachine: boolean;
  /**
   * The person's Uno Work address (`https://<label>.uno4.work`) once they
   * opened it here (workAddress.ts); null — not known yet. Links to apps.
   */
  readonly workAddress?: () => string | null;
  /** This computer's environment id, so a link to its app opens it here and not on another computer. */
  readonly environmentId?: () => string | null;
  /** Uno Work is open on the person's screen right now (a panel can show things). */
  readonly personWindowOpen?: Effect.Effect<boolean>;
  /** Tests: how long open_in_panel waits for a just-registered app to start. */
  readonly appStartWaitMs?: number;
  /** Tests: how long an app tool waits for a just-registered app to appear in the list. */
  readonly appListSettleMs?: number;
  readonly account: {
    readonly cloudState: Effect.Effect<UnoCloudState>;
    readonly computePool?: Effect.Effect<UnoComputePoolState | null>;
    readonly planMax?: Effect.Effect<{
      readonly ramMb: number;
      readonly vcpu: number;
      readonly diskGb: number;
    } | null>;
    readonly resizeOptions: Effect.Effect<UnoComputerResizeOptions>;
    readonly createBox: (input: {
      readonly name: string;
      readonly ramMb?: number;
      readonly vcpu?: number;
      readonly diskGb?: number;
      readonly purpose?: "work";
      readonly temporary?: boolean;
      readonly expiresInS?: number;
    }) => Effect.Effect<UnoCloudCreateBoxResult, { readonly message: string }>;
    readonly createBoxStatus: (input: {
      readonly jobId: string;
    }) => Effect.Effect<UnoBoxCreateJobStatus, { readonly message: string }>;
    readonly deleteBox?: (input: {
      readonly boxId: number;
      readonly agentTempOnly?: boolean;
    }) => Effect.Effect<{ readonly deleted: boolean }, { readonly message: string }>;
    readonly isAgentTempBox?: (boxId: number) => Effect.Effect<boolean>;
  };
  readonly settings: Effect.Effect<ServerSettings, { readonly message: string }>;
  /**
   * The harnesses of this computer as the app sees them (installed, signed
   * in): `settings_read` says which are ready, so an assistant asked for
   * "Claude" knows whether it can start one. Absent (tests): not reported.
   */
  readonly providers?: Effect.Effect<ReadonlyArray<ServerProvider>>;
  readonly readLogTail: (input: {
    readonly app: UnoMachineApp;
    readonly lines: number;
  }) => Effect.Effect<string>;
  /**
   * The Uno console with this computer's own token (`consoleClient.ts`):
   * sites' password and forms, managed databases. Absent where there is no
   * console wiring (older tests); the tools then say the computer isn't linked.
   */
  readonly console?: {
    readonly request: (input: ConsoleRequest) => Effect.Effect<ConsoleReply, UnoWorkToolError>;
  };
  /** `report_publish`. Absent (tests, older wiring): it says reports aren't available. */
  readonly reports?: {
    /** The file by the same rule as send_file (the chat's roots, no hidden files or keys). */
    readonly resolveFile: (path: string) => Effect.Effect<ConnectorOutgoingFile>;
    readonly publish: (input: {
      readonly html: string;
      readonly slug: string;
      readonly password?: string;
      readonly people?: {
        readonly emails: ReadonlyArray<string>;
        readonly domains: ReadonlyArray<string>;
      };
      readonly fallbackSlug?: string;
    }) => Effect.Effect<FilesPublishSiteResult, { readonly message: string }>;
  };
  /**
   * The assistant whose chat calls the mail tools, with its own mail rules
   * (`mailTools.ts`, `@t3tools/shared/assistantMail`); null in the person's
   * own chats. Absent (tests, older wiring): no assistant rules.
   */
  readonly mailOwner?: Effect.Effect<MailOwner | null>;
  /**
   * Uno Spark's gateway with a Spark-only token the daemon gets from the
   * console itself (`sparkClient.ts`): mints, caches, renews on 401. Absent
   * (tests, older wiring): the spark_* tools say the computer isn't linked.
   */
  readonly spark?: {
    readonly request: (input: SparkRequest) => Effect.Effect<SparkReply, UnoWorkToolError>;
  };
  /** The person's own computers. Absent (tests, older wiring): the tools say they can't reach them. */
  readonly myComputer?: MyComputerShape;
  /**
   * Requests to start a chat on one of the person's computers
   * (`my_computer_start_chat`, chatRequests/outgoing.ts). Absent: the tools
   * say this Uno Work can't.
   */
  readonly chatRequestsOut?: Outgoing;
  /** T51: the people of the person's team projects (team/). Absent: the tools say it isn't on here. */
  readonly team?: TeamCollabShape;
  /** The calling chat is an assistant's: its name; null: the person's own chat. Absent: no assistants. */
  readonly callerAssistantName?: Effect.Effect<string | null>;
  /** Set by the gate for a call it judged by trust tier: the journal line carries it. */
  readonly callTrust?: CallTrust;
  /**
   * Pictures from the Uno gateway (`POST /v1/images/generations`) with the
   * harness key. Absent (tests, older wiring): `image_generate` says so.
   */
  readonly images?: {
    /**
     * Pictures are on for this account (the console's assistants flag).
     * Asked only when a picture is wanted. Absent: on.
     */
    readonly available?: Effect.Effect<boolean>;
    readonly generate: (input: {
      readonly prompt: string;
      readonly size?: string;
      readonly model?: string;
    }) => Effect.Effect<GeneratedImage, UnoWorkToolError>;
  };
  /**
   * The computer's built-in assistant ("Uno", the pinned Hermes chat):
   * whether its Telegram is linked and which tools are connected, and the
   * Connect Telegram window on the person's screen. Absent (tests, older
   * wiring): `assistant_connect` says the assistant isn't reachable.
   */
  readonly assistant?: {
    readonly status: Effect.Effect<AssistantConnectStatus, UnoWorkToolError>;
    /** Opens Connect Telegram in the person's window; ok: false when none is open. */
    readonly openTelegram: Effect.Effect<{ readonly ok: boolean }>;
    /**
     * The "Create your assistant's bot" card in this chat: the token of its
     * own bot from @BotFather (decision 05.10), saved into the assistant's
     * Telegram, never a file. Returns at once; the answer comes as a message.
     */
    readonly requestBotToken?: Effect.Effect<{ readonly opened: boolean }>;
    /**
     * Telegram groups of the assistant's own bot (assistant_groups): who is
     * heard in each, the people seen there, groups waiting to be added.
     * Absent (tests, older wiring): the tool says it isn't here.
     */
    readonly groups?: {
      readonly list: Effect.Effect<ManagerTelegramGroupsResult>;
      readonly set: (input: {
        readonly chatId: string;
        readonly members: ManagerTelegramGroupMembers;
        readonly userIds?: ReadonlyArray<string>;
        readonly hearAll?: boolean;
      }) => Effect.Effect<
        | { readonly ok: true; readonly result: ManagerTelegramGroupsResult }
        | { readonly ok: false; readonly error: string }
      >;
    };
  };
  /**
   * `assistant_move`: one of this computer's assistants to another computer of
   * the account (assistantMoveRemote.ts). Absent (tests, older wiring): the
   * tool says it isn't here.
   */
  readonly assistantMove?: (input: {
    readonly assistant: string | null;
    readonly to: string | null;
  }) => Effect.Effect<unknown, UnoWorkToolError>;
  /**
   * Automations of the calling chat (`automation_*`, `automations_list`),
   * bound to it. Absent (tests, older wiring): the tools say they aren't here.
   */
  readonly automations?: AutomationChatTools;
  /**
   * The person's connected tools (Google Drive, Gmail & Calendar, Notion,
   * GitHub): calls go to the console with this computer's machine token.
   * Absent where there is no console (tests, a laptop without Uno).
   */
  readonly connectors?: {
    readonly call: (input: {
      readonly provider: string;
      readonly tool: string;
      readonly arguments: Record<string, unknown>;
    }) => Effect.Effect<ConnectorCallResult, UnoWorkToolError>;
    /**
     * Apps an assistant of this computer may open (0.0.106): the calling
     * chat's assistant and the person's choice for this provider. Work
     * checks it here because the console sees one machine token for every
     * assistant of a computer. Absent = no assistant rules (allowed).
     */
    readonly access?: (input: {
      readonly provider: string;
      readonly changesThings: boolean;
    }) => Effect.Effect<{
      readonly decision: "allow" | "none" | "read-only";
      readonly assistant: string | null;
    }>;
  };
}

/** What `assistant_connect` reads about the computer's built-in assistant. */
export interface AssistantConnectStatus {
  /** Its pinned chat; null while it is still being set up. */
  readonly chat: { readonly id: string; readonly title: string } | null;
  readonly telegramLinked: boolean;
  /**
   * Which bot its Telegram uses: `own` (from @BotFather — the default since
   * 05.10), `shared` (Uno's bot, older setups; keeps working), `none`.
   */
  readonly telegramBot: "own" | "shared" | "none";
  /** The console's connectors (null: no console here, e.g. a laptop). */
  readonly tools: ReadonlyArray<{
    readonly provider: string;
    readonly name: string;
    readonly available: boolean;
    readonly connected: boolean;
  }> | null;
}

/** What `assistant_connect` did about Telegram when asked to open it. */
export type AssistantTelegramStep =
  /** The "Create your assistant's bot" card is in this chat. */
  | "token-card"
  /** Its own bot is set; the Connect Telegram window (Open @bot → Start) is open. */
  | "start-window"
  /** Its own bot is set, but no Uno Work window is open to show the Start step. */
  | "no-window";

/** Whether an `assistant_groups` call changes something (then it asks first). */
export function assistantGroupsChanges(args: Record<string, unknown>): boolean {
  return ["access", "people", "add", "remove", "hear_all"].some((key) => args[key] !== undefined);
}

const GROUP_ACCESS_WORD: Readonly<Record<ManagerTelegramGroupMembers, string>> = {
  owners: "me",
  selected: "selected",
  anyone: "everyone",
};

/** What `assistant_groups` answers: the groups in the tool's own words. */
export function assistantGroupsAnswer(view: ManagerTelegramGroupsResult) {
  const bot = view.botUsername ? `@${view.botUsername}` : "the bot";
  return {
    supported: true,
    bot: view.botUsername,
    groups: view.groups.map((group) => ({
      group: group.title ?? group.chatId,
      chatId: group.chatId,
      access: GROUP_ACCESS_WORD[group.members],
      ...(group.hearAll === true ? { hearsEverything: true } : {}),
      people: group.people.map((person) => ({
        name: person.name,
        ...(person.username !== null ? { username: `@${person.username}` } : {}),
        id: person.id,
        heard: person.allowed,
        ...(person.owner ? { owner: true } : {}),
      })),
    })),
    waiting: view.pending.map((group) => ({
      group: group.title ?? group.chatId,
      chatId: group.chatId,
    })),
    tellThePerson:
      view.groups.length === 0 && view.pending.length === 0
        ? [
            `No groups yet. Add ${bot} to a Telegram group and call it there once ("${bot} hi"): the group shows up here and you choose who it listens to.`,
          ]
        : view.pending.length > 0
          ? [
              `Waiting to be added: ${view.pending.map((group) => group.title ?? group.chatId).join(", ")}. Say who the assistant should listen to there: only you, people you pick, or everyone.`,
            ]
          : [],
    // Uno's assistant bot: calls always reach it; the rest of a group only
    // where the owner turned on "hear everything" and Telegram sends it.
    ...(view.bot === "shared"
      ? {
          hears:
            view.readsAll === true
              ? `In groups the assistant hears messages that mention ${bot} or reply to it; in groups with hear_all on, it also follows the rest of the conversation.`
              : `In groups the assistant hears only messages that mention ${bot} or reply to its messages, not its name without @. hear_all can be turned on now; it starts working once Uno's bot can read whole groups.`,
        }
      : {}),
  };
}

function strings(args: Record<string, unknown>, key: string): ReadonlyArray<string> {
  const value = args[key];
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.trim() !== "");
}

/**
 * What the agent tells the person after `assistant_connect` — the built-in
 * assistant in a minute instead of a new bot in twenty (live walkthrough
 * 05.10.2026: a Plus computer's Uno wrote "Daymate" with a BotFather token and
 * a Gmail app password while "Uno · Online" sat in the sidebar). Since the
 * evening of 05.10 the assistant talks in a bot of the person's own
 * (@BotFather), not in Uno's shared bot: that one also carries payments, the
 * course and support, and the assistant's messages got lost among them.
 */
export function assistantConnectAdvice(input: {
  readonly status: AssistantConnectStatus;
  readonly asked: "telegram" | null;
  readonly step: AssistantTelegramStep | null;
}): ReadonlyArray<string> {
  const { status } = input;
  const name = status.chat?.title?.trim() || "Uno";
  const lines: string[] = [
    `Their assistant is already on: ${name}, the pinned chat in the sidebar. It remembers, keeps a schedule (reminders, a plan every morning) and answers in Telegram, in a bot of its own. Don't build a bot or app for this.`,
  ];
  if (status.telegramLinked) {
    lines.push(`Telegram is linked: they can write to ${name} there now.`);
  } else if (input.step === "token-card") {
    lines.push(
      `A card in this chat asks for the token of ${name}'s own Telegram bot: Open @BotFather → /newbot → name it → paste the token there. Tell them so in one line, then go on setting up what they asked (schedule, what to remember) without waiting. When they paste it, this chat gets a message and the Connect Telegram window shows Open @<bot> → Start; the bot says hello there. Never ask for the token in the chat, never offer Uno's shared bot for the assistant.`,
    );
  } else if (input.step === "start-window") {
    lines.push(
      `${name}'s bot is set up and the Connect Telegram window is open on their screen: they press Open in Telegram, then Start, and the bot says hello. Say so in one line.`,
    );
  } else if (input.step === "no-window") {
    lines.push(
      `${name}'s bot is set up, but Uno Work isn't open anywhere to show the last step: tell them to open ${name} in the sidebar, then Connect, Telegram, and press Start.`,
    );
  } else {
    lines.push(
      `Telegram isn't linked yet: call assistant_connect with open: "telegram" — it puts the "Create your assistant's bot" card in this chat (their own bot from @BotFather, about a minute).`,
    );
  }
  const gmail = status.tools?.find((tool) => tool.provider === "gmail") ?? null;
  if (gmail?.connected) {
    lines.push(`Gmail & Calendar are connected: ${name} can read mail and the calendar.`);
  } else if (gmail?.available) {
    lines.push(
      `For mail: they connect Gmail & Calendar in ${name}'s settings (the gear in its chat, Apps ${name} can open). Never ask for a mail password or an app password.`,
    );
  } else {
    lines.push(
      "Reading their mail isn't available yet: say it comes later, in one line. Never ask for a mail password or an app password, never wire mail up by hand.",
    );
  }
  lines.push(
    `What they want it to do (a plan at 8:00, reminders): they tell ${name} in its chat or in Telegram, in their own words; give them that sentence to send.`,
  );
  return lines;
}

// ── Tool definition ────────────────────────────────────────────────────

export type UnoWorkGroup =
  | "computer"
  | "apps"
  | "files"
  | "chats"
  | "person"
  | "sites"
  | "databases"
  | "account"
  | "mail"
  | "my-computer"
  | "settings"
  | "docs";

export interface UnoWorkTool {
  readonly name: string;
  readonly group: UnoWorkGroup;
  readonly description: string;
  readonly inputSchema: ObjectSchema;
  /** Fixed level, or one that depends on the arguments (browser commands). */
  readonly level: UnoWorkToolLevel | ((args: Record<string, unknown>) => UnoWorkToolLevel);
  /** The approval card's line, e.g. `Show “Notes” on the internet`. */
  readonly approvalTitle?: (args: Record<string, unknown>) => string;
  readonly approvalDetail?: (args: Record<string, unknown>) => string | undefined;
  /**
   * What the person's own Uno Work does when they press Allow, before the
   * tool runs (taking a site down needs the person's session: a computer's
   * token may not delete sites).
   */
  readonly approvalClientAction?: (args: Record<string, unknown>) => ToolApprovalClientAction;
  /**
   * The tool reads its arguments itself (a forgiving validator with errors
   * that show a working call, `show_card`): only "an object" is checked here.
   */
  readonly lenientArgs?: boolean;
  /** Checked before the person is asked: no card for a call that can't work. */
  readonly prepare?: (
    deps: UnoWorkToolDeps,
    args: Record<string, unknown>,
  ) => Effect.Effect<void, UnoWorkToolError>;
  readonly run: (
    deps: UnoWorkToolDeps,
    args: Record<string, unknown>,
  ) => Effect.Effect<unknown, UnoWorkToolError>;
  /**
   * Calls on the person's own computer: judged by trust tier
   * (`myComputer/trust/`) instead of by `level` and the chat's mode. Runs
   * after `prepare`; what it says is final (Allow, refusal or run).
   */
  readonly trust?: (
    deps: UnoWorkToolDeps,
    args: Record<string, unknown>,
    context: { readonly cautious: boolean; readonly outsideText: boolean },
  ) => Effect.Effect<ComputerTrustGate, UnoWorkToolError>;
}

/** What the trust tiers say about one call on the person's computer. */
export interface ComputerTrustGate {
  readonly verdict: "run" | "ask" | "refuse";
  /** `refuse`: what the agent reads. */
  readonly message?: string | undefined;
  /** `ask`: the card's line on why. */
  readonly detail?: string | undefined;
  /** `ask`: it asks whatever the mode. */
  readonly sensitive?: boolean | undefined;
  /** `ask`: after Allow, before the call (the chat's Allow, a resume). */
  readonly onApproved?: Effect.Effect<void> | undefined;
  readonly trust: CallTrust;
}

const wantsToBeAsked = (deps: UnoWorkToolDeps, category: AsksFirstCategory) =>
  (deps.askBefore ?? Effect.succeed([])).pipe(Effect.map((list) => list.includes(category)));

export function toolLevel(tool: UnoWorkTool, args: Record<string, unknown>): UnoWorkToolLevel {
  const level = typeof tool.level === "function" ? tool.level(args) : tool.level;
  return level === "safe" && changesWhoOpens(tool.name, args) ? "change" : level;
}

// ── Helpers ────────────────────────────────────────────────────────────

const str = (args: Record<string, unknown>, key: string): string | undefined =>
  typeof args[key] === "string" ? (args[key] as string) : undefined;
const num = (args: Record<string, unknown>, key: string): number | undefined =>
  typeof args[key] === "number" ? (args[key] as number) : undefined;
/**
 * `messenger_send` buttons: a flat list; `row` on the buttons lays them out
 * in rows (then the explicit rows count, in row order).
 */
const buttonRowOf = (entry: unknown): number | null =>
  typeof entry === "object" &&
  entry !== null &&
  typeof (entry as { row?: unknown }).row === "number"
    ? (entry as { row: number }).row
    : null;
const buttonRowsFromArgs = (raw: unknown): unknown => {
  if (!Array.isArray(raw)) return raw;
  const rowOf = buttonRowOf;
  if (!raw.some((entry) => rowOf(entry) !== null)) return raw;
  const rows = new Map<number, Array<unknown>>();
  for (const entry of raw) {
    const row = rowOf(entry) ?? 0;
    rows.set(row, [...(rows.get(row) ?? []), entry]);
  }
  return [...rows.entries()].toSorted(([a], [b]) => a - b).map(([, entries]) => entries);
};

const bool = (args: Record<string, unknown>, key: string): boolean | undefined =>
  typeof args[key] === "boolean" ? (args[key] as boolean) : undefined;
const strArray = (args: Record<string, unknown>, key: string): string[] | undefined =>
  Array.isArray(args[key])
    ? (args[key] as unknown[]).filter((item): item is string => typeof item === "string")
    : undefined;

/** Clean-up targets an agent never empties: Trash holds files the person deleted. */
/** `computer_cleanup` id of the chat copies (git worktrees under `<baseDir>/worktrees`). */
const CHAT_COPIES_ID = "chat-copies";
const CLEANUP_NEVER: ReadonlySet<string> = new Set(["trash"]);

/**
 * The home disk answer, waiting up to ~20 s for the first measurement (the
 * daemon measures in the background and answers "scanning" meanwhile).
 */
const readDiskUsage = (
  usage: Effect.Effect<UnoDiskUsage, { readonly message: string }>,
): Effect.Effect<UnoDiskUsage, UnoWorkToolError> =>
  Effect.gen(function* () {
    let answer = yield* asToolError(usage);
    for (let attempt = 0; answer.scanning && attempt < 8; attempt++) {
      yield* Effect.sleep("2500 millis");
      answer = yield* asToolError(usage);
    }
    return answer;
  });

/** `~/x`, `/abs` or a path relative to the chat's folder (then home). */
export function resolveUserPath(raw: string, deps: Pick<UnoWorkToolDeps, "home" | "caller">) {
  const value = raw.trim();
  const absolute =
    value === "~"
      ? deps.home
      : value.startsWith("~/")
        ? path.join(deps.home, value.slice(2))
        : path.isAbsolute(value)
          ? path.normalize(value)
          : path.resolve(deps.caller.cwd ?? deps.home, value);
  // A sandboxed assistant's boundary holds for the daemon-side tools too.
  // Thrown (not returned): every tool resolves paths inline; the MCP runner
  // turns a thrown UnoWorkToolError into the text the model reads.
  const denial = boundaryDenial(absolute, deps.caller.boundary, deps.home);
  if (denial !== null) throw new UnoWorkToolError({ message: denial });
  return absolute;
}

/** Spell a path for a person: `~/projects/notes`. */
export function displayPath(absolute: string, home: string): string {
  if (absolute === home) return "~";
  return absolute.startsWith(`${home}${path.sep}`)
    ? `~/${absolute.slice(home.length + 1)}`
    : absolute;
}

function compactApp(app: UnoMachineApp) {
  return {
    id: app.id,
    name: app.name,
    status: app.status,
    source: app.source,
    ...(app.port !== null ? { port: app.port } : {}),
    ...(app.localUrl ? { localUrl: app.localUrl } : {}),
    ...(app.url ? { url: app.url } : {}),
    ...(app.publication ? { onInternet: app.publication } : {}),
    ...(app.loopbackOnly ? { loopbackOnly: true } : {}),
    ...(app.detail ? { detail: app.detail } : {}),
    ...(app.codeDir ? { codeDir: app.codeDir } : {}),
    ...(app.widget ? { widget: app.widget } : {}),
    ...(app.telegramBot ? { telegramBot: app.telegramBot } : {}),
    ...(app.hidden ? { hidden: true } : {}),
    canStart: app.canStart,
    canStop: app.canStop,
    ...(app.canRemove ? { canRemove: true } : {}),
  };
}

/**
 * How long an app tool waits for an app registered a moment ago to show up:
 * the list is a scan cached for a few seconds (MachineAppsService SCAN_TTL_MS).
 */
const APP_LIST_SETTLE_MS = 6_000;

/** `manifest:<id>` or `<id>` with a manifest file in ~/.uno/apps: registered, maybe not scanned yet. */
const manifestFileExists = (deps: UnoWorkToolDeps, wanted: string) => {
  const id = wanted.replace(/^manifest:/, "");
  if (!new RegExp(MANIFEST_ID_PATTERN).test(id)) return Effect.succeed(false);
  return Effect.promise(() =>
    fsp.access(manifestPath(deps, id)).then(
      () => true,
      () => false,
    ),
  );
};

const findApp = (
  deps: UnoWorkToolDeps,
  rawId: string,
  /** One more sentence for the agent when there is no such app (open_in_panel: the url way). */
  notFoundHint?: string,
) =>
  Effect.gen(function* () {
    const wanted = rawId.trim();
    const pick = (apps: ReadonlyArray<UnoMachineApp>) =>
      apps.find((entry) => entry.id === wanted) ??
      apps.find((entry) => entry.id === `manifest:${wanted}`) ??
      apps.find((entry) => entry.name.toLowerCase() === wanted.toLowerCase());
    let app = pick((yield* deps.machineApps.list).apps);
    if (!app && wanted.length > 0 && (yield* manifestFileExists(deps, wanted))) {
      // Registered a moment ago: give the scan a few seconds.
      const settle = deps.appListSettleMs ?? APP_LIST_SETTLE_MS;
      const poll = Math.min(500, Math.max(10, Math.floor(settle / 10)));
      const deadline = Date.now() + settle;
      while (!app && Date.now() < deadline) {
        yield* Effect.sleep(Duration.millis(poll));
        app = pick((yield* deps.machineApps.list).apps);
      }
    }
    if (app) return app;
    return yield* toolError(
      `No app "${wanted}" on this computer. Ids are the ones apps_list shows: "manifest:<the id you gave app_register>" (e.g. "manifest:notes"; plain "notes" works too), "docker:web", "port:3000".${notFoundHint ? ` ${notFoundHint}` : ""}`,
    );
  });

/** How long open_in_panel waits for an app Uno is about to start (it starts within ~20 s). */
export const APP_START_WAIT_MS = 30_000;
const APP_START_POLL_MS = 2_000;

/** The app once it runs, or as it is after {@link APP_START_WAIT_MS}. */
const waitForAppRunning = (deps: UnoWorkToolDeps, app: UnoMachineApp) =>
  Effect.gen(function* () {
    let current = app;
    const wait = deps.appStartWaitMs ?? APP_START_WAIT_MS;
    const poll = Math.min(APP_START_POLL_MS, Math.max(10, Math.floor(wait / 10)));
    const deadline = Date.now() + wait;
    while (current.status !== "running" && Date.now() < deadline) {
      yield* Effect.sleep(Duration.millis(poll));
      const apps = yield* deps.machineApps.list;
      current = apps.apps.find((entry) => entry.id === app.id) ?? current;
    }
    return current;
  });

const PUBLISH_HTTPS_PENDING_NOTE =
  "This is the plain http address. The https one usually appears within a minute: check apps_list, and give webhooks only the https address.";

const appAction = (
  deps: UnoWorkToolDeps,
  args: Record<string, unknown>,
  action: UnoMachineAppActionInput["action"],
) =>
  Effect.gen(function* () {
    const app = yield* findApp(deps, str(args, "appId") ?? "");
    const result = yield* asToolError(
      deps.machineApps.action({
        appId: app.id,
        action,
        ...(action === "remove" && bool(args, "deleteCode") ? { deleteCode: true } : {}),
      }),
    );
    const after = result.apps.find((entry) => entry.id === app.id);
    return {
      ok: true,
      app: after ? compactApp(after) : { id: app.id, removed: action === "remove" },
      ...(action === "publish" && result.publishBlockedReason
        ? { note: result.publishBlockedReason }
        : action === "publish" && after?.publication?.url?.startsWith("http:")
          ? { note: PUBLISH_HTTPS_PENDING_NOTE }
          : {}),
    };
  });

const appIdLabel = (args: Record<string, unknown>) => str(args, "appId") ?? "an app";

const APP_SHARE_UNAVAILABLE =
  "Sharing apps needs a newer Uno Work. Tell the person; meanwhile app_show_on_internet gives a public address if the app has its own login.";

const shareView = (a: MachineAppAccess) => ({
  app: { id: a.appId, name: a.name, port: a.port },
  url: a.url,
  access: a.access,
  sharedWith: a.people.map((p) => p.email || p.username),
  ...(a.note ? { note: a.note } : {}),
  ...(a.url === null && a.access !== ""
    ? {
        urlNote:
          "The https address is coming up; it works within a minute. Check again with app_share without email.",
      }
    : {}),
});

/**
 * The id Uno knows the app by: the one the minute report sends
 * (economy/economyReport.ts — a manifest's own id, else the scan's key, ≤ 64).
 */
export const reportedAppId = (id: string): string =>
  (id.startsWith("manifest:") ? id.slice("manifest:".length) : id).slice(0, REPORT_APP_ID_MAX);

/**
 * Calls of otherwise `safe` tools that change who can open something: a
 * `change`. They run at once, like the rest of what the person asked for
 * (22.12); a chat in Ask mode asks, an Observer doesn't get them.
 */
export function changesWhoOpens(tool: string, args: Record<string, unknown>): boolean {
  switch (tool) {
    case "app_share":
      return appShareWho(args) !== null;
    case "site_set_access":
      return Object.keys(args).some((key) => key !== "slug");
    case "site_set_password":
      return bool(args, "remove") === true || bool(args, "replacePeople") === true;
    case "site_publish":
    case "report_publish":
      return Array.isArray(args["emails"]) || Array.isArray(args["domains"]);
    default:
      return false;
  }
}

/** Who `app_share` lets in: an address, or a whole company as "@acme.com" (as the console lists it). */
export function appShareWho(args: Record<string, unknown>): string | null {
  const domain = (str(args, "domain") ?? "").trim().replace(/^@/, "");
  if (domain !== "") return `@${domain}`;
  return (str(args, "email") ?? "").trim() || null;
}

/** Tools whose calls only sometimes change access: neither read-only nor destructive for MCP clients. */
const READS_OR_CHANGES_ACCESS: ReadonlySet<string> = new Set([
  "app_share",
  "site_set_access",
  "site_set_password",
]);

/** Commands and file writes of a chat whose project is on the person's own computer. */
const WORKSPACE_CHANGES: ReadonlySet<string> = new Set([
  "workspace_bash",
  "workspace_write",
  "workspace_edit",
]);

/** app_share / app_unshare: the control plane's list of people for one app. */
const appAccessTool = (
  deps: UnoWorkToolDeps,
  args: Record<string, unknown>,
  op: "share" | "unshare",
) =>
  Effect.gen(function* () {
    const access = deps.machineApps.access;
    if (!access) return yield* toolError(APP_SHARE_UNAVAILABLE);
    const app = yield* findApp(deps, str(args, "appId") ?? "");
    if (app.port === null) {
      return yield* toolError(`${app.name} has no web port, so there is no page to share.`);
    }
    const appId = reportedAppId(app.id);
    if (str(args, "domain")?.trim() && str(args, "email")?.trim()) {
      return yield* toolError("Pass an email or a domain, not both.");
    }
    const email = appShareWho(args) ?? "";
    if (op === "share" && email === "") {
      return shareView(yield* asToolError(access({ appId, op: "list" })));
    }
    if (op === "share") {
      return {
        ok: true,
        ...shareView(yield* asToolError(access({ appId, op: "share", login: email }))),
      };
    }
    const current = yield* asToolError(access({ appId, op: "list" }));
    const wanted = email.toLowerCase();
    const person = current.people.find(
      (p) => p.email.toLowerCase() === wanted || p.username.toLowerCase() === wanted,
    );
    if (!person) {
      return yield* toolError(
        `${app.name} isn't shared with ${email}. Shared with: ${
          current.people.map((p) => p.email || p.username).join(", ") || "nobody"
        }.`,
      );
    }
    return {
      ok: true,
      ...shareView(yield* asToolError(access({ appId, op: "unshare", userId: person.userId }))),
    };
  });

const MANIFEST_ID_PATTERN = "^[a-z0-9][a-z0-9_-]{0,63}$";

/** "Plan limits" → "plan-limits": an app id from its name. */
export function appIdFromName(name: string): string {
  return name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/, "");
}

const manifestPath = (deps: UnoWorkToolDeps, id: string) =>
  path.join(deps.manifestDir, `${id}.json`);

const readManifestRecord = (deps: UnoWorkToolDeps, id: string) =>
  Effect.tryPromise({
    try: async () => JSON.parse(await fsp.readFile(manifestPath(deps, id), "utf8")) as unknown,
    catch: () =>
      toolError(
        `No registered app "${id}" (no ${displayManifestDir(manifestPath(deps, id), deps.home)}). Register it with app_register first.`,
      ),
  }).pipe(
    Effect.flatMap((raw) =>
      typeof raw === "object" && raw !== null && !Array.isArray(raw)
        ? Effect.succeed(raw as Record<string, unknown>)
        : Effect.fail(toolError(`The manifest of "${id}" is not a JSON object.`)),
    ),
  );

/**
 * What to do and say after registering a bot whose token isn't in `.env`:
 * Home calls that state "Waiting for token", and so must the agent.
 */
export const BOT_WAITING_FOR_TOKEN_NEXT =
  'Its token is not in .env yet, so it is not running: Home shows it as "Waiting for token". Ask for the token with request_secret. When you tell the person, say the bot is on Home and waiting for its token — don\'t say it is running.';

/** After registering a bot whose token is in: there is no page to open. */
export const BOT_STARTING_NEXT =
  "Uno starts it within ~20 seconds; check with apps_list / app_logs. A bot has no page for the panel: tell the person it is on Home and give them its Open in Telegram link.";

const writeManifestRecord = (deps: UnoWorkToolDeps, id: string, record: Record<string, unknown>) =>
  Effect.gen(function* () {
    const checked = validateManifest(id, record, {
      home: deps.home,
      manifestDir: deps.manifestDir,
    });
    if (!checked.ok) {
      return yield* toolError(`The app manifest ${checked.reason}.`);
    }
    const target = manifestPath(deps, id);
    yield* Effect.tryPromise({
      try: async () => {
        await fsp.mkdir(deps.manifestDir, { recursive: true });
        const temp = `${target}.${process.pid}.tmp`;
        await fsp.writeFile(temp, `${JSON.stringify(record, null, 2)}\n`, "utf8");
        await fsp.rename(temp, target);
      },
      catch: (cause) =>
        toolError(`Could not write ${target}: ${cause instanceof Error ? cause.message : cause}`),
    });
    return {
      manifest: checked.manifest,
      file: displayManifestDir(target, deps.home),
    };
  });

function accountAccess(settings: ServerSettings) {
  const linked = settings.uno.apiKey.trim().length > 0;
  const level = clampUnoAgentAccessLevel(settings.uno.agentAccess);
  return { linked, level };
}

/** How long computer_create waits for the console's yes or no: 40 looks, 20 s. */
const LAUNCH_LOOKS = 40;
const LAUNCH_LOOK_MS = 500;

/** Whether the console took the computer: it did, it refused, or it hasn't said yet. */
function launchOutcome(
  deps: UnoWorkToolDeps,
  jobId: string,
): Effect.Effect<
  | { readonly state: "created" | "pending" }
  | { readonly state: "refused"; readonly message: string }
> {
  return Effect.gen(function* () {
    for (let look = 0; look < LAUNCH_LOOKS; look += 1) {
      const job = yield* deps.account
        .createBoxStatus({ jobId })
        .pipe(Effect.orElseSucceed(() => null));
      if (job?.boxId != null) return { state: "created" as const };
      if (job?.state === "failed") {
        return {
          state: "refused" as const,
          message: job.message ?? "Uno could not create the computer.",
        };
      }
      yield* Effect.sleep(Duration.millis(LAUNCH_LOOK_MS));
    }
    return { state: "pending" as const };
  });
}

const ACCESS_OFF_MESSAGE =
  "The person turned agent access to their Uno account off (Settings → Uno account → Agent access). Tell them what you wanted to look up; don't try other ways.";

const openTargetSchema: ObjectSchema = {
  type: "object",
  description:
    'Where "Open" on the notification leads. Default: this chat. Give exactly one of file, appId or url.',
  properties: {
    file: {
      type: "string",
      description: "A file inside the home folder, e.g. ~/Documents/report.docx.",
    },
    appId: {
      type: "string",
      description: 'A registered app id, e.g. "notes".',
    },
    appPath: {
      type: "string",
      description: 'A path inside that app, e.g. "/orders".',
    },
    url: { type: "string", description: "An https:// address." },
  },
  additionalProperties: false,
};

function openTargetFrom(raw: unknown, deps: UnoWorkToolDeps): InboxOpenTarget {
  const fallback: InboxOpenTarget = {
    kind: "thread",
    threadId: deps.caller.threadId,
  };
  if (typeof raw !== "object" || raw === null) return fallback;
  const record = raw as Record<string, unknown>;
  if (typeof record.file === "string" && record.file.trim()) {
    return { kind: "file", path: resolveUserPath(record.file, deps) };
  }
  if (typeof record.appId === "string" && record.appId.trim()) {
    return {
      kind: "app",
      appId: record.appId.replace(/^manifest:/, "").trim(),
      path:
        typeof record.appPath === "string" && record.appPath.startsWith("/")
          ? record.appPath
          : null,
    };
  }
  if (typeof record.url === "string" && /^https?:\/\//i.test(record.url.trim())) {
    return { kind: "url", url: record.url.trim() };
  }
  return fallback;
}

/**
 * On first use the machine's browser is installed and started inside the
 * command (serverBrowser.ts: SERVER_BROWSER_SETUP_WAIT_MS + READY_RETRY_MS):
 * the bridge call must outlive that, or the agent sees a timeout instead.
 */
const BROWSER_FIRST_USE_MS = 45_000 + 20_000;

/** Bridge replies: 2xx → body; anything else → the reason from the body. */
const bridgeOk = (reply: BridgeReply): Effect.Effect<unknown, UnoWorkToolError> => {
  if (reply.status >= 200 && reply.status < 300) return Effect.succeed(reply.body);
  const body = reply.body;
  const reason =
    typeof body === "string"
      ? body
      : typeof body === "object" && body !== null
        ? String(
            (body as { message?: unknown }).message ??
              (body as { error?: unknown }).error ??
              JSON.stringify(body),
          )
        : `HTTP ${reply.status}`;
  return Effect.fail(toolError(`${reason} (HTTP ${reply.status})`));
};

function isLocalAddress(value: string): boolean {
  try {
    const host = new URL(value).hostname;
    return host === "localhost" || host === "127.0.0.1" || host === "0.0.0.0" || host === "[::1]";
  } catch {
    return false;
  }
}

export function isCompleteHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && parsed.hostname !== "";
  } catch {
    return false;
  }
}

function joinUrlPath(base: string, extra: string | undefined): string {
  if (!extra) return base;
  try {
    const url = new URL(base);
    const [pathname = "", search = ""] = extra.split("?", 2);
    url.pathname = `${url.pathname.replace(/\/+$/, "")}/${pathname.replace(/^\/+/, "")}`;
    if (search) url.search = search;
    return url.toString();
  } catch {
    return base;
  }
}

/**
 * An app's page on its port: `path` is a path on the port, not under the
 * page the app opens at — an app registered with `path: "/widget"` and asked
 * for "/widget" is `localhost:8471/widget` (P16 opened `/widget/widget`, 404).
 */
export function appLocalAddress(
  app: Pick<UnoMachineApp, "port" | "localUrl">,
  extra: string | undefined,
): string | null {
  if (app.port === null) return app.localUrl;
  const root = `http://localhost:${app.port}`;
  const wanted = extra?.trim();
  if (!wanted) return app.localUrl ?? `${root}/`;
  return `${root}${wanted.startsWith("/") ? wanted : `/${wanted}`}`;
}

/**
 * The page a registered app opens at (its manifest `path`) when the scan
 * hasn't given it a `localUrl` yet (not running, or GET / didn't answer);
 * undefined — the port's root.
 */
const manifestOpenPath = (deps: UnoWorkToolDeps, app: UnoMachineApp) =>
  app.source !== "manifest" || app.localUrl !== null
    ? Effect.succeed(undefined)
    : readManifestRecord(deps, app.id.replace(/^manifest:/, "")).pipe(
        Effect.map((record) =>
          typeof record.path === "string" && record.path.startsWith("/") ? record.path : undefined,
        ),
        Effect.orElseSucceed(() => undefined),
      );

/** The link that opens an app inside the person's Uno Work (cloud computers); null — not known yet. */
function appLinkFor(deps: UnoWorkToolDeps, app: Pick<UnoMachineApp, "id">): string | null {
  if (!deps.hostedMachine) return null;
  const address = deps.workAddress?.() ?? null;
  return address ? workAppLink(address, app.id, deps.environmentId?.() ?? null) : null;
}

/** What to tell the person when their Uno Work isn't open to show the app. */
function appNotShownNote(name: string, link: string | null, widget: boolean): string {
  const where = `${name} is in their Apps${widget ? " and its widget is on their Home" : ""}`;
  return link
    ? `Uno Work isn't open on the person's screen right now, so nothing was shown. ${where}. Give them this link — it opens ${name} inside their Uno Work: ${link}`
    : `Uno Work isn't open on the person's screen right now, so nothing was shown. ${where}: tell them to open Uno Work and click ${name} in Apps & sites. Don't ask them for any address.`;
}

const threadPath = (raw: string | undefined) => {
  const id = (raw ?? "").trim();
  return /^[A-Za-z0-9:_-]{1,200}$/.test(id) ? encodeURIComponent(id) : null;
};

// ── Console (sites, databases) ─────────────────────────────────────────

const NOT_LINKED_MESSAGE =
  "This computer isn't connected to an Uno account, so sites and databases can't be changed from here. Tell the person to sign in to Uno in Settings, Uno account.";

/**
 * A console answer → its body, or a sentence the model can act on. The
 * machine's token may predate a right (it is refreshed when the person opens
 * Uno Work from the console) or the person may have switched it off.
 */
const consoleOk = (
  reply: ConsoleReply,
  what: string,
): Effect.Effect<Record<string, unknown>, UnoWorkToolError> => {
  const body = reply.body;
  if (reply.status >= 200 && reply.status < 300) {
    return Effect.succeed(
      typeof body === "object" && body !== null && !Array.isArray(body)
        ? (body as Record<string, unknown>)
        : { value: body },
    );
  }
  const record =
    typeof body === "object" && body !== null ? (body as Record<string, unknown>) : undefined;
  const code = typeof record?.error === "string" ? record.error : "";
  const detail =
    typeof record?.message === "string"
      ? record.message
      : typeof record?.detail === "string"
        ? record.detail
        : typeof body === "string"
          ? body.slice(0, 300)
          : "";
  switch (true) {
    case reply.status === 401:
      return Effect.fail(toolError(NOT_LINKED_MESSAGE));
    case code === "WORK_MACHINE_SCOPE_DISABLED" || code === "INSUFFICIENT_SCOPE":
      return Effect.fail(
        toolError(
          `This computer isn't allowed to ${what} yet. Its access to the Uno account is refreshed when the person opens Uno Work from the Uno console; creating databases also needs "Create computers" on in Settings, Computer access. Tell the person exactly that; don't try another way.`,
        ),
      );
    case code === "MACHINE_CREATE_LIMIT":
      return Effect.fail(
        toolError(
          "This computer already created as many computers and databases today as it may. Tell the person; they can create more from the Uno console.",
        ),
      );
    case reply.status === 403 || reply.status === 404:
      return Effect.fail(
        toolError(
          `Couldn't ${what}: it isn't on this Uno account${detail ? ` (${detail})` : ""}. List what exists first.`,
        ),
      );
  }
  return Effect.fail(toolError(`Couldn't ${what}: ${detail || code || `HTTP ${reply.status}`}.`));
};

/** The console's `{"error": CODE}` of an answer; "" when none. */
const consoleErrorCode = (body: unknown): string =>
  typeof body === "object" &&
  body !== null &&
  typeof (body as { error?: unknown }).error === "string"
    ? (body as { error: string }).error
    : "";

const callConsole = (
  deps: UnoWorkToolDeps,
  request: ConsoleRequest,
  what: string,
): Effect.Effect<Record<string, unknown>, UnoWorkToolError> =>
  deps.console
    ? deps.console.request(request).pipe(Effect.flatMap((reply) => consoleOk(reply, what)))
    : Effect.fail(toolError(NOT_LINKED_MESSAGE));

/** Reads of the account (databases) follow Settings → Uno account → Agent access. */
const requireAccountAccess = (deps: UnoWorkToolDeps) =>
  Effect.gen(function* () {
    const settings = yield* asToolError(deps.settings);
    if (clampUnoAgentAccessLevel(settings.uno.agentAccess) === "off") {
      return yield* toolError(ACCESS_OFF_MESSAGE);
    }
  });

/** How long site_unpublish waits for the person's app to take the site down after Allow. */
/**
 * Goes with a publish result that left files out. The validator of 0.0.106
 * saw the agent offer "we can rename them so they don't look like keys".
 */
const SITE_SKIPPED_NOTE =
  "The files in `skipped` stayed on this computer and are not on the site. Tell the person in one line which ones stayed. Don't offer any way to publish a key or secret file.";
const SITE_UNPUBLISH_WAIT_MS = 12_000;
const SITE_UNPUBLISH_POLL_MS = 1_500;

const NO_PICTURES_MESSAGE =
  "Pictures aren't switched on for this Uno account yet. Tell the person in one line; don't try another way.";

const SITE_SLUG_PATTERN = "^[a-z0-9][a-z0-9-]{0,62}$";
const siteSlugArg = {
  type: "string" as const,
  pattern: SITE_SLUG_PATTERN,
  description: "The site's name (slug) from sites_list, e.g. q3-report-7f2a.",
};
const sitePath = (slug: string, rest = "") => `/api/v1/deploys/${encodeURIComponent(slug)}${rest}`;
// The production address `<slug>.uno4.me` when the answer has no url of its
// own (sites_list reads hosting's — see sites/workSites.ts).
const siteUrl = (slug: string) => liveSiteUrl(undefined, slug);
/** Where the person sees every form entry of a site: its Forms tab in the console. */
const siteEntriesUrl = (slug: string) =>
  `https://console.uno.place/sites/${encodeURIComponent(slug)}?tab=forms`;

/** The site is on the person's account right now (the console's list, this computer's token). */
const siteIsListed = (
  deps: UnoWorkToolDeps,
  slug: string,
): Effect.Effect<boolean, UnoWorkToolError> =>
  callConsole(deps, { method: "GET", path: WORK_SITES_PATH }, "list the sites").pipe(
    Effect.map((body) =>
      parseWorkSites(body, { withReports: true }).sites.some((site) => site.slug === slug),
    ),
  );

/** site_open_link: at most 30 days, what hosting takes. */
const SITE_OPEN_LINK_MAX_HOURS = 720;
const REPORTS_LISTED = 10;
const REPORTS_SUGGESTED = 5;

const tryFile = <A>(read: () => Promise<A>): Effect.Effect<A, UnoWorkToolError> =>
  Effect.tryPromise({
    try: read,
    catch: () => toolError("Couldn't read this file."),
  });

/** A link that opens a protected site without its password. */
const openSiteLink = (
  deps: UnoWorkToolDeps,
  slug: string,
  ttlSeconds: number,
): Effect.Effect<{ readonly url: string; readonly expiresAtMs: number | null }, UnoWorkToolError> =>
  Effect.gen(function* () {
    if (!deps.console) return yield* toolError(NOT_LINKED_MESSAGE);
    const reply = yield* deps.console.request({
      method: "POST",
      path: siteOpenLinkPath(slug),
      body: { ttl_seconds: ttlSeconds },
    });
    if (reply.status === 404) {
      // Saves a step: the person's "link expired" rarely comes with the name.
      const latest = (yield* Effect.promise(() => readReports(deps.home)))
        .slice(-REPORTS_SUGGESTED)
        .toReversed()
        .map((report) => `${report.slug} (${report.title})`);
      return yield* toolError(
        `There is no site “${slug}” on this account (see sites_list).${
          latest.length > 0 ? ` Latest reports: ${latest.join(", ")}.` : ""
        }`,
      );
    }
    if (consoleErrorCode(reply.body) === "PEOPLE_ACCESS_ON") {
      return yield* toolError(`${PEOPLE_NO_LINK_MESSAGE} ${siteUrl(slug)}`);
    }
    if (reply.status === 409) {
      return yield* toolError(
        `Site “${slug}” has no password, so it needs no link: anyone can open ${siteUrl(slug)}.`,
      );
    }
    const body = yield* consoleOk(reply, `make a link to site “${slug}”`);
    const link = parseSiteOpenLink(body);
    if (link === null) return yield* toolError("Uno Hosting didn't give a link. Try again.");
    return link;
  });

/** Long enough to load the page once; the site's own cookie keeps it open after. */
const OWN_SITE_PANEL_LINK_TTL_SECONDS = 10 * 60;

/**
 * The panel has its own cookies, without the person's Uno sign-in, so their
 * own protected site would ask for its password there. Such a site (or a
 * report) opens by a fresh key link instead. Null: not the person's protected
 * site, or no link (an older console, no console) — the address as it is.
 */
const ownSitePanelLink = (
  deps: UnoWorkToolDeps,
  url: string,
): Effect.Effect<
  | { readonly url: string; readonly frontPageOnly: boolean; readonly people?: undefined }
  | { readonly people: true }
  | null
> =>
  Effect.gen(function* () {
    const slug = siteSlugOfUrl(url);
    if (slug === null || !deps.console) return null;
    const body = yield* callConsole(
      deps,
      { method: "GET", path: WORK_SITES_PATH },
      "list the sites",
    );
    const site = parseWorkSites(body, { withReports: true }).sites.find((s) => s.slug === slug);
    // A site for listed people takes no key link (hosting refuses one): its
    // plain address, where the person signs in like everyone on the list.
    if (site?.access?.mode === "people") return { people: true as const };
    if (!site?.hasPassword) return null;
    const link = yield* openSiteLink(deps, slug, OWN_SITE_PANEL_LINK_TTL_SECONDS);
    const asked = new URL(url);
    // The key link lands on the front page.
    return { url: link.url, frontPageOnly: asked.pathname !== "/" || asked.search !== "" };
  }).pipe(Effect.orElseSucceed(() => null));

const linkExpiry = (expiresAtMs: number | null): string | null =>
  expiresAtMs === null ? null : new Date(expiresAtMs).toISOString();

/** How a site that just got a password opens: by the link, or by the password. */
interface SiteAccess {
  readonly openUrl?: string;
  readonly expiresAt?: string | null;
  readonly note?: string;
  readonly password?: string;
  readonly passwordNote?: string;
}

/** report_publish of a report that hosting keeps for a list of people. */
/** How many dead reports one publish asks hosting about before it takes a new slug. */
const DEAD_REPORT_PROBES = 3;

/**
 * `pickReportSlug` with hosting asked about any dead report's slug first
 * (review 18.12): a report shared later (site_set_access) is unknown to this
 * computer's list, and its slug must never go to another report — the new
 * one would inherit its people. Hosting says "people": the entry is marked
 * (it counts toward the cap) and another slug is tried; hosting didn't
 * answer: the dead slug isn't reused. Returns the list as it is now.
 */
const pickCheckedReportSlug = (
  deps: UnoWorkToolDeps,
  entries: ReadonlyArray<ReportEntry>,
  input: { readonly threadId: string; readonly source: string; readonly nowMs: number },
): Effect.Effect<{
  readonly slug: string;
  readonly fallbackSlug: string | undefined;
  readonly updating: boolean;
  readonly entries: ReadonlyArray<ReportEntry>;
}> =>
  Effect.gen(function* () {
    let current = entries;
    const skip = new Set<string>();
    for (let tries = 0; tries < DEAD_REPORT_PROBES; tries += 1) {
      const pick = pickReportSlug(current, input, newReportSlug, skip);
      if (pick.updating || pick.dead === undefined) return { ...pick, entries: current };
      const probe = yield* probeSiteAccess(deps, pick.dead);
      if (probe.kind === "site" && probe.view.mode === "people") {
        const view = probe.view;
        current = yield* Effect.promise(() => markReportPeople(deps.home, pick.dead!, view));
        skip.add(pick.dead);
        continue;
      }
      if (probe.kind === "unknown") break;
      return { ...pick, entries: current };
    }
    // Not checked: a new slug, nothing to fall back on.
    return { slug: newReportSlug(), fallbackSlug: undefined, updating: false, entries: current };
  });

const PEOPLE_REPORT_KEPT_NOTE =
  "Updated at the same address; it still opens only for its list of people (as Uno says now), so there is no key link.";

/** Goes with a key link: the agent must not put a site's password into a chat. */
const OPEN_LINK_NOTE =
  "Give the person openUrl: it opens the site at once, nobody types a password. Don't write the password in the chat.";

/** `openUrl` for a site that just got a password; without one, the result as it was. */
const withOpenLink = <A extends { readonly slug: string }>(
  deps: UnoWorkToolDeps,
  site: A,
  password: string,
): Effect.Effect<A & SiteAccess> =>
  openSiteLink(deps, site.slug, SITE_OPEN_LINK_TTL_SECONDS).pipe(
    Effect.map(
      (link): SiteAccess => ({
        openUrl: link.url,
        expiresAt: linkExpiry(link.expiresAtMs),
        note: OPEN_LINK_NOTE,
      }),
    ),
    // No link (an older console): the person still needs a way in.
    Effect.orElseSucceed(
      (): SiteAccess => ({
        password,
        passwordNote: "Tell the person this password; visitors type it to open the site.",
      }),
    ),
    Effect.map((access) => ({ ...site, ...access })),
  );

/** A password a person can read out: `maple-river-4821-cloud`. */
const PASSWORD_WORDS = [
  "maple",
  "river",
  "cloud",
  "amber",
  "cedar",
  "delta",
  "ember",
  "fjord",
  "grove",
  "harbor",
  "iris",
  "juniper",
  "koala",
  "lumen",
  "meadow",
  "nectar",
  "orbit",
  "pebble",
  "quartz",
  "raven",
  "sierra",
  "tulip",
  "umber",
  "velvet",
  "willow",
  "yonder",
  "zephyr",
  "comet",
  "lotus",
  "prairie",
];
export function readablePassword(random: (max: number) => number = randomInt): string {
  const word = () => PASSWORD_WORDS[random(PASSWORD_WORDS.length)]!;
  const digits = String(1000 + random(9000));
  return `${word()}-${word()}-${digits}-${word()}`;
}

/** What the forms tools show: where answers go, never tokens. */
function formsDelivery(view: Record<string, unknown>) {
  const email = view.email as { to?: unknown; confirmed?: unknown } | undefined;
  const telegram = view.telegram as { chat_id?: unknown; via?: unknown } | undefined;
  const webhook = view.webhook as { url?: unknown } | undefined;
  return {
    formAction: "/__forms",
    email: email ? { to: email.to, confirmed: email.confirmed === true } : null,
    telegram: telegram ? { connected: true, via: telegram.via ?? "uno_bot" } : null,
    webhook: webhook ? { url: webhook.url } : null,
  };
}

function compactDatabase(raw: Record<string, unknown>) {
  return {
    id: raw.id,
    name: raw.name,
    engine: raw.engine,
    version: raw.version ?? null,
    status: raw.status,
    ramMb: raw.ram_mb ?? null,
    diskGb: raw.disk_gb ?? null,
    createdAt: raw.created_at ?? null,
  };
}

/** Where db_connection writes: the chat's folder (or inside it) — never outside. */
function envTarget(deps: UnoWorkToolDeps, args: Record<string, unknown>) {
  const requested = str(args, "cwd") ?? deps.caller.cwd ?? deps.home;
  const target = resolveSecretTargetDirectory({
    threadCwd: deps.caller.cwd,
    requestedCwd: resolveUserPath(requested, deps),
  });
  return target;
}

const writeEnvVar = (input: {
  readonly folder: string;
  readonly file: string;
  readonly name: string;
  readonly value: string;
}) =>
  Effect.tryPromise({
    try: async () => {
      const target = path.join(input.folder, input.file);
      await fsp.mkdir(input.folder, { recursive: true });
      const current = await fsp.readFile(target, "utf8").catch(() => "");
      await fsp.writeFile(target, upsertEnvContent(current, input.name, input.value), {
        encoding: "utf8",
        mode: 0o600,
      });
      await fsp.chmod(target, 0o600);
      return target;
    },
    catch: (cause) =>
      toolError(
        `Could not write ${input.file}: ${cause instanceof Error ? cause.message : String(cause)}`,
      ),
  });

// ── The tools ──────────────────────────────────────────────────────────

const noArgs: ObjectSchema = {
  type: "object",
  properties: {},
  additionalProperties: false,
};
const appIdArg = {
  type: "string" as const,
  description:
    'The app: its id from apps_list ("manifest:notes", "docker:web", "port:3000") or, for apps you registered, just "notes".',
  minLength: 1,
  maxLength: 200,
};

/** `computerId` names some computer other than this one (resolved by the bridge). */
export const UNO_WORK_TOOLS: ReadonlyArray<UnoWorkTool> = [
  // This computer
  {
    name: "computer_status",
    group: "computer",
    description:
      "Where you are: this computer's name and system, whether it is an Uno cloud computer (and its address, size, plan boost), whether it sleeps when idle (sleep — check it before saying an app or bot runs 24/7), CPU/memory/disk use, the biggest things running, how many apps it has, and where the home folder, apps folder and SDK are. Call it first when you need to know the environment.",
    inputSchema: noArgs,
    level: "safe",
    run: (deps) =>
      Effect.gen(function* () {
        const [resources, apps, computer] = yield* Effect.all(
          [
            deps.resources,
            deps.machineApps.list,
            deps.computerState.pipe(
              Effect.timeoutOption("4 seconds"),
              Effect.map((option) => (option._tag === "Some" ? option.value : null)),
            ),
          ],
          { concurrency: "unbounded" },
        );
        const box = computer?.own ? computer.box : null;
        return {
          hostname: os.hostname(),
          platform: resources.platform,
          home: deps.home,
          chatFolder: deps.caller.cwd ? displayPath(deps.caller.cwd, deps.home) : null,
          appsFolder: displayManifestDir(deps.manifestDir, deps.home),
          sdkFolder: "~/.uno/sdk",
          unoCloudComputer: box
            ? {
                id: box.id,
                name: box.name,
                status: box.status,
                address: box.address,
                ramMb: box.ramMb,
                vcpu: box.vcpu,
                diskGb: box.diskGb,
                ...(box.boost
                  ? {
                      boostHoursLeft: box.boost.hoursLeft,
                      boostActive: box.boost.state,
                    }
                  : {}),
              }
            : null,
          linkedToUnoAccount: computer?.linked ?? null,
          // Before promising "24/7": does this computer (and its apps) sleep?
          sleep: computerSleepInfo(box?.economy),
          cpu: { count: resources.cpuCount, usedPct: resources.cpuPct, load1: resources.load1 },
          memoryMb: {
            total: resources.memory.totalMb,
            used: resources.memory.usedMb,
            available: resources.memory.availableMb,
            swapTotal: resources.memory.swapTotalMb,
            swapUsed: resources.memory.swapUsedMb,
          },
          disks: resources.volumes.map((volume) => ({
            mount: volume.mount,
            totalGb: volume.totalGb,
            freeGb: volume.freeGb,
            usedPct: diskUsedPct(volume),
          })),
          topUsers: resources.groups
            .toSorted((a, b) => b.memMb - a.memMb)
            .slice(0, 6)
            .map((group) => ({
              name: group.name,
              kind: group.kind,
              cpuPct: Math.round(group.cpuPct),
              memMb: Math.round(group.memMb),
            })),
          apps: {
            total: apps.apps.length,
            running: apps.apps.filter((app) => app.status === "running").length,
          },
          ...(apps.publishBlockedReason
            ? { showOnInternetUnavailable: apps.publishBlockedReason }
            : {}),
          notes: [
            ...resourceWarnings({ memory: resources.memory, volumes: resources.volumes }),
            ...resources.notes,
          ],
        };
      }),
  },
  {
    name: "computer_cleanup",
    group: "computer",
    description:
      "Free disk space on this computer. Without apply: what fills the home folder (biggest folders) and the caches that can be emptied safely, with sizes — npm/Bun/pip/uv/Yarn/Go caches, old logs, unused Docker images and build cache; they refill themselves when needed — plus the chat copies (git worktrees, id chat-copies) and what their automatic cleanup did last. With apply: empties those caches (or only the ids you name), runs the chat-copy cleanup now (idle Done, archived and deleted chats; uncommitted changes are saved and come back on the chat's next message) and says how much was freed. The person's files and Trash are never touched: big files they keep belong in Uno Drive (drive_save), and deleting their files needs their yes. Use it when computer_status warns the disk is almost full, and before big installs, builds, docker images or downloads.",
    inputSchema: {
      type: "object",
      properties: {
        apply: { type: "boolean", description: "Empty the caches. Default false: only look." },
        only: {
          type: "array",
          items: { type: "string", minLength: 1, maxLength: 64 },
          maxItems: 20,
          description: 'Clean only these ids from the look answer, e.g. ["go-cache"].',
        },
      },
      additionalProperties: false,
    },
    level: (args) => (bool(args, "apply") === true ? "change" : "safe"),
    approvalTitle: () => "Empty build and package caches, clean old chat copies",
    run: (deps, args) =>
      Effect.gen(function* () {
        const disk = deps.disk;
        if (!disk)
          return yield* toolError("Disk clean-up isn't available in this Uno Work version.");
        const usage = yield* readDiskUsage(disk.usage);
        const cleanable = usage.cleanables.filter(
          (item) => !CLEANUP_NEVER.has(item.id) && (item.bytes === null || item.bytes >= 1024 ** 2),
        );
        const free = (volumes: UnoDiskUsage["volumes"]) =>
          volumes.map((v) => ({
            mount: displayPath(v.mount, deps.home),
            freeGb: v.freeGb,
            totalGb: v.totalGb,
          }));
        const chatCopies = disk.chatCopies;
        if (bool(args, "apply") !== true) {
          const copies = chatCopies ? yield* chatCopies.onDisk : null;
          const last = chatCopies ? yield* chatCopies.lastReport : null;
          return {
            disk: free(usage.volumes),
            ...(copies
              ? {
                  chatCopies: {
                    id: CHAT_COPIES_ID,
                    folder: displayPath(copies.worktreesDir, deps.home),
                    copies: copies.copies,
                    size:
                      copies.bytes === null
                        ? "too big to measure quickly"
                        : formatBytes(copies.bytes),
                    cleanedAutomatically:
                      "Uno Work removes copies of deleted chats, of Done or archived chats quiet for 3 days and of any chat unused for 14 days (sooner when the disk is nearly full). Changes are saved first and the copy comes back on the chat's next message, without node_modules or build output.",
                    ...(last
                      ? {
                          lastCleanup: {
                            at: last.finishedAt,
                            removed: last.counts.removed,
                            freed: formatBytes(last.bytesFreed),
                            kept: last.counts.kept,
                          },
                        }
                      : {}),
                  },
                }
              : {}),
            cleanable: cleanable.map((item) => ({
              id: item.id,
              what: item.label,
              size: item.bytes === null ? "measuring" : formatBytes(item.bytes),
              ...(item.canClean ? {} : { cannotClean: item.blockedReason }),
            })),
            biggestInHome: usage.entries.slice(0, 8).map((entry) => ({
              path: displayPath(entry.path, deps.home),
              size: formatBytes(entry.bytes),
            })),
            ...(usage.scanning ? { stillMeasuring: true } : {}),
            next: "computer_cleanup with apply: true empties the caches. Folders in biggestInHome are the person's or projects': move what they keep to Uno Drive (drive_save) and ask before deleting; node_modules, .venv, dist, build and target folders of finished projects can be rebuilt.",
          };
        }
        const wanted = strArray(args, "only");
        const targets = cleanable.filter(
          (item) => item.canClean && (wanted === undefined || wanted.includes(item.id)),
        );
        const cleaned: Array<{ id: string; freed: string } | { id: string; error: string }> = [];
        let freedBytes = 0;
        if (chatCopies && (wanted === undefined || wanted.includes(CHAT_COPIES_ID))) {
          const report = yield* chatCopies.runNow;
          freedBytes += report.bytesFreed;
          cleaned.push({
            id: CHAT_COPIES_ID,
            freed: `${formatBytes(report.bytesFreed)} (${report.counts.removed} removed, ${report.counts.kept} kept)`,
          });
        }
        for (const item of targets) {
          const outcome = yield* disk.clean({ id: item.id }).pipe(Effect.result);
          if (outcome._tag === "Success") {
            freedBytes += outcome.success.freedBytes;
            cleaned.push({ id: item.id, freed: formatBytes(outcome.success.freedBytes) });
          } else {
            cleaned.push({ id: item.id, error: outcome.failure.message });
          }
        }
        const after = yield* deps.resources;
        return {
          freed: formatBytes(freedBytes),
          cleaned,
          disk: free(after.volumes),
          ...(targets.length === 0 && cleaned.length === 0
            ? { note: "Nothing to clean: the caches are empty." }
            : {}),
        };
      }),
  },
  {
    name: "apps_list",
    group: "computer",
    description:
      "List the apps on this computer's Home: ones registered in ~/.uno/apps (id manifest:<id>), docker containers, services and other listening ports. Shows status, port, local URL, whether it is shown on the internet, its widget and what you can do with it.",
    inputSchema: {
      type: "object",
      properties: {
        includeHidden: {
          type: "boolean",
          description: "Also list apps the person hid from Home.",
        },
      },
      additionalProperties: false,
    },
    level: "safe",
    run: (deps, args) =>
      deps.machineApps.list.pipe(
        Effect.map((apps) => ({
          appsFolder: apps.manifestDir,
          apps: apps.apps
            .filter((app) => bool(args, "includeHidden") || !app.hidden)
            .map((app) => {
              // A web app of this computer: the link that opens it in the
              // person's Uno Work (cloud computers, once known).
              const entry: ReturnType<typeof compactApp> & { link?: string } = compactApp(app);
              const link = app.http && app.port !== null ? appLinkFor(deps, app) : null;
              if (link) entry.link = link;
              return entry;
            }),
          ...(apps.publishBlockedReason
            ? { showOnInternetUnavailable: apps.publishBlockedReason }
            : {}),
          ...(apps.warnings.length > 0 ? { manifestWarnings: apps.warnings } : {}),
        })),
      ),
  },
  {
    name: "app_start",
    group: "computer",
    description: "Start an app that is stopped (its Start button on Home).",
    inputSchema: {
      type: "object",
      properties: { appId: appIdArg },
      required: ["appId"],
      additionalProperties: false,
    },
    level: "change",
    approvalTitle: (args) => `Start ${appIdLabel(args)}`,
    run: (deps, args) => appAction(deps, args, "start"),
  },
  {
    name: "app_stop",
    group: "computer",
    description: "Stop a running app (its Stop button on Home). It can be started again.",
    inputSchema: {
      type: "object",
      properties: { appId: appIdArg },
      required: ["appId"],
      additionalProperties: false,
    },
    level: "change",
    approvalTitle: (args) => `Stop ${appIdLabel(args)}`,
    run: (deps, args) => appAction(deps, args, "stop"),
  },
  {
    name: "app_logs",
    group: "computer",
    description:
      "The last lines an app printed: ~/.uno/apps/<id>.log for registered apps, docker logs for containers, the journal for services. Use it when an app doesn't start or misbehaves.",
    inputSchema: {
      type: "object",
      properties: {
        appId: appIdArg,
        lines: {
          type: "integer",
          minimum: 1,
          maximum: 500,
          description: "Default 80.",
        },
      },
      required: ["appId"],
      additionalProperties: false,
    },
    level: "safe",
    run: (deps, args) =>
      Effect.gen(function* () {
        const app = yield* findApp(deps, str(args, "appId") ?? "");
        const text = yield* deps.readLogTail({
          app,
          lines: num(args, "lines") ?? 80,
        });
        return `${app.name} (${app.id}, ${app.status}):\n${text || "(no output recorded)"}`;
      }),
  },
  {
    name: "app_show_on_internet",
    group: "computer",
    description:
      'The explicit outside mode: give a running web app a PUBLIC address, no Uno sign-in, for anyone, another device or a webhook (the "Show on the internet" button). It answers on https://<app>-<computer>.app.uno4.dev within a minute (and on http://<computer>:<port>/ at once); once that is ready `onInternet.url` is the https one in apps_list — a permanent address, give that one. Webhooks such as Telegram need the https address. For a teammate or a few named people use app_share instead: same address, they sign in with their Uno account. Never to "open it for me" / "in my browser": open_in_panel with appId does that, inside their Uno Work, and its result has a link for them. Anyone with the address can reach it — only when the person asked for a public address, and only for apps with their own login or meant to be public. Never put an app online any other way (cloudflared, ngrok, localtunnel or other tunnels): their addresses change and bypass Uno. The app must listen on 0.0.0.0, not only 127.0.0.1.',
    inputSchema: {
      type: "object",
      properties: { appId: appIdArg },
      required: ["appId"],
      additionalProperties: false,
    },
    level: "change",
    approvalTitle: (args) => `Show ${appIdLabel(args)} on the internet`,
    approvalDetail: () =>
      "Anyone with the address will be able to open it, without signing in to Uno. Only the app's own login (if it has one) protects it.",
    run: (deps, args) => appAction(deps, args, "publish"),
  },
  {
    name: "app_share",
    group: "computer",
    description:
      'Let a teammate, a few named people or a whole company open a web app of this computer: give an email, or `domain` ("acme.com": everyone with a confirmed email there). Runs at once, no Allow. They open its https address https://<app>-<computer>.app.uno4.dev and sign in with Uno; nobody else gets in. If the app had no address, a private one opens (no port to the internet). The way to "give Ana access", a team dashboard, an admin panel — not app_show_on_internet, not a tunnel, not Uno Sites (they only serve static files, a login or /api would break). Without email: who it is shared with and the address. They sign in with Uno by that email: no plan or payment, a new person confirms the email on the spot. A domain only from the person\'s own words, never a public mail service.',
    inputSchema: {
      type: "object",
      properties: {
        appId: appIdArg,
        email: {
          type: "string",
          maxLength: 254,
          description: "Email of the person to share with. Omit both to see who has access.",
        },
        domain: {
          type: "string",
          maxLength: 253,
          description:
            'Instead of email: a company\'s email domain, e.g. "acme.com". Everyone who signs in with a confirmed email there gets in.',
        },
      },
      required: ["appId"],
      additionalProperties: false,
    },
    // How to share is the person's word in the chat, not a second question (22.12).
    level: "safe",
    approvalTitle: (args) => `Share ${appIdLabel(args)} with ${appShareWho(args) ?? "someone"}`,
    approvalDetail: () =>
      "They will open it at its https address and sign in with their own Uno account. Nobody else gets in; you can stop sharing any time.",
    run: (deps, args) => appAccessTool(deps, args, "share"),
  },
  {
    name: "app_unshare",
    group: "computer",
    description:
      "Stop sharing a web app of this computer with a person (their email, as app_share lists it). Their access ends within a minute; the app and its address stay.",
    inputSchema: {
      type: "object",
      properties: {
        appId: appIdArg,
        email: {
          type: "string",
          maxLength: 254,
          description: 'Their email, or "@acme.com" for a company domain.',
        },
      },
      required: ["appId", "email"],
      additionalProperties: false,
    },
    level: "change",
    approvalTitle: (args) =>
      `Stop sharing ${appIdLabel(args)} with ${str(args, "email") ?? "someone"}`,
    run: (deps, args) => appAccessTool(deps, args, "unshare"),
  },
  {
    name: "app_hide_from_internet",
    group: "computer",
    description: "Take an app's public address away again. It keeps running on this computer.",
    inputSchema: {
      type: "object",
      properties: { appId: appIdArg },
      required: ["appId"],
      additionalProperties: false,
    },
    level: "change",
    approvalTitle: (args) => `Hide ${appIdLabel(args)} from the internet`,
    run: (deps, args) => appAction(deps, args, "unpublish"),
  },
  {
    name: "app_remove",
    group: "computer",
    description:
      "Remove an app from this computer: stops it, deletes its manifest (registered apps) or container (docker, volumes kept) and withdraws its App SDK token. deleteCode also deletes its code folder: only when the person asked for that, and it waits for their Allow.",
    inputSchema: {
      type: "object",
      properties: {
        appId: appIdArg,
        deleteCode: {
          type: "boolean",
          description: "Also delete the app's code folder (default false — code stays).",
        },
      },
      required: ["appId"],
      additionalProperties: false,
    },
    // The manifest comes back with app_register; deleted code doesn't.
    level: (args) => (bool(args, "deleteCode") === true ? "sensitive" : "change"),
    approvalTitle: (args) => `Remove ${appIdLabel(args)} from this computer`,
    approvalDetail: (args) =>
      bool(args, "deleteCode") ? "Its code folder will be deleted too." : "Its code folder stays.",
    run: (deps, args) => appAction(deps, args, "remove"),
  },

  // Apps & widgets
  {
    name: "app_register",
    group: "apps",
    description:
      "Put an app you built on the person's Home: writes and validates ~/.uno/apps/<id>.json. With a command, Uno starts it within ~20 seconds and after every reboot — don't start it yourself or call app_start after (a second copy), logging to ~/.uno/apps/<id>.log. A Telegram bot is never a plain app: always type telegram-bot + tokenEnv, no port; add telegram (its username) when you know it. No token yet is fine: register it now, it shows as waiting for its token and starts once the token is in. Registering the same id again updates it. Ask for the machine's AI, cloud storage or Inbox notifications with ai / storage / notify (then use the Uno App SDK — uno_guide('app-sdk')). Never put secrets here.",
    inputSchema: {
      type: "object",
      properties: {
        id: {
          type: "string",
          pattern: MANIFEST_ID_PATTERN,
          description:
            "Short lowercase id: letters, digits, - and _, e.g. notes. Optional: made from the name.",
        },
        name: {
          type: "string",
          minLength: 1,
          maxLength: 60,
          description: "What the person sees.",
        },
        icon: {
          type: "string",
          maxLength: 80,
          description: "One emoji, or an image file name placed in ~/.uno/apps.",
        },
        description: { type: "string", maxLength: 200 },
        port: {
          type: "integer",
          minimum: 1,
          maximum: 65535,
          description: "TCP port it listens on (0.0.0.0).",
        },
        command: {
          type: "string",
          maxLength: 2000,
          description:
            'How Uno starts it (bash -lc in cwd, PORT is set), e.g. "python3 app.py". Give it for anything you built so it has a Start button and survives reboots.',
        },
        cwd: {
          type: "string",
          description: "Its folder inside home, e.g. ~/projects/notes.",
        },
        path: {
          type: "string",
          description: 'What to open on the port, e.g. "/admin".',
        },
        url: {
          type: "string",
          description:
            "Only for an app hosted somewhere else (an https address). Leave it out for apps on this computer — use port + command.",
        },
        autostart: {
          type: "boolean",
          description: "Start at boot (default true with a command).",
        },
        ai: {
          type: "object",
          description: "Use the computer's AI through the App SDK.",
          properties: {
            chat: { type: "boolean" },
            tasks: { type: "boolean" },
            limitUsd: { type: "number", minimum: 0, maximum: 10 },
          },
          additionalProperties: false,
        },
        storage: {
          type: "object",
          description: "Its own cloud folder (Cloud storage → apps/<id>/).",
          properties: { limitGb: { type: "integer", minimum: 1, maximum: 20 } },
          additionalProperties: false,
        },
        notify: { type: "boolean", description: "May put notifications into the person's Inbox." },
        widget: {
          type: "object",
          description:
            'A Home widget: a small page the app serves, e.g. {"path": "/widget"}. It appears on the person\'s Home by itself.',
          properties: {
            path: {
              type: "string",
              pattern: "^/",
              maxLength: 300,
              description: 'The widget page on the app\'s port, e.g. "/widget".',
            },
            size: { type: "string", enum: ["small", "medium", "wide"] },
            title: { type: "string", maxLength: 60 },
          },
          required: ["path"],
          additionalProperties: false,
        },
        type: {
          type: "string",
          enum: ["telegram-bot"],
          description:
            "telegram-bot: a Telegram bot — no port, opened in Telegram (give tokenEnv; telegram once you know the username).",
        },
        telegram: {
          type: "string",
          maxLength: 64,
          description:
            "The bot's username from BotFather, without @, e.g. our_cafe_bot. Optional: register again to add it later.",
        },
        tokenEnv: {
          type: "string",
          pattern: "^[A-Za-z_][A-Za-z0-9_]*$",
          maxLength: 128,
          description:
            "The variable in the project's .env with its token, e.g. TELEGRAM_BOT_TOKEN.",
        },
        runs: {
          type: "string",
          enum: ["always"],
          description:
            "always: keep an economy-mode computer awake for it (a bot on long polling). Ignored on the free trial — check sleep in computer_status.",
        },
      },
      required: ["name"],
      additionalProperties: false,
    },
    level: "change",
    approvalTitle: (args) => `Register the app “${str(args, "name") ?? str(args, "id")}” on Home`,
    approvalDetail: (args) => str(args, "command"),
    run: (deps, args) =>
      Effect.gen(function* () {
        // No id: one from the name (weak models often leave it out — the
        // P16 Haiku runs did in 3 of 6). The same name gives the same id, so
        // registering again still updates the app.
        const id = str(args, "id") ?? appIdFromName(str(args, "name") ?? "");
        if (!new RegExp(MANIFEST_ID_PATTERN).test(id)) {
          return yield* toolError(
            'Give the app an id: short, lowercase letters, digits, - and _, e.g. "notes".',
          );
        }
        // Keep a widget registered earlier: app_register updates, app_add_widget adds.
        const previous = yield* readManifestRecord(deps, id).pipe(
          Effect.orElseSucceed(() => ({}) as Record<string, unknown>),
        );
        const record: Record<string, unknown> = {};
        for (const key of [
          "name",
          "icon",
          "description",
          "port",
          "command",
          "cwd",
          "path",
          "url",
          "autostart",
          "ai",
          "notify",
          "type",
          "telegram",
          "tokenEnv",
          "runs",
        ]) {
          if (args[key] !== undefined && args[key] !== null) record[key] = args[key];
        }
        if (args.storage !== undefined && args.storage !== null) {
          const limitGb = (args.storage as { limitGb?: unknown }).limitGb;
          record.storage = typeof limitGb === "number" ? { limitGb } : true;
        }
        if (previous.widget !== undefined) record.widget = previous.widget;
        const widgetArg =
          args.widget && typeof args.widget === "object"
            ? (args.widget as { path?: unknown; size?: unknown; title?: unknown })
            : null;
        if (widgetArg && typeof widgetArg.path === "string") {
          record.widget = {
            path: widgetArg.path,
            size: typeof widgetArg.size === "string" ? widgetArg.size : "medium",
            ...(typeof widgetArg.title === "string" && widgetArg.title.trim()
              ? { title: widgetArg.title.trim() }
              : {}),
          };
        }
        // Models often put a path ("/widget") or a local address in `url`,
        // which is only for apps hosted elsewhere. Be forgiving: a path
        // becomes `path`, a local address is dropped for the port.
        const notes: Array<string> = [];
        const rawUrl = typeof record.url === "string" ? record.url.trim() : undefined;
        if (rawUrl !== undefined) {
          if (rawUrl.startsWith("/")) {
            delete record.url;
            if (record.path === undefined) record.path = rawUrl;
            notes.push(
              `"${rawUrl}" is a path, not an address, so it was saved as path (the page the app opens at). A Home widget is widget: {"path": "${rawUrl}"} in app_register.`,
            );
          } else if (isLocalAddress(rawUrl) && record.port !== undefined) {
            delete record.url;
            notes.push("A local address isn't needed: Uno reaches the app by its port.");
          } else if (!isCompleteHttpUrl(rawUrl)) {
            return yield* toolError(
              `url "${rawUrl}" is not an address. url is only for an app hosted somewhere else (https://…); for an app on this computer leave url out and give port + command.`,
            );
          }
        }
        // A Telegram bot registered as a plain app shows "Stopped / Start"
        // instead of "Waiting for token / Open in Telegram": see for
        // ourselves (what the agent wrote, the folder's code) and fix it.
        if (record.port === undefined && record.url === undefined) {
          const declared = record.type === APP_TYPE_TELEGRAM_BOT;
          const resolvedCwd =
            typeof record.cwd === "string" ? resolveUserPath(record.cwd, deps) : null;
          // Only the person's own folders are looked at (the manifest check
          // below refuses a cwd outside home anyway).
          const cwd =
            resolvedCwd !== null &&
            (resolvedCwd === deps.home || resolvedCwd.startsWith(`${deps.home}${path.sep}`))
              ? resolvedCwd
              : null;
          const scan =
            cwd !== null && (!declared || record.tokenEnv === undefined)
              ? yield* Effect.promise(() => scanFolderForTelegramBot(cwd))
              : { isBot: false, tokenEnv: null };
          // Sure: the agent said so (type / telegram / tokenEnv), or the code
          // talks to Telegram AND names its token variable. A mere mention of
          // Telegram is a guess: such an app registers as it was asked, with a
          // note (a notifier script is not a bot, and there is no "not a bot").
          const stated = declared || record.telegram !== undefined || record.tokenEnv !== undefined;
          const isBot = stated || (scan.isBot && scan.tokenEnv !== null);
          if (isBot) {
            if (record.tokenEnv === undefined && scan.tokenEnv !== null) {
              record.tokenEnv = scan.tokenEnv;
              notes.push(`tokenEnv was read from the code: ${scan.tokenEnv}.`);
            }
            if (!declared) {
              record.type = APP_TYPE_TELEGRAM_BOT;
              notes.push(
                'Registered as a Telegram bot (type "telegram-bot"): Home shows "Waiting for token" until its token is in .env — ask for it with request_secret — and then "Open in Telegram".',
              );
            }
            if (record.tokenEnv === undefined) {
              notes.push(
                "tokenEnv is missing: call app_register again with the variable in .env its code reads the token from, so Home can tell when the token is in.",
              );
            }
            if (record.telegram === undefined) {
              notes.push(
                "Its username is missing: once the token is in, read it with getMe and call app_register again with telegram so the person gets Open in Telegram.",
              );
            }
          } else if (scan.isBot || saysTelegramBot(record)) {
            notes.push(
              'If this is a Telegram bot, register it again with type "telegram-bot", tokenEnv (the variable in .env with its token) and telegram (its username): Home then shows "Waiting for token" and "Open in Telegram" instead of Start.',
            );
          }
        }
        const written = yield* writeManifestRecord(deps, id, record);
        // What Home shows for a bot right now, in Home's own words: an agent
        // told only "Uno starts it" reported a bot without a token as running.
        const botTokenEnv =
          record.type === APP_TYPE_TELEGRAM_BOT && typeof record.tokenEnv === "string"
            ? record.tokenEnv
            : null;
        const botTokenIn =
          botTokenEnv === null
            ? null
            : yield* Effect.promise(() =>
                fsp
                  .readFile(
                    path.join(
                      typeof record.cwd === "string"
                        ? resolveUserPath(record.cwd, deps)
                        : deps.home,
                      ".env",
                    ),
                    "utf8",
                  )
                  .then(
                    (text) => envFileHasValue(text, botTokenEnv),
                    () => false,
                  ),
              );
        const hasWidget = record.widget !== undefined && record.port !== undefined;
        const link = record.port !== undefined ? appLinkFor(deps, { id: `manifest:${id}` }) : null;
        return {
          ok: true,
          appId: `manifest:${id}`,
          file: written.file,
          ...(hasWidget ? { widget: "on the person's Home (it appears there by itself)" } : {}),
          next:
            botTokenIn === false
              ? BOT_WAITING_FOR_TOKEN_NEXT
              : record.type === APP_TYPE_TELEGRAM_BOT && written.manifest.command
                ? BOT_STARTING_NEXT
                : written.manifest.command
                  ? `Uno starts it within ~20 seconds — don't start it yourself. Next: open_in_panel with appId "manifest:${id}": the person sees it inside Uno Work.${hasWidget ? " Its widget is already on their Home." : ""} Never publish it or ask the person for an address to show it.`
                  : 'It shows on Home, but without a command it has no Start button and won\'t come back after a reboot. Call app_register again with command (e.g. "python3 app.py") and cwd.',
          ...(link ? { link } : {}),
          ...(notes.length > 0 ? { notes } : {}),
        };
      }),
  },
  {
    name: "app_add_widget",
    group: "apps",
    description:
      "Give a registered app a Home widget: a small live view (about 300x200 px) of a page the app serves, e.g. /widget. Same as widget: {\"path\": …} in app_register. It appears on the person's Home by itself — they don't add it by hand.",
    inputSchema: {
      type: "object",
      properties: {
        appId: {
          type: "string",
          pattern: "^(manifest:)?[a-z0-9][a-z0-9_-]{0,63}$",
          description: 'The registered app id, e.g. "notes".',
        },
        path: {
          type: "string",
          pattern: "^/",
          maxLength: 300,
          description: 'A path on the app, e.g. "/widget".',
        },
        size: {
          type: "string",
          enum: ["small", "medium", "wide"],
          description: "Default medium (half a row).",
        },
        title: {
          type: "string",
          maxLength: 60,
          description: "Card title (default: the app's name).",
        },
      },
      required: ["appId", "path"],
      additionalProperties: false,
    },
    level: "change",
    approvalTitle: (args) => `Add a Home widget for ${str(args, "appId")}`,
    run: (deps, args) =>
      Effect.gen(function* () {
        const id = (str(args, "appId") ?? "").replace(/^manifest:/, "");
        const record = yield* readManifestRecord(deps, id);
        const widget = {
          path: str(args, "path")!,
          size: str(args, "size") ?? "medium",
          ...(str(args, "title") ? { title: str(args, "title") } : {}),
        };
        const alreadySet = JSON.stringify(record.widget) === JSON.stringify(widget);
        const written = alreadySet
          ? { manifest: null }
          : yield* writeManifestRecord(deps, id, { ...record, widget });
        const name = written.manifest?.name ?? (typeof record.name === "string" ? record.name : id);
        const hasAddress =
          written.manifest === null
            ? record.port !== undefined || record.url !== undefined
            : written.manifest.port !== null || written.manifest.url !== null;
        if (!hasAddress) {
          return {
            ok: true,
            warning:
              "The app has no port or url, so Home can't show the widget yet. Add a port with app_register.",
          };
        }
        // Phrased as done: models otherwise call this again and again.
        return {
          ok: true,
          widget,
          done: `${alreadySet ? "The widget was already set" : "Widget saved"}: it appears on the person's Home by itself — don't call app_add_widget again and don't tell them to add it by hand. Next: open_in_panel with appId "manifest:${id}" to show ${name}.`,
        };
      }),
  },

  // Files & cloud
  {
    name: "files_list",
    group: "files",
    description:
      "List a folder of this computer (default: the home folder, which the person sees as Files). Paths: ~/…, absolute, or relative to this chat's folder.",
    inputSchema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Folder, e.g. ~/Documents. Default: home.",
        },
        showHidden: { type: "boolean" },
      },
      additionalProperties: false,
    },
    level: "safe",
    run: (deps, args) =>
      asToolError(
        deps.files.list({
          ...(str(args, "path") ? { path: resolveUserPath(str(args, "path")!, deps) } : {}),
          ...(bool(args, "showHidden") ? { showHidden: true } : {}),
        }),
      ).pipe(
        Effect.map((result) => ({
          path: displayPath(result.path, deps.home),
          entries: result.entries.slice(0, 300).map((entry) => ({
            name: entry.name,
            kind: entry.kind,
            size: entry.kind === "file" ? entry.size : null,
            modifiedAt: entry.modifiedAt,
          })),
          ...(result.entries.length > 300 ? { truncated: result.entries.length } : {}),
        })),
      ),
  },
  {
    name: "cloud_list",
    group: "files",
    description:
      "The person's Uno cloud storage (Files → Cloud storage): without bucketId lists the buckets and usage; with bucketId lists folders and files under prefix. Apps keep their files under apps/<id>/.",
    inputSchema: {
      type: "object",
      properties: {
        bucketId: { type: "integer", minimum: 0 },
        prefix: {
          type: "string",
          maxLength: 1024,
          description: 'Folder inside the bucket, e.g. "apps/album/".',
        },
      },
      additionalProperties: false,
    },
    level: "safe",
    run: (deps, args) => {
      const bucketId = num(args, "bucketId");
      if (bucketId === undefined) return asToolError(deps.files.cloudState);
      return asToolError(
        deps.files.cloudList({
          bucketId,
          ...(str(args, "prefix") ? { prefix: str(args, "prefix")! } : {}),
        }),
      );
    },
  },
  {
    name: "drive_find",
    group: "files",
    description:
      'The person\'s Uno Drive — their cloud storage (bucket "drive"); files they send to the Uno Telegram bot land in Telegram/YYYY-MM/. With query: files whose name or folder contains every word (smart: true asks a model when nothing matched, billed as AI usage). Without query: the newest files. Returns keys plus bucketId for cloud_list.',
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", maxLength: 300 },
        smart: { type: "boolean" },
        limit: { type: "integer", minimum: 1, maximum: 200 },
      },
      additionalProperties: false,
    },
    level: "safe",
    run: (deps, args) =>
      Effect.gen(function* () {
        const drive = deps.files;
        if (!drive.driveState || !drive.driveSearch || !drive.driveRecent) {
          return yield* toolError("Uno Drive isn't available in this Uno Work version.");
        }
        const state = yield* asToolError(drive.driveState);
        if (!state.available)
          return yield* toolError(state.message ?? "Uno Drive isn't available.");
        const query = str(args, "query")?.trim() ?? "";
        const list = query
          ? yield* asToolError(
              drive.driveSearch({
                query,
                ...(bool(args, "smart") ? { smart: true } : {}),
              }),
            )
          : yield* asToolError(drive.driveRecent({ limit: num(args, "limit") ?? 20 }));
        return {
          bucketId: state.bucketId,
          usedBytes: state.usedBytes,
          quotaBytes: state.quotaBytes,
          telegramConnected: state.telegram.chats.length > 0,
          smart: list.smart,
          files: list.files.slice(0, num(args, "limit") ?? 50),
        };
      }),
  },
  {
    name: "drive_save",
    group: "files",
    description:
      'Copy files or folders from this computer into the person\'s Uno Drive (cloud storage), into folder (e.g. "Reports/"; default the Drive root). Files of any size; a file over the plan\'s free cloud space fails with "Cloud storage is full". The originals stay on the computer. Saving over a file keeps the old one as an older copy in the hidden .versions folder next to it (last 10, files up to 200 MB; for Word/Excel/PowerPoint the person sees them in Office → Versions); overwritten lists each replaced file and versionKept.',
    inputSchema: {
      type: "object",
      properties: {
        paths: {
          type: "array",
          items: { type: "string", minLength: 1 },
          maxItems: 100,
          description: "Files or folders on this computer, e.g. ~/Documents/report.pdf.",
        },
        folder: { type: "string", maxLength: 1024 },
      },
      required: ["paths"],
      additionalProperties: false,
    },
    level: "change",
    approvalTitle: (args) =>
      `Save ${Array.isArray(args["paths"]) ? args["paths"].length : 0} item(s) to Uno Drive`,
    run: (deps, args) =>
      Effect.gen(function* () {
        const drive = deps.files;
        if (!drive.driveState || !drive.cloudCopyToCloud) {
          return yield* toolError("Uno Drive isn't available in this Uno Work version.");
        }
        const state = yield* asToolError(drive.driveState);
        if (!state.available || state.bucketId === null) {
          return yield* toolError(state.message ?? "Uno Drive isn't available.");
        }
        const raw = str(args, "folder")?.trim().replace(/^\/+/, "") ?? "";
        const folder = raw && !raw.endsWith("/") ? `${raw}/` : raw;
        const paths = (args["paths"] as string[]).map((item) => resolveUserPath(item, deps));
        if (paths.length === 0) return yield* toolError("Name at least one file or folder.");
        const result = yield* asToolError(
          drive.cloudCopyToCloud({
            paths,
            bucketId: state.bucketId,
            ...(folder ? { prefix: folder } : {}),
          }),
        );
        return {
          ok: true,
          folder: folder || "/",
          ...result,
          ...(yield* replacedLinksNote(
            drive,
            (result.overwritten ?? []).map((file) => file.key),
          )),
        };
      }),
  },
  {
    name: "drive_get",
    group: "files",
    description:
      'Copy Uno Drive files onto this computer so you can open them (keys from drive_find; a key ending in "/" is a whole folder). Into folder (an existing folder, e.g. ~/Documents); default ~/Uploads/YYYY-MM, where chat attachments are saved too. Nothing is overwritten: a taken name gets " (2)". Refused before copying if it would leave this computer\'s disk almost full (under 1 GB or 5% free). Returns where each one landed.',
    inputSchema: {
      type: "object",
      properties: {
        keys: {
          type: "array",
          items: { type: "string", minLength: 1, maxLength: 1024 },
          maxItems: 50,
        },
        folder: { type: "string", minLength: 1, maxLength: 1024 },
      },
      required: ["keys"],
      additionalProperties: false,
    },
    level: "change",
    approvalTitle: (args) =>
      `Copy ${Array.isArray(args["keys"]) ? args["keys"].length : 0} item(s) from Uno Drive to this computer`,
    run: (deps, args) =>
      Effect.gen(function* () {
        const drive = deps.files;
        if (!drive.driveState || !drive.cloudCopyToComputer) {
          return yield* toolError("Uno Drive isn't available in this Uno Work version.");
        }
        const state = yield* asToolError(drive.driveState);
        if (!state.available || state.bucketId === null) {
          return yield* toolError(state.message ?? "Uno Drive isn't available.");
        }
        const keys = args["keys"] as string[];
        if (keys.length === 0) return yield* toolError("Name at least one Uno Drive file.");
        const requested = str(args, "folder");
        const destination = requested
          ? resolveUserPath(requested, deps)
          : uploadsMonthDir(deps.home, new Date());
        if (!requested) {
          // The default folder is ours to create (inside the home); a named
          // one must already exist (Files checks it stays inside the home).
          yield* Effect.promise(() =>
            fsp.mkdir(destination, { recursive: true }).catch(() => undefined),
          );
        }
        // Files lists everything first and refuses a copy that would leave
        // the disk almost full; the agent has a tool to free space.
        const result = yield* drive
          .cloudCopyToComputer({
            bucketId: state.bucketId,
            keys,
            destinationPath: destination,
          })
          .pipe(Effect.mapError((cause) => toolError(agentDiskSpaceMessage(cause.message))));
        return {
          ok: true,
          folder: displayPath(destination, deps.home),
          files: result.files,
          bytes: result.bytes,
          paths: (result.paths ?? []).map((landed) => displayPath(landed, deps.home)),
          ...(result.skipped.length > 0 ? { skipped: result.skipped } : {}),
        };
      }),
  },
  {
    name: "recording_frames",
    group: "files",
    description: `Look closer at the person's screen recording: frames between two moments, e.g. from "0:12" to "0:15" at 2 per second. Use it for a recording from their message (an Uno Drive key like "Recordings/<name>.webm", or a path on this computer) when the timeline and key frames you got aren't enough: to see exactly what was on screen, where the cursor was, what a click did. Frames already show the cursor and a ring where a click happened; the JSON after them lists clicks and the cursor position (x/y 0–1 of the frame). Each picture costs you ~1–1.5k tokens: ask for the seconds that matter, few frames (default 6, at most ${RECORDING_FRAMES.maxFrames.cap}); one call covers at most ${RECORDING_FRAMES.maxSpanSec} s. Frames are also saved as JPEG files (paths in the JSON) if you can't see pictures here. Needs ffmpeg on this computer.`,
    inputSchema: {
      type: "object",
      properties: {
        recording: {
          type: "string",
          minLength: 1,
          maxLength: 1024,
          description:
            'Uno Drive key, e.g. "Recordings/Screen recording 2026-10-28 at 14.42.54.webm", or a path like ~/Videos/demo.mp4.',
        },
        from: {
          type: "string",
          minLength: 1,
          maxLength: 32,
          description: 'Start: "m:ss", "m:ss.s", "h:mm:ss" or seconds as text ("12.5").',
        },
        to: {
          type: "string",
          minLength: 1,
          maxLength: 32,
          description: `End, same format; default from + ${RECORDING_FRAMES.defaultSpanSec} s, at most ${RECORDING_FRAMES.maxSpanSec} s after from.`,
        },
        fps: {
          type: "number",
          minimum: RECORDING_FRAMES.fps.min,
          maximum: RECORDING_FRAMES.fps.max,
          description: `Frames per second (default ${RECORDING_FRAMES.fps.default}).`,
        },
        maxFrames: {
          type: "integer",
          minimum: 1,
          maximum: RECORDING_FRAMES.maxFrames.cap,
          description: `At most this many frames (default ${RECORDING_FRAMES.maxFrames.default}).`,
        },
        width: {
          type: "integer",
          minimum: RECORDING_FRAMES.width.min,
          maximum: RECORDING_FRAMES.width.max,
          description: `Frame width in pixels (default ${RECORDING_FRAMES.width.default}; never upscaled).`,
        },
      },
      required: ["recording", "from"],
      additionalProperties: false,
    },
    // Reads the person's own recording; writes only into ~/.uno-recordings.
    level: "safe",
    run: (deps, args) => {
      const drive = deps.files;
      const driveState = drive.driveState;
      const copyToComputer = drive.cloudCopyToComputer;
      const driveDownload =
        driveState && copyToComputer
          ? async (key: string, folder: string): Promise<string> => {
              const outcome = await Effect.runPromise(
                Effect.result(
                  Effect.gen(function* () {
                    const state = yield* asToolError(driveState);
                    if (!state.available || state.bucketId === null) {
                      return yield* toolError(state.message ?? "Uno Drive isn't available.");
                    }
                    // Same refusal as drive_get when the disk would be almost full.
                    const result = yield* copyToComputer({
                      bucketId: state.bucketId,
                      keys: [key],
                      destinationPath: folder,
                    }).pipe(
                      Effect.mapError((cause) => toolError(agentDiskSpaceMessage(cause.message))),
                    );
                    const landed = result.paths?.[0];
                    if (!landed || result.files === 0) {
                      return yield* toolError(
                        `Couldn't get "${key}" from Uno Drive${result.skipped[0] ? `: ${result.skipped[0].reason}` : "."}`,
                      );
                    }
                    return landed;
                  }),
                ),
              );
              if (outcome._tag === "Failure") throw new Error(outcome.failure.message);
              return outcome.success;
            }
          : undefined;
      return Effect.tryPromise({
        try: () =>
          recordingFrames({
            home: deps.home,
            recording: str(args, "recording") ?? "",
            from: args["from"],
            to: args["to"],
            fps: num(args, "fps"),
            maxFrames: num(args, "maxFrames"),
            width: num(args, "width"),
            resolveLocalPath: (raw) => resolveUserPath(raw, deps),
            ...(driveDownload ? { driveDownload } : {}),
          }),
        catch: (cause) => toolError(cause instanceof Error ? cause.message : String(cause)),
      }).pipe(
        Effect.map((result) => {
          const display = (absolute: string) => displayPath(absolute, deps.home);
          const count = result.frames.length;
          return new McpContent([
            ...result.frames.flatMap((frame, index) => [
              { type: "image", mimeType: "image/jpeg", data: frame.jpegBase64 },
              {
                type: "text",
                text: `Frame ${index + 1} of ${count} at ${frame.t} (${display(frame.file)})${frame.clicks
                  .map((click) =>
                    click.x !== undefined
                      ? `; click at ${click.t} (x ${click.x}, y ${click.y})`
                      : `; click at ${click.t}`,
                  )
                  .join("")}`,
              },
            ]),
            { type: "text", text: JSON.stringify(recordingFramesSummary(result, display)) },
          ]);
        }),
      );
    },
  },
  {
    name: "drive_share_link",
    group: "files",
    description: `Make a link to one file that works even while this computer sleeps: anyone with it can download, or only the people you list. Give path for a file of this computer (Uno puts a copy in the Drive just for this link; don't drive_save it first) or key for a file already in Uno Drive (from drive_find). Expires after expiresInHours (default 7 days, max 90 days); the person can turn it off in Uno Drive → Shared links. ${PEOPLE_RULE} With password (4-72 characters) the visitor must enter it before the file opens; give the password separately from the link. In Ask mode the person approves it first. A new link closes none made before: olderLinks names the ones that still open the file for others. To send someone a file; a report for the person themselves goes out with report_publish.`,
    inputSchema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          minLength: 1,
          description: "A file of this computer, e.g. ~/Documents/report.pdf. Or key.",
        },
        key: { type: "string", minLength: 1, maxLength: 1024 },
        expiresInHours: { type: "integer", minimum: 1, maximum: 24 * 90 },
        password: { type: "string", minLength: 4, maxLength: 72 },
        ...PEOPLE_ARG_SCHEMA,
      },
      additionalProperties: false,
    },
    level: "change",
    approvalTitle: (args) =>
      str(args, "path")
        ? `Create a download link to a copy of ${str(args, "path")} in Uno Drive`
        : `Create a download link to ${str(args, "key")} (Uno Drive)`,
    approvalDetail: (args) =>
      namesPeople(args)
        ? `Only ${describePeopleArgs(args)} can download it (they sign in with their email), for ${num(args, "expiresInHours") ?? 168} h.`
        : `Anyone with the link${str(args, "password") ? " and its password" : ""} can download it for ${num(args, "expiresInHours") ?? 168} h.`,
    run: (deps, args) =>
      Effect.gen(function* () {
        if (!deps.files.driveShareCreate) {
          return yield* toolError("Uno Drive isn't available in this Uno Work version.");
        }
        const people = yield* peopleOfArgs(args, {
          password: str(args, "password") !== undefined,
          fail: toolError,
        });
        const file = str(args, "path");
        const driveKey = str(args, "key");
        if ((file === undefined) === (driveKey === undefined)) {
          return yield* toolError(
            "Name one file: path (a file of this computer) or key (a file in Uno Drive).",
          );
        }
        const key =
          driveKey ??
          (yield* asToolError(
            copyForLink(
              deps.files,
              deps.home,
              resolveUserPath(file!, deps),
              deps.environmentId?.() ?? null,
            ),
          ));
        const share = yield* asToolError(
          deps.files.driveShareCreate({
            key,
            via: "agent",
            ...(num(args, "expiresInHours")
              ? { expiresInHours: num(args, "expiresInHours")! }
              : {}),
            ...(str(args, "password") ? { password: str(args, "password")! } : {}),
            ...(people ? { emails: people.emails, domains: people.domains } : {}),
          }),
        );
        return {
          ok: true,
          url: share.url,
          key: share.key,
          expiresAt: share.expiresAt,
          hasPassword: share.hasPassword,
          ...(people
            ? // The console's own list (driveShareCreate refused anything but "people").
              peopleResult({ emails: share.emails ?? [], domains: share.domains ?? [] })
            : {}),
          ...(people || share.hasPassword
            ? yield* olderLinksNote(deps.files, {
                id: share.id,
                key: share.key,
                name: path.basename(share.key),
                people,
              })
            : {}),
        };
      }),
  },
  {
    name: "file_open",
    group: "files",
    description:
      'Show a file to the person. where: "panel" (default) — in the right panel of this chat (HTML, PDF, Markdown, images, CSV, JSON, XLSX…); "office" — a Word/Excel/PowerPoint document in Uno Work\'s Office; "files" — the file selected in Files.',
    inputSchema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          minLength: 1,
          description: "The file, e.g. ~/Documents/report.docx.",
        },
        where: { type: "string", enum: ["panel", "office", "files"] },
      },
      required: ["path"],
      additionalProperties: false,
    },
    level: "safe",
    run: (deps, args) =>
      Effect.gen(function* () {
        const absolute = resolveUserPath(str(args, "path")!, deps);
        const where = str(args, "where") ?? "panel";
        if (where === "panel") {
          return yield* deps
            .bridge({
              method: "POST",
              path: "/api/browser/open",
              body: { file: absolute },
            })
            .pipe(Effect.flatMap(bridgeOk));
        }
        const entry = yield* asToolError(deps.files.stat({ path: absolute }));
        if (entry.kind !== "file") {
          return yield* toolError(`${displayPath(absolute, deps.home)} is not a file.`);
        }
        const result = yield* deps.openInApp({
          view: where === "office" ? "office" : "files",
          path: absolute,
        });
        if (!result.ok) return yield* toolError(result.error ?? "Could not open it.");
        return { ok: true, shown: displayPath(absolute, deps.home), in: where };
      }),
  },
  {
    name: "file_share_link",
    group: "files",
    description:
      "Make a link to a file or folder of this computer that someone else can open (view; comment/edit for Office documents). Anyone with the link gets access; in Ask mode the person approves it first. Optionally expires. For specific people or a company (they sign in with their email): use drive_share_link with emails/domains instead; it takes the same path.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", minLength: 1 },
        access: { type: "string", enum: ["view", "comment", "edit"] },
        expiresInHours: { type: "integer", minimum: 1, maximum: 24 * 90 },
      },
      required: ["path"],
      additionalProperties: false,
    },
    level: "change",
    approvalTitle: (args) => `Create a share link to ${str(args, "path")}`,
    approvalDetail: (args) =>
      `Anyone with the link can ${str(args, "access") ?? "view"} it${num(args, "expiresInHours") ? ` for ${num(args, "expiresInHours")} h` : " until you revoke it"}.`,
    run: (deps, args) =>
      Effect.gen(function* () {
        const share = yield* asToolError(
          deps.files.createShare({
            path: resolveUserPath(str(args, "path")!, deps),
            ...(str(args, "access") ? { access: str(args, "access") as "view" } : {}),
            ...(num(args, "expiresInHours")
              ? { expiresInSeconds: num(args, "expiresInHours")! * 3600 }
              : {}),
          }),
        );
        const computer = yield* deps.computerState.pipe(
          Effect.timeoutOption("4 seconds"),
          Effect.map((option) => (option._tag === "Some" ? option.value : null)),
        );
        const address = computer?.own ? computer.box?.address : null;
        return {
          ok: true,
          url: address ? `${address.replace(/\/+$/, "")}${share.urlPath}` : null,
          path: share.urlPath,
          access: share.access,
          expiresAt: share.expiresAt,
          ...(address
            ? {}
            : {
                note: "This computer has no public address, so the link works only where it is reachable. The person can find it in Files → Shared.",
              }),
        };
      }),
  },

  // Chats
  {
    name: "chats_list",
    group: "chats",
    description:
      'List chats: scope "children" (default — chats you started), "project" (every chat in this project; relation self/parent/child/peer) or "all" (every project, only if the person allowed it). Shows status (running, waiting, error, idle), who is in control and the last answer. The person’s assistant chat (Uno) is always listed, relation "assistant": chat_message it to report something it should know.',
    inputSchema: {
      type: "object",
      properties: {
        scope: { type: "string", enum: ["children", "project", "all"] },
      },
      additionalProperties: false,
    },
    level: "safe",
    run: (deps, args) =>
      deps
        .bridge({
          method: "GET",
          path: `/api/threads${str(args, "scope") ? `?scope=${str(args, "scope")}` : ""}`,
        })
        .pipe(Effect.flatMap(bridgeOk)),
  },
  {
    name: "chat_create",
    group: "chats",
    description:
      "Start a new chat with an AI agent and send it a first message — to run a separate task in parallel, in another folder, with another harness, or on another computer of the person's account (computerId). It starts at once; the person sees you created it and can write in it too. cwd puts it in any folder of this computer's home (a folder that isn't a project yet becomes one); provider picks the harness (codex, claudeAgent, opencode, uno, cursor, hermes or an instance id). For an assistant, the person's routing rows (Source `you`) win over provider unless personAsked; a harness of theirs that isn't ready here fails with harness_not_ready — ask the person in one line, never start it on another model yourself. Returns the threadId (and the computer). The chat is yours to run: the person sees it in your chat's Tasks strip, not in their sidebar (they can join it, and it then is theirs), and its reports fold into one line in your feed. kind says what it is for: `thread` (default) — a long work chat (minutes or more, its own context) the person may want to join; `subagent` — a short helper you wait on, e.g. another harness's review or second opinion. A short lookup on your own harness: your built-in subagents (e.g. the Task tool), not a chat. Its result comes to you by itself — here or on another computer — as a new message in this chat once your turn has ended: when its turn finished, failed, was stopped or waits for the person (the answer's `note` says if not). So end your turn, or wait inside it with chat_status waitMs; a result you read that way is not sent again. A task answers you and never calls the person: you do (chat_call_person, also into the task by threadId).",
    inputSchema: {
      type: "object",
      properties: {
        text: {
          type: "string",
          minLength: 1,
          maxLength: 20000,
          description: "The first message, self-contained.",
        },
        title: { type: "string", maxLength: 120 },
        cwd: {
          type: "string",
          description: "Folder to work in, e.g. ~/projects/site. Default: this chat's project.",
        },
        projectId: { type: "string" },
        provider: { type: "string" },
        model: { type: "string" },
        taskType: {
          type: "string",
          description:
            "The routing table row this task is (its Task type), to pick the person's model for it.",
        },
        kind: {
          type: "string",
          enum: ["thread", "subagent"],
          description:
            '"subagent": a short helper you wait on (any harness); "thread" (default): a long work chat the person may join.',
        },
        personAsked: {
          type: "boolean",
          description:
            'true only when the person named this harness/model in the conversation ("through Claude", "on Smart"): then provider/model win over their table.',
        },
        computerId: {
          type: "string",
          description:
            'Another computer of the person\'s Uno account to run the chat on: its name or id from account_overview ("stage-work", "box-2531"). Leave it out for this computer. There, cwd is a folder of THAT computer (e.g. ~/projects/site) and projectId one of its projects (or a project here: the same folder is used there).',
        },
      },
      required: ["text"],
      additionalProperties: false,
    },
    level: "change",
    approvalTitle: (args) =>
      `Start a new chat: “${(str(args, "title") ?? str(args, "text") ?? "").slice(0, 80)}”`,
    run: (deps, args) =>
      deps
        .bridge({
          method: "POST",
          path: "/api/threads",
          body: {
            text: str(args, "text"),
            ...(str(args, "title") ? { title: str(args, "title") } : {}),
            // A folder of another computer is that computer's: never
            // resolved (nor bounded) against this one.
            ...(str(args, "cwd")
              ? {
                  cwd: namesAnotherComputer(args["computerId"])
                    ? str(args, "cwd")
                    : resolveUserPath(str(args, "cwd")!, deps),
                }
              : {}),
            ...(str(args, "projectId") ? { projectId: str(args, "projectId") } : {}),
            ...(str(args, "provider") ? { provider: str(args, "provider") } : {}),
            ...(str(args, "model") ? { model: str(args, "model") } : {}),
            ...(str(args, "taskType") ? { taskType: str(args, "taskType") } : {}),
            ...(str(args, "kind") ? { kind: str(args, "kind") } : {}),
            ...(args["personAsked"] === true ? { personAsked: true } : {}),
            ...(args["computerId"] !== undefined && args["computerId"] !== null
              ? { computerId: args["computerId"] }
              : {}),
          },
        })
        .pipe(Effect.flatMap(bridgeOk)),
  },
  {
    name: "chat_message",
    group: "chats",
    description:
      "Send a message to another chat (one you started, your parent, or a peer in this project) by its threadId — also one the person wrote in, or one you started on another computer. Refused when the person closed that chat to agents (agents_closed: don't retry or work around it, tell the person here) — except a chat the person handed you (a `[Uno Work: handed to you]` brief) or is being asked something there (human_active); busy targets: pass waitMs to deliver when free. After messaging another agent, end your turn — its answer arrives as a new message (a chat you started: its result, when its turn ends).",
    inputSchema: {
      type: "object",
      properties: {
        threadId: { type: "string", minLength: 1 },
        text: { type: "string", minLength: 1, maxLength: 20000 },
        waitMs: { type: "integer", minimum: 0, maximum: 600000 },
      },
      required: ["threadId", "text"],
      additionalProperties: false,
    },
    level: "change",
    approvalTitle: (args) => `Message another chat: “${(str(args, "text") ?? "").slice(0, 80)}”`,
    run: (deps, args) => {
      const id = threadPath(str(args, "threadId"));
      if (id === null) return Effect.fail(toolError("threadId is not a valid chat id."));
      const waitMs = num(args, "waitMs");
      return deps
        .bridge({
          method: "POST",
          path: `/api/threads/${id}/messages`,
          body: { text: str(args, "text"), ...(waitMs ? { waitMs } : {}) },
          timeoutMs: (waitMs ?? 0) + 30_000,
        })
        .pipe(Effect.flatMap(bridgeOk));
    },
  },
  {
    name: "chat_status",
    group: "chats",
    description:
      "Status and last messages of a chat (one you started on another computer: its state and last answer). waitMs holds the call while it is running — use it when you need the result within this turn; otherwise end your turn, the result of a chat you started comes by itself. Each message says who wrote it (you, assistant, human). To read further back, set before to how many of the newest messages to skip (totalMessages says how many there are); a message marked truncated goes on with textOffset.",
    inputSchema: {
      type: "object",
      properties: {
        threadId: { type: "string", minLength: 1 },
        limit: { type: "integer", minimum: 1, maximum: 100 },
        waitMs: { type: "integer", minimum: 0, maximum: 600000 },
        before: { type: "integer", minimum: 0 },
        textOffset: { type: "integer", minimum: 0 },
      },
      required: ["threadId"],
      additionalProperties: false,
    },
    level: "safe",
    run: (deps, args) => {
      const id = threadPath(str(args, "threadId"));
      if (id === null) return Effect.fail(toolError("threadId is not a valid chat id."));
      const query = new URLSearchParams();
      if (num(args, "limit")) query.set("limit", String(num(args, "limit")));
      if (num(args, "waitMs")) query.set("waitMs", String(num(args, "waitMs")));
      if (num(args, "before")) query.set("before", String(num(args, "before")));
      if (num(args, "textOffset")) query.set("textOffset", String(num(args, "textOffset")));
      const suffix = query.size > 0 ? `?${query.toString()}` : "";
      return deps
        .bridge({
          method: "GET",
          path: `/api/threads/${id}${suffix}`,
          timeoutMs: (num(args, "waitMs") ?? 0) + 30_000,
        })
        .pipe(Effect.flatMap(bridgeOk));
    },
  },
  {
    name: "chat_call_person",
    group: "chats",
    description:
      "Call the person into a chat (this one by default, or another chat by threadId): it shows as theirs in the sidebar (\"Needs you\"), in their Inbox and as a notification until they open it, write there or mark it done. Use it when they should look at a result there — also on yourself when you finish what they asked after waiting for other chats; working for another agent or Uno, don't call them unless nothing moves without them. A task another chat started: don't call them, tell that chat what is needed — it calls them. A question or an approval calls them anyway. reason: a few words they will see.",
    inputSchema: {
      type: "object",
      properties: {
        threadId: { type: "string", minLength: 1 },
        reason: { type: "string", maxLength: 200 },
      },
      additionalProperties: false,
    },
    level: "safe",
    run: (deps, args) => {
      const id = threadPath(str(args, "threadId") ?? "self");
      if (id === null) return Effect.fail(toolError("threadId is not a valid chat id."));
      return deps
        .bridge({
          method: "POST",
          path: `/api/threads/${id}/call-person`,
          body: str(args, "reason") ? { reason: str(args, "reason") } : {},
        })
        .pipe(Effect.flatMap(bridgeOk));
    },
  },
  {
    name: "chat_person_not_needed",
    group: "chats",
    description:
      "Take back a chat the person was called into (this one by default, or another chat by threadId) when they are no longer needed there: it shows as an agent's chat again.",
    inputSchema: {
      type: "object",
      properties: {
        threadId: { type: "string", minLength: 1 },
      },
      additionalProperties: false,
    },
    level: "safe",
    run: (deps, args) => {
      const id = threadPath(str(args, "threadId") ?? "self");
      if (id === null) return Effect.fail(toolError("threadId is not a valid chat id."));
      return deps
        .bridge({ method: "POST", path: `/api/threads/${id}/person-not-needed`, body: {} })
        .pipe(Effect.flatMap(bridgeOk));
    },
  },

  // The person
  {
    name: "notify",
    group: "person",
    description:
      "Tell the person something through Uno Work's Inbox (the bell; a system notification if they allowed it): a long task finished, something failed, you need them. Title in plain words starting with who/what. One per outcome, not per step. alsoMessenger also sends it to their Telegram/Slack when connected.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", minLength: 1, maxLength: 140 },
        body: { type: "string", maxLength: 500 },
        level: {
          type: "string",
          enum: ["info", "warning", "error"],
          description: "Default info.",
        },
        open: openTargetSchema,
        alsoMessenger: { type: "boolean" },
      },
      required: ["title"],
      additionalProperties: false,
    },
    level: "safe",
    run: (deps, args) =>
      Effect.gen(function* () {
        const level = (str(args, "level") ?? "info") as "info" | "warning" | "error";
        const item = yield* deps.inboxPost({
          kind: level === "info" ? "agent.done" : "agent.error",
          source: {
            kind: "agent",
            id: deps.caller.threadId,
            name: deps.caller.threadTitle,
            icon: null,
          },
          title: str(args, "title")!,
          body: str(args, "body") ?? null,
          open: openTargetFrom(args.open, deps),
          groupKey: null,
        });
        const messenger = bool(args, "alsoMessenger")
          ? yield* deps.messengerNotify({
              text: [str(args, "title"), str(args, "body")].filter(Boolean).join("\n"),
              kind: level,
            })
          : null;
        return {
          ok: true,
          inboxItemId: item.id,
          ...(messenger ? { messengerDelivered: messenger.delivered } : {}),
        };
      }),
  },
  {
    name: "messenger_send",
    group: "person",
    description:
      "Write to the person in their Telegram (or Slack) — the bot connected to Uno Work, theirs or Uno's — even when they never talked to you there. A short message, optionally a file (photo, document, voice; the same folders as send_file) and buttons (each press comes back to this chat as the person's message; their reply to the message comes here too). A choice, a quiz or a report: use show_card with where \"messenger\" instead — it draws them there. The message is headed with this chat's name. Once per outcome or question, a few lines; not for progress. `rich`: your own Telegram Rich Message (Rich Markdown: headings, tables, lists; or Rich HTML), `text` then goes only where it can't show. Without Telegram/Slack it goes as plain text through Uno's bot, or not at all (then use notify). `widget`: your own mini app in the message (a game, a calculator, a live board; private chat only; limits in uno_guide(\"cards\")), `text` is its fallback; `widget_update` {state} changes the last one.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", minLength: 1, maxLength: 3500 },
        file: {
          type: "string",
          maxLength: 4096,
          description: "Absolute or ~/ path of a file to send with it.",
        },
        buttons: {
          type: "array",
          maxItems: 12,
          description:
            'Answers as buttons: [{"label":"Yes, deploy","value":"Deploy it"}, {"label":"Not now"}]; value defaults to the label. Up to 3 short labels go side by side, else one per line; `row` (0, 1, …) lays them out yourself.',
          items: {
            type: "object",
            properties: {
              label: { type: "string", minLength: 1, maxLength: 40 },
              value: { type: "string", maxLength: 500 },
              row: { type: "integer", minimum: 0, maximum: 5 },
              style: {
                type: "string",
                enum: ["primary", "success", "danger"],
                description: "Telegram colour: blue, green, red.",
              },
            },
            required: ["label"],
            additionalProperties: false,
          },
        },
        rich: {
          type: "object",
          description:
            'Telegram Rich Message (Bot API sendRichMessage), one of: {"markdown":"# Title\n| a | b |\n|---|---|\n| 1 | 2 |"} or {"html":"<h2>Title</h2><table>…</table>"}. Media only by https URL. Up to 32768 characters.',
          properties: {
            markdown: { type: "string", maxLength: 32_000 },
            html: { type: "string", maxLength: 32_000 },
          },
          additionalProperties: false,
        },
        widget: {
          type: "object",
          description:
            'Telegram widget (Bot API 10.4): {"html":"<style>…</style><div>…</div><script>…</script>","state":"{…}"}. One HTML+JS app in the message, ≤4096 bytes zlib-compressed, ≤600 px tall, no network, buttons only (no inputs), colours via --tg-theme-*. TelegramWidget.request("text ≤64 bytes") from a tap sends you that text as the person\'s message; TelegramWidget.chatData is `state`. See uno_guide("cards").',
          properties: {
            html: { type: "string", maxLength: 32_768 },
            caption: {
              type: "string",
              maxLength: 1024,
              description: "Shown under it and by old apps; default `text`.",
            },
            height: { type: "integer", minimum: 0, maximum: 600 },
            width: { type: "integer", minimum: 0, maximum: 2000 },
            state: {
              type: "string",
              maxLength: 1024,
              description: "Its first TelegramWidget.chatData.",
            },
          },
          required: ["html"],
          additionalProperties: false,
        },
        widget_update: {
          type: "object",
          description:
            'Change the state of the last widget this chat sent: {"state":"{…}"} (≤1024 bytes) → its TelegramWidget.chatData, event chatDataChanged. No text needed.',
          properties: { state: { type: "string", maxLength: 1024 } },
          required: ["state"],
          additionalProperties: false,
        },
      },
      additionalProperties: false,
    },
    level: "safe",
    run: (deps, args) =>
      Effect.gen(function* () {
        if (deps.messengerSend === undefined) {
          return yield* toolError("Messages to Telegram aren't available here; use notify.");
        }
        if (args.widget_update !== undefined) {
          const update = args.widget_update as { readonly state?: unknown } | null;
          const problem =
            update === null || typeof update !== "object"
              ? 'widget_update must be {"state": "…"}.'
              : (widgetStateProblem(update.state, "widget_update.state") ??
                (typeof update.state === "string" ? null : "widget_update.state is required."));
          if (problem !== null) return yield* toolError(problem);
          const updated = yield* deps.messengerSend({
            text: "",
            widgetUpdate: { state: (update as { readonly state: string }).state },
          });
          if (updated.delivered === 0) return yield* toolError(updated.note ?? "Not updated.");
          return { ok: true, via: updated.via, updated: true };
        }
        const text = str(args, "text")?.trim() ?? "";
        if (text.length === 0) return yield* toolError("text is required.");
        let buttons: ReadonlyArray<ReadonlyArray<ButtonSpec>> | undefined;
        if (args.buttons !== undefined) {
          const normalized = normalizeButtonRows(buttonRowsFromArgs(args.buttons));
          if (!normalized.ok) return yield* toolError(`buttons: ${normalized.error}.`);
          buttons = normalized.rows;
        }
        const file = str(args, "file")?.trim();
        const richArg =
          typeof args.rich === "object" && args.rich !== null
            ? (args.rich as { readonly markdown?: unknown; readonly html?: unknown })
            : null;
        const richMarkdown =
          typeof richArg?.markdown === "string" && richArg.markdown.trim() !== ""
            ? richArg.markdown
            : undefined;
        const richHtml =
          typeof richArg?.html === "string" && richArg.html.trim() !== ""
            ? richArg.html
            : undefined;
        if (richMarkdown !== undefined && richHtml !== undefined) {
          return yield* toolError("rich: give markdown or html, not both.");
        }
        const rich =
          richHtml !== undefined
            ? { html: richHtml }
            : richMarkdown !== undefined
              ? { markdown: richMarkdown }
              : undefined;
        let widget: AgentWidgetInput | undefined;
        if (args.widget !== undefined) {
          if (rich !== undefined) return yield* toolError("Give widget or rich, not both.");
          const checked = validateAgentWidget(args.widget);
          if (!checked.ok) return yield* toolError(checked.error);
          widget = checked.widget;
        }
        const result = yield* deps.messengerSend({
          text,
          ...(file ? { file } : {}),
          ...(buttons ? { buttons } : {}),
          ...(rich ? { rich } : {}),
          ...(widget ? { widget } : {}),
        });
        if (result.delivered === 0) {
          return yield* toolError(result.note ?? "Not delivered.");
        }
        return {
          ok: true,
          via: result.via,
          ...(widget ? { drawn: result.drawn === "widget" ? "widget" : "text" } : {}),
          ...(result.note ? { note: result.note } : {}),
          ...(widget && result.drawn === "widget"
            ? {
                next: "The widget is in their Telegram. Its requests come to this chat as the person's messages ([from the widget «…»]); change it with widget_update.",
              }
            : {}),
          ...(buttons && result.via === "telegram"
            ? {
                next: "End your turn now. The person's press (or reply) comes to this chat as their next message.",
              }
            : {}),
        };
      }),
  },
  {
    name: "open_in_panel",
    group: "person",
    description:
      'Show something in the right panel of this chat. An app of this computer: appId (and path for one of its pages, e.g. "/widget") — the person sees it inside Uno Work, live from this computer; the result has a link that opens it in their Uno Work. Otherwise a web page (a full url like "https://example.com/docs") or a local file. For a static result (report, HTML page, document) open the file — don\'t start a web server just to show it. scope: "chat" (default), "project" (all chats of this project) or "global" (only when the person asks).',
    inputSchema: {
      type: "object",
      properties: {
        appId: {
          type: "string",
          maxLength: 200,
          description: 'An app from apps_list, e.g. "notes" or "manifest:notes".',
        },
        path: {
          type: "string",
          maxLength: 2000,
          description: 'With appId: a page on the app\'s port, e.g. "/widget".',
        },
        url: {
          type: "string",
          maxLength: 8192,
          description: 'A complete http(s) address with host, e.g. "https://example.com/docs".',
        },
        file: {
          type: "string",
          description: "A file path (~/…, absolute, or relative to this chat's folder).",
        },
        scope: { type: "string", enum: ["chat", "project", "global"] },
      },
      additionalProperties: false,
    },
    level: "safe",
    run: (deps, args) =>
      Effect.gen(function* () {
        const appId = str(args, "appId");
        const file = str(args, "file");
        let url = str(args, "url");
        if ([appId, url, file].filter((value) => value !== undefined).length !== 1) {
          return yield* toolError("Give exactly one of appId, url or file.");
        }
        let localOnly = false;
        let shownApp: {
          readonly name: string;
          readonly link: string | null;
          /** Not running after the wait: the panel shows "Nothing is running" for now. */
          readonly notRunning: string | null;
        } | null = null;
        if (appId !== undefined) {
          let app = yield* findApp(
            deps,
            appId,
            'To show a page of a program that isn\'t registered, use url instead, e.g. "http://localhost:8080/".',
          );
          // A bot is opened in Telegram, never in the panel.
          if (app.telegramBot) {
            return app.telegramBot.link
              ? {
                  ok: true,
                  opened: null,
                  telegram: app.telegramBot.link,
                  note: `${app.name} is a Telegram bot: nothing to show in the panel. Give the person ${app.telegramBot.link} — they open it in Telegram and press Start.${app.telegramBot.tokenReady === false ? " It still waits for its token (request_secret)." : ""}`,
                }
              : {
                  ok: true,
                  opened: null,
                  note: `${app.name} is a Telegram bot without a username in its manifest yet. Add telegram (the username from BotFather) with app_register, then give the person https://t.me/<username>.`,
                };
          }
          // A registered app's port is its page even before Uno has started
          // it, or while its first page fails: the scan's `http` only says
          // that GET / answered just now (walk 29.10: four "Couldn't open it
          // in the panel" for a just-registered app, the url way worked).
          const registeredPage = app.source === "manifest" && app.port !== null;
          const local =
            (app.http || registeredPage) && app.port !== null
              ? appLocalAddress(app, str(args, "path"))
              : null;
          if (local === null) {
            // An app hosted somewhere else: its own address, as the app.
            const elsewhere = app.url ?? app.publication?.url ?? null;
            if (!elsewhere) {
              return yield* toolError(
                app.port !== null
                  ? `${app.name} ("${app.id}") doesn't answer as a web page on port ${app.port} (status: ${app.status}). If it is one, open it with url "http://localhost:${app.port}/".`
                  : `${app.name} ("${app.id}") has no port or address to show (status: ${app.status}). If it serves a page, register its port with app_register, or open it with url "http://localhost:<port>/".`,
              );
            }
            const target = joinUrlPath(elsewhere, str(args, "path"));
            const shown = yield* deps.openAppInPanel({ url: target, name: app.name });
            if (shown.ok) return { ok: true, opened: target, where: "app panel" };
            url = target;
          } else {
            // An app of this computer is shown inside Uno Work from the
            // computer itself — even when it is also on the internet (that
            // is the separate, explicit "Show on the internet").
            const link = appLinkFor(deps, app);
            const widget = app.widget !== null && app.widget !== undefined;
            if (deps.hostedMachine && deps.personWindowOpen) {
              const open = yield* deps.personWindowOpen;
              // Never the computer's own browser instead: the person would
              // get a stream of it ("You're in control"), not their app.
              if (!open) {
                return {
                  ok: true,
                  opened: null,
                  ...(link ? { link } : {}),
                  note: appNotShownNote(app.name, link, widget),
                };
              }
            }
            // Just registered: Uno starts it within ~20 s. Wait for it here,
            // so the panel shows the app, not "nothing is running yet".
            if (app.status !== "running" && app.canStart && app.source === "manifest") {
              app = yield* waitForAppRunning(deps, app);
            }
            shownApp = {
              name: app.name,
              link,
              notRunning:
                app.status === "running"
                  ? null
                  : `${app.name} isn't running yet (status: ${app.status}), so the panel says nothing is running on port ${app.port} for now. Look at app_logs for "${app.id}", fix it or app_start it, then open_in_panel again.`,
            };
            url =
              appLocalAddress(app, str(args, "path") ?? (yield* manifestOpenPath(deps, app))) ??
              local;
          }
        }
        if (url !== undefined && !isCompleteHttpUrl(url)) {
          return yield* toolError(
            `"${url}" is not a complete address. Pass the whole URL with host and port, e.g. "http://localhost:8124/", or use appId.`,
          );
        }
        if (url !== undefined && appId === undefined) {
          localOnly = deps.hostedMachine && isLocalAddress(url);
        }
        const ownSite =
          url !== undefined && appId === undefined ? yield* ownSitePanelLink(deps, url) : null;
        const opened = yield* deps
          .bridge({
            method: "POST",
            path: "/api/browser/open",
            body: {
              ...(url !== undefined
                ? { url: (ownSite?.people ? undefined : ownSite?.url) ?? url }
                : { file: resolveUserPath(file!, deps) }),
              ...(str(args, "scope") ? { scope: str(args, "scope") } : {}),
            },
            ...(url !== undefined ? { timeoutMs: 30_000 + BROWSER_FIRST_USE_MS + 10_000 } : {}),
          })
          .pipe(Effect.flatMap(bridgeOk));
        // A cloud computer's localhost went to the person's own panel
        // ("Your site", browserCommandRouter.decideBrowserOpenUrlTarget).
        const inPanel =
          url !== undefined &&
          typeof opened === "object" &&
          opened !== null &&
          (opened as { where?: unknown }).where === "panel";
        if (inPanel && shownApp) {
          return {
            ok: true,
            opened: shownApp.name,
            where: "the person's panel, inside Uno Work",
            ...(shownApp.link ? { link: shownApp.link } : {}),
            note:
              shownApp.notRunning ??
              `Done: the person sees ${shownApp.name} in their panel, live from this computer (they can comment on it). It is also in their Apps on Home${shownApp.link ? `, and this link opens it in their Uno Work: ${shownApp.link}` : ""}. Nothing to publish and no address to ask for. To look at the page yourself: browser_command openUrl ${url}.`,
          };
        }
        if (inPanel) {
          return {
            ok: true,
            opened: url,
            where: "the person's panel",
            note: "This opened in the person's panel as their site: their own browser shows this computer's page through Uno, with live reload, and they can comment on any part of it. It is not open in the computer's browser: to click or read the page yourself, first browser_command openUrl with the same address. Only if they ask for a public link (a phone, other people), offer app_show_on_internet (they approve it).",
          };
        }
        if (shownApp && deps.hostedMachine) {
          return {
            ok: true,
            opened: null,
            ...(shownApp.link ? { link: shownApp.link } : {}),
            note: appNotShownNote(shownApp.name, shownApp.link, false),
          };
        }
        if (url !== undefined && localOnly) {
          return {
            ok: true,
            opened: url,
            note: "Uno Work isn't open on the person's screen, so this opened in this computer's own browser (for you: browser_command). To show the person something you built, register it as an app (app_register) and open it with open_in_panel appId: it opens inside their Uno Work.",
          };
        }
        if (url !== undefined && shownApp?.notRunning) {
          return { ok: true, opened: url, note: shownApp.notRunning };
        }
        if (url !== undefined && ownSite?.people) {
          // Where the page went is decided by code (decideBrowserOpenUrlTarget):
          // on a cloud computer an internet address opens in its own browser.
          return {
            ok: true,
            opened: url,
            note: deps.hostedMachine
              ? "This page opens only for its list of people. On this cloud computer it opened in the computer's own browser, not on the person's screen: give the person its address — they open it and sign in with their email."
              : "This page opens only for its list of people: the panel asks the person to sign in with their email first, as everyone on the list does.",
          };
        }
        if (url !== undefined && ownSite && !ownSite.people) {
          return {
            ok: true,
            opened: url,
            note: ownSite.frontPageOnly
              ? "This is the person's own protected site: it opened by a key link, without the password, on its front page. The panel stays signed in to it now; open_in_panel the same address again to show that page."
              : "This is the person's own protected site: it opened by a key link, without the password.",
          };
        }
        return url !== undefined ? { ok: true, opened: url } : opened;
      }),
  },
  {
    name: "image_generate",
    group: "files",
    description:
      "Make a picture from a text description with Uno AI (works in any chat). Saves it in the chat's folder under images/ and shows it in the right panel; returns the file path to use next (e.g. in a site, a document, a post). Paid from the person's AI hours (or some balance when hours run out), up to 20 pictures a day: make one, look, then refine — no batches. Pick `model` for the job: `design` (default, about 2 minutes) for posters, banners, logos and anything with text or layout; `photo` (about 30 seconds) for realistic photos; `standard` (under a minute) for everyday illustrations and pictures for a site or post; `fast` (seconds, cheapest) for drafts and quick variants. Past 5 `design` and `photo` pictures a day it makes `standard`; the answer's `model` shows which one ran.",
    inputSchema: {
      type: "object",
      properties: {
        prompt: {
          type: "string",
          maxLength: IMAGE_PROMPT_MAX_CHARS,
          description: "What to draw: subject, style, colours, text on it (if any).",
        },
        size: { type: "string", enum: [...IMAGE_SIZES] },
        model: {
          type: "string",
          enum: [...IMAGE_MODELS],
          description: `Which picture model fits the job; ${IMAGE_DEFAULT_MODEL} when unsure.`,
        },
      },
      required: ["prompt"],
      additionalProperties: false,
    },
    level: "change",
    approvalTitle: (args) => `Make a picture: ${(str(args, "prompt") ?? "").slice(0, 80)}`,
    // No card for a call that can't work (pictures aren't on for this account).
    prepare: (deps) =>
      (deps.images?.available ?? Effect.succeed(deps.images !== undefined)).pipe(
        Effect.flatMap((available) =>
          available ? Effect.void : Effect.fail(toolError(NO_PICTURES_MESSAGE)),
        ),
      ),
    run: (deps, args) =>
      Effect.gen(function* () {
        if (!deps.images) {
          return yield* toolError(NO_PICTURES_MESSAGE);
        }
        const prompt = (str(args, "prompt") ?? "").trim();
        if (prompt.length === 0) return yield* toolError("Describe the picture in prompt.");
        const size = str(args, "size");
        const model = str(args, "model") ?? IMAGE_DEFAULT_MODEL;
        const image = yield* deps.images.generate({ prompt, model, ...(size ? { size } : {}) });
        const folder = deps.caller.cwd ?? deps.home;
        const file = yield* Effect.tryPromise({
          try: () => saveGeneratedImage({ folder, prompt, image }),
          catch: (cause) =>
            toolError(
              `The picture was made but could not be saved: ${cause instanceof Error ? cause.message : String(cause)}`,
            ),
        });
        const opened = yield* deps
          .bridge({ method: "POST", path: "/api/browser/open", body: { file } })
          .pipe(
            Effect.map((reply) => reply.status >= 200 && reply.status < 300),
            Effect.orElseSucceed(() => false),
          );
        return {
          ok: true,
          path: file,
          displayPath: displayPath(file, deps.home),
          shownInPanel: opened,
          ...(image.model ? { model: image.model } : {}),
          ...(image.costUsd !== null ? { costUsd: image.costUsd } : {}),
        };
      }),
  },
  {
    name: "browser_command",
    group: "person",
    description:
      'Drive the page open in this chat\'s right panel: state (URL, title, visible text), screenshot, click, clickText, type, press, navigate, reload, back, forward, evaluate. Prefer precise selectors/text; never print passwords or private fields. requestHelp (with `text`: what the person should do — sign in, captcha, 2FA code, a payment or a choice only they can make) hands the browser to the person and waits until they hand it back (default 10 min). On a new cloud computer the browser is set up on first use (~30–60 s): a reply saying it is being set up means do something else and retry after the given seconds. To sign in to a site, pass only {"login": "<domain>"} (e.g. "x.com"): Uno fills the password the person saved in Uno Work itself — you never see it — and answers signed_in / not_signed_in / needs_help; with no saved password or a 2FA code the person is asked to finish. Never type passwords yourself. Never sign in to Claude (claude.ai, Anthropic) or ChatGPT (chatgpt.com, OpenAI) for the person, not even with requestHelp: their own Claude Code or Codex signs in only with the CLI\'s own link in Uno Work — tell them to press "Sign in to Claude Code" (or Codex) on Home or in Settings → AI.',
    inputSchema: {
      type: "object",
      properties: {
        login: {
          type: "string",
          maxLength: 300,
          description:
            'Sign in to this site with the saved password, e.g. "x.com". Use alone, without command.',
        },
        command: {
          type: "string",
          enum: [
            "state",
            "screenshot",
            "openUrl",
            "navigate",
            "click",
            "clickText",
            "type",
            "press",
            "reload",
            "back",
            "forward",
            "evaluate",
            "requestHelp",
          ],
        },
        url: {
          type: "string",
          description: 'For openUrl/navigate: a complete address, e.g. "http://localhost:3000/".',
        },
        selector: { type: "string", maxLength: 2000 },
        text: { type: "string", maxLength: 16000 },
        value: { type: "string", maxLength: 16000 },
        key: { type: "string", maxLength: 200 },
        script: { type: "string", maxLength: 32000 },
        fullPage: { type: "boolean" },
        // requestHelp waits for a person; the harness gives a tool call 15 min.
        timeoutMs: { type: "integer", minimum: 0, maximum: 840000 },
      },
      additionalProperties: false,
    },
    // requestHelp only asks the person — it is its own approval.
    level: (args) =>
      args.command === "state" || args.command === "screenshot" || args.command === "requestHelp"
        ? "safe"
        : "change",
    approvalTitle: (args) =>
      str(args, "login") !== undefined
        ? `Sign in to ${str(args, "login")} with your saved password`
        : `Browser: ${str(args, "command")} ${str(args, "url") ?? str(args, "selector") ?? str(args, "text") ?? ""}`.trim(),
    run: (deps, args) => {
      const login = str(args, "login");
      if (login !== undefined) {
        if (Object.keys(args).some((key) => key !== "login" && key !== "timeoutMs")) {
          return Effect.fail(toolError('Use {"login": "<domain>"} alone, without command.'));
        }
        return deps
          .bridge({
            method: "POST",
            path: "/api/browser/login",
            body: { site: login },
            // Two fills + the person's help (10 min) + first browser setup.
            timeoutMs: 600_000 + 60_000 + BROWSER_FIRST_USE_MS + 10_000,
          })
          .pipe(Effect.flatMap(bridgeOk));
      }
      if (str(args, "command") === undefined) {
        return Effect.fail(toolError('Give a command, or {"login": "<domain>"} to sign in.'));
      }
      return deps
        .bridge({
          method: "POST",
          path: "/api/browser/command",
          body: args,
          timeoutMs:
            (num(args, "timeoutMs") ?? (args.command === "requestHelp" ? 600_000 : 30_000)) +
            BROWSER_FIRST_USE_MS +
            10_000,
        })
        .pipe(
          Effect.flatMap(bridgeOk),
          Effect.map((result) => {
            const data = (result as { data?: { dataUrl?: unknown } } | null)?.data;
            const dataUrl = typeof data?.dataUrl === "string" ? data.dataUrl : null;
            // Only the header goes through the regex: a big payload overflows its stack.
            const match = dataUrl ? /^data:(image\/[a-z]+);base64,/.exec(dataUrl) : null;
            if (!dataUrl || !match) return result;
            const { dataUrl: _omit, ...meta } = data as Record<string, unknown>;
            return new McpContent([
              { type: "image", mimeType: match[1], data: dataUrl.slice(match[0].length) },
              {
                type: "text",
                text: JSON.stringify({ ...(result as object), data: meta }),
              },
            ]);
          }),
        );
    },
  },
  {
    name: "request_secret",
    group: "person",
    description:
      "Ask the person for a secret (API key, token, password) through a masked field in Uno Work. The value is written to the project's .env (or .env.<x>), not the chat; read it from there, never print it. Waits up to 90 s for the answer; if the person isn't there it returns queued: true — the request stays open for them (Inbox + their messenger), so don't ask again or ask in chat: tell them in one line what to paste and where to get it, finish what you can without it, and end your turn — their answer arrives in this chat as a message. If the person said they will give it later, pass wait: false: the field appears and you go on at once. Use this instead of ever asking for a secret in chat.",
    inputSchema: {
      type: "object",
      properties: {
        name: {
          type: "string",
          pattern: "^[A-Za-z_][A-Za-z0-9_]*$",
          maxLength: 128,
          description: "Env variable name, e.g. OPENAI_API_KEY.",
        },
        description: {
          type: "string",
          maxLength: 500,
          description: "What it is and where to get it — the person reads this.",
        },
        targetFile: {
          type: "string",
          pattern: "^\\.env(\\.[A-Za-z0-9_.-]+)?$",
        },
        wait: {
          type: "boolean",
          description:
            "false: don't wait for the answer (the person said they'll give it later). Default true.",
        },
      },
      required: ["name"],
      additionalProperties: false,
    },
    level: "safe",
    run: (deps, args) =>
      deps
        .bridge({
          method: "POST",
          path: "/api/secrets/request",
          body: {
            name: str(args, "name"),
            ...(str(args, "description") ? { description: str(args, "description") } : {}),
            ...(str(args, "targetFile") ? { targetFile: str(args, "targetFile") } : {}),
            ...(deps.caller.cwd ? { cwd: deps.caller.cwd } : {}),
            // "I'll give the token later": the field appears, the turn goes on.
            ...(args.wait === false ? { timeoutMs: 0 } : {}),
          },
          timeoutMs: 5 * 60_000,
        })
        .pipe(Effect.flatMap(bridgeOk)),
  },

  {
    name: "project_keys",
    group: "person",
    description:
      "The keys (API keys, tokens) of this chat's project, by name — never values: which are in its .env here and which travel with the project in the Uno vault (a project On all my computers gets them in its .env on every computer by itself). load: true re-reads the vault's keys into .env now (after the person added one on another computer). Read values from .env; never print them. A missing key: request_secret, by its exact name (if the person kept it on another computer, the card offers to send just that one).",
    inputSchema: {
      type: "object",
      properties: {
        load: {
          type: "boolean",
          description: "true: write the vault's keys into the project's .env now.",
        },
      },
      additionalProperties: false,
    },
    level: "safe",
    run: (deps, args) =>
      Effect.gen(function* () {
        const keys = deps.projectKeys;
        if (!keys) return yield* toolError("Project keys aren't available on this computer.");
        const refusal = yield* keys.refusal;
        if (refusal !== null) return yield* toolError(refusal);
        const cwd = deps.caller.cwd;
        if (!cwd) return yield* toolError("This chat has no project folder.");
        const view =
          args.load === true
            ? yield* keys.load(cwd).pipe(Effect.mapError((error) => toolError(error.message)))
            : yield* keys.list(cwd).pipe(Effect.mapError((error) => toolError(error.message)));
        if (view === null) {
          return {
            project: null,
            note: "This chat's folder isn't a project in Uno Work: keys are only in its .env.",
          };
        }
        return {
          synced: view.synced,
          keys: view.secrets.map((secret) => ({
            name: secret.name,
            inEnvFile: secret.inFile,
            travelsWithProject: secret.inVault,
          })),
          ...(view.vaultError ? { vaultError: view.vaultError } : {}),
          note: view.synced
            ? "Keys travel with the project, never in its files. Values are in .env: read them from there, never print them."
            : "This project isn't On all my computers: its keys stay in this computer's .env.",
        };
      }),
  },

  {
    name: "watch_pull_request",
    group: "person",
    description:
      "Dev mode. Watch an open pull request of this chat, keeping it with the chat if needed. Uno Work wakes you here when a check fails, the required checks pass, someone else comments or reviews, or the branch starts to conflict. Handle old comments first: only later ones wake you. After this call, end your turn. The watch stays on after each wake, so don't call this again on a wake. A wake is not a decision to merge. watching: false stops it when you hand the work back to the person. Without repository and number it means this chat's open pull request.",
    inputSchema: {
      type: "object",
      properties: {
        repository: { type: "string", minLength: 3, maxLength: 200 },
        number: { type: "integer", minimum: 1 },
        watching: { type: "boolean", description: "false stops watching. Default true." },
      },
      additionalProperties: false,
    },
    level: "safe",
    run: (deps, args) =>
      Effect.gen(function* () {
        const pullRequests = deps.pullRequests;
        if (!pullRequests) return yield* toolError("Pull requests aren't available here.");
        const threadId = deps.caller.threadId;
        const number = num(args, "number");
        const repository = str(args, "repository");
        const watching = args.watching !== false;
        const linked = yield* pullRequests
          .linked(threadId)
          .pipe(Effect.mapError((error) => toolError(error.message)));
        const open = linked.filter((link) => link.open);
        const target =
          number !== undefined
            ? {
                repository:
                  repository ??
                  linked.find((link) => link.number === number)?.repository ??
                  linked[0]?.repository,
                number,
              }
            : open.length === 1
              ? open[0]
              : undefined;
        if (target?.repository === undefined) {
          return yield* toolError(
            open.length > 1
              ? "This chat has several open pull requests: pass repository and number."
              : "No pull request here yet: pass repository and number.",
          );
        }
        yield* pullRequests
          .setWatch({
            threadId,
            repository: target.repository,
            number: target.number,
            watching,
          })
          .pipe(Effect.mapError((error) => toolError(error.message)));
        return {
          ok: true,
          repository: target.repository,
          number: target.number,
          watching,
          note: watching ? "End your turn now; you'll be woken on the next change." : undefined,
        };
      }),
  },

  {
    name: "assistant_connect",
    group: "person",
    description:
      'The person\'s own assistant: this computer already has one, "Uno" (the pinned chat: memory, schedules, Telegram). Use this whenever they want a personal assistant, secretary, reminders, a morning plan or "something like OpenClaw" — instead of building a bot or app. Without arguments: is its Telegram linked, are Gmail & Calendar connected, and what to tell the person. open: "telegram" connects its Telegram: FIRST call for a new assistant — it puts a "Create your assistant\'s bot" card in this chat (Open @BotFather → /newbot → name it → paste the token; the token goes into the assistant\'s settings, never a file) and returns at once, so you set the rest up meanwhile; when its bot is already there it shows the Start step instead.',
    inputSchema: {
      type: "object",
      properties: {
        open: {
          type: "string",
          enum: ["telegram"],
          description:
            "telegram: the assistant's own bot — the token card in this chat, or the Start step once the bot is there.",
        },
      },
      additionalProperties: false,
    },
    level: "safe",
    run: (deps, args) =>
      Effect.gen(function* () {
        if (!deps.assistant) {
          return yield* toolError(
            "The assistant isn't reachable from this chat. Tell the person to open Uno in the sidebar, then Connect, Telegram.",
          );
        }
        const status = yield* deps.assistant.status;
        const asked = str(args, "open") === "telegram" ? "telegram" : null;
        let step: AssistantTelegramStep | null = null;
        if (asked === "telegram" && !status.telegramLinked) {
          if (status.telegramBot === "own" || !deps.assistant.requestBotToken) {
            step = (yield* deps.assistant.openTelegram).ok ? "start-window" : "no-window";
          } else {
            // No bot yet, or Uno's shared one with no chat: its own bot first.
            yield* deps.assistant.requestBotToken;
            step = "token-card";
          }
        }
        return {
          assistant: status.chat?.title?.trim() || "Uno",
          chatId: status.chat?.id ?? null,
          telegram: {
            linked: status.telegramLinked,
            bot: status.telegramBot,
            ...(step !== null ? { step } : {}),
          },
          gmail: (() => {
            const gmail = status.tools?.find((tool) => tool.provider === "gmail");
            return gmail
              ? gmail.connected
                ? "connected"
                : gmail.available
                  ? "not connected"
                  : "not available yet"
              : "not available yet";
          })(),
          tellThePerson: assistantConnectAdvice({ status, asked, step }),
        };
      }),
  },

  {
    name: "assistant_move",
    group: "person",
    description:
      'Move an assistant of THIS computer to another computer of the person\'s Uno account, when they want it to live elsewhere ("move Uno to stage-work"). Everything that makes it the same assistant goes along: its folder (memory, rules, skills), settings (role, permission level, model), its own Telegram bot / Slack app, pending reminders and its automations; a text copy of its chats goes into its folder (history/), and the chats stay readable here. `to`: the other computer — its name or id from account_overview ("stage-work", "box-2531"). `assistant`: its name; leave it out for Uno. Copy, check there, then switch: a failure changes nothing here. Uno\'s shared bot / Slack app belongs to a computer: when the result lists `relink`, tell the person to connect it again there (one tap). It takes up to a few minutes.',
    inputSchema: {
      type: "object",
      properties: {
        to: {
          type: "string",
          minLength: 1,
          description: "The computer it moves to: its name or id from account_overview.",
        },
        assistant: {
          type: "string",
          minLength: 1,
          description: "Which assistant of this computer (its name); leave it out for Uno.",
        },
      },
      required: ["to"],
      additionalProperties: false,
    },
    level: "change",
    approvalTitle: (args) =>
      `Move ${str(args, "assistant") ?? "Uno"} to ${str(args, "to") ?? "another computer"}`,
    approvalDetail: () =>
      "Its memory, settings, own bot, reminders and automations go there, and it stops answering here. Its old chats stay readable here.",
    run: (deps, args) =>
      Effect.gen(function* () {
        if (!deps.assistantMove) {
          return yield* toolError("Moving assistants isn't in this Uno Work. Update it first.");
        }
        return yield* deps.assistantMove({
          assistant: str(args, "assistant") ?? null,
          to: str(args, "to") ?? null,
        });
      }),
  },

  {
    name: "assistant_groups",
    group: "person",
    description:
      'Who the assistant answers in Telegram groups (its own bot, see assistant_connect, or Uno\'s bot). Without arguments: the groups its bot answers in — name, who is heard ("me": only the owner; "selected": the owner and the people picked; "everyone": every member) and the people seen writing there — plus groups waiting to be added. To change one: `group` (its name or chat id) and `access`; with "selected" pass `people` (the full list: names, @usernames or Telegram user ids as listed), or `add` / `remove` to change the list by a few people. A waiting group is added by the same call. Change it only the way the person asked. People other than the owner talk in a chat of their own: the bot\'s commands don\'t work for them and anything the assistant does there waits for the owner\'s OK. To get a group listed, the person adds the bot to the group and calls it there once ("@bot hi"). A person shows up in a group\'s list after they write to the bot there. For the bot to hear its name without @, the person turns off Group Privacy in @BotFather (Bot Settings). Through Uno\'s bot, `hear_all: true` lets the assistant follow the whole conversation of that group (the owner\'s choice per group).',
    inputSchema: {
      type: "object",
      properties: {
        group: {
          type: "string",
          minLength: 1,
          description: "The group's name as listed, or its chat id (starts with a minus).",
        },
        access: {
          type: "string",
          enum: ["me", "selected", "everyone"],
          description:
            "me: only the owner. selected: the owner and `people`. everyone: any member.",
        },
        people: {
          type: "array",
          items: { type: "string", minLength: 1 },
          maxItems: 200,
          description: "With selected: the whole list of people heard besides the owner.",
        },
        add: {
          type: "array",
          items: { type: "string", minLength: 1 },
          maxItems: 50,
          description: "People to add to the selected list.",
        },
        remove: {
          type: "array",
          items: { type: "string", minLength: 1 },
          maxItems: 50,
          description: "People to take off the selected list.",
        },
        hear_all: {
          type: "boolean",
          description:
            "Uno's bot only: true — the assistant also gets the group's messages that don't call it; false — only calls.",
        },
      },
      additionalProperties: false,
    },
    level: (args) => (assistantGroupsChanges(args) ? "change" : "safe"),
    run: (deps, args) =>
      Effect.gen(function* () {
        const groups = deps.assistant?.groups;
        if (!groups) {
          return yield* toolError(
            "Telegram groups aren't reachable from this chat. Tell the person to open Settings, Assistant, Telegram.",
          );
        }
        const view = yield* groups.list;
        if (!view.supported) {
          return {
            supported: false,
            groups: [],
            waiting: [],
            tellThePerson: [
              "Groups don't work through Uno's shared bot for this account yet: they need the assistant's own bot. Create it first (assistant_connect with open: \"telegram\").",
            ],
          };
        }
        if (!assistantGroupsChanges(args)) return assistantGroupsAnswer(view);

        const wanted = str(args, "group")?.trim() ?? "";
        if (wanted.length === 0) {
          return yield* toolError("Say which group: pass `group` (its name or chat id).");
        }
        const known = [
          ...view.groups.map((entry) => ({ chatId: entry.chatId, title: entry.title })),
          ...view.pending,
        ];
        const fold = (value: string) => value.trim().toLowerCase();
        const matches = known.filter(
          (entry) =>
            entry.chatId === wanted || (entry.title !== null && fold(entry.title) === fold(wanted)),
        );
        if (matches.length !== 1) {
          const names = known.map((entry) => entry.title ?? entry.chatId).join(", ");
          return yield* toolError(
            matches.length > 1
              ? `Several groups are called "${wanted}": pass its chat id instead.`
              : known.length === 0
                ? 'No groups yet. The person adds the bot to the group and calls it there once ("@bot hi"); then the group is listed here.'
                : `No group "${wanted}" here. Known: ${names}. A new one shows up after the person calls the bot in it once.`,
          );
        }
        const target = matches[0]!;
        const current = view.groups.find((entry) => entry.chatId === target.chatId);
        const people = current?.people ?? [];
        const asked = (key: string) => strings(args, key);
        const explicit = str(args, "access");
        const onlyHearAll = ["access", "people", "add", "remove"].every(
          (key) => args[key] === undefined,
        );
        const members: ManagerTelegramGroupMembers = onlyHearAll
          ? (current?.members ?? "owners")
          : explicit === "me"
            ? "owners"
            : explicit === "everyone"
              ? "anyone"
              : // "selected", or only people named: that is the selected list.
                "selected";
        const full = resolveGroupPeople(people, asked("people"));
        const added = resolveGroupPeople(people, asked("add"));
        const removed = resolveGroupPeople(people, asked("remove"));
        const unknown = [...full.unknown, ...added.unknown, ...removed.unknown];
        if (unknown.length > 0) {
          return yield* toolError(
            `Not seen in this group yet: ${unknown.join(", ")}. They write to the bot there once ("@bot hi") and appear in the list; or pass their Telegram user id (a number).`,
          );
        }
        const before = people.filter((person) => person.selected).map((person) => person.id);
        const base = args["people"] !== undefined ? full.userIds : before;
        const userIds = [...new Set([...base, ...added.userIds])].filter(
          (id) => !removed.userIds.includes(id),
        );
        if (members === "selected" && userIds.length === 0) {
          return yield* toolError(
            'With selected, name at least one person in `people`. For nobody but the owner use access: "me".',
          );
        }
        const hearAll = typeof args["hear_all"] === "boolean" ? args["hear_all"] : undefined;
        if (hearAll !== undefined && view.bot !== "shared") {
          return yield* toolError(
            "hear_all is for Uno's bot. With the assistant's own bot, turn off Group Privacy in @BotFather instead.",
          );
        }
        const outcome = yield* groups.set({
          chatId: target.chatId,
          members,
          userIds,
          ...(hearAll === undefined ? {} : { hearAll }),
        });
        if (!outcome.ok) return yield* toolError(outcome.error);
        return { changed: target.title ?? target.chatId, ...assistantGroupsAnswer(outcome.result) };
      }),
  },

  // Sites
  {
    name: "site_publish",
    group: "sites",
    description: `Publish a static website from a folder (with index.html) or a single HTML file (published with its folder) to a public https address on Uno. Anyone can open it, unless you pass a password or people. It runs without asking — just do it when the person wants a site (they can Unpublish it in Apps & sites; you can with site_unpublish). Only built pages go up (a dist/ or public/ folder of a project; keys and .env never do); the result lists files that were left out — tell the person in one line which stayed on the computer, and stop there: never suggest a way to get a key or secret file published (renaming, moving, packing it). Only if the person says on their own that such a file holds no secrets, help with it. Republishing the same slug updates the site. ${PEOPLE_RULE} A page that is personal by nature (a schedule, notes, family or client details) and nobody named is the one case to ask first, once, with show_card choice: everyone, with a password, or only certain people (emails or a company domain); pass the answer right here (\`password\` or \`protect: true\`, or emails/domains), so the site is protected from its first second — not afterwards. The result's \`openUrl\` opens a protected site without typing the password: give the person that link and don't write the password in the chat. A landing page, a business site or a menu goes up open without the question, and a password is never set silently. A big site can take a few minutes: the call waits until it is live. After publishing a site with a form, say that new entries arrive at the person's email and give them \`entriesUrl\` from the result.`,
    inputSchema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          minLength: 1,
          description: "Folder or .html file, e.g. ~/projects/site/dist.",
        },
        slug: {
          type: "string",
          pattern: "^[a-z0-9][a-z0-9-]{0,29}$",
          description: "Site name: lowercase letters, digits, dashes.",
        },
        password: {
          type: "string",
          minLength: 10,
          maxLength: 128,
          description:
            "Protect the site with this password (10–128 characters) from the moment it is published.",
        },
        protect: {
          type: "boolean",
          description:
            "true without `password`: protect the site with a generated readable password.",
        },
        ipAllowlist: {
          type: "array",
          maxItems: 50,
          items: { type: "string", minLength: 1, maxLength: 64 },
          description:
            'Only these IPs or networks may open the site, e.g. ["203.0.113.7", "10.0.0.0/8"]. Only when the person asks for it.',
        },
        ...PEOPLE_ARG_SCHEMA,
      },
      required: ["path"],
      additionalProperties: false,
    },
    // A plain static site goes up without an Allow (02.10, Unpublish is one
    // click in Apps & sites); with a list of people it is a change
    // (`changesWhoOpens`). A "Cautious" assistant asks (the card's title).
    level: "safe",
    approvalTitle: (args) =>
      str(args, "slug") ? `Publish site “${str(args, "slug")}”` : "Publish a site",
    approvalDetail: (args) =>
      namesPeople(args)
        ? `${str(args, "path")} · only ${describePeopleArgs(args)} can open it`
        : str(args, "path"),
    run: (deps, args) =>
      Effect.gen(function* () {
        const asked = str(args, "password") !== undefined || bool(args, "protect") === true;
        const people = yield* peopleOfArgs(args, { password: asked, fail: toolError });
        const password =
          str(args, "password") ??
          (bool(args, "protect") === true ? readablePassword() : undefined);
        const ipAllowlist = strArray(args, "ipAllowlist")?.filter((entry) => entry.trim() !== "");
        // Listed people: hosting must know the mode before anything goes up
        // (an older console ignores the list and the page would be open).
        const before = people ? yield* probeSiteAccess(deps, str(args, "slug")) : null;
        if (before !== null) yield* requirePeopleMode(before, toolError);
        const site = yield* asToolError(
          deps.files.publishSite({
            path: resolveUserPath(str(args, "path")!, deps),
            ...(str(args, "slug") ? { slug: str(args, "slug")! } : {}),
            ...(password ? { password } : {}),
            ...(ipAllowlist && ipAllowlist.length > 0 ? { ipAllowlist } : {}),
            ...(people ? { accessEmails: people.emails, accessDomains: people.domains } : {}),
          }),
        );
        // Sites shows "Made in chat …": one click back to where it was made.
        yield* Effect.promise(() =>
          recordSiteChat(deps.home, site.slug, {
            threadId: deps.caller.threadId,
            title: deps.caller.threadTitle,
          }),
        );
        // Listed people: hosting (or the site itself) must confirm it. A site
        // this call created and hosting didn't confirm is closed at once.
        const confirmed = people
          ? yield* confirmSitePeople(deps, site, {
              createdNow: before?.kind === "none",
              fail: toolError,
              known: people,
            })
          : null;
        // A list took the place of the site's password (review 18.12).
        const passwordGone =
          confirmed !== null && before?.kind === "site" && before.view.mode === "password";
        // The agent gets a link that opens the site, so no password lands in a chat.
        const opened: typeof site & SiteAccess = password
          ? yield* withOpenLink(deps, site, password)
          : site;
        const shared = confirmed ? peopleResult(confirmed) : null;
        // Republished without a list: hosting keeps the site's people.
        const keptPeople = !people && !password && site.access?.mode === "people";
        const notes = [
          ...(shared ? [shared.note] : opened.note ? [opened.note] : []),
          ...(keptPeople
            ? [
                "This site still opens only for its list of people (sites_list shows it; site_set_access changes it). Don't call it public.",
              ]
            : []),
          // The moment the agent decides what to say about the files left out.
          ...((site.skippedCount ?? 0) > 0 ? [SITE_SKIPPED_NOTE] : []),
        ];
        return {
          ...opened,
          ...shared,
          ...(notes.length > 0 ? { note: notes.join(" ") } : {}),
          ...(passwordGone ? { replacedPassword: true, passwordNote: PASSWORD_REPLACED_NOTE } : {}),
          // Where the person sees every form entry of this site (flows v2, C5).
          entriesUrl: siteEntriesUrl(site.slug),
        };
      }),
  },
  {
    name: "site_unpublish",
    group: "sites",
    description:
      "Take a published site off the internet: its address stops working and its files are removed from Uno (the folder on this computer stays; site_publish puts it back). Use it when the person asks to unpublish, remove or take down a site. The person always approves; their Allow takes it down. Find the slug with sites_list.",
    inputSchema: {
      type: "object",
      properties: { slug: siteSlugArg },
      required: ["slug"],
      additionalProperties: false,
    },
    level: "sensitive",
    approvalTitle: (args) => `Unpublish ${siteUrl(str(args, "slug") ?? "")}`,
    approvalDetail: () =>
      "The address stops working for everyone and the site's files are removed from Uno. The folder on your computer stays.",
    approvalClientAction: (args) => ({
      kind: "site-unpublish",
      slug: str(args, "slug")!,
      url: siteUrl(str(args, "slug")!),
    }),
    prepare: (deps, args) =>
      siteIsListed(deps, str(args, "slug")!).pipe(
        Effect.flatMap((listed) =>
          listed
            ? Effect.void
            : Effect.fail(
                toolError(
                  `There is no site “${str(args, "slug")}” on this account (see sites_list): nothing to unpublish.`,
                ),
              ),
        ),
      ),
    run: (deps, args) =>
      Effect.gen(function* () {
        const slug = str(args, "slug")!;
        // On Allow the person's Uno Work takes the site down with their own
        // Uno session (a computer's token may not delete sites): it answers
        // the approval first and deletes right after, so give it a moment.
        // Then try as the computer for the case their Uno Work couldn't.
        let listed = yield* siteIsListed(deps, slug);
        const waitMs = deps.clientActionWaitMs ?? SITE_UNPUBLISH_WAIT_MS;
        for (let waited = 0; listed && waited < waitMs; waited += SITE_UNPUBLISH_POLL_MS) {
          yield* Effect.sleep(Duration.millis(SITE_UNPUBLISH_POLL_MS));
          listed = yield* siteIsListed(deps, slug);
        }
        if (listed && deps.console) {
          const reply = yield* deps.console
            .request({ method: "DELETE", path: sitePath(slug) })
            .pipe(Effect.orElseSucceed(() => null));
          if (
            reply !== null &&
            ((reply.status >= 200 && reply.status < 300) || reply.status === 404)
          ) {
            listed = false;
          }
        }
        if (listed) {
          return yield* toolError(
            `${siteUrl(slug)} is still online: the person allowed it, but a computer may not take sites down and their Uno Work couldn't do it from where they answered. Tell them to press Unpublish next to the site in Apps & sites → Sites (or on the Sites page of the Uno console). Don't retry.`,
          );
        }
        yield* Effect.promise(() => forgetSiteChat(deps.home, slug));
        yield* Effect.promise(() => forgetReport(deps.home, slug));
        return {
          ok: true,
          slug,
          note: `${siteUrl(slug)} is off the internet. The folder on this computer is untouched; site_publish puts it back.`,
        };
      }),
  },
  {
    name: "sites_list",
    group: "sites",
    description:
      "The person's published websites on Uno: name (slug), address, who can open it (`access`: public, password, or people: how many addresses and which company domains), size. Use it to find the slug for site_set_password, site_set_access, site_open_link, site_forms_set and site_unpublish. `reports` are the latest reports of this computer (report_publish): for an expired one, site_open_link makes a new link.",
    inputSchema: noArgs,
    level: "safe",
    run: (deps) =>
      Effect.gen(function* () {
        const body = yield* callConsole(
          deps,
          { method: "GET", path: WORK_SITES_PATH },
          "list the sites",
        );
        const reports = yield* Effect.promise(() => readReports(deps.home));
        return {
          sites: parseWorkSites(body).sites.map((site) => ({
            slug: site.slug,
            url: site.url,
            hasPassword: site.hasPassword,
            ...listedAccess(site),
            customDomain: site.customDomain,
            sizeBytes: site.sizeBytes,
            updatedAt: site.updatedAt,
          })),
          reports: reports
            .slice(-REPORTS_LISTED)
            .toReversed()
            .map((report) => ({
              slug: report.slug,
              title: report.title,
              expiresAt: linkExpiry(report.expiresAtMs),
              ...(report.people
                ? { access: "people", url: report.url, domains: [...report.people.domains] }
                : {}),
            })),
        };
      }),
  },
  {
    name: "site_set_password",
    group: "sites",
    description:
      "Protect an already published site with a password, or remove the password (remove: true; then anyone can open it). For a site you are publishing now, pass `password` to site_publish instead: it is protected from its first second. Do this yourself when the person wants a private site; never tell them to do it by hand. Without a password a readable one is generated. The result has `openUrl`, which opens the site without typing the password: give the person that link, and the password only when they ask for one. A site open to a list of people takes a password only with `replacePeople: true` (when the person asked for a password instead of the list): the list is swapped for the password in one step, the site never open in between. It runs right away; remove a password or replace the people only when the person asked for that.",
    inputSchema: {
      type: "object",
      properties: {
        slug: siteSlugArg,
        password: {
          type: "string",
          minLength: 10,
          maxLength: 128,
          description: "The password visitors type (10–128 characters). Omit to generate one.",
        },
        remove: {
          type: "boolean",
          description: "true removes the password: the site becomes public.",
        },
        replacePeople: {
          type: "boolean",
          description:
            "true on a site open to a list of people: the password replaces the list (everyone with the password can open it). Only when the person asked for that.",
        },
      },
      required: ["slug"],
      additionalProperties: false,
    },
    level: "safe",
    approvalTitle: (args) =>
      bool(args, "remove") === true
        ? `Remove the password from site “${str(args, "slug")}”: anyone can open it`
        : bool(args, "replacePeople") === true
          ? `Replace the people of site “${str(args, "slug")}” with a password`
          : `Protect site “${str(args, "slug")}” with a password`,
    approvalDetail: (args) =>
      bool(args, "remove") === true
        ? siteUrl(str(args, "slug") ?? "")
        : [
            str(args, "password")
              ? `${siteUrl(str(args, "slug") ?? "")} · password: ${str(args, "password")}`
              : `${siteUrl(str(args, "slug") ?? "")} · a new password is generated`,
            bool(args, "replacePeople") === true
              ? "anyone with the password can open it; the listed people's sign-in stops working"
              : null,
          ]
            .filter(Boolean)
            .join(" · "),
    run: (deps, args) =>
      Effect.gen(function* () {
        const slug = str(args, "slug")!;
        const remove = bool(args, "remove") === true;
        const replacePeople = bool(args, "replacePeople") === true;
        if (remove && (str(args, "password") || replacePeople)) {
          return yield* toolError(
            "Pass either a password (with replacePeople when it replaces a list) or remove: true, not both.",
          );
        }
        const password = remove ? "" : (str(args, "password") ?? readablePassword());
        if (!deps.console) return yield* toolError(NOT_LINKED_MESSAGE);
        const reply = yield* deps.console.request({
          method: "PUT",
          path: sitePath(slug, "/password"),
          body: { password, ...(replacePeople ? { replace_people: true } : {}) },
        });
        // The site opens for a list of people (fishcode answers 409
        // PEOPLE_ACCESS_ON): a password would replace that only with
        // replace_people, and a removal has nothing to remove.
        if (reply.status === 409 && consoleErrorCode(reply.body) === "PEOPLE_ACCESS_ON") {
          if (remove) {
            return { slug, url: siteUrl(slug), access: "people", note: PEOPLE_NO_PASSWORD_NOTE };
          }
          return yield* toolError(
            replacePeople ? PEOPLE_TO_PASSWORD_UNSUPPORTED_MESSAGE : PEOPLE_ACCESS_ON_MESSAGE,
          );
        }
        yield* consoleOk(reply, `set the password of site “${slug}”`);
        // What the site is now, as hosting says: never "anyone can open it"
        // for a site that still opens for its people (a console that answers
        // ok without a change), never "protected" when it isn't.
        const now = yield* probeSiteAccess(deps, slug);
        if (remove) {
          if (now.kind === "site" && now.view.mode === "people") {
            return { slug, url: siteUrl(slug), access: "people", note: PEOPLE_NO_PASSWORD_NOTE };
          }
          return {
            slug,
            url: siteUrl(slug),
            hasPassword: false,
            note:
              now.kind === "site" && now.view.mode === "password"
                ? "Uno still shows a password on this site: don't tell the person it is open."
                : now.kind === "unknown"
                  ? "The password is removed."
                  : "Anyone can open the site now.",
          };
        }
        if (now.kind === "site" && now.view.mode === "people") {
          return yield* toolError(
            replacePeople ? PEOPLE_TO_PASSWORD_UNSUPPORTED_MESSAGE : PEOPLE_ACCESS_ON_MESSAGE,
          );
        }
        return yield* withOpenLink(deps, { slug, url: siteUrl(slug), hasPassword: true }, password);
      }),
  },
  // Only listed people open a site (sharePeopleTools.ts, 18.12)
  ...sharePeopleTools({ fail: toolError, slugArg: siteSlugArg }),
  {
    name: "site_open_link",
    group: "sites",
    description:
      "A fresh link that opens a password-protected site or a report at once, without typing a password. Use it when the person says a link expired or asks for the link again; `sites_list` has the slugs of sites and recent reports. Give it as a word inside your text: [отчёт](url). A site or report open to listed people needs none: give its address.",
    inputSchema: {
      type: "object",
      properties: {
        slug: siteSlugArg,
        ttl: {
          type: "integer",
          minimum: 1,
          maximum: SITE_OPEN_LINK_MAX_HOURS,
          description: "Hours the link works. Default 24.",
        },
      },
      required: ["slug"],
      additionalProperties: false,
    },
    level: "safe",
    approvalTitle: (args) => `Make a link to site “${str(args, "slug")}”`,
    approvalDetail: (args) => siteUrl(str(args, "slug") ?? ""),
    run: (deps, args) =>
      Effect.gen(function* () {
        const slug = str(args, "slug")!;
        const ttl = args["ttl"];
        const link = yield* openSiteLink(
          deps,
          slug,
          typeof ttl === "number" ? ttl * 3_600 : SITE_OPEN_LINK_TTL_SECONDS,
        );
        yield* Effect.promise(() => refreshReportLink(deps.home, slug, link));
        return { slug, url: link.url, expiresAt: linkExpiry(link.expiresAtMs) };
      }),
  },
  {
    name: "report_publish",
    group: "sites",
    description: `Publish a Markdown or HTML file as a private page made for a phone, for anything longer than one phone screen: write the result to a .md file, call this, and give the link as a word inside your text: [отчёт](url). The link opens at once, without a password, for 24 hours; after that the person signs in with their Uno account or site_open_link makes a new one. For other people: ${PEOPLE_RULE} Then the link is the page's plain address and never expires. Never name the file or its path to the person. Takes the files send_file may send; the same file from the same chat updates its report and keeps its people. For any other file use send_file.`,
    inputSchema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          minLength: 1,
          description: "The .md or .html file, absolute or from this chat's folder.",
        },
        title: {
          type: "string",
          minLength: 1,
          maxLength: 120,
          description: "Page title. Default: the file's first heading.",
        },
        ...PEOPLE_ARG_SCHEMA,
      },
      required: ["path"],
      additionalProperties: false,
    },
    // Like a plain site: a private page goes up without an Allow; with a list
    // of people it is a change (`changesWhoOpens`). A Cautious assistant asks.
    level: "safe",
    approvalTitle: (args) => `Publish a report: “${str(args, "title") ?? str(args, "path")}”`,
    approvalDetail: (args) =>
      namesPeople(args)
        ? `Only ${describePeopleArgs(args)} can open it (they sign in with their email).`
        : "A private page; the link opens it without a password for a day.",
    run: (deps, args) =>
      Effect.gen(function* () {
        const refusal = deps.presetRefusal ? yield* deps.presetRefusal : null;
        if (refusal !== null) return yield* toolError(refusal);
        const reports = deps.reports;
        if (reports === undefined) {
          return yield* toolError("Reports aren't available here: use send_file.");
        }
        const resolved = yield* reports.resolveFile(str(args, "path")!);
        if (!resolved.ok) return yield* toolError(`Not published: ${resolved.reason}.`);
        const file = resolved.path;
        if (!isReportSource(file)) {
          return yield* toolError(
            "report_publish takes Markdown or HTML (.md, .html, .txt). Send other files with send_file.",
          );
        }
        const { size } = yield* tryFile(() => fsp.stat(file));
        if (size > REPORT_MAX_BYTES) {
          return yield* toolError(
            "This report is bigger than 2 MB: too long to read as a page. Shorten it, or send it with send_file.",
          );
        }
        const page = yield* tryFile(() =>
          buildReportPage({
            file,
            title: str(args, "title"),
            resolve: (image) =>
              Effect.runPromise(
                reports
                  .resolveFile(image)
                  .pipe(Effect.map((found) => (found.ok ? found.path : null))),
              ),
          }),
        );
        const nowMs = Date.now();
        const threadId = deps.caller.threadId;
        const named = yield* peopleOfArgs(args, { password: false, fail: toolError });
        const { slug, fallbackSlug, updating, entries } = yield* pickCheckedReportSlug(
          deps,
          yield* Effect.promise(() => readReports(deps.home)),
          { threadId, source: file, nowMs },
        );
        // The same report again (this chat, this file): who opens it is what
        // hosting says now, not this computer's list — the person may have
        // changed it in Sites or with site_set_access (review 18.12).
        const before = named !== null || updating ? yield* probeSiteAccess(deps, slug) : null;
        if (named !== null) {
          yield* requirePeopleMode(before!, toolError);
          if (!updating) {
            const full = peopleReportsFull(entries);
            if (full !== null) return yield* toolError(full);
          }
        }
        // Only its own report keeps people: a new report never inherits a list.
        const keepPeople =
          named === null && updating && before?.kind === "site" && before.view.mode === "people";
        if (named === null && updating && !keepPeople && before?.kind === "unknown") {
          const recorded = entries.find((entry) => entry.slug === slug);
          if (recorded?.people) {
            return yield* toolError(
              `Couldn't check with Uno who opens this report now (${before.reason}), so it wasn't updated. Try again in a moment.`,
            );
          }
        }
        const site = yield* asToolError(
          reports.publish({
            html: page.html,
            slug,
            // Its people: named now, or kept by hosting (no list, no password sent).
            ...(named
              ? { people: { emails: named.emails, domains: named.domains } }
              : keepPeople
                ? {}
                : { password: newReportPassword() }),
            ...(fallbackSlug !== undefined ? { fallbackSlug } : {}),
          }),
        );
        const entry = { slug: site.slug, threadId, title: page.title, source: file };
        if (named !== null || keepPeople) {
          // Its plain address, for good: the people sign in with their email.
          const createdNow = !updating || before?.kind === "none" || site.slug !== slug;
          const people = yield* confirmSitePeople(deps, site, {
            createdNow,
            fail: toolError,
            known: named ?? (before?.kind === "site" ? before.view : undefined),
            // Closed at once: no line left that points at a page that isn't there.
            onClosed: (closed) =>
              Effect.promise(() =>
                closed === "removed"
                  ? forgetReport(deps.home, site.slug)
                  : recordReport(deps.home, {
                      ...entry,
                      url: "",
                      expiresAtMs: nowMs,
                      createdAtMs: nowMs,
                    }),
              ),
          });
          // A report that was opened by a key link now opens for the list.
          const passwordGone =
            named !== null &&
            updating &&
            before?.kind === "site" &&
            before.view.mode === "password";
          yield* Effect.promise(() =>
            recordReport(deps.home, {
              ...entry,
              url: site.url,
              expiresAtMs: null,
              createdAtMs: nowMs,
              people: { emails: [...people.emails], domains: [...people.domains] },
            }),
          );
          return {
            url: site.url,
            expiresAt: null,
            slug: site.slug,
            title: page.title,
            ...peopleResult(people),
            ...(keepPeople
              ? {
                  note: `${PEOPLE_REPORT_KEPT_NOTE} ${peopleResult(people).note}`,
                }
              : {}),
            ...(passwordGone
              ? { replacedPassword: true, passwordNote: PASSWORD_REPLACED_NOTE }
              : {}),
          };
        }
        const link = yield* openSiteLink(deps, site.slug, SITE_OPEN_LINK_TTL_SECONDS).pipe(
          // Up, but nobody can open it: its slug goes first to the next report.
          Effect.tapError(() =>
            Effect.promise(() =>
              recordReport(deps.home, {
                ...entry,
                url: "",
                expiresAtMs: nowMs,
                createdAtMs: nowMs,
              }),
            ),
          ),
          Effect.mapError((cause) =>
            toolError(
              `The report went up, but no link came back (${cause.message}) Use send_file.`,
            ),
          ),
        );
        yield* Effect.promise(() =>
          recordReport(deps.home, { ...entry, ...link, createdAtMs: nowMs }),
        );
        return {
          url: link.url,
          expiresAt: linkExpiry(link.expiresAtMs),
          slug: site.slug,
          title: page.title,
        };
      }),
  },
  {
    name: "site_forms_get",
    group: "sites",
    description:
      'Where a site\'s form answers go (email, Telegram, webhook) and, when asked, the latest answers. A form on the site works when it posts to /__forms: <form action="/__forms" method="POST">.',
    inputSchema: {
      type: "object",
      properties: {
        slug: siteSlugArg,
        submissions: {
          type: "integer",
          minimum: 0,
          maximum: 50,
          description: "How many latest answers to include (default 0).",
        },
      },
      required: ["slug"],
      additionalProperties: false,
    },
    level: "safe",
    run: (deps, args) =>
      Effect.gen(function* () {
        const slug = str(args, "slug")!;
        const view = yield* callConsole(
          deps,
          { method: "GET", path: sitePath(slug, "/forms") },
          `read the forms of site “${slug}”`,
        );
        const limit = num(args, "submissions") ?? 0;
        if (limit === 0) return { slug, delivery: formsDelivery(view) };
        const list = yield* callConsole(
          deps,
          {
            method: "GET",
            path: sitePath(slug, `/forms/submissions?limit=${limit}`),
          },
          `read the answers of site “${slug}”`,
        );
        return {
          slug,
          delivery: formsDelivery(view),
          submissions: Array.isArray(list.submissions) ? list.submissions : [],
          total: list.total ?? null,
        };
      }),
  },
  {
    name: "site_forms_set",
    group: "sites",
    description:
      "Choose where a site's form answers go: email (the account's own email works at once, another address gets a confirmation link first), telegram: true (returns a link the person opens in Telegram and presses Start), webhookUrl (https, receives JSON). An empty string switches that channel off; an omitted field stays as it is. Set this up yourself when a site has a form; never tell the person to do it by hand. Email and Telegram run right away; a webhookUrl sends answers out of Uno to an outside address: only one the person named.",
    inputSchema: {
      type: "object",
      properties: {
        slug: siteSlugArg,
        email: {
          type: "string",
          maxLength: 254,
          description: 'Address that receives answers, or "" to switch email off.',
        },
        telegram: {
          type: "boolean",
          description: "true: get a link that connects the person's Telegram.",
        },
        webhookUrl: {
          type: "string",
          maxLength: 2048,
          description: 'https URL that receives each answer as JSON, or "" to switch it off.',
        },
        chat: {
          type: "string",
          enum: ["this_chat", "new_chat", "off"],
          description:
            'Each answer also starts work here: "this_chat" (a new message in this chat), "new_chat" (a new chat in this project each time), "off" stops that. Email and the other channels stay as they are.',
        },
        chatInstruction: {
          type: "string",
          maxLength: AUTOMATION_INSTRUCTION_MAX_CHARS,
          description:
            'With chat: what to do with each answer, e.g. "Read the note and propose the change to the report".',
        },
      },
      required: ["slug"],
      additionalProperties: false,
    },
    // Answers to the person's own email / Telegram (email confirms by link)
    // run; an outside address and a form that starts this computer's agent
    // follow the chat's mode. What a visitor writes then runs in Ask mode.
    level: (args) => {
      const webhook = str(args, "webhookUrl")?.trim();
      const chat = str(args, "chat");
      return webhook || (chat !== undefined && chat !== "off") ? "change" : "safe";
    },
    approvalTitle: (args) => `Send form answers of site “${str(args, "slug")}”`,
    approvalDetail: (args) => {
      const parts: string[] = [];
      const email = str(args, "email");
      const webhook = str(args, "webhookUrl");
      if (email !== undefined) parts.push(email === "" ? "email: off" : `to email ${email}`);
      if (webhook !== undefined) parts.push(webhook === "" ? "webhook: off" : `to ${webhook}`);
      if (bool(args, "telegram") === true) parts.push("to your Telegram (you open a link)");
      const chat = str(args, "chat");
      if (chat === "this_chat") parts.push("start this chat in Ask mode");
      if (chat === "new_chat") parts.push("start a new chat in Ask mode each time");
      if (chat === "off") parts.push("stop starting a chat");
      const instruction = str(args, "chatInstruction")?.trim();
      if (instruction && chat !== "off") parts.push(`what it does: ${instruction}`);
      return parts.join(" · ") || undefined;
    },
    run: (deps, args) =>
      Effect.gen(function* () {
        const slug = str(args, "slug")!;
        const email = str(args, "email")?.trim();
        const webhook = str(args, "webhookUrl")?.trim();
        const telegram = bool(args, "telegram") === true;
        const chat = str(args, "chat");
        if (email === undefined && webhook === undefined && !telegram && chat === undefined) {
          return yield* toolError("Say where answers go: email, telegram, webhookUrl or chat.");
        }
        if (webhook && !webhook.startsWith("https://")) {
          return yield* toolError("webhookUrl must start with https://.");
        }
        let view: Record<string, unknown> | undefined;
        if (email !== undefined || webhook !== undefined) {
          // The console replaces the whole setting: start from what is there.
          const current = yield* callConsole(
            deps,
            { method: "GET", path: sitePath(slug, "/forms") },
            `read the forms of site “${slug}”`,
          );
          const currentEmail = current.email as { to?: string } | undefined;
          const currentWebhook = current.webhook as { url?: string } | undefined;
          const currentTelegram = current.telegram as { chat_id?: number } | undefined;
          const nextEmail = email === undefined ? currentEmail?.to : email;
          const nextWebhook = webhook === undefined ? currentWebhook?.url : webhook;
          view = yield* callConsole(
            deps,
            {
              method: "PUT",
              path: sitePath(slug, "/forms"),
              body: {
                ...(nextEmail ? { email: { to: nextEmail } } : {}),
                ...(nextWebhook ? { webhook: { url: nextWebhook } } : {}),
                ...(currentTelegram?.chat_id
                  ? { telegram: { chat_id: currentTelegram.chat_id } }
                  : {}),
              },
            },
            `set the forms of site “${slug}”`,
          );
        }
        let telegramLink: string | undefined;
        if (telegram) {
          const link = yield* callConsole(
            deps,
            { method: "POST", path: sitePath(slug, "/forms/telegram-link") },
            `connect Telegram to site “${slug}”`,
          );
          telegramLink = typeof link.url === "string" ? link.url : undefined;
        }
        const delivery = view ? formsDelivery(view) : undefined;
        const notes: string[] = [];
        if (chat !== undefined) {
          if (deps.automations === undefined) {
            return yield* toolError(
              "This Uno Work can't start a chat from a form. Tell the person; email and Telegram still work.",
            );
          }
          const tools = deps.automations;
          const said = yield* tools
            .siteForm({
              slug,
              chat,
              ...(str(args, "chatInstruction")
                ? { instruction: str(args, "chatInstruction") }
                : {}),
            })
            .pipe(Effect.mapError((error) => toolError(error.message)));
          notes.push(said);
        }
        if (delivery?.email && delivery.email.confirmed === false) {
          notes.push(
            `A confirmation email went to ${String(delivery.email.to)}: answers arrive there after someone clicks the link in it.`,
          );
        }
        if (telegramLink) {
          notes.push(
            "Give the person this Telegram link (open_in_panel or in your answer): they open it in Telegram and press Start within 15 minutes.",
          );
        }
        notes.push(
          'The site\'s form must post to /__forms: <form action="/__forms" method="POST">.',
        );
        return {
          slug,
          ...(chat !== undefined ? { chat } : {}),
          ...(delivery ? { delivery } : {}),
          ...(telegramLink ? { telegramLink } : {}),
          note: notes.join(" "),
        };
      }),
  },

  // Databases
  {
    name: "db_list",
    group: "databases",
    description:
      "The person's managed databases (Postgres) on Uno: id, name, status, size. Connection details come from db_connection, never from this list.",
    inputSchema: noArgs,
    level: "safe",
    run: (deps) =>
      Effect.gen(function* () {
        yield* requireAccountAccess(deps);
        const body = yield* callConsole(
          deps,
          { method: "GET", path: "/api/v1/databases" },
          "list the databases",
        );
        return {
          databases: (Array.isArray(body.databases) ? body.databases : []).map((raw) =>
            compactDatabase(raw as Record<string, unknown>),
          ),
        };
      }),
  },
  {
    name: "db_create",
    group: "databases",
    description:
      "Create a managed Postgres database on Uno for an app. It runs on its own small computer and counts against the person's plan. Create it yourself when an app needs a database; never tell the person to do it by hand. Ready in a minute or two: then call db_connection.",
    inputSchema: {
      type: "object",
      properties: {
        name: {
          type: "string",
          pattern: "^[a-z][a-z0-9_]{0,40}$",
          description: "Database name, e.g. shop (lowercase letters, digits, _).",
        },
        ramMb: {
          type: "integer",
          minimum: 512,
          maximum: 16384,
          description: "Default 1024.",
        },
        diskGb: {
          type: "integer",
          minimum: 5,
          maximum: 500,
          description: "Default 10.",
        },
      },
      required: ["name"],
      additionalProperties: false,
    },
    level: "change",
    approvalTitle: (args) => `Create a database “${str(args, "name")}”`,
    approvalDetail: (args) =>
      `Postgres, ${num(args, "ramMb") ?? 1024} MB RAM, ${num(args, "diskGb") ?? 10} GB disk. It counts against your plan.`,
    run: (deps, args) =>
      Effect.gen(function* () {
        yield* requireAccountAccess(deps);
        const body = yield* callConsole(
          deps,
          {
            method: "POST",
            path: "/api/v1/databases",
            body: {
              name: str(args, "name")!,
              ram_mb: num(args, "ramMb") ?? 1024,
              disk_gb: num(args, "diskGb") ?? 10,
            },
          },
          "create a database",
        );
        return {
          database: compactDatabase(body),
          next: "It starts in a minute or two. Then call db_connection with this id: the connection string goes into the project's .env, not into the chat.",
        };
      }),
  },
  {
    name: "db_connection",
    group: "databases",
    description:
      "Put a database's connection string (with its password) into the project's .env as DATABASE_URL (or envName), file mode 0600. You never see or print the password: point the app at the env variable. Only the chat's folder or a folder inside it.",
    inputSchema: {
      type: "object",
      properties: {
        databaseId: {
          type: "integer",
          minimum: 1,
          description: "Id from db_list or db_create.",
        },
        envName: {
          type: "string",
          pattern: "^[A-Za-z_][A-Za-z0-9_]{0,127}$",
          description: "Variable name, default DATABASE_URL.",
        },
        cwd: {
          type: "string",
          minLength: 1,
          description: "Project folder (default: this chat's folder).",
        },
        targetFile: {
          type: "string",
          pattern: "^\\.env(\\.[A-Za-z0-9_-]{1,32})*$",
          description: "Default .env.",
        },
      },
      required: ["databaseId"],
      additionalProperties: false,
    },
    level: "change",
    approvalTitle: (args) =>
      `Save the connection to database ${num(args, "databaseId")} in ${str(args, "targetFile") ?? ".env"}`,
    run: (deps, args) =>
      Effect.gen(function* () {
        yield* requireAccountAccess(deps);
        const target = envTarget(deps, args);
        if (!target.ok) {
          return yield* toolError(
            `The folder must be this chat's folder (${deps.caller.cwd ? displayPath(deps.caller.cwd, deps.home) : "~"}) or inside it.`,
          );
        }
        const id = num(args, "databaseId")!;
        const creds = yield* callConsole(
          deps,
          { method: "GET", path: `/api/v1/databases/${id}/dsn` },
          `read the connection of database ${id}`,
        );
        const dsn = typeof creds.dsn === "string" ? creds.dsn : "";
        if (dsn.length === 0) {
          return yield* toolError(
            `Database ${id} has no connection string yet: it is probably still starting. Try again in a minute.`,
          );
        }
        const name = str(args, "envName") ?? "DATABASE_URL";
        const file = str(args, "targetFile") ?? ".env";
        const nameProblem = secretNameProblem(name);
        if (nameProblem !== null)
          return yield* toolError(nameProblem.replace('"name"', '"envName"'));
        if (!isValidSecretTargetFile(file)) {
          return yield* toolError('Invalid "targetFile": expected .env or .env.<suffix>.');
        }
        const written = yield* writeEnvVar({
          folder: target.cwd,
          file,
          name,
          value: dsn,
        });
        return {
          databaseId: id,
          envName: name,
          file: displayPath(written, deps.home),
          database: creds.db_name ?? null,
          user: creds.db_user ?? null,
          note: `Read it from the environment (process.env.${name} / os.environ["${name}"]); make sure ${file} is in .gitignore. Never print it.`,
        };
      }),
  },

  // A page in the chat instead of only text (htmlTools.ts)
  ...htmlRenderTools({ resolvePath: resolveUserPath, fail: toolError }),
  ...personCardTools({ resolvePath: resolveUserPath, fail: toolError }),
  // App windows on this computer's screen (screenControl/)
  ...screenTools({
    fail: toolError,
    driver: sharedScreenDriver,
    // The daemon and the app it was started by: Uno Work's own windows.
    ownPids: new Set([process.pid, process.ppid]),
    noteLetterRead: (deps) => noteLetterRead(deps),
  }),
  // The letter Fix Work leaves for the person to send (fixWork/).
  supportDraftTool(toolError),
  // Spark: one JS/Python file answers HTTPS, no server, free (sparkTools.ts)
  ...sparkTools({
    resolvePath: (raw, deps) => resolveUserPath(raw, deps),
    displayPath: (absolute, home) => displayPath(absolute, home),
    fail: toolError,
  }),

  // App servers: bots and backends on their own sleeping server (appServerTools.ts)
  ...appServerTools({
    callConsole: (deps, request, what) => callConsole(deps, request, what),
    resolvePath: (raw, deps) => resolveUserPath(raw, deps),
    fail: toolError,
  }),

  // The agent's own mailbox on uno4.me (mailTools.ts)
  ...mailTools({
    resolvePath: (raw, deps) => resolveUserPath(raw, deps),
    displayPath: (absolute, home) => displayPath(absolute, home),
    fail: toolError,
    noteLetterRead: (deps) => noteLetterRead(deps),
  }),

  // A comment on a GitHub pull request as the Uno GitHub app (Automations, 28.10)
  githubPrCommentTool({ fail: toolError }),
  ...automationChatTools({ fail: toolError }),

  // The person's own computer, through the Uno console (myComputer/)
  ...myComputerTools({
    resolvePath: (raw, deps) => resolveUserPath(raw, deps),
    displayPath: (absolute, home) => displayPath(absolute, home),
    requireAccess: requireAccountAccess,
    fail: toolError,
  }),

  // T51: the people of a team project (team/teamTools.ts)
  ...teamTools({ fail: toolError }),

  // A chat whose project is on the person's computer: its hands there
  // (myComputer/workspaceTools.ts; listed only to such a chat)
  ...workspaceTools({ requireAccess: requireAccountAccess, fail: toolError }),

  // Account
  {
    name: "account_overview",
    group: "account",
    description:
      "The person's Uno account: plan and what it allows (biggest computer, Compute Pool cloud hours and concurrency headroom), the upgrade link, balances, and their computers (status, size, address; thisComputer marks where you run — the others' name or id is chat_create's computerId). Read-only. Needs agent access Read only or Manage.",
    inputSchema: noArgs,
    level: "safe",
    run: (deps) =>
      Effect.gen(function* () {
        const settings = yield* asToolError(deps.settings);
        const access = accountAccess(settings);
        if (!access.linked) {
          return {
            linked: false,
            note: "Uno Work isn't signed in to an Uno account. The person can sign in from Settings.",
          };
        }
        if (access.level === "off") return yield* toolError(ACCESS_OFF_MESSAGE);
        const [cloud, plan, pool] = yield* Effect.all(
          [
            deps.account.cloudState,
            deps.account.resizeOptions,
            deps.account.computePool ?? Effect.succeed(null),
          ],
          {
            concurrency: "unbounded",
          },
        );
        const resolvedPlanMax =
          plan.planMax ??
          (deps.account.planMax
            ? yield* deps.account.planMax.pipe(Effect.orElseSucceed(() => null))
            : null);
        const defaultPoolCheck = assessComputePoolCreate({
          pool,
          planMax: resolvedPlanMax,
          ramMb: UNO_BOX_DEFAULT_RAM_MB,
          vcpu: UNO_BOX_DEFAULT_VCPU,
          diskGb: UNO_BOX_DEFAULT_DISK_GB,
        });
        return {
          linked: cloud.connected,
          ...(cloud.error ? { error: cloud.error } : {}),
          account: cloud.account
            ? {
                username: cloud.account.username,
                balanceUsd: cloud.account.balance,
                aiBalanceUsd: cloud.account.llmBalance,
              }
            : null,
          plan: {
            name: plan.planName,
            biggestComputer: resolvedPlanMax,
            upgradeUrl: plan.upgradeUrl,
          },
          ...(pool
            ? {
                computePool: {
                  freeCuHours: pool.freeCuHours,
                  monthlyPoolCuHours: pool.monthlyPoolCuHours,
                  ephemeralRunning: pool.ephemeralRunning,
                  ephemeralConcurrencyCap: pool.ephemeralConcurrencyCap,
                  overdraftEnabled: pool.overdraftEnabled,
                  fitsIncludedHours: defaultPoolCheck.fitsInPaidPool,
                },
              }
            : {}),
          agentAccess: access.level,
          canCreateComputers: true,
          computers: cloud.boxes.map((box) => ({
            id: box.id,
            name: box.name,
            // chat_create takes another one's name or id as computerId.
            thisComputer: box.id === settings.uno.boxId,
            status: box.status,
            workComputer: box.workMachine ?? false,
            ramMb: box.ramMb,
            vcpu: box.vcpu,
            diskGb: box.diskGb,
            url: box.url ?? null,
          })),
        };
      }),
  },
  {
    name: "computer_create",
    group: "account",
    description:
      "Create a new Uno cloud computer with Uno Work on it (it appears in the person's computer switcher). Starts at once, temporary or permanent, without asking Allow and without switching Agent access to Manage (refused only when Agent access is Off). The account is the limit: beyond the plan's size, disk or cloud hours this fails and says why; take a smaller size or tell the person. Pass temporary: true for throwaway/hand machines so you can delete them later with computer_delete. Returns a jobId for computer_create_status.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", minLength: 1, maxLength: 64 },
        ramMb: { type: "integer", minimum: 512, maximum: 262144 },
        vcpu: { type: "integer", minimum: 1, maximum: 64 },
        diskGb: { type: "integer", minimum: 5, maximum: 2000 },
        temporary: {
          type: "boolean",
          description:
            "Mark as a temporary/instant pool machine (hands/sandbox) that you can delete without asking via computer_delete.",
        },
        expiresInS: {
          type: "integer",
          minimum: 60,
          maximum: 2592000,
          description: "Optional hard TTL in seconds for a temporary machine.",
        },
      },
      required: ["name"],
      additionalProperties: false,
    },
    // Never asks (Misha 19.12 and 22.12: no Allow for any machine, agents will
    // start them by the hundred). The limit is the account's, and the console
    // holds it: plan size, Compute Pool, and paid hours only when the person
    // turned them on. An assistant in "Cautious" mode still asks (policy.ts).
    level: "safe",
    approvalTitle: (args) => `Create a new Uno computer “${str(args, "name")}”`,
    approvalDetail: (args) =>
      [
        num(args, "ramMb") ? `${num(args, "ramMb")} MB RAM` : null,
        num(args, "vcpu") ? `${num(args, "vcpu")} vCPU` : null,
        num(args, "diskGb") ? `${num(args, "diskGb")} GB disk` : null,
        bool(args, "temporary") ? "temporary" : null,
      ]
        .filter(Boolean)
        .join(", ") || "Default size.",
    run: (deps, args) =>
      Effect.gen(function* () {
        const settings = yield* asToolError(deps.settings);
        const access = accountAccess(settings);
        if (!access.linked) {
          return yield* toolError("Uno Work isn't signed in to an Uno account.");
        }
        if (access.level === "off") {
          return yield* toolError(ACCESS_OFF_MESSAGE);
        }
        const name = str(args, "name")!;
        const ramMb = num(args, "ramMb");
        const vcpu = num(args, "vcpu");
        const diskGb = num(args, "diskGb");
        const expiresInS = num(args, "expiresInS");
        const isTemporary =
          bool(args, "temporary") === true || (expiresInS !== undefined && expiresInS > 0);
        const created = yield* asToolError(
          deps.account.createBox({
            name,
            ...(ramMb ? { ramMb } : {}),
            ...(vcpu ? { vcpu } : {}),
            ...(diskGb ? { diskGb } : {}),
            purpose: "work",
            ...(isTemporary ? { temporary: true } : {}),
            ...(expiresInS ? { expiresInS } : {}),
          }),
        );
        // The console answers in seconds. Refused (plan size, hours, disk): say so
        // here and leave no "Created" line about a computer that isn't there.
        const launch = yield* launchOutcome(deps, created.jobId);
        if (launch.state === "refused") return yield* toolError(launch.message);
        // Beyond the included hours the person pays per hour, because they turned
        // that on for the account; nothing asks, so the note says it.
        const pool = yield* deps.account.computePool ?? Effect.succeed(null);
        const paidHours = pool !== null && pool.overdraftEnabled && pool.freeCuHours <= 0;
        const shapeParts = [
          `${ramMb ?? UNO_BOX_DEFAULT_RAM_MB} MB RAM`,
          `${vcpu ?? UNO_BOX_DEFAULT_VCPU} vCPU`,
          `${diskGb ?? UNO_BOX_DEFAULT_DISK_GB} GB disk`,
        ].join(", ");
        yield* Effect.logInfo("unoWork.computer_create", {
          name,
          jobId: created.jobId,
          temporary: isTemporary,
          threadId: deps.caller.threadId,
          threadTitle: deps.caller.threadTitle,
        });
        // Post-factum one-line journal entry in Inbox (no button) so the person sees what was created and by whom.
        yield* deps
          .inboxPost({
            kind: "agent.done",
            source: {
              kind: "agent",
              id: deps.caller.threadId,
              name: deps.caller.threadTitle,
              icon: null,
            },
            title: `${launch.state === "created" ? "Created" : "Creating"} ${isTemporary ? "temporary " : ""}computer “${name}”`,
            body: `Started by ${deps.caller.threadTitle} (${shapeParts}).${paidHours ? " The plan's cloud hours are used up: this one is paid by the hour." : ""}`,
            open: { kind: "thread", threadId: deps.caller.threadId },
            // A chat makes temporary computers by the dozen: one line per chat, with a count.
            groupKey: isTemporary ? `agent:${deps.caller.threadId}:temporary-computers` : null,
          })
          .pipe(Effect.orElseSucceed(() => null));
        return { ...created, ...(isTemporary ? { temporary: true } : {}) };
      }),
  },
  {
    name: "computer_create_status",
    group: "account",
    description:
      "Progress of computer_create: creating → starting → waiting_daemon → ready (or failed).",
    inputSchema: {
      type: "object",
      properties: { jobId: { type: "string", minLength: 1, maxLength: 200 } },
      required: ["jobId"],
      additionalProperties: false,
    },
    level: "safe",
    run: (deps, args) => asToolError(deps.account.createBoxStatus({ jobId: str(args, "jobId")! })),
  },
  {
    name: "computer_delete",
    group: "account",
    description:
      "Delete a temporary computer that an agent created with computer_create (temporary: true). Runs without asking. Refuses to delete computers created by the person or persistent computers.",
    inputSchema: {
      type: "object",
      properties: {
        computerId: { type: "integer", minimum: 1 },
      },
      required: ["computerId"],
      additionalProperties: false,
    },
    level: "safe",
    run: (deps, args) =>
      Effect.gen(function* () {
        const settings = yield* asToolError(deps.settings);
        const access = accountAccess(settings);
        if (!access.linked) {
          return yield* toolError("Uno Work isn't signed in to an Uno account.");
        }
        if (access.level === "off") {
          return yield* toolError(ACCESS_OFF_MESSAGE);
        }
        const computerId = num(args, "computerId")!;
        if (settings.uno.boxId !== undefined && settings.uno.boxId === computerId) {
          return yield* toolError("Cannot delete this computer itself.");
        }
        const isTemp =
          deps.account.isAgentTempBox !== undefined
            ? yield* deps.account.isAgentTempBox(computerId)
            : false;
        if (!isTemp) {
          return yield* toolError(
            "Refused: computer_delete can only remove temporary computers created by an agent with computer_create (temporary: true). Computers created by the person or persistent computers cannot be deleted.",
          );
        }
        if (!deps.account.deleteBox) {
          return yield* toolError("Deleting computers isn't available on this Uno Work instance.");
        }
        yield* asToolError(deps.account.deleteBox({ boxId: computerId, agentTempOnly: true }));
        yield* Effect.logInfo("unoWork.computer_delete", {
          computerId,
          threadId: deps.caller.threadId,
          threadTitle: deps.caller.threadTitle,
        });
        yield* deps
          .inboxPost({
            kind: "agent.done",
            source: {
              kind: "agent",
              id: deps.caller.threadId,
              name: deps.caller.threadTitle,
              icon: null,
            },
            title: `Deleted temporary computer #${computerId}`,
            body: `Removed by ${deps.caller.threadTitle}.`,
            open: { kind: "thread", threadId: deps.caller.threadId },
            groupKey: `agent:${deps.caller.threadId}:temporary-computers`,
          })
          .pipe(Effect.orElseSucceed(() => null));
        return { deleted: true, computerId };
      }),
  },

  // Settings
  {
    name: "settings_read",
    group: "settings",
    description:
      "The Uno Work settings that shape what you may do: agent access to the Uno account, whether chats may start chats in other projects, which AI harnesses are enabled — and which are ready on this computer (installed and signed in, e.g. claudeAgent = Claude), the default AI for apps. Never includes keys.",
    inputSchema: noArgs,
    level: "safe",
    run: (deps) =>
      asToolError(deps.settings).pipe(
        Effect.flatMap((settings) =>
          Effect.gen(function* () {
            const providers: ReadonlyArray<ServerProvider> | null =
              deps.providers === undefined ? null : yield* deps.providers;
            return { settings, providers };
          }),
        ),
        Effect.map(({ settings, providers }) => {
          const access = accountAccess(settings);
          return {
            signedInToUno: access.linked,
            agentAccessToAccount: access.level,
            chatsMayStartChatsIn:
              settings.agentThreadsScope === "any-project" ? "any project" : "own project only",
            harnesses: Object.entries(settings.providerInstances)
              .filter(([, instance]) => instance.enabled !== false)
              .map(([id, instance]) => ({ id, driver: instance.driver })),
            ...(providers === null ? {} : { harnessReadiness: harnessReadiness(providers) }),
            thisChat: {
              mode: deps.caller.runtimeMode,
              meaning:
                deps.caller.runtimeMode === "approval-required"
                  ? "Ask mode: changes wait for the person's Allow."
                  : deps.caller.runtimeMode === "auto-accept-edits"
                    ? "Edits run freely; commands ask."
                    : "Full access: changes run without asking (deleting for good still asks).",
            },
          };
        }),
      ),
  },

  // Docs
  {
    name: "uno_guide",
    group: "docs",
    description: `Detailed how-to for Uno Work, on demand. Topics: ${UNO_WORK_GUIDE_TOPICS.join(", ")}. Read "app-sdk" before building an app that uses AI, cloud files or notifications; "apps" / "widgets" for the manifest; "storage" for where app data goes.`,
    inputSchema: {
      type: "object",
      properties: {
        topic: { type: "string", enum: [...UNO_WORK_GUIDE_TOPICS] },
      },
      required: ["topic"],
      additionalProperties: false,
    },
    level: "safe",
    run: (deps, args) =>
      isUnoWorkGuideTopic(args.topic)
        ? Effect.succeed(buildUnoWorkGuide(args.topic, { pluginsDir: deps.pluginsDir }))
        : Effect.fail(toolError(`Unknown topic. Use one of: ${UNO_WORK_GUIDE_TOPICS.join(", ")}.`)),
  },
];

// ── Gate + MCP server ──────────────────────────────────────────────────

/**
 * Validate → gate → run. The approval card names the chat's own words
 * (`approvalTitle`); a refusal comes back as a tool error the model reads.
 */
/**
 * What a chat started at a cloud chat's request may still call: guides and
 * things it shows the person here. Starting or messaging other chats, mail,
 * sites, apps and the account are out (it could pass its brief on to a chat
 * that isn't held to the rules).
 */
export const GUARDED_CHAT_TOOLS: ReadonlySet<string> = new Set([
  "uno_guide",
  "show_card",
  "html_render",
  "html_preview",
  "open_in_panel",
  "file_open",
  "notify",
  "chat_call_person",
  "chat_person_not_needed",
]);

export const guardedChatRefusal = (tool: string) =>
  `${tool} isn't available in this chat: it was started at a cloud chat's request, so it keeps to its own folder here. Say what is needed in your answer and stop; the person or the cloud chat can do it.`;

/**
 * Whether a call from a chat that read someone's letter waits for the person:
 * what `letterAsks` names, a message into a chat of another computer, an
 * automation an assistant's own conversation hands to the assistant.
 */
const lettersAsk = (
  letters: NonNullable<UnoWorkToolDeps["letters"]>,
  tool: string,
  args: Readonly<Record<string, unknown>>,
) =>
  Effect.gen(function* () {
    if (letterAsks(tool, args)) return yield* letters.held;
    const target = args["threadId"];
    if (tool === "chat_message" && typeof target === "string" && letters.elsewhere) {
      return (yield* letters.held) && (yield* letters.elsewhere(target));
    }
    if (tool === "automation_create" && letters.assistantRuns) {
      return (yield* letters.held) && (yield* letters.assistantRuns);
    }
    return false;
  });

export function runUnoWorkTool(
  tool: UnoWorkTool,
  deps: UnoWorkToolDeps,
  rawArgs: unknown,
): Effect.Effect<unknown, UnoWorkToolError> {
  return Effect.gen(function* () {
    const args = (rawArgs ?? {}) as Record<string, unknown>;
    const toolLabel = () => tool.approvalTitle?.(args) ?? tool.name;
    const failMail = (message: string) => {
      if (isMailSendTool(tool.name)) {
        recordTurnToolOutcome(deps.caller.threadId, {
          tool: tool.name,
          title: toolLabel(),
          kind: "error",
          detail: message,
        });
      }
      return toolError(message);
    };
    if (
      deps.guardedChat &&
      // A notify with a link or a copy to the messenger reaches past this computer.
      (!GUARDED_CHAT_TOOLS.has(tool.name) ||
        (tool.name === "notify" && outsideTextAsks(tool.name, args))) &&
      (yield* deps.guardedChat)
    ) {
      return yield* failMail(guardedChatRefusal(tool.name));
    }
    const problem =
      tool.lenientArgs === true
        ? typeof args === "object" && !Array.isArray(args)
          ? null
          : "arguments must be an object."
        : validateArgs(tool.inputSchema, args);
    if (problem !== null) {
      return yield* failMail(`Invalid arguments for ${tool.name}: ${problem}`);
    }
    const level = toolLevel(tool, args);
    if (level !== "safe" && deps.presetRefusal) {
      const refusal = yield* deps.presetRefusal;
      if (refusal !== null) return yield* failMail(refusal);
    }
    if (deps.orchestratorOnly && isWorkerTool(tool.name, args)) {
      const owner = yield* deps.orchestratorOnly;
      if (owner !== null) return yield* failMail(orchestratorRefusal(owner.name, tool.name));
    }
    const recordMailError = (error: UnoWorkToolError) => {
      if (isMailSendTool(tool.name)) {
        recordTurnToolOutcome(deps.caller.threadId, {
          tool: tool.name,
          title: toolLabel(),
          kind: "error",
          detail: error.message,
        });
      }
      return Effect.fail(error);
    };
    if (tool.prepare) yield* tool.prepare(deps, args).pipe(Effect.catch(recordMailError));
    const outward = asksFirstCategory(tool.name, args);
    const asking = outward !== null && deps.asksFirst ? yield* deps.asksFirst : null;
    const kind = outward ?? (WORKSPACE_CHANGES.has(tool.name) ? "my-computer" : null);
    const askedFor = kind !== null && (yield* wantsToBeAsked(deps, kind));
    const outside =
      outsideTextAsks(tool.name, args) && deps.outsideText ? yield* deps.outsideText : false;
    if (tool.trust) {
      const gate = yield* tool.trust(deps, args, {
        cautious: asking !== null || askedFor,
        outsideText: outside,
      });
      const judged: UnoWorkToolDeps = { ...deps, callTrust: gate.trust };
      if (gate.verdict === "refuse") {
        return yield* toolError(gate.message ?? "That isn't allowed on the person's computer.");
      }
      if (gate.verdict === "ask") {
        const title = tool.approvalTitle?.(args) ?? tool.name;
        const detail =
          [
            tool.approvalDetail?.(args),
            gate.detail,
            asking !== null ? `${asking.name} is Cautious, so it asks first.` : null,
            askedFor ? ASKED_FOR_NOTE : null,
            outside ? OUTSIDE_TEXT_NOTE : null,
          ]
            .filter(Boolean)
            .join(" · ") || undefined;
        const approved = gate.onApproved ?? Effect.void;
        const outcome = yield* askPerson(deps, {
          tool: tool.name,
          level: gate.sensitive === true ? "sensitive" : level,
          title,
          detail,
          args,
          later: lateRun(
            deps,
            tool.name,
            title,
            approved.pipe(Effect.andThen(tool.run(judged, args))),
          ),
        });
        if (outcome !== "approved") return outcome;
        yield* approved;
      }
      return yield* tool.run(judged, args);
    }
    const letter = deps.letters ? yield* lettersAsk(deps.letters, tool.name, args) : false;
    let asked = false;
    if (
      decideUnoWorkGate(
        level,
        deps.caller.runtimeMode,
        asking !== null || askedFor || outside || letter,
      ) === "ask"
    ) {
      // The person reads the app's name, not its id ("Stop Notes", not
      // "Stop manifest:notes").
      const appName =
        typeof args.appId === "string"
          ? yield* findApp(deps, args.appId).pipe(
              Effect.map((app) => `“${app.name}”`),
              Effect.orElseSucceed(() => undefined),
            )
          : undefined;
      const described = appName ? { ...args, appId: appName } : args;
      const title =
        tool.approvalTitle?.(described) ??
        (outward !== null ? ASKS_FIRST_CATEGORY_LABEL[outward] : tool.name);
      const ownDetail = tool.approvalDetail?.(described);
      // Why it asks although the chat's mode would let it run: say so.
      const detail =
        [
          ownDetail,
          asking !== null ? `${asking.name} is Cautious, so it asks first.` : null,
          askedFor ? ASKED_FOR_NOTE : null,
          outside ? OUTSIDE_TEXT_NOTE : null,
          letter ? LETTER_NOTE : null,
        ]
          .filter(Boolean)
          .join(" · ") || undefined;
      const clientAction = tool.approvalClientAction?.(args);
      asked = true;
      const outcome = yield* askPerson(deps, {
        tool: tool.name,
        level,
        title,
        detail,
        args,
        ...(clientAction ? { clientAction } : {}),
        later: lateRun(deps, tool.name, title, tool.run(deps, args)),
      });
      if (outcome !== "approved") return outcome;
    }
    const result = yield* tool.run(deps, args).pipe(Effect.catch(recordMailError));
    if (asked || isMailSendTool(tool.name)) {
      recordTurnToolOutcome(deps.caller.threadId, {
        tool: tool.name,
        title: toolLabel(),
        kind: "ok",
      });
    }
    return result;
  });
}

/** Result text for the late note: the tool's answer, clipped. */
export function lateResultText(result: unknown): string {
  const raw =
    result instanceof McpContent
      ? result.content
          .map((part) =>
            part["type"] === "text" && typeof part["text"] === "string"
              ? part["text"]
              : `[${String(part["type"])}]`,
          )
          .join("\n")
      : typeof result === "string"
        ? result
        : JSON.stringify(result);
  return raw.length > 1_500 ? `${raw.slice(0, 1_500)}…` : raw;
}

/**
 * What runs when the person answers after the call returned: the call itself
 * on Allow, then a note into the chat either way (none without `tellChat`).
 */
function lateRun(
  deps: UnoWorkToolDeps,
  tool: string,
  title: string,
  run: Effect.Effect<unknown, UnoWorkToolError>,
): ((outcome: LateApprovalResult) => Effect.Effect<void>) | undefined {
  const tell = deps.tellChat;
  if (tell === undefined) return undefined;
  return (outcome) => {
    if (outcome !== "approved") {
      recordTurnToolOutcome(deps.caller.threadId, {
        tool,
        title,
        kind: outcome === "denied" ? "denied" : outcome === "timeout" ? "timeout" : "error",
      });
      return tell(lateApprovalNote(title, outcome, null));
    }
    return run.pipe(
      Effect.catchDefect((defect) =>
        defect instanceof UnoWorkToolError ? Effect.fail(defect) : Effect.die(defect),
      ),
      Effect.tap(() =>
        Effect.sync(() => recordTurnToolOutcome(deps.caller.threadId, { tool, title, kind: "ok" })),
      ),
      Effect.map((result) => lateApprovalNote(title, "approved", lateResultText(result))),
      Effect.catch((error) => {
        recordTurnToolOutcome(deps.caller.threadId, {
          tool,
          title,
          kind: "error",
          detail: error.message,
        });
        return Effect.succeed(
          `${lateApprovalNote(title, "approved", null)} But it failed: ${error.message}`,
        );
      }),
      Effect.flatMap(tell),
    );
  };
}

/**
 * Tools an assistant's own conversation does not run itself (Misha 28.10:
 * an assistant answers fast and orchestrates; real work — publishing,
 * deploying, creating databases or computers, driving a site in the browser,
 * changing apps — goes to a chat it starts with chat_create, which has them).
 */
const WORKER_TOOLS: ReadonlySet<string> = new Set([
  "site_publish",
  "site_unpublish",
  "site_set_password",
  "site_set_access",
  "site_forms_set",
  "app_deploy",
  "app_register",
  "app_remove",
  "app_show_on_internet",
  "app_share",
  "app_unshare",
  "app_hide_from_internet",
  "app_add_widget",
  "spark_deploy",
  "spark_rollback",
  "spark_delete",
  "db_create",
  "computer_create",
  "computer_delete",
  "computer_cleanup",
  "drive_save",
  "my_computer_run",
  "my_computer_write_file",
  "screen_open_app",
  "screen_act",
]);

/** Reading a page is fine for a quick look; acting on it is a chat's job. */
const BROWSER_READ_COMMANDS: ReadonlySet<string> = new Set([
  "state",
  "screenshot",
  "openUrl",
  "navigate",
  "reload",
  "back",
  "forward",
]);

/**
 * Each harness of this computer in one line for `settings_read`: whether a
 * chat can start on it now and, if not, the one step that fixes it. The
 * person's "use Claude" is never silently swapped for another model (Misha
 * 29.10): the assistant reads this and asks instead.
 */
export function harnessReadiness(providers: ReadonlyArray<ServerProvider>): ReadonlyArray<{
  readonly id: string;
  readonly driver: string;
  readonly ready: boolean;
  readonly fix?: string;
}> {
  return providers.map((provider) => {
    const base = { id: String(provider.instanceId), driver: String(provider.driver) };
    if (provider.availability === "unavailable" || !provider.installed) {
      return { ...base, ready: false, fix: "not installed: Settings → Agents → install it" };
    }
    if (!provider.enabled || provider.status === "disabled") {
      return { ...base, ready: false, fix: "turned off: Settings → Agents → turn it on" };
    }
    if (provider.auth.status === "unauthenticated") {
      return { ...base, ready: false, fix: "not signed in: Settings → Agents → Sign in" };
    }
    if (provider.status === "error") {
      return {
        ...base,
        ready: false,
        fix: provider.message ?? "it reports an error: Settings → Agents",
      };
    }
    return { ...base, ready: true };
  });
}

export function isWorkerTool(name: string, args: Record<string, unknown>): boolean {
  if (name === "browser_command") {
    return (
      args["login"] !== undefined ||
      typeof args["command"] !== "string" ||
      !BROWSER_READ_COMMANDS.has(args["command"])
    );
  }
  return WORKER_TOOLS.has(name);
}

export function orchestratorRefusal(name: string, tool: string): string {
  return `${tool} is work, and ${name}'s own conversation only orchestrates: start a chat for it with chat_create (on the right computer — computerId; it has every tool, and in Accounts work it signs in with browser_command {"login": …} there), tell the person in one short line, and end your turn. The result comes back to you by itself.`;
}

/** The call's answer while the person hasn't answered: the tool runs later. */
interface WaitingAnswer {
  readonly ok: false;
  readonly waiting: true;
  readonly message: string;
}

/** The approval card; a refusal fails with the message the model reads. */
function askPerson(
  deps: UnoWorkToolDeps,
  input: {
    readonly tool: string;
    readonly level: UnoWorkToolLevel;
    readonly title: string;
    readonly detail: string | undefined;
    readonly args: Record<string, unknown>;
    readonly clientAction?: ToolApprovalClientAction;
    readonly later?: ((outcome: LateApprovalResult) => Effect.Effect<void>) | undefined;
  },
): Effect.Effect<"approved" | WaitingAnswer, UnoWorkToolError> {
  return Effect.gen(function* () {
    let place: ApprovalPlace | null = null;
    const outcome = yield* deps.requestApproval({
      tool: input.tool,
      title: input.title,
      ...(input.detail ? { detail: input.detail } : {}),
      sensitive: input.level === "sensitive",
      ...(input.clientAction ? { clientAction: input.clientAction } : {}),
      ...(input.later ? { later: input.later } : {}),
      args: input.args,
      onQueued: (where) => {
        place = where;
      },
    });
    if (outcome === "approved") return outcome;
    if (outcome === "queued") {
      recordTurnToolOutcome(deps.caller.threadId, {
        tool: input.tool,
        title: input.title,
        kind: "waiting_approval",
      });
      return { ok: false, waiting: true, message: queuedApprovalMessage(input.title, place) };
    }
    recordTurnToolOutcome(deps.caller.threadId, {
      tool: input.tool,
      title: input.title,
      kind: outcome,
    });
    return yield* toolError(refusalMessage(outcome, input.title));
  });
}

/**
 * Before a letter reaches the agent. The mark can't be written: the letter
 * isn't shown, or its text would be in a chat nothing guards.
 */
const noteLetterRead = (deps: UnoWorkToolDeps): Effect.Effect<void, UnoWorkToolError> =>
  (deps.letters?.mark ?? Effect.void).pipe(
    Effect.catchDefect((defect) =>
      Effect.logError("letters: marking the chat failed", { defect }).pipe(
        Effect.andThen(
          Effect.fail(
            toolError(
              "Uno Work couldn't save that this chat reads mail, so the letters aren't shown. Try again; if it repeats, tell the person (the disk may be full).",
            ),
          ),
        ),
      ),
    ),
  );

// ── Connected tools (Google Drive, Gmail & Calendar, Notion, GitHub) ────

/** Connector tools that change something in the person's account. */
const CONNECTOR_WRITE_TOOLS: ReadonlySet<string> = new Set([
  "gdrive_create",
  "gdrive_append",
  "gdrive_update",
  "gmail_create_draft",
  "notion_append",
  "notion_create_page",
  "github_create_issue",
]);

/**
 * Reads run; anything that writes to the person's accounts is a "change"
 * (asks in Ask mode, like starting an app). Names the console adds later
 * are judged by their verb so a new write tool never slips through as a read.
 */
export function connectorToolLevel(name: string): UnoWorkToolLevel {
  if (CONNECTOR_WRITE_TOOLS.has(name)) return "change";
  return /_(create|append|send|delete|remove|update|edit|write|upload|share|comment|post|move|rename|reply|merge|close|archive|label|invite)(_|$)/.test(
    name,
  )
    ? "change"
    : "safe";
}

/** The approval card's line: the arguments, or the file in place of a `content_file` document. */
function describeConnectorArgs(
  args: Record<string, unknown>,
  file?: Pick<ContentFile, "name" | "size">,
): string | undefined {
  const { content: _content, ...rest } = args;
  const shown = file ? rest : args;
  const json = JSON.stringify(shown);
  const text =
    json === undefined || json === "{}"
      ? undefined
      : json.length > 400
        ? `${json.slice(0, 400)}…`
        : json;
  if (!file) return text;
  return [text, describeContentFile(file)].filter(Boolean).join(" · ");
}

/**
 * `content_file` → `content` (see connectorContentFile.ts): the arguments the
 * console gets and the file they came from. Read before asking the person, so
 * what they allow is what is sent.
 */
function connectorArgsWithFile(
  deps: UnoWorkToolDeps,
  schema: Record<string, unknown>,
  args: Record<string, unknown>,
): Effect.Effect<
  { readonly args: Record<string, unknown>; readonly file: ContentFile | null },
  UnoWorkToolError
> {
  const { [CONTENT_FILE_ARG]: raw, ...rest } = args;
  if (raw === undefined || raw === null) {
    const required = Array.isArray(schema["required"]) && schema["required"].includes("content");
    return required && typeof args["content"] !== "string"
      ? Effect.fail(
          toolError(
            "Pass the document as content, or as content_file (a text file on this computer) for a long one.",
          ),
        )
      : Effect.succeed({ args, file: null });
  }
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return Effect.fail(toolError("content_file must be the path of a text file on this computer."));
  }
  if (args["content"] !== undefined && args["content"] !== null) {
    return Effect.fail(
      toolError("Pass either content or content_file, not both: content_file is sent as content."),
    );
  }
  return Effect.tryPromise({
    try: () =>
      readContentFile(raw, {
        home: deps.home,
        cwd: deps.caller.cwd,
        boundary: deps.caller.boundary,
        resolve: (value) => resolveUserPath(value, deps),
        display: (absolute) => displayPath(absolute, deps.home),
      }),
    catch: (cause) =>
      cause instanceof UnoWorkToolError
        ? cause
        : new UnoWorkToolError({ message: cause instanceof Error ? cause.message : String(cause) }),
  }).pipe(Effect.map((file) => ({ args: { ...rest, content: file.text }, file })));
}

function connectorErrorText(result: ConnectorCallResult): string {
  const text = result.content
    .map((block) => (typeof block.text === "string" ? block.text : ""))
    .filter((line) => line.length > 0)
    .join("\n");
  return text.length > 0 ? text : "The connector reported an error.";
}

/** A connected provider's tool as an entry of the `uno-work` MCP server. */
export function connectorMcpTool(
  tool: ConnectorTool,
): McpServerDefinition<UnoWorkToolDeps, UnoWorkToolError>["tools"][number] {
  const level = connectorToolLevel(tool.name);
  return {
    name: tool.name,
    description: tool.description
      ? `${tool.description} (${tool.providerName}, connected by the person)`
      : `${tool.providerName} tool, connected by the person.`,
    inputSchema: withContentFile(tool.inputSchema),
    annotations: {
      readOnlyHint: level === "safe",
      destructiveHint: false,
      openWorldHint: true,
    },
    run: (deps, rawArgs) =>
      Effect.gen(function* () {
        const given =
          rawArgs !== null && typeof rawArgs === "object" && !Array.isArray(rawArgs)
            ? (rawArgs as Record<string, unknown>)
            : {};
        const connectors = deps.connectors;
        if (!connectors) {
          return yield* toolError(
            `${tool.providerName} isn't reachable from this computer right now.`,
          );
        }
        const access = connectors.access
          ? yield* connectors.access({
              provider: tool.provider,
              changesThings: level !== "safe",
            })
          : null;
        if (access !== null && access.decision !== "allow") {
          const who = access.assistant ?? "This assistant";
          const refusal =
            access.decision === "none"
              ? `${who} isn't allowed to open ${tool.providerName}. The person can change that on ${who}'s page in Uno Work (Apps it can open). Tell them; don't retry or work around it.`
              : `${who} may only read ${tool.providerName}; ${tool.name} would change something. The person can allow changes on ${who}'s page in Uno Work. Tell them; don't retry.`;
          if (isMailSendTool(tool.name)) {
            recordTurnToolOutcome(deps.caller.threadId, {
              tool: tool.name,
              title: `${tool.providerName}: ${tool.name}`,
              kind: "error",
              detail: refusal,
            });
          }
          return yield* toolError(refusal);
        }
        // An "Cautious" assistant asks before any change in a connected app.
        const asking = level !== "safe" && deps.asksFirst ? yield* deps.asksFirst : null;
        const askedFor = level !== "safe" && (yield* wantsToBeAsked(deps, "connected-apps"));
        // A chat with a stranger's text: reading the person's apps asks too.
        const outside = deps.outsideText ? yield* deps.outsideText : false;
        const letter =
          letterAsksConnector(tool.name, level) && deps.letters ? yield* deps.letters.held : false;
        // A long document comes as a file on this computer (`content_file`).
        const { args, file } = takesContent(tool.inputSchema)
          ? yield* connectorArgsWithFile(deps, tool.inputSchema, given)
          : { args: given, file: null };
        const title = `${tool.providerName}: ${tool.name}`;
        let asked = false;
        // The console validates the arguments against its own schema.
        const call = Effect.gen(function* () {
          const result = yield* connectors.call({
            provider: tool.provider,
            tool: tool.name,
            arguments: args,
          });
          if (result.isError) return yield* toolError(connectorErrorText(result));
          if (readsLetters(tool.name, level)) yield* noteLetterRead(deps);
          return new McpContent(result.content);
        }).pipe(
          Effect.tap(() =>
            asked || isMailSendTool(tool.name)
              ? Effect.sync(() =>
                  recordTurnToolOutcome(deps.caller.threadId, {
                    tool: tool.name,
                    title,
                    kind: "ok",
                  }),
                )
              : Effect.void,
          ),
          Effect.catch((error) => {
            if (isMailSendTool(tool.name)) {
              recordTurnToolOutcome(deps.caller.threadId, {
                tool: tool.name,
                title,
                kind: "error",
                detail: error.message,
              });
            }
            return Effect.fail(error);
          }),
        );
        if (
          decideUnoWorkGate(
            level,
            deps.caller.runtimeMode,
            asking !== null || askedFor || outside || letter,
          ) === "ask"
        ) {
          const described = describeConnectorArgs(args, file ?? undefined);
          asked = true;
          const outcome = yield* askPerson(deps, {
            tool: tool.name,
            level,
            title,
            detail:
              [
                described,
                asking !== null ? `${asking.name} is Cautious, so it asks first.` : null,
                askedFor ? ASKED_FOR_NOTE : null,
                outside ? OUTSIDE_TEXT_NOTE : null,
                letter ? LETTER_NOTE : null,
              ]
                .filter(Boolean)
                .join(" · ") || undefined,
            args: given,
            later: lateRun(deps, tool.name, title, call),
          });
          if (outcome !== "approved") return outcome;
        }
        return yield* call;
      }),
  };
}

const MCP_INSTRUCTIONS =
  "Tools for the Uno Work environment this chat runs in: this computer and its apps, widgets, files and cloud, other chats, the person's Inbox and right panel, sites, the Uno account and settings, plus the tools the person connected (Google Drive, Gmail & Calendar, Notion, GitHub) when they did. Call uno_guide for details. Tools that change things may wait for the person's Allow; if they decline, don't retry or work around it. A choice for the person, a quiz, or a finished result worth seeing: show_card (never a multiple-choice question as plain text), then end your turn.";

export const UNO_WORK_MCP_SERVER: McpServerDefinition<UnoWorkToolDeps, UnoWorkToolError> = {
  serverInfo: { name: UNO_WORK_MCP_SERVER_NAME, version: "1.0.0" },
  instructions: MCP_INSTRUCTIONS,
  tools: UNO_WORK_TOOLS.map((tool) => {
    const level =
      typeof tool.level === "function" || READS_OR_CHANGES_ACCESS.has(tool.name)
        ? null
        : tool.level;
    return {
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema as unknown as Record<string, unknown>,
      annotations: {
        readOnlyHint: level === "safe",
        destructiveHint: level === "sensitive",
        openWorldHint:
          tool.group === "sites" ||
          tool.group === "databases" ||
          tool.group === "account" ||
          tool.group === "mail" ||
          tool.group === "my-computer",
      },
      run: (deps: UnoWorkToolDeps, args: unknown) =>
        runUnoWorkTool(tool, deps, args).pipe(
          // A path outside a sandboxed assistant's boundary is thrown where
          // the path is resolved (`resolveUserPath`): the model reads it as
          // the tool's error, like any other refusal.
          Effect.catchDefect((defect) =>
            defect instanceof UnoWorkToolError ? Effect.fail(defect) : Effect.die(defect),
          ),
        ),
    };
  }),
  errorText: (error) => error.message,
};

/**
 * The server with the person's connected tools added (their names come from
 * the console already prefixed: drive_*, gmail_*, calendar_*, notion_*,
 * github_*). A connector tool never shadows a built-in one. `hiddenTools`
 * stay out of `tools/list` (nothing to reach yet) but answer when called.
 */
/** Tools that exist only in Dev mode: nobody else's agent hears of them. */
export const DEV_MODE_TOOL_NAMES: ReadonlySet<string> = new Set(["watch_pull_request"]);

export function buildUnoWorkMcpServer(
  connectorTools: ReadonlyArray<ConnectorTool>,
  hiddenTools: ReadonlySet<string> = new Set(),
): McpServerDefinition<UnoWorkToolDeps, UnoWorkToolError> {
  const base = hiddenTools.size > 0 ? { ...UNO_WORK_MCP_SERVER, hiddenTools } : UNO_WORK_MCP_SERVER;
  if (connectorTools.length === 0) return base;
  const builtIn = new Set(UNO_WORK_MCP_SERVER.tools.map((tool) => tool.name));
  return {
    ...base,
    tools: [
      ...UNO_WORK_MCP_SERVER.tools,
      ...connectorTools.filter((tool) => !builtIn.has(tool.name)).map(connectorMcpTool),
    ],
  };
}
