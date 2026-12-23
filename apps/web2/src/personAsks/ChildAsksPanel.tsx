/**
 * Over the composer of the chat that handed work out: what the chats it
 * started wait for. The person talks here, so this is where they look — the
 * child may run on a cloud computer they never opened.
 *
 * A child on a computer this window is connected to is answered right here
 * (its Inbox item's Allow / Decline); another one by its page or its chat.
 */
import { memo, useMemo } from "react";

import { InboxItemRow } from "../components/inbox/InboxItemRow";
import { useHomeThreads, useWaitingInboxItems } from "../components/computer/home/HomeThreads";
import type { InboxEntry } from "../inbox/inboxStore";
import { AskRow } from "./AskRows";
import { asksOfChildren, type PersonAsk } from "./personAsks.logic";
import { useConnectedEnvironmentIds, usePersonAsksStore } from "./personAsksStore";

const NONE: ReadonlyArray<PersonAsk> = [];

export const ChildAsksPanel = memo(function ChildAsksPanel(props: {
  readonly threadId: string | undefined;
}) {
  const { threadId } = props;
  const all = usePersonAsksStore((state) => state.asks);
  const asks = useMemo(
    () => (threadId === undefined ? NONE : asksOfChildren(all, threadId, Date.now())),
    [all, threadId],
  );
  return asks.length === 0 ? null : <ChildAsks asks={asks} />;
});

/**
 * The Inbox item of each request, one for one: the same words first, then any
 * other of that chat (a harness' request is named after the chat there).
 */
export function inboxItemsOfAsks(
  asks: ReadonlyArray<PersonAsk>,
  items: ReadonlyArray<InboxEntry>,
): ReadonlyMap<string, InboxEntry> {
  const free = new Set(items);
  const found = new Map<string, InboxEntry>();
  const take = (ask: PersonAsk, sameWords: boolean) => {
    for (const item of free) {
      if (item.open?.kind !== "thread" || item.open.threadId !== ask.threadId) continue;
      if (sameWords && item.title !== ask.title) continue;
      free.delete(item);
      found.set(ask.id, item);
      return;
    }
  };
  for (const ask of asks) take(ask, true);
  for (const ask of asks) if (!found.has(ask.id)) take(ask, false);
  return found;
}

function ChildAsks({ asks }: { asks: ReadonlyArray<PersonAsk> }) {
  const { threads, now } = useHomeThreads();
  const items = useWaitingInboxItems(threads, now);
  const connected = useConnectedEnvironmentIds();
  const itemOf = inboxItemsOfAsks(asks, items);
  const rows = asks.flatMap((ask) => {
    const item = itemOf.get(ask.id);
    if (item !== undefined) {
      return [<InboxItemRow key={ask.id} item={item} title={ask.title} />];
    }
    // Its computer is right here and has nothing waiting: just answered.
    const here = threads.some(
      (thread) => thread.id === ask.threadId && connected.has(thread.environmentId),
    );
    return here ? [] : [<AskRow key={ask.id} ask={ask} />];
  });
  if (rows.length === 0) return null;
  return (
    <section
      aria-label="Waits for you in another chat"
      data-testid="child-asks"
      className="rounded-t-[19px] border-b border-border/65 bg-muted/20 px-2 py-2 sm:px-3"
    >
      <p className="px-3 text-xs font-medium text-muted-foreground">
        {rows.length === 1
          ? "A chat started from here waits for you"
          : `${rows.length} requests from chats started here wait for you`}
      </p>
      <ul className="flex max-h-56 flex-col gap-px overflow-y-auto">{rows}</ul>
    </section>
  );
}
