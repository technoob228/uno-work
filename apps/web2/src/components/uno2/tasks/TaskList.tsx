/**
 * The list in a bot's Tasks tab: what needs the person first, one row for one
 * thing to do however many tasks wait for it, then the work by its directions.
 * What waits its time or was put aside is folded below. What is over has a
 * filter of its own, which says when something needs the person meanwhile.
 *
 * @module components/uno2/tasks/TaskList
 */
import { ChevronRightIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import type { TaskLocation } from "../../../uno2/botReviewPanelStore";
import { sortSchedulesForTasks } from "../../../uno2/botSchedules.logic";
import type { TaskAppGroup } from "../../../uno2/taskApp.logic";
import { needRows, rowsInSight, streamSummary, workStreams } from "../../../uno2/taskBoard.logic";
import type { TaskArtifact } from "../../../uno2/taskWork.logic";
import type { BotTask } from "../../../uno2/types";
import { LaterWordsRow, ScheduledTaskRow, TaskRow, TaskSection } from "../TaskRows";
import { StatusDot, TextAction } from "../uno2Layout";
import type { ScheduleEntry, TaskAppData } from "../useTaskApp";
import { MoreRows, useFirstRows } from "./MoreRows";
import { NeedList } from "./NeedList";
import type { TaskFilter } from "./taskFilter";
import { TaskFilterRow } from "./TaskFilterRow";

/** What is over comes in steps of this many. */
const QUIET_STEP = 30;

function Heading(props: { readonly children: ReactNode; readonly aside?: string }) {
  return (
    <div className="flex min-w-0 items-baseline justify-between gap-3 px-2 pb-1">
      {/* A long name gives way first, but never whole: it says what the numbers are about. */}
      <h4 className="min-w-24 truncate text-xs font-medium text-foreground">{props.children}</h4>
      {props.aside ? (
        <span className="max-w-[70%] shrink-0 truncate text-2xs text-muted-foreground tabular-nums">
          {props.aside}
        </span>
      ) : null}
    </div>
  );
}

const keyOf = (group: TaskAppGroup) => `${group.bot.id}:${group.task.id}`;

/** Under the words of the rows above, past their marks. */
const UNDER_WORDS = "ms-11.5";

/** The rows of one direction; a long one shows the first of them. */
function DirectionRows(props: {
  readonly rows: readonly TaskAppGroup[];
  readonly children: (group: TaskAppGroup) => ReactNode;
}) {
  const { seen, ...more } = useFirstRows(props.rows, rowsInSight);
  return (
    <div className="flex flex-col">
      <ul className="flex flex-col">{seen.map(props.children)}</ul>
      <MoreRows {...more} className={UNDER_WORDS} />
    </div>
  );
}

/** What is over or put aside: there may be hundreds. */
function QuietRows(props: {
  readonly rows: readonly TaskAppGroup[];
  readonly onOpen: (group: TaskAppGroup) => void;
}) {
  const [shown, setShown] = useState(QUIET_STEP);
  const { rows } = props;
  return (
    <div className="flex flex-col">
      <ul className="flex flex-col">
        {rows.slice(0, shown).map((group) => (
          <TaskRow
            key={keyOf(group)}
            group={group}
            closed
            hideBot
            onOpen={() => props.onOpen(group)}
          />
        ))}
      </ul>
      <MoreRows
        hidden={rows.length - shown}
        onShow={() => setShown((count) => count + QUIET_STEP)}
        className={UNDER_WORDS}
      />
    </div>
  );
}

/** Said when a filter has nothing to show. */
const NOTHING: Readonly<Record<TaskFilter, string>> = {
  active: "Nothing is going on. Ask for something, and the work shows up here.",
  all: "No tasks yet. Ask for something, and the work shows up here.",
  done: "Nothing is finished yet.",
};

export function TaskList(props: {
  readonly data: TaskAppData;
  readonly filter: TaskFilter;
  readonly onFilter: (filter: TaskFilter) => void;
  readonly onOpenTask: (task: TaskLocation) => void;
  readonly onOpenArtifact: (task: BotTask, artifact: TaskArtifact) => void;
  readonly onOpenSchedule: (entry: ScheduleEntry) => void;
}) {
  const { sections, later, loading, failed, signInNeeded, laterFailed } = props.data;
  const { filter } = props;
  const onlyDone = filter === "done";
  const needs = needRows(sections.now);
  // What waits for the person is above, once: it isn't said again in its direction.
  const streams = workStreams(sections.now)
    .map((stream) => ({
      ...stream,
      rows: stream.groups.filter(({ outcome }) => outcome.state !== "waiting"),
    }))
    .filter(({ rows }) => rows.length > 0);
  const scheduled = sortSchedulesForTasks(props.data.schedules ?? []);
  const laterCount = sections.later.length + later.length;
  const lower = !onlyDone && (scheduled.length > 0 || laterCount > 0 || laterFailed);
  const done = filter === "active" ? [] : sections.done;
  const counts = {
    active: sections.now.length,
    all: sections.now.length + sections.later.length + sections.done.length,
    done: sections.done.length,
  };
  const empty = done.length === 0 && (onlyDone || (needs.length === 0 && streams.length === 0));

  const open = ({ bot, task }: TaskAppGroup) =>
    props.onOpenTask({ botId: bot.id, taskId: task.id });

  return (
    <>
      <TaskFilterRow filter={filter} counts={counts} onChange={props.onFilter} />
      <div
      // Another filter is another list: from its top.
      key={filter}
      className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-3 pt-3 pb-4"
      data-testid="task-list"
    >
      <div className="mx-auto flex max-w-2xl flex-col gap-5">
        {onlyDone && needs.length > 0 ? (
          <TextAction
            onClick={() => props.onFilter("active")}
            data-testid="tasks-needs-elsewhere"
            className="self-start px-2 text-foreground"
          >
            <StatusDot tone="attention" />
            {needs.length} {needs.length === 1 ? "thing needs" : "things need"} you
            <ChevronRightIcon />
          </TextAction>
        ) : null}

        {!onlyDone && needs.length > 0 ? (
          <section data-testid="tasks-needs-you">
            <Heading>Needs you</Heading>
            <NeedList rows={needs} place="list" onOpenTask={props.onOpenTask} />
          </section>
        ) : null}

        {(onlyDone ? [] : streams).map(({ id, title, groups, rows }) => (
          <section key={id || "other"} data-testid={`tasks-stream-${id || "other"}`}>
            {/* Nothing has a direction: a heading over all of it would say nothing. */}
            {title !== null || streams.length > 1 ? (
              <Heading aside={streamSummary(groups)}>{title ?? "Other"}</Heading>
            ) : null}
            <DirectionRows rows={rows}>
              {(group) => (
                <TaskRow
                  key={keyOf(group)}
                  group={group}
                  hideBot
                  onOpen={() => open(group)}
                  onOpenArtifact={props.onOpenArtifact}
                />
              )}
            </DirectionRows>
          </section>
        ))}

        {empty ? (
          <p
            className="px-2 pt-1 text-[0.8125rem] leading-relaxed text-muted-foreground"
            data-testid="tasks-empty"
          >
            {signInNeeded
              ? "Sign in to Uno to see your tasks."
              : failed
                ? "Couldn't load the tasks. They're safe; this list will try again by itself."
                : loading
                  ? "Loading…"
                  : NOTHING[filter]}
          </p>
        ) : null}

        {lower ? (
          <div className="flex flex-col gap-0.5 border-t border-border/60 pt-2">
            {scheduled.length > 0 ? (
              <TaskSection title="Scheduled" count={scheduled.length} testId="tasks-scheduled">
                <ul className="flex flex-col">
                  {scheduled.map((entry) => (
                    <ScheduledTaskRow
                      key={`${entry.bot.id}:${entry.schedule.id}`}
                      entry={entry}
                      hideBot
                      onOpen={() => props.onOpenSchedule(entry)}
                    />
                  ))}
                </ul>
              </TaskSection>
            ) : null}
            {laterCount > 0 ? (
              <TaskSection title="Later" count={laterCount} testId="tasks-later">
                <QuietRows rows={sections.later} onOpen={open} />
                <ul className="flex flex-col">
                  {later.map((entry) => (
                    <LaterWordsRow key={`${entry.bot.id}:${entry.item.id}`} entry={entry} hideBot />
                  ))}
                </ul>
              </TaskSection>
            ) : null}
            {laterFailed ? (
              <p className="px-2 py-1 text-xs text-muted-foreground">
                Part of Later didn't load. Nothing is lost.
              </p>
            ) : null}
          </div>
        ) : null}

        {done.length > 0 ? (
          <section data-testid="tasks-done">
            {onlyDone ? null : <Heading>Done</Heading>}
            <QuietRows rows={done} onOpen={open} />
          </section>
        ) : null}
      </div>
      </div>
    </>
  );
}
