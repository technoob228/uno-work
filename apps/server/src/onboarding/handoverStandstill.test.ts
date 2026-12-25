import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { it } from "@effect/vitest";
import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { expect } from "vitest";

import { runMigrations } from "../persistence/Migrations.ts";
import * as NodeSqliteClient from "../persistence/NodeSqliteClient.ts";
import { collectHandoverInventory } from "./handoverInventory.ts";

const NOW_MS = Date.parse("2026-12-19T20:00:00.000Z");
const hoursAgo = (hours: number): string => new Date(NOW_MS - hours * 3_600_000).toISOString();

interface Chat {
  readonly startedBy?: string;
  readonly byPerson?: boolean;
  readonly status?: string;
  readonly lastError?: string;
  readonly turn?: string;
  readonly card?: string;
}

const openCard = (title: string) =>
  JSON.stringify({
    version: 1,
    since: hoursAgo(20),
    open: [
      {
        id: "card-1",
        kind: "card",
        title,
        createdAt: hoursAgo(12),
        answersYou: true,
        broughtByThreadId: null,
        messageId: null,
        activityId: "act-1",
        attachmentId: null,
        links: [],
      },
    ],
    replaced: [],
    trigger: { answersYou: true, byThreadId: null },
    dismissed: [],
    opened: [],
  });

/** One chat of the project as the daemon keeps it: its words, its session, its last turn. */
const chat = (
  id: string,
  messages: ReadonlyArray<readonly ["user" | "assistant", string]>,
  more: Chat = {},
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const at = hoursAgo(12);
    const turnId = more.turn === undefined ? null : `turn-${id}`;
    yield* sql`
      INSERT INTO projection_threads (
        thread_id, project_id, title, model_selection_json, runtime_mode, interaction_mode,
        latest_turn_id, created_at, updated_at, pending_for_you_json,
        pending_approval_count, pending_user_input_count, has_actionable_proposed_plan,
        started_by, latest_person_message_at
      ) VALUES (
        ${id}, 'proj-still', ${id}, '{"instanceId":"claudeAgent","model":"claude-sonnet-4-5"}', 'full-access', 'default',
        ${turnId}, ${hoursAgo(24)}, ${at}, ${more.card === undefined ? null : openCard(more.card)},
        0, 0, 0, ${more.startedBy ?? null}, ${more.byPerson === false ? null : at}
      )
    `;
    for (const [index, [role, text]] of messages.entries()) {
      const said = new Date(NOW_MS - 43_200_000 + index * 1000).toISOString();
      yield* sql`
        INSERT INTO projection_thread_messages (
          message_id, thread_id, role, text, is_streaming, created_at, updated_at
        ) VALUES (${`${id}-${index}`}, ${id}, ${role}, ${text}, 0, ${said}, ${said})
      `;
    }
    yield* sql`
      INSERT INTO projection_thread_sessions (
        thread_id, status, provider_name, runtime_mode, updated_at, last_error
      ) VALUES (
        ${id}, ${more.status ?? "ready"}, 'claudeAgent', 'full-access', ${at}, ${more.lastError ?? null}
      )
    `;
    if (turnId !== null) {
      yield* sql`
        INSERT INTO projection_turns (
          thread_id, turn_id, state, requested_at, started_at, completed_at, checkpoint_files_json
        ) VALUES (${id}, ${turnId}, ${more.turn!}, ${at}, ${at}, ${at}, '[]')
      `;
    }
  });

it.layer(NodeSqliteClient.layerMemory())(
  "what the inventory says of a chat that stands still",
  (it) => {
    it.effect("says why, and whose work it is", () =>
      Effect.gen(function* () {
        yield* runMigrations();
        const sql = yield* SqlClient.SqlClient;
        const home = yield* Effect.acquireRelease(
          Effect.promise(() => fsp.mkdtemp(path.join(os.tmpdir(), "standstill-"))),
          (dir) => Effect.promise(() => fsp.rm(dir, { recursive: true, force: true })),
        );
        yield* sql`
        INSERT INTO projection_projects (
          project_id, title, workspace_root, scripts_json, created_at, updated_at
        ) VALUES (
          'proj-still', 'Shop', ${path.join(home, "shop")}, '[]', ${hoursAgo(480)}, ${hoursAgo(480)}
        )
      `;

        // The question stands after more text than the excerpt keeps.
        yield* chat("asks", [
          ["user", "Prepare the letter"],
          ["assistant", `${"Done with the draft. ".repeat(60)}\n\nWhich address do we send from?`],
        ]);
        yield* chat("offers", [
          ["user", "Fix the icon"],
          ["assistant", "The icon is fixed. Want me to update the other sizes too?"],
        ]);
        // A card nobody answered is the question, whatever the answer ends with.
        yield* chat(
          "card",
          [
            ["user", "Put the page online"],
            ["assistant", "The page is ready. Want me to write the post too?"],
          ],
          { card: "Approve deploy?" },
        );
        yield* chat("limit", [
          ["user", "Sort the photos"],
          ["assistant", "You've hit your usage limit · resets 3pm"],
        ]);
        yield* chat("broken", [["user", "Build the page"]], {
          status: "error",
          lastError: "The connection was reset",
        });
        yield* chat("unanswered", [["user", "And the footer?"]]);
        yield* chat("stopped", [["user", "Never mind, stop"]], { turn: "interrupted" });
        yield* chat("done", [
          ["user", "Rename the file"],
          ["assistant", "Renamed."],
        ]);
        const checked = [
          ["user", "Check the prices"],
          ["assistant", "Checked."],
        ] as const;
        yield* chat("helper", checked, { startedBy: "agent", byPerson: false });
        yield* chat("helper-with-person", checked, { startedBy: "agent" });

        const result = yield* collectHandoverInventory({
          homeDir: home,
          manifestDir: path.join(home, ".uno", "apps"),
          env: {},
          nowMs: NOW_MS,
          skipAntigravitySqlite: true,
        });
        const said = Object.fromEntries(
          result.threads.map((thread) => [
            thread.thread_id,
            {
              ...(thread.stopped !== undefined ? { stopped: thread.stopped } : {}),
              ...(thread.asks !== undefined ? { asks: thread.asks } : {}),
              ...(thread.offer !== undefined ? { offer: thread.offer } : {}),
              ...(thread.by_agent !== undefined ? { by_agent: thread.by_agent } : {}),
            },
          ]),
        );
        expect(said).toEqual({
          asks: { asks: "Which address do we send from?" },
          offers: { asks: "Want me to update the other sizes too?", offer: true },
          card: { asks: "Approve deploy?" },
          limit: { stopped: "limit" },
          broken: { stopped: "error" },
          unanswered: { stopped: "unanswered" },
          stopped: {},
          done: {},
          helper: { by_agent: true },
          "helper-with-person": {},
        });
      }),
    );
  },
);
