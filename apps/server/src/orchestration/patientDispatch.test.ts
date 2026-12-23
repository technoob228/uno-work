import { CommandId, ThreadId, type OrchestrationCommand } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import { Effect, Fiber, Stream } from "effect";
import { TestClock } from "effect/testing";

import { toPersistenceSqlError } from "../persistence/Errors.ts";
import { cannotWriteNow } from "../persistence/whenWritable.ts";
import { OrchestrationCommandInvariantError } from "./Errors.ts";
import { patientEngine } from "./patientDispatch.ts";
import type { OrchestrationEngineShape } from "./Services/OrchestrationEngine.ts";

const command: OrchestrationCommand = {
  type: "thread.archive",
  commandId: CommandId.make("the-same-command"),
  threadId: ThreadId.make("thread-1"),
};

const sqlite = (message: string, errno: number) =>
  toPersistenceSqlError("test")(Object.assign(new Error(message), { errno }));

const engineThatFails = (
  failures: Array<ReturnType<typeof sqlite> | OrchestrationCommandInvariantError>,
) => {
  const asked: Array<string> = [];
  const engine: OrchestrationEngineShape = {
    readEvents: () => Stream.empty,
    streamDomainEvents: Stream.empty,
    dispatch: (sent) =>
      Effect.suspend(() => {
        asked.push(sent.commandId);
        const failure = failures.shift();
        return failure === undefined ? Effect.succeed({ sequence: 7 }) : Effect.fail(failure);
      }),
  };
  return { engine: patientEngine(engine), asked };
};

it.effect("sends the same command again until the database takes it", () =>
  Effect.gen(function* () {
    const { engine, asked } = engineThatFails([
      sqlite("database or disk is full", 13),
      sqlite("database is locked", 5),
      // SQLITE_IOERR_WRITE: an I/O error, with the kind of it in the high byte.
      sqlite("disk I/O error", 778),
    ]);
    const written = yield* engine.dispatch(command).pipe(Effect.forkChild);
    yield* TestClock.adjust("10 seconds");
    assert.deepEqual(yield* Fiber.join(written), { sequence: 7 });
    assert.deepEqual(asked, Array(4).fill("the-same-command"));
  }),
);

it.effect("a refusal is an answer: nothing is sent again", () =>
  Effect.gen(function* () {
    const refusal = new OrchestrationCommandInvariantError({
      commandType: "thread.archive",
      detail: "no such chat",
    });
    const { engine, asked } = engineThatFails([refusal]);
    assert.strictEqual(yield* engine.dispatch(command).pipe(Effect.flip), refusal);
    assert.strictEqual(asked.length, 1);
    assert.isFalse(cannotWriteNow(sqlite("UNIQUE constraint failed", 1555)));
  }),
);
