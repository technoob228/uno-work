/**
 * Read-only, allow-listed session reader for Google Gemini CLI (`@google/gemini-cli`)
 * under `${GEMINI_CLI_HOME:-~}/.gemini/tmp/<project_hash>/chats/session-*.json`.
 *
 * Security invariants:
 * - Strictly read-only: NEVER writes to `~/.gemini` or `$GEMINI_CLI_HOME`.
 * - Strict allow-list: ONLY `chats/session-*.json` (plus optional `.project_root`
 *   single-line path hint inside `<project_hash>/` when `cwd` is absent in the session).
 * - Hard denylist: NEVER opens `auth.json`, `.credentials.json`, `credentials*`,
 *   `oauth*`, `*.pb`, `*.pbtxt`, `settings*.json`, `config*`, `transcript_full.jsonl`,
 *   `.env*`, `*.key`, `*.pem`, `accounts.json`, `google_accounts.json`, or symlinks.
 * - No directory traversal (`..`) and strict containment inside `<gemini_root>/tmp`.
 * - All extracted texts pass through `secretRedactor`.
 *
 * @module myComputer/import/geminiSessions
 */
import { constants as fsConstants } from "node:fs";
import * as fsp from "node:fs/promises";
import * as path from "node:path";

import { createSecretRedactor, type SecretRedactor } from "../../onboarding/secretRedactor.ts";
import { parseWorkspaceUri } from "./antigravitySessions.ts";
import {
  asRecord,
  asString,
  extractJsonString,
  isoDate,
  type PeekResult,
  type SessionPeek,
} from "./sessionText.ts";

const OPEN_READ_NOFOLLOW_FLAGS =
  fsConstants.O_RDONLY | (typeof fsConstants.O_NOFOLLOW === "number" ? fsConstants.O_NOFOLLOW : 0);

const GEMINI_SESSION_NAME_RE = /^session-[A-Za-z0-9._-]+\.json$/;
const GEMINI_SESSION_PATH_RE =
  /[\\/]\.gemini[\\/]tmp[\\/][^\\/]+[\\/]chats[\\/]session-[A-Za-z0-9._-]+\.json$/;
const GEMINI_PROJECT_ROOT_PATH_RE = /[\\/]\.gemini[\\/]tmp[\\/][^\\/]+[\\/]\.project_root$/;

const TITLE_MAX_CHARS = 160;
const EXCERPT_MAX_CHARS = 1024;
const MAX_PRE_REDACT_CHARS = 128 * 1024;
const DEFAULT_MAX_DAYS = 14;
const DEFAULT_MAX_SESSIONS = 40;
const MAX_PROJECT_HASH_DIRS = 120;
const READ_CONCURRENCY = 8;
const MIN_VALID_YEAR = 2000;
const MAX_PROJECT_ROOT_BYTES = 1024;
/** Upper bound for reading a single Gemini CLI session JSON file. */
export const GEMINI_SESSION_MAX_READ_BYTES = 2 * 1024 * 1024;

const SENSITIVE_GEMINI_ENTRY_PATTERNS: ReadonlyArray<RegExp> = [
  /^auth\.json$/i,
  /^\.credentials\.json$/i,
  /credentials/i,
  /oauth/i,
  /\.pb(?:txt)?$/i,
  /^settings.*\.json$/i,
  /^config(?:\b|[._-]|$)/i,
  /^transcript_full\.jsonl$/i,
  /^\.env(?:\.|$)/i,
  /\.(?:key|pem|p12|pfx)$/i,
  /^installation_id$/i,
  /^(?:google_)?accounts\.json$/i,
];

export class GeminiPathRefused extends Error {
  constructor(filePath: string) {
    super(`Refused to read ${filePath}: not an allow-listed Gemini CLI session file.`);
    this.name = "GeminiPathRefused";
  }
}

export function isSensitiveGeminiEntry(name: string): boolean {
  const base = name.trim();
  if (!base) return false;
  return SENSITIVE_GEMINI_ENTRY_PATTERNS.some((pattern) => pattern.test(base));
}

