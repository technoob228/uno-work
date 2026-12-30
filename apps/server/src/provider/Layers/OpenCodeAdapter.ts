import {
  EventId,
  type OpenCodeSettings,
  type ProviderContextMessage,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderRuntimeEvent,
  type ProviderSession,
  RuntimeItemId,
  RuntimeRequestId,
  ThreadId,
  type ToolLifecycleItemType,
  TurnId,
  type UserInputQuestion,
  UNO_GATEWAY_BASE_URL,
} from "@t3tools/contracts";
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  Cause,
  Clock,
  Deferred,
  Effect,
  Exit,
  FileSystem,
  Option,
  Queue,
  Random,
  Ref,
  Scope,
  Stream,
} from "effect";
import type { OpencodeClient, Part, PermissionRequest, QuestionRequest } from "@opencode-ai/sdk/v2";
import { getModelSelectionStringOptionValue } from "@t3tools/shared/model";
import { cleanUnoFinalAnswerText } from "@t3tools/shared/unoFinalAnswer";

import { resolveAttachmentPath } from "../../attachmentStore.ts";
import { ServerConfig } from "../../config.ts";
import { inferImageExtension, parseBase64DataUrl } from "../../imageMime.ts";
import { type EventNdjsonLogger, makeEventNdjsonLogger } from "./EventNdjsonLogger.ts";
import {
  ProviderAdapterProcessError,
  ProviderAdapterRequestError,
  ProviderAdapterSessionClosedError,
  ProviderAdapterSessionNotFoundError,
  ProviderAdapterValidationError,
} from "../Errors.ts";
import { endStartedTurn } from "../startedTurn.ts";
import { classifyProviderErrorDetail, normalizeUnoBillingErrorMessage } from "../unoBilling.ts";
import { type OpenCodeAdapterShape } from "../Services/OpenCodeAdapter.ts";
import { projectMcpConfigOverlay } from "../opencodeMcpConfig.ts";
import {
  buildOpenCodePermissionRules,
  OpenCodeRuntime,
  OpenCodeRuntimeError,
  openCodeQuestionId,
  openCodeRuntimeErrorDetail,
  parseOpenCodeModelSlug,
  runOpenCodeSdk,
  toOpenCodeFileParts,
  toOpenCodePermissionReply,
  toOpenCodeQuestionAnswers,
  type OpenCodeServerConnection,
} from "../opencodeRuntime.ts";
import {
  ensureOpenCodeSessionEnvFiles,
  OPENCODE_SESSION_ENV_DIR_ENV,
  type OpenCodeSessionEnvPaths,
  removeOpenCodeSessionEnv,
  withOpenCodeSessionEnvPlugin,
  writeOpenCodeSessionEnv,
  OPENCODE_SESSION_THREAD_ENV,
} from "../opencodeSessionEnv.ts";
import { makeSessionEventHub, type SessionEventHub } from "../sessionEventHub.ts";
import { makeSharedProcessPool } from "../sharedProcessPool.ts";
import { withSharedServerUnoWorkMcp } from "../../mcp/customMcpServers.ts";
import {
  isOpenCodeLocalPermission,
  openCodeWorkspaceOptions,
} from "../../myComputer/computerWorkspaceHarness.ts";
import type { ComputerWorkspacePlan } from "../Services/ComputerWorkspacePolicy.ts";

const PROVIDER = ProviderDriverKind.make("opencode");
/** Max parent hops when checking whether a session descends from ours. */
const OPENCODE_CHILD_SESSION_MAX_DEPTH = 8;
const OPENCODE_FOREIGN_SESSION_CACHE_LIMIT = 1_000;
/** Child-session events routed into the main thread's approval flow. */
const OPENCODE_CHILD_ROUTED_EVENT_TYPES: ReadonlySet<string> = new Set([
  "permission.asked",
  "permission.replied",
  "question.asked",
  "question.replied",
  "question.rejected",
]);
/** Session lifecycle events that feed {@link trackChildSession}. */
const OPENCODE_CHILD_SESSION_LIFECYCLE_EVENT_TYPES: ReadonlySet<string> = new Set([
  "session.created",
  "session.updated",
  "session.deleted",
]);
/**
 * Without having seen `busy` for the active turn, reconciliation after an
 * event-stream reconnect only trusts an idle status once the prompt was
 * accepted at least this long ago — OpenCode flips the session to busy
 * asynchronously after `promptAsync`.
 */
const OPENCODE_RECONCILE_MIN_TURN_AGE_MS = 5_000;
const OPENCODE_STALE_TURN_WAIT = "2 seconds";
/**
 * How long a shared OpenCode server outlives its last session. Covers a
 * thread restarting its session (runtime mode change, resume after an error)
 * without a cold start; short, because an idle server is 200+ MB of RAM.
 */
const DEFAULT_SHARED_SERVER_LINGER_MS = 15_000;
const UNO_RUSSIA_GATEWAY_BASE_URL = `${UNO_GATEWAY_BASE_URL}/russia`;
const UNO_IMAGE_CONTEXT_MAX_CHARS = 24_000;
const UNO_FINAL_ANSWER_MARKER = "<uno_final_answer>";

type UnoGatewayMessage = {
  readonly role: "system" | "user" | "assistant";
  readonly content: string;
};

interface OpenCodeTurnSnapshot {
  readonly id: TurnId;
  readonly items: Array<unknown>;
}

type OpenCodeSubscribedEvent =
  Awaited<ReturnType<OpencodeClient["event"]["subscribe"]>> extends {
    readonly stream: AsyncIterable<infer TEvent>;
  }
    ? TEvent
    : never;

interface OpenCodeSessionContext {
  session: ProviderSession;
  readonly client: OpencodeClient;
  readonly server: OpenCodeServerConnection;
  /** Event fan-out of the session's server (shared with other threads when pooled). */
  readonly events: SessionEventHub<OpenCodeSubscribedEvent>;
  readonly directory: string;
  readonly openCodeSessionId: string;
  /** Non-undefined when commands & files execute on the person's computer via workspace_* MCP tools. */
  readonly computerWorkspace: ComputerWorkspacePlan | undefined;
  /**
   * OpenCode sessions spawned (transitively) by the main session — subagent
   * `task` runs. Their permission / question requests must reach the same
   * approval flow, otherwise the child blocks forever and so does the parent
   * turn waiting on the `task` tool.
   */
  readonly childSessionIds: Set<string>;
  /** Sessions verified (via `session.get`) not to descend from ours. */
  readonly foreignSessionIds: Set<string>;
  readonly pendingPermissions: Map<string, PermissionRequest>;
  readonly pendingQuestions: Map<string, QuestionRequest>;
  readonly messageRoleById: Map<string, "user" | "assistant">;
  readonly partById: Map<string, Part>;
  readonly emittedTextByPartId: Map<string, string>;
  readonly visibleTextByPartId: Map<string, string>;
  readonly completedAssistantPartIds: Set<string>;
  /**
   * opencode's auto-compaction writes its summary ("## Objective …") as an
   * assistant message. It is the harness's own note, not an answer: the chat
   * shows "Context compacted" instead of the summary text.
   */
  readonly compactionMessageIds: Set<string>;
  readonly turns: Array<OpenCodeTurnSnapshot>;
  promptIdle: Deferred.Deferred<void> | undefined;
  /**
   * Set once OpenCode accepted `promptAsync` for a turn. Event-stream
   * reconciliation only completes a turn whose prompt was accepted, so a
   * reconnect racing `sendTurn` can't finish a turn that never started.
   */
  promptAccepted: { readonly turnId: TurnId; readonly at: number } | undefined;
  /** Turn for which a `session.status: busy` event was observed. */
  busyObservedTurnId: TurnId | undefined;
  activeTurnId: TurnId | undefined;
  activeAgent: string | undefined;
  activeModel: ReturnType<typeof parseOpenCodeModelSlug> | undefined;
  activeVariant: string | undefined;
  /**
   * The active turn's retry after the model stream stalled (see
   * {@link isOpenCodeStreamStall}): at most {@link OPENCODE_STALL_RETRIES}
   * per turn. `awaitingIdle` holds back the idle that closes the stalled run,
   * so it does not complete the turn the retry continues.
   */
  stallRetry: { turnId: TurnId; attempts: number; awaitingIdle: boolean } | undefined;
  /**
   * One-shot guard flipped by `stopOpenCodeContext` / `emitUnexpectedExit`.
   * The session lifecycle is owned by `sessionScope`; this Ref exists only
   * so concurrent callers can race the transition safely via `getAndSet`.
   */
  readonly stopped: Ref.Ref<boolean>;
  /**
   * Sole lifecycle handle for the session. Closing this scope:
   *   - aborts the `AbortController` registered as a finalizer
   *     (cancels the in-flight `event.subscribe` fetch),
   *   - interrupts the event-pump and server-exit fibers forked
   *     via `Effect.forkIn(sessionScope)`,
   *   - tears down the OpenCode server process for scope-owned servers.
   */
  readonly sessionScope: Scope.Closeable;
}

export interface OpenCodeAdapterLiveOptions {
  readonly instanceId?: ProviderInstanceId;
  readonly environment?: NodeJS.ProcessEnv;
  /**
   * Per-session env overlay from the thread context (threadId + cwd): the
   * browser bridge hands out a thread-scoped token, which `/api/threads*`
   * requires to know the calling thread. Applies only to servers we spawn per
   * session; an external `serverUrl` keeps its own environment.
   */
  readonly bridgeEnvironment?: (context: {
    readonly threadId?: string;
    readonly cwd?: string;
  }) => Record<string, string>;
  readonly nativeEventLogPath?: string;
  readonly nativeEventLogger?: EventNdjsonLogger;
  /**
   * Liveness window for the event SSE stream. OpenCode sends
   * `server.heartbeat` every ~10 s; no event at all for this long means the
   * stream is wedged and gets aborted + resubscribed. Test hook.
   */
  readonly eventStreamIdleTimeoutMs?: number;
  /**
   * Which SSE stream to read session events from.
   *
   * `instance` is the per-directory `/event` stream — what stock OpenCode
   * serves. `global` reads `/global/event` and unwraps each envelope's
   * `payload`. Our `uno-code` fork (v1.14.x) publishes session events only on
   * the global stream: its `/event` answers `server.connected` and then goes
   * silent for every directory scope, so a turn completes on the server while
   * the UI waits forever. Events are filtered by session id downstream, so the
   * global stream is safe to consume for one session.
   */
  readonly eventSource?: "instance" | "global";
  /**
   * Serve every thread of this instance from one `opencode serve` process
   * (per distinct server environment) instead of one process per thread.
   * Per-thread variables (the bridge's thread token) reach the agent's shells
   * through the session-env plugin (`opencodeSessionEnv.ts`); a per-thread
   * `OPENCODE_CONFIG_CONTENT` (an app task's gateway label) gets its own
   * server. Ignored with an external `serverUrl`.
   */
  readonly shareServer?: boolean;
  /**
   * The bridge's shared uno-work MCP token. With a shared server the chat's
   * uno-work entry (per-thread token) is rewritten to it so every chat keys
   * the same server; tool calls then name their session through the plugin.
   * Without it a chat with uno-work gets a server of its own.
   */
  readonly sharedMcpToken?: string;
  /** Linger of an unused shared server; default {@link DEFAULT_SHARED_SERVER_LINGER_MS}. */
  readonly sharedServerLingerMs?: number;
}

/**
 * What a thread needs to find its OpenCode session again after the session
 * was stopped (idle reaper, crash, daemon restart): OpenCode keeps sessions on
 * disk, so a new server can continue the same conversation.
 */
interface OpenCodeResumeCursor {
  readonly openCodeSessionId: string;
  readonly directory: string;
}

export function readOpenCodeResumeCursor(cursor: unknown): OpenCodeResumeCursor | undefined {
  if (!cursor || typeof cursor !== "object") return undefined;
  const { openCodeSessionId, directory } = cursor as Record<string, unknown>;
  return typeof openCodeSessionId === "string" &&
    openCodeSessionId.length > 0 &&
    typeof directory === "string"
    ? { openCodeSessionId, directory }
    : undefined;
}

/** Identity of a shared server: same binary + same environment = same process. */
export function openCodeServerPoolKey(binaryPath: string, env: NodeJS.ProcessEnv): string {
  const entries = Object.entries(env)
    .filter((entry): entry is [string, string] => typeof entry[1] === "string")
    .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return createHash("sha256")
    .update(JSON.stringify([binaryPath, entries]))
    .digest("hex");
}

/**
 * Splits a thread's env overlay into what must live in the server's own
 * environment (a different `OPENCODE_CONFIG_CONTENT`) and what the plugin can
 * hand to that thread's shells.
 */
export function splitOpenCodeSessionOverlay(overlay: Readonly<Record<string, string>>): {
  readonly configContent: string | undefined;
  readonly shellEnv: Record<string, string>;
} {
  const { OPENCODE_CONFIG_CONTENT: configContent, ...shellEnv } = overlay;
  return { configContent, shellEnv };
}

