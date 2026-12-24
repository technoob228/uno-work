/**
 * The rows of a task list, the same on Home, in the panel's start page and in
 * Tasks: a short name, what came out of it, where it stands. A click opens the
 * task's page.
 *
 * @module components/uno2/TaskRows
 */
import {
  ChevronDownIcon,
  ChevronRightIcon,
  EllipsisIcon,
  PanelRightIcon,
  PauseIcon,
  PlayIcon,
  RotateCwIcon,
  Trash2Icon,
} from "lucide-react";
import { type ReactNode, useState } from "react";

import { cn } from "../../lib/utils";
import { formatRelativeTime, scheduleSubtitle } from "../../uno2/botSchedules.logic";
import { plainHumanTaskLine } from "../../uno2/humanTasksApi";
import { groupLabel, outcomeTone, shortTitle, type TaskAppGroup } from "../../uno2/taskApp.logic";
import { useBotScheduleMutations } from "../../uno2/useUno2Data";
import { activeModelOf, taskHeadline } from "../../uno2/workPanel.logic";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { toastManager } from "../ui/toast";
import { FeedbackBox } from "./FeedbackBox";
import { BotMonogram, QuietButton, StatusDot, TextAction } from "./uno2Layout";
import { attempt, type LaterEntry, type ScheduleEntry, useLaterEntryActions } from "./useTaskApp";

const ROW_CLASS =
  "flex w-full min-w-0 cursor-pointer items-start gap-2.5 rounded-lg px-2 py-2 text-left transition-colors hover:bg-muted/60";

export function TaskRow(props: {
  readonly group: TaskAppGroup;
  readonly closed?: boolean;
  /** The only bot around: its picture on every row says nothing. */
  readonly hideBot?: boolean;
  readonly onOpen: () => void;
  /** At the end of the row: its menu. */
  readonly aside?: ReactNode;
  /** Under the row: the ways to answer a question. */
  readonly children?: ReactNode;
}) {
  const { bot, task, title, outcome, updatedMs } = props.group;
  const line = taskHeadline(props.group) ?? plainHumanTaskLine(outcome.text ?? undefined);
  const runningModel = activeModelOf(task);
  return (
    <li className="min-w-0">
      <div className="flex min-w-0 items-start gap-1">
        <button
          type="button"
          onClick={props.onOpen}
          data-testid={`task-row-${task.id}`}
          data-state={outcome.state}
          // ui-primitives-ok: a list row
          className={ROW_CLASS}
        >
          {props.hideBot ? null : <BotMonogram name={bot.name} bot={bot} className="mt-px" />}
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-center justify-between gap-2">
              <span className="truncate text-[0.8125rem] leading-snug font-medium text-foreground">
                {title}
              </span>
              {runningModel ? (
                <span className="shrink-0 rounded-md border border-border/70 bg-muted/40 px-1.5 py-px text-[10.5px] font-medium text-muted-foreground">
                  {runningModel}
                </span>
              ) : null}
            </span>
            {line && !props.closed ? (
              <span className="mt-0.5 line-clamp-2 text-xs leading-relaxed break-words text-muted-foreground">
                {line}
              </span>
            ) : null}
            <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
              <StatusDot tone={outcomeTone(outcome)} />
              <span className="truncate">
                {groupLabel(props.group, props.closed ?? false)} ·{" "}
                {formatRelativeTime(new Date(updatedMs).toISOString())}
              </span>
            </span>
          </span>
        </button>
        {props.aside}
      </div>
      {props.children ? (
        <div className={cn("pe-2 pb-2", props.hideBot ? "ps-2" : "ps-9")}>{props.children}</div>
      ) : null}
    </li>
  );
}

/** Words from a chat that no task picked up: start them, answer, or let them go. */
export function LaterWordsRow(props: { readonly entry: LaterEntry; readonly hideBot?: boolean }) {
  const { bot, item } = props.entry;
  const [open, setOpen] = useState(false);
  const { busy, start, drop } = useLaterEntryActions(props.entry);
  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        data-testid={`later-row-${item.id}`}
        // ui-primitives-ok: a list row
        className={ROW_CLASS}
      >
        {props.hideBot ? null : <BotMonogram name={bot.name} bot={bot} className="mt-px" />}
        <span className="min-w-0 flex-1">
          <span
            className={cn(
              "block text-[0.8125rem] leading-snug break-words text-foreground",
              open ? "whitespace-pre-line" : "truncate font-medium",
            )}
          >
            {open ? item.text : shortTitle(item.text)}
          </span>
          <span className="mt-0.5 block text-xs text-muted-foreground">
            You said this, nobody started it
            {item.at ? ` · ${formatRelativeTime(item.at)}` : ""}
          </span>
        </span>
      </button>
      {open ? (
        <div className={cn("flex flex-col gap-2 pe-2 pb-2", props.hideBot ? "ps-2" : "ps-9")}>
          <div className="flex items-center gap-2">
            <QuietButton
              disabled={busy}
              onClick={() => void start()}
              data-testid={`later-start-${item.id}`}
            >
              {busy ? "Sending…" : "Start now"}
            </QuietButton>
            <TextAction
              disabled={busy}
              onClick={() => void drop()}
              data-testid={`later-drop-${item.id}`}
              className="px-1.5 text-[0.8125rem]"
            >
              Not needed
            </TextAction>
          </div>
          <FeedbackBox
            placeholder="Say what to do with it…"
            busy={busy}
            onSend={async (words) => ((await start(words)) ? "sent" : "failed")}
          />
        </div>
      ) : null}
    </li>
  );
}

