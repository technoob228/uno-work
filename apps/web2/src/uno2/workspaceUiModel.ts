/**
 * The account-wide workspace UI (WORKSPACE_CUSTOMIZATION_SPEC.md): presets,
 * normalization, block reducers, the look's accents and its CSS. Pure — no
 * React, no storage, no network — so the demo service, the store and the
 * tests share one set of rules, and they match `uno-fluid-bot/src/workspaceUi.ts`.
 *
 * Rules:
 *   - `places` always stays in the sidebar (it is the way back to Home, Apps,
 *     Files): it can move, never be removed or hidden there;
 *   - a block id appears once per surface; at most 60 blocks per surface
 *     (the service's safety cap — there is no product limit on widgets);
 *   - an accent is a preset name or a strict `#RRGGBB`, nothing else reaches CSS.
 *
 * @module uno2/workspaceUiModel
 */
import { MAX_CUSTOM_CSS_BYTES, sanitizeCustomCss } from "./customCss";
import type {
  PinnedItem,
  PinnedItemKind,
  WorkspaceAccentPreset,
  WorkspaceBlock,
  WorkspaceBlockSize,
  WorkspaceBlockType,
  WorkspaceChangeMeta,
  WorkspaceLook,
  WorkspacePinItemOp,
  WorkspacePreset,
  WorkspaceUIPatch,
  WorkspaceUISettings,
} from "./types";
import { ownStorage } from "./ownStorage";

export const MAX_WORKSPACE_BLOCKS = 60;
export const MAX_WORKSPACE_UI_HISTORY = 10;
export const MAX_PINNED_ITEMS = 50;
export const MAX_BOT_ORDER = 100;

export type WorkspaceSurface = "sidebar" | "home";

const BLOCK_TYPES: ReadonlySet<WorkspaceBlockType> = new Set([
  "places",
  "bots",
  "needs-you",
  "pinned",
  "threads",
  "apps",
  "widget",
  "bot-doc",
  "custom-view",
]);
const SIZES: ReadonlySet<string> = new Set(["s", "m", "l"]);
const CHANGE_KINDS: ReadonlySet<string> = new Set(["user", "preset", "bot", "reset", "undo"]);

// ── Presets ──────────────────────────────────────────────────────────────────

export const DEFAULT_WORKSPACE_LOOK: WorkspaceLook = {
  accent: "indigo",
  sidebar: "plain",
  density: "normal",
  text_size: "m",
};

/**
 * Needs you is not on Home or in the sidebar by default (Misha 14.12: "по
 * умолчанию её лучше не показывай. Нафиг не нужна"); "Add widget" brings it.
 */
const DEFAULT_HOME: readonly WorkspaceBlock[] = [
  { id: "home-in-progress", type: "threads", label: "In progress" },
  { id: "home-widgets", type: "apps", label: "Widgets" },
];

/** Home as every account got it before 14.12, Needs you on top. */
const OLD_DEFAULT_HOME: readonly WorkspaceBlock[] = [
  { id: "home-needs-you", type: "needs-you", label: "Needs you" },
  ...DEFAULT_HOME,
];

const block = (type: WorkspaceBlockType, label: string, hidden = false): WorkspaceBlock => ({
  id: type,
  type,
  label,
  ...(hidden ? { hidden: true } : {}),
});

export interface WorkspacePresetSpec {
  readonly id: WorkspacePreset;
  readonly title: string;
  readonly hint: string;
  readonly sidebar: readonly WorkspaceBlock[];
  readonly home: readonly WorkspaceBlock[];
  readonly look: WorkspaceLook;
}

export const WORKSPACE_PRESETS: readonly WorkspacePresetSpec[] = [
  {
    id: "default",
    title: "Default",
    hint: "Places, bots and threads",
    sidebar: [block("places", "Places"), block("bots", "Bots"), block("threads", "Threads")],
    home: DEFAULT_HOME,
    look: DEFAULT_WORKSPACE_LOOK,
  },
  {
    id: "founder",
    title: "Founder",
    hint: "Your bots and apps on top",
    sidebar: [
      block("bots", "Bots"),
      block("places", "Places"),
      block("apps", "Apps"),
      block("threads", "Threads", true),
    ],
    home: DEFAULT_HOME,
    look: DEFAULT_WORKSPACE_LOOK,
  },
  {
    id: "developer",
    title: "Developer",
    hint: "Threads in reach, compact rows",
    sidebar: [block("places", "Places"), block("threads", "Threads"), block("bots", "Bots")],
    home: DEFAULT_HOME,
    look: { ...DEFAULT_WORKSPACE_LOOK, density: "compact" },
  },
  {
    id: "minimal",
    title: "Minimal",
    hint: "Just your bots and places",
    sidebar: [block("bots", "Bots"), block("places", "Places")],
    home: [DEFAULT_HOME[0]!],
    look: DEFAULT_WORKSPACE_LOOK,
  },
];

/** The preset sidebars before 14.12 that put Needs you there without the person asking. */
const OLD_PRESET_SIDEBARS: readonly (readonly WorkspaceBlock[])[] = [
  [
    block("needs-you", "Needs you"),
    block("bots", "Bots"),
    block("places", "Places"),
    block("apps", "Apps"),
    block("threads", "Threads", true),
  ],
  [
    block("places", "Places"),
    block("bots", "Bots"),
    block("threads", "Threads"),
    block("needs-you", "Needs you"),
  ],
];

const sameBlocks = (a: readonly WorkspaceBlock[], b: readonly WorkspaceBlock[]) =>
  JSON.stringify(a) === JSON.stringify(b);

/**
 * A layout nobody touched still carries the old defaults' Needs you: drop it
 * there. Any layout the person changed (or a Needs you they added back) stays.
 */
export function withoutDefaultNeedsYou(ui: {
  readonly sidebar: readonly WorkspaceBlock[];
  readonly home: readonly WorkspaceBlock[];
}): { sidebar: WorkspaceBlock[]; home: WorkspaceBlock[] } {
  const strip = (list: readonly WorkspaceBlock[]) =>
    list.filter((item) => item.type !== "needs-you").map((item) => ({ ...item }));
  return {
    sidebar: OLD_PRESET_SIDEBARS.some((old) => sameBlocks(old, ui.sidebar))
      ? strip(ui.sidebar)
      : ui.sidebar.map((item) => ({ ...item })),
    home: sameBlocks(OLD_DEFAULT_HOME, ui.home)
      ? strip(ui.home)
      : ui.home.map((item) => ({ ...item })),
  };
}

