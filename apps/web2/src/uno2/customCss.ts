/**
 * Custom CSS (Settings → Appearance → Agent & custom CSS, and what bots write
 * into `ui.look.custom_css`): parsed, checked against a whitelist and written
 * back out — never filtered with regular expressions (QA 14.12: escaping a
 * character, `\75 rl(` for `url(`, slipped past the old filter).
 *
 * A strict, minimal tokenizer after CSS Syntax Level 3: escapes are decoded
 * (`\75 rl(` IS `url(`, `@\69mport` IS `@import`), comments are dropped,
 * case does not matter. The output is re-serialized from the decoded tokens,
 * so what the browser reads is exactly what was checked.
 *
 * Kept: rules, declarations, CSS nesting, `@media`, `@supports`, `@container`,
 * `@layer`, `@keyframes`, `@property`; functions from a whitelist (colours,
 * `var()`, `calc()`, gradients, transforms, filters, selector functions);
 * `url()` only to this page (`#fragment`, `/path`, `./path`).
 *
 * Dropped (the whole declaration, rule or at-rule it is in): `@import` and
 * every other at-rule, `url()` / `image-set()` / `src()` to anything outside
 * the page (`https:`, `//`, `data:`, `javascript:`…), `expression()` and any
 * other unknown function, `behavior`, `-moz-binding`, strings that name
 * `javascript:`, a `<` anywhere outside a string, broken strings or urls.
 *
 * Pure: no DOM, no I/O.
 *
 * @module uno2/customCss
 */

export const MAX_CUSTOM_CSS_BYTES = 8192;

// ── Tokens ───────────────────────────────────────────────────────────────────

type Token =
  | { readonly t: "ws" }
  | { readonly t: "ident"; readonly v: string }
  | { readonly t: "function"; readonly v: string }
  | { readonly t: "at"; readonly v: string }
  | { readonly t: "hash"; readonly v: string }
  | { readonly t: "string"; readonly v: string }
  | { readonly t: "url"; readonly v: string }
  /** A number with its unit (`10px`, `1.5e3`, `-2`): the unit decoded. */
  | { readonly t: "num"; readonly n: string; readonly unit: string }
  | { readonly t: "delim"; readonly v: string }
  | { readonly t: "punct"; readonly v: "{" | "}" | ";" | ":" | "," | "(" | ")" | "[" | "]" }
  /** Something that can't be trusted: a broken string or url, `<!--`, `-->`. */
  | { readonly t: "bad" };

const isHex = (c: string) => /^[0-9a-fA-F]$/.test(c);
const isNewline = (c: string) => c === "\n" || c === "\r" || c === "\f";
const isWs = (c: string) => c === " " || c === "\t" || isNewline(c);
const isNameStart = (c: string | undefined) =>
  c !== undefined && (/^[A-Za-z_]$/.test(c) || c.charCodeAt(0) >= 0x80);
const isName = (c: string | undefined) => c !== undefined && (isNameStart(c) || /^[0-9-]$/.test(c));
const isDigit = (c: string | undefined) => c !== undefined && c >= "0" && c <= "9";

class Tokenizer {
  private i = 0;
  constructor(private readonly s: string) {}

  private at(offset = 0): string | undefined {
    return this.s[this.i + offset];
  }

  /** `\` + this char starts a valid escape (not a newline, not the end). */
  private validEscape(offset = 0): boolean {
    return (
      this.at(offset) === "\\" &&
      this.at(offset + 1) !== undefined &&
      !isNewline(this.at(offset + 1)!)
    );
  }

  private startsIdent(offset = 0): boolean {
    const c = this.at(offset);
    if (c === "-") {
      const next = this.at(offset + 1);
      return isNameStart(next) || next === "-" || this.validEscape(offset + 1);
    }
    return isNameStart(c) || this.validEscape(offset);
  }

  /** After the `\`: one escaped code point. */
  private escape(): string {
    const c = this.at();
    if (c === undefined) return "�";
    if (isHex(c)) {
      let hex = "";
      while (hex.length < 6 && this.at() !== undefined && isHex(this.at()!)) {
        hex += this.at();
        this.i += 1;
      }
      if (this.at() !== undefined && isWs(this.at()!)) {
        // "\r\n" counts as one whitespace after an escape.
        if (this.at() === "\r" && this.at(1) === "\n") this.i += 1;
        this.i += 1;
      }
      const code = Number.parseInt(hex, 16);
      if (code === 0 || (code >= 0xd800 && code <= 0xdfff) || code > 0x10ffff) return "�";
      return String.fromCodePoint(code);
    }
    this.i += 1;
    return c;
  }

