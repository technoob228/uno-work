/**
 * A bot's task works on the person's computer with the person's own hands: any
 * command, no question for each (Misha 24.12: "без тупых апрувов на каждое
 * действие, главное чтоб доступ другим был изолирован"). What holds it:
 * - only a task its owner gave gets a pass (`botPass.ts`; the bot service
 *   gives none to a stranger's message or to a turn nobody asked for), and only
 *   while the computer is open to bots;
 * - keys, passwords, keychain and everything in `closed-to-bots.json` are
 *   refused immediately without asking the person;
 * - containers, other machines and full runs are refused, as for chats;
 * - every command is in the journal here and there, "Stop" and closing the
 *   computer to bots end what runs, and keys are cut from what comes back.
 *
 * An executor's shell gives up after two minutes, so each command is a job here
 * and the caller comes back for its end (`wait`).
 *
 * @module myComputer/botHands
 */
import { randomBytes } from "node:crypto";

import { createSecretRedactor } from "../onboarding/secretRedactor.ts";
import {
  commandLine,
  macSideRefusal,
  MAC_SIDE_REFUSALS,
  type MacSide,
} from "../chatRequests/macSide.ts";
import { rootsHere } from "./botLook.ts";
import type { BotPass } from "./botPass.ts";
import { closedToBots } from "./closedToBots.ts";
import { MyComputerFailure } from "./myComputerCore.ts";
import type { MyComputerShape } from "./MyComputerService.ts";
import { STOPPED_MESSAGE } from "./trust/decide.ts";
import { absoluteRaw, expandHome, isInside, normalizePosix } from "./trust/pathPolicy.ts";
import { MAX_RESOLVE_PATHS, parseResolverOutput, resolverCommand } from "./trust/resolver.ts";
import { assignmentName, parseShell, type Segment, type Word } from "./trust/shellParse.ts";
import { shQuote } from "./workspaceTools.ts";

export const MAX_COMMAND_CHARS = 20_000;
export const MAX_TIMEOUT_S = 1_800;
const DEFAULT_TIMEOUT_S = 600;
/** Running at once: per task, and in all. */
const PER_TASK = 4;
const IN_ALL = 24;
const KEEP_ENDED_MS = 15 * 60_000;
const ACCESS_CHECK_MS = 10_000;
const RESOLVER_TIMEOUT_MS = 15_000;
const RESOLVER_OUTPUT_BYTES = 1024 * 1024;
const RESOLVER_CHUNK_SIZE = Math.min(100, MAX_RESOLVE_PATHS);

export interface BotHandsDeps {
  readonly api: Pick<MyComputerShape, "core" | "trust" | "judge">;
  readonly macSide: MacSide;
  readonly now?: () => number;
  readonly accessCheckMs?: number;
}

export type BotCommandEnd =
  | {
      readonly state: "done";
      readonly exitCode: number | null;
      readonly output: string;
      readonly cutBytes: number;
      readonly timedOut: boolean;
      readonly seconds: number;
    }
  | { readonly state: "refused"; readonly message: string };

export type BotCommandAnswer = BotCommandEnd | { readonly state: "waiting"; readonly id: string };

class Refusal extends Error {}

interface Job {
  readonly id: string;
  readonly passId: string;
  readonly abort: AbortController;
  end: BotCommandEnd | null;
  endedAt: number;
  readonly ended: Promise<void>;
}

export interface BotHands {
  readonly run: (
    pass: BotPass,
    input: {
      readonly command: string;
      readonly cwd?: string | undefined;
      readonly timeoutS?: number | undefined;
    },
    waitMs: number,
  ) => Promise<BotCommandAnswer>;
  /** Null: no such command of this task. */
  readonly wait: (pass: BotPass, id: string, waitMs: number) => Promise<BotCommandAnswer | null>;
  readonly stop: (pass: BotPass, id: string) => boolean;
}

// ── Keys, passwords, keychain and closed-to-bots.json ────────────────────

const SAFE_DEVICES = new Set([
  "/dev/null",
  "/dev/stdout",
  "/dev/stderr",
  "/dev/tty",
  "/dev/zero",
  "/dev/stdin",
]);

const isSafeDevice = (normalized: string) =>
  SAFE_DEVICES.has(normalized) || normalized.startsWith("/dev/fd/");

/** What closes `raw` for bots (skipping safe devices like `/dev/null`), or null. */
export function closedBotPath(raw: string, home: string): string | null {
  const norm = normalizePosix(raw);
  if (isSafeDevice(norm)) return null;
  return closedToBots(norm, home);
}

const SECRET_PROGRAMS: Readonly<Record<string, string>> = {
  security: "the keychain (security)",
  "secret-tool": "the system keyring (secret-tool)",
  "kwallet-query": "the system wallet (kwallet-query)",
  pass: "the password store (pass)",
  op: "1Password (op)",
  bw: "Bitwarden (bw)",
  lpass: "LastPass (lpass)",
};

const SECRET_APPS =
  /^(keychain access|1password.*|bitwarden|keepass.*|lastpass|dashlane|nordpass|proton ?pass)(\.app)?$/i;

const SHELL_NAMES = new Set(["sh", "bash", "zsh", "dash", "ksh", "ash", "mksh"]);
const KEYWORDS = new Set([
  "if",
  "then",
  "else",
  "elif",
  "fi",
  "do",
  "done",
  "while",
  "until",
  "!",
  "{",
  "}",
  "time",
]);

const INLINE_FLAGS: Readonly<Record<string, ReadonlySet<string>>> = {
  python: new Set(["-c"]),
  python2: new Set(["-c"]),
  python3: new Set(["-c"]),
  node: new Set(["-e", "--eval", "-p", "--print"]),
  bun: new Set(["-e", "--eval", "-p", "--print"]),
  ruby: new Set(["-e"]),
  perl: new Set(["-e", "-E"]),
  php: new Set(["-r"]),
  osascript: new Set(["-e"]),
};

const INLINE_FIRST_ARG = new Set(["awk", "gawk", "mawk", "nawk", "sed"]);

const PRIVILEGE_PROGRAMS = new Set(["sudo", "su", "doas"]);
const POWER_PROGRAMS = new Set(["shutdown", "reboot", "halt", "poweroff"]);
const DISK_FORMAT_PROGRAMS = new Set([
  "mkfs",
  "newfs",
  "fdisk",
  "parted",
  "gdisk",
  "sfdisk",
  "wipefs",
  "blkdiscard",
  "pdisk",
]);
const RAW_DISK_PATH_RE = /^\/dev\/(?:r?disk\d|sd[a-z]|nvme\d|hd[a-z]|vd[a-z]|mmcblk\d)/i;
const FIND_SENSITIVE_EXEC = new Set([
  "cat",
  "head",
  "tail",
  "less",
  "more",
  "grep",
  "egrep",
  "fgrep",
  "rg",
  "awk",
  "gawk",
  "sed",
  "base64",
  "xxd",
  "hexdump",
  "od",
  "strings",
  "cp",
  "mv",
  "tar",
  "zip",
  "rsync",
  "curl",
  "wget",
  "sh",
  "bash",
  "zsh",
  "dash",
  "ksh",
  "python",
  "python2",
  "python3",
  "node",
  "bun",
  "ruby",
  "perl",
  "php",
  "open",
  "pbcopy",
]);
/** Searching a project's files is everyday work, the same as `grep -r`. */
const FIND_SEARCH_EXEC = new Set(["grep", "egrep", "fgrep", "rg"]);
const GREP_PROGRAMS = new Set(["grep", "egrep", "fgrep", "ggrep"]);
const ALWAYS_RECURSIVE_SEARCH_PROGRAMS = new Set(["rg", "ag", "ack", "pt", "sift", "ug", "ugrep"]);
const GREP_VALUE_FLAGS = new Set([
  "-e",
  "--regexp",
  "-f",
  "--file",
  "-m",
  "--max-count",
  "-A",
  "--after-context",
  "-B",
  "--before-context",
  "-C",
  "--context",
  "-d",
  "--directories",
  "-D",
  "--devices",
  "--include",
  "--exclude",
  "--exclude-from",
  "--exclude-dir",
  "--label",
  "--binary-files",
  "--color",
  "--colour",
]);
const RG_VALUE_FLAGS = new Set([
  "-e",
  "--regexp",
  "-f",
  "--file",
  "-g",
  "--glob",
  "--iglob",
  "-t",
  "--type",
  "-T",
  "--type-not",
  "--type-add",
  "--type-clear",
  "-A",
  "--after-context",
  "-B",
  "--before-context",
  "-C",
  "--context",
  "-m",
  "--max-count",
  "-d",
  "--max-depth",
  "--maxdepth",
  "-M",
  "--max-columns",
  "-j",
  "--threads",
  "--color",
  "--colors",
  "--encoding",
  "-E",
  "--engine",
  "--ignore-file",
  "--pre",
  "--pre-glob",
  "--replace",
  "-r",
  "--sort",
  "--sortr",
  "-G",
  "--ignore",
  "--ignore-dir",
  "--path-to-ignore",
  "-W",
  "--width",
]);
const BROAD_SEARCH_MESSAGE =
  "recursive search across the whole home folder; search inside a specific folder (such as ~/Downloads, ~/Documents, or a project folder) instead";

