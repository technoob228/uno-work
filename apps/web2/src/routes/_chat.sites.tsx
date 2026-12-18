import { createFileRoute } from "@tanstack/react-router";

import { SitesListView } from "../components/sites/SitesListView";
import { parseAppsSitesSearch } from "../components/sites/sitesModel";
import { RedirectWhenV2 } from "../components/uno2/Uno2Redirect";

// "Apps & sites" (sidebar D): one place, two tabs. `/sites` keeps its name so
// older links ("Saved to Sites") still land here. Work 2.0: Apps holds both.
export const Route = createFileRoute("/_chat/sites")({
  validateSearch: (search) => parseAppsSitesSearch(search),
  component: SitesRouteView,
});

function SitesRouteView() {
  const { tab } = Route.useSearch();
  return (
    <RedirectWhenV2 to={{ to: "/apps", search: tab === "apps" ? {} : { tab: "sites" } }}>
      <SitesListView />
    </RedirectWhenV2>
  );
}
