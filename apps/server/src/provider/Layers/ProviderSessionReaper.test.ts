import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  ASSISTANT_PROJECT_ID,
  type OrchestrationCommand,
  type OrchestrationCommandOrigin,
  ProjectId,
  ThreadId,
  TurnId,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@t3tools/contracts";
import { Effect, Exit, Layer, ManagedRuntime, Option, Scope, Stream } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

import { OrchestrationEngineService } from "../../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../../orchestration/Services/ProjectionSnapshotQuery.ts";
import { SqlitePersistenceMemory } from "../../persistence/Layers/Sqlite.ts";
import { ProviderSessionRuntimeRepositoryLive } from "../../persistence/Layers/ProviderSessionRuntime.ts";
import { ProviderSessionRuntimeRepository } from "../../persistence/Services/ProviderSessionRuntime.ts";
import { ProviderValidationError } from "../Errors.ts";
import { ProviderSessionReaper } from "../Services/ProviderSessionReaper.ts";
import { ProviderService, type ProviderServiceShape } from "../Services/ProviderService.ts";
import { ProviderSessionDirectoryLive } from "./ProviderSessionDirectory.ts";
import { recordRuntimeEvent, resetSessionActivity } from "../sessionActivity.ts";
import { makeProviderSessionReaperLive } from "./ProviderSessionReaper.ts";

const defaultModelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5-codex",
} as const;

async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 2_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  const poll = async (): Promise<void> => {
    if (await predicate()) {
      return;
    }
    if (Date.now() >= deadline) {
      throw new Error("Timed out waiting for expectation.");
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
    return poll();
  };

  return poll();
}

const unsupported = () => Effect.die(new Error("Unsupported provider call in test")) as never;

function makeReadModel(
  threads: ReadonlyArray<{
    readonly id: ThreadId;
    readonly assistantRole?: "chat" | "spawned";
    readonly projectId?: ProjectId;
    readonly hasPendingApprovals?: boolean;
    readonly session: {
      readonly threadId: ThreadId;
      readonly status: "starting" | "running" | "ready" | "interrupted" | "stopped" | "error";
      readonly providerName: "codex" | "claudeAgent";
      readonly runtimeMode: "approval-required" | "full-access" | "auto-accept-edits";
      readonly activeTurnId: TurnId | null;
      readonly lastError: string | null;
      readonly updatedAt: string;
    } | null;
  }>,
) {
  const now = new Date().toISOString();
  const projectId = ProjectId.make("project-provider-session-reaper");

  return {
    snapshotSequence: 0,
    updatedAt: now,
    projects: [
      {
        id: projectId,
        title: "Provider Reaper Project",
        workspaceRoot: "/tmp/provider-reaper-project",
        defaultModelSelection,
        scripts: [],
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      },
    ],
    threads: threads.map((thread) => ({
      id: thread.id,
      projectId: thread.projectId ?? projectId,
      ...(thread.assistantRole ? { assistantRole: thread.assistantRole } : {}),
      title: `Thread ${thread.id}`,
      modelSelection: defaultModelSelection,
      interactionMode: "default" as const,
      runtimeMode: "full-access" as const,
      branch: null,
      worktreePath: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      pinnedAt: null,
      latestUserMessageAt: null,
      hasPendingApprovals: thread.hasPendingApprovals ?? false,
      hasPendingUserInput: false,
      hasActionableProposedPlan: false,
      latestTurn: null,
      messages: [],
      session: thread.session,
      activities: [],
      proposedPlans: [],
      checkpoints: [],
      deletedAt: null,
    })),
  };
}

