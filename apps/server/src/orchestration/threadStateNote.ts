/**
 * The chat's line for a provider's `thread.state.changed`: a compaction
 * ("Context compacted", with the numbers when an agent's counter showed it —
 * Antigravity has no event of its own) and the "nearly full" line
 * (`@t3tools/shared/contextFill`). Null: nothing for the chat.
 */
import type { ThreadStateChangedPayload } from "@t3tools/contracts";
import {
  CONTEXT_NEARLY_FULL_ACTIVITY_KIND,
  CONTEXT_NEARLY_FULL_LINE,
  formatCompactionTokens,
  readContextCompactionDetail,
} from "@t3tools/shared/contextFill";

export interface ThreadStateNote {
  readonly kind: string;
  readonly summary: string;
  readonly payload: Record<string, unknown>;
}

export function threadStateNote(payload: ThreadStateChangedPayload): ThreadStateNote | null {
  const detail = payload.detail !== undefined ? { detail: payload.detail } : {};
  if (payload.state === "context-nearly-full") {
    return {
      kind: CONTEXT_NEARLY_FULL_ACTIVITY_KIND,
      summary: CONTEXT_NEARLY_FULL_LINE,
      payload: detail,
    };
  }
  if (payload.state !== "compacted") return null;
  const fromCounter = readContextCompactionDetail(payload.detail);
  return {
    kind: "context-compaction",
    summary: "Context compacted",
    payload: {
      state: payload.state,
      ...(fromCounter === null
        ? detail
        : {
            detail: formatCompactionTokens(fromCounter.beforeTokens, fromCounter.afterTokens),
            ...fromCounter,
          }),
    },
  };
}
