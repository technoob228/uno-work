/**
 * What the bell's popover lists: the same Inbox items as everywhere (daemon
 * snapshots merged newest first), filtered by the chips and grouped "Needs
 * you" first (unanswered approvals and fresh questions), then today, then
 * earlier. Snoozed items stay out.
 */
import { itemWaitsForYou } from "../../inbox/inboxNeedsYou.logic";
import { type InboxEntry, isSnoozed } from "../../inbox/inboxStore";

export type BellFilter = "all" | "needs-you" | "chats" | "apps";

export const BELL_FILTERS: ReadonlyArray<{ id: BellFilter; label: string }> = [
  { id: "all", label: "All" },
  { id: "needs-you", label: "Needs you" },
  { id: "chats", label: "Chats" },
  { id: "apps", label: "Apps" },
];

export interface BellSection {
  readonly id: "needs-you" | "today" | "earlier";
  readonly label: string;
  readonly items: ReadonlyArray<InboxEntry>;
}

function matches(item: InboxEntry, filter: BellFilter, waits: boolean): boolean {
  switch (filter) {
    case "needs-you":
      return waits;
    case "chats":
      return item.source.kind === "agent";
    case "apps":
      return item.source.kind !== "agent";
    default:
      return true;
  }
}

function sameDay(a: number, b: number): boolean {
  return new Date(a).toDateString() === new Date(b).toDateString();
}

const keyOf = (item: InboxEntry) => `${item.environmentId}:${item.id}`;

export function bellSections(
  entries: ReadonlyArray<InboxEntry>,
  filter: BellFilter,
  nowMs: number,
  /** The items that wait, when the chats are known too (`useUnifiedNeedsYou`). */
  waiting?: ReadonlyArray<InboxEntry>,
): ReadonlyArray<BellSection> {
  // By id: every reader of the store gets its own copies of the items.
  const waitingKeys = waiting ? new Set(waiting.map(keyOf)) : null;
  const needsYou: InboxEntry[] = [];
  const today: InboxEntry[] = [];
  const earlier: InboxEntry[] = [];
  for (const item of entries) {
    const waits = waitingKeys ? waitingKeys.has(keyOf(item)) : itemWaitsForYou(item, nowMs);
    if (isSnoozed(item, nowMs) || !matches(item, filter, waits)) continue;
    // A waiting approval / question stays on top until it is answered or dismissed.
    if (waits) needsYou.push(item);
    else if (sameDay(Date.parse(item.updatedAt), nowMs)) today.push(item);
    else earlier.push(item);
  }
  return [
    { id: "needs-you", label: "Needs you", items: needsYou },
    { id: "today", label: "Today", items: today },
    { id: "earlier", label: "Earlier", items: earlier },
  ];
}
