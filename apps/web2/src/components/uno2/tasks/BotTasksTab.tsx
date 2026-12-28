/**
 * What the Tasks tab of a bot's panel shows: the list, or one task's card. The
 * Ready shelf is beside the list while the `proactivity` flag is on.
 *
 * @module components/uno2/tasks/BotTasksTab
 */
import { useNavigate } from "@tanstack/react-router";
import { ArrowLeftIcon } from "lucide-react";
import { useState } from "react";

import { useFeatureFlag } from "../../../hooks/useFeatureFlags";
import { cn } from "../../../lib/utils";
import {
  type BotReviewPanelTab,
  type TaskLocation,
  useBotReviewPanelStore,
} from "../../../uno2/botReviewPanelStore";
import { useDeliverablesShelf } from "../../../uno2/proactive/useProactive";
import { findTaskGroup, singleGroup } from "../../../uno2/taskApp.logic";
import { needRows } from "../../../uno2/taskBoard.logic";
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

function ShelfSwitch(props: {
  readonly tab: BotReviewPanelTab;
  readonly count: number;
  readonly onChange: (tab: BotReviewPanelTab) => void;
}) {
  const button = (id: BotReviewPanelTab, label: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={props.tab === id}
      data-testid={`right-panel-tab-${id}`}
      onClick={() => props.onChange(id)}
      // ui-primitives-ok: a two-way switch over the list
      className={cn(
        "inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs transition-colors",
        props.tab === id
          ? "bg-muted font-medium text-foreground"
          : "text-muted-foreground hover:text-foreground",
      )}
    >
      {label}
    </button>
  );
  return (
    <div className="flex shrink-0 items-center gap-1 px-3 pt-2.5" role="tablist" aria-label="Tasks">
      {button("review", "In work")}
      {button("deliverables", props.count > 0 ? `Ready ${props.count}` : "Ready")}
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
  const openArtifact = useOpenArtifact();
  const park = useParkTask();
  const filter = useTaskFilter(botId);
  const proactivity = useFeatureFlag("proactivity");
  const shelf = useDeliverablesShelf({ reviewed: false, limit: 50 }, { enabled: proactivity });
  /** The part of a parallel job the person went into: its row has the id of one of the parts too. */
  const [partId, setPartId] = useState<string | null>(null);
  if (!card && partId !== null) setPartId(null);

  const talks = useBotReviewPanelStore((state) => state.talks);
  if (talks?.botId === botId) return <TalksTab at={talks} />;

  const news = props.shown ? <PanelNews botId={botId} /> : null;
  const found = card ? findTaskGroup(data.groups, card.botId, card.taskId, data) : null;
  if (card && found) {
    // A part of a parallel job opens as its own card; Back leads to the job.
    const part =
      card.taskId === partId ? found.parts.find(({ id }) => id === card.taskId) : undefined;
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

  const ready = proactivity && shelfTab === "deliverables";
  return (
    <>
      {proactivity ? (
        <ShelfSwitch
          tab={ready ? "deliverables" : "review"}
          count={shelf.data?.unreviewed_count ?? 0}
          onChange={setShelfTab}
        />
      ) : null}
      {ready ? (
        <DeliverablesShelfPanel onCloseOverlay={() => undefined} />
      ) : (
        <TaskList
          data={tasksOfBot(data, botId)}
          filter={filter}
          onFilter={(next) => chooseTaskFilter(botId, next)}
          onOpenTask={showTask}
          onOpenArtifact={(task, artifact) => openArtifact?.(task, artifact)}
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
