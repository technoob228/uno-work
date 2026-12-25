/**
 * The pure parts of Home: which chats to put under "Continue", which ones wait
 * for the person, the greeting, and the built-in widget ids (the layout itself
 * is homeLayout.ts).
 */
import { isAssistantProjectId } from "@t3tools/contracts";

import { isLedByBot } from "../../../agentTasks.logic";
import { threadKey } from "../../../inbox/inboxActions.logic";
import { canOfferChatDone } from "../../../inbox/openRequests.logic";
import { resolveSidebarThreadStatus } from "../../Sidebar.logic";
import { isAgentStartedChat, isPersonCallPending } from "../../Sidebar.owner";
import { isYourTurn } from "../../Sidebar.yourTurn";
import type { SidebarThreadSummary } from "../../../types";

// ------------------------------------------------------------------ chats --

export type HomeThread = SidebarThreadSummary & { readonly lastVisitedAt?: string | undefined };

/** When the chat last moved: its own update time, else its last turn, else creation. */
export function threadActivityAt(thread: SidebarThreadSummary): number {
  const candidates = [
    thread.updatedAt,
    thread.latestTurn?.completedAt ?? null,
    thread.latestUserMessageAt,
    thread.createdAt,
  ];
  for (const value of candidates) {
    if (!value) continue;
    const ms = Date.parse(value);
    if (Number.isFinite(ms)) return ms;
  }
  return 0;
}

/**
 * Chats Home may show at all: not archived, not a Helper chat, not snoozed
 * right now, and not one a bot leads (what that one asks is the bot's to say).
 */
export function isHomeVisibleThread(thread: SidebarThreadSummary, now: number): boolean {
  if (thread.archivedAt !== null) return false;
  if (isAssistantProjectId(thread.projectId)) return false;
  if (isLedByBot(thread)) return false;
  if (thread.snoozedUntil) {
    const until = Date.parse(thread.snoozedUntil);
    if (Number.isFinite(until) && until > now) return false;
  }
  return true;
}

export interface HomeThreadStatus {
  readonly kind: "approval" | "input" | "working" | "failed" | "stopped" | "done";
  readonly label: string;
  readonly colorClass: string;
  readonly dotClass: string;
  readonly pulse: boolean;
}

/**
 * The chat's status the way the sidebar reads it (same states, same hues:
 * amber approval, indigo input, sky working, red failed, emerald for a
 * finished chat waiting on the person), in Home's words. Null for a quiet chat.
 */
export function homeThreadStatus(thread: HomeThread): HomeThreadStatus | null {
  switch (resolveSidebarThreadStatus(thread)) {
    case "approval":
      return {
        kind: "approval",
        label: "Needs approval",
        colorClass: "text-amber-600 dark:text-amber-300/90",
        dotClass: "bg-amber-500 dark:bg-amber-300/90",
        pulse: false,
      };
    case "input":
      return {
        kind: "input",
        label: "Asks you",
        colorClass: "text-indigo-600 dark:text-indigo-300/90",
        dotClass: "bg-indigo-500 dark:bg-indigo-300/90",
        pulse: false,
      };
    case "working":
      return {
        kind: "working",
        label: "Working",
        colorClass: "text-sky-600 dark:text-sky-300/80",
        dotClass: "bg-sky-500 dark:bg-sky-300/80",
        pulse: true,
      };
    case "failed":
      return {
        kind: "failed",
        label: "Failed",
        colorClass: "text-red-600 dark:text-red-300",
        dotClass: "bg-red-500 dark:bg-red-300",
        pulse: false,
      };
    case "stopped":
      return {
        kind: "stopped",
        label: "Stopped",
        colorClass: "text-muted-foreground",
        dotClass: "bg-muted-foreground/50",
        pulse: false,
      };
    case "ready":
      return isYourTurn(thread, new Date().toISOString())
        ? {
            kind: "done",
            label: "Ready",
            colorClass: "text-emerald-600 dark:text-emerald-300/90",
            dotClass: "bg-emerald-500 dark:bg-emerald-300/90",
            pulse: false,
          }
        : null;
  }
}

/**
 * Done on a Continue card: not while the chat works or waits for an Allow /
 * an answer — the request card in the chat would stay unanswered (WG-13).
 */
export function canMarkHomeChatDone(thread: HomeThread): boolean {
  return canOfferChatDone(resolveSidebarThreadStatus(thread));
}

const CONTINUE_RANK: Record<HomeThreadStatus["kind"], number> = {
  approval: 0,
  input: 1,
  working: 2,
  failed: 3,
  stopped: 3,
  done: 3,
};

/**
 * How much a chat asks for attention, lower first: an approval, a question,
 * working now, a result (or a failure) not dealt with yet, then everything else.
 */
export function continueRank(thread: HomeThread): number {
  const status = homeThreadStatus(thread);
  return status ? CONTINUE_RANK[status.kind] : 4;
}

/**
 * Whether a chat belongs in Continue at all. A settled chat (Settle in the
 * sidebar, Done on Home or in the Inbox) stays out unless it waits for the
 * person right now (an approval or a question); a chat snoozed in the Inbox
 * stays out like a chat snoozed in the sidebar.
 */
