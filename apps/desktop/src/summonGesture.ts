/**
 * One source of truth for the summon hotkey gesture (pure, unit-tested).
 *
 * The desktop main process feeds key events into `reduceSummonGesture` and
 * executes the returned commands; the Quick Bar page and the Uno Work window
 * only follow them. Semantics (Misha, 17.12):
 *
 * - Press = start listening right away (Quick Bar, or the bot's chat when Uno
 *   Work is focused).
 * - Press the same hotkey again = stop and send. Works without any macOS
 *   permission (Electron reports only presses).
 * - When key-up is known (keyboard monitoring allowed): hold ≥ 280 ms and
 *   release = send; a short tap keeps listening until the next press.
 * - OS auto-repeat never toggles.
 * - Another bot's hotkey while listening = switch the target, keep listening.
 * - A lone modifier (Right ⌘) starts the microphone at once but shows the bar
 *   only if no other key joins within ~150 ms; a chord (Right ⌘ + C) drops the
 *   take silently.
 * - The second key ("screen") is the same gesture with eyes: it starts listening
 *   with the screen and camera on, or adds them to a take already going in the
 *   Quick Bar. Pressed again (or the first key pressed), it sends.
 * - Esc = cancel.
 *
 * @module summonGesture
 */
import type { DesktopSummonShortcutGesture } from "@t3tools/contracts";

export const SUMMON_HOLD_THRESHOLD_MS = 280;
/** A lone modifier must stay alone this long before the bar appears. */
export const SUMMON_CLEAN_MODIFIER_MS = 150;
/** Two presses of one hotkey closer than this are one press (double delivery / auto-repeat). */
export const SUMMON_REPEAT_DEBOUNCE_MS = 150;

export type SummonGestureDestination = "pill" | "work";
export type SummonGestureTargetKind = "toggle" | "voice" | "screen" | "bot";

export interface SummonGestureTarget {
  readonly kind: SummonGestureTargetKind;
  /** `null` = whichever bot the Quick Bar / open chat already shows. */
  readonly botId: string | null;
}

export type SummonGestureEvent =
  | {
      readonly type: "down";
      readonly shortcut: string;
      readonly target: SummonGestureTarget;
      readonly ts: number;
      readonly isRepeat?: boolean;
      /** A lone modifier key (Right ⌘, Right ⌥, Fn): reveal only after a clean press. */
      readonly bareModifier?: boolean;
      readonly gesture?: DesktopSummonShortcutGesture;
      /** Where a gesture that starts now goes (Uno Work focused → "work"). */
      readonly destination: SummonGestureDestination;
    }
  | { readonly type: "up"; readonly shortcut: string; readonly ts: number }
  /** Another key joined a held lone modifier (Right ⌘ + C). */
  | { readonly type: "chord"; readonly shortcut: string; readonly ts: number }
  /** The clean-modifier wait (`SUMMON_CLEAN_MODIFIER_MS`) elapsed. */
  | { readonly type: "reveal-timeout"; readonly ts: number }
  | { readonly type: "escape"; readonly ts: number }
  /** Dictation ended elsewhere (Enter, mic button, bar hidden, error). */
  | { readonly type: "external-stop"; readonly ts: number };

export type SummonGestureCommand =
  | {
      readonly type: "start";
      readonly destination: SummonGestureDestination;
      readonly botId: string | null;
      /** "now": show the bar at once; "after-clean": microphone only, bar after the wait. */
      readonly reveal: "now" | "after-clean";
      readonly ts: number;
      /** The second key: the take also sees the screen and the camera. */
      readonly withScreen?: true;
    }
  | { readonly type: "schedule-reveal"; readonly delayMs: number }
  | {
      readonly type: "reveal";
      readonly destination: SummonGestureDestination;
      readonly withScreen?: true;
    }
  | { readonly type: "send"; readonly destination: SummonGestureDestination }
  | {
      readonly type: "cancel";
      readonly destination: SummonGestureDestination;
      /** true: drop quietly (a chord); false: the person pressed Esc. */
      readonly silent: boolean;
      /** The bar was never shown for this take. */
      readonly neverRevealed: boolean;
    }
  | {
      readonly type: "retarget";
      readonly destination: SummonGestureDestination;
      readonly botId: string | null;
    }
  | { readonly type: "hands-free"; readonly destination: SummonGestureDestination }
  | {
      readonly type: "open-type";
      readonly destination: SummonGestureDestination;
      readonly botId: string | null;
    }
  /** Screen and camera join a take that is already going. */
  | { readonly type: "add-screen" };

