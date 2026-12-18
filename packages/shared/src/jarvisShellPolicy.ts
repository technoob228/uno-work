/**
 * jarvisShellPolicy — when the Quick Bar may run something on the Mac without
 * asking, and what must never reach a cloud model unredacted.
 *
 * Default-deny: only strictly read-only commands run silently. Reading files
 * in the home folder, dotfiles, `.env`, keys or keychains (`cat`, `grep`, `rg`,
 * `find`, `head`, …) always asks for one tap first, because the output goes to
 * a cloud model. `redactSecrets` scrubs anything that still looks like a
 * secret before text leaves the computer.
 *
 * Shared by the pill page and (optionally) the desktop main process so both
 * sides enforce the same rule.
 *
 * @module jarvisShellPolicy
 */
import type { DesktopComputerAction } from "@t3tools/contracts";

const IRREVERSIBLE_TARGET_RE =
  /\b(send|submit|delete|remove|trash|erase|pay|buy|purchase|checkout|confirm|deploy|publish|quit|close|sign\s*out|log\s*out|unsubscribe|reset|wipe)\b|отправ|удал|оплат|куп|закры|выйт|опублик|депло|сброс|подтверд/i;

/** Names that look like secrets wherever they appear in a path. */
const SENSITIVE_NAME_RE =
  /(?:^|[/\\])(?:\.env(?:\..*)?|id_rsa|id_ed25519|id_ecdsa|id_dsa|known_hosts|authorized_keys|credentials?(?:\.json)?|\.netrc|\.npmrc|\.pypirc|\.git-credentials|\.pgpass|\.htpasswd|secrets?(?:\.[a-z]+)?|.*\.(?:pem|key|p12|pfx|keystore|jks|kdbx|ovpn|gpg|asc))$|keychain|(?:^|[/\\_.-])(?:token|tokens|password|passwords|passwd|apikey|api_key|private)(?:[/\\_.-]|$)/i;

/** Commands that print file contents or search inside files. */
const CONTENT_READERS = new Set([
  "cat",
  "bat",
  "head",
  "tail",
  "less",
  "more",
  "grep",
  "egrep",
  "fgrep",
  "rg",
  "ag",
  "ack",
  "find",
  "tree",
  "strings",
  "xxd",
  "hexdump",
  "od",
  "jq",
  "cut",
  "sort",
  "uniq",
]);

const NO_FLAGS: ReadonlySet<string> = new Set();
const GREP_VALUE_FLAGS = new Set(["-e", "-m", "-A", "-B", "-C", "--regexp", "--max-count"]);
const FLAGS_WITH_VALUE: Readonly<Record<string, ReadonlySet<string>>> = {
  grep: GREP_VALUE_FLAGS,
  egrep: GREP_VALUE_FLAGS,
  fgrep: GREP_VALUE_FLAGS,
  rg: new Set(["-e", "-g", "--glob", "-t", "--type", "-m", "-A", "-B", "-C", "--max-count"]),
  find: new Set([
    "-name",
    "-iname",
    "-path",
    "-ipath",
    "-type",
    "-maxdepth",
    "-mindepth",
    "-mtime",
    "-size",
    "-newer",
  ]),
  head: new Set(["-n", "-c"]),
  tail: new Set(["-n", "-c"]),
  cut: new Set(["-d", "-f", "-c", "-b"]),
  sort: new Set(["-k", "-t"]),
  tree: new Set(["-L", "-I", "-P"]),
  jq: new Set(["--arg", "--argjson"]),
};

/** Readers that walk directories when given no path (cwd = home by default). */
const RECURSIVE_SEARCHERS = new Set(["rg", "ag", "ack", "find", "tree"]);

const SAFE_READONLY_SHELL_COMMANDS = new Set([
  "ls",
  "ll",
  "la",
  "pwd",
  "stat",
  "file",
  "wc",
  "head",
  "tail",
  "cat",
  "bat",
  "tree",
  "du",
  "df",
  "rg",
  "grep",
  "egrep",
  "fgrep",
  "cut",
  "sort",
  "uniq",
  "tr",
  "jq",
  "ps",
  "lsof",
  "pgrep",
  "uptime",
  "whoami",
  "id",
  "uname",
  "sw_vers",
  "hostname",
  "date",
  "cal",
  "which",
  "where",
  "type",
  "echo",
  "printf",
  "basename",
  "dirname",
  "realpath",
  "readlink",
  "md5",
  "shasum",
  "sha256sum",
  "ifconfig",
  "vm_stat",
]);

const VERSION_ONLY_RUNTIMES = new Set([
  "node",
  "bun",
  "deno",
  "python",
  "python3",
  "go",
  "rustc",
  "cargo",
  "swift",
  "ruby",
  "java",
  "javac",
  "clang",
  "gcc",
  "xcodebuild",
  "npm",
  "pnpm",
  "yarn",
]);

