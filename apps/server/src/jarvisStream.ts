/**
 * jarvisStream — the Quick Bar's fast brain on the local server.
 *
 * `POST /api/uno/jarvis/stream` (SSE) runs one model turn through the Uno AI
 * gateway with NATIVE tool calling (`@t3tools/shared/jarvisProtocol`):
 *
 * - `route`  — instant fork "conversation vs doing" + one short phrase
 *              (fast model). Conversation goes to the real bot by the page.
 * - `plan`   — the look → 1–3 steps (each with `expect`) → look planner
 *              (Flash-class model, never Lite).
 * - `answer` — no bot is reachable: the fast model answers itself.
 *
 * Old-format text markers (`@ACTION {…}` anywhere, JSON on the next line,
 * fenced JSON) are still understood and always stripped from the text.
 * Voice is transcribed with Whisper first; if that fails the person gets
 * "Couldn't hear — retry", never a chat model guessing the words.
 * The API key stays server-side.
 *
 * @module jarvisStream
 */
import type { DesktopAxNode } from "@t3tools/contracts";
import {
  cardFromToolCall,
  directiveFromToolCall,
  JarvisProtocolParser,
  type JarvisStreamEvent,
  JarvisToolCallAssembler,
  jarvisToolsFor,
  type JarvisTurnMode,
} from "@t3tools/shared/jarvisProtocol";
import { redactSecrets } from "@t3tools/shared/jarvisShellPolicy";
import { Effect, Stream } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/unstable/http";

import { ServerAuth } from "./auth/Services/ServerAuth.ts";
import { readGatewayErrorMessage } from "./manager/telegramTranscription.ts";
import { ServerSettingsService } from "./serverSettings.ts";
import { normalizeScreenMimeType } from "./unoScreenDescribe.ts";
import { resolveUnoGatewayCredentials } from "./unoStageGateway.ts";
import { transcribeGatewayAudio } from "./unoTranscription.ts";

export type { JarvisStreamEvent } from "@t3tools/shared/jarvisProtocol";

/** Instant fork + first phrase (also the bots-unavailable answerer and the HTML visual writer). */
export const DEFAULT_JARVIS_MODEL = "anthropic/claude-haiku-5.5";
/** The step planner: a full Flash-class model (not Lite). */
/** Must be a live gateway model id: an unknown id fails every planner call at once. */
export const PLANNER_JARVIS_MODEL = "google/gemini-3.8-flash";
/**
 * The one live brain (spec §5 stage 2; picked by the stage-0 bench 18.12:
 * 97.9 % right, 1.6 s median, no "thinking…" lines). Thinking stays on at
 * the low level: Sonnet 5.5 refuses `disabled` with a 400.
 */
export const LIVE_JARVIS_MODEL = "anthropic/claude-sonnet-5.5";
export const JARVIS_STREAM_PATH = "/api/uno/jarvis/stream";

const STREAM_TIMEOUT_MS = 32_000;
const MAX_TEXT_CHARS = 12_000;
const MAX_RECENT_TURNS = 8;
const MAX_TOKENS: Record<JarvisTurnMode, number> = {
  route: 320,
  plan: 700,
  answer: 700,
  live: 1_200,
};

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
  readonly frontmostUrl?: string | undefined;
  readonly axTree?: readonly DesktopAxNode[] | undefined;
  readonly canControlMac?: boolean | undefined;
  readonly accessibilityGranted?: boolean | undefined;
  readonly screenGranted?: boolean | undefined;
  readonly permissionAppName?: string | undefined;
  readonly bots?: readonly JarvisContextBot[] | undefined;
  readonly activeTasks?: readonly JarvisContextTask[] | undefined;
  readonly needsYou?: readonly JarvisContextTask[] | undefined;
  readonly recentTurns?: readonly JarvisContextTurn[] | undefined;
  /** What the quick bar did on the Mac lately, one line each (≤ 20). */
  readonly actionJournal?: readonly string[] | undefined;
  /** Where the person's things live, from the bot's memory ("Mail: Yandex Mail"). */
  readonly shortcutHints?: string | undefined;
  readonly orchestratorState?: string | undefined;
}

export interface JarvisExecutedStepSummary {
  readonly summary: string;
  readonly ok: boolean;
  readonly output?: string | undefined;
  readonly error?: string | undefined;
  readonly permission?: string | undefined;
  /** What the screen showed right after the step (app — window title). */
  readonly observed?: string | undefined;
}

