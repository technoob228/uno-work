import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

/**
 * `unsent_messages`: what a chat's agent has not got yet
 * (orchestration/unsentMessages.ts). Empty at first: messages from before this
 * table are not sent again.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS unsent_messages (
      message_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      sequence INTEGER NOT NULL,
      state TEXT NOT NULL,
      resends INTEGER NOT NULL
    )
  `;
});
