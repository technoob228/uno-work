/**
 * Work 2.0 "AI" from scratch (Misha 14.12: "у нас пять экранов, где можно
 * выбрать роутинг… просто всё заново сделай"). One model of what the person
 * has and how Uno uses it, read by every 2.0 screen:
 *
 * - **Your AI** ({@link buildYourAi}): Uno AI plus every AI plan the person
 *   has — the plans saved on the Uno account (the console's AI sources) AND
 *   the plans already signed in on their computers in Work v1 (a computer's
 *   provider snapshot, Home's "AI plan limits"), each account once.
 * - **How Uno uses them** ({@link autoSetup}): who talks to the person, who
 *   does the work, who takes hard problems — picked by Uno from the plans it
 *   has, the person never has to set it. With two plans or more, one question:
 *   how to juggle them ({@link JuggleMode}). "Change" overrides a row.
 * - **A bot's own setup**: the same three rows stored as the bot service's
 *   `routing_rules` ({@link botRulesFromSetup}); each row is on Default (the
 *   account's, {@link botDefaultRoles}) or the bot's own. Opening a screen
 *   never rewrites a bot: it is rewritten only by a person's pick.
 * - **Model groups** ({@link modelGroupsForRole}): a picker shows models by
 *   where they come from — each plan with its account name, and Uno AI.
 * - **Usage** ({@link summarizeUsage}): only what is really stored.
 *
 * Talking to the person has two rows (Misha 15.12): `chat` — in a bot's
 * conversation, by default on the person's plan; `quick` — the quick bar and
 * voice, by default on Uno AI. Either can be any saved plan (with its
 * `source_id`, the bot service streams the plan's words) or Uno AI; Default
 * is no row at all — the service's own default. Every plan lists all the
 * models its sign-ins list (one place: {@link familyModels}). Sonnet is never
 * shown.
 *
 * Pure: no React, no I/O.
 *
 * @module uno2/aiSetup.logic
 */
import type { PlanLimitsHarness } from "@t3tools/contracts";
import { isWeakModel, STRONG_MODELS_BY_DRIVER } from "@t3tools/shared/modelStrength";
import { usedNow } from "@t3tools/shared/planLimitRules";

import { effectiveSourceStatus, findSourceHostComputer, sourceHostKind } from "./aiSourcesClient";
import {
  FABLE_MODEL_ID,
  NEON_MODEL_ID,
  OPUS_MODEL_ID,
  routingModelOf,
  ruleHarness,
} from "./botRouting.logic";
import { isCloudSessionSource } from "./cloudSession.logic";
import type {
  AISource,
  AISourceModel,
  BotHarnessKind,
  BotRoutingEffort,
  BotRoutingRule,
  BotRoutingTier,
  ConnectedComputer,
} from "./types";

// ── Families and models ──────────────────────────────────────────────────────

export type AiFamily = "claude" | "chatgpt" | "gemini" | "grok";

export const AI_FAMILY_NAME: Readonly<Record<AiFamily, string>> = {
  claude: "Claude",
  chatgpt: "ChatGPT",
  gemini: "Antigravity",
  grok: "Grok",
};

export const AI_FAMILIES = Object.keys(AI_FAMILY_NAME) as readonly AiFamily[];

/** Strongest first: what "best for each job" reaches for. */
const FAMILY_ORDER: Readonly<Record<AiFamily, number>> = {
  claude: 0,
  chatgpt: 1,
  gemini: 2,
  grok: 3,
};

/** The harness a bot runs a plan's work on; null — bots can't use it yet. */
export const FAMILY_HARNESS: Readonly<Record<AiFamily, BotHarnessKind | null>> = {
  claude: "claude",
  chatgpt: "codex",
  gemini: "gemini",
  grok: null,
};

/** Uno Work's drivers (provider snapshots) and the family each signs in to. */
const DRIVER_FAMILY: Readonly<Record<string, AiFamily>> = {
  claudeAgent: "claude",
  codex: "chatgpt",
  antigravity: "gemini",
  grok: "grok",
};

export function familyOfDriver(driver: string): AiFamily | null {
  return DRIVER_FAMILY[driver] ?? null;
}

const PROVIDER_FAMILY: Readonly<Partial<Record<AISource["provider"], AiFamily>>> = {
  anthropic: "claude",
  openai: "chatgpt",
  gemini: "gemini",
};

export interface AiModelOption {
  /** The model id the harness or Uno AI takes; "" — the plan's own default. */
  readonly id: string;
  readonly label: string;
}

export const OPUS: AiModelOption = { id: OPUS_MODEL_ID, label: "Opus 5.5" };
export const FABLE: AiModelOption = { id: FABLE_MODEL_ID, label: "Fable 5.2" };
export const NEON: AiModelOption = { id: NEON_MODEL_ID, label: "Neon" };

/** What Uno AI offers in these rows (the models the bot service runs today). */
export const UNO_AI_MODELS: readonly AiModelOption[] = [OPUS, FABLE, NEON];

const SONNET = /sonnet/i;

/** `gpt-5.6-terra` → `GPT-5.6 Terra`; a snapshot's own name wins. */
function modelLabel(slug: string, name?: string): string {
  if (name?.trim()) return name.trim();
  return slug
    .split("-")
    .map((part, index) =>
      index === 0 ? part.toUpperCase() : part[0]!.toUpperCase() + part.slice(1),
    )
    .join("-")
    .replace(/^GPT-(\d[\d.]*)-/, "GPT-$1 ");
}

export interface SnapshotModel {
  readonly slug: string;
  readonly name: string;
  readonly isDefault?: boolean | undefined;
}

/** What a family offers when no sign-in of it lists its models yet. */
function familyFallbackModels(family: AiFamily): readonly AiModelOption[] {
  if (family === "claude") return [OPUS, FABLE];
  if (family === "gemini") return [NEON];
  if (family === "grok") return [];
  return (STRONG_MODELS_BY_DRIVER.codex ?? [])
    .filter((slug) => !isWeakModel(slug))
    .slice(0, 2)
    .map((slug) => ({ id: slug, label: modelLabel(slug) }));
}

/**
 * Every model a plan gives (Misha 15.12: "почему я не могу выбрать все
 * модели, которые мне доступны?"): all that its sign-ins list — the same
 * lists the classic model picker shows, the recommended one first — Sonnet
 * never; none listed yet — the family's known ones. Grok: none yet.
 */
export function familyModels(
  family: AiFamily,
  listed: readonly SnapshotModel[] = [],
): readonly AiModelOption[] {
  if (family === "grok") return [];
  const bySlug = new Map<string, SnapshotModel>();
  for (const model of listed) {
    if (!model.slug || SONNET.test(model.slug) || SONNET.test(model.name)) continue;
    const seen = bySlug.get(model.slug);
    if (!seen) bySlug.set(model.slug, model);
    else if (model.isDefault === true && seen.isDefault !== true) {
      bySlug.set(model.slug, { ...seen, isDefault: true });
    }
  }
  const models = [...bySlug.values()]
    .toSorted(
      (a, b) =>
        Number(b.isDefault === true) - Number(a.isDefault === true) ||
        (a.isDefault === true ? strength(family, a.slug) - strength(family, b.slug) : 0),
    )
    .map((model) => ({ id: model.slug, label: modelLabel(model.slug, model.name) }));
  return models.length > 0 ? models : familyFallbackModels(family);
}

/**
 * Two computers with different CLI versions each recommend a model of their
 * own: the newer one goes first. A model this build doesn't know is newer.
 */
function strength(family: AiFamily, slug: string): number {
  const driver = family === "claude" ? "claudeAgent" : family === "chatgpt" ? "codex" : "";
  return (STRONG_MODELS_BY_DRIVER[driver] ?? []).indexOf(slug);
}

/** Every model listed for a family across the person's computers (a saved plan's list). */
export function familyCatalog(
  signIns: readonly Pick<ComputerSignIn, "driver" | "models">[],
): Readonly<Partial<Record<AiFamily, readonly SnapshotModel[]>>> {
  const out: Partial<Record<AiFamily, SnapshotModel[]>> = {};
  for (const signIn of signIns) {
    const family = familyOfDriver(signIn.driver);
    if (!family) continue;
    (out[family] ??= []).push(...signIn.models);
  }
  return out;
}

// ── Your AI ──────────────────────────────────────────────────────────────────

/**
 * `local` — the plan lives on the person's own Mac or PC (saved on the account
 * from there, or only found signed in there): it is a part of that computer.
 * Bots live in the cloud and don't think with it; they reach it only by
 * working on that computer (Misha 22.12: "why is Antigravity Ready when it is
 * on the MacBook? What good is it?").
 */
export type YourAiState = "ready" | "local" | "signin" | "starting" | "resting" | "paused";

