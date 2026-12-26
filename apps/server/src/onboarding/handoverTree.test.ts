import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { it } from "@effect/vitest";
import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { expect } from "vitest";

import { runMigrations } from "../persistence/Migrations.ts";
import * as NodeSqliteClient from "../persistence/NodeSqliteClient.ts";
import {
  recordIncomingRemoteChat,
  recordOutgoingRemoteChat,
} from "../remoteComputers/remoteChatStore.ts";
import { collectHandoverInventory } from "./handoverInventory.ts";

const NOW_MS = Date.parse("2026-12-26T09:00:00.000Z");
const daysAgo = (days: number): string => new Date(NOW_MS - days * 86_400_000).toISOString();

const chat = (
  id: string,
  more: {
    readonly days?: number;
    readonly status?: string;
    readonly by?: string;
    readonly kind?: string;
    readonly behind?: number;
    readonly byPerson?: boolean;
    readonly archived?: boolean;
  } = {},
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const at = daysAgo(more.days ?? 0.1);
    yield* sql`
      INSERT INTO projection_threads (
        thread_id, project_id, title, model_selection_json, runtime_mode, interaction_mode,
        created_at, updated_at, archived_at, pending_approval_count, pending_user_input_count,
        has_actionable_proposed_plan, started_by, spawned_by_thread_id, spawn_kind,
        background_work_json, latest_person_message_at
      ) VALUES (
        ${id}, 'proj', ${id}, '{"instanceId":"claudeAgent","model":"claude-sonnet-4-5"}', 'full-access', 'default',
        ${at}, ${at}, ${more.archived ? at : null}, 0, 0, 0,
        ${more.by ? "agent" : null}, ${more.by ?? null}, ${more.kind ?? null},
        ${more.behind === undefined ? null : JSON.stringify({ count: more.behind, since: at })},
        ${more.by && !more.byPerson ? null : at}
      )
    `;
    yield* sql`
      INSERT INTO projection_thread_messages (
        message_id, thread_id, role, text, is_streaming, created_at, updated_at
      ) VALUES (${`${id}-0`}, ${id}, 'assistant', 'Done.', 0, ${at}, ${at})
    `;
    yield* sql`
      INSERT INTO projection_thread_sessions (
        thread_id, status, provider_name, runtime_mode, updated_at, last_error
      ) VALUES (${id}, ${more.status ?? "ready"}, 'claudeAgent', 'full-access', ${at}, null)
    `;
  });

it.layer(NodeSqliteClient.layerMemory())("who started a chat, in the inventory", (it) => {
  it.effect(
    "names the parent, here or on another computer, and keeps the one whose agents work",
    () =>
      Effect.gen(function* () {
        yield* runMigrations();
        const sql = yield* SqlClient.SqlClient;
        const home = yield* Effect.acquireRelease(
          Effect.promise(() => fsp.mkdtemp(path.join(os.tmpdir(), "tree-"))),
          (dir) => Effect.promise(() => fsp.rm(dir, { recursive: true, force: true })),
        );
        yield* sql`
        INSERT INTO projection_projects (
          project_id, title, workspace_root, scripts_json, created_at, updated_at
        ) VALUES ('proj', 'Shop', ${path.join(home, "shop")}, '[]', ${daysAgo(20)}, ${daysAgo(20)})
      `;
        // Silent for a month, its agents' agent works now.
        yield* chat("root", { days: 30 });
        yield* chat("middle", { days: 30, by: "root" });
        yield* chat("leaf", { by: "middle", status: "running" });
        yield* chat("lookup", { by: "root", kind: "subagent", byPerson: true });
        yield* chat("forgotten", { days: 30 });
        // Its helper on another computer was running when last seen.
        yield* chat("sent-away", { days: 30 });
        yield* chat("behind", { behind: 2 });
        yield* chat("behind-gone", { behind: 2, status: "stopped" });
        yield* chat("from-afar");
        yield* chat("put-off", { archived: true });
        yield* chat("orphan", { by: "put-off", status: "running" });
        const ledger = { assistantName: "Chat", assistantProjectId: null, startedAt: daysAgo(1) };
        yield* Effect.promise(async () => {
          await recordIncomingRemoteChat(home, {
            ...ledger,
            threadId: "from-afar",
            fromComputerName: "Laptop",
            fromBoxId: null,
            fromThreadId: "over-there",
          });
          await recordOutgoingRemoteChat(home, {
            threadId: "elsewhere",
            boxId: 7,
            computerName: "Cloud",
            title: "Elsewhere",
            assistantProjectId: "",
            conversationThreadId: "sent-away",
            startedAt: daysAgo(1),
            state: "running",
            lastMessage: null,
            checkedAt: null,
          });
        });

        const read = (stateDir?: string) =>
          collectHandoverInventory({
            nowMs: NOW_MS,
            homeDir: home,
            manifestDir: path.join(home, "none"),
            env: {},
            ...(stateDir ? { stateDir } : {}),
          });
        const inventory = yield* read(home);
        expect(inventory.tells_tree).toBe(true);
        const said = Object.fromEntries(
          inventory.threads.map((one) => [
            one.thread_id,
            [one.parent, one.helper, one.works_behind, one.by_agent],
          ]),
        );
        const none = undefined;
        expect(said).toEqual({
          root: [none, none, none, none],
          middle: [{ thread_id: "root" }, none, none, true],
          leaf: [{ thread_id: "middle" }, none, none, true],
          lookup: [{ thread_id: "root" }, true, none, none],
          "sent-away": [none, none, none, none],
          behind: [none, none, true, none],
          "behind-gone": [none, none, none, none],
          "from-afar": [{ thread_id: "over-there", computer_name: "Laptop" }, none, none, none],
          orphan: [{ thread_id: "put-off" }, none, none, true],
        });
        // Without the ledger the rest is told all the same.
        const alone = yield* read();
        expect(alone.threads.map((one) => one.thread_id)).not.toContain("sent-away");
        expect(alone.threads.find((one) => one.thread_id === "from-afar")?.parent).toBeUndefined();
      }),
  );
});
