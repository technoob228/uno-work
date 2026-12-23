import { assert, it } from "@effect/vitest";
import { type OrchestrationEvent, TurnId } from "@t3tools/contracts";
import { Effect } from "effect";

import { TurnStartInbox } from "../persistence/Services/TurnStartInbox.ts";
import { makeTurnStartLedger } from "./turnStartLedger.ts";

const message = (sequence: number, threadId = "chat") =>
  ({ type: "thread.turn-start-requested", sequence, payload: { threadId } }) as unknown as Extract<
    OrchestrationEvent,
    { type: "thread.turn-start-requested" }
  >;

const withLedger = <A>(
  use: (
    ledger: Effect.Success<typeof makeTurnStartLedger>,
    noted: ReadonlyArray<string>,
  ) => Effect.Effect<A>,
) => {
  const noted: string[] = [];
  const note = (line: string) => Effect.sync(() => void noted.push(line));
  return makeTurnStartLedger.pipe(
    Effect.flatMap((ledger) => use(ledger, noted)),
    Effect.provideService(TurnStartInbox, {
      accept: () => Effect.void,
      delivered: ({ sequence, turnId }) => note(`${sequence} is ${turnId}`),
      settleRecorded: () => Effect.void,
      handedAgain: () => Effect.void,
      settle: ({ sequence }) => note(`${sequence} settled`),
      settleThread: () => Effect.void,
      list: () => Effect.succeed([]),
    }),
  );
};

it.effect("a turn is announced: the oldest message on its way there is delivered", () =>
  withLedger((ledger, noted) =>
    Effect.gen(function* () {
      // An agent that answers a hand-over when the turn is over; two wait.
      const first = ledger.beginSending(message(1));
      const second = ledger.beginSending(message(2));
      yield* ledger.turnStarted("chat", TurnId.make("a"));
      assert.deepStrictEqual(noted, ["1 is a"]);
      assert.isTrue(ledger.isSending("chat"));
      first();
      yield* ledger.turnStarted("chat", TurnId.make("b"));
      assert.deepStrictEqual(noted, ["1 is a", "2 is b"]);
      second();
      assert.isFalse(ledger.isSending("chat"));
    }),
  ),
);

it.effect("a turn nobody asked for is no message's turn", () =>
  withLedger((ledger, noted) =>
    Effect.gen(function* () {
      yield* ledger.turnStarted("chat", TurnId.make("woke up by itself"));
      const done = ledger.beginSending(message(1));
      yield* ledger.turnStarted("another chat", TurnId.make("theirs"));
      assert.deepStrictEqual(noted, []);
      yield* ledger.delivered(message(1), TurnId.make("a"));
      done();
      assert.deepStrictEqual(noted, ["1 is a"]);
    }),
  ),
);

it.effect("a turn announced late is not the next message's", () =>
  withLedger((ledger, noted) =>
    Effect.gen(function* () {
      // The agent's answer came first, the announcement of the same turn after it.
      const first = ledger.beginSending(message(1));
      yield* ledger.delivered(message(1), TurnId.make("a"));
      first();
      ledger.beginSending(message(2));
      yield* ledger.turnStarted("chat", TurnId.make("a"));
      assert.deepStrictEqual(noted, ["1 is a"]);
      yield* ledger.turnStarted("chat", TurnId.make("b"));
      assert.deepStrictEqual(noted, ["1 is a", "2 is b"]);
    }),
  ),
);