/** A plan signed in on a computer, from that computer's provider snapshot. */
export interface ComputerSignIn {
  readonly environmentId: string;
  readonly computerName: string;
  readonly instanceId: string;
  readonly driver: string;
  readonly signedIn: boolean;
  /** The agent is there and on, and has no sign-in that works. */
  readonly signedOut?: boolean;
  /** It had one, and the provider doesn't accept it any more: the plan is still the person's. */
  readonly signInEnded?: boolean;
  readonly email: string | null;
  /** The sign-in's own words: `Claude Max`, `ChatGPT Pro`. */
  readonly accountLabel: string | null;
  readonly models: readonly SnapshotModel[];
  /** The newer model that arrives with the CLI update under way there. */
  readonly updatingForModel?: string | null;
}

/** Home's "AI plan limits" for one account (pooled across computers). */
export interface PlanNumbers {
  /** `claude:<email>` / `chatgpt:<email>` / `antigravity:default`. */
  readonly id: string;
  readonly provider: "claude" | "chatgpt" | "antigravity";
  readonly plan: string | null;
  readonly email: string | null;
  readonly environmentIds: readonly string[];
  readonly computerNames: readonly string[];
  /** Room left 0–100; null — no numbers. */
  readonly roomPercent: number | null;
  /** Set while the plan is at its limit: when it comes back (null — not said). */
  readonly fullUntil: string | null | undefined;
  readonly windows: readonly {
    readonly label: string;
    readonly usedPercent: number;
    readonly resetsAt?: string | undefined;
  }[];
}

/** One computer's Antigravity rows from `PlanLimits.harnesses` (the daemon's harness limits). */
export interface HarnessLimitsOnComputer {
  readonly environmentId: string;
  readonly name: string;
  readonly harnesses?: ReadonlyArray<PlanLimitsHarness> | null;
}

/** "Gemini Models · Weekly" → "Gemini Models": Antigravity meters each model group apart. */
function harnessWindowGroup(label: string): string {
  const cut = label.lastIndexOf(" · ");
  return cut > 0 ? label.slice(0, cut) : "";
}

/**
 * A limit's name short enough to be read whole next to its meter:
 * "Gemini Models · Weekly" → "Gemini weekly", "Claude and GPT models ·
 * 5-hour" → "Claude/GPT 5-hour". Others keep their own words.
 */
export function planLimitName(label: string): string {
  const group = harnessWindowGroup(label);
  const period = label.slice(label.lastIndexOf(" · ") + 3);
  if (!group || !/^(\d+-hour|weekly|monthly|daily|quota)$/i.test(period)) return label;
  const models = group.replace(/\s+models$/i, "").replace(/\s+(?:and|&)\s+/gi, "/");
  return `${models} ${period.toLowerCase()}`;
}

/**
 * The Antigravity plan's numbers (`PlanLimits.harnesses`, driver
 * `antigravity`) as Home's plan numbers, one entry per account across the
 * computers (the freshest read wins). Its model groups (Gemini, Claude/GPT)
 * have limits of their own: the plan has room while any group has, and is
 * full only when every group is. A sign-in with no plan limits (API key) is
 * left out.
 */
export function antigravityPlanNumbers(
  computers: ReadonlyArray<HarnessLimitsOnComputer>,
  nowMs: number,
): PlanNumbers[] {
  const byId = new Map<string, { harness: PlanLimitsHarness; at: number; where: HarnessLimitsOnComputer[] }>();
  for (const computer of computers) {
    for (const harness of computer.harnesses ?? []) {
      if (harness.driver !== "antigravity" || harness.unavailable !== undefined) continue;
      const email = harness.account?.includes("@") ? harness.account.toLowerCase() : null;
      const id = `antigravity:${email ?? `${computer.environmentId}:${harness.instanceId}`}`;
      const at = harness.checkedAt ? Date.parse(harness.checkedAt) || 0 : 0;
      const seen = byId.get(id);
      if (!seen) {
        byId.set(id, { harness, at, where: [computer] });
        continue;
      }
      seen.where.push(computer);
      if (at > seen.at && harness.windows.length > 0) {
        seen.harness = harness;
        seen.at = at;
      }
    }
  }
  return [...byId.entries()].map(([id, { harness, where }]): PlanNumbers => {
    const groups = new Map<string, PlanLimitsHarness["windows"][number][]>();
    for (const window of harness.windows) {
      const key = harnessWindowGroup(window.label);
      groups.set(key, [...(groups.get(key) ?? []), window]);
    }
    let roomPercent: number | null = null;
    let allFull = groups.size > 0;
    const resets: number[] = [];
    for (const windows of groups.values()) {
      const used = Math.max(...windows.map((window) => usedNow(window, nowMs)));
      const room = Math.max(0, Math.min(100, Math.round(100 - used)));
      roomPercent = roomPercent === null ? room : Math.max(roomPercent, room);
      if (used < 100) {
        allFull = false;
        continue;
      }
      for (const window of windows) {
        const at = window.resetsAt ? Date.parse(window.resetsAt) : Number.NaN;
        if (usedNow(window, nowMs) >= 100 && Number.isFinite(at)) resets.push(at);
      }
    }
    const email = harness.account?.includes("@") ? harness.account : null;
    return {
      id,
      provider: "antigravity",
      plan: harness.plan ?? null,
      email,
      environmentIds: where.map((computer) => computer.environmentId),
      computerNames: where.map((computer) => computer.name),
      roomPercent,
      // The plan comes back when the first full group does.
      fullUntil: allFull ? (resets.length > 0 ? new Date(Math.min(...resets)).toISOString() : null) : undefined,
      windows: harness.windows.map((window) => ({
        label: window.label,
        usedPercent: Math.round(window.usedPercent),
        ...(window.resetsAt ? { resetsAt: window.resetsAt } : {}),
      })),
    };
  });
}

export type YourAiPlace =
  | { readonly kind: "cloud" }
  | { readonly kind: "computer"; readonly name: string; readonly environmentId: string | null };

export interface YourAiPlan {
  /** Stable: `src:<id>` for a saved plan, `on:<family>:<email or env>` for one found on a computer. */
  readonly key: string;
  readonly family: AiFamily;
  /** `Claude Max 20x`, `ChatGPT Pro`, `Gemini`. */
  readonly title: string;
  /** Whose account: `work`, `personal`, an email; null — not said. */
  readonly account: string | null;
  /** The signed-in email behind it, when known (to name a thread's sign-in the same way). */
  readonly email?: string | null;
  readonly state: YourAiState;
  /** While resting: when it is back. */
  readonly restingUntil: string | null;
  readonly place: YourAiPlace;
  /** The console's AI source, when the plan is saved on the account. */
  readonly sourceId: string | null;
  /** Lower is tried first (the console's priority; found-on-computer plans after saved ones). */
  readonly priority: number;
  readonly roomPercent: number | null;
  readonly windows: PlanNumbers["windows"];
  readonly models: readonly AiModelOption[];
  /** `models` aren't the final list yet, in words (`Updating for Opus 5.6`). */
  readonly modelsNote?: string;
}

export interface YourAiKey {
  readonly key: string;
  readonly sourceId: string;
  readonly title: string;
  readonly hint: string;
  readonly state: YourAiState;
}

export interface YourAi {
  readonly plans: readonly YourAiPlan[];
  readonly keys: readonly YourAiKey[];
}

type HostComputer = Pick<
  ConnectedComputer,
  "id" | "name" | "kind" | "isHarnessHost" | "environmentId" | "boxId"
>;

/** A host name that is the account's own sign-in place, never a computer of the person. */
const BASE_HOST_NAME = /(token[-_\s]?vm|sterile-token|harness)/i;

function sourceState(source: AISource, nowMs: number): YourAiState {
  const status = effectiveSourceStatus(source, nowMs);
  if (status === "disabled") return "paused";
  if (status === "auth_required") return "signin";
  if (status === "cooldown") return "resting";
  if (isCloudSessionSource(source) && source.host_state === "starting") return "starting";
  return "ready";
}

function sourcePlace(source: AISource, computers: readonly HostComputer[]): YourAiPlace {
  if (isCloudSessionSource(source) || source.kind !== "harness_host") return { kind: "cloud" };
  const computer = findSourceHostComputer(source, computers);
  // The computer's own name now, not the one saved with the plan ("Mac").
  const name = computer?.name || source.harness_host_label?.trim() || null;
  if (
    sourceHostKind(source, computers) === "token_vm" ||
    computer?.isHarnessHost === true ||
    !name ||
    BASE_HOST_NAME.test(name)
  ) {
    return { kind: "cloud" };
  }
  return { kind: "computer", name, environmentId: computer?.environmentId ?? null };
}

