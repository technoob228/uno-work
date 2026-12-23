import { describe, expect, it } from "vitest";

import { AccountSignInRequiredError } from "../../../account/unoAccount";
import { workingStyleSection } from "../magic/importPlan";
import type { SetupScanV1 } from "../magic/setupScanTypes";
import { buildInitialReviewSelections } from "../onboardingApply";
import {
  buildFallbackOnboardingProposal,
  createDefaultQuizAnswers,
  type OnboardingScanManifestV1,
} from "../onboardingContract";
import {
  agentUsage,
  aiStepHint,
  botsUseOwnComputer,
  buildCanonPhases,
  buildComputerRows,
  buildConnectorRows,
  canLeaveStep,
  canShowBotsByItself,
  canReachStep,
  canonAiReady,
  canonQuizAnswers,
  canonWorkingStyle,
  type CanonComputerRead,
  computeHoursLine,
  failedReads,
  focusBot,
  focusCandidates,
  focusProject,
  mergeSetupScans,
  missingAiFamilies,
  plansSettling,
  readChipState,
  readFailureText,
  readsNeedAttention,
  setupRunKey,
  subscriptionNudges,
  unoAiState,
} from "./canonFlow";

function scan(partial: Partial<SetupScanV1> = {}): SetupScanV1 {
  return {
    schema_version: 1,
    scanned_at: "2026-12-21T10:00:00Z",
    duration_ms: 400,
    agents: [],
    rules: [],
    skills: [],
    mcp_servers: [],
    memory: [],
    permissions: {},
    sample_messages: [],
    audit: { files_read: 3, sensitive_skipped: 0, secrets_redacted: 0, payload_bytes: 100 },
    ...partial,
  };
}

function manifest(partial: Partial<OnboardingScanManifestV1> = {}): OnboardingScanManifestV1 {
  return {
    schema_version: 1,
    environment_id: "mac-1",
    environment_label: "MacBook Pro",
    environment_kind: "mac",
    scanned_at: "2026-12-21T10:00:00Z",
    duration_ms: 900,
    provider_usage: [],
    recent_sessions: [],
    projects: [],
    scan_audit: {
      roots_checked: ["~/projects"],
      session_files_peeked: 10,
      project_dirs_inspected: 4,
      sensitive_files_skipped: 1,
      secrets_redacted_count: 0,
      payload_bytes: 2000,
    },
    ...partial,
  };
}

const project = (slug: string, sessions: number) => ({
  slug,
  name: slug.toUpperCase(),
  path: `~/projects/${slug}`,
  auto_sync_eligible: true,
  session_count_30d: sessions,
  git_remote: null,
  stack_hints: [],
  recent_commits: [],
  readme_excerpt: null,
});

describe("step gates", () => {
  it("AI is the only mandatory step; Review needs a proposal", () => {
    const closed = { aiReady: false, proposalReady: false };
    expect(canLeaveStep("ai", closed)).toBe(false);
    expect(canLeaveStep("computers", closed)).toBe(true);
    expect(canLeaveStep("connectors", closed)).toBe(true);
    expect(canLeaveStep("setup", closed)).toBe(false);
    expect(canReachStep("computers", closed)).toBe(false);
    expect(canReachStep("setup", { aiReady: true, proposalReady: false })).toBe(true);
    expect(canReachStep("review", { aiReady: true, proposalReady: false })).toBe(false);
    expect(canReachStep("review", { aiReady: true, proposalReady: true })).toBe(true);
  });

  it("any working source opens Step 1, a source that needs sign-in doesn't", () => {
    expect(canonAiReady({ unoAiReady: true, sources: [] })).toBe(true);
    expect(canonAiReady({ unoAiReady: false, sources: [{ state: "signin" }] })).toBe(false);
    expect(canonAiReady({ unoAiReady: false, sources: [{ state: "ready" }] })).toBe(true);
  });

  it("lists the subscription families still missing", () => {
    expect(
      missingAiFamilies([
        { family: "claude", state: "ready" },
        { family: "key", state: "ready" },
      ]),
    ).toEqual(["chatgpt", "gemini"]);
  });
});

