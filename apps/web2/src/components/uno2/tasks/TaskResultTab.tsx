/**
 * A tab of the bot's panel with something a task made: its report, a file the
 * bot service keeps. A thin bar above it leads to the task; a document has a bar
 * of its own, the same way back stands in it.
 *
 * @module components/uno2/tasks/TaskResultTab
 */
import { ChevronLeftIcon } from "lucide-react";

import { useBotReviewPanelStore } from "../../../uno2/botReviewPanelStore";
import { taskTitle } from "../../../uno2/taskApp.logic";
import { useBotTasks } from "../../../uno2/useUno2Data";
import { type PreviewFile, usePreviewPaneSelector } from "../../preview/PreviewPaneContext";
import { ReportBody, ResultNote, SaveFileAction, StoredFileBody } from "../TaskResultView";
import { TextAction } from "../uno2Layout";
import { botOfScope, reportPlaceOf, storedFileOf, taskOfTab } from "./taskTabs";

/** Kept across chats or not, the tab belongs to a bot: its own, or the one on screen. */
function useTabTask(tab: PreviewFile) {
  const threadId = usePreviewPaneSelector((state) => state.currentChatThreadId);
  const here = botOfScope(threadId);
  const botId = reportPlaceOf(tab)?.botId ?? here;
  const tasks = useBotTasks(botId).data;
  const task = tasks ? (taskOfTab(tab, tasks) ?? undefined) : undefined;
  // In another chat's panel there are no Tasks of this bot to lead to.
  return { task, back: botId !== null && botId === here && task ? { botId, task } : null };
}

/** The way back to the task whose tab this is. Nothing for a tab no task made. */
export function TabTaskLink(props: {
  readonly tab: PreviewFile;
  /** Beside the tab's own name there is room for one word only. */
  readonly short?: boolean;
}) {
  const { back } = useTabTask(props.tab);
  if (!back) return null;
  const { botId, task } = back;
  return (
    <TextAction
      onClick={() => useBotReviewPanelStore.getState().openTask({ botId, taskId: task.id })}
      title={props.short ? `Open the task: ${taskTitle(task)}` : "Open the task"}
      data-testid="result-task"
      className={props.short ? "shrink-0 font-normal" : "max-w-full min-w-0 font-normal"}
    >
      <ChevronLeftIcon className="shrink-0" />
      <span className="truncate">{props.short ? "Task" : `Task · ${taskTitle(task)}`}</span>
    </TextAction>
  );
}

export function TaskResultBar(props: { readonly tab: PreviewFile }) {
  const { tab } = props;
  const { back } = useTabTask(tab);
  const stored = storedFileOf(tab);
  if (!back && !stored) return null;
  return (
    <div
      className="flex h-8 shrink-0 items-center gap-2 border-b border-border bg-card px-2 text-xs"
      data-testid="task-result-bar"
    >
      <div className="min-w-0 flex-1">
        <TabTaskLink tab={tab} />
      </div>
      {stored ? <SaveFileAction url={stored.url} /> : null}
    </div>
  );
}

export function TaskResultTab(props: { readonly tab: PreviewFile; readonly shown: boolean }) {
  const { tab, shown } = props;
  const { task } = useTabTask(tab);
  const place = reportPlaceOf(tab);
  if (place) {
    return <ReportBody botId={place.botId} taskId={place.taskId} listed={task} shown={shown} />;
  }
  const stored = storedFileOf(tab);
  return stored ? (
    <StoredFileBody url={stored.url} />
  ) : (
    <ResultNote>There is nothing to show here.</ResultNote>
  );
}
