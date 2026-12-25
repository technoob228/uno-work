/**
 * Opens what a task made and its report in tabs beside `Tasks` in the right
 * panel, one click each.
 *
 * Strictly validates URLs (`https:` or `/v1/...`), resolves reports in exact
 * contract order (`doc_id` -> `url` -> `text`), and links opened tabs back to
 * their `task_id` so the panel composer carries full context.
 *
 * @module components/uno2/useOpenWorkArtifact
 */
import { QueryClientContext } from "@tanstack/react-query";
import { useCallback, useContext } from "react";

import { botErrorText } from "../../uno2/botErrorText";
import { useBotReviewPanelStore } from "../../uno2/botReviewPanelStore";
import { taskReportTabId, useBotWorkPanelStore } from "../../uno2/botWorkPanelStore";
import { getSharedFluidBotsClient } from "../../uno2/fluidBotsClient";
import type { BotTask } from "../../uno2/types";
import { uno2QueryKeys } from "../../uno2/useUno2Data";
import {
  isSafeDeliverableUrl,
  type ResolvedDeliverable,
  resolveTaskReport,
} from "../../uno2/workPanel.logic";
import {
  botDocTabId,
  makeAppFile,
  makeBotDocFile,
  type PreviewFile,
  useOptionalPreviewPane,
} from "../preview/PreviewPaneContext";
import { toastManager } from "../ui/toast";
import { botPanelThreadId } from "./useBotWorkspacePanel";
import { absoluteUrl, openExternal } from "./usePanelOpener";

export function useOpenWorkArtifact() {
  const pane = useOptionalPreviewPane();
  const queryClient = useContext(QueryClientContext);
  const linkTabToTask = useBotWorkPanelStore((s) => s.linkTabToTask);
  const setView = useBotWorkPanelStore((s) => s.setView);
  const closeReview = useBotReviewPanelStore((s) => s.closeReview);

  const openBotDocTab = useCallback(
    async (
      botId: string,
      docId: string,
      meta?: { readonly taskId: string; readonly taskTitle: string; readonly kind: "report" | "deliverable" },
    ) => {
      if (!pane) return;
      const target = { projectKey: botPanelThreadId(botId), threadId: botPanelThreadId(botId) };
      const tabId = botDocTabId(botId, docId);
      if (meta) linkTabToTask(tabId, meta);

      try {
        const doc = queryClient
          ? await queryClient.fetchQuery({
              queryKey: uno2QueryKeys.botDoc(botId, docId),
              queryFn: () => getSharedFluidBotsClient().getDoc(botId, docId),
              staleTime: 10_000,
            })
          : await getSharedFluidBotsClient().getDoc(botId, docId);
        closeReview();
        pane.openFileForTarget(target, "chat", makeBotDocFile(doc), "person");
        setView(botId, "tab");
      } catch (error) {
        toastManager.add({
          type: "error",
          title: "Couldn't open document",
          description: botErrorText(error),
        });
      }
    },
    [closeReview, linkTabToTask, pane, queryClient, setView],
  );

  const openDeliverable = useCallback(
    async (botId: string, task: Pick<BotTask, "id" | "title">, item: ResolvedDeliverable) => {
      if (item.docId) {
        await openBotDocTab(botId, item.docId, {
          taskId: task.id,
          taskTitle: task.title,
          kind: item.kind === "report" ? "report" : "deliverable",
        });
        return;
      }
      if (!item.url || !isSafeDeliverableUrl(item.url)) return;
      if (item.external || !pane) {
        openExternal(item.url);
        return;
      }
      const target = { projectKey: botPanelThreadId(botId), threadId: botPanelThreadId(botId) };
      const file = makeAppFile({ url: absoluteUrl(item.url), name: item.title });
      linkTabToTask(file.id, {
        taskId: task.id,
        taskTitle: task.title,
        kind: item.kind === "report" ? "report" : "deliverable",
      });
      closeReview();
      pane.openFileForTarget(target, "chat", file, "person");
      setView(botId, "tab");
    },
    [closeReview, linkTabToTask, openBotDocTab, pane, setView],
  );

  const openTaskReport = useCallback(
    async (botId: string, task: BotTask) => {
      let resolved = resolveTaskReport(task.report);
      // Summary list tasks may omit `report.text`; fetch full task detail on demand.
      if (!resolved && task.report) {
        try {
          const detail = await getSharedFluidBotsClient().getTask(botId, task.id);
          resolved = resolveTaskReport(detail.task.report);
        } catch (error) {
          toastManager.add({
            type: "error",
            title: "Couldn't open the report",
            description: botErrorText(error),
          });
          return;
        }
      }
      if (!resolved) {
        toastManager.add({ type: "info", title: "No report available for this task yet." });
        return;
      }

      if (resolved.target.mode === "doc") {
        await openBotDocTab(botId, resolved.target.docId, {
          taskId: task.id,
          taskTitle: task.title,
          kind: "report",
        });
        return;
      }

      if (resolved.target.mode === "url") {
        if (!pane) {
          openExternal(resolved.target.url);
          return;
        }
        const target = { projectKey: botPanelThreadId(botId), threadId: botPanelThreadId(botId) };
        const file = makeAppFile({ url: absoluteUrl(resolved.target.url), name: resolved.title });
        linkTabToTask(file.id, { taskId: task.id, taskTitle: task.title, kind: "report" });
        closeReview();
        pane.openFileForTarget(target, "chat", file, "person");
        setView(botId, "tab");
        return;
      }

      if (!pane) return;
      const target = { projectKey: botPanelThreadId(botId), threadId: botPanelThreadId(botId) };
      const tabId = taskReportTabId(botId, task.id);
      const reportFile: PreviewFile = {
        id: tabId,
        name: resolved.title,
        kind: "md",
        content: resolved.target.text,
      };
      linkTabToTask(tabId, { taskId: task.id, taskTitle: task.title, kind: "report" });
      closeReview();
      pane.openFileForTarget(target, "chat", reportFile, "person");
      setView(botId, "tab");
    },
    [closeReview, linkTabToTask, openBotDocTab, pane, setView],
  );

  return { openDeliverable, openTaskReport, openBotDocTab };
}
