/**
 * Stop that stops. Asking the agent to interrupt is only the first half: a
 * message still on its way starts its turn after the Stop, and an agent that
 * hangs never answers it — the chat looked free, and the next message waited
 * behind the stuck turn for ever.
 *
 * So after every Stop somebody watches: what was sent before it is stopped as
 * soon as it starts, and an agent still at it after {@link STOP_GRACE_MS} is
 * ended. Its conversation is saved; the next message starts it again. That one
 * waits for the Stop to be over: given to an agent about to be ended, it went
 * down with it.
 *
 * @module turnStops
 */
import type { ThreadId, TurnId } from "@t3tools/contracts";
import { Deferred, Effect } from "effect";

import type { OpenTurns } from "./openTurns.ts";

/** An agent that obeys needs a moment to end its tools; a hung one needs for ever. */
export const STOP_GRACE_MS = 15_000;
/** An agent that has not even taken the message has nothing to end. */
export const STOP_BEFORE_START_GRACE_MS = 5_000;
const POLL_MS = 100;

interface Send {
  turnId: TurnId | undefined;
  over: boolean;
}

/** `idle`: nothing ran; `stopped`: the agent obeyed; `ended`: it had to be ended. */
export type StopOutcome = "idle" | "stopped" | "ended";

export interface TurnStops {
  /**
   * Runs one hand-over of a message, after the Stop before it is over.
   * `stopped` tells whether the person pressed Stop since: the message must
   * not go any further then.
   */
  readonly send: <A extends { readonly turnId: TurnId }, E, R>(
    threadId: ThreadId,
    run: (stopped: () => boolean) => Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>;
  /**
   * Notes a Stop: from this moment on earlier messages are called off. Returns
   * the watch, to run beside the interrupt: it says how the Stop went.
   */
  readonly stop: (threadId: ThreadId) => Effect.Effect<StopOutcome>;
  /** Only the first half of a Stop: the session is being ended anyway. */
  readonly callOff: (threadId: ThreadId) => void;
}

export const makeTurnStops = (input: {
  readonly openTurns: OpenTurns;
  readonly interrupt: (threadId: ThreadId, turnId: TurnId) => Effect.Effect<void>;
  /** Ends the agent of the chat, whatever it is doing. */
  readonly end: (threadId: ThreadId) => Effect.Effect<void>;
  readonly graceMs?: number;
}): TurnStops => {
  const { openTurns } = input;
  const stops = new Map<string, number>();
  const sends = new Map<string, Set<Send>>();
  /** Stops still being watched: the latest one of each chat. */
  const settling = new Map<string, Deferred.Deferred<void>>();
  const stopsOf = (threadId: string) => stops.get(threadId) ?? 0;

  const send: TurnStops["send"] = (threadId, run) =>
    Effect.suspend(() => {
      const before = stopsOf(threadId);
      const entry: Send = { turnId: undefined, over: false };
      const pending = sends.get(threadId) ?? new Set<Send>();
      pending.add(entry);
      sends.set(threadId, pending);
      const stopping = settling.get(threadId);
      const handOver = run(() => stopsOf(threadId) !== before);
      return (
        stopping === undefined ? handOver : Effect.andThen(Deferred.await(stopping), handOver)
      ).pipe(
        Effect.tap((turn) => Effect.sync(() => void (entry.turnId = turn.turnId))),
        Effect.ensuring(
          Effect.sync(() => {
            entry.over = true;
            pending.delete(entry);
            if (pending.size === 0 && sends.get(threadId) === pending) sends.delete(threadId);
          }),
        ),
      );
    });

  const callOff: TurnStops["callOff"] = (threadId) => {
    stops.set(threadId, stopsOf(threadId) + 1);
  };

  const stop: TurnStops["stop"] = (threadId) => {
    callOff(threadId);
    const early = [...(sends.get(threadId) ?? [])];
    const asked = new Set<TurnId>(openTurns.of(threadId));
    const isRunning = () =>
      early.some((entry) => !entry.over) ||
      [...asked].some((turnId) => openTurns.isOpen(threadId, turnId));
    if (!isRunning()) return Effect.succeed("idle");

    /** Turns of messages sent before the Stop that the interrupt has missed. */
    const missed = () => {
      const turns = early.flatMap((entry) => (entry.turnId === undefined ? [] : [entry.turnId]));
      const stillSending = early.some((entry) => !entry.over);
      const onlyEarlyOnes = [...(sends.get(threadId) ?? [])].every((entry) =>
        early.includes(entry),
      );
      if (stillSending && onlyEarlyOnes) turns.push(...openTurns.of(threadId));
      return new Set(
        turns.filter((turnId) => !asked.has(turnId) && openTurns.isOpen(threadId, turnId)),
      );
    };

    const graceMs = input.graceMs ?? STOP_GRACE_MS;
    const over = Deferred.makeUnsafe<void>();
    settling.set(threadId, over);

    return Effect.gen(function* () {
      let seen = new Set<TurnId>();
      let quiet = 0;
      let left = asked.size > 0 ? graceMs : Math.min(graceMs, STOP_BEFORE_START_GRACE_MS);
      for (; left > 0; left -= POLL_MS) {
        yield* Effect.sleep(POLL_MS);
        const late = missed();
        for (const turnId of late) {
          // Twice in a row: the end of a turn may be a moment behind it.
          if (!seen.has(turnId)) continue;
          asked.add(turnId);
          left = graceMs;
          yield* input.interrupt(threadId, turnId);
        }
        seen = late;
        quiet = late.size === 0 && !isRunning() ? quiet + 1 : 0;
        if (quiet > 1) return "stopped" as const;
      }
      if (!isRunning()) return "stopped" as const;
      yield* Effect.logWarning("the agent did not stop when asked; ending it").pipe(
        Effect.annotateLogs({ threadId }),
      );
      yield* input.end(threadId);
      return "ended" as const;
    }).pipe(
      Effect.ensuring(
        Effect.suspend(() => {
          if (settling.get(threadId) === over) settling.delete(threadId);
          return Deferred.succeed(over, undefined);
        }),
      ),
    );
  };

  return { send, stop, callOff };
};
