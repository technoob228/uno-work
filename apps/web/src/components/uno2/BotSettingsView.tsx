/**
 * `/bots/$botId/settings` — old links and Settings → Connectors land here.
 * A bot's settings are a sheet over its conversation now
 * (`BotSettingsSheet.tsx`), so this route opens the conversation with the
 * sheet open; closing it leaves the conversation. `?tab=` is still read:
 * `telegram` and `schedules` open that part; anything else (`access`,
 * `computers`, `connectors`, `memory`, `general`) is the main screen.
 *
 * @module components/uno2/BotSettingsView
 */
import type { BotSettingsPart } from "./BotSettingsSheet";

export const BOT_SETTINGS_TABS = [
  { id: "general", label: "General" },
  { id: "telegram", label: "Telegram" },
  { id: "schedules", label: "Schedules" },
  { id: "access", label: "Connectors & Computers" },
  { id: "memory", label: "Memory" },
] as const;

export type BotSettingsTab = (typeof BOT_SETTINGS_TABS)[number]["id"];

/** Tabs that were merged into Connectors & Computers. */
const MERGED_TABS: ReadonlyMap<string, BotSettingsTab> = new Map([
  ["computers", "access"],
  ["connectors", "access"],
]);

export function parseBotSettingsTab(value: unknown): BotSettingsTab {
  if (typeof value !== "string") return "general";
  const merged = MERGED_TABS.get(value);
  if (merged) return merged;
  return BOT_SETTINGS_TABS.some((tab) => tab.id === value) ? (value as BotSettingsTab) : "general";
}

/** The part a tab opens in the sheet; null — the main screen. */
export function botSettingsPartOf(tab: BotSettingsTab): BotSettingsPart | null {
  return tab === "telegram" || tab === "schedules" ? tab : null;
}
