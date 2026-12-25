import { describe, expect, it } from "vitest";

import {
  antigravityPlanNumbers,
  autoSetup,
  botDefaultRoles,
  botExtraRules,
  botRulesOnAccount,
  botRulesWithRow,
  botAiFollow,
  botFollowsAccount,
  botRulesFromSetup,
  buildYourAi,
  type ComputerSignIn,
  DEFAULT_ACCOUNT_AI_PREFS,
  familyModels,
  FOLLOWS_ACCOUNT_NOTE,
  modelGroupsForRole,
  planLimitName,
  type PlanNumbers,
  plansInOrder,
  sameRoleRules,
  setupFromBotRules,
  slotLine,
  sourceApiModels,
  summarizeUsage,
  threadModelGroups,
  withPick,
  type YourAiPlan,
} from "./aiSetup.logic";
import type { AISource, BotRoutingRule } from "./types";
import { withoutDefaultNeedsYou } from "./workspaceUiModel";

const NOW = Date.parse("2026-12-14T12:00:00Z");

function source(patch: Partial<AISource> & Pick<AISource, "id" | "label" | "provider">): AISource {
  return {
    kind: "harness_host",
    account_tag: "personal",
    priority: 10,
    enabled: true,
    roles: ["voice", "coder", "deep"],
    default_model: "",
    base_url: "",
    harness_host_box_id: null,
    status: "ready",
    cooldown_until: null,
    last_error: "",
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    ...patch,
  };
}

const cloudSource = (patch: Partial<AISource> & Pick<AISource, "id" | "label" | "provider">) =>
  source({ host_kind: "token_vm", host_state: "ready", ...patch });

function signIn(patch: Partial<ComputerSignIn> & Pick<ComputerSignIn, "driver">): ComputerSignIn {
  return {
    environmentId: "env-work",
    computerName: "uno-work",
    instanceId: patch.driver,
    signedIn: true,
    email: null,
    accountLabel: null,
    models: [],
    ...patch,
  };
}

function numbers(patch: Partial<PlanNumbers> & Pick<PlanNumbers, "id" | "provider">): PlanNumbers {
  return {
    plan: null,
    email: null,
    environmentIds: ["env-work"],
    computerNames: ["uno-work"],
    roomPercent: 60,
    fullUntil: undefined,
    windows: [{ label: "5-hour limit", usedPercent: 40 }],
    ...patch,
  };
}

/** Where `signIn` and `numbers` are: a cloud computer, so bots can use what is there. */
const cloudComputer = {
  id: "env-work",
  name: "uno-work",
  kind: "cloud_vm",
  environmentId: "env-work",
  boxId: 1,
} as const;
const none = {
  sources: [],
  computers: [cloudComputer],
  signIns: [],
  numbers: [],
  nowMs: NOW,
} as const;

describe("Your AI: a sign-in that has ended on a computer", () => {
  const ended = (patch: Partial<ComputerSignIn> = {}) =>
    signIn({
      driver: "antigravity",
      signedIn: false,
      signedOut: true,
      signInEnded: true,
      ...patch,
    });
  // The way the console describes a plan on a cloud computer of the person.
  const saved = source({
    id: "g",
    label: "Antigravity · Personal",
    provider: "gemini",
    harness_host_box_id: 1,
    sterile_mode: true,
    execution_sandbox_mode: "remote_cow",
  });
  const states = (input: Partial<Parameters<typeof buildYourAi>[0]>) =>
    buildYourAi({ ...none, ...input }).plans.map((plan) => [plan.key, plan.state]);

  it("needs a sign-in, whatever the account says of the saved plan", () => {
    expect(states({ sources: [saved], signIns: [signIn({ driver: "antigravity" })] })).toEqual([
      ["src:g", "ready"],
    ]);
    const { plans } = buildYourAi({ ...none, sources: [saved], signIns: [ended()] });
    expect(plans.map((plan) => [plan.key, plan.state])).toEqual([["src:g", "signin"]]);
    expect(plans[0]!.place).toEqual({
      kind: "computer",
      name: "uno-work",
      environmentId: "env-work",
    });
  });

  it("names the computer when the account itself knows that the sign-in has ended", () => {
    const { plans } = buildYourAi({
      ...none,
      sources: [{ ...saved, status: "auth_required" }],
      signIns: [signIn({ driver: "antigravity" })],
    });
    expect(plans.map((plan) => [plan.state, plan.place])).toEqual([
      ["signin", { kind: "computer", name: "uno-work", environmentId: "env-work" }],
    ]);
  });

  it("keeps a plan that isn't saved in the list, once", () => {
    expect(states({ signIns: [ended()] })).toEqual([["on:gemini:env-work", "signin"]]);
    // Never signed in there: there is no plan to speak of.
    expect(states({ signIns: [ended({ signInEnded: false })] })).toEqual([]);
    // A second connection of the same computer works.
    expect(
      states({ signIns: [ended(), signIn({ driver: "antigravity", instanceId: "second" })] }),
    ).toEqual([["on:gemini:env-work", "ready"]]);
  });

  it("says nothing of a paused plan, of another computer and of the cloud session", () => {
    expect(states({ sources: [{ ...saved, enabled: false }], signIns: [ended()] })).toEqual([
      ["src:g", "paused"],
    ]);
    expect(
      states({ sources: [saved], signIns: [ended({ environmentId: "env-mac" })] })[0],
    ).toEqual(["src:g", "ready"]);
    expect(
      states({
        sources: [cloudSource({ id: "c", label: "Antigravity", provider: "gemini" })],
        signIns: [ended()],
      })[0],
    ).toEqual(["src:c", "ready"]);
  });
});

