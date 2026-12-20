/**
 * Pure logic for the Quick Bar overlay (bot selection, cycling, push-to-talk
 * threshold, shortcut formatting, screen active_panel builder, and exchange
 * projection).
 *
 * @module components/uno2/summonBar.logic
 */
import type { DesktopSummonCaptureResult } from "@t3tools/contracts";

import type { BotActivePanelContext, BotMessage, BotProfile } from "../../uno2/types";
import { DEFAULT_BOT_ID } from "../../uno2/useUno2Data";

/** Minimum hold duration (ms) for Push-to-Talk to auto-send on key release. */
export const PTT_HOLD_THRESHOLD_MS = 280;

/** Compact Skydive glass pill width (px) and gentle max width when showing rich cards/visuals. */
export const SUMMON_PILL_COMPACT_WIDTH = 440;
export const SUMMON_PILL_WIDE_WIDTH = 480;

/**
 * Returns `-1` (previous bot) or `1` (next bot) for bare `←` / `→`, only while
 * the field is empty or the mic is listening (the field is hidden then). With
 * text in the field the arrows move the caret, and `⌘←` / `⌘→` always keep
 * their line-start / line-end meaning.
 */
export function resolveArrowBotSwitchDelta(
  event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">,
  state: {
    readonly draft: string;
    readonly isListening: boolean;
    readonly botCount: number;
  },
): -1 | 1 | null {
  if (state.botCount <= 1) return null;
  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return null;
  if (event.altKey || event.shiftKey || event.metaKey || event.ctrlKey) return null;
  if (!state.isListening && state.draft.length > 0) return null;
  return event.key === "ArrowLeft" ? -1 : 1;
}

/** `⌘1` … `⌘9` (Ctrl on Windows/Linux) → bot index 0…8 in the bar. */
export function resolveSummonBotJumpIndex(
  event: Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">,
): number | null {
  if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return null;
  const digit =
    /^Digit([1-9])$/.exec(event.code)?.[1] ?? (/^[1-9]$/.test(event.key) ? event.key : null);
  return digit ? Number(digit) - 1 : null;
}

/** Placeholder with the quiet switch hint while the field is empty. */
/**
 * One short line: the pill is narrow and the field is one row, so a longer
 * hint wrapped and was cut (night pass 18.12). Switching bots (← →) is shown
 * by the bot's own hint and the More panel.
 */
export function summonInputPlaceholder(botName: string | null, _botCount: number): string {
  if (!botName) return "Ask anything…";
  // A long name is cut, with one "…" for both.
  const name = botName.length > 18 ? botName.slice(0, 17).trimEnd() : botName;
  return `Ask ${name}…`;
}

/**
 * True when typing a character while listening hands-free should smoothly
 * cancel the microphone and switch into text input with that character.
 */
export function shouldTypeCancelListening(
  event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey">,
): boolean {
  if (event.metaKey || event.ctrlKey || event.altKey) return false;
  if (event.key.length !== 1) return false;
  if (event.key === " ") return false;
  return true;
}

/** Resolves which bot the Quick Bar should target. */
export function resolveSummonBot(
  bots: readonly BotProfile[],
  input: {
    readonly requestedBotId?: string | null;
    readonly currentBotId?: string | null;
    readonly lastBotId?: string | null;
  },
): BotProfile | null {
  if (bots.length === 0) return null;
  const lookup = (id: string | null | undefined) =>
    id ? (bots.find((bot) => bot.id === id) ?? null) : null;
  return (
    lookup(input.requestedBotId) ??
    lookup(input.currentBotId) ??
    lookup(input.lastBotId) ??
    lookup(DEFAULT_BOT_ID) ??
    bots[0] ??
    null
  );
}

/** Cycles to the next or previous bot in the list. */
export function cycleSummonBot(
  bots: readonly BotProfile[],
  currentBotId: string | null,
  delta: 1 | -1,
): BotProfile | null {
  if (bots.length === 0) return null;
  const index = currentBotId ? bots.findIndex((bot) => bot.id === currentBotId) : -1;
  if (index < 0) return bots[0] ?? null;
  const nextIndex = (index + delta + bots.length) % bots.length;
  return bots[nextIndex] ?? null;
}

