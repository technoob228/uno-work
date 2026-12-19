/**
 * Single desktop feature switch for Uno Work 2.0 (`uno2Enabled` in
 * `desktop-settings.json`, default `false`).
 *
 * When `false`, the desktop shell runs strictly as the release app: no Quick Bar
 * window, no global shortcuts, no macOS hotkey helper, no TTS voice service,
 * no macOS computer actions, no quit draft flush deferral, and no Chromium
 * autoplay/media permission overrides.
 *
 * @module uno2Switch
 */
import * as FS from "node:fs";
import * as Path from "node:path";

import type {
  DesktopUno2State,
  DesktopUnoAccountRequest,
  DesktopUnoAccountResponse,
  DesktopUnoAccountStatus,
} from "@t3tools/contracts";
import {
  isUno2BotsProbeEligible,
  isUno2ForceAllowedByEnv,
  UNO2_DESKTOP_BOTS_PROBE_PATH,
  UNO2_FIRST_ENABLE_QUERY_PARAM,
} from "@t3tools/shared/uno2Eligibility";

import type { DesktopFlavor } from "./desktopFlavor.ts";
import {
  UNO2_ACK_FIRST_ENABLE_CHANNEL,
  UNO2_CHANGED_CHANNEL,
  UNO2_GET_ELIGIBILITY_CHANNEL,
  UNO2_GET_ENABLED_CHANNEL,
  UNO2_GET_STATE_CHANNEL,
  UNO2_SET_ENABLED_CHANNEL,
} from "./uno2Channels.ts";

export const UNO2_ENABLED_SETTING_KEY = "uno2Enabled";
export const UNO2_HAS_EVER_BEEN_ENABLED_KEY = "uno2HasEverBeenEnabled";
export const UNO2_FIRST_ENABLE_PENDING_KEY = "uno2FirstEnablePending";

export {
  UNO2_ACK_FIRST_ENABLE_CHANNEL,
  UNO2_CHANGED_CHANNEL,
  UNO2_GET_ELIGIBILITY_CHANNEL,
  UNO2_GET_ENABLED_CHANNEL,
  UNO2_GET_STATE_CHANNEL,
  UNO2_SET_ENABLED_CHANNEL,
};

export type Uno2EnabledListener = (enabled: boolean) => void;

export interface PersistedUno2State {
  readonly enabled: boolean;
  readonly hasEverBeenEnabled: boolean;
  readonly firstEnablePending: boolean;
}

export interface Uno2SwitchController {
  readonly isUno2Enabled: () => boolean;
  readonly setUno2Enabled: (value: boolean) => boolean;
  readonly getState: () => DesktopUno2State;
  readonly acknowledgeFirstEnable: () => void;
  readonly onUno2EnabledChange: (listener: Uno2EnabledListener) => () => void;
  readonly reload: () => boolean;
}

export function readUno2StateFromFile(settingsPath: string): PersistedUno2State {
  try {
    if (!FS.existsSync(settingsPath)) {
      return { enabled: false, hasEverBeenEnabled: false, firstEnablePending: false };
    }
    const raw = FS.readFileSync(settingsPath, "utf8");
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (parsed === null || typeof parsed !== "object") {
      return { enabled: false, hasEverBeenEnabled: false, firstEnablePending: false };
    }
    const enabled = parsed[UNO2_ENABLED_SETTING_KEY] === true;
    const hasEverBeenEnabled = parsed[UNO2_HAS_EVER_BEEN_ENABLED_KEY] === true || enabled;
    const firstEnablePending = parsed[UNO2_FIRST_ENABLE_PENDING_KEY] === true;
    return { enabled, hasEverBeenEnabled, firstEnablePending };
  } catch {
    return { enabled: false, hasEverBeenEnabled: false, firstEnablePending: false };
  }
}

export function readUno2EnabledFromFile(settingsPath: string): boolean {
  return readUno2StateFromFile(settingsPath).enabled;
}

