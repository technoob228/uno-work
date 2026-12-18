import { createFileRoute } from "@tanstack/react-router";

import { KeyboardSettings } from "../components/settings/KeyboardSettings";
import { RedirectWhenV2 } from "../components/uno2/Uno2Redirect";

/** Work 2.0: Keyboard is a tab of Settings → App. */
function KeyboardRoute() {
  return (
    <RedirectWhenV2 to={{ to: "/settings/app/general", search: { tab: "keyboard" } }}>
      <KeyboardSettings />
    </RedirectWhenV2>
  );
}

export const Route = createFileRoute("/settings/keyboard")({
  component: KeyboardRoute,
});
