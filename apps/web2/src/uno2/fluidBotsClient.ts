/**
 * Typed HTTP client for Fluid Bots (`/v1/bots/*`, `/v1/inbox`, `/v1/workspace/ui`; CONTRACTS.md
 * §2.3 and WORK_V2_OVERHAUL.md §2.1). A stateful local demo store stands in
 * only when `?demo=1` asks for it (or on the dev server, `sampleData.ts`); with
 * no service and no samples the answer is "sign in to Uno". A
 * configured service that is down or answers 404/5xx throws — the screen shows
 * a calm error with Retry instead of sample bots that hide the outage. With
 * `?demo=1` a configured service is never called, for reading or for writing.
 *
 * Two ways to reach the live service:
 * - **Seamless proxy** — a same-origin base like `/_bots`: the Work server
 *   checks the session and injects the key; the client sends
 *   `X-Uno-Account: 1` and never needs a key in the browser.
 * - **Direct** — a full URL plus an access key the person typed, kept only in
 *   this browser (sessionStorage, or localStorage when remembered).
 *
 * A live service that answers `401` never falls back to demo data: the client
 * throws {@link FluidBotsAuthRequiredError} so the screen can ask for the key
 * (or, behind the proxy, to sign in again).
 *
 * @module uno2/fluidBotsClient
 */
import type { CarryAnswer } from "./onboarding/pickup/pickupCarry";
import {
  AccountHttpError,
  AccountSignInRequiredError,
  accountRequest,
  accountTransport,
} from "../account/unoAccount";
import { isWebApp } from "../webMode";
import { botReplyEventOf, isEventStream, readBotReplyStream } from "./botReplyStream";
import {
  type FluidBotsClient,
  OnboardingJournalVersionConflictError,
} from "./fluidBotsApi";
import { createDemoFluidBotsStore } from "./fluidBotsDemo";
import { LedChats } from "./ledChats";
import { withLedChats } from "./ledChatsClient";
import { type OwnStorageKind, ownStorage } from "./ownStorage";
import {
  emptyProjectChatsResponse,
  normalizeProjectChat,
  normalizeProjectChatComputerStatus,
  normalizeProjectChatsResponse,
} from "./projectChats.logic";
import { samplesAllowed, samplesOnly } from "./sampleData";
import { answersInWords } from "./questionNumber";
import type {
  AccountSharedBoard,
  BotBurst,
  BotBurstDetailResponse,
  BotDoc,
  BotDocSummary,
  BotInboxResponse,
  BotMemoryResponse,
  BotProfile,
  BotProjectChat,
  BotProjectChatComputerStatus,
  BotProjectChatsResponse,
  BotSchedule,
  BotStreamResponse,
  BotTask,
  BotTaskDetailResponse,
  CreateBotTaskInput,
  DistillMemoryResponse,
  HandoverImportInput,
  HandoverImportResponse,
  KnowledgeProjectsResponse,
  MemoryFact,
  OnboardingApplyJournal,
  OnboardingJournalRecord,
  ProjectChatSyncInput,
  ProjectChatSyncResponse,
  RecordBotMessageItem,
  RecordBotMessagesResponse,
  RunBotScheduleResponse,
  SendBotMessageInput,
  SendBotMessageResponse,
  TaskTraceEntry,
  TaskTraceKind,
  TaskTraceResponse,
  VoiceInterimUpdate,
  WorkspaceUISettings,
  WorkspaceUIUndoResponse,
} from "./types";

export {
  type ClientTransportMode,
  type FluidBotsClient,
  OnboardingJournalVersionConflictError,
  inboxItemIdFor,
  isActiveBotTask,
  isOnboardingJournalVersionConflictError,
} from "./fluidBotsApi";
export { createDemoFluidBotsStore } from "./fluidBotsDemo";

export const FLUID_BOTS_URL_STORAGE_KEY = "uno2:fluid-bots-url";
export const FLUID_BOTS_KEY_STORAGE_KEY = "uno2:fluid-bots-key";
export const FLUID_BOTS_PROXY_PATH = "/_bots";
export const DESKTOP_ACCOUNT_BOTS_BASE_URL = "/api/v1/work/bots";
export const FLUID_BOTS_REQUEST_TIMEOUT_MS = 180_000;

/** Auth headers shared by JSON requests and authenticated artifact fetches. */
export function buildFluidBotsAuthHeaders(input: {
  readonly viaProxy: boolean;
  readonly apiKey?: string | null | undefined;
  readonly authToken?: string | null | undefined;
  readonly initial?: HeadersInit | undefined;
}): Headers {
  const headers = new Headers(input.initial);
  if (input.viaProxy) {
    headers.set("X-Uno-Account", "1");
  } else {
    if (input.authToken) headers.set("Authorization", `Bearer ${input.authToken}`);
    if (input.apiKey) headers.set("X-Bot-Api-Key", input.apiKey);
  }
  return headers;
}

function buildRequestSignal(callerSignal: AbortSignal | null | undefined): AbortSignal | undefined {
  if (typeof AbortSignal === "undefined" || typeof AbortSignal.timeout !== "function") {
    return callerSignal ?? undefined;
  }
  const timeout = AbortSignal.timeout(FLUID_BOTS_REQUEST_TIMEOUT_MS);
  if (!callerSignal) return timeout;
  if (typeof AbortSignal.any === "function") {
    return AbortSignal.any([callerSignal, timeout]);
  }
  return callerSignal;
}

function isTimeoutError(error: unknown): boolean {
  return error instanceof Error && error.name === "TimeoutError";
}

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

/** The desktop bots proxy on the console is still connecting / rolling out. */
export class FluidBotsConnectingError extends Error {
  readonly status: number | null;
  constructor(status: number | null = null) {
    super("Connecting your bots…");
    this.name = "FluidBotsConnectingError";
    this.status = status;
  }
}

