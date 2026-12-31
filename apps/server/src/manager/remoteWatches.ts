/**
 * Chats on other computers of the account the push waits for
 * (`Layers/AssistantPush.ts` runs the loop): reading their status there and
 * turning it into notices, and picking up the ones started before this
 * version.
 *
 * Each computer is read on its own, outside the push's state lock and
 * outside the loop: one that doesn't answer holds up neither the chats here
 * nor those on other computers, and is probed with one chat at growing
 * intervals, however many run there. The lock is taken to apply an answer,
 * and the watch is looked up again then (it may be renewed or gone
 * meanwhile). The rules for ordinary chats are in `chatPush.ts`, when their
 * computers are read, and what that costs, in `chatRemoteReads.ts`.
 *
 * @module manager/remoteWatches
 */
import type { ManagerRemoteChatStatus, OrchestrationThreadShell } from "@t3tools/contracts";
import { Clock, Effect, Option, Ref, Semaphore } from "effect";

import type { RemoteComputersServiceShape } from "../remoteComputers/RemoteComputers.ts";
import {
  dropWatch,
  noticeFromRemoteStatus,
  pruneWatches,
  rememberSent,
  upsertWatch,
  type PushNotice,
  type PushState,
  type PushWatch,
} from "./assistantPush.ts";
import {
  adoptableRemoteChats,
  CHAT_TROUBLE_HOLD_MS,
  forgetQuestion,
  forgetStarter,
  settleChatWatch,
} from "./chatPush.ts";
import {
  ASSISTANT_REMOTE_RETRY_MAX_MS,
  atRest,
  CHAT_REMOTE_REST_MS,
  CHAT_REMOTE_RETRY_MAX_MS,
  type ComputerSeen,
  type ComputersSeen,
  idleForGood,
  mayReadRemote,
  missedUse,
  NO_COMPUTERS_SEEN,
  notAtRest,
  noteAsleep,
  noteWake,
  remoteReadDue,
  remoteRetryMs,
  remoteStepMs,
} from "./chatRemoteReads.ts";

/** Chats of one computer read at the same time. */
const READS_AT_ONCE = 4;
/** Computers read at the same time; ones that didn't answer last time queue apart. */
const COMPUTERS_AT_ONCE = 8;
const SUSPECTS_AT_ONCE = 4;
/**
 * The console's list is asked for at most this often. Under the 30 s step: only
 * chats in their first two minutes (10 s steps) are read by an older one...
 */
export const COMPUTERS_FRESH_MS = 25_000;
/** ...which then serves reads over a session we have. To connect or to wake, a new one. */
const COMPUTERS_NOW_MS = 5_000;
/**
 * Asked for sooner when an old list was not enough, but not more often than
 * this, and twice as rarely each time a newer one was not enough either.
 */
const COMPUTERS_AGAIN_MS = 10_000;
/** Asked for more and more rarely, down to this, while it gives none. */
export const COMPUTERS_RETRY_MAX_MS = 10 * 60_000;
/** One refresh of it, both requests. */
const COMPUTERS_TIMEOUT = "30 seconds";
/** A chat's status line is written into the ledger again when it says something new. */
const statusSignature = (status: ManagerRemoteChatStatus) =>
  JSON.stringify([
    status.state,
    status.title,
    status.lastMessage,
    status.turnId ?? null,
    status.taken ?? status.byPerson === true,
  ]);

/** The "turn" of the notice about a computer that is no longer in the account. */
const COMPUTER_GONE = "computer-gone";

/** How the reads of one computer go. */
interface ComputerReads {
  /** Being read right now. */
  readonly busy: boolean;
  /** Times in a row it didn't answer. */
  readonly failures: number;
  readonly triedAtMs: number;
}
const NOT_READ_YET: ComputerReads = { busy: false, failures: 0, triedAtMs: 0 };

