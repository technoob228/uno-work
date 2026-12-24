import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { it } from "@effect/vitest";
import type { Automation } from "@t3tools/contracts";
import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { afterEach, describe, expect, vi } from "vitest";

import { scanAllCliSessions } from "../myComputer/import/chatScan.ts";
import { runMigrations } from "../persistence/Migrations.ts";
import * as NodeSqliteClient from "../persistence/NodeSqliteClient.ts";
import {
  buildRedactedThreadExcerpt,
  collectHandoverInventory,
  MAX_ASSISTANT_INSTRUCTIONS_BYTES,
  MAX_ASSISTANT_NOTES_BYTES,
  MAX_AUTOMATION_PROMPT_BYTES,
  MAX_THREAD_EXCERPT_BYTES,
  normalizeInventoryRequest,
  readGitInfoReadOnly,
  utf8ByteLength,
} from "./handoverInventory.ts";
import {
  handleOnboardingInventoryPayload,
  handleOnboardingScanPayload,
  INVENTORY_HTTP_TIMEOUT_MS,
  ONBOARDING_INVENTORY_PATH,
  ONBOARDING_SCAN_PATH,
  onboardingRouteLayers,
  runHandoverInventoryWithTimeout,
} from "./http.ts";
import { createSecretRedactor } from "./secretRedactor.ts";

const NOW_ISO = "2026-12-19T20:00:00.000Z";
const NOW_MS = Date.parse(NOW_ISO);
const DAY_MS = 86_400_000;

const tempDirs: Array<string> = [];

afterEach(async () => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

const isoAgo = (days: number, extraSeconds = 0): string =>
  new Date(NOW_MS - days * DAY_MS - extraSeconds * 1000).toISOString();

const resetTables = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* runMigrations();
  yield* sql`DELETE FROM thread_goals`;
  yield* sql`DELETE FROM projection_thread_messages`;
  yield* sql`DELETE FROM projection_thread_activities`;
  yield* sql`DELETE FROM projection_thread_sessions`;
  yield* sql`DELETE FROM projection_turns`;
  yield* sql`DELETE FROM projection_threads`;
  yield* sql`DELETE FROM projection_projects`;
  yield* sql`DELETE FROM manager_assistant_connectors`;
  yield* sql`DELETE FROM manager_capability_tokens`;
});

const insertProject = (input: {
  readonly id: string;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly repositoryIdentityJson?: string | null;
  readonly repositoryCanonicalKey?: string | null;
  readonly createdAt?: string;
}) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const ts = input.createdAt ?? isoAgo(20);
    yield* sql`
      INSERT INTO projection_projects (
        project_id, title, workspace_root, repository_identity_json, repository_canonical_key,
        scripts_json, created_at, updated_at
      ) VALUES (
        ${input.id}, ${input.title}, ${input.workspaceRoot},
        ${input.repositoryIdentityJson ?? null}, ${input.repositoryCanonicalKey ?? null},
        '[]', ${ts}, ${ts}
      )
    `;
  });

const insertThread = (input: {
  readonly id: string;
  readonly projectId: string;
  readonly title: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archivedAt?: string | null;
  readonly pinnedAt?: string | null;
  readonly agentsClosedAt?: string | null;
  readonly pendingApprovalCount?: number;
  readonly pendingUserInputCount?: number;
  readonly hasActionableProposedPlan?: number;
  readonly pendingForYouJson?: string | null;
  readonly latestUserMessageAt?: string | null;
  readonly latestTurnId?: string | null;
  readonly handlerJson?: string | null;
  readonly sourceJson?: string | null;
  readonly pullRequestsJson?: string | null;
  readonly startedBy?: string | null;
  readonly latestPersonMessageAt?: string | null;
}) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO projection_threads (
        thread_id, project_id, title, model_selection_json, runtime_mode, interaction_mode,
        latest_turn_id, created_at, updated_at, archived_at, pinned_at, agents_closed_at,
        pull_requests_json, source_json, handler_json, pending_for_you_json,
        latest_user_message_at, pending_approval_count, pending_user_input_count,
        has_actionable_proposed_plan, started_by, latest_person_message_at
      ) VALUES (
        ${input.id},
        ${input.projectId},
        ${input.title},
        '{"instanceId":"claudeAgent","model":"claude-sonnet-4-5"}',
        'full-access',
        'default',
        ${input.latestTurnId ?? null},
        ${input.createdAt},
        ${input.updatedAt},
        ${input.archivedAt ?? null},
        ${input.pinnedAt ?? null},
        ${input.agentsClosedAt ?? null},
        ${input.pullRequestsJson ?? null},
        ${input.sourceJson ?? null},
        ${input.handlerJson ?? null},
        ${input.pendingForYouJson ?? null},
        ${input.latestUserMessageAt ?? null},
        ${input.pendingApprovalCount ?? 0},
        ${input.pendingUserInputCount ?? 0},
        ${input.hasActionableProposedPlan ?? 0},
        ${input.startedBy ?? null},
        ${input.latestPersonMessageAt ?? null}
      )
    `;
  });

const insertMessage = (input: {
  readonly id: string;
  readonly threadId: string;
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly createdAt: string;
}) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO projection_thread_messages (
        message_id, thread_id, role, text, is_streaming, created_at, updated_at
      ) VALUES (
        ${input.id}, ${input.threadId}, ${input.role}, ${input.text}, 0, ${input.createdAt}, ${input.createdAt}
      )
    `;
  });

const insertSession = (input: {
  readonly threadId: string;
  readonly status: string;
  readonly updatedAt: string;
  readonly activeTurnId?: string | null;
  readonly lastError?: string | null;
}) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO projection_thread_sessions (
        thread_id, status, provider_name, runtime_mode, active_turn_id, updated_at, last_error
      ) VALUES (
        ${input.threadId}, ${input.status}, 'claudeAgent', 'full-access', ${input.activeTurnId ?? null}, ${input.updatedAt}, ${input.lastError ?? null}
      )
    `;
  });

const insertTurn = (input: {
  readonly threadId: string;
  readonly turnId: string;
  readonly state: string;
  readonly requestedAt: string;
  readonly completedAt?: string | null;
}) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO projection_turns (
        thread_id, turn_id, state, requested_at, started_at, completed_at, checkpoint_files_json
      ) VALUES (
        ${input.threadId}, ${input.turnId}, ${input.state}, ${input.requestedAt}, ${input.requestedAt}, ${input.completedAt ?? null}, '[]'
      )
    `;
  });

