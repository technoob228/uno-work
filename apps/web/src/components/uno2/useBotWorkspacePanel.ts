/**
 * The right panel as a bot's co-working canvas (BOT_WORKSPACE_CANVAS_SPEC):
 * each bot has its own view of the panel (`bot:<id>` scope), its docs open
 * there as natively editable tabs, what the bot shows on its own opens there too
 * (only for replies that arrive now — never history), and whatever the person has
 * open (including live unsaved edits from `DocumentBufferStore`) goes along with
 * the next message as `active_panel` unless detached.
 *
 * Safe without the panel provider (isolated views, tests): then nothing opens
 * and no context is sent.
 *
 * @module components/uno2/useBotWorkspacePanel
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";

import {
  getLiveDocumentContent,
  receiveExternalDocumentContent,
  useDocumentBufferStore,
} from "../../documentBuffer/documentBufferStore";
import { botDocId, fsDocId } from "../../documentBuffer/draftJournal";
import { getSharedFluidBotsClient } from "../../uno2/fluidBotsClient";
import type {
  BotActivePanelContext,
  BotDoc,
  BotDocSummary,
  BotMessage,
  BotPanelAction,
} from "../../uno2/types";
import { uno2QueryKeys } from "../../uno2/useUno2Data";
import {
  makeAppFile,
  makeBotDocFile,
  type PanelOpenSource,
  type PreviewFile,
  useOptionalChatPanelContext,
  useOptionalPreviewPane,
} from "../preview/PreviewPaneContext";
import { toastManager } from "../ui/toast";
import { useBotPanelAutoOpen } from "./botPanelAutoOpen";
import { buildActivePanelContext } from "./botPanelContext";
import { absoluteUrl } from "./usePanelOpener";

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

function summaryToOptimisticDoc(summary: BotDocSummary): BotDoc {
  return {
    id: summary.id,
    bot_id: summary.bot_id,
    title: summary.title,
    kind: summary.kind,
    ...(summary.language ? { language: summary.language } : {}),
    content: summary.excerpt,
    version: summary.version,
    updated_by: summary.updated_by,
    created_at: summary.updated_at,
    updated_at: summary.updated_at,
  };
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
      const docTarget = {
        projectKey: botPanelThreadId(docBotId),
        threadId: botPanelThreadId(docBotId),
      };

      // Open immediately from React Query cache (or optimistic summary) — zero blocking wait!
      const cachedDoc = queryClient.getQueryData<BotDoc>(uno2QueryKeys.botDoc(docBotId, docId));
      const summary = cachedDoc
        ? null
        : (queryClient
            .getQueryData<readonly BotDocSummary[]>(uno2QueryKeys.botDocs(docBotId))
            ?.find((item) => item.id === docId) ?? null);
      const optimisticDoc = cachedDoc ?? (summary ? summaryToOptimisticDoc(summary) : null);

      if (optimisticDoc) {
        pane.openFileForTarget(docTarget, "chat", makeBotDocFile(optimisticDoc), source);
      }

      // Refresh in background (or await initial fetch if nothing was cached).
      const refreshPromise = queryClient
        .fetchQuery({
          queryKey: uno2QueryKeys.botDoc(docBotId, docId),
          queryFn: () => getSharedFluidBotsClient().getDoc(docBotId, docId),
          staleTime: 0,
        })
        .then((freshDoc) => {
          const bufferKey = botDocId(freshDoc.bot_id, freshDoc.id);
          const existingBuffer = useDocumentBufferStore.getState().entries[bufferKey];
          if (existingBuffer) {
            receiveExternalDocumentContent(bufferKey, {
              content: freshDoc.content,
              version: freshDoc.version,
            });
          }
          if (!optimisticDoc) {
            pane.openFileForTarget(docTarget, "chat", makeBotDocFile(freshDoc), source);
          } else if (!existingBuffer?.dirty) {
            pane.updateFile(makeBotDocFile(freshDoc).id, () => makeBotDocFile(freshDoc));
          }
        })
        .catch((error) => {
          if (!optimisticDoc && source === "person") {
            toastManager.add({
              type: "error",
              title: "Couldn't open the doc",
              description: error instanceof Error ? error.message : String(error),
            });
          }
        });

      if (!optimisticDoc) {
        await refreshPromise;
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
      void queryClient.invalidateQueries({ queryKey: uno2QueryKeys.botDocs(botId) });
      if (pane) {
        const docTarget = {
          projectKey: botPanelThreadId(botId),
          threadId: botPanelThreadId(botId),
        };
        // BotDocs open directly editable — no startEditing() race across chat switches.
        pane.openFileForTarget(docTarget, "chat", makeBotDocFile(doc), "person");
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
  useEffect(() => {
    setDetachedTabId((prev) => (prev !== null && prev !== activeTabId ? null : prev));
  }, [activeTabId]);

  const activeFileEnv = activeTab?.environmentId ?? environmentId;
  const activeBufferKey = activeTab?.botDoc
    ? botDocId(activeTab.botDoc.botId, activeTab.botDoc.docId)
    : activeTab?.path && activeFileEnv
      ? fsDocId(activeFileEnv, activeTab.path)
      : null;

  // Subscribe to the live draft in DocumentBufferStore so `active_panel` always carries live edits!
  const activeBufferEntry = useDocumentBufferStore((state) =>
    activeBufferKey ? state.entries[activeBufferKey] : undefined,
  );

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

  const activePanel = useMemo(() => {
    if (!activeTab || activeTab.id === detachedTabId) return null;
    const liveDraft = activeBufferKey
      ? activeBufferEntry?.hasPendingSnapshot
        ? getLiveDocumentContent(activeBufferKey)
        : (activeBufferEntry?.draftContent ?? null)
      : null;
    if (activeTab.botDoc && liveDraft !== null && liveDraft !== activeTab.content) {
      return buildActivePanelContext({ ...activeTab, content: liveDraft }, cachedFileContent);
    }
    return buildActivePanelContext(activeTab, liveDraft ?? cachedFileContent);
  }, [activeBufferEntry, activeBufferKey, activeTab, cachedFileContent, detachedTabId]);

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
