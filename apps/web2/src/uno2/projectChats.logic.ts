/**
 * Pure contract normalization, deduplication, and Mac local-thread sync snapshot
 * builders for Automatic Project Threads ("Project chats").
 *
 * Strictly mirrors Track 2's live `uno-fluid-bot` contract (`GET /v1/bots/{id}/project-chats`,
 * `GET /v1/board?include_project_chats=1`, `POST /v1/project-chats/sync`) while keeping
 * backward-compatible parsing for legacy fields (`computer`, `computer_kind`, `last_summary`,
 * `status: "waiting"`).
 *
 * Zero React/store/HTTP imports so both `fluidBotsClient.ts` and hooks can share it cleanly.
 *
 * @module uno2/projectChats.logic
 */
import type { EnvironmentState } from "../store";
import type { Project, SidebarThreadSummary } from "../types";
import type {
  BotProfile,
  BotProjectChat,
  BotProjectChatComputerStatus,
  BotProjectChatCounts,
  BotProjectChatsResponse,
  ProjectChatSyncInput,
  ProjectChatSyncItemInput,
} from "./types";

const MAX_SYNC_CHATS = 40;
const MAX_SYNC_WINDOW_MS = 72 * 3_600_000;
const MAX_SYNC_PAYLOAD_BYTES = 120_000;

function nonEmptyStr(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function normalizeSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^~\/|^\//, "")
    .replace(/\/+$/, "")
    .replace(/[^a-z0-9а-яё]+/gi, "-")
    .replace(/^-+|-+$/g, "");
}

export function pathBasename(raw: string): string {
  const clean = raw.trim().replace(/[\\/]+$/, "");
  const parts = clean.split(/[\\/]/).filter(Boolean);
  return parts.at(-1) ?? clean;
}

export function normalizeHomePath(raw: string): string {
  return raw
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/i, "~")
    .replace(/\/+$/, "");
}

function lastPathSegment(raw: string): string {
  const parts = raw.split("/");
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    if (parts[i]) return parts[i]!;
  }
  return "";
}

/** Matches Track 2's `projectFromCwd` helper so we never trip anti-spoofing mismatches. */
export function projectFromCwd(cwd: string): string {
  const normalized = normalizeHomePath(cwd);
  if (!normalized || normalized === "~" || normalized === "/") return "";
  const match = /\/(?:projects|worktrees|wt)\/([^/]+)/i.exec(normalized);
  if (match?.[1]) return match[1];
  const last = lastPathSegment(normalized);
  return last === "~" ? "" : last;
}

/** Set of normalized project names/slugs a bot watches (empty when none configured). */
export function botProjectTokens(bots: readonly BotProfile[]): ReadonlySet<string> {
  const tokens = new Set<string>();
  for (const bot of bots) {
    for (const slug of bot.projects) {
      if (slug === "*") continue;
      const n = normalizeSlug(slug);
      if (n) tokens.add(n);
    }
    for (const [slug, path] of Object.entries(bot.workspace_paths ?? {})) {
      const nSlug = normalizeSlug(slug);
      if (nSlug) tokens.add(nSlug);
      const nBase = normalizeSlug(pathBasename(path));
      if (nBase) tokens.add(nBase);
    }
  }
  return tokens;
}

export function hasWildcardProjectBot(bots: readonly BotProfile[]): boolean {
  return bots.some((bot) => bot.projects.includes("*"));
}

/** Matches a Uno Work store project against the bot's project tokens. */
export function projectMatchesBotTokens(
  project: Pick<Project, "name" | "cwd">,
  tokens: ReadonlySet<string>,
): boolean {
  if (tokens.size === 0) return false;
  const byName = normalizeSlug(project.name);
  if (byName && tokens.has(byName)) return true;
  const byCwd = normalizeSlug(pathBasename(project.cwd));
  if (byCwd && tokens.has(byCwd)) return true;
  const byCwdProject = normalizeSlug(projectFromCwd(project.cwd));
  if (byCwdProject && tokens.has(byCwdProject)) return true;
  return false;
}

