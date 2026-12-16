/**
 * Frontend contracts and pure logic for Wave 2 Proactivity, «Фокус»,
 * «Пока тебя не было» and Полка «Готовое» (`Deliverables / Make`).
 *
 * Mirrors `/uno-proactive/src/types.ts` and `/uno-proactive/src/deliverables.ts`.
 *
 * @module uno2/proactive/proactiveContract
 */

export type ProactiveOutcome = "SILENT_OK" | "QUEUE_DIGEST" | "INTERRUPT";
export type ProactiveUrgency = "low" | "normal" | "critical";

export interface QuietHoursConfig {
  readonly start: string; // HH:MM
  readonly end: string; // HH:MM
}

export interface ProactiveSettings {
  readonly enabled: boolean;
  readonly primary_bot_id: string;
  readonly timezone: string;
  readonly morning_brief_hour: number;
  readonly morning_brief_minute: number;
  readonly quiet_hours: QuietHoursConfig;
  readonly focus_mode_until?: string | undefined;
  readonly max_interrupts_per_day: number;
  readonly background_model: string;
  readonly telegram_brief_enabled: boolean;
  readonly updated_at: string;
}

export interface ProactiveSettingsPatch {
  readonly enabled?: boolean;
  readonly primary_bot_id?: string;
  readonly timezone?: string;
  readonly morning_brief_hour?: number;
  readonly morning_brief_minute?: number;
  readonly quiet_hours?: Partial<QuietHoursConfig> | string;
  readonly focus_mode_until?: string | null;
  readonly max_interrupts_per_day?: number;
  readonly background_model?: string;
  readonly telegram_brief_enabled?: boolean;
}

export interface ProactiveFocusRuntime {
  readonly active: boolean;
  readonly until?: string | undefined;
}

export interface ProactiveSettingsResponse {
  readonly settings: ProactiveSettings;
  readonly runtime?: {
    readonly quiet_hours?: { readonly active: boolean };
    readonly focus_mode?: ProactiveFocusRuntime;
  };
  readonly source: "live" | "fallback";
}

export interface AwayHighlight {
  readonly kind: "waiting_review" | "done" | "digest" | "deliverable" | "running";
  readonly bot_id: string;
  readonly bot_name: string;
  readonly bot_emoji: string;
  readonly title: string;
  readonly summary: string;
  readonly updated_at: string;
  readonly task_id?: string | undefined;
  readonly card_id?: string | undefined;
  readonly deliverable_id?: string | undefined;
}

export interface AwaySummary {
  readonly since: string;
  readonly generated_at: string;
  readonly done_count: number;
  readonly waiting_review_count: number;
  readonly running_count: number;
  readonly new_deliverables_count: number;
  readonly has_updates: boolean;
  readonly headline: string;
  readonly highlights: readonly AwayHighlight[];
  readonly source?: "live" | "fallback";
}

export type DeliverableKind = "doc" | "site" | "report" | "media" | "code";

export const DELIVERABLE_KIND_LABELS: Readonly<Record<DeliverableKind | "all", string>> = {
  all: "Все",
  doc: "Доки",
  site: "Сайты",
  report: "Отчёты",
  media: "Медиа",
  code: "Код",
};

export interface DeliverableItem {
  readonly id: string;
  readonly kind: DeliverableKind;
  readonly bot_id: string;
  readonly bot_name?: string | undefined;
  readonly bot_emoji?: string | undefined;
  readonly title: string;
  readonly summary: string;
  readonly url?: string | undefined;
  readonly path?: string | undefined;
  readonly project?: string | undefined;
  readonly source: "bot_doc" | "task_artifact" | "report_card" | "manual" | "media_recording";
  readonly doc_id?: string | undefined;
  readonly task_id?: string | undefined;
  readonly created_at: string;
  readonly updated_at?: string | undefined;
  readonly reviewed: boolean;
  readonly reviewed_at?: string | undefined;
  readonly meta?: Readonly<Record<string, unknown>> | undefined;
}

