/**
 * Some needs are met only by their card in the chat (a sign-in, the person's own
 * computer): this brings the chat to that card.
 *
 * @module components/uno2/tasks/showCard
 */
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect } from "react";

import type { BotMessage, BotStreamResponse } from "../../../uno2/types";
import { uno2QueryKeys } from "../../../uno2/useUno2Data";
import { useOptionalPreviewPane } from "../../preview/PreviewPaneContext";
import { toastManager } from "../../ui/toast";
import { botScope } from "./taskTabs";

/** The last message that carries this card: shown again, it moves down the chat. */
export function messageWithCard(
  messages: readonly Pick<BotMessage, "id" | "cards">[],
  cardId: string,
): string | null {
  return (
    messages.findLast(({ cards }) =>
      cards?.some(
        (card) => card.id === cardId || (card.kind === "choice" && card.question_id === cardId),
      ),
    )?.id ?? null
  );
}

function pointAt(row: HTMLElement): void {
  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  row.scrollIntoView({ block: "center", behavior: still ? "auto" : "smooth" });
  row.animate(
    [
      { backgroundColor: "color-mix(in srgb, var(--primary) 12%, transparent)" },
      { backgroundColor: "transparent" },
    ],
    { duration: 1_800, delay: still ? 0 : 250, easing: "ease-out" },
  );
}

const nextFrame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));

/** Asked for where the bot's chat isn't open (Home): shown once the chat is there. */
let asked: { readonly botId: string; readonly cardId: string } | null = null;

type ShowCard = (botId: string, cardId: string) => Promise<void>;

/** Brings the open chat of this bot to the card. */
function useShowHere(): ShowCard {
  const pane = useOptionalPreviewPane();
  const cache = useQueryClient();
  return useCallback(
    async (botId, cardId) => {
      const stream = cache.getQueryData<BotStreamResponse>(uno2QueryKeys.botStream(botId));
      const messageId = messageWithCard(stream?.messages ?? [], cardId);
      // The chat is under the panel on a phone, and folded in full screen.
      if (pane?.panelIsSheet) pane.setOpen(false);
      else if (pane?.previewLayoutMode === "focus") pane.setPreviewLayoutMode("sidebar");
      await nextFrame();
      await nextFrame();
      const row = messageId
        ? document.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(messageId)}"]`)
        : null;
      if (row) return pointAt(row);
      toastManager.add({
        type: "info",
        title: "This card isn't in the chat any more",
        description: "Ask the bot to show it again.",
      });
    },
    [cache, pane],
  );
}

export function useShowCard(): ShowCard {
  const pane = useOptionalPreviewPane();
  const navigate = useNavigate();
  const showHere = useShowHere();
  return async (botId, cardId) => {
    if (pane === null || pane.currentChatThreadId === botScope(botId).threadId) {
      return showHere(botId, cardId);
    }
    asked = { botId, cardId };
    await navigate({ to: "/bots/$botId", params: { botId } });
  };
}

/** In a bot's window: the card asked for on the way here. `ready`: its messages are on screen. */
export function useAskedCard(botId: string | null, ready: boolean): void {
  const showHere = useShowHere();
  useEffect(() => {
    if (!ready || asked === null || asked.botId !== botId) return;
    const { cardId } = asked;
    asked = null;
    void showHere(botId, cardId);
  }, [botId, ready, showHere]);
}
