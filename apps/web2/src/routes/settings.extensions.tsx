import { createFileRoute } from "@tanstack/react-router";

import { ExtensionsSettingsPanel } from "../components/settings/ExtensionsSettingsPanel";
import { RedirectWhenV2 } from "../components/uno2/Uno2Redirect";

/** Work 2.0: Extensions is a tab of Settings → App. */
function ExtensionsRoute() {
  return (
    <RedirectWhenV2 to={{ to: "/settings/app/general", search: { tab: "extensions" } }}>
      <ExtensionsSettingsPanel />
    </RedirectWhenV2>
  );
}

export const Route = createFileRoute("/settings/extensions")({
  component: ExtensionsRoute,
});
