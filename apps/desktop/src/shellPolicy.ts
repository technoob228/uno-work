/**
 * Main-process policy for shell commands the Quick Bar asks to run (`run_shell`).
 *
 * The page has its own check, but the page is web content: the main process must
 * not trust it. Default deny:
 * - `allow`: clearly read-only and not looking at private files;
 * - `confirm-sensitive`: read-only, but reads home dotfiles, `.env`, keys or
 *   searches the whole home folder → runs only after a native macOS dialog;
 * - `confirm-change`: anything else (writes, installs, network, unknown tools,
 *   shell tricks) → runs only after a native macOS dialog.
 *
 * Commands run with a minimal environment (`buildShellEnv`): no app tokens.
 *
 * @module shellPolicy
 */
import * as ChildProcess from "node:child_process";
import * as FS from "node:fs";
import * as Path from "node:path";

import {
  hasUnsafeShellChars,
  isSafeProjectCwd,
  isSensitiveShellPath,
  parseReadOnlyShellCommand,
  shellCommandReadsPrivateFiles,
} from "@t3tools/shared/jarvisShellPolicy";

export interface AllowedShellSegment {
  readonly command: string;
  readonly args: readonly string[];
}

export type ShellPolicyDecision =
  | {
      readonly kind: "allow";
      /** Parsed command segments ready for direct (no-shell) execution. */
      readonly segments: readonly AllowedShellSegment[];
      /** Canonicalized realpath of the execution working directory. */
      readonly resolvedCwd: string;
    }
  | { readonly kind: "confirm-sensitive"; readonly reason: string }
  | { readonly kind: "confirm-change"; readonly reason: string };

export interface ShellPolicyContext {
  readonly cwd: string;
  readonly home: string;
  /**
   * Selected project root directory.
   * For silent execution (`allow`), `cwd` and every path argument must resolve
   * via `realpath` inside `realpath(projectRoot)`.
   */
  readonly projectRoot?: string | null | undefined;
}

type OwnShellDecision =
  | { readonly kind: "allow" }
  | { readonly kind: "confirm-sensitive"; readonly reason: string }
  | { readonly kind: "confirm-change"; readonly reason: string };

const READ_ONLY_COMMANDS: ReadonlySet<string> = new Set([
  "ls",
  "pwd",
  "whoami",
  "id",
  "date",
  "cal",
  "uname",
  "sw_vers",
  "hostname",
  "uptime",
  "df",
  "du",
  "which",
  "type",
  "echo",
  "printf",
  "cat",
  "head",
  "tail",
  "wc",
  "grep",
  "egrep",
  "fgrep",
  "rg",
  "find",
  "mdfind",
  "stat",
  "file",
  "ps",
  "pgrep",
  "sort",
  "uniq",
  "cut",
  "tr",
  "nl",
  "column",
  "basename",
  "dirname",
  "realpath",
  "tree",
  "system_profiler",
  "vm_stat",
  "pmset",
  "ioreg",
  "sysctl",
  "git",
  "brew",
  "node",
  "npm",
  "bun",
  "python3",
  "python",
  "go",
  "rustc",
  "cargo",
  "curl",
  "jq",
  "lsof",
  "netstat",
  "ifconfig",
  "networksetup",
  "scutil",
  "defaults",
  "env",
  "printenv",
]);

/** Runtimes: only `--version`-style calls are read-only. */
const VERSION_ONLY: ReadonlySet<string> = new Set([
  "node",
  "npm",
  "bun",
  "python3",
  "python",
  "go",
  "rustc",
  "cargo",
]);

const SAFE_GIT_SUBCOMMANDS: ReadonlySet<string> = new Set([
  "status",
  "log",
  "diff",
  "show",
  "branch",
  "rev-parse",
  "ls-files",
  "remote",
  "describe",
  "shortlog",
  "blame",
  "tag",
]);

const FORBIDDEN_FIND_FLAGS: ReadonlySet<string> = new Set([
  "-exec",
  "-execdir",
  "-ok",
  "-okdir",
  "-delete",
  "-fprint",
  "-fprint0",
  "-fprintf",
  "-fls",
]);

/** Commands that walk a whole tree (dangerous over the home folder). */
const RECURSIVE_COMMANDS: ReadonlySet<string> = new Set(["rg", "find", "mdfind", "du", "tree"]);

