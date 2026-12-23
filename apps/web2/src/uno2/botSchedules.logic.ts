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

const SHORT_WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

const IANA_ZONE_RE =
  /\b(?:Africa|America|Antarctica|Arctic|Asia|Atlantic|Australia|Europe|Indian|Pacific|Etc)\/[A-Za-z0-9_+-]+(?:\/[A-Za-z0-9_+-]+)?\b/g;

export interface ScheduleTimeOptions {
  readonly nowMs?: number;
  readonly timeZone?: string;
  readonly localTimeZone?: string;
  readonly localOffsetMinutes?: number;
  readonly offsetMinutes?: number;
}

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

const formatClock = (hour: number, minute: number) =>
  `${hour === 0 ? "00" : String(hour)}:${pad2(minute)}`;

/** True when the schedule carries extra cadence rules that make 5-field cron incomplete. */
export function hasScheduleRhythm(schedule: { readonly rhythm?: unknown }): boolean {
  const { rhythm } = schedule;
  if (rhythm === null || rhythm === undefined) return false;
  if (typeof rhythm === "string") return rhythm.trim().length > 0;
  if (Array.isArray(rhythm)) return rhythm.length > 0;
  if (typeof rhythm === "object") return Object.keys(rhythm).length > 0;
  return Boolean(rhythm);
}

function isRhythmOnce(rhythm: unknown): boolean {
  if (typeof rhythm === "string") {
    const lower = rhythm.trim().toLowerCase();
    return lower === "once" || lower === "one_shot";
  }
  if (rhythm && typeof rhythm === "object" && !Array.isArray(rhythm)) {
    const rec = rhythm as Record<string, unknown>;
    const tag = String(rec["kind"] ?? rec["type"] ?? "")
      .trim()
      .toLowerCase();
    return tag === "once" || tag === "one_shot";
  }
  return false;
}

function parseFixedDateCron(
  expr: string,
): { readonly minute: number; readonly hour: number; readonly dom: number; readonly month: number } | null {
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const [minute, hour, dom, month, dow] = fields as [string, string, string, string, string];
  if (
    !/^\d+$/.test(minute) ||
    !/^\d+$/.test(hour) ||
    !/^\d+$/.test(dom) ||
    !/^\d+$/.test(month) ||
    dow !== "*"
  ) {
    return null;
  }
  const m = Number(minute);
  const h = Number(hour);
  const d = Number(dom);
  const mo = Number(month);
  if (m > 59 || h > 23 || d < 1 || d > 31 || mo < 1 || mo > 12) return null;
  return { minute: m, hour: h, dom: d, month: mo };
}

/** True for a one-time reminder (explicit flag, `once` rhythm, or fixed day+month cron). */
export function isOneShotSchedule(schedule: {
  readonly cron?: string;
  readonly rhythm?: unknown;
  readonly once?: boolean;
  readonly one_shot?: boolean;
}): boolean {
  if (schedule.once === true || schedule.one_shot === true) return true;
  if (isRhythmOnce(schedule.rhythm)) return true;
  if (hasScheduleRhythm(schedule)) return false;
  return Boolean(schedule.cron && parseFixedDateCron(schedule.cron));
}

function intendedFixedDateMs(
  expr: string,
  createdAt: string | undefined,
  nowMs: number,
): number | null {
  const fixed = parseFixedDateCron(expr);
  if (!fixed) return null;
  const createdMs = createdAt ? Date.parse(createdAt) : NaN;
  const hasCreated = Number.isFinite(createdMs);
  const refMs = hasCreated ? createdMs : nowMs;
  const refYear = new Date(refMs).getUTCFullYear();
  for (let yearOffset = 0; yearOffset <= 4; yearOffset += 1) {
    const year = refYear + yearOffset;
    const ms = Date.UTC(year, fixed.month - 1, fixed.dom, fixed.hour, fixed.minute);
    const check = new Date(ms);
    if (check.getUTCMonth() !== fixed.month - 1 || check.getUTCDate() !== fixed.dom) continue;
    if (!hasCreated || ms >= createdMs) return ms;
  }
  return null;
}

/**
 * Whether a schedule belongs in Tasks' Scheduled section: recurring schedules
 * stay visible (including paused ones); one-shot reminders vanish once they
 * have already fired or passed.
 */
