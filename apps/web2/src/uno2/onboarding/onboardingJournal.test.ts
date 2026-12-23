import { describe, expect, it, vi } from "vitest";

import {
  isOnboardingJournalVersionConflictError,
  OnboardingJournalVersionConflictError,
} from "../fluidBotsApi";
import { createDemoFluidBotsStore } from "../fluidBotsDemo";
import {
  applyOnboardingProposal,
  buildInitialReviewSelections,
  OnboardingApplyReadError,
} from "./onboardingApply";
import {
  buildFallbackOnboardingProposal,
  createDefaultQuizAnswers,
  type OnboardingScanManifestV1,
} from "./onboardingContract";
import {
  ALL_ONBOARDING_BOT_STEPS,
  assignProposalKeysForProposal,
  botIdempotencyKey,
  createAccountOnboardingJournalStore,
  proposalKeyForBot,
} from "./onboardingJournal";

const MANIFEST: OnboardingScanManifestV1 = {
  schema_version: 1,
  environment_id: "mac-1",
  environment_label: "MacBook",
  environment_kind: "mac",
  home_dir: "/Users/mikhail",
  scanned_at: "2026-12-18T10:00:00Z",
  duration_ms: 500,
  provider_usage: [],
  recent_sessions: [],
  projects: [
    {
      slug: "uno-project",
      name: "uno-project",
      path: "/Users/mikhail/uno-project",
      auto_sync_eligible: true,
      session_count_30d: 12,
      git_remote: "github.com/uno/uno-project",
      stack_hints: ["TypeScript"],
      recent_commits: [],
      readme_excerpt: null,
    },
  ],
  scan_audit: {
    roots_checked: ["~/projects"],
    session_files_peeked: 0,
    project_dirs_inspected: 1,
    sensitive_files_skipped: 0,
    secrets_redacted_count: 0,
    payload_bytes: 256,
  },
};

async function createEmptyDemoStore() {
  const demo = createDemoFluidBotsStore();
  for (const seeded of await demo.listBots()) {
    await demo.deleteBot(seeded.id);
  }
  return demo;
}

