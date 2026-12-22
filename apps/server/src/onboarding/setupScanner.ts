/**
 * Setup scan for the Work 2.0 "magic" onboarding
 * (`POST /api/manager/onboarding/setup-scan`, owner session only).
 *
 * Reads how the person's coding agents are set up on this computer — sign-in
 * state, global and project rules, skills, MCP servers, agent memory,
 * permission habits and the language they write in — and returns it without a
 * single secret value:
 *
 * - Credential files (`.credentials.json`, `auth.json`, `oauth_creds.json`, …)
 *   are checked for existence only, never opened.
 * - Config files that can hold secrets (`~/.claude.json`, `settings.json`,
 *   `.mcp.json`, `config.toml`) are parsed in memory and only names, kinds and
 *   a few enum-like settings are kept: env/header/args VALUES never enter the
 *   payload — only `env_keys` / `header_keys`, the executable basename and the
 *   URL origin.
 * - Text excerpts (rules, skill bodies, memory, first messages) pass the local
 *   secret redactor before they leave the process.
 * - Nothing outside the home folder is read: symlinks are followed only when
 *   their target stays inside home, directory walks never follow them, and all
 *   output paths are `~/…`.
 * - Bounded everywhere: per-file read caps, item caps, a time budget and a
 *   200 KB payload budget (least recent excerpts are dropped first).
 *
 * Types mirror `apps/web2/src/uno2/onboarding/magic/setupScanTypes.ts` (web2
 * and server2 don't share code); keep them in sync.
 *
 * Cloud copy: cloud computers run apps/server, which serves this same route
 * for the onboarding's Step 4. Copied from
 * `apps/server2/src/onboarding/setupScanner.ts` (the Mac server); keep both
 * byte-for-byte in sync below this note.
 *
 * @module onboarding/setupScanner
 */
import type { Dirent, Stats } from "node:fs";
import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { parseJsonWithComments } from "../provider/acp/GeminiAcpSupport.ts";
import { parseSkillManifest } from "../skills/skillManifest.ts";
import { SCAN_ROOTS } from "../myComputer/bringWork.ts";
import {
  collectCliSessionSignals,
  discoverOnboardingProjectCandidates,
  type OnboardingSessionSignal,
} from "./onboardingScanner.ts";
import {
  createSecretRedactor,
  isSensitiveFileName,
  type SecretRedactor,
} from "./secretRedactor.ts";

// ── Contract (mirror of web2 setupScanTypes.ts) ─────────────────────────────

export const SETUP_SCAN_PATH = "/api/manager/onboarding/setup-scan";

export type SetupAgentId = "claude" | "codex" | "gemini" | "antigravity";

export interface SetupAgentState {
  readonly id: SetupAgentId;
  readonly installed: boolean;
  readonly signed_in: boolean;
  readonly sessions_30d: number;
  readonly last_active_at?: string | undefined;
}

export type SetupScope = "global" | "project" | "plugin";

export interface SetupRuleFile {
  readonly source: SetupAgentId;
  readonly scope: "global" | "project";
  readonly path: string;
  readonly project?: string | undefined;
  readonly bytes: number;
  readonly excerpt: string;
}

export interface SetupSkill {
  readonly source: SetupAgentId;
  readonly scope: SetupScope;
  readonly name: string;
  readonly description: string;
  readonly path: string;
  readonly body_excerpt: string;
  readonly files: number;
  readonly plugin?: string | undefined;
}

export type SetupKnownConnector =
  | "github"
  | "notion"
  | "linear"
  | "google-drive"
  | "gmail"
  | "google-calendar"
  | "slack"
  | "figma"
  | "sentry"
  | "postgres";

export interface SetupMcpServer {
  readonly source: SetupAgentId;
  readonly scope: "global" | "project";
  readonly project?: string | undefined;
  readonly name: string;
  readonly transport: "stdio" | "http" | "sse";
  readonly command?: string | undefined;
  readonly url_origin?: string | undefined;
  readonly env_keys: readonly string[];
  readonly header_keys: readonly string[];
  readonly known_connector?: SetupKnownConnector | undefined;
}

export interface SetupMemoryStore {
  readonly source: SetupAgentId;
  readonly scope: "global" | "project";
  readonly project?: string | undefined;
  readonly path: string;
  readonly entries: number;
  readonly excerpt: string;
}

export type ClaudeDefaultMode = "default" | "acceptEdits" | "bypassPermissions" | "plan";

export interface SetupPermissionHabits {
  readonly claude_default_mode?: ClaudeDefaultMode | undefined;
  readonly claude_skips_permission_prompt?: boolean | undefined;
  readonly codex_approval_policy?: string | undefined;
  readonly codex_sandbox_mode?: string | undefined;
}

export interface SetupLanguageHint {
  readonly code: string;
  readonly confidence: number;
  readonly sampled: number;
}

export interface SetupScanV1 {
  readonly schema_version: 1;
  readonly scanned_at: string;
  readonly duration_ms: number;
  readonly agents: readonly SetupAgentState[];
  readonly rules: readonly SetupRuleFile[];
  readonly skills: readonly SetupSkill[];
  readonly mcp_servers: readonly SetupMcpServer[];
  readonly memory: readonly SetupMemoryStore[];
  readonly permissions: SetupPermissionHabits;
  readonly language_hint?: SetupLanguageHint | undefined;
  readonly sample_messages: readonly string[];
  readonly audit: {
    readonly files_read: number;
    readonly sensitive_skipped: number;
    readonly secrets_redacted: number;
    readonly payload_bytes: number;
  };
}

export interface SetupScanOptions {
  readonly homeDir?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly nowMs?: number;
  /** Whole-scan time budget; reads stop starting once it is spent. */
  readonly timeoutMs?: number;
  /** Skip Antigravity's sqlite summaries (tests). */
  readonly skipSqlite?: boolean;
}

// ── Caps ────────────────────────────────────────────────────────────────────

export const SETUP_SCAN_MAX_PAYLOAD_BYTES = 200 * 1024;
const DEFAULT_TIMEOUT_MS = 12_000;
const MAX_PROJECTS = 15;
const RULE_EXCERPT_CHARS = 6_000;
const RULE_READ_BYTES = 16 * 1024;
const SKILL_BODY_CHARS = 4_000;
const SKILL_DESCRIPTION_CHARS = 400;
const SKILL_READ_BYTES = 16 * 1024;
const MAX_SKILLS = 120;
const MAX_SKILLS_PER_ROOT = 60;
const MAX_SKILL_FILES = 200;
const SKILL_FILES_MAX_DEPTH = 4;
const PLUGIN_WALK_MAX_DEPTH = 6;
const PLUGIN_WALK_MAX_DIRS = 400;
const MEMORY_EXCERPT_CHARS = 4_000;
const MEMORY_READ_BYTES = 8 * 1024;
const MAX_MEMORY_STORES = 40;
const MAX_MEMORY_FILES_LISTED = 300;
const MAX_MCP_SERVERS = 100;
const MAX_KEYS_PER_SERVER = 30;
const CONFIG_JSON_MAX_BYTES = 16 * 1024 * 1024;
const SMALL_CONFIG_MAX_BYTES = 1024 * 1024;
const MAX_SAMPLE_MESSAGES = 20;
const SAMPLE_MESSAGE_CHARS = 300;
const MAX_GEMINI_CHAT_FILES = 1_000;
const RECENT_WINDOW_MS = 30 * 86_400_000;
const NAME_CHARS = 120;