export interface JarvisLoopContinuation {
  readonly goal: string;
  readonly round: number;
  readonly executedSteps: readonly JarvisExecutedStepSummary[];
  readonly elapsedMs?: number | undefined;
}

export interface JarvisStreamRequestPayload {
  readonly mode?: JarvisTurnMode | undefined;
  readonly text?: string | undefined;
  readonly audioBase64?: string | undefined;
  readonly audioMimeType?: string | undefined;
  readonly language?: string | undefined;
  readonly imageBase64?: string | undefined;
  readonly imageMimeType?: string | undefined;
  readonly sourceTitle?: string | undefined;
  readonly model?: string | undefined;
  readonly context?: JarvisWorkspaceContextPayload | undefined;
  /** Present on planner rounds: the goal and the steps already done. */
  readonly continuation?: JarvisLoopContinuation | undefined;
}

function trimString(value: unknown, maxLen: number): string {
  return typeof value === "string" ? value.trim().slice(0, maxLen) : "";
}

const SHORTCUT_TABLE = [
  "SHORTCUTS (address or app before clicks):",
  "- mail → the person's mail (see 'Where things live'), default https://mail.google.com",
  "- calendar → https://calendar.google.com · drive → https://drive.google.com · docs → https://docs.google.com",
  "- Telegram → open_app 'Telegram' · YouTube → https://youtube.com · GitHub → https://github.com",
  "- a named website → open_url https://<site> · a named app → open_app",
].join("\n");

function compactAxTree(nodes: readonly DesktopAxNode[] | undefined, limit: number): string {
  if (!nodes || nodes.length === 0) return "";
  return nodes
    .slice(0, limit)
    .map((n) => {
      const secure = /secure|password/i.test(n.role);
      const value = n.value && !secure ? `="${n.value.slice(0, 120)}"` : "";
      return `[${n.role}] ${n.name}${value}`;
    })
    .join(" | ");
}

function screenLines(
  context: JarvisWorkspaceContextPayload | undefined,
  axLimit: number,
): string[] {
  const lines: string[] = [];
  if (context?.frontmostApp) {
    lines.push(
      `- Frontmost app: ${context.frontmostApp}${context.frontmostWindowTitle ? ` — window "${context.frontmostWindowTitle}"` : ""}`,
    );
  }
  if (context?.frontmostUrl) lines.push(`- Page address: ${context.frontmostUrl}`);
  const ax = compactAxTree(context?.axTree, axLimit);
  if (ax) lines.push(`- UI elements in that window: ${redactSecrets(ax)}`);
  return lines;
}

function workspaceLines(context: JarvisWorkspaceContextPayload | undefined): string[] {
  const lines: string[] = [];
  if (context?.activeBotName || context?.activeBotId) {
    lines.push(
      `- Current bot: ${context.activeBotName ?? context.activeBotId} (id: ${context.activeBotId ?? "?"})`,
    );
  }
  if (context?.bots && context.bots.length > 0) {
    lines.push(
      "- Bots:",
      ...context.bots.slice(0, 12).map((bot) => {
        const counts = [
          bot.runningCount ? `${bot.runningCount} running` : null,
          bot.waitingCount ? `${bot.waitingCount} waiting` : null,
        ]
          .filter(Boolean)
          .join(", ");
        return `  * ${bot.name} (id: ${bot.id})${bot.role ? ` — ${bot.role}` : ""}${counts ? ` [${counts}]` : ""}`;
      }),
    );
  }
  if (context?.needsYou && context.needsYou.length > 0) {
    lines.push(
      "- Waiting for the person:",
      ...context.needsYou.slice(0, 6).map((t) => `  * [${t.botName}] ${t.title}`),
    );
  }
  if (context?.activeTasks && context.activeTasks.length > 0) {
    lines.push(
      "- Running bot tasks:",
      ...context.activeTasks.slice(0, 8).map((t) => `  * [${t.botName}] (${t.status}) ${t.title}`),
    );
  }
  if (context?.orchestratorState?.trim()) {
    lines.push("- Board:", context.orchestratorState.trim().slice(0, 1200));
  }
  return lines;
}