  private name(): string {
    let out = "";
    for (;;) {
      const c = this.at();
      if (isName(c)) {
        out += c;
        this.i += 1;
      } else if (this.validEscape()) {
        this.i += 1;
        out += this.escape();
      } else {
        return out;
      }
    }
  }

  private string(quote: string): Token {
    let out = "";
    for (;;) {
      const c = this.at();
      if (c === undefined) return { t: "string", v: out };
      this.i += 1;
      if (c === quote) return { t: "string", v: out };
      if (isNewline(c)) return { t: "bad" };
      if (c === "\\") {
        const next = this.at();
        if (next === undefined) continue;
        if (isNewline(next)) {
          this.i += next === "\r" && this.at(1) === "\n" ? 2 : 1;
          continue;
        }
        out += this.escape();
        continue;
      }
      out += c;
    }
  }

  /** `url(` without quotes: up to `)`, escapes decoded; anything odd makes it bad. */
  private url(): Token {
    while (this.at() !== undefined && isWs(this.at()!)) this.i += 1;
    let out = "";
    for (;;) {
      const c = this.at();
      if (c === undefined) return { t: "url", v: out };
      this.i += 1;
      if (c === ")") return { t: "url", v: out };
      if (isWs(c)) {
        while (this.at() !== undefined && isWs(this.at()!)) this.i += 1;
        if (this.at() === ")" || this.at() === undefined) {
          if (this.at() === ")") this.i += 1;
          return { t: "url", v: out };
        }
        return this.badUrl();
      }
      if (c === '"' || c === "'" || c === "(" || c.charCodeAt(0) < 0x20 || c === "\x7f") {
        return this.badUrl();
      }
      if (c === "\\") {
        if (this.at() === undefined || isNewline(this.at()!)) return this.badUrl();
        out += this.escape();
        continue;
      }
      out += c;
    }
  }

  private badUrl(): Token {
    while (this.at() !== undefined && this.at() !== ")") {
      if (this.validEscape()) this.i += 1;
      this.i += 1;
    }
    if (this.at() === ")") this.i += 1;
    return { t: "bad" };
  }

  private identLike(): Token {
    const name = this.name();
    if (this.at() === "(") {
      this.i += 1;
      if (name.toLowerCase() === "url") {
        let j = 0;
        while (this.at(j) !== undefined && isWs(this.at(j)!)) j += 1;
        const q = this.at(j);
        if (q === '"' || q === "'") return { t: "function", v: name };
        return this.url();
      }
      return { t: "function", v: name };
    }
    return { t: "ident", v: name };
  }

  private startsNumber(): boolean {
    const c = this.at();
    if (isDigit(c)) return true;
    if (c === ".") return isDigit(this.at(1));
    if (c === "+" || c === "-") {
      return isDigit(this.at(1)) || (this.at(1) === "." && isDigit(this.at(2)));
    }
    return false;
  }

  private number(): Token {
    let n = "";
    if (this.at() === "+" || this.at() === "-") n += this.s[this.i++];
    while (isDigit(this.at())) n += this.s[this.i++];
    if (this.at() === "." && isDigit(this.at(1))) {
      n += this.s[this.i++];
      while (isDigit(this.at())) n += this.s[this.i++];
    }
    const e = this.at();
    if (
      (e === "e" || e === "E") &&
      (isDigit(this.at(1)) || ((this.at(1) === "+" || this.at(1) === "-") && isDigit(this.at(2))))
    ) {
      n += this.s[this.i++];
      if (this.at() === "+" || this.at() === "-") n += this.s[this.i++];
      while (isDigit(this.at())) n += this.s[this.i++];
    }
    const unit = this.startsIdent() ? this.name() : "";
    return { t: "num", n, unit };
  }

