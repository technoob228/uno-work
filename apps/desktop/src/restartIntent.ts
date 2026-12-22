import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  DESKTOP_RESTART_INTENT_FILE,
  desktopRestartIntentJson,
} from "@t3tools/shared/desktopRestartIntent";

/**
 * Right before the server is stopped for an update or a restart of the app:
 * the next server continues the chats this one was working on. Not on a plain
 * quit. Never stands in the way of the restart itself.
 */
export function noteDesktopRestart(stateDir: string, now = Date.now()): void {
  try {
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(join(stateDir, DESKTOP_RESTART_INTENT_FILE), desktopRestartIntentJson(now), {
      mode: 0o600,
    });
  } catch (error) {
    console.warn("[desktop] could not note the restart for the next server", error);
  }
}
