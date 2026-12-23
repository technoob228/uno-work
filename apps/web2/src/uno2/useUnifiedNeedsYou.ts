/**
 * One "Needs you" count for Work 2.0 (WORK_V2_SIMPLIFICATION.md §1): the
 * sidebar's Home row and Home's Needs you section read the same numbers, so
 * they never disagree.
 *
 * Sources:
 * - bots — questions waiting in the bot service's inbox (`/v1/inbox`, `needs_input`);
 *   a bot service that is down counts as nothing waiting, never as an error;
 * - threads — coding threads waiting for an approval or an answer (the same
 *   rule as Home: questions skipped for now stay out, a space shows only its
 *   computer's threads);
 * - inbox — the Inbox's requests with no waiting chat of their own above
 *   (a computer over the plan's size, a call from an agent, a key it asked for);
 * - deploys — deploy-window requests and open windows;
 * - chatRequests — chats from the cloud waiting for Start / Decline;
 * - team — what colleagues sent (From your team);
 * - asks — what chats on computers this window isn't connected to wait for
 *   (the account's requests, personAsks/).
 *
 * @module uno2/useUnifiedNeedsYou
 */
import { useMemo } from "react";

import { useChatRequestsWaitingCount } from "../chatRequests/chatRequestsStore";
import {
  useHomeThreads,
  useSkippedQuestionThreads,
  useWaitingInboxItems,
} from "../components/computer/home/HomeThreads";
import { attentionThreads, type HomeThread } from "../components/computer/home/homeModel";
import { useDeployLiveCount } from "../deployApprovals/deployApprovalsStore";
import { itemsBesideThreads } from "../inbox/inboxNeedsYou.logic";
import type { InboxEntry } from "../inbox/inboxStore";
import type { PersonAsk } from "../personAsks/personAsks.logic";
import { useAsksFromElsewhere } from "../personAsks/personAsksStore";
import { useSpaceScope } from "../spaces";
import { useTeamInboxWaitingCount } from "../team/teamStore";
import { useBotNeedsYouItems } from "../components/uno2/HomeBotSections";
import type { BotInboxItem } from "./types";

export interface UnifiedNeedsYouSummary {
  readonly bots: number;
  readonly threads: number;
  readonly inbox: number;
  readonly deploys: number;
  readonly chatRequests: number;
  readonly team: number;
  readonly asks: number;
  readonly total: number;
}

export interface UnifiedNeedsYou {
  readonly summary: UnifiedNeedsYouSummary;
  readonly bots: ReadonlyArray<BotInboxItem>;
  readonly threads: ReadonlyArray<HomeThread>;
  /** Inbox requests besides those chats: together with `threads`, nothing twice. */
  readonly inbox: ReadonlyArray<InboxEntry>;
  /** Every Inbox request that waits, a waiting chat's too (the bell's own list). */
  readonly waitingItems: ReadonlyArray<InboxEntry>;
  /** Requests from the account's other computers, none of them listed above. */
  readonly asks: ReadonlyArray<PersonAsk>;
  readonly now: number;
}

/** `bots: false` — leave the bot service out (Home with Work 2.0 off). */
export function useUnifiedNeedsYou(options: { readonly bots?: boolean } = {}): UnifiedNeedsYou {
  // The very rows Home lists: waiting questions (`needs_input`), nothing else.
  const bots = useBotNeedsYouItems(options.bots ?? true);

  const { threads: allThreads, now } = useHomeThreads();
  const space = useSpaceScope();
  const skippedQuestions = useSkippedQuestionThreads(now);
  const threads = useMemo(() => {
    const scoped = space
      ? allThreads.filter((thread) => thread.environmentId === space)
      : allThreads;
    return attentionThreads(scoped, now, skippedQuestions);
  }, [allThreads, now, skippedQuestions, space]);
  const waitingItems = useWaitingInboxItems(allThreads, now);
  const inbox = useMemo(() => itemsBesideThreads(waitingItems, threads), [threads, waitingItems]);

  const asks = useAsksFromElsewhere({ waitingThreads: threads, waitingItems, now });

  const deploys = useDeployLiveCount();
  // The cloud's waiting count already includes the team inbox: split it out.
  const team = useTeamInboxWaitingCount();
  const chatRequests = Math.max(0, useChatRequestsWaitingCount() - team);

  return useMemo(
    () => ({
      summary: {
        bots: bots.length,
        threads: threads.length,
        inbox: inbox.length,
        deploys,
        chatRequests,
        team,
        asks: asks.length,
        total:
          bots.length +
          threads.length +
          inbox.length +
          deploys +
          chatRequests +
          team +
          asks.length,
      },
      bots,
      threads,
      inbox,
      waitingItems,
      asks,
      now,
    }),
    [bots, threads, inbox, waitingItems, asks, deploys, chatRequests, team, now],
  );
}

export function useUnifiedNeedsYouSummary(
  options: { readonly bots?: boolean } = {},
): UnifiedNeedsYouSummary {
  return useUnifiedNeedsYou(options).summary;
}

export function useUnifiedNeedsYouCount(): number {
  return useUnifiedNeedsYouSummary().total;
}