describe("onboarding apply journal (Round 3)", () => {
  it("repeats the same proposal three times in a row without growing the bot count", async () => {
    const demo = await createEmptyDemoStore();
    const quiz = createDefaultQuizAnswers();
    const baseProposal = buildFallbackOnboardingProposal({
      manifests: [MANIFEST],
      quiz: { ...quiz, team_split: "lean" },
      connected_ai_sources: [],
      connected_environments: [{ id: "mac-1", label: "MacBook", kind: "mac" }],
      connected_connectors: [],
      existing_bot_ids: [],
    });
    // Include duplicate proposed names inside the same proposal to ensure no "Researcher 3, 4…" on repeats
    const templateSpec = baseProposal.bots.find((b) => !b.is_main)!;
    const proposal = {
      ...baseProposal,
      bots: [
        baseProposal.bots[0]!,
        { ...templateSpec, temp_id: "research-a", name: "Researcher" },
        { ...templateSpec, temp_id: "research-b", name: "Researcher" },
      ],
    };
    const selections = buildInitialReviewSelections(proposal);

    const run1 = await applyOnboardingProposal({
      proposal,
      selections,
      quiz,
      manifests: [MANIFEST],
      rerun: false,
      deps: { botsClient: demo, refreshUi: async () => undefined },
    });
    const botsAfter1 = await demo.listBots();
    expect(run1.completed).toBe(true);
    expect(botsAfter1).toHaveLength(3);
    expect(botsAfter1.map((b) => b.name)).toEqual(["Uno", "Researcher", "Researcher 2"]);

    // Run 2 (rerun=false)
    const run2 = await applyOnboardingProposal({
      proposal,
      selections,
      quiz,
      manifests: [MANIFEST],
      rerun: false,
      deps: { botsClient: demo, refreshUi: async () => undefined },
    });
    const botsAfter2 = await demo.listBots();
    expect(run2.completed).toBe(true);
    expect(botsAfter2).toHaveLength(3);
    expect(botsAfter2.map((b) => b.id)).toEqual(botsAfter1.map((b) => b.id));

    // Run 3 (rerun=true)
    const run3 = await applyOnboardingProposal({
      proposal,
      selections,
      quiz,
      manifests: [MANIFEST],
      rerun: true,
      deps: { botsClient: demo, refreshUi: async () => undefined },
    });
    const botsAfter3 = await demo.listBots();
    expect(run3.completed).toBe(true);
    expect(botsAfter3).toHaveLength(3);
    expect(botsAfter3.map((b) => b.id)).toEqual(botsAfter1.map((b) => b.id));
    expect(botsAfter3.some((b) => b.name.includes("Researcher 3"))).toBe(false);
  });

  it("resumes all missing steps (profile, memory, schedules, docs, welcome, shortcut) when interrupted right after creating the first bot", async () => {
    const demo = await createEmptyDemoStore();
    const recordEndpoint = vi.fn(async () => ({ ok: true }));
    const registerDesktopShortcut = vi.fn(async () => undefined);
    const completeOnboardingSettings = vi.fn(async () => undefined);

    let failSecondCreate = true;
    const origCreateBot = demo.createBot.bind(demo);
    let createCalls = 0;
    const botsClient = {
      ...demo,
      requestEndpoint: recordEndpoint as unknown as NonNullable<typeof demo.requestEndpoint>,
      createBot: vi.fn(async (input: Parameters<typeof demo.createBot>[0]) => {
        createCalls += 1;
        if (createCalls === 2 && failSecondCreate) {
          failSecondCreate = false;
          throw new Error("Simulated network drop right after first bot");
        }
        return origCreateBot(input);
      }),
    };

    const quiz = createDefaultQuizAnswers();
    const proposal = buildFallbackOnboardingProposal({
      manifests: [MANIFEST],
      quiz: { ...quiz, team_split: "lean" },
      connected_ai_sources: [],
      connected_environments: [{ id: "env-box-142", label: "uno-work", kind: "cloud_vm", box_id: 142 }],
      connected_connectors: ["gmail"],
      existing_bot_ids: [],
    });
    const selections = buildInitialReviewSelections(proposal);

    // Attempt 1 crashes immediately after creating and checkpointing the first (main) bot
    await expect(
      applyOnboardingProposal({
        proposal,
        selections,
        quiz,
        manifests: [MANIFEST],
        rerun: false,
        deps: {
          botsClient,
          registerDesktopShortcut,
          completeOnboardingSettings,
          refreshUi: async () => undefined,
        },
      }),
    ).rejects.toThrow("Simulated network drop right after first bot");

    // Bot 1 exists atomically with final profile/projects/secrets and was checkpointed in the journal
    const botsAfterCrash = await demo.listBots();
    expect(botsAfterCrash).toHaveLength(1);
    const firstBotId = botsAfterCrash[0]!.id;
    const journalRecordAfterCrash = await demo.getOnboardingJournal?.();
    expect(journalRecordAfterCrash?.version).toBeGreaterThan(0);
    expect(journalRecordAfterCrash?.journal?.bots["main"]?.bot_id).toBe(firstBotId);
    expect(journalRecordAfterCrash?.journal?.bots["main"]?.completed_steps).toEqual([
      "profile",
      "projects",
    ]);
    expect(journalRecordAfterCrash?.journal?.completed_at).toBeNull();
    expect(completeOnboardingSettings).not.toHaveBeenCalled();

    // Attempt 2 retries: MUST recognize firstBotId via journal (NOT skip it as a pre-existing human bot!)
    // and MUST finish its memory, schedules, docs, welcome dialog, shortcut, and specialist bots.
    const retryRes = await applyOnboardingProposal({
      proposal,
      selections,
      quiz,
      manifests: [MANIFEST],
      rerun: false,
      deps: {
        botsClient,
        registerDesktopShortcut,
        completeOnboardingSettings,
        refreshUi: async () => undefined,
      },
    });

    expect(retryRes.completed).toBe(true);
    expect(retryRes.mainBotId).toBe(firstBotId);
    expect(retryRes.skippedBots).toEqual([]);
    expect(completeOnboardingSettings).toHaveBeenCalledTimes(1);

    // Zero duplicate bots created
    const botsAfterRetry = await demo.listBots();
    expect(botsAfterRetry).toHaveLength(proposal.bots.length);
    expect(botsAfterRetry.filter((b) => b.name === "Uno")).toHaveLength(1);

    // First bot received EVERY missing step on retry
    const mainAfter = botsAfterRetry.find((b) => b.id === firstBotId)!;
    expect(mainAfter.allowed_secrets).toEqual({});
    expect(mainAfter.instruction).toBe(proposal.bots[0]!.instruction);
    const memoryAfter = await demo.getMemory(firstBotId);
    const factCount = Object.values(memoryAfter.scopes).reduce((n, s) => n + s.facts.length, 0);
    expect(factCount).toBeGreaterThanOrEqual(proposal.bots[0]!.initial_memory_facts.length);
    const schedulesAfter = await demo.listSchedules(firstBotId);
    expect(schedulesAfter.length).toBeGreaterThanOrEqual(1);
    const docsAfter = await demo.listDocs(firstBotId);
    expect(docsAfter.length).toBeGreaterThanOrEqual(1);
    expect(retryRes.starterDocId).toBeTruthy();
    expect(recordEndpoint).toHaveBeenCalledWith(
      `/v1/bots/${encodeURIComponent(firstBotId)}/messages/record`,
      expect.objectContaining({ method: "POST" }),
    );
    expect(registerDesktopShortcut).toHaveBeenCalledWith(firstBotId, "Alt+1");

    // Journal records all 7 steps complete for every bot
    const finalJournalRecord = await demo.getOnboardingJournal?.();
    expect(finalJournalRecord?.journal?.completed_at).toBeTruthy();
    for (const step of ALL_ONBOARDING_BOT_STEPS) {
      expect(finalJournalRecord?.journal?.bots["main"]?.completed_steps).toContain(step);
    }
  });

  it("does not mark onboarding complete until all journal steps finish or are explicitly skipped by the user", async () => {
    const demo = await createEmptyDemoStore();
    const completeOnboardingSettings = vi.fn(async () => undefined);

    let failMemoryOnce = true;
    const origAddMemory = demo.addMemoryFact.bind(demo);
    const botsClient = {
      ...demo,
      addMemoryFact: vi.fn(async (botId: string, input: Parameters<typeof demo.addMemoryFact>[1]) => {
        if (failMemoryOnce) {
          failMemoryOnce = false;
          throw new Error("Temporary memory service outage");
        }
        return origAddMemory(botId, input);
      }),
    };

    const quiz = createDefaultQuizAnswers();
    const proposal = buildFallbackOnboardingProposal({
      manifests: [MANIFEST],
      quiz: { ...quiz, team_split: "lean" },
      connected_ai_sources: [],
      connected_environments: [{ id: "mac-1", label: "MacBook", kind: "mac" }],
      connected_connectors: [],
      existing_bot_ids: [],
    });
    const selections = buildInitialReviewSelections(proposal);
    // Explicitly skip the last specialist bot
    const skippedBot = proposal.bots.at(-1)!;
    const customSelections = {
      ...selections,
      bots: {
        ...selections.bots,
        [skippedBot.temp_id]: {
          ...selections.bots[skippedBot.temp_id]!,
          included: false,
        },
      },
    };

    // Run 1: memory step fails → completed MUST be false, settings NOT marked complete
    const run1 = await applyOnboardingProposal({
      proposal,
      selections: customSelections,
      quiz,
      manifests: [MANIFEST],
      rerun: false,
      deps: {
        botsClient,
        completeOnboardingSettings,
        refreshUi: async () => undefined,
      },
    });
    const skippedProposalKey = assignProposalKeysForProposal(proposal.bots).get(
      skippedBot.temp_id,
    )!;
    expect(run1.completed).toBe(false);
    expect(completeOnboardingSettings).not.toHaveBeenCalled();
    expect(run1.journal.completed_at).toBeNull();
    expect(run1.journal.bots[skippedProposalKey]?.status).toBe("skipped_by_user");

    // Run 2: memory succeeds → journal completes and settings ARE marked complete
    const run2 = await applyOnboardingProposal({
      proposal,
      selections: customSelections,
      quiz,
      manifests: [MANIFEST],
      rerun: false,
      deps: {
        botsClient,
        completeOnboardingSettings,
        refreshUi: async () => undefined,
      },
    });
    expect(run2.completed).toBe(true);
    expect(completeOnboardingSettings).toHaveBeenCalledTimes(1);
    expect(run2.journal.completed_at).toBeTruthy();
    // Skipped specialist was never created
    expect((await demo.listBots()).length).toBe(proposal.bots.length - 1);
  });

  it("stops immediately with OnboardingApplyReadError when listBots or journal read fails instead of assuming an empty account", async () => {
    const demo = createDemoFluidBotsStore();
    const createBotSpy = vi.spyOn(demo, "createBot");
    const completeOnboardingSettings = vi.fn(async () => undefined);
    const quiz = createDefaultQuizAnswers();
    const proposal = buildFallbackOnboardingProposal({
      manifests: [MANIFEST],
      quiz: { ...quiz, team_split: "lean" },
      connected_ai_sources: [],
      connected_environments: [{ id: "mac-1", label: "MacBook", kind: "mac" }],
      connected_connectors: [],
      existing_bot_ids: [],
    });
    const selections = buildInitialReviewSelections(proposal);

    // 1. listBots() fails
    const failingBotsClient = {
      ...demo,
      listBots: vi.fn(async () => {
        throw new Error("503 Service Unavailable");
      }),
    };
    await expect(
      applyOnboardingProposal({
        proposal,
        selections,
        quiz,
        deps: {
          botsClient: failingBotsClient,
          completeOnboardingSettings,
          refreshUi: async () => undefined,
        },
      }),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof OnboardingApplyReadError && err.target === "bots",
    );
    expect(createBotSpy).not.toHaveBeenCalled();
    expect(completeOnboardingSettings).not.toHaveBeenCalled();

    // 2. getOnboardingJournal() fails
    const failingJournalClient = {
      ...demo,
      getOnboardingJournal: vi.fn(async () => {
        throw new Error("HTTP 500: KV unavailable");
      }),
    };
    await expect(
      applyOnboardingProposal({
        proposal,
        selections,
        quiz,
        deps: {
          botsClient: failingJournalClient,
          completeOnboardingSettings,
          refreshUi: async () => undefined,
        },
      }),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof OnboardingApplyReadError && err.target === "journal",
    );
    expect(createBotSpy).not.toHaveBeenCalled();
    expect(completeOnboardingSettings).not.toHaveBeenCalled();
  });

  it("keeps the apply journal intact across workspace UI undo and reset", async () => {
    const demo = await createEmptyDemoStore();
    const quiz = createDefaultQuizAnswers();
    const proposal = buildFallbackOnboardingProposal({
      manifests: [MANIFEST],
      quiz: { ...quiz, team_split: "lean" },
      connected_ai_sources: [],
      connected_environments: [{ id: "mac-1", label: "MacBook", kind: "mac" }],
      connected_connectors: [],
      existing_bot_ids: [],
    });
    const selections = buildInitialReviewSelections(proposal);

    await applyOnboardingProposal({
      proposal,
      selections,
      quiz,
      manifests: [MANIFEST],
      deps: { botsClient: demo, refreshUi: async () => undefined },
    });

    const beforeUndo = await demo.getOnboardingJournal?.();
    await demo.undoWorkspaceUI();
    await demo.resetWorkspaceUI();
    const afterReset = await demo.getOnboardingJournal?.();
    expect(afterReset).toEqual(beforeUndo);
  });
});