// ── Context & safe file access ─────────────────────────────────────────────

interface ScanContext {
  readonly homeDir: string;
  readonly deadlineMs: number;
  readonly redactor: SecretRedactor;
  filesRead: number;
  sensitiveSkipped: number;
}

function isInside(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/** `~/…` for a path inside home; null otherwise (such items are never emitted). */
function tildePath(ctx: ScanContext, absPath: string): string | null {
  const resolved = path.resolve(absPath);
  if (!isInside(ctx.homeDir, resolved)) return null;
  const rel = path.relative(ctx.homeDir, resolved).replace(/\\/g, "/");
  return rel ? `~/${rel}` : "~";
}

function timeLeft(ctx: ScanContext): boolean {
  return Date.now() < ctx.deadlineMs;
}

interface Resolved {
  readonly real: string;
  readonly stat: Stats;
}

/**
 * lstat + realpath that refuses anything whose real location is outside home.
 * A symlink is followed only when its target stays inside home.
 */
async function resolveInHome(ctx: ScanContext, absPath: string): Promise<Resolved | null> {
  if (!isInside(ctx.homeDir, path.resolve(absPath))) return null;
  try {
    const lst = await fsp.lstat(absPath);
    const real = await fsp.realpath(absPath);
    if (!isInside(ctx.homeDir, real)) return null;
    const stat = lst.isSymbolicLink() ? await fsp.stat(real) : lst;
    return { real, stat };
  } catch {
    return null;
  }
}

/** Directory entries (symlinks reported as such, never followed); [] when unreadable. */
function listDir(dir: string): Promise<Dirent[]> {
  return fsp.readdir(dir, { withFileTypes: true }).catch((): Dirent[] => []);
}

/** Existence only — for credential files whose content must never be read. */
async function credentialFileExists(ctx: ScanContext, absPath: string): Promise<boolean> {
  try {
    const st = await fsp.lstat(absPath);
    if (!st.isFile() && !st.isSymbolicLink()) return false;
    ctx.sensitiveSkipped += 1;
    return true;
  } catch {
    return false;
  }
}

async function dirExists(ctx: ScanContext, absPath: string): Promise<boolean> {
  const res = await resolveInHome(ctx, absPath);
  return res?.stat.isDirectory() ?? false;
}

/**
 * Reads at most `maxBytes` of a regular file inside home. Sensitive file names
 * (by link name or real name) are counted and never opened. When the read was
 * cut, the trailing partial line is dropped so a token is never half-kept.
 */
async function readTextCapped(
  ctx: ScanContext,
  absPath: string,
  maxBytes: number,
  /** Files of a project (someone else's repository): the real file must stay inside it. */
  confineTo?: string,
): Promise<{ readonly text: string; readonly bytes: number; readonly mtimeMs: number } | null> {
  if (isSensitiveFileName(path.basename(absPath))) {
    ctx.sensitiveSkipped += 1;
    return null;
  }
  const res = await resolveInHome(ctx, absPath);
  if (!res || !res.stat.isFile()) return null;
  if (confineTo !== undefined) {
    const realRoot = await fsp.realpath(confineTo).catch(() => null);
    if (!realRoot || !isInside(realRoot, res.real)) {
      ctx.sensitiveSkipped += 1;
      return null;
    }
  }
  if (isSensitiveFileName(path.basename(res.real))) {
    ctx.sensitiveSkipped += 1;
    return null;
  }
  let handle: fsp.FileHandle | null = null;
  try {
    handle = await fsp.open(res.real, "r");
    const len = Math.min(res.stat.size, maxBytes);
    const buf = Buffer.alloc(len);
    const { bytesRead } = await handle.read(buf, 0, len, 0);
    ctx.filesRead += 1;
    let text = buf.subarray(0, bytesRead).toString("utf8");
    if (res.stat.size > maxBytes) {
      const lastNewline = text.lastIndexOf("\n");
      text = lastNewline > 0 ? text.slice(0, lastNewline) : "";
    }
    return { text, bytes: res.stat.size, mtimeMs: res.stat.mtimeMs };
  } catch {
    return null;
  } finally {
    if (handle) await handle.close().catch(() => undefined);
  }
}

/** Parses a JSON(C) config in memory. The caller keeps only what it picks. */
async function readJsonConfig(
  ctx: ScanContext,
  absPath: string,
  maxBytes: number,
): Promise<Record<string, unknown> | null> {
  const res = await resolveInHome(ctx, absPath);
  if (!res || !res.stat.isFile() || res.stat.size > maxBytes) return null;
  const read = await readTextCapped(ctx, absPath, maxBytes);
  if (!read) return null;
  const parsed = parseJsonWithComments(read.text);
  return asRecord(parsed);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function redactClamp(ctx: ScanContext, text: string, maxChars: number): string {
  const redacted = ctx.redactor.redact(text);
  if (redacted.length <= maxChars) return redacted;
  return `${redacted.slice(0, maxChars - 1).trimEnd()}…`;
}

function redactLine(ctx: ScanContext, text: string, maxChars: number): string {
  return redactClamp(ctx, text.replace(/\s+/g, " ").trim(), maxChars);
}

// ── Agents ──────────────────────────────────────────────────────────────────

interface AgentHomes {
  readonly claudeDir: string;
  readonly claudeJson: string;
  readonly codexHome: string;
  readonly geminiDir: string;
  readonly antigravityDir: string;
}

function resolveAgentHomes(
  homeDir: string,
  env: Readonly<Record<string, string | undefined>>,
): AgentHomes {
  const pick = (raw: string | undefined, fallback: string): string => {
    const trimmed = raw?.trim();
    if (!trimmed) return fallback;
    const expanded =
      trimmed === "~"
        ? homeDir
        : trimmed.startsWith("~/")
          ? path.join(homeDir, trimmed.slice(2))
          : path.resolve(trimmed);
    // A config dir outside home is never read (and its paths could not be `~/…`).
    return isInside(homeDir, expanded) ? expanded : fallback;
  };
  const geminiDir = path.join(homeDir, ".gemini");
  return {
    claudeDir: pick(env["CLAUDE_CONFIG_DIR"], path.join(homeDir, ".claude")),
    claudeJson: path.join(homeDir, ".claude.json"),
    codexHome: pick(env["CODEX_HOME"], path.join(homeDir, ".codex")),
    geminiDir,
    antigravityDir: path.join(geminiDir, "antigravity-cli"),
  };
}

interface SessionStats {
  sessions30d: number;
  lastActiveAt: string | null;
}

function sessionStatsFor(
  signals: ReadonlyArray<OnboardingSessionSignal>,
  provider: OnboardingSessionSignal["provider"],
  nowMs: number,
): SessionStats {
  const stats: SessionStats = { sessions30d: 0, lastActiveAt: null };
  for (const s of signals) {
    if (s.provider !== provider) continue;
    const ts = Date.parse(s.lastActiveAt);
    if (Number.isFinite(ts) && ts >= nowMs - RECENT_WINDOW_MS) stats.sessions30d += 1;
    if (!stats.lastActiveAt || s.lastActiveAt > stats.lastActiveAt) {
      stats.lastActiveAt = s.lastActiveAt;
    }
  }
  return stats;
}

/** Gemini CLI chats: `~/.gemini/tmp/<hash>/chats/*.json`, counted by mtime only. */
async function geminiChatStats(
  ctx: ScanContext,
  geminiDir: string,
  nowMs: number,
): Promise<SessionStats> {
  const stats: SessionStats = { sessions30d: 0, lastActiveAt: null };
  const tmpDir = path.join(geminiDir, "tmp");
  if (!(await dirExists(ctx, tmpDir))) return stats;
  let checked = 0;
  let newest = 0;
  const projects = await listDir(tmpDir);
  for (const project of projects) {
    if (!timeLeft(ctx) || checked >= MAX_GEMINI_CHAT_FILES) break;
    if (!project.isDirectory()) continue;
    const chatsDir = path.join(tmpDir, project.name, "chats");
    const chats = await listDir(chatsDir);
    for (const chat of chats) {
      if (checked >= MAX_GEMINI_CHAT_FILES) break;
      if (!chat.isFile() || !chat.name.endsWith(".json")) continue;
      checked += 1;
      const st = await fsp.lstat(path.join(chatsDir, chat.name)).catch(() => null);
      if (!st) continue;
      if (st.mtimeMs >= nowMs - RECENT_WINDOW_MS) stats.sessions30d += 1;
      newest = Math.max(newest, st.mtimeMs);
    }
  }
  if (newest > 0) stats.lastActiveAt = new Date(newest).toISOString();
  return stats;
}

function agentState(
  id: SetupAgentId,
  installed: boolean,
  signedIn: boolean,
  stats: SessionStats,
): SetupAgentState {
  return {
    id,
    installed: installed || stats.sessions30d > 0,
    signed_in: signedIn,
    sessions_30d: stats.sessions30d,
    ...(stats.lastActiveAt ? { last_active_at: stats.lastActiveAt } : {}),
  };
}

// ── Rules ───────────────────────────────────────────────────────────────────

interface Timed<T> {
  readonly item: T;
  readonly mtimeMs: number;
}

async function readRuleFile(
  ctx: ScanContext,
  absPath: string,
  source: SetupAgentId,
  scope: "global" | "project",
  project: string | undefined,
): Promise<Timed<SetupRuleFile> | null> {
  const displayPath = tildePath(ctx, absPath);
  if (!displayPath) return null;
  const read = await readTextCapped(
    ctx,
    absPath,
    RULE_READ_BYTES,
    scope === "project" ? path.dirname(absPath) : undefined,
  );
  if (!read || read.text.trim().length === 0) return null;
  return {
    item: {
      source,
      scope,
      path: displayPath,
      ...(project ? { project } : {}),
      bytes: read.bytes,
      excerpt: redactClamp(ctx, read.text.trim(), RULE_EXCERPT_CHARS),
    },
    mtimeMs: read.mtimeMs,
  };
}

const PROJECT_RULE_FILES: ReadonlyArray<readonly [string, SetupAgentId]> = [
  ["CLAUDE.md", "claude"],
  ["AGENTS.md", "codex"],
  ["GEMINI.md", "gemini"],
];

// ── Skills ──────────────────────────────────────────────────────────────────

interface SkillRoot {
  readonly dir: string;
  readonly source: SetupAgentId;
  readonly scope: SetupScope;
  readonly plugin?: string;
  /** Project roots: the project folder every file read must stay inside. */
  readonly projectDir?: string;
}

function stripFrontmatter(text: string): string {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  if (!/^---\s*$/.test(lines[0] ?? "")) return text;
  const end = lines.findIndex((line, index) => index > 0 && /^(---|\.\.\.)\s*$/.test(line));
  return end < 0 ? "" : lines.slice(end + 1).join("\n");
}

/** Files under a skill folder (no symlinks followed), capped. */
async function countSkillFiles(dir: string): Promise<number> {
  let count = 0;
  const walk = async (current: string, depth: number): Promise<void> => {
    if (count >= MAX_SKILL_FILES || depth > SKILL_FILES_MAX_DEPTH) return;
    const entries = await listDir(current);
    for (const entry of entries) {
      if (count >= MAX_SKILL_FILES) return;
      if (entry.isSymbolicLink()) continue;
      if (entry.isFile()) count += 1;
      else if (entry.isDirectory() && !entry.name.startsWith(".")) {
        await walk(path.join(current, entry.name), depth + 1);
      }
    }
  };
  await walk(dir, 0);
  return count;
}

async function readSkillsInRoot(
  ctx: ScanContext,
  root: SkillRoot,
  seenSkillDirs: Set<string>,
  budget: { remaining: number },
): Promise<Array<Timed<SetupSkill>>> {
  const out: Array<Timed<SetupSkill>> = [];
  const resolvedRoot = await resolveInHome(ctx, root.dir);
  if (!resolvedRoot?.stat.isDirectory()) return out;
  const entries = await listDir(resolvedRoot.real);
  let inRoot = 0;
  for (const entry of entries.toSorted((a, b) => a.name.localeCompare(b.name))) {
    if (budget.remaining <= 0 || inRoot >= MAX_SKILLS_PER_ROOT || !timeLeft(ctx)) break;
    if (entry.name.startsWith(".")) continue;
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const folder = path.join(root.dir, entry.name);
    const resolvedFolder = await resolveInHome(ctx, folder);
    if (!resolvedFolder?.stat.isDirectory()) continue;
    if (seenSkillDirs.has(resolvedFolder.real)) continue;
    const skillFile = path.join(folder, "SKILL.md");
    const read = await readTextCapped(
      ctx,
      skillFile,
      SKILL_READ_BYTES,
      root.scope === "project" ? (root.projectDir ?? root.dir) : undefined,
    );
    if (!read) continue;
    const displayPath = tildePath(ctx, folder);
    if (!displayPath) continue;
    seenSkillDirs.add(resolvedFolder.real);
    inRoot += 1;
    budget.remaining -= 1;
    const manifest = parseSkillManifest(read.text);
    const body = stripFrontmatter(read.text).trim();
    out.push({
      item: {
        source: root.source,
        scope: root.scope,
        name: redactLine(ctx, manifest?.name ?? entry.name, NAME_CHARS),
        description: redactLine(ctx, manifest?.description ?? "", SKILL_DESCRIPTION_CHARS),
        path: displayPath,
        body_excerpt: redactClamp(ctx, body, SKILL_BODY_CHARS),
        files: await countSkillFiles(resolvedFolder.real),
        ...(root.plugin ? { plugin: root.plugin } : {}),
      },
      mtimeMs: read.mtimeMs,
    });
  }
  return out;
}

const VERSION_LIKE_DIR = /^(?:v?\d+(?:\.\d+)*(?:[-+][\w.]+)?|[0-9a-f]{7,64}|latest|current)$/i;

/** Plugin name for `<…>/<plugin>[/<version>]/skills`. */
function pluginNameFor(skillsDir: string): string {
  const parent = path.basename(path.dirname(skillsDir));
  if (!VERSION_LIKE_DIR.test(parent)) return parent;
  return path.basename(path.dirname(path.dirname(skillsDir)));
}

/**
 * Installed Claude Code plugins' `skills/` folders: `installed_plugins.json`
 * first (only plugins really installed); else a bounded walk of
 * `plugins/cache`. Never follows symlinks while walking.
 */
async function pluginSkillRootsFor(ctx: ScanContext, claudeDir: string): Promise<SkillRoot[]> {
  const pluginsDir = path.join(claudeDir, "plugins");
  if (!(await dirExists(ctx, pluginsDir))) return [];
  const roots: SkillRoot[] = [];
  const installedJson = await readJsonConfig(
    ctx,
    path.join(pluginsDir, "installed_plugins.json"),
    SMALL_CONFIG_MAX_BYTES,
  );
  const installed = asRecord(installedJson?.["plugins"]);
  if (installed) {
    for (const [id, installs] of Object.entries(installed)) {
      if (!Array.isArray(installs)) continue;
      const plugin = (id.split("@")[0] ?? id).slice(0, NAME_CHARS);
      for (const install of installs) {
        const installPath = asRecord(install)?.["installPath"];
        if (typeof installPath !== "string" || !installPath) continue;
        const skillsDir = path.join(path.resolve(installPath), "skills");
        if (!isInside(ctx.homeDir, skillsDir)) continue;
        roots.push({ dir: skillsDir, source: "claude", scope: "plugin", plugin });
      }
    }
    if (roots.length > 0) return roots;
  }

  const cacheDir = path.join(pluginsDir, "cache");
  let visited = 0;
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > PLUGIN_WALK_MAX_DEPTH || visited >= PLUGIN_WALK_MAX_DIRS || !timeLeft(ctx)) return;
    visited += 1;
    const entries = await listDir(dir);
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink() || entry.name.startsWith(".")) continue;
      if (entry.name === "node_modules") continue;
      const child = path.join(dir, entry.name);
      if (entry.name === "skills") {
        roots.push({ dir: child, source: "claude", scope: "plugin", plugin: pluginNameFor(child) });
        continue;
      }
      await walk(child, depth + 1);
    }
  };
  if (await dirExists(ctx, cacheDir)) await walk(cacheDir, 0);
  return roots;
}

