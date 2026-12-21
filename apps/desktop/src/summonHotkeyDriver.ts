/**
 * Wires the summon hotkeys to the gesture state machine (`summonGesture.ts`).
 *
 * Key sources:
 * - Electron globalShortcut for combos and F-keys: it keeps ⌘/ out of the
 *   frontmost app, but reports presses only.
 * - The native key monitor (`macosHotkeyHelper.ts`) when keyboard monitoring is
 *   allowed: presses, releases, lone modifiers and chords.
 *
 * When both see one press, the monitor wins (it knows the release); Electron's
 * press counts only if the monitor stays silent for `ELECTRON_PRESS_GRACE_MS`, so
 * a dead or slow monitor never leaves a hotkey stuck.
 *
 * Electron-free (everything injected) so the routing is unit-tested.
 *
 * @module summonHotkeyDriver
 */
import type {
  DesktopSummonRegistrationEntry,
  DesktopSummonShortcutTarget,
  DesktopSummonShortcutsConfig,
} from "@t3tools/contracts";

import {
  INITIAL_SUMMON_GESTURE_STATE,
  reduceSummonGesture,
  type SummonGestureCommand,
  type SummonGestureDestination,
  type SummonGestureEvent,
  type SummonGestureState,
  type SummonGestureTarget,
  type SummonGestureTargetKind,
} from "./summonGesture.ts";
import { finalizeSummonRegistrations, normalizeSummonShortcut } from "./summonShortcuts.ts";

/** Wait for the monitor's report of a press Electron already saw. */
export const ELECTRON_PRESS_GRACE_MS = 120;
/** A monitor press this recent already covers Electron's callback. */
const MONITOR_PRESS_WINDOW_MS = 400;

export interface SummonHotkeyCommandContext {
  /** Bot the current gesture talks to (`null` = the bar's / chat's current bot). */
  readonly botId: string | null;
  /** Which kind of shortcut was pressed last in this gesture (`null` before any press). */
  readonly targetKind: SummonGestureTargetKind | null;
}

export interface SummonHotkeyDriverDeps {
  readonly registerGlobal: (accelerator: string, onPress: () => void) => boolean;
  readonly unregisterGlobal: (accelerator: string) => void;
  readonly setMonitorShortcuts: (shortcuts: readonly string[]) => void;
  readonly getDestination: () => SummonGestureDestination;
  readonly execute: (command: SummonGestureCommand, context: SummonHotkeyCommandContext) => void;
  readonly now?: () => number;
  readonly setTimer?: (callback: () => void, ms: number) => unknown;
  readonly clearTimer?: (handle: unknown) => void;
  readonly platform?: NodeJS.Platform;
  readonly log?: (message: string, details?: Record<string, unknown>) => void;
}

export interface SummonHotkeyDriver {
  /** (Re)registers everything; `monitorActive` = the native key monitor sees keys. */
  readonly apply: (
    config: DesktopSummonShortcutsConfig,
    options: {
      readonly monitorActive: boolean;
      readonly systemConflicts?: ReadonlyMap<string, string>;
    },
  ) => DesktopSummonRegistrationEntry[];
  readonly onMonitorEvent: (event: {
    readonly type: "down" | "up" | "chord";
    readonly shortcut: string;
    readonly ts: number;
  }) => void;
  readonly escape: () => void;
  /** Dictation ended on its own in `destination` (Enter, mic button, bar hidden). */
  readonly externalStop: (destination: SummonGestureDestination) => void;
  /** Forget the gesture without commands (bar hidden by the page). */
  readonly reset: () => void;
  readonly getState: () => SummonGestureState;
  readonly dispose: () => void;
}

interface RegisteredShortcut {
  readonly target: SummonGestureTarget;
  readonly bareModifier: boolean;
  readonly viaElectron: boolean;
}

function toGestureTarget(target: DesktopSummonShortcutTarget): SummonGestureTarget {
  return target.kind === "bot"
    ? { kind: "bot", botId: target.botId }
    : { kind: target.kind, botId: null };
}

