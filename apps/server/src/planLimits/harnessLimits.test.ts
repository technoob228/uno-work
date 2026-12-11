import { describe, expect, it, vi } from "vitest";

import type { ServerProvider } from "@t3tools/contracts";

import {
  CODE_ASSIST_URL,
  CURSOR_USAGE_URL,
  GROK_BILLING_URL,
  GROK_SETTINGS_URL,
  cursorAgentAuthFile,
  makeAntigravityLimitsReader,
  makeCursorLimitsReader,
  makeCustomHarnessLimitsReader,
  makeGeminiLimitsReader,
  makeGrokLimitsReader,
  makeHermesLimitsReader,
  type CommandOutput,
  type HarnessLimitsIo,
  type HarnessLimitsReader,
} from "./harnessLimits.ts";
import { listsHarnessLimits, openHarnessLimits } from "./harnessRows.ts";
import { PLAN_LIMITS_MAX_AGE_MS } from "./planLimitsReader.ts";

const T0 = Date.parse("2026-12-08T18:00:00Z");
const jwt = (payload: object) =>
  `h.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.s`;

function fakeIo(input: {
  files?: Record<string, string>;
  responses?: Record<string, { status?: number; body: unknown }>;
  run?: (command: string, args: ReadonlyArray<string>) => CommandOutput;
}) {
  const fetch = vi.fn(async (url: string, _init: RequestInit) => {
    const answer = input.responses?.[url];
    if (!answer) throw new Error("offline");
    return new Response(
      typeof answer.body === "string" ? answer.body : JSON.stringify(answer.body),
      { status: answer.status ?? 200 },
    );
  });
  const run = vi.fn(async (command: string, args: ReadonlyArray<string>, _env: NodeJS.ProcessEnv) =>
    input.run ? input.run(command, args) : ({ ok: true, stdout: "" } as CommandOutput),
  );
  const io: HarnessLimitsIo = {
    fetch,
    readText: async (path) => input.files?.[path] ?? null,
    run,
    now: () => T0,
  };
  return { io, fetch, run };
}

const failed = (code: number, stderr = ""): CommandOutput => ({
  ok: false,
  code,
  stdout: "",
  stderr,
  timedOut: false,
  missing: false,
});

describe("Antigravity", () => {
  const usage = {
    status: "SUCCESS",
    command: {
      name: "usage",
      data: {
        groups: [
          { name: "Gemini", buckets: [{ id: "g5", window: "5h", remaining_fraction: 0.6 }] },
        ],
      },
    },
  };

  it("runs `agy usage --json` with the chats' agy and environment", async () => {
    const { io, run } = fakeIo({ run: () => ({ ok: true, stdout: JSON.stringify(usage) }) });
    const read = makeAntigravityLimitsReader({
      apiKey: false,
      launch: async () => ({ path: "/opt/agy", env: { AGY_ACP_FORCE_FILE_STORAGE: "1" } }),
      io,
    });
    await expect(read()).resolves.toMatchObject({
      ok: true,
      windows: [{ id: "g5", usedPercent: 40 }],
    });
    expect(run).toHaveBeenCalledWith("/opt/agy", ["usage", "--json"], {
      AGY_ACP_FORCE_FILE_STORAGE: "1",
    });
  });

  it("says why there are no numbers", async () => {
    const launch = async () => ({ path: "/opt/agy", env: {} });
    const old = fakeIo({ run: () => failed(2, "error: unexpected argument 'usage' found") });
    await expect(
      makeAntigravityLimitsReader({ apiKey: false, launch, io: old.io })(),
    ).resolves.toEqual({
      ok: false,
      unavailable: "update",
    });
    const signedOut = fakeIo({ run: () => failed(1, "Please sign in first") });
    await expect(
      makeAntigravityLimitsReader({ apiKey: false, launch, io: signedOut.io })(),
    ).resolves.toEqual({ ok: false, problem: "expired" });
    const key = fakeIo({});
    await expect(
      makeAntigravityLimitsReader({ apiKey: true, launch, io: key.io })(),
    ).resolves.toEqual({
      ok: false,
      unavailable: "apiKey",
    });
    expect(key.run).not.toHaveBeenCalled();
  });
});

