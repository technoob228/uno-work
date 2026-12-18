import { describe, expect, it } from "vitest";

import type { BotMessage, BotProfile } from "../../uno2/types";
import {
  buildScreenActivePanel,
  cycleSummonBot,
  extractSummonExchange,
  formatSummonShortcutLabel,
  resolveArrowBotSwitchDelta,
  resolveSummonBot,
  resolveSummonBotJumpIndex,
  summonInputPlaceholder,
  shouldAutoSendVoice,
  shouldSuppressSummonTriggerKey,
  shouldTypeCancelListening,
} from "./summonBar.logic";

const makeBot = (id: string, name: string): BotProfile => ({
  id,
  name,
  emoji: "",
  role: "Assistant",
  projects: [],
  allowed_computers: [],
  model_roles: { voice: "voice", worker: "coder", distill: "distill" },
  engine: "fluid",
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:00:00Z",
});

const makeMsg = (seq: number, sender: "user" | "bot", text: string): BotMessage => ({
  seq,
  id: `msg-${seq}`,
  sender,
  text,
  created_at: "2026-12-14T20:00:00Z",
});

describe("summonBar.logic", () => {
  const bots = [makeBot("cooper", "Cooper"), makeBot("uno", "Uno"), makeBot("seer", "Seer")];

  it("resolves target bot with explicit > current > last > default priority", () => {
    expect(
      resolveSummonBot(bots, { requestedBotId: "seer", currentBotId: "uno", lastBotId: "cooper" })
        ?.id,
    ).toBe("seer");
    expect(resolveSummonBot(bots, { requestedBotId: "missing", currentBotId: "uno" })?.id).toBe(
      "uno",
    );
    expect(resolveSummonBot(bots, {})?.id).toBe("cooper");
  });

  it("cycles bots forwards and backwards with wrap-around", () => {
    expect(cycleSummonBot(bots, "cooper", 1)?.id).toBe("uno");
    expect(cycleSummonBot(bots, "seer", 1)?.id).toBe("cooper");
    expect(cycleSummonBot(bots, "cooper", -1)?.id).toBe("seer");
  });

  it("switches bots with bare ←/→ only when the field is empty or listening", () => {
    const plain = { metaKey: false, ctrlKey: false, altKey: false, shiftKey: false };
    expect(
      resolveArrowBotSwitchDelta(
        { ...plain, key: "ArrowRight" },
        { draft: "", isListening: false, botCount: 3 },
      ),
    ).toBe(1);
    expect(
      resolveArrowBotSwitchDelta(
        { ...plain, key: "ArrowLeft" },
        { draft: "some text", isListening: true, botCount: 3 },
      ),
    ).toBe(-1);
    expect(
      resolveArrowBotSwitchDelta(
        { ...plain, key: "ArrowLeft" },
        { draft: "some text", isListening: false, botCount: 3 },
      ),
    ).toBeNull();
    // ⌘← / ⌘→ keep moving the caret to line start / end, even in an empty field.
    expect(
      resolveArrowBotSwitchDelta(
        { ...plain, metaKey: true, key: "ArrowRight" },
        { draft: "some text", isListening: false, botCount: 3 },
      ),
    ).toBeNull();
    expect(
      resolveArrowBotSwitchDelta(
        { ...plain, metaKey: true, key: "ArrowLeft" },
        { draft: "", isListening: false, botCount: 3 },
      ),
    ).toBeNull();
    // A field holding only spaces is not empty: ← moves the caret.
    expect(
      resolveArrowBotSwitchDelta(
        { ...plain, key: "ArrowLeft" },
        { draft: "  ", isListening: false, botCount: 3 },
      ),
    ).toBeNull();
    expect(
      resolveArrowBotSwitchDelta(
        { ...plain, key: "ArrowRight" },
        { draft: "", isListening: false, botCount: 1 },
      ),
    ).toBeNull();
  });

  it("jumps to bot N with ⌘1…⌘9 and hints the arrows in an empty field", () => {
    const plain = { metaKey: false, ctrlKey: false, altKey: false, shiftKey: false };
    expect(resolveSummonBotJumpIndex({ ...plain, metaKey: true, key: "2", code: "Digit2" })).toBe(
      1,
    );
    // Russian layout: the key is the same physical digit.
    expect(resolveSummonBotJumpIndex({ ...plain, metaKey: true, key: '"', code: "Digit2" })).toBe(
      1,
    );
    expect(resolveSummonBotJumpIndex({ ...plain, key: "2", code: "Digit2" })).toBeNull();
    expect(
      resolveSummonBotJumpIndex({ ...plain, metaKey: true, key: "0", code: "Digit0" }),
    ).toBeNull();
    expect(summonInputPlaceholder("Cooper", 3)).toBe("Ask Cooper…");
    expect(summonInputPlaceholder("A very long bot name indeed", 3)).toBe("Ask A very long bot n…");
    expect(summonInputPlaceholder("Cooper", 1)).toBe("Ask Cooper…");
  });

  it("switches smoothly from hands-free listening to typing on printable characters", () => {
    const plain = { metaKey: false, ctrlKey: false, altKey: false };
    expect(shouldTypeCancelListening({ ...plain, key: "п" })).toBe(true);
    expect(shouldTypeCancelListening({ ...plain, key: "a" })).toBe(true);
    expect(shouldTypeCancelListening({ ...plain, key: " " })).toBe(false);
    expect(shouldTypeCancelListening({ ...plain, key: "ArrowLeft" })).toBe(false);
    expect(shouldTypeCancelListening({ ...plain, metaKey: true, key: "c" })).toBe(false);
  });

  it("distinguishes quick tap from push-to-talk hold", () => {
    expect(shouldAutoSendVoice(120)).toBe(false);
    expect(shouldAutoSendVoice(280)).toBe(true);
    expect(shouldAutoSendVoice(1400)).toBe(true);
  });

  it("formats shortcut labels for macOS and non-macOS", () => {
    expect(formatSummonShortcutLabel("ctrl+space", "MacIntel")).toBe("⌃Space");
    expect(formatSummonShortcutLabel("alt+1", "MacIntel")).toBe("⌥1");
    expect(formatSummonShortcutLabel("ctrl+shift+space", "Win32")).toBe("Ctrl+Shift+Space");
  });

  it("builds active_panel screen context cleanly", () => {
    const panel = buildScreenActivePanel(
      {
        ok: true,
        mode: "window",
        sourceTitle: "Cursor — SummonBar.tsx",
        width: 1280,
        height: 800,
        mimeType: "image/jpeg",
        imageBase64: "AAAA",
        capturedAt: "2026-12-14T20:00:00Z",
      },
      "TypeScript compiler error on line 42.",
    );
    expect(panel).toEqual({
      source: "app",
      title: "Window: Cursor — SummonBar.tsx",
      kind: "screen",
      content_excerpt: "TypeScript compiler error on line 42.",
    });
  });

  it("extracts latest user + bot replies after session baseline", () => {
    const stream = [
      makeMsg(1, "user", "Old message"),
      makeMsg(2, "bot", "Old reply"),
      makeMsg(3, "user", "Quick question"),
      makeMsg(4, "bot", "Quick answer"),
    ];
    const exchange = extractSummonExchange(stream, 2);
    expect(exchange.userMessage?.text).toBe("Quick question");
    expect(exchange.botMessages.map((m) => m.text)).toEqual(["Quick answer"]);
  });

  it("suppresses leaked summon hotkey characters like '+' or 'k' without blocking normal typing", () => {
    const baseEvent = { repeat: false, altKey: false, ctrlKey: false, metaKey: false };
    expect(
      shouldSuppressSummonTriggerKey(
        { ...baseEvent, key: "+", code: "Equal" },
        { openedAtMs: 1000, triggerKey: null },
        1045,
      ),
    ).toBe(true);
    expect(
      shouldSuppressSummonTriggerKey(
        { ...baseEvent, key: "+", code: "Equal" },
        { openedAtMs: 1000, triggerKey: "=" },
        1180,
      ),
    ).toBe(true);
    expect(
      shouldSuppressSummonTriggerKey(
        { ...baseEvent, key: "≠", code: "Equal", altKey: true },
        { openedAtMs: 1000, triggerKey: "Alt" },
        1050,
      ),
    ).toBe(true);
    expect(
      shouldSuppressSummonTriggerKey(
        { ...baseEvent, key: "п", code: "KeyG" },
        { openedAtMs: 1000, triggerKey: "Alt" },
        1050,
      ),
    ).toBe(false);
    expect(
      shouldSuppressSummonTriggerKey(
        { ...baseEvent, key: "k", code: "KeyK", repeat: true },
        { openedAtMs: 1000, triggerKey: "k" },
        1600,
        { holdTriggerKey: "k" },
      ),
    ).toBe(true);
  });
});
