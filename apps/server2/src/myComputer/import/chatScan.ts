/**
 * Finds the chats on a computer through the tunnel: which programs are there,
 * what sessions they hold, and just enough of each to name it. Big files are
 * read at the start and the end; a broken or unknown file is counted and
 * skipped. The result stays in memory until the person agrees to import.
 *
 * @module myComputer/import/chatScan
 */
import { promisify } from "node:util";
import * as zlib from "node:zlib";

import type { ImportedChatTool } from "@t3tools/contracts";

import {
  appMarkers,
  claudeSessionId,
  codexSessionId,
  environmentProbe,
  isZstdPath,
  joinPath,
  osOf,
  parseEnvironmentProbe,
  resolveExtendedChatRoots,
  type ChatEnvironment,
  type ComputerOs,
  type ExtendedChatRoots,
} from "./chatPaths.ts";
import {
  ANTIGRAVITY_PEEK_HEAD_BYTES,
  ANTIGRAVITY_PEEK_TAIL_BYTES,
  extractAntigravityExcerpts,
  isSensitiveAntigravityEntry,
  parseAntigravityHistoryTail,
  peekAntigravityTranscript,
  scanAntigravitySessionsLocal,
} from "./antigravitySessions.ts";
import { extractClaudeExcerpts, peekClaudeSession } from "./claudeSessions.ts";
import { extractCodexExcerpts, parseCodexIndex, peekCodexSession } from "./codexSessions.ts";
import { isFileFailure, type ComputerAccess, type ListEntry } from "./computerAccess.ts";
import {
  GEMINI_SESSION_MAX_READ_BYTES,
  geminiSessionIdFromFileName,
  isSensitiveGeminiEntry,
  parseGeminiProjectRootText,
  parseGeminiSessionJson,
  peekGeminiSession,
  scanGeminiSessionsLocal,
} from "./geminiSessions.ts";
import type { SecretRedactor } from "../../onboarding/secretRedactor.ts";
import {
  OPENCODE_PAGE_ROWS,
  openCodeDbCommand,
  parseSessionRow,
  parseSqlOutput,
  readOpenCodeSchema,
  sessionsPageSql,
  sqlite3Command,
  type OpenCodeSchema,
  type SqlRunner,
} from "./openCodeSessions.ts";
import {
  PEEK_HEAD_BYTES,
  PEEK_TAIL_BYTES,
  fallbackTitle,
  isoDate,
  type PeekResult,
  type SessionPeek,
} from "./sessionText.ts";

/** The helper takes 32 operations at a time; leave room for an agent's work. */
const READ_CONCURRENCY = 12;
const PROBE_TIMEOUT_MS = 20_000;
const SQL_TIMEOUT_MS = 60_000;
/** A page of `sqlite3 -json`; the agent's 64 KB would cut it. */
export const SQL_OUTPUT_BYTES = 8 * 1024 * 1024;
const CODEX_INDEX_MAX_BYTES = 2 * 1024 * 1024;
/** A compressed head: zstd packs these files about tenfold. */
const ZSTD_HEAD_BYTES = 128 * 1024;

export interface ScannedChat {
  readonly tool: ImportedChatTool;
  readonly sessionId: string;
  readonly path: string;
  readonly title: string;
  /** False when the title is our own fallback, not the session's. */
  readonly titled: boolean;
  readonly cwd: string | null;
  readonly startedAt: string;
  readonly lastActiveAt: string;
  /** Changes when the session changes; unchanged sessions aren't read again. */
  readonly fingerprint: string;
}

export interface ToolScan {
  readonly tool: ImportedChatTool;
  readonly chats: ReadonlyArray<ScannedChat>;
  /** False: chats may be there, but this computer gives no way to read them. */
  readonly available: boolean;
  readonly unavailableReason: string | null;
}

export type ExtraCliTool = "antigravity" | "gemini";

export interface ExtraScannedChat {
  readonly tool: ExtraCliTool;
  readonly sessionId: string;
  readonly path: string;
  readonly title: string;
  readonly titled: boolean;
  readonly cwd: string | null;
  readonly firstUserMessage: string | null;
  readonly lastAssistantMessage: string | null;
  readonly startedAt: string;
  readonly lastActiveAt: string;
  readonly fingerprint: string;
}

export interface ExtraToolScan {
  readonly tool: ExtraCliTool;
  readonly chats: ReadonlyArray<ExtraScannedChat>;
  readonly available: boolean;
  readonly unavailableReason: string | null;
}

export interface ScanResult {
  readonly tools: ReadonlyArray<ToolScan>;
  readonly extraTools?: ReadonlyArray<ExtraToolScan>;
  readonly alsoFound: ReadonlyArray<string>;
  readonly skipped: { readonly unreadable: number; readonly unknownFormat: number };
}

