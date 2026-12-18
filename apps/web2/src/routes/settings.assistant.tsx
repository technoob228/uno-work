import { createFileRoute, redirect } from "@tanstack/react-router";

import { readPrimaryEnvironmentDescriptor } from "../environments/primary/context";
import { resolveFeatureFlag } from "../featureFlags";
import { getClientSettings } from "../hooks/useSettings";

/**
 * Assistants belong to a daemon, so the old environment-less path resolves to
 * the primary one explicitly rather than staying ambiguous. In Uno Work 2.0
 * the assistants are bots: the old bookmark lands on Bots.
 */
export const Route = createFileRoute("/settings/assistant")({
  beforeLoad: () => {
    if (resolveFeatureFlag(getClientSettings().featureFlags, "unoWorkV2")) {
      throw redirect({ to: "/bots", replace: true });
    }
    const primary = readPrimaryEnvironmentDescriptor();
    if (!primary) {
      throw redirect({ to: "/settings/account", replace: true });
    }
    throw redirect({
      to: "/settings/environment/$environmentId/assistants",
      params: { environmentId: primary.environmentId },
      replace: true,
    });
  },
});
