import { afterEach, describe, expect, it, vi } from "vitest";

import {
  clearFluidBotsApiKey,
  createDemoFluidBotsStore,
  createFluidBotsClient,
  FLUID_BOTS_KEY_STORAGE_KEY,
  FLUID_BOTS_URL_STORAGE_KEY,
  FluidBotsAuthRequiredError,
  defaultProxyBaseUrl,
  getSharedFluidBotsClient,
  inboxItemIdFor,
  isActiveBotTask,
  isProxyBotsBaseUrl,
  isFluidBotsApiKeyRemembered,
  isFluidBotsAuthRequiredError,
  isOnboardingJournalVersionConflictError,
  resetSharedFluidBotsClient,
  resolveFluidBotsApiKey,
  resolveFluidBotsBaseUrl,
  saveFluidBotsApiKey,
  syncFluidBotsParamsFromUrl,
} from "./fluidBotsClient";
import { isDemoModeRequested, samplesAllowed } from "./sampleData";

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
  it("seeds three invented bots — Scout, Uno, Juniper — with tasks and multi-scope memory", async () => {
    const client = createDemoFluidBotsStore();
    expect(client.getMode()).toBe("demo");

    const bots = await client.listBots();
    expect(bots.map((bot) => bot.id)).toEqual(["scout", "uno", "juniper"]);
    expect(bots.every((bot) => bot.engine === "fluid")).toBe(true);
    expect(bots.some((bot) => ["jarvis", "uno-cloud", "uno-cut"].includes(bot.id))).toBe(false);

    const stream = await client.getStream("scout");
    expect(stream.messages.length).toBeGreaterThan(0);
    expect(stream.messages.some((msg) => msg.route?.provider === "gemini")).toBe(true);
    expect(stream.active_tasks.every(isActiveBotTask)).toBe(true);

    const memory = await client.getMemory("scout");
    expect(memory.index.map((entry) => entry.scope)).toContain("bot");
    expect(memory.index.map((entry) => entry.scope)).toContain("project:bakery");
    expect(memory.scopes.bot?.facts.length).toBeGreaterThan(0);
  });

  it("spawns a focused task on actionable messages and supports steer + cancel", async () => {
    const client = createDemoFluidBotsStore();
    const sent = await client.sendMessage("scout", {
      text: "Запусти проверку формы заказа",
      project_hint: "uno-work-app",
    });
    expect(sent.reply?.sender).toBe("bot");
    expect(sent.reply?.route?.role).toBe("voice");
    expect(sent.spawned_tasks).toHaveLength(1);

    const task = sent.spawned_tasks[0]!;
    expect(task.status).toBe("running");
    expect(task.project).toBe("uno-work-app");

    const detail = await client.getTask("scout", task.id);
    expect(detail.task.id).toBe(task.id);
    expect(detail.trace_url).toBeTruthy();

    const steered = await client.steerTask("scout", task.id, { text: "Добавь тест" });
    expect(steered.steering_queue).toContain("Добавь тест");
    expect(steered.status).toBe("running");

    const cancelled = await client.steerTask("scout", task.id, { text: "Стоп", cancel: true });
    expect(cancelled.status).toBe("cancelled");
    expect(isActiveBotTask(cancelled)).toBe(false);
  });

  it("answers a choice card: the waiting task resumes, the card shows the pick, the inbox clears", async () => {
    const client = createDemoFluidBotsStore();
    const before = await client.getInbox();
    const waiting = before.items.find((item) => item.task_id === "task_scout_preorders");
    expect(waiting?.kind).toBe("needs_input");
    expect(waiting?.id).toBe(inboxItemIdFor("scout", "task_scout_preorders"));
    expect(before.waiting_count).toBeGreaterThanOrEqual(1);
    // Waiting questions come first.
    expect(before.items[0]?.kind).toBe("needs_input");

    const resumed = await client.steerTask("scout", "task_scout_preorders", {
      text: "Regulars first, on Friday",
    });
    expect(resumed.status).toBe("running");
    expect(resumed.waiting_question).toBeUndefined();

    const stream = await client.getStream("scout");
    const card = stream.messages
      .flatMap((msg) => msg.cards ?? [])
      .find((item) => item.kind === "choice" && item.task_id === "task_scout_preorders");
    expect(card && card.kind === "choice" ? card.selected : null).toBe("Regulars first, on Friday");

    const after = await client.getInbox();
    expect(after.items.some((item) => item.task_id === "task_scout_preorders")).toBe(false);
    expect(after.waiting_count).toBe(before.waiting_count - 1);
  });

  it("dismisses finished inbox items", async () => {
    const client = createDemoFluidBotsStore();
    const inbox = await client.getInbox();
    const done = inbox.items.find((item) => item.kind !== "needs_input");
    expect(done).toBeDefined();
    await client.dismissInboxItem(done!.id);
    expect((await client.getInbox()).items.some((item) => item.id === done!.id)).toBe(false);
  });

  it("lists, creates, pauses, runs and deletes schedules", async () => {
    const client = createDemoFluidBotsStore();
    const seeded = await client.listSchedules("uno");
    expect(seeded.map((item) => item.cron)).toEqual(["0 12 * * 5", "0 12 17 12 *"]);

    const created = await client.createSchedule("scout", {
      name: "Morning check",
      cron: "0 6 * * 1-5",
      prompt: "Check production",
    });
    expect(created.bot_id).toBe("scout");
    expect(created.enabled).toBe(true);

    const paused = await client.updateSchedule("scout", created.id, { enabled: false });
    expect(paused.enabled).toBe(false);

    const run = await client.runScheduleNow("scout", created.id);
    expect(run.schedule.last_run_at).toBeTruthy();
    expect(run.task?.status).toBe("running");

    await client.deleteSchedule("scout", created.id);
    expect((await client.listSchedules("scout")).some((item) => item.id === created.id)).toBe(
      false,
    );
  });

  it("adds, forgets and distills memory notes", async () => {
    const client = createDemoFluidBotsStore();
    const fact = await client.addMemoryFact("juniper", {
      scope: "project:juniper",
      kind: "decision",
      text: "The new menu opens on Friday",
    });
    let memory = await client.getMemory("juniper");
    expect(memory.scopes["project:juniper"]?.facts.some((item) => item.id === fact.id)).toBe(true);

    await client.addMemoryFact("juniper", {
      scope: "project:juniper",
      kind: "decision",
      text: "The new menu opens on Friday",
    });
    const distilled = await client.distillMemory("juniper");
    expect(distilled.facts_removed).toBeGreaterThanOrEqual(1);

    memory = await client.getMemory("juniper");
    const remaining = memory.scopes["project:juniper"]?.facts ?? [];
    const keep = remaining.find((item) => item.text === "The new menu opens on Friday")!;
    await client.deleteMemoryFact("juniper", keep.id, "project:juniper");
    memory = await client.getMemory("juniper");
    expect(
      memory.scopes["project:juniper"]?.facts.some(
        (item) => item.text === "The new menu opens on Friday",
      ),
    ).toBe(false);
  });

  it("confirms an old note by its own address", async () => {
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      Response.json({ fact: { id: "mem 1" }, scope: "project:shop" }),
    );
    const client = createFluidBotsClient({
      baseUrl: "https://bots.uno.test",
      apiKey: "made-up",
      fetchImpl,
      fallbackToDemo: false,
    });
    await client.confirmMemoryFact("cooper", "mem 1", "project:shop");
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(String(url)).toMatch(
      /\/v1\/bots\/cooper\/memory\/facts\/mem%201\/confirm\?scope=project%3Ashop$/,
    );
    expect(init?.method).toBe("POST");
  });

  it("returns a step-by-step trace for a task", async () => {
    const client = createDemoFluidBotsStore();
    const trace = await client.getTaskTrace("scout", "task_scout_email");
    expect(trace.entries.length).toBeGreaterThan(1);
    expect(trace.entries.some((entry) => entry.kind === "exec")).toBe(true);
    expect(trace.entries.map((entry) => entry.step)).toEqual(
      trace.entries.map((entry) => entry.step).toSorted((a, b) => a - b),
    );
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

  it("a service that is set up and fails shows its failure, never sample bots", async () => {
    const failures = [
      [async () => Promise.reject(new Error("ECONNREFUSED")), "Can't reach bot service"],
      [async () => jsonResponse({ error: "boom" }, 500), "HTTP 500"],
      [async () => jsonResponse({ error: "gone" }, 404), "HTTP 404"],
    ] as const;
    for (const [answer, words] of failures) {
      const client = createFluidBotsClient({
        baseUrl: "https://unreachable.local",
        fetchImpl: vi.fn(answer) as unknown as typeof fetch,
        // Even where samples are allowed (the dev server).
        fallbackToDemo: true,
      });
      for (const ask of [
        () => client.listBots(),
        () => client.createBot({ name: "Maya", role: "Orders" }),
        () => client.sendMessage("uno", { text: "hi" }),
        () => client.deleteBot("uno"),
      ]) {
        await expect(ask()).rejects.toThrow(words);
        expect(client.getMode()).toBe("live");
      }
      await expect(client.sendMessageStream("uno", { text: "hi" })).rejects.toThrow();
    }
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

  it("never hides a down service behind sample bots: 503 and network errors throw", async () => {
    const down = createFluidBotsClient({
      baseUrl: "https://uno-fluid-bot.spark.uno4.me",
      apiKey: "k",
      fetchImpl: vi.fn(async () => jsonResponse({ error: "down" }, 503)) as unknown as typeof fetch,
    });
    await expect(down.listBots()).rejects.toThrow(/^HTTP 503/);
    expect(down.getMode()).toBe("live");

    const missing = createFluidBotsClient({
      baseUrl: "/_bots",
      fetchImpl: vi.fn(
        async () => new Response("Not found", { status: 404 }),
      ) as unknown as typeof fetch,
    });
    await expect(missing.getInbox()).rejects.toThrow("HTTP 404: Not found");

    const offline = createFluidBotsClient({
      baseUrl: "https://uno-fluid-bot.spark.uno4.me",
      fetchImpl: vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }) as unknown as typeof fetch,
    });
    await expect(offline.listBots()).rejects.toThrow("Can't reach bot service");
    expect(offline.getMode()).toBe("live");
  });

  it("knows ?demo=1 and shows the sample bots where they are asked for", async () => {
    expect(isDemoModeRequested("?demo=1")).toBe(true);
    expect(isDemoModeRequested("?demo=0")).toBe(false);
    expect(isDemoModeRequested("")).toBe(false);

    const samples = createFluidBotsClient({ baseUrl: null, fallbackToDemo: true });
    expect((await samples.listBots()).length).toBeGreaterThan(0);
    expect(samples.getMode()).toBe("demo");
  });

  it("without a service or an account asks to sign in, never shows made-up bots", async () => {
    // The built app: only `?demo=1` brings the samples.
    expect(samplesAllowed({ devServer: false, search: "" })).toBe(false);
    expect(samplesAllowed({ devServer: false, search: "?demo=1" })).toBe(true);
    expect(samplesAllowed({ devServer: true, search: "" })).toBe(true);

    const client = createFluidBotsClient({ baseUrl: null, fallbackToDemo: false });
    for (const ask of [
      () => client.listBots(),
      () => client.getInbox(),
      () => client.sendMessage("uno", { text: "hi" }),
      () => client.sendMessageStream("uno", { text: "hi" }),
    ]) {
      await expect(ask()).rejects.toMatchObject({ name: "FluidBotsConnectingError", status: 401 });
    }
    expect(client.getMode()).toBe("live");
  });

  it("asks the service for a one-time Telegram link; demo gives a new one each time", async () => {
    const answer = {
      url: "https://t.me/scout_bot?start=abc",
      username: "scout_bot",
      expires_at: "2026-12-23T06:00:00.000Z",
    };
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      Response.json(answer),
    );
    const live = createFluidBotsClient({
      baseUrl: "https://bots.test",
      apiKey: "k",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      fallbackToDemo: false,
    });
    expect(await live.createTelegramLink("co/oper")).toEqual(answer);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(String(url)).toBe("https://bots.test/v1/bots/co%2Foper/telegram/link");
    expect(init).toMatchObject({ method: "POST", body: "{}" });

    const demo = createDemoFluidBotsStore();
    await demo.updateBot("scout", { telegram: { connected: true, username: "@scout_bot" } });
    const first = await demo.createTelegramLink("scout");
    expect(first.url).toMatch(/^https:\/\/t\.me\/scout_bot\?start=[0-9a-f]{32}$/);
    expect((await demo.createTelegramLink("scout")).url).not.toBe(first.url);
    await demo.updateBot("scout", { telegram: { connected: true } });
    await expect(demo.createTelegramLink("scout")).rejects.toThrow(/409/);
  });

  it("connects Telegram in demo mode from a BotFather token and keeps the binding", async () => {
    const demo = createDemoFluidBotsStore();
    const bot = await demo.updateBot("scout", {
      telegram_bot_token: "1234567:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw",
    });
    expect(bot.telegram).toMatchObject({ connected: true, username: "@scout_bot" });
    expect(bot).not.toHaveProperty("telegram_bot_token");
    await expect(demo.updateBot("scout", { telegram_bot_token: "nope" })).rejects.toThrow(
      /BotFather/,
    );
    const off = await demo.updateBot("scout", { telegram: { connected: false } });
    expect(off.telegram).toEqual({ connected: false });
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

describe("fluidBotsClient (/_bots proxy on *.uno4.work)", () => {
  it("defaults to /_bots only in the hosted web app on uno4.work", () => {
    expect(defaultProxyBaseUrl({ hostname: "misha.uno4.work", webApp: true })).toBe("/_bots");
    expect(defaultProxyBaseUrl({ hostname: "uno4.work", webApp: true })).toBe("/_bots");
    expect(defaultProxyBaseUrl({ hostname: "misha.uno4.work", webApp: false })).toBeNull();
    expect(defaultProxyBaseUrl({ hostname: "uno4.work.evil.com", webApp: true })).toBeNull();
    expect(defaultProxyBaseUrl({ hostname: "localhost", webApp: true })).toBeNull();
    expect(isProxyBotsBaseUrl("/_bots")).toBe(true);
    expect(isProxyBotsBaseUrl("https://uno-fluid-bot.spark.uno4.me")).toBe(false);
    expect(isProxyBotsBaseUrl(null)).toBe(false);
  });

  it("sends the session marker, never a bot key, and calls the new endpoints", async () => {
    const calls: Array<{ url: string; method: string; headers: Headers; body?: string }> = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({
        url,
        method: init?.method ?? "GET",
        headers: new Headers(init?.headers),
        ...(typeof init?.body === "string" ? { body: init.body } : {}),
      });
      if (url === "/_bots/v1/inbox") {
        return jsonResponse({ items: [], waiting_count: 0, unread_count: 0 });
      }
      if (url.endsWith("/schedules") && (init?.method ?? "GET") === "GET") {
        return jsonResponse({ schedules: [] });
      }
      if (url.endsWith("/trace")) {
        return jsonResponse({
          task_id: "t1",
          entries: [{ step: 1, type: "exec", script: "dig TXT", exit_code: 0 }],
        });
      }
      return jsonResponse({ ok: true });
    }) as unknown as typeof fetch;

    const client = createFluidBotsClient({
      baseUrl: "/_bots",
      apiKey: "must-not-be-sent",
      fetchImpl,
      fallbackToDemo: false,
    });
    expect(client.getApiKey()).toBeNull();

    await client.getInbox();
    await client.listSchedules("scout");
    const trace = await client.getTaskTrace("scout", "t1");
    await client.dismissInboxItem("task:scout:t1");

    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      "GET /_bots/v1/inbox",
      "GET /_bots/v1/bots/scout/schedules",
      "GET /_bots/v1/bots/scout/tasks/t1/trace",
      "POST /_bots/v1/inbox/task%3Ascout%3At1/dismiss",
    ]);
    for (const call of calls) {
      expect(call.headers.get("X-Uno-Account")).toBe("1");
      expect(call.headers.get("X-Bot-Api-Key")).toBeNull();
    }
    // Alternative trace keys normalize to the contract.
    expect(trace.entries[0]).toMatchObject({
      step: 1,
      kind: "exec",
      command: "dig TXT",
      exit_code: 0,
    });
  });

  it("asks to sign in again (not for a key) when the proxy answers 401", async () => {
    const client = createFluidBotsClient({
      baseUrl: "/_bots",
      fetchImpl: vi.fn(async () =>
        jsonResponse({ error: "UNAUTHORIZED" }, 401),
      ) as unknown as typeof fetch,
    });
    const error = await client.listBots().catch((caught: unknown) => caught);
    expect(isFluidBotsAuthRequiredError(error)).toBe(true);
    expect(client.getMode()).toBe("auth_required");
  });

  it("handles v0.7.0 queued reply: null responses and card_id without crashing", async () => {
    let sentBody: Record<string, unknown> | null = null;
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      sentBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return jsonResponse(
        {
          reply: null,
          user_message: {
            id: "u_queued",
            seq: 12,
            sender: "user",
            text: "Canary",
            created_at: "2026-12-14T00:00:00Z",
          },
          queued: true,
          mode: "hold",
          spawned_tasks: [],
          steered_tasks: [],
          memory_updates: [],
        },
        202,
      );
    }) as unknown as typeof fetch;

    const client = createFluidBotsClient({
      baseUrl: "/_bots",
      fetchImpl,
      fallbackToDemo: false,
    });

    const res = await client.sendMessage("scout", { text: "Canary", card_id: "card_1" });
    expect(res.reply).toBeNull();
    expect(res.queued).toBe(true);
    expect(res.mode).toBe("hold");
    expect(res.user_message?.id).toBe("u_queued");
    expect(sentBody).toEqual({ text: "Canary", card_id: "card_1" });
  });

  it("rejects HTML proxy error pages cleanly instead of leaking raw JSON.parse SyntaxError", async () => {
    const client = createFluidBotsClient({
      baseUrl: "/_bots",
      fetchImpl: vi.fn(
        async () =>
          new Response("<!doctype html><html><body>502 Bad Gateway</body></html>", {
            status: 200,
            headers: { "Content-Type": "text/html; charset=utf-8" },
          }),
      ) as unknown as typeof fetch,
      fallbackToDemo: false,
    });
    await expect(client.listBots()).rejects.toThrow("unexpected HTML response");
  });
});

