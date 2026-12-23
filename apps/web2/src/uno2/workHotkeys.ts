/**
 * Bot shortcuts inside the Uno Work window.
 *
 * - `⌃1` … `⌃9`: open the Nth bot in sidebar order (`⌘1…⌘9` already jump
 *   between threads in Work, so the bot row takes Control).
 * - `⌥↑` / `⌥↓`: previous / next bot (as in Slack).
 * - Hold `⌃` for a moment: small numbers appear on the bots in the sidebar.
 * - A bot's global hotkey while Work is focused does not open the Quick Bar:
 *   the desktop shell sends a dictation command, Work opens that bot's chat and
 *   its composer listens (same tap / hold as the Quick Bar).
 *
 * Pure decisions + two tiny stores (sidebar order and badges, dictation
 * signals for the composer that may mount after navigation).
 *
 * @module uno2/workHotkeys
 */
import type { DesktopWorkDictationCommand } from "@t3tools/contracts";

/** Hold ⌃ this long to see the numbers. */
export const BOT_JUMP_BADGE_DELAY_MS = 600;
/** A dictation signal older than this is stale for a composer that mounts late. */
export const WORK_DICTATION_SIGNAL_TTL_MS = 4_000;

export type WorkBotHotkey =
  | { readonly kind: "jump"; readonly index: number }
  | { readonly kind: "step"; readonly delta: -1 | 1 };

type KeyLike = Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">;

export function resolveWorkBotHotkey(event: KeyLike): WorkBotHotkey | null {
  if (event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
    const digit =
      /^Digit([1-9])$/.exec(event.code)?.[1] ?? (/^[1-9]$/.test(event.key) ? event.key : null);
    if (digit) return { kind: "jump", index: Number(digit) - 1 };
  }
  if (event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
    if (event.key === "ArrowUp") return { kind: "step", delta: -1 };
    if (event.key === "ArrowDown") return { kind: "step", delta: 1 };
  }
  return null;
}

export function resolveWorkBotTarget(
  hotkey: WorkBotHotkey,
  orderedBotIds: readonly string[],
  currentBotId: string | null,
): string | null {
  if (orderedBotIds.length === 0) return null;
  if (hotkey.kind === "jump") return orderedBotIds[hotkey.index] ?? null;
  const index = currentBotId ? orderedBotIds.indexOf(currentBotId) : -1;
  if (index < 0) return hotkey.delta > 0 ? orderedBotIds[0]! : orderedBotIds.at(-1)!;
  return orderedBotIds[(index + hotkey.delta + orderedBotIds.length) % orderedBotIds.length]!;
}

/** `/bots/scout`, `/bots/scout/settings` → `scout`. */
export function botIdFromPathname(pathname: string): string | null {
  const match = /^\/bots\/([^/]+)/.exec(pathname);
  if (!match?.[1]) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

/** Control pressed alone: the start of "hold ⌃ to see the numbers". */
export function isBadgeModifierPress(event: KeyLike): boolean {
  return event.key === "Control" && !event.metaKey && !event.altKey && !event.shiftKey;
}

/** Shortcut recording and the terminal keep their keys. */
export function shouldIgnoreWorkHotkeyTarget(target: EventTarget | null): boolean {
  const element =
    target && typeof (target as Element).closest === "function" ? (target as Element) : null;
  return Boolean(element?.closest("[data-keybinding-capture], .xterm"));
}

export function botJumpBadgeLabel(index: number, isMac: boolean): string | null {
  if (index < 0 || index > 8) return null;
  return isMac ? `⌃${index + 1}` : `Ctrl+${index + 1}`;
}

// ── Tiny external stores (useSyncExternalStore) ──────────────────────────────

function createStore<T>(initial: T) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set: (next: T) => {
      if (Object.is(next, value)) return;
      value = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

const EMPTY_ORDER: readonly string[] = [];
export const workBotOrderStore = createStore<readonly string[]>(EMPTY_ORDER);
export const botJumpBadgesStore = createStore(false);

export interface WorkDictationSignal {
  readonly seq: number;
  readonly action: DesktopWorkDictationCommand["action"];
  readonly botId: string;
  readonly ts: number;
}

export const workDictationStore = createStore<WorkDictationSignal | null>(null);
let workDictationSeq = 0;

export function publishWorkDictation(signal: Omit<WorkDictationSignal, "seq">): void {
  workDictationSeq += 1;
  workDictationStore.set({ ...signal, seq: workDictationSeq });
}

/** Whether a composer for `botId` should act on `signal` now. */
export function isWorkDictationSignalFor(
  signal: WorkDictationSignal | null,
  botId: string | undefined,
  handledSeq: number,
  now: number,
): signal is WorkDictationSignal {
  return (
    signal !== null &&
    botId !== undefined &&
    signal.botId === botId &&
    signal.seq > handledSeq &&
    now - signal.ts <= WORK_DICTATION_SIGNAL_TTL_MS
  );
}

/**
 * The setup's key lesson is on the screen and answers the keys itself: a bot's
 * key lights the bot up there instead of opening its chat.
 */
export type WorkKeyLesson = (command: DesktopWorkDictationCommand) => void;
export const workKeyLessonStore = createStore<WorkKeyLesson | null>(null);