export function isWorkspacePreset(value: unknown): value is WorkspacePreset {
  return WORKSPACE_PRESETS.some((preset) => preset.id === value);
}

export function workspacePresetSpec(id: WorkspacePreset): WorkspacePresetSpec {
  return WORKSPACE_PRESETS.find((preset) => preset.id === id) ?? WORKSPACE_PRESETS[0]!;
}

/** A fresh copy of a preset's sidebar, Home and look. */
export function workspacePresetTemplate(id: WorkspacePreset): {
  sidebar: WorkspaceBlock[];
  home: WorkspaceBlock[];
  look: WorkspaceLook;
} {
  const spec = workspacePresetSpec(id);
  return {
    sidebar: spec.sidebar.map((item) => ({ ...item })),
    home: spec.home.map((item) => ({ ...item })),
    look: { ...spec.look },
  };
}

/** The preset whose sidebar this is, block for block; undefined for a custom one. */
export function matchingSidebarPreset(
  sidebar: readonly WorkspaceBlock[],
): WorkspacePreset | undefined {
  const key = JSON.stringify(sidebar);
  return WORKSPACE_PRESETS.find((preset) => JSON.stringify(preset.sidebar) === key)?.id;
}

export function createDefaultWorkspaceUI(now = new Date().toISOString()): WorkspaceUISettings {
  return {
    version: 1,
    preset: "default",
    ...workspacePresetTemplate("default"),
    can_undo: false,
    updated_at: now,
  };
}

// ── Accents ──────────────────────────────────────────────────────────────────

export interface WorkspaceAccent {
  readonly id: WorkspaceAccentPreset;
  readonly label: string;
  readonly hue: number;
  readonly chroma: number;
  /** The swatch and the accent handed to apps' widgets. */
  readonly hex: string;
  readonly lightPrimary: string;
  readonly darkPrimary: string;
}

/** Refined accents; indigo (the default) brings tasteful warmth & clarity, graphite keeps monochrome optional. */
export const WORKSPACE_ACCENTS: readonly WorkspaceAccent[] = [
  {
    id: "indigo",
    label: "Indigo",
    hue: 273,
    chroma: 0.16,
    hex: "#5457CF",
    lightPrimary: "oklch(0.52 0.16 273)",
    darkPrimary: "oklch(0.72 0.13 273)",
  },
  {
    id: "graphite",
    label: "Graphite",
    hue: 270,
    chroma: 0.01,
    hex: "#2B2C31",
    lightPrimary: "oklch(0.28 0.01 270)",
    darkPrimary: "oklch(0.86 0.01 270)",
  },
  {
    id: "emerald",
    label: "Emerald",
    hue: 160,
    chroma: 0.11,
    hex: "#13805E",
    lightPrimary: "oklch(0.53 0.11 160)",
    darkPrimary: "oklch(0.74 0.11 160)",
  },
  {
    id: "amber",
    label: "Amber",
    hue: 68,
    chroma: 0.13,
    hex: "#B87514",
    lightPrimary: "oklch(0.62 0.13 68)",
    darkPrimary: "oklch(0.8 0.12 75)",
  },
  {
    id: "rose",
    label: "Rose",
    hue: 10,
    chroma: 0.15,
    hex: "#C9466F",
    lightPrimary: "oklch(0.57 0.15 10)",
    darkPrimary: "oklch(0.74 0.13 10)",
  },
  {
    id: "sky",
    label: "Sky",
    hue: 235,
    chroma: 0.11,
    hex: "#2F7FBE",
    lightPrimary: "oklch(0.57 0.11 235)",
    darkPrimary: "oklch(0.76 0.1 235)",
  },
  {
    id: "violet",
    label: "Violet",
    hue: 295,
    chroma: 0.15,
    hex: "#7B55CC",
    lightPrimary: "oklch(0.53 0.15 295)",
    darkPrimary: "oklch(0.74 0.12 295)",
  },
];

export const DEFAULT_ACCENT: WorkspaceAccentPreset = "indigo";
export { MAX_CUSTOM_CSS_BYTES };

/**
 * Agent/user custom CSS overrides, parsed and whitelisted (`customCss.ts`):
 * no `@import`, no `url()` outside the page, no `expression()`, `behavior`,
 * `-moz-binding`, `javascript:` — escapes, comments and case included.
 */
export function normalizeCustomCss(raw: unknown): string | undefined {
  if (isUiSafeMode()) return undefined;
  return sanitizeCustomCss(raw);
}

const UI_SAFE_MODE_KEY = "uno.uiSafeMode";

/**
 * Safe mode of the desktop shell (UI over the air): the shell starts the
 * built-in interface with `?uiSafe=1` after a failed update or on request.
 * The account's custom CSS is then not applied. Kept for the whole tab.
 */
export function isUiSafeMode(): boolean {
  if (typeof window === "undefined") return false;
  try {
    if (new URLSearchParams(window.location.search).get("uiSafe") === "1") {
      ownStorage("sessionStorage")?.setItem(UI_SAFE_MODE_KEY, "1");
      return true;
    }
    return ownStorage("sessionStorage")?.getItem(UI_SAFE_MODE_KEY) === "1";
  } catch {
    return false;
  }
}

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

/** Strict `#RRGGBB` (no short hex, no `rgb()`, no `var()`, nothing around it). */
export function isValidHexColor(raw: unknown): raw is string {
  return typeof raw === "string" && HEX_COLOR.test(raw.trim());
}

/** `#2563eb` → `#2563EB`; null when it isn't a strict `#RRGGBB`. */
export function normalizeHexColor(raw: unknown): string | null {
  return isValidHexColor(raw) ? raw.trim().toUpperCase() : null;
}

export function workspaceAccentPreset(accent: string): WorkspaceAccent | null {
  return WORKSPACE_ACCENTS.find((item) => item.id === accent) ?? null;
}

/** A preset name (lowercased) or a strict `#RRGGBB` (uppercased); null for anything else. */
export function normalizeAccent(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 24) return null;
  const lower = trimmed.toLowerCase();
  if (workspaceAccentPreset(lower)) return lower;
  return normalizeHexColor(trimmed);
}

/** The accent as `#RRGGBB` (a preset's swatch, or the custom colour); graphite for junk. */
export function resolveAccentHex(accent: string): string {
  const normalized = normalizeAccent(accent);
  if (!normalized) return workspaceAccentPreset(DEFAULT_ACCENT)!.hex;
  return workspaceAccentPreset(normalized)?.hex ?? normalized;
}

/** The `uno-accent` for apps' widgets; null for the default (they keep their own). */
export function accentHexForWidgets(accent: string): string | null {
  const normalized = normalizeAccent(accent) ?? DEFAULT_ACCENT;
  return normalized === DEFAULT_ACCENT ? null : resolveAccentHex(normalized);
}

