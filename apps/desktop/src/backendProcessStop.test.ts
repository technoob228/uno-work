import { EventEmitter } from "node:events";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  BackendProcessStopTimeoutError,
  stopChildProcessAndWaitForExit,
  type StoppableChildProcess,
} from "./backendProcessStop.ts";

class FakeChildProcess extends EventEmitter implements StoppableChildProcess {
  readonly pid: number;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  readonly signals: Array<NodeJS.Signals | number | undefined> = [];
  private readonly onKill: ((signal?: NodeJS.Signals | number) => void) | undefined;

  constructor(pid: number, onKill?: (signal?: NodeJS.Signals | number) => void) {
    super();
    this.pid = pid;
    this.onKill = onKill;
  }

  kill(signal?: NodeJS.Signals | number): boolean {
    this.signals.push(signal);
    this.onKill?.(signal);
    return true;
  }

  simulateExit(code: number | null, signal: NodeJS.Signals | null = null): void {
    this.exitCode = code;
    this.signalCode = signal;
    this.emit("exit", code, signal);
  }
}

describe("stopChildProcessAndWaitForExit", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("sends SIGTERM and resolves once the child emits exit", async () => {
    const child = new FakeChildProcess(1001, (sig) => {
      if (sig === "SIGTERM") {
        queueMicrotask(() => child.simulateExit(0, null));
      }
    });

    await stopChildProcessAndWaitForExit(child, {
      gracefulTimeoutMs: 200,
      killTimeoutMs: 200,
    });

    expect(child.signals).toEqual(["SIGTERM"]);
  });

  it("escalates to SIGKILL when SIGTERM does not produce an exit, and waits for real exit", async () => {
    vi.useFakeTimers();
    let settled = false;
    const child = new FakeChildProcess(1002);

    const stopPromise = stopChildProcessAndWaitForExit(child, {
      gracefulTimeoutMs: 1_000,
      killTimeoutMs: 1_500,
      isPidAlive: () => true,
    }).then(() => {
      settled = true;
    });

    expect(child.signals).toEqual(["SIGTERM"]);
    await vi.advanceTimersByTimeAsync(999);
    expect(child.signals).toEqual(["SIGTERM"]);
    expect(settled).toBe(false);

    // At 1000ms, SIGKILL is sent, but promise still waits for real exit.
    await vi.advanceTimersByTimeAsync(1);
    expect(child.signals).toEqual(["SIGTERM", "SIGKILL"]);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(500);
    expect(settled).toBe(false);

    child.simulateExit(null, "SIGKILL");
    await stopPromise;
    expect(settled).toBe(true);
  });

  it("rejects if no exit event occurs and PID remains alive after SIGKILL timeout", async () => {
    vi.useFakeTimers();
    const child = new FakeChildProcess(1003);

    const stopPromise = stopChildProcessAndWaitForExit(child, {
      gracefulTimeoutMs: 500,
      killTimeoutMs: 500,
      isPidAlive: () => true,
    });
    const rejection = expect(stopPromise).rejects.toBeInstanceOf(BackendProcessStopTimeoutError);

    await vi.advanceTimersByTimeAsync(1_000);
    await rejection;
    expect(child.signals).toEqual(["SIGTERM", "SIGKILL"]);
  });
});
