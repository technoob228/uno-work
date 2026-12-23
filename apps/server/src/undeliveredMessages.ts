/**
 * Messages the last server took and never got to an agent.
 *
 * Between "Send" and the agent there is time: the chat waits for the project
 * folder, the agent starts, another message is before this one. A server that
 * went down there used to forget the message without a word. Now it is in the
 * inbox (persistence/Services/TurnStartInbox.ts), and the next server:
 *
 * - after a restart it was asked for (an update, "Restart now"), hands the
 *   same message over again, once per chat (selfUpdateTurnsRuntime.ts);
 * - after a crash or a quit, says in the chat that the agent didn't get it.
 *   The person decides, as with a turn that was cut off. A message between
 *   chats (a started chat has finished, a task for a new chat) has nobody to
 *   send it again, and the chat that waits for it would wait for ever: that one
 *   is handed over once more, by itself.
 *
 * Neither for a message that is settled without them: the chat has gone on from
 * it (`goneOnFrom`), or the person was faster and sent it again (`sentAgain`).
 *
 * A message that joined a running turn is a case of its own: the agent has it,
 * but only in memory until its next step (`maybeUnseen`). The turn is cut off
 * and told as such; what came during it goes along with the note to go on, and
 * after a crash into a line in the chat. The same for what an agent had left
 * running in the background: it ended with the server, whether the agent was in
 * a turn or had said "I'll tell you when it's done".
 *
 * Either way the chat first reads as cut off by a restart
 * (`reconcileProviderSessions`), so whoever waits for it is not left waiting.
 */
import { CommandId, EventId, type OrchestrationMessage, ThreadId } from "@t3tools/contracts";
import { MESSAGE_NOT_DELIVERED_ACTIVITY_KIND } from "@t3tools/shared/turnErrorRetry";
import { Cause, Effect, Option, Stream } from "effect";
import * as crypto from "node:crypto";

import {
  BACKGROUND_ENDED_WITH_SERVER_SUMMARY,
  backgroundStopped,
  backgroundStoppedLine,
} from "./orchestration/backgroundWork.ts";
import { isBetweenChats } from "./orchestration/commandOrigin.ts";
import { OrchestrationEngineService } from "./orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "./orchestration/Services/ProjectionSnapshotQuery.ts";
import { ProviderCommandReactor } from "./orchestration/Services/ProviderCommandReactor.ts";
import { maybeUnseen } from "./orchestration/unseenMessages.ts";
import {
  type ProjectionTurn,
  ProjectionTurnRepository,
} from "./persistence/Services/ProjectionTurns.ts";
import { type AcceptedTurnStart, TurnStartInbox } from "./persistence/Services/TurnStartInbox.ts";

export const UNDELIVERED_MESSAGE_SUMMARY =
  "Uno Work restarted before the agent got your last message. Send it again.";

/** The same for a message nobody typed: there is nobody to send it again. */
export const UNDELIVERED_NEWS_SUMMARY =
  "Uno Work restarted before the agent got a message from another chat.";

/** Joined a turn that was cut off, and nothing shows that the agent got to it. */
export const UNSEEN_MESSAGE_SUMMARY =
  "Uno Work restarted while the agent worked. It may not have seen this message.";

/** What the last server left, and what this one already did about it. */
export interface UndeliveredMessages {
  readonly rows: ReadonlyArray<AcceptedTurnStart>;
  /** Handed over again, or by the person themselves (event sequences). */
  readonly handedOver: Set<number>;
  /** Per chat whose turn was cut off; taken out when the agent hears of them. */
  readonly unseen: Map<string, ReadonlyArray<OrchestrationMessage>>;
  /** Chats whose background work ended with the server; taken out when the agent hears of it. */
  readonly background: Set<string>;
}

export const NO_UNDELIVERED_MESSAGES: UndeliveredMessages = {
  rows: [],
  handedOver: new Set(),
  unseen: new Map(),
  background: new Set(),
};

const inboxService = Effect.serviceOption(TurnStartInbox).pipe(Effect.map(Option.getOrUndefined));

/**
 * Messages on their way to a turn right now. Their chats count as working: an
 * update must not lose them either.
 */
