/**
 * Work 2.0 Settings → App (Pass 4): this device's own preferences on one
 * page — General, Keyboard and (with the browser companion) Browser as tabs,
 * `?tab=general|keyboard|browser`. Dev mode lives in the Settings sidebar.
 *
 * @module components/uno2/UnifiedAppSettings
 */
import { useNavigate } from "@tanstack/react-router";

import { useDevMode } from "../../devMode";
import { useFeatureFlag } from "../../hooks/useFeatureFlags";
import { BrowserSettingsPanel } from "../settings/BrowserSettingsPanel";
import { KeyboardSettings } from "../settings/KeyboardSettings";
import { GeneralSettingsPanel } from "../settings/SettingsPanels";
import { SettingsPageContainer } from "../settings/settingsLayout";
import { SegmentedTabs, UnifiedSettingsHeader } from "./unifiedSettingsLayout";

export type AppSettingsTab = "general" | "keyboard" | "browser";

export function parseAppSettingsTab(value: unknown): AppSettingsTab {
  return value === "keyboard" || value === "browser" ? value : "general";
}

/** The tabs this device shows: Browser only with the browser companion on. */
export function appSettingsTabs(browserCompanion: boolean) {
  return [
    { id: "general" as const, label: "General" },
    { id: "keyboard" as const, label: "Keyboard" },
    ...(browserCompanion ? [{ id: "browser" as const, label: "Browser" }] : []),
  ];
}

export function UnifiedAppSettings(props: { readonly tab: AppSettingsTab }) {
  const navigate = useNavigate();
  const devMode = useDevMode();
  const browserCompanion = useFeatureFlag("browserCompanion");
  const tabs = appSettingsTabs(browserCompanion);
  const tab = tabs.some((candidate) => candidate.id === props.tab) ? props.tab : "general";

  return (
    <SettingsPageContainer>
      <UnifiedSettingsHeader
        testId="settings-app"
        title="App"
        description="Applies to Uno Work on this device."
      />
      <SegmentedTabs
        label="App settings"
        testId="settings-app-tabs"
        tabs={tabs}
        value={tab}
        onChange={(next) =>
          void navigate({
            to: "/settings/app/general",
            search: next === "general" ? {} : { tab: next },
            replace: true,
          })
        }
      />
      {tab === "keyboard" ? (
        <KeyboardSettings embedded />
      ) : tab === "browser" ? (
        <BrowserSettingsPanel embedded />
      ) : (
        <GeneralSettingsPanel simple={!devMode} embedded />
      )}
    </SettingsPageContainer>
  );
}
