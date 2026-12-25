/**
 * Tasks in a bot's right panel, the tab it opens with: what needs the person
 * first (one line and one button per need, however many tasks stand on it),
 * then the work grouped by direction, with the model at work and what was made
 * one click away. Words to the bot go from the box below.
 *
 * @module components/uno2/BotWorkPanelTasks
 */
import { useNavigate } from "@tanstack/react-router";
import {
  ArrowUpRightIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  FileTextIcon,
  GitPullRequestIcon,
  GlobeIcon,
  LayersIcon,
  PlusIcon,
  WifiOffIcon,
} from "lucide-react";
import { useMemo, useState } from "react";

import { cn } from "../../lib/utils";
import { sortSchedulesForTasks } from "../../uno2/botSchedules.logic";
import { useBotReviewPanelStore } from "../../uno2/botReviewPanelStore";
import { useBotWorkPanelStore } from "../../uno2/botWorkPanelStore";
import {
  findTaskGroup,
  singleGroup,
  summarizeWorkCounts,
  type TaskAppGroup,
  taskOutcome,
  taskTitle,
} from "../../uno2/taskApp.logic";
import {
  activeModelOf,
  formatRunDuration,
  groupActiveModel,
  groupByWorkstream,
  groupNeed,
  groupNeedsYou,
  latestModelOf,
  type NeedsYouCluster,
  resolveDeliverables,
  resolveTaskReport,
  taskHeadline,
  type WorkstreamSection,
  workTaskStatusLabel,
} from "../../uno2/workPanel.logic";
import { focusBotComposer } from "./HomeBotTasksWidget";
import { NeedsYouActions } from "./NeedsYouActions";
import { PanelComposer } from "./PanelComposer";
import { TaskPage } from "./TaskPage";
import { LaterWordsRow, ScheduledTaskRow, TaskSection } from "./TaskRows";
import { StatusDot, TextAction, UNO2_SECTION_BODY_CLASS } from "./uno2Layout";
import { useOpenWorkArtifact } from "./useOpenWorkArtifact";
import { tasksOfBot, useParkTask, useTaskApp } from "./useTaskApp";

type FilterMode = "active" | "all" | "done";
/** `itself`: that very part of a parallel job, not the job around it. */
type OpenTask = (botId: string, taskId: string, how?: { readonly itself: boolean }) => void;

