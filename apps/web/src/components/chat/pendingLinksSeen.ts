/**
 * "Waiting for you" (T52): links the person read in the feed leave the list
 * (Misha 09.12: "it stays even when I scrolled and looked, until I click
 * the link"). A links item is read when, with the chat open and the window
 * in front, its links (or its message, if they aren't drawn as links) stay
 * in sight for a moment — or were in sight and the person then went on to
 * the end of the chat. Read is not "Not needed": the computer drops the item
 * for good (`seen`), it never shows under "hidden".
 */
import type { ThreadPendingItem } from "@t3tools/contracts";
import { normalizePendingLink } from "@t3tools/shared/pendingForYou";
import { useEffect, useRef } from "react";

/** How long a links item stays in sight (or the end of the chat does) to count as read. */
export const PENDING_SEEN_DWELL_MS = 1_500;
const TICK_MS = 500;

export interface PendingSeenTracker {
  /** Item id → since when it has been in sight, without a break. */
  readonly inSightSince: ReadonlyMap<string, number>;
  /** Items that were in sight at some moment (passed by on the way down). */
  readonly glimpsed: ReadonlySet<string>;
  /** Since when the person has been at the end of the chat; null: not there. */
  readonly atEndSince: number | null;
}

export const EMPTY_PENDING_SEEN_TRACKER: PendingSeenTracker = {
  inSightSince: new Map(),
  glimpsed: new Set(),
  atEndSince: null,
};

/**
 * One look at the feed. `active`: the chat is open, its window in front and
 * focused; anything else breaks every dwell (a quick switch of tabs reads
 * nothing). Returns the items read just now.
 */
export function stepPendingSeen(
  tracker: PendingSeenTracker,
  look: {
    readonly now: number;
    readonly active: boolean;
    readonly waiting: ReadonlyArray<string>;
    readonly inSight: ReadonlySet<string>;
    readonly atEnd: boolean;
    readonly dwellMs?: number;
  },
): { readonly tracker: PendingSeenTracker; readonly seen: ReadonlyArray<string> } {
  const dwell = look.dwellMs ?? PENDING_SEEN_DWELL_MS;
  if (!look.active) {
    const glimpsed = new Set([...tracker.glimpsed].filter((id) => look.waiting.includes(id)));
    return { tracker: { inSightSince: new Map(), glimpsed, atEndSince: null }, seen: [] };
  }
  const inSightSince = new Map<string, number>();
  const glimpsed = new Set<string>();
  const atEndSince = look.atEnd ? (tracker.atEndSince ?? look.now) : null;
  const atEndLongEnough = atEndSince !== null && look.now - atEndSince >= dwell;
  const seen: string[] = [];
  for (const id of look.waiting) {
    const inSight = look.inSight.has(id);
    const since = inSight ? (tracker.inSightSince.get(id) ?? look.now) : null;
    const wasGlimpsed = inSight || tracker.glimpsed.has(id);
    if (
      (since !== null && look.now - since >= dwell) ||
      (wasGlimpsed && !inSight && atEndLongEnough)
    ) {
      seen.push(id);
      continue;
    }
    if (since !== null) inSightSince.set(id, since);
    if (wasGlimpsed) glimpsed.add(id);
  }
  return { tracker: { inSightSince, glimpsed, atEndSince }, seen };
}

/** How much of `rect` shows inside `view`, vertically and horizontally (px). */
function overlap(rect: DOMRect, view: DOMRect): number {
  const height = Math.min(rect.bottom, view.bottom) - Math.max(rect.top, view.top);
  const width = Math.min(rect.right, view.right) - Math.max(rect.left, view.left);
  return height > 0 && width > 0 ? height : 0;
}

/**
 * The waiting links items whose links show in the scroller now. A row the
 * list hasn't drawn (far away, or folded in a turn) is not in sight.
 */
export function pendingLinksInSight(
  scroller: HTMLElement,
  items: ReadonlyArray<ThreadPendingItem>,
): Set<string> {
  const view = scroller.getBoundingClientRect();
  const inSight = new Set<string>();
  if (view.height <= 0) return inSight;
  for (const item of items) {
    if (item.kind !== "links" || item.messageId === null) continue;
    const row = scroller.querySelector(
      `[data-timeline-row-id="${CSS.escape(item.messageId)}"]`,
    ) as HTMLElement | null;
    if (!row) continue;
    const hrefs = new Set(item.links.map((link) => normalizePendingLink(link.href)));
    const anchors = [...row.querySelectorAll("a[href]")].filter((anchor) =>
      hrefs.has(normalizePendingLink(anchor.getAttribute("href") ?? "")),
    );
    const visible =
      anchors.length > 0
        ? anchors.some((anchor) => {
            const rect = anchor.getBoundingClientRect();
            return overlap(rect, view) >= Math.min(rect.height, 12) && rect.height > 0;
          })
        : (() => {
            const rect = row.getBoundingClientRect();
            return rect.height > 0 && overlap(rect, view) >= Math.min(rect.height / 2, 120);
          })();
    if (visible) inSight.add(item.id);
  }
  return inSight;
}

function windowActive(): boolean {
  return (
    typeof document !== "undefined" &&
    document.visibilityState === "visible" &&
    (typeof document.hasFocus !== "function" || document.hasFocus())
  );
}

/** Watches the open chat's feed and reports links items the person read. */
export function usePendingLinksSeen(input: {
  readonly enabled: boolean;
  readonly items: ReadonlyArray<ThreadPendingItem>;
  readonly readScroller: (() => HTMLElement | null) | undefined;
  readonly readIsAtEnd: (() => boolean) | undefined;
  readonly onSeen: (ids: string[]) => void;
}): void {
  const { enabled, readScroller, readIsAtEnd } = input;
  const links = input.items.filter((item) => item.kind === "links" && item.messageId !== null);
  const key = links.map((item) => item.id).join("\n");
  const latest = useRef({ links, onSeen: input.onSeen });
  latest.current = { links, onSeen: input.onSeen };

  useEffect(() => {
    if (!enabled || key === "" || !readScroller) return;
    let tracker = EMPTY_PENDING_SEEN_TRACKER;
    const reported = new Set<string>();
    const look = () => {
      const { links: waitingItems, onSeen } = latest.current;
      const waiting = waitingItems.map((item) => item.id).filter((id) => !reported.has(id));
      if (waiting.length === 0) return;
      const scroller = readScroller();
      const active = scroller !== null && windowActive();
      const step = stepPendingSeen(tracker, {
        now: performance.now(),
        active,
        waiting,
        inSight: active ? pendingLinksInSight(scroller, waitingItems) : new Set(),
        atEnd: active && (readIsAtEnd?.() ?? false),
      });
      tracker = step.tracker;
      if (step.seen.length === 0) return;
      for (const id of step.seen) reported.add(id);
      onSeen([...step.seen]);
    };
    const timer = window.setInterval(look, TICK_MS);
    return () => window.clearInterval(timer);
  }, [enabled, key, readScroller, readIsAtEnd]);
}