const SECRET_NAME_RE =
  /(^|\/)(\.env(\..*)?|\.netrc|\.npmrc|\.pypirc|\.git-credentials|credentials(\.json)?|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|known_hosts|authorized_keys|[^/]*\.(pem|key|p12|pfx|kdbx|keychain|keychain-db|ovpn|asc|gpg))$/i;
const SECRET_WORD_RE = /(secret|token|passw|private[-_]?key|api[-_]?key|keychain|wallet)/i;

function trimAsciiSpaces(value: string): string {
  return value.replace(/^ +| +$/g, "");
}

function splitSegments(command: string): string[] | null {
  if (hasUnsafeShellChars(command)) return null;
  const trimmed = trimAsciiSpaces(command);
  if (!trimmed || trimmed.length > 600) {
    return null;
  }
  const segments: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i]!;
    const next = trimmed[i + 1] ?? "";
    if (quote === "'") {
      if (ch === "'") quote = null;
      current += ch;
      continue;
    }
    if (quote === '"') {
      if (ch === "`" || ch === "$") return null;
      if (ch === '"') quote = null;
      current += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }
    // Redirects, subshells, substitution, variables, background jobs, `;`.
    if (";<>`()${}".includes(ch)) return null;
    if (ch === "|" || ch === "&") {
      if (ch === "&" && next !== "&") return null;
      const piece = trimAsciiSpaces(current);
      if (!piece) return null;
      segments.push(piece);
      current = "";
      if (next === ch) i += 1;
      continue;
    }
    current += ch;
  }
  if (quote !== null) return null;
  const tail = trimAsciiSpaces(current);
  if (!tail) return null;
  segments.push(tail);
  return segments.length <= 6 ? segments : null;
}

function tokenize(segment: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let has = false;
  for (const ch of segment) {
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      has = true;
      continue;
    }
    if (ch === " ") {
      if (has) tokens.push(current);
      current = "";
      has = false;
      continue;
    }
    current += ch;
    has = true;
  }
  if (has) tokens.push(current);
  return tokens;
}

function expandHome(arg: string, home: string): string {
  if (arg === "~") return home;
  if (arg.startsWith("~/")) return Path.join(home, arg.slice(2));
  return arg;
}

function isUnderOrEqual(child: string, parent: string): boolean {
  const rel = Path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !Path.isAbsolute(rel));
}

/** True when a path argument points at something private. */
function isSensitivePath(rawArg: string, cwd: string, home: string): boolean {
  if (rawArg.startsWith("-")) {
    const eq = rawArg.indexOf("=");
    return eq > 0 ? isSensitivePath(rawArg.slice(eq + 1), cwd, home) : false;
  }
  if (rawArg.startsWith("~") && rawArg !== "~" && !rawArg.startsWith("~/")) return true; // ~otheruser
  const expanded = expandHome(rawArg, home);
  const absolute = Path.resolve(cwd, expanded);
  if (SECRET_NAME_RE.test(absolute) || SECRET_WORD_RE.test(rawArg)) return true;
  if (isUnderOrEqual(absolute, home)) {
    const rel = Path.relative(home, absolute);
    // Any dot-folder or dotfile inside home (~/.ssh, ~/.aws, ~/.zshrc, ~/.config …).
    if (rel.split(Path.sep).some((part) => part.startsWith(".") && part !== "." && part !== "..")) {
      return true;
    }
    // Other people's homes and the Keychain/Library internals.
    if (
      rel.startsWith(`Library${Path.sep}Keychains`) ||
      rel.startsWith(`Library${Path.sep}Cookies`)
    ) {
      return true;
    }
  } else if (absolute.startsWith("/Users/") || absolute.startsWith("/private/var/root")) {
    return true;
  }
  return false;
}

function isWholeTree(rawArg: string, cwd: string, home: string): boolean {
  const absolute = Path.resolve(cwd, expandHome(rawArg, home));
  return absolute === home || absolute === "/" || absolute === "/Users";
}

function hasRecursiveFlag(cmd: string, args: readonly string[]): boolean {
  if (RECURSIVE_COMMANDS.has(cmd)) return true;
  if (cmd === "grep" || cmd === "egrep" || cmd === "fgrep") {
    return args.some((arg) => /^-[a-zA-Z]*[rR]/.test(arg) || arg === "--recursive");
  }
  if (cmd === "ls") return args.some((arg) => /^-[a-zA-Z]*R/.test(arg));
  return false;
}

