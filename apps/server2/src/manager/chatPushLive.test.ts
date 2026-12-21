/**
 * An ordinary chat hears how chats it started ended, end to end in the push
 * service (`chatPush.ts`): real state file and turn rows, a hand-driven other
 * computer, on a clock 60× faster than the wall clock. The state directory
 * outlives a run, so a run after a run is a restart.
 */
import * as NodeServices from "@effect/platform-node/NodeServices";
import { beforeEach, expect, it } from "@effect/vitest";
import {
  EventId,
  type ManagerRemoteChatStatus,
  MessageId,
  type OrchestrationCommand,
  type OrchestrationCommandOrigin,
  type OrchestrationEvent,
  ThreadId,
  TurnId,
} from "@t3tools/contracts";
import { WORK_UPDATE_CHAT_NOTICE_PREFIX } from "@t3tools/shared/secretRequestCopy";
import { Clock, Effect, Layer, Option, PubSub, Stream } from "effect";
import * as fs from "node:fs";
import * as os from "node:os";
import * as nodePath from "node:path";

import { ServerConfig } from "../config.ts";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { ProjectionPendingApprovalRepositoryLive } from "../persistence/Layers/ProjectionPendingApprovals.ts";
import { ProjectionTurnRepositoryLive } from "../persistence/Layers/ProjectionTurns.ts";
import { makeSqlitePersistenceLive } from "../persistence/Layers/Sqlite.ts";
import { ManagerCapabilityTokenRepository } from "../persistence/Services/ManagerCapabilityTokens.ts";
import { ProjectionTurnRepository } from "../persistence/Services/ProjectionTurns.ts";
import { RemoteComputersService } from "../remoteComputers/RemoteComputers.ts";
import type { OutgoingRemoteChat } from "../remoteComputers/remoteChatStore.ts";
import { remoteError } from "../remoteComputers/remoteDaemonClient.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { fastClock, iso, MINUTE, real, virtualNow, waitFor } from "./connectorRepliesTestkit.ts";
import { AssistantPushServiceLive } from "./Layers/AssistantPush.ts";
import { ManagerSlackService } from "./Layers/SlackConnector.ts";
import { ManagerTelegramService } from "./Layers/TelegramConnector.ts";
import { AssistantPushService } from "./Services/AssistantPush.ts";

const parentId = ThreadId.make("thread-parent");
const childId = ThreadId.make("thread-child");
const REMOTE = "remote-thread";

type Shell = Record<string, unknown>;
const makeShell = (id: string, extra: Shell = {}): Shell => ({
  id,
  projectId: "project-shop",
  title: id,
  assistantRole: null,
  spawnedByThreadId: null,
  archivedAt: null,
  modelSelection: { instanceId: "claudeAgent", model: "claude-opus-5-6" },
  runtimeMode: "full-access",
  interactionMode: "default",
  session: { status: "ready", activeTurnId: null, lastError: null, updatedAt: iso() },
  latestTurn: null,
  latestUserMessageAt: null,
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  updatedAt: iso(),
  ...extra,
});

let shells = new Map<string, Shell>();
let answers = new Map<string, string>();
let events = Effect.runSync(PubSub.unbounded<OrchestrationEvent>());
let started: Array<{ text: string; origin: OrchestrationCommandOrigin | undefined }> = [];
let there: () => Effect.Effect<ManagerRemoteChatStatus, ReturnType<typeof remoteError>>;
let reads = 0;
let awake = true;
let ledger: OutgoingRemoteChat[] = [];
let dir = "";

const status = (state: string, extra: Partial<ManagerRemoteChatStatus> = {}) =>
  Effect.succeed({
    threadId: REMOTE as ThreadId,
    title: "Fix the build",
    state,
    lastMessage: "Fixed, tests pass.",
    updatedAt: iso(),
    turnId: "turn-1",
    ...extra,
  });

const session = (id: string, value: string) =>
  shells.set(id, {
    ...shells.get(id)!,
    session: { status: value, activeTurnId: null, lastError: null, updatedAt: iso() },
  });

const notices = () =>
  started.filter((entry) => entry.text.startsWith(WORK_UPDATE_CHAT_NOTICE_PREFIX));

