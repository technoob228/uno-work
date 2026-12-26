import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { UnoAccountService, isAllowedAccountRequest, retryAfterSeconds } from "./unoAccount.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) FS.rmSync(dir, { recursive: true, force: true });
});

const codec = {
  isEncryptionAvailable: () => true,
  encryptString: (value: string) => Buffer.from(`enc:${value}`),
  decryptString: (value: Buffer) => value.toString().replace(/^enc:/, ""),
};

// Plays the browser: follow the console page straight to the loopback callback.
async function followConsolePage(url: string) {
  const page = new URL(url);
  expect(page.pathname).toBe("/work/desktop");
  expect(page.searchParams.get("device")).toBe("test-mac");
  const callback = `http://127.0.0.1:${page.searchParams.get("port")}/uno-callback?code=CODE123&state=${page.searchParams.get("state")}`;
  const response = await fetch(callback);
  expect(response.status).toBe(200);
}

function makeService(
  consoleFetch: typeof fetch,
  openExternal: (url: string) => Promise<void> = followConsolePage,
  extra?: { readonly isUno2Enabled?: () => boolean; readonly onAuthLost?: () => void },
) {
  const dir = FS.mkdtempSync(Path.join(OS.tmpdir(), "uno-account-"));
  dirs.push(dir);
  const filePath = Path.join(dir, "uno-account.bin");
  const service = new UnoAccountService({
    filePath,
    codec,
    consoleUrl: "https://console.test",
    deviceName: "test-mac",
    openExternal,
    fetch: consoleFetch,
    ...(extra?.isUno2Enabled ? { isUno2Enabled: extra.isUno2Enabled } : {}),
    ...(extra?.onAuthLost ? { onAuthLost: extra.onAuthLost } : {}),
  });
  return { service, filePath };
}

