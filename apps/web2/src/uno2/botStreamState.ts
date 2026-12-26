/**
 * Pure state helpers for Fluid Bot conversations:
 * - Optimistic user message merging & deduplication against server stream
 * - Per-bot awaiting-reply tracker (survives Home → Bot navigation; 120s cap)
 * - Choice card question deduplication against `message.text`
 * - Attached fenced-file parsing for compact chips inside user bubbles
 * - Drafts per bot, kept in localStorage
 *
 * @module uno2/botStreamState
 */
import { repeatsPersonal, seenText } from "./personalMessage";
import type {
  BotBurst,
  BotCard,
  BotLiveReply,
  BotMessage,
  BotStreamResponse,
  BotTask,
} from "./types";
import { ownStorage } from "./ownStorage";

// ── Optimistic user messages ─────────────────────────────────────────────────

export interface OptimisticUserMessage {
  readonly id: string;
  readonly text: string;
  readonly created_at: string;
  /** Highest server `seq` before this message was sent; null = the history wasn't read yet. */
  readonly baselineMaxSeq: number | null;
  /** The server's id for it, once the server said so. */
  readonly landedId?: string | undefined;
  /** It didn't go out: shown with "Send again" (`unsentBotMessages.ts`). */
  readonly notSent?: boolean | undefined;
  /** Why, in the service's words. */
  readonly reason?: string | undefined;
  /** It was the connection: it goes out again by itself (`resendUnsentMessages.ts`). */
  readonly retry?: boolean | undefined;
  /**
   * When it left, while its fate is unknown: a reload cut the wait for the
   * answer, and the message itself may still arrive.
   */
  readonly leftAt?: number | undefined;
}

/** Server and person's clocks may differ by this much. */
const CLOCK_SKEW_MS = 60_000;

/**
 * Is this server message the one just sent? Without the history (`baselineMaxSeq`
 * null) an older message with the same words is told apart by its time.
 */
function isSentMessage(
  msg: Pick<BotMessage, "seq" | "sender" | "text" | "private" | "created_at">,
  sent: Pick<OptimisticUserMessage, "text" | "created_at" | "baselineMaxSeq">,
): boolean {
  if (msg.sender !== "user" || seenText(msg).trim() !== sent.text.trim()) return false;
  if (sent.baselineMaxSeq !== null) return msg.seq > sent.baselineMaxSeq;
  return Date.parse(msg.created_at) >= Date.parse(sent.created_at) - CLOCK_SKEW_MS;
}

/** Highest `seq` in a list of messages, or 0 if empty. */
export function maxMessageSeq(messages: readonly Pick<BotMessage, "seq">[]): number {
  let max = 0;
  for (const msg of messages) {
    if (msg.seq > max) max = msg.seq;
  }
  return max;
}

/** Highest `seq` of a bot message (`sender === "bot"`), or 0 if none. */
export function maxBotMessageSeq(messages: readonly Pick<BotMessage, "seq" | "sender">[]): number {
  let max = 0;
  for (const msg of messages) {
    if (msg.sender === "bot" && msg.seq > max) max = msg.seq;
  }
  return max;
}

/**
 * Merges paginated/older messages with the live stream, deduplicating by `id`
 * and sorting ascending by `seq`. Newer entries from `live` win on same `id`.
 */
export function mergeMessagePages(
  older: readonly BotMessage[],
  live: readonly BotMessage[],
): readonly BotMessage[] {
  if (older.length === 0) return live;
  const byId = new Map<string, BotMessage>();
  for (const msg of older) byId.set(msg.id, msg);
  for (const msg of live) byId.set(msg.id, msg);
  return [...byId.values()].toSorted((a, b) => a.seq - b.seq);
}

/**
 * Appends pending optimistic user messages that have not yet appeared in
 * `serverMessages` (1-to-1 matched by trimmed text with `seq > baselineMaxSeq`).
 */
