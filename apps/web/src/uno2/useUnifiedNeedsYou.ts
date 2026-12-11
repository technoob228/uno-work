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
 * - deploys — deploy-window requests and open windows;
 * - chatRequests — chats from the cloud waiting for Start / Decline;
 * - team — what colleagues sent (From your team).
 *
 * @module uno2/useUnifiedNeedsYou
 */
import { useMemo } from "react";

import { useChatRequestsWaitingCount } from "../chatRequests/chatRequestsStore";
import { useHomeThreads, useSkippedQuestionThreads } from "../components/computer/home/HomeThreads";
import { attentionThreads } from "../components/computer/home/homeModel";
import { useDeployLiveCount } from "../deployApprovals/deployApprovalsStore";
import { useSpaceScope } from "../spaces";
import { useTeamInboxWaitingCount } from "../team/teamStore";
import { useBotNeedsYouItems } from "../components/uno2/HomeBotSections";

export interface UnifiedNeedsYouSummary {
  readonly bots: number;
  readonly threads: number;
  readonly deploys: number;
  readonly chatRequests: number;
  readonly team: number;
  readonly total: number;
}

/** `bots: false` — leave the bot service out (Home with Work 2.0 off). */
export function useUnifiedNeedsYouSummary(
  options: { readonly bots?: boolean } = {},
): UnifiedNeedsYouSummary {
  // The very rows Home lists: waiting questions (`needs_input`), nothing else.
  const bots = useBotNeedsYouItems(options.bots ?? true).length;

  const { threads: allThreads, now } = useHomeThreads();
  const space = useSpaceScope();
  const skippedQuestions = useSkippedQuestionThreads(now);
  const threads = useMemo(() => {
    const scoped = space
      ? allThreads.filter((thread) => thread.environmentId === space)
      : allThreads;
    return attentionThreads(scoped, now, skippedQuestions).length;
  }, [allThreads, now, skippedQuestions, space]);

  const deploys = useDeployLiveCount();
  // The cloud's waiting count already includes the team inbox: split it out.
  const team = useTeamInboxWaitingCount();
  const chatRequests = Math.max(0, useChatRequestsWaitingCount() - team);

  return useMemo(
    () => ({
      bots,
      threads,
      deploys,
      chatRequests,
      team,
      total: bots + threads + deploys + chatRequests + team,
    }),
    [bots, threads, deploys, chatRequests, team],
  );
}

export function useUnifiedNeedsYouCount(): number {
  return useUnifiedNeedsYouSummary().total;
}