describe("Gemini CLI", () => {
  const files = {
    "/g/oauth_creds.json": JSON.stringify({
      access_token: "ya29.SECRET",
      expiry_date: T0 + 600_000,
    }),
  };

  it("asks loadCodeAssist, then retrieveUserQuota for that project", async () => {
    const { io, fetch } = fakeIo({
      files,
      responses: {
        [`${CODE_ASSIST_URL}:loadCodeAssist`]: {
          body: { cloudaicompanionProject: "p1", currentTier: { name: "Standard" } },
        },
        [`${CODE_ASSIST_URL}:retrieveUserQuota`]: {
          body: { buckets: [{ modelId: "gemini-2.5-pro", remainingFraction: 0.5 }] },
        },
      },
    });
    const result = await makeGeminiLimitsReader({
      configDir: "/g",
      authType: async () => "oauth-personal",
      io,
    })();
    expect(result).toMatchObject({ ok: true, plan: "Standard", windows: [{ usedPercent: 50 }] });
    expect(JSON.stringify(result)).not.toContain("SECRET");
    const quotaCall = fetch.mock.calls[1]!;
    expect(quotaCall[1].body).toBe(JSON.stringify({ project: "p1" }));
    expect(quotaCall[1].redirect).toBe("error");
  });

  it("doesn't send an expired token, and reads a 403 as 'no limits for this account'", async () => {
    const expired = fakeIo({
      files: { "/g/oauth_creds.json": JSON.stringify({ access_token: "t", expiry_date: T0 - 1 }) },
    });
    await expect(
      makeGeminiLimitsReader({
        configDir: "/g",
        authType: async () => undefined,
        io: expired.io,
      })(),
    ).resolves.toEqual({ ok: false, problem: "expired" });
    expect(expired.fetch).not.toHaveBeenCalled();

    const personal = fakeIo({
      files,
      responses: { [`${CODE_ASSIST_URL}:loadCodeAssist`]: { status: 403, body: {} } },
    });
    await expect(
      makeGeminiLimitsReader({
        configDir: "/g",
        authType: async () => "oauth-personal",
        io: personal.io,
      })(),
    ).resolves.toEqual({ ok: false, unavailable: "unsupported" });

    const key = fakeIo({ files });
    await expect(
      makeGeminiLimitsReader({
        configDir: "/g",
        authType: async () => "gemini-api-key",
        io: key.io,
      })(),
    ).resolves.toEqual({ ok: false, unavailable: "apiKey" });
  });
});

describe("Cursor", () => {
  const env = { XDG_CONFIG_HOME: "/cfg" };
  const token = jwt({ sub: "auth0|user_9", exp: (T0 + 3_600_000) / 1000 });

  it("sends cursor-agent's token as cursor.com's session cookie", async () => {
    const { io, fetch } = fakeIo({
      files: { [cursorAgentAuthFile(env)]: JSON.stringify({ accessToken: token }) },
      responses: {
        [CURSOR_USAGE_URL]: {
          body: { membershipType: "pro", individualUsage: { plan: { totalPercentUsed: 12 } } },
        },
      },
    });
    const result = await makeCursorLimitsReader({ env, io })();
    expect(result).toMatchObject({ ok: true, plan: "Pro", windows: [{ usedPercent: 12 }] });
    const headers = fetch.mock.calls[0]![1].headers as Record<string, string>;
    expect(headers.Cookie).toBe(
      `WorkosCursorSessionToken=${encodeURIComponent(`user_9::${token}`)}`,
    );
    expect(cursorAgentAuthFile(env)).toBe("/cfg/cursor/auth.json");
  });

  it("has nothing to read without cursor-agent's file, and maps a refusal", async () => {
    await expect(makeCursorLimitsReader({ env, io: fakeIo({}).io })()).resolves.toEqual({
      ok: false,
      unavailable: "unsupported",
    });
    const refused = fakeIo({
      files: { [cursorAgentAuthFile(env)]: JSON.stringify({ accessToken: token }) },
      responses: { [CURSOR_USAGE_URL]: { status: 401, body: {} } },
    });
    await expect(makeCursorLimitsReader({ env, io: refused.io })()).resolves.toEqual({
      ok: false,
      problem: "rejected",
    });
  });
});

