/**
 * Unified settings hook.
 *
 * Abstracts the split between server-authoritative settings (persisted in
 * `settings.json` on the server, fetched via `server.getConfig`) and
 * client-only settings (persisted in localStorage).
 *
 * Consumers use `useSettings(selector)` to read, and `useUpdateSettings()` to
 * write. The hook transparently routes reads/writes to the correct backing
 * store.
 */
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { ServerSettings, type ServerSettingsPatch } from "@t3tools/contracts";
import {
  type ClientSettingsPatch,
  type ClientSettings,
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_UNIFIED_SETTINGS,
  UnifiedSettings,
} from "@t3tools/contracts/settings";
import {
  groupProjectsAcrossComputersOnce,
  resetOldSidebarsOnce,
  showAllComputersChatsOnce,
} from "~/featureFlags";
import { ensureLocalApi } from "~/localApi";
import { CLIENT_SETTINGS_STORAGE_KEY, readBrowserClientSettings } from "~/clientPersistenceStorage";
import { isViewStateKey, readViewValue, reconcileViewState } from "~/viewStatePersistence";
import { ownStorage } from "~/uno2/ownStorage";
import { samplesOnly } from "~/uno2/sampleData";
import { dispatchLocalStorageChange, LOCAL_STORAGE_CHANGE_EVENT } from "./useLocalStorage";
import { Struct } from "effect";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import {
  applySettingsUpdated,
  getServerConfig,
  useServerSettings,
  whenServerConfigReady,
} from "~/rpc/serverState";

const CLIENT_SETTINGS_PERSISTENCE_ERROR_SCOPE = "[CLIENT_SETTINGS]";

const clientSettingsListeners = new Set<() => void>();
let clientSettingsSnapshot = DEFAULT_CLIENT_SETTINGS;
let clientSettingsHydrated = false;
let clientSettingsHydrationPromise: Promise<void> | null = null;
/**
 * Changes made before the stored settings arrived. They are laid over what is
 * stored; written straight away they would save the defaults over everything.
 */
let pendingClientPatch: ClientSettingsPatch = {};
/** View values (filters, folds) changed before the stored settings arrived. */
const pendingViewKeys = new Set<string>();

function emitClientSettingsChange() {
  for (const listener of clientSettingsListeners) {
    listener();
  }
}

function getClientSettingsSnapshot(): ClientSettings {
  return clientSettingsSnapshot;
}

function replaceClientSettingsSnapshot(settings: ClientSettings): void {
  clientSettingsSnapshot = settings;
  emitClientSettingsChange();
}

function subscribeClientSettings(listener: () => void): () => void {
  clientSettingsListeners.add(listener);
  void hydrateClientSettings();
  return () => {
    clientSettingsListeners.delete(listener);
  };
}

async function hydrateClientSettings(): Promise<void> {
  if (clientSettingsHydrated) {
    return;
  }
  if (clientSettingsHydrationPromise) {
    return clientSettingsHydrationPromise;
  }

  const nextHydration = (async () => {
    try {
      const persistedSettings = await ensureLocalApi().persistence.getClientSettings();
      const loaded = persistedSettings
        ? { ...DEFAULT_CLIENT_SETTINGS, ...persistedSettings }
        : clientSettingsSnapshot;
      const pending = pendingClientPatch;
      pendingClientPatch = {};
      const view = restoreViewState(loaded.sidebarViewState);
      const reset = resetOldSidebarsOnce(
        { ...loaded, ...pending, sidebarViewState: view.next },
        DEFAULT_CLIENT_SETTINGS.sidebarEnvironmentScope,
      );
      const grouped = groupProjectsAcrossComputersOnce(
        reset.settings,
        DEFAULT_CLIENT_SETTINGS.sidebarProjectGroupingMode,
      );
      const allComputers = showAllComputersChatsOnce(
        grouped.settings,
        // A choice made before the stored settings arrived is the person's.
        pending.sidebarEnvironmentScope ?? DEFAULT_CLIENT_SETTINGS.sidebarEnvironmentScope,
      );
      clientSettingsHydrated = true;
      if (
        reset.changed ||
        grouped.changed ||
        allComputers.changed ||
        view.changed ||
        Object.keys(pending).length > 0
      ) {
        writeClientSettings(allComputers.settings);
      } else if (persistedSettings) {
        replaceClientSettingsSnapshot(loaded);
      }
    } catch (error) {
      // Stays not loaded: the next read or change tries again, and nothing is
      // written over settings nobody has seen.
      console.error(`${CLIENT_SETTINGS_PERSISTENCE_ERROR_SCOPE} hydrate failed`, error);
    }
  })();

  const hydrationPromise = nextHydration.finally(() => {
    if (clientSettingsHydrationPromise === hydrationPromise) {
      clientSettingsHydrationPromise = null;
    }
  });
  clientSettingsHydrationPromise = hydrationPromise;

  return clientSettingsHydrationPromise;
}

