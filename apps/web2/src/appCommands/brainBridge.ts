/**
 * How the instant layer hands words to the bot's brain: through the open
 * chat of that bot when there is one (the reply shows there as usual), or
 * straight to the bot's stream otherwise.
 *
 * A note says what the app already did ("created and opened this doc"), in
 * the same `active_panel` the bot reads with every message, so it does not
 * do it a second time.
 *
 * @module appCommands/brainBridge
 */
import { getSharedFluidBotsClient } from "../uno2/fluidBotsClient";
import { PERSONAL_REPLY, repeatsPersonal } from "../uno2/personalMessage";
import type { BotActivePanelContext } from "../uno2/types";

export interface BrainMessage {
  readonly text: string;
  /** What is on screen, with the "already done" note. */
  readonly activePanel?: BotActivePanelContext | null;
}

type BrainSender = (message: BrainMessage) => Promise<boolean>;

const senders = new Map<string, BrainSender[]>();

/** The bot's open chat sends for it (optimistic line, live reply). */
export function registerBrainSender(botId: string, sender: BrainSender): () => void {
  const list = senders.get(botId) ?? [];
  list.push(sender);
  senders.set(botId, list);
  return () => {
    const current = senders.get(botId)?.filter((entry) => entry !== sender) ?? [];
    if (current.length === 0) senders.delete(botId);
    else senders.set(botId, current);
  };
}

export async function sendToBrain(botId: string, message: BrainMessage): Promise<boolean> {
  const sender = senders.get(botId)?.at(-1);
  if (sender) return sender(message);
  try {
    await getSharedFluidBotsClient().sendMessage(botId, {
      text: message.text,
      surface: "chat",
      ...(repeatsPersonal(message.text)
        ? { personal: true as const, ui_can: [PERSONAL_REPLY] }
        : {}),
      ...(message.activePanel ? { active_panel: message.activePanel } : {}),
    });
    return true;
  } catch {
    return false;
  }
}

/** The "already done" line the brain reads before the person's words. */
export function alreadyDoneNote(summaries: readonly string[]): string {
  return `Already done in the app just now (do not repeat it): ${summaries.join("; ")}.`;
}
