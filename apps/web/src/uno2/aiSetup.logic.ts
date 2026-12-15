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
 *   `routing_rules` ({@link botRulesFromSetup}); by default a bot follows the
 *   account ({@link botFollowsAccount}).
 * - **Model groups** ({@link modelGroupsForRole}): a picker shows models by
 *   where they come from — each plan with its account name, and Uno AI.
 * - **Usage** ({@link summarizeUsage}): only what is really stored.
 *
 * Chatting always goes through Uno AI (the bot service sends the conversation
 * to the Uno AI router with the picked model, never through a personal
 * sign-in), so the "talks to you" row offers Uno AI's models only. Sonnet is
 * never shown.
 *
 * Pure: no React, no I/O.
 *
 * @module uno2/aiSetup.logic
 */
import { isWeakModel, STRONG_MODELS_BY_DRIVER } from "@t3tools/shared/modelStrength";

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
  BotHarnessKind,
  BotRoutingRule,
  BotRoutingTier,
  ConnectedComputer,
} from "./types";

// ── Families and models ──────────────────────────────────────────────────────

export type AiFamily = "claude" | "chatgpt" | "gemini" | "grok";

export const AI_FAMILY_NAME: Readonly<Record<AiFamily, string>> = {
  claude: "Claude",
  chatgpt: "ChatGPT",
  gemini: "Gemini",
  grok: "Grok",
};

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
  gemini: "gemini",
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

/**
 * The models a plan gives for these rows. Claude: Opus and Fable. Gemini:
 * Neon. ChatGPT: what its sign-in lists (the recommended one first, small
 * ones and Sonnet never), else the strongest known ones. Grok: none yet.
 */
export function familyModels(
  family: AiFamily,
  listed: readonly SnapshotModel[] = [],
): readonly AiModelOption[] {
  if (family === "claude") return [OPUS, FABLE];
  if (family === "gemini") return [NEON];
  if (family === "grok") return [];
  const strong = listed.filter((model) => !isWeakModel(model.slug) && !SONNET.test(model.slug));
  if (strong.length > 0) {
    return strong
      .toSorted((a, b) => Number(b.isDefault === true) - Number(a.isDefault === true))
      .slice(0, 3)
      .map((model) => ({ id: model.slug, label: modelLabel(model.slug, model.name) }));
  }
  return (STRONG_MODELS_BY_DRIVER.codex ?? [])
    .slice(0, 2)
    .map((slug) => ({ id: slug, label: modelLabel(slug) }));
}

// ── Your AI ──────────────────────────────────────────────────────────────────

export type YourAiState = "ready" | "signin" | "starting" | "resting" | "paused";

/** A plan signed in on a computer, from that computer's provider snapshot. */
export interface ComputerSignIn {
  readonly environmentId: string;
  readonly computerName: string;
  readonly instanceId: string;
  readonly driver: string;
  readonly signedIn: boolean;
  readonly email: string | null;
  /** The sign-in's own words: `Claude Max`, `ChatGPT Pro`. */
  readonly accountLabel: string | null;
  readonly models: readonly SnapshotModel[];
}

