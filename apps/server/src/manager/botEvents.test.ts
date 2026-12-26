/**
 * What a bot hears of a chat it leads, through the real push loop: requests
 * that are over, a line that is down, a bot that is gone, the plan's limit,
 * several questions, an agent a restart took.
 */
import {
  botHandlerThreadId,
  EventId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  TurnId,
  type BotThreadEvent,
  type OrchestrationCommand,
  type OrchestrationEvent,
  type OrchestrationThreadActivity,
  type OrchestrationThreadShell,
  type ServerProvider,
  type ThreadHandler,
} from "@t3tools/contracts";
import { PLAN_RESUME_SCHEDULED_ACTIVITY } from "@t3tools/shared/planLimitRules";
import { ORPHANED_PROVIDER_SESSION_ERROR } from "@t3tools/shared/turnErrorRetry";
import { Effect, Exit, Layer, Option, Queue, Scope, Stream } from "effect";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";

import { ServerConfig } from "../config.ts";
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
import { ProviderRegistry } from "../provider/Services/ProviderRegistry.ts";
import { ProviderService } from "../provider/Services/ProviderService.ts";
import {
  makeBotHandedHost,
  resolvedRequestOf,
  type BotHandedHost,
} from "../remoteComputers/botHandedHttp.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { EMPTY_PUSH_STATE } from "./assistantPush.ts";
import { openBotRequests } from "./botEventKeys.ts";
import { makeAssistantPush } from "./Layers/AssistantPush.ts";
import { ManagerSlackService } from "./Layers/SlackConnector.ts";
import { ManagerTelegramService } from "./Layers/TelegramConnector.ts";
import { pushStateFile, writePushState } from "./pushStateFile.ts";
import type { AssistantPushServiceShape } from "./Services/AssistantPush.ts";

const THREAD_ID = ThreadId.make("thread-shop");
const STARTED_ID = ThreadId.make("thread-photos");
const BOT_ID = "bot-shop";
const TASK_ID = "task-1";
/** Long enough ago for everything that waits a moment for a later word. */
const AGO = new Date(Date.now() - 600_000).toISOString();
const LATER = new Date(Date.now() - 300_000).toISOString();

const handler = {
  threadId: botHandlerThreadId(BOT_ID),
  kind: "bot" as const,
  botId: BOT_ID,
  mode: "takeover" as const,
  pausedByHuman: false,
  pausedAt: null,
  attachedTaskId: TASK_ID,
  label: "Shop",
  title: "Shop",
  handedAt: AGO,
};

const activity = (
  kind: string,
  payload: Record<string, unknown>,
  createdAt = LATER,
): OrchestrationThreadActivity =>
  ({
    id: EventId.make(`act-${Math.random()}`),
    tone: "info",
    kind,
    summary: kind,
    payload,
    turnId: TurnId.make("turn-1"),
    createdAt,
  }) as OrchestrationThreadActivity;

interface Chat {
  shell: OrchestrationThreadShell;
  turns: Array<ProjectionTurn>;
  text: string;
  /** When its last words were written; absent: as the step ended. */
  wroteAt?: string;
  activities: Array<OrchestrationThreadActivity>;
  /** When the live agent was started; null: there is none; undefined: nobody can say. */
  agentSince: string | null | undefined;
  /** The agents signed in on this computer. */
  agents: ReadonlyArray<string>;
  /** A chat this one has started. */
  started?: { shell: OrchestrationThreadShell; turns: Array<ProjectionTurn>; text?: string };
  /** What the service answers to an event. */
  answer: (event: BotThreadEvent) => { readonly status: number; readonly body?: unknown };
  /** What the service does first; the event is on its way meanwhile. */
  before?: (event: BotThreadEvent) => Promise<unknown>;
}

interface Stand {
  readonly chat: Chat;
  readonly events: Array<BotThreadEvent>;
  readonly dispatched: Array<OrchestrationCommand>;
  readonly push: AssistantPushServiceShape;
  readonly host: BotHandedHost;
  readonly unreached: Array<string>;
  /** The chat is handed to the bot. */
  readonly hand: (at?: string, from?: ThreadHandler) => Promise<void>;
  /** The person keeps agents out of the chat, or lets them in again. */
  readonly close: (at: string | null) => Promise<void>;
  /** Something happened in the chat. */
  readonly touch: () => Promise<void>;
  /** The person presses Stop in the chat itself. */
  readonly stop: () => Promise<void>;
  /** The app is closed and opened again: only what it has written down is left. */
  readonly restart: () => Promise<void>;
  readonly until: (met: () => boolean) => Promise<void>;
}

const shellOf = (more: Partial<OrchestrationThreadShell> = {}): OrchestrationThreadShell =>
  ({
    id: THREAD_ID,
    projectId: ProjectId.make("proj-shop"),
    title: "Safari button",
    modelSelection: {
      instanceId: ProviderInstanceId.make("claudeAgent"),
      model: "claude-opus-4-6",
    },
    runtimeMode: "auto-accept-edits",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    latestTurn: null,
    createdAt: AGO,
    updatedAt: AGO,
    archivedAt: null,
    session: null,
    latestUserMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    handler,
    ...more,
  }) as OrchestrationThreadShell;

const session = (status: string, lastError: string | null = null) =>
  ({
    threadId: THREAD_ID,
    status,
    providerName: "claudeAgent",
    runtimeMode: "auto-accept-edits",
    activeTurnId: status === "running" ? TurnId.make("turn-1") : null,
    lastError,
    updatedAt: LATER,
  }) as OrchestrationThreadShell["session"];

