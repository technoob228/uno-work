/**
 * Deterministic local secret redactor for onboarding metadata before it leaves
 * the user's machine.
 *
 * Complements `secretRedaction.ts` with broader credential/token/URL-auth/JWT
 * patterns and returns an exact `redactedCount` for the transparent
 * `"what_was_read"` audit summary.
 *
 * @module onboarding/secretRedactor
 */
import { REDACTED, redactSecretsInText } from "../secretRedaction.ts";

const PEM_PRIVATE_KEY_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|$)/g;

const JWT_RE = /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g;

const BEARER_RE = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{16,}/gi;

const URL_CREDENTIALS_RE = /\b([a-z][a-z0-9+.-]{1,20}:\/\/)([^:@\s/]*):([^@\s/]+)@/gi;

const PROVIDER_TOKEN_RE = new RegExp(
  [
    // Uno internal tokens
    String.raw`\b(?:unollm_|unomac_|uno_(?:usr|agt|box|gpu|gpc|gps|gpa|cmp)_|unor_)[A-Za-z0-9_-]{12,}`,
    // Anthropic / OpenAI / OpenRouter / Stripe
    String.raw`\b(?:sk-ant-|sk-or-v1-|sk-proj-|sk-svcacct-|sk-admin-|sk-live-|sk-test-|sk-[A-Za-z0-9]{20,})[A-Za-z0-9_-]*`,
    String.raw`\b(?:sk_live_|sk_test_|rk_live_|rk_test_|pk_live_|pk_test_)[A-Za-z0-9_-]{10,}`,
    // SendGrid / Discord tokens with dots
    String.raw`\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{20,}\b`,
    String.raw`\b[MN][A-Za-z0-9_-]{23,27}\.[A-Za-z0-9_-]{6}\.[A-Za-z0-9_-]{27,}\b`,
    // GitHub tokens
    String.raw`\b(?:ghp_|gho_|ghs_|ghu_|github_pat_)[A-Za-z0-9_]{16,}`,
    // GitLab tokens
    String.raw`\bgl(?:pat|dt|rt|ptt|cbt|oas)-[A-Za-z0-9_-]{16,}`,
    // Slack tokens
    String.raw`\bxox[baprs]-[A-Za-z0-9-]{10,}`,
    // Google API keys
    String.raw`\bAIza[0-9A-Za-z_-]{30,}`,
    // AWS access key IDs
    String.raw`\b(?:AKIA|ASIA)[0-9A-Z]{16}\b`,
    // Telegram bot tokens
    String.raw`\b\d{8,11}:[A-Za-z0-9_-]{30,}\b`,
    // Hugging Face / npm / PyPI / Discord-style prefixes
    String.raw`\b(?:hf_[A-Za-z0-9]{20,}|npm_[A-Za-z0-9]{20,}|pypi-[A-Za-z0-9_-]{24,})`,
  ].join("|"),
  "g",
);

