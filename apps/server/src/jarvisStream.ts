/**
 * jarvisStream — Ultra-fast streaming perception, workspace-aware Q&A, bot
 * delegation, and safe desktop-action routing for Uno Work's Quick Bar.
 *
 * Streams SSE events over `POST /api/uno/jarvis/stream` directly from the
 * Uno AI Gateway (`stream: true`) using a zero-wait control-line prefix
 * protocol (`@TRANSCRIPT`, `@ANSWER`, `@DELEGATE`, `@ACTION`), achieving
 * sub-second time-to-first-token on simple questions while keeping the API
 * key strictly server-side.
 *
 * @module jarvisStream
 */
import type {
  DesktopAxNode,
  DesktopComputerAction,
  DesktopComputerPlan,
} from "@t3tools/contracts";
import { Effect, Stream } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/unstable/http";

import { ServerAuth } from "./auth/Services/ServerAuth.ts";
import { readGatewayErrorMessage } from "./manager/telegramTranscription.ts";
import { ServerSettingsService } from "./serverSettings.ts";
import { audioFormatFromMime, supportsNativeAudioVision } from "./unoPerceive.ts";
import { normalizeScreenMimeType } from "./unoScreenDescribe.ts";
import { resolveUnoGatewayCredentials } from "./unoStageGateway.ts";

/**
 * Fast, genuinely smart default model for Jarvis text/vision/planning (~530 ms TTFT).
 * Voice is transcribed first via Whisper (`openai/whisper-large-v3`) so this model
 * always receives clean text and never drops transcripts or multi-turn memory.
 */
export const DEFAULT_JARVIS_MODEL = "anthropic/claude-haiku-5.5";
/** Multimodal fallback used only if streaming STT and `/audio/transcriptions` are unavailable. */
export const AUDIO_FALLBACK_JARVIS_MODEL = "google/gemini-3.1-flash";
export const JARVIS_STT_MODEL = "openai/whisper-large-v3";
export const JARVIS_STREAM_PATH = "/api/uno/jarvis/stream";

const STREAM_TIMEOUT_MS = 32_000;
const STT_TIMEOUT_MS = 20_000;
const MAX_TEXT_CHARS = 12_000;
const MAX_RECENT_TURNS = 16;

export interface JarvisContextBot {
  readonly id: string;
  readonly name: string;
  readonly role?: string | undefined;
  readonly runningCount?: number | undefined;
  readonly waitingCount?: number | undefined;
}

export interface JarvisContextTask {
  readonly botId: string;
  readonly botName: string;
  readonly title: string;
  readonly status: string;
  readonly summary?: string | undefined;
}

export interface JarvisContextTurn {
  readonly role: "user" | "assistant";
  readonly text: string;
}

export interface JarvisWorkspaceContextPayload {
  readonly activeBotId?: string | undefined;
  readonly activeBotName?: string | undefined;
  readonly frontmostApp?: string | undefined;
  readonly frontmostWindowTitle?: string | undefined;
  readonly axTree?: readonly DesktopAxNode[] | undefined;
  readonly canControlMac?: boolean | undefined;
  readonly accessibilityGranted?: boolean | undefined;
  readonly screenGranted?: boolean | undefined;
  readonly permissionAppName?: string | undefined;
  readonly bots?: readonly JarvisContextBot[] | undefined;
  readonly activeTasks?: readonly JarvisContextTask[] | undefined;
  readonly needsYou?: readonly JarvisContextTask[] | undefined;
  readonly recentTurns?: readonly JarvisContextTurn[] | undefined;
  /** Extension slot for the orchestrator session's richer task/microthread state. */
  readonly orchestratorState?: string | undefined;
}

export interface JarvisExecutedStepSummary {
  readonly summary: string;
  readonly ok: boolean;
  readonly output?: string | undefined;
  readonly error?: string | undefined;
  readonly permission?: string | undefined;
}

export interface JarvisLoopContinuation {
  readonly goal: string;
  readonly round: number;
  readonly executedSteps: readonly JarvisExecutedStepSummary[];
}

export interface JarvisStreamRequestPayload {
  readonly text?: string | undefined;
  readonly audioBase64?: string | undefined;
  readonly audioMimeType?: string | undefined;
  readonly language?: string | undefined;
  readonly imageBase64?: string | undefined;
  readonly imageMimeType?: string | undefined;
  readonly sourceTitle?: string | undefined;
  readonly model?: string | undefined;
  readonly context?: JarvisWorkspaceContextPayload | undefined;
  /** Present on observe → plan → act → observe loop iterations after executing a step. */
  readonly continuation?: JarvisLoopContinuation | undefined;
}

export interface JarvisRichCardLink {
  readonly label: string;
  readonly url: string;
  readonly description?: string | undefined;
}

export interface JarvisRichCardOption {
  readonly label: string;
  readonly value?: string | undefined;
  readonly description?: string | undefined;
  readonly recommended?: boolean | undefined;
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
      readonly summary?: string | undefined;
      readonly items?: readonly string[] | undefined;
      readonly links?: readonly JarvisRichCardLink[] | undefined;
      readonly imageUrl?: string | undefined;
      readonly imageAlt?: string | undefined;
    };

export type JarvisDirective =
  | { readonly kind: "answer" }
  | {
      readonly kind: "delegate";
      readonly botId: string;
      readonly task: string;
      readonly screenSummary?: string | undefined;
    }
  | {
      readonly kind: "action";
      readonly action: DesktopComputerAction;
    }
  | {
      readonly kind: "plan";
      readonly plan: DesktopComputerPlan;
    }
  | {
      readonly kind: "open_work";
      readonly botId?: string | undefined;
      readonly focus?: "chat" | "panel" | undefined;
      readonly reason?: string | undefined;
    }
  | {
      readonly kind: "visual";
      readonly id: string;
      readonly visualKind: "image" | "html" | "diagram";
      readonly title: string;
      readonly prompt?: string | undefined;
      readonly html?: string | undefined;
      readonly openWork?: boolean | undefined;
      readonly botId?: string | undefined;
    };

export type JarvisStreamEvent =
  | { readonly type: "meta"; readonly model: string; readonly ttftMs: number }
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
  | { readonly type: "error"; readonly message: string };

