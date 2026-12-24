/**
 * A task inside the conversation. While it runs it is a small link under the
 * bot's words; when it ends, one card says what came out of it, and a click
 * opens the result in the right panel. The executor's own report isn't printed
 * in the conversation: in the chat only the bot speaks.
 *
 * @module components/uno2/TaskReport
 */
import { ListChecksIcon } from "lucide-react";

import { useBotArtifactImageSrc } from "../../uno2/botArtifactImage";
import { plainHumanTaskLine } from "../../uno2/humanTasksApi";
import {
  groupKey,
  groupLabel,
  outcomeTone,
  type TaskAppGroup,
  taskOutcome,
} from "../../uno2/taskApp.logic";
import type { BotMessage } from "../../uno2/types";
import { activeModelOf, taskHeadline } from "../../uno2/workPanel.logic";
import { StatusDot } from "./uno2Layout";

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

export function TaskLinks(props: {
  readonly groups: readonly TaskAppGroup[];
  readonly onOpen: (taskId: string) => void;
}) {
  if (props.groups.length === 0) return null;
  return (
    <div className="mt-3 flex flex-wrap gap-2">
      {props.groups.map((group) => (
        <button
          key={groupKey(group)}
          type="button"
          onClick={() => props.onOpen(group.task.id)}
          data-testid={`task-link-${group.task.id}`}
          // ui-primitives-ok: a small link card under the bot's words
          className="inline-flex max-w-full cursor-pointer items-center gap-2 rounded-lg border border-border px-2.5 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <ListChecksIcon className="size-3.5 shrink-0" />
          <span className="truncate text-foreground/85">{group.title}</span>
          <span className="shrink-0">· {groupLabel(group, Boolean(group.task.closed_at))}</span>
        </button>
      ))}
    </div>
  );
}

function Thumbnail(props: { readonly url: string }) {
  const { src, error } = useBotArtifactImageSrc(props.url);
  if (!src || error) return null;
  return (
    <img
      src={src}
      alt=""
      className="h-16 w-24 shrink-0 rounded-lg border border-border/70 bg-muted object-cover object-top"
    />
  );
}

export function TaskReportCard(props: {
  readonly group: TaskAppGroup;
  readonly onOpen: (taskId: string) => void;
}) {
  const { group } = props;
  const { task, title, outcome } = group;
  const line = taskHeadline(group) ?? plainHumanTaskLine(outcome.text ?? undefined);
  const model = activeModelOf(task);
  return (
    <button
      type="button"
      onClick={() => props.onOpen(task.id)}
      data-testid={`task-report-${task.id}`}
      data-state={outcome.state}
      title="Open in the right panel"
      // ui-primitives-ok: a whole card that opens the task, not a button with its own look
      className="flex w-full min-w-0 cursor-pointer items-start gap-3 rounded-xl border border-border bg-card px-3.5 py-2.5 text-left transition-colors hover:bg-muted/50"
    >
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center justify-between gap-2">
          <span className="truncate text-sm font-medium text-foreground">{title}</span>
          {model ? (
            <span className="shrink-0 rounded-md border border-border/70 bg-muted/40 px-1.5 py-px text-[10.5px] font-medium text-muted-foreground">
              {model}
            </span>
          ) : null}
        </span>
        {line ? (
          <span className="mt-0.5 line-clamp-2 text-[0.8125rem] leading-relaxed break-words text-muted-foreground">
            {line}
          </span>
        ) : null}
        <span className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
          <StatusDot tone={outcomeTone(outcome)} />
          {groupLabel(group, Boolean(task.closed_at))}
        </span>
      </span>
      {outcome.images[0] ? <Thumbnail url={outcome.images[0]} /> : null}
    </button>
  );
}