function hasTraversalOrSensitiveSegment(filePath: string): boolean {
  const segments = filePath.split(/[\\/]/).filter(Boolean);
  for (const segment of segments) {
    if (segment === "..") return true;
    if (isSensitiveGeminiEntry(segment)) return true;
  }
  return false;
}

/**
 * Strict allow-list for Gemini CLI session files:
 * ONLY `.../tmp/<project_hash>/chats/session-*.json`.
 */
export function isGeminiAllowedPath(filePath: string): boolean {
  if (!filePath || hasTraversalOrSensitiveSegment(filePath)) return false;
  const base = filePath.split(/[\\/]/).at(-1) ?? "";
  if (!GEMINI_SESSION_NAME_RE.test(base) || isSensitiveGeminiEntry(base)) return false;
  return GEMINI_SESSION_PATH_RE.test(filePath);
}

/** Allow-list for optional Gemini CLI `.project_root` metadata path hint. */
export function isGeminiProjectRootPath(filePath: string): boolean {
  if (!filePath || hasTraversalOrSensitiveSegment(filePath)) return false;
  return GEMINI_PROJECT_ROOT_PATH_RE.test(filePath);
}

export function assertGeminiAllowedPath(filePath: string): void {
  if (!isGeminiAllowedPath(filePath)) {
    throw new GeminiPathRefused(filePath);
  }
}

/** Extracts a fallback session id from `session-<id>.json`, or null if invalid. */
export function geminiSessionIdFromFileName(fileName: string): string | null {
  if (!GEMINI_SESSION_NAME_RE.test(fileName) || isSensitiveGeminiEntry(fileName)) return null;
  return fileName.slice(0, -".json".length);
}

/**
 * Resolves the Gemini CLI base directory (`${GEMINI_CLI_HOME:-~}/.gemini`).
 * Matches `GeminiAcpSupport.ts` (`$GEMINI_CLI_HOME/.gemini`).
 */
export function resolveGeminiRoot(input: {
  readonly home: string;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
}): string {
  const override = input.env?.["GEMINI_CLI_HOME"]?.trim();
  const base = override && override.length > 0 ? path.resolve(override) : path.resolve(input.home);
  return path.join(base, ".gemini");
}

export function resolveGeminiTmpRoot(input: {
  readonly home: string;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
}): string {
  return path.join(resolveGeminiRoot(input), "tmp");
}

function isContainedInside(parentDir: string, candidatePath: string): boolean {
  const parent = path.resolve(parentDir);
  const candidate = path.resolve(candidatePath);
  const rel = path.relative(parent, candidate);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

function cleanMetadataTitle(text: string | null | undefined): string | null {
  if (!text) return null;
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) return null;
  return normalized.length <= TITLE_MAX_CHARS
    ? normalized
    : `${normalized.slice(0, TITLE_MAX_CHARS - 3).trimEnd()}...`;
}

function clampExcerpt(text: string | null | undefined): string | null {
  if (!text) return null;
  const normalized = text.trim();
  if (!normalized) return null;
  return normalized.length <= EXCERPT_MAX_CHARS
    ? normalized
    : `${normalized.slice(0, EXCERPT_MAX_CHARS - 3).trimEnd()}...`;
}

function validIsoDate(value: unknown): string | null {
  const parsed = isoDate(value);
  if (!parsed) return null;
  const year = Number.parseInt(parsed.slice(0, 4), 10);
  if (!Number.isFinite(year) || year < MIN_VALID_YEAR) return null;
  return parsed;
}

