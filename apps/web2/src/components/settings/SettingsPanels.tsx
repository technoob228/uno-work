import { ArchiveIcon, ArchiveX } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Fragment, useCallback, useMemo, useState, type ReactNode } from "react";
import { UpdateEverythingDialog } from "../../updateEverything/UpdateEverythingDialog";
import { type DesktopUpdateChannel, type ScopedThreadRef } from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime";
import { DEFAULT_UNIFIED_SETTINGS, UNO_GATEWAY_BASE_URL } from "@t3tools/contracts/settings";
import { APP_BASE_NAME, APP_VERSION } from "../../branding";
import {
  canCheckForUpdate,
  getDesktopUpdateButtonTooltip,
  getDesktopUpdateInstallConfirmationMessage,
  isDesktopUpdateButtonDisabled,
  resolveDesktopUpdateButtonAction,
} from "../../components/desktopUpdate.logic";
import { isElectron } from "../../env";
import { useTheme } from "../../hooks/useTheme";
import { useFeatureFlag } from "../../hooks/useFeatureFlags";
import { useSettings, useUpdateSettings } from "../../hooks/useSettings";
import { useThreadActions } from "../../hooks/useThreadActions";
import {
  setDesktopUpdateStateQueryData,
  useDesktopUpdateState,
} from "../../lib/desktopUpdateReactQuery";
import { useDesktopUnoCodeInstallState } from "../../lib/desktopUnoCodeReactQuery";
import { ensureLocalApi, readLocalApi } from "../../localApi";
import { useShallow } from "zustand/react/shallow";
import {
  selectProjectsAcrossEnvironments,
  selectThreadShellsAcrossEnvironments,
  useStore,
} from "../../store";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { aiTimeNote, formatAiMinutes } from "../../account/aiHours";
import { samplesOnly } from "../../uno2/sampleData";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import {
  SIDEBAR_D_PRESETS,
  levelsForPreset,
  levelsLabel,
  presetOf,
  resolveGroupLevels,
} from "../sidebar/sidebarDView.logic";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { AppearanceLayoutSection } from "./AppearanceLayoutSection";
import { NotificationsSection } from "./NotificationsSection";
import { changedDeviceSettingLabels, deviceRestorePatch } from "./settingsRestore.logic";
import {
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { ProjectFavicon } from "../ProjectFavicon";
import { OFFICE_SOURCE_LABEL, OFFICE_SOURCE_URL } from "../office/officeLinks";

const THEME_OPTIONS = [
  {
    value: "system",
    label: "System",
  },
  {
    value: "light",
    label: "Light",
  },
  {
    value: "dark",
    label: "Dark",
  },
] as const;

const TIMESTAMP_FORMAT_LABELS = {
  locale: "System default",
  "12-hour": "12-hour",
  "24-hour": "24-hour",
} as const;

function AgentAutoUpdateRow() {
  const agentAutoUpdate = useSettings((s) => s.agentAutoUpdate);
  const { updateSettings } = useUpdateSettings();
  return (
    <SettingsRow
      title="Keep Claude and Codex up to date"
      description="New versions, and the new models in them, arrive on their own. Off, chats run the versions you installed. On Mac and Linux; on Windows, use Update."
      control={
        <Switch
          checked={agentAutoUpdate.enabled}
          onCheckedChange={(checked) =>
            updateSettings({ agentAutoUpdate: { enabled: Boolean(checked) } })
          }
          aria-label="Keep Claude and Codex up to date"
        />
      }
    />
  );
}

function UpdateEverythingRow() {
  const [open, setOpen] = useState(false);
  return (
    <SettingsRow
      title="Update everything"
      description="Uno Work and your agents on your computers. You choose which."
      control={
        <>
          <Button
            size="xs"
            variant="outline"
            data-testid="settings-update-everything"
            onClick={() => setOpen(true)}
          >
            Check
          </Button>
          {open ? <UpdateEverythingDialog open onOpenChange={setOpen} /> : null}
        </>
      }
    />
  );
}

function AboutVersionTitle() {
  return (
    <span className="inline-flex items-center gap-2">
      <span>Version</span>
      <code className="text-2xs font-medium text-muted-foreground">{APP_VERSION}</code>
    </span>
  );
}

function AboutVersionSection({ simple = false }: { simple?: boolean }) {
  const queryClient = useQueryClient();
  const updateStateQuery = useDesktopUpdateState();
  const [isChangingUpdateChannel, setIsChangingUpdateChannel] = useState(false);

  const updateState = updateStateQuery.data ?? null;
  const hasDesktopBridge = typeof window !== "undefined" && Boolean(window.desktopBridge);
  const selectedUpdateChannel = updateState?.channel ?? "latest";

  const handleUpdateChannelChange = useCallback(
    (channel: DesktopUpdateChannel) => {
      const bridge = window.desktopBridge;
      if (
        !bridge ||
        typeof bridge.setUpdateChannel !== "function" ||
        channel === selectedUpdateChannel
      ) {
        return;
      }

      setIsChangingUpdateChannel(true);
      void bridge
        .setUpdateChannel(channel)
        .then((state) => {
          setDesktopUpdateStateQueryData(queryClient, state);
        })
        .catch((error: unknown) => {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: "Could not change update track",
              description: error instanceof Error ? error.message : "Update track change failed.",
            }),
          );
        })
        .finally(() => {
          setIsChangingUpdateChannel(false);
        });
    },
    [queryClient, selectedUpdateChannel],
  );

  const handleButtonClick = useCallback(() => {
    const bridge = window.desktopBridge;
    if (!bridge) return;

    const action = updateState ? resolveDesktopUpdateButtonAction(updateState) : "none";

    if (action === "download") {
      void bridge
        .downloadUpdate()
        .then((result) => {
          setDesktopUpdateStateQueryData(queryClient, result.state);
        })
        .catch((error: unknown) => {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: "Could not download update",
              description: error instanceof Error ? error.message : "Download failed.",
            }),
          );
        });
      return;
    }

    if (action === "install") {
      const confirmed = window.confirm(
        getDesktopUpdateInstallConfirmationMessage(
          updateState ?? { availableVersion: null, downloadedVersion: null },
        ),
      );
      if (!confirmed) return;
      void bridge
        .installUpdate()
        .then((result) => {
          setDesktopUpdateStateQueryData(queryClient, result.state);
        })
        .catch((error: unknown) => {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: "Could not install update",
              description: error instanceof Error ? error.message : "Install failed.",
            }),
          );
        });
      return;
    }

    if (typeof bridge.checkForUpdate !== "function") return;
    void bridge
      .checkForUpdate()
      .then((result) => {
        setDesktopUpdateStateQueryData(queryClient, result.state);
        if (!result.checked) {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: "Could not check for updates",
              description:
                result.state.message ?? "Automatic updates are not available in this build.",
            }),
          );
        }
      })
      .catch((error: unknown) => {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Could not check for updates",
            description: error instanceof Error ? error.message : "Update check failed.",
          }),
        );
      });
  }, [queryClient, updateState]);

  const action = updateState ? resolveDesktopUpdateButtonAction(updateState) : "none";
  const buttonTooltip = updateState ? getDesktopUpdateButtonTooltip(updateState) : null;
  const buttonDisabled =
    action === "none"
      ? !canCheckForUpdate(updateState)
      : isDesktopUpdateButtonDisabled(updateState);

  const actionLabel: Record<string, string> = { download: "Download", install: "Install" };
  const statusLabel: Record<string, string> = {
    checking: "Checking…",
    downloading: "Downloading…",
    "up-to-date": "Up to Date",
  };
  const buttonLabel =
    actionLabel[action] ?? statusLabel[updateState?.status ?? ""] ?? "Check for Updates";
  const description =
    action === "download" || action === "install"
      ? "Update available."
      : "Current version of the application.";

  return (
    <>
      <SettingsRow
        title={<AboutVersionTitle />}
        description={description}
        control={
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="xs"
                  variant={action === "install" ? "default" : "outline"}
                  disabled={buttonDisabled}
                  onClick={handleButtonClick}
                >
                  {buttonLabel}
                </Button>
              }
            />
            {buttonTooltip ? <TooltipPopup>{buttonTooltip}</TooltipPopup> : null}
          </Tooltip>
        }
      />
      {simple ? null : (
        <SettingsRow
          title="Update track"
          description="Stable follows full releases. Nightly follows the nightly desktop channel and can switch back to stable immediately."
          control={
            <Select
              value={selectedUpdateChannel}
              onValueChange={(value) => {
                handleUpdateChannelChange(value as DesktopUpdateChannel);
              }}
            >
              <SelectTrigger
                className="w-full sm:w-40"
                aria-label="Update track"
                disabled={!hasDesktopBridge || isChangingUpdateChannel}
              >
                <SelectValue>
                  {selectedUpdateChannel === "nightly" ? "Nightly" : "Stable"}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                <SelectItem hideIndicator value="latest">
                  Stable
                </SelectItem>
                <SelectItem hideIndicator value="nightly">
                  Nightly
                </SelectItem>
              </SelectPopup>
            </Select>
          }
        />
      )}
    </>
  );
}

