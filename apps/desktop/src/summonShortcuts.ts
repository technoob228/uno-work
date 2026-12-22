/**
 * Pure shortcut normalization (one canonical spelling), Electron accelerator
 * translation, conflict planning, and Quick Bar positioning (unit-tested
 * without Electron). The tap / hold gesture lives in `summonGesture.ts`.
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
 * `Right Option` alone has zero system/app conflicts: press to talk, press again to
 * send, or hold and release (needs macOS keyboard monitoring; see summonGesture.ts).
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

const MODIFIER_ORDER = ["CommandOrControl", "Control", "Alt", "Shift", "Command", "Super"] as const;

/** Canonical modifier tokens, in canonical order: `mod+ctrl+alt+shift+meta+<key>`. */
const MODIFIER_ALIASES: Readonly<Record<string, string>> = {
  mod: "mod",
  cmdorctrl: "mod",
  commandorcontrol: "mod",
  ctrl: "ctrl",
  control: "ctrl",
  ctl: "ctrl",
  alt: "alt",
  option: "alt",
  opt: "alt",
  shift: "shift",
  meta: "meta",
  cmd: "meta",
  command: "meta",
  super: "meta",
  win: "meta",
};
const MODIFIER_RANK: Readonly<Record<string, number>> = {
  mod: 0,
  ctrl: 1,
  alt: 2,
  shift: 3,
  meta: 4,
};
const KEY_ALIASES: Readonly<Record<string, string>> = {
  return: "enter",
  esc: "escape",
  arrowup: "up",
  arrowdown: "down",
  arrowleft: "left",
  arrowright: "right",
};
const BARE_MODIFIER_ALIASES: Readonly<Record<string, string>> = {
  "right-command": "right-cmd",
  "left-command": "left-cmd",
  "right-meta": "right-cmd",
  "left-meta": "left-cmd",
  "right-alt": "right-option",
  "left-alt": "left-option",
  "right-control": "right-ctrl",
  "left-control": "left-ctrl",
};

/**
 * One spelling per shortcut everywhere (prefs, helper, Electron, the web): lower case,
 * `cmd`/`command`/`super` → `meta`, `option` → `alt`, `control` → `ctrl`, modifiers in
 * the order `ctrl+alt+shift+meta`. Old saved values migrate through this on read.
 */
export function normalizeSummonShortcut(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const lower = raw.trim().toLowerCase();
  if (!lower) return "";
  if (lower === " ") return "space";
  const bare = BARE_MODIFIER_ALIASES[lower] ?? lower;
  if (NATIVE_MODIFIER_SHORTCUTS.has(bare)) return bare;
  const parts = lower
    .split("+")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  const modifiers = new Set<string>();
  const keys: string[] = [];
  for (const part of parts) {
    const modifier = MODIFIER_ALIASES[part];
    if (modifier) {
      modifiers.add(modifier);
    } else {
      keys.push(KEY_ALIASES[part] ?? part);
    }
  }
  const orderedModifiers = [...modifiers].toSorted(
    (a, b) => (MODIFIER_RANK[a] ?? 9) - (MODIFIER_RANK[b] ?? 9),
  );
  return [...orderedModifiers, ...keys].join("+");
}

