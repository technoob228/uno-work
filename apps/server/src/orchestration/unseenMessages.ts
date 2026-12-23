import type { OrchestrationMessage } from "@t3tools/contracts";

import type { ProjectionTurn } from "../persistence/Services/ProjectionTurns.ts";

/**
 * What came to a chat while the turn `turnId` ran and the agent may not have
 * read. An answer that begins after a message may still be one the agent was
 * at when it came; the second one is not.
 *
 * Claude and Codex keep a message that joins a running turn in memory until
 * their next step, so it goes with their process: with a restart of the server
 * (undeliveredMessages.ts), or when the agent dies (TurnAutoRetry.ts).
 */
export const maybeUnseen = (
  messages: ReadonlyArray<OrchestrationMessage>,
  turns: ReadonlyArray<ProjectionTurn>,
  turnId: string,
): ReadonlyArray<OrchestrationMessage> => {
  const asked = turns.find((turn) => turn.turnId === turnId)?.pendingMessageId ?? null;
  const from = messages.findIndex((message) =>
    asked === null ? message.turnId === turnId : message.id === asked,
  );
  if (from < 0) return [];
  // Without a turn yet it is the last request only: the message joined this one.
  const ofTurns = new Set(
    turns.flatMap((turn) => (turn.turnId === null ? [] : [turn.pendingMessageId])),
  );
  const unseen: OrchestrationMessage[] = [];
  let answers = 0;
  for (const message of messages.slice(from + 1).toReversed()) {
    if (message.role === "assistant") answers += 1;
    if (answers > 1) break;
    if (message.role === "user" && !ofTurns.has(message.id)) unseen.unshift(message);
  }
  return unseen;
};
