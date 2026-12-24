/**
 * The bot shows something on the right by itself: it comes to the front, or
 * waits beside when the person is writing or reading there (`panelOpenStep`).
 *
 * @module components/uno2/tasks/useOpenForBot
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";

import { useDocumentBufferStore } from "../../../documentBuffer/documentBufferStore";
import { useBotReviewPanelStore } from "../../../uno2/botReviewPanelStore";
import { type PanelOpenStep, panelOpenStep } from "../../../uno2/panelOpen.logic";
import { tabOnTop, TASKS_ON_TOP } from "../../../uno2/tasksTab.logic";
import type { BotPanelAction, BotTask } from "../../../uno2/types";
import { uno2QueryKeys } from "../../../uno2/useUno2Data";
import {
  type PreviewFile,
  type PreviewPaneState,
  useOptionalPreviewPane,
} from "../../preview/PreviewPaneContext";
import { chatScopeKey } from "../../preview/previewTabScopes";
import { shownByBot } from "./openForBot";
import { isWriting, lastPanelTouch, panelAttention } from "./panelAttention";
import { rememberCard, tellPanelNews } from "./tasksTabStore";
import { botScope } from "./taskTabs";
import { useOpenBotDoc } from "./useOpenBotDoc";
import { bufferKeyOf } from "./usePanelContext";

export const cardKey = (taskId: string) => `card:${taskId}`;

/** When the person last wrote to this bot, from whichever box: the requests themselves know. */
export function lastAskedMs(cache: QueryClient, botId: string): number | null {
  let last: number | null = null;
  for (const { state } of cache.getMutationCache().getAll()) {
    const sent = state.variables as { botId?: unknown; input?: { text?: unknown } } | undefined;
    if (sent?.botId !== botId || typeof sent.input?.text !== "string") continue;
    last = Math.max(last ?? 0, state.submittedAt);
  }
  return last;
}

function stepFor(input: {
  readonly pane: PreviewPaneState;
  readonly cache: QueryClient;
  readonly environmentId: EnvironmentId | null;
  readonly botId: string;
  readonly wanted: string;
}): PanelOpenStep {
  const { pane, botId } = input;
  const nowMs = Date.now();
  const tabId = tabOnTop(
    pane.files.map((file) => file.id),
    pane.activeFileId,
  );
  const { open, task } = useBotReviewPanelStore.getState();
  const card = open && task?.botId === botId ? cardKey(task.taskId) : null;
  const bufferKey = bufferKeyOf(
    pane.files.find((file) => file.id === tabId) ?? null,
    input.environmentId,
  );
  const buffer = bufferKey ? useDocumentBufferStore.getState().entries[bufferKey] : undefined;
  return panelOpenStep({
    nowMs,
    panelOpen: pane.open,
    onTop: tabId ?? card,
    wanted: input.wanted,
    unsaved: Boolean(buffer?.dirty || buffer?.hasPendingSnapshot),
    writing: isWriting(),
    keyMs: panelAttention.keyMs,
    touchMs: lastPanelTouch(nowMs),
    askedMs: lastAskedMs(input.cache, botId),
  });
}

export function useOpenForBot(
  environmentId: EnvironmentId | null,
): (botId: string, action: BotPanelAction) => void {
  const pane = useOptionalPreviewPane();
  const cache = useQueryClient();
  const openDoc = useOpenBotDoc();

  return useCallback(
    (botId, action) => {
      const scope = botScope(botId);
      if (!pane || pane.currentChatThreadId !== scope.threadId) return;
      const tasks = cache.getQueryData<readonly BotTask[]>(uno2QueryKeys.botTasks(botId)) ?? [];
      const task = tasks.find(({ id }) => id === action.task_id);
      const shown = shownByBot(action, botId, task);
      if (!shown) return;
      const step = (wanted: string) => stepFor({ pane, cache, environmentId, botId, wanted });

      if (shown.type === "card") {
        const key = cardKey(shown.taskId);
        if (step(key) === "beside") {
          // Only the word about it leads there: Tasks comes back as the person left it.
          tellPanelNews(botId, { title: shown.title, show: shown });
          return;
        }
        // The same rule as for tabs: a panel closed by the person, or a phone's, stays closed.
        const view = pane.statesByScopeKey[chatScopeKey(scope.threadId)];
        if (!pane.open && (view?.dismissed || pane.panelIsSheet)) {
          rememberCard(botId, shown.taskId);
          return;
        }
        panelAttention.byBot = key;
        if (!pane.open) pane.setOpen(true);
        useBotReviewPanelStore.getState().openTask({ botId, taskId: shown.taskId });
        return;
      }

      const place = (tab: PreviewFile) => {
        const beside = step(tab.id) === "beside";
        const before = tabOnTop(
          pane.files.map((file) => file.id),
          pane.activeFileId,
        );
        if (!beside) panelAttention.byBot = tab.id;
        pane.openFileForTarget(scope, "chat", tab, "agent");
        if (!beside) return;
        // Both in one go: the tab that was on top never leaves the screen.
        pane.setActiveFile(before ?? TASKS_ON_TOP);
        tellPanelNews(botId, { title: tab.name, show: { type: "tab", id: tab.id } });
      };
      if (shown.type === "tab") place(shown.tab);
      else void openDoc?.(botId, shown.docId, "agent", place);
    },
    [cache, environmentId, openDoc, pane],
  );
}
