/**
 * "How it works" of a bot (Misha 14.12): three rows a person picks a model
 * for — Chatting, Doing the work, Hard problems — and the bot service's
 * `routing_rules` they are stored as (`task_type` `chat` / `work` / `hard`).
 *
 * Where each model runs is not a choice here: it follows from the AI the
 * account has connected (a personal Claude or Gemini plan, else Uno AI) and
 * decides the rule's `executor` (`native_harness` on a personal plan, else
 * `spark`). Every other rule a bot already had (Cooper's "UI work → deep") is
 * kept as it is and shown in Advanced; Sonnet anywhere is raised to Opus.
 *
 * Pure: no React, no I/O.
 *
 * @module uno2/botRouting.logic
 */
import type {
  AISource,
  BotHarnessKind,
  BotRoutingRule,
  BotRoutingTier,
  BotTaskExecutor,
} from "./types";

export type RoutingRowId = "chat" | "work" | "hard";

export type RoutingModelId = "opus" | "fable" | "neon";

export type RoutingSource = "claude_plan" | "gemini_plan" | "uno";

/**
 * Neon has no model id in the bot service yet; the rule names the Gemini
 * harness explicitly, so the id only has to be one place to change.
 */
export const NEON_MODEL_ID = "gemini-4-neon";

export const OPUS_MODEL_ID = "claude-opus-5-5";

export const FABLE_MODEL_ID = "claude-fable-5-2";

/**
 * The one switch for "which AI plan this bot uses on its computer"
 * (`routing_rules[].connection`). Off: a bot's task on a computer goes
 * through the console's gateway and `uno-harness-bridge` there, which takes
 * only the plan kind (claude / codex / gemini) and knows nothing about Uno
 * Work's AI connections or their exits — so the pick would change nothing,
 * and a bot goes online the way its computer does (in Uno cloud — through
 * Uno). Turn on once the bridge honours `connection`; the code and tests
 * stay.
 */
export const BOT_OWN_AI_CONNECTION = false;

export interface RoutingModel {
  readonly id: RoutingModelId;
  /** In the picker: `Opus 5.5`. */
  readonly label: string;
  /** In the one-line summary: `Opus`. */
  readonly short: string;
  readonly model: string;
  readonly harness: BotHarnessKind;
}

export const ROUTING_MODELS: Readonly<Record<RoutingModelId, RoutingModel>> = {
  opus: { id: "opus", label: "Opus 5.5", short: "Opus", model: OPUS_MODEL_ID, harness: "claude" },
  fable: {
    id: "fable",
    label: "Fable 5.2",
    short: "Fable",
    model: FABLE_MODEL_ID,
    harness: "claude",
  },
  neon: { id: "neon", label: "Neon", short: "Neon", model: NEON_MODEL_ID, harness: "gemini" },
};

export interface RoutingRow {
  readonly id: RoutingRowId;
  readonly label: string;
  readonly tier: BotRoutingTier;
  readonly defaultModel: RoutingModelId;
  /** Every model the row may take, before Neon's "only with a Gemini plan". */
  readonly options: readonly RoutingModelId[];
}

export const ROUTING_ROWS: readonly RoutingRow[] = [
  { id: "chat", label: "Chatting", tier: "voice", defaultModel: "opus", options: ["opus", "neon"] },
  {
    id: "work",
    label: "Doing the work",
    tier: "coder",
    defaultModel: "opus",
    options: ["opus", "fable", "neon"],
  },
  {
    id: "hard",
    label: "Hard problems",
    tier: "deep",
    defaultModel: "fable",
    options: ["fable", "opus"],
  },
];

export type RoutingChoice = Readonly<Record<RoutingRowId, RoutingModelId>>;

export const DEFAULT_ROUTING: RoutingChoice = { chat: "opus", work: "opus", hard: "fable" };

/** Which personal AI plans the account has connected. */
export interface AiPlans {
  readonly claude: boolean;
  readonly gemini: boolean;
}