describe("Your AI: everything the person has, each account once", () => {
  it("shows plans already signed in on computers, without a saved record (Misha's empty list)", () => {
    const { plans, keys } = buildYourAi({
      ...none,
      signIns: [
        signIn({ driver: "claudeAgent", email: "misha@getuno.xyz", accountLabel: "Claude Max" }),
        signIn({ driver: "antigravity", email: "misha@gmail.com" }),
        signIn({ driver: "codex", signedIn: false }),
      ],
      numbers: [
        numbers({
          id: "claude:misha@getuno.xyz",
          provider: "claude",
          plan: "Max 20x",
          email: "misha@getuno.xyz",
        }),
      ],
    });
    expect(keys).toEqual([]);
    expect(plans.map((plan) => [plan.title, plan.account, plan.state])).toEqual([
      ["Claude Max 20x", "misha@getuno.xyz", "ready"],
      ["Antigravity", "misha@gmail.com", "ready"],
    ]);
    expect(plans[0]!.place).toEqual({
      kind: "computer",
      name: "uno-work",
      environmentId: "env-work",
    });
    expect(plans[0]!.windows).toHaveLength(1);
  });

  it("a plan signed in only on the person's Mac is never ready for bots", () => {
    const { plans } = buildYourAi({
      ...none,
      computers: [{ ...cloudComputer, name: "MacBook", kind: "mac" }],
      signIns: [
        signIn({ driver: "antigravity", email: "me@example.com", computerName: "MacBook" }),
      ],
    });
    expect(plans.map((plan) => [plan.title, plan.state])).toEqual([["Antigravity", "local"]]);
    // Bots keep to Uno AI, and the picker says why the plan can't be picked.
    const setup = autoSetup(plans, DEFAULT_ACCOUNT_AI_PREFS);
    expect(setup.work.source).toBe("uno");
    expect(
      modelGroupsForRole("work", plans).find((group) => group.source === plans[0]!.key)
        ?.unavailable,
    ).toBe("Only on MacBook");
  });

  it("a plan saved from the person's Mac is that Mac's, not one the bots can use anywhere", () => {
    const { plans } = buildYourAi({
      ...none,
      sources: [
        source({
          id: "agy",
          label: "Antigravity · Personal",
          provider: "gemini",
          account_tag: "personal",
          computer_id: "env-mac",
          harness_host_label: "Mac",
        }),
      ],
      computers: [
        cloudComputer,
        { id: "env-mac", name: "MacBook Air", kind: "mac", environmentId: "env-mac" },
      ],
    });
    expect(plans).toHaveLength(1);
    expect(plans[0]).toMatchObject({
      state: "local",
      sourceId: "agy",
      place: { kind: "computer", name: "MacBook Air" },
    });
    expect(autoSetup(plans, DEFAULT_ACCOUNT_AI_PREFS).work.source).toBe("uno");
  });

  it("the same account on the Mac and in the cloud is one plan the bots can use", () => {
    const signIns = [
      signIn({
        driver: "antigravity",
        email: "me@example.com",
        environmentId: "env-mac",
        computerName: "MacBook",
      }),
      signIn({ driver: "antigravity", email: "me@example.com" }),
    ];
    const { plans } = buildYourAi({
      ...none,
      computers: [
        cloudComputer,
        { id: "env-mac", name: "MacBook", kind: "mac", environmentId: "env-mac" },
      ],
      signIns,
    });
    expect(plans.map((plan) => [plan.title, plan.state])).toEqual([["Antigravity", "ready"]]);
    expect(plans[0]!.place).toMatchObject({ kind: "computer", name: "uno-work" });
  });

  // Misha 22.12: the bots must get the plan that is there for them. A plan saved
  // from the Mac used to hide the very same account signed in on the cloud computer.
  describe("a plan saved from the Mac, next to a sign-in the bots can use", () => {
    const mac = { id: "env-mac", name: "MacBook", kind: "mac", environmentId: "env-mac" } as const;
    const savedFromMac = (patch: Partial<AISource> = {}) =>
      source({
        id: "agy",
        label: "Antigravity · Personal",
        provider: "gemini",
        computer_id: "env-mac",
        harness_host_label: "Mac",
        ...patch,
      });
    const onBoth = numbers({
      id: "antigravity:me@example.com",
      provider: "antigravity",
      email: "me@example.com",
      environmentIds: ["env-mac", "env-work"],
      computerNames: ["MacBook", "uno-work"],
    });
    const rows = (input: Partial<Parameters<typeof buildYourAi>[0]>) => {
      const { plans } = buildYourAi({
        ...none,
        sources: [savedFromMac()],
        computers: [cloudComputer, mac],
        ...input,
      });
      return {
        rows: plans.map((plan) => [
          plan.email ?? null,
          plan.state,
          plan.place.kind === "computer" ? plan.place.name : "cloud",
        ]),
        work: autoSetup(plans, DEFAULT_ACCOUNT_AI_PREFS).work.source,
      };
    };

    it("the same account: one row, the one the bots can use", () => {
      const cloud = signIn({ driver: "antigravity", email: "me@example.com" });
      expect(rows({ signIns: [cloud], numbers: [onBoth] })).toEqual({
        rows: [["me@example.com", "ready", "uno-work"]],
        work: "on:gemini:me@example.com",
      });
      // The Mac says whose its sign-in is only by its own agent: still one account.
      const onMac = signIn({
        driver: "antigravity",
        email: "Me@example.com",
        environmentId: "env-mac",
        computerName: "MacBook",
      });
      expect(rows({ signIns: [onMac, cloud] }).rows).toEqual([
        ["me@example.com", "ready", "uno-work"],
      ]);
    });

    it("the cloud computer's agents are not read yet: its plan limits say the account is there", () => {
      expect(rows({ numbers: [onBoth] })).toEqual({
        rows: [["me@example.com", "ready", "uno-work"]],
        work: "on:gemini:me@example.com",
      });
    });

    it("neither says whose it is: both are listed, the bots get theirs", () => {
      expect(rows({ signIns: [signIn({ driver: "antigravity" })] })).toEqual({
        rows: [
          [null, "local", "MacBook"],
          [null, "ready", "uno-work"],
        ],
        work: "on:gemini:env-work",
      });
    });

    it("another account: both are listed, and the cloud one's email isn't the Mac's", () => {
      const other = signIn({ driver: "antigravity", email: "other@example.com" });
      const limits = numbers({
        id: "antigravity:other@example.com",
        provider: "antigravity",
        email: "other@example.com",
      });
      expect(rows({ signIns: [other], numbers: [limits] }).rows).toEqual([
        [null, "local", "MacBook"],
        ["other@example.com", "ready", "uno-work"],
      ]);
    });

    it("a plan the person paused, or one out of its limit, is not brought back by that", () => {
      const cloud = signIn({ driver: "antigravity", email: "me@example.com" });
      const paused = rows({
        sources: [savedFromMac({ enabled: false, status: "disabled" })],
        signIns: [cloud],
        numbers: [onBoth],
      });
      expect(paused).toEqual({ rows: [["me@example.com", "paused", "MacBook"]], work: "uno" });
      expect(
        rows({
          sources: [savedFromMac({ enabled: false, status: "disabled" })],
          signIns: [signIn({ driver: "antigravity" })],
        }).rows,
      ).toEqual([[null, "paused", "MacBook"]]);
      expect(
        rows({
          sources: [
            savedFromMac({ status: "cooldown", cooldown_until: "2026-12-14T15:00:00Z" }),
          ],
          signIns: [cloud],
          numbers: [onBoth],
        }).rows,
      ).toEqual([["me@example.com", "resting", "MacBook"]]);
    });
  });

  it("lists a plan Home's limits know about even when the computer's agents are not read yet", () => {
    const { plans } = buildYourAi({
      ...none,
      numbers: [
        numbers({ id: "chatgpt:m@x.io", provider: "chatgpt", plan: "Pro", email: "m@x.io" }),
      ],
    });
    expect(plans.map((plan) => plan.title)).toEqual(["ChatGPT Pro"]);
  });

  it("never lists one account twice: a saved plan wins over the same sign-in on its computer", () => {
    const { plans } = buildYourAi({
      ...none,
      sources: [
        source({
          id: "s1",
          label: "Claude · Work Max",
          provider: "anthropic",
          account_tag: "work",
          computer_id: "env-work",
        }),
      ],
      computers: [
        {
          id: "env-work",
          name: "uno-work",
          kind: "cloud_vm",
          environmentId: "env-work",
          boxId: 395,
        },
      ],
      signIns: [signIn({ driver: "claudeAgent", email: "misha@getuno.xyz" })],
      numbers: [
        numbers({ id: "claude:misha@getuno.xyz", provider: "claude", email: "misha@getuno.xyz" }),
      ],
    });
    expect(plans).toHaveLength(1);
    expect(plans[0]).toMatchObject({ title: "Claude Max", account: "work", sourceId: "s1" });
  });

  it("keeps two plans of one kind apart by account, and keys apart from plans", () => {
    const { plans, keys } = buildYourAi({
      ...none,
      sources: [
        cloudSource({
          id: "w",
          label: "Claude · Work Max",
          provider: "anthropic",
          account_tag: "work",
        }),
        cloudSource({
          id: "p",
          label: "Claude · Personal Pro",
          provider: "anthropic",
          account_tag: "personal",
          priority: 20,
        }),
        source({
          id: "k",
          label: "OpenAI · Work",
          provider: "openai",
          kind: "api_key",
          secret_hint: "...k9a2",
        }),
      ],
    });
    expect(plans.map((plan) => `${plan.title} (${plan.account})`)).toEqual([
      "Claude Max (work)",
      "Claude Pro (personal)",
    ]);
    expect(plans.every((plan) => plan.place.kind === "cloud")).toBe(true);
    expect(keys).toEqual([
      {
        key: "src:k",
        sourceId: "k",
        title: "OpenAI · Work",
        hint: "API key ···k9a2",
        state: "ready",
      },
    ]);
  });

  it("says Sign in needed, Starting, Resting and Paused", () => {
    const { plans } = buildYourAi({
      ...none,
      sources: [
        cloudSource({
          id: "a",
          label: "Claude · A",
          provider: "anthropic",
          status: "auth_required",
        }),
        cloudSource({ id: "b", label: "Gemini · B", provider: "gemini", host_state: "starting" }),
        cloudSource({
          id: "c",
          label: "ChatGPT · C",
          provider: "openai",
          status: "cooldown",
          cooldown_until: "2026-12-14T12:30:00Z",
        }),
        cloudSource({ id: "d", label: "Claude · D", provider: "anthropic", enabled: false }),
      ],
    });
    expect(Object.fromEntries(plans.map((plan) => [plan.sourceId, plan.state]))).toEqual({
      a: "signin",
      b: "starting",
      c: "resting",
      d: "paused",
    });
  });
});

