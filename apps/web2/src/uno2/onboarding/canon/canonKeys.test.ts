import type { DesktopSummonState } from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import { keyBots, MAX_KEY_BOTS, summonKey } from "./canonKeys";

const bots = Array.from({ length: 9 }, (_, i) => ({ id: `b${i}`, name: `Bot ${i}` }));

describe("bot keys to learn", () => {
  it("a bot's own key wins, the others get their number in the sidebar", () => {
    const shown = keyBots({
      bots: bots.slice(0, 2),
      ownKey: (id) => (id === "b1" ? "⌥S" : null),
      jumpKey: (index) => `⌃${index + 1}`,
      fresh: new Set(),
    });
    expect(shown.map((bot) => [bot.keyLabel, bot.anywhere])).toEqual([
      ["⌃1", false],
      ["⌥S", true],
    ]);
  });

  it("with many bots the new ones are shown, each with its real number", () => {
    const shown = keyBots({
      bots,
      ownKey: () => null,
      jumpKey: (index) => `⌃${index + 1}`,
      fresh: new Set(["b8"]),
    });
    expect(shown).toHaveLength(MAX_KEY_BOTS);
    expect(shown.at(-1)).toMatchObject({ id: "b8", keyLabel: "⌃9" });
  });

  it("a bot without any key isn't shown", () => {
    expect(
      keyBots({ bots, ownKey: () => null, jumpKey: () => null, fresh: new Set() }),
    ).toEqual([]);
  });
});

describe("the key that calls Uno", () => {
  const state = (patch: Record<string, unknown>, shortcuts: Record<string, unknown> = {}) =>
    ({
      shortcuts: { enabled: true, toggleShortcut: "right-option", botShortcuts: {}, ...shortcuts },
      registrations: [],
      nativeHotkeyStatus: "listen-tap",
      ...patch,
    }) as unknown as DesktopSummonState;
  const toggle = (issue: string) => [{ target: { kind: "toggle" }, issue }];

  it("is taught only when it works or needs just the permission", () => {
    expect(summonKey(state({}))).toEqual({ shortcut: "right-option", needsPermission: false });
    expect(summonKey(state({ registrations: toggle("needs-permission") }))).toMatchObject({
      needsPermission: true,
    });
    expect(summonKey(state({ nativeHotkeyStatus: "no-permission" }))?.needsPermission).toBe(true);
    expect(summonKey(state({ registrations: toggle("os-conflict") }))).toBeNull();
    expect(summonKey(state({}, { enabled: false }))).toBeNull();
    expect(summonKey(state({}, { toggleShortcut: "" }))).toBeNull();
    expect(summonKey(null)).toBeNull();
  });

  it("a combination needs no permission", () => {
    expect(
      summonKey(state({ nativeHotkeyStatus: "no-permission" }, { toggleShortcut: "alt+space" })),
    ).toEqual({ shortcut: "alt+space", needsPermission: false });
  });
});
