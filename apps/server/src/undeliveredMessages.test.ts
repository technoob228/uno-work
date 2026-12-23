/**
 * A server goes down with messages no agent got yet; the next one starts on
 * the same database. No message may disappear without a word.
 */
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  TurnId,
  type OrchestrationCommand,
  type OrchestrationCommandOrigin,
} from "@t3tools/contracts";
import { UNO_WORK_NOTE_PREFIX } from "@t3tools/shared/secretRequestCopy";
import {
  BACKGROUND_STOPPED_NOTE,
  ORPHANED_PROVIDER_SESSION_ERROR,
  RESTART_BACKGROUND_NOTE_BODY,
  restartNoteUnseen,
} from "@t3tools/shared/turnErrorRetry";
import { Effect, Layer, Option, Stream } from "effect";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ServerConfig } from "./config.ts";
import {
  BACKGROUND_ENDED_WITH_SERVER_SUMMARY,
  backgroundStoppedNote,
} from "./orchestration/backgroundWork.ts";
import {
  systemCommandOrigin,
  SYSTEM_TURN_ORIGIN_COMPONENT,
} from "./orchestration/commandOrigin.ts";
import { OrchestrationEngineLive } from "./orchestration/Layers/OrchestrationEngine.ts";
import { OrchestrationProjectionPipelineLive } from "./orchestration/Layers/ProjectionPipeline.ts";
import { OrchestrationProjectionSnapshotQueryLive } from "./orchestration/Layers/ProjectionSnapshotQuery.ts";
import { OrchestrationEngineService } from "./orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "./orchestration/Services/ProjectionSnapshotQuery.ts";
import {
  ProviderCommandReactor,
  type TurnStartRequestedEvent,
} from "./orchestration/Services/ProviderCommandReactor.ts";
import { OrchestrationCommandReceiptRepositoryLive } from "./persistence/Layers/OrchestrationCommandReceipts.ts";
import { OrchestrationEventStoreLive } from "./persistence/Layers/OrchestrationEventStore.ts";
import { ProjectionTurnRepositoryLive } from "./persistence/Layers/ProjectionTurns.ts";
import { SqlitePersistenceMemory } from "./persistence/Layers/Sqlite.ts";
import { TurnStartInboxLive } from "./persistence/Layers/TurnStartInbox.ts";
import { ManagerConnectorPendingReplyRepository } from "./persistence/Services/ManagerConnectorPendingReplies.ts";
import { TurnStartInbox } from "./persistence/Services/TurnStartInbox.ts";
import { RepositoryIdentityResolverLive } from "./project/Layers/RepositoryIdentityResolver.ts";
import { ProviderService } from "./provider/Services/ProviderService.ts";
import { ProviderSessionDirectory } from "./provider/Services/ProviderSessionDirectory.ts";
import { type WorkingTurn, writeRestartTurns } from "./selfUpdateTurns.ts";
import {
  continueTurnsAfterRestartWith,
  tellMessagesTheRestartLost,
  turnsARestartStops,
  workingTurnsNow,
} from "./selfUpdateTurnsRuntime.ts";
import { reconcileProviderSessions } from "./serverRuntimeStartup.ts";
import {
  UNDELIVERED_MESSAGE_SUMMARY,
  UNDELIVERED_NEWS_SUMMARY,
  UNSEEN_MESSAGE_SUMMARY,
  readUndeliveredMessages,
} from "./undeliveredMessages.ts";

const layer = OrchestrationEngineLive.pipe(
  Layer.provideMerge(OrchestrationProjectionSnapshotQueryLive),
  Layer.provide(OrchestrationProjectionPipelineLive),
  Layer.provide(OrchestrationEventStoreLive),
  Layer.provide(OrchestrationCommandReceiptRepositoryLive),
  Layer.provide(RepositoryIdentityResolverLive),
  Layer.provideMerge(ProjectionTurnRepositoryLive),
  Layer.provideMerge(TurnStartInboxLive),
  Layer.provideMerge(SqlitePersistenceMemory),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "uno-undelivered-" })),
  Layer.provideMerge(NodeServices.layer),
);

let chats = 0;

