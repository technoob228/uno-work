/**
 * Bridge between Uno Work 2.0 cloud bots and handed 1.x threads (Contract B).
 *
 * Outbound (daemon → console → uno-fluid-bot):
 * - `POST /api/v1/work/bots/{botId}/thread-events` with redacted `BotThreadEvent`.
 *
 * Inbound (uno-fluid-bot → console → daemon):
 * - Cloud box: `POST /api/manager/bot-handed/:threadId/reply` (owner session).
 * - Personal Mac (no open ports): daemon polls
 *   `GET /api/v1/work/bots/threads/pending-replies` (or on-demand via
 *   `POST /api/manager/bot-handed/pull`) and applies each reply through the
 *   exact same `makeBotHandedHost` invariants.
 *
 * Security invariants enforced here:
 * 1. `thread.handler?.kind === "bot" && thread.handler.botId === req.bot_id`
 *    (else 403 `not_thread_handler`).
 * 2. `!thread.handler.pausedByHuman` (else 409 `paused_by_human`, except `release`).
 * 3. `agentsClosedAt === null` for write actions (else 403 `agents_closed`).
 * 4. `drain_and_close` rejects `send_message` (409 `drain_mode_no_new_turns`)
 *    while allowing `release`.
 * 5. System approvals (`pendingApprovals`) are NEVER answered by a bot
 *    (403 `approval_human_only`). `answer_user_input` only answers a matching
 *    unresolved text `user-input.requested` activity when no approval is pending.
 *
 * @module remoteComputers/botHandedHttp
 */
import * as crypto from "node:crypto";

