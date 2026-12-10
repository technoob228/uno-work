import type { EnvironmentId } from "@t3tools/contracts";
import { createFileRoute, redirect } from "@tanstack/react-router";

import { EnvironmentGeneralSettings } from "../components/settings/EnvironmentGeneralSettings";
import { readDevMode } from "../devMode";
import { SIMPLE_SETTINGS_PATHS } from "../components/settings/settingsNavGroups";

function EnvironmentGeneralRoute() {
  const { environmentId } = Route.useParams();
  return <EnvironmentGeneralSettings environmentId={environmentId as EnvironmentId} />;
}

export const Route = createFileRoute("/settings/environment/$environmentId/general")({
  // Without Dev mode: Settings → Computer settings for that computer (09.12).
  beforeLoad: ({ params }) => {
    if (!readDevMode()) {
      throw redirect({
        to: SIMPLE_SETTINGS_PATHS.computer,
        search: { machine: params.environmentId },
        replace: true,
      });
    }
  },
  component: EnvironmentGeneralRoute,
});