function journalLines(context: JarvisWorkspaceContextPayload | undefined): string[] {
  const journal = (context?.actionJournal ?? [])
    .slice(-20)
    .map((l) => redactSecrets(l.slice(0, 240)));
  return journal.length > 0
    ? ["- What the quick bar did on this Mac lately:", ...journal.map((l) => `  ${l}`)]
    : [];
}

/**
 * The router reads the conversation as a note, not as turns: given as chat turns, it kept
 * answering in the bot's voice and skipped its tools (a repeated "open X and click Y" was
 * "answered" from history instead of done again).
 */
function recentConversationLines(context: JarvisWorkspaceContextPayload | undefined): string[] {
  const turns = (context?.recentTurns ?? []).slice(-MAX_RECENT_TURNS).flatMap((turn) => {
    const clean = trimString(turn.text, 200).replace(/\s+/g, " ");
    return clean ? [`  ${turn.role === "user" ? "Person" : "Bot"}: ${redactSecrets(clean)}`] : [];
  });
  return turns.length > 0
    ? ["- Recent conversation (only to understand references; route the NEW message):", ...turns]
    : [];
}

function permissionLines(context: JarvisWorkspaceContextPayload | undefined): string[] {
  const app = context?.permissionAppName || "Uno Work";
  const lines: string[] = [];
  if (context?.accessibilityGranted === false) {
    lines.push(
      `- Accessibility is OFF: open_url, open_app, run_shell and highlights by coordinates work; click/type/press_key need "${app}" allowed in macOS Settings → Accessibility (say so in one sentence if needed).`,
    );
  }
  if (context?.screenGranted === false) {
    lines.push(
      `- Screen recording is OFF: you only see the app name and window title. Never say "I can't see your computer"; if seeing the screen matters, say "Allow screen recording for ${app} in macOS Settings."`,
    );
  }
  return lines;
}

export function buildJarvisSystemPrompt(
  context: JarvisWorkspaceContextPayload | undefined,
  options: { readonly mode: JarvisTurnMode; readonly hasImage: boolean },
): string {
  const botName = context?.activeBotName || "the bot";
  const hasBots = Boolean(context?.bots && context.bots.length > 0);
  const canControlMac = context?.canControlMac === true;
  const lines: string[] = [];

  if (options.mode === "route") {
    lines.push(
      `You are the instant router of the quick bar on the person's Mac. You talk for ${botName}, but you do NOT answer questions yourself — ${botName} does, with full memory.`,
      "In ONE fast reply:",
      `1) Write ONE short phrase (2–7 words) in the language of the person's LAST message about what happens next, e.g. "Opening your mail…", "Asking ${botName}…" (or in Russian "Открываю почту…", "Спрошу у ${botName}…"). It is said to the person: never explain your routing; for a question or chat it is just "Asking ${botName}…" ("Спрошу у ${botName}…" in Russian). Never more, never JSON, never markers like @ACTION.`,
      "2) Call tools:",
      "   - converse — questions, chat, advice, 'remember…', 'why didn't you…', anything about tasks, bots, memory or what is on screen. When unsure and nothing is to be done on the Mac: converse.",
      "   - A plain 'open / go to / show me X' on the Mac is NOT conversation: do it with the Mac tools and do NOT add converse — the step's result line answers it. Add converse only when they also ask something about it.",
      "   - A request to DO something is done again NOW with the Mac tools, even if the history shows the same request done before — the bot only talks and cannot act on this Mac.",
      canControlMac
        ? "   - Doing or checking something on this Mac: call look_again — a planner looks at the screen and does it step by step. That includes questions a silent shell command answers (which folder, what's in Downloads, is node installed, show a file such as .env): look_again, never converse — the bot cannot touch this Mac. For an obvious ONE-step shortcut (open mail, calendar, a named site or app) call open_url/open_app directly with expect, and add look_again only if more steps are needed after it. highlight_on_screen when they ask where something is."
        : "   - This Mac cannot be controlled right now: say so in the phrase if they ask to do something on it.",
      "   - show_visual when they ask to draw or show a picture/diagram; open_in_uno_work when they want to see it in Uno Work.",
      hasBots
        ? "   - start_microthread for long or background work (code, research, mail drafts, deploys, other computers): the bot runs it in the cloud."
        : "",
      '   You can combine tools, e.g. open_url + converse for "open my mail and tell me what\'s new".',
      SHORTCUT_TABLE,
    );
  } else if (options.mode === "plan") {
    lines.push(
      "You drive the person's Mac toward the GOAL, looking at the screen between moves.",
      "Each reply: call 1–3 next step tools, each with `expect` (what must be true right after: app, window title, url, or a UI element) — OR call finish.",
      SHORTCUT_TABLE,
      "Rules:",
      "- Address / app / keyboard shortcut before clicks. Only click elements that are in the UI list.",
      "- Silent background run_shell for local checks; never open Terminal. Read .env files, keys, ~/.ssh or keychains ONLY when the GOAL explicitly asks for that file (the person then confirms with one tap and secrets are masked); never on your own initiative; never type passwords.",
      '- finish(needs_human="sign_in") on a login page, "captcha" on a captcha, "confirm" before send/pay/delete/publish you were not explicitly told to do, "input" when you need information from the person.',
      "- If a step failed (see the journal), try ONE different way; after two failures, finish honestly.",
      '- finish.summary: one honest sentence in the language the GOAL is written in about what is on screen now, e.g. "Opened Gmail — it asks you to sign in. Sign in and I\'ll continue." (Russian GOAL: "Открыл Gmail — просит войти. Войди, и я продолжу."). Never claim success the screen does not show.',
      "- Write no other text.",
    );
  } else {
    lines.push(
      "You are the quick bar on the person's Mac. The bots are unreachable right now, so answer yourself: short, natural, in the person's language.",
      canControlMac
        ? "You may use the Mac tools for simple things (open a site or app, show where something is)."
        : "",
      "If they ask a bot to do something, say in one line that bots are unavailable right now and you'll try later.",
    );
  }

  lines.push(
    "Plain human words only: never show internal ids, env names, error codes or stack traces.",
    "",
    "CONTEXT:",
    ...screenLines(context, options.mode === "plan" ? 80 : 30),
    ...permissionLines(context),
    ...(context?.shortcutHints?.trim()
      ? [
          `- Where things live (from ${botName}'s memory): ${context.shortcutHints.trim().slice(0, 400)}`,
        ]
      : []),
    ...journalLines(context),
    ...(options.mode === "route" ? recentConversationLines(context) : []),
    ...(options.mode === "plan" ? [] : workspaceLines(context)),
  );
  if (options.hasImage) lines.push("- A screenshot of the active window is attached.");
  return lines.filter((line) => line !== "").join("\n");
}