export interface DeliverablesFilter {
  readonly kind?: DeliverableKind | undefined;
  readonly bot_id?: string | undefined;
  readonly reviewed?: boolean | undefined;
  readonly project?: string | undefined;
  readonly since?: string | undefined;
  readonly q?: string | undefined;
  readonly limit?: number | undefined;
}

export interface DeliverablesShelfResult {
  readonly items: readonly DeliverableItem[];
  readonly total: number;
  readonly unreviewed_count: number;
  readonly by_kind: Readonly<Record<DeliverableKind, number>>;
  readonly source?: "live" | "fallback";
}

export type FocusModePreset = "1h" | "2h" | "until_off" | "off";

// ── Storage keys & Defaults ──────────────────────────────────────────────────

export const PROACTIVE_URL_STORAGE_KEY = "uno2:proactive-url";
export const PROACTIVE_SETTINGS_CACHE_KEY = "uno2:proactive-settings-v1";
export const PROACTIVE_REVIEWED_STORAGE_KEY = "uno2:deliverables-reviewed-v1";
export const PROACTIVE_LAST_VISIT_KEY = "uno2:last-visit-at-v1";
export const PROACTIVE_AWAY_DISMISSED_KEY = "uno2:away-dismissed-key-v1";

/** Sentinel duration (24h, max allowed by /v1/proactive/focus) used for "До выключения". */
export const FOCUS_UNTIL_OFF_MINUTES = 24 * 60;

export function detectLocalTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export function createDefaultProactiveSettings(): ProactiveSettings {
  return {
    enabled: true,
    primary_bot_id: "",
    timezone: detectLocalTimezone(),
    morning_brief_hour: 9,
    morning_brief_minute: 0,
    quiet_hours: { start: "22:30", end: "08:30" },
    max_interrupts_per_day: 4,
    background_model: "uno/fast",
    telegram_brief_enabled: false,
    updated_at: new Date(0).toISOString(),
  };
}

// ── Pure helpers (tested directly in Vitest) ─────────────────────────────────

export function isFocusModeActive(
  untilIso: string | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (!untilIso) return false;
  const untilMs = Date.parse(untilIso);
  return Number.isFinite(untilMs) && untilMs > nowMs;
}

export function formatFocusRemaining(
  untilIso: string | null | undefined,
  nowMs: number = Date.now(),
): string | null {
  if (!untilIso) return null;
  const untilMs = Date.parse(untilIso);
  if (!Number.isFinite(untilMs) || untilMs <= nowMs) return null;
  const diffMin = Math.max(1, Math.ceil((untilMs - nowMs) / 60_000));
  if (diffMin >= 12 * 60) return "до выключения";
  if (diffMin < 60) return `${diffMin} мин`;
  const hours = Math.floor(diffMin / 60);
  const mins = diffMin % 60;
  return mins === 0 ? `${hours} ч` : `${hours} ч ${mins} мин`;
}

export function focusPresetToRequest(
  preset: FocusModePreset,
): { readonly enabled: false } | { readonly enabled: true; readonly minutes: number } {
  if (preset === "off") return { enabled: false };
  if (preset === "1h") return { enabled: true, minutes: 60 };
  if (preset === "2h") return { enabled: true, minutes: 120 };
  return { enabled: true, minutes: FOCUS_UNTIL_OFF_MINUTES };
}

