import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { UnoAccountService, isAllowedAccountRequest } from "./unoAccount.ts";

const KEY_ROUTE = "https://console.test/api/v1/work/desktop-ai-key";
const TOKEN_ROUTE = "https://console.test/api/v1/work/desktop-token";
const key = (n: number) => `unollm_${String(n).padStart(6, "0")}aaaaaaaaaaaaaaaaaaaaaaaaaa`;

const codec = {
  isEncryptionAvailable: () => true,
  encryptString: (value: string) => Buffer.from(`enc:${value}`),
  decryptString: (value: Buffer) => value.toString().replace(/^enc:/, ""),
};

let dir = "";
let settingsPath = "";
const logged: string[] = [];

beforeEach(() => {
  dir = FS.mkdtempSync(Path.join(OS.tmpdir(), "uno-ai-key-"));
  settingsPath = Path.join(dir, "userdata", "settings.json");
  logged.length = 0;
  for (const level of ["info", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(JSON.stringify(args));
    });
  }
});
afterEach(() => {
  // The key and the sign-in never reach the log, whatever happened.
  expect(logged.join("\n")).not.toMatch(/unollm_\d|uno_usr_/);
  vi.restoreAllMocks();
  vi.useRealTimers();
  FS.rmSync(dir, { recursive: true, force: true });
});

const settings = () =>
  JSON.parse(FS.readFileSync(settingsPath, "utf8")) as { uno?: { apiKey?: string } };
const apiKey = () => (FS.existsSync(settingsPath) ? settings().uno?.apiKey : undefined);
const note = () =>
  JSON.parse(FS.readFileSync(Path.join(dir, "userdata", "uno-ai-key.json"), "utf8")) as {
    pendingSince?: number;
  };
function writeSettings(value: unknown) {
  FS.mkdirSync(Path.dirname(settingsPath), { recursive: true });
  FS.writeFileSync(settingsPath, typeof value === "string" ? value : JSON.stringify(value));
}

/** The console: one live key per sign-in, dead with it (fishcode work_desktop_ai_key.go). */
function fakeConsole() {
  const state = {
    user: { id: 1, email: "a@x" },
    signIns: 0,
    issued: 0,
    live: new Map<string, string>(),
    revokedTokens: [] as string[],
    keyStatus: null as number | null,
    offline: false,
    calls: [] as Array<{ url: string; body: unknown }>,
  };
  const reply = (status: number, body?: unknown) =>
    new Response(body === undefined ? null : JSON.stringify(body), { status });
  const consoleFetch = (async (url: string, init?: RequestInit) => {
    if (state.offline) throw new Error("ENOTFOUND");
    const bearer = String(
      (init?.headers as Record<string, string> | undefined)?.Authorization ?? "",
    ).replace("Bearer ", "");
    const body = init?.body ? (JSON.parse(String(init.body)) as { prefix?: string }) : undefined;
    state.calls.push({ url, body });
    if (url === TOKEN_ROUTE && init?.method === "POST") {
      state.signIns += 1;
      return reply(200, { token: `uno_usr_${state.signIns}`, user: state.user });
    }
    if (url === TOKEN_ROUTE && init?.method === "DELETE") {
      state.revokedTokens.push(bearer);
      state.live.delete(bearer);
      return reply(204);
    }
    if (url === KEY_ROUTE) {
      if (state.keyStatus !== null) return reply(state.keyStatus, { error: "X" });
      if (state.revokedTokens.includes(bearer)) return reply(401, {});
      if (body?.prefix) {
        return state.live.get(bearer)?.startsWith(body.prefix)
          ? reply(200, { status: "current" })
          : reply(409, { error: "KEY_REVOKED" });
      }
      state.issued += 1;
      state.live.set(bearer, key(state.issued));
      return reply(201, { status: "issued", key: key(state.issued) });
    }
    return reply(404, {});
  }) as unknown as typeof fetch;
  const keyCalls = () => state.calls.filter((call) => call.url === KEY_ROUTE);
  return { state, consoleFetch, keyCalls };
}

const realFetch = globalThis.fetch;
function makeService(consoleFetch: typeof fetch) {
  return new UnoAccountService({
    filePath: Path.join(dir, "uno-account.bin"),
    codec,
    consoleUrl: "https://console.test",
    deviceName: "test-mac",
    serverSettingsPath: settingsPath,
    openExternal: async (url) => {
      const page = new URL(url);
      await realFetch(
        `http://127.0.0.1:${page.searchParams.get("port")}/uno-callback?code=C&state=${page.searchParams.get("state")}`,
      );
    },
    fetch: consoleFetch,
  });
}

