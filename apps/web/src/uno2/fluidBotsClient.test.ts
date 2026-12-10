import { afterEach, describe, expect, it, vi } from "vitest";

import {
  clearFluidBotsApiKey,
  createDemoFluidBotsStore,
  createFluidBotsClient,
  FLUID_BOTS_KEY_STORAGE_KEY,
  FLUID_BOTS_URL_STORAGE_KEY,
  FluidBotsAuthRequiredError,
  getSharedFluidBotsClient,
  isActiveBotTask,
  isFluidBotsApiKeyRemembered,
  isFluidBotsAuthRequiredError,
  resetSharedFluidBotsClient,
  resolveFluidBotsApiKey,
  resolveFluidBotsBaseUrl,
  saveFluidBotsApiKey,
  syncFluidBotsParamsFromUrl,
} from "./fluidBotsClient";

function fakeStorage(map: Map<string, string>) {
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}

/** Installs a minimal `window` for the duration of `run`. */
async function withFakeWindow(
  search: string,
  run: (env: {
    readonly local: Map<string, string>;
    readonly session: Map<string, string>;
    readonly location: { search: string };
  }) => Promise<void> | void,
) {
  const originalWindow = globalThis.window;
  const local = new Map<string, string>();
  const session = new Map<string, string>();
  const location = { search };
  Object.defineProperty(globalThis, "window", {
    value: { location, localStorage: fakeStorage(local), sessionStorage: fakeStorage(session) },
    configurable: true,
    writable: true,
  });
  try {
    resetSharedFluidBotsClient();
    await run({ local, session, location });
  } finally {
    resetSharedFluidBotsClient();
    Object.defineProperty(globalThis, "window", {
      value: originalWindow,
      configurable: true,
      writable: true,
    });
  }
}

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

describe("fluidBotsClient (demo fallback)", () => {
  it("seeds persistent bots including Jarvis with active tasks and multi-scope memory", async () => {
    const client = createDemoFluidBotsStore();
    expect(client.getMode()).toBe("demo");

    const bots = await client.listBots();
    expect(bots.length).toBeGreaterThanOrEqual(4);
    expect(bots.some((bot) => bot.id === "jarvis" && bot.engine === "fluid")).toBe(true);

    const stream = await client.getStream("jarvis");
    expect(stream.messages.length).toBeGreaterThan(0);
    expect(stream.messages.some((msg) => msg.route?.provider === "gemini")).toBe(true);
    expect(stream.active_tasks.every(isActiveBotTask)).toBe(true);

    const memory = await client.getMemory("jarvis");
    expect(memory.index.map((entry) => entry.scope)).toContain("bot");
    expect(memory.index.map((entry) => entry.scope)).toContain("project:uno-2.0");
    expect(memory.scopes.bot?.facts.length).toBeGreaterThan(0);
  });

  it("spawns a focused task on actionable messages and supports steer + cancel", async () => {
    const client = createDemoFluidBotsStore();
    const sent = await client.sendMessage("jarvis", {
      text: "Запусти проверку сборки Uno Work 2.0",
      project_hint: "uno-work-app",
    });
    expect(sent.reply.sender).toBe("bot");
    expect(sent.reply.route?.role).toBe("voice");
    expect(sent.spawned_tasks).toHaveLength(1);

    const task = sent.spawned_tasks[0]!;
    expect(task.status).toBe("running");
    expect(task.project).toBe("uno-work-app");

    const detail = await client.getTask("jarvis", task.id);
    expect(detail.task.id).toBe(task.id);
    expect(detail.trace_url).toBeTruthy();

    const steered = await client.steerTask("jarvis", task.id, {
      text: "Добавь тест на hand_protocol_v1",
    });
    expect(steered.steering_queue).toContain("Добавь тест на hand_protocol_v1");
    expect(steered.status).toBe("running");

    const cancelled = await client.steerTask("jarvis", task.id, {
      text: "Стоп",
      cancel: true,
    });
    expect(cancelled.status).toBe("cancelled");
    expect(isActiveBotTask(cancelled)).toBe(false);
  });

  it("creates new bots and imports Hermes assistants (SOUL.md + MEMORY.md)", async () => {
    const client = createDemoFluidBotsStore();

    const created = await client.createBot({
      name: "SEO Машина",
      emoji: "🚀",
      role: "Генерация лендингов и контроль индексации",
      projects: ["knowledge-seo"],
      worker_tier: "deep",
    });
    expect(created.engine).toBe("fluid");
    expect(created.model_roles.worker).toBe("deep");

    const imported = await client.importHermes({
      name: "Старый Помощник",
      soul_md: "# SOUL\nПомощник по деплоям и инцидентам",
      memory_md: "# MEMORY\n- Не трогать worker-nl-1\n- Баланс менять только через add-balance",
    });
    expect(imported.engine).toBe("fluid");
    expect(imported.role).toContain("Помощник по деплоям");

    const mem = await client.getMemory(imported.id);
    expect(mem.scopes.bot?.facts.some((fact) => fact.text.includes("worker-nl-1"))).toBe(true);
  });
});

