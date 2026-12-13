/**
 * When a bot's reply asks to show something on the right (`panel_action`),
 * the panel opens — but only for messages that arrive while the person is in
 * the conversation (BOT_WORKSPACE_CANVAS_SPEC §3). Loading the history, or
 * switching to a bot, never opens anything: the first stream seen for a bot
 * only records how far it goes.
 *
 * @module components/uno2/botPanelAutoOpen
 */
import { useEffect, useEffectEvent, useRef } from "react";

import type { BotMessage, BotPanelAction } from "../../uno2/types";

/** The newest message seen per bot; a bot not in the map has not loaded yet. */
export type LastSeenSeqByBot = Map<string, number>;

function maxSeq(messages: readonly Pick<BotMessage, "seq">[]): number {
  let max = 0;
  for (const message of messages) if (message.seq > max) max = message.seq;
  return max;
}

/** Something the panel can show: a bot doc or an address. */
export function isOpenablePanelAction(
  action: BotPanelAction | undefined,
): action is BotPanelAction & ({ doc_id: string } | { url: string }) {
  return action?.action === "open" && Boolean(action.doc_id || action.url);
}

/**
 * The panel actions of messages newer than the last seen for `botId`, and the
 * new mark. The first call for a bot (its history) returns none.
 */
export function collectNewPanelActions(
  lastSeen: LastSeenSeqByBot,
  botId: string,
  messages: readonly Pick<BotMessage, "seq" | "panel_action">[],
): readonly BotPanelAction[] {
  const newest = maxSeq(messages);
  const previous = lastSeen.get(botId);
  if (previous === undefined) {
    lastSeen.set(botId, newest);
    return [];
  }
  if (newest <= previous) return [];
  lastSeen.set(botId, newest);
  return messages
    .filter((message) => message.seq > previous)
    .toSorted((a, b) => a.seq - b.seq)
    .flatMap((message) =>
      isOpenablePanelAction(message.panel_action) ? [message.panel_action] : [],
    );
}

/**
 * Calls `onAction` for each panel action of a newly arrived message of
 * `botId`. `messages` must be the loaded stream (undefined while loading: a
 * stream not loaded yet is not "empty history").
 */
export function useBotPanelAutoOpen(input: {
  readonly botId: string | null;
  readonly messages: readonly BotMessage[] | undefined;
  readonly onAction: (botId: string, action: BotPanelAction) => void;
}): void {
  const lastSeenRef = useRef<LastSeenSeqByBot>(new Map());
  const onAction = useEffectEvent(input.onAction);
  const { botId, messages } = input;
  useEffect(() => {
    if (!botId || messages === undefined) return;
    for (const action of collectNewPanelActions(lastSeenRef.current, botId, messages)) {
      onAction(botId, action);
    }
  }, [botId, messages]);
}
