/**
 * Typed HTTP client for Fluid Bots (`/v1/bots/*`, CONTRACTS.md §2.3) with a
 * stateful local demo fallback when the live Fluid Bots service URL is not
 * configured or unreachable.
 *
 * A live service that answers `401` never falls back to demo data: the client
 * throws {@link FluidBotsAuthRequiredError} so the screen can ask for the bot
 * access key. The key lives only in this browser (sessionStorage, or
 * localStorage when the person asks to be remembered) — never in the bundle.
 *
 * @module uno2/fluidBotsClient
 */
import type {
  BotMemoryResponse,
  BotMessage,
  BotProfile,
  BotStreamResponse,
  BotTask,
  BotTaskDetailResponse,
  CreateBotInput,
  ImportHermesInput,
  MemoryFact,
  SendBotMessageInput,
  SendBotMessageResponse,
  SteerTaskInput,
  UpdateBotInput,
} from "./types";

export const FLUID_BOTS_URL_STORAGE_KEY = "uno2:fluid-bots-url";
export const FLUID_BOTS_KEY_STORAGE_KEY = "uno2:fluid-bots-key";

export type ClientTransportMode = "live" | "demo" | "auth_required";

/** The live bot service refused the request: no access key, or a wrong one. */
export class FluidBotsAuthRequiredError extends Error {
  readonly status: number;
  /** A key was sent and the service still refused it. */
  readonly keyRejected: boolean;
  constructor(status: number, keyRejected: boolean) {
    super(keyRejected ? "That access key didn't work." : "This bot service needs an access key.");
    this.name = "FluidBotsAuthRequiredError";
    this.status = status;
    this.keyRejected = keyRejected;
  }
}

export function isFluidBotsAuthRequiredError(error: unknown): error is FluidBotsAuthRequiredError {
  return error instanceof FluidBotsAuthRequiredError;
}

export interface FluidBotsClientOptions {
  readonly baseUrl?: string | null | undefined;
  readonly apiKey?: string | null | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly fallbackToDemo?: boolean | undefined;
  readonly authToken?: string | null | undefined;
}

export interface FluidBotsClient {
  readonly getMode: () => ClientTransportMode;
  readonly getBaseUrl: () => string | null;
  readonly getApiKey: () => string | null;
  readonly listBots: () => Promise<readonly BotProfile[]>;
  readonly createBot: (input: CreateBotInput) => Promise<BotProfile>;
  readonly updateBot: (botId: string, patch: UpdateBotInput) => Promise<BotProfile>;
  readonly deleteBot: (botId: string) => Promise<void>;
  readonly getStream: (
    botId: string,
    params?: { readonly limit?: number; readonly before?: number },
  ) => Promise<BotStreamResponse>;
  readonly sendMessage: (
    botId: string,
    input: SendBotMessageInput,
  ) => Promise<SendBotMessageResponse>;
  readonly listTasks: (botId: string) => Promise<readonly BotTask[]>;
  readonly getTask: (botId: string, taskId: string) => Promise<BotTaskDetailResponse>;
  readonly steerTask: (botId: string, taskId: string, input: SteerTaskInput) => Promise<BotTask>;
  readonly getMemory: (botId: string) => Promise<BotMemoryResponse>;
  readonly importHermes: (input: ImportHermesInput) => Promise<BotProfile>;
}

function normalizeBaseUrl(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim() ?? "";
  return trimmed ? trimmed.replace(/\/+$/, "") : null;
}

function normalizeApiKey(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim() ?? "";
  return trimmed || null;
}

export interface FluidBotsUrlParams {
  readonly botsUrl: string | null;
  readonly botsKey: string | null;
}

/**
 * Reads `?botsUrl=...&botsKey=...` from the current URL query string (or a
 * provided search string). The URL is persisted to localStorage; the key only
 * to sessionStorage, and it is removed from the address bar right away so it
 * does not linger in history or screenshots.
 */
