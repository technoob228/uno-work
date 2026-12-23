import * as NodeFs from "node:fs";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { ThreadId } from "@t3tools/contracts";
import { Effect, Stream } from "effect";
import { afterAll, assert, describe, it } from "vitest";

import { makeCodexSessionRuntime } from "./CodexSessionRuntime.ts";

/**
 * As codex-cli 0.140.0 does it (tried 23.12 with a local model): a second
 * message joins the turn that runs, but the answer names a turn of its own,
 * which never starts, and a stop for that one is refused. 0.175.0 names the
 * running turn.
 */
const FAKE_CODEX = `#!/usr/bin/env node
const rl = require("node:readline").createInterface({ input: process.stdin });
const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const turn = (id, status) => ({ id, items: [], status, error: null });
let running = null;
let turns = 0;
const end = (status) => {
  send({ method: "turn/completed", params: { threadId: "chat", turn: turn(running, status) } });
  running = null;
};
rl.on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === "initialize") send({ id, result: { userAgent: "fake", codexHome: "/tmp", platformFamily: "unix", platformOs: "linux" } });
  if (method === "thread/start") send({ id, result: { cwd: "/tmp", model: "gpt-5.5", thread: { id: "chat", turns: [] } } });
  if (method === "turn/start") {
    const own = "t" + (turns += 1);
    send({ id, result: { turn: turn(own, "inProgress") } });
    if (running === null) {
      running = own;
      send({ method: "turn/started", params: { threadId: "chat", turn: turn(own, "inProgress") } });
    }
    if (params.input[0].text === "finish") end("completed");
  }
  if (method === "turn/interrupt") {
    if (params.turnId !== running) {
      send({ id, error: { code: -32600, message: "expected active turn id " + params.turnId + " but found " + running } });
    } else {
      send({ id, result: {} });
      end("interrupted");
    }
  }
});
`;

const dir = NodeFs.mkdtempSync(NodePath.join(NodeOs.tmpdir(), "fake-codex-older-"));
const binaryPath = NodePath.join(dir, "codex");
NodeFs.writeFileSync(binaryPath, FAKE_CODEX, { mode: 0o755 });
afterAll(() => NodeFs.rmSync(dir, { recursive: true, force: true }));

const runtime = makeCodexSessionRuntime({
  threadId: ThreadId.make("work-chat"),
  binaryPath,
  cwd: dir,
  runtimeMode: "full-access",
}).pipe(Effect.tap((codex) => codex.start()));

type Codex = Effect.Success<typeof runtime>;
const seen = (codex: Codex, method: string) =>
  codex.events.pipe(
    Stream.takeUntil((event) => event.method === method),
    Stream.runDrain,
    Effect.timeout("5 seconds"),
  );
const run = <A, E>(effect: Effect.Effect<A, E, Effect.Services<typeof runtime>>): Promise<A> =>
  Effect.runPromise(effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer)) as never);

describe("a second message to an older Codex", () => {
  it("is of the turn that runs, and Stop ends that one", async () => {
    const turns = await run(
      Effect.gen(function* () {
        const codex = yield* runtime;
        const first = yield* codex.sendTurn({ input: "one" });
        yield* seen(codex, "turn/started");
        const second = yield* codex.sendTurn({ input: "two" });
        yield* codex.interruptTurn();
        yield* seen(codex, "turn/completed");
        const next = yield* codex.sendTurn({ input: "three" });
        return [first.turnId, second.turnId, next.turnId];
      }),
    );
    assert.deepStrictEqual(turns, ["t1", "t1", "t3"]);
  });

  it("starts its own turn when the first one is over", async () => {
    const turns = await run(
      Effect.gen(function* () {
        const codex = yield* runtime;
        const first = yield* codex.sendTurn({ input: "finish" });
        yield* seen(codex, "turn/completed");
        const second = yield* codex.sendTurn({ input: "two" });
        yield* seen(codex, "turn/started");
        return [first.turnId, second.turnId];
      }),
    );
    assert.deepStrictEqual(turns, ["t1", "t2"]);
  });
});