/** Trouble of `chat` watches seen but not told yet: since when (chatPush.ts). */
export const makeTroubleHold = Effect.gen(function* () {
  const troubleRef = yield* Ref.make<
    ReadonlyMap<string, { readonly key: string; readonly sinceMs: number }>
  >(new Map());

  const forget = (threadId: string) =>
    Ref.update(troubleRef, (map) => {
      if (!map.has(threadId)) return map;
      const next = new Map(map);
      next.delete(threadId);
      return next;
    });

  /** True: trouble too fresh to tell (chatPush.ts); it is looked at again. */
  const held = (threadId: string, notice: PushNotice, nowMs: number) =>
    Effect.gen(function* () {
      // "What it left running is over" must hold too: a new turn may follow at once.
      if ((notice.outcome === "completed" && notice.workEnded !== true) || notice.notStarted) {
        yield* forget(threadId);
        return false;
      }
      const seen = (yield* Ref.get(troubleRef)).get(threadId);
      if (seen === undefined || seen.key !== notice.key) {
        yield* Ref.update(troubleRef, (map) =>
          new Map(map).set(threadId, { key: notice.key, sinceMs: nowMs }),
        );
        return true;
      }
      if (nowMs - seen.sinceMs < CHAT_TROUBLE_HOLD_MS) return true;
      yield* forget(threadId);
      return false;
    });

  /** Forget only that its computer was missing from the account's list. */
  const forgetGone = (threadId: string) =>
    Effect.gen(function* () {
      const seen = (yield* Ref.get(troubleRef)).get(threadId);
      if (seen?.key.includes(`:${COMPUTER_GONE}|`) === true) yield* forget(threadId);
    });

  return { forget, forgetGone, held, pending: Ref.get(troubleRef) };
});

export interface RemoteWatchesDeps {
  readonly remotes: RemoteComputersServiceShape;
  readonly getState: Effect.Effect<PushState>;
  readonly commit: (state: PushState) => Effect.Effect<void>;
  /** The push's state lock. */
  readonly exclusive: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  readonly shellOf: (threadId: string) => Effect.Effect<OrchestrationThreadShell | null>;
  /** The chat that waits was deleted or archived (not merely unreadable right now). */
  readonly starterGone: (threadId: string) => Effect.Effect<boolean>;
  readonly isAssistantConversation: (shell: OrchestrationThreadShell) => boolean;
  readonly trouble: Effect.Success<typeof makeTroubleHold>;
  /** Tests: this daemon's shift of the grid the reads go by. */
  readonly phaseMs?: number;
}

