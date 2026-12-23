import { describe, expect, it, vi } from "vitest";

import {
  AI_SOURCE_DEFAULT_MODELS,
  classifyAISourceRail,
  createAISourcesClient,
  createDemoAISourcesStore,
  DEFAULT_ROUTING_POLICY,
  describeTokenVmStatus,
  effectiveSourceStatus,
  findSourceHostComputer,
  formatCooldownRemaining,
  groupSourcesByProvider,
  normalizeAISourcesSnapshot,
  orderSourcesForList,
  partitionSourcesByRail,
  matchPlanForSource,
  planLimitsProviderOf,
  planUsedPercent,
  selectSourcesForRole,
  sourceHostKind,
  sourcePlaceLine,
  sourceRowTitle,
  sourceStateWords,
  validateCreateAISourceInput,
} from "./aiSourcesClient";
import type { AISource, ConnectedComputer } from "./types";

const BASE_TIME = Date.parse("2026-12-10T14:00:00Z");

function makeSource(overrides: Partial<AISource>): AISource {
  return {
    id: "aisrc_1",
    label: "Test source",
    provider: "anthropic",
    kind: "api_key",
    account_tag: "personal",
    priority: 10,
    enabled: true,
    roles: ["coder", "deep"],
    default_model: "claude-opus-5.5",
    base_url: "",
    harness_host_box_id: null,
    status: "ready",
    cooldown_until: null,
    last_error: "",
    created_at: "2026-12-10T10:00:00Z",
    updated_at: "2026-12-10T10:00:00Z",
    ...overrides,
  };
}

describe("AI Sources routing policy & multi-account spillover", () => {
  it("groups multi-accounts of the same provider sorted by priority", () => {
    const sources: AISource[] = [
      makeSource({ id: "a2", provider: "anthropic", account_tag: "personal", priority: 20 }),
      makeSource({ id: "a1", provider: "anthropic", account_tag: "work", priority: 10 }),
      makeSource({ id: "g1", provider: "gemini", account_tag: "personal", priority: 10 }),
    ];

    const groups = groupSourcesByProvider(sources);
    expect(groups.map((g) => g.provider)).toEqual(["gemini", "anthropic"]);
    expect(groups[0]!.hasMultiAccount).toBe(false);
    expect(groups[1]!.hasMultiAccount).toBe(true);
    expect(groups[1]!.sources.map((s) => s.id)).toEqual(["a1", "a2"]);
  });

  it("spills over to next account/provider during cooldown and recovers after expiry", () => {
    const work = makeSource({
      id: "anth_work",
      provider: "anthropic",
      account_tag: "work",
      priority: 10,
      status: "cooldown",
      cooldown_until: new Date(BASE_TIME + 5 * 60_000).toISOString(),
    });
    const personal = makeSource({
      id: "anth_personal",
      provider: "anthropic",
      account_tag: "personal",
      priority: 20,
      status: "ready",
    });
    const openai = makeSource({
      id: "openai_work",
      provider: "openai",
      account_tag: "work",
      priority: 10,
      status: "ready",
    });

    // During cooldown: personal anthropic wins as primary, openai is spillover backup.
    const duringCooldown = selectSourcesForRole(
      [work, personal, openai],
      DEFAULT_ROUTING_POLICY,
      "coder",
      BASE_TIME,
    );
    expect(duringCooldown.primary?.id).toBe("anth_personal");
    expect(duringCooldown.spillover?.id).toBe("openai_work");
    expect(duringCooldown.coolingDown.map((s) => s.id)).toEqual(["anth_work"]);

    // After cooldown expires: work anthropic (priority 10) automatically becomes primary again.
    const afterCooldown = selectSourcesForRole(
      [work, personal, openai],
      DEFAULT_ROUTING_POLICY,
      "coder",
      BASE_TIME + 6 * 60_000,
    );
    expect(effectiveSourceStatus(work, BASE_TIME + 6 * 60_000)).toBe("ready");
    expect(afterCooldown.primary?.id).toBe("anth_work");
    expect(afterCooldown.spillover?.id).toBe("anth_personal");
  });

  it("respects fallback: false by restricting selection to prefer_providers", () => {
    const customOnly = makeSource({
      id: "custom_vllm",
      provider: "custom",
      roles: ["voice"],
      priority: 1,
    });
    const strictPolicy = {
      ...DEFAULT_ROUTING_POLICY,
      voice: { ...DEFAULT_ROUTING_POLICY.voice, fallback: false },
    };

    expect(selectSourcesForRole([customOnly], strictPolicy, "voice", BASE_TIME).primary).toBeNull();
    expect(
      selectSourcesForRole([customOnly], DEFAULT_ROUTING_POLICY, "voice", BASE_TIME).primary?.id,
    ).toBe("custom_vllm");
  });

  it("formats live cooldown countdown timers cleanly", () => {
    expect(formatCooldownRemaining(null, BASE_TIME)).toBeNull();
    expect(
      formatCooldownRemaining(new Date(BASE_TIME - 1_000).toISOString(), BASE_TIME),
    ).toBeNull();
    expect(formatCooldownRemaining(new Date(BASE_TIME + 45_000).toISOString(), BASE_TIME)).toBe(
      "45s",
    );
    expect(formatCooldownRemaining(new Date(BASE_TIME + 125_000).toISOString(), BASE_TIME)).toBe(
      "2m 05s",
    );
    expect(formatCooldownRemaining(new Date(BASE_TIME + 3_900_000).toISOString(), BASE_TIME)).toBe(
      "1h 5m",
    );
  });

  it("validates API-key and Harness-host creation inputs", () => {
    expect(
      validateCreateAISourceInput({
        label: "Gemini",
        provider: "gemini",
        kind: "api_key",
        account_tag: "personal",
        priority: 10,
        roles: ["voice"],
        default_model: "gemini-3-flash",
      }),
    ).toContain("API key");

    expect(
      validateCreateAISourceInput({
        label: "Claude Harness",
        provider: "anthropic",
        kind: "harness_host",
        account_tag: "work",
        priority: 10,
        roles: ["coder"],
        default_model: "claude-opus-5.5",
      }),
    ).toContain("computer");

    expect(
      validateCreateAISourceInput({
        label: "Claude Harness",
        provider: "anthropic",
        kind: "harness_host",
        account_tag: "work",
        priority: 10,
        roles: ["coder"],
        default_model: "claude-opus-5.5",
        harness_host_box_id: 101,
      }),
    ).toBeNull();

    // Antigravity picks its own model: a plan may leave it empty, a key can't.
    const antigravity = {
      label: "Antigravity · Personal",
      provider: "gemini",
      account_tag: "personal",
      priority: 10,
      roles: ["coder"],
      default_model: "",
    } as const;
    expect(
      validateCreateAISourceInput({ ...antigravity, kind: "harness_host", computer_id: "env-mac" }),
    ).toBeNull();
    expect(
      validateCreateAISourceInput({ ...antigravity, kind: "api_key", api_key: "k" }),
    ).toContain("default model");
  });
});

