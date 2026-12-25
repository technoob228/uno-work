import { describe, expect, it } from "vitest";

import { BOT_AVATARS } from "./botProfile.logic";
import { AVATAR_TONES, botTone, EMOJI_TONES } from "./botTone.logic";

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((at) => {
    const part = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(one: string, other: string): number {
  const [dim, bright] = [luminance(one), luminance(other)].toSorted((a, b) => a - b);
  return (bright! + 0.05) / (dim! + 0.05);
}

describe("a bot's color", () => {
  it("is there for every face", () => {
    expect(Object.keys(AVATAR_TONES).toSorted()).toEqual([...BOT_AVATARS].toSorted());
    expect(botTone({ kind: "avatar", avatar: "tide" })).toBe(AVATAR_TONES.tide);
    expect(botTone({ kind: "emoji", emoji: "🦊", tone: "orange" })).toBe(EMOJI_TONES.orange);
  });

  it.each([...Object.entries(AVATAR_TONES), ...Object.entries(EMOJI_TONES)])(
    "reads as text on both themes: %s",
    (_name, tone) => {
      expect(contrast(tone.light, "#ffffff")).toBeGreaterThanOrEqual(4.5);
      // The dark canvas is neutral-950 with a drop of white in it.
      expect(contrast(tone.dark, "#161616")).toBeGreaterThanOrEqual(4.5);
    },
  );
});