import {
  ApprovalRequestId,
  BotHandedReplyRequest,
  CommandId,
  MessageId,
  ThreadId,
  type BotThreadApprovalRequest,
  type BotThreadEvent,
  type BotThreadEventType,
  type BotStandingChat,
  type BotThreadLimit,
  type BotThreadResolvedRequest,
  type BotThreadUserInputQuestion,
  type BotThreadUserInputRequest,
  type ManagerPendingApprovalSummary,
  type OrchestrationThreadActivity,
  type ServerProvider,
  type ThreadHandlerBotMode,
} from "@t3tools/contracts";
import { Data, Effect, Option, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/unstable/http";

import { deriveAgentThreadStatus } from "../agentThreads/logic.ts";
import { isAskCardRequest } from "../assistants/askCards.ts";
import { ServerEnvironment } from "../environment/Services/ServerEnvironment.ts";
import { authenticateOwnerSession, respondToAuthError } from "../manager/http.ts";
import { redactOnboardingText } from "../onboarding/secretRedactor.ts";
import { systemCommandOrigin } from "../orchestration/commandOrigin.ts";
import {
  OrchestrationEngineService,
  type OrchestrationEngineShape,
} from "../orchestration/Services/OrchestrationEngine.ts";
import {
  ProjectionSnapshotQuery,
  type ProjectionSnapshotQueryShape,
} from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { ProviderRegistry } from "../provider/Services/ProviderRegistry.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { parseSettingsBoxId } from "../unoBoxIdentity.ts";
import { controlPlaneBaseUrl } from "../workspaceRegistry/unoCloudParse.ts";
import { accountWideKeyFor } from "../workspaceRegistry/unoComputer.ts";
import { moveAsked, moveChat } from "./botChatMove.ts";

export const BOT_HANDED_PATH = "/api/manager/bot-handed";
export const BOT_HANDED_MAX_TEXT_CHARS = 32_000;
export const BOT_EVENT_LAST_ASSISTANT_MAX_CHARS = 4_000;
export const BOT_EVENT_SUMMARY_MAX_CHARS = 600;
export const BOT_EVENT_ERROR_MAX_CHARS = 1_000;
export const BOT_EVENT_REQUEST_MAX_CHARS = 4_000;
export const BOT_EVENT_TIMEOUT_MS = 10_000;
const BOT_EVENT_MAX_STANDS = 20;
export const BOT_PULL_EVERY_MS = 3_000;
export const BOT_PULL_PAUSED_EVERY_MS = 15_000;
/** `reason` of a release: the bot has told the person how the work ended, nobody has asked for the chat. */
export const BOT_FINISHED = "finished";

export type BotHandedFetchLike = (input: string, init?: RequestInit) => Promise<Response>;

class BotHandedHttpError extends Data.TaggedError("BotHandedHttpError")<{
  readonly message: string;
}> {}

export interface BotHandedReplyResult {
  readonly status: number;
  readonly body: unknown;
}

export interface BotPendingReplyItem {
  readonly reply_id?: string | undefined;
  readonly bot_id?: string | undefined;
  readonly thread_id: string;
  readonly request: BotHandedReplyRequest;
  readonly created_at?: string | undefined;
}

const fail = (status: number, error: string, message: string): BotHandedReplyResult => ({
  status,
  body: { ok: false, error, message },
});

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const redactAndClip = (raw: string | null | undefined, maxChars: number): string | undefined => {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return undefined;
  const redacted = redactOnboardingText(trimmed).text;
  return redacted.length <= maxChars ? redacted : `${redacted.slice(0, maxChars - 1).trimEnd()}…`;
};

const requestIdOfPayload = (payload: unknown): string | null => {
  const rec = asRecord(payload);
  if (rec === null) return null;
  const raw = rec["requestId"] ?? rec["request_id"];
  return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : null;
};

type RequestActivity = Pick<OrchestrationThreadActivity, "kind" | "summary" | "payload">;

const REQUEST_KINDS = {
  approval: {
    asked: "approval.requested",
    answered: "approval.resolved",
    failed: "provider.approval.respond.failed",
  },
  question: {
    asked: "user-input.requested",
    answered: "user-input.resolved",
    failed: "provider.user-input.respond.failed",
  },
} as const;

/** The answer had nowhere to go: the agent that asked is gone, and so is what it asked. */
const AGENT_GONE = /(?:stale|unknown) pending|no active provider session/i;

function openRequests<A extends RequestActivity>(
  activities: ReadonlyArray<A>,
  kind: keyof typeof REQUEST_KINDS,
): ReadonlyArray<A> {
  const { asked, answered, failed } = REQUEST_KINDS[kind];
  const over = new Set<string>();
  for (const activity of activities) {
    if (activity.kind !== answered && activity.kind !== failed) continue;
    const id = requestIdOfPayload(activity.payload);
    if (id === null) continue;
    const detail = asRecord(activity.payload)?.["detail"];
    if (activity.kind === answered || AGENT_GONE.test(typeof detail === "string" ? detail : "")) {
      over.add(id);
    }
  }
  return activities.filter((activity) => {
    if (activity.kind !== asked) return false;
    const id = requestIdOfPayload(activity.payload);
    return id === null || !over.has(id);
  });
}

/**
 * Unresolved `user-input.requested` activities (oldest-to-newest order).
 */
export const activeUserInputActivities = <A extends RequestActivity>(
  activities: ReadonlyArray<A>,
): ReadonlyArray<A> => openRequests(activities, "question");

/**
 * Unresolved `approval.requested` activities.
 */
export const activeApprovalActivities = <A extends RequestActivity>(
  activities: ReadonlyArray<A>,
): ReadonlyArray<A> => openRequests(activities, "approval");

/**
 * Open requests nobody waits for any more: a restart took the agent that asked
 * (`agentSince`: when the one that lives now was started, null when there is
 * none). A question card of the daemon itself outlives a restart.
 */
export function lostRequests(
  activities: ReadonlyArray<RequestActivity & { readonly createdAt: string }>,
  agentSince: string | null,
): ReadonlyArray<{ readonly requestId: string; readonly kind: keyof typeof REQUEST_KINDS }> {
  return (["approval", "question"] as const).flatMap((kind) =>
    openRequests(activities, kind).flatMap((activity) => {
      const requestId = requestIdOfPayload(activity.payload);
      if (requestId === null || isAskCardRequest(requestId)) return [];
      return agentSince === null || activity.createdAt < agentSince ? [{ requestId, kind }] : [];
    }),
  );
}

// ── Several questions in one request ────────────────────────────────────
// The bot puts them to the person one card at a time, and the chat's agent
// gets all the answers together. Kept in memory: after a restart of the daemon
// the agent's request is gone too.

const PARTIAL_ANSWERS_CAP = 200;
const partialAnswers = new Map<string, Readonly<Record<string, unknown>>>();
/** Chats whose next question waits to be asked: the push loop looks at them at once. */
const askNextThreads = new Set<string>();

export const answeredSoFar = (requestId: string): number =>
  Object.keys(partialAnswers.get(requestId) ?? {}).length;

export function takeAskNextThreads(): ReadonlyArray<string> {
  if (askNextThreads.size === 0) return [];
  const threads = [...askNextThreads];
  askNextThreads.clear();
  return threads;
}

// ── A chat that could not be moved to another subscription ─────────────
// On a Mac the bot hears of it with the next look at the chat (botEvents.ts).

const UNMOVED_CAP = 200;
/** By chat: the step it stood at then. */
const unmoved = new Map<string, string | null>();

export const couldNotMove = (threadId: string, turnId: string | null): boolean =>
  unmoved.has(threadId) && unmoved.get(threadId) === turnId;

const noteUnmoved = (threadId: string, turnId: string | null) => {
  unmoved.delete(threadId);
  unmoved.set(threadId, turnId);
  askNextThreads.add(threadId);
  if (unmoved.size <= UNMOVED_CAP) return;
  const oldest = unmoved.keys().next().value;
  if (oldest !== undefined) unmoved.delete(oldest);
};

const keepPartialAnswers = (requestId: string, answers: Readonly<Record<string, unknown>>) => {
  partialAnswers.delete(requestId);
  partialAnswers.set(requestId, answers);
  if (partialAnswers.size <= PARTIAL_ANSWERS_CAP) return;
  const oldest = partialAnswers.keys().next().value;
  if (oldest !== undefined) partialAnswers.delete(oldest);
};

function parseUserInputQuestions(payload: unknown): ReadonlyArray<BotThreadUserInputQuestion> {
  const rec = asRecord(payload);
  const rawQuestions = Array.isArray(rec?.["questions"]) ? rec["questions"] : [];
  const questions: Array<BotThreadUserInputQuestion> = [];
  for (let index = 0; index < rawQuestions.length; index += 1) {
    const q = asRecord(rawQuestions[index]);
    if (q === null) continue;
    const id =
      typeof q["id"] === "string" && q["id"].trim().length > 0 ? q["id"].trim() : `q${index + 1}`;
    const rawPrompt =
      typeof q["question"] === "string"
        ? q["question"]
        : typeof q["prompt"] === "string"
          ? q["prompt"]
          : typeof q["header"] === "string"
            ? q["header"]
            : "";
    const prompt = redactAndClip(rawPrompt, BOT_EVENT_SUMMARY_MAX_CHARS) ?? "";
    const rawOptions = Array.isArray(q["options"]) ? q["options"] : [];
    const options = rawOptions
      .map((opt) => {
        if (typeof opt === "string") return redactAndClip(opt, 200);
        const optRec = asRecord(opt);
        if (optRec === null) return undefined;
        const label = typeof optRec["label"] === "string" ? optRec["label"] : "";
        return redactAndClip(label, 200);
      })
      .filter((value): value is string => value !== undefined && value.length > 0);
    questions.push({
      id,
      prompt,
      ...(options.length > 0 ? { options } : {}),
    });
  }
  return questions;
}

/** Extract the latest pending text user-input request (redacted) for `BotThreadEvent`. */
export function extractPendingUserInputRequest(
  activities: ReadonlyArray<Pick<OrchestrationThreadActivity, "kind" | "summary" | "payload">>,
): BotThreadUserInputRequest | undefined {
  const latest = activeUserInputActivities(activities).at(-1);
  if (latest === undefined) return undefined;
  const requestId = requestIdOfPayload(latest.payload);
  if (requestId === null) return undefined;
  const answered = partialAnswers.get(requestId) ?? {};
  const questions = parseUserInputQuestions(latest.payload).filter(
    (question) => !(question.id in answered),
  );
  return {
    request_id: requestId,
    questions:
      questions.length > 0
        ? questions
        : [
            {
              id: "question",
              prompt: redactAndClip(latest.summary, BOT_EVENT_SUMMARY_MAX_CHARS) ?? "Input needed",
            },
          ],
  };
}

/** Extract the latest pending approval request (redacted) for `BotThreadEvent`. */
export function extractPendingApprovalRequest(
  activities: ReadonlyArray<Pick<OrchestrationThreadActivity, "kind" | "summary" | "payload">>,
  pendingApprovals: ReadonlyArray<ManagerPendingApprovalSummary>,
): BotThreadApprovalRequest | undefined {
  const latest = activeApprovalActivities(activities).at(-1);
  if (latest !== undefined) {
    const requestId = requestIdOfPayload(latest.payload) ?? pendingApprovals[0]?.requestId;
    if (requestId) {
      const rec = asRecord(latest.payload);
      const detail = typeof rec?.["detail"] === "string" ? rec["detail"] : "";
      const summaryText =
        detail.trim().length > 0 ? `${latest.summary}: ${detail}` : latest.summary;
      const toolNameRaw =
        typeof rec?.["toolName"] === "string"
          ? rec["toolName"]
          : typeof rec?.["tool_name"] === "string"
            ? rec["tool_name"]
            : typeof rec?.["requestKind"] === "string"
              ? rec["requestKind"]
              : undefined;
      const kind = typeof rec?.["requestKind"] === "string" ? rec["requestKind"] : undefined;
      const whole = typeof rec?.["wholeDetail"] === "string" ? rec["wholeDetail"] : detail;
      const exactly = redactAndClip(whole, BOT_EVENT_REQUEST_MAX_CHARS);
      return {
        request_id: requestId,
        summary: redactAndClip(summaryText, BOT_EVENT_SUMMARY_MAX_CHARS) ?? "Approval required",
        ...(toolNameRaw ? { tool_name: toolNameRaw.slice(0, 120) } : {}),
        ...(kind !== undefined ? { kind: kind.slice(0, 40) } : {}),
        ...(exactly !== undefined ? { detail: exactly } : {}),
      };
    }
  }
  const fallback = pendingApprovals[0];
  if (fallback === undefined) return undefined;
  return {
    request_id: fallback.requestId,
    summary: "Approval required",
  };
}

/** How a request the bot was told of ended; null while it still waits. */
export function resolvedRequestOf(
  activities: ReadonlyArray<Pick<OrchestrationThreadActivity, "kind" | "summary" | "payload">>,
  requestId: string,
  kind: BotThreadResolvedRequest["kind"],
): BotThreadResolvedRequest | null {
  const waiting =
    kind === "approval"
      ? activeApprovalActivities(activities)
      : activeUserInputActivities(activities);
  if (waiting.some((activity) => requestIdOfPayload(activity.payload) === requestId)) return null;
  const answer = activities.findLast(
    (activity) =>
      activity.kind === (kind === "approval" ? "approval.resolved" : "user-input.resolved") &&
      requestIdOfPayload(activity.payload) === requestId,
  );
  // "cancel": the step was stopped, nobody answered the request itself.
  const decision = kind === "approval" ? asRecord(answer?.payload)?.["decision"] : undefined;
  return {
    request_id: requestId,
    kind,
    ...(typeof decision === "string" && decision !== "cancel"
      ? { decision: decision.slice(0, 40) }
      : {}),
  };
}

export interface BuildBotThreadEventInput {
  readonly eventType: BotThreadEventType;
  readonly botId: string;
  readonly threadId: string;
  readonly mode: ThreadHandlerBotMode;
  readonly attachedTaskId?: string | null | undefined;
  readonly computerId?: string | undefined;
  readonly boxId?: number | null | undefined;
  readonly title?: string | null | undefined;
  readonly projectName?: string | null | undefined;
  readonly summary?: string | null | undefined;
  readonly lastAssistantText?: string | null | undefined;
  readonly userInputRequest?: BotThreadUserInputRequest | undefined;
  readonly approvalRequest?: BotThreadApprovalRequest | undefined;
  readonly resolvedRequest?: BotThreadResolvedRequest | undefined;
  readonly resumeAt?: string | undefined;
  readonly limit?: BotThreadLimit | undefined;
  readonly needsPerson?: string | undefined;
  readonly workGoesOn?: boolean | undefined;
  readonly stands?: ReadonlyArray<BotStandingChat> | undefined;
  readonly errorMessage?: string | null | undefined;
  readonly turnCount?: number | undefined;
  readonly timestamp?: string | undefined;
  readonly eventId?: string | undefined;
}

/** Build a Contract B `BotThreadEvent` with all free-text fields redacted and bounded. */
export function buildBotThreadEvent(input: BuildBotThreadEventInput): BotThreadEvent {
  const title = redactAndClip(input.title, 200);
  const projectName = redactAndClip(input.projectName, 200);
  const lastAssistantText = redactAndClip(
    input.lastAssistantText,
    BOT_EVENT_LAST_ASSISTANT_MAX_CHARS,
  );
  const summary =
    redactAndClip(input.summary, BOT_EVENT_SUMMARY_MAX_CHARS) ??
    (lastAssistantText !== undefined
      ? redactAndClip(lastAssistantText, BOT_EVENT_SUMMARY_MAX_CHARS)
      : undefined);
  const errorMessage = redactAndClip(input.errorMessage, BOT_EVENT_ERROR_MAX_CHARS);
  const needsPerson = redactAndClip(input.needsPerson, BOT_EVENT_SUMMARY_MAX_CHARS);
  const chatTitle = redactAndClip(input.limit?.chat_title, 200);
  const limit = input.limit && {
    ...input.limit,
    ...(chatTitle === undefined ? {} : { chat_title: chatTitle }),
  };
  return {
    event_id: input.eventId ?? `evt_${crypto.randomUUID()}`,
    event_type: input.eventType,
    bot_id: input.botId,
    ...(input.computerId !== undefined ? { computer_id: input.computerId } : {}),
    ...(input.boxId !== undefined && input.boxId !== null ? { box_id: input.boxId } : {}),
    thread_id: input.threadId,
    mode: input.mode,
    ...(input.attachedTaskId !== undefined ? { attached_task_id: input.attachedTaskId } : {}),
    ...(title !== undefined ? { title } : {}),
    ...(projectName !== undefined ? { project_name: projectName } : {}),
    ...(summary !== undefined ? { summary } : {}),
    ...(lastAssistantText !== undefined ? { last_assistant_text: lastAssistantText } : {}),
    ...(input.userInputRequest !== undefined ? { user_input_request: input.userInputRequest } : {}),
    ...(input.approvalRequest !== undefined ? { approval_request: input.approvalRequest } : {}),
    ...(input.resolvedRequest !== undefined ? { resolved_request: input.resolvedRequest } : {}),
    ...(input.resumeAt !== undefined ? { resume_at: input.resumeAt } : {}),
    ...(limit !== undefined ? { limit } : {}),
    ...(needsPerson !== undefined ? { needs_person: needsPerson } : {}),
    ...(input.workGoesOn === true ? { work_goes_on: true } : {}),
    ...(input.stands === undefined || input.stands.length === 0
      ? {}
      : {
          stands: input.stands.slice(0, BOT_EVENT_MAX_STANDS).map((one) => ({
            ...one,
            chat_title: redactAndClip(one.chat_title, 200) ?? "",
          })),
        }),
    ...(errorMessage !== undefined ? { error_message: errorMessage } : {}),
    ...(input.turnCount !== undefined && input.turnCount >= 0
      ? { turn_count: Math.trunc(input.turnCount) }
      : {}),
    timestamp: input.timestamp ?? new Date().toISOString(),
  };
}

/**
 * Canonical computer_id for this daemon:
 * 1) `computer:<boxId>` on cloud boxes
 * 2) `UNO_COMPUTER_ID` env var (trimmed) if set
 * 3) `ServerEnvironment.getEnvironmentId` (trimmed) if available
 * 4) `"local"` fallback (matching Handover X1/X4/X6).
 */
export function daemonComputerId(
  boxId: number | null,
  env: Readonly<Record<string, string | undefined>> = process.env,
  environmentId?: string | null,
): string {
  if (boxId !== null) return `computer:${boxId}`;
  const configured = env["UNO_COMPUTER_ID"]?.trim() ?? "";
  if (configured.length > 0) return configured;
  const envId = environmentId?.trim() ?? "";
  if (envId.length > 0) return envId;
  return "local";
}

/** The same event sent again (a lost answer, a slow bot) keeps its id: the bot does it once. */
export const botEventIdOf = (key: string): string =>
  `evt_${crypto.createHash("sha256").update(key).digest("hex").slice(0, 32)}`;

/**
 * What became of an event: "sent"; "soon" — the bot is talking with somebody
 * and takes it in a moment; "again" — the line or the service is down, worth
 * another try; "refused" — it won't be taken; "closed" — the bot or its work
 * is gone, nobody leads the chat any more.
 */
export type BotEventOutcome = "sent" | "soon" | "again" | "refused" | "closed";

const BOT_GONE = new Set(["ATTACHED_TASK_NOT_FOUND", "BOT_NOT_FOUND"]);
const TOO_EARLY = 425;
const WORTH_ANOTHER_TRY = new Set([401, 408, 409, 429]);

export function botEventOutcome(status: number, body: unknown): BotEventOutcome {
  const rec = asRecord(body);
  if (status >= 200 && status < 300) {
    return rec?.["ignored"] === true && rec["reason"] === "task_closed_or_released"
      ? "closed"
      : "sent";
  }
  if (status === 404 && BOT_GONE.has(String(rec?.["error"] ?? ""))) return "closed";
  if (status === TOO_EARLY) return "soon";
  return status >= 500 || WORTH_ANOTHER_TRY.has(status) ? "again" : "refused";
}

/**
 * Send one `BotThreadEvent` to the console relay:
 * `POST /api/v1/work/bots/{botId}/thread-events`.
 * Never throws; bounded by `BOT_EVENT_TIMEOUT_MS`.
 */
export const postBotThreadEvent = (input: {
  readonly event: BotThreadEvent;
  readonly token: string;
  readonly baseUrl?: string | undefined;
  readonly fetchImpl?: BotHandedFetchLike | undefined;
  readonly timeoutMs?: number | undefined;
}): Effect.Effect<BotEventOutcome> =>
  Effect.gen(function* () {
    const token = input.token.trim();
    if (token.length === 0) return "again";
    const baseUrl = (input.baseUrl ?? controlPlaneBaseUrl()).replace(/\/+$/, "");
    const url = `${baseUrl}/api/v1/work/bots/${encodeURIComponent(input.event.bot_id)}/thread-events`;
    const fetchFn = input.fetchImpl ?? fetch;
    const timeoutMs = input.timeoutMs ?? BOT_EVENT_TIMEOUT_MS;
    const response = yield* Effect.tryPromise({
      try: () =>
        fetchFn(url, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(input.event),
          signal: AbortSignal.timeout(timeoutMs),
        }),
      catch: (cause) => new BotHandedHttpError({ message: String(cause) }),
    }).pipe(
      Effect.catch((error) =>
        Effect.logWarning("bot-handed: failed to send thread event").pipe(
          Effect.annotateLogs({
            botId: input.event.bot_id,
            threadId: input.event.thread_id,
            eventType: input.event.event_type,
            cause: error.message,
          }),
          Effect.as(null),
        ),
      ),
    );
    if (response === null) return "again";
    const body = yield* Effect.promise(() => response.json().catch(() => null));
    if (!response.ok && response.status !== TOO_EARLY) {
      yield* Effect.logWarning("bot-handed: console rejected thread event").pipe(
        Effect.annotateLogs({
          botId: input.event.bot_id,
          threadId: input.event.thread_id,
          eventType: input.event.event_type,
          status: response.status,
        }),
      );
    }
    return botEventOutcome(response.status, body);
  });

