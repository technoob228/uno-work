import { createFileRoute } from "@tanstack/react-router";

import { AISourcesView } from "../components/uno2/AISourcesView";

export const Route = createFileRoute("/_chat/ai-sources")({
  component: AISourcesView,
});
