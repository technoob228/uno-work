import { chmod, mkdtemp, writeFile } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  CursorSettings,
  HermesSettings,
  ProviderDriverKind,
  type ProviderRuntimeEvent,
  ThreadId,
  type TurnCompletedPayload,
} from "@t3tools/contracts";
import { Cause, Deferred, Effect, Exit, Fiber, Layer, Schema, Stream } from "effect";
import { TestClock } from "effect/testing";

import { ServerConfig } from "../config.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { ProviderAdapterRequestError } from "./Errors.ts";
import { makeCursorAdapter } from "./Layers/CursorAdapter.ts";
import { makeHermesAdapter } from "./Layers/HermesAdapter.ts";
import {
  endAcpTurn,
  endStartedTurn,
  FAILED_SEND_STOP_REASON,
  turnEndedInEvents,
} from "./startedTurn.ts";

const refused = new ProviderAdapterRequestError({
  provider: "acp",
  method: "session/prompt",
  detail: "quota is over",
});

describe("a turn that began", () => {
  const closing = () => {
    const ends: Array<TurnCompletedPayload> = [];
    return { ends, close: endStartedTurn((payload) => Effect.sync(() => void ends.push(payload))) };
  };

  it.effect("ends as failed with the agent's words, and the error says it did", () =>
    Effect.gen(function* () {
      const { ends, close } = closing();
      const exit = yield* Effect.exit(close(Effect.fail(refused)));
      assert.deepEqual(ends, [
        { state: "failed", stopReason: FAILED_SEND_STOP_REASON, errorMessage: "quota is over" },
      ]);
      assert.isTrue(Exit.isFailure(exit));
      if (!Exit.isFailure(exit)) return;
      assert.strictEqual(Cause.squash(exit.cause), refused);
      assert.isTrue(turnEndedInEvents(exit.cause));
      assert.isFalse(turnEndedInEvents(Cause.fail(refused)));
    }),
  );

  it.effect("ends as failed on a crash too", () =>
    Effect.gen(function* () {
      const { ends, close } = closing();
      const exit = yield* Effect.exit(close(Effect.die(new Error("boom"))));
      assert.match(ends[0]?.errorMessage ?? "", /boom/);
      assert.isTrue(Exit.isFailure(exit) && turnEndedInEvents(exit.cause));
    }),
  );

  it.effect("says nothing more when the adapter ended it, or was itself stopped", () =>
    Effect.gen(function* () {
      const { ends, close } = closing();
      yield* close(Effect.void);
      const running = yield* Deferred.make<void>();
      const fiber = yield* Deferred.succeed(running, undefined).pipe(
        Effect.andThen(Effect.never),
        close,
        Effect.forkChild,
      );
      yield* Deferred.await(running);
      yield* Fiber.interrupt(fiber);
      assert.deepEqual(ends, []);
    }),
  );
});

describe("a turn whose prompt failed", () => {
  /** What the turn says, when this is asked right after the agent refused it. */
  const refusedThen = (change: Partial<Record<"stopped" | "closed", true>>) =>
    Effect.gen(function* () {
      const ends: Array<TurnCompletedPayload> = [];
      const now: typeof change = {};
      const turn = yield* Effect.fail(refused).pipe(
        endAcpTurn({
          provider: ProviderDriverKind.make("hermes"),
          agentName: "Hermes",
          acp: { awaitTermination: Effect.never },
          sessionReplaced: () => false,
          sessionClosed: () => now.closed === true,
          stoppedByPerson: () => now.stopped === true,
          emitEnd: (payload) => Effect.sync(() => void ends.push(payload)),
          stopped: () => "stopped",
        }),
        Effect.exit,
        Effect.forkChild,
      );
      yield* TestClock.adjust("100 millis");
      Object.assign(now, change);
      yield* TestClock.adjust("1 second");
      return { ends, exit: yield* Fiber.join(turn) };
    });

  it.effect("is stopped when Stop comes while we ask whether the agent is alive", () =>
    Effect.gen(function* () {
      const { ends, exit } = yield* refusedThen({ stopped: true });
      assert.deepEqual(ends, [{ state: "cancelled", stopReason: "cancelled" }]);
      assert.deepEqual(exit, Exit.succeed("stopped"));
    }),
  );

  it.effect("says nothing when its session is closed: the session's end does", () =>
    Effect.gen(function* () {
      const { ends, exit } = yield* refusedThen({ closed: true });
      assert.deepEqual(ends, []);
      assert.deepEqual(exit, Exit.succeed("stopped"));
    }),
  );

  it.effect("is failed when nobody touched it", () =>
    Effect.gen(function* () {
      const { ends, exit } = yield* refusedThen({});
      assert.equal(ends[0]?.errorMessage, "quota is over");
      assert.isTrue(Exit.isFailure(exit) && turnEndedInEvents(exit.cause));
    }),
  );
});

