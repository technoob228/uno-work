/**
 * HTTP client for the standalone `uno-proactive` API (`/v1/proactive/*`,
 * `/v1/deliverables`, `/v1/board`), proxied under `/api/v1/work/proactive/*`
 * or a configurable base URL (`VITE_UNO_PROACTIVE_URL` / localStorage override).
 *
 * Designed for **graceful silent fallback** whenever `uno-proactive` is not yet
 * deployed: returns local cached settings, local focus timer, and client-side
 * aggregated deliverables from `fluidBotsClient` with zero noisy errors.
 *
 * @module uno2/proactive/proactiveClient
 */
import { accountRequest, accountTransport } from "../../account/unoAccount";
import { type FluidBotsClient, getSharedFluidBotsClient } from "../fluidBotsClient";
import {
  type AwaySummary,
  createDefaultProactiveSettings,
  type DeliverableItem,
  type DeliverableKind,
  type DeliverablesFilter,
  type DeliverablesShelfResult,
  filterDeliverables,
  inferDeliverableKindFromUrl,
  isFocusModeActive,
  isTraceOrLogUrl,
  PROACTIVE_REVIEWED_STORAGE_KEY,
  PROACTIVE_SETTINGS_CACHE_KEY,
  PROACTIVE_URL_STORAGE_KEY,
  type ProactiveFocusRuntime,
  type ProactiveSettings,
  type ProactiveSettingsPatch,
  type ProactiveSettingsResponse,
} from "./proactiveContract";

const DEFAULT_PROXY_PREFIX = "/api/v1/work/proactive";

function readStorage(key: string): string | null {
  try {
    return typeof window !== "undefined" ? (window.localStorage?.getItem(key) ?? null) : null;
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    if (typeof window !== "undefined") window.localStorage?.setItem(key, value);
  } catch {
    // Private browsing or quota full — ignore silently.
  }
}

function normalizeBaseUrl(raw: string | null | undefined): string | null {
  const clean = raw?.trim() ?? "";
  return clean ? clean.replace(/\/+$/, "") : null;
}

/**
 * Resolves an optional direct base URL for `uno-proactive` (localStorage override
 * or `VITE_UNO_PROACTIVE_URL`). Returns `null` when calls should go through the
 * default account proxy (`/api/v1/work/proactive/*`).
 */
export function resolveProactiveDirectBaseUrl(explicit?: string | null): string | null {
  if (explicit !== undefined) return normalizeBaseUrl(explicit);
  const stored = normalizeBaseUrl(readStorage(PROACTIVE_URL_STORAGE_KEY));
  if (stored) return stored;
  const envVal = (import.meta.env as Record<string, string | undefined> | undefined)
    ?.VITE_UNO_PROACTIVE_URL;
  return normalizeBaseUrl(envVal);
}

// ── Local fallback persistence ───────────────────────────────────────────────

export function readCachedProactiveSettings(): ProactiveSettings {
  const defaults = createDefaultProactiveSettings();
  const raw = readStorage(PROACTIVE_SETTINGS_CACHE_KEY);
  if (!raw) return defaults;
  try {
    const parsed = JSON.parse(raw) as Partial<ProactiveSettings>;
    if (!parsed || typeof parsed !== "object") return defaults;
    return {
      ...defaults,
      ...parsed,
      quiet_hours: {
        start: parsed.quiet_hours?.start ?? defaults.quiet_hours.start,
        end: parsed.quiet_hours?.end ?? defaults.quiet_hours.end,
      },
    };
  } catch {
    return defaults;
  }
}

export function writeCachedProactiveSettings(settings: ProactiveSettings): void {
  writeStorage(PROACTIVE_SETTINGS_CACHE_KEY, JSON.stringify(settings));
}

export function readLocalReviewedMap(): Record<string, string> {
  const raw = readStorage(PROACTIVE_REVIEWED_STORAGE_KEY);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "string") out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

