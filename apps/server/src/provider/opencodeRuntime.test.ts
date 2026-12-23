import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import type { OpencodeClient } from "@opencode-ai/sdk/v2";
import { Effect, Exit, Fiber, Layer, Scope } from "effect";
import * as TestClock from "effect/testing/TestClock";
import { afterEach, beforeEach, describe, expect } from "vitest";

import { guardedHelperCommand } from "./helperGuard.ts";
import {
  OPENCODE_INVENTORY_TIMEOUT_MS,
  OpenCodeRuntime,
  OpenCodeRuntimeLive,
} from "./opencodeRuntime.ts";

/**
 * Stands in for the `opencode` program: says it is up, writes its pid down,
 * and with FAKE_GROWS takes 40 MB every 100 ms. It gives up at 600 MB by
 * itself, so a broken limit fails the test and not the computer.
 */
const FAKE_OPENCODE = `#!/usr/bin/env node
const fs = require("node:fs");
fs.writeFileSync(process.env.FAKE_PID_FILE, String(process.pid));
const port = process.argv.find((arg) => arg.startsWith("--port=")).slice(7);
console.log("opencode server listening on http://127.0.0.1:" + port);
const held = [];
setInterval(() => {
  if (!process.env.FAKE_GROWS) return;
  held.push(Buffer.alloc(40 * 1024 * 1024, 1));
  if (held.length > 15) process.exit(3);
}, 100);
`;

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const untilGone = (pid: number, ms: number) =>
  Effect.promise(async () => {
    const end = Date.now() + ms;
    while (alive(pid) && Date.now() < end) await new Promise((next) => setTimeout(next, 50));
    return !alive(pid);
  });

let dir = "";
let pidFile = "";
let binaryPath = "";
const helperPid = () => Number(readFileSync(pidFile, "utf8"));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "opencode-runtime-"));
  pidFile = join(dir, "pid");
  binaryPath = join(dir, "opencode");
  writeFileSync(binaryPath, FAKE_OPENCODE);
  chmodSync(binaryPath, 0o755);
});
afterEach(() => {
  if (existsSync(pidFile) && alive(helperPid())) process.kill(helperPid(), "SIGKILL");
  rmSync(dir, { recursive: true, force: true });
});

const layer = OpenCodeRuntimeLive.pipe(Layer.provideMerge(NodeServices.layer));
const environment = (extra: Record<string, string> = {}) => ({
  PATH: process.env.PATH,
  HOME: dir,
  FAKE_PID_FILE: pidFile,
  ...extra,
});

describe.skipIf(process.platform === "win32")("the OpenCode server we start", () => {
  it.live("ends with the scope that asked for it", () =>
    Effect.gen(function* () {
      const runtime = yield* OpenCodeRuntime;
      const scope = yield* Scope.make();
      const server = yield* runtime
        .startOpenCodeServerProcess({ binaryPath, environment: environment() })
        .pipe(Effect.provideService(Scope.Scope, scope));
      expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/u);
      const pid = helperPid();
      expect(alive(pid)).toBe(true);
      yield* Scope.close(scope, Exit.void);
      expect(yield* untilGone(pid, 2_000)).toBe(true);
    }).pipe(Effect.provide(layer)),
  );

  it.live("is stopped when it takes more memory than it may, and says so", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const runtime = yield* OpenCodeRuntime;
        const server = yield* runtime.startOpenCodeServerProcess({
          binaryPath,
          environment: environment({ FAKE_GROWS: "1" }),
          memoryLimitBytes: 200 * 1024 * 1024,
        });
        const pid = helperPid();
        yield* server.exitCode;
        expect(yield* untilGone(pid, 2_000)).toBe(true);
        expect(yield* server.endedBecause!).toContain("over its limit of 0.2 GB");
      }),
    ).pipe(Effect.provide(layer)),
  );

  it.live("names a program that is not there", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const runtime = yield* OpenCodeRuntime;
        const error = yield* Effect.flip(
          runtime.startOpenCodeServerProcess({
            binaryPath: join(dir, "missing"),
            environment: environment(),
          }),
        );
        expect(error.detail).toContain("ENOENT");
      }),
    ).pipe(Effect.provide(layer)),
  );

  // On 23.12 a server left behind by a killed app grew to 33 GB on its own.
  it.live("does not outlive a daemon that was killed", () =>
    Effect.gen(function* () {
      const guarded = guardedHelperCommand(binaryPath, ["serve", "--port=1"]);
      const daemon = spawn(
        process.execPath,
        [
          "-e",
          `require("node:child_process").spawn(process.argv[1], JSON.parse(process.argv[2]), { detached: true });
           setInterval(() => {}, 1000);`,
          guarded.command,
          JSON.stringify(guarded.args),
        ],
        { env: environment(), stdio: "ignore" },
      );
      yield* Effect.promise(async () => {
        while (!existsSync(pidFile) || readFileSync(pidFile, "utf8") === "")
          await new Promise((next) => setTimeout(next, 20));
      });
      const pid = helperPid();
      expect(alive(pid)).toBe(true);
      daemon.kill("SIGKILL");
      expect(yield* untilGone(pid, 3_000)).toBe(true);
    }),
  );
});

describe("the model list", () => {
  it.effect("is not waited for longer than its time limit", () =>
    Effect.gen(function* () {
      const runtime = yield* OpenCodeRuntime;
      const silent = {
        provider: { list: () => new Promise(() => {}) },
        app: { agents: () => new Promise(() => {}) },
      } as unknown as OpencodeClient;
      const asked = yield* Effect.forkChild(Effect.flip(runtime.loadOpenCodeInventory(silent)));
      yield* TestClock.adjust(OPENCODE_INVENTORY_TIMEOUT_MS);
      const error = yield* Fiber.join(asked);
      expect(error.detail).toContain("did not list its models");
    }).pipe(Effect.provide(layer)),
  );
});