/** Words that name a plan's tier, never whose account it is. */
const PLAN_TIER_WORD = /^(free|plus|pro|max|ultra|team|business|enterprise|standard|\d+x)$/i;

const capitalize = (word: string) =>
  /^\d/.test(word) ? word : word.charAt(0).toUpperCase() + word.slice(1);

/**
 * `Claude · Work Max` → `Claude Max`, account `work`. A tag that only names
 * the tier (`pro`, `max 20x`, `ultra`) is not an account: it goes into the
 * title when the title lacks it, and no account is shown — never
 * "Claude Max 20x (max 20x)" or "ChatGPT Pro pro".
 */
function sourceTitle(
  source: AISource,
  family: AiFamily,
): { title: string; account: string | null } {
  const [, ...rest] = source.label.split(" · ");
  const detail = rest.join(" · ").trim();
  const tag = source.account_tag.trim().toLowerCase();
  const tagWords = tag.split(/\s+/).filter(Boolean);
  const tierTag = tagWords.length > 0 && tagWords.every((word) => PLAN_TIER_WORD.test(word));
  const words = detail
    .split(/\s+/)
    .filter((word) => word && (tierTag || word.toLowerCase() !== tag));
  const have = new Set(words.map((word) => word.toLowerCase()));
  if (tierTag) {
    for (const word of tagWords) if (!have.has(word)) words.push(capitalize(word));
  }
  const plan = words.join(" ");
  const title = plan ? `${AI_FAMILY_NAME[family]} ${plan}` : AI_FAMILY_NAME[family];
  return { title, account: tierTag ? null : planAccount(title, tag) };
}

/**
 * Whose plan, only when it says something the title doesn't: `work`,
 * `personal`, an email — not the title's own words again.
 */
export function planAccount(title: string, account: string | null | undefined): string | null {
  const text = account?.trim() ?? "";
  if (!text) return null;
  const titleWords = new Set(title.toLowerCase().split(/\s+/));
  const words = text.toLowerCase().split(/\s+/);
  return words.every((word) => titleWords.has(word) || PLAN_TIER_WORD.test(word)) ? null : text;
}

const lower = (value: string | null | undefined) => value?.trim().toLowerCase() || null;

function numbersFor(
  family: AiFamily,
  input: {
    readonly environmentId: string | null;
    readonly email: string | null;
    readonly named: string;
  },
  numbers: readonly PlanNumbers[],
): PlanNumbers | null {
  const provider =
    family === "claude"
      ? "claude"
      : family === "chatgpt"
        ? "chatgpt"
        : family === "gemini"
          ? "antigravity"
          : null;
  if (!provider) return null;
  const same = numbers.filter((entry) => entry.provider === provider);
  const email = lower(input.email);
  if (email) {
    const byEmail = same.find((entry) => lower(entry.email) === email);
    if (byEmail) return byEmail;
  }
  const named = input.named.toLowerCase();
  const byName = same.find((entry) => entry.email && named.includes(entry.email.toLowerCase()));
  if (byName) return byName;
  if (input.environmentId) {
    const onHost = same.find((entry) => entry.environmentIds.includes(input.environmentId!));
    if (onHost) return onHost;
  }
  return null;
}

/**
 * Normalize models returned by `GET /api/v1/ai/sources/{id}/models`:
 * keeps the exact `id` (written into the bot's `model` field), puts any
 * `default: true` model first, deduplicates by `id`.
 */
export function sourceApiModels(
  listed: readonly AISourceModel[] | undefined,
): readonly AiModelOption[] {
  if (!listed || listed.length === 0) return [];
  const seen = new Set<string>();
  return listed
    .filter((model) => {
      const id = model.id?.trim();
      if (!id || seen.has(id)) return false;
      seen.add(id);
      return true;
    })
    .toSorted((a, b) => Number(b.default === true) - Number(a.default === true))
    .map((model) => ({
      id: model.id.trim(),
      label: modelLabel(model.id.trim(), model.label),
    }));
}

/**
 * Everything the person has, each account once: saved plans first (in the
 * console's order), then plans found signed in on their computers that no
 * saved plan stands for, then plans only Home's limits know about. API keys
 * are listed apart. Uno AI is not here: it is always there.
 */
