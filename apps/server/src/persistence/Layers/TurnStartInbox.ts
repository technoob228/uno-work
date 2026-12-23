import { NonNegativeInt, ThreadId, TurnId } from "@t3tools/contracts";
import { Effect, Layer, Schema, Struct } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as SqlSchema from "effect/unstable/sql/SqlSchema";

import { toPersistenceSqlError } from "../Errors.ts";
import {
  AcceptedTurnStart,
  TurnStartInbox,
  type TurnStartInboxShape,
} from "../Services/TurnStartInbox.ts";

const makeTurnStartInbox = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const insertRow = SqlSchema.void({
    Request: AcceptedTurnStart.mapFields(Struct.omit(["turnId", "again"])),
    execute: (row) => sql`
      INSERT INTO turn_start_inbox (sequence, thread_id, message_id, accepted_at)
      VALUES (${row.sequence}, ${row.threadId}, ${row.messageId}, ${row.acceptedAt})
      ON CONFLICT (sequence) DO NOTHING
    `,
  });

  const setTurn = SqlSchema.void({
    Request: Schema.Struct({ sequence: NonNegativeInt, turnId: TurnId }),
    execute: ({ sequence, turnId }) => sql`
      UPDATE turn_start_inbox SET turn_id = ${turnId} WHERE sequence = ${sequence}
    `,
  });

  // The turn may be on record before the agent's answer to the hand-over is back.
  const deleteIfRecorded = SqlSchema.void({
    Request: Schema.Struct({ sequence: NonNegativeInt }),
    execute: ({ sequence }) => sql`
      DELETE FROM turn_start_inbox
      WHERE sequence = ${sequence}
        AND EXISTS (
          SELECT 1 FROM projection_turns
          WHERE projection_turns.thread_id = turn_start_inbox.thread_id
            AND projection_turns.turn_id = turn_start_inbox.turn_id
        )
    `,
  });

  const deleteRecordedRows = SqlSchema.void({
    Request: Schema.Struct({ threadId: ThreadId }),
    execute: ({ threadId }) => sql`
      DELETE FROM turn_start_inbox
      WHERE thread_id = ${threadId}
        AND turn_id IN (
          SELECT projection_turns.turn_id FROM projection_turns
          WHERE projection_turns.thread_id = ${threadId}
            AND projection_turns.turn_id = turn_start_inbox.turn_id
        )
    `,
  });

  const countAgain = SqlSchema.void({
    Request: Schema.Struct({ sequence: NonNegativeInt }),
    execute: ({ sequence }) => sql`
      UPDATE turn_start_inbox SET again = again + 1 WHERE sequence = ${sequence}
    `,
  });

  const deleteRow = SqlSchema.void({
    Request: Schema.Struct({ sequence: NonNegativeInt }),
    execute: ({ sequence }) => sql`DELETE FROM turn_start_inbox WHERE sequence = ${sequence}`,
  });

  const deleteThreadRows = SqlSchema.void({
    Request: Schema.Struct({ threadId: ThreadId }),
    execute: ({ threadId }) => sql`DELETE FROM turn_start_inbox WHERE thread_id = ${threadId}`,
  });

  const listRows = SqlSchema.findAll({
    Request: Schema.Void,
    Result: AcceptedTurnStart,
    execute: () => sql`
      SELECT
        sequence,
        thread_id AS "threadId",
        message_id AS "messageId",
        accepted_at AS "acceptedAt",
        turn_id AS "turnId",
        again
      FROM turn_start_inbox
      ORDER BY sequence ASC
    `,
  });

  return {
    accept: (row) =>
      insertRow(row).pipe(Effect.mapError(toPersistenceSqlError("TurnStartInbox.accept:query"))),
    delivered: (input) =>
      setTurn(input).pipe(
        Effect.andThen(deleteIfRecorded(input)),
        Effect.mapError(toPersistenceSqlError("TurnStartInbox.delivered:query")),
      ),
    settleRecorded: (input) =>
      deleteRecordedRows(input).pipe(
        Effect.mapError(toPersistenceSqlError("TurnStartInbox.settleRecorded:query")),
      ),
    handedAgain: (input) =>
      countAgain(input).pipe(
        Effect.mapError(toPersistenceSqlError("TurnStartInbox.handedAgain:query")),
      ),
    settle: (input) =>
      deleteRow(input).pipe(Effect.mapError(toPersistenceSqlError("TurnStartInbox.settle:query"))),
    settleThread: (input) =>
      deleteThreadRows(input).pipe(
        Effect.mapError(toPersistenceSqlError("TurnStartInbox.settleThread:query")),
      ),
    list: () =>
      listRows(undefined).pipe(Effect.mapError(toPersistenceSqlError("TurnStartInbox.list:query"))),
  } satisfies TurnStartInboxShape;
});

export const TurnStartInboxLive = Layer.effect(TurnStartInbox, makeTurnStartInbox);
