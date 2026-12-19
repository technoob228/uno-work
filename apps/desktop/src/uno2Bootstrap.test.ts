import { ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { recoverUno2Startup, sendUno2Bootstrap } from "./uno2Bootstrap.ts";
import { createUno2Switch, readUno2StateFromFile } from "./uno2Switch.ts";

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
