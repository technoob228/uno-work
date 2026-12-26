/**
 * "Hand to…" (T63, Misha 24.11) — the pure rules of who may handle a chat.
 *
 * The person hands a chat to another chat (a coordinator) or to an
 * assistant's conversation: the handler gets a brief, then this chat's Ready
 * and questions instead of the person (manager/Layers/AssistantPush.ts), and
 * may write here and answer with text. Approvals, secrets, payments and
 * sign-ins stay with the person.
 *
 * Refused (the decider maps a refusal to `<code>: <detail>`):
 * - `handler_self`        — the chat itself;
 * - `handler_subordinate` — a chat this chat started (directly or further
 *                            down): it would report to its own worker;
 * - `handler_missing`     — no such chat on this computer;
 * - `handler_archived`    — archived or deleted;
 * - `handler_loop`        — the handler is (through its own handlers) handled
 *                            by this chat: A → B → A;
 * - `handler_too_deep`    — the chain would be longer than
 *                            THREAD_HANDLER_MAX_DEPTH hops (A → B → C is fine);
 * - `handler_remote`      — the handler is itself handed to another computer
 *                            (T63-C): a chat handed across stays a leaf;
 * - `handler_remote_busy` — handing to another computer a chat that handles
 *                            chats itself (T63-C). With `handler_remote` a
 *                            loop can't cross computers, and the handler's
 *                            side counts the whole depth.
 *
 * @module orchestration/threadHandler
 */
import {
  botHandlerThreadId,
  THREAD_HANDLER_MAX_DEPTH,
  type OrchestrationCommand,
  type OrchestrationCommandOrigin,
  type OrchestrationThread,
  type ThreadHandler,
  type ThreadHandlerBotMode,
  type ThreadHandlerComputer,
  type ThreadHandlerKind,
  type ThreadId,
} from "@t3tools/contracts";
import { Effect } from "effect";

import { OrchestrationCommandInvariantError } from "./Errors.ts";

export interface HandlerThreadView {
  readonly id: string;
  readonly spawnedByThreadId?: string | null | undefined;
  readonly handler?: Pick<ThreadHandler, "threadId" | "computer"> | null | undefined;
  readonly archivedAt?: string | null | undefined;
  readonly deletedAt?: string | null | undefined;
}

export type HandlerRefusalCode =
  | "handler_self"
  | "handler_subordinate"
  | "handler_missing"
  | "handler_archived"
  | "handler_loop"
  | "handler_too_deep"
  | "handler_remote"
  | "handler_remote_busy"
  | "handler_bot_invalid";

export interface HandlerRefusal {
  readonly code: HandlerRefusalCode;
  readonly detail: string;
}

/** Longest note / title kept on the chat (the brief carries the note). */
export const HANDLER_NOTE_MAX_CHARS = 1_000;
export const HANDLER_TITLE_MAX_CHARS = 200;

const byIdOf = (threads: ReadonlyArray<HandlerThreadView>) =>
  new Map(threads.map((thread) => [thread.id, thread] as const));

/** Hops from `threadId` up its handlers (0: nobody handles it). Cycles stop the walk. */
export function handlerHopsAbove(
  threads: ReadonlyArray<HandlerThreadView>,
  threadId: string,
): number {
  const byId = byIdOf(threads);
  const seen = new Set<string>([threadId]);
  let hops = 0;
  let current = byId.get(threadId)?.handler?.threadId ?? null;
  while (current !== null && !seen.has(current)) {
    seen.add(current);
    hops += 1;
    current = byId.get(current)?.handler?.threadId ?? null;
  }
  return hops;
}

/** The longest chain of chats handed (through each other) to `threadId`. */
export function handlerHopsBelow(
  threads: ReadonlyArray<HandlerThreadView>,
  threadId: string,
): number {
  const handledBy = new Map<string, Array<string>>();
  for (const thread of threads) {
    const handler = thread.handler?.threadId;
    if (handler === undefined) continue;
    handledBy.set(handler, [...(handledBy.get(handler) ?? []), thread.id]);
  }
  const walk = (id: string, seen: ReadonlySet<string>): number => {
    let deepest = 0;
    for (const child of handledBy.get(id) ?? []) {
      if (seen.has(child)) continue;
      deepest = Math.max(deepest, 1 + walk(child, new Set([...seen, child])));
    }
    return deepest;
  };
  return walk(threadId, new Set([threadId]));
}

