/**
 * End-to-end unit & integration tests for X5:
 * Bridge "Bot 2.0 = handler of 1.x chat" (Contract B).
 */
import {
  ApprovalRequestId,
  botHandlerThreadId,
  BotThreadEventType,
  CommandId,
  EnvironmentId,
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

import { ServerEnvironment } from "../environment/Services/ServerEnvironment.ts";
import { makeAssistantPush } from "../manager/Layers/AssistantPush.ts";
import { ManagerSlackService } from "../manager/Layers/SlackConnector.ts";
import { ManagerTelegramService } from "../manager/Layers/TelegramConnector.ts";
import { systemCommandOrigin } from "../orchestration/commandOrigin.ts";
import { decideOrchestrationCommand } from "../orchestration/decider.ts";
import { projectEvent } from "../orchestration/projector.ts";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { SqlitePersistenceMemory } from "../persistence/Layers/Sqlite.ts";
import { ManagerCapabilityTokenRepository } from "../persistence/Services/ManagerCapabilityTokens.ts";
import { ManagerConnectorPendingReplyRepository } from "../persistence/Services/ManagerConnectorPendingReplies.ts";
import { ProjectionPendingApprovalRepository } from "../persistence/Services/ProjectionPendingApprovals.ts";
import {
  ProjectionTurnRepository,
  type ProjectionTurn,
} from "../persistence/Services/ProjectionTurns.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import {
  buildBotThreadEvent,
  daemonComputerId,
  makeBotHandedHost,
  pullBotHandedReplies,
} from "./botHandedHttp.ts";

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

  it("forces synthetic bot:<botId> threadId even if caller passes an existing threadId", async () => {
    const rm = makeReadModel([
      makeReadModelThread(THREAD_ID),
      makeReadModelThread(OTHER_THREAD_ID, { title: "Other chat" }),
    ]);
    const handed = await Effect.runPromise(
      applyCommand(rm, {
        type: "thread.handler.set",
        commandId: CommandId.make("cmd-hand-spoof-tid"),
        threadId: THREAD_ID,
        handler: {
          threadId: OTHER_THREAD_ID,
          kind: "bot",
          botId: BOT_ID,
          mode: "takeover",
        },
        createdAt: T1,
      }),
    );
    expect(handed.readModel.threads[0]?.handler?.threadId).toBe(botHandlerThreadId(BOT_ID));

    // Agent from OTHER_THREAD_ID must NOT be able to release THREAD_ID.
    const hijackExit = await Effect.runPromiseExit(
      decideOrchestrationCommand({
        command: {
          type: "thread.handler.set",
          commandId: CommandId.make("cmd-hijack-release"),
          threadId: THREAD_ID,
          handler: null,
          createdAt: T2,
        },
        readModel: handed.readModel,
        origin: { kind: "agent", threadId: OTHER_THREAD_ID },
      }),
    );
    expect(hijackExit._tag).toBe("Failure");
    expect(String(hijackExit)).toContain("not_your_handled_chat");
  });

  it("enforces TOCTOU invariants in decider for bot-handed system origin", async () => {
    const botOrigin = systemCommandOrigin("bot-handed", `bot:${BOT_ID} corr:c1`);
    const turnCmd: OrchestrationCommand = {
      type: "thread.turn.start",
      commandId: CommandId.make("cmd-bot-turn"),
      threadId: THREAD_ID,
      message: {
        messageId: MessageId.make("msg-bot-1"),
        role: "user",
        text: "Continue task",
        attachments: [],
      },
      runtimeMode: "auto-accept-edits",
      interactionMode: "default",
      createdAt: T2,
    };
    const userInputCmd: OrchestrationCommand = {
      type: "thread.user-input.respond",
      commandId: CommandId.make("cmd-bot-ui"),
      threadId: THREAD_ID,
      requestId: ApprovalRequestId.make("req-ui-1"),
      answers: { q: "yes" },
      createdAt: T2,
    };
    const approvalActivity: OrchestrationThreadActivity = {
      id: EventId.make("act-apr-toctou"),
      tone: "approval",
      kind: "approval.requested",
      summary: "Run migration",
      payload: { requestId: "apr-99", requestKind: "command" },
      turnId: null,
      createdAt: T1,
    };

    // Valid takeover state passes both turn.start and user-input.respond.
    const validRm = makeReadModel([makeReadModelThread(THREAD_ID, { handler: botHandlerOf() })]);
    const okTurn = await Effect.runPromiseExit(
      decideOrchestrationCommand({ command: turnCmd, readModel: validRm, origin: botOrigin }),
    );
    expect(okTurn._tag).toBe("Success");
    const okUi = await Effect.runPromiseExit(
      decideOrchestrationCommand({ command: userInputCmd, readModel: validRm, origin: botOrigin }),
    );
    expect(okUi._tag).toBe("Success");

    // Non-bot / wrong-bot / missing-botId origin rejected.
    const noBotRm = makeReadModel([makeReadModelThread(THREAD_ID, { handler: null })]);
    const noBotExit = await Effect.runPromiseExit(
      decideOrchestrationCommand({ command: turnCmd, readModel: noBotRm, origin: botOrigin }),
    );
    expect(noBotExit._tag).toBe("Failure");
    expect(String(noBotExit)).toContain("not_thread_handler");

    const missingBotIdOrigin = systemCommandOrigin("bot-handed", "no-bot-prefix");
    const missingBotIdExit = await Effect.runPromiseExit(
      decideOrchestrationCommand({
        command: turnCmd,
        readModel: validRm,
        origin: missingBotIdOrigin,
      }),
    );
    expect(missingBotIdExit._tag).toBe("Failure");
    expect(String(missingBotIdExit)).toContain("not_thread_handler");

    // Release (`handler: null`) via bot-handed origin requires matching botId.
    const releaseCmd: OrchestrationCommand = {
      type: "thread.handler.set",
      commandId: CommandId.make("cmd-bot-release-check"),
      threadId: THREAD_ID,
      handler: null,
      reason: "bot-released",
      createdAt: T2,
    };
    const wrongBotRelease = await Effect.runPromiseExit(
      decideOrchestrationCommand({
        command: releaseCmd,
        readModel: validRm,
        origin: systemCommandOrigin("bot-handed", `bot:${OTHER_BOT_ID}`),
      }),
    );
    expect(wrongBotRelease._tag).toBe("Failure");
    expect(String(wrongBotRelease)).toContain("not_your_handled_chat");

    const missingBotRelease = await Effect.runPromiseExit(
      decideOrchestrationCommand({
        command: releaseCmd,
        readModel: validRm,
        origin: missingBotIdOrigin,
      }),
    );
    expect(missingBotRelease._tag).toBe("Failure");
    expect(String(missingBotRelease)).toContain("not_your_handled_chat");

    const ownBotRelease = await Effect.runPromiseExit(
      decideOrchestrationCommand({
        command: releaseCmd,
        readModel: validRm,
        origin: botOrigin,
      }),
    );
    expect(ownBotRelease._tag).toBe("Success");

    // pausedByHuman rejected for both turn.start and user-input.respond.
    const pausedRm = makeReadModel([
      makeReadModelThread(THREAD_ID, { handler: botHandlerOf({ pausedByHuman: true }) }),
    ]);
    for (const cmd of [turnCmd, userInputCmd]) {
      const exit = await Effect.runPromiseExit(
        decideOrchestrationCommand({ command: cmd, readModel: pausedRm, origin: botOrigin }),
      );
      expect(exit._tag).toBe("Failure");
      expect(String(exit)).toContain("paused_by_human");
    }

    // agentsClosedAt rejected for both turn.start and user-input.respond.
    const closedRm = makeReadModel([
      makeReadModelThread(THREAD_ID, { handler: botHandlerOf(), agentsClosedAt: T1 }),
    ]);
    for (const cmd of [turnCmd, userInputCmd]) {
      const exit = await Effect.runPromiseExit(
        decideOrchestrationCommand({ command: cmd, readModel: closedRm, origin: botOrigin }),
      );
      expect(exit._tag).toBe("Failure");
      expect(String(exit)).toContain("agents_closed");
    }

    // drain_and_close rejected for turn.start, allowed for user-input.respond.
    const drainRm = makeReadModel([
      makeReadModelThread(THREAD_ID, { handler: botHandlerOf({ mode: "drain_and_close" }) }),
    ]);
    const drainTurnExit = await Effect.runPromiseExit(
      decideOrchestrationCommand({ command: turnCmd, readModel: drainRm, origin: botOrigin }),
    );
    expect(drainTurnExit._tag).toBe("Failure");
    expect(String(drainTurnExit)).toContain("drain_mode_no_new_turns");

    // Pending approval activity rejected for both turn.start and user-input.respond.
    const approvalRm = makeReadModel([
      makeReadModelThread(THREAD_ID, {
        handler: botHandlerOf(),
        activities: [approvalActivity],
      }),
    ]);
    for (const cmd of [turnCmd, userInputCmd]) {
      const exit = await Effect.runPromiseExit(
        decideOrchestrationCommand({ command: cmd, readModel: approvalRm, origin: botOrigin }),
      );
      expect(exit._tag).toBe("Failure");
      expect(String(exit)).toContain("approval_human_only");
    }

    // thread.approval.respond is always rejected for bot-handed origin.
    const approvalRespondExit = await Effect.runPromiseExit(
      decideOrchestrationCommand({
        command: {
          type: "thread.approval.respond",
          commandId: CommandId.make("cmd-bot-apr"),
          threadId: THREAD_ID,
          requestId: ApprovalRequestId.make("apr-99"),
          decision: "accept",
          createdAt: T2,
        },
        readModel: approvalRm,
        origin: botOrigin,
      }),
    );
    expect(approvalRespondExit._tag).toBe("Failure");
    expect(String(approvalRespondExit)).toContain("approval_human_only");
  });

  it("a chat the led one has started: the write itself is refused once the person has a say there", async () => {
    const child = ThreadId.make("thread-child");
    const middle = ThreadId.make("thread-middle");
    const send = (
      root: Partial<OrchestrationThread>,
      between: Partial<OrchestrationThread>,
      last: Partial<OrchestrationThread> = {},
    ) =>
      Effect.runPromiseExit(
        decideOrchestrationCommand({
          command: {
            type: "thread.turn.start",
            commandId: CommandId.make("cmd-move"),
            threadId: child,
            message: {
              messageId: MessageId.make("msg-move"),
              role: "user",
              text: "Go on",
              attachments: [],
            },
            runtimeMode: "auto-accept-edits",
            interactionMode: "default",
            createdAt: T2,
          },
          readModel: makeReadModel([
            makeReadModelThread(THREAD_ID, { handler: botHandlerOf(), ...root }),
            makeReadModelThread(middle, {
              spawnedByThreadId: THREAD_ID,
              controller: "agent",
              ...between,
            }),
            makeReadModelThread(child, {
              spawnedByThreadId: middle,
              controller: "agent",
              ...last,
            }),
          ]),
          origin: systemCommandOrigin("bot-move", `bot:${BOT_ID}`),
        }),
      ).then((exit) => exit._tag);
    const other = botHandlerOf({ botId: OTHER_BOT_ID });
    expect(await send({}, {})).toBe("Success");
    expect([
      await send({ handler: null }, {}),
      await send({ handler: other }, {}),
      await send({ handler: botHandlerOf({ pausedByHuman: true }) }, {}),
      await send({ agentsClosedAt: T1 }, {}),
      await send({}, { agentsClosedAt: T1 }),
      await send({}, { handler: other }),
      await send({}, { controller: "human" }),
      await send({}, {}, { agentsClosedAt: T1 }),
      await send({}, {}, { controller: "human" }),
    ]).toEqual(Array.from({ length: 9 }, () => "Failure"));
  });

  it("supports human_resumed in BotThreadEventType and canonical daemonComputerId priority", () => {
    expect(Schema.decodeUnknownSync(BotThreadEventType)("human_resumed")).toBe("human_resumed");
    expect(daemonComputerId(142, { UNO_COMPUTER_ID: "ignored" }, "env_mac_1")).toBe("computer:142");
    expect(daemonComputerId(null, { UNO_COMPUTER_ID: "  connect:42  " }, "env_mac_1")).toBe(
      "connect:42",
    );
    expect(daemonComputerId(null, {}, "  env_mac_desktop_7  ")).toBe("env_mac_desktop_7");
    expect(daemonComputerId(null, { UNO_COMPUTER_ID: "   " }, "env_mac_desktop_7")).toBe(
      "env_mac_desktop_7",
    );
    expect(daemonComputerId(null, { UNO_COMPUTER_ID: "   " }, "   ")).toBe("local");
    expect(daemonComputerId(null, {}, null)).toBe("local");
    expect(daemonComputerId(null, {})).toBe("local");
  });
});

