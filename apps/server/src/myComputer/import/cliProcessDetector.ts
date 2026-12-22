/**
 * Safe, read-only heuristic for detecting whether a local CLI session
 * (`claude`, `codex`, `agy`/`antigravity`, `gemini`) is currently active in a
 * terminal on this computer:
 *
 *   active_in_terminal = (session file mtime < 2 minutes)
 *                     || (live CLI process with matching provider & cwd)
 *
 * Strictly read-only, short-timeout, never throws, excludes the server itself
 * and its descendant processes (so Uno Work's own agent turns do not trigger
 * false positives), and falls back to `false` when process inspection is
 * unavailable. Supports an injectable `CliProcessProvider` for deterministic
 * unit tests.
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

export type ProcessExecFileFn = (
  file: string,
  args: ReadonlyArray<string>,
  options: { readonly timeout: number; readonly maxBuffer: number },
) => Promise<{ readonly stdout: string }>;

export const CLI_ACTIVE_TERMINAL_WINDOW_MS = 2 * 60_000;
const FUTURE_CLOCK_SKEW_MS = 60_000;
const DEFAULT_DETECT_TIMEOUT_MS = 1_500;
const MAX_MATCHED_PIDS = 64;
const MAX_PROC_CMDLINE_BYTES = 4096;
const MAX_ANCESTOR_HOPS = 32;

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
 * Matches a process argv array or command string to one of the 4 CLI providers, or null.
 * Accepting `ReadonlyArray<string>` preserves paths containing spaces (e.g. Linux `/proc/<pid>/cmdline`).
 * Deliberately conservative so editors, desktop apps, or unrelated daemons do not cause false positives.
 */
