/**
 * The daemon side of selfUpdateTurns.ts: the loop that holds "Update when
 * they finish" and keeps the snapshot of working turns while an update is on
 * its way, and the one-time continuation of those turns after the restart.
 *
 * Both run only where Uno Work updates itself (a cloud computer installed
 * with the updater drop-in); on a desktop or in dev they return at once.
 * On a desktop, chats cut off by an app update or "Restart now" are continued
 * too, but not the ones the person stopped by quitting
 * ({@link rememberTurnsCutByDesktopRestart}).
 */
import { CommandId, MessageId, type OrchestrationThread, type ThreadId } from "@t3tools/contracts";
import { UNO_WORK_NOTE_PREFIX } from "@t3tools/shared/secretRequestCopy";
import {
  RESTART_NOTE_BODY,
  RESTART_NOTE_WAS_WAITING,
  UPDATE_RESTART_NOTE_BODY,
  UPDATE_STOPPED_COMMANDS_NOTE_BODY,
} from "@t3tools/shared/turnErrorRetry";
import { Cause, Duration, Effect, Option } from "effect";
import * as crypto from "node:crypto";
import * as os from "node:os";

import { ServerConfig } from "./config.ts";
import { scanWorkCommands } from "./economy/commandScan.ts";
import { personSignal } from "./economy/personSignal.ts";
import { systemCommandOrigin } from "./orchestration/commandOrigin.ts";
import { OrchestrationEngineService } from "./orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "./orchestration/Services/ProjectionSnapshotQuery.ts";
import { ManagerConnectorPendingReplyRepository } from "./persistence/Services/ManagerConnectorPendingReplies.ts";
import { getSessionActivity } from "./provider/sessionActivity.ts";
import {
  selfUpdatePathsFromEnv,
  SelfUpdateUnavailableError,
  type SelfUpdateController,
  type SelfUpdateStatus,
} from "./selfUpdate.ts";
import {
  autoUpdateStaggerMs,
  clearAutoUpdateState,
  decideAutoUpdate,
  isAutoUpdateEnabled,
  isVersionBlockedByLastRun,
  readAutoUpdateState,
  sameAutoUpdateState,
  writeAutoUpdateState,
} from "./selfUpdateAuto.ts";
import { selfUpdateController } from "./selfUpdateController.ts";
import { noteSelfUpdateIntent } from "./selfUpdateJournal.ts";
import {
  SELF_UPDATE_CONTINUE_COMMAND_PREFIX,
  clearDeferredUpdate,
  clearTurnsSnapshot,
  decideDeferredUpdate,
  isSelfUpdateRestart,
  readContinuedThreads,
  readDeferredUpdate,
  readDesktopRestartIntent,
  readRestartContinued,
  readRestartTurns,
  readTurnsSnapshot,
  restartTurnsToContinue,
  shouldKeepSnapshot,
  threadsToContinue,
  threadsWithStoppedCommands,
  updateRunKey,
  workingTurnsOf,
  writeContinuedThreads,
  writeRestartContinued,
  writeRestartTurns,
  writeTurnsSnapshot,
  type WorkingTurn,
} from "./selfUpdateTurns.ts";

/** When this daemon process started: tells "the update that restarted us" from "the one ahead". */
export const PROCESS_STARTED_AT = Date.now() - process.uptime() * 1_000;

export const SELF_UPDATE_CONTINUE_ORIGIN_COMPONENT = "self-update-continue";

const WATCH_TICK = Duration.seconds(5);
/** How often the automatic self-update looks for a quiet moment; an economy computer has few. */
const AUTO_UPDATE_TICK_MS = 30_000;
/** A look this late means the computer slept: the quiet streak starts over. */
const AUTO_UPDATE_GAP_MS = 2 * 60_000;
/** The updater checks the new daemon for a few seconds before it calls the run done. */
const UPDATER_SETTLE_POLL_MS = 3_000;
const UPDATER_SETTLE_MAX_MS = 3 * 60_000;

/** The chats whose agent works right now. */
export const workingTurnsNow = Effect.gen(function* () {
  const query = yield* ProjectionSnapshotQuery;
  const { threads } = yield* query.getCommandReadModel();
  return workingTurnsOf(threads);
});