export const NO_AI_PLANS: AiPlans = { claude: false, gemini: false };

const isPersonalPlan = (source: Pick<AISource, "kind" | "enabled" | "status">) =>
  source.enabled && source.kind !== "api_key" && source.status !== "disabled";

/** A plan counts when it is on and is a sign-in or an AI host, not a bare API key. */
export function aiPlansFromSources(
  sources: readonly Pick<AISource, "provider" | "kind" | "enabled" | "status">[],
): AiPlans {
  return {
    claude: sources.some((source) => source.provider === "anthropic" && isPersonalPlan(source)),
    gemini: sources.some((source) => source.provider === "gemini" && isPersonalPlan(source)),
  };
}

/** `claude-opus-5-5` → opus, `claude-sonnet-4.5` → opus, `gemini-…` → neon; else null. */
export function routingModelOf(model: string | undefined): RoutingModelId | null {
  const m = model?.trim().toLowerCase() ?? "";
  if (!m) return null;
  if (m.includes("fable")) return "fable";
  if (m.includes("neon") || m.includes("gemini")) return "neon";
  if (m.includes("opus") || m.includes("sonnet")) return "opus";
  return null;
}

const ANTIGRAVITY_MODEL = /gemini|antigravity|carbon|hydrogen|orchestrator|\bneon\b/;
const CLAUDE_MODEL = /^claude|opus|fable|sonnet|haiku/;
const CODEX_MODEL = /^(?:gpt|o3|o4|codex)|codex/;

/**
 * The harness a rule runs on in the bot service — its own, else what its
 * model implies, else Claude (`nativeHarness.ts` `inferHarnessFromModel`).
 */
export function ruleHarness(rule: Pick<BotRoutingRule, "harness" | "model">): BotHarnessKind {
  if (rule.harness === "antigravity") return "gemini";
  if (rule.harness) return rule.harness;
  const m = rule.model?.trim().toLowerCase() ?? "";
  if (!m) return "claude";
  if (ANTIGRAVITY_MODEL.test(m)) return "gemini";
  if (CLAUDE_MODEL.test(m)) return "claude";
  if (CODEX_MODEL.test(m)) return "codex";
  return "claude";
}

const SONNET = /sonnet/i;

/** Sonnet is never used: a rule that names it runs on Opus. */
export function liftSonnet(rule: BotRoutingRule): BotRoutingRule {
  return rule.model && SONNET.test(rule.model) ? { ...rule, model: OPUS_MODEL_ID } : rule;
}

const canonicalId = (taskType: string): RoutingRowId | null => {
  const id = taskType.trim().toLowerCase();
  return id === "chat" || id === "work" || id === "hard" ? id : null;
};

export interface ParsedRouting {
  readonly choice: RoutingChoice;
  /** The rows the bot had stored (the rest show their defaults). */
  readonly stored: ReadonlySet<RoutingRowId>;
  /** Every other rule, in its order, Sonnet raised to Opus. */
  readonly extras: readonly BotRoutingRule[];
  /** The bot's own AI connection per harness, as the three rows carry it. */
  readonly connections: BotConnections;
}

/** A bot's AI connection on its computer, per harness (none — the default one there). */
export type BotConnections = Readonly<Partial<Record<BotHarnessKind, string>>>;

