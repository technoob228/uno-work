import { createFileRoute } from "@tanstack/react-router";

import { NetworkSettings } from "../components/uno2/NetworkSettings";

/**
 * Work 2.0 Settings → Network: the account's exits to the internet as one
 * list, Add exit, and who uses what.
 */
export const Route = createFileRoute("/settings/network")({
  component: NetworkSettings,
});