export function mergeStreamWithOptimistic(
  serverMessages: readonly BotMessage[],
  optimistic: readonly OptimisticUserMessage[],
): {
  readonly messages: readonly BotMessage[];
  readonly unresolved: readonly OptimisticUserMessage[];
} {
  if (optimistic.length === 0) {
    return { messages: serverMessages, unresolved: [] };
  }
  const claimedServerIds = new Set<string>();
  const unresolved: OptimisticUserMessage[] = [];

  for (const opt of optimistic) {
    const match = serverMessages.find(
      (msg) =>
        !claimedServerIds.has(msg.id) && (msg.id === opt.landedId || isSentMessage(msg, opt)),
    );
    if (match) {
      claimedServerIds.add(match.id);
    } else {
      unresolved.push(opt);
    }
  }

  if (unresolved.length === 0) {
    return { messages: serverMessages, unresolved: [] };
  }

  let seq = maxMessageSeq(serverMessages);
  const appended: BotMessage[] = unresolved.map((opt) => {
    seq += 1;
    return {
      seq,
      id: opt.id,
      sender: "user",
      text: opt.text,
      created_at: opt.created_at,
    };
  });

  return {
    messages: [...serverMessages, ...appended],
    unresolved,
  };
}

/**
 * Did a message whose request failed reach the bot after all? The answer can be
 * lost (a dropped connection, a gateway timeout) with the message delivered:
 * calling it "not sent" makes the person send it twice. `shown`: the label of a
 * pressed button, which the bot may keep instead of the value that was sent.
 */
export function messageLanded(
  messages: readonly Pick<BotMessage, "seq" | "sender" | "text" | "private" | "created_at">[],
  sent: Pick<OptimisticUserMessage, "text" | "created_at" | "baselineMaxSeq">,
  shown?: string,
): boolean {
  return messages.some(
    (msg) =>
      isSentMessage(msg, sent) || (!!shown?.trim() && isSentMessage(msg, { ...sent, text: shown })),
  );
}

/** Client-side stale guard matching the engine's 90s TTL for `live_reply`. */
export const LIVE_REPLY_STALE_MS = 90_000;

/**
 * Returns `live_reply` only when it carries visible words and is still fresh
 * (not older than 90s). Returns `null` when empty, absent, or stale.
 */
export function activePolledLiveReply(
  liveReply: BotLiveReply | null | undefined,
  nowMs = Date.now(),
): BotLiveReply | null {
  if (!liveReply || liveReply.text.trim().length === 0) return null;
  const updatedMs = Date.parse(liveReply.updated_at);
  if (Number.isFinite(updatedMs) && nowMs - updatedMs > LIVE_REPLY_STALE_MS) return null;
  return liveReply;
}

/**
 * Immediately patches a cached `BotStreamResponse` with `user_message`, `reply`,
 * `spawned_tasks`, and an answered `card_id` so the UI never flashes waiting for
 * the background refetch.
 */
export function patchBotStreamCache(
  previous: BotStreamResponse | undefined,
  patch: {
    readonly userMessage?: BotMessage | undefined;
    readonly reply?: BotMessage | null | undefined;
    readonly spawnedTasks?: readonly BotTask[] | undefined;
    readonly bursts?: readonly BotBurst[] | undefined;
    readonly answeredCardId?: string | undefined;
    readonly answeredText?: string | undefined;
  },
): BotStreamResponse | undefined {
  if (!previous) return previous;
  let messages = previous.messages;

  if (patch.answeredCardId && patch.answeredText) {
    const answer = patch.answeredText;
    const cardId = patch.answeredCardId;
    messages = messages.map((msg) => {
      if (!msg.cards?.some((card) => card.kind === "choice" && card.id === cardId)) return msg;
      return {
        ...msg,
        cards: msg.cards.map((card) =>
          card.kind === "choice" && card.id === cardId ? { ...card, selected: answer } : card,
        ),
      };
    });
  }

  const additions = [patch.userMessage, patch.reply].filter(
    (item): item is BotMessage => item !== null && item !== undefined,
  );
  if (additions.length > 0) {
    const byId = new Map<string, BotMessage>();
    for (const msg of messages) byId.set(msg.id, msg);
    for (const msg of additions) byId.set(msg.id, msg);
    messages = [...byId.values()].toSorted((a, b) => a.seq - b.seq);
  }

  let activeTasks = previous.active_tasks;
  if (patch.spawnedTasks && patch.spawnedTasks.length > 0) {
    const byTaskId = new Map<string, BotTask>();
    for (const task of activeTasks) byTaskId.set(task.id, task);
    for (const task of patch.spawnedTasks) byTaskId.set(task.id, task);
    activeTasks = [...byTaskId.values()];
  }

  let bursts = previous.bursts;
  if (patch.bursts && patch.bursts.length > 0) {
    const byBurstId = new Map<string, BotBurst>();
    for (const burst of bursts ?? []) byBurstId.set(burst.id, burst);
    for (const burst of patch.bursts) byBurstId.set(burst.id, burst);
    bursts = [...byBurstId.values()];
  }

  // Once the final reply lands, clear any transient live_interim / live_reply carried from polling.
  const keepLiveInterim = !patch.reply && previous.live_interim;
  const keepLiveReply = !patch.reply && previous.live_reply;
  return {
    messages,
    active_tasks: activeTasks,
    ...(keepLiveInterim ? { live_interim: previous.live_interim } : {}),
    ...(keepLiveReply ? { live_reply: previous.live_reply } : {}),
    ...(bursts && bursts.length > 0 ? { bursts } : {}),
  };
}