const turn = (state: "running" | "completed" | "error" | "interrupted"): ProjectionTurn => ({
  threadId: THREAD_ID,
  turnId: TurnId.make("turn-1"),
  pendingMessageId: MessageId.make("msg-1"),
  assistantMessageId: MessageId.make("asst-1"),
  state,
  requestedAt: AGO,
  startedAt: AGO,
  completedAt: state === "running" ? null : LATER,
  checkpointTurnCount: null,
  checkpointRef: null,
  checkpointStatus: null,
  checkpointFiles: [],
  sourceProposedPlanThreadId: null,
  sourceProposedPlanId: null,
});

const run = (chatOf: Partial<Chat>, body: (stand: Stand) => Promise<void>) => {
  const chat: Chat = {
    shell: shellOf(),
    turns: [turn("running")],
    text: "Done.",
    activities: [],
    agentSince: undefined,
    agents: ["claudeAgent"],
    answer: () => ({ status: 200, body: { ok: true } }),
    ...chatOf,
  };
  const events: Array<BotThreadEvent> = [];
  const dispatched: Array<OrchestrationCommand> = [];
  const unreached: Array<string> = [];
  // What the app writes down, for a second start of it.
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "bot-events-"));
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const queue = yield* Queue.unbounded<OrchestrationEvent>();
        const engine = {
          streamDomainEvents: Stream.fromQueue(queue),
          dispatch: (command: OrchestrationCommand) =>
            Effect.sync(() => {
              dispatched.push(command);
              if (command.type === "thread.activity.append") {
                chat.activities = [...chat.activities, command.activity];
                chat.shell = {
                  ...chat.shell,
                  hasPendingApprovals: false,
                  hasPendingUserInput: false,
                };
              }
              return { sequence: dispatched.length };
            }),
        };
        const projections = {
          getThreadShellById: (id: ThreadId) =>
            Effect.succeed(
              id === THREAD_ID
                ? Option.some(chat.shell)
                : id === STARTED_ID
                  ? Option.fromNullishOr(chat.started?.shell)
                  : Option.none(),
            ),
          getThreadDetailById: (id: ThreadId) =>
            Effect.succeed(
              id === STARTED_ID && chat.started !== undefined
                ? Option.some({
                    ...chat.started.shell,
                    messages:
                      chat.started.text === undefined
                        ? []
                        : [{ role: "assistant", text: chat.started.text, streaming: false }],
                    proposedPlans: [],
                    activities: [],
                    checkpoints: [],
                  } as never)
                : id === THREAD_ID
                  ? Option.some({
                      ...chat.shell,
                      messages: [
                        {
                          id: MessageId.make("asst-1"),
                          role: "assistant",
                          text: chat.text,
                          streaming: false,
                          turnId: TurnId.make("turn-1"),
                          createdAt: chat.wroteAt ?? chat.turns.at(-1)?.completedAt ?? LATER,
                          updatedAt: chat.wroteAt ?? chat.turns.at(-1)?.completedAt ?? LATER,
                        },
                      ],
                      proposedPlans: [],
                      activities: chat.activities,
                      checkpoints: [],
                    } as never)
                  : Option.none(),
            ),
          getProjectShellById: () =>
            Effect.succeed(
              Option.some({ id: ProjectId.make("proj-shop"), title: "Shop" } as never),
            ),
          getShellSnapshot: () => Effect.succeed({ threads: [chat.shell] } as never),
        };
        const layer = Layer.mergeAll(
          SqlitePersistenceMemory.pipe(Layer.orDie),
          Layer.succeed(OrchestrationEngineService, engine as never),
          Layer.succeed(ProjectionSnapshotQuery, projections as never),
          Layer.succeed(ProjectionTurnRepository, {
            listByThreadId: ({ threadId }: { threadId: ThreadId }) =>
              Effect.sync(() =>
                threadId === STARTED_ID ? (chat.started?.turns ?? []) : chat.turns,
              ),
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
          Layer.succeed(ServerConfig, { stateDir } as never),
          Layer.succeed(ProviderRegistry, {
            getProviders: Effect.sync(() =>
              chat.agents.map(
                (driver) =>
                  ({
                    instanceId: driver,
                    driver,
                    enabled: true,
                    installed: true,
                    status: "ready",
                    auth: {
                      status: "authenticated",
                      type: driver === "codex" ? "chatgpt" : "max",
                    },
                    models: [{ slug: "best", name: "Best", isCustom: false }],
                  }) as unknown as ServerProvider,
              ),
            ),
          } as never),
          chat.agentSince === undefined
            ? Layer.empty
            : Layer.succeed(ProviderService, {
                listSessions: () =>
                  Effect.sync(() =>
                    chat.agentSince ? [{ threadId: THREAD_ID, createdAt: chat.agentSince }] : [],
                  ),
              } as never),
        );
        const context = yield* Layer.build(layer);
        if (chat.started !== undefined) {
          yield* Effect.promise(() =>
            writePushState(pushStateFile(stateDir), {
              ...EMPTY_PUSH_STATE,
              watches: [
                {
                  threadId: STARTED_ID,
                  assistantProjectId: "",
                  conversationThreadId: THREAD_ID,
                  via: null,
                  since: AGO,
                  startedAt: AGO,
                  chat: true,
                },
              ],
            }),
          );
        }
        const open = makeAssistantPush({
          tick: "10 millis",
          botEventBaseUrl: "http://console.test",
          botEventRetryBaseMs: 15,
          botEventFetch: async (url, init) => {
            if (!url.endsWith("/thread-events")) return Response.json({ replies: [] });
            const event = JSON.parse(String(init?.body ?? "{}")) as BotThreadEvent;
            events.push(event);
            await chat.before?.(event);
            const { status, body: said } = chat.answer(event);
            return Response.json(said ?? {}, { status });
          },
        }).pipe(Effect.provide(context));
        let running = yield* Scope.make();
        const push = yield* open.pipe(Scope.provide(running));
        yield* Effect.addFinalizer(() => Scope.close(running, Exit.void));
        yield* Effect.forkScoped(
          push.botUnreached!.pipe(
            Stream.runForEach((threadId) => Effect.sync(() => unreached.push(threadId))),
          ),
        );
        const offer = (event: Record<string, unknown>) =>
          Effect.runPromise(
            Queue.offer(queue, {
              eventId: EventId.make(`evt-${Math.random()}`),
              sequence: 1,
              aggregateKind: "thread",
              aggregateId: THREAD_ID,
              occurredAt: LATER,
              commandId: null,
              causationEventId: null,
              correlationId: null,
              metadata: {},
              ...event,
            } as never),
          ).then(() => undefined);
        yield* Effect.promise(() =>
          body({
            chat,
            events,
            dispatched,
            unreached,
            push,
            host: makeBotHandedHost({
              engine: engine as never,
              projections: projections as never,
              providers: Effect.succeed([]),
            }),
            close: (at) => {
              chat.shell = { ...chat.shell, agentsClosedAt: at };
              return offer({
                type: "thread.meta-updated",
                payload: { threadId: THREAD_ID, agentsClosedAt: at, updatedAt: LATER },
              });
            },
            hand: (at = AGO, from) =>
              offer({
                type: "thread.handler-changed",
                payload: {
                  threadId: THREAD_ID,
                  handler: { ...handler, handedAt: at },
                  previousHandler: from ?? null,
                  reason: "handed",
                  updatedAt: at,
                },
              }),
            touch: () =>
              offer({
                type: "thread.activity-appended",
                payload: { threadId: THREAD_ID, activity: activity("note", {}) },
              }),
            stop: () =>
              offer({
                type: "thread.turn-interrupt-requested",
                payload: { threadId: THREAD_ID, turnId: TurnId.make("turn-1"), createdAt: LATER },
              }),
            restart: () =>
              Effect.runPromise(
                Effect.gen(function* () {
                  yield* Scope.close(running, Exit.void);
                  running = yield* Scope.make();
                  yield* open.pipe(Scope.provide(running));
                }),
              ),
            until: async (met) => {
              for (let i = 0; i < 300; i += 1) {
                if (met()) return;
                await new Promise((resolve) => setTimeout(resolve, 10));
              }
              throw new Error(`Timed out; events: ${JSON.stringify(events, null, 1)}`);
            },
          }),
        );
      }),
    ),
  ).finally(() => fs.rmSync(stateDir, { recursive: true, force: true }));
};