/** True when a hold-to-talk release should stop and immediately send the transcript. */
export function shouldAutoSendVoice(
  holdDurationMs: number,
  thresholdMs = PTT_HOLD_THRESHOLD_MS,
): boolean {
  return Number.isFinite(holdDurationMs) && holdDurationMs >= thresholdMs;
}

/** Formats a stored shortcut string (`ctrl+space`, `alt+1`) for `<Kbd>` display. */
export function formatSummonShortcutLabel(
  shortcut: string,
  platform: string = typeof navigator !== "undefined" ? navigator.platform : "MacIntel",
): string {
  const clean = shortcut.trim().toLowerCase();
  if (!clean) return "";
  const isMac = /mac|iphone|ipad|ipod/i.test(platform);
  if (clean === "right-option") return isMac ? "Right ⌥" : "Right Alt";
  if (clean === "left-option") return isMac ? "Left ⌥" : "Left Alt";
  if (clean === "right-cmd") return isMac ? "Right ⌘" : "Right Win";
  if (clean === "left-cmd") return isMac ? "Left ⌘" : "Left Win";
  if (clean === "right-ctrl") return isMac ? "Right ⌃" : "Right Ctrl";
  if (clean === "left-ctrl") return isMac ? "Left ⌃" : "Left Ctrl";
  if (clean === "right-shift") return isMac ? "Right ⇧" : "Right Shift";
  if (clean === "left-shift") return isMac ? "Left ⇧" : "Left Shift";
  if (clean === "fn") return "Fn";
  if (clean === "section") return "§";
  const parts = clean.split("+").filter(Boolean);
  const formatted = parts.map((part) => {
    if (part === "mod") return isMac ? "⌘" : "Ctrl";
    if (part === "meta" || part === "cmd" || part === "command") return isMac ? "⌘" : "Win";
    if (part === "ctrl" || part === "control") return isMac ? "⌃" : "Ctrl";
    if (part === "alt" || part === "option") return isMac ? "⌥" : "Alt";
    if (part === "shift") return isMac ? "⇧" : "Shift";
    if (part === "space") return "Space";
    if (part === "esc" || part === "escape") return "Esc";
    if (part === "enter" || part === "return") return "↵";
    if (part === "tab") return "Tab";
    if (part === "pageup") return "PgUp";
    if (part === "pagedown") return "PgDn";
    if (part === "printscreen") return "PrtSc";
    if (part === "scrolllock") return "ScrLk";
    if (part === "section") return "§";
    if (part === "numadd") return "Num +";
    if (part === "numsub") return "Num -";
    if (part === "nummult") return "Num *";
    if (part === "numdiv") return "Num /";
    if (part === "numdec") return "Num .";
    if (/^num([0-9])$/.test(part)) return `Num ${part.slice(3)}`;
    if (/^f([1-9]|1[0-9]|2[0-4])$/.test(part)) return part.toUpperCase();
    if (part.length === 1) return part.toUpperCase();
    return part[0]!.toUpperCase() + part.slice(1);
  });
  return isMac ? formatted.join("") : formatted.join("+");
}

/** Builds the `active_panel` context payload carrying a captured screen summary. */
export function buildScreenActivePanel(
  capture: Extract<DesktopSummonCaptureResult, { ok: true }>,
  description: string | null,
): BotActivePanelContext {
  const modeLabel = capture.mode === "window" ? "Window" : "Screen";
  const excerpt = description?.trim()
    ? description.trim().slice(0, 5_800)
    : `Captured ${modeLabel.toLowerCase()}: ${capture.sourceTitle} (${capture.width}×${capture.height}). Visual reading was unavailable — ask the user to connect Uno AI in Settings if you need to read screen contents.`;
  return {
    source: "app",
    title: `${modeLabel}: ${capture.sourceTitle}`,
    kind: "screen",
    content_excerpt: excerpt,
  };
}

export interface SummonExchange {
  readonly userMessage: BotMessage | null;
  readonly botMessages: readonly BotMessage[];
}

/**
 * Extracts the current Quick Bar turn (the latest user message sent at or after
 * `sessionBaselineSeq` and all bot replies after it) from the real bot stream.
 */
