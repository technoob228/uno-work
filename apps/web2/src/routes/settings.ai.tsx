import { createFileRoute } from "@tanstack/react-router";

import { AiSettings } from "../components/settings/SimpleSettings";
import { UnifiedAiSettings } from "../components/uno2/UnifiedAiSettings";
import { useFeatureFlag } from "../hooks/useFeatureFlags";

/** Work 2.0: one AI page (sign-in, sources, routing, models); v1 keeps its page. */
function AiSettingsRoute() {
  return useFeatureFlag("unoWorkV2") ? <UnifiedAiSettings /> : <AiSettings />;
}

export const Route = createFileRoute("/settings/ai")({
  component: AiSettingsRoute,
});
