import { it } from "@effect/vitest";
import { describe, expect } from "vitest";
import { Deferred, Effect, Exit, Scope } from "effect";

import { makeDrainableWorker } from "./DrainableWorker.ts";

describe("makeDrainableWorker", () => {
  it.live("waits for work enqueued during active processing before draining", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const processed: string[] = [];
        const firstStarted = yield* Deferred.make<void>();
        const releaseFirst = yield* Deferred.make<void>();
        const secondStarted = yield* Deferred.make<void>();
        const releaseSecond = yield* Deferred.make<void>();

        const worker = yield* makeDrainableWorker((item: string) =>
          Effect.gen(function* () {
            if (item === "first") {
              yield* Deferred.succeed(firstStarted, undefined).pipe(Effect.orDie);
              yield* Deferred.await(releaseFirst);
            }

            if (item === "second") {
              yield* Deferred.succeed(secondStarted, undefined).pipe(Effect.orDie);
              yield* Deferred.await(releaseSecond);
            }

            processed.push(item);
          }),
        );

        yield* worker.enqueue("first");
        yield* Deferred.await(firstStarted);

        const drained = yield* Deferred.make<void>();
        yield* Effect.forkChild(
          worker.drain.pipe(
            Effect.tap(() => Deferred.succeed(drained, undefined).pipe(Effect.orDie)),
          ),
        );

        yield* worker.enqueue("second");
        yield* Deferred.succeed(releaseFirst, undefined);
        yield* Deferred.await(secondStarted);

        expect(yield* Deferred.isDone(drained)).toBe(false);

        yield* Deferred.succeed(releaseSecond, undefined);
        yield* Deferred.await(drained);

        expect(processed).toEqual(["first", "second"]);
      }),
    ),
  );

  const broken: ReadonlyArray<readonly [string, Effect.Effect<void, string>]> = [
    ["fails", Effect.fail("no such chat")],
    ["dies", Effect.die(new Error("a bug"))],
    ["is interrupted from inside", Effect.interrupt],
  ];
  for (const [how, failure] of broken) {
    it.live(`goes on with the next item when one ${how}`, () =>
      Effect.scoped(
        Effect.gen(function* () {
          const processed: string[] = [];
          const worker = yield* makeDrainableWorker((item: string) =>
            item === "broken" ? failure : Effect.sync(() => void processed.push(item)),
          );
          yield* worker.enqueue("broken");
          yield* worker.enqueue("next");
          yield* worker.drain.pipe(Effect.timeout("2 seconds"));
          expect(processed).toEqual(["next"]);
        }),
      ),
    );
  }

  it.live("stops with its scope, also in the middle of an item", () =>
    Effect.gen(function* () {
      const processed: string[] = [];
      const started = yield* Deferred.make<void>();
      const scope = yield* Scope.make();
      const worker = yield* makeDrainableWorker((item: string) =>
        Deferred.succeed(started, undefined).pipe(
          Effect.andThen(Effect.sleep("30 millis")),
          Effect.andThen(Effect.sync(() => void processed.push(item))),
        ),
      ).pipe(Scope.provide(scope));
      yield* worker.enqueue("first");
      yield* worker.enqueue("second");
      yield* Deferred.await(started);
      yield* Scope.close(scope, Exit.void);
      yield* Effect.sleep("100 millis");
      expect(processed).toEqual([]);
    }),
  );
});
