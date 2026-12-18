import type { EnvironmentId } from "@t3tools/contracts";
import { createFileRoute, redirect } from "@tanstack/react-router";

import { EnvironmentProvidersPanel } from "../components/settings/EnvironmentProvidersPanel";
import { readDevMode } from "../devMode";
import { SIMPLE_SETTINGS_PATHS } from "../components/settings/settingsNavGroups";

function EnvironmentProvidersRoute() {
  const { environmentId } = Route.useParams();
  return <EnvironmentProvidersPanel environmentId={environmentId as EnvironmentId} />;
}

export const Route = createFileRoute("/settings/environment/$environmentId/providers")({
  // Without Dev mode a chat's "Sign in" or "Set up" lands on Settings → AI for that computer (09.12).
  beforeLoad: ({ params }) => {
    if (!readDevMode()) {
      throw redirect({
        to: SIMPLE_SETTINGS_PATHS.ai,
        search: { machine: params.environmentId },
        replace: true,
      });
    }
  },
  component: EnvironmentProvidersRoute,
});
