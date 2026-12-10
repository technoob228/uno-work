import { createFileRoute } from "@tanstack/react-router";

import { FluidAppsView } from "../components/uno2/FluidAppsView";

export const Route = createFileRoute("/_chat/apps")({
  component: FluidAppsView,
});