const TIME_PREPOSITION_BEFORE_RE = /(?:^|[\s,(])(?:at|by|from|until|till|around|в|во|на|с|до|к)\s*$/iu;

export function cleanTranscriptText(raw: string): string {
  let text = raw
    .replace(/\[\s*\d{1,2}:\d{2}(?::\d{2})?\s*\]/g, " ")
    .replace(/^\s*00:\d{2}(?::\d{2})?(?:\s+|$)/g, "");
  const trailing = /\s+00:\d{2}(?::\d{2})?\s*$/.exec(text);
  if (trailing) {
    const prefix = text.slice(0, trailing.index);
    if (!TIME_PREPOSITION_BEFORE_RE.test(prefix)) {
      text = prefix;
    }
  }
  return text.replace(/\s+/g, " ").trim();
}

function trimString(value: unknown, maxLen: number): string {
  return typeof value === "string" ? value.trim().slice(0, maxLen) : "";
}

function normalizeComputerAction(
  raw: Record<string, unknown>,
  defaultApp?: string,
): DesktopComputerAction | null {
  const rawType = trimString(raw["type"] ?? raw["do"], 40);
  const confirm =
    raw["confirm"] === true || trimString(raw["risk"], 30).toLowerCase() === "irreversible"
      ? true
      : undefined;
  const reason = trimString(raw["reason"], 240) || undefined;
  const app = trimString(raw["app"], 120) || defaultApp || undefined;

  if (rawType === "open_app" && app) {
    return {
      type: "open_app",
      app,
      ...(confirm !== undefined ? { confirm } : {}),
      ...(reason ? { reason } : {}),
    };
  }
  if (rawType === "open_url") {
    const url = trimString(raw["url"], 1500);
    if (!url || !/^https?:\/\//i.test(url)) return null;
    return {
      type: "open_url",
      url,
      ...(confirm !== undefined ? { confirm } : {}),
      ...(reason ? { reason } : {}),
    };
  }
  if ((rawType === "focus_window" || rawType === "focus_app") && app) {
    const target = trimString(raw["target"], 180) || undefined;
    return {
      type: "focus_window",
      app,
      ...(target ? { target } : {}),
      ...(confirm !== undefined ? { confirm } : {}),
      ...(reason ? { reason } : {}),
    };
  }
  if (rawType === "type_text" || rawType === "type") {
    const text = typeof raw["text"] === "string" ? raw["text"].slice(0, 4000) : "";
    if (!text) return null;
    return {
      type: "type_text",
      text,
      ...(app ? { app } : {}),
      ...(confirm !== undefined ? { confirm } : {}),
      ...(reason ? { reason } : {}),
    };
  }
  if (rawType === "press_key") {
    const key = trimString(raw["key"], 40);
    if (!key) return null;
    const rawMods = Array.isArray(raw["modifiers"]) ? raw["modifiers"] : [];
    const allowedMods = new Set(["command", "shift", "option", "control"]);
    const modifiers = rawMods
      .filter((m): m is "command" | "shift" | "option" | "control" => typeof m === "string" && allowedMods.has(m));
    return {
      type: "press_key",
      key,
      ...(modifiers.length > 0 ? { modifiers } : {}),
      ...(app ? { app } : {}),
      ...(confirm !== undefined ? { confirm } : {}),
      ...(reason ? { reason } : {}),
    };
  }
  if (rawType === "click_element" || rawType === "press") {
    const rawTarget = raw["target"];
    let target = trimString(rawTarget, 180);
    let role: string | undefined;
    if (!target && rawTarget && typeof rawTarget === "object") {
      const targetRec = rawTarget as Record<string, unknown>;
      target = trimString(targetRec["name"], 180);
      role = trimString(targetRec["role"], 40) || undefined;
    }
    if (!target) return null;
    return {
      type: "click_element",
      target,
      ...(role ? { role } : {}),
      ...(app ? { app } : {}),
      ...(confirm !== undefined ? { confirm } : {}),
      ...(reason ? { reason } : {}),
    };
  }
  if (
    rawType === "highlight_element" ||
    rawType === "annotate_screen" ||
    rawType === "highlight_on_screen"
  ) {
    const rawTarget = raw["target"];
    let target = trimString(rawTarget, 180);
    if (!target && rawTarget && typeof rawTarget === "object") {
      target = trimString((rawTarget as Record<string, unknown>)["name"], 180);
    }
    const rawRect = raw["rect"];
    let rect:
      | { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
      | undefined;
    if (rawRect && typeof rawRect === "object") {
      const r = rawRect as Record<string, unknown>;
      const rx = Number(r["x"]);
      const ry = Number(r["y"]);
      const rw = Number(r["width"] ?? r["w"]);
      const rh = Number(r["height"] ?? r["h"]);
      if (
        Number.isFinite(rx) &&
        Number.isFinite(ry) &&
        Number.isFinite(rw) &&
        Number.isFinite(rh) &&
        rw > 4 &&
        rh > 4
      ) {
        rect = { x: Math.round(rx), y: Math.round(ry), width: Math.round(rw), height: Math.round(rh) };
      }
    }
    if (!target && !rect) return null;
    const label = trimString(raw["label"] ?? raw["text"], 140) || undefined;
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
      ...(confirm !== undefined ? { confirm } : {}),
      ...(reason ? { reason } : {}),
    };
  }
  if (rawType === "clear_annotations") {
    return {
      type: "clear_annotations",
      ...(confirm !== undefined ? { confirm } : {}),
      ...(reason ? { reason } : {}),
    };
  }
  if (rawType === "run_shell" || rawType === "mac_shell" || rawType === "shell") {
    const command = trimString(raw["command"] ?? raw["cmd"], 2_000);
    if (!command) return null;
    const cwd = trimString(raw["cwd"], 500) || undefined;
    return {
      type: "run_shell",
      command,
      ...(cwd ? { cwd } : {}),
      ...(confirm !== undefined ? { confirm } : {}),
      ...(reason ? { reason } : {}),
    };
  }
  return null;
}

function normalizeComputerPlan(raw: Record<string, unknown>): DesktopComputerPlan | null {
  const rawSteps = Array.isArray(raw["steps"]) ? raw["steps"] : [];
  if (rawSteps.length === 0) return null;
  const planApp = trimString(raw["app"], 120) || undefined;
  const goal = trimString(raw["goal"], 240) || undefined;
  const done = typeof raw["done"] === "boolean" ? raw["done"] : undefined;
  const steps: DesktopComputerAction[] = [];
  for (const step of rawSteps.slice(0, 8)) {
    if (!step || typeof step !== "object") continue;
    const normalized = normalizeComputerAction(step as Record<string, unknown>, planApp);
    if (normalized) steps.push(normalized);
  }
  if (steps.length === 0) return null;
  const planId = trimString(raw["plan_id"] ?? raw["planId"], 80) || `plan-${Date.now()}`;
  return {
    planId,
    ...(planApp ? { app: planApp } : {}),
    ...(goal ? { goal } : {}),
    ...(done !== undefined ? { done } : {}),
    steps,
  };
}

function normalizeRichCard(raw: Record<string, unknown>): JarvisRichCard | null {
  const kind = trimString(raw["kind"], 30).toLowerCase();
  const id = trimString(raw["id"], 80) || `card-${Date.now()}`;
  if (kind === "choice") {
    const question = trimString(raw["question"] ?? raw["title"], 300);
    const rawOpts = Array.isArray(raw["options"]) ? raw["options"] : [];
    const options: JarvisRichCardOption[] = [];
    for (const item of rawOpts.slice(0, 6)) {
      if (typeof item === "string" && item.trim()) {
        options.push({ label: item.trim().slice(0, 120) });
      } else if (item && typeof item === "object") {
        const rec = item as Record<string, unknown>;
        const label = trimString(rec["label"] ?? rec["title"], 120);
        if (!label) continue;
        const value = trimString(rec["value"], 240) || undefined;
        const description = trimString(rec["description"], 200) || undefined;
        const recommended = rec["recommended"] === true ? true : undefined;
        options.push({
          label,
          ...(value ? { value } : {}),
          ...(description ? { description } : {}),
          ...(recommended ? { recommended } : {}),
        });
      }
    }
    if (!question || options.length === 0) return null;
    return { kind: "choice", id, question, options };
  }

  if (kind === "report" || kind === "links" || kind === "image" || kind === "list") {
    const title = trimString(raw["title"], 200) || "Preview";
    const summary = trimString(raw["summary"], 400) || undefined;
    const rawItems = Array.isArray(raw["items"]) ? raw["items"] : [];
    const items = rawItems
      .map((entry) => trimString(entry, 240))
      .filter((entry) => entry.length > 0)
      .slice(0, 8);
    const rawLinks = Array.isArray(raw["links"]) ? raw["links"] : [];
    const links: JarvisRichCardLink[] = [];
    for (const item of rawLinks.slice(0, 6)) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const url = trimString(rec["url"] ?? rec["href"], 1500);
      if (!url || !/^https?:\/\//i.test(url)) continue;
      const label = trimString(rec["label"] ?? rec["title"], 120) || url;
      const description = trimString(rec["description"], 180) || undefined;
      links.push({ label, url, ...(description ? { description } : {}) });
    }
    const rawImage = trimString(raw["imageUrl"] ?? raw["image"], 1500);
    const imageUrl =
      rawImage && (/^https?:\/\//i.test(rawImage) || rawImage.startsWith("data:image/"))
        ? rawImage
        : undefined;
    const imageAlt = trimString(raw["imageAlt"] ?? raw["alt"], 160) || undefined;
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

export function buildJarvisSystemPrompt(
  context: JarvisWorkspaceContextPayload | undefined,
  options: { readonly hasAudio: boolean; readonly hasImage: boolean },
): string {
  const lines: string[] = [
    "You are Jarvis, the fast, genuinely smart voice/text front-end of Uno Work on desktop.",
    "You are part of an ongoing real conversation with the user inside their active bot. ALWAYS read and rely on the previous turns (including `[Executed on Mac: ...]` results) so follow-ups like 'почему ты ничего не сделал?' or 'открой вторую' make full sense.",
    "Be concise, natural, smart, and helpful. Always respond in the user's language (Russian if they speak/write Russian, English if English).",
    "",
    "OUTPUT PROTOCOL (strict — never wrap directives in markdown code fences):",
  ];

  if (options.hasAudio) {
    lines.push(
      "Line 1 MUST be: @TRANSCRIPT <exact verbatim words the user spoke, plain text only, NO timestamps like 00:00>",
      "Next lines: ONE OR MORE directive lines from below (you CAN combine hands in parallel — e.g. @PLAN + @DELEGATE, or @OPEN_WORK + @VISUAL), optionally @CARD {...}, then your concise prose response:",
    );
  } else {
    lines.push(
      "Start with ONE OR MORE directive lines from below (you CAN combine multiple hands in ONE turn — e.g. @PLAN + @DELEGATE, or @OPEN_WORK + @VISUAL), optionally @CARD {...}, then your concise prose response:",
    );
  }

  lines.push(
    "4-HAND PARALLEL ROUTING (Uno Work Fluid Computer):",
    "Choose the fastest, cleanest hand — OR combine multiple hands simultaneously in one response!",
    "1) @ANSWER",
    "   Direct conversation, explanations, quick answers, status of bots/microthreads/tasks from WORKSPACE CONTEXT & screen.",
    '2) @DELEGATE {"botId":"<id>","task":"<clear self-contained task including relevant prior context>","screenSummary":"<brief factual screen context if image attached, else empty>"}',
    "   HAND 3 (Cloud Microthread / Bot): Use for coding, multi-file edits, deep research, inbox/docs/memory/deploy/cloud computer work, or when the user names a bot ('скажи Куперу…'). Can be emitted ALONGSIDE @PLAN/@ACTION/@OPEN_WORK/@VISUAL!",
    '3) @OPEN_WORK {"botId":"<id>","focus":"chat"|"panel","reason":"<short reason>"}',
    "   HAND 4a (Fluid Handoff): Reveals the Uno Work window right on that bot's chat/workspace while keeping the pill alive so you can keep talking seamlessly.",
    '4) @VISUAL {"kind":"image"|"html"|"diagram","title":"<short title>","prompt":"<clear visual/image description>","html":"<optional inline HTML/SVG for instant render>","openWork":true,"botId":"<id>"}',
    "   HAND 4b (Live Visual Canvas): Draws an image, interactive HTML preview, or SVG diagram on the fly right in the pill AND in Uno Work's right panel while you talk! Use `kind:\"image\"` with a vivid `prompt` when the user asks to draw/generate a picture; use `kind:\"diagram\"` or `kind:\"html\"` (with inline `html` or `prompt`) for live charts, architecture diagrams, mockups, or tables.",
  );

  if (context?.canControlMac) {
    lines.push(
      '5) @ACTION {"type":"highlight_element"|"clear_annotations"|"run_shell"|"open_app"|"open_url"|"focus_window"|"type_text"|"press_key"|"click_element","app":"<mac app>","url":"<https://...>","command":"<for run_shell>","cwd":"<optional dir>","text":"<for type_text>","key":"<for press_key>","modifiers":["command"],"target":"<UI element label>","label":"<callout text for highlight_element>","rect":{"x":100,"y":100,"width":200,"height":40},"durationMs":8000,"confirm":false,"reason":"<short reason>"}',
      '6) @PLAN {"plan_id":"p1","goal":"<end goal>","done":true|false,"app":"<mac app>","steps":[{"do":"highlight_element","app":"Safari","target":"Settings","label":"Настройки здесь"},{"do":"run_shell","command":"git status -s"}]}',
      "   HAND 1 (On-Screen Glass Annotations & GUI): When guiding or pointing something out ('покажи где', 'где кнопка', 'обведи'), use `highlight_element` (glass ring + callout WITHOUT clicking or stealing focus!). Use `clear_annotations` to remove highlights. For web services (Gmail -> https://mail.google.com, Yandex Mail, GitHub, Calendar, YouTube), prefer `open_url` directly with `done: true`.",
      "   HAND 2 (Silent Background Mac Shell — `run_shell`): Whenever a local Mac check or command is faster via CLI (e.g. `git status`, `git diff`, `git log -n 5`, `lsof -i :3000`, `ps`, `ls`, `rg`, reading logs, checking versions), use `run_shell` silently in the background — NEVER open Terminal.app or hijack the mouse for CLI tasks! Read-only checks execute immediately; any mutating/destructive/install/push/kill command will ask 1-click confirmation in the pill.",
      "   MULTI-STEP LOOP: For goals needing observation after an action or `run_shell` output, set `done: false` — the client will execute the step(s), capture the shell output / refreshed window, and call you back to finish the answer.",
      context.accessibilityGranted === false
        ? `   ACCESSIBILITY STATUS: Accessibility is currently OFF on this Mac. \`open_url\`, \`open_app\`, \`run_shell\`, and coordinate-based \`highlight_element\` work right now without Accessibility! Only avoid AX \`click_element\`/\`type_text\`/\`press_key\` unless required (if required, explain in 1 concise sentence that ${context.permissionAppName || "Uno Work"} needs Accessibility permission in macOS Settings).`
        : "   ACCESSIBILITY STATUS: Accessibility is GRANTED — you can highlight elements, click elements, type text, press keys, and inspect the active window UI tree.",
      context.screenGranted === false
        ? `   SCREEN VISIBILITY STATUS: Screen Recording is OFF on this Mac. NEVER say "я не вижу твой компьютер", "скриншот не приложен", or "пришлите скрин" — if the user asks what is on their screen or computer and no screenshot is attached, reply in ONE short sentence: "Чтобы я видел экран, разреши запись экрана для ${context.permissionAppName || "Uno Work"} в настройках macOS."`
        : "   SCREEN VISIBILITY STATUS: Screen visibility is available (use attached screen image, active app/window title, and AX tree directly; never ask the user to manually upload a screenshot).",
      "   HUMAN LANGUAGE ONLY: NEVER show internal identifiers, env var names, or error codes (such as UNO_API_NOT_CONFIGURED, UNO_CONNECT_URL, UNO_CONNECT_KEY, computer:10, tsk_..., step limits, or stack traces) in your reply. Always explain in plain human words.",
      "   SAFETY: NEVER target password/payment fields or dump credentials/secrets. Set confirm=true (or risk='irreversible') for ANY irreversible action (Send/Отправить/Submit/Delete/Удалить/Pay/Оплатить/Publish/Опубликовать/Close/Quit, Return/Enter in a chat/form, or mutating/destructive shell commands). Write a crisp 1-sentence note after the directive(s).",
    );
  }

  lines.push(
    'OPTIONAL RICH CARD (place on the line right after the directive when structured choices, links, or a short visual summary make the answer genuinely better):',
    '   @CARD {"kind":"choice","question":"<short question>","options":[{"label":"<option>","recommended":true},{"label":"<option 2>"}]}',
    '   @CARD {"kind":"report","title":"<short title>","summary":"<1 line>","items":["<bullet 1>","<bullet 2>"],"links":[{"label":"<site>","url":"https://..."}]}',
    "   Use @CARD sparingly: when offering 2–4 concrete next choices (e.g. which mail provider, which bot/action) or presenting clickable links / a compact summary list.",
  );

  lines.push("", "WORKSPACE CONTEXT:");
  if (context?.frontmostApp) {
    lines.push(
      `- Active Mac app right before summon: ${context.frontmostApp}${context.frontmostWindowTitle ? ` (${context.frontmostWindowTitle})` : ""}`,
    );
  }
  if (context?.axTree && context.axTree.length > 0) {
    const compactTree = context.axTree
      .slice(0, 60)
      .map((n) => `[${n.role}] ${n.name}${n.value ? `="${n.value}"` : ""}`)
      .join(" | ");
    lines.push(`- Active window UI elements: ${compactTree}`);
  }
  if (context?.activeBotName || context?.activeBotId) {
    lines.push(
      `- YOU ARE CURRENTLY SPEAKING AS: "${context.activeBotName ?? context.activeBotId}" (id: ${context.activeBotId ?? "unknown"}). Stay strictly in this bot's identity; never confuse yourself with another bot even if past turns mention another bot.`,
    );
  }
  if (context?.bots && context.bots.length > 0) {
    const botLines = context.bots.map((bot) => {
      const counts = [
        bot.runningCount ? `${bot.runningCount} running` : null,
        bot.waitingCount ? `${bot.waitingCount} waiting for user` : null,
      ]
        .filter(Boolean)
        .join(", ");
      return `  * ${bot.name} (id: ${bot.id})${bot.role ? ` — ${bot.role}` : ""}${counts ? ` [${counts}]` : ""}`;
    });
    lines.push("- Available bots:", ...botLines);
  } else {
    lines.push(
      '- Bots backend status: UNAVAILABLE right now. Do NOT invent bot names and do NOT ask which bot to pick. Answer quick questions and execute Mac actions directly. If the user asks to delegate a task to a bot or inspect bot history/tasks, reply strictly with one short line: "Боты сейчас недоступны, попробую позже" (or in English: "Bots are unavailable right now, I\'ll try later") and do NOT emit @DELEGATE.',
    );
  }
  if (context?.needsYou && context.needsYou.length > 0) {
    lines.push(
      "- Waiting for user ('Needs you'):",
      ...context.needsYou.slice(0, 8).map(
        (item) => `  * [${item.botName}] ${item.title}${item.summary ? ` — ${item.summary}` : ""}`,
      ),
    );
  } else {
    lines.push("- Waiting for user ('Needs you'): none");
  }
  if (context?.activeTasks && context.activeTasks.length > 0) {
    lines.push(
      "- Active running bot tasks:",
      ...context.activeTasks.slice(0, 10).map(
        (task) => `  * [${task.botName}] (${task.status}) ${task.title}${task.summary ? ` — ${task.summary}` : ""}`,
      ),
    );
  } else {
    lines.push("- Active running bot tasks: none right now");
  }
  if (context?.orchestratorState?.trim()) {
    lines.push("- Orchestrator state:", context.orchestratorState.trim().slice(0, 2000));
  }

  return lines.join("\n");
}

function findBalancedJsonObjectEnd(text: string, openBraceIndex: number): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = openBraceIndex; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

const INLINE_CONTROL_TAGS = ["@CARD", "@OPEN_WORK", "@VISUAL"] as const;
const MAX_INLINE_TAG_LEN = 10; // "@OPEN_WORK".length

/**
 * Parses model tokens incrementally so control headers (`@TRANSCRIPT`,
 * `@ANSWER`, `@DELEGATE`, `@ACTION`, `@PLAN`, `@OPEN_WORK`, `@VISUAL`, `@CARD`)
 * can be emitted cleanly — INCLUDING multiple parallel directives in one turn —
 * while all remaining prose streams with zero unnecessary buffering.
 */
export class JarvisDirectiveStreamParser {
  private readonly defaultBotId: string;
  private readonly expectTranscript: boolean;
  private buffer = "";
  private proseTail = "";
  private inProse = false;
  private anyDirectiveEmitted = false;
  private transcriptParts: string[] = [];
  private transcriptFlushed = false;

  constructor(options: { readonly defaultBotId: string; readonly expectTranscript: boolean }) {
    this.defaultBotId = options.defaultBotId;
    this.expectTranscript = options.expectTranscript;
  }

  private flushTranscriptIfPending(events: JarvisStreamEvent[]): void {
    if (this.transcriptFlushed) return;
    const joined = this.transcriptParts.join(" ").replace(/\s+/g, " ").trim();
    if (joined) {
      this.transcriptFlushed = true;
      events.push({ type: "transcript", text: joined });
    }
  }

  private emitInlineTag(
    tag: (typeof INLINE_CONTROL_TAGS)[number],
    jsonText: string,
    events: JarvisStreamEvent[],
  ): void {
    if (tag === "@CARD") {
      const card = this.parseCardLine(jsonText);
      if (card) events.push({ type: "card", card });
      return;
    }
    if (tag === "@OPEN_WORK") {
      const directive = this.parseOpenWorkLine(jsonText);
      if (directive) events.push({ type: "directive", directive });
      return;
    }
    if (tag === "@VISUAL") {
      const directive = this.parseVisualLine(jsonText);
      if (directive) events.push({ type: "directive", directive });
    }
  }

  private emitProse(chunk: string, events: JarvisStreamEvent[], isFinal = false): void {
    if (chunk) {
      this.proseTail += chunk;
    }
    while (this.proseTail.length > 0) {
      const atIdx = this.proseTail.indexOf("@");
      if (atIdx === -1) {
        events.push({ type: "delta", text: this.proseTail });
        this.proseTail = "";
        return;
      }
      if (atIdx > 0) {
        events.push({ type: "delta", text: this.proseTail.slice(0, atIdx) });
        this.proseTail = this.proseTail.slice(atIdx);
      }

      // proseTail now starts with "@": check if it could be @CARD, @OPEN_WORK, or @VISUAL.
      const matchedTag = INLINE_CONTROL_TAGS.find((tag) => this.proseTail.startsWith(tag));
      if (!matchedTag) {
        const couldBePrefix =
          this.proseTail.length < MAX_INLINE_TAG_LEN &&
          INLINE_CONTROL_TAGS.some((tag) => tag.startsWith(this.proseTail));
        if (couldBePrefix) {
          if (!isFinal) return;
          events.push({ type: "delta", text: this.proseTail });
          this.proseTail = "";
          return;
        }
        events.push({ type: "delta", text: "@" });
        this.proseTail = this.proseTail.slice(1);
        continue;
      }

      const tagLen = matchedTag.length;
      if (this.proseTail.length === tagLen) {
        if (!isFinal) return;
        events.push({ type: "delta", text: this.proseTail });
        this.proseTail = "";
        return;
      }

      const nextChar = this.proseTail[tagLen]!;
      if (!/[\s{]/.test(nextChar)) {
        events.push({ type: "delta", text: matchedTag });
        this.proseTail = this.proseTail.slice(tagLen);
        continue;
      }

      let braceIdx = tagLen;
      while (braceIdx < this.proseTail.length && /\s/.test(this.proseTail[braceIdx]!)) {
        braceIdx += 1;
      }
      if (braceIdx >= this.proseTail.length) {
        if (!isFinal) return;
        events.push({ type: "delta", text: this.proseTail });
        this.proseTail = "";
        return;
      }
      if (this.proseTail[braceIdx] !== "{") {
        events.push({ type: "delta", text: matchedTag });
        this.proseTail = this.proseTail.slice(tagLen);
        continue;
      }

      const endIdx = findBalancedJsonObjectEnd(this.proseTail, braceIdx);
      if (endIdx === -1) {
        if (!isFinal && this.proseTail.length < 16_384) {
          return;
        }
        this.emitInlineTag(matchedTag, this.proseTail.slice(braceIdx), events);
        this.proseTail = "";
        return;
      }

      this.emitInlineTag(matchedTag, this.proseTail.slice(braceIdx, endIdx + 1), events);
      this.proseTail = this.proseTail.slice(endIdx + 1).replace(/^[ \t]*\r?\n?/, "");
    }
  }

  private tryHandleControlLine(rawLine: string, events: JarvisStreamEvent[]): "handled" | "inline-answer" | "not-control" {
    if (rawLine.startsWith("@TRANSCRIPT")) {
      const transcript = cleanTranscriptText(rawLine.slice("@TRANSCRIPT".length));
      if (transcript) {
        this.transcriptParts.push(transcript);
      }
      return "handled";
    }
    if (rawLine.startsWith("@CARD")) {
      this.flushTranscriptIfPending(events);
      const card = this.parseCardLine(rawLine.slice("@CARD".length).trim());
      if (card) events.push({ type: "card", card });
      return "handled";
    }
    if (rawLine.startsWith("@ANSWER")) {
      this.flushTranscriptIfPending(events);
      this.anyDirectiveEmitted = true;
      events.push({ type: "directive", directive: { kind: "answer" } });
      const inlineRest = rawLine.slice("@ANSWER".length).trim();
      if (inlineRest) {
        this.inProse = true;
        this.emitProse(inlineRest, events);
        return "inline-answer";
      }
      return "handled";
    }
    if (rawLine.startsWith("@DELEGATE")) {
      this.flushTranscriptIfPending(events);
      this.anyDirectiveEmitted = true;
      events.push({
        type: "directive",
        directive: this.parseDelegateLine(rawLine.slice("@DELEGATE".length).trim()),
      });
      return "handled";
    }
    if (rawLine.startsWith("@ACTION")) {
      this.flushTranscriptIfPending(events);
      this.anyDirectiveEmitted = true;
      events.push({
        type: "directive",
        directive: this.parseActionLine(rawLine.slice("@ACTION".length).trim()),
      });
      return "handled";
    }
    if (rawLine.startsWith("@PLAN")) {
      this.flushTranscriptIfPending(events);
      this.anyDirectiveEmitted = true;
      events.push({
        type: "directive",
        directive: this.parsePlanLine(rawLine.slice("@PLAN".length).trim()),
      });
      return "handled";
    }
    if (rawLine.startsWith("@OPEN_WORK")) {
      this.flushTranscriptIfPending(events);
      const directive = this.parseOpenWorkLine(rawLine.slice("@OPEN_WORK".length).trim());
      if (directive) {
        this.anyDirectiveEmitted = true;
        events.push({ type: "directive", directive });
      }
      return "handled";
    }
    if (rawLine.startsWith("@VISUAL")) {
      this.flushTranscriptIfPending(events);
      const directive = this.parseVisualLine(rawLine.slice("@VISUAL".length).trim());
      if (directive) {
        this.anyDirectiveEmitted = true;
        events.push({ type: "directive", directive });
      }
      return "handled";
    }
    return "not-control";
  }

  push(chunk: string): JarvisStreamEvent[] {
    if (!chunk) return [];
    if (this.inProse) {
      const events: JarvisStreamEvent[] = [];
      this.emitProse(chunk, events);
      return events;
    }

    this.buffer += chunk;
    const events: JarvisStreamEvent[] = [];

    while (!this.inProse) {
      const nlIdx = this.buffer.indexOf("\n");
      if (nlIdx === -1) {
        const trimmedStart = this.buffer.trimStart();
        if (
          trimmedStart.length > 0 &&
          !trimmedStart.startsWith("@") &&
          (this.anyDirectiveEmitted || (!this.expectTranscript && trimmedStart.length >= 2))
        ) {
          if (!this.anyDirectiveEmitted) {
            this.anyDirectiveEmitted = true;
            events.push({ type: "directive", directive: { kind: "answer" } });
          }
          this.inProse = true;
          const rest = this.buffer;
          this.buffer = "";
          this.emitProse(rest, events);
        }
        break;
      }

      const rawLine = this.buffer.slice(0, nlIdx).trim();
      this.buffer = this.buffer.slice(nlIdx + 1);

      if (!rawLine) {
        continue;
      }

      const controlResult = this.tryHandleControlLine(rawLine, events);
      if (controlResult === "handled") {
        continue;
      }
      if (controlResult === "inline-answer") {
        if (this.buffer) {
          const rest = this.buffer;
          this.buffer = "";
          this.emitProse(rest, events);
        }
        break;
      }

      if (this.expectTranscript && !this.anyDirectiveEmitted) {
        const cleaned = cleanTranscriptText(rawLine);
        if (cleaned) {
          this.transcriptParts.push(cleaned);
        }
        continue;
      }

      this.flushTranscriptIfPending(events);
      if (!this.anyDirectiveEmitted) {
        this.anyDirectiveEmitted = true;
        events.push({ type: "directive", directive: { kind: "answer" } });
      }
      this.inProse = true;
      const combined = rawLine + (this.buffer ? `\n${this.buffer}` : "");
      this.buffer = "";
      this.emitProse(combined, events);
      break;
    }

    return events;
  }

  flush(): JarvisStreamEvent[] {
    const events: JarvisStreamEvent[] = [];
    const remaining = this.buffer.trim();
    this.buffer = "";

    if (!this.inProse) {
      if (remaining) {
        const controlResult = this.tryHandleControlLine(remaining, events);
        if (controlResult === "handled") {
          this.flushTranscriptIfPending(events);
          if (!this.anyDirectiveEmitted) {
            this.anyDirectiveEmitted = true;
            events.push({ type: "directive", directive: { kind: "answer" } });
          }
          this.inProse = true;
          this.emitProse("", events, true);
          return events;
        }
        if (controlResult === "inline-answer") {
          this.emitProse("", events, true);
          return events;
        }
      }
      this.flushTranscriptIfPending(events);
      if (!this.anyDirectiveEmitted) {
        this.anyDirectiveEmitted = true;
        events.push({ type: "directive", directive: { kind: "answer" } });
      }
      this.inProse = true;
      this.emitProse(remaining, events, true);
      return events;
    }

    this.emitProse(remaining, events, true);
    return events;
  }

  private parseDelegateLine(payload: string): JarvisDirective {
    const jsonStart = payload.indexOf("{");
    const jsonEnd = payload.lastIndexOf("}");
    if (jsonStart >= 0 && jsonEnd > jsonStart) {
      try {
        const parsed = JSON.parse(payload.slice(jsonStart, jsonEnd + 1)) as Record<string, unknown>;
        const botId = trimString(parsed["botId"], 120) || this.defaultBotId;
        const task = trimString(parsed["task"], 4000);
        const screenSummary = trimString(parsed["screenSummary"], 3000) || undefined;
        return {
          kind: "delegate",
          botId,
          task,
          ...(screenSummary ? { screenSummary } : {}),
        };
      } catch {
        // fall through to simple parser
      }
    }
    return {
      kind: "delegate",
      botId: this.defaultBotId,
      task: payload.slice(0, 4000),
    };
  }

  private parseActionLine(payload: string): JarvisDirective {
    const jsonStart = payload.indexOf("{");
    const jsonEnd = payload.lastIndexOf("}");
    if (jsonStart >= 0 && jsonEnd > jsonStart) {
      try {
        const parsed = JSON.parse(payload.slice(jsonStart, jsonEnd + 1)) as Record<string, unknown>;
        const action = normalizeComputerAction(parsed);
        if (action) {
          return { kind: "action", action };
        }
      } catch {
        // fall through
      }
    }
    return { kind: "answer" };
  }

  private parsePlanLine(payload: string): JarvisDirective {
    const jsonStart = payload.indexOf("{");
    const jsonEnd = payload.lastIndexOf("}");
    if (jsonStart >= 0 && jsonEnd > jsonStart) {
      try {
        const parsed = JSON.parse(payload.slice(jsonStart, jsonEnd + 1)) as Record<string, unknown>;
        const plan = normalizeComputerPlan(parsed);
        if (plan) {
          return { kind: "plan", plan };
        }
      } catch {
        // fall through
      }
    }
    return { kind: "answer" };
  }

  private parseOpenWorkLine(payload: string): JarvisDirective | null {
    const jsonStart = payload.indexOf("{");
    const jsonEnd = payload.lastIndexOf("}");
    if (jsonStart >= 0 && jsonEnd > jsonStart) {
      try {
        const parsed = JSON.parse(payload.slice(jsonStart, jsonEnd + 1)) as Record<string, unknown>;
        const botId = trimString(parsed["botId"], 120) || this.defaultBotId || undefined;
        const rawFocus = trimString(parsed["focus"], 20).toLowerCase();
        const focus = rawFocus === "panel" ? "panel" : rawFocus === "chat" ? "chat" : undefined;
        const reason = trimString(parsed["reason"], 240) || undefined;
        return {
          kind: "open_work",
          ...(botId ? { botId } : {}),
          ...(focus ? { focus } : {}),
          ...(reason ? { reason } : {}),
        };
      } catch {
        return null;
      }
    }
    return {
      kind: "open_work",
      ...(this.defaultBotId ? { botId: this.defaultBotId } : {}),
    };
  }

  private parseVisualLine(payload: string): JarvisDirective | null {
    const jsonStart = payload.indexOf("{");
    const jsonEnd = payload.lastIndexOf("}");
    if (jsonStart < 0 || jsonEnd <= jsonStart) return null;
    try {
      const parsed = JSON.parse(payload.slice(jsonStart, jsonEnd + 1)) as Record<string, unknown>;
      const rawKind = trimString(parsed["kind"], 24).toLowerCase();
      const visualKind: "image" | "html" | "diagram" =
        rawKind === "html" ? "html" : rawKind === "diagram" ? "diagram" : "image";
      const prompt = trimString(parsed["prompt"], 4_000) || undefined;
      const html = typeof parsed["html"] === "string" ? parsed["html"].trim().slice(0, 16_000) : undefined;
      if (!prompt && !html) return null;
      const title = trimString(parsed["title"], 140) || (visualKind === "image" ? "Generated image" : "Live visual");
      const openWork = typeof parsed["openWork"] === "boolean" ? parsed["openWork"] : undefined;
      const botId = trimString(parsed["botId"], 120) || this.defaultBotId || undefined;
      const id = trimString(parsed["id"], 80) || `vis-${Date.now()}`;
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
    } catch {
      return null;
    }
  }

  private parseCardLine(payload: string): JarvisRichCard | null {
    const jsonStart = payload.indexOf("{");
    const jsonEnd = payload.lastIndexOf("}");
    if (jsonStart >= 0 && jsonEnd > jsonStart) {
      try {
        const parsed = JSON.parse(payload.slice(jsonStart, jsonEnd + 1)) as Record<string, unknown>;
        return normalizeRichCard(parsed);
      } catch {
        return null;
      }
    }
    return null;
  }

  get hasTranscript(): boolean {
    return this.expectTranscript && this.transcriptFlushed;
  }
}

function encodeSse(event: JarvisStreamEvent): Uint8Array {
  return new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`);
}

function extensionForAudioFormat(format: string): string {
  const clean = format.toLowerCase();
  if (clean === "mp3" || clean === "wav" || clean === "ogg" || clean === "m4a" || clean === "mp4" || clean === "flac") {
    return clean;
  }
  return "webm";
}

async function transcribeAudioForJarvis(input: {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly audioBase64: string;
  readonly audioMimeType?: string | undefined;
  readonly language?: string | undefined;
  readonly fetchImpl: typeof fetch;
}): Promise<{ readonly text: string; readonly sttMs: number } | null> {
  const startedAt = Date.now();
  const cleanAudio = input.audioBase64.replace(/\s+/g, "");
  if (!cleanAudio) return null;
  const format = audioFormatFromMime(input.audioMimeType);
  const normalizedBase = input.baseUrl.replace(/\/+$/, "");
  const isOpenRouter = /openrouter\.ai/i.test(normalizedBase);
  const cleanLang = (input.language ?? "").trim().toLowerCase().split(/[-_]/)[0] ?? "";
  const validLang = cleanLang && cleanLang !== "auto" && /^[a-z]{2,3}$/.test(cleanLang) ? cleanLang : "";

  try {
    let response: Response;
    if (isOpenRouter) {
      response = await input.fetchImpl(`${normalizedBase}/audio/transcriptions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          authorization: `Bearer ${input.apiKey}`,
        },
        body: JSON.stringify({
          model: JARVIS_STT_MODEL,
          ...(validLang ? { language: validLang } : {}),
          input_audio: {
            data: cleanAudio,
            format,
          },
        }),
        signal: AbortSignal.timeout(STT_TIMEOUT_MS),
      });
    } else {
      const bytes = Uint8Array.from(Buffer.from(cleanAudio, "base64"));
      if (bytes.byteLength === 0) return null;
      const ext = extensionForAudioFormat(format);
      const form = new FormData();
      form.append(
        "file",
        new Blob([bytes], { type: input.audioMimeType || `audio/${ext}` }),
        `voice.${ext}`,
      );
      form.append("model", JARVIS_STT_MODEL);
      form.append("response_format", "json");
      if (validLang) {
        form.append("language", validLang);
      }
      response = await input.fetchImpl(`${normalizedBase}/audio/transcriptions`, {
        method: "POST",
        headers: {
          accept: "application/json",
          authorization: `Bearer ${input.apiKey}`,
        },
        body: form,
        signal: AbortSignal.timeout(STT_TIMEOUT_MS),
      });
    }
    if (!response.ok) return null;
    const parsed = (await response.json().catch(() => null)) as { text?: unknown } | null;
    const text = typeof parsed?.text === "string" ? cleanTranscriptText(parsed.text) : "";
    if (!text) return null;
    return { text, sttMs: Date.now() - startedAt };
  } catch {
    return null;
  }
}

function formatContinuationMessage(cont: JarvisLoopContinuation): string {
  const stepLines = cont.executedSteps.map((step, idx) => {
    const status = step.ok
      ? `OK${step.output ? ` — output:\n${step.output.slice(0, 1_200)}` : ""}`
      : `FAILED (${step.error ?? "error"}${step.permission ? `, missing permission: ${step.permission}` : ""})`;
    return `${idx + 1}. ${step.summary} → ${status}`;
  });
  return [
    `[Multi-step loop round ${cont.round}]`,
    `Original goal: ${cont.goal}`,
    "Executed steps so far:",
    ...stepLines,
    "Look at the refreshed WORKSPACE CONTEXT (active app, window title, UI tree, and attached screenshot if any).",
    "If the goal is now achieved or requires user input/permission, reply with @ANSWER explaining the outcome concisely.",
    "Otherwise emit the next @PLAN (with done:true if final, done:false if another observation is needed).",
  ].join("\n");
}

export async function* streamJarvisGateway(input: {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly payload: JarvisStreamRequestPayload;
  readonly fetchImpl?: typeof fetch | undefined;
}): AsyncGenerator<Uint8Array, void, void> {
  const startedAt = Date.now();
  const payload = input.payload;
  const fetchImpl = input.fetchImpl ?? fetch;

  const rawHasAudio = Boolean(payload.audioBase64?.trim());
  const hasImage = Boolean(payload.imageBase64?.trim());
  const rawText = trimString(payload.text, MAX_TEXT_CHARS);

  if (!rawText && !rawHasAudio && !hasImage && !payload.continuation) {
    yield encodeSse({ type: "error", message: "Nothing to send to Jarvis." });
    return;
  }

  // Two-stage STT: transcribe voice via Whisper first (~0.85 s), immediately
  // show the user's words in the Quick Bar, and send clean text to the smart
  // Jarvis model. Fall back to direct multimodal audio only if STT fails.
  let sttMs: number | null = null;
  let transcribedVoiceText = "";
  let sendAudioDirectly = false;

  if (rawHasAudio && payload.audioBase64) {
    const sttResult = await transcribeAudioForJarvis({
      baseUrl: input.baseUrl,
      apiKey: input.apiKey,
      audioBase64: payload.audioBase64,
      audioMimeType: payload.audioMimeType,
      language: payload.language,
      fetchImpl,
    });
    if (sttResult) {
      sttMs = sttResult.sttMs;
      transcribedVoiceText = sttResult.text;
      yield encodeSse({ type: "transcript", text: transcribedVoiceText, sttMs });
    } else {
      sendAudioDirectly = true;
    }
  }

  const chosenModel = sendAudioDirectly
    ? payload.model && supportsNativeAudioVision(payload.model)
      ? payload.model.trim()
      : AUDIO_FALLBACK_JARVIS_MODEL
    : payload.model?.trim() || DEFAULT_JARVIS_MODEL;

  const combinedText = [rawText, transcribedVoiceText].filter(Boolean).join("\n").trim();

  const systemPrompt = buildJarvisSystemPrompt(payload.context, {
    hasAudio: sendAudioDirectly,
    hasImage,
  });
  const messages: Array<Record<string, unknown>> = [{ role: "system", content: systemPrompt }];

  for (const turn of (payload.context?.recentTurns ?? []).slice(-MAX_RECENT_TURNS)) {
    const clean = trimString(turn.text, 1800);
    if (!clean) continue;
    messages.push({ role: turn.role, content: clean });
  }

  const userParts: Array<Record<string, unknown>> = [];
  const promptLines: string[] = [];
  if (payload.sourceTitle?.trim()) {
    promptLines.push(`Attached screen source: ${payload.sourceTitle.trim()}`);
  }
  if (payload.continuation) {
    promptLines.push(formatContinuationMessage(payload.continuation));
  } else if (combinedText) {
    promptLines.push(combinedText);
  } else if (!sendAudioDirectly && hasImage) {
    promptLines.push("Inspect the attached screen and tell me what matters.");
  }
  if (promptLines.length > 0) {
    userParts.push({ type: "text", text: promptLines.join("\n") });
  }

  if (sendAudioDirectly && payload.audioBase64) {
    const cleanAudio = payload.audioBase64.replace(/\s+/g, "");
    userParts.push({
      type: "input_audio",
      input_audio: {
        data: cleanAudio,
        format: audioFormatFromMime(payload.audioMimeType),
      },
    });
  }

  if (hasImage && payload.imageBase64) {
    const mime = normalizeScreenMimeType(payload.imageMimeType ?? "image/jpeg");
    const cleanImage = payload.imageBase64.replace(/\s+/g, "");
    if (mime && cleanImage) {
      userParts.push({
        type: "image_url",
        image_url: {
          url: `data:${mime};base64,${cleanImage}`,
          detail: "high",
        },
      });
    }
  }

  messages.push({
    role: "user",
    content:
      userParts.length === 1 && !sendAudioDirectly && !hasImage ? promptLines.join("\n") : userParts,
  });

  let response: Response;
  try {
    response = await fetchImpl(
      `${input.baseUrl.replace(/\/+$/, "")}/chat/completions`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${input.apiKey}`,
        },
        body: JSON.stringify({
          model: chosenModel,
          stream: true,
          temperature: 0.15,
          max_tokens: 900,
          messages,
        }),
        signal: AbortSignal.timeout(STREAM_TIMEOUT_MS),
      },
    );
  } catch (error) {
    yield encodeSse({
      type: "error",
      message: error instanceof Error ? error.message : "Could not reach AI gateway.",
    });
    return;
  }

  if (!response.ok || !response.body) {
    const errBody: unknown = await response.json().catch(() => null);
    const msg = readGatewayErrorMessage(errBody) ?? `Gateway failed (HTTP ${response.status}).`;
    yield encodeSse({ type: "error", message: msg });
    return;
  }

  const parser = new JarvisDirectiveStreamParser({
    defaultBotId: payload.context?.activeBotId ?? "",
    expectTranscript: sendAudioDirectly,
  });
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let lineBuffer = "";
  let ttftMs: number | null = null;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      lineBuffer += decoder.decode(value, { stream: true });
      const lines = lineBuffer.split("\n");
      lineBuffer = lines.pop() ?? "";

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (!data || data === "[DONE]") continue;
        let parsed: {
          choices?: Array<{ delta?: { content?: string | null } }>;
        } | null = null;
        try {
          parsed = JSON.parse(data) as {
            choices?: Array<{ delta?: { content?: string | null } }>;
          };
        } catch {
          continue;
        }
        const content = parsed.choices?.[0]?.delta?.content;
        if (typeof content !== "string" || content.length === 0) continue;

        if (ttftMs === null) {
          ttftMs = Date.now() - startedAt;
          yield encodeSse({ type: "meta", model: chosenModel, ttftMs });
        }

        for (const ev of parser.push(content)) {
          yield encodeSse(ev);
        }
      }
    }

    for (const ev of parser.flush()) {
      yield encodeSse(ev);
    }
    yield encodeSse({
      type: "done",
      totalMs: Date.now() - startedAt,
      ttftMs,
      sttMs,
    });
  } catch (error) {
    yield encodeSse({
      type: "error",
      message: error instanceof Error ? error.message : "Jarvis stream interrupted.",
    });
  } finally {
    try {
      await reader.cancel();
    } catch {
      // ignore cancel errors
    }
  }
}

export const jarvisStreamRouteLayer = HttpRouter.add(
  "POST",
  JARVIS_STREAM_PATH,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const serverAuth = yield* ServerAuth;
    yield* serverAuth.authenticateHttpRequest(request);

    const serverSettings = yield* ServerSettingsService;
    const settings = yield* serverSettings.getSettings;
    const creds = resolveUnoGatewayCredentials(settings.uno.apiKey);
    if (!creds) {
      return HttpServerResponse.jsonUnsafe(
        { error: "Sign in to Uno to use Quick Bar." },
        { status: 503, headers: { "Cache-Control": "no-store" } },
      );
    }

    const body = yield* request.json.pipe(
      Effect.catch(() => Effect.succeed(null)),
    );
    if (!body || typeof body !== "object") {
      return HttpServerResponse.jsonUnsafe(
        { error: "Invalid Jarvis request body." },
        { status: 400 },
      );
    }

    const sseStream = Stream.fromAsyncIterable(
      streamJarvisGateway({
        baseUrl: creds.baseUrl,
        apiKey: creds.apiKey,
        payload: body as JarvisStreamRequestPayload,
      }),
      (cause) => (cause instanceof Error ? cause : new Error(String(cause))),
    );

    return HttpServerResponse.stream(sseStream, {
      status: 200,
      contentType: "text/event-stream; charset=utf-8",
      headers: {
        "Cache-Control": "no-store",
        "X-Accel-Buffering": "no",
      },
    });
  }).pipe(
    Effect.catchTag("AuthError", (error) =>
      Effect.succeed(
        HttpServerResponse.jsonUnsafe({ error: error.message }, { status: 401 }),
      ),
    ),
    Effect.catch((cause) =>
      Effect.succeed(
        HttpServerResponse.jsonUnsafe(
          { error: cause instanceof Error ? cause.message : String(cause) },
          { status: 500 },
        ),
      ),
    ),
  ),
);
