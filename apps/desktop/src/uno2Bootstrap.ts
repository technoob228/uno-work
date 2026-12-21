import type { ChildProcess } from "node:child_process";
import type { Writable } from "node:stream";

import type { Uno2ServerExitDecision } from "./uno2Restart.ts";

// Keep listeners installed even after exit: fd 3 can report EPIPE after the
// process and the write callback have both reported the same failure.
export function sendUno2Bootstrap(
  child: ChildProcess,
  payload: string,
  onFailure: (reason: string) => void,
): void {
  let reported = false;
  const fail = (reason: string) => {
    if (reported) return;
    reported = true;
    onFailure(reason);
  };
  const pipeFailed = () => fail("The Uno Work 2.0 server startup channel failed.");
  child.on("error", () => fail("The Uno Work 2.0 server process failed."));
  child.once("exit", () => fail("The Uno Work 2.0 server stopped unexpectedly."));
  for (const stream of [child.stdout, child.stderr]) {
    stream?.on("error", () => fail("The Uno Work 2.0 server output channel failed."));
  }
  const pipe = child.stdio[3];
  if (!pipe || !("write" in pipe)) {
    pipeFailed();
    return;
  }
  const writer: Writable = pipe;
  writer.on("error", pipeFailed);
  try {
    writer.write(payload, (error) => {
      if (error) pipeFailed();
    });
    writer.end();
  } catch {
    pipeFailed();
  }
}

export function recoverUno2Startup(
  reason: string,
  mode: { fail: (reason: string) => void },
  disable: () => void,
  restart: (safe: boolean) => void,
) {
  mode.fail(reason);
  disable();
  restart(true);
}

/**
 * The 2.0 server stopped on its own: restart it, or give up on 2.0 — for this
 * session only if it had been working (a crash at runtime never turns 2.0
 * off), through the startup recovery above if it never came up.
 */
export function recoverUno2ServerExit(
  reason: string,
  decision: Uno2ServerExitDecision,
  launchPending: boolean,
  actions: {
    readonly restart: (delayMs: number, attempt: number) => void;
    readonly failLaunch: (reason: string) => void;
    readonly fallBackForSession: () => void;
  },
): void {
  if (decision.kind === "restart") actions.restart(decision.delayMs, decision.attempt);
  else if (launchPending) actions.failLaunch(reason);
  else actions.fallBackForSession();
}
