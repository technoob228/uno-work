import { createFileRoute, Outlet } from "@tanstack/react-router";

import { BotsInsteadWhenV2 } from "../components/uno2/Uno2Redirect";

export const Route = createFileRoute("/_chat/assistant")({
  component: AssistantLayoutRouteView,
});

// Work 2.0: `/assistant` and `/assistant/*` lead to Bots.
function AssistantLayoutRouteView() {
  return (
    <BotsInsteadWhenV2>
      <Outlet />
    </BotsInsteadWhenV2>
  );
}