// ── MCP servers ─────────────────────────────────────────────────────────────

const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const HEADER_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const EXECUTABLE_RE = /^[A-Za-z0-9][\w.+-]{0,39}$/;

const CONNECTOR_PATTERNS: ReadonlyArray<readonly [SetupKnownConnector, RegExp]> = [
  ["google-drive", /google[-_ ]?drive|\bgdrive\b|drive\.google/i],
  ["gmail", /gmail/i],
  ["google-calendar", /google[-_ ]?calendar|\bgcal\b|calendar/i],
  ["github", /github/i],
  ["notion", /notion/i],
  ["linear", /linear/i],
  ["slack", /slack/i],
  ["figma", /figma/i],
  ["sentry", /sentry/i],
  ["postgres", /postgres|\bpsql\b|\bpg\b/i],
];

function knownConnectorFor(haystack: string): SetupKnownConnector | undefined {
  for (const [connector, pattern] of CONNECTOR_PATTERNS) {
    if (pattern.test(haystack)) return connector;
  }
  return undefined;
}

/** `npx`, `uvx`, `node` — the first word's basename only, never args or paths. */
function executableBasename(command: unknown): string | undefined {
  if (typeof command !== "string") return undefined;
  const first = command.trim().split(/\s+/)[0] ?? "";
  const base = first.split(/[\\/]/).pop() ?? "";
  return EXECUTABLE_RE.test(base) ? base : undefined;
}

