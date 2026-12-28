/**
 * `/bots/$botId/settings` — old links and Settings → Connectors land here.
 * A bot's settings open as a wide slide-over panel (`BotSettingsSheet.tsx`)
 * organized into four clear tabs:
 * - `role` — Role & AI (instructions, 2-step models + reasoning, shortcut);
 * - `access` — Access (projects, all account & custom connectors, computers);
 * - `connections` — Connections (Telegram with groups/access, Slack);
 * - `schedules` — Schedules (recurring cloud tasks).
 *
 * Old `?tab=` values (`general`, `computers`, `connectors`, `telegram`, `memory`)
 * still map cleanly onto the right tab.
 *
 * @module components/uno2/BotSettingsView
 */
export type BotSettingsSectionTab = "role" | "access" | "connections" | "schedules";

export const BOT_SETTINGS_TABS = [
  { id: "role", label: "Role & AI" },
  { id: "access", label: "Access" },
  { id: "connections", label: "Connections" },
  { id: "schedules", label: "Recurring" },
] as const;

/** `team`: the side of Access that is about the team. */
export type BotSettingsTab = BotSettingsSectionTab | "team";

const ALIAS_TABS: ReadonlyMap<string, BotSettingsSectionTab> = new Map([
  ["general", "role"],
  ["models", "role"],
  ["memory", "role"],
  ["computers", "access"],
  ["connectors", "access"],
  ["projects", "access"],
  ["telegram", "connections"],
]);

export function parseBotSettingsTab(value: unknown): BotSettingsTab {
  if (typeof value !== "string") return "role";
  const normalized = value.trim().toLowerCase();
  const alias = ALIAS_TABS.get(normalized);
  if (alias) return alias;
  if (normalized === "team") return "team";
  return BOT_SETTINGS_TABS.some((tab) => tab.id === normalized)
    ? (normalized as BotSettingsTab)
    : "role";
}

/** Maps a route tab onto the sheet's initial tab (`null` defaults to `role`). */
export function botSettingsPartOf(tab: BotSettingsTab): BotSettingsTab {
  return tab;
}
