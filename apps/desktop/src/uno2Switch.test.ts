import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { UNO2_ELIGIBILITY_TTL_MS } from "@t3tools/shared/uno2Eligibility";
import { resolveDesktopFlavor } from "./desktopFlavor.ts";
import { resolveDesktopAppBranding } from "./appBranding.ts";
import { readDesktopSettings, writeDesktopSettings } from "./desktopSettings.ts";
import {
  createUno2EligibilityGrant,
  chooseUno2AtStartup,
  createUno2Switch,
  isMainWindowTopFrameSender,
  isUno2EligibilityGrantValid,
  readUno2StateFromFile,
  resolveDesktopBackendEntry,
  resolveDesktopMainWindowUrl,
  resolveDesktopStaticDirs,
  resolveDesktopSummonBaseUrl,
  resolveUno2DisplayNameOverride,
  selectDesktopStaticRoot,
  UNO2_KEPT_STOPPING_REASON,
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

describe("desktop static directory, backend entry, and URL selection", () => {
  it("resolves the single server entry point regardless of uno2Enabled", () => {
    expect(resolveDesktopBackendEntry("/app", false)).toBe("/app/apps/server/dist/bin.mjs");
    expect(resolveDesktopBackendEntry("/app", true)).toBe("/app/apps/server/dist/bin.mjs");
  });

  it("resolves bundled server client/client2 directories with web/web2 fallbacks", () => {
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

    // Bundled server/dist/client and server/dist/client2 take precedence.
    FS.mkdirSync(Path.join(root, "apps/server/dist/client"), { recursive: true });
    FS.writeFileSync(Path.join(root, "apps/server/dist/client/index.html"), "client");
    FS.mkdirSync(Path.join(root, "apps/server/dist/client2"), { recursive: true });
    FS.writeFileSync(Path.join(root, "apps/server/dist/client2/index.html"), "client2");
    expect(resolveDesktopStaticDirs(root)).toEqual({
      classic: Path.join(root, "apps/server/dist/client"),
      uno2: Path.join(root, "apps/server/dist/client2"),
    });
  });

  it("selects static roots from the running server and separates /assets/ from /assets2/", () => {
    const classicRoot = "/app/apps/server/dist/client";
    const uno2Root = "/app/apps/server/dist/client2";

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

  it("loads backend URL directly without ?uno2=1 and resolves the Quick Bar URL", () => {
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
        backendHttpUrl: "http://127.0.0.1:3773",
      }),
    ).toBe("http://127.0.0.1:3773");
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

function fixture() {
  const settingsPath = makeSettingsPath();
  const deps = {
    settingsPath,
    safe: false,
    accountId: vi.fn((): string | null => "user:1"),
    hasServer: vi.fn(() => true),
    forceAllowed: () => false,
    onRevoked: vi.fn(),
    probe: vi.fn(async () => ({
      status: 200,
      body: { ok: true },
      contentType: "application/json",
    })),
  };
  return { deps, start: () => createUno2Switch(deps) };
}

describe("restart-only desktop mode", () => {
  const now = 1_700_000_000_000;
  const state = {
    enabled: true,
    hasEverBeenEnabled: true,
    firstEnablePending: false,
    eligibilityGrant: createUno2EligibilityGrant("user:1", now),
  };
  const valid = {
    state,
    now,
    accountId: "user:1",
    hasServer: true,
    unfinished: false,
    safe: false,
  };
  it.each([
    ["valid", {}, true],
    ["off", { state: { ...state, enabled: false } }, false],
    ["signed out", { accountId: null }, false],
    ["other account", { accountId: "user:2" }, false],
    ["expired", { now: now + UNO2_ELIGIBILITY_TTL_MS }, false],
    ["future", { now: now - 1 }, false],
    ["missing server", { hasServer: false }, false],
    ["interrupted", { unfinished: true }, false],
    ["safe", { safe: true }, false],
    ["missing grant", { state: { ...state, eligibilityGrant: null } }, false],
  ] as const)("selects the startup mode for %s", (_label, changes, expected) => {
    expect(chooseUno2AtStartup({ ...valid, ...changes })).toBe(expected);
  });

  it("never reads account or server when settings are corrupt or absent", () => {
    const { deps, start } = fixture();
    expect(start().running).toBe(false);
    FS.writeFileSync(deps.settingsPath, "{");
    expect(start().running).toBe(false);
    expect(deps.accountId).not.toHaveBeenCalled();
    expect(deps.hasServer).not.toHaveBeenCalled();
    expect(deps.probe).not.toHaveBeenCalled();
  });

  it("keeps release settings, applies only on restart and acknowledges first launch once", async () => {
    const { deps, start } = fixture();
    const classic = start();
    const settings = {
      ...readDesktopSettings(deps.settingsPath, "0.0.213"),
      tailscaleServePort: 8443,
    };
    writeDesktopSettings(deps.settingsPath, settings);
    expect(await classic.setEnabled(true)).toMatchObject({ enabled: true, restartRequired: true });
    expect(classic.running).toBe(false);
    expect(readDesktopSettings(deps.settingsPath, "0.0.213").tailscaleServePort).toBe(8443);
    writeDesktopSettings(deps.settingsPath, settings);
    const active = start();
    expect(active.running).toBe(true);
    active.beginLaunch();
    active.cleanExit();
    expect(start().running).toBe(true);
    expect(active.firstEnablePending()).toBe(true);
    active.acknowledgeFirstEnable();
    expect(await active.setEnabled(false)).toMatchObject({ enabled: false, restartRequired: true });
    expect(active.running).toBe(true);
    expect(start().running).toBe(false);
    await start().setEnabled(true);
    expect(start().firstEnablePending()).toBe(false);
  });

  it("recovers from an interrupted launch and saves a server failure across restarts", async () => {
    const { start } = fixture();
    await start().setEnabled(true);
    start().beginLaunch();
    const recovered = start();
    expect(recovered.running).toBe(false);
    expect(recovered.getState().lastError).toContain("did not finish");
    await recovered.setEnabled(true);
    const active = start();
    active.beginLaunch();
    active.fail("Server exited");
    expect(start().running).toBe(false);
    expect(start().getState().lastError).toBe("Server exited");
  });

  it("revokes in memory even on disk failure and leaves the marker for recovery", async () => {
    const { start, deps } = fixture();
    await start().setEnabled(true);
    const active = start();
    active.beginLaunch();
    const backup = deps.settingsPath + ".bak";
    FS.renameSync(deps.settingsPath, backup);
    FS.mkdirSync(deps.settingsPath);
    active.revoke("signed-out");
    expect(active.getState().enabled).toBe(false);
    expect(deps.onRevoked).toHaveBeenCalledOnce();
    FS.rmdirSync(deps.settingsPath);
    FS.renameSync(backup, deps.settingsPath);
    expect(start().running).toBe(false);
  });

  it("requires a fresh affirmative probe and ignores a stale response", async () => {
    const { start, deps } = fixture();
    const classic = start();
    expect(await classic.eligible()).toBe(true);
    deps.probe.mockResolvedValueOnce({ status: 200, contentType: "text/html", body: { ok: true } });
    await expect(classic.setEnabled(true)).rejects.toThrow();
    const pending = classic.setEnabled(true);
    classic.revoke("signed-out");
    await expect(pending).rejects.toThrow();
    expect(start().running).toBe(false);
    expect(deps.onRevoked).not.toHaveBeenCalled();
  });

  it("keeps access offline but revokes on explicit denial", async () => {
    const { start, deps } = fixture();
    await start().setEnabled(true);
    const active = start();
    deps.probe.mockRejectedValueOnce(new Error("offline"));
    await active.verify();
    expect(start().running).toBe(true);
    deps.probe.mockResolvedValueOnce({
      status: 403,
      contentType: "application/json",
      body: { ok: false },
    });
    await active.verify();
    expect(deps.onRevoked).toHaveBeenCalledOnce();
    expect(readUno2StateFromFile(deps.settingsPath).eligibilityGrant).toBeNull();
    expect(start().running).toBe(false);
  });

  it("ignores stage environment overrides in installed release packages", () => {
    expect(
      resolveDesktopFlavor({ isPackaged: true, envValue: "stage", packageJsonRaw: "{}" }),
    ).toBe("release");
    expect(
      resolveDesktopFlavor({ isPackaged: false, envValue: "stage", packageJsonRaw: "{}" }),
    ).toBe("stage");
  });
});

describe("startup recovery and access", () => {
  afterEach(() => {
    vi.useRealTimers();
  });
  it.each([false, true])(
    "clean quit removes the marker without disabling access, rendered=%s",
    async (rendered) => {
      vi.useFakeTimers();
      const { start } = fixture();
      await start().setEnabled(true);
      const active = start();
      active.beginLaunch();
      if (rendered) active.windowReady(vi.fn());
      active.cleanExit();
      expect(active.launchPending()).toBe(false);
      expect(start().running).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("requires 15 seconds of stable operation after rendering", async () => {
    vi.useFakeTimers();
    const { start } = fixture();
    await start().setEnabled(true);
    const active = start();
    active.beginLaunch();
    active.windowReady(vi.fn());
    vi.advanceTimersByTime(14999);
    expect(active.launchPending()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(active.launchPending()).toBe(false);
    expect(start().running).toBe(true);
  });

  it("detects a process crash during Quick Bar warmup", async () => {
    vi.useFakeTimers();
    const { start } = fixture();
    await start().setEnabled(true);
    const active = start();
    active.beginLaunch();
    active.windowReady(vi.fn());
    vi.advanceTimersByTime(14000);
    vi.clearAllTimers();
    const recovered = start();
    expect(recovered.running).toBe(false);
    expect(recovered.getState().lastError).toContain("did not finish");
  });

  it.each([
    [404, "application/json"],
    [500, "application/json"],
    [502, "application/json"],
    [504, "application/json"],
    [401, "text/html"],
    [403, "text/plain"],
    [200, "text/html"],
    [429, "application/json"],
  ] as const)(
    "keeps an existing grant on %i %s but cannot enable with it",
    async (status, contentType) => {
      const { deps, start } = fixture();
      await start().setEnabled(true);
      const active = start();
      const before = readUno2StateFromFile(deps.settingsPath);
      deps.probe.mockResolvedValue({ status, contentType, body: { ok: false } });
      await active.verify();
      expect(deps.onRevoked).not.toHaveBeenCalled();
      expect(readUno2StateFromFile(deps.settingsPath)).toEqual(before);
      expect(start().running).toBe(true);
      await active.setEnabled(false);
      await expect(active.setEnabled(true)).rejects.toThrow();
    },
  );

  it.each([401, 403])("revokes a JSON denial %i only for the current account", async (status) => {
    const { deps, start } = fixture();
    await start().setEnabled(true);
    const active = start();
    deps.probe.mockResolvedValue({ status, contentType: "application/json", body: { ok: false } });
    const stale = active.verify();
    deps.accountId.mockReturnValue("user:2");
    await stale;
    expect(deps.onRevoked).not.toHaveBeenCalled();
    deps.accountId.mockReturnValue("user:1");
    await active.verify();
    expect(deps.onRevoked).toHaveBeenCalledExactlyOnceWith(
      "Uno Work 2.0 is not available for this account.",
    );
    expect(start().running).toBe(false);
  });

  it.each([
    ["changed", "You switched Uno Work accounts."],
    ["signed-out", "You signed out of Uno Work."],
  ] as const)("explains %s separately", async (reason, message) => {
    const { deps, start } = fixture();
    await start().setEnabled(true);
    start().revoke(reason);
    expect(deps.onRevoked).toHaveBeenCalledExactlyOnceWith(message);
    expect(start().running).toBe(false);
  });
});

// 21.12.2026: one crash of the 2.0 server while it worked turned 2.0 off for
// good. A runtime fallback now lasts one session; the saved choice stays.
describe("fallback after 2.0 kept stopping", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps 2.0 on, runs classic for one session and says why", async () => {
    const { deps, start } = fixture();
    await start().setEnabled(true);
    const active = start();
    active.beginLaunch();
    active.cleanExit(); // the launch had finished; the server died later
    active.fallBackForSession(UNO2_KEPT_STOPPING_REASON);

    const saved = readUno2StateFromFile(deps.settingsPath);
    expect(saved.enabled).toBe(true);
    expect(saved.eligibilityGrant).not.toBeNull();
    expect(saved.lastFailureReason).toBe(UNO2_KEPT_STOPPING_REASON);

    const classic = createUno2Switch({ ...deps, fallback: true });
    expect(classic.running).toBe(false);
    expect(classic.fellBack).toBe(true);
    expect(classic.getState()).toEqual({
      enabled: true,
      restartRequired: true,
      lastError: UNO2_KEPT_STOPPING_REASON,
    });
    expect(readUno2StateFromFile(deps.settingsPath).enabled).toBe(true);

    // The next normal start is 2.0 again; once it is stable the note goes.
    vi.useFakeTimers();
    const again = start();
    expect(again.running).toBe(true);
    expect(again.fellBack).toBe(false);
    again.beginLaunch();
    again.windowReady(vi.fn());
    vi.advanceTimersByTime(15_000);
    expect(again.getState().lastError).toBeNull();
    expect(readUno2StateFromFile(deps.settingsPath).lastFailureReason).toBeUndefined();
  });

  it("an unfinished launch still turns 2.0 off, as before", async () => {
    const { deps, start } = fixture();
    await start().setEnabled(true);
    start().beginLaunch();
    const recovered = createUno2Switch({ ...deps, fallback: true });
    expect(recovered.running).toBe(false);
    expect(recovered.fellBack).toBe(false);
    expect(readUno2StateFromFile(deps.settingsPath).enabled).toBe(false);
  });

  it("does not claim a fallback when 2.0 was off", () => {
    const { deps } = fixture();
    const classic = createUno2Switch({ ...deps, fallback: true });
    expect(classic.fellBack).toBe(false);
    expect(classic.getState().lastError).toBeNull();
  });
});
