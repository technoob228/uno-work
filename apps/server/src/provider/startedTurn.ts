/**
 * A turn that began ends in its own events, a failed one too.
 *
 * The chat reads an agent's events in order, from a queue. An error of a turn
 * that had begun used to be written past that queue, by whoever sent the
 * message: the turn's start, still waiting there, came after it, and the chat
 * stayed "Working" for ever. The same way the late error of one message could
 * land on the next one, already running.
 *
 * So the adapter closes the turn itself ({@link endStartedTurn}), and the
 * error it passes on says so ({@link turnEndedInEvents}).
 *
 * @module startedTurn
 */
import type { TurnCompletedPayload } from "@t3tools/contracts";
import { Cause, Context, Effect, Option, Schema } from "effect";

import { ProviderAdapterRequestError } from "./Errors.ts";

/** Why the turn ended: the agent answered the message with an error, or not at all. */
export const FAILED_SEND_STOP_REASON = "send_failed";

class TurnEndedInEvents extends Context.Service<TurnEndedInEvents, true>()(
  "uno/provider/TurnEndedInEvents",
) {}

/** What the person reads about a failed send. */
export function providerFailureDetail(cause: Cause.Cause<unknown>): string {
  const error = cause.reasons.find(Cause.isFailReason)?.error;
  return Schema.is(ProviderAdapterRequestError)(error) ? error.detail : Cause.pretty(cause);
}

/** Wraps what an adapter does after it announced the turn's start. */
export const endStartedTurn =
  (emitEnd: (payload: TurnCompletedPayload) => Effect.Effect<void>) =>
  <A, E, R>(turn: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    turn.pipe(
      Effect.catchCause((cause) =>
        emitEnd({
          state: "failed",
          stopReason: FAILED_SEND_STOP_REASON,
          errorMessage: providerFailureDetail(cause),
        }).pipe(
          Effect.andThen(
            Effect.failCause(Cause.annotate(cause, Context.make(TurnEndedInEvents, true))),
          ),
        ),
      ),
    );

/** The chat learns of this failure from the turn's events: nothing to write past them. */
export const turnEndedInEvents = (cause: Cause.Cause<unknown>): boolean =>
  Option.isSome(Context.getOption(Cause.annotations(cause), TurnEndedInEvents));
