import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { createMacosHotkeyHelper } from "./macosHotkeyHelper.ts";
import {
  UNO2_RUNTIME_IPC_HANDLE_CHANNELS,
  UNO2_RUNTIME_IPC_ON_CHANNELS,
  UNO2_SWITCH_IPC_HANDLE_CHANNELS,
} from "./uno2Channels.ts";
import {
  createUno2RuntimeGate,
  createUno2Switch,
  resolveDesktopBackendEntry,
} from "./uno2Switch.ts";
import {
  isAllowedAccountRequest,
  RELEASE_ALLOWED_ACCOUNT_ROUTES,
  UNO2_ALLOWED_ACCOUNT_ROUTES,
  UnoAccountService,
} from "./unoAccount.ts";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    FS.rmSync(dir, { recursive: true, force: true });
  }
});

const RELEASE_IPC_HANDLE_CHANNELS = [
  "desktop:prompt-link-take",
  "desktop:get-client-settings",
  "desktop:uno-account-status",
  "desktop:uno-account-sign-in",
  "desktop:uno-account-sign-out",
  "desktop:uno-account-request",
  "desktop:connect-helper-state",
  "desktop:connect-helper-install",
  "desktop:uno-drive-share-file",
  "desktop:set-client-settings",
  "desktop:get-saved-environment-registry",
  "desktop:set-saved-environment-registry",
  "desktop:get-saved-environment-secret",
  "desktop:set-saved-environment-secret",
  "desktop:remove-saved-environment-secret",
  "desktop:browser-credentials-list",
  "desktop:browser-credentials-save",
  "desktop:browser-credentials-delete",
  "desktop:browser-credentials-reveal",
  "desktop:browser-clear-data",
  "desktop:get-server-exposure-state",
  "desktop:set-server-exposure-mode",
  "desktop:set-tailscale-serve-enabled",
  "desktop:get-advertised-endpoints",
  "desktop:pick-folder",
  "desktop:read-skills-folder",
  "desktop:confirm",
  "desktop:set-theme",
  "desktop:set-badge-count",
  "desktop:context-menu",
  "desktop:open-external",
  "desktop:focus-window",
  "desktop:update-get-state",
  "desktop:uno-code-get-state",
  "desktop:uno-code-retry-install",
  "desktop:update-set-channel",
  "desktop:update-download",
  "desktop:update-install",
  "desktop:update-check",
] as const;

const RELEASE_IPC_ON_CHANNELS = [
  "desktop:get-app-branding",
  "desktop:get-local-environment-bootstrap",
  "desktop:window-fullscreen-get-state",
] as const;