/** Puts saved filters and folds back into storage and tells the sidebar. */
function restoreViewState(saved: ClientSettings["sidebarViewState"]) {
  const storage = ownStorage();
  if (!storage) {
    return { next: saved, changed: false };
  }
  const view = reconcileViewState(saved, storage, pendingViewKeys);
  pendingViewKeys.clear();
  for (const key of view.restored) dispatchLocalStorageChange(key);
  return view;
}

function persistClientPatch(patch: ClientSettingsPatch): void {
  const next = { ...getClientSettingsSnapshot(), ...patch };
  if (clientSettingsHydrated) {
    writeClientSettings(next);
    return;
  }
  pendingClientPatch = { ...pendingClientPatch, ...patch };
  replaceClientSettingsSnapshot(next);
  void hydrateClientSettings();
}

/** A filter or fold changed: keep a copy next to the other settings. */
function mirrorViewValue(event: Event): void {
  const key = (event as CustomEvent<{ key: string }>).detail?.key;
  if (!key || !isViewStateKey(key)) return;
  if (!clientSettingsHydrated) {
    pendingViewKeys.add(key);
    void hydrateClientSettings();
    return;
  }
  const storage = ownStorage();
  if (!storage) return;
  const value = readViewValue(storage, key);
  const saved = getClientSettingsSnapshot().sidebarViewState;
  if (saved[key] === value) return;
  persistClientPatch({ sidebarViewState: { ...saved, [key]: value } });
}

if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener(LOCAL_STORAGE_CHANGE_EVENT, mirrorViewValue);
  // Another tab saved settings: take them, or this tab's next change would put
  // its older copy back over theirs.
  window.addEventListener("storage", (event) => {
    if (samplesOnly()) return;
    if (event.key !== CLIENT_SETTINGS_STORAGE_KEY || !clientSettingsHydrated) return;
    if (window.desktopBridge) return;
    const stored = readBrowserClientSettings();
    if (stored) replaceClientSettingsSnapshot(stored);
  });
}

function writeClientSettings(settings: ClientSettings): void {
  replaceClientSettingsSnapshot(settings);
  void ensureLocalApi()
    .persistence.setClientSettings(settings)
    .catch((error) => {
      console.error(`${CLIENT_SETTINGS_PERSISTENCE_ERROR_SCOPE} persist failed`, error);
    });
}

// ── Key sets for routing patches ─────────────────────────────────────

const SERVER_SETTINGS_KEYS = new Set<string>(Struct.keys(ServerSettings.fields));

function splitPatch(patch: Partial<UnifiedSettings>): {
  serverPatch: ServerSettingsPatch;
  clientPatch: ClientSettingsPatch;
} {
  const serverPatch: Record<string, unknown> = {};
  const clientPatch: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(patch)) {
    if (SERVER_SETTINGS_KEYS.has(key)) {
      serverPatch[key] = value;
    } else {
      clientPatch[key] = value;
    }
  }
  return {
    serverPatch: serverPatch as ServerSettingsPatch,
    clientPatch: clientPatch as ClientSettingsPatch,
  };
}

