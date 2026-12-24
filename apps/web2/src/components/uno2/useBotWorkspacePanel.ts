/**
 * The right panel as a bot's co-working canvas (BOT_WORKSPACE_CANVAS_SPEC):
 * each bot has its own view of the panel (`bot:<id>` scope) with its Tasks as
 * the first tab, its docs open there as natively editable tabs, what the bot
 * shows on its own opens there too (only for replies that arrive now — never
 * history, and never over what the person writes or reads), and whatever the
 * person has open (`usePanelContext`: a tab with its live unsaved edits, a
 * task's card) goes along with the next message as `active_panel` unless detached.
 *
 * Safe without the panel provider (isolated views, tests): then nothing opens
 * and no context is sent.
 *
 * @module components/uno2/useBotWorkspacePanel
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";

import { botErrorText } from "../../uno2/botErrorText";
import { useBotReviewPanelStore } from "../../uno2/botReviewPanelStore";
import { getSharedFluidBotsClient } from "../../uno2/fluidBotsClient";
import { tabOnTop } from "../../uno2/tasksTab.logic";
import type { BotActivePanelContext, BotMessage } from "../../uno2/types";
import { uno2QueryKeys } from "../../uno2/useUno2Data";
import {
  makeBotDocFile,
  type PanelOpenSource,
  type PreviewFile,
  useOptionalChatPanelContext,
  useOptionalPreviewPane,
} from "../preview/PreviewPaneContext";
import { toastManager } from "../ui/toast";
import { useBotPanelAutoOpen } from "./botPanelAutoOpen";
import { useAskedCard } from "./tasks/showCard";
import { botScope } from "./tasks/taskTabs";
import { useOpenBotDoc } from "./tasks/useOpenBotDoc";
import { useOpenForBot } from "./tasks/useOpenForBot";
import { usePanelContext } from "./tasks/usePanelContext";
import { useTasksInStep } from "./useTaskApp";

/** The panel scope of a bot's conversation: its own tabs, like a chat's. */
export function botPanelThreadId(botId: string): string {
  return botScope(botId).threadId;
}

export interface BotWorkspacePanel {
  /** The panel is there at all (inside Work, not an isolated view). */
  readonly available: boolean;
  readonly open: boolean;
  readonly setOpen: (open: boolean) => void;
  readonly toggle: () => void;
  /** Tabs in this bot's view of the panel, besides Tasks. */
  readonly tabCount: number;
  /** Tabs the bot opened while the panel was closed. */
  readonly unseenCount: number;
  /** The tab on screen on the right; null when it is Tasks, or the panel is closed. */
  readonly activeTab: PreviewFile | null;
  /** The bot doc on screen on the right, if any. */
  readonly openDocId: string | null;
  /** Open a doc immediately from cache (when available) and refresh in the background. */
  readonly openDoc: (docId: string, source?: PanelOpenSource) => Promise<void>;
  /** Create a fresh blank markdown doc and open it natively editable in the right panel. */
  readonly createAndOpenDoc: () => Promise<void>;
  /** Whether the right panel is maximized over the full screen ("focus") or side-by-side ("sidebar"). */
  readonly previewLayoutMode: "sidebar" | "focus";
  /** Leave focus mode and return to chat beside panel. */
  readonly exitFocusMode: () => void;
  /** What goes along with the next message; null — nothing, or detached. */
  readonly activePanel: BotActivePanelContext | null;
  /** Stop sending the tab on screen with messages (until another tab shows). */
  readonly detach: () => void;
  /** After a send: the next tab shown is attached again. */
  readonly resetDetach: () => void;
}

const NO_FILES: readonly PreviewFile[] = [];

