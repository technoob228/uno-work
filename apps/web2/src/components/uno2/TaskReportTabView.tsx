/**
 * Native right-panel tab for an inline Markdown task report (`taskreport:<botId>:<taskId>`).
 * Opens right beside `Tasks` in the top tab strip (П21), with a calm single-line
 * meta bar linking back to its task and clean table/Markdown readability.
 *
 * @module components/uno2/TaskReportTabView
 */
import { ArrowUpRightIcon, FileTextIcon } from "lucide-react";

import { useBotReviewPanelStore } from "../../uno2/botReviewPanelStore";
import { parseTaskReportTabId, useBotWorkPanelStore } from "../../uno2/botWorkPanelStore";
import type { PreviewFile } from "../preview/PreviewPaneContext";
import { BotMessageContent } from "./BotMessageContent";
import { TextAction } from "./uno2Layout";

export function TaskReportTabView(props: { readonly file: PreviewFile }) {
  const { file } = props;
  const parsed = parseTaskReportTabId(file.id);
  const link = useBotWorkPanelStore((s) => s.tabTaskLinkById[file.id]);
  const setView = useBotWorkPanelStore((s) => s.setView);
  const setSelectedTask = useBotWorkPanelStore((s) => s.setSelectedTask);
  const showTask = useBotReviewPanelStore((s) => s.showTask);

  const openOriginTask = () => {
    if (!parsed) return;
    setSelectedTask(parsed.botId, { botId: parsed.botId, taskId: parsed.taskId });
    showTask({ botId: parsed.botId, taskId: parsed.taskId });
    setView(parsed.botId, "tasks");
  };

  return (
    <div
      data-testid="task-report-tab"
      className="flex h-full min-h-0 flex-col overflow-hidden bg-background"
    >
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border/70 px-4 py-2">
        <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          <FileTextIcon className="size-3.5 shrink-0" />
          <span className="shrink-0 font-medium text-foreground/85">Task report</span>
          {link && link.taskTitle !== file.name ? (
            <span className="truncate">· {link.taskTitle}</span>
          ) : null}
        </div>
        {parsed ? (
          <TextAction
            onClick={openOriginTask}
            data-testid="task-report-open-task"
            className="text-xs"
          >
            <span>View task</span>
            <ArrowUpRightIcon className="size-3" />
          </TextAction>
        ) : null}
      </div>

      <article className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
        <div className="mx-auto max-w-2xl [&_table]:w-full [&_table]:border-collapse [&_td]:align-top [&_td]:break-normal [&_td:nth-child(2)]:whitespace-nowrap [&_th]:whitespace-nowrap">
          {file.content.trim() ? (
            <BotMessageContent text={file.content} className="text-sm leading-6" />
          ) : (
            <p className="text-sm text-muted-foreground">This report has no text yet.</p>
          )}
        </div>
      </article>
    </div>
  );
}
