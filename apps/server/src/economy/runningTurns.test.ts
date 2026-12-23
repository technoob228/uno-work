import { assert, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { SqlitePersistenceMemory } from "../persistence/Layers/Sqlite.ts";
import { recordRuntimeEvent, resetSessionActivity } from "../provider/sessionActivity.ts";
import { PARKED_TURN_MS } from "./economyReport.ts";
import { workingThreadIds } from "./runningTurns.ts";

const layer = it.layer(Layer.mergeAll(SqlitePersistenceMemory));

layer("workingThreadIds", (it) => {
  it.effect("a turn parked on the person's answer for hours isn't working", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const at = "2026-01-01T00:00:00.000Z";
      const now = 1_000_000_000;
      resetSessionActivity();
      for (const [id, status] of [
        ["works", "running"],
        ["asked-just-now", "running"],
        ["parked", "running"],
        ["idle", "ready"],
      ] as const) {
        yield* sql`
          INSERT INTO projection_thread_sessions (thread_id, status, updated_at)
          VALUES (${id}, ${status}, ${at})
        `;
      }
      for (const id of ["asked-just-now", "parked"]) {
        yield* sql`
          INSERT INTO projection_pending_approvals (request_id, thread_id, status, created_at)
          VALUES (${`request-${id}`}, ${id}, 'pending', ${at})
        `;
      }
      const event = (threadId: string, at: number) =>
        recordRuntimeEvent({ threadId, type: "request.opened" }, at);
      event("works", now - 2 * PARKED_TURN_MS);
      event("asked-just-now", now - 60_000);
      event("parked", now - PARKED_TURN_MS);

      assert.deepEqual((yield* workingThreadIds(sql, now)).toSorted(), ["asked-just-now", "works"]);
      resetSessionActivity();
    }),
  );
});