/** Home's "AI plan limits" for one account (pooled across computers). */
export interface PlanNumbers {
  /** `claude:<email>` / `chatgpt:<email>`. */
  readonly id: string;
  readonly provider: "claude" | "chatgpt";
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
  const name = source.harness_host_label?.trim() || computer?.name || null;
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

/** `Claude · Work Max` → `Claude Max`, account `work`. */
function sourceTitle(
  source: AISource,
  family: AiFamily,
): { title: string; account: string | null } {
  const [, ...rest] = source.label.split(" · ");
  const detail = rest.join(" · ").trim();
  const tag = source.account_tag.trim().toLowerCase();
  const plan = detail
    .split(/\s+/)
    .filter((word) => word && word.toLowerCase() !== tag)
    .join(" ");
  return {
    title: plan ? `${AI_FAMILY_NAME[family]} ${plan}` : AI_FAMILY_NAME[family],
    account: tag || null,
  };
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
  const provider = family === "claude" ? "claude" : family === "chatgpt" ? "chatgpt" : null;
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
}): YourAi {
  const plans: YourAiPlan[] = [];
  const keys: YourAiKey[] = [];
  const usedNumbers = new Set<string>();
  const covered: { family: AiFamily; environmentId: string | null; email: string | null }[] = [];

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
    const hostEnvironmentId =
      findSourceHostComputer(source, input.computers)?.environmentId ?? null;
    const { title, account } = sourceTitle(source, family);
    const named = `${source.label} ${source.account_tag}`;
    const plan =
      numbersFor(family, { environmentId: hostEnvironmentId, email: null, named }, input.numbers) ??
      matchNumbersByOnlyOne(family, input.numbers, usedNumbers);
    if (plan) usedNumbers.add(plan.id);
    const email = plan?.email ?? null;
    covered.push({ family, environmentId: hostEnvironmentId, email });
    const state = sourceState(source, input.nowMs);
    plans.push({
      key: `src:${source.id}`,
      family,
      title: plan?.plan && title === AI_FAMILY_NAME[family] ? `${title} ${plan.plan}` : title,
      account,
      state: state === "ready" && plan?.fullUntil !== undefined ? "resting" : state,
      restingUntil: state === "resting" ? source.cooldown_until : (plan?.fullUntil ?? null) || null,
      place,
      sourceId: source.id,
      priority: source.priority,
      roomPercent: plan?.roomPercent ?? null,
      windows: plan?.windows ?? [],
      models: familyModels(family),
    });
  }

  const isCovered = (family: AiFamily, environmentId: string | null, email: string | null) =>
    covered.some(
      (entry) =>
        entry.family === family &&
        ((email !== null && lower(entry.email) === lower(email)) ||
          (environmentId !== null && entry.environmentId === environmentId)),
    );

  for (const signIn of input.signIns) {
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
    if (isCovered(family, signIn.environmentId, email)) {
      if (plan) usedNumbers.add(plan.id);
      continue;
    }
    if (plan) usedNumbers.add(plan.id);
    covered.push({ family, environmentId: signIn.environmentId, email });
    plans.push(
      foundPlan({
        family,
        key: `on:${family}:${lower(email) ?? signIn.environmentId}`,
        planName: plan?.plan ?? planNameFromLabel(signIn.accountLabel, family),
        email,
        place: { kind: "computer", name: signIn.computerName, environmentId: signIn.environmentId },
        numbers: plan,
        models: familyModels(family, signIn.models),
      }),
    );
  }

  for (const entry of input.numbers) {
    if (usedNumbers.has(entry.id)) continue;
    const family: AiFamily = entry.provider === "claude" ? "claude" : "chatgpt";
    const environmentId = entry.environmentIds[0] ?? null;
    if (isCovered(family, environmentId, entry.email)) continue;
    covered.push({ family, environmentId, email: entry.email });
    plans.push(
      foundPlan({
        family,
        key: `on:${family}:${lower(entry.email) ?? environmentId ?? entry.id}`,
        planName: entry.plan,
        email: entry.email,
        place: {
          kind: "computer",
          name: entry.computerNames[0] ?? "your computer",
          environmentId,
        },
        numbers: entry,
        models: familyModels(family),
      }),
    );
  }

  return { plans, keys };
}

/** The one plan of a family Home knows about, when nothing else tells them apart. */
function matchNumbersByOnlyOne(
  family: AiFamily,
  numbers: readonly PlanNumbers[],
  used: ReadonlySet<string>,
): PlanNumbers | null {
  const provider = family === "claude" ? "claude" : family === "chatgpt" ? "chatgpt" : null;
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
}): YourAiPlan {
  const full = input.numbers?.fullUntil !== undefined && input.numbers !== null;
  return {
    key: input.key,
    family: input.family,
    title: input.planName
      ? `${AI_FAMILY_NAME[input.family]} ${input.planName}`
      : AI_FAMILY_NAME[input.family],
    account: input.email,
    state: full ? "resting" : "ready",
    restingUntil: full ? (input.numbers?.fullUntil ?? null) : null,
    place: input.place,
    sourceId: null,
    priority: FOUND_PRIORITY,
    roomPercent: input.numbers?.roomPercent ?? null,
    windows: input.numbers?.windows ?? [],
    models: input.models,
  };
}

