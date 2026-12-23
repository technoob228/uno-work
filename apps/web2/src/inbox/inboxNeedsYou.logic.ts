/**
 * Which Inbox items belong to "Needs you" — one rule for the bell, Home's
 * section and the sidebar's block, so their numbers never disagree.
 *
 * Without it a request with no card in the chat's own summary (a computer
 * over the plan's size, a call from an agent, a key it asked for) lived only
 * in the Inbox, and Needs you said "Nothing waits for you".
 */
import { INBOX_PENDING_FOR_YOU_BODY_PREFIX, type InboxItem } from "@t3tools/contracts";

import { type InboxEntry, isNeedsYou, isSnoozed } from "./inboxStore";

/**
 * A question or a request nobody answered for this long is history: it stays
 * in the list, but no longer calls. The agent that asked for an Allow has long
 * given up on it by then.
 */
export const QUESTION_WAITS_MS = 3 * 24 * 60 * 60_000;
export const APPROVAL_WAITS_MS = 24 * 60 * 60_000;

export function itemWaitsForYou(item: InboxItem, nowMs: number): boolean {
  if (!isNeedsYou(item) || item.readAt !== null || isSnoozed(item, nowMs)) return false;
  const waitsMs = item.kind === "agent.approval" ? APPROVAL_WAITS_MS : QUESTION_WAITS_MS;
  return nowMs - Date.parse(item.updatedAt) < waitsMs;
}

export function inboxThreadKey(item: Pick<InboxEntry, "environmentId" | "open">): string | null {
  return item.open?.kind === "thread" ? `${item.environmentId}:${item.open.threadId}` : null;
}

export interface NeedsYouThread {
  readonly environmentId: string;
  readonly id: string;
}

const keyOf = (thread: NeedsYouThread) => `${thread.environmentId}:${thread.id}`;

export interface ChatsOutOfTheQueue {
  /** Archived, settled or snoozed chats: their questions don't call. */
  readonly putAway: ReadonlySet<string>;
  /** Chats an agent started and leads: what waits in them is that agent's to answer. */
  readonly ledByAgent: ReadonlySet<string>;
  /** Chats whose agent is gone with its approval unanswered: an Allow reaches nobody. */
  readonly gone: ReadonlySet<string>;
}

const NO_CHATS: ChatsOutOfTheQueue = {
  putAway: new Set(),
  ledByAgent: new Set(),
  gone: new Set(),
};

/**
 * The items that wait: every approval someone still acts on, and one question
 * per chat (the newest; `entries` come newest first).
 */
export function waitingInboxItems(
  entries: ReadonlyArray<InboxEntry>,
  nowMs: number,
  chats: ChatsOutOfTheQueue = NO_CHATS,
): InboxEntry[] {
  const asked = new Set<string>();
  return entries.filter((item) => {
    if (!itemWaitsForYou(item, nowMs)) return false;
    const key = inboxThreadKey(item);
    if (item.kind === "agent.approval") return key === null || !chats.gone.has(key);
    if (key === null) return true;
    if (chats.putAway.has(key) || asked.has(key)) return false;
    if (
      chats.ledByAgent.has(key) &&
      (item.body ?? "").startsWith(INBOX_PENDING_FOR_YOU_BODY_PREFIX)
    ) {
      return false;
    }
    asked.add(key);
    return true;
  });
}

/** Items whose chat isn't listed as waiting already (the chat's row answers those). */
export function itemsBesideThreads(
  items: ReadonlyArray<InboxEntry>,
  threads: ReadonlyArray<NeedsYouThread>,
): InboxEntry[] {
  const listed = new Set(threads.map(keyOf));
  return items.filter((item) => {
    const key = inboxThreadKey(item);
    return key === null || !listed.has(key);
  });
}

/** Waiting chats with no item in the list (theirs was opened, so it is read). */
export function threadsBesideItems<T extends NeedsYouThread>(
  threads: ReadonlyArray<T>,
  items: ReadonlyArray<InboxEntry>,
): T[] {
  const listed = new Set(items.map(inboxThreadKey));
  return threads.filter((thread) => !listed.has(keyOf(thread)));
}

/** Something new since the list was last opened? Decides the bell's quiet dot. */
export function hasNewsSince(
  entries: ReadonlyArray<InboxItem>,
  seenAtMs: number,
  nowMs: number,
): boolean {
  return entries.some(
    (item) =>
      item.readAt === null && !isSnoozed(item, nowMs) && Date.parse(item.updatedAt) > seenAtMs,
  );
}
