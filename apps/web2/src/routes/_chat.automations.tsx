import { createFileRoute } from "@tanstack/react-router";

import {
  AutomationsView,
  type AutomationsRouteSearch,
  parseAutomationsSearch,
} from "../components/automations/AutomationsView";
import { Uno2SchedulesView } from "../components/uno2/Uno2SchedulesView";
import { useFeatureFlag } from "../hooks/useFeatureFlags";

export interface AutomationsRouteSearchV2 extends AutomationsRouteSearch {
  /** "1" = the computers' own automations screen, even in Work 2.0. */
  readonly legacy?: "1";
}

// Automations (28.10): what the assistants do by themselves, on every computer.
// Work 2.0: the bots' cloud schedules first; the computers' automations fold in.
export const Route = createFileRoute("/_chat/automations")({
  validateSearch: (search: Record<string, unknown>): AutomationsRouteSearchV2 => ({
    ...parseAutomationsSearch(search),
    ...(search["legacy"] === "1" || search["legacy"] === 1 ? { legacy: "1" as const } : {}),
  }),
  component: AutomationsRouteView,
});

function AutomationsRouteView() {
  const v2 = useFeatureFlag("unoWorkV2");
  const search = Route.useSearch();
  if (v2 && search.legacy !== "1") return <Uno2SchedulesView />;
  return <AutomationsView search={search} />;
}