const UNO_CODE_PHASE_LABEL: Record<string, string> = {
  "fetching-release": "Fetching release…",
  downloading: "Downloading…",
  extracting: "Extracting…",
  verifying: "Verifying…",
  done: "Finishing…",
};

/**
 * Uno AI hours of the key's account (`GET /v1/ai/status`); null when the
 * gateway has none (404 on an older backend) — then only credits are shown.
 */
export function useGatewayAiHours(apiKey: string) {
  return useQuery({
    queryKey: ["uno-gateway-ai-status", apiKey],
    queryFn: async () => {
      if (samplesOnly()) return null;
      const response = await fetch(`${UNO_GATEWAY_BASE_URL}/ai/status`, {
        headers: { authorization: `Bearer ${apiKey}` },
      });
      if (!response.ok) return null;
      const body = (await response.json().catch(() => null)) as {
        readonly hours_left_minutes?: unknown;
        readonly unlimited?: unknown;
      } | null;
      if (body?.unlimited === true) return { unlimited: true, leftMinutes: null };
      return typeof body?.hours_left_minutes === "number"
        ? { unlimited: false, leftMinutes: body.hours_left_minutes }
        : null;
    },
    enabled: apiKey.length > 0 && !samplesOnly(),
    staleTime: 60_000,
    retry: false,
  });
}

