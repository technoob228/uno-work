import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";

import { describe, expect, it, vi } from "vitest";

import { ignoreClosedOutput, isDesktopChild, isParentGone } from "./desktopParentWatch.ts";

const errno = (code: string) => Object.assign(new Error(code), { code });

describe("isDesktopChild", () => {
  it("is only the server the desktop spawned", () => {
    const argv = ["Uno Work", "bin.mjs", "--bootstrap-fd", "3"];
    expect(isDesktopChild(argv, { ELECTRON_RUN_AS_NODE: "1" })).toBe(true);
    expect(isDesktopChild(argv, {})).toBe(false);
    expect(isDesktopChild(["node", "bin.mjs", "serve"], { ELECTRON_RUN_AS_NODE: "1" })).toBe(false);
  });
});

describe("isParentGone", () => {
  it("sees a changed parent and, on Windows, a dead one", () => {
    const alive = () => true;
    const dead = () => {
      throw errno("ESRCH");
    };
    const foreign = () => {
      throw errno("EPERM");
    };
    expect(isParentGone(42, () => 42, alive)).toBe(false);
    expect(isParentGone(42, () => 1, alive)).toBe(true);
    // The desktop died while this server was still starting.
    expect(isParentGone(1, () => 1, alive)).toBe(true);
    expect(isParentGone(42, () => 42, dead)).toBe(true);
    expect(isParentGone(42, () => 42, foreign)).toBe(false);
  });
});

describe("ignoreClosedOutput", () => {
  it("does not throw on a closed stream", () => {
    const stream = new EventEmitter();
    ignoreClosedOutput([stream as unknown as NodeJS.WriteStream]);
    expect(() => stream.emit("error", errno("EPIPE"))).not.toThrow();
  });
});

// Real processes, the night of 22.12: the desktop quits, its server's graceful
// stop hangs, and the network guard keeps it alive through every EPIPE.
describe.skipIf(process.platform === "win32")("a server whose desktop quit", () => {
  const isAlive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  const runDesktop = (watch: boolean) =>
    new Promise<number>((resolve, reject) => {
      const module = (name: string) =>
        JSON.stringify(new URL(`./${name}.ts`, import.meta.url).href);
      const server = `
        import { ignoreClosedOutput, watchDesktopParent } from ${module("desktopParentWatch")};
        import { installNetworkErrorGuard } from ${module("networkErrorGuard")};
        installNetworkErrorGuard();
        if (${watch}) { ignoreClosedOutput(); watchDesktopParent({ pollMs: 50, forceExitMs: 300 }); }
        process.on("SIGTERM", () => {}); // a graceful stop that never ends
        setInterval(() => process.stdout.write("tick\\n"), 20);
      `;
      const desktop = `
        import { spawn } from "node:child_process";
        const child = spawn(process.execPath,
          ["--input-type=module", "-e", ${JSON.stringify(server)}, "--", "--bootstrap-fd", "3"],
          { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } });
        child.stdout.once("data", () => {
          process.stdout.write(String(child.pid), () => { child.kill("SIGTERM"); process.exit(0); });
        });
      `;
      const app = spawn(process.execPath, ["--input-type=module", "-e", desktop], {
        stdio: ["ignore", "pipe", "inherit"],
      });
      let out = "";
      app.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
      app.on("error", reject);
      app.on("close", () => resolve(Number(out)));
    });

  it("stops by itself", async () => {
    const pid = await runDesktop(true);
    expect(pid).toBeGreaterThan(0);
    await vi.waitFor(() => expect(isAlive(pid)).toBe(false), { timeout: 8_000, interval: 50 });
  }, 15_000);

  it("would stay behind without the watch (the bug this guards against)", async () => {
    const pid = await runDesktop(false);
    try {
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      expect(isAlive(pid)).toBe(true);
    } finally {
      process.kill(pid, "SIGKILL");
    }
  }, 15_000);
});
