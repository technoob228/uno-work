/**
 * Keeps the account's open requests fresh while the app is open, and tells
 * the person once about a new one from a computer this window isn't connected
 * to. Mounted once, next to the team Inbox listener. An account without the
 * feature (`person_asks` in `/auth/me`) is asked nothing more.
 */
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { AccountHttpError, accountRequest, accountTransport } from "../account/unoAccount";
import { useInboxBellStore } from "../inbox/inboxBellStore";
import { showSystemNotification } from "../inbox/systemNotifications";
import { useUnifiedNeedsYou } from "../uno2/useUnifiedNeedsYou";
import { askPlace, parsePersonAsks, type PersonAsk } from "./personAsks.logic";
import { setPersonAsks, usePersonAsksStore } from "./personAsksStore";

export const PERSON_ASKS_FEATURE = "person_asks";
/** Answered elsewhere: the row goes within this long. */
const POLL_VISIBLE_MS = 10_000;
const POLL_HIDDEN_MS = 60_000;
const FEATURE_RECHECK_MS = 10 * 60_000;

async function loadFeatureOn(): Promise<boolean> {
  const me = (await accountRequest("GET", "/auth/me")) as { features?: unknown } | null;
  return Array.isArray(me?.features) && me.features.includes(PERSON_ASKS_FEATURE);
}

/** 404: switched off since; an older console or app refuses the path. Nothing to show then. */
const isOff = (error: unknown): boolean =>
  error instanceof AccountHttpError && (error.status === 404 || error.status === 403);

async function loadPersonAsks() {
  try {
    return parsePersonAsks(await accountRequest("GET", "/api/v1/work/asks?status=pending"));
  } catch (error) {
    if (isOff(error)) return [];
    throw error;
  }
}

export function PersonAsksListener() {
  const reachable = accountTransport() !== "none";
  const featureOn =
    useQuery({
      queryKey: ["account", "person-asks", "feature"],
      queryFn: loadFeatureOn,
      enabled: reachable,
      staleTime: FEATURE_RECHECK_MS,
      refetchInterval: FEATURE_RECHECK_MS,
      retry: false,
    }).data === true;
  const asks = useQuery({
    queryKey: ["account", "person-asks", "pending"],
    queryFn: loadPersonAsks,
    enabled: reachable && featureOn,
    refetchInterval: () =>
      document.visibilityState === "hidden" ? POLL_HIDDEN_MS : POLL_VISIBLE_MS,
    refetchIntervalInBackground: true,
    // Back from the console, where they just answered.
    refetchOnWindowFocus: "always",
    retry: false,
  }).data;

  useEffect(() => {
    setPersonAsks(featureOn ? (asks ?? []) : []);
  }, [asks, featureOn]);
  useEffect(() => () => setPersonAsks([]), []);

  return featureOn && asks !== undefined ? <NewAskNotifier waitedAlready={asks} /> : null;
}

/** What already waits when the app opens isn't news: Needs you shows it. */
function NewAskNotifier({ waitedAlready }: { waitedAlready: ReadonlyArray<PersonAsk> }) {
  const { asks: elsewhere } = useUnifiedNeedsYou();
  const all = usePersonAsksStore((state) => state.asks);
  const [seen] = useState(() => new Set(waitedAlready.map((ask) => ask.id)));
  useEffect(() => {
    for (const ask of elsewhere) {
      if (seen.has(ask.id)) continue;
      showSystemNotification({
        tag: `person-ask:${ask.id}`,
        kind: ask.kind === "approval" ? "agent.approval" : "agent.input",
        title: askPlace(ask) || ask.title,
        body: ask.title,
        viewingItsChat: false,
        onClick: () => useInboxBellStore.getState().setOpen(true),
      });
    }
    // Also those listed here by their own chat: losing the connection is no news.
    for (const ask of all) seen.add(ask.id);
  }, [all, elsewhere, seen]);
  return null;
}