export type SummonGestureState =
  | {
      readonly phase: "idle";
      /** Last press seen, for the repeat debounce. */
      readonly lastDown: { readonly shortcut: string; readonly ts: number } | null;
    }
  | {
      readonly phase: "listening";
      readonly destination: SummonGestureDestination;
      /** Hotkey whose release ends a hold (the last one pressed). */
      readonly shortcut: string;
      readonly target: SummonGestureTarget;
      /** When the current key went down (hold length is measured from here). */
      readonly pressedAt: number;
      /** Key still physically down as far as we know. */
      readonly held: boolean;
      readonly bareModifier: boolean;
      readonly revealed: boolean;
      readonly withScreen: boolean;
      readonly gesture: DesktopSummonShortcutGesture;
      readonly lastDown: { readonly shortcut: string; readonly ts: number };
      /**
       * A lone modifier pressed again while listening: acted on at its clean release,
       * so Right ⌘ + V while dictating pastes instead of sending.
       */
      readonly pendingBare: {
        readonly shortcut: string;
        readonly target: SummonGestureTarget;
      } | null;
    };

export const INITIAL_SUMMON_GESTURE_STATE: SummonGestureState = { phase: "idle", lastDown: null };

export interface SummonGestureStep {
  readonly state: SummonGestureState;
  readonly commands: readonly SummonGestureCommand[];
}

function isDebounced(
  lastDown: { readonly shortcut: string; readonly ts: number } | null,
  shortcut: string,
  ts: number,
): boolean {
  return (
    lastDown !== null &&
    lastDown.shortcut === shortcut &&
    ts >= lastDown.ts &&
    ts - lastDown.ts < SUMMON_REPEAT_DEBOUNCE_MS
  );
}

/** Same target: a generic key (no bot) always means "the bot I'm already talking to". */
function isSameTarget(current: SummonGestureTarget, next: SummonGestureTarget): boolean {
  if (next.botId === null) return true;
  return current.botId === next.botId;
}

