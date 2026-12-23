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
  EllipsisIcon,
  ExternalLinkIcon,
  MessageSquareIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  RotateCwIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { type FormEvent, useState } from "react";

import { humanTaskQueuePosition } from "../../uno2/botBursts.logic";
import { botErrorText } from "../../uno2/botErrorText";
import { describeCron, formatRelativeTime } from "../../uno2/botSchedules.logic";
import {
  filterHumanTaskLinks,
  plainHumanTaskLine,
  sanitizeHumanTaskText,
  synthesizeHumanTasks,
  useHumanTaskActions,
  useHumanTasks,
} from "../../uno2/humanTasksApi";
import { useBurstActions } from "../../uno2/sharedBoardApi";
import type { BotProfile, BotSchedule, BotTask, HumanTaskItem } from "../../uno2/types";
import { type BotSchedulesGroup, useBotInboxMutations } from "../../uno2/useUno2Data";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { toastManager } from "../ui/toast";
import { BotBurstRowCard, QueuePositionTag } from "./BotBurstCard";
import { ChoiceOptions, choiceAnswer } from "./BotCards";
import { BotMonogram, TextAction } from "./uno2Layout";
import { requestNewTaskHint } from "../../uno2/newTaskHint";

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

function TaskItemRow(props: {
  readonly item: HumanTaskItem;
  readonly botProfile?: BotProfile | undefined;
  readonly showBot: boolean;
  readonly onOpenConversation: (botId: string, taskId?: string) => void;
}) {
  const { item } = props;
  const { answer } = useBotInboxMutations();
  const actions = useHumanTaskActions();
  const { closeOrCancelBurst } = useBurstActions();
  const [picked, setPicked] = useState<string | null>(null);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectComment, setRejectComment] = useState("");
  const [hiddenLocally, setHiddenLocally] = useState(false);

  if (hiddenLocally) return null;

  const botId = item.how_it_worked.bot_id || item.bot.id;
  if (item.burst) {
    const burst = item.burst;
    const handleBurstClose = async (mode: "close" | "cancel") => {
      if (closeOrCancelBurst.isPending) return;
      setHiddenLocally(true);
      try {
        await closeOrCancelBurst.mutateAsync({
          botId,
          burstId: burst.id,
          mode,
          fallbackTaskIds: item.how_it_worked.task_id ? [item.how_it_worked.task_id] : undefined,
        });
      } catch (error) {
        setHiddenLocally(false);
        toastManager.add({
          type: "error",
          title: mode === "cancel" ? "Couldn't stop burst" : "Couldn't close burst",
          description: errorMessage(error),
        });
      }
    };
    return (
      <li className="group/row" data-testid={`home-task-${item.id}`}>
        <BotBurstRowCard
          botId={botId}
          botName={item.bot.name}
          botEmoji={item.bot.emoji}
          botProfile={props.botProfile}
          burst={burst}
          summary={plainHumanTaskLine(item.result_line)}
          showBot={props.showBot}
          busy={closeOrCancelBurst.isPending}
          onOpenConversation={props.onOpenConversation}
          onCloseOrCancel={(mode) => void handleBurstClose(mode)}
        />
      </li>
    );
  }

  const taskId = item.how_it_worked.task_id ?? item.id;
  const queuePosition = humanTaskQueuePosition(item);
  const needsYou = item.group === "needs_you" || item.status === "waiting_user";
  const failed = item.status === "failed";
  const isActive = item.group === "in_progress" || needsYou;
  const options =
    needsYou && item.needs_from_user?.options && item.needs_from_user.options.length > 0
      ? item.needs_from_user.options
      : null;

  const cleanResultLine = plainHumanTaskLine(item.result_line);
  const cleanResultLinks = filterHumanTaskLinks(item.result_links);
  const cleanQuestion = plainHumanTaskLine(item.needs_from_user?.question);

  const detailLine = needsYou
    ? cleanQuestion || cleanResultLine || (props.showBot ? item.bot.name : "")
    : [props.showBot ? item.bot.name : null, cleanResultLine || null].filter(Boolean).join(" · ");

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
    <li className="group/row py-2" data-testid={`home-task-${item.id}`}>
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
              {sanitizeHumanTaskText(item.wish) ?? item.wish}
            </TextAction>
            <div className="flex shrink-0 items-center gap-1.5">
              {queuePosition ? <QueuePositionTag position={queuePosition} /> : null}
              {failed ? <span className="text-xs text-destructive">Failed</span> : null}
              <Menu>
                <MenuTrigger
                  render={
                    <button
                      type="button"
                      disabled={busy}
                      aria-label={`Actions for ${item.wish}`}
                      data-testid={`home-task-menu-${item.id}`}
                      className="grid size-6 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground opacity-70 outline-hidden transition-colors hover:bg-muted hover:text-foreground hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring data-[popup-open]:bg-muted data-[popup-open]:opacity-100"
                    />
                  }
                >
                  <EllipsisIcon className="size-3.5" />
                </MenuTrigger>
                <MenuPopup align="end" className="w-44">
                  <MenuItem
                    onClick={() => props.onOpenConversation(botId, taskId)}
                    data-testid={`home-task-how-${item.id}`}
                  >
                    <MessageSquareIcon />
                    How it was done
                  </MenuItem>
                  {canRetry ? (
                    <MenuItem
                      onClick={() => void handleRetry()}
                      data-testid={`home-task-again-${item.id}`}
                    >
                      <RotateCwIcon />
                      Again
                    </MenuItem>
                  ) : null}
                  {canReject ? (
                    <MenuItem
                      onClick={() => setRejectOpen((open) => !open)}
                      data-testid={`home-task-not-it-${item.id}`}
                    >
                      <MessageSquareIcon />
                      Not it…
                    </MenuItem>
                  ) : null}
                  {canClose ? (
                    <>
                      <MenuSeparator />
                      <MenuItem
                        onClick={() => void handleClose()}
                        data-testid={`home-task-close-${item.id}`}
                      >
                        <XIcon />
                        Close
                      </MenuItem>
                    </>
                  ) : null}
                </MenuPopup>
              </Menu>
            </div>
          </div>

          {detailLine ? (
            <p className="mt-0.5 truncate text-xs text-muted-foreground">{detailLine}</p>
          ) : null}

          {cleanResultLinks && cleanResultLinks.length > 0 ? (
            <div className="mt-1 flex flex-wrap items-center gap-2">
              {cleanResultLinks.slice(0, 2).map((url) => (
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

  const openBot = (targetBotId: string, targetTaskId?: string) =>
    void navigate({
      to: "/bots/$botId",
      params: { botId: targetBotId },
      ...(targetTaskId ? { search: { task: targetTaskId } } : {}),
    });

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
