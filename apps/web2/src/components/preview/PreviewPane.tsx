/**
 * Right side preview & native editing panel.
 *
 * Performance & zero-data-loss architecture:
 * - Uses referentially stable `usePreviewPaneActions()` + granular `usePreviewPaneSelector`.
 * - Drag-resize updates `aside` width directly via DOM ref during `pointermove` and
 *   commits React state ONCE on `pointerup` (60–120fps, zero re-renders while dragging).
 * - LRU Keep-Alive pool keeps up to 8 visited non-browser tabs mounted in CSS-hidden
 *   containers so Chat A ↔ Chat B and Tab A ↔ Tab B switching completes in <10ms with
 *   scroll, cursor, and live editor state 100% preserved.
 * - Lazy-imports heavy modules (`PanelFilesTab`, `MarkdownDocumentEditor`, `TableEditor`,
 *   `SpreadsheetPreviewBody`, `DocxPreviewBody`) to keep `xlsx`, `jszip`, and `turndown`
 *   out of the initial root bundle.
 * - Flushes all dirty buffers synchronously before hiding, opening review/launcher, or
 *   navigating to Full Screen.
 */
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  ArrowLeftIcon,
  ChevronDownIcon,
  ExpandIcon,
  FolderIcon,
  ListChecksIcon,
  Loader2Icon,
  Maximize2Icon,
  Minimize2Icon,
  PanelLeftOpenIcon,
  PinIcon,
  PlusIcon,
  XIcon,
} from "lucide-react";
import { Fragment, Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { DEMO } from "../../demo/demoFlag";
import {
  flushAllDocumentBuffers,
  getLiveDocumentContent,
} from "../../documentBuffer/documentBufferStore";
import { botDocId } from "../../documentBuffer/draftJournal";
import { useFeatureFlag } from "../../hooks/useFeatureFlags";
import { cn } from "../../lib/utils";
import { readLocalApi } from "../../localApi";
import { useOpenApp } from "../../navigation/useOpenApp";
import { useBotReviewPanelStore } from "../../uno2/botReviewPanelStore";
import { parseTaskReportTabId, useBotWorkPanelStore } from "../../uno2/botWorkPanelStore";
import { ownStorage } from "../../uno2/ownStorage";
import { usePanelCornerSlotStore } from "../../uno2/panelCornerSlot";
import type { BotActivePanelContext } from "../../uno2/types";
import { useFluidBots } from "../../uno2/useUno2Data";
import { summarizeWorkCounts } from "../../uno2/taskApp.logic";
import { CHAT_DOCK_INSET_VAR } from "../chat/chatDock.logic";
import { previewFileHasCodeEditor } from "../codeEditor/codeEditorPolicy";
import { usePanelFilesStore } from "../files/filesPanelTab";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { useSidebar } from "../ui/sidebar";
import { buildActivePanelContext } from "../uno2/botPanelContext";
import { BotWorkPanelTasks } from "../uno2/BotWorkPanelTasks";
import { DeliverablesShelfPanel } from "../uno2/DeliverablesShelfPanel";
import { PanelComposer } from "../uno2/PanelComposer";
import { TaskReportTabView } from "../uno2/TaskReportTabView";
import { tasksOfBot, useTaskApp } from "../uno2/useTaskApp";
import { BotDocNativeBody, BotDocPathBar } from "./BotDocPreview";
import { BotPanelTabStrip } from "./BotPanelTabStrip";
import { BrowserViews } from "./BrowserPane";
import { CodeFileView } from "./CodeFileView";
import { ComputerFileLocator } from "./ComputerFileLocator";
import { LiveBrowserView } from "./LiveBrowserView";
import { PanelLauncher } from "./PanelLauncher";
import { PanelTabStrip } from "./PanelTabStrip";
import { usePluginPanels } from "./PluginPanelChat";
import {
  HtmlBody,
  KIND_ICON,
  KIND_LABEL,
  MarkdownBody,
  MermaidBody,
  MetadataPlaceholder,
  PanelAppFrame,
  PluginPanelBody,
  SvgBody,
} from "./PreviewBodyRenderers";
import { ComputerFileBody } from "./PreviewDocumentEditor";
import {
  collectLiveNonBrowserTabs,
  PREVIEW_KEEP_ALIVE_MAX,
  updateKeepAlivePool,
} from "./PreviewKeepAlivePool";
import {
  DUAL_VIEW_KINDS,
  isAppTab,
  isBotDocTab,
  isBrowserTab,
  isFilesTab,
  isLiveBrowserTab,
  isPluginPanelTab,
  isTasksTab,
  makeFilesTabFile,
  type PreviewFile,
  usePreviewPaneActions,
  usePreviewPaneSelector,
} from "./PreviewPaneContext";
import { PathBar } from "./PreviewPathBar";
import { PreviewPinButton } from "./PreviewPinButton";
import { MemoizedScrollArea } from "./previewScrollArea";
import {
  PREVIEW_TAB_SCOPES,
  SCOPE_LABEL,
  SCOPE_MENU_LABEL,
  type PreviewTabScope,
} from "./previewTabScopes";
import { TasksTabBody, TasksTabName } from "./TasksTabBody";
import { useCurrentProjectName } from "./usePanelChats";

const LazyPanelFilesTab = lazy(() =>
  import("../files/PanelFilesTab").then((mod) => ({ default: mod.PanelFilesTab })),
);
const LazyCloudFileViewer = lazy(() =>
  import("../files2/CloudFileViewer").then((mod) => ({ default: mod.CloudFileViewer })),
);
const LazyCsvNativeTableEditor = lazy(() =>
  import("./TableEditor").then((mod) => ({ default: mod.CsvNativeTableEditor })),
);

const SCOPE_ICON: Record<PreviewTabScope, typeof FolderIcon | null> = {
  chat: null,
  project: FolderIcon,
  global: PinIcon,
};

const PREVIEW_WIDTH_STORAGE_KEY = "preview_pane_width";
const DEFAULT_PREVIEW_WIDTH = 32 * 16;
const MIN_PREVIEW_WIDTH = 22 * 16;

function readStoredWidth(): number {
  if (typeof window === "undefined") return DEFAULT_PREVIEW_WIDTH;
  try {
    const raw = ownStorage()?.getItem(PREVIEW_WIDTH_STORAGE_KEY) ?? null;
    if (!raw) return DEFAULT_PREVIEW_WIDTH;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : DEFAULT_PREVIEW_WIDTH;
  } catch {
    return DEFAULT_PREVIEW_WIDTH;
  }
}

function PanelTabLoading() {
  return (
    <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
      <Loader2Icon className="mr-2 size-4 animate-spin" />
      Loading…
    </div>
  );
}

/** Inline-content-only preview (snippets pinned from chat without a computer path). */
function InlineSnippetBody({ file, sourceView }: { file: PreviewFile; sourceView: boolean }) {
  if (sourceView && file.content) {
    return (
      <CodeFileView fileId={`${file.id}#source`} fileName={file.name} content={file.content} />
    );
  }
  switch (file.kind) {
    case "md":
      return (
        <MemoizedScrollArea fileId={file.id} className="h-full">
          <MarkdownBody file={file} content={file.content} />
        </MemoizedScrollArea>
      );
    case "mermaid":
      return <MermaidBody file={file} content={file.content} />;
    case "html":
      return <HtmlBody file={file} />;
    case "text":
      return <CodeFileView fileId={file.id} fileName={file.name} content={file.content} />;
    case "csv":
      return (
        <Suspense fallback={<PanelTabLoading />}>
          <LazyCsvNativeTableEditor
            key={file.id}
            file={file}
            effectiveEnvironmentId={null}
            initialContent={file.content}
          />
        </Suspense>
      );
    case "json": {
      let formatted = file.content;
      try {
        formatted = JSON.stringify(JSON.parse(file.content), null, 2);
      } catch {
        // Show raw JSON when invalid.
      }
      return (
        <CodeFileView fileId={file.id} fileName={file.name} content={formatted} language="json" />
      );
    }
    case "svg":
      return <SvgBody file={file} content={file.content} />;
    case "pdf":
      return (
        <MetadataPlaceholder file={file} label="PDF preview works only for files on the computer" />
      );
    case "xlsx":
      return (
        <MetadataPlaceholder
          file={file}
          label="Excel preview works only for files on the computer"
        />
      );
    case "docx":
      return (
        <MetadataPlaceholder
          file={file}
          label="Word preview works only for files on the computer"
        />
      );
    default:
      if (file.content) {
        return <CodeFileView fileId={file.id} fileName={file.name} content={file.content} />;
      }
      return <MetadataPlaceholder file={file} label="Format not supported" />;
  }
}

function Body({ file, isActive }: { readonly file: PreviewFile; readonly isActive: boolean }) {
  const currentChatEnvironmentId = usePreviewPaneSelector((s) => s.currentChatEnvironmentId);
  const sourceViewFileIds = usePreviewPaneSelector((s) => s.sourceViewFileIds);
  const effectiveEnvironmentId = file.environmentId ?? currentChatEnvironmentId ?? undefined;

  if (parseTaskReportTabId(file.id)) {
    return <TaskReportTabView file={file} />;
  }
  if (file.kind === "plugin-panel") {
    return <PluginPanelBody file={file} />;
  }
  if (file.kind === "app" && file.url) {
    return (
      <PanelAppFrame
        url={file.url}
        name={file.name}
        icon={file.content || null}
        environmentId={effectiveEnvironmentId ?? null}
      />
    );
  }
  if (file.kind === "live-browser") {
    return <LiveBrowserView file={file} />;
  }
  if (file.kind === "tasks") {
    return <TasksTabBody file={file} />;
  }
  if (isFilesTab(file)) {
    return (
      <Suspense fallback={<PanelTabLoading />}>
        <LazyPanelFilesTab file={file} active={isActive} />
      </Suspense>
    );
  }

  const sourceView =
    (DUAL_VIEW_KINDS.has(file.kind) || file.kind === "text") && sourceViewFileIds.includes(file.id);

  // BotDocs: always open natively editable (even when 0 bytes / empty content!).
  if (isBotDocTab(file)) {
    return (
      <BotDocNativeBody key={file.id} file={file} sourceView={sourceView} isActive={isActive} />
    );
  }

  // A project's file from the cloud: no computer is asked.
  if (file.cloudFile) {
    return (
      <Suspense fallback={<PanelTabLoading />}>
        <LazyCloudFileViewer
          key={file.id}
          cloudRef={file.cloudFile.ref}
          path={file.cloudFile.path}
          version={null}
        />
      </Suspense>
    );
  }

  // Computer files: always read from disk and open directly editable via DocumentBufferStore,
  // from the computer that has the file (a pin or a link may name another one).
  if (file.path && effectiveEnvironmentId) {
    return (
      <ComputerFileLocator
        key={file.id}
        file={file}
        environmentId={effectiveEnvironmentId}
        render={(environmentId) => (
          <ComputerFileBody
            key={`${file.id}:${environmentId}`}
            file={file.environmentId === environmentId ? file : { ...file, environmentId }}
            environmentId={environmentId}
            sourceView={sourceView}
            isActive={isActive}
          />
        )}
      />
    );
  }

  const hasInlineContent = Boolean(file.content) || Boolean(file.blobUrl);
  if (!hasInlineContent) {
    return <MetadataPlaceholder file={file} label="Nothing to preview" />;
  }
  return <InlineSnippetBody key={file.id} file={file} sourceView={sourceView} />;
}

async function showTabScopeMenu(input: {
  file: PreviewFile;
  scope: PreviewTabScope;
  movable: boolean;
  position: { x: number; y: number };
  setTabScope: (id: string, scope: PreviewTabScope) => void;
  closeFile: (id: string) => void;
}): Promise<void> {
  const items = [
    ...(input.movable ? PREVIEW_TAB_SCOPES : [])
      .filter((scope) => scope !== input.scope)
      .map((scope) => ({
        id: `scope:${scope}`,
        label: SCOPE_MENU_LABEL[scope],
      })),
    { id: "close", label: "Close tab" },
  ];
  const choice = await readLocalApi()?.contextMenu.show(items, input.position);
  if (!choice) return;
  if (choice === "close") {
    input.closeFile(input.file.id);
    return;
  }
  if (choice.startsWith("scope:")) {
    input.setTabScope(input.file.id, choice.slice("scope:".length) as PreviewTabScope);
  }
}

function LegacyTabStrip({
  files,
  activeId,
  onSelect,
}: {
  files: ReadonlyArray<PreviewFile>;
  activeId: string | null;
  onSelect: (id: string) => void;
}) {
  const { setTabScope, closeFile, toggleSourceView } = usePreviewPaneActions();
  const tabScopeById = usePreviewPaneSelector((s) => s.tabScopeById);
  const currentChatThreadId = usePreviewPaneSelector((s) => s.currentChatThreadId);

  return (
    <>
      {files.map((file, index) => {
        const Icon = KIND_ICON[file.kind];
        const isActive = file.id === activeId;
        const dualView = DUAL_VIEW_KINDS.has(file.kind) && !previewFileHasCodeEditor(file);
        const scope = tabScopeById[file.id] ?? "chat";
        const ScopeIcon = SCOPE_ICON[scope];
        const previousScope = index > 0 ? (tabScopeById[files[index - 1]!.id] ?? "chat") : scope;
        const startsGroup = index > 0 && previousScope !== scope;
        return (
          <Fragment key={file.id}>
            {startsGroup ? (
              <span aria-hidden className="mx-0.5 h-4 w-px shrink-0 bg-border" />
            ) : null}
            <button
              type="button"
              role="tab"
              aria-selected={isActive}
              data-preview-tab={file.id}
              onClick={() => onSelect(file.id)}
              onDoubleClick={() => {
                if (dualView) toggleSourceView(file.id);
              }}
              onContextMenu={(event) => {
                event.preventDefault();
                void showTabScopeMenu({
                  file,
                  scope,
                  movable: currentChatThreadId !== null && !isTasksTab(file),
                  position: { x: event.clientX, y: event.clientY },
                  setTabScope,
                  closeFile,
                });
              }}
              className={cn(
                "group inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs",
                isActive
                  ? "bg-accent text-accent-foreground"
                  : "text-muted-foreground hover:bg-accent/50",
              )}
              title={
                isTasksTab(file)
                  ? "Tasks and plan of this chat"
                  : `${KIND_LABEL[file.kind]} — ${file.name}\nKept in: ${SCOPE_LABEL[scope]} (right-click to change)${dualView ? "\nDouble-click: code ↔ preview" : ""}`
              }
            >
              <Icon className="size-3.5 shrink-0" />
              {ScopeIcon ? (
                <ScopeIcon
                  className={cn(
                    "size-3 shrink-0",
                    scope === "global" ? "text-primary" : "opacity-70",
                  )}
                />
              ) : null}
              <span className="max-w-[8rem] truncate">
                {isTasksTab(file) ? <TasksTabName file={file} /> : file.name}
              </span>
              <span
                role="button"
                tabIndex={0}
                className="rounded p-0.5 opacity-60 hover:bg-accent hover:opacity-100"
                onClick={(e) => {
                  e.stopPropagation();
                  closeFile(file.id);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    e.stopPropagation();
                    closeFile(file.id);
                  }
                }}
              >
                <XIcon className="size-3" />
              </span>
            </button>
          </Fragment>
        );
      })}
    </>
  );
}