export function writeLocalReviewedItem(id: string, reviewed: boolean, nowIso: string): void {
  const map = readLocalReviewedMap();
  if (reviewed) {
    map[id] = nowIso;
  } else {
    delete map[id];
  }
  writeStorage(PROACTIVE_REVIEWED_STORAGE_KEY, JSON.stringify(map));
}

function applyLocalSettingsPatch(
  current: ProactiveSettings,
  patch: ProactiveSettingsPatch,
  nowMs: number,
): ProactiveSettings {
  let quietHours = current.quiet_hours;
  if (typeof patch.quiet_hours === "string") {
    const [start, end] = patch.quiet_hours.split("-").map((s) => s.trim());
    if (start && end) quietHours = { start, end };
  } else if (patch.quiet_hours && typeof patch.quiet_hours === "object") {
    quietHours = {
      start: patch.quiet_hours.start ?? current.quiet_hours.start,
      end: patch.quiet_hours.end ?? current.quiet_hours.end,
    };
  }
  const focusUntil =
    patch.focus_mode_until === null
      ? undefined
      : patch.focus_mode_until !== undefined
        ? patch.focus_mode_until
        : current.focus_mode_until;

  return {
    ...current,
    ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
    ...(patch.primary_bot_id !== undefined ? { primary_bot_id: patch.primary_bot_id } : {}),
    ...(patch.timezone !== undefined ? { timezone: patch.timezone } : {}),
    ...(patch.morning_brief_hour !== undefined
      ? { morning_brief_hour: patch.morning_brief_hour }
      : {}),
    ...(patch.morning_brief_minute !== undefined
      ? { morning_brief_minute: patch.morning_brief_minute }
      : {}),
    quiet_hours: quietHours,
    ...(focusUntil !== undefined
      ? { focus_mode_until: focusUntil }
      : { focus_mode_until: undefined }),
    ...(patch.max_interrupts_per_day !== undefined
      ? { max_interrupts_per_day: patch.max_interrupts_per_day }
      : {}),
    ...(patch.telegram_brief_enabled !== undefined
      ? { telegram_brief_enabled: patch.telegram_brief_enabled }
      : {}),
    updated_at: new Date(nowMs).toISOString(),
  };
}

// ── Fallback deliverables aggregation from Fluid Bots ────────────────────────

function mapDocKindToDeliverable(kind: string): DeliverableKind {
  if (kind === "code") return "code";
  if (kind === "html") return "site";
  return "doc";
}

export async function aggregateFallbackDeliverables(
  botsClient: FluidBotsClient,
  filter: DeliverablesFilter = {},
): Promise<DeliverablesShelfResult> {
  let bots = [] as Awaited<ReturnType<FluidBotsClient["listBots"]>>;
  try {
    bots = await botsClient.listBots();
  } catch {
    return {
      items: [],
      total: 0,
      unreviewed_count: 0,
      by_kind: { doc: 0, site: 0, report: 0, media: 0, code: 0 },
      source: "fallback",
    };
  }

  const reviewedMap = readLocalReviewedMap();
  const targetBots = filter.bot_id ? bots.filter((b) => b.id === filter.bot_id) : bots;
  const collected: DeliverableItem[] = [];

  await Promise.all(
    targetBots.map(async (bot) => {
      const [docs, tasks] = await Promise.all([
        botsClient.listDocs(bot.id).catch(() => []),
        botsClient.listTasks(bot.id).catch(() => []),
      ]);

      for (const doc of docs) {
        const id = `doc:${bot.id}:${doc.id}`;
        const reviewedAt = reviewedMap[id];
        collected.push({
          id,
          kind: mapDocKindToDeliverable(doc.kind),
          bot_id: bot.id,
          bot_name: bot.name,
          bot_emoji: bot.emoji,
          title: doc.title,
          summary: doc.excerpt || `${doc.kind} · v${doc.version}`,
          doc_id: doc.id,
          source: "bot_doc",
          created_at: doc.updated_at,
          updated_at: doc.updated_at,
          reviewed: reviewedAt !== undefined,
          ...(reviewedAt ? { reviewed_at: reviewedAt } : {}),
        });
      }

      for (const task of tasks) {
        if (task.status !== "done" || task.silent) continue;
        const urls = (task.artifact_urls ?? []).filter((u) => u && !isTraceOrLogUrl(u));
        urls.forEach((url, idx) => {
          const kind = inferDeliverableKindFromUrl(url);
          const id = `task_art:${bot.id}:${task.id}:${idx}`;
          const reviewedAt = reviewedMap[id];
          collected.push({
            id,
            kind,
            bot_id: bot.id,
            bot_name: bot.name,
            bot_emoji: bot.emoji,
            title: task.wish || task.title,
            summary: task.result || task.summary || url,
            url,
            ...(task.project ? { project: task.project } : {}),
            source: kind === "media" ? "media_recording" : "task_artifact",
            task_id: task.id,
            created_at: task.updated_at || task.created_at,
            updated_at: task.updated_at,
            reviewed: reviewedAt !== undefined,
            ...(reviewedAt ? { reviewed_at: reviewedAt } : {}),
          });
        });
      }
    }),
  );

  const filtered = filterDeliverables(collected, filter);
  return { ...filtered, source: "fallback" };
}

