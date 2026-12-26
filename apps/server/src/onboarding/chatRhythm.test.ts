import { it } from "@effect/vitest";
import type { Automation } from "@t3tools/contracts";
import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { expect } from "vitest";

import { runMigrations } from "../persistence/Migrations.ts";
import * as NodeSqliteClient from "../persistence/NodeSqliteClient.ts";
import { readChatRhythms } from "./chatRhythm.ts";

const NOW_MS = Date.parse("2026-12-26T09:00:00.000Z");
const hoursAgo = (hours: number): string => new Date(NOW_MS - hours * 3_600_000).toISOString();

/** A chat with a step at each of these hours before now. */
const chat = (
  id: string,
  hours: ReadonlyArray<number>,
  more: { readonly by?: "agent"; readonly component?: string } = {},
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const at = hoursAgo(Math.max(...hours));
    const origin = more.component ? { kind: "system", component: more.component } : undefined;
    yield* sql`
      INSERT INTO projection_threads (
        thread_id, project_id, title, model_selection_json, runtime_mode, interaction_mode,
        created_at, updated_at, pending_approval_count, pending_user_input_count,
        has_actionable_proposed_plan, latest_person_message_at
      ) VALUES (
        ${id}, 'proj', ${id}, '{}', 'full-access', 'default', ${at}, ${at}, 0, 0, 0,
        ${more.by ? null : at}
      )
    `;
    yield* sql`
      INSERT INTO orchestration_events (
        event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at,
        actor_kind, payload_json, metadata_json
      ) VALUES (
        ${`${id}-created`}, 'thread', ${id}, 1, 'thread.created', ${at}, 'client', '{}',
        ${JSON.stringify(origin ? { origin } : {})}
      )
    `;
    for (const [index, hour] of hours.entries()) {
      yield* sql`
        INSERT INTO projection_turns (thread_id, turn_id, state, requested_at, checkpoint_files_json)
        VALUES (${id}, ${`${id}-${index}`}, 'completed', ${hoursAgo(hour)}, '[]')
      `;
    }
  });

const steps = (count: number, everyHours: number, lastHoursAgo = 1) =>
  Array.from({ length: count }, (_, index) => lastHoursAgo + index * everyHours);

const writesInto = (id: string, enabled: boolean) =>
  ({ id: 1, enabled, executor: { kind: "chat", threadId: id } }) as unknown as Automation;

it.layer(NodeSqliteClient.layerMemory())("how a chat works over days", (it) => {
  it.effect("in passes, by a schedule, or never more than a step or two", () =>
    Effect.gen(function* () {
      yield* runMigrations();
      yield* chat("lead", steps(10, 5));
      yield* chat("began today", steps(12, 0.3));
      yield* chat("one evening", steps(30, 0.1, 7));
      yield* chat("one hour", steps(30, 0.02));
      yield* chat("a few", steps(9, 5));
      yield* chat("over", steps(12, 2, 49));
      yield* chat("weekly", [24 * 6]);
      yield* chat("weekly, off", [24 * 6]);
      yield* chat("hi", [58]);
      yield* chat("just begun", [2]);
      yield* chat("by an agent", [2, 3], { by: "agent" });
      yield* chat("by a schedule", [2], { component: "automations" });
      yield* chat("from the other computer", [2], { component: "remote-chat" });

      const rhythms = yield* readChatRhythms(
        [writesInto("weekly", true), writesInto("weekly, off", false)],
        NOW_MS,
      );
      expect(Object.fromEntries(rhythms)).toEqual({
        lead: { passes: true },
        "began today": { passes: true },
        "one evening": {},
        "one hour": {},
        "a few": {},
        over: {},
        weekly: { passes: true },
        "weekly, off": { barely: "theirs" },
        hi: { barely: "theirs" },
        "just begun": {},
        "by an agent": { barely: "others" },
        "by a schedule": { barely: "others" },
        "from the other computer": {},
      });
    }),
  );

  it.effect("not known, when the store can't be read: nobody is taken for anything", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`DROP TABLE projection_turns`;
      expect((yield* readChatRhythms([], NOW_MS)).size).toBe(0);
    }),
  );
});
