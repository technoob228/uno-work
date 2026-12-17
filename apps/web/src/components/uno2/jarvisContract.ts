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
import type {
  AccountSharedBoard,
  BotInboxItem,
  BotMessage,
  BotProfile,
  BotTask,
  ConnectedComputer,
} from "../../uno2/types";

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
  readonly output?: string;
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
        lines.push(
          `- [${task.bot_name}] ${task.title} (${flag})${summary ? `: ${summary}` : ""}`,
        );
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
    ...(combinedOrchestratorState ? { orchestratorState: combinedOrchestratorState } : {}),
  };
}

const IRREVERSIBLE_TARGET_RE =
  /\b(send|submit|delete|remove|trash|erase|pay|buy|purchase|checkout|confirm|deploy|publish|quit|close|sign\s*out|log\s*out|unsubscribe|reset|wipe)\b|отправ|удал|оплат|куп|закры|выйт|опублик|депло|сброс|подтверд/i;

const SENSITIVE_SHELL_ARG_RE =
  /(?:^|\/)(?:\.env(?:\.|$)|id_rsa|id_ed25519|id_ecdsa|known_hosts|credentials|\.netrc|\.npmrc|\.pypirc|\.git-credentials|secrets?\.(?:json|ya?ml|env|txt))|keychain/i;

const SAFE_READONLY_SHELL_COMMANDS = new Set([
  "ls",
  "ll",
  "la",
  "pwd",
  "stat",
  "file",
  "wc",
  "head",
  "tail",
  "cat",
  "bat",
  "tree",
  "du",
  "df",
  "rg",
  "grep",
  "egrep",
  "fgrep",
  "cut",
  "sort",
  "uniq",
  "tr",
  "jq",
  "ps",
  "lsof",
  "pgrep",
  "uptime",
  "whoami",
  "id",
  "uname",
  "sw_vers",
  "hostname",
  "date",
  "cal",
  "which",
  "where",
  "type",
  "echo",
  "printf",
  "basename",
  "dirname",
  "realpath",
  "readlink",
  "md5",
  "shasum",
  "sha256sum",
  "ifconfig",
  "vm_stat",
]);

const VERSION_ONLY_RUNTIMES = new Set([
  "node",
  "bun",
  "deno",
  "python",
  "python3",
  "go",
  "rustc",
  "cargo",
  "swift",
  "ruby",
  "java",
  "javac",
  "clang",
  "gcc",
  "xcodebuild",
  "npm",
  "pnpm",
  "yarn",
]);

const SAFE_GIT_READONLY_SUBCOMMANDS = new Set([
  "status",
  "diff",
  "log",
  "show",
  "rev-parse",
  "ls-files",
  "ls-tree",
  "blame",
  "shortlog",
  "describe",
  "name-rev",
  "merge-base",
  "rev-list",
  "cat-file",
  "count-objects",
  "grep",
]);

const FORBIDDEN_GIT_BRANCH_FLAGS = new Set([
  "-d",
  "-D",
  "-m",
  "-M",
  "-c",
  "-C",
  "-f",
  "--delete",
  "--move",
  "--copy",
  "--force",
  "--set-upstream-to",
  "--unset-upstream",
  "--edit-description",
]);

const FORBIDDEN_FIND_FLAGS = new Set([
  "-delete",
  "-exec",
  "-execdir",
  "-ok",
  "-okdir",
  "-fprint",
  "-fprint0",
  "-fprintf",
  "-fls",
]);

