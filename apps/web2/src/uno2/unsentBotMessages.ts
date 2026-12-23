/**
 * Messages to a bot that didn't go out: they stay in the chat as "Not sent"
 * with Send again, also after a look at another bot, a reload of the tab or a
 * restart of the app. When it was the connection, they go out by themselves
 * (`resendUnsentMessages.ts`).
 *
 * @module uno2/unsentBotMessages
 */
import type { OptimisticUserMessage } from "./botStreamState";
import { ownStorage } from "./ownStorage";
import { repeatsPersonal } from "./personalMessage";

export interface UnsentBotMessage extends OptimisticUserMessage {
  readonly notSent: true;
}

type Listener = (message: UnsentBotMessage) => void;
const listeners = new Map<string, Set<Listener>>();
/** Hears that something waits to be sent again (`resendUnsentMessages.ts`). */
const waitingListeners = new Set<() => void>();
/** Still on their way in this tab: written down for a reload, not "Not sent" yet. */
const onTheWay = new Set<string>();

const KEY_PREFIX = "uno2:unsent-messages:";
/** Left by a window that closed; the next one to open takes them. */
const LEFT_KEY = "uno2:unsent-left";

function isUnsent(value: unknown): value is UnsentBotMessage {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Partial<UnsentBotMessage>;
  return (
    typeof entry.id === "string" &&
    typeof entry.text === "string" &&
    typeof entry.created_at === "string" &&
    (entry.baselineMaxSeq === null || typeof entry.baselineMaxSeq === "number") &&
    entry.notSent === true
  );
}

/** The bot's chat on screen hears of a message that failed, whoever sent it. */
export function watchUnsentMessages(botId: string, listener: Listener): () => void {
  const watching = listeners.get(botId) ?? new Set();
  listeners.set(botId, watching.add(listener));
  return () => void watching.delete(listener);
}

/** Tells when a message starts to wait for the connection. */
export function watchWaitingMessages(listener: () => void): () => void {
  waitingListeners.add(listener);
  return () => void waitingListeners.delete(listener);
}

/**
 * It was the road, not the message: the connection, a busy or restarting
 * service. What the service refused in words would be refused again.
 */
export function isWorthResending(error: unknown): boolean {
  if (!(error instanceof Error || error instanceof DOMException)) return false;
  const http = /^HTTP (\d+)/.exec(error.message);
  if (http) return Number(http[1]) >= 500 || http[1] === "408" || http[1] === "429";
  // "Can't reach bot service", "timed out": the client's words over what the network said.
  if (error.cause !== undefined && isWorthResending(error.cause)) return true;
  return (
    error instanceof TypeError ||
    ["FluidBotsConnectingError", "AbortError", "TimeoutError"].includes(error.name) ||
    error.message === "Bot stream ended without a reply."
  );
}

