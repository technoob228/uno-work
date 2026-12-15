import { describe, expect, it } from "vitest";

import {
  computeSummonBounds,
  DEFAULT_SUMMON_SHORTCUTS,
  defaultSummonShortcuts,
  finalizeSummonRegistrations,
  keybindingToElectronAccelerator,
  normalizeSummonShortcutsConfig,
  parseMacSystemShortcutConflicts,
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

  it("avoids macOS Control+Space language-switch default and detects symbolic hotkey conflicts", () => {
    const macDefaults = defaultSummonShortcuts("darwin");
    expect(macDefaults.toggleShortcut).toBe("alt+space");
    expect(macDefaults.voiceShortcut).toBe("alt+shift+space");
    expect(macDefaults.screenShortcut).toBe("ctrl+shift+space");

    const conflicts = parseMacSystemShortcutConflicts(
      JSON.stringify({
        AppleSymbolicHotKeys: {
          "60": { enabled: true, value: { parameters: [32, 49, 262144] } },
          "61": { enabled: true, value: { parameters: [32, 49, 786432] } },
          "64": { enabled: false, value: { parameters: [32, 49, 1048576] } },
        },
      }),
    );
    expect(conflicts.get("control+space")).toBe("macOS Input Sources (language switch)");
    expect(conflicts.get("control+alt+space")).toBe("macOS Input Sources (next language)");
    expect(conflicts.has("command+space")).toBe(false);

    const results = finalizeSummonRegistrations(
      normalizeSummonShortcutsConfig({
        enabled: true,
        toggleShortcut: "ctrl+space",
        voiceShortcut: "alt+shift+space",
        screenShortcut: "ctrl+shift+space",
        botShortcuts: {},
      }),
      () => true,
      "darwin",
      conflicts,
    );
    const toggle = results.find((entry) => entry.target.kind === "toggle");
    expect(toggle?.issue).toBe("system-conflict");
    expect(toggle?.conflictWith).toBe("macOS Input Sources (language switch)");
  });
});