// ── Client Factory ───────────────────────────────────────────────────────────

export interface ProactiveClientOptions {
  readonly baseUrl?: string | null | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly botsClient?: FluidBotsClient | undefined;
  readonly now?: () => number;
}

export interface ProactiveClient {
  readonly getSettings: () => Promise<ProactiveSettingsResponse>;
  readonly patchSettings: (patch: ProactiveSettingsPatch) => Promise<ProactiveSettingsResponse>;
  readonly setFocusMode: (input: {
    readonly enabled?: boolean;
    readonly minutes?: number;
    readonly until?: string;
  }) => Promise<{
    readonly settings: ProactiveSettings;
    readonly focus_mode: ProactiveFocusRuntime;
    readonly source: "live" | "fallback";
  }>;
  readonly getAwaySummary: (since?: string) => Promise<AwaySummary | null>;
  readonly listDeliverables: (filter?: DeliverablesFilter) => Promise<DeliverablesShelfResult>;
  readonly markDeliverableReviewed: (
    id: string,
    reviewed: boolean,
  ) => Promise<{ readonly ok: boolean; readonly id: string; readonly reviewed: boolean }>;
}

export function createProactiveClient(options: ProactiveClientOptions = {}): ProactiveClient {
  const directBase = resolveProactiveDirectBaseUrl(options.baseUrl);
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const nowMs = () => (options.now ? options.now() : Date.now());

  async function requestLive<T>(
    method: "GET" | "POST" | "PATCH",
    v1Path: string,
    body?: unknown,
  ): Promise<T | null> {
    if (directBase) {
      try {
        const res = await fetchFn(`${directBase}${v1Path}`, {
          method,
          headers: {
            ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
            "X-Uno-Account": "1",
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
        if (!res.ok) return null;
        return (await res.json()) as T;
      } catch {
        return null;
      }
    }

    if (accountTransport() === "none") return null;
    try {
      const proxyPath = `${DEFAULT_PROXY_PREFIX}${v1Path}`;
      const result = await accountRequest(method, proxyPath, body);
      return result as T;
    } catch {
      return null;
    }
  }

  return {
    async getSettings() {
      const live = await requestLive<{
        readonly settings?: ProactiveSettings;
        readonly runtime?: ProactiveSettingsResponse["runtime"];
      }>("GET", "/v1/proactive/settings");
      if (live?.settings) {
        writeCachedProactiveSettings(live.settings);
        return {
          settings: live.settings,
          ...(live.runtime ? { runtime: live.runtime } : {}),
          source: "live",
        };
      }
      const cached = readCachedProactiveSettings();
      return {
        settings: cached,
        runtime: {
          focus_mode: {
            active: isFocusModeActive(cached.focus_mode_until, nowMs()),
            ...(cached.focus_mode_until ? { until: cached.focus_mode_until } : {}),
          },
        },
        source: "fallback",
      };
    },

    async patchSettings(patch) {
      const live = await requestLive<{
        readonly settings?: ProactiveSettings;
        readonly runtime?: ProactiveSettingsResponse["runtime"];
      }>("PATCH", "/v1/proactive/settings", patch);
      if (live?.settings) {
        writeCachedProactiveSettings(live.settings);
        return {
          settings: live.settings,
          ...(live.runtime ? { runtime: live.runtime } : {}),
          source: "live",
        };
      }
      const next = applyLocalSettingsPatch(readCachedProactiveSettings(), patch, nowMs());
      writeCachedProactiveSettings(next);
      return {
        settings: next,
        runtime: {
          focus_mode: {
            active: isFocusModeActive(next.focus_mode_until, nowMs()),
            ...(next.focus_mode_until ? { until: next.focus_mode_until } : {}),
          },
        },
        source: "fallback",
      };
    },

    async setFocusMode(input) {
      const live = await requestLive<{
        readonly settings?: ProactiveSettings;
        readonly focus_mode?: ProactiveFocusRuntime;
      }>("POST", "/v1/proactive/focus", input);
      if (live?.settings && live.focus_mode) {
        writeCachedProactiveSettings(live.settings);
        return { settings: live.settings, focus_mode: live.focus_mode, source: "live" };
      }

      const refNow = nowMs();
      let focusUntil: string | null = null;
      if (input.enabled === false) {
        focusUntil = null;
      } else if (input.until) {
        focusUntil = input.until;
      } else {
        const mins = Math.max(1, Math.min(24 * 60, Math.floor(input.minutes ?? 60)));
        focusUntil = new Date(refNow + mins * 60_000).toISOString();
      }
      const next = applyLocalSettingsPatch(
        readCachedProactiveSettings(),
        { focus_mode_until: focusUntil },
        refNow,
      );
      writeCachedProactiveSettings(next);
      return {
        settings: next,
        focus_mode: {
          active: isFocusModeActive(next.focus_mode_until, refNow),
          ...(next.focus_mode_until ? { until: next.focus_mode_until } : {}),
        },
        source: "fallback",
      };
    },

    async getAwaySummary(since) {
      const qs = since ? `?since=${encodeURIComponent(since)}` : "";
      const live = await requestLive<AwaySummary>("GET", `/v1/proactive/away${qs}`);
      if (live && typeof live.has_updates === "boolean") {
        return { ...live, source: "live" };
      }
      return null;
    },

    async listDeliverables(filter = {}) {
      const params = new URLSearchParams();
      if (filter.kind) params.set("kind", filter.kind);
      if (filter.bot_id) params.set("bot_id", filter.bot_id);
      if (filter.reviewed !== undefined) params.set("reviewed", String(filter.reviewed));
      if (filter.project) params.set("project", filter.project);
      if (filter.since) params.set("since", filter.since);
      if (filter.q) params.set("q", filter.q);
      if (filter.limit !== undefined) params.set("limit", String(filter.limit));
      const qs = params.toString();

      const live = await requestLive<DeliverablesShelfResult>(
        "GET",
        `/v1/deliverables${qs ? `?${qs}` : ""}`,
      );
      if (live && Array.isArray(live.items)) {
        return { ...live, source: "live" };
      }
      const botsClient = options.botsClient ?? getSharedFluidBotsClient();
      return aggregateFallbackDeliverables(botsClient, filter);
    },

    async markDeliverableReviewed(id, reviewed) {
      const nowIso = new Date(nowMs()).toISOString();
      writeLocalReviewedItem(id, reviewed, nowIso);
      await requestLive("POST", `/v1/deliverables/${encodeURIComponent(id)}/review`, {
        reviewed,
      });
      return { ok: true, id, reviewed };
    },
  };
}

let sharedProactiveClient: ProactiveClient | null = null;

export function getSharedProactiveClient(): ProactiveClient {
  if (!sharedProactiveClient) {
    sharedProactiveClient = createProactiveClient();
  }
  return sharedProactiveClient;
}

export function resetSharedProactiveClient(): void {
  sharedProactiveClient = null;
}
