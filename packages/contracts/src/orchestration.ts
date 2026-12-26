import { Effect, Option, Schema, SchemaIssue, SchemaTransformation, Struct } from "effect";
import { ProviderOptionSelections } from "./model.ts";
import { RepositoryIdentity } from "./environment.ts";
import {
  ApprovalRequestId,
  CheckpointRef,
  CommandId,
  EventId,
  IsoDateTime,
  MessageId,
  NonNegativeInt,
  ProjectId,
  ProviderItemId,
  ThreadId,
  TrimmedNonEmptyString,
  TurnId,
  PositiveInt,
} from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";
import {
  OrchestrationSetThreadGoalInput,
  OrchestrationStopThreadGoalInput,
  OrchestrationStopThreadGoalResult,
  ThreadGoalState,
} from "./threadGoal.ts";
import {
  OrchestrationFindInThreadInput,
  OrchestrationFindInThreadResult,
  OrchestrationSearchThreadsInput,
  OrchestrationSearchThreadsResult,
} from "./threadSearch.ts";
import {
  ChangeRequestChecksState,
  ChangeRequestReviewState,
  ChangeRequestState,
  SourceControlProviderKind,
} from "./sourceControl.ts";
import {
  PROVIDER_SEND_TURN_MAX_VIDEO_BYTES,
  PROVIDER_SEND_TURN_MAX_VIDEO_DURATION_MS,
  UnoVideoJobId,
  VideoDigestId,
  VideoMimeType,
} from "./video.ts";

export const ORCHESTRATION_WS_METHODS = {
  dispatchCommand: "orchestration.dispatchCommand",
  getTurnDiff: "orchestration.getTurnDiff",
  getFullThreadDiff: "orchestration.getFullThreadDiff",
  regenerateThreadTitle: "orchestration.regenerateThreadTitle",
  getThreadTranscript: "orchestration.getThreadTranscript",
  searchThreads: "orchestration.searchThreads",
  findInThread: "orchestration.findInThread",
  setThreadGoal: "orchestration.setThreadGoal",
  stopThreadGoal: "orchestration.stopThreadGoal",
  replayEvents: "orchestration.replayEvents",
  subscribeShell: "orchestration.subscribeShell",
  subscribeThread: "orchestration.subscribeThread",
  subscribePromptSuggestion: "orchestration.subscribePromptSuggestion",
} as const;

export const ProviderApprovalPolicy = Schema.Literals([
  "untrusted",
  "on-failure",
  "on-request",
  "never",
]);
export type ProviderApprovalPolicy = typeof ProviderApprovalPolicy.Type;
export const ProviderSandboxMode = Schema.Literals([
  "read-only",
  "workspace-write",
  "danger-full-access",
]);
export type ProviderSandboxMode = typeof ProviderSandboxMode.Type;

/**
 * `ModelSelection` — selection of a model on a configured provider instance.
 *
 * The routing key is `instanceId` (a user-defined slug identifying one
 * configured provider instance). Drivers, credentials, working-directory
 * bindings, and any other per-instance state are recovered from the
 * runtime registry via the instance id.
 *
 * Wire legacy: persisted selections produced before the driver/instance
 * split carried a `provider: <driver-id>` field instead. The schema absorbs
 * that shape via a pre-decoding transform — `{provider, model}` is promoted
 * to `{instanceId: defaultInstanceIdForDriver(provider), model}`. No
 * post-decode compatibility code lives in the runtime; the transform is the
 * only compat surface.
 */
const ModelSelectionWire = Schema.Struct({
  instanceId: ProviderInstanceId,
  model: TrimmedNonEmptyString,
  options: Schema.optionalKey(ProviderOptionSelections),
});

// Source shape for persisted legacy payloads. Fields are typed as
// `Schema.Unknown` so malformed drafts still make it into the transform and
// fail validation through the target schema (with proper error messages)
// rather than at the source-struct layer where the error is less actionable.
const ModelSelectionSource = Schema.Struct({
  provider: Schema.optional(Schema.Unknown),
  instanceId: Schema.optional(Schema.Unknown),
  model: Schema.Unknown,
  options: Schema.optional(Schema.Unknown),
});

export const ModelSelection = ModelSelectionSource.pipe(
  Schema.decodeTo(
    ModelSelectionWire,
    SchemaTransformation.transformOrFail({
      decode: (raw) => {
        // Resolve the routing key: prefer an explicit `instanceId`; fall
        // back to promoting the legacy `provider` slug (the canonical
        // `defaultInstanceIdForDriver` mapping) so persisted rollout-era
        // payloads decode without data loss. The target schema brands the
        // string as `ProviderInstanceId`.
        const instanceIdSource =
          raw.instanceId !== undefined
            ? raw.instanceId
            : typeof raw.provider === "string"
              ? raw.provider
              : undefined;
        const base: Record<string, unknown> = {
          instanceId: instanceIdSource,
          model: raw.model,
        };
        if (raw.options !== undefined) base.options = raw.options;
        return Effect.succeed(base as typeof ModelSelectionWire.Encoded);
      },
      encode: (value) => {
        const base: Record<string, unknown> = {
          model: value.model,
          instanceId: value.instanceId,
        };
        if (value.options !== undefined) base.options = value.options;
        return Effect.succeed(base as typeof ModelSelectionSource.Encoded);
      },
    }),
  ),
);
export type ModelSelection = typeof ModelSelection.Type;

export const RuntimeMode = Schema.Literals([
  "approval-required",
  "auto-accept-edits",
  "full-access",
]);
export type RuntimeMode = typeof RuntimeMode.Type;
export const DEFAULT_RUNTIME_MODE: RuntimeMode = "full-access";
export const ProviderInteractionMode = Schema.Literals(["default", "plan", "image"]);
export type ProviderInteractionMode = typeof ProviderInteractionMode.Type;
export const DEFAULT_PROVIDER_INTERACTION_MODE: ProviderInteractionMode = "default";
export const ProviderRequestKind = Schema.Literals(["command", "file-read", "file-change"]);
export type ProviderRequestKind = typeof ProviderRequestKind.Type;
export const AssistantDeliveryMode = Schema.Literals(["buffered", "streaming"]);
export type AssistantDeliveryMode = typeof AssistantDeliveryMode.Type;
export const ProviderApprovalDecision = Schema.Literals([
  "accept",
  "acceptForSession",
  "decline",
  "cancel",
]);
export type ProviderApprovalDecision = typeof ProviderApprovalDecision.Type;

/** `approval.resolved` with this decision: nobody answered before the agent stopped waiting. */
export const APPROVAL_EXPIRED_DECISION = "expired";
export const ProviderUserInputAnswers = Schema.Record(Schema.String, Schema.Unknown);
export type ProviderUserInputAnswers = typeof ProviderUserInputAnswers.Type;

export const PROVIDER_SEND_TURN_MAX_INPUT_CHARS = 120_000;
export const PROVIDER_SEND_TURN_MAX_ATTACHMENTS = 100;
/**
 * Pictures the model sees inline in one message; the bytes travel inside the
 * turn command. Past either ceiling a picture goes as a file in `~/Uploads`,
 * like a picture too big to inline: the agent opens it from disk.
 */
export const PROVIDER_SEND_TURN_MAX_INLINE_IMAGES = 20;
export const PROVIDER_SEND_TURN_MAX_INLINE_IMAGE_TOTAL_BYTES = 80 * 1024 * 1024;
/**
 * A screen recording's key frames ride along as pictures on top of what the
 * person attached (Loom Work 28.10: a few by default, never more than this).
 */
export const PROVIDER_SEND_TURN_MAX_RECORDING_FRAMES = 24;
/** What one turn may carry in all: the person's attachments + recording frames. */
export const PROVIDER_SEND_TURN_MAX_TURN_ATTACHMENTS =
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS + PROVIDER_SEND_TURN_MAX_RECORDING_FRAMES;
export const PROVIDER_SEND_TURN_MAX_IMAGE_BYTES = 10 * 1024 * 1024;
/**
 * A non-image file attached to a message (pdf, docx, xlsx, zip…). It is not
 * sent to the model as a part: it lands in the person's `~/Uploads/YYYY-MM/`
 * on the chat's computer and the turn tells the model where. Same ceiling as
 * an upload into Files: bytes go in chunks and nothing holds the whole file,
 * so the real limit is the free space on the computer.
 */
export const PROVIDER_SEND_TURN_MAX_FILE_BYTES = 100 * 1024 ** 3;
/** Folder (inside the home / Files root) where chat attachments are saved. */
export const CHAT_UPLOADS_FOLDER = "Uploads";
/**
 * Where the composer stages a file's bytes (relative to the home) before the
 * turn is sent; the server then moves it to `Uploads/YYYY-MM/<name>`. Hidden
 * (dot-folder), so a half-sent upload never shows up in Files.
 */
export const CHAT_UPLOAD_INCOMING_FOLDER = "Uploads/.incoming";
export const CHAT_UPLOAD_ID_PATTERN = /^[a-z0-9][a-z0-9-]{7,63}$/i;
const CHAT_ATTACHMENT_PATH_MAX_CHARS = 4096;
const PROVIDER_SEND_TURN_MAX_IMAGE_DATA_URL_CHARS = 14_000_000;
const CHAT_ATTACHMENT_ID_MAX_CHARS = 128;
// Correlation id is command id by design in this model.
export const CorrelationId = CommandId;
export type CorrelationId = typeof CorrelationId.Type;

const ChatAttachmentId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(CHAT_ATTACHMENT_ID_MAX_CHARS),
  Schema.isPattern(/^[a-z0-9_-]+$/i),
);
export type ChatAttachmentId = typeof ChatAttachmentId.Type;

export const ChatImageAttachment = Schema.Struct({
  type: Schema.Literal("image"),
  id: ChatAttachmentId,
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(255)),
  mimeType: TrimmedNonEmptyString.check(Schema.isMaxLength(100), Schema.isPattern(/^image\//i)),
  sizeBytes: NonNegativeInt.check(Schema.isLessThanOrEqualTo(PROVIDER_SEND_TURN_MAX_IMAGE_BYTES)),
  /**
   * Absolute path of the copy saved for the person in `~/Uploads/YYYY-MM/` on
   * the chat's computer. Absent on older messages, connector (Telegram/Slack)
   * pictures and video frames.
   */
  savedPath: Schema.optional(
    TrimmedNonEmptyString.check(Schema.isMaxLength(CHAT_ATTACHMENT_PATH_MAX_CHARS)),
  ),
});
export type ChatImageAttachment = typeof ChatImageAttachment.Type;

/** Any other file, already saved on the chat's computer at `path`. */
export const ChatFileAttachment = Schema.Struct({
  type: Schema.Literal("file"),
  id: ChatAttachmentId,
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(255)),
  mimeType: TrimmedNonEmptyString.check(Schema.isMaxLength(255)),
  sizeBytes: NonNegativeInt.check(Schema.isLessThanOrEqualTo(PROVIDER_SEND_TURN_MAX_FILE_BYTES)),
  /** Absolute path in `~/Uploads/YYYY-MM/` on the chat's computer. */
  path: TrimmedNonEmptyString.check(Schema.isMaxLength(CHAT_ATTACHMENT_PATH_MAX_CHARS)),
});
export type ChatFileAttachment = typeof ChatFileAttachment.Type;

export const ChatVideoDigestAttachment = Schema.Struct({
  type: Schema.Literal("video_digest"),
  id: ChatAttachmentId,
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(255)),
  sourceMimeType: VideoMimeType,
  sourceSizeBytes: NonNegativeInt.check(
    Schema.isLessThanOrEqualTo(PROVIDER_SEND_TURN_MAX_VIDEO_BYTES),
  ),
  durationMs: NonNegativeInt.check(
    Schema.isLessThanOrEqualTo(PROVIDER_SEND_TURN_MAX_VIDEO_DURATION_MS),
  ),
  digestId: VideoDigestId,
  jobId: UnoVideoJobId,
  frameCount: NonNegativeInt,
  transcriptSegmentCount: NonNegativeInt,
  posterPreviewUrl: Schema.optional(Schema.String),
});
export type ChatVideoDigestAttachment = typeof ChatVideoDigestAttachment.Type;

const UploadChatImageAttachment = Schema.Struct({
  type: Schema.Literal("image"),
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(255)),
  mimeType: TrimmedNonEmptyString.check(Schema.isMaxLength(100), Schema.isPattern(/^image\//i)),
  sizeBytes: NonNegativeInt.check(Schema.isLessThanOrEqualTo(PROVIDER_SEND_TURN_MAX_IMAGE_BYTES)),
  dataUrl: TrimmedNonEmptyString.check(
    Schema.isMaxLength(PROVIDER_SEND_TURN_MAX_IMAGE_DATA_URL_CHARS),
  ),
});
export type UploadChatImageAttachment = typeof UploadChatImageAttachment.Type;

export const UploadChatVideoDigestAttachment = Schema.Struct({
  type: Schema.Literal("video_digest"),
  digestId: VideoDigestId,
  jobId: UnoVideoJobId,
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(255)),
});
export type UploadChatVideoDigestAttachment = typeof UploadChatVideoDigestAttachment.Type;

/**
 * A file the composer already staged at `~/Uploads/.incoming/<uploadId>` on
 * the chat's computer (chunked `projects.writeFile`); the server moves it to
 * `~/Uploads/YYYY-MM/<name>` when the turn is dispatched.
 */
