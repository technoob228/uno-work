/**
 * "Window first": the shell keeps the port and opens the window at once, the
 * server of this computer joins when it can. Off by default
 * (desktop-settings.json, `windowFirst`), Uno Work 2.0 only.
 *
 * - frontDoor.ts: who answers on the port;
 * - pageFiles.ts: what the shell may answer itself;
 * - hands.ts: starting, ready, restarting or down.
 */
import type { DesktopHandsState } from "@t3tools/contracts";

import { createFrontDoor, type FrontDoor } from "./frontDoor.ts";
import { createHands, type Hands } from "./hands.ts";

export interface WindowFirst {
  readonly hands: Hands;
  /** Passed to the server, which serves the same interface once it is up. */
  readonly uiStaticDir: string | undefined;
  /** False once an older server turned up that must listen by itself. */
  shellHoldsPort(): boolean;
  /** Close the door for good, so that such a server can have the port. */
  leavePortToServer(): Promise<void>;
}

export interface WindowFirstOptions {
  readonly port: number;
  readonly host: string;
  readonly bundleDir: () => string | null;
  readonly uiStaticDir: string | undefined;
  readonly publish: (state: DesktopHandsState) => void;
  readonly stopHanging: (reason: string) => void;
  readonly log: (message: string, details?: Record<string, unknown>) => void;
}

const HEALTH_PATH = "/.well-known/t3/environment";

/** Null when the port cannot be had: the caller then starts the old way. */
export async function openWindowFirst(options: WindowFirstOptions): Promise<WindowFirst | null> {
  const door: FrontDoor = createFrontDoor({ bundleDir: options.bundleDir, log: options.log });
  try {
    await door.listen(options.port, options.host);
  } catch (error) {
    options.log("[window-first] the port is busy; the window waits for the server", {
      port: options.port,
      error: String(error),
    });
    return null;
  }
  let shellHoldsPort = true;
  const hands = createHands({
    door,
    publish: options.publish,
    log: options.log,
    stopHanging: options.stopHanging,
    ask: async (timeoutMs) => {
      try {
        const response = await fetch(`http://127.0.0.1:${options.port}${HEALTH_PATH}`, {
          signal: AbortSignal.timeout(timeoutMs),
        });
        await response.body?.cancel();
        return response.ok;
      } catch {
        return false;
      }
    },
  });
  return {
    hands,
    uiStaticDir: options.uiStaticDir,
    shellHoldsPort: () => shellHoldsPort,
    leavePortToServer: async () => {
      shellHoldsPort = false;
      await door.close();
    },
  };
}