export const messagesOnTheirWay = Effect.gen(function* () {
  const inbox = yield* inboxService;
  return inbox === undefined ? [] : yield* inbox.list();
});

/**
 * Chats with something left running in the background, from the mark on the
 * chat. Not the ones put away: the person is done with them.
 */
export const chatsWithBackgroundWork = Effect.gen(function* () {
  const query = yield* ProjectionSnapshotQuery;
  const { threads } = yield* query.getCommandReadModel();
  return threads
    .filter(
      (thread) =>
        thread.backgroundWork != null &&
        thread.deletedAt === null &&
        thread.archivedAt === null &&
        thread.settledOverride !== "settled",
    )
    .map((thread) => thread.id);
});

/** What the person wrote in the chat after this message, and the message itself. */
const messageAndLater = (row: AcceptedTurnStart) =>
  Effect.gen(function* () {
    const query = yield* ProjectionSnapshotQuery;
    const thread = Option.getOrNull(yield* query.getThreadDetailById(row.threadId));
    const messages = thread?.messages ?? [];
    const at = messages.findIndex((message) => message.id === row.messageId);
    return {
      message: messages[at],
      later: at < 0 ? [] : messages.slice(at + 1).filter((message) => message.role === "user"),
    };
  });

/**
 * A later message of the chat had its turn. Messages go to the agent in their
 * order, so this one is history: an older version ran in between (the updater
 * put it back) and knew nothing of this list, or the note that the agent has
 * the message could not be written.
 */
const goneOnFrom = (row: AcceptedTurnStart, turns: ReadonlyArray<ProjectionTurn>) =>
  Effect.gen(function* () {
    const answered = new Set(
      turns.flatMap((turn) => (turn.turnId === null ? [] : [turn.pendingMessageId])),
    );
    if (answered.size === 0) return false;
    return (yield* messageAndLater(row)).later.some((message) => answered.has(message.id));
  });

/** The person sent the same words once more. */
const isSameMessage = (one: OrchestrationMessage, other: OrchestrationMessage) =>
  one.text.trim() === other.text.trim() &&
  (one.attachments?.length ?? 0) === (other.attachments?.length ?? 0);

/** The person saw no answer and sent the same again before we got to it. */
const sentAgain = (row: AcceptedTurnStart) =>
  messageAndLater(row).pipe(
    Effect.map(
      ({ message, later }) =>
        message !== undefined && later.some((other) => isSameMessage(message, other)),
    ),
  );

/** The chats whose turn this restart cut off, with what came during it. */
const readUnseen = (waiting: ReadonlySet<string>) =>
  Effect.gen(function* () {
    const query = yield* ProjectionSnapshotQuery;
    const repository = yield* ProjectionTurnRepository;
    const unseen = new Map<string, ReadonlyArray<OrchestrationMessage>>();
    const { threads } = yield* query.getCommandReadModel();
    for (const { id, deletedAt, session } of threads) {
      const turnId = session?.activeTurnId ?? null;
      if (turnId === null || deletedAt !== null) continue;
      const thread = Option.getOrNull(yield* query.getThreadDetailById(id));
      const turns = yield* repository.listByThreadId({ threadId: id });
      // No agent ever had these: they are handed over, or told, on their own.
      const messages = maybeUnseen(thread?.messages ?? [], turns, turnId).filter(
        (message) => !waiting.has(message.id),
      );
      if (messages.length > 0) unseen.set(id, messages);
    }
    return unseen;
  });

/**
 * Read before the reactors start: from then on the inbox holds new messages
 * too. A message whose turn did start is not lost, the turn was cut off; that
 * is told and continued on its own.
 */