export function buildYourAi(input: {
  readonly sources: readonly AISource[];
  readonly computers: readonly HostComputer[];
  readonly signIns: readonly ComputerSignIn[];
  readonly numbers: readonly PlanNumbers[];
  readonly nowMs: number;
  /** Models fetched from `GET /api/v1/ai/sources/{id}/models`, keyed by `source.id`. */
  readonly modelsBySourceId?: Readonly<Partial<Record<string, readonly AISourceModel[]>>>;
}): YourAi {
  const plans: YourAiPlan[] = [];
  const keys: YourAiKey[] = [];
  const usedNumbers = new Set<string>();
  const covered: {
    family: AiFamily;
    environmentId: string | null;
    email: string | null;
    forBots: boolean;
    /** The person paused it: that holds for a sign-in that may be the same account. */
    paused: boolean;
    /** A row of the person's own computer: the same account bots can use takes its place. */
    givesWayKey: string | null;
  }[] = [];
  /** `family environmentId` that have a row of their own: they say themselves that a sign-in is needed. */
  const told = new Set<string>();
  // Bots reach a cloud computer by themselves; a laptop's own sign-in they don't.
  const botsReach = (environmentId: string | null) =>
    input.computers.some(
      (computer) =>
        environmentId !== null &&
        computer.environmentId === environmentId &&
        (computer.kind === "cloud_vm" || computer.kind === "vps"),
    );
  const catalog = familyCatalog(input.signIns);

  for (const source of input.sources.toSorted(
    (a, b) => a.priority - b.priority || a.label.localeCompare(b.label),
  )) {
    if (source.kind === "api_key") {
      keys.push({
        key: `src:${source.id}`,
        sourceId: source.id,
        title: source.label,
        hint: source.secret_hint
          ? `API key ${source.secret_hint.replace(/^\.+/, "···")}`
          : "API key",
        state: sourceState(source, input.nowMs),
      });
      continue;
    }
    const family = PROVIDER_FAMILY[source.provider];
    if (!family) continue;
    const place = sourcePlace(source, input.computers);
    const host = findSourceHostComputer(source, input.computers);
    const hostEnvironmentId = host?.environmentId ?? null;
    const { title, account } = sourceTitle(source, family);
    const named = `${source.label} ${source.account_tag}`;
    const said = sourceState(source, input.nowMs);
    // The account can't look at the sign-in on a computer; the computer itself
    // can. A session of the cloud's own is no computer of the person: no `host`.
    const endedThere =
      host !== null &&
      (said === "ready" || said === "resting") &&
      needsSignInOn(input.signIns, family, hostEnvironmentId);
    const saved: YourAiState = endedThere ? "signin" : said;
    const onOwnComputer =
      place.kind === "computer" &&
      source.harness_host_box_id == null &&
      !botsReach(hostEnvironmentId);
    // Limits read on another computer say nothing about whose plan the Mac has.
    const plan =
      numbersFor(family, { environmentId: hostEnvironmentId, email: null, named }, input.numbers) ??
      (onOwnComputer ? null : matchNumbersByOnlyOne(family, input.numbers, usedNumbers));
    if (plan) usedNumbers.add(plan.id);
    const email =
      plan?.email ?? (onOwnComputer ? onlyEmailOn(input.signIns, family, hostEnvironmentId) : null);
    const state: YourAiState = onOwnComputer && saved === "ready" ? "local" : saved;
    const key = `src:${source.id}`;
    covered.push({
      family,
      environmentId: hostEnvironmentId,
      email,
      forBots: !onOwnComputer,
      paused: saved === "paused",
      givesWayKey: onOwnComputer && (saved === "ready" || saved === "signin") ? key : null,
    });
    if (hostEnvironmentId !== null) told.add(`${family} ${hostEnvironmentId}`);
    plans.push({
      key,
      family,
      title: plan?.plan && title === AI_FAMILY_NAME[family] ? `${title} ${plan.plan}` : title,
      account,
      email,
      state: state === "ready" && plan?.fullUntil !== undefined ? "resting" : state,
      restingUntil:
        state === "signin"
          ? null
          : state === "resting"
            ? source.cooldown_until
            : (plan?.fullUntil ?? null) || null,
      // Signed in anew where it was signed in, so that is the place to name.
      place:
        saved === "signin" && host !== null && hostEnvironmentId !== null
          ? { kind: "computer", name: host.name, environmentId: hostEnvironmentId }
          : place,
      sourceId: source.id,
      priority: source.priority,
      roomPercent: plan?.roomPercent ?? null,
      windows: plan?.windows ?? [],
      ...(() => {
        const fromConsole = sourceApiModels(input.modelsBySourceId?.[source.id]);
        return fromConsole.length > 0
          ? { models: fromConsole }
          : listedModels(family, catalog[family]);
      })(),
    });
  }

  // A sign-in that doesn't say whose it is can't be told from a plan of its
  // family already listed: it is that plan, not "Claude" a second time. Except
  // one bots can use, next to one only the person's own computer can: that one
  // is listed too, and takes the row of the same account.
  const isCovered = (
    family: AiFamily,
    environmentId: string | null,
    email: string | null,
    forBots: boolean,
  ) =>
    covered.some((entry) => {
      if (entry.family !== family) return false;
      const mail = lower(email);
      const theirs = lower(entry.email);
      if (mail !== null && mail === theirs) return !(forBots && entry.givesWayKey);
      if (mail === null && (entry.forBots || !forBots || (entry.paused && theirs === null))) {
        return true;
      }
      return environmentId !== null && entry.environmentId === environmentId;
    });
  /** Lists a found plan; one bots can use replaces the same account's row of the Mac. */
  const add = (plan: YourAiPlan, environmentId: string | null, forBots: boolean) => {
    const mail = lower(plan.email);
    const sameAccount = covered.filter(
      (entry) =>
        forBots &&
        entry.givesWayKey !== null &&
        entry.family === plan.family &&
        mail !== null &&
        lower(entry.email) === mail,
    );
    const at = plans.findIndex((row) => sameAccount.some((entry) => entry.givesWayKey === row.key));
    covered.push({
      family: plan.family,
      environmentId,
      email: plan.email ?? null,
      forBots,
      paused: false,
      givesWayKey: null,
    });
    if (at < 0) {
      plans.push(plan);
      return;
    }
    // In the place the person gave that account.
    plans[at] = { ...plan, priority: plans[at]!.priority };
    for (const entry of sameAccount) {
      const extra = plans.findIndex((row) => row.key === entry.givesWayKey);
      if (extra >= 0) plans.splice(extra, 1);
      entry.givesWayKey = null;
    }
  };

  // One account on a cloud computer and on the person's own is the cloud one.
  const signIns = input.signIns.toSorted(
    (a, b) => Number(botsReach(b.environmentId)) - Number(botsReach(a.environmentId)),
  );
  for (const signIn of signIns) {
    const family = familyOfDriver(signIn.driver);
    if (!family || !signIn.signedIn) continue;
    const plan = numbersFor(
      family,
      {
        environmentId: signIn.environmentId,
        email: signIn.email,
        named: signIn.accountLabel ?? "",
      },
      input.numbers,
    );
    const email = signIn.email ?? plan?.email ?? null;
    const forBots = botsReach(signIn.environmentId);
    if (isCovered(family, signIn.environmentId, email, forBots)) {
      if (plan) usedNumbers.add(plan.id);
      continue;
    }
    if (plan) usedNumbers.add(plan.id);
    add(
      foundPlan({
        family,
        key: `on:${family}:${lower(email) ?? signIn.environmentId}`,
        planName: plan?.plan ?? planNameFromLabel(signIn.accountLabel, family),
        email,
        place: { kind: "computer", name: signIn.computerName, environmentId: signIn.environmentId },
        numbers: plan,
        ...listedModels(family, signIn.models, signIn.updatingForModel),
        forBots,
      }),
      signIn.environmentId,
      forBots,
    );
  }

  // A plan doesn't vanish from the list because its sign-in has ended.
  for (const signIn of signIns) {
    const family = familyOfDriver(signIn.driver);
    if (!family || !signIn.signInEnded || told.has(`${family} ${signIn.environmentId}`)) continue;
    if (signIns.some((other) => other.signedIn && isSameSpot(other, signIn))) continue;
    told.add(`${family} ${signIn.environmentId}`);
    plans.push({
      ...foundPlan({
        family,
        key: `on:${family}:${signIn.environmentId}`,
        planName: null,
        email: signIn.email,
        place: { kind: "computer", name: signIn.computerName, environmentId: signIn.environmentId },
        numbers: null,
        ...listedModels(family, signIn.models),
        forBots: botsReach(signIn.environmentId),
      }),
      state: "signin",
    });
  }

  for (const entry of input.numbers) {
    const reached = entry.environmentIds.findIndex((id) => botsReach(id));
    const forBots = reached >= 0;
    // Already behind a row; only a row of the Mac may still give way to the cloud.
    if (usedNumbers.has(entry.id) && !(forBots && entry.email !== null)) continue;
    const family: AiFamily =
      entry.provider === "claude"
        ? "claude"
        : entry.provider === "antigravity"
          ? "gemini"
          : "chatgpt";
    const at = forBots ? reached : 0;
    const environmentId = entry.environmentIds[at] ?? null;
    if (isCovered(family, environmentId, entry.email, forBots)) continue;
    add(
      foundPlan({
        family,
        key: `on:${family}:${lower(entry.email) ?? environmentId ?? entry.id}`,
        planName: entry.plan,
        email: entry.email,
        place: {
          kind: "computer",
          name: entry.computerNames[at] ?? "your computer",
          environmentId,
        },
        numbers: entry,
        ...listedModels(family, catalog[family]),
        forBots,
      }),
      environmentId,
      forBots,
    );
  }

  return { plans, keys };
}

/** What a picker says while a newer model is on its way with the CLI's own update. */
const updatingFor = (model: string) => `Updating for ${model}`;

/** A plan's models, and a note while the list isn't final. */
function listedModels(
  family: AiFamily,
  listed: readonly SnapshotModel[] = [],
  updatingForModel?: string | null,
): Pick<YourAiPlan, "models" | "modelsNote"> {
  const modelsNote = updatingForModel
    ? updatingFor(updatingForModel)
    : // Nobody has listed them yet: these are only the known ones.
      listed.length === 0 && FAMILY_HARNESS[family] !== null
      ? "Updating models"
      : null;
  return { models: familyModels(family, listed), ...(modelsNote ? { modelsNote } : {}) };
}

const isSameSpot = (a: ComputerSignIn, b: ComputerSignIn) =>
  a.environmentId === b.environmentId && familyOfDriver(a.driver) === familyOfDriver(b.driver);

/** Every agent of the family on that computer says that nobody is signed in to it. */
function needsSignInOn(
  signIns: readonly ComputerSignIn[],
  family: AiFamily,
  environmentId: string | null,
): boolean {
  const there = signIns.filter(
    (signIn) =>
      signIn.environmentId === environmentId && familyOfDriver(signIn.driver) === family,
  );
  return there.some((signIn) => signIn.signedOut) && !there.some((signIn) => signIn.signedIn);
}

/** Whose sign-in a computer has, when its own agent says so and there is only one. */
function onlyEmailOn(
  signIns: readonly ComputerSignIn[],
  family: AiFamily,
  environmentId: string | null,
): string | null {
  if (environmentId === null) return null;
  const there = signIns.filter(
    (signIn) =>
      signIn.signedIn &&
      signIn.environmentId === environmentId &&
      familyOfDriver(signIn.driver) === family,
  );
  return there.length === 1 ? there[0]!.email : null;
}

/** The one plan of a family Home knows about, when nothing else tells them apart. */
function matchNumbersByOnlyOne(
  family: AiFamily,
  numbers: readonly PlanNumbers[],
  used: ReadonlySet<string>,
): PlanNumbers | null {
  const provider =
    family === "claude"
      ? "claude"
      : family === "chatgpt"
        ? "chatgpt"
        : family === "gemini"
          ? "antigravity"
          : null;
  const same = numbers.filter((entry) => entry.provider === provider && !used.has(entry.id));
  return same.length === 1 ? same[0]! : null;
}

/** `Claude Max` → `Max`; anything else — null. */
function planNameFromLabel(label: string | null, family: AiFamily): string | null {
  const text = label?.trim() ?? "";
  if (!text) return null;
  const name = AI_FAMILY_NAME[family];
  const rest = text.toLowerCase().startsWith(name.toLowerCase())
    ? text.slice(name.length).trim()
    : "";
  return rest || null;
}

/** Found priority: after every saved plan, in the order found. */
const FOUND_PRIORITY = 1000;

function foundPlan(input: {
  readonly family: AiFamily;
  readonly key: string;
  readonly planName: string | null;
  readonly email: string | null;
  readonly place: YourAiPlace;
  readonly numbers: PlanNumbers | null;
  readonly models: readonly AiModelOption[];
  readonly modelsNote?: string | undefined;
  /** Bots can work where it is signed in. */
  readonly forBots: boolean;
}): YourAiPlan {
  const full = input.numbers?.fullUntil !== undefined && input.numbers !== null;
  return {
    key: input.key,
    family: input.family,
    title: input.planName
      ? `${AI_FAMILY_NAME[input.family]} ${input.planName}`
      : AI_FAMILY_NAME[input.family],
    account: input.email,
    email: input.email,
    state: !input.forBots ? "local" : full ? "resting" : "ready",
    restingUntil: full ? (input.numbers?.fullUntil ?? null) : null,
    place: input.place,
    sourceId: null,
    priority: FOUND_PRIORITY,
    roomPercent: input.numbers?.roomPercent ?? null,
    windows: input.numbers?.windows ?? [],
    models: input.models,
    ...(input.modelsNote ? { modelsNote: input.modelsNote } : {}),
  };
}

