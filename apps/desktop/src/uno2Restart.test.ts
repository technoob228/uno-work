import { ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createModeRestart, restartPort, stopDesktopChild } from "./uno2Restart.ts";
import { resolveDesktopBackendPort } from "./backendPort.ts";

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
      "Could not confirm",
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

  it("rejects a busy previous port instead of using the next origin", async () => {
    const listen = vi.fn(async (port: number) => port !== 3774);
    await expect(
      resolveDesktopBackendPort({
        host: "localhost",
        startPort: 3774,
        maxPort: 3774,
        canListenOnHost: listen,
      }),
    ).rejects.toThrow("No desktop backend port");
    expect(listen).toHaveBeenCalledOnce();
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
    expect(src).toContain("maxPort: previousPort");
  });
});
