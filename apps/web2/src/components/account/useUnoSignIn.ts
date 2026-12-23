import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";

import { UNO_WORK_URL, accountTransport, refreshAccountQueries } from "../../account/unoAccount";
import { openInNewTab } from "../../navigation/useOpenApp";
import { toastManager } from "../ui/toast";

export const CONSOLE_WORK_URL = "https://console.uno.place/work";

/**
 * Sign in to Uno from where the person is. The desktop app signs in through the
 * browser and comes back; an ended session starts at the console; an address
 * with no way to the account opens Uno Work's own.
 */
export function useUnoSignIn(onSignedIn?: () => void) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const signIn = useCallback(async () => {
    const transport = accountTransport();
    if (transport === "work-proxy") {
      window.location.assign(CONSOLE_WORK_URL);
      return;
    }
    const bridge = transport === "desktop" ? window.desktopBridge?.unoAccount : undefined;
    if (!bridge) {
      openInNewTab(UNO_WORK_URL);
      return;
    }
    setBusy(true);
    try {
      const status = await bridge.signIn();
      if (status.signedIn) {
        await refreshAccountQueries(queryClient, "signed-in");
        onSignedIn?.();
      }
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Couldn't sign in",
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setBusy(false);
    }
  }, [onSignedIn, queryClient]);
  return { signIn, busy };
}
