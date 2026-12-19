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

const NON_ASCII_SPACE_OR_FORMAT_RE = /[\p{White_Space}\p{Cf}]/u;

/**
 * Conservative character guard: reject control characters (including `\0`, `\t`,
 * `\r`, `\n`, C0/C1 controls), any Unicode whitespace outside ASCII space (`0x20`),
 * Unicode format/bidi/zero-width characters (`Cf`), and any backslash (`\`) anywhere
 * — including inside quotes, where zsh and JS parsing rules diverge.
 */
export function hasUnsafeShellChars(command: string): boolean {
  if (command.includes("\\")) return true;
  for (const ch of command) {
    const code = ch.codePointAt(0)!;
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
    if (code !== 0x20 && NON_ASCII_SPACE_OR_FORMAT_RE.test(ch)) return true;
  }
  return false;
}

function trimAsciiSpaces(value: string): string {
  return value.replace(/^ +| +$/g, "");
}

/**
 * Splits a shell line strictly on single pipes (`|`).
 * Rejects redirections (`>`, `<`), command/variable substitutions (`$(`, `` ` ``,
 * `${`, `$VAR`), command chaining (`;`, `&&`, `||`, `&`), subshells/groups
 * (`(`, `)`, `{`, `}`), backslashes, control chars, Unicode whitespace, and unclosed quotes.
 */
