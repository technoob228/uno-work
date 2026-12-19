/**
 * End-to-end unit & integration tests for X5:
 * Bridge "Bot 2.0 = handler of 1.x chat" (Contract B).
 */
import {
  botHandlerThreadId,
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadHandler,
  ThreadId,
  TurnId,
  type BotThreadEvent,
  type OrchestrationCommand,
  type OrchestrationCommandOrigin,
  type OrchestrationEvent,
  type OrchestrationReadModel,
  type OrchestrationThread,
  type OrchestrationThreadActivity,
  type OrchestrationThreadShell,
} from "@t3tools/contracts";
import { Effect, Layer, Option, Queue, Schema, Stream } from "effect";
import { describe, expect, it } from "vitest";

import { makeAssistantPush } from "../manager/Layers/AssistantPush.ts";
import { ManagerSlackService } from "../manager/Layers/SlackConnector.ts";
import { ManagerTelegramService } from "../manager/Layers/TelegramConnector.ts";
import { decideOrchestrationCommand } from "../orchestration/decider.ts";
import { projectEvent } from "../orchestration/projector.ts";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { ManagerCapabilityTokenRepository } from "../persistence/Services/ManagerCapabilityTokens.ts";
import { ManagerConnectorPendingReplyRepository } from "../persistence/Services/ManagerConnectorPendingReplies.ts";
import { ProjectionPendingApprovalRepository } from "../persistence/Services/ProjectionPendingApprovals.ts";
import {
  ProjectionTurnRepository,
  type ProjectionTurn,
} from "../persistence/Services/ProjectionTurns.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { buildBotThreadEvent, makeBotHandedHost, pullBotHandedReplies } from "./botHandedHttp.ts";

const T0 = "2026-12-19T19:00:00.000Z";
const T1 = "2026-12-19T19:01:00.000Z";
const T2 = "2026-12-19T19:02:00.000Z";
const PROJECT_ID = ProjectId.make("proj-fishcode");
const THREAD_ID = ThreadId.make("thread-payment-fix");
const OTHER_THREAD_ID = ThreadId.make("thread-other");
const BOT_ID = "bot-fishcode-1";
const OTHER_BOT_ID = "bot-other-2";
const TASK_ID = "task-handover-42";

const makeReadModelThread = (
  id: ThreadId,
  overrides: Partial<OrchestrationThread> = {},
): OrchestrationThread => ({
  id,
  projectId: PROJECT_ID,
  title: "Fix payment webhook",
  modelSelection: {
    instanceId: ProviderInstanceId.make("claudeAgent"),
    model: "claude-opus-4-6",
  },
  runtimeMode: "auto-accept-edits",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
  latestTurn: null,
  createdAt: T0,
  updatedAt: T0,
  archivedAt: null,
  pinnedAt: null,
  deletedAt: null,
  messages: [],
  proposedPlans: [],
  activities: [],
  checkpoints: [],
  session: null,
  ...overrides,
});

const makeReadModel = (threads: ReadonlyArray<OrchestrationThread>): OrchestrationReadModel => ({
  snapshotSequence: 0,
  updatedAt: T0,
  projects: [
    {
      id: PROJECT_ID,
      title: "fishcode",
      workspaceRoot: "/tmp/fishcode",
      defaultModelSelection: null,
      scripts: [],
      createdAt: T0,
      updatedAt: T0,
      deletedAt: null,
    },
  ],
  threads,
});

const makeShell = (
  id: ThreadId,
  overrides: Partial<OrchestrationThreadShell> = {},
): OrchestrationThreadShell =>
  ({
    id,
    projectId: PROJECT_ID,
    title: "Fix payment webhook",
    modelSelection: {
      instanceId: ProviderInstanceId.make("claudeAgent"),
      model: "claude-opus-4-6",
    },
    runtimeMode: "auto-accept-edits",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    latestTurn: null,
    createdAt: T0,
    updatedAt: T0,
    archivedAt: null,
    session: null,
    latestUserMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    ...overrides,
  }) as OrchestrationThreadShell;

