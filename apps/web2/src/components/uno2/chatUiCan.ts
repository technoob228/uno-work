/**
 * What the chat of a bot can draw, told with every message (`ui_can`): a bot
 * service sends a card or a drawing only to an app that knows it, and says the
 * same in words to the others. The service reads the first ten.
 *
 * @module components/uno2/chatUiCan
 */
import { SKETCH } from "../../uno2/botSketches";
import { CHOICE_PREVIEW } from "../../uno2/choicePreviews";
import { PAGE_WORDS } from "../../uno2/pageWords";
import { PERSONAL_REPLY } from "../../uno2/personalMessage";
import { ACCESS_CARD } from "./accessCard.logic";
import { CREATE_BOT_CARD } from "./preparedBot.logic";

export const CHAT_UI_CAN: readonly string[] = [
  CREATE_BOT_CARD,
  ACCESS_CARD,
  PERSONAL_REPLY,
  CHOICE_PREVIEW,
  SKETCH,
  PAGE_WORDS,
];
