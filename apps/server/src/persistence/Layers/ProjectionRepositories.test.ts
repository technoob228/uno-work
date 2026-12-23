import { EventId, MessageId, ProjectId, ThreadId, ProviderInstanceId } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import { Effect, Layer, Option } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { SqlitePersistenceMemory } from "./Sqlite.ts";
import { ProjectionProjectRepositoryLive } from "./ProjectionProjects.ts";
import { ProjectionThreadActivityRepositoryLive } from "./ProjectionThreadActivities.ts";
import { ProjectionThreadRepositoryLive } from "./ProjectionThreads.ts";
import { ProjectionThreadMessageRepositoryLive } from "./ProjectionThreadMessages.ts";
import { ProjectionProjectRepository } from "../Services/ProjectionProjects.ts";
import { ProjectionThreadActivityRepository } from "../Services/ProjectionThreadActivities.ts";
import { ProjectionThreadRepository } from "../Services/ProjectionThreads.ts";
import { ProjectionThreadMessageRepository } from "../Services/ProjectionThreadMessages.ts";

const projectionRepositoriesLayer = it.layer(
  Layer.mergeAll(
    ProjectionProjectRepositoryLive.pipe(Layer.provideMerge(SqlitePersistenceMemory)),
    ProjectionThreadActivityRepositoryLive.pipe(Layer.provideMerge(SqlitePersistenceMemory)),
    ProjectionThreadRepositoryLive.pipe(Layer.provideMerge(SqlitePersistenceMemory)),
    ProjectionThreadMessageRepositoryLive.pipe(Layer.provideMerge(SqlitePersistenceMemory)),
    SqlitePersistenceMemory,
  ),
);