describe("fluidBotsClient (live HTTP contract)", () => {
  it("calls /v1/bots/* endpoints according to CONTRACTS.md §2.3", async () => {
    const calls: Array<{ url: string; method: string; body?: string }> = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({
        url,
        method: init?.method ?? "GET",
        ...(typeof init?.body === "string" ? { body: init.body } : {}),
      });
      if (url.endsWith("/v1/bots")) {
        return new Response(
          JSON.stringify({
            bots: [
              {
                id: "jarvis",
                name: "Джарвис",
                emoji: "🧠",
                role: "Координатор",
                projects: ["uno-2.0"],
                allowed_computers: ["*"],
                model_roles: { voice: "voice", worker: "coder", distill: "distill" },
                engine: "fluid",
                created_at: "2026-12-10T00:00:00Z",
                updated_at: "2026-12-10T00:00:00Z",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/tasks/t1/steer")) {
        return new Response(
          JSON.stringify({
            id: "t1",
            bot_id: "jarvis",
            title: "Task",
            mode: "focused",
            status: "cancelled",
            role_tier: "coder",
            rules: [],
            summary: "Cancelled",
            created_at: "2026-12-10T00:00:00Z",
            updated_at: "2026-12-10T00:00:01Z",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("Not found", { status: 404 });
    }) as unknown as typeof fetch;

    const client = createFluidBotsClient({
      baseUrl: "https://bots.uno4.me/",
      fetchImpl,
      fallbackToDemo: false,
      authToken: "secret-token",
    });

    const bots = await client.listBots();
    expect(client.getMode()).toBe("live");
    expect(bots).toHaveLength(1);
    expect(bots[0]!.id).toBe("jarvis");

    const steered = await client.steerTask("jarvis", "t1", { text: "stop", cancel: true });
    expect(steered.status).toBe("cancelled");

    expect(calls[0]).toEqual({ url: "https://bots.uno4.me/v1/bots", method: "GET" });
    expect(calls[1]).toEqual({
      url: "https://bots.uno4.me/v1/bots/jarvis/tasks/t1/steer",
      method: "POST",
      body: JSON.stringify({ text: "stop", cancel: true }),
    });
  });

  it("falls back to demo mode cleanly on network error when fallbackToDemo is true", async () => {
    const failingFetch = vi.fn(async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;

    const client = createFluidBotsClient({
      baseUrl: "https://unreachable.local",
      fetchImpl: failingFetch,
      fallbackToDemo: true,
    });

    const bots = await client.listBots();
    expect(client.getMode()).toBe("demo");
    expect(bots.length).toBeGreaterThan(0);
  });

  it("reads ?botsUrl and ?botsKey, keeps the key only for this tab, and sends X-Bot-Api-Key", async () => {
    await withFakeWindow(
      "?botsUrl=https%3A%2F%2Funo-fluid-bot.spark.uno4.me%2F&botsKey=bot_secret_42",
      async ({ local, session, location }) => {
        const parsed = syncFluidBotsParamsFromUrl();
        expect(parsed).toEqual({
          botsUrl: "https://uno-fluid-bot.spark.uno4.me",
          botsKey: "bot_secret_42",
        });
        expect(local.get(FLUID_BOTS_URL_STORAGE_KEY)).toBe("https://uno-fluid-bot.spark.uno4.me");
        expect(session.get(FLUID_BOTS_KEY_STORAGE_KEY)).toBe("bot_secret_42");
        expect(local.has(FLUID_BOTS_KEY_STORAGE_KEY)).toBe(false);

        // Clearing search still resolves from the saved values.
        location.search = "";
        expect(resolveFluidBotsBaseUrl()).toBe("https://uno-fluid-bot.spark.uno4.me");
        expect(resolveFluidBotsApiKey()).toBe("bot_secret_42");

        const shared = getSharedFluidBotsClient();
        expect(shared.getBaseUrl()).toBe("https://uno-fluid-bot.spark.uno4.me");
        expect(shared.getApiKey()).toBe("bot_secret_42");

        let sentHeader: string | null = null;
        const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
          sentHeader = new Headers(init?.headers).get("X-Bot-Api-Key");
          return jsonResponse({ bots: [] });
        }) as unknown as typeof fetch;

        const liveClient = createFluidBotsClient({ fetchImpl, fallbackToDemo: false });
        await liveClient.listBots();
        expect(sentHeader).toBe("bot_secret_42");
      },
    );
  });

  it("asks for an access key on 401 instead of faking demo bots", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ error: "UNAUTHORIZED", detail: "X-Bot-Api-Key required" }, 401),
    ) as unknown as typeof fetch;

    const client = createFluidBotsClient({
      baseUrl: "https://uno-fluid-bot.spark.uno4.me",
      apiKey: null,
      fetchImpl,
      fallbackToDemo: true,
    });

    const error = await client.listBots().catch((caught: unknown) => caught);
    expect(isFluidBotsAuthRequiredError(error)).toBe(true);
    expect((error as FluidBotsAuthRequiredError).keyRejected).toBe(false);
    expect(client.getMode()).toBe("auth_required");

    // Every endpoint refuses the same way — no sample stream, tasks or memory.
    await expect(client.getStream("jarvis")).rejects.toBeInstanceOf(FluidBotsAuthRequiredError);
    await expect(client.listTasks("jarvis")).rejects.toBeInstanceOf(FluidBotsAuthRequiredError);
    await expect(client.getMemory("jarvis")).rejects.toBeInstanceOf(FluidBotsAuthRequiredError);
  });

  it("marks a sent key that the service refuses as rejected", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ error: "UNAUTHORIZED" }, 401),
    ) as unknown as typeof fetch;
    const client = createFluidBotsClient({
      baseUrl: "https://uno-fluid-bot.spark.uno4.me",
      apiKey: "wrong-key",
      fetchImpl,
    });
    const error = await client.listBots().catch((caught: unknown) => caught);
    expect((error as FluidBotsAuthRequiredError).keyRejected).toBe(true);
  });

  it("still falls back to samples when the service is simply unreachable", async () => {
    const client = createFluidBotsClient({
      baseUrl: "https://uno-fluid-bot.spark.uno4.me",
      apiKey: "k",
      fetchImpl: vi.fn(async () => jsonResponse({ error: "down" }, 503)) as unknown as typeof fetch,
    });
    const bots = await client.listBots();
    expect(client.getMode()).toBe("demo");
    expect(bots.length).toBeGreaterThan(0);
  });

  it("saves the key per tab by default, per device when remembered, and forgets it", async () => {
    await withFakeWindow("", ({ local, session }) => {
      saveFluidBotsApiKey("  tab-key  ", { remember: false });
      expect(session.get(FLUID_BOTS_KEY_STORAGE_KEY)).toBe("tab-key");
      expect(local.has(FLUID_BOTS_KEY_STORAGE_KEY)).toBe(false);
      expect(isFluidBotsApiKeyRemembered()).toBe(false);
      expect(resolveFluidBotsApiKey()).toBe("tab-key");

      saveFluidBotsApiKey("device-key", { remember: true });
      expect(local.get(FLUID_BOTS_KEY_STORAGE_KEY)).toBe("device-key");
      expect(isFluidBotsApiKeyRemembered()).toBe(true);
      expect(resolveFluidBotsApiKey()).toBe("device-key");

      // A new tab of a remembered device still finds the key.
      session.clear();
      expect(resolveFluidBotsApiKey()).toBe("device-key");

      clearFluidBotsApiKey();
      expect(resolveFluidBotsApiKey()).toBeNull();
    });
  });

  it("uses the build-time bots URL unless localStorage overrides it", async () => {
    vi.stubEnv("VITE_FLUID_BOTS_URL", "https://uno-fluid-bot.spark.uno4.me/");
    try {
      await withFakeWindow("", ({ local }) => {
        expect(resolveFluidBotsBaseUrl()).toBe("https://uno-fluid-bot.spark.uno4.me");
        local.set(FLUID_BOTS_URL_STORAGE_KEY, "http://localhost:8787");
        expect(resolveFluidBotsBaseUrl()).toBe("http://localhost:8787");
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

afterEach(() => {
  resetSharedFluidBotsClient();
});
