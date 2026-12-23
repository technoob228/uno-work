/**
 * One queue per chat for the work that starts, steers and stops its agent.
 *
 * The reactor had one queue for every chat on the machine: an agent that hung
 * at its start held them all, their Stop button too (stand `hang`, 12.2026).
 * Here a chat waits only for itself, and:
 *
 * - its items run one at a time, in the order they came;
 * - a Stop calls off what is before it: a start that runs is interrupted, the
 *   ones that wait never run. The Stop itself runs next and hears about it;
 * - an item that fails, even by an interrupt from inside, ends alone. It used
 *   to end the one loop, and with it every later message on the machine.
 */
import { Cause, Deferred, Effect, Exit, Fiber, Option, type Scope, TxRef } from "effect";

/** A start that doesn't let go of its cleanup must not hold the Stop either. */
const CANCEL_GRACE = "10 seconds";

export interface ChatLaneContext {
  /** Items this one called off before it ran: running and waiting. */
  readonly cancelled: number;
}

export interface ChatLanes<A> {
  readonly enqueue: (item: A) => Effect.Effect<void>;
  /** Resolves when no chat has anything queued or running. */
  readonly drain: Effect.Effect<void>;
}

export interface ChatLanesOptions<A, E, R> {
  readonly keyOf: (item: A) => string;
  readonly process: (item: A, context: ChatLaneContext) => Effect.Effect<void, E, R>;
  /** A Stop: calls off the `cancellable` items of its chat that came before it. */
  readonly cancels: (item: A) => boolean;
  readonly cancellable: (item: A) => boolean;
  /** The item was called off before it ran, so `process` never saw it. */
  readonly onDropped?: (item: A) => Effect.Effect<void, never, R>;
  /** `process` ended without handling its own failure. */
  readonly onFailure: (item: A, cause: Cause.Cause<E>) => Effect.Effect<void, never, R>;
}

interface Entry<A> {
  readonly item: A;
  readonly calledOff: Deferred.Deferred<void>;
  cancelled: number;
}

interface Lane<A> {
  readonly waiting: Array<Entry<A>>;
  running: Entry<A> | null;
}

export const makeChatLanes = <A, E, R>(
  options: ChatLanesOptions<A, E, R>,
): Effect.Effect<ChatLanes<A>, never, Scope.Scope | R> =>
  Effect.gen(function* () {
    const scope = yield* Effect.scope;
    const context = yield* Effect.context<R>();
    const lanes = new Map<string, Lane<A>>();
    const outstanding = yield* TxRef.make(0);
    const settle = (count: number) => TxRef.update(outstanding, (n) => n - count);

    const runOne = (entry: Entry<A>) =>
      Effect.gen(function* () {
        const work = yield* options
          .process(entry.item, { cancelled: entry.cancelled })
          .pipe(Effect.forkChild);
        const exit = yield* Fiber.await(work).pipe(
          Effect.map(Option.some),
          Effect.raceFirst(Effect.as(Deferred.await(entry.calledOff), Option.none())),
        );
        if (Option.isNone(exit)) {
          yield* Fiber.interrupt(work).pipe(Effect.timeoutOption(CANCEL_GRACE));
        } else if (Exit.isFailure(exit.value)) {
          // Never our own shutdown: that interrupts this fiber too.
          yield* options.onFailure(entry.item, exit.value.cause);
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("chat lane couldn't report a failed item", {
            cause: Cause.pretty(cause),
          }),
        ),
        Effect.ensuring(settle(1)),
      );

    const runLane = (key: string, lane: Lane<A>) =>
      Effect.gen(function* () {
        for (let entry = lane.waiting.shift(); entry !== undefined; entry = lane.waiting.shift()) {
          lane.running = entry;
          yield* runOne(entry);
          lane.running = null;
        }
        // No yield between the empty queue and this: nothing can slip in.
        lanes.delete(key);
      });

    /**
     * Queue bookkeeping in one step, with no yield inside: a lane that ends
     * between two of them would take the item with it. Returns what is left to do.
     */
    const place = (entry: Entry<A>) => {
      const key = options.keyOf(entry.item);
      const lane = lanes.get(key);
      if (lane === undefined) {
        const opened: Lane<A> = { waiting: [entry], running: null };
        lanes.set(key, opened);
        return { opened: { key, lane: opened }, dropped: [], interrupted: null };
      }
      let dropped: ReadonlyArray<Entry<A>> = [];
      let interrupted: Entry<A> | null = null;
      if (options.cancels(entry.item)) {
        dropped = lane.waiting.filter((waiting) => options.cancellable(waiting.item));
        const kept = lane.waiting.filter((waiting) => !options.cancellable(waiting.item));
        lane.waiting.splice(0, lane.waiting.length, ...kept);
        if (lane.running !== null && options.cancellable(lane.running.item)) {
          interrupted = lane.running;
        }
        entry.cancelled = dropped.length + (interrupted === null ? 0 : 1);
      }
      lane.waiting.push(entry);
      return { opened: null, dropped, interrupted };
    };

    const enqueue: ChatLanes<A>["enqueue"] = (item) =>
      Effect.gen(function* () {
        const calledOff = yield* Deferred.make<void>();
        yield* TxRef.update(outstanding, (n) => n + 1);
        const { opened, dropped, interrupted } = place({ item, calledOff, cancelled: 0 });
        if (opened !== null) {
          yield* runLane(opened.key, opened.lane).pipe(
            Effect.provideContext(context),
            Effect.interruptible,
            Effect.forkIn(scope),
          );
        }
        if (interrupted !== null) yield* Deferred.succeed(interrupted.calledOff, undefined);
        for (const { item: gone } of dropped) {
          yield* (options.onDropped?.(gone) ?? Effect.void).pipe(Effect.provideContext(context));
          yield* settle(1);
        }
      }).pipe(Effect.uninterruptible);

    const drain: ChatLanes<A>["drain"] = TxRef.get(outstanding).pipe(
      Effect.tap((n) => (n > 0 ? Effect.txRetry : Effect.void)),
      Effect.tx,
    );

    return { enqueue, drain } satisfies ChatLanes<A>;
  });
