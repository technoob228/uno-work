/**
 * A page in the chat: the agent's HTML, shown in the thread in a sandboxed
 * frame. Taken from upstream T3 Code as it is (the frame's bridge, the theme,
 * the guide the agent reads); only the names of our palette and the words
 * "Uno Work" differ. The server side is `apps/server/src/htmlRender/`.
 */
import {
  UNO_DARK_THEME_COLORS,
  UNO_LIGHT_THEME_COLORS,
  type ThemeAppearance,
  type ThemeColors,
} from "./themePalettes.ts";
import { EVENT_CODE_SHORTCUT_KEYS } from "./keybindings.ts";

export const HTML_RENDER_TOOL_NAME = "html_render";
export const HTML_RENDER_MIN_HEIGHT = 80;
export const HTML_RENDER_MAX_HEIGHT = 2000;
// A client fits the frame to the live page up to this height. It only stops a
// page that grows with its frame, since vh units are rejected at publish.
export const HTML_RENDER_MAX_FIT_HEIGHT = 20_000;
export const HTML_RENDER_MAX_TITLE_LENGTH = 200;

export interface HtmlRenderReference {
  readonly attachmentId: string;
  /** Where the page lives on its computer: the app reads it over the socket, like any file. */
  readonly path: string;
  readonly title: string;
  readonly height: number;
  readonly heights?: ReadonlyArray<readonly [width: number, height: number]>;
  /**
   * "card": drawn by Uno itself from `show_card` (our renderer, no agent
   * script), so a press answers the agent at once. Set only by the daemon's
   * show_card publish; any other page (the agent's own HTML, pages from
   * before 05.11, pages carried to another computer) has none, and what it
   * sends waits in the person's message box for their Enter.
   */
  readonly source?: HtmlRenderSource;
  /**
   * A card only (T52): whether it waits for the person's answer — a choice, a
   * quiz, a report with buttons. false: a report to look at. Absent: a card
   * from before 0.0.192, never listed in "Waiting for you".
   */
  readonly waitsForAnswer?: boolean;
  /** A card only: the page (attachment id) of an earlier card this one replaces. */
  readonly replaces?: string;
}

export type HtmlRenderSource = "card";

export const HTML_RENDER_MEASURE_WIDTHS = [320, 375, 430, 520, 640, 728, 860, 1000, 1144] as const;

export const HTML_RENDER_COLUMN_WIDTH = 728;

const MAX_MEASURED_HEIGHTS = 24;

function readMeasuredHeights(value: unknown) {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_MEASURED_HEIGHTS) {
    return undefined;
  }
  const heights = value.flatMap((entry) =>
    Array.isArray(entry) &&
    entry.length === 2 &&
    Number.isInteger(entry[0]) &&
    entry[0] >= 1 &&
    entry[0] <= 10_000 &&
    typeof entry[1] === "number" &&
    Number.isFinite(entry[1])
      ? [[entry[0] as number, clampHtmlRenderHeight(entry[1])] as const]
      : [],
  );
  return heights.length === value.length
    ? [...heights].toSorted((left, right) => left[0] - right[0])
    : undefined;
}

export function readHtmlRenderReference(value: unknown): HtmlRenderReference | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { attachmentId, path, title, height, heights, source, waitsForAnswer, replaces } =
    value as Record<string, unknown>;
  if (
    typeof attachmentId !== "string" ||
    attachmentId.length === 0 ||
    attachmentId.length > 256 ||
    typeof path !== "string" ||
    !path.endsWith(`${attachmentId}.html`) ||
    typeof title !== "string" ||
    typeof height !== "number" ||
    !Number.isFinite(height)
  ) {
    return undefined;
  }
  const measured = readMeasuredHeights(heights);
  return {
    attachmentId,
    path,
    title: title.trim().slice(0, HTML_RENDER_MAX_TITLE_LENGTH) || "HTML",
    height: clampHtmlRenderHeight(height),
    ...(measured === undefined ? {} : { heights: measured }),
    ...(source === "card" ? { source: "card" as const } : {}),
    ...(source === "card" && typeof waitsForAnswer === "boolean" ? { waitsForAnswer } : {}),
    ...(source === "card" &&
    typeof replaces === "string" &&
    replaces.length > 0 &&
    replaces.length <= 256
      ? { replaces }
      : {}),
  };
}

export function htmlRenderReferencesEqual(left: HtmlRenderReference, right: HtmlRenderReference) {
  return (
    left.attachmentId === right.attachmentId &&
    left.path === right.path &&
    left.title === right.title &&
    left.height === right.height &&
    left.source === right.source &&
    left.waitsForAnswer === right.waitsForAnswer &&
    left.replaces === right.replaces &&
    (left.heights ?? []).length === (right.heights ?? []).length &&
    (left.heights ?? []).every(
      ([width, height], index) =>
        right.heights?.[index]?.[0] === width && right.heights[index][1] === height,
    )
  );
}

// Use the taller neighboring measurement because breakpoints can select either height.
function measuredHeight(heights: NonNullable<HtmlRenderReference["heights"]>, width: number) {
  const above = heights.findIndex(([measuredWidth]) => measuredWidth >= width);
  const high = above === -1 ? heights.length - 1 : above;
  const low = heights[high]![0] === width ? high : Math.max(0, high - 1);
  return Math.max(heights[low]![1], heights[high]![1]);
}

/**
 * A page even a few pixels taller than its frame scrolls inside it and takes
 * the reader's scroll, so the frame fits the page. A client that measured the
 * live page passes `contentHeight`, which wins over the agent's height: client
 * fonts often wrap the page taller than the server or agent measured it.
 */