export const UploadChatFileAttachment = Schema.Struct({
  type: Schema.Literal("file"),
  uploadId: TrimmedNonEmptyString.check(Schema.isPattern(CHAT_UPLOAD_ID_PATTERN)),
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(255)),
  mimeType: Schema.String.check(Schema.isMaxLength(255)),
  sizeBytes: NonNegativeInt.check(Schema.isLessThanOrEqualTo(PROVIDER_SEND_TURN_MAX_FILE_BYTES)),
});
export type UploadChatFileAttachment = typeof UploadChatFileAttachment.Type;

export const ChatAttachment = Schema.Union([
  ChatImageAttachment,
  ChatVideoDigestAttachment,
  ChatFileAttachment,
]);
export type ChatAttachment = typeof ChatAttachment.Type;
const UploadChatAttachment = Schema.Union([
  UploadChatImageAttachment,
  UploadChatVideoDigestAttachment,
  UploadChatFileAttachment,
]);
export type UploadChatAttachment = typeof UploadChatAttachment.Type;

export const ProjectScriptIcon = Schema.Literals([
  "play",
  "test",
  "lint",
  "configure",
  "build",
  "debug",
]);
export type ProjectScriptIcon = typeof ProjectScriptIcon.Type;

export const ProjectScript = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  command: TrimmedNonEmptyString,
  icon: ProjectScriptIcon,
  runOnWorktreeCreate: Schema.Boolean,
  // Dev mode: runs in the chat's worktree when the chat settles, e.g. `cargo clean`.
  runOnSettle: Schema.optional(Schema.Boolean),
});
export type ProjectScript = typeof ProjectScript.Type;

// See OrchestrationProject.computer.
export const ProjectComputer = Schema.Struct({
  computerId: TrimmedNonEmptyString,
  computerName: TrimmedNonEmptyString,
  // Absolute, on that computer.
  path: TrimmedNonEmptyString,
});
export type ProjectComputer = typeof ProjectComputer.Type;

// A turn of a chat on the person's own computer waits for it (asleep, offline):
// paused, not failed; cleared when the computer is back or the turn stops.
export const ThreadComputerWait = Schema.Struct({
  computerId: TrimmedNonEmptyString,
  computerName: TrimmedNonEmptyString,
  since: IsoDateTime,
});
export type ThreadComputerWait = typeof ThreadComputerWait.Type;

/**
 * The agent's turn is over but its work isn't (T71, Misha 24.11: "it told me
 * Ready though it hasn't finished the work"): background agents, commands or
 * monitors it started are still running and will wake it when they finish.
 * The chat is not Ready, yet not busy either — a message goes in at once.
 * Kept by the daemon from the harness's own task events (sessionActivity);
 * cleared when the work ends or the harness goes (a restart takes it along).
 */
export const ThreadBackgroundWork = Schema.Struct({
  /** Live background tasks (agents, commands, monitors). */
  count: NonNegativeInt,
  /** When the oldest of them started. */
  since: IsoDateTime,
});
export type ThreadBackgroundWork = typeof ThreadBackgroundWork.Type;

/**
 * "Waiting for you" (T52, Misha 20.11/23.11): what in a chat still waits for
 * the person — a card (`show_card`) they haven't answered, links to their own
 * sites and reports (uno4.me) they haven't opened. The daemon keeps it
 * (`@t3tools/shared/pendingForYou`), so the strip above the composer, the
 * sidebar's count and the Inbox agree on every device.
 */
export const ThreadPendingLink = Schema.Struct({
  href: Schema.String,
  label: Schema.String,
  opened: Schema.Boolean,
});
export type ThreadPendingLink = typeof ThreadPendingLink.Type;

export const ThreadPendingItem = Schema.Struct({
  /** `card:<attachmentId>` or `links:<messageId>`; stable. */
  id: Schema.String,
  kind: Schema.Literals(["card", "links"]),
  title: Schema.String,
  createdAt: IsoDateTime,
  /** Posted in a turn the person's own message started: it answers them. */
  answersYou: Schema.Boolean,
  /** The chat whose agent's message started that turn; null when the person's. */
  broughtByThreadId: Schema.NullOr(ThreadId),
  /** kind "links": the agent's message with them. */
  messageId: Schema.NullOr(MessageId),
  /** kind "card": the page's activity (the feed row) and its page. */
  activityId: Schema.NullOr(Schema.String),
  attachmentId: Schema.NullOr(Schema.String),
  links: Schema.Array(ThreadPendingLink),
});
export type ThreadPendingItem = typeof ThreadPendingItem.Type;

export const ThreadPendingForYou = Schema.Struct({
  /** What still waits: answers to the person first, then the oldest first. */
  items: Schema.Array(ThreadPendingItem),
  /** Waiting items the person hid ("Not needed"). */
  hidden: Schema.Array(ThreadPendingItem),
  /** Cards a newer card replaced (activity ids): dimmed in the feed. */
  replacedActivityIds: Schema.Array(Schema.String),
});
export type ThreadPendingForYou = typeof ThreadPendingForYou.Type;

export const OrchestrationProject = Schema.Struct({
  id: ProjectId,
  title: TrimmedNonEmptyString,
  workspaceRoot: TrimmedNonEmptyString,
  repositoryIdentity: Schema.optional(Schema.NullOr(RepositoryIdentity)),
  defaultModelSelection: Schema.NullOr(ModelSelection),
  scripts: Schema.Array(ProjectScript),
  // A folder on the person's own computer this project stands for (computers
  // lifecycle, computers.ts): its chats run here, their commands and files
  // there. Absent or null: a project of this computer.
  computer: Schema.optional(Schema.NullOr(ProjectComputer)),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  deletedAt: Schema.NullOr(IsoDateTime),
});
export type OrchestrationProject = typeof OrchestrationProject.Type;

export const OrchestrationMessageRole = Schema.Literals(["user", "assistant", "system"]);
export type OrchestrationMessageRole = typeof OrchestrationMessageRole.Type;

/**
 * Who drives a thread right now. A thread another thread's agent spawned
 * starts as "agent": the spawning agent may write into it even mid-turn. A
 * human message flips it to "human"; from then on the spawning agent writes
 * like any other agent — only when the chat is free (not running, not
 * waiting for the person). It never locks agents out: only the person's
 * "Don't let agents write here" (`agentsClosedAt`) does. Absent on the wire
 * means "human".
 */
export const ThreadController = Schema.Literals(["human", "agent"]);
export type ThreadController = typeof ThreadController.Type;

/**
 * Who handles a chat the person handed off ("Hand to…", T63 24.11): another
 * chat (a coordinator) or an assistant's conversation. It gets a brief, then
 * this chat's Ready and questions instead of the person, and may write here
 * and answer with text; approvals, secrets, payments and sign-ins stay with
 * the person. "Take back" clears it; so does deleting or archiving the
 * handler. Absent / null: nobody, the person handles it.
 */
export const ThreadHandlerKind = Schema.Literals(["chat", "assistant", "bot"]);
export type ThreadHandlerKind = typeof ThreadHandlerKind.Type;

/**
 * How a Uno Work 2.0 bot handles a handed 1.x chat (Contract B):
 * - `takeover`        — bot drives the chat (replies, answers text user input, next steps);
 * - `drain_and_close` — bot only observes the active turn and closes/releases; no new turns.
 */
export const ThreadHandlerBotMode = Schema.Literals(["takeover", "drain_and_close"]);
export type ThreadHandlerBotMode = typeof ThreadHandlerBotMode.Type;

/** Prefix used for the synthetic `threadId` stored on `kind: "bot"` handlers (1.x compat). */
export const BOT_HANDLER_THREAD_PREFIX = "bot:";

export const botHandlerThreadId = (botId: string): ThreadId =>
  ThreadId.make(`${BOT_HANDLER_THREAD_PREFIX}${botId.trim()}`);

/**
 * The handler lives on ANOTHER computer of the person's account ("Hand to…"
 * across computers, T63-C 26.11): a cloud computer (its Uno box), reached
 * through the console's pairing like every cross-computer call. Absent /
 * null: the handler is a chat on this computer.
 */
export const ThreadHandlerComputer = Schema.Struct({
  boxId: Schema.Number,
  name: Schema.String,
});
export type ThreadHandlerComputer = typeof ThreadHandlerComputer.Type;

export const ThreadHandler = Schema.Struct({
  threadId: ThreadId,
  kind: ThreadHandlerKind,
  // See ThreadHandlerComputer. Absent / null: on this computer.
  computer: Schema.optional(Schema.NullOr(ThreadHandlerComputer)),
  // The handler's title when handed (the sidebar shows the live one).
  title: Schema.optional(Schema.NullOr(Schema.String)),
  // What the person told the handler ("take it to launch, ask me only about money").
  note: Schema.optional(Schema.NullOr(Schema.String)),
  handedAt: IsoDateTime,
  // Bot 2.0 handler fields (when kind === "bot"; optional for 1.x compatibility).
  botId: Schema.optional(TrimmedNonEmptyString),
  mode: Schema.optional(ThreadHandlerBotMode),
  pausedByHuman: Schema.optional(Schema.Boolean),
  pausedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  attachedTaskId: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  label: Schema.optional(Schema.NullOr(Schema.String)),
});
export type ThreadHandler = typeof ThreadHandler.Type;

/** Events emitted from Uno Work daemon to a Bot 2.0 handler (Contract B). */
export const BotThreadEventType = Schema.Literals([
  "turn_completed",
  "waiting_user_input",
  "approval_required",
  "human_took_over",
  "human_resumed",
  "error",
  "released",
]);
export type BotThreadEventType = typeof BotThreadEventType.Type;

export const BotThreadUserInputQuestion = Schema.Struct({
  id: Schema.String,
  prompt: Schema.String,
  options: Schema.optional(Schema.Array(Schema.String)),
});
export type BotThreadUserInputQuestion = typeof BotThreadUserInputQuestion.Type;

export const BotThreadUserInputRequest = Schema.Struct({
  request_id: Schema.String,
  questions: Schema.Array(BotThreadUserInputQuestion),
});
export type BotThreadUserInputRequest = typeof BotThreadUserInputRequest.Type;

export const BotThreadApprovalRequest = Schema.Struct({
  request_id: Schema.String,
  summary: Schema.String,
  tool_name: Schema.optional(Schema.String),
  /** What it is about ("command", "file-change", "file-read") and exactly what: the bot asks in the person's words. */
  kind: Schema.optional(Schema.String),
  detail: Schema.optional(Schema.String),
});
export type BotThreadApprovalRequest = typeof BotThreadApprovalRequest.Type;

/** A request the bot was told of waits no longer, wherever it was answered. No `decision`: nobody answered, it was taken back. */
export const BotThreadResolvedRequest = Schema.Struct({
  request_id: Schema.String,
  kind: Schema.Literals(["approval", "question"]),
  decision: Schema.optional(Schema.String),
});
export type BotThreadResolvedRequest = typeof BotThreadResolvedRequest.Type;

/** With an `error` that is a plan's limit: may the bot send the chat on with another subscription (`answers.move_*` of its reply)? */
export const BotThreadLimit = Schema.Struct({
  /** This computer can do it, and somebody else is signed in on it. */
  can_move: Schema.Boolean,
  /** Whose limit it is: "claude", "codex", "antigravity". */
  harness: Schema.String,
  model: Schema.optional(Schema.String),
  /** The person chose this chat's model themselves: ask, don't move. */
  by_person: Schema.optional(Schema.Boolean),
  /** Not the chat the bot leads stands, but one it has started. */
  chat: Schema.optional(Schema.String),
  chat_title: Schema.optional(Schema.String),
});
export type BotThreadLimit = typeof BotThreadLimit.Type;

/** A chat that the one a bot leads has started, and that goes no further by itself. */
export const BotStandingChat = Schema.Struct({
  chat: Schema.String,
  chat_title: Schema.String,
  /** It waits for the person, has fallen, or stands at its plan's limit. */
  state: Schema.Literals(["asks", "failed", "limit"]),
});
export type BotStandingChat = typeof BotStandingChat.Type;

export const BotThreadEvent = Schema.Struct({
  event_id: Schema.String,
  event_type: BotThreadEventType,
  bot_id: Schema.String,
  computer_id: Schema.optional(Schema.String),
  box_id: Schema.optional(Schema.Number),
  thread_id: Schema.String,
  mode: ThreadHandlerBotMode,
  attached_task_id: Schema.optional(Schema.NullOr(Schema.String)),
  title: Schema.optional(Schema.String),
  project_name: Schema.optional(Schema.NullOr(Schema.String)),
  summary: Schema.optional(Schema.String),
  last_assistant_text: Schema.optional(Schema.NullOr(Schema.String)),
  user_input_request: Schema.optional(BotThreadUserInputRequest),
  approval_request: Schema.optional(BotThreadApprovalRequest),
  /** With `human_resumed`: only this request is over, the chat was the bot's all the time. */
  resolved_request: Schema.optional(BotThreadResolvedRequest),
  error_message: Schema.optional(Schema.NullOr(Schema.String)),
  /** With `error`: this computer sends the chat on by itself then (the plan's limit renews). */
  resume_at: Schema.optional(IsoDateTime),
  limit: Schema.optional(BotThreadLimit),
  /** With `turn_completed`: the chat's agent called the person or left a card for them, in its words. */
  needs_person: Schema.optional(Schema.String),
  /** `turn_completed`: chats or commands it has started still run and wake it again. */
  work_goes_on: Schema.optional(Schema.Boolean),
  /** With `turn_completed`: chats it has started that stand and will not wake it. */
  stands: Schema.optional(Schema.Array(BotStandingChat)),
  turn_count: Schema.optional(NonNegativeInt),
  timestamp: IsoDateTime,
});
export type BotThreadEvent = typeof BotThreadEvent.Type;