/** Whether `candidateId` is a chat `threadId` started (any depth down). */
export function isSubordinateOf(
  threads: ReadonlyArray<HandlerThreadView>,
  candidateId: string,
  threadId: string,
): boolean {
  const byId = byIdOf(threads);
  const seen = new Set<string>();
  let current = byId.get(candidateId)?.spawnedByThreadId ?? null;
  while (current !== null && !seen.has(current)) {
    if (current === threadId) return true;
    seen.add(current);
    current = byId.get(current)?.spawnedByThreadId ?? null;
  }
  return false;
}

/** Whether `candidateId` is (through its handlers) handled by `threadId`. */
export function isHandledThrough(
  threads: ReadonlyArray<HandlerThreadView>,
  candidateId: string,
  threadId: string,
): boolean {
  const byId = byIdOf(threads);
  const seen = new Set<string>();
  let current: string | null = candidateId;
  while (current !== null && !seen.has(current)) {
    if (current === threadId) return true;
    seen.add(current);
    current = byId.get(current)?.handler?.threadId ?? null;
  }
  return false;
}

/** Why `handlerThreadId` may not handle `threadId`, or null: it may. */
export function handlerRefusal(input: {
  readonly threads: ReadonlyArray<HandlerThreadView>;
  readonly threadId: string;
  readonly handlerThreadId: string;
}): HandlerRefusal | null {
  const { threads, threadId, handlerThreadId } = input;
  if (handlerThreadId === threadId) {
    return { code: "handler_self", detail: "A chat can't handle itself." };
  }
  const handler = threads.find((thread) => thread.id === handlerThreadId);
  if (handler === undefined) {
    return {
      code: "handler_missing",
      detail: `There is no chat '${handlerThreadId}' on this computer.`,
    };
  }
  if ((handler.archivedAt ?? null) !== null || (handler.deletedAt ?? null) !== null) {
    return { code: "handler_archived", detail: "That chat is archived or deleted." };
  }
  if ((handler.handler?.computer ?? null) !== null) {
    return {
      code: "handler_remote",
      detail: "That chat is handed to another computer, so it can't take chats itself.",
    };
  }
  if (isSubordinateOf(threads, handlerThreadId, threadId)) {
    return {
      code: "handler_subordinate",
      detail: "That chat was started by this one: it can't handle the chat it works for.",
    };
  }
  if (isHandledThrough(threads, handlerThreadId, threadId)) {
    return {
      code: "handler_loop",
      detail: "That chat is handled by this one: handing it back would make a loop.",
    };
  }
  const hops = handlerHopsBelow(threads, threadId) + 1 + handlerHopsAbove(threads, handlerThreadId);
  if (hops > THREAD_HANDLER_MAX_DEPTH) {
    return {
      code: "handler_too_deep",
      detail: `Chats can be handed at most ${THREAD_HANDLER_MAX_DEPTH} levels deep.`,
    };
  }
  return null;
}

/**
 * Why `threadId` may not be handed to a chat on ANOTHER computer (T63-C), or
 * null: it may. The handler's computer checks its side (a handler handed on
 * itself, the depth there).
 */
export function remoteHandlerRefusal(input: {
  readonly threads: ReadonlyArray<HandlerThreadView>;
  readonly threadId: string;
}): HandlerRefusal | null {
  if (chatsHandledBy(input.threads, input.threadId).length > 0) {
    return {
      code: "handler_remote_busy",
      detail:
        "This chat handles other chats itself, so it stays on this computer: hand it to a chat here.",
    };
  }
  return null;
}

/** Why a Bot 2.0 handler may not be assigned to `threadId`, or null: it may. */
export function botHandlerRefusal(input: {
  readonly botId: string | null | undefined;
}): HandlerRefusal | null {
  const botId = input.botId?.trim() ?? "";
  if (botId.length === 0) {
    return {
      code: "handler_bot_invalid",
      detail: "A bot handler requires a non-empty botId.",
    };
  }
  return null;
}

