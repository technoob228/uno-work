import type { EnvironmentId } from "@t3tools/contracts";
import { createFileRoute, redirect } from "@tanstack/react-router";

import { HarnessesSettingsPanel } from "../components/settings/HarnessesSettingsPanel";
import { SIMPLE_SETTINGS_PATHS } from "../components/settings/settingsNavGroups";
import { readDevMode } from "../devMode";

function EnvironmentHarnessesRoute() {
  const { environmentId } = Route.useParams();
  return <HarnessesSettingsPanel environmentId={environmentId as EnvironmentId} />;
}

export const Route = createFileRoute("/settings/environment/$environmentId/harnesses")({
  // Without Dev mode: Settings → AI & Agents for that computer.
  beforeLoad: ({ params }) => {
    if (!readDevMode()) {
      throw redirect({
        to: SIMPLE_SETTINGS_PATHS.ai,
        search: { machine: params.environmentId },
        replace: true,
      });
    }
  },
  component: EnvironmentHarnessesRoute,
});
