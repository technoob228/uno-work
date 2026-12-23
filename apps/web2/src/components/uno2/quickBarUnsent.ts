/**
 * What the quick bar said to a bot and got no answer to.
 *
 * The words go back into the box, but the bot may have them already: only the
 * answer was lost. Enter on the same words sends the very same message again,
 * under the same mark and to the letter, so for the bot it stays one message
 * (its side compares both). Words the person changed are a new message.
 *
 * @module components/uno2/quickBarUnsent
 */
import { randomUUID } from "../../lib/utils";
import { extractSentFiles } from "../../uno2/botMessageFiles";
import type { BotActivePanelContext, RecordBotMessageItem } from "../../uno2/types";

/** One message to a bot, whole: it can be sent again without putting it together anew. */
export interface QuickMessage {
  readonly botId: string;
  /** What goes out, the clip of a spoken phrase included. */
  readonly text: string;
  /** This message's own mark. */
  readonly sentId: string;
  readonly shownText?: string;
  readonly cardId?: string;
  readonly activePanel?: BotActivePanelContext;
  /** false = a task handed to another bot (the pill only says "passed"). */
  readonly mirror: boolean;
}

export interface UnsentQuickTurn {
  /** What was sent from the box, its files included. */
  readonly typed: string;
  /** The bot that was chosen then. */
  readonly botId: string | null;
  readonly cardId?: string;
  /** Only what didn't go out. */
  readonly messages: readonly QuickMessage[];
  /** The exchange for the chosen bot's history: written once the task did go out. */
  readonly history?: readonly RecordBotMessageItem[];
}

let unsent: UnsentQuickTurn | null = null;

export const newQuickMark = () => `quick-${randomUUID()}`;

/** The person's words as they go back into the box: the files wait beside them. */
export const wordsForBox = (typed: string) => extractSentFiles(typed).text;

export function keepUnsentQuickTurn(turn: UnsentQuickTurn): void {
  unsent = turn;
}

/** The same turn again? Then what is left of it. Given out once. */
export function takeUnsentQuickTurn(now: {
  readonly typed: string;
  readonly botId: string | null;
  readonly cardId?: string | undefined;
}): UnsentQuickTurn | null {
  const kept = unsent;
  unsent = null;
  return kept &&
    kept.typed === now.typed &&
    kept.botId === now.botId &&
    kept.cardId === now.cardId
    ? kept
    : null;
}

/** The words in the history carry the tasks they started, so nobody starts them again. */
export function historyWithTasks(
  history: readonly RecordBotMessageItem[],
  taskIds: readonly string[],
): readonly RecordBotMessageItem[] {
  if (taskIds.length === 0) return history;
  return history.map((item) =>
    item.sender === "user"
      ? { ...item, task_ids: [...new Set([...(item.task_ids ?? []), ...taskIds])] }
      : item,
  );
}

/** The box changed: other words in it are a new message, also when the old ones are typed again. */
export function forgetUnsentQuickTurn(box?: string): void {
  if (!unsent) return;
  // A card's answer was never in the box.
  if (box !== undefined && (unsent.cardId || box.trim() === wordsForBox(unsent.typed))) return;
  unsent = null;
}
