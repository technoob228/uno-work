/**
 * Read-only Handover Inventory collector for Uno Work 2.0 ("Приёмка дел", X1).
 *
 * Strictly read-only: NEVER writes to SQLite, files, chats, or the cloud.
 * Collects a bounded, secret-redacted inventory of:
 * - Uno Work projects (with read-only `.git/config` + `.git/HEAD` inspection)
 * - Uno Work threads (active/waiting of any age + idle within `idle_days`,
 *   prioritized active → waiting → recent up to `max_deep_chats`, with
 *   `excerpt_bytes <= 2048` per deep thread and zero message text for
 *   `agentsClosedAt !== null` or titles-only threads)
 * - Uno 1.x assistant notes/instructions/facts/linked projects + connector flags
 *   (without ever reading connector tokens)
 * - Active automations (redacted `prompt_excerpt <= 512` bytes)
 * - Registered machine apps from `~/.uno/apps/*.json` (`id, name, type, port, runs` only)
 * - Optional local CLI sessions (only when `include_cli_history === true`)
 *
 * Contract: `CONTRACTS.md` Контракт А (`POST /api/manager/onboarding/inventory`).
 *
 * @module onboarding/handoverInventory
 */
import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import {
  automationExecutorOf,
  describeAutomationTrigger,
  isAssistantProjectId,
  type Automation,
  type OrchestrationLatestTurn,
  type OrchestrationSession,
} from "@t3tools/contracts";
import { parsePendingForYouState, pendingForYouView } from "@t3tools/shared/pendingForYou";
import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { deriveAgentThreadStatus, type AgentThreadStatus } from "../agentThreads/logic.ts";
import { resolveAssistantsDir } from "../assistants/assistantsDir.ts";
import { readBotMemory, readLegacyMemoryMd } from "../assistants/botMemoryStore.ts";
import {
  cleanText,
  MANIFEST_MAX_BYTES,
  MANIFEST_MAX_FILES,
  manifestIdFromFileName,
  parsePortValue,
} from "../machineApps/appManifest.ts";
import { resolveManifestDir } from "../machineApps/manifestDir.ts";
import { assertChatFilePath } from "../myComputer/import/chatPaths.ts";
import { scanAllCliSessions } from "../myComputer/import/chatScan.ts";
import {
  detectRunningCliProcesses,
  isCliSessionActiveInTerminal,
  type CliProcessProvider,
} from "../myComputer/import/cliProcessDetector.ts";
import type { ComputerAccess, ListEntry } from "../myComputer/import/computerAccess.ts";
import { MyComputerFailure } from "../myComputer/myComputerCore.ts";
import { parseSettingsBoxId } from "../unoBoxIdentity.ts";
import { createSecretRedactor, sanitizeGitRemote, type SecretRedactor } from "./secretRedactor.ts";

// ── Public Contract Types (Контракт А) ─────────────────────────────────

export interface HandoverInventoryRequest {
  readonly include_uno_chats?: boolean;
  readonly include_cli_history?: boolean;
  readonly read_cli_history?: boolean;
  readonly idle_days?: number;
  readonly max_deep_chats?: number;
}

export interface HandoverInventoryComputer {
  readonly environment_id?: string;
  readonly computer_id?: string;
  readonly box_id?: number;
  readonly name: string;
  readonly platform: string;
  readonly home_dir?: string;
  readonly is_local_mac?: boolean;
}

export interface HandoverInventoryProject {
  readonly id?: string;
  readonly name: string;
  readonly path: string;
  readonly git_remote?: string;
  readonly branch?: string;
  readonly is_uno_project: boolean;
}

export interface HandoverInventoryThreadMessage {
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly created_at?: string;
}

export interface HandoverInventoryThreadPullRequest {
  readonly number: number;
  readonly title?: string;
  readonly state?: string;
}

export type HandoverInventoryHandlerKind = "chat" | "assistant" | "bot" | null;

export interface HandoverInventoryThread {
  readonly thread_id: string;
  readonly title: string;
  readonly project_id?: string;
  readonly project_name?: string;
  readonly workspace_root?: string;
  readonly git_remote?: string;
  readonly status: AgentThreadStatus;
  readonly pending_approval_count: number;
  readonly pending_user_input_count: number;
  readonly has_actionable_plan: boolean;
  readonly pending_for_you: boolean;
  readonly goal_text?: string;
  readonly pinned: boolean;
  readonly archived: boolean;
  readonly agents_closed: boolean;
  readonly handler_kind?: HandoverInventoryHandlerKind;
  readonly handler_id?: string;
  readonly source?: string;
  readonly turn_count: number;
  readonly compacted: boolean;
  readonly created_at: string;
  readonly updated_at: string;
  readonly last_active_at: string;
  readonly first_user_message?: string;
  readonly last_messages?: ReadonlyArray<HandoverInventoryThreadMessage>;
  readonly pull_requests?: ReadonlyArray<HandoverInventoryThreadPullRequest>;
  readonly excerpt_bytes: number;
  readonly deep_included: boolean;
}

export interface HandoverInventoryAssistant {
  readonly present: boolean;
  readonly notes_excerpt?: string;
  readonly instructions_excerpt?: string;
  readonly facts?: ReadonlyArray<string>;
  readonly linked_projects?: ReadonlyArray<string>;
  readonly telegram_connected?: boolean;
  readonly slack_connected?: boolean;
}

export interface HandoverInventoryAutomation {
  readonly id: string;
  readonly title: string;
  readonly schedule?: string;
  readonly prompt_excerpt?: string;
  readonly enabled: boolean;
  readonly project_id?: string;
}

export interface HandoverInventoryApp {
  readonly id: string;
  readonly name: string;
  readonly type?: string;
  readonly port?: number;
  readonly runs?: string;
}

export type HandoverInventoryCliProvider = "claude" | "codex" | "antigravity" | "gemini";

export interface HandoverInventoryCliSession {
  readonly provider: HandoverInventoryCliProvider;
  readonly session_id: string;
  readonly title?: string;
  readonly cwd: string;
  readonly git_remote?: string;
  readonly first_user_message?: string;
  readonly last_assistant_message?: string;
  readonly started_at?: string;
  readonly last_active_at?: string;
  readonly active_in_terminal: boolean;
}

export interface HandoverInventoryAudit {
  readonly total_threads: number;
  readonly active_or_waiting: number;
  readonly recent_idle: number;
  readonly deep_parsed: number;
  readonly titles_only: number;
  readonly skipped_archived: number;
  readonly skipped_agents_closed: number;
  readonly skipped_old_or_empty: number;
  readonly secrets_redacted_count: number;
  readonly cli_sessions_count: number;
  readonly duration_ms: number;
}

export interface HandoverInventoryResponse {
  readonly schema_version: 1;
  readonly collected_at: string;
  readonly computer: HandoverInventoryComputer;
  readonly projects: ReadonlyArray<HandoverInventoryProject>;
  readonly threads: ReadonlyArray<HandoverInventoryThread>;
  readonly assistant: HandoverInventoryAssistant;
  readonly automations: ReadonlyArray<HandoverInventoryAutomation>;
  readonly apps: ReadonlyArray<HandoverInventoryApp>;
  readonly cli_sessions: ReadonlyArray<HandoverInventoryCliSession>;
  readonly audit: HandoverInventoryAudit;
}

export interface CollectHandoverInventoryOptions {
  readonly request?: HandoverInventoryRequest;
  readonly environmentId?: string;
  readonly computerName?: string;
  readonly boxId?: number | null;
  readonly platform?: string;
  readonly homeDir?: string;
  readonly stateDir?: string;
  readonly manifestDir?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly nowMs?: number;
  readonly listAutomations?: () => Effect.Effect<ReadonlyArray<Automation>>;
  readonly skipAntigravitySqlite?: boolean;
  readonly detectCliProcesses?: CliProcessProvider;
  readonly scanCliSessions?: typeof scanAllCliSessions;
}

// ── Constants ──────────────────────────────────────────────────────────

export const DEFAULT_IDLE_DAYS = 14;
export const MIN_IDLE_DAYS = 1;
export const MAX_IDLE_DAYS = 30;

export const DEFAULT_MAX_DEEP_CHATS = 150;
export const MIN_MAX_DEEP_CHATS = 1;
export const MAX_MAX_DEEP_CHATS = 300;

export const MAX_THREAD_EXCERPT_BYTES = 2048;
export const MAX_ASSISTANT_NOTES_BYTES = 4096;
export const MAX_ASSISTANT_INSTRUCTIONS_BYTES = 2048;
export const MAX_AUTOMATION_PROMPT_BYTES = 512;