const applyCommand = (
  readModel: OrchestrationReadModel,
  command: OrchestrationCommand,
  origin?: OrchestrationCommandOrigin,
) =>
  Effect.gen(function* () {
    const raw = yield* decideOrchestrationCommand({ command, readModel, origin });
    const list = Array.isArray(raw) ? raw : [raw];
    let nextModel = readModel;
    const events: Array<OrchestrationEvent> = [];
    for (let index = 0; index < list.length; index += 1) {
      const event: OrchestrationEvent = {
        ...list[index]!,
        sequence: nextModel.snapshotSequence + 1,
        metadata: {
          ...list[index]!.metadata,
          ...(origin ? { origin } : {}),
        },
      };
      nextModel = yield* projectEvent(nextModel, event);
      events.push(event);
    }
    return { readModel: nextModel, events };
  });

const botHandlerOf = (overrides: Partial<ThreadHandler> = {}): ThreadHandler => ({
  threadId: botHandlerThreadId(BOT_ID),
  kind: "bot",
  botId: BOT_ID,
  mode: "takeover",
  pausedByHuman: false,
  pausedAt: null,
  attachedTaskId: TASK_ID,
  label: "Fishcode Bot",
  title: "Fishcode Bot",
  handedAt: T0,
  ...overrides,
});

describe("X5 · Bot 2.0 handler in decider.ts & contracts", () => {
  it("decodes kind='bot' handler cleanly through shared ThreadHandler schema (1.x SQLite compat)", () => {
    const encoded = JSON.stringify(botHandlerOf());
    const decoded = Schema.decodeUnknownSync(Schema.fromJsonString(ThreadHandler))(encoded);
    expect(decoded.kind).toBe("bot");
    expect(decoded.botId).toBe(BOT_ID);
    expect(decoded.mode).toBe("takeover");
    expect(decoded.threadId).toBe(botHandlerThreadId(BOT_ID));
  });

  it("enforces handler_person_only: agents cannot assign a bot handler", async () => {
    const rm = makeReadModel([makeReadModelThread(THREAD_ID)]);
    const cmd: OrchestrationCommand = {
      type: "thread.handler.set",
      commandId: CommandId.make("cmd-agent-hand"),
      threadId: THREAD_ID,
      handler: {
        threadId: botHandlerThreadId(BOT_ID),
        kind: "bot",
        botId: BOT_ID,
        mode: "takeover",
      },
      createdAt: T1,
    };
    const exit = await Effect.runPromiseExit(
      decideOrchestrationCommand({
        command: cmd,
        readModel: rm,
        origin: { kind: "agent", threadId: OTHER_THREAD_ID },
      }),
    );
    expect(exit._tag).toBe("Failure");
    expect(String(exit)).toContain("handler_person_only");
  });

  it("pauses bot handler (§10.1) on human message and lets human resume with 1 command", async () => {
    let rm = makeReadModel([makeReadModelThread(THREAD_ID)]);
    // 1. Human hands chat to bot
    const handed = await Effect.runPromise(
      applyCommand(rm, {
        type: "thread.handler.set",
        commandId: CommandId.make("cmd-hand"),
        threadId: THREAD_ID,
        handler: {
          threadId: botHandlerThreadId(BOT_ID),
          kind: "bot",
          botId: BOT_ID,
          mode: "takeover",
          attachedTaskId: TASK_ID,
        },
        createdAt: T1,
      }),
    );
    rm = handed.readModel;
    expect(rm.threads[0]?.handler?.kind).toBe("bot");
    expect(rm.threads[0]?.handler?.pausedByHuman).toBe(false);
    expect(rm.threads[0]?.controller).toBe("agent");

    // 2. Human sends a message into the bot-handed chat → pausedByHuman: true + controller: human
    const humanMsg = await Effect.runPromise(
      applyCommand(rm, {
        type: "thread.turn.start",
        commandId: CommandId.make("cmd-human-msg"),
        threadId: THREAD_ID,
        message: {
          messageId: MessageId.make("msg-human-1"),
          role: "user",
          text: "Hold on, I will edit this myself.",
          attachments: [],
        },
        runtimeMode: "auto-accept-edits",
        interactionMode: "default",
        createdAt: T2,
      }),
    );
    rm = humanMsg.readModel;
    expect(rm.threads[0]?.handler?.pausedByHuman).toBe(true);
    expect(rm.threads[0]?.handler?.pausedAt).toBe(T2);
    expect(rm.threads[0]?.controller).toBe("human");
    const pausedEvent = humanMsg.events.find((e) => e.type === "thread.handler-changed");
    expect(pausedEvent?.type).toBe("thread.handler-changed");
    if (pausedEvent?.type === "thread.handler-changed") {
      expect(pausedEvent.payload.reason).toBe("human-paused");
    }

    // 3. Human resumes bot handler with 1 command
    const resumed = await Effect.runPromise(
      applyCommand(rm, {
        type: "thread.handler.set",
        commandId: CommandId.make("cmd-resume"),
        threadId: THREAD_ID,
        handler: {
          threadId: botHandlerThreadId(BOT_ID),
          kind: "bot",
          botId: BOT_ID,
          mode: "takeover",
          pausedByHuman: false,
          attachedTaskId: TASK_ID,
        },
        createdAt: "2026-12-19T19:03:00.000Z",
      }),
    );
    rm = resumed.readModel;
    expect(rm.threads[0]?.handler?.pausedByHuman).toBe(false);
    expect(rm.threads[0]?.handler?.pausedAt).toBeNull();
    expect(rm.threads[0]?.controller).toBe("agent");
    const resumedEvent = resumed.events.find((e) => e.type === "thread.handler-changed");
    if (resumedEvent?.type === "thread.handler-changed") {
      expect(resumedEvent.payload.reason).toBe("bot-resumed");
    }
  });

  it("keeps 1.x behavior intact for kind='chat' handlers when human writes", async () => {
    let rm = makeReadModel([
      makeReadModelThread(THREAD_ID),
      makeReadModelThread(OTHER_THREAD_ID, { title: "Coordinator" }),
    ]);
    const handed = await Effect.runPromise(
      applyCommand(rm, {
        type: "thread.handler.set",
        commandId: CommandId.make("cmd-hand-chat"),
        threadId: THREAD_ID,
        handler: {
          threadId: OTHER_THREAD_ID,
          kind: "chat",
          title: "Coordinator",
        },
        createdAt: T1,
      }),
    );
    rm = handed.readModel;
    const humanMsg = await Effect.runPromise(
      applyCommand(rm, {
        type: "thread.turn.start",
        commandId: CommandId.make("cmd-human-chat"),
        threadId: THREAD_ID,
        message: {
          messageId: MessageId.make("msg-human-chat"),
          role: "user",
          text: "Small note for you",
          attachments: [],
        },
        runtimeMode: "auto-accept-edits",
        interactionMode: "default",
        createdAt: T2,
      }),
    );
    expect(humanMsg.events.some((e) => e.type === "thread.handler-changed")).toBe(false);
    expect(humanMsg.readModel.threads[0]?.controller).toBe("agent");
  });
});