const run = <A, E>(
  body: Effect.Effect<A, E, AssistantPushService | ProjectionTurnRepository>,
): Effect.Effect<A, E> => {
  const persistence = makeSqlitePersistenceLive(nodePath.join(dir, "state.sqlite"));
  const layer = AssistantPushServiceLive.pipe(
    Layer.provideMerge(
      Layer.mergeAll(ProjectionPendingApprovalRepositoryLive, ProjectionTurnRepositoryLive).pipe(
        Layer.provideMerge(persistence),
      ),
    ),
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(OrchestrationEngineService)({
          readEvents: () => Stream.empty,
          get streamDomainEvents() {
            return Stream.fromPubSub(events);
          },
          dispatch: (command: OrchestrationCommand, options) =>
            Effect.sync(() => {
              if (command.type === "thread.turn.start") {
                expect(command.threadId).toBe(parentId);
                started.push({ text: command.message.text, origin: options?.origin });
              }
              return { sequence: 1 };
            }),
        }),
        Layer.mock(ProjectionSnapshotQuery)({
          getShellSnapshot: () =>
            Effect.succeed({
              snapshotSequence: 1,
              projects: [],
              threads: [...shells.values()],
              updatedAt: iso(),
            } as never),
          getProjectShellById: () => Effect.succeed(Option.none()),
          getThreadShellById: (id) => Effect.succeed(Option.fromNullishOr(shells.get(id)) as never),
          getThreadDetailById: (id) =>
            Effect.succeed(
              shells.has(id)
                ? Option.some({
                    ...shells.get(id),
                    activities: [],
                    messages: answers.has(id)
                      ? [
                          {
                            id: "answer",
                            role: "assistant",
                            text: answers.get(id),
                            streaming: false,
                            createdAt: iso(),
                          },
                        ]
                      : [],
                  } as never)
                : Option.none(),
            ),
        }),
        Layer.mock(ManagerCapabilityTokenRepository)({ list: () => Effect.succeed([]) }),
        Layer.mock(ManagerTelegramService)({}),
        Layer.mock(ManagerSlackService)({}),
        Layer.mock(RemoteComputersService)({
          chatStatus: () =>
            Effect.suspend(() => {
              reads += 1;
              return there();
            }),
          computerAwake: () => Effect.sync(() => awake),
          outgoing: Effect.sync(() => ledger),
          noteStatus: (threadId, seen) =>
            Effect.sync(() => {
              ledger = ledger.map((entry) =>
                entry.threadId === threadId
                  ? { ...entry, state: seen.state, checkedAt: iso() }
                  : entry,
              );
            }),
          self: Effect.succeed({ name: "MacBook", boxId: null }),
        }),
        ServerSettingsService.layerTest({}),
        ServerConfig.layerTest(process.cwd(), nodePath.join(dir, "home")),
      ),
    ),
    Layer.provideMerge(NodeServices.layer),
  );
  return Effect.gen(function* () {
    // The service listens to the events first.
    yield* pause(200);
    return yield* body;
  }).pipe(Effect.provide(layer), Effect.provideService(Clock.Clock, fastClock)) as Effect.Effect<
    A,
    E
  >;
};

const pause = (realMs: number) =>
  Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, realMs)));

const watchRemote = Effect.gen(function* () {
  const push = yield* AssistantPushService;
  yield* push.watchRemote({
    threadId: REMOTE,
    assistantProjectId: "",
    conversationThreadId: parentId,
    boxId: 395,
    computerName: "uno-work",
    chat: true,
  });
});

let sequence = 0;
/** A turn asked for in a chat: by the parent, another agent, or the person (no origin). */
const ask = (threadId: string, origin: OrchestrationCommandOrigin | undefined, at: string) =>
  PubSub.publish(events, {
    sequence: ++sequence,
    eventId: EventId.make(`evt-${sequence}`),
    aggregateKind: "thread",
    aggregateId: threadId,
    occurredAt: at,
    type: "thread.turn-start-requested",
    payload: { threadId, messageId: MessageId.make(`m-${sequence}`), createdAt: at },
    metadata: origin === undefined ? {} : { origin },
  } as unknown as OrchestrationEvent).pipe(Effect.andThen(pause(60)));

const byParent = { kind: "agent", threadId: parentId } as const;

