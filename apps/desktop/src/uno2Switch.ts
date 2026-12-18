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

import type { DesktopFlavor } from "./desktopFlavor.ts";

export const UNO2_ENABLED_SETTING_KEY = "uno2Enabled";
export const UNO2_GET_ENABLED_CHANNEL = "desktop:uno2-get-enabled";
export const UNO2_SET_ENABLED_CHANNEL = "desktop:uno2-set-enabled";
export const UNO2_CHANGED_CHANNEL = "desktop:uno2-changed";

export type Uno2EnabledListener = (enabled: boolean) => void;

export interface Uno2SwitchController {
  readonly isUno2Enabled: () => boolean;
  readonly setUno2Enabled: (value: boolean) => boolean;
  readonly onUno2EnabledChange: (listener: Uno2EnabledListener) => () => void;
  readonly reload: () => boolean;
}

export function readUno2EnabledFromFile(settingsPath: string): boolean {
  try {
    if (!FS.existsSync(settingsPath)) {
      return false;
    }
    const raw = FS.readFileSync(settingsPath, "utf8");
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    return (
      parsed !== null && typeof parsed === "object" && parsed[UNO2_ENABLED_SETTING_KEY] === true
    );
  } catch {
    return false;
  }
}

export function writeUno2EnabledToFile(settingsPath: string, enabled: boolean): void {
  const normalized = Boolean(enabled);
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
    [UNO2_ENABLED_SETTING_KEY]: normalized,
  };
  const directory = Path.dirname(settingsPath);
  const tempPath = `${settingsPath}.uno2.${process.pid}.${Date.now()}.tmp`;
  FS.mkdirSync(directory, { recursive: true });
  FS.writeFileSync(tempPath, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  FS.renameSync(tempPath, settingsPath);
}

export function createUno2Switch(settingsPath: string): Uno2SwitchController {
  let enabled = readUno2EnabledFromFile(settingsPath);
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
    isUno2Enabled: () => enabled,
    setUno2Enabled: (value: boolean) => {
      const next = Boolean(value);
      writeUno2EnabledToFile(settingsPath, next);
      if (next !== enabled) {
        enabled = next;
        emit(next);
      }
      return enabled;
    },
    onUno2EnabledChange: (listener: Uno2EnabledListener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    reload: () => {
      const next = readUno2EnabledFromFile(settingsPath);
      if (next !== enabled) {
        enabled = next;
        emit(next);
      }
      return enabled;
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
  readonly getBackendThreadpoolSize?: () => string;
}

export interface Uno2RuntimeGate<TSummon extends Uno2SummonLifecycle> {
  readonly isEnabled: () => boolean;
  readonly setEnabled: (value: boolean) => boolean;
  readonly applyEarlyStartupSwitches: () => void;
  readonly configureSessionPermissions: () => void;
  readonly resolveBackendEnv: () => Record<string, string>;
  readonly onMainWindowCreated: () => void;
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
 *
 * Toggling `false -> true` at runtime activates summon/hotkeys/permissions
 * immediately without restart (only Chromium's `autoplay-policy` CLI switch and
 * backend `UV_THREADPOOL_SIZE` require a restart to take effect).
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
      if (sessionConfigured) {
        deps.setMediaPermissionHandlers(true);
      }
      if (mainWindowReady) {
        ensureSummonController()?.warmUp();
      }
    } else {
      disposeSummonController();
      if (sessionConfigured) {
        deps.setMediaPermissionHandlers(false);
      }
    }
    deps.notifyWindowsSwitchChanged?.(enabled);
  });

  return {
    isEnabled: () => deps.switchController.isUno2Enabled(),
    setEnabled: (value: boolean) => deps.switchController.setUno2Enabled(value),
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