function plan(patch: Partial<YourAiPlan> & Pick<YourAiPlan, "key" | "family">): YourAiPlan {
  return {
    title:
      patch.family === "claude"
        ? "Claude Max"
        : patch.family === "chatgpt"
          ? "ChatGPT Pro"
          : "Antigravity",
    account: null,
    state: "ready",
    restingUntil: null,
    place: { kind: "cloud" },
    sourceId: null,
    priority: 10,
    roomPercent: 50,
    windows: [],
    models: familyModels(patch.family),
    ...patch,
  };
}

describe("How Uno uses them: picked by Uno, no setup needed", () => {
  it("with no plan, Uno AI does everything", () => {
    const setup = autoSetup([], DEFAULT_ACCOUNT_AI_PREFS);
    expect(slotLine(setup.chat)).toBe("Opus 5.5 · Uno AI");
    expect(slotLine(setup.work)).toBe("Opus 5.5 · Uno AI");
    expect(slotLine(setup.hard)).toBe("Fable 5.2 · Uno AI");
  });

  it("one plan: it does the work, Uno AI talks", () => {
    const setup = autoSetup(
      [plan({ key: "c", family: "claude", account: "work" })],
      DEFAULT_ACCOUNT_AI_PREFS,
    );
    expect(slotLine(setup.chat)).toBe("Opus 5.5 · Uno AI");
    expect(slotLine(setup.work)).toBe("Opus 5.5 · Claude Max (work)");
    expect(slotLine(setup.hard)).toBe("Fable 5.2 · Claude Max (work)");
  });

  it("best: the strongest plan works; a resting one is skipped until it is back", () => {
    const plans = [
      plan({ key: "g", family: "gemini" }),
      plan({ key: "o", family: "chatgpt", models: [{ id: "gpt-6-astra", label: "GPT-6 Astra" }] }),
      plan({ key: "c", family: "claude" }),
    ];
    expect(autoSetup(plans, DEFAULT_ACCOUNT_AI_PREFS).work.source).toBe("c");
    const resting = plans.map((item) =>
      item.key === "c" ? { ...item, state: "resting" as const } : item,
    );
    const setup = autoSetup(resting, DEFAULT_ACCOUNT_AI_PREFS);
    expect(slotLine(setup.work)).toBe("GPT-6 Astra · ChatGPT Pro");
    expect(slotLine(setup.hard)).toBe("GPT-6 Astra · ChatGPT Pro");
  });

  it("save limits: the plan with the most room goes first", () => {
    const plans = [
      plan({ key: "w", family: "claude", account: "work", roomPercent: 10 }),
      plan({ key: "p", family: "claude", account: "personal", roomPercent: 80, priority: 20 }),
    ];
    expect(autoSetup(plans, { ...DEFAULT_ACCOUNT_AI_PREFS, mode: "best" }).work.source).toBe("w");
    expect(autoSetup(plans, { ...DEFAULT_ACCOUNT_AI_PREFS, mode: "spread" }).work.source).toBe("p");
  });

  it("prefer one: it goes first while it can, then the others", () => {
    const plans = [plan({ key: "c", family: "claude" }), plan({ key: "o", family: "chatgpt" })];
    const prefs = { mode: "prefer" as const, prefer: "o", overrides: {} };
    expect(autoSetup(plans, prefs).work.source).toBe("o");
    expect(plansInOrder(plans, prefs).map((item) => item.key)).toEqual(["o", "c"]);
    const out = plans.map((item) =>
      item.key === "o" ? { ...item, state: "resting" as const } : item,
    );
    expect(autoSetup(out, prefs).work.source).toBe("c");
  });

  it("a row set by hand wins while its plan can take it", () => {
    const plans = [plan({ key: "c", family: "claude" })];
    const prefs = {
      ...DEFAULT_ACCOUNT_AI_PREFS,
      overrides: {
        work: { source: "c", model: "claude-fable-5-2" },
        chat: { source: "uno", model: "gemini-4-neon" },
      },
    };
    const setup = autoSetup(plans, prefs);
    expect(slotLine(setup.work)).toBe("Fable 5.2 · Claude Max");
    expect(setup.work.auto).toBe(false);
    expect(slotLine(setup.chat)).toBe("Neon · Uno AI");
    const resting = autoSetup([{ ...plans[0]!, state: "resting" }], prefs);
    expect(resting.work.source).toBe("uno");
    expect(resting.work.auto).toBe(true);
  });
});

