import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { BUN_SCRATCH_DIR_PREFIX } from "./bunScratchDir.ts";
import { closeHarnessOrphans, noteHarnessServer } from "./harnessOrphans.ts";

const parents: string[] = [];
const children: ChildProcess[] = [];

afterEach(() => {
  for (const child of children.splice(0)) child.kill("SIGKILL");
  for (const dir of parents.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeParent(): string {
  const dir = mkdtempSync(join(tmpdir(), "harness-orphans-test-"));
  parents.push(dir);
  return dir;
}

function scratchIn(parent: string, name: string): string {
  const dir = join(parent, `${BUN_SCRATCH_DIR_PREFIX}${name}`);
  mkdirSync(dir);
  return dir;
}

/** A stand-in for `opencode serve`: same arguments, same process group of its own. */
async function harness(port: number, script = "setInterval(() => {}, 1000)") {
  const args = ["serve", "--hostname=127.0.0.1", `--port=${port}`];
  const child = spawn(process.execPath, ["-e", `${script}; console.log("up")`, "--", ...args], {
    detached: true,
    stdio: ["ignore", "pipe", "ignore"],
  });
  children.push(child);
  const ended = new Promise<string>((done) =>
    child.once("exit", (_code, signal) => done(String(signal))),
  );
  await new Promise((done) => child.stdout!.once("data", done));
  return { pid: child.pid!, args, child, ended };
}

/** The pid of a process that has just ended. */
async function goneDaemon(): Promise<number> {
  const child = spawn(process.execPath, ["-e", ""]);
  await new Promise((done) => child.once("exit", done));
  return child.pid!;
}

describe.skipIf(process.platform === "win32")("harness servers of a killed daemon", () => {
  it("closes them and removes their scratch directory", async () => {
    const parent = makeParent();
    const dir = scratchIn(parent, "left");
    const server = await harness(41_001);
    noteHarnessServer(dir, server, await goneDaemon());

    expect(await Effect.runPromise(closeHarnessOrphans(parent))).toBe(1);
    expect(await server.ended).toBe("SIGTERM");
    expect(existsSync(dir)).toBe(false);
  });

  it("kills one that does not listen", async () => {
    const parent = makeParent();
    const server = await harness(
      41_002,
      'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000)',
    );
    noteHarnessServer(scratchIn(parent, "deaf"), server, await goneDaemon());

    expect(await Effect.runPromise(closeHarnessOrphans(parent))).toBe(1);
    expect(await server.ended).toBe("SIGKILL");
  });

  it("leaves the servers of a daemon that runs", async () => {
    const parent = makeParent();
    const dir = scratchIn(parent, "used");
    const server = await harness(41_003);
    noteHarnessServer(dir, server);

    expect(await Effect.runPromise(closeHarnessOrphans(parent))).toBe(0);
    expect(server.child.exitCode ?? server.child.signalCode).toBeNull();
    expect(existsSync(dir)).toBe(true);
  });

  it("leaves another process that got the same pid", async () => {
    const parent = makeParent();
    const other = await harness(41_004);
    const args = ["serve", "--hostname=127.0.0.1", "--port=41005"];
    noteHarnessServer(scratchIn(parent, "reused"), { pid: other.pid, args }, await goneDaemon());

    expect(await Effect.runPromise(closeHarnessOrphans(parent))).toBe(0);
    expect(other.child.exitCode ?? other.child.signalCode).toBeNull();
  });

  it("does not write into a directory that is not its own", () => {
    const parent = makeParent();
    noteHarnessServer(parent, { pid: 4242, args: ["serve", "--port=1"] });
    expect(existsSync(join(parent, "harness-server.json"))).toBe(false);
  });
});