function NeedsYouRow(props: {
  readonly cluster: NeedsYouCluster;
  readonly onOpenTask: OpenTask;
}) {
  const { needsYou, bot, tasks, count } = props.cluster;
  const [expanded, setExpanded] = useState(false);
  const first = tasks[0]!;

  return (
    <div data-testid={`needs-you-cluster-${needsYou.id}`} className="flex flex-col gap-2.5 p-3.5">
      <div className="flex items-start gap-2.5">
        <span className="mt-[3px] grid size-3.5 shrink-0 place-items-center">
          <span aria-hidden className="size-2 rounded-full bg-warning" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <p className="text-[0.8125rem] leading-snug font-medium break-words text-foreground">
              {needsYou.text}
            </p>
            {count > 1 ? (
              <button
                type="button"
                aria-expanded={expanded}
                data-testid={`needs-you-count-${needsYou.id}`}
                onClick={() => setExpanded((value) => !value)}
                className="inline-flex cursor-pointer items-center gap-0.5 rounded-md border border-border bg-muted/60 px-1.5 py-0.5 text-2xs font-medium tabular-nums text-muted-foreground transition-colors hover:text-foreground"
              >
                <span>{count} tasks</span>
                {expanded ? (
                  <ChevronDownIcon className="size-3" />
                ) : (
                  <ChevronRightIcon className="size-3" />
                )}
              </button>
            ) : null}
          </div>
          {needsYou.detail ? (
            <p className="mt-1 text-xs leading-relaxed break-words text-muted-foreground">
              {needsYou.detail}
            </p>
          ) : null}
          {expanded && count > 1 ? (
            <ul className="mt-2 flex flex-col gap-1 text-xs">
              {tasks.map((task) => (
                <li key={task.id}>
                  <button
                    type="button"
                    onClick={() => props.onOpenTask(bot.id, task.id, { itself: true })}
                    className="block max-w-full cursor-pointer truncate text-left text-muted-foreground transition-colors hover:text-foreground"
                  >
                    {taskTitle(task)}
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </div>
      <div className="pl-6">
        <NeedsYouActions
          bot={bot}
          task={first}
          need={needsYou}
          onOpen={() => props.onOpenTask(bot.id, first.id, { itself: true })}
        />
      </div>
    </div>
  );
}

function WorkTaskRow(props: {
  readonly group: TaskAppGroup;
  readonly onOpenTask: OpenTask;
}) {
  const { group } = props;
  const { bot, task, title, parts } = group;
  const { openDeliverable, openTaskReport } = useOpenWorkArtifact();
  const [workersOpen, setWorkersOpen] = useState(false);

  const statusInfo = workTaskStatusLabel(group);
  const runningModel = groupActiveModel(group);
  const isBlockedOnNeed = groupNeed(group) !== null;
  // Show bordered model pill for actively running tasks; finished/waiting tasks stay visually quiet.
  const quietModel = !runningModel && !isBlockedOnNeed ? latestModelOf(task) : null;
  const headline = taskHeadline(group);
  const deliverables = useMemo(() => resolveDeliverables(group), [group]);
  const hasReport = Boolean(resolveTaskReport(task.report) || task.report);
  const isBurst = parts.length > 0;
  const burstDone = isBurst ? parts.filter((p) => p.status === "done").length : 0;

  return (
    <li className="min-w-0" data-testid={`work-task-row-${task.id}`}>
      <div className="px-3 py-2.5 transition-colors hover:bg-muted/40">
        <div className="flex min-w-0 items-start gap-2.5">
          {/* One 14x14 box in every state, so the titles stay in line */}
          <span className="mt-[3px] grid size-3.5 shrink-0 place-items-center">
            {statusInfo.tone === "waiting" ? (
              <ClockIcon className="size-3 text-muted-foreground" />
            ) : statusInfo.tone === "working" ? (
              <span
                aria-hidden
                className="size-2 rounded-full bg-emerald-500 animate-pulse"
              />
            ) : (
              <span
                aria-hidden
                className={cn(
                  "size-2 rounded-full",
                  statusInfo.tone === "done"
                    ? "bg-success"
                    : statusInfo.tone === "needs_you" || statusInfo.tone === "failed"
                      ? "bg-warning"
                      : "bg-muted-foreground/40",
                )}
              />
            )}
          </span>

          {/* Main clickable area */}
          <button
            type="button"
            data-testid={`task-row-${task.id}`}
            onClick={() => props.onOpenTask(bot.id, task.id)}
            className="min-w-0 flex-1 cursor-pointer text-left"
          >
            <div className="flex min-w-0 items-center justify-between gap-2">
              <span className="truncate text-[0.8125rem] font-medium leading-snug text-foreground">
                {title}
              </span>
              {runningModel ? (
                <span
                  data-testid={`task-row-model-${task.id}`}
                  className="shrink-0 rounded-md border border-border bg-background px-1.5 py-px text-2xs font-medium text-foreground"
                >
                  {runningModel}
                </span>
              ) : quietModel ? (
                <span
                  data-testid={`task-row-model-${task.id}`}
                  className="shrink-0 text-2xs text-muted-foreground/80"
                >
                  {quietModel}
                </span>
              ) : null}
            </div>

            {headline ? (
              <p className="mt-0.5 line-clamp-1 text-xs leading-relaxed text-muted-foreground">
                {headline}
              </p>
            ) : null}
          </button>
        </div>

        {/* Reports and results one click away, or the parts of a parallel job */}
        {hasReport || deliverables.length > 0 || isBurst ? (
          <div className="mt-2 flex flex-wrap items-center gap-1.5 pl-6">
            {isBurst ? (
              <button
                type="button"
                aria-expanded={workersOpen}
                data-testid={`burst-toggle-${task.id}`}
                onClick={() => setWorkersOpen((v) => !v)}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-border/80 bg-muted/40 px-2 py-0.5 text-2xs font-medium text-foreground/85 transition-colors hover:bg-muted"
              >
                <LayersIcon className="size-3 text-muted-foreground" />
                <span className="tabular-nums">
                  {burstDone}/{parts.length} workers
                </span>
                {workersOpen ? (
                  <ChevronDownIcon className="size-3 text-muted-foreground" />
                ) : (
                  <ChevronRightIcon className="size-3 text-muted-foreground" />
                )}
              </button>
            ) : null}

            {hasReport ? (
              <button
                type="button"
                data-testid={`row-report-chip-${task.id}`}
                onClick={() => void openTaskReport(bot.id, task)}
                className="inline-flex max-w-[160px] cursor-pointer items-center gap-1 rounded-md border border-border/80 bg-background px-2 py-0.5 text-2xs font-medium text-foreground/90 transition-colors hover:bg-muted"
              >
                <FileTextIcon className="size-3 shrink-0 text-muted-foreground" />
                <span className="truncate">Report</span>
              </button>
            ) : null}

            {deliverables.slice(0, 2).map((item) => (
              <button
                key={item.id}
                type="button"
                data-testid={`row-deliverable-chip-${item.id}`}
                onClick={() => void openDeliverable(bot.id, task, item)}
                className="inline-flex max-w-[175px] cursor-pointer items-center gap-1 rounded-md border border-border/80 bg-background px-2 py-0.5 text-2xs text-foreground/85 transition-colors hover:bg-muted"
              >
                {item.kind === "pr" ? (
                  <GitPullRequestIcon className="size-3 shrink-0 text-muted-foreground" />
                ) : item.kind === "site" ? (
                  <GlobeIcon className="size-3 shrink-0 text-muted-foreground" />
                ) : (
                  <FileTextIcon className="size-3 shrink-0 text-muted-foreground" />
                )}
                <span className="truncate">{item.title}</span>
                {item.external ? (
                  <ArrowUpRightIcon className="size-2.5 shrink-0 text-muted-foreground" />
                ) : null}
              </button>
            ))}

            {deliverables.length > 2 ? (
              <button
                type="button"
                onClick={() => props.onOpenTask(bot.id, task.id)}
                className="cursor-pointer px-1 text-2xs text-muted-foreground hover:text-foreground"
              >
                +{deliverables.length - 2} more
              </button>
            ) : null}
          </div>
        ) : null}

        {/* The parts of a parallel job, unfolded in place */}
        {isBurst && workersOpen ? (
          <ul
            data-testid={`burst-workers-${task.id}`}
            className="mt-2 ml-6 overflow-hidden rounded-lg border border-border/80 bg-muted/20 divide-y divide-border/50"
          >
            {parts.map((part) => {
              const out = taskOutcome(part);
              const run = part.runs?.at(-1);
              const m = activeModelOf(part) ?? latestModelOf(part);
              const dur = run ? formatRunDuration(run.started_at, run.ended_at) : null;
              const tone =
                part.status === "running" || out.state === "ready" || out.state === "answered"
                  ? "ok"
                  : part.status === "waiting_user" || out.state === "failed"
                    ? "attention"
                    : "off";
              return (
                <li key={part.id}>
                  <button
                    type="button"
                    onClick={() => props.onOpenTask(bot.id, part.id, { itself: true })}
                    className="flex w-full min-w-0 cursor-pointer items-center gap-2 px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-muted/50"
                  >
                    <StatusDot tone={tone} />
                    <span className="min-w-0 flex-1 truncate text-foreground/90">
                      {run?.part || taskTitle(part)}
                    </span>
                    {m ? (
                      <span className="shrink-0 text-2xs text-muted-foreground">{m}</span>
                    ) : null}
                    {dur ? (
                      <span className="shrink-0 tabular-nums text-2xs text-muted-foreground">
                        {dur}
                      </span>
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ul>
        ) : null}
      </div>
    </li>
  );
}

function WorkstreamBlock(props: {
  readonly section: WorkstreamSection;
  readonly onOpenTask: OpenTask;
}) {
  const { section } = props;
  const [collapsed, setCollapsed] = useState(false);
  const Chevron = collapsed ? ChevronRightIcon : ChevronDownIcon;

  const metaParts = [
    section.runningCount > 0 ? `${section.runningCount} working` : null,
    section.needsYouCount > 0 ? `${section.needsYouCount} needs you` : null,
    section.waitingCount > 0 ? `${section.waitingCount} waiting` : null,
    section.readyCount > 0 ? `${section.readyCount} ready` : null,
  ].filter(Boolean);

  return (
    <section
      data-testid={`workstream-${section.id}`}
      className="flex flex-col gap-1.5"
    >
      <button
        type="button"
        aria-expanded={!collapsed}
        onClick={() => setCollapsed((v) => !v)}
        className="flex w-full cursor-pointer items-center justify-between gap-2 px-1 py-0.5 text-left"
      >
        <span className="flex min-w-0 items-center gap-1 text-2xs font-semibold tracking-wider text-muted-foreground uppercase">
          <Chevron className="size-3.5 shrink-0" />
          <span className="truncate">{section.title}</span>
          <span className="font-normal tabular-nums text-muted-foreground/75">
            {section.groups.length}
          </span>
        </span>
        {metaParts.length > 0 ? (
          <span className="shrink-0 text-2xs tabular-nums text-muted-foreground">
            {metaParts.slice(0, 2).join(" · ")}
          </span>
        ) : null}
      </button>

      {!collapsed ? (
        <ul className={UNO2_SECTION_BODY_CLASS}>
          {section.groups.map((group) => (
            <WorkTaskRow
              key={`${group.bot.id}:${group.task.id}`}
              group={group}
              onOpenTask={props.onOpenTask}
            />
          ))}
        </ul>
      ) : null}
    </section>
  );
}

export function BotWorkPanelTasks(props: { readonly botId: string }) {
  const { botId } = props;
  const navigate = useNavigate();
  const allData = useTaskApp();
  const data = useMemo(() => tasksOfBot(allData, botId), [allData, botId]);
  const bot = useMemo(
    () => allData.bots.find((b) => b.id === botId) ?? null,
    [allData.bots, botId],
  );
  const reviewTask = useBotReviewPanelStore((s) => s.task);
  const showReviewTask = useBotReviewPanelStore((s) => s.showTask);
  const storedTask = useBotWorkPanelStore((s) => s.selectedTaskByBot[botId] ?? null);
  const setStoredTask = useBotWorkPanelStore((s) => s.setSelectedTask);
  const park = useParkTask();

  const [filter, setFilter] = useState<FilterMode>("active");
  const [insidePart, setInsidePart] = useState(false);

  const selectedTask =
    reviewTask && reviewTask.botId === botId ? reviewTask : storedTask;

  const selectTask = (loc: { readonly botId: string; readonly taskId: string } | null) => {
    setStoredTask(botId, loc);
    showReviewTask(loc);
  };

  const openTask: OpenTask = (taskBotId, taskId, how) => {
    setInsidePart(how?.itself === true);
    selectTask({ botId: taskBotId, taskId });
  };

  const botTaskLocation =
    selectedTask && selectedTask.botId === botId ? selectedTask : null;
  const found = botTaskLocation
    ? findTaskGroup(allData.groups, botTaskLocation.botId, botTaskLocation.taskId, allData)
    : null;
  const part =
    botTaskLocation && found && found.parts.length > 0
      ? found.parts.find((t) => t.id === botTaskLocation.taskId)
      : undefined;
  const openedGroup = found && part && insidePart ? singleGroup(found.bot, part) : found;

  const needsYouClusters = useMemo(() => groupNeedsYou(data.groups), [data.groups]);

  const activeGroups = useMemo(
    () =>
      data.groups.filter((g) => {
        if (g.task.closed_at) return false;
        if (groupNeed(g)) return true;
        if (g.task.waiting) return true;
        if (workTaskStatusLabel(g).tone === "working") return true;
        if (g.task.status === "running" || g.task.status === "queued") return true;
        return g.outcome.state === "ready" || g.outcome.state === "failed";
      }),
    [data.groups],
  );

  const doneGroups = useMemo(
    () => data.groups.filter((g) => !activeGroups.includes(g)),
    [activeGroups, data.groups],
  );

  const visibleGroups =
    filter === "active"
      ? activeGroups.length > 0
        ? activeGroups
        : data.groups
      : filter === "done"
        ? doneGroups
        : data.groups;

  const workstreams = useMemo(() => groupByWorkstream(visibleGroups), [visibleGroups]);

  // Active models running right now across all tasks of this bot
  const liveModels = useMemo(() => {
    const models = new Set<string>();
    for (const g of data.groups) {
      const m = activeModelOf(g.task);
      if (m) models.add(m);
      for (const p of g.parts) {
        const pm = activeModelOf(p);
        if (pm) models.add(pm);
      }
    }
    return [...models];
  }, [data.groups]);

  const workCounts = useMemo(() => summarizeWorkCounts(data.groups), [data.groups]);
  const runningCount = workCounts.working;

  const scheduled = useMemo(() => sortSchedulesForTasks(data.schedules ?? []), [data.schedules]);

  if (botTaskLocation && openedGroup) {
    const later = allData.parked.has(openedGroup.task.id)
      ? "parked"
      : allData.sections.later.includes(found!)
        ? "old"
        : null;
    return (
      <TaskPage
        key={`${openedGroup.bot.id}:${openedGroup.task.id}`}
        group={openedGroup}
        backLabel={insidePart && part ? "All workers" : "Tasks"}
        later={later}
        onBack={() => (insidePart && part ? setInsidePart(false) : selectTask(null))}
        onOpenPart={(taskId) => {
          setInsidePart(true);
          selectTask({ botId: openedGroup.bot.id, taskId });
        }}
        onOpenChat={(id) => {
          void navigate({ to: "/bots/$botId", params: { botId: id } });
        }}
        onPark={(next) => park(openedGroup, next)}
      />
    );
  }

  return (
    <div
      data-testid="bot-work-panel-tasks"
      className="flex h-full min-h-0 flex-col bg-background"
    >
      {/* Compact single-row filter header: never wraps awkwardly on narrow panels */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/70 px-3.5 py-2">
        <div
          className="inline-flex min-w-0 items-center rounded-lg border border-border/80 bg-muted/40 p-0.5 text-2xs"
          role="tablist"
          aria-label="Task filter"
        >
          {(
            [
              ["active", `Active${activeGroups.length ? ` ${activeGroups.length}` : ""}`],
              ["all", `All${data.groups.length ? ` ${data.groups.length}` : ""}`],
              ["done", `Done${doneGroups.length ? ` ${doneGroups.length}` : ""}`],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={filter === id}
              data-testid={`tasks-filter-${id}`}
              onClick={() => setFilter(id)}
              className={cn(
                "cursor-pointer whitespace-nowrap rounded-md px-2 py-0.5 font-medium tabular-nums transition-colors",
                filter === id
                  ? "bg-background text-foreground shadow-2xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {label}
            </button>
          ))}
        </div>

        <TextAction
          onClick={() => focusBotComposer()}
          data-testid="work-panel-new-task"
          className="shrink-0 gap-1 text-xs"
        >
          <PlusIcon className="size-3.5" />
          <span>Task</span>
        </TextAction>
      </div>

      {/* What works right now, and on which models */}
      {runningCount > 0 && liveModels.length > 0 ? (
        <div
          data-testid="orchestrator-live-models"
          className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 bg-muted/25 px-3.5 py-1.5 text-2xs text-muted-foreground"
        >
          <span className="inline-flex min-w-0 items-center gap-1.5">
            <span className="size-1.5 shrink-0 rounded-full bg-emerald-500 animate-pulse" />
            <span className="shrink-0 font-medium text-foreground/85 tabular-nums">
              {runningCount} working
            </span>
            <span className="truncate">· {liveModels.join(", ")}</span>
          </span>
        </div>
      ) : null}

      {/* Scrollable body */}
      <div
        data-testid="task-list"
        className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-3.5 py-3.5"
      >
        <div className="flex flex-col gap-4">
          {/* Needs you block: ONLY shown when non-empty, deduplicated by needs_you.id */}
          {needsYouClusters.length > 0 ? (
            <section
              aria-label="Needs you"
              data-testid="work-panel-needs-you"
              className="flex flex-col gap-1.5"
            >
              <div className="flex items-center justify-between px-1">
                <span className="text-2xs font-semibold tracking-wider text-muted-foreground uppercase">
                  Needs you
                </span>
                <span className="text-2xs tabular-nums text-muted-foreground">
                  {needsYouClusters.length}
                </span>
              </div>
              <div className={UNO2_SECTION_BODY_CLASS}>
                {needsYouClusters.map((cluster) => (
                  <NeedsYouRow key={cluster.id} cluster={cluster} onOpenTask={openTask} />
                ))}
              </div>
            </section>
          ) : null}

          {/* Workstream-grouped tasks */}
          {data.failed && data.groups.length === 0 ? (
            <div
              data-testid="tasks-offline"
              className="flex items-start gap-2.5 rounded-xl border border-border bg-card px-3.5 py-3 text-xs text-muted-foreground"
            >
              <WifiOffIcon className="mt-0.5 size-4 shrink-0" />
              <div>
                <p className="font-medium text-foreground">Connection paused</p>
                <p className="mt-0.5">
                  Couldn't load tasks right now. Your work is safe and will refresh automatically.
                </p>
              </div>
            </div>
          ) : workstreams.length > 0 ? (
            workstreams.map((section) => (
              <WorkstreamBlock key={section.id} section={section} onOpenTask={openTask} />
            ))
          ) : (
            <div
              data-testid="tasks-empty"
              className="rounded-xl border border-dashed border-border/80 px-4 py-6 text-center"
            >
              <p className="text-[0.8125rem] font-medium text-foreground">
                {data.signInNeeded
                  ? "Sign in to see tasks"
                  : data.loading
                    ? "Loading tasks…"
                    : filter === "done"
                      ? "No finished tasks yet"
                      : "All clear"}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {data.signInNeeded
                  ? "Sign in to Uno to sync workstreams and deliverables."
                  : "Tasks, deliverables, and reports will appear here as your bot works."}
              </p>
            </div>
          )}

          {/* Schedules & Later folded neatly below */}
          {scheduled.length > 0 ? (
            <div className="border-t border-border/60 pt-2">
              <TaskSection
                title="Scheduled"
                count={scheduled.length}
                testId="tasks-scheduled"
              >
                <ul className="mt-1 flex flex-col">
                  {scheduled.map((entry) => (
                    <ScheduledTaskRow
                      key={`${entry.bot.id}:${entry.schedule.id}`}
                      entry={entry}
                      hideBot
                      onOpen={() =>
                        void navigate({
                          to: "/bots/$botId/settings",
                          params: { botId: entry.bot.id },
                          search: { tab: "schedules" },
                        })
                      }
                    />
                  ))}
                </ul>
              </TaskSection>
            </div>
          ) : null}

          {data.later.length > 0 ? (
            <div className="border-t border-border/60 pt-2">
              <TaskSection title="Later" count={data.later.length} testId="tasks-later">
                <ul className="mt-1 flex flex-col">
                  {data.later.map((entry) => (
                    <LaterWordsRow key={`${entry.bot.id}:${entry.item.id}`} entry={entry} hideBot />
                  ))}
                </ul>
              </TaskSection>
            </div>
          ) : null}
        </div>
      </div>

      {/* Bottom contextual composer so the person can also write directly from the Tasks panel */}
      {bot ? (
        <PanelComposer
          botId={bot.id}
          botName={bot.name}
          draftKey={`${bot.id}|tasks`}
          context={null}
          placeholder={`Give ${bot.name} a task or note…`}
        />
      ) : null}
    </div>
  );
}
