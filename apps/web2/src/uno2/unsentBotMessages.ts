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

export function readUnsentMessages(botId: string | null): readonly UnsentBotMessage[] {
  if (!botId) return [];
  try {
    const raw: unknown = JSON.parse(
      globalThis.sessionStorage?.getItem(KEY_PREFIX + botId) ?? "[]",
    );
    return Array.isArray(raw) ? raw.filter(isUnsent) : [];
  } catch {
    return [];
  }
}

function write(botId: string, messages: readonly UnsentBotMessage[]) {
  try {
    if (messages.length === 0) globalThis.sessionStorage?.removeItem(KEY_PREFIX + botId);
    else globalThis.sessionStorage?.setItem(KEY_PREFIX + botId, JSON.stringify(messages));
  } catch {
    // Private mode or a full disk: kept on screen only.
  }
}

export function keepUnsentMessage(botId: string, message: UnsentBotMessage): void {
  write(botId, [...readUnsentMessages(botId).filter((entry) => entry.id !== message.id), message]);
}

export function dropUnsentMessage(botId: string, id: string): void {
  const before = readUnsentMessages(botId);
  const after = before.filter((entry) => entry.id !== id);
  if (after.length !== before.length) write(botId, after);
}
