import {
  EventId,
  ProviderDriverKind,
  ThreadId,
  TurnId,
  type ProviderRuntimeEvent,
} from "@t3tools/contracts";
import { it } from "@effect/vitest";
import { Deferred, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { makeOpenTurns } from "./openTurns.ts";
import { makeTurnStops } from "./turnStops.ts";

const chat = ThreadId.make("chat");
const turnId = TurnId.make("turn");
const say = (type: "turn.started" | "turn.completed", id = turnId) =>
  ({
    eventId: EventId.make(`${type}:${id}`),
    provider: ProviderDriverKind.make("codex"),
    threadId: chat,
    createdAt: "2026-12-23T00:00:00.000Z",
    turnId: id,
    type,
    payload: type === "turn.completed" ? { state: "interrupted" } : {},
  }) as unknown as ProviderRuntimeEvent;

/** `obeys`: the agent ends its turn when asked to. */
const setup = (options: { readonly obeys: boolean; readonly graceMs?: number }) => {
  const openTurns = makeOpenTurns();
  const asked: string[] = [];
  const ended: string[] = [];
  const stops = makeTurnStops({
    openTurns,
    graceMs: options.graceMs ?? 1_000,
    interrupt: (_threadId, id) =>
      Effect.sync(() => {
        asked.push(id);
        if (options.obeys) openTurns.pass(say("turn.completed", id));
      }),
    end: (threadId) => Effect.sync(() => void ended.push(threadId)),
  });
  return { openTurns, stops, asked, ended };
};

describe("turnStops", () => {
  it.live("has nothing to do in a quiet chat", () =>
    Effect.gen(function* () {
      const { stops, ended } = setup({ obeys: false });
      expect(yield* stops.stop(chat)).toBe("idle");
      expect(ended).toEqual([]);
    }),
  );

  it.live("ends an agent that is still at it after the grace", () =>
    Effect.gen(function* () {
      const { openTurns, stops, ended } = setup({ obeys: false });
      openTurns.pass(say("turn.started"));
      expect(yield* stops.stop(chat)).toBe("ended");
      expect(ended).toEqual([chat]);
    }),
  );

  it.live("leaves an agent that obeyed alone", () =>
    Effect.gen(function* () {
      const { openTurns, stops, ended } = setup({ obeys: true });
      openTurns.pass(say("turn.started"));
      const watch = yield* Effect.forkChild(stops.stop(chat));
      yield* Effect.sleep("50 millis");
      openTurns.pass(say("turn.completed"));
      expect(yield* Fiber.join(watch)).toBe("stopped");
      expect(ended).toEqual([]);
    }),
  );

  it.live("stops the turn of a message that was on its way when Stop was pressed", () =>
    Effect.gen(function* () {
      const { openTurns, stops, asked, ended } = setup({ obeys: true });
      const taken = yield* Deferred.make<void>();
      const sending = yield* Effect.forkChild(
        stops.send(chat, () =>
          Deferred.await(taken).pipe(
            Effect.andThen(
              Effect.sync(() => {
                openTurns.pass(say("turn.started"));
                return { turnId };
              }),
            ),
          ),
        ),
      );
      yield* Effect.sleep("20 millis");
      const watch = yield* Effect.forkChild(stops.stop(chat));
      yield* Effect.sleep("20 millis");
      yield* Deferred.succeed(taken, undefined);
      yield* Fiber.join(sending);
      expect(yield* Fiber.join(watch)).toBe("stopped");
      expect(asked).toEqual([turnId]);
      expect(ended).toEqual([]);
    }),
  );

  it.live("does not touch the message sent after the Stop", () =>
    Effect.gen(function* () {
      const { openTurns, stops, asked, ended } = setup({ obeys: true });
      openTurns.pass(say("turn.started"));
      const watch = yield* Effect.forkChild(stops.stop(chat));
      yield* Effect.sleep("20 millis");
      openTurns.pass(say("turn.completed"));
      const next = TurnId.make("next");
      let stopped: (() => boolean) | undefined;
      yield* stops.send(chat, (isStopped) =>
        Effect.sync(() => {
          stopped = isStopped;
          openTurns.pass(say("turn.started", next));
          return { turnId: next };
        }),
      );
      expect(yield* Fiber.join(watch)).toBe("stopped");
      expect(stopped?.()).toBe(false);
      expect(openTurns.isOpen(chat, next)).toBe(true);
      expect(asked).toEqual([]);
      expect(ended).toEqual([]);
    }),
  );

  it.live("keeps the next message back until the agent that hangs is ended", () =>
    Effect.gen(function* () {
      const { openTurns, stops, ended } = setup({ obeys: false });
      openTurns.pass(say("turn.started"));
      const watch = yield* Effect.forkChild(stops.stop(chat));
      yield* Effect.sleep("20 millis");
      const seen: Array<{ readonly ended: number; readonly stopped: boolean }> = [];
      yield* stops.send(chat, (stopped) =>
        Effect.sync(() => {
          seen.push({ ended: ended.length, stopped: stopped() });
          return { turnId: TurnId.make("next") };
        }),
      );
      expect(yield* Fiber.join(watch)).toBe("ended");
      expect(seen).toEqual([{ ended: 1, stopped: false }]);
    }),
  );

  it.effect("ends an agent that has not taken the message sooner", () =>
    Effect.gen(function* () {
      const { stops, ended } = setup({ obeys: false, graceMs: 15_000 });
      yield* Effect.forkChild(stops.send(chat, () => Effect.never));
      yield* Effect.yieldNow;
      const watch = yield* Effect.forkChild(stops.stop(chat));
      yield* TestClock.adjust("4 seconds");
      expect(ended).toEqual([]);
      yield* TestClock.adjust("2 seconds");
      expect(yield* Fiber.join(watch)).toBe("ended");
      expect(ended).toEqual([chat]);
    }),
  );

  it.live("tells a message on its way that it was called off", () =>
    Effect.gen(function* () {
      const { stops } = setup({ obeys: true });
      const seen: boolean[] = [];
      yield* stops.send(chat, (stopped) =>
        Effect.sync(() => {
          seen.push(stopped());
          stops.callOff(chat);
          seen.push(stopped());
          return { turnId };
        }),
      );
      expect(seen).toEqual([false, true]);
    }),
  );
});
