import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { assert, it } from "@effect/vitest";
import { type OrchestrationCommand, ThreadId, TurnId } from "@t3tools/contracts";
import {
  DESKTOP_RESTART_INTENT_FILE,
  desktopRestartIntentJson,
} from "@t3tools/shared/desktopRestartIntent";
import { UNO_WORK_NOTE_PREFIX } from "@t3tools/shared/secretRequestCopy";
import {
  ORPHANED_PROVIDER_SESSION_ERROR,
  RESTART_NOTE_BODY,
  RESTART_NOTE_WAS_WAITING,
  UPDATE_RESTART_NOTE_BODY,
  UPDATE_STOPPED_COMMANDS_NOTE_BODY,
} from "@t3tools/shared/turnErrorRetry";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import { ServerConfig } from "./config.ts";
import * as OrchestrationEngine from "./orchestration/Services/OrchestrationEngine.ts";
import * as ProjectionSnapshotQuery from "./orchestration/Services/ProjectionSnapshotQuery.ts";
import {
  ManagerConnectorPendingReplyRepository,
  type ConnectorPendingReply,
} from "./persistence/Services/ManagerConnectorPendingReplies.ts";
import { makeSelfUpdateController } from "./selfUpdate.ts";
import {
  SELF_UPDATE_CONTINUE_COMMAND_PREFIX,
  readContinuedThreads,
  readDeferredUpdate,
  readRestartTurns,
  readTurnsSnapshot,
  writeDeferredUpdate,
  writeRestartTurns,
  writeTurnsSnapshot,
  deferredUpdateFor,
  DEFERRED_UPDATE_IDLE_MS,
} from "./selfUpdateTurns.ts";
import {
  continueTurnsAfterRestartWith,
  continueTurnsAfterSelfUpdateWith,
  makeSelfUpdateWatcherTick,
  rememberTurnsCutByDesktopRestart,
} from "./selfUpdateTurnsRuntime.ts";

const SHA = "7a3d3d22cacdcc83ac4c04e2eb58de101c6617248a502dc5bf01d3c4f743bd72";
const SUMS = `${SHA}  uno-work-server-0.0.164.tar.gz\n${SHA}  uno-work-server-latest.tar.gz\n`;
const iso = (ms: number) => new Date(ms).toISOString();

function setup() {
  const root = mkdtempSync(join(tmpdir(), "uno-self-update-runtime-"));
  mkdirSync(join(root, "status"), { recursive: true });
  const paths = {
    requestFile: join(root, "update", "request"),
    statusFile: join(root, "status", "status.json"),
    baseUrl: "https://console.uno.place/cli/work",
  };
  const controller = makeSelfUpdateController({
    paths,
    currentVersion: "0.0.163",
    fetchImpl: (async () => new Response(SUMS, { status: 200 })) as unknown as typeof fetch,
  });
  return { stateDir: join(root, "state"), paths, controller };
}

const makeThread = (
  id: string,
  session: { status: "running" | "ready" | "error"; activeTurnId: TurnId | null },
  latestTurn: { turnId: TurnId; state: "running" | "interrupted" | "completed" } | null,
) => ({
  id: ThreadId.make(id),
  archivedAt: null,
  deletedAt: null,
  runtimeMode: "full-access" as const,
  interactionMode: "default" as const,
  session: {
    threadId: ThreadId.make(id),
    providerName: "claudeAgent",
    runtimeMode: "full-access" as const,
    lastError: null,
    updatedAt: iso(Date.now()),
    ...session,
  },
  latestTurn: latestTurn
    ? {
        ...latestTurn,
        requestedAt: iso(Date.now() - 5 * 60_000),
        startedAt: null,
        completedAt: null,
        assistantMessageId: null,
      }
    : null,
});

type FakeThread = ReturnType<typeof makeThread>;

