import {
  ASSISTANT_PROJECT_ID,
  type ChatAttachment,
  CommandId,
  EventId,
  isAssistantProjectId,
  MessageId,
  type ModelSelection,
  type OrchestrationEvent,
  type OrchestrationThread,
  PROVIDER_DISPLAY_NAMES,
  type ProviderContextMessage,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProjectId,
  type OrchestrationSession,
  ThreadId,
  type ProviderInteractionMode,
  type ProviderSession,
  type RuntimeMode,
  type TurnId,
} from "@t3tools/contracts";
import * as os from "node:os";

import { formatGeneratedBranchName, isTemporaryWorktreeBranch } from "@t3tools/shared/git";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { branchNamingPolicy } from "../../textGeneration/TextGenerationPresets.ts";
import {
  Cache,
  Cause,
  Deferred,
  Duration,
  Effect,
  Equal,
  Fiber,
  Layer,
  Option,
  Schema,
  Stream,
} from "effect";
import { makeDrainableWorker } from "@t3tools/shared/DrainableWorker";
import {
  coerceAssistantModelSelection,
  isAssistantHarnessSelection,
  readAssistantLlmProvider,
} from "@t3tools/shared/assistantLlm";
import { isAssistantConversation } from "@t3tools/shared/assistantChat";
import {
  AGENT_SWITCH_ACTIVITY_KIND,
  agentSwitchLine,
  askHoldsOnAgent,
  messageHoldsOutsideText,
  type AgentSwitchActivityPayload,
} from "@t3tools/shared/handoff";
import { ACCOUNT_SWITCH_NOTE_BODY } from "@t3tools/shared/planLimitRules";
import { UNO_WORK_NOTE_PREFIX } from "@t3tools/shared/secretRequestCopy";

import { resolveThreadWorkspaceCwd } from "../../checkpointing/Utils.ts";
import {
  askCardAnswerText,
  findAskCardQuestion,
  isAskCardRequest,
} from "../../assistants/askCards.ts";
import {
  botMicrothreadEnabled,
  prepareBotMicrothreadTurn,
  shouldStartFreshBotMicrothread,
} from "../../assistants/botMicrothread.ts";
import { agentMessageEnvelope, withAssistantChatRule } from "../../agentThreads/logic.ts";
import { currentAssistantModelSelection } from "../../manager/assistantEngineSelection.ts";
import {
  annotateDispatcherHistory,
  launchesOfTurn,
  type LaunchFact,
} from "../../manager/launchTruth.ts";
import {
  agentSwitchStillOwed,
  applyHandoffSeed,
  buildAgentSwitchSeed,
  handoffHistoryBudget,
  handoffTokenCap,
  knownContextWindow,
  latestAgentSwitch,
  resolvePendingHandoffSeed,
} from "../handoff.ts";
import { contextCarryCommand, prepareContextCarry } from "../contextCarry.ts";
import { readTaskNotes, taskNotePath } from "../../provider/taskNotes.ts";
import { increment, orchestrationEventsProcessedTotal } from "../../observability/Metrics.ts";
import { ProviderAdapterRequestError } from "../../provider/Errors.ts";
import { classifyOrchestrationErrorDetail as classifyProviderErrorDetail } from "../../provider/unoBilling.ts";
import type { ProviderServiceError } from "../../provider/Errors.ts";
import { TextGeneration } from "../../textGeneration/TextGeneration.ts";
import { ProviderRegistry } from "../../provider/Services/ProviderRegistry.ts";
import { ProviderService } from "../../provider/Services/ProviderService.ts";
import { OrchestrationEngineService } from "../Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../Services/ProjectionSnapshotQuery.ts";
import {
  ProviderCommandReactor,
  type ProviderSessionPrewarmOutcome,
  type ProviderCommandReactorShape,
} from "../Services/ProviderCommandReactor.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { VcsStatusBroadcaster } from "../../vcs/VcsStatusBroadcaster.ts";
import { GitWorkflowService } from "../../git/GitWorkflowService.ts";
import { ServerConfig } from "../../config.ts";
import { cachedImportedHistory } from "../../myComputer/import/chatImport.ts";
import { HarnessSandboxPolicy } from "../../provider/Services/HarnessSandboxPolicy.ts";
import { resolveAttachmentPathById } from "../../attachmentStore.ts";
import { WorktreeCleanup } from "../../worktreeCleanup/WorktreeCleanup.ts";
import { ParallelChats } from "../../parallelChats/ParallelChats.ts";
import { appendChatAttachmentsNote, buildChatAttachmentsNote } from "../../files/chatUploads.ts";

type ProviderIntentEvent = Extract<
  OrchestrationEvent,
  {
    type:
      | "thread.runtime-mode-set"
      | "thread.turn-start-requested"
      | "thread.turn-interrupt-requested"
      | "thread.approval-response-requested"
      | "thread.user-input-response-requested"
      | "thread.session-stop-requested";
  }
>;

/** A prewarm request riding the same queue as turn starts (see `prewarmSession`). */
interface SessionPrewarmRequest {
  readonly type: "assistant.session-prewarm";
  readonly threadId: ThreadId;
  readonly restart: boolean;
  readonly outcome: Deferred.Deferred<ProviderSessionPrewarmOutcome>;
}

type TurnStartRequestedEvent = Extract<
  ProviderIntentEvent,
  { type: "thread.turn-start-requested" }
>;

/** A turn start that waited for another chat to leave the folder (parallel chats), asked again. */
interface HeldTurnStartRetry {
  readonly type: "parallel-chats.turn-start-retry";
  readonly event: TurnStartRequestedEvent;
}

type ReactorWorkItem = ProviderIntentEvent | SessionPrewarmRequest | HeldTurnStartRetry;

function toNonEmptyProviderInput(value: string | undefined): string | undefined {
  const normalized = value?.trim();
  return normalized && normalized.length > 0 ? normalized : undefined;
}

const GENERATED_IMAGE_MARKDOWN_REGEX =
  /!\[([^\]]*)]\(data:image\/[^;,\s)]+(?:;[^,)]+)*;base64,[a-z0-9+/=\r\n ]+\)/gi;
const DATA_IMAGE_URL_REGEX = /data:image\/[^;,\s)]+(?:;[^,)]+)*;base64,[a-z0-9+/=\r\n ]+/gi;
const PROVIDER_CONTEXT_TEXT_MAX_CHARS = 20_000;

function sanitizeProviderContextText(value: string): string {
  let generatedImageIndex = 0;
  const compacted = value
    .replace(GENERATED_IMAGE_MARKDOWN_REGEX, (_match, altText: string | undefined) => {
      generatedImageIndex += 1;
      const label = altText?.trim() || `Generated image ${generatedImageIndex}`;
      return `[${label} displayed in this chat; binary image data omitted]`;
    })
    .replace(DATA_IMAGE_URL_REGEX, "[inline image data omitted]");
  if (compacted.length <= PROVIDER_CONTEXT_TEXT_MAX_CHARS) {
    return compacted;
  }
  return `${compacted.slice(0, PROVIDER_CONTEXT_TEXT_MAX_CHARS)}\n[message truncated]`;
}

/** The Uno chat (the pinned assistant, a dispatcher): its history carries launch facts. */
const isUnoDispatcherThread = (thread: OrchestrationThread): boolean =>
  thread.projectId === ASSISTANT_PROJECT_ID && isAssistantConversation(thread);

const homeRelative = (folder: string): string => {
  const home = os.homedir();
  return folder === home || folder.startsWith(`${home}/`)
    ? `~${folder.slice(home.length)}`
    : folder;
};

function buildProviderContextMessages(input: {
  readonly messages: ReadonlyArray<{
    readonly role: "user" | "assistant" | "system";
    readonly text: string;
    readonly attachments?: ReadonlyArray<ChatAttachment> | undefined;
  }>;
  readonly currentMessageText: string;
  readonly currentAttachments: ReadonlyArray<ChatAttachment>;
  /** Where each attachment is on disk, for the model (see files/chatUploads). */
  readonly attachmentsNote?: (attachments: ReadonlyArray<ChatAttachment>) => string | null;
}): ReadonlyArray<ProviderContextMessage> {
  const withNote = (text: string, attachments: ReadonlyArray<ChatAttachment> | undefined) =>
    attachments && attachments.length > 0 && input.attachmentsNote
      ? appendChatAttachmentsNote(text, input.attachmentsNote(attachments))
      : text;
  const recent = input.messages.slice(-49);
  const messages = recent.map((message) => {
    const text = withNote(sanitizeProviderContextText(message.text), message.attachments);
    if (message.attachments && message.attachments.length > 0) {
      return {
        role: message.role,
        text,
        attachments: [...message.attachments],
      } satisfies ProviderContextMessage;
    }
    return {
      role: message.role,
      text,
    } satisfies ProviderContextMessage;
  });
  // Compared without the attachment note: it is ours, not the message's.
  const lastUserMessage = recent.toReversed().find((message) => message.role === "user");
  const lastUserText =
    lastUserMessage === undefined ? undefined : sanitizeProviderContextText(lastUserMessage.text);
  if (lastUserText?.trim() !== input.currentMessageText.trim()) {
    messages.push({
      role: "user",
      text: withNote(
        sanitizeProviderContextText(input.currentMessageText),
        input.currentAttachments,
      ),
      ...(input.currentAttachments.length > 0
        ? { attachments: [...input.currentAttachments] }
        : {}),
    });
  }
  return messages.slice(-50);
}

