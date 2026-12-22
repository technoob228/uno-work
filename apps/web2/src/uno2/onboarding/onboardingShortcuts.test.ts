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
    tryClaim({ kind: "screen" }, "Talk with screen and camera", cfg.screenShortcut);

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

  it("preserves both changes in both orders using real Settings code (onboarding -> settings AND settings -> onboarding)", async () => {
    const { saveSummonSettingsPatch } = await import(
      "../../components/settings/SummonShortcutsSection"
    );
    const { saveBotShortcutAddition, saveBotShortcutRemoval } = await import(
      "../../components/uno2/BotShortcutSection"
    );

    // Order A: Onboarding writes a new bot shortcut, then real Settings writes toggleShortcut + another bot's shortcut
    const fakeA = createFakeDesktopSummonBridge({
      enabled: true,
      toggleShortcut: "right-option",
      voiceShortcut: "",
      screenShortcut: "ctrl+shift+space",
      botShortcuts: { cooper: ["alt+c"] },
      shortcutGestures: {},
    });

    await Promise.all([
      registerDesktopBotShortcutsViaBridge([{ botId: "analyst", shortcut: "Alt+5" }], fakeA.bridge),
      saveSummonSettingsPatch(fakeA.bridge, { toggleShortcut: "right-cmd" }),
      saveBotShortcutAddition(fakeA.bridge, "cooper", "alt+9"),
    ]);

    const cfgA = fakeA.getConfig();
    expect(cfgA.toggleShortcut).toBe("right-cmd");
    expect(cfgA.botShortcuts["analyst"]).toEqual(["alt+5"]);
    expect(cfgA.botShortcuts["cooper"]).toEqual(["alt+c", "alt+9"]);

    // Order B: Real Settings writes toggleShortcut & removes a shortcut, then Onboarding writes a new bot shortcut
    const fakeB = createFakeDesktopSummonBridge({
      enabled: true,
      toggleShortcut: "right-option",
      voiceShortcut: "",
      screenShortcut: "ctrl+shift+space",
      botShortcuts: { cooper: ["alt+c", "alt+9"] },
      shortcutGestures: {},
    });

    let releaseFirstRead!: () => void;
    const firstReadGate = new Promise<void>((resolve) => {
      releaseFirstRead = resolve;
    });
    let getCalls = 0;
    const slowFirstGetBridge: Pick<DesktopSummonBridge, "getState" | "setShortcuts"> = {
      getState: vi.fn(async () => {
        getCalls += 1;
        const st = await fakeB.bridge.getState();
        if (getCalls === 1) await firstReadGate;
        return st;
      }),
      setShortcuts: fakeB.bridge.setShortcuts,
    };

    const pSettings1 = saveSummonSettingsPatch(slowFirstGetBridge, { voiceShortcut: "fn" });
    const pSettings2 = saveBotShortcutRemoval(slowFirstGetBridge, "cooper", "alt+9");
    const pOnboarding = registerDesktopBotShortcutsViaBridge(
      [{ botId: "engineer", shortcut: "Alt+6" }],
      slowFirstGetBridge,
    );

    releaseFirstRead();
    await Promise.all([pSettings1, pSettings2, pOnboarding]);

    const cfgB = fakeB.getConfig();
    expect(cfgB.voiceShortcut).toBe("fn");
    expect(cfgB.botShortcuts["cooper"]).toEqual(["alt+c"]);
    expect(cfgB.botShortcuts["engineer"]).toEqual(["alt+6"]);
  }, 15_000);

  it("times out a hung shortcut write so subsequent writes and onboarding completion are not blocked", async () => {
    const { enqueueSummonShortcutsWrite } = await import("../useSummonShortcuts");
    const { saveSummonSettingsPatch } = await import(
      "../../components/settings/SummonShortcutsSection"
    );

    const fake = createFakeDesktopSummonBridge({
      enabled: true,
      toggleShortcut: "right-option",
      voiceShortcut: "",
      screenShortcut: "",
      botShortcuts: {},
      shortcutGestures: {},
    });

    // Queue a permanently hung write with a short timeout
    const hung = enqueueSummonShortcutsWrite(
      () => new Promise<never>(() => undefined),
      { timeoutMs: 25 },
    );

    // Queue a real Settings write and an onboarding write right behind it
    const settingsAfter = saveSummonSettingsPatch(
      fake.bridge,
      { toggleShortcut: "right-cmd" },
      { timeoutMs: 200 },
    );
    const onboardingAfter = registerDesktopBotShortcutsViaBridge(
      [{ botId: "new-bot", shortcut: "Alt+7" }],
      fake.bridge,
      { timeoutMs: 200 },
    );

    await expect(hung).rejects.toThrow(/timed out/i);
    await expect(Promise.all([settingsAfter, onboardingAfter])).resolves.toBeDefined();

    const cfg = fake.getConfig();
    expect(cfg.toggleShortcut).toBe("right-cmd");
    expect(cfg.botShortcuts["new-bot"]).toEqual(["alt+7"]);
  });
});

