import type {
  DesktopSummonBridge,
  DesktopSummonRegistrationEntry,
  DesktopSummonShortcutsConfig,
  DesktopSummonState,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vitest";

import { createDemoFluidBotsStore } from "../fluidBotsDemo";
import {
  applyOnboardingProposal,
  buildInitialReviewSelections,
  registerDesktopBotShortcutsViaBridge,
} from "./onboardingApply";
import {
  buildFallbackOnboardingProposal,
  createDefaultQuizAnswers,
  type OnboardingScanManifestV1,
} from "./onboardingContract";
import { detectShortcutConflicts } from "./useOnboardingWizard";

const MANIFEST: OnboardingScanManifestV1 = {
  schema_version: 1,
  environment_id: "comp-1",
  environment_label: "MacBook",
  environment_kind: "mac",
  scanned_at: "2026-12-18T10:00:00Z",
  duration_ms: 400,
  provider_usage: [],
  recent_sessions: [],
  projects: [],
  scan_audit: {
    roots_checked: [],
    session_files_peeked: 0,
    project_dirs_inspected: 0,
    sensitive_files_skipped: 0,
    secrets_redacted_count: 0,
    payload_bytes: 128,
  },
};

/**
 * Simulates desktop `summonWindow.setShortcuts` + `planSummonRegistrations`:
 * bots are registered in alphabetical order by botId (matching
 * `apps/desktop/src/summonShortcuts.ts:398-435`), so a new bot whose id sorts
 * before an existing bot WOULD steal its shortcut if onboarding writes a
 * duplicate key. Also supports simulating OS-level registration refusals.
 */
function createFakeDesktopSummonBridge(
  initialConfig: DesktopSummonShortcutsConfig,
  options: {
    readonly refusedShortcuts?: ReadonlySet<string>;
  } = {},
) {
  let config: DesktopSummonShortcutsConfig = structuredClone(initialConfig);
  const refused = new Set(
    [...(options.refusedShortcuts ?? [])].map((s) => s.trim().toLowerCase()),
  );

  const computeRegistrations = (
    cfg: DesktopSummonShortcutsConfig,
  ): DesktopSummonRegistrationEntry[] => {
    const claimed = new Map<string, string>();
    const out: DesktopSummonRegistrationEntry[] = [];
    const tryClaim = (
      target: DesktopSummonRegistrationEntry["target"],
      label: string,
      raw: string,
    ) => {
      const clean = raw.trim().toLowerCase();
      if (!clean) return;
      const existingOwner = claimed.get(clean);
      if (existingOwner) {
        out.push({
          target,
          shortcut: clean,
          accelerator: clean,
          registered: false,
          issue: "duplicate",
          conflictWith: existingOwner,
        });
        return;
      }
      if (refused.has(clean)) {
        out.push({
          target,
          shortcut: clean,
          accelerator: clean,
          registered: false,
          issue: "os-conflict",
        });
        return;
      }
      claimed.set(clean, label);
      out.push({
        target,
        shortcut: clean,
        accelerator: clean,
        registered: true,
      });
    };

    tryClaim({ kind: "toggle" }, "Open Quick Bar", cfg.toggleShortcut);
    tryClaim({ kind: "voice" }, "Hold to talk", cfg.voiceShortcut);
    tryClaim({ kind: "screen" }, "Ask about screen", cfg.screenShortcut);

    const sortedBotIds = Object.keys(cfg.botShortcuts).toSorted((a, b) => a.localeCompare(b));
    for (const botId of sortedBotIds) {
      const entry = cfg.botShortcuts[botId];
      const list = typeof entry === "string" ? [entry] : (entry ?? []);
      list.forEach((shortcut, index) => {
        tryClaim({ kind: "bot", botId, index }, `Bot (${botId})`, shortcut);
      });
    }
    return out;
  };

  const makeState = (): DesktopSummonState => ({
    shortcuts: structuredClone(config),
    registrations: computeRegistrations(config),
    metrics: { lastOpenMs: null, avgOpenMs: null, sampleCount: 0 },
    permissions: { screen: "granted", microphone: "granted" },
  });

  const getState = vi.fn(async () => makeState());
  const setShortcuts = vi.fn(async (next: DesktopSummonShortcutsConfig) => {
    config = structuredClone(next);
    return makeState();
  });

  return {
    bridge: { getState, setShortcuts } satisfies Pick<
      DesktopSummonBridge,
      "getState" | "setShortcuts"
    >,
    getConfig: () => structuredClone(config),
    mutateExternally: (mutator: (draft: DesktopSummonShortcutsConfig) => DesktopSummonShortcutsConfig) => {
      config = structuredClone(mutator(structuredClone(config)));
    },
    getState,
    setShortcuts,
  };
}

describe("onboarding desktop shortcut conflict protection (Finding 3)", () => {
  it("never suggests an occupied shortcut in initial review selections and flags conflicts against existing shortcuts", () => {
    const quiz = createDefaultQuizAnswers();
    const proposal = buildFallbackOnboardingProposal({
      manifests: [MANIFEST],
      quiz: { ...quiz, team_split: "lean" },
      connected_ai_sources: [],
      connected_environments: [{ id: "env-1", label: "uno-work", kind: "cloud_vm", box_id: 395 }],
      connected_connectors: [],
      existing_bot_ids: [],
    });

    // Existing workspace already uses alt+1 (global/existing bot) and option+2 (alias of alt+2)
    const occupied = new Set(["alt+1", "option+2"]);
    const selections = buildInitialReviewSelections(proposal, {
      occupiedShortcuts: occupied,
    });

    const mainBot = proposal.bots.find((b) => b.is_main)!;
    const specialist1 = proposal.bots.find((b) => !b.is_main)!;
    const specialist2 = proposal.bots.filter((b) => !b.is_main)[1]!;

    expect(selections.bots[mainBot.temp_id]?.shortcut).toBeNull();
    expect(selections.bots[specialist1.temp_id]?.shortcut).toBeNull();
    // Unoccupied Alt+3 is still suggested
    expect(selections.bots[specialist2.temp_id]?.shortcut).toBe("Alt+3");

    // If user manually types an already-occupied shortcut (even with alias Option+1), conflict is flagged
    const conflicts = detectShortcutConflicts(
      {
        ...selections.bots,
        [specialist1.temp_id]: {
          ...selections.bots[specialist1.temp_id]!,
          shortcut: "Option+1",
        },
      },
      occupied,
    );
    expect(conflicts[specialist1.temp_id]?.length).toBeGreaterThan(0);
  });

  it("never steals an existing bot's shortcut even when the new bot's id sorts alphabetically earlier", async () => {
    // Existing bot "uno" owns "alt+2". New bot "analyst" sorts BEFORE "uno" alphabetically!
    const fake = createFakeDesktopSummonBridge({
      enabled: true,
      toggleShortcut: "right-option",
      voiceShortcut: "",
      screenShortcut: "alt+1",
      botShortcuts: { uno: ["alt+2"] },
      shortcutGestures: {},
    });

    await registerDesktopBotShortcutsViaBridge(
      [
        { botId: "analyst", shortcut: "Alt+2" }, // collides with existing bot "uno"
        { botId: "builder", shortcut: "Option+1" }, // collides with screenShortcut "alt+1"
        { botId: "coder", shortcut: "Alt+4" }, // free -> should be registered
      ],
      fake.bridge,
    );

    const finalState = await fake.bridge.getState();
    // Existing bot "uno" MUST still own and be registered on "alt+2"
    expect(finalState.shortcuts.botShortcuts["uno"]).toEqual(["alt+2"]);
    const unoReg = finalState.registrations.find(
      (r) => r.target.kind === "bot" && r.target.botId === "uno",
    );
    expect(unoReg?.registered).toBe(true);

    // Neither "analyst" nor "builder" stole occupied shortcuts
    expect(finalState.shortcuts.botShortcuts["analyst"]).toBeUndefined();
    expect(finalState.shortcuts.botShortcuts["builder"]).toBeUndefined();

    // Free shortcut "alt+4" WAS registered for "coder"
    expect(finalState.shortcuts.botShortcuts["coder"]).toEqual(["alt+4"]);
  });

  it("checks registration result and drops the shortcut for a new bot when desktop OS refuses it", async () => {
    const fake = createFakeDesktopSummonBridge(
      {
        enabled: true,
        toggleShortcut: "right-option",
        voiceShortcut: "",
        screenShortcut: "",
        botShortcuts: { cooper: ["alt+c"] },
        shortcutGestures: {},
      },
      { refusedShortcuts: new Set(["alt+3"]) },
    );

    await registerDesktopBotShortcutsViaBridge(
      [
        { botId: "new-refused", shortcut: "Alt+3" },
        { botId: "new-accepted", shortcut: "Alt+4" },
      ],
      fake.bridge,
    );

    const finalConfig = fake.getConfig();
    expect(finalConfig.botShortcuts["cooper"]).toEqual(["alt+c"]);
    expect(finalConfig.botShortcuts["new-accepted"]).toEqual(["alt+4"]);
    // Refused shortcut must NOT remain assigned to the new bot
    expect(finalConfig.botShortcuts["new-refused"]).toBeUndefined();
  });

  it("end-to-end apply does not steal existing bot shortcuts via window.desktopBridge", async () => {
    const demo = createDemoFluidBotsStore();
    const fake = createFakeDesktopSummonBridge({
      enabled: true,
      toggleShortcut: "right-option",
      voiceShortcut: "",
      screenShortcut: "",
      botShortcuts: { uno: ["alt+2"] },
      shortcutGestures: {},
    });

    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = { desktopBridge: { summon: fake.bridge } };
    try {
      const quiz = createDefaultQuizAnswers();
      const proposal = buildFallbackOnboardingProposal({
        manifests: [MANIFEST],
        quiz: { ...quiz, team_split: "lean" },
        connected_ai_sources: [],
        connected_environments: [{ id: "env-1", label: "uno-work", kind: "cloud_vm", box_id: 395 }],
        connected_connectors: [],
        existing_bot_ids: ["uno"],
      });
      // Deliberately pass raw selections (without pre-filtering) to prove apply itself guards against theft
      const selections = buildInitialReviewSelections(proposal);
      await applyOnboardingProposal({
        proposal,
        selections,
        quiz,
        rerun: false,
        deps: { botsClient: demo, refreshUi: async () => undefined },
      });

      const finalState = await fake.bridge.getState();
      const unoReg = finalState.registrations.find(
        (r) => r.target.kind === "bot" && r.target.botId === "uno",
      );
      expect(unoReg?.registered).toBe(true);
      expect(finalState.shortcuts.botShortcuts["uno"]).toEqual(["alt+2"]);
      // No new bot was given alt+2
      for (const [botId, binding] of Object.entries(finalState.shortcuts.botShortcuts)) {
        if (botId === "uno") continue;
        const list = typeof binding === "string" ? [binding] : binding;
        expect(list).not.toContain("alt+2");
      }
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    }
  });
});

describe("onboarding desktop shortcut save race protection (Finding 5)", () => {
  it("re-reads fresh config right before rollback write so concurrent Settings edits are never overwritten", async () => {
    const fake = createFakeDesktopSummonBridge(
      {
        enabled: true,
        toggleShortcut: "right-option",
        voiceShortcut: "",
        screenShortcut: "",
        botShortcuts: { cooper: ["alt+c"] },
        shortcutGestures: {},
      },
      { refusedShortcuts: new Set(["alt+3"]) },
    );

    // Intercept the first setShortcuts call: right after it finishes (returning the os-conflict
    // snapshot), Settings concurrently changes toggleShortcut, voiceShortcut, and cooper's key.
    let setCalls = 0;
    const origSet = fake.bridge.setShortcuts;
    const racingBridge: Pick<DesktopSummonBridge, "getState" | "setShortcuts"> = {
      getState: fake.bridge.getState,
      setShortcuts: vi.fn(async (next) => {
        setCalls += 1;
        const result = await origSet(next);
        if (setCalls === 1) {
          fake.mutateExternally((cfg) => ({
            ...cfg,
            toggleShortcut: "right-cmd",
            voiceShortcut: "alt+v",
            botShortcuts: { ...cfg.botShortcuts, cooper: ["alt+9"] },
          }));
        }
        return result;
      }),
    };

    await registerDesktopBotShortcutsViaBridge(
      [
        { botId: "new-refused", shortcut: "Alt+3" },
        { botId: "new-ok", shortcut: "Alt+4" },
      ],
      racingBridge,
    );

    // Must have re-read getState() right before the rollback write (2 reads total)
    expect(fake.getState).toHaveBeenCalledTimes(2);
    const finalConfig = fake.getConfig();
    // Concurrent Settings changes MUST survive rollback
    expect(finalConfig.toggleShortcut).toBe("right-cmd");
    expect(finalConfig.voiceShortcut).toBe("alt+v");
    expect(finalConfig.botShortcuts["cooper"]).toEqual(["alt+9"]);
    // Accepted new bot shortcut stays; refused new bot shortcut is removed
    expect(finalConfig.botShortcuts["new-ok"]).toEqual(["alt+4"]);
    expect(finalConfig.botShortcuts["new-refused"]).toBeUndefined();
  });

  it("reads fresh config at Step 7 after Settings edited shortcuts during Steps 1-6", async () => {
    const demo = createDemoFluidBotsStore();
    const fake = createFakeDesktopSummonBridge({
      enabled: true,
      toggleShortcut: "right-option",
      voiceShortcut: "",
      screenShortcut: "",
      botShortcuts: { cooper: ["alt+c"] },
      shortcutGestures: {},
    });

    // Simulate Settings mutating shortcuts while Step 2 (createBot) is running
    const origCreateBot = demo.createBot.bind(demo);
    const botsClient = {
      ...demo,
      createBot: vi.fn(async (input: Parameters<typeof demo.createBot>[0]) => {
        fake.mutateExternally((cfg) => ({
          ...cfg,
          toggleShortcut: "right-cmd",
          screenShortcut: "ctrl+shift+s",
          botShortcuts: { ...cfg.botShortcuts, cooper: ["alt+2"] },
        }));
        return origCreateBot(input);
      }),
    };

    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = { desktopBridge: { summon: fake.bridge } };
    try {
      const quiz = createDefaultQuizAnswers();
      const proposal = buildFallbackOnboardingProposal({
        manifests: [MANIFEST],
        quiz: { ...quiz, team_split: "lean" },
        connected_ai_sources: [],
        connected_environments: [{ id: "env-1", label: "uno-work", kind: "cloud_vm", box_id: 395 }],
        connected_connectors: [],
        existing_bot_ids: ["uno"],
      });
      const selections = buildInitialReviewSelections(proposal);
      await applyOnboardingProposal({
        proposal,
        selections,
        quiz,
        rerun: false,
        deps: { botsClient, refreshUi: async () => undefined },
      });

      const finalConfig = fake.getConfig();
      expect(finalConfig.toggleShortcut).toBe("right-cmd");
      expect(finalConfig.screenShortcut).toBe("ctrl+shift+s");
      expect(finalConfig.botShortcuts["cooper"]).toEqual(["alt+2"]);
      // New specialist bot whose proposed shortcut was Alt+2 did NOT steal cooper's new alt+2
      for (const [botId, binding] of Object.entries(finalConfig.botShortcuts)) {
        if (botId === "cooper") continue;
        const list = typeof binding === "string" ? [binding] : binding;
        expect(list).not.toContain("alt+2");
      }
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    }
  });

  it("serializes concurrent shortcut writes through the shared queue so in-flight Settings saves are preserved", async () => {
    const { enqueueSummonShortcutsWrite } = await import("../useSummonShortcuts");
    const fake = createFakeDesktopSummonBridge({
      enabled: true,
      toggleShortcut: "right-option",
      voiceShortcut: "",
      screenShortcut: "",
      botShortcuts: { cooper: ["alt+c"] },
      shortcutGestures: {},
    });

    let releaseSettingsSave!: () => void;
    const settingsGate = new Promise<void>((resolve) => {
      releaseSettingsSave = resolve;
    });

    // Start an in-flight Settings save
    const settingsPromise = enqueueSummonShortcutsWrite(async () => {
      const state = await fake.bridge.getState();
      await settingsGate;
      await fake.bridge.setShortcuts({
        ...state.shortcuts,
        toggleShortcut: "left-cmd",
        voiceShortcut: "fn",
      });
    });

    // Start onboarding shortcut registration while Settings save is still pending
    const onboardingPromise = registerDesktopBotShortcutsViaBridge(
      [{ botId: "new-bot", shortcut: "Alt+5" }],
      fake.bridge,
    );

    releaseSettingsSave();
    await Promise.all([settingsPromise, onboardingPromise]);

    const finalConfig = fake.getConfig();
    expect(finalConfig.toggleShortcut).toBe("left-cmd");
    expect(finalConfig.voiceShortcut).toBe("fn");
    expect(finalConfig.botShortcuts["cooper"]).toEqual(["alt+c"]);
    expect(finalConfig.botShortcuts["new-bot"]).toEqual(["alt+5"]);
  });
});