export function inferComputerKind(
  computerName: string,
  explicit?: BotProjectChat["computer_kind"],
  isOwnComputer?: boolean,
): "mac" | "cloud" | "other" {
  if (isOwnComputer === true) return "mac";
  if (isOwnComputer === false) return "cloud";
  if (explicit === "mac" || explicit === "cloud" || explicit === "other") return explicit;
  const lower = computerName.trim().toLowerCase();
  if (/\b(?:mac|macbook|imac|local|studio|air)\b/.test(lower)) return "mac";
  if (/\b(?:cloud|uno-|box-|vps|vm|ninja|ephemeral|spark)\b/.test(lower)) return "cloud";
  return "other";
}

function deriveSummaryLine(input: {
  readonly status: string;
  readonly last_summary?: string | undefined;
  readonly last_human_ask?: string | undefined;
  readonly last_assistant_snippet?: string | undefined;
  readonly ended_note?: string | undefined;
}): string | undefined {
  if (input.last_summary) return input.last_summary;
  if (input.status === "running") {
    return input.last_human_ask ?? input.ended_note ?? input.last_assistant_snippet;
  }
  if (input.status === "waiting_user" || input.status === "waiting") {
    return input.last_assistant_snippet ?? input.ended_note ?? input.last_human_ask;
  }
  return input.ended_note ?? input.last_assistant_snippet ?? input.last_human_ask;
}

/**
 * Normalizes one project chat item from Track 2's live contract OR legacy fields
 * (`computer`, `computer_kind`, `last_summary`, `status: "waiting"`).
 */
export function normalizeProjectChat(raw: unknown): BotProjectChat | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const threadId = nonEmptyStr(rec["thread_id"]);
  if (!threadId) return null;

  const project = nonEmptyStr(rec["project"]) ?? "";
  const title = nonEmptyStr(rec["title"]) ?? (project || "Untitled chat");
  const isOwnExplicit =
    typeof rec["is_own_computer"] === "boolean" ? rec["is_own_computer"] : undefined;
  const explicitKind =
    rec["computer_kind"] === "mac" ||
    rec["computer_kind"] === "cloud" ||
    rec["computer_kind"] === "other"
      ? rec["computer_kind"]
      : undefined;
  const computerId = nonEmptyStr(rec["computer_id"]);
  const computerName =
    nonEmptyStr(rec["computer_name"]) ??
    nonEmptyStr(rec["computer"]) ??
    (isOwnExplicit === true || explicitKind === "mac" ? "Mac" : "Cloud");
  const computerKind = inferComputerKind(computerName, explicitKind, isOwnExplicit);
  const isOwnComputer =
    isOwnExplicit !== undefined ? isOwnExplicit : computerKind === "mac";

  const rawStatus = nonEmptyStr(rec["status"])?.toLowerCase() ?? "done";
  const status: BotProjectChat["status"] =
    rawStatus === "running" ||
    rawStatus === "waiting_user" ||
    rawStatus === "waiting" ||
    rawStatus === "idle" ||
    rawStatus === "done" ||
    rawStatus === "error"
      ? rawStatus
      : rawStatus === "failed"
        ? "error"
        : rawStatus === "active"
          ? "running"
          : rawStatus;

  const app = nonEmptyStr(rec["app"]);
  const updatedAt = nonEmptyStr(rec["updated_at"]) ?? "";
  const startedAt = nonEmptyStr(rec["started_at"]);
  const lastHumanAsk = nonEmptyStr(rec["last_human_ask"]);
  const lastAssistantSnippet = nonEmptyStr(rec["last_assistant_snippet"]);
  const endedNote = nonEmptyStr(rec["ended_note"]);
  const explicitSummary = nonEmptyStr(rec["last_summary"]);
  const lastSummary = deriveSummaryLine({
    status,
    last_summary: explicitSummary,
    last_human_ask: lastHumanAsk,
    last_assistant_snippet: lastAssistantSnippet,
    ended_note: endedNote,
  });
  const id = nonEmptyStr(rec["id"]);
  const environmentId = nonEmptyStr(rec["environment_id"]);
  const source = nonEmptyStr(rec["source"]);
  const attachedTaskId = nonEmptyStr(rec["attached_task_id"]);
  const attachedBotId = nonEmptyStr(rec["attached_bot_id"]);

  return {
    ...(id ? { id } : {}),
    thread_id: threadId,
    project,
    title,
    status,
    ...(app ? { app } : {}),
    ...(computerId ? { computer_id: computerId } : {}),
    computer_name: computerName,
    is_own_computer: isOwnComputer,
    computer: computerName,
    computer_kind: computerKind,
    ...(environmentId ? { environment_id: environmentId } : {}),
    updated_at: updatedAt,
    ...(startedAt ? { started_at: startedAt } : {}),
    ...(lastHumanAsk ? { last_human_ask: lastHumanAsk } : {}),
    ...(lastAssistantSnippet ? { last_assistant_snippet: lastAssistantSnippet } : {}),
    ...(endedNote ? { ended_note: endedNote } : {}),
    ...(lastSummary ? { last_summary: lastSummary } : {}),
    ...(source ? { source } : {}),
    ...(attachedTaskId ? { attached_task_id: attachedTaskId } : {}),
    ...(attachedBotId ? { attached_bot_id: attachedBotId } : {}),
  };
}

