/**
 * A message typed on Home, on its way to the bot's chat.
 *
 * Home used to wait for the bot's whole reply before it opened the chat: the
 * text sat in the box for the length of a turn, and a second Enter sent it
 * again. Now Home leaves the message here and opens the chat at once; the chat
 * sends it as its own (the person's line, the live reply, the draft back if it
 * fails).
 *
 * @module uno2/homeMessageHandoff
 */
import type { OutgoingBotMessage } from "./outgoingBotMessage";

const waiting = new Map<string, OutgoingBotMessage[]>();

export function handOffHomeMessage(botId: string, message: OutgoingBotMessage): void {
  waiting.set(botId, [...(waiting.get(botId) ?? []), message]);
}

/** The messages left for this bot's chat; each is handed out once. */
export function takeHomeMessages(botId: string): readonly OutgoingBotMessage[] {
  const messages = waiting.get(botId) ?? [];
  waiting.delete(botId);
  return messages;
}