export function PreviewPane({ suppressed = false }: { suppressed?: boolean }) {
  const {
    setActiveFile,
    closeFile,
    setOpen,
    togglePreviewLayoutMode,
    openBrowser,
    setWidth: setViewWidth,
    openFile,
    openFileForTarget,
  } = usePreviewPaneActions();

  const open = usePreviewPaneSelector((s) => s.open);
  const previewLayoutMode = usePreviewPaneSelector((s) => s.previewLayoutMode);
  const files = usePreviewPaneSelector((s) => s.files);
  const activeFileId = usePreviewPaneSelector((s) => s.activeFileId);
  const currentChatEnvironmentId = usePreviewPaneSelector((s) => s.currentChatEnvironmentId);
  const currentChatThreadId = usePreviewPaneSelector((s) => s.currentChatThreadId);
  const currentChatProjectId = usePreviewPaneSelector((s) => s.currentChatProjectId);
  const currentProjectKey = usePreviewPaneSelector((s) => s.currentProjectKey);
  const viewWidth = usePreviewPaneSelector((s) => s.width);
  const sheet = usePreviewPaneSelector((s) => s.panelIsSheet);
  const statesByScopeKey = usePreviewPaneSelector((s) => s.statesByScopeKey);

  const asideRef = useRef<HTMLElement | null>(null);
  const tabStripRef = useRef<HTMLDivElement | null>(null);
  const projectName = useCurrentProjectName(currentChatEnvironmentId, currentChatProjectId);
  const tabGroupsOn = useFeatureFlag("panelTabGroups");
  const chatDockOn = useFeatureFlag("fullscreenChatDock");
  const unoWorkV2 = useFeatureFlag("unoWorkV2");
  const botCornerClaimed = usePanelCornerSlotStore((state) => state.claimed);
  const setCornerSlotNode = usePanelCornerSlotStore((state) => state.setNode);
  const reviewOpen = useBotReviewPanelStore((state) => state.open);
  const closeReview = useBotReviewPanelStore((state) => state.closeReview);
  const showReviewTask = useBotReviewPanelStore((state) => state.showTask);
  const isBotThread = currentChatThreadId?.startsWith("bot:") === true;
  const activeBotId = isBotThread ? currentChatThreadId!.slice(4) : null;
  const botPanelView = useBotWorkPanelStore((s) =>
    activeBotId ? (s.viewByBot[activeBotId] ?? "tasks") : "tab",
  );
  const setBotPanelView = useBotWorkPanelStore((s) => s.setView);
  const setSelectedTask = useBotWorkPanelStore((s) => s.setSelectedTask);
  const reviewTask = useBotReviewPanelStore((state) => state.task);
  const reviewTab = useBotReviewPanelStore((state) => state.tab);
  const setReviewTab = useBotReviewPanelStore((state) => state.setTab);
  const proactivity = useFeatureFlag("proactivity");
  const pendingNotice = useBotWorkPanelStore((s) =>
    activeBotId ? (s.pendingNoticeByBot[activeBotId] ?? null) : null,
  );
  const setPendingNotice = useBotWorkPanelStore((s) => s.setPendingNotice);
  const tabTaskLinks = useBotWorkPanelStore((s) => s.tabTaskLinkById);
  const botsQuery = useFluidBots({ enabled: isBotThread });
  const activeBotProfile = useMemo(
    () => (activeBotId ? (botsQuery.data?.find((b) => b.id === activeBotId) ?? null) : null),
    [activeBotId, botsQuery.data],
  );
  const taskAppData = useTaskApp(isBotThread);
  const botTasksBadge = useMemo(() => {
    if (!activeBotId) return { working: 0, needsYou: 0 };
    const own = tasksOfBot(taskAppData, activeBotId);
    return summarizeWorkCounts(own.groups);
  }, [activeBotId, taskAppData]);

  // Sample data only: puts up as many tabs as a screenshot needs.
  useEffect(() => {
    if (!DEMO || !isBotThread || !activeBotId || typeof window === "undefined") return;
    const host = window as unknown as {
      __openDemoTabs?: (titles: readonly string[]) => void;
    };
    host.__openDemoTabs = (titles) => {
      const target = { projectKey: `bot:${activeBotId}`, threadId: `bot:${activeBotId}` };
      for (const existing of files) closeFile(existing.id);
      titles.forEach((title, idx) => {
        openFileForTarget(
          target,
          "chat",
          {
            id: `taskreport:${activeBotId}:demo_tab_${idx}`,
            name: title,
            kind: "md",
            content: `# ${title}\n\nSummary section for tab ${idx + 1}.`,
          },
          "person",
        );
      });
      if (titles.length > 0) setBotPanelView(activeBotId, "tab");
    };
    return () => {
      delete host.__openDemoTabs;
    };
  }, [activeBotId, closeFile, files, isBotThread, openFileForTarget, setBotPanelView]);

  const handleCornerSlotRef = useCallback(
    (node: HTMLDivElement | null) => {
      setCornerSlotNode(node);
    },
    [setCornerSlotNode],
  );

  const prevPaneOpenRef = useRef(open);
  useEffect(() => {
    const wasOpen = prevPaneOpenRef.current;
    prevPaneOpenRef.current = open;
    if ((!isBotThread || (wasOpen && !open)) && reviewOpen) {
      closeReview();
    }
  }, [closeReview, isBotThread, open, reviewOpen]);

  // Tasks asked for in one bot's window say nothing about the next one: it keeps its own view.
  const prevBotRef = useRef(activeBotId);
  useEffect(() => {
    const before = prevBotRef.current;
    prevBotRef.current = activeBotId;
    if (before && activeBotId && before !== activeBotId && reviewTask?.botId !== activeBotId) {
      closeReview();
    }
  }, [activeBotId, closeReview, reviewTask]);

  // Clicking the header pill or a task link sets `reviewOpen`: switch the pinned Tasks tab active.
  useEffect(() => {
    if (isBotThread && activeBotId && reviewOpen && useBotReviewPanelStore.getState().open) {
      if (reviewTask && reviewTask.botId === activeBotId) {
        setSelectedTask(activeBotId, reviewTask);
      }
      setBotPanelView(activeBotId, "tasks");
      setLauncherRequested(false);
    }
  }, [activeBotId, isBotThread, reviewOpen, reviewTask, setBotPanelView, setSelectedTask]);

  const panels = usePluginPanels();
  const [launcherRequested, setLauncherRequested] = useState(false);
  const [launcherFocusPending, setLauncherFocusPending] = useState(false);

  const openedRef = useRef({ open, threadId: currentChatThreadId });
  useEffect(() => {
    const previous = openedRef.current;
    openedRef.current = { open, threadId: currentChatThreadId };
    if (open && !previous.open && previous.threadId === currentChatThreadId && files.length === 0) {
      setLauncherFocusPending(true);
    }
  }, [open, currentChatThreadId, files.length]);

  useEffect(() => {
    setLauncherRequested(false);
    setLauncherFocusPending(false);
  }, [activeFileId, files.length, currentChatThreadId]);

  // Flush dirty buffers whenever the panel becomes suppressed, review opens, or launcher opens.
  const prevSuppressedRef = useRef(suppressed);
  useEffect(() => {
    if (!prevSuppressedRef.current && suppressed) {
      void flushAllDocumentBuffers({ reason: "panel-suppressed" });
    }
    prevSuppressedRef.current = suppressed;
  }, [suppressed]);

  useEffect(() => {
    if (reviewOpen || launcherRequested) {
      void flushAllDocumentBuffers({
        reason: reviewOpen ? "open-bot-review" : "open-panel-launcher",
      });
    }
  }, [launcherRequested, reviewOpen]);

  useEffect(() => {
    const strip = tabStripRef.current;
    if (!strip) return;
    const id = activeFileId ?? files[0]?.id;
    if (!id) return;
    const el = strip.querySelector(`[data-preview-tab="${CSS.escape(id)}"]`);
    el?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }, [activeFileId, files]);

  // ── 60–120fps Drag Resize via Direct DOM Mutation (Zero React Renders While Dragging) ──
  const { open: sidebarOpen, openMobile, isMobile, toggleSidebar } = useSidebar();
  const sidebarVisible = isMobile ? openMobile : sidebarOpen;
  const maxWidthRatio = sidebarVisible ? 0.6 : 0.8;
  const [defaultWidth, setDefaultWidth] = useState<number>(() => readStoredWidth());
  const committedWidth = viewWidth ?? defaultWidth;
  const [maxWidth, setMaxWidth] = useState<number>(() =>
    typeof window !== "undefined"
      ? Math.max(MIN_PREVIEW_WIDTH, window.innerWidth * maxWidthRatio)
      : 800,
  );
  const dragStateRef = useRef<{ startX: number; startWidth: number; currentWidth: number } | null>(
    null,
  );

  useEffect(() => {
    const updateMaxWidth = () => {
      setMaxWidth(Math.max(MIN_PREVIEW_WIDTH, window.innerWidth * maxWidthRatio));
    };
    updateMaxWidth();
    window.addEventListener("resize", updateMaxWidth);
    return () => window.removeEventListener("resize", updateMaxWidth);
  }, [maxWidthRatio]);

  const clampedWidth = Math.min(maxWidth, Math.max(MIN_PREVIEW_WIDTH, committedWidth));

  const persistWidth = useCallback(
    (next: number) => {
      const rounded = Math.round(next);
      setViewWidth(rounded);
      setDefaultWidth(rounded);
      if (typeof window === "undefined") return;
      try {
        ownStorage()?.setItem(PREVIEW_WIDTH_STORAGE_KEY, String(rounded));
      } catch {
        // Ignore storage errors.
      }
    },
    [setViewWidth],
  );

  const handleResizePointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return;
      event.preventDefault();
      const handle = event.currentTarget;
      handle.setPointerCapture(event.pointerId);
      dragStateRef.current = {
        startX: event.clientX,
        startWidth: clampedWidth,
        currentWidth: clampedWidth,
      };
      document.body.style.setProperty("cursor", "ew-resize");
      document.body.style.setProperty("user-select", "none");
    },
    [clampedWidth],
  );

  const handleResizePointerMove = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const state = dragStateRef.current;
      if (!state) return;
      const delta = state.startX - event.clientX;
      const next = Math.min(maxWidth, Math.max(MIN_PREVIEW_WIDTH, state.startWidth + delta));
      state.currentWidth = next;
      // Direct DOM update avoids React reconciliation on every pointer pixel.
      if (asideRef.current) {
        asideRef.current.style.width = `${next}px`;
      }
    },
    [maxWidth],
  );

  const handleResizePointerEnd = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const state = dragStateRef.current;
      if (!state) return;
      dragStateRef.current = null;
      const handle = event.currentTarget;
      if (handle.hasPointerCapture(event.pointerId)) {
        handle.releasePointerCapture(event.pointerId);
      }
      document.body.style.removeProperty("cursor");
      document.body.style.removeProperty("user-select");
      persistWidth(state.currentWidth);
    },
    [persistWidth],
  );

  const isFocusMode = !sheet && previewLayoutMode === "focus";
  const focusLeft = sidebarVisible ? "var(--sidebar-width)" : "0px";

  // If a bot user closed the last sibling tab, return gracefully to the pinned Tasks tab.
  useEffect(() => {
    if (isBotThread && activeBotId && botPanelView === "tab" && files.length === 0) {
      setBotPanelView(activeBotId, "tasks");
    }
  }, [activeBotId, botPanelView, files.length, isBotThread, setBotPanelView]);

  const paneVisible = !suppressed && open && (files.length > 0 || currentChatThreadId !== null);
  const showBotTasks =
    paneVisible &&
    isBotThread &&
    !launcherRequested &&
    (reviewOpen || botPanelView === "tasks" || files.length === 0);
  // Behind its flag, the shelf of finished things opens over Tasks.
  const showShelf = showBotTasks && reviewOpen && proactivity && reviewTab === "deliverables";
  const showLauncher =
    !showBotTasks &&
    paneVisible &&
    (launcherRequested || (!isBotThread && files.length === 0));

  const underlyingTab = files.find((f) => f.id === activeFileId) ?? files[0];
  const active = showBotTasks || showLauncher ? undefined : underlyingTab;

  /** What the box under a tab writes about; `live`: with the edits not saved yet. */
  const tabContext = (tab: PreviewFile, live: boolean): BotActivePanelContext | null => {
    const reportRef = parseTaskReportTabId(tab.id);
    if (reportRef) {
      return { source: "task", task_id: reportRef.taskId, title: tab.name, kind: "report" };
    }
    const written =
      live && tab.botDoc
        ? getLiveDocumentContent(botDocId(tab.botDoc.botId, tab.botDoc.docId))
        : null;
    const base = buildActivePanelContext(written === null ? tab : { ...tab, content: written });
    const linked = tabTaskLinks[tab.id];
    return base && linked ? { ...base, task_id: linked.taskId } : base;
  };

  // ── LRU Keep-Alive Pool (up to 8 non-browser tabs across chats/scopes for <10ms switches) ──
  const liveTabsMap = useMemo(
    () => collectLiveNonBrowserTabs(files, statesByScopeKey),
    [files, statesByScopeKey],
  );
  const [keepAliveIds, setKeepAliveIds] = useState<ReadonlyArray<string>>([]);
  useEffect(() => {
    setKeepAliveIds((prev) =>
      updateKeepAlivePool(
        prev,
        paneVisible ? active : undefined,
        liveTabsMap,
        PREVIEW_KEEP_ALIVE_MAX,
      ),
    );
  }, [active, liveTabsMap, paneVisible]);

  // Always include the active non-browser tab immediately on its first render (zero 1-frame delay).
  const mountedPoolTabs = useMemo(() => {
    const ids = new Set<string>(keepAliveIds);
    if (paneVisible && active && !isBrowserTab(active)) {
      ids.add(active.id);
    }
    const list: PreviewFile[] = [];
    for (const id of ids) {
      const tab = liveTabsMap.get(id);
      if (tab) list.push(tab);
    }
    return list;
  }, [active, keepAliveIds, liveTabsMap, paneVisible]);

  const navigate = useNavigate();
  const routerPathname = useLocation({ select: (location) => location.pathname });
  const { openHere } = useOpenApp();
  const fullScreenTarget =
    active && isAppTab(active) && active.url
      ? ({ type: "app", url: active.url } as const)
      : active && isFilesTab(active)
        ? ({ type: "files" } as const)
        : active &&
            active.path?.startsWith("/") &&
            !isBrowserTab(active) &&
            !isPluginPanelTab(active) &&
            !isLiveBrowserTab(active)
          ? ({ type: "file", path: active.path } as const)
          : null;

  const openFullScreen = () => {
    if (!active || !fullScreenTarget) return;
    // Synchronously capture & flush active edits BEFORE closing tab & navigating!
    void flushAllDocumentBuffers({ reason: "open-full-screen" });
    const activeEnvId = active.environmentId ?? currentChatEnvironmentId ?? null;
    if (fullScreenTarget.type === "files" || fullScreenTarget.type === "file") {
      if (!routerPathname.startsWith("/files")) {
        usePanelFilesStore.getState().setReturnTo({
          pathname: routerPathname,
          environmentId: activeEnvId,
          threadId: currentChatThreadId,
        });
      }
      // Hide the panel while in full-screen /files without destroying the open tab list
      // so returning via Back restores the user's open document tab cleanly.
      setOpen(false);
    } else {
      closeFile(active.id);
    }
    if (fullScreenTarget.type === "app") {
      openHere({ url: fullScreenTarget.url, name: active.name, icon: active.content || null });
      return;
    }
    if (fullScreenTarget.type === "files") {
      const place = usePanelFilesStore.getState().byTab[active.id] ?? {};
      const computer = place.computer ?? activeEnvId ?? undefined;
      void navigate({
        to: "/files",
        search: {
          ...(place.place ? {} : { place: "computer" as const }),
          ...(computer ? { computer } : {}),
          ...place,
        },
      });
      return;
    }
    const folder = fullScreenTarget.path.replace(/\/[^/]*$/, "") || "/";
    void navigate({
      to: "/files",
      search: {
        place: "computer",
        ...(activeEnvId ? { computer: activeEnvId } : {}),
        path: folder,
        file: fullScreenTarget.path,
      },
    });
  };

  const handleOpenAt = (path: string | null) => {
    if (!active) return;
    void flushAllDocumentBuffers({ reason: "open-parent-folder" });
    const fallback = active.path ? active.path.replace(/[\\/][^\\/]*$/, "") : null;
    const targetFolder = path ?? fallback ?? null;
    const envId = active.environmentId ?? currentChatEnvironmentId ?? null;
    if (envId) {
      const existingFilesTab = files.find(
        (candidate) => isFilesTab(candidate) && candidate.environmentId === envId,
      );
      const filesTab =
        existingFilesTab ?? makeFilesTabFile(envId, isBotThread ? null : currentChatThreadId);
      if (targetFolder) {
        usePanelFilesStore.getState().setPlace(filesTab.id, { path: targetFolder });
      }
      if (currentChatThreadId && !isBotThread) {
        openFileForTarget(
          { projectKey: currentProjectKey, threadId: currentChatThreadId },
          "chat",
          filesTab,
        );
      } else {
        openFile(filesTab);
      }
      return;
    }
    openBrowser({
      environmentId: envId,
      startPath: targetFolder,
    });
  };

  return (
    <aside
      ref={asideRef}
      aria-hidden={!paneVisible}
      className={cn(
        "flex flex-col overflow-hidden border-l border-border bg-background",
        paneVisible &&
          (sheet
            ? "fixed inset-0 z-50 border-l-0 pb-[env(safe-area-inset-bottom)]"
            : isFocusMode
              ? "fixed bottom-0 right-0 top-0 z-50 shadow-2xl"
              : "relative h-full shrink-0"),
        !paneVisible && "pointer-events-none fixed top-0 h-dvh opacity-0",
      )}
      style={
        paneVisible
          ? sheet
            ? undefined
            : isFocusMode
              ? chatDockOn
                ? { left: focusLeft, right: "var(--chat-dock-column-width, 0px)" }
                : { left: focusLeft }
              : { width: `${clampedWidth}px` }
          : { left: -10000, width: `${clampedWidth}px` }
      }
    >
      {paneVisible && !isFocusMode && !sheet ? (
        <div
          role="separator"
          aria-orientation="vertical"
          onPointerDown={handleResizePointerDown}
          onPointerMove={handleResizePointerMove}
          onPointerUp={handleResizePointerEnd}
          onPointerCancel={handleResizePointerEnd}
          className="absolute left-0 top-0 z-30 h-full w-1.5 -translate-x-1/2 cursor-ew-resize hover:bg-primary/30 active:bg-primary/50"
        />
      ) : null}
      <header
        className={cn(
          "relative z-40 flex h-9 min-w-0 shrink-0 items-center gap-1 overflow-hidden border-b border-border bg-card pr-2",
          unoWorkV2 && botCornerClaimed && !sheet && !isFocusMode && "h-12 pr-4 sm:pr-5",
          tabGroupsOn && "@container/panelhead",
          isFocusMode && "h-[52px] fullscreen:h-9 wco:h-[env(titlebar-area-height)]",
          sheet && "h-12 pt-[env(safe-area-inset-top)] pl-1 box-content",
          isFocusMode &&
            !sidebarVisible &&
            "pl-[78px] fullscreen:pl-2 wco:pl-[calc(env(titlebar-area-x)+1em)]",
          !paneVisible && "hidden",
        )}
      >
        {sheet ? (
          <Button
            variant="outline"
            onClick={() => setOpen(false)}
            data-testid="panel-back-to-chat"
            className="ml-1 shrink-0"
          >
            <ArrowLeftIcon />
            Back to chat
          </Button>
        ) : null}
        {isFocusMode && !sidebarVisible ? (
          <Button
            size="icon-xs"
            variant="ghost"
            onClick={toggleSidebar}
            aria-label="Show sidebar"
            title="Show sidebar"
            className="mr-1 shrink-0"
          >
            <PanelLeftOpenIcon />
          </Button>
        ) : null}
        <div
          ref={tabStripRef}
          className={cn(
            "scrollbar-hide flex min-w-0 flex-1 items-center gap-1 overflow-x-auto overflow-y-hidden pr-1 pl-2",
            isFocusMode && sidebarVisible && "pl-2",
            isFocusMode && !sidebarVisible && "pl-0 fullscreen:pl-2",
          )}
        >
          {isBotThread && activeBotId ? (
            <button
              type="button"
              role="tab"
              aria-selected={showBotTasks}
              data-testid="panel-tab-tasks-default"
              onClick={() => {
                setLauncherRequested(false);
                if (showBotTasks) {
                  setSelectedTask(activeBotId, null);
                  showReviewTask(null);
                } else {
                  setBotPanelView(activeBotId, "tasks");
                }
              }}
              className={cn(
                "inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs font-medium transition-colors",
                showBotTasks
                  ? "bg-accent text-accent-foreground"
                  : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
              )}
              title={
                botTasksBadge.working > 0 || botTasksBadge.needsYou > 0
                  ? [
                      botTasksBadge.working > 0 ? `${botTasksBadge.working} working` : null,
                      botTasksBadge.needsYou > 0 ? `${botTasksBadge.needsYou} for you` : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")
                  : "Tasks, workstreams, and deliverables"
              }
            >
              <ListChecksIcon className="size-3.5 shrink-0" />
              <span>Tasks</span>
              {botTasksBadge.working > 0 ? (
                <span
                  data-testid="panel-tab-tasks-working"
                  className="inline-flex items-center gap-1 text-2xs tabular-nums text-muted-foreground"
                >
                  <span aria-hidden className="size-1.5 rounded-full bg-emerald-500" />
                  {botTasksBadge.working}
                </span>
              ) : null}
              {botTasksBadge.needsYou > 0 ? (
                <span
                  data-testid="panel-tab-tasks-needs-you"
                  className="inline-flex items-center gap-1 text-2xs tabular-nums text-amber-600 dark:text-amber-400"
                >
                  <span aria-hidden className="size-1.5 rounded-full bg-amber-500" />
                  {botTasksBadge.needsYou}
                </span>
              ) : null}
            </button>
          ) : null}
          {isBotThread && files.length > 0 ? (
            <span aria-hidden className="mx-0.5 h-4 w-px shrink-0 bg-border" />
          ) : null}
          {isBotThread ? (
            <BotPanelTabStrip
              files={files}
              activeId={active?.id ?? null}
              kindIcon={KIND_ICON}
              kindLabel={KIND_LABEL}
              onSelect={(id) => {
                if (reviewOpen) closeReview();
                setLauncherRequested(false);
                if (activeBotId) setBotPanelView(activeBotId, "tab");
                setActiveFile(id);
              }}
            />
          ) : tabGroupsOn ? (
            <PanelTabStrip
              files={files}
              activeId={active?.id ?? null}
              projectName={projectName}
              kindIcon={KIND_ICON}
              kindLabel={KIND_LABEL}
              onSelect={(id) => {
                if (reviewOpen) closeReview();
                setLauncherRequested(false);
                if (activeBotId) setBotPanelView(activeBotId, "tab");
                setActiveFile(id);
              }}
            />
          ) : (
            <LegacyTabStrip
              files={files}
              activeId={active?.id ?? null}
              onSelect={(id) => {
                if (reviewOpen) closeReview();
                setLauncherRequested(false);
                if (activeBotId) setBotPanelView(activeBotId, "tab");
                setActiveFile(id);
              }}
            />
          )}
          {launcherRequested && (files.length > 0 || isBotThread) ? (
            <span className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-accent px-2 text-xs text-accent-foreground">
              <PlusIcon className="size-3.5 shrink-0" />
              New tab
              <button
                type="button"
                aria-label="Close new tab"
                onClick={() => setLauncherRequested(false)}
                className="rounded p-0.5 opacity-60 hover:bg-accent hover:opacity-100"
              >
                <XIcon className="size-3" />
              </button>
            </span>
          ) : null}
          {files.length > 0 || isBotThread ? (
            <button
              type="button"
              onClick={() => {
                if (reviewOpen) closeReview();
                setLauncherRequested(true);
                setLauncherFocusPending(true);
              }}
              aria-label="Open in the panel"
              title="Open in the panel: browser, files, apps, docs…"
              data-testid="panel-launcher-open"
              className="sticky right-0 z-10 inline-flex size-7 shrink-0 items-center justify-center overflow-hidden rounded-md bg-card text-muted-foreground before:pointer-events-none before:absolute before:inset-0 before:bg-accent before:opacity-0 hover:text-foreground hover:before:opacity-100 sm:size-6"
            >
              <PlusIcon className="relative size-3.5" />
            </button>
          ) : null}
        </div>
        <div
          data-testid="preview-pane-header-controls"
          className="relative z-10 flex shrink-0 items-center gap-0.5 bg-card pl-1"
        >
          {paneVisible &&
          active &&
          (isAppTab(active) || isBrowserTab(active) || isLiveBrowserTab(active)) ? (
            <PreviewPinButton file={active} className="relative me-1 shrink-0" />
          ) : null}
          {sheet ? (
            fullScreenTarget ? (
              <Button
                size="icon-sm"
                variant="ghost"
                onClick={openFullScreen}
                aria-label="Open full screen"
                title="Open full screen — leave the chat and give this the whole window"
                data-testid="preview-open-full-screen"
                className="relative shrink-0"
              >
                <ExpandIcon />
              </Button>
            ) : null
          ) : chatDockOn ? (
            <>
              {fullScreenTarget &&
              (fullScreenTarget.type === "files" || fullScreenTarget.type === "file") ? (
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={openFullScreen}
                  aria-label="Open full screen"
                  title="Open in full-screen Files"
                  data-testid="panel-files-expand"
                  className="relative shrink-0 gap-1 px-1.5 text-xs text-muted-foreground hover:text-foreground"
                >
                  <ExpandIcon className="size-3.5" />
                  <span className="hidden @xs/panelhead:inline">Full screen</span>
                </Button>
              ) : (
                <Button
                  size="icon-xs"
                  variant="ghost"
                  onClick={togglePreviewLayoutMode}
                  aria-label={isFocusMode ? "Exit full screen" : "Full screen"}
                  title={
                    isFocusMode ? "Exit full screen" : "Full screen — the chat stays at the bottom"
                  }
                  className="relative shrink-0"
                >
                  {isFocusMode ? <Minimize2Icon /> : <Maximize2Icon />}
                </Button>
              )}
              {fullScreenTarget ? (
                <Menu>
                  <MenuTrigger
                    render={
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label="More ways to open"
                        title="More ways to open"
                        data-testid="preview-open-full-screen-menu"
                        className="relative -ml-1 w-4 shrink-0 sm:w-4"
                      />
                    }
                  >
                    <ChevronDownIcon className="size-3" />
                  </MenuTrigger>
                  <MenuPopup align="end">
                    <MenuItem onClick={togglePreviewLayoutMode}>
                      {isFocusMode ? <Minimize2Icon /> : <Maximize2Icon />}
                      {isFocusMode ? "Exit full screen" : "Full screen with the chat"}
                    </MenuItem>
                    <MenuItem onClick={openFullScreen} data-testid="preview-open-full-screen">
                      <ExpandIcon />
                      {fullScreenTarget.type === "app"
                        ? "Open as an app — leave the chat"
                        : "Open in Files — leave the chat"}
                    </MenuItem>
                  </MenuPopup>
                </Menu>
              ) : null}
            </>
          ) : (
            <>
              {fullScreenTarget ? (
                <Button
                  size={
                    fullScreenTarget.type === "files" || fullScreenTarget.type === "file"
                      ? "xs"
                      : "icon-xs"
                  }
                  variant="ghost"
                  onClick={openFullScreen}
                  aria-label="Open full screen"
                  title="Open full screen — move to Files"
                  data-testid={
                    fullScreenTarget.type === "files" || fullScreenTarget.type === "file"
                      ? "panel-files-expand"
                      : "preview-open-full-screen"
                  }
                  className="relative shrink-0 gap-1 text-xs"
                >
                  <ExpandIcon className="size-3.5" />
                  {fullScreenTarget.type === "files" || fullScreenTarget.type === "file" ? (
                    <span className="hidden sm:inline">Full screen</span>
                  ) : null}
                </Button>
              ) : null}
              <Button
                size="icon-xs"
                variant="ghost"
                onClick={togglePreviewLayoutMode}
                aria-label={isFocusMode ? "Show sidebar" : "Focus preview"}
                title={isFocusMode ? "Show sidebar" : "Focus preview"}
                className="relative shrink-0"
              >
                {isFocusMode ? <Minimize2Icon /> : <Maximize2Icon />}
              </Button>
            </>
          )}
          {sheet || (unoWorkV2 && botCornerClaimed && !isFocusMode) ? null : (
            <Button
              size="icon-xs"
              variant="ghost"
              onClick={() => setOpen(false)}
              aria-label="Close panel"
              className="relative shrink-0"
            >
              <XIcon />
            </Button>
          )}
          {unoWorkV2 && !sheet && !isFocusMode && paneVisible ? (
            <>
              {botCornerClaimed ? (
                <span aria-hidden className="mx-1.5 h-4 w-px shrink-0 bg-border" />
              ) : null}
              <div
                ref={handleCornerSlotRef}
                data-testid="panel-corner-slot"
                className="no-drag flex shrink-0 items-center gap-1 empty:hidden"
              />
            </>
          ) : null}
        </div>
      </header>
      {paneVisible &&
      active &&
      !parseTaskReportTabId(active.id) &&
      !isBrowserTab(active) &&
      !isPluginPanelTab(active) &&
      !isAppTab(active) &&
      !isLiveBrowserTab(active) &&
      !isTasksTab(active) &&
      !isFilesTab(active) &&
      !active.cloudFile ? (
        isBotDocTab(active) ? (
          <BotDocPathBar file={active} />
        ) : (
          <PathBar file={active} onOpenAt={handleOpenAt} />
        )
      ) : null}
      {paneVisible && isBotThread && activeBotId && pendingNotice ? (
        <div
          data-testid="panel-agent-open-notice"
          className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-muted/45 px-3 py-1.5 text-xs"
        >
          <span className="min-w-0 truncate text-muted-foreground">
            {activeBotProfile?.name ?? "Bot"} has{" "}
            <span className="font-medium text-foreground">{pendingNotice.title}</span> ready
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              data-testid="panel-agent-notice-open"
              onClick={() => {
                if (pendingNotice.kind === "task" && pendingNotice.taskId) {
                  showReviewTask({ botId: activeBotId, taskId: pendingNotice.taskId });
                  setBotPanelView(activeBotId, "tasks");
                } else if (pendingNotice.tabId) {
                  if (reviewOpen) closeReview();
                  setLauncherRequested(false);
                  setActiveFile(pendingNotice.tabId);
                  setBotPanelView(activeBotId, "tab");
                }
                setPendingNotice(activeBotId, null);
              }}
              className="cursor-pointer rounded-md border border-border bg-background px-2 py-0.5 text-2xs font-medium text-foreground transition-colors hover:bg-muted"
            >
              Open
            </button>
            <button
              type="button"
              aria-label="Dismiss notice"
              onClick={() => setPendingNotice(activeBotId, null)}
              className="cursor-pointer rounded p-0.5 text-muted-foreground hover:text-foreground"
            >
              <XIcon className="size-3" />
            </button>
          </div>
        </div>
      ) : null}
      <div
        className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
        data-preview-pane-body="true"
        style={isFocusMode ? { paddingBottom: `var(${CHAT_DOCK_INSET_VAR}, 0px)` } : undefined}
      >
        {showShelf ? (
          <DeliverablesShelfPanel onCloseOverlay={() => setReviewTab("review")} />
        ) : showBotTasks && activeBotId ? (
          <BotWorkPanelTasks key={activeBotId} botId={activeBotId} />
        ) : null}
        {showLauncher ? (
          <PanelLauncher
            panels={panels}
            takeFocus={launcherFocusPending}
            onFocusTaken={() => setLauncherFocusPending(false)}
            onOpenedTab={() => {
              setLauncherRequested(false);
              if (activeBotId) setBotPanelView(activeBotId, "tab");
            }}
            onOpenedElsewhere={() => {
              if (files.length === 0 && !isBotThread) setOpen(false);
              else setLauncherRequested(false);
            }}
            onDismiss={() => {
              if (files.length === 0 && !isBotThread) setOpen(false);
              else setLauncherRequested(false);
            }}
          />
        ) : null}
        <div
          className={
            showBotTasks || showLauncher
              ? "hidden"
              : "relative min-h-0 min-w-0 flex-1 overflow-hidden"
          }
        >
          {mountedPoolTabs.map((tab) => {
            const isCurrent =
              paneVisible && !showBotTasks && !showLauncher && active?.id === tab.id;
            return (
              <div
                key={tab.id}
                data-preview-keepalive={tab.id}
                aria-hidden={!isCurrent}
                className={
                  isCurrent
                    ? "h-full min-h-0 w-full min-w-0 overflow-hidden"
                    : "hidden overflow-hidden"
                }
              >
                <Body file={tab} isActive={isCurrent} />
              </div>
            );
          })}
          <BrowserViews activeId={active?.id ?? null} />
        </div>
        {paneVisible && isBotThread && activeBotId && !showBotTasks && !showLauncher && active ? (
          <PanelComposer
            botId={activeBotId}
            botName={activeBotProfile?.name ?? "Bot"}
            draftKey={`${activeBotId}|tab:${active.id}`}
            context={tabContext(active, false)}
            readContext={() => tabContext(active, true)}
          />
        ) : null}
      </div>
    </aside>
  );
}
