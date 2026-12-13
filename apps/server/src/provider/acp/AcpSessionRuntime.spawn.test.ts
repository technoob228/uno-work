import * as NodeServices from "@effect/platform-node/NodeServices";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { Effect, Exit, Layer, Scope } from "effect";
import { ChildProcessSpawner } from "effect/unstable/process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { AcpSessionRuntime, type AcpSpawnInput } from "./AcpSessionRuntime.ts";
import { buildCursorAcpSpawnInput } from "./CursorAcpSupport.ts";
import { buildHermesAcpSpawnInput } from "./HermesAcpSupport.ts";

const UNO_SECRET = "unollm_" + "a".repeat(24);

/** Spawner that records what would be spawned and refuses to run it. */
function capturingSpawner() {
  const captured: Array<{ readonly env: Record<string, string | undefined> | undefined }> = [];
  const spawner = ChildProcessSpawner.make((command) => {
    if (command._tag === "StandardCommand") captured.push({ env: command.options.env });
    return Effect.die("spawn refused in test");
  });
  return { captured, spawner };
}

async function captureEnv(spawn: AcpSpawnInput) {
  const { captured, spawner } = capturingSpawner();
  await Effect.runPromiseExit(
    Layer.build(
      AcpSessionRuntime.layer({
        spawn,
        cwd: process.cwd(),
        clientInfo: { name: "t3-test", version: "0.0.0" },
        authMethodId: "test",
      }).pipe(Layer.provide(Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner))),
    ).pipe(Effect.scoped),
  );
  return captured[0]?.env;
}

describe("ACP harness spawn environment", () => {
  beforeEach(() => {
    process.env.UNO_WORK_API_KEY = "uno_usr_" + "b".repeat(24);
    process.env.T3_TEST_GATEWAY_SECRET = UNO_SECRET;
  });
  afterEach(() => {
    delete process.env.UNO_WORK_API_KEY;
    delete process.env.T3_TEST_GATEWAY_SECRET;
  });

  it("Hermes and Cursor run on the env the driver built — no daemon env re-merged", async () => {
    for (const spawn of [
      buildHermesAcpSpawnInput(null, "/tmp", { PATH: "/usr/bin", HERMES_HOME: "/tmp/h" }),
      buildCursorAcpSpawnInput(null, "/tmp", { PATH: "/usr/bin" }),
    ]) {
      expect(spawn.inheritProcessEnv).toBe(false);
      expect(spawn.forceKillAfterMs).toBe(3_000);
      const env = await captureEnv(spawn);
      expect(env?.UNO_WORK_API_KEY).toBeUndefined();
      expect(env?.T3_TEST_GATEWAY_SECRET).toBeUndefined();
      expect(env?.PATH).toBe("/usr/bin");
    }
  });

  it("without an env, a no-inherit harness gets the sanitized daemon env", async () => {
    const env = await captureEnv({ command: "x", args: [], inheritProcessEnv: false });
    expect(env?.UNO_WORK_API_KEY).toBeUndefined();
    expect(env?.T3_TEST_GATEWAY_SECRET).toBeUndefined();
    expect(env?.PATH).toBe(process.env.PATH);
  });

  it("other ACP spawns keep the historical merge", async () => {
    const env = await captureEnv({ command: "x", args: [], env: { FOO: "1" } });
    expect(env?.FOO).toBe("1");
    expect(env?.UNO_WORK_API_KEY).toBeDefined();
  });
});

describe("ACP harness in the assistant sandbox", () => {
  it("runs the agent through bwrap, never a shell, the agent's argv after --", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "acp-sbx-"));
    const seen: Array<{ command: string; args: ReadonlyArray<string>; shell: unknown }> = [];
    const spawner = ChildProcessSpawner.make((command) => {
      if (command._tag === "StandardCommand") {
        seen.push({ command: command.command, args: command.args, shell: command.options.shell });
      }
      return Effect.die("spawn refused in test");
    });
    const spawn: AcpSpawnInput = {
      ...buildHermesAcpSpawnInput(null, "/tmp", { PATH: "/usr/bin" }),
      shell: true,
      sandbox: {
        plan: {
          bwrapPath: "/usr/bin/bwrap",
          home: "/home/unowork",
          cwd: "/home/unowork/projects/shop",
          writableDirs: ["/home/unowork/projects/shop"],
          hiddenDirs: [],
          tmpDir,
          assistantProjectId: "assistant-ana",
        },
        extras: { mounts: [] },
      },
    };
    await Effect.runPromiseExit(
      Layer.build(
        AcpSessionRuntime.layer({
          spawn,
          cwd: process.cwd(),
          clientInfo: { name: "t3-test", version: "0.0.0" },
          authMethodId: "test",
        }).pipe(Layer.provide(Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner))),
      ).pipe(Effect.scoped),
    );
    fs.rmSync(tmpDir, { recursive: true, force: true });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.command).toBe("/usr/bin/bwrap");
    expect(seen[0]!.shell).toBe(false);
    expect(seen[0]!.args.slice(-3)).toEqual(["--", "hermes", "acp"]);
    expect(seen[0]!.args).toContain("--unshare-pid");
  });
});