export type CliSessionProvider = "claude" | "codex" | "antigravity" | "gemini";

export interface ScannedCliSession {
  readonly provider: CliSessionProvider;
  readonly sessionId: string;
  readonly path: string;
  readonly title: string;
  readonly cwd: string | null;
  readonly firstUserMessage: string | null;
  readonly lastAssistantMessage: string | null;
  readonly startedAt: string;
  readonly lastActiveAt: string;
  readonly fileMtimeMs: number | null;
}

export interface ScanAllCliSessionsOptions {
  readonly access: ComputerAccess;
  readonly homeDir: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly maxDays: number;
  readonly maxPerProvider: number;
  readonly nowMs: number;
  readonly redactor?: SecretRedactor;
  readonly skipAntigravitySqlite?: boolean;
}

export interface ComputerProbe {
  readonly os: ComputerOs;
  readonly home: string;
  readonly env: ChatEnvironment;
  readonly roots: ExtendedChatRoots;
}

export interface ScanOptions {
  readonly access: ComputerAccess;
  /** An already imported chat this fingerprint matches: no need to read it again. */
  readonly known: (input: {
    readonly tool: ImportedChatTool;
    readonly sessionId: string;
    readonly fingerprint: string;
  }) => ScannedChat | null;
  readonly onProgress: (done: number, total: number) => void;
  /** Opt-in scan for extra CLIs (Antigravity + Gemini). Disabled by default so My Computer import only reads disclosed tools. */
  readonly includeExtraTools?: boolean;
}

/** Runs `work` over `items`, a few at a time; the first failure stops it all. */
export async function mapPool<T>(
  items: ReadonlyArray<T>,
  limit: number,
  work: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++]!;
      await work(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

export async function probeComputer(access: ComputerAccess): Promise<ComputerProbe> {
  const info = await access.info();
  const os = osOf(info.os);
  let env = parseEnvironmentProbe("");
  try {
    const answer = await access.exec({
      cmd: environmentProbe(os),
      timeoutMs: PROBE_TIMEOUT_MS,
      maxOutputBytes: 8 * 1024,
    });
    if (answer.exitCode === 0) env = parseEnvironmentProbe(answer.text);
  } catch (cause) {
    if (!isFileFailure(cause)) throw cause;
  }
  return {
    os,
    home: info.home,
    env,
    roots: resolveExtendedChatRoots({ os, home: info.home, env }),
  };
}

/** How this computer can read OpenCode's database, or null when it can't. */
export function openCodeRunner(
  access: ComputerAccess,
  probe: ComputerProbe,
  dbPath: string,
): SqlRunner | null {
  if (!probe.env.hasSqlite3 && !probe.env.hasOpenCode) return null;
  const run = async (cmd: string) => {
    const answer = await access.exec({
      cmd,
      timeoutMs: SQL_TIMEOUT_MS,
      maxOutputBytes: SQL_OUTPUT_BYTES,
    });
    if (answer.exitCode !== 0 || answer.cutBytes > 0) return null;
    return parseSqlOutput(answer.text);
  };
  return async (sql) => {
    if (probe.env.hasSqlite3) {
      const rows = await run(sqlite3Command(probe.os, dbPath, sql));
      if (rows !== null) return rows;
    }
    if (probe.env.hasOpenCode) {
      const rows = await run(openCodeDbCommand(probe.os, sql));
      if (rows !== null) return rows;
    }
    throw new Error("OpenCode's database didn't answer.");
  };
}

const unzstd = promisify(zlib.zstdDecompress);

export const canReadZstd = () => typeof zlib.zstdDecompress === "function";

export async function decompressZstd(data: Buffer): Promise<Buffer> {
  return Buffer.from(await unzstd(data));
}

/** As much as a cut-off zstd stream gives. Nothing at all means it is broken. */
function decompressZstdHead(data: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const stream = zlib.createZstdDecompress();
    const pieces: Array<Buffer> = [];
    let total = 0;
    const finish = () => {
      stream.destroy();
      if (total === 0) reject(new Error("Not a zstd stream."));
      else resolve(Buffer.concat(pieces));
    };
    stream.on("data", (chunk: Buffer) => {
      pieces.push(chunk);
      total += chunk.length;
      if (total >= PEEK_HEAD_BYTES) finish();
    });
    stream.on("error", finish);
    stream.on("end", finish);
    stream.end(data);
  });
}