export function extractSummonExchange(
  messages: readonly BotMessage[],
  sessionBaselineSeq: number | null,
): SummonExchange {
  if (sessionBaselineSeq === null || messages.length === 0) {
    return { userMessage: null, botMessages: [] };
  }
  const recent = messages.filter((msg) => msg.seq > sessionBaselineSeq);
  if (recent.length === 0) {
    return { userMessage: null, botMessages: [] };
  }
  let lastUserIndex = -1;
  for (let i = recent.length - 1; i >= 0; i -= 1) {
    if (recent[i]?.sender === "user") {
      lastUserIndex = i;
      break;
    }
  }
  if (lastUserIndex === -1) {
    return {
      userMessage: null,
      botMessages: recent.filter((msg) => msg.sender === "bot"),
    };
  }
  const userMessage = recent[lastUserIndex] ?? null;
  const botMessages = recent.slice(lastUserIndex + 1).filter((msg) => msg.sender === "bot");
  return { userMessage, botMessages };
}

export const ELEVENLABS_VOICE_PRESETS = [
  { id: "EXAVITQu4vr4xnSDxMaL", label: "Sarah", note: "Clear female (default)" },
  { id: "cjVigY5qzO86Huf0OWal", label: "Eric", note: "Conversational male" },
  { id: "nPczCjzI2devNBz1zQrb", label: "Brian", note: "Deep assistant male" },
] as const;

export const VOICE_PREVIEW_SAMPLE =
  "Привет! Запускаю Claude Code, через пару секунд всё будет готово.";

export interface SummonTriggerKeyGuard {
  readonly openedAtMs: number;
  readonly triggerKey: string | null;
}

const MODIFIER_TRIGGER_KEYS = new Set([
  "alt",
  "meta",
  "control",
  "ctrl",
  "shift",
  "fn",
  "command",
  "option",
]);

/**
 * Prevents the global hotkey that summoned the Quick Bar (e.g. `+`, `=`, `k`,
 * or an Option-modified dead key) from leaking into the newly focused input
 * field when the bar opens or while the summon key is still held down.
 */
export function shouldSuppressSummonTriggerKey(
  event: Pick<KeyboardEvent, "key" | "code" | "repeat" | "altKey" | "ctrlKey" | "metaKey">,
  guard: SummonTriggerKeyGuard | null,
  nowMs: number,
  options?: { readonly holdTriggerKey?: string | null },
): boolean {
  const keyLower = event.key.toLowerCase();
  const codeLower = event.code.toLowerCase();
  const matchesToken = (token: string | null | undefined): boolean => {
    if (!token) return false;
    const t = token.toLowerCase();
    if (MODIFIER_TRIGGER_KEYS.has(t)) return false;
    if (keyLower === t || codeLower === t || codeLower === `key${t}` || codeLower === `digit${t}`) {
      return true;
    }
    if (
      (t === "=" || t === "+" || t === "equal" || t === "plus" || t === "numadd") &&
      (keyLower === "+" || keyLower === "=" || codeLower === "equal" || codeLower === "numpadadd")
    ) {
      return true;
    }
    return false;
  };

  if (options?.holdTriggerKey && matchesToken(options.holdTriggerKey)) {
    return true;
  }
  if (!guard) return false;
  const ageMs = nowMs - guard.openedAtMs;
  if (ageMs < 0 || ageMs > 220) return false;

  if (matchesToken(guard.triggerKey)) {
    return true;
  }
  if (guard.triggerKey && MODIFIER_TRIGGER_KEYS.has(guard.triggerKey.toLowerCase())) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.repeat) {
      return event.key.length === 1;
    }
    return false;
  }
  if (!guard.triggerKey && ageMs <= 120) {
    if (event.repeat || event.altKey || event.ctrlKey || event.metaKey) {
      return event.key.length === 1;
    }
    if (event.key.length === 1 && /^[+=§`~\\|/-]$/.test(event.key)) {
      return true;
    }
  }
  return false;
}

/**
 * The order the quick bar cycles bots in (← / →, Tab, ⌘1…9). For now the
 * server's order; when the night-polish branch lands, this returns the
 * sidebar's own sort so Home, the sidebar and the pill agree.
 */
export function orderSummonBots<T>(bots: readonly T[]): readonly T[] {
  return bots;
}