export function normalizeProjectChatComputerStatus(
  raw: unknown,
): BotProjectChatComputerStatus | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const computerId = nonEmptyStr(rec["computer_id"]);
  if (!computerId) return null;
  const isOwn = rec["is_own_computer"] === true;
  const computerName =
    nonEmptyStr(rec["computer_name"]) ?? (isOwn ? `Mac ${computerId}` : `Cloud ${computerId}`);
  const state = nonEmptyStr(rec["state"]) ?? "ok";
  const syncedAt = nonEmptyStr(rec["synced_at"]);
  const chatsCount = Math.max(0, Math.floor(finiteNumber(rec["chats_count"]) ?? 0));
  const note = nonEmptyStr(rec["note"]);
  return {
    computer_id: computerId,
    computer_name: computerName,
    is_own_computer: isOwn,
    state,
    ...(syncedAt ? { synced_at: syncedAt } : {}),
    chats_count: chatsCount,
    ...(note ? { note } : {}),
  };
}

export function computeProjectChatCounts(
  chats: readonly BotProjectChat[],
): BotProjectChatCounts {
  let running = 0;
  let waiting_user = 0;
  let done = 0;
  let error = 0;
  for (const chat of chats) {
    if (chat.status === "running") running += 1;
    else if (chat.status === "waiting_user" || chat.status === "waiting") waiting_user += 1;
    else if (chat.status === "error") error += 1;
    else done += 1;
  }
  return { total: chats.length, running, waiting_user, done, error };
}

export function emptyProjectChatsResponse(botId: string): BotProjectChatsResponse {
  return {
    bot_id: botId,
    projects: [],
    synced_at: "",
    stale: false,
    chats: [],
    computers: [],
    counts: { total: 0, running: 0, waiting_user: 0, done: 0, error: 0 },
  };
}

