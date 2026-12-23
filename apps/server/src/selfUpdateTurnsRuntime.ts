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
import {
  CommandId,
  MessageId,
  type OrchestrationMessage,
  type OrchestrationThread,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  type ThreadId,
} from "@t3tools/contracts";
import { UNO_WORK_NOTE_PREFIX } from "@t3tools/shared/secretRequestCopy";
import {
  BACKGROUND_STOPPED_NOTE,
  ORPHANED_PROVIDER_SESSION_ERROR,
  RESTART_BACKGROUND_NOTE_BODY,
  RESTART_NOTE_BODY,
  RESTART_NOTE_WAS_WAITING,
  restartNoteUnseen,
  UPDATE_RESTART_NOTE_BODY,
} from "@t3tools/shared/turnErrorRetry";
import { Cause, Duration, Effect, Option } from "effect";
import * as crypto from "node:crypto";

import { ServerConfig } from "./config.ts";
import {
  SELF_UPDATE_CONTINUE_ORIGIN_COMPONENT,
  systemCommandOrigin,
} from "./orchestration/commandOrigin.ts";
import { OrchestrationEngineService } from "./orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "./orchestration/Services/ProjectionSnapshotQuery.ts";
import { ManagerConnectorPendingReplyRepository } from "./persistence/Services/ManagerConnectorPendingReplies.ts";
import {
  selfUpdatePathsFromEnv,
  SelfUpdateUnavailableError,
  type SelfUpdateController,
  type SelfUpdateStatus,
} from "./selfUpdate.ts";
import { selfUpdateController } from "./selfUpdateController.ts";
import { noteSelfUpdateIntent } from "./selfUpdateJournal.ts";
import {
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
  updateRunKey,
  workingTurnsOf,
  writeContinuedThreads,
  writeRestartContinued,
  writeRestartTurns,
  writeTurnsSnapshot,
  type WorkingTurn,
} from "./selfUpdateTurns.ts";
import {
  chatsWithBackgroundWork,
  deliverAgain,
  leftOf,
  messagesOnTheirWay,
  tellUndeliveredMessages,
  type UndeliveredMessages,
} from "./undeliveredMessages.ts";

/** When this daemon process started: tells "the update that restarted us" from "the one ahead". */
export const PROCESS_STARTED_AT = Date.now() - process.uptime() * 1_000;

/** Command ids of the continuations sent after an update restart. */
export const SELF_UPDATE_CONTINUE_COMMAND_PREFIX = "self-update-continue:";

const WATCH_TICK = Duration.seconds(5);
/** The updater checks the new daemon for a few seconds before it calls the run done. */
const UPDATER_SETTLE_POLL_MS = 3_000;
const UPDATER_SETTLE_MAX_MS = 3 * 60_000;

/** The chats whose agent works right now. */
export const workingTurnsNow = Effect.gen(function* () {
  const query = yield* ProjectionSnapshotQuery;
  const { threads } = yield* query.getCommandReadModel();
  const working = new Map<string, WorkingTurn>(
    workingTurnsOf(threads).map((turn) => [turn.threadId, turn]),
  );
  // A message still on its way to its turn is work too: nothing in the chat's
  // own state says so yet.
  for (const { threadId, turnId } of yield* messagesOnTheirWay) {
    if ((working.get(threadId)?.turnId ?? null) === null) {
      working.set(threadId, { threadId, turnId });
    }
  }
  return [...working.values()];
});

/**
 * Whom a restart stops: the chats that work, and the ones whose turn is over
 * while a command of theirs still runs in the background. The agent of such a
 * chat promised to report back, so it goes on after the restart too.
 */
export const turnsARestartStops = Effect.gen(function* () {
  const turns = yield* workingTurnsNow;
  const working = new Set(turns.map((turn) => turn.threadId));
  const background = yield* chatsWithBackgroundWork;
  return [
    ...turns,
    ...background
      .filter((threadId) => !working.has(threadId))
      .map((threadId): WorkingTurn => ({ threadId, turnId: null })),
  ];
});

/**
 * Ask the root updater to run now. The snapshot first: once the request is
 * written the updater may stop this daemon within the minute.
 */