describe("X5 · Reverse channel makeBotHandedHost invariants", () => {
  function setupHost(
    shellOverrides: Partial<OrchestrationThreadShell> = {},
    activities: ReadonlyArray<OrchestrationThreadActivity> = [],
    refuse: (command: OrchestrationCommand) => Effect.Effect<never> | null = () => null,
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
          refuse(command) ??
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

  it("a chat let go as finished is Done, one given back to the person is on their list", async () => {
    const finished = setupHost();
    const done = await Effect.runPromise(
      finished.host.reply(THREAD_ID, { bot_id: BOT_ID, action: "release", reason: "finished" }),
    );
    expect(done.status).toBe(200);
    expect(finished.dispatched.map((one) => one.command.type)).toEqual([
      "thread.handler.set",
      "thread.settle",
    ]);
    expect(finished.dispatched[1]?.command).toMatchObject({ threadId: THREAD_ID });
    expect(finished.dispatched[1]?.origin?.kind).toBe("system");

    const back = setupHost();
    await Effect.runPromise(
      back.host.reply(THREAD_ID, {
        bot_id: BOT_ID,
        action: "release",
        reason: "They asked for it",
      }),
    );
    expect(back.dispatched.map((one) => one.command.type)).toEqual(["thread.handler.set"]);
  });

  it("a finished chat that can't be done with is let go all the same", async () => {
    const { host, dispatched } = setupHost({}, [], (command) =>
      command.type === "thread.settle" ? Effect.die("is working and cannot be settled") : null,
    );
    const res = await Effect.runPromise(
      host.reply(THREAD_ID, { bot_id: BOT_ID, action: "release", reason: "finished" }),
    );
    expect(res).toMatchObject({ status: 200, body: { ok: true, action: "release" } });
    expect(dispatched.map((one) => one.command.type)).toEqual(["thread.handler.set"]);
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

  it("rejects send_message with 403 approval_human_only when active approval activity exists even if shell flag lags", async () => {
    const { host, dispatched } = setupHost(
      {
        hasPendingApprovals: false,
      },
      [
        {
          id: EventId.make("act-apr-lag"),
          tone: "approval",
          kind: "approval.requested",
          summary: "Approve shell command",
          payload: { requestId: "apr-lag-1", requestKind: "command" },
          turnId: null,
          createdAt: T1,
        },
      ],
    );
    const res = await Effect.runPromise(
      host.reply(THREAD_ID, {
        bot_id: BOT_ID,
        action: "send_message",
        text: "Proceed anyway",
      }),
    );
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ error: "approval_human_only" });
    expect(dispatched).toHaveLength(0);
  });

  it("pulls queued replies for Mac via pullBotHandedReplies and applies them through host invariants", async () => {
    const { host, dispatched } = setupHost();
    const res = await Effect.runPromise(
      pullBotHandedReplies({
        host,
        token: "uno_usr_test_token",
        computerId: "mac:test-laptop",
        baseUrl: "http://console.test",
        fetchImpl: async (url) => {
          expect(url).toBe(
            "http://console.test/api/v1/work/bots/threads/pending-replies?computer_id=mac%3Atest-laptop",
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
              uno: { apiKey: "uno_usr_test", boxToken: "uno_agt_box", boxId: 142 },
            }),
          } as never);

          const baseLayer = Layer.mergeAll(
            SqlitePersistenceMemory.pipe(Layer.orDie),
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
          expect(postedEvents[0]?.event.box_id).toBe(142);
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

          // 5. Human resumes bot ("Вернуть боту") → human_resumed
          const resumedHandler = botHandlerOf({ pausedByHuman: false, pausedAt: null });
          currentShell = { ...currentShell, handler: resumedHandler };
          yield* Queue.offer(eventQueue, {
            type: "thread.handler-changed",
            eventId: EventId.make("evt-resume-1"),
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
              handler: resumedHandler,
              previousHandler: pausedHandler,
              reason: "bot-resumed",
              updatedAt: T2,
            },
          });
          yield* Effect.promise(() => waitForEventCount(5));
          expect(postedEvents[4]?.event.event_type).toBe("human_resumed");

          // 6. Handler removed → released
          currentShell = { ...currentShell, handler: null };
          yield* Queue.offer(eventQueue, {
            type: "thread.handler-changed",
            eventId: EventId.make("evt-rel-1"),
            sequence: 6,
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
              previousHandler: resumedHandler,
              reason: "taken-back",
              updatedAt: T2,
            },
          });
          yield* Effect.promise(() => waitForEventCount(6));
          expect(postedEvents[5]?.event.event_type).toBe("released");
        }),
      ),
    );
  });

  it("retries failed BotThreadEvent and only remembers sent after ok===true (with in-flight dedup)", async () => {
    let attempts = 0;
    let maxConcurrent = 0;
    let inFlight = 0;
    const currentShell: OrchestrationThreadShell = makeShell(THREAD_ID, {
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
    const currentTurns: Array<ProjectionTurn> = [
      {
        threadId: THREAD_ID,
        turnId: TurnId.make("turn-retry-1"),
        pendingMessageId: MessageId.make("msg-r1"),
        assistantMessageId: MessageId.make("asst-r1"),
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

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const eventQueue = yield* Queue.unbounded<OrchestrationEvent>();
          const baseLayer = Layer.mergeAll(
            SqlitePersistenceMemory.pipe(Layer.orDie),
            Layer.succeed(OrchestrationEngineService, {
              streamDomainEvents: Stream.fromQueue(eventQueue),
              dispatch: () => Effect.succeed({ sequence: 1 }),
            } as never),
            Layer.succeed(ProjectionSnapshotQuery, {
              getThreadShellById: (id: ThreadId) =>
                Effect.succeed(id === THREAD_ID ? Option.some(currentShell) : Option.none()),
              getThreadDetailById: (id: ThreadId) =>
                Effect.succeed(
                  id === THREAD_ID
                    ? Option.some({
                        ...currentShell,
                        messages: [
                          {
                            id: MessageId.make("asst-r1"),
                            role: "assistant",
                            text: "Done after retry",
                            streaming: false,
                            turnId: TurnId.make("turn-retry-1"),
                            createdAt: T2,
                            updatedAt: T2,
                          },
                        ],
                        proposedPlans: [],
                        activities: [],
                        checkpoints: [],
                      } as never)
                    : Option.none(),
                ),
              getProjectShellById: () =>
                Effect.succeed(Option.some({ id: PROJECT_ID, title: "fishcode" } as never)),
              getShellSnapshot: () => Effect.succeed({ threads: [currentShell] } as never),
            } as never),
            Layer.succeed(ProjectionTurnRepository, {
              listByThreadId: () => Effect.succeed(currentTurns),
            } as never),
            Layer.succeed(ProjectionPendingApprovalRepository, {
              listByThreadId: () => Effect.succeed([]),
            } as never),
            Layer.succeed(ManagerCapabilityTokenRepository, {
              list: () => Effect.succeed([]),
            } as never),
            Layer.succeed(ManagerConnectorPendingReplyRepository, {
              listByThread: () => Effect.succeed([]),
              get: () => Effect.succeed(Option.none()),
            } as never),
            Layer.succeed(ManagerTelegramService, {} as never),
            Layer.succeed(ManagerSlackService, {} as never),
            Layer.succeed(ServerSettingsService, {
              getSettings: Effect.succeed({
                uno: { apiKey: "uno_usr_test", boxToken: "uno_agt_box", boxId: 142 },
              }),
            } as never),
          );

          yield* makeAssistantPush({
            tick: "15 millis",
            botEventRetryBaseMs: 25,
            botEventBaseUrl: "http://console.test",
            botEventFetch: async () => {
              inFlight += 1;
              maxConcurrent = Math.max(maxConcurrent, inFlight);
              attempts += 1;
              const currentAttempt = attempts;
              await new Promise((r) => setTimeout(r, 35));
              inFlight -= 1;
              if (currentAttempt === 1) {
                return new Response(JSON.stringify({ error: "bad_gateway" }), { status: 502 });
              }
              return new Response(JSON.stringify({ ok: true }), { status: 200 });
            },
          }).pipe(Effect.provide(baseLayer));

          yield* Queue.offer(eventQueue, {
            type: "thread.handler-changed",
            eventId: EventId.make("evt-retry-hand"),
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

          yield* Effect.promise(async () => {
            for (let i = 0; i < 80; i += 1) {
              if (attempts >= 2 && inFlight === 0) break;
              await new Promise((r) => setTimeout(r, 20));
            }
            // Wait a couple extra ticks to verify rememberSent prevents a 3rd attempt.
            await new Promise((r) => setTimeout(r, 80));
          });

          expect(attempts).toBe(2);
          expect(maxConcurrent).toBe(1);
        }),
      ),
    );
  });

  it("keeps polling Mac pending-replies using canonical computer_id even when all bot chats are paused so release lands", async () => {
    const polledUrls: Array<string> = [];
    const dispatched: Array<OrchestrationCommand> = [];
    const pausedShell: OrchestrationThreadShell = makeShell(THREAD_ID, {
      handler: botHandlerOf({ pausedByHuman: true, pausedAt: T1 }),
    });

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const eventQueue = yield* Queue.unbounded<OrchestrationEvent>();
          const baseLayer = Layer.mergeAll(
            SqlitePersistenceMemory.pipe(Layer.orDie),
            Layer.succeed(OrchestrationEngineService, {
              streamDomainEvents: Stream.fromQueue(eventQueue),
              dispatch: (command: OrchestrationCommand) =>
                Effect.sync(() => {
                  dispatched.push(command);
                  return { sequence: dispatched.length };
                }),
            } as never),
            Layer.succeed(ProjectionSnapshotQuery, {
              getThreadShellById: (id: ThreadId) =>
                Effect.succeed(id === THREAD_ID ? Option.some(pausedShell) : Option.none()),
              getThreadDetailById: (id: ThreadId) =>
                Effect.succeed(
                  id === THREAD_ID
                    ? Option.some({
                        ...pausedShell,
                        messages: [],
                        proposedPlans: [],
                        activities: [],
                        checkpoints: [],
                      } as never)
                    : Option.none(),
                ),
              getProjectShellById: () =>
                Effect.succeed(Option.some({ id: PROJECT_ID, title: "fishcode" } as never)),
              getShellSnapshot: () => Effect.succeed({ threads: [pausedShell] } as never),
            } as never),
            Layer.succeed(ProjectionTurnRepository, {
              listByThreadId: () => Effect.succeed([]),
            } as never),
            Layer.succeed(ProjectionPendingApprovalRepository, {
              listByThreadId: () => Effect.succeed([]),
            } as never),
            Layer.succeed(ManagerCapabilityTokenRepository, {
              list: () => Effect.succeed([]),
            } as never),
            Layer.succeed(ManagerConnectorPendingReplyRepository, {
              listByThread: () => Effect.succeed([]),
              get: () => Effect.succeed(Option.none()),
            } as never),
            Layer.succeed(ManagerTelegramService, {} as never),
            Layer.succeed(ManagerSlackService, {} as never),
            Layer.succeed(ServerSettingsService, {
              getSettings: Effect.succeed({
                uno: { apiKey: "uno_usr_mac", boxToken: "", boxId: null },
              }),
            } as never),
            Layer.succeed(ServerEnvironment, {
              getEnvironmentId: Effect.succeed(EnvironmentId.make("env-mac-live-99")),
            } as never),
          );

          yield* makeAssistantPush({
            env: {},
            tick: "20 millis",
            botEventBaseUrl: "http://console.test",
            botEventFetch: async (url) => {
              polledUrls.push(url);
              return new Response(
                JSON.stringify({
                  replies: [
                    {
                      reply_id: "rel-paused-1",
                      thread_id: THREAD_ID,
                      request: {
                        bot_id: BOT_ID,
                        action: "release",
                        reason: "Released while paused",
                      },
                    },
                  ],
                }),
                { status: 200, headers: { "content-type": "application/json" } },
              );
            },
          }).pipe(Effect.provide(baseLayer));

          yield* Effect.promise(async () => {
            for (let i = 0; i < 60; i += 1) {
              if (dispatched.length >= 1) return;
              await new Promise((r) => setTimeout(r, 20));
            }
          });

          expect(polledUrls[0]).toBe(
            "http://console.test/api/v1/work/bots/threads/pending-replies?computer_id=env-mac-live-99",
          );
          expect(dispatched).toHaveLength(1);
          expect(dispatched[0]).toMatchObject({
            type: "thread.handler.set",
            threadId: THREAD_ID,
            handler: null,
            reason: "bot-released",
          });
        }),
      ),
    );
  });

  it("reads the chat list once while no chat is with a bot, and again right after one is handed", async () => {
    const polledUrls: Array<string> = [];
    const dispatched: Array<OrchestrationCommand> = [];
    let shell: OrchestrationThreadShell = makeShell(THREAD_ID, {});
    let looks = 0;

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const eventQueue = yield* Queue.unbounded<OrchestrationEvent>();
          const baseLayer = Layer.mergeAll(
            SqlitePersistenceMemory.pipe(Layer.orDie),
            Layer.succeed(OrchestrationEngineService, {
              streamDomainEvents: Stream.fromQueue(eventQueue),
              dispatch: (command: OrchestrationCommand) =>
                Effect.sync(() => {
                  dispatched.push(command);
                  return { sequence: dispatched.length };
                }),
            } as never),
            Layer.succeed(ProjectionSnapshotQuery, {
              getThreadShellById: (id: ThreadId) =>
                Effect.succeed(id === THREAD_ID ? Option.some(shell) : Option.none()),
              getThreadDetailById: (id: ThreadId) =>
                Effect.succeed(
                  id === THREAD_ID
                    ? Option.some({
                        ...shell,
                        messages: [],
                        proposedPlans: [],
                        activities: [],
                        checkpoints: [],
                      } as never)
                    : Option.none(),
                ),
              getProjectShellById: () =>
                Effect.succeed(Option.some({ id: PROJECT_ID, title: "fishcode" } as never)),
              getShellSnapshot: () =>
                Effect.sync(() => {
                  looks += 1;
                  return { threads: [shell] } as never;
                }),
            } as never),
            Layer.succeed(ProjectionTurnRepository, {
              listByThreadId: () => Effect.succeed([]),
            } as never),
            Layer.succeed(ProjectionPendingApprovalRepository, {
              listByThreadId: () => Effect.succeed([]),
            } as never),
            Layer.succeed(ManagerCapabilityTokenRepository, {
              list: () => Effect.succeed([]),
            } as never),
            Layer.succeed(ManagerConnectorPendingReplyRepository, {
              listByThread: () => Effect.succeed([]),
              get: () => Effect.succeed(Option.none()),
            } as never),
            Layer.succeed(ManagerTelegramService, {} as never),
            Layer.succeed(ManagerSlackService, {} as never),
            Layer.succeed(ServerSettingsService, {
              getSettings: Effect.succeed({
                uno: { apiKey: "uno_usr_mac", boxToken: "", boxId: null },
              }),
            } as never),
            Layer.succeed(ServerEnvironment, {
              getEnvironmentId: Effect.succeed(EnvironmentId.make("env-mac-live-99")),
            } as never),
          );

          yield* makeAssistantPush({
            env: {},
            tick: "20 millis",
            botEventBaseUrl: "http://console.test",
            botEventFetch: async (url) => {
              polledUrls.push(url);
              return new Response(JSON.stringify({ replies: [] }), {
                status: 200,
                headers: { "content-type": "application/json" },
              });
            },
          }).pipe(Effect.provide(baseLayer));

          yield* Effect.sleep("400 millis");
          // One look by the tick, one by the reconcile at the start; not one per tick.
          expect(looks).toBeLessThanOrEqual(2);
          expect(polledUrls).toHaveLength(0);

          shell = makeShell(THREAD_ID, { handler: botHandlerOf() });
          yield* Queue.offer(eventQueue, {
            type: "thread.handler-changed",
            eventId: EventId.make("evt-look-again"),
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
          yield* Effect.promise(async () => {
            for (let i = 0; i < 100; i += 1) {
              if (polledUrls.some((url) => url.includes("pending-replies"))) return;
              await new Promise((r) => setTimeout(r, 20));
            }
          });
          expect(polledUrls.some((url) => url.includes("pending-replies"))).toBe(true);
        }),
      ),
    );
  });
});
