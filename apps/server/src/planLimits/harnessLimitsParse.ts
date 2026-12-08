/**
 * "AI plan limits" for harnesses other than Claude Code and Codex — the pure
 * part: what each harness's answer means as limit windows. The reading (CLI
 * runs, HTTP, sign-in files) is in `harnessLimits.ts`.
 *
 * Every source here is the harness's own, checked 08.12.2026 in its code:
 *
 * - Antigravity: `agy usage --json` (1.5.22+; upstream T3 Code
 *   antigravityUsageLimits.ts @325f4f0337).
 * - Gemini CLI: Code Assist `v1internal:retrieveUserQuota` (gemini-cli
 *   packages/core/src/code_assist/types.ts `RetrieveUserQuotaResponse`).
 * - Cursor: cursor.com `/api/usage-summary` (CodexBar docs/cursor.md).
 * - Grok: cli-chat-proxy.grok.com `/v1/billing?format=credits` (CodexBar docs/grok.md).
 * - Hermes: `hermes usage --json` (hermes_cli/subcommands/usage.py).
 * - A custom harness's hook: the JSON of docs/custom-harness.md → "Plan
 *   limits", which also takes upstream T3 Code's HTTP quota source format
 *   (`HttpQuotaResponse`, contracts providerUsageLimits.ts) and Hermes'.
 *
 * @module planLimits/harnessLimitsParse
 */
import type { PlanLimitsWindow } from "@t3tools/contracts";

const MAX_WINDOWS = 24;
const MAX_LABEL = 60;
const MAX_TEXT = 80;
const DAY_MINS = 24 * 60;

// C0/C1 controls and bidi overrides: a hook's text is shown as is.
// oxlint-disable-next-line no-control-regex
const UNSAFE_TEXT_RE = /[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]/g;

export interface HarnessLimitsData {
  readonly windows: ReadonlyArray<PlanLimitsWindow>;
  readonly plan?: string;
  readonly account?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function cleanLimitsText(value: unknown, max = MAX_TEXT): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.replace(UNSAFE_TEXT_RE, "").replace(/\s+/g, " ").trim();
  if (!text) return undefined;
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function finite(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return undefined;
}

export function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, value));
}

/** ISO text, epoch seconds or epoch ms → ISO; the Unix epoch itself means "not started". */
export function isoTime(value: unknown): string | undefined {
  let ms: number;
  if (typeof value === "number" && Number.isFinite(value)) {
    ms = value < 1e12 ? value * 1000 : value;
  } else if (typeof value === "string" && value.trim()) {
    const numeric = Number(value);
    ms = Number.isFinite(numeric) ? (numeric < 1e12 ? numeric * 1000 : numeric) : Date.parse(value);
  } else {
    return undefined;
  }
  if (!Number.isFinite(ms) || ms <= 0) return undefined;
  return new Date(ms).toISOString();
}

function slug(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 48) || "limit"
  );
}

/** "5-hour", "Weekly", "Monthly" from the words a harness uses. */
function kindOf(
  kind: unknown,
  label: string,
  mins: number | undefined,
): { readonly kind: PlanLimitsWindow["kind"]; readonly mins?: number } {
  if (kind === "session" || kind === "weekly" || kind === "monthly" || kind === "other") {
    return { kind, ...(mins !== undefined ? { mins } : {}) };
  }
  if (mins !== undefined) {
    if (mins <= DAY_MINS / 2) return { kind: "session", mins };
    if (mins >= 6 * DAY_MINS && mins <= 8 * DAY_MINS) return { kind: "weekly", mins };
    if (mins >= 27 * DAY_MINS && mins <= 32 * DAY_MINS) return { kind: "monthly", mins };
    return { kind: "other", mins };
  }
  const words = label.toLowerCase();
  const hours = /\b(\d{1,2})\s*-?\s*(?:h|hr|hour)s?\b/.exec(words);
  if (hours) return { kind: "session", mins: Number(hours[1]) * 60 };
  if (/\bsession\b/.test(words)) return { kind: "session" };
  if (/\bweek(?:ly)?\b|\b7\s*-?\s*day/.test(words)) return { kind: "weekly", mins: 7 * DAY_MINS };
  if (/\bmonth(?:ly)?\b|billing cycle/.test(words)) return { kind: "monthly" };
  return { kind: "other" };
}