function mapProviderSessionStatusToOrchestrationStatus(
  status: "connecting" | "ready" | "running" | "error" | "closed",
): OrchestrationSession["status"] {
  switch (status) {
    case "connecting":
      return "starting";
    case "running":
      return "running";
    case "error":
      return "error";
    case "closed":
      return "stopped";
    case "ready":
    default:
      return "ready";
  }
}

const turnStartKeyForEvent = (event: ProviderIntentEvent): string =>
  event.commandId !== null ? `command:${event.commandId}` : `event:${event.eventId}`;

const serverCommandId = (tag: string): CommandId =>
  CommandId.make(`server:${tag}:${crypto.randomUUID()}`);

const HANDLED_TURN_START_KEY_MAX = 10_000;
const HANDLED_TURN_START_KEY_TTL = Duration.minutes(30);
/** Longest an assistant prewarm may hold the reactor's serial worker. */
const SESSION_PREWARM_TIMEOUT = Duration.seconds(90);
const DEFAULT_RUNTIME_MODE: RuntimeMode = "full-access";
const DEFAULT_THREAD_TITLE = "New thread";

export function providerErrorLabel(value: string | undefined): string {
  const normalized = value?.trim();
  return normalized && normalized.length > 0 ? normalized : "unknown";
}

export function providerErrorLabelFromInstanceHint(input: {
  readonly instanceId?: string | undefined;
  readonly modelSelectionInstanceId?: string | undefined;
  readonly sessionProvider?: string | undefined;
}): string {
  return providerErrorLabel(
    input.instanceId ?? input.modelSelectionInstanceId ?? input.sessionProvider,
  );
}

/**
 * A first message that already reads as a title — one short line, nothing
 * attached ("Hi", "Fix login", "Привет") — stays the title as typed: the title
 * model only made it worse ("Hi" → "Greeting with no coding request", P12,
 * 28.10) and cost a model call.
 */
export function messageIsItsOwnTitle(
  text: string,
  attachments: ReadonlyArray<unknown> | undefined,
): boolean {
  if (attachments !== undefined && attachments.length > 0) return false;
  const trimmed = text.trim();
  if (trimmed.length === 0 || trimmed.length > 30 || /[\r\n]/.test(trimmed)) return false;
  return trimmed.split(/\s+/).length <= 3;
}

function canReplaceThreadTitle(currentTitle: string, titleSeed?: string): boolean {
  const trimmedCurrentTitle = currentTitle.trim();
  if (trimmedCurrentTitle === DEFAULT_THREAD_TITLE) {
    return true;
  }

  const trimmedTitleSeed = titleSeed?.trim();
  return trimmedTitleSeed !== undefined && trimmedTitleSeed.length > 0
    ? trimmedCurrentTitle === trimmedTitleSeed
    : false;
}

function findProviderAdapterRequestError(
  cause: Cause.Cause<ProviderServiceError>,
): ProviderAdapterRequestError | undefined {
  const failReason = cause.reasons.find(Cause.isFailReason);
  return Schema.is(ProviderAdapterRequestError)(failReason?.error) ? failReason.error : undefined;
}

function isUnknownPendingApprovalRequestError(cause: Cause.Cause<ProviderServiceError>): boolean {
  const error = findProviderAdapterRequestError(cause);
  if (error) {
    const detail = error.detail.toLowerCase();
    return (
      detail.includes("unknown pending approval request") ||
      detail.includes("unknown pending permission request") ||
      detail.includes("unknown pending codex approval request")
    );
  }
  const message = Cause.pretty(cause).toLowerCase();
  return (
    message.includes("unknown pending approval request") ||
    message.includes("unknown pending permission request") ||
    message.includes("unknown pending codex approval request")
  );
}

function isUnknownPendingUserInputRequestError(cause: Cause.Cause<ProviderServiceError>): boolean {
  const error = findProviderAdapterRequestError(cause);
  if (error) {
    return error.detail.toLowerCase().includes("unknown pending user-input request");
  }
  return Cause.pretty(cause).toLowerCase().includes("unknown pending user-input request");
}

function stalePendingRequestDetail(
  requestKind: "approval" | "user-input",
  requestId: string,
): string {
  return `Stale pending ${requestKind} request: ${requestId}. Provider callback state does not survive app restarts or recovered sessions. Restart the turn to continue.`;
}