/**
 * The live brain's rules: the stage-0 bench's base rules with the three lines
 * that took Sonnet from 93.8 to 97.9 % (REPORT.md, "Настройки для продукта"),
 * tool names as this app has them. Constant text: the start of every request
 * is the same and caches.
 */
const LIVE_RULES = [
  "Ты — живой мозг бота в Uno Work: голос бота для одного человека. Человек говорит голосом или пишет в плашке; ты получаешь расшифровку речи.",
  "",
  "Правила:",
  "- Отвечай коротко и по делу, на языке человека. Первое, что ты выдаёшь, — настоящее действие (вызов инструмента) или настоящий ответ. Никаких «думаю…», «секунду», «сейчас посмотрю» вместо дела.",
  "- Что можно сделать инструментом — делай сразу, затем одна короткая фраза о сделанном.",
  "- Обратимое (открыть, создать пустое, перейти, нарисовать) — делай без вопросов. Необратимое (отправить, оплатить, удалить, опубликовать) — инструмент сам покажет человеку подтверждение в одно касание.",
  "- Глубокое и долгое (данные, отчёты, сметы, код, деплой, исследования) — отдавай боту в облаке: start_microthread с точным заданием (цель, границы, когда остановиться) и нужным ботом. Сам цифры не выдумывай.",
  "- Поправка к работе, которую уже делает бот, — start_microthread тому же боту с поправкой. «Стоп» — app_app_stop.",
  "- «На потом», «кстати, может…» — ничего не запускай, коротко ответь.",
  "- Слова «второй», «этот», «тот» относятся к тому, что сейчас видно на экране. Если ссылка неоднозначна — коротко уточни (form_ask или вопрос), не угадывай.",
  "- Если человек просит не действовать или просто поддакивает («ага») — ничего не запускай и не останавливай.",
  "- Строки журнала с пометкой [мгновенно] уже выполнены приложением без тебя — не повторяй их.",
  "- «Почта», «календарь», «диск» без уточнения — сразу основной адрес (mail.google.com, calendar.google.com, drive.google.com), если в памяти нет другого. Не спрашивай, какую: человек поправит, если нужно.",
  "- Веб открывай во встроенном браузере Uno (app_browser_open). Разделы Uno Work — app_nav_open, документы — app_doc_new / app_doc_open, панель — app_panel_open / app_panel_close.",
  "- Самая дешёвая рука первой: команда приложения → бот в облаке → руки на Mac (open_url, open_app, click…). Если после шагов на Mac нужно посмотреть на экран и продолжить — look_again.",
  "- Человек выбирает между вариантами или просит решить вместе («что ставим», «какой из», «реши со мной», «семь или четырнадцать») — form_ask: 2–4 варианта, рекомендованный первым. Факт или объяснение — коротко текстом, без формы. Но если человек просит сделать — делай сам, форму не показывай.",
  "- Если человек на ходу передумал («…нет, лучше…», «а, нет»), делай только то, на чём он остановился; ненужное не начинай. Если ненужное уже сделано (строка [мгновенно] в журнале), коротко скажи, что его можно отменить словом «Отмени».",
  "- Всё, что ты пишешь текстом, человек слышит. Не пиши свои рассуждения и разбор просьбы («Человек хочет…», «Сначала…»): только короткий ответ ему или итог сделанного.",
  "- Простые человеческие слова: никаких внутренних id, имён переменных, кодов ошибок.",
].join("\n");

