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
}

/** A bot's rules → the three rows (stored or default) + the rules kept for Advanced. */
export function parseBotRouting(rules: readonly BotRoutingRule[] | undefined): ParsedRouting {
  const choice: Record<RoutingRowId, RoutingModelId> = { ...DEFAULT_ROUTING };
  const stored = new Set<RoutingRowId>();
  const extras: BotRoutingRule[] = [];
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
  }
  return { choice, stored, extras };
}

/** Where a model runs for this account: a personal plan first, else Uno AI. */
export function routingSourceOf(model: RoutingModelId, plans: AiPlans): RoutingSource {
  if (model === "neon") return "gemini_plan";
  return plans.claude ? "claude_plan" : "uno";
}

export const ROUTING_SOURCE_LABEL: Readonly<Record<RoutingSource, string>> = {
  claude_plan: "your Claude plan, then Uno AI",
  gemini_plan: "your Gemini plan",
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

/** One row as the rule the bot service matches. */
export function routingRuleFor(
  rowId: RoutingRowId,
  model: RoutingModelId,
  plans: AiPlans,
): BotRoutingRule {
  const row = ROUTING_ROWS.find((item) => item.id === rowId)!;
  const picked = ROUTING_MODELS[model];
  return {
    task_type: rowId,
    tier: row.tier,
    model: picked.model,
    harness: picked.harness,
    executor: executorFor(routingSourceOf(model, plans)),
  };
}

/** The three rows first (they win ties in the service), then every kept rule. */
export function buildRoutingRules(
  choice: RoutingChoice,
  extras: readonly BotRoutingRule[],
  plans: AiPlans,
): BotRoutingRule[] {
  return [
    ...ROUTING_ROWS.map((row) => routingRuleFor(row.id, choice[row.id], plans)),
    ...extras.map(liftSonnet),
  ];
}

/** A new bot's rules: Opus chats and works, Fable takes the hard problems. */
export function defaultRoutingRules(plans: AiPlans): BotRoutingRule[] {
  return buildRoutingRules(DEFAULT_ROUTING, [], plans);
}

const WHERE_WORK_RUNS: Readonly<Record<RoutingSource, string>> = {
  claude_plan: " on your Claude plan",
  gemini_plan: " on your Gemini plan",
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