export function normalizeProjectChatsResponse(
  botId: string,
  raw: unknown,
): BotProjectChatsResponse {
  if (Array.isArray(raw)) {
    const chats = raw
      .map(normalizeProjectChat)
      .filter((item): item is BotProjectChat => item !== null);
    return {
      bot_id: botId,
      projects: [],
      synced_at: "",
      stale: false,
      chats,
      computers: [],
      counts: computeProjectChatCounts(chats),
    };
  }
  if (!raw || typeof raw !== "object") return emptyProjectChatsResponse(botId);
  const rec = raw as Record<string, unknown>;
  const rawChats = Array.isArray(rec["chats"])
    ? rec["chats"]
    : Array.isArray(rec["project_chats"])
      ? rec["project_chats"]
      : [];
  const chats = rawChats
    .map(normalizeProjectChat)
    .filter((item): item is BotProjectChat => item !== null);
  const rawComputers = Array.isArray(rec["computers"]) ? rec["computers"] : [];
  const computers = rawComputers
    .map(normalizeProjectChatComputerStatus)
    .filter((item): item is BotProjectChatComputerStatus => item !== null);
  const projects = Array.isArray(rec["projects"])
    ? rec["projects"].map((p) => String(p ?? "").trim()).filter(Boolean)
    : [];
  const rawCounts =
    rec["counts"] && typeof rec["counts"] === "object"
      ? (rec["counts"] as Record<string, unknown>)
      : null;
  const computed = computeProjectChatCounts(chats);
  const counts: BotProjectChatCounts = rawCounts
    ? {
        total: finiteNumber(rawCounts["total"]) ?? computed.total,
        running: finiteNumber(rawCounts["running"]) ?? computed.running,
        waiting_user: finiteNumber(rawCounts["waiting_user"]) ?? computed.waiting_user,
        done: finiteNumber(rawCounts["done"]) ?? computed.done,
        error: finiteNumber(rawCounts["error"]) ?? computed.error,
      }
    : computed;
  return {
    bot_id: nonEmptyStr(rec["bot_id"]) ?? botId,
    projects,
    synced_at: nonEmptyStr(rec["synced_at"]) ?? "",
    stale: rec["stale"] === true,
    chats,
    computers,
    counts,
  };
}

const STATUS_PRIORITY: Readonly<Record<string, number>> = {
  waiting_user: 0,
  waiting: 0,
  running: 1,
  error: 2,
  idle: 3,
  done: 4,
};

function updatedMs(iso: string | undefined): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

function mergeTwoChats(existing: BotProjectChat, incoming: BotProjectChat): BotProjectChat {
  const keepIncoming = updatedMs(incoming.updated_at) > updatedMs(existing.updated_at);
  const primary = keepIncoming ? incoming : existing;
  const secondary = keepIncoming ? existing : incoming;
  const computerName = primary.computer_name || primary.computer || secondary.computer_name || secondary.computer;
  const isOwnComputer =
    primary.is_own_computer ??
    secondary.is_own_computer ??
    inferComputerKind(computerName, primary.computer_kind ?? secondary.computer_kind) === "mac";
  const computerKind = inferComputerKind(
    computerName,
    primary.computer_kind ?? secondary.computer_kind,
    isOwnComputer,
  );
  const lastHumanAsk = primary.last_human_ask ?? secondary.last_human_ask;
  const lastAssistantSnippet = primary.last_assistant_snippet ?? secondary.last_assistant_snippet;
  const endedNote = primary.ended_note ?? secondary.ended_note;
  const lastSummary =
    primary.last_summary ??
    secondary.last_summary ??
    deriveSummaryLine({
      status: primary.status,
      last_human_ask: lastHumanAsk,
      last_assistant_snippet: lastAssistantSnippet,
      ended_note: endedNote,
    });
  return {
    ...secondary,
    ...primary,
    computer_id: primary.computer_id ?? secondary.computer_id,
    computer_name: computerName,
    computer: computerName,
    is_own_computer: isOwnComputer,
    computer_kind: computerKind,
    environment_id: existing.environment_id ?? incoming.environment_id,
    ...(primary.app ?? secondary.app ? { app: primary.app ?? secondary.app } : {}),
    ...(lastHumanAsk ? { last_human_ask: lastHumanAsk } : {}),
    ...(lastAssistantSnippet ? { last_assistant_snippet: lastAssistantSnippet } : {}),
    ...(endedNote ? { ended_note: endedNote } : {}),
    ...(lastSummary ? { last_summary: lastSummary } : {}),
    ...(primary.attached_task_id ?? secondary.attached_task_id
      ? { attached_task_id: primary.attached_task_id ?? secondary.attached_task_id }
      : {}),
    ...(primary.attached_bot_id ?? secondary.attached_bot_id
      ? { attached_bot_id: primary.attached_bot_id ?? secondary.attached_bot_id }
      : {}),
  };
}

