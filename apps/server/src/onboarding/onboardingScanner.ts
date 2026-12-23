/**
 * Lightweight, metadata-only local environment scanner for Uno Work 2.0
 * Canonical Onboarding (`POST /api/manager/onboarding/scan`).
 *
 * Phase A — CLI History Metadata Extractor (<= 10s, concurrency 8, read-only):
 *   - Claude Code (`${CLAUDE_CONFIG_DIR:-~/.claude}/projects/<dir>/<uuid>.jsonl`)
 *   - Codex / ChatGPT (`${CODEX_HOME:-~/.codex}/session_index.jsonl` + `sessions/YYYY/MM/DD/rollout-*.jsonl[.zst]`)
 *   - Antigravity / Gemini (`~/.gemini/antigravity-cli/{brain,conversation_summaries.db,history.jsonl}`)
 *
 * Phase B — Selective Top-Level Project Scanner (<= 10s, guided by Phase A):
 *   - Union of top 15 active cwds from Phase A (normalized to canonical git root,
 *     collapsing worktrees) + direct git-repo children of `SCAN_ROOTS`.
 *   - Strictly NEVER opens `.env`, `.env.*`, `*.pem`, `*.key`, credentials,
 *     `servers*.csv`, symlinks, or source files.
 *   - Applies local `secretRedactor` before returning bounded metadata (<= 64 KB)
 *     plus transparent `scan_audit` ("What was read").
 *
 * @module onboarding/onboardingScanner
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";
import * as zlib from "node:zlib";

import { SCAN_ROOTS } from "../myComputer/bringWork.ts";
import {
  scanAntigravitySessionsLocal,
  type AntigravityLocalScanOptions,
} from "../myComputer/import/antigravitySessions.ts";
import {
  assertChatFilePath,
  claudeSessionId,
  codexSessionId,
  isZstdPath,
  resolveChatRoots,
} from "../myComputer/import/chatPaths.ts";
import { extractClaudeExcerpts, peekClaudeSession } from "../myComputer/import/claudeSessions.ts";
import {
  extractCodexExcerpts,
  parseCodexIndex,
  peekCodexSession,
} from "../myComputer/import/codexSessions.ts";
import { isoDate, type SessionPeek } from "../myComputer/import/sessionText.ts";
import { isAutoSyncableFolderPath } from "../projectSync/projectSyncCore.ts";
import {
  createSecretRedactor,
  isSensitiveFileName,
  sanitizeGitRemote,
  type SecretRedactor,
} from "./secretRedactor.ts";

const execFileAsync = promisify(execFile);

export type OnboardingProvider = "claude" | "codex" | "antigravity";
export type OnboardingEnvironmentKind = "mac" | "cloud_vm" | "vps";

export interface OnboardingProviderUsage {
  readonly provider: OnboardingProvider;
  readonly sessions_30d: number;
  readonly sessions_scanned: number;
  readonly last_active_at: string | null;
}

export interface OnboardingRecentSession {
  readonly provider: OnboardingProvider;
  readonly title: string;
  readonly cwd: string | null;
  readonly last_active_at: string;
}

export interface OnboardingRecentCommit {
  readonly date: string;
  readonly subject: string;
}

export interface OnboardingScannedProject {
  readonly slug: string;
  readonly name: string;
  readonly path: string;
  readonly auto_sync_eligible: boolean;
  readonly session_count_30d: number;
  /** Chats of the last two weeks: what setup says about a project ("28 chats in 2 weeks"). */
  readonly session_count_14d?: number;
  /** The newest chats by title, secrets taken out: shows the person what a bot is offered for. */
  readonly recent_titles?: readonly string[];
  readonly git_remote: string | null;
  readonly stack_hints: readonly string[];
  readonly recent_commits: readonly OnboardingRecentCommit[];
  readonly readme_excerpt: string | null;
}

export interface OnboardingScanAudit {
  readonly roots_checked: readonly string[];
  readonly session_files_peeked: number;
  readonly project_dirs_inspected: number;
  readonly sensitive_files_skipped: number;
  readonly secrets_redacted_count: number;
  readonly payload_bytes: number;
}

export interface OnboardingScanManifestV1 {
  readonly schema_version: 1;
  readonly environment_id: string;
  readonly environment_label: string;
  readonly environment_kind: OnboardingEnvironmentKind;
  readonly scanned_at: string;
  readonly duration_ms: number;
  readonly provider_usage: readonly OnboardingProviderUsage[];
  readonly recent_sessions: readonly OnboardingRecentSession[];
  readonly projects: readonly OnboardingScannedProject[];
  readonly scan_audit: OnboardingScanAudit;
}

export interface OnboardingScanOptions {
  readonly environmentId: string;
  readonly environmentLabel: string;
  readonly environmentKind: OnboardingEnvironmentKind;
  readonly includeCliHistory?: boolean;
  readonly includeProjects?: boolean;
  readonly homeDir?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly nowMs?: number;
  readonly timeoutMs?: number;
  readonly skipSqlite?: boolean;
}

const ONBOARDING_PEEK_HEAD_BYTES = 16 * 1024;
const ONBOARDING_PEEK_TAIL_BYTES = 8 * 1024;
const ZSTD_HEAD_BYTES = 64 * 1024;
const CODEX_INDEX_MAX_BYTES = 2 * 1024 * 1024;
/**
 * Enough for a busy month: setup says these counts out loud, and a cap of 80
 * turned 93 chats into 80 (23.12). Only the start and end of a file are read,
 * newest first, and the scan's deadline still ends it.
 */
const MAX_CLAUDE_FILES = 400;
const MAX_CODEX_FILES = 400;
const MAX_SESSION_AGE_DAYS = 60;
const RECENT_WINDOW_DAYS = 30;
const FRESH_WINDOW_DAYS = 14;
const MAX_PROJECT_TITLES = 3;
const MAX_PROJECT_TITLE_CHARS = 80;
/** The title the scan gives a chat that has none. */
const UNTITLED_CHAT = /^(?:Claude Code|Codex|Antigravity) chat, \d{4}-\d{2}-\d{2}$/;
const MAX_RECENT_SESSIONS = 40;
const MAX_ACTIVE_CWDS = 15;
const MAX_PROJECTS = 20;
const MAX_COMMITS_PER_PROJECT = 8;
const MAX_TITLE_CHARS = 160;
const MAX_COMMIT_SUBJECT_CHARS = 100;
const MAX_README_CHARS = 800;
const MAX_README_READ_BYTES = 2048;
const MAX_PROJECT_JSON_BYTES = 2048;
const MAX_MANIFEST_BYTES = 64 * 1024;
const READ_CONCURRENCY = 8;
const GIT_CMD_TIMEOUT_MS = 2_500;
const DEFAULT_SCAN_TIMEOUT_MS = 22_000;