describe("computers", () => {
  it("joins connected computers with account resources and adds asleep cloud computers", () => {
    const rows = buildComputerRows(
      [
        {
          id: "c-cloud",
          name: "uno-work",
          kind: "cloud_vm",
          status: "online",
          environmentId: "env-2",
          boxId: 395,
        },
        { id: "c-mac", name: "MacBook Pro", kind: "mac", status: "online", environmentId: "env-1" },
        { id: "c-phone", name: "Phone", kind: "device", status: "online" },
      ],
      [
        {
          id: 395,
          name: "uno-work",
          vcpu: 8,
          ramMb: 16384,
          diskGb: 160,
          alwaysOn: true,
          status: "running",
        },
        {
          id: 2507,
          name: "uno-product",
          vcpu: 4,
          ramMb: 8192,
          diskGb: 80,
          alwaysOn: false,
          status: "stopped",
        },
      ],
    );
    expect(rows.map((r) => r.name)).toEqual(["MacBook Pro", "uno-work", "uno-product"]);
    expect(rows[1]).toMatchObject({
      specs: "8 vCPU · 16 GB · 160 GB disk",
      alwaysOn: true,
      readable: true,
    });
    expect(rows[2]).toMatchObject({
      state: "asleep",
      readable: false,
      specs: "4 vCPU · 8 GB · 80 GB disk",
    });
    expect(rows[0]).toMatchObject({ kind: "mac", specs: "Mac", readable: true });
  });

  it("shows free compute hours, or what temporary computers do when the pool is unknown", () => {
    expect(
      computeHoursLine({
        freeHours: 61.6,
        monthlyHours: 100,
        reservedHours: 30,
        usedHours: 8,
        parallel: 3,
      }),
    ).toBe("62 free compute hours left this month · up to 3 at once");
    expect(computeHoursLine(null)).toMatch(/clean cloud computer/);
  });
});

describe("connectors", () => {
  it("shows every connected account and hides Microsoft unless offered", () => {
    const rows = buildConnectorRows([
      { provider: "github", connected: true, account: "mikhail" },
      { provider: "gmail", connected: true, account: "a@x.com" },
      { provider: "gmail", connected: true, account: "b@x.com" },
      { provider: "notion", connected: false, account: null },
    ]);
    expect(rows.map((r) => r.id)).toEqual(["gmail", "github", "google-drive", "notion"]);
    expect(rows[0]!.accounts).toEqual(["a@x.com", "b@x.com"]);
    expect(
      buildConnectorRows([{ provider: "microsoft", connected: false, account: null }]).some(
        (r) => r.id === "microsoft",
      ),
    ).toBe(true);
  });
});

describe("apps the account can't connect yet", () => {
  it("are left out instead of offering a sign-in that fails", () => {
    const rows = buildConnectorRows([
      { provider: "google-drive", connected: false, available: false, account: null },
      { provider: "gmail", connected: false, available: true, account: null },
    ]);
    expect(rows.map((r) => r.id)).toEqual(["gmail", "notion", "github"]);
  });

  it("stay while one is connected, and nothing is hidden when the list didn't load", () => {
    expect(
      buildConnectorRows([
        { provider: "github", connected: true, available: false, account: "alex" },
      ])[0]!.id,
    ).toBe("github");
    expect(buildConnectorRows([])).toHaveLength(4);
  });
});

