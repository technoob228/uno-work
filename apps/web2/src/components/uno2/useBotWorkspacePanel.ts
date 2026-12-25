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
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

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

type AgentTabKind = "task" | "report" | "doc" | "url";

/** The person's words in this document are not saved yet, or another version came meanwhile. */
function isUnsaved(file: PreviewFile | undefined): boolean {
  if (!file?.botDoc) return false;
  const entry =
    useDocumentBufferStore.getState().entries[botDocId(file.botDoc.botId, file.botDoc.docId)];
  return Boolean(entry && (entry.dirty || entry.hasPendingSnapshot || entry.conflict));
}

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
    async (
      docBotId: string,
      docId: string,
      source: PanelOpenSource,
      /** Puts the tab up; the bot's own opens first look at what the person is doing. */
      showTab?: (file: PreviewFile) => void,
    ) => {
      if (!pane) return;
      const docTarget = {
        projectKey: botPanelThreadId(docBotId),
        threadId: botPanelThreadId(docBotId),
      };

      const show = (doc: BotDoc) => {
        if (showTab) return showTab(makeBotDocFile(doc));
        pane.openFileForTarget(docTarget, "chat", makeBotDocFile(doc), source);
        if (source === "person") {
          useBotReviewPanelStore.getState().closeReview();
          useBotWorkPanelStore.getState().setView(docBotId, "tab");
        }
      };

      // Open immediately from React Query cache (or optimistic summary) — zero blocking wait!
      const cachedDoc = queryClient.getQueryData<BotDoc>(uno2QueryKeys.botDoc(docBotId, docId));
      const summary = cachedDoc
        ? null
        : (queryClient
            .getQueryData<readonly BotDocSummary[]>(uno2QueryKeys.botDocs(docBotId))
            ?.find((item) => item.id === docId) ?? null);
      const optimisticDoc = cachedDoc ?? (summary ? summaryToOptimisticDoc(summary) : null);

      if (optimisticDoc) show(optimisticDoc);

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
            show(freshDoc);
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

  // What is on screen when the bot's document has loaded, not when it was asked for.
  const paneRef = useRef(pane);
  useEffect(() => {
    paneRef.current = pane;
  }, [pane]);

  const onPanelAction = useCallback((actionBotId: string, action: BotPanelAction) => {
    const target = {
      projectKey: botPanelThreadId(actionBotId),
      threadId: botPanelThreadId(actionBotId),
    };
    const notice = (kind: AgentTabKind, more: { tabId?: string; taskId?: string }) =>
      useBotWorkPanelStore.getState().setPendingNotice(actionBotId, {
        id: `${Date.now()}:${more.tabId ?? more.taskId ?? action.title}`,
        botId: actionBotId,
        title: action.title,
        kind,
        ...more,
      });
    /** What to do with the thing, looking at the panel as it is right now. */
    const decide = (tabId: string | null) => {
      const now = paneRef.current;
      const store = useBotWorkPanelStore.getState();
      const view = store.viewByBot[actionBotId] ?? "tasks";
      const task = useBotReviewPanelStore.getState().task ?? store.selectedTaskByBot[actionBotId];
      // The person went to another chat meanwhile: nothing there may move.
      if (!now || now.currentChatThreadId !== target.threadId) return "elsewhere";
      return decideAgentPanelAction({
        panelOpen: now.open,
        activeView: view,
        activeTabId: now.activeFileId,
        activeTaskId: task?.botId === actionBotId ? task.taskId : null,
        incomingTabId: tabId,
        incomingTaskId: action.task_id ?? null,
        userTypingInPanel: Boolean(store.typingInPanelByBot[actionBotId]),
        hasDirtyActiveEditor: view === "tab" && isUnsaved(now.files.find((file) => file.id === now.activeFileId)),
      });
    };

    const showTab = (file: PreviewFile, kind: AgentTabKind) => {
      const now = paneRef.current;
      if (!now) return;
      const store = useBotWorkPanelStore.getState();
      const decision = decide(file.id);
      const before = now.activeFileId;
      now.openFileForTarget(target, "chat", file, "agent");
      if (action.task_id) {
        store.linkTabToTask(file.id, {
          taskId: action.task_id,
          taskTitle: action.title,
          kind: action.kind === "report" ? "report" : "deliverable",
        });
      }
      if (decision === "already_open") return;
      if (decision === "focus") {
        useBotReviewPanelStore.getState().closeReview();
        store.setView(actionBotId, "tab");
        store.setPendingNotice(actionBotId, null);
        return;
      }
      if (decision === "notify" && before) now.setActiveFile(before);
      notice(kind, { tabId: file.id, ...(action.task_id ? { taskId: action.task_id } : {}) });
    };
    const showDoc = (docId: string, kind: AgentTabKind) =>
      void openDocFor(actionBotId, docId, "agent", (file) => showTab(file, kind));
    const showUrl = (url: string, name: string, kind: AgentTabKind) =>
      showTab(makeAppFile({ url: absoluteUrl(url), name }), kind);

    if (action.kind === "task" && action.task_id) {
      const location = { botId: actionBotId, taskId: action.task_id };
      const decision = decide(null);
      if (decision === "already_open") return;
      if (decision !== "focus") return notice("task", { taskId: action.task_id });
      const store = useBotWorkPanelStore.getState();
      store.setSelectedTask(actionBotId, location);
      store.setView(actionBotId, "tasks");
      store.setPendingNotice(actionBotId, null);
      useBotReviewPanelStore.getState().showTask(location);
      const now = paneRef.current;
      // A phone's panel covers the chat: the bot offers there, the person opens.
      if (now?.panelIsSheet && !now.open) return notice("task", { taskId: action.task_id });
      if (now && !now.open) now.setOpen(true);
      return;
    }
    const kind = action.kind === "report" ? "report" : null;
    if (action.doc_id) return showDoc(action.doc_id, kind ?? "doc");
    if (action.url) {
      if (isSafeDeliverableUrl(action.url)) showUrl(action.url, action.title, kind ?? "url");
      return;
    }
    if (action.kind === "report" && action.task_id) {
      const taskId = action.task_id;
      void getSharedFluidBotsClient()
        .getTask(actionBotId, taskId)
        .then(({ task }) => {
          const report = resolveTaskReport(task.report);
          if (!report) return;
          if (report.target.mode === "doc") return showDoc(report.target.docId, "report");
          if (report.target.mode === "url") {
            return showUrl(report.target.url, report.title, "report");
          }
          showTab(
            {
              id: taskReportTabId(actionBotId, taskId),
              name: report.title,
              kind: "md",
              content: report.target.text,
            },
            "report",
          );
        })
        // The report stays one click away on the task's page.
        .catch(() => undefined);
    }
  }, [openDocFor]);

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

  // The tab, or the task, whose × was pressed in the chat's box.
  const [detachedTabId, setDetachedTabId] = useState<string | null>(null);
  const activeTabId =
    activeTab?.id ??
    (open && botPanelView === "tasks" && selectedReviewTask
      ? `task:${selectedReviewTask.taskId}`
      : null);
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
      if (activeTabId === detachedTabId) return null;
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
    activeTabId,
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
