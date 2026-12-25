/**
 * The data and the actions of the Tasks mini-app: every bot's tasks folded
 * into one line per wish, with the Later lists beside them. The header pill
 * and the panel read the same thing, so their numbers always agree. In a bot's
 * window both show that bot's tasks only (`tasksOfBot`); Home has all of them.
 *
 * @module components/uno2/useTaskApp
 */
import { replaceEqualDeep, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";

import type { AnswerSent } from "../../uno2/answerDraft";
import { botErrorText } from "../../uno2/botErrorText";
import { sortSchedulesForTasks } from "../../uno2/botSchedules.logic";
import { useHumanTaskActions } from "../../uno2/humanTasksApi";
import { useLater, useLaterActions } from "../../uno2/laterApi";
import { addLater, type LaterItem, laterMessage } from "../../uno2/laterList.logic";
import { questionOver } from "../../uno2/questionNumber";
import { useBurstActions } from "../../uno2/sharedBoardApi";
import {
  groupTasks,
  type TaskAppGroup,
  type TaskAppSections,
  taskSections,
} from "../../uno2/taskApp.logic";
import type { BotProfile, BotSchedule, BotTask } from "../../uno2/types";
import {
  uno2QueryKeys,
  useAllBotSchedules,
  useAllBotTasksMap,
  useBotMutations,
  useBotTasks,
  useFluidBots,
} from "../../uno2/useUno2Data";
import { toastManager } from "../ui/toast";

export interface LaterEntry {
  readonly bot: BotProfile;
  readonly item: LaterItem;
}

export interface ScheduleEntry {
  readonly bot: Pick<BotProfile, "id" | "name" | "emoji">;
  readonly schedule: BotSchedule;
}

export interface TaskAppData {
  readonly bots: readonly BotProfile[];
  readonly groups: readonly TaskAppGroup[];
  /** Every task as it came, the ones the list leaves out too. */
  readonly tasksByBot: Readonly<Record<string, readonly BotTask[]>> | undefined;
  readonly sections: TaskAppSections;
  /** Tasks the person put aside; others are in Later only because they got old. */
  readonly parked: ReadonlySet<string>;
  /** Words waiting in Later (tasks put aside are in `sections.later`). */
  readonly later: readonly LaterEntry[];
  /** Upcoming reminders and recurring bot schedules. */
  readonly schedules?: readonly ScheduleEntry[] | undefined;
  readonly loading: boolean;
  readonly failed: boolean;
  /** Nobody is signed in to Uno here, so there is nobody's tasks to show. */
  readonly signInNeeded: boolean;
  readonly laterFailed: boolean;
}

const NO_BOTS: readonly BotProfile[] = [];

type TasksByBot = Readonly<Record<string, readonly BotTask[]>>;

/**
 * A bot's own list is asked for more often than the one of all bots, and an answer to it comes
 * back there first. The header, the line under the chat and the panel all read the one of all
 * bots: it follows, so none of them says something else.
 */
export function useTasksInStep(botId: string | null): void {
  const cache = useQueryClient();
  const own = useBotTasks(botId).data;
  useEffect(() => {
    if (!botId || !own) return;
    const follow = () => {
      const all = cache.getQueriesData<TasksByBot>({ queryKey: uno2QueryKeys.allBotTasks });
      const ownKey = uno2QueryKeys.botTasks(botId);
      const ownAt = cache.getQueryState(ownKey)?.dataUpdatedAt ?? 0;
      for (const [key, map] of all) {
        const there = map?.[botId];
        if (!map || !there || replaceEqualDeep(there, own) === there) continue;
        const updatedAt = cache.getQueryState(key)?.dataUpdatedAt ?? 0;
        // Newer than the bot's own: that one is asked again. Nothing at all is what a bot that
        // didn't answer looks like there: no news.
        if (updatedAt > ownAt && there.length > 0) {
          void cache.invalidateQueries({ queryKey: ownKey }, { cancelRefetch: false });
          continue;
        }
        cache.setQueryData<TasksByBot>(key, { ...map, [botId]: own }, { updatedAt });
      }
    };
    follow();
    return cache.getQueryCache().subscribe(({ type, query }) => {
      if (type === "updated" && query.queryKey[2] === uno2QueryKeys.allBotTasks[2]) follow();
    });
  }, [botId, cache, own]);
}

/** `botId`: the bot whose own list is on screen. It says when it didn't load. */
export function useTaskApp(enabled = true, botId: string | null = null): TaskAppData {
  const botsQuery = useFluidBots({ enabled });
  const bots = enabled ? (botsQuery.data ?? NO_BOTS) : NO_BOTS;
  const tasks = useAllBotTasksMap(bots);
  const ownQuery = useBotTasks(enabled ? botId : null);
  const own = ownQuery.data;
  const tasksByBot = useMemo(
    () => (botId && own ? { ...tasks.data, [botId]: own } : tasks.data),
    [botId, own, tasks.data],
  );
  const laterQuery = useLater(bots);
  const schedulesQuery = useAllBotSchedules(bots);
  const groups = useMemo(() => groupTasks(bots, tasksByBot), [bots, tasksByBot]);
  const byBot = laterQuery.data?.byBot;
  const scheduleGroups = schedulesQuery.data;
  return useMemo(() => {
    const now = Date.now();
    const open = bots.flatMap((bot) =>
      (byBot?.[bot.id] ?? []).filter((item) => !item.done).map((item) => ({ bot, item })),
    );
    const parked = new Set(open.flatMap(({ item }) => item.taskId ?? []));
    const schedules = sortSchedulesForTasks(
      (scheduleGroups ?? []).flatMap((group) =>
        group.schedules.map((schedule) => ({ bot: group.bot, schedule })),
      ),
      now,
    );
    return {
      bots,
      groups,
      tasksByBot,
      sections: taskSections(groups, { now, parked }),
      parked,
      later: open
        .filter(({ item }) => !item.taskId)
        .toSorted((a, b) => b.item.at.localeCompare(a.item.at)),
      schedules,
      loading: (botId ? ownQuery.isLoading : tasks.isLoading) || botsQuery.isLoading,
      failed: (botId ? ownQuery.isError : tasks.isError) || botsQuery.isError,
      signInNeeded: botsQuery.signInNeeded && bots.length === 0,
      laterFailed: laterQuery.isError || laterQuery.data?.failed === true,
    };
  }, [
    bots,
    botsQuery.isError,
    botsQuery.isLoading,
    botsQuery.signInNeeded,
    botId,
    byBot,
    groups,
    laterQuery.data?.failed,
    laterQuery.isError,
    ownQuery.isError,
    ownQuery.isLoading,
    scheduleGroups,
    tasks.isError,
    tasks.isLoading,
    tasksByBot,
  ]);
}

/** The same data with one bot's tasks and words only; null leaves every bot in. */
export function tasksOfBot(data: TaskAppData, botId: string | null): TaskAppData {
  if (botId === null) return data;
  const own = (groups: readonly TaskAppGroup[]) => groups.filter(({ bot }) => bot.id === botId);
  return {
    ...data,
    groups: own(data.groups),
    sections: {
      now: own(data.sections.now),
      later: own(data.sections.later),
      done: own(data.sections.done),
    },
    later: data.later.filter(({ bot }) => bot.id === botId),
    ...(data.schedules !== undefined
      ? { schedules: data.schedules.filter(({ bot }) => bot.id === botId) }
      : {}),
  };
}

/** Runs an action and says so when it didn't work; true when it did. */
export async function attempt(title: string, action: () => Promise<unknown>): Promise<boolean> {
  try {
    await action();
    return true;
  } catch (error) {
    toastManager.add({
      type: "error",
      title,
      description: botErrorText(error),
    });
    return false;
  }
}

export function useTaskPageActions(group: TaskAppGroup) {
  const human = useHumanTaskActions();
  const { steerTask } = useBotMutations();
  const { closeOrCancelBurst } = useBurstActions();
  const { bot, task, parts, title, outcome } = group;
  const target = { botId: bot.id, taskId: task.id };
  const burst = (mode: "close" | "cancel") =>
    closeOrCancelBurst.mutateAsync({
      botId: bot.id,
      burstId: task.burst_id ?? "",
      mode,
      fallbackTaskIds: parts.map((part) => part.id),
    });
  return {
    busy:
      human.closeTask.isPending ||
      human.retryTask.isPending ||
      human.rejectTask.isPending ||
      steerTask.isPending ||
      closeOrCancelBurst.isPending,
    /** Put it with the finished ones: the result is fine, or it isn't needed. */
    close: () =>
      attempt("Couldn't close the task", () =>
        parts.length > 0 ? burst("close") : human.closeTask.mutateAsync(target),
      ),
    stop: () =>
      attempt("Couldn't stop the task", () =>
        parts.length > 0 ? burst("cancel") : human.closeTask.mutateAsync(target),
      ),
    retry: () =>
      attempt("Couldn't start it again", () =>
        human.retryTask.mutateAsync({ ...target, wish: title }),
      ),
    /**
     * Words for the task: an answer, a correction on the way, or another round.
     * `question`: the one they answer, NO_QUESTION when none was on screen. Words to a question
     * never start a round, even if the task is over by now.
     */
    tell: async (text: string, question?: string): Promise<AnswerSent> => {
      let refused = false;
      const sent = await attempt("Couldn't send", async () => {
        if (!question && outcome.state !== "waiting" && outcome.state !== "working") {
          return human.rejectTask.mutateAsync({
            ...target,
            comment: text,
            wish: title,
            active: false,
          });
        }
        const input = { text, ...(question === undefined ? {} : { question_id: question }) };
        return steerTask.mutateAsync({ ...target, input }).catch((error: unknown) => {
          refused = questionOver(error) !== null;
          throw error;
        });
      });
      return sent ? "sent" : refused ? "refused" : "failed";
    },
  };
}

/** Puts a task aside or takes it back; the mark lives in the bot's Later list. */
export function useParkTask() {
  const later = useLaterActions();
  return (group: TaskAppGroup, parked: boolean): Promise<boolean> => {
    const { task, bot, title } = group;
    return attempt("Couldn't move the task", () =>
      later.mutateAsync({
        botId: bot.id,
        change: (items) => {
          const others = items.filter((item) => item.taskId !== task.id);
          if (!parked) return others;
          return addLater(others, [
            {
              id: `t-${task.id}`,
              text: title,
              done: false,
              at: new Date().toISOString(),
              notes: [],
              taskId: task.id,
            },
          ]);
        },
      }),
    );
  };
}

/** What can be done with words waiting in Later. */
export function useLaterEntryActions({ bot, item }: LaterEntry) {
  const later = useLaterActions();
  const { sendMessage } = useBotMutations();
  const crossOut = () =>
    later.mutateAsync({
      botId: bot.id,
      change: (items) =>
        items.map((entry) => (entry.id === item.id ? { ...entry, done: true } : entry)),
    });
  return {
    busy: later.isPending || sendMessage.isPending,
    drop: () => attempt("Couldn't remove it", crossOut),
    /** Sends it to the bot (with the person's words, if any); crossed out only once it went. */
    start: (words?: string) =>
      attempt("Couldn't send", async () => {
        const text = [laterMessage(item), words?.trim()].filter(Boolean).join("\n\n");
        await sendMessage.mutateAsync({ botId: bot.id, input: { text } });
        await crossOut();
      }),
  };
}
