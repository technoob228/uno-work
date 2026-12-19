/**
 * Strict child-process shutdown helper for the desktop backend server.
 *
 * Guarantees that callers never start a replacement backend process while the
 * previous process is still alive: sends `SIGTERM`, escalates to `SIGKILL`
 * after `gracefulTimeoutMs`, waits for an actual exit (`exit`/`close` or
 * confirmed non-existent PID), and rejects if the process still has not exited.
 *
 * @module backendProcessStop
 */

export const DEFAULT_BACKEND_GRACEFUL_STOP_MS = 2_000;
export const DEFAULT_BACKEND_FORCE_KILL_WAIT_MS = 3_000;

export interface StoppableChildProcess {
  readonly pid?: number | undefined;
  readonly exitCode: number | null;
  readonly signalCode: NodeJS.Signals | null;
  kill(signal?: NodeJS.Signals | number): boolean;
  once(event: "exit" | "close", listener: (...args: unknown[]) => void): unknown;
  off(event: "exit" | "close", listener: (...args: unknown[]) => void): unknown;
}

export interface StopChildProcessOptions {
  readonly gracefulTimeoutMs?: number;
  readonly killTimeoutMs?: number;
  /** Optional probe to verify whether a PID is still alive (defaults to `process.kill(pid, 0)`). */
  readonly isPidAlive?: (pid: number) => boolean;
}

export class BackendProcessStopTimeoutError extends Error {
  readonly pid: number | undefined;

  constructor(pid: number | undefined) {
    super(
      `Previous backend process${pid ? ` (pid ${pid})` : ""} did not exit after SIGTERM and SIGKILL.`,
    );
    this.name = "BackendProcessStopTimeoutError";
    this.pid = pid;
  }
}

export function isChildProcessExited(child: StoppableChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}

function defaultIsPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code === "ESRCH") {
      return false;
    }
    // EPERM or other error means the process still exists.
    return true;
  }
}

function isNoSuchProcessError(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === "ESRCH";
}

export async function stopChildProcessAndWaitForExit(
  child: StoppableChildProcess | null | undefined,
  options?: StopChildProcessOptions,
): Promise<void> {
  if (!child || isChildProcessExited(child)) {
    return;
  }

  const gracefulTimeoutMs = options?.gracefulTimeoutMs ?? DEFAULT_BACKEND_GRACEFUL_STOP_MS;
  const killTimeoutMs = options?.killTimeoutMs ?? DEFAULT_BACKEND_FORCE_KILL_WAIT_MS;
  const isPidAlive = options?.isPidAlive ?? defaultIsPidAlive;

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    let forceKillTimer: ReturnType<typeof setTimeout> | null = null;
    let killDeadlineTimer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = (): void => {
      child.off("exit", onExit);
      child.off("close", onExit);
      if (forceKillTimer !== null) {
        clearTimeout(forceKillTimer);
        forceKillTimer = null;
      }
      if (killDeadlineTimer !== null) {
        clearTimeout(killDeadlineTimer);
        killDeadlineTimer = null;
      }
    };

    const finishOk = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };

    const finishErr = (error: Error): void => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };

    const checkAlreadyGone = (): boolean => {
      if (isChildProcessExited(child)) {
        return true;
      }
      if (typeof child.pid === "number" && child.pid > 0 && !isPidAlive(child.pid)) {
        return true;
      }
      return false;
    };

    const onExit = (): void => {
      finishOk();
    };

    child.once("exit", onExit);
    child.once("close", onExit);

    // Re-check right after attaching listeners in case it exited synchronously before attach.
    if (isChildProcessExited(child)) {
      finishOk();
      return;
    }

    try {
      child.kill("SIGTERM");
    } catch (error) {
      if (isNoSuchProcessError(error) || checkAlreadyGone()) {
        finishOk();
        return;
      }
    }

    forceKillTimer = setTimeout(() => {
      if (settled) return;
      if (checkAlreadyGone()) {
        finishOk();
        return;
      }
      try {
        child.kill("SIGKILL");
      } catch (error) {
        if (isNoSuchProcessError(error) || checkAlreadyGone()) {
          finishOk();
          return;
        }
      }

      killDeadlineTimer = setTimeout(() => {
        if (settled) return;
        if (checkAlreadyGone()) {
          finishOk();
          return;
        }
        finishErr(new BackendProcessStopTimeoutError(child.pid));
      }, killTimeoutMs);
      killDeadlineTimer.unref?.();
    }, gracefulTimeoutMs);
    forceKillTimer.unref?.();
  });
}