function classifySegment(segment: string, cwd: string, home: string): OwnShellDecision {
  const tokens = tokenize(segment);
  const cmd = tokens[0] ?? "";
  const args = tokens.slice(1);
  const change = (reason: string): OwnShellDecision => ({ kind: "confirm-change", reason });
  if (!/^[a-z0-9._-]+$/i.test(cmd) || !READ_ONLY_COMMANDS.has(cmd)) {
    return change(`\`${cmd || segment}\` can change things on your Mac`);
  }
  if (VERSION_ONLY.has(cmd)) {
    const ok = args.length === 1 && ["-v", "-V", "--version", "version"].includes(args[0] ?? "");
    return ok ? { kind: "allow" } : change(`\`${cmd}\` runs code`);
  }
  if (cmd === "git") {
    const sub = args.find((arg) => !arg.startsWith("-"));
    if (args.some((arg) => arg === "-c" || arg.startsWith("--exec-path") || arg === "--output")) {
      return change("git options that run or write things");
    }
    if (sub === "config") {
      return { kind: "confirm-sensitive", reason: "git settings can hold passwords" };
    }
    if (!sub || !SAFE_GIT_SUBCOMMANDS.has(sub))
      return change(`\`git ${sub ?? ""}\` changes the repo`);
    if (sub === "branch" || sub === "tag" || sub === "remote") {
      const rest = args.slice(args.indexOf(sub) + 1);
      const listing =
        rest.every(
          (arg) =>
            arg.startsWith("-") && !/^-(d|D|m|M|c|C|f)$|^--(delete|move|copy|force)/.test(arg),
        ) ||
        (sub === "remote" && (rest[0] === "-v" || rest[0] === "show" || rest[0] === "get-url"));
      if (!listing) return change(`\`git ${sub}\` with arguments changes the repo`);
    }
  }
  if (
    cmd === "brew" &&
    !["list", "info", "outdated", "--version", "config", "doctor"].includes(args[0] ?? "")
  ) {
    return change("brew changes installed software");
  }
  if (cmd === "curl") {
    const headOnly = args.some(
      (arg) => arg === "-I" || arg === "--head" || /^-[a-zA-Z]*I/.test(arg),
    );
    const writes = args.some((arg) =>
      /^-(o|O|d|F|T|X|K|u|b|c)$|^--(output|data|form|upload|request|user|cookie|config)/.test(arg),
    );
    if (!headOnly || writes) return change("network request that sends or saves data");
  }
  if (cmd === "find" && args.some((arg) => FORBIDDEN_FIND_FLAGS.has(arg))) {
    return change("find that runs or deletes");
  }
  if (cmd === "sort" && args.some((arg) => arg === "-o" || arg.startsWith("--output"))) {
    return change("sort that writes a file");
  }
  if (cmd === "sysctl" && args.some((arg) => arg === "-w" || arg.includes("="))) {
    return change("changes a system setting");
  }
  if (cmd === "defaults" && args[0] !== "read" && args[0] !== "domains") {
    return change("changes app settings");
  }
  if (
    (cmd === "networksetup" || cmd === "pmset" || cmd === "scutil") &&
    args.some((arg) => /^-set|^--set/.test(arg))
  ) {
    return change("changes a system setting");
  }

  if (args.some((arg) => isSensitivePath(arg, cwd, home))) {
    return {
      kind: "confirm-sensitive",
      reason: "it reads private files (keys, passwords, settings)",
    };
  }
  if (cmd === "mdfind") {
    return { kind: "confirm-sensitive", reason: "it searches every file on the Mac" };
  }
  if (hasRecursiveFlag(cmd, args)) {
    const positional = args.filter((arg) => !arg.startsWith("-"));
    // grep/rg: the first word is the pattern; find: the first word is the folder.
    const isSearch = cmd === "rg" || cmd === "grep" || cmd === "egrep" || cmd === "fgrep";
    const paths = isSearch
      ? positional.slice(1)
      : cmd === "find"
        ? positional.slice(0, 1)
        : positional;
    // No folder given → it walks the working folder.
    const searchRoots = paths.length > 0 ? paths : ["."];
    if (searchRoots.some((root) => isWholeTree(root, cwd, home))) {
      return { kind: "confirm-sensitive", reason: "it searches your whole home folder" };
    }
  }
  const readsFiles = cmd === "cat" || cmd === "head" || cmd === "tail" || cmd === "grep";
  const globsHome = args.some(
    (arg) => /[*?]/.test(arg) && Path.resolve(cwd, Path.dirname(expandHome(arg, home))) === home,
  );
  if (readsFiles && globsHome) {
    return { kind: "confirm-sensitive", reason: "it reads many files in your home folder" };
  }
  return { kind: "allow" };
}