const CLOSED_DOT_GLOB_TARGETS: ReadonlyArray<string> = [
  ".ssh",
  ".aws",
  ".gnupg",
  ".gpg",
  ".kube",
  ".docker",
  ".azure",
  ".password-store",
  ".credentials",
  ".secrets",
  ".colima",
  ".orbstack",
  ".lima",
  ".uno-connect",
  ".unowork",
  ".uno-work",
  ".uno",
  ".config",
  ".composer",
  ".local",
  ".codex",
  ".gemini",
  ".claude",
  ".claude.json",
  ".cargo",
  ".gem",
  ".m2",
  ".gradle",
  ".terraform.d",
  ".wrangler",
  ".fly",
  ".railway",
  ".supabase",
  ".vault-token",
  ".mcp-auth",
  ".cloudflared",
  ".cursor",
  ".git",
  ".env",
  ".env.local",
  ".envrc",
  ".netrc",
  ".git-credentials",
  ".npmrc",
  ".pypirc",
  ".pgpass",
  ".my.cnf",
  ".mylogin.cnf",
  ".boto",
  ".s3cfg",
  ".dockercfg",
  ".htpasswd",
  ".zsh_history",
  ".bash_history",
  ".dev.vars",
  ".flaskenv",
  ".mcp.json",
  ".yarnrc",
];

const CLOSED_NAMED_GLOB_TARGETS: ReadonlyArray<string> = [
  "id_rsa",
  "id_dsa",
  "id_ecdsa",
  "id_ed25519",
  "authorized_keys",
  "keychains",
  "keychain-2.db",
  "login.keychain",
  "login.keychain-db",
  "deploy_key",
  "ssh_key",
  "private_key",
  "server_key",
  "host_key",
  "credentials.json",
  "credentials.yaml",
  "secrets.json",
  "secrets.yaml",
  "passwords.txt",
  "passwords.md",
  "client_secret.json",
  "service_account.json",
  "service-account.json",
  "firebase-adminsdk.json",
  "kubeconfig",
  "wp-config.php",
  "auth.json",
  "servers.csv",
];

const CLOSED_EXT_GLOB_TARGETS: ReadonlyArray<string> = [
  "pem",
  "key",
  "p12",
  "p8",
  "pfx",
  "jks",
  "keystore",
  "kdbx",
  "ppk",
  "gpg",
  "ovpn",
  "mobileconfig",
  "tfstate",
  "tfvars",
  "env",
];

function globSegmentToRegex(segment: string): RegExp {
  let pattern = "^";
  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i]!;
    if (ch === "*") {
      pattern += ".*";
    } else if (ch === "?") {
      pattern += ".";
    } else if (ch === "[") {
      let j = i + 1;
      if (j < segment.length && (segment[j] === "!" || segment[j] === "^")) j += 1;
      if (j < segment.length && segment[j] === "]") j += 1;
      while (j < segment.length && segment[j] !== "]") j += 1;
      if (j < segment.length) {
        let inner = segment.slice(i + 1, j);
        if (inner.startsWith("!")) inner = `^${inner.slice(1)}`;
        pattern += `[${inner}]`;
        i = j;
      } else {
        pattern += "\\[";
      }
    } else {
      pattern += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`${pattern}$`, "i");
}

