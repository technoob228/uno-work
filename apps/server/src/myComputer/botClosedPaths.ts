/**
 * Which paths a bot's command names are closed: plain ones, and ones written
 * with `*`, `?` or `[…]` that the shell would open into a closed name.
 *
 * @module myComputer/botClosedPaths
 */
import { closedToBots } from "./closedToBots.ts";
import { absoluteRaw, isInside, normalizePosix } from "./trust/pathPolicy.ts";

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

export function inspectGlobPath(text: string, baseCwd: string, home: string): string | null {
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
export function isHomeOrAncestor(abs: string, home: string): boolean {
  const norm = normalizePosix(abs);
  const normHome = normalizePosix(home);
  if (norm === "/") return true;
  return normHome !== "/" && isInside(normHome, norm, true);
}