describe("Model groups: where each model comes from", () => {
  const plans = [
    plan({ key: "w", family: "claude", account: "work" }),
    plan({ key: "p", family: "claude", account: "personal", state: "resting" }),
    plan({ key: "g", family: "grok" }),
  ];

  it("talking to you is Uno AI only", () => {
    const groups = modelGroupsForRole("chat", plans);
    expect(groups.map((group) => group.label)).toEqual(["Uno AI"]);
  });

  it("work: each plan by account (why it can't be picked now), then Uno AI; no Grok, no Sonnet", () => {
    const groups = modelGroupsForRole("work", plans);
    expect(groups.map((group) => [group.label, group.unavailable])).toEqual([
      ["Claude Max (work)", null],
      ["Claude Max (personal)", "Resting"],
      ["Uno AI", null],
    ]);
    expect(JSON.stringify(groups)).not.toMatch(/sonnet/i);
  });

  it("a plan shows every model its sign-ins list (recommended first), Sonnet never", () => {
    expect(
      familyModels("chatgpt", [
        { slug: "gpt-5.4-mini", name: "GPT-5.4 mini" },
        { slug: "gpt-6-sol", name: "GPT-6 Sol" },
        { slug: "gpt-6-astra", name: "GPT-6 Astra", isDefault: true },
      ]).map((model) => model.label),
    ).toEqual(["GPT-6 Astra", "GPT-5.4 mini", "GPT-6 Sol"]);
    expect(
      familyModels("claude", [
        { slug: "claude-opus-5-5", name: "Opus 5.5" },
        { slug: "claude-sonnet-5", name: "Sonnet 5" },
        { slug: "claude-carbon-1", name: "Carbon" },
      ]).map((model) => model.label),
    ).toEqual(["Opus 5.5", "Carbon"]);
    expect(familyModels("gemini").map((model) => model.label)).toEqual(["Neon"]);
  });

  it("a thread's agents: by plan and account, signed-in first, no Sonnet", () => {
    const groups = threadModelGroups([
      {
        instanceId: "codex",
        driver: "codex",
        displayName: "Codex",
        enabled: true,
        installed: true,
        signedIn: false,
        email: null,
        models: [{ slug: "gpt-6-astra", name: "GPT-6 Astra" }],
      },
      {
        instanceId: "claudeAgent",
        driver: "claudeAgent",
        displayName: "Claude",
        enabled: true,
        installed: true,
        signedIn: true,
        email: "misha@getuno.xyz",
        models: [
          { slug: "claude-opus-5-5", name: "Opus 5.5" },
          { slug: "claude-sonnet-5", name: "Sonnet 5" },
        ],
      },
      {
        instanceId: "cursor",
        driver: "cursor",
        displayName: "Cursor",
        enabled: false,
        installed: true,
        signedIn: true,
        email: null,
        models: [{ slug: "x", name: "X" }],
      },
    ]);
    expect(
      groups.map((group) => [group.label, group.unavailable, group.models.map((m) => m.label)]),
    ).toEqual([
      ["Claude (misha@getuno.xyz)", null, ["Opus 5.5"]],
      ["ChatGPT", "Sign in needed", ["GPT-6 Astra"]],
    ]);
  });

  it("says which model is on its way while Claude Code updates itself", () => {
    const models = [{ slug: "claude-opus-5-5", name: "Opus 5.5" }];
    const [thread] = threadModelGroups([
      {
        instanceId: "claudeAgent",
        driver: "claudeAgent",
        displayName: "Claude",
        enabled: true,
        installed: true,
        signedIn: true,
        email: null,
        models,
        updatingForModel: "Opus 5.6",
      },
    ]);
    expect(thread!.note).toBe("Updating for Opus 5.6");

    const notesFor = (updatingForModel: string | null, listed: typeof models) =>
      modelGroupsForRole(
        "work",
        buildYourAi({
          ...none,
          signIns: [signIn({ driver: "claudeAgent", models: listed, updatingForModel })],
        }).plans,
      )[0]!.note;
    expect(notesFor("Opus 5.6", models)).toBe("Updating for Opus 5.6");
    expect(notesFor(null, models)).toBeUndefined();
    expect(notesFor(null, [])).toBe("Updating models");
  });

  it("prefers console GET /api/v1/ai/sources/{id}/models when available and falls back to sign-ins", () => {
    expect(
      sourceApiModels([
        { id: "claude-opus-5-5", label: "Claude Opus 5.5" },
        { id: "claude-fable-5-2", label: "Claude Fable 5.2", default: true },
        { id: "claude-opus-5-5", label: "Duplicate" },
      ]),
    ).toEqual([
      { id: "claude-fable-5-2", label: "Claude Fable 5.2" },
      { id: "claude-opus-5-5", label: "Claude Opus 5.5" },
    ]);

    const src = source({ id: "s1", provider: "anthropic", label: "Claude · Personal Max 20x" });
    const withConsole = buildYourAi({
      sources: [src],
      computers: [],
      signIns: [],
      numbers: [],
      nowMs: NOW,
      modelsBySourceId: {
        s1: [
          { id: "claude-haiku-5-5", label: "Haiku 5.5" },
          { id: "claude-fable-5-2", label: "Fable 5.2", default: true },
        ],
      },
    });
    expect(withConsole.plans[0]?.models).toEqual([
      { id: "claude-fable-5-2", label: "Fable 5.2" },
      { id: "claude-haiku-5-5", label: "Haiku 5.5" },
    ]);

    const withoutConsole = buildYourAi({
      sources: [src],
      computers: [],
      signIns: [
        {
          environmentId: "e1",
          computerName: "Mac",
          instanceId: "claudeAgent",
          driver: "claudeAgent",
          signedIn: true,
          email: "m@uno.place",
          accountLabel: null,
          models: [{ slug: "claude-carbon-1", name: "Carbon" }],
        },
      ],
      numbers: [],
      nowMs: NOW,
    });
    expect(withoutConsole.plans[0]?.models).toEqual([{ id: "claude-carbon-1", label: "Carbon" }]);
  });
});