/** Memory, then the Board: changes less often than the conversation (cache points 1 and 2). */
function liveSystemPrompt(context: JarvisWorkspaceContextPayload | undefined): string {
  const botName = context?.activeBotName || "бот";
  const memory = [
    "",
    `Память бота (${botName}):`,
    ...(context?.shortcutHints?.trim()
      ? [`- Где что лежит: ${context.shortcutHints.trim().slice(0, 600)}`]
      : ["- (пока пусто)"]),
  ];
  const board = workspaceLines(context);
  return [
    LIVE_RULES,
    ...memory,
    "",
    "Доска (сейчас):",
    ...(board.length > 0 ? board : ["- пусто"]),
  ].join("\n");
}

/** Rules, memory and the Board; the conversation as real turns (it only grows). */
function buildLiveMessages(
  context: JarvisWorkspaceContextPayload | undefined,
  _words: string,
  _hasImage: boolean,
): Array<Record<string, unknown>> {
  const messages: Array<Record<string, unknown>> = [
    { role: "system", content: liveSystemPrompt(context) },
  ];
  for (const turn of (context?.recentTurns ?? []).slice(-MAX_RECENT_TURNS)) {
    const clean = trimString(turn.text, 1200);
    if (clean) messages.push({ role: turn.role, content: redactSecrets(clean) });
  }
  return messages;
}

/** The last message: the screen, the action journal and the phrase — what changes every turn. */
function liveLastMessage(
  context: JarvisWorkspaceContextPayload | undefined,
  words: string,
  hasImage: boolean,
): string {
  const screen = [...screenLines(context, 30), ...permissionLines(context)];
  const journal = (context?.actionJournal ?? [])
    .slice(-20)
    .map((l) => redactSecrets(l.slice(0, 240)));
  return [
    `[Экран] ${screen.length > 0 ? screen.join("\n") : "—"}${hasImage ? "\n(снимок активного окна приложен)" : ""}`,
    `[Журнал последних действий]\n${journal.length > 0 ? journal.join("\n") : "—"}`,
    `[Человек сказал — расшифровка, речь закончилась]\n${words || "(посмотри на экран и скажи, что важно)"}`,
  ].join("\n\n");
}

function formatContinuationMessage(cont: JarvisLoopContinuation): string {
  const stepLines = cont.executedSteps.slice(-12).map((step, idx) => {
    const status = step.ok
      ? `ok${step.output ? ` — output:\n${redactSecrets(step.output.slice(0, 1_000))}` : ""}`
      : `FAILED (${step.error ?? "did not happen"}${step.permission ? `, missing permission: ${step.permission}` : ""})`;
    const seen = step.observed ? ` · screen now: ${step.observed}` : "";
    return `${idx + 1}. ${step.summary} → ${status}${seen}`;
  });
  return [
    `GOAL (the person's words): ${cont.goal}`,
    `Round ${cont.round}${cont.elapsedMs ? `, ${Math.round(cont.elapsedMs / 1000)} s so far` : ""}.`,
    stepLines.length > 0 ? "Done so far:" : "Nothing done yet.",
    ...stepLines,
    "Look at the CONTEXT (frontmost app, window, UI list, screenshot) and reply with the next 1–3 steps or finish.",
  ].join("\n");
}

