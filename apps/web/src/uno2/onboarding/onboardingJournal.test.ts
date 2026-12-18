import { describe, expect, it, vi } from "vitest";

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
import { ALL_ONBOARDING_BOT_STEPS } from "./onboardingJournal";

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

    let failFirstUpdate = true;
    const origUpdateBot = demo.updateBot.bind(demo);
    const botsClient = {
      ...demo,
      requestEndpoint: recordEndpoint as unknown as NonNullable<typeof demo.requestEndpoint>,
      updateBot: vi.fn(async (botId: string, patch: Parameters<typeof demo.updateBot>[1]) => {
        if (failFirstUpdate) {
          failFirstUpdate = false;
          throw new Error("Simulated network drop right after createBot");
        }
        return origUpdateBot(botId, patch);
      }),
    };

    const quiz = createDefaultQuizAnswers();
    const proposal = buildFallbackOnboardingProposal({
      manifests: [MANIFEST],
      quiz: { ...quiz, team_split: "lean" },
      connected_ai_sources: [],
      connected_environments: [{ id: "env-box-395", label: "uno-work", kind: "cloud_vm", box_id: 395 }],
      connected_connectors: ["gmail"],
      existing_bot_ids: [],
    });
    const selections = buildInitialReviewSelections(proposal);

    // Attempt 1 crashes immediately after creating the first (main) bot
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
    ).rejects.toThrow("Simulated network drop right after createBot");

    // Bot 1 exists and was checkpointed in the journal with 0 completed steps
    const botsAfterCrash = await demo.listBots();
    expect(botsAfterCrash).toHaveLength(1);
    const firstBotId = botsAfterCrash[0]!.id;
    const journalAfterCrash = await demo.getOnboardingJournal?.();
    expect(journalAfterCrash?.bots["main"]?.bot_id).toBe(firstBotId);
    expect(journalAfterCrash?.bots["main"]?.completed_steps).toEqual([]);
    expect(journalAfterCrash?.completed_at).toBeNull();
    expect(completeOnboardingSettings).not.toHaveBeenCalled();

    // Attempt 2 retries: MUST recognize firstBotId via journal (NOT skip it as a pre-existing human bot!)
    // and MUST finish its profile, memory, schedules, docs, welcome dialog, shortcut, and specialist bots.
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
    const finalJournal = await demo.getOnboardingJournal?.();
    expect(finalJournal?.completed_at).toBeTruthy();
    for (const step of ALL_ONBOARDING_BOT_STEPS) {
      expect(finalJournal?.bots["main"]?.completed_steps).toContain(step);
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
    expect(run1.completed).toBe(false);
    expect(completeOnboardingSettings).not.toHaveBeenCalled();
    expect(run1.journal.completed_at).toBeNull();
    expect(run1.journal.bots[skippedBot.temp_id.toLowerCase()]?.status).toBe("skipped_by_user");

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