describe("A bot's setup: the account's by default, its own after a pick", () => {
  const plans = [plan({ key: "src:w", family: "claude", account: "work", sourceId: "w" })];
  const account = autoSetup(plans, DEFAULT_ACCOUNT_AI_PREFS);

  it("follows the account only with marked rows; no rows or the old Opus/Opus/Fable are its own", () => {
    expect(botFollowsAccount(undefined)).toBe(false);
    expect(botFollowsAccount(botRulesFromSetup(account, plans, { followsAccount: true }))).toBe(
      true,
    );
    const old: BotRoutingRule[] = [
      {
        task_type: "chat",
        tier: "voice",
        model: "claude-opus-5-5",
        harness: "claude",
        executor: "spark",
      },
      {
        task_type: "work",
        tier: "coder",
        model: "claude-opus-5-5",
        harness: "claude",
        executor: "native_harness",
      },
      {
        task_type: "hard",
        tier: "deep",
        model: "claude-fable-5-2",
        harness: "claude",
        executor: "native_harness",
      },
      { task_type: "UI work", tier: "deep" },
    ];
    expect(botFollowsAccount(old)).toBe(false);
    expect(botAiFollow(old, account, plans)).toBe("own");
    expect(
      botAiFollow(botRulesFromSetup(account, plans, { followsAccount: true }), account, plans),
    ).toBe("account");
    // Put on the account's while it had other plans: shown as behind, never rewritten here.
    expect(
      botAiFollow(botRulesFromSetup(account, [], { followsAccount: true }), account, plans),
    ).toBe("behind");
    expect(botExtraRules(old).map((rule) => rule.task_type)).toEqual(["UI work"]);
  });

  it("stores plan work on its harness with the plan's id, Uno AI on Uno cloud", () => {
    const rules = botRulesFromSetup(account, plans, { followsAccount: true });
    expect(rules).toEqual([
      // Talking in a conversation: on the saved plan (the service streams its words).
      {
        task_type: "chat",
        tier: "voice",
        model: "claude-opus-5-5",
        harness: "claude",
        executor: "native_harness",
        source_id: "w",
      },
      // The quick bar: Uno AI, by default.
      { task_type: "quick", tier: "voice", executor: "spark", model: "claude-opus-5-5" },
      {
        task_type: "work",
        tier: "coder",
        model: "claude-opus-5-5",
        harness: "claude",
        executor: "native_harness",
        source_id: "w",
        note: FOLLOWS_ACCOUNT_NOTE,
      },
      {
        task_type: "hard",
        tier: "deep",
        model: "claude-fable-5-2",
        harness: "claude",
        executor: "native_harness",
        source_id: "w",
        note: FOLLOWS_ACCOUNT_NOTE,
      },
    ]);
  });

  it("sets one row at a time: a pick is the bot's own, Default is the account's again", () => {
    const start = botRulesFromSetup(account, plans, { followsAccount: true }).filter(
      (rule) => rule.task_type === "work" || rule.task_type === "hard",
    );
    expect(botDefaultRoles(start)).toEqual(["chat", "quick", "work", "hard"]);
    const neon = withPick(account, "work", { source: "uno", model: "gemini-4-neon" }, plans).work;
    const own = botRulesWithRow(start, "work", neon, account, plans);
    expect(botDefaultRoles(own)).toEqual(["chat", "quick", "hard"]);
    // Talk rows on Default are not written at all.
    expect(own.map((rule) => rule.task_type)).toEqual(["work", "hard"]);
    expect(slotLine(setupFromBotRules(own, plans, account).work)).toBe("Neon · Uno AI");
    // A change in Settings → AI reaches the Default rows only.
    const changed = withPick(account, "hard", { source: "uno", model: "claude-opus-5-5" }, plans);
    const after = botRulesOnAccount(own, changed, plans)!;
    expect(slotLine(setupFromBotRules(after, plans, changed).hard)).toBe(slotLine(changed.hard));
    expect(slotLine(setupFromBotRules(after, plans, changed).work)).toBe("Neon · Uno AI");
    // Back to Default: all follow the account again.
    expect(botDefaultRoles(botRulesWithRow(own, "work", null, account, plans))).toEqual([
      "chat",
      "quick",
      "work",
      "hard",
    ]);
    // A bot with only rows of its own has nothing to follow.
    expect(
      botRulesOnAccount(
        botRulesFromSetup(account, plans, { followsAccount: false }),
        changed,
        plans,
      ),
    ).toBeNull();
  });

  it("talking: a plan or Uno AI per row, Default removes the row", () => {
    const chatOnUno = withPick(account, "chat", { source: "uno", model: "gemini-4-neon" }, plans);
    const rules = botRulesWithRow(undefined, "chat", chatOnUno.chat, account, plans);
    expect(rules.find((rule) => rule.task_type === "chat")).toEqual({
      task_type: "chat",
      tier: "voice",
      executor: "spark",
      model: "gemini-4-neon",
    });
    expect(botDefaultRoles(rules)).toEqual(["quick", "work", "hard"]);
    const quickOnPlan = withPick(
      account,
      "quick",
      { source: "src:w", model: "claude-opus-5-5" },
      plans,
    );
    const both = botRulesWithRow(rules, "quick", quickOnPlan.quick, account, plans);
    expect(both.find((rule) => rule.task_type === "quick")).toEqual({
      task_type: "quick",
      tier: "voice",
      model: "claude-opus-5-5",
      harness: "claude",
      executor: "native_harness",
      source_id: "w",
    });
    expect(slotLine(setupFromBotRules(both, plans, account).quick)).toBe(
      "Opus 5.5 · Claude Max (work)",
    );
    const back = botRulesWithRow(both, "chat", null, account, plans);
    expect(back.some((rule) => rule.task_type === "chat")).toBe(false);
    // An old bot's marked chat row is what answers: shown as its own, not Default.
    const legacy = [
      {
        task_type: "chat",
        tier: "voice" as const,
        model: "claude-opus-5-5",
        executor: "spark" as const,
        note: FOLLOWS_ACCOUNT_NOTE,
      },
    ];
    expect(botDefaultRoles(legacy)).toEqual(["quick", "work", "hard"]);
    expect(slotLine(setupFromBotRules(legacy, plans, account).chat)).toBe("Opus 5.5 · Uno AI");
  });

  it("talking offers saved plans only; one group per plan, all its models", () => {
    const found = plan({ key: "on:claude:x", family: "claude" });
    const groups = modelGroupsForRole("chat", [...plans, found]);
    expect(groups.map((group) => group.source)).toEqual(["src:w", "uno"]);
  });

  it("a pick gives the bot its own setup, read back the same", () => {
    const own = withPick(account, "work", { source: "uno", model: "gemini-4-neon" }, plans);
    const rules = botRulesFromSetup(own, plans, { followsAccount: false });
    expect(botFollowsAccount(rules)).toBe(false);
    const back = setupFromBotRules(rules, plans, account);
    expect(slotLine(back.work)).toBe("Neon · Uno AI");
    expect(slotLine(back.hard)).toBe("Fable 5.2 · Claude Max (work)");
    expect(sameRoleRules(rules, botRulesFromSetup(back, plans, { followsAccount: false }))).toBe(
      true,
    );
  });
});