// ── Awaiting queued reply across routes (120s window) ────────────────────────

export const AWAITING_REPLY_TIMEOUT_MS = 120_000;

export interface AwaitingBotReply {
  readonly startedAt: string;
  readonly expiresAtMs: number;
  readonly baselineBotSeq: number;
}

const awaitingByBot = new Map<string, AwaitingBotReply>();
const awaitingListeners = new Set<() => void>();

function notifyAwaiting(): void {
  for (const listener of awaitingListeners) listener();
}

export function markBotAwaitingReply(
  botId: string,
  input: { readonly baselineBotSeq: number; readonly startedAt?: string; readonly nowMs?: number },
): void {
  const nowMs = input.nowMs ?? Date.now();
  const existing = awaitingByBot.get(botId);
  awaitingByBot.set(botId, {
    startedAt: existing?.startedAt ?? input.startedAt ?? new Date(nowMs).toISOString(),
    expiresAtMs: nowMs + AWAITING_REPLY_TIMEOUT_MS,
    baselineBotSeq: Math.max(existing?.baselineBotSeq ?? 0, input.baselineBotSeq),
  });
  notifyAwaiting();
}

export function clearBotAwaitingReply(botId: string): void {
  if (awaitingByBot.delete(botId)) {
    notifyAwaiting();
  }
}

export function getBotAwaitingReply(
  botId: string | null,
  nowMs = Date.now(),
): AwaitingBotReply | null {
  if (!botId) return null;
  const entry = awaitingByBot.get(botId);
  if (!entry) return null;
  if (nowMs >= entry.expiresAtMs) {
    awaitingByBot.delete(botId);
    return null;
  }
  return entry;
}

export function subscribeBotAwaitingReply(listener: () => void): () => void {
  awaitingListeners.add(listener);
  return () => awaitingListeners.delete(listener);
}

export function clearAllAwaitingRepliesForTests(): void {
  awaitingByBot.clear();
  notifyAwaiting();
}

// ── Choice card text deduplication ───────────────────────────────────────────

const BRACKET_TITLE_ONLY = /^\[[^\]]+\]$/;

/**
 * Prevents a choice card's question from rendering twice (once in `message.text`
 * and again inside `<ChoiceCardView>`).
 * - Exact match (`text === question`) → returns `""`
 * - Ends with `question`: if the prefix is empty or just `[Title]`, returns `""`;
 *   otherwise keeps the non-duplicate prefix prose.
 */
export function dedupeChoiceCardText(text: string, cards: readonly BotCard[] | undefined): string {
  const trimmed = text.trim();
  if (!trimmed || !cards || cards.length === 0) return trimmed;
  for (const card of cards) {
    if (card.kind !== "choice") continue;
    const question = card.question.trim();
    if (!question) continue;
    if (trimmed === question) return "";
    if (trimmed.endsWith(question)) {
      const prefix = trimmed.slice(0, trimmed.length - question.length).trim();
      if (!prefix || BRACKET_TITLE_ONLY.test(prefix)) return "";
      // Strip a trailing separator line if the question sat on its own paragraph.
      return prefix.replace(/[\s—–:-]+$/, "").trim();
    }
  }
  return trimmed;
}

/**
 * Keeps already-shown streamed prose above a choice card when the final reply
 * landed with only the card (empty text, or text equal to the card's question).
 * Returns null whenever the final message already carries its own visible text,
 * so a revised final reply can never render twice.
 */