export function syncFluidBotsParamsFromUrl(search?: string): FluidBotsUrlParams {
  const rawSearch =
    search !== undefined ? search : typeof window !== "undefined" ? window.location.search : "";
  if (!rawSearch) {
    return { botsUrl: null, botsKey: null };
  }

  let botsUrl: string | null = null;
  let botsKey: string | null = null;
  try {
    const params = new URLSearchParams(rawSearch);
    botsUrl = normalizeBaseUrl(params.get("botsUrl"));
    botsKey = normalizeApiKey(params.get("botsKey"));
  } catch {
    return { botsUrl: null, botsKey: null };
  }

  if (typeof window !== "undefined") {
    try {
      if (botsUrl) {
        window.localStorage.setItem(FLUID_BOTS_URL_STORAGE_KEY, botsUrl);
      }
      if (botsKey) {
        window.sessionStorage.setItem(FLUID_BOTS_KEY_STORAGE_KEY, botsKey);
      }
    } catch {
      // ignore storage errors
    }
    if (botsKey && search === undefined) {
      stripBotsKeyFromAddressBar();
    }
  }

  return { botsUrl, botsKey };
}

function stripBotsKeyFromAddressBar(): void {
  try {
    const url = new URL(window.location.href);
    if (!url.searchParams.has("botsKey")) return;
    url.searchParams.delete("botsKey");
    window.history.replaceState(window.history.state, "", url.toString());
  } catch {
    // ignore: no history API (tests, embedded views)
  }
}

