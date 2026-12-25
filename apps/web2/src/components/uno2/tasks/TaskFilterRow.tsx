/**
 * One quiet line over a bot's list: which tasks it shows and how many there are.
 *
 * @module components/uno2/tasks/TaskFilterRow
 */
import type { KeyboardEvent } from "react";

import { cn } from "../../../lib/utils";
import { TASK_FILTERS, type TaskFilter } from "./taskFilter";

const LABEL: Readonly<Record<TaskFilter, string>> = { active: "Active", all: "All", done: "Done" };

export function TaskFilterRow(props: {
  readonly filter: TaskFilter;
  readonly counts: Readonly<Record<TaskFilter, number>>;
  readonly onChange: (filter: TaskFilter) => void;
}) {
  /** One stop for Tab, the arrows move between the three. */
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const at = TASK_FILTERS.indexOf(props.filter) + step;
    const next = TASK_FILTERS.at(at % TASK_FILTERS.length)!;
    props.onChange(next);
    event.currentTarget.querySelector<HTMLElement>(`[data-filter="${next}"]`)?.focus();
  };
  return (
    <div
      role="radiogroup"
      aria-label="Which tasks to show"
      data-testid="task-filters"
      onKeyDown={onKeyDown}
      className="mx-auto flex w-full max-w-2xl shrink-0 items-center gap-0.5 px-3 pt-2"
    >
      {TASK_FILTERS.map((id) => {
        const on = props.filter === id;
        const count = props.counts[id];
        return (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on ? 0 : -1}
            data-filter={id}
            data-testid={`task-filter-${id}`}
            onClick={() => props.onChange(id)}
            // ui-primitives-ok: a word of the quiet line over the list
            className={cn(
              "inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-2 text-xs outline-none transition-colors focus-visible:ring-1 focus-visible:ring-ring max-sm:h-8 max-sm:px-2.5",
              on ? "font-medium text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {LABEL[id]}
            {count > 0 ? (
              <span className="font-normal text-muted-foreground tabular-nums">{count}</span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
