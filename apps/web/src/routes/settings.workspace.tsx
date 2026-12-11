import { createFileRoute } from "@tanstack/react-router";

import { WorkspaceSettings } from "../components/settings/WorkspaceSettings";
import { RedirectWhenV2 } from "../components/uno2/Uno2Redirect";

/** Work 2.0: every computer lives on Settings → Computers. */
function WorkspaceSettingsRoute() {
  return (
    <RedirectWhenV2 to={{ to: "/settings/computers" }}>
      <WorkspaceSettings />
    </RedirectWhenV2>
  );
}

export const Route = createFileRoute("/settings/workspace")({
  component: WorkspaceSettingsRoute,
});
