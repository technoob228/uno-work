import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

/**
 * `turn_start_inbox`: messages the server took and has not finished with yet
 * (persistence/Services/TurnStartInbox.ts). Starts empty: what older versions
 * lost can't be told from what they delivered.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS turn_start_inbox (
      sequence INTEGER PRIMARY KEY,
      thread_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      accepted_at TEXT NOT NULL,
      turn_id TEXT,
      again INTEGER NOT NULL DEFAULT 0
    )
  `;
});