/** `Claude Max (work)`: the plan and whose it is, for pickers and lines. */
export function planSourceLabel(plan: Pick<YourAiPlan, "title" | "account">): string {
  const account = planAccount(plan.title, plan.account);
  return account ? `${plan.title} (${account})` : plan.title;
}

/**
 * A sign-in named the way every picker names it (`planSourceLabel`): the
 * person's plan it belongs to — by its email, else the only plan of that
 * family — or the family with the email when no plan is known.
 */
export function signInSourceLabel(
  family: AiFamily,
  email: string | null,
  plans: readonly YourAiPlan[] = [],
): string {
  return planSourceLabel(signInPlan(family, email, plans));
}

function signInPlan(
  family: AiFamily,
  email: string | null,
  plans: readonly YourAiPlan[],
): Pick<YourAiPlan, "title" | "account"> {
  const same = plans.filter((plan) => plan.family === family);
  const mail = lower(email);
  const match =
    (mail
      ? same.find((plan) => lower(plan.email) === mail || lower(plan.account) === mail)
      : undefined) ?? (same.length === 1 && (!mail || !same[0]!.email) ? same[0] : undefined);
  return match ?? { title: AI_FAMILY_NAME[family], account: email };
}

// ── How Uno uses them ────────────────────────────────────────────────────────

export type AiRole = "chat" | "quick" | "work" | "hard";

export const AI_ROLES: readonly AiRole[] = ["chat", "quick", "work", "hard"];

/** Who talks to the person: in a bot's conversation, and in the quick bar / voice. */
export const TALK_ROLES: readonly AiRole[] = ["chat", "quick"];

/** What the account's Settings → AI sets (talking is each bot's own). */
export const WORK_ROLES: readonly AiRole[] = ["work", "hard"];

export const isTalkRole = (role: AiRole) => role === "chat" || role === "quick";

/** A row's title under its group ("Talks to you" heads the two talk rows). */
export const AI_ROLE_LABEL: Readonly<Record<AiRole, string>> = {
  chat: "In chat",
  quick: "In quick bar",
  work: "Does the work",
  hard: "Hard problems",
};

/** A row's name on its own (a menu without the group heading). */
export const AI_ROLE_FULL_LABEL: Readonly<Record<AiRole, string>> = {
  chat: "Talks to you in chat",
  quick: "Talks to you in the quick bar",
  work: "Does the work",
  hard: "Hard problems",
};

export const UNO_SOURCE_KEY = "uno";

/**
 * How Uno juggles two plans or more:
 * - `best` — the strongest plan does each job; another steps in when its limit runs out;
 * - `spread` — the plan with the most room left goes first, to save limits;
 * - `prefer` — one plan first, the others only when it is out.
 */
export type JuggleMode = "best" | "spread" | "prefer";

export const JUGGLE_LABEL: Readonly<Record<JuggleMode, string>> = {
  best: "Best for each job",
  spread: "Save limits",
  prefer: "Prefer one",
};

/** A role's pick: which model from which source ("uno" or a plan's key), plus optional reasoning level. */
export interface AiPick {
  readonly model: string;
  readonly source: string;
  readonly effort?: BotRoutingEffort | undefined;
}

export interface AccountAiPrefs {
  readonly mode: JuggleMode;
  /** For `prefer`: the plan to use first. */
  readonly prefer: string | null;
  /** "Change": a role set by hand (used while its plan is ready). */
  readonly overrides: Readonly<Partial<Record<AiRole, AiPick>>>;
}

export const DEFAULT_ACCOUNT_AI_PREFS: AccountAiPrefs = {
  mode: "best",
  prefer: null,
  overrides: {},
};

export type AiSourceFamily = AiFamily | "uno";

export interface AiSlot {
  readonly role: AiRole;
  readonly model: AiModelOption;
  /** `uno` or a plan's key. */
  readonly source: string;
  /** `Uno AI`, `Claude Max (work)`. */
  readonly sourceLabel: string;
  /** Which provider logo matches this slot. */
  readonly family?: AiSourceFamily | undefined;
  /** Optional rule-level reasoning effort when not already baked into the model variant. */
  readonly effort?: BotRoutingEffort | undefined;
  /** False when set by hand. */
  readonly auto: boolean;
}

export type AiSetup = Readonly<Record<AiRole, AiSlot>>;

/** A plan bots can run work on right now. */
function usable(plan: YourAiPlan): boolean {
  return plan.state === "ready" && plan.models.length > 0 && FAMILY_HARNESS[plan.family] !== null;
}

/**
 * A plan a bot can talk through: one saved on the account (the bot service
 * reaches it by its `source_id`); a sign-in only found on a computer can't.
 */
function canTalk(plan: Pick<YourAiPlan, "sourceId" | "models" | "family">): boolean {
  return plan.sourceId !== null && plan.models.length > 0 && FAMILY_HARNESS[plan.family] !== null;
}

function unoSlot(
  role: AiRole,
  model: AiModelOption,
  auto = true,
  effort?: BotRoutingEffort,
): AiSlot {
  return {
    role,
    model,
    source: UNO_SOURCE_KEY,
    sourceLabel: "Uno AI",
    family: "uno",
    ...(effort ? { effort } : {}),
    auto,
  };
}

function planSlot(
  role: AiRole,
  plan: YourAiPlan,
  model: AiModelOption,
  auto = true,
  effort?: BotRoutingEffort,
): AiSlot {
  return {
    role,
    model,
    source: plan.key,
    sourceLabel: planSourceLabel(plan),
    family: plan.family,
    ...(effort ? { effort } : {}),
    auto,
  };
}

const byStrength = (a: YourAiPlan, b: YourAiPlan) =>
  FAMILY_ORDER[a.family] - FAMILY_ORDER[b.family] ||
  a.priority - b.priority ||
  (b.roomPercent ?? 50) - (a.roomPercent ?? 50);

const byRoom = (a: YourAiPlan, b: YourAiPlan) =>
  (b.roomPercent ?? 50) - (a.roomPercent ?? 50) || byStrength(a, b);

/** The plans that can take work, in the order the juggle mode tries them. */
export function plansInOrder(
  plans: readonly YourAiPlan[],
  prefs: Pick<AccountAiPrefs, "mode" | "prefer">,
): readonly YourAiPlan[] {
  const ready = plans.filter(usable);
  if (prefs.mode === "spread") return ready.toSorted(byRoom);
  const ordered = ready.toSorted(byStrength);
  if (prefs.mode === "prefer" && prefs.prefer) {
    const first = ordered.find((plan) => plan.key === prefs.prefer);
    if (first) return [first, ...ordered.filter((plan) => plan !== first)];
  }
  return ordered;
}

/** A hand-set pick, while its source can take it; else null (Uno picks again). */
function pickedSlot(
  role: AiRole,
  pick: AiPick | undefined,
  plans: readonly YourAiPlan[],
): AiSlot | null {
  if (!pick) return null;
  if (pick.source === UNO_SOURCE_KEY) {
    const model = UNO_AI_MODELS.find((item) => item.id === pick.model);
    return model ? unoSlot(role, model, false, pick.effort) : null;
  }
  const plan = plans.find((item) => item.key === pick.source);
  if (!plan || !usable(plan) || (isTalkRole(role) && !canTalk(plan))) return null;
  const model = plan.models.find((item) => item.id === pick.model);
  return model ? planSlot(role, plan, model, false, pick.effort) : null;
}

/**
 * Who talks, who works, who takes hard problems — from the plans the person
 * has. Talks to you: Opus on Uno AI. Does the work: the first plan in the
 * juggle order, on its strongest model; none ready — Opus on Uno AI. Hard
 * problems: Fable on a Claude plan (the work's own, else the first Claude in
 * order with "best"), else the work's plan; none — Fable on Uno AI. A row set
 * by hand wins while its plan can take it.
 */