function splitSafeShellSegments(command: string): string[] | null {
  const trimmed = command.trim();
  if (!trimmed || trimmed.length > 600 || trimmed.includes("\0") || /[\r\n]/.test(trimmed)) {
    return null;
  }

  const segments: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;

  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i]!;
    const next = trimmed[i + 1] ?? "";

    if (quote === "'") {
      if (ch === "'") quote = null;
      current += ch;
      continue;
    }

    if (ch === "\\" && next) {
      current += ch + next;
      i += 1;
      continue;
    }

    if (quote === '"') {
      // Disallow command substitution or variable expansion inside double quotes.
      if (ch === "`" || (ch === "$" && (next === "(" || next === "{"))) return null;
      if (ch === '"') quote = null;
      current += ch;
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }

    // Disallow redirections, subshells, command substitution, backgrounding, semicolons.
    if (
      ch === ";" ||
      ch === ">" ||
      ch === "<" ||
      ch === "`" ||
      ch === "(" ||
      ch === ")" ||
      (ch === "$" && (next === "(" || next === "{"))
    ) {
      return null;
    }

    if (ch === "|") {
      const piece = current.trim();
      if (!piece) return null;
      segments.push(piece);
      current = "";
      if (next === "|") i += 1;
      continue;
    }

    if (ch === "&") {
      if (next !== "&") return null;
      const piece = current.trim();
      if (!piece) return null;
      segments.push(piece);
      current = "";
      i += 1;
      continue;
    }

    current += ch;
  }

  if (quote !== null) return null;
  const tail = current.trim();
  if (!tail) return null;
  segments.push(tail);
  return segments.length <= 6 ? segments : null;
}

function tokenizeShellSegment(segment: string): string[] | null {
  const tokens: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let hasToken = false;

  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i]!;
    const next = segment[i + 1] ?? "";
    if (quote === "'") {
      if (ch === "'") quote = null;
      else current += ch;
      continue;
    }
    if (ch === "\\" && next) {
      current += next;
      hasToken = true;
      i += 1;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') quote = null;
      else current += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current);
        current = "";
        hasToken = false;
      }
      continue;
    }
    current += ch;
    hasToken = true;
  }
  if (quote !== null) return null;
  if (hasToken) tokens.push(current);
  return tokens.length > 0 ? tokens : null;
}

function isReadOnlyGitSegment(args: readonly string[]): boolean {
  let idx = 0;
  while (idx < args.length) {
    const token = args[idx]!;
    if (token === "-C" || token === "--git-dir" || token === "--work-tree") {
      if (idx + 1 >= args.length) return false;
      idx += 2;
      continue;
    }
    if (token === "--no-pager" || token === "-P") {
      idx += 1;
      continue;
    }
    // Reject `git -c key=value` which can run arbitrary commands via pager/hooks.
    if (token.startsWith("-")) return false;
    break;
  }

  const sub = args[idx];
  if (!sub) return false;
  const rest = args.slice(idx + 1);

  if (SAFE_GIT_READONLY_SUBCOMMANDS.has(sub)) return true;
  if (sub === "branch") {
    for (const arg of rest) {
      if (FORBIDDEN_GIT_BRANCH_FLAGS.has(arg) || !arg.startsWith("-")) return false;
    }
    return true;
  }
  if (sub === "tag") {
    if (rest.length === 0) return true;
    return rest.every((arg) => arg === "-l" || arg === "--list" || !arg.startsWith("-")) &&
      rest.some((arg) => arg === "-l" || arg === "--list");
  }
  if (sub === "remote") {
    if (rest.length === 0) return true;
    return rest[0] === "-v" || rest[0] === "--verbose" || rest[0] === "show" || rest[0] === "get-url";
  }
  if (sub === "stash") {
    return rest[0] === "list" || rest[0] === "show";
  }
  if (sub === "config") {
    return rest.length > 0 && (rest[0] === "--get" || rest[0] === "--get-all" || rest[0] === "--list" || rest[0] === "-l");
  }
  return false;
}

function isReadOnlyCurlSegment(args: readonly string[]): boolean {
  let hasHead = false;
  let hasUrl = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg.startsWith("@")) return false;
    if (arg === "-I" || arg === "--head") {
      hasHead = true;
      continue;
    }
    if (/^-[sSiILf]+$/.test(arg)) {
      if (arg.includes("I")) hasHead = true;
      continue;
    }
    if (arg === "--max-time" || arg === "-m" || arg === "--connect-timeout") {
      if (i + 1 >= args.length) return false;
      i += 1;
      continue;
    }
    if (arg === "--silent" || arg === "--location" || arg === "--fail" || arg === "--show-error") {
      continue;
    }
    if (arg.startsWith("-")) {
      // Any other flag (-X, -d, -F, -T, -o, -O, -K, -H with auth, etc.) requires confirm.
      return false;
    }
    if (/^https?:\/\//i.test(arg)) {
      hasUrl = true;
      continue;
    }
    return false;
  }
  return hasHead && hasUrl;
}