const turn = (id: string, requestedAt: string, state: "completed" | "error" | "interrupted") =>
  Effect.gen(function* () {
    const turns = yield* ProjectionTurnRepository;
    yield* turns.upsertByTurnId({
      threadId: childId,
      turnId: TurnId.make(id),
      pendingMessageId: null,
      sourceProposedPlanThreadId: null,
      sourceProposedPlanId: null,
      assistantMessageId: null,
      state,
      requestedAt,
      startedAt: requestedAt,
      completedAt: iso(),
      checkpointTurnCount: null,
      checkpointRef: null,
      checkpointStatus: null,
      checkpointFiles: [],
    } as never);
    session(childId, state === "error" ? "error" : "ready");
  });

const heard = (count: number, minutes = 4) =>
  waitFor(() => notices().length >= count, real(minutes * MINUTE));

beforeEach(() => {
  shells = new Map([
    [parentId, makeShell(parentId)],
    [childId, makeShell(childId, { title: "Write tests", spawnedByThreadId: parentId })],
  ]);
  answers = new Map([[childId, "All 12 tests pass."]]);
  events = Effect.runSync(PubSub.unbounded<OrchestrationEvent>());
  started = [];
  reads = 0;
  awake = true;
  ledger = [];
  there = () => status("running");
  dir = fs.mkdtempSync(nodePath.join(os.tmpdir(), "uno-chat-push-"));
});

it.live("another computer: the result starts one turn in the chat, once it is free", () =>
  run(
    Effect.gen(function* () {
      yield* watchRemote;
      session(parentId, "running");
      yield* pause(real(MINUTE));
      there = () => status("done");
      yield* pause(real(2 * MINUTE));
      expect(notices()).toHaveLength(0);
      session(parentId, "ready");
      expect(yield* heard(1)).toBe(true);
      expect(notices()[0]?.origin).toMatchObject({ kind: "system", component: "assistant-push" });
      expect(notices()[0]?.text).toContain("Fixed, tests pass.");
      yield* pause(real(3 * MINUTE));
      expect(notices()).toHaveLength(1);
    }),
  ),
);

it.live("a restart in the middle loses nothing and repeats nothing", () =>
  Effect.gen(function* () {
    yield* run(watchRemote.pipe(Effect.andThen(pause(100))));
    expect(notices()).toHaveLength(0);
    // It ended while this computer was off.
    there = () => status("done");
    yield* run(heard(1));
    expect(notices()).toHaveLength(1);
    yield* run(pause(real(2 * MINUTE)));
    expect(notices()).toHaveLength(1);
  }),
);

it.live("a failure is told only once it holds; an update that goes on is not one", () =>
  run(
    Effect.gen(function* () {
      yield* watchRemote;
      there = () => status("failed", { error: "The daemon restarted." });
      yield* pause(real(MINUTE / 2));
      there = () => status("running");
      yield* pause(real(2 * MINUTE));
      expect(notices()).toHaveLength(0);
      there = () => status("failed", { error: "You've hit your limit." });
      expect(yield* heard(1)).toBe(true);
      expect(notices()[0]?.text).toContain("You've hit your limit.");
      // The limit reset and the chat finished by itself.
      there = () => status("done", { turnId: "turn-2" });
      expect(yield* heard(2)).toBe(true);
    }),
  ),
);

it.live("read with chat_status: the chat is not woken for it", () =>
  run(
    Effect.gen(function* () {
      yield* watchRemote;
      const push = yield* AssistantPushService;
      there = () => status("done");
      yield* push.noteRead!({
        threadId: REMOTE,
        conversationThreadId: parentId,
        remoteStatus: yield* status("done"),
      });
      yield* pause(real(3 * MINUTE));
      expect(notices()).toHaveLength(0);
    }),
  ),
);

it.live("a sleeping computer: its question is told, then it is left asleep", () =>
  run(
    Effect.gen(function* () {
      awake = false;
      there = () => status("waiting-for-you");
      yield* watchRemote;
      expect(yield* heard(1)).toBe(true);
      expect(notices()[0]?.text).toContain("needs the person");
      const readsSoFar = reads;
      yield* pause(real(4 * MINUTE));
      expect(reads).toBe(readsSoFar);
      // The person answered there: it is up again, asks once more, and finishes.
      awake = true;
      there = () => status("running");
      yield* pause(real(MINUTE));
      there = () => status("waiting-for-you");
      expect(yield* heard(2)).toBe(true);
      yield* pause(real(2 * MINUTE));
      expect(notices()).toHaveLength(2);
      there = () => status("done");
      expect(yield* heard(3)).toBe(true);
    }),
  ),
);

