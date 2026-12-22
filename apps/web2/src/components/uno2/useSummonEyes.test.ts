import { afterEach, describe, expect, it, vi } from "vitest";

import { SEES_SCREEN_STORAGE_KEY } from "./SummonPrefs";
import { takeOpensEyes, turnLooksAtScreen, writeEyesMode } from "./useSummonEyes";

describe("takeOpensEyes", () => {
  it("by default only the second key looks", () => {
    expect(takeOpensEyes({ mode: "voice" }, "shortcut")).toBe(false);
    expect(takeOpensEyes({ mode: "voice", withScreen: true }, "shortcut")).toBe(true);
    // Desktop builds before the second key started listening.
    expect(takeOpensEyes({ mode: "screen" }, "shortcut")).toBe(true);
  });

  it("'always with voice' covers every take, not typing", () => {
    expect(takeOpensEyes({ mode: "voice" }, "always")).toBe(true);
    expect(takeOpensEyes({ mode: "type" }, "always")).toBe(false);
  });
});

describe("turnLooksAtScreen", () => {
  const stored = new Map<string, string>();
  const withStorage = (entries: Record<string, string> = {}) => {
    stored.clear();
    for (const [key, value] of Object.entries(entries)) stored.set(key, value);
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => stored.get(key) ?? null,
        setItem: (key: string, value: string) => stored.set(key, value),
      },
    });
  };
  const words = (text: string) => turnLooksAtScreen({ eyesOpen: false, text });
  afterEach(() => vi.unstubAllGlobals());

  it("without the second key only words about the screen open it", () => {
    withStorage();
    expect(words("Что у меня на экране?")).toBe(true);
    expect(words("Почини это вот тут")).toBe(false);
    expect(words("Look at this here")).toBe(false);
    expect(turnLooksAtScreen({ eyesOpen: true, text: "Почини это" })).toBe(true);
  });

  it("who turned 'Sees your screen' off is not looked at because of a word", () => {
    withStorage({ [SEES_SCREEN_STORAGE_KEY]: "0" });
    expect(words("What's on my screen?")).toBe(false);
    // The second key is asked for on purpose.
    expect(turnLooksAtScreen({ eyesOpen: true, text: "What's on my screen?" })).toBe(true);
    // Keeping "With the shortcut" changes nothing; "Always with voice" takes the old "off" back.
    writeEyesMode("shortcut");
    expect(words("What's on my screen?")).toBe(false);
    writeEyesMode("always");
    expect(words("What's on my screen?")).toBe(true);
  });
});