describe("aiSourcesClient (demo & live HTTP contract)", () => {
  it("never returns raw API keys on GET and supports quota cooldown reporting in demo store", async () => {
    const store = createDemoAISourcesStore();
    const created = await store.createSource({
      label: "OpenAI · личный",
      provider: "openai",
      kind: "api_key",
      account_tag: "personal",
      priority: 15,
      roles: ["coder"],
      default_model: "gpt-5.3-codex",
      api_key: "sk-live-super-secret-9988",
    });

    expect(created.secret_hint).toBe("...9988");
    expect("api_key" in created).toBe(false);

    const cooled = await store.reportQuota(created.id, {
      cooldown_seconds: 300,
      reason: "429 test",
    });
    expect(cooled.status).toBe("cooldown");
    expect(cooled.cooldown_until).toBeTruthy();
  });

  it("calls /api/v1/ai/sources and /api/v1/ai/sources/policy over HTTP", async () => {
    const calls: Array<{ url: string; method: string }> = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, method: init?.method ?? "GET" });
      if (url.endsWith("/api/v1/ai/sources")) {
        return new Response(JSON.stringify({ sources: [], policy: DEFAULT_ROUTING_POLICY }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/api/v1/ai/sources/policy")) {
        return new Response(JSON.stringify(DEFAULT_ROUTING_POLICY), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("Not found", { status: 404 });
    }) as unknown as typeof fetch;

    const client = createAISourcesClient({
      baseUrl: "https://console.uno.place",
      fetchImpl,
      useAccountRequest: false,
      fallbackToDemo: false,
    });

    const snapshot = await client.getSnapshot();
    expect(client.getMode()).toBe("live");
    expect(snapshot.policy.voice.prefer_providers).toEqual(["gemini", "openrouter"]);

    await client.updatePolicy(DEFAULT_ROUTING_POLICY);
    expect(calls).toEqual([
      { url: "https://console.uno.place/api/v1/ai/sources", method: "GET" },
      { url: "https://console.uno.place/api/v1/ai/sources/policy", method: "PUT" },
    ]);
  });
});