function openCodeEventSessionId(event: OpenCodeSubscribedEvent): string | undefined {
  if (!event || typeof event !== "object" || !("properties" in event)) return undefined;
  const sessionId = (event.properties as { sessionID?: unknown } | undefined)?.sessionID;
  return typeof sessionId === "string" ? sessionId : undefined;
}

function nowIso(): string {
  return new Date().toISOString();
}

/**
 * Map a tagged OpenCodeRuntimeError produced by {@link runOpenCodeSdk} into
 * the adapter-boundary `ProviderAdapterRequestError`. SDK-method-level call
 * sites pipe through this in `Effect.mapError` so they never build the error
 * shape by hand.
 */
const toRequestError = (cause: OpenCodeRuntimeError): ProviderAdapterRequestError =>
  new ProviderAdapterRequestError({
    provider: PROVIDER,
    method: cause.operation,
    detail: cause.detail,
    cause: cause.cause,
  });

/**
 * Map a `Cause.squash`-ed failure into a `ProviderAdapterProcessError`. The
 * typed cause is usually an `OpenCodeRuntimeError` (from {@link runOpenCodeSdk}),
 * in which case we preserve its `detail`; otherwise we fall back to
 * {@link openCodeRuntimeErrorDetail} for unknown causes (defects, etc.).
 */
const toProcessError = (threadId: ThreadId, cause: unknown): ProviderAdapterProcessError =>
  new ProviderAdapterProcessError({
    provider: PROVIDER,
    threadId,
    detail: OpenCodeRuntimeError.is(cause) ? cause.detail : openCodeRuntimeErrorDetail(cause),
    cause,
  });

const buildEventBase = (input: {
  readonly threadId: ThreadId;
  readonly turnId?: TurnId | undefined;
  readonly itemId?: string | undefined;
  readonly requestId?: string | undefined;
  readonly createdAt?: string | undefined;
  readonly raw?: unknown;
}): Effect.Effect<
  Pick<
    ProviderRuntimeEvent,
    "eventId" | "provider" | "threadId" | "createdAt" | "turnId" | "itemId" | "requestId" | "raw"
  >
> =>
  Random.nextUUIDv4.pipe(
    Effect.map((uuid) => ({
      eventId: EventId.make(uuid),
      provider: PROVIDER,
      threadId: input.threadId,
      createdAt: input.createdAt ?? nowIso(),
      ...(input.turnId ? { turnId: input.turnId } : {}),
      ...(input.itemId ? { itemId: RuntimeItemId.make(input.itemId) } : {}),
      ...(input.requestId ? { requestId: RuntimeRequestId.make(input.requestId) } : {}),
      ...(input.raw !== undefined
        ? {
            raw: {
              source: "opencode.sdk.event",
              payload: input.raw,
            },
          }
        : {}),
    })),
  );

function toToolLifecycleItemType(toolName: string): ToolLifecycleItemType {
  const normalized = toolName.toLowerCase();
  if (normalized.includes("bash") || normalized.includes("command")) {
    return "command_execution";
  }
  if (
    normalized.includes("edit") ||
    normalized.includes("write") ||
    normalized.includes("patch") ||
    normalized.includes("multiedit")
  ) {
    return "file_change";
  }
  if (normalized.includes("web")) {
    return "web_search";
  }
  if (normalized.includes("mcp")) {
    return "mcp_tool_call";
  }
  if (normalized.includes("image")) {
    return "image_view";
  }
  if (
    normalized.includes("task") ||
    normalized.includes("agent") ||
    normalized.includes("subtask")
  ) {
    return "collab_agent_tool_call";
  }
  return "dynamic_tool_call";
}

export function mapPermissionToRequestType(
  permission: string,
): "command_execution_approval" | "file_read_approval" | "file_change_approval" | "unknown" {
  switch (permission) {
    case "bash":
      return "command_execution_approval";
    case "read":
    case "glob":
    case "grep":
    case "list":
    case "lsp":
      return "file_read_approval";
    case "edit":
    case "write":
    case "patch":
    case "multiedit":
      return "file_change_approval";
    default:
      // external_directory, webfetch, websearch, doom_loop, … — the client still
      // shows Approve/Decline for these; describeOpenCodePermission names them.
      return "unknown";
  }
}

const OPENCODE_PERMISSION_LABELS: Record<string, string> = {
  external_directory: "Outside the project folder",
  webfetch: "Open a web page",
  websearch: "Search the web",
  codesearch: "Search code on the web",
  doom_loop: "Repeat the same tool call again",
  task: "Start a sub-agent",
  skill: "Use a skill",
};

/** Human text for an OpenCode permission request (shown under the Approve buttons). */
export function describeOpenCodePermission(
  permission: string,
  patterns: ReadonlyArray<string>,
): string {
  const target = patterns.filter((pattern) => pattern.length > 0 && pattern !== "*").join("\n");
  const label =
    mapPermissionToRequestType(permission) === "unknown"
      ? (OPENCODE_PERMISSION_LABELS[permission] ?? permission)
      : undefined;
  if (label && target) return `${label}: ${target}`;
  return label ?? (target || permission);
}

/**
 * A bare reject ends OpenCode's turn: the person pressed Decline and the chat
 * went quiet (qa 30.10). With a message the agent goes on and can say so.
 */
export const OPENCODE_DECLINED_FEEDBACK =
  "The person declined this. Don't try it another way. Tell them in one or two plain sentences what you wanted to do and what happens without it, then stop.";

function mapPermissionDecision(reply: "once" | "always" | "reject"): string {
  switch (reply) {
    case "once":
      return "accept";
    case "always":
      return "acceptForSession";
    case "reject":
    default:
      return "decline";
  }
}

function resolveTurnSnapshot(
  context: OpenCodeSessionContext,
  turnId: TurnId,
): OpenCodeTurnSnapshot {
  const existing = context.turns.find((turn) => turn.id === turnId);
  if (existing) {
    return existing;
  }

  const created: OpenCodeTurnSnapshot = { id: turnId, items: [] };
  context.turns.push(created);
  return created;
}

function appendTurnItem(
  context: OpenCodeSessionContext,
  turnId: TurnId | undefined,
  item: unknown,
): void {
  if (!turnId) {
    return;
  }
  resolveTurnSnapshot(context, turnId).items.push(item);
}

/** Track subagent sessions announced via `session.created` / `session.updated`. */
function trackChildSession(context: OpenCodeSessionContext, event: OpenCodeSubscribedEvent): void {
  if (event.type === "session.created" || event.type === "session.updated") {
    // Defensive: older/forked servers may publish partial `info`.
    const info = event.properties.info as Partial<typeof event.properties.info> | undefined;
    const parentId = info?.parentID;
    if (info?.id === undefined) {
      return;
    }
    if (
      parentId !== undefined &&
      (parentId === context.openCodeSessionId || context.childSessionIds.has(parentId))
    ) {
      context.childSessionIds.add(info.id);
      context.foreignSessionIds.delete(info.id);
    }
    return;
  }
  if (event.type === "session.deleted") {
    const deletedId = (event.properties.info as { id?: unknown } | undefined)?.id;
    if (typeof deletedId === "string") {
      context.childSessionIds.delete(deletedId);
    }
  }
}

function ensureSessionContext(
  sessions: ReadonlyMap<ThreadId, OpenCodeSessionContext>,
  threadId: ThreadId,
): OpenCodeSessionContext {
  const session = sessions.get(threadId);
  if (!session) {
    throw new ProviderAdapterSessionNotFoundError({
      provider: PROVIDER,
      threadId,
    });
  }
  // `ensureSessionContext` is a sync gate used from both sync helpers and
  // Effect bodies. `Ref.getUnsafe` is an atomic read of the backing cell —
  // no fiber suspension required, which keeps this callable everywhere.
  if (Ref.getUnsafe(session.stopped)) {
    throw new ProviderAdapterSessionClosedError({
      provider: PROVIDER,
      threadId,
    });
  }
  return session;
}

function normalizeQuestionRequest(request: QuestionRequest): ReadonlyArray<UserInputQuestion> {
  return request.questions.map((question, index) => ({
    id: openCodeQuestionId(index, question),
    header: question.header,
    question: question.question,
    options: question.options.map((option) => ({
      label: option.label,
      description: option.description,
    })),
    ...(question.multiple ? { multiSelect: true } : {}),
  }));
}

function resolveTextStreamKind(part: Part | undefined): "assistant_text" | "reasoning_text" {
  return part?.type === "reasoning" ? "reasoning_text" : "assistant_text";
}

function textFromPart(part: Part): string | undefined {
  switch (part.type) {
    case "text":
    case "reasoning":
      return part.text;
    default:
      return undefined;
  }
}

function commonPrefixLength(left: string, right: string): number {
  let index = 0;
  while (index < left.length && index < right.length && left[index] === right[index]) {
    index += 1;
  }
  return index;
}

function resolveLatestAssistantText(previousText: string | undefined, nextText: string): string {
  if (previousText && previousText.length > nextText.length && previousText.startsWith(nextText)) {
    return previousText;
  }
  return nextText;
}

export function mergeOpenCodeAssistantText(
  previousText: string | undefined,
  nextText: string,
): {
  readonly latestText: string;
  readonly deltaToEmit: string;
} {
  const latestText = resolveLatestAssistantText(previousText, nextText);
  const previous = previousText ?? "";
  const prefixLength = latestText.startsWith(previous)
    ? previous.length
    : commonPrefixLength(previous, latestText);
  return {
    latestText,
    deltaToEmit: latestText.slice(prefixLength),
  };
}

export function appendOpenCodeAssistantTextDelta(
  previousText: string,
  delta: string,
): {
  readonly nextText: string;
  readonly deltaToEmit: string;
} {
  // message.part.delta is a pure append. Trimming a "repeated" prefix ate real
  // double letters and digits at chunk boundaries ("коммит" -> "комит",
  // "120 000" -> "120 0") — same fix as upstream t3code #2526.
  return {
    nextText: previousText + delta,
    deltaToEmit: delta,
  };
}

function markerPrefixLengthAtEnd(value: string, marker: string): number {
  const lowerValue = value.toLowerCase();
  const lowerMarker = marker.toLowerCase();
  const maxLength = Math.min(lowerValue.length, lowerMarker.length - 1);
  for (let length = maxLength; length > 0; length -= 1) {
    if (lowerValue.endsWith(lowerMarker.slice(0, length))) {
      return length;
    }
  }
  return 0;
}

function findCyrillicAnswerBoundary(rawText: string): number {
  const reasoningCue =
    /\b(?:the user|i should|we need|let's|actually|given|need to|i need|we should|use .*tool)\b/iu;
  if (!reasoningCue.test(rawText.slice(0, 1_500))) {
    return -1;
  }
  const searchStart = Math.min(Math.max(80, rawText.length > 500 ? 180 : 80), rawText.length);
  const cyrillicMatch = /[А-ЯЁ][А-ЯЁа-яё]/u.exec(rawText.slice(searchStart));
  return cyrillicMatch ? searchStart + cyrillicMatch.index : -1;
}

const UNO_FINAL_ANSWER_CLOSING_MARKER = "</uno_final_answer>";

/**
 * Some models (Kimi, DeepSeek) treat the opening marker as an XML tag and
 * echo a closing one after the answer. It is not part of the answer; drop it,
 * including a partially streamed prefix of it at the very end of the text.
 */
function stripFinalAnswerClosingMarker(value: string): string {
  const closingIndex = value.toLowerCase().indexOf(UNO_FINAL_ANSWER_CLOSING_MARKER);
  const withoutClosing = closingIndex >= 0 ? value.slice(0, closingIndex) : value;
  const partialLength = markerPrefixLengthAtEnd(withoutClosing, UNO_FINAL_ANSWER_CLOSING_MARKER);
  // A lone "<" at the end may be the start of anything; only trim once the
  // partial tag is unambiguous.
  const trimmed =
    partialLength >= 2
      ? withoutClosing.slice(0, withoutClosing.length - partialLength)
      : withoutClosing;
  return trimmed.replace(/\s+$/u, "");
}

export function visibleUnoAssistantTextFromRaw(rawText: string): string {
  const markerIndex = rawText.toLowerCase().indexOf(UNO_FINAL_ANSWER_MARKER);
  if (markerIndex >= 0) {
    // Any further opening / closing marker (models that echo it as a tag, or
    // repeat it) is not part of the answer either.
    return cleanUnoFinalAnswerText(
      stripFinalAnswerClosingMarker(
        rawText.slice(markerIndex + UNO_FINAL_ANSWER_MARKER.length).replace(/^[\s:：\-–—]+/u, ""),
      ),
    );
  }

  if (markerPrefixLengthAtEnd(rawText, UNO_FINAL_ANSWER_MARKER) > 0) {
    return "";
  }

  const fallbackBoundary = findCyrillicAnswerBoundary(rawText);
  return fallbackBoundary >= 0 ? rawText.slice(fallbackBoundary).replace(/^\s+/u, "") : "";
}

function isoFromEpochMs(value: number | undefined): string | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return undefined;
  }
  return new Date(value).toISOString();
}

