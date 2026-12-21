/**
 * "Updated · Reload": the desktop shell installed a newer signed interface
 * (UI over the air, apps/desktop/src/uiOta) and tells the page with a
 * `uno-ui-updated` window event. Quiet and dismissible; an idle window is
 * reloaded by the shell itself.
 */
import { RefreshCwIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { Alert, AlertAction, AlertTitle } from "./ui/alert";
import { Button } from "./ui/button";

export const UI_UPDATED_EVENT = "uno-ui-updated";

export function UiUpdatedNotice() {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const show = () => setVisible(true);
    window.addEventListener(UI_UPDATED_EVENT, show);
    return () => window.removeEventListener(UI_UPDATED_EVENT, show);
  }, []);
  if (!visible) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-3 z-50 flex justify-center px-3">
      <Alert
        variant="info"
        className="pointer-events-auto w-auto bg-popover shadow-lg"
        data-testid="ui-updated-notice"
        role="status"
      >
        <RefreshCwIcon />
        <AlertTitle>Updated</AlertTitle>
        <AlertAction>
          <Button size="xs" variant="ghost" onClick={() => setVisible(false)}>
            Later
          </Button>
          <Button size="xs" onClick={() => window.location.reload()}>
            Reload
          </Button>
        </AlertAction>
      </Alert>
    </div>
  );
}