describe("UnoAccountService", () => {
  it("signs in through the loopback code and keeps only an encrypted token", async () => {
    const seen: string[] = [];
    const consoleFetch = (async (input: string, init?: RequestInit) => {
      seen.push(`${init?.method ?? "GET"} ${input}`);
      if (input.endsWith("/api/v1/work/desktop-token")) {
        const body = JSON.parse(String(init?.body)) as { code: string };
        expect(body.code).toBe("CODE123");
        return new Response(JSON.stringify({ token: "uno_usr_secret", user: { email: "m@x" } }));
      }
      expect((init?.headers as Record<string, string> | undefined)?.Authorization).toBe(
        "Bearer uno_usr_secret",
      );
      return new Response(JSON.stringify({ boxes: [] }));
    }) as typeof fetch;
    const { service, filePath } = makeService(consoleFetch);
    expect(service.status()).toEqual({ signedIn: false, email: null });
    expect(await service.signIn()).toEqual({ signedIn: true, email: "m@x" });
    expect(FS.readFileSync(filePath).toString().startsWith("enc:")).toBe(true);
    const listed = await service.request({ method: "GET", path: "/api/v1/boxes" });
    expect(listed).toEqual({ status: 200, body: { boxes: [] } });
    expect(seen.at(-1)).toBe("GET https://console.test/api/v1/boxes");
  });

  it("passes only a well-formed Idempotency-Key on to the console", async () => {
    const sent: Array<Record<string, string>> = [];
    const consoleFetch = (async (input: string, init?: RequestInit) => {
      if (input.endsWith("/api/v1/work/desktop-token")) {
        return new Response(JSON.stringify({ token: "uno_usr_secret", user: { email: "m@x" } }));
      }
      sent.push((init?.headers ?? {}) as Record<string, string>);
      return new Response(JSON.stringify({ version: "v", seq: 2 }), { status: 201 });
    }) as typeof fetch;
    const { service } = makeService(consoleFetch, followConsolePage, {
      isUno2Enabled: () => true,
    });
    await service.signIn();
    const path = "/api/v1/work/projects/notes/changes";
    await service.request({
      method: "POST",
      path,
      body: {},
      headers: { "Idempotency-Key": "files-1234abcd", Cookie: "x=1" },
    });
    await service.request({
      method: "POST",
      path,
      body: {},
      headers: { "Idempotency-Key": "a b" },
    });
    expect(sent[0]?.["Idempotency-Key"]).toBe("files-1234abcd");
    expect(sent[0]?.["Cookie"]).toBeUndefined();
    expect(sent[1]?.["Idempotency-Key"]).toBeUndefined();
  });

  it("a second click opens the console page again instead of waiting on a closed tab", async () => {
    const consoleFetch = (async () =>
      new Response(
        JSON.stringify({ token: "uno_usr_secret", user: { email: "m@x" } }),
      )) as unknown as typeof fetch;
    const opened: string[] = [];
    // First page: the person closes the tab, the redirect never comes.
    // Second page: they press Allow.
    const { service } = makeService(consoleFetch, async (url) => {
      opened.push(url);
      if (opened.length > 1) await followConsolePage(url);
    });
    const first = service.signIn();
    await vi.waitFor(() => expect(opened).toHaveLength(1));
    const second = service.signIn();
    expect(await second).toEqual({ signedIn: true, email: "m@x" });
    expect(await first).toEqual({ signedIn: true, email: "m@x" });
    expect(opened).toHaveLength(2);
    // The abandoned receiver is closed, not left listening for 5 minutes.
    const stalePort = new URL(opened[0]!).searchParams.get("port");
    await expect(fetch(`http://127.0.0.1:${stalePort}/uno-callback`)).rejects.toThrow();
  });

  it("signing out revokes the token at the console, and forgets it even offline", async () => {
    const seen: string[] = [];
    let down = false;
    const consoleFetch = (async (input: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (method === "POST" && input.endsWith("/api/v1/work/desktop-token")) {
        return new Response(JSON.stringify({ token: "uno_usr_secret", user: { email: "m@x" } }));
      }
      seen.push(
        `${method} ${input} ${(init?.headers as Record<string, string> | undefined)?.Authorization}`,
      );
      if (down) throw new TypeError("fetch failed");
      return new Response(null, { status: 204 });
    }) as typeof fetch;
    const { service, filePath } = makeService(consoleFetch);
    await service.signIn();
    expect(await service.signOut()).toEqual({ signedIn: false, email: null });
    expect(seen).toEqual([
      "DELETE https://console.test/api/v1/work/desktop-token Bearer uno_usr_secret",
    ]);
    expect(FS.existsSync(filePath)).toBe(false);

    // Signed out already: nothing to revoke.
    await service.signOut();
    expect(seen).toHaveLength(1);

    // The console is unreachable: the sign-in is still forgotten here.
    await service.signIn();
    down = true;
    expect(await service.signOut()).toEqual({ signedIn: false, email: null });
    expect(seen).toHaveLength(2);
    expect(FS.existsSync(filePath)).toBe(false);
  });

  it("refuses anything outside the allowlist without calling the console", async () => {
    const { service } = makeService((async () => {
      throw new Error("must not be called");
    }) as unknown as typeof fetch);
    expect(await service.request({ method: "POST", path: "/api/v1/tokens" })).toEqual({
      status: 403,
      body: { error: "NOT_ALLOWED" },
    });
    expect(isAllowedAccountRequest("GET", "/api/v1/boxes/12")).toBe(true);
    // Taking back a Drive link is the main process's own step, never the window's (review 18.12).
    expect(isAllowedAccountRequest("DELETE", "/api/v1/drive/shares/7")).toBe(false);
    expect(isAllowedAccountRequest("POST", "/api/v1/drive/shares")).toBe(true);
    expect(isAllowedAccountRequest("POST", "/api/v1/boxes/12/delete")).toBe(false);
    expect(isAllowedAccountRequest("POST", "/api/v1/work/port-preview")).toBe(true);
    expect(isAllowedAccountRequest("GET", "/api/v1/work/port-preview")).toBe(false);
    expect(isAllowedAccountRequest("GET", "/api/v1/boxes/../tokens")).toBe(false);
    // Deploy-window requests (13.11): see, deny, close, freeze, enroll — never open one.
    expect(isAllowedAccountRequest("GET", "/api/v1/ops-gate/inbox")).toBe(true);
    expect(isAllowedAccountRequest("POST", "/api/v1/ops-gate/inbox/42/deny")).toBe(true);
    expect(isAllowedAccountRequest("POST", "/api/v1/ops-gate/inbox/42/close")).toBe(true);
    expect(isAllowedAccountRequest("POST", "/api/v1/ops-gate/inbox/freeze")).toBe(true);
    expect(isAllowedAccountRequest("POST", "/api/v1/ops-gate/inbox/enroll")).toBe(true);
    expect(isAllowedAccountRequest("GET", "/api/v1/ops-gate/inbox/enroll")).toBe(false);
    expect(isAllowedAccountRequest("POST", "/api/v1/ops-gate/inbox/enroll/extra")).toBe(false);
    expect(isAllowedAccountRequest("POST", "/api/v1/ops-gate/inbox/42/approve")).toBe(false);
    expect(isAllowedAccountRequest("POST", "/api/v1/ops-gate/inbox/unfreeze")).toBe(false);
    expect(isAllowedAccountRequest("POST", "/api/v1/ops-gate/requests/42/approve")).toBe(false);
    expect(isAllowedAccountRequest("GET", "/api/v1/ops-gate/requests")).toBe(false);
    // Projects in the cloud: gated behind Uno 2.0 (denied when switch is OFF, allowed when ON).
    const uno2 = { uno2Enabled: true } as const;
    expect(isAllowedAccountRequest("GET", "/api/v1/work/projects")).toBe(false);
    expect(isAllowedAccountRequest("GET", "/api/v1/work/projects", uno2)).toBe(true);
    expect(isAllowedAccountRequest("POST", "/api/v1/work/projects", uno2)).toBe(true);
    expect(
      isAllowedAccountRequest("GET", "/api/v1/work/projects/notes/tree?path=docs%2Fa", uno2),
    ).toBe(true);
    expect(
      isAllowedAccountRequest("GET", "/api/v1/work/projects/~12/file?path=README.md", uno2),
    ).toBe(true);
    expect(isAllowedAccountRequest("POST", "/api/v1/work/projects/notes/changes", uno2)).toBe(true);
    expect(isAllowedAccountRequest("POST", "/api/v1/work/projects/notes/restore", uno2)).toBe(true);
    expect(
      isAllowedAccountRequest(
        "POST",
        "/api/v1/work/projects/notes/versions/3b18e512dba79e4c8300dd08aeb37f8e728b8dad/mark",
        uno2,
      ),
    ).toBe(true);
    expect(isAllowedAccountRequest("POST", "/api/v1/work/projects/notes/advance", uno2)).toBe(
      false,
    );
    expect(isAllowedAccountRequest("PUT", "/api/v1/work/projects/notes/hands/box-1", uno2)).toBe(
      false,
    );
    expect(isAllowedAccountRequest("GET", "/api/v1/work/projects/notes/archive", uno2)).toBe(false);
    // Open requests to the person: this window lists them, it never answers them.
    expect(isAllowedAccountRequest("GET", "/api/v1/work/asks?status=pending", uno2)).toBe(true);
    expect(isAllowedAccountRequest("GET", "/api/v1/work/asks?status=pending")).toBe(false);
    expect(isAllowedAccountRequest("GET", "/api/v1/work/asks?status=pending&x=1", uno2)).toBe(
      false,
    );
    expect(isAllowedAccountRequest("POST", "/api/v1/work/asks", uno2)).toBe(false);
    expect(isAllowedAccountRequest("POST", "/api/v1/work/asks/1/settle", uno2)).toBe(false);
    expect(isAllowedAccountRequest("POST", "/api/v1/me/asks/1/decide", uno2)).toBe(false);
    // Neighbours of the prefix stay closed.
    expect(isAllowedAccountRequest("GET", "/api/v1/work/project-archives/tok", uno2)).toBe(false);
    expect(isAllowedAccountRequest("GET", "/api/v1/work/projectsx", uno2)).toBe(false);
    expect(isAllowedAccountRequest("POST", "/api/v1/work/projects/notes/uploads", uno2)).toBe(
      false,
    );
    // "My Uno": read the account, set a role, add a server — never move money.
    expect(isAllowedAccountRequest("GET", "/api/v1/work/plans")).toBe(true);
    expect(isAllowedAccountRequest("GET", "/api/v1/work/sites")).toBe(true);
    expect(isAllowedAccountRequest("POST", "/api/v1/work/servers")).toBe(true);
    expect(isAllowedAccountRequest("GET", "/pay/history")).toBe(true);
    // Home's next step and the goal picked in Uno Work (27.09).
    expect(isAllowedAccountRequest("GET", "/api/v1/account/next-step")).toBe(true);
    expect(isAllowedAccountRequest("GET", "/api/v1/account/resume")).toBe(true);
    expect(isAllowedAccountRequest("POST", "/api/v1/account/resume")).toBe(false);
    expect(isAllowedAccountRequest("PUT", "/api/v1/account/goal")).toBe(true);
    // Uno Work 2.0 AI Sources, cloud session, connectors & clean IP (gated behind Uno 2.0).
    expect(isAllowedAccountRequest("GET", "/api/v1/ai/sources")).toBe(false);
    expect(isAllowedAccountRequest("GET", "/api/v1/work/connectors")).toBe(false);
    expect(isAllowedAccountRequest("GET", "/api/v1/exit-ip")).toBe(false);
    expect(isAllowedAccountRequest("GET", "/api/v1/proxies")).toBe(false);
    expect(isAllowedAccountRequest("GET", "/api/v1/work/bots/v1/bots")).toBe(false);
    expect(isAllowedAccountRequest("GET", "/api/v1/work/bots/health")).toBe(false);
    expect(isAllowedAccountRequest("GET", "/api/v1/ai/sources", uno2)).toBe(true);
    expect(isAllowedAccountRequest("POST", "/api/v1/ai/sources", uno2)).toBe(true);
    expect(isAllowedAccountRequest("PATCH", "/api/v1/ai/sources/aisrc_123", uno2)).toBe(true);
    expect(isAllowedAccountRequest("DELETE", "/api/v1/ai/sources/aisrc_123", uno2)).toBe(true);
    expect(isAllowedAccountRequest("PUT", "/api/v1/ai/sources/policy", uno2)).toBe(true);
    expect(isAllowedAccountRequest("POST", "/api/v1/ai/sources/aisrc_123/report-quota", uno2)).toBe(
      true,
    );
    expect(isAllowedAccountRequest("GET", "/api/v1/ai/sources/token-vm", uno2)).toBe(true);
    expect(isAllowedAccountRequest("POST", "/api/v1/ai/sources/token-vm", uno2)).toBe(true);
    expect(isAllowedAccountRequest("POST", "/api/v1/ai/sources/token-vm/session", uno2)).toBe(true);
    expect(isAllowedAccountRequest("DELETE", "/api/v1/ai/sources/policy", uno2)).toBe(false);
    expect(isAllowedAccountRequest("POST", "/api/v1/ai/sources/scoped-tokens", uno2)).toBe(false);
    expect(isAllowedAccountRequest("GET", "/api/v1/work/connectors", uno2)).toBe(true);
    expect(isAllowedAccountRequest("POST", "/api/v1/work/connectors/gmail/start", uno2)).toBe(true);
    expect(isAllowedAccountRequest("PATCH", "/api/v1/work/connectors/by-id/42", uno2)).toBe(true);
    expect(isAllowedAccountRequest("DELETE", "/api/v1/work/connectors/by-id/42", uno2)).toBe(true);
    expect(
      isAllowedAccountRequest("DELETE", "/api/v1/work/connectors/gmail?connector_id=42", uno2),
    ).toBe(true);
    // Uno Work 2.0 Wave 2 Proactivity & Canonical Onboarding routes.
    expect(
      isAllowedAccountRequest("GET", "/api/v1/work/proactive/v1/proactive/settings", uno2),
    ).toBe(true);
    expect(
      isAllowedAccountRequest("PATCH", "/api/v1/work/proactive/v1/proactive/settings", uno2),
    ).toBe(true);
    expect(isAllowedAccountRequest("POST", "/api/v1/work/proactive/v1/proactive/focus", uno2)).toBe(
      true,
    );
    expect(
      isAllowedAccountRequest("GET", "/api/v1/work/proactive/v1/deliverables?limit=30", uno2),
    ).toBe(true);
    expect(isAllowedAccountRequest("POST", "/api/v1/work/onboarding/synthesize", uno2)).toBe(true);
    expect(isAllowedAccountRequest("POST", "/api/v1/work/onboarding/handover-plan")).toBe(false);
    expect(isAllowedAccountRequest("POST", "/api/v1/work/onboarding/handover-plan", uno2)).toBe(
      true,
    );
    expect(isAllowedAccountRequest("GET", "/api/v1/work/onboarding/handover-plan", uno2)).toBe(
      false,
    );
    expect(isAllowedAccountRequest("GET", "/api/v1/compute/pool", uno2)).toBe(true);
    expect(isAllowedAccountRequest("GET", "/api/v1/computers/ssh-public-key", uno2)).toBe(true);
    expect(isAllowedAccountRequest("POST", "/api/v1/computers/ssh", uno2)).toBe(true);
    expect(isAllowedAccountRequest("GET", "/api/v1/exit-ip", uno2)).toBe(true);
    // Uno Work 2.0 Fluid Bots desktop proxy through the console.
    expect(isAllowedAccountRequest("GET", "/api/v1/work/bots/health", uno2)).toBe(true);
    expect(isAllowedAccountRequest("GET", "/api/v1/work/bots/v1/bots", uno2)).toBe(true);
    expect(
      isAllowedAccountRequest("GET", "/api/v1/work/bots/v1/bots/scout/stream?limit=50", uno2),
    ).toBe(true);
    expect(isAllowedAccountRequest("POST", "/api/v1/work/bots/v1/bots/scout/messages", uno2)).toBe(
      true,
    );
    expect(isAllowedAccountRequest("PATCH", "/api/v1/work/bots/v1/bots/scout", uno2)).toBe(true);
    expect(isAllowedAccountRequest("DELETE", "/api/v1/work/bots/v1/bots/scout", uno2)).toBe(true);
    expect(isAllowedAccountRequest("PUT", "/api/v1/work/bots/v1/bots/scout", uno2)).toBe(false);
    expect(isAllowedAccountRequest("GET", "/api/v1/work/bots/v1/%2e%2e/tokens", uno2)).toBe(false);
    expect(isAllowedAccountRequest("DELETE", "/api/v1/account/goal")).toBe(false);
    // Machine class (19.11): read only — the class goes with the launch.
    expect(isAllowedAccountRequest("GET", "/api/v1/account/machine-class")).toBe(true);
    expect(isAllowedAccountRequest("PUT", "/api/v1/account/machine-class")).toBe(false);
    expect(isAllowedAccountRequest("PATCH", "/api/v1/boxes/12")).toBe(true);
    // Computers lifecycle: own computers, and deleting a cloud computer — never its channel.
    expect(isAllowedAccountRequest("GET", "/api/v1/work/computers")).toBe(true);
    expect(isAllowedAccountRequest("POST", "/api/v1/work/computers/pair")).toBe(true);
    expect(isAllowedAccountRequest("GET", "/api/v1/work/computers/pair/7KQ2-M9XD")).toBe(true);
    expect(isAllowedAccountRequest("PATCH", "/api/v1/work/computers/41")).toBe(true);
    expect(isAllowedAccountRequest("DELETE", "/api/v1/work/computers/41")).toBe(true);
    expect(isAllowedAccountRequest("GET", "/api/v1/work/computers/41/channel")).toBe(false);
    expect(isAllowedAccountRequest("DELETE", "/api/v1/boxes/12")).toBe(true);
    expect(isAllowedAccountRequest("DELETE", "/api/v1/boxes/12/ports/3")).toBe(false);
    // "Add to Slack" for this desktop itself (21.10): its own installation only.
    expect(isAllowedAccountRequest("POST", "/api/v1/work/slack/device/install")).toBe(true);
    expect(isAllowedAccountRequest("POST", "/api/v1/work/slack/device/relay")).toBe(true);
    expect(isAllowedAccountRequest("GET", "/api/v1/work/slack/device")).toBe(true);
    expect(isAllowedAccountRequest("DELETE", "/api/v1/work/slack/device")).toBe(true);
    expect(isAllowedAccountRequest("GET", "/api/v1/work/slack/device/relay")).toBe(false);
    expect(isAllowedAccountRequest("POST", "/api/v1/work/slack/device/../install")).toBe(false);
    expect(isAllowedAccountRequest("POST", "/api/v1/work/slack/events")).toBe(false);
    // Uno Drive: share a copy of a file on this Mac (w0139) — not buckets' raw presign.
    expect(isAllowedAccountRequest("GET", "/api/v1/drive")).toBe(true);
    expect(isAllowedAccountRequest("POST", "/api/v1/drive/upload-link")).toBe(true);
    expect(isAllowedAccountRequest("POST", "/api/v1/drive/shares")).toBe(true);
    expect(isAllowedAccountRequest("POST", "/api/v1/buckets/3/presign")).toBe(false);
    expect(isAllowedAccountRequest("GET", "/api/v1/boxes/12/metrics")).toBe(true);
    expect(isAllowedAccountRequest("GET", "/api/v1/boxes/12/applogs?source=auto&tail=200")).toBe(
      true,
    );
    expect(isAllowedAccountRequest("GET", "/api/v1/boxes/12/applogs?source=auto&tail=2?x")).toBe(
      false,
    );
    expect(isAllowedAccountRequest("GET", "/api/v1/boxes/12/metrics?token=x")).toBe(false);
    expect(isAllowedAccountRequest("GET", "/api/v1/boxes?x=1")).toBe(false);
    // Uno AI without a computer (28.09).
    expect(isAllowedAccountRequest("GET", "/api/v1/ai/chats")).toBe(true);
    expect(isAllowedAccountRequest("GET", "/api/v1/ai/chats/wabc12")).toBe(true);
    expect(isAllowedAccountRequest("GET", "/api/v1/ai/chats/wabc12/live?after=7")).toBe(true);
    expect(isAllowedAccountRequest("GET", "/api/v1/ai/chats/wabc12/live?after=7&x=1")).toBe(false);
    expect(isAllowedAccountRequest("POST", "/api/v1/ai/chats/wabc12/turn")).toBe(true);
    expect(isAllowedAccountRequest("PUT", "/api/v1/ai/chats/wabc12")).toBe(false);
    expect(isAllowedAccountRequest("GET", "/api/v1/ai/meter")).toBe(true);
    expect(isAllowedAccountRequest("POST", "/api/v1/ai/verify-email")).toBe(true);
    expect(isAllowedAccountRequest("POST", "/api/v1/ai/computer/trial")).toBe(true);
    expect(isAllowedAccountRequest("POST", "/api/v1/box-subscription/change")).toBe(false);
    expect(isAllowedAccountRequest("POST", "/pay/direct/create")).toBe(false);
    expect(isAllowedAccountRequest("POST", "/api/v1/boxes")).toBe(false);
    expect(await service.request({ method: "GET", path: "/api/v1/boxes" })).toEqual({
      status: 401,
      body: { error: "NOT_SIGNED_IN" },
    });
  });

  it("returns 503 BOTS_UNAVAILABLE on bots network errors without clearing login", async () => {
    const dir = FS.mkdtempSync(Path.join(OS.tmpdir(), "uno-account-"));
    dirs.push(dir);
    const filePath = Path.join(dir, "uno-account.bin");
    FS.writeFileSync(
      filePath,
      codec.encryptString(JSON.stringify({ token: "secret-tok", email: "a@b.c" })),
    );
    const service = new UnoAccountService({
      filePath,
      codec,
      consoleUrl: "https://console.test",
      deviceName: "test-mac",
      openExternal: followConsolePage,
      isUno2Enabled: () => true,
      fetch: (async () => {
        throw new Error("ETIMEDOUT");
      }) as unknown as typeof fetch,
    });
    expect(await service.request({ method: "GET", path: "/api/v1/work/bots/v1/bots" })).toEqual({
      status: 503,
      body: { error: "BOTS_UNAVAILABLE" },
    });
    expect(service.status().signedIn).toBe(true);
  });

  it("routes bots to localBotsUrl only for localhost and never leaks cloud account token", async () => {
    const dir = FS.mkdtempSync(Path.join(OS.tmpdir(), "uno-account-"));
    dirs.push(dir);
    const filePath = Path.join(dir, "uno-account.bin");
    FS.writeFileSync(
      filePath,
      codec.encryptString(JSON.stringify({ token: "cloud-secret", email: "a@b.c" })),
    );
    const seen: Array<{ url: string; auth: string | undefined }> = [];
    const service = new UnoAccountService({
      filePath,
      codec,
      consoleUrl: "https://console.test",
      deviceName: "test-mac",
      localBotsUrl: "http://127.0.0.1:8787",
      openExternal: followConsolePage,
      isUno2Enabled: () => true,
      fetch: (async (url: string | URL | Request, init?: RequestInit) => {
        const headers = init?.headers as Record<string, string> | undefined;
        seen.push({ url: String(url), auth: headers?.Authorization });
        return new Response(JSON.stringify({ bots: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as unknown as typeof fetch,
    });
    const res = await service.request({ method: "GET", path: "/api/v1/work/bots/v1/bots" });
    expect(res.status).toBe(200);
    expect(seen).toEqual([{ url: "http://127.0.0.1:8787/v1/bots", auth: undefined }]);
  });

  it("derives stable accountId preferring numeric userId, then email, then token hash", async () => {
    const consoleFetch = (async () =>
      new Response(
        JSON.stringify({ token: "tok_user_85", user: { id: 85, email: "Owner@Uno.Test" } }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as unknown as typeof fetch;
    const { service, filePath } = makeService(consoleFetch);
    expect(service.accountId()).toBeNull();
    await service.signIn();
    expect(service.accountId()).toBe("user:85");

    // Legacy file with email only (no userId).
    FS.writeFileSync(
      filePath,
      codec.encryptString(JSON.stringify({ token: "tok_legacy", email: "User@Uno.Test" })),
    );
    expect(service.accountId()).toBe("email:user@uno.test");

    // Legacy file with neither userId nor email: distinct tokens produce distinct accountIds.
    FS.writeFileSync(
      filePath,
      codec.encryptString(JSON.stringify({ token: "tok_anon_a", email: null })),
    );
    const anonA = service.accountId();
    expect(anonA).toMatch(/^token:[0-9a-f]{24}$/);
    FS.writeFileSync(
      filePath,
      codec.encryptString(JSON.stringify({ token: "tok_anon_b", email: null })),
    );
    const anonB = service.accountId();
    expect(anonB).toMatch(/^token:[0-9a-f]{24}$/);
    expect(anonA).not.toBe(anonB);
  });

  it("probeUno2BotsHealth preserves Content-Type and handles HTML, 429, 500, and timeouts safely", async () => {
    const responses: Array<() => Promise<Response>> = [
      async () =>
        new Response(JSON.stringify({ ok: true, service: "uno-fluid-bot" }), {
          status: 200,
          headers: { "content-type": "application/json; charset=utf-8" },
        }),
      async () =>
        new Response("<!doctype html><html><body>Login</body></html>", {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        }),
      async () =>
        new Response(JSON.stringify({ error: "RATE_LIMITED" }), {
          status: 429,
          headers: { "content-type": "application/json" },
        }),
      async () =>
        new Response(JSON.stringify({ error: "INTERNAL_ERROR" }), {
          status: 500,
          headers: { "content-type": "application/json" },
        }),
      async () => {
        throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
      },
    ];
    let idx = 0;
    const { service, filePath } = makeService((async () =>
      responses[idx++]!()) as unknown as typeof fetch);

    // Signed out -> 401 without calling fetch.
    expect(await service.probeUno2BotsHealth()).toEqual({
      status: 401,
      body: { error: "NOT_SIGNED_IN" },
      contentType: null,
    });

    FS.writeFileSync(
      filePath,
      codec.encryptString(JSON.stringify({ token: "tok_1", email: "a@b.c", userId: 85 })),
    );

    expect(await service.probeUno2BotsHealth()).toEqual({
      status: 200,
      body: { ok: true, service: "uno-fluid-bot" },
      contentType: "application/json; charset=utf-8",
    });
    expect(await service.probeUno2BotsHealth()).toEqual({
      status: 200,
      body: "<!doctype html><html><body>Login</body></html>",
      contentType: "text/html; charset=utf-8",
    });
    expect(await service.probeUno2BotsHealth()).toEqual({
      status: 429,
      body: { error: "RATE_LIMITED" },
      contentType: "application/json",
    });
    expect(await service.probeUno2BotsHealth()).toEqual({
      status: 500,
      body: { error: "INTERNAL_ERROR" },
      contentType: "application/json",
    });
    expect(await service.probeUno2BotsHealth()).toEqual({
      status: 503,
      body: { error: "BOTS_UNAVAILABLE" },
      contentType: null,
    });
    // Still signed in after probe failures.
    expect(service.status().signedIn).toBe(true);
  });
});

describe("Retry-After of the console", () => {
  it("passes whole seconds, ignores a date or junk", () => {
    expect(retryAfterSeconds("5")).toBe(5);
    expect(retryAfterSeconds(" 12 ")).toBe(12);
    expect(retryAfterSeconds("Wed, 21 Oct 2026 07:28:00 GMT")).toBeNull();
    expect(retryAfterSeconds("-1")).toBeNull();
    expect(retryAfterSeconds(null)).toBeNull();
  });
});
