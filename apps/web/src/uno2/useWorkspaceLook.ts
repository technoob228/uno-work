/**
 * The account's look as Work wears it right now: the synced look in Work 2.0,
 * null in the classic app (it keeps its own tokens — nothing is injected).
 * One source for `<LookApplier />`, chat pages and app widgets.
 *
 * @module uno2/useWorkspaceLook
 */
import { useFeatureFlag } from "../hooks/useFeatureFlags";
import type { WorkspaceLook } from "./types";
import { useWorkspaceUiStore } from "./workspaceUiStore";

export function useAppliedWorkspaceLook(): WorkspaceLook | null {
  const on = useFeatureFlag("unoWorkV2");
  const look = useWorkspaceUiStore((state) => state.ui.look);
  return on ? look : null;
}
