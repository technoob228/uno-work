/**
 * Home's "Tasks" widget (Misha 15.12 & TASKS_AUTOMATIONS_SECRETS.md step 1):
 * all bots in one calm list grouped into four human-language sections:
 *   1. Needs you — waiting questions (answer in place when options exist)
 *   2. In progress — running and queued work
 *   3. Scheduled — recurring bot schedules (cadence + last run)
 *   4. Done this week — finished / failed within the last 7 days (collapsed by default)
 *
 * Never uses the word "thread"; every item offers a quiet "How it was done"
 * link that opens the underlying bot conversation.
 *
 * @module components/uno2/HomeBotTasksWidget
 */
import { useNavigate } from "@tanstack/react-router";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { useMemo, useState } from "react";

import { cn } from "../../lib/utils";
import { describeCron, formatRelativeTime } from "../../uno2/botSchedules.logic";
import type { BotProfile, BotSchedule, BotTask } from "../../uno2/types";
import {
  type BotSchedulesGroup,
  useAllBotSchedules,
  useAllBotTasksMap,
  useBotInboxMutations,
  useFluidBots,
} from "../../uno2/useUno2Data";
import { toastManager } from "../ui/toast";
import { ChoiceOptions, choiceAnswer } from "./BotCards";
import { BotMonogram, TextAction } from "./uno2Layout";

export interface HomeTaskRow {
  readonly bot: BotProfile;
  readonly task: BotTask;
}

export interface HomeScheduleRow {
  readonly bot: BotProfile;
  readonly schedule: BotSchedule;
}

export interface GroupedHomeTasks {
  readonly needsYou: readonly HomeTaskRow[];
  readonly inProgress: readonly HomeTaskRow[];
  readonly scheduled: readonly HomeScheduleRow[];
  readonly doneThisWeek: readonly HomeTaskRow[];
}

const WEEK_MS = 7 * 86_400_000;

const STATE_ORDER: Readonly<Partial<Record<BotTask["status"], number>>> = {
  waiting_user: 0,
  running: 1,
  queued: 2,
};

/** The words for a task's state on Home. */
export const HOME_TASK_STATE: Readonly<Partial<Record<BotTask["status"], string>>> = {
  waiting_user: "Needs you",
  running: "Working",
  queued: "Up next",
  done: "Done",
  failed: "Failed",
};

function parseIsoMs(iso: string | undefined): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

/** Tasks spawned as internal sub-tasks of another task stay hidden when marked. */
function isSpawnedSubtask(task: BotTask): boolean {
  const parent = (task as BotTask & { readonly parent_task_id?: string | null }).parent_task_id;
  return typeof parent === "string" && parent.trim().length > 0;
}

/** Tasks still going, across bots: "needs you" first, then working, then up next; newest first within. */
export function homeTaskRows(
  bots: readonly BotProfile[],
  tasksByBot: Readonly<Record<string, readonly BotTask[]>> | undefined,
  limit = 6,
): readonly HomeTaskRow[] {
  if (!tasksByBot) return [];
  return bots
    .flatMap((bot) =>
      (tasksByBot[bot.id] ?? [])
        .filter((task) => !isSpawnedSubtask(task) && STATE_ORDER[task.status] !== undefined)
        .map((task) => ({ bot, task })),
    )
    .toSorted(
      (a, b) =>
        STATE_ORDER[a.task.status]! - STATE_ORDER[b.task.status]! ||
        parseIsoMs(b.task.updated_at) - parseIsoMs(a.task.updated_at),
    )
    .slice(0, limit);
}

/**
 * Partition bots' tasks and schedules into the four Home groups:
 * Needs you / In progress / Scheduled / Done this week (<= 7 days).
 */
