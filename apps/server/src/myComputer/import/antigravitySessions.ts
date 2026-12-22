/**
 * Read-only, allow-listed metadata scanner for Antigravity / Gemini CLI sessions
 * under `~/.gemini/antigravity-cli/`.
 *
 * Strictly extracts bounded metadata ONLY (conversation title <= 160 chars,
 * workspace path hint, timestamps, session counts). NEVER reads raw private
 * full transcripts (`transcript_full.jsonl`), protobufs (`*.pb`, `*.pbtxt`),
 * `installation_id`, `oauth*`, `credentials*`, `config/`, `.user_uploaded/`, or
 * symlinks.
 *
 * Cloud copy of `apps/server2/src/myComputer/import/antigravitySessions.ts`
 * (used by the onboarding setup scan); keep both in sync.
 *
 * @module myComputer/import/antigravitySessions
 */
import { execFile } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import * as fsp from "node:fs/promises";
import * as path from "node:path";
import { promisify } from "node:util";

import type { SecretRedactor } from "../../onboarding/secretRedactor.ts";
import {
  asRecord,
  asString,
  extractJsonString,
  headRows,
  isoDate,
  parseJsonLines,
  tailRows,
  type PeekResult,
  type SessionPeek,
} from "./sessionText.ts";

const execFileAsync = promisify(execFile);

const OPEN_READ_NOFOLLOW_FLAGS =
  fsConstants.O_RDONLY | (typeof fsConstants.O_NOFOLLOW === "number" ? fsConstants.O_NOFOLLOW : 0);
const MAX_PRE_REDACT_CHARS = 128 * 1024;

const UUID_RE = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";
const ANTIGRAVITY_TRANSCRIPT_PATH = new RegExp(
  `[\\\\/]brain[\\\\/]${UUID_RE}[\\\\/]\\.system_generated[\\\\/]logs[\\\\/]transcript\\.jsonl$`,
);
const ANTIGRAVITY_SUMMARIES_DB_PATH = /[\\/]conversation_summaries\.db$/;
const ANTIGRAVITY_HISTORY_PATH = /[\\/]history\.jsonl$/;
const BRAIN_DIR_UUID = new RegExp(`^${UUID_RE}$`);

const TITLE_MAX_CHARS = 160;
export const ANTIGRAVITY_PEEK_HEAD_BYTES = 16 * 1024;
export const ANTIGRAVITY_PEEK_TAIL_BYTES = 8 * 1024;
const HISTORY_TAIL_BYTES = 64 * 1024;
const MAX_BRAIN_DIRS = 60;
const MAX_SUMMARY_ROWS = 80;
const MAX_HISTORY_LINES = 50;
const READ_CONCURRENCY = 8;
const SQLITE_TIMEOUT_MS = 3_000;
const MIN_VALID_YEAR = 2000;

const SENSITIVE_ENTRY_PATTERNS: ReadonlyArray<RegExp> = [
  /^installation_id$/i,
  /\.pb(?:txt)?$/i,
  /oauth/i,
  /credentials/i,
  /^\.credentials\.json$/i,
  /^config(?:\.toml)?$/i,
  /^\.user_uploaded$/i,
  /^auth\.json$/i,
  /^settings.*\.json$/i,
  /\.env(?:\.|$)/i,
  /\.(?:pem|key|p12|pfx)$/i,
  /^transcript_full\.jsonl$/i,
  /^(?:google_)?accounts\.json$/i,
];

export class AntigravityPathRefused extends Error {
  constructor(filePath: string) {
    super(`Refused to read ${filePath}: not an allow-listed Antigravity metadata file.`);
    this.name = "AntigravityPathRefused";
  }
}

export function isSensitiveAntigravityEntry(name: string): boolean {
  return SENSITIVE_ENTRY_PATTERNS.some((pattern) => pattern.test(name));
}