/**
 * One window in any of the accepted shapes: `usedPercent` / `used_percent`,
 * `remainingPercent`, `remainingFraction` / `remaining_fraction` (0..1),
 * `used` + `limit`; `resetsAt` / `resets_at` / `resetTime`; `windowMinutes`.
 */
export function readLimitsWindow(raw: unknown, index: number): PlanLimitsWindow | null {
  if (!isRecord(raw)) return null;
  const label =
    cleanLimitsText(raw.label, MAX_LABEL) ??
    cleanLimitsText(raw.name, MAX_LABEL) ??
    cleanLimitsText(raw.title, MAX_LABEL);
  if (!label) return null;
  const used =
    finite(raw.usedPercent) ??
    finite(raw.used_percent) ??
    (finite(raw.remainingPercent) !== undefined
      ? 100 - finite(raw.remainingPercent)!
      : undefined) ??
    (finite(raw.remaining_percent) !== undefined
      ? 100 - finite(raw.remaining_percent)!
      : undefined) ??
    (finite(raw.remainingFraction) !== undefined
      ? (1 - finite(raw.remainingFraction)!) * 100
      : undefined) ??
    (finite(raw.remaining_fraction) !== undefined
      ? (1 - finite(raw.remaining_fraction)!) * 100
      : undefined) ??
    (finite(raw.used) !== undefined && (finite(raw.limit) ?? 0) > 0
      ? (finite(raw.used)! / finite(raw.limit)!) * 100
      : undefined);
  if (used === undefined) return null;
  const minsRaw = finite(raw.windowMinutes) ?? finite(raw.windowDurationMins);
  const mins =
    minsRaw !== undefined && minsRaw > 0 && Number.isInteger(minsRaw) ? minsRaw : undefined;
  const kind = kindOf(raw.kind, label, mins);
  const resetsAt = isoTime(raw.resetsAt ?? raw.resets_at ?? raw.resetTime ?? raw.reset_time);
  const scope = cleanLimitsText(raw.scope, 40);
  const id = cleanLimitsText(raw.id, 64) ?? `${slug(label)}_${index}`;
  return {
    id,
    kind: kind.kind,
    label,
    usedPercent: clampPercent(used),
    ...(resetsAt ? { resetsAt } : {}),
    ...(kind.mins !== undefined ? { windowDurationMins: kind.mins } : {}),
    ...(scope ? { scope } : {}),
  };
}

function readWindows(raw: unknown, prefix?: string): PlanLimitsWindow[] {
  if (!Array.isArray(raw)) return [];
  const out: PlanLimitsWindow[] = [];
  raw.forEach((entry, index) => {
    const window = readLimitsWindow(entry, index);
    if (!window) return;
    out.push(
      prefix
        ? { ...window, id: `${slug(prefix)}_${window.id}`, scope: window.scope ?? prefix }
        : window,
    );
  });
  return out;
}

export type LimitsJsonResult =
  | { readonly ok: true; readonly data: HarnessLimitsData }
  /** The source said it has nothing for this sign-in (Hermes `unavailable_reason`). */
  | { readonly ok: false; readonly reason: "unavailable" | "unreadable" };

/**
 * A limits hook's answer (custom harness, Hermes). Accepts:
 *
 *   { "plan"?, "account"?, "windows": [ { "label", "usedPercent" | …, "resetsAt"?, … } ] }
 *   { "version": 1, "accounts": [ { "label", "windows": [...] } ] }   ← upstream T3 Code
 *   { "plan", "windows": [ { "label", "used_percent", "resets_at" } ] } ← `hermes usage --json`
 */
export function parseLimitsJson(text: string): LimitsJsonResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text.trim());
  } catch {
    return { ok: false, reason: "unreadable" };
  }
  if (!isRecord(raw)) return { ok: false, reason: "unreadable" };
  let windows: PlanLimitsWindow[];
  let account = cleanLimitsText(raw.account) ?? cleanLimitsText(raw.email);
  if (Array.isArray(raw.accounts)) {
    const accounts = raw.accounts.filter(isRecord);
    windows = accounts.flatMap((entry) =>
      readWindows(
        entry.windows,
        accounts.length > 1 ? cleanLimitsText(entry.label, 40) : undefined,
      ),
    );
    if (accounts.length === 1) {
      account ??= cleanLimitsText(accounts[0]!.label) ?? cleanLimitsText(accounts[0]!.email);
    }
  } else {
    windows = readWindows(raw.windows);
  }
  const plan = cleanLimitsText(raw.plan, 40);
  if (windows.length === 0) {
    const said =
      cleanLimitsText(raw.unavailable_reason) ??
      cleanLimitsText(raw.unavailableReason) ??
      (raw.unavailable === true ? "yes" : undefined);
    if (said || Array.isArray(raw.windows) || Array.isArray(raw.accounts)) {
      return said ? { ok: false, reason: "unavailable" } : { ok: true, data: { windows: [] } };
    }
    return { ok: false, reason: "unreadable" };
  }
  return {
    ok: true,
    data: {
      windows: windows.slice(0, MAX_WINDOWS),
      ...(plan ? { plan } : {}),
      ...(account ? { account } : {}),
    },
  };
}