function globSegmentClosedReason(segment: string, isDirectChildOfHome: boolean): string | null {
  const re = globSegmentToRegex(segment);
  if (segment.startsWith(".")) {
    const hit = CLOSED_DOT_GLOB_TARGETS.find((name) => re.test(name));
    if (hit !== undefined) return `glob matching closed path (${segment})`;
    return null;
  }
  if (isDirectChildOfHome && !/^[*?]+$/.test(segment) && re.test("library")) {
    return `glob matching ~/Library (${segment})`;
  }
  const firstMeta = segment.search(/[*?[]/);
  const literalPrefix = firstMeta < 0 ? segment : segment.slice(0, firstMeta);
  if (literalPrefix.length >= 3) {
    const hit = CLOSED_NAMED_GLOB_TARGETS.find((name) => re.test(name));
    if (hit !== undefined) return `glob matching closed file (${segment})`;
  }
  const dot = segment.lastIndexOf(".");
  if (dot >= 0) {
    const ext = segment.slice(dot + 1);
    if (/[*?[]/.test(ext)) {
      const extLiterals = ext.replace(/\[[^\]]*\]|[*?]/g, "");
      if (extLiterals.length >= 2) {
        const extRe = globSegmentToRegex(ext);
        const hit = CLOSED_EXT_GLOB_TARGETS.find((name) => extRe.test(name));
        if (hit !== undefined) return `glob matching closed extension (${segment})`;
      }
    }
  }
  return null;
}

function inspectGlobPath(text: string, baseCwd: string, home: string): string | null {
  const abs = absoluteRaw(text, baseCwd, home, false);
  if (abs === null) return null;
  const normHome = normalizePosix(home);
  const homeParts = normHome.split("/").filter(Boolean);
  const rawParts = normalizePosix(abs).split("/").filter(Boolean);
  const underHome =
    normHome !== "/" &&
    rawParts.length > homeParts.length &&
    homeParts.every((p, idx) => rawParts[idx]?.toLowerCase() === p.toLowerCase());

  const sampleParts = rawParts.map((part) =>
    /[*?[]/.test(part) ? part.replace(/\[[^\]]*\]|[*?]+/g, "__glob__") : part,
  );
  const sampleClosed = closedBotPath(`/${sampleParts.join("/")}`, home);
  if (sampleClosed !== null) return sampleClosed;

  for (let i = 0; i < rawParts.length; i += 1) {
    const part = rawParts[i]!;
    if (!/[*?[]/.test(part)) continue;
    const reason = globSegmentClosedReason(part, underHome && i === homeParts.length);
    if (reason !== null) return reason;
  }
  return null;
}

/** True when `abs` is `home` itself or any ancestor of `home` (such as `/Users` or `/`). */
function isHomeOrAncestor(abs: string, home: string): boolean {
  const norm = normalizePosix(abs);
  const normHome = normalizePosix(home);
  if (norm === "/") return true;
  return normHome !== "/" && isInside(normHome, norm, true);
}
const FIND_SECRET_PATTERN_RE =
  /(^|[._*-])(env|key|rsa|dsa|ecdsa|ed25519|pem|secret|passw|cred|token)|^\.\*$/i;
const INLINE_OBFUSCATED_OR_ENV_RE =
  /\b(?:chr|fromCharCode|fromCodePoint|b64decode|atob|unhexlify)\s*\(|\b(?:bytes|bytearray)\s*\(\s*\[|\bcodecs\.decode\b|\bos\.environ\b(?!\s*(?:\[|\.get\b))|\bprocess\.env\b(?!\s*(?:\.[A-Za-z_]|\[))/;
const VAR_DECL_BUILTINS = new Set(["export", "local", "readonly", "declare", "typeset"]);
const SIMPLE_VAR_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

const baseNameOf = (token: string) => {
  const clean = token.replace(/\/+$/, "");
  const slash = clean.lastIndexOf("/");
  return slash < 0 ? clean : clean.slice(slash + 1);
};

function decodeEscapes(raw: string): string {
  return raw.replace(
    /\\(?:x([0-9a-fA-F]{1,2})|u([0-9a-fA-F]{4})|U([0-9a-fA-F]{8})|([0-7]{1,3})|(['"\\abefnrtv]))/g,
    (_m, hex, u4, u8, oct, single) => {
      if (hex !== undefined) return String.fromCharCode(Number.parseInt(hex, 16));
      if (u4 !== undefined) return String.fromCharCode(Number.parseInt(u4, 16));
      if (u8 !== undefined) {
        const cp = Number.parseInt(u8, 16);
        return cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
      }
      if (oct !== undefined) return String.fromCharCode(Number.parseInt(oct, 8) & 0xff);
      switch (single) {
        case "n":
          return "\n";
        case "r":
          return "\r";
        case "t":
          return "\t";
        case "\\":
          return "\\";
        case "'":
          return "'";
        case '"':
          return '"';
        default:
          return single ?? "";
      }
    },
  );
}

/** Decode ANSI-C `$'...'` strings so static path inspection sees the literal characters. */
function decodeAnsiCInCommand(source: string): string {
  if (!source.includes("$'")) return source;
  let out = "";
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < source.length; ) {
    const ch = source[i]!;
    if (!inSingle && !inDouble && ch === "$" && source[i + 1] === "'") {
      let j = i + 2;
      while (j < source.length && source[j] !== "'") {
        j += source[j] === "\\" ? 2 : 1;
      }
      if (j < source.length) {
        const decoded = decodeEscapes(source.slice(i + 2, j));
        out += `'${decoded.replaceAll("'", "'\\''")}'`;
        i = j + 1;
        continue;
      }
    }
    if (ch === "\\" && !inSingle && i + 1 < source.length) {
      out += source.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    out += ch;
    i += 1;
  }
  return out;
}

/** Resolve simple literal `$(echo ...)` and `` `echo ...` `` substitutions for static checks. */
function expandSimpleEchoSubstitutions(source: string): string {
  let current = source;
  const subPattern = /\$\(\s*echo\s+([^$`|&;<>()\n]+?)\s*\)|`\s*echo\s+([^$`|&;<>()\n]+?)\s*`/g;
  for (let pass = 0; pass < 4; pass += 1) {
    const next = current.replace(subPattern, (_m, a?: string, b?: string) => {
      const inner = (a ?? b ?? "").trim();
      if (inner.startsWith("-")) return _m;
      return inner.replace(/^['"]|['"]$/g, "");
    });
    if (next === current) break;
    current = next;
  }
  return current;
}

/** Expand simple shell variables assigned earlier in the same command line. */
function expandInlineShellVars(source: string, home: string): string {
  const parsed = parseShell(source, home);
  const vars = new Map<string, string>();
  for (const segment of parsed.segments) {
    const words = segment.words;
    let idx = 0;
    if (words[0] !== undefined && VAR_DECL_BUILTINS.has(words[0].text) && !words[0].quoted) {
      idx = 1;
      while (idx < words.length && words[idx]!.text.startsWith("-")) idx += 1;
    }
    while (idx < words.length) {
      const word = words[idx]!;
      const name = assignmentName(word);
      if (name === null) break;
      const rawVal = word.text.slice(name.length + 1);
      if (name !== "HOME" && !word.dynamic) {
        const expanded =
          rawVal === "~" || rawVal.startsWith("~/") ? expandHome(rawVal, home) : rawVal;
        vars.set(name, expanded ?? rawVal);
      }
      idx += 1;
    }
  }
  if (vars.size === 0) return source;

  let current = source;
  for (let pass = 0; pass < 3; pass += 1) {
    let out = "";
    let inSingle = false;
    let inDouble = false;
    let changed = false;
    for (let i = 0; i < current.length; ) {
      const ch = current[i]!;
      if (ch === "\\" && !inSingle && i + 1 < current.length) {
        out += current.slice(i, i + 2);
        i += 2;
        continue;
      }
      if (ch === "'" && !inDouble) {
        inSingle = !inSingle;
        out += ch;
        i += 1;
        continue;
      }
      if (ch === '"' && !inSingle) {
        inDouble = !inDouble;
        out += ch;
        i += 1;
        continue;
      }
      if (!inSingle && ch === "$") {
        if (current[i + 1] === "{") {
          const end = current.indexOf("}", i + 2);
          if (end > i + 2) {
            const name = current.slice(i + 2, end);
            if (SIMPLE_VAR_NAME_RE.test(name) && vars.has(name)) {
              out += vars.get(name)!;
              i = end + 1;
              changed = true;
              continue;
            }
          }
        } else if (current[i + 1] !== undefined && /[A-Za-z_]/.test(current[i + 1]!)) {
          let j = i + 1;
          while (j < current.length && /[A-Za-z0-9_]/.test(current[j]!)) j += 1;
          const name = current.slice(i + 1, j);
          if (vars.has(name)) {
            out += vars.get(name)!;
            i = j;
            changed = true;
            continue;
          }
        }
      }
      out += ch;
      i += 1;
    }
    current = out;
    if (!changed) break;
  }
  return current;
}

/** Expand bounded `{a,b}` brace groups for static path and command checks. */
function expandSimpleBraces(text: string, limit = 32): Array<string> {
  const open = text.indexOf("{");
  if (open < 0) return [text];
  let depth = 0;
  let close = -1;
  const parts: Array<string> = [];
  let partStart = open + 1;
  for (let i = open; i < text.length; i += 1) {
    const ch = text[i]!;
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        parts.push(text.slice(partStart, i));
        close = i;
        break;
      }
    } else if (ch === "," && depth === 1) {
      parts.push(text.slice(partStart, i));
      partStart = i + 1;
    }
  }
  if (close < 0 || parts.length < 2) return [text];
  const prefix = text.slice(0, open);
  const suffix = text.slice(close + 1);
  const out: Array<string> = [];
  for (const part of parts) {
    for (const expanded of expandSimpleBraces(`${prefix}${part}${suffix}`, limit - out.length)) {
      out.push(expanded);
      if (out.length >= limit) return out;
    }
  }
  return out;
}

/** True when recursively deleting `abs` would wipe `/`, a top-level system dir, `~`, or a top-level dir in `~`. */
export function isCatastrophicDeleteTarget(abs: string, home: string, isDynamic = false): boolean {
  const norm = normalizePosix(abs);
  if (isDynamic) return norm === "/";
  if (norm === "/") return true;
  const parts = norm.split("/").filter(Boolean);
  if (parts.length <= 1) return true;
  const normHome = normalizePosix(home);
  if (normHome !== "/" && isInside(norm, normHome, true)) {
    const rel = norm.slice(normHome.length).split("/").filter(Boolean);
    if (rel.length <= 1) return true;
  }
  return false;
}

/** True when archiving or recursively copying `abs` pulls in `/`, `~`, closed system parents, or a parent of `cwd`. */
function isCatastrophicArchiveTarget(abs: string, cwd: string, home: string): boolean {
  const norm = normalizePosix(abs);
  if (norm === "/") return true;
  const normHome = normalizePosix(home);
  if (normHome !== "/" && isInside(normHome, norm, true)) return true;
  if (
    isInside("/etc/ssh", norm, true) ||
    isInside("/Library/Keychains", norm, true) ||
    isInside("/var/db", norm, true)
  ) {
    return true;
  }
  const normCwd = normalizePosix(cwd);
  if (
    normCwd !== "/" &&
    isInside(normCwd, norm, true) &&
    norm.toLowerCase() !== normCwd.toLowerCase()
  ) {
    return true;
  }
  return false;
}

function hasBundledShortFlag(args: ReadonlyArray<Word>, chars: ReadonlyArray<string>): boolean {
  for (const word of args) {
    if (word.text === "--") break;
    if (word.text.startsWith("-") && !word.text.startsWith("--") && word.text.length > 1) {
      if (chars.some((ch) => word.text.indexOf(ch, 1) > 0)) return true;
    }
  }
  return false;
}

function skipLeadingFlags(
  args: ReadonlyArray<Word>,
  withValue: ReadonlyArray<string>,
): ReadonlyArray<Word> {
  let index = 0;
  while (index < args.length) {
    const text = args[index]!.text;
    if (text === "--") return args.slice(index + 1);
    if (!text.startsWith("-") || text === "-") break;
    index += withValue.includes(text) ? 2 : 1;
  }
  return args.slice(index);
}

/** `… | bash run.sh`: the shell runs the file, what comes through the pipe is only its input. */
function runsScriptFile(args: ReadonlyArray<Word>): boolean {
  for (const word of args) {
    if (word.text === "-" || /^-[A-Za-z]*s/.test(word.text)) return false;
    if (word.text.startsWith("-")) continue;
    return !/^\/dev\/(?:stdin|fd\/)/.test(word.text);
  }
  return false;
}

interface UnwrapResult {
  readonly words: ReadonlyArray<Word>;
  readonly sawPrivilege: string | null;
  readonly bareEnv: boolean;
}

function unwrapCommand(words: ReadonlyArray<Word>): UnwrapResult {
  let current = words;
  let sawPrivilege: string | null = null;
  for (let depth = 0; depth < 8 && current.length > 0; depth += 1) {
    const prog = baseNameOf(current[0]!.text).toLowerCase();
    const args = current.slice(1);
    if (PRIVILEGE_PROGRAMS.has(prog)) {
      sawPrivilege ??= prog;
      current = skipLeadingFlags(args, ["-u", "-g", "-C", "-D", "-h", "-p", "-U", "-r", "-t"]);
      continue;
    }
    switch (prog) {
      case "command":
      case "builtin":
      case "noglob":
      case "nocorrect":
      case "arch":
      case "nohup":
      case "stdbuf":
      case "exec":
        current = skipLeadingFlags(args, ["-i", "-o", "-e", "-a"]);
        continue;
      case "time":
        current = skipLeadingFlags(args, ["-f", "-o"]);
        continue;
      case "nice":
        current = skipLeadingFlags(args, ["-n"]);
        continue;
      case "caffeinate":
        current = skipLeadingFlags(args, ["-t", "-w"]);
        continue;
      case "timeout":
      case "gtimeout": {
        const rest = skipLeadingFlags(args, ["-s", "-k", "--signal", "--kill-after"]);
        current = rest.slice(1);
        continue;
      }
      case "env": {
        let index = 0;
        while (index < args.length) {
          const text = args[index]!.text;
          if (text === "-i" || text === "-" || text === "--ignore-environment") {
            index += 1;
            continue;
          }
          if (text === "-u" || text === "--unset" || text === "-C" || text === "--chdir") {
            index += 2;
            continue;
          }
          if (text.startsWith("-")) {
            index += 1;
            continue;
          }
          if (assignmentName(args[index]!) !== null) {
            index += 1;
            continue;
          }
          break;
        }
        current = args.slice(index);
        if (current.length === 0) return { words: [], sawPrivilege, bareEnv: true };
        continue;
      }
      case "xargs":
        current = skipLeadingFlags(args, [
          "-n",
          "-L",
          "-P",
          "-s",
          "-d",
          "-E",
          "-I",
          "-J",
          "-R",
          "-S",
          "-a",
          "--max-args",
          "--max-procs",
          "--delimiter",
          "--replace",
        ]);
        continue;
      default:
        return { words: current, sawPrivilege, bareEnv: false };
    }
  }
  return { words: current, sawPrivilege, bareEnv: false };
}

/** Extract quoted string literals (joining simple concatenations and decoding escapes) from inline code. */
function inlineStringLiterals(code: string): Array<string> {
  const joined = code.replace(/"\s*(?:\+\s*)?"/g, "").replace(/'\s*(?:\+\s*)?'/g, "");
  const literals: Array<string> = [];
  const pattern = /'([^'\r\n]{1,512})'|"([^"\r\n]{1,512})"/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(joined)) !== null) {
    const value = decodeEscapes(match[1] ?? match[2] ?? "");
    if (value.length > 0) literals.push(value);
  }
  return literals;
}

export interface BotSecretScan {
  readonly blocked: string | null;
  readonly catastrophic: string | null;
  readonly paths: ReadonlyArray<string>;
  readonly deleteTargets: ReadonlySet<string>;
  readonly archiveTargets: ReadonlySet<string>;
  readonly searchTargets: ReadonlySet<string>;
}

/**
 * Inspect a shell command for access to keys, passwords, keychain, closed-to-bots
 * paths, or catastrophic system operations. Returns an immediate refusal reason
 * (when statically known) and all candidate absolute paths to resolve on the
 * computer so symlinks are verified too.
 */
export function scanBotCommandSecrets(command: string, cwd: string, home: string): BotSecretScan {
  const paths = new Set<string>();
  const deleteTargets = new Set<string>();
  const archiveTargets = new Set<string>();
  const searchTargets = new Set<string>();
  let blocked: string | null = null;
  let catastrophic: string | null = null;

  const setBlocked = (reason: string) => {
    if (blocked === null) blocked = reason;
  };
  const setCatastrophic = (reason: string) => {
    if (catastrophic === null) catastrophic = reason;
  };

  const addCandidate = (rawValue: string, baseCwd: string, expandTilde: boolean): string | null => {
    const trimmed = rawValue.trim();
    if (trimmed.length === 0 || trimmed.includes("\0")) return null;
    const abs = absoluteRaw(trimmed, baseCwd, home, expandTilde);
    if (abs === null) return null;
    paths.add(abs);
    if (blocked === null) {
      const closed = closedBotPath(abs, home);
      if (closed !== null) blocked = closed;
    }
    return abs;
  };

  const inspectWord = (word: Word, baseCwd: string) => {
    const text = word.text;
    if (text.length === 0) return;
    if (word.brace) {
      for (const variant of expandSimpleBraces(text)) {
        inspectWord({ ...word, text: variant, brace: false }, baseCwd);
      }
      return;
    }
    if (word.glob) {
      const at = text.search(/[*?[]/);
      const lastSlash = text.lastIndexOf("/", at);
      const prefix = lastSlash < 0 ? "." : text.slice(0, lastSlash) || "/";
      addCandidate(prefix, baseCwd, false);
      const globReason = inspectGlobPath(text, baseCwd, home);
      if (globReason !== null) setBlocked(globReason);
      return;
    }
    if (text.startsWith("@")) {
      addCandidate(text.slice(1), baseCwd, true);
    } else if (!text.startsWith("-")) {
      addCandidate(text, baseCwd, false);
    }
    const eq = text.indexOf("=");
    if (eq > 0 && eq < text.length - 1) {
      const val = text.slice(eq + 1).replace(/^[@<]/, "");
      if (val.length > 0) {
        addCandidate(val, baseCwd, true);
        if (/[*?[]/.test(val)) {
          const globReason = inspectGlobPath(val, baseCwd, home);
          if (globReason !== null) setBlocked(globReason);
        }
      }
    } else if (text.startsWith("-") && !text.startsWith("--") && text.length > 2) {
      const hasFilePrefix = text[2] === "@" || text[2] === "<";
      const attached = text.slice(2).replace(/^[@<]/, "");
      if (
        hasFilePrefix ||
        attached.startsWith("/") ||
        attached.startsWith("~") ||
        attached.startsWith(".")
      ) {
        addCandidate(attached, baseCwd, true);
      }
    }
  };

  const checkDeleteWord = (word: Word, baseCwd: string) => {
    if (word.brace) {
      for (const variant of expandSimpleBraces(word.text)) {
        checkDeleteWord({ ...word, text: variant, brace: false }, baseCwd);
      }
      return;
    }
    let raw = word.text;
    if (word.glob) {
      const at = raw.search(/[*?[]/);
      const lastSlash = raw.lastIndexOf("/", at);
      raw = lastSlash < 0 ? "." : raw.slice(0, lastSlash) || "/";
    }
    const abs = addCandidate(raw, baseCwd, false);
    if (abs !== null) {
      if (!word.dynamic) deleteTargets.add(abs);
      if (isCatastrophicDeleteTarget(abs, home, word.dynamic)) {
        setCatastrophic(`recursive deletion of ${normalizePosix(abs)}`);
      }
    }
  };

  const checkArchiveWord = (word: Word, baseCwd: string, refCwd: string) => {
    if (word.brace) {
      for (const variant of expandSimpleBraces(word.text)) {
        checkArchiveWord({ ...word, text: variant, brace: false }, baseCwd, refCwd);
      }
      return;
    }
    let raw = word.text;
    if (word.glob) {
      const at = raw.search(/[*?[]/);
      const lastSlash = raw.lastIndexOf("/", at);
      raw = lastSlash < 0 ? "." : raw.slice(0, lastSlash) || "/";
    }
    const abs = addCandidate(raw, baseCwd, false);
    if (abs !== null) {
      archiveTargets.add(abs);
      if (isCatastrophicArchiveTarget(abs, refCwd, home)) {
        setBlocked(`archiving or copying ${normalizePosix(abs)}`);
      }
    }
  };

  const checkSearchRoot = (rawOrWord: string | Word, baseCwd: string) => {
    if (typeof rawOrWord !== "string" && rawOrWord.brace) {
      for (const variant of expandSimpleBraces(rawOrWord.text)) {
        checkSearchRoot({ ...rawOrWord, text: variant, brace: false }, baseCwd);
      }
      return;
    }
    let raw = typeof rawOrWord === "string" ? rawOrWord : rawOrWord.text;
    if (typeof rawOrWord !== "string" && rawOrWord.glob) {
      const at = raw.search(/[*?[]/);
      const lastSlash = raw.lastIndexOf("/", at);
      raw = lastSlash < 0 ? "." : raw.slice(0, lastSlash) || "/";
    }
    if (raw === "-") return;
    const abs = addCandidate(raw, baseCwd, false);
    if (abs !== null) {
      searchTargets.add(abs);
      if (isHomeOrAncestor(abs, home)) {
        setBlocked(BROAD_SEARCH_MESSAGE);
      }
    }
  };

  const checkRecursiveSearch = (prog: string, args: ReadonlyArray<Word>, baseCwd: string) => {
    const isGrep = GREP_PROGRAMS.has(prog);
    if (isGrep) {
      const recursive =
        args.some((a) => a.text === "--recursive" || a.text === "--dereference-recursive") ||
        hasBundledShortFlag(args, ["r", "R"]);
      if (!recursive) return;
    }
    const valueFlags = isGrep ? GREP_VALUE_FLAGS : RG_VALUE_FLAGS;
    const pos: Array<Word> = [];
    let hasPatternFlag = false;
    let afterDash = false;
    for (let idx = 0; idx < args.length; idx += 1) {
      const arg = args[idx]!;
      const text = arg.text;
      if (!afterDash && text === "--") {
        afterDash = true;
        continue;
      }
      if (!afterDash && text.startsWith("-") && text.length > 1) {
        if (
          text === "-e" ||
          text === "--regexp" ||
          text.startsWith("--regexp=") ||
          text === "-f" ||
          text === "--file" ||
          text.startsWith("--file=") ||
          (!isGrep && text === "--files")
        ) {
          hasPatternFlag = true;
        } else if (!text.startsWith("--") && /[ef]$/.test(text.slice(1))) {
          hasPatternFlag = true;
          idx += 1;
          continue;
        } else if (!text.startsWith("--") && /[ef]/.test(text.slice(1))) {
          hasPatternFlag = true;
          continue;
        }
        if (valueFlags.has(text)) {
          idx += 1;
        }
        continue;
      }
      pos.push(arg);
    }
    const targets = hasPatternFlag ? pos : pos.slice(1);
    if (targets.length === 0) {
      checkSearchRoot(baseCwd, baseCwd);
    } else {
      for (const target of targets) checkSearchRoot(target, baseCwd);
    }
  };

  const checkGit = (args: ReadonlyArray<Word>, baseCwd: string) => {
    const gitValueFlags = new Set([
      "-C",
      "-c",
      "--git-dir",
      "--work-tree",
      "--namespace",
      "--config-env",
    ]);
    let gitCwd = baseCwd;
    let subIdx = 0;
    while (subIdx < args.length) {
      const text = args[subIdx]!.text;
      if (text === "--") {
        subIdx += 1;
        break;
      }
      if (!text.startsWith("-")) break;
      if (text === "-C" && args[subIdx + 1] !== undefined) {
        const resolved = absoluteRaw(args[subIdx + 1]!.text, gitCwd, home, false);
        if (resolved !== null) gitCwd = resolved;
        subIdx += 2;
        continue;
      }
      if (text.startsWith("-C") && text.length > 2) {
        const resolved = absoluteRaw(text.slice(2), gitCwd, home, true);
        if (resolved !== null) gitCwd = resolved;
        subIdx += 1;
        continue;
      }
      subIdx += gitValueFlags.has(text) ? 2 : 1;
    }
    const sub = args[subIdx]?.text.toLowerCase() ?? "";
    const subArgs = args.slice(subIdx + 1);
    if (sub === "config") {
      for (const arg of subArgs) {
        if (
          arg.text === "-l" ||
          arg.text === "--list" ||
          arg.text === "--get-regexp" ||
          arg.text === "--show-origin" ||
          arg.text === "--show-scope" ||
          /^credential(\.|$)/i.test(arg.text)
        ) {
          setBlocked("git config listing or credentials");
        }
      }
    }
    if (sub === "grep") {
      const gitGrepValueFlags = new Set([
        "-e",
        "-f",
        "-m",
        "--max-count",
        "-A",
        "-B",
        "-C",
        "--threads",
        "--max-depth",
        "--parent-basename",
        "-O",
        "--open-files-in-pager",
      ]);
      const pos: Array<Word> = [];
      const afterDashArgs: Array<Word> = [];
      let hasPatternFlag = false;
      let afterDash = false;
      for (let idx = 0; idx < subArgs.length; idx += 1) {
        const arg = subArgs[idx]!;
        const text = arg.text;
        if (!afterDash && text === "--") {
          afterDash = true;
          continue;
        }
        if (afterDash) {
          afterDashArgs.push(arg);
          continue;
        }
        if (text.startsWith("-") && text.length > 1) {
          if (text === "-e" || text === "-f" || text.startsWith("--file=")) {
            hasPatternFlag = true;
          }
          if (gitGrepValueFlags.has(text)) idx += 1;
          continue;
        }
        pos.push(arg);
      }
      const targets =
        afterDashArgs.length > 0 ? afterDashArgs : hasPatternFlag ? pos : pos.slice(1);
      if (targets.length === 0) {
        checkSearchRoot(gitCwd, gitCwd);
      } else {
        for (const target of targets) checkSearchRoot(target, gitCwd);
      }
    }
    for (const arg of subArgs) {
      const text = arg.text;
      if (
        text.includes(":") &&
        !/^[a-z][a-z0-9+.-]*:\/\//i.test(text) &&
        !/^[^/\s]+@[^/\s]+:/.test(text)
      ) {
        const afterColon = text.slice(text.lastIndexOf(":") + 1);
        if (afterColon.length > 0) addCandidate(afterColon, gitCwd, true);
      }
    }
  };

  const downstreamXargsProgs = (segments: ReadonlyArray<Segment>, segIdx: number): Array<string> => {
    const progs: Array<string> = [];
    for (let k = segIdx + 1; k < segments.length && segments[k]!.piped; k += 1) {
      const nextRaw = [...segments[k]!.words];
      while (nextRaw.length > 0 && KEYWORDS.has(nextRaw[0]!.text) && !nextRaw[0]!.quoted) {
        nextRaw.shift();
      }
      const firstProg = nextRaw[0] ? baseNameOf(nextRaw[0].text).toLowerCase() : "";
      if (firstProg === "xargs" || firstProg === "parallel") {
        const nextUnwrapped = unwrapCommand(nextRaw);
        const nextProg = nextUnwrapped.words[0]
          ? baseNameOf(nextUnwrapped.words[0].text).toLowerCase()
          : "";
        if (nextProg) progs.push(nextProg);
      }
    }
    return progs;
  };

  const checkFd = (
    args: ReadonlyArray<Word>,
    baseCwd: string,
    segments: ReadonlyArray<Segment>,
    segIdx: number,
  ) => {
    const fdValueFlags = new Set([
      "-d",
      "--max-depth",
      "--min-depth",
      "--exact-depth",
      "-t",
      "--type",
      "-e",
      "--extension",
      "-E",
      "--exclude",
      "--ignore-file",
      "-c",
      "--color",
      "-j",
      "--threads",
      "-S",
      "--size",
      "--changed-within",
      "--changed-before",
      "-o",
      "--owner",
      "--base-directory",
    ]);
    const execProgs: Array<string> = [...downstreamXargsProgs(segments, segIdx)];
    const searchPaths: Array<Word> = [];
    const pos: Array<Word> = [];
    let afterDash = false;
    for (let idx = 0; idx < args.length; idx += 1) {
      const arg = args[idx]!;
      const text = arg.text;
      if (!afterDash && text === "--") {
        afterDash = true;
        continue;
      }
      if (!afterDash && (text === "-x" || text === "--exec" || text === "-X" || text === "--exec-batch")) {
        const subWords: Array<Word> = [];
        let j = idx + 1;
        while (j < args.length && args[j]!.text !== ";") {
          subWords.push(args[j]!);
          j += 1;
        }
        idx = j;
        if (subWords.length > 0) {
          const unwrapped = unwrapCommand(subWords);
          const subProg = unwrapped.words[0]
            ? baseNameOf(unwrapped.words[0].text).toLowerCase()
            : "";
          if (subProg) execProgs.push(subProg);
        }
        continue;
      }
      if (!afterDash && text === "--search-path" && args[idx + 1] !== undefined) {
        searchPaths.push(args[idx + 1]!);
        idx += 1;
        continue;
      }
      if (!afterDash && text.startsWith("-") && text.length > 1) {
        if (fdValueFlags.has(text)) idx += 1;
        continue;
      }
      pos.push(arg);
    }
    if (!execProgs.some((p) => FIND_SENSITIVE_EXEC.has(p))) return;
    const roots = searchPaths.length > 0 ? searchPaths : pos.slice(1);
    if (roots.length === 0) {
      checkSearchRoot(baseCwd, baseCwd);
    } else {
      for (const root of roots) checkSearchRoot(root, baseCwd);
    }
  };

  const checkFind = (
    args: ReadonlyArray<Word>,
    baseCwd: string,
    segments: ReadonlyArray<Segment>,
    segIdx: number,
    depth: number,
  ) => {
    const roots: Array<Word> = [];
    let i = 0;
    while (i < args.length) {
      const text = args[i]!.text;
      if (text === "-f" && args[i + 1] !== undefined) {
        roots.push(args[i + 1]!);
        i += 2;
        continue;
      }
      if (/^-[HLPEXdsx]+$/.test(text)) {
        i += 1;
        continue;
      }
      if (text.startsWith("-") || text === "(" || text === "!" || text === ",") break;
      roots.push(args[i]!);
      i += 1;
    }
    const rootList: Array<Word> =
      roots.length > 0
        ? roots
        : [{ text: baseCwd, dynamic: false, glob: false, brace: false, quoted: false }];

    const patterns: Array<string> = [];
    const execProgs: Array<string> = [...downstreamXargsProgs(segments, segIdx)];
    let hasDelete = false;

    for (; i < args.length; i += 1) {
      const flag = args[i]!.text;
      if (flag === "-delete") {
        hasDelete = true;
      } else if (
        (flag === "-name" || flag === "-iname" || flag === "-path" || flag === "-ipath") &&
        args[i + 1] !== undefined
      ) {
        patterns.push(args[i + 1]!.text);
        i += 1;
      } else if (flag === "-exec" || flag === "-execdir" || flag === "-ok" || flag === "-okdir") {
        const subWords: Array<Word> = [];
        let j = i + 1;
        while (j < args.length && args[j]!.text !== ";" && args[j]!.text !== "+") {
          subWords.push(args[j]!);
          j += 1;
        }
        i = j;
        if (subWords.length > 0) {
          const unwrapped = unwrapCommand(subWords);
          if (unwrapped.sawPrivilege !== null) setCatastrophic(unwrapped.sawPrivilege);
          const subProg = unwrapped.words[0]
            ? baseNameOf(unwrapped.words[0].text).toLowerCase()
            : "";
          if (subProg) execProgs.push(subProg);
          const subCmd = subWords.map((w) => shQuote(w.text)).join(" ");
          walk(subCmd, baseCwd, depth + 1, false);
        }
      }
    }

    if (hasDelete) {
      for (const root of rootList) checkDeleteWord(root, baseCwd);
    }

    const runsSensitiveExec = execProgs.some((p) => FIND_SENSITIVE_EXEC.has(p));
    if (runsSensitiveExec) {
      let broadRoot = false;
      const dangerousRoot = rootList.some((root) => {
        const abs = absoluteRaw(root.text, baseCwd, home, false);
        if (abs === null) return false;
        searchTargets.add(abs);
        if (isHomeOrAncestor(abs, home)) broadRoot = true;
        return isCatastrophicArchiveTarget(abs, baseCwd, home);
      });
      const secretPattern = patterns.some((pat) => FIND_SECRET_PATTERN_RE.test(pat));
      const dumpsFiles = execProgs.some(
        (p) => FIND_SENSITIVE_EXEC.has(p) && !FIND_SEARCH_EXEC.has(p),
      );
      if (broadRoot) {
        setBlocked(BROAD_SEARCH_MESSAGE);
      } else if (dangerousRoot || secretPattern || (dumpsFiles && patterns.length === 0)) {
        setBlocked("bulk file access via find");
      }
    }
  };

  const walk = (source: string, startCwd: string, depth: number, inSub: boolean) => {
    if (depth > 8) return;
    addCandidate(startCwd, home, true);
    const parsed = parseShell(source, home);
    let currentCwd = startCwd;

    for (const sub of parsed.substitutions) {
      walk(sub, currentCwd, depth + 1, true);
    }

    for (let segIdx = 0; segIdx < parsed.segments.length; segIdx += 1) {
      const segment = parsed.segments[segIdx]!;
      const rawWords = [...segment.words];
      while (rawWords.length > 0 && KEYWORDS.has(rawWords[0]!.text) && !rawWords[0]!.quoted) {
        rawWords.shift();
      }
      const isShellSeg =
        rawWords.some((w) => SHELL_NAMES.has(baseNameOf(w.text).toLowerCase())) ||
        rawWords[0]?.text === "source" ||
        rawWords[0]?.text === ".";

      for (const redirect of segment.redirects) {
        if ((redirect.op === "<<" || redirect.op === "<<-") && redirect.body !== undefined) {
          if (isShellSeg) walk(redirect.body, currentCwd, depth + 1, inSub);
          continue;
        }
        if (redirect.op === "<<<") {
          if (isShellSeg) walk(redirect.target.text, currentCwd, depth + 1, inSub);
          continue;
        }
        if (
          (redirect.op === ">&" || redirect.op === "<&") &&
          /^(\d+|-)$/.test(redirect.target.text)
        ) {
          continue;
        }
        if (RAW_DISK_PATH_RE.test(redirect.target.text)) {
          setCatastrophic(`writing to raw disk ${redirect.target.text}`);
        }
        inspectWord(redirect.target, currentCwd);
      }

      while (rawWords.length > 0) {
        const name = assignmentName(rawWords[0]!);
        if (name === null) break;
        inspectWord(rawWords[0]!, currentCwd);
        rawWords.shift();
      }
      if (rawWords.length === 0) continue;

      const unwrapped = unwrapCommand(rawWords);
      if (unwrapped.sawPrivilege !== null) {
        setCatastrophic(unwrapped.sawPrivilege);
      }
      if (unwrapped.bareEnv) {
        setBlocked("environment listing (env)");
        continue;
      }
      const words = unwrapped.words;
      if (words.length === 0) continue;
      const progWord = words[0]!;
      const progVariants = progWord.brace ? expandSimpleBraces(progWord.text) : [progWord.text];
      const prog = baseNameOf(progVariants[0]!).toLowerCase();
      const args = words.slice(1);

      for (const variant of progVariants) {
        const vProg = baseNameOf(variant).toLowerCase();
        if (vProg in SECRET_PROGRAMS) setBlocked(SECRET_PROGRAMS[vProg]!);
        if (PRIVILEGE_PROGRAMS.has(vProg)) setCatastrophic(vProg);
        if (POWER_PROGRAMS.has(vProg)) setCatastrophic(vProg);
        if (
          DISK_FORMAT_PROGRAMS.has(vProg) ||
          vProg.startsWith("mkfs.") ||
          vProg.startsWith("newfs_")
        ) {
          setCatastrophic(`disk formatting (${vProg})`);
        }
      }

      if (prog === "printenv") setBlocked("environment listing (printenv)");

      if (
        segment.piped &&
        ((SHELL_NAMES.has(prog) && !runsScriptFile(args)) ||
          prog === "eval" ||
          ((prog === "source" || prog === ".") &&
            /^\/dev\/(?:stdin|fd\/)/.test(args[0]?.text ?? "")))
      ) {
        setBlocked("piping commands into a shell");
      }

      if (
        inSub &&
        ((prog === "base64" &&
          (args.some((a) => a.text === "--decode") || hasBundledShortFlag(args, ["d", "D"]))) ||
          (prog === "xxd" && hasBundledShortFlag(args, ["r"])))
      ) {
        setBlocked("decoded command substitution");
      }

      if (prog === "diskutil") {
        const sub = (args[0]?.text ?? "").toLowerCase();
        const sub2 = (args[1]?.text ?? "").toLowerCase();
        if (
          /^(erase|partition|zero|random|secureerase|resetfusion)/.test(sub) ||
          ((sub === "apfs" || sub === "cs" || sub === "corestorage") && sub2.startsWith("delete"))
        ) {
          setCatastrophic(`diskutil ${sub}`);
        }
      }
      if (prog === "gpt") {
        const sub = (args[0]?.text ?? "").toLowerCase();
        if (sub === "destroy" || sub === "remove") setCatastrophic(`gpt ${sub}`);
      }
      if (prog === "dd") {
        for (const arg of args) {
          if (arg.text.startsWith("of=") && RAW_DISK_PATH_RE.test(arg.text.slice(3))) {
            setCatastrophic(`writing to raw disk ${arg.text.slice(3)}`);
          }
        }
      }
      if (
        (prog === "init" || prog === "telinit") &&
        args.some((a) => a.text === "0" || a.text === "6")
      ) {
        setCatastrophic(`${prog} power state change`);
      }
      if (
        prog === "systemctl" &&
        args.some((a) => ["poweroff", "reboot", "halt"].includes(a.text.toLowerCase()))
      ) {
        setCatastrophic("systemctl power state change");
      }
      if (prog === "launchctl" && args[0]?.text.toLowerCase() === "reboot") {
        setCatastrophic("launchctl reboot");
      }

      if (prog === "rm") {
        const recursive =
          args.some((a) => a.text === "--recursive") || hasBundledShortFlag(args, ["r", "R"]);
        if (recursive) {
          let afterDash = false;
          for (const arg of args) {
            if (!afterDash && arg.text === "--") {
              afterDash = true;
              continue;
            }
            if (!afterDash && arg.text.startsWith("-") && arg.text.length > 1) continue;
            checkDeleteWord(arg, currentCwd);
          }
        }
      }

      if (prog === "tar") {
        let tarCwd = currentCwd;
        let skipNext = false;
        let sawBundle = false;
        const tarValueFlags = new Set([
          "-f",
          "--file",
          "-T",
          "--files-from",
          "-X",
          "--exclude-from",
          "-b",
        ]);
        for (let idx = 0; idx < args.length; idx += 1) {
          const arg = args[idx]!;
          if (skipNext) {
            skipNext = false;
            continue;
          }
          if (arg.text === "-C" || arg.text === "--directory") {
            const next = args[idx + 1];
            if (next !== undefined) {
              const resolved = absoluteRaw(next.text, tarCwd, home, false);
              if (resolved !== null) tarCwd = resolved;
              idx += 1;
            }
            continue;
          }
          if (arg.text.startsWith("--directory=")) {
            const resolved = absoluteRaw(
              arg.text.slice("--directory=".length),
              tarCwd,
              home,
              false,
            );
            if (resolved !== null) tarCwd = resolved;
            continue;
          }
          if (arg.text.startsWith("-C") && arg.text.length > 2) {
            const resolved = absoluteRaw(arg.text.slice(2), tarCwd, home, true);
            if (resolved !== null) tarCwd = resolved;
            continue;
          }
          if (tarValueFlags.has(arg.text)) {
            skipNext = true;
            continue;
          }
          if (
            idx === 0 &&
            !arg.text.startsWith("-") &&
            /^[a-zA-Z]+$/.test(arg.text) &&
            !sawBundle
          ) {
            sawBundle = true;
            if (arg.text.includes("f")) skipNext = true;
            continue;
          }
          if (arg.text.startsWith("-")) {
            if (!arg.text.startsWith("--") && arg.text.endsWith("f")) skipNext = true;
            continue;
          }
          checkArchiveWord(arg, tarCwd, currentCwd);
        }
      }

      if (prog === "cp" || prog === "rsync" || prog === "ditto") {
        const recursive =
          prog !== "cp" ||
          args.some((a) => a.text === "--recursive" || a.text === "--archive") ||
          hasBundledShortFlag(args, ["r", "R", "a"]);
        if (recursive) {
          const pos: Array<Word> = [];
          let afterDash = false;
          for (let idx = 0; idx < args.length; idx += 1) {
            const arg = args[idx]!;
            if (!afterDash && arg.text === "--") {
              afterDash = true;
              continue;
            }
            if (!afterDash && arg.text.startsWith("-") && arg.text.length > 1) {
              if (["-t", "--target-directory", "-e", "--exclude", "--include"].includes(arg.text)) {
                idx += 1;
              }
              continue;
            }
            pos.push(arg);
          }
          const sources = pos.length > 1 ? pos.slice(0, -1) : pos;
          for (const src of sources) checkArchiveWord(src, currentCwd, currentCwd);
        }
      }

      if (prog === "zip" || prog === "7z") {
        const pos: Array<Word> = [];
        let afterDash = false;
        for (const arg of args) {
          if (!afterDash && arg.text === "--") {
            afterDash = true;
            continue;
          }
          if (!afterDash && arg.text.startsWith("-") && arg.text.length > 1) continue;
          pos.push(arg);
        }
        const sources = prog === "zip" ? pos.slice(1) : pos.slice(2);
        for (const src of sources) checkArchiveWord(src, currentCwd, currentCwd);
      }

      if (prog === "find") {
        checkFind(args, currentCwd, parsed.segments, segIdx, depth);
      }

      if (prog === "fd" || prog === "fdfind") {
        checkFd(args, currentCwd, parsed.segments, segIdx);
      }

      if (GREP_PROGRAMS.has(prog) || ALWAYS_RECURSIVE_SEARCH_PROGRAMS.has(prog)) {
        checkRecursiveSearch(prog, args, currentCwd);
      }

      if (prog === "git") {
        checkGit(args, currentCwd);
      }

      if (
        (prog === "gpg" || prog === "gpg2") &&
        args.some((w) => /^--export-secret-(keys|subkeys)$/.test(w.text))
      ) {
        setBlocked("GPG secret keys");
      }
      if (prog === "open") {
        for (let i = 0; i < args.length; i += 1) {
          const flag = args[i]!.text;
          if (flag === "-a" || flag === "-b" || /^-[A-Za-z]*[ab]$/.test(flag)) {
            const app = baseNameOf(args[i + 1]?.text ?? "");
            if (SECRET_APPS.test(app)) {
              setBlocked(`app ${app}`);
            }
            i += 1;
          }
        }
      }
      if (SHELL_NAMES.has(prog)) {
        for (let i = 0; i < args.length; i += 1) {
          const text = args[i]!.text;
          if (text.startsWith("-") && !text.startsWith("--") && text.slice(1).includes("c")) {
            const script = args[i + 1];
            if (script !== undefined) {
              // `cd $PWD && npm test` is fine; a command that is all a variable can't be read here.
              if (script.dynamic && /^(?:\s|[$`]|$)/.test(script.text)) {
                setBlocked("dynamic shell command");
              }
              walk(script.text, currentCwd, depth + 1, inSub);
            }
            break;
          }
        }
      }
      if (prog === "eval") {
        if (args.some((w) => w.dynamic)) setBlocked("dynamic eval");
        walk(args.map((w) => w.text).join(" "), currentCwd, depth + 1, inSub);
      }
      if (prog === "cd") {
        const target = args.find((w) => !w.text.startsWith("-"));
        if (target === undefined) {
          currentCwd = home;
        } else if (!target.dynamic && !target.glob && !target.brace && target.text !== "-") {
          const next = absoluteRaw(target.text, currentCwd, home, false);
          if (next !== null) {
            currentCwd = next;
            addCandidate(currentCwd, home, false);
          }
        }
      }

      const inlineFlags = INLINE_FLAGS[prog];
      for (let i = 0; i < args.length; i += 1) {
        const arg = args[i]!;
        inspectWord(arg, currentCwd);
        if (inlineFlags?.has(arg.text) && args[i + 1] !== undefined) {
          const inlineCode = args[i + 1]!.text;
          if (INLINE_OBFUSCATED_OR_ENV_RE.test(inlineCode)) {
            setBlocked("obfuscated or environment inspection in inline code");
          }
          for (const lit of inlineStringLiterals(inlineCode)) {
            addCandidate(lit, currentCwd, true);
          }
        }
        if (INLINE_FIRST_ARG.has(prog) && !arg.text.startsWith("-")) {
          for (const lit of inlineStringLiterals(arg.text)) {
            addCandidate(lit, currentCwd, true);
          }
        }
      }
    }

    if (parsed.broken) {
      for (const raw of source.split(/\s+/)) {
        const cleaned = raw.replace(/^['"`]+|['"`]+$/g, "");
        if (!cleaned) continue;
        const base = baseNameOf(cleaned).toLowerCase();
        if (base in SECRET_PROGRAMS) {
          setBlocked(SECRET_PROGRAMS[base]!);
        }
        if (PRIVILEGE_PROGRAMS.has(base) || POWER_PROGRAMS.has(base)) {
          setCatastrophic(base);
        }
        addCandidate(cleaned, currentCwd, true);
      }
    }
  };

  walk(command, cwd, 0, false);
  const expanded = expandInlineShellVars(
    expandSimpleEchoSubstitutions(decodeAnsiCInCommand(command)),
    home,
  );
  if (expanded !== command) {
    walk(expanded, cwd, 0, false);
  }
  return {
    blocked,
    catastrophic,
    paths: [...paths],
    deleteTargets,
    archiveTargets,
    searchTargets,
  };
}

export function makeBotHands(deps: BotHandsDeps): BotHands {
  const { core, trust, judge } = deps.api;
  const now = deps.now ?? Date.now;
  const jobs = new Map<string, Job>();

  /** May this task work there now, and where. Throws in words for the bot. */
  const access = async (pass: BotPass, options?: { readonly home?: string | undefined }) => {
    if ((await trust.paused())?.reason === "stopped") throw new Refusal(STOPPED_MESSAGE);
    if (pass.expiresAt <= now()) {
      throw new Refusal(
        "This task's time on the computer is over. Don't look for another way: say so in one sentence.",
      );
    }
    const status = await core.status();
    const computer = status.enabled
      ? status.computers.find((one) => one.id === pass.computerId)
      : undefined;
    const meta = core.meta()?.computers.get(pass.computerId);
    const bots = meta?.bots;
    if (computer === undefined || bots === undefined || !bots.on || bots.folders.length === 0) {
      throw new Refusal(
        "The person closed this computer to bots. Nothing runs there. Say so in one sentence; don't try another way.",
      );
    }
    if (meta?.signedFrames !== true) {
      throw new Refusal(
        "The Uno helper on this computer is too old for this. It updates by itself while the computer is on.",
      );
    }
    if (meta.trustsThisBox === false) {
      throw new Refusal("This computer does not trust this cloud computer.");
    }
    const settings = await trust.settings();
    if (options?.home !== undefined) {
      const caseInsensitive = computer.os !== "linux";
      const roots = rootsHere(pass.folders, bots.folders, options.home, caseInsensitive);
      if (roots.length === 0) {
        throw new Refusal(
          "The person closed these folders to bots. Nothing runs there. Say so in one sentence; don't try another way.",
        );
      }
      return { computer, folders: bots.folders, settings, roots };
    }
    return { computer, folders: bots.folders, settings, roots: null };
  };

  const work = async (
    job: Job,
    pass: BotPass,
    input: Parameters<BotHands["run"]>[1],
    onHome: (home: string) => void,
  ): Promise<BotCommandEnd> => {
    const { signal } = job.abort;
    const { computer } = await access(pass);
    const who = `Bot “${pass.botName}”`;
    const threadId = `bot:${pass.botId}`;
    const summary = createSecretRedactor().redact(input.command);

    const macState = await deps.macSide.state(computer.id).catch(() => null);
    if (macState === null) throw new Refusal(MAC_SIDE_REFUSALS.unchecked(computer.name));
    const off = macSideRefusal(macState, computer.name);
    if (off !== null) throw new Refusal(off);
    const logThere = async (outcome: "ran" | "refused", tier: string, reason?: string) => {
      if (macState.kind !== "present") return;
      await deps.macSide.log(
        computer.id,
        commandLine({
          kind: "run",
          summary,
          outcome,
          tier,
          reason,
          threadTitle: who,
          threadId,
          at: new Date(now()),
        }),
      );
    };

    const info = await core.info(computer.id, signal);
    const home = typeof info["home"] === "string" ? info["home"] : "";
    if (!home.startsWith("/") || home === "/") {
      throw new Refusal("Bot commands work on macOS and Linux.");
    }
    onHome(home);
    const checked = await access(pass, { home });
    const roots = checked.roots!;
    const settings = checked.settings;
    // Where it starts by itself; it may go anywhere the person can except closed secrets.
    const own = pass.folder;
    const start =
      own !== undefined && roots.some((root) => isInside(own, root, true)) ? own : roots[0]!;
    const rawCwd = input.cwd === undefined ? start : expandHome(input.cwd.trim(), home);
    if (rawCwd === null || !rawCwd.startsWith("/")) {
      throw new Refusal("Give an absolute or ~/ working folder.");
    }
    const cwd = rawCwd;

    const refuse = async (
      tier: "blocked" | "free" | "chat" | "ask" | "always",
      reason: string,
      message: string,
    ): Promise<never> => {
      await logThere("refused", tier, reason).catch(() => undefined);
      await core.refused({
        computerId: computer.id,
        kind: "run",
        summary,
        threadId,
        threadTitle: who,
        tier,
        reason,
      });
      throw new Refusal(message);
    };

    // Keys, passwords, keychain, closed-to-bots.json, and catastrophic commands: refused without asking.
    const scan = scanBotCommandSecrets(input.command, cwd, home);
    if (scan.blocked !== null) {
      const reason = `keys and passwords are closed to bots (${scan.blocked})`;
      return refuse(
        "blocked",
        reason,
        `Keys and passwords are closed to bots: ${scan.blocked}. Don't try another way.`,
      );
    }
    if (scan.catastrophic !== null) {
      const reason = `destructive or privileged system command (${scan.catastrophic})`;
      return refuse(
        "blocked",
        reason,
        `Refused without asking: ${scan.catastrophic} is not allowed for bots. Don't try another way.`,
      );
    }
    // oxlint-disable-next-line no-control-regex -- the resolver takes one path a line
    const resolvablePaths = scan.paths.filter((p) => !/[\u0000-\u001f]/.test(p));
    if (resolvablePaths.length > 0 && computer.os !== "windows") {
      for (let offset = 0; offset < resolvablePaths.length; offset += RESOLVER_CHUNK_SIZE) {
        const chunk = resolvablePaths.slice(offset, offset + RESOLVER_CHUNK_SIZE);
        const request = { paths: chunk, probes: [] as ReadonlyArray<string> };
        let facts: ReturnType<typeof parseResolverOutput> = null;
        for (let attempt = 0; attempt < 2 && facts === null && !signal.aborted; attempt += 1) {
          const resolvedOut = await core
            .exec(
              {
                computerId: computer.id,
                cmd: resolverCommand(request),
                quiet: true,
                timeoutMs: RESOLVER_TIMEOUT_MS,
                maxOutputBytes: RESOLVER_OUTPUT_BYTES,
              },
              signal,
            )
            .then((res) => (res.exitCode === 0 && res.cutBytes === 0 ? res.text : null))
            .catch(() => null);
          if (resolvedOut !== null) {
            facts = parseResolverOutput(resolvedOut, request);
          }
        }
        if (facts === null) {
          return refuse(
            "blocked",
            "could not verify command paths",
            "Couldn't verify the paths for this command, so nothing ran. Try again in a moment.",
          );
        }
        for (const [rawPath, real] of facts.real) {
          if (real === null) continue;
          const closed = closedBotPath(real, facts.home);
          if (closed !== null) {
            const reason = `keys and passwords are closed to bots (${closed})`;
            return refuse(
              "blocked",
              reason,
              `Keys and passwords are closed to bots: ${closed}. Don't try another way.`,
            );
          }
          if (scan.deleteTargets.has(rawPath) && isCatastrophicDeleteTarget(real, facts.home)) {
            const reason = `destructive recursive deletion (${normalizePosix(real)})`;
            return refuse(
              "blocked",
              reason,
              `Refused without asking: recursive deletion of ${normalizePosix(real)} is not allowed for bots. Don't try another way.`,
            );
          }
          if (
            scan.archiveTargets.has(rawPath) &&
            isCatastrophicArchiveTarget(real, cwd, facts.home)
          ) {
            const reason = `keys and passwords are closed to bots (archiving or copying ${normalizePosix(real)})`;
            return refuse(
              "blocked",
              reason,
              `Keys and passwords are closed to bots: archiving or copying ${normalizePosix(real)}. Don't try another way.`,
            );
          }
          if (scan.searchTargets.has(rawPath) && isHomeOrAncestor(real, facts.home)) {
            const reason = `keys and passwords are closed to bots (${BROAD_SEARCH_MESSAGE})`;
            return refuse(
              "blocked",
              reason,
              `Keys and passwords are closed to bots: ${BROAD_SEARCH_MESSAGE}. Don't try another way.`,
            );
          }
        }
      }
    }

    const judged = await judge.judge(
      {
        computerId: computer.id,
        os: computer.os,
        allowedFolders: roots,
        allowedCommands: settings.allowedCommands,
        operation: { kind: "run", command: input.command, cwd },
      },
      signal,
    );
    if (judged.tier === "blocked") return refuse(judged.tier, judged.reason, judged.reason);
    const logged = await logThere("ran", judged.tier).then(
      () => true,
      () => false,
    );
    if (!logged) {
      return refuse(
        judged.tier,
        "the log there couldn't be written",
        MAC_SIDE_REFUSALS.unlogged(computer.name),
      );
    }
    const result = await core.exec(
      {
        computerId: computer.id,
        cmd: input.command,
        cwd,
        timeoutMs: (input.timeoutS ?? DEFAULT_TIMEOUT_S) * 1_000,
        threadId,
        trust: { tier: judged.tier, threadTitle: who },
      },
      signal,
    );
    return {
      state: "done",
      exitCode: result.exitCode,
      output: createSecretRedactor().redact(result.text),
      cutBytes: result.cutBytes,
      timedOut: result.timedOut,
      seconds: Math.round(result.durationMs / 100) / 10,
    };
  };

  const answerOf = async (job: Job, waitMs: number): Promise<BotCommandAnswer> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      job.ended,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, waitMs);
      }),
    ]);
    clearTimeout(timer);
    return job.end ?? { state: "waiting", id: job.id };
  };

  return {
    run: async (pass, input, waitMs) => {
      const at = now();
      for (const [id, job] of jobs) {
        if (job.end !== null && at - job.endedAt > KEEP_ENDED_MS) jobs.delete(id);
      }
      const going = [...jobs.values()].filter((job) => job.end === null);
      if (
        going.length >= IN_ALL ||
        going.filter((job) => job.passId === pass.id).length >= PER_TASK
      ) {
        return {
          state: "refused",
          message: "Too many commands of this task run there already. Wait for one to end.",
        };
      }
      let ended!: () => void;
      const job: Job = {
        id: randomBytes(9).toString("base64url"),
        passId: pass.id,
        abort: new AbortController(),
        end: null,
        endedAt: 0,
        ended: new Promise((resolve) => {
          ended = resolve;
        }),
      };
      jobs.set(job.id, job);
      let knownHome: string | undefined;
      const watch = setInterval(() => {
        void (async () => {
          const checked = await access(
            pass,
            knownHome === undefined ? undefined : { home: knownHome },
          );
          const macState = await deps.macSide.state(checked.computer.id).catch(() => null);
          if (macState !== null) {
            const off = macSideRefusal(macState, checked.computer.name);
            if (off !== null) throw new Refusal(off);
          }
        })().catch((cause: unknown) => {
          // The console not answering for a moment ends nothing.
          if (cause instanceof Refusal) job.abort.abort(cause);
        });
      }, deps.accessCheckMs ?? ACCESS_CHECK_MS);
      void work(job, pass, input, (home) => {
        knownHome = home;
      })
        .catch(async (cause: unknown): Promise<BotCommandEnd> => {
          if (job.abort.signal.aborted && !(cause instanceof Refusal)) {
            return { state: "refused", message: stoppedWords(job.abort.signal) };
          }
          if (cause instanceof MyComputerFailure && cause.kind === "cancelled") {
            const stopped = (await trust.paused().catch(() => null))?.reason === "stopped";
            if (stopped) return { state: "refused", message: STOPPED_MESSAGE };
          }
          return {
            state: "refused",
            message: cause instanceof Error ? cause.message : String(cause),
          };
        })
        .then((end) => {
          clearInterval(watch);
          job.end = end;
          job.endedAt = now();
          ended();
        });
      return answerOf(job, waitMs);
    },
    wait: async (pass, id, waitMs) => {
      const job = jobs.get(id);
      return job === undefined || job.passId !== pass.id ? null : answerOf(job, waitMs);
    },
    stop: (pass, id) => {
      const job = jobs.get(id);
      if (job === undefined || job.passId !== pass.id) return false;
      job.abort.abort(new Refusal("Stopped, as you asked."));
      return true;
    },
  };
}

const stoppedWords = (signal: AbortSignal) =>
  signal.reason instanceof Refusal ? signal.reason.message : "Stopped before it finished.";
