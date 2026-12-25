/**
 * One task whole: every go at it and the words of its report. The list has only
 * the last go and no report text.
 *
 * @module components/uno2/tasks/fullTask
 */
import { queryOptions, useQuery } from "@tanstack/react-query";

import { getSharedFluidBotsClient } from "../../../uno2/fluidBotsClient";
import { isOpenTask, withWhole } from "../../../uno2/taskWork.logic";
import type { BotTask } from "../../../uno2/types";
import { uno2QueryKeys } from "../../../uno2/useUno2Data";

/**
 * What only the whole one has comes with the end of the task and with its report: once the list
 * says so, the one loaded before is not it any more.
 */
const versionOf = (listed: BotTask | undefined): string =>
  listed ? `${isOpenTask(listed) ? "" : listed.updated_at} ${listed.report?.updated_at ?? ""}` : "";

/** `listed`: the task as the list has it. */
export function fullTaskQuery(botId: string, taskId: string, listed: BotTask | undefined) {
  return queryOptions({
    queryKey: [...uno2QueryKeys.botTasks(botId), taskId, "whole", versionOf(listed)] as const,
    queryFn: async (): Promise<BotTask> =>
      (await getSharedFluidBotsClient().getTask(botId, taskId)).task,
    staleTime: 5_000,
    retry: 1,
  });
}

/**
 * `listed`: shown until the whole one is there and instead of it when it doesn't
 * come. `shown`: it is on the screen.
 */
export function useFullTask(
  place: { readonly botId: string; readonly taskId: string },
  listed: BotTask | undefined,
  shown: boolean,
) {
  const query = useQuery({
    ...fullTaskQuery(place.botId, place.taskId, listed),
    enabled: shown,
    // The one from before stays in sight while the newer one is on its way.
    placeholderData: (before: BotTask | undefined) =>
      before?.id === place.taskId ? before : undefined,
    refetchInterval: (state) => {
      const task = listed ?? state.state.data;
      return shown && task && isOpenTask(task) ? 10_000 : false;
    },
  });
  const task = query.data && listed ? withWhole(listed, query.data) : (query.data ?? listed);
  return {
    task,
    loading: query.isLoading || query.isPlaceholderData,
    failed: query.isError,
    again: () => void query.refetch(),
  };
}