export function UnoGatewayBalance({ apiKey }: { readonly apiKey: string }) {
  const inSamples = samplesOnly();
  const hours = useGatewayAiHours(apiKey).data ?? null;
  const query = useQuery({
    queryKey: ["uno-gateway-credits", apiKey],
    queryFn: async () => {
      if (samplesOnly()) return null;
      const response = await fetch(`${UNO_GATEWAY_BASE_URL}/credits`, {
        headers: { authorization: `Bearer ${apiKey}` },
      });
      if (!response.ok) {
        throw new Error(`credits request failed: ${response.status}`);
      }
      return (await response.json()) as {
        readonly llm_balance?: number;
        /** One wallet: AI is paid from `balance`; `llm_balance` = premium credit only. */
        readonly one_wallet?: boolean;
        readonly balance?: number;
      };
    },
    enabled: apiKey.length > 0 && !inSamples,
    staleTime: 60_000,
    retry: 1,
  });
  if (inSamples) return null;
  const oneWallet = query.data?.one_wallet === true;

  const topUpLink = (
    <a
      href={
        oneWallet
          ? "https://console.uno.place/billing?tab=payments"
          : "https://console.uno.place/llm"
      }
      target="_blank"
      rel="noopener noreferrer"
      className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
    >
      Top up ↗
    </a>
  );

  if (query.isPending) {
    return <span className="text-xs text-muted-foreground">Loading…</span>;
  }
  const hoursLabel = hours
    ? hours.unlimited || hours.leftMinutes === null
      ? "Unlimited AI"
      : `AI time ${formatAiMinutes(hours.leftMinutes)} left · never expires`
    : null;
  const hoursBlock = hoursLabel ? (
    <span className="flex max-w-72 flex-col gap-0.5">
      <span className="text-sm font-semibold tabular-nums">{hoursLabel}</span>
      {hours && hours.leftMinutes === 0 ? (
        <span className="text-xs text-muted-foreground" data-testid="ai-time-empty-note">
          {aiTimeNote(hours)}
        </span>
      ) : null}
    </span>
  ) : null;
  if (oneWallet && typeof query.data?.balance === "number") {
    return (
      <span className="flex items-center gap-2">
        {hoursBlock}
        <span
          className={cn(
            "tabular-nums",
            hoursLabel ? "text-xs text-muted-foreground" : "text-sm font-semibold",
          )}
        >
          Balance ${query.data.balance.toFixed(2)}
        </span>
        {topUpLink}
      </span>
    );
  }
  if (query.isError || typeof query.data?.llm_balance !== "number") {
    return hoursLabel ? (
      <span className="flex items-center gap-2">
        {hoursBlock}
        {topUpLink}
      </span>
    ) : (
      topUpLink
    );
  }
  return (
    <span className="flex items-center gap-2">
      {hoursBlock}
      {!hoursLabel || query.data.llm_balance > 0 ? (
        <span
          className={cn(
            "tabular-nums",
            hoursLabel ? "text-xs text-muted-foreground" : "text-sm font-semibold",
          )}
        >
          ${query.data.llm_balance.toFixed(2)}
          {hoursLabel ? " premium credit" : ""}
        </span>
      ) : null}
      {topUpLink}
    </span>
  );
}

