import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { resolveDesktopAppBranding } from "./appBranding.ts";
import { readDesktopSettings, writeDesktopSettings } from "./desktopSettings.ts";
import {
  configureUno2Switch,
  createUno2RuntimeGate,
  createUno2Switch,
  isUno2Enabled,
  onUno2EnabledChange,
  readUno2EnabledFromFile,
  resolveUno2DisplayNameOverride,
  setUno2Enabled,
  type Uno2SummonLifecycle,
} from "./uno2Switch.ts";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    FS.rmSync(dir, { recursive: true, force: true });
  }
});

function makeSettingsPath(): string {
  const dir = FS.mkdtempSync(Path.join(OS.tmpdir(), "uno2-switch-test-"));
  tempDirs.push(dir);
  return Path.join(dir, "desktop-settings.json");
}

describe("uno2Switch persistence and events", () => {
  it("defaults to false when settings file is missing, empty, or malformed", () => {
    const missingPath = makeSettingsPath();
    expect(readUno2EnabledFromFile(missingPath)).toBe(false);
    expect(createUno2Switch(missingPath).isUno2Enabled()).toBe(false);

    FS.writeFileSync(missingPath, "{not-valid-json", "utf8");
    expect(readUno2EnabledFromFile(missingPath)).toBe(false);

    FS.writeFileSync(missingPath, JSON.stringify({ uno2Enabled: "true" }), "utf8");
    expect(readUno2EnabledFromFile(missingPath)).toBe(false);
  });

  it("persists uno2Enabled in desktop-settings.json without clobbering release settings", () => {
    const settingsPath = makeSettingsPath();
    writeDesktopSettings(settingsPath, {
      serverExposureMode: "network-accessible",
      tailscaleServeEnabled: true,
      tailscaleServePort: 8443,
      updateChannel: "nightly",
      updateChannelConfiguredByUser: true,
    });

    const sw = createUno2Switch(settingsPath);
    expect(sw.isUno2Enabled()).toBe(false);
    expect(sw.setUno2Enabled(true)).toBe(true);
    expect(readUno2EnabledFromFile(settingsPath)).toBe(true);

    // Release settings remain intact after toggling Uno 2.0.
    expect(readDesktopSettings(settingsPath, "0.0.213")).toEqual({
      serverExposureMode: "network-accessible",
      tailscaleServeEnabled: true,
      tailscaleServePort: 8443,
      updateChannel: "nightly",
      updateChannelConfiguredByUser: true,
    });

    // Updating release settings preserves uno2Enabled on disk.
    writeDesktopSettings(settingsPath, {
      serverExposureMode: "local-only",
      tailscaleServeEnabled: false,
      tailscaleServePort: 443,
      updateChannel: "latest",
      updateChannelConfiguredByUser: true,
    });
    expect(readUno2EnabledFromFile(settingsPath)).toBe(true);
  });

  it("emits change events only on real state transitions and supports module-level helpers", () => {
    const settingsPath = makeSettingsPath();
    configureUno2Switch(settingsPath);
    expect(isUno2Enabled()).toBe(false);

    const seen: boolean[] = [];
    const unsubscribe = onUno2EnabledChange((enabled) => seen.push(enabled));

    expect(setUno2Enabled(false)).toBe(false);
    expect(seen).toEqual([]);

    expect(setUno2Enabled(true)).toBe(true);
    expect(setUno2Enabled(true)).toBe(true);
    expect(setUno2Enabled(false)).toBe(false);
    expect(seen).toEqual([true, false]);

    unsubscribe();
    expect(setUno2Enabled(true)).toBe(true);
    expect(seen).toEqual([true, false]);
  });
});

describe("resolveUno2DisplayNameOverride (release branding guard)", () => {
  it("never applies UNO_WORK_WINDOW_TITLE override in a normal release build", () => {
    const override = resolveUno2DisplayNameOverride({
      isDevelopment: false,
      flavor: "release",
      envTitle: "Uno Work 2.0 — test",
    });
    expect(override).toBeUndefined();
    expect(
      resolveDesktopAppBranding({
        isDevelopment: false,
        appVersion: "0.0.213",
        flavor: "release",
        displayNameOverride: override,
      }),
    ).toEqual({
      baseName: "Uno Work",
      stageLabel: "Alpha",
      displayName: "Uno Work (Alpha)",
    });
  });

  it("allows title override only in dev or stage builds", () => {
    expect(
      resolveUno2DisplayNameOverride({
        isDevelopment: true,
        flavor: "release",
        envTitle: "  Uno Work 2.0 — test  ",
      }),
    ).toBe("Uno Work 2.0 — test");

    expect(
      resolveUno2DisplayNameOverride({
        isDevelopment: false,
        flavor: "stage",
        envTitle: "Uno Work 2.0 — test",
      }),
    ).toBe("Uno Work 2.0 — test");
  });
});

