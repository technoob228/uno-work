import { ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createModeRestart,
  createUno2ServerRecovery,
  restartPort,
  stopDesktopChild,
  resolveModeRestartPort,
  UNO2_FALLBACK_ARG,
  UNO2_SERVER_RESTART_WINDOW_MS,
} from "./uno2Restart.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("restart through desktop quit", () => {
  it.each([false, true])(
    "waits for actual exit, keeps the previous port, safe=%s",
    async (safe) => {
      vi.useFakeTimers();
      const child = new ChildProcess();
      const kill = vi.spyOn(child, "kill").mockReturnValue(true);
      const restart = createModeRestart();
      const launch = vi.fn();
      expect(restart.request(["--uno2-safe", "--uno2-port=3773", "--other"], 3778, safe)).toBe(
        true,
      );
      expect(restart.request([], 3773, false)).toBe(false);
      expect(restart.beginClose()).toBe(true);
      const done = restart.finish(() => stopDesktopChild(child), launch);
      expect(kill).toHaveBeenCalledWith("SIGTERM");
      await vi.advanceTimersByTimeAsync(2100);
      expect(kill).toHaveBeenCalledWith("SIGKILL");
      expect(launch).not.toHaveBeenCalled();
      child.emit("exit", 0, null);
      await done;
      expect(launch).toHaveBeenCalledExactlyOnceWith([
        "--other",
        ...(safe ? ["--uno2-safe"] : []),
        "--uno2-port=3778",
      ]);
      expect(restartPort(launch.mock.calls[0]![0])).toBe(3778);
    },
  );

  it("does not relaunch if the child never confirms shutdown", async () => {
    vi.useFakeTimers();
    const child = new ChildProcess();
    vi.spyOn(child, "kill").mockReturnValue(false);
    const restart = createModeRestart();
    restart.request([], 3773, false);
    restart.beginClose();
    const launch = vi.fn();
    const result = expect(restart.finish(() => stopDesktopChild(child), launch)).rejects.toThrow(
      "5 seconds",
    );
    await vi.advanceTimersByTimeAsync(5000);
    await result;
    expect(launch).not.toHaveBeenCalled();
  });

  it.each(["beforeunload", "update during flush", "later Quit"])(
    "disarms after %s",
    async (reason) => {
      const restart = createModeRestart();
      restart.request([], 3774, false);
      if (reason !== "update during flush") expect(restart.beginClose()).toBe(true);
      if (reason !== "later Quit") restart.cancel();
      expect(restart.beginClose()).toBe(false);
      const stop = vi.fn(async () => true);
      const launch = vi.fn();
      await restart.finish(stop, launch);
      expect(stop).not.toHaveBeenCalled();
      expect(launch).not.toHaveBeenCalled();
      expect(restart.request([], 3774, false)).toBe(true);
    },
  );

  it("preserves a pinned port even if bootstrap failed before assigning the port", async () => {
    const restart = createModeRestart();
    restart.request(["--uno2-port=3780"], 0, true);
    restart.beginClose();
    const launch = vi.fn();
    await restart.finish(async () => true, launch);
    expect(launch).toHaveBeenCalledExactlyOnceWith(["--uno2-safe", "--uno2-port=3780"]);
  });

  it("prefers the previous port and falls back only when occupied", async () => {
    const listen = vi.fn(async (port: number) => port !== 3774);
    const options = { host: "localhost", canListenOnHost: listen };
    expect(await resolveModeRestartPort(3778, options)).toBe(3778);
    expect(await resolveModeRestartPort(3774, options)).toBe(3773);
    expect(listen.mock.calls.map(([port]) => port)).toEqual([3778, 3774, 3773]);
  });

  it("connects cancellation, updater takeover, clean shutdown and the final exit barrier", () => {
    const src = readFileSync(new URL("./main.ts", import.meta.url), "utf8");
    const before = src.slice(
      src.indexOf('app.on("before-quit"'),
      src.indexOf('app.on("will-quit"'),
    );
    expect(before.indexOf("modeRestart.beginClose()")).toBeGreaterThan(
      before.indexOf("flushUnsavedDraftsBeforeQuit()"),
    );
    expect(before.indexOf("modeRestart.beginClose()")).toBeLessThan(
      before.indexOf("stopBackend()"),
    );
    expect(src).toContain('win.webContents.on("will-prevent-unload"');
    expect(src).toContain('powerMonitor.on("shutdown", finishCleanShutdown)');
    expect(src).toContain('win.on("session-end", finishCleanShutdown)');
    expect(src).toMatch(
      /cancelModeRestart\(\);\s+finishCleanLaunch\(\);\s+isQuitting = true;\s+updateInstallInFlight = true/,
    );
    expect(src).toMatch(
      /app.on\("will-quit",[^]*?finishCleanLaunch\(\)[^]*?stopBackendAndWaitForExit\(\)[^]*?app.relaunch/,
    );
    expect(src).toContain("resolveModeRestartPort(previousPort");
  });
});

// 21.12.2026: one exit of the 2.0 server used to turn 2.0 off for good.
describe("2.0 server recovery", () => {
  it("restarts with backoff and gives up only after 3 restarts in 2 minutes", () => {
    const recovery = createUno2ServerRecovery();
    const t0 = 1_000_000;
    expect(recovery.unexpectedExit(t0)).toEqual({ kind: "restart", attempt: 1, delayMs: 1_000 });
    expect(recovery.unexpectedExit(t0 + 10_000)).toEqual({
      kind: "restart",
      attempt: 2,
      delayMs: 5_000,
    });
    expect(recovery.unexpectedExit(t0 + 30_000)).toEqual({
      kind: "restart",
      attempt: 3,
      delayMs: 15_000,
    });
    expect(recovery.unexpectedExit(t0 + 60_000)).toEqual({ kind: "fallback" });
  });

  it("a crash now and then, hours apart, is always restarted", () => {
    const recovery = createUno2ServerRecovery();
    for (let hour = 0; hour < 10; hour += 1) {
      expect(recovery.unexpectedExit(hour * 3_600_000)).toEqual({
        kind: "restart",
        attempt: 1,
        delayMs: 1_000,
      });
    }
  });

  it("old restarts leave the 2-minute window", () => {
    const recovery = createUno2ServerRecovery();
    recovery.unexpectedExit(0);
    recovery.unexpectedExit(1_000);
    recovery.unexpectedExit(2_000);
    expect(recovery.unexpectedExit(UNO2_SERVER_RESTART_WINDOW_MS + 1_000)).toEqual({
      kind: "restart",
      attempt: 2,
      delayMs: 5_000,
    });
  });

  it("relaunches classic for one session with the fallback flag, and drops it next time", async () => {
    const restart = createModeRestart();
    expect(restart.request(["--other", "--uno2-port=3773"], 3773, false, true)).toBe(true);
    expect(restart.beginClose()).toBe(true);
    const launch = vi.fn();
    await restart.finish(async () => true, launch);
    expect(launch).toHaveBeenCalledExactlyOnceWith([
      "--other",
      UNO2_FALLBACK_ARG,
      "--uno2-port=3773",
    ]);

    const again = createModeRestart();
    again.request(launch.mock.calls[0]![0], 3773, false);
    again.beginClose();
    const next = vi.fn();
    await again.finish(async () => true, next);
    expect(next).toHaveBeenCalledExactlyOnceWith(["--other", "--uno2-port=3773"]);
  });
});
