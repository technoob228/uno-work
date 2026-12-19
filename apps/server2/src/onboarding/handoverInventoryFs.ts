/**
 * Read-only filesystem, git metadata, machine app manifest, and local CLI session
 * helpers for Handover Inventory (`handoverInventory.ts`).
 *
 * All file reads enforce `lstat` (no symlinks), `O_NOFOLLOW` where supported by the OS,
 * strict byte caps, and bounded execution deadlines.
 *
 * @module onboarding/handoverInventoryFs
 */
import { constants as fsConstants } from "node:fs";
import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import {
  cleanText,
  MANIFEST_MAX_BYTES,
  MANIFEST_MAX_FILES,
  manifestIdFromFileName,
  parsePortValue,
} from "../machineApps/appManifest.ts";
import { scanAntigravitySessionsLocal } from "../myComputer/import/antigravitySessions.ts";
import { assertChatFilePath } from "../myComputer/import/chatPaths.ts";
import { scanComputer } from "../myComputer/import/chatScan.ts";
import type { ComputerAccess, ListEntry } from "../myComputer/import/computerAccess.ts";
import { MyComputerFailure } from "../myComputer/myComputerCore.ts";
import { sanitizeGitRemote, type SecretRedactor } from "./secretRedactor.ts";

export interface GitDirInfo {
  readonly gitRemote: string | null;
  readonly branch: string | null;
}

export interface HandoverInventoryAppRecord {
  readonly id: string;
  readonly name: string;
  readonly type?: string;
  readonly port?: number;
  readonly runs?: string;
}

export type HandoverInventoryCliProviderKind = "claude" | "codex" | "antigravity" | "gemini";