export function autoSetup(plans: readonly YourAiPlan[], prefs: AccountAiPrefs): AiSetup {
  const order = plansInOrder(plans, prefs);
  const first = order[0] ?? null;

  // Talking: the first saved plan in order in a conversation, Uno AI in the quick bar.
  const talkPlan = order.find(canTalk) ?? null;
  const chat =
    pickedSlot("chat", prefs.overrides.chat, plans) ??
    (talkPlan ? planSlot("chat", talkPlan, talkPlan.models[0]!) : unoSlot("chat", OPUS));
  const quick = pickedSlot("quick", prefs.overrides.quick, plans) ?? unoSlot("quick", OPUS);

  const work =
    pickedSlot("work", prefs.overrides.work, plans) ??
    (first ? planSlot("work", first, first.models[0]!) : unoSlot("work", OPUS));

  const workPlan = plans.find((plan) => plan.key === work.source) ?? null;
  const claudeForHard =
    workPlan?.family === "claude"
      ? workPlan
      : prefs.mode === "best"
        ? (order.find((plan) => plan.family === "claude") ?? null)
        : null;
  const hard =
    pickedSlot("hard", prefs.overrides.hard, plans) ??
    (claudeForHard
      ? planSlot("hard", claudeForHard, FABLE)
      : workPlan && usable(workPlan)
        ? planSlot("hard", workPlan, workPlan.models[0]!)
        : unoSlot("hard", FABLE));

  return { chat, quick, work, hard };
}

/** `Opus 5.5 · Claude Max (work)`. */
export function slotLine(slot: Pick<AiSlot, "model" | "sourceLabel">): string {
  return `${slot.model.label} · ${slot.sourceLabel}`;
}

// ── A model picker's groups ──────────────────────────────────────────────────

export interface ModelGroup {
  /** `uno` or a plan's key. */
  readonly source: string;
  readonly label: string;
  /** The label without whose account (`Claude Max 20x`), for a line short on room. */
  readonly shortLabel?: string;
  /** Which provider logo matches this group. */
  readonly family?: AiSourceFamily | undefined;
  /** Why it can't be picked now (`Resting`, `Sign in needed`); null — it can. */
  readonly unavailable: string | null;
  /** The list isn't the final one yet (`Updating models`). */
  readonly note?: string;
  readonly models: readonly AiModelOption[];
}

const STATE_WORDS: Readonly<Record<Exclude<YourAiState, "local">, string | null>> = {
  ready: null,
  signin: "Sign in needed",
  starting: "Starting",
  resting: "Resting",
  paused: "Paused",
};

/** Why a plan can't be picked now; null — it can. */
function unavailableWords(plan: Pick<YourAiPlan, "state" | "place">): string | null {
  if (plan.state !== "local") return STATE_WORDS[plan.state];
  return `Only on ${plan.place.kind === "computer" ? plan.place.name : "your computer"}`;
}

/**
 * Where a role's models come from, each source its own group: every plan
 * (with its account name), then Uno AI. Talking offers the plans saved on the
 * account. A plan bots can't use yet (Grok) has no group.
 */
export function modelGroupsForRole(
  role: AiRole,
  plans: readonly YourAiPlan[],
): readonly ModelGroup[] {
  const uno: ModelGroup = {
    source: UNO_SOURCE_KEY,
    label: "Uno AI",
    family: "uno",
    unavailable: null,
    models: UNO_AI_MODELS,
  };
  const planGroups = plans
    .filter((plan) =>
      isTalkRole(role)
        ? canTalk(plan)
        : plan.models.length > 0 && FAMILY_HARNESS[plan.family] !== null,
    )
    .toSorted(byStrength)
    .map(
      (plan): ModelGroup => ({
        source: plan.key,
        label: planSourceLabel(plan),
        shortLabel: plan.title,
        family: plan.family,
        unavailable: unavailableWords(plan),
        ...(plan.modelsNote ? { note: plan.modelsNote } : {}),
        models: plan.models,
      }),
    );
  return [...planGroups, uno];
}

// ── Two-step model + reasoning helpers ───────────────────────────────────────

export const RULE_EFFORT_OPTIONS: readonly {
  readonly value: BotRoutingEffort;
  readonly label: string;
}[] = [
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
  { value: "max", label: "Max" },
];

const EFFORT_SUFFIX_RE =
  /\s*\((minimal|low|medium|med|high|xhigh|extra\s*high|max|fast|thinking)\)\s*$/i;

const VARIANT_ORDER: Readonly<Record<string, number>> = {
  minimal: 0,
  fast: 0,
  low: 1,
  medium: 2,
  med: 2,
  high: 3,
  thinking: 3,
  xhigh: 4,
  "extra high": 4,
  max: 5,
};

function canonicalVariantLabel(raw: string): { readonly key: string; readonly label: string } {
  const norm = raw.trim().toLowerCase().replace(/\s+/g, " ");
  if (norm === "med" || norm === "medium") return { key: "medium", label: "Medium" };
  if (norm === "xhigh" || norm === "extra high") return { key: "xhigh", label: "XHigh" };
  if (norm === "minimal") return { key: "minimal", label: "Minimal" };
  if (norm === "low") return { key: "low", label: "Low" };
  if (norm === "high") return { key: "high", label: "High" };
  if (norm === "max") return { key: "max", label: "Max" };
  if (norm === "fast") return { key: "fast", label: "Fast" };
  if (norm === "thinking") return { key: "thinking", label: "Thinking" };
  return { key: norm, label: raw.trim() };
}

export function ruleEffortLabel(effort: BotRoutingEffort): string {
  if (effort === "low") return "Low";
  if (effort === "medium") return "Medium";
  if (effort === "high") return "High";
  return "Max";
}

/** Splits `Gemini 4 Neon (XHigh)` → `{ modelName: "Gemini 4 Neon", effortLabel: "XHigh" }`. */
export function splitModelLabelAndEffort(
  label: string,
  ruleEffort?: BotRoutingEffort,
): { readonly modelName: string; readonly effortLabel: string | null } {
  const trimmed = label.trim();
  const match = EFFORT_SUFFIX_RE.exec(trimmed);
  if (match && match[1]) {
    const base = trimmed.slice(0, match.index).trim();
    if (base) {
      return { modelName: base, effortLabel: canonicalVariantLabel(match[1]).label };
    }
  }
  return {
    modelName: trimmed,
    effortLabel: ruleEffort ? ruleEffortLabel(ruleEffort) : null,
  };
}

export interface ModelReasoningVariant {
  readonly key: string;
  readonly label: string;
  readonly modelId: string;
}

export interface BaseModelEntry {
  readonly baseKey: string;
  readonly label: string;
  /** The model ID picked by default when selecting this base model. */
  readonly defaultModelId: string;
  /** Non-empty when multiple reasoning-suffixed model IDs share this base model. */
  readonly variants: readonly ModelReasoningVariant[];
}

/**
 * Collapses models whose labels differ only by trailing reasoning level
 * (`Gemini 4 Neon (Low)`, `(Medium)`, `(High)`, `(XHigh)`) into a single base
 * model row with its reasoning levels beside it.
 */
export function groupBaseModels(models: readonly AiModelOption[]): readonly BaseModelEntry[] {
  const order: string[] = [];
  const buckets = new Map<
    string,
    {
      label: string;
      plain: AiModelOption | null;
      variants: ModelReasoningVariant[];
      firstId: string;
    }
  >();

  for (const model of models) {
    const match = EFFORT_SUFFIX_RE.exec(model.label);
    const baseLabel =
      match && match[1] ? model.label.slice(0, match.index).trim() || model.label : model.label;
    const baseKey = baseLabel.toLowerCase();
    let bucket = buckets.get(baseKey);
    if (!bucket) {
      bucket = { label: baseLabel, plain: null, variants: [], firstId: model.id };
      buckets.set(baseKey, bucket);
      order.push(baseKey);
    }
    if (match && match[1]) {
      const canon = canonicalVariantLabel(match[1]);
      if (!bucket.variants.some((v) => v.key === canon.key)) {
        bucket.variants.push({ key: canon.key, label: canon.label, modelId: model.id });
      }
    } else if (!bucket.plain) {
      bucket.plain = model;
    }
  }

  return order.map((baseKey): BaseModelEntry => {
    const bucket = buckets.get(baseKey)!;
    // Keep a single model with a suffix as a normal single row unless there are 2+ variants,
    // or expose its variant if there's a sibling plain/variant entry.
    const sortedVariants = bucket.variants.toSorted(
      (a, b) => (VARIANT_ORDER[a.key] ?? 99) - (VARIANT_ORDER[b.key] ?? 99),
    );
    if (sortedVariants.length >= 2) {
      const preferred =
        sortedVariants.find((v) => v.key === "high") ??
        sortedVariants.find((v) => v.key === "medium") ??
        sortedVariants[0]!;
      return {
        baseKey,
        label: bucket.label,
        defaultModelId: bucket.plain?.id ?? preferred.modelId,
        variants: sortedVariants,
      };
    }
    if (sortedVariants.length === 1 && bucket.plain) {
      return {
        baseKey,
        label: bucket.label,
        defaultModelId: bucket.plain.id,
        variants: [
          { key: "standard", label: "Standard", modelId: bucket.plain.id },
          sortedVariants[0]!,
        ],
      };
    }
    const single = bucket.plain ?? {
      id: bucket.firstId,
      label: sortedVariants[0] ? `${bucket.label} (${sortedVariants[0].label})` : bucket.label,
    };
    return {
      baseKey,
      label: bucket.label,
      defaultModelId: single.id,
      variants: sortedVariants,
    };
  });
}