function isReadOnlyShellSegment(segment: string): boolean {
  const tokens = tokenizeShellSegment(segment);
  if (!tokens || tokens.length === 0) return false;

  const cmd = tokens[0]!;
  // Reject env assignments (`PATH=...`), path-based execution (`./script`), or exotic tokens.
  if (cmd.includes("=") || cmd.includes("/") || !/^[a-z0-9._-]+$/i.test(cmd)) {
    return false;
  }
  const args = tokens.slice(1);
  if (args.some((arg) => SENSITIVE_SHELL_ARG_RE.test(arg))) {
    return false;
  }

  if (cmd === "git") return isReadOnlyGitSegment(args);
  if (cmd === "curl") return isReadOnlyCurlSegment(args);

  if (cmd === "find") {
    return !args.some((arg) => FORBIDDEN_FIND_FLAGS.has(arg));
  }

  if (cmd === "sort") {
    return !args.some((arg) => arg === "-o" || arg.startsWith("--output"));
  }

  if (cmd === "sysctl") {
    return !args.some((arg) => arg === "-w" || arg.includes("="));
  }

  if (cmd === "brew") {
    return (
      args.length > 0 &&
      (args[0] === "list" ||
        args[0] === "info" ||
        args[0] === "outdated" ||
        args[0] === "--version" ||
        args[0] === "-v")
    );
  }

  if (cmd === "gh") {
    if (args.length === 1 && (args[0] === "--version" || args[0] === "status")) return true;
    if (args[0] === "auth" && args[1] === "status") return true;
    if (
      (args[0] === "pr" || args[0] === "issue" || args[0] === "run") &&
      (args[1] === "list" || args[1] === "status" || args[1] === "view")
    ) {
      return true;
    }
    if (args[0] === "repo" && args[1] === "view") return true;
    return false;
  }

  if (VERSION_ONLY_RUNTIMES.has(cmd)) {
    return (
      args.length === 1 &&
      (args[0] === "-v" || args[0] === "-V" || args[0] === "--version" || args[0] === "version")
    );
  }

  return SAFE_READONLY_SHELL_COMMANDS.has(cmd);
}

/**
 * Default-deny safety guard for silent background `run_shell` execution on Mac.
 * Returns `true` ONLY for strictly read-only inspection / local dev status
 * commands (and safe pipelines/chains of them). Everything mutating,
 * destructive, network-writing, secret-reading, or shell-injecting returns
 * `false` so the Quick Bar pauses for explicit 1-click user confirmation.
 */
export function isReadOnlyShellCommand(command: string): boolean {
  const segments = splitSafeShellSegments(command);
  if (!segments) return false;
  return segments.every((segment) => isReadOnlyShellSegment(segment));
}

/**
 * Strict client-side confirmation guard: irreversible desktop actions ALWAYS
 * require explicit user confirmation even if the model forgot `confirm: true`.
 */
export function requiresActionConfirmation(action: DesktopComputerAction): boolean {
  if (action.confirm === true) return true;
  if (
    action.type === "open_app" ||
    action.type === "focus_window" ||
    action.type === "open_url" ||
    action.type === "highlight_element" ||
    action.type === "clear_annotations"
  ) {
    return false;
  }
  if (action.type === "run_shell") {
    return !isReadOnlyShellCommand(action.command);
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

export async function requestJarvisVisual(
  input: {
    readonly kind: "image" | "html" | "diagram";
    readonly title?: string;
    readonly prompt?: string;
    readonly html?: string;
  },
  signal?: AbortSignal,
): Promise<JarvisVisualResult> {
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
  readonly directives: readonly JarvisDirective[];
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
  const directives: JarvisDirective[] = [];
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
          directives.push(event.directive);
          if (event.directive.kind !== "answer" || directives.length === 1) {
            directive = event.directive;
          }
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
    directives: directives.length > 0 ? directives : [{ kind: "answer" }],
    text: fullText.trim(),
    transcript,
    cards,
    model,
    ttftMs,
    sttMs,
    totalMs: totalMs || Date.now() - startedAt,
  };
}