const ONE_TURN_MAX_AGE_MS = 3 * 86_400_000;
const DAY_MS = 86_400_000;
const COMPACTED_TURN_THRESHOLD = 40;
const MAX_GOAL_TEXT_BYTES = 384;
const MAX_FIRST_USER_BYTES = 512;
const MAX_LAST_MESSAGES = 5;
const MIN_LAST_MESSAGE_BYTES = 48;
const MAX_PRE_REDACT_CHARS = 128 * 1024;
const MAX_TITLE_CHARS = 200;
const MAX_ASSISTANT_FILE_READ_BYTES = 64 * 1024;
const MAX_ASSISTANT_FACTS = 50;
const MAX_FACT_CHARS = 280;
const MAX_GIT_CONFIG_BYTES = 64 * 1024;
const MAX_GIT_HEAD_BYTES = 512;
const MAX_CLI_SESSIONS_PER_PROVIDER = 40;
const MAX_CLI_TEXT_BYTES = 512;
const SQL_IN_CHUNK_SIZE = 100;

// ── Normalization & Byte-Budget Helpers ────────────────────────────────

export function resolveBooleanField(
  body: Readonly<Record<string, unknown>>,
  primaryKey: string,
  aliasKey: string,
  defaultValue: boolean,
): boolean {
  const primary = body[primaryKey];
  if (typeof primary === "boolean") return primary;
  const alias = body[aliasKey];
  if (typeof alias === "boolean") return alias;
  return defaultValue;
}

export function clampInventoryInt(
  raw: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  const num =
    typeof raw === "number"
      ? raw
      : typeof raw === "string" && raw.trim().length > 0
        ? Number(raw)
        : Number.NaN;
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(num)));
}

export function normalizeInventoryRequest(body: Readonly<Record<string, unknown>>): {
  readonly includeUnoChats: boolean;
  readonly includeCliHistory: boolean;
  readonly idleDays: number;
  readonly maxDeepChats: number;
} {
  const includeUnoChats = body["include_uno_chats"] !== false;
  const includeCliHistory = resolveBooleanField(
    body,
    "include_cli_history",
    "read_cli_history",
    false,
  );
  const idleDays = clampInventoryInt(
    body["idle_days"],
    DEFAULT_IDLE_DAYS,
    MIN_IDLE_DAYS,
    MAX_IDLE_DAYS,
  );
  const maxDeepChats = clampInventoryInt(
    body["max_deep_chats"],
    DEFAULT_MAX_DEEP_CHATS,
    MIN_MAX_DEEP_CHATS,
    MAX_MAX_DEEP_CHATS,
  );
  return { includeUnoChats, includeCliHistory, idleDays, maxDeepChats };
}

