import {
  CommandId,
  CorrelationId,
  EventId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  TurnId,
} from "@t3tools/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { ServerConfig } from "../../config.ts";
import { OrchestrationEventStoreLive } from "../../persistence/Layers/OrchestrationEventStore.ts";
import { ProjectionThreadActivityRepositoryLive } from "../../persistence/Layers/ProjectionThreadActivities.ts";
import { ProjectionThreadMessageRepositoryLive } from "../../persistence/Layers/ProjectionThreadMessages.ts";
import { SqlitePersistenceMemory } from "../../persistence/Layers/Sqlite.ts";
import { OrchestrationEventStore } from "../../persistence/Services/OrchestrationEventStore.ts";
import {
  ProjectionThreadActivityRepository,
  type ProjectionThreadActivity,
} from "../../persistence/Services/ProjectionThreadActivities.ts";
import {
  ProjectionThreadMessageRepository,
  type ProjectionThreadMessage,
} from "../../persistence/Services/ProjectionThreadMessages.ts";
import { OrchestrationProjectionPipeline } from "../Services/ProjectionPipeline.ts";
import { OrchestrationProjectionPipelineLive } from "./ProjectionPipeline.ts";

const ShellSummaryTestLayer = Layer.mergeAll(
  OrchestrationProjectionPipelineLive,
  ProjectionThreadActivityRepositoryLive,
  ProjectionThreadMessageRepositoryLive,
).pipe(
  Layer.provideMerge(OrchestrationEventStoreLive),
  Layer.provideMerge(
    ServerConfig.layerTest(process.cwd(), { prefix: "t3-projection-shell-summary-test-" }),
  ),
  Layer.provideMerge(SqlitePersistenceMemory),
  Layer.provideMerge(NodeServices.layer),
);

function referenceLatestUserMessageAt(
  messages: ReadonlyArray<ProjectionThreadMessage>,
): string | null {
  return (
    messages
      .filter((message) => message.role === "user")
      .map((message) => message.createdAt)
      .toSorted()
      .at(-1) ?? null
  );
}

function referencePendingUserInputCount(
  activities: ReadonlyArray<ProjectionThreadActivity>,
): number {
  const openRequestIds = new Set<string>();
  const ordered = [...activities].toSorted(
    (left, right) =>
      left.createdAt.localeCompare(right.createdAt) ||
      left.activityId.localeCompare(right.activityId),
  );
  for (const activity of ordered) {
    const payload =
      typeof activity.payload === "object" && activity.payload !== null
        ? (activity.payload as Record<string, unknown>)
        : null;
    const requestId = typeof payload?.requestId === "string" ? payload.requestId : null;
    if (requestId === null) {
      continue;
    }
    const detail = typeof payload?.detail === "string" ? payload.detail.toLowerCase() : null;
    if (activity.kind === "user-input.requested") {
      openRequestIds.add(requestId);
    } else if (activity.kind === "user-input.resolved") {
      openRequestIds.delete(requestId);
    } else if (
      activity.kind === "provider.user-input.respond.failed" &&
      detail !== null &&
      (detail.includes("stale pending user-input request") ||
        detail.includes("unknown pending user-input request"))
    ) {
      openRequestIds.delete(requestId);
    }
  }
  return openRequestIds.size;
}

