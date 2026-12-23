/**
 * What a sign-in made outside Uno Work leaves on the disk, as one short line
 * for `SignInWatch.trace` (makeManagedServerProvider.ts). Never the sign-in
 * itself: only whether a file is there and when it was written.
 *
 * @module provider/signInTrace
 */
import { readFile, stat } from "node:fs/promises";

import { probeAntigravityAuth, probeAntigravityKeyring } from "./acp/AntigravityAcpSupport.ts";

/** `-` when there is no such file. */
export async function fileTrace(file: string): Promise<string> {
  try {
    const info = await stat(file);
    return info.isFile() ? `${info.mtimeMs}:${info.size}` : "-";
  } catch {
    return "-";
  }
}

/**
 * Claude Code on a Mac keeps its sign-in in the Keychain and only names the
 * account in `.claude.json`. That file changes on every run of the CLI, also
 * on our own check, so the trace is the account's presence, not its time.
 */
export function makeClaudeSignInTrace(input: {
  readonly credentialsFile: string;
  readonly stateFile: string;
}): () => Promise<string> {
  let seen = "-";
  let named = false;
  return async () => {
    const state = await fileTrace(input.stateFile);
    if (state !== seen) {
      seen = state;
      const text = state === "-" ? "" : await readFile(input.stateFile, "utf8").catch(() => "");
      named = /"oauthAccount"\s*:\s*\{/.test(text);
    }
    return `${await fileTrace(input.credentialsFile)}|${named ? "account" : "-"}`;
  };
}

/** The system keyring is asked at most this often while nobody is signed in. */
export const KEYRING_LOOK_INTERVAL_MS = 60_000;

/**
 * What an Antigravity sign-in made outside Uno Work leaves behind.
 *
 * On a Mac it is in the Keychain, and looking there starts a process, twice.
 * SignInWatch asks every 5 seconds, so the Keychain is left alone when
 * Antigravity isn't on the computer and asked once a minute when it is. The
 * file and the program itself are looked at every time. A sign-in started
 * from Uno Work doesn't wait for this: its job runs the full check every few
 * seconds and once more at its end (HarnessSetupService).
 */
export function makeAntigravitySignInTrace(input: {
  /** The `agy` this connection would run; null when it isn't on the computer. */
  readonly executable: () => Promise<string | null>;
  readonly environment: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  readonly home?: string;
  /** Asks the system keyring: it starts a process. */
  readonly keyringLook?: () => Promise<boolean>;
  readonly now?: () => number;
}): () => Promise<string> {
  const look = input.keyringLook ?? (() => probeAntigravityKeyring(input.platform));
  const now = input.now ?? Date.now;
  let asked: { readonly at: number; readonly found: boolean } | null = null;
  const lookSometimes = async () => {
    if (asked === null || now() - asked.at >= KEYRING_LOOK_INTERVAL_MS) {
      asked = { at: now(), found: await look() };
    }
    return asked.found;
  };
  return async () => {
    const executable = await input.executable();
    if (executable === null) return "-";
    const auth = await probeAntigravityAuth(
      input.environment,
      input.platform,
      input.home,
      lookSometimes,
    );
    return `${executable}|${auth.status}`;
  };
}