/** Actions a Bot 2.0 handler may request on a handed 1.x thread (Contract B). */
export const BotHandedReplyAction = Schema.Literals([
  "send_message",
  "answer_user_input",
  "release",
]);
export type BotHandedReplyAction = typeof BotHandedReplyAction.Type;

export const BotHandedReplyRequest = Schema.Struct({
  bot_id: TrimmedNonEmptyString,
  action: BotHandedReplyAction,
  text: Schema.optional(Schema.String),
  request_id: Schema.optional(Schema.String),
  answers: Schema.optional(ProviderUserInputAnswers),
  reason: Schema.optional(Schema.String),
  correlation_id: Schema.optional(Schema.String),
});
export type BotHandedReplyRequest = typeof BotHandedReplyRequest.Type;

/** How a chat can be handed: at most this many handlers in a chain (A → B → C). */
export const THREAD_HANDLER_MAX_DEPTH = 3;

/**
 * How a chat relates to the assistant ("Uno"):
 * - `chat`    — THE assistant chat: one per computer, pinned on top of the
 *               sidebar. Its workspace is the assistant's (instructions,
 *               notes, tools); the assistant is a property of the chat, not
 *               a project the person has to know about.
 * - `spawned` — a chat the assistant started (manager `create_thread`),
 *               labelled "from Uno".
 * Absent / null: a regular chat.
 */
export const ThreadAssistantRole = Schema.Literals(["chat", "spawned"]);
export type ThreadAssistantRole = typeof ThreadAssistantRole.Type;

/**
 * Who started a chat, read from the command that created it: "agent" —
 * another chat's agent (the bridge); "assistant" — Uno (its schedules too);
 * "app" — an app on this computer (App SDK tasks, plugin panels). Absent /
 * null: the person (here, through Telegram / Slack, or from their other
 * computer) or the daemon on their behalf (the first chat it opens).
 */
export const ThreadStartedBy = Schema.Literals(["agent", "assistant", "app"]);
export type ThreadStartedBy = typeof ThreadStartedBy.Type;

/**
 * What a chat another chat's agent started is for (Misha 14.11), said by that
 * agent in `chat_create`:
 * - `subagent` — a short helper on any harness (a lookup, a review, a second
 *   opinion): the agent waits for its answer and moves on;
 * - `thread`   — a long work chat the agent runs, one the person may join.
 * Absent / null: `thread` (and every chat the person started).
 */
export const ThreadSpawnKind = Schema.Literals(["subagent", "thread"]);
export type ThreadSpawnKind = typeof ThreadSpawnKind.Type;

/**
 * Who a chat answers to right now, for the sidebar's "Mine" filter (Misha
 * 28.10). Fields on the thread and its shell, all optional so older servers
 * decode:
 * - `startedBy` — see ThreadStartedBy;
 * - `latestPersonMessageAt` — the latest user-role message the person wrote
 *   (not one an agent, Uno or an app sent): a turn after it answers them;
 * - `personCalledAt` / `personCalledByThreadId` / `personCallReason` — an
 *   agent (the chat itself, the chat that started it, any other chat, Uno)
 *   asked the person to look at this chat; cleared when an agent says they
 *   are no longer needed. The person's own message, Read or Done after
 *   `personCalledAt` answers the call (derived on the client).
 */

export const OrchestrationMessage = Schema.Struct({
  id: MessageId,
  role: OrchestrationMessageRole,
  text: Schema.String,
  attachments: Schema.optional(Schema.Array(ChatAttachment)),
  // Set on a user-role message another thread's agent sent (via the bridge);
  // absent/null means a human wrote it.
  sentByThreadId: Schema.optional(Schema.NullOr(ThreadId)),
  turnId: Schema.NullOr(TurnId),
  streaming: Schema.Boolean,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type OrchestrationMessage = typeof OrchestrationMessage.Type;

export const OrchestrationProposedPlanId = TrimmedNonEmptyString;
export type OrchestrationProposedPlanId = typeof OrchestrationProposedPlanId.Type;

export const OrchestrationProposedPlan = Schema.Struct({
  id: OrchestrationProposedPlanId,
  turnId: Schema.NullOr(TurnId),
  planMarkdown: TrimmedNonEmptyString,
  implementedAt: Schema.NullOr(IsoDateTime).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  implementationThreadId: Schema.NullOr(ThreadId).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type OrchestrationProposedPlan = typeof OrchestrationProposedPlan.Type;

const SourceProposedPlanReference = Schema.Struct({
  threadId: ThreadId,
  planId: OrchestrationProposedPlanId,
});

export const OrchestrationSessionStatus = Schema.Literals([
  "idle",
  "starting",
  "running",
  "ready",
  "interrupted",
  "stopped",
  "error",
]);
export type OrchestrationSessionStatus = typeof OrchestrationSessionStatus.Type;

export const OrchestrationSessionErrorClass = Schema.Literals([
  "billing_error",
  "provider_error",
  "transport_error",
  "validation_error",
  "unknown",
]);
export type OrchestrationSessionErrorClass = typeof OrchestrationSessionErrorClass.Type;

export const OrchestrationSession = Schema.Struct({
  threadId: ThreadId,
  status: OrchestrationSessionStatus,
  providerName: Schema.NullOr(TrimmedNonEmptyString),
  providerInstanceId: Schema.optional(ProviderInstanceId),
  runtimeMode: RuntimeMode.pipe(Schema.withDecodingDefault(Effect.succeed(DEFAULT_RUNTIME_MODE))),
  activeTurnId: Schema.NullOr(TurnId),
  lastError: Schema.NullOr(TrimmedNonEmptyString),
  lastErrorClass: Schema.optional(Schema.NullOr(OrchestrationSessionErrorClass)),
  updatedAt: IsoDateTime,
});
export type OrchestrationSession = typeof OrchestrationSession.Type;

export const OrchestrationCheckpointFile = Schema.Struct({
  path: TrimmedNonEmptyString,
  kind: TrimmedNonEmptyString,
  additions: NonNegativeInt,
  deletions: NonNegativeInt,
});
export type OrchestrationCheckpointFile = typeof OrchestrationCheckpointFile.Type;

export const OrchestrationCheckpointStatus = Schema.Literals(["ready", "missing", "error"]);
export type OrchestrationCheckpointStatus = typeof OrchestrationCheckpointStatus.Type;

export const OrchestrationCheckpointSummary = Schema.Struct({
  turnId: TurnId,
  checkpointTurnCount: NonNegativeInt,
  checkpointRef: CheckpointRef,
  status: OrchestrationCheckpointStatus,
  files: Schema.Array(OrchestrationCheckpointFile),
  assistantMessageId: Schema.NullOr(MessageId),
  completedAt: IsoDateTime,
});
export type OrchestrationCheckpointSummary = typeof OrchestrationCheckpointSummary.Type;

export const OrchestrationThreadActivityTone = Schema.Literals([
  "info",
  "tool",
  "approval",
  "error",
]);
export type OrchestrationThreadActivityTone = typeof OrchestrationThreadActivityTone.Type;

export const OrchestrationThreadActivity = Schema.Struct({
  id: EventId,
  tone: OrchestrationThreadActivityTone,
  kind: TrimmedNonEmptyString,
  summary: TrimmedNonEmptyString,
  payload: Schema.Unknown,
  turnId: Schema.NullOr(TurnId),
  sequence: Schema.optional(NonNegativeInt),
  createdAt: IsoDateTime,
});
export type OrchestrationThreadActivity = typeof OrchestrationThreadActivity.Type;

const OrchestrationLatestTurnState = Schema.Literals([
  "running",
  "interrupted",
  "completed",
  "error",
]);
export type OrchestrationLatestTurnState = typeof OrchestrationLatestTurnState.Type;

export const OrchestrationLatestTurn = Schema.Struct({
  turnId: TurnId,
  state: OrchestrationLatestTurnState,
  requestedAt: IsoDateTime,
  startedAt: Schema.NullOr(IsoDateTime),
  completedAt: Schema.NullOr(IsoDateTime),
  assistantMessageId: Schema.NullOr(MessageId),
  sourceProposedPlan: Schema.optional(SourceProposedPlanReference),
});
export type OrchestrationLatestTurn = typeof OrchestrationLatestTurn.Type;

/**
 * What the agent's watch on a pull request already told it (`watch_pull_request`).
 * The fields follow upstream's ThreadPullRequestWatch; `failedReads` counts reads
 * in a row that the host refused.
 */
export const ThreadPullRequestWatch = Schema.Struct({
  startedAt: IsoDateTime,
  headSha: Schema.NullOr(TrimmedNonEmptyString),
  failedChecks: Schema.Array(Schema.String),
  passed: Schema.Boolean,
  passedChecks: Schema.Array(Schema.String),
  owedChecks: Schema.Array(Schema.String),
  remarksThrough: IsoDateTime,
  remarkIds: Schema.Array(Schema.String),
  conflicting: Schema.Boolean,
  wakes: NonNegativeInt,
  checksAwaitedSince: Schema.NullOr(IsoDateTime),
  failedReads: NonNegativeInt,
});
export type ThreadPullRequestWatch = typeof ThreadPullRequestWatch.Type;

/**
 * A pull request tied to a thread. Dev mode only: found by the thread's branch
 * or read from `gh pr create` in its output. `snapshot` is the host's last
 * answer, null until the first read.
 */
export const ThreadPullRequest = Schema.Struct({
  provider: SourceControlProviderKind,
  repository: TrimmedNonEmptyString,
  number: PositiveInt,
  url: Schema.String,
  source: Schema.Literals(["branch", "created"]),
  linkedAt: IsoDateTime,
  snapshot: Schema.NullOr(
    Schema.Struct({
      title: TrimmedNonEmptyString,
      state: ChangeRequestState,
      isDraft: Schema.Boolean,
      headBranch: TrimmedNonEmptyString,
      baseBranch: TrimmedNonEmptyString,
      updatedAt: Schema.NullOr(Schema.String),
      mergedAt: Schema.NullOr(Schema.String),
      closedAt: Schema.NullOr(Schema.String),
      checks: ChangeRequestChecksState,
      review: ChangeRequestReviewState,
      syncedAt: IsoDateTime,
    }),
  ),
  /** Set while the agent is watching this pull request. */
  watch: Schema.optional(ThreadPullRequestWatch),
});
export type ThreadPullRequest = typeof ThreadPullRequest.Type;

// Where a chat came from when it did not start in Uno Work. Today the only
// source is a program on the person's connected computer (Connect my computer).
// The chat's history stays there and on this computer's disk as plain files;
// it never enters the orchestration events. `computerId` + `tool` + `sessionId`
// identify the chat: the same session scanned again is the same chat.
export const ImportedChatTool = Schema.Literals(["claude", "codex", "opencode"]);
export type ImportedChatTool = typeof ImportedChatTool.Type;

export const ThreadComputerSource = Schema.Struct({
  kind: Schema.Literal("computer"),
  computerId: TrimmedNonEmptyString,
  computerName: TrimmedNonEmptyString,
  tool: ImportedChatTool,
  sessionId: TrimmedNonEmptyString,
  // The session's file on the computer; for OpenCode, its database.
  path: TrimmedNonEmptyString,
  // The folder the chat ran in on the computer, when the session says.
  cwd: Schema.NullOr(TrimmedNonEmptyString),
  // Last activity on the computer. An imported chat's `updatedAt` follows it.
  lastActiveAt: IsoDateTime,
});
export type ThreadComputerSource = typeof ThreadComputerSource.Type;

export const ThreadSource = ThreadComputerSource;
export type ThreadSource = typeof ThreadSource.Type;

// The wake time of a chat snoozed "until opened": no timer, it comes back when
// the person opens it or something happens in it. Compare with it instead of
// inventing a far date; the decider only needs it to be in the future.
export const SNOOZED_UNTIL_OPENED = "9999-12-31T23:59:59.000Z";

export const OrchestrationThread = Schema.Struct({
  id: ThreadId,
  projectId: ProjectId,
  title: TrimmedNonEmptyString,
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_PROVIDER_INTERACTION_MODE)),
  ),
  branch: Schema.NullOr(TrimmedNonEmptyString),
  worktreePath: Schema.NullOr(TrimmedNonEmptyString),
  latestTurn: Schema.NullOr(OrchestrationLatestTurn),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  archivedAt: Schema.NullOr(IsoDateTime).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  // When the thread is pinned to the top of the sidebar, the moment the pin
  // was set; null when unpinned. Optional-with-default so snapshots from a
  // pre-pinning server still decode.
  pinnedAt: Schema.NullOr(IsoDateTime).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  // Snooze is an overlay on the thread's lifecycle, not a destination: a
  // snoozed thread is hidden from the sidebar inbox until snoozedUntil passes
  // or the thread raises its hand (approval / input / new turn). Timer wakes
  // are derived on read: no event fires when snoozedUntil passes. Optional
  // so payloads from pre-snooze servers still decode.
  snoozedUntil: Schema.optional(Schema.NullOr(IsoDateTime)),
  snoozedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  // Manual settle lifecycle, wire-compatible with upstream T3 Code:
  // "settled" = the user parked the thread (thread.settle), "active" = the
  // user pulled it back out (thread.unsettle) so it does not auto-settle
  // again until real activity resets the override to null. Automatic
  // settling after idle days is computed on the client in this fork.
  // Optional so payloads from pre-settle servers still decode.
  settledOverride: Schema.optional(Schema.NullOr(Schema.Literals(["settled", "active"]))),
  settledAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  // Dev mode (migration 055): the thread's pull requests, see ThreadPullRequest.
  pullRequests: Schema.optional(Schema.Array(ThreadPullRequest)),
  // The person keeps this thread from settling by itself when its PR merges.
  autoSettleDisabledAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  // Read watermark (migration 052): the last time the person opened this chat
  // on any client (web Work or the T3 phone app). Null: never visited, or
  // marked unread. Optional so payloads from older servers still decode.
  lastVisitedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  // Work's manual "Read" (the chat stops asking for "Your turn"); null when
  // never pressed or marked unread since (migration 052).
  readAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  // When any of the read state above last changed on the server (visit,
  // Read, mark unread): clients adopt a server decision they have not seen
  // yet, even when it lowers the mark (mark unread from another device).
  readStateUpdatedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  // The thread whose agent created this one (bridge `POST /api/threads`);
  // null for threads a human (or the manager) created. Immutable.
  spawnedByThreadId: Schema.optional(Schema.NullOr(ThreadId)),
  // See ThreadSpawnKind. Immutable, like spawnedByThreadId.
  spawnKind: Schema.optional(Schema.NullOr(ThreadSpawnKind)),
  // See ThreadController. Absent means "human".
  controller: Schema.optional(ThreadController),
  controlChangedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  // Set when the person turned on "Don't let agents write here" for this
  // chat: every agent's message is refused (409 agents_closed) until they
  // turn it off. Null / absent: agents may write when the chat is free.
  agentsClosedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  // See ThreadHandler. Absent or null: the person handles the chat.
  handler: Schema.optional(Schema.NullOr(ThreadHandler)),
  // See ThreadAssistantRole. Optional so pre-assistant-chat servers decode.
  assistantRole: Schema.optional(Schema.NullOr(ThreadAssistantRole)),
  // See ThreadStartedBy and the note under it.
  startedBy: Schema.optional(Schema.NullOr(ThreadStartedBy)),
  latestPersonMessageAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  personCalledAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  personCalledByThreadId: Schema.optional(Schema.NullOr(ThreadId)),
  personCallReason: Schema.optional(Schema.NullOr(Schema.String)),
  // See ThreadSource. Absent or null: the chat started in Uno Work.
  source: Schema.optional(Schema.NullOr(ThreadSource)),
  // See ThreadComputerWait. Absent or null: not waiting for a computer.
  computerWait: Schema.optional(Schema.NullOr(ThreadComputerWait)),
  // See ThreadBackgroundWork. Absent or null: nothing left running.
  backgroundWork: Schema.optional(Schema.NullOr(ThreadBackgroundWork)),
  // See ThreadPendingForYou. Absent: an older daemon.
  pendingForYou: Schema.optional(Schema.NullOr(ThreadPendingForYou)),
  deletedAt: Schema.NullOr(IsoDateTime),
  messages: Schema.Array(OrchestrationMessage),
  proposedPlans: Schema.Array(OrchestrationProposedPlan).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  activities: Schema.Array(OrchestrationThreadActivity),
  checkpoints: Schema.Array(OrchestrationCheckpointSummary),
  session: Schema.NullOr(OrchestrationSession),
});
export type OrchestrationThread = typeof OrchestrationThread.Type;

export const OrchestrationReadModel = Schema.Struct({
  snapshotSequence: NonNegativeInt,
  projects: Schema.Array(OrchestrationProject),
  threads: Schema.Array(OrchestrationThread),
  updatedAt: IsoDateTime,
});
export type OrchestrationReadModel = typeof OrchestrationReadModel.Type;

export const OrchestrationProjectShell = Schema.Struct({
  id: ProjectId,
  title: TrimmedNonEmptyString,
  workspaceRoot: TrimmedNonEmptyString,
  repositoryIdentity: Schema.optional(Schema.NullOr(RepositoryIdentity)),
  defaultModelSelection: Schema.NullOr(ModelSelection),
  scripts: Schema.Array(ProjectScript),
  // See OrchestrationProject.computer.
  computer: Schema.optional(Schema.NullOr(ProjectComputer)),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type OrchestrationProjectShell = typeof OrchestrationProjectShell.Type;

export const OrchestrationThreadShell = Schema.Struct({
  id: ThreadId,
  projectId: ProjectId,
  title: TrimmedNonEmptyString,
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_PROVIDER_INTERACTION_MODE)),
  ),
  branch: Schema.NullOr(TrimmedNonEmptyString),
  worktreePath: Schema.NullOr(TrimmedNonEmptyString),
  latestTurn: Schema.NullOr(OrchestrationLatestTurn),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  archivedAt: Schema.NullOr(IsoDateTime).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  // Pin timestamp (null when unpinned). Optional-with-default so shells from a
  // pre-pinning server still decode.
  pinnedAt: Schema.NullOr(IsoDateTime).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  // See OrchestrationThread.snoozedUntil.
  snoozedUntil: Schema.optional(Schema.NullOr(IsoDateTime)),
  snoozedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  // See OrchestrationThread.settledOverride.
  settledOverride: Schema.optional(Schema.NullOr(Schema.Literals(["settled", "active"]))),
  settledAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  // Dev mode (migration 055): the thread's pull requests, see ThreadPullRequest.
  pullRequests: Schema.optional(Schema.Array(ThreadPullRequest)),
  // The person keeps this thread from settling by itself when its PR merges.
  autoSettleDisabledAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  // Read watermark (migration 052): the last time the person opened this chat
  // on any client (web Work or the T3 phone app). Null: never visited, or
  // marked unread. Optional so payloads from older servers still decode.
  lastVisitedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  // Work's manual "Read" (the chat stops asking for "Your turn"); null when
  // never pressed or marked unread since (migration 052).
  readAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  // When any of the read state above last changed on the server (visit,
  // Read, mark unread): clients adopt a server decision they have not seen
  // yet, even when it lowers the mark (mark unread from another device).
  readStateUpdatedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  // See OrchestrationThread.spawnedByThreadId / controller.
  spawnedByThreadId: Schema.optional(Schema.NullOr(ThreadId)),
  spawnKind: Schema.optional(Schema.NullOr(ThreadSpawnKind)),
  controller: Schema.optional(ThreadController),
  controlChangedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  // See OrchestrationThread.agentsClosedAt.
  agentsClosedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  // See ThreadHandler.
  handler: Schema.optional(Schema.NullOr(ThreadHandler)),
  // See ThreadAssistantRole.
  assistantRole: Schema.optional(Schema.NullOr(ThreadAssistantRole)),
  // See ThreadStartedBy and the note under it.
  startedBy: Schema.optional(Schema.NullOr(ThreadStartedBy)),
  latestPersonMessageAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  personCalledAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  personCalledByThreadId: Schema.optional(Schema.NullOr(ThreadId)),
  personCallReason: Schema.optional(Schema.NullOr(Schema.String)),
  // See ThreadSource. Absent or null: the chat started in Uno Work.
  source: Schema.optional(Schema.NullOr(ThreadSource)),
  // See ThreadComputerWait.
  computerWait: Schema.optional(Schema.NullOr(ThreadComputerWait)),
  // See ThreadBackgroundWork.
  backgroundWork: Schema.optional(Schema.NullOr(ThreadBackgroundWork)),
  // See ThreadPendingForYou.
  pendingForYou: Schema.optional(Schema.NullOr(ThreadPendingForYou)),
  session: Schema.NullOr(OrchestrationSession),
  latestUserMessageAt: Schema.NullOr(IsoDateTime),
  hasPendingApprovals: Schema.Boolean,
  hasPendingUserInput: Schema.Boolean,
  hasActionableProposedPlan: Schema.Boolean,
});
export type OrchestrationThreadShell = typeof OrchestrationThreadShell.Type;

