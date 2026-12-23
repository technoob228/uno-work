/**
 * The state of this computer's server, as the window should tell it ("window
 * first"). One place decides: is it coming, is it here, did it stop for good.
 *
 *   starting ──▶ ready ──▶ restarting ──▶ ready …
 *      │                        │
 *      └──────▶ down ◀──────────┘   (down → ready too: a slow start may still end well)
 */
import type { ChildProcess } from "node:child_process";

import type { DesktopHandsState } from "@t3tools/contracts";
import { isDesktopSocketsOpenMessage } from "@t3tools/shared/desktopSockets";

import type { FrontDoor } from "./frontDoor.ts";

/**
 * Without a server for this long the window stops saying "starting", however
 * many processes tried meanwhile. They go on trying.
 */
export const HANDS_START_DEADLINE_MS = 60_000;
/** After a wake-up: this many silent checks in a row mean it hangs, not that it is busy. */
export const HANDS_SILENT_CHECKS = 4;
export const HANDS_CHECK_TIMEOUT_MS = 10_000;
const HANDS_CHECK_PAUSE_MS = 2_000;

export const HANDS_REASON = {
  slow: "It hasn't answered for a minute.",
  keepsStopping: "It stopped several times in a row.",
  silent: "It stopped answering.",
  stillClosing: "The last one is still closing.",
} as const;

export interface HandsOptions {
  readonly door: Pick<FrontDoor, "openTo" | "hold" | "refuse">;
  readonly publish: (state: DesktopHandsState) => void;
  /** One question to the server; false when it did not answer in time. */
  readonly ask: (timeoutMs: number) => Promise<boolean>;
  /** It hangs: end the process. Its exit then goes the usual way. */
  readonly stopHanging: (reason: string) => void;
  readonly log: (message: string, details?: Record<string, unknown>) => void;
  readonly now?: () => number;
}

export interface Hands {
  state(): DesktopHandsState;
  /**
   * A server process was started: the first one, or the next after a stop.
   * `ownsPort`: an older server that listens by itself (the door is closed).
   */
  processStarted(
    child: Pick<ChildProcess, "send" | "connected" | "on">,
    options?: { readonly ownsPort?: boolean },
  ): void;
  /** That process says it serves requests. */
  listening(child: object): void;
  /** That process is gone and another one is on its way. */
  restarting(attempt: number, reason: string | null): void;
  /** The person asked for another try. */
  retrying(): void;
  /** It will not be started again by itself. */
  down(reason: string): void;
  /**
   * Is it still answering? The window asks when it lost the server; that joins
   * a check that is running. After a wake-up (`woke`) the count starts over:
   * silence from before the sleep says nothing.
   */
  check(options?: { readonly woke?: boolean }): Promise<void>;
  dispose(): void;
}

export function createHands(options: HandsOptions): Hands {
  const now = options.now ?? Date.now;
  let state: DesktopHandsState = { status: "starting", since: now(), attempt: 0, reason: null };
  let current: { child: object; takesSockets: boolean; listening: boolean } | null = null;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let checkRun = 0;
  let checking: Promise<void> | null = null;

  const set = (next: Omit<DesktopHandsState, "since">) => {
    const same =
      next.status === state.status &&
      next.reason === state.reason &&
      next.attempt === state.attempt;
    if (same) return;
    // "Starting" counts from the first try: a person waits once, not per process.
    const keepsWaiting =
      (state.status === "starting" || state.status === "restarting") &&
      (next.status === "starting" || next.status === "restarting");
    state = { ...next, since: keepsWaiting ? state.since : now() };
    options.log("[hands] state", { ...state });
    options.publish(state);
    if (keepsWaiting) return;
    clearTimeout(deadline);
    if (next.status === "starting" || next.status === "restarting") armDeadline();
  };

  const armDeadline = () => {
    deadline = setTimeout(() => {
      options.door.refuse(HANDS_REASON.slow);
      set({ status: "down", attempt: state.attempt, reason: HANDS_REASON.slow });
    }, HANDS_START_DEADLINE_MS);
    deadline.unref?.();
  };

  const endCheck = () => {
    checkRun += 1;
    checking = null;
  };

  const askUntilSure = async (run: number) => {
    for (let silent = 1; ; silent += 1) {
      const answered = await options.ask(HANDS_CHECK_TIMEOUT_MS);
      // Asleep again or restarted meanwhile: that decides.
      if (run !== checkRun || answered) return;
      options.log("[hands] no answer", { silent });
      if (silent >= HANDS_SILENT_CHECKS) {
        options.stopHanging(HANDS_REASON.silent);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, HANDS_CHECK_PAUSE_MS));
      if (run !== checkRun) return;
    }
  };

  const settle = () => {
    if (!current?.takesSockets || !current.listening) return;
    options.door.openTo(current.child as ChildProcess);
    set({ status: "ready", attempt: 0, reason: null });
  };

  armDeadline();
  return {
    state: () => state,
    processStarted: (child, { ownsPort = false } = {}) => {
      const server = { child, takesSockets: ownsPort, listening: false };
      current = server;
      child.on("message", (message: unknown) => {
        if (!isDesktopSocketsOpenMessage(message)) return;
        server.takesSockets = true;
        settle();
      });
    },
    listening: (child) => {
      if (current?.child !== child) return;
      current.listening = true;
      settle();
    },
    restarting: (attempt, reason) => {
      current = null;
      endCheck();
      // Said already that it does not start: only a server that does changes that.
      if (state.status === "down") return;
      options.door.hold();
      set({ status: "restarting", attempt, reason });
    },
    retrying: () => {
      current = null;
      endCheck();
      options.door.hold();
      set({ status: "starting", attempt: 0, reason: null });
    },
    down: (reason) => {
      current = null;
      endCheck();
      options.door.refuse(reason);
      set({ status: "down", attempt: state.attempt, reason });
    },
    check: ({ woke = false } = {}) => {
      if (state.status !== "ready") return Promise.resolve();
      if (checking && !woke) return checking;
      const run = (checkRun += 1);
      const check = askUntilSure(run).finally(() => {
        if (checking === check) checking = null;
      });
      checking = check;
      return check;
    },
    dispose: () => {
      current = null;
      endCheck();
      clearTimeout(deadline);
    },
  };
}
