import { createFileRoute } from "@tanstack/react-router";

import { Uno2InboxView } from "../components/uno2/Uno2InboxView";

// Work 2.0: decisions waiting across all bots, and what finished lately.
export const Route = createFileRoute("/_chat/inbox")({
  component: Uno2InboxView,
});
