/**
 * jarvisShellPolicy — when the Quick Bar may run something on the Mac without
 * asking, and what must never reach a cloud model unredacted.
 *
 * Default-deny: only strictly read-only commands where the command name, every
 * flag (and flag value), and the positional argument count and shape match an
 * explicit per-command allowlist may run silently. Any path argument is
 * canonically normalized (without disk access, rejecting `..` traversal and
 * symlink-escape patterns) and must stay strictly inside the project directory.
 * Redirections, command/variable substitutions, `;`, `&&`, `||`, and pipes into
 * non-allowlisted commands always require confirmation.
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

const SYSTEM_ROOT_DIRS = new Set([
  "etc",
  "var",
  "private",
  "System",
  "Library",
  "usr",
  "bin",
  "sbin",
  "dev",
  "proc",
  "sys",
  "root",
  "boot",
  "Volumes",
]);

const POSITIVE_INT_RE = /^[1-9]\d{0,5}$/;
const NON_NEG_INT_RE = /^\d{1,6}$/;
const SIGNED_INT_RE = /^[+-]?\d{1,6}$/;
const SAFE_COMMAND_NAME_RE = /^[a-zA-Z0-9._-]+$/;
const SAFE_GIT_REF_RE = /^[A-Za-z0-9._/^~:@{}-]+$/;
const SAFE_RANGE_RE = /^[0-9,-]+$/;
const SAFE_SORT_KEY_RE = /^[0-9]+(?:\.[0-9]+)?[bdfghinRrV]*(?:,[0-9]+(?:\.[0-9]+)?[bdfghinRrV]*)?$/;
const SAFE_PS_COLS_RE = /^[a-zA-Z0-9_,=%-]+$/;
const SAFE_LSOF_NET_RE = /^(?:(?:4|6)?(?:tcp|udp))?(?::\d{1,5}(?:-\d{1,5})?)?$/i;
const SAFE_PID_LIST_RE = /^\d+(?:,\d+)*$/;
const SAFE_IFACE_RE = /^[a-zA-Z0-9]+$/;
const SAFE_PACKAGE_NAME_RE = /^[a-zA-Z0-9@._+-]+$/;
const SAFE_GH_JSON_FIELDS_RE = /^[a-zA-Z0-9_,]+$/;
const SAFE_GIT_FORMAT_RE = /^[a-zA-Z0-9%:_.,/@()[\]{} +-]+$/;

// ---------------------------------------------------------------------------
// Shell splitting & tokenization (default-deny on metacharacters)
// ---------------------------------------------------------------------------

/**
 * Splits a shell line strictly on single pipes (`|`).
 * Rejects redirections (`>`, `<`), command/variable substitutions (`$(`, `` ` ``,
 * `${`, `$VAR`), command chaining (`;`, `&&`, `||`, `&`), subshells/groups
 * (`(`, `)`, `{`, `}`), newlines, NUL bytes, and unclosed quotes.
 */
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
      if (quote === null) return null;
      current += ch + next;
      i += 1;
      continue;
    }
    if (quote === '"') {
      if (ch === "`") return null;
      if (ch === "$" && next && /[({A-Za-z0-9_@*#?$!-]/.test(next)) return null;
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
      ch === "{" ||
      ch === "}" ||
      ch === "&" ||
      ch === "\\" ||
      (ch === "$" && next && /[({A-Za-z0-9_@*#?$!-]/.test(next))
    ) {
      return null;
    }
    if (ch === "|") {
      // `||` is conditional chaining, not a pipe.
      if (next === "|") return null;
      const piece = current.trim();
      if (!piece) return null;
      segments.push(piece);
      current = "";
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
    if (ch === "\\" && next && quote === '"') {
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

// ---------------------------------------------------------------------------
// Path canonicalization and project containment (pure lexical, no disk I/O)
// ---------------------------------------------------------------------------

function normalizeMacCanonicalPrefix(segments: readonly string[]): string[] {
  // Without disk access, collapse macOS canonical root symlinks so
  // `/private/tmp/...` and `/tmp/...` resolve identically.
  if (
    segments[0] === "private" &&
    (segments[1] === "tmp" || segments[1] === "var" || segments[1] === "etc")
  ) {
    return segments.slice(1);
  }
  return [...segments];
}

function normalizeAbsoluteOrTildePath(
  raw: string,
): { prefix: "~" | "/"; segments: string[]; hadDotDot: boolean } | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes("\0") || trimmed.includes("$")) return null;
  const slashified = trimmed.replaceAll("\\", "/");
  let prefix: "~" | "/";
  let rest: string;
  if (slashified === "~") {
    return { prefix: "~", segments: [], hadDotDot: false };
  }
  if (slashified.startsWith("~/")) {
    prefix = "~";
    rest = slashified.slice(2);
  } else if (slashified.startsWith("/")) {
    prefix = "/";
    rest = slashified.slice(1);
  } else {
    return null;
  }

  const stack: string[] = [];
  let hadDotDot = false;
  for (const part of rest.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      hadDotDot = true;
      if (stack.length === 0) return null;
      stack.pop();
      continue;
    }
    stack.push(part);
  }
  const canonical = prefix === "/" ? normalizeMacCanonicalPrefix(stack) : stack;
  return { prefix, segments: canonical, hadDotDot };
}

/**
 * Normalizes a project working directory. Returns `null` if missing, home-level,
 * system-level, dot-prefixed, sensitive, or escaping via `..`.
 */
function normalizeProjectCwd(cwd: string | undefined): { prefix: "~" | "/"; path: string } | null {
  if (!cwd) return null;
  const parsed = normalizeAbsoluteOrTildePath(cwd);
  if (!parsed) return null;
  const { prefix, segments } = parsed;
  if (segments.length === 0) return null;
  if (prefix === "/") {
    const first = segments[0]!;
    if (SYSTEM_ROOT_DIRS.has(first)) return null;
    // `/Users/<user>` or `/home/<user>` is home-level, not a project folder.
    if ((first === "Users" || first === "home") && segments.length <= 2) return null;
  }
  if (segments.some((seg) => seg.startsWith("."))) return null;
  const canonical = prefix === "~" ? `~/${segments.join("/")}` : `/${segments.join("/")}`;
  if (SENSITIVE_NAME_RE.test(canonical)) return null;
  return { prefix, path: canonical };
}

/**
 * Resolves `rawPath` relative to `cwd` without disk access.
 * Rejects any `..` segment (which can escape directly or traverse out through
 * an on-disk symlink), any dotfile/dot-directory, any sensitive filename, any
 * tilde/home/system escape, and anything outside the normalized project root.
 */
function resolveSafeProjectPath(rawPath: string, cwd: string | undefined): string | null {
  const project = normalizeProjectCwd(cwd);
  if (!project) return null;
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.includes("\0") || trimmed.includes("$")) return null;
  const slashified = trimmed.replaceAll("\\", "/");
  if (SENSITIVE_NAME_RE.test(slashified)) return null;

  // Absolute or tilde path: must resolve strictly inside `project.path` and must not use `..`.
  if (slashified.startsWith("~") || slashified.startsWith("/")) {
    if (slashified.startsWith("~") && slashified !== "~" && !slashified.startsWith("~/")) {
      return null; // `~otheruser/...`
    }
    const parsed = normalizeAbsoluteOrTildePath(slashified);
    if (!parsed || parsed.hadDotDot) return null;
    if (parsed.prefix !== project.prefix) return null;
    if (parsed.segments.some((seg) => seg.startsWith("."))) return null;
    const canonical =
      parsed.prefix === "~"
        ? parsed.segments.length > 0
          ? `~/${parsed.segments.join("/")}`
          : "~"
        : `/${parsed.segments.join("/")}`;
    if (canonical !== project.path && !canonical.startsWith(`${project.path}/`)) {
      return null;
    }
    return canonical;
  }

  // Relative path: reject any `..` segment (blocks direct escape and symlink/.. escape)
  // and any dotfile / dot-directory segment.
  const relSegments: string[] = [];
  for (const part of slashified.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") return null;
    if (part.startsWith(".")) return null;
    relSegments.push(part);
  }
  const canonical =
    relSegments.length > 0 ? `${project.path}/${relSegments.join("/")}` : project.path;
  if (SENSITIVE_NAME_RE.test(canonical)) return null;
  return canonical;
}

/** Is this path (as typed) the home folder, outside a project, a traversal, a dotfile or a secret? */
export function isSensitiveShellPath(arg: string, cwd?: string): boolean {
  const a = arg.trim();
  if (!a) return false;
  if (a.includes("\0") || a.includes("$")) return true;
  if (SENSITIVE_NAME_RE.test(a)) return true;
  const slashified = a.replaceAll("\\", "/");
  if (slashified.split("/").some((part) => part === ".." || (part.startsWith(".") && part !== "."))) {
    return true;
  }
  if (
    slashified === "~" ||
    slashified.startsWith("~") ||
    slashified.startsWith("/")
  ) {
    if (cwd) {
      return resolveSafeProjectPath(a, cwd) === null;
    }
    return true;
  }
  return false;
}

function isSafeGlobPattern(value: string): boolean {
  if (!value || value.length > 160 || value.includes("\0") || /[\r\n]/.test(value)) return false;
  if (SENSITIVE_NAME_RE.test(value)) return false;
  const slashified = value.replaceAll("\\", "/");
  if (slashified.startsWith("/") || slashified.startsWith("~")) return false;
  if (slashified.split("/").some((part) => part === ".." || (part.startsWith(".") && part !== "."))) {
    return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Strict per-command flag and positional-argument parsing
// ---------------------------------------------------------------------------

type ValueValidator = (value: string, cwd: string | undefined) => boolean;

interface FlagSchema {
  /** Exact standalone boolean flags (e.g. `-l`, `--stat`, `--color=never`). */
  readonly boolFlags?: ReadonlySet<string>;
  /** Single-letter short boolean flags permitted in clusters (e.g. `la` -> `-la`). */
  readonly shortBoolChars?: ReadonlySet<string>;
  /** Flags taking a value (`-n 20` or `--max-count=20`), with per-flag value validators. */
  readonly valueFlags?: Readonly<Record<string, ValueValidator>>;
  /** Single-letter value flags that may also appear attached (`-n20`, `-U3`). */
  readonly attachedShortValueFlags?: Readonly<Record<string, ValueValidator>>;
  /** Whether `--` terminates flag parsing (remaining tokens are strictly positional). */
  readonly allowDoubleDash?: boolean;
  /** Allow numeric shorthand flags like `-5` (e.g. `git log -5`). */
  readonly allowNumericFlag?: boolean;
}

interface ParsedArgs {
  readonly flags: ReadonlySet<string>;
  readonly flagValues: ReadonlyMap<string, string[]>;
  readonly positionals: readonly string[];
  /** Index inside `positionals` where `--` appeared, or `null` if no `--` was seen. */
  readonly doubleDashIndex: number | null;
}

function parseAllowedArgs(
  args: readonly string[],
  schema: FlagSchema,
  cwd: string | undefined,
): ParsedArgs | null {
  const flags = new Set<string>();
  const flagValues = new Map<string, string[]>();
  const positionals: string[] = [];
  let doubleDashIndex: number | null = null;
  let afterDoubleDash = false;

  const recordValue = (flag: string, value: string): void => {
    flags.add(flag);
    const list = flagValues.get(flag);
    if (list) list.push(value);
    else flagValues.set(flag, [value]);
  };

  for (let i = 0; i < args.length; i += 1) {
    const token = args[i]!;
    if (afterDoubleDash) {
      positionals.push(token);
      continue;
    }
    if (token === "--") {
      if (!schema.allowDoubleDash) return null;
      afterDoubleDash = true;
      doubleDashIndex = positionals.length;
      continue;
    }
    if (!token.startsWith("-") || token === "-") {
      positionals.push(token);
      continue;
    }

    // Exact boolean flag match first (covers `--color=never`, `--porcelain=v1`, `-uall`, etc.).
    if (schema.boolFlags?.has(token)) {
      flags.add(token);
      continue;
    }

    // Numeric shorthand flag (e.g. `-5` in `git log -5`).
    if (schema.allowNumericFlag && /^-[1-9]\d{0,4}$/.test(token)) {
      flags.add(token);
      continue;
    }

    // Long flag with inline `=value` (`--max-count=5`).
    if (token.startsWith("--")) {
      const eqIdx = token.indexOf("=");
      if (eqIdx > 2) {
        const name = token.slice(0, eqIdx);
        const value = token.slice(eqIdx + 1);
        const validator = schema.valueFlags?.[name];
        if (!validator || !validator(value, cwd)) return null;
        recordValue(name, value);
        continue;
      }
      const validator = schema.valueFlags?.[token];
      if (!validator || i + 1 >= args.length) return null;
      const value = args[i + 1]!;
      if (!validator(value, cwd)) return null;
      recordValue(token, value);
      i += 1;
      continue;
    }

    // Exact short value flag (`-n 20`).
    const shortValValidator = schema.valueFlags?.[token];
    if (shortValValidator) {
      if (i + 1 >= args.length) return null;
      const value = args[i + 1]!;
      if (!shortValValidator(value, cwd)) return null;
      recordValue(token, value);
      i += 1;
      continue;
    }

    // Attached short value flag (`-n20`, `-U3`).
    if (token.length > 2 && schema.attachedShortValueFlags) {
      const prefix = token.slice(0, 2);
      const attachedValidator = schema.attachedShortValueFlags[prefix];
      if (attachedValidator) {
        const value = token.slice(2);
        if (!attachedValidator(value, cwd)) return null;
        recordValue(prefix, value);
        continue;
      }
    }

    // Short boolean flag cluster (`-la`, `-rn`). Every character MUST be allowlisted.
    if (schema.shortBoolChars && token.length >= 2 && !token.startsWith("--")) {
      const chars = token.slice(1);
      if ([...chars].every((ch) => schema.shortBoolChars!.has(ch))) {
        for (const ch of chars) flags.add(`-${ch}`);
        continue;
      }
    }

    // Unrecognized flag -> default-deny.
    return null;
  }

  return { flags, flagValues, positionals, doubleDashIndex };
}

function validateProjectPaths(
  paths: readonly string[],
  cwd: string | undefined,
  min: number,
  max: number,
): boolean {
  if (paths.length < min || paths.length > max) return false;
  return paths.every((p) => resolveSafeProjectPath(p, cwd) !== null);
}

function isSafeSearchPattern(value: string): boolean {
  return value.length > 0 && value.length <= 200 && !value.includes("\0");
}

function isSingleChar(value: string): boolean {
  return value.length === 1 && !value.includes("\0");
}

function isSafeGitRef(value: string): boolean {
  if (!value || value.length > 160 || !SAFE_GIT_REF_RE.test(value)) return false;
  if (value.startsWith("-") || value.startsWith("/") || value.startsWith("~") || value.startsWith(".")) {
    return false;
  }
  if (value === ".." || value.includes("../") || value.includes("/..")) return false;
  if (value.includes(":")) return false;
  return !SENSITIVE_NAME_RE.test(value);
}

function isSafeGitShowTarget(value: string, cwd: string | undefined): boolean {
  const colonIdx = value.indexOf(":");
  if (colonIdx === -1) return isSafeGitRef(value);
  const refPart = value.slice(0, colonIdx);
  const pathPart = value.slice(colonIdx + 1);
  if (refPart && !isSafeGitRef(refPart)) return false;
  if (!pathPart) return false;
  return resolveSafeProjectPath(pathPart, cwd) !== null;
}

// ---------------------------------------------------------------------------
// Per-command explicit allowlists
// ---------------------------------------------------------------------------

const LS_SCHEMA: FlagSchema = {
  boolFlags: new Set(["--color=never", "--all", "--almost-all", "--human-readable", "--reverse"]),
  shortBoolChars: new Set(["l", "a", "A", "h", "t", "r", "S", "1", "d", "F", "R"]),
  allowDoubleDash: true,
};

const CAT_SCHEMA: FlagSchema = {
  boolFlags: new Set(["--number", "--number-nonblank", "--squeeze-blank"]),
  shortBoolChars: new Set(["n", "b", "s"]),
  allowDoubleDash: true,
};

const HEAD_TAIL_SCHEMA: FlagSchema = {
  valueFlags: {
    "-n": (v) => POSITIVE_INT_RE.test(v),
    "-c": (v) => POSITIVE_INT_RE.test(v),
    "--lines": (v) => POSITIVE_INT_RE.test(v),
    "--bytes": (v) => POSITIVE_INT_RE.test(v),
  },
  attachedShortValueFlags: {
    "-n": (v) => POSITIVE_INT_RE.test(v),
    "-c": (v) => POSITIVE_INT_RE.test(v),
  },
  allowDoubleDash: true,
};

const WC_SCHEMA: FlagSchema = {
  boolFlags: new Set(["--lines", "--words", "--bytes", "--chars", "--max-line-length"]),
  shortBoolChars: new Set(["l", "w", "c", "m", "L"]),
  allowDoubleDash: true,
};

const CUT_SCHEMA: FlagSchema = {
  boolFlags: new Set(["-s", "--only-delimited"]),
  valueFlags: {
    "-d": (v) => isSingleChar(v),
    "--delimiter": (v) => isSingleChar(v),
    "-f": (v) => SAFE_RANGE_RE.test(v),
    "--fields": (v) => SAFE_RANGE_RE.test(v),
    "-c": (v) => SAFE_RANGE_RE.test(v),
    "--characters": (v) => SAFE_RANGE_RE.test(v),
    "-b": (v) => SAFE_RANGE_RE.test(v),
    "--bytes": (v) => SAFE_RANGE_RE.test(v),
  },
  allowDoubleDash: true,
};

const SORT_SCHEMA: FlagSchema = {
  boolFlags: new Set([
    "--reverse",
    "--numeric-sort",
    "--unique",
    "--ignore-case",
    "--human-numeric-sort",
    "--version-sort",
    "--ignore-leading-blanks",
    "--dictionary-order",
  ]),
  shortBoolChars: new Set(["r", "n", "u", "f", "h", "V", "b", "i", "d"]),
  valueFlags: {
    "-k": (v) => SAFE_SORT_KEY_RE.test(v),
    "--key": (v) => SAFE_SORT_KEY_RE.test(v),
    "-t": (v) => isSingleChar(v),
    "--field-separator": (v) => isSingleChar(v),
  },
  allowDoubleDash: true,
};

const UNIQ_SCHEMA: FlagSchema = {
  boolFlags: new Set(["--count", "--repeated", "--unique", "--ignore-case"]),
  shortBoolChars: new Set(["c", "d", "u", "i"]),
  allowDoubleDash: true,
};

const TR_SCHEMA: FlagSchema = {
  boolFlags: new Set(["--delete", "--squeeze-repeats", "--complement"]),
  shortBoolChars: new Set(["d", "s", "c", "C"]),
};

const GREP_SCHEMA: FlagSchema = {
  boolFlags: new Set([
    "--ignore-case",
    "--invert-match",
    "--line-number",
    "--count",
    "--files-with-matches",
    "--files-without-match",
    "--word-regexp",
    "--line-regexp",
    "--fixed-strings",
    "--extended-regexp",
    "--recursive",
    "--with-filename",
    "--no-filename",
    "--only-matching",
    "--quiet",
    "--no-messages",
    "--color=never",
  ]),
  shortBoolChars: new Set([
    "i",
    "v",
    "n",
    "c",
    "l",
    "L",
    "w",
    "x",
    "F",
    "E",
    "r",
    "R",
    "H",
    "h",
    "o",
    "q",
    "s",
  ]),
  valueFlags: {
    "-e": (v) => isSafeSearchPattern(v),
    "--regexp": (v) => isSafeSearchPattern(v),
    "-m": (v) => POSITIVE_INT_RE.test(v),
    "--max-count": (v) => POSITIVE_INT_RE.test(v),
    "-A": (v) => NON_NEG_INT_RE.test(v),
    "-B": (v) => NON_NEG_INT_RE.test(v),
    "-C": (v) => NON_NEG_INT_RE.test(v),
    "--include": (v) => isSafeGlobPattern(v),
    "--exclude": (v) => isSafeGlobPattern(v),
    "--exclude-dir": (v) => isSafeGlobPattern(v),
  },
  allowDoubleDash: true,
};

const RG_SCHEMA: FlagSchema = {
  boolFlags: new Set([
    "--ignore-case",
    "--smart-case",
    "--case-sensitive",
    "--invert-match",
    "--line-number",
    "--count",
    "--files-with-matches",
    "--files",
    "--word-regexp",
    "--fixed-strings",
    "--only-matching",
    "--no-heading",
    "--with-filename",
    "--no-filename",
    "--quiet",
    "--json",
    "--color=never",
  ]),
  shortBoolChars: new Set(["i", "s", "S", "v", "n", "c", "l", "w", "F", "H", "I", "o", "q"]),
  valueFlags: {
    "-e": (v) => isSafeSearchPattern(v),
    "--regexp": (v) => isSafeSearchPattern(v),
    "-g": (v) => isSafeGlobPattern(v),
    "--glob": (v) => isSafeGlobPattern(v),
    "-t": (v) => /^[a-zA-Z0-9_-]{1,32}$/.test(v),
    "--type": (v) => /^[a-zA-Z0-9_-]{1,32}$/.test(v),
    "-T": (v) => /^[a-zA-Z0-9_-]{1,32}$/.test(v),
    "--type-not": (v) => /^[a-zA-Z0-9_-]{1,32}$/.test(v),
    "-m": (v) => POSITIVE_INT_RE.test(v),
    "--max-count": (v) => POSITIVE_INT_RE.test(v),
    "-A": (v) => NON_NEG_INT_RE.test(v),
    "-B": (v) => NON_NEG_INT_RE.test(v),
    "-C": (v) => NON_NEG_INT_RE.test(v),
    "--max-depth": (v) => POSITIVE_INT_RE.test(v),
  },
  allowDoubleDash: true,
};

const TREE_SCHEMA: FlagSchema = {
  boolFlags: new Set(["--dirsfirst", "--noreport"]),
  shortBoolChars: new Set(["d", "f", "F"]),
  valueFlags: {
    "-L": (v) => POSITIVE_INT_RE.test(v),
    "-I": (v) => isSafeGlobPattern(v),
    "-P": (v) => isSafeGlobPattern(v),
  },
};

const JQ_SCHEMA: FlagSchema = {
  boolFlags: new Set([
    "--raw-output",
    "--compact-output",
    "--sort-keys",
    "--exit-status",
    "--null-input",
    "--slurp",
    "--raw-input",
  ]),
  shortBoolChars: new Set(["r", "c", "S", "e", "n", "s", "R"]),
  allowDoubleDash: true,
};

const DU_SCHEMA: FlagSchema = {
  boolFlags: new Set(["--summarize", "--human-readable", "--total"]),
  shortBoolChars: new Set(["s", "h", "k", "m", "a", "c"]),
  valueFlags: {
    "-d": (v) => NON_NEG_INT_RE.test(v),
    "--max-depth": (v) => NON_NEG_INT_RE.test(v),
  },
};

const DF_SCHEMA: FlagSchema = {
  boolFlags: new Set(["--human-readable", "--portability", "--inodes"]),
  shortBoolChars: new Set(["h", "H", "k", "m", "g", "P", "T", "i"]),
};

const FILE_SCHEMA: FlagSchema = {
  boolFlags: new Set(["--brief", "--mime", "--mime-type"]),
  shortBoolChars: new Set(["b", "i", "I"]),
  allowDoubleDash: true,
};

const STAT_SCHEMA: FlagSchema = {
  boolFlags: new Set(["-x", "-s"]),
  valueFlags: {
    "-f": (v) => /^[a-zA-Z0-9%#:.,/@_ +-]{1,64}$/.test(v),
    "-c": (v) => /^[a-zA-Z0-9%#:.,/@_ +-]{1,64}$/.test(v),
  },
};

const PS_SCHEMA: FlagSchema = {
  shortBoolChars: new Set(["e", "f", "a", "u", "x", "w"]),
  valueFlags: {
    "-o": (v) => SAFE_PS_COLS_RE.test(v),
    "-p": (v) => SAFE_PID_LIST_RE.test(v),
  },
};

const PGREP_SCHEMA: FlagSchema = {
  shortBoolChars: new Set(["l", "f", "i", "n", "o", "x", "a"]),
};

const UNAME_SCHEMA: FlagSchema = {
  shortBoolChars: new Set(["a", "s", "n", "r", "v", "m", "p", "i", "o"]),
};

const ID_SCHEMA: FlagSchema = {
  shortBoolChars: new Set(["u", "g", "n", "G"]),
};

const PWD_SCHEMA: FlagSchema = {
  shortBoolChars: new Set(["L", "P"]),
};

const SW_VERS_SCHEMA: FlagSchema = {
  boolFlags: new Set(["-productName", "-productVersion", "-buildVersion"]),
};

const DATE_SCHEMA: FlagSchema = {
  boolFlags: new Set(["-u", "--utc", "-I", "--iso-8601"]),
};

const WHICH_SCHEMA: FlagSchema = {
  boolFlags: new Set(["-a"]),
};

const ECHO_SCHEMA: FlagSchema = {
  boolFlags: new Set(["-n"]),
};

const SHASUM_SCHEMA: FlagSchema = {
  valueFlags: {
    "-a": (v) => v === "1" || v === "224" || v === "256" || v === "384" || v === "512",
  },
  allowDoubleDash: true,
};

const MD5_SCHEMA: FlagSchema = {
  boolFlags: new Set(["-q"]),
  allowDoubleDash: true,
};

// --- git per-subcommand schemas ---

const GIT_STATUS_SCHEMA: FlagSchema = {
  boolFlags: new Set([
    "--short",
    "--branch",
    "--porcelain",
    "--porcelain=v1",
    "--porcelain=v2",
    "-u",
    "-uno",
    "-unormal",
    "-uall",
    "--untracked-files=no",
    "--untracked-files=normal",
    "--untracked-files=all",
    "--ignored",
    "--show-stash",
  ]),
  shortBoolChars: new Set(["s", "b"]),
  allowDoubleDash: true,
};

const GIT_DIFF_SCHEMA: FlagSchema = {
  boolFlags: new Set([
    "--stat",
    "--numstat",
    "--shortstat",
    "--name-only",
    "--name-status",
    "--cached",
    "--staged",
    "--summary",
    "--compact-summary",
    "--no-color",
    "--color=never",
    "--no-ext-diff",
    "--no-textconv",
    "--ignore-all-space",
    "--ignore-space-change",
    "--check",
    "--word-diff",
    "--base",
    "--ours",
    "--theirs",
  ]),
  shortBoolChars: new Set(["w", "b"]),
  valueFlags: {
    "-U": (v) => NON_NEG_INT_RE.test(v),
    "--unified": (v) => NON_NEG_INT_RE.test(v),
  },
  attachedShortValueFlags: {
    "-U": (v) => NON_NEG_INT_RE.test(v),
  },
  allowDoubleDash: true,
};

const GIT_LOG_SCHEMA: FlagSchema = {
  boolFlags: new Set([
    "--oneline",
    "--stat",
    "--numstat",
    "--shortstat",
    "--name-only",
    "--name-status",
    "--graph",
    "--decorate",
    "--all",
    "--branches",
    "--tags",
    "--remotes",
    "--first-parent",
    "--merges",
    "--no-merges",
    "--reverse",
    "--no-color",
    "--color=never",
    "--no-ext-diff",
    "--no-textconv",
    "--patch",
  ]),
  shortBoolChars: new Set(["p"]),
  valueFlags: {
    "-n": (v) => POSITIVE_INT_RE.test(v),
    "--max-count": (v) => POSITIVE_INT_RE.test(v),
    "--format": (v) => SAFE_GIT_FORMAT_RE.test(v),
    "--pretty": (v) => SAFE_GIT_FORMAT_RE.test(v),
    "--since": (v) => isSafeSearchPattern(v),
    "--after": (v) => isSafeSearchPattern(v),
    "--until": (v) => isSafeSearchPattern(v),
    "--before": (v) => isSafeSearchPattern(v),
    "--author": (v) => isSafeSearchPattern(v),
    "--grep": (v) => isSafeSearchPattern(v),
    "-S": (v) => isSafeSearchPattern(v),
    "-G": (v) => isSafeSearchPattern(v),
  },
  attachedShortValueFlags: {
    "-n": (v) => POSITIVE_INT_RE.test(v),
  },
  allowDoubleDash: true,
  allowNumericFlag: true,
};

const GIT_SHOW_SCHEMA: FlagSchema = {
  boolFlags: new Set([
    "--stat",
    "--numstat",
    "--shortstat",
    "--name-only",
    "--name-status",
    "--oneline",
    "--no-patch",
    "--no-color",
    "--color=never",
    "--no-ext-diff",
    "--no-textconv",
  ]),
  shortBoolChars: new Set(["s"]),
  valueFlags: {
    "--format": (v) => SAFE_GIT_FORMAT_RE.test(v),
    "--pretty": (v) => SAFE_GIT_FORMAT_RE.test(v),
  },
  allowDoubleDash: true,
};

const GIT_BRANCH_SCHEMA: FlagSchema = {
  boolFlags: new Set([
    "--show-current",
    "--all",
    "--remotes",
    "--verbose",
    "-vv",
    "--list",
    "--no-color",
    "--color=never",
    "--merged",
    "--no-merged",
  ]),
  shortBoolChars: new Set(["a", "r", "v"]),
  valueFlags: {
    "--contains": (v) => isSafeGitRef(v),
    "--format": (v) => SAFE_GIT_FORMAT_RE.test(v),
  },
};

const GIT_REV_PARSE_SCHEMA: FlagSchema = {
  boolFlags: new Set([
    "--abbrev-ref",
    "--short",
    "--show-toplevel",
    "--git-dir",
    "--is-inside-work-tree",
    "--verify",
    "--symbolic-full-name",
  ]),
};

const GIT_LS_FILES_SCHEMA: FlagSchema = {
  boolFlags: new Set([
    "--modified",
    "--others",
    "--cached",
    "--deleted",
    "--exclude-standard",
    "--stage",
  ]),
  shortBoolChars: new Set(["m", "o", "c", "d", "s", "z"]),
  allowDoubleDash: true,
};

const GIT_LS_TREE_SCHEMA: FlagSchema = {
  boolFlags: new Set(["--long", "--name-only", "--full-name", "--abbrev"]),
  shortBoolChars: new Set(["r", "d", "t", "l"]),
  allowDoubleDash: true,
};

const GIT_BLAME_SCHEMA: FlagSchema = {
  boolFlags: new Set(["--porcelain", "--line-porcelain"]),
  shortBoolChars: new Set(["w", "C", "M", "n", "e", "s"]),
  valueFlags: {
    "-L": (v) => /^[0-9]+,[+-]?[0-9]+$/.test(v),
  },
  allowDoubleDash: true,
};

const GIT_SHORTLOG_SCHEMA: FlagSchema = {
  boolFlags: new Set(["--summary", "--numbered", "--email", "--all", "--no-merges"]),
  shortBoolChars: new Set(["s", "n", "e"]),
};

const GIT_DESCRIBE_SCHEMA: FlagSchema = {
  boolFlags: new Set(["--tags", "--always", "--dirty", "--long", "--exact-match"]),
  valueFlags: {
    "--abbrev": (v) => NON_NEG_INT_RE.test(v),
  },
};

const GIT_MERGE_BASE_SCHEMA: FlagSchema = {
  boolFlags: new Set(["--is-ancestor", "--all"]),
};

const GIT_REV_LIST_SCHEMA: FlagSchema = {
  boolFlags: new Set([
    "--count",
    "--first-parent",
    "--merges",
    "--no-merges",
    "--left-right",
    "--reverse",
  ]),
  valueFlags: {
    "-n": (v) => POSITIVE_INT_RE.test(v),
    "--max-count": (v) => POSITIVE_INT_RE.test(v),
  },
  attachedShortValueFlags: {
    "-n": (v) => POSITIVE_INT_RE.test(v),
  },
};

const GIT_TAG_SCHEMA: FlagSchema = {
  boolFlags: new Set(["-l", "--list", "-n"]),
  valueFlags: {
    "--sort": (v) => /^-?[a-zA-Z0-9:*._-]+$/.test(v),
  },
};

const GIT_GREP_SCHEMA: FlagSchema = {
  boolFlags: new Set([
    "--line-number",
    "--ignore-case",
    "--word-regexp",
    "--files-with-matches",
    "--count",
    "--fixed-strings",
    "--extended-regexp",
    "--invert-match",
  ]),
  shortBoolChars: new Set(["n", "i", "w", "l", "c", "F", "E", "v"]),
  valueFlags: {
    "-e": (v) => isSafeSearchPattern(v),
    "-A": (v) => NON_NEG_INT_RE.test(v),
    "-B": (v) => NON_NEG_INT_RE.test(v),
    "-C": (v) => NON_NEG_INT_RE.test(v),
  },
  allowDoubleDash: true,
};

const GIT_STASH_SHOW_SCHEMA: FlagSchema = {
  boolFlags: new Set(["--stat", "--name-only", "--name-status"]),
};

const GIT_CAT_FILE_SCHEMA: FlagSchema = {
  boolFlags: new Set(["-t", "-s", "-e"]),
};

function isReadOnlyGitSegment(args: readonly string[], cwd: string | undefined): boolean {
  let effectiveCwd = cwd;
  let idx = 0;
  while (idx < args.length) {
    const token = args[idx]!;
    if (token === "-C") {
      if (idx + 1 >= args.length) return false;
      const resolved = resolveSafeProjectPath(args[idx + 1]!, effectiveCwd);
      if (!resolved) return false;
      effectiveCwd = resolved;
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

  switch (sub) {
    case "status": {
      const parsed = parseAllowedArgs(rest, GIT_STATUS_SCHEMA, effectiveCwd);
      if (!parsed) return false;
      return parsed.positionals.length === 0
        ? true
        : validateProjectPaths(parsed.positionals, effectiveCwd, 1, 5);
    }
    case "diff": {
      const parsed = parseAllowedArgs(rest, GIT_DIFF_SCHEMA, effectiveCwd);
      if (!parsed) return false;
      const splitAt = parsed.doubleDashIndex ?? parsed.positionals.length;
      const refs = parsed.positionals.slice(0, splitAt);
      const paths = parsed.positionals.slice(splitAt);
      if (refs.length > 2 || !refs.every((r) => isSafeGitRef(r))) return false;
      return paths.length === 0 ? true : validateProjectPaths(paths, effectiveCwd, 1, 5);
    }
    case "log": {
      const parsed = parseAllowedArgs(rest, GIT_LOG_SCHEMA, effectiveCwd);
      if (!parsed) return false;
      const splitAt = parsed.doubleDashIndex ?? parsed.positionals.length;
      const refs = parsed.positionals.slice(0, splitAt);
      const paths = parsed.positionals.slice(splitAt);
      if (refs.length > 2 || !refs.every((r) => isSafeGitRef(r))) return false;
      return paths.length === 0 ? true : validateProjectPaths(paths, effectiveCwd, 1, 5);
    }
    case "show": {
      const parsed = parseAllowedArgs(rest, GIT_SHOW_SCHEMA, effectiveCwd);
      if (!parsed) return false;
      const splitAt = parsed.doubleDashIndex ?? parsed.positionals.length;
      const targets = parsed.positionals.slice(0, splitAt);
      const paths = parsed.positionals.slice(splitAt);
      if (targets.length > 2 || !targets.every((t) => isSafeGitShowTarget(t, effectiveCwd))) {
        return false;
      }
      return paths.length === 0 ? true : validateProjectPaths(paths, effectiveCwd, 1, 5);
    }
    case "branch": {
      const parsed = parseAllowedArgs(rest, GIT_BRANCH_SCHEMA, effectiveCwd);
      if (!parsed) return false;
      if (parsed.positionals.length === 0) return true;
      return (
        parsed.flags.has("--list") &&
        parsed.positionals.length === 1 &&
        isSafeGlobPattern(parsed.positionals[0]!)
      );
    }
    case "rev-parse": {
      const parsed = parseAllowedArgs(rest, GIT_REV_PARSE_SCHEMA, effectiveCwd);
      if (!parsed) return false;
      return parsed.positionals.length <= 2 && parsed.positionals.every((r) => isSafeGitRef(r));
    }
    case "ls-files": {
      const parsed = parseAllowedArgs(rest, GIT_LS_FILES_SCHEMA, effectiveCwd);
      if (!parsed) return false;
      return parsed.positionals.length === 0
        ? true
        : validateProjectPaths(parsed.positionals, effectiveCwd, 1, 5);
    }
    case "ls-tree": {
      const parsed = parseAllowedArgs(rest, GIT_LS_TREE_SCHEMA, effectiveCwd);
      if (!parsed) return false;
      if (parsed.positionals.length < 1 || parsed.positionals.length > 5) return false;
      const [treeish, ...paths] = parsed.positionals;
      if (!isSafeGitRef(treeish!)) return false;
      return paths.length === 0 ? true : validateProjectPaths(paths, effectiveCwd, 1, 4);
    }
    case "blame": {
      const parsed = parseAllowedArgs(rest, GIT_BLAME_SCHEMA, effectiveCwd);
      if (!parsed) return false;
      if (parsed.positionals.length === 1) {
        return validateProjectPaths(parsed.positionals, effectiveCwd, 1, 1);
      }
      if (parsed.positionals.length === 2) {
        return (
          isSafeGitRef(parsed.positionals[0]!) &&
          resolveSafeProjectPath(parsed.positionals[1]!, effectiveCwd) !== null
        );
      }
      return false;
    }
    case "shortlog": {
      const parsed = parseAllowedArgs(rest, GIT_SHORTLOG_SCHEMA, effectiveCwd);
      if (!parsed) return false;
      return parsed.positionals.length <= 2 && parsed.positionals.every((r) => isSafeGitRef(r));
    }
    case "describe": {
      const parsed = parseAllowedArgs(rest, GIT_DESCRIBE_SCHEMA, effectiveCwd);
      if (!parsed) return false;
      return parsed.positionals.length <= 1 && parsed.positionals.every((r) => isSafeGitRef(r));
    }
    case "merge-base": {
      const parsed = parseAllowedArgs(rest, GIT_MERGE_BASE_SCHEMA, effectiveCwd);
      if (!parsed) return false;
      return parsed.positionals.length === 2 && parsed.positionals.every((r) => isSafeGitRef(r));
    }
    case "rev-list": {
      const parsed = parseAllowedArgs(rest, GIT_REV_LIST_SCHEMA, effectiveCwd);
      if (!parsed) return false;
      return (
        parsed.positionals.length >= 1 &&
        parsed.positionals.length <= 2 &&
        parsed.positionals.every((r) => isSafeGitRef(r))
      );
    }
    case "tag": {
      const parsed = parseAllowedArgs(rest, GIT_TAG_SCHEMA, effectiveCwd);
      if (!parsed) return false;
      if (parsed.positionals.length === 0) return true;
      return (
        (parsed.flags.has("-l") || parsed.flags.has("--list")) &&
        parsed.positionals.length === 1 &&
        isSafeGlobPattern(parsed.positionals[0]!)
      );
    }
    case "remote": {
      if (rest.length === 0) return true;
      if (rest.length === 1 && (rest[0] === "-v" || rest[0] === "--verbose")) return true;
      if (
        rest.length === 2 &&
        (rest[0] === "show" || rest[0] === "get-url") &&
        SAFE_COMMAND_NAME_RE.test(rest[1]!)
      ) {
        return true;
      }
      return false;
    }
    case "stash": {
      if (rest.length === 1 && rest[0] === "list") return true;
      if (rest[0] === "show") {
        const parsed = parseAllowedArgs(rest.slice(1), GIT_STASH_SHOW_SCHEMA, effectiveCwd);
        if (!parsed) return false;
        return (
          parsed.positionals.length === 0 ||
          (parsed.positionals.length === 1 && /^stash@\{\d+\}$/.test(parsed.positionals[0]!))
        );
      }
      return false;
    }
    case "grep": {
      if (!normalizeProjectCwd(effectiveCwd)) return false;
      const parsed = parseAllowedArgs(rest, GIT_GREP_SCHEMA, effectiveCwd);
      if (!parsed) return false;
      const hasExpr = parsed.flags.has("-e");
      const splitAt = parsed.doubleDashIndex ?? parsed.positionals.length;
      const beforeDash = parsed.positionals.slice(0, splitAt);
      const afterDash = parsed.positionals.slice(splitAt);
      let paths: readonly string[];
      if (hasExpr) {
        if (beforeDash.length > 0) return false;
        paths = afterDash;
      } else {
        if (beforeDash.length < 1 || !isSafeSearchPattern(beforeDash[0]!)) return false;
        paths = [...beforeDash.slice(1), ...afterDash];
      }
      return paths.length === 0 ? true : validateProjectPaths(paths, effectiveCwd, 1, 5);
    }
    case "cat-file": {
      const parsed = parseAllowedArgs(rest, GIT_CAT_FILE_SCHEMA, effectiveCwd);
      if (!parsed) return false;
      return (
        parsed.flags.size === 1 &&
        parsed.positionals.length === 1 &&
        isSafeGitRef(parsed.positionals[0]!)
      );
    }
    default:
      return false;
  }
}

function isReadOnlyFindSegment(args: readonly string[], cwd: string | undefined): boolean {
  if (!normalizeProjectCwd(cwd)) return false;
  let i = 0;
  const paths: string[] = [];
  while (i < args.length && !args[i]!.startsWith("-") && args[i] !== "!") {
    paths.push(args[i]!);
    i += 1;
  }
  if (paths.length > 5) return false;
  if (paths.length > 0 && !validateProjectPaths(paths, cwd, 1, 5)) return false;

  const BOOL_PRIMARIES = new Set(["-not", "-and", "-or", "-a", "-o", "-empty", "-print", "-print0", "-depth"]);
  while (i < args.length) {
    const token = args[i]!;
    if (token === "!" || BOOL_PRIMARIES.has(token)) {
      i += 1;
      continue;
    }
    if (i + 1 >= args.length) return false;
    const value = args[i + 1]!;
    if (token === "-name" || token === "-iname" || token === "-path" || token === "-ipath") {
      if (!isSafeGlobPattern(value)) return false;
      i += 2;
      continue;
    }
    if (token === "-type") {
      if (value !== "f" && value !== "d" && value !== "l") return false;
      i += 2;
      continue;
    }
    if (token === "-maxdepth" || token === "-mindepth") {
      if (!NON_NEG_INT_RE.test(value)) return false;
      i += 2;
      continue;
    }
    if (token === "-mtime" || token === "-mmin") {
      if (!SIGNED_INT_RE.test(value)) return false;
      i += 2;
      continue;
    }
    if (token === "-size") {
      if (!/^[+-]?\d{1,8}[ckMGb]?$/.test(value)) return false;
      i += 2;
      continue;
    }
    return false;
  }
  return true;
}

function isReadOnlyCurlSegment(args: readonly string[]): boolean {
  let hasHead = false;
  let urlCount = 0;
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
      if (!/^\d{1,3}(?:\.\d{1,2})?$/.test(args[i + 1]!)) return false;
      i += 1;
      continue;
    }
    if (arg === "--silent" || arg === "--location" || arg === "--fail" || arg === "--show-error") {
      continue;
    }
    if (arg.startsWith("-")) return false;
    if (/^https?:\/\/[^\s@]+$/i.test(arg)) {
      urlCount += 1;
      continue;
    }
    return false;
  }
  return hasHead && urlCount === 1;
}

function isReadOnlyLsofSegment(args: readonly string[]): boolean {
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i]!;
    if (token === "-i") {
      if (i + 1 < args.length && !args[i + 1]!.startsWith("-")) {
        if (!SAFE_LSOF_NET_RE.test(args[i + 1]!)) return false;
        i += 1;
      }
      continue;
    }
    if (token.startsWith("-i") && token.length > 2) {
      if (!SAFE_LSOF_NET_RE.test(token.slice(2))) return false;
      continue;
    }
    if (token === "-p") {
      if (i + 1 >= args.length || !SAFE_PID_LIST_RE.test(args[i + 1]!)) return false;
      i += 1;
      continue;
    }
    if (/^-[nPt]+$/.test(token)) continue;
    return false;
  }
  return true;
}

function isReadOnlyBrewSegment(args: readonly string[]): boolean {
  if (args.length === 0) return false;
  const [sub, ...rest] = args;
  if ((sub === "--version" || sub === "-v") && rest.length === 0) return true;
  if (sub === "list") {
    const parsed = parseAllowedArgs(
      rest,
      { boolFlags: new Set(["--formula", "--cask", "--versions", "-1"]) },
      undefined,
    );
    return (
      parsed !== null &&
      parsed.positionals.length <= 5 &&
      parsed.positionals.every((p) => SAFE_PACKAGE_NAME_RE.test(p))
    );
  }
  if (sub === "info") {
    const parsed = parseAllowedArgs(
      rest,
      { boolFlags: new Set(["--formula", "--cask", "--json=v2"]) },
      undefined,
    );
    return (
      parsed !== null &&
      parsed.positionals.length >= 1 &&
      parsed.positionals.length <= 5 &&
      parsed.positionals.every((p) => SAFE_PACKAGE_NAME_RE.test(p))
    );
  }
  if (sub === "outdated") {
    const parsed = parseAllowedArgs(
      rest,
      { boolFlags: new Set(["--formula", "--cask", "--verbose", "--json=v2"]) },
      undefined,
    );
    return parsed !== null && parsed.positionals.length === 0;
  }
  return false;
}

function isReadOnlyGhSegment(args: readonly string[]): boolean {
  if (args.length === 1 && (args[0] === "--version" || args[0] === "status")) return true;
  if (args.length === 2 && args[0] === "auth" && args[1] === "status") return true;
  const [group, sub, ...rest] = args;
  if ((group === "pr" || group === "issue" || group === "run") && sub === "status") {
    return rest.length === 0;
  }
  if ((group === "pr" || group === "issue" || group === "run") && sub === "list") {
    const parsed = parseAllowedArgs(
      rest,
      {
        valueFlags: {
          "-L": (v) => POSITIVE_INT_RE.test(v),
          "--limit": (v) => POSITIVE_INT_RE.test(v),
          "--state": (v) => v === "open" || v === "closed" || v === "merged" || v === "all",
          "--json": (v) => SAFE_GH_JSON_FIELDS_RE.test(v),
        },
      },
      undefined,
    );
    return parsed !== null && parsed.positionals.length === 0;
  }
  if ((group === "pr" || group === "issue" || group === "run") && sub === "view") {
    const parsed = parseAllowedArgs(
      rest,
      {
        boolFlags: new Set(["--comments"]),
        valueFlags: {
          "--json": (v) => SAFE_GH_JSON_FIELDS_RE.test(v),
        },
      },
      undefined,
    );
    return (
      parsed !== null &&
      parsed.positionals.length <= 1 &&
      parsed.positionals.every((p) => /^[a-zA-Z0-9._-]+$/.test(p))
    );
  }
  if (group === "repo" && sub === "view") {
    const parsed = parseAllowedArgs(
      rest,
      {
        valueFlags: {
          "--json": (v) => SAFE_GH_JSON_FIELDS_RE.test(v),
        },
      },
      undefined,
    );
    return (
      parsed !== null &&
      parsed.positionals.length <= 1 &&
      parsed.positionals.every((p) => /^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(p))
    );
  }
  return false;
}

function isReadOnlyShellSegment(
  segment: string,
  cwd: string | undefined,
  isFirst: boolean,
): boolean {
  const tokens = tokenizeShellSegment(segment);
  if (!tokens || tokens.length === 0) return false;
  const cmd = tokens[0]!;
  if (cmd.includes("=") || cmd.includes("/") || !SAFE_COMMAND_NAME_RE.test(cmd)) return false;
  const args = tokens.slice(1);
  if (args.some((arg) => SENSITIVE_NAME_RE.test(arg))) return false;
  const readsStdin = !isFirst;

  if (VERSION_ONLY_RUNTIMES.has(cmd)) {
    return (
      args.length === 1 &&
      (args[0] === "-v" || args[0] === "-V" || args[0] === "--version" || args[0] === "version")
    );
  }

  switch (cmd) {
    case "git":
      return isReadOnlyGitSegment(args, cwd);
    case "find":
      return isReadOnlyFindSegment(args, cwd);
    case "curl":
      return isReadOnlyCurlSegment(args);
    case "lsof":
      return isReadOnlyLsofSegment(args);
    case "brew":
      return isReadOnlyBrewSegment(args);
    case "gh":
      return isReadOnlyGhSegment(args);

    case "pwd": {
      const parsed = parseAllowedArgs(args, PWD_SCHEMA, cwd);
      return parsed !== null && parsed.positionals.length === 0;
    }
    case "whoami":
    case "uptime":
    case "vm_stat":
    case "cal":
      return args.length === 0;
    case "id": {
      const parsed = parseAllowedArgs(args, ID_SCHEMA, cwd);
      return parsed !== null && parsed.positionals.length === 0;
    }
    case "uname": {
      const parsed = parseAllowedArgs(args, UNAME_SCHEMA, cwd);
      return parsed !== null && parsed.positionals.length === 0;
    }
    case "sw_vers": {
      const parsed = parseAllowedArgs(args, SW_VERS_SCHEMA, cwd);
      return parsed !== null && parsed.positionals.length === 0;
    }
    case "hostname": {
      const parsed = parseAllowedArgs(args, { boolFlags: new Set(["-s", "-f"]) }, cwd);
      return parsed !== null && parsed.positionals.length === 0;
    }
    case "date": {
      const parsed = parseAllowedArgs(args, DATE_SCHEMA, cwd);
      if (!parsed) return false;
      if (parsed.positionals.length === 0) return true;
      return (
        parsed.positionals.length === 1 &&
        /^\+[a-zA-Z0-9%:.,/_ -]{1,64}$/.test(parsed.positionals[0]!)
      );
    }
    case "which": {
      const parsed = parseAllowedArgs(args, WHICH_SCHEMA, cwd);
      return (
        parsed !== null &&
        parsed.positionals.length >= 1 &&
        parsed.positionals.length <= 5 &&
        parsed.positionals.every((p) => SAFE_COMMAND_NAME_RE.test(p))
      );
    }
    case "ifconfig":
      return (
        args.length === 0 || (args.length === 1 && SAFE_IFACE_RE.test(args[0]!))
      );
    case "sysctl": {
      const parsed = parseAllowedArgs(args, { boolFlags: new Set(["-n", "-a"]) }, cwd);
      if (!parsed) return false;
      if (parsed.flags.has("-a")) return parsed.positionals.length === 0;
      return (
        parsed.positionals.length >= 1 &&
        parsed.positionals.length <= 5 &&
        parsed.positionals.every((p) => SAFE_COMMAND_NAME_RE.test(p))
      );
    }
    case "ps": {
      const parsed = parseAllowedArgs(args, PS_SCHEMA, cwd);
      if (!parsed) return false;
      if (parsed.positionals.length === 0) return true;
      return (
        parsed.positionals.length === 1 &&
        /^[auxefw]+$/.test(parsed.positionals[0]!)
      );
    }
    case "pgrep": {
      const parsed = parseAllowedArgs(args, PGREP_SCHEMA, cwd);
      return (
        parsed !== null &&
        parsed.positionals.length === 1 &&
        isSafeSearchPattern(parsed.positionals[0]!)
      );
    }
    case "echo": {
      const parsed = parseAllowedArgs(args, ECHO_SCHEMA, cwd);
      return parsed !== null && parsed.positionals.length <= 20;
    }
    case "df": {
      const parsed = parseAllowedArgs(args, DF_SCHEMA, cwd);
      if (!parsed) return false;
      return parsed.positionals.length === 0
        ? true
        : validateProjectPaths(parsed.positionals, cwd, 1, 1);
    }
    case "du": {
      if (!normalizeProjectCwd(cwd)) return false;
      const parsed = parseAllowedArgs(args, DU_SCHEMA, cwd);
      if (!parsed) return false;
      return parsed.positionals.length === 0
        ? true
        : validateProjectPaths(parsed.positionals, cwd, 1, 5);
    }
    case "ls": {
      const parsed = parseAllowedArgs(args, LS_SCHEMA, cwd);
      if (!parsed) return false;
      return parsed.positionals.length === 0
        ? true
        : validateProjectPaths(parsed.positionals, cwd, 1, 5);
    }
    case "stat": {
      const parsed = parseAllowedArgs(args, STAT_SCHEMA, cwd);
      return parsed !== null && validateProjectPaths(parsed.positionals, cwd, 1, 5);
    }
    case "file": {
      const parsed = parseAllowedArgs(args, FILE_SCHEMA, cwd);
      return parsed !== null && validateProjectPaths(parsed.positionals, cwd, 1, 5);
    }
    case "tree": {
      if (!normalizeProjectCwd(cwd)) return false;
      const parsed = parseAllowedArgs(args, TREE_SCHEMA, cwd);
      if (!parsed) return false;
      return parsed.positionals.length === 0
        ? true
        : validateProjectPaths(parsed.positionals, cwd, 1, 3);
    }
    case "basename":
      return (
        (args.length === 1 || args.length === 2) &&
        resolveSafeProjectPath(args[0]!, cwd) !== null &&
        (args.length === 1 || SAFE_COMMAND_NAME_RE.test(args[1]!))
      );
    case "dirname":
      return args.length === 1 && resolveSafeProjectPath(args[0]!, cwd) !== null;
    case "cat": {
      const parsed = parseAllowedArgs(args, CAT_SCHEMA, cwd);
      if (!parsed) return false;
      return parsed.positionals.length === 0
        ? readsStdin
        : validateProjectPaths(parsed.positionals, cwd, 1, 5);
    }
    case "head":
    case "tail": {
      const parsed = parseAllowedArgs(args, HEAD_TAIL_SCHEMA, cwd);
      if (!parsed) return false;
      return parsed.positionals.length === 0
        ? readsStdin
        : validateProjectPaths(parsed.positionals, cwd, 1, 5);
    }
    case "wc": {
      const parsed = parseAllowedArgs(args, WC_SCHEMA, cwd);
      if (!parsed) return false;
      return parsed.positionals.length === 0
        ? readsStdin
        : validateProjectPaths(parsed.positionals, cwd, 1, 10);
    }
    case "cut": {
      const parsed = parseAllowedArgs(args, CUT_SCHEMA, cwd);
      if (!parsed) return false;
      return parsed.positionals.length === 0
        ? readsStdin
        : validateProjectPaths(parsed.positionals, cwd, 1, 5);
    }
    case "sort": {
      const parsed = parseAllowedArgs(args, SORT_SCHEMA, cwd);
      if (!parsed) return false;
      return parsed.positionals.length === 0
        ? readsStdin
        : validateProjectPaths(parsed.positionals, cwd, 1, 5);
    }
    case "uniq": {
      // Strictly at most 1 positional argument: `uniq input output` writes `output`!
      const parsed = parseAllowedArgs(args, UNIQ_SCHEMA, cwd);
      if (!parsed) return false;
      return parsed.positionals.length === 0
        ? readsStdin
        : validateProjectPaths(parsed.positionals, cwd, 1, 1);
    }
    case "tr": {
      if (!readsStdin) return false;
      const parsed = parseAllowedArgs(args, TR_SCHEMA, cwd);
      return (
        parsed !== null &&
        parsed.positionals.length >= 1 &&
        parsed.positionals.length <= 2
      );
    }
    case "grep":
    case "egrep":
    case "fgrep": {
      const parsed = parseAllowedArgs(args, GREP_SCHEMA, cwd);
      if (!parsed) return false;
      const hasExpr = parsed.flags.has("-e") || parsed.flags.has("--regexp");
      const recursive =
        parsed.flags.has("-r") || parsed.flags.has("-R") || parsed.flags.has("--recursive");
      let paths: readonly string[];
      if (hasExpr) {
        paths = parsed.positionals;
      } else {
        if (parsed.positionals.length < 1 || !isSafeSearchPattern(parsed.positionals[0]!)) {
          return false;
        }
        paths = parsed.positionals.slice(1);
      }
      if (paths.length === 0) {
        if (readsStdin) return true;
        return recursive && normalizeProjectCwd(cwd) !== null;
      }
      return validateProjectPaths(paths, cwd, 1, 5);
    }
    case "rg": {
      const parsed = parseAllowedArgs(args, RG_SCHEMA, cwd);
      if (!parsed) return false;
      if (parsed.flags.has("--files")) {
        if (!normalizeProjectCwd(cwd)) return false;
        return parsed.positionals.length === 0
          ? true
          : validateProjectPaths(parsed.positionals, cwd, 1, 5);
      }
      const hasExpr = parsed.flags.has("-e") || parsed.flags.has("--regexp");
      let paths: readonly string[];
      if (hasExpr) {
        paths = parsed.positionals;
      } else {
        if (parsed.positionals.length < 1 || !isSafeSearchPattern(parsed.positionals[0]!)) {
          return false;
        }
        paths = parsed.positionals.slice(1);
      }
      if (paths.length === 0) {
        return readsStdin || normalizeProjectCwd(cwd) !== null;
      }
      return validateProjectPaths(paths, cwd, 1, 5);
    }
    case "jq": {
      const parsed = parseAllowedArgs(args, JQ_SCHEMA, cwd);
      if (!parsed) return false;
      if (parsed.positionals.length < 1) return false;
      const [filter, ...paths] = parsed.positionals;
      if (!filter || filter.length > 200 || /\b(?:env|input_filename|inputs?)\b/.test(filter)) {
        return false;
      }
      if (paths.length === 0) {
        return readsStdin || parsed.flags.has("-n") || parsed.flags.has("--null-input");
      }
      return validateProjectPaths(paths, cwd, 1, 5);
    }
    case "shasum": {
      const parsed = parseAllowedArgs(args, SHASUM_SCHEMA, cwd);
      if (!parsed) return false;
      return parsed.positionals.length === 0
        ? readsStdin
        : validateProjectPaths(parsed.positionals, cwd, 1, 5);
    }
    case "sha256sum": {
      const parsed = parseAllowedArgs(args, { allowDoubleDash: true }, cwd);
      if (!parsed) return false;
      return parsed.positionals.length === 0
        ? readsStdin
        : validateProjectPaths(parsed.positionals, cwd, 1, 5);
    }
    case "md5": {
      const parsed = parseAllowedArgs(args, MD5_SCHEMA, cwd);
      return parsed !== null && validateProjectPaths(parsed.positionals, cwd, 1, 5);
    }
    default:
      return false;
  }
}

/**
 * `true` ONLY for strictly read-only commands whose name, every flag, and
 * positional arguments match the explicit allowlist and whose paths stay
 * strictly inside the project directory. `cwd` is where the command runs
 * (the desktop default is the home folder).
 */
export function isReadOnlyShellCommand(command: string, cwd?: string): boolean {
  const segments = splitSafeShellSegments(command);
  if (!segments) return false;
  return segments.every((segment, index) => isReadOnlyShellSegment(segment, cwd, index === 0));
}

/**
 * `true` when the command reads files in the home folder, outside the project,
 * dotfiles, `.env`, keys or other secrets — the reads that need one tap.
 * The desktop main process uses it to label its own check the same way the pill does.
 */
export function shellCommandReadsPrivateFiles(command: string, cwd?: string): boolean {
  const segments = splitSafeShellSegments(command);
  if (!segments) return false;
  const project = normalizeProjectCwd(cwd);
  return segments.some((segment, index) => {
    const tokens = tokenizeShellSegment(segment);
    if (!tokens || tokens.length === 0) return false;
    const cmd = tokens[0]!;
    const args = tokens.slice(1);
    if (args.some((arg) => SENSITIVE_NAME_RE.test(arg))) return true;
    if (!CONTENT_READERS.has(cmd)) return false;
    const nonFlags = args.filter((arg) => !arg.startsWith("-"));
    if (nonFlags.some((arg) => isSensitiveShellPath(arg, cwd))) return true;
    if (!project) {
      const readsStdin = index !== 0;
      const recursive =
        cmd === "rg" ||
        cmd === "find" ||
        cmd === "tree" ||
        ((cmd === "grep" || cmd === "egrep" || cmd === "fgrep") &&
          args.some((a) => /^-[a-zA-Z]*[rR]/.test(a) || a === "--recursive"));
      if (!readsStdin && recursive) return true;
      const firstIsPattern =
        cmd === "grep" || cmd === "egrep" || cmd === "fgrep" || cmd === "jq" || cmd === "rg";
      const files = firstIsPattern ? nonFlags.slice(1) : nonFlags;
      return files.length > 0;
    }
    return false;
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
