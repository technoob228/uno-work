/**
 * How full a chat's context (the model's working memory) is, read from the
 * counter an agent reports as it works (ACP `usage_update`). Sensors for the
 * daemon, not words for the person.
 *
 * Antigravity squeezes a chat on its own at ~513–525k of its 1M window, to
 * 22–47k, mid-turn and without an event of its own: the counter just drops
 * (16 times in 9 chats, 8–17.12.2026), and the chat goes on from a thin
 * summary. Work does two things about it:
 *
 *   - before a turn, a chat past {@link freshSessionTokens} goes on in a fresh
 *     session that gets the task's state, the person's rules and their last
 *     words (`orchestration/freshSession.ts`) — before quality drops, not
 *     after;
 *   - a drop mid-turn reads as a compaction (`observeContextFill`): the next
 *     turn hands the rules and the task's state back.
 */

/**
 * Past this many tokens a chat goes on in a fresh session at its next turn.
 * Chosen by the room left before agy's own compaction (513–525k), not as a
 * round number: one Neon turn adds 60k at the median, 300k at the 90th
 * percentile (190k for runs of 100+ actions; 197 turns on the Mac,
 * 13–17.12.2026). From 200k, 9 turns of 10 end before agy squeezes the chat;
 * the task notes cover the rest. Re-reads also double by 300k (7.5 % of reads
 * repeated under 100k, 27 % at 300–400k).
 */
export const CONTEXT_FRESH_SESSION_TOKENS = 200_000;
/** Overrides {@link CONTEXT_FRESH_SESSION_TOKENS} (a live test sets it low). */
export const CONTEXT_FRESH_SESSION_TOKENS_ENV = "UNO_WORK_CONTEXT_FRESH_SESSION_TOKENS";

export function freshSessionTokens(env: Readonly<Record<string, string | undefined>>): number {
  const raw = Number(env[CONTEXT_FRESH_SESSION_TOKENS_ENV]?.trim());
  return Number.isInteger(raw) && raw > 0 ? raw : CONTEXT_FRESH_SESSION_TOKENS;
}

/** A drop is a compaction only from at least this much… */
const COMPACTION_MIN_BEFORE_TOKENS = 150_000;
/** …to less than this share of it. */
const COMPACTION_MAX_AFTER_SHARE = 0.5;

export interface ContextFillState {
  /** The last counter seen in this session. */
  readonly lastUsedTokens: number | undefined;
}

export const INITIAL_CONTEXT_FILL_STATE: ContextFillState = { lastUsedTokens: undefined };

export interface ContextCompactionDetail {
  readonly beforeTokens: number;
  readonly afterTokens: number;
}

export interface ContextFillObservation {
  readonly state: ContextFillState;
  /** The counter fell the way a compaction makes it fall. */
  readonly compacted?: ContextCompactionDetail;
}

/**
 * One new counter of the same session. The first one only sets the baseline:
 * a session that starts or loads already big is no drop.
 */
export function observeContextFill(
  state: ContextFillState,
  usedTokens: number,
): ContextFillObservation {
  if (!Number.isFinite(usedTokens) || usedTokens <= 0) return { state };
  const before = state.lastUsedTokens;
  const next = { lastUsedTokens: usedTokens };
  if (
    before !== undefined &&
    before >= COMPACTION_MIN_BEFORE_TOKENS &&
    usedTokens < before * COMPACTION_MAX_AFTER_SHARE
  ) {
    return { state: next, compacted: { beforeTokens: before, afterTokens: usedTokens } };
  }
  return { state: next };
}

/** The before/after of a compaction an agent's counter showed, if `detail` is one. */
export function readContextCompactionDetail(detail: unknown): ContextCompactionDetail | null {
  if (typeof detail !== "object" || detail === null) return null;
  const record = detail as Record<string, unknown>;
  const before = record["beforeTokens"];
  const after = record["afterTokens"];
  return typeof before === "number" && typeof after === "number"
    ? { beforeTokens: before, afterTokens: after }
    : null;
}

/** Hidden activity: the chat went on in a fresh session (`orchestration/contextCarry.ts`). */
export const FRESH_SESSION_ACTIVITY_KIND = "context.fresh-session";
/** Hidden activity: after a compaction the notes and the person's words went back. */
export const CONTEXT_RESTORED_ACTIVITY_KIND = "context.restored";

/** The daemon's own sensors: never a line in the chat. */
export const isContextCarryActivityKind = (kind: string): boolean =>
  kind === FRESH_SESSION_ACTIVITY_KIND || kind === CONTEXT_RESTORED_ACTIVITY_KIND;