const BLOCKED_HOME_TOP_DIRS: ReadonlySet<string> = new Set([
  "downloads",
  "library",
  "desktop",
  "movies",
  "music",
  "pictures",
  "public",
  "applications",
]);

const BLOCKED_SYSTEM_PREFIXES: ReadonlyArray<string> = [
  "/tmp",
  "/private/tmp",
  "/var",
  "/private/var",
  "/etc",
  "/usr",
  "/bin",
  "/sbin",
  "/system",
  "/library",
  "/applications",
  "/proc",
  "/sys",
  "/dev",
];

const WORKTREE_SEGMENT_RE =
  /(?:^|[\\/])(?:wt|worktrees|\.worktrees)(?:[\\/]|$)|--unowork-worktrees|--t3-scratch/i;

const README_CANDIDATES: ReadonlyArray<string> = [
  "README.md",
  "readme.md",
  "Readme.md",
  "AGENTS.md",
  "CLAUDE.md",
];

const STACK_HINT_MAP: ReadonlyArray<readonly [RegExp, string]> = [
  [/^package\.json$/i, "node"],
  [/^tsconfig\.json$/i, "typescript"],
  [/^bun\.lockb?$|^bunfig\.toml$/i, "bun"],
  [/^go\.mod$/i, "go"],
  [/^Cargo\.toml$/i, "rust"],
  [/^pyproject\.toml$|^requirements\.txt$|^setup\.py$/i, "python"],
  [/^Dockerfile(?:\..+)?$|^docker-compose\.ya?ml$|^compose\.ya?ml$/i, "docker"],
  [/^svelte\.config\./i, "svelte"],
  [/^next\.config\./i, "nextjs"],
  [/^vite\.config\./i, "vite"],
  [/^Gemfile$/i, "ruby"],
  [/^Package\.swift$/i, "swift"],
  [/^pom\.xml$|^build\.gradle(?:\.kts)?$/i, "java"],
  [/^Makefile$/i, "make"],
  [/^wrangler\.(?:toml|jsonc?)$/i, "cloudflare"],
];

/**
 * One local CLI session as Phase A saw it. `firstUserMessage` is the person's
 * raw first prompt (clamped, NOT redacted): it never enters the scan manifest
 * and callers must redact it before it leaves the process.
 */
export interface OnboardingSessionSignal {
  readonly provider: OnboardingProvider;
  readonly sessionId: string;
  readonly title: string;
  readonly cwd: string | null;
  readonly lastActiveAt: string;
  readonly firstUserMessage: string | null;
}

type RawSessionSignal = OnboardingSessionSignal;

/** Raw first prompts are kept short in memory; consumers clamp further. */
const MAX_FIRST_MESSAGE_CHARS = 1_000;

function clampFirstMessage(text: string | null): string | null {
  if (!text) return null;
  const trimmed = text.trim();
  if (!trimmed) return null;
  return trimmed.length <= MAX_FIRST_MESSAGE_CHARS
    ? trimmed
    : trimmed.slice(0, MAX_FIRST_MESSAGE_CHARS);
}

interface CandidateSessionFile {
  readonly provider: "claude" | "codex";
  readonly sessionId: string;
  readonly filePath: string;
  readonly size: number;
  readonly mtimeMs: number;
}