export const OrchestrationShellSnapshot = Schema.Struct({
  snapshotSequence: NonNegativeInt,
  projects: Schema.Array(OrchestrationProjectShell),
  threads: Schema.Array(OrchestrationThreadShell),
  updatedAt: IsoDateTime,
});
export type OrchestrationShellSnapshot = typeof OrchestrationShellSnapshot.Type;

export const OrchestrationShellStreamEvent = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("project-upserted"),
    sequence: NonNegativeInt,
    project: OrchestrationProjectShell,
  }),
  Schema.Struct({
    kind: Schema.Literal("project-removed"),
    sequence: NonNegativeInt,
    projectId: ProjectId,
  }),
  Schema.Struct({
    kind: Schema.Literal("thread-upserted"),
    sequence: NonNegativeInt,
    thread: OrchestrationThreadShell,
  }),
  Schema.Struct({
    kind: Schema.Literal("thread-removed"),
    sequence: NonNegativeInt,
    threadId: ThreadId,
  }),
]);
export type OrchestrationShellStreamEvent = typeof OrchestrationShellStreamEvent.Type;

/**
 * Ends the replay of a resumed subscription: every change after the client's
 * cursor up to `sequence` has been sent; live events follow. Only sent to a
 * client that asked to resume (`fromSequenceExclusive`), so clients that never
 * resume never see this kind.
 */
export const OrchestrationStreamResumed = Schema.Struct({
  kind: Schema.Literal("resumed"),
  sequence: NonNegativeInt,
});
export type OrchestrationStreamResumed = typeof OrchestrationStreamResumed.Type;

export const OrchestrationShellStreamItem = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("snapshot"),
    snapshot: OrchestrationShellSnapshot,
  }),
  OrchestrationShellStreamEvent,
  OrchestrationStreamResumed,
]);
export type OrchestrationShellStreamItem = typeof OrchestrationShellStreamItem.Type;

/**
 * Resume cursor for shell/thread subscriptions: the last sequence the client
 * applied. The server replays only what changed after it, or falls back to a
 * full snapshot when the gap is unknown or too large. Servers that predate
 * this field ignore it and always send a snapshot.
 */
const SubscriptionResumeCursor = Schema.optional(NonNegativeInt);

export const OrchestrationSubscribeShellInput = Schema.Struct({
  fromSequenceExclusive: SubscriptionResumeCursor,
});
export type OrchestrationSubscribeShellInput = typeof OrchestrationSubscribeShellInput.Type;

export const OrchestrationSubscribeThreadInput = Schema.Struct({
  threadId: ThreadId,
  fromSequenceExclusive: SubscriptionResumeCursor,
});
export type OrchestrationSubscribeThreadInput = typeof OrchestrationSubscribeThreadInput.Type;

export const OrchestrationThreadDetailSnapshot = Schema.Struct({
  snapshotSequence: NonNegativeInt,
  thread: OrchestrationThread,
});
export type OrchestrationThreadDetailSnapshot = typeof OrchestrationThreadDetailSnapshot.Type;

export const ProjectCreateCommand = Schema.Struct({
  type: Schema.Literal("project.create"),
  commandId: CommandId,
  projectId: ProjectId,
  title: TrimmedNonEmptyString,
  workspaceRoot: TrimmedNonEmptyString,
  createWorkspaceRootIfMissing: Schema.optional(Schema.Boolean),
  defaultModelSelection: Schema.optional(Schema.NullOr(ModelSelection)),
  // See OrchestrationProject.computer. Only the daemon may set it (the decider
  // rejects it from anyone else): `computers.openFolder`, the chat import.
  computer: Schema.optional(Schema.NullOr(ProjectComputer)),
  createdAt: IsoDateTime,
});

const ProjectMetaUpdateCommand = Schema.Struct({
  type: Schema.Literal("project.meta.update"),
  commandId: CommandId,
  projectId: ProjectId,
  title: Schema.optional(TrimmedNonEmptyString),
  workspaceRoot: Schema.optional(TrimmedNonEmptyString),
  defaultModelSelection: Schema.optional(Schema.NullOr(ModelSelection)),
  scripts: Schema.optional(Schema.Array(ProjectScript)),
});

const ProjectDeleteCommand = Schema.Struct({
  type: Schema.Literal("project.delete"),
  commandId: CommandId,
  projectId: ProjectId,
  force: Schema.optional(Schema.Boolean),
});