const makeChat = Effect.gen(function* () {
  const engine = yield* OrchestrationEngineService;
  const snapshots = yield* ProjectionSnapshotQuery;
  const inbox = yield* TurnStartInbox;
  const name = `chat-${(chats += 1)}`;
  const threadId = ThreadId.make(name);
  const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.5" };
  let steps = 0;
  const send = (command: Record<string, unknown>, origin?: OrchestrationCommandOrigin) =>
    engine.dispatch(
      {
        commandId: CommandId.make(`${name}-${(steps += 1)}`),
        createdAt: new Date().toISOString(),
        ...command,
      } as unknown as OrchestrationCommand,
      origin === undefined ? undefined : { origin },
    );
  const projectId = ProjectId.make(`project-${name}`);
  yield* send({
    type: "project.create",
    projectId,
    title: name,
    workspaceRoot: `/tmp/${name}`,
    defaultModelSelection: null,
  });
  yield* send({
    type: "thread.create",
    threadId,
    projectId,
    title: name,
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
  });
  const detail = snapshots
    .getThreadDetailById(threadId)
    .pipe(Effect.map((thread) => Option.getOrThrow(thread)));
  return {
    threadId,
    detail,
    say: (text: string, origin?: OrchestrationCommandOrigin, id = text) =>
      send(
        {
          type: "thread.turn.start",
          threadId,
          message: {
            messageId: MessageId.make(`${name}:${id}`),
            role: "user",
            text,
            attachments: [],
          },
          runtimeMode: "full-access",
          interactionMode: "default",
        },
        origin,
      ),
    session: (status: "ready" | "running" | "starting", activeTurnId: string | null = null) =>
      send({
        type: "thread.session.set",
        threadId,
        session: {
          threadId,
          status,
          providerName: "codex",
          providerInstanceId: modelSelection.instanceId,
          runtimeMode: "full-access",
          activeTurnId: activeTurnId === null ? null : TurnId.make(activeTurnId),
          lastError: null,
          updatedAt: new Date().toISOString(),
        },
      }),
    stop: () => send({ type: "thread.turn.interrupt", threadId }),
    /** Its turn is over, a command it started still runs. */
    leavesInBackground: (running = true) =>
      send(
        {
          type: "thread.background-work.set",
          threadId,
          backgroundWork: running ? { count: 1, since: new Date().toISOString() } : null,
        },
        systemCommandOrigin("test", "background work"),
      ),
    putAway: () => send({ type: "thread.archive", threadId }),
    /** The agent has this message, as this turn. */
    has: (text: string, turn: string) =>
      Effect.gen(function* () {
        const row = (yield* inbox.list()).find((entry) => entry.messageId === `${name}:${text}`);
        yield* inbox.delivered({ sequence: row!.sequence, turnId: TurnId.make(turn) });
      }),
    answer: (turn: string, text: string, part = "answer") =>
      send({
        type: "thread.message.assistant.delta",
        threadId,
        messageId: MessageId.make(`${name}:${part}-${turn}`),
        delta: text,
        turnId: TurnId.make(turn),
      }),
    owed: inbox
      .list()
      .pipe(
        Effect.map((rows) =>
          rows.filter((row) => row.threadId === threadId).map((row) => row.messageId.split(":")[1]),
        ),
      ),
    /** The lines the feed shows about lost messages. */
    told: detail.pipe(
      Effect.map((thread) =>
        thread.activities.flatMap((activity) =>
          activity.kind === "message.not-delivered"
            ? [[activity.summary, (activity.payload as { detail: string }).detail]]
            : [],
        ),
      ),
    ),
    /** The lines about background work that is gone. */
    toldOfBackground: detail.pipe(
      Effect.map((thread) =>
        thread.activities.flatMap((activity) =>
          activity.kind === "background-work.stopped" ? [activity.summary] : [],
        ),
      ),
    ),
    note: detail.pipe(
      Effect.map(
        (thread) => thread.messages.findLast((m) => m.text.startsWith("(Uno Work)"))?.text,
      ),
    ),
    notes: detail.pipe(
      Effect.map((thread) => thread.messages.filter((m) => m.text.startsWith("(Uno Work)")).length),
    ),
  };
});