describe("Usage: only what is stored", () => {
  it("counts threads by model and plan and by project, bot tasks by bot and project, in the period", () => {
    const summary = summarizeUsage({
      sinceMs: NOW - 7 * 86_400_000,
      signIns: [
        signIn({
          driver: "claudeAgent",
          instanceId: "claudeAgent",
          email: "misha@getuno.xyz",
          models: [{ slug: "claude-opus-5-5", name: "Opus 5.5" }],
        }),
      ],
      threads: [
        {
          createdAt: "2026-12-13T10:00:00Z",
          environmentId: "env-work",
          instanceId: "claudeAgent",
          model: "claude-opus-5-5",
          project: "fishcode",
        },
        {
          createdAt: "2026-12-12T10:00:00Z",
          environmentId: "env-work",
          instanceId: "claudeAgent",
          model: "claude-opus-5-5",
          project: "fishcode",
        },
        {
          createdAt: "2026-11-01T10:00:00Z",
          environmentId: "env-work",
          instanceId: "claudeAgent",
          model: "claude-opus-5-5",
          project: "old",
        },
      ],
      tasks: [
        { createdAt: "2026-12-13T10:00:00Z", bot: "Scout", project: "uno-work-app" },
        { createdAt: "2026-12-13T11:00:00Z", bot: "Scout", project: null },
      ],
    });
    expect(summary.threads).toBe(2);
    expect(summary.threadsByModel).toEqual([
      { label: "Opus 5.5 · Claude (misha@getuno.xyz)", count: 2 },
    ]);
    expect(summary.threadsByProject).toEqual([{ label: "fishcode", count: 2 }]);
    expect(summary.tasks).toBe(2);
    expect(summary.tasksByBot).toEqual([{ label: "Scout", count: 2 }]);
    expect(summary.tasksByProject.map((row) => row.label).toSorted()).toEqual([
      "No project",
      "uno-work-app",
    ]);
  });
});