afterEach(() => {
  resetSharedFluidBotsClient();
});

describe("fluidBotsClient (bot docs)", () => {
  it("lists, reads, creates, edits and deletes docs in demo mode", async () => {
    const demo = createDemoFluidBotsStore();
    const docs = await demo.listDocs("scout");
    expect(docs.map((doc) => doc.id).toSorted()).toEqual([
      "doc_launch_plan",
      "doc_order_numbers",
      "doc_status_widget",
    ]);
    expect(docs.every((doc) => doc.excerpt.length <= 120)).toBe(true);

    const plan = await demo.getDoc("scout", "doc_launch_plan");
    expect(plan.kind).toBe("markdown");
    expect(plan.version).toBe(2);

    const edited = await demo.updateDoc("scout", "doc_launch_plan", {
      content: "# Launch\n\nEdited",
      updated_by: "user",
    });
    expect(edited.version).toBe(3);
    expect(edited.updated_by).toBe("user");
    expect((await demo.getDoc("scout", "doc_launch_plan")).content).toBe("# Launch\n\nEdited");

    const created = await demo.createDoc("scout", {
      title: "Notes.md",
      kind: "markdown",
      content: "# Notes",
    });
    expect(created.version).toBe(1);
    expect((await demo.listDocs("scout")).map((doc) => doc.id)).toContain(created.id);

    await demo.deleteDoc("scout", created.id);
    await expect(demo.getDoc("scout", created.id)).rejects.toThrow();
    expect(await demo.listDocs("juniper")).toEqual([]);
  });

  it("opens, drafts and edits docs from a message with a panel action", async () => {
    const demo = createDemoFluidBotsStore();
    const opened = await demo.sendMessage("scout", { text: "Open the launch plan" });
    expect(opened.reply?.panel_action).toMatchObject({ action: "open", doc_id: "doc_launch_plan" });

    const drafted = await demo.sendMessage("scout", { text: "Draft a rollout note for Friday" });
    expect(drafted.reply?.panel_action?.doc_id).toBeTruthy();
    expect(drafted.reply?.blocks?.[0]).toMatchObject({ kind: "artifact", action: "created" });

    const updated = await demo.sendMessage("scout", {
      text: "Add a step for the DNS check",
      active_panel: { source: "bot_doc", doc_id: "doc_launch_plan", title: "Launch Plan.md" },
    });
    expect(updated.reply?.blocks?.[0]).toMatchObject({
      kind: "artifact",
      doc_id: "doc_launch_plan",
      action: "updated",
      version: 3,
    });
    expect((await demo.getDoc("scout", "doc_launch_plan")).content).toContain("DNS check");
  });

  it("calls the docs endpoints over /_bots — PATCH to edit, never PUT — and sends active_panel", async () => {
    const calls: Array<{ method: string; url: string; body?: string }> = [];
    const doc = {
      id: "d1",
      bot_id: "scout",
      title: "Plan.md",
      kind: "markdown",
      content: "# Plan",
      version: 2,
      updated_by: "user",
      created_at: "2026-12-10T00:00:00Z",
      updated_at: "2026-12-10T00:00:00Z",
    };
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      calls.push({
        method,
        url,
        ...(typeof init?.body === "string" ? { body: init.body } : {}),
      });
      if (url.endsWith("/docs") && method === "GET") return jsonResponse({ docs: [doc] });
      if (url.endsWith("/messages")) {
        return jsonResponse({
          reply: {
            id: "m1",
            bot_id: "scout",
            seq: 9,
            sender: "bot",
            text: "Ok",
            created_at: "2026-12-10T00:00:00Z",
          },
          spawned_tasks: [],
          steered_tasks: [],
          memory_updates: [],
        });
      }
      if (method === "DELETE") return jsonResponse({ ok: true });
      return jsonResponse(method === "POST" ? { doc } : doc);
    }) as unknown as typeof fetch;

    const client = createFluidBotsClient({
      baseUrl: "/_bots",
      fetchImpl,
      fallbackToDemo: false,
    });

    expect((await client.listDocs("scout"))[0]!.id).toBe("d1");
    expect((await client.getDoc("scout", "d1")).version).toBe(2);
    expect(
      (await client.createDoc("scout", { title: "Plan.md", kind: "markdown", content: "# Plan" }))
        .id,
    ).toBe("d1");
    await client.updateDoc("scout", "d1", { content: "# Plan 2", updated_by: "user" });
    await client.deleteDoc("scout", "d1");
    await client.sendMessage("scout", {
      text: "Tighten this",
      active_panel: { source: "bot_doc", doc_id: "d1", title: "Plan.md", kind: "markdown" },
    });

    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      "GET /_bots/v1/bots/scout/docs",
      "GET /_bots/v1/bots/scout/docs/d1",
      "POST /_bots/v1/bots/scout/docs",
      "PATCH /_bots/v1/bots/scout/docs/d1",
      "DELETE /_bots/v1/bots/scout/docs/d1",
      "POST /_bots/v1/bots/scout/messages",
    ]);
    expect(calls.some((call) => call.method === "PUT")).toBe(false);
    expect(JSON.parse(calls[3]!.body!)).toEqual({ content: "# Plan 2", updated_by: "user" });
    expect(JSON.parse(calls[5]!.body!).active_panel).toEqual({
      source: "bot_doc",
      doc_id: "d1",
      title: "Plan.md",
      kind: "markdown",
    });
  });
});

