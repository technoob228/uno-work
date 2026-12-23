/**
 * Home's "Tasks" widget and the panel's "Tasks" section: the same rows, words
 * and numbers as Tasks in the right panel (`useTaskApp`), plus what repeats on
 * a schedule. A click opens the task's page next to its bot.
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
  MessageSquareIcon,
  PanelRightIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  RotateCwIcon,
  SquareIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { botErrorText } from "../../uno2/botErrorText";
import { describeCron, formatRelativeTime } from "../../uno2/botSchedules.logic";
import { synthesizeHumanTasks, useHumanTaskActions, useHumanTasks } from "../../uno2/humanTasksApi";
import { requestNewTaskHint } from "../../uno2/newTaskHint";
import type { TaskAppGroup } from "../../uno2/taskApp.logic";
import type { BotProfile, BotSchedule, BotTask, HumanTaskItem } from "../../uno2/types";
import type { BotSchedulesGroup } from "../../uno2/useUno2Data";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { toastManager } from "../ui/toast";
import { ChoiceOptions, choiceAnswer, pressedAmong } from "./BotCards";
import { LaterWordsRow, TaskRow, TaskSection } from "./TaskRows";
import { BotMonogram, TextAction } from "./uno2Layout";
import { tasksOfBot, useParkTask, useTaskApp, useTaskPageActions } from "./useTaskApp";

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

function errorMessage(error: unknown): string {
  return botErrorText(error);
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
            {state === "ready" ? "Accept" : "Not needed"}
          </MenuItem>
        )}
      </MenuPopup>
    </Menu>
  );
}

function CurrentTaskRow(props: {
  readonly group: TaskAppGroup;
  readonly hideBot: boolean;
  readonly onOpen: () => void;
}) {
  const { group } = props;
  const actions = useTaskPageActions(group);
  const [picked, setPicked] = useState<string | null>(null);
  const options = group.outcome.state === "waiting" ? (group.task.waiting_options ?? []) : [];
  return (
    <TaskRow
      group={group}
      hideBot={props.hideBot}
      onOpen={props.onOpen}
      aside={<TaskRowMenu group={group} onOpen={props.onOpen} />}
    >
      {options.length > 0 ? (
        <ChoiceOptions
          options={options}
          selected={pressedAmong(options, picked)}
          busy={actions.busy}
          testId={`home-task-choice-${group.task.id}`}
          onChoose={(option) => {
            const answer = choiceAnswer(option);
            setPicked(answer);
            void actions.tell(answer).then((sent) => {
              if (sent !== "sent") setPicked(null);
            });
          }}
        />
      ) : null}
    </TaskRow>
  );
}

function RecurringItemRow(props: {
  readonly item: HumanTaskItem;
  readonly botProfile?: BotProfile | undefined;
  readonly showBot: boolean;
  readonly onOpenConversation: (botId: string) => void;
}) {
  const { item } = props;
  const actions = useHumanTaskActions();
  const [deletedLocally, setDeletedLocally] = useState(false);

  if (deletedLocally) return null;

  const botId = item.how_it_worked.bot_id || item.bot.id;
  const schedule = item.schedule;
  const scheduleId =
    schedule?.id ?? item.how_it_worked.schedule_id ?? item.id.replace(/^sched:/, "");
  const enabled = schedule ? schedule.enabled : item.status !== "paused";
  const cadence =
    schedule?.label?.trim() || (schedule?.cron ? describeCron(schedule.cron) : item.status_text);
  const lastRun = schedule?.last_run_at ? formatRelativeTime(schedule.last_run_at) : null;
  const detailParts = [
    props.showBot ? item.bot.name : null,
    cadence,
    lastRun ? `Last ${lastRun}` : null,
  ].filter(Boolean);
  const fullTooltip = [
    cadence,
    schedule?.timezone ? schedule.timezone : null,
    item.result_line || null,
  ]
    .filter(Boolean)
    .join(" · ");

  const busy =
    actions.pauseSchedule.isPending ||
    actions.resumeSchedule.isPending ||
    actions.runScheduleNow.isPending ||
    actions.deleteSchedule.isPending;

  const handleToggle = async () => {
    if (busy) return;
    try {
      if (enabled) {
        await actions.pauseSchedule.mutateAsync({ botId, scheduleId });
      } else {
        await actions.resumeSchedule.mutateAsync({ botId, scheduleId });
      }
    } catch (error) {
      toastManager.add({
        type: "error",
        title: enabled ? "Couldn't pause" : "Couldn't resume",
        description: errorMessage(error),
      });
    }
  };

  const handleRunNow = async () => {
    if (busy) return;
    try {
      await actions.runScheduleNow.mutateAsync({ botId, scheduleId });
      toastManager.add({ type: "success", title: `Running "${item.wish}" now` });
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Couldn't run now",
        description: errorMessage(error),
      });
    }
  };

  const handleDelete = async () => {
    if (busy) return;
    setDeletedLocally(true);
    try {
      await actions.deleteSchedule.mutateAsync({ botId, scheduleId });
    } catch (error) {
      setDeletedLocally(false);
      toastManager.add({
        type: "error",
        title: "Couldn't delete",
        description: errorMessage(error),
      });
    }
  };

  const monogramBot = props.botProfile ?? { id: item.bot.id, emoji: item.bot.emoji };

  return (
    <li className="group/row py-2" data-testid={`home-schedule-${scheduleId}`}>
      <div className="flex items-start gap-2.5">
        {props.showBot ? (
          <span className="mt-0.5 shrink-0">
            <BotMonogram name={item.bot.name} bot={monogramBot} />
          </span>
        ) : null}
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <TextAction
              onClick={() => props.onOpenConversation(botId)}
              className="line-clamp-2 min-w-0 shrink text-left text-sm font-medium break-words text-foreground hover:text-foreground/80"
            >
              {item.wish}
            </TextAction>
            <div className="flex shrink-0 items-center gap-1.5">
              {!enabled ? <span className="text-xs text-muted-foreground">Paused</span> : null}
              <Menu>
                <MenuTrigger
                  render={
                    <button
                      type="button"
                      disabled={busy}
                      aria-label={`Actions for ${item.wish}`}
                      data-testid={`home-schedule-menu-${scheduleId}`}
                      className="grid size-6 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground opacity-70 outline-hidden transition-colors hover:bg-muted hover:text-foreground hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring data-[popup-open]:bg-muted data-[popup-open]:opacity-100"
                    />
                  }
                >
                  <EllipsisIcon className="size-3.5" />
                </MenuTrigger>
                <MenuPopup align="end" className="w-44">
                  <MenuItem
                    onClick={() => void handleRunNow()}
                    data-testid={`home-schedule-run-${scheduleId}`}
                  >
                    <RotateCwIcon />
                    Run now
                  </MenuItem>
                  <MenuItem
                    onClick={() => void handleToggle()}
                    data-testid={`home-schedule-toggle-${scheduleId}`}
                  >
                    {enabled ? <PauseIcon /> : <PlayIcon />}
                    {enabled ? "Pause" : "Resume"}
                  </MenuItem>
                  <MenuItem
                    onClick={() => props.onOpenConversation(botId)}
                    data-testid={`home-schedule-how-${scheduleId}`}
                  >
                    <MessageSquareIcon />
                    How it was done
                  </MenuItem>
                  <MenuSeparator />
                  <MenuItem
                    variant="destructive"
                    onClick={() => void handleDelete()}
                    data-testid={`home-schedule-delete-${scheduleId}`}
                  >
                    <Trash2Icon />
                    Delete
                  </MenuItem>
                </MenuPopup>
              </Menu>
            </div>
          </div>

          <p
            className="mt-0.5 truncate text-xs text-muted-foreground"
            title={fullTooltip || undefined}
          >
            {detailParts.join(" · ")}
          </p>
        </div>
      </div>
    </li>
  );
}

/** Enough to see what is going on; the rest is one click away. */
const NOW_SHOWN = 5;
const DONE_SHOWN = 10;