export function htmlRenderFrameHeight(
  reference: HtmlRenderReference,
  width: number,
  contentHeight?: number,
) {
  if (contentHeight !== undefined) {
    return Math.min(
      HTML_RENDER_MAX_FIT_HEIGHT,
      Math.max(HTML_RENDER_MIN_HEIGHT, Math.ceil(contentHeight)),
    );
  }
  const heights = reference.heights;
  if (heights === undefined || heights.length === 0) {
    return clampHtmlRenderHeight(reference.height);
  }
  const cap =
    measuredHeight(heights, HTML_RENDER_COLUMN_WIDTH) > reference.height
      ? reference.height
      : HTML_RENDER_MAX_HEIGHT;
  return clampHtmlRenderHeight(Math.min(cap, measuredHeight(heights, width)));
}

export function htmlRenderFileName(title: string) {
  const name = title
    .replace(/[\\/:*?"<>|\p{Cc}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120)
    .trim();
  return `${name || "Page"}.html`;
}

export function clampHtmlRenderHeight(height: number): number {
  return Math.min(HTML_RENDER_MAX_HEIGHT, Math.max(HTML_RENDER_MIN_HEIGHT, Math.round(height)));
}

export interface HtmlRenderFonts {
  readonly sans: string;
  readonly mono: string;
}

export const HTML_RENDER_DEFAULT_FONTS: HtmlRenderFonts = {
  sans: '-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
  // Concrete names only: some engines alias `ui-monospace` to the proportional UI font.
  mono: '"SF Mono", "SFMono-Regular", Menlo, Consolas, "Liberation Mono", monospace',
};

/** Arial-metric substitutes keep measured wrapping close to client system fonts. */
export const HTML_RENDER_MEASURE_FONTS: HtmlRenderFonts = {
  sans: '"Liberation Sans", Arimo, Arial, Helvetica, sans-serif',
  mono: '"Liberation Mono", Cousine, Menlo, Consolas, monospace',
};

export interface HtmlRenderTheme {
  readonly appearance: ThemeAppearance;
  readonly variables: Readonly<Record<string, string>>;
}

const FIXED_COLORS = {
  light: {
    success: "#10b981",
    successForeground: "#047857",
    info: "#3b82f6",
    infoForeground: "#1d4ed8",
    chart: ["#0d9488", "#d97706", "#9333ea", "#e11d48", "#65a30d"],
  },
  dark: {
    success: "#10b981",
    successForeground: "#34d399",
    info: "#3b82f6",
    infoForeground: "#60a5fa",
    chart: ["#2dd4bf", "#fbbf24", "#c084fc", "#fb7185", "#a3e635"],
  },
} as const;

/** Uses app tokens, except --accent is the brand color rather than a neutral hover surface. */
export function htmlRenderTheme(
  colors: ThemeColors,
  appearance: ThemeAppearance,
  fonts: HtmlRenderFonts = HTML_RENDER_DEFAULT_FONTS,
): HtmlRenderTheme {
  const fixed = FIXED_COLORS[appearance];
  return {
    appearance,
    variables: {
      "--background": colors.canvas,
      "--foreground": colors.text,
      "--muted": colors.muted,
      "--muted-foreground": colors.mutedForeground,
      "--card": colors.surface,
      "--card-foreground": colors.text,
      "--popover": colors.surfaceOverlay,
      "--popover-foreground": colors.text,
      "--secondary": colors.secondary,
      "--secondary-foreground": colors.secondaryForeground,
      "--border": colors.border,
      "--input": colors.input,
      "--ring": colors.focus,
      "--primary": colors.messageAction,
      "--primary-foreground": colors.messageActionForeground,
      "--accent": colors.accent,
      "--accent-foreground": colors.accentForeground,
      "--accent-surface": colors.accentSurface,
      "--accent-surface-foreground": colors.accentSurfaceForeground,
      "--destructive": colors.error,
      "--destructive-foreground": colors.errorForeground,
      "--destructive-surface": colors.errorSurface,
      "--warning": colors.warning,
      "--warning-foreground": colors.warningForeground,
      "--warning-surface": colors.warningSurface,
      "--success": fixed.success,
      "--success-foreground": fixed.successForeground,
      "--info": fixed.info,
      "--info-foreground": fixed.infoForeground,
      "--code-background": colors.codeBackground,
      "--code-foreground": colors.codeForeground,
      "--chart-1": colors.accent,
      ...Object.fromEntries(fixed.chart.map((color, index) => [`--chart-${index + 2}`, color])),
      "--radius": "0.625rem",
      "--font-sans": fonts.sans,
      "--font-mono": fonts.mono,
    },
  };
}

export const HTML_RENDER_THEME_GUIDE = [
  "Use theme CSS variables on :root, not fixed colors:",
  "--background, --foreground, --muted, --card, --popover, --secondary, --border, --ring, --primary, --accent, --destructive, --warning, --success, --info, --code-background",
  "(most have a matching -foreground; accent, destructive, and warning also have -surface),",
  "--chart-1 to --chart-6, --radius, --font-sans, --font-mono.",
  "Text and chart labels: --foreground, or --muted-foreground for quiet text.",
  "--muted, --card, --secondary are surfaces: a text in those colors can't be read.",
  "The base sheet sets background, text, and font.",
].join(" ");

export const HTML_RENDER_LAYOUT_GUIDE = [
  `Frame width is reply width (${HTML_RENDER_COLUMN_WIDTH}px desktop, about 360px phones), on the thread background.`,
  "Leave html, body, and the outer element with no background color, no outer card, border, banner title, or side padding. This wins over any rule that sets a page background.",
  "Uno Work adds an overridable 8px html gutter for selection rings and shadows. Use fluid widths within it.",
  "A box that needs its own background gets 16px padding and var(--radius) corners. Give charts fixed pixel heights.",
  "Let content set the height. Do not use vh units or height:100% on html or body. Both are rejected or loop.",
].join(" ");

const HOST_CONTEXT_CHANGED_METHOD = "ui/notifications/host-context-changed";
const OPEN_LINK_METHOD = "ui/open-link";
export const HTML_RENDER_SIZE_CHANGED_METHOD = "ui/notifications/size-changed";
// Custom bridge forwards app shortcuts because focused frames otherwise capture them.
const SHORTCUTS_METHOD = "t3/notifications/shortcuts";
const KEY_DOWN_METHOD = "t3/notifications/keydown";
const OPEN_IMAGE_METHOD = "t3/notifications/open-image";
const PRESSED_METHOD = "uno/notifications/pressed";
const FOCUS_METHOD = "uno/notifications/focus";

export function readHtmlRenderContentHeight(data: unknown): number | undefined {
  if (typeof data !== "object" || data === null) return undefined;
  const { jsonrpc, method, params } = data as Record<string, unknown>;
  if (jsonrpc !== "2.0" || method !== HTML_RENDER_SIZE_CHANGED_METHOD) return undefined;
  const height =
    typeof params === "object" && params !== null
      ? (params as { height?: unknown }).height
      : undefined;
  return typeof height === "number" && Number.isFinite(height) && height > 0 ? height : undefined;
}

/**
 * Asked when the focus came into the page. A press is told before the answer,
 * so an answer alone means that the page took the focus by itself.
 */
export const HTML_RENDER_FOCUS_QUESTION = { jsonrpc: "2.0", method: FOCUS_METHOD } as const;

/** `pressed`: the person has just pressed in the page. `answered`: all it had to say is said. */
export function readHtmlRenderFocus(data: unknown): "pressed" | "answered" | undefined {
  if (typeof data !== "object" || data === null) return undefined;
  const { jsonrpc, method } = data as Record<string, unknown>;
  if (jsonrpc !== "2.0") return undefined;
  if (method === PRESSED_METHOD) return "pressed";
  return method === FOCUS_METHOD ? "answered" : undefined;
}

export function readHtmlRenderLinkRequest(data: unknown):
  | {
      readonly id: string | number;
      readonly url: string;
      readonly metaKey: boolean;
      readonly ctrlKey: boolean;
    }
  | undefined {
  if (typeof data !== "object" || data === null) return undefined;
  const { jsonrpc, id, method, params } = data as Record<string, unknown>;
  if (jsonrpc !== "2.0" || method !== OPEN_LINK_METHOD) return undefined;
  if (typeof id !== "string" && typeof id !== "number") return undefined;
  if (typeof params !== "object" || params === null) return undefined;
  const { url, metaKey, ctrlKey } = params as Record<string, unknown>;
  return typeof url === "string" && /^https?:\/\//i.test(url)
    ? { id, url, metaKey: metaKey === true, ctrlKey: ctrlKey === true }
    : undefined;
}

/** Published local images arrive as `data:image/` URLs. */
export function readHtmlRenderImageRequest(
  data: unknown,
): { readonly src: string; readonly name: string } | undefined {
  if (typeof data !== "object" || data === null) return undefined;
  const { jsonrpc, method, params } = data as Record<string, unknown>;
  if (jsonrpc !== "2.0" || method !== OPEN_IMAGE_METHOD) return undefined;
  if (typeof params !== "object" || params === null) return undefined;
  const { src, name } = params as Record<string, unknown>;
  if (typeof src !== "string" || !/^(?:https?:\/\/|data:image\/)/i.test(src)) return undefined;
  const label = typeof name === "string" ? name.trim().slice(0, HTML_RENDER_MAX_TITLE_LENGTH) : "";
  return { src, name: label || "Image" };
}

export function readHtmlRenderKeyDown(data: unknown):
  | {
      readonly key: string;
      readonly code: string;
      readonly metaKey: boolean;
      readonly ctrlKey: boolean;
      readonly shiftKey: boolean;
      readonly altKey: boolean;
      readonly repeat: boolean;
    }
  | undefined {
  if (typeof data !== "object" || data === null) return undefined;
  const { jsonrpc, method, params } = data as Record<string, unknown>;
  if (jsonrpc !== "2.0" || method !== KEY_DOWN_METHOD) return undefined;
  if (typeof params !== "object" || params === null) return undefined;
  const { key, code, metaKey, ctrlKey, shiftKey, altKey, repeat } = params as Record<
    string,
    unknown
  >;
  if (typeof key !== "string" || typeof code !== "string") return undefined;
  return {
    key,
    code,
    metaKey: metaKey === true,
    ctrlKey: ctrlKey === true,
    shiftKey: shiftKey === true,
    altKey: altKey === true,
    repeat: repeat === true,
  };
}

export interface HtmlRenderShortcut {
  readonly key: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
}

export function htmlRenderShortcutsMessage(
  shortcuts: ReadonlyArray<HtmlRenderShortcut>,
  blocked: ReadonlyArray<HtmlRenderShortcut>,
) {
  return { jsonrpc: "2.0", method: SHORTCUTS_METHOD, params: { shortcuts, blocked } } as const;
}

export function htmlRenderResult(id: string | number) {
  return { jsonrpc: "2.0", id, result: {} } as const;
}

const THEME_FRAGMENT_KEY = "t3-theme";

export function htmlRenderThemeFragment(theme: HtmlRenderTheme): string {
  return `#${THEME_FRAGMENT_KEY}=${encodeURIComponent(JSON.stringify(theme))}`;
}

export function htmlRenderThemeMessage(theme: HtmlRenderTheme) {
  return {
    jsonrpc: "2.0",
    method: HOST_CONTEXT_CHANGED_METHOD,
    params: { theme: theme.appearance, styles: { variables: theme.variables } },
  } as const;
}

const BASE_CSS =
  "html{box-sizing:border-box;padding:8px;background:var(--background);color:var(--foreground);font-family:var(--font-sans);font-size:14px;line-height:1.5;-webkit-font-smoothing:antialiased;-webkit-text-size-adjust:100%;scrollbar-width:none}" +
  "html::-webkit-scrollbar{display:none}body{margin:0}code,kbd,pre,samp{font-family:var(--font-mono)}" +
  // Focus outlines paint inside the element, so the frame edge never clips them.
  ":where(:focus-visible){outline:2px solid var(--ring)}:focus-visible{outline-width:2px!important;outline-offset:-2px!important}" +
  ":where(img:not(a[href] img,button img)){cursor:zoom-in}";

function rootRule(theme: HtmlRenderTheme): string {
  const declarations = Object.entries(theme.variables)
    .map(([name, value]) => `${name}:${value};`)
    .join("");
  return `:root{color-scheme:${theme.appearance};${declarations}}`;
}

// Apply overridable theme CSS before paint and strip the fragment before routing; framed navigation uses the client.
// Forward shortcuts after page handlers; text fields retain their keys.
const BOOTSTRAP_SCRIPT = `(function(){var s=document.getElementById("t3-theme"),n=0;if(!s)return;var b=${JSON.stringify(BASE_CSS)};function a(t){if(!t||typeof t!=="object"||!t.variables||typeof t.variables!=="object")return;var c=":root{color-scheme:"+(t.appearance==="light"?"light":"dark")+";";for(var k in t.variables){if(/^--[a-z0-9-]+$/.test(k))c+=k+":"+String(t.variables[k]).replace(/[;{}<>]/g,"")+";";}s.textContent=c+"}"+b;}try{var m=/[#&]${THEME_FRAGMENT_KEY}=([^&]*)/.exec(location.hash);if(m){a(JSON.parse(decodeURIComponent(m[1])));history.replaceState(history.state,"",location.pathname+location.search);}}catch(e){}window.addEventListener("message",function(e){var d=e.data,p=d&&d.params;if(d&&d.jsonrpc==="2.0"&&d.method===${JSON.stringify(HOST_CONTEXT_CHANGED_METHOD)}&&p&&p.styles)a({appearance:p.theme,variables:p.styles.variables});});document.addEventListener("click",function(e){var l=e.isTrusted?e.composedPath().find(function(t){return t&&t.matches&&t.matches("a[href]");}):null,u;if(!l)return;try{u=new URL(l.getAttribute("href"),document.baseURI);}catch(x){return;}if(!/^https?:$/.test(u.protocol)||u.href.split("#")[0]===location.href.split("#")[0])return;if(window.parent!==window){e.preventDefault();window.parent.postMessage({jsonrpc:"2.0",id:"t3-link-"+(++n),method:${JSON.stringify(OPEN_LINK_METHOD)},params:{url:u.href,metaKey:e.metaKey,ctrlKey:e.ctrlKey}},"*");}else{l.setAttribute("target","_blank");l.setAttribute("rel","noopener");}},true);if(window.parent!==window){var h,o,z=function(){var r=document.documentElement,v=Math.ceil(r.scrollHeight>r.clientHeight?r.scrollHeight:r.getBoundingClientRect().height);if(v===h)return;h=v;window.parent.postMessage({jsonrpc:"2.0",method:${JSON.stringify(HTML_RENDER_SIZE_CHANGED_METHOD)},params:{height:v}},"*");};if(window.ResizeObserver){o=new ResizeObserver(z);o.observe(document.documentElement);}document.addEventListener("DOMContentLoaded",function(){if(o&&document.body)o.observe(document.body);z();});window.addEventListener("load",z);window.addEventListener("click",function(e){var t=e.composedPath()[0],u;if(!e.isTrusted||e.defaultPrevented||e.button!==0||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey||!t||t.tagName!=="IMG"||t.closest("a[href],button"))return;u=t.currentSrc||t.src;if(u)setTimeout(function(){if(!e.defaultPrevented)window.parent.postMessage({jsonrpc:"2.0",method:${JSON.stringify(OPEN_IMAGE_METHOD)},params:{src:u,name:t.alt||t.title||""}},"*");});});var K=[],B=[],C=${JSON.stringify(EVENT_CODE_SHORTCUT_KEYS)};window.addEventListener("message",function(e){var d=e.data,p=d&&d.params;if(e.source===window.parent&&d&&d.jsonrpc==="2.0"&&d.method===${JSON.stringify(SHORTCUTS_METHOD)}&&p&&Array.isArray(p.shortcuts)&&Array.isArray(p.blocked)){K=p.shortcuts;B=p.blocked;}});window.addEventListener("keydown",function(e){var t=e.composedPath()[0],c=e.code||"",l=e.key.toLowerCase(),x=/^[a-z]$/.test(l)?[l]:[l,/^Key[A-Z]$/.test(c)?c.slice(3).toLowerCase():"",C.hasOwnProperty(c)?C[c]:""],f,m=function(s){return s&&s.metaKey===e.metaKey&&s.ctrlKey===e.ctrlKey&&s.shiftKey===e.shiftKey&&s.altKey===e.altKey&&x.indexOf(s.key)>-1;};if(!e.isTrusted||e.isComposing||e.getModifierState("AltGraph")&&!/^[a-z0-9]$/i.test(e.key)||t&&(t.isContentEditable||/^(?:INPUT|TEXTAREA|SELECT)$/.test(t.tagName))||!K.some(m)||B.some(m))return;f=function(v){window.removeEventListener("keydown",f);if(v!==e||e.defaultPrevented)return;e.preventDefault();window.parent.postMessage({jsonrpc:"2.0",method:${JSON.stringify(KEY_DOWN_METHOD)},params:{key:e.key,code:e.code,metaKey:e.metaKey,ctrlKey:e.ctrlKey,shiftKey:e.shiftKey,altKey:e.altKey,repeat:e.repeat}},"*");};window.addEventListener("keydown",f);setTimeout(function(){window.removeEventListener("keydown",f);});},true);}})();`;

// ── Uno Work: the page answers the agent ──────────────────────────────────
//
// A page may send the agent a message: `uno.send(text)`, or any element with
// `data-uno-send="…"` (a form sends the text and its fields). Where it goes
// depends on who wrote the page, which the daemon recorded at publish
// (`HtmlRenderReference.source`), never on anything the page says:
// - a `show_card` card (our renderer, no agent script) answers at once, as
//   the person's visible message;
// - any other page (the agent's own HTML can hide a script that "presses" on
//   the person's next click) only puts the text into the person's message
//   box; it goes when they press Enter (Misha, 05.11). The page is answered
//   `{ok:true, queued:"composer"}` so it can say "press Enter to send".
// Either way the message starts with where it came from
// (`htmlRenderMessageMarker`), for the agent. The page's script can forge
// anything it posts, so the app decides (`htmlRenderMessageVerdict`): the
// frame focused with a live user activation, short text, a pace and a cap per
// page. The bootstrap's own checks only spare an honest page a refusal.

/** MCP Apps' name for "put this in the chat as the user's message". */
const MESSAGE_METHOD = "ui/message";
/** The app tells a page what it already sent, so a card shows itself answered after a reload. */
const SENT_METHOD = "uno/notifications/sent";

export const HTML_RENDER_MESSAGE_LIMITS = {
  /** Characters in one message, after trimming. */
  maxLength: 2000,
  /** How recent a press must be in the page's own check (the app relies on the browser's activation, about 5 s in Chromium). */
  gestureWindowMs: 2000,
  /** One message per this long from one page. */
  minIntervalMs: 1500,
  /** Messages one page may ever send; after that the person writes in the chat. */
  perPage: 20,
} as const;

const BRIDGE_TIMEOUT_MS = 8000;

/** `window.uno` for the page. Plain ES5: it runs in whatever the page is. */
const UNO_BRIDGE_SCRIPT = `(function(){if(window.uno)return;var W=${HTML_RENDER_MESSAGE_LIMITS.gestureWindowMs},framed=window.parent!==window,g=0,n=0,wait={},uno={sent:[]};function mark(e){if(e.isTrusted)g=Date.now();}window.addEventListener("pointerdown",mark,true);window.addEventListener("keydown",mark,true);uno.send=function(text){return new Promise(function(done){text=typeof text==="string"?text.trim():"";if(!text)return done({ok:false,reason:"Nothing to send."});if(!framed)return done({ok:false,reason:"This page isn't in a chat."});if(Date.now()-g>W)return done({ok:false,reason:"Press a button in the page to send."});var id="uno-msg-"+(++n);wait[id]=done;window.parent.postMessage({jsonrpc:"2.0",id:id,method:${JSON.stringify(MESSAGE_METHOD)},params:{role:"user",content:[{type:"text",text:text}]}},"*");setTimeout(function(){if(wait[id]){delete wait[id];done({ok:false,reason:"The chat didn't answer. Try again."});}},${BRIDGE_TIMEOUT_MS});});};window.uno=uno;window.addEventListener("message",function(e){var d=e.data,p=d&&d.params,r;if(e.source!==window.parent||!d||d.jsonrpc!=="2.0")return;if(d.method===${JSON.stringify(SENT_METHOD)}&&p&&Array.isArray(p.messages)){uno.sent=p.messages.filter(function(t){return typeof t==="string";});window.dispatchEvent(new CustomEvent("uno:sent",{detail:{messages:uno.sent.slice()}}));return;}if(typeof d.id==="string"&&wait[d.id]){r=wait[d.id];delete wait[d.id];r(d.result&&d.result.ok===true?(d.result.queued==="composer"?{ok:true,queued:"composer"}:{ok:true}):{ok:false,reason:String(d.result&&d.result.reason||d.error&&d.error.message||"Not sent.")});}});function run(el,text){if(el.getAttribute("data-uno-state")==="sending")return;el.setAttribute("data-uno-state","sending");uno.send(text).then(function(r){el.setAttribute("data-uno-state",r.ok?(r.queued?"queued":"sent"):"failed");el.dispatchEvent(new CustomEvent("uno:result",{bubbles:true,detail:r}));});}document.addEventListener("click",function(e){var t=e.composedPath?e.composedPath()[0]:e.target,el=t&&t.closest?t.closest("[data-uno-send]"):null;if(!e.isTrusted||e.defaultPrevented||!el||el.tagName==="FORM")return;e.preventDefault();run(el,el.getAttribute("data-uno-send")||el.textContent||"");});document.addEventListener("submit",function(e){var f=e.target,lines;if(e.defaultPrevented||!f||!f.matches||!f.matches("form[data-uno-send]"))return;e.preventDefault();lines=[f.getAttribute("data-uno-send")||""];new FormData(f).forEach(function(v,k){if(typeof v==="string"&&v.trim())lines.push(k+": "+v.trim());});run(f,lines.join("\\n"));});})();`;

/** A page asking to send the agent a message, as the person. */
export function readHtmlRenderMessageRequest(
  data: unknown,
): { readonly id: string | number; readonly text: string } | undefined {
  if (typeof data !== "object" || data === null) return undefined;
  const { jsonrpc, id, method, params } = data as Record<string, unknown>;
  if (jsonrpc !== "2.0" || method !== MESSAGE_METHOD) return undefined;
  if (typeof id !== "string" && typeof id !== "number") return undefined;
  if (typeof params !== "object" || params === null) return undefined;
  const { role, text, content } = params as Record<string, unknown>;
  if (role !== undefined && role !== "user") return undefined;
  if (typeof text === "string") return { id, text };
  // MCP Apps sends content blocks: one, or a list; only text ones count.
  const blocks = Array.isArray(content) ? content : content === undefined ? [] : [content];
  const texts = blocks.flatMap((block) =>
    typeof block === "object" &&
    block !== null &&
    (block as { type?: unknown }).type === "text" &&
    typeof (block as { text?: unknown }).text === "string"
      ? [(block as { text: string }).text]
      : [],
  );
  return texts.length > 0 && texts.length === blocks.length
    ? { id, text: texts.join("\n") }
    : undefined;
}

/** What a message from a page reads like in the chat: no control characters, no runs of blank lines. */
export function normalizeHtmlRenderMessageText(text: string): string {
  return (
    text
      .replace(/\r\n?/g, "\n")
      // oxlint-disable-next-line no-control-regex -- removing control characters is the point
      .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, "")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim()
  );
}

export type HtmlRenderMessageVerdict =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly reason: string };

