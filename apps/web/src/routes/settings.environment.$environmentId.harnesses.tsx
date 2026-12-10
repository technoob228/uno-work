import type { EnvironmentId } from "@t3tools/contracts";
import { createFileRoute, redirect } from "@tanstack/react-router";

import { HarnessesSettingsPanel } from "../components/settings/HarnessesSettingsPanel";
import { readDevMode } from "../devMode";
import { SIMPLE_SETTINGS_PATHS } from "../components/settings/settingsNavGroups";

function EnvironmentHarnessesRoute() {
  const { environmentId } = Route.useParams();
  return <HarnessesSettingsPanel environmentId={environmentId as EnvironmentId} />;
}

export const Route = createFileRoute("/settings/environment/$environmentId/harnesses")({
  // Without Dev mode: Settings → AI for that computer, which has its harnesses (09.12).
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
