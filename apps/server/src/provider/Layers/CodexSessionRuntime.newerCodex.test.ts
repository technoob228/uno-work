import * as NodeFs from "node:fs";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { type ProviderEvent, ThreadId } from "@t3tools/contracts";
import { Effect, Stream } from "effect";
import { afterAll, assert, describe, it } from "vitest";

import { makeCodexSessionRuntime } from "./CodexSessionRuntime.ts";

/**
 * Answers recorded from codex-cli 0.175.0 (gpt-6.1-sol, a task that started a
 * helper and slept): the CLI updates itself, our schema doesn't.
 */
const FAKE_CODEX = `#!/usr/bin/env node
const rl = require("node:readline").createInterface({ input: process.stdin });
const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const history = [
  { type: "userMessage", id: "u1", clientId: null, content: [{ type: "text", text: "Big task", text_elements: [] }] },
  { type: "subAgentActivity", model: "gpt-6.1-sol", reasoningEffort: "low", id: "call_1", kind: "started", agentThreadId: "helper", agentPath: "/root/helper" },
  { type: "sleep", id: "call_2", durationMs: 1500 },
  { type: "agentMessage", id: "m1", text: "Done", phase: null },
];
const turn = (id, status, extra) => ({ id, rootTurnId: id, items: [], itemsView: "notLoaded", status, error: null, ...extra });
const thread = { id: "chat", turns: [turn("t1", "completed", { items: history, itemsView: "full" })] };
rl.on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === "initialize") send({ id, result: { userAgent: "fake", codexHome: "/tmp", platformFamily: "unix", platformOs: "linux" } });
  // Answers with the history even when asked not to: an older CLI does.
  if (method === "thread/resume") send({ id, result: { cwd: "/tmp", model: "gpt-6.3-astra", serviceTier: "priority", thread } });
  if (method === "thread/read") send({ id, result: { thread } });
  if (method === "turn/start") {
    send({ id, result: { turn: turn("t2", "inProgress", { items: [history[1]] }) } });
    send({ method: "turn/started", params: { threadId: "chat", turn: turn("t2", "inProgress") } });
    send({ method: "turn/started", params: { threadId: "helper", turn: turn("h1", "inProgress") } });
    send({ method: "error", params: { threadId: "helper", turnId: "h1", willRetry: false, error: { message: "Helper hit a limit", codexErrorInfo: null, additionalDetails: null } } });
    send({ method: "turn/completed", params: { threadId: "helper", turn: turn("h1", "failed") } });
    send({ method: "turn/completed", params: { threadId: "chat", turn: turn("t2", "failed", {
      items: [history[1]],
      itemsView: "summary",
      error: { message: "Slow down", codexErrorInfo: "rateLimitExceeded", additionalDetails: null },
    }) } });
  }
});
`;

const dir = NodeFs.mkdtempSync(NodePath.join(NodeOs.tmpdir(), "fake-codex-newer-"));
const binaryPath = NodePath.join(dir, "codex");
NodeFs.writeFileSync(binaryPath, FAKE_CODEX, { mode: 0o755 });
afterAll(() => NodeFs.rmSync(dir, { recursive: true, force: true }));

describe("a chat of a Codex newer than our schema", () => {
  it("resumes after its process was closed, and its turn ends", async () => {
    const { session, snapshot, events } = await Effect.runPromise(
      Effect.gen(function* () {
        const runtime = yield* makeCodexSessionRuntime({
          threadId: ThreadId.make("work-chat"),
          binaryPath,
          cwd: dir,
          runtimeMode: "full-access",
          resumeCursor: { threadId: "chat" },
        });
        const session = yield* runtime.start();
        const snapshot = yield* runtime.readThread;
        yield* runtime.sendTurn({ input: "Go on" });
        const seen: Array<ProviderEvent> = [];
        yield* runtime.events.pipe(
          Stream.tap((event) => Effect.sync(() => seen.push(event))),
          Stream.takeUntil((event) => event.method === "turn/completed"),
          Stream.runDrain,
          Effect.timeout("5 seconds"),
        );
        yield* runtime.close;
        return { session, snapshot, events: seen };
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    );

    assert.equal(session.status, "ready");
    // The same conversation, not a fresh one.
    assert.deepStrictEqual(session.resumeCursor, { threadId: "chat" });
    assert.equal(snapshot.turns[0]?.items.length, 4);
    // Only the chat's own turn, and its end is not lost.
    assert.deepStrictEqual(
      events
        .filter((event) => event.method.startsWith("turn/"))
        .map((event) => [event.method, event.turnId]),
      [
        ["turn/started", "t2"],
        ["turn/completed", "t2"],
      ],
    );
    // A helper's error would leave the chat failed on a turn that never ends.
    assert.deepStrictEqual(
      events.filter((event) => event.method === "error"),
      [],
    );
    const ended = events.at(-1)?.payload as { turn: { error: { message: string } } };
    assert.equal(ended.turn.error.message, "Slow down");
  });
});
