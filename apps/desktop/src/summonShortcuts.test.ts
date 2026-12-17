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
  resolveDualModeHotkeyDown,
  resolveDualModeHotkeyUp,
  resolveSummonWindowBounds,
  shortcutFromBeforeInputEvent,
  SUMMON_WINDOW_TOP_OFFSET,
  SUMMON_WINDOW_WIDTH,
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
    // On macOS, native hotkey helper supports bare modifiers & arbitrary single keys; non-mac rejects bare letters.
    expect(keybindingToElectronAccelerator("right-option", "darwin")).toBe("Native:right-option");
    expect(keybindingToElectronAccelerator("fn", "darwin")).toBe("Native:fn");
    expect(keybindingToElectronAccelerator("k", "darwin")).toBe("Native:k");
    expect(keybindingToElectronAccelerator("k", "linux")).toBeNull();
    expect(keybindingToElectronAccelerator("ctrl+", "darwin")).toBeNull();
  });

  it("normalizes partial configs while preserving explicitly cleared shortcuts and multi-shortcuts per bot", () => {
    const normalized = normalizeSummonShortcutsConfig({
      enabled: true,
      toggleShortcut: "Alt+K",
      voiceShortcut: "",
      botShortcuts: { cooper: ["Alt+C", "Alt+M", "alt+c"], uno: "Alt+1", empty: "   " },
    });
    expect(normalized).toEqual({
      enabled: true,
      toggleShortcut: "alt+k",
      voiceShortcut: "",
      screenShortcut: DEFAULT_SUMMON_SHORTCUTS.screenShortcut,
      botShortcuts: { cooper: ["alt+c", "alt+m"], uno: ["alt+1"] },
      shortcutGestures: {},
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

  it("places compact Skydive pill at top-center of the active display work area", () => {
    expect(SUMMON_WINDOW_WIDTH).toBeLessThanOrEqual(460);
    const bounds = computeSummonBounds(
      { x: 100, y: 25, width: 1512, height: 950 },
      { height: 64 },
    );
    expect(bounds).toEqual({
      x: 100 + Math.round((1512 - SUMMON_WINDOW_WIDTH) / 2),
      y: 25 + SUMMON_WINDOW_TOP_OFFSET,
      width: SUMMON_WINDOW_WIDTH,
      height: 64,
    });
  });

  it("handles dual-mode tap/hold hotkey transitions and focused before-input matching", () => {
    // 1st press while closed → start listening at 0ms
    expect(
      resolveDualModeHotkeyDown({
        isVisible: false,
        isListening: false,
        sameTarget: true,
        gesture: "smart",
      }),
    ).toBe("start-voice");

    // Quick tap (< 280ms) → keep pill open & listening hands-free
    expect(resolveDualModeHotkeyUp({ heldMs: 110, startedByDown: "start-voice" })).toBe(
      "keep-hands-free",
    );

    // Hold (>= 280ms) → push-to-talk release sends immediately
    expect(resolveDualModeHotkeyUp({ heldMs: 320, startedByDown: "start-voice" })).toBe(
      "release-send",
    );

    // 2nd press while listening hands-free for same bot → stop & send
    expect(
      resolveDualModeHotkeyDown({
        isVisible: true,
        isListening: true,
        sameTarget: true,
        gesture: "smart",
      }),
    ).toBe("stop-and-send");
    expect(resolveDualModeHotkeyUp({ heldMs: 90, startedByDown: "stop-and-send" })).toBe("ignore");

    // Pressing a different bot's shortcut while listening switches to it and keeps listening
    expect(
      resolveDualModeHotkeyDown({
        isVisible: true,
        isListening: true,
        sameTarget: false,
        gesture: "smart",
      }),
    ).toBe("start-voice");

    // Focused window before-input mapping for bare Right Option & combos
    expect(shortcutFromBeforeInputEvent({ code: "AltRight", key: "Alt", alt: true })).toBe(
      "right-option",
    );
    expect(shortcutFromBeforeInputEvent({ code: "Space", key: " ", alt: true })).toBe("alt+space");
  });

  it("avoids macOS Control+Space and Option+Space conflicts with Right Option default", () => {
    const macDefaults = defaultSummonShortcuts("darwin");
    expect(macDefaults.toggleShortcut).toBe("right-option");
    expect(macDefaults.voiceShortcut).toBe("");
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

  it("remembers dragged Quick Bar position and falls back safely if display disappears", () => {
    const primary = { x: 0, y: 25, width: 1440, height: 875 };
    const secondary = { x: 1440, y: 0, width: 1920, height: 1080 };
    const restored = resolveSummonWindowBounds(
      { x: 1620, y: 240 },
      [primary, secondary],
      primary,
      { height: 160 },
    );
    expect(restored.x).toBe(1620);
    expect(restored.y).toBe(240);

    const fallback = resolveSummonWindowBounds(
      { x: 1620, y: 240 },
      [primary],
      primary,
      { height: 160 },
    );
    expect(fallback.x).toBe(Math.round((1440 - SUMMON_WINDOW_WIDTH) / 2));
    expect(fallback.y).toBeGreaterThanOrEqual(primary.y);
  });
});
