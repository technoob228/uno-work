/** What to do with the marked files: the line under the list while something is marked. */
import type { FilesEntry } from "@t3tools/contracts";
import { CircleCheckIcon, DownloadIcon, FolderInputIcon, Trash2Icon, XIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "../ui/button";

export interface MarkedAction {
  readonly id: "move" | "download" | "delete";
  readonly label: string;
  readonly icon: ReactNode;
  readonly run: () => void;
  readonly destructive?: boolean;
}

/** "Select" in the menu of one file: the way in without a keyboard. */
export const selectAction = (run: () => void) => ({
  id: "select",
  label: "Select",
  icon: <CircleCheckIcon />,
  run,
});

export function markedActions(
  entries: readonly FilesEntry[],
  run: Readonly<Record<MarkedAction["id"], () => void>>,
): readonly MarkedAction[] {
  return [
    { id: "move", label: "Move to…", icon: <FolderInputIcon />, run: run.move },
    // A folder can't be downloaded: then only the others are offered.
    ...(entries.some((entry) => entry.kind === "directory")
      ? []
      : [
          {
            id: "download" as const,
            label: "Download",
            icon: <DownloadIcon />,
            run: run.download,
          },
        ]),
    { id: "delete", label: "Delete…", icon: <Trash2Icon />, run: run.delete, destructive: true },
  ];
}

export function MarkedItemsBar(props: {
  readonly count: number;
  readonly actions: readonly MarkedAction[];
  readonly onClear: () => void;
}) {
  return (
    <div
      role="toolbar"
      aria-label="Selected files"
      className="flex h-10 shrink-0 items-center gap-1 border-t border-border px-4"
      data-testid="files2-marked"
    >
      <span className="me-2 text-xs font-medium tabular-nums">{props.count} selected</span>
      {props.actions.map((action) => (
        <Button
          key={action.id}
          size="xs"
          variant="ghost"
          onClick={action.run}
          data-testid={`files2-marked-${action.id}`}
        >
          {action.icon}
          {action.label}
        </Button>
      ))}
      <Button
        size="icon-xs"
        variant="ghost"
        className="ms-auto"
        aria-label="Clear selection"
        title="Clear selection"
        onClick={props.onClear}
      >
        <XIcon />
      </Button>
    </div>
  );
}
