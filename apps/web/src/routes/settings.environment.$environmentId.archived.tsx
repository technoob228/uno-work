import { EnvironmentId } from "@t3tools/contracts";
import { createFileRoute } from "@tanstack/react-router";

import { ArchivedThreadsPanel } from "../components/settings/SettingsPanels";

function EnvironmentArchivedRoute() {
  const { environmentId } = Route.useParams();
  return <ArchivedThreadsPanel environmentId={EnvironmentId.make(environmentId)} />;
}

export const Route = createFileRoute("/settings/environment/$environmentId/archived")({
  component: EnvironmentArchivedRoute,
});