/** `https://mcp.linear.app` — origin only: no userinfo, path, query or fragment. */
function urlOrigin(url: unknown): string | undefined {
  if (typeof url !== "string" || !url.trim()) return undefined;
  try {
    const parsed = new URL(url.trim());
    if (!/^(?:https?|wss?):$/.test(parsed.protocol)) return undefined;
    return parsed.origin;
  } catch {
    return undefined;
  }
}

function keyNames(value: unknown, pattern: RegExp): string[] {
  const record = asRecord(value);
  if (!record) return [];
  return Object.keys(record)
    .filter((key) => pattern.test(key))
    .slice(0, MAX_KEYS_PER_SERVER);
}

/**
 * One MCP server entry → only its shape. Values of `env`, `headers` and
 * `args` are looked at for the connector guess (an enum) and then dropped.
 */
export function describeMcpServer(input: {
  readonly name: string;
  readonly raw: unknown;
  readonly source: SetupAgentId;
  readonly scope: "global" | "project";
  readonly project?: string | undefined;
  readonly redactor: SecretRedactor;
}): SetupMcpServer | null {
  const entry = asRecord(input.raw);
  if (!entry) return null;
  const typeRaw = entry["type"];
  const transportRaw = entry["transport"];
  const type = typeof typeRaw === "string" ? typeRaw.toLowerCase() : "";
  const transportField = typeof transportRaw === "string" ? transportRaw.toLowerCase() : "";
  const rawUrl = entry["url"] ?? entry["httpUrl"] ?? entry["serverUrl"];
  const command = executableBasename(entry["command"]);
  const origin = urlOrigin(rawUrl);
  const kind = type || transportField;
  const transport: SetupMcpServer["transport"] =
    kind === "sse"
      ? "sse"
      : kind === "http" || kind === "streamable-http" || kind === "streamablehttp"
        ? "http"
        : typeof entry["command"] === "string"
          ? "stdio"
          : typeof rawUrl === "string"
            ? /\/sse\/?(?:$|\?)/i.test(rawUrl)
              ? "sse"
              : "http"
            : "stdio";
  const envKeys = keyNames(entry["env"], ENV_KEY_RE);
  const headerKeys = keyNames(entry["headers"] ?? entry["http_headers"], HEADER_KEY_RE);
  const args = Array.isArray(entry["args"])
    ? entry["args"].filter((a): a is string => typeof a === "string").join(" ")
    : "";
  const urlHost = (() => {
    try {
      return typeof rawUrl === "string" ? new URL(rawUrl).hostname : "";
    } catch {
      return "";
    }
  })();
  // The name speaks loudest, then the host, then what the command runs.
  const connector =
    knownConnectorFor(input.name) ??
    knownConnectorFor(urlHost) ??
    knownConnectorFor([command ?? "", args.slice(0, 2_000), envKeys.join(" ")].join(" "));
  const name = input.name.replace(/\s+/g, " ").trim().slice(0, 80);
  if (!name) return null;
  return {
    source: input.source,
    scope: input.scope,
    ...(input.project ? { project: input.project } : {}),
    name: input.redactor.redact(name),
    transport,
    ...(command ? { command } : {}),
    ...(origin ? { url_origin: origin } : {}),
    env_keys: envKeys,
    header_keys: headerKeys,
    ...(connector ? { known_connector: connector } : {}),
  };
}

function mcpServersFromRecord(
  ctx: ScanContext,
  servers: unknown,
  meta: {
    readonly source: SetupAgentId;
    readonly scope: "global" | "project";
    readonly project?: string | undefined;
  },
): SetupMcpServer[] {
  const record = asRecord(servers);
  if (!record) return [];
  const out: SetupMcpServer[] = [];
  for (const [name, raw] of Object.entries(record)) {
    const described = describeMcpServer({ name, raw, ...meta, redactor: ctx.redactor });
    if (described) out.push(described);
  }
  return out;
}