export const readUndeliveredMessages = Effect.gen(function* () {
  const inbox = yield* inboxService;
  if (inbox === undefined) return NO_UNDELIVERED_MESSAGES;
  const background = new Set<string>(yield* chatsWithBackgroundWork);
  const turns = yield* ProjectionTurnRepository;
  const rows = yield* Effect.filter(yield* inbox.list(), (row) =>
    Effect.gen(function* () {
      const all = yield* turns.listByThreadId({ threadId: row.threadId });
      const started = all.some(
        (turn) =>
          turn.turnId !== null &&
          (turn.turnId === row.turnId || turn.pendingMessageId === row.messageId),
      );
      if (!started && !(yield* goneOnFrom(row, all))) return true;
      yield* inbox.settle(row);
      return false;
    }),
  );
  const unseen = yield* readUnseen(new Set(rows.map((row) => row.messageId)));
  return { rows, handedOver: new Set<number>(), unseen, background } satisfies UndeliveredMessages;
}).pipe(
  Effect.catchCause((cause) =>
    Cause.hasInterruptsOnly(cause)
      ? Effect.failCause(cause)
      : Effect.logWarning("restart: could not read the messages it cut off", {
          cause: Cause.pretty(cause),
        }).pipe(Effect.as(NO_UNDELIVERED_MESSAGES)),
  ),
);

/** The agent never had it: a row with a turn is a turn that was cut off, as any other. */
const neverDelivered = (row: AcceptedTurnStart) => row.turnId === null;

/** What the chat of a cut-off turn needs to go on. */
export const leftOf = (undelivered: UndeliveredMessages, threadId: string) => {
  const rows = undelivered.rows.filter((row) => row.threadId === threadId);
  return {
    messages: rows.some(neverDelivered),
    cutOffTurn: rows.some((row) => !neverDelivered(row)),
  };
};

/** The request itself, as it was accepted. */
const requestOf = (row: AcceptedTurnStart) =>
  Effect.gen(function* () {
    const engine = yield* OrchestrationEngineService;
    const event = yield* engine
      .readEvents(row.sequence - 1, { limit: 1 })
      .pipe(Stream.runHead, Effect.map(Option.getOrNull));
    return event?.sequence === row.sequence && event.type === "thread.turn-start-requested"
      ? event
      : null;
  });

/** Hand the chat's undelivered messages over again, in their order. True if there were any. */
export const deliverAgain = (undelivered: UndeliveredMessages, threadId: string) =>
  Effect.gen(function* () {
    const reactor = yield* ProviderCommandReactor;
    if (reactor.deliverAgain === undefined) return false;
    const inbox = yield* inboxService;
    let handedOver = false;
    for (const row of undelivered.rows) {
      if (row.threadId !== threadId || !neverDelivered(row)) continue;
      const event = yield* requestOf(row);
      if (event === null) continue;
      undelivered.handedOver.add(row.sequence);
      if (inbox !== undefined && (yield* sentAgain(row))) {
        yield* inbox.settle(row);
        continue;
      }
      yield* reactor.deliverAgain(event);
      handedOver = true;
    }
    return handedOver;
  });

const tellInChat = (
  threadId: AcceptedTurnStart["threadId"],
  summary: string,
  texts: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    const engine = yield* OrchestrationEngineService;
    const createdAt = new Date().toISOString();
    yield* engine.dispatch({
      type: "thread.activity.append",
      commandId: CommandId.make(`undelivered-message:${crypto.randomUUID()}`),
      threadId,
      activity: {
        id: EventId.make(crypto.randomUUID()),
        tone: "error",
        kind: MESSAGE_NOT_DELIVERED_ACTIVITY_KIND,
        summary,
        payload: { detail: texts.join("\n\n").slice(0, 2_000) },
        turnId: null,
        createdAt,
      },
      createdAt,
    });
  });

/** Nobody told the agent to go on: the chat says what it may have missed. */
const tellUnseenMessages = <E, R>(
  undelivered: UndeliveredMessages,
  resends: (threadId: AcceptedTurnStart["threadId"]) => Effect.Effect<boolean, E, R>,
) =>
  Effect.forEach(
    undelivered.unseen,
    ([id, messages]) =>
      Effect.gen(function* () {
        const threadId = ThreadId.make(id);
        undelivered.unseen.delete(id);
        if (yield* resends(threadId)) return;
        const query = yield* ProjectionSnapshotQuery;
        const now = Option.getOrNull(yield* query.getThreadDetailById(threadId))?.messages ?? [];
        const last = now.findIndex((message) => message.id === messages.at(-1)?.id);
        const since = now.slice(last + 1).filter((message) => message.role === "user");
        const left = messages.filter((one) => !since.some((other) => isSameMessage(one, other)));
        if (left.length === 0) return;
        yield* tellInChat(
          threadId,
          UNSEEN_MESSAGE_SUMMARY,
          left.map((message) => message.text),
        );
      }).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.logWarning("restart: could not tell what the agent may have missed", {
                threadId: id,
                cause: Cause.pretty(cause),
              }),
        ),
      ),
    { discard: true },
  );

