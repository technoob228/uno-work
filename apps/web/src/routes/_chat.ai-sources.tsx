import { createFileRoute } from "@tanstack/react-router";

import { AISourcesView } from "../components/uno2/AISourcesView";
import { RedirectWhenV2 } from "../components/uno2/Uno2Redirect";

// Work 2.0: AI accounts are a Settings page.
export const Route = createFileRoute("/_chat/ai-sources")({
  component: AISourcesRouteView,
});

function AISourcesRouteView() {
  return (
    <RedirectWhenV2 to={{ to: "/settings/ai" }}>
      <AISourcesView />
    </RedirectWhenV2>
  );
}