async function peekFile(
  access: ComputerAccess,
  file: { readonly path: string; readonly size: number },
): Promise<SessionPeek> {
  if (isZstdPath(file.path)) {
    const raw = await access.read({ path: file.path, offset: 0, maxBytes: ZSTD_HEAD_BYTES });
    const head = (await decompressZstdHead(raw.data)).subarray(0, PEEK_HEAD_BYTES);
    return { head: head.toString("utf8"), tail: null, headCut: head.length >= PEEK_HEAD_BYTES };
  }
  const head = await access.read({ path: file.path, offset: 0, maxBytes: PEEK_HEAD_BYTES });
  if (head.eof || file.size <= PEEK_HEAD_BYTES) {
    return { head: head.data.toString("utf8"), tail: null, headCut: false };
  }
  const offset = Math.max(PEEK_HEAD_BYTES, file.size - PEEK_TAIL_BYTES);
  const tail = await access.read({ path: file.path, offset, maxBytes: PEEK_TAIL_BYTES });
  return { head: head.data.toString("utf8"), tail: tail.data.toString("utf8"), headCut: true };
}

interface SessionFile {
  readonly tool: "claude" | "codex";
  readonly sessionId: string;
  readonly path: string;
  readonly size: number;
  readonly mtime: string | null;
}

const toFile = (
  tool: "claude" | "codex",
  folder: string,
  os: ComputerOs,
  entry: ListEntry,
): SessionFile | null => {
  // `list` reports a symlink as a symlink: only plain files are sessions.
  if (entry.type !== "file") return null;
  const sessionId = tool === "claude" ? claudeSessionId(entry.name) : codexSessionId(entry.name);
  if (sessionId === null) return null;
  return {
    tool,
    sessionId,
    path: joinPath(os, folder, entry.name),
    size: entry.size,
    mtime: entry.mtime,
  };
};

/** A folder that isn't there is a program that isn't installed. */
async function listOrEmpty(
  access: ComputerAccess,
  path: string,
): Promise<ReadonlyArray<ListEntry>> {
  try {
    return (await access.list(path)).entries;
  } catch (cause) {
    if (isFileFailure(cause)) return [];
    throw cause;
  }
}

async function listClaudeFiles(
  access: ComputerAccess,
  probe: ComputerProbe,
): Promise<Array<SessionFile>> {
  const root = probe.roots.claudeProjects;
  const folders = (await listOrEmpty(access, root)).filter((entry) => entry.type === "dir");
  const files: Array<SessionFile> = [];
  await mapPool(folders, READ_CONCURRENCY, async (folder) => {
    const path = joinPath(probe.os, root, folder.name);
    for (const entry of await listOrEmpty(access, path)) {
      const file = toFile("claude", path, probe.os, entry);
      if (file !== null) files.push(file);
    }
  });
  return files;
}

async function listCodexFiles(
  access: ComputerAccess,
  probe: ComputerProbe,
): Promise<Array<SessionFile>> {
  const digits = (length: number) => (entry: ListEntry) =>
    entry.type === "dir" && entry.name.length === length && /^\d+$/.test(entry.name);
  const dive = async (paths: ReadonlyArray<string>, length: number) => {
    const found: Array<string> = [];
    await mapPool(paths, READ_CONCURRENCY, async (path) => {
      for (const entry of await listOrEmpty(access, path)) {
        if (digits(length)(entry)) found.push(joinPath(probe.os, path, entry.name));
      }
    });
    return found;
  };
  const years = await dive([probe.roots.codexSessions], 4);
  const months = await dive(years, 2);
  const days = await dive(months, 2);
  const newest = new Map<string, SessionFile>();
  await mapPool(days, READ_CONCURRENCY, async (path) => {
    for (const entry of await listOrEmpty(access, path)) {
      const file = toFile("codex", path, probe.os, entry);
      if (file === null) continue;
      // A resumed thread can leave several files: the newest holds the rest.
      const held = newest.get(file.sessionId);
      if (held === undefined || (file.mtime ?? "") > (held.mtime ?? "")) {
        newest.set(file.sessionId, file);
      }
    }
  });
  return [...newest.values()];
}

async function readCodexIndex(
  access: ComputerAccess,
  probe: ComputerProbe,
): Promise<ReadonlyMap<string, string>> {
  try {
    const answer = await access.read({
      path: probe.roots.codexIndex,
      offset: 0,
      maxBytes: CODEX_INDEX_MAX_BYTES,
    });
    return parseCodexIndex(answer.data.toString("utf8"));
  } catch (cause) {
    if (isFileFailure(cause)) return new Map();
    throw cause;
  }
}