/** A bot's rules → the three rows (stored or default) + the rules kept for Advanced. */
export function parseBotRouting(rules: readonly BotRoutingRule[] | undefined): ParsedRouting {
  const choice: Record<RoutingRowId, RoutingModelId> = { ...DEFAULT_ROUTING };
  const stored = new Set<RoutingRowId>();
  const extras: BotRoutingRule[] = [];
  const connections: Partial<Record<BotHarnessKind, string>> = {};
  for (const rule of rules ?? []) {
    const id = canonicalId(rule.task_type ?? "");
    if (id === null) {
      extras.push(liftSonnet(rule));
      continue;
    }
    // The first rule of a row wins; a repeat of it can't be shown or kept apart.
    if (stored.has(id)) continue;
    stored.add(id);
    const row = ROUTING_ROWS.find((item) => item.id === id)!;
    const picked = routingModelOf(rule.model);
    choice[id] = picked !== null && row.options.includes(picked) ? picked : row.defaultModel;
    const harness = rule.harness ?? ROUTING_MODELS[choice[id]].harness;
    if (rule.connection && connections[harness] === undefined) {
      connections[harness] = rule.connection;
    }
  }
  // A bot with only older rules still says which connection it uses.
  for (const rule of extras) {
    const harness = ruleHarness(rule);
    if (rule.connection && connections[harness] === undefined) {
      connections[harness] = rule.connection;
    }
  }
  return { choice, stored, extras, connections };
}

/** Where a model runs for this account: a personal plan first, else Uno AI. */
export function routingSourceOf(model: RoutingModelId, plans: AiPlans): RoutingSource {
  if (model === "neon") return "gemini_plan";
  return plans.claude ? "claude_plan" : "uno";
}

/**
 * What a row's small print says. Chatting always goes through Uno AI: the bot
 * service sends the conversation to the Uno AI router with the picked model
 * (`voice.ts` → `ai.chat({ role: "voice", model_override })`), never through
 * a personal sign-in. Doing the work and Hard problems run on the personal
 * plan's harness when there is one, and on Uno AI when it can't
 * (`nativeHarness.ts` falls back to `spark`) — hence "then Uno AI".
 */
export function routingRowSourceOf(
  rowId: RoutingRowId,
  model: RoutingModelId,
  plans: AiPlans,
): RoutingSource {
  return rowId === "chat" ? "uno" : routingSourceOf(model, plans);
}

export const ROUTING_SOURCE_LABEL: Readonly<Record<RoutingSource, string>> = {
  claude_plan: "your Claude plan, then Uno AI",
  gemini_plan: "your Antigravity plan",
  uno: "Uno AI",
};

/** The models a row offers now: Neon only with a Gemini plan (or when it is already picked). */
export function routingOptions(
  rowId: RoutingRowId,
  plans: AiPlans,
  current?: RoutingModelId,
): readonly RoutingModelId[] {
  const row = ROUTING_ROWS.find((item) => item.id === rowId)!;
  return row.options.filter((id) => id !== "neon" || plans.gemini || current === "neon");
}

const executorFor = (source: RoutingSource): BotTaskExecutor =>
  source === "uno" ? "spark" : "native_harness";

/** One row as the rule the bot service matches (on the bot's own connection for its harness). */
export function routingRuleFor(
  rowId: RoutingRowId,
  model: RoutingModelId,
  plans: AiPlans,
  connections: BotConnections = {},
): BotRoutingRule {
  const row = ROUTING_ROWS.find((item) => item.id === rowId)!;
  const picked = ROUTING_MODELS[model];
  const connection = connections[picked.harness];
  return {
    task_type: rowId,
    tier: row.tier,
    model: picked.model,
    harness: picked.harness,
    executor: executorFor(routingSourceOf(model, plans)),
    ...(connection ? { connection } : {}),
  };
}

/**
 * The three rows first (they win ties in the service), then every kept rule.
 * `connections` — pass `parsed.connections` so a model change keeps the bot's
 * own AI connection.
 */
export function buildRoutingRules(
  choice: RoutingChoice,
  extras: readonly BotRoutingRule[],
  plans: AiPlans,
  connections: BotConnections = {},
): BotRoutingRule[] {
  return [
    ...ROUTING_ROWS.map((row) => routingRuleFor(row.id, choice[row.id], plans, connections)),
    ...extras.map(liftSonnet),
  ];
}

/** A new bot's rules: Opus chats and works, Fable takes the hard problems. */
export function defaultRoutingRules(plans: AiPlans): BotRoutingRule[] {
  return buildRoutingRules(DEFAULT_ROUTING, [], plans);
}

