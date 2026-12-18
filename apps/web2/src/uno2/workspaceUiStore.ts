/**
 * The account-wide workspace UI on this device: one layout and look that
 * follow the person everywhere (`/v1/workspace/ui`, WORKSPACE_CUSTOMIZATION_SPEC.md).
 *
 * - Starts from the localStorage cache, so the sidebar never flickers on load,
 *   then `hydrate()` reads the service.
 * - Every change applies locally at once, is cached, and is sent as a PATCH;
 *   PATCHes go one after another, in order. Offline, the change stays here and
 *   is pushed on the next successful refresh if the service hasn't moved on.
 * - `undo()` asks the service (its 10-step history covers bots' changes too);
 *   offline it walks back the local history instead.
 * - Editing mode, the catalog and the dismissed "Updated by …" banner are view
 *   state: never sent to the service.
 *
 * Pure rules live in `workspaceUiModel.ts`.
 *
 * @module uno2/workspaceUiStore
 */
import { create } from "zustand";

import { getSharedFluidBotsClient } from "./fluidBotsClient";
import type {
  PinnedItem,
  WorkspaceBlock,
  WorkspaceBlockSize,
  WorkspaceChangeMeta,
  WorkspaceLook,
  WorkspacePinItemOp,
  WorkspacePreset,
  WorkspaceUIPatch,
  WorkspaceUISettings,
} from "./types";
import {
  addBlock,
  applyWorkspaceUIPatch,
  createDefaultWorkspaceUI,
  DEFAULT_WORKSPACE_LOOK,
  ensureThreadsSidebarBlock,
  findPinnedItem,
  MAX_WORKSPACE_UI_HISTORY,
  moveBlock,
  normalizePinnedItem,
  normalizeWorkspaceUI,
  type PinnedItemTarget,
  removeBlock,
  reorderPinned,
  resizeBlock,
  restoreWorkspaceUI,
  setBlockHidden,
  type WorkspaceSurface,
} from "./workspaceUiModel";

export const WORKSPACE_UI_CACHE_KEY = "uno-work:workspace-ui:v1";
export const WORKSPACE_UI_BANNER_KEY = "uno-work:workspace-ui:banner-dismissed:v1";
export const DIRECT_THREAD_USED_KEY = "uno-work:direct-thread-used:v1";

/** `local` — only the cache so far; `synced` — the service agreed; `offline` — it didn't answer. */
export type WorkspaceUiSyncStatus = "local" | "synced" | "offline";

interface Persisted {
  readonly ui: WorkspaceUISettings;
  /** The last version the service confirmed; null before it ever answered. */
  readonly syncedVersion: number | null;
  /** Local changes the service hasn't seen (a PATCH failed). */
  readonly unsynced: boolean;
}

export interface WorkspaceUiState extends Persisted {
  readonly status: WorkspaceUiSyncStatus;
  readonly loading: boolean;
  readonly lastError: string | null;
  /** Snapshots before each local change: the offline Undo. */
  readonly history: readonly WorkspaceUISettings[];
  readonly editingSidebar: boolean;
  readonly catalogOpen: boolean;
  /** `changed_by.at` of the change whose banner the person closed. */
  readonly dismissedBannerAt: string | null;
  /** True once the person has started a Direct thread on this device, keeping Threads reachable. */
  readonly directThreadUsed: boolean;