function extractMessageText(content: unknown): string | null {
  if (typeof content === "string") {
    const trimmed = content.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (Array.isArray(content)) {
    const pieces: Array<string> = [];
    for (const part of content) {
      if (typeof part === "string") {
        const trimmed = part.trim();
        if (trimmed) pieces.push(trimmed);
        continue;
      }
      const rec = asRecord(part);
      if (!rec) continue;
      if (rec["thought"] === true) continue;
      const partType = typeof rec["type"] === "string" ? rec["type"].toLowerCase() : "";
      if (
        partType === "thought" ||
        partType === "tool_result" ||
        partType === "tool_use" ||
        partType === "function_call" ||
        partType === "function_response"
      ) {
        continue;
      }
      if ("functionCall" in rec || "functionResponse" in rec) continue;
      const text = asString(rec["text"]) ?? asString(rec["content"]);
      if (text && text.trim().length > 0) pieces.push(text.trim());
    }
    const joined = pieces.join("\n").trim();
    return joined.length > 0 ? joined : null;
  }
  const rec = asRecord(content);
  if (rec) {
    const text = asString(rec["text"]) ?? asString(rec["content"]);
    if (text && text.trim().length > 0) return text.trim();
  }
  return null;
}

function classifyGeminiMessageRole(
  entry: Readonly<Record<string, unknown>>,
): "user" | "assistant" | null {
  const rawType = typeof entry["type"] === "string" ? entry["type"].toLowerCase() : "";
  const rawRole = typeof entry["role"] === "string" ? entry["role"].toLowerCase() : "";
  const kind = rawType || rawRole;
  if (kind === "user" || kind === "human") return "user";
  if (kind === "gemini" || kind === "assistant" || kind === "model") return "assistant";
  return null;
}

function extractCwdFromRecord(obj: Readonly<Record<string, unknown>>): string | null {
  const meta = asRecord(obj["metadata"]) ?? asRecord(obj["project"]);
  const raw =
    asString(obj["cwd"]) ??
    asString(obj["projectRoot"]) ??
    asString(obj["project_root"]) ??
    asString(obj["workspace"]) ??
    asString(obj["workspacePath"]) ??
    asString(obj["workspace_path"]) ??
    asString(obj["directory"]) ??
    asString(meta?.["cwd"]) ??
    asString(meta?.["projectRoot"]) ??
    asString(meta?.["project_root"]) ??
    asString(meta?.["workspace"]);
  return raw ? parseWorkspaceUri(raw) : null;
}

export interface ParsedGeminiSession {
  readonly kind: "chat";
  readonly sessionId: string;
  readonly title: string | null;
  readonly cwd: string | null;
  readonly firstUserMessage: string | null;
  readonly lastAssistantMessage: string | null;
  readonly startedAt: string | null;
  readonly lastActiveAt: string | null;
}

export type GeminiSessionParseResult =
  | ParsedGeminiSession
  | { readonly kind: "not-a-chat" | "broken" | "unknown-format" };

/**
 * Parses a Gemini CLI `session-*.json` payload.
 * Supports `@google/gemini-cli` `ConversationRecord` (`sessionId`, `projectHash`,
 * `startTime`, `lastUpdated`, `messages: [{ type: "user" | "gemini", content }]`)
 * as well as `role`/`parts` variants.
 */
export function parseGeminiSessionJson(
  rawText: string,
  options?: {
    readonly fallbackSessionId?: string | null;
    readonly fallbackCwd?: string | null;
    readonly redactor?: SecretRedactor;
  },
): GeminiSessionParseResult {
  const trimmed = rawText.trim();
  if (!trimmed) return { kind: "broken" };

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { kind: "broken" };
  }

  const root = asRecord(parsed);
  if (!root) return { kind: "unknown-format" };

  const rawMessages = Array.isArray(root["messages"])
    ? root["messages"]
    : Array.isArray(root["history"])
      ? root["history"]
      : Array.isArray(root["turns"])
        ? root["turns"]
        : null;

  const hasKnownKey =
    rawMessages !== null ||
    typeof root["sessionId"] === "string" ||
    typeof root["projectHash"] === "string" ||
    typeof root["startTime"] === "string" ||
    typeof root["lastUpdated"] === "string";

  if (!hasKnownKey) return { kind: "unknown-format" };

  let firstUserRaw: string | null = null;
  let lastAssistantRaw: string | null = null;
  let firstMsgTs: string | null = null;
  let lastMsgTs: string | null = null;

  if (rawMessages !== null) {
    for (const item of rawMessages) {
      const rec = asRecord(item);
      if (!rec) continue;
      const ts = validIsoDate(rec["timestamp"] ?? rec["createdAt"] ?? rec["created_at"]);
      if (ts) {
        if (firstMsgTs === null) firstMsgTs = ts;
        lastMsgTs = ts;
      }
      const role = classifyGeminiMessageRole(rec);
      if (role === null) continue;
      const text = extractMessageText(rec["content"] ?? rec["parts"] ?? rec["text"]);
      if (!text) continue;
      if (role === "user" && firstUserRaw === null) {
        firstUserRaw = text;
      } else if (role === "assistant") {
        lastAssistantRaw = text;
      }
    }
  }

  const explicitTitleRaw =
    asString(root["title"]) ?? asString(root["summary"]) ?? asString(root["name"]);

  const redactBeforeTruncate = (value: string | null): string | null => {
    if (!value) return null;
    const bounded =
      value.length <= MAX_PRE_REDACT_CHARS ? value : value.slice(0, MAX_PRE_REDACT_CHARS);
    return options?.redactor ? options.redactor.redact(bounded) : bounded;
  };

  const firstUserRedacted = redactBeforeTruncate(firstUserRaw);
  const lastAssistantRedacted = redactBeforeTruncate(lastAssistantRaw);
  const explicitTitleRedacted = redactBeforeTruncate(explicitTitleRaw);

  const firstUserMessage = clampExcerpt(firstUserRedacted);
  const lastAssistantMessage = clampExcerpt(lastAssistantRedacted);
  const explicitTitle = cleanMetadataTitle(explicitTitleRedacted);

  if (firstUserMessage === null && lastAssistantMessage === null && explicitTitle === null) {
    return { kind: "not-a-chat" };
  }

  const sessionId =
    asString(root["sessionId"]) ??
    asString(root["id"]) ??
    options?.fallbackSessionId ??
    "gemini-session";
  const cwd = extractCwdFromRecord(root) ?? options?.fallbackCwd ?? null;
  const startedAt =
    validIsoDate(root["startTime"] ?? root["startedAt"] ?? root["createdAt"]) ?? firstMsgTs;
  const lastActiveAt =
    validIsoDate(root["lastUpdated"] ?? root["lastActiveAt"] ?? root["updatedAt"]) ??
    lastMsgTs ??
    startedAt;

  return {
    kind: "chat",
    sessionId,
    title: explicitTitle ?? cleanMetadataTitle(firstUserRedacted),
    cwd,
    firstUserMessage,
    lastAssistantMessage,
    startedAt,
    lastActiveAt,
  };
}

