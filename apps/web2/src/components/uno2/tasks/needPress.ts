/**
 * One press that lets everything with the same need go on: the same as pressing
 * the bot's card in the chat. The press shows at once everywhere the need is
 * drawn, until the need is gone.
 *
 * @module components/uno2/tasks/needPress
 */
import { create } from "zustand";

import { PERSONAL_REPLY } from "../../../uno2/personalMessage";
import { useBotMutations } from "../../../uno2/useUno2Data";
import { ACCESS_CARD } from "../accessCard.logic";
import { CREATE_BOT_CARD } from "../preparedBot.logic";
import { attempt } from "../useTaskApp";

/** The need is still there after this long: the buttons come back. */
export const TAKEN_BACK_MS = 20_000;

/** By `bot need`: the value that was pressed. */
const usePressed = create<{ readonly by: Readonly<Record<string, string>> }>(() => ({ by: {} }));

function setPressed(key: string, value: string | null): void {
  usePressed.setState(({ by }) => {
    const { [key]: _before, ...rest } = by;
    return { by: value === null ? rest : { ...rest, [key]: value } };
  });
}

export interface NeedPress {
  /** What was pressed; null: nothing yet. */
  readonly pressed: string | null;
  readonly press: (value: string) => void;
}

export function useNeedPress(botId: string, needId: string, cardId: string): NeedPress {
  const { sendMessage } = useBotMutations();
  const key = `${botId} ${needId}`;
  const pressed = usePressed((state) => state.by[key] ?? null);
  const press = (value: string) => {
    if (usePressed.getState().by[key] !== undefined) return;
    setPressed(key, value);
    void attempt("Couldn't send it", () =>
      sendMessage.mutateAsync({
        botId,
        input: {
          text: value,
          card_id: cardId,
          ui_can: [CREATE_BOT_CARD, ACCESS_CARD, PERSONAL_REPLY],
        },
      }),
    ).then((sent) => {
      if (sent) setTimeout(() => setPressed(key, null), TAKEN_BACK_MS);
      else setPressed(key, null);
    });
  };
  return { pressed, press };
}
