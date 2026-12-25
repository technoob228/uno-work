/**
 * Home's "Tasks" widget: the same rows, words and numbers as Tasks in a bot's
 * panel (`useTaskApp`), of every bot, plus what repeats on a schedule. A click
 * opens the task's card next to its bot.
 *
 * "+ Task" focuses the message composer directly (no separate form).
 * Never uses the word "thread".
 *
 * @module components/uno2/HomeBotTasksWidget
 */
import { useNavigate } from "@tanstack/react-router";
import {
  CheckIcon,
  ClockIcon,
  EllipsisIcon,
  LogInIcon,
  PanelRightIcon,
  PlusIcon,
  RotateCwIcon,
  SquareIcon,
  XIcon,
} from "lucide-react";
import { type ReactNode, useState } from "react";

import { sortSchedulesForTasks } from "../../uno2/botSchedules.logic";
import { synthesizeHumanTasks, useHumanTasks } from "../../uno2/humanTasksApi";
import { requestNewTaskHint } from "../../uno2/newTaskHint";
import type { TaskAppGroup } from "../../uno2/taskApp.logic";
import { needRows } from "../../uno2/taskBoard.logic";
import type { BotProfile, BotSchedule, BotTask, HumanTaskItem } from "../../uno2/types";
import type { BotSchedulesGroup } from "../../uno2/useUno2Data";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { NeedBlock } from "./tasks/NeedBlock";
import { useOpenArtifact, wayOf } from "./tasks/useOpenArtifact";
import { LaterWordsRow, ScheduledTaskRow, TaskRow, TaskSection } from "./TaskRows";
import { TextAction } from "./uno2Layout";
import { type ScheduleEntry, useParkTask, useTaskApp, useTaskPageActions } from "./useTaskApp";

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
export const HOME_TASK_STATE: Readonly<Partial<Record<string, string>>> = {
  waiting_user: "Needs you",
  running: "Working",
  queued: "Up next",
  done: "Done",
  failed: "Didn't finish",
  active: "On",
  paused: "Paused",
};

function parseIsoMs(iso: string | undefined): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

