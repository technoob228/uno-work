/**
 * Pure helpers of the agent-threads bridge (`/api/threads*`): request
 * validation, status/author derivation, provider → model resolution.
 *
 * Kept free of services so the rules the harness agents rely on are
 * unit-testable in isolation; `service.ts` wires them to projections and the
 * orchestration engine.
 */
import {
  isProviderAvailable,
  type ModelSelection,
  type OrchestrationMessage,
  type OrchestrationThreadShell,
  type ServerProvider,
  type ThreadController,
  type ThreadId,
} from "@t3tools/contracts";
import { normalizeModelSlug, resolveSelectableModel } from "@t3tools/shared/model";

import { resolveModel } from "../provider/autoBootstrapModelSelection.ts";

export const AGENT_THREADS_PATH = "/api/threads";

export const AGENT_THREAD_MAX_TEXT_CHARS = 32_000;
export const AGENT_THREAD_MAX_TITLE_CHARS = 200;
export const AGENT_THREAD_DEFAULT_TITLE_CHARS = 60;
export const AGENT_THREAD_LAST_ASSISTANT_TEXT_CHARS = 500;
/** Per-message cap in `GET /api/threads/:id`; keeps 100 messages bounded. */
export const AGENT_THREAD_MESSAGE_TEXT_CHARS = 16_000;
export const AGENT_THREAD_DEFAULT_MESSAGE_LIMIT = 20;
export const AGENT_THREAD_MAX_MESSAGE_LIMIT = 100;
export const AGENT_THREAD_MAX_WAIT_MS = 600_000;

/** Long-poll cap of `POST /api/threads/:id/messages` waiting for a busy recipient. */
export const AGENT_THREAD_MAX_SEND_WAIT_MS = 600_000;

/**
 * 409 `agents_closed`: the person turned on "Don't let agents write here".
 * English: the sender's chat shows the gist of it to the person as well.
 */
export const AGENTS_CLOSED_MESSAGE =
  "The person closed this chat to agents. Don't write here and don't try to work around it; you can still read it. If it matters, tell the person in your own chat.";

export type AgentThreadStatus = "idle" | "running" | "waiting" | "error";

export type AgentMessageAuthor = "you" | "human" | "agent" | "assistant" | "system";

export const HUMAN_ACTIVE_MESSAGE =
  "Этот чат ждёт ответа или подтверждения от человека. Не пиши в него, пока человек не ответит; читать можно.";

export const TARGET_BUSY_MESSAGE =
  'У получателя сейчас идёт ход. Повтори позже или передай "waitMs" (до 600000), чтобы сервер дождался и доставил сам.';

/** How the listed/read thread relates to the calling thread. */
export type AgentThreadRelation = "self" | "child" | "parent" | "assistant" | "peer";

/** `GET /api/threads?scope=` — children (default), the caller's project, or every project. */
export type AgentThreadListScope = "children" | "project" | "all";

export function parseListScope(raw: string | null | undefined): AgentThreadListScope | null {
  if (raw === null || raw === undefined || raw.trim().length === 0) return "children";
  const value = raw.trim();
  return value === "children" || value === "project" || value === "all" ? value : null;
}

/** The person's pinned assistant chat ("Uno"), the one every chat may write to. */
export function isPinnedAssistantChat(
  thread: Pick<OrchestrationThreadShell, "assistantRole">,
): boolean {
  return thread.assistantRole === "chat";
}

export function threadRelation(
  caller: Pick<OrchestrationThreadShell, "id" | "spawnedByThreadId">,
  target: Pick<OrchestrationThreadShell, "id" | "spawnedByThreadId" | "assistantRole">,
): AgentThreadRelation {
  if (target.id === caller.id) return "self";
  if ((target.spawnedByThreadId ?? null) === caller.id) return "child";
  if ((caller.spawnedByThreadId ?? null) === target.id) return "parent";
  // The person's pinned assistant chat ("Uno"): every chat may write to it.
  if (isPinnedAssistantChat(target)) return "assistant";
  return "peer";
}

/** Result of a text-field check: the trimmed value or a user-facing error. */
export type TextCheck =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly message: string };