function UnoCodeInstallSection() {
  const stateQuery = useDesktopUnoCodeInstallState();
  const state = stateQuery.data ?? null;
  const [isRetrying, setIsRetrying] = useState(false);

  const handleRetry = useCallback(() => {
    const bridge = window.desktopBridge;
    if (!bridge || typeof bridge.retryUnoCodeInstall !== "function") return;
    setIsRetrying(true);
    void bridge
      .retryUnoCodeInstall()
      .catch((error: unknown) => {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Could not start install",
            description: error instanceof Error ? error.message : "Install request failed.",
          }),
        );
      })
      .finally(() => {
        setIsRetrying(false);
      });
  }, []);

  const status = state?.status ?? "idle";

  let description: string;
  let statusNode: React.ReactNode = null;
  let control: React.ReactNode = null;

  if (status === "installed" && state?.status === "installed") {
    description = "The Uno agent is ready.";
    statusNode = (
      <>
        <span className="font-mono tabular-nums">v{state.version}</span>
        <span className="block break-all font-mono text-2xs text-muted-foreground/80">
          {state.binaryPath}
        </span>
      </>
    );
  } else if (status === "installing" && state?.status === "installing") {
    const percent =
      typeof state.percent === "number" ? Math.max(0, Math.min(100, state.percent)) : null;
    const phaseLabel = UNO_CODE_PHASE_LABEL[state.phase] ?? "Installing…";
    description = "Setting up the Uno agent in the background.";
    statusNode = (
      <span>
        {phaseLabel}
        {percent !== null ? ` ${percent}%` : null}
      </span>
    );
  } else if (status === "failed" && state?.status === "failed") {
    description = state.willRetry
      ? "Install failed — retrying automatically. You can also retry now."
      : "Install failed. You can retry below.";
    statusNode = (
      <span className="text-destructive">
        {state.error}
        {state.willRetry ? (
          <span className="mt-0.5 block text-2xs text-muted-foreground">
            Automatic retry scheduled.
          </span>
        ) : null}
      </span>
    );
    control = (
      <Button size="xs" variant="outline" disabled={isRetrying} onClick={handleRetry}>
        {isRetrying ? "Starting…" : "Retry"}
      </Button>
    );
  } else {
    description = "Not installed yet. It is fetched in the background on first launch.";
    control = (
      <Button size="xs" variant="outline" disabled={isRetrying} onClick={handleRetry}>
        {isRetrying ? "Starting…" : "Install now"}
      </Button>
    );
  }

  return (
    <SettingsRow title="Uno Code" description={description} status={statusNode} control={control} />
  );
}

export function useSettingsRestore(onRestored?: () => void) {
  const { theme, setTheme } = useTheme();
  const settings = useSettings();
  const { updateSettings } = useUpdateSettings();

  // Device preferences only (01.10): the old reset also sent the machine its
  // defaults — `uno.apiKey: ""`, `pins: []`, `setup: {}`… See
  // settingsRestore.logic.ts.
  const changedSettingLabels = useMemo(
    () => changedDeviceSettingLabels(settings, theme),
    [settings, theme],
  );

  const restoreDefaults = useCallback(async () => {
    if (changedSettingLabels.length === 0) return;
    const api = readLocalApi();
    const confirmed = await (api ?? ensureLocalApi()).dialogs.confirm(
      [
        "Restore default settings for this app?",
        `This will reset: ${changedSettingLabels.join(", ")}.`,
      ].join("\n"),
    );
    if (!confirmed) return;

    setTheme("system");
    void updateSettings(deviceRestorePatch());
    onRestored?.();
  }, [changedSettingLabels, onRestored, setTheme, updateSettings]);

  return {
    changedSettingLabels,
    restoreDefaults,
  };
}

/**
 * App → General. `simple` (Settings → General without Dev mode)
 * leaves out what only developers change: diff defaults, the task panel,
 * the layout options, the update track, Uno Code and the Office source link.
 */
