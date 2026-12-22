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
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g;

const JWT_RE = /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g;

const BEARER_RE = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{16,}/gi;

const URL_CREDENTIALS_RE =
  /\b((?:https?|ssh|git|postgres(?:ql)?|mysql|redis|mongodb(?:\+srv)?):\/\/)([^:@\s/]+):([^@\s/]+)@/gi;

const PROVIDER_TOKEN_RE = new RegExp(
  [
    // Uno internal tokens
    String.raw`\b(?:unollm_|uno_(?:usr|agt|box|gpu|gpc|gps|gpa|cmp)_|unor_)[A-Za-z0-9_-]{12,}`,
    // Anthropic / OpenAI / OpenRouter / Stripe
    String.raw`\b(?:sk-ant-|sk-or-v1-|sk-proj-|sk-live-|sk-test-|rk_live_|pk_live_|sk-[A-Za-z0-9]{20,})[A-Za-z0-9_-]*`,
    // GitHub tokens
    String.raw`\b(?:ghp_|gho_|ghs_|ghu_|github_pat_)[A-Za-z0-9_]{16,}`,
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
  /\b((?:[A-Za-z0-9]+[_.-])*(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|private[_-]?key|client[_-]?secret|session[_-]?token|webhook[_-]?secret)["']?)\s*([:=])\s*(?:"([^"\r\n]{6,})"|'([^'\r\n]{6,})'|([^\s'",;]{6,}))/gi;

/** A setting in capitals whose name says it is secret: any value, short ones too. */
const SECRET_SETTING_RE =
  /\b((?:[A-Z0-9]+_)*(?:PASSWORD|PASSWD|PWD|PASS|PASSPHRASE|SECRET|TOKEN|DSN|(?:API|ACCESS|SECRET|PRIVATE|ENCRYPTION|SIGNING|MASTER|SERVICE|AUTH|APP|SESSION|JWT)_KEY)["']?)[ \t]*([:=])[ \t]*(?:"[^"\r\n]+"|'[^'\r\n]+'|[^\s'",;]+)/g;

const LONG_CANDIDATE_TOKEN_RE = /(?<![/\w.-])[A-Za-z0-9+/_-]{32,}(?![/\w.-])/g;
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

  for (const pattern of [SECRET_SETTING_RE, KEY_VALUE_SECRET_RE]) {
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