  next(): Token | null {
    // Comments are not tokens (not even whitespace): `write` keeps tokens apart itself.
    while (this.at() === "/" && this.at(1) === "*") {
      const end = this.s.indexOf("*/", this.i + 2);
      this.i = end === -1 ? this.s.length : end + 2;
    }
    const c = this.at();
    if (c === undefined) return null;
    if (isWs(c)) {
      while (this.at() !== undefined && isWs(this.at()!)) this.i += 1;
      return { t: "ws" };
    }
    if (c === '"' || c === "'") {
      this.i += 1;
      return this.string(c);
    }
    if (this.startsNumber()) return this.number();
    if (c === "<" && this.s.startsWith("<!--", this.i)) {
      this.i += 4;
      return { t: "bad" };
    }
    if (c === "-" && this.s.startsWith("-->", this.i)) {
      this.i += 3;
      return { t: "bad" };
    }
    if (this.startsIdent()) return this.identLike();
    if (c === "#") {
      this.i += 1;
      if (isName(this.at()) || this.validEscape()) return { t: "hash", v: this.name() };
      return { t: "delim", v: "#" };
    }
    if (c === "@") {
      this.i += 1;
      if (this.startsIdent()) return { t: "at", v: this.name() };
      return { t: "delim", v: "@" };
    }
    if (c === "\\") {
      // A backslash that starts no escape (before a newline or at the end).
      this.i += 1;
      return { t: "bad" };
    }
    this.i += 1;
    if ("{};:,()[]".includes(c)) {
      return { t: "punct", v: c as "{" | "}" | ";" | ":" | "," | "(" | ")" | "[" | "]" };
    }
    return { t: "delim", v: c };
  }
}

export function tokenizeCss(source: string): Token[] {
  const tokenizer = new Tokenizer(source.replaceAll("\x00", "�"));
  const out: Token[] = [];
  for (let token = tokenizer.next(); token !== null; token = tokenizer.next()) {
    out.push(token);
  }
  return out;
}

// ── The whitelist ────────────────────────────────────────────────────────────

const ALLOWED_AT_RULES = new Set([
  "media",
  "supports",
  "container",
  "layer",
  "keyframes",
  "-webkit-keyframes",
  "property",
]);

const ALLOWED_FUNCTIONS = new Set([
  // values
  "var",
  "calc",
  "min",
  "max",
  "clamp",
  "env",
  "minmax",
  "repeat",
  "fit-content",
  "rgb",
  "rgba",
  "hsl",
  "hsla",
  "hwb",
  "lab",
  "lch",
  "oklab",
  "oklch",
  "color",
  "color-mix",
  "light-dark",
  "linear-gradient",
  "radial-gradient",
  "conic-gradient",
  "repeating-linear-gradient",
  "repeating-radial-gradient",
  "repeating-conic-gradient",
  "translate",
  "translatex",
  "translatey",
  "translatez",
  "translate3d",
  "rotate",
  "rotatex",
  "rotatey",
  "rotatez",
  "rotate3d",
  "scale",
  "scalex",
  "scaley",
  "scalez",
  "scale3d",
  "skew",
  "skewx",
  "skewy",
  "matrix",
  "matrix3d",
  "perspective",
  "cubic-bezier",
  "steps",
  "counter",
  "counters",
  "blur",
  "brightness",
  "contrast",
  "drop-shadow",
  "grayscale",
  "hue-rotate",
  "invert",
  "opacity",
  "saturate",
  "sepia",
  // selectors
  "not",
  "is",
  "where",
  "has",
  "nth-child",
  "nth-last-child",
  "nth-of-type",
  "nth-last-of-type",
  "lang",
  "dir",
  "host",
  "host-context",
  "state",
  // url(): checked on its own
  "url",
]);

const BLOCKED_PROPERTIES = new Set(["behavior", "-ms-behavior", "-moz-binding", "binding"]);

const isControlOrSpace = (ch: string) => {
  const code = ch.codePointAt(0) ?? 0;
  return code <= 0x20 || code === 0x7f;
};

/** Strip what a URL parser ignores (whitespace, control chars) before looking at it. */
const urlCore = (value: string) =>
  [...value]
    .filter((ch) => !isControlOrSpace(ch))
    .join("")
    .toLowerCase();