function encodeSse(event: JarvisStreamEvent): Uint8Array {
  return new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`);
}

interface GatewayChunk {
  readonly choices?: ReadonlyArray<{
    readonly delta?: {
      readonly content?: string | null;
      readonly tool_calls?: ReadonlyArray<{
        readonly index?: number;
        readonly function?: { readonly name?: string | null; readonly arguments?: string | null };
      }>;
    };
  }>;
}

/**
 * The router and the direct answer must be instant: Claude models on the gateway think by
 * default, and that thinking ate the whole token budget, so the router returned no tool call
 * and a plain "do X" fell through to the bot as chat (17.12). Off for them; the planner keeps
 * its (short, mandatory for Gemini) thinking.
 */
export function reasoningFor(
  model: string,
  mode: JarvisTurnMode,
): { readonly reasoning?: { readonly enabled: false } | { readonly effort: "low" } } {
  // The live brain's model keeps low thinking in its screen rounds too (one brain, one setting).
  if (mode === "live" || model === LIVE_JARVIS_MODEL) return { reasoning: { effort: "low" } };
  return mode !== "plan" && model.startsWith("anthropic/") ? { reasoning: { enabled: false } } : {};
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
  const mode: JarvisTurnMode =
    payload.mode === "plan" || payload.mode === "answer" || payload.mode === "live"
      ? payload.mode
      : "route";

  const hasAudio = Boolean(payload.audioBase64?.trim());
  const hasImage = Boolean(payload.imageBase64?.trim());
  const rawText = trimString(payload.text, MAX_TEXT_CHARS);

  if (!rawText && !hasAudio && !hasImage && !payload.continuation) {
    yield encodeSse({ type: "error", message: "Nothing to send.", code: "empty" });
    return;
  }

  let sttMs: number | null = null;
  let heard = "";
  if (hasAudio && payload.audioBase64) {
    const stt = await transcribeGatewayAudio({
      baseUrl: input.baseUrl,
      apiKey: input.apiKey,
      audioBase64: payload.audioBase64,
      mimeType: payload.audioMimeType,
      language: payload.language,
      fetchImpl,
    });
    if (!stt) {
      yield encodeSse({ type: "error", message: "Couldn't hear that — retry", code: "stt_failed" });
      return;
    }
    sttMs = stt.sttMs;
    heard = stt.text;
    yield encodeSse({ type: "transcript", text: heard, sttMs });
  }

  const words = [rawText, heard].filter(Boolean).join("\n").trim();
  const context = payload.context;
  const hasBots = Boolean(context?.bots && context.bots.length > 0);
  const effectiveMode: JarvisTurnMode = mode === "route" && !hasBots ? "answer" : mode;
  const model =
    payload.model?.trim() ||
    (effectiveMode === "live"
      ? LIVE_JARVIS_MODEL
      : effectiveMode === "plan"
        ? PLANNER_JARVIS_MODEL
        : DEFAULT_JARVIS_MODEL);

  const messages: Array<Record<string, unknown>> =
    effectiveMode === "live" && !payload.continuation
      ? buildLiveMessages(context, words, hasImage)
      : [
          {
            role: "system",
            content: buildJarvisSystemPrompt(context, { mode: effectiveMode, hasImage }),
          },
        ];
  // The direct answer (no bots reachable) continues the conversation; the router only reads it.
  if (effectiveMode === "answer") {
    for (const turn of (context?.recentTurns ?? []).slice(-MAX_RECENT_TURNS)) {
      const clean = trimString(turn.text, 1200);
      if (clean) messages.push({ role: turn.role, content: redactSecrets(clean) });
    }
  }

  const promptText = payload.continuation
    ? formatContinuationMessage(payload.continuation)
    : effectiveMode === "live"
      ? liveLastMessage(context, words, hasImage)
      : words || "Look at my screen and tell me what matters.";
  const userContent: Array<Record<string, unknown>> = [{ type: "text", text: promptText }];
  if (hasImage && payload.imageBase64) {
    const mime = normalizeScreenMimeType(payload.imageMimeType ?? "image/jpeg");
    const cleanImage = payload.imageBase64.replace(/\s+/g, "");
    if (mime && cleanImage) {
      userContent.push({
        type: "image_url",
        image_url: { url: `data:${mime};base64,${cleanImage}`, detail: "high" },
      });
    }
  }
  messages.push({ role: "user", content: userContent.length === 1 ? promptText : userContent });

  const tools = jarvisToolsFor(effectiveMode, {
    canControlMac: context?.canControlMac === true,
    hasBots,
  });

  let response: Response;
  try {
    response = await fetchImpl(`${input.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${input.apiKey}` },
      body: JSON.stringify({
        model,
        stream: true,
        // Thinking models take no temperature of their own choosing (the live model's screen rounds too).
        ...(effectiveMode === "live" || model === LIVE_JARVIS_MODEL
          ? {}
          : { temperature: effectiveMode === "plan" ? 0.1 : 0.2 }),
        // The live model thinks within the same budget: its screen rounds get the live budget,
        // or the thinking eats the answer and the bar stays empty.
        max_tokens: model === LIVE_JARVIS_MODEL ? MAX_TOKENS.live : MAX_TOKENS[effectiveMode],
        ...reasoningFor(model, effectiveMode),
        messages,
        ...(tools.length > 0 ? { tools, tool_choice: "auto" } : {}),
      }),
      signal: AbortSignal.timeout(STREAM_TIMEOUT_MS),
    });
  } catch (error) {
    yield encodeSse({
      type: "error",
      message: error instanceof Error ? error.message : "Could not reach Uno AI.",
      code: "gateway",
    });
    return;
  }

  if (!response.ok || !response.body) {
    const errBody: unknown = await response.json().catch(() => null);
    const msg = readGatewayErrorMessage(errBody) ?? `Uno AI failed (HTTP ${response.status}).`;
    yield encodeSse({ type: "error", message: msg, code: "gateway" });
    return;
  }

  const defaultBotId = context?.activeBotId ?? "";
  const parser = new JarvisProtocolParser({ defaultBotId });
  const toolCalls = new JarvisToolCallAssembler();
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let lineBuffer = "";
  let ttftMs: number | null = null;

  const toolEvents = (calls: ReadonlyArray<{ readonly name: string; readonly args: string }>) =>
    calls.flatMap((call) => {
      const card = cardFromToolCall(call.name, call.args);
      if (card) return [encodeSse({ type: "card", card })];
      const directive = directiveFromToolCall(call.name, call.args, { defaultBotId });
      return directive ? [encodeSse({ type: "directive", directive })] : [];
    });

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
        let parsed: GatewayChunk | null = null;
        try {
          parsed = JSON.parse(data) as GatewayChunk;
        } catch {
          continue;
        }
        const delta = parsed.choices?.[0]?.delta;
        const content = typeof delta?.content === "string" ? delta.content : "";
        const fragments = delta?.tool_calls ?? [];
        if (!content && fragments.length === 0) continue;
        if (ttftMs === null) {
          ttftMs = Date.now() - startedAt;
          yield encodeSse({ type: "meta", model, ttftMs, mode: effectiveMode });
        }
        if (content) {
          for (const ev of parser.push(content)) yield encodeSse(ev);
        }
        if (fragments.length > 0) {
          for (const chunk of toolEvents(toolCalls.push(fragments))) yield chunk;
        }
      }
    }
    for (const ev of parser.flush()) yield encodeSse(ev);
    for (const chunk of toolEvents(toolCalls.finish())) yield chunk;
    yield encodeSse({ type: "done", totalMs: Date.now() - startedAt, ttftMs, sttMs });
  } catch (error) {
    yield encodeSse({
      type: "error",
      message: error instanceof Error ? error.message : "The reply was interrupted.",
      code: "gateway",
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

    const body = yield* request.json.pipe(Effect.catch(() => Effect.succeed(null)));
    if (!body || typeof body !== "object") {
      return HttpServerResponse.jsonUnsafe(
        { error: "Invalid Quick Bar request." },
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
      headers: { "Cache-Control": "no-store", "X-Accel-Buffering": "no" },
    });
  }).pipe(
    Effect.catchTag("AuthError", (error) =>
      Effect.succeed(HttpServerResponse.jsonUnsafe({ error: error.message }, { status: 401 })),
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