export function reduceSummonGesture(
  state: SummonGestureState,
  event: SummonGestureEvent,
): SummonGestureStep {
  const none = (next: SummonGestureState = state): SummonGestureStep => ({
    state: next,
    commands: [],
  });

  if (state.phase === "idle") {
    if (event.type !== "down" || event.isRepeat) return none();
    const lastDown = { shortcut: event.shortcut, ts: event.ts };
    // Sliding window: a burst of deliveries for one press stays one press.
    if (isDebounced(state.lastDown, event.shortcut, event.ts)) return none({ ...state, lastDown });
    // The screen and camera are the Quick Bar's: over Uno Work it opens on top too.
    const withScreen = event.target.kind === "screen";
    const destination = withScreen ? "pill" : event.destination;
    const gesture: DesktopSummonShortcutGesture =
      event.target.kind === "voice" ? "listen" : withScreen ? "smart" : (event.gesture ?? "smart");
    if (gesture === "open") {
      return {
        state: { phase: "idle", lastDown },
        commands: [
          { type: "open-type", destination: event.destination, botId: event.target.botId },
        ],
      };
    }
    // A lone modifier may still become ⌘C: hold the bar (or the chat's mic) back until clean.
    const deferReveal = Boolean(event.bareModifier);
    const commands: SummonGestureCommand[] = [
      {
        type: "start",
        destination,
        botId: event.target.botId,
        reveal: deferReveal ? "after-clean" : "now",
        ts: event.ts,
        ...(withScreen ? { withScreen } : {}),
      },
    ];
    if (deferReveal) commands.push({ type: "schedule-reveal", delayMs: SUMMON_CLEAN_MODIFIER_MS });
    return {
      state: {
        phase: "listening",
        destination,
        shortcut: event.shortcut,
        target: event.target,
        pressedAt: event.ts,
        held: true,
        bareModifier: Boolean(event.bareModifier),
        revealed: !deferReveal,
        withScreen,
        gesture,
        lastDown,
        pendingBare: null,
      },
      commands,
    };
  }

  // phase === "listening"
  const idle = (commands: SummonGestureCommand[]): SummonGestureStep => ({
    state: { phase: "idle", lastDown: state.lastDown },
    commands,
  });
  const revealFirst = (): SummonGestureCommand[] =>
    state.revealed
      ? []
      : [
          {
            type: "reveal",
            destination: state.destination,
            ...(state.withScreen ? { withScreen: true as const } : {}),
          },
        ];
  /** The second key joins a take: only the Quick Bar can look, a chat's take goes on as it is. */
  const addsScreen = (target: SummonGestureTarget): boolean =>
    target.kind === "screen" && !(state.withScreen && state.destination === "pill");
  const addScreen = (next: SummonGestureState & { phase: "listening" }): SummonGestureStep =>
    state.destination === "work"
      ? none(next)
      : {
          state: { ...next, withScreen: true, revealed: true },
          commands: [...revealFirst(), { type: "add-screen" }],
        };

  switch (event.type) {
    case "down": {
      if (event.isRepeat) return none();
      const lastDown = { shortcut: event.shortcut, ts: event.ts };
      if (isDebounced(state.lastDown, event.shortcut, event.ts))
        return none({ ...state, lastDown });
      if (!event.bareModifier && addsScreen(event.target)) return addScreen({ ...state, lastDown });
      if (event.bareModifier) {
        return none({
          ...state,
          lastDown,
          pendingBare: { shortcut: event.shortcut, target: event.target },
        });
      }
      if (isSameTarget(state.target, event.target)) {
        // Second press: stop and send — never swallowed.
        return {
          state: { phase: "idle", lastDown },
          commands: [...revealFirst(), { type: "send", destination: state.destination }],
        };
      }
      // Another bot: switch the target, keep listening. Its key now owns the hold.
      return {
        state: {
          ...state,
          shortcut: event.shortcut,
          target: event.target,
          pressedAt: event.ts,
          held: true,
          bareModifier: false,
          lastDown,
          pendingBare: null,
        },
        commands: [
          ...revealFirst(),
          { type: "retarget", destination: state.destination, botId: event.target.botId },
        ],
      };
    }
    case "up": {
      const pending = state.pendingBare;
      if (pending && event.shortcut === pending.shortcut) {
        // A clean second tap of a lone modifier.
        if (addsScreen(pending.target)) return addScreen({ ...state, pendingBare: null });
        if (isSameTarget(state.target, pending.target)) {
          return idle([...revealFirst(), { type: "send", destination: state.destination }]);
        }
        return {
          state: {
            ...state,
            shortcut: pending.shortcut,
            target: pending.target,
            pressedAt: event.ts,
            held: false,
            bareModifier: true,
            revealed: true,
            pendingBare: null,
          },
          commands: [
            ...revealFirst(),
            { type: "retarget", destination: state.destination, botId: pending.target.botId },
          ],
        };
      }
      if (event.shortcut !== state.shortcut || !state.held) return none();
      const heldMs = Math.max(0, event.ts - state.pressedAt);
      if (state.gesture === "listen" || heldMs >= SUMMON_HOLD_THRESHOLD_MS) {
        return idle([...revealFirst(), { type: "send", destination: state.destination }]);
      }
      // Short tap: keep listening hands-free; a clean lone-modifier tap shows the bar now.
      return {
        state: { ...state, held: false, revealed: true },
        commands: [...revealFirst(), { type: "hands-free", destination: state.destination }],
      };
    }
    case "chord": {
      if (state.pendingBare && event.shortcut === state.pendingBare.shortcut) {
        // Right ⌘ + V while dictating: it was a paste, keep listening.
        return none({ ...state, pendingBare: null });
      }
      if (event.shortcut !== state.shortcut || !state.bareModifier || !state.held) return none();
      return idle([
        {
          type: "cancel",
          destination: state.destination,
          silent: true,
          neverRevealed: !state.revealed,
        },
      ]);
    }
    case "reveal-timeout": {
      if (state.revealed) return none();
      return {
        state: { ...state, revealed: true },
        commands: revealFirst(),
      };
    }
    case "escape":
      return idle([
        {
          type: "cancel",
          destination: state.destination,
          silent: false,
          neverRevealed: !state.revealed,
        },
      ]);
    case "external-stop":
      return idle([]);
  }
}

/** Runs a whole event sequence (tests and diagnostics). */
export function runSummonGesture(
  events: readonly SummonGestureEvent[],
  initial: SummonGestureState = INITIAL_SUMMON_GESTURE_STATE,
): { readonly state: SummonGestureState; readonly commands: readonly SummonGestureCommand[] } {
  let state = initial;
  const commands: SummonGestureCommand[] = [];
  for (const event of events) {
    const step = reduceSummonGesture(state, event);
    state = step.state;
    commands.push(...step.commands);
  }
  return { state, commands };
}