/** "Chats from all computers" and "Group by computer" (with Labs "Sidebar view menu"). */
function ComputerChatsRows() {
  const settings = useSettings();
  const sidebarLevels = resolveGroupLevels(settings.sidebarGroupLevels);
  const { updateSettings } = useUpdateSettings();
  return (
    <>
      {/* A space per computer shows one computer's chats only — these two don't apply. */}
      {settings.computerSpaces ? null : (
        <SettingsRow
          title="Chats from all computers"
          description="Show the chats of every computer you use in one sidebar. A project on another computer gets its computer's badge."
          resetAction={
            settings.sidebarEnvironmentScope !==
            DEFAULT_UNIFIED_SETTINGS.sidebarEnvironmentScope ? (
              <SettingResetButton
                label="computers in the sidebar"
                onClick={() =>
                  updateSettings({
                    sidebarEnvironmentScope: DEFAULT_UNIFIED_SETTINGS.sidebarEnvironmentScope,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              checked={settings.sidebarEnvironmentScope === "all"}
              onCheckedChange={(checked) =>
                updateSettings({ sidebarEnvironmentScope: checked ? "all" : "active" })
              }
              aria-label="Chats from all computers"
              data-testid="settings-sidebar-all-computers"
            />
          }
        />
      )}

      {!settings.computerSpaces && settings.sidebarEnvironmentScope === "all" ? (
        <SettingsRow
          title="Group by computer"
          description="Each computer gets its own heading in the sidebar, with its chats inside."
          control={
            <Switch
              checked={sidebarLevels[0] === "computer"}
              onCheckedChange={(checked) =>
                updateSettings({
                  sidebarGroupLevels: checked
                    ? ["computer", ...sidebarLevels.filter((level) => level !== "computer")]
                    : sidebarLevels.filter((level) => level !== "computer"),
                })
              }
              aria-label="Group by computer"
              data-testid="settings-sidebar-group-by-computer"
            />
          }
        />
      ) : null}
    </>
  );
}

/** "A separate space for each computer". */
function ComputerSpacesRow() {
  const settings = useSettings();
  const { updateSettings } = useUpdateSettings();
  return (
    <>
      {/* Several computers (Misha 28.10): a space per computer, off by default. */}
      <SettingsRow
        title="A separate space for each computer"
        description="On: each computer is its own space — its chats, apps, Home and Inbox, nothing from the others. Switch spaces in the strip on the left or the computers chip at the top right. Off: everything together, every computer at a glance at the top right."
        resetAction={
          settings.computerSpaces !== DEFAULT_UNIFIED_SETTINGS.computerSpaces ? (
            <SettingResetButton
              label="computer spaces"
              onClick={() =>
                updateSettings({ computerSpaces: DEFAULT_UNIFIED_SETTINGS.computerSpaces })
              }
            />
          ) : null
        }
        control={
          <Switch
            checked={settings.computerSpaces}
            onCheckedChange={(checked) => updateSettings({ computerSpaces: Boolean(checked) })}
            aria-label="A separate space for each computer"
            data-testid="settings-computer-spaces"
          />
        }
      />
    </>
  );
}

/**
 * How several computers show up in the sidebar. Work 2.0 keeps these with the
 * computers (Settings → Computers, folded) rather than in App → General.
 */
export function ComputerSidebarSettingsRows() {
  const sidebarViewMenu = useFeatureFlag("sidebarViewMenu");
  return (
    <>
      {sidebarViewMenu ? <ComputerChatsRows /> : null}
      <ComputerSpacesRow />
    </>
  );
}

/**
 * Work 2.0 App → General shows the panel in parts: what everyone needs up
 * front (`essentials`: theme, notifications, version), the rest folded
 * (`chats`: sidebar view and chat confirmations; `legacy`: layout and legacy,
 * dev mode only). Without `part` (v1) — the whole panel, as before.
 */
export type GeneralSettingsPart = "essentials" | "chats" | "legacy";

export function GeneralSettingsPanel({
  simple = false,
  before,
  embedded = false,
  part,
}: {
  simple?: boolean;
  /** Sections shown above General. Signing out lives on Settings → Account (09.12). */
  before?: ReactNode;
  /** Inside another Settings page (Work 2.0 App → General): no own page container. */
  embedded?: boolean;
  /** Work 2.0 only: one part of the panel (see `GeneralSettingsPart`). */
  part?: GeneralSettingsPart;
} = {}) {
  const { theme, setTheme } = useTheme();
  const settings = useSettings();
  const sidebarLevels = resolveGroupLevels(settings.sidebarGroupLevels);
  // Labs "Sidebar view menu": Sidebar view / Chats from all computers / Group
  // by computer; off — the 0.0.137 "Inbox sidebar" switch.
  const sidebarViewMenu = useFeatureFlag("sidebarViewMenu");
  const { updateSettings } = useUpdateSettings();
  const navigate = useNavigate();

  // Work 2.0 has no v1 start screen or full setup to go back to.
  const unoWorkV2 = useFeatureFlag("unoWorkV2");
  const Page = embedded ? Fragment : SettingsPageContainer;
  const showEssentials = part === undefined || part === "essentials";
  const showLegacy = !simple && (part === undefined || part === "legacy");
  const themeRow = (
    <SettingsRow
      title="Theme"
      description={`Choose how ${APP_BASE_NAME} looks across the app.`}
      resetAction={
        theme !== "system" ? (
          <SettingResetButton label="theme" onClick={() => setTheme("system")} />
        ) : null
      }
      control={
        <Select
          value={theme}
          onValueChange={(value) => {
            if (value === "system" || value === "light" || value === "dark") {
              setTheme(value);
            }
          }}
        >
          <SelectTrigger className="w-full sm:w-40" aria-label="Theme preference">
            <SelectValue>
              {THEME_OPTIONS.find((option) => option.value === theme)?.label ?? "System"}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {THEME_OPTIONS.map((option) => (
              <SelectItem hideIndicator key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );

  if (part === "essentials") {
    return (
      <Page>
        {before}
        {/* Theme lives in Appearance → Mode (night QA 18.12: one setting, one place). */}
        <NotificationsSection />
        <AboutSection simple={simple} />
      </Page>
    );
  }

  if (part === "legacy") {
    return showLegacy ? (
      <Page>
        <LayoutAndLegacySections />
      </Page>
    ) : null;
  }

  return (
    <Page>
      {before}
      <SettingsSection title={part === "chats" ? "Chats" : "General"}>
        {unoWorkV2 || !showEssentials ? null : (
          <>
            <SettingsRow
              title="Start screen"
              description="Pick what you want to do again: assistant, website, bot, your agent, server."
              control={
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    updateSettings({ onboardingCompleted: false });
                    void navigate({ to: "/onboarding" });
                  }}
                >
                  Show again
                </Button>
              }
            />
            <SettingsRow
              title="Full setup"
              description="Default AI, instructions, skills, connectors, Telegram and Slack, your files."
              control={
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => void navigate({ to: "/setup", search: { step: "ai" } })}
                >
                  Open
                </Button>
              }
            />
          </>
        )}

        {showEssentials ? themeRow : null}

        {sidebarViewMenu ? (
          <>
            <SettingsRow
              title="Sidebar view"
              description="How chats are laid out in the sidebar: By project — folders with their chats; One list — newest first; By status — what needs you first."
              resetAction={
                settings.sidebarGroupLevels !== null ? (
                  <SettingResetButton
                    label="sidebar view"
                    onClick={() =>
                      updateSettings({ sidebarGroupLevels: null, sidebarInboxMode: false })
                    }
                  />
                ) : null
              }
              control={
                <Select
                  value={presetOf(sidebarLevels) ?? "custom"}
                  onValueChange={(value) => {
                    if (value === "projects" || value === "list" || value === "inbox") {
                      updateSettings({
                        sidebarGroupLevels: levelsForPreset(value, sidebarLevels[0] === "computer"),
                      });
                    }
                  }}
                >
                  <SelectTrigger
                    className="w-full sm:w-40"
                    aria-label="Sidebar view"
                    data-testid="settings-sidebar-view"
                  >
                    <SelectValue>
                      {SIDEBAR_D_PRESETS.find((option) => option.id === presetOf(sidebarLevels))
                        ?.label ?? levelsLabel(sidebarLevels)}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="end" alignItemWithTrigger={false}>
                    {SIDEBAR_D_PRESETS.map((option) => (
                      <SelectItem hideIndicator key={option.id} value={option.id}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              }
            />

            {unoWorkV2 ? null : <ComputerChatsRows />}
          </>
        ) : (
          // Labs "Sidebar view menu" off — the 0.0.137 switch.
          <SettingsRow
            title="Inbox sidebar"
            description="On: chats in the sidebar are grouped by status — Needs you, Ready, Working, Snoozed. Off (classic): your projects are always in the sidebar, with their chats."
            resetAction={
              settings.sidebarInboxMode !== DEFAULT_UNIFIED_SETTINGS.sidebarInboxMode ? (
                <SettingResetButton
                  label="sidebar mode"
                  onClick={() =>
                    updateSettings({ sidebarInboxMode: DEFAULT_UNIFIED_SETTINGS.sidebarInboxMode })
                  }
                />
              ) : null
            }
            control={
              <Switch
                checked={settings.sidebarInboxMode}
                onCheckedChange={(checked) =>
                  updateSettings({ sidebarInboxMode: Boolean(checked) })
                }
                aria-label="Inbox sidebar"
                data-testid="settings-sidebar-inbox"
              />
            }
          />
        )}

        {/* Work 2.0: these live in Settings → Computers (`ComputerSidebarSettingsRows`). */}
        {unoWorkV2 ? null : <ComputerSpacesRow />}

        <SettingsRow
          title="Hide working chats"
          description="In the sidebar's view by status, chats an agent is working on stay out of the way. The open chat and chats waiting for you still show."
          resetAction={
            settings.sidebarHideWorkingChats !==
            DEFAULT_UNIFIED_SETTINGS.sidebarHideWorkingChats ? (
              <SettingResetButton
                label="working chats"
                onClick={() =>
                  updateSettings({
                    sidebarHideWorkingChats: DEFAULT_UNIFIED_SETTINGS.sidebarHideWorkingChats,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              checked={settings.sidebarHideWorkingChats}
              onCheckedChange={(checked) =>
                updateSettings({ sidebarHideWorkingChats: Boolean(checked) })
              }
              aria-label="Hide working chats"
              data-testid="settings-sidebar-hide-working"
            />
          }
        />

        <SettingsRow
          title="Time format"
          description="System default follows your browser or OS clock preference."
          resetAction={
            settings.timestampFormat !== DEFAULT_UNIFIED_SETTINGS.timestampFormat ? (
              <SettingResetButton
                label="time format"
                onClick={() =>
                  updateSettings({
                    timestampFormat: DEFAULT_UNIFIED_SETTINGS.timestampFormat,
                  })
                }
              />
            ) : null
          }
          control={
            <Select
              value={settings.timestampFormat}
              onValueChange={(value) => {
                if (value === "locale" || value === "12-hour" || value === "24-hour") {
                  updateSettings({ timestampFormat: value });
                }
              }}
            >
              <SelectTrigger className="w-full sm:w-40" aria-label="Timestamp format">
                <SelectValue>{TIMESTAMP_FORMAT_LABELS[settings.timestampFormat]}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                <SelectItem hideIndicator value="locale">
                  {TIMESTAMP_FORMAT_LABELS.locale}
                </SelectItem>
                <SelectItem hideIndicator value="12-hour">
                  {TIMESTAMP_FORMAT_LABELS["12-hour"]}
                </SelectItem>
                <SelectItem hideIndicator value="24-hour">
                  {TIMESTAMP_FORMAT_LABELS["24-hour"]}
                </SelectItem>
              </SelectPopup>
            </Select>
          }
        />

        {simple ? null : (
          <>
            <SettingsRow
              title="Diff line wrapping"
              description="Set the default wrap state when the diff panel opens."
              resetAction={
                settings.diffWordWrap !== DEFAULT_UNIFIED_SETTINGS.diffWordWrap ? (
                  <SettingResetButton
                    label="diff line wrapping"
                    onClick={() =>
                      updateSettings({
                        diffWordWrap: DEFAULT_UNIFIED_SETTINGS.diffWordWrap,
                      })
                    }
                  />
                ) : null
              }
              control={
                <Switch
                  checked={settings.diffWordWrap}
                  onCheckedChange={(checked) => updateSettings({ diffWordWrap: Boolean(checked) })}
                  aria-label="Wrap diff lines by default"
                />
              }
            />

            <SettingsRow
              title="Hide whitespace changes"
              description="Set whether the diff panel ignores whitespace-only edits by default."
              resetAction={
                settings.diffIgnoreWhitespace !== DEFAULT_UNIFIED_SETTINGS.diffIgnoreWhitespace ? (
                  <SettingResetButton
                    label="diff whitespace changes"
                    onClick={() =>
                      updateSettings({
                        diffIgnoreWhitespace: DEFAULT_UNIFIED_SETTINGS.diffIgnoreWhitespace,
                      })
                    }
                  />
                ) : null
              }
              control={
                <Switch
                  checked={settings.diffIgnoreWhitespace}
                  onCheckedChange={(checked) =>
                    updateSettings({ diffIgnoreWhitespace: Boolean(checked) })
                  }
                  aria-label="Hide whitespace changes by default"
                />
              }
            />

            <SettingsRow
              title="Auto-open task panel"
              description="Open the plan and task tab in the right panel automatically when steps appear."
              resetAction={
                settings.autoOpenPlanSidebar !== DEFAULT_UNIFIED_SETTINGS.autoOpenPlanSidebar ? (
                  <SettingResetButton
                    label="auto-open task panel"
                    onClick={() =>
                      updateSettings({
                        autoOpenPlanSidebar: DEFAULT_UNIFIED_SETTINGS.autoOpenPlanSidebar,
                      })
                    }
                  />
                ) : null
              }
              control={
                <Switch
                  checked={settings.autoOpenPlanSidebar}
                  onCheckedChange={(checked) =>
                    updateSettings({ autoOpenPlanSidebar: Boolean(checked) })
                  }
                  aria-label="Open the task panel automatically"
                />
              }
            />
          </>
        )}

        <SettingsRow
          title="Archive confirmation"
          description="Require a second click on the inline archive action before a chat is archived."
          resetAction={
            settings.confirmThreadArchive !== DEFAULT_UNIFIED_SETTINGS.confirmThreadArchive ? (
              <SettingResetButton
                label="archive confirmation"
                onClick={() =>
                  updateSettings({
                    confirmThreadArchive: DEFAULT_UNIFIED_SETTINGS.confirmThreadArchive,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              checked={settings.confirmThreadArchive}
              onCheckedChange={(checked) =>
                updateSettings({ confirmThreadArchive: Boolean(checked) })
              }
              aria-label="Confirm chat archiving"
            />
          }
        />

        <SettingsRow
          title="Delete confirmation"
          description="Ask before deleting a chat and its history."
          resetAction={
            settings.confirmThreadDelete !== DEFAULT_UNIFIED_SETTINGS.confirmThreadDelete ? (
              <SettingResetButton
                label="delete confirmation"
                onClick={() =>
                  updateSettings({
                    confirmThreadDelete: DEFAULT_UNIFIED_SETTINGS.confirmThreadDelete,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              checked={settings.confirmThreadDelete}
              onCheckedChange={(checked) =>
                updateSettings({ confirmThreadDelete: Boolean(checked) })
              }
              aria-label="Confirm chat deletion"
            />
          }
        />
      </SettingsSection>

      {part === undefined ? (
        <>
          {showLegacy ? <AppearanceLayoutSection /> : null}
          <NotificationsSection />
          {showLegacy ? <LegacySection /> : null}
          <AboutSection simple={simple} />
        </>
      ) : null}
    </Page>
  );
}

/** Layout and the legacy switches (dev mode; Work 2.0 folds them). */
function LayoutAndLegacySections() {
  return (
    <>
      <AppearanceLayoutSection />
      <LegacySection />
    </>
  );
}

function LegacySection() {
  const settings = useSettings();
  const { updateSettings } = useUpdateSettings();
  return (
    <SettingsSection title="Legacy">
      <SettingsRow
        title="Plan mode (legacy)"
        description="Brings back the Build/Plan switch in the message box, the /plan and /default commands and Shift+Tab. Off — every chat just does the work."
        resetAction={
          settings.planModeEnabled !== DEFAULT_UNIFIED_SETTINGS.planModeEnabled ? (
            <SettingResetButton
              label="plan mode"
              onClick={() =>
                updateSettings({ planModeEnabled: DEFAULT_UNIFIED_SETTINGS.planModeEnabled })
              }
            />
          ) : null
        }
        control={
          <Switch
            checked={settings.planModeEnabled}
            onCheckedChange={(checked) => updateSettings({ planModeEnabled: Boolean(checked) })}
            aria-label="Plan mode (legacy)"
          />
        }
      />
    </SettingsSection>
  );
}

/** Version, updates and (dev mode) the Office editor's source. */
function AboutSection({ simple }: { simple: boolean }) {
  return (
    <SettingsSection title="About">
      {isElectron ? (
        <AboutVersionSection simple={simple} />
      ) : (
        <SettingsRow
          title={<AboutVersionTitle />}
          description="Current version of the application."
        />
      )}
      <UpdateEverythingRow />
      <AgentAutoUpdateRow />
      {isElectron && !simple ? <UnoCodeInstallSection /> : null}
      {simple ? null : (
        <>
          <SettingsRow
            title="Office editor"
            description="Word, Excel and PowerPoint files open in ONLYOFFICE, which is AGPL-3.0. Our changes to it are published."
            control={
              <a
                href={OFFICE_SOURCE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="text-sm text-primary underline-offset-4 hover:underline"
                data-testid="about-office-source"
              >
                {OFFICE_SOURCE_LABEL}
              </a>
            }
          />
        </>
      )}
    </SettingsSection>
  );
}

export function ArchivedThreadsPanel() {
  const projects = useStore(useShallow(selectProjectsAcrossEnvironments));
  const threads = useStore(useShallow(selectThreadShellsAcrossEnvironments));
  const { unarchiveThread, confirmAndDeleteThread } = useThreadActions();
  const archivedGroups = useMemo(() => {
    return projects
      .map((project) => ({
        project,
        threads: threads
          .filter((thread) => thread.projectId === project.id && thread.archivedAt !== null)
          .toSorted((left, right) => {
            const leftKey = left.archivedAt ?? left.createdAt;
            const rightKey = right.archivedAt ?? right.createdAt;
            return rightKey.localeCompare(leftKey) || right.id.localeCompare(left.id);
          }),
      }))
      .filter((group) => group.threads.length > 0);
  }, [projects, threads]);

  const handleArchivedThreadContextMenu = useCallback(
    async (threadRef: ScopedThreadRef, position: { x: number; y: number }) => {
      const api = readLocalApi();
      if (!api) return;
      const clicked = await api.contextMenu.show(
        [
          { id: "unarchive", label: "Unarchive" },
          { id: "delete", label: "Delete", destructive: true },
        ],
        position,
      );

      if (clicked === "unarchive") {
        try {
          await unarchiveThread(threadRef);
        } catch (error) {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: "Failed to unarchive chat",
              description: error instanceof Error ? error.message : "An error occurred.",
            }),
          );
        }
        return;
      }

      if (clicked === "delete") {
        await confirmAndDeleteThread(threadRef);
      }
    },
    [confirmAndDeleteThread, unarchiveThread],
  );

  return (
    <SettingsPageContainer>
      {archivedGroups.length === 0 ? (
        <SettingsSection title="Archived chats">
          <Empty className="min-h-88">
            <EmptyMedia variant="icon">
              <ArchiveIcon />
            </EmptyMedia>
            <EmptyHeader>
              <EmptyTitle>No archived chats</EmptyTitle>
              <EmptyDescription>Archived chats will appear here.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        </SettingsSection>
      ) : (
        archivedGroups.map(({ project, threads: projectThreads }) => (
          <SettingsSection
            key={project.id}
            title={project.name}
            icon={<ProjectFavicon environmentId={project.environmentId} cwd={project.cwd} />}
          >
            {projectThreads.map((thread) => (
              <div
                key={thread.id}
                className="flex items-center justify-between gap-3 border-t border-border px-4 py-3 first:border-t-0 sm:px-5"
                onContextMenu={(event) => {
                  event.preventDefault();
                  void handleArchivedThreadContextMenu(
                    scopeThreadRef(thread.environmentId, thread.id),
                    {
                      x: event.clientX,
                      y: event.clientY,
                    },
                  );
                }}
              >
                <div className="min-w-0 flex-1">
                  <h3 className="truncate text-sm font-medium text-foreground">{thread.title}</h3>
                  <p className="text-xs text-muted-foreground">
                    Archived {formatRelativeTimeLabel(thread.archivedAt ?? thread.createdAt)}
                    {" \u00b7 Created "}
                    {formatRelativeTimeLabel(thread.createdAt)}
                  </p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 shrink-0 cursor-pointer gap-1.5 px-2.5"
                  onClick={() =>
                    void unarchiveThread(scopeThreadRef(thread.environmentId, thread.id)).catch(
                      (error) => {
                        toastManager.add(
                          stackedThreadToast({
                            type: "error",
                            title: "Failed to unarchive chat",
                            description:
                              error instanceof Error ? error.message : "An error occurred.",
                          }),
                        );
                      },
                    )
                  }
                >
                  <ArchiveX className="size-3.5" />
                  <span>Unarchive</span>
                </Button>
              </div>
            ))}
          </SettingsSection>
        ))
      )}
    </SettingsPageContainer>
  );
}