function messageRoleForPart(
  context: OpenCodeSessionContext,
  part: Pick<Part, "messageID" | "type">,
): "assistant" | "user" | undefined {
  const known = context.messageRoleById.get(part.messageID);
  if (known) {
    return known;
  }
  return part.type === "tool" ? "assistant" : undefined;
}

function resolveVisibleAssistantDelta(input: {
  readonly context: OpenCodeSessionContext;
  readonly partId: string;
  readonly streamKind: "assistant_text" | "reasoning_text";
  readonly rawLatestText: string;
  readonly rawDeltaToEmit: string;
}): string {
  if (
    input.streamKind !== "assistant_text" ||
    !isUnoLeakyReasoningModel(input.context.activeModel)
  ) {
    return input.rawDeltaToEmit;
  }

  const previousVisible = input.context.visibleTextByPartId.get(input.partId) ?? "";
  const latestVisible = visibleUnoAssistantTextFromRaw(input.rawLatestText);
  input.context.visibleTextByPartId.set(input.partId, latestVisible);
  return latestVisible.slice(commonPrefixLength(previousVisible, latestVisible));
}

function detailFromToolPart(part: Extract<Part, { type: "tool" }>): string | undefined {
  switch (part.state.status) {
    case "completed":
      return part.state.output;
    case "error":
      return part.state.error;
    case "running":
      return part.state.title;
    default:
      return undefined;
  }
}

function toolStateCreatedAt(part: Extract<Part, { type: "tool" }>): string | undefined {
  switch (part.state.status) {
    case "running":
      return isoFromEpochMs(part.state.time.start);
    case "completed":
    case "error":
      return isoFromEpochMs(part.state.time.end);
    default:
      return undefined;
  }
}

/** Retries of one turn after its model stream stalled. */
export const OPENCODE_STALL_RETRIES = 1;
/** How long a stall retry waits for the stalled run's idle before sending. */
const OPENCODE_STALL_RETRY_IDLE_WAIT_MS = 5_000;
/** The prompt that continues a turn whose model stream stalled. */
export const OPENCODE_STALL_RETRY_PROMPT =
  "The model connection stalled and your last response was cut off. Continue the task from where you stopped; don't repeat finished steps.";

/**
 * The model stopped streaming: opencode's `chunkTimeout` / `headerTimeout`
 * (set for the Uno gateway by UnoDriver) aborted the request. In the harness
 * benchmark of 27.09.2026 such requests hung for 4–28 minutes; with the
 * timeouts the turn fails fast, and the adapter retries it once.
 */
export function isOpenCodeStreamStall(message: string): boolean {
  return /SSE read timed out|response headers timed out|ProviderHeaderTimeoutError|Model stopped responding/iu.test(
    message,
  );
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { readonly name?: unknown }).name === "MessageAbortedError"
  );
}

function sessionErrorMessage(error: unknown): string {
  if (!error || typeof error !== "object") {
    return "OpenCode session failed.";
  }
  const data = "data" in error && error.data && typeof error.data === "object" ? error.data : null;
  const message = data && "message" in data ? data.message : null;
  return typeof message === "string" && message.trim().length > 0
    ? message
    : "OpenCode session failed.";
}

function isUnoImageGenerationModel(
  model: ReturnType<typeof parseOpenCodeModelSlug> | null,
): boolean {
  if (!model || (model.providerID !== "uno" && model.providerID !== "uno-russia")) {
    return false;
  }
  return /(?:gpt-image|gpt-[\w.]+[-_ ]image|dall[-_ ]?e|imagen|gemini.*image|nano[-_ ]?banana|flux|stable[-_ ]?diffusion|sdxl|recraft|ideogram|seedream|image[-_ ]?gen|image[-_ ]?generation|image[-_ ]?preview)/i.test(
    model.modelID,
  );
}

/**
 * Uno models that still get the `<uno_final_answer>` marker instruction and
 * the visible-text filter. Kimi, MiniMax M2, Step 3.5, Qwen3 thinking and
 * "*thinking*" ids left this list on 25.09.2026: through the gateway their
 * reasoning arrives in `delta.reasoning` and opencode (1.14.48 and 1.18.32,
 * @ai-sdk/openai-compatible 2.0.41) keeps it in a separate reasoning part —
 * 0 leaks in ~120 real single- and multi-turn runs. The English "thinking
 * aloud" that users saw came from `reasoningEffort: "none"` forced by
 * UnoDriver (removed there). Gemini 3 stays until it can be checked (the
 * gateway's OpenRouter account answered 403 for Gemini at the time).
 */
function isUnoLeakyReasoningModel(model: ReturnType<typeof parseOpenCodeModelSlug> | undefined) {
  if (!model || (model.providerID !== "uno" && model.providerID !== "uno-russia")) {
    return false;
  }
  return /gemini-3(?:[._/ -]|$)/u.test(model.modelID.toLowerCase());
}

function imageMarkdownFromUrl(url: string, index: number): string {
  return `![Generated image ${index + 1}](${url})`;
}

function generatedImagePathLine(filePath: string): string {
  return `Saved: ${filePath}`;
}

async function saveGeneratedImageDataUrl(input: {
  readonly directory: string;
  readonly threadId: ThreadId;
  readonly turnId: TurnId;
  readonly url: string;
  readonly index: number;
}): Promise<string | null> {
  const parsed = parseBase64DataUrl(input.url);
  if (!parsed || !parsed.mimeType.toLowerCase().startsWith("image/")) {
    return null;
  }
  const extension = inferImageExtension({
    mimeType: parsed.mimeType,
    fileName: `generated-image-${input.index + 1}`,
  });
  const outputDir = path.join(input.directory, "uno-generated-images");
  await fs.mkdir(outputDir, { recursive: true });
  const safeThreadId = String(input.threadId).replace(/[^a-z0-9_-]+/gi, "-");
  const safeTurnId = String(input.turnId).replace(/[^a-z0-9_-]+/gi, "-");
  const outputPath = path.join(
    outputDir,
    `${safeThreadId}-${safeTurnId}-${input.index + 1}${extension}`,
  );
  await fs.writeFile(outputPath, Buffer.from(parsed.base64, "base64"));
  return outputPath;
}

function appendUnoImageGenerationPartsFromMessage(
  message: unknown,
  output: { readonly textParts: string[]; readonly imageUrls: string[] },
): void {
  if (!message || typeof message !== "object") {
    return;
  }

  const content = "content" in message ? message.content : undefined;
  if (typeof content === "string" && content.trim().length > 0) {
    output.textParts.push(content.trim());
  } else if (Array.isArray(content)) {
    for (const part of content) {
      if (!part || typeof part !== "object") continue;
      if ("text" in part && typeof part.text === "string" && part.text.trim().length > 0) {
        output.textParts.push(part.text.trim());
      }
      const imageUrl =
        "image_url" in part &&
        part.image_url &&
        typeof part.image_url === "object" &&
        "url" in part.image_url &&
        typeof part.image_url.url === "string"
          ? part.image_url.url
          : null;
      if (imageUrl) {
        output.imageUrls.push(imageUrl);
      }
    }
  }

  const images = "images" in message && Array.isArray(message.images) ? message.images : [];
  for (const image of images) {
    if (!image || typeof image !== "object") continue;
    const imageUrl =
      "image_url" in image &&
      image.image_url &&
      typeof image.image_url === "object" &&
      "url" in image.image_url &&
      typeof image.image_url.url === "string"
        ? image.image_url.url
        : null;
    if (imageUrl) {
      output.imageUrls.push(imageUrl);
    }
  }
}

function extractUnoImageGenerationOutput(response: unknown): {
  readonly textParts: ReadonlyArray<string>;
  readonly imageUrls: ReadonlyArray<string>;
} {
  const output = { textParts: [] as string[], imageUrls: [] as string[] };
  const choices =
    response &&
    typeof response === "object" &&
    "choices" in response &&
    Array.isArray(response.choices)
      ? response.choices
      : [];
  for (const choice of choices) {
    if (!choice || typeof choice !== "object") continue;
    appendUnoImageGenerationPartsFromMessage(
      "message" in choice ? choice.message : undefined,
      output,
    );
    appendUnoImageGenerationPartsFromMessage("delta" in choice ? choice.delta : undefined, output);
  }

  const uniqueImageUrls = [...new Set(output.imageUrls)];
  return {
    textParts: output.textParts,
    imageUrls: uniqueImageUrls,
  };
}

async function materializeUnoImageGenerationMarkdown(input: {
  readonly context: OpenCodeSessionContext;
  readonly turnId: TurnId;
  readonly response: unknown;
}): Promise<string> {
  const output = extractUnoImageGenerationOutput(input.response);
  const parts = [...output.textParts];
  for (const [index, url] of output.imageUrls.entries()) {
    parts.push(imageMarkdownFromUrl(url, index));
    const savedPath = await saveGeneratedImageDataUrl({
      directory: input.context.directory,
      threadId: input.context.session.threadId,
      turnId: input.turnId,
      url,
      index,
    });
    if (savedPath) {
      parts.push(generatedImagePathLine(savedPath));
    }
  }
  return parts.join("\n\n").trim();
}

function contextMessageToUnoGatewayMessage(
  message: ProviderContextMessage,
): UnoGatewayMessage | null {
  const content = message.text.trim();
  if (content.length === 0) {
    return null;
  }
  return { role: message.role, content };
}

function fitUnoGatewayMessagesToContextLimit(
  messages: ReadonlyArray<UnoGatewayMessage>,
): ReadonlyArray<UnoGatewayMessage> {
  const kept: UnoGatewayMessage[] = [];
  let totalLength = 0;
  for (const message of messages.toReversed()) {
    const nextLength = totalLength + message.content.length;
    if (kept.length > 0 && nextLength > UNO_IMAGE_CONTEXT_MAX_CHARS) {
      break;
    }
    kept.push(message);
    totalLength = nextLength;
  }
  return kept.toReversed();
}

function buildUnoImageGenerationMessages(input: {
  readonly contextMessages?: ReadonlyArray<ProviderContextMessage> | undefined;
  readonly prompt: string;
}): ReadonlyArray<UnoGatewayMessage> {
  const fromContext =
    input.contextMessages?.slice(-16).flatMap((message) => {
      const normalized = contextMessageToUnoGatewayMessage(message);
      return normalized ? [normalized] : [];
    }) ?? [];
  const messages =
    fromContext.length > 0
      ? fromContext
      : ([{ role: "user", content: input.prompt }] satisfies ReadonlyArray<UnoGatewayMessage>);
  const lastMessage = messages.at(-1);
  const prompt = input.prompt.trim();
  const withCurrentPrompt =
    prompt.length > 0 && lastMessage?.content.trim() !== prompt
      ? [...messages, { role: "user" as const, content: prompt }]
      : messages;
  return fitUnoGatewayMessagesToContextLimit(withCurrentPrompt);
}

function buildGeneratedImageContextPrefix(
  contextMessages: ReadonlyArray<ProviderContextMessage> | undefined,
): string | null {
  const generatedImageMessages =
    contextMessages
      ?.filter(
        (message) =>
          message.role === "assistant" &&
          (message.text.includes("binary image data omitted") ||
            message.text.includes("uno-generated-images")),
      )
      .slice(-3) ?? [];
  if (generatedImageMessages.length === 0) {
    return null;
  }
  const summaries = generatedImageMessages
    .map((message, index) => `${index + 1}. ${message.text.trim()}`)
    .join("\n");
  return `Previous generated image results in this chat:\n${summaries}`;
}

function buildOpenCodePromptText(input: {
  readonly text: string | undefined;
  readonly contextMessages?: ReadonlyArray<ProviderContextMessage> | undefined;
  readonly requireFinalAnswerMarker?: boolean | undefined;
}): string | undefined {
  const text = input.text?.trim();
  if (!text) {
    return undefined;
  }
  const userText = input.requireFinalAnswerMarker
    ? [
        "For this turn, do not include internal reasoning in the user-visible answer.",
        `Begin the final user-visible answer with ${UNO_FINAL_ANSWER_MARKER} on its own line.`,
        "Do not write anything user-visible before that marker.",
        "",
        text,
      ].join("\n")
    : text;
  const generatedImageContext = buildGeneratedImageContextPrefix(input.contextMessages);
  if (!generatedImageContext) {
    return userText;
  }
  return `${generatedImageContext}\n\nCurrent user request:\n${userText}`;
}

async function readUnoImageGenerationResponse(httpResponse: Response): Promise<unknown> {
  const contentType = httpResponse.headers.get("content-type") ?? "";
  if (!contentType.includes("text/event-stream") || !httpResponse.body) {
    return (await httpResponse.json().catch(() => null)) as unknown;
  }

  const reader = httpResponse.body.getReader();
  const decoder = new TextDecoder();
  const chunks: unknown[] = [];
  let buffer = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const data = line.slice("data:".length).trim();
      if (!data || data === "[DONE]") continue;
      try {
        chunks.push(JSON.parse(data));
      } catch {
        // Ignore malformed keepalive or provider-specific chunks.
      }
    }
  }
  buffer += decoder.decode();
  for (const line of buffer.split(/\r?\n/)) {
    if (!line.startsWith("data:")) continue;
    const data = line.slice("data:".length).trim();
    if (!data || data === "[DONE]") continue;
    try {
      chunks.push(JSON.parse(data));
    } catch {
      // Ignore malformed trailing chunks.
    }
  }
  return {
    choices: chunks.flatMap((chunk) => {
      if (!chunk || typeof chunk !== "object" || !("choices" in chunk)) return [];
      return Array.isArray(chunk.choices) ? chunk.choices : [];
    }),
  };
}

