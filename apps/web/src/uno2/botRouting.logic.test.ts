import { describe, expect, it } from "vitest";

import {
  aiPlansFromSources,
  BOT_OWN_AI_CONNECTION,
  botWorkCaption,
  buildRoutingRules,
  DEFAULT_ROUTING,
  defaultRoutingRules,
  FABLE_MODEL_ID,
  liftSonnet,
  NEON_MODEL_ID,
  NO_AI_PLANS,
  OPUS_MODEL_ID,
  parseBotRouting,
  routingModelOf,
  routingOptions,
  describeExtraRule,
  routingRowSourceOf,
  routingSourceOf,
  routingSummary,
  ruleHarness,
  withBotConnection,
} from "./botRouting.logic";
import type { AISource, BotRoutingRule } from "./types";

const CLAUDE_PLAN = { claude: true, gemini: false } as const;
const BOTH_PLANS = { claude: true, gemini: true } as const;

const source = (
  provider: AISource["provider"],
  kind: AISource["kind"],
  extra: Partial<Pick<AISource, "enabled" | "status">> = {},
) => ({ provider, kind, enabled: true, status: "ready" as const, ...extra });

// Cooper's rules before the new screen (fluidBotsDemoSeed / migrate-misha-bots).
const COOPER_RULES: BotRoutingRule[] = [
  { task_type: "UI work", tier: "deep", note: "Careful, high effort" },
  { task_type: "Small fixes", tier: "coder", model: "gpt-6-luna" },
  { task_type: "Reading code, summaries", tier: "voice", model: "claude-sonnet-4.5" },
];

describe("aiPlansFromSources", () => {
  it("counts sign-ins and AI hosts as plans, never bare API keys or switched-off sources", () => {
    expect(aiPlansFromSources([])).toEqual(NO_AI_PLANS);
    expect(aiPlansFromSources([source("anthropic", "harness_host")])).toEqual(CLAUDE_PLAN);
    expect(aiPlansFromSources([source("anthropic", "oauth_gateway")]).claude).toBe(true);
    expect(aiPlansFromSources([source("anthropic", "api_key")]).claude).toBe(false);
    expect(
      aiPlansFromSources([source("anthropic", "harness_host", { enabled: false })]).claude,
    ).toBe(false);
    expect(
      aiPlansFromSources([source("gemini", "oauth_gateway", { status: "disabled" })]).gemini,
    ).toBe(false);
    expect(aiPlansFromSources([source("gemini", "oauth_gateway")]).gemini).toBe(true);
    expect(aiPlansFromSources([source("uno", "api_key")])).toEqual(NO_AI_PLANS);
  });
});

describe("routingModelOf", () => {
  it("reads the model family and raises Sonnet to Opus", () => {
    expect(routingModelOf("claude-opus-5-5")).toBe("opus");
    expect(routingModelOf("anthropic/claude-opus-5.5")).toBe("opus");
    expect(routingModelOf("claude-sonnet-4.5")).toBe("opus");
    expect(routingModelOf("claude-fable-5-2")).toBe("fable");
    expect(routingModelOf(NEON_MODEL_ID)).toBe("neon");
    expect(routingModelOf("gemini-3-flash")).toBe("neon");
    expect(routingModelOf("gpt-6-luna")).toBeNull();
    expect(routingModelOf(undefined)).toBeNull();
    expect(routingModelOf("  ")).toBeNull();
  });
});