/** The mock ACP agent that answers every prompt with an error. */
const failingAgent = Effect.promise(async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "uno-failing-prompt-"));
  const command = path.join(directory, "agent");
  const agent = path.join(import.meta.dirname, "../../scripts/acp-mock-agent.ts");
  await writeFile(
    command,
    [
      "#!/bin/sh",
      `export PATH=${JSON.stringify(process.env.PATH ?? "")}`,
      "export T3_ACP_FAIL_PROMPT=1",
      `exec bun ${JSON.stringify(agent)} "$@"`,
      "",
    ].join("\n"),
    "utf8",
  );
  await chmod(command, 0o755);
  return { command, home: path.join(directory, "home") };
});

const adapters = {
  hermes: Effect.flatMap(failingAgent, ({ command, home }) =>
    makeHermesAdapter(Schema.decodeSync(HermesSettings)({ binaryPath: command }), {
      environment: { HERMES_HOME: home },
    }),
  ),
  cursor: Effect.flatMap(failingAgent, ({ command }) =>
    makeCursorAdapter(Schema.decodeSync(CursorSettings)({ binaryPath: command })),
  ),
};

describe("an agent that answers the message with an error", () => {
  for (const [name, make] of Object.entries(adapters)) {
    it.live(`${name}: the turn's end comes in its events, after its start`, () =>
      Effect.gen(function* () {
        const adapter = yield* make;
        const events: Array<ProviderRuntimeEvent> = [];
        const ended = yield* Deferred.make<void>();
        yield* adapter.streamEvents.pipe(
          Stream.runForEach((event) => {
            events.push(event);
            return event.type === "turn.completed"
              ? Deferred.succeed(ended, undefined)
              : Effect.void;
          }),
          Effect.forkScoped,
        );
        const threadId = ThreadId.make(`${name}-fails`);
        yield* adapter.startSession({
          threadId,
          provider: ProviderDriverKind.make(name),
          cwd: process.cwd(),
          runtimeMode: "full-access",
        });
        const exit = yield* Effect.exit(
          adapter.sendTurn({ threadId, input: "hello", attachments: [] }),
        );
        assert.isTrue(Exit.isFailure(exit) && turnEndedInEvents(exit.cause));
        yield* Deferred.await(ended).pipe(Effect.timeout("5 seconds"));

        const turn = events.filter(
          (event) => event.type === "turn.started" || event.type === "turn.completed",
        );
        assert.deepEqual(
          turn.map((event) => event.type),
          ["turn.started", "turn.completed"],
        );
        assert.strictEqual(turn[0]?.turnId, turn[1]?.turnId);
        const last = turn[1];
        if (last?.type !== "turn.completed") return;
        assert.strictEqual(last.payload.state, "failed");
        assert.strictEqual(last.payload.stopReason, FAILED_SEND_STOP_REASON);
        assert.match(last.payload.errorMessage ?? "", /Mock prompt failure/);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(
            ServerConfig.layerTest(process.cwd(), { prefix: "uno-failing-prompt-config-" }),
            ServerSettingsService.layerTest(),
          ).pipe(Layer.provideMerge(NodeServices.layer)),
        ),
      ),
    );
  }
});