describe("normalizeAISourcesSnapshot", () => {
  it("keeps a live first-visit answer empty instead of inventing accounts", () => {
    const fromGo = normalizeAISourcesSnapshot({
      sources: null as unknown as [],
      policy: { voice: DEFAULT_ROUTING_POLICY.voice } as unknown as typeof DEFAULT_ROUTING_POLICY,
    });
    expect(fromGo.sources).toEqual([]);
    expect(fromGo.policy.voice).toEqual(DEFAULT_ROUTING_POLICY.voice);
    expect(fromGo.policy.deep).toEqual(DEFAULT_ROUTING_POLICY.deep);
    expect(normalizeAISourcesSnapshot(null).sources).toEqual([]);
  });

  it("with no account to ask says sign in, never shows made-up accounts", async () => {
    const client = createAISourcesClient({
      baseUrl: null,
      useAccountRequest: false,
      fallbackToDemo: false,
    });
    await expect(client.getSnapshot()).rejects.toThrow("Sign in to your Uno account");
    expect(client.getMode()).toBe("live");
  });

  it("does not fall back to sample accounts when a live base URL fails", async () => {
    const client = createAISourcesClient({
      baseUrl: "https://console.example",
      useAccountRequest: false,
      fetchImpl: (async () =>
        new Response("not found", { status: 404 })) as unknown as typeof fetch,
    });
    await expect(client.getSnapshot()).rejects.toThrow("HTTP 404");
  });

  it("returns an empty live list as empty", async () => {
    const client = createAISourcesClient({
      baseUrl: "https://console.example",
      useAccountRequest: false,
      fetchImpl: (async () =>
        new Response(JSON.stringify({ sources: [], policy: DEFAULT_ROUTING_POLICY }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })) as unknown as typeof fetch,
    });
    const snapshot = await client.getSnapshot();
    expect(client.getMode()).toBe("live");
    expect(snapshot.sources).toEqual([]);
  });
});

describe("two rails: API & Uno AI vs personal subscription", () => {
  it("classifies API keys, gateway sign-ins and Uno AI as the API rail", () => {
    expect(classifyAISourceRail({ kind: "api_key", provider: "openai" })).toBe("api");
    expect(classifyAISourceRail({ kind: "oauth_gateway", provider: "gemini" })).toBe("api");
    expect(classifyAISourceRail({ kind: "api_key", provider: "uno" })).toBe("api");
    expect(classifyAISourceRail({ kind: "harness_host", provider: "uno" })).toBe("api");
    expect(classifyAISourceRail({ kind: "harness_host", provider: "anthropic" })).toBe(
      "subscription",
    );
  });

  it("partitions by rail keeping provider order and multi-account priority", () => {
    const sources: AISource[] = [
      makeSource({ id: "a_personal", kind: "harness_host", priority: 20 }),
      makeSource({ id: "or", provider: "openrouter", kind: "api_key", priority: 50 }),
      makeSource({ id: "a_work", kind: "harness_host", priority: 10 }),
      makeSource({ id: "g", provider: "gemini", kind: "oauth_gateway", priority: 10 }),
      makeSource({ id: "a_key", provider: "anthropic", kind: "api_key", priority: 30 }),
    ];
    const byRail = partitionSourcesByRail(sources);
    expect(byRail.api.map((s) => s.id)).toEqual(["g", "a_key", "or"]);
    expect(byRail.subscription.map((s) => s.id)).toEqual(["a_work", "a_personal"]);
    expect(partitionSourcesByRail([])).toEqual({ api: [], subscription: [] });
  });

  it("splits the demo sources across both rails", async () => {
    const snapshot = await createDemoAISourcesStore().getSnapshot();
    const byRail = partitionSourcesByRail(snapshot.sources);
    expect(byRail.api.map((s) => s.label)).toEqual([
      "Gemini · Personal Ultra",
      "OpenAI · Work API key",
      "OpenRouter · Shared backup",
    ]);
    expect(byRail.subscription.map((s) => s.label)).toEqual([
      "Claude · Work Max",
      "Claude · Personal Pro",
    ]);
  });
});

