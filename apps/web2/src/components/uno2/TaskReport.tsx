/**
 * Which messages of the engine are about the end of a task. The chat leaves them
 * out (`botRows`): the bot tells of its work in one summary, the line under the
 * message box counts what is new, and the right panel has every task with its
 * results. Only an answer in words is read in the chat whole.
 *
 * @module components/uno2/TaskReport
 */
import { type TaskAppGroup, taskOutcome } from "../../uno2/taskApp.logic";
import type { BotMessage } from "../../uno2/types";

/** The row this task is in: a repeated try leads to the newest one. */
type GroupOf = (taskId: string) => TaskAppGroup | null;

/** The try this message is about, not the newest one of the row. */
const tryOf = (group: TaskAppGroup | null, id: string) =>
  group ? [group.task, ...group.attempts].find((task) => task.id === id) : undefined;

/**
 * The person asked, and this message is the answer itself: words, nothing to open. It is read
 * in the chat whole. A task whose words the bot tells comes with no text.
 */
export function isAnswerInWords(
  message: Pick<BotMessage, "sender" | "task_ids" | "text">,
  groupOf: GroupOf,
): boolean {
  const ids = message.task_ids ?? [];
  return (
    message.sender === "system" &&
    message.text.trim() !== "" &&
    ids.length > 0 &&
    ids.every((id) => {
      const own = tryOf(groupOf(id), id);
      return own !== undefined && taskOutcome(own).state === "answered";
    })
  );
}

/**
 * The end of a task, told by the engine and not by the bot: the chat doesn't show it. A
 * scheduled run (its words are what the person asked to read), a parallel job
 * and anything with buttons or blocks of its own stay as they were.
 */
export function isTaskReport(
  message: Pick<BotMessage, "sender" | "task_ids" | "cards" | "blocks">,
  groupOf: GroupOf,
): boolean {
  if (message.sender !== "system" || message.cards?.length || message.blocks?.length) return false;
  const ids = message.task_ids ?? [];
  return (
    ids.length > 0 &&
    ids.every((id) => {
      const group = groupOf(id);
      if (!group || group.parts.length > 0 || group.task.schedule_id) return false;
      const own = tryOf(group, id);
      return own !== undefined && ["done", "failed", "cancelled"].includes(own.status);
    })
  );
}
