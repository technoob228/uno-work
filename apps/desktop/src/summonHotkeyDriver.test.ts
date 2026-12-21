import type { DesktopSummonShortcutsConfig } from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import type { SummonGestureCommand, SummonGestureDestination } from "./summonGesture.ts";
import { createSummonHotkeyDriver, ELECTRON_PRESS_GRACE_MS } from "./summonHotkeyDriver.ts";

const CONFIG: DesktopSummonShortcutsConfig = {
  enabled: true,
  toggleShortcut: "right-option",
  voiceShortcut: "",
  screenShortcut: "",
  botShortcuts: { cooper: ["meta+/"], uno: ["right-cmd"] },
  shortcutGestures: {},
};

function setup(options: { destination?: SummonGestureDestination } = {}) {
  let clock = 1_000;
  const timers: Array<{ at: number; fn: () => void; id: number }> = [];
  let nextId = 1;
  const pressHandlers = new Map<string, () => void>();
  const executed: Array<{
    command: SummonGestureCommand;
    botId: string | null;
    targetKind: string | null;
  }> = [];
  let monitorShortcuts: readonly string[] = [];
  let destination: SummonGestureDestination = options.destination ?? "pill";
  const driver = createSummonHotkeyDriver({
    registerGlobal: (accelerator, onPress) => {
      pressHandlers.set(accelerator, onPress);
      return true;
    },
    unregisterGlobal: (accelerator) => {
      pressHandlers.delete(accelerator);
    },
    setMonitorShortcuts: (shortcuts) => {
      monitorShortcuts = shortcuts;
    },
    getDestination: () => destination,
    execute: (command, context) =>
      executed.push({ command, botId: context.botId, targetKind: context.targetKind }),
    now: () => clock,
    setTimer: (fn, ms) => {
      const id = nextId++;
      timers.push({ at: clock + ms, fn, id });
      return id;
    },
    clearTimer: (handle) => {
      const index = timers.findIndex((timer) => timer.id === handle);
      if (index >= 0) timers.splice(index, 1);
    },
    platform: "darwin",
  });
  const advance = (ms: number) => {
    clock += ms;
    for (const timer of timers.filter((t) => t.at <= clock)) {
      timers.splice(timers.indexOf(timer), 1);
      timer.fn();
    }
  };
  return {
    driver,
    executed,
    advance,
    now: () => clock,
    electronPress: (accelerator: string) => pressHandlers.get(accelerator)?.(),
    monitorShortcuts: () => monitorShortcuts,
    setDestination: (next: SummonGestureDestination) => {
      destination = next;
    },
  };
}

const commandTypes = (executed: ReadonlyArray<{ command: SummonGestureCommand }>) =>
  executed.map((entry) => entry.command.type);

