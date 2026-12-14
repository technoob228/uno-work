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
  DesktopSummonShortcutTarget,
  DesktopSummonShortcutsConfig,
} from "@t3tools/contracts";

export const DEFAULT_SUMMON_SHORTCUTS: DesktopSummonShortcutsConfig = {
  enabled: true,
  toggleShortcut: "ctrl+space",
  voiceShortcut: "alt+space",
  screenShortcut: "ctrl+shift+space",
  botShortcuts: {},
};

export const SUMMON_WINDOW_WIDTH = 604;
export const SUMMON_WINDOW_MIN_HEIGHT = 116;
export const SUMMON_WINDOW_MAX_HEIGHT = 580;
export const SUMMON_WINDOW_TOP_OFFSET = 56;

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
  home: "Home",
  end: "End",
  pageup: "PageUp",
  pagedown: "PageDown",
  arrowup: "Up",
  up: "Up",
  arrowdown: "Down",
  down: "Down",
  arrowleft: "Left",
  left: "Left",
  arrowright: "Right",
  right: "Right",
  plus: "Plus",
};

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

export function normalizeSummonShortcutsConfig(raw: unknown): DesktopSummonShortcutsConfig {
  if (typeof raw !== "object" || raw === null) {
    return { ...DEFAULT_SUMMON_SHORTCUTS, botShortcuts: {} };
  }
  const record = raw as Record<string, unknown>;
  const rawBots =
    typeof record.botShortcuts === "object" && record.botShortcuts !== null
      ? (record.botShortcuts as Record<string, unknown>)
      : {};
  const botShortcuts: Record<string, string> = {};
  for (const [botId, value] of Object.entries(rawBots)) {
    const cleanBotId = botId.trim();
    const cleanShortcut = normalizeSummonShortcut(value);
    if (cleanBotId && cleanShortcut) {
      botShortcuts[cleanBotId] = cleanShortcut;
    }
  }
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
  };
}

/**
 * Translates Uno Work keybinding syntax (`ctrl+space`, `alt+1`, `mod+shift+k`)
 * into an Electron globalShortcut accelerator (`Control+Space`, `Alt+1`).
 * Returns null for empty, malformed, or bare non-function keys.
 */
export function keybindingToElectronAccelerator(
  rawShortcut: string,
  platform: NodeJS.Platform = process.platform,
): string | null {
  const normalized = normalizeSummonShortcut(rawShortcut);
  if (!normalized) return null;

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
      // More than one non-modifier key is invalid as a global accelerator.
      return null;
    }
    keyToken = token;
  }

  if (!keyToken) return null;

  let acceleratorKey: string | null = null;
  if (keyToken in KEY_TOKEN_TO_ACCELERATOR) {
    acceleratorKey = KEY_TOKEN_TO_ACCELERATOR[keyToken]!;
  } else if (/^f([1-9]|1[0-9]|2[0-4])$/.test(keyToken)) {
    acceleratorKey = keyToken.toUpperCase();
  } else if (keyToken.length === 1 && /^[a-z0-9\-=[\]\\;',./`]$/.test(keyToken)) {
    acceleratorKey = keyToken.toUpperCase();
  }

  if (!acceleratorKey) return null;

  const isFunctionKey = /^F([1-9]|1[0-9]|2[0-4])$/.test(acceleratorKey);
  if (modifiers.size === 0 && !isFunctionKey) {
    return null;
  }

  const orderedModifiers = MODIFIER_ORDER.filter((mod) => modifiers.has(mod));
  return [...orderedModifiers, acceleratorKey].join("+");
}

/** Extracts the primary modifier or key name used for push-to-talk key-up matching. */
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
  return last === "Space" ? " " : last;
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
    const shortcut = config.botShortcuts[botId];
    if (shortcut) {
      candidates.push({ target: { kind: "bot", botId }, shortcut });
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

/** Resolves final registration statuses after attempting OS registration. */
export function finalizeSummonRegistrations(
  config: DesktopSummonShortcutsConfig,
  registerFn: (accelerator: string, target: DesktopSummonShortcutTarget) => boolean,
  platform: NodeJS.Platform = process.platform,
): DesktopSummonRegistrationEntry[] {
  const plan = planSummonRegistrations(config, platform);
  return plan.map((entry) => {
    if (!config.enabled) {
      return {
        target: entry.target,
        shortcut: entry.shortcut,
        accelerator: entry.accelerator,
        registered: false,
        ...(entry.issue ? { issue: entry.issue } : {}),
        ...(entry.conflictWith ? { conflictWith: entry.conflictWith } : {}),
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
    return {
      target: entry.target,
      shortcut: entry.shortcut,
      accelerator: entry.accelerator,
      registered: ok,
      ...(!ok ? { issue: "os-conflict" as const } : {}),
    };
  });
}

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Top-center coordinates on the display under the cursor, clamped to the work area. */
export function computeSummonBounds(
  workArea: Rect,
  size: { readonly width?: number; readonly height: number },
): Rect {
  const width = Math.min(size.width ?? SUMMON_WINDOW_WIDTH, Math.max(320, workArea.width - 24));
  const height = Math.max(
    SUMMON_WINDOW_MIN_HEIGHT,
    Math.min(Math.round(size.height), Math.min(SUMMON_WINDOW_MAX_HEIGHT, workArea.height - 48)),
  );
  const x = Math.round(workArea.x + (workArea.width - width) / 2);
  const y = Math.round(
    workArea.y + Math.min(SUMMON_WINDOW_TOP_OFFSET, Math.max(12, workArea.height * 0.08)),
  );
  return { x, y, width, height };
}

export function readSummonShortcutsConfig(filePath: string): DesktopSummonShortcutsConfig {
  try {
    if (!FS.existsSync(filePath)) {
      return { ...DEFAULT_SUMMON_SHORTCUTS, botShortcuts: {} };
    }
    const raw = FS.readFileSync(filePath, "utf8");
    return normalizeSummonShortcutsConfig(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_SUMMON_SHORTCUTS, botShortcuts: {} };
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