async function scanOpenCode(
  access: ComputerAccess,
  probe: ComputerProbe,
): Promise<{ readonly scan: ToolScan; readonly unknownFormat: number }> {
  const unavailable = (reason: string, chats = 0) => ({
    scan: {
      tool: "opencode" as const,
      chats: [],
      available: false,
      unavailableReason: reason,
    },
    unknownFormat: chats,
  });
  const none = {
    scan: { tool: "opencode" as const, chats: [], available: true, unavailableReason: null },
    unknownFormat: 0,
  };
  const path = probe.roots.openCodeDb;
  const stat = await access.stat(path).catch((cause: unknown) => {
    if (isFileFailure(cause)) return null;
    throw cause;
  });
  if (stat === null || !stat.exists) return none;
  const run = openCodeRunner(access, probe, path);
  if (run === null) return unavailable("needs sqlite3 on this computer");
  let schema: OpenCodeSchema | null;
  try {
    schema = await readOpenCodeSchema(run);
  } catch {
    return unavailable("couldn't read its chats");
  }
  if (schema === null) return unavailable("this version isn't supported yet");
  const chats: Array<ScannedChat> = [];
  let unknownFormat = 0;
  for (let offset = 0; ; offset += OPENCODE_PAGE_ROWS) {
    const rows = await run(sessionsPageSql(schema, offset));
    for (const row of rows) {
      const chat = parseSessionRow(row);
      if (chat === null || chat.startedAt === null || chat.lastActiveAt === null) {
        unknownFormat += 1;
        continue;
      }
      chats.push({
        tool: "opencode",
        sessionId: chat.sessionId,
        path,
        title: chat.title ?? fallbackTitle("opencode", chat.lastActiveAt),
        titled: chat.title !== null,
        cwd: chat.cwd,
        startedAt: chat.startedAt,
        lastActiveAt: chat.lastActiveAt,
        fingerprint: chat.fingerprint,
      });
    }
    if (rows.length < OPENCODE_PAGE_ROWS) break;
  }
  return {
    scan: { tool: "opencode", chats, available: true, unavailableReason: null },
    unknownFormat,
  };
}

function toScannedChat(
  file: SessionFile,
  result: Extract<PeekResult, { kind: "chat" }>,
  fingerprint: string,
  codexNames: ReadonlyMap<string, string>,
): ScannedChat | null {
  const lastActiveAt = result.lastActiveAt ?? isoDate(file.mtime) ?? result.startedAt;
  if (lastActiveAt === null) return null;
  const title = (file.tool === "codex" ? codexNames.get(file.sessionId) : null) ?? result.title;
  return {
    tool: file.tool,
    sessionId: file.sessionId,
    path: file.path,
    title: title ?? fallbackTitle(file.tool, lastActiveAt),
    titled: title !== null,
    cwd: result.cwd,
    startedAt: result.startedAt ?? lastActiveAt,
    lastActiveAt,
    fingerprint,
  };
}

async function foundApps(
  access: ComputerAccess,
  probe: ComputerProbe,
): Promise<ReadonlyArray<string>> {
  const found: Array<string> = [];
  for (const app of appMarkers({ os: probe.os, home: probe.home })) {
    for (const path of app.paths) {
      const stat = await access.stat(path).catch((cause: unknown) => {
        if (isFileFailure(cause)) return null;
        throw cause;
      });
      if (stat?.exists === true) {
        found.push(app.name);
        break;
      }
    }
  }
  return found;
}

const BRAIN_UUID_RE =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const MAX_EXTRA_FILES_PER_TOOL = 60;
const ANTIGRAVITY_HISTORY_TAIL_BYTES = 64 * 1024;
const GEMINI_PROJECT_ROOT_MAX_BYTES = 1024;

interface ExtraSessionFile {
  readonly tool: ExtraCliTool;
  readonly sessionId: string;
  readonly path: string;
  readonly size: number;
  readonly mtime: string | null;
  readonly projectHashDir?: string;
}

async function listAntigravityFiles(
  access: ComputerAccess,
  probe: ComputerProbe,
): Promise<Array<ExtraSessionFile>> {
  const brainRoot = joinPath(probe.os, probe.roots.antigravityRoot, "brain");
  const dirs = (await listOrEmpty(access, brainRoot)).filter(
    (entry) =>
      entry.type === "dir" &&
      !isSensitiveAntigravityEntry(entry.name) &&
      BRAIN_UUID_RE.test(entry.name),
  );
  const files: Array<ExtraSessionFile> = [];
  await mapPool(dirs, READ_CONCURRENCY, async (dir) => {
    const transcriptPath = joinPath(
      probe.os,
      brainRoot,
      dir.name,
      ".system_generated",
      "logs",
      "transcript.jsonl",
    );
    const st = await access.stat(transcriptPath).catch((cause: unknown) => {
      if (isFileFailure(cause)) return null;
      throw cause;
    });
    if (st === null || !st.exists || st.kind !== "file" || st.size === 0) return;
    files.push({
      tool: "antigravity",
      sessionId: dir.name,
      path: transcriptPath,
      size: st.size,
      mtime: st.mtime,
    });
  });
  files.sort((a, b) => (b.mtime ?? "").localeCompare(a.mtime ?? ""));
  return files.slice(0, MAX_EXTRA_FILES_PER_TOOL);
}

