/**
 * Which keys the last screens of the setup teach. Pure: the hook
 * (`useCanonKeys`) feeds it the bots and the saved shortcuts.
 *
 * @module uno2/onboarding/canon/canonKeys
 */
import type { DesktopSummonState } from "@t3tools/contracts";

/** More faces than this is a list to study, not a key to try. */
export const MAX_KEY_BOTS = 6;

/** The key just pressed stays lit this long before the next screen. */
export const LIT_MS = 850;

export interface KeyBot {
  readonly id: string;
  readonly name: string;
  readonly emoji?: string | null | undefined;
  /** As it is printed: "⌃1", "⌥S". */
  readonly keyLabel: string;
  /** Its own key: works in every app, not only in this window. */
  readonly anywhere: boolean;
}

/**
 * The bots to try a key on, in the sidebar's order (⌃1 is the first one
 * there). With many, the ones from this setup come before the rest.
 */
export function keyBots(input: {
  readonly bots: readonly Omit<KeyBot, "keyLabel" | "anywhere">[];
  readonly ownKey: (botId: string) => string | null;
  readonly jumpKey: (index: number) => string | null;
  readonly fresh: ReadonlySet<string>;
}): readonly KeyBot[] {
  const all = input.bots.flatMap((bot, index) => {
    const own = input.ownKey(bot.id);
    const keyLabel = own ?? input.jumpKey(index);
    return keyLabel ? [{ ...bot, keyLabel, anywhere: own !== null }] : [];
  });
  const chosen = new Set(
    [...all.filter((b) => input.fresh.has(b.id)), ...all.filter((b) => !input.fresh.has(b.id))]
      .slice(0, MAX_KEY_BOTS)
      .map((b) => b.id),
  );
  return all.filter((bot) => chosen.has(bot.id));
}

/** The key that calls Uno from any app; null where there is none to teach. */
export function summonKey(state: DesktopSummonState | null): {
  readonly shortcut: string;
  /** macOS doesn't let Uno Work notice it yet. */
  readonly needsPermission: boolean;
} | null {
  if (!state?.shortcuts.enabled || !state.shortcuts.toggleShortcut) return null;
  const { toggleShortcut } = state.shortcuts;
  const registration = state.registrations.find((entry) => entry.target.kind === "toggle");
  // Taken by macOS or another app: a lesson with a key that does nothing is worse than none.
  if (registration?.issue && registration.issue !== "needs-permission") return null;
  return {
    shortcut: toggleShortcut,
    needsPermission:
      registration?.issue === "needs-permission" ||
      // Right ⌥ alone is seen only by the key monitor; a combination works without it.
      (state.nativeHotkeyStatus === "no-permission" && !toggleShortcut.includes("+")),
  };
}