const quiet = () => new Promise((resolve) => setTimeout(resolve, 120));

const asksToRun = (): Partial<Chat> => ({
  shell: shellOf({ hasPendingApprovals: true, session: session("running") }),
  activities: [
    activity("approval.requested", {
      requestId: "apr-1",
      requestKind: "command",
      detail: "npm run deploy:test",
    }),
  ],
});

describe("a chat a bot leads", () => {
  it("asks for permission with the command itself, and says when it was given", async () => {
    await run(asksToRun(), async ({ chat, events, hand, touch, until }) => {
      await hand();
      await until(() => events.length === 1);
      expect(events[0]).toMatchObject({
        event_type: "approval_required",
        attached_task_id: TASK_ID,
        approval_request: { request_id: "apr-1", kind: "command", detail: "npm run deploy:test" },
      });

      // Allowed, in the app or in the chat itself: the agent works on.
      chat.activities.push(
        activity("approval.resolved", { requestId: "apr-1", decision: "accept" }),
      );
      chat.shell = shellOf({ session: session("running") });
      await touch();
      await until(() => events.length === 2);
      expect(events[1]).toMatchObject({
        event_type: "human_resumed",
        resolved_request: { request_id: "apr-1", kind: "approval", decision: "accept" },
      });
      await touch();
      await quiet();
      expect(events).toHaveLength(2);
    });
  });

  it("tells how a step ended with the last words of it, written down a moment after its end", async () => {
    const ended = { ...turn("completed"), completedAt: new Date().toISOString() };
    const over = shellOf({ session: session("ready") });
    await run(
      { shell: over, turns: [ended], text: "Making smaller copies." },
      async ({ chat, events, hand, until }) => {
        await hand();
        await quiet();
        expect(events).toEqual([]);
        chat.text = "Done: the catalog opens in 1.1 seconds.";
        await until(() => events.length === 1);
        expect(events[0]).toMatchObject({
          event_type: "turn_completed",
          last_assistant_text: "Done: the catalog opens in 1.1 seconds.",
        });
      },
    );
  });

  describe("was in the middle of a step when the bot got it", () => {
    // Outside git the row of a step takes the end of its first words, long before the step is over.
    const firstWords = { ...turn("completed"), completedAt: new Date(0).toISOString() };

    it("the bot hears of the end of that step, with its last words", async () => {
      await run(
        { shell: shellOf({ session: session("running") }), turns: [firstWords] },
        async ({ chat, events, hand, touch, until }) => {
          await hand(new Date(Date.now() - 100_000).toISOString());
          await quiet();
          expect(events).toEqual([]);
          chat.shell = { ...chat.shell, session: session("ready") };
          chat.text = "Then the desserts. The menu is complete.";
          await touch();
          await until(() => events.length > 0);
          expect(events).toMatchObject([
            {
              event_type: "turn_completed",
              last_assistant_text: "Then the desserts. The menu is complete.",
            },
          ]);
        },
      );
    });

    it("also when that was while nobody looked", async () => {
      await run(
        { shell: shellOf({ session: session("ready") }), turns: [firstWords], wroteAt: LATER },
        async ({ events, hand, until }) => {
          await hand(new Date(Date.parse(LATER) - 1_000).toISOString());
          await until(() => events.length > 0);
          expect(events).toMatchObject([{ event_type: "turn_completed" }]);
        },
      );
    });

    it("a step that was over by then is no news", async () => {
      await run(
        { shell: shellOf({ session: session("ready") }), turns: [firstWords] },
        async ({ events, hand, touch }) => {
          await hand(new Date(Date.now() - 100_000).toISOString());
          await touch();
          await quiet();
          expect(events).toEqual([]);
        },
      );
    });
  });

  describe("ended its turn, but what it started still runs", () => {
    const behind = (count: number) =>
      shellOf({
        session: session("ready"),
        ...(count > 0 ? { backgroundWork: { count, since: AGO } } : {}),
      });
    const justNow = () => ({ ...turn("completed"), completedAt: new Date().toISOString() });
    const past = { ...turn("completed"), completedAt: new Date(Date.now() - 5_000).toISOString() };

    it("is not done yet: the bot hears of the turn it wakes with", async () => {
      await run(
        { shell: behind(2), turns: [past], text: "Two agents are on it." },
        async ({ chat, events, hand, touch, until }) => {
          await hand();
          await quiet();
          await touch();
          await quiet();
          expect(events).toEqual([]);
          chat.shell = behind(0);
          chat.turns = [
            past,
            {
              ...justNow(),
              turnId: TurnId.make("turn-2"),
              requestedAt: new Date(Date.now() - 4_000).toISOString(),
              completedAt: new Date(Date.now() - 3_000).toISOString(),
            },
          ];
          chat.text = "Both are finished.";
          await touch();
          await until(() => events.length === 1);
          expect(events[0]).toMatchObject({ event_type: "turn_completed" });
          expect(events[0]).not.toHaveProperty("work_goes_on");
        },
      );
    });

    it("never woke: told when nothing has run for a while", async () => {
      await run(
        { shell: behind(1), turns: [past], text: "Two agents are on it." },
        async ({ chat, events, hand, touch, until }) => {
          await hand();
          await quiet();
          chat.shell = behind(0);
          await touch();
          await quiet();
          expect(events).toEqual([]);
          await until(() => events.length === 1);
          expect(events[0]).toMatchObject({ last_assistant_text: "Two agents are on it." });
        },
      );
    });

    it("asks something meanwhile: the bot hears it at once, and that the work goes on", async () => {
      await run(
        { shell: behind(1), turns: [past], text: "One agent is on it. Which address is right?" },
        async ({ events, hand, until }) => {
          await hand();
          await until(() => events.length === 1);
          expect(events[0]).toMatchObject({ event_type: "turn_completed", work_goes_on: true });
        },
      );
    });

    it("a server it left running doesn't keep the bot waiting for ever", async () => {
      const long = { ...past, completedAt: new Date(Date.now() - 31 * 60_000).toISOString() };
      await run(
        {
          shell: behind(1),
          turns: [{ ...long, requestedAt: long.completedAt }],
          text: "The site runs.",
        },
        async ({ events, hand, until }) => {
          await hand(new Date(Date.now() - 3_600_000).toISOString());
          await until(() => events.length === 1);
          expect(events[0]).not.toHaveProperty("work_goes_on");
        },
      );
    });
  });

  describe("ended its turn, and a chat it has started", () => {
    const endedAt = new Date(Date.now() - 90_000).toISOString();
    const root = {
      shell: shellOf({ session: session("ready") }),
      turns: [{ ...turn("completed"), completedAt: endedAt }],
      text: "The photos are with another chat.",
    };
    const started = (
      more: Partial<OrchestrationThreadShell> = {},
    ): NonNullable<Chat["started"]> => ({
      shell: shellOf({
        id: STARTED_ID,
        title: "Photos",
        handler: null,
        spawnedByThreadId: THREAD_ID,
        controller: "agent",
        session: { ...session("running")!, threadId: STARTED_ID },
        latestTurn: { turnId: TurnId.make("turn-9"), state: "running" } as never,
        ...more,
      }),
      turns: [{ ...turn("running"), threadId: STARTED_ID, turnId: TurnId.make("turn-9") }],
    });
    const asks = { hasPendingApprovals: true };
    const fell = {
      session: { ...session("error", "The disk is full")!, threadId: STARTED_ID },
      latestTurn: { turnId: TurnId.make("turn-9"), state: "error", completedAt: LATER } as never,
    };
    const stands = (state: string) => [{ chat: STARTED_ID, chat_title: "Photos", state }];

    it("works: the bot waits; then that one asks the person, and it hears at once", async () => {
      const chat = started();
      await run({ ...root, started: chat }, async ({ events, hand, touch, until }) => {
        await hand();
        await quiet();
        expect(events).toEqual([]);
        chat.shell = started(asks).shell;
        await touch();
        await until(() => events.length === 1);
        expect(events[0]).toMatchObject({ event_type: "turn_completed", stands: stands("asks") });
        expect(events[0]).not.toHaveProperty("work_goes_on");
        // Allowed: it works again, and that is no news of the first.
        chat.shell = started().shell;
        await touch();
        await quiet();
        expect(events).toHaveLength(1);
      });
    });

    it("has fallen: said with the end of the first", async () => {
      await run({ ...root, started: started(fell) }, async ({ events, hand, until }) => {
        await hand();
        await until(() => events.length === 1);
        expect(events[0]).toMatchObject({ event_type: "turn_completed", stands: stands("failed") });
      });
    });

    it("ran into its limit, which Claude Code says as an answer: the first is not done with it", async () => {
      const over = {
        session: { ...session("ready")!, threadId: STARTED_ID },
        latestTurn: { turnId: TurnId.make("turn-9"), state: "completed", completedAt: LATER },
      } as never;
      for (const [text, heard] of [
        ["You've hit your limit · resets 3pm (Europe/Lisbon)", stands("limit")],
        ["The photos are ready.", undefined],
      ] as const) {
        await run(
          { ...root, started: { ...started(over), text } },
          async ({ events, hand, until }) => {
            await hand();
            await until(() => events.length === 1);
            expect(events[0]).toMatchObject({ event_type: "turn_completed" });
            expect(events[0]!.stands).toEqual(heard);
          },
        );
      }
    });

    it("works for longer than the bot waits: told, and that the work goes on", async () => {
      const ago = new Date(Date.now() - 31 * 60_000).toISOString();
      await run(
        {
          ...root,
          turns: [{ ...turn("completed"), requestedAt: ago, completedAt: ago }],
          started: started(),
        },
        async ({ events, hand, until }) => {
          await hand(new Date(Date.now() - 3_600_000).toISOString());
          await until(() => events.length === 1);
          expect(events[0]).toMatchObject({ event_type: "turn_completed", work_goes_on: true });
          expect(events[0]).not.toHaveProperty("stands");
        },
      );
    });

    it("the person has that one, or closed it to agents: nothing of it reaches the bot", async () => {
      for (const taken of [{ controller: "human" as const }, { agentsClosedAt: AGO }]) {
        await run(
          { ...root, started: started({ ...asks, ...taken }) },
          async ({ events, hand, until }) => {
            await hand();
            await until(() => events.length === 1);
            expect(events[0]).toMatchObject({ event_type: "turn_completed" });
            expect(events[0]).not.toHaveProperty("stands");
          },
        );
      }
    });
  });

  it("another chat led it: that one hears once that a bot does now, and writes there no more", async () => {
    const leader = shellOf({ id: STARTED_ID, title: "Coordinator", handler: null });
    const busy = { ...leader, session: { ...session("running")!, threadId: STARTED_ID } };
    const was: ThreadHandler = {
      threadId: STARTED_ID,
      kind: "chat",
      title: "Coordinator",
      handedAt: AGO,
    };
    await run(
      { shell: shellOf({ session: session("running") }), started: { shell: busy, turns: [] } },
      async ({ chat, dispatched, hand, push, until }) => {
        const led = () =>
          Effect.runPromise(push.ledUntilNow!({ threadId: THREAD_ID, leaderThreadId: STARTED_ID }));
        const told = () => dispatched.filter((command) => command.type === "thread.turn.start");
        expect(await led()).toBe(false);
        await hand(AGO, was);
        await quiet();
        // It is at work: it hears that after its step, and has no say in the chat meanwhile.
        expect([told().length, await led()]).toEqual([0, true]);
        chat.started = { shell: leader, turns: [] };
        await until(() => told().length === 1);
        expect(told()[0]).toMatchObject({
          threadId: STARTED_ID,
          message: { text: expect.stringContaining("The bot “Shop” leads it now.") },
        });
        await quiet();
        expect([told().length, await led()]).toEqual([1, false]);
      },
    );
  });

  it("closed to agents by the person: nothing of it reaches the bot, and it asks them itself", async () => {
    await run(asksToRun(), async ({ chat, events, close, hand, touch, push, until }) => {
      await hand();
      await until(() => events.length === 1);
      await close(LATER);
      await until(() => events.length === 2);
      expect(events.at(-1)).toMatchObject({ event_type: "human_took_over" });
      const known = events.length;
      chat.shell = { ...shellOf({ session: session("ready") }), agentsClosedAt: LATER };
      chat.turns = [turn("completed")];
      await touch();
      await quiet();
      expect(events).toHaveLength(known);
      expect(await Effect.runPromise(push.botAsksFor!(THREAD_ID))).toBe(false);
      await close(null);
      await until(() => events.some((event) => event.event_type === "turn_completed"));
      expect(events[known]).toMatchObject({ event_type: "human_resumed" });
    });
  });

  it("sends an event until it is heard, always under the same id", async () => {
    let calls = 0;
    await run(
      {
        ...asksToRun(),
        answer: () => ({ status: (calls += 1) < 4 ? 502 : 200, body: { ok: true } }),
      },
      async ({ events, hand, push, unreached, until }) => {
        await hand();
        await until(() => events.length === 4);
        await quiet();
        expect(events).toHaveLength(4);
        expect(new Set(events.map((event) => event.event_id)).size).toBe(1);
        // Four tries are a hiccup: the chat stayed quiet all the time.
        expect(unreached).toEqual([]);
        expect(await Effect.runPromise(push.botAsksFor!(THREAD_ID))).toBe(true);
      },
    );
  });

  it("a bot that talks with the person meanwhile is asked again soon, and the chat stays quiet", async () => {
    let calls = 0;
    await run(
      {
        ...asksToRun(),
        answer: () => ({ status: (calls += 1) < 9 ? 425 : 200, body: { error: "BOT_BUSY" } }),
      },
      async ({ events, hand, push, unreached, until }) => {
        await hand();
        await until(() => events.length === 9);
        await quiet();
        expect(events).toHaveLength(9);
        expect(new Set(events.map((event) => event.event_id)).size).toBe(1);
        // Longer than a line that is down would be waited for.
        expect(unreached).toEqual([]);
        expect(await Effect.runPromise(push.botAsksFor!(THREAD_ID))).toBe(true);
      },
    );
  });

  it("asks the person itself while the bot can't be told, and is quiet again when it can", async () => {
    let up = false;
    await run(
      {
        ...asksToRun(),
        answer: () => (up ? { status: 200, body: { ok: true } } : { status: 503 }),
      },
      async ({ events, hand, push, unreached, until }) => {
        const quietNow = () => Effect.runPromise(push.botAsksFor!(THREAD_ID));
        await hand();
        await until(() => unreached.length === 1);
        expect(unreached).toEqual([THREAD_ID]);
        expect(await quietNow()).toBe(false);
        const tries = events.length;
        await until(() => events.length > tries);
        up = true;
        await until(() => events.length > tries + 1);
        await quiet();
        expect(await quietNow()).toBe(true);
        expect(unreached).toHaveLength(1);
      },
    );
  });

  it("is the person's again when its work was stopped in the bot", async () => {
    await run(
      {
        ...asksToRun(),
        answer: () => ({
          status: 200,
          body: { ok: true, ignored: true, reason: "task_closed_or_released" },
        }),
      },
      async ({ dispatched, hand, until }) => {
        await hand();
        await until(() => dispatched.length > 0);
        expect(dispatched[0]).toMatchObject({
          type: "thread.handler.set",
          threadId: THREAD_ID,
          handler: null,
        });
      },
    );
  });

  it("says that the plan's limit stopped it, and when it goes on by itself", async () => {
    const resumeAt = new Date(Date.now() + 3_600_000).toISOString();
    await run(
      {
        // Claude Code ends such a turn well, with the limit as its answer.
        turns: [turn("completed")],
        text: "You've hit your usage limit · resets 3pm",
        shell: shellOf({ session: session("ready") }),
        activities: [activity(PLAN_RESUME_SCHEDULED_ACTIVITY, { resumeAt })],
      },
      async ({ chat, events, hand, touch, until }) => {
        await hand();
        await until(() => events.length === 1);
        expect(events[0]).toMatchObject({ event_type: "error", resume_at: resumeAt });
        // The computer sends it on: it waits for no limit any more.
        chat.turns = [turn("running")];
        chat.shell = shellOf({ session: session("running") });
        await touch();
        await until(() => events.length === 2);
        expect(events[1]).toMatchObject({
          event_type: "human_resumed",
          resolved_request: { request_id: "limit" },
        });
      },
    );
  });

  describe("the plan's limit, and what can be done about it", () => {
    const FULL = "You've hit your usage limit · resets 3pm";
    const atLimit: Partial<Chat> = {
      turns: [turn("completed")],
      text: FULL,
      shell: shellOf({
        session: session("ready"),
        latestTurn: { turnId: TurnId.make("turn-1"), state: "completed" } as never,
      }),
      activities: [activity(PLAN_RESUME_SCHEDULED_ACTIVITY, { resumeAt: LATER })],
    };

    it("somebody else is signed in here: the chat can go on with them", async () => {
      await run(
        { ...atLimit, agents: ["claudeAgent", "codex"] },
        async ({ events, hand, until }) => {
          await hand();
          await until(() => events.length === 1);
          expect(events[0]!.limit).toEqual({
            can_move: true,
            harness: "claude",
            model: "claude-opus-4-6",
            // Nothing is written of who chose the model: the bot asks.
            by_person: true,
          });
        },
      );
    });

    it("nobody else is: it can't", async () => {
      await run(atLimit, async ({ events, hand, until }) => {
        await hand();
        await until(() => events.length === 1);
        expect(events[0]!.limit).toMatchObject({ can_move: false, harness: "claude" });
      });
    });

    it("on a Mac the bot does not see that the chat stayed: it is told once more", async () => {
      await run(
        { ...atLimit, agents: ["claudeAgent", "codex"] },
        async ({ events, hand, host, until }) => {
          await hand();
          await until(() => events.length === 1);
          const { status } = await Effect.runPromise(
            host.reply(
              THREAD_ID,
              {
                bot_id: BOT_ID,
                action: "send_message",
                text: "Go on.",
                correlation_id: "move-1",
                answers: { move_harness: "codex" },
              },
              { queue: true },
            ),
          );
          expect(status).toBe(409);
          await until(() => events.length === 2);
          expect(events[1]).toMatchObject({ event_type: "error", limit: { can_move: false } });
          await quiet();
          expect(events).toHaveLength(2);
        },
      );
    });

    const works = shellOf({ session: session("running") });
    const started = (
      more: Partial<OrchestrationThreadShell> = {},
    ): NonNullable<Chat["started"]> => ({
      shell: shellOf({
        id: STARTED_ID,
        title: "Photos",
        handler: null,
        spawnedByThreadId: THREAD_ID,
        controller: "agent",
        session: { ...session("error", FULL)!, threadId: STARTED_ID, providerName: "codex" },
        latestTurn: { turnId: TurnId.make("turn-9"), state: "error" } as never,
        ...more,
      }),
      turns: [{ ...turn("error"), threadId: STARTED_ID, turnId: TurnId.make("turn-9") }],
    });

    it("a chat it has started stands: the bot hears which one, by the way of the first", async () => {
      await run(
        { shell: works, agents: ["claudeAgent", "codex"], started: started() },
        async ({ events, until }) => {
          await until(() => events.length === 1);
          expect(events[0]).toMatchObject({
            event_type: "error",
            thread_id: THREAD_ID,
            attached_task_id: TASK_ID,
            turn_count: 1,
            limit: { can_move: true, harness: "codex", chat: STARTED_ID, chat_title: "Photos" },
          });
          await quiet();
          expect(events).toHaveLength(1);
        },
      );
    });

    it("nobody can take that one, or the person writes there: only its starter hears of it", async () => {
      await run({ shell: works, agents: ["codex"], started: started() }, async ({ events }) => {
        await quiet();
        expect(events).toEqual([]);
      });
      await run(
        {
          shell: works,
          agents: ["claudeAgent", "codex"],
          started: started({ controller: "human" }),
        },
        async ({ events }) => {
          await quiet();
          expect(events).toEqual([]);
        },
      );
    });

    it("it stopped long before the bot had the work: left as it is", async () => {
      const chat = started();
      await run(
        {
          shell: works,
          agents: ["claudeAgent", "codex"],
          started: {
            ...chat,
            turns: chat.turns.map((row) => ({ ...row, completedAt: "2026-01-01T00:00:00.000Z" })),
          },
        },
        async ({ events }) => {
          await quiet();
          expect(events).toEqual([]);
        },
      );
    });

    it("no bot leads the first one: nobody is told anything new", async () => {
      await run(
        {
          shell: shellOf({ handler: null, session: session("running") }),
          agents: ["claudeAgent", "codex"],
          started: started(),
        },
        async ({ events }) => {
          await quiet();
          expect(events).toEqual([]);
        },
      );
    });
  });

  it("puts several questions one after another and gets the answers together", async () => {
    await run(
      {
        shell: shellOf({ hasPendingUserInput: true, session: session("running") }),
        activities: [
          activity("user-input.requested", {
            requestId: "ask-1",
            questions: [
              { id: "where", question: "Where to?", options: [{ label: "Mail" }] },
              { id: "when", question: "When?", options: [{ label: "Now" }] },
            ],
          }),
        ],
      },
      async ({ dispatched, events, hand, host, until }) => {
        const answer = (answers: Record<string, string>) =>
          Effect.runPromise(
            host.reply(THREAD_ID, {
              bot_id: BOT_ID,
              action: "answer_user_input",
              request_id: "ask-1",
              answers,
            }),
          );
        await hand();
        await until(() => events.length === 1);
        expect(events[0]?.user_input_request?.questions?.map((q) => q.id)).toEqual([
          "where",
          "when",
        ]);
        const first = await answer({ where: "Mail" });
        expect(first).toMatchObject({ status: 200, body: { questions_left: 1 } });
        expect(dispatched).toEqual([]);
        await until(() => events.length === 2);
        expect(events[1]?.user_input_request?.questions?.map((q) => q.id)).toEqual(["when"]);
        expect(events[1]?.event_id).not.toBe(events[0]?.event_id);
        await answer({ when: "Now" });
        expect(dispatched).toHaveLength(1);
        expect(dispatched[0]).toMatchObject({
          type: "thread.user-input.respond",
          requestId: "ask-1",
          answers: { where: "Mail", when: "Now" },
        });
      },
    );
  });

  it("does not ask what an agent asked before a restart took it", async () => {
    await run(
      {
        ...asksToRun(),
        shell: shellOf({
          hasPendingApprovals: true,
          session: session("error", ORPHANED_PROVIDER_SESSION_ERROR),
        }),
        turns: [turn("error")],
        agentSince: null,
      },
      async ({ dispatched, events, hand, until }) => {
        await hand();
        await until(() => events.length === 1);
        // No card nobody can answer: the request is taken back, the bot sends the chat on.
        expect(dispatched[0]).toMatchObject({
          type: "thread.activity.append",
          activity: {
            kind: "approval.resolved",
            payload: { requestId: "apr-1", decision: "cancel" },
          },
        });
        expect(events[0]).toMatchObject({ event_type: "error" });
      },
    );
  });

  describe("stopped by the person", () => {
    const stopped = (state: "interrupted" | "completed" | "error") => (chat: Chat) => {
      chat.activities = [
        ...chat.activities,
        activity("approval.resolved", { requestId: "apr-1", decision: "cancel" }),
      ];
      chat.turns = [turn(state)];
      chat.shell = shellOf({ session: session("ready") });
    };

    it.each(["interrupted", "completed", "error"] as const)(
      "at its request: the bot hears that it stopped, last and once (%s)",
      async (state) => {
        // The first word is slow on its way: the second must not overtake it.
        let slow = Promise.resolve();
        const heard: Array<string> = [];
        await run(
          {
            ...asksToRun(),
            answer: (event) => {
              heard.push(event.event_type);
              return { status: 200, body: { ok: true } };
            },
            before: (event) => (event.event_type === "human_resumed" ? slow : Promise.resolve()),
          },
          async ({ chat, events, hand, stop, touch, until }) => {
            await hand();
            await until(() => heard.length === 1);
            let go: () => void = () => undefined;
            slow = new Promise((resolve) => (go = resolve));
            stopped(state)(chat);
            await stop();
            await until(() => events.length === 2);
            await touch();
            await quiet();
            expect(events).toHaveLength(2);
            go();
            await until(() => heard.length === 3);
            expect(heard).toEqual(["approval_required", "human_resumed", "error"]);
            expect(events[2]).toMatchObject({ error_message: "Stopped by the person" });
            // With a step count the bot would send the chat on by itself.
            expect(events[2]).not.toHaveProperty("turn_count");
            await touch();
            await quiet();
            expect(events).toHaveLength(3);
          },
        );
      },
    );

    it("before the bot had the chat: nothing new to tell", async () => {
      const long = { ...turn("interrupted"), completedAt: new Date(0).toISOString() };
      await run(
        { turns: [long], shell: shellOf({ session: session("ready") }) },
        async ({ events, hand, touch }) => {
          await hand();
          await touch();
          await quiet();
          expect(events).toEqual([]);
        },
      );
    });
  });

  it("a card shown, the app opened again, its agent gone: nothing is allowed, the chat asks anew", async () => {
    await run(
      { ...asksToRun(), agentSince: AGO },
      async ({ chat, dispatched, events, hand, restart, touch, until }) => {
        await hand();
        await until(() => events.length === 1);
        expect(events[0]?.event_type).toBe("approval_required");
        await quiet();
        chat.agentSince = null;
        chat.turns = [turn("error")];
        chat.shell = shellOf({
          hasPendingApprovals: true,
          session: session("error", ORPHANED_PROVIDER_SESSION_ERROR),
        });
        await restart();
        await until(() => events.length === 3);
        // The card closes without an answer, and the bot sends the chat on.
        expect(events.slice(1).map((event) => event.event_type)).toEqual([
          "human_resumed",
          "error",
        ]);
        expect(events[1]?.resolved_request).toEqual({ request_id: "apr-1", kind: "approval" });
        expect(events[2]).toHaveProperty("turn_count");
        expect(dispatched.map((command) => command.type)).toEqual(["thread.activity.append"]);
        expect(dispatched[0]).toMatchObject({
          activity: { payload: { requestId: "apr-1", decision: "cancel" } },
        });

        // Sent on, a new agent asks for the same again: another request, another card.
        chat.agentSince = LATER;
        chat.turns = [{ ...turn("running"), turnId: TurnId.make("turn-2"), requestedAt: LATER }];
        chat.activities.push(
          activity(
            "approval.requested",
            { requestId: "apr-2", requestKind: "command", detail: "npm run deploy:test" },
            new Date().toISOString(),
          ),
        );
        chat.shell = shellOf({ hasPendingApprovals: true, session: session("running") });
        await touch();
        await until(() => events.length === 4);
        expect(events[3]).toMatchObject({
          event_type: "approval_required",
          approval_request: { request_id: "apr-2", detail: "npm run deploy:test" },
        });
        expect(dispatched).toHaveLength(1);
      },
    );
  });

  it("leaves a request of an agent that lives alone", async () => {
    await run({ ...asksToRun(), agentSince: AGO }, async ({ dispatched, events, hand, until }) => {
      await hand();
      await until(() => events.length === 1);
      expect(events[0]?.event_type).toBe("approval_required");
      await quiet();
      expect(dispatched).toEqual([]);
    });
  });
});

