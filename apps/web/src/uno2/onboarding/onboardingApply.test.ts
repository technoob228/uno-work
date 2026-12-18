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

    const botsAfter = await demo.listBots();
    for (const id of existingIds) {
      expect(botsAfter.some((b) => b.id === id)).toBe(true);
    }
    expect(botsAfter.length).toBe(existingBefore.length + proposal.bots.length);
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
});
