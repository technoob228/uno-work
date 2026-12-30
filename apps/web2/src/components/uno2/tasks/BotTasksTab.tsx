/**
 * What the Tasks tab of a bot's panel shows: the unified calm Review list
 * (for this bot or across all bots), the always-on Results deliverables shelf,
 * or one task's detail card.
 *
 * @module components/uno2/tasks/BotTasksTab
 */
import { useNavigate } from "@tanstack/react-router";
import { ArrowLeftIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "../../../lib/utils";
import {
  type BotReviewPanelTab,
  type BotReviewScope,
  type TaskLocation,
  useBotReviewPanelStore,
} from "../../../uno2/botReviewPanelStore";
import { useBotProjectChats } from "../../../uno2/projectChats";
import { findTaskGroup, needCount, singleGroup } from "../../../uno2/taskApp.logic";
import { needRows } from "../../../uno2/taskBoard.logic";
import { useBotDeliverables, useOpenDeliverable } from "../../../uno2/useBotDeliverables";
import { DeliverablesShelfPanel } from "../DeliverablesShelfPanel";
import { TaskPage } from "../TaskPage";
import { TextAction } from "../uno2Layout";
import { TalksTab } from "../talks/TalksTab";
import { tasksOfBot, useParkTask, useTaskApp } from "../useTaskApp";
import { ListComposer } from "./ListComposer";
import { PanelNews } from "./PanelNews";
import { chooseTaskFilter, useTaskFilter } from "./taskFilter";
import { TaskList } from "./TaskList";
import { useOpenArtifact } from "./useOpenArtifact";

/** Single compact 32px header row: Scope (`This bot` / `All bots`) on left, View (`Review` / `Results`) on right. */
function BotTasksBar(props: {
  readonly scope: BotReviewScope;
  readonly botName: string;
  readonly hasMultipleBots: boolean;
  readonly otherBotsAttention: number;
  readonly tab: BotReviewPanelTab;
  readonly resultsCount: number;
  readonly resultsNewCount: number;
  readonly onChangeScope: (scope: BotReviewScope) => void;
  readonly onChangeTab: (tab: BotReviewPanelTab) => void;
}) {
  const pill = (active: boolean) =>
    cn(
      "inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-2 text-xs transition-colors outline-none focus-visible:ring-1 focus-visible:ring-ring",
      active
        ? "bg-muted font-medium text-foreground"
        : "text-muted-foreground hover:text-foreground",
    );

  return (
    <div
      className="mx-auto flex w-full max-w-2xl shrink-0 items-center justify-between gap-2 border-b border-border/60 px-3 py-2"
      data-testid="bot-tasks-bar"
    >
      {props.hasMultipleBots ? (
        <div
          className="flex min-w-0 items-center gap-0.5"
          role="radiogroup"
          aria-label="Bot scope"
          data-testid="tasks-scope-switch"
        >
          <button
            type="button"
            role="radio"
            aria-checked={props.scope === "bot"}
            data-testid="tasks-scope-bot"
            onClick={() => props.onChangeScope("bot")}
            // ui-primitives-ok: calm segmented scope switch
            className={cn(pill(props.scope === "bot"), "max-w-28 truncate")}
          >
            <span className="truncate">{props.botName}</span>
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={props.scope === "all"}
            data-testid="tasks-scope-all"
            onClick={() => props.onChangeScope("all")}
            // ui-primitives-ok: calm segmented scope switch
            className={pill(props.scope === "all")}
          >
            All bots
            {props.scope === "bot" && props.otherBotsAttention > 0 ? (
              <span
                className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-warning/20 px-1 text-2xs font-medium text-foreground tabular-nums"
                data-testid="tasks-scope-other-badge"
              >
                {props.otherBotsAttention}
              </span>
            ) : null}
          </button>
        </div>
      ) : (
        <span className="truncate px-1 text-xs font-medium text-muted-foreground">
          {props.botName}
        </span>
      )}

      <div
        className="flex shrink-0 items-center gap-0.5"
        role="tablist"
        aria-label="Tasks view"
        data-testid="tasks-view-switch"
      >
        <button
          type="button"
          role="tab"
          aria-selected={props.tab === "review"}
          data-testid="right-panel-tab-review"
          onClick={() => props.onChangeTab("review")}
          // ui-primitives-ok: two-way view switch
          className={pill(props.tab === "review")}
        >
          Review
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={props.tab === "deliverables"}
          data-testid="right-panel-tab-deliverables"
          onClick={() => props.onChangeTab("deliverables")}
          // ui-primitives-ok: two-way view switch
          className={pill(props.tab === "deliverables")}
        >
          Results
          {props.resultsCount > 0 ? (
            <span
              className={cn(
                "text-2xs tabular-nums",
                props.resultsNewCount > 0
                  ? "font-medium text-primary"
                  : "font-normal text-muted-foreground",
              )}
              data-testid="tasks-results-count"
            >
              {props.resultsCount}
            </span>
          ) : null}
        </button>
      </div>
    </div>
  );
}

export function BotTasksTab(props: {
  readonly botId: string;
  /** The card on screen, or the one Tasks comes back to; null: the list. */
  readonly card: TaskLocation | null;
  /** On screen; otherwise it waits under another tab. */
  readonly shown: boolean;
  /** The chat folded over a full-screen panel has a box of its own. */
  readonly composer: boolean;
  /** To the chat, where it isn't beside: a phone, another bot's task. */
  readonly onOpenChat?: (() => void) | undefined;
}) {
  const { botId, card } = props;
  const navigate = useNavigate();
  const data = useTaskApp(true, botId);
  const showTask = useBotReviewPanelStore((state) => state.showTask);
  const shelfTab = useBotReviewPanelStore((state) => state.tab);
  const setShelfTab = useBotReviewPanelStore((state) => state.setTab);
  const scope = useBotReviewPanelStore((state) => state.scope);
  const setScope = useBotReviewPanelStore((state) => state.setScope);
  const openArtifact = useOpenArtifact();
  const park = useParkTask();
  const filter = useTaskFilter(botId);

  const effectiveScope: BotReviewScope = data.bots.length > 1 ? scope : "bot";
  const scopedData = effectiveScope === "all" ? data : tasksOfBot(data, botId);
  const activeBotName = data.bots.find((bot) => bot.id === botId)?.name ?? "This bot";
  const otherBotsNow = data.sections.now.filter(({ bot }) => bot.id !== botId);
  const otherBotsAttention =
    needCount(otherBotsNow) +
    otherBotsNow.filter(({ outcome }) => outcome.state === "ready").length;

  const deliverables = useBotDeliverables({
    bots: data.bots,
    tasksByBot: data.tasksByBot,
    botId: effectiveScope === "all" ? null : botId,
  });
  const openDeliverable = useOpenDeliverable({ currentBotId: botId });
  const projectChats = useBotProjectChats({
    bots: data.bots,
    activeBotId: botId,
    scope: effectiveScope,
  });

  /** The part of a parallel job the person went into: its row has the id of one of the parts too. */
  const [partId, setPartId] = useState<string | null>(null);
  const activePartId = card ? partId : null;

  const talks = useBotReviewPanelStore((state) => state.talks);
  if (talks?.botId === botId) return <TalksTab at={talks} />;

  const news = props.shown ? <PanelNews botId={botId} /> : null;
  const found = card ? findTaskGroup(data.groups, card.botId, card.taskId, data) : null;
  if (card && found) {
    // A part of a parallel job opens as its own card; Back leads to the job.
    const part =
      card.taskId === activePartId ? found.parts.find(({ id }) => id === card.taskId) : undefined;
    const group = part ? singleGroup(found.bot, part) : found;
    const elsewhere = group.bot.id !== botId;
    return (
      <TaskPage
        key={`${group.bot.id}:${group.task.id}`}
        group={group}
        backLabel={part ? "All parts" : "Tasks"}
        later={
          data.parked.has(group.task.id)
            ? "parked"
            : data.sections.later.includes(found)
              ? "old"
              : null
        }
        needs={needRows(data.sections.now.filter(({ bot }) => bot.id === group.bot.id))}
        composer={props.composer}
        news={news}
        onBack={() => {
          if (part) {
            setPartId(null);
            showTask({ botId: group.bot.id, taskId: found.task.id });
          } else showTask(null);
        }}
        onOpenPart={(taskId) => {
          setPartId(taskId);
          showTask({ botId: group.bot.id, taskId });
        }}
        onOpenChat={
          elsewhere
            ? (id) => void navigate({ to: "/bots/$botId", params: { botId: id } })
            : props.onOpenChat
        }
        talkHere={!elsewhere}
        onPark={(parked) => park(group, parked)}
      />
    );
  }

  if (card && !data.loading) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-start gap-3 px-4 pt-3">
        <TextAction onClick={() => showTask(null)} data-testid="task-back">
          <ArrowLeftIcon />
          Tasks
        </TextAction>
        <p className="text-[0.8125rem] text-muted-foreground" data-testid="task-gone">
          {data.failed
            ? "Couldn't load this task. It's safe; it will show up here by itself."
            : "This task isn't in the list any more."}
        </p>
      </div>
    );
  }

  const ready = shelfTab === "deliverables";
  return (
    <>
      <BotTasksBar
        scope={effectiveScope}
        botName={activeBotName}
        hasMultipleBots={data.bots.length > 1}
        otherBotsAttention={otherBotsAttention}
        tab={ready ? "deliverables" : "review"}
        resultsCount={deliverables.items.length}
        resultsNewCount={deliverables.unreviewedCount}
        onChangeScope={setScope}
        onChangeTab={setShelfTab}
      />
      {ready ? (
        <DeliverablesShelfPanel
          filterBotId={effectiveScope === "all" ? null : botId}
          currentBotId={botId}
          onCloseOverlay={() => undefined}
        />
      ) : (
        <TaskList
          data={scopedData}
          filter={filter}
          showBot={effectiveScope === "all"}
          canOpenTalks={effectiveScope === "bot"}
          deliverables={deliverables.items}
          projectChats={projectChats.chats}
          projectChatComputers={projectChats.computers}
          projectChatsStale={projectChats.stale}
          projectChatsRefreshing={projectChats.isRefreshing}
          onRefreshProjectChats={() => void projectChats.refresh()}
          onFilter={(next) => chooseTaskFilter(botId, next)}
          onOpenTask={showTask}
          onOpenArtifact={(task, artifact) => openArtifact?.(task, artifact)}
          onParkTask={(group, parked) => void park(group, parked)}
          onOpenDeliverable={(item) => {
            if (!openDeliverable(item)) setShelfTab("deliverables");
          }}
          onViewAllDeliverables={() => setShelfTab("deliverables")}
          onOpenSchedule={(entry) =>
            void navigate({
              to: "/bots/$botId/settings",
              params: { botId: entry.bot.id },
              search: { tab: "schedules" },
            })
          }
        />
      )}
      <div className="relative shrink-0">
        {news}
        {props.composer && !ready && !data.signInNeeded ? <ListComposer botId={botId} /> : null}
      </div>
    </>
  );
}