describe("onboarding apply journal & safety (Round 4 blockers)", () => {
  it("stops the second window immediately on 409 version_conflict without creating duplicate bots", async () => {
    const demo = await createEmptyDemoStore();
    const quiz = createDefaultQuizAnswers();
    const proposal = buildFallbackOnboardingProposal({
      manifests: [MANIFEST],
      quiz: { ...quiz, team_split: "lean" },
      connected_ai_sources: [],
      connected_environments: [{ id: "env-box-142", label: "uno-work", kind: "cloud_vm", box_id: 142 }],
      connected_connectors: [],
      existing_bot_ids: [],
    });
    const selections = buildInitialReviewSelections(proposal);

    // Coordinate two windows that both read version 0 before either writes.
    let loadedCount = 0;
    let releaseBarrier!: () => void;
    const bothLoaded = new Promise<void>((resolve) => {
      releaseBarrier = resolve;
    });

    const createWindowClient = () => {
      const createBotSpy = vi.fn(demo.createBot.bind(demo));
      const client = {
        ...demo,
        createBot: createBotSpy,
        getOnboardingJournal: vi.fn(async () => {
          const rec = await demo.getOnboardingJournal!();
          loadedCount += 1;
          if (loadedCount === 2) {
            releaseBarrier();
          }
          await bothLoaded;
          return rec;
        }),
      };
      return { client, createBotSpy };
    };

    const windowA = createWindowClient();
    const windowB = createWindowClient();

    const [resA, resB] = await Promise.allSettled([
      applyOnboardingProposal({
        proposal,
        selections,
        quiz,
        manifests: [MANIFEST],
        deps: { botsClient: windowA.client, refreshUi: async () => undefined },
      }),
      applyOnboardingProposal({
        proposal,
        selections,
        quiz,
        manifests: [MANIFEST],
        deps: { botsClient: windowB.client, refreshUi: async () => undefined },
      }),
    ]);

    const fulfilled = [resA, resB].filter((r) => r.status === "fulfilled");
    const rejected = [resA, resB].filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    const err = (rejected[0] as PromiseRejectedResult).reason;
    expect(isOnboardingJournalVersionConflictError(err)).toBe(true);
    expect(err.message).toMatch(/another window/i);

    // Losing window MUST have created 0 bots; total bots equals proposal count exactly once.
    const loserCreateCalls =
      resA.status === "rejected"
        ? windowA.createBotSpy.mock.calls.length
        : windowB.createBotSpy.mock.calls.length;
    expect(loserCreateCalls).toBe(0);
    expect((await demo.listBots()).length).toBe(proposal.bots.length);
  });

  it("propagates 409 version_conflict even if it occurs during workspace_ui instead of swallowing it", async () => {
    const demo = await createEmptyDemoStore();
    const quiz = createDefaultQuizAnswers();
    const proposal = buildFallbackOnboardingProposal({
      manifests: [MANIFEST],
      quiz: { ...quiz, team_split: "lean" },
      connected_ai_sources: [],
      connected_environments: [{ id: "env-box-142", label: "uno-work", kind: "cloud_vm", box_id: 142 }],
      connected_connectors: [],
      existing_bot_ids: [],
    });
    const selections = buildInitialReviewSelections(proposal);

    const origSave = demo.saveOnboardingJournal!.bind(demo);
    const botsClient = {
      ...demo,
      saveOnboardingJournal: vi.fn(async (journal, expectedVersion) => {
        if (journal.workspace_ui_done) {
          throw new OnboardingJournalVersionConflictError(expectedVersion + 1, journal);
        }
        return origSave(journal, expectedVersion);
      }),
    };

    await expect(
      applyOnboardingProposal({
        proposal,
        selections,
        quiz,
        manifests: [MANIFEST],
        deps: { botsClient, refreshUi: async () => undefined },
      }),
    ).rejects.toSatisfy((err: unknown) => isOnboardingJournalVersionConflictError(err));
  });

  it("never falls back to localStorage on 404 or network error from the journal endpoint", async () => {
    const store404 = createAccountOnboardingJournalStore({
      getOnboardingJournal: vi.fn(async () => {
        throw new Error("HTTP 404: Not Found");
      }),
      saveOnboardingJournal: vi.fn(async () => {
        throw new Error("HTTP 404: Not Found");
      }),
    });
    await expect(store404.load()).rejects.toThrow("HTTP 404");

    const storeNetwork = createAccountOnboardingJournalStore({
      getOnboardingJournal: vi.fn(async () => {
        throw new Error("Can't reach bot service");
      }),
      saveOnboardingJournal: vi.fn(async () => {
        throw new Error("Can't reach bot service");
      }),
    });
    await expect(storeNetwork.load()).rejects.toThrow("Can't reach bot service");
  });

  it("creates bots atomically in one POST /v1/bots with idempotency_key, workspace_paths, default_hand, allowed_secrets: {}, and never ['*']", async () => {
    const demo = await createEmptyDemoStore();
    const createBotSpy = vi.spyOn(demo, "createBot");
    const updateBotSpy = vi.spyOn(demo, "updateBot");

    const quiz = createDefaultQuizAnswers();
    const baseProposal = buildFallbackOnboardingProposal({
      manifests: [MANIFEST],
      quiz: { ...quiz, team_split: "lean" },
      connected_ai_sources: [],
      connected_environments: [{ id: "env-box-142", label: "uno-work", kind: "cloud_vm", box_id: 142 }],
      connected_connectors: ["gmail"],
      existing_bot_ids: [],
    });
    // Even if a rogue proposal tries to slip "*" into allowed_computers, default_hand, or projects:
    const proposal = {
      ...baseProposal,
      bots: baseProposal.bots.map((b) => ({
        ...b,
        projects: [...b.projects, "*"],
        allowed_computers: ["*", "computer:142"],
        default_hand: "*",
      })),
    };
    const selections = buildInitialReviewSelections(proposal);

    const res = await applyOnboardingProposal({
      proposal,
      selections,
      quiz,
      manifests: [MANIFEST],
      computers: { own: [], cloudHands: ["computer:142"] },
      deps: { botsClient: demo, refreshUi: async () => undefined },
    });

    expect(res.completed).toBe(true);
    expect(createBotSpy).toHaveBeenCalledTimes(proposal.bots.length);
    // Brand-new bots are created atomically — NEVER a second PATCH/updateBot!
    expect(updateBotSpy).not.toHaveBeenCalled();

    for (const [input] of createBotSpy.mock.calls) {
      expect(input.idempotency_key).toMatch(/^onboarding:v1:(main|proj:|domain:)/);
      expect(input.allowed_secrets).toEqual({});
      expect(input.allowed_computers).toEqual(["computer:142"]);
      expect(input.allowed_computers).not.toContain("*");
      expect(input.default_hand).toBe("ephemeral");
      expect(input.projects).not.toContain("*");
      if (input.projects && input.projects.includes("uno-project")) {
        expect(input.workspace_paths).toEqual({
          "uno-project": "/Users/mikhail/uno-project",
        });
      }
    }

    // Replaying POST /v1/bots with the same idempotency_key returns the existing bot without duplicating
    const mainCallInput = createBotSpy.mock.calls[0]![0];
    const replayed = await demo.createBot(mainCallInput);
    expect(replayed.id).toBe(res.mainBotId);
    expect((await demo.listBots()).length).toBe(proposal.bots.length);
  });

  it("uses deterministic specialist proposal_key (not LLM temp_id) so new proposals never duplicate bots or grant access to another bot", async () => {
    expect(proposalKeyForBot({ is_main: true, projects: ["z", "a"] })).toBe("main");
    expect(proposalKeyForBot({ is_main: false, projects: ["Beta", "alpha", "*", "alpha"] })).toBe(
      "proj:alpha+beta",
    );
    expect(proposalKeyForBot({ is_main: false, projects: [], name: "Ops Helper" })).toBe(
      "domain:ops-helper",
    );
    expect(botIdempotencyKey("proj:alpha+beta")).toBe("onboarding:v1:proj:alpha+beta");

    const demo = await createEmptyDemoStore();
    const quiz = createDefaultQuizAnswers();
    const baseProposal = buildFallbackOnboardingProposal({
      manifests: [MANIFEST],
      quiz: { ...quiz, team_split: "lean" },
      connected_ai_sources: [],
      connected_environments: [{ id: "env-box-142", label: "uno-work", kind: "cloud_vm", box_id: 142 }],
      connected_connectors: [],
      existing_bot_ids: [],
    });
    const mainBot = baseProposal.bots[0]!;
    const specTemplate = baseProposal.bots.find((b) => !b.is_main)!;

    // Proposal 1: LLM gave specialist temp_id="spec-1" for ["alpha", "beta"]
    const proposal1 = {
      ...baseProposal,
      run_id: "run-1",
      bots: [
        mainBot,
        {
          ...specTemplate,
          temp_id: "spec-1",
          name: "AlphaBeta Dev",
          projects: ["beta", "alpha"],
        },
      ],
    };
    const res1 = await applyOnboardingProposal({
      proposal: proposal1,
      selections: buildInitialReviewSelections(proposal1),
      quiz,
      manifests: [MANIFEST],
      deps: { botsClient: demo, refreshUi: async () => undefined },
    });
    expect(res1.completed).toBe(true);
    const botsAfter1 = await demo.listBots();
    expect(botsAfter1).toHaveLength(2);
    const alphaBetaBotId = res1.botIdByTempId["spec-1"]!;
    expect(res1.journal.bots["proj:alpha+beta"]?.bot_id).toBe(alphaBetaBotId);

    // Proposal 2: Fresh LLM synthesis with completely different temp_id="llm_random_987"
    // for the SAME projects ["alpha", "beta"] → MUST reuse existing bot, zero duplicates!
    const proposal2 = {
      ...baseProposal,
      run_id: "run-2",
      bots: [
        { ...mainBot, temp_id: "llm_main_42" },
        {
          ...specTemplate,
          temp_id: "llm_random_987",
          name: "AlphaBeta Engineer",
          projects: ["alpha", "beta"],
        },
      ],
    };
    const res2 = await applyOnboardingProposal({
      proposal: proposal2,
      selections: buildInitialReviewSelections(proposal2),
      quiz,
      manifests: [MANIFEST],
      rerun: true,
      deps: { botsClient: demo, refreshUi: async () => undefined },
    });
    expect(res2.completed).toBe(true);
    expect(res2.botIdByTempId["llm_random_987"]).toBe(alphaBetaBotId);
    expect((await demo.listBots()).length).toBe(2);

    // Proposal 3: Fresh LLM synthesis REUSES old temp_id="spec-1", but now for a
    // DIFFERENT project ["secret-finance"] → MUST NOT grant "secret-finance" to AlphaBeta bot!
    const proposal3 = {
      ...baseProposal,
      run_id: "run-3",
      bots: [
        mainBot,
        {
          ...specTemplate,
          temp_id: "spec-1",
          name: "Finance Bot",
          projects: ["secret-finance"],
        },
      ],
    };
    const res3 = await applyOnboardingProposal({
      proposal: proposal3,
      selections: buildInitialReviewSelections(proposal3),
      quiz,
      manifests: [MANIFEST],
      rerun: true,
      deps: { botsClient: demo, refreshUi: async () => undefined },
    });
    expect(res3.completed).toBe(true);
    const botsAfter3 = await demo.listBots();
    const alphaBetaAfter3 = botsAfter3.find((b) => b.id === alphaBetaBotId)!;
    expect(alphaBetaAfter3.projects).toEqual(["beta", "alpha"]);
    expect(alphaBetaAfter3.projects).not.toContain("secret-finance");
    expect(res3.journal.bots["proj:secret-finance"]?.bot_id).toBeTruthy();
    expect(res3.journal.bots["proj:secret-finance"]?.bot_id).not.toBe(alphaBetaBotId);
  });

  it("refuses workspace_ui step when getWorkspaceUI fails so existing folder pins are never wiped", async () => {
    const demo = await createEmptyDemoStore();
    // Seed an existing user folder pin on the server before onboarding runs
    await demo.patchWorkspaceUI({
      pinned_items: [
        {
          id: "pin-user-existing",
          kind: "folder",
          label: "Important Work",
          path: "/Users/mikhail/important-work",
          env_id: "mac-1",
          pinned_by: "user",
          created_at: "2026-12-10T00:00:00Z",
        },
      ],
    });

    const completeOnboardingSettings = vi.fn(async () => undefined);
    const patchWorkspaceUISpy = vi.spyOn(demo, "patchWorkspaceUI");
    let failGetUi = true;
    const origGetUi = demo.getWorkspaceUI.bind(demo);
    const botsClient = {
      ...demo,
      getWorkspaceUI: vi.fn(async () => {
        if (failGetUi) {
          throw new Error("HTTP 503: workspace UI read failed");
        }
        return origGetUi();
      }),
      patchWorkspaceUI: patchWorkspaceUISpy,
    };

    const quiz = createDefaultQuizAnswers();
    const proposal = buildFallbackOnboardingProposal({
      manifests: [MANIFEST],
      quiz: { ...quiz, team_split: "lean" },
      connected_ai_sources: [],
      connected_environments: [{ id: "env-box-142", label: "uno-work", kind: "cloud_vm", box_id: 142 }],
      connected_connectors: [],
      existing_bot_ids: [],
    });
    const selections = buildInitialReviewSelections(proposal);

    // Run 1: getWorkspaceUI fails → MUST NOT call patchWorkspaceUI, MUST NOT mark complete
    const run1 = await applyOnboardingProposal({
      proposal,
      selections,
      quiz,
      manifests: [MANIFEST],
      deps: {
        botsClient,
        completeOnboardingSettings,
        refreshUi: async () => undefined,
      },
    });
    expect(run1.completed).toBe(false);
    expect(run1.journal.workspace_ui_done).toBe(false);
    expect(patchWorkspaceUISpy).not.toHaveBeenCalled();
    expect(completeOnboardingSettings).not.toHaveBeenCalled();
    expect(run1.warnings.some((w) => w.includes("Workspace UI"))).toBe(true);
    // Existing pin is still intact on the server
    const uiAfterFailure = await origGetUi();
    expect(uiAfterFailure.pinned_items?.map((p) => p.id)).toEqual(["pin-user-existing"]);

    // Run 2: getWorkspaceUI recovers → merges new pins WITH existing pin and completes
    failGetUi = false;
    const run2 = await applyOnboardingProposal({
      proposal,
      selections,
      quiz,
      manifests: [MANIFEST],
      deps: {
        botsClient,
        completeOnboardingSettings,
        refreshUi: async () => undefined,
      },
    });
    expect(run2.completed).toBe(true);
    expect(run2.journal.workspace_ui_done).toBe(true);
    expect(completeOnboardingSettings).toHaveBeenCalledTimes(1);
    const uiAfterRecovery = await origGetUi();
    expect(uiAfterRecovery.pinned_items?.some((p) => p.id === "pin-user-existing")).toBe(true);
    expect((uiAfterRecovery.pinned_items?.length ?? 0)).toBeGreaterThan(1);
  });
});
