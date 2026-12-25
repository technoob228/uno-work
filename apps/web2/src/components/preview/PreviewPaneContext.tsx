import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type { BrowserLivePage, EnvironmentId, ProjectId } from "@t3tools/contracts";
import { BROWSER_LIVE_SETUP_PAGE_ID } from "@t3tools/contracts";

import { DEMO, demoHooks, useDemoSwitch } from "../../demo/demoFlag";
import {
  FILE_PATH_CHANGED_EVENT,
  flushAllDocumentBuffers,
} from "../../documentBuffer/documentBufferStore";
import { useBotReviewPanelStore } from "../../uno2/botReviewPanelStore";
import type { BotDoc, BotDocKind } from "../../uno2/types";
import { useFeatureFlag } from "../../hooks/useFeatureFlags";
import { useIsMobile } from "../../hooks/useMediaQuery";
import { recordFileOpened } from "../files/filesApi";
import { liveBrowserTabId, liveBrowserTabName } from "./browserLiveStore";
import { browserTabNameForUrl, normalizeBrowserUrl } from "./browserUrl";
import { forgetScrollPosition } from "./previewScrollMemory";
import {
  applyPreviewBucketPatch,
  carryPanelOnChatSwitch,
  clearPanelNews,
  closeTab,
  collectVisibleTabs,
  DEFAULT_PREVIEW_BUCKET_STATE,
  dropChatBuckets,
  effectivePreviewLayoutMode,
  EMPTY_BROWSER_CONTEXT,
  findTabScopeKey,
  getPreviewBucketState,
  isPanelOpen,
  moveTabScope,
  openBrowserTab,
  openTab,
  resolvePanelView,
  setPanelOpen,
  togglePanelOpen,
  updatePanelView,
  updateTab,
  type OpenTabOptions,
  type PanelOpenSource,
  type PreviewBucketState,
  type PreviewStates,
} from "./previewPanelState";
import {
  collectPersistableTabs,
  readPersistedTabs,
  readPinnedPanelOpen,
  restoreTabs,
  writePersistedTabs,
  writePinnedPanelOpen,
  type PersistedTabBuckets,
} from "./previewTabPersistence";
import {
  GLOBAL_SCOPE_KEY,
  projectScopeKey,
  visibleScopeKeys,
  type PreviewTabScope,
  type PreviewTabTarget,
} from "./previewTabScopes";

// Монотонный счётчик id браузерных вкладок: вкладки с одинаковым URL можно
// открыть повторно после закрытия, поэтому id не выводится из URL.
let browserTabCounter = 0;

const PERSIST_DEBOUNCE_MS = 250;

export type PreviewFileKind =
  | "md"
  | "mermaid"
  | "html"
  | "pdf"
  | "xlsx"
  | "docx"
  | "csv"
  | "json"
  | "image"
  | "svg"
  | "text"
  | "browser"
  | "live-browser"
  | "plugin-panel"
  | "app"
  | "tasks"
  | "files"
  | "unknown";

export interface PreviewFile {
  id: string;
  name: string;
  kind: PreviewFileKind;
  content: string;
  blobUrl?: string;
  path?: string;
  projectCwd?: string;
  /**
   * Логический проект, из которого вкладку открыли. Уровень вкладки живёт в
   * бакете, а проект нужен отдельно: браузерная вкладка чата/глобального уровня
   * всё равно должна брать cookies-партицию и сохранённые креды своего проекта.
   */
  projectKey?: string;
  environmentId?: EnvironmentId;
  /** Текущий URL для вкладок `kind === "browser"`. Пустая строка = новая вкладка. */
  url?: string;
  /** Страница браузера машины для вкладок `kind === "live-browser"` (browserLive). */
  livePageId?: string;
  /** Вкладку открыл агент (а не человек) — маленький значок в ряду вкладок. */
  openedBy?: "agent";
  /** A bot's cloud doc (not a file of a computer): edited and saved through the bot service. */
  botDoc?: PreviewBotDocMeta;
  /** A project's file from the account's cloud (not of a computer): it opens with all of them off. */
  cloudFile?: { readonly ref: string; readonly path: string };
}

/** Where a cloud bot doc tab saves to, and which version it shows. */
export interface PreviewBotDocMeta {
  readonly botId: string;
  readonly docId: string;
  readonly docKind: BotDocKind;
  readonly version: number;
  readonly updatedBy?: "bot" | "user";
  readonly language?: string;
}

export function botDocTabId(botId: string, docId: string): string {
  return `botdoc:${botId}:${docId}`;
}

export function isBotDocTab(
  file: Pick<PreviewFile, "botDoc">,
): file is Pick<PreviewFile, "botDoc"> & { botDoc: PreviewBotDocMeta } {
  return file.botDoc !== undefined;
}

/** A project's cloud file as a panel tab: one tab per file. */
export function makeCloudFileTab(file: {
  readonly ref: string;
  readonly path: string;
}): PreviewFile {
  const name = file.path.slice(file.path.lastIndexOf("/") + 1);
  return {
    id: `cloudfile:${file.ref}:${file.path}`,
    name,
    kind: detectFileKind(name),
    content: "",
    cloudFile: { ref: file.ref, path: file.path },
  };
}

const BOT_DOC_PREVIEW_KIND: Readonly<Record<BotDocKind, PreviewFileKind>> = {
  markdown: "md",
  html: "html",
  csv: "csv",
  code: "text",
};

/** A bot's cloud doc as a panel tab: one tab per doc, the same id for every version. */
export function makeBotDocFile(doc: BotDoc): PreviewFile {
  return {
    id: botDocTabId(doc.bot_id, doc.id),
    name: doc.title,
    kind: BOT_DOC_PREVIEW_KIND[doc.kind],
    content: doc.content,
    botDoc: {
      botId: doc.bot_id,
      docId: doc.id,
      docKind: doc.kind,
      version: doc.version,
      updatedBy: doc.updated_by,
      ...(doc.language ? { language: doc.language } : {}),
    },
  };
}