/** Why it didn't go out, when the service said it in words; its codes are no help. */
export function unsentReason(error: unknown): string | undefined {
  const message = error instanceof Error ? error.message : String(error);
  // `HTTP 409: …` from the bot client, `409: …` from the account's.
  const http = /^(?:HTTP )?(\d{3})(?::\s*([\s\S]*))?$/.exec(message);
  if (!http) return message.trim() || undefined;
  if (Number(http[1]) >= 500 || !http[2]) return undefined;
  try {
    const body = JSON.parse(http[2]) as { readonly message?: unknown; readonly error?: unknown };
    const said = [body.message, body.error].find(
      (value): value is string => typeof value === "string" && value.includes(" "),
    );
    return said?.trim();
  } catch {
    // The account's client cuts a long answer short: half a JSON is no words, nor is a web page.
    return /^\s*[[{<]/.test(http[2]) ? undefined : http[2].trim();
  }
}

export function readUnsentMessages(botId: string | null): readonly UnsentBotMessage[] {
  if (!botId) return [];
  return stored(botId).filter((entry) => !onTheWay.has(entry.id));
}

/** Everything that waits for the connection, by bot, in the order it was written. */
export function readWaitingMessages(): readonly {
  readonly botId: string;
  readonly message: UnsentBotMessage;
}[] {
  return botsWithUnsent().flatMap((botId) =>
    readUnsentMessages(botId).flatMap((message) => (message.retry ? [{ botId, message }] : [])),
  );
}

function botsWithUnsent(): readonly string[] {
  try {
    const storage = ownStorage("sessionStorage");
    if (!storage) return [];
    return Array.from({ length: storage.length }, (_, index) => storage.key(index) ?? "")
      .filter((key) => key.startsWith(KEY_PREFIX))
      .map((key) => key.slice(KEY_PREFIX.length));
  } catch {
    return [];
  }
}

function write(botId: string, messages: readonly UnsentBotMessage[]) {
  try {
    if (messages.length === 0) ownStorage("sessionStorage")?.removeItem(KEY_PREFIX + botId);
    else ownStorage("sessionStorage")?.setItem(KEY_PREFIX + botId, JSON.stringify(messages));
  } catch {
    // Private mode or a full disk: kept on screen only.
  }
}

function parse(raw: string | null | undefined): readonly UnsentBotMessage[] {
  try {
    const value: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(value) ? value.filter(isUnsent) : [];
  } catch {
    return [];
  }
}

function stored(botId: string): readonly UnsentBotMessage[] {
  try {
    return parse(ownStorage("sessionStorage")?.getItem(KEY_PREFIX + botId));
  } catch {
    return [];
  }
}

function put(botId: string, message: UnsentBotMessage) {
  write(botId, [...stored(botId).filter((entry) => entry.id !== message.id), message]);
}

/** True when the bot's chat is on screen and shows it. */
export function keepUnsentMessage(botId: string, message: UnsentBotMessage): boolean {
  onTheWay.delete(message.id);
  const { leftAt: _leftAt, ...kept } = message;
  put(botId, kept);
  const watching = listeners.get(botId);
  for (const listener of watching ?? []) listener(kept);
  if (message.retry) for (const listener of waitingListeners) listener();
  return (watching?.size ?? 0) > 0;
}

/**
 * Written down until the bot has it: a reload or a closed window must not lose
 * the words. `retry` only when the text is whole (its files are saved).
 */
export function keepWhileSending(botId: string, message: OptimisticUserMessage): void {
  onTheWay.add(message.id);
  put(botId, { ...message, notSent: true, leftAt: Date.now() });
}

export function dropUnsentMessage(botId: string, id: string): void {
  onTheWay.delete(id);
  const before = stored(botId);
  const after = before.filter((entry) => entry.id !== id);
  if (after.length !== before.length) write(botId, after);
}

function readLeft(): Record<string, readonly UnsentBotMessage[]> {
  try {
    const left = JSON.parse(ownStorage()?.getItem(LEFT_KEY) ?? "{}") as object;
    return Object.fromEntries(
      Object.entries(left).map(([botId, messages]) => [botId, parse(JSON.stringify(messages))]),
    );
  } catch {
    return {};
  }
}

/**
 * The window closes (or the app restarts to update): what waits is left for the
 * next one, next to what another window closing with it has just left.
 */
export function leaveUnsentMessages(): void {
  const left = readLeft();
  const mine = botsWithUnsent()
    .map(
      (botId) =>
        [botId, stored(botId).filter((message) => !repeatsPersonal(message.text))] as const,
    )
    .filter(([, messages]) => messages.length > 0);
  if (mine.length === 0) return;
  for (const [botId, messages] of mine) {
    const ids = new Set(messages.map((message) => message.id));
    left[botId] = [...(left[botId] ?? []).filter((entry) => !ids.has(entry.id)), ...messages];
  }
  try {
    ownStorage()?.setItem(LEFT_KEY, JSON.stringify(left));
  } catch {
    // Private mode or a full disk: this window's own memory of them is what there is.
  }
}

/** What closed windows left: from now on this window's. */
export function takeLeftUnsentMessages(): void {
  const left = readLeft();
  try {
    ownStorage()?.removeItem(LEFT_KEY);
  } catch {
    // Not writable: nothing was left there either.
  }
  for (const [botId, messages] of Object.entries(left)) {
    const known = new Set(stored(botId).map((entry) => entry.id));
    for (const message of messages) {
      if (!known.has(message.id)) put(botId, message);
    }
  }
}
