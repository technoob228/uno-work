/**
 * In-memory log of recent `uno-work` tool outcomes per thread so automation
 * runs (`scheduledTurn.ts` / `eventLoop.ts`) do not mark a run `done` when an
 * email or gated action is still waiting for Allow, was declined, or failed.
 *
 * Bounded by count and TTL; a daemon restart clears it.
 *
 * @module unoWork/turnToolOutcomes
 */
export const TURN_TOOL_OUTCOME_TTL_MS = 35 * 60_000;
const MAX_OUTCOMES_PER_THREAD = 50;

export type TurnToolOutcomeKind = "ok" | "waiting_approval" | "denied" | "timeout" | "error";

export interface TurnToolOutcome {
  readonly tool: string;
  readonly title: string;
  readonly kind: TurnToolOutcomeKind;
  readonly detail?: string | undefined;
  readonly atMs: number;
}

export interface UnresolvedTurnToolIssue {
  readonly kind: Exclude<TurnToolOutcomeKind, "ok">;
  readonly reason: string;
}

const byThread = new Map<string, Array<TurnToolOutcome>>();

/** Built-in or connected mail-sending tools whose failure leaves an email unsent. */
export function isMailSendTool(tool: string): boolean {
  return tool === "mail_send" || /(^|_)(gmail|mail|email)_(send|reply)($|_)/.test(tool);
}

export function recordTurnToolOutcome(
  threadId: string,
  outcome: Omit<TurnToolOutcome, "atMs">,
  nowMs = Date.now(),
): void {
  const fresh = (byThread.get(threadId) ?? []).filter(
    (entry) => nowMs - entry.atMs < TURN_TOOL_OUTCOME_TTL_MS,
  );
  fresh.push({ ...outcome, atMs: nowMs });
  if (fresh.length > MAX_OUTCOMES_PER_THREAD) {
    fresh.splice(0, fresh.length - MAX_OUTCOMES_PER_THREAD);
  }
  byThread.set(threadId, fresh);
}

function formatIssueReason(entry: TurnToolOutcome): string {
  switch (entry.kind) {
    case "waiting_approval":
      return `Waiting for Allow: ${entry.title}`;
    case "denied":
      return `Declined: ${entry.title}`;
    case "timeout":
      return `Approval timed out: ${entry.title}`;
    case "error": {
      const detail = entry.detail?.trim();
      return detail ? `${entry.title}: ${detail}` : `${entry.title} failed`;
    }
    case "ok":
      return "";
  }
}

/**
 * Latest unresolved tool issue recorded for `threadId` at or after `sinceMs`.
 * A later `"ok"` for the same tool clears earlier failures/waits of that tool.
 */
export function unresolvedTurnToolIssue(
  threadId: string,
  sinceMs: number,
  nowMs = Date.now(),
): UnresolvedTurnToolIssue | null {
  const entries = byThread.get(threadId);
  if (entries === undefined || entries.length === 0) return null;
  const fresh = entries.filter((entry) => nowMs - entry.atMs < TURN_TOOL_OUTCOME_TTL_MS);
  if (fresh.length === 0) {
    byThread.delete(threadId);
    return null;
  }
  const latestByTool = new Map<string, TurnToolOutcome>();
  for (const entry of fresh) {
    if (entry.atMs < sinceMs) continue;
    latestByTool.set(entry.tool, entry);
  }
  let unresolved: TurnToolOutcome | null = null;
  for (const entry of latestByTool.values()) {
    if (entry.kind !== "ok") {
      unresolved = entry;
    }
  }
  if (unresolved === null || unresolved.kind === "ok") return null;
  return { kind: unresolved.kind, reason: formatIssueReason(unresolved) };
}