describe("describeTokenVmStatus", () => {
  const tokenVm = (overrides: Partial<AISource> = {}) =>
    makeSource({
      kind: "harness_host",
      harness_host_box_id: 101,
      computer_id: "harness-box",
      harness_host_label: "harness-box",
      ...overrides,
    });

  it("shows the host's own IP when the service knows it", () => {
    const source = tokenVm({
      dedicated_ip: " 203.0.113.10 ",
      sterile_mode: true,
      execution_sandbox_mode: "remote_cow",
      host_kind: "token_vm",
    });
    expect(describeTokenVmStatus(source, [], BASE_TIME)).toBe(
      "harness-box · Dedicated IP 203.0.113.10 · Sterile · Remote sandbox",
    );
  });

  it("says Dedicated IP when only the fact is known", () => {
    const source = tokenVm({ dedicated_ip: true, sterile_mode: true, host_kind: "token_vm" });
    expect(describeTokenVmStatus(source, [], BASE_TIME)).toBe(
      "harness-box · Dedicated IP · Sterile · Remote sandbox",
    );
  });

  it("falls back to calm defaults when the service sends no metadata", () => {
    expect(describeTokenVmStatus(tokenVm(), [], BASE_TIME)).toBe(
      "harness-box · Dedicated IP · Sterile · Remote sandbox",
    );
  });

  it("drops what the service says is not so", () => {
    const source = tokenVm({
      dedicated_ip: false,
      sterile_mode: false,
      execution_sandbox_mode: "local",
    });
    expect(sourceHostKind(source)).toBe("token_vm");
    expect(describeTokenVmStatus(source, [], BASE_TIME)).toBe("harness-box · Local");
  });

  it("treats a remote sandbox or sterile mode as a Token VM even without a box", () => {
    const source = makeSource({
      kind: "harness_host",
      computer_id: "vm-7",
      execution_sandbox_mode: "remote_cow",
    });
    expect(sourceHostKind(source)).toBe("token_vm");
    expect(describeTokenVmStatus(source, [], BASE_TIME)).toBe(
      "vm-7 · Dedicated IP · Sterile · Remote sandbox",
    );
  });

  it("names a Mac with its residential IP", () => {
    const explicit = makeSource({
      kind: "harness_host",
      computer_id: "macbook-pro",
      harness_host_label: "MacBook Pro",
      host_kind: "mac",
      execution_sandbox_mode: "local",
    });
    expect(describeTokenVmStatus(explicit, [], BASE_TIME)).toBe(
      "MacBook Pro · Residential IP · Local",
    );

    const byName = makeSource({ kind: "harness_host", computer_id: "example-macbook-air" });
    expect(sourceHostKind(byName)).toBe("mac");
    expect(describeTokenVmStatus(byName, [], BASE_TIME)).toBe(
      "example-macbook-air · Residential IP",
    );

    // `machine` is not a Mac.
    expect(sourceHostKind(makeSource({ kind: "harness_host", computer_id: "machine-1" }))).toBe(
      "other",
    );
  });

  it("reads the host kind from the matched computer", () => {
    const computers: ConnectedComputer[] = [
      {
        id: "env-mac",
        name: "Studio",
        kind: "mac",
        status: "online",
        protocol: null,
        serverVersion: null,
        detail: "",
        capabilities: [],
        environmentId: "env-mac",
        boxId: null,
        source: "daemon",
      },
      {
        id: "env-box",
        name: "token-vm",
        kind: "cloud_vm",
        status: "online",
        protocol: null,
        serverVersion: null,
        detail: "",
        capabilities: [],
        environmentId: "env-box",
        boxId: 77,
        source: "daemon",
      },
    ];
    const onMac = makeSource({ kind: "harness_host", computer_id: "env-mac" });
    expect(describeTokenVmStatus(onMac, computers, BASE_TIME)).toBe("Studio · Residential IP");

    const onBox = makeSource({ kind: "harness_host", harness_host_box_id: 77 });
    expect(sourceHostKind(onBox, computers)).toBe("token_vm");
    expect(describeTokenVmStatus(onBox, computers, BASE_TIME)).toBe(
      "token-vm · Dedicated IP · Sterile · Remote sandbox",
    );
  });

  it("keeps status first: off, sign in again, cooling down", () => {
    const mac = makeSource({
      kind: "harness_host",
      computer_id: "macbook-pro",
      harness_host_label: "MacBook Pro",
      host_kind: "mac",
    });
    expect(
      describeTokenVmStatus(
        { ...mac, status: "cooldown", cooldown_until: "2026-12-10T14:14:00Z" },
        [],
        BASE_TIME,
      ),
    ).toBe("MacBook Pro · Cooling down, 14m left");
    expect(describeTokenVmStatus({ ...mac, enabled: false }, [], BASE_TIME)).toBe(
      "MacBook Pro · Off",
    );
    expect(describeTokenVmStatus({ ...mac, status: "auth_required" }, [], BASE_TIME)).toBe(
      "MacBook Pro · Sign in again",
    );
  });

  it("never leaks contract words", () => {
    const line = describeTokenVmStatus(
      tokenVm({ execution_sandbox_mode: "remote_cow", host_kind: "token_vm" }),
      [],
      BASE_TIME,
    );
    expect(line).not.toMatch(/remote_cow|harness_host|token_vm|oauth_gateway/);
  });
});