export function groupHomeTasks(input: {
  readonly bots: readonly BotProfile[];
  readonly tasksByBot: Readonly<Record<string, readonly BotTask[]>> | undefined;
  readonly scheduleGroups?: readonly BotSchedulesGroup[] | undefined;
  readonly now?: number;
}): GroupedHomeTasks {
  const now = input.now ?? Date.now();
  const cutoff = now - WEEK_MS;
  const needsYou: HomeTaskRow[] = [];
  const inProgress: HomeTaskRow[] = [];
  const doneThisWeek: HomeTaskRow[] = [];

  if (input.tasksByBot) {
    for (const bot of input.bots) {
      for (const task of input.tasksByBot[bot.id] ?? []) {
        if (isSpawnedSubtask(task)) continue;
        if (task.status === "waiting_user") {
          needsYou.push({ bot, task });
        } else if (task.status === "running" || task.status === "queued") {
          inProgress.push({ bot, task });
        } else if (task.status === "done" || task.status === "failed") {
          if (parseIsoMs(task.updated_at) >= cutoff) {
            doneThisWeek.push({ bot, task });
          }
        }
      }
    }
  }

  needsYou.sort((a, b) => parseIsoMs(b.task.updated_at) - parseIsoMs(a.task.updated_at));
  inProgress.sort(
    (a, b) =>
      (STATE_ORDER[a.task.status] ?? 9) - (STATE_ORDER[b.task.status] ?? 9) ||
      parseIsoMs(b.task.updated_at) - parseIsoMs(a.task.updated_at),
  );
  doneThisWeek.sort((a, b) => parseIsoMs(b.task.updated_at) - parseIsoMs(a.task.updated_at));

  const scheduled: HomeScheduleRow[] = (input.scheduleGroups ?? [])
    .flatMap((group) => group.schedules.map((schedule) => ({ bot: group.bot, schedule })))
    .toSorted(
      (a, b) =>
        Number(b.schedule.enabled) - Number(a.schedule.enabled) ||
        parseIsoMs(b.schedule.last_run_at ?? b.schedule.updated_at) -
          parseIsoMs(a.schedule.last_run_at ?? a.schedule.updated_at),
    );

  return { needsYou, inProgress, scheduled, doneThisWeek };
}

function GroupHeading(props: { readonly children: string; readonly count?: number }) {
  return (
    <div className="flex items-center gap-1.5 pt-2 pb-1 first:pt-0">
      <span className="text-2xs font-medium tracking-wider text-muted-foreground uppercase">
        {props.children}
      </span>
      {props.count !== undefined ? (
        <span className="text-2xs tabular-nums text-muted-foreground/75">{props.count}</span>
      ) : null}
    </div>
  );
}

function TaskRowItem(props: {
  readonly row: HomeTaskRow;
  readonly onOpenConversation: (botId: string) => void;
}) {
  const { bot, task } = props.row;
  const { answer } = useBotInboxMutations();
  const [picked, setPicked] = useState<string | null>(null);
  const needsYou = task.status === "waiting_user";
  const failed = task.status === "failed";
  const subtitle = needsYou
    ? (task.waiting_question || task.summary || bot.name)
    : task.summary
      ? `${bot.name} · ${task.summary}`
      : bot.name;
  const options = needsYou && task.waiting_options && task.waiting_options.length > 0
    ? task.waiting_options
    : null;

  const sendAnswer = async (text: string) => {
    if (!text.trim() || answer.isPending) return;
    setPicked(text);
    try {
      await answer.mutateAsync({ botId: bot.id, taskId: task.id, text });
      toastManager.add({ type: "success", title: `Sent to ${bot.name}` });
    } catch (error) {
      setPicked(null);
      toastManager.add({
        type: "error",
        title: "Answer not sent",
        description: error instanceof Error ? error.message : String(error),
      });
    }
  };

  return (
    <li className="py-1.5" data-testid={`home-task-${task.id}`}>
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 shrink-0">
          <BotMonogram name={bot.name} bot={bot} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <TextAction
              onClick={() => props.onOpenConversation(bot.id)}
              className="min-w-0 truncate text-left text-sm font-medium text-foreground hover:text-foreground/80"
            >
              {task.title}
            </TextAction>
            <span
              className={cn(
                "shrink-0 text-xs",
                needsYou
                  ? "font-medium text-foreground"
                  : failed
                    ? "text-destructive"
                    : "text-muted-foreground",
              )}
            >
              {HOME_TASK_STATE[task.status]}
            </span>
          </div>
          <div className="mt-0.5 flex items-center justify-between gap-2">
            <span className="min-w-0 truncate text-xs text-muted-foreground">{subtitle}</span>
            <TextAction
              onClick={() => props.onOpenConversation(bot.id)}
              data-testid={`home-task-how-${task.id}`}
              className="shrink-0 text-xs text-muted-foreground hover:text-foreground"
            >
              How it was done
            </TextAction>
          </div>
          {options ? (
            <div className="mt-2">
              <ChoiceOptions
                options={options}
                selected={picked}
                busy={answer.isPending}
                testId={`home-task-choice-${task.id}`}
                onChoose={(option) => void sendAnswer(choiceAnswer(option))}
              />
            </div>
          ) : null}
        </div>
      </div>
    </li>
  );
}

