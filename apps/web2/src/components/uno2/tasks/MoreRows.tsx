/**
 * A long list shows its start and how many more there are, so it doesn't push
 * away what stands under it. One press shows them all.
 *
 * @module components/uno2/tasks/MoreRows
 */
import { useState } from "react";

import { cn } from "../../../lib/utils";
import { TextAction } from "../uno2Layout";

export function MoreRows(props: {
  readonly hidden: number;
  readonly onShow: () => void;
  readonly className?: string;
}) {
  if (props.hidden <= 0) return null;
  return (
    <TextAction
      onClick={props.onShow}
      data-testid="task-rows-more"
      className={cn("self-start py-1.5", props.className)}
    >
      {props.hidden} more
    </TextAction>
  );
}

/** `start`: the rows of a long list that are seen at once. */
export function useFirstRows<T>(rows: readonly T[], start: (rows: readonly T[]) => readonly T[]) {
  const [all, setAll] = useState(false);
  const seen = all ? rows : start(rows);
  return { seen, hidden: rows.length - seen.length, onShow: () => setAll(true) };
}
