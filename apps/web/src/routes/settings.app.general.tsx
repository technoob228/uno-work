import { createFileRoute } from "@tanstack/react-router";

import { GeneralSettingsPanel } from "../components/settings/SettingsPanels";
import { useDevMode } from "../devMode";

/** This app's own preferences (09.12: in the main nav); diff options only with Dev mode. */
function GeneralRoute() {
  return <GeneralSettingsPanel simple={!useDevMode()} />;
}

export const Route = createFileRoute("/settings/app/general")({
  component: GeneralRoute,
});