export function isBrowserTab(file: Pick<PreviewFile, "kind">): boolean {
  return file.kind === "browser";
}

export function isLiveBrowserTab(file: Pick<PreviewFile, "kind">): boolean {
  return file.kind === "live-browser";
}

export function makeLiveBrowserFile(input: {
  environmentId: EnvironmentId;
  page: BrowserLivePage;
  projectKey?: string;
}): PreviewFile {
  return {
    id: liveBrowserTabId(input.environmentId, input.page.pageId),
    name: liveBrowserTabName(input.page),
    kind: "live-browser",
    content: "",
    url: input.page.url,
    livePageId: input.page.pageId,
    environmentId: input.environmentId,
    ...(input.projectKey ? { projectKey: input.projectKey } : {}),
  };
}

export function makeBrowserSetupFile(input: {
  environmentId: EnvironmentId;
  projectKey?: string;
}): PreviewFile {
  return {
    id: liveBrowserTabId(input.environmentId, BROWSER_LIVE_SETUP_PAGE_ID),
    name: "Browser",
    kind: "live-browser",
    content: "",
    url: "",
    livePageId: BROWSER_LIVE_SETUP_PAGE_ID,
    environmentId: input.environmentId,
    ...(input.projectKey ? { projectKey: input.projectKey } : {}),
  };
}

export function isPluginPanelTab(file: Pick<PreviewFile, "kind">): boolean {
  return file.kind === "plugin-panel";
}

export function isRecordableFileTab(file: Pick<PreviewFile, "kind" | "path">): boolean {
  return (
    !!file.path?.startsWith("/") &&
    file.kind !== "browser" &&
    file.kind !== "live-browser" &&
    file.kind !== "plugin-panel" &&
    file.kind !== "app"
  );
}

export function isAppTab(file: Pick<PreviewFile, "kind">): boolean {
  return file.kind === "app";
}

export function makeAppFile(input: {
  url: string;
  name: string;
  icon?: string | null;
}): PreviewFile {
  let origin = input.url;
  try {
    const parsed = new URL(input.url);
    origin =
      DEMO && typeof window !== "undefined" && parsed.origin === window.location.origin
        ? `${parsed.origin}${parsed.pathname}`
        : parsed.origin;
  } catch {
    // keep the raw address as the id
  }
  return {
    id: `app:${origin}`,
    name: input.name,
    kind: "app",
    content: input.icon ?? "",
    url: input.url,
  };
}

export function isTabShown(
  view: {
    readonly open: boolean;
    readonly files: ReadonlyArray<Pick<PreviewFile, "id">>;
    readonly activeFileId: string | null;
  },
  id: string,
): boolean {
  if (!view.open || !view.files.some((file) => file.id === id)) return false;
  const shownId = view.files.some((file) => file.id === view.activeFileId)
    ? view.activeFileId
    : (view.files[0]?.id ?? null);
  return shownId === id;
}

const TASKS_TAB_ID_PREFIX = "tasks:";

export function isTasksTab(file: Pick<PreviewFile, "kind">): boolean {
  return file.kind === "tasks";
}

export function tasksTabId(threadId: string): string {
  return `${TASKS_TAB_ID_PREFIX}${threadId}`;
}

export function makeTasksFile(input: {
  threadId: string;
  environmentId: EnvironmentId;
  label: string;
}): PreviewFile {
  return {
    id: tasksTabId(input.threadId),
    name: input.label,
    kind: "tasks",
    content: "",
    environmentId: input.environmentId,
  };
}

export function threadIdFromTasksFile(file: Pick<PreviewFile, "id" | "kind">): string | null {
  if (!isTasksTab(file) || !file.id.startsWith(TASKS_TAB_ID_PREFIX)) return null;
  const threadId = file.id.slice(TASKS_TAB_ID_PREFIX.length);
  return threadId.length > 0 ? threadId : null;
}

const FILES_TAB_ID_PREFIX = "files:";

export function isFilesTab(file: Pick<PreviewFile, "kind">): boolean {
  return file.kind === "files";
}

export function filesTabId(environmentId: EnvironmentId, threadId: string | null = null): string {
  return `${FILES_TAB_ID_PREFIX}${environmentId}${threadId ? `:chat:${threadId}` : ""}`;
}

export function makeFilesTabFile(
  environmentId: EnvironmentId,
  threadId: string | null = null,
): PreviewFile {
  return {
    id: filesTabId(environmentId, threadId),
    name: "Files",
    kind: "files",
    content: "",
    environmentId,
  };
}

const PLUGIN_PANEL_ID_PREFIX = "plugin-panel:";

export function makePluginPanelFile(pluginId: string, title: string): PreviewFile {
  return {
    id: `${PLUGIN_PANEL_ID_PREFIX}${pluginId}`,
    name: title,
    kind: "plugin-panel",
    content: "",
    url: `/api/plugins/${encodeURIComponent(pluginId)}/panel/`,
  };
}

export function pluginIdFromPanelFile(file: Pick<PreviewFile, "id" | "kind">): string | null {
  if (!isPluginPanelTab(file) || !file.id.startsWith(PLUGIN_PANEL_ID_PREFIX)) return null;
  const pluginId = file.id.slice(PLUGIN_PANEL_ID_PREFIX.length);
  return pluginId.length > 0 ? pluginId : null;
}

export interface BrowserContext {
  environmentId: EnvironmentId | null;
  startPath: string | null;
}