describe("summon hotkey driver", () => {
  it("without keyboard monitoring: ⌘/ via Electron toggles, Right ⌘ is not pretended to work", () => {
    const t = setup();
    const entries = t.driver.apply(CONFIG, { monitorActive: false });
    expect(entries.find((e) => e.shortcut === "right-cmd")).toMatchObject({
      registered: false,
      issue: "needs-permission",
    });
    expect(t.monitorShortcuts()).toEqual([]);
    t.electronPress("Command+/");
    t.advance(2_000);
    t.electronPress("Command+/");
    expect(commandTypes(t.executed)).toEqual(["start", "send"]);
  });

  it("one press seen by both Electron and the monitor counts once; release sends after a hold", () => {
    const t = setup();
    t.driver.apply(CONFIG, { monitorActive: true });
    expect(t.monitorShortcuts()).toEqual(expect.arrayContaining(["meta+/", "right-cmd"]));
    t.electronPress("Command+/");
    t.driver.onMonitorEvent({ type: "down", shortcut: "meta+/", ts: t.now() });
    t.advance(ELECTRON_PRESS_GRACE_MS + 10);
    t.advance(1_000);
    t.driver.onMonitorEvent({ type: "up", shortcut: "meta+/", ts: t.now() });
    expect(commandTypes(t.executed)).toEqual(["start", "send"]);
  });

  it("if the monitor misses a press, Electron's press still counts after the grace period", () => {
    const t = setup();
    t.driver.apply(CONFIG, { monitorActive: true });
    t.electronPress("Command+/");
    expect(t.executed).toHaveLength(0);
    t.advance(ELECTRON_PRESS_GRACE_MS + 1);
    expect(commandTypes(t.executed)).toEqual(["start"]);
  });

  it("Right ⌘ + C: nothing reaches the bar", () => {
    const t = setup();
    t.driver.apply(CONFIG, { monitorActive: true });
    t.driver.onMonitorEvent({ type: "down", shortcut: "right-cmd", ts: t.now() });
    t.advance(40);
    t.driver.onMonitorEvent({ type: "chord", shortcut: "right-cmd", ts: t.now() });
    t.advance(500);
    expect(commandTypes(t.executed)).toEqual(["start", "cancel"]);
    expect(t.executed[0]?.command).toMatchObject({ reveal: "after-clean" });
    expect(t.executed[1]?.command).toMatchObject({ silent: true, neverRevealed: true });
  });

  it("Right ⌘ alone: the bar shows after the clean wait, for bot Uno", () => {
    const t = setup();
    t.driver.apply(CONFIG, { monitorActive: true });
    t.driver.onMonitorEvent({ type: "down", shortcut: "right-cmd", ts: t.now() });
    t.advance(200);
    expect(commandTypes(t.executed)).toEqual(["start", "reveal"]);
    expect(t.executed[1]?.botId).toBe("uno");
    expect(t.executed[1]?.targetKind).toBe("bot");
  });

  it("tells which kind of shortcut opened the bar (the toggle key for onboarding)", () => {
    const t = setup();
    t.driver.apply(CONFIG, { monitorActive: true });
    t.driver.onMonitorEvent({ type: "down", shortcut: "right-option", ts: t.now() });
    t.advance(200);
    expect(t.executed.length).toBeGreaterThan(0);
    expect(t.executed.every((entry) => entry.targetKind === "toggle")).toBe(true);
  });

  it("Uno Work focused + Cooper's hotkey → dictation in Cooper's chat, no Quick Bar", () => {
    const t = setup({ destination: "work" });
    t.driver.apply(CONFIG, { monitorActive: false });
    t.electronPress("Command+/");
    expect(t.executed).toHaveLength(1);
    expect(t.executed[0]?.command).toMatchObject({
      type: "start",
      destination: "work",
      botId: "cooper",
      reveal: "now",
    });
    // Focus moving mid-gesture does not split it: the second press ends it in Work.
    t.setDestination("pill");
    t.advance(1_000);
    t.electronPress("Command+/");
    expect(t.executed[1]?.command).toMatchObject({ type: "send", destination: "work" });
  });

  it("Cooper then Uno while listening: target switches, nothing is sent", () => {
    const t = setup();
    t.driver.apply(CONFIG, { monitorActive: true });
    t.driver.onMonitorEvent({ type: "down", shortcut: "meta+/", ts: t.now() });
    t.advance(80);
    t.driver.onMonitorEvent({ type: "up", shortcut: "meta+/", ts: t.now() });
    t.advance(900);
    t.driver.onMonitorEvent({ type: "down", shortcut: "right-cmd", ts: t.now() });
    t.advance(60);
    t.driver.onMonitorEvent({ type: "up", shortcut: "right-cmd", ts: t.now() });
    expect(commandTypes(t.executed)).toEqual(["start", "hands-free", "retarget"]);
    expect(t.executed[2]?.command).toMatchObject({ botId: "uno" });
    expect(t.driver.getState().phase).toBe("listening");
  });

  it("dictation ended in the bar (Enter) resets the gesture", () => {
    const t = setup();
    t.driver.apply(CONFIG, { monitorActive: false });
    t.electronPress("Command+/");
    t.driver.externalStop("pill");
    t.advance(1_000);
    t.electronPress("Command+/");
    expect(commandTypes(t.executed)).toEqual(["start", "start"]);
  });
});
