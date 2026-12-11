import { createFileRoute } from "@tanstack/react-router";

import { parseAppsRouteSearch } from "../components/sites/sitesModel";
import { FluidAppsView } from "../components/uno2/FluidAppsView";

export const Route = createFileRoute("/_chat/apps")({
  validateSearch: (search) => parseAppsRouteSearch(search),
  component: FluidAppsView,
});
