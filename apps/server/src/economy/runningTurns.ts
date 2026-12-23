/**
 * The chats whose turn is running and really works: a turn parked for hours
 * on the person's answer ({@link isParkedTurn}) is not one of them.
 */
import { Effect } from "effect";
import type * as SqlClient from "effect/unstable/sql/SqlClient";

import { getSessionActivity } from "../provider/sessionActivity.ts";
import { isParkedTurn } from "./economyReport.ts";

export const workingThreadIds = (sql: SqlClient.SqlClient, nowMs: number = Date.now()) =>
  sql<{ readonly thread_id: string; readonly waits: number }>`
    SELECT s.thread_id,
      (
        EXISTS (
          SELECT 1 FROM projection_pending_approvals p
          WHERE p.thread_id = s.thread_id AND p.status = 'pending'
        )
        OR EXISTS (
          SELECT 1 FROM projection_threads t
          WHERE t.thread_id = s.thread_id AND t.pending_user_input_count > 0
        )
      ) AS waits
    FROM projection_thread_sessions s
    WHERE s.status = 'running'
  `.pipe(
    Effect.map((rows) =>
      rows
        .filter(
          (row) =>
            !isParkedTurn(
              {
                waitsForPerson: Number(row.waits) === 1,
                ...getSessionActivity(row.thread_id, nowMs),
              },
              nowMs,
            ),
        )
        .map((row) => row.thread_id),
    ),
  );