function safeRealpath(targetPath: string): string | null {
  try {
    return FS.realpathSync(targetPath);
  } catch {
    return null;
  }
}

function safeRealpathDir(targetPath: string): string | null {
  const resolved = safeRealpath(targetPath);
  if (!resolved) return null;
  try {
    return FS.statSync(resolved).isDirectory() ? resolved : null;
  } catch {
    return null;
  }
}

function isAllowedRealProjectRoot(realProjectRoot: string, realHome: string): boolean {
  if (isUnderOrEqual(realHome, realProjectRoot)) return false;
  if (!isSafeProjectCwd(realProjectRoot)) return false;
  if (isUnderOrEqual(realProjectRoot, realHome)) {
    const rel = Path.relative(realHome, realProjectRoot);
    if (
      rel.startsWith(`Library${Path.sep}Keychains`) ||
      rel.startsWith(`Library${Path.sep}Cookies`)
    ) {
      return false;
    }
    return true;
  }
  if (
    realProjectRoot.startsWith("/Users/") ||
    realProjectRoot.startsWith("/home/") ||
    realProjectRoot.startsWith("/private/var/root")
  ) {
    return false;
  }
  return true;
}

function isSensitiveRealTarget(
  realTarget: string,
  realProjectRoot: string,
  realHome: string,
): boolean {
  if (!isUnderOrEqual(realTarget, realProjectRoot)) return true;
  if (SECRET_NAME_RE.test(realTarget)) return true;
  const relFromProject = Path.relative(realProjectRoot, realTarget);
  if (relFromProject !== "") {
    if (
      relFromProject
        .split(Path.sep)
        .some((part) => part.startsWith(".") && part !== "." && part !== "..")
    ) {
      return true;
    }
    if (SECRET_WORD_RE.test(relFromProject)) return true;
    if (isSensitiveShellPath(relFromProject, realProjectRoot)) return true;
  }
  if (isUnderOrEqual(realTarget, realHome)) {
    const relFromHome = Path.relative(realHome, realTarget);
    if (
      relFromHome
        .split(Path.sep)
        .some((part) => part.startsWith(".") && part !== "." && part !== "..")
    ) {
      return true;
    }
    if (
      relFromHome.startsWith(`Library${Path.sep}Keychains`) ||
      relFromHome.startsWith(`Library${Path.sep}Cookies`)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * The main process's verdict. It is this file's own check joined with the pill's
 * shared rule (`@t3tools/shared/jarvisShellPolicy`) plus disk `realpath` verification
 * against the selected project root: whatever the pill would ask a tap for, or any
 * working directory / path argument whose real target escapes or cannot be verified
 * inside the selected project root, requires user confirmation.
 */
export function classifyShellCommand(
  command: string,
  context: ShellPolicyContext,
): ShellPolicyDecision {
  const own = classifyOwn(command, context);
  if (own.kind !== "allow") return own;
  const parsedSegments = parseReadOnlyShellCommand(command, context.cwd);
  if (!parsedSegments) {
    return shellCommandReadsPrivateFiles(command, context.cwd)
      ? {
          kind: "confirm-sensitive",
          reason: "it reads files in your home folder, settings or keys",
        }
      : { kind: "confirm-change", reason: "it is not on the read-only list" };
  }

  const rawProjectRoot = context.projectRoot?.trim();
  if (!rawProjectRoot) {
    return {
      kind: "confirm-change",
      reason: "no project folder is selected",
    };
  }
  const realHome = safeRealpath(context.home) ?? Path.resolve(context.home);
  const expandedProjectRoot = expandHome(rawProjectRoot, realHome);
  const realProjectRoot = safeRealpathDir(expandedProjectRoot);
  if (!realProjectRoot || !isAllowedRealProjectRoot(realProjectRoot, realHome)) {
    return {
      kind: "confirm-change",
      reason: "the selected project folder could not be verified",
    };
  }

  const expandedCwd = expandHome(context.cwd.trim(), realHome);
  const realCwd = safeRealpathDir(expandedCwd);
  if (!realCwd) {
    return {
      kind: "confirm-change",
      reason: "the working directory does not exist",
    };
  }
  if (!isUnderOrEqual(realCwd, realProjectRoot)) {
    return {
      kind: "confirm-change",
      reason: "the working directory is outside the selected project",
    };
  }
  if (isSensitiveRealTarget(realCwd, realProjectRoot, realHome)) {
    return {
      kind: "confirm-sensitive",
      reason: "the working directory points to a hidden or private folder",
    };
  }

  const allowedSegments: AllowedShellSegment[] = [];
  for (const segment of parsedSegments) {
    let segmentBase = realCwd;
    const resolvedArgs = [...segment.args];
    for (const pathArg of segment.pathArgs) {
      const tildeExpanded =
        pathArg.unquoted && (pathArg.raw === "~" || pathArg.raw.startsWith("~/"))
          ? expandHome(pathArg.raw, realHome)
          : pathArg.raw;
      const candidate = Path.resolve(segmentBase, tildeExpanded);
      const realTarget = safeRealpath(candidate);
      if (!realTarget) {
        return {
          kind: "confirm-change",
          reason: "a path argument does not exist or could not be resolved",
        };
      }
      if (!isUnderOrEqual(realTarget, realProjectRoot)) {
        return {
          kind: "confirm-sensitive",
          reason: "a path argument resolves outside the selected project folder",
        };
      }
      if (isSensitiveRealTarget(realTarget, realProjectRoot, realHome)) {
        return {
          kind: "confirm-sensitive",
          reason: "a path argument resolves to a hidden or private file",
        };
      }
      if (pathArg.changesSegmentCwd) {
        const realDir = safeRealpathDir(realTarget);
        if (!realDir) {
          return {
            kind: "confirm-change",
            reason: "a working directory argument is not a directory",
          };
        }
        segmentBase = realDir;
      }
      if (tildeExpanded !== pathArg.raw) {
        resolvedArgs[pathArg.argIndex] = tildeExpanded;
      }
    }
    allowedSegments.push({ command: segment.command, args: resolvedArgs });
  }

  return { kind: "allow", segments: allowedSegments, resolvedCwd: realCwd };
}

function classifyOwn(
  command: string,
  context: { readonly cwd: string; readonly home: string },
): OwnShellDecision {
  const segments = splitSegments(command);
  if (!segments) {
    return {
      kind: "confirm-change",
      reason: "it uses shell features (redirects, variables, subshells) that can do anything",
    };
  }
  let sensitive: OwnShellDecision | null = null;
  for (const segment of segments) {
    const decision = classifySegment(segment, context.cwd, context.home);
    if (decision.kind === "confirm-change") return decision;
    if (decision.kind === "confirm-sensitive") sensitive ??= decision;
  }
  return sensitive ?? { kind: "allow" };
}

export interface RunAllowedShellOptions {
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly timeoutMs: number;
  readonly maxBufferBytes: number;
}

export interface RunAllowedShellResult {
  readonly stdout: string;
  readonly stderr: string;
}

interface ShellPipelineError extends Error {
  readonly stdout?: string;
  readonly stderr?: string;
  readonly killed?: boolean;
  readonly code?: number | string | null;
}

/**
 * Executes policy-approved parsed command segments directly without invoking a shell
 * (`shell: false`). Single commands run directly; multi-segment pipes are wired in Node.
 */
export function runAllowedShellSegments(
  segments: readonly AllowedShellSegment[],
  options: RunAllowedShellOptions,
): Promise<RunAllowedShellResult> {
  if (segments.length === 0) {
    return Promise.reject(new Error("Empty shell command."));
  }
  return new Promise<RunAllowedShellResult>((resolve, reject) => {
    const children: ChildProcess.ChildProcess[] = [];
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let settled = false;
    let timedOut = false;
    let maxBufferExceeded = false;
    let spawnError: NodeJS.ErrnoException | null = null;
    const exits: Array<{ code: number | null; signal: NodeJS.Signals | null } | undefined> =
      Array.from({ length: segments.length });
    let remaining = segments.length;

    const killAll = (): void => {
      for (const child of children) {
        if (child.exitCode === null && child.signalCode === null && !child.killed) {
          try {
            child.kill("SIGKILL");
          } catch {
            // ignore kill errors on already-exited processes
          }
        }
      }
    };

    const fail = (message: string, extra?: Partial<ShellPipelineError>): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      killAll();
      const err = Object.assign(new Error(message), {
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
        ...extra,
      }) as ShellPipelineError;
      reject(err);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      fail("Command timed out.", { killed: true });
    }, options.timeoutMs);

    const finishOne = (): void => {
      remaining -= 1;
      if (remaining > 0 || settled) return;
      clearTimeout(timer);
      if (timedOut || maxBufferExceeded) return;
      const stdout = Buffer.concat(stdoutChunks).toString("utf8");
      const stderr = Buffer.concat(stderrChunks).toString("utf8");
      if (spawnError) {
        fail(spawnError.message, { code: spawnError.code ?? 1 });
        return;
      }
      const lastExit = exits[segments.length - 1];
      if (!lastExit || lastExit.code !== 0) {
        const msg =
          stderr.trim() ||
          `Command exited with code ${lastExit?.code ?? lastExit?.signal ?? "unknown"}.`;
        fail(msg, { code: lastExit?.code ?? lastExit?.signal ?? 1 });
        return;
      }
      settled = true;
      resolve({ stdout, stderr });
    };

    for (let i = 0; i < segments.length; i += 1) {
      const seg = segments[i]!;
      let child: ChildProcess.ChildProcess;
      try {
        child = ChildProcess.spawn(seg.command, [...seg.args], {
          cwd: options.cwd,
          env: options.env,
          stdio: [i === 0 ? "ignore" : "pipe", "pipe", "pipe"],
          shell: false,
        });
      } catch (error) {
        fail(error instanceof Error ? error.message : String(error));
        return;
      }
      children.push(child);

      let done = false;
      const markDone = (code: number | null, signal: NodeJS.Signals | null): void => {
        if (done) return;
        done = true;
        exits[i] = { code, signal };
        finishOne();
      };

      child.once("error", (err: NodeJS.ErrnoException) => {
        spawnError ??= err;
        markDone(null, null);
      });
      child.once("close", (code, signal) => {
        markDone(code, signal);
      });

      child.stderr?.on("data", (chunk: Buffer) => {
        if (settled) return;
        stderrBytes += chunk.length;
        if (stderrBytes > options.maxBufferBytes) {
          maxBufferExceeded = true;
          fail("Command stderr maxBuffer length exceeded.");
          return;
        }
        stderrChunks.push(chunk);
      });

      if (i === segments.length - 1) {
        child.stdout?.on("data", (chunk: Buffer) => {
          if (settled) return;
          stdoutBytes += chunk.length;
          if (stdoutBytes > options.maxBufferBytes) {
            maxBufferExceeded = true;
            fail("Command stdout maxBuffer length exceeded.");
            return;
          }
          stdoutChunks.push(chunk);
        });
      }
    }

    for (let i = 0; i < children.length - 1; i += 1) {
      const upstream = children[i]!;
      const downstream = children[i + 1]!;
      if (upstream.stdout && downstream.stdin) {
        downstream.stdin.on("error", () => {
          // EPIPE when downstream closes early (e.g. `head -n 3`) is expected.
        });
        upstream.stdout.on("error", () => {
          // ignore pipe teardown errors
        });
        upstream.stdout.pipe(downstream.stdin);
      }
    }
  });
}

const PASS_THROUGH_ENV = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TMPDIR",
];

/** The command's environment: enough to find tools, nothing of the app's tokens. */
export function buildShellEnv(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { SHELL: "/bin/zsh", TERM: "dumb" };
  for (const key of PASS_THROUGH_ENV) {
    const value = source[key];
    if (typeof value === "string" && value.length > 0) env[key] = value;
  }
  env.PATH ??= "/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin";
  return env;
}