/** The task list on Home (every bot) and in a bot's right panel (its own tasks). */
export function HumanTasksList(props: {
  readonly botId?: string | undefined;
  readonly showBot?: boolean;
  readonly testId?: string;
}) {
  const navigate = useNavigate();
  const { data: human, bots } = useHumanTasks({ botId: props.botId });
  const all = useTaskApp();
  const { sections, later, loading, failed, signInNeeded } = tasksOfBot(all, props.botId ?? null);
  const [showAll, setShowAll] = useState(false);

  const botById = new Map(bots.map((bot) => [bot.id, bot] as const));
  const showBot = props.showBot ?? !props.botId;
  const recurring = human.groups.recurring;
  const needsYou = sections.now.filter((group) => group.outcome.state !== "working");
  const working = sections.now.filter((group) => group.outcome.state === "working");
  const laterCount = sections.later.length + later.length;
  const hidden = showAll ? 0 : Math.max(0, needsYou.length - NOW_SHOWN);

  const openBot = (botId: string, taskId?: string) =>
    void navigate({
      to: "/bots/$botId",
      params: { botId },
      ...(taskId ? { search: { task: taskId } } : {}),
    });
  const openTask = (group: TaskAppGroup) => () => openBot(group.bot.id, group.task.id);
  const key = (group: TaskAppGroup) => `${group.bot.id}:${group.task.id}`;
  const current = (groups: readonly TaskAppGroup[]) =>
    groups.map((group) => (
      <CurrentTaskRow key={key(group)} group={group} hideBot={!showBot} onOpen={openTask(group)} />
    ));

  if (sections.now.length + recurring.length + laterCount + sections.done.length === 0) {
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
    <div className="flex min-w-0 flex-col gap-1" data-testid={props.testId ?? "home-tasks"}>
      {needsYou.length > 0 ? (
        <div data-testid="home-tasks-group-needs-you">
          <GroupHeading count={needsYou.length}>For you</GroupHeading>
          <ul className="-mx-2 flex flex-col">
            {current(hidden > 0 ? needsYou.slice(0, NOW_SHOWN) : needsYou)}
          </ul>
          {hidden > 0 ? (
            <TextAction onClick={() => setShowAll(true)} className="py-1">
              {hidden} more
            </TextAction>
          ) : null}
        </div>
      ) : null}

      {working.length > 0 ? (
        <div data-testid="home-tasks-group-in-progress">
          <GroupHeading count={working.length}>Working</GroupHeading>
          <ul className="-mx-2 flex flex-col">{current(working)}</ul>
        </div>
      ) : null}

      {recurring.length > 0 ? (
        <div data-testid="home-tasks-group-recurring">
          <GroupHeading count={recurring.length}>Recurring</GroupHeading>
          <ul className="divide-y divide-border/50">
            {recurring.map((item) => (
              <RecurringItemRow
                key={`${item.bot.id}:${item.id}`}
                item={item}
                botProfile={botById.get(item.bot.id)}
                showBot={showBot}
                onOpenConversation={openBot}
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
                <LaterWordsRow
                  key={`${entry.bot.id}:${entry.item.id}`}
                  entry={entry}
                  hideBot={!showBot}
                />
              ))}
            </ul>
          </TaskSection>
        ) : null}
        {sections.done.length > 0 ? (
          <TaskSection title="Done" count={sections.done.length} testId="home-tasks-done">
            <ul className="flex flex-col">
              {sections.done.slice(0, DONE_SHOWN).map((group) => (
                <TaskRow
                  key={key(group)}
                  group={group}
                  closed
                  hideBot={!showBot}
                  onOpen={openTask(group)}
                />
              ))}
            </ul>
          </TaskSection>
        ) : null}
      </div>
    </div>
  );
}