export interface BotHandlerSetPlan {
  readonly changed: boolean;
  readonly handler: ThreadHandler;
  readonly reason: "handed" | "human-paused" | "bot-resumed";
  readonly targetController: "human" | "agent";
}

/** Pure planner for `thread.handler.set` when `handler.kind === "bot"`. */
export function planBotHandlerSet(input: {
  readonly current: ThreadHandler | null;
  readonly requested: {
    readonly threadId: ThreadId;
    readonly botId?: string | undefined;
    readonly mode?: ThreadHandlerBotMode | undefined;
    readonly pausedByHuman?: boolean | undefined;
    readonly pausedAt?: string | null | undefined;
    readonly attachedTaskId?: string | null | undefined;
    readonly label?: string | null | undefined;
    readonly title?: string | null | undefined;
    readonly note?: string | null | undefined;
  };
  readonly occurredAt: string;
}):
  | { readonly refusal: HandlerRefusal }
  | { readonly refusal: null; readonly plan: BotHandlerSetPlan } {
  const refusal = botHandlerRefusal({ botId: input.requested.botId });
  if (refusal !== null) return { refusal };
  const botId = input.requested.botId!.trim();
  const mode: ThreadHandlerBotMode = input.requested.mode ?? "takeover";
  const pausedByHuman = input.requested.pausedByHuman ?? false;
  const pausedAt = pausedByHuman ? (input.requested.pausedAt ?? input.occurredAt) : null;
  const attachedTaskId = input.requested.attachedTaskId?.trim() || null;
  const label = clipHandlerLabel(input.requested.label);
  const title = clipHandlerTitle(input.requested.title ?? label);
  const note = clipHandlerNote(input.requested.note);
  const effectiveThreadId = botHandlerThreadId(botId);
  const current = input.current;
  const sameBot = current !== null && current.kind === "bot" && current.botId === botId;
  const changed = !(
    sameBot &&
    current.threadId === effectiveThreadId &&
    (current.mode ?? "takeover") === mode &&
    Boolean(current.pausedByHuman) === pausedByHuman &&
    (current.attachedTaskId ?? null) === attachedTaskId &&
    (current.note ?? null) === note &&
    (current.title ?? null) === title &&
    (current.label ?? null) === label
  );
  const reason: BotHandlerSetPlan["reason"] =
    sameBot && current.pausedByHuman === true && !pausedByHuman
      ? "bot-resumed"
      : sameBot && !current.pausedByHuman && pausedByHuman
        ? "human-paused"
        : "handed";
  const handler: ThreadHandler = {
    threadId: effectiveThreadId,
    kind: "bot",
    botId,
    mode,
    pausedByHuman,
    pausedAt,
    ...(attachedTaskId !== null ? { attachedTaskId } : {}),
    ...(label !== null ? { label } : {}),
    ...(title !== null ? { title } : {}),
    ...(note !== null ? { note } : {}),
    handedAt: sameBot ? current.handedAt : input.occurredAt,
  };
  return {
    refusal: null,
    plan: {
      changed,
      handler,
      reason,
      targetController: pausedByHuman ? "human" : "agent",
    },
  };
}

