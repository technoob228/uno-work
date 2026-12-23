/**
 * What a sign-in made outside Uno Work leaves on the disk, as one short line
 * for `SignInWatch.trace` (makeManagedServerProvider.ts). Never the sign-in
 * itself: only whether a file is there and when it was written.
 *
 * @module provider/signInTrace
 */
import { readFile, stat } from "node:fs/promises";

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
