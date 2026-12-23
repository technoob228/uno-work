/**
 * The account's open requests to the person (`GET /api/v1/work/asks`): what
 * chats on every computer wait for. This window already lists the requests of
 * the computers it is connected to (their chats and Inbox); these are the
 * rest, so nothing waits out of sight and nothing is listed twice.
 *
 * Pure: reading the answer, telling the rest from what is listed here.
 */

export interface PersonAsk {
  readonly id: string;
  /** `approval` — Allow / Decline; `question` — answered in its chat only. */
  readonly kind: "approval" | "question";
  readonly title: string;
  readonly detail: string;
  readonly computerName: string;
  readonly threadId: string;
  readonly threadTitle: string;
  /** The chat that handed the work over: the one the person talks to. */
  readonly parentThreadId: string | null;
  /** The chat in Uno Work; null — on a laptop, reachable only from there. */
  readonly openUrl: string | null;
  /** The request's page in the Uno console, where it can be answered. */
  readonly consoleUrl: string | null;
  readonly createdAt: string;
  readonly expiresAt: string | null;
}

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const text = (value: unknown): string => (typeof value === "string" ? value : "");
const textOrNull = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 ? value : null;

function parseAsk(raw: unknown): PersonAsk | null {
  const ask = asRecord(raw);
  const { id, kind } = ask;
  const thread = asRecord(ask["thread"]);
  const threadId = text(thread["id"]);
  const title = text(ask["title"]).trim();
  if ((typeof id !== "string" && typeof id !== "number") || threadId.length === 0) return null;
  if (kind !== "approval" && kind !== "question") return null;
  if (ask["status"] !== "pending" || title.length === 0) return null;
  return {
    id: String(id),
    kind,
    title,
    detail: text(ask["detail"]).trim(),
    computerName: text(asRecord(ask["computer"])["name"]).trim(),
    threadId,
    threadTitle: text(thread["title"]).trim(),
    parentThreadId: textOrNull(asRecord(ask["parent"])["thread_id"]),
    openUrl: textOrNull(ask["open_url"]),
    consoleUrl: textOrNull(ask["console_url"]),
    createdAt: text(ask["created_at"]),
    expiresAt: textOrNull(ask["expires_at"]),
  };
}

/** The waiting requests of an answer; anything malformed is left out. */
export function parsePersonAsks(body: unknown): PersonAsk[] {
  const { asks } = asRecord(body);
  return (Array.isArray(asks) ? asks : []).flatMap((raw) => parseAsk(raw) ?? []);
}

export function askStillWaits(ask: PersonAsk, nowMs: number): boolean {
  const until = ask.expiresAt === null ? Number.NaN : Date.parse(ask.expiresAt);
  return Number.isNaN(until) || until > nowMs;
}

/** What this window shows by itself. Chat ids are unique across computers. */
export interface ShownHere {
  /** Chats of the computers this window is connected to: they speak for themselves. */
  readonly connectedThreadIds: ReadonlySet<string>;
  /** Chats with a waiting row on the screen (also of a computer that just dropped off). */
  readonly waitingThreadIds: ReadonlySet<string>;
}

/** Requests no list of this window shows already. */
export function asksFromElsewhere(
  asks: ReadonlyArray<PersonAsk>,
  here: ShownHere,
  nowMs: number,
): PersonAsk[] {
  return asks.filter(
    (ask) =>
      askStillWaits(ask, nowMs) &&
      !here.connectedThreadIds.has(ask.threadId) &&
      !here.waitingThreadIds.has(ask.threadId),
  );
}

/** What the chats this one started wait for. */
export function asksOfChildren(
  asks: ReadonlyArray<PersonAsk>,
  threadId: string,
  nowMs: number,
): PersonAsk[] {
  return asks.filter(
    (ask) =>
      ask.parentThreadId === threadId && ask.threadId !== threadId && askStillWaits(ask, nowMs),
  );
}

/** "Landing page · Cloud 1" — whose request it is. */
export function askPlace(ask: PersonAsk): string {
  return [ask.threadTitle, ask.computerName].filter((part) => part.length > 0).join(" · ");
}