interface CodexToml {
  readonly approvalPolicy?: string;
  readonly sandboxMode?: string;
  readonly mcpServers: Record<string, Record<string, unknown>>;
}

function tomlString(raw: string): string | undefined {
  const value = raw.trim();
  const quoted = /^"((?:[^"\\]|\\.)*)"|^'([^']*)'/.exec(value);
  if (quoted) return quoted[1] ?? quoted[2];
  return undefined;
}

/** Keys of an inline table `{ A = "x", B = "y" }` — values are not kept. */
function tomlInlineTableKeys(raw: string): Record<string, true> {
  const keys: Record<string, true> = {};
  // Values go first, so text inside a value can never pass for a key.
  const inner = raw
    .trim()
    .replace(/^\{/, "")
    .replace(/\}\s*(?:#.*)?$/, "")
    .replace(/=\s*(?:"(?:[^"\\]|\\.)*"|'[^']*'|[^,}]*)/g, "=");
  for (const match of inner.matchAll(/(?:^|,)\s*("?)([A-Za-z0-9_.-]+)\1\s*=/g)) {
    keys[match[2]!] = true;
  }
  return keys;
}

function tomlTablePath(header: string): string[] {
  const parts: string[] = [];
  const partRe = /\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|([A-Za-z0-9_-]+))\s*(?:\.|$)/g;
  for (const match of header.matchAll(partRe)) {
    const part = match[1] ?? match[2] ?? match[3];
    if (part !== undefined) parts.push(part);
  }
  return parts;
}

/**
 * Just enough TOML for Codex's `config.toml`: top-level `approval_policy` /
 * `sandbox_mode`, and `[mcp_servers.<name>]` tables (`command`, `url`, `args`
 * presence, `env` / `http_headers` key names). Everything else is ignored.
 */
export function parseCodexConfigToml(text: string): CodexToml {
  const mcpServers: Record<string, Record<string, unknown>> = {};
  let approvalPolicy: string | undefined;
  let sandboxMode: string | undefined;
  let table: string[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const header = /^\[\s*([^[\]]+?)\s*\]\s*(?:#.*)?$/.exec(line);
    if (header) {
      table = tomlTablePath(header[1]!);
      continue;
    }
    if (line.startsWith("[[")) {
      table = ["__array__"];
      continue;
    }
    const kv = /^("?)([A-Za-z0-9_.-]+)\1\s*=\s*(.*)$/.exec(line);
    if (!kv) continue;
    const key = kv[2]!;
    const value = kv[3]!;
    if (table.length === 0) {
      if (key === "approval_policy") approvalPolicy = tomlString(value);
      else if (key === "sandbox_mode") sandboxMode = tomlString(value);
      continue;
    }
    if (table[0] !== "mcp_servers" || table.length < 2) continue;
    const name = table[1]!;
    const server = (mcpServers[name] ??= {});
    if (table.length === 2) {
      if (key === "command") server["command"] = tomlString(value);
      else if (key === "url") server["url"] = tomlString(value);
      else if (key === "type" || key === "transport") server["type"] = tomlString(value);
      else if (key === "env" && value.trim().startsWith("{")) {
        server["env"] = { ...asRecord(server["env"]), ...tomlInlineTableKeys(value) };
      } else if ((key === "http_headers" || key === "headers") && value.trim().startsWith("{")) {
        server["headers"] = { ...asRecord(server["headers"]), ...tomlInlineTableKeys(value) };
      } else if (key === "env_vars" || key === "env_http_headers") {
        // Names of variables the server reads from the environment: names only.
        const names = [...value.matchAll(/"([A-Za-z_][A-Za-z0-9_]*)"/g)].map((m) => m[1]!);
        server["env"] = {
          ...asRecord(server["env"]),
          ...Object.fromEntries(names.map((n) => [n, true])),
        };
      } else if (key === "args") {
        // Kept only for the connector guess (the scan never emits args).
        server["args"] = [...value.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]!);
      }
      continue;
    }
    if (table.length === 3 && table[2] === "env") {
      server["env"] = { ...asRecord(server["env"]), [key]: true };
    } else if (table.length === 3 && (table[2] === "http_headers" || table[2] === "headers")) {
      server["headers"] = { ...asRecord(server["headers"]), [key]: true };
    }
  }
  return {
    ...(approvalPolicy ? { approvalPolicy } : {}),
    ...(sandboxMode ? { sandboxMode } : {}),
    mcpServers,
  };
}

// ── Memory ──────────────────────────────────────────────────────────────────

const encodeClaudeProjectDir = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, "-");

/** Project name for `~/.claude/projects/<encoded cwd>`: a known cwd, else a best guess. */
function claudeProjectNameFor(
  folderName: string,
  homeDir: string,
  knownCwds: ReadonlyMap<string, string>,
): string {
  const known = knownCwds.get(folderName);
  if (known) return path.basename(known);
  let rest = folderName;
  const homePrefix = `${encodeClaudeProjectDir(homeDir)}-`;
  if (rest.startsWith(homePrefix)) rest = rest.slice(homePrefix.length);
  for (const root of SCAN_ROOTS) {
    const prefix = `${encodeClaudeProjectDir(root)}-`;
    if (rest.startsWith(prefix)) {
      rest = rest.slice(prefix.length);
      break;
    }
  }
  return rest.replace(/^-+/, "").slice(0, NAME_CHARS) || folderName.slice(0, NAME_CHARS);
}

async function readMemoryStore(
  ctx: ScanContext,
  dir: string,
  meta: {
    readonly source: SetupAgentId;
    readonly scope: "global" | "project";
    readonly project?: string | undefined;
  },
): Promise<Timed<SetupMemoryStore> | null> {
  const displayPath = tildePath(ctx, dir);
  if (!displayPath) return null;
  const resolved = await resolveInHome(ctx, dir);
  if (!resolved?.stat.isDirectory()) return null;
  const entries = await listDir(resolved.real);
  const mdFiles: Array<{ readonly name: string; readonly mtimeMs: number }> = [];
  for (const entry of entries.slice(0, MAX_MEMORY_FILES_LISTED)) {
    if (!timeLeft(ctx)) break;
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".md")) continue;
    if (isSensitiveFileName(entry.name)) {
      ctx.sensitiveSkipped += 1;
      continue;
    }
    const st = await fsp.lstat(path.join(resolved.real, entry.name)).catch(() => null);
    if (st?.isFile()) mdFiles.push({ name: entry.name, mtimeMs: st.mtimeMs });
  }
  if (mdFiles.length === 0) return null;
  const index = mdFiles.find((f) => f.name === "MEMORY.md");
  const notes = mdFiles
    .filter((f) => f.name !== "MEMORY.md")
    .toSorted((a, b) => b.mtimeMs - a.mtimeMs);
  const newest = Math.max(...mdFiles.map((f) => f.mtimeMs));

  const parts: string[] = [];
  let used = 0;
  let indexLines = 0;
  const ordered = index ? [index, ...notes] : notes;
  for (const file of ordered) {
    if (used >= MEMORY_EXCERPT_CHARS || !timeLeft(ctx)) break;
    const read = await readTextCapped(ctx, path.join(dir, file.name), MEMORY_READ_BYTES);
    if (!read) continue;
    const text = read.text.trim();
    if (!text) continue;
    if (file === index) {
      indexLines = text.split(/\r?\n/).filter((l) => /^\s*[-*]\s+/.test(l)).length;
    }
    const chunk = file === index ? text : `## ${file.name}\n${text}`;
    parts.push(chunk);
    used += chunk.length;
    // The index alone is the best summary when it exists.
    if (file === index && used >= MEMORY_EXCERPT_CHARS / 2) break;
  }
  return {
    item: {
      source: meta.source,
      scope: meta.scope,
      ...(meta.project ? { project: meta.project } : {}),
      path: displayPath,
      entries: notes.length > 0 ? notes.length : indexLines,
      excerpt: redactClamp(ctx, parts.join("\n\n"), MEMORY_EXCERPT_CHARS),
    },
    mtimeMs: newest,
  };
}

// ── Language & sample messages ──────────────────────────────────────────────

const CYRILLIC_RE = /\p{Script=Cyrillic}/gu;
const LATIN_RE = /\p{Script=Latin}/gu;
const HAN_RE = /\p{Script=Han}/gu;
const KANA_RE = /[\p{Script=Hiragana}\p{Script=Katakana}]/gu;
const HANGUL_RE = /\p{Script=Hangul}/gu;

const countMatches = (text: string, re: RegExp): number => text.match(re)?.length ?? 0;

/** Language of one message by script share; Latin-only text is taken as English. */
export function detectMessageLanguage(text: string): string | null {
  const cyrillic = countMatches(text, CYRILLIC_RE);
  const latin = countMatches(text, LATIN_RE);
  const han = countMatches(text, HAN_RE);
  const kana = countMatches(text, KANA_RE);
  const hangul = countMatches(text, HANGUL_RE);
  const letters = cyrillic + latin + han + kana + hangul;
  if (letters === 0) return null;
  // Code and identifiers are Latin in every language: a modest share of another
  // script already tells the person's own language.
  const share = (n: number) => n / letters;
  if (share(kana) >= 0.1) return "ja";
  if (share(hangul) >= 0.2) return "ko";
  if (share(han) >= 0.2) return "zh";
  if (share(cyrillic) >= 0.2) return "ru";
  if (latin > 0) return "en";
  return null;
}

export function detectLanguageHint(messages: ReadonlyArray<string>): SetupLanguageHint | undefined {
  const counts = new Map<string, number>();
  let sampled = 0;
  for (const message of messages) {
    const code = detectMessageLanguage(message);
    if (!code) continue;
    sampled += 1;
    counts.set(code, (counts.get(code) ?? 0) + 1);
  }
  if (sampled === 0) return undefined;
  const [code, count] = [...counts.entries()].toSorted((a, b) => b[1] - a[1])[0]!;
  return { code, confidence: Math.round((count / sampled) * 100) / 100, sampled };
}

function sampleFirstMessages(
  ctx: ScanContext,
  signals: ReadonlyArray<OnboardingSessionSignal>,
): string[] {
  const ordered = signals
    .filter((s) => s.firstUserMessage && (s.provider === "claude" || s.provider === "codex"))
    .toSorted((a, b) => b.lastActiveAt.localeCompare(a.lastActiveAt));
  const out: string[] = [];
  const seen = new Set<string>();
  for (const s of ordered) {
    if (out.length >= MAX_SAMPLE_MESSAGES) break;
    const raw = s.firstUserMessage!.replace(/\s+/g, " ").trim();
    // Slash commands and shell escapes say nothing about how the person writes.
    if (!raw || raw.startsWith("/") || raw.startsWith("! ")) continue;
    const text = redactClamp(ctx, raw, SAMPLE_MESSAGE_CHARS);
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(text);
  }
  return out;
}

// ── Payload budget ──────────────────────────────────────────────────────────

const jsonBytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value), "utf8");

