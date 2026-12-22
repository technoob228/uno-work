/**
 * The Uno AI key the desktop app gets for the local server after "Sign in with
 * Uno" (Misha, 22.12). The app writes the key into the server's settings.json
 * (like the console does on a cloud computer) and keeps this small note next
 * to it. The note never holds the key: only its open prefix and a hash, so the
 * app can tell its own key from one the person pasted.
 */
export const DESKTOP_AI_KEY_NOTE_FILE = "uno-ai-key.json";

export interface DesktopAiKeyNote {
  /** SHA-256 of the keys this app has put into settings, newest first. */
  readonly keys: ReadonlyArray<string>;
  /** Which sign-in the newest key belongs to (a hash of its token). */
  readonly signIn?: string;
  /** The key is being asked for since this moment (ms); absent: nobody waits. */
  readonly pendingSince?: number;
  /** The owner revoked this sign-in's key: none is asked for until a new sign-in. */
  readonly revokedSignIn?: string;
}

export const EMPTY_DESKTOP_AI_KEY_NOTE: DesktopAiKeyNote = { keys: [] };

export function parseDesktopAiKeyNote(raw: string): DesktopAiKeyNote {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (parsed === null || typeof parsed !== "object") return EMPTY_DESKTOP_AI_KEY_NOTE;
    return {
      keys: Array.isArray(parsed.keys)
        ? parsed.keys.filter((entry): entry is string => typeof entry === "string")
        : [],
      ...(typeof parsed.signIn === "string" ? { signIn: parsed.signIn } : {}),
      ...(typeof parsed.pendingSince === "number" ? { pendingSince: parsed.pendingSince } : {}),
      ...(typeof parsed.revokedSignIn === "string" ? { revokedSignIn: parsed.revokedSignIn } : {}),
    };
  } catch {
    return EMPTY_DESKTOP_AI_KEY_NOTE;
  }
}
