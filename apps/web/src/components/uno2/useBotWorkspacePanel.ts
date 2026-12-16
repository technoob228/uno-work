/**
 * The right panel as a bot's co-working canvas (BOT_WORKSPACE_CANVAS_SPEC):
 * each bot has its own view of the panel (`bot:<id>` scope), its docs open
 * there as editable tabs, what the bot shows on its own opens there too (only
 * for replies that arrive now — never history), and whatever the person has
 * open goes along with the next message as `active_panel` unless detached.
 *
 * Safe without the panel provider (isolated views, tests): then nothing opens
 * and no context is sent.
 *
 * @module components/uno2/useBotWorkspacePanel
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";

import { getSharedFluidBotsClient } from "../../uno2/fluidBotsClient";
import type { BotActivePanelContext, BotMessage, BotPanelAction } from "../../uno2/types";
import { uno2QueryKeys } from "../../uno2/useUno2Data";
import {
  botDocTabId,
  makeAppFile,
  makeBotDocFile,
  type PanelOpenSource,
  type PreviewFile,
  useOptionalChatPanelContext,
  useOptionalPreviewPane,
} from "../preview/PreviewPaneContext";
import type { EnvironmentId } from "@t3tools/contracts";
import { useBotPanelAutoOpen } from "./botPanelAutoOpen";
import { buildActivePanelContext } from "./botPanelContext";
import { absoluteUrl } from "./usePanelOpener";
import { toastManager } from "../ui/toast";

/** The panel scope of a bot's conversation: its own tabs, like a chat's. */
export function botPanelThreadId(botId: string): string {
  return `bot:${botId}`;
}

export interface BotWorkspacePanel {
  /** The panel is there at all (inside Work, not an isolated view). */
  readonly available: boolean;
  readonly open: boolean;
  readonly setOpen: (open: boolean) => void;
  readonly toggle: () => void;
  /** Tabs in this bot's view of the panel. */
  readonly tabCount: number;
  /** Tabs the bot opened while the panel was closed. */
  readonly unseenCount: number;
  /** The tab on screen on the right; null when the panel is closed. */
  readonly activeTab: PreviewFile | null;
  /** The bot doc on screen on the right, if any. */
  readonly openDocId: string | null;
  /** Fetch the newest version of a doc and show it on the right. */
  readonly openDoc: (docId: string, source?: PanelOpenSource) => Promise<void>;
  /** Create a fresh blank markdown doc and open it for editing in the right panel. */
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

  const openDocFor = useCallback(
    async (docBotId: string, docId: string, source: PanelOpenSource) => {
      if (!pane) return;
      try {
        const doc = await queryClient.fetchQuery({
          queryKey: uno2QueryKeys.botDoc(docBotId, docId),
          queryFn: () => getSharedFluidBotsClient().getDoc(docBotId, docId),
          staleTime: 0,
        });
        const docTarget = {
          projectKey: botPanelThreadId(docBotId),
          threadId: botPanelThreadId(docBotId),
        };
        pane.openFileForTarget(docTarget, "chat", makeBotDocFile(doc), source);
      } catch (error) {
        if (source === "person") {
          toastManager.add({
            type: "error",
            title: "Couldn't open the doc",
            description: error instanceof Error ? error.message : String(error),
          });
        }
      }
    },
    [pane, queryClient],
  );

  const openDoc = useCallback(
    async (docId: string, source: PanelOpenSource = "person") => {
      if (botId) await openDocFor(botId, docId, source);
    },
    [botId, openDocFor],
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
      await queryClient.invalidateQueries({ queryKey: uno2QueryKeys.botDocs(botId) });
      if (pane) {
        const docTarget = {
          projectKey: botPanelThreadId(botId),
          threadId: botPanelThreadId(botId),
        };
        pane.openFileForTarget(docTarget, "chat", makeBotDocFile(doc), "person");
        pane.startEditing(botDocTabId(doc.bot_id, doc.id));
      }
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Couldn't create doc",
        description: error instanceof Error ? error.message : String(error),
      });
    }
  }, [botId, pane, queryClient]);

  const onPanelAction = useCallback(
    (actionBotId: string, action: BotPanelAction) => {
      if (!pane) return;
      if (action.doc_id) {
        void openDocFor(actionBotId, action.doc_id, "agent");
        return;
      }
      if (action.url) {
        const actionTarget = {
          projectKey: botPanelThreadId(actionBotId),
          threadId: botPanelThreadId(actionBotId),
        };
        const file = makeAppFile({ url: absoluteUrl(action.url), name: action.title });
        pane.openFileForTarget(actionTarget, "chat", file, "agent");
      }
    },
    [openDocFor, pane],
  );

  useBotPanelAutoOpen({ botId, messages: input.messages, onAction: onPanelAction });

  const inBotView = Boolean(target && pane?.currentChatThreadId === target.threadId);
  const files = inBotView && pane ? pane.files : [];
  const open = Boolean(inBotView && pane?.open);
  const activeTab = open
    ? (files.find((file) => file.id === pane?.activeFileId) ?? files[0] ?? null)
    : null;
  const openDocId = activeTab?.botDoc?.docId ?? null;

  const [detachedTabId, setDetachedTabId] = useState<string | null>(null);
  const activeTabId = activeTab?.id ?? null;
  // Another tab on the right (or none) — the detach was about the previous one.
  useEffect(() => {
    setDetachedTabId((prev) => (prev !== null && prev !== activeTabId ? null : prev));
  }, [activeTabId]);

  const activeFileEnv = activeTab?.environmentId ?? environmentId;
  const cachedFileQuery = useQuery<{
    readonly content?: string;
    readonly encoding?: string;
  } | null>({
    queryKey: ["previewReadFile", activeFileEnv, activeTab?.path],
    queryFn: () => null,
    enabled: false,
  });
  const cachedFileContent =
    cachedFileQuery.data?.encoding === "utf8" ? (cachedFileQuery.data.content ?? null) : null;

  const activePanel = useMemo(
    () =>
      activeTab && activeTab.id !== detachedTabId
        ? buildActivePanelContext(activeTab, cachedFileContent)
        : null,
    [activeTab, cachedFileContent, detachedTabId],
  );

  const setOpen = useCallback((next: boolean) => pane?.setOpen(next), [pane]);
  const toggle = useCallback(() => pane?.toggleOpen(), [pane]);
  const exitFocusMode = useCallback(() => pane?.setPreviewLayoutMode("sidebar"), [pane]);
  const detach = useCallback(() => setDetachedTabId(activeTabId), [activeTabId]);
  const resetDetach = useCallback(() => setDetachedTabId(null), []);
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
