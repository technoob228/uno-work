/**
 * Shared React Query store & pure key-capture logic for desktop Quick Bar &
 * per-bot global shortcuts.
 *
 * One source of truth backing:
 * - Bot Settings (`BotShortcutSection`)
 * - Settings → App → Keyboard (`SummonShortcutsSection`)
 * - Home & Sidebar bot shortcut tooltips
 *
 * Allows safe single-key bindings (F1–F19, numpad, Home/End/PgUp/PgDn/Insert)
 * and lone modifiers (Right ⌘ / Right ⌥) without modifiers; a lone typing key
 * (letter, digit, punctuation, or one with only ⇧) is refused — owning it would
 * stop that key from typing in every app.
 *
 * @module uno2/useSummonShortcuts
 */
import type {
  DesktopSummonBridge,
  DesktopSummonRegistrationEntry,
  DesktopSummonShortcutGesture,
  DesktopSummonShortcutTarget,
  DesktopSummonShortcutsConfig,
  DesktopSummonState,
} from "@t3tools/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { isElectron } from "../env";
import { isMacPlatform } from "../lib/utils";
import { samplesOnly } from "./sampleData";
import type { BotProfile } from "./types";

export const SUMMON_STATE_QUERY_KEY = ["desktop", "summon-state"] as const;

export const DEFAULT_SUMMON_SHORTCUTS_WRITE_TIMEOUT_MS = 10_000;

export type SummonShortcutsUpdater = (
  current: DesktopSummonShortcutsConfig,
) => DesktopSummonShortcutsConfig | null;

let summonShortcutsWriteQueue: Promise<unknown> = Promise.resolve();

/**
 * Serializes desktop summon shortcut read-modify-write sequences in the
 * renderer so Settings edits and onboarding shortcut registration never
 * overwrite each other's config snapshots. Each queued operation has a timeout
 * so a hung bridge call cannot stall subsequent writes or onboarding finish.
 */
