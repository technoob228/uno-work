/**
 * The first tab of a bot's panel. It has no cross: with nothing else open the
 * panel shows Tasks, and closing a tab leads back to it.
 *
 * @module components/uno2/tasks/TasksTabButton
 */
import { ListChecksIcon } from "lucide-react";

import { cn } from "../../../lib/utils";
import { needCount } from "../../../uno2/taskApp.logic";
import { tasksOfBot, useTaskApp } from "../useTaskApp";

export function TasksTabButton(props: {
  readonly botId: string;
  readonly active: boolean;
  readonly onPress: () => void;
}) {
  const needs = needCount(tasksOfBot(useTaskApp(true, props.botId), props.botId).sections.now);
  const what = `${needs} ${needs === 1 ? "thing needs" : "things need"} you`;
  return (
    <button
      type="button"
      role="tab"
      aria-selected={props.active}
      aria-label={needs > 0 ? `Tasks, ${what}` : "Tasks"}
      title={needs > 0 ? what : undefined}
      onClick={props.onPress}
      data-testid="panel-tasks-tab"
      // ui-primitives-ok: a tab of the panel's own strip
      className={cn(
        "ms-2 inline-flex h-6 shrink-0 cursor-default items-center gap-1.5 rounded-md px-2 text-xs outline-none select-none focus-visible:ring-1 focus-visible:ring-ring",
        props.active
          ? "bg-accent font-medium text-accent-foreground"
          : "text-muted-foreground hover:bg-accent/50",
      )}
    >
      <ListChecksIcon className="size-3.5" />
      Tasks
      {needs > 0 ? (
        <span
          className="-me-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-warning/20 px-1 text-2xs font-medium text-foreground tabular-nums"
          data-testid="panel-tasks-count"
        >
          {needs}
        </span>
      ) : null}
    </button>
  );
}