/**
 * Whether the app puts a page's message in the chat. `gesture`: what the app
 * itself saw (the frame has focus and the browser reports a user activation),
 * never what the page says. `sentAt`: when this page's earlier messages went.
 */
export function htmlRenderMessageVerdict(input: {
  readonly text: string;
  readonly gesture: boolean;
  readonly now: number;
  readonly sentAt: ReadonlyArray<number>;
}): HtmlRenderMessageVerdict {
  const limits = HTML_RENDER_MESSAGE_LIMITS;
  if (!input.gesture) return { ok: false, reason: "Press a button in the page to send." };
  const text = normalizeHtmlRenderMessageText(input.text);
  if (text.length === 0) return { ok: false, reason: "Nothing to send." };
  if (text.length > limits.maxLength) {
    return {
      ok: false,
      reason: `Too long to send: keep it under ${limits.maxLength + 1} characters.`,
    };
  }
  if (input.sentAt.length >= limits.perPage) {
    return {
      ok: false,
      reason: `This page has sent ${limits.perPage} messages, its limit. Write in the chat.`,
    };
  }
  const last = input.sentAt.length > 0 ? Math.max(...input.sentAt) : -Infinity;
  if (input.now - last < limits.minIntervalMs) {
    return { ok: false, reason: "One moment: the last message just went." };
  }
  return { ok: true, text };
}

