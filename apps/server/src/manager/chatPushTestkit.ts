/**
 * Test kit for "a chat hears how the chats it started ended" (`chatPush.ts`),
 * end to end in the push service: real state file and turn rows, a hand-driven
 * other computer, on a clock faster than the wall clock (60×, see
 * `clockAt` for more). The state directory outlives a run, so a run after a
 * run is a restart. Not a test file itself.
 */
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect } from "@effect/vitest";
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
import { Clock, Duration, Effect, Layer, Option, PubSub, Stream } from "effect";
import type * as SqlClient from "effect/unstable/sql/SqlClient";
import * as fs from "node:fs";
import * as os from "node:os";
import * as nodePath from "node:path";

import { OutsideThreads } from "../automations/outsideThreads.ts";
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
import type { ComputerPower } from "./chatRemoteReads.ts";
import { AssistantPushServiceLive } from "./Layers/AssistantPush.ts";
import { ManagerSlackService } from "./Layers/SlackConnector.ts";
import { ManagerTelegramService } from "./Layers/TelegramConnector.ts";
import { AssistantPushService } from "./Services/AssistantPush.ts";

export const parentId = ThreadId.make("thread-parent");
export const childId = ThreadId.make("thread-child");
export const REMOTE = "remote-thread";

type Shell = Record<string, unknown>;
export const makeShell = (id: string, extra: Shell = {}): Shell => ({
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

interface World {
  shells: Map<string, Shell>;
  answers: Map<string, string>;
  events: PubSub.PubSub<OrchestrationEvent>;
  /** Turns started in the parent, once per command id, as the engine does. */
  started: Array<{
    id: string;
    text: string;
    origin: OrchestrationCommandOrigin | undefined;
  }>;
  /** How many times a turn was asked for, repeats too. */
  asked: number;
  /** Called on every ask: a crash, a refusal. */
  onAsk: () => Effect.Effect<void, never>;
  /** Times the person was called into a chat, and why. */
  calls: Array<{ threadId: string; reason: string | null }>;
  there: (
    threadId: string,
  ) => Effect.Effect<ManagerRemoteChatStatus, ReturnType<typeof remoteError>>;
  reads: number;
  /** Whole chats read on this computer. */
  detailReads: number;
  power: ComputerPower;
  /** What the last list said of it; null: not asked yet. */
  listed: ComputerPower | null;
  /** An economy computer sleeps this long after its last use; null: it stays as it is. */
  sleepsAfterMs: number | null;
  usedAtMs: number;
  /** The console says when it was last used (an older one doesn't). */
  saysLastUse: boolean;
  /** This daemon has a session there: the console isn't asked, and a read is no use. */
  paired: boolean;
  /** Times a read found it not awake: it is up from then on, as the console does it. */
  wakes: number;
  ledger: OutgoingRemoteChat[];
  /** Chats whose agent read someone's letter (`OutsideThreads.hasLetters`). */
  letters: Set<string>;
  dir: string;
  now: () => number;
}

/** Everything around the push service; fresh for each test. */
export const world = {} as World;

/** Uno's list, asked now: an idle economy computer is asleep. */
export const powerNow = () => {
  if (
    world.power === "awake" &&
    world.sleepsAfterMs !== null &&
    world.now() - world.usedAtMs >= world.sleepsAfterMs
  ) {
    world.power = "asleep";
  }
  return world.power;
};

export const status = (state: string, extra: Partial<ManagerRemoteChatStatus> = {}) =>
  Effect.succeed({
    threadId: REMOTE as ThreadId,
    title: "Fix the build",
    state,
    lastMessage: "Fixed, tests pass.",
    updatedAt: iso(),
    turnId: "turn-1",
    ...extra,
  });

export const session = (id: string, value: string) =>
  world.shells.set(id, {
    ...world.shells.get(id)!,
    session: { status: value, activeTurnId: null, lastError: null, updatedAt: iso() },
  });

export const notices = () =>
  world.started.filter((entry) => entry.text.startsWith(WORK_UPDATE_CHAT_NOTICE_PREFIX));

export const run = <A, E>(
  body: Effect.Effect<A, E, AssistantPushService | ProjectionTurnRepository | SqlClient.SqlClient>,
  clock: Clock.Clock = fastClock,
): Effect.Effect<A, E> => {
  // A daemon that just started has no sessions.
  world.paired = false;
  const persistence = makeSqlitePersistenceLive(nodePath.join(world.dir, "state.sqlite"));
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
            return Stream.fromPubSub(world.events);
          },
          dispatch: (command: OrchestrationCommand, options) =>
            Effect.sync(() => {
              if (command.type === "thread.person.call") {
                world.calls.push({ threadId: command.threadId, reason: command.reason });
              }
              if (command.type === "thread.turn.start") {
                expect(command.threadId).toBe(parentId);
                world.asked += 1;
                const id: string = command.commandId;
                if (!world.started.some((entry) => entry.id === id)) {
                  world.started.push({ id, text: command.message.text, origin: options?.origin });
                }
              }
              return { sequence: 1 };
            }).pipe(Effect.tap(() => world.onAsk())),
        }),
        Layer.mock(ProjectionSnapshotQuery)({
          getShellSnapshot: () =>
            Effect.succeed({
              snapshotSequence: 1,
              projects: [],
              threads: [...world.shells.values()],
              updatedAt: iso(),
            } as never),
          getProjectShellById: () => Effect.succeed(Option.none()),
          getThreadShellById: (id) =>
            Effect.succeed(Option.fromNullishOr(world.shells.get(id)) as never),
          getThreadDetailById: (id) =>
            Effect.sync(() => {
              if (id === childId) world.detailReads += 1;
              return world.shells.has(id)
                ? Option.some({
                    ...world.shells.get(id),
                    activities: [],
                    messages: world.answers.has(id)
                      ? [
                          {
                            id: "answer",
                            role: "assistant",
                            text: world.answers.get(id),
                            streaming: false,
                            createdAt: iso(),
                          },
                        ]
                      : [],
                  } as never)
                : Option.none();
            }),
        }),
        Layer.mock(ManagerCapabilityTokenRepository)({ list: () => Effect.succeed([]) }),
        Layer.mock(ManagerTelegramService)({}),
        Layer.mock(ManagerSlackService)({}),
        Layer.mock(RemoteComputersService)({
          chatStatus: (input) =>
            Effect.suspend(() => {
              // Turned off by the person: Uno would start it for a read.
              expect(powerNow()).not.toBe("off");
              world.reads += 1;
              // Listed as awake, it was read right after that. That it fell
              // asleep in between is this fast clock on a busy machine: a pause
              // of a tenth of a second is six minutes.
              const asleep = powerNow() !== "awake" && world.listed !== "awake";
              if (asleep) world.wakes += 1;
              // As the console counts: a pairing and a wake are use, a read over a session is not.
              if (asleep || !world.paired) world.usedAtMs = world.now();
              world.paired = true;
              world.power = "awake";
              return world.there(input.threadId);
            }),
          computers: Effect.sync(() => {
            const seen = {
              power: powerNow(),
              lastActiveAt: world.saysLastUse ? new Date(world.usedAtMs).toISOString() : null,
            };
            world.listed = seen.power;
            return { known: world.power !== "unknown", of: () => seen };
          }),
          outgoing: Effect.sync(() => world.ledger),
          noteStatus: (threadId, seen) =>
            Effect.sync(() => {
              world.ledger = world.ledger.map((entry) =>
                entry.threadId === threadId
                  ? { ...entry, state: seen.state, checkedAt: iso() }
                  : entry,
              );
            }),
          self: Effect.succeed({ name: "MacBook", boxId: null }),
        }),
        ServerSettingsService.layerTest({}),
        Layer.succeed(OutsideThreads, {
          has: () => Effect.succeed(false),
          mark: () => Effect.void,
          markMembers: () => Effect.void,
          hasLetters: (id) => Effect.sync(() => world.letters.has(id)),
          markLetters: (id) => Effect.sync(() => void world.letters.add(id)),
          unmark: () => Effect.void,
        }),
        ServerConfig.layerTest(process.cwd(), nodePath.join(world.dir, "home")),
      ),
    ),
    Layer.provideMerge(NodeServices.layer),
  );
  return Effect.gen(function* () {
    // The service listens to the events first.
    yield* pause(200);
    return yield* body;
  }).pipe(Effect.provide(layer), Effect.provideService(Clock.Clock, clock)) as Effect.Effect<A, E>;
};