export function matchCliProviderFromCommand(
  commandLineOrArgv: string | ReadonlyArray<string>,
): CliProviderKind | null {
  const isArgvArray = typeof commandLineOrArgv !== "string";
  const tokens: ReadonlyArray<string> =
    typeof commandLineOrArgv === "string"
      ? commandLineOrArgv.trim().split(/\s+/).filter(Boolean)
      : commandLineOrArgv.map((t) => t.trim()).filter((t) => t.length > 0);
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

  // For node/bun/env/npx wrappers, inspect the script argument
  const exeBase = path.basename(tokens[0]!.replace(/^['"]|['"]$/g, "")).toLowerCase();
  const isRuntimeWrapper =
    exeBase === "node" ||
    exeBase === "bun" ||
    exeBase === "deno" ||
    exeBase === "env" ||
    exeBase === "npx" ||
    exeBase === "tsx";
  if (!isRuntimeWrapper) return null;

  const maxInspectEnd = isArgvArray ? 5 : 8;
  for (const token of tokens.slice(1, maxInspectEnd)) {
    if (token.startsWith("-")) continue;
    const matched = inspectToken(token);
    if (matched !== null) return matched;
  }
  return null;
}

/** Parses `ppid` from Linux `/proc/<pid>/stat` (`pid (comm) state ppid ...`). */
export function parseLinuxProcStatPpid(statContent: string): number | null {
  const closeParen = statContent.lastIndexOf(")");
  if (closeParen < 0) return null;
  const rest = statContent.slice(closeParen + 1).trim();
  const fields = rest.split(/\s+/);
  // fields[0] is process state, fields[1] is ppid
  const ppid = Number.parseInt(fields[1] ?? "", 10);
  return Number.isFinite(ppid) && ppid >= 0 ? ppid : null;
}

function isSelfOrDescendantFromMap(
  pid: number,
  selfPid: number,
  ppidByPid: ReadonlyMap<number, number>,
): boolean {
  if (pid === selfPid) return true;
  let current = pid;
  const visited = new Set<number>([pid]);
  for (let hop = 0; hop < MAX_ANCESTOR_HOPS; hop += 1) {
    const parent = ppidByPid.get(current);
    if (parent === undefined || parent <= 1 || visited.has(parent)) return false;
    if (parent === selfPid) return true;
    visited.add(parent);
    current = parent;
  }
  return false;
}

async function isLinuxProcessDescendantOf(
  pid: number,
  selfPid: number,
  procRoot: string,
  ppidCache: Map<number, number | null>,
): Promise<boolean> {
  if (pid === selfPid) return true;
  let current = pid;
  const visited = new Set<number>([pid]);
  for (let hop = 0; hop < MAX_ANCESTOR_HOPS; hop += 1) {
    let parent = ppidCache.get(current);
    if (parent === undefined) {
      try {
        const statText = await fsp.readFile(path.join(procRoot, String(current), "stat"), "utf8");
        parent = parseLinuxProcStatPpid(statText);
      } catch {
        parent = null;
      }
      ppidCache.set(current, parent);
    }
    if (parent === null || parent <= 1 || visited.has(parent)) return false;
    if (parent === selfPid) return true;
    visited.add(parent);
    current = parent;
  }
  return false;
}

export async function detectLinuxProcCliProcesses(
  deadlineMs: number,
  options?: { readonly procRoot?: string; readonly selfPid?: number },
): Promise<ReadonlyArray<RunningCliProcess>> {
  const procRoot = options?.procRoot ?? "/proc";
  const selfPid = options?.selfPid ?? process.pid;

  let entries: ReadonlyArray<string>;
  try {
    entries = await fsp.readdir(procRoot);
  } catch {
    return [];
  }

  const matched: Array<RunningCliProcess> = [];
  const ppidCache = new Map<number, number | null>();

  for (const name of entries) {
    if (Date.now() >= deadlineMs || matched.length >= MAX_MATCHED_PIDS) break;
    if (!/^\d+$/.test(name)) continue;
    const pid = Number.parseInt(name, 10);
    if (!Number.isFinite(pid) || pid === selfPid) continue;

    let argv: ReadonlyArray<string> = [];
    try {
      const handle = await fsp.open(path.join(procRoot, String(pid), "cmdline"), "r");
      try {
        const buf = Buffer.alloc(MAX_PROC_CMDLINE_BYTES);
        const { bytesRead } = await handle.read(buf, 0, MAX_PROC_CMDLINE_BYTES, 0);
        argv = buf
          .subarray(0, bytesRead)
          .toString("utf8")
          .split("\0")
          .filter((part) => part.length > 0);
      } finally {
        await handle.close().catch(() => undefined);
      }
    } catch {
      continue;
    }

    const provider = matchCliProviderFromCommand(argv);
    if (provider === null) continue;

    // Exclude child/descendant processes of the server (Uno Work's own agent harnesses)
    if (await isLinuxProcessDescendantOf(pid, selfPid, procRoot, ppidCache)) {
      continue;
    }

    try {
      const cwd = await fsp.readlink(path.join(procRoot, String(pid), "cwd"));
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

const defaultExecFile: ProcessExecFileFn = (file, args, options) =>
  execFileAsync(file, [...args], options);

export async function detectDarwinCliProcesses(
  timeoutMs: number,
  options?: {
    readonly execFileFn?: ProcessExecFileFn;
    readonly selfPid?: number;
  },
): Promise<ReadonlyArray<RunningCliProcess>> {
  const execFn = options?.execFileFn ?? defaultExecFile;
  const selfPid = options?.selfPid ?? process.pid;
  const halfTimeout = Math.max(300, Math.floor(timeoutMs / 2));

  let psOut = "";
  try {
    const { stdout } = await execFn("ps", ["-axww", "-o", "pid=,ppid=,command="], {
      timeout: halfTimeout,
      maxBuffer: 1024 * 1024,
    });
    psOut = stdout;
  } catch {
    return [];
  }

  const ppidByPid = new Map<number, number>();
  const candidates: Array<{ readonly pid: number; readonly provider: CliProviderKind }> = [];

  for (const line of psOut.split(/\r?\n/)) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line);
    if (!match) continue;
    const pid = Number.parseInt(match[1]!, 10);
    const ppid = Number.parseInt(match[2]!, 10);
    if (!Number.isFinite(pid) || !Number.isFinite(ppid)) continue;
    ppidByPid.set(pid, ppid);
    const provider = matchCliProviderFromCommand(match[3]!);
    if (provider !== null) {
      candidates.push({ pid, provider });
    }
  }

  const providerByPid = new Map<number, CliProviderKind>();
  for (const candidate of candidates) {
    if (providerByPid.size >= MAX_MATCHED_PIDS) break;
    if (isSelfOrDescendantFromMap(candidate.pid, selfPid, ppidByPid)) continue;
    providerByPid.set(candidate.pid, candidate.provider);
  }

  if (providerByPid.size === 0) return [];

  const pidArg = [...providerByPid.keys()].join(",");
  let lsofOut = "";
  try {
    const { stdout } = await execFn("lsof", ["-a", "-d", "cwd", "-Fn", "-p", pidArg], {
      timeout: halfTimeout,
      maxBuffer: 256 * 1024,
    });
    lsofOut = stdout;
  } catch (err) {
    // lsof exits with code 1 when one of the requested PIDs exited or is inaccessible,
    // while still writing valid records for the remaining PIDs to stdout.
    const execErr = err as { readonly stdout?: unknown; readonly killed?: unknown } | null;
    if (
      execErr &&
      execErr.killed !== true &&
      typeof execErr.stdout === "string" &&
      execErr.stdout.length > 0
    ) {
      lsofOut = execErr.stdout;
    } else {
      return [];
    }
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
