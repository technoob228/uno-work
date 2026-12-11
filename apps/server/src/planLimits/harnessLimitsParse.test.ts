import { describe, expect, it } from "vitest";

import {
  cursorPlanLabel,
  isoTime,
  jwtClaims,
  parseAntigravityUsage,
  parseCursorAgentAuth,
  parseCursorUsageSummary,
  parseGeminiLoadCodeAssist,
  parseGeminiQuota,
  parseGrokAuth,
  parseGrokBilling,
  parseGrokPlan,
  parseLimitsJson,
  readLimitsWindow,
} from "./harnessLimitsParse.ts";

const jwt = (payload: object) =>
  `h.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.s`;

describe("parseLimitsJson (custom hook, Hermes)", () => {
  it("reads the simple shape with every way of saying how much is used", () => {
    const parsed = parseLimitsJson(
      JSON.stringify({
        plan: "Team",
        account: "me@example.com",
        windows: [
          { label: "5-hour", usedPercent: 42, resetsAt: "2026-12-08T20:00:00Z" },
          { label: "Weekly", remainingPercent: 75 },
          { label: "Monthly credits", used: 30, limit: 120 },
          { label: "Daily", remainingFraction: 0.9, windowMinutes: 1440 },
        ],
      }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.data.plan).toBe("Team");
    expect(parsed.data.account).toBe("me@example.com");
    expect(parsed.data.windows.map((w) => [w.label, w.kind, Math.round(w.usedPercent)])).toEqual([
      ["5-hour", "session", 42],
      ["Weekly", "weekly", 25],
      ["Monthly credits", "monthly", 25],
      ["Daily", "other", 10],
    ]);
    expect(parsed.data.windows[0]).toMatchObject({
      resetsAt: "2026-12-08T20:00:00.000Z",
      windowDurationMins: 300,
    });
  });

  it("reads upstream T3 Code's HTTP quota format", () => {
    const parsed = parseLimitsJson(
      JSON.stringify({
        version: 1,
        accounts: [
          {
            id: "a",
            label: "kimi@work",
            windows: [{ id: "w", kind: "weekly", label: "Weekly", usedPercent: 12 }],
          },
        ],
      }),
    );
    expect(parsed).toMatchObject({
      ok: true,
      data: { account: "kimi@work", windows: [{ id: "w", kind: "weekly", usedPercent: 12 }] },
    });
  });

  it("scopes windows by account when a hook reports several", () => {
    const parsed = parseLimitsJson(
      JSON.stringify({
        version: 1,
        accounts: [
          { label: "Personal", windows: [{ label: "Weekly", usedPercent: 10 }] },
          { label: "Work", windows: [{ label: "Weekly", usedPercent: 90 }] },
        ],
      }),
    );
    expect(parsed.ok && parsed.data.windows.map((w) => w.scope)).toEqual(["Personal", "Work"]);
  });

  it("reads `hermes usage --json`", () => {
    const parsed = parseLimitsJson(
      JSON.stringify({
        provider: "openai-codex",
        source: "chatgpt",
        title: "Codex",
        plan: "Plus",
        fetched_at: "2026-12-08T10:00:00+00:00",
        windows: [
          { label: "5h", used_percent: 61.5, resets_at: "2026-12-08T12:00:00+00:00", detail: null },
          { label: "Weekly", used_percent: 20, resets_at: null, detail: null },
        ],
        details: [],
        unavailable_reason: null,
      }),
    );
    expect(parsed.ok && parsed.data.plan).toBe("Plus");
    expect(parsed.ok && parsed.data.windows.map((w) => [w.kind, w.usedPercent])).toEqual([
      ["session", 61.5],
      ["weekly", 20],
    ]);
  });

  it("tells 'nothing to show' from 'unreadable'", () => {
    expect(parseLimitsJson('{"windows": []}')).toEqual({ ok: true, data: { windows: [] } });
    expect(parseLimitsJson('{"windows": [], "unavailable_reason": "no endpoint"}')).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(parseLimitsJson("not json")).toEqual({ ok: false, reason: "unreadable" });
    expect(parseLimitsJson('{"hello": 1}')).toEqual({ ok: false, reason: "unreadable" });
  });

  it("clamps numbers and strips control characters from a hook's text", () => {
    const window = readLimitsWindow({ label: "We‮ekly\u0007", usedPercent: 140 }, 0);
    expect(window).toMatchObject({ label: "Weekly", usedPercent: 100, kind: "weekly" });
    expect(readLimitsWindow({ label: "x" }, 0)).toBeNull();
    expect(readLimitsWindow({ usedPercent: 3 }, 0)).toBeNull();
  });
});

describe("isoTime", () => {
  it("takes ISO, epoch seconds and ms; the epoch itself is 'not started'", () => {
    expect(isoTime("2026-12-08T10:00:00Z")).toBe("2026-12-08T10:00:00.000Z");
    expect(isoTime(1_796_000_000)).toBe(new Date(1_796_000_000_000).toISOString());
    expect(isoTime(1_796_000_000_000)).toBe(new Date(1_796_000_000_000).toISOString());
    expect(isoTime("1970-01-01T00:00:00Z")).toBeUndefined();
    expect(isoTime(null)).toBeUndefined();
  });
});

describe("parseAntigravityUsage", () => {
  it("maps groups and 5h/weekly buckets, skipping untouched resets", () => {
    const data = parseAntigravityUsage(
      JSON.stringify({
        status: "SUCCESS",
        command: {
          name: "usage",
          data: {
            groups: [
              {
                name: "Gemini",
                buckets: [
                  {
                    id: "g5",
                    window: "5h",
                    remaining_fraction: 0.25,
                    reset_time: "2026-12-08T21:00:00Z",
                  },
                  {
                    id: "gw",
                    window: "weekly",
                    remaining_fraction: 1,
                    reset_time: "1970-01-01T00:00:00Z",
                  },
                ],
              },
              {
                name: "Claude/GPT",
                buckets: [{ id: "c5", window: "5h", remaining_fraction: 0.5 }],
              },
            ],
          },
        },
      }),
    );
    expect(data?.windows).toEqual([
      {
        id: "g5",
        kind: "session",
        label: "Gemini · 5-hour",
        usedPercent: 75,
        resetsAt: "2026-12-08T21:00:00.000Z",
        windowDurationMins: 300,
      },
      {
        id: "gw",
        kind: "weekly",
        label: "Gemini · Weekly",
        usedPercent: 0,
        windowDurationMins: 10080,
      },
      {
        id: "c5",
        kind: "session",
        label: "Claude/GPT · 5-hour",
        usedPercent: 50,
        windowDurationMins: 300,
      },
    ]);
  });

  it("returns null for a failure or another command", () => {
    expect(parseAntigravityUsage('{"status":"ERROR"}')).toBeNull();
    expect(parseAntigravityUsage("Please sign in")).toBeNull();
  });
});

describe("Gemini CLI quota", () => {
  it("reads the project and tier from loadCodeAssist", () => {
    expect(
      parseGeminiLoadCodeAssist({
        cloudaicompanionProject: "proj-1",
        currentTier: { id: "free-tier", name: "Gemini Code Assist for individuals" },
        paidTier: { id: "standard-tier", name: "Standard" },
      }),
    ).toEqual({ project: "proj-1", plan: "Standard" });
    expect(parseGeminiLoadCodeAssist({ cloudaicompanionProject: { id: "p2" } })).toEqual({
      project: "p2",
    });
  });

  it("keeps the fullest token type per model as a daily window", () => {
    const windows = parseGeminiQuota({
      buckets: [
        {
          modelId: "gemini-2.5-pro",
          remainingFraction: 0.8,
          resetTime: "2026-12-09T00:00:00Z",
          tokenType: "REQUESTS",
        },
        {
          modelId: "gemini-2.5-pro",
          remainingFraction: 0.4,
          resetTime: "2026-12-09T00:00:00Z",
          tokenType: "TOKENS",
        },
        { modelId: "gemini-2.5-flash", remainingFraction: 1 },
      ],
    });
    expect(windows?.map((w) => [w.label, Math.round(w.usedPercent)])).toEqual([
      ["Daily · gemini-2.5-pro", 60],
      ["Daily · gemini-2.5-flash", 0],
    ]);
    expect(parseGeminiQuota({})).toBeNull();
  });
});

describe("Cursor", () => {
  it("reads the plan's share of the billing cycle and on-demand spend", () => {
    expect(
      parseCursorUsageSummary({
        billingCycleStart: "2026-12-01T00:00:00Z",
        billingCycleEnd: "2027-01-01T00:00:00Z",
        membershipType: "pro",
        individualUsage: {
          plan: { enabled: true, used: 1500, limit: 5000, totalPercentUsed: 30 },
          onDemand: { used: 250, limit: 1000 },
        },
      }),
    ).toEqual({
      plan: "Pro",
      windows: [
        {
          id: "billing_cycle",
          kind: "monthly",
          label: "Monthly",
          usedPercent: 30,
          resetsAt: "2027-01-01T00:00:00.000Z",
        },
        {
          id: "on_demand",
          kind: "other",
          label: "On-demand spend",
          usedPercent: 25,
          resetsAt: "2027-01-01T00:00:00.000Z",
        },
      ],
    });
  });

  it("falls back to used/limit and names unified plans", () => {
    expect(
      parseCursorUsageSummary({ individualUsage: { plan: { used: 10, limit: 40 } } })?.windows[0]
        ?.usedPercent,
    ).toBe(25);
    expect(cursorPlanLabel("unified_ultra")).toBe("Ultra");
    expect(cursorPlanLabel("pro_plus")).toBe("Pro Plus");
    expect(parseCursorUsageSummary({})).toBeNull();
  });

  it("reads cursor-agent's token and whose it is", () => {
    const token = jwt({ sub: "auth0|user_123", exp: 1_800_000_000 });
    expect(parseCursorAgentAuth(JSON.stringify({ accessToken: token }))).toEqual({
      accessToken: token,
      userId: "user_123",
      expiresAt: 1_800_000_000_000,
    });
    expect(parseCursorAgentAuth(JSON.stringify({ accessToken: "not-a-jwt" }))).toBeNull();
    expect(parseCursorAgentAuth(null)).toBeNull();
    expect(jwtClaims("a.b")).toBeNull();
  });
});

describe("Grok", () => {
  it("reads the period's credit use; a week-long period is weekly", () => {
    expect(
      parseGrokBilling({
        config: {
          creditUsagePercent: 37.5,
          currentPeriod: { start: "2026-12-07T00:00:00Z", end: "2026-12-14T00:00:00Z" },
        },
      }),
    ).toEqual([
      {
        id: "credits",
        kind: "weekly",
        label: "Weekly",
        usedPercent: 37.5,
        resetsAt: "2026-12-14T00:00:00.000Z",
        windowDurationMins: 10080,
      },
    ]);
  });

  it("falls back to on-demand used / cap, and is empty at a period's start", () => {
    expect(
      parseGrokBilling({ config: { onDemandUsed: { val: 5 }, onDemandCap: { val: 20 } } })?.[0]
        ?.usedPercent,
    ).toBe(25);
    expect(parseGrokBilling({ config: {} })).toEqual([]);
    expect(parseGrokBilling("x")).toBeNull();
  });

  it("reads the plan and the sign-in", () => {
    expect(parseGrokPlan({ subscription_tier_display: "SuperGrok Heavy" })).toBe("SuperGrok Heavy");
    expect(
      parseGrokAuth(
        JSON.stringify({
          "https://auth.x.ai::client": {
            key: "xai-token",
            expires_at: "2026-12-15T00:00:00Z",
            email: "me@x.ai",
          },
        }),
      ),
    ).toEqual({
      key: "xai-token",
      email: "me@x.ai",
      expiresAt: Date.parse("2026-12-15T00:00:00Z"),
    });
    expect(parseGrokAuth("{}")).toBeNull();
  });
});