/** Deduplicate and order project chats: waiting/running first, then newest activity. */
export function mergeProjectChats(
  sources: readonly (readonly BotProjectChat[])[],
  projectFilter?: ReadonlySet<string>,
): readonly BotProjectChat[] {
  const entries: BotProjectChat[] = [];
  for (const list of sources) {
    for (const rawChat of list) {
      const chat = normalizeProjectChat(rawChat);
      if (!chat) continue;
      if (projectFilter && projectFilter.size > 0) {
        const token = normalizeSlug(chat.project);
        if (token && !projectFilter.has(token)) continue;
      }
      const matchIndex = entries.findIndex((existing) => {
        if (existing.thread_id !== chat.thread_id) return false;
        if (existing.computer_id && chat.computer_id && existing.computer_id !== chat.computer_id) {
          return false;
        }
        return true;
      });
      if (matchIndex === -1) {
        entries.push(chat);
      } else {
        entries[matchIndex] = mergeTwoChats(entries[matchIndex]!, chat);
      }
    }
  }
  return entries.toSorted((a, b) => {
    const pa = STATUS_PRIORITY[a.status] ?? 3;
    const pb = STATUS_PRIORITY[b.status] ?? 3;
    if (pa !== pb) return pa - pb;
    return updatedMs(b.updated_at) - updatedMs(a.updated_at) || a.thread_id.localeCompare(b.thread_id);
  });
}

/** Deduplicate computer status records across per-bot responses and `/v1/board`. */
export function mergeProjectChatComputers(
  sources: readonly (readonly BotProjectChatComputerStatus[])[],
): readonly BotProjectChatComputerStatus[] {
  const byId = new Map<string, BotProjectChatComputerStatus>();
  for (const list of sources) {
    for (const comp of list) {
      if (!comp.computer_id) continue;
      const existing = byId.get(comp.computer_id);
      if (!existing) {
        byId.set(comp.computer_id, comp);
        continue;
      }
      const compMs = updatedMs(comp.synced_at);
      const existingMs = updatedMs(existing.synced_at);
      const preferNew =
        compMs !== existingMs
          ? compMs > existingMs
          : comp.state === "ok" && existing.state !== "ok";
      if (preferNew) {
        byId.set(comp.computer_id, {
          ...comp,
          chats_count: comp.state === "ok" ? Math.max(comp.chats_count, existing.chats_count) : comp.chats_count,
        });
      } else if (comp.state === "ok" && existing.state === "ok") {
        byId.set(comp.computer_id, {
          ...existing,
          chats_count: Math.max(comp.chats_count, existing.chats_count),
        });
      }
    }
  }
  return [...byId.values()].toSorted(
    (a, b) =>
      Number(b.is_own_computer) - Number(a.is_own_computer) ||
      a.computer_name.localeCompare(b.computer_name),
  );
}

// ── Client-side secret redaction & local Mac sync snapshot builder ──────────

const SECRET_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi,
  /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}/g,
  /\buno_(?:agt|cmp|usr|bot|tok|key)_[A-Za-z0-9_-]{10,}/gi,
  /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{16,}/g,
  /\bAIza[0-9A-Za-z_-]{24,}/g,
  /\bxox[baprs]-[0-9A-Za-z-]{16,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|secret[_-]?key|password|passwd|private[_-]?key)\s*[:=]\s*["']?[^\s"'`]{6,}["']?/gi,
];

function stripControlChars(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    out += code <= 0x1f || (code >= 0x7f && code <= 0x9f) ? " " : raw[i]!;
  }
  return out;
}

