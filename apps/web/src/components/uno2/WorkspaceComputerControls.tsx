/**
 * The computer a Work 2.0 place works with. The global headers (Home, Apps,
 * Files, Bots) carry no computer chip or Terminal button any more
 * (BOT_WORKSPACE_CANVAS_SPEC.md §1): Terminal lives in Apps and ⌘K, computers
 * in Settings → Computers. What stays is the one question every place asks.
 *
 * @module components/uno2/WorkspaceComputerControls
 */
import type { EnvironmentId } from "@t3tools/contracts";

import { usePrimaryEnvironmentId } from "../../environments/primary";
import { useStore } from "../../store";

/** The computer a workspace view is about: the one picked, else this machine. */
export function useWorkspaceEnvironmentId(): EnvironmentId | null {
  const primary = usePrimaryEnvironmentId();
  const active = useStore((state) => state.activeEnvironmentId);
  return active ?? primary;
}
