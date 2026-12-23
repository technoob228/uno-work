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
  DesktopFrontmostAppInfo,
} from "@t3tools/contracts";
import {
  type JarvisDirective,
  type JarvisRichCard,
  type JarvisStreamEvent,
  type JarvisTurnMode,
  stripJarvisProtocol,
} from "@t3tools/shared/jarvisProtocol";
import { redactSecrets } from "@t3tools/shared/jarvisShellPolicy";

import { isActiveBotTask } from "../../uno2/fluidBotsClient";
import { PERSONAL_PLACEHOLDER, repeatsPersonal } from "../../uno2/personalMessage";
import { samplesOnly } from "../../uno2/sampleData";
import type {
  AccountSharedBoard,
  BotActivePanelContext,
  BotInboxItem,
  BotMemoryResponse,
  BotMessage,
  BotProfile,
  BotTask,
  ConnectedComputer,
} from "../../uno2/types";
import { ownStorage } from "../../uno2/ownStorage";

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
  return raw
    .replace(INTERNAL_ERROR_LEAK_RE, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

export interface JarvisWorkspaceContext {
  readonly activeBotId?: string;
  readonly activeBotName?: string;
  readonly frontmostApp?: string;
  readonly frontmostWindowTitle?: string;
  /** The page address when the frontmost app is a browser (from its address bar). */
  readonly frontmostUrl?: string;
  readonly axTree?: readonly DesktopAxNode[];
  readonly canControlMac: boolean;
  readonly accessibilityGranted: boolean;
  readonly screenGranted?: boolean;
  readonly permissionAppName?: string;
  readonly bots: readonly JarvisContextBot[];
  readonly activeTasks: readonly JarvisContextTask[];
  readonly needsYou: readonly JarvisContextTask[];
  readonly recentTurns: readonly JarvisContextTurn[];
  /** What the quick bar did on this Mac lately (one line each, ≤ 20). */
  readonly actionJournal?: readonly string[];
  /** Where the person's things live, from the bot's memory. */
  readonly shortcutHints?: string;
  readonly orchestratorState?: string;
}

export interface JarvisExecutedStepSummary {
  readonly summary: string;
  readonly ok: boolean;
  readonly output?: string;
  readonly error?: string;
  readonly permission?: string;
  /** What the screen showed right after the step ("Google Chrome — Gmail"). */
  readonly observed?: string;
}

export interface JarvisLoopContinuation {
  readonly goal: string;
  readonly round: number;
  readonly executedSteps: readonly JarvisExecutedStepSummary[];
  readonly elapsedMs?: number;
}

export type {
  JarvisDirective,
  JarvisNeedsHuman,
  JarvisPlannedStep,
  JarvisRichCard,
  JarvisRichCardLink,
  JarvisRichCardOption,
  JarvisStepExpect,
  JarvisStreamEvent,
  JarvisTurnMode,
} from "@t3tools/shared/jarvisProtocol";

const JARVIS_TURNS_STORAGE_PREFIX = "uno-work:summon:turns:";
const MAX_PERSISTED_TURNS = 16;

export function readPersistedJarvisTurns(botId: string | null): readonly JarvisContextTurn[] {
  if (!botId || typeof window === "undefined") return [];
  try {
    const raw = ownStorage()?.getItem(`${JARVIS_TURNS_STORAGE_PREFIX}${botId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return (
      parsed
        .filter(
          (item): item is JarvisContextTurn =>
            Boolean(item) &&
            typeof item === "object" &&
            ((item as { role?: unknown }).role === "user" ||
              (item as { role?: unknown }).role === "assistant") &&
            typeof (item as { text?: unknown }).text === "string",
        )
        // Older builds saved raw protocol ("Открою Gmail: @ACTION {…}") — never show or resend it.
        .map((item) => ({ ...item, text: stripJarvisProtocol(item.text).text }))
        .filter((item) => item.text.length > 0)
        .slice(-MAX_PERSISTED_TURNS)
    );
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
    ownStorage()?.setItem(
      `${JARVIS_TURNS_STORAGE_PREFIX}${botId}`,
      JSON.stringify(
        turns.slice(-MAX_PERSISTED_TURNS).filter((turn) => !repeatsPersonal(turn.text)),
      ),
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
  const items: Array<{
    readonly id: string;
    readonly sender: "user" | "bot";
    readonly text: string;
  }> = [];
  // Only human words reach the bot's chat — never protocol or JSON.
  const u = stripJarvisProtocol(userText).text.slice(0, 8000);
  const b = stripJarvisProtocol(assistantText).text.slice(0, 8000);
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
    const text = sanitizeClientFacingContextText(stripJarvisProtocol(msg.text).text);
    if (!text) continue;
    const role: "user" | "assistant" = msg.sender === "user" ? "user" : "assistant";
    fromBot.push({ role, text: text.slice(0, 1400) });
  }
  const merged: JarvisContextTurn[] = [...fromBot];
  for (const turn of sessionTurns.slice(-MAX_PERSISTED_TURNS)) {
    if (activeBotId && turn.botId && turn.botId !== activeBotId) continue;
    const clean = sanitizeClientFacingContextText(stripJarvisProtocol(turn.text).text);
    if (!clean || repeatsPersonal(clean)) continue;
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

export function registerJarvisOrchestratorBridge(bridge: JarvisOrchestratorBridge | null): void {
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
      (bot) => bot.name.toLowerCase().includes(lower) || lower.includes(bot.name.toLowerCase()),
    );
    if (partial) return partial;
    for (const [pattern, canonical] of BOT_NAME_ALIASES) {
      if (pattern.test(clean)) {
        const aliased = bots.find(
          (bot) =>
            bot.id.toLowerCase().includes(canonical) || bot.name.toLowerCase().includes(canonical),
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

/**
 * Builds a concise cross-bot Shared Board + Connected Computers summary to feed
 * into Jarvis's `orchestratorState` so every Quick Bar turn knows active bursts,
 * waiting reviews, cross-bot microthreads, and available compute hands.
 */
export function buildSharedBoardOrchestratorSummary(input: {
  readonly board?: AccountSharedBoard | null;
  readonly computers?: readonly ConnectedComputer[];
}): string | null {
  const lines: string[] = [];
  const board = input.board;

  if (board) {
    if (board.active_count > 0 || board.waiting_review_count > 0) {
      lines.push(
        `Shared board: ${board.active_count} active, ${board.waiting_review_count} waiting review across ${board.bots_count} bots.`,
      );
    }
    const activeBursts = board.bursts.filter(
      (b) => b.running > 0 || b.queued > 0 || b.waiting_user > 0 || b.needs_review,
    );
    if (activeBursts.length > 0) {
      lines.push("Parallel bursts:");
      for (const burst of activeBursts.slice(0, 4)) {
        const parts = [`${burst.done}/${burst.total} done`];
        if (burst.running > 0) parts.push(`${burst.running} running`);
        if (burst.waiting_user > 0) parts.push(`${burst.waiting_user} waiting`);
        lines.push(`- [${burst.bot_name}] ${burst.title} (${parts.join(", ")})`);
      }
    }
    const notableTasks = board.tasks.filter(
      (t) =>
        t.needs_review ||
        t.status === "waiting_user" ||
        t.status === "running" ||
        t.status === "queued",
    );
    if (notableTasks.length > 0) {
      lines.push("Board microthreads:");
      for (const task of notableTasks.slice(0, 6)) {
        const flag = task.needs_review ? "needs_review" : task.status;
        const summary = sanitizeClientFacingContextText(task.summary).slice(0, 90);
        lines.push(`- [${task.bot_name}] ${task.title} (${flag})${summary ? `: ${summary}` : ""}`);
      }
    }
  }

  const visibleComputers = (input.computers ?? []).filter(
    (comp) => comp.serviceHost !== true && comp.isHarnessHost !== true,
  );
  if (visibleComputers.length > 0) {
    const summary = visibleComputers
      .slice(0, 6)
      .map((comp) => `${comp.name} (${comp.kind}, ${comp.status})`)
      .join(", ");
    lines.push(`Connected computers: ${summary}`);
  }

  const joined = lines.join("\n").trim();
  return joined ? joined.slice(0, 1200) : null;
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
  readonly actionJournal?: readonly string[];
  readonly shortcutHints?: string | null;
  readonly orchestratorState?: string | null;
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

  const bridgeOrchestratorState = registeredBridge?.getOrchestratorState?.()?.trim() || "";
  const passedOrchestratorState = input.orchestratorState?.trim() || "";
  const combinedOrchestratorState = [passedOrchestratorState, bridgeOrchestratorState]
    .filter(Boolean)
    .join("\n")
    .trim();

  const axTree = safeAxTree(input.frontmostApp?.axTree);
  const frontmostUrl = frontmostUrlFromAxTree(input.frontmostApp?.axTree);
  return {
    ...(input.activeBot
      ? { activeBotId: input.activeBot.id, activeBotName: input.activeBot.name }
      : {}),
    ...(input.frontmostApp?.appName ? { frontmostApp: input.frontmostApp.appName } : {}),
    ...(input.frontmostApp?.windowTitle
      ? { frontmostWindowTitle: input.frontmostApp.windowTitle }
      : {}),
    ...(frontmostUrl ? { frontmostUrl } : {}),
    ...(axTree.length > 0 ? { axTree } : {}),
    canControlMac: input.canControlMac,
    accessibilityGranted: input.accessibilityGranted,
    ...(input.screenGranted !== undefined ? { screenGranted: input.screenGranted } : {}),
    ...(input.permissionAppName ? { permissionAppName: input.permissionAppName } : {}),
    bots,
    activeTasks: activeTasks.slice(0, 12),
    needsYou: needsYou.slice(0, 10),
    recentTurns: input.recentTurns.slice(-MAX_PERSISTED_TURNS),
    ...(input.actionJournal && input.actionJournal.length > 0
      ? { actionJournal: input.actionJournal.slice(-MAX_JOURNAL_LINES) }
      : {}),
    ...(input.shortcutHints?.trim() ? { shortcutHints: input.shortcutHints.trim() } : {}),
    ...(combinedOrchestratorState ? { orchestratorState: combinedOrchestratorState } : {}),
  };
}

/** Password fields never leave the Mac; other values are scrubbed of secrets. */
function safeAxTree(nodes: readonly DesktopAxNode[] | undefined): DesktopAxNode[] {
  if (!nodes) return [];
  return nodes.slice(0, 80).map((node) => {
    if (/secure|password/i.test(node.role)) {
      const { value: _hidden, ...rest } = node;
      return rest;
    }
    return node.value ? { ...node, value: redactSecrets(node.value) } : node;
  });
}

/** The page address shown in a browser's address bar, if the UI tree has it. */
export function frontmostUrlFromAxTree(nodes: readonly DesktopAxNode[] | undefined): string | null {
  for (const node of nodes ?? []) {
    if (!/text ?field|combo ?box/i.test(node.role)) continue;
    const value = node.value?.trim() ?? "";
    if (!value || value.includes(" ") || value.length > 600) continue;
    if (/^(?:https?:\/\/)?[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:[/:?#].*)?$/i.test(value)) return value;
  }
  return null;
}

const PLACE_FACT_RE =
  /\b(?:e-?mail|mail|gmail|outlook|calendar|drive|docs|notion|telegram)\b|почт|ящик|календар|диск|документ|телеграм|яндекс/i;

/** "Where things live" lines from the bot's memory (mail, calendar, drive…), ≤ 5. */
export function buildShortcutHints(memory: BotMemoryResponse | null | undefined): string | null {
  if (!memory) return null;
  const hints: string[] = [];
  for (const scope of Object.values(memory.scopes ?? {})) {
    for (const fact of scope.facts ?? []) {
      const text = fact.text?.trim();
      if (text && PLACE_FACT_RE.test(text) && !hints.includes(text)) hints.push(text.slice(0, 160));
      if (hints.length >= 5) break;
    }
    if (hints.length >= 5) break;
  }
  return hints.length > 0 ? redactSecrets(hints.join("; ")) : null;
}

// ---------------------------------------------------------------------------
// Pill action journal: one line per step, shared with the bot so "why didn't
// you do it?" has context (plan §2: last 1–2 action runs, ≤ 20 lines).
// ---------------------------------------------------------------------------

const JOURNAL_STORAGE_PREFIX = "uno-work:summon:journal:";
const MAX_JOURNAL_LINES = 20;

export function readActionJournal(botId: string | null): readonly string[] {
  if (!botId || typeof window === "undefined") return [];
  try {
    const parsed = JSON.parse(
      ownStorage()?.getItem(`${JOURNAL_STORAGE_PREFIX}${botId}`) ?? "[]",
    ) as unknown;
    return Array.isArray(parsed)
      ? parsed
          .filter((line): line is string => typeof line === "string")
          .map((line) => (repeatsPersonal(line) ? PERSONAL_PLACEHOLDER : line))
          .slice(-MAX_JOURNAL_LINES)
      : [];
  } catch {
    return [];
  }
}

export function appendActionJournal(
  botId: string | null,
  lines: readonly string[],
): readonly string[] {
  if (!botId || lines.length === 0 || typeof window === "undefined")
    return readActionJournal(botId);
  const stamp = new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  const next = [
    ...readActionJournal(botId),
    ...lines.map((line) =>
      repeatsPersonal(line)
        ? `${stamp} ${PERSONAL_PLACEHOLDER}`
        : `${stamp} ${redactSecrets(line).slice(0, 240)}`,
    ),
  ].slice(-MAX_JOURNAL_LINES);
  try {
    ownStorage()?.setItem(`${JOURNAL_STORAGE_PREFIX}${botId}`, JSON.stringify(next));
  } catch {
    // ignore quota errors
  }
  return next;
}

/**
 * `active_panel` for a real bot turn from the pill: what is on screen (app,
 * window, address, a short summary ≤ 2k) plus the pill's recent action journal.
 */
export function buildPillActivePanel(input: {
  readonly frontmost: DesktopFrontmostAppInfo | null;
  readonly screenSummary?: string | null;
  readonly sourceTitle?: string | null;
  readonly journal: readonly string[];
}): BotActivePanelContext | undefined {
  const app = input.frontmost?.appName?.trim() ?? "";
  const windowTitle = input.frontmost?.windowTitle?.trim() ?? "";
  const url = frontmostUrlFromAxTree(input.frontmost?.axTree);
  const summary = input.screenSummary?.trim()
    ? redactSecrets(input.screenSummary.trim()).slice(0, 2_000)
    : "";
  const lines: string[] = [];
  if (app) lines.push(`App: ${app}`);
  if (windowTitle) lines.push(`Window: ${windowTitle}`);
  if (url) lines.push(`Address: ${url}`);
  if (summary) lines.push(`On screen: ${summary}`);
  if (input.journal.length > 0) {
    lines.push(
      "",
      "Recent quick-bar actions on the Mac:",
      ...input.journal.slice(-MAX_JOURNAL_LINES).map((l) => `- ${l}`),
      "Only the quick bar acts on the Mac; you cannot. Never say you did something on the Mac unless a line above shows it for this very message.",
    );
  }
  if (lines.length === 0) return undefined;
  const title = app
    ? windowTitle
      ? `${app} — ${windowTitle}`
      : app
    : (input.sourceTitle ?? "Mac");
  return {
    source: url ? "url" : "app",
    ...(url ? { url: /^https?:/i.test(url) ? url : `https://${url}` } : {}),
    title: title.slice(0, 160),
    kind: "screen",
    content_excerpt: lines.join("\n").slice(0, 5_800),
  };
}

export {
  isReadOnlyShellCommand,
  redactSecrets,
  requiresActionConfirmation,
} from "@t3tools/shared/jarvisShellPolicy";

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
    case "highlight_element": {
      const label = action.label?.trim() || action.target?.trim() || "screen area";
      return action.app ? `Highlight "${label}" in ${action.app}` : `Highlight "${label}"`;
    }
    case "clear_annotations":
      return "Clear screen highlights";
    case "run_shell": {
      const preview =
        action.command.length > 56 ? `${action.command.slice(0, 53)}…` : action.command;
      return `Run \`${preview}\``;
    }
  }
}