describe("X5 · Reverse channel makeBotHandedHost invariants", () => {
  function setupHost(
    shellOverrides: Partial<OrchestrationThreadShell> = {},
    activities: ReadonlyArray<OrchestrationThreadActivity> = [],
  ) {
    const dispatched: Array<{
      readonly command: OrchestrationCommand;
      readonly origin: OrchestrationCommandOrigin | undefined;
    }> = [];
    const shell = makeShell(THREAD_ID, {
      handler: botHandlerOf(),
      ...shellOverrides,
    });
    const host = makeBotHandedHost({
      engine: {
        dispatch: (command, opts) =>
          Effect.sync(() => {
            dispatched.push({ command, origin: opts?.origin });
            return { sequence: dispatched.length };
          }),
      },
      projections: {
        getThreadShellById: (id) =>
          Effect.succeed(id === THREAD_ID ? Option.some(shell) : Option.none()),
        getThreadDetailById: (id) =>
          Effect.succeed(
            id === THREAD_ID
              ? Option.some({
                  ...shell,
                  messages: [],
                  proposedPlans: [],
                  activities,
                  checkpoints: [],
                } as never)
              : Option.none(),
          ),
      },
      nowMs: () => Date.parse(T2),
      newId: () => "id-1",
    });
    return { host, dispatched };
  }

  it("allows send_message in takeover mode and dispatches with non-human system origin", async () => {
    const { host, dispatched } = setupHost();
    const res = await Effect.runPromise(
      host.reply(THREAD_ID, {
        bot_id: BOT_ID,
        action: "send_message",
        text: "Run the webhook unit tests next.",
        correlation_id: "corr-1",
      }),
    );
    expect(res.status).toBe(200);
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0]?.command.type).toBe("thread.turn.start");
    expect(dispatched[0]?.origin?.kind).toBe("system");
  });

  it("rejects send_message in drain_and_close mode (409) but allows release (200)", async () => {
    const { host, dispatched } = setupHost({
      handler: botHandlerOf({ mode: "drain_and_close" }),
    });
    const blocked = await Effect.runPromise(
      host.reply(THREAD_ID, {
        bot_id: BOT_ID,
        action: "send_message",
        text: "Another step",
      }),
    );
    expect(blocked.status).toBe(409);
    expect(blocked.body).toMatchObject({ error: "drain_mode_no_new_turns" });
    expect(dispatched).toHaveLength(0);

    const released = await Effect.runPromise(
      host.reply(THREAD_ID, {
        bot_id: BOT_ID,
        action: "release",
        reason: "Turn finished, closing task.",
      }),
    );
    expect(released.status).toBe(200);
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0]?.command).toMatchObject({
      type: "thread.handler.set",
      threadId: THREAD_ID,
      handler: null,
      reason: "bot-released",
    });
  });

  it("rejects answer_user_input with 403 approval_human_only when pending approval exists", async () => {
    const { host, dispatched } = setupHost(
      {
        hasPendingApprovals: true,
        hasPendingUserInput: true,
      },
      [
        {
          id: EventId.make("act-apr-1"),
          tone: "approval",
          kind: "approval.requested",
          summary: "Run shell command rm -rf",
          payload: { requestId: "apr-1", requestKind: "command" },
          turnId: null,
          createdAt: T1,
        },
      ],
    );
    const res = await Effect.runPromise(
      host.reply(THREAD_ID, {
        bot_id: BOT_ID,
        action: "answer_user_input",
        request_id: "apr-1",
        answers: { confirm: "yes" },
      }),
    );
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ error: "approval_human_only" });
    expect(dispatched).toHaveLength(0);
  });

  it("allows answer_user_input for matching text user-input when no approvals are pending", async () => {
    const { host, dispatched } = setupHost(
      {
        hasPendingApprovals: false,
        hasPendingUserInput: true,
      },
      [
        {
          id: EventId.make("act-ui-1"),
          tone: "info",
          kind: "user-input.requested",
          summary: "Pick output format",
          payload: {
            requestId: "req-ui-1",
            questions: [{ id: "fmt", question: "JSON or YAML?", options: [{ label: "JSON" }] }],
          },
          turnId: null,
          createdAt: T1,
        },
      ],
    );
    const mismatch = await Effect.runPromise(
      host.reply(THREAD_ID, {
        bot_id: BOT_ID,
        action: "answer_user_input",
        request_id: "req-wrong",
        answers: { fmt: "JSON" },
      }),
    );
    expect(mismatch.status).toBe(409);
    expect(mismatch.body).toMatchObject({ error: "user_input_request_mismatch" });

    const ok = await Effect.runPromise(
      host.reply(THREAD_ID, {
        bot_id: BOT_ID,
        action: "answer_user_input",
        request_id: "req-ui-1",
        answers: { fmt: "JSON" },
      }),
    );
    expect(ok.status).toBe(200);
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0]?.command).toMatchObject({
      type: "thread.user-input.respond",
      threadId: THREAD_ID,
      requestId: "req-ui-1",
      answers: { fmt: "JSON" },
    });
  });

  it("rejects send_message when pausedByHuman=true (409) but allows release (200)", async () => {
    const { host, dispatched } = setupHost({
      handler: botHandlerOf({ pausedByHuman: true, pausedAt: T1 }),
    });
    const blocked = await Effect.runPromise(
      host.reply(THREAD_ID, {
        bot_id: BOT_ID,
        action: "send_message",
        text: "Still working?",
      }),
    );
    expect(blocked.status).toBe(409);
    expect(blocked.body).toMatchObject({ error: "paused_by_human" });

    const rel = await Effect.runPromise(
      host.reply(THREAD_ID, { bot_id: BOT_ID, action: "release" }),
    );
    expect(rel.status).toBe(200);
    expect(dispatched).toHaveLength(1);
  });

  it("rejects wrong bot_id, unhanded thread, and agentsClosedAt with 403", async () => {
    const wrongBot = setupHost();
    const r1 = await Effect.runPromise(
      wrongBot.host.reply(THREAD_ID, {
        bot_id: OTHER_BOT_ID,
        action: "send_message",
        text: "Hijack",
      }),
    );
    expect(r1.status).toBe(403);
    expect(r1.body).toMatchObject({ error: "not_thread_handler" });

    const unhanded = setupHost({ handler: null });
    const r2 = await Effect.runPromise(
      unhanded.host.reply(THREAD_ID, {
        bot_id: BOT_ID,
        action: "send_message",
        text: "Uninvited",
      }),
    );
    expect(r2.status).toBe(403);
    expect(r2.body).toMatchObject({ error: "not_thread_handler" });

    const closed = setupHost({ agentsClosedAt: T1 });
    const r3 = await Effect.runPromise(
      closed.host.reply(THREAD_ID, {
        bot_id: BOT_ID,
        action: "send_message",
        text: "Bypass closed",
      }),
    );
    expect(r3.status).toBe(403);
    expect(r3.body).toMatchObject({ error: "agents_closed" });
  });

  it("pulls queued replies for Mac via pullBotHandedReplies and applies them through host invariants", async () => {
    const { host, dispatched } = setupHost();
    const res = await Effect.runPromise(
      pullBotHandedReplies({
        host,
        token: "uno_usr_test_token",
        computerId: "mac:misha-mbp",
        baseUrl: "http://console.test",
        fetchImpl: async (url) => {
          expect(url).toBe(
            "http://console.test/api/v1/work/bots/threads/pending-replies?computer_id=mac%3Amisha-mbp",
          );
          return new Response(
            JSON.stringify({
              replies: [
                {
                  reply_id: "r-1",
                  thread_id: THREAD_ID,
                  request: {
                    bot_id: BOT_ID,
                    action: "send_message",
                    text: "Queued from cloud bot",
                  },
                },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        },
      }),
    );
    expect(res.ok).toBe(true);
    expect(res.fetched).toBe(1);
    expect(res.applied).toBe(1);
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0]?.command.type).toBe("thread.turn.start");
  });

  it("redacts secrets from BotThreadEvent text fields", () => {
    const evt = buildBotThreadEvent({
      eventType: "turn_completed",
      botId: BOT_ID,
      threadId: THREAD_ID,
      mode: "takeover",
      lastAssistantText: "Done! Used key sk-ant-api03-verysecretvalue1234567890abcdef",
      errorMessage: "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123def456ghi",
    });
    expect(evt.last_assistant_text).not.toContain("sk-ant-");
    expect(evt.error_message).not.toContain("eyJhbGci");
  });
});