/** `Claude Max (work)`: the plan and whose it is, for pickers and lines. */
export function planSourceLabel(plan: Pick<YourAiPlan, "title" | "account">): string {
  return plan.account ? `${plan.title} (${plan.account})` : plan.title;
}

// ── How Uno uses them ────────────────────────────────────────────────────────

export type AiRole = "chat" | "work" | "hard";

export const AI_ROLES: readonly AiRole[] = ["chat", "work", "hard"];

export const AI_ROLE_LABEL: Readonly<Record<AiRole, string>> = {
  chat: "Talks to you",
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

/** A role's pick: which model from which source ("uno" or a plan's key). */
export interface AiPick {
  readonly model: string;
  readonly source: string;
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

export interface AiSlot {
  readonly role: AiRole;
  readonly model: AiModelOption;
  /** `uno` or a plan's key. */
  readonly source: string;
  /** `Uno AI`, `Claude Max (work)`. */
  readonly sourceLabel: string;
  /** False when set by hand. */
  readonly auto: boolean;
}

export type AiSetup = Readonly<Record<AiRole, AiSlot>>;

/** A plan bots can run work on right now. */
function usable(plan: YourAiPlan): boolean {
  return plan.state === "ready" && plan.models.length > 0 && FAMILY_HARNESS[plan.family] !== null;
}

function unoSlot(role: AiRole, model: AiModelOption, auto = true): AiSlot {
  return { role, model, source: UNO_SOURCE_KEY, sourceLabel: "Uno AI", auto };
}

function planSlot(role: AiRole, plan: YourAiPlan, model: AiModelOption, auto = true): AiSlot {
  return { role, model, source: plan.key, sourceLabel: planSourceLabel(plan), auto };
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
    return model ? unoSlot(role, model, false) : null;
  }
  if (role === "chat") return null;
  const plan = plans.find((item) => item.key === pick.source);
  if (!plan || !usable(plan)) return null;
  const model = plan.models.find((item) => item.id === pick.model);
  return model ? planSlot(role, plan, model, false) : null;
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

  const chat = pickedSlot("chat", prefs.overrides.chat, plans) ?? unoSlot("chat", OPUS);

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

  return { chat, work, hard };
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
  /** Why it can't be picked now (`Resting`, `Sign in needed`); null — it can. */
  readonly unavailable: string | null;
  readonly models: readonly AiModelOption[];
}

const STATE_WORDS: Readonly<Record<YourAiState, string | null>> = {
  ready: null,
  signin: "Sign in needed",
  starting: "Starting",
  resting: "Resting",
  paused: "Paused",
};

/**
 * Where a role's models come from, each source its own group: every plan
 * (with its account name), then Uno AI. Talking to the person is Uno AI only.
 * A plan bots can't use yet (Grok) has no group.
 */
export function modelGroupsForRole(
  role: AiRole,
  plans: readonly YourAiPlan[],
): readonly ModelGroup[] {
  const uno: ModelGroup = {
    source: UNO_SOURCE_KEY,
    label: "Uno AI",
    unavailable: null,
    models: UNO_AI_MODELS,
  };
  if (role === "chat") return [uno];
  const planGroups = plans
    .filter((plan) => plan.models.length > 0 && FAMILY_HARNESS[plan.family] !== null)
    .toSorted(byStrength)
    .map(
      (plan): ModelGroup => ({
        source: plan.key,
        label: planSourceLabel(plan),
        unavailable: STATE_WORDS[plan.state],
        models: plan.models,
      }),
    );
  return [...planGroups, uno];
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
    const plan = role === "chat" ? null : (plans.find((item) => item.key === slot.source) ?? null);
    const harness = plan
      ? (FAMILY_HARNESS[plan.family] ?? "claude")
      : ruleHarness({ model: slot.model.id });
    return {
      task_type: role,
      tier: ROLE_TIER[role],
      ...(slot.model.id ? { model: slot.model.id } : {}),
      harness,
      executor: plan ? "native_harness" : "spark",
      ...(plan?.sourceId ? { source_id: plan.sourceId } : {}),
      ...(options.followsAccount ? { note: FOLLOWS_ACCOUNT_NOTE } : {}),
    };
  });
  return [...rows, ...(options.extras ?? [])];
}