export function isContinueCandidate(
  thread: HomeThread,
  now: number,
  inboxSnoozedThreadIds: ReadonlySet<string> = new Set(),
): boolean {
  if (!isHomeVisibleThread(thread, now)) return false;
  const rank = continueRank(thread);
  const needsYou = rank <= 1;
  if (thread.settledOverride === "settled" && !needsYou) return false;
  if (inboxSnoozedThreadIds.has(thread.id) && !needsYou) return false;
  return true;
}

/** The chats to pick up where the person left off: most urgent first, then most recent. */
export function pickContinueThreads(
  threads: ReadonlyArray<HomeThread>,
  {
    now,
    limit = 3,
    inboxSnoozedThreadIds,
  }: { now: number; limit?: number; inboxSnoozedThreadIds?: ReadonlySet<string> },
): HomeThread[] {
  return threads
    .filter((thread) => isContinueCandidate(thread, now, inboxSnoozedThreadIds))
    .map((thread) => ({ thread, rank: continueRank(thread), at: threadActivityAt(thread) }))
    .toSorted((a, b) => a.rank - b.rank || b.at - a.at)
    .slice(0, limit)
    .map((entry) => entry.thread);
}

/** The part of an Inbox item Continue reads (see `InboxItem`). */
export interface ContinueInboxItem {
  readonly id: string;
  readonly kind: string;
  readonly updatedAt: string;
  readonly readAt: string | null;
  readonly snoozedUntil: string | null;
  readonly open: { readonly kind: string; readonly threadId?: string } | null;
}

/** Chats with an Inbox item snoozed right now (the item opens the chat). */
export function inboxSnoozedThreadIds(
  items: ReadonlyArray<ContinueInboxItem>,
  now: number,
): Set<string> {
  const out = new Set<string>();
  for (const item of items) {
    if (item.open?.kind !== "thread" || !item.open.threadId) continue;
    if (item.snoozedUntil && Date.parse(item.snoozedUntil) > now) out.add(item.open.threadId);
  }
  return out;
}

export type ContinueCard<I extends ContinueInboxItem = ContinueInboxItem> =
  | { readonly kind: "chat"; readonly key: string; readonly thread: HomeThread }
  | { readonly kind: "notification"; readonly key: string; readonly item: I };

/** An unread app notification sits with results not dealt with yet. */
const NOTIFICATION_RANK = 3;

/**
 * "What needs you / pick up": chats and unread, not snoozed app notifications
 * from the Inbox in one list — approvals and questions first, then working
 * chats, then results, failures and notifications by time, then the rest.
 * Read (opened), snoozed or dismissed notifications are not here: Continue
 * and the Inbox agree.
 */
export function pickContinueItems<I extends ContinueInboxItem>(
  threads: ReadonlyArray<HomeThread>,
  inbox: ReadonlyArray<I>,
  {
    now,
    limit = 4,
    withoutQuiet = false,
  }: {
    now: number;
    limit?: number;
    /** Leave out the chats that neither move nor wait for anybody. */
    withoutQuiet?: boolean;
  },
): ContinueCard<I>[] {
  const snoozed = inboxSnoozedThreadIds(inbox, now);
  const entries: Array<{ card: ContinueCard<I>; rank: number; at: number }> = [];
  for (const thread of threads) {
    if (!isContinueCandidate(thread, now, snoozed)) continue;
    if (withoutQuiet && homeThreadStatus(thread) === null) continue;
    entries.push({
      card: { kind: "chat", key: `chat:${thread.environmentId}:${thread.id}`, thread },
      rank: continueRank(thread),
      at: threadActivityAt(thread),
    });
  }
  for (const item of inbox) {
    if (item.kind !== "app" || item.readAt !== null) continue;
    if (item.snoozedUntil && Date.parse(item.snoozedUntil) > now) continue;
    entries.push({
      card: { kind: "notification", key: `inbox:${item.id}`, item },
      rank: NOTIFICATION_RANK,
      at: Date.parse(item.updatedAt) || 0,
    });
  }
  return entries
    .toSorted((a, b) => a.rank - b.rank || b.at - a.at)
    .slice(0, limit)
    .map((entry) => entry.card);
}

/**
 * Chats waiting for the person: an approval or a question. Approvals first,
 * newest first. A question skipped for now (`skippedQuestions`: its Inbox
 * item is snoozed, keys `environmentId:threadId`) stays out until it wakes.
 */
/** Session states in which an agent is still there to act on the answer. */
const LIVE_SESSION = new Set(["idle", "starting", "running", "ready"]);

/**
 * A chat an agent, Uno or an app started waits for the person only while its
 * agent is still there to go on, or when the agent called them in. Night QA
 * 18.12: Misha's "12 waiting for you" were twelve chats agents had started six
 * weeks earlier, sessions long stopped, their approvals no longer answerable.
 * A chat the person started always counts.
 */
export function agentChatStillWaits(thread: HomeThread): boolean {
  if (!isAgentStartedChat(thread)) return true;
  if (isPersonCallPending(thread)) return true;
  return thread.session !== null && LIVE_SESSION.has(thread.session.orchestrationStatus);
}

