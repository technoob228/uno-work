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
  const detail = Schema.is(ProviderAdapterRequestError)(error) ? error.detail.trim() : "";
  // Never empty: the chat can't keep an empty error, and the failure would pass in silence.
  return detail === "" ? Cause.pretty(cause) : detail;
}

const endedInEvents = <E>(cause: Cause.Cause<E>) =>
  Cause.annotate(cause, Context.make(TurnEndedInEvents, true));

/** What a message reads whose session made way for a new one (another access, another account). */
export const RESTARTED_MID_TURN = "The agent was restarted before it finished this message.";

/** Nothing broke, so the chat doesn't read "Failed"; but the message has no answer, and says so. */
export const endReplacedTurn = (
  provider: ProviderDriverKind,
  emitEnd: (payload: TurnCompletedPayload) => Effect.Effect<void>,
): Effect.Effect<never, ProviderAdapterRequestError> =>
  emitEnd({ state: "cancelled", stopReason: "cancelled" }).pipe(
    Effect.andThen(
      Effect.failCause(
        endedInEvents(
          Cause.fail(
            new ProviderAdapterRequestError({
              provider,
              method: "session/prompt",
              detail: RESTARTED_MID_TURN,
            }),
          ),
        ),
      ),
    ),
  );

/** Wraps what an adapter does after it announced the turn's start. */
export const endStartedTurn =
  (emitEnd: (payload: TurnCompletedPayload) => Effect.Effect<void>) =>
  <A, E, R>(turn: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    turn.pipe(
      Effect.catchCause((cause) =>
        turnEndedInEvents(cause)
          ? Effect.failCause(cause)
          : emitEnd({
              state: "failed",
              stopReason: FAILED_SEND_STOP_REASON,
              errorMessage: providerFailureDetail(cause),
            }).pipe(Effect.andThen(Effect.failCause(endedInEvents(cause)))),
      ),
    );

/**
 * How the agent died, if it did: the error of its last prompt and the news of
 * its end come apart by a moment.
 */
export const agentDeath = (acp: Pick<AcpSessionRuntimeShape, "awaitTermination">) =>
  acp.awaitTermination.pipe(Effect.timeoutOption("250 millis"));

/**
 * {@link endStartedTurn} for an agent that speaks ACP. Three failures are not
 * what the prompt's own error says: we closed the session (its end tells the
 * rest), the person had pressed Stop (the turn is stopped, nothing broke), and
 * the agent died (its end is what happened; the prompt only knows that no
 * answer came).
 */
export const endAcpTurn =
  <A>(turn: {
    readonly provider: ProviderDriverKind;
    readonly agentName: string;
    readonly acp: Pick<AcpSessionRuntimeShape, "awaitTermination">;
    /** By us: the chat was closed, or goes on in another session. */
    readonly sessionClosed: () => boolean;
    /** Closed for a new one in the middle of this turn. */
    readonly sessionReplaced: () => boolean;
    readonly stoppedByPerson: () => boolean;
    readonly emitEnd: (payload: TurnCompletedPayload) => Effect.Effect<void>;
    /** What a stopped turn answers to whoever sent the message. */
    readonly stopped: () => A;
  }) =>
  <E, R>(prompt: Effect.Effect<A, E, R>): Effect.Effect<A, E | ProviderAdapterRequestError, R> =>
    prompt.pipe(
      Effect.catchCause((cause) =>
        Effect.gen(function* () {
          const closed = () =>
            turn.sessionReplaced() && !turn.stoppedByPerson()
              ? endReplacedTurn(turn.provider, turn.emitEnd)
              : Effect.succeed(turn.stopped());
          if (turn.sessionClosed()) return yield* closed();
          const death = yield* agentDeath(turn.acp);
          // Asked after the wait: both can come in it.
          if (turn.sessionClosed()) return yield* closed();
          if (turn.stoppedByPerson()) {
            yield* turn.emitEnd({ state: "cancelled", stopReason: "cancelled" });
            return turn.stopped();
          }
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

/**
 * The session for a message that waited behind the turn its agent died in. The
 * agent never saw it, so the next one gets it, from the same place in the
 * chat: what waits behind it waits on. None when the person called the message
 * off while the next agent was on its way.
 */
export const sessionAfterDeath = <Ctx>(input: {
  readonly provider: ProviderDriverKind;
  /** Why the dead one takes no more messages. */
  readonly reason: string;
  readonly startNextSession: Effect.Effect<boolean, ProviderAdapterRequestError> | undefined;
  readonly liveSession: () => Ctx | undefined;
}): Effect.Effect<Ctx | undefined, ProviderAdapterRequestError> =>
  Effect.gen(function* () {
    const wanted = yield* input.startNextSession ?? Effect.succeed(true);
    if (!wanted) return undefined;
    const next = input.liveSession();
    if (next !== undefined) return next;
    return yield* new ProviderAdapterRequestError({
      provider: input.provider,
      method: "session/prompt",
      detail: input.reason,
    });
  });
