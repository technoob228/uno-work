/**
 * React Query data layer for Wave 1 Cross-Bot Shared Board (`GET /v1/board`)
 * and Parallel Bursts (`GET /v1/bots/{id}/bursts`, `/bursts/{burstId}`).
 *
 * Gracefully falls back to existing per-bot endpoints when talking to an older
 * bot server that returns 404 on `/v1/board` or `/bursts`.
 *
 * @module uno2/sharedBoardApi
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";

import { computeBurstSummary } from "./botBursts.logic";
import { getSharedFluidBotsClient, isFluidBotsAuthRequiredError } from "./fluidBotsClient";
import { synthesizeAccountSharedBoard } from "./sharedBoard.logic";
import type { AccountSharedBoard, BotBurst, BotBurstDetailResponse, BotProfile } from "./types";
import { uno2QueryKeys, useAllBotTasksMap, useFluidBots } from "./useUno2Data";

export {
  formatReviewStripLabel,
  partitionSharedBoard,
  synthesizeAccountSharedBoard,
} from "./sharedBoard.logic";

const EMPTY_BOTS: readonly BotProfile[] = [];

const EMPTY_BOARD: AccountSharedBoard = {
  updated_at: "",
  bots_count: 0,
  active_count: 0,
  waiting_review_count: 0,
  tasks: [],
  bursts: [],
};

function isValidSharedBoard(value: unknown): value is AccountSharedBoard {
  if (!value || typeof value !== "object") return false;
  const raw = value as Record<string, unknown>;
  return (
    typeof raw.active_count === "number" &&
    typeof raw.waiting_review_count === "number" &&
    Array.isArray(raw.tasks) &&
    Array.isArray(raw.bursts)
  );
}

/**
 * Fetches `GET /v1/board` across all bots of the account.
 * Returns `null` from the server query if the endpoint isn't live yet (404 / older
 * server) and transparently synthesizes the exact same `AccountSharedBoard` shape
 * from `useAllBotTasksMap`.
 */
export function useAccountSharedBoard(options: { readonly enabled?: boolean } = {}) {
  const enabled = options.enabled ?? true;
  const { data: botsData, isError: botsError } = useFluidBots({ enabled });
  const bots = !botsError && botsData ? botsData : EMPTY_BOTS;

  const serverQuery = useQuery({
    queryKey: uno2QueryKeys.sharedBoard,
    queryFn: async (): Promise<AccountSharedBoard | null> => {
      const client = getSharedFluidBotsClient();
      if (typeof client.getSharedBoard !== "function") return null;
      try {
        const res = await client.getSharedBoard({ include_project_chats: true });
        return isValidSharedBoard(res) ? res : null;
      } catch (error) {
        if (isFluidBotsAuthRequiredError(error)) throw error;
        return null;
      }
    },
    enabled: enabled && bots.length > 0,
    staleTime: 5_000,
    retry: false,
    refetchInterval: (query) => {
      const data = query.state.data;
      if (data === null) return 30_000;
      if (data && (data.active_count > 0 || data.waiting_review_count > 0)) return 10_000;
      return 30_000;
    },
  });

  // Only fan out per-bot `/tasks` when `/v1/board` isn't live on the server.
  const needsFallback = enabled && serverQuery.data === null;
  const fallbackTasks = useAllBotTasksMap(needsFallback ? bots : EMPTY_BOTS);

  const synthesized = useMemo(
    () =>
      needsFallback
        ? synthesizeAccountSharedBoard({
            bots,
            tasksByBot: fallbackTasks.data,
          })
        : EMPTY_BOARD,
    [bots, fallbackTasks.data, needsFallback],
  );

  const board = serverQuery.data ?? synthesized;
  return {
    board,
    bots,
    source: serverQuery.data ? ("server" as const) : ("fallback" as const),
    isLoading: serverQuery.isLoading || (needsFallback && fallbackTasks.isLoading),
    refetch: serverQuery.refetch,
  };
}

/** Lists parallel bursts for one bot (`GET /v1/bots/{id}/bursts`) with graceful 404 fallback. */
export function useBotBursts(botId: string | null, options: { readonly enabled?: boolean } = {}) {
  const enabled = (options.enabled ?? true) && Boolean(botId);
  return useQuery({
    queryKey: uno2QueryKeys.botBursts(botId ?? ""),
    queryFn: async (): Promise<readonly BotBurst[]> => {
      const client = getSharedFluidBotsClient();
      if (!botId || typeof client.listBursts !== "function") return [];
      try {
        return await client.listBursts(botId);
      } catch (error) {
        if (isFluidBotsAuthRequiredError(error)) throw error;
        return [];
      }
    },
    enabled,
    staleTime: 5_000,
    retry: false,
    refetchInterval: (query) =>
      (query.state.data ?? []).some((burst) => burst.status === "running") ? 5_000 : 30_000,
  });
}

