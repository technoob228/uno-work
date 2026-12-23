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
import type { ProviderDriverKind, TurnCompletedPayload } from "@t3tools/contracts";
import { Cause, Context, Effect, Option, Schema } from "effect";

import type { AcpSessionRuntimeShape } from "./acp/AcpSessionRuntime.ts";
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

/**
 * {@link endStartedTurn} for an agent that speaks ACP. Two failures are not
 * what the prompt's own error says: the person had pressed Stop (the turn is
 * stopped, nothing broke), and the agent died (its end is what happened; the
 * prompt only knows that no answer came).
 */
export const endAcpTurn =
  <A>(turn: {
    readonly provider: ProviderDriverKind;
    readonly agentName: string;
    readonly acp: Pick<AcpSessionRuntimeShape, "awaitTermination">;
    /** We closed the session ourselves: the session's own end tells the rest. */
    readonly sessionClosed: () => boolean;
    readonly stoppedByPerson: () => boolean;
    readonly emitEnd: (payload: TurnCompletedPayload) => Effect.Effect<void>;
    /** What a stopped turn answers to whoever sent the message. */
    readonly stopped: () => A;
  }) =>
  <E, R>(prompt: Effect.Effect<A, E, R>): Effect.Effect<A, E | ProviderAdapterRequestError, R> =>
    prompt.pipe(
      Effect.catchCause((cause) =>
        Effect.gen(function* () {
          if (turn.sessionClosed()) return yield* Effect.failCause(cause);
          if (turn.stoppedByPerson()) {
            yield* turn.emitEnd({ state: "cancelled", stopReason: "cancelled" });
            return turn.stopped();
          }
          const death = yield* turn.acp.awaitTermination.pipe(Effect.timeoutOption("250 millis"));
          return yield* Option.match(death, {
            onNone: () => Effect.failCause(cause),
            onSome: (error) =>
              Effect.fail(
                new ProviderAdapterRequestError({
                  provider: turn.provider,
                  method: "session/prompt",
                  detail: `${turn.agentName} stopped: ${error.message}`,
                  cause: error,
                }),
              ),
          });
        }),
      ),
      endStartedTurn(turn.emitEnd),
    );

/** The chat learns of this failure from the turn's events: nothing to write past them. */
export const turnEndedInEvents = (cause: Cause.Cause<unknown>): boolean =>
  Option.isSome(Context.getOption(Cause.annotations(cause), TurnEndedInEvents));