/** Where a page's message went: sent, or waiting in the person's message box for their Enter. */
export type HtmlRenderMessageDelivery =
  | { readonly ok: true; readonly queued?: "composer" }
  | { readonly ok: false; readonly reason: string };

export function htmlRenderMessageResult(id: string | number, delivery: HtmlRenderMessageDelivery) {
  return {
    jsonrpc: "2.0",
    id,
    result: !delivery.ok
      ? { ok: false, reason: delivery.reason }
      : delivery.queued === "composer"
        ? { ok: true, queued: "composer" }
        : { ok: true },
  } as const;
}

const MARKER_TITLE_LENGTH = 60;

/**
 * The first line of a message from a page, for the agent: which page sent it.
 * `[from the card «Which plan?»]` (show_card), `[from the page «Q3»]`, or
 * `[from the widget «Tic-tac-toe»]` (an agent's own Telegram widget).
 */
export function htmlRenderMessageMarker(input: {
  readonly source: HtmlRenderSource | "widget" | undefined;
  readonly title: string;
}): string {
  const clean = normalizeHtmlRenderMessageText(input.title)
    .replace(/[«»[\]\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const title =
    clean.length > MARKER_TITLE_LENGTH ? `${clean.slice(0, MARKER_TITLE_LENGTH - 1)}…` : clean;
  const what = input.source === "card" || input.source === "widget" ? input.source : "page";
  return title ? `[from the ${what} «${title}»]` : `[from the ${what}]`;
}

/** The message as the agent gets it: the marker line, then the page's text. */
export function withHtmlRenderMessageMarker(
  text: string,
  input: { readonly source: HtmlRenderSource | "widget" | undefined; readonly title: string },
): string {
  return `${htmlRenderMessageMarker(input)}\n${text}`;
}

export function htmlRenderSentMessage(messages: ReadonlyArray<string>) {
  return { jsonrpc: "2.0", method: SENT_METHOD, params: { messages: [...messages] } } as const;
}

/** For the agent: how a page answers it (`html_render`'s guide). */
export const HTML_RENDER_MESSAGE_GUIDE = [
  'Buttons that answer you: <button data-uno-send="text"> (a <form data-uno-send="text"> adds its fields as "name: value" lines) or uno.send(text).',
  'On a page you write it doesn\'t send: the text goes into the person\'s message box and reaches you when they press Enter; uno.send resolves to {ok:true,queued:"composer"} (say "press Enter to send") or {ok:false,reason}. Only from a press in the page, at most one per 1.5 s and 20 per page.',
  "For an answer in one tap (a choice, a quiz, a report's next step) use show_card.",
].join(" ");

function bootstrapMarkup(markup: string): string {
  const dark = htmlRenderTheme(UNO_DARK_THEME_COLORS, "dark");
  const light = htmlRenderTheme(UNO_LIGHT_THEME_COLORS, "light");
  const defaultCss = `${rootRule(dark)}@media (prefers-color-scheme: light){${rootRule(light)}}${BASE_CSS}`;
  return [
    /<meta\s[^>]*charset/i.test(markup.slice(0, 4096)) ? "" : '<meta charset="utf-8">',
    /<meta\s[^>]*name\s*=\s*["']?viewport/i.test(markup)
      ? ""
      : '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<style id="t3-theme">${defaultCss}</style>`,
    `<script>${BOOTSTRAP_SCRIPT}</script>`,
    `<script>${UNO_BRIDGE_SCRIPT}</script>`,
  ].join("");
}

// Blank inert content without shifting offsets so it cannot receive the bootstrap.
const blankNonMarkup = (html: string) => {
  const scan = html.replace(
    /<!--[\s\S]*?(?:-->|$)|<(script|style|textarea|title|xmp|iframe|noembed|noframes|noscript)\b[\s\S]*?(?:<\/\1\s*>|$)|<plaintext\b[\s\S]*$/gi,
    (match) => " ".repeat(match.length),
  );
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  let at = 0;
  for (const match of scan.matchAll(/<(\/?)template(?:\s[^>]*)?\/?>/gi)) {
    if (!match[1]) {
      if (depth++ === 0) start = match.index;
    } else if (depth > 0 && --depth === 0) {
      const end = match.index + match[0].length;
      parts.push(scan.slice(at, start), " ".repeat(end - start));
      at = end;
    }
  }
  if (depth > 0) {
    parts.push(scan.slice(at, start), " ".repeat(scan.length - start));
    at = scan.length;
  }
  parts.push(scan.slice(at));
  return parts.join("");
};

export function injectHtmlRenderBootstrap(html: string): string {
  const scan = blankNonMarkup(html);
  const markup = bootstrapMarkup(scan);
  const headOpen = /<head(?:\s[^>]*)?>/i.exec(scan);
  if (headOpen) {
    const at = headOpen.index + headOpen[0].length;
    return html.slice(0, at) + markup + html.slice(at);
  }
  const htmlOpen = /<html(?:\s[^>]*)?>/i.exec(scan);
  if (htmlOpen) {
    const at = htmlOpen.index + htmlOpen[0].length;
    return `${html.slice(0, at)}<head>${markup}</head>${html.slice(at)}`;
  }
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html);
  if (doctype) {
    const at = doctype[0].length;
    return `${html.slice(0, at)}<head>${markup}</head>${html.slice(at)}`;
  }
  return `<!doctype html><head>${markup}</head>${html}`;
}

// ── Uno Work: the sandbox ─────────────────────────────────────────────────

/** The activity that puts a page in the thread (`payload` is the reference). */
export const HTML_RENDER_ACTIVITY_KIND = "html.render";

/**
 * Thread activities are capped to the newest ones; a page is what the person
 * asked for, so it stays however long the chat gets.
 */
export function capThreadActivities<T extends { readonly kind: string }>(
  activities: ReadonlyArray<T>,
  max: number,
): T[] {
  const firstKept = activities.length - max;
  if (firstKept <= 0) return [...activities];
  return activities.filter(
    (activity, index) => index >= firstKept || activity.kind === HTML_RENDER_ACTIVITY_KIND,
  );
}

/** The public libraries a page may load: read-only hosts, nothing can be sent to them. */
export const HTML_RENDER_LIBRARY_HOSTS = [
  "cdn.jsdelivr.net",
  "unpkg.com",
  "cdnjs.cloudflare.com",
] as const;
export const HTML_RENDER_FONT_HOSTS = ["fonts.googleapis.com", "fonts.gstatic.com"] as const;

const libraries = HTML_RENDER_LIBRARY_HOSTS.map((host) => `https://${host}`).join(" ");

/** The frame's sandbox: scripts and forms in an opaque origin, nothing else. */
export const HTML_RENDER_SANDBOX = "allow-scripts allow-forms";

/**
 * What a page may reach. Applied to the outer document and inherited by the
 * page, so no markup in the page can lift it. No images, media or fetches from
 * arbitrary hosts (each would be a way to send data out), no frames, no form
 * targets. `frame-src 'none'` on the outer document is what stops the page
 * from navigating itself to another address.
 */
export const HTML_RENDER_CSP = [
  "default-src 'none'",
  `script-src 'unsafe-inline' 'unsafe-eval' ${libraries}`,
  `style-src 'unsafe-inline' ${libraries} https://fonts.googleapis.com`,
  `font-src data: ${libraries} https://fonts.gstatic.com`,
  `img-src data: blob: ${libraries}`,
  "media-src data: blob:",
  `connect-src data: blob: ${libraries}`,
  "worker-src blob:",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "webrtc 'block'",
].join("; ");

const escapeAttribute = (text: string) => text.replace(/&/g, "&amp;").replace(/"/g, "&quot;");

/**
 * Passes the page's messages to the app and back. A press goes on only when the
 * browser confirms a gesture in this frame, so a page can't report one itself.
 */
const FRAME_RELAY_SCRIPT = `(function(){var f=document.getElementById("page"),u=navigator.userActivation;window.addEventListener("message",function(e){var d=e.data;if(e.source===f.contentWindow){if(d&&d.method===${JSON.stringify(PRESSED_METHOD)}&&u&&!u.isActive)return;window.parent.postMessage(d,"*");}else if(e.source===window.parent&&f.contentWindow)f.contentWindow.postMessage(d,"*");});})();`;

/**
 * A page opens beside the message box, where the person may be typing, so it
 * takes the focus only when they press in it or come by Tab. Until then its
 * `focus()` does nothing and `select()` only marks the text; once the focus is
 * inside, both work as usual. What gets past this the app gives back. A click
 * a script makes on a label comes to its field as a real one (`own`).
 */
const PAGE_FOCUS_SCRIPT = `(function(){var p=0,own=0,w=window.parent;if(w===window)return;["pointerdown","pointerup","click"].forEach(function(n){window.addEventListener(n,function(e){if(!e.isTrusted){own++;setTimeout(function(){own--;},0);return;}if(own)return;p++;setTimeout(function(){p--;},0);w.postMessage({jsonrpc:"2.0",method:${JSON.stringify(PRESSED_METHOD)}},"*");},true);});window.addEventListener("message",function(e){if(e.source===w&&e.data&&e.data.method===${JSON.stringify(FOCUS_METHOD)})w.postMessage({jsonrpc:"2.0",method:${JSON.stringify(FOCUS_METHOD)}},"*");});function may(){return p>0||document.hasFocus();}function wrap(o,n,f){var was=o&&o[n];if(typeof was!=="function")return;Object.defineProperty(o,n,{value:function(){if(may())return was.apply(this,arguments);if(f)f(this);},writable:true,configurable:true});}wrap(window,"focus");[window.HTMLElement,window.SVGElement,window.MathMLElement].forEach(function(c){wrap(c&&c.prototype,"focus");});[HTMLInputElement,HTMLTextAreaElement].forEach(function(c){wrap(c.prototype,"select",function(t){try{t.setSelectionRange(0,t.value.length);}catch(e){}});});})();`;

/**
 * WebRTC is the one way out a page policy does not cover in Chrome, so it is
 * taken away before the page's own code runs. A nested `srcdoc` frame is the
 * only frame `frame-src` lets through and it would come with a fresh copy of
 * WebRTC, so nested frames are removed before they load. A page built to dodge
 * this through a closed shadow root still gets there in a plain browser; the
 * desktop app turns such traffic off for the whole window.
 */
const PAGE_GUARD_SCRIPT = `(function(){["RTCPeerConnection","webkitRTCPeerConnection"].forEach(function(n){try{Object.defineProperty(window,n,{value:undefined,writable:false,configurable:false})}catch(e){}});var q="iframe,frame,object,embed";new MutationObserver(function(r){r.forEach(function(m){m.addedNodes.forEach(function(n){if(n.nodeType!==1)return;if(n.matches(q))n.remove();else n.querySelectorAll(q).forEach(function(c){c.remove()})})})}).observe(document,{childList:true,subtree:true});})();`;

/**
 * `color: var(--muted)`, how hand-made pages name their quiet text. Here --muted
 * is a surface, 4 % of black: chart labels written that way can't be seen (qa-2,
 * 31.10). The page's CSS, inline styles, SVG attributes and chart code.
 */
const MUTED_AS_TEXT =
  /((?<![\w-])(?:color|fill)(?:\s*[:=]\s*["'`]?|["'`]\s*,\s*["'`])\s*var\(\s*)--muted(?=\s*[,)])/gi;

/**
 * The stored page with the reader's theme in place of the default one, so it
 * paints right the first time. Later changes arrive as messages.
 */
export function withHtmlRenderTheme(page: string, theme: HtmlRenderTheme): string {
  const html = page.replace(MUTED_AS_TEXT, "$1--muted-foreground");
  const open = '<style id="t3-theme">';
  const start = html.indexOf(open);
  if (start === -1) return html;
  const end = html.indexOf("</style>", start);
  if (end === -1) return html;
  return `${html.slice(0, start + open.length)}${rootRule(theme)}${BASE_CSS}${html.slice(end)}`;
}

const guardedPage = (pageHtml: string) =>
  `<!doctype html><script>${PAGE_GUARD_SCRIPT}${PAGE_FOCUS_SCRIPT}</script>${pageHtml}`;

/**
 * The document the app puts in its frame: a small outer page that sets the
 * policy, with the agent's page in a second sandboxed frame inside it. Both
 * are `srcdoc`, so a page has no address and no token: the app reads the file
 * over the socket that already reaches the computer, local or remote.
 *
 * Two levels because a frame's navigation is judged by its parent's policy,
 * and the parent of the first level is the app, which must keep showing sites
 * in the panel. Here the parent is ours.
 */
export function htmlRenderFrameDocument(pageHtml: string): string {
  return (
    `<!doctype html><html><head><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="${escapeAttribute(HTML_RENDER_CSP)}">` +
    `<style>html,body,iframe{display:block;margin:0;padding:0;width:100%;height:100%;border:0;background:transparent;overflow:hidden}</style>` +
    `</head><body><iframe id="page" sandbox="${HTML_RENDER_SANDBOX}" srcdoc="${escapeAttribute(guardedPage(pageHtml))}"></iframe>` +
    `<script>${FRAME_RELAY_SCRIPT}</script></body></html>`
  );
}