describe("Uno Work 2.0 release parity when switch is OFF", () => {
  it("keeps preload.ts and uno2Channels.ts strictly IPC-only with no Node fs/path/crypto imports", () => {
    const srcDir = Path.dirname(new URL(import.meta.url).pathname);
    const preloadSrc = FS.readFileSync(Path.join(srcDir, "preload.ts"), "utf8");
    const channelsSrc = FS.readFileSync(Path.join(srcDir, "uno2Channels.ts"), "utf8");

    expect(preloadSrc).not.toMatch(/from\s+["']\.\/uno2Switch/);
    expect(preloadSrc).not.toMatch(/from\s+["']\.\/quitDraftFlush/);
    expect(preloadSrc).not.toMatch(/["']node:(fs|path|crypto)["']/);
    expect(channelsSrc).not.toMatch(/^\s*import\b/m);
    expect(channelsSrc).not.toMatch(/\brequire\s*\(/);
    expect(channelsSrc).not.toMatch(/["']node:/);
  });

  it("registers only release IPC handlers (+ switch control) when Uno 2.0 is OFF, and gates all 2.0 runtime handlers", () => {
    const srcDir = Path.dirname(new URL(import.meta.url).pathname);
    const mainSrc = FS.readFileSync(Path.join(srcDir, "main.ts"), "utf8");

    // Extract channel constant map from main.ts + uno2Channels.ts.
    const constMap = new Map<string, string>();
    for (const file of ["main.ts", "uno2Channels.ts", "summonWindow.ts"]) {
      const content = FS.readFileSync(Path.join(srcDir, file), "utf8");
      for (const match of content.matchAll(/const\s+([A-Z0-9_]+_CHANNEL)\s*=\s*"([^"]+)"/g)) {
        constMap.set(match[1]!, match[2]!);
      }
    }

    // Isolate the unconditional part of registerIpcHandlers (outside syncUno2RuntimeIpcHandlers).
    const regStart = mainSrc.indexOf("function registerIpcHandlers(): void {");
    const syncStart = mainSrc.indexOf(
      "syncUno2RuntimeIpcHandlers = (enabled: boolean) => {",
      regStart,
    );
    const syncEnd = mainSrc.indexOf(
      "syncUno2RuntimeIpcHandlers(uno2Runtime.isEnabled());",
      syncStart,
    );
    const regEnd = mainSrc.indexOf("function getIconOption()", syncEnd);
    expect(regStart).toBeGreaterThan(-1);
    expect(syncStart).toBeGreaterThan(regStart);
    expect(syncEnd).toBeGreaterThan(syncStart);
    expect(regEnd).toBeGreaterThan(syncEnd);

    const unconditionalBody = mainSrc.slice(regStart, syncStart) + mainSrc.slice(syncEnd, regEnd);
    const gatedBody = mainSrc.slice(syncStart, syncEnd);

    const extractChannels = (source: string, fnName: string): string[] => {
      const re = new RegExp(`${fnName}\\(\\s*([A-Z0-9_]+_CHANNEL)`, "g");
      const out: string[] = [];
      for (const match of source.matchAll(re)) {
        const resolved = constMap.get(match[1]!);
        expect(resolved, `Unknown channel symbol ${match[1]}`).toBeDefined();
        out.push(resolved!);
      }
      return out.toSorted();
    };

    // Unconditional handleTrustedIpc = exact release handle channels + 5 switch control channels.
    const unconditionalHandles = extractChannels(unconditionalBody, "handleTrustedIpc");
    expect(unconditionalHandles).toEqual(
      [...RELEASE_IPC_HANDLE_CHANNELS, ...UNO2_SWITCH_IPC_HANDLE_CHANNELS].toSorted(),
    );

    // Unconditional onTrustedIpc = exact release on channels (zero summon listeners).
    const unconditionalOns = extractChannels(unconditionalBody, "onTrustedIpc");
    expect(unconditionalOns).toEqual([...RELEASE_IPC_ON_CHANNELS].toSorted());

    // Gated block contains every Uno 2.0 runtime handle & on channel and is skipped when enabled=false.
    expect(extractChannels(gatedBody, "handleTrustedIpc")).toEqual(
      [...UNO2_RUNTIME_IPC_HANDLE_CHANNELS].toSorted(),
    );
    expect(extractChannels(gatedBody, "onTrustedIpc")).toEqual(
      [...UNO2_RUNTIME_IPC_ON_CHANNELS].toSorted(),
    );

    // UNO2_SET_ENABLED_CHANNEL enforces main-window top-frame sender verification.
    expect(unconditionalBody).toContain(
      "handleTrustedIpc(UNO2_SET_ENABLED_CHANNEL, async (event, rawEnabled: unknown) => {\n    if (!isEventFromMainWindowTopFrame(event))",
    );
  });

  it("restricts UnoAccountService routes, responses, and streaming to release parity when switch is OFF (except eligibility probe)", async () => {
    // Release allowlist has zero overlap with Uno 2.0 routes.
    const uno2Samples: ReadonlyArray<readonly [string, string]> = [
      ["GET", "/api/v1/ai/sources"],
      ["POST", "/api/v1/ai/sources/chat"],
      ["GET", "/api/v1/work/connectors"],
      ["POST", "/api/v1/work/connectors/gmail/start"],
      ["GET", "/api/v1/exit-ip"],
      ["GET", "/api/v1/proxies"],
      ["PUT", "/api/v1/boxes/1/exit-ip"],
      ["GET", "/api/v1/boxes/1/egress-proxy"],
      ["GET", "/api/v1/work/bots/health"],
      ["GET", "/api/v1/work/bots/v1/bots"],
      ["GET", "/api/v1/work/proactive/v1/deliverables"],
      ["GET", "/api/v1/work/projects"],
      ["POST", "/api/v1/work/projects/notes/changes"],
      ["POST", "/api/v1/work/onboarding/synthesize"],
      ["GET", "/api/v1/compute/pool"],
    ];
    for (const [method, path] of uno2Samples) {
      expect(isAllowedAccountRequest(method, path)).toBe(false);
      expect(isAllowedAccountRequest(method, path, { uno2Enabled: false })).toBe(false);
      expect(isAllowedAccountRequest(method, path, { uno2Enabled: true })).toBe(true);
    }
    expect(RELEASE_ALLOWED_ACCOUNT_ROUTES.length).toBeGreaterThan(0);
    expect(UNO2_ALLOWED_ACCOUNT_ROUTES.length).toBeGreaterThan(0);

    const dir = FS.mkdtempSync(Path.join(OS.tmpdir(), "uno-account-parity-"));
    tempDirs.push(dir);
    const filePath = Path.join(dir, "uno-account.bin");
    const codec = {
      isEncryptionAvailable: () => true,
      encryptString: (v: string) => Buffer.from(v, "utf8"),
      decryptString: (b: Buffer) => b.toString("utf8"),
    };
    FS.writeFileSync(filePath, JSON.stringify({ token: "tok_123", email: "user@uno.test" }));

    const fetchSpy = vi.fn(async (input: string | URL | Request, _init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/v1/work/bots/health")) {
        return new Response(JSON.stringify({ ok: true, service: "uno-fluid-bot" }), {
          status: 200,
          headers: { "content-type": "application/json; charset=utf-8" },
        });
      }
      return new Response(JSON.stringify({ boxes: [] }), {
        status: 200,
        headers: { "retry-after": "15", "content-type": "application/json" },
      });
    });

    const service = new UnoAccountService({
      filePath,
      codec,
      consoleUrl: "https://console.test",
      openExternal: async () => undefined,
      fetch: fetchSpy as unknown as typeof fetch,
      isUno2Enabled: () => false,
    });

    // Non-release routes are rejected with 403 NOT_ALLOWED without calling fetch.
    for (const [method, path] of uno2Samples) {
      expect(await service.request({ method: method as "GET", path })).toEqual({
        status: 403,
        body: { error: "NOT_ALLOWED" },
      });
    }
    expect(fetchSpy).not.toHaveBeenCalled();

    // Streaming is rejected with 403 NOT_ALLOWED when switch is OFF.
    const streamEvents: unknown[] = [];
    await service.stream({ method: "GET", path: "/api/v1/work/bots/v1/bots" }, (ev) =>
      streamEvents.push(ev),
    );
    expect(streamEvents).toEqual([{ status: 403, error: "NOT_ALLOWED", done: true }]);
    expect(fetchSpy).not.toHaveBeenCalled();

    // Release route returns exact release shape (no retryAfterS, no Idempotency-Key forwarded).
    const releaseRes = await service.request({
      method: "GET",
      path: "/api/v1/boxes",
      headers: { "Idempotency-Key": "should-not-forward-1234" },
    });
    expect(releaseRes).toEqual({ status: 200, body: { boxes: [] } });
    const sentHeaders = (fetchSpy.mock.calls[0]?.[1]?.headers ?? {}) as Record<string, string>;
    expect(sentHeaders["Idempotency-Key"]).toBeUndefined();

    // The single exception: main-process eligibility probe reaches /api/v1/work/bots/health
    // and preserves Content-Type for strict JSON verification.
    const probeRes = await service.probeUno2BotsHealth();
    expect(probeRes).toEqual({
      status: 200,
      body: { ok: true, service: "uno-fluid-bot" },
      contentType: "application/json; charset=utf-8",
    });
    expect(String(fetchSpy.mock.calls[1]?.[0])).toBe(
      "https://console.test/api/v1/work/bots/health",
    );
  });

  it("spawns release server entry with zero Uno 2.0 child env overrides when switch is OFF", () => {
    const dir = FS.mkdtempSync(Path.join(OS.tmpdir(), "uno2-env-parity-"));
    tempDirs.push(dir);
    const sw = createUno2Switch(Path.join(dir, "desktop-settings.json"));
    const runtime = createUno2RuntimeGate({
      switchController: sw,
      createSummonController: () => ({ warmUp: vi.fn(), onAppFocus: vi.fn(), dispose: vi.fn() }),
      applyAutoplaySwitch: vi.fn(),
      setMediaPermissionHandlers: vi.fn(),
      flushUnsavedDrafts: async () => undefined,
    });

    expect(runtime.isEnabled()).toBe(false);
    expect(runtime.resolveBackendEnv()).toEqual({});
    expect(resolveDesktopBackendEntry("/app", runtime.isEnabled())).toBe(
      "/app/apps/server/dist/bin.mjs",
    );

    runtime.setEnabled(true);
    expect(runtime.resolveBackendEnv()).toEqual({ UV_THREADPOOL_SIZE: "16" });
    expect(resolveDesktopBackendEntry("/app", runtime.isEnabled())).toBe(
      "/app/apps/server2/dist/bin.mjs",
    );
    runtime.dispose();
  });

  it("ignores hotkey helper status/event messages and stops re-registration after dispose", () => {
    const srcDir = Path.dirname(new URL(import.meta.url).pathname);
    const summonSrc = FS.readFileSync(Path.join(srcDir, "summonWindow.ts"), "utf8");
    const helperSrc = FS.readFileSync(Path.join(srcDir, "macosHotkeyHelper.ts"), "utf8");

    // Static guard: both summonWindow and macosHotkeyHelper check `disposed` before handling status/events/registrations.
    expect(summonSrc).toContain("onStatus: (next) => {\n      if (disposed) return;");
    expect(summonSrc).toContain("onEvent: (ev) => {\n      if (disposed) return;");
    expect(summonSrc).toContain(
      "function applyRegistrations(nextConfig: DesktopSummonShortcutsConfig): void {\n    if (disposed) return;",
    );
    expect(helperSrc).toContain(
      "function handleLine(line: string): void {\n    if (disposed) return;",
    );
    expect(helperSrc).toContain(
      "function setStatus(next: NativeHotkeyStatus): void {\n    if (disposed) return;",
    );

    // Runtime guard: disposed helper ignores start/recheck/setShortcuts/requestPermission.
    const onStatus = vi.fn();
    const onEvent = vi.fn();
    const helper = createMacosHotkeyHelper({
      userDataDir: OS.tmpdir(),
      baseDir: OS.tmpdir(),
      onStatus,
      onEvent,
      log: vi.fn(),
    });
    helper.dispose();
    helper.start();
    helper.recheck();
    helper.setShortcuts(["alt+space"]);
    helper.requestPermission();
    expect(onStatus).not.toHaveBeenCalled();
    expect(onEvent).not.toHaveBeenCalled();
  });
});