const ROLE_IDS: ReadonlySet<string> = new Set(AI_ROLES);

const roleRules = (rules: readonly BotRoutingRule[] | undefined) =>
  (rules ?? []).filter((rule) => ROLE_IDS.has(rule.task_type.trim().toLowerCase()));

/** The bot's other rules (Cooper's "UI work → deep"), kept as they are. */
export function botExtraRules(rules: readonly BotRoutingRule[] | undefined): BotRoutingRule[] {
  return (rules ?? []).filter((rule) => !ROLE_IDS.has(rule.task_type.trim().toLowerCase()));
}

/**
 * A bot follows the account's setup unless it has its own: no rows at all,
 * rows marked as the account's, or the rows every bot got before (Opus, Opus,
 * Fable — nobody picked those).
 */
export function botFollowsAccount(rules: readonly BotRoutingRule[] | undefined): boolean {
  const rows = roleRules(rules);
  if (rows.length === 0) return true;
  if (rows.every((rule) => rule.note === FOLLOWS_ACCOUNT_NOTE)) return true;
  const modelOf = (id: AiRole) =>
    routingModelOf(rows.find((rule) => rule.task_type.trim().toLowerCase() === id)?.model);
  return (
    rows.every((rule) => !rule.note && !rule.source_id) &&
    modelOf("chat") === "opus" &&
    modelOf("work") === "opus" &&
    modelOf("hard") === "fable"
  );
}

const HARNESS_FAMILY: Readonly<Record<BotHarnessKind, AiFamily>> = {
  claude: "claude",
  codex: "chatgpt",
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
    if (role !== "chat" && rule.executor === "native_harness") {
      const family = HARNESS_FAMILY[ruleHarness(rule)];
      const plan =
        plans.find((item) => rule.source_id && item.sourceId === rule.source_id) ??
        plans.find((item) => item.family === family && usable(item)) ??
        plans.find((item) => item.family === family);
      if (plan) return planSlot(role, plan, known(plan.models), false);
    }
    return unoSlot(role, known(UNO_AI_MODELS), false);
  };
  return { chat: slot("chat"), work: slot("work"), hard: slot("hard") };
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
      ? `${AI_FAMILY_NAME[family]}${signIn?.email ? ` (${signIn.email})` : ""}`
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
}

/**
 * The same groups for a thread: each sign-in where the thread runs, named by
 * its plan and account (`Claude (misha@…)`), Uno AI by its name. An agent
 * that is off or not installed isn't offered; one not signed in is shown
 * greyed with why. Sonnet never.
 */
export function threadModelGroups(agents: readonly ThreadAgent[]): readonly ModelGroup[] {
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
              ? `${AI_FAMILY_NAME[family]}${agent.email ? ` (${agent.email})` : ""}`
              : agent.displayName,
        unavailable: ready ? null : "Sign in needed",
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
export function threadPickLine(groups: readonly ModelGroup[], pick: AiPick | null): string | null {
  if (!pick) return null;
  const group = groups.find((item) => item.source === pick.source);
  const model = group?.models.find((item) => item.id === pick.model);
  return group && model ? `${model.label} · ${group.label}` : null;
}