function withPayloadBytes(scan: SetupScanV1): SetupScanV1 {
  const first = { ...scan, audit: { ...scan.audit, payload_bytes: jsonBytes(scan) } };
  return { ...first, audit: { ...first.audit, payload_bytes: jsonBytes(first) } };
}

/**
 * Fits the scan into {@link SETUP_SCAN_MAX_PAYLOAD_BYTES}: drops skill bodies,
 * then rule and memory excerpts, least recent first; then trims lists.
 */
export function fitSetupScanWithinBudget(
  scan: SetupScanV1,
  mtimes: {
    readonly rules: ReadonlyArray<number>;
    readonly skills: ReadonlyArray<number>;
    readonly memory: ReadonlyArray<number>;
  },
  maxBytes = SETUP_SCAN_MAX_PAYLOAD_BYTES,
): SetupScanV1 {
  let current = withPayloadBytes(scan);
  if (current.audit.payload_bytes <= maxBytes) return current;

  const rules = [...current.rules];
  const skills = [...current.skills];
  const memory = [...current.memory];
  type Slot = {
    readonly kind: "rule" | "skill" | "memory";
    readonly index: number;
    readonly mtimeMs: number;
  };
  const byAge = (a: Slot, b: Slot) => a.mtimeMs - b.mtimeMs;
  const skillSlots: Slot[] = skills
    .map((_, index) => ({ kind: "skill" as const, index, mtimeMs: mtimes.skills[index] ?? 0 }))
    .toSorted(byAge);
  const textSlots: Slot[] = [
    ...rules.map((_, index) => ({
      kind: "rule" as const,
      index,
      mtimeMs: mtimes.rules[index] ?? 0,
    })),
    ...memory.map((_, index) => ({
      kind: "memory" as const,
      index,
      mtimeMs: mtimes.memory[index] ?? 0,
    })),
  ].toSorted(byAge);

  let excess = current.audit.payload_bytes - maxBytes;
  for (const slot of [...skillSlots, ...textSlots]) {
    if (excess <= 0) break;
    if (slot.kind === "skill") {
      const skill = skills[slot.index]!;
      excess -= jsonBytes(skill.body_excerpt) - 2;
      skills[slot.index] = { ...skill, body_excerpt: "" };
    } else if (slot.kind === "rule") {
      const rule = rules[slot.index]!;
      excess -= jsonBytes(rule.excerpt) - 2;
      rules[slot.index] = { ...rule, excerpt: "" };
    } else {
      const store = memory[slot.index]!;
      excess -= jsonBytes(store.excerpt) - 2;
      memory[slot.index] = { ...store, excerpt: "" };
    }
  }
  current = withPayloadBytes({ ...current, rules, skills, memory });

  // Still too big (thousands of items): trim lists from the end.
  const shrink = <T>(items: readonly T[]): T[] => items.slice(0, Math.floor(items.length * 0.75));
  while (current.audit.payload_bytes > maxBytes) {
    const next: SetupScanV1 =
      current.skills.length > 20
        ? { ...current, skills: shrink(current.skills) }
        : current.mcp_servers.length > 20
          ? { ...current, mcp_servers: shrink(current.mcp_servers) }
          : current.memory.length > 5
            ? { ...current, memory: shrink(current.memory) }
            : current.rules.length > 5
              ? { ...current, rules: shrink(current.rules) }
              : { ...current, sample_messages: [] };
    if (next === current || jsonBytes(next) >= jsonBytes(current)) break;
    current = withPayloadBytes(next);
  }
  return current;
}