export interface JarvisVisualResult {
  readonly ok: true;
  readonly kind: "image" | "html" | "diagram";
  readonly title: string;
  readonly imageUrl?: string;
  readonly html?: string;
  readonly model?: string;
}

/** `?demo=1`: the Quick Bar's live model would get, and spend on, the person's own account. */
const SAMPLES_DONT_ASK_LINE =
  "These are sample bots. Open Uno without ?demo=1 in the address to ask your own.";

export async function requestJarvisVisual(
  input: {
    readonly kind: "image" | "html" | "diagram";
    readonly title?: string;
    readonly prompt?: string;
    readonly html?: string;
  },
  signal?: AbortSignal,
): Promise<JarvisVisualResult> {
  if (samplesOnly()) throw new Error(SAMPLES_DONT_ASK_LINE);
  const response = await fetch("/api/uno/jarvis/visual", {
    method: "POST",
    headers: { "content-type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify(input),
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) {
    const errPayload = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new Error(errPayload?.error ?? `Visual generation failed (HTTP ${response.status}).`);
  }
  return (await response.json()) as JarvisVisualResult;
}

/** A Quick Bar turn failed; `code === "stt_failed"` means the voice could not be heard. */
export class JarvisStreamError extends Error {
  readonly code: string | undefined;
  constructor(message: string, code?: string) {
    super(message);
    this.name = "JarvisStreamError";
    this.code = code;
  }
}

export interface JarvisStreamResult {
  readonly directives: readonly JarvisDirective[];
  /** Human text only (protocol already stripped on the server; tidied here). */
  readonly text: string;
  readonly transcript: string;
  readonly cards: readonly JarvisRichCard[];
  readonly model: string;
  readonly ttftMs: number | null;
  readonly sttMs: number | null;
  readonly totalMs: number;
}

export async function streamJarvisRequest(
  payload: {
    readonly mode?: JarvisTurnMode;
    readonly text?: string;
    readonly audioBase64?: string;
    readonly audioMimeType?: string;
    readonly language?: string;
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
    readonly signal?: AbortSignal;
  } = {},
  fetchImpl: typeof fetch = fetch,
): Promise<JarvisStreamResult> {
  if (samplesOnly()) throw new JarvisStreamError(SAMPLES_DONT_ASK_LINE, "samples");
  const startedAt = Date.now();
  const response = await fetchImpl("/api/uno/jarvis/stream", {
    method: "POST",
    headers: { "content-type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify(payload),
    ...(handlers.signal ? { signal: handlers.signal } : {}),
  });
  if (!response.ok || !response.body) {
    const errPayload = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new JarvisStreamError(
      errPayload?.error ?? `Quick Bar failed (HTTP ${response.status}).`,
      "gateway",
    );
  }

  const directives: JarvisDirective[] = [];
  let fullText = "";
  let transcript = "";
  const cards: JarvisRichCard[] = [];
  let model = "";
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
        let event: JarvisStreamEvent;
        try {
          event = JSON.parse(line.slice(5).trim()) as JarvisStreamEvent;
        } catch {
          continue;
        }
        switch (event.type) {
          case "meta":
            model = event.model;
            ttftMs = event.ttftMs;
            handlers.onMeta?.({ model: event.model, ttftMs: event.ttftMs });
            break;
          case "transcript":
            transcript = event.text;
            if (typeof event.sttMs === "number") sttMs = event.sttMs;
            handlers.onTranscript?.(event.text, event.sttMs);
            break;
          case "directive":
            directives.push(event.directive);
            handlers.onDirective?.(event.directive);
            break;
          case "card":
            cards.push(event.card);
            handlers.onCard?.(event.card);
            break;
          case "delta":
            fullText += event.text;
            handlers.onDelta?.(event.text);
            break;
          case "done":
            totalMs = event.totalMs;
            if (event.ttftMs !== null) ttftMs = event.ttftMs;
            if (typeof event.sttMs === "number") sttMs = event.sttMs;
            break;
          case "error":
            throw new JarvisStreamError(event.message, event.code);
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

  // Safety net: whatever slipped through is pulled out here too.
  const cleaned = stripJarvisProtocol(
    fullText,
    payload.context.activeBotId ? { defaultBotId: payload.context.activeBotId } : {},
  );
  return {
    directives: [...directives, ...cleaned.directives],
    text: cleaned.text,
    transcript,
    cards: [...cards, ...cleaned.cards],
    model,
    ttftMs,
    sttMs,
    totalMs: totalMs || Date.now() - startedAt,
  };
}