describe("parseBotRouting", () => {
  it("shows defaults for a bot with no rules", () => {
    const parsed = parseBotRouting(undefined);
    expect(parsed.choice).toEqual(DEFAULT_ROUTING);
    expect(parsed.stored.size).toBe(0);
    expect(parsed.extras).toEqual([]);
  });

  it("keeps a bot's old rules for Advanced, in order, and still shows the three defaults", () => {
    const parsed = parseBotRouting(COOPER_RULES);
    expect(parsed.choice).toEqual(DEFAULT_ROUTING);
    expect(parsed.extras.map((rule) => rule.task_type)).toEqual([
      "UI work",
      "Small fixes",
      "Reading code, summaries",
    ]);
    // Notes and other models survive untouched.
    expect(parsed.extras[0]).toEqual(COOPER_RULES[0]);
    expect(parsed.extras[1]).toEqual(COOPER_RULES[1]);
  });

  it("raises Sonnet to Opus in kept rules and in the rows", () => {
    const parsed = parseBotRouting([
      ...COOPER_RULES,
      { task_type: "work", tier: "coder", model: "claude-sonnet-4.5" },
    ]);
    expect(parsed.extras[2]?.model).toBe(OPUS_MODEL_ID);
    expect(parsed.choice.work).toBe("opus");
    expect(
      JSON.stringify(buildRoutingRules(parsed.choice, parsed.extras, NO_AI_PLANS)),
    ).not.toMatch(/sonnet/i);
  });

  it("reads the three rows by task_type (any case), the first of a row wins", () => {
    const parsed = parseBotRouting([
      { task_type: "Chat", tier: "voice", model: NEON_MODEL_ID },
      { task_type: "work", tier: "coder", model: FABLE_MODEL_ID },
      { task_type: "hard", tier: "deep", model: OPUS_MODEL_ID },
      { task_type: "hard", tier: "deep", model: FABLE_MODEL_ID },
    ]);
    expect(parsed.choice).toEqual({ chat: "neon", work: "fable", hard: "opus" });
    expect([...parsed.stored].toSorted()).toEqual(["chat", "hard", "work"]);
    expect(parsed.extras).toEqual([]);
  });

  it("falls back to the row's default for a model the row doesn't offer", () => {
    const parsed = parseBotRouting([
      { task_type: "chat", tier: "voice", model: FABLE_MODEL_ID },
      { task_type: "hard", tier: "deep", model: "gpt-6-luna" },
      { task_type: "work", tier: "coder" },
    ]);
    expect(parsed.choice).toEqual(DEFAULT_ROUTING);
  });
});

describe("buildRoutingRules", () => {
  it("writes the three rows first, then every kept rule unchanged", () => {
    const parsed = parseBotRouting(COOPER_RULES);
    const rules = buildRoutingRules(
      { ...parsed.choice, work: "fable" },
      parsed.extras,
      CLAUDE_PLAN,
    );
    expect(rules.map((rule) => rule.task_type)).toEqual([
      "chat",
      "work",
      "hard",
      "UI work",
      "Small fixes",
      "Reading code, summaries",
    ]);
    expect(rules[1]).toEqual({
      task_type: "work",
      tier: "coder",
      model: FABLE_MODEL_ID,
      harness: "claude",
      executor: "native_harness",
    });
    expect(rules[3]).toEqual(COOPER_RULES[0]);
    expect(rules[4]).toEqual(COOPER_RULES[1]);
    expect(rules[5]?.model).toBe(OPUS_MODEL_ID);
  });

  it("round-trips: what is saved reads back as the same rows and kept rules", () => {
    const first = parseBotRouting(COOPER_RULES);
    const saved = buildRoutingRules(
      { chat: "opus", work: "opus", hard: "opus" },
      first.extras,
      CLAUDE_PLAN,
    );
    const again = parseBotRouting(saved);
    expect(again.choice).toEqual({ chat: "opus", work: "opus", hard: "opus" });
    expect(again.extras).toEqual(first.extras);
    expect(buildRoutingRules(again.choice, again.extras, CLAUDE_PLAN)).toEqual(saved);
  });

  it("runs on the personal plan's own tool, else in Uno's cloud", () => {
    const withPlan = defaultRoutingRules(CLAUDE_PLAN);
    expect(withPlan.map((rule) => rule.executor)).toEqual([
      "native_harness",
      "native_harness",
      "native_harness",
    ]);
    const without = defaultRoutingRules(NO_AI_PLANS);
    expect(without.map((rule) => rule.executor)).toEqual(["spark", "spark", "spark"]);
    expect(without.map((rule) => [rule.task_type, rule.tier, rule.model, rule.harness])).toEqual([
      ["chat", "voice", OPUS_MODEL_ID, "claude"],
      ["work", "coder", OPUS_MODEL_ID, "claude"],
      ["hard", "deep", FABLE_MODEL_ID, "claude"],
    ]);
    const neon = buildRoutingRules({ ...DEFAULT_ROUTING, work: "neon" }, [], BOTH_PLANS);
    expect(neon[1]).toMatchObject({
      model: NEON_MODEL_ID,
      harness: "gemini",
      executor: "native_harness",
    });
  });

  it("never writes Sonnet into defaults", () => {
    expect(JSON.stringify(defaultRoutingRules(NO_AI_PLANS))).not.toMatch(/sonnet/i);
  });
});