/** Reactive data slice of the preview panel (read via selector or tracked `usePreviewPane`). */
export interface PreviewPaneDataState {
  open: boolean;
  previewLayoutMode: "sidebar" | "focus";
  files: ReadonlyArray<PreviewFile>;
  activeFileId: string | null;
  browserOpen: boolean;
  browserContext: BrowserContext;
  editingFileId: string | null;
  sourceViewFileIds: ReadonlyArray<string>;
  unseenCount: number;
  unseenTab: PreviewFile | null;
  panelIsSheet: boolean;
  width: number | null;
  currentProjectKey: string;
  currentChatProjectCwd: string | null;
  currentChatProjectId: ProjectId | null;
  currentChatEnvironmentId: EnvironmentId | null;
  currentChatThreadId: string | null;
  tabScopeById: Readonly<Record<string, PreviewTabScope>>;
  statesByScopeKey: Readonly<Record<string, PreviewBucketState>>;
}

/** Referentially stable actions (NEVER change identity across panel/chat updates). */
export interface PreviewPaneActions {
  clearUnseen: () => void;
  setWidth: (width: number) => void;
  toggleSourceView: (id: string) => void;
  setOpen: (open: boolean) => void;
  toggleOpen: () => void;
  setPreviewLayoutMode: (mode: "sidebar" | "focus") => void;
  togglePreviewLayoutMode: () => void;
  openFile: (file: PreviewFile) => void;
  openFileForTarget: (
    target: PreviewTabTarget,
    scope: PreviewTabScope,
    file: PreviewFile,
    source?: PanelOpenSource,
  ) => void;
  openAppTab: (file: PreviewFile) => void;
  queueAppTab: (file: PreviewFile, threadId: string) => void;
  openUrl: (url?: string) => void;
  openUrlForTarget: (
    target: PreviewTabTarget,
    scope: PreviewTabScope,
    url?: string,
    source?: PanelOpenSource,
  ) => void;
  updateBrowserTab: (scopeKey: string, id: string, patch: { url?: string; name?: string }) => void;
  setTabScope: (id: string, scope: PreviewTabScope, beforeId?: string | null) => void;
  closeFile: (id: string) => void;
  dropChats: (threadIds: ReadonlyArray<string>) => void;
  setActiveFile: (id: string) => void;
  openBrowser: (context: BrowserContext) => void;
  closeBrowser: () => void;
  startEditing: (id: string) => void;
  cancelEditing: () => void;
  applyEditedContent: (id: string, content: string) => void;
  updateFile: (id: string, updater: (file: PreviewFile) => PreviewFile) => void;
  setCurrentChatContext: (context: {
    projectKey: string | null;
    projectCwd: string | null;
    projectId: ProjectId | null;
    environmentId: EnvironmentId | null;
    threadId: string | null;
  }) => void;
  leaveChat: (threadId: string) => void;
}

export type PreviewPaneState = PreviewPaneDataState & PreviewPaneActions;

export const NO_PROJECT_KEY = "__no_project__";

/** Формат, у которых есть и rendered-превью, и осмысленный исходник. */
export const DUAL_VIEW_KINDS: ReadonlySet<PreviewFileKind> = new Set<PreviewFileKind>([
  "md",
  "mermaid",
  "html",
  "svg",
  "csv",
  "json",
]);

export function toggleSourceViewIds(ids: ReadonlyArray<string>, id: string): ReadonlyArray<string> {
  return ids.includes(id) ? ids.filter((existing) => existing !== id) : [...ids, id];
}

function initialStates(): Record<string, PreviewBucketState> {
  const restored = restoreTabs(readPersistedTabs());
  const states: Record<string, PreviewBucketState> = {};
  for (const [scopeKey, files] of Object.entries(restored)) {
    if (files.length === 0) continue;
    states[scopeKey] = { ...DEFAULT_PREVIEW_BUCKET_STATE, files };
    for (const file of files) {
      const suffix = Number.parseInt(file.id.replace("browser-", ""), 10);
      if (Number.isFinite(suffix) && suffix > browserTabCounter) browserTabCounter = suffix;
    }
  }
  if (DEMO) {
    const seed = (
      demoHooks.previewInitialStates as (() => Record<string, PreviewBucketState>) | undefined
    )?.();
    if (seed) Object.assign(states, seed);
  }
  if (readPinnedPanelOpen()) {
    states[GLOBAL_SCOPE_KEY] = {
      ...getPreviewBucketState(states, GLOBAL_SCOPE_KEY),
      open: true,
      viewTouched: true,
    };
  }
  return states;
}

function sameFilesShallow(a: ReadonlyArray<PreviewFile>, b: ReadonlyArray<PreviewFile>): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function sameScopeMapShallow(
  a: Readonly<Record<string, PreviewTabScope>>,
  b: Readonly<Record<string, PreviewTabScope>>,
): boolean {
  if (a === b) return true;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}

// ── External Store Backing PreviewPaneProvider (Zero App-Wide Context Storms) ──

interface PreviewPaneInternalConfig {
  newTabsGo: string | undefined;
  markAgentTabs: boolean;
  panelIsSheet: boolean;
}

interface PreviewPaneStore {
  readonly getState: () => PreviewPaneDataState;
  readonly actions: PreviewPaneActions;
  readonly subscribe: (listener: () => void) => () => void;
  readonly syncConfig: (config: PreviewPaneInternalConfig) => void;
  readonly setDemoStates: (
    updater:
      | Record<string, PreviewBucketState>
      | ((prev: Record<string, PreviewBucketState>) => Record<string, PreviewBucketState>),
  ) => void;
  readonly repointFilePath: (
    environmentId: EnvironmentId,
    oldPath: string,
    newPath: string,
  ) => void;
  readonly flushPersistence: () => void;
  readonly dispose: () => void;
}