function unoGatewayUrlForModel(model: ReturnType<typeof parseOpenCodeModelSlug>): string | null {
  if (!model) return null;
  if (model.providerID === "uno") return UNO_GATEWAY_BASE_URL;
  if (model.providerID === "uno-russia") return UNO_RUSSIA_GATEWAY_BASE_URL;
  return null;
}

function updateProviderSession(
  context: OpenCodeSessionContext,
  patch: Partial<ProviderSession>,
  options?: {
    readonly clearActiveTurnId?: boolean;
    readonly clearLastError?: boolean;
  },
): ProviderSession {
  const nextSession = {
    ...context.session,
    ...patch,
    updatedAt: nowIso(),
  } as ProviderSession & Record<string, unknown>;
  const mutableSession = nextSession as Record<string, unknown>;
  if (options?.clearActiveTurnId) {
    delete mutableSession.activeTurnId;
  }
  if (options?.clearLastError) {
    delete mutableSession.lastError;
    delete mutableSession.lastErrorClass;
  }
  context.session = nextSession;
  return nextSession;
}

const completePromptIdle = (context: OpenCodeSessionContext): Effect.Effect<void> => {
  const promptIdle = context.promptIdle;
  context.promptIdle = undefined;
  return promptIdle ? Deferred.succeed(promptIdle, undefined).pipe(Effect.asVoid) : Effect.void;
};

const stopOpenCodeContext = Effect.fn("stopOpenCodeContext")(function* (
  context: OpenCodeSessionContext,
) {
  // Race-safe one-shot: first caller flips the flag, everyone else no-ops.
  if (yield* Ref.getAndSet(context.stopped, true)) {
    return false;
  }

  yield* completePromptIdle(context);

  // Best-effort remote abort. The scope close below tears down the local
  // handles (event-pump fiber, server-exit fiber, event-subscribe fetch),
  // but we still want to tell OpenCode that this session is done.
  yield* runOpenCodeSdk("session.abort", () =>
    context.client.session.abort({ sessionID: context.openCodeSessionId }),
  ).pipe(Effect.ignore({ log: true }));

  // Closing the session scope interrupts every fiber forked into it and
  // runs each finalizer we registered — the `AbortController.abort()` call,
  // the child-process termination, etc.
  yield* Scope.close(context.sessionScope, Exit.void);
  return true;
});

