/**
 * Messages to a bot that didn't go out: they stay in the chat as "Not sent"
 * with Send again, also after a look at another bot or a reload of the tab.
 *
 * @module uno2/unsentBotMessages
 */
import type { OptimisticUserMessage } from "./botStreamState";

export interface UnsentBotMessage extends OptimisticUserMessage {
  readonly notSent: true;
}

type Listener = (message: UnsentBotMessage) => void;
const listeners = new Map<string, Set<Listener>>();
/** Still on their way in this tab: written down for a reload, not "Not sent" yet. */
const onTheWay = new Set<string>();

const KEY_PREFIX = "uno2:unsent-messages:";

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

/** Why it didn't go out, when the service said it in words; its codes are no help. */
export function unsentReason(error: unknown): string | undefined {
  const message = error instanceof Error ? error.message : String(error);
  const http = /^HTTP (\d+)(?::\s*([\s\S]*))?$/.exec(message);
  if (!http) return message.trim() || undefined;
  if (Number(http[1]) >= 500 || !http[2]) return undefined;
  try {
    const body = JSON.parse(http[2]) as { readonly message?: unknown; readonly error?: unknown };
    const said = [body.message, body.error].find(
      (value): value is string => typeof value === "string" && value.includes(" "),
    );
    return said?.trim();
  } catch {
    return http[2].trim();
  }
}

export function readUnsentMessages(botId: string | null): readonly UnsentBotMessage[] {
  if (!botId) return [];
  return stored(botId).filter((entry) => !onTheWay.has(entry.id));
}

function write(botId: string, messages: readonly UnsentBotMessage[]) {
  try {
    if (messages.length === 0) globalThis.sessionStorage?.removeItem(KEY_PREFIX + botId);
    else globalThis.sessionStorage?.setItem(KEY_PREFIX + botId, JSON.stringify(messages));
  } catch {
    // Private mode or a full disk: kept on screen only.
  }
}

function stored(botId: string): readonly UnsentBotMessage[] {
  try {
    const raw: unknown = JSON.parse(globalThis.sessionStorage?.getItem(KEY_PREFIX + botId) ?? "[]");
    return Array.isArray(raw) ? raw.filter(isUnsent) : [];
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
  put(botId, message);
  const watching = listeners.get(botId);
  for (const listener of watching ?? []) listener(message);
  return (watching?.size ?? 0) > 0;
}

/** Its files are being saved: a reload of the tab must not lose the words. */
export function keepWhileSaving(botId: string, message: OptimisticUserMessage): void {
  onTheWay.add(message.id);
  put(botId, { ...message, notSent: true });
}

export function dropUnsentMessage(botId: string, id: string): void {
  onTheWay.delete(id);
  const before = stored(botId);
  const after = before.filter((entry) => entry.id !== id);
  if (after.length !== before.length) write(botId, after);
}
