import { createFileRoute } from "@tanstack/react-router";

import {
  type ComputersSettingsTab,
  parseComputersSettingsTab,
  UnifiedComputersSettings,
} from "../components/uno2/UnifiedComputersSettings";

export interface ComputersSettingsSearch {
  readonly tab?: ComputersSettingsTab | undefined;
  readonly machine?: string | undefined;
  readonly fromBot?: string | undefined;
  readonly fromBotName?: string | undefined;
}

/**
 * Work 2.0 Settings → Computers: every computer and the one picked, inside
 * Settings. `?tab=selected&machine=<environmentId>` opens that exact computer;
 * `?fromBot=<id>&fromBotName=<name>` offers a direct link back to that bot's
 * Access settings.
 */
export const Route = createFileRoute("/settings/computers")({
  validateSearch: (search: Record<string, unknown>): ComputersSettingsSearch => {
    const out: {
      tab?: ComputersSettingsTab;
      machine?: string;
      fromBot?: string;
      fromBotName?: string;
    } = {};
    const tab = parseComputersSettingsTab(search["tab"]);
    if (tab !== "all") out.tab = tab;
    if (typeof search["machine"] === "string" && search["machine"].trim()) {
      out.machine = search["machine"].trim();
    }
    if (typeof search["fromBot"] === "string" && search["fromBot"].trim()) {
      out.fromBot = search["fromBot"].trim();
    }
    if (typeof search["fromBotName"] === "string" && search["fromBotName"].trim()) {
      out.fromBotName = search["fromBotName"].trim().slice(0, 80);
    }
    return out;
  },
  component: ComputersSettingsRoute,
});

function ComputersSettingsRoute() {
  const { tab, machine, fromBot, fromBotName } = Route.useSearch();
  return (
    <UnifiedComputersSettings
      tab={tab ?? "all"}
      machine={machine}
      fromBot={fromBot}
      fromBotName={fromBotName}
    />
  );
}
