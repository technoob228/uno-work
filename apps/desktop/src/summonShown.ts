/**
 * "The Quick Bar was just shown" for the Uno Work windows (not the bar
 * itself). The magic onboarding listens for it to know the person really
 * pressed their summon key (`DesktopSummonBridge.onQuickBarShown`).
 *
 * Pure: no Electron import, so it is unit-tested directly.
 *
 * @module summonShown
 */
import type { DesktopQuickBarShownEvent } from "@t3tools/contracts";

import type { SummonGestureTargetKind } from "./summonGesture.ts";

export const SUMMON_SHOWN_CHANNEL = "desktop:summon-shown";

/** What made the bar open: a global shortcut (which one), or anything else. */
export type SummonOpenTrigger =
  | { readonly kind: "hotkey"; readonly shortcut: SummonGestureTargetKind }
  | { readonly kind: "other" };

export function quickBarShownEvent(
  trigger: SummonOpenTrigger | undefined,
  ts: number,
): DesktopQuickBarShownEvent {
  return trigger?.kind === "hotkey"
    ? { reason: "hotkey", shortcut: trigger.shortcut, ts }
    : { reason: "other", ts };
}

/** A hotkey trigger for the gesture's shortcut kind; `other` when it is unknown. */
export function hotkeyTrigger(kind: SummonGestureTargetKind | null | undefined): SummonOpenTrigger {
  return kind ? { kind: "hotkey", shortcut: kind } : { kind: "other" };
}

export interface ShownEventTarget {
  isDestroyed(): boolean;
  readonly webContents: { send(channel: string, payload: unknown): void };
}

/** Sends the event to every live window except the bar; returns how many got it. */
export function broadcastQuickBarShown(
  windows: ReadonlyArray<ShownEventTarget>,
  isSummonWindow: (window: ShownEventTarget) => boolean,
  event: DesktopQuickBarShownEvent,
): number {
  let sent = 0;
  for (const window of windows) {
    if (window.isDestroyed() || isSummonWindow(window)) continue;
    try {
      window.webContents.send(SUMMON_SHOWN_CHANNEL, event);
      sent += 1;
    } catch {
      // A window closing right now: nothing to tell it.
    }
  }
  return sent;
}