const ThreadCreateCommand = Schema.Struct({
  type: Schema.Literal("thread.create"),
  commandId: CommandId,
  threadId: ThreadId,
  projectId: ProjectId,
  title: TrimmedNonEmptyString,
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_PROVIDER_INTERACTION_MODE)),
  ),
  branch: Schema.NullOr(TrimmedNonEmptyString),
  worktreePath: Schema.NullOr(TrimmedNonEmptyString),
  // Only honored with an `agent` origin whose threadId matches; the decider
  // rejects a mismatch so a client cannot fake agent parentage.
  spawnedByThreadId: Schema.optional(ThreadId),
  // See ThreadSpawnKind. Only with spawnedByThreadId (ignored otherwise).
  spawnKind: Schema.optional(ThreadSpawnKind),
  // See ThreadAssistantRole. Only the daemon itself may set it (the decider
  // rejects it from a person's command): `spawned` needs a manager origin,
  // `chat` needs an assistant / system origin and no other assistant chat.
  assistantRole: Schema.optional(ThreadAssistantRole),
  // See ThreadSource. Only the daemon's import sets it (the decider rejects it
  // from anyone else). With it, `createdAt` is when the chat began on the
  // computer and `updatedAt` follows `source.lastActiveAt`.
  source: Schema.optional(ThreadSource),
  createdAt: IsoDateTime,
});

const ThreadDeleteCommand = Schema.Struct({
  type: Schema.Literal("thread.delete"),
  commandId: CommandId,
  threadId: ThreadId,
});

const ThreadArchiveCommand = Schema.Struct({
  type: Schema.Literal("thread.archive"),
  commandId: CommandId,
  threadId: ThreadId,
});

const ThreadUnarchiveCommand = Schema.Struct({
  type: Schema.Literal("thread.unarchive"),
  commandId: CommandId,
  threadId: ThreadId,
});

const ThreadMetaUpdateCommand = Schema.Struct({
  type: Schema.Literal("thread.meta.update"),
  commandId: CommandId,
  threadId: ThreadId,
  title: Schema.optional(TrimmedNonEmptyString),
  modelSelection: Schema.optional(ModelSelection),
  branch: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  worktreePath: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  // Set to an ISO timestamp to pin, or null to unpin. Omitted leaves the pin
  // state unchanged.
  pinnedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  // Daemon-only (see ThreadCreateCommand.assistantRole): makes a chat THE
  // assistant chat (the assistant-chat migration) or clears the role.
  assistantRole: Schema.optional(Schema.NullOr(ThreadAssistantRole)),
  // "Don't let agents write here": an ISO timestamp closes the chat to every
  // agent, null opens it again. Only the person may change it (an agent or
  // manager origin is rejected). Omitted leaves it unchanged.
  agentsClosedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
});

/**
 * "Turn into project": the chat joins the project of its folder. Nothing moves:
 * the chat keeps working where it was (see upstream `thread.project.adopt-folder`).
 */
const ThreadProjectAdoptCommand = Schema.Struct({
  type: Schema.Literal("thread.project.adopt"),
  commandId: CommandId,
  threadId: ThreadId,
  projectId: ProjectId,
});

// A re-scan found the chat changed on the computer. Daemon-only, like
// ThreadCreateCommand.source. No history here: only what the chat list shows.
const ThreadSourceUpdateCommand = Schema.Struct({
  type: Schema.Literal("thread.source.update"),
  commandId: CommandId,
  threadId: ThreadId,
  source: ThreadSource,
  // Omitted leaves the title alone (the person may have renamed the chat).
  title: Schema.optional(TrimmedNonEmptyString),
});

// Wire-compatible with upstream T3 Code's thread.snooze / thread.unsnooze.
const ThreadSnoozeCommand = Schema.Struct({
  type: Schema.Literal("thread.snooze"),
  commandId: CommandId,
  threadId: ThreadId,
  // The wake time. Must be in the future when the command is decided.
  snoozedUntil: IsoDateTime,
});

const ThreadUnsnoozeCommand = Schema.Struct({
  type: Schema.Literal("thread.unsnooze"),
  commandId: CommandId,
  threadId: ThreadId,
  // Commands only carry "user": activity wakes are decided server-side (the
  // decider emits thread.unsnoozed(reason: "activity") directly) and timer
  // wakes need no event at all.
  reason: Schema.Literal("user"),
});

// Wire-compatible with upstream T3 Code's thread.settle / thread.unsettle.
const ThreadSettleCommand = Schema.Struct({
  type: Schema.Literal("thread.settle"),
  commandId: CommandId,
  threadId: ThreadId,
});

const ThreadUnsettleCommand = Schema.Struct({
  type: Schema.Literal("thread.unsettle"),
  commandId: CommandId,
  threadId: ThreadId,
  // Commands only carry "user": activity un-settles are decided server-side
  // (the decider emits thread.unsettled(reason: "activity") directly).
  reason: Schema.Literal("user"),
});

// Read state, wire-compatible with upstream T3 Code's thread.visit /
// thread.mark-unread. visit moves the watermark forward only (an older
// visitedAt is a no-op); mark-unread clears it.
// Dev mode: "Settle when its PR merges" for this thread.
const ThreadAutoSettleSetCommand = Schema.Struct({
  type: Schema.Literal("thread.auto-settle.set"),
  commandId: CommandId,
  threadId: ThreadId,
  disabled: Schema.Boolean,
});

const ThreadVisitCommand = Schema.Struct({
  type: Schema.Literal("thread.visit"),
  commandId: CommandId,
  threadId: ThreadId,
  visitedAt: IsoDateTime,
});

const ThreadMarkUnreadCommand = Schema.Struct({
  type: Schema.Literal("thread.mark-unread"),
  commandId: CommandId,
  threadId: ThreadId,
});

// Work's manual "Read": clears "Your turn" and moves the visit watermark up to
// readAt, so other clients (the phone) see the chat read too.
const ThreadReadCommand = Schema.Struct({
  type: Schema.Literal("thread.read"),
  commandId: CommandId,
  threadId: ThreadId,
  readAt: IsoDateTime,
});

// "Waiting for you" (T52): the person hid items ("Not needed"), showed them
// again, opened links (normalized hrefs), or read links items in the feed
// (ids; 0.0.204: they leave the list, not to "hidden") — the daemon keeps it.
const ThreadPendingForYouUpdateCommand = Schema.Struct({
  type: Schema.Literal("thread.pending-for-you.update"),
  commandId: CommandId,
  threadId: ThreadId,
  dismiss: Schema.optional(Schema.Array(Schema.String)),
  restore: Schema.optional(Schema.Array(Schema.String)),
  opened: Schema.optional(Schema.Array(Schema.String)),
  seen: Schema.optional(Schema.Array(Schema.String)),
  createdAt: IsoDateTime,
});

// Handoff between the person and an agent (Misha 14.11): who handles the chat.
// The person may set either value on any chat — take over a chat an agent
// runs, or hand one of theirs to its agent (it leaves their sidebar); an
// agent (origin kind "agent") may only release a chat it spawned to "human".
const ThreadControlSetCommand = Schema.Struct({
  type: Schema.Literal("thread.control.set"),
  commandId: CommandId,
  threadId: ThreadId,
  controller: ThreadController,
  createdAt: IsoDateTime,
});

// "Hand to…" (T63): the person hands a chat to another chat or an assistant
// (`handler`), or takes it back (null). The handler itself may only give it
// back (null). Refused: the chat itself, a chat it started, a loop
// (A → B → A, 409 handler_loop) or a chain deeper than
// THREAD_HANDLER_MAX_DEPTH.
const ThreadHandlerSetCommand = Schema.Struct({
  type: Schema.Literal("thread.handler.set"),
  commandId: CommandId,
  threadId: ThreadId,
  handler: Schema.NullOr(
    Schema.Struct({
      threadId: ThreadId,
      kind: ThreadHandlerKind,
      // A chat or an assistant on another computer of the account (T63-C).
      computer: Schema.optional(Schema.NullOr(ThreadHandlerComputer)),
      title: Schema.optional(Schema.NullOr(Schema.String)),
      note: Schema.optional(Schema.NullOr(Schema.String)),
      // Bot 2.0 handler fields (when kind === "bot").
      botId: Schema.optional(TrimmedNonEmptyString),
      mode: Schema.optional(ThreadHandlerBotMode),
      pausedByHuman: Schema.optional(Schema.Boolean),
      pausedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
      attachedTaskId: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
      label: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
  // Why it is cleared: the person took it back (default), the handler is gone,
  // or a Bot 2.0 handler released the chat.
  reason: Schema.optional(Schema.Literals(["taken-back", "handler-gone", "bot-released"])),
  createdAt: IsoDateTime,
});

const ThreadRuntimeModeSetCommand = Schema.Struct({
  type: Schema.Literal("thread.runtime-mode.set"),
  commandId: CommandId,
  threadId: ThreadId,
  runtimeMode: RuntimeMode,
  createdAt: IsoDateTime,
});

const ThreadInteractionModeSetCommand = Schema.Struct({
  type: Schema.Literal("thread.interaction-mode.set"),
  commandId: CommandId,
  threadId: ThreadId,
  interactionMode: ProviderInteractionMode,
  createdAt: IsoDateTime,
});

const ThreadTurnStartBootstrapCreateThread = Schema.Struct({
  projectId: ProjectId,
  title: TrimmedNonEmptyString,
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  branch: Schema.NullOr(TrimmedNonEmptyString),
  worktreePath: Schema.NullOr(TrimmedNonEmptyString),
  createdAt: IsoDateTime,
});

const ThreadTurnStartBootstrapPrepareWorktree = Schema.Struct({
  projectCwd: TrimmedNonEmptyString,
  baseBranch: TrimmedNonEmptyString,
  branch: Schema.optional(TrimmedNonEmptyString),
});

const ThreadTurnStartBootstrap = Schema.Struct({
  createThread: Schema.optional(ThreadTurnStartBootstrapCreateThread),
  prepareWorktree: Schema.optional(ThreadTurnStartBootstrapPrepareWorktree),
  runSetupScript: Schema.optional(Schema.Boolean),
});

export type ThreadTurnStartBootstrap = typeof ThreadTurnStartBootstrap.Type;

export const ThreadTurnStartCommand = Schema.Struct({
  type: Schema.Literal("thread.turn.start"),
  commandId: CommandId,
  threadId: ThreadId,
  message: Schema.Struct({
    messageId: MessageId,
    role: Schema.Literal("user"),
    text: Schema.String,
    attachments: Schema.Array(ChatAttachment),
  }),
  modelSelection: Schema.optional(ModelSelection),
  titleSeed: Schema.optional(TrimmedNonEmptyString),
  runtimeMode: RuntimeMode.pipe(Schema.withDecodingDefault(Effect.succeed(DEFAULT_RUNTIME_MODE))),
  interactionMode: ProviderInteractionMode.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_PROVIDER_INTERACTION_MODE)),
  ),
  bootstrap: Schema.optional(ThreadTurnStartBootstrap),
  sourceProposedPlan: Schema.optional(SourceProposedPlanReference),
  /** The message is in the chat already and the agent didn't get it: only its turn is asked for. */
  resend: Schema.optional(Schema.Boolean),
  createdAt: IsoDateTime,
});

const ClientThreadTurnStartCommand = Schema.Struct({
  type: Schema.Literal("thread.turn.start"),
  commandId: CommandId,
  threadId: ThreadId,
  message: Schema.Struct({
    messageId: MessageId,
    role: Schema.Literal("user"),
    text: Schema.String,
    attachments: Schema.Array(UploadChatAttachment),
  }),
  modelSelection: Schema.optional(ModelSelection),
  titleSeed: Schema.optional(TrimmedNonEmptyString),
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  bootstrap: Schema.optional(ThreadTurnStartBootstrap),
  sourceProposedPlan: Schema.optional(SourceProposedPlanReference),
  /** The message is in the chat already and the agent didn't get it: only its turn is asked for. */
  resend: Schema.optional(Schema.Boolean),
  createdAt: IsoDateTime,
});

const ThreadTurnInterruptCommand = Schema.Struct({
  type: Schema.Literal("thread.turn.interrupt"),
  commandId: CommandId,
  threadId: ThreadId,
  turnId: Schema.optional(TurnId),
  createdAt: IsoDateTime,
});

const ThreadApprovalRespondCommand = Schema.Struct({
  type: Schema.Literal("thread.approval.respond"),
  commandId: CommandId,
  threadId: ThreadId,
  requestId: ApprovalRequestId,
  decision: ProviderApprovalDecision,
  createdAt: IsoDateTime,
});

const ThreadUserInputRespondCommand = Schema.Struct({
  type: Schema.Literal("thread.user-input.respond"),
  commandId: CommandId,
  threadId: ThreadId,
  requestId: ApprovalRequestId,
  answers: ProviderUserInputAnswers,
  createdAt: IsoDateTime,
});

const ThreadCheckpointRevertCommand = Schema.Struct({
  type: Schema.Literal("thread.checkpoint.revert"),
  commandId: CommandId,
  threadId: ThreadId,
  turnCount: NonNegativeInt,
  createdAt: IsoDateTime,
});

const ThreadSessionStopCommand = Schema.Struct({
  type: Schema.Literal("thread.session.stop"),
  commandId: CommandId,
  threadId: ThreadId,
  createdAt: IsoDateTime,
});