export function filterDeliverables(
  items: readonly DeliverableItem[],
  filter: DeliverablesFilter = {},
): DeliverablesShelfResult {
  const byKindAll: Record<DeliverableKind, number> = {
    doc: 0,
    site: 0,
    report: 0,
    media: 0,
    code: 0,
  };

  let scoped = [...items];
  if (filter.bot_id) {
    scoped = scoped.filter((item) => item.bot_id === filter.bot_id);
  }
  if (filter.project) {
    const needle = filter.project.trim().toLowerCase();
    scoped = scoped.filter((item) => item.project?.trim().toLowerCase() === needle);
  }
  if (filter.since) {
    const sinceMs = Date.parse(filter.since);
    if (Number.isFinite(sinceMs)) {
      scoped = scoped.filter((item) => {
        const ts = Date.parse(item.updated_at || item.created_at);
        return Number.isFinite(ts) && ts >= sinceMs;
      });
    }
  }
  if (filter.q && filter.q.trim()) {
    const needle = filter.q.trim().toLowerCase();
    scoped = scoped.filter((item) =>
      [item.title, item.summary, item.bot_name ?? "", item.project ?? "", item.url ?? ""]
        .join(" ")
        .toLowerCase()
        .includes(needle),
    );
  }

  // Sort newest first
  scoped.sort((a, b) => {
    const ta = Date.parse(a.updated_at || a.created_at) || 0;
    const tb = Date.parse(b.updated_at || b.created_at) || 0;
    if (tb !== ta) return tb - ta;
    return b.id.localeCompare(a.id);
  });

  if (filter.kind) {
    scoped = scoped.filter((item) => item.kind === filter.kind);
  }
  if (filter.reviewed !== undefined) {
    scoped = scoped.filter((item) => item.reviewed === filter.reviewed);
  }

  let unreviewedCount = 0;
  for (const item of scoped) {
    byKindAll[item.kind] = (byKindAll[item.kind] ?? 0) + 1;
    if (!item.reviewed) unreviewedCount += 1;
  }

  const limit = Math.max(1, Math.min(200, Math.floor(filter.limit ?? 100)));
  return {
    items: scoped.slice(0, limit),
    total: scoped.length,
    unreviewed_count: unreviewedCount,
    by_kind: byKindAll,
  };
}

export function formatAwayCompactSummary(
  summary: Pick<AwaySummary, "done_count" | "waiting_review_count" | "new_deliverables_count">,
): string | null {
  const parts: string[] = [];
  if (summary.done_count > 0) parts.push(`${summary.done_count} готово`);
  if (summary.waiting_review_count > 0) {
    parts.push(
      summary.waiting_review_count === 1
        ? "1 ждёт приёмки"
        : `${summary.waiting_review_count} ждут приёмки`,
    );
  }
  if (summary.new_deliverables_count > 0) {
    parts.push(`${summary.new_deliverables_count} на полке «Готовое»`);
  }
  return parts.length > 0 ? parts.join(" · ") : null;
}

const TRACE_OR_LOG_RE = /(?:\/|%2F)(?:traces|logs)(?:\/|%2F)/i;
const MEDIA_EXT_RE = /\.(mp4|mov|webm|mkv|wav|mp3|m4a|ogg|aac|png|jpg|jpeg|webp|gif)(?:[?#]|$)/i;
const MEDIA_PATH_RE = /(?:^|\/)(?:media|recordings|voice|screen|camera|captures)(?:\/|$)/i;
const CODE_EXT_RE =
  /\.(ts|tsx|js|jsx|mjs|go|py|rs|java|c|cpp|h|sql|sh|yaml|yml|toml|diff|patch)(?:[?#]|$)/i;
const CODE_URL_RE = /github\.com\/[^/]+\/[^/]+\/(?:pull|commit|blob|tree)\//i;
const DOC_EXT_RE = /\.(md|markdown|pdf|csv|txt|docx|xlsx|pptx)(?:[?#]|$)/i;

export function inferDeliverableKindFromUrl(url: string): DeliverableKind {
  const clean = url.trim();
  if (MEDIA_EXT_RE.test(clean) || MEDIA_PATH_RE.test(clean)) return "media";
  if (CODE_URL_RE.test(clean) || CODE_EXT_RE.test(clean)) return "code";
  if (DOC_EXT_RE.test(clean)) return "doc";
  if (/^https?:\/\//i.test(clean)) return "site";
  return "report";
}

export function isTraceOrLogUrl(url: string): boolean {
  return TRACE_OR_LOG_RE.test(url);
}