/** Pure planner for `thread.handler.set` (chat, assistant, or Bot 2.0). */
export function planThreadHandlerSet(input: {
  readonly threads: ReadonlyArray<HandlerThreadView>;
  readonly threadId: string;
  readonly current: ThreadHandler | null;
  readonly requested: {
    readonly threadId: ThreadId;
    readonly kind: ThreadHandlerKind;
    readonly computer?: ThreadHandlerComputer | null | undefined;
    readonly botId?: string | undefined;
    readonly mode?: ThreadHandlerBotMode | undefined;
    readonly pausedByHuman?: boolean | undefined;
    readonly pausedAt?: string | null | undefined;
    readonly attachedTaskId?: string | null | undefined;
    readonly label?: string | null | undefined;
    readonly title?: string | null | undefined;
    readonly note?: string | null | undefined;
  };
  readonly occurredAt: string;
}):
  | { readonly refusal: HandlerRefusal }
  | { readonly refusal: null; readonly plan: BotHandlerSetPlan } {
  if (input.requested.kind === "bot") {
    return planBotHandlerSet({
      current: input.current,
      requested: input.requested,
      occurredAt: input.occurredAt,
    });
  }
  const computer = input.requested.computer ?? null;
  const refusal =
    computer !== null
      ? remoteHandlerRefusal({ threads: input.threads, threadId: input.threadId })
      : handlerRefusal({
          threads: input.threads,
          threadId: input.threadId,
          handlerThreadId: input.requested.threadId,
        });
  if (refusal !== null) return { refusal };
  const note = clipHandlerNote(input.requested.note);
  const title = clipHandlerTitle(input.requested.title);
  const current = input.current;
  const changed = !(
    current !== null &&
    current.threadId === input.requested.threadId &&
    (current.computer?.boxId ?? null) === (computer?.boxId ?? null) &&
    (current.note ?? null) === note
  );
  const handler: ThreadHandler = {
    threadId: input.requested.threadId,
    kind: input.requested.kind,
    ...(computer !== null
      ? { computer: { boxId: computer.boxId, name: computer.name.trim().slice(0, 80) } }
      : {}),
    ...(title !== null ? { title } : {}),
    ...(note !== null ? { note } : {}),
    handedAt: input.occurredAt,
  };
  return {
    refusal: null,
    plan: {
      changed,
      handler,
      reason: "handed",
      targetController: "agent",
    },
  };
}

/** §10.1: pause a Bot 2.0 handler when the person writes in the handed chat. */
export function pausedBotHandlerOf(
  current: ThreadHandler | null | undefined,
  at: string,
): ThreadHandler | null {
  if (current == null || current.kind !== "bot" || current.pausedByHuman === true) return null;
  return { ...current, pausedByHuman: true, pausedAt: at };
}

function activityRequestId(payload: unknown): string | null {
  if (typeof payload !== "object" || payload === null) return null;
  const rec = payload as Record<string, unknown>;
  const raw = rec["requestId"] ?? rec["request_id"];
  return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : null;
}

/** Count unresolved `approval.requested` activities on a thread. */
export function pendingApprovalCountOf(thread: Pick<OrchestrationThread, "activities">): number {
  const resolvedIds = new Set<string>();
  for (const activity of thread.activities) {
    if (activity.kind !== "approval.resolved") continue;
    const id = activityRequestId(activity.payload);
    if (id !== null) resolvedIds.add(id);
  }
  let count = 0;
  for (const activity of thread.activities) {
    if (activity.kind !== "approval.requested") continue;
    const id = activityRequestId(activity.payload);
    if (id !== null && resolvedIds.has(id)) continue;
    count += 1;
  }
  return count;
}

export function isBotHandedOrigin(origin: OrchestrationCommandOrigin | undefined): boolean {
  return origin?.kind === "system" && origin.component === "bot-handed";
}

export function botIdFromOrigin(origin: OrchestrationCommandOrigin | undefined): string | null {
  if (!isBotHandedOrigin(origin) || origin?.kind !== "system") return null;
  const match = /^bot:(\S+)/.exec(origin.reason?.trim() ?? "");
  return match?.[1] ?? null;
}

/** A bot sends a chat on that the one it leads has started (remoteComputers/botChatMove.ts). */
export const BOT_MOVE_ORIGIN_COMPONENT = "bot-move";

type Reached = Pick<OrchestrationThread, "id" | "controller" | "handler" | "agentsClosedAt">;

/** Nobody but the starter's bot has a say there: not taken by the person, not closed, not led by another. */
export const isOpenToBot = (thread: Omit<Reached, "id">): boolean =>
  (thread.controller ?? "human") === "agent" &&
  (thread.handler ?? null) === null &&
  (thread.agentsClosedAt ?? null) === null;

/**
 * May the bot of `rootId` have a say in this chat? Only when nobody took it, or
 * a chat on the way up to that one, for themselves. `above`: the nearest first.
 */
export const isWithinReach = (
  thread: Reached,
  above: ReadonlyArray<Reached>,
  rootId: string,
): boolean => {
  const at = above.findIndex((starter) => starter.id === rootId);
  return at >= 0 && [thread, ...above.slice(0, at)].every(isOpenToBot);
};