projectionRepositoriesLayer("Projection repositories", (it) => {
  it.effect("stores SQL NULL for missing project model options", () =>
    Effect.gen(function* () {
      const projects = yield* ProjectionProjectRepository;
      const sql = yield* SqlClient.SqlClient;

      yield* projects.upsert({
        projectId: ProjectId.make("project-null-options"),
        title: "Null options project",
        workspaceRoot: "/tmp/project-null-options",
        defaultModelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.4",
        },
        scripts: [],
        createdAt: "2026-03-24T00:00:00.000Z",
        updatedAt: "2026-03-24T00:00:00.000Z",
        deletedAt: null,
      });

      const rows = yield* sql<{
        readonly defaultModelSelection: string | null;
      }>`
        SELECT default_model_selection_json AS "defaultModelSelection"
        FROM projection_projects
        WHERE project_id = 'project-null-options'
      `;
      const row = rows[0];
      if (!row) {
        return yield* Effect.fail(new Error("Expected projection_projects row to exist."));
      }

      assert.strictEqual(
        row.defaultModelSelection,
        JSON.stringify({
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.4",
        }),
      );

      const persisted = yield* projects.getById({
        projectId: ProjectId.make("project-null-options"),
      });
      assert.deepStrictEqual(Option.getOrNull(persisted)?.defaultModelSelection, {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5.4",
      });
    }),
  );

  it.effect("stores JSON for thread model options", () =>
    Effect.gen(function* () {
      const threads = yield* ProjectionThreadRepository;
      const sql = yield* SqlClient.SqlClient;

      yield* threads.upsert({
        threadId: ThreadId.make("thread-null-options"),
        projectId: ProjectId.make("project-null-options"),
        title: "Null options thread",
        modelSelection: {
          instanceId: ProviderInstanceId.make("claudeAgent"),
          model: "claude-opus-4-6",
        },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        latestTurnId: null,
        createdAt: "2026-03-24T00:00:00.000Z",
        updatedAt: "2026-03-24T00:00:00.000Z",
        archivedAt: null,
        pinnedAt: null,
        latestUserMessageAt: null,
        pendingApprovalCount: 0,
        pendingUserInputCount: 0,
        hasActionableProposedPlan: 0,
        deletedAt: null,
      });

      const rows = yield* sql<{
        readonly modelSelection: string | null;
      }>`
        SELECT model_selection_json AS "modelSelection"
        FROM projection_threads
        WHERE thread_id = 'thread-null-options'
      `;
      const row = rows[0];
      if (!row) {
        return yield* Effect.fail(new Error("Expected projection_threads row to exist."));
      }

      assert.strictEqual(
        row.modelSelection,
        JSON.stringify({
          instanceId: ProviderInstanceId.make("claudeAgent"),
          model: "claude-opus-4-6",
        }),
      );

      const persisted = yield* threads.getById({
        threadId: ThreadId.make("thread-null-options"),
      });
      assert.deepStrictEqual(Option.getOrNull(persisted)?.modelSelection, {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        model: "claude-opus-4-6",
      });
    }),
  );

  it.effect("round-trips thread snooze columns (migration 043)", () =>
    Effect.gen(function* () {
      const threads = yield* ProjectionThreadRepository;
      const threadId = ThreadId.make("thread-snoozed");
      const row = {
        threadId,
        projectId: ProjectId.make("project-snoozed"),
        title: "Snoozed thread",
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
        runtimeMode: "full-access" as const,
        interactionMode: "default" as const,
        branch: null,
        worktreePath: null,
        latestTurnId: null,
        createdAt: "2026-09-13T00:00:00.000Z",
        updatedAt: "2026-09-13T00:00:00.000Z",
        archivedAt: null,
        pinnedAt: null,
        latestUserMessageAt: null,
        pendingApprovalCount: 0,
        pendingUserInputCount: 0,
        hasActionableProposedPlan: 0,
        deletedAt: null,
      };

      // Rows written without the snooze fields persist as NULL.
      yield* threads.upsert(row);
      const unsnoozed = Option.getOrNull(yield* threads.getById({ threadId }));
      assert.strictEqual(unsnoozed?.snoozedUntil, null);
      assert.strictEqual(unsnoozed?.snoozedAt, null);

      yield* threads.upsert({
        ...row,
        snoozedUntil: "2026-09-14T09:00:00.000Z",
        snoozedAt: "2026-09-13T12:00:00.000Z",
      });
      const snoozed = Option.getOrNull(yield* threads.getById({ threadId }));
      assert.strictEqual(snoozed?.snoozedUntil, "2026-09-14T09:00:00.000Z");
      assert.strictEqual(snoozed?.snoozedAt, "2026-09-13T12:00:00.000Z");
    }),
  );

  it.effect("round-trips thread settle columns (migration 045)", () =>
    Effect.gen(function* () {
      const threads = yield* ProjectionThreadRepository;
      const threadId = ThreadId.make("thread-settled");
      const row = {
        threadId,
        projectId: ProjectId.make("project-settled"),
        title: "Settled thread",
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
        runtimeMode: "full-access" as const,
        interactionMode: "default" as const,
        branch: null,
        worktreePath: null,
        latestTurnId: null,
        createdAt: "2026-09-14T00:00:00.000Z",
        updatedAt: "2026-09-14T00:00:00.000Z",
        archivedAt: null,
        pinnedAt: null,
        latestUserMessageAt: null,
        pendingApprovalCount: 0,
        pendingUserInputCount: 0,
        hasActionableProposedPlan: 0,
        deletedAt: null,
      };

      // Rows written without the settle fields persist as NULL.
      yield* threads.upsert(row);
      const neutral = Option.getOrNull(yield* threads.getById({ threadId }));
      assert.strictEqual(neutral?.settledOverride, null);
      assert.strictEqual(neutral?.settledAt, null);

      yield* threads.upsert({
        ...row,
        settledOverride: "settled",
        settledAt: "2026-09-14T12:00:00.000Z",
      });
      const settled = Option.getOrNull(yield* threads.getById({ threadId }));
      assert.strictEqual(settled?.settledOverride, "settled");
      assert.strictEqual(settled?.settledAt, "2026-09-14T12:00:00.000Z");
    }),
  );

  it.effect("round-trips the assistant role column (migration 048)", () =>
    Effect.gen(function* () {
      const threads = yield* ProjectionThreadRepository;
      const threadId = ThreadId.make("thread-assistant-chat");
      const row = {
        threadId,
        projectId: ProjectId.make("assistant-home"),
        title: "Assistant chat",
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
        runtimeMode: "full-access" as const,
        interactionMode: "default" as const,
        branch: null,
        worktreePath: null,
        latestTurnId: null,
        createdAt: "2026-09-24T00:00:00.000Z",
        updatedAt: "2026-09-24T00:00:00.000Z",
        archivedAt: null,
        pinnedAt: null,
        latestUserMessageAt: null,
        pendingApprovalCount: 0,
        pendingUserInputCount: 0,
        hasActionableProposedPlan: 0,
        deletedAt: null,
      };

      // Rows written before the role existed read back as a regular chat.
      yield* threads.upsert(row);
      assert.strictEqual(
        Option.getOrNull(yield* threads.getById({ threadId }))?.assistantRole,
        null,
      );

      yield* threads.upsert({ ...row, assistantRole: "chat" });
      assert.strictEqual(
        Option.getOrNull(yield* threads.getById({ threadId }))?.assistantRole,
        "chat",
      );
      const listed = yield* threads.listByProjectId({ projectId: row.projectId });
      assert.strictEqual(listed[0]?.assistantRole, "chat");
    }),
  );

  it.effect("round-trips agent-spawned thread and message columns (migration 044)", () =>
    Effect.gen(function* () {
      const threads = yield* ProjectionThreadRepository;
      const messages = yield* ProjectionThreadMessageRepository;
      const threadId = ThreadId.make("thread-agent-child");
      const parentThreadId = ThreadId.make("thread-agent-parent");
      const row = {
        threadId,
        projectId: ProjectId.make("project-agent"),
        title: "Agent child thread",
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
        runtimeMode: "full-access" as const,
        interactionMode: "default" as const,
        branch: null,
        worktreePath: null,
        latestTurnId: null,
        createdAt: "2026-09-14T00:00:00.000Z",
        updatedAt: "2026-09-14T00:00:00.000Z",
        archivedAt: null,
        pinnedAt: null,
        latestUserMessageAt: null,
        pendingApprovalCount: 0,
        pendingUserInputCount: 0,
        hasActionableProposedPlan: 0,
        deletedAt: null,
      };

      // Rows written without the new fields persist as NULL.
      yield* threads.upsert(row);
      const plain = Option.getOrNull(yield* threads.getById({ threadId }));
      assert.strictEqual(plain?.spawnedByThreadId, null);
      assert.strictEqual(plain?.controller, null);
      assert.strictEqual(plain?.controlChangedAt, null);
      assert.strictEqual(plain?.agentsClosedAt, null);

      yield* threads.upsert({
        ...row,
        spawnedByThreadId: parentThreadId,
        controller: "agent",
        controlChangedAt: "2026-09-14T01:00:00.000Z",
        agentsClosedAt: "2026-09-14T02:00:00.000Z",
      });
      const spawned = Option.getOrNull(yield* threads.getById({ threadId }));
      // "Don't let agents write here" (migration 049).
      assert.strictEqual(spawned?.agentsClosedAt, "2026-09-14T02:00:00.000Z");
      assert.strictEqual(spawned?.spawnedByThreadId, parentThreadId);
      assert.strictEqual(spawned?.controller, "agent");
      assert.strictEqual(spawned?.controlChangedAt, "2026-09-14T01:00:00.000Z");

      const message = {
        messageId: MessageId.make("message-agent-sent"),
        threadId,
        turnId: null,
        role: "user" as const,
        text: "from the parent agent",
        isStreaming: false,
        createdAt: "2026-09-14T00:00:01.000Z",
        updatedAt: "2026-09-14T00:00:01.000Z",
      };
      yield* messages.upsert(message);
      const humanMessage = Option.getOrNull(
        yield* messages.getByMessageId({ messageId: message.messageId }),
      );
      assert.strictEqual(humanMessage?.sentByThreadId, null);

      yield* messages.upsert({ ...message, sentByThreadId: parentThreadId });
      const listed = yield* messages.listByThreadId({ threadId });
      assert.strictEqual(listed[0]?.sentByThreadId, parentThreadId);
    }),
  );
  const makeIdentity = (canonicalKey: string, rootPath: string) => ({
    canonicalKey,
    locator: {
      source: "git-remote" as const,
      remoteName: "origin",
      remoteUrl: `https://${canonicalKey}.git`,
    },
    rootPath,
  });

  const seedProject = (projectId: string) =>
    Effect.gen(function* () {
      const projects = yield* ProjectionProjectRepository;
      yield* projects.upsert({
        projectId: ProjectId.make(projectId),
        title: projectId,
        workspaceRoot: `/tmp/${projectId}`,
        defaultModelSelection: null,
        scripts: [],
        createdAt: "2026-03-24T00:00:00.000Z",
        updatedAt: "2026-03-24T00:00:00.000Z",
        deletedAt: null,
      });
    });

  it.effect("starts with a null repository identity and stores one when resolved", () =>
    Effect.gen(function* () {
      const projects = yield* ProjectionProjectRepository;
      yield* seedProject("project-identity-fresh");

      const before = yield* projects.getRepositoryIdentity({
        projectId: ProjectId.make("project-identity-fresh"),
      });
      assert.strictEqual(Option.getOrNull(before)?.repositoryIdentity, null);

      const identity = makeIdentity("github.com/example/repo", "/tmp/project-identity-fresh");
      yield* projects.upsertRepositoryIdentity({
        projectId: ProjectId.make("project-identity-fresh"),
        repositoryIdentity: identity,
        resolvedAt: "2026-03-24T01:00:00.000Z",
      });

      const after = yield* projects.getRepositoryIdentity({
        projectId: ProjectId.make("project-identity-fresh"),
      });
      assert.deepStrictEqual(Option.getOrNull(after)?.repositoryIdentity, identity);
      assert.strictEqual(Option.getOrNull(after)?.resolvedAt, "2026-03-24T01:00:00.000Z");
    }),
  );

  it.effect("mirrors the canonical key into its own indexed column", () =>
    Effect.gen(function* () {
      const projects = yield* ProjectionProjectRepository;
      const sql = yield* SqlClient.SqlClient;
      yield* seedProject("project-identity-key");

      yield* projects.upsertRepositoryIdentity({
        projectId: ProjectId.make("project-identity-key"),
        repositoryIdentity: makeIdentity("github.com/example/keyed", "/tmp/project-identity-key"),
        resolvedAt: "2026-03-24T01:00:00.000Z",
      });

      const rows = yield* sql<{ readonly canonicalKey: string | null }>`
        SELECT repository_canonical_key AS "canonicalKey"
        FROM projection_projects
        WHERE project_id = 'project-identity-key'
      `;
      assert.strictEqual(rows[0]?.canonicalKey, "github.com/example/keyed");
    }),
  );

  // The invariant the whole cross-environment grouping rests on: a project that
  // momentarily fails to resolve keeps its previous answer. The projected-row
  // upsert is the realistic eraser — it runs on every `project.meta-updated`
  // and knows nothing about git.
  it.effect("keeps a stored identity when the projected project row is re-upserted", () =>
    Effect.gen(function* () {
      const projects = yield* ProjectionProjectRepository;
      yield* seedProject("project-identity-survives");

      const identity = makeIdentity(
        "github.com/example/survivor",
        "/tmp/project-identity-survives",
      );
      yield* projects.upsertRepositoryIdentity({
        projectId: ProjectId.make("project-identity-survives"),
        repositoryIdentity: identity,
        resolvedAt: "2026-03-24T01:00:00.000Z",
      });

      yield* projects.upsert({
        projectId: ProjectId.make("project-identity-survives"),
        title: "Renamed by a later event",
        workspaceRoot: "/tmp/project-identity-survives",
        defaultModelSelection: null,
        scripts: [],
        createdAt: "2026-03-24T00:00:00.000Z",
        updatedAt: "2026-03-24T02:00:00.000Z",
        deletedAt: null,
      });

      const after = yield* projects.getRepositoryIdentity({
        projectId: ProjectId.make("project-identity-survives"),
      });
      assert.deepStrictEqual(Option.getOrNull(after)?.repositoryIdentity, identity);
    }),
  );

  it.effect("ignores an identity written for a project that does not exist", () =>
    Effect.gen(function* () {
      const projects = yield* ProjectionProjectRepository;

      yield* projects.upsertRepositoryIdentity({
        projectId: ProjectId.make("project-identity-absent"),
        repositoryIdentity: makeIdentity("github.com/example/ghost", "/tmp/ghost"),
        resolvedAt: "2026-03-24T01:00:00.000Z",
      });

      const after = yield* projects.getRepositoryIdentity({
        projectId: ProjectId.make("project-identity-absent"),
      });
      assert.strictEqual(Option.isNone(after), true);
    }),
  );

  it.effect("lists identities for every project, resolved or not", () =>
    Effect.gen(function* () {
      const projects = yield* ProjectionProjectRepository;
      yield* seedProject("project-identity-list-a");
      yield* seedProject("project-identity-list-b");
      yield* projects.upsertRepositoryIdentity({
        projectId: ProjectId.make("project-identity-list-a"),
        repositoryIdentity: makeIdentity("github.com/example/listed", "/tmp/listed"),
        resolvedAt: "2026-03-24T01:00:00.000Z",
      });

      const rows = yield* projects.listRepositoryIdentities();
      const byId = new Map(rows.map((row) => [row.projectId, row.repositoryIdentity] as const));
      assert.strictEqual(
        byId.get(ProjectId.make("project-identity-list-a"))?.canonicalKey,
        "github.com/example/listed",
      );
      assert.strictEqual(byId.has(ProjectId.make("project-identity-list-b")), true);
      assert.strictEqual(byId.get(ProjectId.make("project-identity-list-b")), null);
    }),
  );

  it.effect(
    "lists only user-input lifecycle activities in the same order as listByThreadId",
    () =>
      Effect.gen(function* () {
        const activities = yield* ProjectionThreadActivityRepository;
        const threadId = ThreadId.make("thread-user-input-filter");
        const otherThreadId = ThreadId.make("thread-user-input-other");

        const rows = [
          {
            activityId: EventId.make("act-ui-seq-2"),
            threadId,
            turnId: null,
            tone: "info" as const,
            kind: "user-input.resolved",
            summary: "Resolved",
            payload: { requestId: "req-1" },
            sequence: 2,
            createdAt: "2026-04-01T00:00:02.000Z",
          },
          {
            activityId: EventId.make("act-ui-unseq"),
            threadId,
            turnId: null,
            tone: "info" as const,
            kind: "user-input.requested",
            summary: "Requested",
            payload: { requestId: "req-1" },
            createdAt: "2026-04-01T00:00:05.000Z",
          },
          {
            activityId: EventId.make("act-ui-seq-1"),
            threadId,
            turnId: null,
            tone: "error" as const,
            kind: "provider.user-input.respond.failed",
            summary: "Failed",
            payload: { requestId: "req-2", detail: "stale pending user-input request" },
            sequence: 1,
            createdAt: "2026-04-01T00:00:01.000Z",
          },
          {
            activityId: EventId.make("act-other-kind-tool"),
            threadId,
            turnId: null,
            tone: "tool" as const,
            kind: "tool.completed",
            summary: "Tool",
            payload: { requestId: "req-1" },
            sequence: 3,
            createdAt: "2026-04-01T00:00:03.000Z",
          },
          {
            activityId: EventId.make("act-other-kind-approval"),
            threadId,
            turnId: null,
            tone: "approval" as const,
            kind: "approval.requested",
            summary: "Approval",
            payload: { requestId: "req-3" },
            sequence: 4,
            createdAt: "2026-04-01T00:00:04.000Z",
          },
          {
            activityId: EventId.make("act-other-thread"),
            threadId: otherThreadId,
            turnId: null,
            tone: "info" as const,
            kind: "user-input.requested",
            summary: "Other thread",
            payload: { requestId: "req-other" },
            sequence: 1,
            createdAt: "2026-04-01T00:00:01.000Z",
          },
        ];

        for (const row of rows) {
          yield* activities.upsert(row);
        }

        const all = yield* activities.listByThreadId({ threadId });
        const narrow = yield* activities.listUserInputByThreadId({ threadId });
        const expected = all.filter(
          (row) =>
            row.kind === "user-input.requested" ||
            row.kind === "user-input.resolved" ||
            row.kind === "provider.user-input.respond.failed",
        );

        assert.deepStrictEqual(narrow, expected);
        assert.deepStrictEqual(
          narrow.map((row) => row.activityId),
          [
            EventId.make("act-ui-unseq"),
            EventId.make("act-ui-seq-1"),
            EventId.make("act-ui-seq-2"),
          ],
        );
      }),
  );

  it.effect(
    "reads latest user message timestamp regardless of insertion order or later assistant messages",
    () =>
      Effect.gen(function* () {
        const messages = yield* ProjectionThreadMessageRepository;
        const threadId = ThreadId.make("thread-latest-user-msg");
        const emptyThreadId = ThreadId.make("thread-latest-user-msg-empty");
        const otherThreadId = ThreadId.make("thread-latest-user-msg-other");

        yield* messages.upsert({
          messageId: MessageId.make("msg-latest-u1"),
          threadId,
          turnId: null,
          role: "user",
          text: "later timestamp inserted first",
          isStreaming: false,
          createdAt: "2026-04-01T00:30:00.000Z",
          updatedAt: "2026-04-01T00:30:00.000Z",
        });
        yield* messages.upsert({
          messageId: MessageId.make("msg-latest-u2"),
          threadId,
          turnId: null,
          role: "user",
          text: "earlier timestamp inserted second",
          isStreaming: false,
          createdAt: "2026-04-01T00:10:00.000Z",
          updatedAt: "2026-04-01T00:10:00.000Z",
        });
        yield* messages.upsert({
          messageId: MessageId.make("msg-latest-a1"),
          threadId,
          turnId: null,
          role: "assistant",
          text: "newer assistant message",
          isStreaming: false,
          createdAt: "2026-04-01T00:50:00.000Z",
          updatedAt: "2026-04-01T00:50:00.000Z",
        });
        yield* messages.upsert({
          messageId: MessageId.make("msg-latest-other"),
          threadId: otherThreadId,
          turnId: null,
          role: "user",
          text: "newer user message in another thread",
          isStreaming: false,
          createdAt: "2026-04-01T01:00:00.000Z",
          updatedAt: "2026-04-01T01:00:00.000Z",
        });
        yield* messages.upsert({
          messageId: MessageId.make("msg-empty-assistant"),
          threadId: emptyThreadId,
          turnId: null,
          role: "assistant",
          text: "only assistant",
          isStreaming: false,
          createdAt: "2026-04-01T00:20:00.000Z",
          updatedAt: "2026-04-01T00:20:00.000Z",
        });

        assert.strictEqual(
          yield* messages.getLatestUserMessageAtByThreadId({ threadId }),
          "2026-04-01T00:30:00.000Z",
        );
        assert.strictEqual(
          yield* messages.getLatestUserMessageAtByThreadId({ threadId: emptyThreadId }),
          null,
        );
      }),
  );
});
