import type { EnvironmentId } from "@t3tools/contracts";
import { createFileRoute } from "@tanstack/react-router";

import { AssistantSettingsPanel } from "../components/settings/AssistantSettingsPanel";
import { BotsInsteadWhenV2 } from "../components/uno2/Uno2Redirect";

/** Uno Work 2.0: the assistants are bots — old bookmarks land on Bots. */
function EnvironmentAssistantsRoute() {
  const { environmentId } = Route.useParams();
  return (
    <BotsInsteadWhenV2>
      <AssistantSettingsPanel environmentId={environmentId as EnvironmentId} />
    </BotsInsteadWhenV2>
  );
}

export const Route = createFileRoute("/settings/environment/$environmentId/assistants")({
  component: EnvironmentAssistantsRoute,
});
