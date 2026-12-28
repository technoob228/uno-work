/**
 * The rows of a task list, the same on Home and in a bot's Tasks: whose work it
 * is, a short name, what goes on or came out of it, and what it made, one press
 * away. The row itself opens the task's card.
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
import { OriginWords } from "./talks/TaskOrigin";
import { formatRelativeTime, scheduleSubtitle } from "../../uno2/botSchedules.logic";
import { groupLabel, shortTitle, type TaskAppGroup } from "../../uno2/taskApp.logic";
import {
  artifactsOf,
  makerOf,
  rowLine,
  rowMakers,
  rowModel,
  workMark,
} from "../../uno2/taskBoard.logic";
import type { TaskArtifact } from "../../uno2/taskWork.logic";
import type { BotTask } from "../../uno2/types";
import { useBotScheduleMutations } from "../../uno2/useUno2Data";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { toastManager } from "../ui/toast";
import { FeedbackBox } from "./FeedbackBox";
import { ArtifactChips } from "./tasks/ArtifactList";
import { ModelMark, WorkDot } from "./tasks/ModelMark";
import { BotMonogram, QuietButton, StatusDot, TextAction } from "./uno2Layout";
import { attempt, type LaterEntry, type ScheduleEntry, useLaterEntryActions } from "./useTaskApp";

const ROW_CLASS =
  "flex w-full min-w-0 cursor-pointer items-start gap-2.5 rounded-lg px-2 py-2 text-left transition-colors hover:bg-muted/60";

/** Whose work it is: the bot's face where there are several bots, else the model's mark. */
function RowMark(props: { readonly group: TaskAppGroup; readonly hideBot: boolean }) {
  const { group } = props;
  const mark = workMark(group);
  if (props.hideBot) return <ModelMark makers={rowMakers(group)} mark={mark} />;
  return (
    <span className="relative inline-flex shrink-0">
      <BotMonogram name={group.bot.name} bot={group.bot} size="md" />
      <WorkDot
        mark={mark}
        className="absolute -right-0.5 -bottom-0.5 size-2.5 border-2 border-background"
      />
    </span>
  );
}

/** At the end of the row: who works on it now, or why there is nothing to look at. */
function rowEnd(group: TaskAppGroup, closed: boolean): string | null {
  if (closed) return formatRelativeTime(new Date(group.updatedMs).toISOString());
  switch (group.outcome.state) {
    case "working":
      return rowModel(group)?.name ?? null;
    case "ready":
    case "answered":
      return null;
    default:
      return groupLabel(group, false);
  }
}

export function TaskRow(props: {
  readonly group: TaskAppGroup;
  readonly closed?: boolean;
  /** The only bot around: its picture on every row says nothing. */
  readonly hideBot?: boolean;
  readonly onOpen: () => void;
  /** Opens a thing the task made; without it the row only names the outcome. */
  readonly onOpenArtifact?: ((task: BotTask, artifact: TaskArtifact) => void) | undefined;
  /** At the end of the row: its menu. */
  readonly aside?: ReactNode;
}) {
  const { group, closed = false } = props;
  const { task, title, outcome } = group;
  const line = closed ? null : rowLine(group);
  const end = rowEnd(group, closed);
  const artifacts = !closed && props.onOpenArtifact ? artifactsOf(group) : [];
  return (
    <li className="min-w-0">
      <div className="flex min-w-0 items-start gap-1">
        <button
          type="button"
          onClick={props.onOpen}
          data-testid={`task-row-${task.id}`}
          data-state={outcome.state}
          // ui-primitives-ok: a list row
          className={cn(ROW_CLASS, !line && !task.origin && "items-center")}
        >
          <RowMark group={group} hideBot={props.hideBot ?? false} />
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-baseline gap-2">
              <span className="min-w-0 flex-1 truncate text-[0.8125rem] leading-snug font-medium text-foreground">
                {title}
              </span>
              {/* The dot says it with its colour. */}
              <span className="sr-only">{groupLabel(group, closed)}</span>
              {end ? (
                <span
                  className="max-w-[45%] shrink-0 truncate text-xs text-muted-foreground"
                  data-testid="task-row-end"
                >
                  {end}
                </span>
              ) : null}
            </span>
            <OriginWords origin={task.origin} />
            {line ? (
              <span className="mt-0.5 line-clamp-2 text-xs leading-relaxed break-words text-muted-foreground">
                {line}
              </span>
            ) : null}
          </span>
        </button>
        {props.aside}
      </div>
      {artifacts.length > 0 ? (
        // Under the words of the row: past its mark.
        <div className="-mt-0.5 ps-11.5 pe-2 pb-2.5">
          <ArtifactChips
            artifacts={artifacts}
            onOpen={(artifact) => props.onOpenArtifact?.(makerOf(group, artifact), artifact)}
            onMore={props.onOpen}
          />
        </div>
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
