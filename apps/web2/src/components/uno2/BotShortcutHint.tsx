/**
 * The key that calls a bot, shown faintly by its name: the shortcuts are hard
 * to keep in mind. A bot without its own key shows the one that
 * starts listening for whoever is on screen. Nothing in a browser tab, where
 * no key works outside the page.
 *
 * @module components/uno2/BotShortcutHint
 */
import type { DesktopSummonShortcutsConfig } from "@t3tools/contracts";

import { cn } from "../../lib/utils";
import { listBotShortcutValues, useSummonShortcuts } from "../../uno2/useSummonShortcuts";
import { formatSummonShortcutLabel } from "./summonBar.logic";

export function botShortcutLabel(
  shortcuts: DesktopSummonShortcutsConfig | undefined,
  botId: string,
  options: { readonly orListenKey: boolean; readonly platform?: string },
): string | null {
  if (!shortcuts?.enabled) return null;
  const own = listBotShortcutValues(shortcuts.botShortcuts[botId])[0];
  const key = own ?? (options.orListenKey ? shortcuts.toggleShortcut : "");
  return key ? formatSummonShortcutLabel(key, options.platform) : null;
}

export function BotShortcutHint(props: {
  readonly botId: string;
  readonly className?: string | undefined;
}) {
  const { state } = useSummonShortcuts();
  const label = botShortcutLabel(state?.shortcuts, props.botId, { orListenKey: true });
  if (!label) return null;
  return (
    <span
      data-testid="bot-shortcut-hint"
      title={`${label} — talk, press again to send`}
      className={cn("shrink-0 text-xs text-muted-foreground/70", props.className)}
    >
      {label}
    </span>
  );
}