const SAFE_GIT_READONLY_SUBCOMMANDS = new Set([
  "status",
  "diff",
  "log",
  "show",
  "rev-parse",
  "ls-files",
  "ls-tree",
  "blame",
  "shortlog",
  "describe",
  "name-rev",
  "merge-base",
  "rev-list",
  "cat-file",
  "count-objects",
  "grep",
]);

const FORBIDDEN_GIT_BRANCH_FLAGS = new Set([
  "-d",
  "-D",
  "-m",
  "-M",
  "-c",
  "-C",
  "-f",
  "--delete",
  "--move",
  "--copy",
  "--force",
  "--set-upstream-to",
  "--unset-upstream",
  "--edit-description",
]);

const FORBIDDEN_FIND_FLAGS = new Set([
  "-delete",
  "-exec",
  "-execdir",
  "-ok",
  "-okdir",
  "-fprint",
  "-fprint0",
  "-fprintf",
  "-fls",
]);

function splitSafeShellSegments(command: string): string[] | null {
  const trimmed = command.trim();
  if (!trimmed || trimmed.length > 600 || trimmed.includes("\0") || /[\r\n]/.test(trimmed)) {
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
    if (ch === "\\" && next) {
      current += ch + next;
      i += 1;
      continue;
    }
    if (quote === '"') {
      if (ch === "`" || (ch === "$" && (next === "(" || next === "{"))) return null;
      if (ch === '"') quote = null;
      current += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }
    if (
      ch === ";" ||
      ch === ">" ||
      ch === "<" ||
      ch === "`" ||
      ch === "(" ||
      ch === ")" ||
      (ch === "$" && (next === "(" || next === "{"))
    ) {
      return null;
    }
    if (ch === "|") {
      const piece = current.trim();
      if (!piece) return null;
      segments.push(piece);
      current = "";
      if (next === "|") i += 1;
      continue;
    }
    if (ch === "&") {
      if (next !== "&") return null;
      const piece = current.trim();
      if (!piece) return null;
      segments.push(piece);
      current = "";
      i += 1;
      continue;
    }
    current += ch;
  }
  if (quote !== null) return null;
  const tail = current.trim();
  if (!tail) return null;
  segments.push(tail);
  return segments.length <= 6 ? segments : null;
}

function tokenizeShellSegment(segment: string): string[] | null {
  const tokens: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let hasToken = false;
  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i]!;
    const next = segment[i + 1] ?? "";
    if (quote === "'") {
      if (ch === "'") quote = null;
      else current += ch;
      continue;
    }
    if (ch === "\\" && next) {
      current += next;
      hasToken = true;
      i += 1;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') quote = null;
      else current += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current);
        current = "";
        hasToken = false;
      }
      continue;
    }
    current += ch;
    hasToken = true;
  }
  if (quote !== null) return null;
  if (hasToken) tokens.push(current);
  return tokens.length > 0 ? tokens : null;
}

function isReadOnlyGitSegment(args: readonly string[]): boolean {
  let idx = 0;
  while (idx < args.length) {
    const token = args[idx]!;
    if (token === "-C" || token === "--git-dir" || token === "--work-tree") {
      if (idx + 1 >= args.length) return false;
      idx += 2;
      continue;
    }
    if (token === "--no-pager" || token === "-P") {
      idx += 1;
      continue;
    }
    if (token.startsWith("-")) return false;
    break;
  }
  const sub = args[idx];
  if (!sub) return false;
  const rest = args.slice(idx + 1);
  if (sub === "grep" || sub === "show") {
    // Content reads inside the repo are fine; secrets by name are not.
    return !rest.some((arg) => SENSITIVE_NAME_RE.test(arg));
  }
  if (SAFE_GIT_READONLY_SUBCOMMANDS.has(sub)) return true;
  if (sub === "branch") {
    return rest.every((arg) => !FORBIDDEN_GIT_BRANCH_FLAGS.has(arg) && arg.startsWith("-"));
  }
  if (sub === "tag") {
    if (rest.length === 0) return true;
    return (
      rest.every((arg) => arg === "-l" || arg === "--list" || !arg.startsWith("-")) &&
      rest.some((arg) => arg === "-l" || arg === "--list")
    );
  }
  if (sub === "remote") {
    if (rest.length === 0) return true;
    return (
      rest[0] === "-v" || rest[0] === "--verbose" || rest[0] === "show" || rest[0] === "get-url"
    );
  }
  if (sub === "stash") return rest[0] === "list" || rest[0] === "show";
  if (sub === "config") {
    return (
      rest.length > 0 &&
      (rest[0] === "--get" || rest[0] === "--get-all" || rest[0] === "--list" || rest[0] === "-l")
    );
  }
  return false;
}

