/**
 * The messages this server took and has not finished with yet.
 *
 * A message is accepted (an event in the store) long before an agent has it:
 * it waits for its chat, for the project folder, for the agent to start. All
 * of that lives in memory, so a server that went down in between forgot the
 * message, and the chat stood quiet as if nothing had been asked (stand
 * `crash`, 12.2026).
 *
 * A row is written in the transaction that accepts the message and removed
 * when its outcome is known: its turn is on record, the chat shows why there
 * is none, or the person called it off. That the agent has it is not enough:
 * the turn it starts is recorded a moment later, on a busy computer seconds
 * later, and until then the chat looks idle. What is left at the next start is
 * what got lost (undeliveredMessages.ts).
 *
 * @module TurnStartInbox
 */
import { IsoDateTime, MessageId, NonNegativeInt, ThreadId, TurnId } from "@t3tools/contracts";
import { Context, Schema } from "effect";
import type { Effect } from "effect";

import type { ProjectionRepositoryError } from "../Errors.ts";

export const AcceptedTurnStart = Schema.Struct({
  /** Of the `thread.turn-start-requested` event: the request itself is there. */
  sequence: NonNegativeInt,
  threadId: ThreadId,
  messageId: MessageId,
  acceptedAt: IsoDateTime,
  /** The agent has it, as this turn; null: not yet. */
  turnId: Schema.NullOr(TurnId),
  /** Times a server that found it after a crash handed it over again. */
  again: NonNegativeInt,
});
export type AcceptedTurnStart = typeof AcceptedTurnStart.Type;

export interface TurnStartInboxShape {
  readonly accept: (
    row: Omit<AcceptedTurnStart, "turnId" | "again">,
  ) => Effect.Effect<void, ProjectionRepositoryError>;

  /** The agent took it as this turn (a running one, when it joined that). */
  readonly delivered: (input: {
    readonly sequence: number;
    readonly turnId: TurnId;
  }) => Effect.Effect<void, ProjectionRepositoryError>;

  /**
   * The messages of this chat whose turn is on record by now are safe. Every
   * such turn, not the active one only: an answer to a quick second message
   * may come while the first turn is the one the chat shows (Codex).
   */
  readonly settleRecorded: (input: {
    readonly threadId: ThreadId;
  }) => Effect.Effect<void, ProjectionRepositoryError>;

  /** After a crash it is handed over once more. */
  readonly handedAgain: (input: {
    readonly sequence: number;
  }) => Effect.Effect<void, ProjectionRepositoryError>;

  /** The outcome of this message is known. */
  readonly settle: (input: {
    readonly sequence: number;
  }) => Effect.Effect<void, ProjectionRepositoryError>;

  /** The person stopped the chat: whatever waited in it never runs. */
  readonly settleThread: (input: {
    readonly threadId: ThreadId;
  }) => Effect.Effect<void, ProjectionRepositoryError>;

  /** Oldest first. */
  readonly list: () => Effect.Effect<ReadonlyArray<AcceptedTurnStart>, ProjectionRepositoryError>;
}

export class TurnStartInbox extends Context.Service<TurnStartInbox, TurnStartInboxShape>()(
  "t3/persistence/Services/TurnStartInbox",
) {}