export function checkMessageText(raw: unknown): TextCheck {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return { ok: false, message: 'Поле "text" обязательно и не может быть пустым.' };
  }
  const value = raw.trim();
  if (value.length > AGENT_THREAD_MAX_TEXT_CHARS) {
    return {
      ok: false,
      message: `Поле "text" слишком длинное (${value.length} > ${AGENT_THREAD_MAX_TEXT_CHARS} символов).`,
    };
  }
  return { ok: true, value };
}

/** Optional non-empty string field; `undefined` when absent or blank. */
export function optionalString(
  body: Record<string, unknown>,
  key: string,
  maxLength: number,
): { readonly ok: true; readonly value: string | undefined } | { readonly ok: false } {
  const raw = body[key];
  if (raw === undefined || raw === null) return { ok: true, value: undefined };
  if (typeof raw !== "string" || raw.length > maxLength) return { ok: false };
  const trimmed = raw.trim();
  return { ok: true, value: trimmed.length > 0 ? trimmed : undefined };
}

/** First line of the text, collapsed and cut to ~60 chars. */
export function defaultTitleFromText(text: string): string {
  const singleLine = text.replace(/\s+/g, " ").trim();
  if (singleLine.length <= AGENT_THREAD_DEFAULT_TITLE_CHARS) {
    return singleLine.length > 0 ? singleLine : "Agent thread";
  }
  return `${singleLine.slice(0, AGENT_THREAD_DEFAULT_TITLE_CHARS - 1).trimEnd()}…`;
}

export function clampInteger(
  raw: string | null | undefined,
  input: { readonly fallback: number; readonly min: number; readonly max: number },
): number {
  if (raw === null || raw === undefined || raw.trim().length === 0) return input.fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return input.fallback;
  return Math.min(input.max, Math.max(input.min, Math.trunc(parsed)));
}

export function threadController(shell: Pick<OrchestrationThreadShell, "controller">) {
  return (shell.controller ?? "human") satisfies ThreadController;
}

/** The person turned on "Don't let agents write here" for this chat. */
export function isClosedToAgents(shell: Pick<OrchestrationThreadShell, "agentsClosedAt">): boolean {
  return (shell.agentsClosedAt ?? null) !== null;
}

export type AgentDeliveryBlock = {
  readonly status: 409;
  readonly error: "agents_closed" | "human_active" | "target_busy";
  readonly message: string;
};

/**
 * Why an agent may not write into `target` right now; null when it may.
 * - the person closed the chat to agents — nobody, not even the parent,
 *   except its handler ("Hand to…");
 * - the parent still drives a child no human wrote in (controller "agent")
 *   and may write into it even mid-turn (plan 21);
 * - everyone else — a peer, a child writing to its parent, a parent whose
 *   child the person wrote in — waits until the chat is free: no approval or
 *   question open for the person (`human_active`), no turn running
 *   (`target_busy`, which `waitMs` waits out).
 * A human having written in the chat does NOT block anyone (0.0.115).
 */
export function agentDeliveryBlock(
  caller: Pick<OrchestrationThreadShell, "id" | "spawnedByThreadId">,
  target: Pick<
    OrchestrationThreadShell,
    | "id"
    | "spawnedByThreadId"
    | "controller"
    | "agentsClosedAt"
    | "handler"
    | "hasPendingApprovals"
    | "hasPendingUserInput"
    | "session"
    | "latestTurn"
    | "latestUserMessageAt"
    | "assistantRole"
  >,
): AgentDeliveryBlock | null {
  // "Keep other agents out" lets the chat's handler in ("Hand to…", T63).
  if (isClosedToAgents(target) && (target.handler?.threadId ?? null) !== caller.id) {
    return { status: 409, error: "agents_closed", message: AGENTS_CLOSED_MESSAGE };
  }
  if (threadRelation(caller, target) === "child" && threadController(target) === "agent") {
    return null;
  }
  const status = deriveAgentThreadStatus(target);
  if (status === "waiting") {
    return { status: 409, error: "human_active", message: HUMAN_ACTIVE_MESSAGE };
  }
  if (status === "running") {
    return { status: 409, error: "target_busy", message: TARGET_BUSY_MESSAGE };
  }
  return null;
}