export function isVisibleScheduledItem(
  schedule: {
    readonly cron: string;
    readonly enabled: boolean;
    readonly rhythm?: unknown;
    readonly once?: boolean;
    readonly one_shot?: boolean;
    readonly next_run_at?: string;
    readonly last_run_at?: string;
    readonly created_at?: string;
  },
  nowMs: number = Date.now(),
): boolean {
  if (!isOneShotSchedule(schedule)) return true;
  const nextMs = schedule.next_run_at ? Date.parse(schedule.next_run_at) : NaN;
  if (Number.isFinite(nextMs)) {
    return nextMs > nowMs;
  }
  if (schedule.last_run_at && schedule.last_run_at.trim().length > 0) {
    return false;
  }
  const fixedMs = intendedFixedDateMs(schedule.cron, schedule.created_at, nowMs);
  if (fixedMs !== null) {
    return fixedMs > nowMs;
  }
  return schedule.enabled;
}

function parseCronFieldValues(
  field: string,
  min: number,
  max: number,
  wrapSeven = false,
): readonly number[] | null {
  const values = new Set<number>();
  for (const part of field.split(",")) {
    const [rangePart, stepPart, ...extra] = part.split("/");
    if (!rangePart || extra.length > 0) return null;
    const step = stepPart === undefined ? 1 : Number(stepPart);
    if (!Number.isInteger(step) || step <= 0) return null;
    let start: number;
    let end: number;
    if (rangePart === "*") {
      start = min;
      end = max;
    } else if (rangePart.includes("-")) {
      const [lo, hi, ...rest] = rangePart.split("-");
      if (!lo || !hi || rest.length > 0 || !/^\d+$/.test(lo) || !/^\d+$/.test(hi)) return null;
      start = Number(lo);
      end = Number(hi);
    } else if (/^\d+$/.test(rangePart)) {
      start = Number(rangePart);
      end = stepPart === undefined ? start : max;
    } else {
      return null;
    }
    const maxBound = wrapSeven ? 7 : max;
    if (start < min || end > maxBound || start > end) return null;
    for (let value = start; value <= end; value += step) {
      values.add(wrapSeven && value === 7 ? 0 : value);
    }
  }
  return values.size > 0 ? [...values].toSorted((a, b) => a - b) : null;
}

/** Next UTC fire timestamp strictly after `nowMs` for a 5-field UTC cron, or null. */
export function nextCronRunMs(expr: string, nowMs: number = Date.now()): number | null {
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const [minField, hourField, domField, monthField, dowField] = fields as [
    string,
    string,
    string,
    string,
    string,
  ];
  const minutes = parseCronFieldValues(minField, 0, 59);
  const hours = parseCronFieldValues(hourField, 0, 23);
  const doms = parseCronFieldValues(domField, 1, 31);
  const months = parseCronFieldValues(monthField, 1, 12);
  const dows = parseCronFieldValues(dowField, 0, 6, true);
  if (!minutes || !hours || !doms || !months || !dows) return null;

  const domSet = new Set(doms);
  const monthSet = new Set(months);
  const dowSet = new Set(dows);
  const domRestricted = domField !== "*";
  const dowRestricted = dowField !== "*";

  const startMs = Math.floor(nowMs / 60_000) * 60_000 + 60_000;
  const startDate = new Date(startMs);
  const startDayUtc = Date.UTC(
    startDate.getUTCFullYear(),
    startDate.getUTCMonth(),
    startDate.getUTCDate(),
  );
  const startHour = startDate.getUTCHours();
  const startMinute = startDate.getUTCMinutes();

  for (let dayOffset = 0; dayOffset <= 1466; dayOffset += 1) {
    const dayDate = new Date(startDayUtc + dayOffset * 86_400_000);
    const month = dayDate.getUTCMonth() + 1;
    if (!monthSet.has(month)) continue;
    const dom = dayDate.getUTCDate();
    const dow = dayDate.getUTCDay();
    const dayMatches =
      domRestricted && dowRestricted
        ? domSet.has(dom) || dowSet.has(dow)
        : domRestricted
          ? domSet.has(dom)
          : dowRestricted
            ? dowSet.has(dow)
            : true;
    if (!dayMatches) continue;

    if (dayOffset === 0) {
      for (const hour of hours) {
        if (hour < startHour) continue;
        for (const minute of minutes) {
          if (hour === startHour && minute < startMinute) continue;
          return Date.UTC(dayDate.getUTCFullYear(), month - 1, dom, hour, minute);
        }
      }
      continue;
    }
    return Date.UTC(dayDate.getUTCFullYear(), month - 1, dom, hours[0]!, minutes[0]!);
  }
  return null;
}

