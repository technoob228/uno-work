import { describe, expect, it, vi } from "vitest";

import {
  autoSetup,
  DEFAULT_ACCOUNT_AI_PREFS,
  FABLE,
  OPUS,
  UNO_SOURCE_KEY,
  withPick,
  type YourAiPlan,
} from "../../aiSetup.logic";
import { createDemoFluidBotsStore } from "../../fluidBotsDemo";
import { applyOnboardingProposal, buildInitialReviewSelections } from "../onboardingApply";
import { buildFallbackOnboardingProposal, createDefaultQuizAnswers } from "../onboardingContract";
import { defaultBotModelPick, withDefaultModelPicks } from "./canonModelDefaults";

const plan = (patch: Partial<YourAiPlan> & Pick<YourAiPlan, "key" | "family">): YourAiPlan => ({
  title: patch.family === "claude" ? "Claude Max 20x" : "ChatGPT Pro",
  account: null,
  email: null,
  state: "ready",
  restingUntil: null,
  place: { kind: "cloud" },
  sourceId: null,
  priority: 0,
  roomPercent: 60,
  windows: [],
  models:
    patch.family === "claude"
      ? [OPUS, FABLE]
      : [
          { id: "gpt-5.5", label: "GPT-5.5" },
          { id: "gpt-5.5-mini", label: "GPT-5.5 mini" },
        ],
  ...patch,
});

const CLAUDE = plan({ key: "src:s-claude", family: "claude", sourceId: "s-claude" });
const CHATGPT = plan({ key: "src:s-gpt", family: "chatgpt", sourceId: "s-gpt", priority: 1 });

describe("a bot's default model on Review", () => {
  it("follows the bot's recommendation when it names one of the person's plans", () => {
    expect(
      defaultBotModelPick(
        { work_source_id: "s-gpt", work_model: "gpt-5.5-mini", work_effort: "high" },
        [CLAUDE, CHATGPT],
      ),
    ).toEqual({ source: "src:s-gpt", model: "gpt-5.5-mini", effort: "high" });
    // A plan found on a computer is named by its key.
    const found = plan({ key: "on:chatgpt:me@x.com", family: "chatgpt" });
    expect(defaultBotModelPick({ work_source_id: "on:chatgpt:me@x.com" }, [found])).toEqual({
      source: "on:chatgpt:me@x.com",
      model: "gpt-5.5",
    });
  });

  it("a model the plan doesn't list: the plan's strongest model, no stray effort", () => {
    expect(
      defaultBotModelPick(
        { work_source_id: "s-claude", work_model: "claude-opus", work_effort: "high" },
        [CLAUDE],
      ),
    ).toEqual({ source: "src:s-claude", model: OPUS.id });
  });

  it("Uno AI only when nothing else is connected", () => {
    // Recommended Uno AI, but the person has ChatGPT: their subscription wins.
    expect(
      defaultBotModelPick({ work_source_id: "uno-ai", work_model: "uno/smart" }, [CHATGPT]),
    ).toEqual({ source: "src:s-gpt", model: "gpt-5.5" });
    expect(defaultBotModelPick({}, [])).toEqual({ source: UNO_SOURCE_KEY, model: OPUS.id });
  });

  it("no usable recommendation: the strongest plan that can take work now", () => {
    expect(defaultBotModelPick({}, [CHATGPT, CLAUDE])).toEqual({
      source: "src:s-claude",
      model: OPUS.id,
    });
    const resting = { ...CLAUDE, state: "resting" as const };
    expect(defaultBotModelPick({ work_source_id: "s-claude" }, [resting, CHATGPT])).toEqual({
      source: "src:s-gpt",
      model: "gpt-5.5",
    });
    expect(
      defaultBotModelPick({}, [CLAUDE, CHATGPT], { mode: "prefer", prefer: "src:s-gpt" }),
    ).toEqual({ source: "src:s-gpt", model: "gpt-5.5" });
  });
});