const SAFE_SINGLE_KEY_TOKENS: ReadonlySet<string> = new Set([
  "insert",
  "home",
  "end",
  "pageup",
  "pagedown",
  "printscreen",
  "scrolllock",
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

export type SummonShortcutKind =
  /** Right ⌘ / Right ⌥ / Fn alone — needs the native key monitor. */
  | "bare-modifier"
  /** ⌥C, ⌘/, ⌃⇧Space — Electron owns it (and keeps it out of other apps). */
  | "combo"
  /** F1–F24, numpad, Home/End… — safe to own alone. */
  | "single-safe"
  /** A letter/digit/punctuation alone (or with only ⇧): owning it breaks typing everywhere. */
  | "single-typing"
  | "invalid";

export function classifySummonShortcut(rawShortcut: string): SummonShortcutKind {
  const normalized = normalizeSummonShortcut(rawShortcut);
  if (!normalized) return "invalid";
  if (NATIVE_MODIFIER_SHORTCUTS.has(normalized)) return "bare-modifier";
  const tokens = normalized.split("+");
  const keys = tokens.filter((token) => !(token in MODIFIER_RANK));
  if (keys.length !== 1) return "invalid";
  const key = keys[0]!;
  const modifiers = tokens.filter((token) => token in MODIFIER_RANK);
  const isSafeSingle = /^f([1-9]|1[0-9]|2[0-4])$/.test(key) || SAFE_SINGLE_KEY_TOKENS.has(key);
  if (modifiers.length === 0) return isSafeSingle ? "single-safe" : "single-typing";
  if (modifiers.length === 1 && modifiers[0] === "shift" && !isSafeSingle) return "single-typing";
  return "combo";
}

export function listBotShortcuts(entry: string | readonly string[] | undefined): readonly string[] {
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
    const cleaned = listBotShortcuts(rawArr.filter((v): v is string => typeof v === "string"));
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
 * Translates a canonical shortcut into an Electron globalShortcut accelerator
 * (`Alt+C`, `Command+/`, `F18`) or, for lone modifiers on macOS, a native
 * descriptor for the key monitor (`Native:right-cmd`). A lone typing key returns
 * `null`: owning it would make that letter untypeable in every app.
 */
export function keybindingToElectronAccelerator(
  rawShortcut: string,
  platform: NodeJS.Platform = process.platform,
): string | null {
  const normalized = normalizeSummonShortcut(rawShortcut);
  if (!normalized) return null;
  const kind = classifySummonShortcut(normalized);
  if (kind === "bare-modifier") {
    return platform === "darwin" ? `Native:${normalized}` : null;
  }
  if (kind === "invalid" || kind === "single-typing") return null;

  const modifiers = new Set<string>();
  let keyToken = "";
  for (const token of normalized.split("+")) {
    if (token === "mod") modifiers.add("CommandOrControl");
    else if (token === "ctrl") modifiers.add("Control");
    else if (token === "alt") modifiers.add("Alt");
    else if (token === "shift") modifiers.add("Shift");
    else if (token === "meta") modifiers.add(platform === "darwin" ? "Command" : "Super");
    else keyToken = token;
  }

  let acceleratorKey: string | null = null;
  if (keyToken in KEY_TOKEN_TO_ACCELERATOR) {
    acceleratorKey = KEY_TOKEN_TO_ACCELERATOR[keyToken]!;
  } else if (/^f([1-9]|1[0-9]|2[0-4])$/.test(keyToken)) {
    acceleratorKey = keyToken.toUpperCase();
  } else if (keyToken.length === 1 && /^[a-z0-9\-=[\]\\;',./`]$/.test(keyToken)) {
    acceleratorKey = keyToken.toUpperCase();
  }
  if (!acceleratorKey) return null;
  const orderedModifiers = MODIFIER_ORDER.filter((mod) => modifiers.has(mod));
  return [...orderedModifiers, acceleratorKey].join("+");
}

export function summonTargetLabel(target: DesktopSummonShortcutTarget): string {
  switch (target.kind) {
    case "toggle":
      return "Open Quick Bar";
    case "voice":
      return "Hold to talk";
    case "screen":
      return "Talk with screen and camera";
    case "bot":
      return `Bot (${target.botId})`;
  }
}

export interface PlannedSummonShortcut {
  readonly target: DesktopSummonShortcutTarget;
  readonly shortcut: string;
  readonly accelerator: string | null;
  readonly issue?: "invalid" | "duplicate" | "single-key";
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
        issue: classifySummonShortcut(item.shortcut) === "single-typing" ? "single-key" : "invalid",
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

/**
 * Resolves final registration statuses after attempting OS registration.
 * Lone modifiers (`Native:*`) are only handed to `registerFn` when the native key
 * monitor can see them (`nativeModifiers`); otherwise they are reported honestly
 * as `needs-permission` instead of "registered" but dead.
 */
export function finalizeSummonRegistrations(
  config: DesktopSummonShortcutsConfig,
  registerFn: (
    accelerator: string,
    target: DesktopSummonShortcutTarget,
    shortcut: string,
  ) => boolean,
  platform: NodeJS.Platform = process.platform,
  systemConflicts?: ReadonlyMap<string, string>,
  options?: { readonly nativeModifiers?: boolean },
): DesktopSummonRegistrationEntry[] {
  const nativeModifiers = options?.nativeModifiers ?? true;
  const plan = planSummonRegistrations(config, platform);
  return plan.map((entry) => {
    const base = {
      target: entry.target,
      shortcut: entry.shortcut,
      accelerator: entry.accelerator,
    };
    const systemOwner =
      entry.accelerator && systemConflicts
        ? systemConflicts.get(entry.accelerator.toLowerCase())
        : undefined;
    if (!config.enabled) {
      return {
        ...base,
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
        ...base,
        registered: false,
        issue: entry.issue ?? "invalid",
        ...(entry.conflictWith ? { conflictWith: entry.conflictWith } : {}),
      };
    }
    if (entry.accelerator.startsWith("Native:") && !nativeModifiers) {
      return { ...base, registered: false, issue: "needs-permission" as const };
    }
    const ok = registerFn(entry.accelerator, entry.target, entry.shortcut);
    if (!ok) {
      return {
        ...base,
        registered: false,
        issue: systemOwner ? ("system-conflict" as const) : ("os-conflict" as const),
        ...(systemOwner ? { conflictWith: systemOwner } : {}),
      };
    }
    return {
      ...base,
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
    const rawJson: unknown = JSON.parse(raw);
    const parsed = normalizeSummonShortcutsConfig(rawJson);
    // Old spellings (`cmd+/`, `option+c`) migrate to the canonical form once, on disk too,
    // so every reader (helper, Electron, the web) matches the same string.
    if (JSON.stringify(parsed) !== JSON.stringify(rawJson)) {
      try {
        writeSummonShortcutsConfig(filePath, parsed);
      } catch {
        // read-only disk: the normalized copy in memory is what counts
      }
    }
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
