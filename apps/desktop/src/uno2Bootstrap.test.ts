import { ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { recoverUno2ServerExit, recoverUno2Startup, sendUno2Bootstrap } from "./uno2Bootstrap.ts";
import { createUno2ServerRecovery } from "./uno2Restart.ts";
import {
  createUno2Switch,
  readUno2StateFromFile,
  UNO2_KEPT_STOPPING_REASON,
} from "./uno2Switch.ts";

describe("2.0 server startup", () => {
  it("recovers once if a child exits without reading fd 3", async () => {
    const dir = mkdtempSync(join(tmpdir(), "uno2-fd-"));
    try {
      const settingsPath = join(dir, "settings.json");
      const deps = {
        settingsPath,
        safe: false,
        accountId: () => "user:1",
        hasServer: () => true,
        forceAllowed: () => false,
        probe: async () => ({ status: 200, contentType: "application/json", body: { ok: true } }),
        onRevoked: vi.fn(),
      };
      await createUno2Switch(deps).setEnabled(true);
      const active = createUno2Switch(deps);
      expect(active.running).toBe(true);
      active.beginLaunch();
      const restart = vi.fn();
      const disable = vi.fn();
      // A tiny child exits immediately, without loading the desktop or a server.
      const child = spawn(process.execPath, ["-e", "process.exit(1)"], {
        stdio: ["ignore", "pipe", "pipe", "pipe"],
      });
      const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
      sendUno2Bootstrap(child, "{}\n", (reason) =>
        recoverUno2Startup(reason, active, disable, restart),
      );
      await closed;
      expect(child.exitCode).toBe(1);
      expect(active.getState().enabled).toBe(false);
      const saved = readUno2StateFromFile(settingsPath);
      expect(saved.enabled).toBe(false);
      expect(saved.lastFailureReason).toContain("Uno Work 2.0 server");
      expect(createUno2Switch(deps).running).toBe(false);
      expect(disable).toHaveBeenCalledOnce();
      expect(restart).toHaveBeenCalledExactlyOnceWith(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each(["EPIPE", "ECONNRESET"])(
    "handles %s from write, stream and late exit without throwing",
    async (code) => {
      const pipe = new Writable({
        write(_chunk, _enc, done) {
          done(Object.assign(new Error(code), { code }));
        },
      });
      const child = Object.assign(new ChildProcess(), { stdio: [null, null, null, pipe] });
      const fail = vi.fn();
      sendUno2Bootstrap(child, "{}\n", fail);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(fail).toHaveBeenCalledExactlyOnceWith(
        "The Uno Work 2.0 server startup channel failed.",
      );
      pipe.emit("error", new Error(code));
      child.emit("exit", 1, null);
      child.emit("error", new Error("late shutdown"));
      expect(fail).toHaveBeenCalledOnce();
    },
  );

  it.each(["stdout", "stderr", "process", "fd3", "throw"])(
    "guards %s failures before any writes",
    (source) => {
      const pipe = new PassThrough();
      const child = Object.assign(new ChildProcess(), {
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        stdio: [null, null, null, pipe],
      });
      if (source === "throw")
        vi.spyOn(pipe, "write").mockImplementation(() => {
          throw new Error("closed");
        });
      const fail = vi.fn();
      sendUno2Bootstrap(child, "{}\n", fail);
      if (source === "stdout" || source === "stderr")
        child[source].emit("error", new Error("closed"));
      if (source === "process") child.emit("error", new Error("spawn"));
      if (source === "fd3") pipe.emit("error", new Error("closed"));
      expect(fail).toHaveBeenCalledOnce();
    },
  );
});

// 21.12.2026: the 2.0 server died once after the Mac woke from sleep and the
// desktop turned 2.0 off for good, silently. Now it is restarted, and a
// fallback after it keeps stopping lasts one session.
describe("2.0 server stops on its own", () => {
  const setup = async () => {
    const dir = mkdtempSync(join(tmpdir(), "uno2-exit-"));
    const deps = {
      settingsPath: join(dir, "settings.json"),
      safe: false,
      accountId: () => "user:1",
      hasServer: () => true,
      forceAllowed: () => false,
      probe: async () => ({ status: 200, contentType: "application/json", body: { ok: true } }),
      onRevoked: vi.fn(),
    };
    await createUno2Switch(deps).setEnabled(true);
    const active = createUno2Switch(deps);
    active.beginLaunch();
    const recovery = createUno2ServerRecovery();
    const restart = vi.fn();
    const relaunch = vi.fn();
    const exit = (at: number) =>
      recoverUno2ServerExit(
        "The Uno Work 2.0 server stopped unexpectedly.",
        recovery.unexpectedExit(at),
        active.launchPending(),
        {
          restart,
          failLaunch: (reason) => recoverUno2Startup(reason, active, vi.fn(), relaunch),
          fallBackForSession: () => {
            active.fallBackForSession(UNO2_KEPT_STOPPING_REASON);
            relaunch("fallback");
          },
        },
      );
    return { dir, deps, active, restart, relaunch, exit };
  };

  it("while it worked: restarts it, and after 3 restarts in 2 minutes falls back for this session only", async () => {
    const { dir, deps, active, restart, relaunch, exit } = await setup();
    try {
      active.cleanExit(); // the launch had finished long ago
      exit(0);
      expect(restart).toHaveBeenLastCalledWith(1_000, 1);
      expect(readUno2StateFromFile(deps.settingsPath).enabled).toBe(true);
      exit(20_000);
      exit(40_000);
      expect(restart).toHaveBeenCalledTimes(3);
      expect(relaunch).not.toHaveBeenCalled();
      exit(60_000);
      expect(restart).toHaveBeenCalledTimes(3);
      expect(relaunch).toHaveBeenCalledExactlyOnceWith("fallback");
      const saved = readUno2StateFromFile(deps.settingsPath);
      expect(saved.enabled).toBe(true);
      expect(saved.lastFailureReason).toBe(UNO2_KEPT_STOPPING_REASON);
      expect(createUno2Switch(deps).running).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("during its first start: restarts it too, and only then uses the startup recovery", async () => {
    const { dir, deps, restart, relaunch, exit } = await setup();
    try {
      exit(0);
      exit(1_000);
      exit(2_000);
      expect(restart).toHaveBeenCalledTimes(3);
      expect(readUno2StateFromFile(deps.settingsPath).enabled).toBe(true);
      exit(3_000);
      expect(relaunch).toHaveBeenCalledExactlyOnceWith(true);
      expect(readUno2StateFromFile(deps.settingsPath).enabled).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
