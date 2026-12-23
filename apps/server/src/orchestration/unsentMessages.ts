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
  OrchestrationCommandOriginConnectorKind,
  type OrchestrationEvent,
  type ThreadId,
} from "@t3tools/contracts";
import { MESSAGE_NOT_SENT_ACTIVITY_KIND } from "@t3tools/shared/unsentMessage";
import { Cause, Effect, Option, Stream } from "effect";
import type * as SqlClient from "effect/unstable/sql/SqlClient";
import * as SqlClientTag from "effect/unstable/sql/SqlClient";

import { SELF_UPDATE_CONTINUE_COMMAND_PREFIX } from "../selfUpdateTurns.ts";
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
  Effect.asVoid(sql`UPDATE unsent_messages SET state = 'handing' WHERE sequence = ${sequence}`);

/** The agent has the message, or the chat says why not. */
export const forgetUnsent = (sql: Sql, sequence: number) =>
  Effect.asVoid(sql`DELETE FROM unsent_messages WHERE sequence = ${sequence}`);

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
  /** The chats whose agent was in the middle of a turn. */
  readonly working: ReadonlySet<string>;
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
  const working = yield* sql<{ readonly threadId: string }>`
    SELECT thread_id AS "threadId" FROM projection_thread_sessions WHERE active_turn_id IS NOT NULL
  `;
  return {
    messages,
    working: new Set(working.map(({ threadId }) => threadId)),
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

/** The message says so in the chat, and the person can send it again. Once per `id`. */
const markMessage = (mark: {
  readonly id: string;
  readonly threadId: ThreadId;
  readonly messageId: MessageId;
  /** The agent had it, and was restarted before it finished. */
  readonly cutOff: boolean;
}) =>
  Effect.gen(function* () {
    const engine = yield* OrchestrationEngineService;
    const createdAt = new Date().toISOString();
    yield* engine.dispatch({
      type: "thread.activity.append",
      commandId: CommandId.make(mark.id),
      threadId: mark.threadId,
      activity: {
        id: EventId.make(mark.id),
        tone: "error",
        kind: MESSAGE_NOT_SENT_ACTIVITY_KIND,
        summary: mark.cutOff
          ? "Message cut off: the agent restarted"
          : "Message not sent: Uno Work restarted",
        payload: { messageId: mark.messageId, ...(mark.cutOff ? { cutOff: true } : {}) },
        turnId: null,
        createdAt,
      },
      createdAt,
    });
  });

const markNotSent = ({ sequence, threadId, messageId }: UnsentMessage) =>
  markMessage({ id: `not-sent:${sequence}`, threadId, messageId, cutOff: false });

/** What asked for the turn, as it was accepted. */
const requestAt = (sequence: number) =>
  Effect.gen(function* () {
    const engine = yield* OrchestrationEngineService;
    const event = Option.getOrUndefined(yield* Stream.runHead(engine.readEvents(sequence - 1)));
    return event?.type === "thread.turn-start-requested" ? event : undefined;
  });

type TurnRequest = NonNullable<Effect.Success<ReturnType<typeof requestAt>>>;

/**
 * Telegram and Slack watch over their messages themselves, and run a lost one
 * again (connectorReplies.ts). By its command, not by its row there: once it
 * ran again the row is about the new one.
 */
const connectorWatches = ({ commandId }: Pick<OrchestrationEvent, "commandId">) =>
  OrchestrationCommandOriginConnectorKind.literals.some((kind) =>
    commandId?.startsWith(`${kind}:`),
  );

/** Uno Work's own note "go on where you stopped" (selfUpdateTurnsRuntime.ts). */
const isContinuation = ({ commandId }: Pick<OrchestrationEvent, "commandId">) =>
  commandId?.startsWith(SELF_UPDATE_CONTINUE_COMMAND_PREFIX) === true;

/**
 * The person's message that the turn before `sequence` worked on. A turn that
 * went on after a restart was asked for by a note, and the chat says nothing
 * under those; the messages that still wait had no turn yet.
 */
const workedOnBefore = (threadId: ThreadId, sequence: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClientTag.SqlClient;
    const [request] = yield* sql<{ readonly sequence: number }>`
      SELECT sequence FROM orchestration_events
      WHERE aggregate_kind = 'thread'
        AND stream_id = ${threadId}
        AND event_type = 'thread.turn-start-requested'
        AND sequence < ${sequence}
        AND COALESCE(command_id, '') NOT LIKE ${`${SELF_UPDATE_CONTINUE_COMMAND_PREFIX}%`}
        AND json_extract(payload_json, '$.messageId') NOT IN (
          SELECT message_id FROM unsent_messages WHERE thread_id = ${threadId}
        )
      ORDER BY sequence DESC
      LIMIT 1
    `;
    return request === undefined ? undefined : yield* requestAt(request.sequence);
  });

/** The agent was restarted before it finished what `request` asked for: its message says so. */
export const markCutOff = (request: TurnRequest) =>
  Effect.gen(function* () {
    const { threadId } = request.payload;
    const asked = isContinuation(request)
      ? yield* workedOnBefore(threadId, request.sequence)
      : request;
    if (asked === undefined || connectorWatches(asked)) return;
    const { messageId } = asked.payload;
    yield* markMessage({ id: `cut-off:${asked.sequence}`, threadId, messageId, cutOff: true });
  });

/**
 * The turn that ran when the daemon was killed: nobody tells its agent to go
 * on (after a clean stop selfUpdateTurnsRuntime.ts does), and the messages that
 * waited behind it take the chat further, over its "Stopped by a restart".
 */
const markKilledTurn = (left: MessagesLeftUnsent, waiting: UnsentMessage) =>
  Effect.gen(function* () {
    const { threadId } = waiting;
    if (left.messages.find((message) => message.threadId === threadId) !== waiting) return;
    const sql = yield* SqlClientTag.SqlClient;
    const goesOn = yield* sql`
      SELECT 1 FROM orchestration_events
      WHERE aggregate_kind = 'thread'
        AND stream_id = ${threadId}
        AND sequence > ${waiting.sequence}
        AND command_id LIKE ${`${SELF_UPDATE_CONTINUE_COMMAND_PREFIX}%`}
      LIMIT 1
    `;
    if (goesOn.length > 0) return;
    const request = yield* workedOnBefore(threadId, waiting.sequence);
    if (request !== undefined) yield* markCutOff(request);
  });

/** The same request again: the chat gets no second copy of the message. */
const resend = (message: UnsentMessage, request: TurnRequest) =>
  Effect.gen(function* () {
    const engine = yield* OrchestrationEngineService;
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
        const request = yield* requestAt(message.sequence);
        if (thread === undefined || (request !== undefined && connectorWatches(request))) {
          return yield* forget;
        }
        if (
          request !== undefined &&
          thread.archivedAt === null &&
          mayResend(message, Date.now() - left.downSince)
        ) {
          if (left.working.has(message.threadId))
            yield* Effect.ignore(markKilledTurn(left, message));
          const sent = yield* Effect.exit(resend(message, request));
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