/** The chats whose agent left something running in the background. */
const chatsWithBackgroundTasksNow = Effect.gen(function* () {
  const query = yield* ProjectionSnapshotQuery;
  const { threads } = yield* query.getCommandReadModel();
  return threads
    .filter((thread) => !thread.deletedAt && thread.archivedAt === null)
    .map((thread) => String(thread.id))
    .filter((threadId) => getSessionActivity(threadId).backgroundTaskCount > 0);
});

/**
 * Ask the root updater to run now. The snapshot first: once the request is
 * written the updater may stop this daemon within the minute.
 */
export async function requestSelfUpdateNow(input: {
  readonly stateDir: string;
  readonly controller: SelfUpdateController;
  readonly turns: ReadonlyArray<WorkingTurn>;
  /** Chats with a command left running; the watcher fills them in within seconds otherwise. */
  readonly background?: ReadonlyArray<string>;
  readonly now?: number;
  /** Record owner intent for the Security journal; false for automatic updates. */
  readonly byOwner?: boolean;
}): Promise<SelfUpdateStatus> {
  await writeTurnsSnapshot(
    input.stateDir,
    input.turns,
    input.now ?? Date.now(),
    input.background,
  ).catch(() => undefined);
  if (input.byOwner !== false) {
    // The note first: the updater may start before `start()` returns.
    await noteSelfUpdateIntent(input.stateDir).catch(() => undefined);
  }
  return input.controller.start();
}

/**
 * Every few seconds while there is something to watch: a waiting "Update
 * when they finish" (start it once the agents are done or the wait is over)
 * and an update on its way (refresh the snapshot of working turns). Run
 * forked; never fails.
 */
export const runSelfUpdateWatcher = Effect.gen(function* () {
  if (!selfUpdatePathsFromEnv()) return;
  const config = yield* ServerConfig;
  const tick = makeSelfUpdateWatcherTick({
    stateDir: config.stateDir,
    controller: selfUpdateController(),
    processStartedAt: PROCESS_STARTED_AT,
  });
  return yield* Effect.suspend(() => tick(Date.now())).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : Effect.logWarning("self-update: watcher tick failed", { cause: Cause.pretty(cause) }),
    ),
    Effect.andThen(Effect.sleep(WATCH_TICK)),
    Effect.forever,
  );
});

/** One look of the watcher at `now`; keeps "since when nobody works" between looks. */
export function makeSelfUpdateWatcherTick(input: {
  readonly stateDir: string;
  readonly controller: SelfUpdateController;
  readonly processStartedAt: number;
}) {
  const { stateDir, controller } = input;
  let idleSince: number | null = null;

  return (now: number) =>
    Effect.gen(function* () {
      const [deferred, progress] = yield* Effect.promise(() =>
        Promise.all([readDeferredUpdate(stateDir), controller.inProgress()]),
      );
      const keepSnapshot = shouldKeepSnapshot({
        inProgress: progress,
        processStartedAt: input.processStartedAt,
      });
      if (deferred === null && !keepSnapshot) {
        idleSince = null;
        return;
      }
      const turns = yield* workingTurnsNow;
      if (keepSnapshot) {
        const background = yield* chatsWithBackgroundTasksNow;
        yield* Effect.promise(() => writeTurnsSnapshot(stateDir, turns, now, background));
      }
      if (deferred === null) return;
      if (progress !== null) {
        // "Update now" was pressed meanwhile: nothing to wait for any more.
        yield* Effect.promise(() => clearDeferredUpdate(stateDir));
        idleSince = null;
        return;
      }
      idleSince = turns.length === 0 ? (idleSince ?? now) : null;
      if (decideDeferredUpdate({ deferred, idleSince, now }) === "wait") return;
      const outcome = yield* Effect.promise(() =>
        requestSelfUpdateNow({ stateDir, controller, turns, now }).then(
          () => "started" as const,
          (cause: unknown) =>
            cause instanceof SelfUpdateUnavailableError ? ("unavailable" as const) : cause,
        ),
      );
      if (outcome === "started" || outcome === "unavailable") {
        yield* Effect.promise(() => clearDeferredUpdate(stateDir));
        idleSince = null;
        yield* Effect.logInfo(
          outcome === "started"
            ? "self-update: the waiting update started"
            : "self-update: the waiting update is no longer needed",
        ).pipe(Effect.annotateLogs({ workingAgents: turns.length }));
        return;
      }
      // A passing failure (disk): the next tick tries again.
      yield* Effect.logWarning("self-update: could not start the waiting update", {
        cause: outcome,
      });
    });
}