/** Nobody told the agent to go on: the chat says what ended, and the agent hears it with its next message. */
const tellBackgroundEnded = <E, R>(
  undelivered: UndeliveredMessages,
  resends: (threadId: AcceptedTurnStart["threadId"]) => Effect.Effect<boolean, E, R>,
) =>
  Effect.forEach(
    [...undelivered.background],
    (id) =>
      Effect.gen(function* () {
        const threadId = ThreadId.make(id);
        undelivered.background.delete(id);
        backgroundStopped(id);
        if (yield* resends(threadId)) return;
        const engine = yield* OrchestrationEngineService;
        yield* engine.dispatch(
          backgroundStoppedLine(threadId, BACKGROUND_ENDED_WITH_SERVER_SUMMARY),
        );
      }).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.logWarning("restart: could not tell that background work ended", {
                threadId: id,
                cause: Cause.pretty(cause),
              }),
        ),
      ),
    { discard: true },
  );

/**
 * The rest: a message between chats goes to the agent once more; for the others
 * one line per chat that the agent didn't get them. `resends`: a chat whose
 * sender asks again by itself (Telegram, Slack) hears nothing twice.
 */
export const tellUndeliveredMessages = <E, R>(
  undelivered: UndeliveredMessages,
  resends: (threadId: AcceptedTurnStart["threadId"]) => Effect.Effect<boolean, E, R>,
) =>
  Effect.gen(function* () {
    yield* tellUnseenMessages(undelivered, resends);
    yield* tellBackgroundEnded(undelivered, resends);
    const inbox = yield* inboxService;
    const left = undelivered.rows.filter((row) => !undelivered.handedOver.has(row.sequence));
    if (inbox === undefined || left.length === 0) return;
    const reactor = yield* ProviderCommandReactor;
    const query = yield* ProjectionSnapshotQuery;
    for (const threadId of new Set(left.map((row) => row.threadId))) {
      yield* Effect.gen(function* () {
        const resent = yield* resends(threadId);
        const rows: AcceptedTurnStart[] = [];
        let typed = false;
        for (const row of left) {
          if (row.threadId !== threadId) continue;
          if (neverDelivered(row) && (yield* sentAgain(row))) {
            yield* inbox.settle(row);
            continue;
          }
          const event = neverDelivered(row) && !resent ? yield* requestOf(row) : null;
          const betweenChats = isBetweenChats(event?.metadata.origin);
          // Once: it may be what took the server down.
          if (event !== null && betweenChats && row.again === 0 && reactor.deliverAgain) {
            yield* inbox.handedAgain(row);
            undelivered.handedOver.add(row.sequence);
            yield* reactor.deliverAgain(event);
            continue;
          }
          typed ||= neverDelivered(row) && !betweenChats;
          rows.push(row);
        }
        const messageIds = new Set(rows.filter(neverDelivered).map((row) => row.messageId));
        const thread = Option.getOrNull(yield* query.getThreadDetailById(threadId));
        const texts = (thread?.messages ?? [])
          .filter((message) => messageIds.has(message.id))
          .map((message) => message.text);
        if (texts.length > 0 && !resent) {
          yield* tellInChat(
            threadId,
            typed ? UNDELIVERED_MESSAGE_SUMMARY : UNDELIVERED_NEWS_SUMMARY,
            texts,
          );
        }
        yield* Effect.forEach(rows, (row) => inbox.settle(row));
      }).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.logWarning("restart: could not tell about an undelivered message", {
                threadId,
                cause: Cause.pretty(cause),
              }),
        ),
      );
    }
    yield* Effect.logInfo("restart: messages the last server took and did not deliver").pipe(
      Effect.annotateLogs({
        told: undelivered.rows.length - undelivered.handedOver.size,
        handedOver: undelivered.handedOver.size,
      }),
    );
  });
