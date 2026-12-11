import { createFileRoute } from "@tanstack/react-router";

import { ComputersView } from "../components/uno2/ComputersView";
import { RedirectWhenV2 } from "../components/uno2/Uno2Redirect";

// Work 2.0: the computers list is a Settings page.
export const Route = createFileRoute("/_chat/computers")({
  component: ComputersRouteView,
});

function ComputersRouteView() {
  return (
    <RedirectWhenV2 to={{ to: "/settings/computers" }}>
      <ComputersView />
    </RedirectWhenV2>
  );
}