/**
 * On a cloud computer: installs a newer Uno Work by itself in a quiet moment
 * (selfUpdateAuto.ts). Run forked; never fails.
 */
export const runSelfUpdateAuto = Effect.gen(function* () {
  if (!selfUpdatePathsFromEnv() || !isAutoUpdateEnabled()) return;
  const config = yield* ServerConfig;
  const tick = makeSelfUpdateAutoTick({
    stateDir: config.stateDir,
    controller: selfUpdateController(),
    hostname: os.hostname(),
  });
  return yield* Effect.suspend(() => tick(Date.now())).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : Effect.logWarning("self-update: auto-update tick failed", {
            cause: Cause.pretty(cause),
          }),
    ),
    Effect.andThen(Effect.sleep(Duration.millis(AUTO_UPDATE_TICK_MS))),
    Effect.forever,
  );
});

/** One look of the automatic updater at `now`; tracks the quiet streak between looks. */
export function makeSelfUpdateAutoTick(input: {
  readonly stateDir: string;
  readonly controller: SelfUpdateController;
  readonly hostname?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly backgroundTaskCount?: (threadId: string, now: number) => number;
  readonly commandsRunning?: () => Promise<boolean>;
  readonly person?: typeof personSignal;
}) {
  const { stateDir, controller } = input;
  const env = input.env ?? process.env;
  const staggerMs = autoUpdateStaggerMs(stateDir, input.hostname ?? os.hostname());
  const backgroundTaskCount =
    input.backgroundTaskCount ??
    ((threadId: string, at: number) => getSessionActivity(threadId, at).backgroundTaskCount);
  const commandsRunning =
    input.commandsRunning ?? (() => scanWorkCommands().then((scan) => scan.names.length > 0));
  const person = input.person ?? personSignal;
  let quietSince: number | null = null;
  let lastLookAt: number | null = null;
  /** The computer slept between two looks: whoever woke it needs it now. */
  let wokeAt: number | null = null;

  return (now: number) =>
    Effect.gen(function* () {
      if (!isAutoUpdateEnabled(env)) return;
      if (lastLookAt !== null && now - lastLookAt > AUTO_UPDATE_GAP_MS) {
        quietSince = null;
        wokeAt = now;
      }
      lastLookAt = now;
      const status = yield* Effect.promise(() =>
        controller.status({ canUpdate: true }).catch(() => null),
      );
      if (status === null) return;
      const [deferred, savedState] = yield* Effect.promise(() =>
        Promise.all([readDeferredUpdate(stateDir), readAutoUpdateState(stateDir)]),
      );
      const needsThreads =
        status.supported &&
        status.state !== "updating" &&
        status.available &&
        status.latestVersion !== null &&
        deferred === null &&
        !isVersionBlockedByLastRun(status);
      const threads = needsThreads
        ? (yield* (yield* ProjectionSnapshotQuery).getCommandReadModel()).threads
        : [];
      const commands = needsThreads
        ? yield* Effect.promise(() => commandsRunning().catch(() => false))
        : false;
      const { seenAt, idleSleepMs } = person();
      const decision = decideAutoUpdate({
        status,
        deferred,
        state: savedState,
        staggerMs,
        threads,
        backgroundTaskCount: (threadId) => backgroundTaskCount(threadId, now),
        commandsRunning: commands,
        personSeenAt: Math.max(seenAt ?? 0, wokeAt ?? 0) || null,
        idleSleepMs,
        quietSince,
        now,
      });
      if (!sameAutoUpdateState(savedState, decision.nextState)) {
        yield* Effect.promise(() =>
          decision.nextState === null
            ? clearAutoUpdateState(stateDir)
            : writeAutoUpdateState(stateDir, decision.nextState),
        );
      }
      quietSince = decision.nextQuietSince;
      if (decision.action !== "start") return;

      // Recount working turns right before launching: if an agent started in
      // the meantime (and we are not past the 72-hour ceiling), postpone.
      const freshTurns = yield* workingTurnsNow;
      if (!decision.force && freshTurns.length > 0) {
        quietSince = null;
        return;
      }

      const background = yield* chatsWithBackgroundTasksNow;
      // Before the start: the update restarts this daemon.
      yield* Effect.promise(() =>
        writeAutoUpdateState(stateDir, {
          ...decision.nextState,
          triedAt: new Date(now).toISOString(),
        }),
      );
      const outcome = yield* Effect.promise(() =>
        requestSelfUpdateNow({
          stateDir,
          controller,
          turns: freshTurns,
          background,
          now,
          byOwner: false,
        }).then(
          () => "started" as const,
          (cause: unknown) =>
            cause instanceof SelfUpdateUnavailableError ? ("unavailable" as const) : cause,
        ),
      );
      if (outcome === "started") {
        quietSince = null;
        yield* Effect.logInfo("self-update: automatic update started").pipe(
          Effect.annotateLogs({
            from: status.currentVersion,
            to: status.latestVersion,
            workingAgents: freshTurns.length,
            forced: decision.force,
          }),
        );
        return;
      }
      if (outcome === "unavailable") {
        quietSince = null;
        return;
      }
      yield* Effect.logWarning("self-update: could not start automatic update", {
        cause: outcome,
      });
    });
}