// ── Main ────────────────────────────────────────────────────────────────────

/**
 * Runs the consent-gated setup scan on this computer. Never throws for a
 * missing or unreadable source: a computer without any agent returns empty
 * arrays.
 */
export async function runSetupScan(options: SetupScanOptions = {}): Promise<SetupScanV1> {
  const startedMs = Date.now();
  const nowMs = options.nowMs ?? startedMs;
  const budgetMs = Math.max(2_000, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const rawHome = path.resolve(options.homeDir ?? os.homedir());
  const homeDir = await fsp.realpath(rawHome).catch(() => rawHome);
  const env = options.env ?? process.env;
  const ctx: ScanContext = {
    homeDir,
    deadlineMs: startedMs + budgetMs,
    redactor: createSecretRedactor(),
    filesRead: 0,
    sensitiveSkipped: 0,
  };
  const homes = resolveAgentHomes(homeDir, env);

  // Session signals (titles redacted by a throwaway redactor: they're not emitted).
  const signalRes = await collectCliSessionSignals({
    homeDir,
    env: {
      ...env,
      CLAUDE_CONFIG_DIR: homes.claudeDir,
      CODEX_HOME: homes.codexHome,
    },
    nowMs,
    deadlineMs: startedMs + Math.floor(budgetMs * 0.35),
    redactor: createSecretRedactor(),
    ...(options.skipSqlite ? { skipSqlite: true } : {}),
  }).catch(() => ({ sessions: [], rootsChecked: [], filesPeeked: 0, sensitiveSkipped: 0 }));
  const signals = signalRes.sessions;
  ctx.filesRead += signalRes.filesPeeked;
  ctx.sensitiveSkipped += signalRes.sensitiveSkipped;

  const discovery = await discoverOnboardingProjectCandidates({
    sessions: signals,
    homeDir,
    nowMs,
    deadlineMs: startedMs + Math.floor(budgetMs * 0.55),
    limit: MAX_PROJECTS,
  }).catch(() => ({ candidates: [], rootsChecked: [] }));
  const projectDirs = discovery.candidates
    .map((c) => c.dirPath)
    .filter((dir) => isInside(homeDir, dir) && dir !== homeDir);

  // ~/.claude.json: parsed in memory; only `oauthAccount` presence and MCP shapes are kept.
  const claudeJson = await readJsonConfig(ctx, homes.claudeJson, CONFIG_JSON_MAX_BYTES);
  const codexTomlRead = await readTextCapped(
    ctx,
    path.join(homes.codexHome, "config.toml"),
    SMALL_CONFIG_MAX_BYTES,
  );
  const codexToml = codexTomlRead ? parseCodexConfigToml(codexTomlRead.text) : null;

  // ── agents ──
  const [claudeDirExists, claudeCredentials, codexDirExists, codexAuth] = await Promise.all([
    dirExists(ctx, homes.claudeDir),
    credentialFileExists(ctx, path.join(homes.claudeDir, ".credentials.json")),
    dirExists(ctx, homes.codexHome),
    credentialFileExists(ctx, path.join(homes.codexHome, "auth.json")),
  ]);
  const geminiEntries = (await dirExists(ctx, homes.geminiDir))
    ? await fsp.readdir(homes.geminiDir).catch(() => [] as string[])
    : [];
  const geminiInstalled = geminiEntries.some((name) => name !== "antigravity-cli");
  let geminiSignedIn = false;
  for (const name of ["oauth_creds.json", "gemini-credentials.json", "google_accounts.json"]) {
    if (await credentialFileExists(ctx, path.join(homes.geminiDir, name))) geminiSignedIn = true;
  }
  const antigravityInstalled = await dirExists(ctx, homes.antigravityDir);
  const antigravityToken = await credentialFileExists(
    ctx,
    path.join(homes.antigravityDir, "antigravity-oauth-token"),
  );
  const claudeStats = sessionStatsFor(signals, "claude", nowMs);
  const codexStats = sessionStatsFor(signals, "codex", nowMs);
  const antigravityStats = sessionStatsFor(signals, "antigravity", nowMs);
  const geminiStats = await geminiChatStats(ctx, homes.geminiDir, nowMs);
  const claudeOauth = claudeJson !== null && claudeJson["oauthAccount"] != null;

  const agents: SetupAgentState[] = [
    agentState(
      "claude",
      claudeDirExists || claudeJson !== null,
      claudeCredentials || claudeOauth,
      claudeStats,
    ),
    agentState("codex", codexDirExists, codexAuth, codexStats),
    agentState("gemini", geminiInstalled, geminiSignedIn, geminiStats),
    // On macOS the Antigravity sign-in lives in the Keychain: recent chats prove it.
    agentState(
      "antigravity",
      antigravityInstalled,
      antigravityToken || antigravityStats.sessions30d > 0,
      antigravityStats,
    ),
  ];

  // ── rules ──
  const rules: Array<Timed<SetupRuleFile>> = [];
  const pushRule = (rule: Timed<SetupRuleFile> | null) => {
    if (rule) rules.push(rule);
  };
  const globalRules: ReadonlyArray<readonly [string, SetupAgentId]> = [
    [path.join(homes.claudeDir, "CLAUDE.md"), "claude"],
    [path.join(homes.codexHome, "AGENTS.md"), "codex"],
    [path.join(homes.geminiDir, "GEMINI.md"), "gemini"],
    // Antigravity reads global rules from ~/.gemini/AGENTS.md (shared with its profiles).
    [path.join(homes.geminiDir, "AGENTS.md"), "antigravity"],
  ];
  for (const [file, source] of globalRules) {
    pushRule(await readRuleFile(ctx, file, source, "global", undefined));
  }
  for (const dir of projectDirs) {
    if (!timeLeft(ctx)) break;
    const project = path.basename(dir);
    for (const [file, source] of PROJECT_RULE_FILES) {
      pushRule(await readRuleFile(ctx, path.join(dir, file), source, "project", project));
    }
  }

  // ── skills ──
  const skillRoots: SkillRoot[] = [
    { dir: path.join(homes.claudeDir, "skills"), source: "claude", scope: "global" },
    { dir: path.join(homes.codexHome, "skills"), source: "codex", scope: "global" },
    { dir: path.join(homeDir, ".agents", "skills"), source: "codex", scope: "global" },
    { dir: path.join(homes.geminiDir, "skills"), source: "gemini", scope: "global" },
    {
      dir: path.join(homes.geminiDir, "antigravity", "skills"),
      source: "antigravity",
      scope: "global",
    },
    ...projectDirs.flatMap((dir): SkillRoot[] => [
      {
        dir: path.join(dir, ".claude", "skills"),
        source: "claude",
        scope: "project",
        projectDir: dir,
      },
      {
        dir: path.join(dir, ".agents", "skills"),
        source: "codex",
        scope: "project",
        projectDir: dir,
      },
    ]),
    ...(await pluginSkillRootsFor(ctx, homes.claudeDir)),
  ];
  const skills: Array<Timed<SetupSkill>> = [];
  const seenSkillDirs = new Set<string>();
  const skillBudget = { remaining: MAX_SKILLS };
  for (const root of skillRoots) {
    if (skillBudget.remaining <= 0 || !timeLeft(ctx)) break;
    skills.push(...(await readSkillsInRoot(ctx, root, seenSkillDirs, skillBudget)));
  }

  // ── MCP servers ──
  const mcpServers: SetupMcpServer[] = [];
  if (claudeJson) {
    mcpServers.push(
      ...mcpServersFromRecord(ctx, claudeJson["mcpServers"], { source: "claude", scope: "global" }),
    );
    const projectsMap = asRecord(claudeJson["projects"]);
    if (projectsMap) {
      for (const [projectPath, projectConfig] of Object.entries(projectsMap)) {
        if (mcpServers.length >= MAX_MCP_SERVERS) break;
        const servers = asRecord(projectConfig)?.["mcpServers"];
        if (!asRecord(servers) || Object.keys(asRecord(servers)!).length === 0) continue;
        mcpServers.push(
          ...mcpServersFromRecord(ctx, servers, {
            source: "claude",
            scope: "project",
            project: path.basename(projectPath).slice(0, NAME_CHARS),
          }),
        );
      }
    }
  }
  for (const dir of projectDirs) {
    if (mcpServers.length >= MAX_MCP_SERVERS || !timeLeft(ctx)) break;
    const mcpJson = await readJsonConfig(ctx, path.join(dir, ".mcp.json"), SMALL_CONFIG_MAX_BYTES);
    if (!mcpJson) continue;
    mcpServers.push(
      ...mcpServersFromRecord(ctx, mcpJson["mcpServers"], {
        source: "claude",
        scope: "project",
        project: path.basename(dir),
      }),
    );
  }
  if (codexToml) {
    mcpServers.push(
      ...mcpServersFromRecord(ctx, codexToml.mcpServers, { source: "codex", scope: "global" }),
    );
  }
  const geminiSettings = await readJsonConfig(
    ctx,
    path.join(homes.geminiDir, "settings.json"),
    SMALL_CONFIG_MAX_BYTES,
  );
  if (geminiSettings) {
    mcpServers.push(
      ...mcpServersFromRecord(ctx, geminiSettings["mcpServers"], {
        source: "gemini",
        scope: "global",
      }),
    );
  }
  const antigravityMcp = await readJsonConfig(
    ctx,
    path.join(homes.geminiDir, "config", "mcp_config.json"),
    SMALL_CONFIG_MAX_BYTES,
  );
  if (antigravityMcp) {
    mcpServers.push(
      ...mcpServersFromRecord(ctx, antigravityMcp["mcpServers"], {
        source: "antigravity",
        scope: "global",
      }),
    );
  }

  // ── memory ──
  const memory: Array<Timed<SetupMemoryStore>> = [];
  const knownCwds = new Map<string, string>();
  for (const s of signals) {
    if (s.provider === "claude" && s.cwd) knownCwds.set(encodeClaudeProjectDir(s.cwd), s.cwd);
  }
  const claudeProjectsDir = path.join(homes.claudeDir, "projects");
  if (await dirExists(ctx, claudeProjectsDir)) {
    const folders = await listDir(claudeProjectsDir);
    const candidates: Array<{ readonly folder: string; readonly mtimeMs: number }> = [];
    for (const folder of folders) {
      if (!folder.isDirectory() || folder.name.startsWith(".")) continue;
      const memoryDir = path.join(claudeProjectsDir, folder.name, "memory");
      const resolved = await resolveInHome(ctx, memoryDir);
      if (!resolved?.stat.isDirectory()) continue;
      candidates.push({ folder: folder.name, mtimeMs: resolved.stat.mtimeMs });
    }
    for (const candidate of candidates
      .toSorted((a, b) => b.mtimeMs - a.mtimeMs)
      .slice(0, MAX_MEMORY_STORES)) {
      if (!timeLeft(ctx)) break;
      const store = await readMemoryStore(
        ctx,
        path.join(claudeProjectsDir, candidate.folder, "memory"),
        {
          source: "claude",
          scope: "project",
          project: claudeProjectNameFor(candidate.folder, homeDir, knownCwds),
        },
      );
      if (store) memory.push(store);
    }
  }
  const globalClaudeMemory = await readMemoryStore(ctx, path.join(homes.claudeDir, "memory"), {
    source: "claude",
    scope: "global",
  });
  if (globalClaudeMemory) memory.push(globalClaudeMemory);
  const codexMemory = await readMemoryStore(ctx, path.join(homes.codexHome, "memories"), {
    source: "codex",
    scope: "global",
  });
  if (codexMemory) memory.push(codexMemory);

  // ── permissions ──
  const permissions: {
    claude_default_mode?: ClaudeDefaultMode;
    claude_skips_permission_prompt?: boolean;
    codex_approval_policy?: string;
    codex_sandbox_mode?: string;
  } = {};
  {
    // settings.json can hold `env` secrets: parse, pick two fields, drop the rest.
    const settings = await readJsonConfig(
      ctx,
      path.join(homes.claudeDir, "settings.json"),
      SMALL_CONFIG_MAX_BYTES,
    );
    const mode = asRecord(settings?.["permissions"])?.["defaultMode"];
    if (
      mode === "default" ||
      mode === "acceptEdits" ||
      mode === "bypassPermissions" ||
      mode === "plan"
    ) {
      permissions.claude_default_mode = mode;
    }
    const skipsPrompt = settings?.["skipDangerousModePermissionPrompt"];
    if (typeof skipsPrompt === "boolean") {
      permissions.claude_skips_permission_prompt = skipsPrompt;
    }
  }
  const enumLike = (value: string | undefined) =>
    value && /^[A-Za-z][\w-]{0,39}$/.test(value) ? value : undefined;
  const approval = enumLike(codexToml?.approvalPolicy);
  const sandbox = enumLike(codexToml?.sandboxMode);
  if (approval) permissions.codex_approval_policy = approval;
  if (sandbox) permissions.codex_sandbox_mode = sandbox;

  // ── language ──
  const sampleMessages = sampleFirstMessages(ctx, signals);
  const languageHint = detectLanguageHint(sampleMessages);

  const cappedMcp = mcpServers.slice(0, MAX_MCP_SERVERS);
  const raw: SetupScanV1 = {
    schema_version: 1,
    scanned_at: new Date(nowMs).toISOString(),
    duration_ms: Math.max(0, Date.now() - startedMs),
    agents,
    rules: rules.map((r) => r.item),
    skills: skills.map((s) => s.item),
    mcp_servers: cappedMcp,
    memory: memory.map((m) => m.item),
    permissions,
    ...(languageHint ? { language_hint: languageHint } : {}),
    sample_messages: sampleMessages,
    audit: {
      files_read: ctx.filesRead,
      sensitive_skipped: ctx.sensitiveSkipped,
      secrets_redacted: ctx.redactor.count,
      payload_bytes: 0,
    },
  };

  return fitSetupScanWithinBudget(raw, {
    rules: rules.map((r) => r.mtimeMs),
    skills: skills.map((s) => s.mtimeMs),
    memory: memory.map((m) => m.mtimeMs),
  });
}