export function createSummonHotkeyDriver(deps: SummonHotkeyDriverDeps): SummonHotkeyDriver {
  const now = deps.now ?? Date.now;
  const setTimer =
    deps.setTimer ?? ((callback: () => void, ms: number) => setTimeout(callback, ms));
  const clearTimer =
    deps.clearTimer ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));

  let config: DesktopSummonShortcutsConfig | null = null;
  let monitorActive = false;
  let state: SummonGestureState = INITIAL_SUMMON_GESTURE_STATE;
  let currentBotId: string | null = null;
  let currentTargetKind: SummonGestureTargetKind | null = null;
  const registered = new Map<string, RegisteredShortcut>();
  const electronAccelerators = new Set<string>();
  const lastMonitorDownAt = new Map<string, number>();
  const pendingElectronPress = new Map<string, unknown>();
  let revealTimer: unknown = null;

  function clearRevealTimer(): void {
    if (revealTimer !== null) {
      clearTimer(revealTimer);
      revealTimer = null;
    }
  }

  function dispatch(event: SummonGestureEvent): void {
    const step = reduceSummonGesture(state, event);
    state = step.state;
    if (state.phase === "idle") clearRevealTimer();
    for (const command of step.commands) {
      if (command.type === "start") currentBotId = command.botId;
      if (command.type === "retarget" && command.botId !== null) currentBotId = command.botId;
      if (command.type === "schedule-reveal") {
        clearRevealTimer();
        revealTimer = setTimer(() => {
          revealTimer = null;
          dispatch({ type: "reveal-timeout", ts: now() });
        }, command.delayMs);
        continue;
      }
      deps.execute(command, { botId: currentBotId, targetKind: currentTargetKind });
    }
  }

  function press(shortcut: string, ts: number): void {
    const entry = registered.get(shortcut);
    if (!entry || !config) return;
    currentTargetKind = entry.target.kind;
    dispatch({
      type: "down",
      shortcut,
      target: entry.target,
      ts,
      bareModifier: entry.bareModifier,
      gesture: config.shortcutGestures?.[shortcut] ?? "smart",
      destination: state.phase === "listening" ? state.destination : deps.getDestination(),
    });
  }

  function onElectronPress(shortcut: string): void {
    const at = now();
    if (!monitorActive) {
      press(shortcut, at);
      return;
    }
    const seen = lastMonitorDownAt.get(shortcut);
    if (seen !== undefined && Math.abs(at - seen) < MONITOR_PRESS_WINDOW_MS) return;
    const previous = pendingElectronPress.get(shortcut);
    if (previous !== undefined) clearTimer(previous);
    pendingElectronPress.set(
      shortcut,
      setTimer(() => {
        pendingElectronPress.delete(shortcut);
        const latest = lastMonitorDownAt.get(shortcut);
        if (latest !== undefined && latest >= at - MONITOR_PRESS_WINDOW_MS) return;
        deps.log?.("[desktop] hotkey press seen only by Electron", { shortcut });
        press(shortcut, at);
      }, ELECTRON_PRESS_GRACE_MS),
    );
  }

  function unregisterAll(): void {
    for (const accelerator of electronAccelerators) {
      try {
        deps.unregisterGlobal(accelerator);
      } catch {
        // already gone
      }
    }
    electronAccelerators.clear();
    for (const handle of pendingElectronPress.values()) clearTimer(handle);
    pendingElectronPress.clear();
    registered.clear();
  }

  function apply(
    nextConfig: DesktopSummonShortcutsConfig,
    options: {
      readonly monitorActive: boolean;
      readonly systemConflicts?: ReadonlyMap<string, string>;
    },
  ): DesktopSummonRegistrationEntry[] {
    unregisterAll();
    reset();
    config = nextConfig;
    monitorActive = options.monitorActive;
    const monitorShortcuts: string[] = [];
    const entries = finalizeSummonRegistrations(
      nextConfig,
      (accelerator, target, rawShortcut) => {
        const shortcut = normalizeSummonShortcut(rawShortcut);
        if (!shortcut) return false;
        const gestureTarget = toGestureTarget(target);
        if (accelerator.startsWith("Native:")) {
          registered.set(shortcut, {
            target: gestureTarget,
            bareModifier: true,
            viaElectron: false,
          });
          monitorShortcuts.push(shortcut);
          return true;
        }
        let ok = false;
        try {
          ok = deps.registerGlobal(accelerator, () => onElectronPress(shortcut));
        } catch (error) {
          deps.log?.("[desktop] summon shortcut registration threw", {
            accelerator,
            error: error instanceof Error ? error.message : String(error),
          });
        }
        if (!ok) return false;
        electronAccelerators.add(accelerator);
        registered.set(shortcut, { target: gestureTarget, bareModifier: false, viaElectron: true });
        // The monitor adds key-up (hold to talk) to what Electron already owns.
        monitorShortcuts.push(shortcut);
        return true;
      },
      deps.platform ?? process.platform,
      options.systemConflicts,
      { nativeModifiers: options.monitorActive },
    );
    deps.setMonitorShortcuts(options.monitorActive ? monitorShortcuts : []);
    return entries;
  }

  function onMonitorEvent(event: {
    readonly type: "down" | "up" | "chord";
    readonly shortcut: string;
    readonly ts: number;
  }): void {
    const shortcut = normalizeSummonShortcut(event.shortcut);
    if (!registered.has(shortcut)) return;
    if (event.type === "down") {
      lastMonitorDownAt.set(shortcut, now());
      const pending = pendingElectronPress.get(shortcut);
      if (pending !== undefined) {
        clearTimer(pending);
        pendingElectronPress.delete(shortcut);
      }
      press(shortcut, event.ts);
      return;
    }
    dispatch({ type: event.type, shortcut, ts: event.ts });
  }

  function reset(): void {
    clearRevealTimer();
    state = { phase: "idle", lastDown: state.lastDown };
  }

  return {
    apply,
    onMonitorEvent,
    escape: () => dispatch({ type: "escape", ts: now() }),
    externalStop: (destination) => {
      if (state.phase === "listening" && state.destination === destination) {
        dispatch({ type: "external-stop", ts: now() });
      }
    },
    reset,
    getState: () => state,
    dispose: () => {
      unregisterAll();
      reset();
    },
  };
}