/** Strict allow-list for files this scanner is permitted to open. */
export function isAntigravityAllowedPath(filePath: string): boolean {
  if (!filePath || filePath.split(/[\\/]/).includes("..")) return false;
  const base = path.basename(filePath);
  if (isSensitiveAntigravityEntry(base)) return false;
  return (
    ANTIGRAVITY_TRANSCRIPT_PATH.test(filePath) ||
    ANTIGRAVITY_SUMMARIES_DB_PATH.test(filePath) ||
    ANTIGRAVITY_HISTORY_PATH.test(filePath)
  );
}

export function assertAntigravityAllowedPath(filePath: string): void {
  if (!isAntigravityAllowedPath(filePath)) {
    throw new AntigravityPathRefused(filePath);
  }
}

export function resolveAntigravityRoot(input: {
  readonly home: string;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
}): string {
  const override = input.env?.["ANTIGRAVITY_DATA_DIR"]?.trim();
  if (override) return path.resolve(override);
  return path.join(input.home, ".gemini", "antigravity-cli");
}

function cleanMetadataTitle(text: string | null | undefined): string | null {
  if (!text) return null;
  const stripped = text
    .replace(/<\/?USER_REQUEST>/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!stripped) return null;
  return stripped.length <= TITLE_MAX_CHARS
    ? stripped
    : `${stripped.slice(0, TITLE_MAX_CHARS - 3).trimEnd()}...`;
}

function validIsoDate(value: unknown): string | null {
  const parsed = isoDate(value);
  if (!parsed) return null;
  const year = Number.parseInt(parsed.slice(0, 4), 10);
  if (!Number.isFinite(year) || year < MIN_VALID_YEAR) return null;
  return parsed;
}

/** Converts `file:///Users/a/proj` or plain path into a clean filesystem path. */
export function parseWorkspaceUri(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("file://")) {
    try {
      const url = new URL(trimmed);
      if (url.protocol !== "file:") return null;
      const decoded = decodeURIComponent(url.pathname).replace(/\/+$/, "");
      return decoded || null;
    } catch {
      const fallback = trimmed.replace(/^file:\/\//, "").replace(/\/+$/, "");
      return fallback || null;
    }
  }
  const normalized = trimmed.replace(/[\\/]+$/, "");
  return normalized || null;
}

/** Extracts the best workspace path from Antigravity's `workspace_uris` column or string. */
export function parseWorkspaceUrisField(raw: unknown): string | null {
  if (Array.isArray(raw)) {
    const paths = raw
      .map((item) => (typeof item === "string" ? parseWorkspaceUri(item) : null))
      .filter((p): p is string => p !== null);
    return pickBestWorkspace(paths);
  }
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "[]") return null;
  if (trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) return parseWorkspaceUrisField(parsed);
    } catch {
      return null;
    }
  }
  const parts = trimmed
    .split(/[\n,]/)
    .map((p) => parseWorkspaceUri(p))
    .filter((p): p is string => p !== null);
  return pickBestWorkspace(parts);
}

function pickBestWorkspace(paths: ReadonlyArray<string>): string | null {
  if (paths.length === 0) return null;
  const nonTemp = paths.find(
    (p) => !/^\/(?:var\/folders|private\/var\/folders|tmp|private\/tmp)\b/i.test(p),
  );
  return nonTemp ?? paths[0] ?? null;
}

const SYSTEM_INJECTED_RE =
  /^\s*(?:<SYSTEM_MESSAGE>|\[Message\]\s+timestamp=|<(?:identity|artifacts|guidelines|user_rules)>)/i;