export function createPreviewPaneStore(initialConfig: PreviewPaneInternalConfig): PreviewPaneStore {
  let statesByScopeKey: Record<string, PreviewBucketState> = initialStates();
  let currentProjectKey: string = NO_PROJECT_KEY;
  let currentChatProjectCwd: string | null = null;
  let currentChatProjectId: ProjectId | null = null;
  let currentChatEnvironmentId: EnvironmentId | null = null;
  let currentChatThreadId: string | null = null;
  let config: PreviewPaneInternalConfig = { ...initialConfig };
  let lastChat: PreviewTabTarget | null = null;
  let pendingAppTab: { file: PreviewFile; threadId: string } | null = null;

  const listeners = new Set<() => void>();

  // Persistable localStorage tracking (only writes when persistable browser tabs actually change, debounced 250ms).
  let lastPersistedTabsJson = JSON.stringify(collectPersistableTabs(statesByScopeKey));
  let lastPinnedOpen = getPreviewBucketState(statesByScopeKey, GLOBAL_SCOPE_KEY).open;
  let persistTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingPersistBuckets: PersistedTabBuckets | null = null;

  const schedulePersistence = () => {
    const nextPinnedOpen = getPreviewBucketState(statesByScopeKey, GLOBAL_SCOPE_KEY).open;
    if (nextPinnedOpen !== lastPinnedOpen) {
      lastPinnedOpen = nextPinnedOpen;
      writePinnedPanelOpen(nextPinnedOpen);
    }
    const buckets = collectPersistableTabs(statesByScopeKey);
    const serialized = JSON.stringify(buckets);
    if (serialized === lastPersistedTabsJson) return;
    lastPersistedTabsJson = serialized;
    pendingPersistBuckets = buckets;
    if (persistTimer !== null) clearTimeout(persistTimer);
    persistTimer = setTimeout(() => {
      persistTimer = null;
      if (pendingPersistBuckets) {
        writePersistedTabs(pendingPersistBuckets);
        pendingPersistBuckets = null;
      }
    }, PERSIST_DEBOUNCE_MS);
  };

  const flushPersistence = () => {
    if (persistTimer !== null) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
    if (pendingPersistBuckets) {
      writePersistedTabs(pendingPersistBuckets);
      pendingPersistBuckets = null;
    }
  };

  const currentTarget = (): PreviewTabTarget => ({
    projectKey: currentProjectKey,
    threadId: currentChatThreadId,
  });

  const personScope = (): PreviewTabScope =>
    !currentChatThreadId
      ? "global"
      : config.newTabsGo === "project" && currentProjectKey !== NO_PROJECT_KEY
        ? "project"
        : "chat";

  const openTabOptions = (): OpenTabOptions => ({
    markAgentTabs: config.markAgentTabs,
    holdAgentOpens: config.panelIsSheet,
  });

  let prevData: PreviewPaneDataState | null = null;
  const computeDataState = (): PreviewPaneDataState => {
    const target = currentTarget();
    const resolved = resolvePanelView(statesByScopeKey, target);
    const viewState = resolved.view;
    const files =
      prevData && sameFilesShallow(prevData.files, resolved.files)
        ? prevData.files
        : resolved.files;
    const tabScopeById =
      prevData && sameScopeMapShallow(prevData.tabScopeById, resolved.tabScopeById)
        ? prevData.tabScopeById
        : resolved.tabScopeById;
    const previewLayoutMode = effectivePreviewLayoutMode({
      stored: viewState.previewLayoutMode,
      panelShown: resolved.open && (files.length > 0 || currentChatThreadId !== null),
      panelIsSheet: config.panelIsSheet,
    });
    const unseenCount = resolved.open ? 0 : viewState.unseen;
    const unseenTab =
      resolved.open || viewState.unseen === 0
        ? null
        : (files.find((tab) => tab.id === (viewState.agentNews ?? viewState.activeFileId)) ?? null);

    const next: PreviewPaneDataState = {
      open: resolved.open,
      previewLayoutMode,
      files,
      activeFileId: viewState.activeFileId,
      browserOpen: viewState.browserOpen,
      browserContext: viewState.browserContext,
      editingFileId: viewState.editingFileId,
      sourceViewFileIds: viewState.sourceViewFileIds,
      unseenCount,
      unseenTab,
      panelIsSheet: config.panelIsSheet,
      width: viewState.width,
      currentProjectKey,
      currentChatProjectCwd,
      currentChatProjectId,
      currentChatEnvironmentId,
      currentChatThreadId,
      tabScopeById,
      statesByScopeKey,
    };

    if (
      prevData &&
      prevData.open === next.open &&
      prevData.previewLayoutMode === next.previewLayoutMode &&
      prevData.files === next.files &&
      prevData.activeFileId === next.activeFileId &&
      prevData.browserOpen === next.browserOpen &&
      prevData.browserContext === next.browserContext &&
      prevData.editingFileId === next.editingFileId &&
      prevData.sourceViewFileIds === next.sourceViewFileIds &&
      prevData.unseenCount === next.unseenCount &&
      prevData.unseenTab === next.unseenTab &&
      prevData.panelIsSheet === next.panelIsSheet &&
      prevData.width === next.width &&
      prevData.currentProjectKey === next.currentProjectKey &&
      prevData.currentChatProjectCwd === next.currentChatProjectCwd &&
      prevData.currentChatProjectId === next.currentChatProjectId &&
      prevData.currentChatEnvironmentId === next.currentChatEnvironmentId &&
      prevData.currentChatThreadId === next.currentChatThreadId &&
      prevData.tabScopeById === next.tabScopeById &&
      prevData.statesByScopeKey === next.statesByScopeKey
    ) {
      return prevData;
    }
    prevData = next;
    return next;
  };

  let snapshot = computeDataState();

  const emit = () => {
    const next = computeDataState();
    if (next === snapshot) return;
    snapshot = next;
    if (DEMO) demoHooks.previewPane = { ...snapshot, ...actions };
    for (const listener of listeners) listener();
  };

  const transition = (step: (prev: PreviewStates) => PreviewStates) => {
    const next = step(statesByScopeKey);
    if (next === statesByScopeKey) return;
    statesByScopeKey = next as Record<string, PreviewBucketState>;
    schedulePersistence();
    emit();
  };

  const updateBucket = (
    scopeKey: string,
    updater: (prev: PreviewBucketState) => PreviewBucketState,
  ) => {
    const current = getPreviewBucketState(statesByScopeKey, scopeKey);
    const next = updater(current);
    if (next === current) return;
    statesByScopeKey = { ...statesByScopeKey, [scopeKey]: next };
    schedulePersistence();
    emit();
  };

  const updateViewState = (updater: (prev: PreviewBucketState) => PreviewBucketState) => {
    transition((prev) => updatePanelView(prev, currentTarget(), updater));
  };

  // Tasks lie over the panel's tabs: what the person opens must not stay under them.
  const uncover = (source: PanelOpenSource) => {
    const tasks = useBotReviewPanelStore.getState();
    if (source === "person" && tasks.open) tasks.closeReview();
  };

  /** Tasks asked for go with the panel: the chat opens it again while they are. */
  const forgetTasks = () => {
    const tasks = useBotReviewPanelStore.getState();
    if (tasks.open) tasks.closeReview();
  };

  const actions: PreviewPaneActions = {
    setOpen(open: boolean) {
      if (!open) {
        void flushAllDocumentBuffers({ reason: "panel-close" });
        forgetTasks();
      }
      transition((prev) => setPanelOpen(prev, currentTarget(), open));
    },
    toggleOpen() {
      if (isPanelOpen(statesByScopeKey, currentTarget())) {
        void flushAllDocumentBuffers({ reason: "panel-toggle-close" });
        forgetTasks();
      }
      transition((prev) => togglePanelOpen(prev, currentTarget()));
    },
    clearUnseen() {
      transition((prev) => clearPanelNews(prev, currentTarget()));
    },
    setPreviewLayoutMode(previewLayoutMode) {
      updateViewState((current) =>
        current.previewLayoutMode === previewLayoutMode
          ? current
          : { ...current, previewLayoutMode },
      );
    },
    togglePreviewLayoutMode() {
      transition((prev) => {
        const target = currentTarget();
        const wasOpen = isPanelOpen(prev, target);
        return updatePanelView(setPanelOpen(prev, target, true), target, (current) => ({
          ...current,
          previewLayoutMode: wasOpen && current.previewLayoutMode === "focus" ? "sidebar" : "focus",
        }));
      });
    },
    setWidth(width: number) {
      updateViewState((current) => (current.width === width ? current : { ...current, width }));
    },
    openFileForTarget(target, scope, file, source = "person") {
      if (source === "person") {
        void flushAllDocumentBuffers({ reason: "open-file" });
      }
      transition((prev) => openTab(prev, target, scope, file, source, openTabOptions()));
      uncover(source);
    },
    openFile(file) {
      actions.openFileForTarget(currentTarget(), personScope(), file);
      if (file.path && isRecordableFileTab(file)) recordFileOpened(file.environmentId, file.path);
    },
    openAppTab(file) {
      actions.openFileForTarget(currentTarget(), personScope(), file);
    },
    queueAppTab(file, threadId) {
      pendingAppTab = { file, threadId };
      if (currentChatThreadId === threadId) {
        const queued = pendingAppTab;
        pendingAppTab = null;
        actions.openFileForTarget(currentTarget(), "chat", queued.file);
      }
    },
    openUrlForTarget(target, scope, url, source = "person") {
      const requested = url?.trim() ?? "";
      const trimmed = requested ? (normalizeBrowserUrl(requested) ?? "") : "";
      if (requested && !/^https?:\/\//i.test(trimmed)) return;
      transition((prev) =>
        openBrowserTab(
          prev,
          target,
          scope,
          trimmed,
          () => ({
            id: `browser-${++browserTabCounter}`,
            name: trimmed ? browserTabNameForUrl(trimmed) : "New tab",
            kind: "browser",
            content: "",
            url: trimmed,
            projectKey: target.projectKey,
            ...(source === "agent" ? { openedBy: "agent" as const } : {}),
          }),
          source,
          openTabOptions(),
        ),
      );
      uncover(source);
    },
    openUrl(url) {
      actions.openUrlForTarget(currentTarget(), personScope(), url);
    },
    updateBrowserTab(scopeKey, id, patch) {
      updateBucket(scopeKey, (current) => {
        const idx = current.files.findIndex(
          (f) => f.id === id && (isBrowserTab(f) || isLiveBrowserTab(f)),
        );
        if (idx === -1) return current;
        const existing = current.files[idx]!;
        const updated: PreviewFile = {
          ...existing,
          ...(patch.url !== undefined ? { url: patch.url } : {}),
          ...(patch.name !== undefined && patch.name.length > 0 ? { name: patch.name } : {}),
        };
        if (updated.url === existing.url && updated.name === existing.name) return current;
        return {
          ...current,
          files: [...current.files.slice(0, idx), updated, ...current.files.slice(idx + 1)],
        };
      });
    },
    setTabScope(id, scope, beforeId = null) {
      transition((prev) => moveTabScope(prev, currentTarget(), id, scope, beforeId));
    },
    closeFile(id) {
      void flushAllDocumentBuffers({ reason: "close-tab" });
      transition((prev) => {
        const result = closeTab(prev, currentTarget(), id);
        if (result.closed?.blobUrl) URL.revokeObjectURL(result.closed.blobUrl);
        return result.states;
      });
      forgetScrollPosition(id);
    },
    dropChats(threadIds) {
      if (threadIds.length === 0) return;
      void flushAllDocumentBuffers({ reason: "drop-chats" });
      const result = dropChatBuckets(statesByScopeKey, threadIds);
      for (const file of result.dropped) {
        if (file.blobUrl) URL.revokeObjectURL(file.blobUrl);
        forgetScrollPosition(file.id);
      }
      if (result.states !== statesByScopeKey) {
        statesByScopeKey = result.states as Record<string, PreviewBucketState>;
        schedulePersistence();
        emit();
      }
    },
    toggleSourceView(id) {
      void flushAllDocumentBuffers({ reason: "toggle-source-view" });
      updateViewState((current) => ({
        ...current,
        sourceViewFileIds: toggleSourceViewIds(current.sourceViewFileIds, id),
      }));
    },
    startEditing(id) {
      updateViewState((current) =>
        current.editingFileId === id ? current : { ...current, editingFileId: id },
      );
    },
    cancelEditing() {
      updateViewState((current) =>
        current.editingFileId === null ? current : { ...current, editingFileId: null },
      );
    },
    applyEditedContent(id, content) {
      const target = currentTarget();
      const scopeKey = findTabScopeKey(statesByScopeKey, id, visibleScopeKeys(target));
      if (!scopeKey) return;
      const bucket = getPreviewBucketState(statesByScopeKey, scopeKey);
      const idx = bucket.files.findIndex((f) => f.id === id);
      if (idx === -1) return;
      const updated = { ...bucket.files[idx]!, content };
      const next = {
        ...statesByScopeKey,
        [scopeKey]: {
          ...bucket,
          files: [...bucket.files.slice(0, idx), updated, ...bucket.files.slice(idx + 1)],
        },
      };
      statesByScopeKey = updatePanelView(next, target, (view) => ({
        ...view,
        editingFileId: null,
      })) as Record<string, PreviewBucketState>;
      schedulePersistence();
      emit();
    },
    updateFile(id, updater) {
      transition((prev) => updateTab(prev, currentTarget(), id, updater));
    },
    setActiveFile(id) {
      if (snapshot.activeFileId !== id) {
        void flushAllDocumentBuffers({ reason: "switch-tab" });
      }
      updateViewState((current) =>
        current.activeFileId === id ? current : { ...current, activeFileId: id },
      );
    },
    openBrowser(context) {
      updateViewState((current) => ({
        ...current,
        browserOpen: true,
        browserContext: context,
      }));
    },
    closeBrowser() {
      updateViewState((current) =>
        current.browserOpen ? { ...current, browserOpen: false } : current,
      );
    },
    setCurrentChatContext(context) {
      const nextProjectKey = context.projectKey ?? NO_PROJECT_KEY;
      const target: PreviewTabTarget = {
        projectKey: nextProjectKey,
        threadId: context.threadId,
      };
      // Flush all dirty editors synchronously BEFORE switching chats so live DOM
      // snapshots are captured while still mounted.
      if (context.threadId !== currentChatThreadId) {
        void flushAllDocumentBuffers({ reason: "chat-switch" });
      }
      if (target.threadId !== null) {
        if (lastChat !== null && lastChat.threadId !== target.threadId) {
          const carried = carryPanelOnChatSwitch(statesByScopeKey, lastChat, target);
          if (carried !== statesByScopeKey) {
            statesByScopeKey = carried as Record<string, PreviewBucketState>;
            schedulePersistence();
          }
        }
        lastChat = target;
      }
      currentProjectKey = nextProjectKey;
      currentChatProjectCwd = context.projectCwd;
      currentChatProjectId = context.projectId;
      currentChatEnvironmentId = context.environmentId;
      currentChatThreadId = context.threadId;

      if (pendingAppTab && currentChatThreadId === pendingAppTab.threadId) {
        const queued = pendingAppTab;
        pendingAppTab = null;
        statesByScopeKey = openTab(
          statesByScopeKey,
          currentTarget(),
          "chat",
          queued.file,
          "person",
          openTabOptions(),
        ) as Record<string, PreviewBucketState>;
        schedulePersistence();
      }

      emit();
    },
    leaveChat(threadId) {
      if (currentChatThreadId !== threadId) return;
      void flushAllDocumentBuffers({ reason: "leave-chat" });
      currentChatThreadId = null;
      emit();
    },
  };

  if (DEMO) demoHooks.previewPane = { ...snapshot, ...actions };

  return {
    getState: () => snapshot,
    actions,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    syncConfig(nextConfig) {
      const sheetChanged = config.panelIsSheet !== nextConfig.panelIsSheet;
      config = { ...nextConfig };
      if (sheetChanged) emit();
    },
    setDemoStates(updater) {
      const next = typeof updater === "function" ? updater(statesByScopeKey) : updater;
      if (next === statesByScopeKey) return;
      statesByScopeKey = next;
      schedulePersistence();
      emit();
    },
    repointFilePath(environmentId, oldPath, newPath) {
      let changed = false;
      const newName = newPath.split(/[\\/]/).pop() ?? newPath;
      const newKind = detectFileKind(newName);
      const nextStates: Record<string, PreviewBucketState> = {};
      for (const [scopeKey, bucket] of Object.entries(statesByScopeKey)) {
        let bucketChanged = false;
        const nextFiles = bucket.files.map((file) => {
          if (file.path !== oldPath) return file;
          if (file.environmentId && file.environmentId !== environmentId) return file;
          bucketChanged = true;
          return {
            ...file,
            id: file.id === oldPath ? newPath : file.id,
            path: newPath,
            name: newName,
            kind: newKind,
          };
        });
        if (bucketChanged) {
          changed = true;
          nextStates[scopeKey] = {
            ...bucket,
            files: nextFiles,
            activeFileId: bucket.activeFileId === oldPath ? newPath : bucket.activeFileId,
            editingFileId: bucket.editingFileId === oldPath ? newPath : bucket.editingFileId,
          };
        } else {
          nextStates[scopeKey] = bucket;
        }
      }
      if (!changed) return;
      statesByScopeKey = nextStates;
      emit();
    },
    flushPersistence,
    dispose() {
      flushPersistence();
      listeners.clear();
    },
  };
}

const StoreCtx = createContext<PreviewPaneStore | null>(null);
const ActionsCtx = createContext<PreviewPaneActions | null>(null);

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

export function PreviewPaneProvider({ children }: { children: ReactNode }) {
  const newTabsGo = useDemoSwitch("newTabsGo");
  const markAgentTabs = useFeatureFlag("panelTabGroups");
  const panelIsSheet = useIsMobile();

  const [store] = useState(() =>
    createPreviewPaneStore({ newTabsGo, markAgentTabs, panelIsSheet }),
  );

  useIsomorphicLayoutEffect(() => {
    store.syncConfig({ newTabsGo, markAgentTabs, panelIsSheet });
  }, [markAgentTabs, newTabsGo, panelIsSheet, store]);

  useEffect(() => {
    if (DEMO) demoHooks.setPreviewStates = store.setDemoStates;
  }, [store]);

  // Flush debounced persistence on pagehide/unmount & handle file rename events.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onPageHide = () => store.flushPersistence();
    const onFilePathChanged = (event: Event) => {
      const detail = (
        event as CustomEvent<{ environmentId?: EnvironmentId; oldPath?: string; newPath?: string }>
      )?.detail;
      if (!detail?.environmentId || !detail.oldPath || !detail.newPath) return;
      store.repointFilePath(detail.environmentId, detail.oldPath, detail.newPath);
    };
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener(FILE_PATH_CHANGED_EVENT, onFilePathChanged);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener(FILE_PATH_CHANGED_EVENT, onFilePathChanged);
      store.flushPersistence();
    };
  }, [store]);

  return (
    <StoreCtx.Provider value={store}>
      <ActionsCtx.Provider value={store.actions}>{children}</ActionsCtx.Provider>
    </StoreCtx.Provider>
  );
}

