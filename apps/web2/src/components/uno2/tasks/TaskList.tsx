/**
 * The unified calm Review list in a bot's Tasks tab:
 *   1. Needs you (Allow / Answer / Later, owner vs team origin)
 *   2. Ready to review (Accept + 5s Undo, Not quite → Fix this / Re-do)
 *   3. In work (borderless rows with quiet hover/focus Steer & Stop)
 *   4. Results (compact Deliverables shelf preview → one-click panel preview)
 *   5. Project chats (automatic Mac & cloud chats matched to projects)
 *   6. Scheduled / Later / Done (quiet folded sections)
 *
 * Includes a subtle hover/focus list-freeze guard so background polls never yank
 * cards out from under the person's pointer while they are reading or acting.
 *
 * @module components/uno2/tasks/TaskList
 */
import { ChevronRightIcon, RefreshCwIcon } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";

import type { TaskLocation } from "../../../uno2/botReviewPanelStore";
import { sortSchedulesForTasks } from "../../../uno2/botSchedules.logic";
import type { DeliverableItem } from "../../../uno2/proactive/proactiveContract";
import type { TaskAppGroup } from "../../../uno2/taskApp.logic";
import { needRows, rowsInSight, streamSummary, workStreams } from "../../../uno2/taskBoard.logic";
import type { TaskArtifact } from "../../../uno2/taskWork.logic";
import type { BotProjectChat, BotProjectChatComputerStatus, BotTask } from "../../../uno2/types";
import { LaterWordsRow, ScheduledTaskRow, TaskRow, TaskSection } from "../TaskRows";
import { StatusDot, TextAction } from "../uno2Layout";
import type { ScheduleEntry, TaskAppData } from "../useTaskApp";
import { InWorkRow } from "./InWorkRow";
import { MoreRows, useFirstRows } from "./MoreRows";
import { NeedList } from "./NeedList";
import { ProjectChatsSection } from "./ProjectChatsSection";
import { ReadyReviewCard } from "./ReadyReviewCard";
import { ResultsShelfPreview } from "./ResultsShelfPreview";
import type { TaskFilter } from "./taskFilter";
import { TaskFilterRow } from "./TaskFilterRow";

/** What is over comes in steps of this many. */
const QUIET_STEP = 30;

