/**
 * jarvisProtocol — one shared definition of what the Quick Bar's fast models
 * may ask the Mac to do, for both the server (`/api/uno/jarvis/stream`) and
 * the pill page.
 *
 * - Native tool calling is the primary path: `JARVIS_TOOLS` + `directiveFromToolCall`.
 * - The old text protocol (`@ACTION {...}`, `@PLAN`, `@DELEGATE`, `@OPEN_WORK`,
 *   `@VISUAL`, `@CARD`, fenced JSON) is still understood ANYWHERE in the text
 *   (mid-sentence, JSON on the next line, inside ```json fences) by
 *   `JarvisProtocolParser`, so old-format output still executes — and is
 *   always stripped from what people see, what is saved and what the bot gets.
 *
 * @module jarvisProtocol
 */
import type { DesktopComputerAction } from "@t3tools/contracts";

import {
  type AppCommandId,
  appCommandIdFromToolName,
  appCommandToolName,
  appCommandToolSpecs,
} from "./appCommands.ts";

/** What must be true right after a step (checked by the pill against the live window). */
export interface JarvisStepExpect {
  /** Frontmost app name contains this. */
  readonly app?: string;
  /** Window title contains this (alternatives separated by `|`). */
  readonly title?: string;
  /** The page address (address bar or title) points to this host/URL fragment. */
  readonly url?: string;
  /** A UI element with this label/value is on screen. */
  readonly element?: string;
}

export interface JarvisPlannedStep {
  readonly action: DesktopComputerAction;
  readonly expect?: JarvisStepExpect;
}

export type JarvisNeedsHuman = "sign_in" | "captcha" | "confirm" | "input" | "permission";

export interface JarvisRichCardLink {
  readonly label: string;
  readonly url: string;
  readonly description?: string;
}

export interface JarvisRichCardOption {
  readonly label: string;
  readonly value?: string;
  readonly description?: string;
  readonly recommended?: boolean;
}

export type JarvisRichCard =
  | {
      readonly kind: "choice";
      readonly id: string;
      readonly question: string;
      readonly options: readonly JarvisRichCardOption[];
    }
  | {
      readonly kind: "report";
      readonly id: string;
      readonly title: string;
      readonly summary?: string;
      readonly items?: readonly string[];
      readonly links?: readonly JarvisRichCardLink[];
      readonly imageUrl?: string;
      readonly imageAlt?: string;
    };

export type JarvisDirective =
  /** Plain answer from the fast model (only when no bot is reachable). */
  | { readonly kind: "answer" }
  /** Conversation: the person's words go to the real bot, which answers with its memory. */
  | { readonly kind: "converse" }
  | {
      readonly kind: "delegate";
      readonly botId: string;
      readonly task: string;
      readonly screenSummary?: string;
    }
  | {
      readonly kind: "action";
      readonly action: DesktopComputerAction;
      readonly expect?: JarvisStepExpect;
    }
  | {
      readonly kind: "plan";
      readonly goal?: string;
      /** `false` = look at the screen again after these steps. */
      readonly done?: boolean;
      readonly steps: readonly JarvisPlannedStep[];
    }
  /** Look at the screen after the steps run and continue (the planner takes over). */
  | { readonly kind: "look_again"; readonly reason?: string }
  /** The planner is done (or blocked and needs the person). */
  | {
      readonly kind: "finish";
      readonly summary: string;
      readonly needsHuman?: JarvisNeedsHuman;
    }
  | {
      readonly kind: "open_work";
      readonly botId?: string;
      readonly focus?: "chat" | "panel";
      readonly reason?: string;
    }
  | {
      readonly kind: "visual";
      readonly id: string;
      readonly visualKind: "image" | "html" | "diagram";
      readonly title: string;
      readonly prompt?: string;
      readonly html?: string;
      readonly openWork?: boolean;
      readonly botId?: string;
    }
  /** A command from the app's registry (spec §4.8): the Uno Work window runs it at once. */
  | {
      readonly kind: "app_command";
      readonly id: AppCommandId;
      readonly args: Readonly<Record<string, unknown>>;
    };

/**
 * Registry commands the quick bar's brain may call. Document edits by block
 * stay with the bot (it sees the text); dictation commands are voice-only.
 */
export const BRAIN_APP_COMMANDS: readonly AppCommandId[] = [
  "nav.open",
  "nav.bot",
  "panel.open",
  "panel.close",
  "doc.new",
  "doc.open",
  "doc.mark_version",
  // No "app.undo": the undo stack is the whole app's, so the brain would take back whatever
  // came last ("Отмени отправку письма" → the last heading). Undo is the person's: ⌘Z / "Отмени".
  "app.stop",
  "browser.open",
];

export type JarvisStreamEvent =
  | {
      readonly type: "meta";
      readonly model: string;
      readonly ttftMs: number;
      readonly mode?: JarvisTurnMode;
    }
  | { readonly type: "transcript"; readonly text: string; readonly sttMs?: number | undefined }
  | { readonly type: "directive"; readonly directive: JarvisDirective }
  | { readonly type: "card"; readonly card: JarvisRichCard }
  | { readonly type: "delta"; readonly text: string }
  | {
      readonly type: "done";
      readonly totalMs: number;
      readonly ttftMs: number | null;
      readonly sttMs?: number | null | undefined;
    }
  | {
      readonly type: "error";
      readonly message: string;
      /** `stt_failed`: we could not hear the voice — offer Retry, never guess. */
      readonly code?: "stt_failed" | "gateway" | "empty" | undefined;
    };

/**
 * `route`: instant fork "conversation vs doing" + one short phrase (fast model).
 * `plan`: the look → 1–3 steps → look planner (stronger model).
 * `answer`: no bot is reachable — the fast model answers itself.
 * `live`: the one live brain (spec §5, stage 2): answers and acts itself in one
 *         call — the registry's commands, the hands, a decision form.
 */
export type JarvisTurnMode = "route" | "plan" | "answer" | "live";

// ---------------------------------------------------------------------------
// Normalizers (shared by tool calls and the tolerant text parser)
// ---------------------------------------------------------------------------

function str(value: unknown, maxLen: number): string {
  return typeof value === "string" ? value.trim().slice(0, maxLen) : "";
}

