/**
 * Signals when orchestration reactors are subscribed and startup session
 * reconciliation has finished, so background loops (like connector reply
 * watchers) do not dispatch turns into an empty event bus on boot.
 *
 * @module orchestration/Services/ReactorReadiness
 */
import { Context, Deferred, Effect, Layer } from "effect";

export interface ReactorReadinessShape {
  readonly awaitReady: Effect.Effect<void>;
  readonly isReady: Effect.Effect<boolean>;
  readonly markReady: Effect.Effect<void>;
}

export class ReactorReadiness extends Context.Service<ReactorReadiness, ReactorReadinessShape>()(
  "t3/orchestration/Services/ReactorReadiness",
) {}

export const makeReactorReadiness = Effect.gen(function* () {
  const ready = yield* Deferred.make<void>();
  return {
    awaitReady: Deferred.await(ready),
    isReady: Deferred.isDone(ready),
    markReady: Effect.asVoid(Deferred.succeed(ready, undefined)),
  } satisfies ReactorReadinessShape;
});

export const ReactorReadinessLive = Layer.effect(ReactorReadiness, makeReactorReadiness);
