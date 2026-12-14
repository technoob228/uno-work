/**
 * The quiet hover Pin on a Files tree row (Work 2.0): pins the file or folder
 * to the account's "Pinned". Stays visible while pinned.
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { PinIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import { pathTitle } from "../../navigation/pins";
import { findPinnedItem } from "../../uno2/workspaceUiModel";
import { useWorkspaceUiStore } from "../../uno2/workspaceUiStore";

export function TreeRowPinButton(props: {
  readonly kind: "file" | "folder";
  readonly path: string;
  readonly name: string;
  readonly environmentId: EnvironmentId | null;
}) {
  const { kind, path } = props;
  // A boolean per row: only the row whose state changed re-renders.
  const pinnedId = useWorkspaceUiStore(
    (state) => findPinnedItem(state.ui.pinned_items, { kind, path })?.id ?? null,
  );
  const pinItem = useWorkspaceUiStore((state) => state.pinItem);
  const unpinItem = useWorkspaceUiStore((state) => state.unpinItem);
  const pinned = pinnedId !== null;
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-pressed={pinned}
      aria-label={pinned ? `Unpin ${props.name}` : `Pin ${props.name}`}
      title={pinned ? "Unpin from sidebar" : "Pin to sidebar"}
      data-testid="files-tree-pin"
      onClick={(event) => {
        event.stopPropagation();
        if (pinnedId) unpinItem(pinnedId);
        else
          pinItem({
            kind,
            path,
            label: pathTitle(path),
            ...(props.environmentId ? { env_id: props.environmentId } : {}),
          });
      }}
      className={cn(
        "inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground transition-opacity hover:text-foreground focus-visible:opacity-100",
        pinned ? "text-foreground opacity-100" : "opacity-0 group-hover/row:opacity-100",
      )}
    >
      <PinIcon className={cn("size-3.5", pinned && "fill-current")} />
    </button>
  );
}