function rec(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export const JARVIS_ACTION_TYPES = new Set([
  "open_app",
  "open_url",
  "focus_window",
  "focus_app",
  "type_text",
  "type",
  "press_key",
  "click_element",
  "click",
  "press",
  "highlight_element",
  "highlight_on_screen",
  "annotate_screen",
  "clear_annotations",
  "clear_highlights",
  "run_shell",
  "mac_shell",
  "shell",
]);

export function normalizeStepExpect(raw: unknown): JarvisStepExpect | undefined {
  if (typeof raw === "string") {
    const text = raw.trim().slice(0, 160);
    return text ? { element: text } : undefined;
  }
  const r = rec(raw);
  if (!r) return undefined;
  const app = str(r["app"], 80);
  const title = str(r["title"] ?? r["title_contains"] ?? r["window"], 160);
  const url = str(r["url"] ?? r["url_contains"] ?? r["host"], 300);
  const element = str(r["element"] ?? r["text"] ?? r["shows"], 160);
  if (!app && !title && !url && !element) return undefined;
  return {
    ...(app ? { app } : {}),
    ...(title ? { title } : {}),
    ...(url ? { url } : {}),
    ...(element ? { element } : {}),
  };
}

export function normalizeComputerAction(
  raw: Record<string, unknown>,
  defaultApp?: string,
): DesktopComputerAction | null {
  const rawType = str(raw["type"] ?? raw["do"], 40);
  const confirm =
    raw["confirm"] === true ||
    raw["irreversible"] === true ||
    raw["mutating"] === true ||
    str(raw["risk"], 30).toLowerCase() === "irreversible"
      ? true
      : undefined;
  const reason = str(raw["reason"], 240) || undefined;
  const app = str(raw["app"], 120) || defaultApp || undefined;
  const base = {
    ...(confirm !== undefined ? { confirm } : {}),
    ...(reason ? { reason } : {}),
  };

  if (rawType === "open_app" && app) {
    return { type: "open_app", app, ...base };
  }
  if (rawType === "open_url") {
    const url = str(raw["url"], 1500);
    if (!url || !/^https?:\/\//i.test(url)) return null;
    return { type: "open_url", url, ...base };
  }
  if ((rawType === "focus_window" || rawType === "focus_app") && app) {
    const target = str(raw["target"] ?? raw["title"], 180) || undefined;
    return { type: "focus_window", app, ...(target ? { target } : {}), ...base };
  }
  if (rawType === "type_text" || rawType === "type") {
    const text = typeof raw["text"] === "string" ? raw["text"].slice(0, 4000) : "";
    if (!text) return null;
    return { type: "type_text", text, ...(app ? { app } : {}), ...base };
  }
  if (rawType === "press_key") {
    const key = str(raw["key"], 40);
    if (!key) return null;
    const rawMods = Array.isArray(raw["modifiers"]) ? raw["modifiers"] : [];
    const allowed = new Set(["command", "shift", "option", "control"]);
    const modifiers = rawMods.filter(
      (m): m is "command" | "shift" | "option" | "control" =>
        typeof m === "string" && allowed.has(m),
    );
    return {
      type: "press_key",
      key,
      ...(modifiers.length > 0 ? { modifiers } : {}),
      ...(app ? { app } : {}),
      ...base,
    };
  }
  if (rawType === "click_element" || rawType === "click" || rawType === "press") {
    const rawTarget = raw["target"];
    let target = str(rawTarget, 180);
    let role: string | undefined = str(raw["role"], 40) || undefined;
    const targetRec = rec(rawTarget);
    if (!target && targetRec) {
      target = str(targetRec["name"], 180);
      role = str(targetRec["role"], 40) || role;
    }
    if (!target) return null;
    return {
      type: "click_element",
      target,
      ...(role ? { role } : {}),
      ...(app ? { app } : {}),
      ...base,
    };
  }
  if (
    rawType === "highlight_element" ||
    rawType === "highlight_on_screen" ||
    rawType === "annotate_screen"
  ) {
    let target = str(raw["target"], 180);
    const targetRec = rec(raw["target"]);
    if (!target && targetRec) target = str(targetRec["name"], 180);
    const r = rec(raw["rect"]);
    let rect:
      | { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
      | undefined;
    if (r) {
      const x = Number(r["x"]);
      const y = Number(r["y"]);
      const w = Number(r["width"] ?? r["w"]);
      const h = Number(r["height"] ?? r["h"]);
      if ([x, y, w, h].every(Number.isFinite) && w > 4 && h > 4) {
        rect = { x: Math.round(x), y: Math.round(y), width: Math.round(w), height: Math.round(h) };
      }
    }
    if (!target && !rect) return null;
    const label = str(raw["label"] ?? raw["text"], 140) || undefined;
    const rawDuration = Number(raw["durationMs"] ?? raw["duration_ms"]);
    const durationMs =
      Number.isFinite(rawDuration) && rawDuration >= 1_000
        ? Math.min(30_000, Math.round(rawDuration))
        : undefined;
    return {
      type: "highlight_element",
      ...(target ? { target } : {}),
      ...(rect ? { rect } : {}),
      ...(label ? { label } : {}),
      ...(app ? { app } : {}),
      ...(durationMs !== undefined ? { durationMs } : {}),
      ...base,
    };
  }
  if (rawType === "clear_annotations" || rawType === "clear_highlights") {
    return { type: "clear_annotations", ...base };
  }
  if (rawType === "run_shell" || rawType === "mac_shell" || rawType === "shell") {
    const command = str(raw["command"] ?? raw["cmd"], 2_000);
    if (!command) return null;
    const cwd = str(raw["cwd"], 500) || undefined;
    return { type: "run_shell", command, ...(cwd ? { cwd } : {}), ...base };
  }
  return null;
}

function normalizePlannedStep(raw: unknown, defaultApp?: string): JarvisPlannedStep | null {
  const r = rec(raw);
  if (!r) return null;
  const action = normalizeComputerAction(r, defaultApp);
  if (!action) return null;
  const expect = normalizeStepExpect(r["expect"]);
  return { action, ...(expect ? { expect } : {}) };
}

export function normalizePlanDirective(raw: Record<string, unknown>): JarvisDirective | null {
  if (!Array.isArray(raw["steps"]) || raw["steps"].length === 0) return null;
  const rawSteps = raw["steps"];
  const planApp = str(raw["app"], 120) || undefined;
  const steps: JarvisPlannedStep[] = [];
  for (const step of rawSteps) {
    const normalized = normalizePlannedStep(step, planApp);
    if (!normalized) return null;
    if (steps.length < 8) steps.push(normalized);
  }
  const goal = str(raw["goal"], 240) || undefined;
  const done = typeof raw["done"] === "boolean" ? raw["done"] : undefined;
  return {
    kind: "plan",
    ...(goal ? { goal } : {}),
    ...(done !== undefined ? { done } : {}),
    steps,
  };
}

export function normalizeRichCard(raw: Record<string, unknown>): JarvisRichCard | null {
  const kind = str(raw["kind"], 30).toLowerCase();
  const id = str(raw["id"], 80) || `card-${Date.now()}`;
  if (kind === "choice") {
    const question = str(raw["question"] ?? raw["title"], 300);
    const rawOpts = Array.isArray(raw["options"]) ? raw["options"] : [];
    const options: JarvisRichCardOption[] = [];
    for (const item of rawOpts.slice(0, 6)) {
      if (typeof item === "string" && item.trim()) {
        options.push({ label: item.trim().slice(0, 120) });
        continue;
      }
      const o = rec(item);
      if (!o) continue;
      const label = str(o["label"] ?? o["title"], 120);
      if (!label) continue;
      const value = str(o["value"], 240) || undefined;
      const description = str(o["description"], 200) || undefined;
      options.push({
        label,
        ...(value ? { value } : {}),
        ...(description ? { description } : {}),
        ...(o["recommended"] === true ? { recommended: true } : {}),
      });
    }
    if (!question || options.length === 0) return null;
    return { kind: "choice", id, question, options };
  }
  if (kind === "report" || kind === "links" || kind === "image" || kind === "list") {
    const title = str(raw["title"], 200) || "Preview";
    const summary = str(raw["summary"], 400) || undefined;
    const items = (Array.isArray(raw["items"]) ? raw["items"] : [])
      .map((entry) => str(entry, 240))
      .filter((entry) => entry.length > 0)
      .slice(0, 8);
    const links: JarvisRichCardLink[] = [];
    for (const item of (Array.isArray(raw["links"]) ? raw["links"] : []).slice(0, 6)) {
      const l = rec(item);
      if (!l) continue;
      const url = str(l["url"] ?? l["href"], 1500);
      if (!url || !/^https?:\/\//i.test(url)) continue;
      const label = str(l["label"] ?? l["title"], 120) || url;
      const description = str(l["description"], 180) || undefined;
      links.push({ label, url, ...(description ? { description } : {}) });
    }
    const rawImage = str(raw["imageUrl"] ?? raw["image"], 1500);
    const imageUrl =
      rawImage && (/^https?:\/\//i.test(rawImage) || rawImage.startsWith("data:image/"))
        ? rawImage
        : undefined;
    const imageAlt = str(raw["imageAlt"] ?? raw["alt"], 160) || undefined;
    if (!summary && items.length === 0 && links.length === 0 && !imageUrl) return null;
    return {
      kind: "report",
      id,
      title,
      ...(summary ? { summary } : {}),
      ...(items.length > 0 ? { items } : {}),
      ...(links.length > 0 ? { links } : {}),
      ...(imageUrl ? { imageUrl } : {}),
      ...(imageAlt ? { imageAlt } : {}),
    };
  }
  return null;
}

const NEEDS_HUMAN = new Set<JarvisNeedsHuman>([
  "sign_in",
  "captcha",
  "confirm",
  "input",
  "permission",
]);

function visualDirective(r: Record<string, unknown>, defaultBotId: string): JarvisDirective | null {
  const rawKind = str(r["kind"], 24).toLowerCase();
  const visualKind: "image" | "html" | "diagram" =
    rawKind === "html" ? "html" : rawKind === "diagram" ? "diagram" : "image";
  const prompt = str(r["prompt"], 4_000) || undefined;
  const html =
    typeof r["html"] === "string" ? r["html"].trim().slice(0, 16_000) || undefined : undefined;
  if (!prompt && !html) return null;
  const title =
    str(r["title"], 140) || (visualKind === "image" ? "Generated image" : "Live visual");
  const openWork =
    typeof r["openWork"] === "boolean"
      ? r["openWork"]
      : typeof r["open_work"] === "boolean"
        ? r["open_work"]
        : undefined;
  const botId = str(r["botId"] ?? r["bot"], 120) || defaultBotId || undefined;
  const id = str(r["id"], 80) || `vis-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  return {
    kind: "visual",
    id,
    visualKind,
    title,
    ...(prompt ? { prompt } : {}),
    ...(html ? { html } : {}),
    ...(openWork !== undefined ? { openWork } : {}),
    ...(botId ? { botId } : {}),
  };
}

function openWorkDirective(r: Record<string, unknown>, defaultBotId: string): JarvisDirective {
  const botId = str(r["botId"] ?? r["bot"], 120) || defaultBotId || undefined;
  const rawFocus = str(r["focus"], 20).toLowerCase();
  const focus = rawFocus === "panel" ? "panel" : rawFocus === "chat" ? "chat" : undefined;
  const reason = str(r["reason"], 240) || undefined;
  return {
    kind: "open_work",
    ...(botId ? { botId } : {}),
    ...(focus ? { focus } : {}),
    ...(reason ? { reason } : {}),
  };
}

function delegateDirective(
  r: Record<string, unknown>,
  defaultBotId: string,
): JarvisDirective | null {
  const task = str(r["task"] ?? r["text"], 4000);
  if (!task) return null;
  const botId = str(r["botId"] ?? r["bot"], 120) || defaultBotId;
  const screenSummary = str(r["screenSummary"] ?? r["screen_summary"], 3000) || undefined;
  return { kind: "delegate", botId, task, ...(screenSummary ? { screenSummary } : {}) };
}

/** Converts one native tool call (name + JSON arguments) into a directive. */
export function directiveFromToolCall(
  name: string,
  rawArgs: unknown,
  options: { readonly defaultBotId: string },
): JarvisDirective | null {
  let args: Record<string, unknown> = {};
  if (typeof rawArgs === "string") {
    const parsed = rawArgs.trim() ? parseLenientJson(rawArgs) : {};
    args = rec(parsed) ?? {};
  } else {
    args = rec(rawArgs) ?? {};
  }
  const tool = name.trim().toLowerCase();
  const appCommand = appCommandIdFromToolName(tool);
  if (appCommand) {
    return BRAIN_APP_COMMANDS.includes(appCommand)
      ? { kind: "app_command", id: appCommand, args }
      : null;
  }
  switch (tool) {
    case "converse":
    case "talk_to_bot":
    case "reply_via_bot":
      return { kind: "converse" };
    case "look_again":
    case "observe":
    case "continue":
      return {
        kind: "look_again",
        ...(str(args["reason"], 200) ? { reason: str(args["reason"], 200) } : {}),
      };
    case "finish":
    case "done": {
      const summary = str(args["summary"] ?? args["text"], 600);
      const needs = str(args["needs_human"] ?? args["needsHuman"], 20) as JarvisNeedsHuman;
      return {
        kind: "finish",
        summary,
        ...(NEEDS_HUMAN.has(needs) ? { needsHuman: needs } : {}),
      };
    }
    case "open_in_uno_work":
      return openWorkDirective(args, options.defaultBotId);
    case "show_visual":
    case "generate_image":
      return visualDirective(
        tool === "generate_image" ? { kind: "image", ...args } : args,
        options.defaultBotId,
      );
    case "start_microthread":
    case "delegate_to_bot":
      return delegateDirective(args, options.defaultBotId);
    case "plan":
      return normalizePlanDirective(args);
    default:
      break;
  }
  const actionType =
    tool === "click"
      ? "click_element"
      : tool === "highlight_on_screen"
        ? "highlight_element"
        : tool;
  if (!JARVIS_ACTION_TYPES.has(actionType)) return null;
  const action = normalizeComputerAction({ ...args, type: actionType });
  if (!action) return null;
  const expect = normalizeStepExpect(args["expect"]);
  return { kind: "action", action, ...(expect ? { expect } : {}) };
}

// ---------------------------------------------------------------------------
// Native tool definitions (OpenAI-compatible function schema)
// ---------------------------------------------------------------------------

const EXPECT_SCHEMA = {
  type: "object",
  description:
    "What must be true right after this step, so we can check it worked. Fill at least one field.",
  properties: {
    app: { type: "string", description: "Frontmost app name, e.g. 'Google Chrome'" },
    title: { type: "string", description: "Window title contains, e.g. 'Gmail|Inbox'" },
    url: { type: "string", description: "Page host or URL fragment, e.g. 'mail.google.com'" },
    element: { type: "string", description: "A button/field label that appears, e.g. 'Compose'" },
  },
} as const;

interface ToolSpec {
  readonly type: "function";
  readonly function: {
    readonly name: string;
    readonly description: string;
    readonly parameters: Record<string, unknown>;
  };
}

function tool(
  name: string,
  description: string,
  properties: Record<string, unknown>,
  required: readonly string[] = [],
): ToolSpec {
  return {
    type: "function",
    function: {
      name,
      description,
      parameters: { type: "object", properties, required: [...required] },
    },
  };
}

const IRREVERSIBLE_PROP = {
  irreversible: {
    type: "boolean",
    description: "true for send/submit/delete/pay/publish/quit — the person confirms with one tap",
  },
};

export type JarvisToolName =
  | "converse"
  | "open_url"
  | "open_app"
  | "focus_window"
  | "click"
  | "type_text"
  | "press_key"
  | "highlight_on_screen"
  | "clear_highlights"
  | "run_shell"
  | "open_in_uno_work"
  | "show_visual"
  | "start_microthread"
  | "look_again"
  | "form_ask"
  | "finish";

const ALL_TOOLS: Record<JarvisToolName, ToolSpec> = {
  converse: tool(
    "converse",
    "Pass the person's words to their bot for a real answer with memory: questions, chat, 'remember…', 'why didn't you…', anything that is not doing something on this computer.",
    {},
  ),
  open_url: tool(
    "open_url",
    "Open a web address in the default browser. Prefer this over clicking through menus.",
    { url: { type: "string", description: "https://…" }, expect: EXPECT_SCHEMA },
    ["url"],
  ),
  open_app: tool(
    "open_app",
    "Open or bring forward a Mac app.",
    { app: { type: "string" }, expect: EXPECT_SCHEMA },
    ["app"],
  ),
  focus_window: tool(
    "focus_window",
    "Bring a window of an app forward (optionally the one whose title contains `title`).",
    { app: { type: "string" }, title: { type: "string" }, expect: EXPECT_SCHEMA },
    ["app"],
  ),
  click: tool(
    "click",
    "Click a button/link/field by its visible label from the UI list.",
    {
      target: { type: "string" },
      role: { type: "string" },
      app: { type: "string" },
      ...IRREVERSIBLE_PROP,
      expect: EXPECT_SCHEMA,
    },
    ["target"],
  ),
  type_text: tool(
    "type_text",
    "Type text into the focused field. Never passwords.",
    { text: { type: "string" }, app: { type: "string" }, expect: EXPECT_SCHEMA },
    ["text"],
  ),
  press_key: tool(
    "press_key",
    "Press a key or shortcut, e.g. key 'l' with modifiers ['command'] to focus the address bar.",
    {
      key: { type: "string" },
      modifiers: {
        type: "array",
        items: { type: "string", enum: ["command", "shift", "option", "control"] },
      },
      app: { type: "string" },
      ...IRREVERSIBLE_PROP,
      expect: EXPECT_SCHEMA,
    },
    ["key"],
  ),
  highlight_on_screen: tool(
    "highlight_on_screen",
    "Show the person where something is: a glass ring + callout around an element, without clicking.",
    {
      target: { type: "string", description: "Element label" },
      label: { type: "string", description: "Short callout text" },
      app: { type: "string" },
      duration_ms: { type: "number" },
    },
  ),
  clear_highlights: tool("clear_highlights", "Remove on-screen highlights.", {}),
  run_shell: tool(
    "run_shell",
    "Run a command silently in the background on the Mac (no Terminal window): status checks, listing, versions. Mutating commands ask the person first.",
    {
      command: { type: "string" },
      cwd: { type: "string", description: "Working directory (default: home)" },
      reason: { type: "string" },
      mutating: { type: "boolean", description: "true if it changes anything" },
    },
    ["command"],
  ),
  open_in_uno_work: tool(
    "open_in_uno_work",
    "Bring the Uno Work window forward on the chat with the bot (or its side panel), keeping the quick bar open.",
    {
      bot: { type: "string", description: "Bot id or name (default: current bot)" },
      focus: { type: "string", enum: ["chat", "panel"] },
      reason: { type: "string" },
    },
  ),
  show_visual: tool(
    "show_visual",
    "Draw a picture, diagram or small HTML view right now; it appears in the quick bar and in the bot's chat.",
    {
      kind: { type: "string", enum: ["image", "diagram", "html"] },
      title: { type: "string" },
      prompt: { type: "string", description: "What to draw" },
      html: { type: "string", description: "Optional ready inline HTML/SVG" },
      open_work: { type: "boolean", description: "Also open it in Uno Work" },
    },
    ["kind", "title"],
  ),
  start_microthread: tool(
    "start_microthread",
    "Hand long or background work to a bot in the cloud (code, research, mail, deploys, other computers). Self-contained task text.",
    {
      bot: { type: "string", description: "Bot id or name (default: current bot)" },
      task: { type: "string" },
    },
    ["task"],
  ),
  look_again: tool(
    "look_again",
    "After the steps in this reply run, look at the screen again and continue toward the goal.",
    { reason: { type: "string" } },
  ),
  form_ask: tool(
    "form_ask",
    "Show a decision form in the quick bar: 2–4 options, the recommended one first, each with a short note. The person taps one; it comes back as their next message.",
    {
      question: { type: "string" },
      options: {
        type: "array",
        items: {
          type: "object",
          properties: { label: { type: "string" }, note: { type: "string" } },
          required: ["label"],
        },
      },
    },
    ["question", "options"],
  ),
  finish: tool(
    "finish",
    "The goal is reached or blocked. One honest sentence in the person's language about what is on screen now.",
    {
      summary: { type: "string" },
      needs_human: {
        type: "string",
        enum: ["sign_in", "captcha", "confirm", "input", "permission"],
        description: "Set when the person must act (log in, captcha, confirm, give info).",
      },
    },
    ["summary"],
  ),
};

const COMPUTER_TOOLS: readonly JarvisToolName[] = [
  "open_url",
  "open_app",
  "focus_window",
  "click",
  "type_text",
  "press_key",
  "highlight_on_screen",
  "clear_highlights",
  "run_shell",
];

/**
 * The live brain's tools, always in this order (the start of the request is
 * cached): the app's own commands, the form, pictures, Uno Work, cloud work,
 * then the hands on the Mac. No `converse`: the live brain speaks itself.
 */
function liveTools(options: {
  readonly canControlMac: boolean;
  readonly hasBots: boolean;
}): readonly ToolSpec[] {
  const app = appCommandToolSpecs().filter((spec) =>
    BRAIN_APP_COMMANDS.some((id) => appCommandToolName(id) === spec.function.name),
  );
  const names: JarvisToolName[] = ["form_ask", "show_visual", "open_in_uno_work"];
  if (options.hasBots) names.push("start_microthread");
  if (options.canControlMac) names.push(...COMPUTER_TOOLS, "look_again");
  return [...app, ...names.map((name) => ALL_TOOLS[name])];
}

/** `form_ask` from the live brain: a choice card in the quick bar. */
export function cardFromToolCall(name: string, rawArgs: unknown): JarvisRichCard | null {
  if (name.trim().toLowerCase() !== "form_ask") return null;
  const args =
    typeof rawArgs === "string"
      ? rec(rawArgs.trim() ? parseLenientJson(rawArgs) : {})
      : rec(rawArgs);
  if (!args) return null;
  const options = (Array.isArray(args["options"]) ? args["options"] : []).map((item, index) => {
    const option = rec(item);
    const label = option ? str(option["label"], 120) : str(item, 120);
    const note = option ? str(option["note"] ?? option["description"], 200) : "";
    return {
      label,
      ...(note ? { description: note } : {}),
      ...(index === 0 ? { recommended: true } : {}),
    };
  });
  return normalizeRichCard({ kind: "choice", question: args["question"], options });
}

/** Tools offered for a turn mode (`canControlMac`/`hasBots` trim what cannot run). */
export function jarvisToolsFor(
  mode: JarvisTurnMode,
  options: { readonly canControlMac: boolean; readonly hasBots: boolean },
): readonly ToolSpec[] {
  if (mode === "live") return liveTools(options);
  const names: JarvisToolName[] = [];
  if (mode === "route" && options.hasBots) names.push("converse");
  if (options.canControlMac) {
    names.push(
      ...(mode === "route"
        ? (["open_url", "open_app", "highlight_on_screen"] as const)
        : COMPUTER_TOOLS),
    );
    names.push("look_again");
  }
  names.push("open_in_uno_work", "show_visual");
  if (options.hasBots) names.push("start_microthread");
  if (mode === "plan") names.push("finish");
  const appTools =
    mode === "route"
      ? appCommandToolSpecs().filter((spec) =>
          BRAIN_APP_COMMANDS.some((id) => appCommandToolName(id) === spec.function.name),
        )
      : [];
  return [...names.map((name) => ALL_TOOLS[name]), ...appTools];
}

// ---------------------------------------------------------------------------
// Tolerant text-protocol parser (fallback for models that print markers)
// ---------------------------------------------------------------------------

const TAGS = [
  "TRANSCRIPT",
  "ANSWER",
  "DELEGATE",
  "ACTION",
  "PLAN",
  "OPEN_WORK",
  "VISUAL",
  "CARD",
  "CONVERSE",
  "LOOK_AGAIN",
  "FINISH",
] as const;
type Tag = (typeof TAGS)[number];

const TAG_RE = new RegExp(`@(${TAGS.join("|")})(?![A-Za-z0-9_])`);
const MAX_HELD = 16_384;

const TIME_PREPOSITION_BEFORE_RE =
  /(?:^|[\s,(])(?:at|by|from|until|till|around|в|во|на|с|до|к)\s*$/iu;

export function cleanTranscriptText(raw: string): string {
  let text = raw
    .replace(/\[\s*\d{1,2}:\d{2}(?::\d{2})?\s*\]/g, " ")
    .replace(/^\s*00:\d{2}(?::\d{2})?(?:\s+|$)/g, "");
  const trailing = /\s+00:\d{2}(?::\d{2})?\s*$/.exec(text);
  if (trailing) {
    const prefix = text.slice(0, trailing.index);
    if (!TIME_PREPOSITION_BEFORE_RE.test(prefix)) text = prefix;
  }
  return text.replace(/\s+/g, " ").trim();
}

/** JSON.parse that forgives trailing commas and curly quotes. */
export function parseLenientJson(text: string): unknown {
  const attempts = [
    text,
    text.replace(/,(\s*[}\]])/g, "$1"),
    text.replace(/[“”]/g, '"').replace(/,(\s*[}\]])/g, "$1"),
  ];
  for (const attempt of attempts) {
    try {
      return JSON.parse(attempt);
    } catch {
      // next attempt
    }
  }
  return null;
}

function findBalancedJsonEnd(text: string, open: number): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = open; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

type Consumed =
  | { readonly kind: "need-more" }
  | { readonly kind: "consumed"; readonly length: number; readonly events: JarvisStreamEvent[] }
  | { readonly kind: "literal"; readonly length: number };

interface ActiveCodeFence {
  readonly char: "`" | "~";
  readonly len: number;
}

/**
 * Streams model text and pulls explicit `@TAG` protocol markers out of it.
 * Code blocks (fenced ```` ``` ```` / `~~~` and inline `` `...` ``) and unmarked
 * bare JSON objects are always treated as literal text, never as executable
 * actions. `delta` events carry only what a person should read.
 */
export class JarvisProtocolParser {
  private readonly defaultBotId: string;
  private buf = "";
  private atLineStart = true;
  private activeFence: ActiveCodeFence | null = null;

  constructor(options: { readonly defaultBotId: string }) {
    this.defaultBotId = options.defaultBotId;
  }

  push(chunk: string): JarvisStreamEvent[] {
    if (!chunk) return [];
    this.buf += chunk;
    return this.scan(false);
  }

  flush(): JarvisStreamEvent[] {
    return this.scan(true);
  }

  private emitText(events: JarvisStreamEvent[], text: string): void {
    if (!text) return;
    const last = events.at(-1);
    if (last && last.type === "delta") {
      events[events.length - 1] = { type: "delta", text: last.text + text };
    } else {
      events.push({ type: "delta", text });
    }
    if (text.includes("\n")) {
      this.atLineStart = /\n[ \t]*$/.test(text);
    } else if (/[^ \t]/.test(text)) {
      this.atLineStart = false;
    }
  }

  private isClosingFenceLine(line: string, fence: ActiveCodeFence): boolean {
    const trimmed = line.replace(/\r?\n$/, "");
    let i = 0;
    while (i < trimmed.length && i < 3 && (trimmed[i] === " " || trimmed[i] === "\t")) i += 1;
    let count = 0;
    while (i < trimmed.length && trimmed[i] === fence.char) {
      count += 1;
      i += 1;
    }
    if (count < fence.len) return false;
    while (i < trimmed.length && (trimmed[i] === " " || trimmed[i] === "\t")) i += 1;
    return i === trimmed.length;
  }

  private findTrigger(): number {
    const candidates: number[] = [];
    const tag = TAG_RE.exec(this.buf);
    if (tag) candidates.push(tag.index);
    const tick = this.buf.indexOf("`");
    if (tick >= 0) candidates.push(tick);
    for (const tilde of this.buf.matchAll(/(^|\n)[ \t]{0,3}~~~/g)) {
      if (tilde[1] === "\n" || this.atLineStart) {
        candidates.push((tilde.index ?? 0) + tilde[0].indexOf("~"));
        break;
      }
    }
    return candidates.length > 0 ? Math.min(...candidates) : -1;
  }

  /** How many trailing chars might still become a trigger. */
  private holdback(): number {
    const b = this.buf;
    const at = b.lastIndexOf("@");
    if (at >= 0 && b.length - at <= 12) {
      const tail = b.slice(at + 1);
      if (TAGS.some((t) => t.startsWith(tail)) || /^[A-Z_]*$/.test(tail)) return b.length - at;
    }
    const tildeTail = /(?:^|\n)[ \t]{0,3}~{1,2}$/.exec(b);
    if (tildeTail && (tildeTail[0].startsWith("\n") || this.atLineStart)) {
      return b.length - tildeTail.index;
    }
    return 0;
  }

  private scan(isFinal: boolean): JarvisStreamEvent[] {
    const events: JarvisStreamEvent[] = [];
    while (this.buf.length > 0) {
      if (this.activeFence !== null) {
        const nl = this.buf.indexOf("\n");
        if (nl === -1) {
          if (isFinal) {
            this.emitText(events, this.buf);
            this.buf = "";
            this.activeFence = null;
          } else if (this.buf.length >= MAX_HELD) {
            this.emitText(events, this.buf);
            this.buf = "";
          }
          break;
        }
        const line = this.buf.slice(0, nl + 1);
        const closed = this.isClosingFenceLine(line, this.activeFence);
        this.emitText(events, line);
        this.buf = this.buf.slice(nl + 1);
        if (closed) this.activeFence = null;
        continue;
      }

      const idx = this.findTrigger();
      if (idx === -1) {
        const keep = isFinal ? 0 : this.holdback();
        this.emitText(events, this.buf.slice(0, this.buf.length - keep));
        this.buf = this.buf.slice(this.buf.length - keep);
        break;
      }
      if (idx > 0) {
        this.emitText(events, this.buf.slice(0, idx));
        this.buf = this.buf.slice(idx);
      }
      const res = this.consume(isFinal);
      if (res.kind === "need-more") {
        if (!isFinal && this.buf.length < MAX_HELD) break;
        // Unfinished protocol junk at the very end (or runaway): never show it.
        if (this.buf.startsWith("`") || this.buf.startsWith("~")) {
          this.emitText(events, this.buf);
        }
        this.buf = "";
        break;
      }
      if (res.kind === "literal") {
        this.emitText(events, this.buf.slice(0, res.length));
        this.buf = this.buf.slice(res.length);
        continue;
      }
      for (const ev of res.events) events.push(ev);
      this.buf = this.buf.slice(res.length);
      this.atLineStart = true;
    }
    return events;
  }

  private consume(isFinal: boolean): Consumed {
    const b = this.buf;
    if (b.startsWith("`")) return this.consumeBacktick(isFinal);
    if (b.startsWith("~~~")) return this.consumeTildeFence(isFinal);
    const m = TAG_RE.exec(b);
    if (!m || m.index !== 0) return { kind: "literal", length: 1 };
    return this.consumeTag(m[1] as Tag, isFinal);
  }

  /** Code fences (```` ``` ````) and inline code spans (`` `...` ``) are strictly literal text. */
  private consumeBacktick(isFinal: boolean): Consumed {
    const b = this.buf;
    let tickLen = 0;
    while (tickLen < b.length && b[tickLen] === "`") tickLen += 1;
    // Wait until we see a non-backtick character so we don't misclassify ` as inline when ``` is arriving.
    if (tickLen === b.length) {
      return isFinal ? { kind: "literal", length: b.length } : { kind: "need-more" };
    }
    if (tickLen >= 3) {
      const fence = "`".repeat(tickLen);
      const nl = b.indexOf("\n", tickLen);
      const inlineClose = b.indexOf(fence, tickLen);
      if (inlineClose !== -1 && (nl === -1 || inlineClose < nl)) {
        return { kind: "literal", length: inlineClose + tickLen };
      }
      if (nl === -1) {
        return isFinal ? { kind: "literal", length: b.length } : { kind: "need-more" };
      }
      this.activeFence = { char: "`", len: tickLen };
      return { kind: "literal", length: nl + 1 };
    }

    // Inline code span (1 or 2 backticks): consume until matching ticks on the same paragraph.
    const closer = "`".repeat(tickLen);
    let searchFrom = tickLen;
    while (searchFrom < b.length) {
      const closeIdx = b.indexOf(closer, searchFrom);
      const paraBreak = b.indexOf("\n\n", tickLen);
      if (paraBreak !== -1 && (closeIdx === -1 || paraBreak < closeIdx)) {
        return { kind: "literal", length: tickLen };
      }
      if (closeIdx === -1) {
        if (!isFinal && b.length < 512) return { kind: "need-more" };
        return { kind: "literal", length: tickLen };
      }
      // Make sure we didn't match part of a longer run of backticks.
      let runEnd = closeIdx;
      while (runEnd < b.length && b[runEnd] === "`") runEnd += 1;
      if (runEnd === b.length && !isFinal) return { kind: "need-more" };
      if (runEnd - closeIdx === tickLen) {
        return { kind: "literal", length: closeIdx + tickLen };
      }
      searchFrom = runEnd;
    }
    return !isFinal && b.length < 512
      ? { kind: "need-more" }
      : { kind: "literal", length: tickLen };
  }

  private consumeTildeFence(isFinal: boolean): Consumed {
    const b = this.buf;
    let tildeLen = 0;
    while (tildeLen < b.length && b[tildeLen] === "~") tildeLen += 1;
    if (tildeLen === b.length) {
      return isFinal ? { kind: "literal", length: b.length } : { kind: "need-more" };
    }
    const nl = b.indexOf("\n", tildeLen);
    if (nl === -1) {
      return isFinal ? { kind: "literal", length: b.length } : { kind: "need-more" };
    }
    this.activeFence = { char: "~", len: tildeLen };
    return { kind: "literal", length: nl + 1 };
  }

  private consumeTag(tag: Tag, isFinal: boolean): Consumed {
    const b = this.buf;
    const after = 1 + tag.length;
    if (tag === "TRANSCRIPT") {
      const nl = b.indexOf("\n", after);
      if (nl === -1 && !isFinal) return { kind: "need-more" };
      const lineEnd = nl === -1 ? b.length : nl;
      const transcript = cleanTranscriptText(b.slice(after, lineEnd));
      return {
        kind: "consumed",
        length: nl === -1 ? b.length : nl + 1,
        events: transcript ? [{ type: "transcript", text: transcript }] : [],
      };
    }
    if (tag === "ANSWER") {
      let k = after;
      while (k < b.length && /[ \t:]/.test(b[k]!)) k += 1;
      if (k < b.length && b[k] === "\n") k += 1;
      return { kind: "consumed", length: k, events: [] };
    }
    // Skip spaces, an optional colon, up to two line breaks and an optional ``` fence.
    let k = after;
    let newlines = 0;
    while (k < b.length) {
      const ch = b[k]!;
      if (ch === "\n") {
        newlines += 1;
        if (newlines > 2) break;
      } else if (!/[ \t\r:]/.test(ch)) {
        break;
      }
      k += 1;
    }
    if (k >= b.length && !isFinal) return { kind: "need-more" };
    if (!isFinal && b.length - k < 3 && "```".startsWith(b.slice(k))) {
      return { kind: "need-more" };
    }
    let fenced = false;
    if (b.startsWith("```", k)) {
      const headerEnd = b.indexOf("\n", k + 3);
      if (headerEnd === -1)
        return isFinal ? { kind: "consumed", length: b.length, events: [] } : { kind: "need-more" };
      fenced = true;
      k = headerEnd + 1;
      while (k < b.length && /\s/.test(b[k]!)) k += 1;
      if (k >= b.length && !isFinal) return { kind: "need-more" };
    }
    if (b[k] !== "{") {
      // A tag without a JSON body.
      if (tag === "DELEGATE") {
        const nl = b.indexOf("\n", after);
        if (nl === -1 && !isFinal) return { kind: "need-more" };
        const lineEnd = nl === -1 ? b.length : nl;
        const task = b.slice(after, lineEnd).trim();
        const d = delegateDirective({ task }, this.defaultBotId);
        return {
          kind: "consumed",
          length: nl === -1 ? b.length : nl + 1,
          events: d ? [{ type: "directive", directive: d }] : [],
        };
      }
      const simple =
        tag === "CONVERSE"
          ? ({ kind: "converse" } as const)
          : tag === "LOOK_AGAIN"
            ? ({ kind: "look_again" } as const)
            : null;
      let len = after;
      while (len < b.length && /[ \t:]/.test(b[len]!)) len += 1;
      return {
        kind: "consumed",
        length: len,
        events: simple ? [{ type: "directive", directive: simple }] : [],
      };
    }
    const end = findBalancedJsonEnd(b, k);
    if (end === -1) {
      return isFinal ? { kind: "consumed", length: b.length, events: [] } : { kind: "need-more" };
    }
    let length = end + 1;
    if (fenced) {
      let j = length;
      while (j < b.length && /\s/.test(b[j]!)) j += 1;
      if (!isFinal && "```".startsWith(b.slice(j, j + 3)) && b.length - j < 3) {
        return { kind: "need-more" };
      }
      if (b.startsWith("```", j)) length = j + 3;
    }
    const parsed = rec(parseLenientJson(b.slice(k, end + 1)));
    const events = parsed ? this.eventsForTag(tag, parsed) : [];
    return { kind: "consumed", length: length + trailingNewlineLength(b, length), events };
  }

  private eventsForTag(tag: Tag, r: Record<string, unknown>): JarvisStreamEvent[] {
    const d = this.defaultBotId;
    let directive: JarvisDirective | null = null;
    switch (tag) {
      case "ACTION": {
        if (Array.isArray(r["steps"])) {
          directive = normalizePlanDirective(r);
        } else {
          const action = normalizeComputerAction(r);
          const expect = normalizeStepExpect(r["expect"]);
          directive = action ? { kind: "action", action, ...(expect ? { expect } : {}) } : null;
        }
        break;
      }
      case "PLAN":
        directive = normalizePlanDirective(r);
        break;
      case "DELEGATE":
        directive = delegateDirective(r, d);
        break;
      case "OPEN_WORK":
        directive = openWorkDirective(r, d);
        break;
      case "VISUAL":
        directive = visualDirective(r, d);
        break;
      case "CARD": {
        const card = normalizeRichCard(r);
        return card ? [{ type: "card", card }] : [];
      }
      case "CONVERSE":
        directive = { kind: "converse" };
        break;
      case "LOOK_AGAIN":
        directive = { kind: "look_again" };
        break;
      case "FINISH":
        directive = directiveFromToolCall("finish", r, { defaultBotId: d });
        break;
      default:
        break;
    }
    return directive ? [{ type: "directive", directive }] : [];
  }
}

function trailingNewlineLength(text: string, from: number): number {
  let k = from;
  while (k < text.length && (text[k] === " " || text[k] === "\t")) k += 1;
  if (text[k] === "\r") k += 1;
  if (text[k] === "\n") return k + 1 - from;
  return 0;
}

/** Tidies what is left after markers were pulled out ("Открою Gmail сейчас: " → "Открою Gmail сейчас."). */
export function tidyReplyText(text: string): string {
  return text
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .replace(/\s*[:—–-]+\s*$/u, "")
    .trim();
}

/**
 * Non-streaming: everything a model wrote, split into the human text and the
 * directives/cards hidden in it. Use before showing, saving or recording text.
 */
export function stripJarvisProtocol(
  text: string,
  options?: { readonly defaultBotId?: string },
): {
  readonly text: string;
  readonly directives: readonly JarvisDirective[];
  readonly cards: readonly JarvisRichCard[];
} {
  const parser = new JarvisProtocolParser({ defaultBotId: options?.defaultBotId ?? "" });
  const events = [...parser.push(text), ...parser.flush()];
  let out = "";
  const directives: JarvisDirective[] = [];
  const cards: JarvisRichCard[] = [];
  for (const ev of events) {
    if (ev.type === "delta") out += ev.text;
    else if (ev.type === "directive") directives.push(ev.directive);
    else if (ev.type === "card") cards.push(ev.card);
  }
  // Old saved records: "… [Executed on Mac: …]" belongs to the journal, not the text.
  out = out.replace(/\s*\[Executed on Mac:[^\]]*\]/g, "");
  return { text: tidyReplyText(out), directives, cards };
}

/** Accumulates streamed OpenAI-style `delta.tool_calls` fragments by index. */
export class JarvisToolCallAssembler {
  private readonly calls = new Map<number, { name: string; args: string; emitted: boolean }>();

  /** Feeds one `delta.tool_calls` array; returns calls that are now complete (a later index started). */
  push(
    fragments: ReadonlyArray<{
      readonly index?: number;
      readonly function?: { readonly name?: string | null; readonly arguments?: string | null };
    }>,
  ): Array<{ readonly name: string; readonly args: string }> {
    let maxIndex = -1;
    for (const frag of fragments) {
      const index = typeof frag.index === "number" ? frag.index : this.calls.size;
      maxIndex = Math.max(maxIndex, index);
      const existing = this.calls.get(index) ?? { name: "", args: "", emitted: false };
      if (frag.function?.name) existing.name += frag.function.name;
      if (frag.function?.arguments) existing.args += frag.function.arguments;
      this.calls.set(index, existing);
    }
    const ready: Array<{ name: string; args: string }> = [];
    for (const [index, call] of [...this.calls.entries()].toSorted((a, b) => a[0] - b[0])) {
      if (index < maxIndex && !call.emitted && call.name) {
        call.emitted = true;
        ready.push({ name: call.name, args: call.args });
      }
    }
    return ready;
  }

  /** Everything not yet returned, in call order. */
  finish(): Array<{ readonly name: string; readonly args: string }> {
    const ready: Array<{ name: string; args: string }> = [];
    for (const [, call] of [...this.calls.entries()].toSorted((a, b) => a[0] - b[0])) {
      if (!call.emitted && call.name) {
        call.emitted = true;
        ready.push({ name: call.name, args: call.args });
      }
    }
    return ready;
  }
}
