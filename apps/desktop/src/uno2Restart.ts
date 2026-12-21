import type { ChildProcess } from "node:child_process";

import { resolveDesktopBackendPort, type ResolveDesktopBackendPortOptions } from "./backendPort.ts";

export async function resolveModeRestartPort(
  port: number | undefined,
  options: ResolveDesktopBackendPortOptions,
): Promise<number> {
  if (port) {
    try {
      return await resolveDesktopBackendPort({ ...options, startPort: port, maxPort: port });
    } catch {
      // Another program claimed the old port after the previous server exited.
    }
  }
  return resolveDesktopBackendPort(options);
}

const PORT_ARG = "--uno2-port=";
/** Relaunch flag: classic for one session because 2.0 kept stopping (2.0 stays on). */
export const UNO2_FALLBACK_ARG = "--uno2-fallback";

export function restartPort(args: readonly string[]): number | undefined {
  const raw = args.find((arg) => arg.startsWith(PORT_ARG))?.slice(PORT_ARG.length);
  if (!raw || !/^\d{1,5}$/.test(raw)) return undefined;
  const port = Number(raw);
  return port > 0 && port <= 65535 ? port : undefined;
}

// An exit deadline bounds shutdown. Reaching it is not evidence of process exit.
export function stopDesktopChild(
  child: Pick<ChildProcess, "once" | "off" | "kill" | "exitCode" | "signalCode">,
): Promise<boolean> {
  const exited = () => child.exitCode !== null || child.signalCode !== null;
  if (exited()) return Promise.resolve(true);
  return new Promise((resolve) => {
    const finish = (confirmed: boolean) => {
      clearTimeout(force);
      clearTimeout(deadline);
      child.off("exit", onExit);
      resolve(confirmed);
    };
    const onExit = () => finish(true);
    const force = setTimeout(() => {
      if (!exited()) child.kill("SIGKILL");
    }, 2_000);
    const deadline = setTimeout(() => finish(exited()), 5_000);
    child.once("exit", onExit);
    child.kill("SIGTERM");
  });
}

// One attempt covers the draft flush and exactly one window-close pass.
// Leave the backend running until Electron confirms that every window closed.
export function createModeRestart() {
  let pending: { args: string[]; closing: boolean } | undefined;
  return {
    request(args: readonly string[], port: number, safe: boolean, fallback = false) {
      if (pending) return false;
      const next = args.filter(
        (arg) => arg !== "--uno2-safe" && arg !== UNO2_FALLBACK_ARG && !arg.startsWith(PORT_ARG),
      );
      if (safe) next.push("--uno2-safe");
      if (fallback) next.push(UNO2_FALLBACK_ARG);
      // A failed port probe can trigger safe recovery before bootstrap assigns backendPort.
      const previousPort = port || restartPort(args);
      if (previousPort) next.push(PORT_ARG + previousPort);
      pending = { args: next, closing: false };
      return true;
    },
    beginClose() {
      if (!pending || pending.closing) {
        pending = undefined;
        return false;
      }
      pending.closing = true;
      return true;
    },
    cancel() {
      pending = undefined;
    },
    closing: () => pending?.closing === true,
    async finish(stop: () => Promise<boolean>, relaunch: (args: string[]) => void) {
      const attempt = pending;
      if (!attempt?.closing) return;
      if (!(await stop()))
        throw new Error(
          "The previous Uno Work server did not stop within 5 seconds. To protect your chats, Uno Work will close without restarting. Wait a moment, then reopen Uno Work.",
        );
      if (pending !== attempt) return;
      pending = undefined;
      relaunch(attempt.args);
    },
  };
}

/**
 * The 2.0 server stopped on its own (21.12.2026: a dropped connection after
 * the Mac woke killed it, and one exit turned 2.0 off for good). Start it
 * again — the window reconnects by itself — and give up on 2.0 for the
 * session only when it can't stay up: more than {@link UNO2_SERVER_RESTART_LIMIT}
 * restarts within {@link UNO2_SERVER_RESTART_WINDOW_MS}.
 */
export const UNO2_SERVER_RESTART_LIMIT = 3;
export const UNO2_SERVER_RESTART_WINDOW_MS = 2 * 60_000;
const UNO2_SERVER_RESTART_DELAYS_MS = [1_000, 5_000, 15_000] as const;

export type Uno2ServerExitDecision =
  | { readonly kind: "restart"; readonly attempt: number; readonly delayMs: number }
  | { readonly kind: "fallback" };

export function createUno2ServerRecovery(
  limit = UNO2_SERVER_RESTART_LIMIT,
  windowMs = UNO2_SERVER_RESTART_WINDOW_MS,
) {
  let restarts: number[] = [];
  return {
    unexpectedExit(now: number): Uno2ServerExitDecision {
      restarts = restarts.filter((at) => now - at < windowMs);
      if (restarts.length >= limit) return { kind: "fallback" };
      restarts.push(now);
      const attempt = restarts.length;
      const delayMs =
        UNO2_SERVER_RESTART_DELAYS_MS[Math.min(attempt, UNO2_SERVER_RESTART_DELAYS_MS.length) - 1]!;
      return { kind: "restart", attempt, delayMs };
    },
  };
}