export interface HandoverInventoryCliSessionRecord {
  readonly provider: HandoverInventoryCliProviderKind;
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

const DAY_MS = 86_400_000;
const MAX_TITLE_CHARS = 200;
const MAX_GIT_CONFIG_BYTES = 64 * 1024;
const MAX_GIT_HEAD_BYTES = 512;
const MAX_CLI_SESSIONS_PER_PROVIDER = 40;
const MAX_CLI_TEXT_BYTES = 512;
const CLI_ACTIVE_TERMINAL_WINDOW_MS = 2 * 60_000;
export const DEFAULT_CLI_SCAN_TIMEOUT_MS = 10_000;

export const OPEN_READ_NOFOLLOW_FLAGS =
  fsConstants.O_RDONLY | (typeof fsConstants.O_NOFOLLOW === "number" ? fsConstants.O_NOFOLLOW : 0);

function clampSingleLineLocal(value: string, maxChars: number): string {
  const normalized = value.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, Math.max(1, maxChars - 3)).trimEnd()}...`;
}

function parseIsoMsLocal(iso: string): number {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * Safely reads up to `maxBytes` from a regular non-symlink file using `lstat` + `O_NOFOLLOW`.
 * Returns `null` for symlinks, directories, FIFOs, missing files, or unreadable paths.
 */
export async function readRegularFileLimited(
  filePath: string,
  maxBytes: number,
  fromTail = false,
): Promise<string | null> {
  let handle: fsp.FileHandle | undefined;
  try {
    const stat = await fsp.lstat(filePath);
    if (stat.isSymbolicLink() || !stat.isFile()) return null;
    if (stat.size === 0) return "";
    handle = await fsp.open(filePath, OPEN_READ_NOFOLLOW_FLAGS);
    const fstat = await handle.stat();
    if (!fstat.isFile()) return null;
    if (fstat.size === 0) return "";
    const toRead = Math.min(fstat.size, maxBytes);
    const offset = fromTail && fstat.size > maxBytes ? fstat.size - maxBytes : 0;
    const buf = Buffer.alloc(toRead);
    const { bytesRead } = await handle.read(buf, 0, toRead, offset);
    return buf.subarray(0, bytesRead).toString("utf8");
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

function isPathWithin(rootReal: string, candidateReal: string): boolean {
  const rel = path.relative(rootReal, candidateReal);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function isValidGitPointerTarget(realGitDir: string): boolean {
  const parentName = path.basename(path.dirname(realGitDir));
  const grandParentName = path.basename(path.dirname(path.dirname(realGitDir)));
  if (
    parentName === "worktrees" &&
    (grandParentName === ".git" || grandParentName.endsWith(".git"))
  ) {
    return true;
  }
  const parts = realGitDir.split(path.sep);
  for (let i = 0; i < parts.length - 2; i += 1) {
    if ((parts[i] === ".git" || parts[i]!.endsWith(".git")) && parts[i + 1] === "modules") {
      return true;
    }
  }
  return false;
}

function isValidGitCommonDir(realCommonDir: string, realGitDir: string): boolean {
  if (realCommonDir === realGitDir) return true;
  if (!isPathWithin(realCommonDir, realGitDir)) return false;
  const base = path.basename(realCommonDir);
  return base === ".git" || base.endsWith(".git");
}

async function resolveNonSymlinkDirWithin(
  candidatePath: string,
  homeReal: string,
): Promise<string | null> {
  try {
    const stat = await fsp.lstat(candidatePath);
    if (stat.isSymbolicLink() || !stat.isDirectory()) return null;
    const realPath = await fsp.realpath(candidatePath);
    return isPathWithin(homeReal, realPath) ? realPath : null;
  } catch {
    return null;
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

export async function readGitInfoReadOnly(
  workspaceRoot: string,
  homeDir?: string,
): Promise<GitDirInfo> {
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
      const rawGitDir = match?.[1]?.trim() ?? "";
      if (rawGitDir.length > 0 && !rawGitDir.includes("\0")) {
        const homeReal = await fsp.realpath(homeDir ?? os.homedir()).catch(() => null);
        if (!homeReal) return { gitRemote: null, branch: null };
        const candidateGitDir = path.resolve(workspaceRoot, rawGitDir);
        const realGitDir = await resolveNonSymlinkDirWithin(candidateGitDir, homeReal);
        if (!realGitDir || !isValidGitPointerTarget(realGitDir)) {
          return { gitRemote: null, branch: null };
        }
        const commondirText = await readRegularFileLimited(
          path.join(realGitDir, "commondir"),
          1024,
        );
        const rawCommonDir = commondirText?.trim() ?? "";
        if (rawCommonDir.length > 0) {
          if (rawCommonDir.includes("\0")) return { gitRemote: null, branch: null };
          const candidateCommonDir = path.resolve(realGitDir, rawCommonDir);
          const realCommonDir = await resolveNonSymlinkDirWithin(candidateCommonDir, homeReal);
          if (!realCommonDir || !isValidGitCommonDir(realCommonDir, realGitDir)) {
            return { gitRemote: null, branch: null };
          }
          commonDir = realCommonDir;
        } else {
          commonDir = realGitDir;
        }
        gitDir = realGitDir;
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

/**
 * Reads `~/.uno/apps/*.json` strictly read-only, extracting ONLY
 * `{ id, name, type, port, runs }`. Never reads `.env`, `cwd`, `tokenEnv`, or `command`.
 */
