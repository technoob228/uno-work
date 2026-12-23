/**
 * Tasks in the right panel: one place for everything the bots were asked.
 *
 * - `BotReviewPill`: the quiet way in from the bot's header (`2 working · 1 for you`).
 * - `BotSharedBoardPanel`: the list — Now (what matters first), Later (put aside,
 *   or said in a chat and never started) and Done — or one task's page
 *   (`TaskPage`): the result, its proof, Accept / Not right.
 *
 * It lies over the panel's tabs, so Back returns to what was open there. The
 * Ready shelf next to Tasks shows only with the `proactivity` flag on.
 *
 * @module components/uno2/BotSharedBoardPanel
 */
import { useNavigate, useParams } from "@tanstack/react-router";
import { ArrowLeftIcon, ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { useFeatureFlag } from "../../hooks/useFeatureFlags";
import { cn } from "../../lib/utils";
import {
  type BotReviewPanelTab,
  type TaskLocation,
  useBotReviewPanelStore,
} from "../../uno2/botReviewPanelStore";
import { formatRelativeTime } from "../../uno2/botSchedules.logic";
import { plainHumanTaskLine } from "../../uno2/humanTasksApi";
import { useDeliverablesShelf } from "../../uno2/proactive/useProactive";
import {
  findTaskGroup,
  outcomeLabel,
  outcomeTone,
  singleGroup,
  type TaskAppGroup,
  taskPillLabel,
} from "../../uno2/taskApp.logic";
import { DeliverablesShelfPanel } from "./DeliverablesShelfPanel";
import { FeedbackBox, TaskPage } from "./TaskPage";
import { BotMonogram, QuietButton, StatusDot, TextAction } from "./uno2Layout";
import {
  type LaterEntry,
  type TaskAppData,
  tasksOfBot,
  useLaterEntryActions,
  useParkTask,
  useTaskApp,
} from "./useTaskApp";

/** The way into Tasks from the bot's header; nothing while nothing is going on. */
export function BotReviewPill(props: {
  readonly now: readonly TaskAppGroup[];
  readonly reviewOpen: boolean;
  readonly onToggle: () => void;
}) {
  const label = taskPillLabel(props.now);
  if (!label) return null;
  const forYou = props.now.some(({ outcome }) =>
    ["waiting", "ready", "failed"].includes(outcome.state),
  );
  return (
    <button
      type="button"
      onClick={props.onToggle}
      aria-pressed={props.reviewOpen}
      data-testid="bot-review-pill"
      title={props.reviewOpen ? "Back" : "Tasks of this bot"}
      // ui-primitives-ok: a status pill in the header
      className={cn(
        "no-drag ml-auto inline-flex h-7 max-w-full shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-xs tabular-nums transition-colors",
        props.reviewOpen
          ? "border-border bg-secondary font-medium text-foreground"
          : "border-border/70 bg-muted/40 text-muted-foreground hover:bg-muted hover:text-foreground",
      )}
    >
      <StatusDot tone={forYou ? "attention" : "ok"} />
      <span className="truncate">{label}</span>
    </button>
  );
}

const ROW_CLASS =
  "flex w-full cursor-pointer items-start gap-2.5 rounded-lg px-2 py-2 text-left transition-colors hover:bg-muted/60";

function TaskRow(props: {
  readonly group: TaskAppGroup;
  readonly closed?: boolean;
  readonly onOpen: () => void;
}) {
  const { bot, task, title, outcome, updatedMs } = props.group;
  const line = plainHumanTaskLine(outcome.text ?? undefined);
  return (
    <li>
      <button
        type="button"
        onClick={props.onOpen}
        data-testid={`task-row-${task.id}`}
        data-state={outcome.state}
        // ui-primitives-ok: a list row
        className={ROW_CLASS}
      >
        <BotMonogram name={bot.name} bot={bot} className="mt-px" />
        <span className="min-w-0 flex-1">
          <span className="line-clamp-2 text-[0.8125rem] leading-snug font-medium break-words text-foreground">
            {title}
          </span>
          {line && !props.closed ? (
            <span className="mt-0.5 line-clamp-2 text-xs leading-relaxed break-words text-muted-foreground">
              {line}
            </span>
          ) : null}
          <span className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
            <StatusDot tone={outcomeTone(outcome)} />
            {outcomeLabel(outcome, props.closed ?? false)} ·{" "}
            {formatRelativeTime(new Date(updatedMs).toISOString())}
          </span>
        </span>
      </button>
    </li>
  );
}

/** Words from a chat that no task picked up: start them, answer, or let them go. */
function LaterWordsRow(props: { readonly entry: LaterEntry }) {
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
        <BotMonogram name={bot.name} bot={bot} className="mt-px" />
        <span className="min-w-0 flex-1">
          <span
            className={cn(
              "block text-[0.8125rem] leading-snug break-words text-foreground",
              !open && "line-clamp-2",
            )}
          >
            {item.text}
          </span>
          <span className="mt-0.5 block text-xs text-muted-foreground">
            You said this, nobody started it
            {item.at ? ` · ${formatRelativeTime(item.at)}` : ""}
          </span>
        </span>
      </button>
      {open ? (
        <div className="flex flex-col gap-2 pb-2 ps-9 pe-2">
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
          <FeedbackBox placeholder="Say what to do with it…" busy={busy} onSend={start} />
        </div>
      ) : null}
    </li>
  );
}