/** Extracts `firstUserMessage` and `lastAssistantMessage` from a Gemini session JSON string. */
export function extractGeminiExcerpts(rawText: string): {
  readonly firstUserMessage: string | null;
  readonly lastAssistantMessage: string | null;
} {
  const parsed = parseGeminiSessionJson(rawText);
  if (parsed.kind !== "chat") {
    return { firstUserMessage: null, lastAssistantMessage: null };
  }
  return {
    firstUserMessage: parsed.firstUserMessage,
    lastAssistantMessage: parsed.lastAssistantMessage,
  };
}

/** `PeekResult` adapter for `chatScan.ts` (`ComputerAccess` reads). */
export function peekGeminiSession(peek: SessionPeek): PeekResult {
  if (!peek.headCut) {
    const parsed = parseGeminiSessionJson(peek.head);
    if (parsed.kind !== "chat") return parsed;
    return {
      kind: "chat",
      title: parsed.title,
      cwd: parsed.cwd,
      startedAt: parsed.startedAt,
      lastActiveAt: parsed.lastActiveAt,
    };
  }
  // Cut-off huge JSON file: best-effort extraction from head/tail without throwing
  const sessionId = extractJsonString(peek.head, "sessionId");
  const startTime =
    validIsoDate(extractJsonString(peek.head, "startTime")) ??
    validIsoDate(extractJsonString(peek.head, "startedAt"));
  const lastUpdated =
    validIsoDate(extractJsonString(peek.head, "lastUpdated")) ??
    (peek.tail ? validIsoDate(extractJsonString(peek.tail, "lastUpdated")) : null) ??
    (peek.tail ? validIsoDate(extractJsonString(peek.tail, "timestamp")) : null);
  if (sessionId === null && startTime === null && lastUpdated === null) {
    return { kind: "broken" };
  }
  const cwdRaw =
    extractJsonString(peek.head, "cwd") ??
    extractJsonString(peek.head, "projectRoot") ??
    extractJsonString(peek.head, "workspace");
  const titleRaw =
    extractJsonString(peek.head, "title") ??
    extractJsonString(peek.head, "summary") ??
    extractJsonString(peek.head, "content");
  return {
    kind: "chat",
    title: cleanMetadataTitle(titleRaw),
    cwd: cwdRaw ? parseWorkspaceUri(cwdRaw) : null,
    startedAt: startTime,
    lastActiveAt: lastUpdated ?? startTime,
  };
}

