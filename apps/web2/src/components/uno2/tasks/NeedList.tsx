/**
 * Everything the bots can't go on without: one row for one thing to do. The same
 * in a bot's Tasks, on Home and on a task's card. Many of them show their start;
 * an answered one makes room for the next.
 *
 * @module components/uno2/tasks/NeedList
 */
import { cn } from "../../../lib/utils";
import type { TaskLocation } from "../../../uno2/botReviewPanelStore";
import type { TaskAppGroup } from "../../../uno2/taskApp.logic";
import { firstOf, type NeedRow } from "../../../uno2/taskBoard.logic";
import { MoreRows, useFirstRows } from "./MoreRows";
import { NeedBlock } from "./NeedBlock";
import { draftKey, useTasksTabStore } from "./tasksTabStore";

/** Over the list of work only the first of them: the work itself must stay in sight. */
const SEEN_IN_LIST = 2;
/** A card is about its own questions. */
const SEEN_IN_CARD = 4;

export function NeedList(props: {
  readonly rows: readonly NeedRow[];
  readonly place: "list" | "card";
  /** On a card: the one that the box at its bottom answers. */
  readonly answeredBelow?: NeedRow | undefined;
  /** Several bots around: whose it is. */
  readonly showBot?: boolean;
  /** Whether a team origin link can open Talks in this panel. */
  readonly canOpenTalks?: boolean;
  /** Defer a non-urgent need to Later without deleting it. */
  readonly onSkip?: ((group: TaskAppGroup) => void) | undefined;
  readonly onOpenTask: (task: TaskLocation) => void;
}) {
  const inCard = props.place === "card";
  const drafts = useTasksTabStore((state) => state.drafts);
  const { seen, ...more } = useFirstRows(props.rows, (rows) => {
    const first = inCard ? firstOf(rows, SEEN_IN_CARD) : rows.slice(0, SEEN_IN_LIST);
    // One the person is answering stays, whatever comes before it meanwhile.
    return first.length === rows.length
      ? rows
      : rows.filter(
          (row) =>
            first.includes(row) || draftKey.task(row.bot.id, row.tasks[0]!.task.id) in drafts,
        );
  });
  if (props.rows.length === 0) return null;
  return (
    <div className="flex min-w-0 flex-col" data-testid={inCard ? "task-needs" : "need-list"}>
      <ul
        className={cn(
          "overflow-hidden rounded-xl border [&>*+*]:border-t",
          inCard
            ? "border-warning/40 bg-warning/5 [&>*+*]:border-warning/25"
            : "border-border bg-card [&>*+*]:border-border/70",
        )}
      >
        {seen.map((row, index) => (
          <li key={row.key} className="min-w-0">
            <NeedBlock
              row={row}
              place={props.place}
              answeredBelow={row === props.answeredBelow}
              showBot={props.showBot ?? false}
              isFirstPrimary={index === 0}
              canOpenTalks={props.canOpenTalks ?? false}
              onSkip={props.onSkip}
              onOpenTask={(taskId) => props.onOpenTask({ botId: row.bot.id, taskId })}
            />
          </li>
        ))}
      </ul>
      <MoreRows {...more} className="ms-3.5" />
    </div>
  );
}