// ── Hooks ────────────────────────────────────────────────────────────

/**
 * Read merged settings. Selector narrows the subscription so components
 * only re-render when the slice they care about changes.
 */

/**
 * Non-hook accessor for the current merged client settings snapshot.
 * Used by non-React code paths (e.g. runtime services) that need the latest
 * settings without subscribing.
 */
export function getClientSettings(): ClientSettings {
  return getClientSettingsSnapshot();
}

/** Non-hook writer for client settings, next to `getClientSettings`. */
export function updateClientSettings(patch: ClientSettingsPatch): void {
  persistClientPatch(patch);
}

/**
 * Trigger and await hydration of client settings from persistent storage.
 * Safe to call multiple times — hydration is memoized via the internal
 * `clientSettingsHydrationPromise`. Use this from router `beforeLoad` hooks
 * where you need `getClientSettings()` to return persisted (not default)
 * values before any React subscriber has mounted.
 */
export function ensureClientSettingsHydrated(): Promise<void> {
  return hydrateClientSettings();
}

export function useSettings<T = UnifiedSettings>(selector?: (s: UnifiedSettings) => T): T {
  const serverSettings = useServerSettings();
  const clientSettings = useSyncExternalStore(
    subscribeClientSettings,
    getClientSettingsSnapshot,
    () => DEFAULT_CLIENT_SETTINGS,
  );

  const merged = useMemo<UnifiedSettings>(
    () => ({
      ...serverSettings,
      ...clientSettings,
    }),
    [clientSettings, serverSettings],
  );

  return useMemo(() => (selector ? selector(merged) : (merged as T)), [merged, selector]);
}

/**
 * Returns an updater that routes each key to the correct backing store.
 *
 * Server keys are optimistically patched in atom-backed server state, then
 * persisted via RPC. Client keys go through client persistence.
 */
export function useUpdateSettings() {
  const updateSettings = useCallback((patch: Partial<UnifiedSettings>): Promise<void> => {
    const { serverPatch, clientPatch } = splitPatch(patch);
    // Client keys are local: apply them now, before any await. A screen that
    // saves "done" on both sides (the welcome's Skip setup) must not keep the
    // person waiting on the machine's round trip for its own local flag — the
    // root guard reads `onboardingCompleted` from here.
    if (Object.keys(clientPatch).length > 0) {
      persistClientPatch(clientPatch);
    }
    const work = (async () => {
      if (Object.keys(serverPatch).length > 0) {
        // Hydrate server config before optimistic apply — on cold start the
        // atom is null until the RPC welcome arrives. Without this wait the
        // optimistic patch is silently skipped and the UI shows stale state
        // even when the disk write succeeds.
        const currentServerConfig = getServerConfig() ?? (await whenServerConfigReady());
        applySettingsUpdated(applyServerSettingsPatch(currentServerConfig.settings, serverPatch));
        // Await the RPC so callers can surface persist failures (toast,
        // rollback, etc.). Throwing here is intentional.
        await ensureLocalApi().server.updateSettings(serverPatch);
      }
    })();
    // Attach a default error sink so callers that don't await the returned
    // promise (legacy fire-and-forget sites) don't produce unhandled
    // rejections. Callers that DO await/catch still receive the thrown error.
    work.catch((error) => {
      console.error(`${CLIENT_SETTINGS_PERSISTENCE_ERROR_SCOPE} updateSettings failed`, error);
    });
    return work;
  }, []);

  const resetSettings = useCallback(
    () => updateSettings(DEFAULT_UNIFIED_SETTINGS),
    [updateSettings],
  );

  return {
    updateSettings,
    resetSettings,
  };
}

export function __resetClientSettingsPersistenceForTests(): void {
  clientSettingsSnapshot = DEFAULT_CLIENT_SETTINGS;
  clientSettingsHydrated = false;
  clientSettingsHydrationPromise = null;
  pendingClientPatch = {};
  pendingViewKeys.clear();
  clientSettingsListeners.clear();
}
