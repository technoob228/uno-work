import { createFileRoute } from "@tanstack/react-router";

import { AssistantsPhoneSettings } from "../components/settings/SimpleSettings";
import { BotsInsteadWhenV2 } from "../components/uno2/Uno2Redirect";

/** Uno Work 2.0: each bot's settings live on the bot — old bookmarks land on Bots. */
function AssistantsPhoneRoute() {
  return (
    <BotsInsteadWhenV2>
      <AssistantsPhoneSettings />
    </BotsInsteadWhenV2>
  );
}

export const Route = createFileRoute("/settings/assistants-phone")({
  component: AssistantsPhoneRoute,
});