export const makeRemoteWatches = (deps: RemoteWatchesDeps) =>
  Effect.gen(function* () {
    const { remotes, getState, commit, exclusive, shellOf, starterGone, trouble } = deps;
    const scope = yield* Effect.scope;
    const phaseMs = deps.phaseMs ?? Math.floor(Math.random() * CHAT_REMOTE_REST_MS);
    /** The last look at each chat, and the last one that got an answer. */
    const readAtRef = yield* Ref.make<ReadonlyMap<string, number>>(new Map());
    const answeredAtRef = yield* Ref.make<ReadonlyMap<string, number>>(new Map());
    /** Its computer answers, but refuses this chat: times in a row. */
    const refusalsRef = yield* Ref.make<ReadonlyMap<string, number>>(new Map());
    const notedRef = yield* Ref.make<ReadonlyMap<string, string>>(new Map());
    const computersRef = yield* Ref.make<ReadonlyMap<number, ComputerReads>>(new Map());
    const listRef = yield* Ref.make<{
      readonly seen: ComputersSeen;
      /** When it was asked for, and when it came: a busy console takes its time. */
      readonly atMs: number;
      readonly cameAtMs: number;
      readonly failures: number;
      /** Something waits for a newer one. */
      readonly tooOld: boolean;
      /** Times in a row it was asked for again for that. */
      readonly again: number;
    } | null>(null);
    const healthy = yield* Semaphore.make(COMPUTERS_AT_ONCE);
    const suspects = yield* Semaphore.make(SUSPECTS_AT_ONCE);

    const put = <K, A>(ref: Ref.Ref<ReadonlyMap<K, A>>, key: K, value: A) =>
      Ref.update(ref, (map) => new Map(map).set(key, value));
    const forgetIn = <K, A>(ref: Ref.Ref<ReadonlyMap<K, A>>, key: K) =>
      Ref.update(ref, (map) => {
        if (!map.has(key)) return map;
        const next = new Map(map);
        next.delete(key);
        return next;
      });
    const change = (edit: (state: PushState) => PushState) =>
      exclusive(
        Effect.gen(function* () {
          const state = yield* getState;
          const next = edit(state);
          if (next !== state) yield* commit(next);
        }),
      );

    /** The account's computers, asked for at most every {@link COMPUTERS_FRESH_MS}. */
    const computersNow = (nowMs: number) =>
      Effect.gen(function* () {
        const last = yield* Ref.get(listRef);
        const wait =
          last === null
            ? 0
            : last.seen.known
              ? last.tooOld
                ? remoteRetryMs(COMPUTERS_AGAIN_MS, last.again, COMPUTERS_RETRY_MAX_MS)
                : COMPUTERS_FRESH_MS
              : remoteRetryMs(COMPUTERS_FRESH_MS, last.failures, COMPUTERS_RETRY_MAX_MS);
        if (last !== null && nowMs - last.atMs < wait) return last;
        const seen = yield* remotes.computers.pipe(
          Effect.timeoutOption(COMPUTERS_TIMEOUT),
          Effect.map(Option.getOrElse(() => NO_COMPUTERS_SEEN)),
        );
        const list = {
          seen,
          atMs: nowMs,
          cameAtMs: yield* Clock.currentTimeMillis,
          failures: seen.known ? 0 : (last?.failures ?? 0) + 1,
          tooOld: false,
          again: last?.tooOld === true ? last.again + 1 : 0,
        };
        yield* Ref.set(listRef, list);
        return list;
      });

    /** These chats need a newer list: they stay due until there is one. */
    const waitForList = (watches: ReadonlyArray<PushWatch>) =>
      Effect.gen(function* () {
        yield* Ref.update(listRef, (last) => (last === null ? null : { ...last, tooOld: true }));
        for (const watch of watches) yield* forgetIn(readAtRef, watch.threadId);
      });

    /** The watch as it is now; gone or renewed since it was picked: undefined. */
    const stillThere = (state: PushState, watch: PushWatch) =>
      state.watches.find(
        (entry) =>
          entry.threadId === watch.threadId &&
          entry.since === watch.since &&
          entry.remote !== undefined,
      );

    /**
     * One read of a chat, and what it says applied. False: its computer
     * didn't answer (nothing is known of the chat).
     */
    const readOne = (watch: PushWatch, computer: ComputerSeen, fresh: boolean) =>
      Effect.gen(function* () {
        const remote = watch.remote;
        if (remote === undefined) return true;
        const isChat = watch.chat === true;
        const asleep = isChat && computer.power === "asleep";
        if (asleep) {
          // Written first: a read that never answers has woken it all the same.
          yield* change((state) =>
            stillThere(state, watch) === undefined ? state : noteWake(state, watch.threadId),
          );
        }
        const read = yield* remotes
          .chatStatus({
            boxId: remote.boxId,
            computerName: remote.computerName,
            threadId: watch.threadId,
            // Turned off since an old list, it must not be started. Woken for
            // this read: worth the wait until it is up.
            pairing: !fresh ? "never" : computer.power === "asleep" ? "wait" : "once",
          })
          .pipe(
            Effect.map((status) => ({ status, missing: false })),
            Effect.timeoutOption("25 seconds"),
            Effect.map(Option.getOrNull),
            Effect.catch((error) =>
              Effect.logDebug("assistant push: remote chat status unavailable").pipe(
                Effect.annotateLogs({ threadId: watch.threadId, code: error.code }),
                Effect.as(
                  error.code !== "refused"
                    ? null
                    : // That computer answered: it has no such chat (deleted there).
                      { status: null, missing: isChat && error.status === 404 },
                ),
              ),
            ),
          );
        if (read === null) return false;
        const nowMs = yield* Clock.currentTimeMillis;
        if (read.status === null && !read.missing) {
          const refusals = (yield* Ref.get(refusalsRef)).get(watch.threadId) ?? 0;
          yield* put(refusalsRef, watch.threadId, refusals + 1);
          return true;
        }
        yield* forgetIn(refusalsRef, watch.threadId);
        yield* put(answeredAtRef, watch.threadId, nowMs);
        if (read.status !== null) {
          const signature = statusSignature(read.status);
          if ((yield* Ref.get(notedRef)).get(watch.threadId) !== signature) {
            yield* remotes.noteStatus(watch.threadId, read.status);
            yield* put(notedRef, watch.threadId, signature);
          }
        }
        yield* applyStatus(watch, {
          status: read.status,
          goneWhy: `That chat is no longer on ${remote.computerName}.`,
          nowMs,
          asleep,
        });
        return true;
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("assistant push: reading a remote chat failed").pipe(
            Effect.annotateLogs({ threadId: watch.threadId, cause }),
            Effect.as(true),
          ),
        ),
      );

    /** What a read says, turned into a notice; the watch is looked up again under the lock. */
    const applyStatus = (
      watch: PushWatch,
      read: {
        /** Null: there is no such chat any more, and no such computer: `goneWhy`. */
        readonly status: ManagerRemoteChatStatus | null;
        readonly goneWhy: string;
        readonly turnId?: string;
        readonly nowMs: number;
        /** The computer slept: this read woke it. */
        readonly asleep: boolean;
      },
    ) =>
      Effect.gen(function* () {
        const { nowMs, asleep } = read;
        const remote = watch.remote!;
        const isChat = watch.chat === true;
        const gone = read.status === null;
        const status = read.status ?? {
          state: "failed",
          title: "",
          lastMessage: null,
          updatedAt: new Date(nowMs).toISOString(),
          error: read.goneWhy,
          turnId: read.turnId ?? null,
        };
        yield* exclusive(
          Effect.gen(function* () {
            let state = yield* getState;
            const current = stillThere(state, watch);
            // Renewed or dropped while the other computer answered.
            if (current === undefined) return;
            // Already told, and the person writes there now: the chat is theirs.
            if (isChat && current.toldAt !== undefined && read.status?.byPerson === true) {
              yield* commit(dropWatch(state, watch.threadId));
              return;
            }
            const result = noticeFromRemoteStatus({
              watch: current,
              status,
              sentKeys: new Set(state.sentKeys),
              nowMs,
            });
            // Its turn ended, its own chats or work go on: the end is still owed.
            const goesOn = status.state === "done" && read.status?.stillWorking === true;
            if (result === null) {
              yield* trouble.forget(watch.threadId);
              let next = state;
              if (gone) next = dropWatch(state, watch.threadId);
              else if (isChat && status.state === "running") {
                next = notAtRest(forgetQuestion(state, watch.threadId), watch.threadId);
              } else if (isChat && goesOn) {
                next = notAtRest(state, watch.threadId);
              } else if (isChat && (status.state !== "idle" || idleForGood(current, nowMs))) {
                next = atRest(state, watch.threadId, nowMs, asleep);
              }
              if (next !== state) yield* commit(next);
              return;
            }
            if (isChat) {
              // Over before this version first looked: known by now, or old news.
              const oldNews = current.adopted === true;
              // On a computer that slept, trouble has held long enough.
              if (
                !oldNews &&
                !asleep &&
                (yield* trouble.held(watch.threadId, result.notice, nowMs))
              ) {
                return;
              }
              const { outcome, stillWorking } = result.notice;
              state = settleChatWatch(
                state,
                current,
                {
                  ...result,
                  endsWatch:
                    gone ||
                    (oldNews ? outcome !== "needs_you" && stillWorking !== true : result.endsWatch),
                },
                { nowMs, silent: oldNews },
              );
              yield* commit(
                goesOn
                  ? notAtRest(state, watch.threadId)
                  : atRest(state, watch.threadId, nowMs, asleep),
              );
              yield* Effect.logInfo("chat push: remote outcome noticed").pipe(
                Effect.annotateLogs({
                  threadId: watch.threadId,
                  boxId: remote.boxId,
                  outcome,
                  conversation: watch.conversationThreadId,
                  silent: oldNews,
                }),
              );
              return;
            }
            // A computer missing from one list may be a hiccup: it must stay missing.
            if (gone && (yield* trouble.held(watch.threadId, result.notice, nowMs))) return;
            state = rememberSent(state, result.notice.key);
            state = { ...state, outbox: [...state.outbox, result.notice] };
            if (result.endsWatch) state = dropWatch(state, watch.threadId);
            yield* commit(state);
            yield* Effect.logInfo("assistant push: remote outcome noticed").pipe(
              Effect.annotateLogs({
                threadId: watch.threadId,
                boxId: remote.boxId,
                outcome: result.notice.outcome,
              }),
            );
          }),
        );
      });

    /** The chats due on one computer, while nothing else reads it. */
    const readComputer = (
      due: ReadonlyArray<PushWatch>,
      input: {
        readonly boxId: number;
        readonly computer: ComputerSeen;
        readonly before: ComputerReads;
        readonly nowMs: number;
        /** When the list came. */
        readonly listAtMs: number;
      },
    ) =>
      Effect.gen(function* () {
        const { computer, before, nowMs } = input;
        const fresh = (yield* Clock.currentTimeMillis) - input.listAtMs < COMPUTERS_NOW_MS;
        const answeredAt = yield* Ref.get(answeredAtRef);
        const lookAt = (watch: PushWatch) => ({
          watch,
          seen: computer,
          nowMs,
          answeredAtMs: answeredAt.get(watch.threadId) ?? 0,
        });
        // By an old list a computer that is up is read, and nothing else is
        // done. A newer one is asked for only if there is something to do.
        if (
          !fresh &&
          computer.power !== "awake" &&
          (computer.power === "gone" || due.some((watch) => mayReadRemote(lookAt(watch))))
        ) {
          yield* waitForList(due);
          return before;
        }
        const readable: Array<PushWatch> = [];
        for (const watch of due) {
          const { threadId } = watch;
          if (watch.chat === true && (yield* starterGone(watch.conversationThreadId))) {
            yield* change((state) => forgetStarter(state, watch.conversationThreadId));
            continue;
          }
          yield* put(readAtRef, threadId, nowMs);
          if (computer.power === "gone") {
            yield* applyStatus(watch, {
              status: null,
              goneWhy: `The computer ${watch.remote!.computerName} is no longer in the Uno account, and that chat with it.`,
              // Told even when a failure there was: that one could still go on.
              turnId: COMPUTER_GONE,
              nowMs,
              asleep: false,
            });
            continue;
          }
          const look = lookAt(watch);
          if (mayReadRemote(look)) {
            readable.push(watch);
            // It is listed again: the next gap in the list holds from its own start.
            yield* trouble.forgetGone(threadId);
          } else {
            // Not read, so nothing confirms it: it is seen anew once it is.
            yield* trouble.forget(threadId);
          }
          if (watch.chat === true) {
            const asleep = computer.power === "asleep";
            if (asleep !== (watch.seenAsleep === true) && !(asleep && missedUse(look))) {
              yield* change((state) => noteAsleep(state, threadId, asleep));
            }
          }
        }
        const [first, ...others] = readable;
        if (first === undefined) {
          // Turned off or gone is not "doesn't answer": looked at as usual again.
          const off = computer.power === "off" || computer.power === "gone";
          return { failures: off ? 0 : before.failures, triedAtMs: nowMs };
        }
        // One goes ahead: when it gets no answer, the others are not tried.
        const failed = { failures: before.failures + 1, triedAtMs: nowMs };
        if (!(yield* readOne(first, computer, fresh))) {
          if (fresh) return failed;
          // No session: whether to connect is for a new list to say.
          yield* waitForList(readable);
          return before;
        }
        const silentRef = yield* Ref.make(false);
        yield* Effect.forEach(
          others,
          (watch) =>
            Effect.gen(function* () {
              if (yield* Ref.get(silentRef)) return;
              if (!(yield* readOne(watch, computer, fresh))) yield* Ref.set(silentRef, true);
            }),
          { concurrency: READS_AT_ONCE, discard: true },
        );
        return (yield* Ref.get(silentRef)) ? failed : { failures: 0, triedAtMs: nowMs };
      });

    /** One look at what is due; the reads themselves go on after it returns. */
    const read = Effect.gen(function* () {
      const nowMs = yield* Clock.currentTimeMillis;
      const watches = pruneWatches(yield* getState, nowMs).watches.filter(
        (watch) => watch.remote !== undefined,
      );
      const live = new Set(watches.map((watch) => watch.threadId));
      const keepLive = <A>(map: ReadonlyMap<string, A>): ReadonlyMap<string, A> =>
        [...map.keys()].every((threadId) => live.has(threadId))
          ? map
          : new Map([...map].filter(([threadId]) => live.has(threadId)));
      yield* Ref.update(readAtRef, keepLive);
      yield* Ref.update(answeredAtRef, keepLive);
      yield* Ref.update(refusalsRef, keepLive);
      yield* Ref.update(notedRef, keepLive);
      const byComputer = new Map<number, Array<PushWatch>>();
      for (const watch of watches) {
        const { boxId } = watch.remote!;
        byComputer.set(boxId, [...(byComputer.get(boxId) ?? []), watch]);
      }
      yield* Ref.update(
        computersRef,
        (map) => new Map([...map].filter(([boxId, reads]) => reads.busy || byComputer.has(boxId))),
      );
      const readAt = yield* Ref.get(readAtRef);
      const refusals = yield* Ref.get(refusalsRef);
      const pending = yield* trouble.pending;
      const computers = yield* Ref.get(computersRef);
      const work: Array<{
        readonly boxId: number;
        readonly due: ReadonlyArray<PushWatch>;
        readonly before: ComputerReads;
      }> = [];
      for (const [boxId, own] of byComputer) {
        const before = computers.get(boxId) ?? NOT_READ_YET;
        if (before.busy) continue;
        if (before.failures === 0) {
          const due = own.filter((watch) =>
            remoteReadDue({
              watch,
              nowMs,
              readAtMs: readAt.get(watch.threadId) ?? 0,
              failures: refusals.get(watch.threadId) ?? 0,
              troublePending: pending.has(watch.threadId),
              phaseMs,
            }),
          );
          if (due.length > 0) work.push({ boxId, due, before });
          continue;
        }
        const step = Math.min(
          ...own.map((watch) => remoteStepMs(watch, nowMs, pending.has(watch.threadId))),
        );
        const maxMs = own.every((watch) => watch.chat === true)
          ? CHAT_REMOTE_RETRY_MAX_MS
          : ASSISTANT_REMOTE_RETRY_MAX_MS;
        // The first pause is one step: a computer woken by the read may just need a moment.
        const pause = remoteRetryMs(step, before.failures - 1, maxMs);
        if (nowMs - before.triedAtMs < pause) continue;
        // The first that may be read goes as the probe; an answer brings the rest too.
        work.push({ boxId, due: own, before });
      }
      if (work.length === 0) return;
      const list = yield* computersNow(nowMs);
      for (const { boxId, due: all, before } of work) {
        // No list: ordinary chats stay due, and are read as soon as there is one.
        const due = list.seen.known ? all : all.filter((watch) => watch.chat !== true);
        if (due.length === 0) continue;
        yield* put(computersRef, boxId, { ...before, busy: true });
        yield* readComputer(due, {
          boxId,
          computer: list.seen.of(boxId),
          before,
          nowMs,
          listAtMs: list.cameAtMs,
        }).pipe(
          (before.failures === 0 ? healthy : suspects).withPermits(1),
          Effect.catchCause((cause) =>
            Effect.logWarning("assistant push: remote reads failed").pipe(
              Effect.annotateLogs({ boxId, cause }),
              Effect.as({ failures: before.failures + 1, triedAtMs: nowMs }),
            ),
          ),
          Effect.flatMap((after) => put(computersRef, boxId, { ...after, busy: false })),
          Effect.forkIn(scope),
        );
      }
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("assistant push: remote reads failed").pipe(
          Effect.annotateLogs({ cause }),
        ),
      ),
    );

    /**
     * Chats that ordinary chats started on other computers before this
     * version (chatPush.ts): the recent ones are watched from now on. Only
     * the ones still running at the first read are told; what was over by then
     * is old news, and no computer is woken to find that out.
     */
    const adopt = Effect.gen(function* () {
      const nowMs = yield* Clock.currentTimeMillis;
      const ledger = yield* remotes.outgoing;
      let state = yield* getState;
      for (const entry of adoptableRemoteChats(ledger, state, nowMs)) {
        const conversation = yield* shellOf(entry.conversationThreadId);
        if (
          conversation === null ||
          conversation.archivedAt !== null ||
          deps.isAssistantConversation(conversation)
        ) {
          continue;
        }
        state = upsertWatch(state, {
          threadId: entry.threadId,
          assistantProjectId: "",
          conversationThreadId: entry.conversationThreadId,
          via: null,
          since: entry.startedAt,
          startedAt: entry.startedAt,
          remote: { boxId: entry.boxId, computerName: entry.computerName },
          chat: true,
          adopted: true,
        });
      }
      if (state !== (yield* getState)) yield* commit(state);
    }).pipe(
      exclusive,
      Effect.catchCause((cause) =>
        Effect.logWarning("chat push: earlier chats not picked up").pipe(
          Effect.annotateLogs({ cause }),
        ),
      ),
    );

    /** Work was asked for there again: its status is young again. */
    const askedAnew = (threadId: string, boxId: number, nowMs: number) =>
      Effect.gen(function* () {
        yield* put(readAtRef, threadId, nowMs);
        yield* forgetIn(refusalsRef, threadId);
        yield* forgetIn(notedRef, threadId);
        yield* trouble.forget(threadId);
        // It was just talked to: no old pause holds it back.
        yield* Ref.update(computersRef, (map) => {
          const reads = map.get(boxId);
          return reads === undefined || reads.failures === 0
            ? map
            : new Map(map).set(boxId, { ...reads, failures: 0 });
        });
        yield* Ref.update(listRef, (last) => (last?.seen.known === false ? null : last));
      });

    return { read, adopt, askedAnew };
  });