function clampString(value: string, maxChars: number): string {
  const normalized = value.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, maxChars - 3).trimEnd()}...`;
}

function toTildePath(absPath: string | null, homeDir: string): string | null {
  if (!absPath) return null;
  const resolvedHome = path.resolve(homeDir);
  const resolved = path.resolve(absPath);
  if (resolved === resolvedHome) return "~";
  if (resolved.startsWith(`${resolvedHome}${path.sep}`)) {
    return `~/${resolved.slice(resolvedHome.length + 1).replace(/\\/g, "/")}`;
  }
  return absPath;
}

/** A letter outside the Latin script: the slug below can't carry it. */
const NON_LATIN_LETTER_RE = /[^\P{L}\p{Script=Latin}]/u;

/**
 * One slug per project name on every computer. A name whose letters don't fit
 * a slug (Cyrillic, Chinese, …) gets a short hash of itself: without it every
 * such project was `project`, and two different ones on two computers became
 * one. Latin names keep the slug the person's bots already have.
 */
export function slugifyProjectName(name: string): string {
  // macOS hands folder names decomposed, Linux composed: one name, one slug.
  const clean = name.normalize("NFC").trim().toLowerCase();
  const slug = clean
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  if (slug && !NON_LATIN_LETTER_RE.test(clean)) return slug;
  const hash = createHash("sha256").update(clean).digest("hex").slice(0, 8);
  return `${slug.slice(0, 55).replace(/-+$/, "") || "project"}-${hash}`;
}

/**
 * Checks whether a directory is safe for onboarding project inspection.
 * Reuses `isAutoSyncableFolderPath` and additionally excludes `~/Desktop`,
 * `~/Documents` itself (while allowing `~/Documents/GitHub/<repo>`), `/tmp`,
 * `/private/tmp`, `/var`, and worktree/scratch paths.
 */
export function isSafeOnboardingProjectDir(dirPath: string, homeDir: string): boolean {
  if (!dirPath) return false;
  const resolved = path.resolve(dirPath);
  const home = path.resolve(homeDir);
  if (resolved === home || path.dirname(resolved) === resolved) return false;

  const rel = path.relative(home, resolved);
  const insideHome = rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
  if (insideHome) {
    const segments = rel.split(path.sep).filter(Boolean);
    const top = (segments[0] ?? "").toLowerCase();
    if (!top || top.startsWith(".")) return false;
    // Block OS bulk trees like ~/Downloads/**, ~/Library/**, ~/Desktop/**
    if (BLOCKED_HOME_TOP_DIRS.has(top)) return false;
    // Block ~/Documents itself and arbitrary folders inside ~/Documents, except ~/Documents/GitHub/<repo>
    if (top === "documents") {
      if (segments.length < 3 || (segments[1] ?? "").toLowerCase() !== "github") {
        return false;
      }
    }
    // Block top-level container roots like ~/projects, ~/code, ~/Developer themselves
    if (segments.length === 1 && SCAN_ROOTS.some((r) => r.toLowerCase() === top)) {
      return false;
    }
  } else {
    const lower = resolved.toLowerCase();
    if (
      BLOCKED_SYSTEM_PREFIXES.some((prefix) => lower === prefix || lower.startsWith(`${prefix}/`))
    ) {
      return false;
    }
  }

  if (WORKTREE_SEGMENT_RE.test(resolved)) return false;
  return isAutoSyncableFolderPath(resolved, home);
}

async function runPool<T>(
  items: ReadonlyArray<T>,
  limit: number,
  deadlineMs: number,
  work: (item: T) => Promise<void>,
): Promise<void> {
  let index = 0;
  const worker = async () => {
    while (index < items.length) {
      if (Date.now() >= deadlineMs) return;
      const item = items[index++]!;
      await work(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

function decompressZstdHead(data: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    if (typeof zlib.createZstdDecompress !== "function") {
      reject(new Error("zstd unsupported"));
      return;
    }
    const stream = zlib.createZstdDecompress();
    const chunks: Array<Buffer> = [];
    let total = 0;
    const finish = () => {
      stream.destroy();
      if (total === 0) reject(new Error("empty zstd"));
      else resolve(Buffer.concat(chunks));
    };
    stream.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
      total += chunk.length;
      if (total >= ONBOARDING_PEEK_HEAD_BYTES) finish();
    });
    stream.on("error", finish);
    stream.on("end", finish);
    stream.end(data);
  });
}

async function peekLocalChatFile(file: CandidateSessionFile): Promise<SessionPeek | null> {
  assertChatFilePath(file.filePath);
  let handle: fsp.FileHandle | null = null;
  try {
    const lstat = await fsp.lstat(file.filePath);
    if (lstat.isSymbolicLink() || !lstat.isFile() || lstat.size === 0) return null;
    handle = await fsp.open(file.filePath, "r");

    if (isZstdPath(file.filePath)) {
      const readLen = Math.min(lstat.size, ZSTD_HEAD_BYTES);
      const rawBuf = Buffer.alloc(readLen);
      const { bytesRead } = await handle.read(rawBuf, 0, readLen, 0);
      const head = (await decompressZstdHead(rawBuf.subarray(0, bytesRead))).subarray(
        0,
        ONBOARDING_PEEK_HEAD_BYTES,
      );
      return {
        head: head.toString("utf8"),
        tail: null,
        headCut: head.length >= ONBOARDING_PEEK_HEAD_BYTES,
      };
    }

    const headLen = Math.min(lstat.size, ONBOARDING_PEEK_HEAD_BYTES);
    const headBuf = Buffer.alloc(headLen);
    const headRead = await handle.read(headBuf, 0, headLen, 0);
    const headStr = headBuf.subarray(0, headRead.bytesRead).toString("utf8");
    if (lstat.size <= ONBOARDING_PEEK_HEAD_BYTES) {
      return { head: headStr, tail: null, headCut: false };
    }
    const tailOffset = Math.max(
      ONBOARDING_PEEK_HEAD_BYTES,
      lstat.size - ONBOARDING_PEEK_TAIL_BYTES,
    );
    const tailLen = Math.min(ONBOARDING_PEEK_TAIL_BYTES, lstat.size - tailOffset);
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

async function scanClaudeLocal(input: {
  readonly projectsRoot: string;
  readonly cutoffMs: number;
  readonly deadlineMs: number;
  readonly redactor: SecretRedactor;
}): Promise<{
  readonly sessions: ReadonlyArray<RawSessionSignal>;
  readonly filesPeeked: number;
  readonly sensitiveSkipped: number;
  readonly rootChecked: string | null;
}> {
  let rootChecked: string | null = null;
  let sensitiveSkipped = 0;
  let filesPeeked = 0;

  // Count sensitive sibling files under claude config dir without reading them
  const claudeConfigDir = path.dirname(input.projectsRoot);
  try {
    const cfgStat = await fsp.lstat(claudeConfigDir);
    if (!cfgStat.isSymbolicLink() && cfgStat.isDirectory()) {
      for (const entry of await fsp.readdir(claudeConfigDir, { withFileTypes: true })) {
        if (
          isSensitiveFileName(entry.name) ||
          /^settings.*\.json$/i.test(entry.name) ||
          /^\.credentials\.json$/i.test(entry.name)
        ) {
          sensitiveSkipped += 1;
        }
      }
    }
  } catch {
    // Missing ~/.claude is fine
  }

  let projectDirs: ReadonlyArray<import("node:fs").Dirent>;
  try {
    const stat = await fsp.lstat(input.projectsRoot);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      return { sessions: [], filesPeeked: 0, sensitiveSkipped, rootChecked: null };
    }
    rootChecked = input.projectsRoot;
    projectDirs = await fsp.readdir(input.projectsRoot, { withFileTypes: true });
  } catch {
    return { sessions: [], filesPeeked: 0, sensitiveSkipped, rootChecked: null };
  }

  const candidates: Array<CandidateSessionFile> = [];
  for (const dir of projectDirs) {
    if (Date.now() >= input.deadlineMs) break;
    if (!dir.isDirectory() || dir.isSymbolicLink()) continue;
    const subPath = path.join(input.projectsRoot, dir.name);
    let entries: ReadonlyArray<import("node:fs").Dirent>;
    try {
      entries = await fsp.readdir(subPath, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (isSensitiveFileName(entry.name) || /^settings.*\.json$/i.test(entry.name)) {
        sensitiveSkipped += 1;
        continue;
      }
      if (!entry.isFile() || entry.isSymbolicLink()) continue;
      const sessionId = claudeSessionId(entry.name);
      if (!sessionId) continue;
      const filePath = path.join(subPath, entry.name);
      try {
        const st = await fsp.lstat(filePath);
        if (st.isSymbolicLink() || !st.isFile()) continue;
        if (st.mtimeMs < input.cutoffMs) continue;
        candidates.push({
          provider: "claude",
          sessionId,
          filePath,
          size: st.size,
          mtimeMs: st.mtimeMs,
        });
      } catch {
        // Ignore racing file deletion
      }
    }
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const selected = candidates.slice(0, MAX_CLAUDE_FILES);
  const sessions: Array<RawSessionSignal> = [];

  await runPool(selected, READ_CONCURRENCY, input.deadlineMs, async (file) => {
    const peek = await peekLocalChatFile(file);
    if (!peek) return;
    filesPeeked += 1;
    const parsed = peekClaudeSession(peek);
    if (parsed.kind !== "chat") return;
    const lastActiveAt = parsed.lastActiveAt ?? new Date(file.mtimeMs).toISOString();
    const rawTitle = parsed.title ?? `Claude Code chat, ${lastActiveAt.slice(0, 10)}`;
    sessions.push({
      provider: "claude",
      sessionId: file.sessionId,
      title: clampString(input.redactor.redact(rawTitle), MAX_TITLE_CHARS),
      cwd: parsed.cwd,
      lastActiveAt,
      firstUserMessage: clampFirstMessage(extractClaudeExcerpts(peek).firstUserMessage),
    });
  });

  return { sessions, filesPeeked, sensitiveSkipped, rootChecked };
}

async function scanCodexLocal(input: {
  readonly sessionsRoot: string;
  readonly indexPath: string;
  readonly cutoffMs: number;
  readonly deadlineMs: number;
  readonly redactor: SecretRedactor;
}): Promise<{
  readonly sessions: ReadonlyArray<RawSessionSignal>;
  readonly filesPeeked: number;
  readonly sensitiveSkipped: number;
  readonly rootChecked: string | null;
}> {
  let rootChecked: string | null = null;
  let sensitiveSkipped = 0;
  let filesPeeked = 0;

  const codexHome = path.dirname(input.sessionsRoot);
  try {
    const homeStat = await fsp.lstat(codexHome);
    if (!homeStat.isSymbolicLink() && homeStat.isDirectory()) {
      for (const entry of await fsp.readdir(codexHome, { withFileTypes: true })) {
        if (
          isSensitiveFileName(entry.name) ||
          /^config\.toml$/i.test(entry.name) ||
          /^state_.*\.sqlite/i.test(entry.name) ||
          /^thread_history_.*\.sqlite/i.test(entry.name)
        ) {
          sensitiveSkipped += 1;
        }
      }
    }
  } catch {
    // Missing ~/.codex is fine
  }

  // Read optional fast session_index.jsonl (max 2 MB)
  let indexNames: ReadonlyMap<string, string> = new Map();
  try {
    assertChatFilePath(input.indexPath);
    const st = await fsp.lstat(input.indexPath);
    if (!st.isSymbolicLink() && st.isFile() && st.size > 0) {
      const handle = await fsp.open(input.indexPath, "r");
      try {
        const len = Math.min(st.size, CODEX_INDEX_MAX_BYTES);
        const buf = Buffer.alloc(len);
        const { bytesRead } = await handle.read(buf, 0, len, 0);
        indexNames = parseCodexIndex(buf.subarray(0, bytesRead).toString("utf8"));
        filesPeeked += 1;
      } finally {
        await handle.close().catch(() => undefined);
      }
    }
  } catch {
    // Missing index is fine
  }

  const listDigitDirs = async (base: string, digits: number): Promise<Array<string>> => {
    try {
      const st = await fsp.lstat(base);
      if (st.isSymbolicLink() || !st.isDirectory()) return [];
      const entries = await fsp.readdir(base, { withFileTypes: true });
      return entries
        .filter(
          (e) =>
            e.isDirectory() &&
            !e.isSymbolicLink() &&
            e.name.length === digits &&
            /^\d+$/.test(e.name),
        )
        .map((e) => path.join(base, e.name))
        .toSorted()
        .toReversed();
    } catch {
      return [];
    }
  };

  try {
    const st = await fsp.lstat(input.sessionsRoot);
    if (st.isSymbolicLink() || !st.isDirectory()) {
      return { sessions: [], filesPeeked, sensitiveSkipped, rootChecked: null };
    }
    rootChecked = input.sessionsRoot;
  } catch {
    return { sessions: [], filesPeeked, sensitiveSkipped, rootChecked: null };
  }

  const newestById = new Map<string, CandidateSessionFile>();
  const years = await listDigitDirs(input.sessionsRoot, 4);
  for (const yearDir of years) {
    if (Date.now() >= input.deadlineMs) break;
    const months = await listDigitDirs(yearDir, 2);
    for (const monthDir of months) {
      if (Date.now() >= input.deadlineMs) break;
      const days = await listDigitDirs(monthDir, 2);
      for (const dayDir of days) {
        if (Date.now() >= input.deadlineMs) break;
        let entries: ReadonlyArray<import("node:fs").Dirent>;
        try {
          entries = await fsp.readdir(dayDir, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const entry of entries) {
          if (isSensitiveFileName(entry.name)) {
            sensitiveSkipped += 1;
            continue;
          }
          if (!entry.isFile() || entry.isSymbolicLink()) continue;
          const sessionId = codexSessionId(entry.name);
          if (!sessionId) continue;
          const filePath = path.join(dayDir, entry.name);
          try {
            const st = await fsp.lstat(filePath);
            if (st.isSymbolicLink() || !st.isFile() || st.mtimeMs < input.cutoffMs) continue;
            const prev = newestById.get(sessionId);
            if (!prev || st.mtimeMs > prev.mtimeMs) {
              newestById.set(sessionId, {
                provider: "codex",
                sessionId,
                filePath,
                size: st.size,
                mtimeMs: st.mtimeMs,
              });
            }
          } catch {
            // Ignore race
          }
        }
      }
    }
  }

  const candidates = [...newestById.values()]
    .toSorted((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, MAX_CODEX_FILES);
  const sessions: Array<RawSessionSignal> = [];

  await runPool(candidates, READ_CONCURRENCY, input.deadlineMs, async (file) => {
    const peek = await peekLocalChatFile(file);
    if (!peek) return;
    filesPeeked += 1;
    const parsed = peekCodexSession(peek);
    if (parsed.kind !== "chat") return;
    const lastActiveAt = parsed.lastActiveAt ?? new Date(file.mtimeMs).toISOString();
    const rawTitle =
      indexNames.get(file.sessionId) ?? parsed.title ?? `Codex chat, ${lastActiveAt.slice(0, 10)}`;
    sessions.push({
      provider: "codex",
      sessionId: file.sessionId,
      title: clampString(input.redactor.redact(rawTitle), MAX_TITLE_CHARS),
      cwd: parsed.cwd,
      lastActiveAt,
      firstUserMessage: clampFirstMessage(extractCodexExcerpts(peek).firstUserMessage),
    });
  });

  return { sessions, filesPeeked, sensitiveSkipped, rootChecked };
}

async function runGitSafe(cwd: string, args: ReadonlyArray<string>): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync("git", ["-C", cwd, ...args], {
      timeout: GIT_CMD_TIMEOUT_MS,
      maxBuffer: 256 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
    const trimmed = stdout.trim();
    return trimmed.length > 0 ? trimmed : null;
  } catch {
    return null;
  }
}

/**
 * Resolves any active `cwd` (including subdirectories or git worktrees) to its
 * canonical git repo root, or returns the original dir if it is a safe non-git dir.
 */
async function resolveCanonicalProjectRoot(dirPath: string): Promise<{
  readonly root: string;
  readonly isGit: boolean;
}> {
  const resolved = path.resolve(dirPath);
  // First check --git-common-dir so git worktrees collapse onto their main repository root
  const commonDir = await runGitSafe(resolved, [
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  ]);
  if (commonDir) {
    const base = path.basename(commonDir);
    if (base === ".git") {
      return { root: path.dirname(commonDir), isGit: true };
    }
  }
  const topLevel = await runGitSafe(resolved, ["rev-parse", "--show-toplevel"]);
  if (topLevel) {
    return { root: path.resolve(topLevel), isGit: true };
  }
  return { root: resolved, isGit: false };
}

async function inspectProjectDir(input: {
  readonly dirPath: string;
  readonly homeDir: string;
  readonly sessionCount30d: number;
  readonly sessionCount14d: number;
  readonly recentTitles: readonly string[];
  readonly isGit: boolean;
  readonly redactor: SecretRedactor;
}): Promise<{
  readonly project: OnboardingScannedProject;
  readonly sensitiveSkipped: number;
} | null> {
  let sensitiveSkipped = 0;
  let entries: ReadonlyArray<import("node:fs").Dirent>;
  try {
    const st = await fsp.lstat(input.dirPath);
    if (st.isSymbolicLink() || !st.isDirectory()) return null;
    entries = await fsp.readdir(input.dirPath, { withFileTypes: true });
  } catch {
    return null;
  }

  const stackSet = new Set<string>();
  let readmeCandidate: string | null = null;
  const entryNames = new Set<string>();

  for (const entry of entries) {
    if (isSensitiveFileName(entry.name)) {
      sensitiveSkipped += 1;
      continue;
    }
    entryNames.add(entry.name);
    for (const [pattern, hint] of STACK_HINT_MAP) {
      if (pattern.test(entry.name)) {
        stackSet.add(hint);
      }
    }
  }

  for (const candidate of README_CANDIDATES) {
    if (entryNames.has(candidate)) {
      const full = path.join(input.dirPath, candidate);
      try {
        const st = await fsp.lstat(full);
        if (!st.isSymbolicLink() && st.isFile()) {
          readmeCandidate = full;
          break;
        }
      } catch {
        // Skip unreadable candidate
      }
    }
  }

  let readmeExcerpt: string | null = null;
  if (readmeCandidate) {
    let handle: fsp.FileHandle | null = null;
    try {
      handle = await fsp.open(readmeCandidate, "r");
      const buf = Buffer.alloc(MAX_README_READ_BYTES);
      const { bytesRead } = await handle.read(buf, 0, MAX_README_READ_BYTES, 0);
      const raw = buf.subarray(0, bytesRead).toString("utf8");
      const scrubbed = input.redactor.redact(raw).replace(/\s+/g, " ").trim();
      if (scrubbed.length > 0) {
        readmeExcerpt =
          scrubbed.length <= MAX_README_CHARS
            ? scrubbed
            : `${scrubbed.slice(0, MAX_README_CHARS - 3).trimEnd()}...`;
      }
    } catch {
      readmeExcerpt = null;
    } finally {
      if (handle) await handle.close().catch(() => undefined);
    }
  }

  let gitRemote: string | null = null;
  const recentCommits: Array<OnboardingRecentCommit> = [];
  const hasGit = input.isGit || entryNames.has(".git");
  if (hasGit) {
    const [remoteRaw, logRaw] = await Promise.all([
      runGitSafe(input.dirPath, ["config", "--get", "remote.origin.url"]),
      runGitSafe(input.dirPath, [
        "log",
        `-n`,
        String(MAX_COMMITS_PER_PROJECT),
        "--format=%aI%x09%s",
      ]),
    ]);
    gitRemote = sanitizeGitRemote(remoteRaw);
    if (logRaw) {
      for (const line of logRaw.split(/\r?\n/)) {
        const tab = line.indexOf("\t");
        if (tab <= 0) continue;
        const date = isoDate(line.slice(0, tab).trim());
        const subjectRaw = line.slice(tab + 1).trim();
        if (!date || !subjectRaw) continue;
        recentCommits.push({
          date,
          subject: clampString(input.redactor.redact(subjectRaw), MAX_COMMIT_SUBJECT_CHARS),
        });
      }
    }
  }

  const name = path.basename(input.dirPath);
  let project: OnboardingScannedProject = {
    slug: slugifyProjectName(name),
    name,
    path: input.dirPath,
    auto_sync_eligible: isAutoSyncableFolderPath(input.dirPath, input.homeDir),
    session_count_30d: input.sessionCount30d,
    session_count_14d: input.sessionCount14d,
    ...(input.recentTitles.length > 0 ? { recent_titles: input.recentTitles } : {}),
    git_remote: gitRemote,
    stack_hints: [...stackSet].toSorted(),
    recent_commits: recentCommits,
    readme_excerpt: readmeExcerpt,
  };

  // Enforce <= 2 KB JSON cap per project
  if (Buffer.byteLength(JSON.stringify(project), "utf8") > MAX_PROJECT_JSON_BYTES) {
    project = {
      ...project,
      readme_excerpt: project.readme_excerpt ? clampString(project.readme_excerpt, 320) : null,
      recent_commits: project.recent_commits.slice(0, 5),
    };
  }
  if (Buffer.byteLength(JSON.stringify(project), "utf8") > MAX_PROJECT_JSON_BYTES) {
    project = {
      ...project,
      readme_excerpt: null,
      recent_commits: project.recent_commits.slice(0, 3),
    };
  }

  return { project, sensitiveSkipped };
}

function fitManifestWithinBudget(manifest: OnboardingScanManifestV1): OnboardingScanManifestV1 {
  const withByteCount = (m: OnboardingScanManifestV1): OnboardingScanManifestV1 => {
    const pass1 = Buffer.byteLength(JSON.stringify(m), "utf8");
    const updated1: OnboardingScanManifestV1 = {
      ...m,
      scan_audit: { ...m.scan_audit, payload_bytes: pass1 },
    };
    const pass2 = Buffer.byteLength(JSON.stringify(updated1), "utf8");
    return {
      ...updated1,
      scan_audit: { ...updated1.scan_audit, payload_bytes: pass2 },
    };
  };

  let current = withByteCount(manifest);
  if (current.scan_audit.payload_bytes <= MAX_MANIFEST_BYTES) return current;

  // Step 1: trim readme excerpts first
  current = withByteCount({
    ...current,
    projects: current.projects.map((p) => ({
      ...p,
      readme_excerpt: p.readme_excerpt ? clampString(p.readme_excerpt, 240) : null,
    })),
  });
  if (current.scan_audit.payload_bytes <= MAX_MANIFEST_BYTES) return current;

  // Step 2: drop readme excerpts and trim recent_sessions progressively
  let sessionLimit = Math.min(current.recent_sessions.length, 25);
  current = withByteCount({
    ...current,
    projects: current.projects.map((p) => ({
      ...p,
      readme_excerpt: null,
      recent_commits: p.recent_commits.slice(0, 4),
    })),
    recent_sessions: current.recent_sessions.slice(0, sessionLimit),
  });

  while (current.scan_audit.payload_bytes > MAX_MANIFEST_BYTES && sessionLimit > 5) {
    sessionLimit = Math.max(5, sessionLimit - 5);
    current = withByteCount({
      ...current,
      recent_sessions: current.recent_sessions.slice(0, sessionLimit),
    });
  }
  return current;
}

export interface CliSessionSignals {
  readonly sessions: ReadonlyArray<OnboardingSessionSignal>;
  /** Absolute roots that existed and were looked at. */
  readonly rootsChecked: ReadonlyArray<string>;
  readonly filesPeeked: number;
  readonly sensitiveSkipped: number;
}

/**
 * Phase A on its own: peeks recent Claude Code, Codex and Antigravity sessions
 * (60 days, newest first, bounded counts) without following symlinks. Shared by
 * the onboarding scan and the setup scan (`setupScanner.ts`).
 */
export async function collectCliSessionSignals(input: {
  readonly homeDir: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly nowMs: number;
  readonly deadlineMs: number;
  readonly redactor: SecretRedactor;
  readonly skipSqlite?: boolean;
}): Promise<CliSessionSignals> {
  const { homeDir, env, redactor } = input;
  const cutoff60dMs = input.nowMs - MAX_SESSION_AGE_DAYS * 86_400_000;
  const chatRoots = resolveChatRoots({
    os: process.platform === "win32" ? "windows" : "posix",
    home: homeDir,
    env: {
      claudeConfigDir: env["CLAUDE_CONFIG_DIR"]?.trim() || null,
      codexHome: env["CODEX_HOME"]?.trim() || null,
      xdgDataHome: env["XDG_DATA_HOME"]?.trim() || null,
      hasSqlite3: false,
      hasOpenCode: false,
    },
  });

  const agOpts: AntigravityLocalScanOptions = {
    homeDir,
    env,
    maxDays: MAX_SESSION_AGE_DAYS,
    nowMs: input.nowMs,
    ...(input.skipSqlite ? { skipSqlite: true } : {}),
  };

  const [claudeRes, codexRes, agRes] = await Promise.all([
    scanClaudeLocal({
      projectsRoot: chatRoots.claudeProjects,
      cutoffMs: cutoff60dMs,
      deadlineMs: input.deadlineMs,
      redactor,
    }),
    scanCodexLocal({
      sessionsRoot: chatRoots.codexSessions,
      indexPath: chatRoots.codexIndex,
      cutoffMs: cutoff60dMs,
      deadlineMs: input.deadlineMs,
      redactor,
    }),
    scanAntigravitySessionsLocal(agOpts),
  ]);

  const rootsChecked: Array<string> = [];
  if (claudeRes.rootChecked) rootsChecked.push(claudeRes.rootChecked);
  if (codexRes.rootChecked) rootsChecked.push(codexRes.rootChecked);
  for (const r of agRes.rootsChecked) rootsChecked.push(r);

  const sessions: Array<OnboardingSessionSignal> = [...claudeRes.sessions, ...codexRes.sessions];
  for (const s of agRes.sessions) {
    sessions.push({
      provider: "antigravity",
      sessionId: s.sessionId,
      title: clampString(redactor.redact(s.title), MAX_TITLE_CHARS),
      cwd: s.cwd,
      lastActiveAt: s.lastActiveAt,
      firstUserMessage: null,
    });
  }

  return {
    sessions,
    rootsChecked,
    filesPeeked: claudeRes.filesPeeked + codexRes.filesPeeked + agRes.filesPeeked,
    sensitiveSkipped:
      claudeRes.sensitiveSkipped + codexRes.sensitiveSkipped + agRes.sensitiveFilesSkipped,
  };
}

export interface OnboardingProjectCandidate {
  /** Canonical absolute project root (git root, worktrees collapsed). */
  readonly dirPath: string;
  readonly sessionCount30d: number;
  readonly sessionCount14d: number;
  /** Titles of its newest chats, already redacted. */
  readonly recentTitles: readonly string[];
  readonly isGit: boolean;
}

/** What the chats of one project say: how many lately and what they were about. */
function projectActivity(
  sessions: ReadonlyArray<OnboardingSessionSignal>,
  nowMs: number,
): Pick<OnboardingProjectCandidate, "sessionCount14d" | "recentTitles"> {
  const freshMs = nowMs - FRESH_WINDOW_DAYS * 86_400_000;
  const titles = new Map<string, string>();
  for (const s of sessions.toSorted((a, b) => b.lastActiveAt.localeCompare(a.lastActiveAt))) {
    if (titles.size >= MAX_PROJECT_TITLES) break;
    // A chat without a title of its own says nothing about the work; one that had a key in it isn't for a card.
    if (UNTITLED_CHAT.test(s.title) || s.title.includes("[redacted]")) continue;
    const title = clampString(s.title.replaceAll(/\s+/g, " ").trim(), MAX_PROJECT_TITLE_CHARS);
    if (title && !titles.has(title.toLowerCase())) titles.set(title.toLowerCase(), title);
  }
  return {
    sessionCount14d: sessions.filter((s) => Date.parse(s.lastActiveAt) >= freshMs).length,
    recentTitles: [...titles.values()],
  };
}

/**
 * Phase B discovery on its own: the top active session cwds collapsed onto
 * their canonical git roots, plus direct git-repo children of `SCAN_ROOTS`,
 * filtered by `isSafeOnboardingProjectDir` and ordered by 30-day activity.
 */
export async function discoverOnboardingProjectCandidates(input: {
  readonly sessions: ReadonlyArray<OnboardingSessionSignal>;
  readonly homeDir: string;
  readonly nowMs: number;
  readonly deadlineMs: number;
  readonly limit?: number;
}): Promise<{
  readonly candidates: ReadonlyArray<OnboardingProjectCandidate>;
  /** Absolute `SCAN_ROOTS` entries that existed and were listed. */
  readonly rootsChecked: ReadonlyArray<string>;
}> {
  const { homeDir, deadlineMs } = input;
  const cutoff30dMs = input.nowMs - RECENT_WINDOW_DAYS * 86_400_000;
  const limit = Math.max(1, input.limit ?? MAX_PROJECTS);
  const rootsChecked: Array<string> = [];

  // Active cwds with 30-day counts from Phase A
  const rawCwdCounts = new Map<string, number>();
  const chatsByCwd = new Map<string, Array<OnboardingSessionSignal>>();
  for (const s of input.sessions) {
    if (!s.cwd) continue;
    const ts = Date.parse(s.lastActiveAt);
    const weight = Number.isFinite(ts) && ts >= cutoff30dMs ? 1 : 0;
    const rawCwd = path.resolve(s.cwd);
    const resolvedCwd = await fsp.realpath(rawCwd).catch(() => rawCwd);
    rawCwdCounts.set(resolvedCwd, (rawCwdCounts.get(resolvedCwd) ?? 0) + weight);
    if (weight > 0) {
      const chats = chatsByCwd.get(resolvedCwd);
      if (chats) chats.push(s);
      else chatsByCwd.set(resolvedCwd, [s]);
    }
  }

  const candidateMap = new Map<
    string,
    { sessionCount30d: number; isGit: boolean; chats: ReadonlyArray<OnboardingSessionSignal> }
  >();

  // 1. Top 15 active cwds from Phase A (collapsing subdirs & git worktrees to canonical root)
  const rankedCwds = [...rawCwdCounts.entries()]
    .toSorted((a, b) => b[1] - a[1])
    .slice(0, MAX_ACTIVE_CWDS);

  for (const [cwdPath, count30d] of rankedCwds) {
    if (Date.now() >= deadlineMs) break;
    try {
      const st = await fsp.lstat(cwdPath);
      if (st.isSymbolicLink() || !st.isDirectory()) continue;
    } catch {
      continue;
    }
    const resolved = await resolveCanonicalProjectRoot(cwdPath);
    const canonical = await fsp.realpath(resolved.root).catch(() => resolved.root);
    if (!isSafeOnboardingProjectDir(canonical, homeDir)) continue;
    const prev = candidateMap.get(canonical);
    candidateMap.set(canonical, {
      sessionCount30d: (prev?.sessionCount30d ?? 0) + count30d,
      isGit: (prev?.isGit ?? false) || resolved.isGit,
      chats: [...(prev?.chats ?? []), ...(chatsByCwd.get(cwdPath) ?? [])],
    });
  }

  // 2. Direct git-repo children of SCAN_ROOTS (deduped by realpath for macOS case-insensitivity)
  const seenRootRealpaths = new Set<string>();
  for (const relRoot of SCAN_ROOTS) {
    if (Date.now() >= deadlineMs) break;
    const absRoot = path.join(homeDir, relRoot);
    let rootReal: string;
    try {
      const st = await fsp.lstat(absRoot);
      if (st.isSymbolicLink() || !st.isDirectory()) continue;
      rootReal = await fsp.realpath(absRoot);
    } catch {
      continue;
    }
    if (seenRootRealpaths.has(rootReal)) continue;
    seenRootRealpaths.add(rootReal);
    rootsChecked.push(absRoot);

    let children: ReadonlyArray<import("node:fs").Dirent>;
    try {
      children = await fsp.readdir(absRoot, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const child of children) {
      if (!child.isDirectory() || child.isSymbolicLink() || child.name.startsWith(".")) continue;
      const childPath = path.join(absRoot, child.name);
      const gitPath = path.join(childPath, ".git");
      let isGitRepo = false;
      try {
        await fsp.lstat(gitPath);
        isGitRepo = true;
      } catch {
        isGitRepo = false;
      }
      if (!isGitRepo) continue;
      const canonical = await fsp.realpath(childPath).catch(() => childPath);
      if (!isSafeOnboardingProjectDir(canonical, homeDir)) continue;
      if (!candidateMap.has(canonical)) {
        candidateMap.set(canonical, { sessionCount30d: 0, isGit: true, chats: [] });
      }
    }
  }

  // Also include remaining session counts for any discovered repo whose subdirs/worktrees matched
  for (const [cwdPath, count30d] of rawCwdCounts.entries()) {
    if (count30d <= 0) continue;
    for (const [repoRoot, meta] of candidateMap.entries()) {
      if (cwdPath === repoRoot || cwdPath.startsWith(`${repoRoot}${path.sep}`)) {
        if (!rankedCwds.some(([r]) => r === cwdPath)) {
          meta.sessionCount30d += count30d;
          meta.chats = [...meta.chats, ...(chatsByCwd.get(cwdPath) ?? [])];
        }
        break;
      }
    }
  }

  const candidates = [...candidateMap.entries()]
    .toSorted((a, b) => {
      if (b[1].sessionCount30d !== a[1].sessionCount30d) {
        return b[1].sessionCount30d - a[1].sessionCount30d;
      }
      return a[0].localeCompare(b[0]);
    })
    .slice(0, limit)
    .map(([dirPath, meta]) => ({
      dirPath,
      sessionCount30d: meta.sessionCount30d,
      ...projectActivity(meta.chats, input.nowMs),
      isGit: meta.isGit,
    }));

  return { candidates, rootsChecked };
}

/**
 * Runs the bounded, consent-gated, metadata-only onboarding scan on this machine.
 */
export async function runOnboardingScan(
  options: OnboardingScanOptions,
): Promise<OnboardingScanManifestV1> {
  const startedMs = Date.now();
  const nowMs = options.nowMs ?? startedMs;
  const totalBudgetMs = Math.max(2_000, options.timeoutMs ?? DEFAULT_SCAN_TIMEOUT_MS);
  const phaseADeadline = startedMs + Math.floor(totalBudgetMs * 0.5);
  const phaseBDeadline = startedMs + totalBudgetMs;

  const rawHomeDir = path.resolve(options.homeDir ?? os.homedir());
  const homeDir = await fsp.realpath(rawHomeDir).catch(() => rawHomeDir);
  const env = options.env ?? process.env;
  const includeCliHistory = options.includeCliHistory !== false;
  const includeProjects = options.includeProjects !== false;
  const redactor = createSecretRedactor();

  const rootsChecked = new Set<string>();
  let sessionFilesPeeked = 0;
  let projectDirsInspected = 0;
  let sensitiveFilesSkipped = 0;

  const cutoff30dMs = nowMs - RECENT_WINDOW_DAYS * 86_400_000;

  const allSessions: Array<RawSessionSignal> = [];
  const providerCounts: Record<
    OnboardingProvider,
    { sessions30d: number; scanned: number; lastActiveAt: string | null }
  > = {
    claude: { sessions30d: 0, scanned: 0, lastActiveAt: null },
    codex: { sessions30d: 0, scanned: 0, lastActiveAt: null },
    antigravity: { sessions30d: 0, scanned: 0, lastActiveAt: null },
  };

  // ── Phase A: CLI History Metadata Extractor ────────────────────────────
  if (includeCliHistory) {
    const signals = await collectCliSessionSignals({
      homeDir,
      env,
      nowMs,
      deadlineMs: phaseADeadline,
      redactor,
      ...(options.skipSqlite ? { skipSqlite: true } : {}),
    });

    for (const r of signals.rootsChecked) {
      rootsChecked.add(toTildePath(r, homeDir) ?? r);
    }
    sessionFilesPeeked += signals.filesPeeked;
    sensitiveFilesSkipped += signals.sensitiveSkipped;
    for (const s of signals.sessions) allSessions.push(s);

    for (const s of allSessions) {
      const bucket = providerCounts[s.provider];
      bucket.scanned += 1;
      const ts = Date.parse(s.lastActiveAt);
      if (Number.isFinite(ts) && ts >= cutoff30dMs) {
        bucket.sessions30d += 1;
      }
      if (!bucket.lastActiveAt || s.lastActiveAt > bucket.lastActiveAt) {
        bucket.lastActiveAt = s.lastActiveAt;
      }
    }
  }

  // Deduplicate and rank recent sessions (top 40)
  const sortedSessions = allSessions.toSorted((a, b) =>
    b.lastActiveAt.localeCompare(a.lastActiveAt),
  );
  const seenRecentKeys = new Set<string>();
  const recentSessions: Array<OnboardingRecentSession> = [];
  for (const s of sortedSessions) {
    if (recentSessions.length >= MAX_RECENT_SESSIONS) break;
    const dedupeKey = `${s.provider}:${s.title.toLowerCase()}:${s.cwd ?? ""}`;
    if (seenRecentKeys.has(dedupeKey)) continue;
    seenRecentKeys.add(dedupeKey);
    recentSessions.push({
      provider: s.provider,
      title: s.title,
      cwd: toTildePath(
        s.cwd ? await fsp.realpath(path.resolve(s.cwd)).catch(() => path.resolve(s.cwd!)) : null,
        homeDir,
      ),
      last_active_at: s.lastActiveAt,
    });
  }

  // ── Phase B: Selective Top-Level Project Scanner ───────────────────────
  const projects: Array<OnboardingScannedProject> = [];
  if (includeProjects && Date.now() < phaseBDeadline) {
    const discovery = await discoverOnboardingProjectCandidates({
      sessions: allSessions,
      homeDir,
      nowMs,
      deadlineMs: phaseBDeadline,
    });
    for (const r of discovery.rootsChecked) {
      rootsChecked.add(toTildePath(r, homeDir) ?? r);
    }

    const inspected: Array<OnboardingScannedProject> = [];
    await runPool(discovery.candidates, READ_CONCURRENCY, phaseBDeadline, async (candidate) => {
      const res = await inspectProjectDir({
        dirPath: candidate.dirPath,
        homeDir,
        sessionCount30d: candidate.sessionCount30d,
        sessionCount14d: candidate.sessionCount14d,
        recentTitles: candidate.recentTitles,
        isGit: candidate.isGit,
        redactor,
      });
      if (!res) return;
      projectDirsInspected += 1;
      sensitiveFilesSkipped += res.sensitiveSkipped;
      inspected.push(res.project);
    });

    // Deduplicate slugs cleanly and sort by 30d session count desc, then latest commit desc
    inspected.sort((a, b) => {
      if (b.session_count_30d !== a.session_count_30d) {
        return b.session_count_30d - a.session_count_30d;
      }
      const aDate = a.recent_commits[0]?.date ?? "";
      const bDate = b.recent_commits[0]?.date ?? "";
      if (bDate !== aDate) return bDate.localeCompare(aDate);
      return a.name.localeCompare(b.name);
    });

    const usedSlugs = new Set<string>();
    for (const proj of inspected.slice(0, MAX_PROJECTS)) {
      let slug = proj.slug;
      let suffix = 2;
      while (usedSlugs.has(slug)) {
        slug = `${proj.slug}-${suffix++}`;
      }
      usedSlugs.add(slug);
      projects.push(slug === proj.slug ? proj : { ...proj, slug });
    }
  }

  const providerUsage: ReadonlyArray<OnboardingProviderUsage> = (
    ["claude", "codex", "antigravity"] as const
  ).map((provider) => ({
    provider,
    sessions_30d: providerCounts[provider].sessions30d,
    sessions_scanned: providerCounts[provider].scanned,
    last_active_at: providerCounts[provider].lastActiveAt,
  }));

  const rawManifest: OnboardingScanManifestV1 = {
    schema_version: 1,
    environment_id: options.environmentId,
    environment_label: options.environmentLabel,
    environment_kind: options.environmentKind,
    scanned_at: new Date(nowMs).toISOString(),
    duration_ms: Math.max(0, Date.now() - startedMs),
    provider_usage: providerUsage,
    recent_sessions: recentSessions,
    projects,
    scan_audit: {
      roots_checked: [...rootsChecked].toSorted(),
      session_files_peeked: sessionFilesPeeked,
      project_dirs_inspected: projectDirsInspected,
      sensitive_files_skipped: sensitiveFilesSkipped,
      secrets_redacted_count: redactor.count,
      payload_bytes: 0,
    },
  };

  return fitManifestWithinBudget(rawManifest);
}