/** Telegram / Slack re-run a cut-off turn of their own (connectorReplies.ts). */
const hasOpenConnectorReply = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const repository = yield* ManagerConnectorPendingReplyRepository;
    const rows = yield* repository.listByThread({ threadId, limit: 50 });
    return rows.some((row) => row.status === "queued" || row.status === "waiting");
  }).pipe(
    // Unsure: let the connector's own watcher handle it rather than run twice.
    Effect.orElseSucceed(() => true),
  );

/** Chats with a message the last daemon still held (orchestration/unsentMessages.ts). */
type ChatsWithMessages = ReadonlySet<string>;

/** The agent was still starting: the message itself goes to it, there is nothing to go on with. */
const nothingWasCut = (turn: WorkingTurn, messagesWait: ChatsWithMessages | undefined) =>
  turn.turnId === null && messagesWait?.has(turn.threadId) === true;

const dispatchContinuation = (thread: OrchestrationThread, noteBody: string) =>
  Effect.gen(function* () {
    const engine = yield* OrchestrationEngineService;
    const createdAt = new Date().toISOString();
    yield* engine.dispatch(
      {
        type: "thread.turn.start",
        commandId: CommandId.make(`${SELF_UPDATE_CONTINUE_COMMAND_PREFIX}${crypto.randomUUID()}`),
        threadId: thread.id,
        message: {
          messageId: MessageId.make(crypto.randomUUID()),
          role: "user",
          text: `${UNO_WORK_NOTE_PREFIX}${noteBody}`,
          attachments: [],
        },
        runtimeMode: thread.runtimeMode,
        interactionMode: thread.interactionMode,
        createdAt,
      },
      { origin: systemCommandOrigin(SELF_UPDATE_CONTINUE_ORIGIN_COMPONENT) },
    );
  });

/** A question or an approval was open when the agent was cut off. */
const wasWaitingForPerson = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const query = yield* ProjectionSnapshotQuery;
    const shell = Option.getOrNull(yield* query.getThreadShellById(threadId));
    return shell !== null && (shell.hasPendingApprovals || shell.hasPendingUserInput);
  });

const sendContinuation = (thread: OrchestrationThread, noteBody: string) =>
  wasWaitingForPerson(thread.id).pipe(
    Effect.flatMap((waiting) =>
      dispatchContinuation(thread, waiting ? `${noteBody} ${RESTART_NOTE_WAS_WAITING}` : noteBody),
    ),
    Effect.as(true),
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : Effect.logWarning("restart: could not continue a chat", {
            threadId: thread.id,
            cause: Cause.pretty(cause),
          }).pipe(Effect.as(false)),
    ),
  );