describe("ACP harness SIGTERM → SIGKILL deadline", () => {
  it("does not hang closing the session on an agent that ignores SIGTERM", async () => {
    const started = Date.now();
    const exit = await Effect.runPromiseExit(
      Effect.gen(function* () {
        const scope = yield* Scope.make("sequential");
        yield* Layer.buildWithScope(
          AcpSessionRuntime.layer({
            spawn: {
              command: "sh",
              args: ["-c", "trap '' TERM; while :; do sleep 0.2; done"],
              forceKillAfterMs: 300,
            },
            cwd: process.cwd(),
            clientInfo: { name: "t3-test", version: "0.0.0" },
            authMethodId: "test",
          }),
          scope,
        );
        yield* Effect.sleep("300 millis");
        yield* Scope.close(scope, Exit.void);
      }).pipe(Effect.provide(NodeServices.layer)),
    );
    expect(Exit.isSuccess(exit)).toBe(true);
    expect(Date.now() - started).toBeLessThan(5_000);
  }, 15_000);
});

describe("ACP session/load", () => {
  const mockAgentPath = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../scripts/acp-mock-agent.ts",
  );
  const resume = (env: Record<string, string>, emptyLoadMeansUnknownSession = false) =>
    Effect.runPromiseExit(
      Effect.gen(function* () {
        const runtime = yield* AcpSessionRuntime;
        return yield* runtime.start();
      }).pipe(
        Effect.provide(
          AcpSessionRuntime.layer({
            spawn: { command: "bun", args: [mockAgentPath], env },
            cwd: process.cwd(),
            resumeSessionId: "mock-session-1",
            emptyLoadMeansUnknownSession,
            clientInfo: { name: "t3-test", version: "0.0.0" },
            authMethodId: "test",
          }).pipe(Layer.provide(NodeServices.layer)),
        ),
        Effect.scoped,
        Effect.timeout("10 seconds"),
      ),
    );

  it("resumes a session whose load replays nothing (used to hang forever)", async () => {
    const exit = await resume({ T3_ACP_LOAD_WITHOUT_REPLAY: "1" });
    expect(Exit.isSuccess(exit)).toBe(true);
    if (Exit.isSuccess(exit)) expect(exit.value.sessionId).toBe("mock-session-1");
  }, 20_000);

  it("opens a new session when the agent answers the load with {} (Hermes lost it)", async () => {
    const exit = await resume({ T3_ACP_LOAD_UNKNOWN_AS_EMPTY: "1" }, true);
    expect(Exit.isSuccess(exit)).toBe(true);
    if (Exit.isSuccess(exit)) expect(exit.value.sessionId).toBe("mock-session-new");
  }, 20_000);

  it("keeps an empty load as loaded for agents that answer it that way on success", async () => {
    const exit = await resume({ T3_ACP_LOAD_UNKNOWN_AS_EMPTY: "1" });
    expect(Exit.isSuccess(exit)).toBe(true);
    if (Exit.isSuccess(exit)) expect(exit.value.sessionId).toBe("mock-session-1");
  }, 20_000);

  it("resumes a session with a replayed history", async () => {
    const exit = await resume({});
    expect(Exit.isSuccess(exit)).toBe(true);
  }, 20_000);
});

describe("ACP harness stderr draining", () => {
  const runChattyStderr = async (onStderr?: (text: string) => void) => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "acp-stderr-drain-"));
    const donePath = path.join(tmpDir, "done");
    // Write 1 MiB synchronously to fd 2 (far above macOS/Linux pipe & unix
    // socketpair buffers) before touching the sentinel file. Without draining
    // stderr on the parent side, writeSync blocks forever in the kernel.
    const script = [
      "const fs = require('node:fs');",
      "const chunk = Buffer.alloc(16 * 1024, 0x78);",
      "for (let i = 0; i < 64; i++) fs.writeSync(2, chunk);",
      `fs.writeFileSync(${JSON.stringify(donePath)}, 'ok');`,
      "setInterval(() => {}, 1000);",
    ].join(" ");
    try {
      const exit = await Effect.runPromiseExit(
        Effect.gen(function* () {
          const scope = yield* Scope.make("sequential");
          yield* Layer.buildWithScope(
            AcpSessionRuntime.layer({
              spawn: {
                command: process.execPath,
                args: ["-e", script],
                forceKillAfterMs: 300,
              },
              cwd: process.cwd(),
              clientInfo: { name: "t3-test", version: "0.0.0" },
              authMethodId: "test",
              ...(onStderr ? { onStderr } : {}),
            }),
            scope,
          );
          for (let attempt = 0; attempt < 100; attempt += 1) {
            if (fs.existsSync(donePath)) break;
            yield* Effect.sleep("50 millis");
          }
          const completed = fs.existsSync(donePath);
          yield* Scope.close(scope, Exit.void);
          return completed;
        }).pipe(Effect.provide(NodeServices.layer)),
      );
      expect(Exit.isSuccess(exit)).toBe(true);
      if (Exit.isSuccess(exit)) expect(exit.value).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  };

  it("drains stderr even without onStderr so a chatty agent cannot deadlock on a full pipe", async () => {
    await runChattyStderr();
  }, 15_000);

  it("keeps draining stderr even if onStderr throws", async () => {
    await runChattyStderr(() => {
      throw new Error("observer boom");
    });
  }, 15_000);
});