export function useBotWorkspacePanel(input: {
  readonly botId: string | null;
  readonly environmentId: EnvironmentId | null;
  /** The loaded stream; undefined while it loads. */
  readonly messages: readonly BotMessage[] | undefined;
}): BotWorkspacePanel {
  const { botId, environmentId } = input;
  const pane = useOptionalPreviewPane();
  const queryClient = useQueryClient();

  useOptionalChatPanelContext(
    botId
      ? {
          projectKey: botPanelThreadId(botId),
          projectCwd: null,
          projectId: null,
          environmentId,
          threadId: botPanelThreadId(botId),
        }
      : null,
  );

  const target = useMemo(
    () =>
      botId ? { projectKey: botPanelThreadId(botId), threadId: botPanelThreadId(botId) } : null,
    [botId],
  );

  // Each bot's panel is its own: the Tasks of the one left behind don't pop up in the next.
  useEffect(() => {
    if (!botId) return;
    return () => {
      const tasks = useBotReviewPanelStore.getState();
      if (tasks.open) tasks.closeReview();
    };
  }, [botId]);
  useTasksInStep(botId);
  useAskedCard(botId, input.messages !== undefined);

  const openBotDoc = useOpenBotDoc();
  const openDoc = useCallback(
    async (docId: string, source: PanelOpenSource = "person") => {
      if (botId) await openBotDoc?.(botId, docId, source);
    },
    [botId, openBotDoc],
  );

  const createAndOpenDoc = useCallback(async () => {
    if (!botId) return;
    try {
      const doc = await getSharedFluidBotsClient().createDoc(botId, {
        title: "Untitled.md",
        kind: "markdown",
        content: "# Untitled\n\n",
        updated_by: "user",
      });
      queryClient.setQueryData(uno2QueryKeys.botDoc(botId, doc.id), doc);
      void queryClient.invalidateQueries({ queryKey: uno2QueryKeys.botDocs(botId) });
      // BotDocs open directly editable — no startEditing() race across chat switches.
      pane?.openFileForTarget(botScope(botId), "chat", makeBotDocFile(doc), "person");
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Couldn't create doc",
        description: botErrorText(error),
      });
    }
  }, [botId, pane, queryClient]);

  useBotPanelAutoOpen({
    botId,
    messages: input.messages,
    onAction: useOpenForBot(environmentId),
  });

  const inBotView = Boolean(target && pane?.currentChatThreadId === target.threadId);
  const files = inBotView && pane ? pane.files : NO_FILES;
  const open = Boolean(inBotView && pane?.open);
  const onTop = tabOnTop(
    files.map((file) => file.id),
    pane?.activeFileId ?? null,
  );
  const activeTab = open ? (files.find((file) => file.id === onTop) ?? null) : null;
  const openDocId = activeTab?.botDoc?.docId ?? null;

  const tasksOpen = useBotReviewPanelStore((state) => state.open);
  const card = useBotReviewPanelStore((state) => state.task);
  const cardId = open && !activeTab && tasksOpen && card?.botId === botId ? card.taskId : null;

  const shown = usePanelContext({ botId, environmentId, tab: activeTab, taskId: cardId });
  const shownKey = activeTab?.id ?? (cardId ? `card:${cardId}` : null);
  const [detachedKey, setDetachedKey] = useState<string | null>(null);
  useEffect(() => {
    setDetachedKey((prev) => (prev !== null && prev !== shownKey ? null : prev));
  }, [shownKey]);
  const activePanel = shownKey !== null && shownKey === detachedKey ? null : shown;

  const setOpen = useCallback(
    (next: boolean) => {
      const tasks = useBotReviewPanelStore.getState();
      if (!next) {
        // Closed together: Tasks still asked for would open the panel again.
        if (tasks.open) tasks.closeReview();
      } else if (tasksOpen && !tasks.open) {
        // Asked by a window that hasn't heard yet that its Tasks are closed.
        return;
      }
      pane?.setOpen(next);
    },
    [pane, tasksOpen],
  );
  const toggle = useCallback(() => {
    if (pane) setOpen(!pane.open);
  }, [pane, setOpen]);
  const exitFocusMode = useCallback(() => pane?.setPreviewLayoutMode("sidebar"), [pane]);
  const detach = useCallback(() => setDetachedKey(shownKey), [shownKey]);
  const resetDetach = useCallback(() => setDetachedKey(null), []);
  const previewLayoutMode = inBotView && pane ? pane.previewLayoutMode : "sidebar";

  return {
    available: pane !== null && botId !== null,
    open,
    setOpen,
    toggle,
    tabCount: files.length,
    unseenCount: inBotView ? (pane?.unseenCount ?? 0) : 0,
    activeTab,
    openDocId,
    openDoc,
    createAndOpenDoc,
    previewLayoutMode,
    exitFocusMode,
    activePanel,
    detach,
    resetDetach,
  };
}