/** Parses optional single-line `.project_root` metadata file content. */
export function parseGeminiProjectRootText(rawText: string): string | null {
  const firstLine = rawText.split(/\r?\n/)[0]?.trim() ?? "";
  if (!firstLine || firstLine.includes("\0") || firstLine.length > MAX_PROJECT_ROOT_BYTES) {
    return null;
  }
  const normalized = parseWorkspaceUri(firstLine);
  if (!normalized) return null;
  // Accept absolute POSIX/Windows paths only
  if (!normalized.startsWith("/") && !/^[A-Za-z]:[\\/]/.test(normalized)) return null;
  return normalized;
}

async function readGeminiProjectRootLocal(
  projectHashDir: string,
  tmpRoot: string,
): Promise<string | null> {
  const rootFile = path.join(projectHashDir, ".project_root");
  if (!isContainedInside(tmpRoot, rootFile) || !isGeminiProjectRootPath(rootFile)) return null;
  let handle: fsp.FileHandle | null = null;
  try {
    const st = await fsp.lstat(rootFile);
    if (st.isSymbolicLink() || !st.isFile() || st.size === 0 || st.size > MAX_PROJECT_ROOT_BYTES) {
      return null;
    }
    handle = await fsp.open(rootFile, OPEN_READ_NOFOLLOW_FLAGS);
    const fstat = await handle.stat();
    if (!fstat.isFile() || fstat.size === 0 || fstat.size > MAX_PROJECT_ROOT_BYTES) {
      return null;
    }
    const toRead = Math.min(fstat.size, MAX_PROJECT_ROOT_BYTES);
    const buf = Buffer.alloc(toRead);
    const { bytesRead } = await handle.read(buf, 0, toRead, 0);
    return parseGeminiProjectRootText(buf.subarray(0, bytesRead).toString("utf8"));
  } catch {
    return null;
  } finally {
    if (handle) await handle.close().catch(() => undefined);
  }
}

async function readGeminiSessionFileBounded(
  filePath: string,
  tmpRoot: string,
): Promise<string | null> {
  assertGeminiAllowedPath(filePath);
  if (!isContainedInside(tmpRoot, filePath)) {
    throw new GeminiPathRefused(filePath);
  }
  let handle: fsp.FileHandle | null = null;
  try {
    const st = await fsp.lstat(filePath);
    if (st.isSymbolicLink() || !st.isFile() || st.size === 0) return null;
    if (st.size > GEMINI_SESSION_MAX_READ_BYTES) return null;
    handle = await fsp.open(filePath, OPEN_READ_NOFOLLOW_FLAGS);
    const fstat = await handle.stat();
    if (!fstat.isFile() || fstat.size === 0 || fstat.size > GEMINI_SESSION_MAX_READ_BYTES) {
      return null;
    }
    const toRead = Math.min(fstat.size, GEMINI_SESSION_MAX_READ_BYTES);
    const buf = Buffer.alloc(toRead);
    const { bytesRead } = await handle.read(buf, 0, toRead, 0);
    return buf.subarray(0, bytesRead).toString("utf8");
  } catch {
    return null;
  } finally {
    if (handle) await handle.close().catch(() => undefined);
  }
}

export interface GeminiSessionMeta {
  readonly sessionId: string;
  readonly path: string;
  readonly title: string;
  readonly cwd: string | null;
  readonly firstUserMessage: string | null;
  readonly lastAssistantMessage: string | null;
  readonly startedAt: string;
  readonly lastActiveAt: string;
  readonly fileMtimeMs: number;
}