const provide =
  (input: {
    readonly threads: ReadonlyArray<FakeThread>;
    readonly dispatched?: OrchestrationCommand[];
    readonly openConnectorThreads?: ReadonlyArray<string>;
    /** Chats with an open question to the person. */
    readonly waitingThreads?: ReadonlyArray<string>;
  }) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(ProjectionSnapshotQuery.ProjectionSnapshotQuery, {
        getCommandReadModel: () => Effect.succeed({ threads: input.threads } as never),
        getThreadShellById: (threadId: ThreadId) =>
          Effect.succeed(
            Option.some({
              hasPendingApprovals: false,
              hasPendingUserInput: (input.waitingThreads ?? []).includes(threadId),
            } as never),
          ),
      } as unknown as ProjectionSnapshotQuery.ProjectionSnapshotQuery["Service"]),
      Effect.provideService(OrchestrationEngine.OrchestrationEngineService, {
        readEvents: () => Stream.empty,
        dispatch: (command: OrchestrationCommand) =>
          Effect.sync(() => input.dispatched?.push(command)).pipe(Effect.as({ sequence: 1 })),
        streamDomainEvents: Stream.empty,
      } as unknown as OrchestrationEngine.OrchestrationEngineService["Service"]),
      Effect.provideService(ManagerConnectorPendingReplyRepository, {
        listByThread: ({ threadId }: { threadId: ThreadId }) =>
          Effect.succeed(
            (input.openConnectorThreads ?? []).includes(threadId)
              ? [{ threadId, status: "waiting" } as unknown as ConnectorPendingReply]
              : [],
          ),
      } as unknown as ManagerConnectorPendingReplyRepository["Service"]),
    );

it.effect("after an update restart, continues each cut-off chat once with a short note", () => {
  const { stateDir, paths, controller } = setup();
  const processStartedAt = Date.now();
  const runStartedAt = iso(processStartedAt - 90_000);
  writeFileSync(
    paths.statusFile,
    JSON.stringify({
      state: "done",
      fromVersion: "0.0.163",
      toVersion: "0.0.164",
      startedAt: runStartedAt,
      updatedAt: iso(processStartedAt),
      finishedAt: iso(processStartedAt),
    }),
  );
  const threads = [
    makeThread(
      "cut",
      { status: "error", activeTurnId: null },
      { turnId: TurnId.make("turn-cut"), state: "interrupted" },
    ),
    makeThread(
      "telegram",
      { status: "error", activeTurnId: null },
      { turnId: TurnId.make("turn-tg"), state: "interrupted" },
    ),
    makeThread(
      "finished",
      { status: "ready", activeTurnId: null },
      { turnId: TurnId.make("turn-fin"), state: "completed" },
    ),
  ];
  const dispatched: OrchestrationCommand[] = [];
  const snapshotTurns = [
    { threadId: "cut", turnId: "turn-cut" },
    { threadId: "telegram", turnId: "turn-tg" },
    { threadId: "finished", turnId: "turn-fin" },
  ];
  const continueOnce = continueTurnsAfterSelfUpdateWith({
    stateDir,
    controller,
    processStartedAt,
  }).pipe(provide({ threads, dispatched, openConnectorThreads: ["telegram"] }));

  return Effect.gen(function* () {
    yield* Effect.promise(() =>
      writeTurnsSnapshot(stateDir, snapshotTurns, processStartedAt - 3_000),
    );
    yield* continueOnce;

    assert.strictEqual(dispatched.length, 1);
    const command = dispatched[0]!;
    assert.strictEqual(command.type, "thread.turn.start");
    if (command.type !== "thread.turn.start") return;
    assert.strictEqual(command.threadId, ThreadId.make("cut"));
    assert.ok(command.commandId.startsWith(SELF_UPDATE_CONTINUE_COMMAND_PREFIX));
    assert.strictEqual(command.message.text, `${UNO_WORK_NOTE_PREFIX}${UPDATE_RESTART_NOTE_BODY}`);
    assert.strictEqual(command.runtimeMode, "full-access");
    // The snapshot is used up; the chat is recorded against this update.
    assert.isNull(yield* Effect.promise(() => readTurnsSnapshot(stateDir)));
    assert.deepStrictEqual(
      [...(yield* Effect.promise(() => readContinuedThreads(stateDir, runStartedAt)))],
      ["cut"],
    );

    // The same update restarts us again (a rollback): no second continuation.
    yield* Effect.promise(() =>
      writeTurnsSnapshot(stateDir, snapshotTurns, processStartedAt - 1_000),
    );
    yield* continueOnce;
    assert.strictEqual(dispatched.length, 1);
  });
});

