/**
 * Home's "Tasks" widget and Bot Panel's "Tasks" section (Misha 15.12 &
 * TASKS_AUTOMATIONS_SECRETS.md step 1, wired to BOT_API_TASKS.md §1–2):
 *
 * Four human-language groups:
 *   1. Needs you — waiting questions (inline options + Close + How it was done)
 *   2. In progress — running & queued work (Not it + Close + How it was done)
 *   3. Recurring — bot schedules (cadence, Pause/Resume, Run now, Delete, How it was done)
 *   4. Done this week — finished/failed <= 7d, collapsed by default (Close, Again, Not it + comment, How it was done)
 *
 * "+ Task" focuses the message composer directly (no separate form).
 * Never uses the word "thread".
 *
 * @module components/uno2/HomeBotTasksWidget
 */
import { useNavigate } from "@tanstack/react-router";
import {
  ArrowUpIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  RotateCwIcon,
  Trash2Icon,
} from "lucide-react";
import { type FormEvent, useState } from "react";

import { cn } from "../../lib/utils";
import { describeCron, formatRelativeTime } from "../../uno2/botSchedules.logic";
import {
  synthesizeHumanTasks,
  useHumanTaskActions,
  useHumanTasks,
} from "../../uno2/humanTasksApi";
import type {
  BotProfile,
  BotSchedule,
  BotTask,
  HumanTaskItem,
} from "../../uno2/types";
import { type BotSchedulesGroup, useBotInboxMutations } from "../../uno2/useUno2Data";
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
export const HOME_TASK_STATE: Readonly<Partial<Record<string, string>>> = {
  waiting_user: "Needs you",
  running: "Working",
  queued: "Up next",
  done: "Done",
  failed: "Failed",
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

/** Focuses the nearest message composer on the screen ("+ Task" just writes to a bot). */
export function focusBotComposer(): boolean {
  if (typeof document === "undefined") return false;
  const textarea = document.querySelector<HTMLTextAreaElement>(
    '[data-testid="bot-composer"] textarea, [data-testid="home-universal-composer"] textarea',
  );
  if (!textarea) return false;
  textarea.scrollIntoView({ behavior: "smooth", block: "center" });
  textarea.focus();
  return true;
}

/** Header action for Home's Tasks card: "+ Task" focuses the composer. */
export function HomeTasksHeaderAction() {
  return (
    <TextAction
      onClick={() => {
        focusBotComposer();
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
  return error instanceof Error ? error.message : String(error);
}

function TaskItemRow(props: {
  readonly item: HumanTaskItem;
  readonly botProfile?: BotProfile | undefined;
  readonly showBot: boolean;
  readonly onOpenConversation: (botId: string) => void;
}) {
  const { item } = props;
  const { answer } = useBotInboxMutations();
  const actions = useHumanTaskActions();
  const [picked, setPicked] = useState<string | null>(null);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectComment, setRejectComment] = useState("");
  const [hiddenLocally, setHiddenLocally] = useState(false);

  if (hiddenLocally) return null;

  const botId = item.how_it_worked.bot_id || item.bot.id;
  const taskId = item.how_it_worked.task_id ?? item.id;
  const needsYou = item.group === "needs_you" || item.status === "waiting_user";
  const failed = item.status === "failed";
  const isActive = item.group === "in_progress" || needsYou;
  const options =
    needsYou && item.needs_from_user?.options && item.needs_from_user.options.length > 0
      ? item.needs_from_user.options
      : null;

  const detailLine = needsYou
    ? (item.needs_from_user?.question || item.result_line || (props.showBot ? item.bot.name : ""))
    : [props.showBot ? item.bot.name : null, item.result_line || null]
        .filter(Boolean)
        .join(" · ");

  const canClose = item.actions.includes("close") || item.actions.includes("cancel");
  const canRetry = item.actions.includes("retry");
  const canReject = item.actions.includes("not_right");
  const busy =
    answer.isPending ||
    actions.closeTask.isPending ||
    actions.retryTask.isPending ||
    actions.rejectTask.isPending;

  const sendAnswer = async (text: string) => {
    if (!text.trim() || busy) return;
    setPicked(text);
    try {
      await answer.mutateAsync({ botId, taskId, text });
      toastManager.add({ type: "success", title: `Sent to ${item.bot.name}` });
    } catch (error) {
      setPicked(null);
      toastManager.add({
        type: "error",
        title: "Answer not sent",
        description: errorMessage(error),
      });
    }
  };

  const handleClose = async () => {
    if (busy) return;
    setHiddenLocally(true);
    try {
      await actions.closeTask.mutateAsync({ botId, taskId });
      toastManager.add({ type: "success", title: "Task closed" });
    } catch (error) {
      setHiddenLocally(false);
      toastManager.add({
        type: "error",
        title: "Couldn't close task",
        description: errorMessage(error),
      });
    }
  };

  const handleRetry = async () => {
    if (busy) return;
    try {
      await actions.retryTask.mutateAsync({ botId, taskId, wish: item.wish });
      toastManager.add({ type: "success", title: `Started again with ${item.bot.name}` });
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Couldn't restart task",
        description: errorMessage(error),
      });
    }
  };

  const submitReject = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    try {
      await actions.rejectTask.mutateAsync({
        botId,
        taskId,
        comment: rejectComment,
        wish: item.wish,
        active: isActive,
      });
      setRejectComment("");
      setRejectOpen(false);
      toastManager.add({ type: "success", title: `Sent feedback to ${item.bot.name}` });
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Feedback not sent",
        description: errorMessage(error),
      });
    }
  };

  const monogramBot = props.botProfile ?? { id: item.bot.id, emoji: item.bot.emoji };

  return (
    <li className="py-2" data-testid={`home-task-${item.id}`}>
      <div className="flex items-start gap-2.5">
        {props.showBot ? (
          <span className="mt-0.5 shrink-0">
            <BotMonogram name={item.bot.name} bot={monogramBot} />
          </span>
        ) : null}
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <TextAction
              onClick={() => props.onOpenConversation(botId)}
              className="min-w-0 truncate text-left text-sm font-medium text-foreground hover:text-foreground/80"
            >
              {item.wish}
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
              {HOME_TASK_STATE[item.status] ?? item.status_text}
            </span>
          </div>

          {detailLine ? (
            <p className="mt-0.5 truncate text-xs text-muted-foreground">{detailLine}</p>
          ) : null}

          {item.result_links && item.result_links.length > 0 ? (
            <div className="mt-1 flex flex-wrap items-center gap-2">
              {item.result_links.slice(0, 2).map((url) => (
                <a
                  key={url}
                  href={url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
                >
                  <ExternalLinkIcon className="size-3 shrink-0" />
                  <span className="max-w-44 truncate">{url.replace(/^https?:\/\//, "")}</span>
                </a>
              ))}
            </div>
          ) : null}

          {options ? (
            <div className="mt-2">
              <ChoiceOptions
                options={options}
                selected={picked}
                busy={busy}
                testId={`home-task-choice-${item.id}`}
                onChoose={(option) => void sendAnswer(choiceAnswer(option))}
              />
            </div>
          ) : null}

          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
            {canClose ? (
              <TextAction
                onClick={() => void handleClose()}
                disabled={busy}
                data-testid={`home-task-close-${item.id}`}
                className="text-xs text-muted-foreground hover:text-foreground"
              >
                Close
              </TextAction>
            ) : null}
            {canRetry ? (
              <TextAction
                onClick={() => void handleRetry()}
                disabled={busy}
                data-testid={`home-task-again-${item.id}`}
                className="text-xs text-muted-foreground hover:text-foreground"
              >
                Again
              </TextAction>
            ) : null}
            {canReject ? (
              <TextAction
                onClick={() => setRejectOpen((open) => !open)}
                disabled={busy}
                data-testid={`home-task-not-it-${item.id}`}
                className={cn(
                  "text-xs transition-colors",
                  rejectOpen
                    ? "font-medium text-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                Not it
              </TextAction>
            ) : null}
            <TextAction
              onClick={() => props.onOpenConversation(botId)}
              data-testid={`home-task-how-${item.id}`}
              className="ms-auto text-xs text-muted-foreground hover:text-foreground"
            >
              How it was done
            </TextAction>
          </div>

          {rejectOpen ? (
            <form
              onSubmit={(event) => void submitReject(event)}
              className="mt-2 flex items-center gap-1.5"
              data-testid={`home-task-reject-form-${item.id}`}
            >
              <div className="flex h-8 min-w-0 flex-1 items-center rounded-lg border border-border bg-background focus-within:border-foreground/25">
                <input
                  value={rejectComment}
                  onChange={(event) => setRejectComment(event.target.value)}
                  placeholder="What should change? (optional)"
                  aria-label="What should change"
                  disabled={busy}
                  data-testid={`home-task-reject-input-${item.id}`}
                  className="h-full min-w-0 flex-1 bg-transparent px-2.5 text-xs text-foreground outline-none placeholder:text-muted-foreground/70"
                />
                <button
                  type="submit"
                  aria-label="Send correction"
                  disabled={busy}
                  data-testid={`home-task-reject-submit-${item.id}`}
                  className="mr-1 grid size-6 shrink-0 cursor-pointer place-items-center rounded-md bg-primary text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-60"
                >
                  <ArrowUpIcon className="size-3.5" />
                </button>
              </div>
            </form>
          ) : null}
        </div>
      </div>
    </li>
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
  const scheduleId = schedule?.id ?? item.how_it_worked.schedule_id ?? item.id.replace(/^sched:/, "");
  const enabled = schedule ? schedule.enabled : item.status !== "paused";
  const cadence = schedule?.label?.trim() || (schedule?.cron ? describeCron(schedule.cron) : item.status_text);
  const lastRun = schedule?.last_run_at ? formatRelativeTime(schedule.last_run_at) : null;
  const detailParts = [
    props.showBot ? item.bot.name : null,
    cadence,
    schedule?.timezone ? schedule.timezone : null,
    lastRun ? `Last ${lastRun}` : null,
    item.result_line || null,
  ].filter(Boolean);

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
        toastManager.add({ type: "success", title: `Paused "${item.wish}"` });
      } else {
        await actions.resumeSchedule.mutateAsync({ botId, scheduleId });
        toastManager.add({ type: "success", title: `Resumed "${item.wish}"` });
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
      toastManager.add({ type: "success", title: `Deleted "${item.wish}"` });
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
    <li className="py-2" data-testid={`home-schedule-${scheduleId}`}>
      <div className="flex items-start gap-2.5">
        {props.showBot ? (
          <span className="mt-0.5 shrink-0">
            <BotMonogram name={item.bot.name} bot={monogramBot} />
          </span>
        ) : null}
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <TextAction
              onClick={() => props.onOpenConversation(botId)}
              className="min-w-0 truncate text-left text-sm font-medium text-foreground hover:text-foreground/80"
            >
              {item.wish}
            </TextAction>
            <span className="shrink-0 text-xs text-muted-foreground">
              {enabled ? "On" : "Paused"}
            </span>
          </div>

          <p className="mt-0.5 truncate text-xs text-muted-foreground">{detailParts.join(" · ")}</p>

          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
            <TextAction
              onClick={() => void handleToggle()}
              disabled={busy}
              data-testid={`home-schedule-toggle-${scheduleId}`}
              className="gap-1 text-xs text-muted-foreground hover:text-foreground"
            >
              {enabled ? <PauseIcon className="size-3" /> : <PlayIcon className="size-3" />}
              <span>{enabled ? "Pause" : "Resume"}</span>
            </TextAction>
            <TextAction
              onClick={() => void handleRunNow()}
              disabled={busy}
              data-testid={`home-schedule-run-${scheduleId}`}
              className="gap-1 text-xs text-muted-foreground hover:text-foreground"
            >
              <RotateCwIcon className="size-3" />
              <span>Run now</span>
            </TextAction>
            <TextAction
              onClick={() => void handleDelete()}
              disabled={busy}
              data-testid={`home-schedule-delete-${scheduleId}`}
              className="gap-1 text-xs text-muted-foreground hover:text-destructive"
            >
              <Trash2Icon className="size-3" />
              <span>Delete</span>
            </TextAction>
            <TextAction
              onClick={() => props.onOpenConversation(botId)}
              data-testid={`home-schedule-how-${scheduleId}`}
              className="ms-auto text-xs text-muted-foreground hover:text-foreground"
            >
              How it was done
            </TextAction>
          </div>
        </div>
      </div>
    </li>
  );
}

/** Shared 4-group Tasks list used both on Home and inside a bot's right panel. */
export function HumanTasksList(props: {
  readonly botId?: string | undefined;
  readonly showBot?: boolean;
  readonly testId?: string;
}) {
  const navigate = useNavigate();
  const { data, bots } = useHumanTasks({ botId: props.botId });
  const [doneExpanded, setDoneExpanded] = useState(false);

  const botById = new Map(bots.map((bot) => [bot.id, bot] as const));
  const showBot = props.showBot ?? !props.botId;

  const totalCount =
    data.groups.needs_you.length +
    data.groups.in_progress.length +
    data.groups.recurring.length +
    data.groups.done_week.length;

  const openBot = (targetBotId: string) =>
    void navigate({ to: "/bots/$botId", params: { botId: targetBotId } });

  if (totalCount === 0) {
    return (
      <p className="py-1 text-sm text-muted-foreground" data-testid="home-tasks-empty">
        Nothing running right now
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-1" data-testid={props.testId ?? "home-tasks"}>
      {data.groups.needs_you.length > 0 ? (
        <div data-testid="home-tasks-group-needs-you">
          <GroupHeading count={data.groups.needs_you.length}>Needs you</GroupHeading>
          <ul className="divide-y divide-border/50">
            {data.groups.needs_you.map((item) => (
              <TaskItemRow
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

      {data.groups.in_progress.length > 0 ? (
        <div data-testid="home-tasks-group-in-progress">
          <GroupHeading count={data.groups.in_progress.length}>In progress</GroupHeading>
          <ul className="divide-y divide-border/50">
            {data.groups.in_progress.map((item) => (
              <TaskItemRow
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

      {data.groups.recurring.length > 0 ? (
        <div data-testid="home-tasks-group-recurring">
          <GroupHeading count={data.groups.recurring.length}>Recurring</GroupHeading>
          <ul className="divide-y divide-border/50">
            {data.groups.recurring.map((item) => (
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

      {data.groups.done_week.length > 0 ? (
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
              {data.groups.done_week.length}
            </span>
          </TextAction>
          {doneExpanded ? (
            <ul className="divide-y divide-border/50">
              {data.groups.done_week.map((item) => (
                <TaskItemRow
                  key={`${item.bot.id}:${item.id}`}
                  item={item}
                  botProfile={botById.get(item.bot.id)}
                  showBot={showBot}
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
    <section
      className="mt-5 border-t border-border/60 pt-4"
      data-testid="bot-panel-tasks-section"
    >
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
