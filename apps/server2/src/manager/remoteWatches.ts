/**
 * Chats on other computers of the account the push waits for
 * (`Layers/AssistantPush.ts` runs the loop): reading their status there and
 * turning it into notices, and picking up the ones started before this
 * version.
 *
 * The reads go several at once and outside the push's state lock, so a
 * computer that doesn't answer holds up nobody; the lock is taken to apply
 * an answer, and the watch is looked up again then (it may be renewed or
 * gone meanwhile). The rules for ordinary chats are in `chatPush.ts`.
 *
 * @module manager/remoteWatches
 */
import type { OrchestrationThreadShell } from "@t3tools/contracts";
import { Clock, Effect, Option, Ref } from "effect";

import type { RemoteComputersServiceShape } from "../remoteComputers/RemoteComputers.ts";
import {
  dropWatch,
  noticeFromRemoteStatus,
  pruneWatches,
  rememberSent,
  remotePollEveryMs,
  upsertWatch,
  type PushNotice,
  type PushState,
  type PushWatch,
} from "./assistantPush.ts";
import {
  adoptableRemoteChats,
  CHAT_TROUBLE_HOLD_MS,
  forgetQuestion,
  isOldNews,
  remoteRetryMs,
  settleChatWatch,
} from "./chatPush.ts";

/** Chats on other computers read at the same time. */
const READS_AT_ONCE = 4;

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
      if (notice.outcome === "completed" || notice.notStarted === true) {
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

  return { forget, held, pending: Ref.get(troubleRef) };
});

export interface RemoteWatchesDeps {
  readonly remotes: RemoteComputersServiceShape;
  readonly getState: Effect.Effect<PushState>;
  readonly commit: (state: PushState) => Effect.Effect<void>;
  /** The push's state lock. */
  readonly exclusive: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  readonly shellOf: (threadId: string) => Effect.Effect<OrchestrationThreadShell | null>;
  readonly isAssistantConversation: (shell: OrchestrationThreadShell) => boolean;
  readonly trouble: Effect.Success<typeof makeTroubleHold>;
}

