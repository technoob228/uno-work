/**
 * A task inside the conversation: one quiet line, while it runs and when it
 * ends. A press opens its card in the right panel, where the result, the files
 * and the report are. The executor's own report isn't printed in the
 * conversation: in the chat only the bot speaks.
 *
 * @module components/uno2/TaskReport
 */
import { ChevronRightIcon } from "lucide-react";

import { groupKey, groupLabel, type TaskAppGroup, taskOutcome } from "../../uno2/taskApp.logic";
import { rowLine, workMark } from "../../uno2/taskBoard.logic";
import type { BotMessage } from "../../uno2/types";
import { WorkDot } from "./tasks/ModelMark";

export interface ChatTasks {
  /** The row this task is in: a repeated try leads to the newest one. */
  readonly groupOf: (taskId: string) => TaskAppGroup | null;
  /** The last message about each row, by `groupKey`: the only one that shows it. */
  readonly lastMessageOf: ReadonlyMap<string, string>;
  readonly onOpen: (taskId: string) => void;
}

/** The rows this message shows: each of them once, and only in the last message about it. */
export function messageTasks(
  message: Pick<BotMessage, "id" | "task_ids">,
  tasks: Pick<ChatTasks, "groupOf" | "lastMessageOf">,
): readonly TaskAppGroup[] {
  const rows = new Map<string, TaskAppGroup>();
  for (const id of message.task_ids ?? []) {
    const group = tasks.groupOf(id);
    if (group && tasks.lastMessageOf.get(groupKey(group)) === message.id) {
      rows.set(groupKey(group), group);
    }
  }
  return [...rows.values()];
}

/** The try this message is about, not the newest one of the row. */
const tryOf = (group: TaskAppGroup | null, id: string) =>
  group ? [group.task, ...group.attempts].find((task) => task.id === id) : undefined;

/**
 * The person asked, and this message is the answer itself: words, nothing to open. It is read
 * in the chat whole. A task whose words the bot tells comes with no text, and stays a card.
 */
export function isAnswerInWords(
  message: Pick<BotMessage, "sender" | "task_ids" | "text">,
  groupOf: ChatTasks["groupOf"],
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
 * The end of a task, told by the engine and not by the bot: shown as cards. A
 * scheduled run (its words are what the person asked to read), a parallel job
 * and anything with buttons or blocks of its own stay as they were.
 */
export function isTaskReport(
  message: Pick<BotMessage, "sender" | "task_ids" | "cards" | "blocks">,
  groupOf: ChatTasks["groupOf"],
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

/** What a line of the chat says besides the name: the outcome, or how it stands. */
function lineWords(group: TaskAppGroup): string {
  const { state } = group.outcome;
  // What it is doing changes all the time: the panel shows that, the chat stays still.
  const over = state !== "working" && state !== "waiting";
  return (over ? rowLine(group) : null) ?? groupLabel(group, Boolean(group.task.closed_at));
}

/**
 * One quiet line about a task: its name and what came of it. The work itself is
 * on the right: a press opens its card there.
 */
function TaskLine(props: {
  readonly group: TaskAppGroup;
  readonly testId: string;
  readonly onOpen: (taskId: string) => void;
}) {
  const { group } = props;
  const { task, title, outcome } = group;
  return (
    <button
      type="button"
      onClick={() => props.onOpen(task.id)}
      data-testid={props.testId}
      data-state={outcome.state}
      title="Open the task on the right"
      // ui-primitives-ok: a line of the chat that opens the task, not a button with its own look
      className="group -mx-1.5 flex max-w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-left text-xs text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
    >
      <WorkDot mark={workMark(group)} />
      <span className="max-w-[60%] shrink-0 truncate text-foreground/80 group-hover:text-foreground">
        {title}
      </span>
      <span className="min-w-0 truncate">{lineWords(group)}</span>
      <ChevronRightIcon className="size-3 shrink-0 opacity-60" />
    </button>
  );
}

/** Under the bot's words: the tasks it took on. */
export function TaskLinks(props: {
  readonly groups: readonly TaskAppGroup[];
  readonly onOpen: (taskId: string) => void;
}) {
  if (props.groups.length === 0) return null;
  return (
    <div className="mt-2 flex min-w-0 flex-col items-start">
      {props.groups.map((group) => (
        <TaskLine
          key={groupKey(group)}
          group={group}
          testId={`task-link-${group.task.id}`}
          onOpen={props.onOpen}
        />
      ))}
    </div>
  );
}

/** The end of a task in the chat: the same line, never a card in the person's way. */
export function TaskReportCard(props: {
  readonly group: TaskAppGroup;
  readonly onOpen: (taskId: string) => void;
}) {
  return (
    <TaskLine
      group={props.group}
      testId={`task-report-${props.group.task.id}`}
      onOpen={props.onOpen}
    />
  );
}
