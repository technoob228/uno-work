/**
 * Pure shortcut normalization, Electron accelerator translation, conflict
 * planning, and Quick Bar positioning (unit-tested without Electron).
 *
 * @module summonShortcuts
 */
import * as FS from "node:fs";
import * as Path from "node:path";
import type {
  DesktopSummonRegistrationEntry,
  DesktopSummonShortcutGesture,
  DesktopSummonShortcutTarget,
  DesktopSummonShortcutsConfig,
} from "@t3tools/contracts";

/**
 * Platform-aware defaults. On macOS:
 * - `Control+Space` conflicts with Input Sources (RU/EN layout switch),
 * - `Option+Space` conflicts with Spotlight/Wispr/Raycast/voice tools on many Macs.
 * `Right Option` alone has zero system/app conflicts: short tap opens/hides Quick Bar,
 * hold listens immediately and sends on release.
 */
export function defaultSummonShortcuts(
  platform: NodeJS.Platform = process.platform,
): DesktopSummonShortcutsConfig {
  if (platform === "darwin") {
    return {
      enabled: true,
      toggleShortcut: "right-option",
      voiceShortcut: "",
      screenShortcut: "ctrl+shift+space",
      botShortcuts: {},
      shortcutGestures: {},
    };
  }
  return {
    enabled: true,
    toggleShortcut: "ctrl+space",
    voiceShortcut: "alt+space",
    screenShortcut: "ctrl+shift+space",
    botShortcuts: {},
    shortcutGestures: {},
  };
}

export const DEFAULT_SUMMON_SHORTCUTS: DesktopSummonShortcutsConfig = defaultSummonShortcuts();

export const SUMMON_WINDOW_WIDTH = 440;
export const SUMMON_WINDOW_WIDE_WIDTH = 480;
export const SUMMON_WINDOW_MIN_WIDTH = 360;
export const SUMMON_WINDOW_MIN_HEIGHT = 64;
export const SUMMON_WINDOW_MAX_HEIGHT = 560;
export const SUMMON_WINDOW_TOP_OFFSET = 28;
export const DUAL_MODE_HOLD_THRESHOLD_MS = 280;

export type DualModeHotkeyDownDecision =
  | "start-voice"
  | "start-voice-hold"
  | "stop-and-send"
  | "toggle-type";

export type DualModeHotkeyUpDecision = "release-send" | "keep-hands-free" | "ignore";

/**
 * Pure state-machine decision for dual-mode single-key summon:
 * - Default ("smart"): 1st press starts listening immediately (0 ms).
 *   If already visible & listening for the same target, 2nd press stops & sends.
 * - "listen": always push-to-talk (release always sends).
 * - "open": toggle open/hide in text mode.
 */
export function resolveDualModeHotkeyDown(input: {
  readonly isVisible: boolean;
  readonly isListening: boolean;
  readonly sameTarget: boolean;
  readonly gesture: DesktopSummonShortcutGesture;
}): DualModeHotkeyDownDecision {
  if (input.gesture === "open") return "toggle-type";
  if (input.gesture === "listen") return "start-voice-hold";
  if (input.isVisible && input.isListening && input.sameTarget) {
    return "stop-and-send";
  }
  return "start-voice";
}

/**
 * Pure release decision for dual-mode single-key summon:
 * - Hold >= 280 ms → push-to-talk release: stop listening and immediately send.
 * - Quick tap < 280 ms → stay open and keep listening hands-free until 2nd press / Enter / Esc / typing.
 */
export function resolveDualModeHotkeyUp(input: {
  readonly heldMs: number;
  readonly startedByDown: DualModeHotkeyDownDecision;
  readonly thresholdMs?: number;
}): DualModeHotkeyUpDecision {
  if (input.startedByDown === "stop-and-send" || input.startedByDown === "toggle-type") {
    return "ignore";
  }
  if (input.startedByDown === "start-voice-hold") {
    return "release-send";
  }
  const threshold = input.thresholdMs ?? DUAL_MODE_HOLD_THRESHOLD_MS;
  return Number.isFinite(input.heldMs) && input.heldMs >= threshold
    ? "release-send"
    : "keep-hands-free";
}