function channelLuminance(value: number): number {
  const c = value / 255;
  return c <= 0.039_28 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** WCAG relative luminance of a `#RRGGBB`. */
export function relativeLuminance(hex: string): number {
  const clean = normalizeHexColor(hex) ?? "#000000";
  const r = Number.parseInt(clean.slice(1, 3), 16);
  const g = Number.parseInt(clean.slice(3, 5), 16);
  const b = Number.parseInt(clean.slice(5, 7), 16);
  return 0.2126 * channelLuminance(r) + 0.7152 * channelLuminance(g) + 0.0722 * channelLuminance(b);
}

/** Text on a `#RRGGBB` button: whichever of near-black or white reads better. */
export function contrastForegroundForHex(hex: string): "#111111" | "#ffffff" {
  const lum = relativeLuminance(hex);
  const onWhite = 1.05 / (lum + 0.05);
  const onDark = (lum + 0.05) / (relativeLuminance("#111111") + 0.05);
  return onDark > onWhite ? "#111111" : "#ffffff";
}

export interface AccentPrimaryColors {
  /** `--primary` / `--ring`. */
  readonly primary: string;
  /** `--primary-foreground`. */
  readonly foreground: string;
}

/**
 * The accent's `--primary` and its text in light or dark mode: a preset's own
 * tuned pair, a custom `#RRGGBB` as is (with whichever text reads better).
 * The one source for `lookCss`, chat pages and widgets.
 */
export function accentPrimaryColors(
  accent: string,
  appearance: "light" | "dark",
): AccentPrimaryColors {
  const preset = workspaceAccentPreset(normalizeAccent(accent) ?? DEFAULT_ACCENT);
  if (preset) {
    if (appearance === "dark") return { primary: preset.darkPrimary, foreground: "#111111" };
    return {
      primary: preset.lightPrimary,
      foreground: preset.id === "graphite" ? "#ffffff" : contrastForegroundForHex(preset.hex),
    };
  }
  const hex = resolveAccentHex(accent);
  return { primary: hex, foreground: contrastForegroundForHex(hex) };
}

/**
 * An app widget's address with Work's look: `uno-theme=light|dark`, and
 * `uno-accent=#RRGGBB` when the person picked an accent (none for the default —
 * the widget keeps its own). Other query params and the hash stay as they are.
 * Never call it on a one-time port link (`…/enter?t=…`): theme the widget's own
 * address before the link is made, so the params travel inside `next`.
 */
export function appendUnoThemeParams(
  url: string,
  theme: "light" | "dark",
  accentHex: string | null,
): string {
  const RELATIVE_BASE = "http://uno.invalid";
  let parsed: URL;
  let relative = false;
  try {
    parsed = new URL(url);
  } catch {
    if (!url.startsWith("/") || url.startsWith("//")) return url;
    try {
      parsed = new URL(url, RELATIVE_BASE);
      relative = true;
    } catch {
      return url;
    }
  }
  parsed.searchParams.set("uno-theme", theme);
  const accent = accentHex === null ? null : normalizeHexColor(accentHex);
  if (accent) parsed.searchParams.set("uno-accent", accent);
  else parsed.searchParams.delete("uno-accent");
  return relative ? `${parsed.pathname}${parsed.search}${parsed.hash}` : parsed.toString();
}

// ── Look CSS ─────────────────────────────────────────────────────────────────

/** Sidebar row height (`--uno-row-h`): 2rem normal, 1.625rem compact. */
export const DEFAULT_ROW_H = "2rem";
export const COMPACT_ROW_H = "1.625rem";

const TEXT_PX: Readonly<Record<WorkspaceLook["text_size"], string>> = {
  s: "15px",
  m: "16px",
  l: "17.5px",
};

/**
 * The CSS for `<style id="uno-look">`: design-token overrides only (`--primary`,
 * `--ring`, `--primary-foreground`, `--sidebar`, `--uno-row-h`), plus the root
 * font size — nothing per component.
 */
export function lookCss(rawLook: WorkspaceLook): string {
  const look = normalizeWorkspaceLook(rawLook);
  const preset = workspaceAccentPreset(look.accent);
  const hex = preset ? null : resolveAccentHex(look.accent);
  const rules: string[] = [];

  const light = accentPrimaryColors(look.accent, "light");
  const dark = accentPrimaryColors(look.accent, "dark");
  rules.push(
    `:root{--primary:${light.primary};--ring:${light.primary};--primary-foreground:${light.foreground};}`,
    `:root.dark{--primary:${dark.primary};--ring:${dark.primary};--primary-foreground:${dark.foreground};}`,
  );

  if (look.sidebar === "tinted") {
    if (preset) {
      const chroma = Math.min(preset.chroma, 0.12);
      rules.push(
        `:root{--sidebar:oklch(0.97 ${round(chroma * 0.16)} ${preset.hue});}`,
        `:root.dark{--sidebar:oklch(0.2 ${round(chroma * 0.3)} ${preset.hue});}`,
      );
    } else if (hex) {
      rules.push(
        `:root{--sidebar:color-mix(in srgb, oklch(98.5% 0 0) 93%, ${hex});}`,
        `:root.dark{--sidebar:color-mix(in srgb, #141416 88%, ${hex});}`,
      );
    }
  }

  if (look.text_size !== "m") rules.push(`html{font-size:${TEXT_PX[look.text_size]};}`);

  if (look.density === "compact") {
    // One token: every sidebar row reads `h-[var(--uno-row-h,2rem)]`, so rows
    // scale together without per-class overrides.
    rules.push(`:root{--uno-row-h:${COMPACT_ROW_H};}`);
  }
  return rules.join("\n");
}

function round(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

// ── Block ids ────────────────────────────────────────────────────────────────

/**
 * Ids stay inside the service's id charset (`[A-Za-z0-9_.:-]`, 80 chars): each
 * part keeps `[A-Za-z0-9_-]` and writes any other UTF-8 byte as `.XX`.
 */
function encodeIdPart(raw: string): string {
  return Array.from(new TextEncoder().encode(raw), (byte) => {
    const ch = String.fromCodePoint(byte);
    return /[A-Za-z0-9_-]/.test(ch) ? ch : `.${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }).join("");
}

function decodeIdPart(raw: string): string | null {
  if (!raw || !/^(?:[A-Za-z0-9_-]|\.[0-9A-F]{2})+$/.test(raw)) return null;
  try {
    return decodeURIComponent(raw.replaceAll(/\.([0-9A-F]{2})/g, "%$1"));
  } catch {
    return null;
  }
}

/** `widget:<environment>:<app>` — an app's live widget from one computer. */
export function widgetBlockId(envId: string, appId: string): string {
  return `widget:${encodeIdPart(envId)}:${encodeIdPart(appId)}`;
}

export function parseWidgetBlockId(
  id: string,
): { readonly envId: string; readonly appId: string } | null {
  const parts = id.split(":");
  if (parts.length !== 3 || parts[0] !== "widget") return null;
  const envId = decodeIdPart(parts[1] ?? "");
  const appId = decodeIdPart(parts[2] ?? "");
  return envId && appId ? { envId, appId } : null;
}

/** `doc:<bot>:<doc>` — a bot's cloud doc pinned as a card or a shortcut. */
export function botDocBlockId(botId: string, docId: string): string {
  return `doc:${encodeIdPart(botId)}:${encodeIdPart(docId)}`;
}

/** Also reads the service's own `doc:<doc>` (a bot pin without the bot in the id). */
export function parseBotDocBlockId(
  id: string,
): { readonly botId: string | null; readonly docId: string } | null {
  const parts = id.split(":");
  if (parts[0] !== "doc") return null;
  if (parts.length === 2) {
    const docId = parts[1]?.trim();
    return docId ? { botId: null, docId } : null;
  }
  if (parts.length !== 3) return null;
  const botId = decodeIdPart(parts[1] ?? "");
  const docId = decodeIdPart(parts[2] ?? "");
  return botId && docId ? { botId, docId } : null;
}

/** The computer and app a widget block shows: its fields first, the id as a fallback. */
export function widgetRefOf(
  item: WorkspaceBlock,
): { readonly envId: string; readonly appId: string } | null {
  if (item.type !== "widget") return null;
  if (item.env_id && item.app_id) return { envId: item.env_id, appId: item.app_id };
  return parseWidgetBlockId(item.id);
}

/** The bot and doc a `bot-doc` block shows: its fields first, the id as a fallback. */
export function botDocRefOf(
  item: WorkspaceBlock,
): { readonly botId: string | null; readonly docId: string } | null {
  if (item.type !== "bot-doc") return null;
  if (item.doc_id) return { botId: item.bot_id ?? null, docId: item.doc_id };
  return parseBotDocBlockId(item.id);
}

export function isResizableWorkspaceBlock(item: Pick<WorkspaceBlock, "type">): boolean {
  return item.type === "widget" || item.type === "bot-doc";
}

/** Pixel height of a widget's or doc card's frame in the sidebar. */
export function sidebarWidgetHeight(size: WorkspaceBlockSize | undefined): number {
  return size === "s" ? 112 : size === "l" ? 300 : 196;
}

/** `places` keeps the way back to Home, Apps and Files: never removed or hidden in the sidebar. */
export function isPinnedWorkspaceBlock(
  item: Pick<WorkspaceBlock, "type">,
  surface: WorkspaceSurface,
): boolean {
  return surface === "sidebar" && item.type === "places";
}

// ── Normalization ────────────────────────────────────────────────────────────

/** Strict `https://` or an app path `/…` (never `//`, `http:`, `javascript:`). */
export function isSafeWorkspaceUrl(raw: string): boolean {
  const s = raw.trim();
  if (!s || s.length > 2048 || s.includes("\\")) return false;
  for (const ch of s) {
    const code = ch.codePointAt(0) ?? 0;
    if (code <= 0x20 || /\s/.test(ch)) return false;
  }
  if (s.startsWith("/")) return !s.startsWith("//");
  if (!/^https:\/\//i.test(s)) return false;
  try {
    return new URL(s).protocol === "https:";
  } catch {
    return false;
  }
}

function cleanBlockId(raw: string): string {
  return raw
    .trim()
    .replaceAll(/[^a-zA-Z0-9_.:-]+/g, "-")
    .replaceAll(/^-+|-+$/g, "")
    .slice(0, 80);
}

function shortField(raw: unknown, maxLen: number): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return trimmed ? trimmed.slice(0, maxLen) : undefined;
}

let generatedIds = 0;
function generateBlockId(): string {
  generatedIds += 1;
  return `wb_${Date.now().toString(36)}${generatedIds}`;
}

export function normalizeWorkspaceBlock(raw: unknown): WorkspaceBlock | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  const type = typeof rec["type"] === "string" ? rec["type"].trim() : "";
  if (!BLOCK_TYPES.has(type as WorkspaceBlockType)) return null;
  const blockType = type as WorkspaceBlockType;

  const label = shortField(rec["label"], 80);
  const botId = shortField(rec["bot_id"], 80);
  const docId = shortField(rec["doc_id"], 100);
  const envId = shortField(rec["env_id"], 80);
  const appId = shortField(rec["app_id"], 80);
  const rawSize = typeof rec["size"] === "string" ? rec["size"].trim() : "";
  const size = SIZES.has(rawSize) ? (rawSize as WorkspaceBlockSize) : undefined;

  let url: string | undefined;
  const rawUrl = typeof rec["url"] === "string" ? rec["url"].trim() : "";
  if (rawUrl) {
    if (isSafeWorkspaceUrl(rawUrl)) url = rawUrl;
    else if (blockType === "custom-view") return null;
  }

  let id = typeof rec["id"] === "string" ? cleanBlockId(rec["id"]) : "";
  if (!id) {
    if (blockType === "bot-doc" && docId) id = cleanBlockId(`doc:${docId}`);
    else if (blockType === "widget" && appId) id = cleanBlockId(`widget:${appId}`);
    else if (blockType !== "widget" && blockType !== "bot-doc" && blockType !== "custom-view")
      id = blockType;
  }

  return {
    id: id || generateBlockId(),
    type: blockType,
    ...(label ? { label } : {}),
    ...(rec["hidden"] === true ? { hidden: true } : {}),
    ...(size ? { size } : {}),
    ...(botId ? { bot_id: botId } : {}),
    ...(docId ? { doc_id: docId } : {}),
    ...(envId ? { env_id: envId } : {}),
    ...(appId ? { app_id: appId } : {}),
    ...(url ? { url } : {}),
  };
}

/** Valid blocks once each, in order, up to the 60-block safety cap. */
export function normalizeWorkspaceBlocks(raw: unknown): WorkspaceBlock[] {
  if (!Array.isArray(raw)) return [];
  const out: WorkspaceBlock[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (out.length >= MAX_WORKSPACE_BLOCKS) break;
    const normalized = normalizeWorkspaceBlock(item);
    if (!normalized || seen.has(normalized.id)) continue;
    seen.add(normalized.id);
    out.push(normalized);
  }
  return out;
}

export function normalizeWorkspaceLook(
  raw: unknown,
  fallback: WorkspaceLook = DEFAULT_WORKSPACE_LOOK,
): WorkspaceLook {
  if (!raw || typeof raw !== "object") return { ...fallback };
  const rec = raw as Record<string, unknown>;
  const textSize = rec["text_size"];
  const hasCustomCss = "custom_css" in rec;
  const customCss = hasCustomCss
    ? normalizeCustomCss(rec["custom_css"])
    : normalizeCustomCss(fallback.custom_css);
  return {
    accent: normalizeAccent(rec["accent"]) ?? fallback.accent,
    sidebar:
      rec["sidebar"] === "plain" || rec["sidebar"] === "tinted" ? rec["sidebar"] : fallback.sidebar,
    density:
      rec["density"] === "normal" || rec["density"] === "compact"
        ? rec["density"]
        : fallback.density,
    text_size:
      textSize === "s" || textSize === "m" || textSize === "l" ? textSize : fallback.text_size,
    ...(customCss ? { custom_css: customCss } : {}),
  };
}

function normalizeChangeMeta(raw: unknown): WorkspaceChangeMeta | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const rec = raw as Record<string, unknown>;
  const kind =
    typeof rec["kind"] === "string" && CHANGE_KINDS.has(rec["kind"]) ? rec["kind"] : null;
  const label = shortField(rec["label"], 80);
  const at = shortField(rec["at"], 64);
  if (!kind || !label || !at) return undefined;
  const summary = shortField(rec["summary"], 200);
  return {
    kind: kind as WorkspaceChangeMeta["kind"],
    label,
    ...(summary ? { summary } : {}),
    at,
  };
}

export function normalizeBotOrder(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (out.length >= MAX_BOT_ORDER) break;
    if (typeof item !== "string") continue;
    const id = item.trim();
    if (!id || id.length > 80 || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out.length > 0 ? out : undefined;
}

/** Anything from the service or the cache → a whole, valid settings object. */
export function normalizeWorkspaceUI(raw: unknown): WorkspaceUISettings {
  const base = createDefaultWorkspaceUI();
  if (!raw || typeof raw !== "object") return base;
  const rec = raw as Record<string, unknown>;
  const version =
    typeof rec["version"] === "number" && Number.isFinite(rec["version"]) && rec["version"] >= 1
      ? Math.floor(rec["version"])
      : 1;
  const preset = isWorkspacePreset(rec["preset"]) ? rec["preset"] : undefined;
  const changedBy = normalizeChangeMeta(rec["changed_by"]);
  const updatedAt = shortField(rec["updated_at"], 64) ?? base.updated_at;
  const pinnedItems = normalizePinnedItems(rec["pinned_items"], updatedAt);
  const botOrder = normalizeBotOrder(rec["bot_order"]);
  const sidebarCollapsed =
    typeof rec["sidebar_collapsed"] === "boolean" ? rec["sidebar_collapsed"] : undefined;
  const { sidebar, home } = withoutDefaultNeedsYou({
    sidebar: Array.isArray(rec["sidebar"])
      ? normalizeWorkspaceBlocks(rec["sidebar"])
      : base.sidebar,
    home: Array.isArray(rec["home"]) ? normalizeWorkspaceBlocks(rec["home"]) : base.home,
  });
  return {
    version,
    ...(preset ? { preset } : {}),
    sidebar,
    home,
    look: normalizeWorkspaceLook(rec["look"], base.look),
    ...(pinnedItems.length > 0 ? { pinned_items: pinnedItems } : {}),
    ...(botOrder ? { bot_order: botOrder } : {}),
    ...(sidebarCollapsed !== undefined ? { sidebar_collapsed: sidebarCollapsed } : {}),
    ...(changedBy ? { changed_by: changedBy } : {}),
    can_undo: rec["can_undo"] === true,
    updated_at: updatedAt,
  };
}

// ── List reducers (pure; return the same list when nothing changes) ─────────

/** Adds a block at `at` (end by default); an id already there or a full list — unchanged. */
export function addBlock(
  list: readonly WorkspaceBlock[],
  item: WorkspaceBlock,
  at?: number,
): readonly WorkspaceBlock[] {
  const normalized = normalizeWorkspaceBlock(item);
  if (!normalized || list.length >= MAX_WORKSPACE_BLOCKS) return list;
  if (list.some((existing) => existing.id === normalized.id)) return list;
  const next = [...list];
  const index = at === undefined ? next.length : Math.max(0, Math.min(next.length, Math.floor(at)));
  next.splice(index, 0, normalized);
  return next;
}

export function removeBlock(
  list: readonly WorkspaceBlock[],
  id: string,
  surface: WorkspaceSurface,
): readonly WorkspaceBlock[] {
  const target = list.find((item) => item.id === id);
  if (!target || isPinnedWorkspaceBlock(target, surface)) return list;
  return list.filter((item) => item.id !== id);
}

/** Moves a block to another block's place (by id) or to an index. */
export function moveBlock(
  list: readonly WorkspaceBlock[],
  id: string,
  to: string | number,
): readonly WorkspaceBlock[] {
  const from = list.findIndex((item) => item.id === id);
  if (from === -1) return list;
  const target =
    typeof to === "number"
      ? Math.max(0, Math.min(list.length - 1, Math.floor(to)))
      : list.findIndex((item) => item.id === to);
  if (target === -1 || target === from) return list;
  const next = [...list];
  const [moved] = next.splice(from, 1);
  next.splice(target, 0, moved!);
  return next;
}

export function setBlockHidden(
  list: readonly WorkspaceBlock[],
  id: string,
  hidden: boolean,
  surface: WorkspaceSurface,
): readonly WorkspaceBlock[] {
  const target = list.find((item) => item.id === id);
  if (!target || Boolean(target.hidden) === hidden) return list;
  if (hidden && isPinnedWorkspaceBlock(target, surface)) return list;
  return list.map((item) => {
    if (item.id !== id) return item;
    if (hidden) return { ...item, hidden: true };
    const { hidden: _hidden, ...shown } = item;
    return shown;
  });
}

export function resizeBlock(
  list: readonly WorkspaceBlock[],
  id: string,
  size: WorkspaceBlockSize,
): readonly WorkspaceBlock[] {
  const target = list.find((item) => item.id === id);
  if (!target || !isResizableWorkspaceBlock(target) || target.size === size) return list;
  return list.map((item) => (item.id === id ? { ...item, size } : item));
}

// ── Pinned items (`pinned_items`, the service's `pin_item` / `unpin_item_id`) ─

const PINNED_KINDS: ReadonlySet<string> = new Set(["file", "folder", "site", "doc", "app"]);

/** The fields that say what a pin opens (two pins with the same target are one pin). */
export type PinnedItemTarget = Pick<
  PinnedItem,
  "kind" | "path" | "url" | "bot_id" | "doc_id" | "app_id"
>;

function hasControlChar(s: string): boolean {
  for (const ch of s) {
    const code = ch.codePointAt(0) ?? 0;
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/** A pinned site's or app's address: `https://`, `http://` or an app path `/…` (never `//`). */
export function isSafePinnedUrl(raw: string): boolean {
  const s = String(raw || "").trim();
  if (!s || s.length > 2048 || s.includes("\\") || hasControlChar(s) || /\s/.test(s)) return false;
  if (s.startsWith("/")) return !s.startsWith("//");
  if (!/^https?:\/\//i.test(s)) return false;
  try {
    const protocol = new URL(s).protocol;
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
}

/** A pinned file's or folder's path: no control characters, at most 500 chars. */
function cleanPinnedPath(raw: unknown): string | undefined {
  if (typeof raw !== "string" || hasControlChar(raw)) return undefined;
  const s = raw.trim();
  return s && s.length <= 500 ? s : undefined;
}

const trimFolderPath = (path: string): string =>
  path.length > 1 ? path.replace(/\/+$/, "") : path;

/** `file:<path>`, `folder:<path>`, `site:<url>`, `doc:[<bot>:]<doc>`, `app:<app or url>`. */
export function pinnedItemTargetKey(item: PinnedItemTarget): string {
  if (item.kind === "folder") return `folder:${trimFolderPath(item.path || "")}`;
  if (item.kind === "file") return `file:${item.path || ""}`;
  if (item.kind === "site") return `site:${item.url || ""}`;
  if (item.kind === "doc") return `doc:${item.bot_id ? `${item.bot_id}:` : ""}${item.doc_id || ""}`;
  return `app:${item.app_id || item.url || ""}`;
}

/** Like the service's `clampText`: cut with an ellipsis. */
function clampLabel(text: string, max: number): string {
  const s = text.trim();
  return s.length <= max ? s : `${s.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

function clampField(raw: unknown, max: number): string | undefined {
  return typeof raw === "string" && raw.trim() ? clampLabel(raw, max) : undefined;
}

/** A label from the target: the path's last segment, the host and path, or the id. */
export function derivePinnedLabel(
  kind: PinnedItemKind,
  fields: {
    readonly path?: string | undefined;
    readonly url?: string | undefined;
    readonly doc_id?: string | undefined;
    readonly app_id?: string | undefined;
  },
): string {
  if (fields.path) {
    const segments = fields.path.split("/").filter(Boolean);
    return segments.at(-1) || fields.path;
  }
  if (fields.url) {
    if (/^https?:\/\//i.test(fields.url)) {
      try {
        const u = new URL(fields.url);
        return u.pathname && u.pathname !== "/" ? `${u.hostname}${u.pathname}` : u.hostname;
      } catch {
        // falls through to the raw url
      }
    }
    return fields.url;
  }
  return fields.doc_id || fields.app_id || kind;
}

let generatedPinIds = 0;
function generatePinId(): string {
  generatedPinIds += 1;
  const rand = Math.random().toString(36).slice(2, 8);
  return `pin_${Date.now().toString(36)}${generatedPinIds}${rand}`;
}

/** One pin from anywhere → a valid pin, or null (unknown kind, no target, unsafe url or path). */
export function normalizePinnedItem(
  raw: unknown,
  now = new Date().toISOString(),
): PinnedItem | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  const rawKind = typeof rec["kind"] === "string" ? rec["kind"].trim() : "";
  if (!PINNED_KINDS.has(rawKind)) return null;
  const kind = rawKind as PinnedItemKind;

  const rawPathValue = rec["path"];
  const rawPath = rawPathValue !== undefined ? cleanPinnedPath(rawPathValue) : undefined;
  if (
    rawPathValue !== undefined &&
    rawPathValue !== null &&
    String(rawPathValue) !== "" &&
    !rawPath
  ) {
    return null;
  }

  let url: string | undefined;
  const rawUrl = rec["url"];
  if (rawUrl !== undefined && rawUrl !== null && String(rawUrl).trim() !== "") {
    const candidate = typeof rawUrl === "string" ? rawUrl.trim() : "";
    if (!isSafePinnedUrl(candidate)) return null;
    url = candidate;
  }

  const botId = clampField(rec["bot_id"], 80);
  const docId = clampField(rec["doc_id"], 100);
  const appId = clampField(rec["app_id"], 80);
  const envId = clampField(rec["env_id"], 80);
  const subtitle = clampField(rec["subtitle"], 140);
  const pinnedBy =
    rec["pinned_by"] === "user" || rec["pinned_by"] === "bot" ? rec["pinned_by"] : undefined;
  const createdAt = clampField(rec["created_at"], 64) ?? now;

  if ((kind === "file" || kind === "folder") && !rawPath) return null;
  if (kind === "site" && !url) return null;
  if (kind === "doc" && !docId) return null;
  if (kind === "app" && !appId && !url) return null;

  const path = kind === "folder" && rawPath ? trimFolderPath(rawPath) : rawPath;
  const label =
    clampField(rec["label"], 80) ??
    clampLabel(derivePinnedLabel(kind, { path, url, doc_id: docId, app_id: appId }), 80);
  const id = (typeof rec["id"] === "string" ? cleanBlockId(rec["id"]) : "") || generatePinId();
  const onComputer = kind === "file" || kind === "folder";

  return {
    id,
    kind,
    label,
    created_at: createdAt,
    ...(subtitle ? { subtitle } : {}),
    ...(onComputer && path ? { path } : {}),
    ...((kind === "site" || kind === "app") && url ? { url } : {}),
    ...(kind === "doc" && botId ? { bot_id: botId } : {}),
    ...(kind === "doc" && docId ? { doc_id: docId } : {}),
    ...(kind === "app" && appId ? { app_id: appId } : {}),
    ...((onComputer || kind === "app") && envId ? { env_id: envId } : {}),
    ...(pinnedBy ? { pinned_by: pinnedBy } : {}),
  };
}

/** Valid pins once each (by id and by target), in order, up to 50. */
export function normalizePinnedItems(raw: unknown, now = new Date().toISOString()): PinnedItem[] {
  if (!Array.isArray(raw)) return [];
  const out: PinnedItem[] = [];
  const seenIds = new Set<string>();
  const seenTargets = new Set<string>();
  for (const entry of raw) {
    if (out.length >= MAX_PINNED_ITEMS) break;
    const item = normalizePinnedItem(entry, now);
    if (!item) continue;
    const target = pinnedItemTargetKey(item);
    if (seenIds.has(item.id) || seenTargets.has(target)) continue;
    seenIds.add(item.id);
    seenTargets.add(target);
    out.push(item);
  }
  return out;
}

/** The pin for this target (path, url, doc or app), if there is one. */
export function findPinnedItem(
  items: readonly PinnedItem[] | undefined,
  target: PinnedItemTarget,
): PinnedItem | undefined {
  if (!items || items.length === 0) return undefined;
  const key = pinnedItemTargetKey({
    kind: target.kind,
    ...(target.path ? { path: target.path.trim() } : {}),
    ...(target.url ? { url: target.url.trim() } : {}),
    ...(target.bot_id ? { bot_id: target.bot_id.trim() } : {}),
    ...(target.doc_id ? { doc_id: target.doc_id.trim() } : {}),
    ...(target.app_id ? { app_id: target.app_id.trim() } : {}),
  });
  return items.find((item) => pinnedItemTargetKey(item) === key);
}

/** Pins in the order of `ids`; pins not listed keep their order at the end. */
export function reorderPinned(
  items: readonly PinnedItem[],
  ids: readonly string[],
): readonly PinnedItem[] {
  const byId = new Map(items.map((item) => [item.id, item]));
  const listed: PinnedItem[] = [];
  for (const id of ids) {
    const item = byId.get(id);
    if (item && !listed.includes(item)) listed.push(item);
  }
  const rest = items.filter((item) => !listed.includes(item));
  const next = [...listed, ...rest];
  return next.every((item, index) => item === items[index]) ? items : next;
}

/**
 * Makes the sidebar's "Pinned" block visible: unhides it, or adds it right
 * after `places` (else before `threads`, else at the end). Same list when it already shows.
 */
export function ensurePinnedSidebarBlock(
  sidebar: readonly WorkspaceBlock[],
): readonly WorkspaceBlock[] {
  const existing = sidebar.findIndex((item) => item.type === "pinned" || item.id === "pinned");
  if (existing !== -1) {
    if (!sidebar[existing]!.hidden) return sidebar;
    return sidebar.map((item, index) => {
      if (index !== existing) return item;
      const { hidden: _hidden, ...shown } = item;
      return shown;
    });
  }
  if (sidebar.length >= MAX_WORKSPACE_BLOCKS) return sidebar;
  const placesIdx = sidebar.findIndex((item) => item.type === "places");
  const threadsIdx = sidebar.findIndex((item) => item.type === "threads");
  const at = placesIdx !== -1 ? placesIdx + 1 : threadsIdx !== -1 ? threadsIdx : sidebar.length;
  const next = [...sidebar];
  next.splice(at, 0, { id: "pinned", type: "pinned", label: "Pinned" });
  return next;
}

/**
 * Makes the sidebar's "Threads" block visible: unhides it, or appends it at
 * the end. Same list when it is already present and visible.
 */
export function ensureThreadsSidebarBlock(
  sidebar: readonly WorkspaceBlock[],
): readonly WorkspaceBlock[] {
  const existing = sidebar.findIndex((item) => item.type === "threads" || item.id === "threads");
  if (existing !== -1) {
    if (!sidebar[existing]!.hidden) return sidebar;
    return sidebar.map((item, index) => {
      if (index !== existing) return item;
      const { hidden: _hidden, ...shown } = item;
      return shown;
    });
  }
  if (sidebar.length >= MAX_WORKSPACE_BLOCKS) return sidebar;
  return [...sidebar, { id: "threads", type: "threads", label: "Threads" }];
}

/** `pin_item`: upsert by explicit id or by target; null when the pin is invalid or the list is full. */
function upsertPinnedItem(
  items: readonly PinnedItem[],
  op: WorkspacePinItemOp,
  now: string,
): { readonly items: readonly PinnedItem[]; readonly change: string } | null {
  const item = normalizePinnedItem(op, now);
  if (!item) return null;
  const target = pinnedItemTargetKey(item);
  const hasExplicitId = typeof op.id === "string" && cleanBlockId(op.id) !== "";
  const existing = items.findIndex(
    (pin) => (hasExplicitId && pin.id === item.id) || pinnedItemTargetKey(pin) === target,
  );
  if (existing !== -1) {
    const prev = items[existing]!;
    const merged: PinnedItem = {
      ...item,
      id: hasExplicitId ? item.id : prev.id,
      created_at:
        typeof op.created_at === "string" && op.created_at.trim()
          ? item.created_at
          : prev.created_at,
    };
    return {
      items: items.map((pin, index) => (index === existing ? merged : pin)),
      change: `Updated pinned "${merged.label}"`,
    };
  }
  if (items.length >= MAX_PINNED_ITEMS) return null;
  return { items: [...items, item], change: `Pinned "${item.label}"` };
}

// ── Patch (the service's PATCH rules, for the demo and optimistic updates) ───

export interface ApplyWorkspaceUIPatchResult {
  readonly ui: WorkspaceUISettings;
  readonly mutated: boolean;
  readonly changes: readonly string[];
  readonly summary: string;
}

function core(
  ui: Pick<
    WorkspaceUISettings,
    "preset" | "sidebar" | "home" | "look" | "pinned_items" | "bot_order" | "sidebar_collapsed"
  >,
): string {
  return JSON.stringify({
    preset: ui.preset ?? null,
    sidebar: ui.sidebar,
    home: ui.home,
    look: ui.look,
    pinned_items: ui.pinned_items ?? [],
    bot_order: ui.bot_order ?? [],
    sidebar_collapsed: ui.sidebar_collapsed ?? null,
  });
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function compactChanges(raw: readonly string[]): string[] {
  const unique = [...new Set(raw.map((line) => line.slice(0, 120)).filter(Boolean))];
  return unique.length <= 4 ? unique : [...unique.slice(0, 3), `+${unique.length - 3} more`];
}

/**
 * Applies a `PATCH /v1/workspace/ui` body like the service does: a preset
 * replaces the layout and look, explicit lists and look fields win over it,
 * an edited layout drops the preset name, the version grows only on a change.
 * Invalid values are ignored (the store never sends them).
 */
export function applyWorkspaceUIPatch(
  current: WorkspaceUISettings,
  patch: WorkspaceUIPatch,
  now = new Date().toISOString(),
): ApplyWorkspaceUIPatchResult {
  const base = normalizeWorkspaceUI(current);
  let preset = base.preset;
  let sidebar = base.sidebar;
  let home = base.home;
  let look = base.look;
  let pinned: readonly PinnedItem[] = base.pinned_items ?? [];
  let botOrder: readonly string[] | undefined = base.bot_order;
  let sidebarCollapsed: boolean | undefined = base.sidebar_collapsed;
  const changes: string[] = [];
  let customEdit = false;

  if (patch.preset !== undefined && isWorkspacePreset(patch.preset)) {
    const tpl = workspacePresetTemplate(patch.preset);
    preset = patch.preset;
    sidebar = tpl.sidebar;
    home = tpl.home;
    look = tpl.look;
    changes.push(`Applied ${patch.preset} preset`);
  }
  if (patch.sidebar !== undefined) {
    const next = normalizeWorkspaceBlocks(patch.sidebar);
    if (!same(next, sidebar)) {
      sidebar = next;
      customEdit = true;
      changes.push(`Updated sidebar (${next.length} blocks)`);
    }
  }
  if (patch.home !== undefined) {
    const next = normalizeWorkspaceBlocks(patch.home);
    if (!same(next, home)) {
      home = next;
      customEdit = true;
      changes.push(`Updated Home (${next.length} blocks)`);
    }
  }
  if (patch.look !== undefined) {
    const next = normalizeWorkspaceLook({ ...look, ...patch.look }, look);
    if (next.accent !== look.accent) changes.push(`Accent → ${next.accent}`);
    if (next.sidebar !== look.sidebar) changes.push(`Sidebar surface → ${next.sidebar}`);
    if (next.density !== look.density) changes.push(`Density → ${next.density}`);
    if (next.text_size !== look.text_size) changes.push(`Text size → ${next.text_size}`);
    look = next;
  }
  if (patch.pinned_items !== undefined && Array.isArray(patch.pinned_items)) {
    const next = normalizePinnedItems(patch.pinned_items, now);
    if (!same(next, pinned)) {
      pinned = next;
      changes.push(`Updated Pinned (${next.length} items)`);
    }
  }
  if (patch.pin_item && typeof patch.pin_item === "object") {
    const upserted = upsertPinnedItem(pinned, patch.pin_item, now);
    if (upserted) {
      pinned = upserted.items;
      changes.push(upserted.change);
      const nextSidebar = ensurePinnedSidebarBlock(sidebar);
      if (nextSidebar !== sidebar) {
        const wasHidden = sidebar.some((item) => item.type === "pinned" || item.id === "pinned");
        changes.push(wasHidden ? "Showed Pinned in sidebar" : "Added Pinned to sidebar");
        sidebar = nextSidebar;
      }
    }
  }
  if (typeof patch.unpin_item_id === "string" && patch.unpin_item_id.trim()) {
    const targetId = patch.unpin_item_id.trim();
    const removed = pinned.find((item) => item.id === targetId);
    if (removed) {
      pinned = pinned.filter((item) => item !== removed);
      changes.push(`Unpinned "${removed.label}"`);
    }
  }
  if (patch.bot_order !== undefined && Array.isArray(patch.bot_order)) {
    const next = normalizeBotOrder(patch.bot_order);
    if (!same(next ?? [], botOrder ?? [])) {
      botOrder = next;
      changes.push("Reordered bots");
    }
  }
  if (typeof patch.sidebar_collapsed === "boolean" && patch.sidebar_collapsed !== sidebarCollapsed) {
    sidebarCollapsed = patch.sidebar_collapsed;
    changes.push(sidebarCollapsed ? "Collapsed sidebar" : "Expanded sidebar");
  }

  if (patch.preset === undefined && (!same(sidebar, base.sidebar) || !same(home, base.home))) {
    preset = undefined;
  }
  const candidate = {
    ...(preset ? { preset } : {}),
    sidebar,
    home,
    look,
    ...(pinned.length > 0 ? { pinned_items: pinned } : {}),
    ...(botOrder && botOrder.length > 0 ? { bot_order: botOrder } : {}),
    ...(sidebarCollapsed !== undefined ? { sidebar_collapsed: sidebarCollapsed } : {}),
  };
  if (core(base) === core(candidate)) {
    return { ui: base, mutated: false, changes: [], summary: "No workspace changes" };
  }

  const finalChanges = compactChanges(changes.length > 0 ? changes : ["Updated workspace layout"]);
  const summary =
    shortField(patch.summary, 180) ??
    (finalChanges.slice(0, 2).join("; ").slice(0, 180) || "Updated workspace UI");
  const meta = patch.changed_by;
  const kind: WorkspaceChangeMeta["kind"] =
    meta?.kind && CHANGE_KINDS.has(meta.kind)
      ? meta.kind
      : patch.preset && !customEdit
        ? "preset"
        : "user";
  const label =
    shortField(meta?.label, 80) ?? (kind === "preset" && preset ? `Preset: ${preset}` : "You");

  return {
    ui: {
      version: base.version + 1,
      ...candidate,
      changed_by: {
        kind,
        label,
        summary: shortField(meta?.summary, 200) ?? summary,
        at: shortField(meta?.at, 64) ?? now,
      },
      can_undo: true,
      updated_at: now,
    },
    mutated: true,
    changes: finalChanges,
    summary,
  };
}

/** A previous snapshot brought back as a new version (the service's undo). */
export function restoreWorkspaceUI(
  current: WorkspaceUISettings,
  previous: WorkspaceUISettings,
  options: { readonly canUndo: boolean; readonly label?: string; readonly now?: string },
): WorkspaceUISettings {
  const now = options.now ?? new Date().toISOString();
  return {
    version: current.version + 1,
    ...(previous.preset ? { preset: previous.preset } : {}),
    sidebar: previous.sidebar.map((item) => ({ ...item })),
    home: previous.home.map((item) => ({ ...item })),
    look: { ...previous.look },
    ...(previous.pinned_items && previous.pinned_items.length > 0
      ? { pinned_items: previous.pinned_items.map((item) => ({ ...item })) }
      : {}),
    ...(previous.bot_order && previous.bot_order.length > 0
      ? { bot_order: [...previous.bot_order] }
      : {}),
    ...(previous.sidebar_collapsed !== undefined
      ? { sidebar_collapsed: previous.sidebar_collapsed }
      : {}),
    changed_by: {
      kind: "undo",
      label: options.label ?? "You",
      summary: "Reverted last workspace change",
      at: now,
    },
    can_undo: options.canUndo,
    updated_at: now,
  };
}
