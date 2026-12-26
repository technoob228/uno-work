/**
 * Work 2.0 Settings → App (Pass 4): the app's preferences on one page —
 * General, Appearance (the account's look), Keyboard, Extensions (with
 * plugins on) and Browser (with the browser companion) as tabs,
 * `?tab=general|appearance|keyboard|extensions|browser`. Dev mode lives in the
 * Settings sidebar.
 *
 * General (Misha 14.12, "App — ещё куда ни шло, но всё равно немало"): theme,
 * notifications and the version up front; the sidebar and chat confirmations
 * folded under "Sidebar and chats" (dev mode adds "Layout and legacy").
 *
 * @module components/uno2/UnifiedAppSettings
 */
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ChevronRightIcon, SparklesIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { LookSection } from "../../blocks/LookSettings";
import { useDevMode } from "../../devMode";
import { useFeatureFlag } from "../../hooks/useFeatureFlags";
import { accountReachable, balanceQuery } from "../myuno/myUnoQueries";
import { BrowserSettingsPanel } from "../settings/BrowserSettingsPanel";
import { ExtensionsSettingsPanel } from "../settings/ExtensionsSettingsPanel";
import { KeyboardSettings } from "../settings/KeyboardSettings";
import { GeneralSettingsPanel } from "../settings/SettingsPanels";
import { SettingsPageContainer } from "../settings/settingsLayout";
import { cn } from "../../lib/utils";
import { canonAccountKey, readCanonDraft } from "../../uno2/onboarding/canon/canonDraft";
import { MagicImportUndoRow } from "../onboarding/magic/MagicImportUndoRow";
import { CarriedRow } from "../onboarding/pickup/CarriedRow";
import { ProactivitySettingsSection } from "./ProactivitySettingsSection";
import { SegmentedTabs, UnifiedSettingsHeader } from "./unifiedSettingsLayout";
import { QuietButton, TextAction, Uno2Row, Uno2Section } from "./uno2Layout";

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

/**
 * A folded group of settings (Misha 14.12: "дохуя всего, не могу понять,
 * нужно оно всё или нет"): one quiet line with a chevron; nothing inside is
 * mounted until it is opened. Settings → App and Settings → AI share it.
 */
export function SettingsFold(props: {
  readonly title: ReactNode;
  readonly testId: string;
  readonly defaultOpen?: boolean;
  readonly children: ReactNode;
}) {
  const [open, setOpen] = useState(props.defaultOpen === true);
  return (
    <section className="flex flex-col gap-4" data-testid={props.testId}>
      <TextAction
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        data-testid={`${props.testId}-toggle`}
        className="w-fit px-1"
      >
        <ChevronRightIcon className={cn("transition-transform", open && "rotate-90")} />
        {props.title}
      </TextAction>
      {open ? props.children : null}
    </section>
  );
}

export function UnifiedAppSettings(props: { readonly tab: AppSettingsTab }) {
  const navigate = useNavigate();
  const devMode = useDevMode();
  const plugins = useFeatureFlag("plugins");
  const browserCompanion = useFeatureFlag("browserCompanion");
  // Waits for the uno-proactive service (Misha 17.12: off until it is live).
  const proactivity = useFeatureFlag("proactivity");
  const reachable = accountReachable();
  const userId = useQuery({ ...balanceQuery(), enabled: reachable }).data?.userId;
  const setupStarted = readCanonDraft(canonAccountKey(userId, reachable)) !== null;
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
        <>
          <GeneralSettingsPanel simple={!devMode} embedded part="essentials" />
          {proactivity ? <ProactivitySettingsSection /> : null}
          <Uno2Section label="Workspace setup" testId="settings-app-workspace-setup">
            <Uno2Row
              variant="setting"
              title={setupStarted ? "Finish your setup" : "Bring in your setup"}
              description={
                setupStarted
                  ? "You stopped partway. Your choices are saved."
                  : "Bots for your projects, plus rules, skills and connections from your agents. Added to Uno, nothing overwritten."
              }
              trailing={
                <QuietButton
                  data-testid="settings-rerun-onboarding"
                  onClick={() => void navigate({ to: "/onboarding", search: { rerun: "1" } })}
                >
                  <SparklesIcon />
                  {setupStarted ? "Continue" : "Start"}
                </QuietButton>
              }
            />
            <MagicImportUndoRow />
            <CarriedRow />
          </Uno2Section>
          <SettingsFold title="Sidebar and chats" testId="settings-app-chats">
            <GeneralSettingsPanel simple={!devMode} embedded part="chats" />
          </SettingsFold>
          {devMode ? (
            <SettingsFold title="Layout and legacy" testId="settings-app-legacy">
              <GeneralSettingsPanel simple={false} embedded part="legacy" />
            </SettingsFold>
          ) : null}
        </>
      )}
    </SettingsPageContainer>
  );
}