/**
 * What the spawning agent needs to know about a child thread:
 * - `waiting` — a human (or the agent) must answer an approval / question;
 * - `running` — a turn is in flight, or a user message was sent and the
 *   session has not reacted yet (so a poll right after a send does not
 *   report `idle` before the harness even started);
 * - `error` — the session or the latest turn failed;
 * - `idle` — otherwise.
 *
 * Mirrors the sidebar pill order (approval → input → working) in the web app.
 */
export function deriveAgentThreadStatus(
  shell: Pick<
    OrchestrationThreadShell,
    "hasPendingApprovals" | "hasPendingUserInput" | "session" | "latestTurn" | "latestUserMessageAt"
  >,
): AgentThreadStatus {
  if (shell.hasPendingApprovals || shell.hasPendingUserInput) return "waiting";
  const session = shell.session;
  if (session !== null && (session.status === "running" || session.status === "starting")) {
    return "running";
  }
  const sessionDead =
    session !== null && (session.status === "error" || session.status === "stopped");
  if (shell.latestTurn?.state === "running" && !sessionDead) return "running";
  const latestUserMessageAt = shell.latestUserMessageAt;
  if (
    latestUserMessageAt !== null &&
    (session === null || session.updatedAt < latestUserMessageAt)
  ) {
    return "running";
  }
  if (session?.status === "error" || shell.latestTurn?.state === "error") return "error";
  return "idle";
}

export function messageAuthor(
  message: Pick<OrchestrationMessage, "role" | "sentByThreadId">,
  callerThreadId: ThreadId,
): AgentMessageAuthor {
  if (message.role === "user") {
    const sentBy = message.sentByThreadId ?? null;
    if (sentBy === null) return "human";
    return sentBy === callerThreadId ? "you" : "agent";
  }
  return message.role;
}

/** The chat's last answer, whole; null while there is none. */
export function lastAssistantMessage(
  messages: ReadonlyArray<Pick<OrchestrationMessage, "role" | "text">>,
): string | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message !== undefined && message.role === "assistant" && message.text.trim().length > 0) {
      return message.text;
    }
  }
  return null;
}

/** The start of the chat's last answer: a preview for a list of chats. */
export function lastAssistantText(
  messages: ReadonlyArray<Pick<OrchestrationMessage, "role" | "text">>,
): string | null {
  return lastAssistantMessage(messages)?.slice(0, AGENT_THREAD_LAST_ASSISTANT_TEXT_CHARS) ?? null;
}

/** `waitMs` from a JSON body: a number or a numeric string, clamped. */
export function bodyWaitMs(raw: unknown): number {
  const text = typeof raw === "number" ? String(raw) : typeof raw === "string" ? raw : null;
  return clampInteger(text, { fallback: 0, min: 0, max: AGENT_THREAD_MAX_SEND_WAIT_MS });
}

/**
 * The line the recipient's harness sees in front of a message another
 * thread's agent sent (the stored message stays clean; the UI labels it).
 * A parent reads its child's answers itself, so a child just answers in
 * place; everyone else is told how to write back.
 */
export function agentMessageEnvelope(input: {
  readonly sender: Pick<OrchestrationThreadShell, "id" | "title" | "modelSelection"> | null;
  readonly senderThreadId: ThreadId;
  readonly recipientSpawnedByThreadId: ThreadId | null | undefined;
  readonly text: string;
}): string {
  const title = input.sender?.title ?? "без названия";
  const provider = input.sender?.modelSelection.instanceId;
  const who = `агента чата «${title}» (threadId ${input.senderThreadId}${
    provider ? `, ${provider}` : ""
  })`;
  const header =
    (input.recipientSpawnedByThreadId ?? null) === input.senderThreadId
      ? `[Uno Work: сообщение от ${who} — это чат, который создал тебя: ты его задача. Твой ответ придёт ему сам, когда ход закончится: просто ответь здесь, отдельно писать ему не нужно. Человека не зови (chat_call_person) и вопросов ему не задавай: если без него дальше никак (решение, вход, доступ), так и напиши в ответе — позовёт тот, кто поручил.]`
      : `[Uno Work: сообщение от ${who}. Он не видит этот чат автоматически. Чтобы ответить, отправь POST $UNO_WORK_BRIDGE_URL/api/threads/${input.senderThreadId}/messages с {"text": "..."} (Authorization: Bearer $UNO_WORK_BRIDGE_TOKEN). Если ответ не нужен или добавить нечего — не отвечай.]`;
  return `${header}\n\n${input.text}`;
}

