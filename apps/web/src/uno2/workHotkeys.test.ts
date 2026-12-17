import { describe, expect, it } from "vitest";

import {
  botIdFromPathname,
  botJumpBadgeLabel,
  isWorkDictationSignalFor,
  publishWorkDictation,
  resolveWorkBotHotkey,
  resolveWorkBotTarget,
  WORK_DICTATION_SIGNAL_TTL_MS,
  workDictationStore,
} from "./workHotkeys";

const plain = { metaKey: false, ctrlKey: false, altKey: false, shiftKey: false };
const ORDER = ["cooper", "uno", "seer"];

describe("bot shortcuts inside Uno Work", () => {
  it("⌃1…⌃9 jump to the Nth bot (⌘digits stay the thread jumps)", () => {
    expect(resolveWorkBotHotkey({ ...plain, ctrlKey: true, key: "2", code: "Digit2" })).toEqual({
      kind: "jump",
      index: 1,
    });
    expect(resolveWorkBotHotkey({ ...plain, metaKey: true, key: "2", code: "Digit2" })).toBeNull();
    expect(resolveWorkBotTarget({ kind: "jump", index: 1 }, ORDER, "cooper")).toBe("uno");
    expect(resolveWorkBotTarget({ kind: "jump", index: 7 }, ORDER, "cooper")).toBeNull();
  });

  it("⌥↑ / ⌥↓ step through bots and wrap", () => {
    const up = resolveWorkBotHotkey({ ...plain, altKey: true, key: "ArrowUp", code: "ArrowUp" });
    const downKey = resolveWorkBotHotkey({
      ...plain,
      altKey: true,
      key: "ArrowDown",
      code: "ArrowDown",
    });
    expect(up).toEqual({ kind: "step", delta: -1 });
    expect(resolveWorkBotTarget(up!, ORDER, "cooper")).toBe("seer");
    expect(resolveWorkBotTarget(downKey!, ORDER, "seer")).toBe("cooper");
    // Not on a bot page: ↓ starts at the top, ↑ at the bottom.
    expect(resolveWorkBotTarget(downKey!, ORDER, null)).toBe("cooper");
    expect(resolveWorkBotTarget(up!, ORDER, null)).toBe("seer");
    expect(resolveWorkBotHotkey({ ...plain, key: "ArrowUp", code: "ArrowUp" })).toBeNull();
  });

  it("reads the open bot from the route and labels the badges", () => {
    expect(botIdFromPathname("/bots/cooper")).toBe("cooper");
    expect(botIdFromPathname("/bots/cooper/settings")).toBe("cooper");
    expect(botIdFromPathname("/settings")).toBeNull();
    expect(botJumpBadgeLabel(0, true)).toBe("⌃1");
    expect(botJumpBadgeLabel(0, false)).toBe("Ctrl+1");
    expect(botJumpBadgeLabel(9, true)).toBeNull();
  });

  it("a composer that mounts after navigation still picks up the hotkey start, once", () => {
    publishWorkDictation({ action: "start", botId: "cooper", ts: 1_000 });
    const signal = workDictationStore.get();
    expect(isWorkDictationSignalFor(signal, "cooper", 0, 1_500)).toBe(true);
    expect(isWorkDictationSignalFor(signal, "uno", 0, 1_500)).toBe(false);
    expect(isWorkDictationSignalFor(signal, "cooper", signal!.seq, 1_500)).toBe(false);
    expect(
      isWorkDictationSignalFor(signal, "cooper", 0, 1_000 + WORK_DICTATION_SIGNAL_TTL_MS + 1),
    ).toBe(false);
  });
});