/** The same at the moment of the write; null: allowed, or not such a write. */
function botMoveFailure(input: {
  readonly origin: OrchestrationCommandOrigin | undefined;
  readonly thread: OrchestrationThread;
  readonly threads: ReadonlyArray<OrchestrationThread>;
}): string | null {
  const { origin, thread, threads } = input;
  if (origin?.kind !== "system" || origin.component !== BOT_MOVE_ORIGIN_COMPONENT) return null;
  const botId = /^bot:(\S+)/.exec(origin.reason?.trim() ?? "")?.[1];
  const above: Array<OrchestrationThread> = [];
  let next = thread.spawnedByThreadId ?? null;
  while (next !== null && !above.some((starter) => starter.id === next)) {
    const starter = threads.find((entry) => entry.id === next);
    if (starter === undefined) break;
    above.push(starter);
    if (starter.handler?.kind === "bot" && starter.handler.botId === botId) {
      const leads =
        starter.handler.pausedByHuman !== true && (starter.agentsClosedAt ?? null) === null;
      if (leads && isWithinReach(thread, above, starter.id)) return null;
      break;
    }
    next = starter.spawnedByThreadId ?? null;
  }
  return `not_thread_handler: Thread '${thread.id}' is not within reach of this bot.`;
}

/** Whether `origin` is allowed to clear (`handler: null`) the current thread handler. */
export function canReleaseThreadHandler(input: {
  readonly origin: OrchestrationCommandOrigin | undefined;
  readonly isHuman: boolean;
  readonly current: ThreadHandler;
}): boolean {
  const { origin, isHuman, current } = input;
  if (isHuman) return true;
  if (isBotHandedOrigin(origin)) {
    const originBotId = botIdFromOrigin(origin);
    return current.kind === "bot" && originBotId !== null && originBotId === current.botId;
  }
  if (origin?.kind === "system") return true;
  return origin?.kind === "agent" && origin.threadId === current.threadId;
}

/**
 * Pure TOCTOU check for Bot 2.0 reverse-channel commands against live readModel.
 * Returns an invariant error detail string (`<code>: <message>`) or `null` if allowed.
 */
export function botHandedInvariantFailure(input: {
  readonly origin: OrchestrationCommandOrigin | undefined;
  readonly thread: Pick<
    OrchestrationThread,
    "id" | "archivedAt" | "handler" | "agentsClosedAt" | "activities"
  >;
  readonly checkDrainMode: boolean;
  readonly userInputRequestId?: string | undefined;
}): string | null {
  if (!isBotHandedOrigin(input.origin)) return null;
  const { origin, thread } = input;
  if (thread.archivedAt !== null) {
    return `thread_not_found: Thread '${thread.id}' is archived.`;
  }
  const handler = thread.handler ?? null;
  const originBotId = botIdFromOrigin(origin);
  if (
    handler === null ||
    handler.kind !== "bot" ||
    originBotId === null ||
    handler.botId !== originBotId
  ) {
    return `not_thread_handler: Thread '${thread.id}' is not actively handled by this bot.`;
  }
  if (handler.pausedByHuman === true) {
    return `paused_by_human: Bot handling on thread '${thread.id}' is paused by the person.`;
  }
  if ((thread.agentsClosedAt ?? null) !== null) {
    return `agents_closed: The person closed thread '${thread.id}' to agents.`;
  }
  if (input.checkDrainMode && (handler.mode ?? "takeover") === "drain_and_close") {
    return `drain_mode_no_new_turns: Thread '${thread.id}' is in drain_and_close mode.`;
  }
  if (pendingApprovalCountOf(thread) > 0) {
    return `approval_human_only: Thread '${thread.id}' has a pending approval; only the person may answer it.`;
  }
  if (input.userInputRequestId !== undefined) {
    const matchesApproval = thread.activities.some(
      (activity) =>
        activity.kind === "approval.requested" &&
        activityRequestId(activity.payload) === input.userInputRequestId,
    );
    if (matchesApproval) {
      return `approval_human_only: Request '${input.userInputRequestId}' is a system approval; only the person may answer it.`;
    }
  }
  return null;
}

