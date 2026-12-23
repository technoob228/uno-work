/**
 * The messages an agent has not got yet, on disk: a restart must not lose one.
 *
 * A message waits for its agent in memory: behind the turn before it, for the
 * agent's start, for the project folder. The chat shows it as sent, so when the
 * daemon went down it was gone without a word. Each has a row here:
 *
 * - `waiting` from the moment it is accepted (the same transaction), for as
 *   long as Uno Work holds it. After a restart it is sent, once;
 * - `handing` from right before it goes to the agent until the chat shows the
 *   turn (the same transaction) or the agent took it. Found after a restart,
 *   nobody can tell whether the agent has it: the message is marked "Not sent"
 *   and the person decides;
 * - no row: the agent has it, or the chat says why not.
 */
import {
  CommandId,
  EventId,
  type MessageId,
  type OrchestrationEvent,
  type ThreadId,
} from "@t3tools/contracts";
import { MESSAGE_NOT_SENT_ACTIVITY_KIND } from "@t3tools/shared/unsentMessage";
import { Cause, Effect, Option, Stream } from "effect";
import type * as SqlClient from "effect/unstable/sql/SqlClient";
import * as SqlClientTag from "effect/unstable/sql/SqlClient";

import { ManagerConnectorPendingReplyRepository } from "../persistence/Services/ManagerConnectorPendingReplies.ts";
import { OrchestrationEngineService } from "./Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "./Services/ProjectionSnapshotQuery.ts";

type Sql = SqlClient.SqlClient;

/** Down for longer than this, nobody expects the message to go by itself. */
export const RESEND_MAX_DOWN_MS = 30 * 60_000;
/** Restarts in a row: the message may be what brings Uno Work down. */
export const RESEND_MAX_ATTEMPTS = 3;

/** Keeps the rows in step with an event, in the transaction that saves it. */
export const trackUnsentMessages = (
  sql: Sql,
  event: OrchestrationEvent,
  activeTurnBefore: string | null,
) => {
  switch (event.type) {
    case "thread.turn-start-requested":
      return sql`
        INSERT INTO unsent_messages (message_id, thread_id, sequence, state, resends)
        VALUES (${event.payload.messageId}, ${event.payload.threadId}, ${event.sequence}, 'waiting', 0)
        ON CONFLICT (message_id) DO UPDATE SET
          thread_id = excluded.thread_id,
          sequence = excluded.sequence,
          state = excluded.state,
          resends = unsent_messages.resends + 1
      `;
    case "thread.session-set": {
      const { activeTurnId } = event.payload.session;
      return activeTurnId === null || activeTurnId === activeTurnBefore
        ? Effect.void
        : sql`
            DELETE FROM unsent_messages
            WHERE thread_id = ${event.payload.threadId} AND state = 'handing'
          `;
    }
    case "thread.deleted":
      return sql`DELETE FROM unsent_messages WHERE thread_id = ${event.payload.threadId}`;
    default:
      return Effect.void;
  }
};

/** The next step gives the message to the agent. `sequence`: of its `thread.turn-start-requested`. */
export const markHanding = (sql: Sql, sequence: number) =>
  sql`UPDATE unsent_messages SET state = 'handing' WHERE sequence = ${sequence}`;

/** The agent has the message, or the chat says why not. */
export const forgetUnsent = (sql: Sql, sequence: number) =>
  sql`DELETE FROM unsent_messages WHERE sequence = ${sequence}`;

export interface UnsentMessage {
  readonly messageId: MessageId;
  readonly threadId: ThreadId;
  readonly sequence: number;
  readonly state: "waiting" | "handing";
  readonly resends: number;
  /** The person pressed Stop after it: whether it was meant too, nobody can tell. */
  readonly stopped: 0 | 1;
}

export interface MessagesLeftUnsent {
  readonly messages: ReadonlyArray<UnsentMessage>;
  /** When the last daemon was last seen working. */
  readonly downSince: number;
}

export const chatsLeftWaiting = (left: MessagesLeftUnsent): ReadonlySet<string> =>
  new Set(left.messages.map((message) => message.threadId));

/** What the last daemon left. Read before this one accepts anything new. */
export const readMessagesLeftUnsent = Effect.gen(function* () {
  const sql = yield* SqlClientTag.SqlClient;
  const messages = yield* sql<UnsentMessage>`
    SELECT
      message_id AS "messageId",
      thread_id AS "threadId",
      sequence,
      state,
      resends,
      EXISTS (
        SELECT 1 FROM orchestration_events AS later
        WHERE later.aggregate_kind = 'thread'
          AND later.stream_id = unsent_messages.thread_id
          AND later.sequence > unsent_messages.sequence
          AND later.event_type IN ('thread.turn-interrupt-requested', 'thread.session-stop-requested')
      ) AS stopped
    FROM unsent_messages
    ORDER BY sequence
  `;
  const [last] = yield* sql<{ readonly at: string }>`
    SELECT occurred_at AS at FROM orchestration_events ORDER BY sequence DESC LIMIT 1
  `;
  return {
    messages,
    downSince: last === undefined ? 0 : Date.parse(last.at),
  } satisfies MessagesLeftUnsent;
});

