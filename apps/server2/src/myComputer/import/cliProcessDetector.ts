/**
 * Safe, read-only heuristic for detecting whether a local CLI session
 * (`claude`, `codex`, `agy`/`antigravity`, `gemini`) is currently active in a
 * terminal on this computer:
 *
 *   active_in_terminal = (session file mtime < 2 minutes)
 *                     || (live CLI process with matching provider & cwd)
 *
 * Strictly read-only, short-timeout, never throws, and falls back to `false`
 * when process inspection is unavailable. Supports an injectable
 * `CliProcessProvider` for deterministic unit tests.
 *
 * @module myComputer/import/cliProcessDetector
 */
import { execFile } from "node:child_process";
import * as fsp from "node:fs/promises";
import * as path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export type CliProviderKind = "claude" | "codex" | "antigravity" | "gemini";

export interface RunningCliProcess {
  readonly provider: CliProviderKind;
  readonly cwd: string;
  readonly pid?: number;
}

export type CliProcessProvider = () => Promise<ReadonlyArray<RunningCliProcess>>;

export const CLI_ACTIVE_TERMINAL_WINDOW_MS = 2 * 60_000;
const FUTURE_CLOCK_SKEW_MS = 60_000;
const DEFAULT_DETECT_TIMEOUT_MS = 1_500;
const MAX_MATCHED_PIDS = 64;
const MAX_PROC_CMDLINE_BYTES = 4096;

/** Normalizes a filesystem path for reliable `cwd` comparison across symlinks/trailing slashes. */
export function normalizeProcessCwd(rawPath: string | null | undefined): string {
  if (!rawPath) return "";
  const trimmed = rawPath.trim();
  if (!trimmed) return "";
  const resolved = path.resolve(trimmed).replace(/[\\/]+$/, "");
  // macOS `/var` is a symlink to `/private/var`; normalize both to match cleanly.
  if (resolved.startsWith("/private/var/") || resolved === "/private/var") {
    return resolved.slice("/private".length);
  }
  if (resolved.startsWith("/private/tmp/") || resolved === "/private/tmp") {
    return resolved.slice("/private".length);
  }
  return resolved;
}

/**
 * Matches a process argv/command string to one of the 4 CLI providers, or null.
 * Deliberately conservative so editors, desktop apps, or unrelated daemons do
 * not cause false positives.
 */