function Section(props: {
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

const DONE_SHOWN = 30;

/** The list. Exported for tests: the data comes from outside. */
export function TaskListBody(props: {
  readonly data: TaskAppData;
  readonly onOpenTask: (task: TaskLocation) => void;
}) {
  const { sections, later, loading, failed, laterFailed } = props.data;
  const rows = (groups: readonly TaskAppGroup[], closed = false) =>
    groups.map((group) => (
      <TaskRow
        key={`${group.bot.id}:${group.task.id}`}
        group={group}
        closed={closed}
        onOpen={() => props.onOpenTask({ botId: group.bot.id, taskId: group.task.id })}
      />
    ));
  const laterCount = sections.later.length + later.length;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-2 py-3" data-testid="task-list">
      <section data-testid="tasks-now">
        <h4 className="px-2 pb-1 text-xs font-medium text-muted-foreground">Now</h4>
        {sections.now.length > 0 ? (
          <ul className="flex flex-col">{rows(sections.now)}</ul>
        ) : (
          <p className="px-2 py-1 text-[0.8125rem] text-muted-foreground" data-testid="tasks-empty">
            {failed
              ? "Couldn't load the tasks. They're safe; this list will try again by itself."
              : loading
                ? "Loading…"
                : "Nothing needs you right now."}
          </p>
        )}
      </section>
      <div className="mt-3 flex flex-col gap-1 border-t border-border/60 pt-2">
        {laterCount > 0 ? (
          <Section title="Later" count={laterCount} testId="tasks-later" defaultOpen>
            <ul className="flex flex-col">
              {rows(sections.later)}
              {later.map((entry) => (
                <LaterWordsRow key={`${entry.bot.id}:${entry.item.id}`} entry={entry} />
              ))}
            </ul>
          </Section>
        ) : null}
        {laterFailed ? (
          <p className="px-2 py-1 text-xs text-muted-foreground">
            Part of Later didn't load. Nothing is lost.
          </p>
        ) : null}
        {sections.done.length > 0 ? (
          <Section title="Done" count={sections.done.length} testId="tasks-done">
            <ul className="flex flex-col">{rows(sections.done.slice(0, DONE_SHOWN), true)}</ul>
          </Section>
        ) : null}
      </div>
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
  const proactivity = useFeatureFlag("proactivity");
  const shelf = useDeliverablesShelf({ reviewed: false, limit: 50 }, { enabled: proactivity });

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

  const deliverables = proactivity && activeTab === "deliverables";
  return (
    <div
      className="flex h-full min-h-0 flex-col bg-background"
      data-testid="bot-shared-board-panel"
    >
      <TaskPanelHeader
        activeTab={deliverables ? "deliverables" : "review"}
        {...(proactivity
          ? { deliverablesCount: shelf.data?.unreviewed_count ?? 0, onChangeTab: setTab }
          : {})}
        returnLabel={props.returnLabel}
        onClose={props.onClose}
      />
      {deliverables ? (
        <DeliverablesShelfPanel onCloseOverlay={props.onClose} />
      ) : (
        <>
          {location && !data.loading ? (
            <p className="px-4 pt-3 text-[0.8125rem] text-muted-foreground">
              This task isn't in the list any more.
            </p>
          ) : null}
          <TaskListBody
            data={tasksOfBot(data, botId)}
            onOpenTask={(task) => {
              setInsidePart(false);
              showTask(task);
            }}
          />
        </>
      )}
    </div>
  );
}