describe("X5 · AssistantPush end-to-end Bot 2.0 event loop", () => {
  it("emits turn_completed → bot replies → waiting_user_input → approval_required → human_took_over → released", async () => {
    const postedEvents: Array<{ readonly url: string; readonly event: BotThreadEvent }> = [];
    let currentShell: OrchestrationThreadShell = makeShell(THREAD_ID, {
      handler: botHandlerOf(),
      session: {
        threadId: THREAD_ID,
        status: "ready",
        providerName: "claudeAgent",
        runtimeMode: "auto-accept-edits",
        activeTurnId: null,
        lastError: null,
        updatedAt: T1,
      },
    });
    let currentTurns: Array<ProjectionTurn> = [];
    let currentMessages: Array<{
      readonly id: MessageId;
      readonly role: "user" | "assistant";
      readonly text: string;
      readonly streaming: boolean;
      readonly turnId: TurnId | null;
      readonly createdAt: string;
      readonly updatedAt: string;
    }> = [];
    let currentActivities: Array<OrchestrationThreadActivity> = [];
    const dispatched: Array<OrchestrationCommand> = [];

    const waitForEventCount = async (count: number) => {
      for (let i = 0; i < 60; i += 1) {
        if (postedEvents.length >= count) return;
        await new Promise((r) => setTimeout(r, 25));
      }
      throw new Error(`Timed out waiting for ${count} bot events, got ${postedEvents.length}`);
    };

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const eventQueue = yield* Queue.unbounded<OrchestrationEvent>();
          const engineLayer = Layer.succeed(OrchestrationEngineService, {
            streamDomainEvents: Stream.fromQueue(eventQueue),
            dispatch: (command: OrchestrationCommand) =>
              Effect.sync(() => {
                dispatched.push(command);
                return { sequence: dispatched.length };
              }),
          } as never);
          const projectionLayer = Layer.succeed(ProjectionSnapshotQuery, {
            getThreadShellById: (id: ThreadId) =>
              Effect.succeed(id === THREAD_ID ? Option.some(currentShell) : Option.none()),
            getThreadDetailById: (id: ThreadId) =>
              Effect.succeed(
                id === THREAD_ID
                  ? Option.some({
                      ...currentShell,
                      messages: currentMessages,
                      proposedPlans: [],
                      activities: currentActivities,
                      checkpoints: [],
                    } as never)
                  : Option.none(),
              ),
            getProjectShellById: () =>
              Effect.succeed(Option.some({ id: PROJECT_ID, title: "fishcode" } as never)),
            getShellSnapshot: () => Effect.succeed({ threads: [currentShell] } as never),
          } as never);
          const turnsLayer = Layer.succeed(ProjectionTurnRepository, {
            listByThreadId: () => Effect.succeed(currentTurns),
          } as never);
          const approvalsLayer = Layer.succeed(ProjectionPendingApprovalRepository, {
            listByThreadId: () =>
              Effect.succeed(
                currentShell.hasPendingApprovals
                  ? [
                      {
                        threadId: THREAD_ID,
                        requestId: "apr-live-1",
                        status: "pending",
                        createdAt: T2,
                      },
                    ]
                  : [],
              ),
          } as never);
          const tokensLayer = Layer.succeed(ManagerCapabilityTokenRepository, {
            list: () => Effect.succeed([]),
          } as never);
          const pendingRepliesLayer = Layer.succeed(ManagerConnectorPendingReplyRepository, {
            listByThread: () => Effect.succeed([]),
            get: () => Effect.succeed(Option.none()),
          } as never);
          const telegramLayer = Layer.succeed(ManagerTelegramService, {} as never);
          const slackLayer = Layer.succeed(ManagerSlackService, {} as never);
          const settingsLayer = Layer.succeed(ServerSettingsService, {
            getSettings: Effect.succeed({
              uno: { apiKey: "uno_usr_test", boxToken: "uno_agt_box", boxId: 395 },
            }),
          } as never);

          const baseLayer = Layer.mergeAll(
            engineLayer,
            projectionLayer,
            turnsLayer,
            approvalsLayer,
            tokensLayer,
            pendingRepliesLayer,
            telegramLayer,
            slackLayer,
            settingsLayer,
          );

          yield* makeAssistantPush({
            tick: "30 millis",
            botEventBaseUrl: "http://console.test",
            botEventFetch: async (url, init) => {
              const event = JSON.parse(String(init?.body ?? "{}")) as BotThreadEvent;
              postedEvents.push({ url, event });
              return new Response(JSON.stringify({ ok: true }), { status: 200 });
            },
          }).pipe(Effect.provide(baseLayer));

          // 1. Hand thread to bot & complete a turn (with a secret in text to verify redaction)
          currentTurns = [
            {
              threadId: THREAD_ID,
              turnId: TurnId.make("turn-1"),
              pendingMessageId: MessageId.make("msg-1"),
              assistantMessageId: MessageId.make("asst-1"),
              state: "completed",
              requestedAt: T1,
              startedAt: T1,
              completedAt: T2,
              checkpointTurnCount: null,
              checkpointRef: null,
              checkpointStatus: null,
              checkpointFiles: [],
              sourceProposedPlanThreadId: null,
              sourceProposedPlanId: null,
            },
          ];
          currentMessages = [
            {
              id: MessageId.make("asst-1"),
              role: "assistant",
              text: "Webhook fixed! Token sk-ant-secret1234567890abcdef123456 was rotated.",
              streaming: false,
              turnId: TurnId.make("turn-1"),
              createdAt: T2,
              updatedAt: T2,
            },
          ];
          yield* Queue.offer(eventQueue, {
            type: "thread.handler-changed",
            eventId: EventId.make("evt-hand-1"),
            sequence: 1,
            aggregateKind: "thread",
            aggregateId: THREAD_ID,
            occurredAt: T1,
            commandId: null,
            causationEventId: null,
            correlationId: null,
            metadata: {},
            payload: {
              threadId: THREAD_ID,
              handler: botHandlerOf(),
              previousHandler: null,
              reason: "handed",
              updatedAt: T1,
            },
          });

          yield* Effect.promise(() => waitForEventCount(1));
          expect(postedEvents[0]?.url).toBe(
            `http://console.test/api/v1/work/bots/${BOT_ID}/thread-events`,
          );
          expect(postedEvents[0]?.event.event_type).toBe("turn_completed");
          expect(postedEvents[0]?.event.box_id).toBe(395);
          expect(postedEvents[0]?.event.last_assistant_text).not.toContain("sk-ant-");

          // 2. Thread asks a text question (waiting_user_input, no approval)
          currentShell = { ...currentShell, hasPendingUserInput: true, hasPendingApprovals: false };
          currentActivities = [
            {
              id: EventId.make("act-ui-live"),
              tone: "info",
              kind: "user-input.requested",
              summary: "Which region?",
              payload: {
                requestId: "req-region-1",
                questions: [{ id: "region", question: "EU or US?", options: [{ label: "EU" }] }],
              },
              turnId: TurnId.make("turn-2"),
              createdAt: T2,
            },
          ];
          yield* Queue.offer(eventQueue, {
            type: "thread.activity-appended",
            eventId: EventId.make("evt-ui-1"),
            sequence: 2,
            aggregateKind: "thread",
            aggregateId: THREAD_ID,
            occurredAt: T2,
            commandId: null,
            causationEventId: null,
            correlationId: null,
            metadata: {},
            payload: { threadId: THREAD_ID, activity: currentActivities[0]! },
          });
          yield* Effect.promise(() => waitForEventCount(2));
          expect(postedEvents[1]?.event.event_type).toBe("waiting_user_input");
          expect(postedEvents[1]?.event.user_input_request?.request_id).toBe("req-region-1");

          // 3. Thread asks for a system approval → approval_required
          currentShell = { ...currentShell, hasPendingApprovals: true };
          currentActivities = [
            ...currentActivities,
            {
              id: EventId.make("act-apr-live"),
              tone: "approval",
              kind: "approval.requested",
              summary: "Run deploy script",
              payload: { requestId: "apr-live-1", requestKind: "command" },
              turnId: TurnId.make("turn-2"),
              createdAt: T2,
            },
          ];
          yield* Queue.offer(eventQueue, {
            type: "thread.activity-appended",
            eventId: EventId.make("evt-apr-1"),
            sequence: 3,
            aggregateKind: "thread",
            aggregateId: THREAD_ID,
            occurredAt: T2,
            commandId: null,
            causationEventId: null,
            correlationId: null,
            metadata: {},
            payload: { threadId: THREAD_ID, activity: currentActivities[1]! },
          });
          yield* Effect.promise(() => waitForEventCount(3));
          expect(postedEvents[2]?.event.event_type).toBe("approval_required");
          expect(postedEvents[2]?.event.approval_request?.request_id).toBe("apr-live-1");

          // 4. Human takes over → human_took_over
          const pausedHandler = botHandlerOf({ pausedByHuman: true, pausedAt: T2 });
          currentShell = { ...currentShell, handler: pausedHandler };
          yield* Queue.offer(eventQueue, {
            type: "thread.handler-changed",
            eventId: EventId.make("evt-pause-1"),
            sequence: 4,
            aggregateKind: "thread",
            aggregateId: THREAD_ID,
            occurredAt: T2,
            commandId: null,
            causationEventId: null,
            correlationId: null,
            metadata: {},
            payload: {
              threadId: THREAD_ID,
              handler: pausedHandler,
              previousHandler: botHandlerOf(),
              reason: "human-paused",
              updatedAt: T2,
            },
          });
          yield* Effect.promise(() => waitForEventCount(4));
          expect(postedEvents[3]?.event.event_type).toBe("human_took_over");

          // 5. Handler removed → released
          currentShell = { ...currentShell, handler: null };
          yield* Queue.offer(eventQueue, {
            type: "thread.handler-changed",
            eventId: EventId.make("evt-rel-1"),
            sequence: 5,
            aggregateKind: "thread",
            aggregateId: THREAD_ID,
            occurredAt: T2,
            commandId: null,
            causationEventId: null,
            correlationId: null,
            metadata: {},
            payload: {
              threadId: THREAD_ID,
              handler: null,
              previousHandler: pausedHandler,
              reason: "taken-back",
              updatedAt: T2,
            },
          });
          yield* Effect.promise(() => waitForEventCount(5));
          expect(postedEvents[4]?.event.event_type).toBe("released");
        }),
      ),
    );
  });
});