function isReadOnlyCurlSegment(args: readonly string[]): boolean {
  let hasHead = false;
  let hasUrl = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg.startsWith("@")) return false;
    if (arg === "-I" || arg === "--head") {
      hasHead = true;
      continue;
    }
    if (/^-[sSiILf]+$/.test(arg)) {
      if (arg.includes("I")) hasHead = true;
      continue;
    }
    if (arg === "--max-time" || arg === "-m" || arg === "--connect-timeout") {
      if (i + 1 >= args.length) return false;
      i += 1;
      continue;
    }
    if (arg === "--silent" || arg === "--location" || arg === "--fail" || arg === "--show-error") {
      continue;
    }
    if (arg.startsWith("-")) return false;
    if (/^https?:\/\//i.test(arg)) {
      hasUrl = true;
      continue;
    }
    return false;
  }
  return hasHead && hasUrl;
}

/** Is this path (as typed) the home folder, outside a project, a dotfile or a secret? */
export function isSensitiveShellPath(arg: string): boolean {
  const a = arg.trim();
  if (!a) return false;
  if (SENSITIVE_NAME_RE.test(a)) return true;
  if (a === "~" || a.startsWith("~/") || a.startsWith("$HOME") || a.startsWith("${HOME}"))
    return true;
  // Absolute paths can point anywhere in the home folder or the system.
  if (a.startsWith("/")) return true;
  // Dotfiles / dot-folders (".ssh", "foo/.config"), but not "." or "..".
  return a.split(/[/\\]/).some((part) => part.startsWith(".") && part !== "." && part !== "..");
}

function isHomeLevelCwd(cwd: string | undefined): boolean {
  const c = cwd?.trim();
  if (!c) return true; // the desktop runs commands in the home folder by default
  if (c === "~" || c === "~/" || c === "$HOME") return true;
  if (/^\/Users\/[^/]+\/?$/.test(c) || /^\/home\/[^/]+\/?$/.test(c) || c === "/") return true;
  return isSensitiveShellPath(c) && !/^(?:~\/|\/Users\/[^/]+\/|\/home\/[^/]+\/)[^.]/.test(c);
}

/** File-reading commands over the home folder, dotfiles or secrets need one tap first. */
function readsSensitiveContent(
  cmd: string,
  args: readonly string[],
  cwd: string | undefined,
  readsStdin: boolean,
): boolean {
  if (!CONTENT_READERS.has(cmd)) return false;
  const valueFlags = FLAGS_WITH_VALUE[cmd] ?? NO_FLAGS;
  const pathArgs: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg.startsWith("-")) {
      // `grep -e PATTERN` / `find -name X` / `head -n 20`: the next token is not a path.
      if (valueFlags.has(arg)) i += 1;
      continue;
    }
    pathArgs.push(arg);
  }
  if (pathArgs.some((arg) => isSensitiveShellPath(arg))) return true;
  const homeLevel = isHomeLevelCwd(cwd);
  if (!homeLevel) return false;
  // Running in the home folder: any explicit file read, or a recursive search, is "over ~".
  const recursiveGrep =
    (cmd === "grep" || cmd === "egrep" || cmd === "fgrep") &&
    args.some((arg) => /^-[a-zA-Z]*[rR]/.test(arg) || arg === "--recursive");
  if (!readsStdin && (RECURSIVE_SEARCHERS.has(cmd) || recursiveGrep)) return true;
  const firstIsPattern =
    cmd === "grep" ||
    cmd === "egrep" ||
    cmd === "fgrep" ||
    cmd === "jq" ||
    cmd === "rg" ||
    cmd === "ag";
  const files = firstIsPattern ? pathArgs.slice(1) : pathArgs;
  return files.length > 0;
}