describe("ProviderSessionReaper", () => {
  let runtime: ManagedRuntime.ManagedRuntime<
    ProviderSessionReaper | ProviderSessionRuntimeRepository,
    unknown
  > | null = null;
  let scope: Scope.Closeable | null = null;

  afterEach(async () => {
    resetSessionActivity();
    if (scope) {
      await Effect.runPromise(Scope.close(scope, Exit.void));
    }
    scope = null;
    if (runtime) {
      await runtime.dispose();
    }
    runtime = null;
  });

  async function createHarness(input: {
    readonly readModel: ReturnType<typeof makeReadModel>;
    readonly activeTurnThresholdMs?: number;
    readonly assistantInactivityThresholdMs?: number;
    readonly stopSessionImplementation?: (input: {
      readonly threadId: ThreadId;
    }) => ReturnType<ProviderServiceShape["stopSession"]>;
  }) {
    const stoppedThreadIds = new Set<ThreadId>();
    const dispatchedCommands: Array<OrchestrationCommand> = [];
    const stopSession = vi.fn<ProviderServiceShape["stopSession"]>(
      (request) =>
        (input.stopSessionImplementation
          ? input.stopSessionImplementation(request)
          : Effect.sync(() => {
              stoppedThreadIds.add(request.threadId);
            })) as ReturnType<ProviderServiceShape["stopSession"]>,
    );

    const providerService: ProviderServiceShape = {
      startSession: () => unsupported(),
      sendTurn: () => unsupported(),
      interruptTurn: () => unsupported(),
      respondToRequest: () => unsupported(),
      reviveSession: () => Effect.void,
      respondToUserInput: () => unsupported(),
      stopSession,
      listSessions: () => Effect.succeed([]),
      getCapabilities: () => Effect.succeed({ sessionModelSwitch: "in-session" }),
      getInstanceInfo: (instanceId) => {
        const driverKind = ProviderDriverKind.make(String(instanceId));
        return Effect.succeed({
          instanceId,
          driverKind,
          displayName: undefined,
          enabled: true,
          continuationIdentity: {
            driverKind,
            continuationKey: `${driverKind}:instance:${instanceId}`,
          },
        });
      },
      rollbackConversation: () => unsupported(),
      streamEvents: Stream.empty,
    };
    const dispatchOrigins: Array<OrchestrationCommandOrigin | undefined> = [];
    const dispatch = vi.fn(
      (command: OrchestrationCommand, options?: { readonly origin?: OrchestrationCommandOrigin }) =>
        Effect.sync(() => {
          dispatchedCommands.push(command);
          dispatchOrigins.push(options?.origin);
          return { sequence: dispatchedCommands.length };
        }),
    );

    const runtimeRepositoryLayer = ProviderSessionRuntimeRepositoryLive.pipe(
      Layer.provide(SqlitePersistenceMemory),
    );
    const providerSessionDirectoryLayer = ProviderSessionDirectoryLive.pipe(
      Layer.provide(runtimeRepositoryLayer),
    );
    const reaperOptions = {
      inactivityThresholdMs: 1_000,
      sweepIntervalMs: 60_000,
      ...(input.activeTurnThresholdMs == null
        ? {}
        : { activeTurnThresholdMs: input.activeTurnThresholdMs }),
      ...(input.assistantInactivityThresholdMs == null
        ? {}
        : { assistantInactivityThresholdMs: input.assistantInactivityThresholdMs }),
    };
    const layer = makeProviderSessionReaperLive(reaperOptions).pipe(
      Layer.provideMerge(providerSessionDirectoryLayer),
      Layer.provideMerge(runtimeRepositoryLayer),
      Layer.provideMerge(Layer.succeed(ProviderService, providerService)),
      Layer.provideMerge(
        Layer.succeed(ProjectionSnapshotQuery, {
          getCommandReadModel: () => Effect.die("unused"),
          getSnapshot: () => Effect.die("unused"),
          getShellSnapshot: () => Effect.die("unused"),
          getSnapshotSequence: () =>
            Effect.succeed({ snapshotSequence: input.readModel.snapshotSequence }),
          getCounts: () => Effect.die("unused"),
          getActiveProjectByWorkspaceRoot: () => Effect.die("unused"),
          getProjectShellById: () => Effect.die("unused"),
          getFirstActiveThreadIdByProjectId: () => Effect.die("unused"),
          getThreadCheckpointContext: () => Effect.die("unused"),
          getThreadShellById: (threadId) =>
            Effect.succeed(
              input.readModel.threads.find((thread) => thread.id === threadId)
                ? Option.some(input.readModel.threads.find((thread) => thread.id === threadId)!)
                : Option.none(),
            ),
          getThreadDetailById: () => Effect.die("unused"),
        }),
      ),
      Layer.provideMerge(
        Layer.succeed(OrchestrationEngineService, {
          dispatch,
          readEvents: () => Stream.empty,
          streamDomainEvents: Stream.empty,
        }),
      ),
      Layer.provideMerge(NodeServices.layer),
    );

    runtime = ManagedRuntime.make(layer);
    return { dispatch, dispatchedCommands, dispatchOrigins, stopSession, stoppedThreadIds };
  }

  it("reaps stale persisted sessions without active turns", async () => {
    const threadId = ThreadId.make("thread-reaper-stale");
    const now = new Date().toISOString();
    const harness = await createHarness({
      readModel: makeReadModel([
        {
          id: threadId,
          session: {
            threadId,
            status: "ready",
            providerName: "claudeAgent",
            runtimeMode: "full-access",
            activeTurnId: null,
            lastError: null,
            updatedAt: now,
          },
        },
      ]),
    });
    const repository = await runtime!.runPromise(Effect.service(ProviderSessionRuntimeRepository));

    await runtime!.runPromise(
      repository.upsert({
        threadId,
        providerName: "claudeAgent",
        providerInstanceId: null,
        adapterKey: "claudeAgent",
        runtimeMode: "full-access",
        status: "running",
        lastSeenAt: "2026-04-14T00:00:00.000Z",
        resumeCursor: {
          opaque: "resume-stale",
        },
        runtimePayload: null,
      }),
    );

    const reaper = await runtime!.runPromise(Effect.service(ProviderSessionReaper));
    scope = await Effect.runPromise(Scope.make("sequential"));
    await Effect.runPromise(reaper.start().pipe(Scope.provide(scope)));

    await waitFor(() => harness.stopSession.mock.calls.length === 1);

    expect(harness.stopSession.mock.calls[0]?.[0]).toEqual({ threadId });
    expect(harness.stoppedThreadIds.has(threadId)).toBe(true);
  });

  async function seedStaleBinding(threadId: ThreadId) {
    const repository = await runtime!.runPromise(Effect.service(ProviderSessionRuntimeRepository));
    await runtime!.runPromise(
      repository.upsert({
        threadId,
        providerName: "claudeAgent",
        providerInstanceId: null,
        adapterKey: "claudeAgent",
        runtimeMode: "full-access",
        status: "running",
        lastSeenAt: "2026-04-14T00:00:00.000Z",
        resumeCursor: { opaque: "resume-seeded" },
        runtimePayload: null,
      }),
    );
  }

  async function runOneSweep() {
    const reaper = await runtime!.runPromise(Effect.service(ProviderSessionReaper));
    scope = await Effect.runPromise(Scope.make("sequential"));
    await Effect.runPromise(reaper.start().pipe(Scope.provide(scope)));
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  function readyThread(threadId: ThreadId, activeTurnId: TurnId | null = null) {
    return {
      id: threadId,
      session: {
        threadId,
        status: activeTurnId ? ("running" as const) : ("ready" as const),
        providerName: "claudeAgent" as const,
        runtimeMode: "full-access" as const,
        activeTurnId,
        lastError: null,
        updatedAt: new Date().toISOString(),
      },
    };
  }

  it("keeps a stale session whose background task is still running", async () => {
    const threadId = ThreadId.make("thread-reaper-background-task");
    const harness = await createHarness({ readModel: makeReadModel([readyThread(threadId)]) });
    await seedStaleBinding(threadId);
    // The agent started a background task an hour ago and has been quiet since.
    recordRuntimeEvent(
      { threadId, type: "task.started", payload: { taskId: "bg-1", isBackgrounded: true } },
      Date.now() - 3_600_000,
    );

    await runOneSweep();

    expect(harness.stopSession).not.toHaveBeenCalled();
  });

  it("reaps the session once its background task has completed and it went quiet", async () => {
    const threadId = ThreadId.make("thread-reaper-background-done");
    const harness = await createHarness({ readModel: makeReadModel([readyThread(threadId)]) });
    await seedStaleBinding(threadId);
    const longAgo = Date.now() - 3_600_000;
    recordRuntimeEvent(
      { threadId, type: "task.started", payload: { taskId: "bg-2", isBackgrounded: true } },
      longAgo,
    );
    recordRuntimeEvent(
      { threadId, type: "task.completed", payload: { taskId: "bg-2", status: "completed" } },
      longAgo,
    );

    await runOneSweep();

    expect(harness.stopSession.mock.calls[0]?.[0]).toEqual({ threadId });
  });

  it("counts the agent's own recent events as activity", async () => {
    const threadId = ThreadId.make("thread-reaper-agent-event");
    const harness = await createHarness({ readModel: makeReadModel([readyThread(threadId)]) });
    await seedStaleBinding(threadId);
    recordRuntimeEvent({ threadId, type: "turn.completed" });

    await runOneSweep();

    expect(harness.stopSession).not.toHaveBeenCalled();
  });

  it("does not time out a long active turn that is still producing events", async () => {
    const threadId = ThreadId.make("thread-reaper-long-turn");
    const turnId = TurnId.make("turn-reaper-long");
    const harness = await createHarness({
      readModel: makeReadModel([readyThread(threadId, turnId)]),
      activeTurnThresholdMs: 5_000,
    });
    await seedStaleBinding(threadId);
    recordRuntimeEvent({ threadId, type: "item.completed" });

    await runOneSweep();

    expect(harness.stopSession).not.toHaveBeenCalled();
    expect(harness.dispatchedCommands).toHaveLength(0);
  });

  it("skips stale sessions when the active turn is still within its threshold", async () => {
    const threadId = ThreadId.make("thread-reaper-active-turn");
    const turnId = TurnId.make("turn-reaper-active");
    const now = new Date().toISOString();
    const recentLastSeen = new Date(Date.now() - 2_000).toISOString();
    const harness = await createHarness({
      readModel: makeReadModel([
        {
          id: threadId,
          session: {
            threadId,
            status: "running",
            providerName: "claudeAgent",
            runtimeMode: "full-access",
            activeTurnId: turnId,
            lastError: null,
            updatedAt: now,
          },
        },
      ]),
    });
    const repository = await runtime!.runPromise(Effect.service(ProviderSessionRuntimeRepository));

    await runtime!.runPromise(
      repository.upsert({
        threadId,
        providerName: "claudeAgent",
        providerInstanceId: null,
        adapterKey: "claudeAgent",
        runtimeMode: "full-access",
        status: "running",
        lastSeenAt: recentLastSeen,
        resumeCursor: {
          opaque: "resume-active-turn",
        },
        runtimePayload: null,
      }),
    );

    const reaper = await runtime!.runPromise(Effect.service(ProviderSessionReaper));
    scope = await Effect.runPromise(Scope.make("sequential"));
    await Effect.runPromise(reaper.start().pipe(Scope.provide(scope)));
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(harness.stopSession).not.toHaveBeenCalled();
    const remaining = await runtime!.runPromise(repository.getByThreadId({ threadId }));
    expect(Option.isSome(remaining)).toBe(true);
  });

  it.each([
    { hoursAgo: 1, stops: false },
    { hoursAgo: 3, stops: true },
  ])(
    "a turn waiting for the person's Allow for $hoursAgo h: stopped - $stops",
    async ({ hoursAgo, stops }) => {
      const threadId = ThreadId.make(`thread-reaper-waits-${hoursAgo}`);
      const harness = await createHarness({
        readModel: makeReadModel([
          {
            id: threadId,
            hasPendingApprovals: true,
            session: {
              threadId,
              status: "running",
              providerName: "claudeAgent",
              runtimeMode: "approval-required",
              activeTurnId: TurnId.make("turn-waits"),
              lastError: null,
              updatedAt: new Date().toISOString(),
            },
          },
        ]),
      });
      const repository = await runtime!.runPromise(
        Effect.service(ProviderSessionRuntimeRepository),
      );
      await runtime!.runPromise(
        repository.upsert({
          threadId,
          providerName: "claudeAgent",
          providerInstanceId: null,
          adapterKey: "claudeAgent",
          runtimeMode: "approval-required",
          status: "running",
          lastSeenAt: new Date(Date.now() - hoursAgo * 3_600_000).toISOString(),
          resumeCursor: { opaque: "resume-waits" },
          runtimePayload: null,
        }),
      );
      const reaper = await runtime!.runPromise(Effect.service(ProviderSessionReaper));
      scope = await Effect.runPromise(Scope.make("sequential"));
      await Effect.runPromise(reaper.start().pipe(Scope.provide(scope)));
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(harness.stopSession.mock.calls.length > 0).toBe(stops);
    },
  );

  it("interrupts stale active turns after the active turn threshold", async () => {
    const threadId = ThreadId.make("thread-reaper-stale-active-turn");
    const turnId = TurnId.make("turn-reaper-stale-active");
    const now = new Date().toISOString();
    const harness = await createHarness({
      activeTurnThresholdMs: 1_000,
      readModel: makeReadModel([
        {
          id: threadId,
          session: {
            threadId,
            status: "running",
            providerName: "claudeAgent",
            runtimeMode: "full-access",
            activeTurnId: turnId,
            lastError: null,
            updatedAt: now,
          },
        },
      ]),
    });
    const repository = await runtime!.runPromise(Effect.service(ProviderSessionRuntimeRepository));

    await runtime!.runPromise(
      repository.upsert({
        threadId,
        providerName: "claudeAgent",
        providerInstanceId: null,
        adapterKey: "claudeAgent",
        runtimeMode: "full-access",
        status: "running",
        lastSeenAt: "2026-04-14T00:00:00.000Z",
        resumeCursor: {
          opaque: "resume-stale-active-turn",
        },
        runtimePayload: null,
      }),
    );

    const reaper = await runtime!.runPromise(Effect.service(ProviderSessionReaper));
    scope = await Effect.runPromise(Scope.make("sequential"));
    await Effect.runPromise(reaper.start().pipe(Scope.provide(scope)));

    await waitFor(() => harness.dispatchedCommands.length === 2);

    expect(harness.stopSession.mock.calls[0]?.[0]).toEqual({ threadId });
    expect(harness.dispatchedCommands.map((command) => command.type)).toEqual([
      "thread.turn.interrupt",
      "thread.session.set",
    ]);
    // Not the person's Stop: a chat that waits for others still hears their outcome.
    expect(harness.dispatchOrigins[0]).toMatchObject({
      kind: "system",
      component: "session-reaper",
    });
    const interruptCommand = harness.dispatchedCommands[0];
    expect(interruptCommand).toMatchObject({
      type: "thread.turn.interrupt",
      threadId,
      turnId,
    });
    const sessionCommand = harness.dispatchedCommands[1];
    expect(sessionCommand).toMatchObject({
      type: "thread.session.set",
      threadId,
      session: {
        status: "error",
        activeTurnId: null,
        lastErrorClass: "transport_error",
      },
    });
  });

  it("does not reap sessions that are still within the inactivity threshold", async () => {
    const threadId = ThreadId.make("thread-reaper-fresh");
    const now = new Date().toISOString();
    const harness = await createHarness({
      readModel: makeReadModel([
        {
          id: threadId,
          session: {
            threadId,
            status: "ready",
            providerName: "claudeAgent",
            runtimeMode: "full-access",
            activeTurnId: null,
            lastError: null,
            updatedAt: now,
          },
        },
      ]),
    });
    const repository = await runtime!.runPromise(Effect.service(ProviderSessionRuntimeRepository));

    await runtime!.runPromise(
      repository.upsert({
        threadId,
        providerName: "claudeAgent",
        providerInstanceId: null,
        adapterKey: "claudeAgent",
        runtimeMode: "full-access",
        status: "running",
        lastSeenAt: now,
        resumeCursor: {
          opaque: "resume-fresh",
        },
        runtimePayload: null,
      }),
    );

    const reaper = await runtime!.runPromise(Effect.service(ProviderSessionReaper));
    scope = await Effect.runPromise(Scope.make("sequential"));
    await Effect.runPromise(reaper.start().pipe(Scope.provide(scope)));
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(harness.stopSession).not.toHaveBeenCalled();
    const remaining = await runtime!.runPromise(repository.getByThreadId({ threadId }));
    expect(Option.isSome(remaining)).toBe(true);
  });

  it("skips persisted sessions that are already marked stopped", async () => {
    const threadId = ThreadId.make("thread-reaper-stopped");
    const now = new Date().toISOString();
    const harness = await createHarness({
      readModel: makeReadModel([
        {
          id: threadId,
          session: {
            threadId,
            status: "stopped",
            providerName: "claudeAgent",
            runtimeMode: "full-access",
            activeTurnId: null,
            lastError: null,
            updatedAt: now,
          },
        },
      ]),
    });
    const repository = await runtime!.runPromise(Effect.service(ProviderSessionRuntimeRepository));

    await runtime!.runPromise(
      repository.upsert({
        threadId,
        providerName: "claudeAgent",
        providerInstanceId: null,
        adapterKey: "claudeAgent",
        runtimeMode: "full-access",
        status: "stopped",
        lastSeenAt: "2026-04-14T00:00:00.000Z",
        resumeCursor: {
          opaque: "resume-stopped",
        },
        runtimePayload: null,
      }),
    );

    const reaper = await runtime!.runPromise(Effect.service(ProviderSessionReaper));
    scope = await Effect.runPromise(Scope.make("sequential"));
    await Effect.runPromise(reaper.start().pipe(Scope.provide(scope)));
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(harness.stopSession).not.toHaveBeenCalled();
    const remaining = await runtime!.runPromise(repository.getByThreadId({ threadId }));
    expect(Option.isSome(remaining)).toBe(true);
  });

  it("keeps the pinned Uno chat's idle harness (prewarmed for its next message)", async () => {
    const pinnedThreadId = ThreadId.make("thread-reaper-pinned-uno");
    const reapedThreadId = ThreadId.make("thread-reaper-other");
    const now = new Date().toISOString();
    const session = (threadId: ThreadId) => ({
      threadId,
      status: "ready" as const,
      providerName: "codex" as const,
      runtimeMode: "full-access" as const,
      activeTurnId: null,
      lastError: null,
      updatedAt: now,
    });
    const harness = await createHarness({
      readModel: makeReadModel([
        { id: pinnedThreadId, assistantRole: "chat", session: session(pinnedThreadId) },
        { id: reapedThreadId, session: session(reapedThreadId) },
      ]),
    });
    const repository = await runtime!.runPromise(Effect.service(ProviderSessionRuntimeRepository));
    for (const threadId of [pinnedThreadId, reapedThreadId]) {
      await runtime!.runPromise(
        repository.upsert({
          threadId,
          providerName: "codex",
          providerInstanceId: null,
          adapterKey: "codex",
          runtimeMode: "full-access",
          status: "running",
          lastSeenAt: "2026-04-14T00:00:00.000Z",
          resumeCursor: { opaque: `resume-${threadId}` },
          runtimePayload: null,
        }),
      );
    }

    const reaper = await runtime!.runPromise(Effect.service(ProviderSessionReaper));
    scope = await Effect.runPromise(Scope.make("sequential"));
    await Effect.runPromise(reaper.start().pipe(Scope.provide(scope)));

    await waitFor(() => harness.stopSession.mock.calls.length === 1);
    // One sweep walks every binding; give it time to reach the other one.
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(harness.stopSession.mock.calls.map(([request]) => request.threadId)).toEqual([
      reapedThreadId,
    ]);
  });

  it("keeps the assistant's recent conversations warm longer, not its work chats", async () => {
    const assistantProject = ASSISTANT_PROJECT_ID;
    const recentConversation = ThreadId.make("thread-reaper-assistant-telegram");
    const oldConversation = ThreadId.make("thread-reaper-assistant-old");
    const workChat = ThreadId.make("thread-reaper-assistant-spawned");
    const now = new Date().toISOString();
    const session = (threadId: ThreadId) => ({
      threadId,
      status: "ready" as const,
      providerName: "codex" as const,
      runtimeMode: "full-access" as const,
      activeTurnId: null,
      lastError: null,
      updatedAt: now,
    });
    const harness = await createHarness({
      assistantInactivityThresholdMs: 60_000,
      readModel: makeReadModel([
        {
          id: recentConversation,
          projectId: assistantProject,
          session: session(recentConversation),
        },
        { id: oldConversation, projectId: assistantProject, session: session(oldConversation) },
        {
          id: workChat,
          projectId: assistantProject,
          assistantRole: "spawned",
          session: session(workChat),
        },
      ]),
    });
    const repository = await runtime!.runPromise(Effect.service(ProviderSessionRuntimeRepository));
    // Idle past the general 1 s threshold, well inside the assistant's 60 s.
    const fiveSecondsAgo = new Date(Date.now() - 5_000).toISOString();
    for (const [threadId, lastSeenAt] of [
      [recentConversation, fiveSecondsAgo],
      [oldConversation, "2026-04-14T00:00:00.000Z"],
      [workChat, fiveSecondsAgo],
    ] as const) {
      await runtime!.runPromise(
        repository.upsert({
          threadId,
          providerName: "codex",
          providerInstanceId: null,
          adapterKey: "codex",
          runtimeMode: "full-access",
          status: "running",
          lastSeenAt,
          resumeCursor: { opaque: `resume-${threadId}` },
          runtimePayload: null,
        }),
      );
    }

    const reaper = await runtime!.runPromise(Effect.service(ProviderSessionReaper));
    scope = await Effect.runPromise(Scope.make("sequential"));
    await Effect.runPromise(reaper.start().pipe(Scope.provide(scope)));

    await waitFor(() => harness.stopSession.mock.calls.length === 2);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(
      harness.stopSession.mock.calls.map(([request]) => String(request.threadId)).toSorted(),
    ).toEqual([String(oldConversation), String(workChat)].toSorted());
  });

  it("continues reaping other sessions when one stop attempt fails", async () => {
    const failedThreadId = ThreadId.make("thread-reaper-stop-failure");
    const reapedThreadId = ThreadId.make("thread-reaper-stop-success");
    const now = new Date().toISOString();
    const harness = await createHarness({
      readModel: makeReadModel([
        {
          id: failedThreadId,
          session: {
            threadId: failedThreadId,
            status: "ready",
            providerName: "claudeAgent",
            runtimeMode: "full-access",
            activeTurnId: null,
            lastError: null,
            updatedAt: now,
          },
        },
        {
          id: reapedThreadId,
          session: {
            threadId: reapedThreadId,
            status: "ready",
            providerName: "codex",
            runtimeMode: "full-access",
            activeTurnId: null,
            lastError: null,
            updatedAt: now,
          },
        },
      ]),
      stopSessionImplementation: (request) =>
        request.threadId === failedThreadId
          ? Effect.fail(
              new ProviderValidationError({
                operation: "ProviderSessionReaper.test",
                issue: "simulated stop failure",
              }),
            )
          : Effect.void,
    });
    const repository = await runtime!.runPromise(Effect.service(ProviderSessionRuntimeRepository));

    await runtime!.runPromise(
      repository.upsert({
        threadId: failedThreadId,
        providerName: "claudeAgent",
        providerInstanceId: null,
        adapterKey: "claudeAgent",
        runtimeMode: "full-access",
        status: "running",
        lastSeenAt: "2026-04-14T00:00:00.000Z",
        resumeCursor: {
          opaque: "resume-failure",
        },
        runtimePayload: null,
      }),
    );
    await runtime!.runPromise(
      repository.upsert({
        threadId: reapedThreadId,
        providerName: "codex",
        providerInstanceId: null,
        adapterKey: "codex",
        runtimeMode: "full-access",
        status: "running",
        lastSeenAt: "2026-04-14T00:01:00.000Z",
        resumeCursor: {
          opaque: "resume-success",
        },
        runtimePayload: null,
      }),
    );

    const reaper = await runtime!.runPromise(Effect.service(ProviderSessionReaper));
    scope = await Effect.runPromise(Scope.make("sequential"));
    await Effect.runPromise(reaper.start().pipe(Scope.provide(scope)));

    await waitFor(() => harness.stopSession.mock.calls.length === 2);

    expect(harness.stopSession.mock.calls.map(([request]) => request.threadId)).toEqual([
      failedThreadId,
      reapedThreadId,
    ]);
  });

  it("continues reaping other sessions when one stop attempt defects", async () => {
    const defectThreadId = ThreadId.make("thread-reaper-stop-defect");
    const reapedThreadId = ThreadId.make("thread-reaper-stop-after-defect");
    const now = new Date().toISOString();
    const harness = await createHarness({
      readModel: makeReadModel([
        {
          id: defectThreadId,
          session: {
            threadId: defectThreadId,
            status: "ready",
            providerName: "claudeAgent",
            runtimeMode: "full-access",
            activeTurnId: null,
            lastError: null,
            updatedAt: now,
          },
        },
        {
          id: reapedThreadId,
          session: {
            threadId: reapedThreadId,
            status: "ready",
            providerName: "codex",
            runtimeMode: "full-access",
            activeTurnId: null,
            lastError: null,
            updatedAt: now,
          },
        },
      ]),
      stopSessionImplementation: (request) =>
        request.threadId === defectThreadId
          ? Effect.die(new Error("simulated stop defect"))
          : Effect.void,
    });
    const repository = await runtime!.runPromise(Effect.service(ProviderSessionRuntimeRepository));

    await runtime!.runPromise(
      repository.upsert({
        threadId: defectThreadId,
        providerName: "claudeAgent",
        providerInstanceId: null,
        adapterKey: "claudeAgent",
        runtimeMode: "full-access",
        status: "running",
        lastSeenAt: "2026-04-14T00:00:00.000Z",
        resumeCursor: {
          opaque: "resume-defect",
        },
        runtimePayload: null,
      }),
    );
    await runtime!.runPromise(
      repository.upsert({
        threadId: reapedThreadId,
        providerName: "codex",
        providerInstanceId: null,
        adapterKey: "codex",
        runtimeMode: "full-access",
        status: "running",
        lastSeenAt: "2026-04-14T00:01:00.000Z",
        resumeCursor: {
          opaque: "resume-after-defect",
        },
        runtimePayload: null,
      }),
    );

    const reaper = await runtime!.runPromise(Effect.service(ProviderSessionReaper));
    scope = await Effect.runPromise(Scope.make("sequential"));
    await Effect.runPromise(reaper.start().pipe(Scope.provide(scope)));

    await waitFor(() => harness.stopSession.mock.calls.length === 2);

    expect(harness.stopSession.mock.calls.map(([request]) => request.threadId)).toEqual([
      defectThreadId,
      reapedThreadId,
    ]);
  });
});