/** Next fire timestamp for an active schedule; null when paused or when rhythm hides it. */
export function nextScheduleRunMs(
  schedule: {
    readonly cron: string;
    readonly enabled: boolean;
    readonly rhythm?: unknown;
    readonly once?: boolean;
    readonly one_shot?: boolean;
    readonly next_run_at?: string;
    readonly last_run_at?: string;
    readonly created_at?: string;
  },
  nowMs: number = Date.now(),
): number | null {
  if (!schedule.enabled) return null;
  const parsedNext = schedule.next_run_at ? Date.parse(schedule.next_run_at) : NaN;
  if (Number.isFinite(parsedNext)) {
    return parsedNext > nowMs ? parsedNext : null;
  }
  if (isOneShotSchedule(schedule)) {
    if (schedule.last_run_at?.trim()) return null;
    const fixed = intendedFixedDateMs(schedule.cron, schedule.created_at, nowMs);
    return fixed !== null && fixed > nowMs ? fixed : null;
  }
  if (hasScheduleRhythm(schedule)) return null;
  return nextCronRunMs(schedule.cron, nowMs);
}

/**
 * UTC offset in minutes behind UTC (matching `Date#getTimezoneOffset()`, so
 * UTC+3 is -180 and UTC-3 is +180), or null when the zone is unknown.
 */
function timezoneOffsetMinutes(timeZone: string, atMs: number): number | null {
  try {
    const date = new Date(atMs);
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(date);
    const map = new Map(parts.map((part) => [part.type, part.value] as const));
    const year = Number(map.get("year"));
    const month = Number(map.get("month"));
    const day = Number(map.get("day"));
    const hour = Number(map.get("hour")) % 24;
    const minute = Number(map.get("minute"));
    if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return null;
    const asUtc = Date.UTC(year, month - 1, day, hour, minute);
    const utcMinuteMs = Math.floor(atMs / 60_000) * 60_000;
    return Math.round((utcMinuteMs - asUtc) / 60_000);
  } catch {
    return null;
  }
}

function resolvedLocalOffsetMinutes(options?: ScheduleTimeOptions): number {
  const nowMs = options?.nowMs ?? Date.now();
  if (options?.localOffsetMinutes !== undefined) return options.localOffsetMinutes;
  if (options?.offsetMinutes !== undefined) return options.offsetMinutes;
  const zone = options?.localTimeZone ?? options?.timeZone;
  if (zone) {
    const computed = timezoneOffsetMinutes(zone, nowMs);
    if (computed !== null) return computed;
  }
  return new Date(nowMs).getTimezoneOffset();
}

/**
 * Formats a schedule timezone in plain words ("Moscow time", "Buenos Aires time",
 * "UTC") and returns null when its offset matches the person's own clock.
 */
export function formatScheduleTimezone(
  timezone: string | null | undefined,
  options?: ScheduleTimeOptions,
): string | null {
  const raw = timezone?.trim();
  if (!raw) return null;
  const nowMs = options?.nowMs ?? Date.now();
  const tzOffset = timezoneOffsetMinutes(raw, nowMs);
  const localOffset = resolvedLocalOffsetMinutes(options);
  if (tzOffset !== null && tzOffset === localOffset) return null;

  if (/^(?:UTC|GMT|Etc\/UTC|Etc\/GMT)$/i.test(raw)) return "UTC";
  const etcMatch = /^Etc\/GMT([+-])(\d+)$/i.exec(raw);
  if (etcMatch) {
    // POSIX Etc/GMT signs are inverted relative to UTC offsets.
    const flipped = etcMatch[1] === "+" ? "-" : "+";
    return `UTC${flipped}${etcMatch[2]}`;
  }
  if (/\btime$/i.test(raw) || /^UTC[+-]\d+(?::\d{2})?$/i.test(raw)) return raw;
  if (raw.includes("/")) {
    const city = raw.split("/").at(-1)?.replaceAll("_", " ").trim();
    if (city) return `${city} time`;
  }
  return raw;
}