describe("how a request ended", () => {
  const asked = activity("approval.requested", { requestId: "apr-1" });
  it("waits", () => {
    expect(resolvedRequestOf([asked], "apr-1", "approval")).toBeNull();
  });
  it("was declined", () => {
    expect(
      resolvedRequestOf(
        [asked, activity("approval.resolved", { requestId: "apr-1", decision: "decline" })],
        "apr-1",
        "approval",
      ),
    ).toEqual({ request_id: "apr-1", kind: "approval", decision: "decline" });
  });
  it.each([
    [
      "the step was stopped",
      activity("approval.resolved", { requestId: "apr-1", decision: "cancel" }),
    ],
    [
      "its agent was gone",
      activity("provider.approval.respond.failed", {
        requestId: "apr-1",
        detail: "Stale pending approval request: apr-1. Restart the turn to continue.",
      }),
    ],
  ])("nobody answered it: %s", (_why, over) => {
    expect(resolvedRequestOf([asked, over], "apr-1", "approval")).toEqual({
      request_id: "apr-1",
      kind: "approval",
    });
  });
  it("still waits when the answer only did not get through", () => {
    const failed = activity("provider.approval.respond.failed", {
      requestId: "apr-1",
      detail: "The connection was reset",
    });
    expect(resolvedRequestOf([asked, failed], "apr-1", "approval")).toBeNull();
  });
});