/** `db_password`, `"password":`, `clientSecret`: the name may have a start and stand in quotes. */
const KEY_VALUE_SECRET_RE =
  /\b([A-Za-z0-9_.-]{0,40}?(?:password|passwd|passphrase|pwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|private[_-]?key|client[_-]?secret|session[_-]?token|webhook[_-]?secret)["']?)\s*([:=])\s*(?:"([^"\r\n]{6,})"|'([^'\r\n]{6,})'|([^\s'",;]{6,}))/gi;

/** `"token": "…"`, `bot_token = "…"`: quoted string or digit-bearing literal, never a function call. */
const TOKEN_KEY_VALUE_RE =
  /\b([A-Za-z0-9_.-]{0,40}?token["']?)[ \t]*([:=])[ \t]*(?:"[^"\r\n]{6,}"|'[^'\r\n]{6,}'|(?=\S*\d)[^\s'",;()]{6,})/gi;

/** A setting in capitals whose name says it is secret: any value, short ones too. */
const SECRET_SETTING_RE =
  /\b((?:[A-Z0-9]+_)*(?:PASSWORD|PASSWD|PWD|PASS|PASSPHRASE|SECRET|TOKEN|DSN|(?:API|ACCESS|SECRET|PRIVATE|ENCRYPTION|SIGNING|MASTER|SERVICE|AUTH|APP|SESSION|JWT)_KEY)["']?)[ \t]*([:=])[ \t]*(?:"[^"\r\n]+"|'[^'\r\n]+'|[^\s'",;]+)/g;

const VALUE = String.raw`(?:"[^"\r\n]*"|'[^'\r\n]*'|«[^»\r\n]*»|[^\s'",;]+)`;
/** An address whose last part is the key itself. */
const WEBHOOK_RE =
  /(\bhttps:\/\/(?:discord(?:app)?\.com\/api\/webhooks|hooks\.slack\.com\/(?:services|workflows))\/)[\w/-]+/gi;
/** The rest of a command, over `\` at the end of a line. */
const COMMAND = String.raw`(?:[^\r\n|;&]|\\\r?\n){0,400}?`;
const SECRET_WORD = String.raw`(?:password|passwd|passphrase|pass|pwd|secret|token|(?:api|access|secret|private|auth)[_-]?key)`;
const RU_SECRET_WORD = String.raw`(?:парол[а-я]{0,3}|токен[а-я]{0,2}|секрет|пин(?:-?код)?|(?:кодов|секретн|парольн)[а-я]{2} (?:фраз[а-я]|слов[а-я]|ключ)|(?:api|апи)[ -]?ключ|ключ(?: (?:api|апи|доступа|шифрования|лицензии))?)`;

/**
 * Where people and programs write a secret down: a command, a header, a note.
 * Group 1 stays, the rest of the match goes.
 */
const WRITTEN_DOWN: ReadonlyArray<RegExp> = [
  // password = """…""", `…`: over several lines too
  new RegExp(
    String.raw`(\b[A-Za-z0-9_.-]{0,40}?${SECRET_WORD}["']?[ \t]*[:=][ \t]*)(?:"""[\s\S]{1,4000}?"""|'''[\s\S]{1,4000}?'''|\x60[^\x60]{1,4000}\x60)`,
    "gi",
  ),
  // --password x, --db-password=x, "--token", "x"
  new RegExp(
    String.raw`((?<![\w-])--?(?:[a-z0-9]+-){0,4}${SECRET_WORD}(?:=|["']?[ \t]*,[ \t]*|[ \t]+(?:\\\r?\n[ \t]*)?))(?!-)${VALUE}`,
    "gi",
  ),
  // mysql -px; sshpass -p x, … login -p x; redis-cli -a x; zip -P x
  new RegExp(String.raw`(\b(?:mysql|mariadb|7z)[\w-]*[ \t]${COMMAND}(?<=\s)-p)${VALUE}`, "g"),
  new RegExp(String.raw`(\b(?:sshpass|login)[ \t]${COMMAND}(?<=\s)-p[ \t]*)${VALUE}`, "g"),
  new RegExp(String.raw`(\bredis-cli[ \t]${COMMAND}(?<=\s)-a[ \t]*)${VALUE}`, "g"),
  new RegExp(String.raw`(\b(?:un)?zip[ \t]${COMMAND}(?<=\s)-P[ \t]*)${VALUE}`, "g"),
  // curl -u name:x
  new RegExp(
    String.raw`(\bcurl[ \t]${COMMAND}(?<=\s)(?:-u|-U|--user|--proxy-user)[ \t=]*["']?[^\s:"']*:)[^\s"']+`,
    "g",
  ),
  /(\bauthorization["']?[ \t]*[:=][ \t]*["']?Digest[ \t]+)[^\r\n]+/gi,
  // Authorization: Basic x; X-Api-Key: x; Cookie: x
  /(\b(?:proxy-)?authorization["']?[ \t]*[:=][ \t]*["']?(?:[A-Za-z][\w-]*[ \t]+(?=\S))?)[^\r\n"']+/gi,
  /(\bx-[a-z-]{0,40}(?:key|token|secret|auth)["']?[ \t]*:[ \t]*["']?)[^\s"']+/gi,
  /(\b(?:set-)?cookie["']?[ \t]*:[ \t]*["']?)[^\r\n"']+/gi,
  // password=x, however short
  new RegExp(
    String.raw`(\b[A-Za-z0-9_.-]{0,40}?(?:password|passwd|passphrase|pwd)[ \t]*=(?![=>])[ \t]*)${VALUE}`,
    "gi",
  ),
  // YAML: password: |\n  secret, password:\n  secret, all its lines
  new RegExp(
    String.raw`(^[ \t]*(?:-[ \t]+)?["']?[A-Za-z0-9_.-]{0,40}?${SECRET_WORD}["']?[ \t]*:[ \t]*[|>][+-]?\d?[ \t]*(?:#[^\r\n]*)?\r?\n)(?:[ \t]*\r?\n)*[ \t]+[^\s\r\n][^\r\n]*(?:(?:\r?\n[ \t]*)*\r?\n[ \t]+[^\s\r\n][^\r\n]*)*`,
    "gim",
  ),
  new RegExp(
    String.raw`(^[ \t]*(?:-[ \t]+)?["']?[A-Za-z0-9_.-]{0,40}?${SECRET_WORD}["']?[ \t]*[:=][ \t]*\r?\n)[ \t]+(?![A-Za-z0-9_.-]+[ \t]*:(?:[ \t]|\r?$))[^\s\r\n{}[\]()][^\r\n]*(?:\r?\n[ \t]+(?![A-Za-z0-9_.-]+[ \t]*:(?:[ \t]|\r?$))[^\s\r\n{}[\]()][^\r\n]*)*`,
    "gim",
  ),
  // A line of its own: "pass: x"
  new RegExp(
    String.raw`(^[ \t>*-]*["'*]{0,2}${SECRET_WORD}["'*]{0,2}[ \t]*:["'*]{0,2}[ \t]*)(?![|>][+-]?[ \t]*$)${VALUE}(?=[ \t,;]*$)`,
    "gim",
  ),
  // login/password: a / x
  new RegExp(
    String.raw`((?:login|user(?:name)?|логин|почта)[ \t]*(?:[/,+&]|and|и)[ \t]*(?:${SECRET_WORD}|${RU_SECRET_WORD})["'*]{0,2}[ \t]*[:=-][ \t]*)[^\r\n]+`,
    "gi",
  ),
  // | password | x |
  new RegExp(
    String.raw`(\|[ \t*]*(?:${SECRET_WORD}|${RU_SECRET_WORD})[ \t*]*\|[ \t]*)(?![ \t:-]+\|)[^\s|][^\r\n|]*`,
    "gi",
  ),
  // The word on one line, x1y2z on the next.
  new RegExp(
    String.raw`(^[^\r\n]{0,60}(?:password|passphrase|парол[а-я]{0,3})["'*:]{0,3}[ \t]*\r?\n[ \t>*-]*)(?=\S*\d)(?=\S{5,}[ \t]*$)${VALUE}`,
    "gim",
  ),
  // the password is x1y2z
  new RegExp(
    String.raw`(\b(?:password|passphrase|token|pin)(?:[ \t]+is|[ \t]+[-–—])?[ \t]+)(?=\S*\d)(?=\S{5})${VALUE}`,
    "gi",
  ),
  // пароль: x, Пароль от почты = x, «кодовая фраза: …»
  new RegExp(
    String.raw`((?<![а-яёa-z])${RU_SECRET_WORD}(?![а-яё])(?:[ \t]+[^\s:=]{1,30}){0,4}?["'*]{0,2}[ \t]*[:=]["'*]{0,2}[ \t]*)${VALUE}`,
    "gi",
  ),
  // Пароль от почты - x1, пароль x1y2z
  new RegExp(
    String.raw`((?<![а-яёa-z])${RU_SECRET_WORD}(?![а-яё])(?:(?:[ \t]+[^\s:=]{1,30}){0,4}?[ \t]+[-–—][ \t]+(?=\S*\d|["'«])|[ \t]+(?=\S*\d)(?=\S{5})))${VALUE}`,
    "gi",
  ),
];

/** `Basic dXNlcjpwYXNz` away from its header: masked when it decodes to `name:password`. */
const BASIC_RE = /\b(Basic[ \t]+)([A-Za-z0-9+/]{4,}={0,2})/gi;

const LONG_CANDIDATE_TOKEN_RE = /(?<![/\w.-])[A-Za-z0-9+/_-]{32,}(?![/\w-])(?!\.\w)/g;
const UUID_EXACT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PURE_HEX_40_RE = /^[0-9a-f]{40}$/i;

function shannonEntropy(input: string): number {
  const counts = new Map<string, number>();
  for (const ch of input) {
    counts.set(ch, (counts.get(ch) ?? 0) + 1);
  }
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / input.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

function looksLikeHighEntropySecret(token: string): boolean {
  if (token.length < 32) return false;
  if (UUID_EXACT_RE.test(token)) return false;
  // Ignore plain lowercase/uppercase prose or snake/kebab identifiers without digits
  const hasLower = /[a-z]/.test(token);
  const hasUpper = /[A-Z]/.test(token);
  const hasDigit = /\d/.test(token);
  // 40-char pure hex could be a git commit SHA — only redact hex secrets >= 48 chars or non-hex mixed entropy
  if (PURE_HEX_40_RE.test(token)) return false;
  if (/^[0-9a-f]{48,}$/i.test(token)) return shannonEntropy(token) >= 3.3;
  if (!hasDigit) return false;
  const classes = Number(hasLower) + Number(hasUpper) + Number(hasDigit);
  if (classes < 2) return false;
  return shannonEntropy(token) >= 3.8;
}

const SPLIT_TOKEN_CHAR_RE = /[A-Za-z0-9._+/=-]/;

const SPLIT_PROVIDER_TOKEN_RE = new RegExp(
  [
    String.raw`(?:unollm_|unomac_|uno_(?:usr|agt|box|gpu|gpc|gps|gpa|cmp)_|unor_)[A-Za-z0-9_-]{12,}`,
    String.raw`(?:sk-ant-|sk-or-v1-|sk-proj-|sk-svcacct-|sk-admin-|sk-live-|sk-test-)[A-Za-z0-9_-]{12,}`,
    String.raw`(?:sk_live_|sk_test_|rk_live_|rk_test_|pk_live_|pk_test_)[A-Za-z0-9_-]{10,}`,
    String.raw`SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{20,}`,
    String.raw`(?:ghp_|gho_|ghs_|ghu_|github_pat_)[A-Za-z0-9_]{16,}`,
    String.raw`gl(?:pat|dt|rt|ptt|cbt|oas)-[A-Za-z0-9_-]{16,}`,
    String.raw`xox[baprs]-[A-Za-z0-9-]{10,}`,
    String.raw`AIza[0-9A-Za-z_-]{30,}`,
    String.raw`(?:AKIA|ASIA)[0-9A-Z]{16}`,
    String.raw`eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}`,
    String.raw`(?:hf_[A-Za-z0-9]{20,}|npm_[A-Za-z0-9]{20,}|pypi-[A-Za-z0-9_-]{24,})`,
  ].join("|"),
  "g",
);

const SPLIT_PROVIDER_EXACT_RE = new RegExp(`^(?:${SPLIT_PROVIDER_TOKEN_RE.source})$`);
const PLAIN_WORD_RE = /^[a-z]{1,12}$/;
const WORD_CHAR_RE = /[A-Za-z0-9_]/;

function fixedSplitTokenLength(token: string): number | null {
  if (token.startsWith("unomac_")) return 50;
  if (token.startsWith("AKIA") || token.startsWith("ASIA")) return 20;
  return null;
}

/**
 * Redacts structured tokens that were wrapped across line breaks (including
 * shell line continuations `\\\n`), without swallowing unrelated following lines.
 */
export function redactSplitSecrets(input: string): RedactionResult {
  if (!input.includes("\n")) return { text: input, redactedCount: 0 };

  const chars: Array<string> = [];
  const origPos: Array<number> = [];
  const brokeBefore: Array<boolean> = [];

  for (let i = 0; i < input.length; ) {
    const ch = input[i]!;
    let nlLen = 0;
    if (ch === "\\" && input[i + 1] === "\r" && input[i + 2] === "\n") nlLen = 3;
    else if (ch === "\\" && input[i + 1] === "\n") nlLen = 2;
    else if (ch === "\r" && input[i + 1] === "\n") nlLen = 2;
    else if (ch === "\n") nlLen = 1;

    if (nlLen > 0) {
      const prev = chars.at(-1);
      if (prev === undefined || !SPLIT_TOKEN_CHAR_RE.test(prev)) {
        chars.push("\n");
        origPos.push(i);
        brokeBefore.push(false);
        i += nlLen;
        continue;
      }
      let nextIdx = i + nlLen;
      while (nextIdx < input.length) {
        if (input[nextIdx] === "\\" && input[nextIdx + 1] === "\r" && input[nextIdx + 2] === "\n") {
          nextIdx += 3;
        } else if (input[nextIdx] === "\\" && input[nextIdx + 1] === "\n") {
          nextIdx += 2;
        } else if (input[nextIdx] === "\r" && input[nextIdx + 1] === "\n") {
          nextIdx += 2;
        } else if (input[nextIdx] === "\n") {
          nextIdx += 1;
        } else {
          break;
        }
      }
      const next = nextIdx < input.length ? input[nextIdx] : undefined;
      if (next !== undefined && SPLIT_TOKEN_CHAR_RE.test(next)) {
        chars.push(next);
        origPos.push(nextIdx);
        brokeBefore.push(true);
        i = nextIdx + 1;
        continue;
      }
      chars.push("\n");
      origPos.push(i);
      brokeBefore.push(false);
      i = nextIdx;
      continue;
    }

    chars.push(ch);
    origPos.push(i);
    brokeBefore.push(false);
    i += 1;
  }

  const joined = chars.join("");
  const ranges: Array<readonly [number, number]> = [];
  SPLIT_PROVIDER_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = SPLIT_PROVIDER_TOKEN_RE.exec(joined)) !== null) {
    const start = match.index;
    const rawEnd = start + match[0].length;
    if (start > 0 && !brokeBefore[start] && WORD_CHAR_RE.test(joined[start - 1]!)) {
      continue;
    }
    const breaks: Array<number> = [];
    for (let j = start + 1; j < rawEnd; j += 1) {
      if (brokeBefore[j]) breaks.push(j);
    }
    if (breaks.length === 0) continue;

    let end = rawEnd;
    const fixedLen = fixedSplitTokenLength(match[0]);
    if (fixedLen !== null && end - start > fixedLen) {
      const target = start + fixedLen;
      if (breaks.includes(target)) {
        end = target;
      } else {
        const atOrAfter = breaks.find((b) => b >= target);
        if (atOrAfter !== undefined) end = atOrAfter;
      }
    }

    // Stop before a newline that starts a brand-new provider token.
    for (const b of breaks) {
      if (b >= end) break;
      const prefix = joined.slice(start, b);
      if (SPLIT_PROVIDER_EXACT_RE.test(prefix)) {
        const rest = joined.slice(b, end);
        SPLIT_PROVIDER_EXACT_RE.lastIndex = 0;
        if (
          /^(?:unollm_|unomac_|uno_(?:usr|agt|box|gpu|gpc|gps|gpa|cmp)_|unor_|sk-ant-|sk-or-v1-|sk-proj-|sk-svcacct-|sk-admin-|sk-live-|sk-test-|sk_live_|sk_test_|rk_live_|rk_test_|pk_live_|pk_test_|SG\.|ghp_|gho_|ghs_|ghu_|github_pat_|gl(?:pat|dt|rt|ptt|cbt|oas)-|xox[baprs]-|AIza|AKIA|ASIA|eyJ|hf_|npm_|pypi-)/.test(
            rest,
          )
        ) {
          end = b;
          break;
        }
      }
    }

    while (breaks.length > 0) {
      const lastBreak = breaks.at(-1)!;
      if (lastBreak >= end) {
        breaks.pop();
        continue;
      }
      const prefix = joined.slice(start, lastBreak);
      if (!SPLIT_PROVIDER_EXACT_RE.test(prefix)) break;
      const tailChunk = joined.slice(lastBreak, end);
      const afterOrig = origPos[end - 1]! + 1;
      const nextChar = input[afterOrig];
      const followedBySpace = nextChar === " " || nextChar === "\t";
      if (followedBySpace || PLAIN_WORD_RE.test(tailChunk)) {
        end = lastBreak;
        breaks.pop();
        continue;
      }
      break;
    }

    if (end < rawEnd) {
      SPLIT_PROVIDER_TOKEN_RE.lastIndex = end;
    }

    let stillSplit = false;
    for (let j = start + 1; j < end; j += 1) {
      if (brokeBefore[j]) {
        stillSplit = true;
        break;
      }
    }
    if (!stillSplit) continue;

    ranges.push([origPos[start]!, origPos[end - 1]! + 1]);
  }

  if (ranges.length === 0) return { text: input, redactedCount: 0 };

  let out = "";
  let cursor = 0;
  for (const [from, to] of ranges) {
    if (from < cursor) continue;
    out += input.slice(cursor, from);
    out += REDACTED;
    cursor = to;
  }
  out += input.slice(cursor);
  return { text: out, redactedCount: ranges.length };
}

export interface RedactionResult {
  readonly text: string;
  readonly redactedCount: number;
}

/**
 * Scrubs credential patterns, tokens, JWTs, URL basic-auth, PEM blocks, and
 * high-entropy secret blobs from text before leaving the environment.
 */
export function redactOnboardingText(input: string): RedactionResult {
  if (!input) return { text: input, redactedCount: 0 };

  let count = 0;
  let out = input;

  out = out.replace(PEM_PRIVATE_KEY_RE, () => {
    count += 1;
    return REDACTED;
  });

  const splitRes = redactSplitSecrets(out);
  if (splitRes.redactedCount > 0) {
    count += splitRes.redactedCount;
    out = splitRes.text;
  }

  out = out.replace(URL_CREDENTIALS_RE, (_match, scheme: string) => {
    count += 1;
    return `${scheme}${REDACTED}@`;
  });

  out = out.replace(JWT_RE, () => {
    count += 1;
    return REDACTED;
  });

  out = out.replace(BEARER_RE, (_match, prefix: string) => {
    count += 1;
    return `${prefix}${REDACTED}`;
  });

  out = out.replace(PROVIDER_TOKEN_RE, () => {
    count += 1;
    return REDACTED;
  });

  out = out.replace(WEBHOOK_RE, (_match, prefix: string) => {
    count += 1;
    return `${prefix}${REDACTED}`;
  });

  out = out.replace(BASIC_RE, (match, prefix: string, value: string) => {
    if (!/^[\x20-\x7e]*:[\x20-\x7e]*$/.test(Buffer.from(value, "base64").toString("latin1"))) {
      return match;
    }
    count += 1;
    return `${prefix}${REDACTED}`;
  });

  for (const pattern of WRITTEN_DOWN) {
    out = out.replace(pattern, (match, kept: string) => {
      if (match.slice(kept.length).includes(REDACTED)) return match;
      count += 1;
      return `${kept}${REDACTED}`;
    });
  }

  for (const pattern of [SECRET_SETTING_RE, KEY_VALUE_SECRET_RE, TOKEN_KEY_VALUE_RE]) {
    out = out.replace(pattern, (match, key: string, sep: string) => {
      if (match.includes(REDACTED)) return match;
      count += 1;
      return `${key}${sep}${REDACTED}`;
    });
  }

  out = out.replace(LONG_CANDIDATE_TOKEN_RE, (token) => {
    if (token.includes(REDACTED) || !looksLikeHighEntropySecret(token)) return token;
    count += 1;
    return REDACTED;
  });

  // Also apply any daemon-registered runtime known secrets
  const afterKnown = redactSecretsInText(out);
  if (afterKnown !== out) {
    count += 1;
    out = afterKnown;
  }

  return { text: out, redactedCount: count };
}

export interface SecretRedactor {
  redact(text: string): string;
  readonly count: number;
}

export function createSecretRedactor(): SecretRedactor {
  let total = 0;
  return {
    redact(text: string): string {
      const result = redactOnboardingText(text);
      total += result.redactedCount;
      return result.text;
    },
    get count(): number {
      return total;
    },
  };
}

/**
 * Normalizes a git remote URL to `host/org/repo`, stripping any embedded
 * credentials, tokens, protocols, ports, and `.git` suffix.
 */
export function sanitizeGitRemote(rawRemote: string | null | undefined): string | null {
  if (!rawRemote) return null;
  const trimmed = rawRemote.trim();
  if (!trimmed) return null;

  // SCP-like SSH syntax: git@github.com:org/repo.git
  const scp = /^(?:[^@\s/:]+@)?([A-Za-z0-9.-]+):([^\s]+)$/.exec(trimmed);
  if (scp && !trimmed.includes("://")) {
    const host = scp[1]!.toLowerCase();
    const repoPath = scp[2]!
      .replace(/^\/+/, "")
      .replace(/\.git$/i, "")
      .replace(/\/+$/, "");
    if (!host || !repoPath) return null;
    return `${host}/${repoPath}`;
  }

  try {
    const url = new URL(trimmed);
    const host = url.hostname.toLowerCase();
    const repoPath = url.pathname
      .replace(/^\/+/, "")
      .replace(/\.git$/i, "")
      .replace(/\/+$/, "");
    if (!host || !repoPath) return null;
    return `${host}/${repoPath}`;
  } catch {
    return null;
  }
}

const SENSITIVE_PROJECT_FILE_PATTERNS: ReadonlyArray<RegExp> = [
  /^\.env(?:\..+)?$/i,
  /\.(?:pem|key|p12|pfx|jks|keystore|kdbx)$/i,
  /^id_(?:rsa|ed25519|ecdsa|dsa)(?:\.pub)?$/i,
  /credentials/i,
  /^auth\.json$/i,
  /^\.(?:netrc|npmrc|pypirc|dockercfg)$/i,
  /^servers.*\.csv$/i,
  /secrets?\.ya?ml$/i,
  /secrets?\.json$/i,
  /\.sqlite(?:3)?(?:-wal|-shm)?$/i,
  /\.pb(?:txt)?$/i,
];

/** Returns true for sensitive filenames that must NEVER be opened or listed in metadata. */
export function isSensitiveFileName(fileName: string): boolean {
  const base = fileName.trim();
  if (!base) return false;
  return SENSITIVE_PROJECT_FILE_PATTERNS.some((pattern) => pattern.test(base));
}