const make = Effect.gen(function* () {
  const orchestrationEngine = yield* OrchestrationEngineService;
  const projectionSnapshotQuery = yield* ProjectionSnapshotQuery;
  const providerService = yield* ProviderService;
  const gitWorkflow = yield* GitWorkflowService;
  const vcsStatusBroadcaster = yield* VcsStatusBroadcaster;
  const textGeneration = yield* TextGeneration;
  const serverSettingsService = yield* ServerSettingsService;
  const serverConfig = yield* ServerConfig;
  const sandboxPolicy = Option.getOrUndefined(yield* Effect.serviceOption(HarnessSandboxPolicy));
  const providerRegistry = Option.getOrUndefined(yield* Effect.serviceOption(ProviderRegistry));
  const handoffCap = handoffTokenCap(process.env.T3CODE_CONTEXT_HANDOFF_TOKEN_CAP);
  /**
   * Title and branch name come from a one-shot harness run (TextGeneration)
   * outside the chat's session — outside the assistant sandbox too, and fed
   * the first message, which a restricted assistant writes itself
   * (create_thread). Such chats keep their given title instead.
   */
  const firstTurnGenerationAllowed = (threadId: ThreadId, cwd: string) =>
    sandboxPolicy === undefined
      ? Effect.succeed(true)
      : sandboxPolicy
          .decide({ threadId, cwd })
          .pipe(Effect.map((decision) => decision._tag === "none"));
  // Optional so reactor tests without it keep building; the runtime has it.
  const worktreeCleanup = Option.getOrUndefined(yield* Effect.serviceOption(WorktreeCleanup));
  // Parallel chats (parallelChats/): a chat starting next to a busy one gets its own copy.
  const parallelChats = Option.getOrUndefined(yield* Effect.serviceOption(ParallelChats));
  const reactorScope = yield* Effect.scope;
  /**
   * Turn starts waiting for another chat to leave the project folder, per
   * thread, oldest first: one watcher per thread sends them on in order.
   */
  const heldTurnStarts = new Map<
    string,
    { readonly events: Array<TurnStartRequestedEvent>; readonly watcher: Fiber.Fiber<void> }
  >();
  /** Set once the worker exists: a held start goes back into its queue. */
  let enqueueHeldTurnStart: (item: HeldTurnStartRetry) => Effect.Effect<void> = () => Effect.void;
  const attachmentsNote = (attachments: ReadonlyArray<ChatAttachment>) =>
    attachments.length === 0
      ? null
      : buildChatAttachmentsNote(attachments, {
          storedImagePath: (attachmentId) =>
            resolveAttachmentPathById({
              attachmentsDir: serverConfig.attachmentsDir,
              attachmentId,
            }),
        });
  const handledTurnStartKeys = yield* Cache.make<string, true>({
    capacity: HANDLED_TURN_START_KEY_MAX,
    timeToLive: HANDLED_TURN_START_KEY_TTL,
    lookup: () => Effect.succeed(true),
  });

  const hasHandledTurnStartRecently = (key: string) =>
    Cache.getOption(handledTurnStartKeys, key).pipe(
      Effect.flatMap((cached) =>
        Cache.set(handledTurnStartKeys, key, true).pipe(Effect.as(Option.isSome(cached))),
      ),
    );

  const threadModelSelections = new Map<string, ModelSelection>();
  /**
   * Selection each live session was started with. Hermes reads its LLM
   * endpoint from the process environment, so a change of the `llmProvider`
   * option (the assistant's "Uno gateway" / "Your key") needs a fresh
   * process — resumed from the same Hermes session, so the context stays.
   */
  const sessionStartSelections = new Map<string, ModelSelection>();
  /**
   * Turns handed to the provider and not finished yet, per thread. The send
   * runs outside the queue (forked), so the queue being idle does not mean
   * the harness is: a prewarm restart must never kill a running turn.
   */
  const turnsInFlight = new Map<string, number>();

  const appendProviderFailureActivity = (input: {
    readonly threadId: ThreadId;
    readonly kind:
      | "provider.turn.start.failed"
      | "provider.turn.interrupt.failed"
      | "provider.approval.respond.failed"
      | "provider.user-input.respond.failed"
      | "provider.session.stop.failed";
    readonly summary: string;
    readonly detail: string;
    readonly turnId: TurnId | null;
    readonly createdAt: string;
    readonly requestId?: string;
  }) =>
    orchestrationEngine.dispatch({
      type: "thread.activity.append",
      commandId: serverCommandId("provider-failure-activity"),
      threadId: input.threadId,
      activity: {
        id: EventId.make(crypto.randomUUID()),
        tone: "error",
        kind: input.kind,
        summary: input.summary,
        payload: {
          detail: input.detail,
          ...(input.requestId ? { requestId: input.requestId } : {}),
        },
        turnId: input.turnId,
        createdAt: input.createdAt,
      },
      createdAt: input.createdAt,
    });

  const formatFailureDetail = (cause: Cause.Cause<unknown>): string => {
    const failReason = cause.reasons.find(Cause.isFailReason);
    const providerError = Schema.is(ProviderAdapterRequestError)(failReason?.error)
      ? failReason.error
      : undefined;
    if (providerError) {
      return providerError.detail;
    }
    return Cause.pretty(cause);
  };

  const setThreadSession = (input: {
    readonly threadId: ThreadId;
    readonly session: OrchestrationSession;
    readonly createdAt: string;
  }) =>
    orchestrationEngine.dispatch({
      type: "thread.session.set",
      commandId: serverCommandId("provider-session-set"),
      threadId: input.threadId,
      session: input.session,
      createdAt: input.createdAt,
    });

  const setThreadSessionErrorOnTurnStartFailure = Effect.fnUntraced(function* (input: {
    readonly threadId: ThreadId;
    readonly detail: string;
    readonly createdAt: string;
  }) {
    const thread = yield* resolveThread(input.threadId);
    if (!thread) {
      return;
    }
    // A first message that never got an agent has no session yet: the chat
    // still has to read as broken, not as a quiet Idle.
    const session: OrchestrationSession = thread.session ?? {
      threadId: input.threadId,
      status: "error",
      providerName: null,
      runtimeMode: thread.runtimeMode,
      activeTurnId: null,
      lastError: null,
      updatedAt: input.createdAt,
    };
    yield* setThreadSession({
      threadId: input.threadId,
      session: {
        ...session,
        status: "error",
        activeTurnId: null,
        lastError: input.detail,
        lastErrorClass: classifyProviderErrorDetail(input.detail),
        updatedAt: input.createdAt,
      },
      createdAt: input.createdAt,
    });
  });

  const resolveProject = Effect.fnUntraced(function* (projectId: ProjectId) {
    return yield* projectionSnapshotQuery
      .getProjectShellById(projectId)
      .pipe(Effect.map(Option.getOrUndefined));
  });

  const resolveThread = Effect.fnUntraced(function* (threadId: ThreadId) {
    return yield* projectionSnapshotQuery
      .getThreadDetailById(threadId)
      .pipe(Effect.map(Option.getOrUndefined));
  });

  /** This turn is the task an assistant gave a chat it started. */
  const isFirstTaskOfAssistantChat = Effect.fnUntraced(function* (
    thread: Pick<OrchestrationThread, "assistantRole" | "spawnedByThreadId" | "messages">,
  ) {
    if (thread.messages.filter((message) => message.role === "user").length > 1) return false;
    if (thread.assistantRole === "spawned") return true;
    const parentId = thread.spawnedByThreadId ?? null;
    if (parentId === null) return false;
    const parent = yield* resolveThread(parentId);
    return parent !== undefined && isAssistantProjectId(parent.projectId);
  });

  /**
   * Model selection for a Bot conversation: prefers Hermes when Hermes is ready
   * (or in tests without ProviderRegistry), and seamlessly falls back to the
   * person's ready subscription harness (Antigravity, Claude Code, Uno AI,
   * Codex, OpenCode) when Hermes isn't installed/ready.
   */
  const assistantSelectionForTurn = (
    thread: Pick<OrchestrationThread, "modelSelection">,
    requested: ModelSelection | undefined,
  ) =>
    Effect.gen(function* () {
      const candidate = requested ?? thread.modelSelection;
      if (providerRegistry !== undefined) {
        const providers = yield* providerRegistry.getProviders.pipe(Effect.orElseSucceed(() => []));
        const hermesReady = providers.some(
          (provider) => provider.driver === "hermes" && provider.status === "ready",
        );
        if (!hermesReady) {
          const candidateReady = providers.find(
            (provider) =>
              provider.instanceId === candidate.instanceId && provider.status === "ready",
          );
          if (candidateReady) return candidate;
          const fallbackOrder = ["antigravity", "claudeAgent", "uno", "codex", "opencode"];
          for (const driver of fallbackOrder) {
            const ready = providers.find(
              (provider) =>
                provider.driver === driver &&
                provider.status === "ready" &&
                provider.models.length > 0,
            );
            if (ready && ready.models[0]) {
              return {
                instanceId: ready.instanceId,
                model: ready.models[0].slug,
              } satisfies ModelSelection;
            }
          }
        }
      }
      if (isAssistantHarnessSelection(candidate)) {
        return coerceAssistantModelSelection(candidate);
      }
      return yield* currentAssistantModelSelection(projectionSnapshotQuery);
    });

  /**
   * The next turn can't go on in the session it has: another driver, or an
   * account that keeps its sessions elsewhere. An instance that's gone counts:
   * nothing can resume it. Accounts of one home keep their session.
   */
  const leavesSession = (from: ProviderInstanceId, to: ProviderInstanceId) =>
    Effect.all([providerService.getInstanceInfo(from), providerService.getInstanceInfo(to)]).pipe(
      Effect.map(
        ([left, next]) =>
          left.driverKind !== next.driverKind ||
          left.continuationIdentity.continuationKey !== next.continuationIdentity.continuationKey,
      ),
      Effect.orElseSucceed(() => true),
    );

  const ensureSessionForThread = Effect.fn("ensureSessionForThread")(function* (
    threadId: ThreadId,
    createdAt: string,
    options?: {
      readonly modelSelection?: ModelSelection;
    },
  ) {
    const thread = yield* resolveThread(threadId);
    if (!thread) {
      return yield* Effect.die(new Error(`Thread '${threadId}' was not found in read model.`));
    }
    // A chat copy the cleanup removed comes back before the agent starts in
    // it, with its saved changes (worktreeCleanup/).
    if (worktreeCleanup !== undefined && thread.worktreePath !== null) {
      yield* worktreeCleanup.ensureThreadWorktree(threadId);
    }

    const desiredRuntimeMode = thread.runtimeMode;
    // The assistant's conversations always run on Hermes (0.0.84 main chat,
    // 0.0.85 every conversation): whatever the turn asked for, a Hermes
    // selection decides — the chat's own, else what the main chat runs on.
    const isAssistantChat = isAssistantConversation(thread);
    const requestedModelSelection = isAssistantChat
      ? yield* assistantSelectionForTurn(thread, options?.modelSelection)
      : options?.modelSelection;
    const resolveActiveSession = (threadId: ThreadId) =>
      providerService
        .listSessions()
        .pipe(Effect.map((sessions) => sessions.find((session) => session.threadId === threadId)));

    let activeSession = yield* resolveActiveSession(threadId);
    const priorAssistantReplyCount = thread.messages.filter(
      (msg) => msg.role === "assistant" && msg.text.trim().length > 0,
    ).length;
    if (
      shouldStartFreshBotMicrothread({
        isBotConversation: isAssistantChat,
        hasActiveSession: activeSession !== undefined,
        priorAssistantReplyCount,
      })
    ) {
      yield* Effect.logInfo("bot microthread: resetting session for fresh voice turn", {
        threadId,
        priorAssistantReplyCount,
      });
      yield* providerService.stopSession({ threadId });
      sessionStartSelections.delete(threadId);
      activeSession = undefined;
    }
    if (
      isAssistantChat &&
      requestedModelSelection !== undefined &&
      activeSession !== undefined &&
      activeSession.providerInstanceId !== requestedModelSelection.instanceId
    ) {
      // The chat ran on another harness before it moved to Hermes: that
      // session ends here. Hermes starts fresh and carries the visible
      // history + NOTES.md over (hermesHandoff.ts).
      yield* Effect.logInfo("assistant chat: stopping the previous harness session for Hermes", {
        threadId,
        previousInstanceId: activeSession.providerInstanceId,
      });
      yield* providerService.stopSession({ threadId });
      sessionStartSelections.delete(threadId);
      activeSession = undefined;
    }
    const activeThreadSession =
      thread.session !== null && thread.session.status !== "stopped" && activeSession
        ? thread.session
        : null;
    if (
      activeThreadSession !== null &&
      activeSession !== undefined &&
      (activeThreadSession.providerInstanceId === undefined ||
        activeSession.providerInstanceId === undefined)
    ) {
      return yield* new ProviderAdapterRequestError({
        provider: providerErrorLabel(activeThreadSession.providerName ?? undefined),
        method: "thread.turn.start",
        detail: `Thread '${threadId}' has an active provider session without a provider instance id.`,
      });
    }
    const currentInstanceId =
      activeThreadSession !== null &&
      activeSession !== undefined &&
      activeSession.providerInstanceId !== undefined
        ? activeSession.providerInstanceId
        : thread.modelSelection.instanceId;
    const desiredModelSelection = requestedModelSelection ?? thread.modelSelection;
    const desiredInstanceId = desiredModelSelection.instanceId;
    const currentInfo = yield* providerService.getInstanceInfo(currentInstanceId).pipe(
      Effect.mapError(
        () =>
          new ProviderAdapterRequestError({
            provider: providerErrorLabelFromInstanceHint({
              instanceId: String(currentInstanceId),
              modelSelectionInstanceId: String(thread.modelSelection.instanceId),
              sessionProvider: thread.session?.providerName ?? undefined,
            }),
            method: "thread.turn.start",
            detail: `Thread '${threadId}' references unknown provider instance '${currentInstanceId}'. The instance is not configured in this build.`,
          }),
      ),
    );
    const desiredInfo = yield* providerService.getInstanceInfo(desiredInstanceId).pipe(
      Effect.mapError(
        () =>
          new ProviderAdapterRequestError({
            provider: providerErrorLabelFromInstanceHint({
              instanceId: String(desiredModelSelection.instanceId),
            }),
            method: "thread.turn.start",
            detail: `Requested provider instance '${desiredInstanceId}' is not configured in this build.`,
          }),
      ),
    );
    const desiredDriverKind = desiredInfo.driverKind;
    if (!Schema.is(ProviderDriverKind)(desiredDriverKind)) {
      return yield* new ProviderAdapterRequestError({
        provider: providerErrorLabel(String(desiredDriverKind)),
        method: "thread.turn.start",
        detail: `Requested provider instance '${desiredInstanceId}' uses unknown provider driver '${desiredDriverKind}'. The driver is not installed in this build.`,
      });
    }
    const preferredProvider: ProviderDriverKind = desiredDriverKind;
    const leftInstanceId = thread.session?.providerInstanceId;
    if (
      // The assistant chat's harness is the daemon's call (see above), not a
      // switch the person asked for.
      !isAssistantChat &&
      leftInstanceId !== undefined &&
      requestedModelSelection !== undefined &&
      requestedModelSelection.instanceId !== leftInstanceId &&
      (yield* leavesSession(leftInstanceId, requestedModelSelection.instanceId))
    ) {
      // Another agent or account: its CLI can't resume this session. The new
      // one starts fresh; the turn carries the history (agentSwitchForTurn).
      if (
        activeSession !== undefined &&
        ((thread.session?.activeTurnId ?? null) !== null ||
          (turnsInFlight.get(String(threadId)) ?? 0) > 0)
      ) {
        return yield* new ProviderAdapterRequestError({
          provider: preferredProvider,
          method: "thread.turn.start",
          detail:
            "The agent is still working in this chat. Wait for it or stop it, then send again.",
        });
      }
      if (
        !askHoldsOnAgent({ instanceId: desiredInstanceId, driverKind: desiredDriverKind }) &&
        (thread.runtimeMode === "approval-required" ||
          thread.messages.some(messageHoldsOutsideText))
      ) {
        return yield* new ProviderAdapterRequestError({
          provider: preferredProvider,
          method: "thread.turn.start",
          detail:
            "This chat stays in Ask, and Uno Hermes can't ask before every command. Pick Claude, Codex or OpenCode.",
        });
      }
      if (activeSession !== undefined) {
        yield* Effect.logInfo("provider command reactor moving a chat to another session", {
          threadId,
          leftInstanceId,
          desiredInstanceId,
        });
        yield* providerService.stopSession({ threadId });
        sessionStartSelections.delete(threadId);
        activeSession = undefined;
      }
    }
    const project = yield* resolveProject(thread.projectId);
    const effectiveCwd = resolveThreadWorkspaceCwd({
      thread,
      projects: project ? [project] : [],
    });

    const startProviderSession = (input?: {
      readonly resumeCursor?: unknown;
      readonly provider?: ProviderDriverKind;
    }) =>
      providerService
        .startSession(threadId, {
          threadId,
          ...(preferredProvider ? { provider: preferredProvider } : {}),
          providerInstanceId: desiredInstanceId,
          ...(effectiveCwd ? { cwd: effectiveCwd } : {}),
          modelSelection: desiredModelSelection,
          ...(input?.resumeCursor !== undefined ? { resumeCursor: input.resumeCursor } : {}),
          runtimeMode: desiredRuntimeMode,
        })
        .pipe(
          Effect.tap(() =>
            Effect.sync(() => sessionStartSelections.set(threadId, desiredModelSelection)),
          ),
        );

    const bindSessionToThread = (session: ProviderSession) =>
      Effect.gen(function* () {
        if (session.providerInstanceId === undefined) {
          return yield* new ProviderAdapterRequestError({
            provider: providerErrorLabel(session.provider),
            method: "thread.turn.start",
            detail: `Provider session '${session.threadId}' started without a provider instance id.`,
          });
        }
        yield* setThreadSession({
          threadId,
          session: {
            threadId,
            status: mapProviderSessionStatusToOrchestrationStatus(session.status),
            providerName: session.provider,
            providerInstanceId: session.providerInstanceId,
            runtimeMode: desiredRuntimeMode,
            // Provider turn ids are not orchestration turn ids.
            activeTurnId: null,
            lastError: session.lastError ?? null,
            lastErrorClass: session.lastErrorClass ?? null,
            updatedAt: session.updatedAt,
          },
          createdAt,
        });
      });

    const existingSessionThreadId =
      thread.session && thread.session.status !== "stopped" && activeSession ? thread.id : null;
    if (existingSessionThreadId) {
      const runtimeModeChanged = thread.runtimeMode !== thread.session?.runtimeMode;
      const cwdChanged = effectiveCwd !== activeSession?.cwd;
      const sessionModelSwitch = (yield* providerService.getCapabilities(desiredInstanceId))
        .sessionModelSwitch;
      const modelChanged =
        requestedModelSelection !== undefined &&
        requestedModelSelection.model !== activeSession?.model;
      const instanceChanged =
        requestedModelSelection !== undefined &&
        activeSession?.providerInstanceId !== requestedModelSelection.instanceId;
      const shouldRestartForModelChange = modelChanged && sessionModelSwitch === "unsupported";
      const previousModelSelection = threadModelSelections.get(threadId);
      const sessionStartSelection = sessionStartSelections.get(threadId);
      const shouldRestartForModelSelectionChange =
        (preferredProvider === "claudeAgent" &&
          requestedModelSelection !== undefined &&
          !Equal.equals(previousModelSelection, requestedModelSelection)) ||
        (preferredProvider === "hermes" &&
          requestedModelSelection !== undefined &&
          sessionStartSelection !== undefined &&
          readAssistantLlmProvider(sessionStartSelection) !==
            readAssistantLlmProvider(requestedModelSelection));

      if (
        !runtimeModeChanged &&
        !cwdChanged &&
        !instanceChanged &&
        !shouldRestartForModelChange &&
        !shouldRestartForModelSelectionChange
      ) {
        return existingSessionThreadId;
      }

      const resumeCursor = shouldRestartForModelChange
        ? undefined
        : (activeSession?.resumeCursor ?? undefined);
      yield* Effect.logInfo("provider command reactor restarting provider session", {
        threadId,
        existingSessionThreadId,
        currentProvider: activeSession?.provider,
        currentInstanceId,
        desiredInstanceId,
        desiredProvider: desiredModelSelection.instanceId,
        currentRuntimeMode: thread.session?.runtimeMode,
        desiredRuntimeMode: thread.runtimeMode,
        runtimeModeChanged,
        previousCwd: activeSession?.cwd,
        desiredCwd: effectiveCwd,
        cwdChanged,
        modelChanged,
        instanceChanged,
        shouldRestartForModelChange,
        shouldRestartForModelSelectionChange,
        hasResumeCursor: resumeCursor !== undefined,
      });
      const restartedSession = yield* startProviderSession(
        resumeCursor !== undefined ? { resumeCursor } : undefined,
      );
      yield* Effect.logInfo("provider command reactor restarted provider session", {
        threadId,
        previousSessionId: existingSessionThreadId,
        restartedSessionThreadId: restartedSession.threadId,
        provider: restartedSession.provider,
        runtimeMode: restartedSession.runtimeMode,
        cwd: restartedSession.cwd,
      });
      yield* bindSessionToThread(restartedSession);
      return restartedSession.threadId;
    }

    const startedSession = yield* startProviderSession(undefined);
    yield* bindSessionToThread(startedSession);
    return startedSession.threadId;
  });

  /**
   * The Uno chat's messages as its fresh Hermes session hears them (the
   * handoff): what each turn really started, from its tool calls and the read
   * model, instead of bare "Принял, запустил" lines the model copied without
   * calling chat_create (canary 2534, 30.10). See manager/launchTruth.ts.
   */
  const dispatcherHistory = Effect.fnUntraced(function* (thread: OrchestrationThread) {
    const recentTurns = new Set(
      thread.messages
        .slice(-49)
        .map((message) => message.turnId)
        .filter((turnId): turnId is TurnId => turnId !== null),
    );
    const known = new Map<string, Partial<LaunchFact>>();
    for (const activity of thread.activities) {
      if (activity.turnId === null || !recentTurns.has(activity.turnId)) continue;
      for (const fact of launchesOfTurn([activity], activity.turnId)) {
        if (fact.threadId === null || known.has(fact.threadId)) continue;
        const shell = yield* projectionSnapshotQuery
          .getThreadShellById(ThreadId.make(fact.threadId))
          .pipe(
            Effect.map(Option.getOrUndefined),
            Effect.orElseSucceed(() => undefined),
          );
        if (shell === undefined) continue;
        const project = yield* resolveProject(shell.projectId).pipe(
          Effect.orElseSucceed(() => undefined),
        );
        const folder = shell.worktreePath ?? project?.workspaceRoot ?? null;
        known.set(fact.threadId, {
          title: shell.title,
          cwd: folder === null ? null : homeRelative(folder),
          model: `${shell.modelSelection.instanceId}/${shell.modelSelection.model}`,
        });
      }
    }
    return annotateDispatcherHistory(thread.messages, thread.activities, (fact) => {
      const found = fact.threadId === null ? undefined : known.get(fact.threadId);
      return found === undefined
        ? fact
        : {
            ...fact,
            title: fact.title ?? found.title ?? null,
            cwd: found.cwd ?? fact.cwd,
            model: found.model ?? fact.model,
          };
    });
  });

  const buildSendTurnRequestForThread = Effect.fnUntraced(function* (rawInput: {
    readonly threadId: ThreadId;
    readonly messageText: string;
    readonly attachments?: ReadonlyArray<ChatAttachment>;
    readonly modelSelection?: ModelSelection;
    readonly interactionMode?: ProviderInteractionMode;
    /** The prompt already holds the history: a fresh session gets it once. */
    readonly carriesHistory?: boolean;
    readonly createdAt: string;
  }) {
    const thread = yield* resolveThread(rawInput.threadId);
    if (!thread) {
      return yield* Effect.die(
        new Error(`Thread '${rawInput.threadId}' was not found in read model.`),
      );
    }
    const isBotChat = isAssistantConversation(thread);
    const useBotMicrothread = isBotChat && botMicrothreadEnabled();
    const input = isBotChat
      ? {
          ...rawInput,
          modelSelection: yield* assistantSelectionForTurn(thread, rawInput.modelSelection),
        }
      : rawInput;
    yield* ensureSessionForThread(
      input.threadId,
      input.createdAt,
      input.modelSelection !== undefined ? { modelSelection: input.modelSelection } : {},
    );
    if (input.modelSelection !== undefined) {
      threadModelSelections.set(input.threadId, input.modelSelection);
    }
    const normalizedAttachments = input.attachments ?? [];
    // Every harness hears where the attached files are on this computer
    // (~/Uploads/…); the stored message the UI shows stays clean.
    const baseInputText = appendChatAttachmentsNote(
      input.messageText,
      attachmentsNote(normalizedAttachments),
    );
    let microthreadPrompt: string | undefined;
    if (useBotMicrothread) {
      const [project, shellSnapshot, streamMessages] = yield* Effect.all([
        resolveProject(thread.projectId).pipe(Effect.orElseSucceed(() => undefined)),
        projectionSnapshotQuery.getShellSnapshot().pipe(Effect.orElseSucceed(() => null)),
        isUnoDispatcherThread(thread) ? dispatcherHistory(thread) : Effect.succeed(thread.messages),
      ]);
      const latestUser = [...thread.messages].toReversed().find((msg) => msg.role === "user");
      microthreadPrompt = yield* Effect.promise(() =>
        prepareBotMicrothreadTurn({
          stateDir: serverConfig.stateDir,
          botProjectId: thread.projectId,
          ...(project?.title ? { botTitle: project.title } : {}),
          workspaceRoot: project?.workspaceRoot ?? null,
          shellThreads: shellSnapshot?.threads ?? [],
          streamMessages,
          ...(latestUser?.id ? { currentMessageId: latestUser.id } : {}),
          currentMessageText: baseInputText,
        }),
      );
    }
    const normalizedInput = toNonEmptyProviderInput(microthreadPrompt ?? baseInputText);
    // A chat imported from the person's computer goes on here: its earlier
    // conversation is on that computer (cached here when opened), not in events.
    const importedHistory =
      thread.source != null && input.carriesHistory !== true
        ? yield* Effect.promise(() => cachedImportedHistory(serverConfig.stateDir, thread.source!))
        : [];
    const contextMessages =
      input.carriesHistory === true || useBotMicrothread
        ? []
        : buildProviderContextMessages({
            messages: isUnoDispatcherThread(thread)
              ? yield* dispatcherHistory(thread)
              : [...importedHistory, ...thread.messages],
            currentMessageText: input.messageText,
            currentAttachments: normalizedAttachments,
            attachmentsNote,
          });
    const activeSession = yield* providerService
      .listSessions()
      .pipe(
        Effect.map((sessions) => sessions.find((session) => session.threadId === input.threadId)),
      );
    const sessionModelSwitch =
      activeSession === undefined
        ? "in-session"
        : activeSession.providerInstanceId === undefined
          ? yield* new ProviderAdapterRequestError({
              provider: providerErrorLabel(activeSession.provider),
              method: "thread.turn.start",
              detail: `Active provider session '${activeSession.threadId}' is missing a provider instance id.`,
            })
          : (yield* providerService.getCapabilities(activeSession.providerInstanceId))
              .sessionModelSwitch;
    const requestedModelSelection =
      input.modelSelection ?? threadModelSelections.get(input.threadId) ?? thread.modelSelection;
    const modelForTurn =
      sessionModelSwitch === "unsupported" && input.modelSelection === undefined
        ? activeSession?.model !== undefined
          ? {
              ...requestedModelSelection,
              model: activeSession.model,
            }
          : requestedModelSelection
        : input.modelSelection;

    return {
      threadId: input.threadId,
      ...(normalizedInput ? { input: normalizedInput } : {}),
      ...(normalizedAttachments.length > 0 ? { attachments: normalizedAttachments } : {}),
      ...(modelForTurn !== undefined ? { modelSelection: modelForTurn } : {}),
      ...(input.interactionMode !== undefined ? { interactionMode: input.interactionMode } : {}),
      ...(contextMessages.length > 0 ? { contextMessages } : {}),
    };
  });

  const maybeGenerateAndRenameWorktreeBranchForFirstTurn = Effect.fn(
    "maybeGenerateAndRenameWorktreeBranchForFirstTurn",
  )(function* (input: {
    readonly threadId: ThreadId;
    readonly branch: string | null;
    readonly worktreePath: string | null;
    readonly messageText: string;
    readonly attachments?: ReadonlyArray<ChatAttachment>;
  }) {
    if (!input.branch || !input.worktreePath) {
      return;
    }
    if (!isTemporaryWorktreeBranch(input.branch)) {
      return;
    }

    const oldBranch = input.branch;
    const cwd = input.worktreePath;
    const attachments = input.attachments ?? [];
    yield* Effect.gen(function* () {
      const thread = yield* resolveThread(input.threadId);
      const { settings } = resolveProjectSettings(
        yield* serverSettingsService.getSettings,
        thread?.projectId ?? null,
      );
      const naming = {
        mode: settings.branchNamingMode,
        prefix: settings.branchNamePrefix,
        instructions: settings.branchNameInstructions,
      };

      const generated = yield* textGeneration.generateBranchName({
        cwd,
        message: input.messageText,
        ...(attachments.length > 0 ? { attachments } : {}),
        modelSelection: settings.textGenerationModelSelection,
        policy: branchNamingPolicy(naming),
      });
      if (!generated) return;

      const targetBranch = formatGeneratedBranchName(generated.branch, naming);
      if (targetBranch === oldBranch) return;

      const renamed = yield* gitWorkflow.renameBranch({ cwd, oldBranch, newBranch: targetBranch });
      yield* orchestrationEngine.dispatch({
        type: "thread.meta.update",
        commandId: serverCommandId("worktree-branch-rename"),
        threadId: input.threadId,
        branch: renamed.branch,
        worktreePath: cwd,
      });
      yield* vcsStatusBroadcaster.refreshStatus(cwd).pipe(Effect.ignoreCause({ log: true }));
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("provider command reactor failed to generate or rename worktree branch", {
          threadId: input.threadId,
          cwd,
          oldBranch,
          cause: Cause.pretty(cause),
        }),
      ),
    );
  });

  const maybeGenerateThreadTitleForFirstTurn = Effect.fn("maybeGenerateThreadTitleForFirstTurn")(
    function* (input: {
      readonly threadId: ThreadId;
      readonly cwd: string;
      readonly messageText: string;
      readonly attachments?: ReadonlyArray<ChatAttachment>;
      readonly titleSeed?: string;
    }) {
      const attachments = input.attachments ?? [];
      yield* Effect.gen(function* () {
        const { textGenerationModelSelection: modelSelection } =
          yield* serverSettingsService.getSettings;

        const generated = yield* textGeneration.generateThreadTitle({
          cwd: input.cwd,
          message: input.messageText,
          ...(attachments.length > 0 ? { attachments } : {}),
          modelSelection,
        });
        if (!generated) return;

        const thread = yield* resolveThread(input.threadId);
        if (!thread) return;
        if (!canReplaceThreadTitle(thread.title, input.titleSeed)) {
          return;
        }

        yield* orchestrationEngine.dispatch({
          type: "thread.meta.update",
          commandId: serverCommandId("thread-title-rename"),
          threadId: input.threadId,
          title: generated.title,
        });
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("provider command reactor failed to generate or rename thread title", {
            threadId: input.threadId,
            cwd: input.cwd,
            cause: Cause.pretty(cause),
          }),
        ),
      );
    },
  );

  /** Hold a turn start until the folder is free; the same chat's next messages queue behind it. */
  const holdTurnStart = Effect.fn("holdTurnStart")(function* (event: TurnStartRequestedEvent) {
    if (parallelChats === undefined) return;
    const threadId = event.payload.threadId;
    const held = heldTurnStarts.get(threadId);
    if (held !== undefined) {
      held.events.push(event);
      return;
    }
    const events = [event];
    const watcher = yield* parallelChats.awaitFolderFree(threadId).pipe(
      Effect.andThen(
        Effect.suspend(() => {
          heldTurnStarts.delete(threadId);
          return Effect.forEach(events, (next) =>
            enqueueHeldTurnStart({ type: "parallel-chats.turn-start-retry", event: next }),
          );
        }),
      ),
      Effect.asVoid,
      Effect.forkIn(reactorScope),
    );
    heldTurnStarts.set(threadId, { events, watcher });
  });

  /** The person stopped a chat whose turn waits for the folder: it never starts. */
  const dropHeldTurnStarts = Effect.fn("dropHeldTurnStarts")(function* (threadId: ThreadId) {
    const held = heldTurnStarts.get(threadId);
    if (held === undefined) return false;
    heldTurnStarts.delete(threadId);
    yield* Fiber.interrupt(held.watcher);
    return true;
  });

  const processTurnStartRequested = Effect.fn("processTurnStartRequested")(function* (
    event: TurnStartRequestedEvent,
    options: { readonly retry?: boolean } = {},
  ) {
    // A held start comes back with a key already seen: it is the same request, asked again.
    const key = turnStartKeyForEvent(event);
    if ((yield* hasHandledTurnStartRecently(key)) && options.retry !== true) {
      return;
    }

    const requestedThread = yield* resolveThread(event.payload.threadId);
    if (!requestedThread) {
      return;
    }

    const message = requestedThread.messages.find((entry) => entry.id === event.payload.messageId);
    if (!message || message.role !== "user") {
      yield* appendProviderFailureActivity({
        threadId: event.payload.threadId,
        kind: "provider.turn.start.failed",
        summary: "Provider turn start failed",
        detail: `User message '${event.payload.messageId}' was not found for turn start request.`,
        turnId: null,
        createdAt: event.payload.createdAt,
      });
      return;
    }

    // Another chat works in the project folder: this one may move to its own
    // copy here, before its session starts (parallelChats/ParallelChats.ts).
    const parallelTurn =
      parallelChats === undefined
        ? { thread: requestedThread, agentNote: null }
        : yield* parallelChats.beforeTurn(requestedThread);
    if (parallelTurn.waitForFolder === true) {
      yield* holdTurnStart(event);
      return;
    }
    const thread = parallelTurn.thread;

    const isFirstUserMessageTurn =
      thread.messages.filter((entry) => entry.role === "user").length === 1;
    let titleAfterTurn: Effect.Effect<void> | undefined;
    const firstTurnProject = isFirstUserMessageTurn
      ? yield* resolveProject(thread.projectId)
      : null;
    const firstTurnCwd =
      resolveThreadWorkspaceCwd({
        thread,
        projects: firstTurnProject ? [firstTurnProject] : [],
      }) ?? process.cwd();
    if (
      isFirstUserMessageTurn &&
      (yield* firstTurnGenerationAllowed(event.payload.threadId, firstTurnCwd))
    ) {
      const generationCwd = firstTurnCwd;
      const generationInput = {
        messageText: message.text,
        ...(message.attachments !== undefined ? { attachments: message.attachments } : {}),
        ...(event.payload.titleSeed !== undefined ? { titleSeed: event.payload.titleSeed } : {}),
      };

      yield* maybeGenerateAndRenameWorktreeBranchForFirstTurn({
        threadId: event.payload.threadId,
        branch: thread.branch,
        worktreePath: thread.worktreePath,
        ...generationInput,
      }).pipe(Effect.forkScoped);

      if (
        canReplaceThreadTitle(thread.title, event.payload.titleSeed) &&
        // The pinned Uno chat is shown as "Uno" / "Main conversation" whatever
        // its title: a title call would be spent for nothing.
        thread.assistantRole !== "chat" &&
        !messageIsItsOwnTitle(message.text, message.attachments)
      ) {
        const generateTitle = maybeGenerateThreadTitleForFirstTurn({
          threadId: event.payload.threadId,
          cwd: generationCwd,
          ...generationInput,
        });
        if (isAssistantConversation(thread)) {
          // Not alongside the first answer: on a 2-vCPU box the title call
          // (another harness, another model request) competed with the turn
          // that the person is waiting for. It runs once the turn is over.
          titleAfterTurn = generateTitle;
        } else {
          yield* generateTitle.pipe(Effect.forkScoped);
        }
      }
    }

    const handleTurnStartFailure = (cause: Cause.Cause<unknown>) => {
      if (Cause.hasInterruptsOnly(cause)) {
        return Effect.void;
      }
      const detail = formatFailureDetail(cause);
      return setThreadSessionErrorOnTurnStartFailure({
        threadId: event.payload.threadId,
        detail,
        createdAt: event.payload.createdAt,
      }).pipe(
        Effect.flatMap(() =>
          appendProviderFailureActivity({
            threadId: event.payload.threadId,
            kind: "provider.turn.start.failed",
            summary: "Provider turn start failed",
            detail,
            turnId: null,
            createdAt: event.payload.createdAt,
          }),
        ),
        Effect.asVoid,
      );
    };

    const recoverTurnStartFailure = (cause: Cause.Cause<unknown>) =>
      handleTurnStartFailure(cause).pipe(
        Effect.catchCause((recoveryCause) =>
          Effect.logWarning("provider command reactor failed to recover turn start failure", {
            eventType: event.type,
            threadId: event.payload.threadId,
            cause: Cause.pretty(recoveryCause),
            originalCause: Cause.pretty(cause),
          }),
        ),
      );

    // A thread seeded by "Continue on <machine>" carries the old chat as a
    // user message that never ran. Fold it into the first real prompt so the
    // harness sees it; after that its own session history has the context.
    const pendingHandoffSeed = resolvePendingHandoffSeed({
      messages: thread.messages,
      currentMessageId: message.id,
    });
    // A message another thread's agent sent reaches the harness with a line
    // saying who it is from and how to answer (plan 22); the stored message
    // and the UI keep the clean text.
    const senderThreadId = message.sentByThreadId ?? null;
    const taskText = (yield* isFirstTaskOfAssistantChat(thread))
      ? withAssistantChatRule(message.text)
      : message.text;
    const envelopedText =
      senderThreadId === null
        ? taskText
        : agentMessageEnvelope({
            sender: (yield* resolveThread(senderThreadId)) ?? null,
            senderThreadId,
            recipientSpawnedByThreadId: thread.spawnedByThreadId,
            text: taskText,
          });
    const promptText =
      parallelTurn.agentNote === null
        ? envelopedText
        : `${envelopedText}\n\n${parallelTurn.agentNote}`;
    const agentSwitch = yield* agentSwitchForTurn({
      thread,
      modelSelection: event.payload.modelSelection,
      currentMessageId: message.id,
      promptText,
      attachments: message.attachments,
    });
    // A long Antigravity chat: a fresh session, or the notes back after a compaction.
    const carry =
      agentSwitch === null && pendingHandoffSeed === null
        ? yield* contextCarryForTurn(thread, message.id, promptText, message.attachments)
        : null;
    // A chat holding a stranger's text stays in Ask on any agent it moves to.
    if (agentSwitch?.narrowToAsk === true) {
      yield* orchestrationEngine.dispatch({
        type: "thread.runtime-mode.set",
        commandId: serverCommandId("agent-switch-ask"),
        threadId: thread.id,
        runtimeMode: "approval-required",
        createdAt: event.payload.createdAt,
      });
    }
    const sendTurnRequest = yield* buildSendTurnRequestForThread({
      threadId: event.payload.threadId,
      messageText: applyHandoffSeed(
        pendingHandoffSeed ?? agentSwitch?.seed ?? carry?.carry.text ?? null,
        promptText,
      ),
      ...(agentSwitch?.seed != null || carry?.plan.kind === "fresh-session"
        ? { carriesHistory: true }
        : {}),
      ...(message.attachments !== undefined ? { attachments: message.attachments } : {}),
      ...(event.payload.modelSelection !== undefined
        ? { modelSelection: event.payload.modelSelection }
        : {}),
      interactionMode: event.payload.interactionMode,
      createdAt: event.payload.createdAt,
    }).pipe(
      Effect.map(Option.some),
      Effect.catchCause((cause) => handleTurnStartFailure(cause).pipe(Effect.as(Option.none()))),
    );

    if (Option.isNone(sendTurnRequest)) {
      if (titleAfterTurn !== undefined) yield* titleAfterTurn.pipe(Effect.forkScoped);
      return;
    }

    if (carry !== null) {
      const command = contextCarryCommand(thread.id, carry);
      yield* orchestrationEngine.dispatch(command).pipe(Effect.ignoreCause({ log: true }));
    }
    // Once the new session is up: a start that failed moved nothing. The
    // daemon's clock, as `agentSwitchStillOwed` compares it with the replies.
    if (agentSwitch?.line != null) {
      const switchedAt = new Date().toISOString();
      yield* orchestrationEngine
        .dispatch({
          type: "thread.activity.append",
          commandId: serverCommandId("agent-switched"),
          threadId: thread.id,
          activity: {
            id: EventId.make(crypto.randomUUID()),
            tone: "info",
            kind: AGENT_SWITCH_ACTIVITY_KIND,
            summary: agentSwitchLine(agentSwitch.line),
            payload: agentSwitch.line,
            turnId: null,
            createdAt: switchedAt,
          },
          createdAt: switchedAt,
        })
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("provider command reactor couldn't note an agent switch", {
              threadId: thread.id,
              cause: Cause.pretty(cause),
            }),
          ),
        );
    }

    const inFlightKey = String(event.payload.threadId);
    turnsInFlight.set(inFlightKey, (turnsInFlight.get(inFlightKey) ?? 0) + 1);
    yield* providerService.sendTurn(sendTurnRequest.value).pipe(
      Effect.catchCause(recoverTurnStartFailure),
      Effect.ensuring(
        Effect.sync(() => {
          const left = (turnsInFlight.get(inFlightKey) ?? 1) - 1;
          if (left > 0) turnsInFlight.set(inFlightKey, left);
          else turnsInFlight.delete(inFlightKey);
        }),
      ),
      Effect.andThen(titleAfterTurn ?? Effect.void),
      Effect.forkScoped,
    );
  });

  /** The window of the model the turn runs on: the provider's word, else known by its id. */
  const contextWindowOf = (selection: ModelSelection) =>
    providerRegistry === undefined
      ? Effect.succeed(knownContextWindow(selection.model))
      : providerRegistry.getProviders.pipe(
          Effect.map(
            (providers) =>
              providers
                .find((provider) => provider.instanceId === selection.instanceId)
                ?.models.find((model) => model.slug === selection.model)?.capabilities?.metadata
                ?.contextLength ?? knownContextWindow(selection.model),
          ),
        );

  /** The name the person knows the agent by. */
  const agentName = (instanceId: ProviderInstanceId) =>
    providerService.getInstanceInfo(instanceId).pipe(
      Effect.map((info) => ({
        driverKind: info.driverKind as string,
        name: info.displayName ?? PROVIDER_DISPLAY_NAMES[info.driverKind] ?? instanceId,
      })),
      Effect.orElseSucceed(() => ({ driverKind: null, name: String(instanceId) })),
    );

  /**
   * The chat moves to an agent or account that can't resume its session: what
   * it says in the new session's first prompt, and the line for the feed. Null
   * for a turn that stays put. A turn after a first one that never finished
   * (agentSwitchStillOwed) carries the history again, without a second line.
   */
  const agentSwitchForTurn = (input: {
    readonly thread: OrchestrationThread;
    readonly modelSelection: ModelSelection | undefined;
    readonly currentMessageId: string;
    readonly promptText: string;
    readonly attachments: ReadonlyArray<ChatAttachment> | undefined;
  }) =>
    Effect.gen(function* () {
      const { thread } = input;
      // Assistants have their own carry-over (hermesHandoff.ts).
      if (isAssistantConversation(thread)) return null;
      const previous = thread.session?.providerInstanceId;
      if (previous === undefined) return null;
      const live =
        input.modelSelection === undefined &&
        (yield* providerService.listSessions()).some((session) => session.threadId === thread.id);
      const selection = input.modelSelection ?? thread.modelSelection;
      const next = live ? previous : selection.instanceId;
      const moved = next !== previous && (yield* leavesSession(previous, next));
      if (!moved && !agentSwitchStillOwed(thread)) return null;

      // Once the session already moved, it is the one before that who left.
      const owedFrom = moved ? null : latestAgentSwitch(thread.activities)?.fromInstanceId;
      const from = yield* agentName(owedFrom ? ProviderInstanceId.make(owedFrom) : previous);
      const to = yield* agentName(next);
      const holdsOutsideText = thread.messages.some(messageHoldsOutsideText);
      const seed = buildAgentSwitchSeed({
        threadId: thread.id,
        thread,
        currentMessageId: input.currentMessageId,
        fromAgent: from.driverKind === to.driverKind ? null : from.name,
        budget: handoffHistoryBudget({
          tokenCap: handoffCap,
          userText: input.promptText,
          attachments: input.attachments,
          contextWindow: yield* contextWindowOf(selection),
        }),
        holdsOutsideText,
        taskNotes: yield* Effect.promise(() =>
          readTaskNotes(taskNotePath(serverConfig.stateDir, thread.id)),
        ),
      });
      if (!moved) return { seed: seed?.text ?? null, line: null, narrowToAsk: false };
      const message = thread.messages.find((entry) => entry.id === input.currentMessageId);
      return {
        seed: seed?.text ?? null,
        narrowToAsk: holdsOutsideText && thread.runtimeMode !== "approval-required",
        line: {
          to: to.name,
          toInstanceId: next,
          fromInstanceId: previous,
          carried: seed?.carried ?? 0,
          total: seed?.total ?? 0,
          turnCount: thread.checkpoints.reduce(
            (count, checkpoint) => Math.max(count, checkpoint.checkpointTurnCount),
            0,
          ),
          // "Continue with <account>" says it in its own note.
          ...(message?.text === `${UNO_WORK_NOTE_PREFIX}${ACCOUNT_SWITCH_NOTE_BODY}`
            ? { silent: true }
            : {}),
        } satisfies AgentSwitchActivityPayload,
      };
    }).pipe(Effect.orElseSucceed(() => null));

  /** See contextCarry.ts: only Antigravity chats, never a bot's (microthreads). */
  const contextCarryForTurn = (
    thread: OrchestrationThread,
    currentMessageId: string,
    userText: string,
    attachments: ReadonlyArray<ChatAttachment> | undefined,
  ) =>
    Effect.gen(function* () {
      const instance = thread.session?.providerInstanceId;
      if (isAssistantConversation(thread) || instance == null) return null;
      if ((yield* agentName(instance)).driverKind !== "antigravity") return null;
      const contextWindow = yield* contextWindowOf(thread.modelSelection);
      const budgetTokens = handoffHistoryBudget({ userText, attachments, contextWindow });
      const { stateDir } = serverConfig;
      const prepared = yield* Effect.promise(() =>
        prepareContextCarry({ thread, currentMessageId, stateDir, budgetTokens, env: process.env }),
      );
      if (prepared?.plan.kind === "fresh-session") {
        yield* providerService.stopSession({ threadId: thread.id, forgetResume: true });
        sessionStartSelections.delete(thread.id);
      }
      return prepared;
    }).pipe(Effect.orElseSucceed(() => null));

  /**
   * Start an assistant chat's harness before its message arrives (see
   * ProviderCommandReactorShape.prewarmSession). Same path as a turn start —
   * `ensureSessionForThread` — so the message that follows finds a session
   * with the selection, cwd and runtime mode it would have started itself
   * and reuses it.
   */
  const processSessionPrewarm = Effect.fn("processSessionPrewarm")(function* (
    request: SessionPrewarmRequest,
  ) {
    const thread = yield* resolveThread(request.threadId);
    if (!thread || !isAssistantConversation(thread)) {
      return "skipped" as const;
    }
    if (
      (turnsInFlight.get(String(thread.id)) ?? 0) > 0 ||
      thread.session?.activeTurnId != null ||
      thread.session?.status === "running" ||
      thread.session?.status === "starting"
    ) {
      return "busy" as const;
    }
    const live = (yield* providerService.listSessions()).some(
      (session) => session.threadId === thread.id,
    );
    if (live && !request.restart) {
      return "already-running" as const;
    }
    if (live) {
      yield* Effect.logInfo("assistant chat: restarting the idle harness session ahead of use", {
        threadId: thread.id,
      });
      yield* providerService.stopSession({ threadId: thread.id });
      sessionStartSelections.delete(thread.id);
    }
    const startedAt = Date.now();
    yield* ensureSessionForThread(thread.id, new Date().toISOString());
    yield* Effect.logInfo("assistant chat: harness session prewarmed", {
      threadId: thread.id,
      restart: live,
      durationMs: Date.now() - startedAt,
    });
    return "started" as const;
  });

  const runSessionPrewarm = (request: SessionPrewarmRequest) =>
    processSessionPrewarm(request).pipe(
      // The worker is serial: a prewarm that never ends holds every chat's
      // turn start on the machine (0.0.93: an ACP session/load that never
      // returned). A slow start gives up; the next message starts the harness.
      Effect.timeout(SESSION_PREWARM_TIMEOUT),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause)
          : Effect.logWarning("assistant chat: harness prewarm failed", {
              threadId: request.threadId,
              cause: Cause.pretty(cause),
            }).pipe(Effect.as("failed" as const)),
      ),
      Effect.onExit((exit) =>
        Deferred.succeed(request.outcome, exit._tag === "Success" ? exit.value : "failed"),
      ),
      Effect.asVoid,
      Effect.catchCause(() => Effect.void),
    );

  const processTurnInterruptRequested = Effect.fn("processTurnInterruptRequested")(function* (
    event: Extract<ProviderIntentEvent, { type: "thread.turn-interrupt-requested" }>,
  ) {
    const thread = yield* resolveThread(event.payload.threadId);
    if (!thread) {
      return;
    }
    if (yield* dropHeldTurnStarts(thread.id)) {
      // Nothing ran yet: the chat only has to stop reading as busy.
      const now = event.payload.createdAt;
      yield* setThreadSession({
        threadId: thread.id,
        session: {
          threadId: thread.id,
          status: thread.session?.status ?? "stopped",
          providerName: thread.session?.providerName ?? null,
          ...(thread.session?.providerInstanceId !== undefined
            ? { providerInstanceId: thread.session.providerInstanceId }
            : {}),
          runtimeMode: thread.session?.runtimeMode ?? DEFAULT_RUNTIME_MODE,
          activeTurnId: null,
          lastError: thread.session?.lastError ?? null,
          lastErrorClass: thread.session?.lastErrorClass ?? null,
          updatedAt: now,
        },
        createdAt: now,
      });
      return;
    }
    const hasSession = thread.session && thread.session.status !== "stopped";
    if (!hasSession) {
      return yield* appendProviderFailureActivity({
        threadId: event.payload.threadId,
        kind: "provider.turn.interrupt.failed",
        summary: "Provider turn interrupt failed",
        detail: "No active provider session is bound to this thread.",
        turnId: event.payload.turnId ?? null,
        createdAt: event.payload.createdAt,
      });
    }

    const activeTurnId = event.payload.turnId ?? thread.session?.activeTurnId ?? null;
    yield* setThreadSession({
      threadId: thread.id,
      session: {
        ...thread.session,
        status: "ready",
        activeTurnId: null,
        updatedAt: event.payload.createdAt,
      },
      createdAt: event.payload.createdAt,
    });

    // Orchestration turn ids are not provider turn ids, so interrupt by session.
    yield* providerService
      .interruptTurn({
        threadId: event.payload.threadId,
        ...(activeTurnId !== null ? { turnId: activeTurnId } : {}),
      })
      .pipe(
        Effect.catchCause((cause) =>
          appendProviderFailureActivity({
            threadId: event.payload.threadId,
            kind: "provider.turn.interrupt.failed",
            summary: "Provider turn interrupt failed",
            detail: Cause.pretty(cause),
            turnId: activeTurnId,
            createdAt: event.payload.createdAt,
          }),
        ),
        Effect.forkScoped,
      );
  });

  const processApprovalResponseRequested = Effect.fn("processApprovalResponseRequested")(function* (
    event: Extract<ProviderIntentEvent, { type: "thread.approval-response-requested" }>,
  ) {
    const thread = yield* resolveThread(event.payload.threadId);
    if (!thread) {
      return;
    }
    const hasSession = thread.session && thread.session.status !== "stopped";
    if (!hasSession) {
      return yield* appendProviderFailureActivity({
        threadId: event.payload.threadId,
        kind: "provider.approval.respond.failed",
        summary: "Provider approval response failed",
        detail: "No active provider session is bound to this thread.",
        turnId: null,
        createdAt: event.payload.createdAt,
        requestId: event.payload.requestId,
      });
    }

    yield* providerService
      .respondToRequest({
        threadId: event.payload.threadId,
        requestId: event.payload.requestId,
        decision: event.payload.decision,
      })
      .pipe(
        Effect.catchCause((cause) =>
          appendProviderFailureActivity({
            threadId: event.payload.threadId,
            kind: "provider.approval.respond.failed",
            summary: "Provider approval response failed",
            detail: isUnknownPendingApprovalRequestError(cause)
              ? stalePendingRequestDetail("approval", event.payload.requestId)
              : Cause.pretty(cause),
            turnId: null,
            createdAt: event.payload.createdAt,
            requestId: event.payload.requestId,
          }),
        ),
      );
  });

  const processUserInputResponseRequested = Effect.fn("processUserInputResponseRequested")(
    function* (
      event: Extract<ProviderIntentEvent, { type: "thread.user-input-response-requested" }>,
    ) {
      const thread = yield* resolveThread(event.payload.threadId);
      if (!thread) {
        return;
      }
      // An assistant's `ask_user` card (Hermes asks no questions itself): the
      // daemon resolves it and hands the answer to the conversation as the
      // person's next message — the provider never knew the request.
      if (isAskCardRequest(event.payload.requestId)) {
        const question = findAskCardQuestion(thread.activities, event.payload.requestId);
        if (question === null) return;
        const createdAt = event.payload.createdAt;
        yield* orchestrationEngine.dispatch({
          type: "thread.activity.append",
          commandId: serverCommandId("ask-card-resolved"),
          threadId: event.payload.threadId,
          activity: {
            id: EventId.make(crypto.randomUUID()),
            tone: "info",
            kind: "user-input.resolved",
            summary: "Answered",
            payload: { requestId: event.payload.requestId, answers: event.payload.answers },
            turnId: null,
            createdAt,
          },
          createdAt,
        });
        yield* orchestrationEngine.dispatch({
          type: "thread.turn.start",
          commandId: serverCommandId("ask-card-answer"),
          threadId: event.payload.threadId,
          message: {
            messageId: MessageId.make(crypto.randomUUID()),
            role: "user",
            text: askCardAnswerText(question, event.payload.answers),
            attachments: [],
          },
          runtimeMode: thread.runtimeMode,
          interactionMode: thread.interactionMode,
          createdAt,
        });
        return;
      }
      const hasSession = thread.session && thread.session.status !== "stopped";
      if (!hasSession) {
        return yield* appendProviderFailureActivity({
          threadId: event.payload.threadId,
          kind: "provider.user-input.respond.failed",
          summary: "Provider user input response failed",
          detail: "No active provider session is bound to this thread.",
          turnId: null,
          createdAt: event.payload.createdAt,
          requestId: event.payload.requestId,
        });
      }

      yield* providerService
        .respondToUserInput({
          threadId: event.payload.threadId,
          requestId: event.payload.requestId,
          answers: event.payload.answers,
        })
        .pipe(
          Effect.catchCause((cause) =>
            appendProviderFailureActivity({
              threadId: event.payload.threadId,
              kind: "provider.user-input.respond.failed",
              summary: "Provider user input response failed",
              detail: isUnknownPendingUserInputRequestError(cause)
                ? stalePendingRequestDetail("user-input", event.payload.requestId)
                : Cause.pretty(cause),
              turnId: null,
              createdAt: event.payload.createdAt,
              requestId: event.payload.requestId,
            }),
          ),
        );
    },
  );

  const processSessionStopRequested = Effect.fn("processSessionStopRequested")(function* (
    event: Extract<ProviderIntentEvent, { type: "thread.session-stop-requested" }>,
  ) {
    const thread = yield* resolveThread(event.payload.threadId);
    if (!thread) {
      return;
    }

    yield* dropHeldTurnStarts(thread.id);
    const now = event.payload.createdAt;
    if (thread.session && thread.session.status !== "stopped") {
      yield* providerService.stopSession({ threadId: thread.id });
    }

    yield* setThreadSession({
      threadId: thread.id,
      session: {
        threadId: thread.id,
        status: "stopped",
        providerName: thread.session?.providerName ?? null,
        ...(thread.session?.providerInstanceId !== undefined
          ? { providerInstanceId: thread.session.providerInstanceId }
          : {}),
        runtimeMode: thread.session?.runtimeMode ?? DEFAULT_RUNTIME_MODE,
        activeTurnId: null,
        lastError: thread.session?.lastError ?? null,
        lastErrorClass: thread.session?.lastErrorClass ?? null,
        updatedAt: now,
      },
      createdAt: now,
    });
  });

  const processDomainEvent = Effect.fn("processDomainEvent")(function* (
    event: ProviderIntentEvent,
  ) {
    yield* Effect.annotateCurrentSpan({
      "orchestration.event_type": event.type,
      "orchestration.thread_id": event.payload.threadId,
      ...(event.commandId ? { "orchestration.command_id": event.commandId } : {}),
    });
    yield* increment(orchestrationEventsProcessedTotal, {
      eventType: event.type,
    });
    switch (event.type) {
      case "thread.runtime-mode-set": {
        const thread = yield* resolveThread(event.payload.threadId);
        if (!thread?.session || thread.session.status === "stopped") {
          return;
        }
        const cachedModelSelection = threadModelSelections.get(event.payload.threadId);
        yield* ensureSessionForThread(
          event.payload.threadId,
          event.occurredAt,
          cachedModelSelection !== undefined ? { modelSelection: cachedModelSelection } : {},
        );
        return;
      }
      case "thread.turn-start-requested":
        yield* processTurnStartRequested(event);
        return;
      case "thread.turn-interrupt-requested":
        yield* processTurnInterruptRequested(event);
        return;
      case "thread.approval-response-requested":
        yield* processApprovalResponseRequested(event);
        return;
      case "thread.user-input-response-requested":
        yield* processUserInputResponseRequested(event);
        return;
      case "thread.session-stop-requested":
        yield* processSessionStopRequested(event);
        return;
    }
  });

  const processDomainEventSafely = (event: ProviderIntentEvent) =>
    processDomainEvent(event).pipe(
      Effect.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) {
          return Effect.failCause(cause);
        }
        return Effect.logWarning("provider command reactor failed to process event", {
          eventType: event.type,
          cause: Cause.pretty(cause),
        });
      }),
    );

  const worker = yield* makeDrainableWorker((item: ReactorWorkItem) =>
    item.type === "assistant.session-prewarm"
      ? runSessionPrewarm(item)
      : item.type === "parallel-chats.turn-start-retry"
        ? processTurnStartRequested(item.event, { retry: true }).pipe(
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.failCause(cause)
                : Effect.logWarning("provider command reactor failed to start a held turn", {
                    threadId: item.event.payload.threadId,
                    cause: Cause.pretty(cause),
                  }),
            ),
          )
        : processDomainEventSafely(item),
  );
  enqueueHeldTurnStart = (item) => worker.enqueue(item);

  const prewarmSession: NonNullable<ProviderCommandReactorShape["prewarmSession"]> = (
    threadId,
    options,
  ) =>
    Effect.gen(function* () {
      const outcome = yield* Deferred.make<ProviderSessionPrewarmOutcome>();
      yield* worker.enqueue({
        type: "assistant.session-prewarm",
        threadId,
        restart: options?.restart === true,
        outcome,
      });
      return yield* Deferred.await(outcome);
    });

  const start: ProviderCommandReactorShape["start"] = Effect.fn("start")(function* () {
    const processEvent = Effect.fn("processEvent")(function* (event: OrchestrationEvent) {
      if (
        event.type === "thread.runtime-mode-set" ||
        event.type === "thread.turn-start-requested" ||
        event.type === "thread.turn-interrupt-requested" ||
        event.type === "thread.approval-response-requested" ||
        event.type === "thread.user-input-response-requested" ||
        event.type === "thread.session-stop-requested"
      ) {
        return yield* worker.enqueue(event);
      }
    });

    yield* Effect.forkScoped(
      Stream.runForEach(orchestrationEngine.streamDomainEvents, processEvent),
    );
  });

  return {
    start,
    drain: worker.drain,
    prewarmSession,
  } satisfies ProviderCommandReactorShape;
});

export const ProviderCommandReactorLive = Layer.effect(ProviderCommandReactor, make);