export function isFluidBotsConnectingError(error: unknown): error is FluidBotsConnectingError {
  return error instanceof FluidBotsConnectingError;
}

/** What the service said about a refusal; a proxy's error page is no words for a person. */
function refusalWords(contentType: string | null | undefined, body: string): string {
  const isPage = contentType?.toLowerCase().includes("text/html") || /^\s*<[!?a-z]/i.test(body);
  return isPage ? "" : body.trim();
}

/**
 * A message the Mac app couldn't send: the service's own refusal, worded as the
 * browser words it, or the road to the service (lost, busy, restarting).
 */
function desktopSendError(
  status: number | null,
  contentType: string | null,
  body: string,
): Error {
  const refused =
    status !== null && status >= 400 && status < 500 && status !== 408 && status !== 429;
  if (!refused) return new FluidBotsConnectingError(status);
  const said = status === 401 ? "Sign in to Uno and send it again." : refusalWords(contentType, body);
  return new Error(said ? `HTTP ${status}: ${said}` : `HTTP ${status}`);
}

function parseVersionConflictDetails(error: unknown): {
  readonly isConflict: boolean;
  readonly version: number | null;
  readonly journal: OnboardingApplyJournal | null;
} {
  const extract = (payload: unknown): { version: number | null; journal: OnboardingApplyJournal | null } => {
    if (!payload || typeof payload !== "object") return { version: null, journal: null };
    const rec = payload as Record<string, unknown>;
    const version =
      typeof rec["version"] === "number" && Number.isInteger(rec["version"]) && rec["version"] >= 0
        ? rec["version"]
        : null;
    const journal =
      rec["journal"] && typeof rec["journal"] === "object"
        ? (rec["journal"] as OnboardingApplyJournal)
        : null;
    return { version, journal };
  };

  if (error instanceof AccountHttpError && error.status === 409) {
    let body: unknown = error.body;
    if (typeof body === "string") {
      try {
        body = JSON.parse(body);
      } catch {
        // plain text body
      }
    }
    return { isConflict: true, ...extract(body) };
  }
  if (error instanceof Error && /^HTTP 409\b/.test(error.message)) {
    const colonIdx = error.message.indexOf(":");
    if (colonIdx !== -1) {
      const rawJson = error.message.slice(colonIdx + 1).trim();
      try {
        return { isConflict: true, ...extract(JSON.parse(rawJson)) };
      } catch {
        // plain text detail
      }
    }
    return { isConflict: true, version: null, journal: null };
  }
  return { isConflict: false, version: null, journal: null };
}

function parseJournalRecordEnvelope(raw: unknown): OnboardingJournalRecord {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Bot service returned an invalid onboarding journal response");
  }
  const obj = raw as Record<string, unknown>;
  const version = obj["version"];
  if (typeof version !== "number" || !Number.isInteger(version) || version < 0) {
    throw new Error("Bot service returned an onboarding journal response without a valid version");
  }
  const journal =
    obj["journal"] === undefined || obj["journal"] === null
      ? null
      : (obj["journal"] as OnboardingApplyJournal);
  return { version, journal };
}

/** True when desktop routes Fluid Bots through the console with the signed-in desktop token. */
export function isDesktopAccountBotsBaseUrl(baseUrl: string | null | undefined): boolean {
  return baseUrl === DESKTOP_ACCOUNT_BOTS_BASE_URL;
}