// ------------------------------------------------------------- Antigravity --

const ANTIGRAVITY_WINDOWS: Record<string, { label: string; mins: number }> = {
  "5h": { label: "5-hour", mins: 5 * 60 },
  weekly: { label: "Weekly", mins: 7 * DAY_MINS },
};

/**
 * `agy usage --json`: `{status:"SUCCESS", command:{name:"usage", data:{groups:
 * [{name, buckets:[{id, name, window:"5h"|"weekly", remaining_fraction,
 * reset_time}]}]}}}` — groups (Gemini, Claude/GPT) are metered apart. A
 * bucket that resets at the Unix epoch hasn't started its window.
 */
export function parseAntigravityUsage(stdout: string): HarnessLimitsData | null {
  let raw: unknown;
  try {
    raw = JSON.parse(stdout.trim());
  } catch {
    return null;
  }
  if (!isRecord(raw) || raw.status !== "SUCCESS") return null;
  const command = isRecord(raw.command) ? raw.command : null;
  const data = command && isRecord(command.data) ? command.data : null;
  if (!data || !Array.isArray(data.groups)) return null;
  const windows: PlanLimitsWindow[] = [];
  for (const group of data.groups) {
    if (!isRecord(group) || !Array.isArray(group.buckets)) continue;
    const groupName = cleanLimitsText(group.name, 30) ?? "Antigravity";
    for (const bucket of group.buckets) {
      if (!isRecord(bucket)) continue;
      const fraction = finite(bucket.remaining_fraction);
      const id = cleanLimitsText(bucket.id, 64);
      if (fraction === undefined || !id) continue;
      const known = ANTIGRAVITY_WINDOWS[String(bucket.window ?? "")];
      const resetsAt = isoTime(bucket.reset_time);
      windows.push({
        id,
        kind: known ? (known.mins === 300 ? "session" : "weekly") : "other",
        label: `${groupName} · ${known?.label ?? cleanLimitsText(bucket.name, 30) ?? "Quota"}`,
        usedPercent: clampPercent((1 - fraction) * 100),
        ...(resetsAt ? { resetsAt } : {}),
        ...(known ? { windowDurationMins: known.mins } : {}),
      });
    }
  }
  return windows.length > 0 ? { windows: windows.slice(0, MAX_WINDOWS) } : null;
}

// -------------------------------------------------------------- Gemini CLI --

/** `loadCodeAssist`: the Code Assist project and tier ("Standard", "Gemini Code Assist"). */
export function parseGeminiLoadCodeAssist(
  raw: unknown,
): { readonly project?: string; readonly plan?: string } | null {
  if (!isRecord(raw)) return null;
  const tier = isRecord(raw.paidTier)
    ? raw.paidTier
    : isRecord(raw.currentTier)
      ? raw.currentTier
      : null;
  const project =
    typeof raw.cloudaicompanionProject === "string"
      ? raw.cloudaicompanionProject
      : isRecord(raw.cloudaicompanionProject) && typeof raw.cloudaicompanionProject.id === "string"
        ? raw.cloudaicompanionProject.id
        : undefined;
  const plan = tier ? (cleanLimitsText(tier.name, 40) ?? cleanLimitsText(tier.id, 40)) : undefined;
  return { ...(project ? { project } : {}), ...(plan ? { plan } : {}) };
}

/**
 * `retrieveUserQuota`: `{buckets:[{modelId, remainingFraction, resetTime,
 * tokenType}]}` — a daily quota per model. Several token types of one model
 * read as the fullest of them.
 */