/** One upcoming reminder or recurring bot schedule, styled like a TaskRow. */
export function ScheduledTaskRow(props: {
  readonly entry: ScheduleEntry;
  readonly hideBot?: boolean;
  readonly onOpen: () => void;
}) {
  const { bot, schedule } = props.entry;
  const { update, remove, runNow } = useBotScheduleMutations(bot.id);
  const [deleted, setDeleted] = useState(false);
  if (deleted) return null;

  const busy = update.isPending || remove.isPending || runNow.isPending;
  const detail = scheduleSubtitle(schedule);

  const toggle = async () => {
    if (busy) return;
    await attempt(schedule.enabled ? "Couldn't pause" : "Couldn't resume", () =>
      update.mutateAsync({
        botId: bot.id,
        scheduleId: schedule.id,
        patch: { enabled: !schedule.enabled },
      }),
    );
  };

  const runSchedule = async () => {
    if (busy) return;
    const ok = await attempt("Couldn't run now", () =>
      runNow.mutateAsync({ botId: bot.id, scheduleId: schedule.id }),
    );
    if (ok) toastManager.add({ type: "success", title: `Running "${schedule.name}" now` });
  };

  const removeSchedule = async () => {
    if (busy) return;
    setDeleted(true);
    const ok = await attempt("Couldn't delete", () =>
      remove.mutateAsync({ botId: bot.id, scheduleId: schedule.id }),
    );
    if (!ok) setDeleted(false);
  };

  return (
    <li className="min-w-0" data-testid={`schedule-task-row-${schedule.id}`}>
      <div className="flex min-w-0 items-start gap-1">
        <button
          type="button"
          onClick={props.onOpen}
          // ui-primitives-ok: a list row
          className={ROW_CLASS}
        >
          {props.hideBot ? null : <BotMonogram name={bot.name} bot={bot} className="mt-px" />}
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[0.8125rem] leading-snug font-medium text-foreground">
              {schedule.name}
            </span>
            {detail ? (
              <span className="mt-0.5 flex min-w-0 items-start gap-1.5 text-xs leading-snug text-muted-foreground">
                <span className="mt-[5px] inline-flex shrink-0">
                  <StatusDot tone={schedule.enabled ? "ok" : "off"} />
                </span>
                <span className="min-w-0 flex-1 break-words">{detail}</span>
              </span>
            ) : null}
          </span>
        </button>
        <Menu>
          <MenuTrigger
            aria-label={`Actions for ${schedule.name}`}
            disabled={busy}
            data-testid={`schedule-task-menu-${schedule.id}`}
            className="mt-1.5 grid size-6 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground opacity-70 outline-hidden transition-colors hover:bg-muted hover:text-foreground hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring data-[popup-open]:bg-muted data-[popup-open]:opacity-100"
          >
            <EllipsisIcon className="size-3.5" />
          </MenuTrigger>
          <MenuPopup align="end" className="w-40">
            <MenuItem onClick={props.onOpen} data-testid={`schedule-task-open-${schedule.id}`}>
              <PanelRightIcon />
              Open
            </MenuItem>
            <MenuItem
              onClick={() => void runSchedule()}
              data-testid={`schedule-task-run-${schedule.id}`}
            >
              <RotateCwIcon />
              Run now
            </MenuItem>
            <MenuItem
              onClick={() => void toggle()}
              data-testid={`schedule-task-toggle-${schedule.id}`}
            >
              {schedule.enabled ? <PauseIcon /> : <PlayIcon />}
              {schedule.enabled ? "Pause" : "Resume"}
            </MenuItem>
            <MenuSeparator />
            <MenuItem
              variant="destructive"
              onClick={() => void removeSchedule()}
              data-testid={`schedule-task-delete-${schedule.id}`}
            >
              <Trash2Icon />
              Delete
            </MenuItem>
          </MenuPopup>
        </Menu>
      </div>
    </li>
  );
}

/** A named part of the list that folds. */
export function TaskSection(props: {
  readonly title: string;
  readonly count: number;
  readonly testId: string;
  readonly defaultOpen?: boolean;
  readonly children: ReactNode;
}) {
  const [open, setOpen] = useState(props.defaultOpen ?? false);
  const Chevron = open ? ChevronDownIcon : ChevronRightIcon;
  return (
    <section data-testid={props.testId}>
      <TextAction
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        data-testid={`${props.testId}-toggle`}
        className="w-full px-2 py-1.5"
      >
        <Chevron />
        {props.title}
        <span className="font-normal tabular-nums">{props.count}</span>
      </TextAction>
      {open ? props.children : null}
    </section>
  );
}