describe("reading the setup honestly", () => {
  const read = (patch: Partial<CanonComputerRead>): CanonComputerRead => ({
    computerId: "mac",
    label: "MacBook Pro",
    setup: "ok",
    projects: "ok",
    ...patch,
  });

  it("a service without the reader is skipped quietly, never an error", () => {
    const skipped = read({ setup: "unsupported", projects: "unsupported" });
    expect(failedReads([skipped])).toHaveLength(0);
    expect(readFailureText(skipped)).toBeNull();
    expect(readsNeedAttention([skipped])).toBe(false);
    expect(readsNeedAttention([skipped, read({ setup: "unsupported", projects: "ok" })])).toBe(
      false,
    );
  });

  it("a real failure is a failure with a reason, not an empty setup", () => {
    expect(failedReads([read({ projects: "error" })])).toHaveLength(1);
    expect(readFailureText(read({ projects: "timeout" }))).toMatch(/too long/);
    expect(readFailureText(read({ setup: "error", projects: "unsupported" }))).toBe(
      "Couldn’t read MacBook Pro.",
    );
    expect(readFailureText(read({}))).toBeNull();
    // Waits for Try again only when nothing was read at all.
    const broken = read({ setup: "timeout", projects: "error" });
    expect(readsNeedAttention([broken])).toBe(true);
    expect(
      readsNeedAttention([broken, read({ setup: "unsupported", projects: "unsupported" })]),
    ).toBe(true);
    expect(readsNeedAttention([broken, read({ computerId: "box" })])).toBe(false);
  });

  it("only skipped computers: the rail is calm and setup starts from the answers", () => {
    const phases = buildCanonPhases({
      reads: [
        read({ setup: "unsupported", projects: "unsupported" }),
        read({
          computerId: "box",
          label: "work-box",
          setup: "unsupported",
          projects: "unsupported",
        }),
      ],
      scan: null,
      manifests: [],
      designing: true,
      proposal: null,
      designError: null,
      nothingToRead: false,
    });
    expect(phases[0]).toMatchObject({
      state: "done",
      detail: "Setup uses your connected apps",
    });
    expect(phases[1]).toMatchObject({
      state: "done",
      detail: "Add projects later from any computer",
    });
    expect(phases.map((p) => p.detail).join(" ")).not.toMatch(/Couldn’t|didn’t answer/);
  });

  it("the rail never says 'nothing found' while every read failed", () => {
    const phases = buildCanonPhases({
      reads: [read({ setup: "timeout", projects: "error" })],
      scan: null,
      manifests: [],
      designing: false,
      proposal: null,
      designError: null,
      nothingToRead: false,
    });
    expect(phases[0]).toMatchObject({
      state: "attention",
      detail: "Couldn’t read the history yet",
    });
    expect(phases[1]).toMatchObject({
      state: "attention",
      detail: "Couldn’t read the project folders yet",
    });
  });

  it("reports real finds: sessions per agent and projects", () => {
    const phases = buildCanonPhases({
      reads: [read({})],
      scan: scan({
        agents: [{ id: "claude", installed: true, signed_in: true, sessions_30d: 140 }],
      }),
      manifests: [
        manifest({
          provider_usage: [
            { provider: "codex", sessions_30d: 38, sessions_scanned: 38, last_active_at: null },
          ],
          projects: [project("uno", 90), project("site", 4)],
        }),
      ],
      designing: true,
      proposal: null,
      designError: null,
      nothingToRead: false,
    });
    expect(phases[0]!.detail).toBe("Claude Code · 140, Codex · 38");
    expect(phases[1]!.detail).toBe("UNO and SITE");
    expect(phases[2]!.state).toBe("running");
  });

  it("merges agent setups from several computers", () => {
    const merged = mergeSetupScans([
      scan({ agents: [{ id: "claude", installed: true, signed_in: false, sessions_30d: 10 }] }),
      scan({
        agents: [{ id: "claude", installed: true, signed_in: true, sessions_30d: 5 }],
        sample_messages: ["hi"],
      }),
    ]);
    expect(merged?.agents).toEqual([
      { id: "claude", installed: true, signed_in: true, sessions_30d: 15 },
    ]);
    expect(merged?.sample_messages).toEqual(["hi"]);
    expect(mergeSetupScans([])).toBeNull();
  });
});

describe("subscription nudge", () => {
  it("suggests a subscription the person clearly uses but didn't connect", () => {
    const usage = agentUsage(
      scan({ agents: [{ id: "codex", installed: true, signed_in: true, sessions_30d: 38 }] }),
      [],
    );
    const nudges = subscriptionNudges({
      usage,
      connected: new Set(["claude"]),
      dismissed: new Set(),
    });
    expect(nudges).toHaveLength(1);
    expect(nudges[0]).toMatchObject({ family: "chatgpt", sessions30d: 38 });
    expect(nudges[0]!.text).toMatch(/Codex 38 times/);
    expect(
      subscriptionNudges({ usage, connected: new Set(["chatgpt"]), dismissed: new Set() }),
    ).toEqual([]);
    expect(
      subscriptionNudges({ usage, connected: new Set(), dismissed: new Set(["chatgpt"]) }),
    ).toEqual([]);
  });

  it("ignores light use", () => {
    const usage = agentUsage(null, [
      manifest({
        provider_usage: [
          { provider: "antigravity", sessions_30d: 2, sessions_scanned: 2, last_active_at: null },
        ],
      }),
    ]);
    expect(subscriptionNudges({ usage, connected: new Set(), dismissed: new Set() })).toEqual([]);
  });
});