describe("Grok", () => {
  const auth = JSON.stringify({
    "https://auth.x.ai::c": {
      key: "xai-SECRET",
      expires_at: "2026-12-15T00:00:00Z",
      email: "me@x.ai",
    },
  });

  it("reads credits and the plan name with the CLI's sign-in", async () => {
    const { io, fetch } = fakeIo({
      files: { "/h/.grok/auth.json": auth },
      responses: {
        [GROK_BILLING_URL]: { body: { config: { creditUsagePercent: 80 } } },
        [GROK_SETTINGS_URL]: { body: { subscription_tier_display: "SuperGrok" } },
      },
    });
    const result = await makeGrokLimitsReader({
      authFile: "/h/.grok/auth.json",
      apiKey: false,
      io,
    })();
    expect(result).toMatchObject({
      ok: true,
      plan: "SuperGrok",
      account: "me@x.ai",
      windows: [{ id: "credits", usedPercent: 80 }],
    });
    expect(JSON.stringify(result)).not.toContain("SECRET");
    expect((fetch.mock.calls[0]![1].headers as Record<string, string>).Authorization).toBe(
      "Bearer xai-SECRET",
    );
  });

  it("an xAI API key has no plan to read", async () => {
    const { io, fetch } = fakeIo({ files: { "/a": auth } });
    await expect(makeGrokLimitsReader({ authFile: "/a", apiKey: true, io })()).resolves.toEqual({
      ok: false,
      unavailable: "apiKey",
    });
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("Hermes", () => {
  it("runs `hermes usage --json`; exit 1 means its provider has no usage endpoint", async () => {
    const ok = fakeIo({
      run: () => ({
        ok: true,
        stdout: JSON.stringify({ plan: "Plus", windows: [{ label: "5h", used_percent: 10 }] }),
      }),
    });
    await expect(
      makeHermesLimitsReader({ binaryPath: "hermes", env: {}, io: ok.io })(),
    ).resolves.toMatchObject({
      ok: true,
      plan: "Plus",
    });
    expect(ok.run).toHaveBeenCalledWith("hermes", ["usage", "--json"], {});
    const none = fakeIo({ run: () => failed(1) });
    await expect(
      makeHermesLimitsReader({ binaryPath: "hermes", env: {}, io: none.io })(),
    ).resolves.toEqual({
      ok: false,
      unavailable: "unsupported",
    });
  });
});

describe("custom harness hook", () => {
  const resolveExecutable = async (command: string) => `/usr/bin/${command}`;

  it("runs the command with the harness's environment", async () => {
    const { io, run } = fakeIo({
      run: () => ({ ok: true, stdout: '{"windows":[{"label":"Weekly","usedPercent":5}]}' }),
    });
    const env = { KIMI_API_KEY: "k" };
    const read = makeCustomHarnessLimitsReader({
      command: ["kimi", "usage", "--json"],
      url: "",
      env,
      resolveExecutable,
      io,
    });
    await expect(read()).resolves.toMatchObject({ ok: true, windows: [{ label: "Weekly" }] });
    expect(run).toHaveBeenCalledWith("/usr/bin/kimi", ["usage", "--json"], env);
  });

  it("GETs the URL with UNO_LIMITS_TOKEN as a bearer", async () => {
    const { io, fetch } = fakeIo({
      responses: {
        "https://q.example/usage": { body: { windows: [{ label: "Daily", usedPercent: 1 }] } },
      },
    });
    const read = makeCustomHarnessLimitsReader({
      command: [],
      url: "https://q.example/usage",
      env: { UNO_LIMITS_TOKEN: "tok" },
      resolveExecutable,
      io,
    });
    await expect(read()).resolves.toMatchObject({ ok: true });
    expect(fetch.mock.calls[0]![1]).toMatchObject({
      method: "GET",
      redirect: "error",
      headers: { Authorization: "Bearer tok" },
    });
  });

  it("without a hook: 'noHook'; bad output: 'unexpected'", async () => {
    const none = makeCustomHarnessLimitsReader({
      command: [],
      url: "",
      env: {},
      resolveExecutable,
      io: fakeIo({}).io,
    });
    await expect(none()).resolves.toEqual({ ok: false, unavailable: "noHook" });
    const garbage = makeCustomHarnessLimitsReader({
      command: ["x"],
      url: "",
      env: {},
      resolveExecutable,
      io: fakeIo({ run: () => ({ ok: true, stdout: "hello" }) }).io,
    });
    await expect(garbage()).resolves.toEqual({ ok: false, problem: "unexpected" });
  });
});

// ------------------------------------------------------------------ rows --

function snapshot(
  overrides: Partial<ServerProvider> & Pick<ServerProvider, "driver">,
): ServerProvider {
  return {
    instanceId: overrides.driver,
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-08T17:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    ...overrides,
  } as ServerProvider;
}

describe("harness rows", () => {
  it("lists signed-in harnesses only, never Claude, Codex or Uno", () => {
    expect(listsHarnessLimits(snapshot({ driver: "cursor" } as never))).toBe(true);
    expect(
      listsHarnessLimits(
        snapshot({ driver: "gemini", auth: { status: "unauthenticated" } } as never),
      ),
    ).toBe(false);
    expect(listsHarnessLimits(snapshot({ driver: "grok", installed: false } as never))).toBe(false);
    expect(listsHarnessLimits(snapshot({ driver: "claudeAgent" } as never))).toBe(false);
    expect(listsHarnessLimits(snapshot({ driver: "codex" } as never))).toBe(false);
    expect(listsHarnessLimits(snapshot({ driver: "uno" } as never))).toBe(false);
    // A custom harness has no sign-in Uno Work sees: installed and on is enough.
    expect(
      listsHarnessLimits(snapshot({ driver: "acp", auth: { status: "unknown" } } as never)),
    ).toBe(true);
  });

  it("reads each harness at most every 5 minutes and keeps old numbers on a failure", async () => {
    let now = T0;
    const rows = openHarnessLimits({ now: () => now });
    const results = [
      {
        ok: true as const,
        windows: [{ id: "w", kind: "weekly" as const, label: "Weekly", usedPercent: 30 }],
        plan: "Pro",
      },
      { ok: false as const, problem: "unreachable" as const },
    ];
    const reader: HarnessLimitsReader = vi.fn(async () => results.shift()!);
    const candidates = [
      {
        snapshot: snapshot({
          driver: "cursor",
          displayName: "Cursor",
          auth: { status: "authenticated", email: "c@x" },
        } as never),
        readLimits: reader,
      },
      { snapshot: snapshot({ driver: "opencode", displayName: "OpenCode" } as never) },
    ];

    const first = await rows.read(candidates);
    expect(first.map((row) => row.name)).toEqual(["Cursor", "OpenCode"]);
    expect(first[0]).toMatchObject({ plan: "Pro", account: "c@x", windows: [{ usedPercent: 30 }] });
    expect(first[1]).toMatchObject({ windows: [], unavailable: "unsupported" });

    await rows.read(candidates);
    expect(reader).toHaveBeenCalledTimes(1);

    now += PLAN_LIMITS_MAX_AGE_MS;
    const later = await rows.read(candidates);
    expect(reader).toHaveBeenCalledTimes(2);
    expect(later[0]).toMatchObject({
      stale: true,
      problem: "unreachable",
      windows: [{ usedPercent: 30 }],
      checkedAt: new Date(T0).toISOString(),
    });
  });

  it("signInsOnly lists rows without reading", async () => {
    const rows = openHarnessLimits({ now: () => T0 });
    const reader = vi.fn(async () => ({ ok: true as const, windows: [] }));
    const result = await rows.read(
      [
        {
          snapshot: snapshot({ driver: "grok", displayName: "Grok" } as never),
          readLimits: reader,
        },
      ],
      { signInsOnly: true },
    );
    expect(result).toEqual([{ instanceId: "grok", driver: "grok", name: "Grok", windows: [] }]);
    expect(reader).not.toHaveBeenCalled();
  });

  it("reads again at once when the harness's settings change (a new reader)", async () => {
    const rows = openHarnessLimits({ now: () => T0 });
    const first = vi.fn(async () => ({ ok: false as const, unavailable: "noHook" as const }));
    const second = vi.fn(async () => ({
      ok: true as const,
      windows: [{ id: "d", kind: "other" as const, label: "Daily", usedPercent: 3 }],
    }));
    const snap = snapshot({
      driver: "acp",
      instanceId: "harness-kimi",
      displayName: "Kimi",
    } as never);
    await rows.read([{ snapshot: snap, readLimits: first }]);
    const after = await rows.read([{ snapshot: snap, readLimits: second }]);
    expect(after[0]).toMatchObject({ windows: [{ label: "Daily" }] });
    expect(after[0]?.unavailable).toBeUndefined();
  });
});