/** Referentially stable panel actions — zero subscriptions, zero re-renders. */
export function usePreviewPaneActions(): PreviewPaneActions {
  const actions = useContext(ActionsCtx);
  if (!actions) throw new Error("usePreviewPaneActions must be used within PreviewPaneProvider");
  return actions;
}

/** Optional referentially stable panel actions; null outside `PreviewPaneProvider`. */
export function useOptionalPreviewPaneActions(): PreviewPaneActions | null {
  return useContext(ActionsCtx);
}

/** Granular subscription to a selected slice of PreviewPane state. */
export function usePreviewPaneSelector<T>(selector: (state: PreviewPaneDataState) => T): T {
  const store = useContext(StoreCtx);
  if (!store) throw new Error("usePreviewPaneSelector must be used within PreviewPaneProvider");
  const selectorRef = useRef(selector);
  selectorRef.current = selector;
  return useSyncExternalStore(
    store.subscribe,
    () => selectorRef.current(store.getState()),
    () => selectorRef.current(store.getState()),
  );
}

/** Optional granular selector; returns `fallback` outside `PreviewPaneProvider`. */
export function useOptionalPreviewPaneSelector<T>(
  selector: (state: PreviewPaneDataState) => T,
  fallback: T,
): T {
  const store = useContext(StoreCtx);
  const selectorRef = useRef(selector);
  selectorRef.current = selector;
  const subscribe = useCallback(
    (onChange: () => void) => (store ? store.subscribe(onChange) : () => undefined),
    [store],
  );
  return useSyncExternalStore(
    subscribe,
    () => (store ? selectorRef.current(store.getState()) : fallback),
    () => (store ? selectorRef.current(store.getState()) : fallback),
  );
}

