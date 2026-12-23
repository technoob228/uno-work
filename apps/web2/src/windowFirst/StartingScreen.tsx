/**
 * The first start with "window first": the window is here, the computer's
 * server is not yet, and nothing is known to show in the meantime. The same
 * logo in the same place as the splash; words come only when the wait is worth
 * a word, and a server that did not start gets buttons instead of a logo that
 * never goes away.
 */
import { useLayoutEffect } from "react";

import { Button } from "../components/ui/button";
import { hideBootShell } from "../lib/bootShell";
import { openClassicInstead, retryHands, useHands } from "./hands";
import { markInterfaceShown } from "./interfaceMarks";
import { useWaitedFor } from "./useWaitedFor";

const SAY_STARTING_AFTER_MS = 1_500;
export const HANDS_SLOW_AFTER_MS = 15_000;

export function StartingScreen() {
  const hands = useHands();
  useLayoutEffect(() => {
    hideBootShell();
    markInterfaceShown();
  }, []);
  const down = hands?.status === "down";
  // Also when it is "ready": this screen is still here, so it has not answered.
  const waitingSince = hands && !down ? hands.since : null;
  const sayStarting = useWaitedFor(SAY_STARTING_AFTER_MS, waitingSince);
  const slow = useWaitedFor(HANDS_SLOW_AFTER_MS, waitingSince);

  return (
    <div className="relative flex min-h-screen items-center justify-center bg-background">
      <div className="flex size-24 items-center justify-center" aria-label="Uno Work splash screen">
        <img alt="Uno Work" className="size-16 object-contain" src="/apple-touch-icon.png" />
      </div>
      {/* Under the logo, without moving it. */}
      <div
        className="absolute inset-x-0 top-1/2 mt-14 flex flex-col items-center gap-3 px-6 text-center text-muted-foreground text-sm"
        role="status"
        data-testid="window-first-starting"
        data-status={hands?.status}
      >
        {down ? (
          <>
            <p>
              <span className="font-medium text-foreground">Uno Work didn't start.</span>{" "}
              {hands.reason}
            </p>
            <div className="flex gap-2">
              <Button size="sm" onClick={retryHands}>
                Try again
              </Button>
              <Button size="sm" variant="ghost" onClick={openClassicInstead}>
                Open classic
              </Button>
            </div>
          </>
        ) : slow ? (
          <p>Still starting. The first start after an update can take a minute.</p>
        ) : sayStarting ? (
          <p>Starting…</p>
        ) : null}
      </div>
    </div>
  );
}