export async function requestSelfUpdateNow(input: {
  readonly stateDir: string;
  readonly controller: SelfUpdateController;
  readonly turns: ReadonlyArray<WorkingTurn>;
  readonly now?: number;
}): Promise<SelfUpdateStatus> {
  await writeTurnsSnapshot(input.stateDir, input.turns, input.now ?? Date.now()).catch(
    () => undefined,
  );
  // The note first: the updater may start before `start()` returns.
  await noteSelfUpdateIntent(input.stateDir).catch(() => undefined);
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
        const stopped = yield* turnsARestartStops;
        yield* Effect.promise(() => writeTurnsSnapshot(stateDir, stopped, now));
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

const dispatchContinuation = (
  thread: OrchestrationThread,
  noteBody: string,
  unseen: ReadonlyArray<OrchestrationMessage>,
) =>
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
          attachments: unseen
            .flatMap((message) => message.attachments ?? [])
            .slice(-PROVIDER_SEND_TURN_MAX_ATTACHMENTS),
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

const sendContinuation = (
  thread: OrchestrationThread,
  noteBody: string,
  unseen: ReadonlyArray<OrchestrationMessage> = [],
  backgroundStopped = false,
) =>
  wasWaitingForPerson(thread.id).pipe(
    Effect.flatMap((waiting) =>
      dispatchContinuation(
        thread,
        [
          noteBody,
          ...(backgroundStopped ? [BACKGROUND_STOPPED_NOTE] : []),
          ...(waiting ? [RESTART_NOTE_WAS_WAITING] : []),
          ...(unseen.length > 0 ? [restartNoteUnseen(unseen.map((message) => message.text))] : []),
        ].join(" "),
        unseen,
      ),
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
 * What a chat needs to go on: the messages its agent never got, and, when a
 * turn was cut off (or nothing else says what happened), the short note. The
 * note alone would leave the agent guessing what it was asked.
 */
const goOn = (input: {
  readonly turn: WorkingTurn;
  readonly thread: OrchestrationThread;
  readonly noteBody: string;
  readonly undelivered: UndeliveredMessages | undefined;
}) =>
  Effect.gen(function* () {
    const { turn, thread, noteBody, undelivered } = input;
    const left = undelivered === undefined ? undefined : leftOf(undelivered, turn.threadId);
    const cutOffTurn = turn.turnId !== null || left?.cutOffTurn === true;
    const background = undelivered?.background.has(turn.threadId) === true;
    // Listed for a command that ran in the background, and that was over before the stop.
    if (
      !cutOffTurn &&
      !background &&
      left?.messages !== true &&
      thread.session?.lastError !== ORPHANED_PROVIDER_SESSION_ERROR
    ) {
      return false;
    }
    const noted =
      background && !cutOffTurn
        ? yield* sendContinuation(thread, RESTART_BACKGROUND_NOTE_BODY)
        : cutOffTurn || left?.messages !== true
          ? yield* sendContinuation(
              thread,
              noteBody,
              undelivered?.unseen.get(turn.threadId),
              background,
            )
          : false;
    if (noted) {
      undelivered?.unseen.delete(turn.threadId);
      undelivered?.background.delete(turn.threadId);
    }
    if (undelivered === undefined || left?.messages !== true) return noted;
    return (yield* deliverAgain(undelivered, turn.threadId)) || noted;
  });

/**
 * While this daemon stops (a restart, a deploy, the computer shutting down):
 * who was working, for the next one. Runs before the provider sessions are
 * torn down, and nothing has marked those turns as failed: runtime events are
 * ignored from the first moment of the stop (daemonStopping.ts).
 */
export const rememberWorkingTurnsAtStop = Effect.gen(function* () {
  if (!selfUpdatePathsFromEnv()) return;
  const config = yield* ServerConfig;
  const turns = yield* turnsARestartStops;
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
  const turns = yield* turnsARestartStops;
  if (turns.length === 0) return;
  yield* Effect.promise(() => writeRestartTurns(config.stateDir, turns, Date.parse(intent.at)));
});

/**
 * At daemon start, after {@link continueTurnsAfterSelfUpdate}: send the chats
 * the previous daemon remembered at its clean stop one continuation. Nothing
 * to read after a crash.
 */
export const continueTurnsAfterRestart = (undelivered: UndeliveredMessages) =>
  Effect.gen(function* () {
    const config = yield* ServerConfig;
    if (config.mode !== "desktop" && !selfUpdatePathsFromEnv()) return;
    yield* continueTurnsAfterRestartWith({ stateDir: config.stateDir, undelivered });
  });

export const continueTurnsAfterRestartWith = (input: {
  readonly stateDir: string;
  readonly undelivered?: UndeliveredMessages;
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
      if (yield* hasOpenConnectorReply(thread.id)) continue;
      // Recorded before the dispatch: at most once, even if this daemon dies right after.
      continuedAt[turn.threadId] = now;
      yield* Effect.promise(() => writeRestartContinued(stateDir, continuedAt));
      const { undelivered } = input;
      if (yield* goOn({ turn, thread, noteBody: RESTART_NOTE_BODY, undelivered })) sent += 1;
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
export const continueTurnsAfterSelfUpdate = (undelivered: UndeliveredMessages) =>
  Effect.gen(function* () {
    if (!selfUpdatePathsFromEnv()) return;
    const config = yield* ServerConfig;
    yield* continueTurnsAfterSelfUpdateWith({
      stateDir: config.stateDir,
      controller: selfUpdateController(),
      processStartedAt: PROCESS_STARTED_AT,
      undelivered,
    });
  });

export const continueTurnsAfterSelfUpdateWith = (input: {
  readonly stateDir: string;
  readonly controller: SelfUpdateController;
  readonly processStartedAt: number;
  readonly undelivered?: UndeliveredMessages;
}) =>
  Effect.gen(function* () {
    const { stateDir, controller, processStartedAt, undelivered } = input;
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
      if (yield* hasOpenConnectorReply(thread.id)) continue;
      // Recorded before the dispatch: at most once, even if this daemon dies right after.
      continued.add(turn.threadId);
      yield* Effect.promise(() => writeContinuedThreads(stateDir, runKey, continued));
      continuedAt[turn.threadId] = Date.now();
      yield* Effect.promise(() => writeRestartContinued(stateDir, continuedAt));
      if (yield* goOn({ turn, thread, noteBody: UPDATE_RESTART_NOTE_BODY, undelivered })) sent += 1;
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

/** Last of the three: what neither of the two above handed over again is told in its chat. */
export const tellMessagesTheRestartLost = (undelivered: UndeliveredMessages) =>
  tellUndeliveredMessages(undelivered, hasOpenConnectorReply);