function splitSafeShellSegments(command: string): string[] | null {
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
      (ch === "$" && next && /[({A-Za-z0-9_@*#?$!-]/.test(next))
    ) {
      return null;
    }
    if (ch === "|") {
      // `||` is conditional chaining, not a pipe.
      if (next === "|") return null;
      const piece = trimAsciiSpaces(current);
      if (!piece) return null;
      segments.push(piece);
      current = "";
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

interface ShellToken {
  readonly value: string;
  readonly quoted: boolean;
}

function tokenizeShellSegment(segment: string): ShellToken[] | null {
  if (hasUnsafeShellChars(segment)) return null;
  const tokens: ShellToken[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let hasToken = false;
  let quoted = false;
  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i]!;
    if (quote === "'") {
      if (ch === "'") quote = null;
      else current += ch;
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
      quoted = true;
      continue;
    }
    if (ch === " ") {
      if (hasToken) {
        tokens.push({ value: current, quoted });
        current = "";
        hasToken = false;
        quoted = false;
      }
      continue;
    }
    current += ch;
    hasToken = true;
  }
  if (quote !== null) return null;
  if (hasToken) tokens.push({ value: current, quoted });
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

/** True if `cwd` lexically looks like a valid project folder (not home, system, or sensitive). */
export function isSafeProjectCwd(cwd: string | undefined): boolean {
  return normalizeProjectCwd(cwd) !== null;
}

export interface SafeShellPathArg {
  readonly raw: string;
  readonly unquoted: boolean;
  readonly argIndex: number;
  readonly changesSegmentCwd?: boolean;
}

export interface ParsedReadOnlyShellSegment {
  readonly command: string;
  readonly args: readonly string[];
  readonly pathArgs: readonly SafeShellPathArg[];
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
  if (
    slashified.split("/").some((part) => part === ".." || (part.startsWith(".") && part !== "."))
  ) {
    return true;
  }
  if (slashified === "~" || slashified.startsWith("~") || slashified.startsWith("/")) {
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
  if (
    slashified.split("/").some((part) => part === ".." || (part.startsWith(".") && part !== "."))
  ) {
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
  /** Index of each positional inside the `args` array passed to `parseAllowedArgs`. */
  readonly positionalIndices: readonly number[];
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
  const positionalIndices: number[] = [];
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
      positionalIndices.push(i);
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
      positionalIndices.push(i);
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

  return { flags, flagValues, positionals, positionalIndices, doubleDashIndex };
}

function collectProjectPaths(
  paths: readonly string[],
  indices: readonly number[],
  argTokens: readonly ShellToken[],
  cwd: string | undefined,
  min: number,
  max: number,
  out: SafeShellPathArg[],
  indexOffset = 0,
): boolean {
  if (paths.length < min || paths.length > max) return false;
  for (let i = 0; i < paths.length; i += 1) {
    const raw = paths[i]!;
    if (resolveSafeProjectPath(raw, cwd) === null) return false;
    const argIndex = indexOffset + indices[i]!;
    out.push({ raw, unquoted: !argTokens[argIndex]!.quoted, argIndex });
  }
  return true;
}

function isSafeSearchPattern(value: string): boolean {
  return value.length > 0 && value.length <= 200 && !value.includes("\0");
}

function isSingleChar(value: string): boolean {
  return value.length === 1 && !value.includes("\0");
}

function isSafeGitRef(value: string): boolean {
  if (!value || value.length > 160 || !SAFE_GIT_REF_RE.test(value)) return false;
  if (
    value.startsWith("-") ||
    value.startsWith("/") ||
    value.startsWith("~") ||
    value.startsWith(".")
  ) {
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

function isReadOnlyGitSegment(
  args: readonly string[],
  argTokens: readonly ShellToken[],
  cwd: string | undefined,
  pathArgs: SafeShellPathArg[],
): boolean {
  let effectiveCwd = cwd;
  let idx = 0;
  while (idx < args.length) {
    const token = args[idx]!;
    if (token === "-C") {
      if (idx + 1 >= args.length) return false;
      const dirArg = args[idx + 1]!;
      const resolved = resolveSafeProjectPath(dirArg, effectiveCwd);
      if (!resolved) return false;
      pathArgs.push({
        raw: dirArg,
        unquoted: !argTokens[idx + 1]!.quoted,
        argIndex: idx + 1,
        changesSegmentCwd: true,
      });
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
  const restOffset = idx + 1;
  const rest = args.slice(restOffset);
  const addPaths = (p: readonly string[], pi: readonly number[], min: number, max: number) =>
    collectProjectPaths(p, pi, argTokens, effectiveCwd, min, max, pathArgs, restOffset);

  switch (sub) {
    case "status": {
      const parsed = parseAllowedArgs(rest, GIT_STATUS_SCHEMA, effectiveCwd);
      if (!parsed) return false;
      return parsed.positionals.length === 0
        ? true
        : addPaths(parsed.positionals, parsed.positionalIndices, 1, 5);
    }
    case "diff": {
      const parsed = parseAllowedArgs(rest, GIT_DIFF_SCHEMA, effectiveCwd);
      if (!parsed) return false;
      const splitAt = parsed.doubleDashIndex ?? parsed.positionals.length;
      const refs = parsed.positionals.slice(0, splitAt);
      const paths = parsed.positionals.slice(splitAt);
      if (refs.length > 2 || !refs.every((r) => isSafeGitRef(r))) return false;
      return paths.length === 0
        ? true
        : addPaths(paths, parsed.positionalIndices.slice(splitAt), 1, 5);
    }
    case "log": {
      const parsed = parseAllowedArgs(rest, GIT_LOG_SCHEMA, effectiveCwd);
      if (!parsed) return false;
      const splitAt = parsed.doubleDashIndex ?? parsed.positionals.length;
      const refs = parsed.positionals.slice(0, splitAt);
      const paths = parsed.positionals.slice(splitAt);
      if (refs.length > 2 || !refs.every((r) => isSafeGitRef(r))) return false;
      return paths.length === 0
        ? true
        : addPaths(paths, parsed.positionalIndices.slice(splitAt), 1, 5);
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
      return paths.length === 0
        ? true
        : addPaths(paths, parsed.positionalIndices.slice(splitAt), 1, 5);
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
        : addPaths(parsed.positionals, parsed.positionalIndices, 1, 5);
    }
    case "ls-tree": {
      const parsed = parseAllowedArgs(rest, GIT_LS_TREE_SCHEMA, effectiveCwd);
      if (!parsed) return false;
      if (parsed.positionals.length < 1 || parsed.positionals.length > 5) return false;
      const [treeish, ...paths] = parsed.positionals;
      if (!isSafeGitRef(treeish!)) return false;
      return paths.length === 0 ? true : addPaths(paths, parsed.positionalIndices.slice(1), 1, 4);
    }
    case "blame": {
      const parsed = parseAllowedArgs(rest, GIT_BLAME_SCHEMA, effectiveCwd);
      if (!parsed) return false;
      if (parsed.positionals.length === 1) {
        return addPaths(parsed.positionals, parsed.positionalIndices, 1, 1);
      }
      if (parsed.positionals.length === 2) {
        return (
          isSafeGitRef(parsed.positionals[0]!) &&
          addPaths(parsed.positionals.slice(1), parsed.positionalIndices.slice(1), 1, 1)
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
      let pathIndices: readonly number[];
      if (hasExpr) {
        if (beforeDash.length > 0) return false;
        paths = afterDash;
        pathIndices = parsed.positionalIndices.slice(splitAt);
      } else {
        if (beforeDash.length < 1 || !isSafeSearchPattern(beforeDash[0]!)) return false;
        paths = [...beforeDash.slice(1), ...afterDash];
        pathIndices = [
          ...parsed.positionalIndices.slice(1, splitAt),
          ...parsed.positionalIndices.slice(splitAt),
        ];
      }
      return paths.length === 0 ? true : addPaths(paths, pathIndices, 1, 5);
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

function isReadOnlyFindSegment(
  args: readonly string[],
  argTokens: readonly ShellToken[],
  cwd: string | undefined,
  pathArgs: SafeShellPathArg[],
): boolean {
  if (!normalizeProjectCwd(cwd)) return false;
  let i = 0;
  const paths: string[] = [];
  const pathIndices: number[] = [];
  while (i < args.length && !args[i]!.startsWith("-") && args[i] !== "!") {
    paths.push(args[i]!);
    pathIndices.push(i);
    i += 1;
  }
  if (paths.length > 5) return false;
  if (paths.length > 0 && !collectProjectPaths(paths, pathIndices, argTokens, cwd, 1, 5, pathArgs))
    return false;

  const BOOL_PRIMARIES = new Set([
    "-not",
    "-and",
    "-or",
    "-a",
    "-o",
    "-empty",
    "-print",
    "-print0",
    "-depth",
  ]);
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

function parseReadOnlyShellSegment(
  segment: string,
  cwd: string | undefined,
  isFirst: boolean,
): ParsedReadOnlyShellSegment | null {
  const tokens = tokenizeShellSegment(segment);
  if (!tokens || tokens.length === 0) return null;
  const cmd = tokens[0]!.value;
  if (cmd.includes("=") || cmd.includes("/") || !SAFE_COMMAND_NAME_RE.test(cmd)) return null;
  const argTokens = tokens.slice(1);
  const args = argTokens.map((t) => t.value);
  if (args.some((arg) => SENSITIVE_NAME_RE.test(arg))) return null;
  const readsStdin = !isFirst;
  const pathArgs: SafeShellPathArg[] = [];
  const addPaths = (p: readonly string[], pi: readonly number[], min: number, max: number) =>
    collectProjectPaths(p, pi, argTokens, cwd, min, max, pathArgs);
  const noPos = (schema: FlagSchema) => {
    const p = parseAllowedArgs(args, schema, cwd);
    return p !== null && p.positionals.length === 0;
  };
  const stdinOrPaths = (schema: FlagSchema, max: number) => {
    const p = parseAllowedArgs(args, schema, cwd);
    return (
      p !== null &&
      (p.positionals.length === 0
        ? readsStdin
        : addPaths(p.positionals, p.positionalIndices, 1, max))
    );
  };
  const optPaths = (schema: FlagSchema, max: number, requireProject = false) => {
    if (requireProject && !normalizeProjectCwd(cwd)) return false;
    const p = parseAllowedArgs(args, schema, cwd);
    return (
      p !== null &&
      (p.positionals.length === 0 || addPaths(p.positionals, p.positionalIndices, 1, max))
    );
  };

  let ok = false;
  if (VERSION_ONLY_RUNTIMES.has(cmd)) {
    ok =
      args.length === 1 &&
      (args[0] === "-v" || args[0] === "-V" || args[0] === "--version" || args[0] === "version");
    return ok ? { command: cmd, args, pathArgs } : null;
  }

  switch (cmd) {
    case "git":
      ok = isReadOnlyGitSegment(args, argTokens, cwd, pathArgs);
      break;
    case "find":
      ok = isReadOnlyFindSegment(args, argTokens, cwd, pathArgs);
      break;
    case "curl":
      ok = isReadOnlyCurlSegment(args);
      break;
    case "lsof":
      ok = isReadOnlyLsofSegment(args);
      break;
    case "brew":
      ok = isReadOnlyBrewSegment(args);
      break;
    case "gh":
      ok = isReadOnlyGhSegment(args);
      break;
    case "whoami":
    case "uptime":
    case "vm_stat":
    case "cal":
      ok = args.length === 0;
      break;
    case "pwd":
      ok = noPos(PWD_SCHEMA);
      break;
    case "id":
      ok = noPos(ID_SCHEMA);
      break;
    case "uname":
      ok = noPos(UNAME_SCHEMA);
      break;
    case "sw_vers":
      ok = noPos(SW_VERS_SCHEMA);
      break;
    case "hostname":
      ok = noPos({ boolFlags: new Set(["-s", "-f"]) });
      break;
    case "date": {
      const parsed = parseAllowedArgs(args, DATE_SCHEMA, cwd);
      ok =
        parsed !== null &&
        (parsed.positionals.length === 0 ||
          (parsed.positionals.length === 1 &&
            /^\+[a-zA-Z0-9%:.,/_ -]{1,64}$/.test(parsed.positionals[0]!)));
      break;
    }
    case "which": {
      const parsed = parseAllowedArgs(args, WHICH_SCHEMA, cwd);
      ok =
        parsed !== null &&
        parsed.positionals.length >= 1 &&
        parsed.positionals.length <= 5 &&
        parsed.positionals.every((p) => SAFE_COMMAND_NAME_RE.test(p));
      break;
    }
    case "ifconfig":
      ok = args.length === 0 || (args.length === 1 && SAFE_IFACE_RE.test(args[0]!));
      break;
    case "sysctl": {
      const parsed = parseAllowedArgs(args, { boolFlags: new Set(["-n", "-a"]) }, cwd);
      ok =
        parsed !== null &&
        (parsed.flags.has("-a")
          ? parsed.positionals.length === 0
          : parsed.positionals.length >= 1 &&
            parsed.positionals.length <= 5 &&
            parsed.positionals.every((p) => SAFE_COMMAND_NAME_RE.test(p)));
      break;
    }
    case "ps": {
      const parsed = parseAllowedArgs(args, PS_SCHEMA, cwd);
      ok =
        parsed !== null &&
        (parsed.positionals.length === 0 ||
          (parsed.positionals.length === 1 && /^[auxefw]+$/.test(parsed.positionals[0]!)));
      break;
    }
    case "pgrep": {
      const parsed = parseAllowedArgs(args, PGREP_SCHEMA, cwd);
      ok =
        parsed !== null &&
        parsed.positionals.length === 1 &&
        isSafeSearchPattern(parsed.positionals[0]!);
      break;
    }
    case "echo": {
      const parsed = parseAllowedArgs(args, ECHO_SCHEMA, cwd);
      ok = parsed !== null && parsed.positionals.length <= 20;
      break;
    }
    case "df":
      ok = optPaths(DF_SCHEMA, 1);
      break;
    case "du":
      ok = optPaths(DU_SCHEMA, 5, true);
      break;
    case "ls":
      ok = optPaths(LS_SCHEMA, 5);
      break;
    case "tree":
      ok = optPaths(TREE_SCHEMA, 3, true);
      break;
    case "stat":
    case "file":
    case "md5": {
      const parsed = parseAllowedArgs(
        args,
        cmd === "stat" ? STAT_SCHEMA : cmd === "file" ? FILE_SCHEMA : MD5_SCHEMA,
        cwd,
      );
      ok = parsed !== null && addPaths(parsed.positionals, parsed.positionalIndices, 1, 5);
      break;
    }
    case "basename":
      ok =
        (args.length === 1 || args.length === 2) &&
        (args.length === 1 || SAFE_COMMAND_NAME_RE.test(args[1]!)) &&
        addPaths([args[0]!], [0], 1, 1);
      break;
    case "dirname":
      ok = args.length === 1 && addPaths([args[0]!], [0], 1, 1);
      break;
    case "cat":
      ok = stdinOrPaths(CAT_SCHEMA, 5);
      break;
    case "head":
    case "tail":
      ok = stdinOrPaths(HEAD_TAIL_SCHEMA, 5);
      break;
    case "wc":
      ok = stdinOrPaths(WC_SCHEMA, 10);
      break;
    case "cut":
      ok = stdinOrPaths(CUT_SCHEMA, 5);
      break;
    case "sort":
      ok = stdinOrPaths(SORT_SCHEMA, 5);
      break;
    case "uniq":
      // Strictly at most 1 positional argument: `uniq input output` writes `output`!
      ok = stdinOrPaths(UNIQ_SCHEMA, 1);
      break;
    case "shasum":
      ok = stdinOrPaths(SHASUM_SCHEMA, 5);
      break;
    case "sha256sum":
      ok = stdinOrPaths({ allowDoubleDash: true }, 5);
      break;
    case "tr": {
      const parsed = readsStdin ? parseAllowedArgs(args, TR_SCHEMA, cwd) : null;
      ok = parsed !== null && parsed.positionals.length >= 1 && parsed.positionals.length <= 2;
      break;
    }
    case "grep":
    case "egrep":
    case "fgrep": {
      const parsed = parseAllowedArgs(args, GREP_SCHEMA, cwd);
      if (!parsed) return null;
      const hasExpr = parsed.flags.has("-e") || parsed.flags.has("--regexp");
      const recursive =
        parsed.flags.has("-r") || parsed.flags.has("-R") || parsed.flags.has("--recursive");
      const paths = hasExpr ? parsed.positionals : parsed.positionals.slice(1);
      const pathIndices = hasExpr ? parsed.positionalIndices : parsed.positionalIndices.slice(1);
      if (
        !hasExpr &&
        (parsed.positionals.length < 1 || !isSafeSearchPattern(parsed.positionals[0]!))
      )
        return null;
      ok =
        paths.length === 0
          ? readsStdin || (recursive && normalizeProjectCwd(cwd) !== null)
          : addPaths(paths, pathIndices, 1, 5);
      break;
    }
    case "rg": {
      const parsed = parseAllowedArgs(args, RG_SCHEMA, cwd);
      if (!parsed) return null;
      if (parsed.flags.has("--files")) {
        ok =
          normalizeProjectCwd(cwd) !== null &&
          (parsed.positionals.length === 0 ||
            addPaths(parsed.positionals, parsed.positionalIndices, 1, 5));
        break;
      }
      const hasExpr = parsed.flags.has("-e") || parsed.flags.has("--regexp");
      const paths = hasExpr ? parsed.positionals : parsed.positionals.slice(1);
      const pathIndices = hasExpr ? parsed.positionalIndices : parsed.positionalIndices.slice(1);
      if (
        !hasExpr &&
        (parsed.positionals.length < 1 || !isSafeSearchPattern(parsed.positionals[0]!))
      )
        return null;
      ok =
        paths.length === 0
          ? readsStdin || normalizeProjectCwd(cwd) !== null
          : addPaths(paths, pathIndices, 1, 5);
      break;
    }
    case "jq": {
      const parsed = parseAllowedArgs(args, JQ_SCHEMA, cwd);
      if (!parsed || parsed.positionals.length < 1) return null;
      const [filter, ...paths] = parsed.positionals;
      if (!filter || filter.length > 200 || /\b(?:env|input_filename|inputs?)\b/.test(filter))
        return null;
      ok =
        paths.length === 0
          ? readsStdin || parsed.flags.has("-n") || parsed.flags.has("--null-input")
          : addPaths(paths, parsed.positionalIndices.slice(1), 1, 5);
      break;
    }
    default:
      return null;
  }
  return ok ? { command: cmd, args, pathArgs } : null;
}

/**
 * Pure lexical parser/validator for strictly read-only commands (no disk access).
 * Returns the parsed pipeline segments and their path arguments, or `null` if the
 * command requires user confirmation. Desktop main process runs disk `realpath`
 * checks on `pathArgs` and executes the returned segments directly without a shell.
 */
export function parseReadOnlyShellCommand(
  command: string,
  cwd?: string,
): readonly ParsedReadOnlyShellSegment[] | null {
  const segments = splitSafeShellSegments(command);
  if (!segments) return null;
  const parsed: ParsedReadOnlyShellSegment[] = [];
  for (let i = 0; i < segments.length; i += 1) {
    const seg = parseReadOnlyShellSegment(segments[i]!, cwd, i === 0);
    if (!seg) return null;
    parsed.push(seg);
  }
  return parsed;
}

/**
 * `true` ONLY for strictly read-only commands whose name, every flag, and
 * positional arguments match the explicit allowlist and whose paths stay
 * strictly inside the project directory. `cwd` is where the command runs
 * (the desktop default is the home folder).
 */
export function isReadOnlyShellCommand(command: string, cwd?: string): boolean {
  return parseReadOnlyShellCommand(command, cwd) !== null;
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
    const cmd = tokens[0]!.value;
    const args = tokens.slice(1).map((t) => t.value);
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