function extractUserTextFromRow(row: Readonly<Record<string, unknown>>): string | null {
  const type = typeof row["type"] === "string" ? row["type"].toUpperCase() : "";
  const role = typeof row["role"] === "string" ? row["role"].toLowerCase() : "";
  if (type === "SYSTEM_MESSAGE" || type === "PLANNER_RESPONSE" || role === "system") {
    return null;
  }
  const isUserRow =
    type === "USER_INPUT" ||
    type === "USER_MESSAGE" ||
    type === "USER" ||
    role === "user" ||
    row["source"] === "user";
  if (!isUserRow) return null;

  const content = row["content"] ?? row["text"] ?? row["prompt"] ?? row["display"];
  if (typeof content === "string") {
    const trimmed = content.trim();
    if (!trimmed || SYSTEM_INJECTED_RE.test(trimmed)) return null;
    return trimmed;
  }
  if (Array.isArray(content)) {
    for (const part of content) {
      const rec = asRecord(part);
      const text = asString(rec?.["text"]) ?? asString(rec?.["content"]);
      if (text && !SYSTEM_INJECTED_RE.test(text)) return text.trim();
    }
  }
  const rec = asRecord(content);
  const nested =
    asString(rec?.["text"]) ?? asString(rec?.["prompt"]) ?? asString(rec?.["user_request"]);
  if (nested && !SYSTEM_INJECTED_RE.test(nested)) return nested.trim();
  return null;
}

function extractAssistantTextFromRow(row: Readonly<Record<string, unknown>>): string | null {
  const type = typeof row["type"] === "string" ? row["type"].toUpperCase() : "";
  const role = typeof row["role"] === "string" ? row["role"].toLowerCase() : "";
  if (type === "SYSTEM_MESSAGE" || role === "system" || role === "user") return null;
  const isAssistantRow =
    type === "PLANNER_RESPONSE" ||
    type === "ASSISTANT_MESSAGE" ||
    type === "ASSISTANT" ||
    type === "MODEL" ||
    role === "assistant" ||
    role === "model";
  if (!isAssistantRow) return null;

  const content =
    row["modified_response"] ?? row["response"] ?? row["content"] ?? row["text"] ?? row["output"];
  if (typeof content === "string") {
    const trimmed = content.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (Array.isArray(content)) {
    const parts: Array<string> = [];
    for (const part of content) {
      if (typeof part === "string" && part.trim()) {
        parts.push(part.trim());
        continue;
      }
      const rec = asRecord(part);
      const text = asString(rec?.["text"]) ?? asString(rec?.["content"]);
      if (text && text.trim()) parts.push(text.trim());
    }
    const joined = parts.join("\n").trim();
    return joined.length > 0 ? joined : null;
  }
  const rec = asRecord(content);
  const nested =
    asString(rec?.["modified_response"]) ??
    asString(rec?.["response"]) ??
    asString(rec?.["text"]) ??
    asString(rec?.["content"]);
  return nested && nested.trim().length > 0 ? nested.trim() : null;
}

/** Extracts first user message and last assistant response from a peeked Antigravity transcript. */
export function extractAntigravityExcerpts(peek: SessionPeek): {
  readonly firstUserMessage: string | null;
  readonly lastAssistantMessage: string | null;
} {
  const rows = [...headRows(peek), ...tailRows(peek)];
  const rawFirst = rows.map(extractUserTextFromRow).find((t) => t !== null) ?? null;
  const firstUserMessage = rawFirst
    ? rawFirst
        .replace(/<\/?USER_REQUEST>/gi, " ")
        .replace(/\s+/g, " ")
        .trim() || null
    : null;
  let lastAssistantMessage: string | null = null;
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const text = extractAssistantTextFromRow(rows[i]!);
    if (text !== null) {
      lastAssistantMessage = text;
      break;
    }
  }
  return { firstUserMessage, lastAssistantMessage };
}

function extractWorkspaceFromRow(row: Readonly<Record<string, unknown>>): string | null {
  const direct =
    parseWorkspaceUrisField(row["workspace_uris"]) ??
    parseWorkspaceUrisField(row["workspace_uri"]) ??
    parseWorkspaceUrisField(row["workspace"]) ??
    parseWorkspaceUrisField(row["cwd"]);
  if (direct) return direct;
  const meta = asRecord(row["metadata"]) ?? asRecord(row["context"]);
  if (!meta) return null;
  return (
    parseWorkspaceUrisField(meta["workspace_uris"]) ??
    parseWorkspaceUrisField(meta["workspace_uri"]) ??
    parseWorkspaceUrisField(meta["workspace"]) ??
    parseWorkspaceUrisField(meta["cwd"])
  );
}

