import type { DesktopSummonShortcutsConfig } from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import { botShortcutLabel } from "./BotShortcutHint";

const config = {
  enabled: true,
  toggleShortcut: "ctrl+space",
  voiceShortcut: "",
  screenShortcut: "",
  botShortcuts: { uno: ["alt+1"] },
} as unknown as DesktopSummonShortcutsConfig;

describe("botShortcutLabel", () => {
  const label = (botId: string, orListenKey: boolean, shortcuts = config) =>
    botShortcutLabel(shortcuts, botId, { orListenKey, platform: "MacIntel" });

  it("shows the bot's own key, else the one that starts listening", () => {
    expect(label("uno", true)).toMatch(/1$/);
    expect(label("nova", true)).toMatch(/Space$/i);
    expect(label("nova", false)).toBeNull();
  });

  it("shows nothing when the shortcuts are off", () => {
    expect(label("uno", true, { ...config, enabled: false })).toBeNull();
  });
});