async function listGeminiFiles(
  access: ComputerAccess,
  probe: ComputerProbe,
): Promise<Array<ExtraSessionFile>> {
  const tmpRoot = probe.roots.geminiTmp;
  const hashDirs = (await listOrEmpty(access, tmpRoot)).filter(
    (entry) => entry.type === "dir" && !isSensitiveGeminiEntry(entry.name),
  );
  const files: Array<ExtraSessionFile> = [];
  await mapPool(hashDirs, READ_CONCURRENCY, async (hashDir) => {
    const projectHashDir = joinPath(probe.os, tmpRoot, hashDir.name);
    const chatsDir = joinPath(probe.os, projectHashDir, "chats");
    for (const entry of await listOrEmpty(access, chatsDir)) {
      if (entry.type !== "file" || isSensitiveGeminiEntry(entry.name)) continue;
      const sessionId = geminiSessionIdFromFileName(entry.name);
      if (sessionId === null) continue;
      files.push({
        tool: "gemini",
        sessionId,
        path: joinPath(probe.os, chatsDir, entry.name),
        size: entry.size,
        mtime: entry.mtime,
        projectHashDir,
      });
    }
  });
  files.sort((a, b) => (b.mtime ?? "").localeCompare(a.mtime ?? ""));
  return files.slice(0, MAX_EXTRA_FILES_PER_TOOL);
}

async function peekAntigravityViaAccess(
  access: ComputerAccess,
  file: ExtraSessionFile,
): Promise<SessionPeek> {
  const head = await access.read({
    path: file.path,
    offset: 0,
    maxBytes: ANTIGRAVITY_PEEK_HEAD_BYTES,
  });
  if (head.eof || file.size <= ANTIGRAVITY_PEEK_HEAD_BYTES) {
    return { head: head.data.toString("utf8"), tail: null, headCut: false };
  }
  const offset = Math.max(ANTIGRAVITY_PEEK_HEAD_BYTES, file.size - ANTIGRAVITY_PEEK_TAIL_BYTES);
  const tail = await access.read({
    path: file.path,
    offset,
    maxBytes: ANTIGRAVITY_PEEK_TAIL_BYTES,
  });
  return { head: head.data.toString("utf8"), tail: tail.data.toString("utf8"), headCut: true };
}