export interface FluidBotsClientOptions {
  readonly baseUrl?: string | null | undefined;
  readonly apiKey?: string | null | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  /** Sample bots where no service is set up; a service that fails shows its failure. */
  readonly fallbackToDemo?: boolean | undefined;
  readonly authToken?: string | null | undefined;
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
        ownStorage()?.setItem(FLUID_BOTS_URL_STORAGE_KEY, botsUrl);
      }
      if (botsKey) {
        ownStorage("sessionStorage")?.setItem(FLUID_BOTS_KEY_STORAGE_KEY, botsKey);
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

function readStorage(kind: OwnStorageKind, key: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    return ownStorage(kind)?.getItem(key) ?? null;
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
    ownStorage("sessionStorage")?.setItem(FLUID_BOTS_KEY_STORAGE_KEY, normalized);
    if (options.remember) {
      ownStorage()?.setItem(FLUID_BOTS_KEY_STORAGE_KEY, normalized);
    } else {
      ownStorage()?.removeItem(FLUID_BOTS_KEY_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

/** Forgets the bot access key everywhere in this browser. */
export function clearFluidBotsApiKey(): void {
  if (typeof window === "undefined") return;
  try {
    ownStorage("sessionStorage")?.removeItem(FLUID_BOTS_KEY_STORAGE_KEY);
    ownStorage()?.removeItem(FLUID_BOTS_KEY_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

/** True when the key is kept across browser restarts (localStorage). */
export function isFluidBotsApiKeyRemembered(): boolean {
  return normalizeApiKey(readStorage("localStorage", FLUID_BOTS_KEY_STORAGE_KEY)) !== null;
}

/**
 * In the hosted web app on `*.uno4.work` the Work server proxies the bot
 * service at `/_bots` with the signed-in session (no key in the browser).
 */
export function defaultProxyBaseUrl(input: {
  readonly hostname: string;
  readonly webApp: boolean;
}): string | null {
  if (!input.webApp) return null;
  const host = input.hostname.toLowerCase();
  return host === "uno4.work" || host.endsWith(".uno4.work") ? FLUID_BOTS_PROXY_PATH : null;
}

/** A same-origin path (`/_bots`): the Work server adds the key, the browser never holds one. */
export function isProxyBotsBaseUrl(baseUrl: string | null | undefined): boolean {
  return typeof baseUrl === "string" && baseUrl.startsWith("/");
}

/**
 * Bot service URL: `?botsUrl=` → localStorage override → build-time
 * `VITE_FLUID_BOTS_URL` → `/_bots` on `*.uno4.work` → none (sign in to Uno).
 * None with `?demo=1`, whatever is set up.
 */
export function resolveFluidBotsBaseUrl(explicit?: string | null): string | null {
  if (samplesOnly()) return null;
  if (explicit !== undefined) {
    return normalizeBaseUrl(explicit);
  }
  const fromUrl = syncFluidBotsParamsFromUrl().botsUrl;
  if (fromUrl) return fromUrl;

  const stored = normalizeBaseUrl(readStorage("localStorage", FLUID_BOTS_URL_STORAGE_KEY));
  if (stored) return stored;

  const fromEnv = normalizeBaseUrl(
    (import.meta.env as Record<string, string | undefined> | undefined)?.VITE_FLUID_BOTS_URL,
  );
  if (fromEnv) return fromEnv;

  const proxyBase = defaultProxyBaseUrl({
    hostname: typeof window !== "undefined" ? (window.location?.hostname ?? "") : "",
    webApp: isWebApp,
  });
  if (proxyBase) return proxyBase;

  if (accountTransport() === "desktop") {
    return DESKTOP_ACCOUNT_BOTS_BASE_URL;
  }

  return null;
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

// ── Response normalization ───────────────────────────────────────────────────

type Envelope<K extends string, T> = T | { readonly [key in K]: T };

function unwrap<K extends string, T extends object>(data: Envelope<K, T>, key: K): T {
  return data && typeof data === "object" && key in data
    ? (data as { readonly [key in K]: T })[key]
    : (data as T);
}

const TRACE_KINDS: ReadonlySet<TaskTraceKind> = new Set([
  "think",
  "exec",
  "ask",
  "note",
  "result",
  "error",
]);

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/**
 * The trace artifact is written by the task runner; accept its older and
 * newer field names (`type`/`kind`, `script`/`command`, `stdout_tail`/`output`,
 * `target`/`hand`) so the timeline never falls back to raw JSON.
 */
export function normalizeTraceEntry(raw: unknown, index: number): TaskTraceEntry {
  const entry = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const rawKind = str(entry["kind"]) ?? str(entry["type"]) ?? "";
  const command = str(entry["command"]) ?? str(entry["script"]) ?? str(entry["cmd"]);
  const exitCode = num(entry["exit_code"]) ?? num(entry["exitCode"]);
  const kind: TaskTraceKind = TRACE_KINDS.has(rawKind as TaskTraceKind)
    ? (rawKind as TaskTraceKind)
    : rawKind === "tool" || rawKind === "hand" || command
      ? exitCode !== undefined && exitCode !== 0
        ? "error"
        : "exec"
      : rawKind === "llm" || rawKind === "model"
        ? "think"
        : "note";
  const label = str(entry["label"]) ?? str(entry["title"]) ?? str(entry["text"]);
  const provider = str(entry["provider"]);
  const model = str(entry["model"]);
  const hand = str(entry["hand"]) ?? str(entry["target"]);
  const handLabel = str(entry["hand_label"]) ?? str(entry["machine_name"]);
  const duration = num(entry["duration_ms"]) ?? num(entry["durationMs"]);
  const output =
    str(entry["output"]) ?? str(entry["stdout_tail"]) ?? str(entry["result"]) ?? undefined;
  const at = str(entry["at"]) ?? str(entry["ts"]) ?? str(entry["created_at"]);
  return {
    step: num(entry["step"]) ?? index + 1,
    kind,
    ...(label ? { label } : {}),
    ...(provider ? { provider } : {}),
    ...(model ? { model } : {}),
    ...(hand ? { hand } : {}),
    ...(handLabel ? { hand_label: handLabel } : {}),
    ...(command ? { command } : {}),
    ...(exitCode !== undefined ? { exit_code: exitCode } : {}),
    ...(duration !== undefined ? { duration_ms: duration } : {}),
    ...(output ? { output } : {}),
    ...(at ? { at } : {}),
  };
}

// ── Live client ──────────────────────────────────────────────────────────────

const enc = encodeURIComponent;

export function createFluidBotsClient(options: FluidBotsClientOptions = {}): FluidBotsClient {
  const baseUrl = resolveFluidBotsBaseUrl(options.baseUrl);
  const viaProxy = isProxyBotsBaseUrl(baseUrl);
  // Behind the proxy the server holds the key; never send a browser one there.
  const apiKey = viaProxy ? null : resolveFluidBotsApiKey(options.apiKey);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  // Only where no service is set up: one that fails never hides behind sample bots.
  const showsSamples =
    !baseUrl && (samplesOnly() || (options.fallbackToDemo ?? samplesAllowed()));
  const demo = createDemoFluidBotsStore();
  let mode: ReturnType<FluidBotsClient["getMode"]> =
    showsSamples ? "demo" : "live";

  const requestRaw = async <T>(
    path: string,
    init: RequestInit,
    fallback: () => Promise<T>,
    /** Reads a streamed (`text/event-stream`) answer; anything else is JSON. */
    readStream?: (response: Response) => Promise<T>,
  ): Promise<T> => {
    if (!baseUrl) {
      // This address reaches no Uno account: ask to sign in, never fake bots.
      if (!showsSamples) throw new FluidBotsConnectingError(401);
      return fallback();
    }
    if (isDesktopAccountBotsBaseUrl(baseUrl)) {
      const method = ((init.method ?? "GET").toUpperCase() || "GET") as
        | "GET"
        | "POST"
        | "PATCH"
        | "DELETE";
      let parsedBody: unknown = undefined;
      if (typeof init.body === "string" && init.body.length > 0) {
        try {
          parsedBody = JSON.parse(init.body);
        } catch {
          parsedBody = init.body;
        }
      } else if (init.body !== undefined) {
        parsedBody = init.body;
      }
      try {
        const result = await accountRequest(method, `${DESKTOP_ACCOUNT_BOTS_BASE_URL}${path}`, parsedBody);
        mode = "live";
        return result as T;
      } catch (error) {
        mode = "live";
        if (error instanceof AccountSignInRequiredError) {
          throw new FluidBotsConnectingError(401);
        }
        if (error instanceof AccountHttpError) {
          if (
            error.status === 404 ||
            error.status === 502 ||
            error.status === 503 ||
            error.status === 504
          ) {
            throw new FluidBotsConnectingError(error.status);
          }
          throw error;
        }
        throw new FluidBotsConnectingError(null);
      }
    }
    const headers = buildFluidBotsAuthHeaders({
      viaProxy,
      apiKey,
      authToken: options.authToken,
      initial: init.headers,
    });
    if (init.body !== undefined && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }

    const signal = buildRequestSignal(init.signal);
    let response: Response;
    try {
      response = await fetchImpl(`${baseUrl}${path}`, {
        ...init,
        headers,
        ...(signal ? { signal } : {}),
        ...(viaProxy ? { credentials: "same-origin" as const } : {}),
      });
    } catch (error) {
      if (isTimeoutError(error)) {
        mode = "live";
        throw new Error("Bot service timed out", { cause: error });
      }
      // Offline / unreachable (a CORS refusal looks the same to the page).
      mode = "live";
      throw new Error("Can't reach bot service", { cause: error });
    }

    // The service is there and wants a key (or a fresh session): ask, never fake bots.
    if (response.status === 401) {
      mode = "auth_required";
      throw new FluidBotsAuthRequiredError(response.status, Boolean(apiKey));
    }
    if (!response.ok) {
      mode = "live";
      const rawDetail = await response.text().catch(() => "");
      const detail = refusalWords(response.headers.get("content-type"), rawDetail);
      throw new Error(detail ? `HTTP ${response.status}: ${detail}` : `HTTP ${response.status}`);
    }
    mode = "live";
    if (readStream && response.body && isEventStream(response)) return readStream(response);
    if (response.status === 204) return undefined as T;
    const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
    const text = await response.text();
    if (!text.trim()) return undefined as T;
    if (contentType.includes("text/html") || /^\s*<(?:!doctype|html)\b/i.test(text)) {
      throw new Error("Bot service returned an unexpected HTML response");
    }
    try {
      return JSON.parse(text) as T;
    } catch (error) {
      throw new Error("Bot service returned an invalid response", { cause: error });
    }
  };
  const chats = new LedChats();
  const shown = <T>(data: T): T => answersInWords(chats.withButtons(data));
  /** Everything the window shows of the bots comes through here (and `sendMessageStream`). */
  const requestJson = async <T>(...request: Parameters<typeof requestRaw<T>>): Promise<T> =>
    shown(await requestRaw<T>(...request));

  const workerRoles = (tier: "coder" | "deep" | undefined) =>
    tier
      ? { model_roles: { voice: "voice" as const, worker: tier, distill: "distill" as const } }
      : {};

  const bot = (botId: string) => `/v1/bots/${enc(botId)}`;

  const client: FluidBotsClient = {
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
      const data = await requestJson<Envelope<"bot", BotProfile>>(
        "/v1/bots",
        { method: "POST", body: JSON.stringify({ ...input, ...workerRoles(input.worker_tier) }) },
        () => demo.createBot(input),
      );
      return unwrap(data, "bot");
    },
    async updateBot(botId, patch) {
      const data = await requestJson<Envelope<"bot", BotProfile>>(
        bot(botId),
        { method: "PATCH", body: JSON.stringify({ ...patch, ...workerRoles(patch.worker_tier) }) },
        () => demo.updateBot(botId, patch),
      );
      return unwrap(data, "bot");
    },
    createTelegramLink(botId) {
      return requestJson(`${bot(botId)}/telegram/link`, { method: "POST", body: "{}" }, () =>
        demo.createTelegramLink(botId),
      );
    },
    async deleteBot(botId) {
      await requestJson<unknown>(bot(botId), { method: "DELETE" }, () => demo.deleteBot(botId));
    },
    getStream(botId, params) {
      const search = new URLSearchParams();
      if (params?.limit !== undefined) search.set("limit", String(params.limit));
      if (params?.before !== undefined) search.set("before", String(params.before));
      const qs = search.toString();
      return requestJson<BotStreamResponse>(
        `${bot(botId)}/stream${qs ? `?${qs}` : ""}`,
        { method: "GET" },
        () => demo.getStream(botId, params),
      );
    },
    listTalks(botId) {
      return requestJson(`${bot(botId)}/talks?refused=1`, { method: "GET" }, () =>
        demo.listTalks(botId),
      );
    },
    getTalk(botId, talkId, params) {
      const search = new URLSearchParams({ limit: String(params?.limit ?? 50) });
      if (params?.before !== undefined) search.set("before", String(params.before));
      return requestJson(`${bot(botId)}/talks/${enc(talkId)}?${search}`, { method: "GET" }, () =>
        demo.getTalk(botId, talkId, params),
      );
    },
    sendMessage(botId, input, options) {
      const onDelta = options?.onDelta;
      const onInterim = options?.onInterim;
      const wantsStream = Boolean(onDelta || onInterim);
      if (wantsStream && isDesktopAccountBotsBaseUrl(baseUrl)) {
        return this.sendMessageStream(botId, input, {
          ...(onDelta ? { onDelta } : {}),
          ...(onInterim ? { onInterim } : {}),
        });
      }
      // Words + 2s interim updates as they come when asked; older servers answer plain JSON.
      return requestJson<SendBotMessageResponse>(
        `${bot(botId)}/messages`,
        { method: "POST", body: JSON.stringify(wantsStream ? { ...input, stream: true } : input) },
        () => demo.sendMessage(botId, input),
        wantsStream
          ? (response) =>
              readBotReplyStream(response.body!, onDelta ?? (() => undefined), onInterim)
          : undefined,
      );
    },
    async sendMessageStream(
      botId: string,
      input: SendBotMessageInput,
      callbacks?: {
        readonly onDelta?: (step: number, delta: string) => void;
        readonly onInterim?: (interim: VoiceInterimUpdate) => void;
      },
    ): Promise<SendBotMessageResponse> {
      const payload = { ...input, stream: true };
      const path = `${bot(botId)}/messages`;
      if (!baseUrl) {
        if (!showsSamples) throw new FluidBotsConnectingError(401);
        return demo.sendMessageStream(botId, payload, callbacks);
      }

      const consumeSse = (
        state: { buf: string; done: SendBotMessageResponse | null; error: string | null },
        chunk: string,
      ) => {
        state.buf += chunk;
        const lines = state.buf.split(/\r?\n/);
        state.buf = lines.pop() ?? "";
        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith("data:")) continue;
          const jsonText = line.slice(5).trim();
          if (!jsonText) continue;
          const parsed = botReplyEventOf(jsonText);
          if (!parsed) continue;
          if (parsed.kind === "delta" && parsed.delta.length > 0) {
            callbacks?.onDelta?.(parsed.step, parsed.delta);
          } else if (parsed.kind === "interim") {
            callbacks?.onInterim?.(parsed.interim);
          } else if (parsed.kind === "done") {
            state.done = parsed.result;
          } else if (parsed.kind === "error") {
            state.error = parsed.message.trim() || parsed.code;
          }
        }
      };

      const desktopAccountProxy = isDesktopAccountBotsBaseUrl(baseUrl);
      const desktopBridge =
        desktopAccountProxy && typeof window !== "undefined"
          ? window.desktopBridge?.unoAccount
          : undefined;
      if (desktopAccountProxy && desktopBridge?.streamStart && desktopBridge.onStreamEvent) {
        return await new Promise<SendBotMessageResponse>((resolve, reject) => {
          const sse = {
            buf: "",
            done: null as SendBotMessageResponse | null,
            error: null as string | null,
          };
          let rawAll = "";
          let contentType: string | null = null;
          let activeId: string | null = null;
          let isJsonFallback = false;
          const early: Array<Parameters<Parameters<NonNullable<typeof desktopBridge.onStreamEvent>>[0]>[0]> = [];
          const handleEvent = (
            ev: Parameters<Parameters<NonNullable<typeof desktopBridge.onStreamEvent>>[0]>[0],
          ) => {
            if (!activeId) {
              early.push(ev);
              return;
            }
            if (ev.streamId !== activeId) return;
            if (ev.contentType) contentType = ev.contentType;
            if (ev.contentType && !ev.contentType.includes("text/event-stream")) {
              isJsonFallback = true;
            }
            if (ev.chunk) {
              rawAll += ev.chunk;
              if (!isJsonFallback) consumeSse(sse, ev.chunk);
            }
            if (ev.done) {
              unsub();
              if (ev.error) {
                reject(desktopSendError(ev.status ?? null, contentType, rawAll));
                return;
              }
              if (sse.error) {
                reject(new Error(sse.error));
                return;
              }
              if (sse.done) {
                mode = "live";
                resolve(shown(sse.done));
                return;
              }
              if (rawAll.trim()) {
                try {
                  const parsed = JSON.parse(rawAll) as SendBotMessageResponse;
                  mode = "live";
                  resolve(shown(parsed));
                  return;
                } catch {
                  // fall through
                }
              }
              reject(new Error("Bot stream ended without a reply."));
            }
          };
          const unsub = desktopBridge.onStreamEvent!(handleEvent);
          desktopBridge
            .streamStart!({
              method: "POST",
              path: `${DESKTOP_ACCOUNT_BOTS_BASE_URL}${path}`,
              body: payload,
            })
            .then(({ streamId }) => {
              activeId = streamId;
              for (const queued of early.splice(0)) {
                handleEvent(queued);
              }
            })
            .catch((err) => {
              unsub();
              reject(err);
            });
        });
      }

      if (desktopAccountProxy) {
        return requestJson<SendBotMessageResponse>(
          path,
          { method: "POST", body: JSON.stringify(input) },
          () => demo.sendMessage(botId, input),
        );
      }

      const headers = buildFluidBotsAuthHeaders({
        viaProxy,
        apiKey,
        authToken: options.authToken,
        initial: {
          "Content-Type": "application/json",
          Accept: "text/event-stream, application/json",
        },
      });
      const reqSignal = buildRequestSignal(undefined);
      const response = await fetchImpl(`${baseUrl}${path}`, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        ...(reqSignal ? { signal: reqSignal } : {}),
      });
      if (!response.ok) {
        // A gateway error can come after the bot took the message: posting it
        // again would send it twice.
        if (response.status >= 500) {
          mode = "live";
          throw new Error(`HTTP ${response.status}`);
        }
        return requestJson<SendBotMessageResponse>(
          path,
          { method: "POST", body: JSON.stringify(input) },
          () => demo.sendMessage(botId, input),
        );
      }
      const ct = response.headers.get("content-type")?.toLowerCase() ?? "";
      if (!ct.includes("text/event-stream") || !response.body) {
        mode = "live";
        return shown((await response.json()) as SendBotMessageResponse);
      }
      const sse = {
        buf: "",
        done: null as SendBotMessageResponse | null,
        error: null as string | null,
      };
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value && value.byteLength > 0) {
            consumeSse(sse, decoder.decode(value, { stream: true }));
          }
        }
        const tail = decoder.decode();
        if (tail) consumeSse(sse, tail);
      } finally {
        reader.releaseLock();
      }
      if (sse.error) throw new Error(sse.error);
      if (!sse.done) throw new Error("Bot stream ended without a reply.");
      mode = "live";
      return shown(sse.done);
    },
    recordMessages(botId: string, items: readonly RecordBotMessageItem[]) {
      const clean = items.slice(0, 10);
      return requestJson<RecordBotMessagesResponse>(
        `${bot(botId)}/messages/record`,
        { method: "POST", body: JSON.stringify({ items: clean }) },
        () => demo.recordMessages(botId, clean),
      );
    },
    async listTasks(botId) {
      const data = await requestJson<{ readonly tasks: readonly BotTask[] }>(
        `${bot(botId)}/tasks`,
        { method: "GET" },
        async () => ({ tasks: await demo.listTasks(botId) }),
      );
      return data.tasks;
    },
    async createTask(botId: string, input: CreateBotTaskInput) {
      const data = await requestJson<Envelope<"task", BotTask>>(
        `${bot(botId)}/tasks`,
        { method: "POST", body: JSON.stringify(input) },
        async () => {
          if (typeof demo.createTask === "function") {
            return demo.createTask(botId, input);
          }
          const now = new Date().toISOString();
          return {
            id: input.id?.trim() || `task_${Date.now().toString(36)}`,
            bot_id: botId,
            title: input.title,
            ...(input.goal ? { goal: input.goal } : {}),
            ...(input.wish ? { wish: input.wish } : {}),
            ...(input.project ? { project: input.project } : {}),
            mode: input.mode ?? "focused",
            status: "running",
            role_tier: "coder",
            ...(input.target_hand ? { target_hand: input.target_hand } : {}),
            rules: [],
            summary: input.summary ?? input.title,
            created_at: now,
            updated_at: now,
          };
        },
      );
      return unwrap(data, "task");
    },
    async handoverImport(botId: string, input: HandoverImportInput) {
      const data = await requestJson<HandoverImportResponse>(
        `${bot(botId)}/handover-import`,
        { method: "POST", body: JSON.stringify(input) },
        async () => {
          if (typeof demo.handoverImport === "function") {
            return demo.handoverImport(botId, input);
          }
          return {
            ok: true,
            bot_id: botId,
            facts_added: input.facts?.length ?? 0,
            facts_skipped: 0,
            automations_created: input.automations?.length ?? 0,
            automations_skipped: 0,
            secrets_redacted_count: 0,
          };
        },
      );
      return data ?? { ok: true };
    },
    async carry(botId: string, body: object) {
      return requestJson<CarryAnswer | null>(
        `${bot(botId)}/carry`,
        { method: "POST", body: JSON.stringify(body) },
        async () => null,
      ).catch((error: unknown) => {
        const text = error instanceof Error ? error.message : "";
        if (/\bHTTP 40[45]\b/.test(text)) return null;
        if (isFluidBotsConnectingError(error) && error.status === 404) return null;
        throw error;
      });
    },
    async listBursts(botId) {
      const data = await requestJson<{ readonly bursts?: readonly BotBurst[] }>(
        `${bot(botId)}/bursts`,
        { method: "GET" },
        async () => ({ bursts: (await demo.listBursts?.(botId)) ?? [] }),
      );
      return Array.isArray(data?.bursts) ? data.bursts : [];
    },
    async getProjectChats(botId, params): Promise<BotProjectChatsResponse> {
      const search = new URLSearchParams();
      if (params?.refresh) search.set("refresh", "1");
      if (params?.project) search.set("project", params.project);
      if (params?.includeDone === false) search.set("include_done", "0");
      if (params?.limit !== undefined) search.set("limit", String(params.limit));
      const qs = search.toString();
      try {
        const data = await requestJson<unknown>(
          `${bot(botId)}/project-chats${qs ? `?${qs}` : ""}`,
          { method: "GET" },
          async () =>
            demo.getProjectChats
              ? demo.getProjectChats(botId, params)
              : { chats: (await demo.listProjectChats?.(botId)) ?? [] },
        );
        return normalizeProjectChatsResponse(botId, data);
      } catch (error) {
        if (isFluidBotsAuthRequiredError(error)) throw error;
        // Older bot services don't expose `/project-chats` yet (404/405): fall back quietly.
        // Transient 5xx / network errors rethrow so React Query keeps the last good snapshot.
        const msg = error instanceof Error ? error.message : "";
        const isNotSupported =
          /\bHTTP 40[45]\b/.test(msg) ||
          (isFluidBotsConnectingError(error) && error.status === 404);
        if (isNotSupported) return emptyProjectChatsResponse(botId);
        throw error;
      }
    },
    async listProjectChats(botId) {
      const res = await this.getProjectChats!(botId);
      return res.chats;
    },
    async syncProjectChats(input: ProjectChatSyncInput): Promise<ProjectChatSyncResponse> {
      return requestJson<ProjectChatSyncResponse>(
        "/v1/project-chats/sync",
        { method: "POST", body: JSON.stringify(input) },
        async () =>
          demo.syncProjectChats
            ? demo.syncProjectChats(input)
            : {
                ok: true,
                computer_id: input.computer_id,
                synced_count: input.chats.length,
                synced_at: new Date().toISOString(),
              },
      );
    },
    getBurst(botId, burstId) {
      return requestJson<BotBurstDetailResponse>(
        `${bot(botId)}/bursts/${enc(burstId)}`,
        { method: "GET" },
        () => {
          if (!demo.getBurst) throw new Error("Burst not found");
          return demo.getBurst(botId, burstId);
        },
      );
    },
    async getSharedBoard(params) {
      const search = new URLSearchParams();
      if (params?.status === "all") search.set("status", "all");
      if (params?.limit !== undefined) search.set("limit", String(params.limit));
      if (params?.hours !== undefined) search.set("hours", String(params.hours));
      if (params?.include_project_chats) search.set("include_project_chats", "1");
      if (params?.refresh_project_chats) search.set("refresh_project_chats", "1");
      if (params?.bot_id) search.set("bot_id", params.bot_id);
      const qs = search.toString();
      const raw = await requestJson<AccountSharedBoard>(
        `/v1/board${qs ? `?${qs}` : ""}`,
        { method: "GET" },
        () => demo.getSharedBoard!(params),
      );
      if (!raw || typeof raw !== "object") return raw;
      const normalizedChats = Array.isArray(raw.project_chats)
        ? raw.project_chats
            .map(normalizeProjectChat)
            .filter((item): item is BotProjectChat => item !== null)
        : undefined;
      const normalizedComputers = Array.isArray(raw.project_chats_computers)
        ? raw.project_chats_computers
            .map(normalizeProjectChatComputerStatus)
            .filter((item): item is BotProjectChatComputerStatus => item !== null)
        : undefined;
      return {
        ...raw,
        ...(normalizedChats !== undefined ? { project_chats: normalizedChats } : {}),
        ...(normalizedComputers !== undefined
          ? { project_chats_computers: normalizedComputers }
          : {}),
      };
    },
    getTask(botId, taskId) {
      return requestJson<BotTaskDetailResponse>(
        `${bot(botId)}/tasks/${enc(taskId)}`,
        { method: "GET" },
        () => demo.getTask(botId, taskId),
      );
    },
    async getTaskTrace(botId, taskId) {
      const data = await requestJson<{ readonly task_id?: string; readonly entries?: unknown }>(
        `${bot(botId)}/tasks/${enc(taskId)}/trace`,
        { method: "GET" },
        () => demo.getTaskTrace(botId, taskId),
      );
      const entries = Array.isArray(data?.entries) ? data.entries : [];
      const result: TaskTraceResponse = {
        task_id: data?.task_id ?? taskId,
        entries: entries.map(normalizeTraceEntry),
      };
      return result;
    },
    async steerTask(botId, taskId, input) {
      const data = await requestJson<Envelope<"task", BotTask>>(
        `${bot(botId)}/tasks/${enc(taskId)}/steer`,
        { method: "POST", body: JSON.stringify(input) },
        () => demo.steerTask(botId, taskId, input),
      );
      return unwrap(data, "task");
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
            readonly diary?: BotMemoryResponse["diary"];
            readonly workspace_pulse?: BotMemoryResponse["workspace_pulse"];
          }
      >(`${bot(botId)}/memory`, { method: "GET" }, () => demo.getMemory(botId));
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
        ...(Array.isArray(raw.diary) ? { diary: raw.diary } : {}),
        ...(raw.workspace_pulse !== undefined ? { workspace_pulse: raw.workspace_pulse } : {}),
      };
    },
    async addMemoryFact(botId, input) {
      const data = await requestJson<Envelope<"fact", MemoryFact>>(
        `${bot(botId)}/memory/facts`,
        { method: "POST", body: JSON.stringify(input) },
        () => demo.addMemoryFact(botId, input),
      );
      return unwrap(data, "fact");
    },
    async deleteMemoryFact(botId, factId, scope) {
      await requestJson<unknown>(
        `${bot(botId)}/memory/facts/${enc(factId)}?scope=${enc(scope)}`,
        { method: "DELETE" },
        () => demo.deleteMemoryFact(botId, factId, scope),
      );
    },
    async confirmMemoryFact(botId, factId, scope) {
      await requestJson<unknown>(
        `${bot(botId)}/memory/facts/${enc(factId)}/confirm?scope=${enc(scope)}`,
        { method: "POST", body: "{}" },
        () => demo.confirmMemoryFact(botId, factId, scope),
      );
    },
    async distillMemory(botId) {
      const data = await requestJson<DistillMemoryResponse | undefined>(
        `${bot(botId)}/distill`,
        { method: "POST", body: "{}" },
        () => demo.distillMemory(botId),
      );
      return data ?? { ok: true };
    },
    async listSchedules(botId) {
      const data = await requestJson<
        { readonly schedules: readonly BotSchedule[] } | readonly BotSchedule[]
      >(`${bot(botId)}/schedules`, { method: "GET" }, async () => ({
        schedules: await demo.listSchedules(botId),
      }));
      return Array.isArray(data) ? data : ((data as { schedules?: BotSchedule[] }).schedules ?? []);
    },
    async createSchedule(botId, input) {
      const data = await requestJson<Envelope<"schedule", BotSchedule>>(
        `${bot(botId)}/schedules`,
        { method: "POST", body: JSON.stringify(input) },
        () => demo.createSchedule(botId, input),
      );
      return unwrap(data, "schedule");
    },
    async updateSchedule(botId, scheduleId, patch) {
      const data = await requestJson<Envelope<"schedule", BotSchedule>>(
        `${bot(botId)}/schedules/${enc(scheduleId)}`,
        { method: "PATCH", body: JSON.stringify(patch) },
        () => demo.updateSchedule(botId, scheduleId, patch),
      );
      return unwrap(data, "schedule");
    },
    async deleteSchedule(botId, scheduleId) {
      await requestJson<unknown>(
        `${bot(botId)}/schedules/${enc(scheduleId)}`,
        { method: "DELETE" },
        () => demo.deleteSchedule(botId, scheduleId),
      );
    },
    runScheduleNow(botId, scheduleId) {
      return requestJson<RunBotScheduleResponse>(
        `${bot(botId)}/schedules/${enc(scheduleId)}/run`,
        { method: "POST", body: "{}" },
        () => demo.runScheduleNow(botId, scheduleId),
      );
    },
    async listDocs(botId) {
      const data = await requestJson<
        { readonly docs?: readonly BotDocSummary[] } | readonly BotDocSummary[]
      >(`${bot(botId)}/docs`, { method: "GET" }, async () => ({
        docs: await demo.listDocs(botId),
      }));
      return Array.isArray(data) ? data : ((data as { docs?: BotDocSummary[] }).docs ?? []);
    },
    async createDoc(botId, input) {
      const data = await requestJson<Envelope<"doc", BotDoc>>(
        `${bot(botId)}/docs`,
        { method: "POST", body: JSON.stringify(input) },
        () => demo.createDoc(botId, input),
      );
      return unwrap(data, "doc");
    },
    async getDoc(botId, docId) {
      const data = await requestJson<Envelope<"doc", BotDoc>>(
        `${bot(botId)}/docs/${enc(docId)}`,
        { method: "GET" },
        () => demo.getDoc(botId, docId),
      );
      return unwrap(data, "doc");
    },
    async updateDoc(botId, docId, patch) {
      // PATCH, never PUT: the `/_bots` proxy forwards GET / POST / PATCH / DELETE only.
      const data = await requestJson<Envelope<"doc", BotDoc>>(
        `${bot(botId)}/docs/${enc(docId)}`,
        { method: "PATCH", body: JSON.stringify(patch) },
        () => demo.updateDoc(botId, docId, patch),
      );
      return unwrap(data, "doc");
    },
    async deleteDoc(botId, docId) {
      await requestJson<unknown>(`${bot(botId)}/docs/${enc(docId)}`, { method: "DELETE" }, () =>
        demo.deleteDoc(botId, docId),
      );
    },
    async getInbox() {
      const data = await requestJson<Partial<BotInboxResponse>>(
        "/v1/inbox",
        { method: "GET" },
        () => demo.getInbox(),
      );
      const items = data?.items ?? [];
      return {
        items,
        waiting_count:
          data?.waiting_count ?? items.filter((item) => item.kind === "needs_input").length,
        unread_count: data?.unread_count ?? items.length,
      };
    },
    async dismissInboxItem(itemId) {
      await requestJson<unknown>(
        `/v1/inbox/${enc(itemId)}/dismiss`,
        { method: "POST", body: "{}" },
        () => demo.dismissInboxItem(itemId),
      );
    },
    async importHermes(input) {
      const data = await requestJson<Envelope<"bot", BotProfile>>(
        "/v1/bots/import-hermes",
        { method: "POST", body: JSON.stringify(input) },
        () => demo.importHermes(input),
      );
      return unwrap(data, "bot");
    },
    async getWorkspaceUI() {
      const data = await requestJson<Envelope<"ui", WorkspaceUISettings>>(
        "/v1/workspace/ui",
        { method: "GET" },
        () => demo.getWorkspaceUI(),
      );
      return unwrap(data, "ui");
    },
    async patchWorkspaceUI(patch) {
      // PATCH, never PUT: the `/_bots` proxy forwards GET / POST / PATCH / DELETE only.
      const data = await requestJson<Envelope<"ui", WorkspaceUISettings>>(
        "/v1/workspace/ui",
        { method: "PATCH", body: JSON.stringify(patch) },
        () => demo.patchWorkspaceUI(patch),
      );
      return unwrap(data, "ui");
    },
    undoWorkspaceUI() {
      return requestJson<WorkspaceUIUndoResponse>(
        "/v1/workspace/ui/undo",
        { method: "POST", body: "{}" },
        () => demo.undoWorkspaceUI(),
      );
    },
    async resetWorkspaceUI() {
      const data = await requestJson<Envelope<"ui", WorkspaceUISettings>>(
        "/v1/workspace/ui/reset",
        { method: "POST", body: "{}" },
        () => demo.resetWorkspaceUI(),
      );
      return unwrap(data, "ui");
    },
    async getOnboardingJournal() {
      const data = await requestJson<OnboardingJournalRecord>(
        "/v1/workspace/onboarding-journal",
        { method: "GET" },
        async () => {
          if (typeof demo.getOnboardingJournal === "function") {
            return demo.getOnboardingJournal();
          }
          return { version: 0, journal: null };
        },
      );
      return parseJournalRecordEnvelope(data);
    },
    async saveOnboardingJournal(journal, expectedVersion) {
      // PATCH, never PUT: the `/_bots` proxy forwards GET / POST / PATCH / DELETE only.
      try {
        const data = await requestJson<OnboardingJournalRecord>(
          "/v1/workspace/onboarding-journal",
          {
            method: "PATCH",
            body: JSON.stringify({ expected_version: expectedVersion, journal }),
          },
          async () => {
            if (typeof demo.saveOnboardingJournal === "function") {
              return demo.saveOnboardingJournal(journal, expectedVersion);
            }
            return { version: expectedVersion + 1, journal };
          },
        );
        return parseJournalRecordEnvelope(data);
      } catch (error) {
        if (error instanceof OnboardingJournalVersionConflictError) {
          throw error;
        }
        const conflict = parseVersionConflictDetails(error);
        if (conflict.isConflict) {
          throw new OnboardingJournalVersionConflictError(conflict.version, conflict.journal);
        }
        throw error;
      }
    },
    async getKnowledgeProjects() {
      const data = await requestJson<Partial<KnowledgeProjectsResponse>>(
        "/v1/knowledge/projects",
        { method: "GET" },
        () => demo.getKnowledgeProjects(),
      );
      return {
        projects: Array.isArray(data?.projects) ? data.projects : [],
        total_chunks: typeof data?.total_chunks === "number" ? data.total_chunks : 0,
        updated_at: typeof data?.updated_at === "string" ? data.updated_at : "",
      };
    },
    requestEndpoint<T>(path: string, init: RequestInit = {}) {
      return requestJson<T>(path, init, async () => {
        throw new Error("No bot service configured");
      });
    },
  };
  return withLedChats(client, chats);
}

let sharedFluidBotsClient: FluidBotsClient | null = null;

export function resetSharedFluidBotsClient(): void {
  sharedFluidBotsClient = null;
}

export function getSharedFluidBotsClient(): FluidBotsClient {
  const nextUrl = resolveFluidBotsBaseUrl();
  const nextKey = isProxyBotsBaseUrl(nextUrl) ? null : resolveFluidBotsApiKey();
  if (
    !sharedFluidBotsClient ||
    sharedFluidBotsClient.getBaseUrl() !== nextUrl ||
    sharedFluidBotsClient.getApiKey() !== nextKey
  ) {
    sharedFluidBotsClient = createFluidBotsClient({ baseUrl: nextUrl, apiKey: nextKey });
  }
  return sharedFluidBotsClient;
}