export async function readRegisteredAppsInventory(input: {
  readonly manifestDir: string;
  readonly redactor: SecretRedactor;
}): Promise<ReadonlyArray<HandoverInventoryAppRecord>> {
  let names: ReadonlyArray<string>;
  try {
    names = await fsp.readdir(input.manifestDir);
  } catch {
    return [];
  }

  const apps: Array<HandoverInventoryAppRecord> = [];
  for (const fileName of names.toSorted().slice(0, MANIFEST_MAX_FILES)) {
    if (!fileName.endsWith(".json")) continue;
    const id = manifestIdFromFileName(fileName);
    if (!id) continue;
    const filePath = path.join(input.manifestDir, fileName);
    try {
      const info = await fsp.lstat(filePath);
      if (info.isSymbolicLink() || !info.isFile() || info.size > MANIFEST_MAX_BYTES) continue;
      const rawJson = await readRegularFileLimited(filePath, MANIFEST_MAX_BYTES);
      if (rawJson === null) continue;
      const parsed: unknown = JSON.parse(rawJson);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) continue;
      const record = parsed as Record<string, unknown>;
      const rawName = cleanText(record["name"], 60) ?? id;
      const name = clampSingleLineLocal(input.redactor.redact(rawName), 60) || id;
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

function createLocalReadOnlyComputerAccess(input: {
  readonly homeDir: string;
  readonly platform: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly deadlineMs: number;
  readonly signal?: AbortSignal;
}): ComputerAccess {
  const remoteErr = (cause: unknown) =>
    new MyComputerFailure(
      "remote",
      `The computer answered: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
  const checkDeadline = () => {
    if (input.signal?.aborted || Date.now() > input.deadlineMs) {
      throw remoteErr(new Error("CLI scan timed out"));
    }
  };

  return {
    info: async () => ({ os: input.platform, home: input.homeDir }),
    // Never executes shell commands — only returns safe env probe variables in-memory
    exec: async () => {
      checkDeadline();
      const lines = [
        `CLAUDE_CONFIG_DIR=${input.env["CLAUDE_CONFIG_DIR"] ?? ""}`,
        `CODEX_HOME=${input.env["CODEX_HOME"] ?? ""}`,
        `XDG_DATA_HOME=${input.env["XDG_DATA_HOME"] ?? ""}`,
        `LOCALAPPDATA=${input.env["LOCALAPPDATA"] ?? ""}`,
        "HAS_SQLITE3=0",
        "HAS_OPENCODE=0",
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
      checkDeadline();
      try {
        const st = await fsp.lstat(dirPath);
        if (st.isSymbolicLink() || !st.isDirectory()) {
          throw remoteErr(new Error("no such directory"));
        }
        const dirents = await fsp.readdir(dirPath, { withFileTypes: true });
        const entries: Array<ListEntry> = [];
        for (const dirent of dirents) {
          checkDeadline();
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
      checkDeadline();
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
      checkDeadline();
      assertChatFilePath(filePath);
      let handle: fsp.FileHandle | undefined;
      try {
        const st = await fsp.lstat(filePath);
        if (st.isSymbolicLink() || !st.isFile()) {
          throw remoteErr(new Error("not a plain file"));
        }
        handle = await fsp.open(filePath, OPEN_READ_NOFOLLOW_FLAGS);
        const fstat = await handle.stat();
        if (!fstat.isFile()) {
          throw remoteErr(new Error("not a plain file"));
        }
        const safeOffset = Math.max(0, offset);
        const toRead = Math.max(0, Math.min(maxBytes, Math.max(0, fstat.size - safeOffset)));
        const buf = Buffer.alloc(toRead);
        const { bytesRead } =
          toRead > 0 ? await handle.read(buf, 0, toRead, safeOffset) : { bytesRead: 0 };
        return {
          data: buf.subarray(0, bytesRead),
          eof: safeOffset + bytesRead >= fstat.size,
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

async function raceWithDeadline<T>(
  promise: Promise<T>,
  remainingMs: number,
  signal?: AbortSignal,
): Promise<T | null> {
  if (remainingMs <= 0 || signal?.aborted) {
    void promise.catch(() => undefined);
    return null;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), remainingMs);
        if (signal) {
          onAbort = () => resolve(null);
          signal.addEventListener("abort", onAbort, { once: true });
        }
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener("abort", onAbort);
  }
}

export async function readLocalCliSessionsInventory(input: {
  readonly homeDir: string;
  readonly platform: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly idleDays: number;
  readonly nowMs: number;
  readonly redactor: SecretRedactor;
  readonly truncateUtf8Bytes: (text: string, maxBytes: number) => string;
  readonly getGitRemote: (cwd: string) => Promise<string | null>;
  readonly skipAntigravitySqlite?: boolean;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}): Promise<ReadonlyArray<HandoverInventoryCliSessionRecord>> {
  const cutoffMs = input.nowMs - input.idleDays * DAY_MS;
  const timeoutMs = Math.max(0, input.timeoutMs ?? DEFAULT_CLI_SCAN_TIMEOUT_MS);
  const deadlineMs = Date.now() + timeoutMs;
  const sessions: Array<HandoverInventoryCliSessionRecord> = [];

  if (timeoutMs === 0 || input.signal?.aborted) return sessions;

  const access = createLocalReadOnlyComputerAccess({
    homeDir: input.homeDir,
    platform: input.platform,
    env: input.env,
    deadlineMs,
    ...(input.signal ? { signal: input.signal } : {}),
  });

  // 1. Claude + Codex via existing `chatScan.scanComputer`
  try {
    const scanResult = await raceWithDeadline(
      scanComputer({
        access,
        known: () => null,
        onProgress: () => undefined,
      }),
      deadlineMs - Date.now(),
      input.signal,
    );
    if (scanResult) {
      for (const toolScan of scanResult.tools) {
        if (toolScan.tool !== "claude" && toolScan.tool !== "codex") continue;
        let count = 0;
        for (const chat of toolScan.chats) {
          if (Date.now() > deadlineMs || input.signal?.aborted) break;
          if (count >= MAX_CLI_SESSIONS_PER_PROVIDER) break;
          const lastActiveMs = parseIsoMsLocal(chat.lastActiveAt);
          if (lastActiveMs < cutoffMs) continue;
          const cwd = chat.cwd ?? "";
          const gitRemote = cwd ? await input.getGitRemote(cwd) : null;
          const redactedTitle = input.truncateUtf8Bytes(
            clampSingleLineLocal(input.redactor.redact(chat.title), MAX_TITLE_CHARS),
            MAX_CLI_TEXT_BYTES,
          );
          sessions.push({
            provider: toolScan.tool,
            session_id: chat.sessionId,
            ...(redactedTitle.length > 0 ? { title: redactedTitle } : {}),
            cwd,
            ...(gitRemote ? { git_remote: gitRemote } : {}),
            started_at: chat.startedAt,
            last_active_at: chat.lastActiveAt,
            active_in_terminal:
              lastActiveMs > 0 && input.nowMs - lastActiveMs < CLI_ACTIVE_TERMINAL_WINDOW_MS,
          });
          count += 1;
        }
      }
    }
  } catch {
    // Non-fatal: partial CLI scan must never break inventory
  }

  // 2. Antigravity via existing `scanAntigravitySessionsLocal`
  if (Date.now() < deadlineMs && !input.signal?.aborted) {
    try {
      const agResult = await raceWithDeadline(
        scanAntigravitySessionsLocal({
          homeDir: input.homeDir,
          env: input.env,
          maxDays: input.idleDays,
          nowMs: input.nowMs,
          ...(input.skipAntigravitySqlite !== undefined
            ? { skipSqlite: input.skipAntigravitySqlite }
            : {}),
        }),
        deadlineMs - Date.now(),
        input.signal,
      );
      if (agResult) {
        for (const ag of agResult.sessions.slice(0, MAX_CLI_SESSIONS_PER_PROVIDER)) {
          if (Date.now() > deadlineMs || input.signal?.aborted) break;
          const lastActiveMs = parseIsoMsLocal(ag.lastActiveAt);
          if (lastActiveMs < cutoffMs) continue;
          const cwd = ag.cwd ?? "";
          const gitRemote = cwd ? await input.getGitRemote(cwd) : null;
          const redactedTitle = input.truncateUtf8Bytes(
            clampSingleLineLocal(input.redactor.redact(ag.title), MAX_TITLE_CHARS),
            MAX_CLI_TEXT_BYTES,
          );
          sessions.push({
            provider: "antigravity",
            session_id: ag.sessionId,
            ...(redactedTitle.length > 0 ? { title: redactedTitle } : {}),
            cwd,
            ...(gitRemote ? { git_remote: gitRemote } : {}),
            last_active_at: ag.lastActiveAt,
            active_in_terminal:
              lastActiveMs > 0 && input.nowMs - lastActiveMs < CLI_ACTIVE_TERMINAL_WINDOW_MS,
          });
        }
      }
    } catch {
      // Non-fatal
    }
  }

  return sessions;
}