const isKnownAntigravityRow = (row: Readonly<Record<string, unknown>>): boolean =>
  typeof row["type"] === "string" ||
  typeof row["step_index"] === "number" ||
  typeof row["role"] === "string";

function redactOptional(text: string | null | undefined, redactor?: SecretRedactor): string | null {
  if (!text) return null;
  const bounded = text.length <= MAX_PRE_REDACT_CHARS ? text : text.slice(0, MAX_PRE_REDACT_CHARS);
  return redactor ? redactor.redact(bounded) : bounded;
}

function isContainedInsideDir(parentDir: string, candidatePath: string): boolean {
  const parent = path.resolve(parentDir);
  const candidate = path.resolve(candidatePath);
  const rel = path.relative(parent, candidate);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/** Parses bounded head + tail slices of an Antigravity `transcript.jsonl`. */
export function peekAntigravityTranscript(
  peek: SessionPeek,
  options?: { readonly redactor?: SecretRedactor },
): PeekResult {
  const head = headRows(peek);
  const tail = tailRows(peek);
  const rows = [...head, ...tail];
  if (head.length === 0) {
    const fallbackTs = validIsoDate(extractJsonString(peek.head, "created_at"));
    if (fallbackTs === null) return { kind: "broken" };
    return {
      kind: "chat",
      title: null,
      cwd:
        parseWorkspaceUrisField(extractJsonString(peek.head, "workspace")) ??
        parseWorkspaceUrisField(extractJsonString(peek.head, "cwd")),
      startedAt: fallbackTs,
      lastActiveAt: fallbackTs,
    };
  }
  if (!head.some(isKnownAntigravityRow)) {
    return { kind: "unknown-format" };
  }

  // Subagent conversations start with a SYSTEM_MESSAGE carrying [Message] timestamp=
  const firstContent = typeof head[0]?.["content"] === "string" ? head[0]["content"] : "";
  if (head[0]?.["type"] === "SYSTEM_MESSAGE" && SYSTEM_INJECTED_RE.test(firstContent)) {
    const hasHumanUser = rows.some((row) => extractUserTextFromRow(row) !== null);
    if (!hasHumanUser) return { kind: "not-a-chat" };
  }

  const firstPrompt = rows.map(extractUserTextFromRow).find((t) => t !== null) ?? null;
  const explicitTitle =
    rows
      .map((row) => asString(row["title"]) ?? asString(row["conversation_title"]))
      .findLast((t) => t !== null) ?? null;
  const cwd = rows.map(extractWorkspaceFromRow).find((c) => c !== null) ?? null;
  const timestamps = rows
    .map((row) => validIsoDate(row["created_at"] ?? row["timestamp"] ?? row["updated_at"]))
    .filter((t): t is string => t !== null);

  if (!firstPrompt && !explicitTitle && timestamps.length === 0) {
    return { kind: "not-a-chat" };
  }

  const title =
    cleanMetadataTitle(redactOptional(explicitTitle, options?.redactor)) ??
    cleanMetadataTitle(redactOptional(firstPrompt, options?.redactor));

  return {
    kind: "chat",
    title,
    cwd,
    startedAt: timestamps[0] ?? null,
    lastActiveAt: timestamps.at(-1) ?? timestamps[0] ?? null,
  };
}

export interface AntigravitySessionMeta {
  readonly sessionId: string;
  readonly title: string;
  readonly cwd: string | null;
  readonly firstUserMessage?: string | null;
  readonly lastAssistantMessage?: string | null;
  readonly startedAt: string;
  readonly lastActiveAt: string;
  readonly fileMtimeMs?: number | null;
  readonly source: "transcript" | "summaries_db" | "history";
}

/** Parses tail lines of `~/.gemini/antigravity-cli/history.jsonl`. */
export function parseAntigravityHistoryTail(
  fileText: string,
  maxLines = MAX_HISTORY_LINES,
  redactor?: SecretRedactor,
): ReadonlyArray<AntigravitySessionMeta> {
  const lines = fileText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  const recentLines = lines.slice(-maxLines);
  const rows = parseJsonLines(recentLines.join("\n"));
  const results: Array<AntigravitySessionMeta> = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    const rawTitle =
      asString(row["display"]) ??
      asString(row["prompt"]) ??
      asString(row["text"]) ??
      asString(row["title"]);
    const title = cleanMetadataTitle(redactOptional(rawTitle, redactor));
    const ts = validIsoDate(row["timestamp"] ?? row["created_at"] ?? row["updated_at"]);
    if (!title || !ts) continue;
    const cwd =
      parseWorkspaceUrisField(row["workspace"]) ??
      parseWorkspaceUrisField(row["workspace_uri"]) ??
      parseWorkspaceUrisField(row["cwd"]);
    const id = asString(row["conversation_id"]) ?? asString(row["id"]) ?? `history-${ts}-${i}`;
    results.push({
      sessionId: id,
      title,
      cwd,
      startedAt: ts,
      lastActiveAt: ts,
      source: "history",
    });
  }
  return results;
}