export function attentionThreads(
  threads: ReadonlyArray<HomeThread>,
  now: number,
  skippedQuestions: ReadonlySet<string> = new Set(),
): HomeThread[] {
  return threads
    .filter(
      (thread) =>
        isHomeVisibleThread(thread, now) &&
        agentChatStillWaits(thread) &&
        (thread.hasPendingApprovals ||
          (thread.hasPendingUserInput &&
            !skippedQuestions.has(threadKey(thread.environmentId, thread.id)))),
    )
    .toSorted(
      (a, b) =>
        Number(b.hasPendingApprovals) - Number(a.hasPendingApprovals) ||
        threadActivityAt(b) - threadActivityAt(a),
    );
}

/** The recent chats list: visible chats, newest first. */
export function recentThreads(
  threads: ReadonlyArray<HomeThread>,
  { now, limit = 8 }: { now: number; limit?: number },
): HomeThread[] {
  return threads
    .filter((thread) => isHomeVisibleThread(thread, now))
    .toSorted((a, b) => threadActivityAt(b) - threadActivityAt(a))
    .slice(0, limit);
}

/** "now", "12 min", "3 h", "2 d" — how long ago, short. */
export function shortAgo(ms: number, now: number): string {
  if (ms <= 0) return "";
  const minutes = Math.floor((now - ms) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h`;
  const days = Math.floor(hours / 24);
  return days === 1 ? "yesterday" : `${days} d`;
}

export function greeting(hour: number): string {
  if (hour < 5) return "Good night";
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}

// ---------------------------------------------------------------- widgets --

export const HOME_WIDGET_IDS = [
  "files",
  "apps",
  "computer",
  "needs-you",
  "recent-chats",
  "cloud",
  "sites",
  "ai-spend",
  "plan-limits",
] as const;

export type HomeWidgetId = (typeof HOME_WIDGET_IDS)[number];

export const DEFAULT_HOME_WIDGETS: ReadonlyArray<HomeWidgetId> = ["files", "apps"];

/**
 * Widgets that make sense on their own in the card a pin opens. The rest lean
 * on Home's state, or repeat Files, Apps and Home in the row above.
 */
export const PINNABLE_HOME_WIDGETS = ["plan-limits", "ai-spend", "cloud", "sites"] as const;

export type PinnableHomeWidgetId = (typeof PINNABLE_HOME_WIDGETS)[number];

export function isPinnableHomeWidget(value: unknown): value is PinnableHomeWidgetId {
  return (
    typeof value === "string" && (PINNABLE_HOME_WIDGETS as ReadonlyArray<string>).includes(value)
  );
}

export function isHomeWidgetId(value: unknown): value is HomeWidgetId {
  return typeof value === "string" && (HOME_WIDGET_IDS as ReadonlyArray<string>).includes(value);
}

/**
 * The 0.0.81 widget list (read once to migrate to homeLayout.ts), cleaned:
 * known ids only, each once. Anything unreadable
 * gives the default layout, so a bad value in storage never blanks Home.
 */
export function normalizeHomeWidgets(raw: unknown): HomeWidgetId[] {
  if (!Array.isArray(raw)) return [...DEFAULT_HOME_WIDGETS];
  const seen = new Set<HomeWidgetId>();
  for (const item of raw) {
    if (isHomeWidgetId(item)) seen.add(item);
  }
  return [...seen];
}

// ------------------------------------------------------------------ files --

function modifiedMs(entry: { readonly modifiedAt: string }): number {
  const ms = Date.parse(entry.modifiedAt);
  return Number.isFinite(ms) ? ms : 0;
}

/** The home folder's latest-changed visible entries, newest first. */
export function recentHomeEntries<
  T extends { readonly name: string; readonly hidden: boolean; readonly modifiedAt: string },
>(entries: ReadonlyArray<T>, limit = 4): T[] {
  return entries
    .filter((entry) => !entry.hidden && !entry.name.startsWith("."))
    .toSorted((a, b) => modifiedMs(b) - modifiedMs(a))
    .slice(0, limit);
}

// -------------------------------------------------------------- approvals --

/**
 * An approval as one short question for a Needs-you row: "Run `npm i`?",
 * "Change files?". The subject is the agent's own detail, cut to one line.
 */
export function approvalQuestion(approval: {
  readonly requestKind: "command" | "file-read" | "file-change" | "other";
  readonly detail?: string | undefined;
}): { readonly lead: string; readonly subject: string | null } {
  const line = approval.detail?.trim().split("\n")[0]?.trim() ?? "";
  const subject = line ? (line.length > 80 ? `${line.slice(0, 79)}…` : line) : null;
  switch (approval.requestKind) {
    case "command":
      return subject ? { lead: "Run", subject } : { lead: "Run a command", subject: null };
    case "file-read":
      return subject ? { lead: "Read", subject } : { lead: "Read a file", subject: null };
    case "file-change":
      return subject ? { lead: "Change", subject } : { lead: "Change files", subject: null };
    case "other":
      return subject ? { lead: "Allow", subject } : { lead: "Go on", subject: null };
  }
}
