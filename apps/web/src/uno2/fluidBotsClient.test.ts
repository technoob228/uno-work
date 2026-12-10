import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createDemoFluidBotsStore,
  createFluidBotsClient,
  FLUID_BOTS_KEY_STORAGE_KEY,
  FLUID_BOTS_URL_STORAGE_KEY,
  getSharedFluidBotsClient,
  isActiveBotTask,
  resetSharedFluidBotsClient,
  resolveFluidBotsApiKey,
  resolveFluidBotsBaseUrl,
  syncFluidBotsParamsFromUrl,
} from "./fluidBotsClient";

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

  it("reads ?botsUrl and ?botsKey URL params, persists them, and sends X-Bot-Api-Key header", async () => {
    const originalWindow = globalThis.window;
    const storage = new Map<string, string>();
    const fakeWindow = {
      location: {
        search: "?botsUrl=https%3A%2F%2Funo-fluid-bot.spark.uno4.me%2F&botsKey=bot_secret_42",
      },
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => {
          storage.set(key, value);
        },
        removeItem: (key: string) => {
          storage.delete(key);
        },
      },
    };
    Object.defineProperty(globalThis, "window", {
      value: fakeWindow,
      configurable: true,
      writable: true,
    });

    try {
      resetSharedFluidBotsClient();
      const parsed = syncFluidBotsParamsFromUrl();
      expect(parsed).toEqual({
        botsUrl: "https://uno-fluid-bot.spark.uno4.me",
        botsKey: "bot_secret_42",
      });
      expect(storage.get(FLUID_BOTS_URL_STORAGE_KEY)).toBe("https://uno-fluid-bot.spark.uno4.me");
      expect(storage.get(FLUID_BOTS_KEY_STORAGE_KEY)).toBe("bot_secret_42");

      // Clearing search still resolves from persisted localStorage.
      fakeWindow.location.search = "";
      expect(resolveFluidBotsBaseUrl()).toBe("https://uno-fluid-bot.spark.uno4.me");
      expect(resolveFluidBotsApiKey()).toBe("bot_secret_42");

      const shared = getSharedFluidBotsClient();
      expect(shared.getBaseUrl()).toBe("https://uno-fluid-bot.spark.uno4.me");
      expect(shared.getApiKey()).toBe("bot_secret_42");

      let sentHeader: string | null = null;
      const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        sentHeader = headers.get("X-Bot-Api-Key");
        return new Response(JSON.stringify({ bots: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }) as unknown as typeof fetch;

      const liveClient = createFluidBotsClient({
        fetchImpl,
        fallbackToDemo: false,
      });
      await liveClient.listBots();
      expect(sentHeader).toBe("bot_secret_42");
    } finally {
      resetSharedFluidBotsClient();
      Object.defineProperty(globalThis, "window", {
        value: originalWindow,
        configurable: true,
        writable: true,
      });
    }
  });
});

afterEach(() => {
  resetSharedFluidBotsClient();
});