export function utf8ByteLength(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/**
 * Truncates `input` from the end so its UTF-8 byte length is strictly
 * `<= maxBytes` without splitting UTF-8 code points or UTF-16 surrogate pairs.
 */
export function truncateUtf8Bytes(input: string, maxBytes: number): string {
  if (maxBytes <= 0 || input.length === 0) return "";
  if (utf8ByteLength(input) <= maxBytes) return input;

  const ellipsis = maxBytes >= 6 ? "..." : "";
  const targetBytes = maxBytes - utf8ByteLength(ellipsis);
  if (targetBytes <= 0) return "";

  let low = 0;
  let high = input.length;
  while (low < high) {
    const mid = (low + high + 1) >>> 1;
    let adjusted = mid;
    if (
      adjusted > 0 &&
      adjusted < input.length &&
      isHighSurrogate(input.charCodeAt(adjusted - 1))
    ) {
      adjusted -= 1;
    }
    if (utf8ByteLength(input.slice(0, adjusted)) <= targetBytes) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  let cut = low;
  if (cut > 0 && cut < input.length && isHighSurrogate(input.charCodeAt(cut - 1))) {
    cut -= 1;
  }
  const head = input.slice(0, cut).trimEnd();
  const candidate = `${head}${ellipsis}`;
  if (utf8ByteLength(candidate) <= maxBytes) return candidate;
  // Defensive fallback if trimEnd wasn't enough (should never happen)
  return input.slice(0, Math.max(0, cut - 1));
}

/**
 * Truncates `input` from the start (keeping the newest tail, e.g. for NOTES.md)
 * so its UTF-8 byte length is strictly `<= maxBytes`.
 */
export function truncateUtf8BytesTail(input: string, maxBytes: number): string {
  if (maxBytes <= 0 || input.length === 0) return "";
  if (utf8ByteLength(input) <= maxBytes) return input;

  const ellipsis = maxBytes >= 6 ? "..." : "";
  const targetBytes = maxBytes - utf8ByteLength(ellipsis);
  if (targetBytes <= 0) return "";

  let low = 0;
  let high = input.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    let adjusted = mid;
    if (adjusted < input.length && isLowSurrogate(input.charCodeAt(adjusted))) {
      adjusted += 1;
    }
    if (utf8ByteLength(input.slice(adjusted)) <= targetBytes) {
      high = mid;
    } else {
      low = mid + 1;
    }
  }
  let start = low;
  if (start < input.length && isLowSurrogate(input.charCodeAt(start))) {
    start += 1;
  }
  const tail = input.slice(start).trimStart();
  const candidate = `${ellipsis}${tail}`;
  return utf8ByteLength(candidate) <= maxBytes ? candidate : tail;
}

function clampSingleLine(value: string, maxChars: number): string {
  const normalized = value.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, Math.max(1, maxChars - 3)).trimEnd()}...`;
}

function safePreRedact(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length <= MAX_PRE_REDACT_CHARS) return trimmed;
  return trimmed.slice(0, MAX_PRE_REDACT_CHARS);
}

// ── Thread Excerpt Builder (strict <= 2048 bytes) ──────────────────────

interface RawThreadMessageInput {
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly created_at?: string;
}

interface ThreadExcerptResult {
  readonly goalText?: string;
  readonly firstUserMessage?: string;
  readonly lastMessages?: ReadonlyArray<HandoverInventoryThreadMessage>;
  readonly excerptBytes: number;
}

export function buildRedactedThreadExcerpt(input: {
  readonly rawGoal: string | null;
  readonly rawFirstUserMessage: string | null;
  readonly rawLastMessages: ReadonlyArray<RawThreadMessageInput>;
  readonly redactor: SecretRedactor;
  readonly maxBytes?: number;
}): ThreadExcerptResult {
  const maxBytes = input.maxBytes ?? MAX_THREAD_EXCERPT_BYTES;
  const { redactor } = input;

  const redactedGoal =
    input.rawGoal && input.rawGoal.trim().length > 0
      ? redactor.redact(safePreRedact(input.rawGoal)).trim()
      : "";
  const goalText =
    redactedGoal.length > 0
      ? truncateUtf8Bytes(redactedGoal, Math.min(MAX_GOAL_TEXT_BYTES, maxBytes))
      : undefined;
  let usedBytes = goalText ? utf8ByteLength(goalText) : 0;

  const redactedFirst =
    input.rawFirstUserMessage && input.rawFirstUserMessage.trim().length > 0
      ? redactor.redact(safePreRedact(input.rawFirstUserMessage)).trim()
      : "";
  const firstBudget = Math.min(MAX_FIRST_USER_BYTES, Math.max(0, maxBytes - usedBytes));
  const firstUserMessage =
    redactedFirst.length > 0 && firstBudget > 0
      ? truncateUtf8Bytes(redactedFirst, firstBudget)
      : undefined;
  if (firstUserMessage) usedBytes += utf8ByteLength(firstUserMessage);

  const remainingForMessages = Math.max(0, maxBytes - usedBytes);
  const redactedMessages: Array<HandoverInventoryThreadMessage> = [];
  for (const msg of input.rawLastMessages.slice(-MAX_LAST_MESSAGES)) {
    const clean = redactor.redact(safePreRedact(msg.text)).trim();
    if (clean.length === 0) continue;
    redactedMessages.push({
      role: msg.role,
      text: clean,
      ...(msg.created_at ? { created_at: msg.created_at } : {}),
    });
  }

  let finalMessages: Array<HandoverInventoryThreadMessage> = [];
  if (redactedMessages.length > 0 && remainingForMessages > 0) {
    // Keep as many of the most recent messages as can get a meaningful slice.
    const maxKept = Math.max(1, Math.floor(remainingForMessages / MIN_LAST_MESSAGE_BYTES));
    const kept = redactedMessages.slice(-Math.min(redactedMessages.length, maxKept));
    const totalNeeded = kept.reduce((sum, m) => sum + utf8ByteLength(m.text), 0);

    if (totalNeeded <= remainingForMessages) {
      finalMessages = kept;
    } else {
      // Water-filling distribution: short messages keep their full text,
      // remaining budget is split evenly among longer messages.
      const sizes = kept.map((m) => utf8ByteLength(m.text));
      const budgets = Array.from({ length: kept.length }, () => 0);
      const pending = new Set<number>(kept.map((_, idx) => idx));
      let pool = remainingForMessages;

      while (pending.size > 0 && pool > 0) {
        const share = Math.floor(pool / pending.size);
        let settledAny = false;
        for (const idx of pending) {
          if (sizes[idx]! <= share) {
            budgets[idx] = sizes[idx]!;
            pool -= sizes[idx]!;
            pending.delete(idx);
            settledAny = true;
          }
        }
        if (!settledAny) {
          const indices = [...pending];
          const base = Math.floor(pool / indices.length);
          let extra = pool - base * indices.length;
          // Give remainder bytes to the newest messages first
          for (let i = indices.length - 1; i >= 0; i -= 1) {
            const idx = indices[i]!;
            budgets[idx] = base + (extra > 0 ? 1 : 0);
            if (extra > 0) extra -= 1;
          }
          break;
        }
      }

      for (let i = 0; i < kept.length; i += 1) {
        const truncated = truncateUtf8Bytes(kept[i]!.text, budgets[i]!);
        if (truncated.length > 0) {
          finalMessages.push({
            role: kept[i]!.role,
            text: truncated,
            ...(kept[i]!.created_at ? { created_at: kept[i]!.created_at } : {}),
          });
        }
      }
    }
  }

  const excerptBytes =
    (goalText ? utf8ByteLength(goalText) : 0) +
    (firstUserMessage ? utf8ByteLength(firstUserMessage) : 0) +
    finalMessages.reduce((sum, m) => sum + utf8ByteLength(m.text), 0);

  return {
    ...(goalText !== undefined ? { goalText } : {}),
    ...(firstUserMessage !== undefined ? { firstUserMessage } : {}),
    ...(finalMessages.length > 0 ? { lastMessages: finalMessages } : {}),
    excerptBytes,
  };
}

// ── Read-Only `.git/config` & `.git/HEAD` Reader ───────────────────────

interface GitDirInfo {
  readonly gitRemote: string | null;
  readonly branch: string | null;
}

async function readRegularFileLimited(
  filePath: string,
  maxBytes: number,
  fromTail = false,
): Promise<string | null> {
  let handle: fsp.FileHandle | undefined;
  try {
    const stat = await fsp.lstat(filePath);
    if (stat.isSymbolicLink() || !stat.isFile()) return null;
    if (stat.size === 0) return "";
    handle = await fsp.open(filePath, "r");
    const toRead = Math.min(stat.size, maxBytes);
    const offset = fromTail && stat.size > maxBytes ? stat.size - maxBytes : 0;
    const buf = Buffer.alloc(toRead);
    const { bytesRead } = await handle.read(buf, 0, toRead, offset);
    return buf.subarray(0, bytesRead).toString("utf8");
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

export function parseGitConfigRemote(configText: string): string | null {
  let currentRemote: string | null = null;
  let originUrl: string | null = null;
  let firstRemoteUrl: string | null = null;

  for (const rawLine of configText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#") || line.startsWith(";")) continue;
    const sectionMatch = /^\[([^\]]+)\]$/.exec(line);
    if (sectionMatch) {
      const remoteMatch = /^remote\s+"([^"]+)"$/i.exec(sectionMatch[1]!.trim());
      currentRemote = remoteMatch ? remoteMatch[1]! : null;
      continue;
    }
    if (currentRemote === null) continue;
    const urlMatch = /^url\s*=\s*(.+)$/i.exec(line);
    if (!urlMatch) continue;
    const sanitized = sanitizeGitRemote(urlMatch[1]!.trim());
    if (!sanitized) continue;
    if (currentRemote === "origin") {
      originUrl = sanitized;
      break;
    }
    if (firstRemoteUrl === null) {
      firstRemoteUrl = sanitized;
    }
  }
  return originUrl ?? firstRemoteUrl;
}

export function parseGitHeadBranch(headText: string): string | null {
  const firstLine = headText.split(/\r?\n/)[0]?.trim() ?? "";
  const refMatch = /^ref:\s*refs\/heads\/(.+)$/.exec(firstLine);
  if (!refMatch) return null;
  const branch = refMatch[1]!.trim();
  return branch.length > 0 ? branch.slice(0, 120) : null;
}

export async function readGitInfoReadOnly(workspaceRoot: string): Promise<GitDirInfo> {
  if (!workspaceRoot || !path.isAbsolute(workspaceRoot)) {
    return { gitRemote: null, branch: null };
  }
  const dotGitPath = path.join(workspaceRoot, ".git");
  let gitDir: string | null = null;
  let commonDir: string | null = null;

  try {
    const stat = await fsp.lstat(dotGitPath);
    if (stat.isSymbolicLink()) return { gitRemote: null, branch: null };
    if (stat.isDirectory()) {
      gitDir = dotGitPath;
      commonDir = dotGitPath;
    } else if (stat.isFile()) {
      // Git worktree `.git` pointer file: `gitdir: /path/to/.git/worktrees/<name>`
      const pointer = await readRegularFileLimited(dotGitPath, 1024);
      const match = pointer ? /^gitdir:\s*(.+)$/m.exec(pointer) : null;
      if (match) {
        gitDir = path.resolve(workspaceRoot, match[1]!.trim());
        const commondirText = await readRegularFileLimited(path.join(gitDir, "commondir"), 1024);
        commonDir =
          commondirText && commondirText.trim().length > 0
            ? path.resolve(gitDir, commondirText.trim())
            : gitDir;
      }
    }
  } catch {
    return { gitRemote: null, branch: null };
  }

  if (!gitDir || !commonDir) return { gitRemote: null, branch: null };
  const [configText, headText] = await Promise.all([
    readRegularFileLimited(path.join(commonDir, "config"), MAX_GIT_CONFIG_BYTES),
    readRegularFileLimited(path.join(gitDir, "HEAD"), MAX_GIT_HEAD_BYTES),
  ]);
  return {
    gitRemote: configText ? parseGitConfigRemote(configText) : null,
    branch: headText ? parseGitHeadBranch(headText) : null,
  };
}

// ── SQLite Row Shapes & Read-Only Queries ──────────────────────────────

interface ProjectSqlRow {
  readonly projectId: string;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly repositoryIdentityJson: string | null;
  readonly repositoryCanonicalKey: string | null;
}

interface ThreadSqlRow {
  readonly threadId: string;
  readonly projectId: string;
  readonly title: string;
  readonly branch: string | null;
  readonly worktreePath: string | null;
  readonly latestTurnId: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
  readonly pinnedAt: string | null;
  readonly pullRequestsJson: string | null;
  readonly agentsClosedAt: string | null;
  readonly assistantRole: string | null;
  readonly sourceJson: string | null;
  readonly handlerJson: string | null;
  readonly pendingForYouJson: string | null;
  readonly latestUserMessageAt: string | null;
  readonly pendingApprovalCount: number;
  readonly pendingUserInputCount: number;
  readonly hasActionableProposedPlan: number;
}

interface SessionSqlRow {
  readonly threadId: string;
  readonly status: string;
  readonly providerName: string | null;
  readonly providerInstanceId: string | null;
  readonly runtimeMode: string;
  readonly activeTurnId: string | null;
  readonly lastError: string | null;
  readonly lastErrorClass: string | null;
  readonly updatedAt: string;
}

interface LatestTurnSqlRow {
  readonly threadId: string;
  readonly turnId: string;
  readonly state: string;
  readonly requestedAt: string;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  readonly assistantMessageId: string | null;
}

interface GoalSqlRow {
  readonly threadId: string;
  readonly goal: string;
}

interface TurnCountSqlRow {
  readonly threadId: string;
  readonly turnCount: number;
}

interface MessageStatsSqlRow {
  readonly threadId: string;
  readonly messageCount: number;
  readonly userCount: number;
  readonly maxMsgAt: string | null;
}

interface ThreadIdSqlRow {
  readonly threadId: string;
}

interface FirstMessageSqlRow {
  readonly threadId: string;
  readonly text: string;
}

interface LastMessageSqlRow {
  readonly threadId: string;
  readonly role: string;
  readonly text: string;
  readonly createdAt: string;
}

function parseJsonSafe<T>(raw: string | null | undefined): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function extractStoredGitRemote(row: ProjectSqlRow): string | null {
  const parsed = parseJsonSafe<Record<string, unknown>>(row.repositoryIdentityJson);
  if (parsed) {
    for (const key of ["remoteUrl", "canonicalKey", "url"]) {
      const val = parsed[key];
      if (typeof val === "string" && val.trim().length > 0) {
        const sanitized = sanitizeGitRemote(val) ?? val.trim();
        if (sanitized) return sanitized;
      }
    }
  }
  if (row.repositoryCanonicalKey && row.repositoryCanonicalKey.trim().length > 0) {
    return row.repositoryCanonicalKey.trim();
  }
  return null;
}

function parseHandler(raw: string | null): {
  readonly kind: HandoverInventoryHandlerKind;
  readonly id?: string;
} {
  const parsed = parseJsonSafe<Record<string, unknown>>(raw);
  if (!parsed) return { kind: null };
  const kind = parsed["kind"];
  if (kind !== "chat" && kind !== "assistant" && kind !== "bot") {
    return { kind: null };
  }
  const botId = typeof parsed["botId"] === "string" ? parsed["botId"].trim() : "";
  const threadId = typeof parsed["threadId"] === "string" ? parsed["threadId"].trim() : "";
  const id = botId || threadId || undefined;
  return id ? { kind, id } : { kind };
}

function parseSourceLabel(raw: string | null): string | undefined {
  const parsed = parseJsonSafe<Record<string, unknown>>(raw);
  if (!parsed) return undefined;
  const kind = typeof parsed["kind"] === "string" ? parsed["kind"].trim() : "";
  const tool = typeof parsed["tool"] === "string" ? parsed["tool"].trim() : "";
  if (kind && tool) return `${kind}:${tool}`;
  return tool || kind || undefined;
}

function parsePullRequests(
  raw: string | null,
  redactor: SecretRedactor,
): ReadonlyArray<HandoverInventoryThreadPullRequest> | undefined {
  const parsed = parseJsonSafe<unknown>(raw);
  if (!Array.isArray(parsed) || parsed.length === 0) return undefined;
  const out: Array<HandoverInventoryThreadPullRequest> = [];
  for (const item of parsed) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as Record<string, unknown>;
    const num = record["number"];
    if (typeof num !== "number" || !Number.isInteger(num) || num <= 0) continue;
    const snapshot =
      typeof record["snapshot"] === "object" && record["snapshot"] !== null
        ? (record["snapshot"] as Record<string, unknown>)
        : null;
    const rawTitle =
      typeof snapshot?.["title"] === "string"
        ? snapshot["title"]
        : typeof record["title"] === "string"
          ? record["title"]
          : null;
    const rawState =
      typeof snapshot?.["state"] === "string"
        ? snapshot["state"]
        : typeof record["state"] === "string"
          ? record["state"]
          : null;
    out.push({
      number: num,
      ...(rawTitle ? { title: clampSingleLine(redactor.redact(rawTitle), 160) } : {}),
      ...(rawState ? { state: rawState } : {}),
    });
  }
  return out.length > 0 ? out : undefined;
}

function hasOpenPendingForYou(raw: string | null): boolean {
  const state = parsePendingForYouState(raw);
  if (state === null) return false;
  return pendingForYouView(state).items.length > 0;
}

function maxIsoString(...values: ReadonlyArray<string | null | undefined>): string {
  let best = "";
  for (const val of values) {
    if (typeof val === "string" && val.length > 0 && val > best) {
      best = val;
    }
  }
  return best;
}

function parseIsoMs(iso: string): number {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

function toSessionForStatus(row: SessionSqlRow | undefined): OrchestrationSession | null {
  if (!row) return null;
  const status =
    row.status === "starting" ||
    row.status === "running" ||
    row.status === "ready" ||
    row.status === "interrupted" ||
    row.status === "stopped" ||
    row.status === "error"
      ? row.status
      : "idle";
  return {
    threadId: row.threadId as OrchestrationSession["threadId"],
    status,
    providerName: row.providerName,
    ...(row.providerInstanceId !== null
      ? { providerInstanceId: row.providerInstanceId as OrchestrationSession["providerInstanceId"] }
      : {}),
    runtimeMode: (row.runtimeMode || "full-access") as OrchestrationSession["runtimeMode"],
    activeTurnId: row.activeTurnId as OrchestrationSession["activeTurnId"],
    lastError: row.lastError,
    updatedAt: row.updatedAt as OrchestrationSession["updatedAt"],
  };
}

function toLatestTurnForStatus(row: LatestTurnSqlRow | undefined): OrchestrationLatestTurn | null {
  if (!row) return null;
  const state: OrchestrationLatestTurn["state"] =
    row.state === "error"
      ? "error"
      : row.state === "interrupted"
        ? "interrupted"
        : row.state === "completed"
          ? "completed"
          : "running";
  return {
    turnId: row.turnId as OrchestrationLatestTurn["turnId"],
    state,
    requestedAt: row.requestedAt as OrchestrationLatestTurn["requestedAt"],
    startedAt: row.startedAt as OrchestrationLatestTurn["startedAt"],
    completedAt: row.completedAt as OrchestrationLatestTurn["completedAt"],
    assistantMessageId: row.assistantMessageId as OrchestrationLatestTurn["assistantMessageId"],
  };
}

// ── Assistant Uno 1.x Read-Only Reader ─────────────────────────────────

async function readAssistantInventory(input: {
  readonly connectorKinds: ReadonlyArray<string>;
  readonly tokenAllowlists: ReadonlyArray<string>;
  readonly homeDir: string;
  readonly stateDir?: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly assistantWorkspaceRoot: string | null;
  readonly hasAssistantProjectInDb: boolean;
  readonly projectTitleById: ReadonlyMap<string, string>;
  readonly redactor: SecretRedactor;
}): Promise<HandoverInventoryAssistant> {
  const { redactor } = input;
  const workspaceDir =
    input.assistantWorkspaceRoot ??
    path.join(resolveAssistantsDir(input.homeDir, input.env), "home");

  const [notesRaw, userMdRaw, soulMdRaw, agentsMdRaw, legacyMemoryMd, storedMemory] =
    await Promise.all([
      readRegularFileLimited(
        path.join(workspaceDir, "NOTES.md"),
        MAX_ASSISTANT_FILE_READ_BYTES,
        true,
      ),
      readRegularFileLimited(path.join(workspaceDir, "USER.md"), MAX_ASSISTANT_FILE_READ_BYTES),
      readRegularFileLimited(path.join(workspaceDir, "SOUL.md"), MAX_ASSISTANT_FILE_READ_BYTES),
      readRegularFileLimited(path.join(workspaceDir, "AGENTS.md"), MAX_ASSISTANT_FILE_READ_BYTES),
      readLegacyMemoryMd(workspaceDir),
      input.stateDir
        ? readBotMemory(input.stateDir, "assistant-home").catch(() => null)
        : Promise.resolve(null),
    ]);

  const kindSet = new Set(input.connectorKinds.map((kind) => kind.toLowerCase()));
  const telegramConnected = kindSet.has("telegram");
  const slackConnected = kindSet.has("slack");

  const linkedProjectSet = new Set<string>();
  let allowsAllProjects = false;
  for (const allowlistJson of input.tokenAllowlists) {
    const parsed = parseJsonSafe<unknown>(allowlistJson);
    if (parsed === "all") {
      allowsAllProjects = true;
    } else if (Array.isArray(parsed)) {
      for (const entry of parsed) {
        if (typeof entry === "string" && entry.trim().length > 0) {
          linkedProjectSet.add(input.projectTitleById.get(entry) ?? entry);
        }
      }
    }
  }
  if (allowsAllProjects && linkedProjectSet.size === 0) {
    for (const title of input.projectTitleById.values()) {
      linkedProjectSet.add(title);
    }
  }
  const linkedProjects = [...linkedProjectSet].map((name) =>
    clampSingleLine(redactor.redact(name), 120),
  );

  const notesTrimmed = notesRaw?.trim() ?? "";
  const notesExcerpt =
    notesTrimmed.length > 0
      ? truncateUtf8BytesTail(redactor.redact(notesTrimmed), MAX_ASSISTANT_NOTES_BYTES)
      : undefined;

  const instructionParts: Array<string> = [];
  if (userMdRaw && userMdRaw.trim().length > 0) instructionParts.push(userMdRaw.trim());
  if (soulMdRaw && soulMdRaw.trim().length > 0) instructionParts.push(soulMdRaw.trim());
  if (instructionParts.length === 0 && agentsMdRaw && agentsMdRaw.trim().length > 0) {
    instructionParts.push(agentsMdRaw.trim());
  }
  const instructionsJoined = instructionParts.join("\n\n").trim();
  const instructionsExcerpt =
    instructionsJoined.length > 0
      ? truncateUtf8Bytes(redactor.redact(instructionsJoined), MAX_ASSISTANT_INSTRUCTIONS_BYTES)
      : undefined;

  const facts: Array<string> = [];
  const seenFacts = new Set<string>();
  const pushFact = (rawFact: string) => {
    if (facts.length >= MAX_ASSISTANT_FACTS) return;
    const redacted = clampSingleLine(redactor.redact(rawFact), MAX_FACT_CHARS);
    if (redacted.length === 0) return;
    const key = redacted.toLowerCase();
    if (seenFacts.has(key)) return;
    seenFacts.add(key);
    facts.push(redacted);
  };
  if (storedMemory) {
    for (const entry of storedMemory.facts) {
      pushFact(entry.text);
    }
  }
  if (legacyMemoryMd.length > 0) {
    for (const line of legacyMemoryMd.split(/\r?\n/)) {
      const stripped = line.replace(/^[-*•]\s+/, "").trim();
      if (stripped.length >= 6 && !stripped.startsWith("#")) {
        pushFact(stripped);
      }
    }
  }

  const present =
    input.hasAssistantProjectInDb ||
    notesRaw !== null ||
    userMdRaw !== null ||
    soulMdRaw !== null ||
    agentsMdRaw !== null ||
    facts.length > 0 ||
    telegramConnected ||
    slackConnected;

  return {
    present,
    ...(notesExcerpt !== undefined ? { notes_excerpt: notesExcerpt } : {}),
    ...(instructionsExcerpt !== undefined ? { instructions_excerpt: instructionsExcerpt } : {}),
    ...(facts.length > 0 ? { facts } : {}),
    ...(linkedProjects.length > 0 ? { linked_projects: linkedProjects } : {}),
    telegram_connected: telegramConnected,
    slack_connected: slackConnected,
  };
}

// ── Registered Machine Apps Read-Only Reader ───────────────────────────

/**
 * Reads `~/.uno/apps/*.json` strictly read-only, extracting ONLY
 * `{ id, name, type, port, runs }`. Never reads `.env`, `cwd`, `tokenEnv`, or `command`.
 */