/**
 * Put a bot on its own AI connection for one harness (null — back to the
 * default one on its computer): every rule on that harness gets it, so the
 * three rows and any older rule agree. A bot without rules gets the three
 * default rows to carry it.
 */
export function withBotConnection(
  rules: readonly BotRoutingRule[] | undefined,
  harness: BotHarnessKind,
  connection: string | null,
  plans: AiPlans,
): BotRoutingRule[] {
  const base = rules && rules.length > 0 ? rules : defaultRoutingRules(plans);
  return base.map((rule) => {
    if (ruleHarness(rule) !== harness) return rule;
    const { connection: _drop, ...rest } = rule;
    return connection ? { ...rest, connection } : rest;
  });
}

const WHERE_WORK_RUNS: Readonly<Record<RoutingSource, string>> = {
  claude_plan: " on your Claude plan",
  gemini_plan: " on your Antigravity plan",
  uno: " on Uno AI",
};

/** "Chats on Opus, hands work to Opus on your Claude plan, hard problems go to Fable." */
export function routingSummary(choice: RoutingChoice, plans: AiPlans): string {
  const work = WHERE_WORK_RUNS[routingSourceOf(choice.work, plans)];
  return (
    `Chats on ${ROUTING_MODELS[choice.chat].short}, ` +
    `hands work to ${ROUTING_MODELS[choice.work].short}${work}, ` +
    `hard problems go to ${ROUTING_MODELS[choice.hard].short}.`
  );
}

/** The source in two words, for a caption: "Claude plan", "Antigravity plan", "Uno AI". */
export const ROUTING_SOURCE_SHORT: Readonly<Record<RoutingSource, string>> = {
  claude_plan: "Claude plan",
  gemini_plan: "Antigravity plan",
  uno: "Uno AI",
};

/**
 * The quiet caption beside Home's message box (Misha 14.12: "где-нибудь
 * неявно… что это Claude Opus, какая подписка"): the model that does the
 * bot's work and where it runs — "Opus 5.5 · Claude plan". The same row
 * "Doing the work" of the bot's "How it works", where it is changed.
 */
export function botWorkCaption(
  rules: readonly BotRoutingRule[] | undefined,
  plans: AiPlans,
): string {
  const model = parseBotRouting(rules).choice.work;
  return `${ROUTING_MODELS[model].label} · ${ROUTING_SOURCE_SHORT[routingRowSourceOf("work", model, plans)]}`;
}

// ── Extra rules (Advanced) ───────────────────────────────────────────────────

/** Effort in plain words; "" is the service's own choice. */
export const EFFORT_WORDS: Readonly<Record<"" | "low" | "medium" | "high" | "max", string>> = {
  "": "Auto",
  low: "Light",
  medium: "Normal",
  high: "Thorough",
  max: "Maximum",
};

const TIER_WORDS: Readonly<Record<string, string>> = {
  voice: "Quick reply in the chat",
  coder: "Regular work",
  deep: "Careful work",
};

/**
 * How an extra rule reads in Advanced: where it sends matching tasks, in
 * plain words. A model outside Opus / Fable / Neon (an old bot's GPT rule)
 * is shown as it is and flagged, never changed or dropped.
 */
export function describeExtraRule(
  rule: Pick<BotRoutingRule, "model" | "tier">,
  modelLabel: (model: string | undefined) => string | null,
): { readonly line: string; readonly outsideChoices: boolean } {
  const label = modelLabel(rule.model);
  if (label) {
    const outsideChoices = routingModelOf(rule.model) === null;
    return { line: `Runs on ${label}`, outsideChoices };
  }
  if (rule.model?.trim()) return { line: `Runs on ${rule.model.trim()}`, outsideChoices: true };
  return { line: TIER_WORDS[rule.tier] ?? "Regular work", outsideChoices: false };
}