it.effect("an update's clean stop leaves two lists: each chat is still continued once", () => {
  const { stateDir, paths, controller } = setup();
  const processStartedAt = Date.now();
  writeFileSync(
    paths.statusFile,
    JSON.stringify({
      state: "done",
      startedAt: iso(processStartedAt - 90_000),
      updatedAt: iso(processStartedAt),
      finishedAt: iso(processStartedAt),
    }),
  );
  const cut = makeThread(
    "cut",
    { status: "error", activeTurnId: null },
    { turnId: TurnId.make("turn-cut"), state: "completed" },
  );
  // Until its agent is up again the chat still reads as cut off.
  const session = { ...cut.session, lastError: ORPHANED_PROVIDER_SESSION_ERROR as never };
  const dispatched: OrchestrationCommand[] = [];
  const turns = [{ threadId: "cut", turnId: "turn-cut" }];
  return Effect.gen(function* () {
    yield* Effect.promise(() => writeTurnsSnapshot(stateDir, turns, processStartedAt - 3_000));
    yield* Effect.promise(() => writeRestartTurns(stateDir, turns, processStartedAt - 2_000));
    yield* continueTurnsAfterSelfUpdateWith({ stateDir, controller, processStartedAt });
    yield* continueTurnsAfterRestartWith({ stateDir });
    assert.strictEqual(dispatched.length, 1);
  }).pipe(provide({ threads: [{ ...cut, session }], dispatched }));
});

it.effect("an agent that was only waiting for its background command hears that it stopped", () => {
  const { stateDir, paths, controller } = setup();
  const processStartedAt = Date.now();
  writeFileSync(
    paths.statusFile,
    JSON.stringify({
      state: "done",
      startedAt: iso(processStartedAt - 90_000),
      updatedAt: iso(processStartedAt),
      finishedAt: iso(processStartedAt),
    }),
  );
  const idle = (id: string) =>
    makeThread(
      id,
      { status: "ready", activeTurnId: null },
      { turnId: TurnId.make(`turn-${id}`), state: "completed" },
    );
  const wroteSince = idle("wrote-since");
  const threads = [
    idle("waits"),
    { ...idle("archived"), archivedAt: iso(processStartedAt) as never },
    {
      ...wroteSince,
      latestTurn: { ...wroteSince.latestTurn!, requestedAt: iso(processStartedAt) },
    },
    makeThread(
      "cut",
      { status: "error", activeTurnId: null },
      { turnId: TurnId.make("turn-cut"), state: "interrupted" },
    ),
  ];
  const dispatched: OrchestrationCommand[] = [];
  const background = ["waits", "archived", "wrote-since", "cut", "gone"];
  const again = continueTurnsAfterSelfUpdateWith({ stateDir, controller, processStartedAt });
  return Effect.gen(function* () {
    const snapshot = () =>
      writeTurnsSnapshot(
        stateDir,
        [{ threadId: "cut", turnId: "turn-cut" }],
        processStartedAt - 3_000,
        background,
      );
    yield* Effect.promise(snapshot);
    yield* again;
    assert.deepStrictEqual(
      dispatched.map((command) =>
        command.type === "thread.turn.start" ? [command.threadId, command.message.text] : null,
      ),
      [
        ["cut", `${UNO_WORK_NOTE_PREFIX}${UPDATE_RESTART_NOTE_BODY}`],
        ["waits", `${UNO_WORK_NOTE_PREFIX}${UPDATE_STOPPED_COMMANDS_NOTE_BODY}`],
      ],
    );
    // Once per update.
    yield* Effect.promise(snapshot);
    yield* again;
    assert.strictEqual(dispatched.length, 2);
  }).pipe(provide({ threads, dispatched }));
});

it.effect("a restart that is not an update continues nothing", () => {
  const { stateDir, paths, controller } = setup();
  const processStartedAt = Date.now();
  // The last update was yesterday; the daemon crashed today.
  const yesterday = processStartedAt - 24 * 60 * 60_000;
  writeFileSync(
    paths.statusFile,
    JSON.stringify({
      state: "done",
      startedAt: iso(yesterday),
      updatedAt: iso(yesterday),
      finishedAt: iso(yesterday),
    }),
  );
  const dispatched: OrchestrationCommand[] = [];
  const threads = [
    makeThread(
      "cut",
      { status: "error", activeTurnId: null },
      { turnId: TurnId.make("turn-cut"), state: "interrupted" },
    ),
  ];
  return Effect.gen(function* () {
    yield* Effect.promise(() =>
      writeTurnsSnapshot(stateDir, [{ threadId: "cut", turnId: "turn-cut" }], yesterday),
    );
    yield* continueTurnsAfterSelfUpdateWith({ stateDir, controller, processStartedAt }).pipe(
      provide({ threads, dispatched }),
    );
    assert.strictEqual(dispatched.length, 0);
    // A stale snapshot is dropped.
    assert.isNull(yield* Effect.promise(() => readTurnsSnapshot(stateDir)));
  });
});

