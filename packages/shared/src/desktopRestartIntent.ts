/**
 * The desktop app tells its next server "you replace a server I stopped to
 * update or restart the app". Only then do the chats that were working go on
 * by themselves: a person who quits the app stops the agents on purpose.
 *
 * A file in the server's state dir, written by the desktop right before it
 * stops the server. The server that was stopped can't be asked: it gets about
 * two seconds, and on Windows none at all.
 */
export const DESKTOP_RESTART_INTENT_FILE = "desktop-restart-intent.json";

export interface DesktopRestartIntent {
  readonly at: string;
}

export function desktopRestartIntentJson(now: number): string {
  return `${JSON.stringify({ at: new Date(now).toISOString() } satisfies DesktopRestartIntent)}\n`;
}

/** Null for anything but a file the desktop wrote. */
export function parseDesktopRestartIntent(raw: string): DesktopRestartIntent | null {
  try {
    const at = (JSON.parse(raw) as { at?: unknown } | null)?.at;
    return typeof at === "string" && Number.isFinite(Date.parse(at)) ? { at } : null;
  } catch {
    return null;
  }
}
