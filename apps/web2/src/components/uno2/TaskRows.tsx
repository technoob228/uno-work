/**
 * The rows of a task list, the same on Home, in the panel's start page and in
 * Tasks: a short name, what came out of it, where it stands. A click opens the
 * task's page.
 *
 * @module components/uno2/TaskRows
 */
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { cn } from "../../lib/utils";
import { formatRelativeTime } from "../../uno2/botSchedules.logic";
import { plainHumanTaskLine } from "../../uno2/humanTasksApi";
import { groupLabel, outcomeTone, shortTitle, type TaskAppGroup } from "../../uno2/taskApp.logic";
import { FeedbackBox } from "./FeedbackBox";
import { BotMonogram, QuietButton, StatusDot, TextAction } from "./uno2Layout";
import { type LaterEntry, useLaterEntryActions } from "./useTaskApp";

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
  const line = plainHumanTaskLine(outcome.text ?? undefined);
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
            <span className="block truncate text-[0.8125rem] leading-snug font-medium text-foreground">
              {title}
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
