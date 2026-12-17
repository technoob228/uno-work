/**
 * How full a chat's context (the model's working memory) is, read from the
 * counter an agent reports as it works (ACP `usage_update`).
 *
 * Antigravity squeezes a chat on its own at ~513–525k of its 1M window, to
 * 22–47k, mid-turn and without an event of its own: the counter just drops
 * (16 times in 9 chats, 8–17.12.2026). Claude says it (`compact_boundary`,
 * "Context compacted"); here the drop says it. And before that, one quiet
 * line: a big task is better started in a new chat.
 *
 * The server watches the counter (`observeContextFill`); the web shows the
 * line. Numbers live here once.
 */

/** The one setting: past this many tokens a chat gets the "nearly full" line. */
export const CONTEXT_NEARLY_FULL_TOKENS = 400_000;

/** A drop is a compaction only from at least this much… */
const COMPACTION_MIN_BEFORE_TOKENS = 150_000;
/** …to less than this share of it. */
const COMPACTION_MAX_AFTER_SHARE = 0.5;

/** The quiet line in a chat's feed: its memory is nearly full. */
export const CONTEXT_NEARLY_FULL_ACTIVITY_KIND = "context-window.nearly-full";

export const CONTEXT_NEARLY_FULL_LINE =
  "This chat’s memory is nearly full. Start the next big task in a new chat.";

export interface ContextFillState {
  /** The last counter seen in this session. */
  readonly lastUsedTokens: number | undefined;
  /** The "nearly full" line was given since the last compaction. */
  readonly warned: boolean;
}

export const INITIAL_CONTEXT_FILL_STATE: ContextFillState = {
  lastUsedTokens: undefined,
  warned: false,
};

export interface ContextFillObservation {
  readonly state: ContextFillState;
  /** The counter fell the way a compaction makes it fall. */
  readonly compacted?: { readonly beforeTokens: number; readonly afterTokens: number };
  /** The counter just passed {@link CONTEXT_NEARLY_FULL_TOKENS}. */
  readonly nearlyFull?: { readonly usedTokens: number };
}

/**
 * One new counter of the same session. The first one only sets the baseline:
 * a session that starts or loads already big says nothing, so a restart
 * doesn't repeat a line or invent a compaction.
 */
export function observeContextFill(
  state: ContextFillState,
  usedTokens: number,
  nearlyFullTokens: number = CONTEXT_NEARLY_FULL_TOKENS,
): ContextFillObservation {
  if (!Number.isFinite(usedTokens) || usedTokens <= 0) return { state };
  const before = state.lastUsedTokens;
  if (before === undefined) {
    return { state: { lastUsedTokens: usedTokens, warned: usedTokens >= nearlyFullTokens } };
  }
  if (before >= COMPACTION_MIN_BEFORE_TOKENS && usedTokens < before * COMPACTION_MAX_AFTER_SHARE) {
    return {
      state: { lastUsedTokens: usedTokens, warned: usedTokens >= nearlyFullTokens },
      compacted: { beforeTokens: before, afterTokens: usedTokens },
    };
  }
  if (!state.warned && before < nearlyFullTokens && usedTokens >= nearlyFullTokens) {
    return {
      state: { lastUsedTokens: usedTokens, warned: true },
      nearlyFull: { usedTokens },
    };
  }
  return { state: { ...state, lastUsedTokens: usedTokens } };
}

/** "521k → 27k": the numbers of a compaction, for its row in the chat. */
export function formatCompactionTokens(beforeTokens: number, afterTokens: number): string {
  const k = (tokens: number) => `${Math.max(1, Math.round(tokens / 1000))}k`;
  return `${k(beforeTokens)} → ${k(afterTokens)} tokens`;
}

export interface ContextCompactionDetail {
  readonly beforeTokens: number;
  readonly afterTokens: number;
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
