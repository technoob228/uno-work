/**
 * A tab of the bot's panel with something a task made: its report, a file the
 * bot service keeps. A thin bar above it leads to the task.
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
  const botId = reportPlaceOf(tab)?.botId ?? botOfScope(threadId);
  const tasks = useBotTasks(botId).data;
  return { botId, task: tasks ? (taskOfTab(tab, tasks) ?? undefined) : undefined };
}

export function TaskResultBar(props: { readonly tab: PreviewFile }) {
  const { tab } = props;
  const { botId, task } = useTabTask(tab);
  const stored = storedFileOf(tab);
  if (!task && !stored) return null;
  return (
    <div
      className="flex h-8 shrink-0 items-center gap-2 border-b border-border bg-card px-2 text-xs"
      data-testid="task-result-bar"
    >
      <div className="min-w-0 flex-1">
        {botId && task ? (
          <TextAction
            onClick={() => useBotReviewPanelStore.getState().openTask({ botId, taskId: task.id })}
            title="Open the task"
            data-testid="result-task"
            className="max-w-full min-w-0 font-normal"
          >
            <ChevronLeftIcon className="shrink-0" />
            <span className="truncate">Task · {taskTitle(task)}</span>
          </TextAction>
        ) : null}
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