/** Effect wrapper around `botHandedInvariantFailure` for `decider.ts`. */
export function requireBotHandedInvariants(input: {
  readonly command: OrchestrationCommand;
  readonly origin: OrchestrationCommandOrigin | undefined;
  readonly thread: OrchestrationThread;
  /** A step: one by which a bot moves a chat has to be within its reach. */
  readonly threads?: ReadonlyArray<OrchestrationThread>;
  readonly checkDrainMode: boolean;
  readonly userInputRequestId?: string | undefined;
}): Effect.Effect<void, OrchestrationCommandInvariantError> {
  const { threads } = input;
  const detail =
    botHandedInvariantFailure(input) ?? (threads ? botMoveFailure({ ...input, threads }) : null);
  return detail === null
    ? Effect.void
    : Effect.fail(
        new OrchestrationCommandInvariantError({ commandType: input.command.type, detail }),
      );
}

/** Reject `thread.approval.respond` when originating from a Bot 2.0 handler. */
export function forbidBotHandedApproval(input: {
  readonly command: OrchestrationCommand;
  readonly origin: OrchestrationCommandOrigin | undefined;
  readonly threadId: ThreadId;
}): Effect.Effect<void, OrchestrationCommandInvariantError> {
  if (!isBotHandedOrigin(input.origin)) return Effect.void;
  return Effect.fail(
    new OrchestrationCommandInvariantError({
      commandType: input.command.type,
      detail: `approval_human_only: System approvals on thread '${input.threadId}' can only be answered by the person.`,
    }),
  );
}

/** Build the `thread.handler-changed` payload when the human pauses a bot-handed chat. */
export function pausedBotHandlerPayload(input: {
  readonly threadId: ThreadId;
  readonly current: ThreadHandler | null | undefined;
  readonly isHuman: boolean;
  readonly at: string;
}) {
  if (!input.isHuman) return null;
  const paused = pausedBotHandlerOf(input.current, input.at);
  if (paused === null) return null;
  return {
    threadId: input.threadId,
    handler: paused,
    previousHandler: input.current ?? null,
    reason: "human-paused" as const,
    updatedAt: input.at,
  };
}

const clip = (text: string | null | undefined, max: number): string | null => {
  const trimmed = text?.trim() ?? "";
  if (trimmed.length === 0) return null;
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max - 1).trimEnd()}…`;
};

export const clipHandlerNote = (note: string | null | undefined) =>
  clip(note, HANDLER_NOTE_MAX_CHARS);
export const clipHandlerTitle = (title: string | null | undefined) =>
  clip(title, HANDLER_TITLE_MAX_CHARS);
export const clipHandlerLabel = (label: string | null | undefined) =>
  clip(label, HANDLER_TITLE_MAX_CHARS);

/** The chats `handlerThreadId` handles (to give back when it is deleted or archived). */
export function chatsHandledBy(
  threads: ReadonlyArray<HandlerThreadView>,
  handlerThreadId: string,
): ReadonlyArray<string> {
  return threads
    .filter(
      (thread) =>
        thread.handler?.threadId === handlerThreadId && (thread.deletedAt ?? null) === null,
    )
    .map((thread) => thread.id);
}

/**
 * The Needs-you line when a handler is deleted or archived and the chat
 * comes back to the person (T63): "“Launch week” was removed — the chat is
 * yours again". Within PERSON_CALL_REASON_MAX_CHARS.
 */
export function handlerGoneReason(handlerTitle: string | null | undefined): string {
  const tail = " was removed — the chat is yours again";
  const title = clip(handlerTitle, 120);
  return title === null ? `The chat handling it${tail}` : `“${title}”${tail}`;
}

/** The `thread.person-called` payload for a chat whose handler is gone (T63). */
export function handlerGoneCall(
  threadId: ThreadId,
  handlerTitle: string | null | undefined,
  at: string,
) {
  return {
    threadId,
    calledAt: at,
    calledByThreadId: null,
    reason: handlerGoneReason(handlerTitle),
    updatedAt: at,
  };
}

/** How long a handed chat's Ready may wait for its handler before the person sees it (T63). */
export const HANDED_READY_UNCLAIMED_MS = 2 * 60 * 60_000;

/** The Needs-you line when the handler hasn't picked a Ready up in time (T63). */
export function handedReadyUnclaimedReason(handlerTitle: string | null | undefined): string {
  const tail = " hasn't picked this up for 2 h — have a look";
  const title = clip(handlerTitle, 120);
  return title === null ? `Its handler${tail}` : `“${title}”${tail}`;
}
