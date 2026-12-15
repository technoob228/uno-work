/**
 * Jarvis Contract — Shared workspace-context snapshot, streaming client,
 * safety rules, and orchestrator extension point for Uno Work's Quick Bar.
 *
 * Designed so the Quick Bar's fast perception loop and the microthread
 * orchestrator share one typed boundary:
 * - Input: `JarvisWorkspaceContext` (all bots, running tasks, Needs-you items,
 *   active Mac app/window, recent Quick Bar turns, plus `orchestratorState`)
 * - Output: `JarvisDirective` (`answer` | `delegate` | `action`)
 * - Extension point: `registerJarvisOrchestratorBridge()` lets the orchestrator
 *   feed richer task/microthread state into every turn and intercept commands.
 *
 * @module components/uno2/jarvisContract
 */
import type {
  DesktopAxNode,
  DesktopComputerAction,
  DesktopComputerPlan,
  DesktopFrontmostAppInfo,
} from "@t3tools/contracts";

import { isActiveBotTask } from "../../uno2/fluidBotsClient";
import type { BotInboxItem, BotMessage, BotProfile, BotTask } from "../../uno2/types";

export interface JarvisContextBot {
  readonly id: string;
  readonly name: string;
  readonly role?: string;
  readonly runningCount: number;
  readonly waitingCount: number;
}

export interface JarvisContextTask {
  readonly botId: string;
  readonly botName: string;
  readonly title: string;
  readonly status: string;
  readonly summary?: string;
}

export interface JarvisContextTurn {
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly botId?: string;
}

const INTERNAL_ERROR_LEAK_RE =
  /\b(?:UNO_API_NOT_CONFIGURED|UNO_CONNECT_URL|UNO_CONNECT_KEY|computer:\d+|tsk_[A-Za-z0-9_-]+)\b/g;

/** Removes raw backend error codes/env names before feeding history into Quick Bar context. */
export function sanitizeClientFacingContextText(raw: string): string {
  return raw.replace(INTERNAL_ERROR_LEAK_RE, "").replace(/\s{2,}/g, " ").trim();
}

export interface JarvisWorkspaceContext {
  readonly activeBotId?: string;
  readonly activeBotName?: string;
  readonly frontmostApp?: string;
  readonly frontmostWindowTitle?: string;
  readonly axTree?: readonly DesktopAxNode[];
  readonly canControlMac: boolean;
  readonly accessibilityGranted: boolean;
  readonly screenGranted?: boolean;
  readonly permissionAppName?: string;
  readonly bots: readonly JarvisContextBot[];
  readonly activeTasks: readonly JarvisContextTask[];
  readonly needsYou: readonly JarvisContextTask[];
  readonly recentTurns: readonly JarvisContextTurn[];
  readonly orchestratorState?: string;
}

export interface JarvisExecutedStepSummary {
  readonly summary: string;
  readonly ok: boolean;
  readonly error?: string;
  readonly permission?: string;
}

export interface JarvisLoopContinuation {
  readonly goal: string;
  readonly round: number;
  readonly executedSteps: readonly JarvisExecutedStepSummary[];
}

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
  | { readonly kind: "answer" }
  | {
      readonly kind: "delegate";
      readonly botId: string;
      readonly task: string;
      readonly screenSummary?: string;
    }
  | {
      readonly kind: "action";
      readonly action: DesktopComputerAction;
    }
  | {
      readonly kind: "plan";
      readonly plan: DesktopComputerPlan;
    };

export type JarvisStreamEvent =
  | { readonly type: "meta"; readonly model: string; readonly ttftMs: number }
  | { readonly type: "transcript"; readonly text: string; readonly sttMs?: number }
  | { readonly type: "directive"; readonly directive: JarvisDirective }
  | { readonly type: "card"; readonly card: JarvisRichCard }
  | { readonly type: "delta"; readonly text: string }
  | {
      readonly type: "done";
      readonly totalMs: number;
      readonly ttftMs: number | null;
      readonly sttMs?: number | null;
    }
  | { readonly type: "error"; readonly message: string };

const JARVIS_TURNS_STORAGE_PREFIX = "uno-work:summon:turns:";
const MAX_PERSISTED_TURNS = 16;