describe("createUno2RuntimeGate", () => {
  function makeSummonSpy(): Uno2SummonLifecycle & {
    warmUp: ReturnType<typeof vi.fn<() => void>>;
    onAppFocus: ReturnType<typeof vi.fn<() => void>>;
    dispose: ReturnType<typeof vi.fn<() => void>>;
  } {
    return {
      warmUp: vi.fn<() => void>(),
      onAppFocus: vi.fn<() => void>(),
      dispose: vi.fn<() => void>(),
    };
  }

  it("invokes zero Uno 2.0 startup, background, hotkey, TTS, window, or quit hooks when disabled", async () => {
    const settingsPath = makeSettingsPath();
    const switchController = createUno2Switch(settingsPath);
    const summonSpy = makeSummonSpy();
    const createSummonController = vi.fn(() => summonSpy);
    const applyAutoplaySwitch = vi.fn();
    const setMediaPermissionHandlers = vi.fn();
    const flushUnsavedDrafts = vi.fn(async () => undefined);
    const notifyWindowsSwitchChanged = vi.fn();

    const gate = createUno2RuntimeGate({
      switchController,
      createSummonController,
      applyAutoplaySwitch,
      setMediaPermissionHandlers,
      flushUnsavedDrafts,
      notifyWindowsSwitchChanged,
    });

    expect(gate.isEnabled()).toBe(false);

    // Full desktop lifecycle with switch OFF:
    gate.applyEarlyStartupSwitches();
    gate.configureSessionPermissions();
    expect(gate.resolveBackendEnv()).toEqual({});
    gate.onMainWindowCreated();
    expect(gate.getSummonController()).toBeNull();
    expect(gate.getActiveSummonController()).toBeNull();
    gate.onAppFocus();
    expect(gate.shouldFlushDraftsOnQuit()).toBe(false);
    await gate.flushUnsavedDraftsIfEnabled();
    gate.dispose();

    // Nothing from Uno Work 2.0 was created or invoked:
    expect(applyAutoplaySwitch).not.toHaveBeenCalled();
    expect(setMediaPermissionHandlers).not.toHaveBeenCalled();
    expect(createSummonController).not.toHaveBeenCalled();
    expect(summonSpy.warmUp).not.toHaveBeenCalled();
    expect(summonSpy.onAppFocus).not.toHaveBeenCalled();
    expect(summonSpy.dispose).not.toHaveBeenCalled();
    expect(flushUnsavedDrafts).not.toHaveBeenCalled();
    expect(notifyWindowsSwitchChanged).not.toHaveBeenCalled();
  });

  it("activates summon/hotkeys/permissions live on false -> true and tears down cleanly on true -> false", async () => {
    const settingsPath = makeSettingsPath();
    const switchController = createUno2Switch(settingsPath);
    const created: Array<ReturnType<typeof makeSummonSpy>> = [];
    const createSummonController = vi.fn(() => {
      const spy = makeSummonSpy();
      created.push(spy);
      return spy;
    });
    const applyAutoplaySwitch = vi.fn();
    const setMediaPermissionHandlers = vi.fn();
    const flushUnsavedDrafts = vi.fn(async () => undefined);
    const notifyWindowsSwitchChanged = vi.fn();

    const gate = createUno2RuntimeGate({
      switchController,
      createSummonController,
      applyAutoplaySwitch,
      setMediaPermissionHandlers,
      flushUnsavedDrafts,
      notifyWindowsSwitchChanged,
    });

    // Boot while disabled.
    gate.applyEarlyStartupSwitches();
    gate.configureSessionPermissions();
    gate.onMainWindowCreated();
    expect(createSummonController).not.toHaveBeenCalled();

    // Flip ON at runtime: activates summon controller & media permissions without restart.
    expect(gate.setEnabled(true)).toBe(true);
    expect(setMediaPermissionHandlers).toHaveBeenLastCalledWith(true);
    expect(createSummonController).toHaveBeenCalledTimes(1);
    expect(created[0]?.warmUp).toHaveBeenCalledTimes(1);
    expect(notifyWindowsSwitchChanged).toHaveBeenLastCalledWith(true);
    expect(gate.getSummonController()).toBe(created[0]);
    expect(gate.resolveBackendEnv()).toEqual({ UV_THREADPOOL_SIZE: "16" });

    gate.onAppFocus();
    expect(created[0]?.onAppFocus).toHaveBeenCalledTimes(1);

    expect(gate.shouldFlushDraftsOnQuit()).toBe(true);
    await gate.flushUnsavedDraftsIfEnabled();
    expect(flushUnsavedDrafts).toHaveBeenCalledTimes(1);

    // Flip OFF at runtime: tears down summon controller & resets media permissions.
    expect(gate.setEnabled(false)).toBe(false);
    expect(created[0]?.dispose).toHaveBeenCalledTimes(1);
    expect(setMediaPermissionHandlers).toHaveBeenLastCalledWith(false);
    expect(notifyWindowsSwitchChanged).toHaveBeenLastCalledWith(false);
    expect(gate.getActiveSummonController()).toBeNull();
    expect(gate.getSummonController()).toBeNull();
    expect(gate.shouldFlushDraftsOnQuit()).toBe(false);

    gate.dispose();
  });

  it("activates early startup switches and warms up on boot when persisted true", () => {
    const settingsPath = makeSettingsPath();
    createUno2Switch(settingsPath).setUno2Enabled(true);

    const switchController = createUno2Switch(settingsPath);
    const summonSpy = makeSummonSpy();
    const applyAutoplaySwitch = vi.fn();
    const setMediaPermissionHandlers = vi.fn();

    const gate = createUno2RuntimeGate({
      switchController,
      createSummonController: () => summonSpy,
      applyAutoplaySwitch,
      setMediaPermissionHandlers,
      flushUnsavedDrafts: async () => undefined,
    });

    gate.applyEarlyStartupSwitches();
    gate.configureSessionPermissions();
    gate.onMainWindowCreated();

    expect(applyAutoplaySwitch).toHaveBeenCalledTimes(1);
    expect(setMediaPermissionHandlers).toHaveBeenCalledWith(true);
    expect(summonSpy.warmUp).toHaveBeenCalledTimes(1);
    expect(gate.resolveBackendEnv()).toEqual({ UV_THREADPOOL_SIZE: "16" });

    gate.dispose();
    expect(summonSpy.dispose).toHaveBeenCalledTimes(1);
  });
});
