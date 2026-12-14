import { describe, expect, it } from "vitest";

import {
  computeSummonBounds,
  DEFAULT_SUMMON_SHORTCUTS,
  finalizeSummonRegistrations,
  keybindingToElectronAccelerator,
  normalizeSummonShortcutsConfig,
  planSummonRegistrations,
} from "./summonShortcuts.ts";

describe("summonShortcuts", () => {
  it("translates Uno Work keybinding strings to Electron accelerators", () => {
    expect(keybindingToElectronAccelerator("ctrl+space", "darwin")).toBe("Control+Space");
    expect(keybindingToElectronAccelerator("alt+space", "darwin")).toBe("Alt+Space");
    expect(keybindingToElectronAccelerator("ctrl+shift+space", "darwin")).toBe(
      "Control+Shift+Space",
    );
    expect(keybindingToElectronAccelerator("mod+shift+k", "darwin")).toBe(
      "CommandOrControl+Shift+K",
    );
    expect(keybindingToElectronAccelerator("alt+1", "darwin")).toBe("Alt+1");
    expect(keybindingToElectronAccelerator("f8", "darwin")).toBe("F8");
    // Bare letter is rejected so global typing is never broken.
    expect(keybindingToElectronAccelerator("k", "darwin")).toBeNull();
    expect(keybindingToElectronAccelerator("ctrl+", "darwin")).toBeNull();
  });

  it("normalizes partial configs while preserving explicitly cleared shortcuts", () => {
    const normalized = normalizeSummonShortcutsConfig({
      enabled: true,
      toggleShortcut: "Alt+K",
      voiceShortcut: "",
      botShortcuts: { cooper: "Alt+1", empty: "   " },
    });
    expect(normalized).toEqual({
      enabled: true,
      toggleShortcut: "alt+k",
      voiceShortcut: "",
      screenShortcut: DEFAULT_SUMMON_SHORTCUTS.screenShortcut,
      botShortcuts: { cooper: "alt+1" },
    });
  });

  it("flags duplicate shortcuts and OS conflicts explicitly", () => {
    const config = normalizeSummonShortcutsConfig({
      enabled: true,
      toggleShortcut: "ctrl+space",
      voiceShortcut: "alt+space",
      screenShortcut: "ctrl+shift+space",
      botShortcuts: {
        cooper: "ctrl+space", // duplicates toggle
        uno: "alt+2", // OS refuses
        seer: "alt+3", // registers cleanly
      },
    });
    const plan = planSummonRegistrations(config, "darwin");
    const cooperPlan = plan.find((e) => e.target.kind === "bot" && e.target.botId === "cooper");
    expect(cooperPlan?.issue).toBe("duplicate");
    expect(cooperPlan?.conflictWith).toBe("Open Quick Bar");

    const results = finalizeSummonRegistrations(
      config,
      (accelerator) => accelerator !== "Alt+2",
      "darwin",
    );
    const unoResult = results.find((e) => e.target.kind === "bot" && e.target.botId === "uno");
    const seerResult = results.find((e) => e.target.kind === "bot" && e.target.botId === "seer");
    expect(unoResult?.registered).toBe(false);
    expect(unoResult?.issue).toBe("os-conflict");
    expect(seerResult?.registered).toBe(true);
    expect(seerResult?.issue).toBeUndefined();
  });

  it("places Quick Bar at top-center of the active display work area", () => {
    const bounds = computeSummonBounds(
      { x: 100, y: 25, width: 1512, height: 950 },
      { height: 140 },
    );
    expect(bounds).toEqual({
      x: 100 + Math.round((1512 - 604) / 2),
      y: 25 + 56,
      width: 604,
      height: 140,
    });
  });
});