it.layer(ShellSummaryTestLayer)("OrchestrationProjectionPipeline shell summary", (it) => {
  it.effect(
    "matches full-scan pending user-input count and latest user message across thread shapes",
    () =>
      Effect.gen(function* () {
        const projectionPipeline = yield* OrchestrationProjectionPipeline;
        const eventStore = yield* OrchestrationEventStore;
        const activityRepo = yield* ProjectionThreadActivityRepository;
        const messageRepo = yield* ProjectionThreadMessageRepository;
        const sql = yield* SqlClient.SqlClient;

        let seq = 0;
        const appendAndProject = (event: Parameters<typeof eventStore.append>[0]) =>
          eventStore
            .append(event)
            .pipe(Effect.flatMap((savedEvent) => projectionPipeline.projectEvent(savedEvent)));

        const projectId = ProjectId.make("project-shell-parity");
        yield* appendAndProject({
          type: "project.created",
          eventId: EventId.make(`evt-parity-${++seq}`),
          aggregateKind: "project",
          aggregateId: projectId,
          occurredAt: "2026-04-01T00:00:00.000Z",
          commandId: CommandId.make(`cmd-parity-${seq}`),
          causationEventId: null,
          correlationId: CorrelationId.make(`cmd-parity-${seq}`),
          metadata: {},
          payload: {
            projectId,
            title: "Shell Parity",
            workspaceRoot: "/tmp/project-shell-parity",
            defaultModelSelection: null,
            scripts: [],
            createdAt: "2026-04-01T00:00:00.000Z",
            updatedAt: "2026-04-01T00:00:00.000Z",
          },
        });

        const createThread = (id: string) =>
          appendAndProject({
            type: "thread.created",
            eventId: EventId.make(`evt-parity-${++seq}`),
            aggregateKind: "thread",
            aggregateId: ThreadId.make(id),
            occurredAt: "2026-04-01T00:00:01.000Z",
            commandId: CommandId.make(`cmd-parity-${seq}`),
            causationEventId: null,
            correlationId: CorrelationId.make(`cmd-parity-${seq}`),
            metadata: {},
            payload: {
              threadId: ThreadId.make(id),
              projectId,
              title: id,
              modelSelection: {
                instanceId: ProviderInstanceId.make("codex"),
                model: "gpt-5.4",
              },
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: null,
              createdAt: "2026-04-01T00:00:01.000Z",
              updatedAt: "2026-04-01T00:00:01.000Z",
            },
          });

        const triggerSummaryRefresh = (id: string, occurredAt: string) =>
          appendAndProject({
            type: "thread.session-set",
            eventId: EventId.make(`evt-parity-${++seq}`),
            aggregateKind: "thread",
            aggregateId: ThreadId.make(id),
            occurredAt,
            commandId: CommandId.make(`cmd-parity-${seq}`),
            causationEventId: null,
            correlationId: CorrelationId.make(`cmd-parity-${seq}`),
            metadata: {},
            payload: {
              threadId: ThreadId.make(id),
              session: {
                threadId: ThreadId.make(id),
                status: "ready",
                providerName: "codex",
                runtimeMode: "full-access",
                activeTurnId: null,
                lastError: null,
                updatedAt: occurredAt,
              },
            },
          });

        const scenarios: ReadonlyArray<{
          readonly threadId: string;
          readonly expectedPending: number;
          readonly expectedLatestUserAt: string | null;
          readonly messages: ReadonlyArray<{
            readonly id: string;
            readonly role: "user" | "assistant" | "system";
            readonly createdAt: string;
          }>;
          readonly activities: ReadonlyArray<{
            readonly id: string;
            readonly kind: string;
            readonly payload: Record<string, unknown>;
            readonly createdAt: string;
            readonly sequence?: number | null;
          }>;
        }> = [
          {
            threadId: "thread-parity-open",
            expectedPending: 1,
            expectedLatestUserAt: "2026-04-01T01:00:00.000Z",
            messages: [
              { id: "msg-open-1", role: "user", createdAt: "2026-04-01T01:00:00.000Z" },
              { id: "msg-open-2", role: "assistant", createdAt: "2026-04-01T01:05:00.000Z" },
            ],
            activities: [
              {
                id: "act-open-tool",
                kind: "tool.completed",
                payload: { requestId: "ignore-me" },
                createdAt: "2026-04-01T01:00:01.000Z",
              },
              {
                id: "act-open-req",
                kind: "user-input.requested",
                payload: { requestId: "req-open-1" },
                createdAt: "2026-04-01T01:00:02.000Z",
              },
            ],
          },
          {
            threadId: "thread-parity-answered",
            expectedPending: 0,
            expectedLatestUserAt: "2026-04-01T02:00:00.000Z",
            messages: [
              { id: "msg-ans-1", role: "user", createdAt: "2026-04-01T02:00:00.000Z" },
            ],
            activities: [
              {
                id: "act-ans-req",
                kind: "user-input.requested",
                payload: { requestId: "req-ans-1" },
                createdAt: "2026-04-01T02:00:01.000Z",
              },
              {
                id: "act-ans-res",
                kind: "user-input.resolved",
                payload: { requestId: "req-ans-1" },
                createdAt: "2026-04-01T02:00:05.000Z",
              },
            ],
          },
          {
            threadId: "thread-parity-failed-respond",
            expectedPending: 1,
            expectedLatestUserAt: "2026-04-01T03:00:00.000Z",
            messages: [
              { id: "msg-fail-1", role: "user", createdAt: "2026-04-01T03:00:00.000Z" },
            ],
            activities: [
              {
                id: "act-fail-req-stale",
                kind: "user-input.requested",
                payload: { requestId: "req-fail-stale" },
                createdAt: "2026-04-01T03:00:01.000Z",
              },
              {
                id: "act-fail-res-stale",
                kind: "provider.user-input.respond.failed",
                payload: {
                  requestId: "req-fail-stale",
                  detail: "Stale pending user-input request already expired",
                },
                createdAt: "2026-04-01T03:00:02.000Z",
              },
              {
                id: "act-fail-req-unknown",
                kind: "user-input.requested",
                payload: { requestId: "req-fail-unknown" },
                createdAt: "2026-04-01T03:00:03.000Z",
              },
              {
                id: "act-fail-res-unknown",
                kind: "provider.user-input.respond.failed",
                payload: {
                  requestId: "req-fail-unknown",
                  detail: "Unknown pending user-input request",
                },
                createdAt: "2026-04-01T03:00:04.000Z",
              },
              {
                id: "act-fail-req-transient",
                kind: "user-input.requested",
                payload: { requestId: "req-fail-transient" },
                createdAt: "2026-04-01T03:00:05.000Z",
              },
              {
                id: "act-fail-res-transient",
                kind: "provider.user-input.respond.failed",
                payload: {
                  requestId: "req-fail-transient",
                  detail: "temporary socket disconnect",
                },
                createdAt: "2026-04-01T03:00:06.000Z",
              },
            ],
          },
          {
            threadId: "thread-parity-multiple",
            expectedPending: 2,
            expectedLatestUserAt: "2026-04-01T04:00:00.000Z",
            messages: [
              { id: "msg-multi-1", role: "user", createdAt: "2026-04-01T04:00:00.000Z" },
            ],
            activities: [
              {
                id: "act-multi-1-req",
                kind: "user-input.requested",
                payload: { requestId: "req-m-1" },
                createdAt: "2026-04-01T04:00:01.000Z",
              },
              {
                id: "act-multi-2-req",
                kind: "user-input.requested",
                payload: { requestId: "req-m-2" },
                createdAt: "2026-04-01T04:00:02.000Z",
              },
              {
                id: "act-multi-1-res",
                kind: "user-input.resolved",
                payload: { requestId: "req-m-1" },
                createdAt: "2026-04-01T04:00:03.000Z",
              },
              {
                id: "act-multi-3-req",
                kind: "user-input.requested",
                payload: { requestId: "req-m-3" },
                createdAt: "2026-04-01T04:00:04.000Z",
              },
              {
                id: "act-multi-4-approval",
                kind: "approval.requested",
                payload: { requestId: "req-approval-only" },
                createdAt: "2026-04-01T04:00:05.000Z",
              },
            ],
          },
          {
            threadId: "thread-parity-none",
            expectedPending: 0,
            expectedLatestUserAt: null,
            messages: [
              { id: "msg-none-1", role: "system", createdAt: "2026-04-01T05:00:00.000Z" },
              { id: "msg-none-2", role: "assistant", createdAt: "2026-04-01T05:00:10.000Z" },
            ],
            activities: [
              {
                id: "act-none-1",
                kind: "context-window.updated",
                payload: { usedTokens: 100 },
                createdAt: "2026-04-01T05:00:05.000Z",
              },
            ],
          },
          {
            threadId: "thread-parity-unordered-messages",
            expectedPending: 0,
            expectedLatestUserAt: "2026-04-01T06:30:00.000Z",
            messages: [
              { id: "msg-unord-1", role: "user", createdAt: "2026-04-01T06:30:00.000Z" },
              { id: "msg-unord-2", role: "user", createdAt: "2026-04-01T06:10:00.000Z" },
              { id: "msg-unord-3", role: "assistant", createdAt: "2026-04-01T06:50:00.000Z" },
              { id: "msg-unord-4", role: "user", createdAt: "2026-04-01T06:20:00.000Z" },
            ],
            activities: [],
          },
        ];

        for (const scenario of scenarios) {
          yield* createThread(scenario.threadId);
          for (const msg of scenario.messages) {
            yield* messageRepo.upsert({
              messageId: MessageId.make(msg.id),
              threadId: ThreadId.make(scenario.threadId),
              turnId: null,
              role: msg.role,
              text: msg.id,
              isStreaming: false,
              createdAt: msg.createdAt,
              updatedAt: msg.createdAt,
            });
          }
          for (const act of scenario.activities) {
            yield* activityRepo.upsert({
              activityId: EventId.make(act.id),
              threadId: ThreadId.make(scenario.threadId),
              turnId: null,
              tone: "info",
              kind: act.kind,
              summary: act.kind,
              payload: act.payload,
              ...(act.sequence != null ? { sequence: act.sequence } : {}),
              createdAt: act.createdAt,
            });
          }

          yield* triggerSummaryRefresh(scenario.threadId, "2026-04-01T09:00:00.000Z");

          const allMessages = yield* messageRepo.listByThreadId({
            threadId: ThreadId.make(scenario.threadId),
          });
          const allActivities = yield* activityRepo.listByThreadId({
            threadId: ThreadId.make(scenario.threadId),
          });
          const rows = yield* sql<{
            readonly latestUserMessageAt: string | null;
            readonly pendingUserInputCount: number;
          }>`
            SELECT
              latest_user_message_at AS "latestUserMessageAt",
              pending_user_input_count AS "pendingUserInputCount"
            FROM projection_threads
            WHERE thread_id = ${scenario.threadId}
          `;

          assert.strictEqual(rows.length, 1, scenario.threadId);
          assert.strictEqual(
            rows[0]?.pendingUserInputCount,
            referencePendingUserInputCount(allActivities),
            `${scenario.threadId}: pendingUserInputCount vs reference`,
          );
          assert.strictEqual(
            rows[0]?.pendingUserInputCount,
            scenario.expectedPending,
            `${scenario.threadId}: pendingUserInputCount vs expected`,
          );
          assert.strictEqual(
            rows[0]?.latestUserMessageAt,
            referenceLatestUserMessageAt(allMessages),
            `${scenario.threadId}: latestUserMessageAt vs reference`,
          );
          assert.strictEqual(
            rows[0]?.latestUserMessageAt,
            scenario.expectedLatestUserAt,
            `${scenario.threadId}: latestUserMessageAt vs expected`,
          );
        }
      }),
  );

  it.effect(
    "refreshes thread shell summary quickly on a 60,000-activity thread with ~2KB payloads",
    () =>
      Effect.gen(function* () {
        const projectionPipeline = yield* OrchestrationProjectionPipeline;
        const eventStore = yield* OrchestrationEventStore;
        const sql = yield* SqlClient.SqlClient;

        const projectId = ProjectId.make("project-shell-perf");
        const threadId = ThreadId.make("thread-shell-perf-60k");
        const createdAt = "2026-04-02T00:00:00.000Z";

        const appendAndProject = (event: Parameters<typeof eventStore.append>[0]) =>
          eventStore
            .append(event)
            .pipe(Effect.flatMap((savedEvent) => projectionPipeline.projectEvent(savedEvent)));

        yield* appendAndProject({
          type: "project.created",
          eventId: EventId.make("evt-perf-1"),
          aggregateKind: "project",
          aggregateId: projectId,
          occurredAt: createdAt,
          commandId: CommandId.make("cmd-perf-1"),
          causationEventId: null,
          correlationId: CorrelationId.make("cmd-perf-1"),
          metadata: {},
          payload: {
            projectId,
            title: "Perf Project",
            workspaceRoot: "/tmp/project-shell-perf",
            defaultModelSelection: null,
            scripts: [],
            createdAt,
            updatedAt: createdAt,
          },
        });

        yield* appendAndProject({
          type: "thread.created",
          eventId: EventId.make("evt-perf-2"),
          aggregateKind: "thread",
          aggregateId: threadId,
          occurredAt: createdAt,
          commandId: CommandId.make("cmd-perf-2"),
          causationEventId: null,
          correlationId: CorrelationId.make("cmd-perf-2"),
          metadata: {},
          payload: {
            threadId,
            projectId,
            title: "Perf Thread",
            modelSelection: {
              instanceId: ProviderInstanceId.make("codex"),
              model: "gpt-5.4",
            },
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdAt,
            updatedAt: createdAt,
          },
        });

        // Bulk-insert 60,000 activities (~2KB payload each) and a few messages in one transaction.
        const largePayload = JSON.stringify({
          detail: "a".repeat(1980),
        });
        const distribution: ReadonlyArray<readonly [kind: string, count: number]> = [
          ["context-window.updated", 14_500],
          ["task.progress", 14_100],
          ["task.started", 11_200],
          ["task.completed", 11_200],
          ["tool.completed", 8_997],
        ];
        const userInputRows: ReadonlyArray<
          readonly [id: string, kind: string, payload: string, createdAt: string]
        > = [
          [
            "act-perf-ui-1",
            "user-input.requested",
            JSON.stringify({ requestId: "req-perf-resolved" }),
            "2026-04-02T00:10:00.000Z",
          ],
          [
            "act-perf-ui-2",
            "user-input.resolved",
            JSON.stringify({ requestId: "req-perf-resolved" }),
            "2026-04-02T00:10:05.000Z",
          ],
          [
            "act-perf-ui-3",
            "user-input.requested",
            JSON.stringify({ requestId: "req-perf-open" }),
            "2026-04-02T00:10:10.000Z",
          ],
        ];

        const batchSize = 500;
        yield* sql.withTransaction(
          Effect.gen(function* () {
            yield* sql`
              INSERT INTO projection_thread_messages (
                message_id, thread_id, turn_id, role, text, is_streaming, created_at, updated_at
              ) VALUES
                ('msg-perf-1', ${threadId}, NULL, 'user', 'first', 0, '2026-04-02T00:01:00.000Z', '2026-04-02T00:01:00.000Z'),
                ('msg-perf-2', ${threadId}, NULL, 'assistant', 'reply', 0, '2026-04-02T00:09:00.000Z', '2026-04-02T00:09:00.000Z'),
                ('msg-perf-3', ${threadId}, NULL, 'user', 'second', 0, '2026-04-02T00:05:00.000Z', '2026-04-02T00:05:00.000Z')
            `;

            let index = 0;
            for (const [kind, count] of distribution) {
              let remaining = count;
              while (remaining > 0) {
                const chunk = Math.min(batchSize, remaining);
                const rows = Array.from({ length: chunk }, () => {
                  const current = index++;
                  return {
                    activity_id: `act-perf-${current}`,
                    thread_id: threadId,
                    turn_id: null,
                    tone: "info",
                    kind,
                    summary: kind,
                    payload_json: largePayload,
                    sequence: current,
                    created_at: "2026-04-02T00:02:00.000Z",
                  };
                });
                yield* sql`INSERT INTO projection_thread_activities ${sql.insert(rows)}`;
                remaining -= chunk;
              }
            }

            for (const [activityId, kind, payloadJson, at] of userInputRows) {
              yield* sql`
                INSERT INTO projection_thread_activities (
                  activity_id, thread_id, turn_id, tone, kind, summary, payload_json, sequence, created_at
                ) VALUES (
                  ${activityId}, ${threadId}, NULL, 'info', ${kind}, ${kind}, ${payloadJson}, ${index++}, ${at}
                )
              `;
            }
          }),
        );

        const countRows = yield* sql<{ readonly count: number }>`
          SELECT COUNT(*) AS count
          FROM projection_thread_activities
          WHERE thread_id = ${threadId}
        `;
        assert.strictEqual(countRows[0]?.count, 60_000);

        const sessionEvent = yield* eventStore.append({
          type: "thread.session-set",
          eventId: EventId.make("evt-perf-session"),
          aggregateKind: "thread",
          aggregateId: threadId,
          occurredAt: "2026-04-02T00:11:00.000Z",
          commandId: CommandId.make("cmd-perf-session"),
          causationEventId: null,
          correlationId: CorrelationId.make("cmd-perf-session"),
          metadata: {},
          payload: {
            threadId,
            session: {
              threadId,
              status: "ready",
              providerName: "codex",
              runtimeMode: "full-access",
              activeTurnId: TurnId.make("turn-perf-1"),
              lastError: null,
              updatedAt: "2026-04-02T00:11:00.000Z",
            },
          },
        });

        // Warm up prepared statements after bulk insert so the timed refresh
        // measures steady-state summary cost rather than first-compile or GC jitter.
        yield* projectionPipeline.projectEvent(sessionEvent);

        const startedAt = performance.now();
        yield* projectionPipeline.projectEvent(sessionEvent);
        const elapsedMs = performance.now() - startedAt;

        const summaryRows = yield* sql<{
          readonly latestUserMessageAt: string | null;
          readonly pendingUserInputCount: number;
        }>`
          SELECT
            latest_user_message_at AS "latestUserMessageAt",
            pending_user_input_count AS "pendingUserInputCount"
          FROM projection_threads
          WHERE thread_id = ${threadId}
        `;

        assert.deepEqual(summaryRows, [
          {
            latestUserMessageAt: "2026-04-02T00:05:00.000Z",
            pendingUserInputCount: 1,
          },
        ]);
        // Generous ceiling to avoid CI flakiness while still catching a full
        // 60k-row activity decode regression (which takes >1.4s even in memory).
        assert.isBelow(
          elapsedMs,
          500,
          `Expected shell summary refresh on 60,000 activities to stay well below full-scan cost, took ${elapsedMs.toFixed(1)}ms`,
        );
      }),
    { timeout: 30_000 },
  );
});