const cutOffThread = () =>
  makeThread(
    "cut",
    { status: "error", activeTurnId: null },
    { turnId: TurnId.make("turn-cut"), state: "interrupted" },
  );

it.effect("after a clean restart, continues the chat once, however often it restarts", () => {
  const { stateDir } = setup();
  const dispatched: OrchestrationCommand[] = [];
  const threads = [cutOffThread()];
  const turns = [{ threadId: "cut", turnId: "turn-cut" }];
  return Effect.gen(function* () {
    yield* Effect.promise(() => writeRestartTurns(stateDir, turns, Date.now()));
    yield* continueTurnsAfterRestartWith({ stateDir }).pipe(provide({ threads, dispatched }));
    assert.strictEqual(dispatched.length, 1);
    const first = dispatched[0];
    if (first?.type !== "thread.turn.start") return assert.fail("no continuation");
    assert.strictEqual(first.message.text, `${UNO_WORK_NOTE_PREFIX}${RESTART_NOTE_BODY}`);
    assert.isNull(yield* Effect.promise(() => readRestartTurns(stateDir)));

    // The same turn goes down with the daemon again: the person decides now.
    yield* Effect.promise(() => writeRestartTurns(stateDir, turns, Date.now()));
    yield* continueTurnsAfterRestartWith({ stateDir }).pipe(provide({ threads, dispatched }));
    assert.strictEqual(dispatched.length, 1);
  });
});

it.effect("a desktop update or restart continues the chats it cut off; quitting does not", () => {
  const working = makeThread(
    "busy",
    { status: "running", activeTurnId: TurnId.make("turn-busy") },
    { turnId: TurnId.make("turn-busy"), state: "running" },
  );
  const start = (mode: "web" | "desktop", stateDir: string) =>
    rememberTurnsCutByDesktopRestart.pipe(
      Effect.provideService(ServerConfig, { mode, stateDir } as ServerConfig["Service"]),
      provide({ threads: [working] }),
      Effect.andThen(Effect.promise(() => readRestartTurns(stateDir))),
    );
  const note = (stateDir: string, at: number) => {
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(join(stateDir, DESKTOP_RESTART_INTENT_FILE), desktopRestartIntentJson(at));
  };
  return Effect.gen(function* () {
    // Quit (or a crash): the app left no word, the chats stay stopped.
    const quit = setup();
    assert.isNull(yield* start("desktop", quit.stateDir));

    const update = setup();
    const at = Date.now() - 20_000;
    note(update.stateDir, at);
    assert.deepStrictEqual(yield* start("desktop", update.stateDir), {
      takenAt: iso(at),
      turns: [{ threadId: "busy", turnId: "turn-busy" }],
    });
    // Read once: the next plain quit is a quit again.
    assert.isNull(yield* start("desktop", update.stateDir));

    // Only the desktop's own server listens to it, and only to a real note.
    const web = setup();
    note(web.stateDir, at);
    assert.isNull(yield* start("web", web.stateDir));
    const broken = setup();
    mkdirSync(broken.stateDir, { recursive: true });
    writeFileSync(join(broken.stateDir, DESKTOP_RESTART_INTENT_FILE), "{");
    assert.isNull(yield* start("desktop", broken.stateDir));
  });
});

