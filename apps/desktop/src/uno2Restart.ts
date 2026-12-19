import type { ChildProcess } from "node:child_process";

const PORT_ARG = "--uno2-port=";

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
    request(args: readonly string[], port: number, safe: boolean) {
      if (pending) return false;
      const next = args.filter((arg) => arg !== "--uno2-safe" && !arg.startsWith(PORT_ARG));
      if (safe) next.push("--uno2-safe");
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
        throw new Error("Could not confirm that the previous Uno Work server stopped.");
      if (pending !== attempt) return;
      pending = undefined;
      relaunch(attempt.args);
    },
  };
}