export async function readRegisteredAppsInventory(input: {
  readonly manifestDir: string;
  readonly redactor: SecretRedactor;
}): Promise<ReadonlyArray<HandoverInventoryApp>> {
  let names: ReadonlyArray<string>;
  try {
    names = await fsp.readdir(input.manifestDir);
  } catch {
    return [];
  }

  const apps: Array<HandoverInventoryApp> = [];
  for (const fileName of names.toSorted().slice(0, MANIFEST_MAX_FILES)) {
    if (!fileName.endsWith(".json")) continue;
    const id = manifestIdFromFileName(fileName);
    if (!id) continue;
    const filePath = path.join(input.manifestDir, fileName);
    try {
      const info = await fsp.lstat(filePath);
      if (info.isSymbolicLink() || !info.isFile() || info.size > MANIFEST_MAX_BYTES) continue;
      const parsed: unknown = JSON.parse(await fsp.readFile(filePath, "utf8"));
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) continue;
      const record = parsed as Record<string, unknown>;
      const rawName = cleanText(record["name"], 60) ?? id;
      const name = clampSingleLine(input.redactor.redact(rawName), 60) || id;
      const type = cleanText(record["type"], 40) ?? undefined;
      const port = record["port"] === undefined ? null : parsePortValue(record["port"]);
      const runs = cleanText(record["runs"], 32) ?? undefined;

      apps.push({
        id,
        name,
        ...(type !== undefined ? { type } : {}),
        ...(port !== null ? { port } : {}),
        ...(runs !== undefined ? { runs } : {}),
      });
    } catch {
      // Broken app manifests are safely skipped
    }
  }
  return apps;
}

