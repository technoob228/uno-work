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

import { DEMO } from "../../demo/demoFlag";
import {
  getLiveDocumentContent,
  receiveExternalDocumentContent,
  useDocumentBufferStore,
} from "../../documentBuffer/documentBufferStore";
import { botDocId, fsDocId } from "../../documentBuffer/draftJournal";
import { botErrorText } from "../../uno2/botErrorText";
import { useBotReviewPanelStore } from "../../uno2/botReviewPanelStore";
import {
  parseTaskReportTabId,
  taskReportTabId,
  useBotWorkPanelStore,
} from "../../uno2/botWorkPanelStore";
import { getSharedFluidBotsClient } from "../../uno2/fluidBotsClient";
import type {
  BotActivePanelContext,
  BotDoc,
  BotDocSummary,
  BotMessage,
  BotPanelAction,
  BotTask,
} from "../../uno2/types";
import { uno2QueryKeys } from "../../uno2/useUno2Data";
import { isSafeDeliverableUrl, resolveTaskReport } from "../../uno2/workPanel.logic";
import {
  botDocTabId,
  makeAppFile,
  makeBotDocFile,
  type PanelOpenSource,
  type PreviewFile,
  useOptionalChatPanelContext,
  useOptionalPreviewPane,
} from "../preview/PreviewPaneContext";
import { toastManager } from "../ui/toast";
import { decideAgentPanelAction, useBotPanelAutoOpen } from "./botPanelAutoOpen";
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
        if (source === "person") {
          useBotReviewPanelStore.getState().closeReview();
          useBotWorkPanelStore.getState().setView(docBotId, "tab");
        }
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
            if (source === "person") {
              useBotReviewPanelStore.getState().closeReview();
              useBotWorkPanelStore.getState().setView(docBotId, "tab");
            }
          } else if (!existingBuffer?.dirty) {
            pane.updateFile(makeBotDocFile(freshDoc).id, () => makeBotDocFile(freshDoc));
          }
        })
        .catch((error) => {
          if (!optimisticDoc && source === "person") {
            toastManager.add({
              type: "error",
              title: "Couldn't open the doc",
              description: botErrorText(error),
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
        useBotReviewPanelStore.getState().closeReview();
        useBotWorkPanelStore.getState().setView(botId, "tab");
      }
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Couldn't create doc",
        description: botErrorText(error),
      });
    }
  }, [botId, pane, queryClient]);

  const onPanelAction = useCallback(
    (actionBotId: string, action: BotPanelAction) => {
      if (!pane) return;
      const store = useBotWorkPanelStore.getState();
      const activeView = store.viewByBot[actionBotId] ?? "tasks";
      const typingInPanel = Boolean(store.typingInPanelByBot[actionBotId]);
      const prevActiveId = pane.activeFileId;
      const activeTaskId =
        useBotReviewPanelStore.getState().task?.taskId ??
        store.selectedTaskByBot[actionBotId]?.taskId ??
        null;
      const prevDirty = Boolean(
        prevActiveId &&
          Object.values(useDocumentBufferStore.getState().entries).some((e) => e.dirty),
      );

      const actionTarget = {
        projectKey: botPanelThreadId(actionBotId),
        threadId: botPanelThreadId(actionBotId),
      };

      const finishOpen = (tabId: string | undefined, noticeKind: "task" | "report" | "doc" | "url") => {
        if (action.task_id && tabId) {
          store.linkTabToTask(tabId, {
            taskId: action.task_id,
            taskTitle: action.title,
            kind: action.kind === "report" ? "report" : "deliverable",
          });
        }
        const decision = decideAgentPanelAction({
          panelOpen: pane.open,
          activeView,
          activeTabId: prevActiveId,
          activeTaskId,
          incomingTabId: tabId ?? null,
          incomingTaskId: action.task_id ?? null,
          userTypingInPanel: typingInPanel,
          hasDirtyActiveEditor: prevDirty,
        });
        if (decision === "already_open") {
          // Document or task is already on screen: content refreshed quietly, no notice banner.
          return;
        }
        if (decision === "focus") {
          useBotReviewPanelStore.getState().closeReview();
          store.setView(actionBotId, noticeKind === "task" ? "tasks" : "tab");
          store.setPendingNotice(actionBotId, null);
        } else {
          // Keep the person's current tab or composer undisturbed; show an honest 1-click notice.
          if (activeView === "tab" && prevActiveId) {
            pane.setActiveFile(prevActiveId);
          }
          store.setView(actionBotId, activeView);
          store.setPendingNotice(actionBotId, {
            id: `${Date.now()}:${tabId ?? action.task_id ?? action.title}`,
            botId: actionBotId,
            title: action.title,
            kind: noticeKind,
            ...(tabId ? { tabId } : {}),
            ...(action.task_id ? { taskId: action.task_id } : {}),
          });
        }
      };

      if (action.kind === "task" && action.task_id) {
        const decision = decideAgentPanelAction({
          panelOpen: pane.open,
          activeView,
          activeTabId: prevActiveId,
          activeTaskId,
          incomingTabId: null,
          incomingTaskId: action.task_id,
          userTypingInPanel: typingInPanel,
          hasDirtyActiveEditor: prevDirty,
        });
        if (decision === "focus") {
          store.setSelectedTask(actionBotId, { botId: actionBotId, taskId: action.task_id });
          useBotReviewPanelStore.getState().showTask({ botId: actionBotId, taskId: action.task_id });
          if (!pane.open) pane.setOpen(true);
        }
        finishOpen(undefined, "task");
        return;
      }

      if (action.doc_id) {
        const tabId = botDocTabId(actionBotId, action.doc_id);
        void openDocFor(actionBotId, action.doc_id, "agent").then(() =>
          finishOpen(tabId, action.kind === "report" ? "report" : "doc"),
        );
        return;
      }

      if (action.url && isSafeDeliverableUrl(action.url)) {
        const file = makeAppFile({ url: absoluteUrl(action.url), name: action.title });
        pane.openFileForTarget(actionTarget, "chat", file, "agent");
        finishOpen(file.id, action.kind === "report" ? "report" : "url");
        return;
      }

      if (action.kind === "report" && action.task_id) {
        const taskId = action.task_id;
        void getSharedFluidBotsClient()
          .getTask(actionBotId, taskId)
          .then((detail) => {
            const resolved = resolveTaskReport(detail.task.report);
            if (!resolved) return;
            if (resolved.target.mode === "doc") {
              const tabId = botDocTabId(actionBotId, resolved.target.docId);
              void openDocFor(actionBotId, resolved.target.docId, "agent").then(() =>
                finishOpen(tabId, "report"),
              );
              return;
            }
            if (resolved.target.mode === "url") {
              const file = makeAppFile({ url: absoluteUrl(resolved.target.url), name: resolved.title });
              pane.openFileForTarget(actionTarget, "chat", file, "agent");
              finishOpen(file.id, "report");
              return;
            }
            const tabId = taskReportTabId(actionBotId, taskId);
            const reportFile: PreviewFile = {
              id: tabId,
              name: resolved.title,
              kind: "md",
              content: resolved.target.text,
              openedBy: "agent",
            };
            pane.openFileForTarget(actionTarget, "chat", reportFile, "agent");
            finishOpen(tabId, "report");
          })
          .catch(() => undefined);
      }
    },
    [openDocFor, pane],
  );

  useBotPanelAutoOpen({ botId, messages: input.messages, onAction: onPanelAction });

  useEffect(() => {
    if (!DEMO || !botId || typeof window === "undefined") return;
    const host = window as unknown as {
      __triggerDemoPanelAction?: (action: BotPanelAction) => void;
    };
    host.__triggerDemoPanelAction = (action) => onPanelAction(botId, action);
    return () => {
      delete host.__triggerDemoPanelAction;
    };
  }, [botId, onPanelAction]);

  const botPanelView = useBotWorkPanelStore((s) => (botId ? (s.viewByBot[botId] ?? "tasks") : "tasks"));
  const tabTaskLinks = useBotWorkPanelStore((s) => s.tabTaskLinkById);
  const activeTaskTitle = useBotWorkPanelStore((s) => (botId ? s.activeTaskTitleByBot[botId] : undefined));
  const storedSelectedTask = useBotWorkPanelStore((s) => (botId ? (s.selectedTaskByBot[botId] ?? null) : null));
  const reviewTask = useBotReviewPanelStore((s) => s.task);
  const selectedReviewTask = reviewTask && reviewTask.botId === botId ? reviewTask : storedSelectedTask;

  const inBotView = Boolean(target && pane?.currentChatThreadId === target.threadId);
  const files = inBotView && pane ? pane.files : [];
  const open = Boolean(inBotView && pane?.open);
  const activeTab =
    open && botPanelView === "tab"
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

  const activePanel = useMemo<BotActivePanelContext | null>(() => {
    if (!open) return null;
    if (botPanelView === "tasks") {
      if (selectedReviewTask && selectedReviewTask.botId === botId) {
        const cachedTasks = queryClient.getQueryData<readonly BotTask[]>(
          uno2QueryKeys.botTasks(selectedReviewTask.botId),
        );
        const allTasksMap = queryClient.getQueriesData<Record<string, readonly BotTask[]>>({
          queryKey: uno2QueryKeys.allBotTasks,
        });
        const fromBot = cachedTasks?.find((t) => t.id === selectedReviewTask.taskId);
        const fromAll = allTasksMap
          .flatMap(([, map]) => map?.[selectedReviewTask.botId] ?? [])
          .find((t) => t.id === selectedReviewTask.taskId);
        const resolvedTitle = activeTaskTitle || fromBot?.title || fromAll?.title || "Task";
        return {
          source: "task",
          task_id: selectedReviewTask.taskId,
          title: resolvedTitle,
        };
      }
      return null;
    }
    if (!activeTab || activeTab.id === detachedTabId) return null;
    const reportRef = parseTaskReportTabId(activeTab.id);
    if (reportRef) {
      return {
        source: "task",
        task_id: reportRef.taskId,
        title: activeTab.name,
        kind: "report",
      };
    }
    const liveDraft = activeBufferKey
      ? activeBufferEntry?.hasPendingSnapshot
        ? getLiveDocumentContent(activeBufferKey)
        : (activeBufferEntry?.draftContent ?? null)
      : null;
    const base =
      activeTab.botDoc && liveDraft !== null && liveDraft !== activeTab.content
        ? buildActivePanelContext({ ...activeTab, content: liveDraft }, cachedFileContent)
        : buildActivePanelContext(activeTab, liveDraft ?? cachedFileContent);
    if (!base) return null;
    const linked = tabTaskLinks[activeTab.id];
    return linked ? { ...base, task_id: linked.taskId } : base;
  }, [
    activeBufferEntry,
    activeBufferKey,
    activeTab,
    activeTaskTitle,
    botId,
    botPanelView,
    cachedFileContent,
    detachedTabId,
    open,
    queryClient,
    selectedReviewTask,
    tabTaskLinks,
  ]);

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
