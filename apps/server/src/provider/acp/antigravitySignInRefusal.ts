/**
 * A Google sign-in that Antigravity no longer accepts.
 *
 * A stored sign-in says only that somebody signed in once: Google may have
 * ended it since, and nothing on the disk shows that. Uno Work called such a
 * computer "Ready", every chat on it failed, and "Sign in" answered "already
 * signed in". What tells the truth is the agent's own refusal. It is kept
 * here for that very sign-in: a new one (the file is written anew) is not
 * refused, and a start that works takes the mark away.
 *
 * In memory only: after a restart the first short session finds out again.
 */
import { stat } from "node:fs/promises";

/** Which stored sign-in it is, by when it was written. Never what is in it. */
async function markOf(tokenFile: string): Promise<string> {
  try {
    const info = await stat(tokenFile);
    return `${info.mtimeMs}:${info.size}`;
  } catch {
    // The system keyring: only a start that works, or a finished sign-in, clears it.
    return "keyring";
  }
}

const refusedByFile = new Map<string, string>();

export async function noteAntigravitySignInRefused(tokenFile: string): Promise<void> {
  refusedByFile.set(tokenFile, await markOf(tokenFile));
}

/** True when there was a refusal to forget. */
export function forgetAntigravitySignInRefusal(tokenFile: string): boolean {
  return refusedByFile.delete(tokenFile);
}

export async function isAntigravitySignInRefused(tokenFile: string): Promise<boolean> {
  const mark = refusedByFile.get(tokenFile);
  return mark !== undefined && mark === (await markOf(tokenFile));
}