describe("Needs you is not there by default", () => {
  it("drops it from a layout nobody touched, keeps it where the person put it", () => {
    const untouched = withoutDefaultNeedsYou({
      sidebar: [
        { id: "places", type: "places", label: "Places" },
        { id: "bots", type: "bots", label: "Bots" },
        { id: "threads", type: "threads", label: "Threads" },
        { id: "needs-you", type: "needs-you", label: "Needs you" },
      ],
      home: [
        { id: "home-needs-you", type: "needs-you", label: "Needs you" },
        { id: "home-in-progress", type: "threads", label: "In progress" },
        { id: "home-widgets", type: "apps", label: "Widgets" },
      ],
    });
    expect(untouched.home.map((block) => block.type)).toEqual(["threads", "apps"]);
    expect(untouched.sidebar.some((block) => block.type === "needs-you")).toBe(false);

    const chosen = withoutDefaultNeedsYou({
      sidebar: [{ id: "needs-you", type: "needs-you", label: "Needs you" }],
      home: [
        { id: "home-in-progress", type: "threads", label: "In progress" },
        { id: "home-needs-you", type: "needs-you", label: "Needs you" },
      ],
    });
    expect(chosen.home.map((block) => block.type)).toEqual(["threads", "needs-you"]);
    expect(chosen.sidebar).toHaveLength(1);
  });
});