describe("this week’s project", () => {
  const manifests = [
    manifest({
      projects: [
        { ...project("site", 40), session_count_14d: 2 },
        { ...project("uno", 30), session_count_14d: 25 },
        project("asleep", 0),
      ],
    }),
  ];
  const projects = focusCandidates(manifests);

  it("the busiest of the last two weeks is picked already; the person can change it", () => {
    expect(projects.map((p) => p.slug)).toEqual(["uno", "site"]);
    expect(focusProject({}, projects)?.slug).toBe("uno");
    expect(focusProject({ focus: "site" }, projects)?.slug).toBe("site");
    // A project that is gone since: back to the busiest.
    expect(focusProject({ focus: "gone" }, projects)?.slug).toBe("uno");
    expect(focusProject({}, [])).toBeNull();
  });

  it("lands in the setup with the defaults", () => {
    const base = createDefaultQuizAnswers();
    expect(canonQuizAnswers(base, projects[0]!, "ru")).toMatchObject({
      communication_style: "direct_brief",
      enable_morning_brief: true,
      weekly_goal: "UNO",
      lang: "ru",
    });
    expect(canonQuizAnswers(base, null, undefined)).toMatchObject({ weekly_goal: "", lang: "en" });
  });

  it("bots always do the work and ask only at real forks", () => {
    const style = canonWorkingStyle(projects[0]!, "English");
    expect(style).toMatchObject({ freedom: "forks", reach: "here", focusProject: "UNO" });
    expect(workingStyleSection(style)).toMatch(/Ask me only at real forks/);
  });

  it("knows which bot has it: a new one, one that gets it now, or one that had it", () => {
    const existingBots = [
      { id: "main", name: "Pilot", projects: ["home"] },
      { id: "shop", name: "Shop", projects: ["shop"] },
    ];
    const proposal = buildFallbackOnboardingProposal({
      manifests: [
        manifest({
          home_dir: "/home/me",
          projects: [project("shop", 20), project("shop-api", 9), project("atlas", 30)],
        }),
      ],
      quiz: createDefaultQuizAnswers(),
      connected_ai_sources: [],
      connected_environments: [],
      connected_connectors: [],
      existing_bot_ids: ["main", "shop"],
      existing_bots: existingBots,
    });
    const selections = buildInitialReviewSelections(proposal);
    const ask = (slug: string, chosen = selections) =>
      focusBot({ slug, proposal, selections: chosen, existingBots });
    expect(ask("atlas")).toMatchObject({ kind: "new" });
    expect(ask("shop-api")).toMatchObject({ kind: "existing", botId: "shop" });
    expect(ask("shop")).toMatchObject({ kind: "existing", botId: "shop" });
    // Taken away on the bots screen: nobody has it.
    expect(ask("shop-api", { ...selections, extensions: { shop: [] } })).toBeNull();
    expect(ask("nowhere")).toBeNull();
  });

  it("promises work on the person's computer only when a bot on screen got it", () => {
    // The bot that leads already exists, so its card is not shown and does not count.
    const existingBots = [{ id: "main", name: "Uno", projects: ["home"] }];
    const proposalOn = (computer: string) =>
      buildFallbackOnboardingProposal({
        manifests: [manifest({ home_dir: "/home/me", projects: [project("atlas", 30)] })],
        quiz: createDefaultQuizAnswers(),
        connected_ai_sources: [],
        connected_environments: [
          { id: computer, label: "MacBook Pro", kind: "mac", bot_hand_id: "computer:mac" },
        ],
        connected_connectors: [],
        existing_bot_ids: ["main"],
        existing_bots: existingBots,
      });
    const there = proposalOn("mac-1");
    const selections = buildInitialReviewSelections(there);
    expect(botsUseOwnComputer({ proposal: there, selections, existingBots })).toBe(true);
    // Switched off, or taken away from the bot: no promise.
    const id = there.bots.find((bot) => bot.projects.includes("atlas") && !bot.is_main)!.temp_id;
    const edited = (patch: object) => ({
      ...selections,
      bots: { ...selections.bots, [id]: { ...selections.bots[id]!, ...patch } },
    });
    for (const patch of [{ included: false }, { allowed_computers: ["ephemeral"] }]) {
      expect(
        botsUseOwnComputer({ proposal: there, selections: edited(patch), existingBots }),
      ).toBe(false);
    }
    // The project lives elsewhere: this computer is not given to its bot.
    const away = proposalOn("other-mac");
    expect(
      botsUseOwnComputer({
        proposal: away,
        selections: buildInitialReviewSelections(away),
        existingBots,
      }),
    ).toBe(false);
  });
});

