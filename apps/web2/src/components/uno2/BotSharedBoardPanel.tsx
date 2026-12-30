/**
 * Tasks in the right panel: one place for everything the bots were asked.
 *
 * - `BotReviewPill`: the quiet way in from the bot's header (`2 working · 1 for you`).
 * - `BotSharedBoardPanel`: the list — Now (what matters first), Later (put aside,
 *   or said in a chat and never started) and Done — or one task's page
 *   (`TaskPage`): what was done, the result, Accept / Ask to fix / Later.
 *
 * It lies over the panel's tabs, so Back returns to what was open there. The
 * Ready shelf next to Tasks shows only with the `proactivity` flag on.
 *
 * @module components/uno2/BotSharedBoardPanel
 */
import { useNavigate, useParams } from "@tanstack/react-router";
import { ArrowLeftIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import { sortSchedulesForTasks } from "../../uno2/botSchedules.logic";
import {
  type BotReviewPanelTab,
  type TaskLocation,
  useBotReviewPanelStore,
} from "../../uno2/botReviewPanelStore";
import {
  findTaskGroup,
  focusHeaderPillState,
  singleGroup,
  type TaskAppGroup,
} from "../../uno2/taskApp.logic";
import { useBotDeliverables } from "../../uno2/useBotDeliverables";
import { DeliverablesShelfPanel } from "./DeliverablesShelfPanel";
import { TaskPage } from "./TaskPage";
import { LaterWordsRow, ScheduledTaskRow, TaskRow, TaskSection } from "./TaskRows";
import { StatusDot, TextAction } from "./uno2Layout";
import {
  type ScheduleEntry,
  type TaskAppData,
  tasksOfBot,
  useParkTask,
  useTaskApp,
} from "./useTaskApp";

/** Quiet header status pill across bots (`N working · M needs you · K ready`); disappears when quiet. */
export function BotReviewPill(props: {
  readonly now: readonly TaskAppGroup[];
  readonly extraReadyCount?: number;
  readonly reviewOpen: boolean;
  readonly onToggle: () => void;
}) {
  const pill = focusHeaderPillState(
    props.now,
    props.extraReadyCount ? { extraReadyCount: props.extraReadyCount } : undefined,
  );
  if (!pill.label) return null;
  return (
    <button
      type="button"
      onClick={props.onToggle}
      aria-pressed={props.reviewOpen}
      data-testid="bot-review-pill"
      data-tone={pill.tone}
      title={props.reviewOpen ? "Return to workspace" : "Open Review queue across all bots"}
      // ui-primitives-ok: quiet status pill in the Focus header
      className={cn(
        "no-drag ml-auto inline-flex h-7 max-w-full shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-xs tabular-nums transition-colors",
        props.reviewOpen
          ? "border-border bg-secondary font-medium text-foreground"
          : "border-border/70 bg-muted/40 text-muted-foreground hover:bg-muted hover:text-foreground",
      )}
    >
      <StatusDot tone={pill.tone === "attention" ? "attention" : "ok"} />
      <span className="truncate">{pill.label}</span>
    </button>
  );
}

const DONE_SHOWN = 30;

/** The list. Exported for tests: the data comes from outside. */
export function TaskListBody(props: {
  readonly data: TaskAppData;
  readonly hideBot?: boolean;
  readonly onOpenTask: (task: TaskLocation) => void;
  readonly onOpenSchedule?: (entry: ScheduleEntry) => void;
}) {
  const { sections, later, loading, failed, signInNeeded, laterFailed } = props.data;
  const scheduled = sortSchedulesForTasks(props.data.schedules ?? []);
  const rows = (groups: readonly TaskAppGroup[], closed = false) =>
    groups.map((group) => (
      <TaskRow
        key={`${group.bot.id}:${group.task.id}`}
        group={group}
        closed={closed}
        {...(props.hideBot ? { hideBot: true } : {})}
        onOpen={() => props.onOpenTask({ botId: group.bot.id, taskId: group.task.id })}
      />
    ));
  const laterCount = sections.later.length + later.length;
  const hasLower =
    scheduled.length > 0 || laterCount > 0 || laterFailed || sections.done.length > 0;
  return (
    <div
      className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-2 py-3"
      data-testid="task-list"
    >
      <section data-testid="tasks-now">
        <h4 className="px-2 pb-1 text-xs font-medium text-muted-foreground">Now</h4>
        {sections.now.length > 0 ? (
          <ul className="flex flex-col">{rows(sections.now)}</ul>
        ) : (
          <p className="px-2 py-1 text-[0.8125rem] text-muted-foreground" data-testid="tasks-empty">
            {signInNeeded
              ? "Sign in to Uno to see your tasks."
              : failed
                ? "Couldn't load the tasks. They're safe; this list will try again by itself."
                : loading
                  ? "Loading…"
                  : "Nothing needs you right now."}
          </p>
        )}
      </section>
      {hasLower ? (
        <div className="mt-3 flex flex-col gap-1 border-t border-border/60 pt-2">
          {scheduled.length > 0 ? (
            <TaskSection
              title="Scheduled"
              count={scheduled.length}
              testId="tasks-scheduled"
              defaultOpen
            >
              <ul className="flex flex-col">
                {scheduled.map((entry) => (
                  <ScheduledTaskRow
                    key={`${entry.bot.id}:${entry.schedule.id}`}
                    entry={entry}
                    {...(props.hideBot ? { hideBot: true } : {})}
                    onOpen={() => props.onOpenSchedule?.(entry)}
                  />
                ))}
              </ul>
            </TaskSection>
          ) : null}
          {laterCount > 0 ? (
            <TaskSection title="Later" count={laterCount} testId="tasks-later" defaultOpen>
              <ul className="flex flex-col">
                {rows(sections.later)}
                {later.map((entry) => (
                  <LaterWordsRow
                    key={`${entry.bot.id}:${entry.item.id}`}
                    entry={entry}
                    {...(props.hideBot ? { hideBot: true } : {})}
                  />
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
              <ul className="flex flex-col">{rows(sections.done.slice(0, DONE_SHOWN), true)}</ul>
            </TaskSection>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** The panel's top line: Tasks (and Ready, when it's on) and the way back. */
export function TaskPanelHeader(props: {
  readonly activeTab: BotReviewPanelTab;
  readonly deliverablesCount?: number;
  readonly onChangeTab?: (tab: BotReviewPanelTab) => void;
  readonly returnLabel?: string | undefined;
  readonly onClose: () => void;
}) {
  const tab = (id: BotReviewPanelTab, label: string, count?: number) => (
    <button
      type="button"
      role="tab"
      aria-selected={props.activeTab === id}
      data-testid={`right-panel-tab-${id}`}
      onClick={() => props.onChangeTab?.(id)}
      // ui-primitives-ok: the panel's own tab strip
      className={cn(
        "inline-flex h-7 items-center gap-1.5 rounded-lg px-2 text-[0.8125rem] transition-colors",
        props.onChangeTab && "cursor-pointer",
        props.activeTab === id
          ? "font-semibold text-foreground"
          : "text-muted-foreground hover:bg-muted/50 hover:text-foreground",
      )}
    >
      {label}
      {count ? (
        <span className="text-2xs font-normal tabular-nums text-muted-foreground">{count}</span>
      ) : null}
    </button>
  );
  return (
    <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/70 px-2 py-2.5 pe-4">
      <div className="flex min-w-0 items-center gap-1" role="tablist" aria-label="Tasks">
        {tab("review", "Tasks")}
        {props.onChangeTab ? tab("deliverables", "Ready", props.deliverablesCount) : null}
      </div>
      <TextAction
        onClick={props.onClose}
        data-testid="board-back"
        title={props.returnLabel ? `Back to ${props.returnLabel}` : "Back"}
      >
        <ArrowLeftIcon />
        Back
      </TextAction>
    </div>
  );
}

/** Tasks inside the right panel (`PreviewPane`), or beside the chat without one. */
export function BotSharedBoardPanel(props: {
  readonly returnLabel?: string | undefined;
  readonly onClose: () => void;
}) {
  const navigate = useNavigate();
  const data = useTaskApp();
  // In a bot's window the list is that bot's; a task opened by a link may be another's.
  const botId = useParams({ strict: false, select: (params) => params.botId ?? null });
  const location = useBotReviewPanelStore((s) => s.task);
  const showTask = useBotReviewPanelStore((s) => s.showTask);
  const activeTab = useBotReviewPanelStore((s) => s.tab);
  const setTab = useBotReviewPanelStore((s) => s.setTab);
  const park = useParkTask();
  const deliverablesData = useBotDeliverables({
    bots: data.bots,
    tasksByBot: data.tasksByBot,
  });

  const found = location ? findTaskGroup(data.groups, location.botId, location.taskId, data) : null;
  // A part of a parallel job opens as its own page; Back leads to the job.
  const part =
    location && found && found.parts.length > 0
      ? found.parts.find((task) => task.id === location.taskId)
      : undefined;
  const [insidePart, setInsidePart] = useState(false);
  const group = found && part && insidePart ? singleGroup(found.bot, part) : found;

  if (location && group) {
    const later = data.parked.has(group.task.id)
      ? "parked"
      : data.sections.later.includes(found!)
        ? "old"
        : null;
    return (
      <div
        className="flex h-full min-h-0 flex-col bg-background"
        data-testid="bot-shared-board-panel"
      >
        <TaskPage
          key={`${group.bot.id}:${group.task.id}`}
          group={group}
          backLabel={insidePart && part ? "All parts" : "Tasks"}
          later={later}
          onBack={() => (insidePart && part ? setInsidePart(false) : showTask(null))}
          onOpenPart={(taskId) => {
            setInsidePart(true);
            showTask({ botId: group.bot.id, taskId });
          }}
          onOpenChat={(botId) => {
            props.onClose();
            void navigate({ to: "/bots/$botId", params: { botId } });
          }}
          onPark={(next) => park(group, next)}
        />
      </div>
    );
  }

  const deliverables = activeTab === "deliverables";
  return (
    <div
      className="flex h-full min-h-0 flex-col bg-background"
      data-testid="bot-shared-board-panel"
    >
      <TaskPanelHeader
        activeTab={deliverables ? "deliverables" : "review"}
        deliverablesCount={deliverablesData.unreviewedCount}
        onChangeTab={setTab}
        returnLabel={props.returnLabel}
        onClose={props.onClose}
      />
      {deliverables ? (
        <DeliverablesShelfPanel currentBotId={botId} onCloseOverlay={props.onClose} />
      ) : (
        <>
          {location && !data.loading ? (
            <p className="px-4 pt-3 text-[0.8125rem] text-muted-foreground">
              This task isn't in the list any more.
            </p>
          ) : null}
          <TaskListBody
            data={tasksOfBot(data, botId)}
            hideBot={botId !== null}
            onOpenTask={(task) => {
              setInsidePart(false);
              showTask(task);
            }}
            onOpenSchedule={(entry) => {
              void navigate({
                to: "/bots/$botId/settings",
                params: { botId: entry.bot.id },
                search: { tab: "schedules" },
              });
            }}
          />
        </>
      )}
    </div>
  );
}
