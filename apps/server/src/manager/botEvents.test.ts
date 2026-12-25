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
} from "@t3tools/contracts";
import { PLAN_RESUME_SCHEDULED_ACTIVITY } from "@t3tools/shared/planLimitRules";
import { ORPHANED_PROVIDER_SESSION_ERROR } from "@t3tools/shared/turnErrorRetry";
import { Effect, Layer, Option, Queue, Stream } from "effect";
import { describe, expect, it } from "vitest";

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
import { ProviderService } from "../provider/Services/ProviderService.ts";
import {
  makeBotHandedHost,
  resolvedRequestOf,
  type BotHandedHost,
} from "../remoteComputers/botHandedHttp.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { openBotRequests } from "./botEventKeys.ts";
import { makeAssistantPush } from "./Layers/AssistantPush.ts";
import { ManagerSlackService } from "./Layers/SlackConnector.ts";
import { ManagerTelegramService } from "./Layers/TelegramConnector.ts";
import type { AssistantPushServiceShape } from "./Services/AssistantPush.ts";

const THREAD_ID = ThreadId.make("thread-shop");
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
  activities: Array<OrchestrationThreadActivity>;
  /** When the live agent was started; null: there is none; undefined: nobody can say. */
  agentSince: string | null | undefined;
  /** What the service answers to an event. */
  answer: (event: BotThreadEvent) => { readonly status: number; readonly body?: unknown };
}

interface Stand {
  readonly chat: Chat;
  readonly events: Array<BotThreadEvent>;
  readonly dispatched: Array<OrchestrationCommand>;
  readonly push: AssistantPushServiceShape;
  readonly host: BotHandedHost;
  readonly unreached: Array<string>;
  /** The chat is handed to the bot. */
  readonly hand: () => Promise<void>;
  /** Something happened in the chat. */
  readonly touch: () => Promise<void>;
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

const turn = (state: "running" | "completed" | "error"): ProjectionTurn => ({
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
    answer: () => ({ status: 200, body: { ok: true } }),
    ...chatOf,
  };
  const events: Array<BotThreadEvent> = [];
  const dispatched: Array<OrchestrationCommand> = [];
  const unreached: Array<string> = [];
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
            Effect.succeed(id === THREAD_ID ? Option.some(chat.shell) : Option.none()),
          getThreadDetailById: (id: ThreadId) =>
            Effect.succeed(
              id === THREAD_ID
                ? Option.some({
                    ...chat.shell,
                    messages: [
                      {
                        id: MessageId.make("asst-1"),
                        role: "assistant",
                        text: chat.text,
                        streaming: false,
                        turnId: TurnId.make("turn-1"),
                        createdAt: LATER,
                        updatedAt: LATER,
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
            listByThreadId: () => Effect.sync(() => chat.turns),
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
          chat.agentSince === undefined
            ? Layer.empty
            : Layer.succeed(ProviderService, {
                listSessions: () =>
                  Effect.sync(() =>
                    chat.agentSince ? [{ threadId: THREAD_ID, createdAt: chat.agentSince }] : [],
                  ),
              } as never),
        );
        const push = yield* makeAssistantPush({
          tick: "10 millis",
          botEventBaseUrl: "http://console.test",
          botEventRetryBaseMs: 15,
          botEventFetch: async (url, init) => {
            if (!url.endsWith("/thread-events")) return Response.json({ replies: [] });
            const event = JSON.parse(String(init?.body ?? "{}")) as BotThreadEvent;
            events.push(event);
            const { status, body: said } = chat.answer(event);
            return Response.json(said ?? {}, { status });
          },
        }).pipe(Effect.provide(layer));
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
            host: makeBotHandedHost({ engine: engine as never, projections: projections as never }),
            hand: () =>
              offer({
                type: "thread.handler-changed",
                payload: {
                  threadId: THREAD_ID,
                  handler,
                  previousHandler: null,
                  reason: "handed",
                  updatedAt: AGO,
                },
              }),
            touch: () =>
              offer({
                type: "thread.activity-appended",
                payload: { threadId: THREAD_ID, activity: activity("note", {}) },
              }),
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
  );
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