/**
 * While this daemon stops (a restart, a deploy, the computer shutting down):
 * who was working, for the next one. Runs before the provider sessions are
 * torn down, and nothing has marked those turns as failed: runtime events are
 * ignored from the first moment of the stop (daemonStopping.ts).
 */
export const rememberWorkingTurnsAtStop = Effect.gen(function* () {
  if (!selfUpdatePathsFromEnv()) return;
  const config = yield* ServerConfig;
  const turns = yield* workingTurnsNow;
  if (turns.length === 0) return;
  yield* Effect.promise(() => writeRestartTurns(config.stateDir, turns, Date.now()));
});

/**
 * The desktop's own version of {@link rememberWorkingTurnsAtStop}, read at the
 * next start instead of written at the stop: the app gives its server about two
 * seconds and an open window keeps the HTTP server up for longer than that, so
 * nothing written during the stop can be relied on. What the stopped server
 * left as "working" in the database is the list. Runs before
 * reconcileProviderSessions closes those turns; it takes them only when the app
 * said it stopped the server for an update or a restart, never after a quit or
 * a crash.
 */
export const rememberTurnsCutByDesktopRestart = Effect.gen(function* () {
  const config = yield* ServerConfig;
  if (config.mode !== "desktop") return;
  const intent = yield* Effect.promise(() => readDesktopRestartIntent(config.stateDir));
  if (intent === null) return;
  const turns = yield* workingTurnsNow;
  if (turns.length === 0) return;
  yield* Effect.promise(() => writeRestartTurns(config.stateDir, turns, Date.parse(intent.at)));
});

/**
 * At daemon start, after {@link continueTurnsAfterSelfUpdate}: send the chats
 * the previous daemon remembered at its clean stop one continuation. Nothing
 * to read after a crash.
 */
export const continueTurnsAfterRestart = (messagesWait: ChatsWithMessages) =>
  Effect.gen(function* () {
    const config = yield* ServerConfig;
    if (config.mode !== "desktop" && !selfUpdatePathsFromEnv()) return;
    yield* continueTurnsAfterRestartWith({ stateDir: config.stateDir, messagesWait });
  });

export const continueTurnsAfterRestartWith = (input: {
  readonly stateDir: string;
  readonly messagesWait?: ChatsWithMessages;
}) =>
  Effect.gen(function* () {
    const { stateDir } = input;
    const snapshot = yield* Effect.promise(() => readRestartTurns(stateDir));
    if (snapshot === null) return;
    const query = yield* ProjectionSnapshotQuery;
    const { threads } = yield* query.getCommandReadModel();
    const now = Date.now();
    const continuedAt = { ...(yield* Effect.promise(() => readRestartContinued(stateDir))) };
    const candidates = restartTurnsToContinue({ snapshot, threads, continuedAt, now });
    const byId = new Map(threads.map((thread) => [String(thread.id), thread]));
    let sent = 0;
    for (const turn of candidates) {
      const thread = byId.get(turn.threadId);
      if (!thread) continue;
      if (nothingWasCut(turn, input.messagesWait)) continue;
      if (yield* hasOpenConnectorReply(thread.id)) continue;
      // Recorded before the dispatch: at most once, even if this daemon dies right after.
      continuedAt[turn.threadId] = now;
      yield* Effect.promise(() => writeRestartContinued(stateDir, continuedAt));
      if (yield* sendContinuation(thread, RESTART_NOTE_BODY)) sent += 1;
    }
    yield* Effect.logInfo("restart: continued the chats a clean stop cut off").pipe(
      Effect.annotateLogs({ cutOff: snapshot.turns.length, continued: sent }),
    );
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : Effect.logWarning("restart: continuing cut-off chats failed", {
            cause: Cause.pretty(cause),
          }),
    ),
  );

/**
 * At daemon start, after startup reconciliation: the update that restarted
 * this daemon cut these agents off — send each one short continuation (the
 * provider session resumes from its saved cursor), once per chat per update.
 * Run forked; never fails.
 */