describe("the desktop's Uno AI key", () => {
  it("arrives with the sign-in, keeps the other settings, leaves with the sign-out", async () => {
    writeSettings({ enableAssistantStreaming: true, uno: { agentAccess: "manage" } });
    const { state, consoleFetch } = fakeConsole();
    const service = makeService(consoleFetch);
    await service.ensureAiKey();
    expect(state.calls).toEqual([]);

    await service.signIn();
    await service.ensureAiKey();
    expect(settings()).toEqual({
      enableAssistantStreaming: true,
      uno: { agentAccess: "manage", apiKey: key(1) },
    });
    expect(FS.statSync(settingsPath).mode & 0o777).toBe(0o600);
    expect(note().pendingSince).toBeUndefined();
    // Only a hash stays next to it.
    expect(JSON.stringify(note())).not.toContain("unollm_");

    await service.signOut();
    expect(settings()).toEqual({ enableAssistantStreaming: true, uno: { agentAccess: "manage" } });
    expect(state.live.size).toBe(0);
  });

  it("asks once: the next start only checks that the key is alive", async () => {
    const { state, consoleFetch, keyCalls } = fakeConsole();
    const service = makeService(consoleFetch);
    await service.signIn();
    await Promise.all([service.ensureAiKey(), service.ensureAiKey()]);
    await makeService(consoleFetch).ensureAiKey();
    expect(state.issued).toBe(1);
    expect(keyCalls().map((call) => call.body)).toEqual([{}, { prefix: "unollm_000001" }]);
    expect(apiKey()).toBe(key(1));
  });

  it("never touches a key the person pasted", async () => {
    writeSettings({ uno: { apiKey: "uno_pasted" } });
    const { consoleFetch, keyCalls } = fakeConsole();
    const service = makeService(consoleFetch);
    await service.signIn();
    await service.ensureAiKey();
    await service.signOut();
    expect(keyCalls()).toEqual([]);
    expect(apiKey()).toBe("uno_pasted");
  });

  it("leaves a settings file it can't read alone", async () => {
    writeSettings("{ broken");
    const { consoleFetch } = fakeConsole();
    const service = makeService(consoleFetch);
    await service.signIn();
    await service.ensureAiKey();
    await service.signOut();
    expect(FS.readFileSync(settingsPath, "utf8")).toBe("{ broken");
  });

  it("another account: the old sign-in and its key are revoked, the new one gets its own", async () => {
    const { state, consoleFetch } = fakeConsole();
    const service = makeService(consoleFetch);
    await service.signIn();
    await service.ensureAiKey();
    state.user = { id: 2, email: "b@x" };
    await service.signIn();
    expect(state.revokedTokens).toEqual(["uno_usr_1"]);
    expect(apiKey()).toBeUndefined();
    await service.ensureAiKey();
    expect(apiKey()).toBe(key(2));
    expect([...state.live.keys()]).toEqual(["uno_usr_2"]);
  });

  it("the sign-in revoked in the console takes the key out", async () => {
    const { state, consoleFetch } = fakeConsole();
    const service = makeService(consoleFetch);
    await service.signIn();
    await service.ensureAiKey();
    state.revokedTokens.push("uno_usr_1");
    await makeService(consoleFetch).ensureAiKey();
    expect(service.status().signedIn).toBe(false);
    expect(apiKey()).toBeUndefined();
  });

  it("the owner revoked the key: no new one until the next sign-in", async () => {
    const { state, consoleFetch, keyCalls } = fakeConsole();
    const service = makeService(consoleFetch);
    await service.signIn();
    await service.ensureAiKey();
    state.live.clear();
    await service.ensureAiKey();
    expect(apiKey()).toBeUndefined();
    const before = keyCalls().length;
    await makeService(consoleFetch).ensureAiKey();
    expect(keyCalls()).toHaveLength(before);
    await service.signOut();
    await service.signIn();
    await service.ensureAiKey();
    expect(apiKey()).toBe(key(2));
  });

  it("no network: nobody is kept waiting, and it tries again by itself", async () => {
    const { state, consoleFetch } = fakeConsole();
    const service = makeService(consoleFetch);
    await service.signIn();
    vi.useFakeTimers();
    state.offline = true;
    await service.ensureAiKey();
    expect(note().pendingSince).toBeUndefined();
    state.offline = false;
    await vi.advanceTimersByTimeAsync(16_000);
    expect(apiKey()).toBe(key(1));
  });

  it("a console without the route changes nothing", async () => {
    const { state, consoleFetch, keyCalls } = fakeConsole();
    const service = makeService(consoleFetch);
    await service.signIn();
    vi.useFakeTimers();
    state.keyStatus = 403;
    await service.ensureAiKey();
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(keyCalls()).toHaveLength(1);
    expect(apiKey()).toBeUndefined();
    expect(service.status().signedIn).toBe(true);
  });

  it("puts the key back when the server saved its settings over it", async () => {
    const { consoleFetch } = fakeConsole();
    const service = makeService(consoleFetch);
    await service.signIn();
    vi.useFakeTimers();
    await service.ensureAiKey();
    writeSettings({ enableAssistantStreaming: true });
    await vi.advanceTimersByTimeAsync(6_000);
    expect(settings()).toEqual({ enableAssistantStreaming: true, uno: { apiKey: key(1) } });
  });

  it("the window can't ask the console for the key", () => {
    for (const uno2Enabled of [false, true]) {
      expect(isAllowedAccountRequest("POST", "/api/v1/work/desktop-ai-key", { uno2Enabled })).toBe(
        false,
      );
    }
  });
});
