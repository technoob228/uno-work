/**
 * The bot's talks with others. A bot service that doesn't know them answers 404: then there is no tab.
 *
 * @module components/uno2/talks/useBotTalks
 */
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";

import { getSharedFluidBotsClient } from "../../../uno2/fluidBotsClient";
import { uno2QueryKeys } from "../../../uno2/useUno2Data";

const unknown = (error: unknown) => error instanceof Error && /^HTTP 404\b/.test(error.message);
const retry = (count: number, error: unknown) => !unknown(error) && count < 2;

export function useBotTalks(botId: string, open: boolean) {
  return useQuery({
    queryKey: uno2QueryKeys.botTalks(botId),
    queryFn: () => getSharedFluidBotsClient().listTalks(botId),
    staleTime: 3_000,
    retry,
    refetchInterval: (query) => (query.state.data ? (open ? 5_000 : 30_000) : false),
  });
}

const PAGE = 50;
/** So many lines after the one the person came for. */
const AFTER = 20;

/** One talk, from its end or around the message `seq`; older lines page by page. */
export function useTalkPages(botId: string, talkId: string, seq: number | null) {
  return useInfiniteQuery({
    queryKey: [...uno2QueryKeys.botTalks(botId), talkId, seq] as const,
    queryFn: ({ pageParam }) =>
      getSharedFluidBotsClient().getTalk(botId, talkId, {
        limit: PAGE,
        ...(pageParam === null ? {} : { before: pageParam }),
      }),
    initialPageParam: seq === null ? null : seq + AFTER + 1,
    getNextPageParam: (last): number | null => (last.more ? (last.lines[0]?.seq ?? null) : null),
    retry,
    refetchInterval: (query) =>
      query.state.data && query.state.data.pages.length === 1 && seq === null ? 5_000 : false,
  });
}
