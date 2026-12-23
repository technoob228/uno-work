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
import { parseUnoWorkNote } from "@t3tools/shared/secretRequestCopy";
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
  /** Last event written by the previous daemon: distinguishes new startup continuations from old ones. */
  readonly lastSequence: number;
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
  const [last] = yield* sql<{ readonly sequence: number; readonly at: string }>`
    SELECT sequence, occurred_at AS at FROM orchestration_events ORDER BY sequence DESC LIMIT 1
  `;
  const working = yield* sql<{ readonly threadId: string }>`
    SELECT thread_id AS "threadId" FROM projection_thread_sessions WHERE active_turn_id IS NOT NULL
  `;
  return {
    messages,
    working: new Set(working.map(({ threadId }) => threadId)),
    downSince: last === undefined ? 0 : Date.parse(last.at),
    lastSequence: last === undefined ? 0 : last.sequence,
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

const CONTINUATION_NOTE_KINDS = new Set(["update-restart", "auto-retry", "plan-resume"]);

interface AskedTurn extends Pick<OrchestrationEvent, "commandId" | "sequence"> {
  readonly messageId: MessageId;
  readonly text?: string | null;
}

const noteOf = ({ text }: Pick<AskedTurn, "text">) =>
  text == null ? null : parseUnoWorkNote(text);

/** Uno Work's own note that continues a previous turn (restart, auto-retry, plan limit, account switch). */
const isContinuation = (turn: Pick<AskedTurn, "commandId" | "text">) =>
  turn.commandId?.startsWith(SELF_UPDATE_CONTINUE_COMMAND_PREFIX) === true ||
  CONTINUATION_NOTE_KINDS.has(noteOf(turn)?.kind ?? "");

/** Any other Uno Work note: rendered without a "Not sent" line and not continuing a prior message. */
const isNonContinuationNote = (turn: Pick<AskedTurn, "text">) => {
  const note = noteOf(turn);
  return note !== null && !CONTINUATION_NOTE_KINDS.has(note.kind);
};

/**
 * The person's message that a cut-off turn worked on: the newest of `asked`
 * (newest first) that no longer waits. A turn that went on by a continuation
 * note is about the app's message before it, for the UI shows no mark under
 * notes and a connector runs its own again itself.
 */
export const workedOn = (asked: ReadonlyArray<AskedTurn>, waiting: ReadonlySet<string>) => {
  const had = asked.filter(({ messageId }) => !waiting.has(messageId));
  const last = had[0];
  if (last === undefined) return undefined;
  if (isContinuation(last)) {
    const target = had.find((turn) => !isContinuation(turn) && !connectorWatches(turn));
    return target === undefined || isNonContinuationNote(target) ? undefined : target;
  }
  return connectorWatches(last) || isNonContinuationNote(last) ? undefined : last;
};

const messageText = (sql: Sql, messageId: MessageId) =>
  sql<{ readonly text: string }>`
    SELECT text FROM projection_thread_messages WHERE message_id = ${messageId} LIMIT 1
  `.pipe(Effect.map(([row]) => row?.text ?? null));

/** The turn that was asked for last, up to `upTo`, was cut off: its message says so. */
const markWorkedOn = (threadId: ThreadId, upTo: number, waiting: ReadonlySet<string>) =>
  Effect.gen(function* () {
    const sql = yield* SqlClientTag.SqlClient;
    // Exclude requests that were resent or marked not-sent later: those never ran before `upTo`.
    const asked = yield* sql<AskedTurn>`
      SELECT
        e.sequence,
        e.command_id AS "commandId",
        json_extract(e.payload_json, '$.messageId') AS "messageId",
        m.text
      FROM orchestration_events AS e
      LEFT JOIN projection_thread_messages AS m
        ON m.message_id = json_extract(e.payload_json, '$.messageId')
      WHERE e.aggregate_kind = 'thread'
        AND e.stream_id = ${threadId}
        AND e.event_type = 'thread.turn-start-requested'
        AND e.sequence <= ${upTo}
        AND NOT EXISTS (
          SELECT 1 FROM orchestration_events AS later
          WHERE later.aggregate_kind = 'thread'
            AND later.stream_id = ${threadId}
            AND later.sequence > e.sequence
            AND later.command_id IN ('resend:' || e.sequence, 'not-sent:' || e.sequence)
        )
      ORDER BY e.sequence DESC
      LIMIT 100
    `;
    const cut = workedOn(asked, waiting);
    if (cut === undefined) return;
    const { messageId } = cut;
    yield* markMessage({ id: `cut-off:${cut.sequence}`, threadId, messageId, cutOff: true });
  });

/** The agent was restarted before it finished what `request` asked for. */
export const markCutOff = ({ sequence, payload: { threadId } }: TurnRequest) =>
  Effect.gen(function* () {
    const sql = yield* SqlClientTag.SqlClient;
    const waiting = yield* sql<{ readonly messageId: string }>`
      SELECT message_id AS "messageId" FROM unsent_messages
      WHERE thread_id = ${threadId} AND sequence <> ${sequence}
    `;
    const ids = new Set(waiting.map(({ messageId }) => messageId));
    yield* markWorkedOn(threadId, sequence, ids);
  });

/**
 * The turn that ran when the daemon was killed: nobody tells its agent to go
 * on (after a clean stop selfUpdateTurnsRuntime.ts does), and the messages that
 * waited behind it take the chat further, over its "Stopped by a restart".
 */
const markKilledTurn = (left: MessagesLeftUnsent, { threadId }: UnsentMessage) =>
  Effect.gen(function* () {
    if (!left.working.has(threadId)) return;
    const sql = yield* SqlClientTag.SqlClient;
    // Only a continuation dispatched during this startup counts as going on.
    const goesOn = yield* sql`
      SELECT 1 FROM orchestration_events
      WHERE aggregate_kind = 'thread'
        AND stream_id = ${threadId}
        AND sequence > ${left.lastSequence}
        AND command_id LIKE ${`${SELF_UPDATE_CONTINUE_COMMAND_PREFIX}%`}
      LIMIT 1
    `;
    if (goesOn.length > 0) return;
    const ids = new Set<string>(left.messages.map(({ messageId }) => messageId));
    yield* markWorkedOn(threadId, left.lastSequence, ids);
  }).pipe(Effect.ignore);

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
        if (thread === undefined) return yield* forget;
        if (request !== undefined && connectorWatches(request)) {
          yield* markKilledTurn(left, message);
          return yield* forget;
        }
        if (
          request !== undefined &&
          thread.archivedAt === null &&
          mayResend(message, Date.now() - left.downSince)
        ) {
          yield* markKilledTurn(left, message);
          const sent = yield* Effect.exit(resend(message, request));
          if (sent._tag === "Success") return;
          if (Cause.hasInterruptsOnly(sent.cause)) return yield* Effect.failCause(sent.cause);
        }
        // Notes never render a "Not sent" line; a lost continuation marks the person's message cut off.
        const text = yield* messageText(sql, message.messageId);
        const turn = { commandId: request?.commandId ?? null, text };
        if (isContinuation(turn)) {
          if (message.stopped === 0 && thread.archivedAt === null) {
            const others = new Set<string>(
              left.messages
                .filter((other) => other.messageId !== message.messageId)
                .map(({ messageId }) => messageId),
            );
            yield* markWorkedOn(message.threadId, message.sequence, others).pipe(Effect.ignore);
          }
          return yield* forget;
        }
        if (isNonContinuationNote(turn)) {
          return yield* forget;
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