export function makeOpenCodeAdapter(
  openCodeSettings: OpenCodeSettings,
  options?: OpenCodeAdapterLiveOptions,
) {
  return Effect.gen(function* () {
    const boundInstanceId = options?.instanceId ?? ProviderInstanceId.make("opencode");
    const eventSource = options?.eventSource ?? "instance";
    const serverConfig = yield* ServerConfig;
    const openCodeRuntime = yield* OpenCodeRuntime;
    const fileSystem = yield* FileSystem.FileSystem;
    const nativeEventLogger =
      options?.nativeEventLogger ??
      (options?.nativeEventLogPath !== undefined
        ? yield* makeEventNdjsonLogger(options.nativeEventLogPath, {
            stream: "native",
          })
        : undefined);
    // Only close loggers we created. If the caller passed one in via
    // `options.nativeEventLogger`, they own its lifecycle.
    const managedNativeEventLogger =
      options?.nativeEventLogger === undefined ? nativeEventLogger : undefined;
    const runtimeEvents = yield* Queue.unbounded<ProviderRuntimeEvent>();
    const sessions = new Map<ThreadId, OpenCodeSessionContext>();
    const adapterScope = yield* Scope.Scope;

    const openEventStream = (input: {
      readonly client: OpencodeClient;
      readonly signal: AbortSignal;
    }): Effect.Effect<
      Stream.Stream<OpenCodeSubscribedEvent, OpenCodeRuntimeError>,
      OpenCodeRuntimeError
    > => {
      const { client } = input;
      const toError = (operation: string) => (cause: unknown) =>
        new OpenCodeRuntimeError({
          operation,
          detail: openCodeRuntimeErrorDetail(cause),
          cause,
        });
      // Surface transport errors instead of the SDK's silent infinite
      // in-iterator retries (which also lose events): one attempt, then the
      // iterator ends and the hub resubscribes (and reconciles).
      let lastSseError: unknown;
      const sseOptions = {
        signal: input.signal,
        sseMaxRetryAttempts: 1,
        onSseError: (error: unknown) => {
          lastSseError = error;
        },
      };
      const failOnSseError = (operation: string) =>
        Stream.suspend(() =>
          lastSseError === undefined || input.signal.aborted
            ? Stream.empty
            : Stream.fail(toError(operation)(lastSseError)),
        );
      return eventSource === "global"
        ? runOpenCodeSdk("global.event", () => client.global.event(sseOptions)).pipe(
            Effect.map((subscription) =>
              Stream.fromAsyncIterable(subscription.stream, toError("global.event")).pipe(
                Stream.map((envelope) => envelope.payload as OpenCodeSubscribedEvent),
                Stream.concat(failOnSseError("global.event")),
              ),
            ),
          )
        : runOpenCodeSdk("event.subscribe", () =>
            client.event.subscribe(undefined, sseOptions),
          ).pipe(
            Effect.map((subscription) =>
              Stream.fromAsyncIterable(subscription.stream, toError("event.subscribe")).pipe(
                Stream.concat(failOnSseError("event.subscribe")),
              ),
            ),
          );
    };

    const makeEventHub = (baseUrl: string, serverPassword?: string) => {
      // One SDK client per stream key, reused across resubscribes.
      const clients = new Map<string, OpencodeClient>();
      const clientFor = (streamKey: string) => {
        let client = clients.get(streamKey);
        if (!client) {
          client = openCodeRuntime.createOpenCodeSdkClient({
            baseUrl,
            directory: streamKey.startsWith("dir:")
              ? streamKey.slice("dir:".length)
              : serverConfig.cwd,
            ...(serverPassword ? { serverPassword } : {}),
          });
          clients.set(streamKey, client);
        }
        return client;
      };
      return makeSessionEventHub<OpenCodeSubscribedEvent, OpenCodeRuntimeError>({
        open: (streamKey, signal) => openEventStream({ client: clientFor(streamKey), signal }),
        sessionIdOf: openCodeEventSessionId,
        describeError: openCodeRuntimeErrorDetail,
        callbackScope: adapterScope,
        ...(options?.eventStreamIdleTimeoutMs !== undefined
          ? { idleTimeoutMs: options.eventStreamIdleTimeoutMs }
          : {}),
      });
    };

    // Shared servers: one `opencode serve` per distinct environment, for all
    // threads of this instance. Falls back to a server per thread when the
    // session-env plugin can't be written (the thread token would be lost).
    const sessionEnvPaths: OpenCodeSessionEnvPaths | undefined =
      options?.shareServer && !openCodeSettings.serverUrl?.trim()
        ? yield* Effect.try({
            try: () => ensureOpenCodeSessionEnvFiles(serverConfig.stateDir),
            catch: (cause) =>
              new OpenCodeRuntimeError({
                operation: "sessionEnv.setup",
                detail: openCodeRuntimeErrorDetail(cause),
                cause,
              }),
          }).pipe(
            Effect.catch((error) =>
              Effect.logWarning("opencode.shared-server.disabled", {
                reason: "session-env plugin could not be written",
                detail: error.detail,
              }).pipe(Effect.as(undefined)),
            ),
          )
        : undefined;
    interface SharedOpenCodeServer {
      readonly url: string;
      readonly exitCode: Effect.Effect<number, never>;
      readonly endedBecause?: Effect.Effect<string | null>;
      readonly events: SessionEventHub<OpenCodeSubscribedEvent>;
    }
    const serverPool =
      sessionEnvPaths !== undefined
        ? yield* makeSharedProcessPool<string, SharedOpenCodeServer, OpenCodeRuntimeError>({
            lingerMs: options?.sharedServerLingerMs ?? DEFAULT_SHARED_SERVER_LINGER_MS,
            awaitExit: (server) => server.exitCode,
          })
        : undefined;
    const startSharedServer = (binaryPath: string, environment: NodeJS.ProcessEnv) =>
      Effect.gen(function* () {
        const server = yield* openCodeRuntime.startOpenCodeServerProcess({
          binaryPath,
          environment,
        });
        yield* Effect.logInfo("opencode.shared-server.started", {
          instanceId: boundInstanceId,
          url: server.url,
        });
        const events = yield* makeEventHub(server.url);
        return {
          url: server.url,
          exitCode: server.exitCode,
          ...(server.endedBecause ? { endedBecause: server.endedBecause } : {}),
          events,
        } satisfies SharedOpenCodeServer;
      });

    // Layer-level finalizer: when the adapter layer shuts down, stop every
    // session. Each session's `Scope.close` tears down its spawned OpenCode
    // server (via the `ChildProcessSpawner` finalizer installed in
    // `startOpenCodeServerProcess`) and interrupts the forked event/exit
    // fibers. Consumers that can't reason about Effect scopes therefore
    // cannot leak OpenCode child processes by forgetting to call `stopAll`.
    yield* Effect.addFinalizer(() =>
      Effect.gen(function* () {
        const contexts = [...sessions.values()];
        sessions.clear();
        // `ignoreCause` swallows both typed failures (none here) and defects
        // from throwing scope finalizers so a sibling's death can't interrupt
        // the remaining cleanups.
        yield* Effect.forEach(
          contexts,
          (context) => Effect.ignoreCause(stopOpenCodeContext(context)),
          { concurrency: "unbounded", discard: true },
        );
        // Close the logger AFTER session teardown so any final lifecycle
        // events emitted during shutdown still get written. `close` flushes
        // the `Logger.batched` window and closes each per-thread
        // `RotatingFileSink` handle owned by the logger's internal scope.
        if (managedNativeEventLogger !== undefined) {
          yield* managedNativeEventLogger.close();
        }
      }).pipe(Effect.ensuring(Queue.shutdown(runtimeEvents))),
    );

    const emit = (event: ProviderRuntimeEvent) =>
      Queue.offer(runtimeEvents, event).pipe(Effect.asVoid);
    const writeNativeEvent = (
      threadId: ThreadId,
      event: {
        readonly observedAt: string;
        readonly event: Record<string, unknown>;
      },
    ) => (nativeEventLogger ? nativeEventLogger.write(event, threadId) : Effect.void);
    const writeNativeEventBestEffort = (
      threadId: ThreadId,
      event: {
        readonly observedAt: string;
        readonly event: Record<string, unknown>;
      },
    ) => writeNativeEvent(threadId, event).pipe(Effect.catchCause(() => Effect.void));

    const completeActiveTurn = Effect.fn("completeOpenCodeActiveTurn")(function* (
      context: OpenCodeSessionContext,
      input: {
        readonly state: "completed" | "failed" | "interrupted" | "cancelled";
        readonly raw?: unknown;
        readonly errorMessage?: string;
      },
    ) {
      const turnId = context.activeTurnId;
      if (!turnId) {
        yield* completePromptIdle(context);
        return;
      }

      context.activeTurnId = undefined;
      context.activeAgent = undefined;
      context.activeModel = undefined;
      context.activeVariant = undefined;
      updateProviderSession(context, { status: "ready" }, { clearActiveTurnId: true });
      yield* completePromptIdle(context);
      yield* emit({
        ...(yield* buildEventBase({
          threadId: context.session.threadId,
          turnId,
          raw: input.raw,
        })),
        type: "turn.completed",
        payload: {
          state: input.state,
          ...(input.errorMessage ? { errorMessage: input.errorMessage } : {}),
        },
      });
    });

    const runUnoImageGenerationTurn = Effect.fn("runUnoImageGenerationTurn")(function* (input: {
      readonly context: OpenCodeSessionContext;
      readonly turnId: TurnId;
      readonly model: NonNullable<ReturnType<typeof parseOpenCodeModelSlug>>;
      readonly prompt: string;
      readonly contextMessages?: ReadonlyArray<ProviderContextMessage> | undefined;
    }) {
      const gatewayBaseUrl = unoGatewayUrlForModel(input.model);
      const apiKey = options?.environment?.UNO_API_KEY?.trim();
      if (!gatewayBaseUrl || !apiKey) {
        const message = !gatewayBaseUrl
          ? "Image generation is only available for Uno image-generation models."
          : "Uno API key is missing.";
        updateProviderSession(
          input.context,
          {
            status: "error",
            lastError: message,
            lastErrorClass: "validation_error",
          },
          { clearActiveTurnId: true },
        );
        yield* emit({
          ...(yield* buildEventBase({
            threadId: input.context.session.threadId,
            turnId: input.turnId,
          })),
          type: "runtime.error",
          payload: {
            message,
            class: "validation_error",
          },
        });
        yield* completeActiveTurn(input.context, { state: "failed", errorMessage: message });
        return;
      }

      const responseExit = yield* Effect.exit(
        Effect.tryPromise({
          try: async () => {
            const httpResponse = await fetch(
              `${gatewayBaseUrl.replace(/\/$/, "")}/chat/completions`,
              {
                method: "POST",
                headers: {
                  Authorization: `Bearer ${apiKey}`,
                  "Content-Type": "application/json",
                },
                body: JSON.stringify({
                  model: input.model.modelID,
                  messages: buildUnoImageGenerationMessages({
                    contextMessages: input.contextMessages,
                    prompt: input.prompt,
                  }),
                  modalities: ["image", "text"],
                  stream: true,
                }),
              },
            );
            const body = await readUnoImageGenerationResponse(httpResponse);
            if (!httpResponse.ok) {
              const message =
                body && typeof body === "object" && "error" in body
                  ? JSON.stringify(body.error)
                  : `Uno image generation failed with HTTP ${httpResponse.status}.`;
              throw new Error(message);
            }
            return body;
          },
          catch: (cause) =>
            new ProviderAdapterRequestError({
              provider: PROVIDER,
              method: "uno.imageGeneration",
              detail: cause instanceof Error ? cause.message : String(cause),
              cause,
            }),
        }),
      );
      if (Exit.isFailure(responseExit)) {
        const error = Cause.squash(responseExit.cause);
        const detail =
          error &&
          typeof error === "object" &&
          "_tag" in error &&
          error._tag === "ProviderAdapterRequestError" &&
          "detail" in error &&
          typeof error.detail === "string"
            ? error.detail
            : error instanceof Error
              ? error.message
              : String(error);
        const message = normalizeUnoBillingErrorMessage(detail);
        updateProviderSession(
          input.context,
          {
            status: "error",
            lastError: message,
            lastErrorClass: classifyProviderErrorDetail(detail),
          },
          { clearActiveTurnId: true },
        );
        yield* emit({
          ...(yield* buildEventBase({
            threadId: input.context.session.threadId,
            turnId: input.turnId,
          })),
          type: "runtime.error",
          payload: {
            message,
            class: classifyProviderErrorDetail(detail),
            detail,
          },
        });
        yield* completeActiveTurn(input.context, { state: "failed", errorMessage: message });
        return;
      }
      const response = responseExit.value;

      const markdown = yield* Effect.promise(() =>
        materializeUnoImageGenerationMarkdown({
          context: input.context,
          turnId: input.turnId,
          response,
        }),
      );
      if (markdown.length === 0) {
        const message = "Uno image generation returned no image.";
        updateProviderSession(
          input.context,
          {
            status: "error",
            lastError: message,
            lastErrorClass: "provider_error",
          },
          { clearActiveTurnId: true },
        );
        yield* emit({
          ...(yield* buildEventBase({
            threadId: input.context.session.threadId,
            turnId: input.turnId,
            raw: response,
          })),
          type: "runtime.error",
          payload: {
            message,
            class: "provider_error",
            detail: response,
          },
        });
        yield* completeActiveTurn(input.context, { state: "failed", errorMessage: message });
        return;
      }

      const itemId = `uno-image:${input.turnId}`;
      yield* emit({
        ...(yield* buildEventBase({
          threadId: input.context.session.threadId,
          turnId: input.turnId,
          itemId,
          raw: response,
        })),
        type: "content.delta",
        payload: {
          streamKind: "assistant_text",
          delta: markdown,
        },
      });
      yield* emit({
        ...(yield* buildEventBase({
          threadId: input.context.session.threadId,
          turnId: input.turnId,
          itemId,
          raw: response,
        })),
        type: "item.completed",
        payload: {
          itemType: "assistant_message",
          status: "completed",
          detail: markdown,
        },
      });
      yield* completeActiveTurn(input.context, { state: "completed", raw: response });
    });

    const emitUnexpectedExit = Effect.fn("emitUnexpectedExit")(function* (
      context: OpenCodeSessionContext,
      seenAs: string,
    ) {
      // Atomic one-shot: two fibers can race here (the event-pump on stream
      // failure and the server-exit watcher). `getAndSet` flips the flag in
      // a single step so the loser observes `true` and returns; a plain
      // `Ref.get` would let both racers slip past and emit duplicates.
      if (yield* Ref.getAndSet(context.stopped, true)) {
        return;
      }
      // Stopped by us for its memory: say that, not "the stream closed".
      const endedBecause = context.server.endedBecause ? yield* context.server.endedBecause : null;
      const message = endedBecause ?? seenAs;
      yield* completePromptIdle(context);
      const turnId = context.activeTurnId;
      sessions.delete(context.session.threadId);
      // Emit lifecycle events BEFORE tearing down the scope. The exit watcher
      // runs this inside a fiber forked via `Effect.forkIn(context.sessionScope)`;
      // closing that scope triggers the fiber-interrupt finalizer, so any
      // subsequent yield point would unwind and silently drop these emits.
      //
      // An idle thread loses nothing when its server goes away: the next
      // message resumes the same OpenCode session (resume cursor). Only a
      // thread with a turn in flight is told about the failure.
      if (turnId !== undefined) {
        yield* emit({
          ...(yield* buildEventBase({
            threadId: context.session.threadId,
            turnId,
          })),
          type: "runtime.error",
          payload: {
            message,
            class: "transport_error",
          },
        }).pipe(Effect.ignore);
      }
      yield* emit({
        ...(yield* buildEventBase({
          threadId: context.session.threadId,
          turnId,
        })),
        type: "session.exited",
        payload: {
          reason: message,
          recoverable: turnId === undefined,
          exitKind: "error",
        },
      }).pipe(Effect.ignore);
      // Inline the teardown that `stopOpenCodeContext` would do; we can't
      // delegate to it because our `getAndSet` above already flipped the
      // one-shot guard, so the call would no-op.
      yield* runOpenCodeSdk("session.abort", () =>
        context.client.session.abort({ sessionID: context.openCodeSessionId }),
      ).pipe(Effect.ignore({ log: true }));
      yield* Scope.close(context.sessionScope, Exit.void);
    });

    /** Emit content.delta and item.completed events for an assistant text part. */
    const emitAssistantTextDelta = Effect.fn("emitAssistantTextDelta")(function* (
      context: OpenCodeSessionContext,
      part: Part,
      turnId: TurnId | undefined,
      raw: unknown,
    ) {
      const text = textFromPart(part);
      if (text === undefined || context.compactionMessageIds.has(part.messageID)) {
        return;
      }
      const previousText = context.emittedTextByPartId.get(part.id);
      const { latestText, deltaToEmit } = mergeOpenCodeAssistantText(previousText, text);
      context.emittedTextByPartId.set(part.id, latestText);
      if (latestText !== text) {
        context.partById.set(
          part.id,
          (part.type === "text" || part.type === "reasoning"
            ? { ...part, text: latestText }
            : part) satisfies Part,
        );
      }
      const streamKind = resolveTextStreamKind(part);
      const visibleDeltaToEmit = resolveVisibleAssistantDelta({
        context,
        partId: part.id,
        streamKind,
        rawLatestText: latestText,
        rawDeltaToEmit: deltaToEmit,
      });
      if (visibleDeltaToEmit.length > 0) {
        yield* emit({
          ...(yield* buildEventBase({
            threadId: context.session.threadId,
            turnId,
            itemId: part.id,
            createdAt:
              part.type === "text" || part.type === "reasoning"
                ? isoFromEpochMs(part.time?.start)
                : undefined,
            raw,
          })),
          type: "content.delta",
          payload: {
            streamKind,
            delta: visibleDeltaToEmit,
          },
        });
      }

      if (
        part.type === "text" &&
        part.time?.end !== undefined &&
        !context.completedAssistantPartIds.has(part.id)
      ) {
        context.completedAssistantPartIds.add(part.id);
        const completedText = isUnoLeakyReasoningModel(context.activeModel)
          ? visibleUnoAssistantTextFromRaw(latestText)
          : cleanUnoFinalAnswerText(latestText);
        yield* emit({
          ...(yield* buildEventBase({
            threadId: context.session.threadId,
            turnId,
            itemId: part.id,
            createdAt: isoFromEpochMs(part.time.end),
            raw,
          })),
          type: "item.completed",
          payload: {
            itemType: "assistant_message",
            status: "completed",
            title: "Assistant message",
            // The completed text is the fallback message body when no delta
            // made it through: for a leaky reasoning model that must be the
            // visible answer, never the raw thinking with the marker.
            ...(completedText.length > 0 ? { detail: completedText } : {}),
          },
        });
      }
    });

    /**
     * The model stream of the active turn stalled: instead of failing the
     * turn, ask the same model to continue — once per turn. Waits for the
     * stalled run's idle (or {@link OPENCODE_STALL_RETRY_IDLE_WAIT_MS}) so the
     * continuation is not sent into a session that is still busy. `false`
     * when this error is not retried (the caller fails the turn as before).
     */
    const retryStalledTurn = Effect.fn("retryStalledOpenCodeTurn")(function* (
      context: OpenCodeSessionContext,
      rawMessage: string,
      raw: unknown,
    ) {
      const turnId = context.activeTurnId;
      const model = context.activeModel;
      if (!turnId || !model || !isOpenCodeStreamStall(rawMessage)) return false;
      const previous = context.stallRetry?.turnId === turnId ? context.stallRetry.attempts : 0;
      if (previous >= OPENCODE_STALL_RETRIES) return false;
      context.stallRetry = { turnId, attempts: previous + 1, awaitingIdle: true };
      yield* emit({
        ...(yield* buildEventBase({ threadId: context.session.threadId, turnId, raw })),
        type: "runtime.warning",
        payload: {
          message: "The model stopped responding. Retrying once…",
          detail: rawMessage,
        },
      });
      const agent = context.activeAgent;
      const variant = context.activeVariant;
      yield* Effect.gen(function* () {
        for (let waited = 0; waited < OPENCODE_STALL_RETRY_IDLE_WAIT_MS; waited += 100) {
          if (context.stallRetry?.turnId !== turnId || !context.stallRetry.awaitingIdle) break;
          yield* Effect.sleep("100 millis");
        }
        if (context.activeTurnId !== turnId) return;
        if (context.stallRetry?.turnId === turnId) context.stallRetry.awaitingIdle = false;
        const sent = yield* Effect.exit(
          runOpenCodeSdk("session.promptAsync", () =>
            context.client.session.promptAsync({
              sessionID: context.openCodeSessionId,
              model,
              ...(agent ? { agent } : {}),
              ...(variant ? { variant } : {}),
              parts: [{ type: "text" as const, text: OPENCODE_STALL_RETRY_PROMPT }],
            }),
          ),
        );
        if (Exit.isFailure(sent) && context.activeTurnId === turnId) {
          yield* completeActiveTurn(context, {
            state: "failed",
            errorMessage: normalizeUnoBillingErrorMessage(rawMessage),
          });
        } else if (Exit.isSuccess(sent) && context.activeTurnId === turnId) {
          // A fresh run of the same turn: reconciliation must again wait for
          // it to go busy (or age) before trusting an idle status.
          context.busyObservedTurnId = undefined;
          context.promptAccepted = { turnId, at: yield* Clock.currentTimeMillis };
        }
      }).pipe(Effect.forkIn(context.sessionScope));
      return true;
    });

    /**
     * In full-access mode an approval must never block the turn: OpenCode can
     * still ask (agent-level `ask` rules such as `doom_loop`, subagent
     * sessions that don't inherit the session ruleset, ...). Reply `once` on
     * the user's behalf. Returns `false` when the request still needs a
     * human — not full-access, or the auto-reply failed — so the caller
     * falls back to surfacing it in the UI.
     */
    const autoApproveInFullAccess = Effect.fn("autoApproveInFullAccess")(function* (
      context: OpenCodeSessionContext,
      request: PermissionRequest,
    ) {
      if (
        context.computerWorkspace !== undefined &&
        isOpenCodeLocalPermission(request.permission)
      ) {
        yield* Effect.logInfo("opencode.computer-workspace.blocked-local-tool", {
          threadId: context.session.threadId,
          permission: request.permission,
        });
        yield* Effect.exit(
          runOpenCodeSdk("permission.reply", () =>
            context.client.permission.reply({
              requestID: request.id,
              reply: "reject",
            }),
          ),
        );
        return true;
      }
      if (context.session.runtimeMode !== "full-access") {
        return false;
      }
      const replyExit = yield* Effect.exit(
        runOpenCodeSdk("permission.reply", () =>
          context.client.permission.reply({
            requestID: request.id,
            reply: "once",
          }),
        ),
      );
      if (Exit.isFailure(replyExit)) {
        yield* Effect.logWarning("OpenCode full-access auto-approve failed", {
          threadId: context.session.threadId,
          requestId: request.id,
          permission: request.permission,
          cause: openCodeRuntimeErrorDetail(Cause.squash(replyExit.cause)),
        });
        return false;
      }
      return true;
    });

    /**
     * Whether `sessionId` descends from the main session. Fast path is the
     * set fed by `session.created`; when that event was missed (stream
     * reconnect, subscription started late) walk the `parentID` chain via
     * `session.get` and cache the verdict.
     */
    const isChildSession = Effect.fn("isChildSession")(function* (
      context: OpenCodeSessionContext,
      sessionId: string,
    ) {
      if (context.childSessionIds.has(sessionId)) {
        return true;
      }
      if (context.foreignSessionIds.has(sessionId)) {
        return false;
      }
      const chain: string[] = [];
      let cursor: string | undefined = sessionId;
      for (
        let depth = 0;
        cursor !== undefined && depth < OPENCODE_CHILD_SESSION_MAX_DEPTH;
        depth++
      ) {
        if (cursor === context.openCodeSessionId || context.childSessionIds.has(cursor)) {
          for (const id of chain) context.childSessionIds.add(id);
          return true;
        }
        if (context.foreignSessionIds.has(cursor)) {
          break;
        }
        chain.push(cursor);
        const lookupId: string = cursor;
        const lookup = yield* Effect.exit(
          runOpenCodeSdk("session.get", () => context.client.session.get({ sessionID: lookupId })),
        );
        if (Exit.isFailure(lookup)) {
          // Unknown — don't cache, a later event may succeed.
          return false;
        }
        cursor = lookup.value.data?.parentID;
      }
      if (context.foreignSessionIds.size >= OPENCODE_FOREIGN_SESSION_CACHE_LIMIT) {
        context.foreignSessionIds.clear();
      }
      for (const id of chain) context.foreignSessionIds.add(id);
      return false;
    });

    const handleSubscribedEvent = Effect.fn("handleSubscribedEvent")(function* (
      context: OpenCodeSessionContext,
      event: OpenCodeSubscribedEvent,
    ) {
      trackChildSession(context, event);
      const payloadSessionId =
        "properties" in event ? (event.properties as { sessionID?: unknown }).sessionID : undefined;
      if (payloadSessionId !== context.openCodeSessionId) {
        // Subagent sessions: only their approvals / questions are routed —
        // their text and tool parts belong to the `task` tool card.
        if (
          typeof payloadSessionId !== "string" ||
          !OPENCODE_CHILD_ROUTED_EVENT_TYPES.has(event.type) ||
          !(yield* isChildSession(context, payloadSessionId))
        ) {
          return;
        }
      }

      const turnId = context.activeTurnId;
      yield* writeNativeEventBestEffort(context.session.threadId, {
        observedAt: nowIso(),
        event: {
          provider: PROVIDER,
          threadId: context.session.threadId,
          providerThreadId: context.openCodeSessionId,
          type: event.type,
          ...(turnId ? { turnId } : {}),
          payload: event,
        },
      });

      switch (event.type) {
        case "message.updated": {
          const info = event.properties.info;
          context.messageRoleById.set(info.id, info.role);
          if (
            info.role === "assistant" &&
            (info.summary === true || info.mode === "compaction") &&
            !context.compactionMessageIds.has(info.id)
          ) {
            context.compactionMessageIds.add(info.id);
            yield* emit({
              ...(yield* buildEventBase({
                threadId: context.session.threadId,
                turnId,
                raw: event,
              })),
              type: "thread.state.changed",
              payload: { state: "compacted" },
            });
          }
          if (info.role === "assistant") {
            for (const part of context.partById.values()) {
              if (part.messageID !== event.properties.info.id) {
                continue;
              }
              yield* emitAssistantTextDelta(context, part, turnId, event);
            }
          }
          break;
        }

        case "message.removed": {
          context.messageRoleById.delete(event.properties.messageID);
          break;
        }

        case "message.part.delta": {
          const delta = event.properties.delta;
          if (
            typeof delta !== "string" ||
            delta.length === 0 ||
            context.compactionMessageIds.has(event.properties.messageID)
          ) {
            break;
          }
          const existingPart = context.partById.get(event.properties.partID);
          // New uno-code (>=1.14.48) emits `message.part.delta` without a
          // preceding `message.part.updated`, so `partById` may be empty.
          // Fall back to the event's `field` to pick the stream kind; for
          // text/reasoning the role is always assistant.
          let streamKind: "assistant_text" | "reasoning_text";
          if (existingPart) {
            const role = messageRoleForPart(context, existingPart);
            if (role !== "assistant") {
              break;
            }
            streamKind = resolveTextStreamKind(existingPart);
          } else {
            const field = (event.properties as { readonly field?: unknown }).field;
            if (field === "reasoning") {
              streamKind = "reasoning_text";
            } else if (field === "text") {
              streamKind = "assistant_text";
            } else {
              break;
            }
          }
          const previousText =
            context.emittedTextByPartId.get(event.properties.partID) ??
            (existingPart ? (textFromPart(existingPart) ?? "") : "");
          const { nextText, deltaToEmit } = appendOpenCodeAssistantTextDelta(previousText, delta);
          if (deltaToEmit.length === 0) {
            break;
          }
          context.emittedTextByPartId.set(event.properties.partID, nextText);
          if (existingPart && (existingPart.type === "text" || existingPart.type === "reasoning")) {
            context.partById.set(event.properties.partID, {
              ...existingPart,
              text: nextText,
            });
          }
          const visibleDeltaToEmit = resolveVisibleAssistantDelta({
            context,
            partId: event.properties.partID,
            streamKind,
            rawLatestText: nextText,
            rawDeltaToEmit: deltaToEmit,
          });
          if (visibleDeltaToEmit.length === 0) {
            break;
          }
          yield* emit({
            ...(yield* buildEventBase({
              threadId: context.session.threadId,
              turnId,
              itemId: event.properties.partID,
              raw: event,
            })),
            type: "content.delta",
            payload: {
              streamKind,
              delta: visibleDeltaToEmit,
            },
          });
          break;
        }

        case "message.part.updated": {
          const part = event.properties.part;
          context.partById.set(part.id, part);
          const messageRole = messageRoleForPart(context, part);

          if (messageRole === "assistant") {
            yield* emitAssistantTextDelta(context, part, turnId, event);
          }

          if (part.type === "tool") {
            const itemType = toToolLifecycleItemType(part.tool);
            const title =
              part.state.status === "running" ? (part.state.title ?? part.tool) : part.tool;
            const detail = detailFromToolPart(part);
            const payload = {
              itemType,
              ...(part.state.status === "error"
                ? { status: "failed" as const }
                : part.state.status === "completed"
                  ? { status: "completed" as const }
                  : { status: "inProgress" as const }),
              ...(title ? { title } : {}),
              ...(detail ? { detail } : {}),
              data: {
                tool: part.tool,
                state: part.state,
              },
            };
            const runtimeEvent: ProviderRuntimeEvent = {
              ...(yield* buildEventBase({
                threadId: context.session.threadId,
                turnId,
                itemId: part.callID,
                createdAt: toolStateCreatedAt(part),
                raw: event,
              })),
              type:
                part.state.status === "pending"
                  ? "item.started"
                  : part.state.status === "completed" || part.state.status === "error"
                    ? "item.completed"
                    : "item.updated",
              payload,
            };
            appendTurnItem(context, turnId, part);
            yield* emit(runtimeEvent);
          }
          break;
        }

        case "permission.asked": {
          if (yield* autoApproveInFullAccess(context, event.properties)) {
            break;
          }
          context.pendingPermissions.set(event.properties.id, event.properties);
          yield* emit({
            ...(yield* buildEventBase({
              threadId: context.session.threadId,
              turnId,
              requestId: event.properties.id,
              raw: event,
            })),
            type: "request.opened",
            payload: {
              requestType: mapPermissionToRequestType(event.properties.permission),
              detail: describeOpenCodePermission(
                event.properties.permission,
                event.properties.patterns,
              ),
              args: event.properties.metadata,
            },
          });
          break;
        }

        case "permission.replied": {
          const request = context.pendingPermissions.get(event.properties.requestID);
          if (!request) {
            // Auto-approved (full-access) or not ours: nothing was opened in
            // the UI, so there is nothing to resolve.
            break;
          }
          context.pendingPermissions.delete(event.properties.requestID);
          yield* emit({
            ...(yield* buildEventBase({
              threadId: context.session.threadId,
              turnId,
              requestId: event.properties.requestID,
              raw: event,
            })),
            type: "request.resolved",
            payload: {
              requestType: mapPermissionToRequestType(request.permission),
              decision: mapPermissionDecision(event.properties.reply),
            },
          });
          break;
        }

        case "question.asked": {
          context.pendingQuestions.set(event.properties.id, event.properties);
          yield* emit({
            ...(yield* buildEventBase({
              threadId: context.session.threadId,
              turnId,
              requestId: event.properties.id,
              raw: event,
            })),
            type: "user-input.requested",
            payload: {
              questions: normalizeQuestionRequest(event.properties),
            },
          });
          break;
        }

        case "question.replied": {
          const request = context.pendingQuestions.get(event.properties.requestID);
          context.pendingQuestions.delete(event.properties.requestID);
          const answers = Object.fromEntries(
            (request?.questions ?? []).map((question, index) => [
              openCodeQuestionId(index, question),
              event.properties.answers[index]?.join(", ") ?? "",
            ]),
          );
          yield* emit({
            ...(yield* buildEventBase({
              threadId: context.session.threadId,
              turnId,
              requestId: event.properties.requestID,
              raw: event,
            })),
            type: "user-input.resolved",
            payload: { answers },
          });
          break;
        }

        case "question.rejected": {
          context.pendingQuestions.delete(event.properties.requestID);
          yield* emit({
            ...(yield* buildEventBase({
              threadId: context.session.threadId,
              turnId,
              requestId: event.properties.requestID,
              raw: event,
            })),
            type: "user-input.resolved",
            payload: { answers: {} },
          });
          break;
        }

        case "session.status": {
          if (event.properties.status.type === "busy" && turnId) {
            context.busyObservedTurnId = turnId;
          }
          if (event.properties.status.type === "busy") {
            updateProviderSession(context, {
              status: "running",
              activeTurnId: turnId,
            });
          }

          if (event.properties.status.type === "retry") {
            yield* emit({
              ...(yield* buildEventBase({
                threadId: context.session.threadId,
                turnId,
                raw: event,
              })),
              type: "runtime.warning",
              payload: {
                message: event.properties.status.message,
                detail: event.properties.status,
              },
            });
            break;
          }

          if (event.properties.status.type === "idle" && turnId) {
            if (context.stallRetry?.turnId === turnId && context.stallRetry.awaitingIdle) {
              // The stalled run is over; the retry continues this turn.
              context.stallRetry.awaitingIdle = false;
              break;
            }
            yield* completeActiveTurn(context, { state: "completed", raw: event });
          }
          break;
        }

        case "session.error": {
          // Stop comes back as an error: a turn the person stopped hasn't failed.
          if (isAbortError(event.properties.error)) {
            yield* endTurnAborted(context, "Interrupted by user.");
            break;
          }
          const rawMessage = sessionErrorMessage(event.properties.error);
          if (yield* retryStalledTurn(context, rawMessage, event)) {
            break;
          }
          const message = normalizeUnoBillingErrorMessage(rawMessage);
          const errorClass = classifyProviderErrorDetail(rawMessage);
          const activeTurnId = context.activeTurnId;
          context.activeTurnId = undefined;
          context.activeAgent = undefined;
          context.activeModel = undefined;
          context.activeVariant = undefined;
          updateProviderSession(
            context,
            {
              status: "error",
              lastError: message,
              lastErrorClass: errorClass,
            },
            { clearActiveTurnId: true },
          );
          yield* completePromptIdle(context);
          if (activeTurnId) {
            yield* emit({
              ...(yield* buildEventBase({
                threadId: context.session.threadId,
                turnId: activeTurnId,
                raw: event,
              })),
              type: "turn.completed",
              payload: {
                state: "failed",
                errorMessage: message,
              },
            });
          }
          yield* emit({
            ...(yield* buildEventBase({
              threadId: context.session.threadId,
              raw: event,
            })),
            type: "runtime.error",
            payload: {
              message,
              class: errorClass,
              detail: event.properties.error,
            },
          });
          break;
        }

        default:
          break;
      }
    });

    /**
     * Events published while the SSE stream was down are lost (OpenCode's
     * event stream has no replay), most importantly the `session.status:
     * idle` that ends a turn. After every (re)subscribe ask OpenCode directly
     * and complete the active turn if the session is already idle.
     */
    const reconcileSessionStatus = Effect.fn("reconcileOpenCodeSessionStatus")(function* (
      context: OpenCodeSessionContext,
    ) {
      const turnId = context.activeTurnId;
      const accepted = context.promptAccepted;
      if (!turnId || accepted?.turnId !== turnId) {
        return;
      }
      if (
        context.busyObservedTurnId !== turnId &&
        (yield* Clock.currentTimeMillis) - accepted.at < OPENCODE_RECONCILE_MIN_TURN_AGE_MS
      ) {
        return;
      }
      const statusExit = yield* Effect.exit(
        runOpenCodeSdk("session.status", () => context.client.session.status()),
      );
      if (Exit.isFailure(statusExit)) {
        yield* Effect.logWarning("OpenCode session.status reconcile failed", {
          threadId: context.session.threadId,
          cause: openCodeRuntimeErrorDetail(Cause.squash(statusExit.cause)),
        });
        return;
      }
      // OpenCode drops idle sessions from the status map.
      const status = statusExit.value.data?.[context.openCodeSessionId] ?? { type: "idle" };
      if (status.type !== "idle" || context.activeTurnId !== turnId) {
        return;
      }
      if (context.stallRetry?.turnId === turnId && context.stallRetry.awaitingIdle) {
        // The stalled run is over; the stall retry continues this turn.
        context.stallRetry.awaitingIdle = false;
        return;
      }
      yield* Effect.logWarning("OpenCode session went idle while the event stream was down", {
        threadId: context.session.threadId,
        turnId,
      });
      yield* completeActiveTurn(context, {
        state: "completed",
        raw: { source: "session.status.reconcile", status },
      });
    });

    const startEventPump = Effect.fn("startEventPump")(function* (context: OpenCodeSessionContext) {
      // The hub owns the SSE subscription (one per server and stream, shared
      // by every session on that server); unsubscribing on scope close is the
      // only per-session bookkeeping.
      const unsubscribe = yield* context.events.subscribe({
        streamKey: eventSource === "global" ? "global" : `dir:${context.directory}`,
        sessionId: context.openCodeSessionId,
        subscriber: {
          onEvent: (event) => handleSubscribedEvent(context, event),
          // Subagent (child) sessions carry their own session id, so the hub
          // can't route them to us: claim their lifecycle + approval events.
          onUnroutedEvent: (event) =>
            OPENCODE_CHILD_SESSION_LIFECYCLE_EVENT_TYPES.has(event.type) ||
            OPENCODE_CHILD_ROUTED_EVENT_TYPES.has(event.type)
              ? handleSubscribedEvent(context, event)
              : Effect.void,
          onStreamLive: () => reconcileSessionStatus(context),
          onStreamDisconnected: (info) =>
            writeNativeEventBestEffort(context.session.threadId, {
              observedAt: nowIso(),
              event: {
                provider: PROVIDER,
                threadId: context.session.threadId,
                providerThreadId: context.openCodeSessionId,
                type: "t3.event_stream.disconnected",
                payload: info,
              },
            }),
          onClosed: (detail) =>
            Effect.gen(function* () {
              if (yield* Ref.get(context.stopped)) return;
              yield* emitUnexpectedExit(context, detail);
            }),
        },
      });
      yield* Scope.addFinalizer(context.sessionScope, unsubscribe);

      if (!context.server.external && context.server.exitCode !== null) {
        yield* context.server.exitCode.pipe(
          Effect.flatMap((code) =>
            Effect.gen(function* () {
              if (yield* Ref.get(context.stopped)) {
                return;
              }
              yield* emitUnexpectedExit(context, `OpenCode server exited unexpectedly (${code}).`);
            }),
          ),
          Effect.forkIn(context.sessionScope),
        );
      }
    });

    const startSession: OpenCodeAdapterShape["startSession"] = Effect.fn("startSession")(
      function* (input) {
        const binaryPath = openCodeSettings.binaryPath;
        const serverUrl = openCodeSettings.serverUrl;
        const serverPassword = openCodeSettings.serverPassword;
        const directory = input.cwd ?? serverConfig.cwd;
        const existing = sessions.get(input.threadId);
        if (existing) {
          yield* stopOpenCodeContext(existing);
          sessions.delete(input.threadId);
        }

        const resumeFrom = readOpenCodeResumeCursor(input.resumeCursor);
        const started = yield* Effect.gen(function* () {
          const sessionScope = yield* Scope.make();
          const startedExit = yield* Effect.exit(
            Effect.gen(function* () {
              const bridgeOverlay =
                options?.bridgeEnvironment?.({ threadId: input.threadId, cwd: directory }) ?? {};
              // opencode не читает `.mcp.json` из cwd (формат Claude Code) —
              // подмешиваем его серверы в OPENCODE_CONFIG_CONTENT. Так
              // диспетчер-ассистент получает свой uno-manager. Внешний
              // `serverUrl` живёт со своим env — ему не передаём.
              // Only an assistant's own workspace (AssistantService writes the
              // marker): a cloned repo's `.mcp.json` must not start its
              // servers in an ordinary chat without anyone asking.
              const inAssistantWorkspace = yield* fileSystem
                .exists(path.join(directory, ".uno-assistant.json"))
                .pipe(Effect.orElseSucceed(() => false));
              const mcpOverlay =
                serverUrl?.trim() || !inAssistantWorkspace
                  ? {}
                  : yield* projectMcpConfigOverlay({
                      cwd: directory,
                      existingConfigContent:
                        bridgeOverlay.OPENCODE_CONFIG_CONTENT ??
                        (options?.environment ?? process.env).OPENCODE_CONFIG_CONTENT,
                    }).pipe(Effect.provideService(FileSystem.FileSystem, fileSystem));
              const sessionOverlay: Record<string, string> = { ...bridgeOverlay, ...mcpOverlay };
              let server: OpenCodeServerConnection;
              let events: SessionEventHub<OpenCodeSubscribedEvent>;
              let sessionShellEnv: Record<string, string> | undefined;
              if (serverPool !== undefined && sessionEnvPaths !== undefined && !serverUrl?.trim()) {
                // Shared server: the thread-specific variables go to the
                // session-env plugin, everything else keys the pool.
                const { configContent, shellEnv } = splitOpenCodeSessionOverlay(sessionOverlay);
                const baseEnvironment = options?.environment ?? process.env;
                const serverEnvironment: NodeJS.ProcessEnv = {
                  ...baseEnvironment,
                  [OPENCODE_SESSION_ENV_DIR_ENV]: sessionEnvPaths.envDir,
                };
                for (const name of Object.keys(shellEnv)) delete serverEnvironment[name];
                const chatConfigContent = configContent ?? baseEnvironment.OPENCODE_CONFIG_CONTENT;
                const serverConfigContent = withOpenCodeSessionEnvPlugin(
                  options?.sharedMcpToken
                    ? withSharedServerUnoWorkMcp(chatConfigContent, options.sharedMcpToken)
                    : chatConfigContent,
                  sessionEnvPaths.pluginUrl,
                );
                if (serverConfigContent !== undefined) {
                  serverEnvironment.OPENCODE_CONFIG_CONTENT = serverConfigContent;
                }
                const lease = yield* serverPool.acquire(
                  openCodeServerPoolKey(binaryPath, serverEnvironment),
                  startSharedServer(binaryPath, serverEnvironment),
                );
                yield* Scope.addFinalizer(sessionScope, lease.release);
                server = {
                  url: lease.value.url,
                  exitCode: lease.value.exitCode,
                  ...(lease.value.endedBecause ? { endedBecause: lease.value.endedBecause } : {}),
                  external: false,
                };
                events = lease.value.events;
                // The chat's id travels with it: its shells see it and the
                // plugin labels its Uno AI gateway calls (`X-Uno-Thread`).
                sessionShellEnv = { ...shellEnv, [OPENCODE_SESSION_THREAD_ENV]: input.threadId };
              } else {
                // The runtime binds the server's lifetime to the Scope.Scope
                // we provide below — closing `sessionScope` kills the child
                // process automatically. No manual `server.close()` needed.
                const sessionEnvironment =
                  options?.environment || Object.keys(sessionOverlay).length > 0
                    ? { ...(options?.environment ?? process.env), ...sessionOverlay }
                    : undefined;
                server = yield* openCodeRuntime.connectToOpenCodeServer({
                  binaryPath,
                  serverUrl,
                  ...(sessionEnvironment ? { environment: sessionEnvironment } : {}),
                });
                events = yield* makeEventHub(
                  server.url,
                  server.external && serverPassword ? serverPassword : undefined,
                );
              }
              const client = openCodeRuntime.createOpenCodeSdkClient({
                baseUrl: server.url,
                directory,
                ...(server.external && serverPassword ? { serverPassword } : {}),
              });
              const permission = buildOpenCodePermissionRules(
                input.runtimeMode,
                [path.join(serverConfig.stateDir, "fix-work")],
                { computerWorkspace: input.computerWorkspace !== undefined },
              );
              // Resume: the same OpenCode session, if it still exists and
              // belongs to this directory. Any failure falls back to a new
              // session — the thread keeps working, only without history. That
              // includes the permission update: an old session must not go on
              // under wider rules than the mode the thread was just put in.
              const resumed =
                resumeFrom !== undefined && resumeFrom.directory === directory
                  ? yield* runOpenCodeSdk("session.get", () =>
                      client.session.get({ sessionID: resumeFrom.openCodeSessionId }),
                    ).pipe(
                      Effect.map((result) => result.data),
                      Effect.tap((existing) =>
                        existing
                          ? runOpenCodeSdk("session.update", () =>
                              // `permission` is accepted by the server but not
                              // typed in SDK 1.3.x: the runtime mode may have
                              // changed while the thread was stopped.
                              client.session.update({
                                sessionID: existing.id,
                                permission,
                              } as Parameters<typeof client.session.update>[0]),
                            )
                          : Effect.void,
                      ),
                      Effect.catch((cause) =>
                        Effect.logInfo("opencode.session.resume-failed", {
                          threadId: input.threadId,
                          openCodeSessionId: resumeFrom.openCodeSessionId,
                          detail: cause.detail,
                        }).pipe(Effect.as(undefined)),
                      ),
                    )
                  : undefined;
              const openCodeSession =
                resumed ??
                (yield* runOpenCodeSdk("session.create", () =>
                  client.session.create({
                    title: `T3 Code ${input.threadId}`,
                    permission,
                  }),
                ).pipe(Effect.map((result) => result.data)));
              if (!openCodeSession) {
                return yield* new OpenCodeRuntimeError({
                  operation: "session.create",
                  detail: "OpenCode session.create returned no session payload.",
                });
              }
              if (sessionShellEnv !== undefined && sessionEnvPaths !== undefined) {
                const envDir = sessionEnvPaths.envDir;
                const sessionId = openCodeSession.id;
                yield* Effect.try({
                  try: () => writeOpenCodeSessionEnv(envDir, sessionId, sessionShellEnv),
                  catch: (cause) =>
                    new OpenCodeRuntimeError({
                      operation: "session.env",
                      detail: `Failed to write the session environment: ${openCodeRuntimeErrorDetail(cause)}`,
                      cause,
                    }),
                });
                yield* Scope.addFinalizer(
                  sessionScope,
                  Effect.sync(() => removeOpenCodeSessionEnv(envDir, sessionId)),
                );
              }
              return {
                sessionScope,
                server,
                events,
                client,
                openCodeSession,
                resumed: resumed !== undefined,
              };
            }).pipe(Effect.provideService(Scope.Scope, sessionScope)),
          );
          if (Exit.isFailure(startedExit)) {
            yield* Scope.close(sessionScope, Exit.void).pipe(Effect.ignore);
            return yield* toProcessError(input.threadId, Cause.squash(startedExit.cause));
          }
          return startedExit.value;
        });

        // Guard against a concurrent startSession call that may have raced
        // and already inserted a session while we were awaiting async work.
        const raceWinner = sessions.get(input.threadId);
        if (raceWinner) {
          // Another call won the race – clean up the session we just created
          // (including the remote SDK session) and return the existing one.
          yield* runOpenCodeSdk("session.abort", () =>
            started.client.session.abort({
              sessionID: started.openCodeSession.id,
            }),
          ).pipe(Effect.ignore);
          yield* Scope.close(started.sessionScope, Exit.void).pipe(Effect.ignore);
          return raceWinner.session;
        }

        const createdAt = nowIso();
        const session: ProviderSession = {
          provider: PROVIDER,
          providerInstanceId: boundInstanceId,
          status: "ready",
          runtimeMode: input.runtimeMode,
          cwd: directory,
          ...(input.modelSelection ? { model: input.modelSelection.model } : {}),
          threadId: input.threadId,
          resumeCursor: {
            openCodeSessionId: started.openCodeSession.id,
            directory,
          } satisfies OpenCodeResumeCursor,
          createdAt,
          updatedAt: createdAt,
        };

        const context: OpenCodeSessionContext = {
          session,
          client: started.client,
          server: started.server,
          events: started.events,
          directory,
          openCodeSessionId: started.openCodeSession.id,
          computerWorkspace: input.computerWorkspace,
          childSessionIds: new Set(),
          foreignSessionIds: new Set(),
          pendingPermissions: new Map(),
          pendingQuestions: new Map(),
          partById: new Map(),
          emittedTextByPartId: new Map(),
          visibleTextByPartId: new Map(),
          messageRoleById: new Map(),
          completedAssistantPartIds: new Set(),
          compactionMessageIds: new Set(),
          turns: [],
          promptIdle: undefined,
          promptAccepted: undefined,
          busyObservedTurnId: undefined,
          stallRetry: undefined,
          activeTurnId: undefined,
          activeAgent: undefined,
          activeModel: undefined,
          activeVariant: undefined,
          stopped: yield* Ref.make(false),
          sessionScope: started.sessionScope,
        };
        sessions.set(input.threadId, context);
        yield* startEventPump(context);

        yield* emit({
          ...(yield* buildEventBase({ threadId: input.threadId })),
          type: "session.started",
          payload: {
            message: started.resumed ? "OpenCode session resumed" : "OpenCode session started",
            ...(started.resumed ? { resume: input.resumeCursor } : {}),
          },
        });
        yield* emit({
          ...(yield* buildEventBase({ threadId: input.threadId })),
          type: "thread.started",
          payload: {
            providerThreadId: started.openCodeSession.id,
          },
        });

        return session;
      },
    );

    const sendTurn: OpenCodeAdapterShape["sendTurn"] = Effect.fn("sendTurn")(function* (input) {
      const context = ensureSessionContext(sessions, input.threadId);
      const previousPromptIdle = context.promptIdle;
      if (previousPromptIdle !== undefined) {
        const previousCompleted = yield* Deferred.await(previousPromptIdle).pipe(
          Effect.timeoutOption(OPENCODE_STALE_TURN_WAIT),
        );
        if (Option.isNone(previousCompleted)) {
          yield* emit({
            ...(yield* buildEventBase({
              threadId: input.threadId,
              turnId: context.activeTurnId,
            })),
            type: "runtime.warning",
            payload: {
              message: "OpenCode did not report idle for the previous turn; finalizing it.",
            },
          });
          yield* completeActiveTurn(context, { state: "completed" });
        }
        ensureSessionContext(sessions, input.threadId);
      }
      const turnId = TurnId.make(`opencode-turn-${yield* Random.nextUUIDv4}`);
      const promptIdle = yield* Deferred.make<void>();
      const modelSelection =
        input.modelSelection ??
        (context.session.model
          ? { instanceId: boundInstanceId, model: context.session.model }
          : undefined);
      if (modelSelection !== undefined && modelSelection.instanceId !== boundInstanceId) {
        return yield* new ProviderAdapterValidationError({
          provider: PROVIDER,
          operation: "sendTurn",
          issue: `OpenCode model selection is bound to instance '${modelSelection?.instanceId}', expected '${boundInstanceId}'.`,
        });
      }
      const parsedModel = parseOpenCodeModelSlug(modelSelection?.model);
      if (!parsedModel) {
        return yield* new ProviderAdapterValidationError({
          provider: PROVIDER,
          operation: "sendTurn",
          issue: "OpenCode model selection must use the 'provider/model' format.",
        });
      }

      const text = input.input?.trim();
      const fileParts = toOpenCodeFileParts({
        attachments: input.attachments,
        resolveAttachmentPath: (attachment) =>
          resolveAttachmentPath({
            attachmentsDir: serverConfig.attachmentsDir,
            attachment,
          }),
      });
      if ((!text || text.length === 0) && fileParts.length === 0) {
        return yield* new ProviderAdapterValidationError({
          provider: PROVIDER,
          operation: "sendTurn",
          issue: "OpenCode turns require text input or at least one attachment.",
        });
      }

      const selectedAgent = getModelSelectionStringOptionValue(modelSelection, "agent");
      const isImageGenerationTurn = isUnoImageGenerationModel(parsedModel);
      const agent = selectedAgent;
      const variant = getModelSelectionStringOptionValue(modelSelection, "variant");

      context.promptIdle = promptIdle;
      context.activeTurnId = turnId;
      context.activeAgent = agent ?? (input.interactionMode === "plan" ? "plan" : undefined);
      context.activeModel = parsedModel;
      context.activeVariant = variant;
      updateProviderSession(
        context,
        {
          status: "running",
          activeTurnId: turnId,
          model: modelSelection?.model ?? context.session.model,
        },
        { clearLastError: true },
      );

      yield* emit({
        ...(yield* buildEventBase({ threadId: input.threadId, turnId })),
        type: "turn.started",
        payload: {
          model: modelSelection?.model ?? context.session.model,
          ...(variant ? { effort: variant } : {}),
        },
      });

      if (isImageGenerationTurn) {
        yield* runUnoImageGenerationTurn({
          context,
          turnId,
          model: parsedModel,
          prompt: text ?? "",
          contextMessages: input.contextMessages,
        }).pipe(Effect.forkIn(context.sessionScope));
        return { threadId: input.threadId, turnId };
      }

      const promptText = buildOpenCodePromptText({
        text,
        contextMessages: input.contextMessages,
        requireFinalAnswerMarker: isUnoLeakyReasoningModel(parsedModel),
      });
      const workspaceSystem = context.computerWorkspace
        ? openCodeWorkspaceOptions(context.computerWorkspace).note
        : undefined;
      yield* runOpenCodeSdk("session.promptAsync", () =>
        context.client.session.promptAsync({
          sessionID: context.openCodeSessionId,
          model: parsedModel,
          ...(context.activeAgent ? { agent: context.activeAgent } : {}),
          ...(context.activeVariant ? { variant: context.activeVariant } : {}),
          ...(workspaceSystem ? { system: workspaceSystem } : {}),
          parts: [
            ...(promptText ? [{ type: "text" as const, text: promptText }] : []),
            ...fileParts,
          ],
        }),
      ).pipe(
        Effect.mapError(toRequestError),
        // First, before the next message is let in below: its start must not
        // come before the end of this turn.
        endStartedTurn((payload) =>
          Effect.gen(function* () {
            yield* emit({
              ...(yield* buildEventBase({ threadId: input.threadId, turnId })),
              type: "turn.completed",
              payload,
            });
          }),
        ),
        // On failure: clear active-turn state, flip the session back to ready
        // with lastError set, then let the typed error propagate. We don't
        // need to rebuild the error here — `toRequestError` already produced
        // the right shape.
        Effect.tapError((requestError) =>
          Effect.gen(function* () {
            context.activeTurnId = undefined;
            context.activeAgent = undefined;
            context.activeModel = undefined;
            context.activeVariant = undefined;
            yield* completePromptIdle(context);
            updateProviderSession(
              context,
              {
                status: "ready",
                model: modelSelection?.model ?? context.session.model,
                lastError: normalizeUnoBillingErrorMessage(requestError.detail),
                lastErrorClass: classifyProviderErrorDetail(requestError.detail),
              },
              { clearActiveTurnId: true },
            );
          }),
        ),
      );

      if (context.activeTurnId === turnId) {
        context.promptAccepted = { turnId, at: yield* Clock.currentTimeMillis };
      }

      return {
        threadId: input.threadId,
        turnId,
      };
    });

    /** The abort may arrive first as `session.error`: once per turn either way. */
    const endTurnAborted = Effect.fn("endTurnAborted")(function* (
      context: OpenCodeSessionContext,
      reason: string,
      turnId?: TurnId,
    ) {
      const activeTurnId = context.activeTurnId;
      context.activeTurnId = undefined;
      context.activeAgent = undefined;
      context.activeModel = undefined;
      context.activeVariant = undefined;
      updateProviderSession(context, { status: "ready" }, { clearActiveTurnId: true });
      yield* completePromptIdle(context);
      if (!activeTurnId) return;
      yield* emit({
        ...(yield* buildEventBase({
          threadId: context.session.threadId,
          turnId: turnId ?? activeTurnId,
        })),
        type: "turn.aborted",
        payload: { reason },
      });
    });

    const interruptTurn: OpenCodeAdapterShape["interruptTurn"] = Effect.fn("interruptTurn")(
      function* (threadId, turnId) {
        const context = ensureSessionContext(sessions, threadId);
        yield* runOpenCodeSdk("session.abort", () =>
          context.client.session.abort({ sessionID: context.openCodeSessionId }),
        ).pipe(Effect.mapError(toRequestError));
        yield* endTurnAborted(context, "Interrupted by user.", turnId);
      },
    );

    const respondToRequest: OpenCodeAdapterShape["respondToRequest"] = Effect.fn(
      "respondToRequest",
    )(function* (threadId, requestId, decision) {
      const context = ensureSessionContext(sessions, threadId);
      if (!context.pendingPermissions.has(requestId)) {
        return yield* new ProviderAdapterRequestError({
          provider: PROVIDER,
          method: "permission.reply",
          detail: `Unknown pending permission request: ${requestId}`,
        });
      }

      yield* runOpenCodeSdk("permission.reply", () =>
        context.client.permission.reply({
          requestID: requestId,
          reply: toOpenCodePermissionReply(decision),
          ...(decision === "decline" ? { message: OPENCODE_DECLINED_FEEDBACK } : {}),
        }),
      ).pipe(Effect.mapError(toRequestError));
    });

    const respondToUserInput: OpenCodeAdapterShape["respondToUserInput"] = Effect.fn(
      "respondToUserInput",
    )(function* (threadId, requestId, answers) {
      const context = ensureSessionContext(sessions, threadId);
      const request = context.pendingQuestions.get(requestId);
      if (!request) {
        return yield* new ProviderAdapterRequestError({
          provider: PROVIDER,
          method: "question.reply",
          detail: `Unknown pending user-input request: ${requestId}`,
        });
      }

      yield* runOpenCodeSdk("question.reply", () =>
        context.client.question.reply({
          requestID: requestId,
          answers: toOpenCodeQuestionAnswers(request, answers),
        }),
      ).pipe(Effect.mapError(toRequestError));
    });

    const stopSession: OpenCodeAdapterShape["stopSession"] = Effect.fn("stopSession")(
      function* (threadId, replaced) {
        const context = sessions.get(threadId);
        if (!context) {
          throw new ProviderAdapterSessionNotFoundError({
            provider: PROVIDER,
            threadId,
          });
        }
        const stopped = yield* stopOpenCodeContext(context);
        sessions.delete(threadId);
        if (!stopped) {
          return;
        }
        yield* emit({
          ...(yield* buildEventBase({ threadId })),
          type: "session.exited",
          payload: {
            reason: "Session stopped.",
            recoverable: false,
            exitKind: "graceful",
            ...(replaced === true ? { replaced: true } : {}),
          },
        });
      },
    );

    const listSessions: OpenCodeAdapterShape["listSessions"] = () =>
      Effect.sync(() => [...sessions.values()].map((context) => context.session));

    const hasSession: OpenCodeAdapterShape["hasSession"] = (threadId) =>
      Effect.sync(() => sessions.has(threadId));

    const readThread: OpenCodeAdapterShape["readThread"] = Effect.fn("readThread")(
      function* (threadId) {
        const context = ensureSessionContext(sessions, threadId);
        const messages = yield* runOpenCodeSdk("session.messages", () =>
          context.client.session.messages({
            sessionID: context.openCodeSessionId,
          }),
        ).pipe(Effect.mapError(toRequestError));

        const turns = (messages.data ?? [])
          .filter((entry) => entry.info.role === "assistant")
          .map((entry) => ({
            id: TurnId.make(entry.info.id),
            items: [entry.info, ...entry.parts],
          }));

        return {
          threadId,
          turns,
        };
      },
    );

    const rollbackThread: OpenCodeAdapterShape["rollbackThread"] = Effect.fn("rollbackThread")(
      function* (threadId, numTurns) {
        const context = ensureSessionContext(sessions, threadId);
        const messages = yield* runOpenCodeSdk("session.messages", () =>
          context.client.session.messages({
            sessionID: context.openCodeSessionId,
          }),
        ).pipe(Effect.mapError(toRequestError));

        const assistantMessages = (messages.data ?? []).filter(
          (entry) => entry.info.role === "assistant",
        );
        const targetIndex = assistantMessages.length - numTurns - 1;
        const target = targetIndex >= 0 ? assistantMessages[targetIndex] : null;
        yield* runOpenCodeSdk("session.revert", () =>
          context.client.session.revert({
            sessionID: context.openCodeSessionId,
            ...(target ? { messageID: target.info.id } : {}),
          }),
        ).pipe(Effect.mapError(toRequestError));

        return yield* readThread(threadId);
      },
    );

    const stopAll: OpenCodeAdapterShape["stopAll"] = () =>
      Effect.gen(function* () {
        const contexts = [...sessions.values()];
        sessions.clear();
        // `stopOpenCodeContext` is typed as never-failing — SDK aborts are
        // already `Effect.ignore`'d inside it. `ignoreCause` here also
        // swallows defects from throwing finalizers so one bad close can't
        // interrupt the sibling fibers. Same pattern as the layer finalizer.
        yield* Effect.forEach(
          contexts,
          (context) => Effect.ignoreCause(stopOpenCodeContext(context)),
          { concurrency: "unbounded", discard: true },
        );
      });

    return {
      provider: PROVIDER,
      capabilities: {
        sessionModelSwitch: "in-session",
        sharesProcessAcrossSessions:
          serverPool !== undefined || Boolean(openCodeSettings.serverUrl?.trim()),
        computerWorkspace: true,
      },
      startSession,
      sendTurn,
      interruptTurn,
      respondToRequest,
      respondToUserInput,
      stopSession,
      listSessions,
      hasSession,
      readThread,
      rollbackThread,
      stopAll,
      get streamEvents() {
        return Stream.fromQueue(runtimeEvents);
      },
    } satisfies OpenCodeAdapterShape;
  });
}