const BEFORE_INPUT_CODE_TO_BARE_MOD: Readonly<Record<string, string>> = {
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
 * Maps an Electron `before-input-event` payload (when the Quick Bar window
 * itself has focus and macOS `global-monitor` won't fire) to a normalized
 * shortcut token (`right-option`, `alt+space`, etc.) for matching against
 * registered shortcuts.
 */
export function shortcutFromBeforeInputEvent(input: {
  readonly code?: string;
  readonly key?: string;
  readonly alt?: boolean;
  readonly control?: boolean;
  readonly meta?: boolean;
  readonly shift?: boolean;
}): string | null {
  const code = input.code ?? "";
  if (code in BEFORE_INPUT_CODE_TO_BARE_MOD) {
    return BEFORE_INPUT_CODE_TO_BARE_MOD[code]!;
  }
  const rawKey = input.key ?? "";
  if (rawKey === " " || code === "Space") {
    const mods: string[] = [];
    if (input.control) mods.push("ctrl");
    if (input.alt) mods.push("alt");
    if (input.shift) mods.push("shift");
    if (input.meta) mods.push("cmd");
    return normalizeSummonShortcut([...mods, "space"].join("+")) || null;
  }
  const key = rawKey.trim();
  if (!key) return null;
  const lowerKey = key.toLowerCase();
  if (
    lowerKey === "alt" ||
    lowerKey === "control" ||
    lowerKey === "meta" ||
    lowerKey === "shift"
  ) {
    return null;
  }
  const mods: string[] = [];
  if (input.control) mods.push("ctrl");
  if (input.alt) mods.push("alt");
  if (input.shift) mods.push("shift");
  if (input.meta) mods.push("cmd");
  return normalizeSummonShortcut([...mods, lowerKey].join("+")) || null;
}

const KEY_TOKEN_TO_ACCELERATOR: Readonly<Record<string, string>> = {
  space: "Space",
  " ": "Space",
  esc: "Escape",
  escape: "Escape",
  enter: "Return",
  return: "Return",
  tab: "Tab",
  backspace: "Backspace",
  delete: "Delete",
  insert: "Insert",
  home: "Home",
  end: "End",
  pageup: "PageUp",
  pagedown: "PageDown",
  printscreen: "PrintScreen",
  scrolllock: "Scrolllock",
  arrowup: "Up",
  up: "Up",
  arrowdown: "Down",
  down: "Down",
  arrowleft: "Left",
  left: "Left",
  arrowright: "Right",
  right: "Right",
  plus: "Plus",
  num0: "num0",
  num1: "num1",
  num2: "num2",
  num3: "num3",
  num4: "num4",
  num5: "num5",
  num6: "num6",
  num7: "num7",
  num8: "num8",
  num9: "num9",
  numdec: "numdec",
  numadd: "numadd",
  numsub: "numsub",
  nummult: "nummult",
  numdiv: "numdiv",
};

const SAFE_SINGLE_ACCELERATOR_KEYS: ReadonlySet<string> = new Set([
  "Insert",
  "Home",
  "End",
  "PageUp",
  "PageDown",
  "PrintScreen",
  "Scrolllock",
  "num0",
  "num1",
  "num2",
  "num3",
  "num4",
  "num5",
  "num6",
  "num7",
  "num8",
  "num9",
  "numdec",
  "numadd",
  "numsub",
  "nummult",
  "numdiv",
]);

const MODIFIER_ORDER = ["CommandOrControl", "Control", "Alt", "Shift", "Command", "Super"] as const;

export function normalizeSummonShortcut(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw
    .trim()
    .toLowerCase()
    .split("+")
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .join("+");
}

export const NATIVE_MODIFIER_SHORTCUTS: ReadonlySet<string> = new Set([
  "right-option",
  "left-option",
  "right-cmd",
  "left-cmd",
  "right-ctrl",
  "left-ctrl",
  "right-shift",
  "left-shift",
  "fn",
]);

export function listBotShortcuts(
  entry: string | readonly string[] | undefined,
): readonly string[] {
  if (!entry) return [];
  const rawList = typeof entry === "string" ? [entry] : entry;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of rawList) {
    const clean = normalizeSummonShortcut(item);
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

export function normalizeSummonShortcutsConfig(raw: unknown): DesktopSummonShortcutsConfig {
  if (typeof raw !== "object" || raw === null) {
    return { ...DEFAULT_SUMMON_SHORTCUTS, botShortcuts: {}, shortcutGestures: {} };
  }
  const record = raw as Record<string, unknown>;
  const rawBots =
    typeof record.botShortcuts === "object" && record.botShortcuts !== null
      ? (record.botShortcuts as Record<string, unknown>)
      : {};
  const botShortcuts: Record<string, readonly string[]> = {};
  for (const [botId, value] of Object.entries(rawBots)) {
    const cleanBotId = botId.trim();
    if (!cleanBotId) continue;
    const rawArr = Array.isArray(value) ? value : typeof value === "string" ? [value] : [];
    const cleaned = listBotShortcuts(
      rawArr.filter((v): v is string => typeof v === "string"),
    );
    if (cleaned.length > 0) {
      botShortcuts[cleanBotId] = cleaned;
    }
  }
  const rawGestures =
    typeof record.shortcutGestures === "object" && record.shortcutGestures !== null
      ? (record.shortcutGestures as Record<string, unknown>)
      : {};
  const shortcutGestures: Record<string, DesktopSummonShortcutGesture> = {};
  for (const [key, val] of Object.entries(rawGestures)) {
    const cleanKey = normalizeSummonShortcut(key);
    if (cleanKey && (val === "smart" || val === "listen" || val === "open")) {
      shortcutGestures[cleanKey] = val;
    }
  }
  const ttsProvider =
    record.ttsProvider === "auto" ||
    record.ttsProvider === "elevenlabs" ||
    record.ttsProvider === "system"
      ? record.ttsProvider
      : undefined;
  const ttsVoiceId =
    typeof record.ttsVoiceId === "string" && record.ttsVoiceId.trim().length > 0
      ? record.ttsVoiceId.trim()
      : undefined;
  return {
    enabled:
      typeof record.enabled === "boolean" ? record.enabled : DEFAULT_SUMMON_SHORTCUTS.enabled,
    toggleShortcut:
      typeof record.toggleShortcut === "string"
        ? normalizeSummonShortcut(record.toggleShortcut)
        : DEFAULT_SUMMON_SHORTCUTS.toggleShortcut,
    voiceShortcut:
      typeof record.voiceShortcut === "string"
        ? normalizeSummonShortcut(record.voiceShortcut)
        : DEFAULT_SUMMON_SHORTCUTS.voiceShortcut,
    screenShortcut:
      typeof record.screenShortcut === "string"
        ? normalizeSummonShortcut(record.screenShortcut)
        : DEFAULT_SUMMON_SHORTCUTS.screenShortcut,
    botShortcuts,
    shortcutGestures,
    ...(ttsProvider ? { ttsProvider } : {}),
    ...(ttsVoiceId ? { ttsVoiceId } : {}),
  };
}

/**
 * Translates Uno Work keybinding syntax (`ctrl+space`, `alt+1`, `mod+shift+k`,
 * `right-option`, `fn`, or single keys on macOS) into either an Electron
 * globalShortcut accelerator (`Alt+C`, `F18`) or a macOS native key descriptor
 * (`Native:right-option`, `Native:k`).
 */
export function keybindingToElectronAccelerator(
  rawShortcut: string,
  platform: NodeJS.Platform = process.platform,
): string | null {
  const normalized = normalizeSummonShortcut(rawShortcut);
  if (!normalized) return null;

  if (NATIVE_MODIFIER_SHORTCUTS.has(normalized)) {
    return platform === "darwin" ? `Native:${normalized}` : null;
  }

  const tokens = normalized.split("+");
  const modifiers = new Set<string>();
  let keyToken: string | null = null;

  for (const token of tokens) {
    if (token === "mod") {
      modifiers.add("CommandOrControl");
      continue;
    }
    if (token === "ctrl" || token === "control") {
      modifiers.add("Control");
      continue;
    }
    if (token === "alt" || token === "option") {
      modifiers.add("Alt");
      continue;
    }
    if (token === "shift") {
      modifiers.add("Shift");
      continue;
    }
    if (token === "meta" || token === "cmd" || token === "command" || token === "super") {
      modifiers.add(platform === "darwin" ? "Command" : "Super");
      continue;
    }
    if (keyToken !== null) {
      return null;
    }
    keyToken = token;
  }

  if (!keyToken) return null;

  let acceleratorKey: string | null = null;
  if (keyToken in KEY_TOKEN_TO_ACCELERATOR) {
    acceleratorKey = KEY_TOKEN_TO_ACCELERATOR[keyToken]!;
  } else if (keyToken === "section") {
    acceleratorKey = "Section";
  } else if (/^f([1-9]|1[0-9]|2[0-4])$/.test(keyToken)) {
    acceleratorKey = keyToken.toUpperCase();
  } else if (keyToken.length === 1 && /^[a-z0-9\-=[\]\\;',./`]$/.test(keyToken)) {
    acceleratorKey = keyToken.toUpperCase();
  }

  if (!acceleratorKey) return null;

  const isFunctionKey = /^F([1-9]|1[0-9]|2[0-4])$/.test(acceleratorKey);
  const isSafeSingleKey = isFunctionKey || SAFE_SINGLE_ACCELERATOR_KEYS.has(acceleratorKey);
  if (modifiers.size === 0 && !isSafeSingleKey) {
    // On macOS our native hotkey helper can bind any single key cleanly.
    return platform === "darwin" ? `Native:${keyToken}` : null;
  }

  const orderedModifiers = MODIFIER_ORDER.filter((mod) => modifiers.has(mod));
  return [...orderedModifiers, acceleratorKey].join("+");
}

const ACCELERATOR_TO_RELEASE_CODE: Readonly<Record<string, string>> = {
  num0: "Numpad0",
  num1: "Numpad1",
  num2: "Numpad2",
  num3: "Numpad3",
  num4: "Numpad4",
  num5: "Numpad5",
  num6: "Numpad6",
  num7: "Numpad7",
  num8: "Numpad8",
  num9: "Numpad9",
  numdec: "NumpadDecimal",
  numadd: "NumpadAdd",
  numsub: "NumpadSubtract",
  nummult: "NumpadMultiply",
  numdiv: "NumpadDivide",
};

/** Extracts the primary modifier or single key name used for push-to-talk key-up matching. */
export function primaryReleaseKeyForAccelerator(accelerator: string | null): string | undefined {
  if (!accelerator) return undefined;
  const parts = accelerator.split("+");
  if (parts.includes("Alt")) return "Alt";
  if (parts.includes("Control")) return "Control";
  if (parts.includes("Command") || parts.includes("CommandOrControl") || parts.includes("Super")) {
    return "Meta";
  }
  if (parts.includes("Shift")) return "Shift";
  const last = parts.at(-1);
  if (!last) return undefined;
  if (last === "Space") return " ";
  return ACCELERATOR_TO_RELEASE_CODE[last] ?? last;
}

export function summonTargetLabel(target: DesktopSummonShortcutTarget): string {
  switch (target.kind) {
    case "toggle":
      return "Open Quick Bar";
    case "voice":
      return "Hold to talk";
    case "screen":
      return "Ask about screen";
    case "bot":
      return `Bot (${target.botId})`;
  }
}

export interface PlannedSummonShortcut {
  readonly target: DesktopSummonShortcutTarget;
  readonly shortcut: string;
  readonly accelerator: string | null;
  readonly issue?: "invalid" | "duplicate";
  readonly conflictWith?: string;
}

/**
 * Turns a config into a deterministic registration plan, flagging invalid and
 * duplicate accelerators explicitly so nothing is ever lost silently.
 */
export function planSummonRegistrations(
  config: DesktopSummonShortcutsConfig,
  platform: NodeJS.Platform = process.platform,
): PlannedSummonShortcut[] {
  const candidates: Array<{ target: DesktopSummonShortcutTarget; shortcut: string }> = [];
  if (config.toggleShortcut) {
    candidates.push({ target: { kind: "toggle" }, shortcut: config.toggleShortcut });
  }
  if (config.voiceShortcut) {
    candidates.push({ target: { kind: "voice" }, shortcut: config.voiceShortcut });
  }
  if (config.screenShortcut) {
    candidates.push({ target: { kind: "screen" }, shortcut: config.screenShortcut });
  }
  const sortedBotIds = Object.keys(config.botShortcuts).toSorted((a, b) => a.localeCompare(b));
  for (const botId of sortedBotIds) {
    const shortcuts = listBotShortcuts(config.botShortcuts[botId]);
    for (let index = 0; index < shortcuts.length; index += 1) {
      candidates.push({ target: { kind: "bot", botId, index }, shortcut: shortcuts[index]! });
    }
  }

  const claimedByAccelerator = new Map<string, string>();
  const planned: PlannedSummonShortcut[] = [];

  for (const item of candidates) {
    const accelerator = keybindingToElectronAccelerator(item.shortcut, platform);
    if (!accelerator) {
      planned.push({
        target: item.target,
        shortcut: item.shortcut,
        accelerator: null,
        issue: "invalid",
      });
      continue;
    }
    const canonical = accelerator.toLowerCase();
    const existingOwner = claimedByAccelerator.get(canonical);
    if (existingOwner) {
      planned.push({
        target: item.target,
        shortcut: item.shortcut,
        accelerator,
        issue: "duplicate",
        conflictWith: existingOwner,
      });
      continue;
    }
    claimedByAccelerator.set(canonical, summonTargetLabel(item.target));
    planned.push({
      target: item.target,
      shortcut: item.shortcut,
      accelerator,
    });
  }

  return planned;
}

/** macOS virtual key codes for common system symbolic hotkeys (Space, Return, etc.). */
const MAC_VIRTUAL_KEYCODE_TO_ACCELERATOR: Readonly<Record<number, string>> = {
  49: "Space",
  36: "Return",
  48: "Tab",
  53: "Escape",
};

const MAC_SYMBOLIC_HOTKEY_LABELS: Readonly<Record<string, string>> = {
  "60": "macOS Input Sources (language switch)",
  "61": "macOS Input Sources (next language)",
  "64": "macOS Spotlight Search",
  "65": "macOS Finder Search",
};

/**
 * Decodes macOS `com.apple.symbolichotkeys` JSON (from `defaults export | plutil -convert json`)
 * into a map of lowercase Electron accelerator → human system shortcut label.
 * Pure & unit-tested without touching macOS defaults.
 */
export function parseMacSystemShortcutConflicts(rawJson: string): Map<string, string> {
  const conflicts = new Map<string, string>();
  try {
    const parsed = JSON.parse(rawJson) as {
      AppleSymbolicHotKeys?: Record<
        string,
        {
          enabled?: boolean | number;
          value?: { parameters?: unknown[] };
        }
      >;
    };
    const hotkeys = parsed?.AppleSymbolicHotKeys;
    if (!hotkeys || typeof hotkeys !== "object") return conflicts;

    for (const [id, label] of Object.entries(MAC_SYMBOLIC_HOTKEY_LABELS)) {
      const entry = hotkeys[id];
      if (!entry || entry.enabled !== true) continue;
      const params = entry.value?.parameters;
      if (!Array.isArray(params) || params.length < 3) continue;
      const ascii = typeof params[0] === "number" ? params[0] : -1;
      const keyCode = typeof params[1] === "number" ? params[1] : -1;
      const flags = typeof params[2] === "number" ? params[2] : 0;

      let keyName = MAC_VIRTUAL_KEYCODE_TO_ACCELERATOR[keyCode] ?? null;
      if (!keyName && ascii >= 33 && ascii <= 126) {
        keyName = String.fromCharCode(ascii).toUpperCase();
      }
      if (!keyName) continue;

      const mods: string[] = [];
      if ((flags & 0x40000) !== 0) mods.push("Control");
      if ((flags & 0x80000) !== 0) mods.push("Alt");
      if ((flags & 0x20000) !== 0) mods.push("Shift");
      if ((flags & 0x100000) !== 0) mods.push("Command");
      if (mods.length === 0) continue;

      const accelerator = [...mods, keyName].join("+").toLowerCase();
      conflicts.set(accelerator, label);
    }
  } catch {
    // Ignore unreadable plist output
  }
  return conflicts;
}

/** Resolves final registration statuses after attempting OS registration. */
export function finalizeSummonRegistrations(
  config: DesktopSummonShortcutsConfig,
  registerFn: (accelerator: string, target: DesktopSummonShortcutTarget) => boolean,
  platform: NodeJS.Platform = process.platform,
  systemConflicts?: ReadonlyMap<string, string>,
): DesktopSummonRegistrationEntry[] {
  const plan = planSummonRegistrations(config, platform);
  return plan.map((entry) => {
    const systemOwner =
      entry.accelerator && systemConflicts
        ? systemConflicts.get(entry.accelerator.toLowerCase())
        : undefined;
    if (!config.enabled) {
      return {
        target: entry.target,
        shortcut: entry.shortcut,
        accelerator: entry.accelerator,
        registered: false,
        ...(entry.issue
          ? { issue: entry.issue }
          : systemOwner
            ? { issue: "system-conflict" as const }
            : {}),
        ...(entry.conflictWith
          ? { conflictWith: entry.conflictWith }
          : systemOwner
            ? { conflictWith: systemOwner }
            : {}),
      };
    }
    if (entry.issue || !entry.accelerator) {
      return {
        target: entry.target,
        shortcut: entry.shortcut,
        accelerator: entry.accelerator,
        registered: false,
        issue: entry.issue ?? "invalid",
        ...(entry.conflictWith ? { conflictWith: entry.conflictWith } : {}),
      };
    }
    const ok = registerFn(entry.accelerator, entry.target);
    if (!ok) {
      return {
        target: entry.target,
        shortcut: entry.shortcut,
        accelerator: entry.accelerator,
        registered: false,
        issue: systemOwner ? ("system-conflict" as const) : ("os-conflict" as const),
        ...(systemOwner ? { conflictWith: systemOwner } : {}),
      };
    }
    return {
      target: entry.target,
      shortcut: entry.shortcut,
      accelerator: entry.accelerator,
      registered: true,
      ...(systemOwner ? { issue: "system-conflict" as const, conflictWith: systemOwner } : {}),
    };
  });
}

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface Point {
  readonly x: number;
  readonly y: number;
}

export function computeSummonMaxHeight(workAreaHeight: number): number {
  const target = Math.min(SUMMON_WINDOW_MAX_HEIGHT, Math.round(workAreaHeight * 0.58));
  return Math.max(
    SUMMON_WINDOW_MIN_HEIGHT,
    Math.min(target, Math.max(SUMMON_WINDOW_MIN_HEIGHT, workAreaHeight - 32)),
  );
}

/** Top-center coordinates on the display under the cursor, clamped to the work area. */
export function computeSummonBounds(
  workArea: Rect,
  size: { readonly width?: number; readonly height: number },
): Rect {
  const width = Math.min(size.width ?? SUMMON_WINDOW_WIDTH, Math.max(320, workArea.width - 24));
  const maxHeight = computeSummonMaxHeight(workArea.height);
  const height = Math.max(SUMMON_WINDOW_MIN_HEIGHT, Math.min(Math.round(size.height), maxHeight));
  const x = Math.round(workArea.x + (workArea.width - width) / 2);
  const y = Math.round(
    workArea.y + Math.min(SUMMON_WINDOW_TOP_OFFSET, Math.max(12, workArea.height * 0.08)),
  );
  return { x, y, width, height };
}

/**
 * Restores a previously dragged Quick Bar position if it still belongs to any
 * connected display's work area, clamping cleanly so the bar never lands off-screen
 * after unplugging a monitor or changing display resolution. Falls back to
 * top-center on `fallbackWorkArea` when no saved position exists.
 */
export function resolveSummonWindowBounds(
  savedPos: Point | null | undefined,
  workAreas: readonly Rect[],
  fallbackWorkArea: Rect,
  size: { readonly width?: number; readonly height: number },
): Rect {
  if (
    !savedPos ||
    !Number.isFinite(savedPos.x) ||
    !Number.isFinite(savedPos.y) ||
    workAreas.length === 0
  ) {
    return computeSummonBounds(fallbackWorkArea, size);
  }
  const desiredWidth = size.width ?? SUMMON_WINDOW_WIDTH;
  const centerX = savedPos.x + desiredWidth / 2;
  const topY = savedPos.y + 24;
  const matchedArea = workAreas.find(
    (area) =>
      centerX >= area.x &&
      centerX <= area.x + area.width &&
      topY >= area.y &&
      topY <= area.y + area.height,
  );
  if (!matchedArea) {
    return computeSummonBounds(fallbackWorkArea, size);
  }
  const width = Math.min(desiredWidth, Math.max(320, matchedArea.width - 24));
  const maxHeight = computeSummonMaxHeight(matchedArea.height);
  const height = Math.max(SUMMON_WINDOW_MIN_HEIGHT, Math.min(Math.round(size.height), maxHeight));
  const minX = matchedArea.x + 8;
  const maxX = Math.max(minX, matchedArea.x + matchedArea.width - width - 8);
  const minY = matchedArea.y + 8;
  const maxY = Math.max(minY, matchedArea.y + matchedArea.height - height - 8);
  return {
    x: Math.round(Math.min(maxX, Math.max(minX, savedPos.x))),
    y: Math.round(Math.min(maxY, Math.max(minY, savedPos.y))),
    width,
    height,
  };
}

export function readSummonShortcutsConfig(filePath: string): DesktopSummonShortcutsConfig {
  try {
    if (!FS.existsSync(filePath)) {
      return { ...DEFAULT_SUMMON_SHORTCUTS, botShortcuts: {}, shortcutGestures: {} };
    }
    const raw = FS.readFileSync(filePath, "utf8");
    const parsed = normalizeSummonShortcutsConfig(JSON.parse(raw));
    // Auto-migrate legacy macOS `alt+space` default (conflicted with other voice/launcher apps)
    // to conflict-free `right-option`, while preserving all user botShortcuts & customizations.
    if (
      process.platform === "darwin" &&
      parsed.toggleShortcut === "alt+space" &&
      parsed.voiceShortcut === "alt+shift+space"
    ) {
      return {
        ...parsed,
        toggleShortcut: "right-option",
        voiceShortcut: "",
      };
    }
    return parsed;
  } catch {
    return { ...DEFAULT_SUMMON_SHORTCUTS, botShortcuts: {}, shortcutGestures: {} };
  }
}

export function writeSummonShortcutsConfig(
  filePath: string,
  config: DesktopSummonShortcutsConfig,
): void {
  const normalized = normalizeSummonShortcutsConfig(config);
  const directory = Path.dirname(filePath);
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  FS.mkdirSync(directory, { recursive: true });
  FS.writeFileSync(tempPath, `${JSON.stringify(normalized, null, 2)}\n`, "utf8");
  FS.renameSync(tempPath, filePath);
}