/**
 * What a chat an assistant started hears with its task (the stored message
 * stays clean): the assistant answers on a phone, so a long result goes as a
 * link and not as text it would have to retell.
 */
export const withAssistantChatRule = (text: string): string =>
  `${text}\n\n[Uno Work: the person reads the result on a phone. If it is longer than one screen, write it to a Markdown file, call report_publish with that file and end your message with 3-5 lines and the link. No file paths in your final message.]`;

export function normalizeWorkspacePath(path: string): string {
  const trimmed = path.trim();
  return trimmed.length <= 1 ? trimmed : trimmed.replace(/[/\\]+$/g, "");
}

/** `cwd` points at the caller's own project (its root, worktree or a subfolder). */
export function isCwdInsideOwnProject(input: {
  readonly cwd: string;
  readonly workspaceRoot: string;
  readonly worktreePath: string | null;
}): boolean {
  const cwd = normalizeWorkspacePath(input.cwd);
  const roots = [input.workspaceRoot, input.worktreePath]
    .filter((root): root is string => root !== null && root.trim().length > 0)
    .map(normalizeWorkspacePath);
  return roots.some((root) => cwd === root || cwd.startsWith(`${root}/`));
}

// Friendly spellings an agent is likely to type for a driver.
const PROVIDER_ALIASES: Readonly<Record<string, string>> = {
  claude: "claudeAgent",
  "claude-code": "claudeAgent",
  claudecode: "claudeAgent",
  "gemini-cli": "gemini",
  "grok-cli": "grok",
  agy: "antigravity",
  "google-antigravity": "antigravity",
};

export type ProviderModelResolution =
  | { readonly ok: true; readonly selection: ModelSelection }
  | { readonly ok: false; readonly message: string };

function isRunnable(provider: ServerProvider): boolean {
  return provider.enabled && provider.installed && isProviderAvailable(provider);
}

/**
 * `provider` is a configured instance id (`codex_work`) or a driver kind
 * (`codex`, `claudeAgent`, …). An exact instance id wins (the default
 * instance of a driver has id === kind), then the first runnable instance of
 * that driver.
 * `model` goes through the driver's slug aliases; without it the driver's
 * canonical default (same pick as server-created projects) is used.
 */
export function resolveProviderModelSelection(input: {
  readonly provider: string;
  readonly model: string | undefined;
  readonly providers: ReadonlyArray<ServerProvider>;
}): ProviderModelResolution {
  const candidates = [input.provider, PROVIDER_ALIASES[input.provider]].filter(
    (candidate): candidate is string => candidate !== undefined,
  );
  let instance: ServerProvider | undefined;
  for (const requested of candidates) {
    const byDriver = input.providers.filter((provider) => provider.driver === requested);
    instance =
      input.providers.find((provider) => provider.instanceId === requested) ??
      byDriver.find(isRunnable) ??
      byDriver[0];
    if (instance !== undefined) break;
  }
  if (instance === undefined) {
    const known = input.providers.filter(isRunnable).map((provider) => provider.instanceId);
    return {
      ok: false,
      message: `Неизвестный provider "${input.provider}". Доступны: ${
        known.length > 0 ? known.join(", ") : "нет ни одного установленного харнесса"
      }.`,
    };
  }
  if (!isRunnable(instance)) {
    return {
      ok: false,
      message: `Provider "${instance.instanceId}" не установлен или выключен на этой машине.`,
    };
  }
  // "fable" is what this instance means by it (Claude Code's own alias, else
  // the newest Fable it lists); a model it doesn't list goes as written.
  const model =
    input.model !== undefined
      ? (resolveSelectableModel(instance.driver, input.model, instance.models) ??
        normalizeModelSlug(input.model, instance.driver))
      : resolveModel(instance);
  if (model === null) {
    return {
      ok: false,
      message: `У provider "${instance.instanceId}" нет модели по умолчанию — передай "model".`,
    };
  }
  return { ok: true, selection: { instanceId: instance.instanceId, model } };
}