/**
 * Property-tracked subscription: consumers only re-render when a DATA property
 * they actually read during render changes. Components that read only actions
 * (e.g. `ChatMarkdown`, `MessagesTimeline`, `MarkdownFileLink`) do ZERO re-renders
 * on panel open/close/tab switch/resize/chat switch!
 */
function useTrackedPreviewPane(store: PreviewPaneStore | null): PreviewPaneState | null {
  "use no memo";
  const trackedKeysRef = useRef<Set<keyof PreviewPaneDataState>>(new Set());
  const isRenderingRef = useRef(true);
  const prevStateRef = useRef<PreviewPaneDataState | null>(null);
  const versionRef = useRef(0);

  isRenderingRef.current = true;

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!store) return () => undefined;
      return store.subscribe(() => {
        const tracked = trackedKeysRef.current;
        if (tracked.size === 0) return;
        const prev = prevStateRef.current;
        const next = store.getState();
        if (!prev || prev === next) return;
        for (const key of tracked) {
          if (!Object.is(prev[key], next[key])) {
            onStoreChange();
            return;
          }
        }
      });
    },
    [store],
  );

  const getSnapshot = () => {
    if (!store) return 0;
    const prev = prevStateRef.current;
    const live = store.getState();
    if (!prev || prev === live) return versionRef.current;
    for (const key of trackedKeysRef.current) {
      if (!Object.is(prev[key], live[key])) {
        versionRef.current += 1;
        prevStateRef.current = live;
        break;
      }
    }
    return versionRef.current;
  };

  const version = useSyncExternalStore(subscribe, getSnapshot, () => 0);

  useIsomorphicLayoutEffect(() => {
    isRenderingRef.current = false;
  });

  if (store) {
    prevStateRef.current = store.getState();
  }

  return useMemo<PreviewPaneState | null>(() => {
    if (!store) return null;
    // Reference `version` so each tracked update returns a fresh Proxy identity
    // (satisfying downstream `useMemo([pane])` / `useCallback([pane])` consumers).
    void version;
    const actions = store.actions;
    return new Proxy({} as PreviewPaneState, {
      get(_target, prop) {
        if (prop in actions) {
          return actions[prop as keyof PreviewPaneActions];
        }
        const live = store.getState();
        if (typeof prop === "string" && prop in live) {
          if (isRenderingRef.current) {
            trackedKeysRef.current.add(prop as keyof PreviewPaneDataState);
          }
          return live[prop as keyof PreviewPaneDataState];
        }
        return undefined;
      },
      has(_target, prop) {
        return prop in actions || prop in store.getState();
      },
      ownKeys() {
        return [...Object.keys(store.getState()), ...Object.keys(actions)];
      },
      getOwnPropertyDescriptor(_target, prop) {
        if (prop in actions) {
          return {
            configurable: true,
            enumerable: true,
            value: actions[prop as keyof PreviewPaneActions],
          };
        }
        const live = store.getState();
        if (typeof prop === "string" && prop in live) {
          if (isRenderingRef.current) {
            trackedKeysRef.current.add(prop as keyof PreviewPaneDataState);
          }
          return {
            configurable: true,
            enumerable: true,
            value: live[prop as keyof PreviewPaneDataState],
          };
        }
        return undefined;
      },
    });
  }, [store, version]);
}

