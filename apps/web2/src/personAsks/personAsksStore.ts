/**
 * The account's open requests as this window holds them; filled by
 * `PersonAsksListener`. Empty while the account doesn't have the feature.
 */
import { useMemo } from "react";
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";

import { usePrimaryEnvironmentDescriptor } from "../environments/primary";
import { useSavedEnvironmentRuntimeStore } from "../environments/runtime";
import type { InboxEntry } from "../inbox/inboxStore";
import { selectSidebarThreadsAcrossEnvironments, useStore } from "../store";
import { asksFromElsewhere, type PersonAsk } from "./personAsks.logic";

interface PersonAsksState {
  readonly asks: ReadonlyArray<PersonAsk>;
}

const NO_ASKS: ReadonlyArray<PersonAsk> = [];

export const usePersonAsksStore = create<PersonAsksState>(() => ({ asks: NO_ASKS }));

export function setPersonAsks(asks: ReadonlyArray<PersonAsk>): void {
  const current = usePersonAsksStore.getState().asks;
  if (asks.length === 0 && current.length === 0) return;
  usePersonAsksStore.setState({ asks: asks.length === 0 ? NO_ASKS : asks });
}

interface ListedThread {
  readonly environmentId: string;
  readonly id: string;
}

/** Computers this window talks to right now (their own lists are the truth). */
export function useConnectedEnvironmentIds(): ReadonlySet<string> {
  const primary = usePrimaryEnvironmentDescriptor()?.environmentId ?? null;
  const connected = useSavedEnvironmentRuntimeStore(
    useShallow((state) =>
      Object.entries(state.byId)
        .filter(([, runtime]) => runtime.connectionState === "connected")
        .map(([environmentId]) => environmentId),
    ),
  );
  return useMemo(
    () => new Set<string>(primary === null ? connected : [primary, ...connected]),
    [connected, primary],
  );
}

/** The account's requests this window doesn't list by itself, given what it lists. */
export function useAsksFromElsewhere(input: {
  readonly waitingThreads: ReadonlyArray<ListedThread>;
  readonly waitingItems: ReadonlyArray<InboxEntry>;
  readonly now: number;
}): ReadonlyArray<PersonAsk> {
  const asks = usePersonAsksStore((state) => state.asks);
  const connected = useConnectedEnvironmentIds();
  // Every chat it knows, whatever the space on the screen.
  const threads = useStore(useShallow(selectSidebarThreadsAcrossEnvironments));
  const { waitingThreads, waitingItems, now } = input;
  return useMemo(() => {
    if (asks.length === 0) return NO_ASKS;
    const waitingThreadIds = new Set(waitingThreads.map((thread) => thread.id));
    for (const item of waitingItems) {
      if (item.open?.kind === "thread") waitingThreadIds.add(item.open.threadId);
    }
    return asksFromElsewhere(
      asks,
      {
        connectedThreadIds: new Set(
          threads
            .filter((thread) => connected.has(thread.environmentId))
            .map((thread) => thread.id),
        ),
        waitingThreadIds,
      },
      now,
    );
  }, [asks, connected, now, threads, waitingItems, waitingThreads]);
}
