/**
 * The list in a bot's Tasks tab: what needs the person first, one row for one
 * thing to do however many tasks wait for it, then the work by its directions.
 * What waits its time, was put aside or is over is folded below.
 *
 * @module components/uno2/tasks/TaskList
 */
import type { ReactNode } from "react";

import type { TaskLocation } from "../../../uno2/botReviewPanelStore";
import { sortSchedulesForTasks } from "../../../uno2/botSchedules.logic";
import type { TaskAppGroup } from "../../../uno2/taskApp.logic";
import { needRows, streamSummary, workStreams } from "../../../uno2/taskBoard.logic";
import type { TaskArtifact } from "../../../uno2/taskWork.logic";
import type { BotTask } from "../../../uno2/types";
import { LaterWordsRow, ScheduledTaskRow, TaskRow, TaskSection } from "../TaskRows";
import type { ScheduleEntry, TaskAppData } from "../useTaskApp";
import { NeedBlock } from "./NeedBlock";

const DONE_SHOWN = 30;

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

export function TaskList(props: {
  readonly data: TaskAppData;
  readonly onOpenTask: (task: TaskLocation) => void;
  readonly onOpenArtifact: (task: BotTask, artifact: TaskArtifact) => void;
  readonly onOpenSchedule: (entry: ScheduleEntry) => void;
}) {
  const { sections, later, loading, failed, signInNeeded, laterFailed } = props.data;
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
  const lower = scheduled.length > 0 || laterCount > 0 || laterFailed || sections.done.length > 0;

  const open = ({ bot, task }: TaskAppGroup) =>
    props.onOpenTask({ botId: bot.id, taskId: task.id });
  const quietRows = (groups: readonly TaskAppGroup[]) =>
    groups.map((group) => (
      <TaskRow key={keyOf(group)} group={group} closed hideBot onOpen={() => open(group)} />
    ));

  return (
    <div
      className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-3 pt-3 pb-4"
      data-testid="task-list"
    >
      <div className="mx-auto flex max-w-2xl flex-col gap-5">
        {needs.length > 0 ? (
          <section data-testid="tasks-needs-you">
            <Heading>Needs you</Heading>
            <ul className="overflow-hidden rounded-xl border border-border bg-card [&>*+*]:border-t [&>*+*]:border-border/70">
              {needs.map((row) => (
                <li key={row.key} className="min-w-0">
                  <NeedBlock
                    row={row}
                    place="list"
                    onOpenTask={(task) => props.onOpenTask({ botId: row.bot.id, taskId: task.id })}
                  />
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {streams.map(({ id, title, groups, rows }) => (
          <section key={id || "other"} data-testid={`tasks-stream-${id || "other"}`}>
            {/* Nothing has a direction: a heading over all of it would say nothing. */}
            {title !== null || streams.length > 1 ? (
              <Heading aside={streamSummary(groups)}>{title ?? "Other"}</Heading>
            ) : null}
            <ul className="flex flex-col">
              {rows.map((group) => (
                <TaskRow
                  key={keyOf(group)}
                  group={group}
                  hideBot
                  onOpen={() => open(group)}
                  onOpenArtifact={props.onOpenArtifact}
                />
              ))}
            </ul>
          </section>
        ))}

        {needs.length === 0 && streams.length === 0 ? (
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
                  : "Nothing is going on. Ask for something in the chat, and the work shows up here."}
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
                <ul className="flex flex-col">
                  {quietRows(sections.later)}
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
            {sections.done.length > 0 ? (
              <TaskSection title="Done" count={sections.done.length} testId="tasks-done">
                <ul className="flex flex-col">{quietRows(sections.done.slice(0, DONE_SHOWN))}</ul>
              </TaskSection>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