/** Infers the provider icon family from an explicit family, source key, or display label. */
export function resolveAiSourceFamily(input: {
  readonly family?: AiSourceFamily | undefined;
  readonly source?: string | undefined;
  readonly label?: string | undefined;
}): AiSourceFamily {
  if (input.family) return input.family;
  if (input.source === UNO_SOURCE_KEY) return "uno";
  const text = `${input.source ?? ""} ${input.label ?? ""}`.toLowerCase();
  if (/\b(claude|anthropic)\b/.test(text)) return "claude";
  if (/\b(chatgpt|openai|codex)\b/.test(text)) return "chatgpt";
  if (/\b(antigravity|gemini|google)\b/.test(text)) return "gemini";
  if (/\bgrok\b/.test(text)) return "grok";
  return "uno";
}

/** The value a picker keeps for a pick: `<source>|<model>`. */
export function pickValue(pick: AiPick): string {
  return `${pick.source}|${pick.model}`;
}

export function parsePickValue(value: string): AiPick | null {
  const at = value.indexOf("|");
  if (at <= 0) return null;
  return { source: value.slice(0, at), model: value.slice(at + 1) };
}

// ── A bot's setup, stored as its routing rules ───────────────────────────────

/** The note on the three rows of a bot that follows the account. */
export const FOLLOWS_ACCOUNT_NOTE = "account";

const ROLE_TIER: Readonly<Record<AiRole, BotRoutingTier>> = {
  chat: "voice",
  quick: "voice",
  work: "coder",
  hard: "deep",
};

/**
 * The rows as the bot service matches them (`task_type` chat / work / hard):
 * a plan's work runs on its own harness (`native_harness`), with the saved
 * plan's id (`source_id`, so a bot can keep work and personal apart once the
 * service reads it); Uno AI's on Uno cloud (`spark`). Every other rule the
 * bot had is kept after them.
 */
export function botRulesFromSetup(
  setup: AiSetup,
  plans: readonly YourAiPlan[],
  options: {
    readonly followsAccount: boolean;
    readonly extras?: readonly BotRoutingRule[];
  },
): BotRoutingRule[] {
  const rows = AI_ROLES.map((role): BotRoutingRule => {
    const slot = setup[role];
    const plan = plans.find((item) => item.key === slot.source) ?? null;
    const harness = plan
      ? (FAMILY_HARNESS[plan.family] ?? "claude")
      : ruleHarness({ model: slot.model.id });
    // Talking on Uno AI: `{task_type, tier, executor: "spark", model}`, nothing else.
    if (isTalkRole(role) && !plan) {
      return {
        task_type: role,
        tier: ROLE_TIER[role],
        executor: "spark",
        ...(slot.model.id ? { model: slot.model.id } : {}),
        ...(slot.effort ? { effort: slot.effort } : {}),
      };
    }
    return {
      task_type: role,
      tier: ROLE_TIER[role],
      ...(slot.model.id ? { model: slot.model.id } : {}),
      harness,
      executor: plan ? "native_harness" : "spark",
      ...(slot.effort ? { effort: slot.effort } : {}),
      ...(plan?.sourceId ? { source_id: plan.sourceId } : {}),
      ...(options.followsAccount && !isTalkRole(role) ? { note: FOLLOWS_ACCOUNT_NOTE } : {}),
    };
  });
  return [...rows, ...(options.extras ?? [])];
}

const ROLE_IDS: ReadonlySet<string> = new Set(AI_ROLES);

const roleRules = (rules: readonly BotRoutingRule[] | undefined) =>
  (rules ?? []).filter((rule) => ROLE_IDS.has(rule.task_type.trim().toLowerCase()));

/** The bot's other rules ("UI work → deep"), kept as they are. */
export function botExtraRules(rules: readonly BotRoutingRule[] | undefined): BotRoutingRule[] {
  return (rules ?? []).filter((rule) => !ROLE_IDS.has(rule.task_type.trim().toLowerCase()));
}

/**
 * A bot follows the account only when the person said so: every one of its
 * three rows carries the account's mark — set by "Same as account" or when
 * the bot was made. Rows without the mark (older bots' Opus/Opus/Fable, rows
 * set by hand) are the bot's own until the person picks "Same as account";
 * a bot with no rows has nothing of the account's either.
 */
export function botFollowsAccount(rules: readonly BotRoutingRule[] | undefined): boolean {
  // Talk rows are never the account's (Default there is no row).
  const rows = roleRules(rules).filter((rule) => WORK_ROLES.includes(roleOfRule(rule) as AiRole));
  return rows.length > 0 && rows.every((rule) => rule.note === FOLLOWS_ACCOUNT_NOTE);
}

/**
 * What a bot's "How it works" line says, without writing anything:
 * - `account` — it follows the account and runs on what the account says now;
 * - `behind` — it was put on the account's, but the account's setup has
 *   changed since (a plan added or resting) and the bot still has the old rows;
 * - `own` — its own rows (or none): the person never put it on the account's.
 * Only a person's action rewrites a bot (`useAiSetup.ts`).
 */
export type BotAiFollow = "account" | "behind" | "own";

export function botAiFollow(
  rules: readonly BotRoutingRule[] | undefined,
  account: AiSetup,
  plans: readonly YourAiPlan[],
): BotAiFollow {
  if (!botFollowsAccount(rules)) return "own";
  return sameRoleRules(rules, botRulesFromSetup(account, plans, { followsAccount: true }))
    ? "account"
    : "behind";
}

// ── A bot's rows one by one: Default (the account's) or its own ──────────────
//
// Misha 15.12 ("Same as account — зачем эта настройка?"): no bot-wide switch.
// Each row's menu starts with "Default · <the account's model>"; a row on
// Default carries the account's mark and follows Settings → AI, a row picked
// by hand is the bot's own. A row the bot never stored runs the account's.

const markedRow = (rule: BotRoutingRule) => rule.note === FOLLOWS_ACCOUNT_NOTE;
const roleOfRule = (rule: BotRoutingRule) => rule.task_type.trim().toLowerCase();

/** The rows on Default: marked with the account's note, or not stored at all. */
export function botDefaultRoles(rules: readonly BotRoutingRule[] | undefined): AiRole[] {
  const rows = roleRules(rules);
  return AI_ROLES.filter((role) => {
    const rule = rows.find((item) => roleOfRule(item) === role);
    // A talk row on Default is no row: whatever is stored is what answers.
    return !rule || (!isTalkRole(role) && markedRow(rule));
  });
}

/** One role's stored row for a slot: the account's (marked) or the bot's own. */
function roleRow(
  role: AiRole,
  setup: AiSetup,
  plans: readonly YourAiPlan[],
  followsAccount: boolean,
): BotRoutingRule {
  return botRulesFromSetup(setup, plans, { followsAccount })[AI_ROLES.indexOf(role)]!;
}

/**
 * The bot's rules with one row set — to a model picked by hand (`slot`) or
 * back to Default (`null`, the account's row with its mark). Every other row
 * and rule stays as stored; rows it never stored are written as Default.
 */
export function botRulesWithRow(
  rules: readonly BotRoutingRule[] | undefined,
  role: AiRole,
  slot: AiSlot | null,
  account: AiSetup,
  plans: readonly YourAiPlan[],
): BotRoutingRule[] {
  const rows = roleRules(rules);
  const next = AI_ROLES.flatMap((each): BotRoutingRule[] => {
    const stored = rows.find((item) => roleOfRule(item) === each);
    if (each === role) {
      if (slot) return [roleRow(each, { ...account, [each]: slot }, plans, false)];
      // Talking back to Default: the row goes (the service's own default).
      return isTalkRole(each) ? [] : [roleRow(each, account, plans, true)];
    }
    if (stored) return [stored];
    return isTalkRole(each) ? [] : [roleRow(each, account, plans, true)];
  });
  return [...next, ...botExtraRules(rules)];
}

/**
 * A change in Settings → AI reaching a bot: its Default rows take the
 * account's new rows, its own rows and other rules stay as they are. Null
 * when the bot has no Default row stored (nothing to follow).
 */
