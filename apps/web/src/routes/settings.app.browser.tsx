import { createFileRoute } from "@tanstack/react-router";

import { BrowserSettingsPanel } from "../components/settings/BrowserSettingsPanel";
import { RedirectWhenV2 } from "../components/uno2/Uno2Redirect";

/** Work 2.0: Browser is a tab of Settings → App. */
function BrowserRoute() {
  return (
    <RedirectWhenV2 to={{ to: "/settings/app/general", search: { tab: "browser" } }}>
      <BrowserSettingsPanel />
    </RedirectWhenV2>
  );
}

export const Route = createFileRoute("/settings/app/browser")({
  component: BrowserRoute,
});