describe("a limit's name next to its meter", () => {
  it("says which models and which period in a few whole words", () => {
    expect(planLimitName("Gemini · 5-hour")).toBe("Gemini 5-hour");
    expect(planLimitName("Gemini Models · Weekly")).toBe("Gemini weekly");
    expect(planLimitName("Claude and GPT models · Weekly")).toBe("Claude/GPT weekly");
    // Claude's and ChatGPT's own names are already short, and the other way round.
    for (const own of ["Session", "Weekly", "Weekly · Opus", "Daily · gemini-2.5-pro"]) {
      expect(planLimitName(own)).toBe(own);
    }
  });
});

describe("antigravityPlanNumbers", () => {
  const now = Date.parse("2026-12-21T16:00:00.000Z");
  // What `agy usage --json` gave on 21.12: Gemini out for the week, Claude/GPT untouched.
  const harness = {
    instanceId: "antigravity",
    driver: "antigravity",
    name: "Antigravity",
    checkedAt: "2026-12-21T15:59:00.000Z",
    windows: [
      {
        id: "gemini-weekly",
        kind: "weekly" as const,
        label: "Gemini Models · Weekly",
        usedPercent: 100,
        resetsAt: "2026-12-23T11:39:17.000Z",
        windowDurationMins: 10080,
      },
      {
        id: "gemini-5h",
        kind: "session" as const,
        label: "Gemini Models · 5-hour",
        usedPercent: 0,
        windowDurationMins: 300,
      },
      {
        id: "3p-weekly",
        kind: "weekly" as const,
        label: "Claude and GPT models · Weekly",
        usedPercent: 0,
        windowDurationMins: 10080,
      },
      {
        id: "3p-5h",
        kind: "session" as const,
        label: "Claude and GPT models · 5-hour",
        usedPercent: 20,
        windowDurationMins: 300,
      },
    ],
  };

  it("turns the daemon's Antigravity row into the plan's numbers", () => {
    const [entry, ...rest] = antigravityPlanNumbers(
      [{ environmentId: "env-mac", name: "MacBook", harnesses: [harness] }],
      now,
    );
    expect(rest).toEqual([]);
    expect(entry).toMatchObject({
      provider: "antigravity",
      environmentIds: ["env-mac"],
      computerNames: ["MacBook"],
      // Gemini is full, but Claude/GPT still has 80% room: not "resting".
      roomPercent: 80,
      fullUntil: undefined,
    });
    expect(entry?.windows).toHaveLength(4);
  });

  it("is full only when every model group is, until the first group comes back", () => {
    const full = {
      ...harness,
      windows: harness.windows.map((window) =>
        window.id === "3p-weekly"
          ? { ...window, usedPercent: 100, resetsAt: "2026-12-22T10:00:00.000Z" }
          : window,
      ),
    };
    const [entry] = antigravityPlanNumbers(
      [{ environmentId: "env-mac", name: "MacBook", harnesses: [full] }],
      now,
    );
    expect(entry?.roomPercent).toBe(0);
    expect(entry?.fullUntil).toBe("2026-12-22T10:00:00.000Z");
  });

  it("leaves out other harnesses, API-key sign-ins and computers not read", () => {
    expect(
      antigravityPlanNumbers(
        [
          {
            environmentId: "env-a",
            name: "A",
            harnesses: [
              { ...harness, driver: "cursor", instanceId: "cursor" },
              { ...harness, windows: [], unavailable: "apiKey" as const },
            ],
          },
          { environmentId: "env-b", name: "B", harnesses: null },
        ],
        now,
      ),
    ).toEqual([]);
  });
});