export function enqueueSummonShortcutsWrite<T>(
  task: () => Promise<T>,
  options?: { readonly timeoutMs?: number },
): Promise<T> {
  const timeoutMs =
    typeof options?.timeoutMs === "number" &&
    Number.isFinite(options.timeoutMs) &&
    options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_SUMMON_SHORTCUTS_WRITE_TIMEOUT_MS;

  const runWithTimeout = async (): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const taskPromise = Promise.resolve().then(task);
    // Prevent an unhandled rejection if the timeout wins and the hung task rejects later.
    void taskPromise.catch(() => undefined);
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(new Error("Saving global shortcuts timed out."));
      }, timeoutMs);
    });
    try {
      return await Promise.race([taskPromise, timeoutPromise]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  };

  const next = summonShortcutsWriteQueue.then(runWithTimeout, runWithTimeout);
  summonShortcutsWriteQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

/**
 * Reads the freshest shortcut config INSIDE the write queue, applies `updater`
 * to change only the caller's own field(s), and writes back.
 */
export function updateSummonShortcutsInQueue(
  bridge: Pick<DesktopSummonBridge, "getState" | "setShortcuts">,
  updater: SummonShortcutsUpdater,
  options?: { readonly timeoutMs?: number },
): Promise<DesktopSummonState> {
  return enqueueSummonShortcutsWrite(async () => {
    const freshState = await bridge.getState();
    const nextConfig = updater(freshState.shortcuts);
    if (!nextConfig) return freshState;
    // `?demo=1`: a key for a sample bot would stay on this Mac for a bot that isn't there.
    return bridge.setShortcuts(
      samplesOnly()
        ? { ...nextConfig, botShortcuts: freshState.shortcuts.botShortcuts }
        : nextConfig,
    );
  }, options);
}

/** Updater that merges only the specified top-level fields onto the freshest config. */
export function patchSummonShortcutsFields(
  patch: Partial<DesktopSummonShortcutsConfig>,
): SummonShortcutsUpdater {
  return (current) => ({
    ...current,
    ...patch,
  });
}

/** Updater that appends a shortcut for `botId` without touching other bots or global keys. */
export function addBotShortcutToConfig(
  botId: string,
  shortcut: string,
): SummonShortcutsUpdater {
  return (current) => {
    const existing = listBotShortcutValues(current.botShortcuts[botId]);
    if (existing.includes(shortcut)) return null;
    return {
      ...current,
      enabled: true,
      botShortcuts: {
        ...current.botShortcuts,
        [botId]: [...existing, shortcut],
      },
    };
  };
}

/** Updater that removes one shortcut for `botId` without touching other bots or global keys. */
export function removeBotShortcutFromConfig(
  botId: string,
  shortcutToRemove: string,
): SummonShortcutsUpdater {
  return (current) => {
    const existing = listBotShortcutValues(current.botShortcuts[botId]);
    const nextList = existing.filter((s) => s !== shortcutToRemove);
    const nextBotShortcuts = { ...current.botShortcuts };
    if (nextList.length > 0) {
      nextBotShortcuts[botId] = nextList;
    } else {
      delete nextBotShortcuts[botId];
    }
    return {
      ...current,
      botShortcuts: nextBotShortcuts,
    };
  };
}

/** Updater that updates only one shortcut's gesture without touching other fields. */
export function setShortcutGestureInConfig(
  shortcut: string,
  gesture: DesktopSummonShortcutGesture,
): SummonShortcutsUpdater {
  return (current) => ({
    ...current,
    shortcutGestures: {
      ...current.shortcutGestures,
      [shortcut]: gesture,
    },
  });
}

const MODIFIER_ONLY_KEYS = new Set([
  "Control",
  "Alt",
  "Shift",
  "Meta",
  "OS",
  "AltGraph",
  "CapsLock",
  "NumLock",
  "ScrollLock",
  "Fn",
]);

const CODE_TO_SINGLE_TOKEN: Readonly<Record<string, string>> = {
  Numpad0: "num0",
  Numpad1: "num1",
  Numpad2: "num2",
  Numpad3: "num3",
  Numpad4: "num4",
  Numpad5: "num5",
  Numpad6: "num6",
  Numpad7: "num7",
  Numpad8: "num8",
  Numpad9: "num9",
  NumpadDecimal: "numdec",
  NumpadAdd: "numadd",
  NumpadSubtract: "numsub",
  NumpadMultiply: "nummult",
  NumpadDivide: "numdiv",
  Insert: "insert",
  Home: "home",
  End: "end",
  PageUp: "pageup",
  PageDown: "pagedown",
  PrintScreen: "printscreen",
  ScrollLock: "scrolllock",
};

const SAFE_SINGLE_TOKENS = new Set([
  ...Object.values(CODE_TO_SINGLE_TOKEN),
  "f1",
  "f2",
  "f3",
  "f4",
  "f5",
  "f6",
  "f7",
  "f8",
  "f9",
  "f10",
  "f11",
  "f12",
  "f13",
  "f14",
  "f15",
  "f16",
  "f17",
  "f18",
  "f19",
  "f20",
  "f21",
  "f22",
  "f23",
  "f24",
]);

const KEY_TO_TOKEN: Readonly<Record<string, string>> = {
  " ": "space",
  Spacebar: "space",
  Enter: "enter",
  Tab: "tab",
  Backspace: "backspace",
  Delete: "delete",
  Insert: "insert",
  Home: "home",
  End: "end",
  PageUp: "pageup",
  PageDown: "pagedown",
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
  PrintScreen: "printscreen",
  ScrollLock: "scrolllock",
};

export type CapturedSummonShortcut =
  | {
      readonly ok: true;
      readonly shortcut: string;
    }
  | { readonly ok: false; readonly reason: "cancel" | "modifier-only" }
  | { readonly ok: false; readonly reason: "needs-modifier"; readonly message: string };

/** Why a lone letter can't be a hotkey, and what works instead. */
export const SINGLE_TYPING_KEY_MESSAGE =
  "A single letter would stop typing in every app. Add ⌥, ⌃ or ⌘ — or use Right ⌘, Right ⌥ or an F-key.";

/** Lone modifiers (Right ⌘) need macOS keyboard monitoring to be seen at all. */
export const KEYBOARD_MONITORING_HINT =
  "Right ⌘ / Right ⌥ alone work once Uno Work may monitor the keyboard (Input Monitoring in System Settings). Hold-to-talk needs it too.";

const CODE_TO_MODIFIER_TOKEN: Readonly<Record<string, string>> = {
  AltRight: "right-option",
  AltLeft: "left-option",
  MetaRight: "right-cmd",
  MetaLeft: "left-cmd",
  ControlRight: "right-ctrl",
  ControlLeft: "left-ctrl",
  ShiftRight: "right-shift",
  ShiftLeft: "left-shift",
};

/**
 * Captures a bare modifier key (e.g. Right Option, Right Command, Fn) when the
 * user presses and releases that modifier alone during shortcut recording.
 */
export function captureBareModifierFromKeyUp(
  event: Pick<KeyboardEvent, "key" | "code">,
  platform: string = typeof navigator !== "undefined" ? navigator.platform : "MacIntel",
): string | null {
  if (!isMacPlatform(platform)) return null;
  if (event.key === "Fn" || event.code === "Fn") return "fn";
  if (event.code && event.code in CODE_TO_MODIFIER_TOKEN) {
    return CODE_TO_MODIFIER_TOKEN[event.code]!;
  }
  return null;
}

export function listBotShortcutValues(
  entry: string | readonly string[] | undefined,
): readonly string[] {
  if (!entry) return [];
  const arr = typeof entry === "string" ? [entry] : entry;
  return arr.map((s) => s.trim().toLowerCase()).filter(Boolean);
}

function keyTokenFromEvent(event: Pick<KeyboardEvent, "key" | "code">): string | null {
  if (event.code === "IntlBackslash") return "section";
  if (event.code && event.code in CODE_TO_SINGLE_TOKEN) {
    return CODE_TO_SINGLE_TOKEN[event.code]!;
  }
  if (/^F([1-9]|1[0-9]|2[0-4])$/i.test(event.key)) {
    return event.key.toLowerCase();
  }
  if (event.key in KEY_TO_TOKEN) {
    return KEY_TO_TOKEN[event.key]!;
  }
  // Prefer physical KeyA–KeyZ / Digit0–Digit9 so non-Latin keyboard layouts
  // (e.g. Russian) still capture clean global shortcuts reliably.
  if (event.code && /^Key([A-Z])$/.test(event.code)) {
    return event.code.slice(3).toLowerCase();
  }
  if (event.code && /^Digit([0-9])$/.test(event.code)) {
    return event.code.slice(5);
  }
  if (event.code === "Backquote") return "`";
  if (event.code === "Slash") return "/";
  if (event.code === "Backslash") return "\\";
  if (event.code === "BracketLeft") return "[";
  if (event.code === "BracketRight") return "]";
  if (event.code === "Semicolon") return ";";
  if (event.code === "Quote") return "'";
  if (event.code === "Comma") return ",";
  if (event.code === "Period") return ".";
  if (event.code === "Minus") return "-";
  if (event.code === "Equal") return "=";
  const lower = event.key.toLowerCase();
  if (lower.length === 1 && /^[a-z0-9\-=[\]\\;',./`]$/.test(lower)) {
    return lower;
  }
  return null;
}

/** Captures a global Quick Bar / bot shortcut from a DOM KeyboardEvent. */
export function captureSummonShortcutFromEvent(
  event: Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey">,
): CapturedSummonShortcut {
  if (event.key === "Escape" && !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey) {
    return { ok: false, reason: "cancel" };
  }
  if (MODIFIER_ONLY_KEYS.has(event.key)) {
    return { ok: false, reason: "modifier-only" };
  }
  const keyToken = keyTokenFromEvent(event);
  if (!keyToken) {
    return { ok: false, reason: "modifier-only" };
  }
  const modifiers: string[] = [];
  if (event.ctrlKey) modifiers.push("ctrl");
  if (event.altKey) modifiers.push("alt");
  if (event.shiftKey) modifiers.push("shift");
  if (event.metaKey) modifiers.push("meta");

  const onlyShift = modifiers.length === 1 && modifiers[0] === "shift";
  if ((modifiers.length === 0 || onlyShift) && !SAFE_SINGLE_TOKENS.has(keyToken)) {
    return { ok: false, reason: "needs-modifier", message: SINGLE_TYPING_KEY_MESSAGE };
  }
  return {
    ok: true,
    shortcut: [...modifiers, keyToken].join("+"),
  };
}

export function findSummonRegistration(
  registrations: readonly DesktopSummonRegistrationEntry[],
  target: DesktopSummonShortcutTarget,
  shortcut?: string,
): DesktopSummonRegistrationEntry | undefined {
  return registrations.find((entry) => {
    if (entry.target.kind !== target.kind) return false;
    if (target.kind === "bot" && entry.target.kind === "bot") {
      if (entry.target.botId !== target.botId) return false;
      if (shortcut !== undefined) return entry.shortcut === shortcut;
      if (target.index !== undefined) return entry.target.index === target.index;
      return true;
    }
    return true;
  });
}

function resolveConflictLabel(
  rawConflict: string | undefined,
  bots: readonly Pick<BotProfile, "id" | "name">[],
): string | undefined {
  if (!rawConflict) return undefined;
  const match = rawConflict.match(/^Bot \((.+)\)$/);
  if (!match) return rawConflict;
  const botId = match[1]!;
  const found = bots.find((bot) => bot.id === botId);
  return found ? found.name : botId;
}

export function describeSummonRegistrationConflict(
  entry: DesktopSummonRegistrationEntry | undefined,
  options?: {
    readonly bots?: readonly Pick<BotProfile, "id" | "name">[];
    readonly inAppConflicts?: readonly string[];
  },
): string | null {
  if (entry?.issue === "system-conflict") {
    return entry.conflictWith
      ? `Conflicts with ${entry.conflictWith} — pick another key so macOS shortcuts keep working`
      : "Conflicts with a macOS system shortcut — pick another key";
  }
  if (entry?.issue === "os-conflict") {
    return "Already used by macOS or another app — pick another key";
  }
  if (entry?.issue === "duplicate") {
    const label = resolveConflictLabel(entry.conflictWith, options?.bots ?? []);
    return label ? `Same key as ${label}` : "Same key as another shortcut";
  }
  if (entry?.issue === "invalid") {
    return "Add a modifier (⌃, ⌥, ⌘ or ⇧) for letters or numbers, or press F1–F19 / numpad.";
  }
  if (entry?.issue === "single-key") {
    return SINGLE_TYPING_KEY_MESSAGE;
  }
  if (entry?.issue === "needs-permission") {
    return "Works once Input Monitoring is allowed in macOS Settings.";
  }
  if (options?.inAppConflicts && options.inAppConflicts.length > 0) {
    return `Also used inside Uno Work for ${options.inAppConflicts.join(", ")}`;
  }
  return null;
}

/** Shared live query + mutation for Quick Bar & per-bot global shortcuts. */
export function useSummonShortcuts() {
  const queryClient = useQueryClient();
  const bridge = typeof window !== "undefined" ? window.desktopBridge?.summon : undefined;
  const available = isElectron && Boolean(bridge);

  const query = useQuery<DesktopSummonState | null>({
    queryKey: SUMMON_STATE_QUERY_KEY,
    queryFn: async () => (bridge ? bridge.getState() : null),
    enabled: available,
    staleTime: 3_000,
    refetchOnWindowFocus: true,
  });

  const saveMutation = useMutation({
    mutationFn: async (
      update: SummonShortcutsUpdater | Partial<DesktopSummonShortcutsConfig>,
    ) => {
      if (!bridge) throw new Error("Global shortcuts are available in the desktop app.");
      const updater =
        typeof update === "function" ? update : patchSummonShortcutsFields(update);
      return updateSummonShortcutsInQueue(bridge, updater);
    },
    onSuccess: (nextState) => {
      queryClient.setQueryData(SUMMON_STATE_QUERY_KEY, nextState);
    },
  });

  return {
    available,
    state: query.data ?? null,
    isLoading: query.isLoading,
    saving: saveMutation.isPending,
    saveShortcuts: saveMutation.mutateAsync,
    refetch: query.refetch,
  };
}
