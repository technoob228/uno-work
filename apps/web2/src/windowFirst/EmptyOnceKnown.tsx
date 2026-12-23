/**
 * "No chats yet" is said only once this computer's list is here ("window
 * first": the window is open long before that). Until then, grey rows; and
 * when the server isn't running, that instead of rows that never fill.
 */
import type { ReactNode } from "react";

import { Skeleton } from "../components/ui/skeleton";
import { useFirstSnapshotPending } from "../lib/firstSnapshot";
import { isWindowFirst, useHands } from "./hands";

export function EmptyOnceKnown({ children }: { children: ReactNode }) {
  const pending = useFirstSnapshotPending();
  const hands = useHands();
  if (!isWindowFirst() || !pending) return children;
  if (hands?.status === "down") {
    return (
      <p className="px-2 py-1 text-muted-foreground text-sm">Shows once Uno Work is running.</p>
    );
  }
  return (
    <div className="flex flex-col gap-2 px-2 py-1.5" role="status" aria-label="Loading">
      <Skeleton className="h-3 w-3/5" />
      <Skeleton className="h-3 w-2/5" />
    </div>
  );
}