  hydrate: () => Promise<void>;
  refreshWorkspaceUI: () => Promise<void>;
  applyPreset: (preset: WorkspacePreset) => void;
  setLook: (patch: Partial<WorkspaceLook>) => void;
  resetLook: () => void;
  updateSidebar: (blocks: readonly WorkspaceBlock[]) => void;
  addSidebarBlock: (block: WorkspaceBlock, at?: number) => void;
  removeSidebarBlock: (id: string) => void;
  moveSidebarBlock: (id: string, to: string | number) => void;
  toggleSidebarBlockHidden: (id: string) => void;
  resizeSidebarBlock: (id: string, size: WorkspaceBlockSize) => void;
  updateHome: (blocks: readonly WorkspaceBlock[]) => void;
  addHomeBlock: (block: WorkspaceBlock, at?: number) => void;
  removeHomeBlock: (id: string) => void;
  moveHomeBlock: (id: string, to: string | number) => void;
  toggleHomeBlockHidden: (id: string) => void;
  resizeHomeBlock: (id: string, size: WorkspaceBlockSize) => void;
  /** Ensures the sidebar's "Threads" block is visible (used when starting a Direct thread). */
  ensureThreadsVisible: () => void;
  /** Pins a file, folder, site, bot doc or app (and shows the sidebar's "Pinned" block). */
  pinItem: (item: WorkspacePinItemOp) => void;
  unpinItem: (id: string) => void;
  /** Pins in this order; pins not listed stay at the end. */
  reorderPinnedItems: (ids: readonly string[]) => void;
  isPinned: (target: PinnedItemTarget) => boolean;
  /** Reorders bots in the sidebar and collapsed rail (synced via workspace UI). */
  setBotOrder: (botIds: readonly string[]) => void;
  /** Persists sidebar collapsed state in workspace UI so agents can read and change it. */
  setSidebarCollapsed: (collapsed: boolean) => void;
  undo: () => Promise<void>;
  reset: () => Promise<void>;
  setEditingSidebar: (editing: boolean) => void;
  setCatalogOpen: (open: boolean) => void;
  dismissChangeBanner: () => void;
}

// ── Cache ────────────────────────────────────────────────────────────────────

function storage(): Storage | null {
  try {
    return typeof window !== "undefined" ? (window.localStorage ?? null) : null;
  } catch {
    return null;
  }
}