/** What the next server does before it takes commands (makeServerRuntimeStartup). */
const nextServer = <E = never, R = never>(
  input: {
    readonly asked?: ReadonlyArray<string>;
    /** That list as an update took it, some seconds before the stop. */
    readonly listed?: ReadonlyArray<WorkingTurn>;
    readonly telegram?: ReadonlyArray<string>;
    /** What the person does before the server gets to its lists. */
    readonly meanwhile?: Effect.Effect<unknown, E, R>;
  } = {},
) =>
  Effect.gen(function* () {
    const stateDir = mkdtempSync(join(tmpdir(), "uno-undelivered-state-"));
    if (input.asked !== undefined) {
      // A clean stop leaves the list of who was working.
      const turns = (input.listed ?? (yield* turnsARestartStops)).filter((turn) =>
        input.asked!.includes(turn.threadId),
      );
      yield* Effect.promise(() => writeRestartTurns(stateDir, turns, Date.now()));
    }
    const again: TurnStartRequestedEvent[] = [];
    const unused = () => Effect.die("unused");
    yield* Effect.gen(function* () {
      const undelivered = yield* readUndeliveredMessages;
      yield* reconcileProviderSessions(undelivered);
      yield* input.meanwhile ?? Effect.void;
      yield* continueTurnsAfterRestartWith({ stateDir, undelivered });
      yield* tellMessagesTheRestartLost(undelivered);
    }).pipe(
      Effect.provideService(ProviderCommandReactor, {
        start: () => Effect.void,
        drain: Effect.void,
        deliverAgain: (event) => Effect.sync(() => void again.push(event)),
      }),
      Effect.provideService(ProviderService, {
        listSessions: () => Effect.succeed([]),
        streamEvents: Stream.empty,
      } as unknown as ProviderService["Service"]),
      Effect.provideService(ProviderSessionDirectory, {
        getBinding: () => Effect.succeed(Option.none()),
        upsert: () => Effect.void,
        getProvider: unused,
        listThreadIds: unused,
        listBindings: unused,
      } as unknown as ProviderSessionDirectory["Service"]),
      Effect.provideService(ManagerConnectorPendingReplyRepository, {
        listByThread: ({ threadId }: { threadId: ThreadId }) =>
          Effect.succeed((input.telegram ?? []).includes(threadId) ? [{ status: "waiting" }] : []),
      } as unknown as ManagerConnectorPendingReplyRepository["Service"]),
    );
    return again.map((event) => event.payload.messageId.split(":")[1]);
  });

