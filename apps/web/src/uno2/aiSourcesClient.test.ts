import { describe, expect, it, vi } from "vitest";

import {
  createAISourcesClient,
  createDemoAISourcesStore,
  DEFAULT_ROUTING_POLICY,
  effectiveSourceStatus,
  formatCooldownRemaining,
  groupSourcesByProvider,
  normalizeAISourcesSnapshot,
  selectSourcesForRole,
  validateCreateAISourceInput,
} from "./aiSourcesClient";
import type { AISource } from "./types";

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
    default_model: "claude-sonnet-4.5",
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
        default_model: "claude-sonnet-4.5",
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
        default_model: "claude-sonnet-4.5",
        harness_host_box_id: 101,
      }),
    ).toBeNull();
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