it.live("a computer that doesn't answer holds up nobody; a chat deleted there is told", () =>
  run(
    Effect.gen(function* () {
      yield* watchRemote;
      there = () => Effect.never;
      yield* pause(real(MINUTE / 2));
      // A chat of this computer goes on meanwhile.
      const requestedAt = iso();
      yield* ask(childId, byParent, requestedAt);
      yield* turn("turn-a", requestedAt, "completed");
      expect(yield* heard(1, 1)).toBe(true);
      expect(notices()[0]?.text).toContain("«Write tests»");
      there = () => Effect.fail(remoteError("refused", "gone", 404));
      expect(yield* heard(2, 6)).toBe(true);
      expect(notices()[1]?.text).toContain("no longer on uno-work");
    }),
  ),
);

it.live("this computer: a chat it started comes back; the person's own turns there don't", () =>
  run(
    Effect.gen(function* () {
      const first = iso();
      yield* ask(childId, byParent, first);
      // The person adds a line while the outcome is still owed: it is told.
      yield* ask(childId, undefined, iso());
      yield* turn("turn-a", first, "completed");
      expect(yield* heard(1)).toBe(true);
      expect(notices()[0]?.text).toContain("All 12 tests pass.");
      // Now the person goes on there.
      const theirs = iso();
      yield* ask(childId, undefined, theirs);
      yield* turn("turn-b", theirs, "completed");
      yield* pause(real(2 * MINUTE));
      expect(notices()).toHaveLength(1);
      // The parent asks again: it hears again.
      const again = iso();
      yield* ask(childId, byParent, again);
      yield* turn("turn-c", again, "completed");
      expect(yield* heard(2)).toBe(true);
    }),
  ),
);

it.live(
  "this computer: read inside the turn, or reported by the chat itself — not told again",
  () =>
    run(
      Effect.gen(function* () {
        const push = yield* AssistantPushService;
        session(parentId, "running");
        const first = iso();
        yield* ask(childId, byParent, first);
        yield* turn("turn-a", first, "completed");
        // Noticed already, waiting for the parent's turn to end.
        yield* pause(real(MINUTE));
        yield* push.noteRead!({ threadId: childId, conversationThreadId: parentId });
        session(parentId, "ready");
        yield* pause(real(2 * MINUTE));
        expect(notices()).toHaveLength(0);

        const second = iso();
        yield* ask(childId, byParent, second);
        yield* ask(parentId, { kind: "agent", threadId: childId }, iso());
        yield* turn("turn-b", second, "completed");
        yield* pause(real(2 * MINUTE));
        expect(notices()).toHaveLength(0);
      }),
    ),
);

it.live("chats started before the update: the fresh one comes back, known and old ones don't", () =>
  Effect.gen(function* () {
    const entry = (threadId: string, minutesAgo: number): OutgoingRemoteChat => ({
      threadId,
      boxId: 395,
      computerName: "uno-work",
      title: threadId,
      assistantProjectId: "",
      conversationThreadId: parentId,
      startedAt: new Date(virtualNow() - minutesAgo * MINUTE).toISOString(),
      state: "running",
      lastMessage: null,
      checkedAt: null,
    });
    // The person wrote in the chat an hour ago; one chat ended before that.
    shells.set(
      parentId,
      makeShell(parentId, {
        latestUserMessageAt: new Date(virtualNow() - 60 * MINUTE).toISOString(),
      }),
    );
    ledger = [entry("ended-before", 300), entry("three-days-old", 3 * 24 * 60)];
    there = () =>
      status("done", { updatedAt: new Date(virtualNow() - 120 * MINUTE).toISOString() });
    yield* run(pause(real(2 * MINUTE)));
    expect(reads).toBe(1);
    expect(notices()).toHaveLength(0);

    ledger = [entry("ended-after", 300), ...ledger];
    there = () => status("done", { updatedAt: new Date(virtualNow() - 5 * MINUTE).toISOString() });
    yield* run(heard(1));
    expect(notices()).toHaveLength(1);
    // The next start finds nothing new.
    yield* run(pause(real(MINUTE)));
    expect(notices()).toHaveLength(1);
  }),
);