const DispatchableClientOrchestrationCommand = Schema.Union([
  ProjectCreateCommand,
  ProjectMetaUpdateCommand,
  ProjectDeleteCommand,
  ThreadCreateCommand,
  ThreadDeleteCommand,
  ThreadArchiveCommand,
  ThreadUnarchiveCommand,
  ThreadMetaUpdateCommand,
  ThreadProjectAdoptCommand,
  ThreadSourceUpdateCommand,
  ThreadSnoozeCommand,
  ThreadUnsnoozeCommand,
  ThreadSettleCommand,
  ThreadUnsettleCommand,
  ThreadAutoSettleSetCommand,
  ThreadVisitCommand,
  ThreadMarkUnreadCommand,
  ThreadReadCommand,
  ThreadPendingForYouUpdateCommand,
  ThreadControlSetCommand,
  ThreadHandlerSetCommand,
  ThreadRuntimeModeSetCommand,
  ThreadInteractionModeSetCommand,
  ThreadTurnStartCommand,
  ThreadTurnInterruptCommand,
  ThreadApprovalRespondCommand,
  ThreadUserInputRespondCommand,
  ThreadCheckpointRevertCommand,
  ThreadSessionStopCommand,
]);
export type DispatchableClientOrchestrationCommand =
  typeof DispatchableClientOrchestrationCommand.Type;

export const ClientOrchestrationCommand = Schema.Union([
  ProjectCreateCommand,
  ProjectMetaUpdateCommand,
  ProjectDeleteCommand,
  ThreadCreateCommand,
  ThreadDeleteCommand,
  ThreadArchiveCommand,
  ThreadUnarchiveCommand,
  ThreadMetaUpdateCommand,
  ThreadProjectAdoptCommand,
  ThreadSourceUpdateCommand,
  ThreadSnoozeCommand,
  ThreadUnsnoozeCommand,
  ThreadSettleCommand,
  ThreadUnsettleCommand,
  ThreadAutoSettleSetCommand,
  ThreadVisitCommand,
  ThreadMarkUnreadCommand,
  ThreadReadCommand,
  ThreadPendingForYouUpdateCommand,
  ThreadControlSetCommand,
  ThreadHandlerSetCommand,
  ThreadRuntimeModeSetCommand,
  ThreadInteractionModeSetCommand,
  ClientThreadTurnStartCommand,
  ThreadTurnInterruptCommand,
  ThreadApprovalRespondCommand,
  ThreadUserInputRespondCommand,
  ThreadCheckpointRevertCommand,
  ThreadSessionStopCommand,
]);
export type ClientOrchestrationCommand = typeof ClientOrchestrationCommand.Type;

const ThreadSessionSetCommand = Schema.Struct({
  type: Schema.Literal("thread.session.set"),
  commandId: CommandId,
  threadId: ThreadId,
  session: OrchestrationSession,
  createdAt: IsoDateTime,
});

const ThreadMessageAssistantDeltaCommand = Schema.Struct({
  type: Schema.Literal("thread.message.assistant.delta"),
  commandId: CommandId,
  threadId: ThreadId,
  messageId: MessageId,
  delta: Schema.String,
  turnId: Schema.optional(TurnId),
  createdAt: IsoDateTime,
});

const ThreadMessageAssistantCompleteCommand = Schema.Struct({
  type: Schema.Literal("thread.message.assistant.complete"),
  commandId: CommandId,
  threadId: ThreadId,
  messageId: MessageId,
  turnId: Schema.optional(TurnId),
  createdAt: IsoDateTime,
});

const ThreadProposedPlanUpsertCommand = Schema.Struct({
  type: Schema.Literal("thread.proposed-plan.upsert"),
  commandId: CommandId,
  threadId: ThreadId,
  proposedPlan: OrchestrationProposedPlan,
  createdAt: IsoDateTime,
});

const ThreadTurnDiffCompleteCommand = Schema.Struct({
  type: Schema.Literal("thread.turn.diff.complete"),
  commandId: CommandId,
  threadId: ThreadId,
  turnId: TurnId,
  completedAt: IsoDateTime,
  checkpointRef: CheckpointRef,
  status: OrchestrationCheckpointStatus,
  files: Schema.Array(OrchestrationCheckpointFile),
  assistantMessageId: Schema.optional(MessageId),
  checkpointTurnCount: NonNegativeInt,
  createdAt: IsoDateTime,
});

const ThreadActivityAppendCommand = Schema.Struct({
  type: Schema.Literal("thread.activity.append"),
  commandId: CommandId,
  threadId: ThreadId,
  activity: OrchestrationThreadActivity,
  createdAt: IsoDateTime,
});

/**
 * Append a user message to a thread WITHOUT starting a turn. Used by
 * "Continue on <machine>" to seed the new thread with the carried-over
 * history: the seed is folded into the prompt of the first real turn
 * (see `resolvePendingHandoffSeed`), so the harness sees it, but nothing
 * runs until the person types the next message.
 */
const ThreadMessageUserAppendCommand = Schema.Struct({
  type: Schema.Literal("thread.message.user.append"),
  commandId: CommandId,
  threadId: ThreadId,
  messageId: MessageId,
  text: TrimmedNonEmptyString,
  createdAt: IsoDateTime,
});

const ThreadRevertCompleteCommand = Schema.Struct({
  type: Schema.Literal("thread.revert.complete"),
  commandId: CommandId,
  threadId: ThreadId,
  turnCount: NonNegativeInt,
  createdAt: IsoDateTime,
});

/** Longest reason an agent may give when it calls the person into a chat. */
export const PERSON_CALL_REASON_MAX_CHARS = 200;

// An agent asks the person to look at a chat (`thread.person.call`) or says
// they are no longer needed there (`thread.person.release`). Server-only:
// the bridge (`/api/threads/:id/call-person`, `/person-not-needed`) and Uno
// dispatch them; the person answers with a message, Read or Done.
const ThreadPersonCallCommand = Schema.Struct({
  type: Schema.Literal("thread.person.call"),
  commandId: CommandId,
  threadId: ThreadId,
  reason: Schema.NullOr(TrimmedNonEmptyString),
  createdAt: IsoDateTime,
});

const ThreadPersonReleaseCommand = Schema.Struct({
  type: Schema.Literal("thread.person.release"),
  commandId: CommandId,
  threadId: ThreadId,
  createdAt: IsoDateTime,
});

const ThreadPullRequestsSyncCommand = Schema.Struct({
  type: Schema.Literal("thread.pull-requests.sync"),
  commandId: CommandId,
  threadId: ThreadId,
  pullRequests: Schema.Array(ThreadPullRequest),
  createdAt: IsoDateTime,
});

// See OrchestrationProject.computer. Daemon-only (system origin).
const ProjectComputerSetCommand = Schema.Struct({
  type: Schema.Literal("project.computer.set"),
  commandId: CommandId,
  projectId: ProjectId,
  computer: Schema.NullOr(ProjectComputer),
  createdAt: IsoDateTime,
});

// See OrchestrationThread.computerWait. Daemon-only (system origin); it does
// not move the chat's updatedAt (no reordering in the sidebar).
const ThreadComputerWaitSetCommand = Schema.Struct({
  type: Schema.Literal("thread.computer-wait.set"),
  commandId: CommandId,
  threadId: ThreadId,
  computerWait: Schema.NullOr(ThreadComputerWait),
  createdAt: IsoDateTime,
});

// See OrchestrationThread.backgroundWork. Daemon-only (system origin), like
// the computer wait: it does not move the chat's updatedAt.
const ThreadBackgroundWorkSetCommand = Schema.Struct({
  type: Schema.Literal("thread.background-work.set"),
  commandId: CommandId,
  threadId: ThreadId,
  backgroundWork: Schema.NullOr(ThreadBackgroundWork),
  createdAt: IsoDateTime,
});

const InternalOrchestrationCommand = Schema.Union([
  ProjectComputerSetCommand,
  ThreadComputerWaitSetCommand,
  ThreadBackgroundWorkSetCommand,
  ThreadPersonCallCommand,
  ThreadPullRequestsSyncCommand,
  ThreadPersonReleaseCommand,
  ThreadSessionSetCommand,
  ThreadMessageAssistantDeltaCommand,
  ThreadMessageAssistantCompleteCommand,
  ThreadProposedPlanUpsertCommand,
  ThreadTurnDiffCompleteCommand,
  ThreadActivityAppendCommand,
  ThreadMessageUserAppendCommand,
  ThreadRevertCompleteCommand,
]);
export type InternalOrchestrationCommand = typeof InternalOrchestrationCommand.Type;

export const OrchestrationCommand = Schema.Union([
  DispatchableClientOrchestrationCommand,
  InternalOrchestrationCommand,
]);
export type OrchestrationCommand = typeof OrchestrationCommand.Type;

export const OrchestrationEventType = Schema.Literals([
  "project.created",
  "project.meta-updated",
  "project.deleted",
  "project.computer-set",
  "thread.created",
  "thread.deleted",
  "thread.archived",
  "thread.unarchived",
  "thread.meta-updated",
  "thread.source-updated",
  "thread.computer-wait-set",
  "thread.background-work-set",
  "thread.snoozed",
  "thread.unsnoozed",
  "thread.settled",
  "thread.unsettled",
  "thread.pull-requests-updated",
  "thread.auto-settle-updated",
  "thread.visited",
  "thread.marked-unread",
  "thread.read",
  "thread.pending-for-you-updated",
  "thread.control-changed",
  "thread.handler-changed",
  "thread.person-called",
  "thread.person-released",
  "thread.runtime-mode-set",
  "thread.interaction-mode-set",
  "thread.message-sent",
  "thread.turn-start-requested",
  "thread.turn-interrupt-requested",
  "thread.approval-response-requested",
  "thread.user-input-response-requested",
  "thread.checkpoint-revert-requested",
  "thread.reverted",
  "thread.session-stop-requested",
  "thread.session-set",
  "thread.proposed-plan-upserted",
  "thread.turn-diff-completed",
  "thread.activity-appended",
]);
export type OrchestrationEventType = typeof OrchestrationEventType.Type;

export const OrchestrationAggregateKind = Schema.Literals(["project", "thread"]);
export type OrchestrationAggregateKind = typeof OrchestrationAggregateKind.Type;
export const OrchestrationActorKind = Schema.Literals(["client", "server", "provider"]);

export const ProjectCreatedPayload = Schema.Struct({
  projectId: ProjectId,
  title: TrimmedNonEmptyString,
  workspaceRoot: TrimmedNonEmptyString,
  repositoryIdentity: Schema.optional(Schema.NullOr(RepositoryIdentity)),
  defaultModelSelection: Schema.NullOr(ModelSelection),
  scripts: Schema.Array(ProjectScript),
  // See OrchestrationProject.computer; absent for a project of this computer.
  computer: Schema.optional(Schema.NullOr(ProjectComputer)),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});

export const ProjectMetaUpdatedPayload = Schema.Struct({
  projectId: ProjectId,
  title: Schema.optional(TrimmedNonEmptyString),
  workspaceRoot: Schema.optional(TrimmedNonEmptyString),
  repositoryIdentity: Schema.optional(Schema.NullOr(RepositoryIdentity)),
  defaultModelSelection: Schema.optional(Schema.NullOr(ModelSelection)),
  scripts: Schema.optional(Schema.Array(ProjectScript)),
  updatedAt: IsoDateTime,
});

export const ProjectDeletedPayload = Schema.Struct({
  projectId: ProjectId,
  deletedAt: IsoDateTime,
});

export const ProjectComputerSetPayload = Schema.Struct({
  projectId: ProjectId,
  computer: Schema.NullOr(ProjectComputer),
  updatedAt: IsoDateTime,
});

export const ThreadCreatedPayload = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  title: TrimmedNonEmptyString,
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode.pipe(Schema.withDecodingDefault(Effect.succeed(DEFAULT_RUNTIME_MODE))),
  interactionMode: ProviderInteractionMode.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_PROVIDER_INTERACTION_MODE)),
  ),
  branch: Schema.NullOr(TrimmedNonEmptyString),
  worktreePath: Schema.NullOr(TrimmedNonEmptyString),
  // Present only for agent-spawned threads; such threads start with
  // controller "agent".
  spawnedByThreadId: Schema.optional(ThreadId),
  // See ThreadSpawnKind; absent: a thread.
  spawnKind: Schema.optional(ThreadSpawnKind),
  // See ThreadAssistantRole; absent for regular chats.
  assistantRole: Schema.optional(ThreadAssistantRole),
  // See ThreadSource; absent for chats that started in Uno Work.
  source: Schema.optional(ThreadSource),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});

export const ThreadDeletedPayload = Schema.Struct({
  threadId: ThreadId,
  deletedAt: IsoDateTime,
});

export const ThreadArchivedPayload = Schema.Struct({
  threadId: ThreadId,
  archivedAt: IsoDateTime,
  updatedAt: IsoDateTime,
});

export const ThreadUnarchivedPayload = Schema.Struct({
  threadId: ThreadId,
  updatedAt: IsoDateTime,
});

export const ThreadMetaUpdatedPayload = Schema.Struct({
  threadId: ThreadId,
  /** Only "Turn into project" changes it. */
  projectId: Schema.optional(ProjectId),
  title: Schema.optional(TrimmedNonEmptyString),
  modelSelection: Schema.optional(ModelSelection),
  branch: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  worktreePath: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  pinnedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  assistantRole: Schema.optional(Schema.NullOr(ThreadAssistantRole)),
  // See ThreadMetaUpdateCommand.agentsClosedAt.
  agentsClosedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  updatedAt: IsoDateTime,
});

export const ThreadSourceUpdatedPayload = Schema.Struct({
  threadId: ThreadId,
  source: ThreadSource,
  title: Schema.optional(TrimmedNonEmptyString),
  updatedAt: IsoDateTime,
});

