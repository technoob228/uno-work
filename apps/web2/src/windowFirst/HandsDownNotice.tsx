/**
 * The app is open and the computer's server is not running: it stopped and did
 * not come back by itself, or never came up ("window first"). What the person
 * typed is kept by the page; the notice says what does not work and what to do.
 * Restarts on their own are not news — the computer chip tells about them.
 */
import { UnplugIcon } from "lucide-react";

import { Alert, AlertAction, AlertDescription, AlertTitle } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { openClassicInstead, retryHands, useHands, useHandsCheckOnLostConnection } from "./hands";

export function HandsDownNotice() {
  const hands = useHands();
  useHandsCheckOnLostConnection();
  if (hands?.status !== "down") return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-3 z-50 flex justify-center px-3">
      <Alert
        className="pointer-events-auto w-auto max-w-xl border-warning/32 bg-popover shadow-lg dark:bg-popover [&>svg]:text-warning"
        data-testid="hands-down-notice"
      >
        <UnplugIcon />
        <AlertTitle>Uno Work isn't running on your computer</AlertTitle>
        <AlertDescription>
          {hands.reason} Messages you send go out once it's back.
        </AlertDescription>
        <AlertAction>
          <Button size="xs" variant="ghost" onClick={openClassicInstead}>
            Open classic
          </Button>
          <Button size="xs" onClick={retryHands}>
            Try again
          </Button>
        </AlertAction>
      </Alert>
    </div>
  );
}