/** Parses metadata rows returned by read-only query on `conversation_summaries.db`. */
export function parseAntigravitySummaryRows(
  rows: ReadonlyArray<Readonly<Record<string, unknown>>>,
  redactor?: SecretRedactor,
): ReadonlyArray<AntigravitySessionMeta> {
  const results: Array<AntigravitySessionMeta> = [];
  for (const row of rows) {
    // Skip nested subagent conversations
    const parentId = asString(row["parent_conversation_id"]);
    if (parentId !== null) continue;

    const id = asString(row["conversation_id"]) ?? asString(row["id"]);
    if (!id) continue;

    const lastActiveAt =
      validIsoDate(row["last_user_input_time"]) ??
      validIsoDate(row["last_modified_time"]) ??
      validIsoDate(row["updated_at"]);
    if (!lastActiveAt) continue;

    const cwd =
      parseWorkspaceUrisField(row["workspace_uris"]) ??
      parseWorkspaceUrisField(row["workspace_path"]) ??
      parseWorkspaceUrisField(row["workspace"]);
    const title =
      cleanMetadataTitle(redactOptional(asString(row["title"]), redactor)) ??
      `Antigravity chat, ${lastActiveAt.slice(0, 10)}`;

    results.push({
      sessionId: id,
      title,
      cwd,
      startedAt: lastActiveAt,
      lastActiveAt,
      source: "summaries_db",
    });
  }
  return results;
}

async function readHeadAndTailBounded(
  filePath: string,
  headBytes: number,
  tailBytes: number,
): Promise<SessionPeek | null> {
  assertAntigravityAllowedPath(filePath);
  let handle: fsp.FileHandle | null = null;
  try {
    const lstat = await fsp.lstat(filePath);
    if (lstat.isSymbolicLink() || !lstat.isFile() || lstat.size === 0) return null;

    handle = await fsp.open(filePath, OPEN_READ_NOFOLLOW_FLAGS);
    const fstat = await handle.stat();
    if (!fstat.isFile() || fstat.size === 0) return null;
    const size = fstat.size;

    const headLen = Math.min(size, headBytes);
    const headBuf = Buffer.alloc(headLen);
    const { bytesRead } = await handle.read(headBuf, 0, headLen, 0);
    const headStr = headBuf.subarray(0, bytesRead).toString("utf8");
    if (size <= headBytes) {
      return { head: headStr, tail: null, headCut: false };
    }
    const tailOffset = Math.max(headBytes, size - tailBytes);
    const tailLen = Math.min(tailBytes, Math.max(0, size - tailOffset));
    const tailBuf = Buffer.alloc(tailLen);
    const tailRead = await handle.read(tailBuf, 0, tailLen, tailOffset);
    return {
      head: headStr,
      tail: tailBuf.subarray(0, tailRead.bytesRead).toString("utf8"),
      headCut: true,
    };
  } catch {
    return null;
  } finally {
    if (handle) await handle.close().catch(() => undefined);
  }
}

