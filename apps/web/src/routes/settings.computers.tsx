import { createFileRoute } from "@tanstack/react-router";

import {
  type ComputersSettingsTab,
  parseComputersSettingsTab,
  UnifiedComputersSettings,
} from "../components/uno2/UnifiedComputersSettings";

/**
 * Work 2.0 Settings → Computers: every computer and the one picked, inside
 * Settings. `?tab=selected&machine=<environmentId>` opens that exact computer.
 */
export const Route = createFileRoute("/settings/computers")({
  validateSearch: (search: Record<string, unknown>): { tab?: ComputersSettingsTab } => {
    const tab = parseComputersSettingsTab(search["tab"]);
    return tab === "all" ? {} : { tab };
  },
  component: ComputersSettingsRoute,
});

function ComputersSettingsRoute() {
  const { tab, machine } = Route.useSearch();
  return <UnifiedComputersSettings tab={tab ?? "all"} machine={machine} />;
}