function readCache(): Persisted {
  const fallback: Persisted = {
    ui: createDefaultWorkspaceUI(),
    syncedVersion: null,
    unsynced: false,
  };
  try {
    const raw = storage()?.getItem(WORKSPACE_UI_CACHE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<Record<keyof Persisted, unknown>> | null;
    if (!parsed || typeof parsed !== "object" || !parsed.ui) return fallback;
    return {
      ui: normalizeWorkspaceUI(parsed.ui),
      syncedVersion: typeof parsed.syncedVersion === "number" ? parsed.syncedVersion : null,
      unsynced: parsed.unsynced === true,
    };
  } catch {
    return fallback;
  }
}

function writeCache(value: Persisted): void {
  try {
    storage()?.setItem(WORKSPACE_UI_CACHE_KEY, JSON.stringify(value));
  } catch {
    // Private mode or a full quota: the layout lives until the tab closes.
  }
}

function readDismissedBanner(): string | null {
  try {
    return storage()?.getItem(WORKSPACE_UI_BANNER_KEY) ?? null;
  } catch {
    return null;
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The whole layout as a PATCH: what the service gets when earlier changes never arrived. */
function wholeLayout(ui: WorkspaceUISettings): WorkspaceUIPatch {
  return {
    sidebar: ui.sidebar,
    home: ui.home,
    look: ui.look,
    pinned_items: ui.pinned_items ?? [],
    ...(ui.bot_order && ui.bot_order.length > 0 ? { bot_order: ui.bot_order } : {}),
    ...(ui.sidebar_collapsed !== undefined ? { sidebar_collapsed: ui.sidebar_collapsed } : {}),
  };
}

/**
 * Forward-compat guard: if an older Fluid Bots backend omits `bot_order` or
 * `sidebar_collapsed` in its response, preserve the locally set values until
 * the backend stores them; whenever the server DOES return them, the server wins.
 */
function mergeCompatLayoutFields(
  incoming: WorkspaceUISettings,
  local: WorkspaceUISettings,
): WorkspaceUISettings {
  const botOrder = incoming.bot_order ?? local.bot_order;
  const sidebarCollapsed =
    incoming.sidebar_collapsed !== undefined ? incoming.sidebar_collapsed : local.sidebar_collapsed;
  if (botOrder === incoming.bot_order && sidebarCollapsed === incoming.sidebar_collapsed) {
    return incoming;
  }
  return {
    ...incoming,
    ...(botOrder && botOrder.length > 0 ? { bot_order: botOrder } : {}),
    ...(sidebarCollapsed !== undefined ? { sidebar_collapsed: sidebarCollapsed } : {}),
  };
}

// ── Store ────────────────────────────────────────────────────────────────────

function readDirectThreadUsed(): boolean {
  try {
    return storage()?.getItem(DIRECT_THREAD_USED_KEY) === "1";
  } catch {
    return false;
  }
}

function writeDirectThreadUsed(): void {
  try {
    storage()?.setItem(DIRECT_THREAD_USED_KEY, "1");
  } catch {
    // ignore storage errors
  }
}

function initialState(): Omit<WorkspaceUiState, keyof WorkspaceUiActions> {
  return {
    ...readCache(),
    status: "local",
    loading: false,
    lastError: null,
    history: [],
    editingSidebar: false,
    catalogOpen: false,
    dismissedBannerAt: readDismissedBanner(),
    directThreadUsed: readDirectThreadUsed(),
  };
}

type WorkspaceUiActions = Omit<
  WorkspaceUiState,
  | keyof Persisted
  | "status"
  | "loading"
  | "lastError"
  | "history"
  | "editingSidebar"
  | "catalogOpen"
  | "dismissedBannerAt"
  | "directThreadUsed"
>;

/** Bumped by every local change: an answer to an older request never overwrites a newer change. */
let opSeq = 0;
/** PATCH / undo / reset / refresh run one at a time, in order. */
let syncChain: Promise<void> = Promise.resolve();
let refreshInFlight: Promise<void> | null = null;

function enqueue(task: () => Promise<void>): Promise<void> {
  const run = syncChain.then(task, task);
  syncChain = run.catch(() => undefined);
  return run;
}

export const useWorkspaceUiStore = create<WorkspaceUiState>((set, get) => {
  const persist = (next: Partial<Persisted> & Partial<WorkspaceUiState>) => {
    set(next);
    const { ui, syncedVersion, unsynced } = get();
    writeCache({ ui, syncedVersion, unsynced });
  };

  /** The service's answer becomes the truth (unless a newer local change is on its way). */
  const adopt = (raw: WorkspaceUISettings, seq: number) => {
    const ui = mergeCompatLayoutFields(normalizeWorkspaceUI(raw), get().ui);
    if (seq !== opSeq) {
      set({ syncedVersion: ui.version, status: "synced", lastError: null });
      return;
    }
    persist({ ui, syncedVersion: ui.version, unsynced: false, status: "synced", lastError: null });
  };

  const failed = (error: unknown) => {
    persist({ unsynced: true, status: "offline", lastError: errorText(error) });
  };

  /** What to send: the change itself, or the whole local state when earlier changes never arrived. */
  const serverPatch = (patch: WorkspaceUIPatch, wasUnsynced: boolean): WorkspaceUIPatch => {
    if (!wasUnsynced || patch.preset !== undefined) return patch;
    const { ui } = get();
    return { ...patch, ...wholeLayout(ui) };
  };

  const commit = (patch: WorkspaceUIPatch) => {
    const state = get();
    const result = applyWorkspaceUIPatch(state.ui, patch);
    if (!result.mutated) return;
    const seq = ++opSeq;
    const wasUnsynced = state.unsynced;
    persist({
      ui: result.ui,
      history: [...state.history, state.ui].slice(-MAX_WORKSPACE_UI_HISTORY),
    });
    const body = serverPatch(patch, wasUnsynced);
    void enqueue(async () => {
      try {
        adopt(await getSharedFluidBotsClient().patchWorkspaceUI(body), seq);
      } catch (error) {
        failed(error);
      }
    });
  };

  const listOp = (
    surface: WorkspaceSurface,
    reducer: (list: readonly WorkspaceBlock[]) => readonly WorkspaceBlock[],
  ) => {
    const list = get().ui[surface];
    const next = reducer(list);
    if (next !== list) commit(surface === "sidebar" ? { sidebar: next } : { home: next });
  };

  const toggleHidden = (surface: WorkspaceSurface, id: string) =>
    listOp(surface, (list) => {
      const target = list.find((item) => item.id === id);
      return target ? setBlockHidden(list, id, !target.hidden, surface) : list;
    });

  const refresh = (): Promise<void> => {
    if (refreshInFlight) return refreshInFlight;
    set({ loading: true });
    const run = enqueue(async () => {
      const seq = opSeq;
      try {
        const ui = normalizeWorkspaceUI(await getSharedFluidBotsClient().getWorkspaceUI());
        if (seq !== opSeq) return;
        const state = get();
        if (state.unsynced && state.syncedVersion !== null && ui.version === state.syncedVersion) {
          // Changes made offline, and nobody changed the workspace since: send them now.
          const local = state.ui;
          adopt(
            await getSharedFluidBotsClient().patchWorkspaceUI({
              ...(local.preset ? { preset: local.preset } : {}),
              ...wholeLayout(local),
            }),
            seq,
          );
          return;
        }
        // Someone else (another device, a bot) moved on: the local undo steps no longer apply.
        const external = state.syncedVersion !== null && ui.version !== state.syncedVersion;
        persist({
          ui: mergeCompatLayoutFields(ui, state.ui),
          syncedVersion: ui.version,
          unsynced: false,
          status: "synced",
          lastError: null,
          ...(external ? { history: [] } : {}),
        });
      } catch (error) {
        // Offline, signed out, the service down: keep what is on screen.
        set({ status: "offline", lastError: errorText(error) });
      } finally {
        set({ loading: false });
      }
    });
    refreshInFlight = run.finally(() => {
      refreshInFlight = null;
    });
    return refreshInFlight;
  };

  return {
    ...initialState(),
    hydrate: refresh,
    refreshWorkspaceUI: refresh,
    applyPreset: (preset) => commit({ preset }),
    setLook: (look) => commit({ look }),
    resetLook: () => commit({ look: DEFAULT_WORKSPACE_LOOK }),
    updateSidebar: (blocks) => commit({ sidebar: blocks }),
    addSidebarBlock: (block, at) => listOp("sidebar", (list) => addBlock(list, block, at)),
    removeSidebarBlock: (id) => listOp("sidebar", (list) => removeBlock(list, id, "sidebar")),
    moveSidebarBlock: (id, to) => listOp("sidebar", (list) => moveBlock(list, id, to)),
    toggleSidebarBlockHidden: (id) => toggleHidden("sidebar", id),
    resizeSidebarBlock: (id, size) => listOp("sidebar", (list) => resizeBlock(list, id, size)),
    updateHome: (blocks) => commit({ home: blocks }),
    addHomeBlock: (block, at) => listOp("home", (list) => addBlock(list, block, at)),
    removeHomeBlock: (id) => listOp("home", (list) => removeBlock(list, id, "home")),
    moveHomeBlock: (id, to) => listOp("home", (list) => moveBlock(list, id, to)),
    toggleHomeBlockHidden: (id) => toggleHidden("home", id),
    resizeHomeBlock: (id, size) => listOp("home", (list) => resizeBlock(list, id, size)),
    ensureThreadsVisible: () => {
      writeDirectThreadUsed();
      if (!get().directThreadUsed) set({ directThreadUsed: true });
      listOp("sidebar", (list) => ensureThreadsSidebarBlock(list));
    },

    pinItem: (item) => {
      const pin: WorkspacePinItemOp = { ...item, pinned_by: item.pinned_by ?? "user" };
      const normalized = normalizePinnedItem(pin);
      if (!normalized) return;
      // The same id here and on the service, so an Unpin right after a Pin finds it.
      const existing = findPinnedItem(get().ui.pinned_items, normalized);
      const id = pin.id ?? existing?.id ?? normalized.id;
      commit({ pin_item: { ...pin, id } });
    },
    unpinItem: (id) => commit({ unpin_item_id: id }),
    reorderPinnedItems: (ids) => {
      const items = get().ui.pinned_items ?? [];
      const next = reorderPinned(items, ids);
      if (next !== items) commit({ pinned_items: next });
    },
    isPinned: (target) => findPinnedItem(get().ui.pinned_items, target) !== undefined,
    setBotOrder: (botIds) => commit({ bot_order: botIds }),
    setSidebarCollapsed: (collapsed) => commit({ sidebar_collapsed: collapsed }),

    undo: () => {
      const state = get();
      const seq = ++opSeq;
      const previous = state.history.at(-1);
      const wasUnsynced = state.unsynced;
      if (previous) {
        const history = state.history.slice(0, -1);
        persist({
          ui: restoreWorkspaceUI(state.ui, previous, {
            canUndo: history.length > 0 || state.ui.can_undo === true,
          }),
          history,
        });
      }
      return enqueue(async () => {
        try {
          const client = getSharedFluidBotsClient();
          if (wasUnsynced && previous) {
            // The service never saw the change being undone: send the local result instead.
            const { ui } = get();
            adopt(await client.patchWorkspaceUI(wholeLayout(ui)), seq);
            return;
          }
          adopt((await client.undoWorkspaceUI()).ui, seq);
        } catch (error) {
          if (previous) failed(error);
          else set({ status: "offline", lastError: errorText(error) });
        }
      });
    },

    reset: () => {
      const state = get();
      const summary = "Reset workspace to default";
      const result = applyWorkspaceUIPatch(state.ui, {
        preset: "default",
        summary,
        changed_by: { kind: "reset", label: "You", summary },
      });
      const seq = ++opSeq;
      if (result.mutated) {
        persist({
          ui: result.ui,
          history: [...state.history, state.ui].slice(-MAX_WORKSPACE_UI_HISTORY),
        });
      }
      return enqueue(async () => {
        try {
          adopt(await getSharedFluidBotsClient().resetWorkspaceUI(), seq);
        } catch (error) {
          failed(error);
        }
      });
    },

    setEditingSidebar: (editingSidebar) =>
      set({ editingSidebar, catalogOpen: editingSidebar ? get().catalogOpen : false }),
    setCatalogOpen: (catalogOpen) => set({ catalogOpen }),
    dismissChangeBanner: () => {
      const at = get().ui.changed_by?.at ?? null;
      try {
        if (at) storage()?.setItem(WORKSPACE_UI_BANNER_KEY, at);
      } catch {
        // Private mode: the banner stays closed until the tab closes.
      }
      set({ dismissedBannerAt: at });
    },
  };
});

/** Re-reads the account's workspace UI (after a bot's `workspace_change`, on focus…). */
export function refreshWorkspaceUI(): Promise<void> {
  return useWorkspaceUiStore.getState().refreshWorkspaceUI();
}

/**
 * The "Updated by <Bot> · Undo" banner: a bot's change (or a whole preset)
 * the person hasn't closed yet and can still undo.
 */
export function selectWorkspaceChangeBanner(state: WorkspaceUiState): WorkspaceChangeMeta | null {
  const change = state.ui.changed_by;
  if (!change || (change.kind !== "bot" && change.kind !== "preset") || !state.ui.can_undo) {
    return null;
  }
  return change.at === state.dismissedBannerAt ? null : change;
}

const NO_PINS: readonly PinnedItem[] = [];
const NO_BOT_ORDER: readonly string[] = [];

/** The account's pins (a stable empty list when there are none). */
export function selectPinnedItems(state: WorkspaceUiState): readonly PinnedItem[] {
  return state.ui.pinned_items ?? NO_PINS;
}

/** The saved bot order (a stable empty list when unset). */
export function selectBotOrder(state: WorkspaceUiState): readonly string[] {
  return state.ui.bot_order ?? NO_BOT_ORDER;
}

/** Tests: a fresh store with no pending requests (and no cache unless `keepCache`). */
export function resetWorkspaceUiStoreForTests(
  options: { readonly keepCache?: boolean } = {},
): void {
  opSeq = 0;
  syncChain = Promise.resolve();
  refreshInFlight = null;
  if (!options.keepCache) {
    try {
      storage()?.removeItem(WORKSPACE_UI_CACHE_KEY);
      storage()?.removeItem(WORKSPACE_UI_BANNER_KEY);
      storage()?.removeItem(DIRECT_THREAD_USED_KEY);
    } catch {
      // ignore storage errors
    }
  }
  useWorkspaceUiStore.setState(initialState());
}