export function writeUno2StateToFile(settingsPath: string, state: PersistedUno2State): void {
  let existing: Record<string, unknown> = {};
  try {
    if (FS.existsSync(settingsPath)) {
      const parsed = JSON.parse(FS.readFileSync(settingsPath, "utf8")) as unknown;
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        existing = { ...(parsed as Record<string, unknown>) };
      }
    }
  } catch {
    existing = {};
  }

  const next: Record<string, unknown> = {
    ...existing,
    [UNO2_ENABLED_SETTING_KEY]: Boolean(state.enabled),
    [UNO2_HAS_EVER_BEEN_ENABLED_KEY]: Boolean(state.hasEverBeenEnabled),
    [UNO2_FIRST_ENABLE_PENDING_KEY]: Boolean(state.firstEnablePending),
  };
  const directory = Path.dirname(settingsPath);
  const tempPath = `${settingsPath}.uno2.${process.pid}.${Date.now()}.tmp`;
  FS.mkdirSync(directory, { recursive: true });
  FS.writeFileSync(tempPath, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  FS.renameSync(tempPath, settingsPath);
}

export function writeUno2EnabledToFile(settingsPath: string, enabled: boolean): void {
  const prev = readUno2StateFromFile(settingsPath);
  const nextEnabled = Boolean(enabled);
  const isFirstEnable = nextEnabled && !prev.hasEverBeenEnabled;
  writeUno2StateToFile(settingsPath, {
    enabled: nextEnabled,
    hasEverBeenEnabled: prev.hasEverBeenEnabled || nextEnabled,
    firstEnablePending: isFirstEnable ? true : prev.firstEnablePending,
  });
}