// `updatedAt` is when the wait changed; the chat's own updatedAt stays put.
export const ThreadComputerWaitSetPayload = Schema.Struct({
  threadId: ThreadId,
  computerWait: Schema.NullOr(ThreadComputerWait),
  updatedAt: IsoDateTime,
});

// `updatedAt` is when it changed; the chat's own updatedAt stays put.
export const ThreadBackgroundWorkSetPayload = Schema.Struct({
  threadId: ThreadId,
  backgroundWork: Schema.NullOr(ThreadBackgroundWork),
  updatedAt: IsoDateTime,
});

export const ThreadSnoozedPayload = Schema.Struct({
  threadId: ThreadId,
  snoozedUntil: IsoDateTime,
  snoozedAt: IsoDateTime,
  updatedAt: IsoDateTime,
});

export const ThreadUnsnoozedPayload = Schema.Struct({
  threadId: ThreadId,
  // "user": the Unsnooze action. "activity": the thread raised its hand (a
  // new turn was requested, or the agent asked for approval / input) and the
  // decider cleared the snooze.
  reason: Schema.Literals(["user", "activity"]),
  updatedAt: IsoDateTime,
});

export const ThreadSettledPayload = Schema.Struct({
  threadId: ThreadId,
  settledAt: IsoDateTime,
  updatedAt: IsoDateTime,
});

export const ThreadUnsettledPayload = Schema.Struct({
  threadId: ThreadId,
  // "user": the Un-settle action (override becomes "active"). "activity":
  // real work arrived (new turn, session coming alive, approval / input
  // request) and the decider reset the override to neutral.
  reason: Schema.Literals(["user", "activity"]),
  updatedAt: IsoDateTime,
});

// Neither touches updatedAt: a PR moving along doesn't reorder the sidebar.
export const ThreadPullRequestsUpdatedPayload = Schema.Struct({
  threadId: ThreadId,
  pullRequests: Schema.Array(ThreadPullRequest),
});

export const ThreadAutoSettleUpdatedPayload = Schema.Struct({
  threadId: ThreadId,
  autoSettleDisabledAt: Schema.NullOr(IsoDateTime),
});

export const ThreadVisitedPayload = Schema.Struct({
  threadId: ThreadId,
  // Never moves backwards: the decider drops a visit older than the stored one.
  // Does not touch updatedAt, so reading a chat never reorders the sidebar.
  lastVisitedAt: IsoDateTime,
});

// Clears both the visit watermark and the manual Read.
export const ThreadMarkedUnreadPayload = Schema.Struct({
  threadId: ThreadId,
});

export const ThreadReadPayload = Schema.Struct({
  threadId: ThreadId,
  readAt: IsoDateTime,
});

export const ThreadPendingForYouUpdatedPayload = Schema.Struct({
  threadId: ThreadId,
  dismiss: Schema.Array(Schema.String),
  restore: Schema.Array(Schema.String),
  opened: Schema.Array(Schema.String),
  // Absent in events from before 0.0.204.
  seen: Schema.optional(Schema.Array(Schema.String)),
  updatedAt: IsoDateTime,
});

export const ThreadControlChangedPayload = Schema.Struct({
  threadId: ThreadId,
  controller: ThreadController,
  // "handoff": an explicit thread.control.set. "human-message": a human wrote
  // into an agent-driven thread and the decider took control for them.
  reason: Schema.Literals(["handoff", "human-message"]),
  changedAt: IsoDateTime,
  updatedAt: IsoDateTime,
});

export const ThreadHandlerChangedPayload = Schema.Struct({
  threadId: ThreadId,
  handler: Schema.NullOr(ThreadHandler),
  previousHandler: Schema.NullOr(ThreadHandler),
  // "handed": Hand to… "taken-back": the person (or the handler) gave it
  // back. "handler-gone": the handler was deleted or archived.
  // "human-paused" / "bot-resumed" / "bot-released": Bot 2.0 lifecycle.
  reason: Schema.Literals([
    "handed",
    "taken-back",
    "handler-gone",
    "human-paused",
    "bot-resumed",
    "bot-released",
  ]),
  updatedAt: IsoDateTime,
});

export const ThreadPersonCalledPayload = Schema.Struct({
  threadId: ThreadId,
  calledAt: IsoDateTime,
  // The chat whose agent called; null for Uno or the daemon.
  calledByThreadId: Schema.NullOr(ThreadId),
  reason: Schema.NullOr(Schema.String),
  updatedAt: IsoDateTime,
});

export const ThreadPersonReleasedPayload = Schema.Struct({
  threadId: ThreadId,
  updatedAt: IsoDateTime,
});

export const ThreadRuntimeModeSetPayload = Schema.Struct({
  threadId: ThreadId,
  runtimeMode: RuntimeMode,
  updatedAt: IsoDateTime,
});

export const ThreadInteractionModeSetPayload = Schema.Struct({
  threadId: ThreadId,
  interactionMode: ProviderInteractionMode.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_PROVIDER_INTERACTION_MODE)),
  ),
  updatedAt: IsoDateTime,
});

export const ThreadMessageSentPayload = Schema.Struct({
  threadId: ThreadId,
  messageId: MessageId,
  role: OrchestrationMessageRole,
  text: Schema.String,
  attachments: Schema.optional(Schema.Array(ChatAttachment)),
  // See OrchestrationMessage.sentByThreadId.
  sentByThreadId: Schema.optional(ThreadId),
  turnId: Schema.NullOr(TurnId),
  streaming: Schema.Boolean,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});

export const ThreadTurnStartRequestedPayload = Schema.Struct({
  threadId: ThreadId,
  messageId: MessageId,
  modelSelection: Schema.optional(ModelSelection),
  titleSeed: Schema.optional(TrimmedNonEmptyString),
  runtimeMode: RuntimeMode.pipe(Schema.withDecodingDefault(Effect.succeed(DEFAULT_RUNTIME_MODE))),
  interactionMode: ProviderInteractionMode.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_PROVIDER_INTERACTION_MODE)),
  ),
  sourceProposedPlan: Schema.optional(SourceProposedPlanReference),
  createdAt: IsoDateTime,
});

export const ThreadTurnInterruptRequestedPayload = Schema.Struct({
  threadId: ThreadId,
  turnId: Schema.optional(TurnId),
  createdAt: IsoDateTime,
});

export const ThreadApprovalResponseRequestedPayload = Schema.Struct({
  threadId: ThreadId,
  requestId: ApprovalRequestId,
  decision: ProviderApprovalDecision,
  createdAt: IsoDateTime,
});

const ThreadUserInputResponseRequestedPayload = Schema.Struct({
  threadId: ThreadId,
  requestId: ApprovalRequestId,
  answers: ProviderUserInputAnswers,
  createdAt: IsoDateTime,
});

export const ThreadCheckpointRevertRequestedPayload = Schema.Struct({
  threadId: ThreadId,
  turnCount: NonNegativeInt,
  createdAt: IsoDateTime,
});

export const ThreadRevertedPayload = Schema.Struct({
  threadId: ThreadId,
  turnCount: NonNegativeInt,
});

export const ThreadSessionStopRequestedPayload = Schema.Struct({
  threadId: ThreadId,
  createdAt: IsoDateTime,
});

export const ThreadSessionSetPayload = Schema.Struct({
  threadId: ThreadId,
  session: OrchestrationSession,
});

export const ThreadProposedPlanUpsertedPayload = Schema.Struct({
  threadId: ThreadId,
  proposedPlan: OrchestrationProposedPlan,
});

export const ThreadTurnDiffCompletedPayload = Schema.Struct({
  threadId: ThreadId,
  turnId: TurnId,
  checkpointTurnCount: NonNegativeInt,
  checkpointRef: CheckpointRef,
  status: OrchestrationCheckpointStatus,
  files: Schema.Array(OrchestrationCheckpointFile),
  assistantMessageId: Schema.NullOr(MessageId),
  completedAt: IsoDateTime,
});

export const ThreadActivityAppendedPayload = Schema.Struct({
  threadId: ThreadId,
  activity: OrchestrationThreadActivity,
});

/**
 * `OrchestrationCommandOrigin` — provenance marker for commands dispatched by
 * a non-user actor: the manager agent's tool layer, a chat connector, the
 * assistant bootstrapper, a workspace peer, a plugin panel acting through the
 * panel bridge (`plugins.sendToThread`), or the server itself.
 *
 * Stamped into `OrchestrationEventMetadata.origin` for every event produced by
 * such a command, so the event store doubles as the non-user audit trail.
 * Absent for ordinary user/client commands — an absent origin means "a human
 * did this here", which is only true because every non-user dispatch site
 * stamps one.
 */
export const OrchestrationManagerCommandOrigin = Schema.Struct({
  kind: Schema.Literal("manager"),
  tokenId: TrimmedNonEmptyString,
  proposalId: Schema.optional(TrimmedNonEmptyString),
});
export type OrchestrationManagerCommandOrigin = typeof OrchestrationManagerCommandOrigin.Type;

/** A command dispatched by a plugin panel through the panel bridge. */
export const OrchestrationPluginCommandOrigin = Schema.Struct({
  kind: Schema.Literal("plugin"),
  pluginId: TrimmedNonEmptyString,
});
export type OrchestrationPluginCommandOrigin = typeof OrchestrationPluginCommandOrigin.Type;

/**
 * A command that arrived from another workspace member. `memberId` is the
 * manifest identity the target authenticated, not a transport identity —
 * `environmentId` is deliberately absent because it is reassignable.
 */
export const OrchestrationPeerCommandOrigin = Schema.Struct({
  kind: Schema.Literal("peer"),
  workspaceId: TrimmedNonEmptyString,
  memberId: TrimmedNonEmptyString,
  claimId: Schema.optional(TrimmedNonEmptyString),
  proposalId: Schema.optional(TrimmedNonEmptyString),
  rootCauseId: Schema.optional(TrimmedNonEmptyString),
  hopCount: Schema.optional(NonNegativeInt),
});
export type OrchestrationPeerCommandOrigin = typeof OrchestrationPeerCommandOrigin.Type;

export const OrchestrationCommandOriginConnectorKind = Schema.Literals(["telegram", "slack"]);
export type OrchestrationCommandOriginConnectorKind =
  typeof OrchestrationCommandOriginConnectorKind.Type;

/** A command dispatched on behalf of an external chat surface. */
export const OrchestrationConnectorCommandOrigin = Schema.Struct({
  kind: Schema.Literal("connector"),
  connector: OrchestrationCommandOriginConnectorKind,
  tokenId: Schema.optional(TrimmedNonEmptyString),
  externalActorId: Schema.optional(TrimmedNonEmptyString),
});
export type OrchestrationConnectorCommandOrigin = typeof OrchestrationConnectorCommandOrigin.Type;

/**
 * A command one thread's agent dispatched through the bridge
 * (`/api/threads*`): spawning a thread, sending into it, releasing control.
 * `threadId` is the calling (parent) thread, resolved from its scoped bridge
 * token — never taken from the request body.
 */
export const OrchestrationAgentCommandOrigin = Schema.Struct({
  kind: Schema.Literal("agent"),
  threadId: ThreadId,
});
export type OrchestrationAgentCommandOrigin = typeof OrchestrationAgentCommandOrigin.Type;

/**
 * A command an app on this machine dispatched through the App SDK
 * (`POST /v1/tasks`, docs/app-sdk.md). `appId` is the manifest id resolved
 * from the app's token — never taken from the request body.
 */
export const OrchestrationAppCommandOrigin = Schema.Struct({
  kind: Schema.Literal("app"),
  appId: TrimmedNonEmptyString,
  taskId: Schema.optional(TrimmedNonEmptyString),
});
export type OrchestrationAppCommandOrigin = typeof OrchestrationAppCommandOrigin.Type;

/** A command dispatched by the assistant bootstrapper on the daemon's behalf. */
export const OrchestrationAssistantCommandOrigin = Schema.Struct({
  kind: Schema.Literal("assistant"),
  assistantKey: TrimmedNonEmptyString,
  tokenId: Schema.optional(TrimmedNonEmptyString),
});
export type OrchestrationAssistantCommandOrigin = typeof OrchestrationAssistantCommandOrigin.Type;

/** A command the daemon issued for itself (schedulers, reconciliation, sweeps). */
export const OrchestrationSystemCommandOrigin = Schema.Struct({
  kind: Schema.Literal("system"),
  component: TrimmedNonEmptyString,
  reason: Schema.optional(TrimmedNonEmptyString),
});
export type OrchestrationSystemCommandOrigin = typeof OrchestrationSystemCommandOrigin.Type;

export const OrchestrationCommandOrigin = Schema.Union([
  OrchestrationManagerCommandOrigin,
  OrchestrationPluginCommandOrigin,
  OrchestrationPeerCommandOrigin,
  OrchestrationConnectorCommandOrigin,
  OrchestrationAssistantCommandOrigin,
  OrchestrationAgentCommandOrigin,
  OrchestrationAppCommandOrigin,
  OrchestrationSystemCommandOrigin,
]);
export type OrchestrationCommandOrigin = typeof OrchestrationCommandOrigin.Type;