function isSpawnedSubtask(task: BotTask): boolean {
  return typeof task.parent_task_id === "string" && task.parent_task_id.trim().length > 0;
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

/** Pure grouping helper kept for unit tests and legacy callers. */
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
        if (isSpawnedSubtask(task) || task.closed_at) continue;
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

let composerPulseTimer: number | null = null;
let lastPulsedComposer: HTMLElement | null = null;

const COMPOSER_PULSE_CLASSES = ["ring-2", "ring-primary/60", "transition-shadow"] as const;

function clearComposerPulse() {
  if (composerPulseTimer !== null && typeof window !== "undefined") {
    window.clearTimeout(composerPulseTimer);
    composerPulseTimer = null;
  }
  if (lastPulsedComposer) {
    lastPulsedComposer.classList.remove(...COMPOSER_PULSE_CLASSES);
    delete lastPulsedComposer.dataset.taskFocusPulse;
    lastPulsedComposer = null;
  }
}

/** Focuses and briefly highlights the nearest message composer on the screen ("+ Task" writes to a bot). */
export function focusBotComposer(): boolean {
  if (typeof document === "undefined") return false;
  const textarea = document.querySelector<HTMLTextAreaElement>(
    '[data-testid="bot-composer"] textarea, [data-testid="home-universal-composer"] textarea',
  );
  if (!textarea) return false;
  const composerCard =
    textarea.closest<HTMLElement>('[data-testid="bot-composer"]') ??
    textarea.closest<HTMLElement>('[data-testid="home-universal-composer"]') ??
    textarea;
  composerCard.scrollIntoView({ behavior: "smooth", block: "center" });
  textarea.focus();
  if (typeof window !== "undefined") {
    window.requestAnimationFrame(() => textarea.focus());
    clearComposerPulse();
    composerCard.classList.add(...COMPOSER_PULSE_CLASSES);
    composerCard.dataset.taskFocusPulse = "true";
    lastPulsedComposer = composerCard;
    composerPulseTimer = window.setTimeout(clearComposerPulse, 1200);
  }
  return true;
}

/** Header action for Home's Tasks card: "+ Task" focuses the composer, or opens a bot if Home has no composer. */
export function HomeTasksHeaderAction() {
  const navigate = useNavigate();
  return (
    <TextAction
      onClick={() => {
        requestNewTaskHint();
        if (!focusBotComposer()) {
          void navigate({ to: "/bots" });
        }
      }}
      data-testid="home-tasks-add"
      className="gap-1 text-xs text-muted-foreground hover:text-foreground"
    >
      <PlusIcon className="size-3.5" />
      <span>Task</span>
    </TextAction>
  );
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

/** The same choices as on the task's page, one click away. */
function TaskRowMenu(props: { readonly group: TaskAppGroup; readonly onOpen: () => void }) {
  const { group } = props;
  const { state } = group.outcome;
  const actions = useTaskPageActions(group);
  const park = useParkTask();
  const single = group.parts.length === 0;
  return (
    <Menu>
      <MenuTrigger
        aria-label={`Actions for ${group.title}`}
        disabled={actions.busy}
        data-testid={`home-task-menu-${group.task.id}`}
        className="mt-1.5 grid size-6 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground opacity-70 outline-hidden transition-colors hover:bg-muted hover:text-foreground hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring data-[popup-open]:bg-muted data-[popup-open]:opacity-100"
      >
        <EllipsisIcon className="size-3.5" />
      </MenuTrigger>
      <MenuPopup align="end" className="w-40">
        <MenuItem onClick={props.onOpen}>
          <PanelRightIcon />
          Open
        </MenuItem>
        {single && (state === "failed" || state === "no_proof") ? (
          <MenuItem onClick={() => void actions.retry()}>
            <RotateCwIcon />
            Try again
          </MenuItem>
        ) : null}
        {state === "ready" || state === "failed" || state === "waiting" ? (
          <MenuItem onClick={() => void park(group, true)}>
            <ClockIcon />
            Later
          </MenuItem>
        ) : null}
        <MenuSeparator />
        {state === "working" ? (
          <MenuItem onClick={() => void actions.stop()}>
            <SquareIcon />
            Stop
          </MenuItem>
        ) : (
          <MenuItem
            onClick={() => void actions.close()}
            data-testid={`home-task-close-${group.task.id}`}
          >
            {state === "ready" ? <CheckIcon /> : <XIcon />}
            {state === "ready" ? "Looks good" : "Not needed"}
          </MenuItem>
        )}
      </MenuPopup>
    </Menu>
  );
}

function scheduleEntryFromHumanItem(
  item: HumanTaskItem,
  botById: ReadonlyMap<string, BotProfile>,
): ScheduleEntry {
  const botId = item.how_it_worked.bot_id || item.bot.id;
  const bot = botById.get(botId) ?? {
    id: botId,
    name: item.bot.name,
    emoji: item.bot.emoji,
  };
  const meta = item.schedule;
  const schedule: BotSchedule = {
    id: meta?.id ?? item.how_it_worked.schedule_id ?? item.id.replace(/^sched:/, ""),
    bot_id: botId,
    name: item.wish,
    cron: meta?.cron ?? "",
    ...(meta?.rhythm !== undefined ? { rhythm: meta.rhythm } : {}),
    ...(meta?.once !== undefined ? { once: meta.once } : {}),
    ...(meta?.one_shot !== undefined ? { one_shot: meta.one_shot } : {}),
    ...(meta?.timezone ? { timezone: meta.timezone } : {}),
    ...(meta?.label ? { label: meta.label } : {}),
    prompt: item.result_line ?? "",
    enabled: meta ? meta.enabled : item.status !== "paused",
    ...(meta?.next_run_at ? { next_run_at: meta.next_run_at } : {}),
    ...(meta?.last_run_at ? { last_run_at: meta.last_run_at } : {}),
    created_at: item.created_at,
    updated_at: item.updated_at,
  };
  return { bot, schedule };
}

/** Enough to see what is going on; the rest is one click away. */
const NOW_SHOWN = 5;
const DONE_SHOWN = 10;
const GOING_ON: ReadonlySet<TaskAppGroup["outcome"]["state"]> = new Set(["waiting", "working"]);

/** The first rows of a group, the others one click away. */
function FirstRows(props: {
  readonly groups: readonly TaskAppGroup[];
  readonly children: (groups: readonly TaskAppGroup[]) => ReactNode;
}) {
  const [all, setAll] = useState(false);
  const { groups } = props;
  const hidden = all ? 0 : Math.max(0, groups.length - NOW_SHOWN);
  return (
    <>
      <ul className="-mx-2 flex flex-col">
        {props.children(hidden > 0 ? groups.slice(0, NOW_SHOWN) : groups)}
      </ul>
      {hidden > 0 ? (
        <TextAction onClick={() => setAll(true)} className="py-1">
          {hidden} more
        </TextAction>
      ) : null}
    </>
  );
}

/** The task list on Home: every bot's. */
export function HumanTasksList() {
  const navigate = useNavigate();
  const { data: human, bots } = useHumanTasks({});
  const { sections, later, schedules, loading, failed, signInNeeded } = useTaskApp();
  const openArtifact = useOpenArtifact();

  const botById = new Map(bots.map((bot) => [bot.id, bot] as const));
  const scheduled = sortSchedulesForTasks(
    schedules !== undefined
      ? schedules
      : human.groups.recurring.map((item) => scheduleEntryFromHumanItem(item, botById)),
  );
  const needs = needRows(sections.now);
  const toLookAt = sections.now.filter(({ outcome }) => !GOING_ON.has(outcome.state));
  const working = sections.now.filter(({ outcome }) => outcome.state === "working");
  const laterCount = sections.later.length + later.length;

  const openBot = (botId: string, taskId?: string) =>
    void navigate({
      to: "/bots/$botId",
      params: { botId },
      ...(taskId ? { search: { task: taskId } } : {}),
    });
  const openSchedule = (botId: string) =>
    void navigate({
      to: "/bots/$botId/settings",
      params: { botId },
      search: { tab: "schedules" },
    });
  const openTask = (group: TaskAppGroup) => () => openBot(group.bot.id, group.task.id);
  const key = (group: TaskAppGroup) => `${group.bot.id}:${group.task.id}`;
  const current = (groups: readonly TaskAppGroup[]) =>
    groups.map((group) => (
      <TaskRow
        key={key(group)}
        group={group}
        onOpen={openTask(group)}
        onOpenArtifact={
          openArtifact
            ? (task, artifact) => {
                openArtifact(task, artifact);
                // It opened beside that bot's chat: go there.
                if (artifact.target && wayOf(artifact.target) === "panel") openBot(task.bot_id);
              }
            : undefined
        }
        aside={<TaskRowMenu group={group} onOpen={openTask(group)} />}
      />
    ));

  if (sections.now.length + scheduled.length + laterCount + sections.done.length === 0) {
    if (signInNeeded) {
      return (
        <TextAction
          onClick={() => void navigate({ to: "/settings/account" })}
          className="py-1"
          data-testid="home-tasks-sign-in"
        >
          <LogInIcon />
          Sign in to Uno to see your tasks
        </TextAction>
      );
    }
    return (
      <p className="py-1 text-sm text-muted-foreground" data-testid="home-tasks-empty">
        {failed
          ? "Couldn't load the tasks. They're safe; this list will try again by itself."
          : loading
            ? "Loading…"
            : "Nothing running right now"}
      </p>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-1" data-testid="home-tasks">
      {needs.length > 0 ? (
        <div data-testid="home-tasks-group-needs-you">
          <GroupHeading count={needs.length}>Needs you</GroupHeading>
          <ul className="mb-1 overflow-hidden rounded-xl border border-border [&>*+*]:border-t [&>*+*]:border-border/70">
            {needs.map((row) => (
              <li key={row.key} className="min-w-0">
                <NeedBlock
                  row={row}
                  place="list"
                  showBot
                  onOpenTask={(task) => openBot(row.bot.id, task.id)}
                />
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {toLookAt.length > 0 ? (
        <div data-testid="home-tasks-group-look">
          <GroupHeading count={toLookAt.length}>To look at</GroupHeading>
          <FirstRows groups={toLookAt}>{current}</FirstRows>
        </div>
      ) : null}

      {working.length > 0 ? (
        <div data-testid="home-tasks-group-in-progress">
          <GroupHeading count={working.length}>Working</GroupHeading>
          <FirstRows groups={working}>{current}</FirstRows>
        </div>
      ) : null}

      {scheduled.length > 0 ? (
        <div data-testid="home-tasks-group-scheduled">
          <GroupHeading count={scheduled.length}>Scheduled</GroupHeading>
          <ul className="-mx-2 flex flex-col">
            {scheduled.map((entry) => (
              <ScheduledTaskRow
                key={`${entry.bot.id}:${entry.schedule.id}`}
                entry={entry}
                onOpen={() => openSchedule(entry.bot.id)}
              />
            ))}
          </ul>
        </div>
      ) : null}

      <div className="-mx-2 flex flex-col empty:hidden">
        {laterCount > 0 ? (
          <TaskSection title="Later" count={laterCount} testId="home-tasks-later">
            <ul className="flex flex-col">
              {current(sections.later)}
              {later.map((entry) => (
                <LaterWordsRow key={`${entry.bot.id}:${entry.item.id}`} entry={entry} />
              ))}
            </ul>
          </TaskSection>
        ) : null}
        {sections.done.length > 0 ? (
          <TaskSection title="Done" count={sections.done.length} testId="home-tasks-done">
            <ul className="flex flex-col">
              {sections.done.slice(0, DONE_SHOWN).map((group) => (
                <TaskRow key={key(group)} group={group} closed onOpen={openTask(group)} />
              ))}
            </ul>
          </TaskSection>
        ) : null}
      </div>
    </div>
  );
}

export function HomeBotTasksWidget() {
  return <HumanTasksList />;
}

export { synthesizeHumanTasks };