export interface GeminiLocalScanResult {
  readonly sessions: ReadonlyArray<GeminiSessionMeta>;
  readonly filesPeeked: number;
  readonly sensitiveFilesSkipped: number;
  readonly rootsChecked: ReadonlyArray<string>;
}

export interface GeminiLocalScanOptions {
  readonly homeDir: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly maxDays?: number;
  readonly maxSessions?: number;
  readonly nowMs?: number;
  readonly redactor?: SecretRedactor;
}

/**
 * Safely scans local `${GEMINI_CLI_HOME:-~}/.gemini/tmp/<project_hash>/chats/session-*.json`.
 * Strictly read-only, never follows symlinks, never reads sensitive files,
 * redacts all extracted texts through `secretRedactor`.
 */
export async function scanGeminiSessionsLocal(
  options: GeminiLocalScanOptions,
): Promise<GeminiLocalScanResult> {
  const geminiRoot = resolveGeminiRoot({ home: options.homeDir, env: options.env });
  const tmpRoot = path.join(geminiRoot, "tmp");
  const nowMs = options.nowMs ?? Date.now();
  const maxDays = options.maxDays ?? DEFAULT_MAX_DAYS;
  const maxSessions = options.maxSessions ?? DEFAULT_MAX_SESSIONS;
  const cutoffMs = maxDays > 0 ? nowMs - maxDays * 86_400_000 : 0;
  const redactor = options.redactor ?? createSecretRedactor();

  const rootsChecked: Array<string> = [];
  let filesPeeked = 0;
  let sensitiveFilesSkipped = 0;

  // Verify `.gemini` itself is not a symlink and count sensitive siblings without reading them
  try {
    const rootStat = await fsp.lstat(geminiRoot);
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
      return { sessions: [], filesPeeked: 0, sensitiveFilesSkipped: 0, rootsChecked: [] };
    }
    const rootEntries = await fsp.readdir(geminiRoot, { withFileTypes: true });
    for (const entry of rootEntries) {
      if (isSensitiveGeminiEntry(entry.name)) {
        sensitiveFilesSkipped += 1;
      }
    }
  } catch {
    return { sessions: [], filesPeeked: 0, sensitiveFilesSkipped: 0, rootsChecked: [] };
  }

  let projectHashDirs: ReadonlyArray<import("node:fs").Dirent>;
  try {
    const tmpStat = await fsp.lstat(tmpRoot);
    if (tmpStat.isSymbolicLink() || !tmpStat.isDirectory()) {
      return { sessions: [], filesPeeked: 0, sensitiveFilesSkipped, rootsChecked: [] };
    }
    rootsChecked.push(tmpRoot);
    projectHashDirs = await fsp.readdir(tmpRoot, { withFileTypes: true });
  } catch {
    return { sessions: [], filesPeeked: 0, sensitiveFilesSkipped, rootsChecked: [] };
  }

  interface CandidateGeminiFile {
    readonly filePath: string;
    readonly projectHashDir: string;
    readonly fallbackSessionId: string;
    readonly mtimeMs: number;
  }

  const candidates: Array<CandidateGeminiFile> = [];
  let inspectedHashes = 0;

  for (const hashEntry of projectHashDirs) {
    if (isSensitiveGeminiEntry(hashEntry.name)) {
      sensitiveFilesSkipped += 1;
      continue;
    }
    if (hashEntry.isSymbolicLink() || !hashEntry.isDirectory()) continue;
    if (inspectedHashes >= MAX_PROJECT_HASH_DIRS) break;
    inspectedHashes += 1;

    const projectHashDir = path.join(tmpRoot, hashEntry.name);
    if (!isContainedInside(tmpRoot, projectHashDir)) continue;

    try {
      const hashStat = await fsp.lstat(projectHashDir);
      if (hashStat.isSymbolicLink() || !hashStat.isDirectory()) continue;
      // Count sensitive siblings inside `<project_hash>/` without reading them
      const hashChildren = await fsp.readdir(projectHashDir, { withFileTypes: true });
      for (const child of hashChildren) {
        if (isSensitiveGeminiEntry(child.name)) sensitiveFilesSkipped += 1;
      }
    } catch {
      continue;
    }

    const chatsDir = path.join(projectHashDir, "chats");
    if (!isContainedInside(tmpRoot, chatsDir)) continue;

    let chatEntries: ReadonlyArray<import("node:fs").Dirent>;
    try {
      const chatsStat = await fsp.lstat(chatsDir);
      if (chatsStat.isSymbolicLink() || !chatsStat.isDirectory()) continue;
      chatEntries = await fsp.readdir(chatsDir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of chatEntries) {
      if (isSensitiveGeminiEntry(entry.name)) {
        sensitiveFilesSkipped += 1;
        continue;
      }
      if (entry.isSymbolicLink() || !entry.isFile()) continue;
      const fallbackSessionId = geminiSessionIdFromFileName(entry.name);
      if (!fallbackSessionId) continue;
      const filePath = path.join(chatsDir, entry.name);
      if (!isContainedInside(tmpRoot, filePath) || !isGeminiAllowedPath(filePath)) continue;

      try {
        const st = await fsp.lstat(filePath);
        if (st.isSymbolicLink() || !st.isFile()) continue;
        if (cutoffMs > 0 && st.mtimeMs < cutoffMs) continue;
        candidates.push({
          filePath,
          projectHashDir,
          fallbackSessionId,
          mtimeMs: st.mtimeMs,
        });
      } catch {
        // Ignore racing deletions
      }
    }
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  // Read slightly more than maxSessions in case some newest files are empty/broken
  const selected = candidates.slice(0, Math.max(maxSessions, maxSessions * 2));

  const projectRootCache = new Map<string, Promise<string | null>>();
  const getProjectRoot = (projectHashDir: string): Promise<string | null> => {
    const cached = projectRootCache.get(projectHashDir);
    if (cached) return cached;
    const promise = readGeminiProjectRootLocal(projectHashDir, tmpRoot);
    projectRootCache.set(projectHashDir, promise);
    return promise;
  };

  const byId = new Map<string, GeminiSessionMeta>();
  let cursor = 0;
  const worker = async () => {
    while (cursor < selected.length) {
      const item = selected[cursor++]!;
      const rawText = await readGeminiSessionFileBounded(item.filePath, tmpRoot);
      if (rawText === null) continue;
      filesPeeked += 1;
      const parsed = parseGeminiSessionJson(rawText, {
        fallbackSessionId: item.fallbackSessionId,
        redactor,
      });
      if (parsed.kind !== "chat") continue;

      const mtimeIso = new Date(item.mtimeMs).toISOString();
      const lastActiveAt = parsed.lastActiveAt ?? mtimeIso;
      const lastActiveMs = Date.parse(lastActiveAt);
      if (cutoffMs > 0 && Number.isFinite(lastActiveMs) && lastActiveMs < cutoffMs) {
        continue;
      }
      const startedAt = parsed.startedAt ?? lastActiveAt;
      const cwd = parsed.cwd ?? (await getProjectRoot(item.projectHashDir));

      const redactedFirstUser = parsed.firstUserMessage;
      const redactedLastAssistant = parsed.lastAssistantMessage;
      const redactedTitle = parsed.title ?? `Gemini CLI chat, ${lastActiveAt.slice(0, 10)}`;

      const existing = byId.get(parsed.sessionId);
      if (!existing || lastActiveAt > existing.lastActiveAt) {
        byId.set(parsed.sessionId, {
          sessionId: parsed.sessionId,
          path: item.filePath,
          title: redactedTitle,
          cwd,
          firstUserMessage: redactedFirstUser,
          lastAssistantMessage: redactedLastAssistant,
          startedAt,
          lastActiveAt,
          fileMtimeMs: item.mtimeMs,
        });
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(READ_CONCURRENCY, selected.length) }, worker));

  const sessions = [...byId.values()]
    .toSorted((a, b) => b.lastActiveAt.localeCompare(a.lastActiveAt))
    .slice(0, maxSessions);

  return { sessions, filesPeeked, sensitiveFilesSkipped, rootsChecked };
}