describe("options, sources and the summary", () => {
  it("offers Neon only with a Gemini plan, or when it is already picked", () => {
    expect(routingOptions("chat", CLAUDE_PLAN)).toEqual(["opus"]);
    expect(routingOptions("chat", BOTH_PLANS)).toEqual(["opus", "neon"]);
    expect(routingOptions("work", NO_AI_PLANS)).toEqual(["opus", "fable"]);
    expect(routingOptions("work", BOTH_PLANS)).toEqual(["opus", "fable", "neon"]);
    expect(routingOptions("work", NO_AI_PLANS, "neon")).toEqual(["opus", "fable", "neon"]);
    expect(routingOptions("hard", BOTH_PLANS)).toEqual(["fable", "opus"]);
  });

  it("says where a model runs from the account's AI", () => {
    expect(routingSourceOf("opus", CLAUDE_PLAN)).toBe("claude_plan");
    expect(routingSourceOf("fable", NO_AI_PLANS)).toBe("uno");
    expect(routingSourceOf("neon", BOTH_PLANS)).toBe("gemini_plan");
  });

  it("says Chatting runs on Uno AI even with a personal plan (the bot service's Voice goes through the Uno AI router)", () => {
    expect(routingRowSourceOf("chat", "opus", CLAUDE_PLAN)).toBe("uno");
    expect(routingRowSourceOf("chat", "neon", BOTH_PLANS)).toBe("uno");
    expect(routingRowSourceOf("work", "opus", CLAUDE_PLAN)).toBe("claude_plan");
    expect(routingRowSourceOf("hard", "fable", NO_AI_PLANS)).toBe("uno");
    expect(routingRowSourceOf("work", "neon", BOTH_PLANS)).toBe("gemini_plan");
  });

  it("sums the rows up in one sentence", () => {
    expect(routingSummary(DEFAULT_ROUTING, CLAUDE_PLAN)).toBe(
      "Chats on Opus, hands work to Opus on your Claude plan, hard problems go to Fable.",
    );
    expect(routingSummary(DEFAULT_ROUTING, NO_AI_PLANS)).toBe(
      "Chats on Opus, hands work to Opus on Uno AI, hard problems go to Fable.",
    );
    expect(routingSummary({ chat: "neon", work: "neon", hard: "opus" }, BOTH_PLANS)).toBe(
      "Chats on Neon, hands work to Neon on your Antigravity plan, hard problems go to Opus.",
    );
  });

  it("leaves a rule without Sonnet as it is", () => {
    const rule: BotRoutingRule = { task_type: "UI work", tier: "deep" };
    expect(liftSonnet(rule)).toBe(rule);
  });
});

describe("extra rules in Advanced", () => {
  const label = (model: string | undefined) =>
    model?.includes("opus") ? "Opus 5.5" : model?.includes("gpt") ? "GPT-6 Luna" : null;

  it("says where matching tasks go, in plain words", () => {
    expect(describeExtraRule({ model: "claude-opus-5-5", tier: "coder" }, label)).toEqual({
      line: "Runs on Opus 5.5",
      outsideChoices: false,
    });
    expect(describeExtraRule({ tier: "voice" }, label)).toEqual({
      line: "Quick reply in the chat",
      outsideChoices: false,
    });
  });

  it("keeps a model outside Opus / Fable / Neon as it is, flagged", () => {
    expect(describeExtraRule({ model: "gpt-6-luna", tier: "coder" }, label)).toEqual({
      line: "Runs on GPT-6 Luna",
      outsideChoices: true,
    });
    expect(describeExtraRule({ model: "mystery-1", tier: "coder" }, label)).toEqual({
      line: "Runs on mystery-1",
      outsideChoices: true,
    });
  });
});