function isReadOnlyShellSegment(
  segment: string,
  cwd: string | undefined,
  isFirst: boolean,
): boolean {
  const tokens = tokenizeShellSegment(segment);
  if (!tokens || tokens.length === 0) return false;
  const cmd = tokens[0]!;
  if (cmd.includes("=") || cmd.includes("/") || !/^[a-z0-9._-]+$/i.test(cmd)) return false;
  const args = tokens.slice(1);
  if (args.some((arg) => SENSITIVE_NAME_RE.test(arg))) return false;
  // Pipeline readers after the first command read stdin unless given files.
  if (readsSensitiveContent(cmd, args, cwd, !isFirst)) return false;
  if (cmd === "git") return isReadOnlyGitSegment(args);
  if (cmd === "curl") return isReadOnlyCurlSegment(args);
  if (cmd === "find") return !args.some((arg) => FORBIDDEN_FIND_FLAGS.has(arg));
  if (cmd === "sort") return !args.some((arg) => arg === "-o" || arg.startsWith("--output"));
  if (cmd === "sysctl") return !args.some((arg) => arg === "-w" || arg.includes("="));
  if (cmd === "brew") {
    return (
      args.length > 0 &&
      (args[0] === "list" ||
        args[0] === "info" ||
        args[0] === "outdated" ||
        args[0] === "--version" ||
        args[0] === "-v")
    );
  }
  if (cmd === "gh") {
    if (args.length === 1 && (args[0] === "--version" || args[0] === "status")) return true;
    if (args[0] === "auth" && args[1] === "status") return true;
    if (
      (args[0] === "pr" || args[0] === "issue" || args[0] === "run") &&
      (args[1] === "list" || args[1] === "status" || args[1] === "view")
    ) {
      return true;
    }
    return args[0] === "repo" && args[1] === "view";
  }
  if (VERSION_ONLY_RUNTIMES.has(cmd)) {
    return (
      args.length === 1 &&
      (args[0] === "-v" || args[0] === "-V" || args[0] === "--version" || args[0] === "version")
    );
  }
  return SAFE_READONLY_SHELL_COMMANDS.has(cmd);
}

/**
 * `true` ONLY for strictly read-only commands that also stay away from the
 * home folder's files, dotfiles and secrets. `cwd` is where the command runs
 * (the desktop default is the home folder).
 */
export function isReadOnlyShellCommand(command: string, cwd?: string): boolean {
  const segments = splitSafeShellSegments(command);
  if (!segments) return false;
  return segments.every((segment, index) => isReadOnlyShellSegment(segment, cwd, index === 0));
}

/**
 * `true` when the command reads files in the home folder, dotfiles, `.env`,
 * keys or other secrets — the reads that need one tap. The desktop main process
 * uses it to label its own check the same way the pill does.
 */
export function shellCommandReadsPrivateFiles(command: string, cwd?: string): boolean {
  const segments = splitSafeShellSegments(command);
  if (!segments) return false;
  return segments.some((segment, index) => {
    const tokens = tokenizeShellSegment(segment);
    if (!tokens || tokens.length === 0) return false;
    const cmd = tokens[0]!;
    const args = tokens.slice(1);
    if (args.some((arg) => SENSITIVE_NAME_RE.test(arg))) return true;
    return readsSensitiveContent(cmd, args, cwd, index !== 0);
  });
}

/** Irreversible or sensitive actions always ask, even if the model forgot `confirm`. */
export function requiresActionConfirmation(action: DesktopComputerAction): boolean {
  if (action.confirm === true) return true;
  switch (action.type) {
    case "open_app":
    case "focus_window":
    case "open_url":
    case "highlight_element":
    case "clear_annotations":
      return false;
    case "run_shell":
      return !isReadOnlyShellCommand(action.command, action.cwd);
    case "click_element":
      return IRREVERSIBLE_TARGET_RE.test(action.target);
    case "press_key": {
      const key = action.key.trim().toLowerCase();
      const mods = new Set(action.modifiers ?? []);
      if (key === "return" || key === "enter") return true;
      return (
        mods.has("command") &&
        (key === "q" || key === "w" || key === "backspace" || key === "delete")
      );
    }
    case "type_text":
      return action.text.includes("\n");
  }
}

// ---------------------------------------------------------------------------
// Redaction: nothing secret-looking leaves the computer
// ---------------------------------------------------------------------------

const REDACTIONS: ReadonlyArray<readonly [RegExp, string]> = [
  [
    /\b([A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|PWD|CREDENTIALS?|PRIVATE)[A-Z0-9_]*)(\s*[=:]\s*)(["']?)[^\s"'[\]]{4,}\3/gi,
    "$1$2[hidden]",
  ],
  [
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g,
    "[private key hidden]",
  ],
  [/\b(?:sk|pk|rk)-(?:or-v1-|ant-|proj-|live-|test-)?[A-Za-z0-9_-]{16,}\b/g, "[key hidden]"],
  [/\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}\b/g, "[token hidden]"],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}\b/g, "[token hidden]"],
  [/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, "[key hidden]"],
  [/\bAIza[0-9A-Za-z_-]{30,}\b/g, "[key hidden]"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "[token hidden]"],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{16,}/gi, "$1 [token hidden]"],
  [/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/:@]+:[^\s/@]+@/gi, "$1[credentials hidden]@"],
  [/\b[A-Za-z0-9+/]{40,}={0,2}(?![A-Za-z0-9+/=])/g, "[long secret-like value hidden]"],
];

/** Scrubs keys, tokens, passwords and private keys out of text bound for a cloud model. */
export function redactSecrets(text: string): string {
  let out = text;
  for (const [re, replacement] of REDACTIONS) out = out.replace(re, replacement);
  return out;
}