export const continueTurnsAfterSelfUpdate = (messagesWait: ChatsWithMessages) =>
  Effect.gen(function* () {
    if (!selfUpdatePathsFromEnv()) return;
    const config = yield* ServerConfig;
    yield* continueTurnsAfterSelfUpdateWith({
      stateDir: config.stateDir,
      controller: selfUpdateController(),
      processStartedAt: PROCESS_STARTED_AT,
      messagesWait,
    });
  });

export const continueTurnsAfterSelfUpdateWith = (input: {
  readonly stateDir: string;
  readonly controller: SelfUpdateController;
  readonly processStartedAt: number;
  readonly messagesWait?: ChatsWithMessages;
}) =>
  Effect.gen(function* () {
    const { stateDir, controller, processStartedAt } = input;
    const snapshot = yield* Effect.promise(() => readTurnsSnapshot(stateDir));
    if (snapshot === null) return;

    let updater = yield* Effect.promise(() => controller.lastRun());
    if (!isSelfUpdateRestart({ snapshot, updater, processStartedAt })) {
      // Not this restart's to act on. A snapshot for an update still ahead stays.
      const progress = yield* Effect.promise(() => controller.inProgress());
      if (!shouldKeepSnapshot({ inProgress: progress, processStartedAt })) {
        yield* Effect.promise(() => clearTurnsSnapshot(stateDir));
      }
      return;
    }
    const runKey = updateRunKey(updater);
    if (runKey === null) return;

    // While the updater still checks this daemon it may put the old version
    // back and stop us again: continue once it is satisfied (or gave no word).
    const deadline = Date.now() + UPDATER_SETTLE_MAX_MS;
    while (updater?.state === "updating" && !updater.finishedAt && Date.now() < deadline) {
      yield* Effect.sleep(Duration.millis(UPDATER_SETTLE_POLL_MS));
      updater = yield* Effect.promise(() => controller.lastRun());
    }

    const query = yield* ProjectionSnapshotQuery;
    const { threads } = yield* query.getCommandReadModel();
    const alreadyContinued = yield* Effect.promise(() => readContinuedThreads(stateDir, runKey));
    const candidates = threadsToContinue({ snapshot, threads, alreadyContinued });
    const byId = new Map(threads.map((thread) => [String(thread.id), thread]));
    const continued = new Set(alreadyContinued);
    // The stopped daemon left its own list too ({@link continueTurnsAfterRestart}
    // runs next): what goes on here must not be asked to go on again there.
    const continuedAt = { ...(yield* Effect.promise(() => readRestartContinued(stateDir))) };
    let sent = 0;
    for (const turn of candidates) {
      const thread = byId.get(turn.threadId);
      if (!thread) continue;
      if (nothingWasCut(turn, input.messagesWait)) continue;
      if (yield* hasOpenConnectorReply(thread.id)) continue;
      // Recorded before the dispatch: at most once, even if this daemon dies right after.
      continued.add(turn.threadId);
      yield* Effect.promise(() => writeContinuedThreads(stateDir, runKey, continued));
      continuedAt[turn.threadId] = Date.now();
      yield* Effect.promise(() => writeRestartContinued(stateDir, continuedAt));
      if (yield* sendContinuation(thread, UPDATE_RESTART_NOTE_BODY)) sent += 1;
    }
    for (const threadId of threadsWithStoppedCommands({ snapshot, threads, alreadyContinued })) {
      const thread = byId.get(threadId);
      if (!thread || input.messagesWait?.has(threadId)) continue;
      if (yield* hasOpenConnectorReply(thread.id)) continue;
      continued.add(threadId);
      yield* Effect.promise(() => writeContinuedThreads(stateDir, runKey, continued));
      continuedAt[threadId] = Date.now();
      yield* Effect.promise(() => writeRestartContinued(stateDir, continuedAt));
      yield* sendContinuation(thread, UPDATE_STOPPED_COMMANDS_NOTE_BODY);
    }
    yield* Effect.promise(() => clearTurnsSnapshot(stateDir));
    if (snapshot.turns.length > 0) {
      yield* Effect.logInfo("self-update: continued the chats the update cut off").pipe(
        Effect.annotateLogs({ cutOff: snapshot.turns.length, continued: sent }),
      );
    }
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : Effect.logWarning("self-update: continuing cut-off chats failed", {
            cause: Cause.pretty(cause),
          }),
    ),
  );