function readStorage(kind: "localStorage" | "sessionStorage", key: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window[kind]?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

/**
 * Saves the bot access key for this browser tab (sessionStorage). With
 * `remember`, it is also kept in localStorage across restarts.
 */
export function saveFluidBotsApiKey(key: string, options: { readonly remember: boolean }): void {
  const normalized = normalizeApiKey(key);
  if (typeof window === "undefined" || !normalized) return;
  try {
    window.sessionStorage.setItem(FLUID_BOTS_KEY_STORAGE_KEY, normalized);
    if (options.remember) {
      window.localStorage.setItem(FLUID_BOTS_KEY_STORAGE_KEY, normalized);
    } else {
      window.localStorage.removeItem(FLUID_BOTS_KEY_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

/** Forgets the bot access key everywhere in this browser. */
export function clearFluidBotsApiKey(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(FLUID_BOTS_KEY_STORAGE_KEY);
    window.localStorage.removeItem(FLUID_BOTS_KEY_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

/** True when the key is kept across browser restarts (localStorage). */
export function isFluidBotsApiKeyRemembered(): boolean {
  return normalizeApiKey(readStorage("localStorage", FLUID_BOTS_KEY_STORAGE_KEY)) !== null;
}

/**
 * Bot service URL: `?botsUrl=` → localStorage override → build-time
 * `VITE_FLUID_BOTS_URL` → none (demo).
 */
export function resolveFluidBotsBaseUrl(explicit?: string | null): string | null {
  if (explicit !== undefined) {
    return normalizeBaseUrl(explicit);
  }
  const fromUrl = syncFluidBotsParamsFromUrl().botsUrl;
  if (fromUrl) return fromUrl;

  const stored = normalizeBaseUrl(readStorage("localStorage", FLUID_BOTS_URL_STORAGE_KEY));
  if (stored) return stored;

  return normalizeBaseUrl(
    (import.meta.env as Record<string, string | undefined> | undefined)?.VITE_FLUID_BOTS_URL,
  );
}

/**
 * Bot access key: `?botsKey=` → sessionStorage → localStorage (remembered).
 * Deliberately never read from build-time env — a key in the bundle would be
 * public to anyone who loads the page.
 */
export function resolveFluidBotsApiKey(explicit?: string | null): string | null {
  if (explicit !== undefined) {
    return normalizeApiKey(explicit);
  }
  const fromUrl = syncFluidBotsParamsFromUrl().botsKey;
  if (fromUrl) return fromUrl;

  return (
    normalizeApiKey(readStorage("sessionStorage", FLUID_BOTS_KEY_STORAGE_KEY)) ??
    normalizeApiKey(readStorage("localStorage", FLUID_BOTS_KEY_STORAGE_KEY))
  );
}

export function isActiveBotTask(task: Pick<BotTask, "status">): boolean {
  return task.status === "queued" || task.status === "running" || task.status === "waiting_user";
}

function slugifyId(name: string): string {
  const ascii = name
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-+|-+$/g, "");
  return ascii || `bot-${Math.random().toString(36).slice(2, 7)}`;
}

interface DemoBotRecord {
  profile: BotProfile;
  messages: BotMessage[];
  tasks: BotTask[];
  memory: Record<string, { updated_at: string; facts: MemoryFact[] }>;
}

function seedDemoBots(): Map<string, DemoBotRecord> {
  const now = "2026-12-10T14:00:00Z";
  const jarvis: DemoBotRecord = {
    profile: {
      id: "jarvis",
      name: "Jarvis",
      emoji: "🧠",
      role: "Your main assistant. Answers right away and hands longer work to background tasks.",
      projects: ["uno-2.0", "uno-work-app", "fishcode"],
      allowed_computers: ["*"],
      model_roles: { voice: "voice", worker: "coder", distill: "distill" },
      telegram: { username: "@misha_jarvis_bot", chat_id: "395001", connected: true },
      engine: "fluid",
      created_at: "2026-12-01T09:00:00Z",
      updated_at: now,
    },
    messages: [
      {
        seq: 1,
        id: "msg_j_1",
        sender: "user",
        text: "Find out why the VPS at 158.255.3.32 keeps asking to update Uno Work to 0.0.205, and fix it.",
        created_at: "2026-12-10T13:42:00Z",
      },
      {
        seq: 2,
        id: "msg_j_2",
        sender: "bot",
        text: "On it. I started a background task to trace the version check on that VPS and will tell you what I find. The VPS itself keeps working in the meantime.",
        task_ids: ["task_j_protocol"],
        route: {
          source_id: "aisrc_gemini_personal",
          provider: "gemini",
          model: "gemini-3-flash",
          role: "voice",
        },
        created_at: "2026-12-10T13:42:02Z",
      },
      {
        seq: 3,
        id: "msg_j_3",
        sender: "user",
        text: "Also render a preview of the Uno Cut project. The footage is on my MacBook.",
        created_at: "2026-12-10T13:55:00Z",
      },
      {
        seq: 4,
        id: "msg_j_4",
        sender: "bot",
        text: "Rendering now. I'm reading the clips from your MacBook and rendering on four cloud workers, so your always-on computer stays free.\n\nOne question before the final pass: H.265 10-bit or ProRes Proxy?",
        task_ids: ["task_j_render"],
        route: {
          source_id: "aisrc_gemini_personal",
          provider: "gemini",
          model: "gemini-3-flash",
          role: "voice",
        },
        created_at: "2026-12-10T13:55:01Z",
      },
    ],
    tasks: [
      {
        id: "task_j_protocol",
        bot_id: "jarvis",
        title: "Fix VPS version check",
        project: "uno-work-app",
        mode: "focused",
        status: "running",
        role_tier: "coder",
        target_hand: "computer:macbook-pro",
        rules: [
          "Check the connection protocol, not the app version",
          "Keep the existing tests passing",
          "No colored side stripes in the interface",
        ],
        summary: "Checking the update notice · 3 of 4 steps done",
        artifact_urls: ["https://drive.uno4.me/traces/jarvis/task_j_protocol.json"],
        steering_queue: ["Keep older computers working too"],
        created_at: "2026-12-10T13:42:02Z",
        updated_at: "2026-12-10T13:58:00Z",
      },
      {
        id: "task_j_render",
        bot_id: "jarvis",
        title: "Uno Cut 4K proxy",
        project: "uno-2.0",
        mode: "focused",
        status: "waiting_user",
        role_tier: "deep",
        target_hand: "ephemeral",
        rules: ["Use only spare cloud hours", "Save the result to Uno Drive"],
        summary: "Waiting for you: H.265 10-bit or ProRes Proxy?",
        artifact_urls: ["https://drive.uno4.me/traces/jarvis/task_j_render.log"],
        steering_queue: [],
        created_at: "2026-12-10T13:55:02Z",
        updated_at: "2026-12-10T13:59:10Z",
      },
      {
        id: "task_j_distill",
        bot_id: "jarvis",
        title: "Nightly memory cleanup",
        project: "uno-2.0",
        mode: "micro",
        status: "done",
        role_tier: "voice",
        target_hand: "spark",
        rules: ["Keep only lasting decisions"],
        summary: "Saved 3 notes to uno-2.0",
        artifact_urls: ["https://drive.uno4.me/traces/jarvis/task_j_distill.json"],
        steering_queue: [],
        created_at: "2026-12-10T10:00:00Z",
        updated_at: "2026-12-10T10:00:08Z",
      },
    ],
    memory: {
      bot: {
        updated_at: now,
        facts: [
          {
            id: "mem_b_1",
            kind: "preference",
            text: "Prefers short summaries and quick multiple-choice questions for product decisions.",
            source_seq: 2,
            updated_at: now,
          },
          {
            id: "mem_b_2",
            kind: "convention",
            text: "No colored side stripes on cards or banners.",
            source_seq: 2,
            updated_at: now,
          },
        ],
      },
      "project:uno-2.0": {
        updated_at: now,
        facts: [
          {
            id: "mem_p_1",
            kind: "decision",
            text: "The sidebar has four places: Bots, Apps, AI and Computers.",
            source_seq: 2,
            updated_at: now,
          },
          {
            id: "mem_p_2",
            kind: "decision",
            text: "Any Mac or VPS connects with one command and doesn't depend on the app version.",
            source_seq: 2,
            updated_at: now,
          },
          {
            id: "mem_p_3",
            kind: "fact",
            text: "Cloud workers only use spare hours and never touch the always-on computer.",
            source_seq: 4,
            updated_at: now,
          },
        ],
      },
    },
  };

  const cloudBot: DemoBotRecord = {
    profile: {
      id: "uno-cloud",
      name: "Uno Cloud",
      emoji: "☁️",
      role: "Watches your cloud hours, the always-on computer and storage.",
      projects: ["fishcode", "uno-console", "spark-engine"],
      allowed_computers: ["computer:harness-box", "spark", "ephemeral"],
      model_roles: { voice: "voice", worker: "deep", distill: "distill" },
      engine: "fluid",
      created_at: "2026-12-03T11:00:00Z",
      updated_at: now,
    },
    messages: [
      {
        seq: 1,
        id: "msg_c_1",
        sender: "bot",
        text: "Your Plus plan includes 2,000 cloud hours a month. The always-on computer uses 730, which leaves about 1,128 hours for renders and builds.",
        route: {
          source_id: "aisrc_gemini_personal",
          provider: "gemini",
          model: "gemini-3-flash",
          role: "voice",
        },
        created_at: "2026-12-10T12:15:00Z",
      },
    ],
    tasks: [
      {
        id: "task_c_pool",
        bot_id: "uno-cloud",
        title: "Check the spare-hours limit",
        project: "fishcode",
        mode: "focused",
        status: "running",
        role_tier: "deep",
        target_hand: "ephemeral",
        rules: [
          "One cloud hour = the larger of vCPUs and GB of RAM",
          "Never use the always-on reserve",
        ],
        summary: "Running the billing tests",
        artifact_urls: ["https://drive.uno4.me/traces/uno-cloud/task_c_pool.log"],
        steering_queue: [],
        created_at: "2026-12-10T13:30:00Z",
        updated_at: "2026-12-10T13:57:00Z",
      },
    ],
    memory: {
      bot: {
        updated_at: now,
        facts: [
          {
            id: "mem_cb_1",
            kind: "fact",
            text: "Usage beyond the plan costs $0.02 per cloud hour.",
            updated_at: now,
          },
        ],
      },
      "project:fishcode": {
        updated_at: now,
        facts: [
          {
            id: "mem_cf_1",
            kind: "convention",
            text: "Balance changes always go through recorded transactions.",
            updated_at: now,
          },
        ],
      },
    },
  };

  const cutBot: DemoBotRecord = {
    profile: {
      id: "uno-cut",
      name: "Uno Cut",
      emoji: "🎬",
      role: "Edits video from footage on your Mac and renders it in the cloud.",
      projects: ["uno-cut"],
      allowed_computers: ["computer:macbook-pro", "ephemeral", "spark"],
      model_roles: { voice: "voice", worker: "coder", distill: "distill" },
      engine: "fluid",
      created_at: "2026-12-05T15:00:00Z",
      updated_at: now,
    },
    messages: [
      {
        seq: 1,
        id: "msg_cut_1",
        sender: "bot",
        text: "Ready to edit. I can see the footage on your MacBook Pro, and 15 render workers are free.",
        route: {
          source_id: "aisrc_gemini_personal",
          provider: "gemini",
          model: "gemini-3-flash",
          role: "voice",
        },
        created_at: "2026-12-10T11:20:00Z",
      },
    ],
    tasks: [],
    memory: {
      bot: {
        updated_at: now,
        facts: [
          {
            id: "mem_cut_1",
            kind: "preference",
            text: "Draft proxies in 1080p; final renders in 4K H.265 10-bit, saved to Uno Drive.",
            updated_at: now,
          },
        ],
      },
    },
  };

  const opsBot: DemoBotRecord = {
    profile: {
      id: "ops-infra",
      name: "Ops & Infra",
      emoji: "🛡️",
      role: "Keeps servers healthy and watches your connected computers.",
      projects: ["infra", "uno-work-app"],
      allowed_computers: ["computer:harness-box", "computer:contabo-eu", "spark"],
      model_roles: { voice: "voice", worker: "coder", distill: "distill" },
      engine: "fluid",
      created_at: "2026-12-06T08:00:00Z",
      updated_at: now,
    },
    messages: [
      {
        seq: 1,
        id: "msg_ops_1",
        sender: "bot",
        text: "All 3 computers are reachable. harness-box runs your AI accounts only and never runs project code.",
        route: {
          source_id: "aisrc_gemini_personal",
          provider: "gemini",
          model: "gemini-3-flash",
          role: "voice",
        },
        created_at: "2026-12-10T09:10:00Z",
      },
    ],
    tasks: [],
    memory: {
      bot: {
        updated_at: now,
        facts: [
          {
            id: "mem_ops_1",
            kind: "convention",
            text: "harness-box never runs project code — only your signed-in AI accounts.",
            updated_at: now,
          },
        ],
      },
    },
  };

  return new Map([
    [jarvis.profile.id, jarvis],
    [cloudBot.profile.id, cloudBot],
    [cutBot.profile.id, cutBot],
    [opsBot.profile.id, opsBot],
  ]);
}

function shouldSpawnDemoTask(text: string): boolean {
  return /(сделай|запусти|почини|проверь|рендер|собери|разверни|обнови|исправь|build|fix|run|deploy|test|check|render)/i.test(
    text,
  );
}

function parseHermesMemoryFacts(memoryMd: string | undefined, now: string): MemoryFact[] {
  if (!memoryMd?.trim()) return [];
  return memoryMd
    .split("\n")
    .map((line) => line.replace(/^\s*[-*•]\s*/, "").trim())
    .filter((line) => line.length >= 6 && !line.startsWith("#"))
    .slice(0, 12)
    .map((text, index) => ({
      id: `mem_hermes_${index + 1}`,
      kind: index === 0 ? "decision" : "fact",
      text,
      updated_at: now,
    }));
}

export function createDemoFluidBotsStore(): FluidBotsClient {
  const bots = seedDemoBots();

  const requireBot = (botId: string): DemoBotRecord => {
    const rec = bots.get(botId);
    if (!rec) throw new Error(`Bot "${botId}" not found.`);
    return rec;
  };

  return {
    getMode: () => "demo",
    getBaseUrl: () => null,
    getApiKey: () => null,
    async listBots() {
      return [...bots.values()].map((entry) => entry.profile);
    },
    async createBot(input) {
      const now = new Date().toISOString();
      const baseId = slugifyId(input.name);
      let id = baseId;
      let n = 2;
      while (bots.has(id)) {
        id = `${baseId}-${n}`;
        n += 1;
      }
      const profile: BotProfile = {
        id,
        name: input.name.trim(),
        emoji: input.emoji?.trim() || "🤖",
        role: input.role.trim(),
        projects: input.projects?.filter(Boolean) ?? [],
        allowed_computers: input.allowed_computers?.length ? [...input.allowed_computers] : ["*"],
        model_roles: {
          voice: "voice",
          worker: input.worker_tier ?? "coder",
          distill: "distill",
        },
        engine: "fluid",
        created_at: now,
        updated_at: now,
      };
      bots.set(id, {
        profile,
        messages: [
          {
            seq: 1,
            id: `msg_${id}_welcome`,
            sender: "bot",
            text: `Hi, I'm ${profile.name}. Write here anytime — I answer right away and hand longer work to background tasks.`,
            route: { provider: "gemini", model: "gemini-3-flash", role: "voice" },
            created_at: now,
          },
        ],
        tasks: [],
        memory: {
          bot: {
            updated_at: now,
            facts: [
              {
                id: `mem_${id}_role`,
                kind: "convention",
                text: `Role: ${profile.role}`,
                updated_at: now,
              },
            ],
          },
        },
      });
      return profile;
    },
    async updateBot(botId, patch) {
      const rec = requireBot(botId);
      const now = new Date().toISOString();
      rec.profile = {
        ...rec.profile,
        ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
        ...(patch.emoji !== undefined ? { emoji: patch.emoji.trim() || rec.profile.emoji } : {}),
        ...(patch.role !== undefined ? { role: patch.role.trim() } : {}),
        ...(patch.projects !== undefined ? { projects: [...patch.projects] } : {}),
        ...(patch.allowed_computers !== undefined
          ? { allowed_computers: [...patch.allowed_computers] }
          : {}),
        ...(patch.worker_tier !== undefined
          ? { model_roles: { ...rec.profile.model_roles, worker: patch.worker_tier } }
          : {}),
        updated_at: now,
      };
      return rec.profile;
    },
    async deleteBot(botId) {
      bots.delete(botId);
    },
    async getStream(botId, params) {
      const rec = requireBot(botId);
      const limit = params?.limit ?? 50;
      const filtered =
        params?.before !== undefined
          ? rec.messages.filter((msg) => msg.seq < params.before!)
          : rec.messages;
      return {
        messages: filtered.slice(-limit),
        active_tasks: rec.tasks.filter(isActiveBotTask),
      };
    },
    async sendMessage(botId, input) {
      const rec = requireBot(botId);
      const now = new Date().toISOString();
      const nextSeq = (rec.messages.at(-1)?.seq ?? 0) + 1;
      const userMsg: BotMessage = {
        seq: nextSeq,
        id: `msg_${botId}_${nextSeq}`,
        sender: "user",
        text: input.text.trim(),
        created_at: now,
      };
      rec.messages = [...rec.messages, userMsg];

      const spawned: BotTask[] = [];
      if (shouldSpawnDemoTask(input.text)) {
        const taskId = `task_${botId}_${Date.now().toString(36)}`;
        const project = input.project_hint || rec.profile.projects[0];
        const task: BotTask = {
          id: taskId,
          bot_id: botId,
          title: input.text.trim().slice(0, 72),
          ...(project ? { project } : {}),
          mode: "focused",
          status: "running",
          role_tier: rec.profile.model_roles.worker,
          target_hand: rec.profile.allowed_computers.includes("*")
            ? "ephemeral"
            : (rec.profile.allowed_computers[0] ?? "spark"),
          rules: ["One focused session", "Report a short summary when done"],
          summary: "Started · gathering context",
          artifact_urls: [`https://drive.uno4.me/traces/${botId}/${taskId}.json`],
          steering_queue: [],
          created_at: now,
          updated_at: now,
        };
        rec.tasks = [task, ...rec.tasks];
        spawned.push(task);
      }

      const botSeq = nextSeq + 1;
      const reply: BotMessage = {
        seq: botSeq,
        id: `msg_${botId}_${botSeq}`,
        sender: "bot",
        text:
          spawned.length > 0
            ? `On it. I started "${spawned[0]!.title}" in the background — you can steer it while it runs.`
            : `Noted. If you want me to do something on a computer, just say so and I'll start a task for it.`,
        ...(spawned.length > 0 ? { task_ids: spawned.map((item) => item.id) } : {}),
        route: {
          source_id: "aisrc_gemini_personal",
          provider: "gemini",
          model: "gemini-3-flash",
          role: "voice",
        },
        created_at: now,
      };
      rec.messages = [...rec.messages, reply];

      return {
        reply,
        spawned_tasks: spawned,
        steered_tasks: [],
        memory_updates: [],
      };
    },
    async listTasks(botId) {
      return [...requireBot(botId).tasks];
    },
    async getTask(botId, taskId) {
      const rec = requireBot(botId);
      const task = rec.tasks.find((item) => item.id === taskId);
      if (!task) throw new Error(`Task "${taskId}" not found.`);
      return {
        task,
        ...(task.artifact_urls?.[0] ? { trace_url: task.artifact_urls[0] } : {}),
      };
    },
    async steerTask(botId, taskId, input) {
      const rec = requireBot(botId);
      const now = new Date().toISOString();
      const index = rec.tasks.findIndex((item) => item.id === taskId);
      if (index === -1) throw new Error(`Task "${taskId}" not found.`);
      const existing = rec.tasks[index]!;
      const next: BotTask = input.cancel
        ? {
            ...existing,
            status: "cancelled",
            summary: input.text.trim() || "Stopped by you",
            updated_at: now,
          }
        : {
            ...existing,
            status: existing.status === "waiting_user" ? "running" : existing.status,
            steering_queue: [...(existing.steering_queue ?? []), input.text.trim()],
            summary: `Steer received: ${input.text.trim()}`,
            updated_at: now,
          };
      rec.tasks = rec.tasks.map((item, i) => (i === index ? next : item));
      return next;
    },
    async getMemory(botId) {
      const rec = requireBot(botId);
      const scopes = Object.fromEntries(
        Object.entries(rec.memory).map(([scope, data]) => [
          scope,
          { scope, updated_at: data.updated_at, facts: [...data.facts] },
        ]),
      );
      const index = Object.entries(rec.memory).map(([scope, data]) => ({
        scope,
        summary:
          data.facts
            .slice(0, 2)
            .map((fact) => fact.text)
            .join(" · ") || "Empty",
        fact_count: data.facts.length,
        updated_at: data.updated_at,
      }));
      return { index, scopes };
    },
    async importHermes(input) {
      const now = new Date().toISOString();
      const lines = input.soul_md
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
      const firstBodyLine = lines.find((line) => !line.startsWith("#"));
      const firstLine =
        firstBodyLine ?? lines[0]?.replace(/^#+\s*/, "").trim() ?? "Imported from Hermes";
      const profile = await this.createBot({
        name: input.name,
        emoji: input.emoji ?? "🕊️",
        role: firstLine.slice(0, 180),
        projects: input.projects ?? [],
      });
      const rec = requireBot(profile.id);
      const importedFacts = parseHermesMemoryFacts(input.memory_md, now);
      if (importedFacts.length > 0) {
        rec.memory.bot = {
          updated_at: now,
          facts: [...(rec.memory.bot?.facts ?? []), ...importedFacts],
        };
      }
      rec.messages = [
        ...rec.messages,
        {
          seq: (rec.messages.at(-1)?.seq ?? 0) + 1,
          id: `msg_${profile.id}_hermes`,
          sender: "system",
          text: `Imported from Hermes with ${importedFacts.length} memory notes.`,
          created_at: now,
        },
      ];
      return profile;
    },
  };
}

export function createFluidBotsClient(options: FluidBotsClientOptions = {}): FluidBotsClient {
  const baseUrl = resolveFluidBotsBaseUrl(options.baseUrl);
  const apiKey = resolveFluidBotsApiKey(options.apiKey);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const fallbackToDemo = options.fallbackToDemo ?? true;
  const demo = createDemoFluidBotsStore();
  let mode: ClientTransportMode = baseUrl ? "live" : "demo";

  const requestJson = async <T>(
    path: string,
    init: RequestInit,
    fallback: () => Promise<T>,
  ): Promise<T> => {
    if (!baseUrl) {
      mode = "demo";
      return fallback();
    }
    const headers = new Headers(init.headers);
    if (init.body !== undefined && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
    if (options.authToken) {
      headers.set("Authorization", `Bearer ${options.authToken}`);
    }
    if (apiKey) {
      headers.set("X-Bot-Api-Key", apiKey);
    }

    let response: Response;
    try {
      response = await fetchImpl(`${baseUrl}${path}`, { ...init, headers });
    } catch (error) {
      // Offline / unreachable (a CORS refusal looks the same to the page).
      if (fallbackToDemo) {
        mode = "demo";
        return fallback();
      }
      throw error;
    }

    // The service is there and wants a key: ask for it, never fake bots.
    if (response.status === 401) {
      mode = "auth_required";
      throw new FluidBotsAuthRequiredError(response.status, Boolean(apiKey));
    }
    if (!response.ok) {
      if (fallbackToDemo && (response.status === 404 || response.status >= 500)) {
        mode = "demo";
        return fallback();
      }
      const detail = await response.text().catch(() => "");
      throw new Error(detail ? `HTTP ${response.status}: ${detail}` : `HTTP ${response.status}`);
    }
    mode = "live";
    if (response.status === 204) return undefined as T;
    return (await response.json()) as T;
  };

  return {
    getMode: () => mode,
    getBaseUrl: () => baseUrl,
    getApiKey: () => apiKey,
    async listBots() {
      const data = await requestJson<{ readonly bots: readonly BotProfile[] }>(
        "/v1/bots",
        { method: "GET" },
        async () => ({ bots: await demo.listBots() }),
      );
      return data.bots;
    },
    async createBot(input) {
      const payload = {
        ...input,
        ...(input.worker_tier
          ? {
              model_roles: {
                voice: "voice" as const,
                worker: input.worker_tier,
                distill: "distill" as const,
              },
            }
          : {}),
      };
      const data = await requestJson<BotProfile | { readonly bot: BotProfile }>(
        "/v1/bots",
        { method: "POST", body: JSON.stringify(payload) },
        () => demo.createBot(input),
      );
      return "bot" in data ? data.bot : data;
    },
    async updateBot(botId, patch) {
      const payload = {
        ...patch,
        ...(patch.worker_tier
          ? {
              model_roles: {
                voice: "voice" as const,
                worker: patch.worker_tier,
                distill: "distill" as const,
              },
            }
          : {}),
      };
      const data = await requestJson<BotProfile | { readonly bot: BotProfile }>(
        `/v1/bots/${encodeURIComponent(botId)}`,
        { method: "PATCH", body: JSON.stringify(payload) },
        () => demo.updateBot(botId, patch),
      );
      return "bot" in data ? data.bot : data;
    },
    deleteBot(botId) {
      return requestJson<void>(`/v1/bots/${encodeURIComponent(botId)}`, { method: "DELETE" }, () =>
        demo.deleteBot(botId),
      );
    },
    getStream(botId, params) {
      const search = new URLSearchParams();
      if (params?.limit !== undefined) search.set("limit", String(params.limit));
      if (params?.before !== undefined) search.set("before", String(params.before));
      const qs = search.toString();
      return requestJson<BotStreamResponse>(
        `/v1/bots/${encodeURIComponent(botId)}/stream${qs ? `?${qs}` : ""}`,
        { method: "GET" },
        () => demo.getStream(botId, params),
      );
    },
    sendMessage(botId, input) {
      return requestJson<SendBotMessageResponse>(
        `/v1/bots/${encodeURIComponent(botId)}/messages`,
        { method: "POST", body: JSON.stringify(input) },
        () => demo.sendMessage(botId, input),
      );
    },
    async listTasks(botId) {
      const data = await requestJson<{ readonly tasks: readonly BotTask[] }>(
        `/v1/bots/${encodeURIComponent(botId)}/tasks`,
        { method: "GET" },
        async () => ({ tasks: await demo.listTasks(botId) }),
      );
      return data.tasks;
    },
    getTask(botId, taskId) {
      return requestJson<BotTaskDetailResponse>(
        `/v1/bots/${encodeURIComponent(botId)}/tasks/${encodeURIComponent(taskId)}`,
        { method: "GET" },
        () => demo.getTask(botId, taskId),
      );
    },
    async steerTask(botId, taskId, input) {
      const data = await requestJson<BotTask | { readonly task: BotTask }>(
        `/v1/bots/${encodeURIComponent(botId)}/tasks/${encodeURIComponent(taskId)}/steer`,
        { method: "POST", body: JSON.stringify(input) },
        () => demo.steerTask(botId, taskId, input),
      );
      return "task" in data ? data.task : data;
    },
    async getMemory(botId) {
      type ScopedIndexEntry = {
        readonly scope: string;
        readonly summary: string;
        readonly count?: number;
        readonly fact_count?: number;
        readonly updated_at: string;
      };
      type ScopedIndexEnvelope = {
        readonly scopes?: Readonly<Record<string, ScopedIndexEntry>>;
      };
      const raw = await requestJson<
        | BotMemoryResponse
        | {
            readonly index: ScopedIndexEnvelope;
            readonly scopes: BotMemoryResponse["scopes"];
          }
      >(`/v1/bots/${encodeURIComponent(botId)}/memory`, { method: "GET" }, () =>
        demo.getMemory(botId),
      );
      if (Array.isArray(raw.index)) {
        return raw as BotMemoryResponse;
      }
      const envelope = raw.index as ScopedIndexEnvelope | undefined;
      const index = Object.values(envelope?.scopes ?? {}).map((entry) => ({
        scope: entry.scope,
        summary: entry.summary,
        fact_count: entry.fact_count ?? entry.count ?? 0,
        updated_at: entry.updated_at,
      }));
      return {
        index,
        scopes: raw.scopes ?? {},
      };
    },
    async importHermes(input) {
      const data = await requestJson<BotProfile | { readonly bot: BotProfile }>(
        "/v1/bots/import-hermes",
        { method: "POST", body: JSON.stringify(input) },
        () => demo.importHermes(input),
      );
      return "bot" in data ? data.bot : data;
    },
  };
}

let sharedFluidBotsClient: FluidBotsClient | null = null;

export function resetSharedFluidBotsClient(): void {
  sharedFluidBotsClient = null;
}

export function getSharedFluidBotsClient(): FluidBotsClient {
  const nextUrl = resolveFluidBotsBaseUrl();
  const nextKey = resolveFluidBotsApiKey();
  if (
    !sharedFluidBotsClient ||
    sharedFluidBotsClient.getBaseUrl() !== nextUrl ||
    sharedFluidBotsClient.getApiKey() !== nextKey
  ) {
    sharedFluidBotsClient = createFluidBotsClient({
      baseUrl: nextUrl,
      apiKey: nextKey,
    });
  }
  return sharedFluidBotsClient;
}