describe("when setup starts and moves on", () => {
  const made = { computerIds: ["mac", "cloud"], connectors: ["gmail"], botIds: ["a", "b"] };

  it("doesn't start until the person's bots are known", () => {
    expect(setupRunKey({ ...made, botIds: null })).toBeNull();
    // Known and none is an answer.
    expect(setupRunKey({ ...made, botIds: [] })).not.toBeNull();
  });

  it("starts over when an app, a bot or a computer changes, not when only the order does", () => {
    const key = setupRunKey(made);
    expect(
      setupRunKey({ computerIds: ["cloud", "mac"], connectors: ["gmail"], botIds: ["b", "a"] }),
    ).toBe(key);
    expect(setupRunKey({ ...made, connectors: [] })).not.toBe(key);
    expect(setupRunKey({ ...made, botIds: ["a"] })).not.toBe(key);
    expect(setupRunKey({ ...made, computerIds: ["mac"] })).not.toBe(key);
  });

  it("an unread computer keeps the screen, so Try again can be pressed", () => {
    const read = (projects: CanonComputerRead["projects"]): CanonComputerRead => ({
      computerId: "mac",
      label: "Mac",
      setup: "ok",
      projects,
    });
    const ready = {
      proposalReady: true,
      nudges: 0,
      reads: [read("ok")],
      designing: false,
      designError: null,
    };
    expect(canShowBotsByItself(ready)).toBe(true);
    expect(canShowBotsByItself({ ...ready, reads: [read("ok"), read("error")] })).toBe(false);
    // While Try again is at work the old team is about to change.
    expect(canShowBotsByItself({ ...ready, reads: [read("reading")] })).toBe(false);
    expect(canShowBotsByItself({ ...ready, designing: true })).toBe(false);
    expect(canShowBotsByItself({ ...ready, designError: "Couldn’t design the bots." })).toBe(false);
    expect(canShowBotsByItself({ ...ready, nudges: 1 })).toBe(false);
  });
});

describe("setup step view models", () => {
  it("marks a computer chip failed only for a real failure, skipped when it can't read yet", () => {
    const base = { computerId: "a", label: "Mac" };
    expect(readChipState({ ...base, setup: "ok", projects: "reading" })).toBe("reading");
    expect(readChipState({ ...base, setup: "ok", projects: "ok" })).toBe("read");
    expect(readChipState({ ...base, setup: "unsupported", projects: "ok" })).toBe("read");
    expect(readChipState({ ...base, setup: "unsupported", projects: "unsupported" })).toBe(
      "skipped",
    );
    expect(readChipState({ ...base, setup: "ok", projects: "timeout" })).toBe("failed");
    expect(readChipState({ ...base, setup: "unsupported", projects: "error" })).toBe("failed");
  });
});

describe("coming back to setup after a reload", () => {
  it("waits for the models of the plan the bots start on, not of the others", () => {
    const listed = { state: "ready" as const };
    const unlisted = { state: "ready" as const, modelsNote: "Updating models" };
    expect(plansSettling({ loading: true, plans: [] })).toBe(true);
    expect(plansSettling({ loading: false, plans: [unlisted, listed] })).toBe(true);
    expect(plansSettling({ loading: false, plans: [listed, unlisted] })).toBe(false);
    // Nothing connected: Uno AI, nothing to wait for.
    expect(plansSettling({ loading: false, plans: [] })).toBe(false);
  });
});

describe("what the Uno AI row claims", () => {
  const ask = (over: Partial<Parameters<typeof unoAiState>[0]>) =>
    unoAiState({ reachable: true, ready: false, pending: false, error: null, ...over });

  it("says the plan has no Uno AI only after the account answered so", () => {
    expect(ask({})).toBe("none");
    expect(ask({ pending: true })).toBe("checking");
    expect(ask({ error: new Error("502") })).toBe("unreachable");
    expect(ask({ error: new AccountSignInRequiredError(), pending: true })).toBe("signed-out");
    expect(ask({ ready: true, error: new Error("502") })).toBe("ready");
    // The computer's own address: no account to have a plan in.
    expect(ask({ reachable: false, ready: true })).toBe("no-account");
  });

  it("doesn't ask for another AI while the plan is still being checked", () => {
    expect(aiStepHint("checking", false)).toBe("Checking your plan…");
    expect(aiStepHint("none", false)).toBe("Connect one AI to continue");
    expect(aiStepHint("checking", true)).toBeNull();
  });
});