describe("requests a bot was told of", () => {
  const key = (event: string, request: string, turnId = "turn-1") =>
    `bot:${BOT_ID}|${THREAD_ID}|${turnId}|${event}|${request}`;
  const openIn = (...keys: ReadonlyArray<string>) =>
    openBotRequests(new Set(keys), BOT_ID, THREAD_ID).map(({ requestId, kind }) => [
      requestId,
      kind,
    ]);

  it("knows them from the kept keys, also after a restart", () => {
    expect(
      openIn(
        key("approval_required", "apr-1"),
        key("waiting_user_input", "ask-1"),
        key("waiting_user_input", "ask-1~1"),
        key("error", "limit 2026-01-01T03:00:00.000Z"),
        key("error", "The connection was reset"),
        key("turn_completed", "none"),
        `bot:other|${THREAD_ID}|turn-1|approval_required|apr-9`,
      ),
    ).toEqual([
      ["apr-1", "approval"],
      ["ask-1", "question"],
      ["limit turn-1", "limit"],
    ]);
  });

  it("forgets one the bot knows to be over", () => {
    const [request] = openBotRequests(
      new Set([key("approval_required", "apr-1")]),
      BOT_ID,
      THREAD_ID,
    );
    expect(openIn(key("approval_required", "apr-1"), request!.resolvedKey)).toEqual([]);
  });
});