// ── Local CLI Sessions Read-Only Reader (via existing chatScan) ────────

function createLocalReadOnlyComputerAccess(input: {
  readonly homeDir: string;
  readonly platform: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}): ComputerAccess {
  const remoteErr = (cause: unknown) =>
    new MyComputerFailure(
      "remote",
      `The computer answered: ${cause instanceof Error ? cause.message : String(cause)}`,
    );

  return {
    info: async () => ({ os: input.platform, home: input.homeDir }),
    // Never executes shell commands — only returns safe env probe variables in-memory
    exec: async () => {
      const lines = [
        `claude=${input.env["CLAUDE_CONFIG_DIR"] ?? ""}`,
        `codex=${input.env["CODEX_HOME"] ?? ""}`,
        `xdg=${input.env["XDG_DATA_HOME"] ?? ""}`,
        `antigravity=${input.env["ANTIGRAVITY_DATA_DIR"] ?? ""}`,
        `gemini=${input.env["GEMINI_CLI_HOME"] ?? ""}`,
        "sqlite3=",
        "opencode=",
      ];
      return {
        exitCode: 0,
        signal: null,
        timedOut: false,
        durationMs: 0,
        text: `${lines.join("\n")}\n`,
        cutBytes: 0,
      };
    },
    list: async (dirPath) => {
      try {
        const st = await fsp.lstat(dirPath);
        if (st.isSymbolicLink() || !st.isDirectory()) {
          throw remoteErr(new Error("no such directory"));
        }
        const dirents = await fsp.readdir(dirPath, { withFileTypes: true });
        const entries: Array<ListEntry> = [];
        for (const dirent of dirents) {
          const full = path.join(dirPath, dirent.name);
          try {
            const entryStat = await fsp.lstat(full);
            const type = entryStat.isSymbolicLink()
              ? "symlink"
              : entryStat.isDirectory()
                ? "dir"
                : entryStat.isFile()
                  ? "file"
                  : "other";
            entries.push({
              name: dirent.name,
              type,
              size: entryStat.size,
              mtime: entryStat.mtime.toISOString(),
            });
          } catch {
            // Skip racing entry
          }
        }
        return { entries, truncated: false };
      } catch (cause) {
        if (cause instanceof MyComputerFailure) throw cause;
        throw remoteErr(cause);
      }
    },
    stat: async (filePath) => {
      try {
        const st = await fsp.lstat(filePath);
        return {
          exists: true,
          kind: st.isSymbolicLink() ? "symlink" : st.isDirectory() ? "dir" : "file",
          size: st.size,
          mtime: st.mtime.toISOString(),
        };
      } catch {
        return { exists: false, kind: null, size: 0, mtime: null };
      }
    },
    read: async ({ path: filePath, offset, maxBytes }) => {
      assertChatFilePath(filePath);
      let handle: fsp.FileHandle | undefined;
      try {
        const st = await fsp.lstat(filePath);
        if (st.isSymbolicLink() || !st.isFile()) {
          throw remoteErr(new Error("not a plain file"));
        }
        handle = await fsp.open(filePath, "r");
        const safeOffset = Math.max(0, offset);
        const toRead = Math.max(0, Math.min(maxBytes, Math.max(0, st.size - safeOffset)));
        const buf = Buffer.alloc(toRead);
        const { bytesRead } =
          toRead > 0 ? await handle.read(buf, 0, toRead, safeOffset) : { bytesRead: 0 };
        return {
          data: buf.subarray(0, bytesRead),
          eof: safeOffset + bytesRead >= st.size,
        };
      } catch (cause) {
        if (cause instanceof MyComputerFailure) throw cause;
        throw remoteErr(cause);
      } finally {
        await handle?.close().catch(() => undefined);
      }
    },
  };
}