export function usePreviewPane(): PreviewPaneState {
  const store = useContext(StoreCtx);
  if (!store) throw new Error("usePreviewPane must be used within PreviewPaneProvider");
  return useTrackedPreviewPane(store)!;
}

/** The panel when one is mounted; null outside `PreviewPaneProvider` (isolated views, tests). */
export function useOptionalPreviewPane(): PreviewPaneState | null {
  return useTrackedPreviewPane(useContext(StoreCtx));
}

export interface ChatPanelContext {
  readonly projectKey: string | null;
  readonly projectCwd: string | null;
  readonly projectId: ProjectId | null;
  readonly environmentId: EnvironmentId | null;
  /** Тред чата: по нему адресуются вкладки и вид панели этого чата. */
  readonly threadId: string | null;
}

export function useChatPanelContext(context: ChatPanelContext | null): void {
  useChatPanelContextOn(usePreviewPaneActions(), context);
}

export function useOptionalChatPanelContext(context: ChatPanelContext | null): void {
  useChatPanelContextOn(useOptionalPreviewPaneActions(), context);
}

function useChatPanelContextOn(
  actions: Pick<PreviewPaneActions, "setCurrentChatContext" | "leaveChat"> | null,
  context: ChatPanelContext | null,
): void {
  const setCurrentChatContext = actions?.setCurrentChatContext ?? null;
  const leaveChat = actions?.leaveChat ?? null;
  const active = context !== null;
  const projectKey = context?.projectKey ?? null;
  const projectCwd = context?.projectCwd ?? null;
  const projectId = context?.projectId ?? null;
  const environmentId = context?.environmentId ?? null;
  const threadId = context?.threadId ?? null;
  useEffect(() => {
    if (!active || !setCurrentChatContext || !leaveChat) return;
    setCurrentChatContext({ projectKey, projectCwd, projectId, environmentId, threadId });
    return () => {
      if (threadId) leaveChat(threadId);
    };
  }, [
    active,
    environmentId,
    leaveChat,
    projectCwd,
    projectId,
    projectKey,
    setCurrentChatContext,
    threadId,
  ]);
}