/** Sure that the agent never got it, and that the person still expects it to go. */
export const mayResend = (
  message: Pick<UnsentMessage, "state" | "resends" | "stopped">,
  downForMs: number,
) =>
  message.state === "waiting" &&
  message.stopped === 0 &&
  message.resends < RESEND_MAX_ATTEMPTS &&
  downForMs <= RESEND_MAX_DOWN_MS;

const markNotSent = (message: UnsentMessage) =>
  Effect.gen(function* () {
    const engine = yield* OrchestrationEngineService;
    const createdAt = new Date().toISOString();
    const id = `not-sent:${message.sequence}`;
    yield* engine.dispatch({
      type: "thread.activity.append",
      commandId: CommandId.make(id),
      threadId: message.threadId,
      activity: {
        id: EventId.make(id),
        tone: "error",
        kind: MESSAGE_NOT_SENT_ACTIVITY_KIND,
        summary: "Message not sent: Uno Work restarted",
        payload: { messageId: message.messageId },
        turnId: null,
        createdAt,
      },
      createdAt,
    });
  });

/** The same request again: the chat gets no second copy of the message. */
const resend = (message: UnsentMessage) =>
  Effect.gen(function* () {
    const engine = yield* OrchestrationEngineService;
    const request = Option.getOrUndefined(
      yield* Stream.runHead(engine.readEvents(message.sequence - 1)),
    );
    if (request?.type !== "thread.turn-start-requested") return yield* markNotSent(message);
    const { modelSelection, titleSeed, sourceProposedPlan, runtimeMode, interactionMode } =
      request.payload;
    yield* engine.dispatch(
      {
        type: "thread.turn.start",
        // Once per request, even if this daemon dies right after.
        commandId: CommandId.make(`resend:${message.sequence}`),
        threadId: message.threadId,
        message: { messageId: message.messageId, role: "user", text: "", attachments: [] },
        resend: true,
        ...(modelSelection === undefined ? {} : { modelSelection }),
        ...(titleSeed === undefined ? {} : { titleSeed }),
        ...(sourceProposedPlan === undefined ? {} : { sourceProposedPlan }),
        runtimeMode,
        interactionMode,
        createdAt: new Date().toISOString(),
      },
      request.metadata.origin === undefined ? undefined : { origin: request.metadata.origin },
    );
  });

/** Telegram and Slack run a message of theirs again by themselves (connectorReplies.ts). */
const connectorResends = (message: UnsentMessage) =>
  Effect.gen(function* () {
    const repository = yield* ManagerConnectorPendingReplyRepository;
    const rows = yield* repository.listByThread({ threadId: message.threadId, limit: 50 });
    return rows.some(
      (row) =>
        row.userMessageId === message.messageId &&
        (row.status === "queued" || row.status === "waiting"),
    );
  });

/**
 * At daemon start, after the chats that were cut off got their note to go on
 * (selfUpdateTurnsRuntime.ts): the messages the last daemon still held, in
 * their order.
 */
export const sendMessagesLeftUnsent = (left: MessagesLeftUnsent) =>
  Effect.forEach(
    left.messages,
    (message) =>
      Effect.gen(function* () {
        const sql = yield* SqlClientTag.SqlClient;
        const query = yield* ProjectionSnapshotQuery;
        const forget = forgetUnsent(sql, message.sequence);
        // Gone with its chat meanwhile.
        const kept = yield* sql`
          SELECT 1 FROM unsent_messages WHERE sequence = ${message.sequence}
        `;
        if (kept.length === 0) return;
        const thread = Option.getOrUndefined(yield* query.getThreadShellById(message.threadId));
        if (thread === undefined || (yield* connectorResends(message))) return yield* forget;
        if (thread.archivedAt === null && mayResend(message, Date.now() - left.downSince)) {
          const sent = yield* Effect.exit(resend(message));
          if (sent._tag === "Success") return;
          if (Cause.hasInterruptsOnly(sent.cause)) return yield* Effect.failCause(sent.cause);
        }
        yield* markNotSent(message);
        yield* forget;
      }).pipe(
        // The row stays: the next start tries again.
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.logWarning("restart: a message the agent didn't get is still not sent", {
                threadId: message.threadId,
                cause: Cause.pretty(cause),
              }),
        ),
      ),
    { discard: true },
  );
