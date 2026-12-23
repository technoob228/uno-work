/**
 * What the status of a chat's session says about the turns it no longer runs.
 *
 * A turn used to close only with its last text or its checkpoint: one that was
 * stopped, or ended without a word, stayed "running" in the read models for
 * good — a chat that waits for it, the assistant's list and the update gate all
 * took the chat for busy. The server's projections and the web store share
 * this rule, or the two would disagree about the same chat.
 *
 * @module turnSettlement
 */
import type {
  OrchestrationLatestTurn,
  OrchestrationSessionStatus,
  TurnId,
} from "@t3tools/contracts";

interface SessionStep {
  readonly status: OrchestrationSessionStatus;
  readonly activeTurnId: TurnId | null;
}

export interface TurnSettlement {
  /** What a turn still marked "running" came to. */
  readonly state: "completed" | "interrupted" | "error";
  /** The one that does run. */
  readonly except: TurnId | null;
}

/** Null: the session says nothing about older turns (one is being started or retried). */
export function settleTurnsAfterSession(session: SessionStep): TurnSettlement | null {
  const except = session.activeTurnId;
  switch (session.status) {
    case "starting":
      return null;
    case "running":
      return except === null ? null : { state: "interrupted", except };
    case "ready":
    case "idle":
      return { state: "completed", except };
    case "error":
      return { state: "error", except };
    case "stopped":
    case "interrupted":
      return { state: "interrupted", except: null };
  }
}

/** The same rule for a chat's latest turn, the one its read models carry. */
export function settleLatestTurn<Turn extends OrchestrationLatestTurn>(
  turn: Turn | null,
  session: SessionStep & { readonly updatedAt: string },
): Turn | null {
  if (turn === null || turn.state !== "running") return turn;
  const settled = settleTurnsAfterSession(session);
  if (settled === null || settled.except === turn.turnId) return turn;
  return { ...turn, state: settled.state, completedAt: turn.completedAt ?? session.updatedAt };
}
