/**
 * Work 2.0 Settings → App (Pass 4): the app's preferences on one page —
 * General, Appearance (the account's look), Keyboard, Extensions (with
 * plugins on) and Browser (with the browser companion) as tabs,
 * `?tab=general|appearance|keyboard|extensions|browser`. Dev mode lives in the
 * Settings sidebar.
 *
 * @module components/uno2/UnifiedAppSettings
 */
import { useNavigate } from "@tanstack/react-router";

import { LookSection } from "../../blocks/LookSettings";
import { useDevMode } from "../../devMode";
import { useFeatureFlag } from "../../hooks/useFeatureFlags";
import { BrowserSettingsPanel } from "../settings/BrowserSettingsPanel";
import { ExtensionsSettingsPanel } from "../settings/ExtensionsSettingsPanel";
import { KeyboardSettings } from "../settings/KeyboardSettings";
import { GeneralSettingsPanel } from "../settings/SettingsPanels";
import { SettingsPageContainer } from "../settings/settingsLayout";
import { SegmentedTabs, UnifiedSettingsHeader } from "./unifiedSettingsLayout";

export type AppSettingsTab = "general" | "appearance" | "keyboard" | "extensions" | "browser";

const APP_SETTINGS_TABS: ReadonlySet<string> = new Set<AppSettingsTab>([
  "general",
  "appearance",
  "keyboard",
  "extensions",
  "browser",
]);

export function parseAppSettingsTab(value: unknown): AppSettingsTab {
  return typeof value === "string" && APP_SETTINGS_TABS.has(value)
    ? (value as AppSettingsTab)
    : "general";
}

export interface AppSettingsTabOptions {
  /** Extensions (the `plugins` flag); on by default. */
  readonly plugins?: boolean;
  /** Browser (the `browserCompanion` flag). */
  readonly browserCompanion?: boolean;
}

/** The tabs this device shows: Extensions with plugins on, Browser with the browser companion. */
export function appSettingsTabs(options: AppSettingsTabOptions = {}) {
  const { plugins = true, browserCompanion = false } = options;
  return [
    { id: "general" as const, label: "General" },
    { id: "appearance" as const, label: "Appearance" },
    { id: "keyboard" as const, label: "Keyboard" },
    ...(plugins ? [{ id: "extensions" as const, label: "Extensions" }] : []),
    ...(browserCompanion ? [{ id: "browser" as const, label: "Browser" }] : []),
  ];
}

export function UnifiedAppSettings(props: { readonly tab: AppSettingsTab }) {
  const navigate = useNavigate();
  const devMode = useDevMode();
  const plugins = useFeatureFlag("plugins");
  const browserCompanion = useFeatureFlag("browserCompanion");
  const tabs = appSettingsTabs({ plugins, browserCompanion });
  const tab = tabs.some((candidate) => candidate.id === props.tab) ? props.tab : "general";

  return (
    <SettingsPageContainer>
      <UnifiedSettingsHeader
        testId="settings-app"
        title="App"
        description="How Uno Work looks and works for you."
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
      {tab === "appearance" ? (
        <LookSection />
      ) : tab === "keyboard" ? (
        <KeyboardSettings embedded />
      ) : tab === "extensions" ? (
        <ExtensionsSettingsPanel embedded />
      ) : tab === "browser" ? (
        <BrowserSettingsPanel embedded />
      ) : (
        <GeneralSettingsPanel simple={!devMode} embedded />
      )}
    </SettingsPageContainer>
  );
}