export function parseGeminiQuota(raw: unknown): ReadonlyArray<PlanLimitsWindow> | null {
  if (!isRecord(raw) || !Array.isArray(raw.buckets)) return null;
  const byModel = new Map<string, PlanLimitsWindow>();
  for (const bucket of raw.buckets) {
    if (!isRecord(bucket)) continue;
    const model = cleanLimitsText(bucket.modelId, 48);
    const fraction = finite(bucket.remainingFraction);
    if (!model || fraction === undefined) continue;
    const used = clampPercent((1 - fraction) * 100);
    const previous = byModel.get(model);
    if (previous && previous.usedPercent >= used) continue;
    const resetsAt = isoTime(bucket.resetTime);
    byModel.set(model, {
      id: `daily_${slug(model)}`,
      kind: "other",
      label: `Daily · ${model}`,
      usedPercent: used,
      ...(resetsAt ? { resetsAt } : {}),
      windowDurationMins: DAY_MINS,
      scope: model,
    });
  }
  return [...byModel.values()].slice(0, MAX_WINDOWS);
}

// ------------------------------------------------------------------ Cursor --

/** "pro" → "Pro", "unified_ultra" → "Ultra", "pro_plus" → "Pro Plus". */
export function cursorPlanLabel(membership: unknown): string | undefined {
  const text = cleanLimitsText(membership, 40);
  if (!text) return undefined;
  const words = text
    .replace(/^unified_/, "")
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((word) => word[0]!.toUpperCase() + word.slice(1));
  return words.join(" ") || undefined;
}

/**
 * `GET cursor.com/api/usage-summary`: the plan's included usage for the
 * billing cycle (`individualUsage.plan.totalPercentUsed`, or used/limit) and
 * on-demand spend against its cap.
 */
export function parseCursorUsageSummary(raw: unknown): HarnessLimitsData | null {
  if (!isRecord(raw)) return null;
  const individual = isRecord(raw.individualUsage) ? raw.individualUsage : null;
  const resetsAt = isoTime(raw.billingCycleEnd);
  const windows: PlanLimitsWindow[] = [];
  const plan = individual && isRecord(individual.plan) ? individual.plan : null;
  if (plan && plan.enabled !== false) {
    const percent =
      finite(plan.totalPercentUsed) ??
      (finite(plan.used) !== undefined && (finite(plan.limit) ?? 0) > 0
        ? (finite(plan.used)! / finite(plan.limit)!) * 100
        : undefined);
    if (percent !== undefined) {
      windows.push({
        id: "billing_cycle",
        kind: "monthly",
        label: "Monthly",
        usedPercent: clampPercent(percent),
        ...(resetsAt ? { resetsAt } : {}),
      });
    }
  }
  const onDemand = individual && isRecord(individual.onDemand) ? individual.onDemand : null;
  const onDemandUsed = onDemand ? finite(onDemand.used) : undefined;
  const onDemandLimit = onDemand ? finite(onDemand.limit) : undefined;
  if (onDemandUsed !== undefined && onDemandLimit !== undefined && onDemandLimit > 0) {
    windows.push({
      id: "on_demand",
      kind: "other",
      label: "On-demand spend",
      usedPercent: clampPercent((onDemandUsed / onDemandLimit) * 100),
      ...(resetsAt ? { resetsAt } : {}),
    });
  }
  const planName = cursorPlanLabel(raw.membershipType);
  if (windows.length === 0 && !planName) return null;
  return { windows, ...(planName ? { plan: planName } : {}) };
}

// -------------------------------------------------------------------- Grok --

function valueOf(raw: unknown): number | undefined {
  return isRecord(raw) ? finite(raw.val ?? raw.value) : finite(raw);
}

/**
 * `GET cli-chat-proxy.grok.com/v1/billing?format=credits`: the period's
 * credit use (`config.creditUsagePercent`, else on-demand used / cap) and
 * its end. A period of about a week reads as weekly, a month as monthly.
 */
