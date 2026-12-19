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
  createUno2RuntimeGate,
  createUno2Switch,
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
    });

    // Release settings writes preserve first-enable fields.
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
    let eligibilityResult = { eligible: true, transient: false };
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
      hasUno2Server: () => true,
      stopBackendAndWaitForExit: async () => undefined,
      startBackend: vi.fn(),
      waitForBackendReady: async () => undefined,
      reloadMainWindow: vi.fn(),
      notifySwitchChanged: vi.fn(),
    });

    // Startup reconciliation resets immediately when signed out.
    expect(switcher.reconcileBeforeStartup()).toBe(false);
    expect(runtime.isEnabled()).toBe(false);

    // Sign in and enable, then simulate account change -> resets to false.
    signedIn = true;
    expect(await switcher.setEnabled(true)).toBe(true);
    await switcher.handleAccountChanged({ signedIn: true, accountChanged: true });
    expect(resetSpy).toHaveBeenCalled();
    expect(runtime.isEnabled()).toBe(false);

    // Enable again, simulate transient offline error on startup -> keeps enabled; explicit 404 -> resets to false.
    expect(await switcher.setEnabled(true)).toBe(true);
    eligibilityResult = { eligible: false, transient: true };
    await switcher.verifyAfterStartup();
    expect(runtime.isEnabled()).toBe(true);

    eligibilityResult = { eligible: false, transient: false };
    await switcher.verifyAfterStartup();
    expect(runtime.isEnabled()).toBe(false);
  });
});

describe("createUno2EligibilityChecker", () => {
  it("returns false when not signed in and never probes the console", async () => {
    const requestAccount = vi.fn(async () => ({ status: 200, body: { ok: true } }));
    const checker = createUno2EligibilityChecker({
      env: {},
      getAccountStatus: () => ({ signedIn: false, email: null }),
      requestAccount,
    });

    expect(await checker.check()).toBe(false);
    expect(requestAccount).not.toHaveBeenCalled();
  });

  it("caches console 404 (not allowed) and 200 (allowed) for the session and resets on sign-in change", async () => {
    let status = 404;
    const requestAccount = vi.fn(async () => ({ status, body: {} }));
    const checker = createUno2EligibilityChecker({
      env: {},
      getAccountStatus: () => ({ signedIn: true, email: "user@example.com" }),
      requestAccount,
    });

    expect(await checker.check()).toBe(false);
    expect(await checker.check()).toBe(false);
    expect(requestAccount).toHaveBeenCalledTimes(1);

    // After sign-in/sign-out reset, probes again and caches allowed=true.
    checker.reset();
    status = 200;
    expect(await checker.check()).toBe(true);
    expect(await checker.check()).toBe(true);
    expect(requestAccount).toHaveBeenCalledTimes(2);
  });

  it("does not cache transient local network failures (BOTS_UNAVAILABLE)", async () => {
    const requestAccount = vi
      .fn()
      .mockResolvedValueOnce({ status: 503, body: { error: "BOTS_UNAVAILABLE" } })
      .mockResolvedValueOnce({ status: 200, body: { ok: true } });
    const checker = createUno2EligibilityChecker({
      env: {},
      getAccountStatus: () => ({ signedIn: true, email: "user@example.com" }),
      requestAccount,
    });

    expect(await checker.check()).toBe(false);
    expect(await checker.check()).toBe(true);
    expect(requestAccount).toHaveBeenCalledTimes(2);
  });

  it("forces eligibility when UNO_WORK_ALLOW_UNO2=1 is set in env", async () => {
    const requestAccount = vi.fn(async () => ({ status: 404, body: {} }));
    const checker = createUno2EligibilityChecker({
      env: { UNO_WORK_ALLOW_UNO2: "1" },
      getAccountStatus: () => ({ signedIn: false, email: null }),
      requestAccount,
    });

    expect(await checker.check()).toBe(true);
    expect(requestAccount).not.toHaveBeenCalled();
  });
});