describe("Your AI: one list, a row per account", () => {
  it("never defaults to Sonnet", async () => {
    expect(AI_SOURCE_DEFAULT_MODELS.anthropic).toBe("claude-opus-5.5");
    const { sources } = await createDemoAISourcesStore().getSnapshot();
    expect(JSON.stringify(sources)).not.toMatch(/sonnet/i);
  });

  it("titles a row by provider and plan", () => {
    expect(sourceRowTitle(makeSource({ label: "Claude · Work Max" }))).toBe("Claude · Work Max");
    expect(sourceRowTitle(makeSource({ label: "Claude", account_tag: "work" }))).toBe(
      "Claude · Work",
    );
    expect(sourceRowTitle(makeSource({ label: "", account_tag: "" }))).toBe("Claude");
  });

  it("says Resting with the minutes left, Paused, or Sign in again; nothing when ready", () => {
    const resting = makeSource({
      status: "cooldown",
      cooldown_until: new Date(BASE_TIME + 14 * 60_000 + 5_000).toISOString(),
    });
    expect(sourceStateWords(resting, BASE_TIME)).toBe("Resting · 14m");
    expect(sourceStateWords(makeSource({ enabled: false }), BASE_TIME)).toBe("Paused");
    expect(sourceStateWords(makeSource({ status: "auth_required" }), BASE_TIME)).toBe(
      "Sign in again",
    );
    expect(sourceStateWords(makeSource({}), BASE_TIME)).toBeNull();
  });

  it("says where Uno keeps a sign-in without the system's words", () => {
    const tokenVm = makeSource({
      kind: "harness_host",
      harness_host_box_id: 101,
      harness_host_label: "harness-box",
      host_kind: "token_vm",
    });
    expect(sourcePlaceLine(tokenVm)).toBe("Kept in Uno cloud");
    expect(
      sourcePlaceLine(
        makeSource({ kind: "harness_host", harness_host_label: "token-vm-2", host_kind: null }),
      ),
    ).toBe("Kept in Uno cloud");
    expect(
      sourcePlaceLine(
        makeSource({ kind: "harness_host", harness_host_label: "MacBook Pro", host_kind: "mac" }),
      ),
    ).toBe("On MacBook Pro");
    expect(sourcePlaceLine(makeSource({ secret_hint: "...k9a2" }))).toBe("API key ···k9a2");
    expect(sourcePlaceLine(makeSource({ kind: "oauth_gateway" }))).toBe("Kept in Uno cloud");
    const lines = [tokenVm, makeSource({ kind: "harness_host", host_kind: "mac" })].map((source) =>
      sourcePlaceLine(source),
    );
    expect(lines.join(" ")).not.toMatch(/VM|Sterile|sandbox|harness|Dedicated/i);
  });

  it("reads plan limits only for Claude and ChatGPT sign-ins, short window first", () => {
    expect(planLimitsProviderOf({ provider: "anthropic", kind: "harness_host" })).toBe("claude");
    expect(planLimitsProviderOf({ provider: "openai", kind: "harness_host" })).toBe("chatgpt");
    expect(planLimitsProviderOf({ provider: "anthropic", kind: "api_key" })).toBeNull();
    expect(planLimitsProviderOf({ provider: "gemini", kind: "harness_host" })).toBe("antigravity");
    expect(
      planUsedPercent([
        { kind: "weekly", usedPercent: 80 },
        { kind: "session", usedPercent: 37.6 },
      ]),
    ).toBe(38);
    expect(
      planUsedPercent([
        { kind: "weekly", usedPercent: 12 },
        { kind: "other", usedPercent: 40 },
      ]),
    ).toBe(40);
    expect(planUsedPercent([])).toBeNull();
  });

  it("lists what Uno tries first on top", () => {
    const list = orderSourcesForList([
      makeSource({ id: "b", label: "B", priority: 20 }),
      makeSource({ id: "a2", label: "Z", priority: 10 }),
      makeSource({ id: "a1", label: "A", priority: 10 }),
    ]);
    expect(list.map((source) => source.id)).toEqual(["a1", "a2", "b"]);
  });
});