async function readLocalCliSessionsInventory(input: {
  readonly homeDir: string;
  readonly platform: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly idleDays: number;
  readonly nowMs: number;
  readonly redactor: SecretRedactor;
  readonly getGitRemote: (cwd: string) => Promise<string | null>;
  readonly skipAntigravitySqlite?: boolean;
  readonly detectCliProcesses?: CliProcessProvider;
  readonly scanCliSessions?: typeof scanAllCliSessions;
}): Promise<ReadonlyArray<HandoverInventoryCliSession>> {
  const access = createLocalReadOnlyComputerAccess({
    homeDir: input.homeDir,
    platform: input.platform,
    env: input.env,
  });

  const detectProcesses =
    input.detectCliProcesses ?? (() => detectRunningCliProcesses({ platform: input.platform }));
  const runCliScan = input.scanCliSessions ?? scanAllCliSessions;

  const [scanned, runningProcesses] = await Promise.all([
    runCliScan({
      access,
      homeDir: input.homeDir,
      env: input.env,
      maxDays: input.idleDays,
      maxPerProvider: MAX_CLI_SESSIONS_PER_PROVIDER,
      nowMs: input.nowMs,
      redactor: input.redactor,
      ...(input.skipAntigravitySqlite !== undefined
        ? { skipAntigravitySqlite: input.skipAntigravitySqlite }
        : {}),
    }).catch(() => []),
    detectProcesses().catch(() => []),
  ]);

  const sessions: Array<HandoverInventoryCliSession> = [];
  for (const item of scanned) {
    const lastActiveMs = parseIsoMs(item.lastActiveAt);
    const cwd = item.cwd ?? "";
    const gitRemote = cwd ? await input.getGitRemote(cwd) : null;
    const redactedTitle = truncateUtf8Bytes(
      clampSingleLine(input.redactor.redact(item.title), MAX_TITLE_CHARS),
      MAX_CLI_TEXT_BYTES,
    );
    const redactedFirstUser =
      item.firstUserMessage && item.firstUserMessage.trim().length > 0
        ? truncateUtf8Bytes(
            input.redactor.redact(safePreRedact(item.firstUserMessage)).trim(),
            MAX_CLI_TEXT_BYTES,
          )
        : "";
    const redactedLastAssistant =
      item.lastAssistantMessage && item.lastAssistantMessage.trim().length > 0
        ? truncateUtf8Bytes(
            input.redactor.redact(safePreRedact(item.lastAssistantMessage)).trim(),
            MAX_CLI_TEXT_BYTES,
          )
        : "";

    const activeInTerminal = isCliSessionActiveInTerminal({
      provider: item.provider,
      cwd,
      fileMtimeMs: item.fileMtimeMs,
      lastActiveAtMs: lastActiveMs,
      nowMs: input.nowMs,
      runningProcesses,
    });

    sessions.push({
      provider: item.provider,
      session_id: item.sessionId,
      ...(redactedTitle.length > 0 ? { title: redactedTitle } : {}),
      cwd,
      ...(gitRemote ? { git_remote: gitRemote } : {}),
      ...(redactedFirstUser.length > 0 ? { first_user_message: redactedFirstUser } : {}),
      ...(redactedLastAssistant.length > 0
        ? { last_assistant_message: redactedLastAssistant }
        : {}),
      started_at: item.startedAt,
      last_active_at: item.lastActiveAt,
      active_in_terminal: activeInTerminal,
    });
  }

  return sessions;
}

// ── Main Collector ─────────────────────────────────────────────────────

interface EvaluatedThreadCandidate {
  readonly row: ThreadSqlRow;
  readonly status: AgentThreadStatus;
  readonly pendingApprovalCount: number;
  readonly pendingUserInputCount: number;
  readonly hasActionablePlan: boolean;
  readonly pendingForYou: boolean;
  readonly rawGoal: string | null;
  readonly isActiveOrWaiting: boolean;
  readonly agentsClosed: boolean;
  readonly turnCount: number;
  readonly compacted: boolean;
  readonly lastActiveAt: string;
  readonly priorityBucket: number;
}

/**
 * Collects the complete read-only Handover Inventory (Контракт А).
 * Requires only `SqlClient.SqlClient`; performs zero mutations.
 */
