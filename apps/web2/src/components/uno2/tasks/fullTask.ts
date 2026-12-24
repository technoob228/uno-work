/**
 * One task whole: every go at it and the words of its report. The list has only
 * the last go and no report text.
 *
 * @module components/uno2/tasks/fullTask
 */
import { queryOptions, useQuery } from "@tanstack/react-query";

import { getSharedFluidBotsClient } from "../../../uno2/fluidBotsClient";
import { isOpenTask } from "../../../uno2/taskWork.logic";
import type { BotTask } from "../../../uno2/types";
import { uno2QueryKeys } from "../../../uno2/useUno2Data";

export function fullTaskQuery(botId: string, taskId: string) {
  return queryOptions({
    queryKey: [...uno2QueryKeys.botTasks(botId), taskId, "whole"] as const,
    queryFn: async (): Promise<BotTask> =>
      (await getSharedFluidBotsClient().getTask(botId, taskId)).task,
    staleTime: 5_000,
    retry: 1,
  });
}

/**
 * `listed`: the task as the list has it, shown until the whole one is there and
 * instead of it when it doesn't come. `shown`: it is on the screen.
 */
export function useFullTask(
  place: { readonly botId: string; readonly taskId: string },
  listed: BotTask | undefined,
  shown: boolean,
) {
  const query = useQuery({
    ...fullTaskQuery(place.botId, place.taskId),
    enabled: shown,
    refetchInterval: (state) => {
      const task = listed ?? state.state.data;
      return shown && task && isOpenTask(task) ? 10_000 : false;
    },
  });
  // The list moves on faster: what it says of the state holds, the whole one adds the rest.
  const task =
    query.data && listed
      ? { ...query.data, ...listed, ...rest(query.data, listed) }
      : (query.data ?? listed);
  return {
    task,
    loading: query.isLoading,
    failed: query.isError,
    again: () => void query.refetch(),
  };
}

/** What only the whole one has: more goes, and the words of the report. */
function rest(whole: BotTask, listed: BotTask): Partial<BotTask> {
  const runs = whole.runs ?? [];
  const last = listed.runs?.at(-1);
  const known = last && runs.some(({ id }) => id === last.id);
  return {
    ...(runs.length > 0
      ? {
          runs: known
            ? runs.map((run) => (run.id === last.id ? last : run))
            : last
              ? [...runs, last]
              : runs,
        }
      : {}),
    ...(whole.report ? { report: { ...whole.report, ...listed.report } } : {}),
  };
}
