/**
 * The account's pins for a Pin button anywhere in Work 2.0 (Files, Apps,
 * Sites, the right panel): is this pinned, and pin or unpin it in one click.
 * Reactive to `ui.pinned_items`, so every button shows the same state.
 *
 * @module blocks/useWorkspacePins
 */
import { useMemo } from "react";

import type { WorkspacePinItemOp } from "../uno2/types";
import { findPinnedItem, type PinnedItemTarget } from "../uno2/workspaceUiModel";
import { selectPinnedItems, useWorkspaceUiStore } from "../uno2/workspaceUiStore";

export interface WorkspacePins {
  readonly isPinned: (target: PinnedItemTarget) => boolean;
  /** Pins the target, or unpins it when it is already pinned. */
  readonly toggle: (item: WorkspacePinItemOp) => void;
}

export function useWorkspacePins(): WorkspacePins {
  const items = useWorkspaceUiStore(selectPinnedItems);
  const pinItem = useWorkspaceUiStore((state) => state.pinItem);
  const unpinItem = useWorkspaceUiStore((state) => state.unpinItem);
  return useMemo(
    () => ({
      isPinned: (target) => findPinnedItem(items, target) !== undefined,
      toggle: (item) => {
        const existing = findPinnedItem(items, item);
        if (existing) unpinItem(existing.id);
        else pinItem(item);
      },
    }),
    [items, pinItem, unpinItem],
  );
}