export const makeRemoteWatches = (deps: RemoteWatchesDeps) =>
  Effect.gen(function* () {
    const { remotes, getState, commit, exclusive, shellOf, isAssistantConversation, trouble } =
      deps;
    const readAtRef = yield* Ref.make<ReadonlyMap<string, number>>(new Map());
    const failuresRef = yield* Ref.make<ReadonlyMap<string, number>>(new Map());

    /** When the conversation last got a turn (its newest message or turn). */
    const latestTurnAt = (conversationThreadId: string) =>
      shellOf(conversationThreadId).pipe(
        Effect.map((shell) => {
          const times = [shell?.latestUserMessageAt, shell?.latestTurn?.requestedAt].filter(
            (at): at is NonNullable<typeof at> => at != null,
          );
          return times.toSorted().at(-1) ?? null;
        }),
      );

    /** One look at a chat on another computer; the state is locked only to apply it. */
    const readOne = (watch: PushWatch) =>
      Effect.gen(function* () {
        const remote = watch.remote;
        if (remote === undefined) return;
        const isChat = watch.chat === true;
        const awake = isChat ? yield* remotes.computerAwake(remote.boxId) : true;
        if (!awake && watch.sleptRead === true) return;
        const read = yield* remotes
          .chatStatus({
            boxId: remote.boxId,
            computerName: remote.computerName,
            threadId: watch.threadId,
          })
          .pipe(
            Effect.map((status) => ({ status, gone: false })),
            Effect.timeoutOption("25 seconds"),
            Effect.map(Option.getOrNull),
            Effect.catch((error) =>
              Effect.logDebug("assistant push: remote chat status unavailable").pipe(
                Effect.annotateLogs({ threadId: watch.threadId, code: error.code }),
                // That computer answered: it has no such chat (deleted there).
                Effect.as(
                  isChat && error.code === "refused" && error.status === 404
                    ? { status: null, gone: true }
                    : null,
                ),
              ),
            ),
          );
        yield* Ref.update(failuresRef, (map) => {
          const next = new Map(map);
          if (read === null) next.set(watch.threadId, (map.get(watch.threadId) ?? 0) + 1);
          else next.delete(watch.threadId);
          return next;
        });
        if (read === null) return;
        const nowMs = yield* Clock.currentTimeMillis;
        const status = read.status ?? {
          state: "failed",
          title: "",
          lastMessage: null,
          updatedAt: new Date(nowMs).toISOString(),
          error: `That chat is no longer on ${remote.computerName}.`,
        };
        if (read.status !== null) yield* remotes.noteStatus(watch.threadId, read.status);
        yield* exclusive(
          Effect.gen(function* () {
            let state = yield* getState;
            const current = state.watches.find(
              (entry) =>
                entry.threadId === watch.threadId &&
                entry.since === watch.since &&
                entry.remote !== undefined,
            );
            // Renewed or dropped while the other computer answered.
            if (current === undefined) return;
            // Said once its status is dealt with: trouble still on hold needs another read.
            const seenAsleep = (from: PushState): PushState =>
              !isChat || (current.sleptRead === true) !== awake
                ? from
                : {
                    ...from,
                    watches: from.watches.map((entry) =>
                      entry.threadId === watch.threadId
                        ? { ...entry, sleptRead: awake ? undefined : true }
                        : entry,
                    ),
                  };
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
            if (result === null) {
              yield* trouble.forget(watch.threadId);
              const next = read.gone
                ? dropWatch(state, watch.threadId)
                : seenAsleep(
                    isChat && status.state === "running"
                      ? forgetQuestion(state, watch.threadId)
                      : state,
                  );
              if (next !== state) yield* commit(next);
              return;
            }
            if (isChat) {
              const oldNews = isOldNews(
                current,
                read.status?.turnEndedAt ?? status.updatedAt,
                yield* latestTurnAt(current.conversationThreadId),
              );
              if (!oldNews && (yield* trouble.held(watch.threadId, result.notice, nowMs))) return;
              state = settleChatWatch(
                state,
                current,
                // Gone, or known before this version: nothing follows.
                read.gone || oldNews ? { ...result, endsWatch: true } : result,
                { nowMs, silent: oldNews },
              );
              yield* commit(seenAsleep(state));
              yield* Effect.logInfo("chat push: remote outcome noticed").pipe(
                Effect.annotateLogs({
                  threadId: watch.threadId,
                  boxId: remote.boxId,
                  outcome: result.notice.outcome,
                  conversation: watch.conversationThreadId,
                  silent: oldNews,
                }),
              );
              return;
            }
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
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("assistant push: reading a remote chat failed").pipe(
            Effect.annotateLogs({ threadId: watch.threadId, cause }),
          ),
        ),
      );

    const read = Effect.gen(function* () {
      const nowMs = yield* Clock.currentTimeMillis;
      const watches = pruneWatches(yield* getState, nowMs).watches.filter(
        (watch) => watch.remote !== undefined,
      );
      const readAt = yield* Ref.get(readAtRef);
      const failures = yield* Ref.get(failuresRef);
      const pending = yield* trouble.pending;
      const due = watches.filter((watch) => {
        // Work asked for again is young again.
        const from = watch.chat === true ? watch.since : watch.startedAt;
        const every = remotePollEveryMs(nowMs - Date.parse(from));
        const step = pending.has(watch.threadId)
          ? Math.min(every, CHAT_TROUBLE_HOLD_MS / 2)
          : watch.chat === true
            ? remoteRetryMs(every, failures.get(watch.threadId) ?? 0)
            : every;
        return nowMs - (readAt.get(watch.threadId) ?? 0) >= step;
      });
      const live = new Set(watches.map((watch) => watch.threadId));
      const keepLive = <A>(map: ReadonlyMap<string, A>) =>
        new Map([...map].filter(([threadId]) => live.has(threadId)));
      yield* Ref.set(
        readAtRef,
        new Map([...keepLive(readAt), ...due.map((watch) => [watch.threadId, nowMs] as const)]),
      );
      yield* Ref.update(failuresRef, keepLive);
      yield* Effect.forEach(due, (watch) => readOne(watch), {
        concurrency: READS_AT_ONCE,
        discard: true,
      });
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("assistant push: remote reads failed").pipe(
          Effect.annotateLogs({ cause }),
        ),
      ),
    );

    /**
     * Chats that ordinary chats started on other computers before this
     * version (chatPush.ts): the recent ones are watched from now on.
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
          isAssistantConversation(conversation)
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
    const askedAnew = (threadId: string, nowMs: number) =>
      Ref.update(readAtRef, (map) => new Map(map).set(threadId, nowMs)).pipe(
        Effect.andThen(trouble.forget(threadId)),
      );

    return { read, adopt, askedAnew };
  });