export function createUno2Switch(settingsPath: string): Uno2SwitchController {
  let state = readUno2StateFromFile(settingsPath);
  const listeners = new Set<Uno2EnabledListener>();

  const emit = (next: boolean): void => {
    for (const listener of listeners) {
      try {
        listener(next);
      } catch {
        // isolate subscriber errors
      }
    }
  };

  return {
    isUno2Enabled: () => state.enabled,
    getState: () => ({
      enabled: state.enabled,
      firstEnablePending: state.firstEnablePending,
    }),
    setUno2Enabled: (value: boolean) => {
      const nextEnabled = Boolean(value);
      const isFirstEnable = nextEnabled && !state.hasEverBeenEnabled;
      const nextState: PersistedUno2State = {
        enabled: nextEnabled,
        hasEverBeenEnabled: state.hasEverBeenEnabled || nextEnabled,
        firstEnablePending: isFirstEnable ? true : state.firstEnablePending,
      };
      writeUno2StateToFile(settingsPath, nextState);
      const changed = nextState.enabled !== state.enabled;
      state = nextState;
      if (changed) {
        emit(nextState.enabled);
      }
      return state.enabled;
    },
    acknowledgeFirstEnable: () => {
      if (!state.firstEnablePending) return;
      state = { ...state, firstEnablePending: false };
      writeUno2StateToFile(settingsPath, state);
    },
    onUno2EnabledChange: (listener: Uno2EnabledListener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    reload: () => {
      const next = readUno2StateFromFile(settingsPath);
      const changed = next.enabled !== state.enabled;
      state = next;
      if (changed) {
        emit(next.enabled);
      }
      return state.enabled;
    },
  };
}

let defaultSwitch: Uno2SwitchController | null = null;

export function configureUno2Switch(settingsPath: string): Uno2SwitchController {
  defaultSwitch = createUno2Switch(settingsPath);
  return defaultSwitch;
}

export function isUno2Enabled(): boolean {
  return defaultSwitch?.isUno2Enabled() ?? false;
}

export function setUno2Enabled(value: boolean): boolean {
  if (!defaultSwitch) {
    throw new Error("Uno 2.0 switch has not been configured with a desktop settings path.");
  }
  return defaultSwitch.setUno2Enabled(value);
}

export function onUno2EnabledChange(listener: Uno2EnabledListener): () => void {
  if (!defaultSwitch) {
    throw new Error("Uno 2.0 switch has not been configured with a desktop settings path.");
  }
  return defaultSwitch.onUno2EnabledChange(listener);
}

/**
 * Window title overrides (e.g. "Uno Work 2.0 — test") are strictly limited to
 * development or stage builds and must never trigger in a normal release build.
 */
export function resolveUno2DisplayNameOverride(input: {
  readonly isDevelopment: boolean;
  readonly flavor: DesktopFlavor;
  readonly envTitle: string | undefined;
}): string | undefined {
  if (!input.isDevelopment && input.flavor !== "stage") {
    return undefined;
  }
  const trimmed = input.envTitle?.trim();
  return trimmed ? trimmed : undefined;
}

export interface DesktopStaticDirs {
  readonly classic: string | null;
  readonly uno2: string | null;
}

/**
 * Resolves the child backend entry script for the active mode:
 * - `uno2Enabled === false`: exact release server (`apps/server/dist/bin.mjs`)
 * - `uno2Enabled === true`: isolated Uno Work 2.0 server (`apps/server2/dist/bin.mjs`)
 */
export function resolveDesktopBackendEntry(appRoot: string, uno2Enabled: boolean): string {
  return Path.join(appRoot, uno2Enabled ? "apps/server2/dist/bin.mjs" : "apps/server/dist/bin.mjs");
}

/**
 * Resolves both bundled UI static directories (release `apps/server/dist/client`
 * and Uno 2.0 `apps/server2/dist/client`) under the desktop app root, falling
 * back to monorepo `apps/web/dist` and `apps/web2/dist` in unpackaged runs.
 */
export function resolveDesktopStaticDirs(appRoot: string): DesktopStaticDirs {
  const pickFirstExisting = (candidates: ReadonlyArray<string>): string | null => {
    for (const candidate of candidates) {
      if (FS.existsSync(Path.join(candidate, "index.html"))) {
        return candidate;
      }
    }
    return null;
  };
  return {
    classic: pickFirstExisting([
      Path.join(appRoot, "apps/server/dist/client"),
      Path.join(appRoot, "apps/web/dist"),
    ]),
    uno2: pickFirstExisting([
      Path.join(appRoot, "apps/server2/dist/client"),
      Path.join(appRoot, "apps/web2/dist"),
    ]),
  };
}

/**
 * Selects which static root directory serves a desktop `t3://` protocol request:
 * follows the active running server (`classic` vs `uno2`), while keeping
 * `/assets/` vs `/assets2/` pinned to their own bundles.
 */
export function selectDesktopStaticRoot(input: {
  readonly requestUrl: string;
  readonly uno2Enabled: boolean;
  readonly classicRoot: string;
  readonly uno2Root: string | null;
}): string | null {
  try {
    const url = new URL(input.requestUrl);
    if (url.pathname.startsWith("/assets2/")) {
      return input.uno2Root;
    }
    if (url.pathname.startsWith("/assets/")) {
      return input.classicRoot;
    }
  } catch {
    // malformed URL falls back to active server state
  }
  return input.uno2Enabled && input.uno2Root ? input.uno2Root : input.classicRoot;
}

/**
 * Computes the URL that Electron's main BrowserWindow loads.
 *
 * In packaged mode the desktop starts the matching server (`apps/server` or
 * `apps/server2`), so the window simply loads `backendHttpUrl` (only appending
 * `?uno2First=1` while the first-enable transition marker is pending).
 */
export function resolveDesktopMainWindowUrl(input: {
  readonly isDevelopment: boolean;
  readonly uno2Enabled: boolean;
  readonly firstEnablePending: boolean;
  readonly backendHttpUrl: string;
  readonly devServerUrl?: string | undefined;
  readonly devServerUrl2?: string | undefined;
}): string {
  if (input.isDevelopment) {
    const base =
      input.uno2Enabled && input.devServerUrl2?.trim()
        ? input.devServerUrl2.trim()
        : (input.devServerUrl ?? "");
    if (!input.uno2Enabled || !input.firstEnablePending || !base) {
      return base;
    }
    try {
      const url = new URL(base);
      url.searchParams.set(UNO2_FIRST_ENABLE_QUERY_PARAM, "1");
      return url.toString();
    } catch {
      return base;
    }
  }

  if (!input.uno2Enabled || !input.firstEnablePending) {
    return input.backendHttpUrl;
  }

  try {
    const url = new URL(input.backendHttpUrl);
    url.searchParams.set(UNO2_FIRST_ENABLE_QUERY_PARAM, "1");
    return url.toString();
  } catch {
    return input.backendHttpUrl;
  }
}

/**
 * Computes the base URL for the Quick Bar (`#/summon`) window: served directly
 * by `apps/server2`, and available only when Uno Work 2.0 is enabled.
 */
export function resolveDesktopSummonBaseUrl(input: {
  readonly isDevelopment: boolean;
  readonly uno2Enabled?: boolean;
  readonly backendHttpUrl: string;
  readonly devServerUrl?: string | undefined;
  readonly devServerUrl2?: string | undefined;
}): string | null {
  if (input.uno2Enabled === false) {
    return null;
  }
  if (input.isDevelopment) {
    const candidate = input.devServerUrl2?.trim() || input.devServerUrl?.trim() || "";
    return candidate || null;
  }
  return input.backendHttpUrl || null;
}

export interface Uno2EligibilityResult {
  readonly eligible: boolean;
  readonly transient: boolean;
}

export interface Uno2EligibilityCheckerDeps {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly getAccountStatus: () => DesktopUnoAccountStatus;
  readonly probeBotsHealth?: () => Promise<DesktopUnoAccountResponse>;
  readonly requestAccount?: (input: DesktopUnoAccountRequest) => Promise<DesktopUnoAccountResponse>;
  readonly hasUno2Bundle?: () => boolean;
}

export interface Uno2EligibilityChecker {
  readonly check: () => Promise<boolean>;
  readonly checkDetailed: () => Promise<Uno2EligibilityResult>;
  readonly reset: () => void;
}

/**
 * Checks whether the signed-in Uno account is allowed into Uno Work 2.0 by the
 * console (`GET /api/v1/work/bots/health` answers non-404) and caches the result
 * for the current desktop session (reset on sign-in / sign-out).
 */
export function createUno2EligibilityChecker(
  deps: Uno2EligibilityCheckerDeps,
): Uno2EligibilityChecker {
  let cached: boolean | null = null;
  let inFlight: Promise<Uno2EligibilityResult> | null = null;

  const checkDetailed = async (): Promise<Uno2EligibilityResult> => {
    if (isUno2ForceAllowedByEnv(deps.env)) {
      return { eligible: true, transient: false };
    }
    if (deps.hasUno2Bundle && !deps.hasUno2Bundle()) {
      return { eligible: false, transient: false };
    }
    const status = deps.getAccountStatus();
    if (!status.signedIn) {
      cached = null;
      return { eligible: false, transient: false };
    }
    if (cached !== null) {
      return { eligible: cached, transient: false };
    }
    if (inFlight !== null) {
      return inFlight;
    }

    const probe: Promise<Uno2EligibilityResult> = (async () => {
      try {
        const response = deps.probeBotsHealth
          ? await deps.probeBotsHealth()
          : await deps.requestAccount!({
              method: "GET",
              path: UNO2_DESKTOP_BOTS_PROBE_PATH,
            });
        const isLocalNetworkFailure =
          response.status === 503 &&
          response.body !== null &&
          typeof response.body === "object" &&
          (response.body as { error?: unknown }).error === "BOTS_UNAVAILABLE";
        const eligible = isUno2BotsProbeEligible({
          status: response.status,
          body: response.body,
        });
        if (!isLocalNetworkFailure) {
          cached = eligible;
        }
        return { eligible, transient: isLocalNetworkFailure };
      } catch {
        return { eligible: false, transient: true };
      }
    })().finally(() => {
      if (inFlight === probe) {
        inFlight = null;
      }
    });
    inFlight = probe;
    return probe;
  };

  return {
    checkDetailed,
    check: async () => (await checkDetailed()).eligible,
    reset: () => {
      cached = null;
      inFlight = null;
    },
  };
}

export interface Uno2SummonLifecycle {
  readonly warmUp: () => void;
  readonly onAppFocus: () => void;
  readonly dispose: () => void;
}

export interface Uno2RuntimeGateDeps<TSummon extends Uno2SummonLifecycle> {
  readonly switchController: Uno2SwitchController;
  readonly createSummonController: () => TSummon;
  readonly applyAutoplaySwitch: () => void;
  readonly setMediaPermissionHandlers: (enabled: boolean) => void;
  readonly flushUnsavedDrafts: () => Promise<void>;
  readonly notifyWindowsSwitchChanged?: (enabled: boolean) => void;
  readonly onRuntimeStateChange?: (enabled: boolean) => void;
  readonly deferSummonWarmUpOnSwitch?: boolean;
  readonly getBackendThreadpoolSize?: () => string;
}

export interface Uno2RuntimeGate<TSummon extends Uno2SummonLifecycle> {
  readonly isEnabled: () => boolean;
  readonly setEnabled: (value: boolean) => boolean;
  readonly getState: () => DesktopUno2State;
  readonly acknowledgeFirstEnable: () => void;
  readonly applyEarlyStartupSwitches: () => void;
  readonly configureSessionPermissions: () => void;
  readonly resolveBackendEnv: () => Record<string, string>;
  readonly onMainWindowCreated: () => void;
  readonly warmUpSummonIfEnabled: () => void;
  readonly getSummonController: () => TSummon | null;
  readonly getActiveSummonController: () => TSummon | null;
  readonly onAppFocus: () => void;
  readonly shouldFlushDraftsOnQuit: () => boolean;
  readonly flushUnsavedDraftsIfEnabled: () => Promise<void>;
  readonly dispose: () => void;
}

/**
 * Coordinates every autonomous Uno Work 2.0 desktop capability behind the
 * single `Uno2SwitchController`.
 *
 * When `isUno2Enabled()` is `false`:
 * - no summon controller / Quick Bar window / global shortcuts / hotkey helper
 *   / TTS voice service / macOS computer actions are ever created or warmed up;
 * - no autoplay CLI switch or custom media permission handlers are installed;
 * - no quit draft flush deferral or UV_THREADPOOL_SIZE override is applied.
 */
export function createUno2RuntimeGate<TSummon extends Uno2SummonLifecycle>(
  deps: Uno2RuntimeGateDeps<TSummon>,
): Uno2RuntimeGate<TSummon> {
  let summonController: TSummon | null = null;
  let mainWindowReady = false;
  let sessionConfigured = false;
  let disposed = false;

  const ensureSummonController = (): TSummon | null => {
    if (disposed || !deps.switchController.isUno2Enabled()) {
      return null;
    }
    summonController ??= deps.createSummonController();
    return summonController;
  };

  const disposeSummonController = (): void => {
    if (!summonController) return;
    const current = summonController;
    summonController = null;
    current.dispose();
  };

  const unsubscribe = deps.switchController.onUno2EnabledChange((enabled) => {
    if (disposed) return;
    if (enabled) {
      deps.onRuntimeStateChange?.(true);
      if (sessionConfigured) {
        deps.setMediaPermissionHandlers(true);
      }
      if (mainWindowReady && !deps.deferSummonWarmUpOnSwitch) {
        ensureSummonController()?.warmUp();
      }
    } else {
      disposeSummonController();
      if (sessionConfigured) {
        deps.setMediaPermissionHandlers(false);
      }
      deps.onRuntimeStateChange?.(false);
    }
    deps.notifyWindowsSwitchChanged?.(enabled);
  });

  return {
    isEnabled: () => deps.switchController.isUno2Enabled(),
    setEnabled: (value: boolean) => deps.switchController.setUno2Enabled(value),
    getState: () => deps.switchController.getState(),
    acknowledgeFirstEnable: () => deps.switchController.acknowledgeFirstEnable(),
    applyEarlyStartupSwitches: () => {
      if (!deps.switchController.isUno2Enabled()) return;
      deps.applyAutoplaySwitch();
    },
    configureSessionPermissions: () => {
      sessionConfigured = true;
      if (!deps.switchController.isUno2Enabled()) return;
      deps.setMediaPermissionHandlers(true);
    },
    resolveBackendEnv: () => {
      if (!deps.switchController.isUno2Enabled()) return {};
      return {
        UV_THREADPOOL_SIZE: deps.getBackendThreadpoolSize?.() ?? "16",
      };
    },
    onMainWindowCreated: () => {
      mainWindowReady = true;
      if (!deps.switchController.isUno2Enabled()) return;
      ensureSummonController()?.warmUp();
    },
    warmUpSummonIfEnabled: () => {
      if (disposed || !mainWindowReady || !deps.switchController.isUno2Enabled()) return;
      ensureSummonController()?.warmUp();
    },
    getSummonController: () => ensureSummonController(),
    getActiveSummonController: () => summonController,
    onAppFocus: () => {
      if (!deps.switchController.isUno2Enabled()) return;
      summonController?.onAppFocus();
    },
    shouldFlushDraftsOnQuit: () => deps.switchController.isUno2Enabled(),
    flushUnsavedDraftsIfEnabled: async () => {
      if (!deps.switchController.isUno2Enabled()) return;
      await deps.flushUnsavedDrafts();
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      unsubscribe();
      disposeSummonController();
    },
  };
}

export interface Uno2BackendSwitcherDeps {
  readonly runtime: Pick<
    Uno2RuntimeGate<Uno2SummonLifecycle>,
    "isEnabled" | "setEnabled" | "warmUpSummonIfEnabled"
  >;
  readonly eligibility: Uno2EligibilityChecker;
  readonly isForceAllowed: () => boolean;
  readonly isSignedIn: () => boolean;
  readonly hasUno2Server: () => boolean;
  readonly stopBackendAndWaitForExit: () => Promise<void>;
  readonly startBackend: () => void;
  readonly waitForBackendReady: () => Promise<void>;
  readonly reloadMainWindow: () => void;
  readonly notifySwitchChanged: (enabled: boolean) => void;
  readonly log?: (message: string, details?: Record<string, unknown>) => void;
}

export interface Uno2BackendSwitcher {
  readonly setEnabled: (nextEnabled: boolean) => Promise<boolean>;
  readonly reconcileBeforeStartup: () => boolean;
  readonly verifyAfterStartup: () => Promise<void>;
  readonly handleAccountChanged: (input: {
    readonly signedIn: boolean;
    readonly accountChanged: boolean;
  }) => Promise<void>;
}

/**
 * Coordinates switching between the release server (`apps/server`) and the
 * isolated Uno Work 2.0 server (`apps/server2`) in the main process, enforcing
 * console eligibility and rolling back cleanly if `server2` fails to start.
 */
export function createUno2BackendSwitcher(deps: Uno2BackendSwitcherDeps): Uno2BackendSwitcher {
  let switchInFlight: Promise<boolean> | null = null;

  const performSwitch = async (nextEnabled: boolean): Promise<boolean> => {
    if (nextEnabled) {
      if (!deps.hasUno2Server()) {
        deps.log?.("[desktop] refusing Uno 2.0 enable: server2 bundle is missing");
        return false;
      }
      const eligible = await deps.eligibility.check();
      if (!eligible) {
        deps.log?.("[desktop] refusing Uno 2.0 enable: account is not eligible");
        return false;
      }
      if (deps.runtime.isEnabled()) {
        return true;
      }
      await deps.stopBackendAndWaitForExit();
      deps.runtime.setEnabled(true);
      deps.startBackend();
      try {
        await deps.waitForBackendReady();
      } catch (error) {
        deps.log?.("[desktop] server2 failed to become ready; rolling back to classic server", {
          error: error instanceof Error ? error.message : String(error),
        });
        deps.runtime.setEnabled(false);
        await deps.stopBackendAndWaitForExit();
        deps.startBackend();
        await deps.waitForBackendReady().catch(() => undefined);
        deps.notifySwitchChanged(false);
        deps.reloadMainWindow();
        return false;
      }
      deps.runtime.warmUpSummonIfEnabled();
      deps.notifySwitchChanged(true);
      deps.reloadMainWindow();
      return true;
    }

    if (!deps.runtime.isEnabled()) {
      return false;
    }
    // Tear down Uno 2.0 runtime (summon, hotkeys, 2.0 IPC) before stopping server2.
    deps.runtime.setEnabled(false);
    await deps.stopBackendAndWaitForExit();
    deps.startBackend();
    await deps.waitForBackendReady().catch((error) => {
      deps.log?.("[desktop] classic server readiness warning after disabling Uno 2.0", {
        error: error instanceof Error ? error.message : String(error),
      });
    });
    deps.notifySwitchChanged(false);
    deps.reloadMainWindow();
    return false;
  };

  const setEnabled = (nextEnabled: boolean): Promise<boolean> => {
    if (switchInFlight) {
      return switchInFlight.then(() => setEnabled(nextEnabled));
    }
    const job = performSwitch(nextEnabled).finally(() => {
      if (switchInFlight === job) {
        switchInFlight = null;
      }
    });
    switchInFlight = job;
    return job;
  };

  return {
    setEnabled,
    reconcileBeforeStartup: () => {
      if (!deps.runtime.isEnabled()) {
        return false;
      }
      if (!deps.hasUno2Server()) {
        deps.log?.("[desktop] resetting Uno 2.0 on startup: server2 bundle is missing");
        deps.runtime.setEnabled(false);
        return false;
      }
      if (!deps.isForceAllowed() && !deps.isSignedIn()) {
        deps.log?.("[desktop] resetting Uno 2.0 on startup: account is signed out");
        deps.runtime.setEnabled(false);
        return false;
      }
      return true;
    },
    verifyAfterStartup: async () => {
      if (!deps.runtime.isEnabled() || deps.isForceAllowed()) {
        return;
      }
      if (!deps.isSignedIn()) {
        await setEnabled(false);
        return;
      }
      const result = await deps.eligibility.checkDetailed();
      if (!result.eligible && !result.transient) {
        deps.log?.("[desktop] resetting Uno 2.0 after startup: account is not eligible");
        await setEnabled(false);
      }
    },
    handleAccountChanged: async (input) => {
      deps.eligibility.reset();
      if (!deps.runtime.isEnabled()) {
        return;
      }
      if (!input.signedIn || input.accountChanged) {
        deps.log?.("[desktop] resetting Uno 2.0 after account change/sign-out", input);
        await setEnabled(false);
        return;
      }
      if (!deps.isForceAllowed()) {
        const result = await deps.eligibility.checkDetailed();
        if (!result.eligible && !result.transient) {
          deps.log?.("[desktop] resetting Uno 2.0: signed-in account is not eligible");
          await setEnabled(false);
        }
      }
    },
  };
}