async function readTailBounded(filePath: string, maxBytes: number): Promise<string | null> {
  assertAntigravityAllowedPath(filePath);
  let handle: fsp.FileHandle | null = null;
  try {
    const lstat = await fsp.lstat(filePath);
    if (lstat.isSymbolicLink() || !lstat.isFile() || lstat.size === 0) return null;
    handle = await fsp.open(filePath, OPEN_READ_NOFOLLOW_FLAGS);
    const fstat = await handle.stat();
    if (!fstat.isFile() || fstat.size === 0) return null;
    const size = fstat.size;
    const offset = Math.max(0, size - maxBytes);
    const len = Math.min(maxBytes, Math.max(0, size - offset));
    const buf = Buffer.alloc(len);
    const { bytesRead } = await handle.read(buf, 0, len, offset);
    let text = buf.subarray(0, bytesRead).toString("utf8");
    if (offset > 0) {
      const firstNewline = text.indexOf("\n");
      text = firstNewline >= 0 ? text.slice(firstNewline + 1) : "";
    }
    return text;
  } catch {
    return null;
  } finally {
    if (handle) await handle.close().catch(() => undefined);
  }
}

async function querySummariesDbReadOnly(
  dbPath: string,
  redactor?: SecretRedactor,
): Promise<ReadonlyArray<AntigravitySessionMeta>> {
  assertAntigravityAllowedPath(dbPath);
  try {
    const lstat = await fsp.lstat(dbPath);
    if (lstat.isSymbolicLink() || !lstat.isFile()) return [];
  } catch {
    return [];
  }

  // Strictly read-only SQLite URI query; gracefully skipped if sqlite3 missing, locked, or schema differs.
  const uri = `file:${dbPath}?mode=ro&immutable=1`;
  const sql = `SELECT conversation_id, title, workspace_uris, last_modified_time, last_user_input_time, parent_conversation_id FROM conversation_summaries ORDER BY last_modified_time DESC LIMIT ${MAX_SUMMARY_ROWS};`;
  try {
    const { stdout } = await execFileAsync("sqlite3", ["-readonly", "-json", uri, sql], {
      timeout: SQLITE_TIMEOUT_MS,
      maxBuffer: 2 * 1024 * 1024,
    });
    const trimmed = stdout.trim();
    if (!trimmed) return [];
    const parsed: unknown = JSON.parse(trimmed);
    if (!Array.isArray(parsed)) return [];
    return parseAntigravitySummaryRows(
      parsed.filter((row): row is Record<string, unknown> => asRecord(row) !== null),
      redactor,
    );
  } catch {
    return [];
  }
}

export interface AntigravityLocalScanResult {
  readonly sessions: ReadonlyArray<AntigravitySessionMeta>;
  readonly filesPeeked: number;
  readonly sensitiveFilesSkipped: number;
  readonly rootsChecked: ReadonlyArray<string>;
}

export interface AntigravityLocalScanOptions {
  readonly homeDir: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly maxDays?: number;
  readonly nowMs?: number;
  readonly skipSqlite?: boolean;
  readonly redactor?: SecretRedactor;
}

/**
 * Safely scans local `~/.gemini/antigravity-cli` for metadata-only session signals.
 * Never throws on missing directories or unreadable files.
 */