describe("default picks on the review selections", () => {
  const proposal = buildFallbackOnboardingProposal({
    manifests: [],
    quiz: createDefaultQuizAnswers(),
    connected_ai_sources: [],
    connected_environments: [],
    connected_connectors: ["gmail"],
    existing_bot_ids: [],
  });
  const [main, second] = proposal.bots;

  it("resolves every bot, follows plans as they arrive, never moves a hand pick", () => {
    const initial = buildInitialReviewSelections(proposal);
    expect(initial.bots[main!.temp_id]!.modelPick).toBeNull();

    // Plans still loading: nothing connected yet.
    const early = withDefaultModelPicks(initial, proposal, [], new Set());
    expect(early.bots[main!.temp_id]!.modelPick).toEqual({ source: "uno", model: OPUS.id });

    // The person's Claude plan arrives: the default moves to it, except the hand pick.
    const handPick = { source: "uno", model: FABLE.id };
    const picked = {
      ...early,
      bots: {
        ...early.bots,
        [second!.temp_id]: { ...early.bots[second!.temp_id]!, modelPick: handPick },
      },
    };
    const loaded = withDefaultModelPicks(picked, proposal, [CLAUDE], new Set([second!.temp_id]));
    expect(loaded.bots[main!.temp_id]!.modelPick).toEqual({
      source: "src:s-claude",
      model: OPUS.id,
    });
    expect(loaded.bots[second!.temp_id]!.modelPick).toEqual(handPick);

    // Same plans again: the very same object (no re-render on every tick).
    expect(withDefaultModelPicks(loaded, proposal, [CLAUDE], new Set([second!.temp_id]))).toBe(
      loaded,
    );
  });

  /** The rows Launch writes on the main bot, with every model left on its default. */
  const rowsAfterLaunch = async (plans: readonly YourAiPlan[]) => {
    const demo = createDemoFluidBotsStore();
    for (const seeded of await demo.listBots()) await demo.deleteBot(seeded.id);
    const botsClient = { ...demo, requestEndpoint: vi.fn(async () => ({ ok: true })) as never };
    const createBot = vi.spyOn(botsClient, "createBot");
    await applyOnboardingProposal({
      proposal,
      selections: withDefaultModelPicks(
        buildInitialReviewSelections(proposal),
        proposal,
        plans,
        new Set(),
      ),
      quiz: createDefaultQuizAnswers(),
      deps: {
        botsClient,
        accountAiSetup: autoSetup(plans, DEFAULT_ACCOUNT_AI_PREFS),
        aiPlans: plans,
        completeOnboardingSettings: async () => undefined,
        refreshUi: async () => undefined,
      },
    });
    return createBot.mock.calls.find((call) => call[0]?.name === main!.name)?.[0]?.routing_rules;
  };

  it("talks on the signed-in plan too", async () => {
    const chat = (await rowsAfterLaunch([CLAUDE]))?.find((rule) => rule.task_type === "chat");
    expect(chat).toMatchObject({ executor: "native_harness", source_id: "s-claude" });
  });

  it("a plan signed in only on a computer: talking stays on Default, never pinned to Uno AI", async () => {
    const rows = await rowsAfterLaunch([plan({ key: "on:claude:me@x.com", family: "claude" })]);
    expect(rows?.find((rule) => rule.task_type === "chat")).toBeUndefined();
    expect(rows?.find((rule) => rule.task_type === "work")).toMatchObject({
      executor: "native_harness",
      harness: "claude",
    });
  });

  it("the card shows exactly the model Launch applies", async () => {
    const plans = [CHATGPT];
    const account = autoSetup(plans, DEFAULT_ACCOUNT_AI_PREFS);
    const selections = withDefaultModelPicks(
      buildInitialReviewSelections(proposal),
      proposal,
      plans,
      new Set(),
    );
    const pick = selections.bots[main!.temp_id]!.modelPick!;
    // What the card shows.
    const cardSlot = withPick(account, "work", pick, plans).work;
    expect(cardSlot).toMatchObject({ source: "src:s-gpt", model: { id: "gpt-5.5" } });

    // What Launch writes on the bot.
    const demo = createDemoFluidBotsStore();
    for (const seeded of await demo.listBots()) await demo.deleteBot(seeded.id);
    const botsClient = { ...demo, requestEndpoint: vi.fn(async () => ({ ok: true })) as never };
    const createBot = vi.spyOn(botsClient, "createBot");
    await applyOnboardingProposal({
      proposal,
      selections,
      quiz: createDefaultQuizAnswers(),
      deps: {
        botsClient,
        accountAiSetup: account,
        aiPlans: plans,
        completeOnboardingSettings: async () => undefined,
        refreshUi: async () => undefined,
      },
    });
    const mainCall = createBot.mock.calls.find((call) => call[0]?.name === main!.name);
    const work = mainCall?.[0]?.routing_rules?.find((rule) => rule.task_type === "work");
    expect(work).toMatchObject({
      model: cardSlot.model.id,
      executor: "native_harness",
      source_id: "s-gpt",
    });
  });
});
