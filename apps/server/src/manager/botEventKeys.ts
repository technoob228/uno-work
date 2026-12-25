/**
 * What a bot was told of the chats it leads, by key:
 * `bot:<bot>|<chat>|<turn>|<event>|<request>`. The keys are kept with the push
 * state, so after a restart the daemon still knows which requests the bot
 * shows to the person, and tells it when they are over.
 *
 * @module manager/botEventKeys
 */

export interface OpenBotRequest {
  readonly requestId: string;
  /** "limit": the chat waits for its plan to renew. */
  readonly kind: "approval" | "question" | "limit";
  /** Its own key, once the bot knows that the request is over. */
  readonly resolvedKey: string;
}

/** The next of several questions of one request is another card. */
export const botQuestionKey = (requestId: string, answered: number): string =>
  answered > 0 ? `${requestId}~${answered}` : requestId;

/** How the key of a limit begins: with the time it renews, when that is known. */
export const LIMIT_KEY = "limit ";

const kindOf = (event: string, request: string): OpenBotRequest["kind"] | null => {
  if (event === "approval_required") return "approval";
  if (event === "waiting_user_input") return "question";
  return event === "error" && request.startsWith(LIMIT_KEY) ? "limit" : null;
};

/** Requests of one chat its bot still shows as waiting. */
export function openBotRequests(
  sentKeys: ReadonlySet<string>,
  botId: string,
  threadId: string,
): ReadonlyArray<OpenBotRequest> {
  const prefix = `bot:${botId}|${threadId}|`;
  const open = new Map<string, OpenBotRequest>();
  for (const key of sentKeys) {
    if (!key.startsWith(prefix)) continue;
    const [turn = "", event = "", ...rest] = key.slice(prefix.length).split("|");
    const request = rest.join("|");
    const kind = kindOf(event, request);
    if (kind === null || request === "none") continue;
    const requestId = kind === "limit" ? LIMIT_KEY + turn : request.replace(/~\d+$/, "");
    const resolvedKey = `${prefix}resolved|${requestId}`;
    if (!sentKeys.has(resolvedKey)) open.set(requestId, { requestId, kind, resolvedKey });
  }
  return [...open.values()];
}
