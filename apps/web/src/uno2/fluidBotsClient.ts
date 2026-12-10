/**
 * Typed HTTP client for Fluid Bots (`/v1/bots/*`, CONTRACTS.md §2.3) with a
 * stateful local demo fallback when the live Fluid Bots service URL is not
 * configured or unreachable.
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

export type ClientTransportMode = "live" | "demo";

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
 * provided search string) and persists non-empty values into localStorage so
 * subsequent navigations stay connected to the live Fluid Bot service.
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
        window.localStorage.setItem(FLUID_BOTS_KEY_STORAGE_KEY, botsKey);
      }
    } catch {
      // ignore storage errors
    }
  }

  return { botsUrl, botsKey };
}

export function resolveFluidBotsBaseUrl(explicit?: string | null): string | null {
  if (explicit !== undefined) {
    return normalizeBaseUrl(explicit);
  }
  const fromUrl = syncFluidBotsParamsFromUrl().botsUrl;
  if (fromUrl) return fromUrl;

  const envUrl = normalizeBaseUrl(
    (import.meta.env as Record<string, string | undefined> | undefined)?.VITE_FLUID_BOTS_URL,
  );
  if (envUrl) return envUrl;
  if (typeof window !== "undefined") {
    try {
      const stored = normalizeBaseUrl(window.localStorage.getItem(FLUID_BOTS_URL_STORAGE_KEY));
      if (stored) return stored;
    } catch {
      // ignore storage errors
    }
  }
  return null;
}

export function resolveFluidBotsApiKey(explicit?: string | null): string | null {
  if (explicit !== undefined) {
    return normalizeApiKey(explicit);
  }
  const fromUrl = syncFluidBotsParamsFromUrl().botsKey;
  if (fromUrl) return fromUrl;

  const envKey = normalizeApiKey(
    (import.meta.env as Record<string, string | undefined> | undefined)?.VITE_FLUID_BOTS_KEY,
  );
  if (envKey) return envKey;
  if (typeof window !== "undefined") {
    try {
      const stored = normalizeApiKey(window.localStorage.getItem(FLUID_BOTS_KEY_STORAGE_KEY));
      if (stored) return stored;
    } catch {
      // ignore storage errors
    }
  }
  return null;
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
      name: "Джарвис",
      emoji: "🧠",
      role: "Главный координатор Uno: мгновенный голос на Gemini, запускает сфокусированные задачи в облаке и на Mac.",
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
        text: "Проверь, почему на VPS 158.255.3.32 просит обновить Uno Work до 0.0.205, и подготовь перевод на hand_protocol_v1.",
        created_at: "2026-12-10T13:42:00Z",
      },
      {
        seq: 2,
        id: "msg_j_2",
        sender: "bot",
        text: "Понял! Ответил сразу из микротреда и запустил сфокусированную задачу на разбор версий + тонкого коннекта. Параллельно проверил пул AI Sources — Gemini Ultra готов.",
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
        text: "Ещё прогони рендер превью в Uno Cut через эфемерную ферму, исходники лежат на MacBook.",
        created_at: "2026-12-10T13:55:00Z",
      },
      {
        seq: 4,
        id: "msg_j_4",
        sender: "bot",
        text: "Запустил задачу рендера: прокси-клипы забираю с `computer:macbook-pro`, сборка идёт на 4 эфемерных ВМ из свободного пула часов (резерв Always-On не трогаем).",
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
        title: "Отвязать VPS от клиентского релиза 0.0.205",
        project: "uno-work-app",
        mode: "focused",
        status: "running",
        role_tier: "coder",
        target_hand: "computer:macbook-pro",
        rules: [
          "Проверять только hand_protocol_v1, не patch-версию клиента",
          "Не ломать существующие unit-тесты versionSkew и staleBundle",
          "Без цветной полосы сбоку в UI",
        ],
        summary: "Проверяю staleBundle.ts и SelfUpdateNotice.tsx — 3/4 шага готовы",
        artifact_urls: ["https://drive.uno4.me/traces/jarvis/task_j_protocol.json"],
        steering_queue: ["Сохрани обратную совместимость для старых демонов без поля handProtocol"],
        created_at: "2026-12-10T13:42:02Z",
        updated_at: "2026-12-10T13:58:00Z",
      },
      {
        id: "task_j_render",
        bot_id: "jarvis",
        title: "Uno Cut: прокси-рендер ролика 4K (4 эфемерных узла)",
        project: "uno-2.0",
        mode: "focused",
        status: "waiting_user",
        role_tier: "deep",
        target_hand: "ephemeral",
        rules: ["Брать ресурсы только из free_cu_hours", "Сохранять результат в S3 / Uno Drive"],
        summary: "Ожидает подтверждения профиля кодека (H.265 10-bit vs ProRes Proxy)",
        artifact_urls: ["https://drive.uno4.me/traces/jarvis/task_j_render.log"],
        steering_queue: [],
        created_at: "2026-12-10T13:55:02Z",
        updated_at: "2026-12-10T13:59:10Z",
      },
      {
        id: "task_j_distill",
        bot_id: "jarvis",
        title: "Ночная дистилляция решений по Uno 2.0",
        project: "uno-2.0",
        mode: "micro",
        status: "done",
        role_tier: "voice",
        target_hand: "spark",
        rules: ["Фиксировать только устойчивые архитектурные решения"],
        summary: "Записано 3 факта в project:uno-2.0, отброшен шум из 14 сообщений",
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
            text: "Миша предпочитает короткие сводки без воды и квиз при принятии продуктовых решений.",
            source_seq: 2,
            updated_at: now,
          },
          {
            id: "mem_b_2",
            kind: "convention",
            text: "Никакой цветной полосы сбоку у карточек и плашек (решение 10.11.2026).",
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
            text: "Верхний сайдбар Uno Work 2.0 состоит из 4 сущностей: Боты, Приложения, AI Sources, Компьютеры.",
            source_seq: 2,
            updated_at: now,
          },
          {
            id: "mem_p_2",
            kind: "decision",
            text: "Все внешние VPS и Mac подключаются одной командой по протоколу hand_protocol_v1 без привязки к версии клиента.",
            source_seq: 2,
            updated_at: now,
          },
          {
            id: "mem_p_3",
            kind: "fact",
            text: "Эфемерные ВМ тратят только free_cu_hours и физически не могут залезть в резерв Always-On.",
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
      role: "Архитектор и дежурный по облаку 2.0: пул CU-часов, резерв Always-On, Spark и S3/KV.",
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
        text: "Пул подписки Plus: 2 000 CU-ч / мес. Резерв Always-On (`harness-box`, 1 CU) = 730 CU-ч. Свободный остаток под эфемерные запуски: 1 127.7 CU-ч.",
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
        title: "Проверить инвариант free_cu_hours и concurrency cap",
        project: "fishcode",
        mode: "focused",
        status: "running",
        role_tier: "deep",
        target_hand: "ephemeral",
        rules: ["CU = max(vCPU, ceil(RAM_MB / 1024))", "Эфемерные ВМ не трогают Always-On резерв"],
        summary: "Прогон табличных тестов миграции 320_compute_pool_cu",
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
            text: "Овердрафт сверх пула тарифицируется по $0.02 / CU-ч.",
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
            text: "Баланс пользователя меняется строго через таблицу transactions, прямой UPDATE запрещён archcheck.",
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
      role: "Продюсер монтажа: работает с локальными исходниками на Mac и собирает рендер на облачной ферме.",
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
        text: "Готов к монтажу: вижу локальный диск `MacBook Pro` через `hand_protocol_v1` и 15 слотов эфемерного рендера.",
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
            text: "Черновые прокси собирать в 1080p, финал — 4K H.265 10-bit в Uno Drive.",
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
      role: "Надёжность серверов, мониторинг внешних VPS и контроль квот харнесс-узлов.",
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
        text: "Все 3 подключённых узла отвечают по `hand_protocol_v1`. Харнесс-узел `harness-box` работает без локального исполнения кода.",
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
            text: "На харнесс-узле отключён локальный shell для клиентских задач — только вызовы Uno API.",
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
    if (!rec) throw new Error(`Бот "${botId}" не найден.`);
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
            text: `Привет! Я ${profile.name} (флюидный бот). Пиши прямо сюда — отвечу мгновенно, а тяжёлую работу вынесу в сфокусированные задачи.`,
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
                text: `Роль: ${profile.role}`,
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
          rules: [
            "Сфокусированная сессия без компактов",
            "Отдать краткий итог и патч памяти по завершении",
          ],
          summary: "Запущена сфокусированная задача — собираю чистый контекст",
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
            ? `Принял! Запустил задачу «${spawned[0]!.title}» на ${spawned[0]!.target_hand ?? "облачном узле"} — следи за прогрессом на полочке «В работе сейчас» или уточняй прямо в ходе выполнения.`
            : `Зафиксировал в контексте ${rec.profile.name}. Если нужно выполнить конкретное действие в коде или на компьютере — скажи «запусти» или «почини», и я выделю под это чистую задачу.`,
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
      if (!task) throw new Error(`Задача "${taskId}" не найдена.`);
      return {
        task,
        ...(task.artifact_urls?.[0] ? { trace_url: task.artifact_urls[0] } : {}),
      };
    },
    async steerTask(botId, taskId, input) {
      const rec = requireBot(botId);
      const now = new Date().toISOString();
      const index = rec.tasks.findIndex((item) => item.id === taskId);
      if (index === -1) throw new Error(`Задача "${taskId}" не найдена.`);
      const existing = rec.tasks[index]!;
      const next: BotTask = input.cancel
        ? {
            ...existing,
            status: "cancelled",
            summary: input.text.trim() || "Отменено пользователем",
            updated_at: now,
          }
        : {
            ...existing,
            status: existing.status === "waiting_user" ? "running" : existing.status,
            steering_queue: [...(existing.steering_queue ?? []), input.text.trim()],
            summary: `Уточнение принято: ${input.text.trim()}`,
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
            .join(" · ") || "Пустой скоуп",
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
        firstBodyLine ?? lines[0]?.replace(/^#+\s*/, "").trim() ?? "Импортированный бот из Hermes";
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
          text: `Импортировано из Hermes: SOUL.md (${input.soul_md.length} симв.), фактов памяти — ${importedFacts.length}.`,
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
    try {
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
      const response = await fetchImpl(`${baseUrl}${path}`, { ...init, headers });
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
    } catch (error) {
      if (fallbackToDemo) {
        mode = "demo";
        return fallback();
      }
      throw error;
    }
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