/** Scrubs secrets, control chars, and extra whitespace before pushing local chat metadata. */
export function sanitizeProjectChatSnippet(raw: string | null | undefined, maxLen: number): string {
  if (!raw) return "";
  let text = raw;
  for (const pattern of SECRET_PATTERNS) {
    text = text.replace(pattern, "[redacted]");
  }
  text = stripControlChars(text).replace(/\s+/g, " ").trim();
  if (text.length <= maxLen) return text;
  return `${text.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

/**
 * Strictly fail-closed folder gate for pushing local Mac threads:
 * - empty `allowedFolders` → never allowed
 * - `"~"` or `"~/"` → any non-hidden folder under home is allowed
 * - explicit folder prefix → project cwd must equal or live inside that folder
 * Never bypasses `botAllowedFolders` for unrelated directories.
 */
export function isLocalCwdAllowedForBotSync(
  cwd: string,
  allowedFolders: readonly string[],
): boolean {
  if (allowedFolders.length === 0) return false;
  const normCwd = normalizeHomePath(cwd).toLowerCase();
  if (!normCwd || normCwd.split("/").includes("..")) return false;
  // Never sync projects inside hidden dotfiles directories (e.g. ~/.ssh, ~/.config)
  if (normCwd.split("/").some((segment) => segment.startsWith(".") && segment !== "~")) {
    return false;
  }
  for (const rawFolder of allowedFolders) {
    const folder = normalizeHomePath(rawFolder).toLowerCase();
    if (!folder) continue;
    if (folder === "~") {
      if (normCwd === "~" || normCwd.startsWith("~/")) return true;
      continue;
    }
    if (normCwd === folder || normCwd.startsWith(`${folder}/`)) {
      return true;
    }
  }
  return false;
}

/** Matches Track 2's `isOwnComputerOpenToBot`: personal Macs are never auto-granted by `"*"`. */
export function isOwnComputerAllowedForBot(
  bot: Pick<BotProfile, "allowed_computers" | "personal_mac_ids">,
  computerId: string,
): boolean {
  const bare = computerId.trim().replace(/^(?:computer|box|mac|connect):/i, "");
  if (!bare) return false;
  const matches = (entry: string) =>
    entry !== "*" &&
    (entry === bare ||
      entry === `computer:${bare}` ||
      entry === `mac:${bare}` ||
      entry === `box:${bare}`);
  return (
    bot.allowed_computers.some(matches) ||
    (bot.personal_mac_ids?.some(matches) ?? false)
  );
}

function resolveBotProjectSlug(
  project: Pick<Project, "name" | "cwd">,
  bots: readonly BotProfile[],
): string | null {
  const cwdName = normalizeSlug(projectFromCwd(project.cwd));
  const baseName = normalizeSlug(pathBasename(project.cwd));
  const projName = normalizeSlug(project.name);
  const normCwd = normalizeHomePath(project.cwd).toLowerCase();

  // 1. Exact workspace_paths match (longest path wins).
  let bestWorkspace: { readonly slug: string; readonly len: number } | null = null;
  for (const bot of bots) {
    for (const [slug, wsPath] of Object.entries(bot.workspace_paths ?? {})) {
      if (!slug || slug === "*" || !wsPath?.trim()) continue;
      const normWs = normalizeHomePath(wsPath).toLowerCase();
      if (normWs && (normCwd === normWs || normCwd.startsWith(`${normWs}/`))) {
        if (!bestWorkspace || normWs.length > bestWorkspace.len) {
          bestWorkspace = { slug, len: normWs.length };
        }
      }
    }
  }
  if (bestWorkspace) return bestWorkspace.slug;

  // 2. Direct match against explicit bot.projects slugs.
  for (const bot of bots) {
    for (const slug of bot.projects) {
      if (!slug || slug === "*") continue;
      const normSlug = normalizeSlug(slug);
      if (!normSlug) continue;
      if (normSlug === projName || normSlug === baseName || normSlug === cwdName) {
        return slug;
      }
    }
  }

  // 3. Match against workspace_paths slug/basename.
  for (const bot of bots) {
    for (const [slug, wsPath] of Object.entries(bot.workspace_paths ?? {})) {
      if (!slug || slug === "*") continue;
      const normSlug = normalizeSlug(slug);
      const normBase = normalizeSlug(pathBasename(wsPath));
      if (
        (normSlug && (normSlug === projName || normSlug === baseName || normSlug === cwdName)) ||
        (normBase && (normBase === projName || normBase === baseName || normBase === cwdName))
      ) {
        return slug;
      }
    }
  }

  return null;
}

function localSyncStatus(
  summary: SidebarThreadSummary | undefined,
  sessionStatus: string | undefined,
  hasError: boolean,
): "running" | "waiting_user" | "done" | "error" {
  if (summary?.hasPendingApprovals || summary?.hasPendingUserInput || summary?.personCalledAt) {
    return "waiting_user";
  }
  const st = summary?.session?.status ?? sessionStatus;
  if (st === "running" || st === "connecting") return "running";
  if (st === "error" || hasError) return "error";
  if (summary?.backgroundWork || summary?.childWork?.working) return "running";
  return "done";
}

function localEndedNote(summary: SidebarThreadSummary | undefined): string | undefined {
  if (!summary) return undefined;
  if (summary.hasPendingApprovals) return "Waiting for approval";
  if (summary.hasPendingUserInput) return "Waiting for your answer";
  if (summary.personCallReason?.trim()) {
    return sanitizeProjectChatSnippet(summary.personCallReason, 120) || undefined;
  }
  if (summary.branch?.trim()) {
    return sanitizeProjectChatSnippet(`Branch ${summary.branch.trim()}`, 120) || undefined;
  }
  return undefined;
}

/**
 * Builds a bounded, secret-redacted `ProjectChatSyncInput` snapshot from the
 * desktop app's local Mac `EnvironmentState` ready for `POST /v1/project-chats/sync`.
 */
export function buildLocalMacSyncPayload(input: {
  readonly computerId: string;
  readonly computerName: string;
  readonly allowedFolders: readonly string[];
  readonly bots: readonly BotProfile[];
  readonly localEnvState: EnvironmentState;
  readonly nowMs?: number | undefined;
}): { readonly payload: ProjectChatSyncInput; readonly fingerprint: string } {
  const nowMs = input.nowMs ?? Date.now();
  const cutoffMs = nowMs - MAX_SYNC_WINDOW_MS;
  const eligibleBots = input.bots.filter((bot) => isOwnComputerAllowedForBot(bot, input.computerId));
  const wildcard = hasWildcardProjectBot(eligibleBots);

  const candidates: Array<{ readonly item: ProjectChatSyncItemInput; readonly sortMs: number; readonly rank: number }> = [];

  for (const threadId of input.localEnvState.threadIds) {
    if (eligibleBots.length === 0) break;
    const summary = input.localEnvState.sidebarThreadSummaryById[threadId];
    const shell = input.localEnvState.threadShellById[threadId];
    if (!summary && !shell) continue;

    // Respect archive, assistant helper threads, subagents, and "Keep other agents out".
    if (summary?.archivedAt ?? shell?.archivedAt) continue;
    const assistantRole = summary?.assistantRole ?? shell?.assistantRole;
    if (assistantRole === "chat" || assistantRole === "spawned") continue;
    if (summary?.spawnKind === "subagent") continue;
    if (shell?.agentsClosedAt) continue;

    const projectId = summary?.projectId ?? shell?.projectId;
    const project = projectId ? input.localEnvState.projectById[projectId] : undefined;
    if (!project || !project.cwd) continue;

    const matchedSlug = resolveBotProjectSlug(project, eligibleBots);
    const hasExplicitMatch = matchedSlug !== null;
    if (!hasExplicitMatch && !wildcard) continue;
    if (!isLocalCwdAllowedForBotSync(project.cwd, input.allowedFolders)) {
      continue;
    }

    const updatedAt =
      summary?.updatedAt ??
      shell?.updatedAt ??
      summary?.latestUserMessageAt ??
      summary?.createdAt ??
      shell?.createdAt ??
      "";
    const startedAt = summary?.createdAt ?? shell?.createdAt ?? undefined;
    const sessionStatus = input.localEnvState.threadSessionById[threadId]?.status;
    const status = localSyncStatus(summary, sessionStatus, Boolean(shell?.error));
    const updMs = updatedMs(updatedAt);

    // Keep active threads always; recent done/error threads within 72h.
    if (status !== "running" && status !== "waiting_user" && updMs > 0 && updMs < cutoffMs) {
      continue;
    }

    const safeCwd = normalizeHomePath(project.cwd);
    const cwdSlug = normalizeSlug(projectFromCwd(safeCwd));
    const targetProject = matchedSlug ?? (project.name || pathBasename(project.cwd));
    // Only send `cwd` when `projectFromCwd(cwd)` agrees with `targetProject` so Track 2's
    // anti-spoofing check never sees a contradicting (project, cwd) pair for worktrees or aliases.
    const cwdAgrees = Boolean(cwdSlug) && cwdSlug === normalizeSlug(targetProject);

    // Extract latest in-memory human ask & assistant snippet without extra RPC calls.
    let lastHumanAsk: string | undefined;
    let lastAssistantSnippet: string | undefined;
    const messageIds = input.localEnvState.messageIdsByThreadId[threadId];
    const messageMap = input.localEnvState.messageByThreadId[threadId];
    if (messageIds && messageMap) {
      for (let i = messageIds.length - 1; i >= 0; i -= 1) {
        const msg = messageMap[messageIds[i]!];
        if (!msg || !msg.text) continue;
        if (!lastAssistantSnippet && msg.role === "assistant") {
          const clean = sanitizeProjectChatSnippet(msg.text, 240);
          if (clean) lastAssistantSnippet = clean;
        } else if (!lastHumanAsk && msg.role === "user" && !msg.sentByThreadId) {
          const clean = sanitizeProjectChatSnippet(msg.text, 200);
          if (clean) lastHumanAsk = clean;
        }
        if (lastHumanAsk && lastAssistantSnippet) break;
      }
    }

    const endedNote = localEndedNote(summary);
    const title =
      sanitizeProjectChatSnippet(summary?.title ?? shell?.title ?? "", 120) ||
      targetProject ||
      "Untitled chat";
    const projectTitle = sanitizeProjectChatSnippet(project.name, 100) || undefined;

    const item: ProjectChatSyncItemInput = {
      thread_id: threadId,
      project: targetProject,
      ...(cwdAgrees && safeCwd ? { cwd: safeCwd } : {}),
      ...(projectTitle ? { project_title: projectTitle } : {}),
      title,
      status,
      app: "Uno Work",
      ...(updatedAt ? { updated_at: updatedAt } : {}),
      ...(startedAt ? { started_at: startedAt } : {}),
      ...(lastHumanAsk ? { last_human_ask: lastHumanAsk } : {}),
      ...(lastAssistantSnippet ? { last_assistant_snippet: lastAssistantSnippet } : {}),
      ...(endedNote ? { ended_note: endedNote } : {}),
    };
    candidates.push({
      item,
      sortMs: updMs,
      rank: STATUS_PRIORITY[status] ?? 3,
    });
  }

  candidates.sort(
    (a, b) => a.rank - b.rank || b.sortMs - a.sortMs || a.item.thread_id.localeCompare(b.item.thread_id),
  );

  const computerName = sanitizeProjectChatSnippet(input.computerName, 60) || `Mac ${input.computerId}`;
  const kept: ProjectChatSyncItemInput[] = [];
  let estBytes = 256;
  for (const cand of candidates.slice(0, MAX_SYNC_CHATS)) {
    const size = JSON.stringify(cand.item).length + 2;
    if (estBytes + size > MAX_SYNC_PAYLOAD_BYTES) break;
    kept.push(cand.item);
    estBytes += size;
  }

  const payload: ProjectChatSyncInput = {
    computer_id: input.computerId,
    computer_name: computerName,
    is_own_computer: true,
    replace: true,
    chats: kept,
  };
  return { payload, fingerprint: JSON.stringify(payload) };
}