export const collectHandoverInventory = (
  options: CollectHandoverInventoryOptions = {},
): Effect.Effect<HandoverInventoryResponse, never, SqlClient.SqlClient> =>
  Effect.gen(function* () {
    const startedPerfMs = Date.now();
    const nowMs = options.nowMs ?? startedPerfMs;
    const sql = yield* SqlClient.SqlClient;
    const redactor = createSecretRedactor();

    const env = options.env ?? process.env;
    const homeDir = options.homeDir ?? os.homedir();
    const platform = options.platform ?? process.platform;
    const manifestDir = options.manifestDir ?? resolveManifestDir(homeDir);

    const normalized = normalizeInventoryRequest(
      (options.request ?? {}) as Readonly<Record<string, unknown>>,
    );

    const envBoxIdNum =
      typeof env["UNO_BOX_ID"] === "string" && env["UNO_BOX_ID"].trim().length > 0
        ? Number(env["UNO_BOX_ID"].trim())
        : null;
    const parsedBoxId = parseSettingsBoxId(options.boxId) ?? parseSettingsBoxId(envBoxIdNum);
    const computerId =
      parsedBoxId !== null
        ? `computer:${parsedBoxId}`
        : typeof env["UNO_COMPUTER_ID"] === "string" && env["UNO_COMPUTER_ID"].trim().length > 0
          ? env["UNO_COMPUTER_ID"].trim()
          : undefined;
    const isLocalMac = platform === "darwin" && parsedBoxId === null;

    const computer: HandoverInventoryComputer = {
      ...(options.environmentId ? { environment_id: options.environmentId } : {}),
      ...(computerId ? { computer_id: computerId } : {}),
      ...(parsedBoxId !== null ? { box_id: parsedBoxId } : {}),
      name: options.computerName || os.hostname() || "This computer",
      platform,
      home_dir: homeDir,
      is_local_mac: isLocalMac,
    };

    // Cached read-only `.git/config` + `.git/HEAD` lookup
    const gitCache = new Map<string, Promise<GitDirInfo>>();
    const getGitInfo = (dirPath: string): Promise<GitDirInfo> => {
      const resolved = path.resolve(dirPath);
      const cached = gitCache.get(resolved);
      if (cached) return cached;
      const promise = readGitInfoReadOnly(resolved);
      gitCache.set(resolved, promise);
      return promise;
    };

    // 1. Load projects (read-only SELECT)
    const projectRows = yield* sql<ProjectSqlRow>`
      SELECT
        project_id AS "projectId",
        title,
        workspace_root AS "workspaceRoot",
        repository_identity_json AS "repositoryIdentityJson",
        repository_canonical_key AS "repositoryCanonicalKey"
      FROM projection_projects
      WHERE deleted_at IS NULL
      ORDER BY created_at ASC, project_id ASC
    `.pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<ProjectSqlRow>));

    const projectById = new Map<
      string,
      {
        readonly row: ProjectSqlRow;
        readonly name: string;
        readonly gitRemote: string | null;
        readonly branch: string | null;
      }
    >();
    const projectTitleById = new Map<string, string>();
    const projects: Array<HandoverInventoryProject> = [];
    let assistantWorkspaceRoot: string | null = null;
    let hasAssistantProjectInDb = false;

    for (const row of projectRows) {
      if (isAssistantProjectId(row.projectId)) {
        hasAssistantProjectInDb = true;
        if (row.projectId === "assistant-home" || assistantWorkspaceRoot === null) {
          assistantWorkspaceRoot = row.workspaceRoot;
        }
        continue;
      }
      const gitInfo = yield* Effect.promise(() => getGitInfo(row.workspaceRoot));
      const gitRemote = gitInfo.gitRemote ?? extractStoredGitRemote(row);
      const cleanName = clampSingleLine(redactor.redact(row.title), 120) || row.projectId;
      projectById.set(row.projectId, {
        row,
        name: cleanName,
        gitRemote,
        branch: gitInfo.branch,
      });
      projectTitleById.set(row.projectId, cleanName);
      projects.push({
        id: row.projectId,
        name: cleanName,
        path: row.workspaceRoot,
        ...(gitRemote ? { git_remote: gitRemote } : {}),
        ...(gitInfo.branch ? { branch: gitInfo.branch } : {}),
        is_uno_project: true,
      });
    }

    // 2. Load threads + metadata (only when include_uno_chats !== false)
    let totalThreads = 0;
    let activeOrWaitingCount = 0;
    let recentIdleCount = 0;
    let deepParsedCount = 0;
    let titlesOnlyCount = 0;
    let skippedArchived = 0;
    let skippedAgentsClosed = 0;
    let skippedOldOrEmpty = 0;
    const threads: Array<HandoverInventoryThread> = [];

    if (normalized.includeUnoChats) {
      const [
        threadRows,
        sessionRows,
        latestTurnRows,
        goalRows,
        turnCountRows,
        messageStatsRows,
        compactedRows,
      ] = yield* Effect.all([
        sql<ThreadSqlRow>`
          SELECT
            thread_id AS "threadId",
            project_id AS "projectId",
            title,
            branch,
            worktree_path AS "worktreePath",
            latest_turn_id AS "latestTurnId",
            created_at AS "createdAt",
            updated_at AS "updatedAt",
            archived_at AS "archivedAt",
            pinned_at AS "pinnedAt",
            pull_requests_json AS "pullRequestsJson",
            agents_closed_at AS "agentsClosedAt",
            assistant_role AS "assistantRole",
            source_json AS "sourceJson",
            handler_json AS "handlerJson",
            pending_for_you_json AS "pendingForYouJson",
            latest_user_message_at AS "latestUserMessageAt",
            pending_approval_count AS "pendingApprovalCount",
            pending_user_input_count AS "pendingUserInputCount",
            has_actionable_proposed_plan AS "hasActionableProposedPlan"
          FROM projection_threads
          WHERE deleted_at IS NULL
          ORDER BY created_at ASC, thread_id ASC
        `.pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<ThreadSqlRow>)),
        sql<SessionSqlRow>`
          SELECT
            thread_id AS "threadId",
            status,
            provider_name AS "providerName",
            provider_instance_id AS "providerInstanceId",
            runtime_mode AS "runtimeMode",
            active_turn_id AS "activeTurnId",
            last_error AS "lastError",
            last_error_class AS "lastErrorClass",
            updated_at AS "updatedAt"
          FROM projection_thread_sessions
        `.pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<SessionSqlRow>)),
        sql<LatestTurnSqlRow>`
          SELECT
            turns.thread_id AS "threadId",
            turns.turn_id AS "turnId",
            turns.state,
            turns.requested_at AS "requestedAt",
            turns.started_at AS "startedAt",
            turns.completed_at AS "completedAt",
            turns.assistant_message_id AS "assistantMessageId"
          FROM projection_threads threads
          JOIN projection_turns turns
            ON turns.thread_id = threads.thread_id
            AND turns.turn_id = threads.latest_turn_id
          WHERE threads.deleted_at IS NULL
            AND threads.latest_turn_id IS NOT NULL
        `.pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<LatestTurnSqlRow>)),
        sql<GoalSqlRow>`
          SELECT thread_id AS "threadId", goal
          FROM thread_goals
          WHERE status = 'active'
        `.pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<GoalSqlRow>)),
        sql<TurnCountSqlRow>`
          SELECT thread_id AS "threadId", COUNT(*) AS "turnCount"
          FROM projection_turns
          GROUP BY thread_id
        `.pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<TurnCountSqlRow>)),
        sql<MessageStatsSqlRow>`
          SELECT
            thread_id AS "threadId",
            COUNT(*) AS "messageCount",
            SUM(CASE WHEN role = 'user' THEN 1 ELSE 0 END) AS "userCount",
            MAX(created_at) AS "maxMsgAt"
          FROM projection_thread_messages
          WHERE role IN ('user', 'assistant')
          GROUP BY thread_id
        `.pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<MessageStatsSqlRow>)),
        sql<ThreadIdSqlRow>`
          SELECT DISTINCT thread_id AS "threadId"
          FROM projection_thread_activities
          WHERE kind = 'context-compaction'
        `.pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<ThreadIdSqlRow>)),
      ]);

      totalThreads = threadRows.length;
      const sessionByThread = new Map(sessionRows.map((row) => [row.threadId, row] as const));
      const latestTurnByThread = new Map(latestTurnRows.map((row) => [row.threadId, row] as const));
      const activeGoalByThread = new Map(goalRows.map((row) => [row.threadId, row.goal] as const));
      const turnCountByThread = new Map(
        turnCountRows.map((row) => [row.threadId, Number(row.turnCount ?? 0)] as const),
      );
      const messageStatsByThread = new Map(
        messageStatsRows.map((row) => [row.threadId, row] as const),
      );
      const compactedThreadSet = new Set(compactedRows.map((row) => row.threadId));

      const idleCutoffMs = nowMs - normalized.idleDays * DAY_MS;
      const oneTurnCutoffMs = nowMs - ONE_TURN_MAX_AGE_MS;

      const candidates: Array<EvaluatedThreadCandidate> = [];

      for (const row of threadRows) {
        if (row.archivedAt !== null) {
          skippedArchived += 1;
          continue;
        }

        const sessionRow = sessionByThread.get(row.threadId);
        const latestTurnRow = latestTurnByThread.get(row.threadId);
        const stats = messageStatsByThread.get(row.threadId);
        const messageCount = Number(stats?.messageCount ?? 0);
        const userCount = Number(stats?.userCount ?? 0);
        const turnCount = Math.max(turnCountByThread.get(row.threadId) ?? 0, userCount);

        const pendingApprovalCount = Math.max(0, Number(row.pendingApprovalCount ?? 0));
        const pendingUserInputCount = Math.max(0, Number(row.pendingUserInputCount ?? 0));
        const hasActionablePlan = Number(row.hasActionableProposedPlan ?? 0) > 0;
        const pendingForYou = hasOpenPendingForYou(row.pendingForYouJson);
        const rawGoal = activeGoalByThread.get(row.threadId) ?? null;
        const hasActiveGoal = rawGoal !== null;

        const status = deriveAgentThreadStatus({
          hasPendingApprovals: pendingApprovalCount > 0,
          hasPendingUserInput: pendingUserInputCount > 0,
          session: toSessionForStatus(sessionRow),
          latestTurn: toLatestTurnForStatus(latestTurnRow),
          latestUserMessageAt: (row.latestUserMessageAt ?? null) as
            | OrchestrationSession["updatedAt"]
            | null,
        });

        const isActiveOrWaiting =
          status === "running" ||
          status === "waiting" ||
          hasActiveGoal ||
          pendingForYou ||
          hasActionablePlan;

        // Empty drafts without messages (unless actively running/goal)
        if (messageCount === 0 && !isActiveOrWaiting) {
          skippedOldOrEmpty += 1;
          continue;
        }

        const lastActiveAt =
          maxIsoString(
            row.updatedAt,
            row.latestUserMessageAt,
            sessionRow?.updatedAt,
            latestTurnRow?.completedAt,
            latestTurnRow?.startedAt,
            latestTurnRow?.requestedAt,
            stats?.maxMsgAt,
            row.createdAt,
          ) || row.createdAt;
        const lastActiveMs = parseIsoMs(lastActiveAt);

        // Programmatic cutoff for non-active/non-waiting threads
        if (!isActiveOrWaiting) {
          // One-turn quick lookups older than 3 days (non-pinned)
          if (row.pinnedAt === null && turnCount <= 1 && lastActiveMs < oneTurnCutoffMs) {
            skippedOldOrEmpty += 1;
            continue;
          }
          // Idle/completed older than `idle_days`
          if (lastActiveMs < idleCutoffMs) {
            skippedOldOrEmpty += 1;
            continue;
          }
        }

        const agentsClosed = row.agentsClosedAt !== null;
        const compacted =
          compactedThreadSet.has(row.threadId) || turnCount > COMPACTED_TURN_THRESHOLD;

        // Priority: active (running, or active /goal not blocked on waiting) → waiting → error → recent idle
        const priorityBucket =
          status === "running" || (hasActiveGoal && status !== "waiting")
            ? 0
            : status === "waiting" || pendingForYou || hasActionablePlan
              ? 1
              : status === "error"
                ? 2
                : 3;

        candidates.push({
          row,
          status,
          pendingApprovalCount,
          pendingUserInputCount,
          hasActionablePlan,
          pendingForYou,
          rawGoal,
          isActiveOrWaiting,
          agentsClosed,
          turnCount,
          compacted,
          lastActiveAt,
          priorityBucket,
        });
      }

      // Sort by priority bucket ASC, then last_active_at DESC, then thread_id ASC
      candidates.sort(
        (a, b) =>
          a.priorityBucket - b.priorityBucket ||
          b.lastActiveAt.localeCompare(a.lastActiveAt) ||
          a.row.threadId.localeCompare(b.row.threadId),
      );

      // Decide which threads get deep excerpt hydration (up to maxDeepChats; never agentsClosed)
      const deepThreadIds: Array<string> = [];
      const deepThreadSet = new Set<string>();
      for (const candidate of candidates) {
        if (candidate.agentsClosed) {
          skippedAgentsClosed += 1;
          continue;
        }
        if (deepThreadIds.length < normalized.maxDeepChats) {
          deepThreadIds.push(candidate.row.threadId);
          deepThreadSet.add(candidate.row.threadId);
        }
      }

      // Hydrate first user message + last 5 messages ONLY for deepThreadIds (chunked)
      const firstUserByThread = new Map<string, string>();
      const lastMessagesByThread = new Map<string, Array<RawThreadMessageInput>>();

      for (let offset = 0; offset < deepThreadIds.length; offset += SQL_IN_CHUNK_SIZE) {
        const chunkJson = JSON.stringify(deepThreadIds.slice(offset, offset + SQL_IN_CHUNK_SIZE));
        const [firstRows, lastRows] = yield* Effect.all([
          sql<FirstMessageSqlRow>`
            SELECT thread_id AS "threadId", text
            FROM (
              SELECT
                thread_id,
                text,
                ROW_NUMBER() OVER (PARTITION BY thread_id ORDER BY created_at ASC, message_id ASC) AS rn
              FROM projection_thread_messages
              WHERE role = 'user'
                AND TRIM(text) != ''
                AND thread_id IN (SELECT value FROM json_each(${chunkJson}))
            )
            WHERE rn = 1
          `.pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<FirstMessageSqlRow>)),
          sql<LastMessageSqlRow>`
            SELECT thread_id AS "threadId", role, text, created_at AS "createdAt"
            FROM (
              SELECT
                thread_id,
                role,
                text,
                created_at,
                ROW_NUMBER() OVER (PARTITION BY thread_id ORDER BY created_at DESC, message_id DESC) AS rn
              FROM projection_thread_messages
              WHERE role IN ('user', 'assistant')
                AND TRIM(text) != ''
                AND thread_id IN (SELECT value FROM json_each(${chunkJson}))
            )
            WHERE rn <= ${MAX_LAST_MESSAGES}
            ORDER BY thread_id ASC, rn DESC
          `.pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<LastMessageSqlRow>)),
        ]);

        for (const row of firstRows) {
          firstUserByThread.set(row.threadId, row.text);
        }
        for (const row of lastRows) {
          if (row.role !== "user" && row.role !== "assistant") continue;
          let list = lastMessagesByThread.get(row.threadId);
          if (!list) {
            list = [];
            lastMessagesByThread.set(row.threadId, list);
          }
          list.push({
            role: row.role,
            text: row.text,
            created_at: row.createdAt,
          });
        }
      }

      // Assemble final threads[]
      for (const candidate of candidates) {
        const { row } = candidate;
        const project = projectById.get(row.projectId);
        const deepIncluded = deepThreadSet.has(row.threadId);
        const redactedTitle =
          clampSingleLine(redactor.redact(row.title), MAX_TITLE_CHARS) || "Untitled";
        const handler = parseHandler(row.handlerJson);
        const source = parseSourceLabel(row.sourceJson);
        const pullRequests = parsePullRequests(row.pullRequestsJson, redactor);

        if (candidate.isActiveOrWaiting) activeOrWaitingCount += 1;
        else recentIdleCount += 1;

        if (deepIncluded) {
          deepParsedCount += 1;
        } else if (!candidate.agentsClosed) {
          titlesOnlyCount += 1;
        }

        const excerpt: ThreadExcerptResult = deepIncluded
          ? buildRedactedThreadExcerpt({
              rawGoal: candidate.rawGoal,
              rawFirstUserMessage: firstUserByThread.get(row.threadId) ?? null,
              rawLastMessages: lastMessagesByThread.get(row.threadId) ?? [],
              redactor,
            })
          : { excerptBytes: 0 };

        threads.push({
          thread_id: row.threadId,
          title: redactedTitle,
          ...(project ? { project_id: project.row.projectId, project_name: project.name } : {}),
          ...(project ? { workspace_root: project.row.workspaceRoot } : {}),
          ...(project?.gitRemote ? { git_remote: project.gitRemote } : {}),
          status: candidate.status,
          pending_approval_count: candidate.pendingApprovalCount,
          pending_user_input_count: candidate.pendingUserInputCount,
          has_actionable_plan: candidate.hasActionablePlan,
          pending_for_you: candidate.pendingForYou,
          ...(excerpt.goalText !== undefined ? { goal_text: excerpt.goalText } : {}),
          pinned: row.pinnedAt !== null,
          archived: false,
          agents_closed: candidate.agentsClosed,
          handler_kind: handler.kind,
          ...(handler.id !== undefined ? { handler_id: handler.id } : {}),
          ...(source !== undefined ? { source } : {}),
          turn_count: candidate.turnCount,
          compacted: candidate.compacted,
          created_at: row.createdAt,
          updated_at: row.updatedAt,
          last_active_at: candidate.lastActiveAt,
          ...(excerpt.firstUserMessage !== undefined
            ? { first_user_message: excerpt.firstUserMessage }
            : {}),
          ...(excerpt.lastMessages !== undefined ? { last_messages: excerpt.lastMessages } : {}),
          ...(pullRequests !== undefined ? { pull_requests: pullRequests } : {}),
          excerpt_bytes: excerpt.excerptBytes,
          deep_included: deepIncluded,
        });
      }
    }

    // 3. Read Uno 1.x assistant state (read-only, no tokens ever selected)
    const [connectorKindRows, tokenAllowlistRows] = yield* Effect.all([
      sql<{ readonly kind: string }>`
        SELECT DISTINCT kind FROM manager_assistant_connectors
      `.pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<{ readonly kind: string }>)),
      sql<{ readonly projectAllowlistJson: string }>`
        SELECT project_allowlist_json AS "projectAllowlistJson"
        FROM manager_capability_tokens
        WHERE label LIKE 'assistant:%' AND revoked_at IS NULL
      `.pipe(
        Effect.orElseSucceed(() => [] as ReadonlyArray<{ readonly projectAllowlistJson: string }>),
      ),
    ]);
    const assistant = yield* Effect.promise(() =>
      readAssistantInventory({
        connectorKinds: connectorKindRows.map((row) => row.kind),
        tokenAllowlists: tokenAllowlistRows.map((row) => row.projectAllowlistJson),
        homeDir,
        ...(options.stateDir !== undefined ? { stateDir: options.stateDir } : {}),
        env,
        assistantWorkspaceRoot,
        hasAssistantProjectInDb,
        projectTitleById,
        redactor,
      }),
    );

    // 4. Read active automations (read-only, redacted <= 512 bytes)
    const rawAutomations = options.listAutomations
      ? yield* options
          .listAutomations()
          .pipe(Effect.catchCause(() => Effect.succeed([] as ReadonlyArray<Automation>)))
      : ([] as ReadonlyArray<Automation>);

    const automations: Array<HandoverInventoryAutomation> = [];
    for (const automation of rawAutomations) {
      if (!automation.enabled) continue;
      const executor = automationExecutorOf(automation);
      const projectId =
        executor.kind === "new_chat"
          ? executor.projectId
          : automation.assistant && automation.assistant.trim().length > 0
            ? automation.assistant.trim()
            : undefined;
      const title =
        clampSingleLine(redactor.redact(automation.name ?? ""), 160) ||
        `Automation #${automation.id}`;
      const rawSchedule = describeAutomationTrigger(automation.trigger) ?? "";
      const schedule =
        typeof rawSchedule === "string" && rawSchedule.trim().length > 0
          ? clampSingleLine(redactor.redact(rawSchedule), 160)
          : "";
      const promptRedacted = redactor.redact(safePreRedact(automation.instruction ?? "")).trim();
      const promptExcerpt =
        promptRedacted.length > 0
          ? truncateUtf8Bytes(promptRedacted, MAX_AUTOMATION_PROMPT_BYTES)
          : undefined;
      automations.push({
        id: String(automation.id),
        title,
        ...(schedule.length > 0 ? { schedule } : {}),
        ...(promptExcerpt !== undefined ? { prompt_excerpt: promptExcerpt } : {}),
        enabled: true,
        ...(projectId !== undefined ? { project_id: projectId } : {}),
      });
    }

    // 5. Read registered apps from `~/.uno/apps/*.json` (id, name, type, port, runs only)
    const apps = yield* Effect.promise(() =>
      readRegisteredAppsInventory({ manifestDir, redactor }),
    );

    // 6. Optional local CLI sessions (strictly empty unless include_cli_history === true)
    const cliSessions: ReadonlyArray<HandoverInventoryCliSession> = normalized.includeCliHistory
      ? yield* Effect.promise(() =>
          readLocalCliSessionsInventory({
            homeDir,
            platform,
            env,
            idleDays: normalized.idleDays,
            nowMs,
            redactor,
            getGitRemote: async (cwd) => (await getGitInfo(cwd)).gitRemote,
            ...(options.skipAntigravitySqlite !== undefined
              ? { skipAntigravitySqlite: options.skipAntigravitySqlite }
              : {}),
            ...(options.detectCliProcesses !== undefined
              ? { detectCliProcesses: options.detectCliProcesses }
              : {}),
            ...(options.scanCliSessions !== undefined
              ? { scanCliSessions: options.scanCliSessions }
              : {}),
          }),
        )
      : [];

    const durationMs = Math.max(0, Date.now() - startedPerfMs);

    return {
      schema_version: 1,
      collected_at: new Date(nowMs).toISOString(),
      computer,
      projects,
      threads,
      assistant,
      automations,
      apps,
      cli_sessions: cliSessions,
      audit: {
        total_threads: totalThreads,
        active_or_waiting: activeOrWaitingCount,
        recent_idle: recentIdleCount,
        deep_parsed: deepParsedCount,
        titles_only: titlesOnlyCount,
        skipped_archived: skippedArchived,
        skipped_agents_closed: skippedAgentsClosed,
        skipped_old_or_empty: skippedOldOrEmpty,
        secrets_redacted_count: redactor.count,
        cli_sessions_count: cliSessions.length,
        duration_ms: durationMs,
      },
    };
  });
