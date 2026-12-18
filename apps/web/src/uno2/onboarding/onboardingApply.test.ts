import type { ProjectId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vitest";

import { createDemoFluidBotsStore } from "../fluidBotsDemo";
import { applyOnboardingProposal, buildInitialReviewSelections } from "./onboardingApply";
import {
  buildFallbackOnboardingProposal,
  createDefaultQuizAnswers,
  type OnboardingScanManifestV1,
} from "./onboardingContract";
import {
  canContinueFromAiStep,
  detectShortcutConflicts,
  shortcutFromKeyboardEvent,
} from "./useOnboardingWizard";

const MANIFEST: OnboardingScanManifestV1 = {
  schema_version: 1,
  environment_id: "mac-1",
  environment_label: "MacBook",
  environment_kind: "mac",
  scanned_at: "2026-12-16T10:00:00Z",
  duration_ms: 800,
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
    sensitive_files_skipped: 3,
    secrets_redacted_count: 0,
    payload_bytes: 512,
  },
};

describe("applyOnboardingProposal & wizard state helpers", () => {
  it("writes strictly to standard primitives with allowed_secrets={} and is idempotent on retry", async () => {
    const demo = createDemoFluidBotsStore();
    // Start from an empty workspace (brand-new user with no pre-existing bots)
    for (const seeded of await demo.listBots()) {
      await demo.deleteBot(seeded.id);
    }
    const recordEndpoint = vi.fn(async () => ({ ok: true }));
    const botsClient = {
      ...demo,
      requestEndpoint: recordEndpoint as unknown as NonNullable<typeof demo.requestEndpoint>,
    };
    const updateBotSpy = vi.spyOn(botsClient, "updateBot");
    const enableProjectSync = vi.fn(async () => undefined);
    const registerDesktopShortcut = vi.fn(async () => undefined);
    const completeOnboardingSettings = vi.fn(async () => undefined);
    const syncProactivePreferences = vi.fn(async () => undefined);

    const quiz = createDefaultQuizAnswers();
    const proposal = buildFallbackOnboardingProposal({
      manifests: [MANIFEST],
      quiz,
      connected_ai_sources: [],
      connected_environments: [{ id: "mac-1", label: "MacBook", kind: "mac" }],
      connected_connectors: ["gmail"],
      existing_bot_ids: [],
    });
    const selections = buildInitialReviewSelections(proposal);

    const first = await applyOnboardingProposal({
      proposal,
      selections,
      quiz,
      rerun: false,
      deps: {
        botsClient,
        enableProjectSync,
        findLocalProjectIdByPath: (p) =>
          p === "/Users/mikhail/uno-project" ? ("proj-1" as ProjectId) : null,
        registerDesktopShortcut,
        completeOnboardingSettings,
        syncProactivePreferences,
        refreshUi: async () => undefined,
      },
    });

    expect(first.syncedProjectCount).toBe(1);
    expect(enableProjectSync).toHaveBeenCalledWith("proj-1");
    expect(first.createdBotIds.length).toBe(proposal.bots.length);
    expect(first.starterDocId).toBeTruthy();
    expect(first.widgetDocId).toBeTruthy();
    expect(completeOnboardingSettings).toHaveBeenCalledTimes(1);
    expect(syncProactivePreferences).toHaveBeenCalledTimes(1);
    expect(registerDesktopShortcut).toHaveBeenCalled();

    // Every single bot written MUST enforce allowed_secrets: {}
    for (const call of updateBotSpy.mock.calls) {
      expect(call[1]?.allowed_secrets).toEqual({});
    }

    // Welcome interactive HTML message was recorded on the main bot
    expect(recordEndpoint).toHaveBeenCalledWith(
      `/v1/bots/${encodeURIComponent(first.mainBotId)}/messages/record`,
      expect.objectContaining({ method: "POST" }),
    );

    const botsAfterFirst = await botsClient.listBots();
    const docsAfterFirst = await botsClient.listDocs(first.mainBotId);
    const schedulesAfterFirst = await botsClient.listSchedules(first.mainBotId);

    // Retry the exact same run (rerun: false) → idempotent, zero duplicate bots/docs/schedules
    await applyOnboardingProposal({
      proposal,
      selections,
      quiz,
      rerun: false,
      deps: {
        botsClient,
        completeOnboardingSettings,
        refreshUi: async () => undefined,
      },
    });

    expect((await botsClient.listBots()).length).toBe(botsAfterFirst.length);
    expect((await botsClient.listDocs(first.mainBotId)).length).toBe(docsAfterFirst.length);
    expect((await botsClient.listSchedules(first.mainBotId)).length).toBe(
      schedulesAfterFirst.length,
    );
  });

  it("preserves existing real bots and pins in additive rerun=true mode", async () => {
    const demo = createDemoFluidBotsStore();
    const existingBefore = await demo.listBots();
    const existingIds = existingBefore.map((b) => b.id);

    const quiz = createDefaultQuizAnswers();
    const proposal = buildFallbackOnboardingProposal({
      manifests: [],
      quiz: { ...quiz, team_split: "lean" },
      connected_ai_sources: [],
      connected_environments: [],
      connected_connectors: [],
      existing_bot_ids: existingIds,
    });
    const selections = buildInitialReviewSelections(proposal);

    await applyOnboardingProposal({
      proposal,
      selections,
      quiz,
      rerun: true,
      deps: {
        botsClient: demo,
        refreshUi: async () => undefined,
      },
    });

    const existingNames = new Set(existingBefore.map((b) => b.name.trim().toLowerCase()));
    const newlyProposedCount = proposal.bots.filter(
      (b) => !existingNames.has(b.name.trim().toLowerCase()),
    ).length;
    const botsAfter = await demo.listBots();
    for (const id of existingIds) {
      expect(botsAfter.some((b) => b.id === id)).toBe(true);
    }
    expect(botsAfter.length).toBe(existingBefore.length + newlyProposedCount);
  });

  it("enforces Step 1 AI hard gate and detects duplicate shortcuts cleanly", () => {
    expect(
      canContinueFromAiStep({ unoAiReady: false, readyPlansCount: 0, readyKeysCount: 0 }),
    ).toBe(false);
    expect(canContinueFromAiStep({ unoAiReady: true, readyPlansCount: 0, readyKeysCount: 0 })).toBe(
      true,
    );
    expect(
      canContinueFromAiStep({ unoAiReady: false, readyPlansCount: 1, readyKeysCount: 0 }),
    ).toBe(true);

    const conflicts = detectShortcutConflicts({
      a: {
        included: true,
        name: "Uno",
        role: "Main",
        projects: [],
        allowed_computers: [],
        connectors: [],
        modelPick: null,
        shortcut: "Alt+1",
      },
      b: {
        included: true,
        name: "Code",
        role: "Dev",
        projects: [],
        allowed_computers: [],
        connectors: [],
        modelPick: null,
        shortcut: "alt+1",
      },
      c: {
        included: false,
        name: "Disabled",
        role: "Off",
        projects: [],
        allowed_computers: [],
        connectors: [],
        modelPick: null,
        shortcut: "Alt+1",
      },
    });
    expect(conflicts["a"]).toEqual(["b"]);
    expect(conflicts["b"]).toEqual(["a"]);
    expect(conflicts["c"]).toBeUndefined();

    expect(
      shortcutFromKeyboardEvent({
        key: "2",
        altKey: true,
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
      } as KeyboardEvent),
    ).toBe("Alt+2");
    expect(
      shortcutFromKeyboardEvent({
        key: "a",
        altKey: false,
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
      } as KeyboardEvent),
    ).toBeNull();
  });

  it("registers chosen bot shortcuts through desktopBridge.summon.setShortcuts while preserving existing config", async () => {
    const demo = createDemoFluidBotsStore();
    const currentConfig = {
      enabled: true,
      toggleShortcut: "right-option",
      voiceShortcut: "",
      screenShortcut: "ctrl+shift+space",
      botShortcuts: { cooper: ["alt+c"] } as Record<string, string | readonly string[]>,
      shortcutGestures: {},
    };
    const getState = vi.fn(async () => ({
      shortcuts: currentConfig,
      registrations: [],
      metrics: { lastOpenMs: null, avgOpenMs: null, sampleCount: 0 },
      permissions: { screen: "granted" as const, microphone: "granted" as const },
    }));
    const setShortcuts = vi.fn(async (next: typeof currentConfig) => ({
      shortcuts: next,
      registrations: [],
      metrics: { lastOpenMs: null, avgOpenMs: null, sampleCount: 0 },
      permissions: { screen: "granted" as const, microphone: "granted" as const },
    }));

    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = {
      desktopBridge: {
        summon: { getState, setShortcuts },
      },
    };

    try {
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

      const res = await applyOnboardingProposal({
        proposal,
        selections,
        quiz,
        rerun: false,
        deps: {
          botsClient: demo,
          refreshUi: async () => undefined,
        },
      });

      expect(getState).toHaveBeenCalledTimes(1);
      expect(setShortcuts).toHaveBeenCalledTimes(1);
      const savedConfig = setShortcuts.mock.calls[0]?.[0];
      expect(savedConfig?.toggleShortcut).toBe("right-option");
      expect(savedConfig?.screenShortcut).toBe("ctrl+shift+space");
      expect(savedConfig?.botShortcuts["cooper"]).toEqual(["alt+c"]);
      const engineerBot = proposal.bots.find((b) => !b.is_main);
      expect(engineerBot).toBeDefined();
      const engineerId = res.botIdByTempId[engineerBot!.temp_id];
      expect(engineerId).toBeTruthy();
      expect(savedConfig?.botShortcuts[engineerId!]).toEqual(["alt+2"]);
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    }
  });

  it("creates a local project before enabling sync when a scanned folder is not yet registered", async () => {
    const demo = createDemoFluidBotsStore();
    const callOrder: string[] = [];
    const createLocalProject = vi.fn(
      async (input: { readonly path: string; readonly title: string; readonly environmentId: string }) => {
        callOrder.push(`create:${input.path}`);
        return "proj-created-1" as ProjectId;
      },
    );
    const enableProjectSync = vi.fn(async (projectId: ProjectId) => {
      callOrder.push(`sync:${projectId}`);
    });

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

    const res = await applyOnboardingProposal({
      proposal,
      selections,
      quiz,
      rerun: false,
      deps: {
        botsClient: demo,
        findLocalProjectIdByPath: () => null,
        createLocalProject,
        enableProjectSync,
        refreshUi: async () => undefined,
      },
    });

    expect(createLocalProject).toHaveBeenCalledWith({
      path: "/Users/mikhail/uno-project",
      title: "uno-project",
      environmentId: "mac-1",
    });
    expect(enableProjectSync).toHaveBeenCalledWith("proj-created-1");
    expect(callOrder).toEqual(["create:/Users/mikhail/uno-project", "sync:proj-created-1"]);
    expect(res.syncedProjectCount).toBe(1);
  });

  it("never modifies an existing bot on rerun=false and only adds projects/computers without clearing secrets on rerun=true", async () => {
    const demo = createDemoFluidBotsStore();
    await demo.updateBot("uno", {
      role: "My custom founder role",
      instruction: "Keep my custom instruction intact",
      projects: ["existing-proj"],
      allowed_computers: ["computer:existing-box"],
      connectors: ["notion", "slack"],
      allowed_secrets: { "existing-proj": ["STRIPE_KEY", "DB_URL"] },
    });
    const updateBotSpy = vi.spyOn(demo, "updateBot");

    const quiz = createDefaultQuizAnswers();
    const proposal = buildFallbackOnboardingProposal({
      manifests: [MANIFEST],
      quiz: { ...quiz, team_split: "lean" },
      connected_ai_sources: [],
      connected_environments: [
        { id: "env-box-395", label: "uno-work", kind: "cloud_vm", box_id: 395 },
      ],
      connected_connectors: ["gmail"],
      existing_bot_ids: ["uno"],
    });
    const selections = buildInitialReviewSelections(proposal);

    // 1. Not an explicit rerun: existing bot "Uno" must not be touched at all
    await applyOnboardingProposal({
      proposal,
      selections,
      quiz,
      rerun: false,
      deps: {
        botsClient: demo,
        refreshUi: async () => undefined,
      },
    });

    const unoCallsFirst = updateBotSpy.mock.calls.filter(([botId]) => botId === "uno");
    expect(unoCallsFirst).toHaveLength(0);
    const unoAfterFirst = (await demo.listBots()).find((b) => b.id === "uno");
    expect(unoAfterFirst?.role).toBe("My custom founder role");
    expect(unoAfterFirst?.instruction).toBe("Keep my custom instruction intact");
    expect(unoAfterFirst?.projects).toEqual(["existing-proj"]);
    expect(unoAfterFirst?.allowed_computers).toEqual(["computer:existing-box"]);
    expect(unoAfterFirst?.connectors).toEqual(["notion", "slack"]);
    expect(unoAfterFirst?.allowed_secrets).toEqual({
      "existing-proj": ["STRIPE_KEY", "DB_URL"],
    });

    updateBotSpy.mockClear();

    // 2. Explicit rerun=true: only add missing projects/computers, never overwrite fields or clear secrets
    await applyOnboardingProposal({
      proposal,
      selections,
      quiz,
      rerun: true,
      deps: {
        botsClient: demo,
        refreshUi: async () => undefined,
      },
    });

    const botsAfterRerun = await demo.listBots();
    expect(botsAfterRerun.some((b) => b.name === "Uno (New)")).toBe(false);

    const unoCallsRerun = updateBotSpy.mock.calls.filter(([botId]) => botId === "uno");
    expect(unoCallsRerun).toHaveLength(1);
    const rerunPatch = unoCallsRerun[0]?.[1];
    expect(rerunPatch).not.toHaveProperty("allowed_secrets");
    expect(rerunPatch).not.toHaveProperty("role");
    expect(rerunPatch).not.toHaveProperty("instruction");
    expect(rerunPatch).not.toHaveProperty("connectors");

    const unoAfterRerun = botsAfterRerun.find((b) => b.id === "uno");
    expect(unoAfterRerun?.role).toBe("My custom founder role");
    expect(unoAfterRerun?.instruction).toBe("Keep my custom instruction intact");
    expect(unoAfterRerun?.connectors).toEqual(["notion", "slack"]);
    expect(unoAfterRerun?.allowed_secrets).toEqual({
      "existing-proj": ["STRIPE_KEY", "DB_URL"],
    });
    expect(unoAfterRerun?.projects).toEqual(["existing-proj", "uno-project"]);
    expect(unoAfterRerun?.allowed_computers).toContain("computer:existing-box");
    expect(unoAfterRerun?.allowed_computers).toContain("computer:395");
  });

  it("writes workspace_paths (project slug -> folder) from scan results onto new bots and additively on rerun", async () => {
    const demo = createDemoFluidBotsStore();
    await demo.updateBot("uno", {
      projects: ["uno-project"],
      workspace_paths: { "uno-project": "~/custom/uno-project" },
    });

    const manifestWithTwo: OnboardingScanManifestV1 = {
      ...MANIFEST,
      projects: [
        ...MANIFEST.projects,
        {
          slug: "extra-repo",
          name: "extra-repo",
          path: "/Users/mikhail/code/extra-repo",
          auto_sync_eligible: true,
          session_count_30d: 4,
          git_remote: "github.com/uno/extra-repo",
          stack_hints: ["Go"],
          recent_commits: [],
          readme_excerpt: null,
        },
      ],
    };

    const quiz = createDefaultQuizAnswers();
    const proposal = buildFallbackOnboardingProposal({
      manifests: [manifestWithTwo],
      quiz: { ...quiz, team_split: "lean" },
      connected_ai_sources: [],
      connected_environments: [{ id: "mac-1", label: "MacBook", kind: "mac" }],
      connected_connectors: [],
      existing_bot_ids: ["uno"],
    });
    const selections = buildInitialReviewSelections(proposal);

    const first = await applyOnboardingProposal({
      proposal,
      selections,
      quiz,
      manifests: [manifestWithTwo],
      rerun: false,
      deps: {
        botsClient: demo,
        refreshUi: async () => undefined,
      },
    });

    const engineerProposed = proposal.bots.find((b) => !b.is_main);
    expect(engineerProposed).toBeDefined();
    const engineerId = first.botIdByTempId[engineerProposed!.temp_id];
    const botsAfterFirst = await demo.listBots();
    const engineer = botsAfterFirst.find((b) => b.id === engineerId);
    expect(engineer?.workspace_paths).toEqual({
      "uno-project": "/Users/mikhail/uno-project",
      "extra-repo": "/Users/mikhail/code/extra-repo",
    });

    // Explicit rerun adds missing workspace_paths on existing bot without overwriting existing path
    await applyOnboardingProposal({
      proposal,
      selections,
      quiz,
      manifests: [manifestWithTwo],
      rerun: true,
      deps: {
        botsClient: demo,
        refreshUi: async () => undefined,
      },
    });

    const unoAfterRerun = (await demo.listBots()).find((b) => b.id === "uno");
    expect(unoAfterRerun?.workspace_paths).toEqual({
      "uno-project": "~/custom/uno-project",
      "extra-repo": "/Users/mikhail/code/extra-repo",
    });
  });

  it("drops projects missing path in manifests and proposals without crashing apply", async () => {
    const demo = createDemoFluidBotsStore();
    const quiz = createDefaultQuizAnswers();
    const baseProposal = buildFallbackOnboardingProposal({
      manifests: [MANIFEST],
      quiz: { ...quiz, team_split: "lean" },
      connected_ai_sources: [],
      connected_environments: [{ id: "mac-1", label: "MacBook", kind: "mac" }],
      connected_connectors: [],
      existing_bot_ids: ["uno"],
    });
    const brokenManifest = {
      ...MANIFEST,
      projects: [
        { ...MANIFEST.projects[0]!, slug: "no-path", path: undefined as unknown as string },
        ...MANIFEST.projects,
      ],
    };
    const brokenProposal = {
      ...baseProposal,
      projects: [
        { ...baseProposal.projects[0]!, slug: "no-path", path: undefined as unknown as string },
        ...baseProposal.projects,
      ],
    };
    const selections = buildInitialReviewSelections(brokenProposal);
    const enableProjectSync = vi.fn(async () => undefined);

    await expect(
      applyOnboardingProposal({
        proposal: brokenProposal,
        selections,
        quiz,
        manifests: [brokenManifest],
        rerun: false,
        deps: {
          botsClient: demo,
          findLocalProjectIdByPath: (p) =>
            p === "/Users/mikhail/uno-project" ? ("proj-1" as ProjectId) : null,
          enableProjectSync,
          refreshUi: async () => undefined,
        },
      }),
    ).resolves.toMatchObject({ syncedProjectCount: 1 });
    expect(enableProjectSync).toHaveBeenCalledTimes(1);
  });

  it("handles bot name collisions safely: leaves ambiguous existing bots untouched, splits duplicate proposal names, and updates from fresh data", async () => {
    const demo = createDemoFluidBotsStore();
    // Create two existing bots whose names collide ignoring case & whitespace
    const dupA = await demo.createBot({
      name: "Engineer",
      emoji: "🛠️",
      role: "Existing A",
      projects: ["proj-a"],
      allowed_computers: ["computer:1"],
    });
    const dupB = await demo.createBot({
      name: "  engineer  ",
      emoji: "⚙️",
      role: "Existing B",
      projects: ["proj-b"],
      allowed_computers: ["computer:2"],
    });
    // Also a unique bot whose data changes concurrently before rerun update
    const uniqueBot = await demo.createBot({
      name: "Ops Bot",
      emoji: "📋",
      role: "Existing Ops",
      projects: ["old-proj"],
      allowed_computers: ["computer:10"],
    });

    const quiz = createDefaultQuizAnswers();
    const baseProposal = buildFallbackOnboardingProposal({
      manifests: [MANIFEST],
      quiz: { ...quiz, team_split: "lean" },
      connected_ai_sources: [],
      connected_environments: [{ id: "env-box-395", label: "uno-work", kind: "cloud_vm", box_id: 395 }],
      connected_connectors: [],
      existing_bot_ids: [],
    });

    const templateBot = baseProposal.bots.find((b) => !b.is_main)!;
    const proposal = {
      ...baseProposal,
      bots: [
        baseProposal.bots[0]!, // Uno (exists uniquely)
        { ...templateBot, temp_id: "eng-1", name: "Engineer" }, // collides with dupA & dupB
        { ...templateBot, temp_id: "new-a", name: "Researcher" },
        { ...templateBot, temp_id: "new-b", name: "  researcher " }, // duplicate within proposal
        { ...templateBot, temp_id: "ops-1", name: "Ops Bot" }, // exists uniquely; concurrent edit below
      ],
    };
    const selections = buildInitialReviewSelections(proposal);

    // Simulate a concurrent edit to "Ops Bot" happening right after Step 2's initial listBots()
    let listCalls = 0;
    const origListBots = demo.listBots.bind(demo);
    const wrappedClient = {
      ...demo,
      listBots: vi.fn(async () => {
        listCalls += 1;
        const list = await origListBots();
        if (listCalls === 1) {
          // Mutate Ops Bot in the underlying store right after initial snapshot is taken
          await demo.updateBot(uniqueBot.id, {
            projects: ["old-proj", "concurrently-added-proj"],
          });
        }
        return list;
      }),
    };
    const updateBotSpy = vi.spyOn(wrappedClient, "updateBot");

    const res = await applyOnboardingProposal({
      proposal,
      selections,
      quiz,
      manifests: [MANIFEST],
      rerun: true,
      deps: {
        botsClient: wrappedClient,
        refreshUi: async () => undefined,
      },
    });

    // 1. Ambiguous existing bots ("Engineer" and "  engineer  ") must NOT be touched at all
    expect(updateBotSpy.mock.calls.filter(([id]) => id === dupA.id || id === dupB.id)).toHaveLength(
      0,
    );
    const createdEngId = res.botIdByTempId["eng-1"];
    expect(createdEngId).toBeTruthy();
    expect(createdEngId).not.toBe(dupA.id);
    expect(createdEngId).not.toBe(dupB.id);
    const allBots = await origListBots();
    const createdEng = allBots.find((b) => b.id === createdEngId);
    expect(createdEng?.name).toBe("Engineer 2");

    // 2. Duplicate proposed names ("Researcher" & "  researcher ") must become two distinct bots
    const resAId = res.botIdByTempId["new-a"];
    const resBId = res.botIdByTempId["new-b"];
    expect(resAId).toBeTruthy();
    expect(resBId).toBeTruthy();
    expect(resAId).not.toBe(resBId);
    expect(allBots.find((b) => b.id === resAId)?.name).toBe("Researcher");
    expect(allBots.find((b) => b.id === resBId)?.name).toBe("researcher 2");

    // 3. Rerun update on "Ops Bot" must build from fresh data and keep "concurrently-added-proj"
    const opsAfter = allBots.find((b) => b.id === uniqueBot.id);
    expect(opsAfter?.projects).toContain("old-proj");
    expect(opsAfter?.projects).toContain("concurrently-added-proj");
    expect(opsAfter?.projects).toContain("uno-project");
  });

  it("does not touch existing bot memory, schedules, shortcuts, docs, or welcome message on rerun=true", async () => {
    const demo = createDemoFluidBotsStore();
    const recordEndpoint = vi.fn(async (_path: string, _init?: RequestInit) => ({ ok: true }));
    const botsClient = {
      ...demo,
      requestEndpoint: recordEndpoint as unknown as NonNullable<typeof demo.requestEndpoint>,
    };
    const addMemorySpy = vi.spyOn(botsClient, "addMemoryFact");
    const createScheduleSpy = vi.spyOn(botsClient, "createSchedule");
    const createDocSpy = vi.spyOn(botsClient, "createDoc");

    const currentConfig = {
      enabled: true,
      toggleShortcut: "right-option",
      voiceShortcut: "",
      screenShortcut: "",
      botShortcuts: { uno: ["alt+u"] } as Record<string, string | readonly string[]>,
      shortcutGestures: {},
    };
    const getState = vi.fn(async () => ({
      shortcuts: currentConfig,
      registrations: [],
      metrics: { lastOpenMs: null, avgOpenMs: null, sampleCount: 0 },
      permissions: { screen: "granted" as const, microphone: "granted" as const },
    }));
    const setShortcuts = vi.fn(async (next: typeof currentConfig) => ({
      shortcuts: next,
      registrations: [],
      metrics: { lastOpenMs: null, avgOpenMs: null, sampleCount: 0 },
      permissions: { screen: "granted" as const, microphone: "granted" as const },
    }));

    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = {
      desktopBridge: { summon: { getState, setShortcuts } },
    };

    try {
      const quiz = createDefaultQuizAnswers();
      const proposal = buildFallbackOnboardingProposal({
        manifests: [MANIFEST],
        quiz: { ...quiz, team_split: "lean" },
        connected_ai_sources: [],
        connected_environments: [
          { id: "env-box-395", label: "uno-work", kind: "cloud_vm", box_id: 395 },
        ],
        connected_connectors: [],
        existing_bot_ids: ["uno"],
      });
      const selections = buildInitialReviewSelections(proposal);

      const res = await applyOnboardingProposal({
        proposal,
        selections,
        quiz,
        manifests: [MANIFEST],
        rerun: true,
        deps: {
          botsClient,
          refreshUi: async () => undefined,
        },
      });

      // Existing bot "uno" must NOT get memory facts, schedules, docs, welcome dialog, or shortcut changes
      expect(addMemorySpy.mock.calls.filter(([id]) => id === "uno")).toHaveLength(0);
      expect(createScheduleSpy.mock.calls.filter(([id]) => id === "uno")).toHaveLength(0);
      expect(createDocSpy.mock.calls.filter(([id]) => id === "uno")).toHaveLength(0);
      expect(
        recordEndpoint.mock.calls.filter(([path]) => String(path).includes("/v1/bots/uno/")),
      ).toHaveLength(0);

      // Existing shortcut for "uno" MUST remain ["alt+u"], untouched
      const savedConfig = setShortcuts.mock.calls[0]?.[0];
      expect(savedConfig?.botShortcuts["uno"]).toEqual(["alt+u"]);

      // Existing bot "uno" still received additive project, computer, and workspace_paths
      const unoAfter = (await botsClient.listBots()).find((b) => b.id === "uno");
      expect(unoAfter?.projects).toContain("uno-project");
      expect(unoAfter?.allowed_computers).toContain("computer:395");

      // Newly created specialist bot in the same rerun STILL got its memory & shortcut
      const engineerTemp = proposal.bots.find((b) => !b.is_main)!;
      const engineerId = res.botIdByTempId[engineerTemp.temp_id]!;
      expect(addMemorySpy.mock.calls.some(([id]) => id === engineerId)).toBe(true);
      expect(savedConfig?.botShortcuts[engineerId]).toEqual(["alt+2"]);
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    }
  });

  it("does not add docs/widget/welcome to an existing main bot or overwrite bot order and Home layout on rerun=false", async () => {
    const demo = createDemoFluidBotsStore();
    await demo.patchWorkspaceUI({
      preset: "minimal",
      bot_order: ["cooper", "uno"],
    });
    const uiBefore = await demo.getWorkspaceUI();

    const recordEndpoint = vi.fn(async (_path: string, _init?: RequestInit) => ({ ok: true }));
    const botsClient = {
      ...demo,
      requestEndpoint: recordEndpoint as unknown as NonNullable<typeof demo.requestEndpoint>,
    };
    const createDocSpy = vi.spyOn(botsClient, "createDoc");
    const patchUiSpy = vi.spyOn(botsClient, "patchWorkspaceUI");

    const quiz = createDefaultQuizAnswers();
    const proposal = buildFallbackOnboardingProposal({
      manifests: [MANIFEST],
      quiz: { ...quiz, team_split: "lean" },
      connected_ai_sources: [],
      connected_environments: [{ id: "env-box-395", label: "uno-work", kind: "cloud_vm", box_id: 395 }],
      connected_connectors: [],
      existing_bot_ids: ["cooper", "uno"],
    });
    const selections = buildInitialReviewSelections(proposal);

    const res = await applyOnboardingProposal({
      proposal,
      selections,
      quiz,
      manifests: [MANIFEST],
      rerun: false,
      deps: {
        botsClient,
        refreshUi: async () => undefined,
      },
    });

    // Existing main bot "uno" must NOT get starter doc, mini-widget doc, or welcome dialog
    expect(res.starterDocId).toBeNull();
    expect(res.widgetDocId).toBeNull();
    expect(createDocSpy.mock.calls.filter(([id]) => id === "uno")).toHaveLength(0);
    expect(
      recordEndpoint.mock.calls.filter(([path]) => String(path).includes("/v1/bots/uno/")),
    ).toHaveLength(0);

    // Preset, Home blocks, and existing bot_order MUST NOT be changed when bots already existed
    const uiAfter = await botsClient.getWorkspaceUI();
    expect(uiAfter.preset).toBe("minimal");
    expect(uiAfter.home).toEqual(uiBefore.home);
    expect(uiAfter.bot_order?.slice(0, 2)).toEqual(["cooper", "uno"]);
    for (const call of patchUiSpy.mock.calls) {
      expect(call[0]).not.toHaveProperty("preset");
      expect(call[0]).not.toHaveProperty("home");
    }
  });
});