describe("matchPlanForSource (Settings → AI rows read Home's plan limits)", () => {
  const plan = (id: string, provider: string, environmentIds: string[]) => ({
    account: { id, provider },
    computers: environmentIds.map((environmentId) => ({ environmentId })),
  });
  const claudeMac = plan("claude:user@example.com", "claude", ["env-mac"]);
  const claudeWork = plan("claude:work@example.com", "claude", ["env-cloud"]);
  const chatgpt = plan("chatgpt:default", "chatgpt", ["env-mac"]);

  it("matches by the computer that keeps the sign-in first", () => {
    const source = makeSource({ provider: "anthropic", kind: "harness_host" });
    expect(matchPlanForSource(source, "env-cloud", [claudeMac, claudeWork, chatgpt])).toBe(
      claudeWork,
    );
  });

  it("then by the email in the row, then the only plan of that provider", () => {
    const named = makeSource({
      provider: "anthropic",
      kind: "oauth_gateway",
      account_tag: "user@example.com",
    });
    expect(matchPlanForSource(named, null, [claudeWork, claudeMac])).toBe(claudeMac);
    const openai = makeSource({ provider: "openai", kind: "oauth_gateway" });
    expect(matchPlanForSource(openai, null, [claudeMac, chatgpt])).toBe(chatgpt);
  });

  it("says nothing when it can't tell, or for an API key", () => {
    const unnamed = makeSource({ provider: "anthropic", kind: "oauth_gateway", account_tag: "x" });
    expect(matchPlanForSource(unnamed, null, [claudeMac, claudeWork])).toBeNull();
    expect(
      matchPlanForSource(makeSource({ provider: "anthropic", kind: "api_key" }), null, [claudeMac]),
    ).toBeNull();
    expect(
      matchPlanForSource(makeSource({ provider: "gemini", kind: "oauth_gateway" }), null, [
        claudeMac,
      ]),
    ).toBeNull();
  });
});

describe("a plan on the personal cloud session (new way)", () => {
  const onSession = (overrides: Partial<AISource> = {}) =>
    makeSource({
      kind: "harness_host",
      provider: "anthropic",
      harness_host_box_id: null,
      host_kind: "token_vm",
      host_state: "ready",
      ...overrides,
    });
  const box = {
    id: "env-box",
    name: "token-vm",
    kind: "cloud_vm",
    isHarnessHost: false,
    environmentId: "env-box",
    boxId: 0,
  } as const;

  it("is never matched to a computer", () => {
    expect(findSourceHostComputer(onSession(), [box])).toBeNull();
    // The old way still matches by the computer's box number.
    expect(
      findSourceHostComputer(makeSource({ kind: "harness_host", harness_host_box_id: 7 }), [
        { ...box, boxId: 7 },
      ])?.id,
    ).toBe("env-box");
  });

  it("says where it is kept and how it is, in plain words", () => {
    expect(sourcePlaceLine(onSession())).toBe("Personal cloud session");
    expect(sourceStateWords(onSession(), BASE_TIME)).toBeNull();
    expect(sourceStateWords(onSession({ host_state: "starting" }), BASE_TIME)).toBe("Starting");
    expect(sourceStateWords(onSession({ host_state: "error" }), BASE_TIME)).toBe("Not answering");
    // The person's own state wins over the session's.
    expect(sourceStateWords(onSession({ host_state: "starting", enabled: false }), BASE_TIME)).toBe(
      "Paused",
    );
  });
});