const insertGoal = (input: {
  readonly goalId: string;
  readonly threadId: string;
  readonly goal: string;
  readonly status?: string;
}) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO thread_goals (
        goal_id, thread_id, goal, nonce, status, turns_used, max_turns, max_cost_usd,
        started_at, deadline_at, updated_at
      ) VALUES (
        ${input.goalId}, ${input.threadId}, ${input.goal}, 'abc123', ${input.status ?? "active"},
        1, 10, 5.0, ${isoAgo(1)}, ${isoAgo(-1)}, ${isoAgo(0)}
      )
    `;
  });

const openPendingForYouJson = () =>
  JSON.stringify({
    version: 1,
    since: isoAgo(5),
    open: [
      {
        id: "card-1",
        kind: "card",
        title: "Approve deploy?",
        createdAt: isoAgo(1),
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

const sqliteLayer = it.layer(NodeSqliteClient.layerMemory());

sqliteLayer("collectHandoverInventory (X1 read-only)", (it) => {
  it.effect(
    "5-chat scenario: projects, filtering, assistant, apps, automations, read-only guarantee",
    () =>
      Effect.gen(function* () {
        yield* resetTables;
        const sql = yield* SqlClient.SqlClient;

        const fakeHome = yield* Effect.promise(() => makeTempDir("x1-5chats-home-"));
        const stateDir = path.join(fakeHome, ".state");
        const appsDir = path.join(fakeHome, ".uno", "apps");
        const assistantDir = path.join(fakeHome, "UnoWork", "Assistants", "home");
        const projDir = path.join(fakeHome, "projects", "billing-api");

        yield* Effect.promise(async () => {
          await fsp.mkdir(path.join(projDir, ".git"), { recursive: true });
          await fsp.writeFile(
            path.join(projDir, ".git", "config"),
            '[remote "origin"]\n\turl = https://ghp_1234567890abcdefghijklmnopqrstuvwx@github.com/uno-hq/billing-api.git\n',
          );
          await fsp.writeFile(
            path.join(projDir, ".git", "HEAD"),
            "ref: refs/heads/feat/stripe-v2\n",
          );

          // Assistant 1.x files
          await fsp.mkdir(assistantDir, { recursive: true });
          await fsp.writeFile(
            path.join(assistantDir, "NOTES.md"),
            "- Always deploy on Tuesday\n- Never leak sk-ant-api03-supersecret1234567890abcdef\n",
          );
          await fsp.writeFile(path.join(assistantDir, "USER.md"), "Prefer Russian replies.\n");
          await fsp.writeFile(
            path.join(assistantDir, "MEMORY.md"),
            "- Decision: ship 2.0 behind a toggle\n",
          );

          // Registered machine apps (~/.uno/apps/*.json) + .env that must NEVER be read
          await fsp.mkdir(appsDir, { recursive: true });
          await fsp.writeFile(
            path.join(appsDir, "cafe-bot.json"),
            JSON.stringify({
              name: "Cafe Bot",
              type: "telegram-bot",
              runs: "always",
              tokenEnv: "CAFE_BOT_TOKEN",
              command: "python3 bot.py --secret SUPER_SECRET_CMD_ARG",
              cwd: "~/projects/cafe-bot",
            }),
          );
          await fsp.writeFile(
            path.join(appsDir, "dashboard.json"),
            JSON.stringify({ name: "Metrics UI", port: 4321, command: "node server.js" }),
          );
          await fsp.mkdir(path.join(fakeHome, "projects", "cafe-bot"), { recursive: true });
          await fsp.writeFile(
            path.join(fakeHome, "projects", "cafe-bot", ".env"),
            "CAFE_BOT_TOKEN=NEVER_EVER_READ_THIS_TOKEN\n",
          );
        });

        // Seed DB: 1 user project + 1 assistant project
        yield* insertProject({ id: "proj-billing", title: "Billing API", workspaceRoot: projDir });
        yield* insertProject({
          id: "assistant-home",
          title: "Uno",
          workspaceRoot: assistantDir,
        });

        // Connector row with a token in config_json — must ONLY expose telegram_connected=true
        yield* sql`
        INSERT INTO manager_assistant_connectors (project_id, kind, config_json, updated_at)
        VALUES ('assistant-home', 'telegram', '{"botToken":"999999999:AAH_NEVER_SELECT_THIS_CONNECTOR_TOKEN"}', ${isoAgo(2)})
      `;
        yield* sql`
        INSERT INTO manager_capability_tokens (
          token_id, token_hash, label, scopes_json, project_allowlist_json, created_at
        ) VALUES (
          'tok-1', 'hash-never-read', 'assistant:assistant-home', '["threads.read"]', '["proj-billing"]', ${isoAgo(5)}
        )
      `;

        // Thread 1: Running chat, 45 days old → active so NO age limit!
        yield* insertThread({
          id: "th-running-old",
          projectId: "proj-billing",
          title: "Long running migration",
          createdAt: isoAgo(50),
          updatedAt: isoAgo(45),
          latestTurnId: "turn-r1",
        });
        yield* insertSession({
          threadId: "th-running-old",
          status: "running",
          updatedAt: isoAgo(45),
          activeTurnId: "turn-r1",
        });
        yield* insertTurn({
          threadId: "th-running-old",
          turnId: "turn-r1",
          state: "running",
          requestedAt: isoAgo(45),
        });
        yield* insertMessage({
          id: "m-r1",
          threadId: "th-running-old",
          role: "user",
          text: "Migrate Stripe webhooks",
          createdAt: isoAgo(50),
        });

        // Thread 2: Waiting chat with goal, pending approval/input, pending_for_you, PR, handler, pinned
        yield* insertThread({
          id: "th-waiting",
          projectId: "proj-billing",
          title: "Payment webhook fix",
          createdAt: isoAgo(4),
          updatedAt: isoAgo(1),
          pinnedAt: isoAgo(2),
          pendingApprovalCount: 1,
          pendingUserInputCount: 2,
          hasActionableProposedPlan: 1,
          pendingForYouJson: openPendingForYouJson(),
          handlerJson: JSON.stringify({
            kind: "assistant",
            threadId: "assistant-chat-1",
            handedAt: isoAgo(1),
          }),
          sourceJson: JSON.stringify({
            kind: "computer",
            computerId: "mac-1",
            computerName: "Mac",
            tool: "claude",
            sessionId: "s-1",
            path: "/tmp/x.jsonl",
            cwd: projDir,
            lastActiveAt: isoAgo(1),
          }),
          pullRequestsJson: JSON.stringify([
            {
              provider: "github",
              repository: "uno-hq/billing-api",
              number: 42,
              url: "https://github.com/uno-hq/billing-api/pull/42",
              source: "created",
              linkedAt: isoAgo(1),
              snapshot: {
                title: "Fix webhook retry",
                state: "open",
                isDraft: false,
                headBranch: "feat/stripe-v2",
                baseBranch: "main",
                updatedAt: isoAgo(1),
                mergedAt: null,
                closedAt: null,
                checks: "passing",
                review: "pending",
                syncedAt: isoAgo(1),
              },
            },
          ]),
        });
        yield* insertGoal({
          goalId: "g-1",
          threadId: "th-waiting",
          goal: "Ship webhook retry fix safely",
        });
        yield* insertMessage({
          id: "m-w1",
          threadId: "th-waiting",
          role: "user",
          text: "Fix webhook retry logic",
          createdAt: isoAgo(4),
        });
        yield* insertMessage({
          id: "m-w2",
          threadId: "th-waiting",
          role: "assistant",
          text: "Ready to deploy, waiting for approval.",
          createdAt: isoAgo(1),
        });

        // Thread 3: Recent idle (5 days ago, 2 turns) with compaction activity
        yield* insertThread({
          id: "th-recent-idle",
          projectId: "proj-billing",
          title: "Invoice PDF layout",
          createdAt: isoAgo(6),
          updatedAt: isoAgo(5),
        });
        yield* insertMessage({
          id: "m-i1",
          threadId: "th-recent-idle",
          role: "user",
          text: "Update invoice logo",
          createdAt: isoAgo(6),
        });
        yield* insertMessage({
          id: "m-i2",
          threadId: "th-recent-idle",
          role: "assistant",
          text: "Logo updated",
          createdAt: isoAgo(5, 60),
        });
        yield* insertMessage({
          id: "m-i3",
          threadId: "th-recent-idle",
          role: "user",
          text: "Fix margins too",
          createdAt: isoAgo(5, 30),
        });
        yield* insertMessage({
          id: "m-i4",
          threadId: "th-recent-idle",
          role: "assistant",
          text: "Margins fixed",
          createdAt: isoAgo(5),
        });
        yield* sql`
        INSERT INTO projection_thread_activities (
          activity_id, thread_id, tone, kind, summary, payload_json, created_at
        ) VALUES (
          'act-compact', 'th-recent-idle', 'info', 'context-compaction', 'Context compacted', '{}', ${isoAgo(5)}
        )
      `;

        // Thread 4: Archived → skipped_archived
        yield* insertThread({
          id: "th-archived",
          projectId: "proj-billing",
          title: "Old archived work",
          createdAt: isoAgo(3),
          updatedAt: isoAgo(2),
          archivedAt: isoAgo(1),
        });
        yield* insertMessage({
          id: "m-a1",
          threadId: "th-archived",
          role: "user",
          text: "Archived task",
          createdAt: isoAgo(3),
        });

        // Thread 5: Empty draft → skipped_old_or_empty
        yield* insertThread({
          id: "th-empty",
          projectId: "proj-billing",
          title: "New chat",
          createdAt: isoAgo(1),
          updatedAt: isoAgo(1),
        });

        // Thread 6: One-turn lookup older than 3 days (non-pinned) → skipped_old_or_empty
        yield* insertThread({
          id: "th-one-turn-old",
          projectId: "proj-billing",
          title: "Quick regex question",
          createdAt: isoAgo(5),
          updatedAt: isoAgo(5),
        });
        yield* insertMessage({
          id: "m-o1",
          threadId: "th-one-turn-old",
          role: "user",
          text: "How to write a regex?",
          createdAt: isoAgo(5),
        });
        yield* insertMessage({
          id: "m-o2",
          threadId: "th-one-turn-old",
          role: "assistant",
          text: "Like this.",
          createdAt: isoAgo(5),
        });

        // Thread 7: Idle older than 14 days (multi-turn) → skipped_old_or_empty
        yield* insertThread({
          id: "th-idle-20d",
          projectId: "proj-billing",
          title: "Old finished feature",
          createdAt: isoAgo(22),
          updatedAt: isoAgo(20),
        });
        yield* insertMessage({
          id: "m-old1",
          threadId: "th-idle-20d",
          role: "user",
          text: "Step 1",
          createdAt: isoAgo(22),
        });
        yield* insertMessage({
          id: "m-old2",
          threadId: "th-idle-20d",
          role: "user",
          text: "Step 2",
          createdAt: isoAgo(20),
        });

        const mockAutomations: ReadonlyArray<Automation> = [
          {
            id: 7,
            assistant: "assistant-home",
            assistantName: "Uno",
            name: "Morning digest",
            instruction:
              "Summarize PRs using Bearer tok_secretvalue1234567890abcdef and post to Telegram.",
            trigger: {
              kind: "schedule",
              cron: "0 9 * * 1-5",
              label: "Weekdays at 09:00",
              timezone: "UTC",
            },
            enabled: true,
            status: "active",
            statusDetail: null,
            manageUrl: null,
            nextRunAt: null,
            lastRun: null,
            createdAt: isoAgo(10),
            updatedAt: isoAgo(1),
          } as unknown as Automation,
          {
            id: 8,
            assistant: "assistant-home",
            assistantName: "Uno",
            name: "Disabled job",
            instruction: "Should not be included",
            trigger: {
              kind: "schedule",
              cron: "0 0 * * *",
              label: "Daily at 00:00",
              timezone: "UTC",
            },
            enabled: false,
            status: "paused",
            statusDetail: null,
            manageUrl: null,
            nextRunAt: null,
            lastRun: null,
            createdAt: isoAgo(10),
            updatedAt: isoAgo(1),
          } as unknown as Automation,
        ];

        // Capture DB state before call to verify strictly read-only
        const beforeRows = yield* sql<{ readonly beforeChanges: number }>`
        SELECT total_changes() AS "beforeChanges"
      `;
        const beforeChanges = beforeRows[0]?.beforeChanges ?? 0;

        const result = yield* collectHandoverInventory({
          environmentId: "env-local-1",
          computerName: "Cloud 142",
          boxId: 142,
          platform: "linux",
          homeDir: fakeHome,
          stateDir,
          manifestDir: appsDir,
          env: {},
          nowMs: NOW_MS,
          listAutomations: () => Effect.succeed(mockAutomations),
          skipAntigravitySqlite: true,
        });

        const afterRows = yield* sql<{ readonly afterChanges: number }>`
        SELECT total_changes() AS "afterChanges"
      `;
        const afterChanges = afterRows[0]?.afterChanges ?? 0;
        expect(afterChanges).toBe(beforeChanges);

        // Schema & computer
        expect(result.schema_version).toBe(1);
        expect(result.collected_at).toBe(NOW_ISO);
        expect(result.computer).toMatchObject({
          environment_id: "env-local-1",
          computer_id: "computer:142",
          box_id: 142,
          name: "Cloud 142",
          platform: "linux",
          is_local_mac: false,
        });

        // Projects: only user project, git_remote sanitized, branch read-only
        expect(result.projects).toHaveLength(1);
        expect(result.projects[0]).toEqual({
          id: "proj-billing",
          name: "Billing API",
          path: projDir,
          git_remote: "github.com/uno-hq/billing-api",
          branch: "feat/stripe-v2",
          is_uno_project: true,
        });

        // Threads: prioritized active → waiting → recent idle
        expect(result.threads.map((t) => t.thread_id)).toEqual([
          "th-running-old",
          "th-waiting",
          "th-recent-idle",
        ]);

        const waiting = result.threads[1]!;
        expect(waiting.status).toBe("waiting");
        expect(waiting.pending_approval_count).toBe(1);
        expect(waiting.pending_user_input_count).toBe(2);
        expect(waiting.has_actionable_plan).toBe(true);
        expect(waiting.pending_for_you).toBe(true);
        expect(waiting.goal_text).toBe("Ship webhook retry fix safely");
        expect(waiting.pinned).toBe(true);
        expect(waiting.handler_kind).toBe("assistant");
        expect(waiting.handler_id).toBe("assistant-chat-1");
        expect(waiting.source).toBe("computer:claude");
        expect(waiting.pull_requests).toEqual([
          { number: 42, title: "Fix webhook retry", state: "open" },
        ]);
        expect(waiting.deep_included).toBe(true);
        expect(waiting.excerpt_bytes).toBeGreaterThan(0);
        expect(waiting.excerpt_bytes).toBeLessThanOrEqual(MAX_THREAD_EXCERPT_BYTES);

        const recentIdle = result.threads[2]!;
        expect(recentIdle.status).toBe("idle");
        expect(recentIdle.compacted).toBe(true);
        expect(recentIdle.turn_count).toBe(2);

        // Assistant Uno 1.x
        expect(result.assistant.present).toBe(true);
        expect(result.assistant.telegram_connected).toBe(true);
        expect(result.assistant.slack_connected).toBe(false);
        expect(result.assistant.notes_excerpt).toContain("Always deploy on Tuesday");
        expect(result.assistant.notes_excerpt).not.toContain("sk-ant-api03");
        expect(result.assistant.instructions_excerpt).toContain("Prefer Russian replies.");
        expect(result.assistant.facts).toContain("Decision: ship 2.0 behind a toggle");
        expect(result.assistant.linked_projects).toEqual(["Billing API"]);

        // Automations (only enabled)
        expect(result.automations).toHaveLength(1);
        expect(result.automations[0]!.id).toBe("7");
        expect(result.automations[0]!.prompt_excerpt).not.toContain("tok_secretvalue");
        expect(utf8ByteLength(result.automations[0]!.prompt_excerpt!)).toBeLessThanOrEqual(
          MAX_AUTOMATION_PROMPT_BYTES,
        );

        // Apps (only id, name, type, port, runs)
        expect(result.apps).toEqual([
          { id: "cafe-bot", name: "Cafe Bot", type: "telegram-bot", runs: "always" },
          { id: "dashboard", name: "Metrics UI", port: 4321 },
        ]);

        // CLI sessions empty when include_cli_history !== true
        expect(result.cli_sessions).toEqual([]);

        // Audit counters
        expect(result.audit).toMatchObject({
          total_threads: 7,
          active_or_waiting: 2,
          recent_idle: 1,
          deep_parsed: 3,
          titles_only: 0,
          skipped_archived: 1,
          skipped_agents_closed: 0,
          skipped_old_or_empty: 3,
          cli_sessions_count: 0,
        });
        expect(result.audit.secrets_redacted_count).toBeGreaterThanOrEqual(2);

        // No secrets leaked anywhere in JSON
        const serialized = JSON.stringify(result);
        expect(serialized).not.toContain("NEVER_SELECT_THIS_CONNECTOR_TOKEN");
        expect(serialized).not.toContain("NEVER_EVER_READ_THIS_TOKEN");
        expect(serialized).not.toContain("SUPER_SECRET_CMD_ARG");
        expect(serialized).not.toContain("ghp_1234567890");
      }),
  );

  it.effect(
    "300-chat scenario: honors max_deep_chats=150, prioritizes active/waiting/recent, runs in <= 3s",
    () =>
      Effect.gen(function* () {
        yield* resetTables;
        const fakeHome = yield* Effect.promise(() => makeTempDir("x1-300chats-home-"));
        yield* insertProject({
          id: "proj-main",
          title: "Main Mono",
          workspaceRoot: path.join(fakeHome, "mono"),
        });

        // 15 active (running or active goal, even 40 days old)
        for (let i = 0; i < 15; i += 1) {
          const id = `active-${String(i).padStart(3, "0")}`;
          const ts = isoAgo(30 + i);
          yield* insertThread({
            id,
            projectId: "proj-main",
            title: `Active ${i}`,
            createdAt: ts,
            updatedAt: ts,
          });
          if (i < 8) {
            yield* insertSession({
              threadId: id,
              status: "running",
              updatedAt: ts,
              activeTurnId: `t-${i}`,
            });
          } else {
            yield* insertGoal({
              goalId: `goal-${i}`,
              threadId: id,
              goal: `Finish active goal ${i}`,
            });
          }
          yield* insertMessage({
            id: `m-${id}-1`,
            threadId: id,
            role: "user",
            text: `Start active ${i}`,
            createdAt: ts,
          });
        }

        // 25 waiting
        for (let i = 0; i < 25; i += 1) {
          const id = `waiting-${String(i).padStart(3, "0")}`;
          const ts = isoAgo(10 + (i % 10), i * 10);
          yield* insertThread({
            id,
            projectId: "proj-main",
            title: `Waiting ${i}`,
            createdAt: ts,
            updatedAt: ts,
            pendingApprovalCount: i % 2 === 0 ? 1 : 0,
            pendingForYouJson: i % 2 === 1 ? openPendingForYouJson() : null,
          });
          yield* insertMessage({
            id: `m-${id}-1`,
            threadId: id,
            role: "user",
            text: `Need decision ${i}`,
            createdAt: ts,
          });
        }

        // 5 agentsClosedAt !== null (even active/recent — must never leak message text or take deep slots)
        for (let i = 0; i < 5; i += 1) {
          const id = `closed-${String(i).padStart(3, "0")}`;
          const ts = isoAgo(1, i * 10);
          yield* insertThread({
            id,
            projectId: "proj-main",
            title: `Private chat ${i}`,
            createdAt: ts,
            updatedAt: ts,
            agentsClosedAt: ts,
          });
          yield* insertGoal({
            goalId: `goal-closed-${i}`,
            threadId: id,
            goal: `PRIVATE_GOAL_DO_NOT_LEAK_${i}`,
          });
          yield* insertMessage({
            id: `m-${id}-1`,
            threadId: id,
            role: "user",
            text: `PRIVATE_MESSAGE_DO_NOT_LEAK_${i}`,
            createdAt: ts,
          });
        }

        // 255 recent idle chats (within 12 days, staggered timestamps, 2 turns each so not filtered as 1-turn >3d)
        for (let i = 0; i < 255; i += 1) {
          const id = `idle-${String(i).padStart(3, "0")}`;
          // i=0 is newest (0 days + 60s ago), i=254 is oldest (~10.6 days ago)
          const ts = isoAgo(0, (i + 1) * 3600);
          yield* insertThread({
            id,
            projectId: "proj-main",
            title: `Idle task ${i}`,
            createdAt: ts,
            updatedAt: ts,
          });
          yield* insertMessage({
            id: `m-${id}-1`,
            threadId: id,
            role: "user",
            text: `Prompt ${i}`,
            createdAt: ts,
          });
          yield* insertMessage({
            id: `m-${id}-2`,
            threadId: id,
            role: "user",
            text: `Followup ${i}`,
            createdAt: ts,
          });
          yield* insertMessage({
            id: `m-${id}-3`,
            threadId: id,
            role: "assistant",
            text: `Result ${i}`,
            createdAt: ts,
          });
        }

        // Give idle-000 41 turns so `compacted` flips true via turn_count > 40
        for (let t = 0; t < 41; t += 1) {
          yield* insertTurn({
            threadId: "idle-000",
            turnId: `bulk-turn-${t}`,
            state: "completed",
            requestedAt: isoAgo(1, t),
            completedAt: isoAgo(1, t),
          });
        }

        const started = Date.now();
        const result = yield* collectHandoverInventory({
          homeDir: fakeHome,
          manifestDir: path.join(fakeHome, ".uno", "apps"),
          env: {},
          nowMs: NOW_MS,
          skipAntigravitySqlite: true,
        });
        const elapsedMs = Date.now() - started;

        expect(elapsedMs).toBeLessThanOrEqual(3_000);
        expect(result.audit.duration_ms).toBeLessThanOrEqual(3_000);
        expect(result.threads).toHaveLength(300);
        expect(result.audit.total_threads).toBe(300);
        expect(result.audit.deep_parsed).toBe(150);
        expect(result.audit.skipped_agents_closed).toBe(5);
        expect(result.audit.titles_only).toBe(145);

        const byId = new Map(result.threads.map((t) => [t.thread_id, t] as const));

        // All 15 active and all 25 waiting are deeply included
        for (let i = 0; i < 15; i += 1) {
          expect(byId.get(`active-${String(i).padStart(3, "0")}`)?.deep_included).toBe(true);
        }
        for (let i = 0; i < 25; i += 1) {
          expect(byId.get(`waiting-${String(i).padStart(3, "0")}`)?.deep_included).toBe(true);
        }

        // Top 110 newest idle chats (idle-000 .. idle-109) are deep_included; idle-110 .. idle-254 are titles_only
        expect(byId.get("idle-000")?.deep_included).toBe(true);
        expect(byId.get("idle-000")?.compacted).toBe(true);
        expect(byId.get("idle-000")?.turn_count).toBe(41);
        expect(byId.get("idle-109")?.deep_included).toBe(true);

        const overflow = byId.get("idle-110")!;
        expect(overflow.deep_included).toBe(false);
        expect(overflow.excerpt_bytes).toBe(0);
        expect(overflow.first_user_message).toBeUndefined();
        expect(overflow.last_messages).toBeUndefined();
        expect(overflow.goal_text).toBeUndefined();

        // agentsClosedAt !== null never leaks text
        const serialized = JSON.stringify(result);
        for (let i = 0; i < 5; i += 1) {
          const closed = byId.get(`closed-${String(i).padStart(3, "0")}`)!;
          expect(closed.agents_closed).toBe(true);
          expect(closed.deep_included).toBe(false);
          expect(closed.excerpt_bytes).toBe(0);
          expect(closed.first_user_message).toBeUndefined();
          expect(closed.last_messages).toBeUndefined();
          expect(closed.goal_text).toBeUndefined();
          expect(serialized).not.toContain(`PRIVATE_MESSAGE_DO_NOT_LEAK_${i}`);
          expect(serialized).not.toContain(`PRIVATE_GOAL_DO_NOT_LEAK_${i}`);
        }
      }),
  );

  it.effect(
    "secret redaction strips API keys, JWT, Bearer, passwords, and URL credentials from every field",
    () =>
      Effect.gen(function* () {
        yield* resetTables;
        const fakeHome = yield* Effect.promise(() => makeTempDir("x1-secrets-home-"));
        const assistantDir = path.join(fakeHome, "UnoWork", "Assistants", "home");
        yield* Effect.promise(async () => {
          await fsp.mkdir(assistantDir, { recursive: true });
          await fsp.writeFile(
            path.join(assistantDir, "NOTES.md"),
            "DB url postgres://admin:SuperDbPass99@db.internal/prod and key AIzaSyD1234567890abcdefghijklmnopqrstuv\n",
          );
          await fsp.writeFile(
            path.join(assistantDir, "SOUL.md"),
            "Slack token xoxb-1234567890-1234567890-abcdefghijklmno\n",
          );
        });

        yield* insertProject({
          id: "proj-sec",
          title: "SecProj",
          workspaceRoot: path.join(fakeHome, "sec"),
        });
        yield* insertThread({
          id: "th-sec",
          projectId: "proj-sec",
          title: "Debug key ghp_AbCdEfGhIjKlMnOpQrStUvWxYz123456",
          createdAt: isoAgo(1),
          updatedAt: isoAgo(1),
        });
        const fakeJwt =
          "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";
        yield* insertGoal({
          goalId: "g-sec",
          threadId: "th-sec",
          goal: `Rotate Bearer mySuperSecretBearerToken987654321 and jwt ${fakeJwt}`,
        });
        yield* insertMessage({
          id: "m-sec-1",
          threadId: "th-sec",
          role: "user",
          text: "Use password=MyUltraSecretPassword123 and sk-ant-api03-secretvalue1234567890abcdef",
          createdAt: isoAgo(1, 60),
        });
        yield* insertMessage({
          id: "m-sec-2",
          threadId: "th-sec",
          role: "assistant",
          text: "Telegram token 123456789:AAH_abcdefghijklmnopqrstuvwxyz1234567890 rotated.",
          createdAt: isoAgo(1),
        });

        const result = yield* collectHandoverInventory({
          homeDir: fakeHome,
          manifestDir: path.join(fakeHome, ".uno", "apps"),
          env: {},
          nowMs: NOW_MS,
          listAutomations: () =>
            Effect.succeed([
              {
                id: 1,
                assistant: "assistant-home",
                assistantName: "Uno",
                name: "Sync",
                instruction: "Call API with api_key=sk-proj-secret1234567890abcdefghijklmno",
                trigger: {
                  kind: "schedule",
                  cron: "0 8 * * *",
                  label: "Every day at 08:00",
                  timezone: "UTC",
                },
                enabled: true,
                status: "active",
                statusDetail: null,
                manageUrl: null,
                nextRunAt: null,
                lastRun: null,
                createdAt: isoAgo(2),
                updatedAt: isoAgo(1),
              } as unknown as Automation,
            ]),
          skipAntigravitySqlite: true,
        });

        const serialized = JSON.stringify(result);
        const leakedTokens = [
          "SuperDbPass99",
          "AIzaSyD1234567890abcdefghijklmnopqrstuv",
          "xoxb-1234567890-1234567890-abcdefghijklmno",
          "ghp_AbCdEfGhIjKlMnOpQrStUvWxYz123456",
          "mySuperSecretBearerToken987654321",
          fakeJwt,
          "MyUltraSecretPassword123",
          "sk-ant-api03-secretvalue1234567890abcdef",
          "123456789:AAH_abcdefghijklmnopqrstuvwxyz1234567890",
          "sk-proj-secret1234567890abcdefghijklmno",
        ];
        for (const secret of leakedTokens) {
          expect(serialized).not.toContain(secret);
        }
        expect(result.audit.secrets_redacted_count).toBeGreaterThanOrEqual(9);
      }),
  );

  it.effect(
    "enforces excerpt_bytes <= 2048 and notes/instructions/automation byte caps with huge UTF-8 payloads",
    () =>
      Effect.gen(function* () {
        yield* resetTables;
        const fakeHome = yield* Effect.promise(() => makeTempDir("x1-bytes-home-"));
        const assistantDir = path.join(fakeHome, "UnoWork", "Assistants", "home");
        yield* Effect.promise(async () => {
          await fsp.mkdir(assistantDir, { recursive: true });
          await fsp.writeFile(path.join(assistantDir, "NOTES.md"), "Заметка 🚀 ".repeat(1500));
          await fsp.writeFile(path.join(assistantDir, "USER.md"), "Инструкция 💡 ".repeat(1000));
        });

        yield* insertProject({
          id: "proj-big",
          title: "Big",
          workspaceRoot: path.join(fakeHome, "big"),
        });
        yield* insertThread({
          id: "th-big",
          projectId: "proj-big",
          title: "Huge chat",
          createdAt: isoAgo(1),
          updatedAt: isoAgo(1),
        });
        yield* insertGoal({
          goalId: "g-big",
          threadId: "th-big",
          goal: "Длинная цель 🔥 ".repeat(400),
        });
        for (let i = 0; i < 6; i += 1) {
          yield* insertMessage({
            id: `m-big-${i}`,
            threadId: "th-big",
            role: i % 2 === 0 ? "user" : "assistant",
            text: `Сообщение ${i} кириллица и эмодзи 🎯 `.repeat(500),
            createdAt: isoAgo(1, (10 - i) * 60),
          });
        }

        const result = yield* collectHandoverInventory({
          homeDir: fakeHome,
          manifestDir: path.join(fakeHome, ".uno", "apps"),
          env: {},
          nowMs: NOW_MS,
          listAutomations: () =>
            Effect.succeed([
              {
                id: 99,
                assistant: "assistant-home",
                assistantName: "Uno",
                name: "Big prompt",
                instruction: "Очень длинная инструкция автоматизации 📌 ".repeat(200),
                trigger: {
                  kind: "schedule",
                  cron: "0 10 * * *",
                  label: "Every day at 10:00",
                  timezone: "UTC",
                },
                enabled: true,
                status: "active",
                statusDetail: null,
                manageUrl: null,
                nextRunAt: null,
                lastRun: null,
                createdAt: isoAgo(2),
                updatedAt: isoAgo(1),
              } as unknown as Automation,
            ]),
          skipAntigravitySqlite: true,
        });

        const thread = result.threads[0]!;
        expect(thread.deep_included).toBe(true);
        expect(thread.excerpt_bytes).toBeLessThanOrEqual(MAX_THREAD_EXCERPT_BYTES);
        const manualBytes =
          utf8ByteLength(thread.goal_text ?? "") +
          utf8ByteLength(thread.first_user_message ?? "") +
          (thread.last_messages ?? []).reduce((sum, m) => sum + utf8ByteLength(m.text), 0);
        expect(manualBytes).toBe(thread.excerpt_bytes);
        expect(manualBytes).toBeLessThanOrEqual(MAX_THREAD_EXCERPT_BYTES);

        expect(utf8ByteLength(result.assistant.notes_excerpt ?? "")).toBeLessThanOrEqual(
          MAX_ASSISTANT_NOTES_BYTES,
        );
        expect(utf8ByteLength(result.assistant.instructions_excerpt ?? "")).toBeLessThanOrEqual(
          MAX_ASSISTANT_INSTRUCTIONS_BYTES,
        );
        expect(utf8ByteLength(result.automations[0]!.prompt_excerpt ?? "")).toBeLessThanOrEqual(
          MAX_AUTOMATION_PROMPT_BYTES,
        );
      }),
  );

  it.effect(
    "reads local CLI sessions via chatScan ONLY when include_cli_history (or read_cli_history) is true",
    () =>
      Effect.gen(function* () {
        yield* resetTables;
        const fakeHome = yield* Effect.promise(() => makeTempDir("x1-cli-home-"));
        const repoDir = path.join(fakeHome, "projects", "demo");
        const claudeDir = path.join(fakeHome, ".claude", "projects", "-demo");
        const claudeUuid = "11111111-2222-4333-8444-555555555555";
        yield* Effect.promise(async () => {
          await fsp.mkdir(path.join(repoDir, ".git"), { recursive: true });
          await fsp.writeFile(
            path.join(repoDir, ".git", "config"),
            '[remote "origin"]\n\turl = git@github.com:uno-hq/demo.git\n',
          );
          await fsp.mkdir(claudeDir, { recursive: true });
          await fsp.writeFile(
            path.join(claudeDir, `${claudeUuid}.jsonl`),
            `${JSON.stringify({
              type: "user",
              sessionId: claudeUuid,
              uuid: "u-1",
              cwd: repoDir,
              timestamp: isoAgo(1),
              message: {
                role: "user",
                content: "Build feature with ghp_secretToken1234567890abcdef",
              },
            })}\n`,
          );
        });

        // Default (false): cli_sessions MUST be empty
        const withoutCli = yield* collectHandoverInventory({
          homeDir: fakeHome,
          manifestDir: path.join(fakeHome, ".uno", "apps"),
          env: {},
          nowMs: NOW_MS,
          skipAntigravitySqlite: true,
        });
        expect(withoutCli.cli_sessions).toEqual([]);
        expect(withoutCli.audit.cli_sessions_count).toBe(0);

        // With alias `read_cli_history: true`: scans Claude via chatScan and redacts secret
        const withCliAlias = yield* collectHandoverInventory({
          request: { read_cli_history: true },
          homeDir: fakeHome,
          manifestDir: path.join(fakeHome, ".uno", "apps"),
          env: {},
          nowMs: NOW_MS,
          skipAntigravitySqlite: true,
        });
        expect(withCliAlias.cli_sessions).toHaveLength(1);
        expect(withCliAlias.cli_sessions[0]).toMatchObject({
          provider: "claude",
          session_id: claudeUuid,
          cwd: repoDir,
          git_remote: "github.com/uno-hq/demo",
          active_in_terminal: false,
        });
        expect(withCliAlias.cli_sessions[0]!.title).not.toContain("ghp_secretToken");
        expect(withCliAlias.audit.cli_sessions_count).toBe(1);
      }),
  );

  it.effect(
    "X7: scans all 4 CLI formats (claude, codex, antigravity, gemini), enforces hard denylist, redacts secrets, detects active_in_terminal, and skips all CLI reads when include_cli_history is false",
    () =>
      Effect.gen(function* () {
        yield* resetTables;
        const fakeHome = yield* Effect.promise(() => makeTempDir("x7-all4cli-home-"));
        const claudeRepo = path.join(fakeHome, "projects", "alpha-claude");
        const codexRepo = path.join(fakeHome, "projects", "beta-codex");
        const agRepo = path.join(fakeHome, "projects", "gamma-ag");
        const geminiRepo = path.join(fakeHome, "projects", "delta-gemini");

        const claudeUuid = "11111111-2222-4333-8444-555555555555";
        const codexUuid = "22222222-3333-4444-8555-666666666666";
        const agUuid = "33333333-4444-4555-8666-777777777777";
        const geminiSessionId = "gem-session-x7";

        const denylistFiles: Array<string> = [];

        yield* Effect.promise(async () => {
          // Git repos with sanitized remotes
          for (const [repo, remote] of [
            [
              claudeRepo,
              "https://ghp_1234567890abcdefghijklmnopqrstuvwx@github.com/uno-hq/alpha.git",
            ],
            [codexRepo, "git@github.com:uno-hq/beta.git"],
            [agRepo, "https://github.com/uno-hq/gamma.git"],
            [geminiRepo, "git@github.com:uno-hq/delta.git"],
          ] as const) {
            await fsp.mkdir(path.join(repo, ".git"), { recursive: true });
            await fsp.writeFile(
              path.join(repo, ".git", "config"),
              `[remote "origin"]\n\turl = ${remote}\n`,
            );
          }

          // 1. Claude session (ACTIVE via mtime < 2m: 30s ago)
          const claudeDir = path.join(fakeHome, ".claude", "projects", "-alpha");
          await fsp.mkdir(claudeDir, { recursive: true });
          const claudeFile = path.join(claudeDir, `${claudeUuid}.jsonl`);
          await fsp.writeFile(
            claudeFile,
            [
              JSON.stringify({
                type: "user",
                sessionId: claudeUuid,
                uuid: "c-u1",
                cwd: claudeRepo,
                timestamp: isoAgo(0, 60),
                message: {
                  role: "user",
                  content: "Fix Claude billing with sk-ant-api03-secretvalue1234567890abcdef",
                },
              }),
              JSON.stringify({
                type: "assistant",
                sessionId: claudeUuid,
                uuid: "c-a1",
                cwd: claudeRepo,
                timestamp: isoAgo(0, 30),
                message: {
                  id: "msg-c1",
                  role: "assistant",
                  content: [{ type: "text", text: "Patched Claude billing handler." }],
                },
              }),
            ].join("\n") + "\n",
          );
          const claudeMtime = new Date(NOW_MS - 30_000);
          await fsp.utimes(claudeFile, claudeMtime, claudeMtime);

          // 2. Codex session (STOPPED: 2 days ago, no matching process)
          const codexDayDir = path.join(fakeHome, ".codex", "sessions", "2026", "12", "17");
          await fsp.mkdir(codexDayDir, { recursive: true });
          const codexFile = path.join(
            codexDayDir,
            `rollout-2026-12-17T10-00-00-${codexUuid}.jsonl`,
          );
          await fsp.writeFile(
            codexFile,
            [
              JSON.stringify({
                timestamp: isoAgo(2, 120),
                type: "session_meta",
                payload: { id: codexUuid, cwd: codexRepo, timestamp: isoAgo(2, 120) },
              }),
              JSON.stringify({
                timestamp: isoAgo(2, 60),
                type: "response_item",
                payload: {
                  type: "message",
                  role: "user",
                  content: [
                    {
                      type: "input_text",
                      text: "Write Codex tests with ghp_codexSecret1234567890abcdef",
                    },
                  ],
                },
              }),
              JSON.stringify({
                timestamp: isoAgo(2),
                type: "response_item",
                payload: {
                  type: "message",
                  role: "assistant",
                  content: [{ type: "output_text", text: "Codex unit tests added." }],
                },
              }),
            ].join("\n") + "\n",
          );
          const codexMtime = new Date(NOW_MS - 2 * DAY_MS);
          await fsp.utimes(codexFile, codexMtime, codexMtime);

          // 3. Antigravity session (STOPPED: 3 days ago, no matching process)
          const agLogsDir = path.join(
            fakeHome,
            ".gemini",
            "antigravity-cli",
            "brain",
            agUuid,
            ".system_generated",
            "logs",
          );
          await fsp.mkdir(agLogsDir, { recursive: true });
          const agFile = path.join(agLogsDir, "transcript.jsonl");
          await fsp.writeFile(
            agFile,
            [
              JSON.stringify({
                step_index: 0,
                type: "USER_INPUT",
                created_at: isoAgo(3, 120),
                workspace_uri: `file://${agRepo}`,
                content:
                  "<USER_REQUEST>Design handover plan with Bearer agSecretBearerToken1234567890</USER_REQUEST>",
              }),
              JSON.stringify({
                step_index: 1,
                type: "PLANNER_RESPONSE",
                created_at: isoAgo(3),
                content: "Handover architecture drafted.",
              }),
            ].join("\n") + "\n",
          );
          const agMtime = new Date(NOW_MS - 3 * DAY_MS);
          await fsp.utimes(agFile, agMtime, agMtime);

          // 4. Gemini CLI session (ACTIVE via mock live process with matching cwd, even though mtime is 4 days old!)
          const geminiHashDir = path.join(fakeHome, ".gemini", "tmp", "hashdelta");
          const geminiChatsDir = path.join(geminiHashDir, "chats");
          await fsp.mkdir(geminiChatsDir, { recursive: true });
          await fsp.writeFile(path.join(geminiHashDir, ".project_root"), `${geminiRepo}\n`);
          const geminiFile = path.join(geminiChatsDir, "session-2026-12-15T10-00-delta.json");
          await fsp.writeFile(
            geminiFile,
            JSON.stringify({
              sessionId: geminiSessionId,
              startTime: isoAgo(4, 180),
              lastUpdated: isoAgo(4),
              messages: [
                {
                  type: "user",
                  content: "Audit Gemini CLI auth with AIzaSyD1234567890abcdefghijklmnopqrstuv",
                },
                {
                  type: "gemini",
                  content: "Gemini CLI audit finished cleanly.",
                },
              ],
            }),
          );
          const geminiMtime = new Date(NOW_MS - 4 * DAY_MS);
          await fsp.utimes(geminiFile, geminiMtime, geminiMtime);

          // Hard-denylist sibling files across all 4 CLI folders — must NEVER be read
          denylistFiles.push(
            path.join(fakeHome, ".claude", ".credentials.json"),
            path.join(fakeHome, ".claude", "settings.json"),
            path.join(fakeHome, ".codex", "auth.json"),
            path.join(fakeHome, ".codex", "config.toml"),
            path.join(fakeHome, ".gemini", "oauth.json"),
            path.join(fakeHome, ".gemini", "foo.pb"),
            path.join(fakeHome, ".gemini", ".env"),
            path.join(agLogsDir, "transcript_full.jsonl"),
            path.join(geminiChatsDir, "auth.json"),
            path.join(geminiChatsDir, ".credentials.json"),
            path.join(geminiChatsDir, "oauth.json"),
            path.join(geminiChatsDir, "foo.pb"),
            path.join(geminiChatsDir, ".env"),
            path.join(geminiChatsDir, "secret.key"),
            path.join(geminiChatsDir, "cert.pem"),
          );
          for (const forbidden of denylistFiles) {
            await fsp.writeFile(forbidden, `HARD_DENYLIST_CANARY_${path.basename(forbidden)}`);
            await fsp.chmod(forbidden, 0o000);
          }
        });

        const scanCliSpy = vi.fn(scanAllCliSessions);
        const detectMock = vi.fn(async () => [
          { provider: "gemini" as const, cwd: geminiRepo, pid: 4242 },
        ]);

        // A) POST /api/manager/onboarding/inventory with include_cli_history: false
        //    -> cli_sessions MUST be [], CLI scanner & process detector NEVER invoked!
        const disabledRes = yield* handleOnboardingInventoryPayload(
          { include_cli_history: false },
          {
            homeDir: fakeHome,
            manifestDir: path.join(fakeHome, ".uno", "apps"),
            env: {},
            nowMs: NOW_MS,
            skipAntigravitySqlite: true,
            detectCliProcesses: detectMock,
            scanCliSessions: scanCliSpy,
          },
        );
        expect(disabledRes.status).toBe(200);
        expect(disabledRes.body.cli_sessions).toEqual([]);
        expect(disabledRes.body.audit.cli_sessions_count).toBe(0);
        expect(detectMock).not.toHaveBeenCalled();
        expect(scanCliSpy).not.toHaveBeenCalled();

        // B) POST /api/manager/onboarding/inventory with include_cli_history: true
        //    -> All 4 CLIs returned, excerpts extracted, git_remote resolved, secrets redacted,
        //       active_in_terminal evaluated by mtime < 2m AND mock process cwd, denylist NEVER read!
        const enabledRes = yield* handleOnboardingInventoryPayload(
          { include_cli_history: true },
          {
            homeDir: fakeHome,
            manifestDir: path.join(fakeHome, ".uno", "apps"),
            env: {},
            nowMs: NOW_MS,
            skipAntigravitySqlite: true,
            detectCliProcesses: detectMock,
            scanCliSessions: scanCliSpy,
          },
        );
        expect(enabledRes.status).toBe(200);
        expect(detectMock).toHaveBeenCalledTimes(1);
        expect(scanCliSpy).toHaveBeenCalledTimes(1);
        expect(enabledRes.body.cli_sessions).toHaveLength(4);
        expect(enabledRes.body.audit.cli_sessions_count).toBe(4);

        const byProvider = new Map(
          enabledRes.body.cli_sessions.map((s) => [s.provider, s] as const),
        );

        const claude = byProvider.get("claude")!;
        expect(claude).toMatchObject({
          provider: "claude",
          session_id: claudeUuid,
          cwd: claudeRepo,
          git_remote: "github.com/uno-hq/alpha",
          last_assistant_message: "Patched Claude billing handler.",
          active_in_terminal: true, // mtime 30s < 2m
        });
        expect(claude.first_user_message).toContain("Fix Claude billing");
        expect(claude.first_user_message).not.toContain("sk-ant-api03");

        const codex = byProvider.get("codex")!;
        expect(codex).toMatchObject({
          provider: "codex",
          session_id: codexUuid,
          cwd: codexRepo,
          git_remote: "github.com/uno-hq/beta",
          last_assistant_message: "Codex unit tests added.",
          active_in_terminal: false, // 2 days old, no process
        });
        expect(codex.first_user_message).not.toContain("ghp_codexSecret");

        const antigravity = byProvider.get("antigravity")!;
        expect(antigravity).toMatchObject({
          provider: "antigravity",
          session_id: agUuid,
          cwd: agRepo,
          git_remote: "github.com/uno-hq/gamma",
          last_assistant_message: "Handover architecture drafted.",
          active_in_terminal: false, // 3 days old, no process
        });
        expect(antigravity.first_user_message).not.toContain("agSecretBearerToken1234567890");

        const gemini = byProvider.get("gemini")!;
        expect(gemini).toMatchObject({
          provider: "gemini",
          session_id: geminiSessionId,
          cwd: geminiRepo,
          git_remote: "github.com/uno-hq/delta",
          last_assistant_message: "Gemini CLI audit finished cleanly.",
          active_in_terminal: true, // 4 days old, but live mock gemini process in geminiRepo!
        });
        expect(gemini.first_user_message).not.toContain("AIzaSyD1234567890");

        // Verify NO hard-denylist file leaked into serialized output
        const serialized = JSON.stringify(enabledRes.body);
        expect(serialized).not.toContain("HARD_DENYLIST_CANARY");
        expect(serialized).not.toContain("sk-ant-api03");
        expect(serialized).not.toContain("ghp_codexSecret");
        expect(serialized).not.toContain("agSecretBearerToken1234567890");
        expect(serialized).not.toContain("AIzaSyD1234567890");

        // C) Safe fallback to active_in_terminal: false when process detection throws
        const failingDetect = vi.fn(async () => {
          throw new Error("ps unavailable");
        });
        const fallbackRes = yield* handleOnboardingInventoryPayload(
          { include_cli_history: true },
          {
            homeDir: fakeHome,
            manifestDir: path.join(fakeHome, ".uno", "apps"),
            env: {},
            nowMs: NOW_MS,
            skipAntigravitySqlite: true,
            detectCliProcesses: failingDetect,
          },
        );
        const fallbackByProvider = new Map(
          fallbackRes.body.cli_sessions.map((s) => [s.provider, s] as const),
        );
        // Claude stays true via mtime < 2m; Gemini falls back safely to false
        expect(fallbackByProvider.get("claude")?.active_in_terminal).toBe(true);
        expect(fallbackByProvider.get("gemini")?.active_in_terminal).toBe(false);
      }),
  );

  it.effect("ignores symlinked MEMORY.md and caps regular MEMORY.md reads to 64 KiB", () =>
    Effect.gen(function* () {
      yield* resetTables;
      const fakeHome = yield* Effect.promise(() => makeTempDir("x1-mem-symlink-home-"));
      const outsideDir = yield* Effect.promise(() => makeTempDir("x1-mem-outside-"));
      const assistantDir = path.join(fakeHome, "UnoWork", "Assistants", "home");
      const outsideSecretFile = path.join(outsideDir, "outside-secret.txt");
      yield* Effect.promise(async () => {
        await fsp.mkdir(assistantDir, { recursive: true });
        await fsp.writeFile(outsideSecretFile, "- OUTSIDE_SYMLINK_FACT_SHOULD_NOT_APPEAR\n");
        await fsp.symlink(outsideSecretFile, path.join(assistantDir, "MEMORY.md"));
      });

      const symlinkResult = yield* collectHandoverInventory({
        homeDir: fakeHome,
        manifestDir: path.join(fakeHome, ".uno", "apps"),
        env: {},
        nowMs: NOW_MS,
        skipAntigravitySqlite: true,
      });
      expect(JSON.stringify(symlinkResult)).not.toContain("OUTSIDE_SYMLINK_FACT_SHOULD_NOT_APPEAR");

      // Replace symlink with oversized regular MEMORY.md (> 64 KiB)
      yield* Effect.promise(async () => {
        await fsp.unlink(path.join(assistantDir, "MEMORY.md"));
        const headFact = "- EARLY_FACT_WITHIN_64KB_CAP\n";
        const filler = `${"x".repeat(70 * 1024)}\n`;
        const tailFact = "- TRAILING_FACT_PAST_64KB_CAP_MUST_NOT_READ\n";
        await fsp.writeFile(
          path.join(assistantDir, "MEMORY.md"),
          `${headFact}${filler}${tailFact}`,
        );
      });

      const cappedResult = yield* collectHandoverInventory({
        homeDir: fakeHome,
        manifestDir: path.join(fakeHome, ".uno", "apps"),
        env: {},
        nowMs: NOW_MS,
        skipAntigravitySqlite: true,
      });
      expect(cappedResult.assistant.facts).toContain("EARLY_FACT_WITHIN_64KB_CAP");
      expect(JSON.stringify(cappedResult)).not.toContain(
        "TRAILING_FACT_PAST_64KB_CAP_MUST_NOT_READ",
      );
    }),
  );

  it.effect(
    "does not bypass secret redaction in stored git remotes or repositoryCanonicalKey",
    () =>
      Effect.gen(function* () {
        yield* resetTables;
        const fakeHome = yield* Effect.promise(() => makeTempDir("x1-remote-redaction-"));

        // 1. Unparseable remoteUrl with embedded secret must NOT fall back to raw string
        yield* insertProject({
          id: "proj-broken-url",
          title: "BrokenUrl",
          workspaceRoot: path.join(fakeHome, "broken-url"),
          repositoryIdentityJson: JSON.stringify({
            remoteUrl: "https://user:ghp_BrokenUrlSecretToken1234567890@[bad host/repo.git",
          }),
        });
        // 2. repositoryCanonicalKey with secret token must be redacted
        yield* insertProject({
          id: "proj-canonical-secret",
          title: "CanonicalSecret",
          workspaceRoot: path.join(fakeHome, "canonical-secret"),
          repositoryCanonicalKey: "github.com/org/ghp_CanonicalKeySecret1234567890abcd",
        });
        // 3. Valid canonicalKey without secrets is preserved
        yield* insertProject({
          id: "proj-canonical-clean",
          title: "CanonicalClean",
          workspaceRoot: path.join(fakeHome, "canonical-clean"),
          repositoryCanonicalKey: "github.com/uno-hq/clean-repo",
        });

        const result = yield* collectHandoverInventory({
          homeDir: fakeHome,
          manifestDir: path.join(fakeHome, ".uno", "apps"),
          env: {},
          nowMs: NOW_MS,
          skipAntigravitySqlite: true,
        });

        const serialized = JSON.stringify(result);
        expect(serialized).not.toContain("ghp_BrokenUrlSecretToken1234567890");
        expect(serialized).not.toContain("ghp_CanonicalKeySecret1234567890abcd");

        const brokenProj = result.projects.find((p) => p.id === "proj-broken-url");
        expect(brokenProj?.git_remote).toBeUndefined();
        const cleanProj = result.projects.find((p) => p.id === "proj-canonical-clean");
        expect(cleanProj?.git_remote).toBe("github.com/uno-hq/clean-repo");
      }),
  );

  it.effect("omits pull_requests on threads with agents_closed: true", () =>
    Effect.gen(function* () {
      yield* resetTables;
      const fakeHome = yield* Effect.promise(() => makeTempDir("x1-closed-pr-"));
      yield* insertProject({
        id: "proj-pr",
        title: "PRProj",
        workspaceRoot: path.join(fakeHome, "pr-proj"),
      });
      yield* insertThread({
        id: "th-closed-pr",
        projectId: "proj-pr",
        title: "Private HR review",
        createdAt: isoAgo(1),
        updatedAt: isoAgo(1),
        agentsClosedAt: isoAgo(1),
        pullRequestsJson: JSON.stringify([
          { number: 42, title: "CONFIDENTIAL_PR_TITLE_DO_NOT_LEAK", state: "open" },
        ]),
      });
      yield* insertMessage({
        id: "m-closed-pr",
        threadId: "th-closed-pr",
        role: "user",
        text: "Private discussion",
        createdAt: isoAgo(1),
      });
      yield* insertThread({
        id: "th-open-pr",
        projectId: "proj-pr",
        title: "Public feature",
        createdAt: isoAgo(1),
        updatedAt: isoAgo(1),
        pullRequestsJson: JSON.stringify([
          { number: 43, title: "Visible feature PR", state: "open" },
        ]),
      });
      yield* insertMessage({
        id: "m-open-pr",
        threadId: "th-open-pr",
        role: "user",
        text: "Public discussion",
        createdAt: isoAgo(1),
      });

      const result = yield* collectHandoverInventory({
        homeDir: fakeHome,
        manifestDir: path.join(fakeHome, ".uno", "apps"),
        env: {},
        nowMs: NOW_MS,
        skipAntigravitySqlite: true,
      });

      const closed = result.threads.find((t) => t.thread_id === "th-closed-pr");
      const open = result.threads.find((t) => t.thread_id === "th-open-pr");
      expect(closed?.agents_closed).toBe(true);
      expect(closed?.pull_requests).toBeUndefined();
      expect(JSON.stringify(result)).not.toContain("CONFIDENTIAL_PR_TITLE_DO_NOT_LEAK");
      expect(open?.pull_requests).toEqual([
        { number: 43, title: "Visible feature PR", state: "open" },
      ]);
    }),
  );

  it.effect("says why a chat stands still, and whose work it is", () =>
    Effect.gen(function* () {
      yield* resetTables;
      const fakeHome = yield* Effect.promise(() => makeTempDir("x1-standstill-"));
      yield* insertProject({
        id: "proj-still",
        title: "Shop",
        workspaceRoot: path.join(fakeHome, "shop"),
      });
      const chat = (
        id: string,
        messages: ReadonlyArray<readonly ["user" | "assistant", string]>,
        more: {
          readonly startedBy?: string;
          readonly byPerson?: boolean;
          readonly status?: string;
          readonly lastError?: string;
          readonly turn?: string;
          readonly card?: boolean;
        } = {},
      ) =>
        Effect.gen(function* () {
          yield* insertThread({
            id,
            projectId: "proj-still",
            title: id,
            createdAt: isoAgo(1),
            updatedAt: isoAgo(0.5),
            ...(more.startedBy !== undefined ? { startedBy: more.startedBy } : {}),
            ...(more.byPerson === false ? {} : { latestPersonMessageAt: isoAgo(0.5) }),
            ...(more.turn !== undefined ? { latestTurnId: `turn-${id}` } : {}),
            ...(more.card === true ? { pendingForYouJson: openPendingForYouJson() } : {}),
          });
          yield* Effect.forEach(messages, ([role, text], index) =>
            insertMessage({
              id: `${id}-${index}`,
              threadId: id,
              role,
              text,
              createdAt: new Date(NOW_MS - 43_200_000 + index * 1000).toISOString(),
            }),
          );
          yield* insertSession({
            threadId: id,
            status: more.status ?? "ready",
            updatedAt: isoAgo(0.5),
            lastError: more.lastError ?? null,
          });
          if (more.turn !== undefined) {
            yield* insertTurn({
              threadId: id,
              turnId: `turn-${id}`,
              state: more.turn,
              requestedAt: isoAgo(0.5),
              completedAt: isoAgo(0.5),
            });
          }
        });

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
        { card: true },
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
      yield* chat(
        "helper",
        [
          ["user", "Check the prices"],
          ["assistant", "Checked."],
        ],
        { startedBy: "agent", byPerson: false },
      );
      yield* chat(
        "helper-with-person",
        [
          ["user", "Check the prices"],
          ["assistant", "Checked."],
        ],
        { startedBy: "agent" },
      );

      const result = yield* collectHandoverInventory({
        homeDir: fakeHome,
        manifestDir: path.join(fakeHome, ".uno", "apps"),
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

  it.effect("bounds CLI session scan duration via cliScanTimeoutMs", () =>
    Effect.gen(function* () {
      yield* resetTables;
      const fakeHome = yield* Effect.promise(() => makeTempDir("x1-cli-timeout-"));
      const claudeDir = path.join(fakeHome, ".claude", "projects", "-demo");
      const claudeUuid = "22222222-2222-4333-8444-555555555555";
      yield* Effect.promise(async () => {
        await fsp.mkdir(claudeDir, { recursive: true });
        await fsp.writeFile(
          path.join(claudeDir, `${claudeUuid}.jsonl`),
          `${JSON.stringify({
            type: "user",
            sessionId: claudeUuid,
            uuid: "u-1",
            cwd: path.join(fakeHome, "demo"),
            timestamp: isoAgo(1),
            message: { role: "user", content: "Hello" },
          })}\n`,
        );
      });

      const timedOut = yield* collectHandoverInventory({
        request: { include_cli_history: true },
        homeDir: fakeHome,
        manifestDir: path.join(fakeHome, ".uno", "apps"),
        env: {},
        nowMs: NOW_MS,
        skipAntigravitySqlite: true,
        cliScanTimeoutMs: 0,
      });
      expect(timedOut.cli_sessions).toEqual([]);
      expect(timedOut.audit.cli_sessions_count).toBe(0);
    }),
  );

  it.effect(
    "X7: redacts secrets embedded in cli_sessions[].cwd and cli_sessions[].git_remote while preserving process matching",
    () =>
      Effect.gen(function* () {
        yield* resetTables;
        const fakeHome = yield* Effect.promise(() => makeTempDir("x7-cwd-redact-"));
        const secretToken = "ghp_1234567890abcdefghijklmnopqrstuvwx";
        const secretRepoDir = path.join(fakeHome, "work", secretToken, "payments");
        yield* Effect.promise(async () => {
          await fsp.mkdir(path.join(secretRepoDir, ".git"), { recursive: true });
          await fsp.writeFile(
            path.join(secretRepoDir, ".git", "config"),
            `[remote "origin"]\n\turl = https://github.com/uno-hq/${secretToken}.git\n`,
          );
        });

        const res = yield* collectHandoverInventory({
          request: { include_uno_chats: false, include_cli_history: true, idle_days: 14 },
          homeDir: fakeHome,
          manifestDir: path.join(fakeHome, ".uno", "apps"),
          env: {},
          nowMs: NOW_MS,
          skipAntigravitySqlite: true,
          scanCliSessions: async () => [
            {
              provider: "gemini",
              sessionId: "gem-secret-cwd",
              path: path.join(fakeHome, ".gemini", "tmp", "h1", "chats", "session-1.json"),
              title: "Secret cwd check",
              cwd: secretRepoDir,
              firstUserMessage: "Hello",
              lastAssistantMessage: "World",
              startedAt: isoAgo(1),
              lastActiveAt: isoAgo(1),
              fileMtimeMs: NOW_MS - DAY_MS,
            },
          ],
          detectCliProcesses: async () => [{ provider: "gemini", cwd: secretRepoDir, pid: 4242 }],
        });

        expect(res.cli_sessions).toHaveLength(1);
        const session = res.cli_sessions[0]!;
        expect(session.cwd).not.toContain(secretToken);
        expect(session.cwd).toContain("/payments");
        expect(session.git_remote).toBe("github.com/uno-hq/[redacted]");
        expect(session.active_in_terminal).toBe(true);
        expect(JSON.stringify(res)).not.toContain(secretToken);
      }),
  );
});

describe("git worktree pointer hardening & HTTP timeout", () => {
  it("allows legitimate worktree inside homeDir and blocks traversal/symlinks in gitdir/commondir", async () => {
    const fakeHome = await makeTempDir("x1-wt-home-");
    const outsideDir = await makeTempDir("x1-wt-outside-");

    // Legitimate parent repo + worktree inside fakeHome
    const mainRepo = path.join(fakeHome, "projects", "main");
    const wtGitDir = path.join(mainRepo, ".git", "worktrees", "feat-1");
    const wtWorkspace = path.join(fakeHome, "wt", "feat-1");
    await fsp.mkdir(wtGitDir, { recursive: true });
    await fsp.mkdir(wtWorkspace, { recursive: true });
    await fsp.writeFile(
      path.join(mainRepo, ".git", "config"),
      '[remote "origin"]\n\turl = git@github.com:uno-hq/main-repo.git\n',
    );
    await fsp.writeFile(path.join(wtGitDir, "HEAD"), "ref: refs/heads/feat/worktree-ok\n");
    await fsp.writeFile(path.join(wtGitDir, "commondir"), "../..\n");
    await fsp.writeFile(path.join(wtWorkspace, ".git"), `gitdir: ${wtGitDir}\n`);

    expect(await readGitInfoReadOnly(wtWorkspace, fakeHome)).toEqual({
      gitRemote: "github.com/uno-hq/main-repo",
      branch: "feat/worktree-ok",
    });

    // Attack 1: gitdir points outside homeDir
    const outsideRepo = path.join(outsideDir, "secret-repo");
    const outsideWtGit = path.join(outsideRepo, ".git", "worktrees", "x");
    await fsp.mkdir(outsideWtGit, { recursive: true });
    await fsp.writeFile(
      path.join(outsideRepo, ".git", "config"),
      '[remote "origin"]\n\turl = git@github.com:private/secret.git\n',
    );
    await fsp.writeFile(path.join(outsideWtGit, "HEAD"), "ref: refs/heads/secret\n");
    await fsp.writeFile(path.join(outsideWtGit, "commondir"), "../..\n");
    const evilOutsideWs = path.join(fakeHome, "evil-outside");
    await fsp.mkdir(evilOutsideWs, { recursive: true });
    await fsp.writeFile(path.join(evilOutsideWs, ".git"), `gitdir: ${outsideWtGit}\n`);
    expect(await readGitInfoReadOnly(evilOutsideWs, fakeHome)).toEqual({
      gitRemote: null,
      branch: null,
    });

    // Attack 2: gitdir points directly to another repo's .git inside homeDir (not .git/worktrees)
    const evilDirectWs = path.join(fakeHome, "evil-direct");
    await fsp.mkdir(evilDirectWs, { recursive: true });
    await fsp.writeFile(path.join(mainRepo, ".git", "HEAD"), "ref: refs/heads/private-main\n");
    await fsp.writeFile(
      path.join(evilDirectWs, ".git"),
      `gitdir: ${path.join(mainRepo, ".git")}\n`,
    );
    expect(await readGitInfoReadOnly(evilDirectWs, fakeHome)).toEqual({
      gitRemote: null,
      branch: null,
    });

    // Attack 3: symlinked gitdir
    const symlinkGitDir = path.join(fakeHome, "symlink-gitdir");
    await fsp.symlink(wtGitDir, symlinkGitDir);
    const evilSymlinkWs = path.join(fakeHome, "evil-symlink");
    await fsp.mkdir(evilSymlinkWs, { recursive: true });
    await fsp.writeFile(path.join(evilSymlinkWs, ".git"), `gitdir: ${symlinkGitDir}\n`);
    expect(await readGitInfoReadOnly(evilSymlinkWs, fakeHome)).toEqual({
      gitRemote: null,
      branch: null,
    });

    // Attack 4: commondir traverses to another repo inside homeDir
    const otherRepo = path.join(fakeHome, "projects", "other");
    await fsp.mkdir(path.join(otherRepo, ".git"), { recursive: true });
    await fsp.writeFile(
      path.join(otherRepo, ".git", "config"),
      '[remote "origin"]\n\turl = git@github.com:other/stolen.git\n',
    );
    const badCommondirGit = path.join(mainRepo, ".git", "worktrees", "bad-common");
    await fsp.mkdir(badCommondirGit, { recursive: true });
    await fsp.writeFile(path.join(badCommondirGit, "HEAD"), "ref: refs/heads/evil\n");
    await fsp.writeFile(
      path.join(badCommondirGit, "commondir"),
      path.relative(badCommondirGit, path.join(otherRepo, ".git")),
    );
    const evilCommonWs = path.join(fakeHome, "evil-commondir");
    await fsp.mkdir(evilCommonWs, { recursive: true });
    await fsp.writeFile(path.join(evilCommonWs, ".git"), `gitdir: ${badCommondirGit}\n`);
    expect(await readGitInfoReadOnly(evilCommonWs, fakeHome)).toEqual({
      gitRemote: null,
      branch: null,
    });
  });

  it("runHandoverInventoryWithTimeout returns 504 INVENTORY_TIMEOUT when collector exceeds timeout", async () => {
    expect(INVENTORY_HTTP_TIMEOUT_MS).toBe(22_000);
    const slowEffect = Effect.sleep("500 millis").pipe(
      Effect.as({
        schema_version: 1 as const,
        collected_at: NOW_ISO,
        computer: { name: "Test", platform: "darwin" },
        projects: [],
        threads: [],
        assistant: { present: false },
        automations: [],
        apps: [],
        cli_sessions: [],
        audit: {
          total_threads: 0,
          active_or_waiting: 0,
          recent_idle: 0,
          deep_parsed: 0,
          titles_only: 0,
          skipped_archived: 0,
          skipped_agents_closed: 0,
          skipped_old_or_empty: 0,
          secrets_redacted_count: 0,
          cli_sessions_count: 0,
          duration_ms: 0,
        },
      }),
    );

    const timedOut = await Effect.runPromise(runHandoverInventoryWithTimeout(slowEffect, 25));
    expect(timedOut).toEqual({
      status: 504,
      body: {
        code: "INVENTORY_TIMEOUT",
        error: "Handover inventory collection timed out.",
      },
    });

    const fastEffect = Effect.succeed({
      schema_version: 1 as const,
      collected_at: NOW_ISO,
      computer: { name: "Test", platform: "darwin" },
      projects: [],
      threads: [],
      assistant: { present: false },
      automations: [],
      apps: [],
      cli_sessions: [],
      audit: {
        total_threads: 0,
        active_or_waiting: 0,
        recent_idle: 0,
        deep_parsed: 0,
        titles_only: 0,
        skipped_archived: 0,
        skipped_agents_closed: 0,
        skipped_old_or_empty: 0,
        secrets_redacted_count: 0,
        cli_sessions_count: 0,
        duration_ms: 0,
      },
    });
    const ok = await Effect.runPromise(runHandoverInventoryWithTimeout(fastEffect, 500));
    expect(ok.status).toBe(200);
  });
});

describe("consent alias compatibility & request normalization", () => {
  it("normalizeInventoryRequest handles aliases and clamps idle_days and max_deep_chats", () => {
    expect(normalizeInventoryRequest({})).toEqual({
      includeUnoChats: true,
      includeCliHistory: false,
      idleDays: 14,
      maxDeepChats: 150,
    });
    expect(
      normalizeInventoryRequest({ read_cli_history: true, idle_days: 99, max_deep_chats: 999 }),
    ).toEqual({
      includeUnoChats: true,
      includeCliHistory: true,
      idleDays: 30,
      maxDeepChats: 300,
    });
    expect(
      normalizeInventoryRequest({
        include_uno_chats: false,
        include_cli_history: false,
        read_cli_history: true,
        idle_days: 0,
        max_deep_chats: -10,
      }),
    ).toEqual({
      includeUnoChats: false,
      includeCliHistory: false,
      idleDays: 1,
      maxDeepChats: 1,
    });
  });

  it("handleOnboardingScanPayload honors read_cli_history / scan_projects aliases as well as include_*", async () => {
    const fakeHome = await makeTempDir("x1-scan-alias-");
    const repoDir = path.join(fakeHome, "projects", "sample");
    const claudeDir = path.join(fakeHome, ".claude", "projects", "-sample");
    await fsp.mkdir(path.join(repoDir, ".git"), { recursive: true });
    await fsp.writeFile(path.join(repoDir, "README.md"), "# Sample\n");
    await fsp.mkdir(claudeDir, { recursive: true });
    await fsp.writeFile(
      path.join(claudeDir, "11111111-2222-4333-8444-555555555555.jsonl"),
      `${JSON.stringify({
        type: "user",
        sessionId: "11111111-2222-4333-8444-555555555555",
        uuid: "u-1",
        cwd: repoDir,
        timestamp: NOW_ISO,
        message: { role: "user", content: "Hello" },
      })}\n`,
    );

    const res = await handleOnboardingScanPayload(
      { consent: true, read_cli_history: false, scan_projects: false },
      { environmentId: "env-1", environmentLabel: "Mac", homeDir: fakeHome, env: {} },
    );
    expect(res.status).toBe(200);
    if ("schema_version" in res.body) {
      expect(res.body.recent_sessions).toEqual([]);
      expect(res.body.projects).toEqual([]);
    }
  });

  it("buildRedactedThreadExcerpt never exceeds maxBytes even on edge budgets", () => {
    const redactor = createSecretRedactor();
    const out = buildRedactedThreadExcerpt({
      rawGoal: "Goal ".repeat(200),
      rawFirstUserMessage: "First ".repeat(200),
      rawLastMessages: [
        { role: "user", text: "A".repeat(1000) },
        { role: "assistant", text: "Б".repeat(1000) },
        { role: "user", text: "🚀".repeat(500) },
      ],
      redactor,
      maxBytes: 2048,
    });
    expect(out.excerptBytes).toBeLessThanOrEqual(2048);
  });

  it("exports the scan, setup-scan and inventory routes", () => {
    expect(ONBOARDING_SCAN_PATH).toBe("/api/manager/onboarding/scan");
    expect(ONBOARDING_INVENTORY_PATH).toBe("/api/manager/onboarding/inventory");
    expect(onboardingRouteLayers).toHaveLength(3);
  });
});