export function matchCliProviderFromCommand(commandLine: string): CliProviderKind | null {
  const trimmed = commandLine.trim();
  if (!trimmed) return null;

  const tokens = trimmed.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return null;

  const inspectToken = (token: string): CliProviderKind | null => {
    const clean = token.replace(/^['"]|['"]$/g, "");
    const lower = clean.toLowerCase();
    const base = path.basename(lower);
    if (base === "claude" || base === "claude.exe") return "claude";
    if (base === "codex" || base === "codex.exe") return "codex";
    if (
      base === "agy" ||
      base === "agy.exe" ||
      base === "antigravity" ||
      base === "antigravity-cli"
    ) {
      return "antigravity";
    }
    if (base === "gemini" || base === "gemini.exe") return "gemini";
    if (lower.includes("@anthropic-ai/claude-code")) return "claude";
    if (lower.includes("@openai/codex")) return "codex";
    if (lower.includes("@google/gemini-cli") || lower.includes("/gemini-cli/")) return "gemini";
    return null;
  };

  // First check executable token directly
  const direct = inspectToken(tokens[0]!);
  if (direct !== null) return direct;

  // For node/bun/env/npx wrappers, inspect the script argument (first 3 tokens)
  const exeBase = path.basename(tokens[0]!.replace(/^['"]|['"]$/g, "")).toLowerCase();
  const isRuntimeWrapper =
    exeBase === "node" ||
    exeBase === "bun" ||
    exeBase === "deno" ||
    exeBase === "env" ||
    exeBase === "npx" ||
    exeBase === "tsx";
  if (!isRuntimeWrapper) return null;

  for (const token of tokens.slice(1, 5)) {
    if (token.startsWith("-")) continue;
    const matched = inspectToken(token);
    if (matched !== null) return matched;
  }
  return null;
}

async function detectLinuxProcCliProcesses(
  deadlineMs: number,
): Promise<ReadonlyArray<RunningCliProcess>> {
  let entries: ReadonlyArray<string>;
  try {
    entries = await fsp.readdir("/proc");
  } catch {
    return [];
  }

  const selfPid = process.pid;
  const matched: Array<RunningCliProcess> = [];

  for (const name of entries) {
    if (Date.now() >= deadlineMs || matched.length >= MAX_MATCHED_PIDS) break;
    if (!/^\d+$/.test(name)) continue;
    const pid = Number.parseInt(name, 10);
    if (!Number.isFinite(pid) || pid === selfPid) continue;

    let cmdline = "";
    try {
      const handle = await fsp.open(`/proc/${pid}/cmdline`, "r");
      try {
        const buf = Buffer.alloc(MAX_PROC_CMDLINE_BYTES);
        const { bytesRead } = await handle.read(buf, 0, MAX_PROC_CMDLINE_BYTES, 0);
        cmdline = buf
          .subarray(0, bytesRead)
          .toString("utf8")
          .split("\0")
          .filter(Boolean)
          .join(" ")
          .trim();
      } finally {
        await handle.close().catch(() => undefined);
      }
    } catch {
      continue;
    }

    const provider = matchCliProviderFromCommand(cmdline);
    if (provider === null) continue;

    try {
      const cwd = await fsp.readlink(`/proc/${pid}/cwd`);
      const normalized = normalizeProcessCwd(cwd);
      if (normalized) {
        matched.push({ provider, cwd: normalized, pid });
      }
    } catch {
      // Permission denied or process exited
    }
  }

  return matched;
}

async function detectDarwinCliProcesses(
  timeoutMs: number,
): Promise<ReadonlyArray<RunningCliProcess>> {
  const halfTimeout = Math.max(300, Math.floor(timeoutMs / 2));
  let psOut = "";
  try {
    const { stdout } = await execFileAsync("ps", ["-axo", "pid=,command="], {
      timeout: halfTimeout,
      maxBuffer: 512 * 1024,
    });
    psOut = stdout;
  } catch {
    return [];
  }

  const selfPid = process.pid;
  const providerByPid = new Map<number, CliProviderKind>();

  for (const line of psOut.split(/\r?\n/)) {
    if (providerByPid.size >= MAX_MATCHED_PIDS) break;
    const match = /^\s*(\d+)\s+(.+)$/.exec(line);
    if (!match) continue;
    const pid = Number.parseInt(match[1]!, 10);
    if (!Number.isFinite(pid) || pid === selfPid) continue;
    const provider = matchCliProviderFromCommand(match[2]!);
    if (provider !== null) {
      providerByPid.set(pid, provider);
    }
  }

  if (providerByPid.size === 0) return [];

  const pidArg = [...providerByPid.keys()].join(",");
  let lsofOut = "";
  try {
    const { stdout } = await execFileAsync("lsof", ["-a", "-d", "cwd", "-Fn", "-p", pidArg], {
      timeout: halfTimeout,
      maxBuffer: 256 * 1024,
    });
    lsofOut = stdout;
  } catch {
    return [];
  }

  const results: Array<RunningCliProcess> = [];
  let currentPid: number | null = null;
  for (const line of lsofOut.split(/\r?\n/)) {
    if (line.startsWith("p")) {
      const parsed = Number.parseInt(line.slice(1), 10);
      currentPid = Number.isFinite(parsed) ? parsed : null;
    } else if (line.startsWith("n") && currentPid !== null) {
      const provider = providerByPid.get(currentPid);
      const cwd = normalizeProcessCwd(line.slice(1));
      if (provider && cwd) {
        results.push({ provider, cwd, pid: currentPid });
      }
    }
  }

  return results;
}

/**
 * Default read-only process inspector for local CLI tools.
 * Never throws; returns `[]` on unsupported platforms, timeouts, or errors.
 */
export async function detectRunningCliProcesses(options?: {
  readonly timeoutMs?: number;
  readonly platform?: string;
}): Promise<ReadonlyArray<RunningCliProcess>> {
  const timeoutMs = Math.max(200, Math.min(5_000, options?.timeoutMs ?? DEFAULT_DETECT_TIMEOUT_MS));
  const platform = options?.platform ?? process.platform;
  try {
    if (platform === "linux") {
      return await detectLinuxProcCliProcesses(Date.now() + timeoutMs);
    }
    if (platform === "darwin") {
      return await detectDarwinCliProcesses(timeoutMs);
    }
    return [];
  } catch {
    return [];
  }
}

/**
 * Evaluates whether a local CLI session is currently active in a terminal:
 * - `fileMtimeMs` (or fallback `lastActiveAtMs`) is within the last 2 minutes, OR
 * - there is a live CLI process of the same provider running in the same `cwd`.
 */
export function isCliSessionActiveInTerminal(input: {
  readonly provider: CliProviderKind;
  readonly cwd: string | null | undefined;
  readonly fileMtimeMs: number | null | undefined;
  readonly lastActiveAtMs: number;
  readonly nowMs: number;
  readonly runningProcesses: ReadonlyArray<RunningCliProcess>;
}): boolean {
  const effectiveMtimeMs =
    typeof input.fileMtimeMs === "number" &&
    Number.isFinite(input.fileMtimeMs) &&
    input.fileMtimeMs > 0
      ? input.fileMtimeMs
      : input.lastActiveAtMs > 0
        ? input.lastActiveAtMs
        : 0;

  if (effectiveMtimeMs > 0) {
    const ageMs = input.nowMs - effectiveMtimeMs;
    if (ageMs < CLI_ACTIVE_TERMINAL_WINDOW_MS && ageMs > -FUTURE_CLOCK_SKEW_MS) {
      return true;
    }
  }

  const normalizedCwd = normalizeProcessCwd(input.cwd);
  if (normalizedCwd.length > 0 && input.runningProcesses.length > 0) {
    for (const proc of input.runningProcesses) {
      if (proc.provider === input.provider && normalizeProcessCwd(proc.cwd) === normalizedCwd) {
        return true;
      }
    }
  }

  return false;
}