export const OrchestrationEventMetadata = Schema.Struct({
  providerTurnId: Schema.optional(TrimmedNonEmptyString),
  providerItemId: Schema.optional(ProviderItemId),
  adapterKey: Schema.optional(TrimmedNonEmptyString),
  requestId: Schema.optional(ApprovalRequestId),
  ingestedAt: Schema.optional(IsoDateTime),
  origin: Schema.optional(OrchestrationCommandOrigin),
});
export type OrchestrationEventMetadata = typeof OrchestrationEventMetadata.Type;

const EventBaseFields = {
  sequence: NonNegativeInt,
  eventId: EventId,
  aggregateKind: OrchestrationAggregateKind,
  aggregateId: Schema.Union([ProjectId, ThreadId]),
  occurredAt: IsoDateTime,
  commandId: Schema.NullOr(CommandId),
  causationEventId: Schema.NullOr(EventId),
  correlationId: Schema.NullOr(CommandId),
  metadata: OrchestrationEventMetadata,
} as const;

export const OrchestrationEvent = Schema.Union([
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("project.created"),
    payload: ProjectCreatedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("project.meta-updated"),
    payload: ProjectMetaUpdatedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("project.deleted"),
    payload: ProjectDeletedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("project.computer-set"),
    payload: ProjectComputerSetPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.created"),
    payload: ThreadCreatedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.deleted"),
    payload: ThreadDeletedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.archived"),
    payload: ThreadArchivedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.unarchived"),
    payload: ThreadUnarchivedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.meta-updated"),
    payload: ThreadMetaUpdatedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.source-updated"),
    payload: ThreadSourceUpdatedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.computer-wait-set"),
    payload: ThreadComputerWaitSetPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.background-work-set"),
    payload: ThreadBackgroundWorkSetPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.snoozed"),
    payload: ThreadSnoozedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.unsnoozed"),
    payload: ThreadUnsnoozedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.settled"),
    payload: ThreadSettledPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.unsettled"),
    payload: ThreadUnsettledPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.pull-requests-updated"),
    payload: ThreadPullRequestsUpdatedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.auto-settle-updated"),
    payload: ThreadAutoSettleUpdatedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.visited"),
    payload: ThreadVisitedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.marked-unread"),
    payload: ThreadMarkedUnreadPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.read"),
    payload: ThreadReadPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.pending-for-you-updated"),
    payload: ThreadPendingForYouUpdatedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.control-changed"),
    payload: ThreadControlChangedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.handler-changed"),
    payload: ThreadHandlerChangedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.person-called"),
    payload: ThreadPersonCalledPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.person-released"),
    payload: ThreadPersonReleasedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.runtime-mode-set"),
    payload: ThreadRuntimeModeSetPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.interaction-mode-set"),
    payload: ThreadInteractionModeSetPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.message-sent"),
    payload: ThreadMessageSentPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.turn-start-requested"),
    payload: ThreadTurnStartRequestedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.turn-interrupt-requested"),
    payload: ThreadTurnInterruptRequestedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.approval-response-requested"),
    payload: ThreadApprovalResponseRequestedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.user-input-response-requested"),
    payload: ThreadUserInputResponseRequestedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.checkpoint-revert-requested"),
    payload: ThreadCheckpointRevertRequestedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.reverted"),
    payload: ThreadRevertedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.session-stop-requested"),
    payload: ThreadSessionStopRequestedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.session-set"),
    payload: ThreadSessionSetPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.proposed-plan-upserted"),
    payload: ThreadProposedPlanUpsertedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.turn-diff-completed"),
    payload: ThreadTurnDiffCompletedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.activity-appended"),
    payload: ThreadActivityAppendedPayload,
  }),
]);
export type OrchestrationEvent = typeof OrchestrationEvent.Type;

export const OrchestrationThreadStreamItem = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("snapshot"),
    snapshot: OrchestrationThreadDetailSnapshot,
  }),
  Schema.Struct({
    kind: Schema.Literal("event"),
    event: OrchestrationEvent,
  }),
  OrchestrationStreamResumed,
]);
export type OrchestrationThreadStreamItem = typeof OrchestrationThreadStreamItem.Type;

export const OrchestrationCommandReceiptStatus = Schema.Literals(["accepted", "rejected"]);
export type OrchestrationCommandReceiptStatus = typeof OrchestrationCommandReceiptStatus.Type;

export const TurnCountRange = Schema.Struct({
  fromTurnCount: NonNegativeInt,
  toTurnCount: NonNegativeInt,
}).check(
  Schema.makeFilter(
    (input) =>
      input.fromTurnCount <= input.toTurnCount ||
      new SchemaIssue.InvalidValue(Option.some(input.fromTurnCount), {
        message: "fromTurnCount must be less than or equal to toTurnCount",
      }),
    { identifier: "OrchestrationTurnDiffRange" },
  ),
);

export const ThreadTurnDiff = TurnCountRange.mapFields(
  Struct.assign({
    threadId: ThreadId,
    diff: Schema.String,
  }),
  { unsafePreserveChecks: true },
);

export const ProviderSessionRuntimeStatus = Schema.Literals([
  "starting",
  "running",
  "stopped",
  "error",
]);
export type ProviderSessionRuntimeStatus = typeof ProviderSessionRuntimeStatus.Type;

const ProjectionThreadTurnStatus = Schema.Literals([
  "running",
  "completed",
  "interrupted",
  "error",
]);
export type ProjectionThreadTurnStatus = typeof ProjectionThreadTurnStatus.Type;

const ProjectionCheckpointRow = Schema.Struct({
  threadId: ThreadId,
  turnId: TurnId,
  checkpointTurnCount: NonNegativeInt,
  checkpointRef: CheckpointRef,
  status: OrchestrationCheckpointStatus,
  files: Schema.Array(OrchestrationCheckpointFile),
  assistantMessageId: Schema.NullOr(MessageId),
  completedAt: IsoDateTime,
});
export type ProjectionCheckpointRow = typeof ProjectionCheckpointRow.Type;

export const ProjectionPendingApprovalStatus = Schema.Literals(["pending", "resolved"]);
export type ProjectionPendingApprovalStatus = typeof ProjectionPendingApprovalStatus.Type;

export const ProjectionPendingApprovalDecision = Schema.NullOr(ProviderApprovalDecision);
export type ProjectionPendingApprovalDecision = typeof ProjectionPendingApprovalDecision.Type;

export const DispatchResult = Schema.Struct({
  sequence: NonNegativeInt,
});
export type DispatchResult = typeof DispatchResult.Type;

export const OrchestrationGetTurnDiffInput = TurnCountRange.mapFields(
  Struct.assign({
    threadId: ThreadId,
    ignoreWhitespace: Schema.optionalKey(Schema.Boolean),
  }),
  { unsafePreserveChecks: true },
);
export type OrchestrationGetTurnDiffInput = typeof OrchestrationGetTurnDiffInput.Type;

export const OrchestrationGetTurnDiffResult = ThreadTurnDiff;
export type OrchestrationGetTurnDiffResult = typeof OrchestrationGetTurnDiffResult.Type;

export const OrchestrationGetFullThreadDiffInput = Schema.Struct({
  threadId: ThreadId,
  toTurnCount: NonNegativeInt,
  ignoreWhitespace: Schema.optionalKey(Schema.Boolean),
});
export type OrchestrationGetFullThreadDiffInput = typeof OrchestrationGetFullThreadDiffInput.Type;

export const OrchestrationGetFullThreadDiffResult = ThreadTurnDiff;
export type OrchestrationGetFullThreadDiffResult = typeof OrchestrationGetFullThreadDiffResult.Type;

export const OrchestrationReplayEventsInput = Schema.Struct({
  fromSequenceExclusive: NonNegativeInt,
});
export type OrchestrationReplayEventsInput = typeof OrchestrationReplayEventsInput.Type;

const OrchestrationReplayEventsResult = Schema.Array(OrchestrationEvent);
export type OrchestrationReplayEventsResult = typeof OrchestrationReplayEventsResult.Type;

export const OrchestrationRegenerateThreadTitleInput = Schema.Struct({ threadId: ThreadId });
export type OrchestrationRegenerateThreadTitleInput =
  typeof OrchestrationRegenerateThreadTitleInput.Type;

export const OrchestrationRegenerateThreadTitleResult = Schema.Struct({
  title: TrimmedNonEmptyString,
});
export type OrchestrationRegenerateThreadTitleResult =
  typeof OrchestrationRegenerateThreadTitleResult.Type;

export const OrchestrationGetThreadTranscriptInput = Schema.Struct({ threadId: ThreadId });
export type OrchestrationGetThreadTranscriptInput =
  typeof OrchestrationGetThreadTranscriptInput.Type;

/** The chat as Markdown: what the person and the agent said, no tool output. */
export const OrchestrationGetThreadTranscriptResult = Schema.Struct({
  title: Schema.String,
  markdown: Schema.String,
});
export type OrchestrationGetThreadTranscriptResult =
  typeof OrchestrationGetThreadTranscriptResult.Type;

export const OrchestrationSubscribePromptSuggestionInput = Schema.Struct({
  threadId: ThreadId,
});
export type OrchestrationSubscribePromptSuggestionInput =
  typeof OrchestrationSubscribePromptSuggestionInput.Type;

/** Unpersisted predicted next prompt for the turn that produced it; null when there is none. */
export const OrchestrationPromptSuggestion = Schema.NullOr(
  Schema.Struct({
    turnId: TurnId,
    text: Schema.String,
  }),
);
export type OrchestrationPromptSuggestion = typeof OrchestrationPromptSuggestion.Type;

export const OrchestrationRpcSchemas = {
  dispatchCommand: {
    input: ClientOrchestrationCommand,
    output: DispatchResult,
  },
  getTurnDiff: {
    input: OrchestrationGetTurnDiffInput,
    output: OrchestrationGetTurnDiffResult,
  },
  getFullThreadDiff: {
    input: OrchestrationGetFullThreadDiffInput,
    output: OrchestrationGetFullThreadDiffResult,
  },
  regenerateThreadTitle: {
    input: OrchestrationRegenerateThreadTitleInput,
    output: OrchestrationRegenerateThreadTitleResult,
  },
  getThreadTranscript: {
    input: OrchestrationGetThreadTranscriptInput,
    output: OrchestrationGetThreadTranscriptResult,
  },
  searchThreads: {
    input: OrchestrationSearchThreadsInput,
    output: OrchestrationSearchThreadsResult,
  },
  findInThread: {
    input: OrchestrationFindInThreadInput,
    output: OrchestrationFindInThreadResult,
  },
  setThreadGoal: {
    input: OrchestrationSetThreadGoalInput,
    output: ThreadGoalState,
  },
  stopThreadGoal: {
    input: OrchestrationStopThreadGoalInput,
    output: OrchestrationStopThreadGoalResult,
  },
  replayEvents: {
    input: OrchestrationReplayEventsInput,
    output: OrchestrationReplayEventsResult,
  },
  subscribeThread: {
    input: OrchestrationSubscribeThreadInput,
    output: OrchestrationThreadStreamItem,
  },
  subscribeShell: {
    input: OrchestrationSubscribeShellInput,
    output: OrchestrationShellStreamItem,
  },
  subscribePromptSuggestion: {
    input: OrchestrationSubscribePromptSuggestionInput,
    output: OrchestrationPromptSuggestion,
  },
} as const;

export class OrchestrationGetSnapshotError extends Schema.TaggedErrorClass<OrchestrationGetSnapshotError>()(
  "OrchestrationGetSnapshotError",
  {
    message: TrimmedNonEmptyString,
    cause: Schema.optional(Schema.Defect),
  },
) {}

export class OrchestrationDispatchCommandError extends Schema.TaggedErrorClass<OrchestrationDispatchCommandError>()(
  "OrchestrationDispatchCommandError",
  {
    message: TrimmedNonEmptyString,
    cause: Schema.optional(Schema.Defect),
  },
) {}

export class OrchestrationGetTurnDiffError extends Schema.TaggedErrorClass<OrchestrationGetTurnDiffError>()(
  "OrchestrationGetTurnDiffError",
  {
    message: TrimmedNonEmptyString,
    cause: Schema.optional(Schema.Defect),
  },
) {}

export class OrchestrationGetFullThreadDiffError extends Schema.TaggedErrorClass<OrchestrationGetFullThreadDiffError>()(
  "OrchestrationGetFullThreadDiffError",
  {
    message: TrimmedNonEmptyString,
    cause: Schema.optional(Schema.Defect),
  },
) {}

export class OrchestrationRegenerateThreadTitleError extends Schema.TaggedErrorClass<OrchestrationRegenerateThreadTitleError>()(
  "OrchestrationRegenerateThreadTitleError",
  {
    message: TrimmedNonEmptyString,
    cause: Schema.optional(Schema.Defect),
  },
) {}

export class OrchestrationGetThreadTranscriptError extends Schema.TaggedErrorClass<OrchestrationGetThreadTranscriptError>()(
  "OrchestrationGetThreadTranscriptError",
  {
    message: TrimmedNonEmptyString,
    cause: Schema.optional(Schema.Defect),
  },
) {}

export class OrchestrationReplayEventsError extends Schema.TaggedErrorClass<OrchestrationReplayEventsError>()(
  "OrchestrationReplayEventsError",
  {
    message: TrimmedNonEmptyString,
    cause: Schema.optional(Schema.Defect),
  },
) {}
