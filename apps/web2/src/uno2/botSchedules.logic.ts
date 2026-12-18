/**
 * Plain-words logic for cloud bot schedules: turning a preset (Daily /
 * Weekdays / Weekly at a local time) into the 5-field UTC cron the service
 * runs, describing a cron back in human words, and small time formatters.
 *
 * @module uno2/botSchedules.logic
 */

export type SchedulePreset = "daily" | "weekdays" | "weekly" | "custom";

export const WEEKDAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

export interface ScheduleDraftTiming {
  readonly preset: SchedulePreset;
  /** `HH:MM` in the person's local time. */
  readonly time: string;
  /** 0 = Sunday … 6 = Saturday (weekly only). */
  readonly weekday: number;
  /** Used as-is for `custom` (already UTC). */
  readonly customCron: string;
}

const CRON_FIELD =
  /^(?:\*|\d{1,2}(?:-\d{1,2})?)(?:\/\d{1,2})?(?:,(?:\*|\d{1,2}(?:-\d{1,2})?)(?:\/\d{1,2})?)*$/;

/** Five space-separated fields of digits, `*`, ranges, lists and steps. */
export function isValidCron(expr: string): boolean {
  const fields = expr.trim().split(/\s+/);
  return fields.length === 5 && fields.every((field) => CRON_FIELD.test(field));
}

function parseTime(time: string): { readonly hour: number; readonly minute: number } | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(time.trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  return hour < 24 && minute < 60 ? { hour, minute } : null;
}

/**
 * Local `HH:MM` → UTC hour/minute and how the day shifts (-1, 0, +1), using
 * today's offset (`offsetMinutes` = `Date#getTimezoneOffset()`, minutes
 * behind UTC; Moscow is -180).
 */
export function localTimeToUtc(
  time: string,
  offsetMinutes: number = new Date().getTimezoneOffset(),
): { readonly hour: number; readonly minute: number; readonly dayShift: number } | null {
  const parsed = parseTime(time);
  if (!parsed) return null;
  const total = parsed.hour * 60 + parsed.minute + offsetMinutes;
  const dayShift = total < 0 ? -1 : total >= 24 * 60 ? 1 : 0;
  const wrapped = ((total % (24 * 60)) + 24 * 60) % (24 * 60);
  return { hour: Math.floor(wrapped / 60), minute: wrapped % 60, dayShift };
}

const shiftDay = (day: number, shift: number) => (((day + shift) % 7) + 7) % 7;

/** The UTC cron for a draft, or null when the time or custom cron is invalid. */
export function cronForTiming(
  timing: ScheduleDraftTiming,
  offsetMinutes: number = new Date().getTimezoneOffset(),
): string | null {
  if (timing.preset === "custom") {
    const expr = timing.customCron.trim().replaceAll(/\s+/g, " ");
    return isValidCron(expr) ? expr : null;
  }
  const utc = localTimeToUtc(timing.time, offsetMinutes);
  if (!utc) return null;
  const head = `${utc.minute} ${utc.hour} * *`;
  if (timing.preset === "daily") return `${head} *`;
  if (timing.preset === "weekly") return `${head} ${shiftDay(timing.weekday, utc.dayShift)}`;
  // Weekdays Mon–Fri, moved with the day when UTC falls on another date.
  if (utc.dayShift === 0) return `${head} 1-5`;
  return utc.dayShift < 0 ? `${head} 0-4` : `${head} 2-6`;
}

/** `Fridays at 15:00` — the local words for a preset draft. */
export function labelForTiming(timing: ScheduleDraftTiming): string {
  const time = parseTime(timing.time) ? timing.time.padStart(5, "0") : timing.time;
  if (timing.preset === "daily") return `Daily at ${time}`;
  if (timing.preset === "weekdays") return `Weekdays at ${time}`;
  if (timing.preset === "weekly") return `${WEEKDAY_NAMES[timing.weekday] ?? "Monday"}s at ${time}`;
  return "Custom";
}

const pad2 = (value: number) => String(value).padStart(2, "0");

/** Human words for a UTC cron: `Fridays at 12:00 UTC`, `Dec 17 at 12:00 UTC`. */
export function describeCron(expr: string): string {
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) return expr;
  const [minute, hour, dom, month, dow] = fields as [string, string, string, string, string];
  if (!/^\d+$/.test(minute) || !/^\d+$/.test(hour)) return `Custom · ${expr}`;
  const at = `${pad2(Number(hour))}:${pad2(Number(minute))} UTC`;
  if (dom === "*" && month === "*") {
    if (dow === "*") return `Daily at ${at}`;
    if (dow === "1-5") return `Weekdays at ${at}`;
    if (/^\d$/.test(dow)) return `${WEEKDAY_NAMES[Number(dow) % 7]}s at ${at}`;
  }
  if (/^\d+$/.test(dom) && /^\d+$/.test(month) && dow === "*") {
    return `${MONTHS[(Number(month) - 1) % 12]} ${Number(dom)} at ${at}`;
  }
  if (/^\d+$/.test(dom) && month === "*" && dow === "*") {
    return `Monthly on day ${Number(dom)} at ${at}`;
  }
  return `Custom · ${expr}`;
}

/** What a schedule row shows: its own label, else the cron in words. */
export function scheduleWhen(schedule: { readonly label?: string; readonly cron: string }): string {
  return schedule.label?.trim() || describeCron(schedule.cron);
}

/** `just now`, `5 min ago`, `3 h ago`, `yesterday`, `Dec 5`. */
export function formatRelativeTime(
  iso: string | null | undefined,
  nowMs: number = Date.now(),
): string {
  if (!iso) return "";
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return "";
  const diff = Math.max(0, nowMs - at);
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  if (hours < 48) return "yesterday";
  const date = new Date(at);
  return `${MONTHS[date.getUTCMonth()]} ${date.getUTCDate()}`;
}

/** `420 ms`, `1.8 s`, `3 min 34 s`. */
export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return "";
  if (ms < 1_000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) {
    const seconds = ms / 1_000;
    return `${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)} s`;
  }
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1_000);
  return seconds > 0 ? `${minutes} min ${seconds} s` : `${minutes} min`;
}
