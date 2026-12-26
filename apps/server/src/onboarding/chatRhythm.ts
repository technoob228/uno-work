/**
 * How a chat works over days, not in its last step: one that comes back to its
 * work every few hours, or that a schedule writes to, looks finished between
 * two steps and is not; one that fell at its first step never became work.
 *
 * Read for the whole computer at once, for the list of the entry
 * (handoverInventory.ts) and for the line in the sidebar (`/rhythm`).
 *
 * @module onboarding/chatRhythm
 */
import { type Automation, automationExecutorOf } from "@t3tools/contracts";
import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

const HOUR_MS = 60 * 60_000;
/** So many steps in so many different hours of three days, the last one not long ago. */
export const PASSES = { withinMs: 72 * HOUR_MS, turns: 10, hours: 5, lastMs: 48 * HOUR_MS };
/** One that began today has had fewer hours to come back in: it counts while it is warm. */
export const YOUNG = { hours: 3, lastMs: 6 * HOUR_MS };
/** No more steps than this: nothing has come of it. */
const BARELY_TURNS = 2;
/** What the person began themselves and left at that is still theirs for a day. */
const BARELY_THEIRS_MS = 24 * HOUR_MS;

export interface ChatRhythm {
  /** It works in passes: between two of them it is not finished. */
  readonly passes?: true;
  /**
   * A step or two and no more: begun by the person and left for a day, or by
   * a schedule or another chat. What it means is up to the app (chatLife.ts).
   */
  readonly barely?: "theirs" | "others";
}

interface RhythmRow {
  readonly threadId: string;
  readonly turns: number;
  readonly lately: number;
  readonly hours: number;
  readonly lastAt: string;
}

export function rhythmOf(
  row: Pick<RhythmRow, "turns" | "lately" | "hours" | "lastAt">,
  chat: {
    /** An enabled schedule writes into it. */
    readonly scheduled: boolean;
    /** The person began it or wrote there. */
    readonly theirs: boolean;
  },
  nowMs: number,
): ChatRhythm {
  const quietMs = nowMs - (Date.parse(row.lastAt) || 0);
  const passes =
    chat.scheduled ||
    (row.lately >= PASSES.turns &&
      [PASSES, YOUNG].some(({ hours, lastMs }) => row.hours >= hours && quietMs <= lastMs));
  if (passes) return { passes: true };
  if (row.turns > BARELY_TURNS || (chat.theirs && quietMs <= BARELY_THEIRS_MS)) return {};
  return { barely: chat.theirs ? "theirs" : "others" };
}

/** By chat; a chat without steps is not here. */
export const readChatRhythms = (
  automations: ReadonlyArray<Automation>,
  nowMs: number,
): Effect.Effect<ReadonlyMap<string, ChatRhythm>, never, SqlClient.SqlClient> =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const since = new Date(nowMs - PASSES.withinMs).toISOString();
    const rows = (yield* sql<RhythmRow>`
      SELECT
        thread_id AS "threadId",
        COUNT(*) AS "turns",
        SUM(CASE WHEN requested_at >= ${since} THEN 1 ELSE 0 END) AS "lately",
        COUNT(DISTINCT CASE WHEN requested_at >= ${since} THEN substr(requested_at, 1, 13) END)
          AS "hours",
        MAX(requested_at) AS "lastAt"
      FROM projection_turns
      GROUP BY thread_id
    `).map((row) => ({
      ...row,
      turns: Number(row.turns),
      lately: Number(row.lately),
      hours: Number(row.hours),
    }));
    // A schedule's own message counts as the person's, so who began the chat is asked too.
    const short = JSON.stringify(
      rows.flatMap((row) => (row.turns <= BARELY_TURNS ? [row.threadId] : [])),
    );
    const begunByOthers = yield* sql<{ readonly threadId: string }>`
      SELECT threads.thread_id AS "threadId"
      FROM projection_threads threads
      WHERE threads.thread_id IN (SELECT value FROM json_each(${short}))
        AND threads.deleted_at IS NULL
        AND threads.archived_at IS NULL
        AND (
          threads.latest_person_message_at IS NULL
          OR EXISTS (
            SELECT 1 FROM orchestration_events events
            WHERE events.aggregate_kind = 'thread'
              AND events.stream_id = threads.thread_id
              AND events.event_type = 'thread.created'
              AND json_extract(events.metadata_json, '$.origin.component') = 'automations'
          )
        )
    `;
    const others = new Set(begunByOthers.map((row) => row.threadId));
    const scheduled = new Set(
      automations.flatMap((automation) => {
        if (!automation.enabled) return [];
        const executor = automationExecutorOf(automation);
        return executor.kind === "chat" ? [String(executor.threadId)] : [];
      }),
    );
    return new Map(
      rows.map((row) => [
        row.threadId,
        rhythmOf(
          row,
          { scheduled: scheduled.has(row.threadId), theirs: !others.has(row.threadId) },
          nowMs,
        ),
      ]),
    );
  }).pipe(
    // Not known: every chat goes by its last step, as before.
    Effect.catchCause(() => Effect.succeed(new Map<string, ChatRhythm>())),
  );