describe("platform-aware shortcut matching and existing-bot loss rollback (Finding 4)", () => {
  it("treats Mod+K === Cmd+K on macOS and Mod+K === Ctrl+K on Windows", async () => {
    const {
      collectOccupiedSummonShortcuts,
      normalizeOnboardingShortcutForPlatform,
    } = await import("./onboardingApply");

    // macOS: Mod+K == Cmd+K, NOT Ctrl+K
    expect(normalizeOnboardingShortcutForPlatform("Mod+K", "MacIntel")).toBe("meta+k");
    expect(normalizeOnboardingShortcutForPlatform("Cmd+K", "MacIntel")).toBe("meta+k");
    expect(normalizeOnboardingShortcutForPlatform("Ctrl+K", "MacIntel")).toBe("ctrl+k");

    // Windows: Mod+K == Ctrl+K, NOT Cmd+K
    expect(normalizeOnboardingShortcutForPlatform("Mod+K", "Win32")).toBe("ctrl+k");
    expect(normalizeOnboardingShortcutForPlatform("Ctrl+K", "Win32")).toBe("ctrl+k");
    expect(normalizeOnboardingShortcutForPlatform("Cmd+K", "Win32")).toBe("meta+k");

    // Mac occupied Cmd+K blocks Mod+K in both conflict detection and bridge registration
    const macOccupied = collectOccupiedSummonShortcuts(
      {
        enabled: true,
        toggleShortcut: "",
        voiceShortcut: "",
        screenShortcut: "",
        botShortcuts: { uno: ["Cmd+K"] },
        shortcutGestures: {},
      },
      "MacIntel",
    );
    const macConflicts = detectShortcutConflicts(
      {
        newBot: {
          included: true,
          name: "New",
          role: "Dev",
          projects: [],
          allowed_computers: [],
          connectors: [],
          modelPick: null,
          shortcut: "Mod+K",
        },
      },
      macOccupied,
      "MacIntel",
    );
    expect(macConflicts["newBot"]).toEqual(["existing"]);

    const fakeMac = createFakeDesktopSummonBridge({
      enabled: true,
      toggleShortcut: "",
      voiceShortcut: "",
      screenShortcut: "",
      botShortcuts: { uno: ["meta+k"] },
      shortcutGestures: {},
    });
    await registerDesktopBotShortcutsViaBridge(
      [{ botId: "alpha", shortcut: "Mod+K" }],
      fakeMac.bridge,
      { platform: "MacIntel" },
    );
    expect(fakeMac.getConfig().botShortcuts["alpha"]).toBeUndefined();
    expect(fakeMac.getConfig().botShortcuts["uno"]).toEqual(["meta+k"]);

    // Windows occupied Ctrl+K blocks Mod+K
    const fakeWin = createFakeDesktopSummonBridge({
      enabled: true,
      toggleShortcut: "",
      voiceShortcut: "",
      screenShortcut: "",
      botShortcuts: { uno: ["ctrl+k"] },
      shortcutGestures: {},
    });
    await registerDesktopBotShortcutsViaBridge(
      [{ botId: "alpha", shortcut: "Mod+K" }],
      fakeWin.bridge,
      { platform: "Win32" },
    );
    expect(fakeWin.getConfig().botShortcuts["alpha"]).toBeUndefined();
    expect(fakeWin.getConfig().botShortcuts["uno"]).toEqual(["ctrl+k"]);
  });

  it("rolls back a new bot shortcut when writing it causes an existing bot to lose its registered key", async () => {
    let config: DesktopSummonShortcutsConfig = {
      enabled: true,
      toggleShortcut: "right-option",
      voiceShortcut: "",
      screenShortcut: "",
      botShortcuts: { uno: ["alt+2"] },
      shortcutGestures: {},
    };

    // Simulate an OS/Electron quirk where a newly added bot ("alpha" with "alt+9")
    // steals/displaces the existing bot "uno"'s registration even though "alpha" itself
    // reports registered: true.
    const makeState = (): DesktopSummonState => {
      const hasAlpha = Boolean(config.botShortcuts["alpha"]?.length);
      const registrations: DesktopSummonRegistrationEntry[] = [
        {
          target: { kind: "toggle" },
          shortcut: "right-option",
          accelerator: "Native:right-option",
          registered: true,
        },
        ...(hasAlpha
          ? [
              {
                target: { kind: "bot" as const, botId: "alpha", index: 0 },
                shortcut: "alt+9",
                accelerator: "Alt+9",
                registered: true,
              },
            ]
          : []),
        {
          target: { kind: "bot", botId: "uno", index: 0 },
          shortcut: "alt+2",
          accelerator: "Alt+2",
          // Existing bot "uno" loses its key whenever "alpha" is present!
          registered: !hasAlpha,
          ...(hasAlpha ? { issue: "os-conflict" as const } : {}),
        },
      ];
      return {
        shortcuts: structuredClone(config),
        registrations,
        metrics: { lastOpenMs: null, avgOpenMs: null, sampleCount: 0 },
        permissions: { screen: "granted", microphone: "granted" },
      };
    };

    const bridge: Pick<DesktopSummonBridge, "getState" | "setShortcuts"> = {
      getState: vi.fn(async () => makeState()),
      setShortcuts: vi.fn(async (next) => {
        config = structuredClone(next);
        return makeState();
      }),
    };

    await registerDesktopBotShortcutsViaBridge(
      [{ botId: "alpha", shortcut: "Alt+9" }],
      bridge,
      { platform: "MacIntel" },
    );

    const finalState = await bridge.getState();
    // "alpha" was rolled back so existing bot "uno" keeps its registered shortcut!
    expect(finalState.shortcuts.botShortcuts["alpha"]).toBeUndefined();
    expect(finalState.shortcuts.botShortcuts["uno"]).toEqual(["alt+2"]);
    const unoReg = finalState.registrations.find(
      (r) => r.target.kind === "bot" && r.target.botId === "uno",
    );
    expect(unoReg?.registered).toBe(true);
  });
});