export function parseGrokBilling(raw: unknown): ReadonlyArray<PlanLimitsWindow> | null {
  if (!isRecord(raw)) return null;
  const config = isRecord(raw.config) ? raw.config : raw;
  const used = onDemandPercent(config);
  if (used === undefined) return isRecord(raw.config) ? [] : null;
  const period = isRecord(config.currentPeriod) ? config.currentPeriod : null;
  const start = isoTime(period?.start ?? config.billingPeriodStart);
  const end = isoTime(period?.end ?? config.billingPeriodEnd ?? raw.billingPeriodEnd);
  const mins =
    start && end ? Math.round((Date.parse(end) - Date.parse(start)) / 60_000) : undefined;
  const kind = kindOf(undefined, "", mins !== undefined && mins > 0 ? mins : undefined);
  return [
    {
      id: "credits",
      kind: kind.kind,
      label:
        kind.kind === "weekly" ? "Weekly" : kind.kind === "monthly" ? "Monthly" : "This period",
      usedPercent: clampPercent(used),
      ...(end ? { resetsAt: end } : {}),
      ...(kind.mins !== undefined ? { windowDurationMins: kind.mins } : {}),
    },
  ];
}

function onDemandPercent(config: Record<string, unknown>): number | undefined {
  const percent = finite(config.creditUsagePercent);
  if (percent !== undefined) return percent;
  const used = valueOf(config.onDemandUsed);
  const cap = valueOf(config.onDemandCap);
  return used !== undefined && cap !== undefined && cap > 0 ? (used / cap) * 100 : undefined;
}

/** `GET …/v1/settings`: `subscription_tier_display` ("SuperGrok Heavy"). */
export function parseGrokPlan(raw: unknown): string | undefined {
  if (!isRecord(raw)) return undefined;
  return (
    cleanLimitsText(raw.subscription_tier_display, 40) ??
    cleanLimitsText(raw.subscriptionTierDisplay, 40)
  );
}

// ------------------------------------------------------------ sign-in files --

/** A JWT's payload, unverified — only to know whose token it is and when it ends. */
export function jwtClaims(token: string): { readonly sub?: string; readonly exp?: number } | null {
  const part = token.split(".")[1];
  if (!part) return null;
  try {
    const json = JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as unknown;
    if (!isRecord(json)) return null;
    return {
      ...(typeof json.sub === "string" ? { sub: json.sub } : {}),
      ...(typeof json.exp === "number" ? { exp: json.exp } : {}),
    };
  } catch {
    return null;
  }
}

/** `cursor-agent login`'s `cursor/auth.json`: `{accessToken, …}`. */
export function parseCursorAgentAuth(
  text: string | null,
): {
  readonly accessToken: string;
  readonly userId: string;
  readonly expiresAt: number | null;
} | null {
  if (!text) return null;
  try {
    const raw = JSON.parse(text) as unknown;
    if (!isRecord(raw) || typeof raw.accessToken !== "string" || !raw.accessToken) return null;
    const claims = jwtClaims(raw.accessToken);
    if (!claims?.sub) return null;
    // `auth0|user_…` — the cookie takes the part after the provider.
    const userId = claims.sub.includes("|") ? claims.sub.split("|").pop()! : claims.sub;
    return {
      accessToken: raw.accessToken,
      userId,
      expiresAt: claims.exp !== undefined ? claims.exp * 1000 : null,
    };
  } catch {
    return null;
  }
}

/** `~/.grok/auth.json`: entries keyed by scope, each `{key, expires_at, email}`. */
export function parseGrokAuth(
  text: string | null,
): { readonly key: string; readonly email?: string; readonly expiresAt: number | null } | null {
  if (!text) return null;
  try {
    const raw = JSON.parse(text) as unknown;
    if (!isRecord(raw)) return null;
    for (const entry of Object.values(raw)) {
      if (!isRecord(entry) || typeof entry.key !== "string" || !entry.key) continue;
      const expires = isoTime(entry.expires_at ?? entry.expiresAt);
      const email = cleanLimitsText(entry.email);
      return {
        key: entry.key,
        expiresAt: expires ? Date.parse(expires) : null,
        ...(email ? { email } : {}),
      };
    }
    return null;
  } catch {
    return null;
  }
}

/** Gemini CLI's `oauth_creds.json`: `{access_token, expiry_date (ms)}`. */
export function parseGeminiOauthCreds(
  text: string | null,
): { readonly accessToken: string; readonly expiresAt: number | null } | null {
  if (!text) return null;
  try {
    const raw = JSON.parse(text) as unknown;
    if (!isRecord(raw) || typeof raw.access_token !== "string" || !raw.access_token) return null;
    const expiry = finite(raw.expiry_date);
    return { accessToken: raw.access_token, expiresAt: expiry ?? null };
  } catch {
    return null;
  }
}