export const pause = (realMs: number) =>
  Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, realMs)));

export const watchRemoteChat = (threadId: string) =>
  Effect.gen(function* () {
    const push = yield* AssistantPushService;
    yield* push.watchRemote({
      threadId,
      assistantProjectId: "",
      conversationThreadId: parentId,
      boxId: 395,
      computerName: "uno-work",
      chat: true,
    });
  });
export const watchRemote = watchRemoteChat(REMOTE);

/** The person (or a plan's reset) made the chat's computer work just now. */
export const useThere = () => {
  world.power = "awake";
  world.usedAtMs = world.now();
};

let sequence = 0;
export const publish = (event: Record<string, unknown>) =>
  PubSub.publish(world.events, {
    sequence: ++sequence,
    eventId: EventId.make(`evt-${sequence}`),
    ...event,
  } as unknown as OrchestrationEvent).pipe(Effect.andThen(pause(60)));

/** A turn asked for in a chat: by the parent, another agent, or the person (no origin). */
export const ask = (threadId: string, origin: OrchestrationCommandOrigin | undefined, at: string) =>
  publish({
    aggregateKind: "thread",
    aggregateId: threadId,
    occurredAt: at,
    type: "thread.turn-start-requested",
    payload: { threadId, messageId: MessageId.make(`m-${sequence}`), createdAt: at },
    metadata: origin === undefined ? {} : { origin },
  });

