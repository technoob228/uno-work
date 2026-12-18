import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";
import { describe, expect, it } from "vitest";

import {
  computeSummonBounds,
  DEFAULT_SUMMON_SHORTCUTS,
  defaultSummonShortcuts,
  finalizeSummonRegistrations,
  keybindingToElectronAccelerator,
  normalizeSummonShortcutsConfig,
  parseMacSystemShortcutConflicts,
  normalizeSummonShortcut,
  planSummonRegistrations,
  classifySummonShortcut,
  readSummonShortcutsConfig,
  resolveSummonWindowBounds,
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
    // Lone modifiers go to the native key monitor; a lone letter is never owned.
    expect(keybindingToElectronAccelerator("right-option", "darwin")).toBe("Native:right-option");
    expect(keybindingToElectronAccelerator("fn", "darwin")).toBe("Native:fn");
    expect(keybindingToElectronAccelerator("k", "darwin")).toBeNull();
    expect(keybindingToElectronAccelerator("shift+k", "darwin")).toBeNull();
    expect(keybindingToElectronAccelerator("k", "linux")).toBeNull();
    expect(keybindingToElectronAccelerator("ctrl+", "darwin")).toBeNull();
    expect(keybindingToElectronAccelerator("meta+/", "darwin")).toBe("Command+/");
    expect(keybindingToElectronAccelerator("cmd+/", "darwin")).toBe("Command+/");
  });

  it("spells every shortcut one way (cmd/meta/command/super → meta) and migrates saved prefs", () => {
    expect(normalizeSummonShortcut("cmd+/")).toBe("meta+/");
    expect(normalizeSummonShortcut("Command+/")).toBe("meta+/");
    expect(normalizeSummonShortcut("super+/")).toBe("meta+/");
    expect(normalizeSummonShortcut("meta+/")).toBe("meta+/");
    expect(normalizeSummonShortcut("shift+cmd+option+k")).toBe("alt+shift+meta+k");
    expect(normalizeSummonShortcut("Control+Space")).toBe("ctrl+space");
    expect(normalizeSummonShortcut("right-command")).toBe("right-cmd");
    expect(normalizeSummonShortcut("ctrl+return")).toBe("ctrl+enter");
    expect(classifySummonShortcut("right-cmd")).toBe("bare-modifier");
    expect(classifySummonShortcut("meta+/")).toBe("combo");
    expect(classifySummonShortcut("f18")).toBe("single-safe");
    expect(classifySummonShortcut("k")).toBe("single-typing");

    const dir = FS.mkdtempSync(Path.join(OS.tmpdir(), "summon-prefs-"));
    const file = Path.join(dir, "summon-shortcuts.json");
    FS.writeFileSync(
      file,
      JSON.stringify({
        enabled: true,
        toggleShortcut: "right-option",
        voiceShortcut: "",
        screenShortcut: "ctrl+shift+space",
        botShortcuts: { cooper: ["cmd+/"], uno: ["right-cmd"] },
        shortcutGestures: { "cmd+/": "smart" },
      }),
    );
    const config = readSummonShortcutsConfig(file);
    expect(config.botShortcuts).toEqual({ cooper: ["meta+/"], uno: ["right-cmd"] });
    expect(config.shortcutGestures).toEqual({ "meta+/": "smart" });
    const onDisk = JSON.parse(FS.readFileSync(file, "utf8")) as { botShortcuts: unknown };
    expect(onDisk.botShortcuts).toEqual({ cooper: ["meta+/"], uno: ["right-cmd"] });
    FS.rmSync(dir, { recursive: true, force: true });
  });

  it("reports lone modifiers honestly when keyboard monitoring is off, and lone letters as single-key", () => {
    const config = normalizeSummonShortcutsConfig({
      enabled: true,
      toggleShortcut: "right-option",
      voiceShortcut: "",
      screenShortcut: "",
      botShortcuts: { cooper: ["meta+/"], uno: ["right-cmd"], seer: ["k"] },
    });
    const registered: string[] = [];
    const withoutMonitor = finalizeSummonRegistrations(
      config,
      (accelerator) => {
        registered.push(accelerator);
        return true;
      },
      "darwin",
      undefined,
      { nativeModifiers: false },
    );
    expect(registered).toEqual(["Command+/"]);
    const uno = withoutMonitor.find((e) => e.target.kind === "bot" && e.target.botId === "uno");
    expect(uno).toMatchObject({ registered: false, issue: "needs-permission" });
    const toggle = withoutMonitor.find((e) => e.target.kind === "toggle");
    expect(toggle).toMatchObject({ registered: false, issue: "needs-permission" });
    const seer = withoutMonitor.find((e) => e.target.kind === "bot" && e.target.botId === "seer");
    expect(seer).toMatchObject({ registered: false, issue: "single-key" });

    const withMonitor = finalizeSummonRegistrations(config, () => true, "darwin", undefined, {
      nativeModifiers: true,
    });
    expect(
      withMonitor.find((e) => e.target.kind === "bot" && e.target.botId === "uno")?.registered,
    ).toBe(true);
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
    const bounds = computeSummonBounds({ x: 100, y: 25, width: 1512, height: 950 }, { height: 64 });
    expect(bounds).toEqual({
      x: 100 + Math.round((1512 - SUMMON_WINDOW_WIDTH) / 2),
      y: 25 + SUMMON_WINDOW_TOP_OFFSET,
      width: SUMMON_WINDOW_WIDTH,
      height: 64,
    });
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
    const restored = resolveSummonWindowBounds({ x: 1620, y: 240 }, [primary, secondary], primary, {
      height: 160,
    });
    expect(restored.x).toBe(1620);
    expect(restored.y).toBe(240);

    const fallback = resolveSummonWindowBounds({ x: 1620, y: 240 }, [primary], primary, {
      height: 160,
    });
    expect(fallback.x).toBe(Math.round((1440 - SUMMON_WINDOW_WIDTH) / 2));
    expect(fallback.y).toBeGreaterThanOrEqual(primary.y);
  });
});