async function scanExtraCliTools(
  access: ComputerAccess,
  probe: ComputerProbe,
): Promise<{
  readonly antigravity: ReadonlyArray<ExtraScannedChat>;
  readonly gemini: ReadonlyArray<ExtraScannedChat>;
}> {
  const [agFiles, geminiFiles] = await Promise.all([
    listAntigravityFiles(access, probe),
    listGeminiFiles(access, probe),
  ]);

  const antigravityById = new Map<string, ExtraScannedChat>();
  await mapPool(agFiles, READ_CONCURRENCY, async (file) => {
    try {
      const peek = await peekAntigravityViaAccess(access, file);
      const parsed = peekAntigravityTranscript(peek);
      if (parsed.kind !== "chat") return;
      const excerpts = extractAntigravityExcerpts(peek);
      const lastActiveAt = parsed.lastActiveAt ?? isoDate(file.mtime) ?? parsed.startedAt;
      if (lastActiveAt === null) return;
      const title = parsed.title ?? `Antigravity chat, ${lastActiveAt.slice(0, 10)}`;
      antigravityById.set(file.sessionId, {
        tool: "antigravity",
        sessionId: file.sessionId,
        path: file.path,
        title,
        titled: parsed.title !== null,
        cwd: parsed.cwd,
        firstUserMessage: excerpts.firstUserMessage,
        lastAssistantMessage: excerpts.lastAssistantMessage,
        startedAt: parsed.startedAt ?? lastActiveAt,
        lastActiveAt,
        fingerprint: `${file.size}:${file.mtime ?? ""}`,
      });
    } catch (cause) {
      if (!isFileFailure(cause) && !(cause instanceof Error && !("kind" in cause))) throw cause;
    }
  });

  // Also check antigravity-cli/history.jsonl if present
  const historyPath = joinPath(probe.os, probe.roots.antigravityRoot, "history.jsonl");
  const historyStat = await access.stat(historyPath).catch((cause: unknown) => {
    if (isFileFailure(cause)) return null;
    throw cause;
  });
  if (
    historyStat !== null &&
    historyStat.exists &&
    historyStat.kind === "file" &&
    historyStat.size > 0
  ) {
    try {
      const offset = Math.max(0, historyStat.size - ANTIGRAVITY_HISTORY_TAIL_BYTES);
      const read = await access.read({
        path: historyPath,
        offset,
        maxBytes: ANTIGRAVITY_HISTORY_TAIL_BYTES,
      });
      let text = read.data.toString("utf8");
      if (offset > 0) {
        const nl = text.indexOf("\n");
        text = nl >= 0 ? text.slice(nl + 1) : "";
      }
      for (const entry of parseAntigravityHistoryTail(text)) {
        if (antigravityById.has(entry.sessionId)) continue;
        antigravityById.set(entry.sessionId, {
          tool: "antigravity",
          sessionId: entry.sessionId,
          path: historyPath,
          title: entry.title,
          titled: !entry.title.startsWith("Antigravity chat, "),
          cwd: entry.cwd,
          firstUserMessage: entry.title,
          lastAssistantMessage: null,
          startedAt: entry.startedAt,
          lastActiveAt: entry.lastActiveAt,
          fingerprint: `${historyStat.size}:${historyStat.mtime ?? ""}`,
        });
      }
    } catch (cause) {
      if (!isFileFailure(cause) && !(cause instanceof Error && !("kind" in cause))) throw cause;
    }
  }

  const projectRootCache = new Map<string, Promise<string | null>>();
  const readProjectRoot = (projectHashDir: string): Promise<string | null> => {
    const cached = projectRootCache.get(projectHashDir);
    if (cached) return cached;
    const rootFile = joinPath(probe.os, projectHashDir, ".project_root");
    const promise = access
      .read({ path: rootFile, offset: 0, maxBytes: GEMINI_PROJECT_ROOT_MAX_BYTES })
      .then((ans) => parseGeminiProjectRootText(ans.data.toString("utf8")))
      .catch((cause: unknown) => {
        if (isFileFailure(cause) || (cause instanceof Error && !("kind" in cause))) return null;
        throw cause;
      });
    projectRootCache.set(projectHashDir, promise);
    return promise;
  };

  const geminiById = new Map<string, ExtraScannedChat>();
  await mapPool(geminiFiles, READ_CONCURRENCY, async (file) => {
    try {
      if (file.size === 0 || file.size > GEMINI_SESSION_MAX_READ_BYTES) return;
      const read = await access.read({
        path: file.path,
        offset: 0,
        maxBytes: GEMINI_SESSION_MAX_READ_BYTES,
      });
      const rawText = read.data.toString("utf8");
      const parsed = read.eof
        ? parseGeminiSessionJson(rawText, { fallbackSessionId: file.sessionId })
        : null;
      let sessionId = file.sessionId;
      let title: string | null = null;
      let cwd: string | null = null;
      let firstUserMessage: string | null = null;
      let lastAssistantMessage: string | null = null;
      let startedAt: string | null = null;
      let lastActiveAt: string | null = null;

      if (parsed !== null) {
        if (parsed.kind !== "chat") return;
        sessionId = parsed.sessionId;
        title = parsed.title;
        cwd = parsed.cwd;
        firstUserMessage = parsed.firstUserMessage;
        lastAssistantMessage = parsed.lastAssistantMessage;
        startedAt = parsed.startedAt;
        lastActiveAt = parsed.lastActiveAt;
      } else {
        const peeked = peekGeminiSession({ head: rawText, tail: null, headCut: true });
        if (peeked.kind !== "chat") return;
        title = peeked.title;
        cwd = peeked.cwd;
        startedAt = peeked.startedAt;
        lastActiveAt = peeked.lastActiveAt;
      }

      const resolvedLastActive = lastActiveAt ?? isoDate(file.mtime) ?? startedAt;
      if (resolvedLastActive === null) return;
      if (cwd === null && file.projectHashDir) {
        cwd = await readProjectRoot(file.projectHashDir);
      }

      const existing = geminiById.get(sessionId);
      if (!existing || resolvedLastActive > existing.lastActiveAt) {
        geminiById.set(sessionId, {
          tool: "gemini",
          sessionId,
          path: file.path,
          title: title ?? `Gemini CLI chat, ${resolvedLastActive.slice(0, 10)}`,
          titled: title !== null,
          cwd,
          firstUserMessage,
          lastAssistantMessage,
          startedAt: startedAt ?? resolvedLastActive,
          lastActiveAt: resolvedLastActive,
          fingerprint: `${file.size}:${file.mtime ?? ""}`,
        });
      }
    } catch (cause) {
      if (!isFileFailure(cause) && !(cause instanceof Error && !("kind" in cause))) throw cause;
    }
  });

  const newestFirst = (chats: ReadonlyArray<ExtraScannedChat>) =>
    chats.toSorted((left, right) => right.lastActiveAt.localeCompare(left.lastActiveAt));

  return {
    antigravity: newestFirst([...antigravityById.values()]),
    gemini: newestFirst([...geminiById.values()]),
  };
}