export function preservedStreamedLeadIn(
  reply: Pick<BotMessage, "text" | "cards"> | null | undefined,
  live: { readonly kind: "streamed" | "interim" | "thinking"; readonly text?: string },
): string | null {
  if (!reply || live.kind !== "streamed") return null;
  const cards = reply.cards;
  if (!cards || !cards.some((card) => card.kind === "choice")) return null;
  // Onboarding confirmation cards read `message.text` as their own preview body.
  if (cards.some((card) => card.kind === "choice" && card.meta?.kind === "confirm_onboarding")) {
    return null;
  }
  if (dedupeChoiceCardText(reply.text, cards).length > 0) return null;
  const candidate = dedupeChoiceCardText(live.text ?? "", cards);
  if (!candidate) return null;
  const lowerCandidate = candidate.toLowerCase();
  for (const card of cards) {
    if (card.kind !== "choice") continue;
    const question = card.question.trim().toLowerCase();
    if (question && question.includes(lowerCandidate)) return null;
  }
  return candidate;
}

// ── Attached fenced-file parsing in user messages ────────────────────────────

export interface ParsedUserAttachment {
  readonly name: string;
  readonly lang: string;
  readonly content: string;
  readonly lines: number;
  readonly bytes: number;
}

const FENCED_ATTACHMENT_REGEX =
  /(?:^|\n\n)\*\*([^\n*]{1,200})\*\*\n(```|~~~)([\w+#.-]*)\n([\s\S]*?)\n\2(?=$|\n\n)/g;

/**
 * Extracts fenced file blocks generated by `composeMessageWithAttachments`
 * (`**filename**\n```lang\n...\n````) so user bubbles render compact file chips
 * instead of dumping megabytes of raw code text.
 */
export function parseUserMessageAttachments(raw: string): {
  readonly text: string;
  readonly attachments: readonly ParsedUserAttachment[];
} {
  if (!raw.includes("**") || (!raw.includes("```") && !raw.includes("~~~"))) {
    return { text: raw, attachments: [] };
  }
  const attachments: ParsedUserAttachment[] = [];
  const textParts: string[] = [];
  let cursor = 0;

  for (const match of raw.matchAll(FENCED_ATTACHMENT_REGEX)) {
    const matchStart = match.index ?? 0;
    const name = match[1]?.trim() ?? "";
    const lang = match[3] ?? "";
    const content = match[4] ?? "";
    if (!name) continue;
    if (matchStart > cursor) {
      textParts.push(raw.slice(cursor, matchStart));
    }
    attachments.push({
      name,
      lang,
      content,
      lines: content.length === 0 ? 0 : content.split("\n").length,
      bytes: new TextEncoder().encode(content).byteLength,
    });
    cursor = matchStart + match[0].length;
  }

  if (attachments.length === 0) {
    return { text: raw, attachments: [] };
  }
  if (cursor < raw.length) {
    textParts.push(raw.slice(cursor));
  }
  return {
    text: textParts.join("\n\n").trim(),
    attachments,
  };
}

// ── Drafts: kept through a reload and a restart of the app ───────────────────

const BOT_DRAFT_KEY_PREFIX = "uno2:bot-draft:";
/** What was typed on Home and not sent yet, whichever bot is picked. */
export const HOME_DRAFT_ID = "home:message";

export function readBotDraft(botId: string | null): string {
  if (!botId || typeof window === "undefined") return "";
  try {
    const key = `${BOT_DRAFT_KEY_PREFIX}${botId}`;
    return ownStorage("sessionStorage")?.getItem(key) || ownStorage()?.getItem(key) || "";
  } catch {
    return "";
  }
}

export function writeBotDraft(
  botId: string | null,
  draft: string,
  options?: {
    readonly messages?: readonly Pick<BotMessage, "text" | "private">[];
    readonly personal?: boolean;
  },
): void {
  if (!botId || typeof window === "undefined") return;
  try {
    const key = `${BOT_DRAFT_KEY_PREFIX}${botId}`;
    if (!draft) {
      ownStorage()?.removeItem(key);
      ownStorage("sessionStorage")?.removeItem(key);
      return;
    }
    if (options?.personal || repeatsPersonal(draft, options?.messages)) {
      ownStorage()?.removeItem(key);
      ownStorage("sessionStorage")?.setItem(key, draft);
    } else {
      ownStorage("sessionStorage")?.removeItem(key);
      ownStorage()?.setItem(key, draft);
    }
  } catch {
    // ignore storage errors
  }
}