describe("fluidBotsClient (workspace UI)", () => {
  it("keeps the workspace UI in demo mode: patch, undo with history, reset", async () => {
    const demo = createDemoFluidBotsStore();
    const initial = await demo.getWorkspaceUI();
    expect(initial.preset).toBe("default");
    expect(initial.sidebar.map((block) => block.type)).toEqual(["places", "bots", "threads"]);
    expect(initial.look.accent).toBe("indigo");

    const founder = await demo.patchWorkspaceUI({ preset: "founder" });
    expect(founder.version).toBe(initial.version + 1);
    expect(founder.sidebar.map((block) => block.type)).toEqual([
      "bots",
      "places",
      "apps",
      "threads",
    ]);
    expect(founder.changed_by?.kind).toBe("preset");
    expect(founder.can_undo).toBe(true);

    const tinted = await demo.patchWorkspaceUI({ look: { accent: "#2563eb", sidebar: "tinted" } });
    expect(tinted.look).toMatchObject({ accent: "#2563EB", sidebar: "tinted" });
    expect(tinted.preset).toBe("founder");

    const undone = await demo.undoWorkspaceUI();
    expect(undone.undone).toBe(true);
    expect(undone.ui.look.accent).toBe("indigo");
    expect(undone.ui.preset).toBe("founder");
    expect(undone.ui.changed_by?.kind).toBe("undo");

    const reset = await demo.resetWorkspaceUI();
    expect(reset.preset).toBe("default");
    expect(reset.changed_by?.kind).toBe("reset");

    // Undo walks back through the history, then says there is nothing left.
    await demo.undoWorkspaceUI();
    await demo.undoWorkspaceUI();
    expect((await demo.undoWorkspaceUI()).undone).toBe(false);
  });

  it("lets a demo bot change the workspace with an undoable change card, and only when asked", async () => {
    const demo = createDemoFluidBotsStore();
    const res = await demo.sendMessage("scout", {
      text: "Switch my sidebar to the founder layout and make it tinted",
    });
    const block = res.reply?.blocks?.find((item) => item.kind === "workspace_change");
    expect(block).toMatchObject({ kind: "workspace_change" });
    const ui = await demo.getWorkspaceUI();
    expect(ui.preset).toBe("founder");
    expect(ui.look.sidebar).toBe("tinted");
    expect(ui.changed_by).toMatchObject({ kind: "bot", label: "Scout" });
    expect(block && block.kind === "workspace_change" ? block.version : 0).toBe(ui.version);

    const ru = await demo.sendMessage("scout", { text: "Настрой интерфейс: акцент #10B981" });
    expect(ru.reply?.blocks?.[0]?.kind).toBe("workspace_change");
    expect((await demo.getWorkspaceUI()).look.accent).toBe("#10B981");

    const before = (await demo.getWorkspaceUI()).version;
    for (const text of [
      "Open the launch plan",
      "Draft a rollout note for Friday",
      "Запусти проверку формы заказа",
      "Ask the developer about the minimal fix",
    ]) {
      const reply = await demo.sendMessage("scout", { text });
      expect(reply.reply?.blocks?.some((item) => item.kind === "workspace_change") ?? false).toBe(
        false,
      );
    }
    expect((await demo.getWorkspaceUI()).version).toBe(before);
  });

  it("calls /v1/workspace/ui over /_bots with GET, PATCH and POST — never PUT", async () => {
    const calls: Array<{ method: string; url: string; body?: string }> = [];
    const ui = {
      version: 3,
      preset: "developer",
      sidebar: [{ id: "places", type: "places" }],
      home: [],
      look: { accent: "graphite", sidebar: "plain", density: "compact", text_size: "m" },
      can_undo: true,
      updated_at: "2026-12-13T00:00:00Z",
    };
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      calls.push({
        method,
        url,
        ...(typeof init?.body === "string" ? { body: init.body } : {}),
      });
      if (url.endsWith("/undo")) return jsonResponse({ ui, undone: true });
      return jsonResponse({ ui });
    }) as unknown as typeof fetch;
    const client = createFluidBotsClient({ baseUrl: "/_bots", fetchImpl, fallbackToDemo: false });

    expect((await client.getWorkspaceUI()).version).toBe(3);
    expect((await client.patchWorkspaceUI({ look: { density: "compact" } })).preset).toBe(
      "developer",
    );
    expect(await client.undoWorkspaceUI()).toMatchObject({ undone: true, ui: { version: 3 } });
    expect((await client.resetWorkspaceUI()).version).toBe(3);

    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      "GET /_bots/v1/workspace/ui",
      "PATCH /_bots/v1/workspace/ui",
      "POST /_bots/v1/workspace/ui/undo",
      "POST /_bots/v1/workspace/ui/reset",
    ]);
    expect(calls.some((call) => call.method === "PUT")).toBe(false);
    expect(JSON.parse(calls[1]!.body!)).toEqual({ look: { density: "compact" } });
    expect(calls[2]!.body).toBe("{}");
    expect(calls[3]!.body).toBe("{}");
  });

  it("streams Wave 1 interim events and queries /v1/board and /v1/bots/{id}/bursts", async () => {
    const encoder = new TextEncoder();
    const interim = {
      text: "Проверяю почту (~10–20 сек).",
      eta: "~10–20 сек",
      tools: ["connector_call"],
      step: 1,
      at: "2026-12-16T10:00:02Z",
    };
    const doneReply = {
      reply: {
        seq: 12,
        id: "m12",
        sender: "bot",
        text: "В почте 2 новых письма.",
        created_at: "2026-12-16T10:00:12Z",
      },
      spawned_tasks: [],
      steered_tasks: [],
      memory_updates: [],
    };
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/messages")) {
        const sseBody = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ interim })}\n\n`));
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({ step: 2, delta: "В почте 2 новых письма." })}\n\n`,
              ),
            );
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ done: doneReply })}\n\n`));
            controller.close();
          },
        });
        return new Response(sseBody, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }
      if (url.endsWith("/v1/board")) {
        return jsonResponse({
          updated_at: "2026-12-16T10:00:00Z",
          bots_count: 2,
          active_count: 3,
          waiting_review_count: 2,
          tasks: [],
          bursts: [],
        });
      }
      if (url.endsWith("/bursts")) {
        return jsonResponse({
          bursts: [
            {
              id: "burst_1",
              bot_id: "scout",
              title: "Аудит",
              task_ids: ["t1", "t2"],
              total: 2,
              done: 1,
              failed: 0,
              cancelled: 0,
              status: "running",
              created_at: "2026-12-16T10:00:00Z",
              updated_at: "2026-12-16T10:01:00Z",
            },
          ],
        });
      }
      return jsonResponse({});
    }) as unknown as typeof fetch;

    const client = createFluidBotsClient({
      baseUrl: "https://bots.example",
      apiKey: "secret",
      fetchImpl,
      fallbackToDemo: false,
    });

    const receivedInterims: unknown[] = [];
    const receivedDeltas: string[] = [];
    const res = await client.sendMessage(
      "scout",
      { text: "Проверь почту" },
      {
        onInterim: (u) => receivedInterims.push(u),
        onDelta: (_step, delta) => receivedDeltas.push(delta),
      },
    );
    expect(receivedInterims).toEqual([interim]);
    expect(receivedDeltas).toEqual(["В почте 2 новых письма."]);
    expect(res.reply?.id).toBe("m12");

    const board = await client.getSharedBoard?.();
    expect(board).toMatchObject({ active_count: 3, waiting_review_count: 2 });

    const bursts = await client.listBursts?.("scout");
    expect(bursts?.map((b) => b.id)).toEqual(["burst_1"]);
  });

  it("reads and patches /v1/workspace/onboarding-journal with versioned optimistic concurrency (409 conflict & no 404 fallback)", async () => {
    const calls: Array<{ method: string; url: string; body?: string }> = [];
    const sampleJournal = {
      schema_version: 1 as const,
      run_id: "run-1",
      bots: {},
      projects_done: false,
      workspace_ui_done: false,
      completed_at: null,
      updated_at: "2026-12-19T20:00:00Z",
    };
    let mode: "ok" | "conflict" | "not_found" = "ok";

    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      calls.push({
        method,
        url,
        ...(typeof init?.body === "string" ? { body: init.body } : {}),
      });
      if (mode === "not_found") {
        return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
      }
      if (method === "GET") {
        return jsonResponse({ version: 2, journal: sampleJournal });
      }
      if (mode === "conflict") {
        return new Response(
          JSON.stringify({
            error: "version_conflict",
            version: 5,
            journal: sampleJournal,
          }),
          { status: 409, headers: { "Content-Type": "application/json" } },
        );
      }
      return jsonResponse({ version: 3, journal: sampleJournal });
    }) as unknown as typeof fetch;

    const client = createFluidBotsClient({
      baseUrl: "/_bots",
      fetchImpl,
      fallbackToDemo: false,
    });

    const loaded = await client.getOnboardingJournal!();
    expect(loaded).toEqual({ version: 2, journal: sampleJournal });

    const saved = await client.saveOnboardingJournal!(sampleJournal, 2);
    expect(saved).toEqual({ version: 3, journal: sampleJournal });
    expect(JSON.parse(calls[1]!.body!)).toEqual({
      expected_version: 2,
      journal: sampleJournal,
    });
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "GET /_bots/v1/workspace/onboarding-journal",
      "PATCH /_bots/v1/workspace/onboarding-journal",
    ]);

    // 409 version_conflict → typed OnboardingJournalVersionConflictError with current version
    mode = "conflict";
    await expect(client.saveOnboardingJournal!(sampleJournal, 2)).rejects.toSatisfy(
      (err: unknown) =>
        isOnboardingJournalVersionConflictError(err) &&
        err.status === 409 &&
        err.currentVersion === 5,
    );

    // 404 propagates directly — NEVER falls back to localStorage or demo
    mode = "not_found";
    await expect(client.getOnboardingJournal!()).rejects.toThrow("HTTP 404");
  });
});