export async function scanComputer(options: ScanOptions): Promise<ScanResult> {
  const { access, known, onProgress } = options;
  const probe = await probeComputer(access);
  const [claudeFiles, codexFiles, codexNames] = await Promise.all([
    listClaudeFiles(access, probe),
    listCodexFiles(access, probe),
    readCodexIndex(access, probe),
  ]);
  const openCode = await scanOpenCode(access, probe);
  const extra = options.includeExtraTools === true ? await scanExtraCliTools(access, probe) : null;
  const files = [...claudeFiles, ...codexFiles];
  const alsoFound = await foundApps(access, probe);

  const found: Record<"claude" | "codex", Array<ScannedChat>> = { claude: [], codex: [] };
  let unreadable = 0;
  let unknownFormat = openCode.unknownFormat;
  let done = 0;
  const total = files.length;
  onProgress(0, total);
  await mapPool(files, READ_CONCURRENCY, async (file) => {
    try {
      const fingerprint = `${file.size}:${file.mtime ?? ""}`;
      const held = known({ tool: file.tool, sessionId: file.sessionId, fingerprint });
      if (held !== null) {
        found[file.tool].push(held);
        return;
      }
      let result: PeekResult;
      try {
        const peek = await peekFile(access, file);
        result = file.tool === "claude" ? peekClaudeSession(peek) : peekCodexSession(peek);
      } catch (cause) {
        if (isFileFailure(cause) || (cause instanceof Error && !("kind" in cause))) {
          unreadable += 1;
          return;
        }
        throw cause;
      }
      if (result.kind === "broken") unreadable += 1;
      else if (result.kind === "unknown-format") unknownFormat += 1;
      else if (result.kind === "chat") {
        const chat = toScannedChat(file, result, fingerprint, codexNames);
        if (chat === null) unknownFormat += 1;
        else found[file.tool].push(chat);
      }
    } finally {
      done += 1;
      onProgress(done, total);
    }
  });

  const newestFirst = (chats: ReadonlyArray<ScannedChat>) =>
    chats.toSorted((left, right) => right.lastActiveAt.localeCompare(left.lastActiveAt));
  return {
    tools: [
      {
        tool: "claude",
        chats: newestFirst(found.claude),
        available: true,
        unavailableReason: null,
      },
      {
        tool: "codex",
        chats: newestFirst(found.codex),
        available: true,
        unavailableReason: null,
      },
      { ...openCode.scan, chats: newestFirst(openCode.scan.chats) },
    ],
    ...(extra !== null
      ? {
          extraTools: [
            {
              tool: "antigravity" as const,
              chats: extra.antigravity,
              available: true,
              unavailableReason: null,
            },
            {
              tool: "gemini" as const,
              chats: extra.gemini,
              available: true,
              unavailableReason: null,
            },
          ],
        }
      : {}),
    alsoFound,
    skipped: { unreadable, unknownFormat },
  };
}

/**
 * Scans all 4 local CLI providers (`claude`, `codex`, `antigravity`, `gemini`)
 * strictly read-only, returning bounded sessions with `firstUserMessage`,
 * `lastAssistantMessage`, and `fileMtimeMs` for Handover Inventory.
 */
