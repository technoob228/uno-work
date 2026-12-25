/**
 * What of a bot's chat is on screen. The bot service writes more lines than a
 * person needs: the end of every task, for one. In the chat only the bot and
 * the person speak; tasks live in the right panel, and the one line under the
 * message box says how they are.
 *
 * @module components/uno2/botRows.logic
 */
import { messageDigest } from "../../uno2/botDigest";
import { dedupeChoiceCardText } from "../../uno2/botStreamState";
import { groupKey, type TaskAppGroup } from "../../uno2/taskApp.logic";
import type { TaskEnd } from "../../uno2/taskLine.logic";
import type { BotMessage, BotTask } from "../../uno2/types";
import { isAnswerInWords, isTaskReport } from "./TaskReport";

/** The row of the task list a task is in: a repeated try leads to the newest one. */
export type GroupOf = (taskId: string) => TaskAppGroup | null;

export type BotRowKind =
  /** The person's own words. */
  | "person"
  /** The bot's answer. */
  | "bot"
  /** Something the service adds: small print, or a card without the bot's words. */
  | "note"
  /** One quiet centered line: `Scout was renamed`. */
  | "caption";

export interface BotRow {
  readonly message: BotMessage;
  readonly kind: BotRowKind;
  /** What is read in the row (cards and blocks go below it). */
  readonly words: string;
  /** The bot speaks after the person: its face stands here. */
  readonly startsTurn: boolean;
}

/** The room over a row, by who spoke before it. */
export type RowGap = "none" | "answer" | "more" | "question" | "aside";

export function rowGap(before: BotRowKind | undefined, kind: BotRowKind): RowGap {
  if (!before) return "none";
  if (kind === "caption" || before === "caption") return "aside";
  if (kind === "person") return before === "person" ? "answer" : "question";
  return before === "person" ? "answer" : "more";
}

/** The service's words for a person: without `[Task done] Title:` and the like. */
function noteWords(message: BotMessage, taskById: ReadonlyMap<string, BotTask>): string {
  const words = dedupeChoiceCardText(message.text, message.cards)
    .replace(/^\[Task\s+[a-z_ -]+\]\s*/i, "")
    .trim();
  // Raw mixed-language cancel logs ("отменено Cancelled by user: ... Branch: ...").
  if (/cancelled by user:/i.test(words)) return "Task cancelled";
  const title = (message.task_ids ?? [])
    .map((id) => taskById.get(id)?.title?.trim())
    .find((name) => name && words.startsWith(`${name}:`));
  return title ? words.slice(title.length + 1).trim() : words;
}

/** A button's own value, never meant to be read: `allow_access`. */
const PRESSED = new Map([
  ["allow_access", "Allow"],
  ["deny_access", "Not now"],
]);

/**
 * What the person said. A press can be kept as the value of its button: then
 * it reads as the button did, or in plain words when the card is not here.
 */
function personWords(message: BotMessage, messages: readonly BotMessage[]): string {
  const value = message.text.trim();
  // The service names the card a press was on.
  const cardId = (message as { readonly card_id?: unknown }).card_id;
  const plain = cardId ? PRESSED.get(value) : undefined;
  if (!plain) return message.text;
  const card = messages.flatMap(({ cards }) => cards ?? []).find(({ id }) => id === cardId);
  const options = card?.kind === "choice" ? card.options : [];
  return options.find((option) => option.value === value)?.label.trim() || plain;
}

function rowOf(
  message: BotMessage,
  messages: readonly BotMessage[],
  groupOf: GroupOf,
  taskById: ReadonlyMap<string, BotTask>,
): Omit<BotRow, "startsTurn"> | null {
  if (message.sender === "user") {
    const words = personWords(message, messages);
    return {
      message: words === message.text ? message : { ...message, text: words },
      kind: "person",
      words,
    };
  }
  // The summary of its work is the bot's own words, whoever wrote it down.
  if (message.sender === "bot" || messageDigest(message).length > 0) {
    return { message, kind: "bot", words: dedupeChoiceCardText(message.text, message.cards) };
  }
  const extras = Boolean(message.cards?.length || message.blocks?.length);
  if (isAnswerInWords(message, groupOf)) {
    // The service puts the task's name on top of the answer.
    const words = noteWords(message, taskById).replace(/^\*\*[^*\n]+\*\*\n+(?=\S)/, "");
    return { message, kind: "bot", words };
  }
  // The end of a task: the bot tells of it, and the panel shows what came out.
  if (isTaskReport(message, groupOf)) return null;
  if (!extras && !message.task_ids?.length) {
    return message.text.trim() ? { message, kind: "caption", words: message.text } : null;
  }
  const words = noteWords(message, taskById);
  return words || extras ? { message, kind: "note", words } : null;
}

export function botRows(
  messages: readonly BotMessage[],
  groupOf: GroupOf,
  taskById: ReadonlyMap<string, BotTask>,
): readonly BotRow[] {
  const rows: BotRow[] = [];
  let botSpeaks = false;
  for (const message of messages) {
    const row = rowOf(message, messages, groupOf, taskById);
    if (!row) continue;
    const bots = row.kind === "bot" || row.kind === "note";
    rows.push({ ...row, startsTurn: bots && !botSpeaks });
    botSpeaks = bots;
  }
  return rows;
}

/**
 * Tasks that finished and nobody said a word about it in the chat. A result to
 * look at and a failure are in the list's Now anyway; an answer in words is not,
 * so without this it would be lost.
 */
export function endsWithoutWords(
  messages: readonly BotMessage[],
  groupOf: GroupOf,
  sinceMs: number,
): readonly TaskEnd[] {
  const told = new Set<string>();
  const ends: TaskEnd[] = [];
  for (const message of messages.toReversed()) {
    const atMs = Date.parse(message.created_at);
    if (atMs < sinceMs) break;
    if (message.sender === "user" || !message.task_ids?.length) continue;
    const silent =
      isTaskReport(message, groupOf) &&
      !isAnswerInWords(message, groupOf) &&
      messageDigest(message).length === 0;
    if (!silent && !message.text.trim()) continue;
    for (const id of message.task_ids) {
      const group = groupOf(id);
      if (!group || told.has(groupKey(group))) continue;
      told.add(groupKey(group));
      const over = group.outcome.state === "answered" || group.outcome.state === "no_proof";
      if (silent && over && !group.task.closed_at) ends.push({ group, atMs });
    }
  }
  return ends;
}