export async function scanAntigravitySessionsLocal(
  options: AntigravityLocalScanOptions,
): Promise<AntigravityLocalScanResult> {
  const root = resolveAntigravityRoot({ home: options.homeDir, env: options.env });
  const nowMs = options.nowMs ?? Date.now();
  const cutoffMs = options.maxDays ? nowMs - options.maxDays * 86_400_000 : 0;

  const rootsChecked: Array<string> = [];
  let filesPeeked = 0;
  let sensitiveFilesSkipped = 0;

  let rootEntries: ReadonlyArray<import("node:fs").Dirent>;
  let rootReal: string;
  try {
    const lstat = await fsp.lstat(root);
    if (lstat.isSymbolicLink() || !lstat.isDirectory()) {
      return { sessions: [], filesPeeked: 0, sensitiveFilesSkipped: 0, rootsChecked: [] };
    }
    rootReal = await fsp.realpath(root);
    rootsChecked.push(root);
    rootEntries = await fsp.readdir(root, { withFileTypes: true });
  } catch {
    return { sessions: [], filesPeeked: 0, sensitiveFilesSkipped: 0, rootsChecked: [] };
  }

  for (const entry of rootEntries) {
    if (isSensitiveAntigravityEntry(entry.name)) {
      sensitiveFilesSkipped += 1;
    }
  }

  const byId = new Map<string, AntigravitySessionMeta>();
  const upsert = (meta: AntigravitySessionMeta) => {
    const existing = byId.get(meta.sessionId);
    if (!existing) {
      byId.set(meta.sessionId, meta);
      return;
    }
    const existingIsFallback = existing.title.startsWith("Antigravity chat, ");
    const nextIsFallback = meta.title.startsWith("Antigravity chat, ");
    const mergedMtime =
      existing.fileMtimeMs != null && meta.fileMtimeMs != null
        ? Math.max(existing.fileMtimeMs, meta.fileMtimeMs)
        : (existing.fileMtimeMs ?? meta.fileMtimeMs ?? null);
    byId.set(meta.sessionId, {
      sessionId: meta.sessionId,
      title: existingIsFallback && !nextIsFallback ? meta.title : existing.title,
      cwd: existing.cwd ?? meta.cwd,
      firstUserMessage: existing.firstUserMessage ?? meta.firstUserMessage ?? null,
      lastAssistantMessage: existing.lastAssistantMessage ?? meta.lastAssistantMessage ?? null,
      startedAt: existing.startedAt < meta.startedAt ? existing.startedAt : meta.startedAt,
      lastActiveAt:
        existing.lastActiveAt > meta.lastActiveAt ? existing.lastActiveAt : meta.lastActiveAt,
      ...(mergedMtime !== null ? { fileMtimeMs: mergedMtime } : {}),
      source: existing.source,
    });
  };

  // Root 2: Optional read-only fast path via conversation_summaries.db
  if (!options.skipSqlite) {
    const dbPath = path.join(root, "conversation_summaries.db");
    if (
      rootEntries.some(
        (e) => e.name === "conversation_summaries.db" && e.isFile() && !e.isSymbolicLink(),
      )
    ) {
      const dbSessions = await querySummariesDbReadOnly(dbPath, options.redactor);
      if (dbSessions.length > 0) {
        filesPeeked += 1;
        for (const s of dbSessions) {
          if (cutoffMs > 0 && Date.parse(s.lastActiveAt) < cutoffMs) continue;
          upsert(s);
        }
      }
    }
  }

  // Root 1: brain/<uuid>/.system_generated/logs/transcript.jsonl (max 60 newest dirs)
  const brainDir = path.join(root, "brain");
  try {
    const brainStat = await fsp.lstat(brainDir);
    if (!brainStat.isSymbolicLink() && brainStat.isDirectory()) {
      const brainReal = await fsp.realpath(brainDir);
      if (isContainedInsideDir(rootReal, brainReal)) {
        rootsChecked.push(brainDir);
        const dirents = await fsp.readdir(brainDir, { withFileTypes: true });
        const candidates: Array<{
          readonly uuid: string;
          readonly transcriptPath: string;
          readonly mtimeMs: number;
        }> = [];
        for (const d of dirents) {
          if (isSensitiveAntigravityEntry(d.name)) {
            sensitiveFilesSkipped += 1;
            continue;
          }
          if (!d.isDirectory() || d.isSymbolicLink() || !BRAIN_DIR_UUID.test(d.name)) continue;
          const uuidDir = path.join(brainDir, d.name);
          const sysGenDir = path.join(uuidDir, ".system_generated");
          const logsDir = path.join(sysGenDir, "logs");
          const transcriptPath = path.join(logsDir, "transcript.jsonl");
          try {
            const uuidStat = await fsp.lstat(uuidDir);
            if (uuidStat.isSymbolicLink() || !uuidStat.isDirectory()) continue;
            const sysGenStat = await fsp.lstat(sysGenDir);
            if (sysGenStat.isSymbolicLink() || !sysGenStat.isDirectory()) continue;
            const logsStat = await fsp.lstat(logsDir);
            if (logsStat.isSymbolicLink() || !logsStat.isDirectory()) continue;
            const logsReal = await fsp.realpath(logsDir);
            if (!isContainedInsideDir(brainReal, logsReal)) continue;

            const st = await fsp.lstat(transcriptPath);
            if (st.isSymbolicLink() || !st.isFile()) continue;
            if (cutoffMs > 0 && st.mtimeMs < cutoffMs) continue;
            candidates.push({ uuid: d.name, transcriptPath, mtimeMs: st.mtimeMs });
          } catch {
            // Directory without valid non-symlink transcript.jsonl is ignored
          }
        }
        candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
        const selected = candidates.slice(0, MAX_BRAIN_DIRS);

        let cursor = 0;
        const worker = async () => {
          while (cursor < selected.length) {
            const item = selected[cursor++]!;
            const peek = await readHeadAndTailBounded(
              item.transcriptPath,
              ANTIGRAVITY_PEEK_HEAD_BYTES,
              ANTIGRAVITY_PEEK_TAIL_BYTES,
            );
            if (!peek) continue;
            filesPeeked += 1;
            const result = peekAntigravityTranscript(
              peek,
              options.redactor ? { redactor: options.redactor } : undefined,
            );
            if (result.kind !== "chat") continue;
            const excerpts = extractAntigravityExcerpts(peek);
            const mtimeIso = new Date(item.mtimeMs).toISOString();
            const lastActiveAt = result.lastActiveAt ?? mtimeIso;
            const startedAt = result.startedAt ?? lastActiveAt;
            upsert({
              sessionId: item.uuid,
              title: result.title ?? `Antigravity chat, ${lastActiveAt.slice(0, 10)}`,
              cwd: result.cwd,
              firstUserMessage: redactOptional(excerpts.firstUserMessage, options.redactor),
              lastAssistantMessage: redactOptional(excerpts.lastAssistantMessage, options.redactor),
              startedAt,
              lastActiveAt,
              fileMtimeMs: item.mtimeMs,
              source: "transcript",
            });
          }
        };
        await Promise.all(
          Array.from({ length: Math.min(READ_CONCURRENCY, selected.length) }, worker),
        );
      }
    }
  } catch {
    // Missing brain directory is fine
  }

  // Root 3: history.jsonl (tail 50 lines)
  const historyPath = path.join(root, "history.jsonl");
  if (rootEntries.some((e) => e.name === "history.jsonl" && e.isFile() && !e.isSymbolicLink())) {
    const tailText = await readTailBounded(historyPath, HISTORY_TAIL_BYTES);
    if (tailText) {
      filesPeeked += 1;
      for (const entry of parseAntigravityHistoryTail(
        tailText,
        MAX_HISTORY_LINES,
        options.redactor,
      )) {
        if (cutoffMs > 0 && Date.parse(entry.lastActiveAt) < cutoffMs) continue;
        upsert(entry);
      }
    }
  }

  const sessions = [...byId.values()].toSorted((a, b) =>
    b.lastActiveAt.localeCompare(a.lastActiveAt),
  );
  return { sessions, filesPeeked, sensitiveFilesSkipped, rootsChecked };
}