/** Only this page: `#fragment`, `/path` (not `//host`), `./path`. No scheme, no backslash. */
export function isSafeCssUrl(value: string): boolean {
  if ([...value].some((ch) => isControlOrSpace(ch) || ch === "\\")) return false;
  return /^(#|\.\/|\/(?!\/))[^:]*$/.test(value);
}

const SCRIPT_SCHEME = /(?:java|vb)script:|expression\(/;

/** A run of tokens (a selector, a value, an at-rule's prelude) is safe as a whole. */
function safeRun(tokens: readonly Token[]): boolean {
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    switch (token.t) {
      case "bad":
        return false;
      case "at":
        return false;
      case "delim":
        if (token.v === "<" || token.v === "\\") return false;
        break;
      case "string":
        if (SCRIPT_SCHEME.test(urlCore(token.v))) return false;
        break;
      case "url":
        if (!isSafeCssUrl(token.v)) return false;
        break;
      case "function": {
        const name = token.v.toLowerCase();
        if (!ALLOWED_FUNCTIONS.has(name)) return false;
        if (name === "url") {
          // url("…"): exactly one quoted string, then `)`.
          let j = index + 1;
          while (tokens[j]?.t === "ws") j += 1;
          const arg = tokens[j];
          if (arg?.t !== "string" || !isSafeCssUrl(arg.v)) return false;
        }
        break;
      }
      case "ident":
        if (SCRIPT_SCHEME.test(token.v.toLowerCase() + ":")) {
          // `javascript` followed by `:` reads as a scheme.
          const next = tokens[index + 1];
          if (next?.t === "punct" && next.v === ":") return false;
        }
        break;
      default:
        break;
    }
  }
  return true;
}

// ── Writing it back out ──────────────────────────────────────────────────────

const hexEscape = (ch: string) => `\\${ch.codePointAt(0)!.toString(16)} `;

function escapeName(name: string, asIdent: boolean): string {
  let out = "";
  const chars = [...name];
  chars.forEach((ch, index) => {
    const code = ch.codePointAt(0)!;
    const nameChar = /^[A-Za-z0-9_-]$/.test(ch) || code >= 0x80;
    const startDigit =
      asIdent &&
      ((index === 0 && /^[0-9]$/.test(ch)) ||
        (index === 1 && chars[0] === "-" && /^[0-9]$/.test(ch)));
    if (code < 0x20 || code === 0x7f) out += hexEscape(ch);
    else if (startDigit) out += hexEscape(ch);
    else if (nameChar) out += ch;
    else out += `\\${ch}`;
  });
  if (asIdent && name === "-") return "\\-";
  return out;
}

function escapeString(value: string): string {
  let out = "";
  for (const ch of value) {
    const code = ch.codePointAt(0)!;
    if (ch === '"' || ch === "\\") out += `\\${ch}`;
    else if (ch === "<" || ch === ">" || code < 0x20 || code === 0x7f) out += hexEscape(ch);
    else out += ch;
  }
  return out;
}

/** Tokens that would melt into one if written side by side (`ex` + `pression(`). */
const WORDY = new Set(["ident", "function", "at", "hash", "num"]);

function write(tokens: readonly Token[]): string {
  let out = "";
  let prev: Token | null = null;
  for (const token of tokens) {
    if (
      prev &&
      WORDY.has(prev.t) &&
      prev.t !== "function" &&
      (WORDY.has(token.t) || token.t === "delim")
    ) {
      if (token.t !== "delim" || token.v === "-" || token.v === "+" || token.v === ".") {
        out += "/**/";
      }
    }
    switch (token.t) {
      case "ws":
        out += " ";
        break;
      case "ident":
        out += escapeName(token.v, true);
        break;
      case "function":
        out += `${escapeName(token.v, true)}(`;
        break;
      case "at":
        out += `@${escapeName(token.v, true)}`;
        break;
      case "hash":
        out += `#${escapeName(token.v, false)}`;
        break;
      case "string":
        out += `"${escapeString(token.v)}"`;
        break;
      case "url":
        out += `url("${escapeString(token.v)}")`;
        break;
      case "num":
        // A unit that starts with "e" would read as an exponent: escape it.
        out +=
          token.n +
          (token.unit && /^[eE]/.test(token.unit)
            ? hexEscape(token.unit[0]!) + escapeName(token.unit.slice(1), false)
            : escapeName(token.unit, false));
        break;
      case "delim":
      case "punct":
        out += token.v;
        break;
      case "bad":
        break;
    }
    prev = token;
  }
  return out.replace(/\s+/g, " ").trim();
}

// ── Statements ───────────────────────────────────────────────────────────────

/** Tokens up to the end of the statement: a `;` at depth 0, or a `{…}` block. */
interface Statement {
  readonly prelude: Token[];
  /** The block's tokens (without the braces); null — a `;` statement. */
  readonly block: Token[] | null;
}

function readStatements(tokens: readonly Token[]): Statement[] {
  const out: Statement[] = [];
  let index = 0;
  while (index < tokens.length) {
    const prelude: Token[] = [];
    let block: Token[] | null = null;
    let parens = 0;
    while (index < tokens.length) {
      const token = tokens[index]!;
      index += 1;
      if (token.t === "punct" && (token.v === "(" || token.v === "[")) parens += 1;
      if (token.t === "function") parens += 1;
      if (token.t === "punct" && (token.v === ")" || token.v === "]"))
        parens = Math.max(0, parens - 1);
      if (parens === 0 && token.t === "punct" && token.v === ";") break;
      if (parens === 0 && token.t === "punct" && token.v === "}") break; // stray: ends it
      if (token.t === "punct" && token.v === "{") {
        let depth = 1;
        const inner: Token[] = [];
        while (index < tokens.length) {
          const t = tokens[index]!;
          index += 1;
          if (t.t === "punct" && t.v === "{") depth += 1;
          if (t.t === "punct" && t.v === "}") {
            depth -= 1;
            if (depth === 0) break;
          }
          inner.push(t);
        }
        block = inner;
        break;
      }
      prelude.push(token);
    }
    if (prelude.some((token) => token.t !== "ws") || block !== null) out.push({ prelude, block });
  }
  return out;
}

const trimWs = (tokens: readonly Token[]) => {
  let start = 0;
  let end = tokens.length;
  while (start < end && tokens[start]!.t === "ws") start += 1;
  while (end > start && tokens[end - 1]!.t === "ws") end -= 1;
  return tokens.slice(start, end);
};

/** A list of rules and declarations (a stylesheet, a rule's block, nesting) → safe text pieces. */
function sanitizeList(tokens: readonly Token[], depth: number): string[] {
  if (depth > 16) return [];
  const out: string[] = [];
  for (const statement of readStatements(tokens)) {
    const prelude = trimWs(statement.prelude);
    const head = prelude[0];
    if (head?.t === "at") {
      const name = head.v.toLowerCase();
      if (!ALLOWED_AT_RULES.has(name)) continue;
      const rest = prelude.slice(1);
      if (!safeRun(rest)) continue;
      if (statement.block === null) {
        if (name === "layer") out.push(`${write(prelude)};`);
        continue;
      }
      const inner = sanitizeList(statement.block, depth + 1);
      out.push(`${write(prelude)}{${inner.join("")}}`);
      continue;
    }
    if (statement.block !== null) {
      // A rule: its selector, then its declarations (and nested rules).
      if (prelude.length === 0 || !safeRun(prelude)) continue;
      const inner = sanitizeList(statement.block, depth + 1);
      out.push(`${write(prelude)}{${inner.join("")}}`);
      continue;
    }
    // A declaration: `name: value`.
    const colon = prelude.findIndex((token) => token.t === "punct" && token.v === ":");
    if (colon <= 0) continue;
    const name = trimWs(prelude.slice(0, colon));
    if (name.length !== 1 || name[0]!.t !== "ident") continue;
    const property = name[0].v.toLowerCase();
    if (BLOCKED_PROPERTIES.has(property)) continue;
    const value = trimWs(prelude.slice(colon + 1));
    if (!safeRun(value)) continue;
    out.push(`${write(name)}:${write(value)};`);
  }
  return out;
}

/**
 * Custom CSS as it may reach the page: parsed, whitelisted and written back
 * out (see the module comment). Undefined when nothing is left.
 */
export function sanitizeCustomCss(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  // Twice the limit is read; more is not CSS anyone typed for a sidebar.
  const source =
    raw.length > MAX_CUSTOM_CSS_BYTES * 2 ? raw.slice(0, MAX_CUSTOM_CSS_BYTES * 2) : raw;
  const pieces = sanitizeList(tokenizeCss(source), 0);
  let out = "";
  for (const piece of pieces) {
    if (out.length + piece.length + 1 > MAX_CUSTOM_CSS_BYTES) break;
    out += (out ? "\n" : "") + piece;
  }
  return out || undefined;
}