function ScheduleRowItem(props: {
  readonly row: HomeScheduleRow;
  readonly onOpenConversation: (botId: string) => void;
}) {
  const { bot, schedule } = props.row;
  const cadence = schedule.label?.trim() || describeCron(schedule.cron);
  const lastRun = schedule.last_run_at ? formatRelativeTime(schedule.last_run_at) : null;
  const detail = [bot.name, cadence, lastRun ? `Last ${lastRun}` : null]
    .filter(Boolean)
    .join(" · ");

  return (
    <li className="py-1.5" data-testid={`home-schedule-${schedule.id}`}>
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 shrink-0">
          <BotMonogram name={bot.name} bot={bot} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <TextAction
              onClick={() => props.onOpenConversation(bot.id)}
              className="min-w-0 truncate text-left text-sm font-medium text-foreground hover:text-foreground/80"
            >
              {schedule.name}
            </TextAction>
            <span className="shrink-0 text-xs text-muted-foreground">
              {schedule.enabled ? "On" : "Paused"}
            </span>
          </div>
          <div className="mt-0.5 flex items-center justify-between gap-2">
            <span className="min-w-0 truncate text-xs text-muted-foreground">{detail}</span>
            <TextAction
              onClick={() => props.onOpenConversation(bot.id)}
              data-testid={`home-schedule-how-${schedule.id}`}
              className="shrink-0 text-xs text-muted-foreground hover:text-foreground"
            >
              How it was done
            </TextAction>
          </div>
        </div>
      </div>
    </li>
  );
}

const NO_BOTS: readonly BotProfile[] = [];

export function HomeBotTasksWidget() {
  const navigate = useNavigate();
  const { data, isError } = useFluidBots();
  const bots = !isError && data ? data : NO_BOTS;
  const tasks = useAllBotTasksMap(bots);
  const schedules = useAllBotSchedules(bots);
  const [doneExpanded, setDoneExpanded] = useState(false);

  const grouped = useMemo(
    () =>
      groupHomeTasks({
        bots,
        tasksByBot: tasks.data,
        scheduleGroups: schedules.data,
      }),
    [bots, tasks.data, schedules.data],
  );

  const totalCount =
    grouped.needsYou.length +
    grouped.inProgress.length +
    grouped.scheduled.length +
    grouped.doneThisWeek.length;

  const openBot = (botId: string) =>
    void navigate({ to: "/bots/$botId", params: { botId } });

  if (totalCount === 0) {
    return (
      <p className="py-1 text-sm text-muted-foreground" data-testid="home-tasks-empty">
        Nothing running right now
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-1" data-testid="home-tasks">
      {grouped.needsYou.length > 0 ? (
        <div data-testid="home-tasks-group-needs-you">
          <GroupHeading count={grouped.needsYou.length}>Needs you</GroupHeading>
          <ul className="divide-y divide-border/50">
            {grouped.needsYou.map((row) => (
              <TaskRowItem
                key={`${row.bot.id}:${row.task.id}`}
                row={row}
                onOpenConversation={openBot}
              />
            ))}
          </ul>
        </div>
      ) : null}

      {grouped.inProgress.length > 0 ? (
        <div data-testid="home-tasks-group-in-progress">
          <GroupHeading count={grouped.inProgress.length}>In progress</GroupHeading>
          <ul className="divide-y divide-border/50">
            {grouped.inProgress.map((row) => (
              <TaskRowItem
                key={`${row.bot.id}:${row.task.id}`}
                row={row}
                onOpenConversation={openBot}
              />
            ))}
          </ul>
        </div>
      ) : null}

      {grouped.scheduled.length > 0 ? (
        <div data-testid="home-tasks-group-scheduled">
          <GroupHeading count={grouped.scheduled.length}>Scheduled</GroupHeading>
          <ul className="divide-y divide-border/50">
            {grouped.scheduled.map((row) => (
              <ScheduleRowItem
                key={`${row.bot.id}:${row.schedule.id}`}
                row={row}
                onOpenConversation={openBot}
              />
            ))}
          </ul>
        </div>
      ) : null}

      {grouped.doneThisWeek.length > 0 ? (
        <div className="pt-1" data-testid="home-tasks-group-done-week">
          <TextAction
            onClick={() => setDoneExpanded((open) => !open)}
            aria-expanded={doneExpanded}
            data-testid="home-tasks-done-toggle"
            className="flex w-full items-center gap-1 py-1 text-2xs font-medium tracking-wider text-muted-foreground uppercase hover:text-foreground"
          >
            {doneExpanded ? (
              <ChevronDownIcon className="size-3.5 shrink-0" />
            ) : (
              <ChevronRightIcon className="size-3.5 shrink-0" />
            )}
            <span>Done this week</span>
            <span className="tabular-nums text-muted-foreground/75">
              {grouped.doneThisWeek.length}
            </span>
          </TextAction>
          {doneExpanded ? (
            <ul className="divide-y divide-border/50">
              {grouped.doneThisWeek.map((row) => (
                <TaskRowItem
                  key={`${row.bot.id}:${row.task.id}`}
                  row={row}
                  onOpenConversation={openBot}
                />
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
