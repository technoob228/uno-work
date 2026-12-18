import { createFileRoute, redirect } from "@tanstack/react-router";

import { ConnectionsSettings } from "../components/settings/ConnectionsSettings";
import { isElectron } from "../env";
import { resolveFeatureFlag } from "../featureFlags";
import { getClientSettings } from "../hooks/useSettings";

/**
 * Remote access pairs other devices with the backend serving this window.
 * Work 2.0 in the browser is only a front end, so the page is the desktop
 * app's (and v1's); an old bookmark lands on Advanced.
 */
export const Route = createFileRoute("/settings/app/connections")({
  beforeLoad: () => {
    if (!isElectron && resolveFeatureFlag(getClientSettings().featureFlags, "unoWorkV2")) {
      throw redirect({ to: "/settings/developer", replace: true });
    }
  },
  component: ConnectionsSettings,
});