export function HomeBotTasksWidget() {
  return <HumanTasksList showBot testId="home-tasks" />;
}

/**
 * Tasks section rendered inside a bot's right panel (`PanelLauncher`),
 * showing only that bot's tasks with "+ Task" focusing the bot's composer.
 */
export function BotPanelTasksSection(props: { readonly panelThreadId: string | null }) {
  const botId =
    props.panelThreadId && props.panelThreadId.startsWith("bot:")
      ? props.panelThreadId.slice(4)
      : null;
  if (!botId) return null;
  return (
    <section className="mt-5 border-t border-border/60 pt-4" data-testid="bot-panel-tasks-section">
      <div className="mb-2 flex items-center justify-between gap-2 px-1">
        <h4 className="text-2xs font-medium tracking-wider text-muted-foreground uppercase">
          Tasks
        </h4>
        <TextAction
          onClick={() => {
            focusBotComposer();
          }}
          data-testid="bot-panel-tasks-add"
          className="gap-1 text-xs text-muted-foreground hover:text-foreground"
        >
          <PlusIcon className="size-3.5" />
          <span>Task</span>
        </TextAction>
      </div>
      <div className="px-1">
        <HumanTasksList botId={botId} showBot={false} testId="bot-panel-tasks" />
      </div>
    </section>
  );
}

export { synthesizeHumanTasks };
