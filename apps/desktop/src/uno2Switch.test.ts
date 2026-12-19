import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { resolveDesktopAppBranding } from "./appBranding.ts";
import { readDesktopSettings, writeDesktopSettings } from "./desktopSettings.ts";
import {
  configureUno2Switch,
  createUno2BackendSwitcher,
  createUno2EligibilityChecker,
  createUno2EligibilityGrant,
  createUno2RuntimeGate,
  createUno2Switch,
  isMainWindowTopFrameSender,
  isUno2EligibilityGrantValid,
  isUno2Enabled,
  onUno2EnabledChange,
  readUno2EnabledFromFile,
  readUno2StateFromFile,
  resolveDesktopBackendEntry,
  resolveDesktopMainWindowUrl,
  resolveDesktopStaticDirs,
  resolveDesktopSummonBaseUrl,
  resolveUno2DisplayNameOverride,
  selectDesktopStaticRoot,
  setUno2Enabled,
  UNO2_ELIGIBILITY_TTL_MS,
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

describe("first-enable tracking", () => {
  it("marks firstEnablePending only on the first switch-on and survives writeDesktopSettings", () => {
    const settingsPath = makeSettingsPath();
    const sw = createUno2Switch(settingsPath);
    expect(sw.getState()).toEqual({ enabled: false, firstEnablePending: false });

    sw.setUno2Enabled(true);
    expect(sw.getState()).toEqual({ enabled: true, firstEnablePending: true });
    expect(readUno2StateFromFile(settingsPath)).toEqual({
      enabled: true,
      hasEverBeenEnabled: true,
      firstEnablePending: true,
      eligibilityGrant: null,
    });

    const grant = createUno2EligibilityGrant("user:85", 1_700_000_000_000);
    sw.setEligibilityGrant(grant);

    // Release settings writes preserve first-enable fields and persisted eligibility grant.
    writeDesktopSettings(settingsPath, {
      serverExposureMode: "local-only",
      tailscaleServeEnabled: false,
      tailscaleServePort: 443,
      updateChannel: "latest",
      updateChannelConfiguredByUser: false,
    });
    expect(readUno2StateFromFile(settingsPath)).toEqual({
      enabled: true,
      hasEverBeenEnabled: true,
      firstEnablePending: true,
      eligibilityGrant: grant,
    });

    sw.acknowledgeFirstEnable();
    expect(sw.getState()).toEqual({ enabled: true, firstEnablePending: false });

    // Turning off and on a second time does not re-trigger firstEnablePending.
    sw.setUno2Enabled(false);
    expect(sw.getState()).toEqual({ enabled: false, firstEnablePending: false });
    sw.setUno2Enabled(true);
    expect(sw.getState()).toEqual({ enabled: true, firstEnablePending: false });
  });
});

describe("desktop static directory, backend entry, and URL selection", () => {
  it("resolves release server vs Uno 2.0 server2 entry points", () => {
    expect(resolveDesktopBackendEntry("/app", false)).toBe("/app/apps/server/dist/bin.mjs");
    expect(resolveDesktopBackendEntry("/app", true)).toBe("/app/apps/server2/dist/bin.mjs");
  });

  it("resolves bundled server and server2 client directories with web/web2 fallbacks", () => {
    const root = FS.mkdtempSync(Path.join(OS.tmpdir(), "uno2-static-dirs-"));
    tempDirs.push(root);

    FS.mkdirSync(Path.join(root, "apps/web/dist"), { recursive: true });
    FS.writeFileSync(Path.join(root, "apps/web/dist/index.html"), "web");
    FS.mkdirSync(Path.join(root, "apps/web2/dist"), { recursive: true });
    FS.writeFileSync(Path.join(root, "apps/web2/dist/index.html"), "web2");
    expect(resolveDesktopStaticDirs(root)).toEqual({
      classic: Path.join(root, "apps/web/dist"),
      uno2: Path.join(root, "apps/web2/dist"),
    });

    // Bundled server/dist/client and server2/dist/client take precedence.
    FS.mkdirSync(Path.join(root, "apps/server/dist/client"), { recursive: true });
    FS.writeFileSync(Path.join(root, "apps/server/dist/client/index.html"), "client");
    FS.mkdirSync(Path.join(root, "apps/server2/dist/client"), { recursive: true });
    FS.writeFileSync(Path.join(root, "apps/server2/dist/client/index.html"), "client2");
    expect(resolveDesktopStaticDirs(root)).toEqual({
      classic: Path.join(root, "apps/server/dist/client"),
      uno2: Path.join(root, "apps/server2/dist/client"),
    });
  });

  it("selects static roots from the running server and separates /assets/ from /assets2/", () => {
    const classicRoot = "/app/apps/server/dist/client";
    const uno2Root = "/app/apps/server2/dist/client";

    expect(
      selectDesktopStaticRoot({
        requestUrl: "t3://app/",
        uno2Enabled: false,
        classicRoot,
        uno2Root,
      }),
    ).toBe(classicRoot);

    expect(
      selectDesktopStaticRoot({
        requestUrl: "t3://app/",
        uno2Enabled: true,
        classicRoot,
        uno2Root,
      }),
    ).toBe(uno2Root);

    expect(
      selectDesktopStaticRoot({
        requestUrl: "t3://app/assets/main-AAAA1111.js",
        uno2Enabled: true,
        classicRoot,
        uno2Root,
      }),
    ).toBe(classicRoot);

    expect(
      selectDesktopStaticRoot({
        requestUrl: "t3://app/assets2/main-BBBB2222.js",
        uno2Enabled: false,
        classicRoot,
        uno2Root,
      }),
    ).toBe(uno2Root);

    // Query params never override the running server's static root.
    expect(
      selectDesktopStaticRoot({
        requestUrl: "t3://app/?uno2=1",
        uno2Enabled: false,
        classicRoot,
        uno2Root,
      }),
    ).toBe(classicRoot);
  });

  it("loads backend URL directly without ?uno2=1 and gates summon URL by uno2Enabled", () => {
    expect(
      resolveDesktopMainWindowUrl({
        isDevelopment: false,
        uno2Enabled: false,
        firstEnablePending: false,
        backendHttpUrl: "http://127.0.0.1:3773",
      }),
    ).toBe("http://127.0.0.1:3773");

    expect(
      resolveDesktopMainWindowUrl({
        isDevelopment: false,
        uno2Enabled: true,
        firstEnablePending: true,
        backendHttpUrl: "http://127.0.0.1:3773",
      }),
    ).toBe("http://127.0.0.1:3773/?uno2First=1");

    expect(
      resolveDesktopMainWindowUrl({
        isDevelopment: false,
        uno2Enabled: true,
        firstEnablePending: false,
        backendHttpUrl: "http://127.0.0.1:3773",
      }),
    ).toBe("http://127.0.0.1:3773");

    expect(
      resolveDesktopSummonBaseUrl({
        isDevelopment: false,
        uno2Enabled: false,
        backendHttpUrl: "http://127.0.0.1:3773",
      }),
    ).toBeNull();

    expect(
      resolveDesktopSummonBaseUrl({
        isDevelopment: false,
        uno2Enabled: true,
        backendHttpUrl: "http://127.0.0.1:3773",
      }),
    ).toBe("http://127.0.0.1:3773");
  });
});

describe("createUno2BackendSwitcher", () => {
  it("refuses enable when ineligible in main process so renderer cannot self-enable", async () => {
    const settingsPath = makeSettingsPath();
    const sw = createUno2Switch(settingsPath);
    const runtime = createUno2RuntimeGate({
      switchController: sw,
      createSummonController: () => ({ warmUp: vi.fn(), onAppFocus: vi.fn(), dispose: vi.fn() }),
      applyAutoplaySwitch: vi.fn(),
      setMediaPermissionHandlers: vi.fn(),
      flushUnsavedDrafts: async () => undefined,
      deferSummonWarmUpOnSwitch: true,
    });
    const stopBackend = vi.fn(async () => undefined);
    const startBackend = vi.fn();
    const switcher = createUno2BackendSwitcher({
      runtime,
      eligibility: {
        check: async () => false,
        checkDetailed: async () => ({ eligible: false, transient: false }),
        reset: vi.fn(),
      },
      isForceAllowed: () => false,
      isSignedIn: () => true,
      getAccountId: () => "user:85",
      hasUno2Server: () => true,
      stopBackendAndWaitForExit: stopBackend,
      startBackend,
      waitForBackendReady: async () => undefined,
      reloadMainWindow: vi.fn(),
      notifySwitchChanged: vi.fn(),
    });

    expect(await switcher.setEnabled(true)).toBe(false);
    expect(runtime.isEnabled()).toBe(false);
    expect(stopBackend).not.toHaveBeenCalled();
    expect(startBackend).not.toHaveBeenCalled();
  });

  it("swaps child servers in strict order and rolls back if server2 fails to start", async () => {
    const settingsPath = makeSettingsPath();
    const sw = createUno2Switch(settingsPath);
    const events: string[] = [];
    const runtime = createUno2RuntimeGate({
      switchController: sw,
      createSummonController: () => ({
        warmUp: () => events.push("summon:warmUp"),
        onAppFocus: vi.fn(),
        dispose: () => events.push("summon:dispose"),
      }),
      applyAutoplaySwitch: vi.fn(),
      setMediaPermissionHandlers: (enabled) => events.push(`media:${enabled}`),
      onRuntimeStateChange: (enabled) => events.push(`ipc:${enabled}`),
      flushUnsavedDrafts: async () => undefined,
      deferSummonWarmUpOnSwitch: true,
    });
    runtime.onMainWindowCreated();

    let failReady = false;
    const switcher = createUno2BackendSwitcher({
      runtime,
      eligibility: {
        check: async () => true,
        checkDetailed: async () => ({ eligible: true, transient: false }),
        reset: vi.fn(),
      },
      isForceAllowed: () => false,
      isSignedIn: () => true,
      getAccountId: () => "user:85",
      hasUno2Server: () => true,
      stopBackendAndWaitForExit: async () => {
        events.push("backend:stop");
      },
      startBackend: () => {
        events.push(`backend:start:${runtime.isEnabled() ? "server2" : "server"}`);
      },
      waitForBackendReady: async () => {
        events.push("backend:waitReady");
        if (failReady) {
          failReady = false;
          throw new Error("server2 crashed");
        }
      },
      reloadMainWindow: () => events.push("window:reload"),
      notifySwitchChanged: (enabled) => events.push(`notify:${enabled}`),
    });

    // Enable: stop classic -> enable -> start server2 -> waitReady -> summon warmUp -> notify -> reload
    expect(await switcher.setEnabled(true)).toBe(true);
    expect(events).toEqual([
      "backend:stop",
      "ipc:true",
      "backend:start:server2",
      "backend:waitReady",
      "summon:warmUp",
      "notify:true",
      "window:reload",
    ]);

    // Disable: dispose summon + remove 2.0 IPC FIRST -> stop server2 -> start classic -> waitReady -> reload
    events.length = 0;
    expect(await switcher.setEnabled(false)).toBe(false);
    expect(events).toEqual([
      "summon:dispose",
      "ipc:false",
      "backend:stop",
      "backend:start:server",
      "backend:waitReady",
      "notify:false",
      "window:reload",
    ]);

    // Rollback when server2 fails readiness
    events.length = 0;
    failReady = true;
    expect(await switcher.setEnabled(true)).toBe(false);
    expect(runtime.isEnabled()).toBe(false);
    expect(events).toEqual([
      "backend:stop",
      "ipc:true",
      "backend:start:server2",
      "backend:waitReady",
      "ipc:false",
      "backend:stop",
      "backend:start:server",
      "backend:waitReady",
      "notify:false",
      "window:reload",
    ]);
  });

  it("resets Uno 2.0 to false on sign-out, account change, and startup ineligibility", async () => {
    const settingsPath = makeSettingsPath();
    createUno2Switch(settingsPath).setUno2Enabled(true);
    const sw = createUno2Switch(settingsPath);
    const runtime = createUno2RuntimeGate({
      switchController: sw,
      createSummonController: () => ({ warmUp: vi.fn(), onAppFocus: vi.fn(), dispose: vi.fn() }),
      applyAutoplaySwitch: vi.fn(),
      setMediaPermissionHandlers: vi.fn(),
      flushUnsavedDrafts: async () => undefined,
      deferSummonWarmUpOnSwitch: true,
    });
    let signedIn = false;
    let currentAccountId: string | null = null;
    let now = 1_700_000_000_000;
    let eligibilityResult: {
      readonly eligible: boolean;
      readonly transient: boolean;
      readonly explicitDenial?: boolean;
    } = { eligible: true, transient: false };
    const resetSpy = vi.fn();
    const switcher = createUno2BackendSwitcher({
      runtime,
      eligibility: {
        check: async () => eligibilityResult.eligible,
        checkDetailed: async () => eligibilityResult,
        reset: resetSpy,
      },
      isForceAllowed: () => false,
      isSignedIn: () => signedIn,
      getAccountId: () => currentAccountId,
      hasUno2Server: () => true,
      stopBackendAndWaitForExit: async () => undefined,
      startBackend: vi.fn(),
      waitForBackendReady: async () => undefined,
      reloadMainWindow: vi.fn(),
      notifySwitchChanged: vi.fn(),
      now: () => now,
    });

    // Startup reconciliation resets immediately when signed out.
    expect(switcher.reconcileBeforeStartup()).toBe(false);
    expect(runtime.isEnabled()).toBe(false);

    // Sign in and enable, then simulate account change -> resets to false and clears grant.
    signedIn = true;
    currentAccountId = "user:85";
    expect(await switcher.setEnabled(true)).toBe(true);
    expect(runtime.getEligibilityGrant()).toEqual({
      accountId: "user:85",
      verifiedAt: now,
      expiresAt: now + UNO2_ELIGIBILITY_TTL_MS,
    });
    currentAccountId = "user:99";
    await switcher.handleAccountChanged({ signedIn: true, accountChanged: true });
    expect(resetSpy).toHaveBeenCalled();
    expect(runtime.isEnabled()).toBe(false);
    expect(runtime.getEligibilityGrant()).toBeNull();

    // Enable again, simulate transient offline error on startup -> keeps enabled while grant is valid;
    // explicit 404 denial -> resets to false and clears grant.
    expect(await switcher.setEnabled(true)).toBe(true);
    eligibilityResult = { eligible: false, transient: true, explicitDenial: false };
    await switcher.verifyAfterStartup();
    expect(runtime.isEnabled()).toBe(true);

    eligibilityResult = { eligible: false, transient: false, explicitDenial: true };
    await switcher.verifyAfterStartup();
    expect(runtime.isEnabled()).toBe(false);
    expect(runtime.getEligibilityGrant()).toBeNull();
  });

  it("clears persisted eligibility grant on sign-out and account change even when switch is OFF", async () => {
    const settingsPath = makeSettingsPath();
    const sw = createUno2Switch(settingsPath);
    const runtime = createUno2RuntimeGate({
      switchController: sw,
      createSummonController: () => ({ warmUp: vi.fn(), onAppFocus: vi.fn(), dispose: vi.fn() }),
      applyAutoplaySwitch: vi.fn(),
      setMediaPermissionHandlers: vi.fn(),
      flushUnsavedDrafts: async () => undefined,
      deferSummonWarmUpOnSwitch: true,
    });
    const notifySwitchChanged = vi.fn();
    const resetSpy = vi.fn();
    const switcher = createUno2BackendSwitcher({
      runtime,
      eligibility: {
        check: async () => true,
        checkDetailed: async () => ({ eligible: true, transient: false }),
        reset: resetSpy,
      },
      isForceAllowed: () => false,
      isSignedIn: () => false,
      getAccountId: () => null,
      hasUno2Server: () => true,
      stopBackendAndWaitForExit: async () => undefined,
      startBackend: vi.fn(),
      waitForBackendReady: async () => undefined,
      reloadMainWindow: vi.fn(),
      notifySwitchChanged,
    });

    // Switch is OFF, but a 7-day grant was previously saved on disk for user:85.
    runtime.setEligibilityGrant(createUno2EligibilityGrant("user:85", 1_700_000_000_000));
    expect(runtime.isEnabled()).toBe(false);
    expect(readUno2StateFromFile(settingsPath).eligibilityGrant?.accountId).toBe("user:85");

    // Sign-out while switch is OFF must still clear the grant on disk and notify.
    await switcher.handleAccountChanged({ signedIn: false, accountChanged: true });
    expect(resetSpy).toHaveBeenCalledTimes(1);
    expect(runtime.getEligibilityGrant()).toBeNull();
    expect(readUno2StateFromFile(settingsPath).eligibilityGrant).toBeNull();
    expect(notifySwitchChanged).toHaveBeenLastCalledWith(false);

    // Same for switching to another account while switch is OFF.
    runtime.setEligibilityGrant(createUno2EligibilityGrant("user:85", 1_700_000_000_000));
    await switcher.handleAccountChanged({ signedIn: true, accountChanged: true });
    expect(resetSpy).toHaveBeenCalledTimes(2);
    expect(runtime.getEligibilityGrant()).toBeNull();
    expect(readUno2StateFromFile(settingsPath).eligibilityGrant).toBeNull();
  });

  it("cancels in-flight enable check when user signs out or switches account mid-probe (generation guard)", async () => {
    const settingsPath = makeSettingsPath();
    const sw = createUno2Switch(settingsPath);
    const runtime = createUno2RuntimeGate({
      switchController: sw,
      createSummonController: () => ({ warmUp: vi.fn(), onAppFocus: vi.fn(), dispose: vi.fn() }),
      applyAutoplaySwitch: vi.fn(),
      setMediaPermissionHandlers: vi.fn(),
      flushUnsavedDrafts: async () => undefined,
      deferSummonWarmUpOnSwitch: true,
    });

    let signedIn = true;
    let accountId: string | null = "user:85";
    let resolveProbe!: (res: { status: number; body: unknown; contentType: string }) => void;
    const probeBotsHealth = vi.fn(
      () =>
        new Promise<{ status: number; body: unknown; contentType: string }>((resolve) => {
          resolveProbe = resolve;
        }),
    );
    const eligibility = createUno2EligibilityChecker({
      env: {},
      isPackaged: true,
      flavor: "release",
      getAccountStatus: () => ({ signedIn, email: signedIn ? "a@uno.test" : null }),
      getAccountId: () => accountId,
      probeBotsHealth,
      onGrantVerified: (grant) => runtime.setEligibilityGrant(grant),
      onExplicitDenial: () => runtime.clearEligibilityGrant(),
    });
    const stopBackend = vi.fn(async () => undefined);
    const startBackend = vi.fn();
    const switcher = createUno2BackendSwitcher({
      runtime,
      eligibility,
      isForceAllowed: () => false,
      isSignedIn: () => signedIn,
      getAccountId: () => accountId,
      hasUno2Server: () => true,
      stopBackendAndWaitForExit: stopBackend,
      startBackend,
      waitForBackendReady: async () => undefined,
      reloadMainWindow: vi.fn(),
      notifySwitchChanged: vi.fn(),
    });

    // User starts enabling Uno 2.0; console probe is still pending.
    const enablePromise = switcher.setEnabled(true);
    await vi.waitFor(() => expect(probeBotsHealth).toHaveBeenCalledTimes(1));

    // Before the console responds, the user signs out.
    signedIn = false;
    accountId = null;
    await switcher.handleAccountChanged({ signedIn: false, accountChanged: true });

    // Stale HTTP 200 JSON response from the old session arrives now.
    resolveProbe({
      status: 200,
      contentType: "application/json; charset=utf-8",
      body: { ok: true, service: "uno-fluid-bot" },
    });

    expect(await enablePromise).toBe(false);
    expect(runtime.isEnabled()).toBe(false);
    expect(runtime.getEligibilityGrant()).toBeNull();
    expect(readUno2StateFromFile(settingsPath).enabled).toBe(false);
    expect(readUno2StateFromFile(settingsPath).eligibilityGrant).toBeNull();
    expect(stopBackend).not.toHaveBeenCalled();
    expect(startBackend).not.toHaveBeenCalled();
  });

  it("cold start launches server2 only with a valid non-expired grant for the current account (offline-safe, zero network calls)", () => {
    const t0 = 1_700_000_000_000;
    const probeSpy = vi.fn(async () => ({
      status: 200,
      contentType: "application/json",
      body: { ok: true },
    }));

    const runColdStart = (input: {
      readonly persistedGrant: ReturnType<typeof createUno2EligibilityGrant> | null;
      readonly signedIn: boolean;
      readonly accountId: string | null;
      readonly now: number;
    }) => {
      const settingsPath = makeSettingsPath();
      const writer = createUno2Switch(settingsPath);
      writer.setUno2Enabled(true);
      writer.setEligibilityGrant(input.persistedGrant);

      const sw = createUno2Switch(settingsPath);
      const runtime = createUno2RuntimeGate({
        switchController: sw,
        createSummonController: () => ({ warmUp: vi.fn(), onAppFocus: vi.fn(), dispose: vi.fn() }),
        applyAutoplaySwitch: vi.fn(),
        setMediaPermissionHandlers: vi.fn(),
        flushUnsavedDrafts: async () => undefined,
        deferSummonWarmUpOnSwitch: true,
      });
      const switcher = createUno2BackendSwitcher({
        runtime,
        eligibility: {
          check: async () => {
            await probeSpy();
            return true;
          },
          checkDetailed: async () => {
            await probeSpy();
            return { eligible: true, transient: false };
          },
          reset: vi.fn(),
        },
        isForceAllowed: () => false,
        isSignedIn: () => input.signedIn,
        getAccountId: () => input.accountId,
        hasUno2Server: () => true,
        stopBackendAndWaitForExit: async () => undefined,
        startBackend: vi.fn(),
        waitForBackendReady: async () => undefined,
        reloadMainWindow: vi.fn(),
        notifySwitchChanged: vi.fn(),
        now: () => input.now,
      });
      const reconciled = switcher.reconcileBeforeStartup();
      return {
        reconciled,
        enabled: runtime.isEnabled(),
        entry: resolveDesktopBackendEntry("/app", runtime.isEnabled()),
        persisted: readUno2StateFromFile(settingsPath),
      };
    };

    // 1. Valid non-expired grant for current account (6 days old, offline) -> starts server2.
    const valid = runColdStart({
      persistedGrant: createUno2EligibilityGrant("user:85", t0),
      signedIn: true,
      accountId: "user:85",
      now: t0 + 6 * 24 * 60 * 60 * 1000,
    });
    expect(valid.reconciled).toBe(true);
    expect(valid.enabled).toBe(true);
    expect(valid.entry).toBe("/app/apps/server2/dist/bin.mjs");

    // 2. Grant belongs to another account (user:85 grant, signed in as user:99) -> release server + reset.
    const wrongAccount = runColdStart({
      persistedGrant: createUno2EligibilityGrant("user:85", t0),
      signedIn: true,
      accountId: "user:99",
      now: t0 + 60_000,
    });
    expect(wrongAccount.reconciled).toBe(false);
    expect(wrongAccount.enabled).toBe(false);
    expect(wrongAccount.entry).toBe("/app/apps/server/dist/bin.mjs");
    expect(wrongAccount.persisted.enabled).toBe(false);
    expect(wrongAccount.persisted.eligibilityGrant).toBeNull();

    // 3. Grant expired (exactly 7 days / > 7 days old) -> release server + reset.
    const expired = runColdStart({
      persistedGrant: createUno2EligibilityGrant("user:85", t0),
      signedIn: true,
      accountId: "user:85",
      now: t0 + UNO2_ELIGIBILITY_TTL_MS,
    });
    expect(expired.reconciled).toBe(false);
    expect(expired.enabled).toBe(false);
    expect(expired.entry).toBe("/app/apps/server/dist/bin.mjs");
    expect(expired.persisted.enabled).toBe(false);
    expect(expired.persisted.eligibilityGrant).toBeNull();

    // 4. Missing grant (e.g. manually edited uno2Enabled: true) -> release server + reset.
    const missingGrant = runColdStart({
      persistedGrant: null,
      signedIn: true,
      accountId: "user:85",
      now: t0,
    });
    expect(missingGrant.reconciled).toBe(false);
    expect(missingGrant.enabled).toBe(false);
    expect(missingGrant.entry).toBe("/app/apps/server/dist/bin.mjs");

    // Zero network requests were issued during any cold-start reconciliation.
    expect(probeSpy).not.toHaveBeenCalled();
  });

  it("re-verifies eligibility fresh on setEnabled(true) rather than trusting an earlier cached true", async () => {
    const settingsPath = makeSettingsPath();
    const sw = createUno2Switch(settingsPath);
    const runtime = createUno2RuntimeGate({
      switchController: sw,
      createSummonController: () => ({ warmUp: vi.fn(), onAppFocus: vi.fn(), dispose: vi.fn() }),
      applyAutoplaySwitch: vi.fn(),
      setMediaPermissionHandlers: vi.fn(),
      flushUnsavedDrafts: async () => undefined,
      deferSummonWarmUpOnSwitch: true,
    });
    const probeBotsHealth = vi
      .fn()
      .mockResolvedValueOnce({
        status: 200,
        contentType: "application/json",
        body: { ok: true },
      })
      .mockResolvedValueOnce({
        status: 404,
        contentType: "application/json",
        body: { error: "NOT_FOUND" },
      });
    const eligibility = createUno2EligibilityChecker({
      env: {},
      isPackaged: true,
      flavor: "release",
      getAccountStatus: () => ({ signedIn: true, email: "a@uno.test" }),
      getAccountId: () => "user:85",
      probeBotsHealth,
      onGrantVerified: (grant) => runtime.setEligibilityGrant(grant),
      onExplicitDenial: () => runtime.clearEligibilityGrant(),
    });
    const switcher = createUno2BackendSwitcher({
      runtime,
      eligibility,
      isForceAllowed: () => false,
      isSignedIn: () => true,
      getAccountId: () => "user:85",
      hasUno2Server: () => true,
      stopBackendAndWaitForExit: async () => undefined,
      startBackend: vi.fn(),
      waitForBackendReady: async () => undefined,
      reloadMainWindow: vi.fn(),
      notifySwitchChanged: vi.fn(),
    });

    // Initial UI eligibility check caches true.
    expect(await eligibility.check()).toBe(true);
    expect(probeBotsHealth).toHaveBeenCalledTimes(1);

    // Account is then revoked on the console; setEnabled(true) MUST re-probe fresh and refuse!
    expect(await switcher.setEnabled(true)).toBe(false);
    expect(probeBotsHealth).toHaveBeenCalledTimes(2);
    expect(runtime.isEnabled()).toBe(false);
    expect(runtime.getEligibilityGrant()).toBeNull();
  });
});

describe("isMainWindowTopFrameSender", () => {
  it("accepts only the top frame of the main window and rejects subframes, summon windows, and foreign webContents", () => {
    const valid = {
      senderWebContentsId: 10,
      senderDestroyed: false,
      senderFrameIsMainFrame: true,
      senderFrameHasParent: false,
      mainWindowWebContentsId: 10,
      mainWindowDestroyed: false,
      isSummonWindow: false,
    } as const;

    expect(isMainWindowTopFrameSender(valid)).toBe(true);
    expect(isMainWindowTopFrameSender({ ...valid, senderFrameIsMainFrame: false })).toBe(false);
    expect(isMainWindowTopFrameSender({ ...valid, senderFrameHasParent: true })).toBe(false);
    expect(isMainWindowTopFrameSender({ ...valid, isSummonWindow: true })).toBe(false);
    expect(isMainWindowTopFrameSender({ ...valid, senderWebContentsId: 99 })).toBe(false);
    expect(isMainWindowTopFrameSender({ ...valid, senderDestroyed: true })).toBe(false);
    expect(isMainWindowTopFrameSender({ ...valid, mainWindowDestroyed: true })).toBe(false);
    expect(isMainWindowTopFrameSender({ ...valid, mainWindowWebContentsId: null })).toBe(false);
  });
});

describe("isUno2EligibilityGrantValid", () => {
  it("rejects mismatched accounts, expired timestamps, and tampered TTLs exceeding 7 days", () => {
    const t0 = 1_700_000_000_000;
    const valid = createUno2EligibilityGrant("user:85", t0);
    expect(isUno2EligibilityGrantValid(valid, "user:85", t0 + 1000)).toBe(true);
    expect(isUno2EligibilityGrantValid(valid, "user:99", t0 + 1000)).toBe(false);
    expect(isUno2EligibilityGrantValid(valid, null, t0 + 1000)).toBe(false);
    expect(isUno2EligibilityGrantValid(valid, "user:85", t0 + UNO2_ELIGIBILITY_TTL_MS)).toBe(false);
    expect(
      isUno2EligibilityGrantValid(
        { accountId: "user:85", verifiedAt: t0, expiresAt: t0 + UNO2_ELIGIBILITY_TTL_MS + 1 },
        "user:85",
        t0 + 1000,
      ),
    ).toBe(false);
  });
});

describe("createUno2EligibilityChecker", () => {
  it("returns false when not signed in and never probes the console", async () => {
    const probeBotsHealth = vi.fn(async () => ({
      status: 200,
      contentType: "application/json",
      body: { ok: true },
    }));
    const checker = createUno2EligibilityChecker({
      env: {},
      isPackaged: true,
      flavor: "release",
      getAccountStatus: () => ({ signedIn: false, email: null }),
      getAccountId: () => null,
      probeBotsHealth,
    });

    expect(await checker.check()).toBe(false);
    expect(probeBotsHealth).not.toHaveBeenCalled();
  });

  it("caches console 404 (not allowed) and 200 JSON (allowed) for the session and resets on sign-in change", async () => {
    let response = {
      status: 404,
      contentType: "application/json",
      body: { error: "NOT_FOUND" } as unknown,
    };
    const probeBotsHealth = vi.fn(async () => response);
    const onGrantVerified = vi.fn();
    const onExplicitDenial = vi.fn();
    const checker = createUno2EligibilityChecker({
      env: {},
      isPackaged: true,
      flavor: "release",
      getAccountStatus: () => ({ signedIn: true, email: "user@example.com" }),
      getAccountId: () => "user:85",
      probeBotsHealth,
      onGrantVerified,
      onExplicitDenial,
    });

    expect(await checker.check()).toBe(false);
    expect(await checker.check()).toBe(false);
    expect(probeBotsHealth).toHaveBeenCalledTimes(1);
    expect(onExplicitDenial).toHaveBeenCalledTimes(1);

    // After sign-in/sign-out reset, probes again and caches allowed=true.
    checker.reset();
    response = {
      status: 200,
      contentType: "application/json; charset=utf-8",
      body: { ok: true, service: "uno-fluid-bot" },
    };
    expect(await checker.check()).toBe(true);
    expect(await checker.check()).toBe(true);
    expect(probeBotsHealth).toHaveBeenCalledTimes(2);
    expect(onGrantVerified).toHaveBeenCalledTimes(1);
  });

  it("denies and does not cache 429, 500, 502, HTML, non-JSON, or timeout failures", async () => {
    const probeBotsHealth = vi
      .fn()
      .mockResolvedValueOnce({ status: 429, contentType: "application/json", body: { ok: true } })
      .mockResolvedValueOnce({
        status: 500,
        contentType: "application/json",
        body: { error: "INTERNAL" },
      })
      .mockResolvedValueOnce({
        status: 502,
        contentType: "application/json",
        body: { error: "BAD_GATEWAY" },
      })
      .mockResolvedValueOnce({
        status: 200,
        contentType: "text/html; charset=utf-8",
        body: "<!doctype html><html><body>SPA</body></html>",
      })
      .mockResolvedValueOnce({
        status: 503,
        contentType: null,
        body: { error: "BOTS_UNAVAILABLE" },
      })
      .mockRejectedValueOnce(new DOMException("Timeout", "TimeoutError"))
      .mockResolvedValueOnce({
        status: 200,
        contentType: "application/json",
        body: { ok: true },
      });

    const checker = createUno2EligibilityChecker({
      env: {},
      isPackaged: true,
      flavor: "release",
      getAccountStatus: () => ({ signedIn: true, email: "user@example.com" }),
      getAccountId: () => "user:85",
      probeBotsHealth,
    });

    expect(await checker.check()).toBe(false); // 429
    expect(await checker.check()).toBe(false); // 500
    expect(await checker.check()).toBe(false); // 502
    expect(await checker.check()).toBe(false); // 200 HTML
    expect(await checker.check()).toBe(false); // 503 BOTS_UNAVAILABLE
    expect(await checker.check()).toBe(false); // timeout exception
    expect(await checker.check()).toBe(true); // 200 JSON { ok: true }
    expect(probeBotsHealth).toHaveBeenCalledTimes(7);
  });

  it("ignores UNO_WORK_ALLOW_UNO2=1 in packaged release builds and allows it only in unpackaged or stage builds", async () => {
    const probeBotsHealth = vi.fn(async () => ({
      status: 404,
      contentType: "application/json",
      body: { error: "NOT_FOUND" },
    }));

    // Packaged release + env var -> DENIED (even when signed out or signed in with 404).
    const packagedRelease = createUno2EligibilityChecker({
      env: { UNO_WORK_ALLOW_UNO2: "1" },
      isPackaged: true,
      flavor: "release",
      getAccountStatus: () => ({ signedIn: false, email: null }),
      getAccountId: () => null,
      probeBotsHealth,
    });
    expect(await packagedRelease.check()).toBe(false);
    expect(probeBotsHealth).not.toHaveBeenCalled();

    const packagedReleaseSignedIn = createUno2EligibilityChecker({
      env: { UNO_WORK_ALLOW_UNO2: "1" },
      isPackaged: true,
      flavor: "release",
      getAccountStatus: () => ({ signedIn: true, email: "u@uno.test" }),
      getAccountId: () => "user:1",
      probeBotsHealth,
    });
    expect(await packagedReleaseSignedIn.check()).toBe(false);
    expect(probeBotsHealth).toHaveBeenCalledTimes(1);

    // Unpackaged run + env var -> ALLOWED.
    const unpackaged = createUno2EligibilityChecker({
      env: { UNO_WORK_ALLOW_UNO2: "1" },
      isPackaged: false,
      flavor: "release",
      getAccountStatus: () => ({ signedIn: false, email: null }),
      getAccountId: () => null,
      probeBotsHealth,
    });
    expect(await unpackaged.check()).toBe(true);

    // Packaged stage + env var -> ALLOWED.
    const packagedStage = createUno2EligibilityChecker({
      env: { UNO_WORK_ALLOW_UNO2: "1" },
      isPackaged: true,
      flavor: "stage",
      getAccountStatus: () => ({ signedIn: false, email: null }),
      getAccountId: () => null,
      probeBotsHealth,
    });
    expect(await packagedStage.check()).toBe(true);
    expect(probeBotsHealth).toHaveBeenCalledTimes(1);
  });
});

describe("Uno 2.0 safe switch transitions (active chats, cold-start fallback, write/stop rollback, draft flush)", () => {
  it("refuses immediate switch when chats are working, auto-switches after they finish, and supports cancel", async () => {
    vi.useFakeTimers();
    try {
      const settingsPath = makeSettingsPath();
      const sw = createUno2Switch(settingsPath);
      const runtime = createUno2RuntimeGate({
        switchController: sw,
        createSummonController: () => ({
          warmUp: vi.fn(),
          onAppFocus: vi.fn(),
          dispose: vi.fn(),
        }),
        applyAutoplaySwitch: vi.fn(),
        setMediaPermissionHandlers: vi.fn(),
        flushUnsavedDrafts: async () => undefined,
        deferSummonWarmUpOnSwitch: true,
      });

      let activeChats = 2;
      const stopBackend = vi.fn(async () => undefined);
      const startBackend = vi.fn();
      const reloadMainWindow = vi.fn();
      const trafficBlockedLog: boolean[] = [];

      const switcher = createUno2BackendSwitcher({
        runtime,
        eligibility: {
          check: async () => true,
          checkDetailed: async () => ({ eligible: true, transient: false }),
          reset: vi.fn(),
        },
        isForceAllowed: () => false,
        isSignedIn: () => true,
        getAccountId: () => "user:42",
        hasUno2Server: () => true,
        getActiveWork: async () => ({ activeChats }),
        stopBackendAndWaitForExit: stopBackend,
        startBackend,
        waitForBackendReady: async () => undefined,
        setBackendTrafficBlocked: (blocked) => trafficBlockedLog.push(blocked),
        reloadMainWindow,
        notifySwitchChanged: vi.fn(),
        activeWorkPollIntervalMs: 500,
      });

      // 1. Immediate enable blocked while 2 chats are working.
      const blocked = await switcher.requestSwitch(true, { when: "immediate" });
      expect(blocked).toEqual({
        enabled: false,
        switched: false,
        blockedReason: "active-chats",
        activeChats: 2,
        waiting: false,
        error: null,
      });
      expect(stopBackend).not.toHaveBeenCalled();

      // 2. "Switch when they finish" enters waiting state and can be cancelled.
      const waiting = await switcher.requestSwitch(true, { when: "wait" });
      expect(waiting.waiting).toBe(true);
      expect(switcher.getState().pendingSwitch).toEqual({ targetEnabled: true, activeChats: 2 });

      switcher.cancelPendingSwitch();
      expect(switcher.getState().pendingSwitch).toBeUndefined();
      activeChats = 0;
      await vi.advanceTimersByTimeAsync(1_000);
      expect(stopBackend).not.toHaveBeenCalled();
      expect(runtime.isEnabled()).toBe(false);

      // 3. Re-arm "Switch when they finish" with 2 active chats -> finishes -> auto-switches!
      activeChats = 2;
      const waitingAgain = await switcher.requestSwitch(true, { when: "wait" });
      expect(waitingAgain.waiting).toBe(true);
      activeChats = 1;
      await vi.advanceTimersByTimeAsync(500);
      expect(switcher.getState().pendingSwitch).toEqual({ targetEnabled: true, activeChats: 1 });
      expect(stopBackend).not.toHaveBeenCalled();

      activeChats = 0;
      await vi.advanceTimersByTimeAsync(500);
      expect(runtime.isEnabled()).toBe(true);
      expect(stopBackend).toHaveBeenCalledTimes(1);
      expect(startBackend).toHaveBeenCalledTimes(1);
      expect(reloadMainWindow).toHaveBeenCalledTimes(1);
      expect(trafficBlockedLog).toEqual([true, false]);

      // 4. Reverse direction (2.0 -> classic) also blocks when chats are working and auto-switches when done.
      activeChats = 1;
      const blockedBack = await switcher.requestSwitch(false, { when: "immediate" });
      expect(blockedBack).toEqual({
        enabled: true,
        switched: false,
        blockedReason: "active-chats",
        activeChats: 1,
        waiting: false,
        error: null,
      });
      const waitingBack = await switcher.requestSwitch(false, { when: "wait" });
      expect(waitingBack.waiting).toBe(true);
      activeChats = 0;
      await vi.advanceTimersByTimeAsync(500);
      expect(runtime.isEnabled()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("resets switch, persists reason, and starts classic server when server2 fails on cold start", async () => {
    const settingsPath = makeSettingsPath();
    const sw = createUno2Switch(settingsPath);
    sw.setUno2Enabled(true);
    const runtime = createUno2RuntimeGate({
      switchController: sw,
      createSummonController: () => ({
        warmUp: vi.fn(),
        onAppFocus: vi.fn(),
        dispose: vi.fn(),
      }),
      applyAutoplaySwitch: vi.fn(),
      setMediaPermissionHandlers: vi.fn(),
      flushUnsavedDrafts: async () => undefined,
      deferSummonWarmUpOnSwitch: true,
    });

    const events: string[] = [];
    const switcher = createUno2BackendSwitcher({
      runtime,
      eligibility: {
        check: async () => true,
        checkDetailed: async () => ({ eligible: true, transient: false }),
        reset: vi.fn(),
      },
      isForceAllowed: () => true,
      isSignedIn: () => true,
      getAccountId: () => "user:42",
      hasUno2Server: () => true,
      stopBackendAndWaitForExit: async () => {
        events.push("backend:stop");
      },
      startBackend: () => {
        events.push(`backend:start:${runtime.isEnabled() ? "server2" : "server"}`);
      },
      waitForBackendReady: async () => {
        events.push("backend:waitReady");
      },
      reloadMainWindow: vi.fn(),
      notifySwitchChanged: (enabled) => events.push(`notify:${enabled}`),
    });

    await switcher.handleColdStartFailure("backend exited before logging readiness (code=1)");

    expect(runtime.isEnabled()).toBe(false);
    expect(readUno2EnabledFromFile(settingsPath)).toBe(false);
    expect(events).toEqual([
      "backend:stop",
      "backend:start:server",
      "backend:waitReady",
      "notify:false",
    ]);
    expect(switcher.getState().lastError).toContain("backend exited before logging readiness");
    // Reason is persisted so the classic window sees it on fresh load.
    expect(readUno2StateFromFile(settingsPath).lastFailureReason).toContain(
      "backend exited before logging readiness",
    );
  });

  it("rolls back to the previous server if writing settings throws after stopping the old server", async () => {
    const settingsPath = makeSettingsPath();
    const sw = createUno2Switch(settingsPath);
    const runtime = createUno2RuntimeGate({
      switchController: sw,
      createSummonController: () => ({
        warmUp: vi.fn(),
        onAppFocus: vi.fn(),
        dispose: vi.fn(),
      }),
      applyAutoplaySwitch: vi.fn(),
      setMediaPermissionHandlers: vi.fn(),
      flushUnsavedDrafts: async () => undefined,
      deferSummonWarmUpOnSwitch: true,
    });

    const events: string[] = [];
    const failingRuntime = {
      ...runtime,
      setEnabled: (value: boolean) => {
        if (value) {
          throw new Error("EACCES: cannot write desktop-settings.json");
        }
        return runtime.setEnabled(value);
      },
    };

    const switcher = createUno2BackendSwitcher({
      runtime: failingRuntime,
      eligibility: {
        check: async () => true,
        checkDetailed: async () => ({ eligible: true, transient: false }),
        reset: vi.fn(),
      },
      isForceAllowed: () => false,
      isSignedIn: () => true,
      getAccountId: () => "user:42",
      hasUno2Server: () => true,
      stopBackendAndWaitForExit: async () => {
        events.push("backend:stop");
      },
      startBackend: () => {
        events.push(`backend:start:${runtime.isEnabled() ? "server2" : "server"}`);
      },
      waitForBackendReady: async () => {
        events.push("backend:waitReady");
      },
      reloadMainWindow: () => events.push("window:reload"),
      notifySwitchChanged: (enabled) => events.push(`notify:${enabled}`),
    });

    const result = await switcher.requestSwitch(true);
    expect(result.enabled).toBe(false);
    expect(result.switched).toBe(false);
    expect(result.blockedReason).toBe("error");
    expect(result.error).toContain("EACCES");
    expect(runtime.isEnabled()).toBe(false);
    // Classic server was restarted after rollback!
    expect(events).toEqual([
      "backend:stop",
      "backend:stop",
      "backend:start:server",
      "backend:waitReady",
      "notify:false",
      "window:reload",
    ]);
  });

  it("stays in Uno Work 2.0 without stopping server2 if writing settings fails while disabling", async () => {
    const settingsPath = makeSettingsPath();
    const sw = createUno2Switch(settingsPath);
    sw.setUno2Enabled(true);
    const runtime = createUno2RuntimeGate({
      switchController: sw,
      createSummonController: () => ({
        warmUp: vi.fn(),
        onAppFocus: vi.fn(),
        dispose: vi.fn(),
      }),
      applyAutoplaySwitch: vi.fn(),
      setMediaPermissionHandlers: vi.fn(),
      flushUnsavedDrafts: async () => undefined,
      deferSummonWarmUpOnSwitch: true,
    });

    const stopBackend = vi.fn(async () => undefined);
    const startBackend = vi.fn();
    const failingDisableRuntime = {
      ...runtime,
      setEnabled: (value: boolean) => {
        if (!value) {
          throw new Error("ENOSPC: no space left on device");
        }
        return runtime.setEnabled(value);
      },
    };

    const switcher = createUno2BackendSwitcher({
      runtime: failingDisableRuntime,
      eligibility: {
        check: async () => true,
        checkDetailed: async () => ({ eligible: true, transient: false }),
        reset: vi.fn(),
      },
      isForceAllowed: () => false,
      isSignedIn: () => true,
      getAccountId: () => "user:42",
      hasUno2Server: () => true,
      stopBackendAndWaitForExit: stopBackend,
      startBackend,
      waitForBackendReady: async () => undefined,
      reloadMainWindow: vi.fn(),
      notifySwitchChanged: vi.fn(),
    });

    const result = await switcher.requestSwitch(false);
    expect(result.enabled).toBe(true);
    expect(result.switched).toBe(false);
    expect(result.blockedReason).toBe("error");
    expect(result.error).toContain("ENOSPC");
    expect(runtime.isEnabled()).toBe(true);
    expect(stopBackend).not.toHaveBeenCalled();
    expect(startBackend).not.toHaveBeenCalled();
  });

  it("never starts the new server if stopping the old server rejects (process still alive)", async () => {
    const settingsPath = makeSettingsPath();
    const sw = createUno2Switch(settingsPath);
    const runtime = createUno2RuntimeGate({
      switchController: sw,
      createSummonController: () => ({
        warmUp: vi.fn(),
        onAppFocus: vi.fn(),
        dispose: vi.fn(),
      }),
      applyAutoplaySwitch: vi.fn(),
      setMediaPermissionHandlers: vi.fn(),
      flushUnsavedDrafts: async () => undefined,
      deferSummonWarmUpOnSwitch: true,
    });

    const startBackend = vi.fn();
    const reloadMainWindow = vi.fn();

    const switcher = createUno2BackendSwitcher({
      runtime,
      eligibility: {
        check: async () => true,
        checkDetailed: async () => ({ eligible: true, transient: false }),
        reset: vi.fn(),
      },
      isForceAllowed: () => false,
      isSignedIn: () => true,
      getAccountId: () => "user:42",
      hasUno2Server: () => true,
      stopBackendAndWaitForExit: async () => {
        throw new Error("Previous backend process did not exit after SIGTERM and SIGKILL.");
      },
      startBackend,
      waitForBackendReady: async () => undefined,
      reloadMainWindow,
      notifySwitchChanged: vi.fn(),
    });

    const result = await switcher.requestSwitch(true);
    expect(result.enabled).toBe(false);
    expect(result.switched).toBe(false);
    expect(result.blockedReason).toBe("error");
    expect(result.error).toContain("did not exit");
    expect(startBackend).not.toHaveBeenCalled();
    expect(runtime.isEnabled()).toBe(false);
    expect(reloadMainWindow).toHaveBeenCalledTimes(1);
  });

  it("stays in Uno Work 2.0 and surfaces the reason when unsaved document flush fails or times out", async () => {
    const settingsPath = makeSettingsPath();
    const sw = createUno2Switch(settingsPath);
    sw.setUno2Enabled(true);
    const runtime = createUno2RuntimeGate({
      switchController: sw,
      createSummonController: () => ({
        warmUp: vi.fn(),
        onAppFocus: vi.fn(),
        dispose: vi.fn(),
      }),
      applyAutoplaySwitch: vi.fn(),
      setMediaPermissionHandlers: vi.fn(),
      flushUnsavedDrafts: async () => undefined,
      deferSummonWarmUpOnSwitch: true,
    });

    const stopBackend = vi.fn(async () => undefined);
    const startBackend = vi.fn();
    let flushResult = {
      ok: false,
      timedOut: false,
      error: "An open document has an unresolved save conflict.",
    };

    const switcher = createUno2BackendSwitcher({
      runtime,
      eligibility: {
        check: async () => true,
        checkDetailed: async () => ({ eligible: true, transient: false }),
        reset: vi.fn(),
      },
      isForceAllowed: () => false,
      isSignedIn: () => true,
      getAccountId: () => "user:42",
      hasUno2Server: () => true,
      flushUnsavedDraftsBeforeSwitch: async () => flushResult,
      stopBackendAndWaitForExit: stopBackend,
      startBackend,
      waitForBackendReady: async () => undefined,
      reloadMainWindow: vi.fn(),
      notifySwitchChanged: vi.fn(),
    });

    const conflictResult = await switcher.requestSwitch(false);
    expect(conflictResult).toEqual({
      enabled: true,
      switched: false,
      blockedReason: "unsaved-drafts",
      error: "An open document has an unresolved save conflict.",
    });
    expect(runtime.isEnabled()).toBe(true);
    expect(stopBackend).not.toHaveBeenCalled();
    expect(startBackend).not.toHaveBeenCalled();
    expect(switcher.getState().lastError).toBe("An open document has an unresolved save conflict.");

    // Timeout also stays in 2.0.
    flushResult = {
      ok: false,
      timedOut: true,
      error: "Timed out waiting for open documents to finish saving.",
    };
    const timeoutResult = await switcher.requestSwitch(false);
    expect(timeoutResult.enabled).toBe(true);
    expect(timeoutResult.blockedReason).toBe("unsaved-drafts");
    expect(stopBackend).not.toHaveBeenCalled();

    // Once flush succeeds, switch proceeds cleanly.
    flushResult = { ok: true, timedOut: false, error: "" };
    const okResult = await switcher.requestSwitch(false);
    expect(okResult).toEqual({
      enabled: false,
      switched: true,
      blockedReason: null,
      error: null,
    });
    expect(runtime.isEnabled()).toBe(false);
    expect(stopBackend).toHaveBeenCalledTimes(1);
    expect(startBackend).toHaveBeenCalledTimes(1);
  });
});