export function readPersistedJarvisTurns(botId: string | null): readonly JarvisContextTurn[] {
  if (!botId || typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(`${JARVIS_TURNS_STORAGE_PREFIX}${botId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is JarvisContextTurn =>
          Boolean(item) &&
          typeof item === "object" &&
          ((item as { role?: unknown }).role === "user" ||
            (item as { role?: unknown }).role === "assistant") &&
          typeof (item as { text?: unknown }).text === "string" &&
          (item as { text: string }).text.trim().length > 0,
      )
      .slice(-MAX_PERSISTED_TURNS);
  } catch {
    return [];
  }
}

export function writePersistedJarvisTurns(
  botId: string | null,
  turns: readonly JarvisContextTurn[],
): void {
  if (!botId || typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      `${JARVIS_TURNS_STORAGE_PREFIX}${botId}`,
      JSON.stringify(turns.slice(-MAX_PERSISTED_TURNS)),
    );
  } catch {
    // ignore quota errors
  }
}

export function buildQuickBarRecordItems(
  commandId: string,
  userText: string,
  assistantText: string,
): ReadonlyArray<{ readonly id: string; readonly sender: "user" | "bot"; readonly text: string }> {
  const safeBase = commandId.replace(/[^\w-]/g, "").slice(0, 72) || `q-${Date.now()}`;
  const items: Array<{ readonly id: string; readonly sender: "user" | "bot"; readonly text: string }> = [];
  const u = userText.trim().slice(0, 8000);
  const b = assistantText.trim().slice(0, 8000);
  if (u) items.push({ id: `${safeBase}-u`, sender: "user", text: u });
  if (b) items.push({ id: `${safeBase}-b`, sender: "bot", text: b });
  return items;
}

/**
 * Merges the bot's real Work conversation history with Quick Bar session turns
 * (including Mac action execution records) while deduplicating adjacent repeats.
 */
export function mergeBotAndSessionTurns(
  botMessages: readonly BotMessage[],
  sessionTurns: readonly JarvisContextTurn[],
  activeBotId?: string | null,
): readonly JarvisContextTurn[] {
  const fromBot: JarvisContextTurn[] = [];
  for (const msg of botMessages.slice(-10)) {
    const text = sanitizeClientFacingContextText(msg.text);
    if (!text) continue;
    const role: "user" | "assistant" = msg.sender === "user" ? "user" : "assistant";
    fromBot.push({ role, text: text.slice(0, 1400) });
  }
  const merged: JarvisContextTurn[] = [...fromBot];
  for (const turn of sessionTurns.slice(-MAX_PERSISTED_TURNS)) {
    if (activeBotId && turn.botId && turn.botId !== activeBotId) continue;
    const clean = sanitizeClientFacingContextText(turn.text);
    if (!clean) continue;
    const duplicate = merged.some(
      (existing) => existing.role === turn.role && existing.text.trim() === clean,
    );
    if (!duplicate) {
      merged.push({ role: turn.role, text: clean.slice(0, 1600) });
    }
  }
  return merged.slice(-MAX_PERSISTED_TURNS);
}

/**
 * Extension hook for the microthread orchestrator: supplies live cross-thread
 * state into Quick Bar turns and optionally intercepts delegated commands.
 */
export interface JarvisOrchestratorBridge {
  readonly getOrchestratorState?: () => string | null;
  readonly handleDirective?: (
    directive: JarvisDirective,
    context: JarvisWorkspaceContext,
  ) => Promise<boolean>;
}

let registeredBridge: JarvisOrchestratorBridge | null = null;

export function registerJarvisOrchestratorBridge(
  bridge: JarvisOrchestratorBridge | null,
): void {
  registeredBridge = bridge;
}

export function getJarvisOrchestratorBridge(): JarvisOrchestratorBridge | null {
  return registeredBridge;
}

const BOT_NAME_ALIASES: ReadonlyArray<readonly [RegExp, string]> = [
  [/купер|cooper/i, "cooper"],
  [/уно|uno/i, "uno"],
  [/сирсайт|сирс|seersite/i, "seersite"],
];

/**
 * Resolves a bot referenced by id, English name, or common Russian phonetic
 * spelling back to the real `FluidBot` in the workspace.
 */
export function resolveDelegatedBot(
  bots: readonly BotProfile[],
  requested: string | null | undefined,
  fallbackBotId: string | null,
): BotProfile | null {
  if (bots.length === 0) return null;
  const clean = requested?.trim() ?? "";
  if (clean) {
    const exactId = bots.find((bot) => bot.id === clean);
    if (exactId) return exactId;
    const lower = clean.toLowerCase();
    const byIdOrName = bots.find(
      (bot) => bot.id.toLowerCase() === lower || bot.name.toLowerCase() === lower,
    );
    if (byIdOrName) return byIdOrName;
    const partial = bots.find(
      (bot) =>
        bot.name.toLowerCase().includes(lower) || lower.includes(bot.name.toLowerCase()),
    );
    if (partial) return partial;
    for (const [pattern, canonical] of BOT_NAME_ALIASES) {
      if (pattern.test(clean)) {
        const aliased = bots.find(
          (bot) =>
            bot.id.toLowerCase().includes(canonical) ||
            bot.name.toLowerCase().includes(canonical),
        );
        if (aliased) return aliased;
      }
    }
  }
  if (fallbackBotId) {
    const fallback = bots.find((bot) => bot.id === fallbackBotId);
    if (fallback) return fallback;
  }
  return bots[0] ?? null;
}

export function buildJarvisWorkspaceContext(input: {
  readonly bots: readonly BotProfile[];
  readonly activeBot: BotProfile | null;
  readonly tasksByBotId: Readonly<Record<string, readonly BotTask[]>>;
  readonly needsYouItems: readonly BotInboxItem[];
  readonly frontmostApp: DesktopFrontmostAppInfo | null;
  readonly canControlMac: boolean;
  readonly accessibilityGranted: boolean;
  readonly screenGranted?: boolean;
  readonly permissionAppName?: string;
  readonly recentTurns: readonly JarvisContextTurn[];
}): JarvisWorkspaceContext {
  const botById = new Map(input.bots.map((bot) => [bot.id, bot]));
  const activeTasks: JarvisContextTask[] = [];
  const runningByBot = new Map<string, number>();
  const waitingByBot = new Map<string, number>();

  for (const [botId, tasks] of Object.entries(input.tasksByBotId)) {
    const botName = botById.get(botId)?.name ?? botId;
    for (const task of tasks) {
      if (!isActiveBotTask(task)) continue;
      if (task.status === "waiting_user") {
        waitingByBot.set(botId, (waitingByBot.get(botId) ?? 0) + 1);
      } else {
        runningByBot.set(botId, (runningByBot.get(botId) ?? 0) + 1);
      }
      activeTasks.push({
        botId,
        botName,
        title: task.title,
        status: task.status,
        ...(task.summary ? { summary: task.summary } : {}),
      });
    }
  }

  const needsYou: JarvisContextTask[] = input.needsYouItems.map((item) => ({
    botId: item.bot_id,
    botName: item.bot_name,
    title: item.title,
    status: "waiting_user",
    ...(item.summary ? { summary: item.summary } : {}),
  }));

  const bots: JarvisContextBot[] = input.bots.map((bot) => ({
    id: bot.id,
    name: bot.name,
    ...(bot.role ? { role: bot.role } : {}),
    runningCount: runningByBot.get(bot.id) ?? 0,
    waitingCount: waitingByBot.get(bot.id) ?? 0,
  }));

  const orchestratorState = registeredBridge?.getOrchestratorState?.() ?? undefined;

  return {
    ...(input.activeBot ? { activeBotId: input.activeBot.id, activeBotName: input.activeBot.name } : {}),
    ...(input.frontmostApp?.appName ? { frontmostApp: input.frontmostApp.appName } : {}),
    ...(input.frontmostApp?.windowTitle ? { frontmostWindowTitle: input.frontmostApp.windowTitle } : {}),
    ...(input.frontmostApp?.axTree && input.frontmostApp.axTree.length > 0
      ? { axTree: input.frontmostApp.axTree }
      : {}),
    canControlMac: input.canControlMac,
    accessibilityGranted: input.accessibilityGranted,
    ...(input.screenGranted !== undefined ? { screenGranted: input.screenGranted } : {}),
    ...(input.permissionAppName ? { permissionAppName: input.permissionAppName } : {}),
    bots,
    activeTasks: activeTasks.slice(0, 12),
    needsYou: needsYou.slice(0, 10),
    recentTurns: input.recentTurns.slice(-MAX_PERSISTED_TURNS),
    ...(orchestratorState ? { orchestratorState } : {}),
  };
}

const IRREVERSIBLE_TARGET_RE =
  /\b(send|submit|delete|remove|trash|erase|pay|buy|purchase|checkout|confirm|deploy|publish|quit|close|sign\s*out|log\s*out|unsubscribe|reset|wipe)\b|отправ|удал|оплат|куп|закры|выйт|опублик|депло|сброс|подтверд/i;

/**
 * Strict client-side confirmation guard: irreversible desktop actions ALWAYS
 * require explicit user confirmation even if the model forgot `confirm: true`.
 */
export function requiresActionConfirmation(action: DesktopComputerAction): boolean {
  if (action.confirm === true) return true;
  if (action.type === "open_app" || action.type === "focus_window" || action.type === "open_url") {
    return false;
  }
  if (action.type === "click_element") {
    return IRREVERSIBLE_TARGET_RE.test(action.target);
  }
  if (action.type === "press_key") {
    const key = action.key.trim().toLowerCase();
    const mods = new Set(action.modifiers ?? []);
    if (key === "return" || key === "enter") return true;
    if (mods.has("command") && (key === "q" || key === "w" || key === "backspace" || key === "delete")) {
      return true;
    }
    return false;
  }
  if (action.type === "type_text") {
    return action.text.includes("\n");
  }
  return true;
}

export function describeComputerAction(action: DesktopComputerAction): string {
  switch (action.type) {
    case "open_app":
      return `Open ${action.app}`;
    case "open_url":
      return `Open ${action.url}`;
    case "focus_window":
      return action.target ? `Focus ${action.app} (${action.target})` : `Focus ${action.app}`;
    case "type_text": {
      const preview = action.text.length > 48 ? `${action.text.slice(0, 45)}…` : action.text;
      return action.app ? `Type "${preview}" in ${action.app}` : `Type "${preview}"`;
    }
    case "press_key": {
      const mods = (action.modifiers ?? []).join("+");
      const combo = mods ? `${mods}+${action.key}` : action.key;
      return action.app ? `Press ${combo} in ${action.app}` : `Press ${combo}`;
    }
    case "click_element":
      return action.app ? `Click "${action.target}" in ${action.app}` : `Click "${action.target}"`;
  }
}

export async function streamJarvisRequest(
  payload: {
    readonly text?: string;
    readonly audioBase64?: string;
    readonly audioMimeType?: string;
    readonly imageBase64?: string;
    readonly imageMimeType?: string;
    readonly sourceTitle?: string;
    readonly model?: string;
    readonly context: JarvisWorkspaceContext;
    readonly continuation?: JarvisLoopContinuation;
  },
  handlers: {
    readonly onMeta?: (meta: { readonly model: string; readonly ttftMs: number }) => void;
    readonly onTranscript?: (text: string, sttMs?: number) => void;
    readonly onDirective?: (directive: JarvisDirective) => void;
    readonly onCard?: (card: JarvisRichCard) => void;
    readonly onDelta?: (text: string) => void;
    readonly onDone?: (stats: {
      readonly totalMs: number;
      readonly ttftMs: number | null;
      readonly sttMs: number | null;
    }) => void;
    readonly signal?: AbortSignal;
  },
): Promise<{
  readonly directive: JarvisDirective;
  readonly text: string;
  readonly transcript: string;
  readonly cards: readonly JarvisRichCard[];
  readonly model: string;
  readonly ttftMs: number | null;
  readonly sttMs: number | null;
  readonly totalMs: number;
}> {
  const startedAt = Date.now();
  const response = await fetch("/api/uno/jarvis/stream", {
    method: "POST",
    headers: { "content-type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify(payload),
    ...(handlers.signal ? { signal: handlers.signal } : {}),
  });

  if (!response.ok || !response.body) {
    const errPayload = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new Error(errPayload?.error ?? `Jarvis stream failed (HTTP ${response.status}).`);
  }

  let directive: JarvisDirective = { kind: "answer" };
  let fullText = "";
  let transcript = "";
  const cards: JarvisRichCard[] = [];
  let model = "anthropic/claude-haiku-5.5";
  let ttftMs: number | null = null;
  let sttMs: number | null = null;
  let totalMs = 0;

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let lineBuffer = "";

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
        const json = line.slice(5).trim();
        if (!json) continue;
        let event: JarvisStreamEvent | null = null;
        try {
          event = JSON.parse(json) as JarvisStreamEvent;
        } catch {
          continue;
        }
        if (event.type === "meta") {
          model = event.model;
          ttftMs = event.ttftMs;
          handlers.onMeta?.({ model: event.model, ttftMs: event.ttftMs });
        } else if (event.type === "transcript") {
          transcript = event.text;
          if (typeof event.sttMs === "number") sttMs = event.sttMs;
          handlers.onTranscript?.(event.text, event.sttMs);
        } else if (event.type === "directive") {
          directive = event.directive;
          handlers.onDirective?.(event.directive);
        } else if (event.type === "card") {
          cards.push(event.card);
          handlers.onCard?.(event.card);
        } else if (event.type === "delta") {
          fullText += event.text;
          handlers.onDelta?.(event.text);
        } else if (event.type === "done") {
          totalMs = event.totalMs;
          if (event.ttftMs !== null) ttftMs = event.ttftMs;
          if (typeof event.sttMs === "number") sttMs = event.sttMs;
          handlers.onDone?.({ totalMs: event.totalMs, ttftMs, sttMs });
        } else if (event.type === "error") {
          throw new Error(event.message);
        }
      }
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // ignore cancel errors
    }
  }

  return {
    directive,
    text: fullText.trim(),
    transcript,
    cards,
    model,
    ttftMs,
    sttMs,
    totalMs: totalMs || Date.now() - startedAt,
  };
}
