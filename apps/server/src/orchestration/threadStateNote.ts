/**
 * The chat's line for a provider's `thread.state.changed`: a compaction,
 * "Context compacted" as Claude's. An agent without an event of its own
 * (Antigravity: its counter fell) leaves its before/after in the payload for
 * the daemon's sensors (`contextCarry.ts`), not in the line.
 */
import type { ThreadStateChangedPayload } from "@t3tools/contracts";
import { readContextCompactionDetail } from "@t3tools/shared/contextFill";

export interface ThreadStateNote {
  readonly kind: string;
  readonly summary: string;
  readonly payload: Record<string, unknown>;
}

export function threadStateNote(payload: ThreadStateChangedPayload): ThreadStateNote | null {
  if (payload.state !== "compacted") return null;
  const fromCounter = readContextCompactionDetail(payload.detail);
  return {
    kind: "context-compaction",
    summary: "Context compacted",
    payload: {
      state: payload.state,
      ...(fromCounter !== null
        ? fromCounter
        : payload.detail !== undefined
          ? { detail: payload.detail }
          : {}),
    },
  };
}