export { GLOBAL_SCOPE_KEY, projectScopeKey };
export type { PreviewTabScope, PreviewTabTarget };
export {
  applyPreviewBucketPatch,
  collectVisibleTabs,
  DEFAULT_PREVIEW_BUCKET_STATE,
  EMPTY_BROWSER_CONTEXT,
  findTabScopeKey,
  getPreviewBucketState,
};
export type { PanelOpenSource, PreviewBucketState };

const TEXT_FILENAMES = new Set([
  "dockerfile",
  "makefile",
  "gnumakefile",
  "readme",
  "license",
  "licence",
  "changelog",
  "authors",
  "contributing",
  ".gitignore",
  ".gitattributes",
  ".editorconfig",
  ".npmrc",
  ".env",
  "cmakelists.txt",
]);

const TEXT_EXTS = new Set([
  "txt",
  "log",
  "yaml",
  "yml",
  "toml",
  "ini",
  "cfg",
  "conf",
  "env",
  "xml",
  "plist",
  "css",
  "scss",
  "less",
  "js",
  "cjs",
  "mjs",
  "jsx",
  "ts",
  "tsx",
  "mts",
  "cts",
  "py",
  "go",
  "rs",
  "rb",
  "java",
  "kt",
  "swift",
  "c",
  "h",
  "cpp",
  "hpp",
  "cs",
  "php",
  "sh",
  "bash",
  "zsh",
  "fish",
  "sql",
  "graphql",
  "gql",
  "vue",
  "svelte",
  "astro",
  "prisma",
  "tf",
  "tfvars",
  "hcl",
  "proto",
  "lua",
  "r",
  "tex",
  "jsonl",
  "ndjson",
  "zig",
  "nim",
  "ex",
  "exs",
  "erl",
  "clj",
  "scala",
  "dart",
  "groovy",
  "gradle",
  "cmake",
  "nix",
  "lock",
]);

export function detectFileKind(name: string): PreviewFileKind {
  const base = (name.toLowerCase().split(/[\\/]/).pop() ?? "").trim();
  if (!base) return "unknown";
  if (TEXT_FILENAMES.has(base) || base.startsWith(".env.")) return "text";
  const dot = base.lastIndexOf(".");
  const ext = dot > 0 ? base.slice(dot + 1) : "";
  if (ext === "md" || ext === "markdown" || ext === "mdx") return "md";
  if (ext === "mmd" || ext === "mermaid") return "mermaid";
  if (ext === "html" || ext === "htm") return "html";
  if (ext === "pdf") return "pdf";
  if (ext === "csv" || ext === "tsv") return "csv";
  if (ext === "json") return "json";
  if (ext === "xlsx" || ext === "xls") return "xlsx";
  if (ext === "docx") return "docx";
  if (ext === "svg") return "svg";
  if (ext === "png" || ext === "jpg" || ext === "jpeg" || ext === "gif" || ext === "webp") {
    return "image";
  }
  if (ext && TEXT_EXTS.has(ext)) return "text";
  return "unknown";
}
