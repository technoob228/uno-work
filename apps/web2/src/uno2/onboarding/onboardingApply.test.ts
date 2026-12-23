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
    const createBotSpy = vi.spyOn(botsClient, "createBot");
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

    // Every single bot created MUST enforce allowed_secrets: {} atomically (no second PATCH)
    expect(createBotSpy).toHaveBeenCalledTimes(proposal.bots.length);
    for (const call of createBotSpy.mock.calls) {
      expect(call[0]?.allowed_secrets).toEqual({});
      expect(call[0]?.idempotency_key).toMatch(/^onboarding:v1:/);
      expect(call[0]?.allowed_computers).not.toContain("*");
    }
    expect(updateBotSpy).not.toHaveBeenCalled();

    // Welcome interactive HTML message was recorded on the main bot
    expect(recordEndpoint).toHaveBeenCalledWith(
      `/v1/bots/${encodeURIComponent(first.mainBotId)}/messages/record`,
      expect.objectContaining({ method: "POST" }),
    );

    // The layout is setup's own: no "Preset: founder · Undo" row in the sidebar.
    const uiAfterFirst = await botsClient.getWorkspaceUI();
    expect(uiAfterFirst.version).toBeGreaterThan(1);
    expect(uiAfterFirst.changed_by).toMatchObject({ kind: "user", label: "Setup" });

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

  it("gives a new bot only the own computers that were shown and left on", async () => {
    const run = async (
      computers?: Parameters<typeof applyOnboardingProposal>[0]["computers"],
    ): Promise<readonly { allowed: readonly string[]; own: readonly string[] | undefined }[]> => {
      const demo = createDemoFluidBotsStore();
      const createBot = vi.spyOn(demo, "createBot");
      const quiz = createDefaultQuizAnswers();
      const proposal = buildFallbackOnboardingProposal({
        manifests: [MANIFEST],
        quiz,
        connected_ai_sources: [],
        connected_environments: [
          { id: "mac-1", label: "MacBook", kind: "mac", bot_hand_id: "computer:12" },
        ],
        connected_connectors: [],
        existing_bot_ids: [],
      });
      expect(proposal.bots.some((b) => b.allowed_computers.includes("computer:12"))).toBe(true);
      await applyOnboardingProposal({
        proposal,
        selections: buildInitialReviewSelections(proposal),
        quiz,
        ...(computers ? { computers } : {}),
        deps: { botsClient: demo, refreshUi: async () => undefined },
      });
      return createBot.mock.calls.map(([sent]) => ({
        allowed: sent.allowed_computers ?? [],
        own: sent.personal_mac_ids,
      }));
    };
    for (const bot of [...(await run()), ...(await run({ own: [], cloudHands: [] }))]) {
      expect(bot).toEqual({ allowed: ["ephemeral"], own: [] });
    }
    for (const bot of await run({ own: [{ id: "12" }], cloudHands: [] })) {
      expect(bot.allowed).toContain("computer:12");
      expect(bot.own).toEqual(["computer:12"]);
    }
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
      botShortcuts: { scout: ["alt+c"] } as Record<string, string | readonly string[]>,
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
      expect(savedConfig?.botShortcuts["scout"]).toEqual(["alt+c"]);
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

  it("never modifies a human bot (not in journal) even on rerun=true, and leaves the bots an earlier setup made exactly as they are", async () => {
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
        { id: "env-box-142", label: "uno-work", kind: "cloud_vm", box_id: 142 },
      ],
      connected_connectors: ["gmail"],
      existing_bot_ids: ["uno"],
    });
    const selections = buildInitialReviewSelections(proposal);

    // 1. Human bot "Uno" (no journal entry): untouched on rerun=false, skipped without numbered duplicate
    const first = await applyOnboardingProposal({
      proposal,
      selections,
      quiz,
      manifests: [MANIFEST],
      rerun: false,
      deps: {
        botsClient: demo,
        refreshUi: async () => undefined,
      },
    });

    expect(first.skippedBots).toEqual(["Uno"]);
    expect(updateBotSpy.mock.calls.filter(([botId]) => botId === "uno")).toHaveLength(0);
    const unoAfterFirst = (await demo.listBots()).find((b) => b.id === "uno");
    expect(unoAfterFirst?.role).toBe("My custom founder role");
    expect(unoAfterFirst?.instruction).toBe("Keep my custom instruction intact");
    expect(unoAfterFirst?.projects).toEqual(["existing-proj"]);
    expect(unoAfterFirst?.allowed_computers).toEqual(["computer:existing-box"]);
    expect(unoAfterFirst?.connectors).toEqual(["notion", "slack"]);
    expect(unoAfterFirst?.allowed_secrets).toEqual({
      "existing-proj": ["STRIPE_KEY", "DB_URL"],
    });

    // Customize the journal-owned specialist bot created in run 1 (simulate user edits + secrets)
    const engineerTemp = proposal.bots.find((b) => !b.is_main)!;
    const engineerId = first.botIdByTempId[engineerTemp.temp_id]!;
    await demo.updateBot(engineerId, {
      role: "User customized engineer role",
      instruction: "User custom engineer prompt",
      connectors: ["github", "notion"],
      allowed_secrets: { "uno-project": ["STRIPE_KEY"] },
    });

    const engBeforeRerun = (await demo.listBots()).find((b) => b.id === engineerId);
    updateBotSpy.mockClear();

    // 2. Explicit rerun=true with a newly discovered project & computer:
    //    - Human bot "Uno" is STILL untouched and NOT duplicated
    //    - Journal-owned "Engineer" keeps the projects, computers and folders the person left it
    const expandedManifest: OnboardingScanManifestV1 = {
      ...MANIFEST,
      projects: [
        ...MANIFEST.projects,
        {
          slug: "billing-api",
          name: "billing-api",
          path: "/Users/mikhail/billing-api",
          auto_sync_eligible: true,
          session_count_30d: 6,
          git_remote: "github.com/uno/billing-api",
          stack_hints: ["Go"],
          recent_commits: [],
          readme_excerpt: null,
        },
      ],
    };
    const rerunProposal = buildFallbackOnboardingProposal({
      manifests: [expandedManifest],
      quiz: { ...quiz, team_split: "lean" },
      connected_ai_sources: [],
      connected_environments: [
        { id: "env-box-142", label: "uno-work", kind: "cloud_vm", box_id: 142 },
        { id: "env-box-900", label: "prod-box", kind: "cloud_vm", box_id: 900 },
      ],
      connected_connectors: ["gmail"],
      existing_bot_ids: ["uno"],
    });
    const rerunSelections = buildInitialReviewSelections(rerunProposal);

    const rerunRes = await applyOnboardingProposal({
      proposal: rerunProposal,
      selections: rerunSelections,
      quiz,
      manifests: [expandedManifest],
      rerun: true,
      deps: {
        botsClient: demo,
        refreshUi: async () => undefined,
      },
    });

    const botsAfterRerun = await demo.listBots();
    expect(botsAfterRerun.some((b) => b.name === "Uno (New)" || b.name === "Uno 2")).toBe(false);
    expect(rerunRes.skippedBots).toEqual(["Uno"]);

    // Human bot "uno" was NEVER modified even on rerun=true
    expect(updateBotSpy.mock.calls.filter(([botId]) => botId === "uno")).toHaveLength(0);
    const unoAfterRerun = botsAfterRerun.find((b) => b.id === "uno");
    expect(unoAfterRerun?.projects).toEqual(["existing-proj"]);
    expect(unoAfterRerun?.allowed_secrets).toEqual({
      "existing-proj": ["STRIPE_KEY", "DB_URL"],
    });

    // Journal-owned "engineer": not a single write
    expect(updateBotSpy).not.toHaveBeenCalled();
    expect(botsAfterRerun.find((b) => b.id === engineerId)).toEqual(engBeforeRerun);
  });

  it("writes workspace_paths (project slug -> folder) from scan results onto new bots, and a rerun leaves the person's folders alone", async () => {
    const demo = createDemoFluidBotsStore();
    for (const seeded of await demo.listBots()) {
      await demo.deleteBot(seeded.id);
    }

    const quiz = createDefaultQuizAnswers();
    const firstProposal = buildFallbackOnboardingProposal({
      manifests: [MANIFEST],
      quiz: { ...quiz, team_split: "lean" },
      connected_ai_sources: [],
      connected_environments: [{ id: "mac-1", label: "MacBook", kind: "mac" }],
      connected_connectors: [],
      existing_bot_ids: [],
    });
    const firstSelections = buildInitialReviewSelections(firstProposal);

    const first = await applyOnboardingProposal({
      proposal: firstProposal,
      selections: firstSelections,
      quiz,
      manifests: [MANIFEST],
      rerun: false,
      deps: {
        botsClient: demo,
        refreshUi: async () => undefined,
      },
    });

    const engineerProposed = firstProposal.bots.find((b) => !b.is_main)!;
    const engineerId = first.botIdByTempId[engineerProposed.temp_id]!;
    expect((await demo.listBots()).find((b) => b.id === engineerId)?.workspace_paths).toEqual({
      "uno-project": "/Users/mikhail/uno-project",
    });

    // User customizes main bot's workspace_paths; a rerun that finds one more repo changes nothing
    await demo.updateBot(first.mainBotId, {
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
    const rerunProposal = buildFallbackOnboardingProposal({
      manifests: [manifestWithTwo],
      quiz: { ...quiz, team_split: "lean" },
      connected_ai_sources: [],
      connected_environments: [{ id: "mac-1", label: "MacBook", kind: "mac" }],
      connected_connectors: [],
      existing_bot_ids: [],
    });
    const rerunSelections = buildInitialReviewSelections(rerunProposal);

    await applyOnboardingProposal({
      proposal: rerunProposal,
      selections: rerunSelections,
      quiz,
      manifests: [manifestWithTwo],
      rerun: true,
      deps: {
        botsClient: demo,
        refreshUi: async () => undefined,
      },
    });

    const mainAfterRerun = (await demo.listBots()).find((b) => b.id === first.mainBotId);
    expect(mainAfterRerun?.workspace_paths).toEqual({
      "uno-project": "~/custom/uno-project",
    });
  });

  it.each([
    ["re-run from Settings", true],
    ["the first-run screen on a new computer", false],
  ])("a second setup (%s) leaves the person's bots and pins as they are", async (_, rerun) => {
    const demo = createDemoFluidBotsStore();
    for (const seeded of await demo.listBots()) await demo.deleteBot(seeded.id);
    const quiz = createDefaultQuizAnswers();
    const deps = { botsClient: demo, refreshUi: async () => undefined };
    const propose = (boxes: readonly number[]) =>
      buildFallbackOnboardingProposal({
        manifests: [MANIFEST],
        quiz: { ...quiz, team_split: "lean" },
        connected_ai_sources: [],
        connected_environments: boxes.map((box_id) => ({
          id: `env-${box_id}`,
          label: "box",
          kind: "cloud_vm" as const,
          box_id,
        })),
        connected_connectors: [],
        existing_bot_ids: [],
      });
    const setUp = (over: Partial<Parameters<typeof applyOnboardingProposal>[0]>) => {
      const proposal = propose([142]);
      return applyOnboardingProposal({
        proposal,
        selections: buildInitialReviewSelections(proposal),
        quiz,
        manifests: [MANIFEST],
        deps,
        ...over,
      });
    };
    const first = await setUp({ keepBotIds: new Set() });
    expect(first.completed).toBe(true);
    // The person takes their computer and projects away, and unpins the folders.
    for (const bot of await demo.listBots()) {
      await demo.updateBot(bot.id, {
        projects: [],
        workspace_paths: {},
        allowed_computers: ["ephemeral"],
      });
    }
    await demo.patchWorkspaceUI({ pinned_items: [] });
    const before = await demo.listBots();

    const second = await setUp({ rerun, keepBotIds: new Set(before.map((b) => b.id)) });
    expect(second.completed).toBe(true);
    expect(await demo.listBots()).toEqual(before);
    expect((await demo.getWorkspaceUI()).pinned_items ?? []).toEqual([]);
    expect(second.keptBotIds.toSorted()).toEqual(before.map((b) => b.id).toSorted());
  });

  // `rerun` too: people who come from the classic version open their first setup that way.
  it.each([false, true])("an interrupted first setup is still finished, not mistaken for the person's own bots (rerun: %s)", async (rerun) => {
    const demo = createDemoFluidBotsStore();
    for (const seeded of await demo.listBots()) await demo.deleteBot(seeded.id);
    const quiz = createDefaultQuizAnswers();
    const proposal = buildFallbackOnboardingProposal({
      manifests: [MANIFEST],
      quiz: { ...quiz, team_split: "lean" },
      connected_ai_sources: [],
      connected_environments: [],
      connected_connectors: [],
      existing_bot_ids: [],
    });
    const setUp = (client: typeof demo, keepBotIds: ReadonlySet<string>) =>
      applyOnboardingProposal({
        proposal,
        selections: buildInitialReviewSelections(proposal),
        quiz,
        manifests: [MANIFEST],
        rerun,
        keepBotIds,
        deps: { botsClient: client, refreshUi: async () => undefined },
      });
    const down = {
      ...demo,
      addMemoryFact: async () => {
        throw new Error("down");
      },
    };
    expect((await setUp(down, new Set())).completed).toBe(false);
    // The page was reloaded: the bots made so far now look like existing ones.
    const made = (await demo.listBots()).map((b) => b.id);
    const addFact = vi.spyOn(demo, "addMemoryFact");
    const resumed = await setUp(demo, new Set(made));
    expect(resumed.completed).toBe(true);
    expect(resumed.keptBotIds).toEqual([]);
    expect(addFact).toHaveBeenCalled();
    expect((await demo.listBots()).map((b) => b.id)).toEqual(made);
    // The first setup pins the plan and the folders, however it was opened.
    expect((await demo.getWorkspaceUI()).pinned_items?.length).toBeGreaterThan(0);
  });

  it("a bot the person has gets the projects they agreed to, and nothing else", async () => {
    const demo = createDemoFluidBotsStore();
    for (const seeded of await demo.listBots()) await demo.deleteBot(seeded.id);
    const seed = (name: string, projects: string[]) =>
      demo.createBot({
        name,
        role: `${name} role`,
        projects,
        allowed_computers: ["computer:mine"],
        allowed_secrets: { shop: ["STRIPE_KEY"] },
      });
    const pilot = await seed("Pilot", ["home"]);
    const shop = await seed("Shop", ["shop"]);
    const row = (slug: string, sessions: number) => ({
      ...MANIFEST.projects[0]!,
      slug,
      name: slug,
      path: `/Users/me/${slug}`,
      session_count_30d: sessions,
    });
    const manifest = { ...MANIFEST, projects: [row("shop-api", 20), row("garden", 5)] };
    const quiz = createDefaultQuizAnswers();
    const proposal = buildFallbackOnboardingProposal({
      manifests: [manifest],
      quiz,
      connected_ai_sources: [],
      connected_environments: [{ id: "mac-1", label: "MacBook", kind: "mac" }],
      connected_connectors: [],
      existing_bot_ids: [pilot.id, shop.id],
      existing_bots: [pilot, shop],
    });
    const selections = buildInitialReviewSelections(proposal);
    expect(selections.extensions).toEqual({ [shop.id]: ["shop-api"], [pilot.id]: ["garden"] });
    const run = () =>
      applyOnboardingProposal({
        proposal,
        // The person took garden away from Pilot.
        selections: { ...selections, extensions: { ...selections.extensions, [pilot.id]: [] } },
        quiz,
        manifests: [manifest],
        rerun: true,
        keepBotIds: new Set([pilot.id, shop.id]),
        deps: { botsClient: demo },
      });
    const result = await run();
    expect(result.completed).toBe(true);
    expect(result.extendedBotIds).toEqual([shop.id]);

    const after = await demo.listBots();
    expect(after).toHaveLength(2);
    expect(after.find((bot) => bot.id === pilot.id)?.projects).toEqual(["home"]);
    expect(after.find((bot) => bot.id === shop.id)).toMatchObject({
      role: "Shop role",
      projects: ["shop", "shop-api"],
      workspace_paths: { "shop-api": "/Users/me/shop-api" },
      allowed_computers: ["computer:mine"],
      allowed_secrets: { shop: ["STRIPE_KEY"] },
    });

    // Pressed again: the same bots, nothing twice.
    await run();
    const again = await demo.listBots();
    expect(again).toHaveLength(2);
    expect(again.find((bot) => bot.id === shop.id)?.projects).toEqual(["shop", "shop-api"]);
  });

  it("a project the bot didn't get keeps the setup open, and a second Start gives it once", async () => {
    const demo = createDemoFluidBotsStore();
    for (const seeded of await demo.listBots()) await demo.deleteBot(seeded.id);
    const shop = await demo.createBot({ name: "Shop", role: "Shop role", projects: ["shop"] });
    const project = { ...MANIFEST.projects[0]!, slug: "shop-api", name: "shop-api" };
    const manifest = { ...MANIFEST, projects: [project] };
    const quiz = createDefaultQuizAnswers();
    const proposal = buildFallbackOnboardingProposal({
      manifests: [manifest],
      quiz,
      connected_ai_sources: [],
      connected_environments: [{ id: "mac-1", label: "MacBook", kind: "mac" }],
      connected_connectors: [],
      existing_bot_ids: [shop.id],
      existing_bots: [shop],
    });
    const completeOnboardingSettings = vi.fn(async () => {});
    const start = (selections = buildInitialReviewSelections(proposal)) =>
      applyOnboardingProposal({
        proposal,
        selections,
        quiz,
        manifests: [manifest],
        rerun: true,
        keepBotIds: new Set([shop.id]),
        deps: { botsClient: demo, completeOnboardingSettings },
      });
    const projectsOfShop = async () =>
      (await demo.listBots()).find((bot) => bot.id === shop.id)?.projects;

    const refused = vi.spyOn(demo, "updateBot").mockRejectedValue(new Error("HTTP 502"));
    const first = await start();
    expect(first.completed).toBe(false);
    expect(first.missedProjects).toEqual([{ botName: "Shop", projects: ["shop-api"] }]);
    expect(completeOnboardingSettings).not.toHaveBeenCalled();
    expect(await projectsOfShop()).toEqual(["shop"]);
    // Taken away by the person: nothing holds them here any more.
    const without = await start({
      ...buildInitialReviewSelections(proposal),
      extensions: { [shop.id]: [] },
    });
    expect(without.completed).toBe(true);

    refused.mockRestore();
    const second = await start();
    expect(second.completed).toBe(true);
    expect(second.missedProjects).toEqual([]);
    expect(await projectsOfShop()).toEqual(["shop", "shop-api"]);
  });

  it("a computer the person took away is not the one the bot works on", async () => {
    const demo = createDemoFluidBotsStore();
    for (const seeded of await demo.listBots()) await demo.deleteBot(seeded.id);
    const quiz = createDefaultQuizAnswers();
    const base = buildFallbackOnboardingProposal({
      manifests: [MANIFEST],
      quiz: { ...quiz, team_split: "lean" },
      connected_ai_sources: [],
      connected_environments: [],
      connected_connectors: [],
      existing_bot_ids: [],
    });
    const proposal = {
      ...base,
      bots: base.bots.map((b) => ({ ...b, default_hand: "computer:142" })),
    };
    const initial = buildInitialReviewSelections(proposal);
    const main = proposal.bots.find((b) => b.is_main)!.temp_id;
    const res = await applyOnboardingProposal({
      proposal,
      selections: {
        ...initial,
        bots: {
          ...initial.bots,
          [main]: { ...initial.bots[main]!, allowed_computers: ["ephemeral"] },
        },
      },
      quiz,
      manifests: [MANIFEST],
      deps: { botsClient: demo, refreshUi: async () => undefined },
    });
    const made = (await demo.listBots()).find((b) => b.id === res.botIdByTempId[main]);
    expect(made?.default_hand).toBe("ephemeral");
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

  it("handles bot name collisions safely via journal: skips existing human bots without creating numbered duplicates, splits intra-proposal duplicates, and updates journal-owned bots from fresh data", async () => {
    const demo = createDemoFluidBotsStore();
    // Create two pre-existing human bots whose names collide ignoring case & whitespace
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

    const quiz = createDefaultQuizAnswers();
    const baseProposal = buildFallbackOnboardingProposal({
      manifests: [MANIFEST],
      quiz: { ...quiz, team_split: "lean" },
      connected_ai_sources: [],
      connected_environments: [{ id: "env-box-142", label: "uno-work", kind: "cloud_vm", box_id: 142 }],
      connected_connectors: [],
      existing_bot_ids: [],
    });

    const templateBot = baseProposal.bots.find((b) => !b.is_main)!;
    const proposal = {
      ...baseProposal,
      bots: [
        baseProposal.bots[0]!, // Uno (exists in demo seed, not in journal)
        { ...templateBot, temp_id: "eng-1", name: "Engineer" }, // collides with human dupA & dupB
        { ...templateBot, temp_id: "new-a", name: "Researcher" },
        { ...templateBot, temp_id: "new-b", name: "  researcher " }, // duplicate within proposal
        { ...templateBot, temp_id: "ops-1", name: "Ops Bot" }, // created by onboarding in run 1
      ],
    };
    const selections = buildInitialReviewSelections(proposal);

    const run1 = await applyOnboardingProposal({
      proposal,
      selections,
      quiz,
      manifests: [MANIFEST],
      rerun: false,
      deps: {
        botsClient: demo,
        refreshUi: async () => undefined,
      },
    });

    // 1. Pre-existing human bots ("Uno", "Engineer") must NOT be touched and NO numbered duplicate created
    expect(run1.skippedBots).toEqual(["Uno", "Engineer"]);
    expect(run1.botIdByTempId["eng-1"]).toBeUndefined();
    const allBotsRun1 = await demo.listBots();
    expect(allBotsRun1.some((b) => b.name === "Engineer 2")).toBe(false);
    expect(allBotsRun1.find((b) => b.id === dupA.id)?.projects).toEqual(["proj-a"]);
    expect(allBotsRun1.find((b) => b.id === dupB.id)?.projects).toEqual(["proj-b"]);

    // 2. Intra-proposal duplicate names ("Researcher" & "  researcher ") split cleanly
    const resAId = run1.botIdByTempId["new-a"]!;
    const resBId = run1.botIdByTempId["new-b"]!;
    const opsId = run1.botIdByTempId["ops-1"]!;
    expect(resAId).toBeTruthy();
    expect(resBId).toBeTruthy();
    expect(resAId).not.toBe(resBId);
    expect(allBotsRun1.find((b) => b.id === resAId)?.name).toBe("Researcher");
    expect(allBotsRun1.find((b) => b.id === resBId)?.name).toBe("researcher 2");

    // 3. Rerun on journal-owned "Ops Bot" adds nothing and keeps an edit made meanwhile
    let listCalls = 0;
    const origListBots = demo.listBots.bind(demo);
    const wrappedClient = {
      ...demo,
      listBots: vi.fn(async () => {
        listCalls += 1;
        const list = await origListBots();
        if (listCalls === 1) {
          await demo.updateBot(opsId, {
            projects: ["uno-project", "concurrently-added-proj"],
          });
        }
        return list;
      }),
    };
    const rerunProposal = {
      ...proposal,
      bots: proposal.bots.map((b) =>
        b.temp_id === "ops-1" ? { ...b, projects: [...b.projects, "new-rerun-proj"] } : b,
      ),
    };
    const rerunSelections = buildInitialReviewSelections(rerunProposal);

    await applyOnboardingProposal({
      proposal: rerunProposal,
      selections: rerunSelections,
      quiz,
      manifests: [MANIFEST],
      rerun: true,
      deps: {
        botsClient: wrappedClient,
        refreshUi: async () => undefined,
      },
    });

    const opsAfter = (await origListBots()).find((b) => b.id === opsId);
    expect(opsAfter?.projects).toEqual(["uno-project", "concurrently-added-proj"]);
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
          { id: "env-box-142", label: "uno-work", kind: "cloud_vm", box_id: 142 },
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

      // Existing bot "uno" keeps the project and computer it had
      const unoAfter = (await botsClient.listBots()).find((b) => b.id === "uno");
      expect(unoAfter?.projects).toContain("bakery");
      expect(unoAfter?.allowed_computers).toContain("computer:142");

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
      bot_order: ["scout", "uno"],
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
      connected_environments: [{ id: "env-box-142", label: "uno-work", kind: "cloud_vm", box_id: 142 }],
      connected_connectors: [],
      existing_bot_ids: ["scout", "uno"],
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
    expect(uiAfter.bot_order?.slice(0, 2)).toEqual(["scout", "uno"]);
    for (const call of patchUiSpy.mock.calls) {
      expect(call[0]).not.toHaveProperty("preset");
      expect(call[0]).not.toHaveProperty("home");
    }
  });
});