export const byParent = { kind: "agent", threadId: parentId } as const;

/** An event of that chat with nothing in it the push reads: it looks at the chat. */
export const touch = (threadId: string, type: string) =>
  publish({
    aggregateKind: "thread",
    aggregateId: threadId,
    occurredAt: iso(),
    type,
    payload: { threadId },
    metadata: {},
  });

export const turn = (
  id: string,
  requestedAt: string,
  state: "running" | "completed" | "error" | "interrupted",
  threadId: ThreadId = childId,
  sessionIs = state === "error" || state === "running" ? state : "ready",
) =>
  Effect.gen(function* () {
    const turns = yield* ProjectionTurnRepository;
    yield* turns.upsertByTurnId({
      threadId,
      turnId: TurnId.make(id),
      pendingMessageId: null,
      sourceProposedPlanThreadId: null,
      sourceProposedPlanId: null,
      assistantMessageId: null,
      state,
      requestedAt,
      startedAt: requestedAt,
      completedAt: state === "running" ? null : iso(),
      checkpointTurnCount: null,
      checkpointRef: null,
      checkpointStatus: null,
      checkpointFiles: [],
    } as never);
    session(threadId, sessionIs);
    yield* touch(threadId, "thread.session-set");
  });

export const heard = (count: number, minutes = 4) =>
  waitFor(() => notices().length >= count, real(minutes * MINUTE));

/** A clock `speed` times faster than the wall clock, for whole days. */
export const clockAt = (speed: number) => {
  const start = Date.now();
  const now = () => start + (Date.now() - start) * speed;
  const clock: Clock.Clock = {
    currentTimeMillisUnsafe: now,
    currentTimeMillis: Effect.sync(now),
    currentTimeNanosUnsafe: () => BigInt(Math.round(now())) * 1_000_000n,
    currentTimeNanos: Effect.sync(() => BigInt(Math.round(now())) * 1_000_000n),
    sleep: (duration) => pause(Math.max(1, Duration.toMillis(duration) / speed)),
  };
  return { now, clock, wait: (virtualMs: number) => pause(virtualMs / speed) };
};

export const resetWorld = () => {
  Object.assign(world, {
    shells: new Map([
      [parentId, makeShell(parentId)],
      [childId, makeShell(childId, { title: "Write tests", spawnedByThreadId: parentId })],
    ]),
    answers: new Map([[childId, "All 12 tests pass."]]),
    events: Effect.runSync(PubSub.unbounded<OrchestrationEvent>()),
    started: [],
    asked: 0,
    onAsk: () => Effect.void,
    calls: [],
    there: () => status("running"),
    reads: 0,
    detailReads: 0,
    power: "awake",
    listed: null,
    sleepsAfterMs: null,
    usedAtMs: 0,
    saysLastUse: true,
    paired: false,
    wakes: 0,
    ledger: [],
    letters: new Set(),
    dir: fs.mkdtempSync(nodePath.join(os.tmpdir(), "uno-chat-push-")),
    now: virtualNow,
  } satisfies World);
};