export function botRulesOnAccount(
  rules: readonly BotRoutingRule[] | undefined,
  account: AiSetup,
  plans: readonly YourAiPlan[],
): BotRoutingRule[] | null {
  const list = rules ?? [];
  if (
    !roleRules(list).some(
      (rule) => markedRow(rule) && WORK_ROLES.includes(roleOfRule(rule) as AiRole),
    )
  )
    return null;
  return list.map((rule) => {
    const role = roleOfRule(rule);
    return markedRow(rule) && (WORK_ROLES as readonly string[]).includes(role)
      ? roleRow(role as AiRole, account, plans, true)
      : rule;
  });
}

const HARNESS_FAMILY: Readonly<Record<BotHarnessKind, AiFamily>> = {
  claude: "claude",
  codex: "chatgpt",
  antigravity: "gemini",
  gemini: "gemini",
};

/**
 * A bot's own rows back as a setup, for the screen: a plan's harness → the
 * saved plan it names, else the first ready plan of that family; a model the
 * source doesn't list is shown as it is; Uno AI otherwise. Missing rows take
 * the account's.
 */
export function setupFromBotRules(
  rules: readonly BotRoutingRule[] | undefined,
  plans: readonly YourAiPlan[],
  account: AiSetup,
): AiSetup {
  const rows = roleRules(rules);
  const slot = (role: AiRole): AiSlot => {
    const rule = rows.find((item) => item.task_type.trim().toLowerCase() === role);
    if (!rule) return account[role];
    const modelId = rule.model?.trim() ?? "";
    const known = (list: readonly AiModelOption[]) =>
      list.find((item) => item.id === modelId) ??
      (modelId
        ? {
            id: modelId,
            label:
              UNO_AI_MODELS.find((m) => routingModelOf(m.id) === routingModelOf(modelId))?.label ??
              modelId,
          }
        : { id: "", label: "Its default" });
    if (rule.executor === "native_harness") {
      const family = HARNESS_FAMILY[ruleHarness(rule)];
      const plan =
        plans.find((item) => rule.source_id && item.sourceId === rule.source_id) ??
        plans.find((item) => item.family === family && usable(item)) ??
        plans.find((item) => item.family === family);
      if (plan) return planSlot(role, plan, known(plan.models), false, rule.effort);
    }
    return unoSlot(role, known(UNO_AI_MODELS), false, rule.effort);
  };
  return { chat: slot("chat"), quick: slot("quick"), work: slot("work"), hard: slot("hard") };
}

/** Two setups store the same rows (what a sync compares). */
export function sameRoleRules(
  a: readonly BotRoutingRule[] | undefined,
  b: readonly BotRoutingRule[] | undefined,
): boolean {
  const key = (rules: readonly BotRoutingRule[] | undefined) =>
    JSON.stringify(
      roleRules(rules)
        .map((rule) => [
          rule.task_type.trim().toLowerCase(),
          rule.model ?? "",
          rule.harness ?? "",
          rule.executor ?? "",
          rule.effort ?? "",
          rule.source_id ?? "",
          rule.note ?? "",
        ])
        .toSorted(),
    );
  return key(a) === key(b);
}

/** The setup with one role changed. */
export function withPick(
  setup: AiSetup,
  role: AiRole,
  pick: AiPick,
  plans: readonly YourAiPlan[],
): AiSetup {
  const slot = pickedSlot(role, pick, plans);
  return slot ? { ...setup, [role]: slot } : setup;
}

// ── Usage ────────────────────────────────────────────────────────────────────

export interface UsageThread {
  readonly createdAt: string;
  readonly environmentId: string;
  readonly instanceId: string;
  readonly model: string;
  readonly project: string | null;
}

export interface UsageTask {
  readonly createdAt: string;
  readonly bot: string;
  readonly project: string | null;
}

export interface UsageCount {
  readonly label: string;
  readonly count: number;
}

export interface UsageSummary {
  readonly threads: number;
  readonly threadsByModel: readonly UsageCount[];
  readonly threadsByProject: readonly UsageCount[];
  readonly tasks: number;
  readonly tasksByBot: readonly UsageCount[];
  readonly tasksByProject: readonly UsageCount[];
}

function counted(labels: readonly string[]): readonly UsageCount[] {
  const counts = new Map<string, number>();
  for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1);
  return [...counts]
    .map(([label, count]) => ({ label, count }))
    .toSorted((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

/**
 * Threads and bot tasks since `sinceMs`, only from what is stored: a thread's
 * model, the sign-in it ran on (named by its plan and account) and its
 * project; a bot task's bot and project. Bot tasks don't keep their model or
 * plan, so they aren't split by them.
 */
export function summarizeUsage(input: {
  readonly threads: readonly UsageThread[];
  readonly tasks: readonly UsageTask[];
  readonly signIns: readonly ComputerSignIn[];
  readonly sinceMs: number;
  /** The person's plans: a sign-in is named as in every picker (`signInSourceLabel`). */
  readonly plans?: readonly YourAiPlan[];
}): UsageSummary {
  const recent = <T extends { readonly createdAt: string }>(items: readonly T[]) =>
    items.filter((item) => {
      const at = Date.parse(item.createdAt);
      return Number.isFinite(at) && at >= input.sinceMs;
    });
  const threads = recent(input.threads);
  const tasks = recent(input.tasks);
  const threadLabel = (thread: UsageThread) => {
    const signIn = input.signIns.find(
      (item) =>
        item.environmentId === thread.environmentId && item.instanceId === thread.instanceId,
    );
    const listed = signIn?.models.find((model) => model.slug === thread.model);
    // An older Claude model a thread once ran on is counted, not named.
    const model = SONNET.test(thread.model)
      ? "Older Claude model"
      : (listed?.name ?? (thread.model ? modelLabel(thread.model) : "Default model"));
    const family = signIn ? familyOfDriver(signIn.driver) : null;
    const where = family
      ? signInSourceLabel(family, signIn?.email ?? null, input.plans)
      : signIn?.driver === "uno" || thread.instanceId === "uno"
        ? "Uno AI"
        : null;
    return where ? `${model} · ${where}` : model;
  };
  return {
    threads: threads.length,
    threadsByModel: counted(threads.map(threadLabel)),
    threadsByProject: counted(threads.map((thread) => thread.project ?? "No project")),
    tasks: tasks.length,
    tasksByBot: counted(tasks.map((task) => task.bot)),
    tasksByProject: counted(tasks.map((task) => task.project ?? "No project")),
  };
}

// ── A thread's model, from the agents on the computer it runs on ─────────────

export interface ThreadAgent {
  readonly instanceId: string;
  readonly driver: string;
  readonly displayName: string;
  readonly enabled: boolean;
  readonly installed: boolean;
  readonly signedIn: boolean;
  readonly email: string | null;
  readonly models: readonly SnapshotModel[];
  /** The newer model that arrives with the CLI update under way there. */
  readonly updatingForModel?: string | null;
}

/**
 * The same groups for a thread: each sign-in where the thread runs, named by
 * its plan and account (`Claude (misha@…)`), Uno AI by its name. An agent
 * that is off or not installed isn't offered; one not signed in is shown
 * greyed with why. Sonnet never.
 */
export function threadModelGroups(
  agents: readonly ThreadAgent[],
  plans: readonly YourAiPlan[] = [],
): readonly ModelGroup[] {
  return agents
    .filter((agent) => agent.enabled && agent.installed && agent.models.length > 0)
    .map((agent): ModelGroup & { readonly ready: boolean } => {
      const family = familyOfDriver(agent.driver);
      const ready = agent.signedIn || agent.driver === "uno";
      return {
        source: agent.instanceId,
        label:
          agent.driver === "uno"
            ? "Uno AI"
            : family
              ? signInSourceLabel(family, agent.email, plans)
              : agent.displayName,
        shortLabel:
          agent.driver === "uno"
            ? "Uno AI"
            : family
              ? signInPlan(family, agent.email, plans).title
              : agent.displayName,
        family: agent.driver === "uno" ? "uno" : (family ?? "uno"),
        unavailable: ready ? null : "Sign in needed",
        ...(agent.updatingForModel ? { note: updatingFor(agent.updatingForModel) } : {}),
        models: agent.models
          .filter((model) => !SONNET.test(model.slug))
          .map((model) => ({ id: model.slug, label: modelLabel(model.slug, model.name) })),
        ready,
      };
    })
    .toSorted((a, b) => Number(b.ready) - Number(a.ready))
    .map(({ ready: _ready, ...group }) => group);
}

/** `Opus 5.5 · Claude (misha@…)` for a thread's pick; null — not in the groups. */
export function threadPickLine(
  groups: readonly ModelGroup[],
  pick: AiPick | null,
  options: { readonly short?: boolean } = {},
): string | null {
  if (!pick) return null;
  const group = groups.find((item) => item.source === pick.source);
  const model = group?.models.find((item) => item.id === pick.model);
  if (!group || !model) return null;
  const source = options.short ? (group.shortLabel ?? group.label) : group.label;
  return `${model.label} · ${source}`;
}