function Heading(props: { readonly children: ReactNode; readonly aside?: string }) {
  return (
    <div className="flex min-w-0 items-baseline justify-between gap-3 px-2 pb-1.5">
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
  readonly hideBot: boolean;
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
            hideBot={props.hideBot}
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

/**
 * Keeps the order of active cards calm while the pointer or keyboard focus is
 * inside the list: newly arrived background items wait quietly behind a
 * `N new` notice until the person clicks it or moves away. Removals and live
 * updates to visible cards still flow immediately.
 */
function useFrozenActiveOrder(
  liveNow: readonly TaskAppGroup[],
  scopeKey: string,
): {
  readonly displayed: readonly TaskAppGroup[];
  readonly pendingNewCount: number;
  readonly onEnter: () => void;
  readonly onLeave: () => void;
  readonly onFocusIn: () => void;
  readonly onFocusOut: (stillInside: boolean) => void;
  readonly applyPending: () => void;
} {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [frozenKeys, setFrozenKeys] = useState<readonly string[] | null>(null);
  const interacting = hovered || focused;

  // Switching scope (This bot <-> All bots) or filter always resets the frozen snapshot immediately.
  useEffect(() => {
    setFrozenKeys(null);
  }, [scopeKey]);

  const freezeIfNeeded = () => {
    setFrozenKeys((prev) => prev ?? liveNow.map(keyOf));
  };

  const onEnter = () => {
    setHovered(true);
    freezeIfNeeded();
  };
  const onLeave = () => {
    setHovered(false);
    if (!focused) setFrozenKeys(null);
  };
  const onFocusIn = () => {
    setFocused(true);
    freezeIfNeeded();
  };
  const onFocusOut = (stillInside: boolean) => {
    if (stillInside) return;
    setFocused(false);
    if (!hovered) setFrozenKeys(null);
  };

  const { displayed, pendingNewCount } = useMemo(() => {
    if (!interacting || frozenKeys === null) {
      return { displayed: liveNow, pendingNewCount: 0 };
    }
    const byKey = new Map(liveNow.map((group) => [keyOf(group), group] as const));
    const ordered: TaskAppGroup[] = [];
    const seen = new Set<string>();
    for (const key of frozenKeys) {
      const group = byKey.get(key);
      if (group) {
        ordered.push(group);
        seen.add(key);
      }
    }
    const pending = liveNow.filter((group) => !seen.has(keyOf(group))).length;
    return { displayed: ordered, pendingNewCount: pending };
  }, [frozenKeys, interacting, liveNow]);

  const applyPending = () => setFrozenKeys(liveNow.map(keyOf));
  return { displayed, pendingNewCount, onEnter, onLeave, onFocusIn, onFocusOut, applyPending };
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
  /** True when showing tasks across all bots together. */
  readonly showBot?: boolean;
  /** True when clicking a team origin opens Talks in this panel. */
  readonly canOpenTalks?: boolean;
  /** Deliverables to preview in the compact Results shelf. */
  readonly deliverables?: readonly DeliverableItem[];
  /** Automatic Mac & cloud project chats linked to the bot's projects. */
  readonly projectChats?: readonly BotProjectChat[];
  readonly projectChatComputers?: readonly BotProjectChatComputerStatus[];
  readonly projectChatsStale?: boolean;
  readonly projectChatsRefreshing?: boolean;
  readonly onRefreshProjectChats?: (() => void) | undefined;
  readonly onFilter: (filter: TaskFilter) => void;
  readonly onOpenTask: (task: TaskLocation) => void;
  readonly onOpenArtifact: (task: BotTask, artifact: TaskArtifact) => void;
  readonly onOpenSchedule: (entry: ScheduleEntry) => void;
  readonly onParkTask?: ((group: TaskAppGroup, parked: boolean) => void) | undefined;
  readonly onOpenDeliverable?: ((item: DeliverableItem) => void) | undefined;
  readonly onViewAllDeliverables?: (() => void) | undefined;
}) {
  const { sections, later, loading, failed, signInNeeded, laterFailed } = props.data;
  const { filter } = props;
  const showBot = props.showBot ?? false;
  const hideBot = !showBot;
  const canOpenTalks = props.canOpenTalks ?? true;
  const onlyDone = filter === "done";

  const scopeKey = `${showBot ? "all" : "bot"}:${filter}:${props.data.bots.map((b) => b.id).join(",")}`;
  const {
    displayed: nowGroups,
    pendingNewCount,
    onEnter,
    onLeave,
    onFocusIn,
    onFocusOut,
    applyPending,
  } = useFrozenActiveOrder(sections.now, scopeKey);

  const needs = needRows(nowGroups);
  const readyGroups = nowGroups.filter(({ outcome }) => outcome.state === "ready");
  const workingGroups = nowGroups.filter(({ outcome }) => outcome.state === "working");
  const failedGroups = nowGroups.filter(({ outcome }) => outcome.state === "failed");

  const workingStreams = workStreams(workingGroups);
  const scheduled = sortSchedulesForTasks(props.data.schedules ?? []);
  const laterCount = sections.later.length + later.length;
  const lower = !onlyDone && (scheduled.length > 0 || laterCount > 0 || laterFailed);
  const done = filter === "active" ? [] : sections.done;
  const deliverables = props.deliverables ?? [];
  const projectChats = props.projectChats ?? [];
  const projectChatComputers = props.projectChatComputers ?? [];
  const hasUnreachedChatComputer = projectChatComputers.some(
    (comp) => comp.state === "offline" || comp.state === "timeout",
  );
  const counts = {
    active: sections.now.length,
    all: sections.now.length + sections.later.length + sections.done.length,
    done: sections.done.length,
  };
  const hasAuxiliary =
    !onlyDone &&
    (deliverables.length > 0 || projectChats.length > 0 || hasUnreachedChatComputer);
  const empty =
    done.length === 0 &&
    !hasAuxiliary &&
    (onlyDone ||
      (needs.length === 0 &&
        readyGroups.length === 0 &&
        workingGroups.length === 0 &&
        failedGroups.length === 0));

  const open = ({ bot, task }: TaskAppGroup) =>
    props.onOpenTask({ botId: bot.id, taskId: task.id });

  return (
    <>
      <TaskFilterRow filter={filter} counts={counts} onChange={props.onFilter} />
      <div
        // Another filter is another list: from its top.
        key={filter}
        onPointerEnter={onEnter}
        onPointerLeave={onLeave}
        onFocusCapture={onFocusIn}
        onBlurCapture={(event) => {
          const next = event.relatedTarget;
          onFocusOut(next instanceof Node && event.currentTarget.contains(next));
        }}
        className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-3 pt-3 pb-4"
        data-testid="task-list"
      >
        <div className="mx-auto flex max-w-2xl flex-col gap-5">
          {!onlyDone && pendingNewCount > 0 ? (
            <div className="flex justify-center">
              <TextAction
                onClick={applyPending}
                data-testid="tasks-pending-updates"
                className="rounded-full border border-border bg-card px-2.5 py-1 text-foreground shadow-xs"
              >
                <RefreshCwIcon />
                {pendingNewCount} new {pendingNewCount === 1 ? "update" : "updates"}
              </TextAction>
            </div>
          ) : null}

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
              <Heading aside={`${needs.length}`}>Needs you</Heading>
              <NeedList
                rows={needs}
                place="list"
                showBot={showBot}
                canOpenTalks={canOpenTalks}
                onSkip={props.onParkTask ? (group) => props.onParkTask!(group, true) : undefined}
                onOpenTask={props.onOpenTask}
              />
            </section>
          ) : null}

          {!onlyDone && readyGroups.length > 0 ? (
            <section data-testid="tasks-ready-review">
              <Heading aside={`${readyGroups.length}`}>Ready to review</Heading>
              <ul className="flex flex-col gap-2">
                {readyGroups.map((group, index) => (
                  <ReadyReviewCard
                    key={keyOf(group)}
                    group={group}
                    showBot={showBot}
                    isFirstPrimary={needs.length === 0 && index === 0}
                    canOpenTalks={canOpenTalks}
                    onOpen={() => open(group)}
                    onOpenArtifact={props.onOpenArtifact}
                  />
                ))}
              </ul>
            </section>
          ) : null}

          {!onlyDone && workingGroups.length > 0 ? (
            workingStreams.length > 1 ? (
              workingStreams.map(({ id, title, groups }) => (
                <section key={id || "other"} data-testid={`tasks-stream-${id || "other"}`}>
                  <Heading aside={streamSummary(groups)}>{title ?? "In work"}</Heading>
                  <DirectionRows rows={groups}>
                    {(group) => (
                      <InWorkRow
                        key={keyOf(group)}
                        group={group}
                        showBot={showBot}
                        canOpenTalks={canOpenTalks}
                        onOpen={() => open(group)}
                        onOpenArtifact={props.onOpenArtifact}
                      />
                    )}
                  </DirectionRows>
                </section>
              ))
            ) : (
              <section data-testid="tasks-in-work">
                <Heading aside={streamSummary(workingGroups)}>
                  {workingStreams[0]?.title ?? "In work"}
                </Heading>
                <DirectionRows rows={workingGroups}>
                  {(group) => (
                    <InWorkRow
                      key={keyOf(group)}
                      group={group}
                      showBot={showBot}
                      canOpenTalks={canOpenTalks}
                      onOpen={() => open(group)}
                      onOpenArtifact={props.onOpenArtifact}
                    />
                  )}
                </DirectionRows>
              </section>
            )
          ) : null}

          {!onlyDone && failedGroups.length > 0 ? (
            <section data-testid="tasks-failed">
              <Heading aside={`${failedGroups.length}`}>Didn&apos;t finish</Heading>
              <DirectionRows rows={failedGroups}>
                {(group) => (
                  <TaskRow
                    key={keyOf(group)}
                    group={group}
                    hideBot={hideBot}
                    onOpen={() => open(group)}
                    onOpenArtifact={props.onOpenArtifact}
                  />
                )}
              </DirectionRows>
            </section>
          ) : null}

          {!onlyDone && deliverables.length > 0 && props.onOpenDeliverable && props.onViewAllDeliverables ? (
            <ResultsShelfPreview
              items={deliverables}
              showBot={showBot}
              onOpenItem={props.onOpenDeliverable}
              onViewAll={props.onViewAllDeliverables}
            />
          ) : null}

          {!onlyDone && (projectChats.length > 0 || hasUnreachedChatComputer) ? (
            <ProjectChatsSection
              chats={projectChats}
              computers={projectChatComputers}
              stale={props.projectChatsStale}
              isRefreshing={props.projectChatsRefreshing}
              onRefresh={props.onRefreshProjectChats}
            />
          ) : null}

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
                        hideBot={hideBot}
                        onOpen={() => props.onOpenSchedule(entry)}
                      />
                    ))}
                  </ul>
                </TaskSection>
              ) : null}
              {laterCount > 0 ? (
                <TaskSection title="Later" count={laterCount} testId="tasks-later">
                  <QuietRows rows={sections.later} hideBot={hideBot} onOpen={open} />
                  <ul className="flex flex-col">
                    {later.map((entry) => (
                      <LaterWordsRow
                        key={`${entry.bot.id}:${entry.item.id}`}
                        entry={entry}
                        hideBot={hideBot}
                      />
                    ))}
                  </ul>
                </TaskSection>
              ) : null}
              {laterFailed ? (
                <p className="px-2 py-1 text-xs text-muted-foreground">
                  Part of Later didn&apos;t load. Nothing is lost.
                </p>
              ) : null}
            </div>
          ) : null}

          {done.length > 0 ? (
            <section data-testid="tasks-done">
              {onlyDone ? null : <Heading>Done</Heading>}
              <QuietRows rows={done} hideBot={hideBot} onOpen={open} />
            </section>
          ) : null}
        </div>
      </div>
    </>
  );
}