/** Removes same-offset IANA codes and humanizes different-offset IANA codes inside a label. */
export function sanitizeScheduleLabel(
  label: string | null | undefined,
  options?: ScheduleTimeOptions,
): string {
  const raw = label?.trim() ?? "";
  if (!raw) return "";
  if (!raw.includes("/")) return raw;
  const replaced = raw.replace(IANA_ZONE_RE, (zone) => formatScheduleTimezone(zone, options) ?? "");
  return replaced
    .replace(/\(\s*\)/g, "")
    .replace(/\s*·\s*·\s*/g, " · ")
    .replace(/^\s*·\s*|\s*·\s*$/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function localDateParts(
  atMs: number,
  timeZone?: string,
): {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly weekday: number;
  readonly hour: number;
  readonly minute: number;
} {
  const date = new Date(atMs);
  if (!timeZone) {
    return {
      year: date.getFullYear(),
      month: date.getMonth() + 1,
      day: date.getDate(),
      weekday: date.getDay(),
      hour: date.getHours(),
      minute: date.getMinutes(),
    };
  }
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const map = new Map(parts.map((part) => [part.type, part.value] as const));
  const year = Number(map.get("year"));
  const month = Number(map.get("month"));
  const day = Number(map.get("day"));
  const hour = Number(map.get("hour")) % 24;
  const minute = Number(map.get("minute"));
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return { year, month, day, weekday, hour, minute };
}

/** Next run timestamp in the person's local clock: `Today at 19:00`, `Tomorrow at 10:00`, `Fri at 9:00`, `Jan 5 at 10:30`. */
export function formatNextRun(atMs: number, options?: ScheduleTimeOptions): string {
  const nowMs = options?.nowMs ?? Date.now();
  const zone = options?.timeZone ?? options?.localTimeZone;
  const now = localDateParts(nowMs, zone);
  const target = localDateParts(atMs, zone);
  const nowDay = Math.floor(Date.UTC(now.year, now.month - 1, now.day) / 86_400_000);
  const targetDay = Math.floor(Date.UTC(target.year, target.month - 1, target.day) / 86_400_000);
  const diffDays = targetDay - nowDay;
  const clock = formatClock(target.hour, target.minute);
  if (diffDays === 0) return `Today at ${clock}`;
  if (diffDays === 1) return `Tomorrow at ${clock}`;
  if (diffDays >= 2 && diffDays <= 6) return `${SHORT_WEEKDAYS[target.weekday]} at ${clock}`;
  return `${MONTHS[(target.month - 1) % 12]} ${target.day} at ${clock}`;
}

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

/** Human words for a 5-field UTC cron in the person's local clock (`Every day at 9:00`, `Weekdays at 8:00`). */
export function describeCronInLocalTime(expr: string, options?: ScheduleTimeOptions): string {
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) return expr;
  const [minute, hour, dom, month, dow] = fields as [string, string, string, string, string];
  const minStep = /^\*\/(\d+)$/.exec(minute);
  if (minStep && hour === "*" && dom === "*" && month === "*" && dow === "*") {
    return `Every ${Number(minStep[1])} min`;
  }
  if (minute === "0" && hour === "*" && dom === "*" && month === "*" && dow === "*") {
    return "Every hour";
  }
  const hourStep = /^\*\/(\d+)$/.exec(hour);
  if (minute === "0" && hourStep && dom === "*" && month === "*" && dow === "*") {
    return `Every ${Number(hourStep[1])} hours`;
  }
  if (!/^\d+$/.test(minute) || !/^\d+$/.test(hour)) return describeCron(expr);

  const offset = resolvedLocalOffsetMinutes(options);
  const localTotal = Number(hour) * 60 + Number(minute) - offset;
  const dayShift = localTotal < 0 ? -1 : localTotal >= 24 * 60 ? 1 : 0;
  const wrapped = ((localTotal % (24 * 60)) + 24 * 60) % (24 * 60);
  const clock = formatClock(Math.floor(wrapped / 60), wrapped % 60);

  if (dom === "*" && month === "*") {
    if (dow === "*") return `Every day at ${clock}`;
    const parsedDays = parseCronFieldValues(dow, 0, 6, true);
    if (parsedDays) {
      const shifted = [...new Set(parsedDays.map((day) => shiftDay(day, dayShift)))].toSorted(
        (a, b) => a - b,
      );
      if (shifted.length === 7) return `Every day at ${clock}`;
      if (shifted.length === 5 && shifted[0] === 1 && shifted[4] === 5) {
        return `Weekdays at ${clock}`;
      }
      if (shifted.length === 2 && shifted[0] === 0 && shifted[1] === 6) {
        return `Weekends at ${clock}`;
      }
      if (shifted.length === 1) {
        return `${WEEKDAY_NAMES[shifted[0]!] ?? "Monday"}s at ${clock}`;
      }
    }
  }
  if (/^\d+$/.test(dom) && month === "*" && dow === "*" && dayShift === 0) {
    return `Monthly on day ${Number(dom)} at ${clock}`;
  }
  return describeCron(expr);
}

/**
 * Plain cadence words for a repeating schedule.
 * - One-shot reminders return null (no repetition).
 * - When `rhythm` is present, 5-field cron is incomplete: use `label` only, never retell cron.
 */
export function describeScheduleCadence(
  schedule: {
    readonly cron: string;
    readonly label?: string;
    readonly rhythm?: unknown;
    readonly once?: boolean;
    readonly one_shot?: boolean;
  },
  options?: ScheduleTimeOptions,
): string | null {
  if (isOneShotSchedule(schedule)) return null;
  if (hasScheduleRhythm(schedule)) {
    const clean = sanitizeScheduleLabel(schedule.label, options);
    return clean || null;
  }
  const clean = sanitizeScheduleLabel(schedule.label, options);
  if (clean) return clean;
  return describeCronInLocalTime(schedule.cron, options);
}

/** What a schedule row shows: its own label, else the cron in words (never retells cron when `rhythm` is set). */
export function scheduleWhen(
  schedule: { readonly label?: string; readonly cron: string; readonly rhythm?: unknown },
  options?: ScheduleTimeOptions,
): string {
  const clean = sanitizeScheduleLabel(schedule.label, options);
  if (clean) return clean;
  if (hasScheduleRhythm(schedule)) return "";
  return describeCron(schedule.cron);
}

/** One quiet line for a Scheduled task row: next fire time in user's clock, cadence, and remote timezone if different. */
export function scheduleSubtitle(
  schedule: {
    readonly cron: string;
    readonly label?: string;
    readonly timezone?: string;
    readonly rhythm?: unknown;
    readonly once?: boolean;
    readonly one_shot?: boolean;
    readonly enabled: boolean;
    readonly next_run_at?: string;
    readonly last_run_at?: string;
    readonly created_at?: string;
  },
  options?: ScheduleTimeOptions,
): string {
  const nowMs = options?.nowMs ?? Date.now();
  const cadence = describeScheduleCadence(schedule, options);
  const remoteZone = formatScheduleTimezone(schedule.timezone, options);
  const includeZone = Boolean(
    remoteZone && cadence && !cadence.toLowerCase().includes(remoteZone.toLowerCase()),
  );

  if (!schedule.enabled) {
    return ["Paused", cadence, includeZone ? remoteZone : null].filter(Boolean).join(" · ");
  }

  const nextMs = nextScheduleRunMs(schedule, nowMs);
  const nextRun = nextMs !== null ? formatNextRun(nextMs, options) : null;
  const fallbackLabel =
    !nextRun && !cadence ? sanitizeScheduleLabel(schedule.label, options) || null : null;
  const includeZoneWithFallback = Boolean(
    remoteZone && fallbackLabel && !fallbackLabel.toLowerCase().includes(remoteZone.toLowerCase()),
  );
  return [
    nextRun,
    cadence ?? fallbackLabel,
    includeZone || includeZoneWithFallback ? remoteZone : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Filters visible scheduled items and orders active soonest-first, then paused. */
export function sortSchedulesForTasks<
  T extends {
    readonly schedule: {
      readonly cron: string;
      readonly enabled: boolean;
      readonly rhythm?: unknown;
      readonly once?: boolean;
      readonly one_shot?: boolean;
      readonly next_run_at?: string;
      readonly last_run_at?: string;
      readonly created_at?: string;
      readonly updated_at?: string;
    };
  },
>(entries: readonly T[], nowMs: number = Date.now()): readonly T[] {
  return entries
    .filter(({ schedule }) => isVisibleScheduledItem(schedule, nowMs))
    .map((entry) => ({
      entry,
      nextMs: nextScheduleRunMs(entry.schedule, nowMs),
    }))
    .toSorted((a, b) => {
      const enabledDiff = Number(b.entry.schedule.enabled) - Number(a.entry.schedule.enabled);
      if (enabledDiff !== 0) return enabledDiff;
      if (a.nextMs !== null && b.nextMs !== null && a.nextMs !== b.nextMs) {
        return a.nextMs - b.nextMs;
      }
      if (a.nextMs !== null) return -1;
      if (b.nextMs !== null) return 1;
      const aUp = Date.parse(a.entry.schedule.updated_at ?? "") || 0;
      const bUp = Date.parse(b.entry.schedule.updated_at ?? "") || 0;
      return bUp - aUp;
    })
    .map(({ entry }) => entry);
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