it.layer(layer)("undelivered messages", (it) => {
  it.effect("a message is owed from the moment it is taken; Stop calls it off", () =>
    Effect.gen(function* () {
      const chat = yield* makeChat;
      const other = yield* makeChat;
      yield* chat.say("one");
      yield* chat.say("two");
      yield* other.say("three");
      assert.deepStrictEqual(yield* chat.owed, ["one", "two"]);
      // On its way is work: an update waits for it, and remembers it.
      assert.includeDeepMembers(
        [...(yield* workingTurnsNow)],
        [
          { threadId: chat.threadId, turnId: null },
          { threadId: other.threadId, turnId: null },
        ],
      );
      yield* chat.stop();
      assert.deepStrictEqual(yield* chat.owed, []);
      assert.deepStrictEqual(yield* other.owed, ["three"]);
      yield* other.stop();
    }),
  );

  // Codex, three quick messages (stand `steer`): the second turn was answered
  // while the first one was the chat's active turn, so it was never that itself.
  it.effect("a turn that was answered and never shown as running settles its message", () =>
    Effect.gen(function* () {
      const chat = yield* makeChat;
      yield* chat.say("one");
      yield* chat.say("two");
      yield* chat.has("one", "turn-1");
      yield* chat.has("two", "turn-2");
      yield* chat.session("running", "turn-1");
      assert.deepEqual(yield* chat.owed, ["two"]);
      yield* chat.answer("turn-2", "The second answer.");
      yield* chat.session("ready");
      assert.deepEqual(yield* chat.owed, []);
    }),
  );

  it.effect("after a crash the chat says what the agent did not get, once", () =>
    Effect.gen(function* () {
      const fresh = yield* makeChat;
      const talked = yield* makeChat;
      yield* talked.say("before");
      yield* talked.session("running", "turn-before");
      yield* talked.session("ready");
      yield* fresh.say("first");
      yield* talked.say("next");
      yield* talked.say("and one more");

      assert.deepStrictEqual(yield* nextServer(), []);
      for (const chat of [fresh, talked]) {
        const { session } = yield* chat.detail;
        assert.strictEqual(session?.status, "error");
        assert.strictEqual(session?.lastError, ORPHANED_PROVIDER_SESSION_ERROR);
        assert.deepStrictEqual(yield* chat.owed, []);
      }
      assert.deepStrictEqual(yield* fresh.told, [[UNDELIVERED_MESSAGE_SUMMARY, "first"]]);
      // "before" had its turn: it is not lost.
      assert.deepStrictEqual(yield* talked.told, [
        [UNDELIVERED_MESSAGE_SUMMARY, "next\n\nand one more"],
      ]);

      yield* nextServer();
      assert.strictEqual((yield* fresh.told).length, 1);
    }),
  );

  it.effect("after a restart that was asked for the agent gets the same messages, in order", () =>
    Effect.gen(function* () {
      const starting = yield* makeChat;
      const cutOff = yield* makeChat;
      yield* starting.say("first");
      yield* starting.session("starting");
      yield* starting.say("second");
      yield* cutOff.say("long work");
      yield* cutOff.session("running", "turn-long");
      yield* cutOff.say("also this");

      const again = yield* nextServer({ asked: [starting.threadId, cutOff.threadId] });
      assert.sameOrderedMembers(
        again.filter((text) => text !== "also this"),
        ["first", "second"],
      );
      assert.include(again, "also this");
      // The note is for work that was cut off, not for a message never seen.
      assert.strictEqual(yield* starting.notes, 0);
      assert.strictEqual(yield* cutOff.notes, 1);
      assert.deepStrictEqual([yield* starting.told, yield* cutOff.told], [[], []]);
      // Still owed: the reactor settles them when the agent has them.
      assert.deepStrictEqual(yield* starting.owed, ["first", "second"]);
      yield* starting.stop();
      yield* cutOff.stop();
    }),
  );

  it.effect("the agent has it, its turn is not on record yet: that turn was cut off", () =>
    Effect.gen(function* () {
      const inbox = yield* TurnStartInbox;
      const take = (chat: { readonly threadId: ThreadId }, turnId: string) =>
        inbox.list().pipe(
          Effect.map((rows) => rows.find((row) => row.threadId === chat.threadId)!),
          Effect.tap(({ sequence }) => inbox.delivered({ sequence, turnId: TurnId.make(turnId) })),
        );
      const crashed = yield* makeChat;
      yield* crashed.say("a");
      yield* take(crashed, "turn-a");
      yield* nextServer();
      // Cut off, as any other turn; the agent did get the message.
      assert.strictEqual((yield* crashed.detail).session?.status, "error");
      assert.deepStrictEqual([yield* crashed.told, yield* crashed.owed], [[], []]);

      const updated = yield* makeChat;
      yield* updated.say("b");
      yield* take(updated, "turn-b");
      assert.deepStrictEqual(yield* nextServer({ asked: [updated.threadId] }), []);
      assert.strictEqual(yield* updated.notes, 1);
      yield* updated.stop();

      // Whichever comes first, the turn on record or the agent's word.
      const early = yield* makeChat;
      yield* early.say("c");
      yield* early.session("running", "turn-c");
      assert.deepStrictEqual(yield* early.owed, ["c"]);
      yield* take(early, "turn-c");
      const late = yield* makeChat;
      yield* late.say("d");
      yield* take(late, "turn-d");
      assert.deepStrictEqual(yield* late.owed, ["d"]);
      yield* late.session("running", "turn-d");
      assert.deepStrictEqual([yield* early.owed, yield* late.owed], [[], []]);
    }),
  );

  it.effect(
    "nobody can send another chat's news again: after a crash the agent still gets it",
    () =>
      Effect.gen(function* () {
        const news = systemCommandOrigin(SYSTEM_TURN_ORIGIN_COMPONENT, "work update");
        const parent = yield* makeChat;
        const other = yield* makeChat;
        const scheduled = yield* makeChat;
        yield* parent.say("the chat you started has finished", news);
        yield* parent.say("and what about me");
        yield* other.say("a question", { kind: "agent", threadId: parent.threadId });
        yield* scheduled.say("the daily plan", systemCommandOrigin("automations", "schedule"));

        assert.sameMembers(yield* nextServer(), [
          "the chat you started has finished",
          "a question",
        ]);
        // The person's own message is theirs to repeat, an automation's too.
        assert.deepStrictEqual(yield* parent.told, [
          [UNDELIVERED_MESSAGE_SUMMARY, "and what about me"],
        ]);
        assert.deepStrictEqual(yield* other.told, []);
        assert.strictEqual((yield* scheduled.told).length, 1);
        // Owed until the agent has it.
        assert.deepStrictEqual(yield* parent.owed, ["the chat you started has finished"]);

        // Once: a message that takes the server down with it must not do so for ever.
        assert.deepStrictEqual(yield* nextServer(), []);
        assert.deepStrictEqual(yield* other.told, [[UNDELIVERED_NEWS_SUMMARY, "a question"]]);
        assert.deepStrictEqual([yield* parent.owed, yield* other.owed], [[], []]);
      }),
  );

  // "I'll tell you when it's done", then an update: the command ended with the
  // server, the agent was told nothing, and the chat stayed silent (23.12).
  it.effect("a command left in the background: after an update the agent goes on by itself", () =>
    Effect.gen(function* () {
      const idle = yield* makeChat;
      const working = yield* makeChat;
      const away = yield* makeChat;
      for (const chat of [idle, working, away]) {
        yield* chat.say("run it");
        yield* chat.has("run it", "turn-run");
        yield* chat.session("running", "turn-run");
        if (chat !== working) yield* chat.session("ready");
        yield* chat.leavesInBackground();
      }
      yield* away.putAway();
      // An update doesn't wait for it, though: it may run for a day.
      assert.notInclude(
        (yield* workingTurnsNow).map((turn) => turn.threadId),
        idle.threadId,
      );

      yield* nextServer({ asked: [idle.threadId, working.threadId, away.threadId] });
      assert.strictEqual(
        yield* idle.note,
        `${UNO_WORK_NOTE_PREFIX}${RESTART_BACKGROUND_NOTE_BODY}`,
      );
      // One note, about the turn and what ran beside it.
      assert.strictEqual(yield* working.notes, 1);
      assert.include(yield* working.note, BACKGROUND_STOPPED_NOTE);
      assert.strictEqual(yield* away.notes, 0);
      for (const chat of [idle, working]) {
        assert.deepStrictEqual(yield* chat.toldOfBackground, []);
        assert.strictEqual(backgroundStoppedNote(chat.threadId), "");
        yield* chat.stop();
      }
    }),
  );

  it.effect("a command that was over before the stop: nobody is asked to go on", () =>
    Effect.gen(function* () {
      const chat = yield* makeChat;
      yield* chat.say("run it");
      yield* chat.has("run it", "turn-run");
      yield* chat.session("running", "turn-run");
      yield* chat.session("ready");
      yield* chat.leavesInBackground();
      const listed = yield* turnsARestartStops;
      yield* chat.leavesInBackground(false);
      yield* nextServer({ asked: [chat.threadId], listed });
      assert.strictEqual(yield* chat.notes, 0);
      assert.deepStrictEqual(yield* chat.toldOfBackground, []);
    }),
  );

  it.effect("after a crash the chat says that its background work is gone, the agent hears", () =>
    Effect.gen(function* () {
      const chat = yield* makeChat;
      yield* chat.say("run it");
      yield* chat.has("run it", "turn-run");
      yield* chat.session("running", "turn-run");
      yield* chat.session("ready");
      yield* chat.leavesInBackground();

      yield* nextServer();
      assert.strictEqual(yield* chat.notes, 0);
      assert.deepStrictEqual(yield* chat.toldOfBackground, [BACKGROUND_ENDED_WITH_SERVER_SUMMARY]);
      // Once, with the next message to it.
      assert.include(backgroundStoppedNote(chat.threadId), BACKGROUND_STOPPED_NOTE);
      assert.strictEqual(backgroundStoppedNote(chat.threadId), "");
    }),
  );

  // Two quick messages: the record of the first one's turn names the last message
  // taken. Read as "the second had its turn", it went without a word.
  it.effect("a message that waits behind a running turn is not that turn's", () =>
    Effect.gen(function* () {
      const chat = yield* makeChat;
      yield* chat.say("one");
      yield* chat.say("two");
      yield* chat.has("one", "turn-1");
      yield* chat.session("running", "turn-1");
      assert.deepStrictEqual(yield* chat.owed, ["two"]);
      assert.deepStrictEqual(yield* nextServer(), []);
      assert.deepStrictEqual(yield* chat.told, [[UNDELIVERED_MESSAGE_SUMMARY, "two"]]);
    }),
  );

  // The agent woke by itself (background work): nobody's message started that turn.
  it.effect("a message that waits behind the agent's own turn is not that turn's", () =>
    Effect.gen(function* () {
      const chat = yield* makeChat;
      yield* chat.session("running", "turn-own");
      yield* chat.say("one");
      yield* chat.session("running", "turn-own");
      assert.deepStrictEqual(yield* nextServer(), []);
      assert.deepStrictEqual(yield* chat.told, [[UNDELIVERED_MESSAGE_SUMMARY, "one"]]);
    }),
  );

  // The server went down between "the turn runs" and the note who has it.
  it.effect("the turn is on record, whose it is not noted yet: the oldest message has it", () =>
    Effect.gen(function* () {
      const chat = yield* makeChat;
      yield* chat.say("one");
      yield* chat.say("two");
      yield* chat.session("running", "turn-1");
      assert.deepStrictEqual(yield* nextServer(), []);
      assert.deepStrictEqual(yield* chat.told, [[UNDELIVERED_MESSAGE_SUMMARY, "two"]]);
    }),
  );

  // The updater put the old version back, which knows no inbox, and the chat
  // went on there. The row is still here when the new version comes days later.
  it.effect("a message the chat has long gone on from is neither told nor sent", () =>
    Effect.gen(function* () {
      const chat = yield* makeChat;
      const inbox = yield* TurnStartInbox;
      yield* chat.say("old");
      const row = (yield* inbox.list()).find((entry) => entry.threadId === chat.threadId)!;
      yield* inbox.settle(row);
      yield* chat.say("next day");
      yield* chat.has("next day", "turn-1");
      yield* chat.session("running", "turn-1");
      yield* inbox.accept(row);
      assert.deepStrictEqual(yield* chat.owed, ["old"]);

      assert.deepStrictEqual(yield* nextServer({ asked: [chat.threadId] }), []);
      assert.deepStrictEqual(yield* chat.told, []);
      // The turn that did run was cut off: the note about it is all there is.
      assert.strictEqual(yield* chat.notes, 1);
      assert.notInclude(yield* chat.owed, "old");
      yield* chat.stop();
    }),
  );

  // The next server waits up to three minutes for the updater's word first.
  it.effect("the person was faster and sent it again: it is not told and not sent twice", () =>
    Effect.gen(function* () {
      for (const asked of [false, true]) {
        const chat = yield* makeChat;
        yield* chat.say("do it");
        yield* chat.say("and this");
        const again = yield* nextServer({
          ...(asked ? { asked: [chat.threadId] } : {}),
          meanwhile: chat.say("do it ", undefined, "do it, again"),
        });
        assert.deepStrictEqual(again, asked ? ["and this"] : []);
        assert.deepStrictEqual(
          yield* chat.told,
          asked ? [] : [[UNDELIVERED_MESSAGE_SUMMARY, "and this"]],
        );
      }
    }),
  );

  // Claude and Codex hold a message that came during a long command in memory
  // until that command ends: the next server's agent resumes without it.
  it.effect("what came while a cut-off turn ran goes along with the note to go on", () =>
    Effect.gen(function* () {
      const working = function* (answers: number) {
        const chat = yield* makeChat;
        yield* chat.say("one");
        yield* chat.has("one", "turn-1");
        yield* chat.session("running", "turn-1");
        yield* chat.answer("turn-1", "On it.");
        yield* chat.say("two");
        yield* chat.has("two", "turn-1");
        yield* chat.session("running", "turn-1");
        yield* chat.say("three");
        yield* chat.has("three", "turn-1");
        for (let n = 0; n < answers; n += 1) yield* chat.answer("turn-1", `Step ${n}.`, `${n}`);
        assert.deepStrictEqual(yield* chat.owed, []);
        return chat;
      };
      const updated = yield* Effect.gen(() => working(1));
      const crashed = yield* Effect.gen(() => working(0));
      const seen = yield* Effect.gen(() => working(2));
      yield* nextServer({ asked: [updated.threadId, seen.threadId] });

      assert.include((yield* updated.note) ?? "", restartNoteUnseen(["two", "three"]));
      assert.deepStrictEqual(yield* updated.told, []);
      assert.strictEqual(yield* seen.notes, 1);
      assert.notInclude((yield* seen.note) ?? "", "two");
      assert.deepStrictEqual(yield* crashed.told, [[UNSEEN_MESSAGE_SUMMARY, "two\n\nthree"]]);
      yield* Effect.forEach([updated, seen], (chat) => chat.stop());
    }),
  );

  it.effect("Telegram asks again by itself: the chat says nothing", () =>
    Effect.gen(function* () {
      const chat = yield* makeChat;
      yield* chat.say("from the phone");
      const again = yield* nextServer({ asked: [chat.threadId], telegram: [chat.threadId] });
      assert.deepStrictEqual(again, []);
      assert.deepStrictEqual(yield* chat.told, []);
      assert.deepStrictEqual(yield* chat.owed, []);
    }),
  );
});
