/**
 * What became of each message the reactor handles, kept in the inbox
 * (persistence/Services/TurnStartInbox.ts) for a server that comes after this
 * one: still owed, taken by the agent as a turn, or settled.
 */
import type { OrchestrationEvent, TurnId } from "@t3tools/contracts";
import { Cause, Effect, Option, Schedule } from "effect";

import type { ProjectionRepositoryError } from "../persistence/Errors.ts";
import { TurnStartInbox } from "../persistence/Services/TurnStartInbox.ts";
import { whenWritable } from "../persistence/whenWritable.ts";

type TurnStart = Extract<OrchestrationEvent, { type: "thread.turn-start-requested" }>;

export const makeTurnStartLedger = Effect.gen(function* () {
  // Optional so reactor tests without it keep building; the runtime has it.
  const inbox = Option.getOrUndefined(yield* Effect.serviceOption(TurnStartInbox));
  /** Messages handed to an agent whose hand-over is not over yet, per chat, oldest first. */
  const sending = new Map<string, Array<{ readonly sequence: number; taken: boolean }>>();
  /** Turns of the last hand-overs that were answered, per chat: their announcement may come after. */
  const answered = new Map<string, ReadonlyArray<TurnId>>();

  const write = (threadId: string, effect: Effect.Effect<void, ProjectionRepositoryError>) =>
    whenWritable("what became of a message", effect).pipe(
      Effect.retry({ times: 4, schedule: Schedule.exponential("250 millis") }),
      Effect.catchCause((cause) =>
        Effect.logWarning("couldn't note what became of a message", {
          threadId,
          cause: Cause.pretty(cause),
        }),
      ),
    );

  /** The outcome is known without a turn: the chat says why, or nobody asks any more. */
  const settle = (event: TurnStart) =>
    inbox === undefined
      ? Effect.void
      : write(event.payload.threadId, inbox.settle({ sequence: event.sequence }));

  /** The agent has it, as this turn: settled once that turn is on record. */
  const delivered = (threadId: string, sequence: number, turnId: TurnId) =>
    inbox === undefined ? Effect.void : write(threadId, inbox.delivered({ sequence, turnId }));

  /**
   * A turn is announced. Some agents (ACP) answer a hand-over only when the
   * whole turn is over, so this is the first word that the agent has it: it is
   * the oldest message on its way there. A turn nobody asked for (background
   * work that wakes the agent) finds none, and one whose message is known by
   * now is not the next message's.
   */
  const turnStarted = (threadId: string, turnId: TurnId) =>
    Effect.suspend(() => {
      if (answered.get(threadId)?.includes(turnId)) return Effect.void;
      const message = sending.get(threadId)?.find((entry) => !entry.taken);
      if (message === undefined) return Effect.void;
      message.taken = true;
      return delivered(threadId, message.sequence, turnId);
    });

  /** Counts the hand-over of `event` until the returned function is called. */
  const beginSending = (event: TurnStart) => {
    const { threadId } = event.payload;
    const entry = { sequence: event.sequence, taken: false };
    const onTheWay = sending.get(threadId) ?? [];
    onTheWay.push(entry);
    sending.set(threadId, onTheWay);
    return () => {
      const left = (sending.get(threadId) ?? []).filter((other) => other !== entry);
      if (left.length > 0) sending.set(threadId, left);
      else sending.delete(threadId);
    };
  };

  return {
    settle,
    delivered: (event: TurnStart, turnId: TurnId) =>
      Effect.suspend(() => {
        const { threadId } = event.payload;
        answered.set(threadId, [...(answered.get(threadId) ?? []).slice(-3), turnId]);
        return delivered(threadId, event.sequence, turnId);
      }),
    turnStarted,
    beginSending,
    /** A hand-over to this chat's agent is not over: it may be working on it. */
    isSending: (threadId: string) => sending.has(threadId),
  };
});
