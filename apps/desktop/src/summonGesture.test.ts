import { describe, expect, it } from "vitest";

import {
  runSummonGesture,
  SUMMON_CLEAN_MODIFIER_MS,
  type SummonGestureEvent,
  type SummonGestureTarget,
} from "./summonGesture.ts";

const COOPER: SummonGestureTarget = { kind: "bot", botId: "cooper" };
const UNO: SummonGestureTarget = { kind: "bot", botId: "uno" };

function down(
  shortcut: string,
  ts: number,
  extra: Partial<Extract<SummonGestureEvent, { type: "down" }>> = {},
): SummonGestureEvent {
  return {
    type: "down",
    shortcut,
    target: COOPER,
    ts,
    destination: "pill",
    ...extra,
  };
}

const types = (commands: readonly { readonly type: string }[]) => commands.map((c) => c.type);

describe("summon gesture", () => {
  it("⌘/ tap starts listening, a second tap sends", () => {
    const { state, commands } = runSummonGesture([
      down("meta+/", 0),
      { type: "up", shortcut: "meta+/", ts: 90 },
      down("meta+/", 2_000),
    ]);
    expect(types(commands)).toEqual(["start", "hands-free", "send"]);
    expect(commands[0]).toMatchObject({ botId: "cooper", reveal: "now", destination: "pill" });
    expect(state.phase).toBe("idle");
  });

  it("works without key-up (no macOS permission): press to start, press again to send", () => {
    const { commands } = runSummonGesture([down("meta+/", 0), down("meta+/", 1_500)]);
    expect(types(commands)).toEqual(["start", "send"]);
  });

  it("hold 1 s and release sends", () => {
    const { state, commands } = runSummonGesture([
      down("meta+/", 0),
      { type: "up", shortcut: "meta+/", ts: 1_000 },
    ]);
    expect(types(commands)).toEqual(["start", "send"]);
    expect(state.phase).toBe("idle");
  });

  it("OS auto-repeat while holding never toggles", () => {
    const { commands } = runSummonGesture([
      down("meta+/", 0),
      down("meta+/", 500, { isRepeat: true }),
      down("meta+/", 530, { isRepeat: true }),
      // A double delivery of one press (Electron + monitor) without a repeat flag.
      down("meta+/", 40),
      { type: "up", shortcut: "meta+/", ts: 1_000 },
    ]);
    expect(types(commands)).toEqual(["start", "send"]);
  });

  it("a burst of unflagged presses stays one press (sliding debounce)", () => {
    const { commands, state } = runSummonGesture([
      down("meta+/", 0),
      down("meta+/", 100),
      down("meta+/", 200),
      down("meta+/", 300),
    ]);
    expect(types(commands)).toEqual(["start"]);
    expect(state.phase).toBe("listening");
  });

  it("Right ⌘ + C: no bar, no listening, the take is dropped quietly", () => {
    const { state, commands } = runSummonGesture([
      down("right-cmd", 0, { target: UNO, bareModifier: true }),
      { type: "chord", shortcut: "right-cmd", ts: 60 },
      // The reveal timer may still fire late: nothing happens.
      { type: "reveal-timeout", ts: SUMMON_CLEAN_MODIFIER_MS },
    ]);
    expect(types(commands)).toEqual(["start", "schedule-reveal", "cancel"]);
    expect(commands[0]).toMatchObject({ reveal: "after-clean" });
    expect(commands[2]).toMatchObject({ silent: true, neverRevealed: true });
    expect(state.phase).toBe("idle");
  });

  it("Right ⌘ alone: the bar appears once the press is clean and keeps listening", () => {
    const held = runSummonGesture([
      down("right-cmd", 0, { target: UNO, bareModifier: true }),
      { type: "reveal-timeout", ts: SUMMON_CLEAN_MODIFIER_MS },
      { type: "up", shortcut: "right-cmd", ts: 200 },
    ]);
    expect(types(held.commands)).toEqual(["start", "schedule-reveal", "reveal", "hands-free"]);
    expect(held.state.phase).toBe("listening");

    // A quick clean tap (released before the wait) shows the bar right away.
    const quick = runSummonGesture([
      down("right-cmd", 0, { target: UNO, bareModifier: true }),
      { type: "up", shortcut: "right-cmd", ts: 80 },
    ]);
    expect(types(quick.commands)).toEqual(["start", "schedule-reveal", "reveal", "hands-free"]);
  });

  it("Cooper's key then Uno's key mid-utterance switches the target and keeps listening", () => {
    const { state, commands } = runSummonGesture([
      down("meta+/", 0),
      { type: "up", shortcut: "meta+/", ts: 100 },
      down("right-cmd", 1_200, { target: UNO, bareModifier: true }),
      { type: "up", shortcut: "right-cmd", ts: 1_300 },
    ]);
    expect(types(commands)).toEqual(["start", "hands-free", "retarget"]);
    expect(commands[2]).toMatchObject({ botId: "uno" });
    expect(commands.some((c) => c.type === "send")).toBe(false);
    expect(state.phase).toBe("listening");
  });

  it("Right ⌘ + V while dictating hands-free pastes and keeps listening; a clean Right ⌘ tap sends", () => {
    const pasted = runSummonGesture([
      down("right-cmd", 0, { target: UNO, bareModifier: true }),
      { type: "reveal-timeout", ts: SUMMON_CLEAN_MODIFIER_MS },
      { type: "up", shortcut: "right-cmd", ts: 200 },
      down("right-cmd", 3_000, { target: UNO, bareModifier: true }),
      { type: "chord", shortcut: "right-cmd", ts: 3_050 },
    ]);
    expect(types(pasted.commands)).toEqual(["start", "schedule-reveal", "reveal", "hands-free"]);
    expect(pasted.state.phase).toBe("listening");

    const sent = runSummonGesture([
      down("right-cmd", 0, { target: UNO, bareModifier: true }),
      { type: "up", shortcut: "right-cmd", ts: 100 },
      down("right-cmd", 3_000, { target: UNO, bareModifier: true }),
      { type: "up", shortcut: "right-cmd", ts: 3_090 },
    ]);
    expect(types(sent.commands)).toEqual([
      "start",
      "schedule-reveal",
      "reveal",
      "hands-free",
      "send",
    ]);
    expect(sent.state.phase).toBe("idle");
  });

  it("the generic key while talking to a bot means that bot: it sends", () => {
    const { commands } = runSummonGesture([
      down("meta+/", 0),
      down("right-option", 1_000, { target: { kind: "toggle", botId: null }, bareModifier: true }),
      { type: "up", shortcut: "right-option", ts: 1_080 },
    ]);
    expect(types(commands)).toEqual(["start", "send"]);
  });

  it("Esc cancels; dictation ending elsewhere just resets", () => {
    expect(
      types(runSummonGesture([down("meta+/", 0), { type: "escape", ts: 500 }]).commands),
    ).toEqual(["start", "cancel"]);
    const afterStop = runSummonGesture([
      down("meta+/", 0),
      { type: "external-stop", ts: 400 },
      down("meta+/", 1_000),
    ]);
    expect(types(afterStop.commands)).toEqual(["start", "start"]);
  });

  it("goes to the open chat when Uno Work is focused", () => {
    const { commands } = runSummonGesture([down("meta+/", 0, { destination: "work" })]);
    expect(commands[0]).toMatchObject({ type: "start", destination: "work", botId: "cooper" });
  });

  it("keeps the 'open only' shortcut a plain open", () => {
    expect(runSummonGesture([down("alt+c", 0, { gesture: "open" })]).commands[0]).toMatchObject({
      type: "open-type",
      botId: "cooper",
    });
  });

  describe("the second key: talk with screen and camera", () => {
    const EYES = "ctrl+shift+space";
    const eyes = (ts: number, extra: Parameters<typeof down>[2] = {}) =>
      down(EYES, ts, { target: { kind: "screen", botId: null }, ...extra });

    it("starts listening with eyes; pressed again, sends", () => {
      const { state, commands } = runSummonGesture([
        eyes(0),
        { type: "up", shortcut: EYES, ts: 90 },
        eyes(2_000),
      ]);
      expect(types(commands)).toEqual(["start", "hands-free", "send"]);
      expect(commands[0]).toMatchObject({ withScreen: true, reveal: "now", botId: null });
      expect(state.phase).toBe("idle");
    });

    it("joins a take already going, then either key sends", () => {
      for (const last of [down("meta+/", 3_000), eyes(3_000)]) {
        const { commands } = runSummonGesture([
          down("meta+/", 0),
          { type: "up", shortcut: "meta+/", ts: 90 },
          eyes(1_000),
          { type: "up", shortcut: EYES, ts: 1_100 },
          last,
        ]);
        expect(types(commands)).toEqual(["start", "hands-free", "add-screen", "send"]);
      }
    });

    it("the first key alone never looks", () => {
      const { commands } = runSummonGesture([down("meta+/", 0)]);
      expect(commands[0]).not.toHaveProperty("withScreen");
    });

    it("opens over Uno Work too, and joins a take that goes on in its chat", () => {
      expect(runSummonGesture([eyes(0, { destination: "work" })]).commands[0]).toMatchObject({
        type: "start",
        destination: "pill",
        withScreen: true,
      });
      const { state, commands } = runSummonGesture([
        down("meta+/", 0, { destination: "work" }),
        eyes(1_000, { destination: "work" }),
      ]);
      expect(commands.at(-1)).toEqual({ type: "add-screen", destination: "work" });
      expect(state.phase).toBe("listening");
    });

    it("as a lone modifier it looks only after a clean press", () => {
      const bare = (ts: number) =>
        down("right-command", ts, { target: { kind: "screen", botId: null }, bareModifier: true });
      const chord = runSummonGesture([
        bare(0),
        { type: "chord", shortcut: "right-command", ts: 60 },
      ]);
      expect(chord.commands.at(-1)).toMatchObject({ type: "cancel", silent: true });
      expect(types(chord.commands)).not.toContain("reveal");
      const clean = runSummonGesture([bare(0), { type: "reveal-timeout", ts: 150 }]);
      expect(clean.commands.at(-1)).toMatchObject({ type: "reveal", withScreen: true });
      const joined = runSummonGesture([
        down("meta+/", 0),
        bare(1_000),
        { type: "up", shortcut: "right-command", ts: 1_080 },
      ]);
      expect(types(joined.commands)).toEqual(["start", "add-screen"]);
    });
  });

  it("'always listen' sends on any release", () => {
    const { commands } = runSummonGesture([
      down("alt+v", 0, { gesture: "listen" }),
      { type: "up", shortcut: "alt+v", ts: 100 },
    ]);
    expect(types(commands)).toEqual(["start", "send"]);
  });
});