export const sendBotThreadEvent = (
  input: Parameters<typeof postBotThreadEvent>[0],
): Effect.Effect<boolean> =>
  postBotThreadEvent(input).pipe(
    Effect.map((outcome) => outcome === "sent" || outcome === "closed"),
  );

// ── Reverse channel host (Bot 2.0 → Daemon) ─────────────────────────────

export interface BotHandedHostDeps {
  readonly engine: Pick<OrchestrationEngineShape, "dispatch">;
  readonly projections: Pick<
    ProjectionSnapshotQueryShape,
    "getThreadShellById" | "getThreadDetailById"
  >;
  /** The agents on this computer. Absent: no chat moves to another one. */
  readonly providers?: Effect.Effect<ReadonlyArray<ServerProvider>> | undefined;
  readonly nowMs?: () => number;
  readonly newId?: () => string;
}

export function makeBotHandedHost(deps: BotHandedHostDeps) {
  const nowMs = deps.nowMs ?? (() => Date.now());
  const newId = deps.newId ?? (() => crypto.randomUUID());

  const reply = (
    rawThreadId: string,
    req: BotHandedReplyRequest,
    /** Fetched from the console's queue (a Mac): the bot does not see what became of it. */
    from?: { readonly queue: boolean },
  ): Effect.Effect<BotHandedReplyResult> =>
    Effect.gen(function* () {
      const threadIdStr = rawThreadId.trim();
      if (threadIdStr.length === 0) {
        return fail(400, "invalid_payload", "Missing threadId.");
      }
      const threadId = ThreadId.make(threadIdStr);
      const shellOption = yield* deps.projections
        .getThreadShellById(threadId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      if (Option.isNone(shellOption) || shellOption.value.archivedAt !== null) {
        return fail(404, "thread_not_found", `Thread '${threadIdStr}' was not found.`);
      }
      const shell = shellOption.value;
      const handler = shell.handler ?? null;

      // Invariant 1: chat must be handed to THIS exact bot.
      if (handler === null || handler.kind !== "bot" || handler.botId !== req.bot_id) {
        return fail(
          403,
          "not_thread_handler",
          `Bot '${req.bot_id}' is not the active handler of thread '${threadIdStr}'.`,
        );
      }

      const nowIso = new Date(nowMs()).toISOString();
      const mode: ThreadHandlerBotMode = handler.mode ?? "takeover";
      const origin = systemCommandOrigin(
        "bot-handed",
        `bot:${req.bot_id}${req.correlation_id ? ` corr:${req.correlation_id}` : ""}`,
      );

      // Action: release — allowed even if pausedByHuman (detaches handler cleanly).
      if (req.action === "release") {
        yield* deps.engine.dispatch(
          {
            type: "thread.handler.set",
            commandId: CommandId.make(`bot-handed:release:${newId()}`),
            threadId,
            handler: null,
            reason: "bot-released",
            createdAt: nowIso,
          },
          { origin },
        );
        // Its work is over and the bot has told of it: Done, as the person would press it. A chat
        // that can't be done with (they have just written there) is simply on their list again.
        if (req.reason === BOT_FINISHED) {
          yield* deps.engine
            .dispatch(
              {
                type: "thread.settle",
                commandId: CommandId.make(`bot-handed:settle:${newId()}`),
                threadId,
              },
              { origin },
            )
            .pipe(
              Effect.catchCause((cause) =>
                Effect.logDebug("bot-handed: a finished chat stays on the list", { cause }),
              ),
            );
        }
        return {
          status: 200,
          body: {
            ok: true,
            action: "release",
            thread_id: threadIdStr,
            bot_id: req.bot_id,
            ...(req.reason ? { reason: req.reason } : {}),
          },
        };
      }

      // Invariant 2: pausedByHuman blocks all non-release bot actions.
      if (handler.pausedByHuman === true) {
        return fail(
          409,
          "paused_by_human",
          "The person took over this chat; bot handling is paused until resumed.",
        );
      }

      // Invariant 3: agentsClosedAt blocks all bot writes.
      if ((shell.agentsClosedAt ?? null) !== null) {
        return fail(403, "agents_closed", "The person closed this chat to agents.");
      }

      // Invariant 4 (shared across send_message & answer_user_input): pending
      // approvals block all bot writes, even if shell.hasPendingApprovals lags.
      if (shell.hasPendingApprovals) {
        return fail(
          403,
          "approval_human_only",
          "System approvals can only be answered by the person, never by a bot.",
        );
      }
      const detailOption = yield* deps.projections
        .getThreadDetailById(threadId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      const activities = Option.isSome(detailOption) ? detailOption.value.activities : [];
      if (activeApprovalActivities(activities).length > 0) {
        return fail(
          403,
          "approval_human_only",
          "System approvals can only be answered by the person, never by a bot.",
        );
      }

      // Action: send_message
      if (req.action === "send_message") {
        if (mode === "drain_and_close") {
          return fail(
            409,
            "drain_mode_no_new_turns",
            "Thread is in drain_and_close mode; starting new turns is not allowed.",
          );
        }
        const text = req.text?.trim() ?? "";
        if (text.length === 0 || text.length > BOT_HANDED_MAX_TEXT_CHARS) {
          return fail(
            400,
            "invalid_payload",
            `"text" must be 1–${BOT_HANDED_MAX_TEXT_CHARS} characters for send_message.`,
          );
        }
        const move = moveAsked(req.answers);
        if (move !== null) {
          const done = yield* moveChat({
            engine: deps.engine,
            projections: deps.projections,
            providers: deps.providers === undefined ? [] : yield* deps.providers,
            root: shell,
            move,
            text,
            botId: req.bot_id,
            correlationId: req.correlation_id ?? newId(),
            nowIso,
          });
          if (done.kind === "busy") {
            return fail(409, "target_busy", "This thread currently has a turn in progress.");
          }
          if (done.kind === "cannot") {
            yield* Effect.logInfo("bot-handed: a chat stays with its subscription").pipe(
              Effect.annotateLogs({ threadId, chat: move.chat, to: move.harness, why: done.why }),
            );
            if (from?.queue === true) noteUnmoved(move.chat ?? threadId, done.turnId);
            return fail(409, "cannot_move", `The chat can't be moved: ${done.why}.`);
          }
          return {
            status: 200,
            body: {
              ok: true,
              action: "send_message",
              thread_id: done.threadId,
              message_id: done.messageId,
            },
          };
        }
        if (shell.hasPendingUserInput) {
          return fail(
            409,
            "waiting_user_input",
            "This thread is waiting for a user-input response; use answer_user_input.",
          );
        }
        if (deriveAgentThreadStatus(shell) === "running") {
          return fail(409, "target_busy", "This thread currently has a turn in progress.");
        }
        const messageId = MessageId.make(newId());
        yield* deps.engine.dispatch(
          {
            type: "thread.turn.start",
            commandId: CommandId.make(`bot-handed:msg:${newId()}`),
            threadId,
            message: {
              messageId,
              role: "user",
              text,
              attachments: [],
            },
            runtimeMode: shell.runtimeMode,
            interactionMode: shell.interactionMode,
            createdAt: nowIso,
          },
          { origin },
        );
        return {
          status: 200,
          body: {
            ok: true,
            action: "send_message",
            thread_id: threadIdStr,
            message_id: messageId,
          },
        };
      }

      // Action: answer_user_input (ONLY text pendingUserInput, NEVER approvals)
      if (req.action === "answer_user_input") {
        const requestId = req.request_id?.trim() ?? "";
        if (requestId.length === 0) {
          return fail(400, "invalid_payload", '"request_id" is required for answer_user_input.');
        }
        if (
          req.answers === undefined ||
          typeof req.answers !== "object" ||
          req.answers === null ||
          Array.isArray(req.answers) ||
          Object.keys(req.answers).length === 0
        ) {
          return fail(
            400,
            "invalid_payload",
            '"answers" must be a non-empty object for answer_user_input.',
          );
        }

        // Defense-in-depth: reject if request_id belongs to any approval.requested activity.
        const matchesApproval = activities.some(
          (activity) =>
            activity.kind === "approval.requested" &&
            requestIdOfPayload(activity.payload) === requestId,
        );
        if (matchesApproval) {
          return fail(
            403,
            "approval_human_only",
            "System approvals can only be answered by the person, never by a bot.",
          );
        }

        if (!shell.hasPendingUserInput) {
          return fail(
            409,
            "no_pending_user_input",
            "This thread does not have a pending text user-input request.",
          );
        }

        const asked = activeUserInputActivities(activities).find(
          (activity) => requestIdOfPayload(activity.payload) === requestId,
        );
        if (asked === undefined) {
          return fail(
            409,
            "user_input_request_mismatch",
            `No active text user-input request with request_id '${requestId}' on this thread.`,
          );
        }

        // One of several questions is answered: the rest goes to the person first.
        const questions = parseUserInputQuestions(asked.payload).map((question) => question.id);
        const known = questions.some((id) => id in req.answers!);
        const answers = known ? { ...partialAnswers.get(requestId), ...req.answers } : req.answers;
        const left = known ? questions.filter((id) => !(id in answers)) : [];
        if (left.length > 0) {
          keepPartialAnswers(requestId, answers);
          askNextThreads.add(threadIdStr);
          return {
            status: 200,
            body: {
              ok: true,
              action: "answer_user_input",
              thread_id: threadIdStr,
              request_id: requestId,
              questions_left: left.length,
            },
          };
        }
        partialAnswers.delete(requestId);
        yield* deps.engine.dispatch(
          {
            type: "thread.user-input.respond",
            commandId: CommandId.make(`bot-handed:input:${newId()}`),
            threadId,
            requestId: ApprovalRequestId.make(requestId),
            answers,
            createdAt: nowIso,
          },
          { origin },
        );
        return {
          status: 200,
          body: {
            ok: true,
            action: "answer_user_input",
            thread_id: threadIdStr,
            request_id: requestId,
          },
        };
      }

      return fail(403, "approval_human_only", "Unsupported bot action.");
    }).pipe(
      Effect.catchCause((cause) => {
        const text = String(cause);
        if (text.includes("approval_human_only:")) {
          return Effect.succeed(
            fail(
              403,
              "approval_human_only",
              "System approvals can only be answered by the person, never by a bot.",
            ),
          );
        }
        if (text.includes("agents_closed:")) {
          return Effect.succeed(
            fail(403, "agents_closed", "The person closed this chat to agents."),
          );
        }
        if (text.includes("not_thread_handler:")) {
          return Effect.succeed(
            fail(403, "not_thread_handler", "Bot is no longer the active handler of this thread."),
          );
        }
        if (text.includes("paused_by_human:")) {
          return Effect.succeed(
            fail(
              409,
              "paused_by_human",
              "The person took over this chat; bot handling is paused until resumed.",
            ),
          );
        }
        if (text.includes("drain_mode_no_new_turns:")) {
          return Effect.succeed(
            fail(
              409,
              "drain_mode_no_new_turns",
              "Thread is in drain_and_close mode; starting new turns is not allowed.",
            ),
          );
        }
        if (text.includes("thread_not_found:")) {
          return Effect.succeed(fail(404, "thread_not_found", "Thread was not found or archived."));
        }
        return Effect.logError("bot-handed: reply failed", { cause }).pipe(
          Effect.as(fail(500, "internal_error", "Failed to apply bot reply.")),
        );
      }),
    );

  return { reply };
}

export type BotHandedHost = ReturnType<typeof makeBotHandedHost>;

/**
 * Pull queued bot replies from console for a personal Mac (no open ports):
 * `GET /api/v1/work/bots/threads/pending-replies?computer_id=...`
 * and apply each via `host.reply`.
 */
export const pullBotHandedReplies = (input: {
  readonly host: BotHandedHost;
  readonly token: string;
  readonly computerId: string;
  readonly baseUrl?: string | undefined;
  readonly fetchImpl?: BotHandedFetchLike | undefined;
  readonly timeoutMs?: number | undefined;
}): Effect.Effect<{
  readonly ok: boolean;
  readonly fetched: number;
  readonly applied: number;
  readonly results: ReadonlyArray<{
    readonly reply_id?: string | undefined;
    readonly thread_id: string;
    readonly status: number;
    readonly body: unknown;
  }>;
}> =>
  Effect.gen(function* () {
    const token = input.token.trim();
    if (token.length === 0) {
      return { ok: false, fetched: 0, applied: 0, results: [] };
    }
    const baseUrl = (input.baseUrl ?? controlPlaneBaseUrl()).replace(/\/+$/, "");
    const url = `${baseUrl}/api/v1/work/bots/threads/pending-replies?computer_id=${encodeURIComponent(input.computerId)}`;
    const fetchFn = input.fetchImpl ?? fetch;
    const timeoutMs = input.timeoutMs ?? BOT_EVENT_TIMEOUT_MS;
    const response = yield* Effect.tryPromise({
      try: () =>
        fetchFn(url, {
          method: "GET",
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/json",
          },
          signal: AbortSignal.timeout(timeoutMs),
        }),
      catch: (cause) => new BotHandedHttpError({ message: String(cause) }),
    }).pipe(Effect.catch(() => Effect.succeed(null)));
    if (response === null || !response.ok) {
      return { ok: false, fetched: 0, applied: 0, results: [] };
    }
    const payload = yield* Effect.tryPromise({
      try: () => response.json() as Promise<unknown>,
      catch: () => new BotHandedHttpError({ message: "invalid json" }),
    }).pipe(Effect.catch(() => Effect.succeed(null)));
    const rec = asRecord(payload);
    const rawItems = Array.isArray(rec?.["replies"]) ? rec["replies"] : [];
    const results: Array<{
      readonly reply_id?: string | undefined;
      readonly thread_id: string;
      readonly status: number;
      readonly body: unknown;
    }> = [];
    let applied = 0;
    for (const raw of rawItems) {
      const itemRec = asRecord(raw);
      if (itemRec === null || typeof itemRec["thread_id"] !== "string") continue;
      const decoded = Schema.decodeUnknownOption(BotHandedReplyRequest)(itemRec["request"] ?? raw);
      if (Option.isNone(decoded)) continue;
      const res = yield* input.host.reply(itemRec["thread_id"], decoded.value, { queue: true });
      if (res.status >= 200 && res.status < 300) applied += 1;
      results.push({
        ...(typeof itemRec["reply_id"] === "string" ? { reply_id: itemRec["reply_id"] } : {}),
        thread_id: itemRec["thread_id"],
        status: res.status,
        body: res.body,
      });
    }
    return { ok: true, fetched: rawItems.length, applied, results };
  });

// ── HTTP route layers ────────────────────────────────────────────────────

const respond = (reply: BotHandedReplyResult) =>
  HttpServerResponse.jsonUnsafe(reply.body, {
    status: reply.status,
    headers: { "cache-control": "no-store" },
  });

export const makeBotHandedHostLive = Effect.gen(function* () {
  const engine = yield* OrchestrationEngineService;
  const projections = yield* ProjectionSnapshotQuery;
  const registry = Option.getOrNull(yield* Effect.serviceOption(ProviderRegistry));
  return makeBotHandedHost({ engine, projections, providers: registry?.getProviders });
});

export const botHandedReplyRouteLayer = HttpRouter.add(
  "POST",
  `${BOT_HANDED_PATH}/:threadId/reply`,
  Effect.gen(function* () {
    yield* authenticateOwnerSession;
    const params = yield* HttpRouter.params;
    const request = yield* HttpServerRequest.HttpServerRequest;
    const body = yield* request.json.pipe(Effect.orElseSucceed(() => null));
    const rec = asRecord(body);
    if (typeof rec?.["action"] === "string" && rec["action"].toLowerCase().includes("approv")) {
      return respond(
        fail(
          403,
          "approval_human_only",
          "System approvals can only be answered by the person, never by a bot.",
        ),
      );
    }
    const input = Schema.decodeUnknownOption(BotHandedReplyRequest)(body);
    if (Option.isNone(input)) {
      return respond(
        fail(
          400,
          "invalid_payload",
          "Expected {bot_id, action: 'send_message' | 'answer_user_input' | 'release', ...}.",
        ),
      );
    }
    const host = yield* makeBotHandedHostLive;
    return respond(yield* host.reply(params["threadId"] ?? "", input.value));
  }).pipe(Effect.catchTag("AuthError", respondToAuthError)),
);

export const botHandedPullRouteLayer = HttpRouter.add(
  "POST",
  `${BOT_HANDED_PATH}/pull`,
  Effect.gen(function* () {
    yield* authenticateOwnerSession;
    const settings = yield* ServerSettingsService;
    const currentSettings = yield* settings.getSettings.pipe(Effect.orElseSucceed(() => null));
    const credential = accountWideKeyFor({
      accountKey: currentSettings?.uno.apiKey ?? "",
      boxToken: currentSettings?.uno.boxToken ?? "",
    });
    const boxId = parseSettingsBoxId(currentSettings?.uno.boxId);
    const serverEnv = Option.getOrNull(yield* Effect.serviceOption(ServerEnvironment));
    const environmentId =
      serverEnv === null
        ? null
        : yield* serverEnv.getEnvironmentId.pipe(Effect.orElseSucceed(() => null));
    const computerId = daemonComputerId(boxId, process.env, environmentId);
    const host = yield* makeBotHandedHostLive;
    const result = yield* pullBotHandedReplies({
      host,
      token: credential.key,
      computerId,
    });
    return respond({ status: 200, body: result });
  }).pipe(Effect.catchTag("AuthError", respondToAuthError)),
);

export const botHandedRouteLayers = [botHandedReplyRouteLayer, botHandedPullRouteLayer] as const;