export async function scanAllCliSessions(
  options: ScanAllCliSessionsOptions,
): Promise<ReadonlyArray<ScannedCliSession>> {
  const cutoffMs = options.maxDays > 0 ? options.nowMs - options.maxDays * 86_400_000 : 0;
  const maxPerProvider = Math.max(1, options.maxPerProvider);

  const scanClaudeAndCodex = async (): Promise<Array<ScannedCliSession>> => {
    const probe = await probeComputer(options.access);
    const [claudeFiles, codexFiles, codexNames] = await Promise.all([
      listClaudeFiles(options.access, probe),
      listCodexFiles(options.access, probe),
      readCodexIndex(options.access, probe),
    ]);

    const selectRecent = (list: ReadonlyArray<SessionFile>): ReadonlyArray<SessionFile> =>
      list
        .filter((file) => {
          if (cutoffMs <= 0 || !file.mtime) return true;
          const ms = Date.parse(file.mtime);
          return !Number.isFinite(ms) || ms >= cutoffMs;
        })
        .toSorted((a, b) => (b.mtime ?? "").localeCompare(a.mtime ?? ""))
        .slice(0, maxPerProvider * 2);

    const selected = [...selectRecent(claudeFiles), ...selectRecent(codexFiles)];
    const byProvider: Record<"claude" | "codex", Array<ScannedCliSession>> = {
      claude: [],
      codex: [],
    };

    await mapPool(selected, READ_CONCURRENCY, async (file) => {
      try {
        const peek = await peekFile(options.access, file);
        const result = file.tool === "claude" ? peekClaudeSession(peek) : peekCodexSession(peek);
        if (result.kind !== "chat") return;
        const excerpts =
          file.tool === "claude" ? extractClaudeExcerpts(peek) : extractCodexExcerpts(peek);
        const lastActiveAt = result.lastActiveAt ?? isoDate(file.mtime) ?? result.startedAt;
        if (lastActiveAt === null) return;
        const lastActiveMs = Date.parse(lastActiveAt);
        if (cutoffMs > 0 && Number.isFinite(lastActiveMs) && lastActiveMs < cutoffMs) return;
        const title =
          (file.tool === "codex" ? codexNames.get(file.sessionId) : null) ??
          result.title ??
          fallbackTitle(file.tool, lastActiveAt);
        const fileMtimeMs = file.mtime ? Date.parse(file.mtime) : Number.NaN;
        byProvider[file.tool].push({
          provider: file.tool,
          sessionId: file.sessionId,
          path: file.path,
          title,
          cwd: result.cwd,
          firstUserMessage: excerpts.firstUserMessage,
          lastAssistantMessage: excerpts.lastAssistantMessage,
          startedAt: result.startedAt ?? lastActiveAt,
          lastActiveAt,
          fileMtimeMs: Number.isFinite(fileMtimeMs) ? fileMtimeMs : null,
        });
      } catch {
        // Skip broken/unreadable session file
      }
    });

    const newestFirst = (items: ReadonlyArray<ScannedCliSession>) =>
      items
        .toSorted((a, b) => b.lastActiveAt.localeCompare(a.lastActiveAt))
        .slice(0, maxPerProvider);

    return [...newestFirst(byProvider.claude), ...newestFirst(byProvider.codex)];
  };

  const scanAntigravity = async (): Promise<Array<ScannedCliSession>> => {
    const res = await scanAntigravitySessionsLocal({
      homeDir: options.homeDir,
      env: options.env,
      maxDays: options.maxDays,
      nowMs: options.nowMs,
      ...(options.redactor !== undefined ? { redactor: options.redactor } : {}),
      ...(options.skipAntigravitySqlite !== undefined
        ? { skipSqlite: options.skipAntigravitySqlite }
        : {}),
    });
    const out: Array<ScannedCliSession> = [];
    for (const s of res.sessions.slice(0, maxPerProvider)) {
      const lastActiveMs = Date.parse(s.lastActiveAt);
      if (cutoffMs > 0 && Number.isFinite(lastActiveMs) && lastActiveMs < cutoffMs) continue;
      out.push({
        provider: "antigravity",
        sessionId: s.sessionId,
        path: "",
        title: s.title,
        cwd: s.cwd,
        firstUserMessage: s.firstUserMessage ?? null,
        lastAssistantMessage: s.lastAssistantMessage ?? null,
        startedAt: s.startedAt,
        lastActiveAt: s.lastActiveAt,
        fileMtimeMs: s.fileMtimeMs ?? null,
      });
    }
    return out;
  };

  const scanGemini = async (): Promise<Array<ScannedCliSession>> => {
    const res = await scanGeminiSessionsLocal({
      homeDir: options.homeDir,
      env: options.env,
      maxDays: options.maxDays,
      maxSessions: maxPerProvider,
      nowMs: options.nowMs,
      ...(options.redactor !== undefined ? { redactor: options.redactor } : {}),
    });
    const out: Array<ScannedCliSession> = [];
    for (const s of res.sessions.slice(0, maxPerProvider)) {
      const lastActiveMs = Date.parse(s.lastActiveAt);
      if (cutoffMs > 0 && Number.isFinite(lastActiveMs) && lastActiveMs < cutoffMs) continue;
      out.push({
        provider: "gemini",
        sessionId: s.sessionId,
        path: s.path,
        title: s.title,
        cwd: s.cwd,
        firstUserMessage: s.firstUserMessage,
        lastAssistantMessage: s.lastAssistantMessage,
        startedAt: s.startedAt,
        lastActiveAt: s.lastActiveAt,
        fileMtimeMs: s.fileMtimeMs,
      });
    }
    return out;
  };

  const [claudeCodex, antigravity, gemini] = await Promise.all([
    scanClaudeAndCodex().catch(() => [] as Array<ScannedCliSession>),
    scanAntigravity().catch(() => [] as Array<ScannedCliSession>),
    scanGemini().catch(() => [] as Array<ScannedCliSession>),
  ]);

  return [...claudeCodex, ...antigravity, ...gemini];
}
