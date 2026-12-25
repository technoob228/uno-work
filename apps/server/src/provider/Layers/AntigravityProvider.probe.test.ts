/** The short session of `agy` leaves nothing behind and is nobody's work, whatever it does. */
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { isAppOrOwnCheck } from "../../economy/commandScan.ts";
import { probeAntigravityConfigOptions } from "./AntigravityProvider.ts";

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
/** Hangs, starts a helper, and neither of them ends when asked to. */
const HANGS = `#!/usr/bin/env node
const { spawn } = require("node:child_process");
const { writeFileSync } = require("node:fs");
process.on("SIGTERM", () => {});
const helper = spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); process.stdout.write('up'); setInterval(() => {}, 1000)"], { stdio: ["ignore", "pipe", "ignore"] });
helper.stdout.once("data", () => writeFileSync(process.env.PIDS, JSON.stringify([process.pid, helper.pid])));
setInterval(() => {}, 1000);
`;

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

describe.skipIf(process.platform === "win32")("the short session", () => {
  it("that hangs is ended with all it has started", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "uno-agy-hangs-"));
    roots.push(root);
    const executable = path.join(root, "agy");
    await writeFile(executable, HANGS);
    await chmod(executable, 0o755);
    const pidsFile = path.join(root, "pids");
    const session = probeAntigravityConfigOptions({
      executable,
      version: "1.5.28",
      environment: { ...process.env, GEMINI_HOME: path.join(root, ".gemini"), PIDS: pidsFile },
      clientVersion: "0.0.0",
      timeoutMs: 3_000,
    });
    let pids: number[] = [];
    for (let i = 0; i < 100 && pids.length === 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      pids = await readFile(pidsFile, "utf8").then(JSON.parse, () => []);
    }
    expect(pids.map(alive)).toEqual([true, true]);
    if (process.platform === "linux") {
      // Neither of them holds a computer that is about to sleep.
      const environs = await Promise.all(
        pids.map((pid) => readFile(`/proc/${pid}/environ`, "utf8")),
      );
      expect(environs.map(isAppOrOwnCheck)).toEqual([true, true]);
    }
    expect((await session).opened).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(pids.map(alive)).toEqual([false, false]);
  }, 15_000);
});