/** Loads one burst + its child slices (`GET /v1/bots/{id}/bursts/{burstId}`) on demand when expanded. */
export function useBotBurstDetail(
  botId: string | null,
  burstId: string | null,
  enabled: boolean,
  options?: { readonly active?: boolean },
) {
  const active = options?.active === true;
  return useQuery({
    queryKey: uno2QueryKeys.botBurst(botId ?? "", burstId ?? ""),
    queryFn: async (): Promise<BotBurstDetailResponse | null> => {
      if (!botId || !burstId) return null;
      const client = getSharedFluidBotsClient();
      if (typeof client.getBurst === "function") {
        try {
          return await client.getBurst(botId, burstId);
        } catch (error) {
          if (isFluidBotsAuthRequiredError(error)) throw error;
          // Fall back to filtering `/tasks` by `burst_id` for older servers.
        }
      }
      const allTasks = await client.listTasks(botId).catch(() => []);
      const slices = allTasks
        .filter((task) => task.burst_id === burstId)
        .toSorted(
          (a, b) =>
            (a.burst_index ?? Number.MAX_SAFE_INTEGER) - (b.burst_index ?? Number.MAX_SAFE_INTEGER),
        );
      if (slices.length === 0) return null;
      const summary = computeBurstSummary(burstId, slices);
      return {
        burst: {
          id: summary.id,
          bot_id: botId,
          title: summary.title,
          task_ids: slices.map((task) => task.id),
          total: summary.total,
          done: summary.done,
          failed: summary.failed,
          cancelled: summary.cancelled,
          status: summary.status,
          created_at: slices[0]?.created_at ?? "",
          updated_at: slices[0]?.updated_at ?? "",
        },
        tasks: slices,
      };
    },
    enabled: enabled && Boolean(botId) && Boolean(burstId),
    staleTime: active ? 2_500 : 10_000,
    retry: false,
    refetchInterval: active ? 4_000 : false,
  });
}

/** Close or cancel every slice in a parallel burst cleanly (works with both new and legacy servers). */
export function useBurstActions() {
  const queryClient = useQueryClient();

  const invalidate = async (botId: string, burstId: string) => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: uno2QueryKeys.sharedBoard }),
      queryClient.invalidateQueries({ queryKey: ["uno2", "human-tasks"] }),
      queryClient.invalidateQueries({ queryKey: uno2QueryKeys.botTasks(botId) }),
      queryClient.invalidateQueries({ queryKey: uno2QueryKeys.botBursts(botId) }),
      queryClient.invalidateQueries({ queryKey: uno2QueryKeys.botBurst(botId, burstId) }),
      queryClient.invalidateQueries({ queryKey: uno2QueryKeys.botStream(botId) }),
      queryClient.invalidateQueries({ queryKey: uno2QueryKeys.allBotTasks }),
      queryClient.invalidateQueries({ queryKey: uno2QueryKeys.inbox }),
    ]);
  };

  const closeOrCancelBurst = useMutation({
    mutationFn: async (vars: {
      readonly botId: string;
      readonly burstId: string;
      readonly mode: "close" | "cancel";
      readonly fallbackTaskIds?: readonly string[] | undefined;
    }) => {
      const client = getSharedFluidBotsClient();
      let taskIds: string[] = [];
      if (typeof client.getBurst === "function") {
        try {
          const detail = await client.getBurst(vars.botId, vars.burstId);
          taskIds = detail.tasks.map((task) => task.id);
          if (taskIds.length === 0) taskIds = [...detail.burst.task_ids];
        } catch {
          // fall back below
        }
      }
      if (taskIds.length === 0 && vars.fallbackTaskIds?.length) {
        taskIds = [...vars.fallbackTaskIds];
      }
      const encBot = encodeURIComponent(vars.botId);
      await Promise.allSettled(
        taskIds.map(async (taskId) => {
          if (vars.mode === "close" && typeof client.requestEndpoint === "function") {
            try {
              await client.requestEndpoint(
                `/v1/bots/${encBot}/tasks/${encodeURIComponent(taskId)}/close`,
                { method: "POST", body: "{}" },
              );
              return;
            } catch {
              // Fall back to steer cancel if server doesn't have /close
            }
          }
          await client.steerTask(vars.botId, taskId, {
            text: vars.mode === "cancel" ? "Stopped by you" : "Closed by you",
            cancel: true,
          });
        }),
      );
      return { ok: true, count: taskIds.length };
    },
    onSuccess: (_res, vars) => invalidate(vars.botId, vars.burstId),
  });

  return { closeOrCancelBurst };
}
