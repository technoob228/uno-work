import { createFileRoute } from "@tanstack/react-router";

import { GeneralSettingsPanel } from "../components/settings/SettingsPanels";
import {
  type AppSettingsTab,
  parseAppSettingsTab,
  UnifiedAppSettings,
} from "../components/uno2/UnifiedAppSettings";
import { useDevMode } from "../devMode";
import { useFeatureFlag } from "../hooks/useFeatureFlags";

/**
 * This app's own preferences (09.12: in the main nav); diff options only with
 * Dev mode. Work 2.0: one App page with General, Appearance, Keyboard,
 * Extensions and Browser tabs.
 */
function GeneralRoute() {
  const devMode = useDevMode();
  const unoWorkV2 = useFeatureFlag("unoWorkV2");
  const { tab } = Route.useSearch();
  if (unoWorkV2) return <UnifiedAppSettings tab={tab ?? "general"} />;
  return <GeneralSettingsPanel simple={!devMode} />;
}

export const Route = createFileRoute("/settings/app/general")({
  validateSearch: (search: Record<string, unknown>): { tab?: AppSettingsTab } => {
    const tab = parseAppSettingsTab(search["tab"]);
    return tab === "general" ? {} : { tab };
  },
  component: GeneralRoute,
});