describe("a bot's own AI connection (one per bot, all three rows)", () => {
  it("is put on every rule of its harness, and back to the default drops it", () => {
    const rules = buildRoutingRules({ ...DEFAULT_ROUTING, work: "neon" }, COOPER_RULES, BOTH_PLANS);
    const own = withBotConnection(rules, "claude", "claude_work", BOTH_PLANS);
    expect(own.map((rule) => [rule.task_type, rule.connection ?? null])).toEqual([
      ["chat", "claude_work"],
      ["work", null], // Neon runs on Gemini
      ["hard", "claude_work"],
      ["UI work", "claude_work"],
      ["Small fixes", null], // GPT runs on Codex
      ["Reading code, summaries", "claude_work"],
    ]);
    const back = withBotConnection(own, "claude", null, BOTH_PLANS);
    expect(back.some((rule) => "connection" in rule)).toBe(false);
  });

  it("a bot without rules gets the default rows to carry it", () => {
    const rules = withBotConnection(undefined, "claude", "claude_work", CLAUDE_PLAN);
    expect(rules.map((rule) => [rule.task_type, rule.connection])).toEqual([
      ["chat", "claude_work"],
      ["work", "claude_work"],
      ["hard", "claude_work"],
    ]);
  });

  it("survives a model change in How it works", () => {
    const own = withBotConnection(
      defaultRoutingRules(CLAUDE_PLAN),
      "claude",
      "claude_work",
      CLAUDE_PLAN,
    );
    const parsed = parseBotRouting(own);
    expect(parsed.connections).toEqual({ claude: "claude_work" });
    const changed = buildRoutingRules(
      { ...parsed.choice, hard: "opus" },
      parsed.extras,
      CLAUDE_PLAN,
      parsed.connections,
    );
    expect(changed.every((rule) => rule.connection === "claude_work")).toBe(true);
    // Old callers that don't pass connections build exactly what they used to.
    expect(buildRoutingRules(parsed.choice, parsed.extras, CLAUDE_PLAN)).toEqual(
      defaultRoutingRules(CLAUDE_PLAN),
    );
  });

  it("reads a rule's harness the way the bot service does", () => {
    expect(ruleHarness({})).toBe("claude");
    expect(ruleHarness({ model: "gpt-6-luna" })).toBe("codex");
    expect(ruleHarness({ model: "gemini-2.5-pro" })).toBe("gemini");
    expect(ruleHarness({ model: "claude-opus-5-5" })).toBe("claude");
    expect(ruleHarness({ model: "something-else" })).toBe("claude");
    expect(ruleHarness({ model: "gemini-4-neon-high" })).toBe("gemini");
    expect(ruleHarness({ harness: "antigravity", model: NEON_MODEL_ID })).toBe("gemini");
    expect(ruleHarness({ harness: "gemini", model: NEON_MODEL_ID })).toBe("gemini");
  });
});

describe("botWorkCaption (Home's quiet line)", () => {
  it("names the model doing the work and where it runs", () => {
    expect(botWorkCaption(undefined, CLAUDE_PLAN)).toBe("Opus 5.5 · Claude plan");
    expect(botWorkCaption(undefined, NO_AI_PLANS)).toBe("Opus 5.5 · Uno AI");
    const fable = buildRoutingRules({ ...DEFAULT_ROUTING, work: "fable" }, [], CLAUDE_PLAN);
    expect(botWorkCaption(fable, NO_AI_PLANS)).toBe("Fable 5.2 · Uno AI");
    const neon = buildRoutingRules({ ...DEFAULT_ROUTING, work: "neon" }, [], BOTH_PLANS);
    expect(botWorkCaption(neon, BOTH_PLANS)).toBe("Neon · Antigravity plan");
  });

  it("never says Sonnet: an old Sonnet rule reads as Opus", () => {
    const rules: BotRoutingRule[] = [
      { task_type: "work", tier: "coder", model: "claude-sonnet-4.5" },
    ];
    expect(botWorkCaption(rules, CLAUDE_PLAN)).not.toMatch(/sonnet/i);
  });
});

describe("a bot's own AI plan pick", () => {
  it("stays off until the computer's bridge honours `connection` (one switch)", () => {
    expect(BOT_OWN_AI_CONNECTION).toBe(false);
  });
});
