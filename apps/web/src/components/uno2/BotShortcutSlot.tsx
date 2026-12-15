/**
 * The place in a bot's settings for "Shortcut" — a key that calls the bot
 * from anywhere. Desktop only (a browser tab can't take a key from the whole
 * computer), so the web never shows the row. The picker itself is the
 * desktop app's (made separately): it registers here with
 * {@link registerBotShortcutPicker}, and until it does, the row isn't drawn —
 * no control that does nothing.
 *
 * @module components/uno2/BotShortcutSlot
 */
import { createElement, type ComponentType } from "react";

import { isElectron } from "../../env";
import type { BotProfile } from "../../uno2/types";
import { Uno2Row, Uno2Section } from "./uno2Layout";

export type BotShortcutPicker = ComponentType<{ readonly bot: BotProfile }>;

let picker: BotShortcutPicker | null = null;

/** The desktop app's shortcut picker, set once at start. */
export function registerBotShortcutPicker(next: BotShortcutPicker | null): void {
  picker = next;
}

/** Whether the row is drawn: the desktop app with its picker in place. */
export function botShortcutShown(input: {
  readonly desktop: boolean;
  readonly picker: BotShortcutPicker | null;
}): boolean {
  return input.desktop && input.picker !== null;
}

export function BotShortcutSlot(props: { readonly bot: BotProfile }) {
  const Picker = picker;
  if (!Picker || !botShortcutShown({ desktop: isElectron, picker: Picker })) return null;
  return (
    <Uno2Section label="Shortcut" testId="bot-settings-shortcut">
      <Uno2Row
        title={`Call ${props.bot.name} from anywhere`}
        trailing={createElement(Picker, { bot: props.bot })}
      />
    </Uno2Section>
  );
}