it.effect("an agent that had asked the person something asks again instead of deciding", () => {
  const { stateDir } = setup();
  const dispatched: OrchestrationCommand[] = [];
  const cut = (id: string) =>
    makeThread(
      id,
      { status: "ready", activeTurnId: null },
      { turnId: TurnId.make(`turn-${id}`), state: "interrupted" },
    );
  return Effect.gen(function* () {
    yield* Effect.promise(() =>
      writeRestartTurns(
        stateDir,
        [
          { threadId: "asked", turnId: "turn-asked" },
          { threadId: "busy", turnId: "turn-busy" },
        ],
        Date.now(),
      ),
    );
    yield* continueTurnsAfterRestartWith({ stateDir }).pipe(
      provide({ threads: [cut("asked"), cut("busy")], dispatched, waitingThreads: ["asked"] }),
    );
    const texts = dispatched.map((command) =>
      command.type === "thread.turn.start" ? command.message.text : command.type,
    );
    assert.deepStrictEqual(texts, [
      `${UNO_WORK_NOTE_PREFIX}${RESTART_NOTE_BODY} ${RESTART_NOTE_WAS_WAITING}`,
      `${UNO_WORK_NOTE_PREFIX}${RESTART_NOTE_BODY}`,
    ]);
  });
});

it.effect("a crash leaves nothing to continue; a long absence neither", () => {
  const { stateDir } = setup();
  const dispatched: OrchestrationCommand[] = [];
  const threads = [cutOffThread()];
  const hourAgo = Date.now() - 60 * 60_000;
  return Effect.gen(function* () {
    yield* continueTurnsAfterRestartWith({ stateDir }).pipe(provide({ threads, dispatched }));
    yield* Effect.promise(() =>
      writeRestartTurns(stateDir, [{ threadId: "cut", turnId: "turn-cut" }], hourAgo),
    );
    yield* continueTurnsAfterRestartWith({ stateDir }).pipe(provide({ threads, dispatched }));
    assert.strictEqual(dispatched.length, 0);
  });
});

it.effect("Update when they finish: waits for the agents, then asks the updater", () => {
  const { stateDir, paths, controller } = setup();
  const processStartedAt = Date.now() - 60 * 60_000;
  const tick = makeSelfUpdateWatcherTick({ stateDir, controller, processStartedAt });
  const working = [
    makeThread(
      "busy",
      { status: "running", activeTurnId: TurnId.make("turn-busy") },
      { turnId: TurnId.make("turn-busy"), state: "running" },
    ),
  ];
  const now = Date.now();
  return Effect.gen(function* () {
    yield* Effect.promise(() => writeDeferredUpdate(stateDir, deferredUpdateFor(now)));

    // An agent works: nothing happens.
    yield* tick(now).pipe(provide({ threads: working }));
    assert.isFalse(existsSync(paths.requestFile));

    // Done a moment ago: still waits (a manager starts its next turn right away).
    yield* tick(now + 5_000).pipe(provide({ threads: [] }));
    assert.isFalse(existsSync(paths.requestFile));

    // Nobody worked for a while: the update starts, the wait is over.
    yield* tick(now + 5_000 + DEFERRED_UPDATE_IDLE_MS).pipe(provide({ threads: [] }));
    assert.isTrue(existsSync(paths.requestFile));
    assert.isNull(yield* Effect.promise(() => readDeferredUpdate(stateDir)));
    // What was working is remembered for after the restart (nothing, here).
    assert.deepStrictEqual((yield* Effect.promise(() => readTurnsSnapshot(stateDir)))?.turns, []);

    // While the request waits for the updater the snapshot follows the agents.
    yield* tick(now + 20_000).pipe(provide({ threads: working }));
    assert.deepStrictEqual((yield* Effect.promise(() => readTurnsSnapshot(stateDir)))?.turns, [
      { threadId: "busy", turnId: "turn-busy" },
    ]);
  });
});

it.effect("Update when they finish: half an hour later it updates anyway", () => {
  const { stateDir, paths, controller } = setup();
  const tick = makeSelfUpdateWatcherTick({
    stateDir,
    controller,
    processStartedAt: Date.now() - 60 * 60_000,
  });
  const now = Date.now();
  const working = [
    makeThread(
      "busy",
      { status: "running", activeTurnId: TurnId.make("turn-busy") },
      { turnId: TurnId.make("turn-busy"), state: "running" },
    ),
  ];
  return Effect.gen(function* () {
    yield* Effect.promise(() =>
      writeDeferredUpdate(stateDir, deferredUpdateFor(now - 31 * 60_000)),
    );
    yield* tick(now).pipe(provide({ threads: working }));
    assert.isTrue(existsSync(paths.requestFile));
    // The agent cut off by it will be continued after the restart.
    assert.deepStrictEqual((yield* Effect.promise(() => readTurnsSnapshot(stateDir)))?.turns, [
      { threadId: "busy", turnId: "turn-busy" },
    ]);
  });
});
