/**
 * Settings in five (simplification 01.10): Account & plan, AI, Assistants &
 * phone, Computer, Developer. They are made of the pieces the old pages
 * already had; the old pages are all still there and come back in the nav
 * with Dev mode (Settings → Developer).
 */
import { WhereAgentsRunSection } from "../computersLifecycle/WhereAgentsRun";
import { useNavigate, useSearch } from "@tanstack/react-router";
import {
  ArchiveIcon,
  BotIcon,
  CheckCircle2Icon,
  ChevronRightIcon,
  FolderKanbanIcon,
  LayersIcon,
  LockIcon,
  PlugIcon,
  SmartphoneIcon,
  TerminalSquareIcon,
} from "lucide-react";
import {
  defaultInstanceIdForDriver,
  type EnvironmentId,
  ProviderDriverKind,
  type ProviderInstanceConfig,
} from "@t3tools/contracts";
import { useEffect, useState, type ReactNode } from "react";

import { useAssistantChannels } from "../../assistant/useAssistantChannels";
import { setDevMode, useDevMode } from "../../devMode";
import { isElectron } from "../../env";
import {
  refreshEnvironmentProviders,
  useEnvironmentSettings,
  useUpdateEnvironmentSettings,
} from "../../environments/settings/serverSettings";
import { useMachineRows } from "../../hooks/useMachineRows";
import { isWebApp } from "../../webMode";
import { ConnectChannelDialog, type ConnectChannel } from "../assistant/ConnectChannelDialog";
import { useTeamShown } from "../assistants/useAssistantTeam";
import { DefaultModelRoles } from "./DefaultModelRoles";
import { NewChatAccessRow, NewChatModelRow } from "./NewChatDefaultsRows";
import { PromptSuggestionsRow } from "./PromptSuggestionsRow";
import { useSettingsScope, useSettingsTargetMachine } from "./SettingsScopeContext";
import { ProviderSetupPane } from "../chat/ProviderSetupPane";
import { resolveProviderPaneKind } from "../chat/modelPickerProviderPane";
import { EconomyCard, useComputerEconomy } from "../computer/EconomyControl";
import { useHomeModelPicker } from "../computer/home/HomeComposer";
import { OpenCodeKeyForm } from "../harness/OpenCodeKeyForm";
import { useHarnessSetup } from "../harness/useHarnessSetup";
import { runsOnUnoAi } from "../harness/harnessSetupState";
import { subscriptionActionLabel, subscriptionRowState } from "./simpleSubscriptionRow.logic";
import { unoCreditsAllowed, unoCreditsHarnessLabel } from "../chat/unoCreditsChoice.logic";
import { SlackBrandMark, TelegramMark } from "../setup/brandMarks";
import { Button } from "../ui/button";
import { QRCodeSvg } from "../ui/qr-code";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { AccountSettings } from "./AccountSettings";
import { AiSubNav, type AiSettingsTab } from "./AiSubNav";
import { AiProviderKeysSection } from "./AiProviderKeysSection";
import { AskBeforeRow } from "./AskBeforeRow";
import { AiPlansSection } from "./AiPlansSection";
import { ComputersSubNav } from "./ComputersSubNav";
import { HarnessesSettingsPanel } from "./HarnessesSettingsPanel";
import { MultipleAccountsRows } from "./MultipleAccounts";
import { ChatCopiesCleanupSection } from "./ChatCopiesCleanup";
import { DeveloperAppPreferencesSections, UnoGatewayBalance } from "./SettingsPanels";
import { buildProviderInstanceUpdatePatch } from "./SettingsPanels.logic";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { UnoAgentAccessRow } from "./UnoAgentAccessRow";
import { ChatRequestsSettingsSection } from "./ChatRequestsSettings";
import { securityRowDescription } from "./security/protectionStatus";
import { useProtectionStatus } from "./security/useProtection";
import { showHarnessUpFront } from "../../secondaryHarnesses";

/** Where Uno Work opens in a phone's browser. */
const PHONE_WORK_URL = "https://app.uno4.work";

function useUnoKey(environmentId: EnvironmentId | null): string {
  return useEnvironmentSettings(environmentId)?.uno?.apiKey ?? "";
}

function LinkRow({
  icon,
  title,
  description,
  onClick,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full cursor-pointer items-center gap-3 border-t border-border/60 px-4 py-3.5 text-left transition-colors first:border-t-0 hover:bg-accent/40 sm:px-5"
    >
      <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground [&_svg]:size-4">
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[13px] font-semibold">{title}</span>
        <span className="block text-xs text-muted-foreground/80">{description}</span>
      </span>
      <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground/60" />
    </button>
  );
}

// ── Account ──────────────────────────────────────────────────────────

export function AccountPlanSettings() {
  return <AccountSettings />;
}

// ── AI ───────────────────────────────────────────────────────────────

/**
 * The agents a person can use, as rows of Settings → AI. Claude, ChatGPT and
 * Antigravity, Gemini and Grok sign in here (their own account); OpenCode and Cursor are installed
 * here and take a key or a terminal login. Anything else is a custom harness.
 * Gemini CLI waits under "More agents" until it is signed in: for Gemini,
 * Antigravity is the one to see (secondaryHarnesses.ts, 09.12).
 */
const AGENTS = [
  {
    driver: "claudeAgent",
    label: "Claude",
    plans: "Claude Pro or Max",
    description: "Claude Code on your Claude Pro or Max subscription",
  },
  {
    driver: "codex",
    label: "ChatGPT",
    plans: "ChatGPT Plus or Pro",
    description: "Codex on your ChatGPT Plus or Pro subscription",
  },
  {
    driver: "antigravity",
    label: "Antigravity",
    plans: "a Google account or a Gemini API key",
    description:
      "Gemini, the recommended way: Google's Antigravity agent. Uses the Antigravity already signed in on this computer, or your Google account (free tier, Google AI Pro or Ultra), or a Gemini API key",
  },
  {
    driver: "gemini",
    label: "Gemini CLI",
    plans: "a Google account or a Gemini API key",
    description:
      "Google's older open-source Gemini CLI. Only if you need it in particular: for Gemini, Antigravity above is the main choice",
  },
  {
    driver: "grok",
    label: "Grok",
    plans: "an xAI account or an xAI API key",
    description: "xAI's Grok CLI on your grok.com account or an xAI API key",
  },
  {
    driver: "opencode",
    label: "OpenCode",
    plans: null,
    description:
      "The open-source agent. On a computer signed in to Uno it runs on Uno AI as soon as it is installed; or add your own key, or sign in via Terminal (opencode auth login).",
  },
  {
    driver: "cursor",
    label: "Cursor",
    plans: null,
    description:
      "Cursor's agent on your Cursor subscription. Turn it on, install it, then sign in via Terminal (agent login).",
  },
] as const;

/** While a row waits for a sign-in, re-check the computer this often. */
const AGENTS_RECHECK_MS = 10_000;

export function AiSettings() {
  const navigate = useNavigate();
  const devMode = useDevMode();
  const { singleComputer, allEnvironments } = useSettingsScope();
  // The computer picked in the menu above, not always this one.
  const { environmentId, isCloud } = useSettingsTargetMachine();
  const activeComputerLabel =
    allEnvironments.find((entry) => entry.environmentId === environmentId)?.label ??
    "this computer";
  const apiKey = useUnoKey(environmentId);
  const picker = useHomeModelPicker(environmentId);
  const setup = useHarnessSetup(environmentId);
  const [open, setOpen] = useState<string | null>(null);
  const [showMoreAgents, setShowMoreAgents] = useState(false);
  const [signingOut, setSigningOut] = useState<string | null>(null);
  const [signOutError, setSignOutError] = useState<{
    readonly driver: string;
    readonly message: string;
  } | null>(null);
  const serverSettings = useEnvironmentSettings(environmentId);
  const { updateSettings: updateEnvironmentSettings } = useUpdateEnvironmentSettings(environmentId);
  const [turningOn, setTurningOn] = useState<string | null>(null);
  // Cursor ships switched off: the row turns it on, then offers Install / Connect.
  const turnOn = async (driverName: string) => {
    if (!environmentId || !serverSettings) return;
    const driver = ProviderDriverKind.make(driverName);
    const instanceId = defaultInstanceIdForDriver(driver);
    const legacy = (serverSettings.providers as Record<string, { readonly enabled: boolean }>)[
      driverName
    ];
    const existing: ProviderInstanceConfig = serverSettings.providerInstances?.[instanceId] ?? {
      driver,
      enabled: legacy?.enabled ?? false,
      config: legacy,
    };
    setTurningOn(driverName);
    try {
      await updateEnvironmentSettings(
        buildProviderInstanceUpdatePatch({
          settings: serverSettings,
          instanceId,
          instance: { ...existing, enabled: true },
          driver,
          isDefault: true,
        }),
      );
      await refreshEnvironmentProviders(environmentId, instanceId);
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Couldn't turn the agent on",
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setTurningOn(null);
    }
  };

  const agents = AGENTS.map((agent) => {
    const entry =
      picker.instanceEntries.find(
        (candidate) => candidate.driverKind === agent.driver && candidate.isDefault,
      ) ?? picker.instanceEntries.find((candidate) => candidate.driverKind === agent.driver);
    const row = subscriptionRowState({
      kind: entry ? resolveProviderPaneKind(entry) : "blocked",
      onUnoAi: entry ? runsOnUnoAi(entry.snapshot) : false,
      accountLabel: entry?.snapshot.auth.label ?? null,
      email: entry?.snapshot.auth.email ?? null,
      authType: entry?.snapshot.auth.type ?? null,
    });
    return { agent, entry, row };
  });

  const moreAgents = agents.filter(
    ({ agent, row }) =>
      !showHarnessUpFront({ driver: agent.driver, inUse: row.state === "connected" }),
  );
  const shownAgents = agents.filter(
    (item) => showMoreAgents || open === item.agent.driver || !moreAgents.includes(item),
  );

  // Signed in from a terminal, or the sign-in page was closed: the computer
  // knows first. While a row still asks for a sign-in, ask it again every few
  // seconds and whenever the window comes back — not on the 5-minute schedule.
  const waitsForSignIn = agents.some(({ row }) => row.paneKind === "signin");
  useEffect(() => {
    if (!environmentId || !waitsForSignIn) return;
    const recheck = () => {
      if (document.visibilityState !== "visible") return;
      void refreshEnvironmentProviders(environmentId).catch(() => {});
    };
    const timer = window.setInterval(recheck, AGENTS_RECHECK_MS);
    window.addEventListener("focus", recheck);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", recheck);
    };
  }, [environmentId, waitsForSignIn]);

  const rawSearch = useSearch({ strict: false }) as { aiTab?: string };
  const activeTab: AiSettingsTab = rawSearch.aiTab === "models" ? "models" : "providers";

  return (
    <SettingsPageContainer>
      <AiSubNav activeTab={activeTab} />

      {activeTab === "models" ? (
        <>
          {/* The one place a model is chosen; a chat's own picker changes only that chat. */}
          <SettingsSection title="Default model & routing">
            {environmentId ? (
              <DefaultModelRoles environmentId={environmentId} />
            ) : (
              <NewChatModelRow environmentId={environmentId} />
            )}
          </SettingsSection>

          {/* New-chat defaults: access mode & Suggest next prompt. */}
          <SettingsSection title="New chats">
            <NewChatAccessRow />
            <AskBeforeRow />
            <PromptSuggestionsRow />
          </SettingsSection>

          {apiKey ? (
            <SettingsSection title="Uno AI">
              <SettingsRow
                title="Uno AI"
                description="AI time this month, premium credit and your balance."
                control={<UnoGatewayBalance apiKey={apiKey} />}
              />
            </SettingsSection>
          ) : null}

          <SettingsSection title="Need to connect a provider?">
            <LinkRow
              icon={<PlugIcon />}
              title="AI Providers & connections"
              description="Connect Claude, ChatGPT, Antigravity, Grok, AWS Bedrock, Google Vertex or API keys."
              onClick={() =>
                void navigate({
                  to: "/settings/ai",
                  search: (previous) => {
                    const { aiTab: _omit, ...rest } = previous;
                    return rest;
                  },
                  replace: true,
                })
              }
            />
          </SettingsSection>
        </>
      ) : (
        <>
          <SettingsSection
            title={singleComputer ? "AI Providers" : `AI Providers · ${activeComputerLabel}`}
          >
            {shownAgents.map(({ agent, entry, row }) => {
              // Claude, ChatGPT, Antigravity, Gemini and Grok sign in (and out) with the person's own account here.
              const authDriver =
                agent.driver === "claudeAgent" ||
                agent.driver === "codex" ||
                agent.driver === "antigravity" ||
                agent.driver === "gemini" ||
                agent.driver === "grok"
                  ? agent.driver
                  : null;
              const ownAccount = authDriver !== null;
              const action =
                row.paneKind === "signin" && !ownAccount
                  ? "Connect"
                  : subscriptionActionLabel(row, agent);
              const busy = signingOut === agent.driver;
              const description =
                signOutError?.driver === agent.driver
                  ? `Sign out didn't finish: ${signOutError.message}`
                  : row.state === "unoAi"
                    ? unoCreditsAllowed(serverSettings, agent.driver)
                      ? `Runs on your Uno credits (premium credit, then balance). Have ${agent.plans ?? "your own plan"}? Sign in to use it instead.`
                      : `Not signed in. Have ${agent.plans ?? "your own plan"}? Sign in to use it. Chats ask before using your Uno credits.`
                    : row.state === "connected"
                      ? row.signOutWhere !== undefined
                        ? `Signed in through ${row.signOutWhere} on ${activeComputerLabel}. Pick it in any chat; to sign out, sign out in ${row.signOutWhere}.`
                        : ownAccount
                          ? `Signed in${row.detail ? ` · ${row.detail}` : ""}. Pick it in any chat, or as the Default model above.`
                          : agent.driver === "opencode"
                            ? agent.description
                            : `Ready${row.detail ? ` · ${row.detail}` : ""}. Pick it in any chat, or as the Default model above.`
                      : agent.description;
              const switchedOff = row.state === "none" && (!entry || !entry.enabled);
              const ownKey = agent.driver === "opencode" && row.state === "connected";
              const signOut = async () => {
                if (!authDriver) return;
                const confirmed = window.confirm(
                  `Sign out of ${agent.label} on this computer? You can sign in again any time.`,
                );
                if (!confirmed) return;
                setSigningOut(agent.driver);
                setSignOutError(null);
                const result = await setup.signOut(authDriver);
                setSigningOut(null);
                // Any word from the computer is shown, also after a partial sign-out
                // (an API key removed, the app's own sign-in still there).
                const problem =
                  result.error?.trim() ||
                  (result.signedOut ? null : "the computer did not answer.");
                if (problem) {
                  setSignOutError({ driver: agent.driver, message: problem });
                  toastManager.add({
                    type: result.signedOut ? "warning" : "error",
                    title: result.signedOut
                      ? `${agent.label} is still signed in`
                      : `Couldn't sign out of ${agent.label}`,
                    description: problem,
                  });
                }
              };
              return (
                <SettingsRow
                  key={agent.driver}
                  title={agent.label}
                  description={description}
                  control={
                    row.state === "connected" ? (
                      <span className="inline-flex items-center gap-2">
                        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-success">
                          <CheckCircle2Icon className="size-3.5" />
                          {ownAccount ? "Connected" : "Ready"}
                        </span>
                        {ownKey ? (
                          <Button
                            size="xs"
                            variant="outline"
                            data-testid="agent-key-opencode"
                            onClick={() => setOpen(open === agent.driver ? null : agent.driver)}
                          >
                            {open === agent.driver ? "Close" : "Use my own key"}
                          </Button>
                        ) : null}
                        {row.canSignOut && ownAccount ? (
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={busy}
                            onClick={() => void signOut()}
                            data-testid={`subscription-sign-out-${agent.driver}`}
                          >
                            {busy ? "Signing out…" : "Sign out"}
                          </Button>
                        ) : null}
                      </span>
                    ) : action ? (
                      <Button
                        size="xs"
                        variant="outline"
                        data-testid={`agent-setup-${agent.driver}`}
                        onClick={() => setOpen(open === agent.driver ? null : agent.driver)}
                      >
                        {open === agent.driver ? "Close" : action}
                      </Button>
                    ) : switchedOff ? (
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={turningOn === agent.driver || !serverSettings}
                        data-testid={`agent-turn-on-${agent.driver}`}
                        onClick={() => void turnOn(agent.driver)}
                      >
                        {turningOn === agent.driver ? "Turning on…" : "Turn on"}
                      </Button>
                    ) : (
                      <span className="text-xs text-muted-foreground">Not on this computer</span>
                    )
                  }
                >
                  {open === agent.driver && ownKey ? (
                    <div className="mt-3 flex flex-col gap-2">
                      <OpenCodeKeyForm className="mt-0" onSaved={() => setOpen(null)} />
                      <p className="text-[11px] leading-relaxed text-muted-foreground">
                        An Anthropic, OpenRouter or OpenAI key works here. For OpenCode's own plan
                        or any other provider, run{" "}
                        <code className="font-mono">opencode auth login</code> in the Terminal —
                        this page picks it up.
                      </p>
                    </div>
                  ) : open === agent.driver && entry && row.paneKind ? (
                    <div className="-mx-4 mt-3 border-t border-border/60 sm:-mx-5">
                      <ProviderSetupPane
                        entry={entry}
                        kind={row.paneKind}
                        setup={setup}
                        environmentId={environmentId}
                      />
                    </div>
                  ) : null}
                </SettingsRow>
              );
            })}
            {moreAgents.length > 0 ? (
              <div className="px-4 py-2 sm:px-5">
                <button
                  type="button"
                  className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground"
                  aria-expanded={showMoreAgents}
                  data-testid="agents-more-toggle"
                  onClick={() => setShowMoreAgents((shown) => !shown)}
                >
                  <ChevronRightIcon
                    className={`size-3.5 transition-transform ${showMoreAgents ? "rotate-90" : ""}`}
                  />
                  {showMoreAgents
                    ? "Fewer agents"
                    : `More agents: ${moreAgents.map(({ agent }) => agent.label).join(", ")}`}
                </button>
              </div>
            ) : null}
            {agents.map(({ agent, row }) => {
              // Claude Code without a sign-in: may chats run it on Uno credits
              // without asking? Set from the chat's "Use Uno credits"; off = ask.
              const harness = unoCreditsHarnessLabel(agent.driver);
              const allowed = unoCreditsAllowed(serverSettings, agent.driver);
              if (harness === null || (row.state !== "unoAi" && !allowed)) return null;
              return (
                <SettingsRow
                  key={`uno-credits-${agent.driver}`}
                  title={`${harness} on Uno credits`}
                  description={
                    allowed
                      ? `When ${harness} isn't signed in on this computer, chats run it on your Uno credits: premium credit first, then your balance.`
                      : `Off: chats ask before running ${harness} on your Uno credits.`
                  }
                  control={
                    <Switch
                      checked={allowed}
                      disabled={!serverSettings}
                      onCheckedChange={(checked) =>
                        void updateEnvironmentSettings({
                          harnessUnoCredits: { [agent.driver]: checked },
                        }).catch((error: unknown) =>
                          toastManager.add({
                            type: "error",
                            title: "Couldn't save",
                            description: error instanceof Error ? error.message : String(error),
                          }),
                        )
                      }
                      aria-label={`Run ${harness} on Uno credits without asking`}
                      data-testid={`uno-credits-switch-${agent.driver}`}
                    />
                  }
                />
              );
            })}
          </SettingsSection>

          {environmentId ? (
            <div id="provider-accounts">
              {/* AI provider connections (unlimited OAuth/Bedrock/Vertex/API key, Network exit, project bindings) — kept distinct from Uno account (/settings/account). */}
              <SettingsSection
                title={
                  singleComputer
                    ? "Additional connections"
                    : `Additional connections · ${activeComputerLabel}`
                }
              >
                <MultipleAccountsRows environmentId={environmentId} />
              </SettingsSection>
            </div>
          ) : null}

          <AiPlansSection environmentId={environmentId} isCloud={isCloud} />

          {environmentId ? (
            <>
              {/* Any other agent: the guide says what it must speak and where its file goes. */}
              <HarnessesSettingsPanel environmentId={environmentId} embedded />
              <AiProviderKeysSection environmentId={environmentId} />
              {devMode ? (
                <SettingsSection title="Advanced provider configuration">
                  <LinkRow
                    icon={<PlugIcon />}
                    title="Provider binaries & instances"
                    description={`Binary paths, custom CLI arguments, model visibility and multiple provider instances on ${activeComputerLabel}.`}
                    onClick={() =>
                      void navigate({
                        to: "/settings/environment/$environmentId/providers",
                        params: { environmentId },
                      })
                    }
                  />
                </SettingsSection>
              ) : null}
            </>
          ) : null}
        </>
      )}
    </SettingsPageContainer>
  );
}

// ── Assistants & Messengers ──────────────────────────────────────────

export function AssistantsPhoneSettings() {
  const navigate = useNavigate();
  const devMode = useDevMode();
  const { environmentId } = useSettingsTargetMachine();
  const channels = useAssistantChannels(environmentId);
  const teamShown = useTeamShown();
  const helpers = teamShown ? " Your helpers' own bots are on their pages." : "";
  const [connecting, setConnecting] = useState<ConnectChannel | null>(null);
  const phoneUrl = isWebApp && !isElectron ? window.location.origin : PHONE_WORK_URL;
  return (
    <SettingsPageContainer>
      <SettingsSection title="Bots">
        <LinkRow
          icon={<BotIcon />}
          title={teamShown ? "Your bots" : "Bots"}
          description={
            teamShown
              ? "Uno and your microthread bots. Open one to change its name, permission level, computer, apps, AI, Telegram and instructions."
              : "Microthread bots that answer in Uno Work, Telegram or Slack 24/7. Create, pause or delete them."
          }
          onClick={() => void navigate({ to: "/assistants" })}
        />
        {devMode && environmentId ? (
          <LinkRow
            icon={<TerminalSquareIcon />}
            title="Full Telegram & bot configuration"
            description="Bot token, allowed chats, chat routing and external MCP brains on this computer."
            onClick={() =>
              void navigate({
                to: "/settings/environment/$environmentId/assistants",
                params: { environmentId },
              })
            }
          />
        ) : null}
      </SettingsSection>

      <SettingsSection title="Telegram">
        <SettingsRow
          title={
            <span className="inline-flex items-center gap-2">
              <TelegramMark className="size-4" />
              Telegram
            </span>
          }
          description={
            channels.telegram === "on"
              ? `Uno answers you in Telegram${channels.telegramBot ? ` as @${channels.telegramBot}` : ""}.${helpers}`
              : `Scan a QR code with your phone and write to Uno from anywhere.${helpers}`
          }
          control={
            channels.telegram === "on" ? (
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-success">
                <CheckCircle2Icon className="size-3.5" />
                Connected
              </span>
            ) : environmentId ? (
              <Button size="xs" onClick={() => setConnecting("telegram")}>
                Connect
              </Button>
            ) : null
          }
        />
      </SettingsSection>

      {/* Slack was only in Settings → Full setup (flow-agent 15.10): the same panel, here. */}
      <SettingsSection title="Slack">
        <SettingsRow
          title={
            <span className="inline-flex items-center gap-2">
              <SlackBrandMark className="size-4" />
              Slack
            </span>
          }
          description={
            channels.slack === "on"
              ? "Your assistant answers in your Slack workspace."
              : "Mention your assistant in a channel or write to it directly, with your team."
          }
          control={
            channels.slack === "on" ? (
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-success">
                <CheckCircle2Icon className="size-3.5" />
                Connected
              </span>
            ) : environmentId ? (
              <Button
                size="xs"
                onClick={() => setConnecting("slack")}
                data-testid="settings-connect-slack"
              >
                Connect
              </Button>
            ) : null
          }
        />
      </SettingsSection>

      <SettingsSection title="Phone">
        <SettingsRow
          title="Open Uno Work on your phone"
          description="Scan with the phone's camera: Uno Work opens in its browser. Sign in with your Uno account."
        >
          <div className="flex items-center gap-4 pt-3 pb-4">
            <div className="rounded-xl border border-border bg-white p-1.5">
              <QRCodeSvg value={phoneUrl} size={112} title="Open Uno Work on your phone" />
            </div>
            <span className="font-mono text-xs text-muted-foreground">
              {phoneUrl.replace(/^https?:\/\//, "")}
            </span>
          </div>
        </SettingsRow>
        {devMode ? (
          <LinkRow
            icon={<LayersIcon />}
            title="Pair a mobile app (T3 Code)"
            description="Direct mobile app QR pairing per daemon, for developers."
            onClick={() => void navigate({ to: "/settings/app/phone" })}
          />
        ) : null}
      </SettingsSection>

      {environmentId ? (
        <ConnectChannelDialog
          environmentId={environmentId}
          channel={connecting}
          onClose={() => setConnecting(null)}
        />
      ) : null}
    </SettingsPageContainer>
  );
}

// ── Computers ────────────────────────────────────────────────────────

export function ComputerSettings() {
  const navigate = useNavigate();
  const { environmentId, isCloud } = useSettingsTargetMachine();
  const rows = useMachineRows();
  const label = rows.find((row) => row.environmentId === environmentId)?.label ?? "This computer";
  const { economy } = useComputerEconomy(environmentId, null);
  const protection = useProtectionStatus();
  return (
    <SettingsPageContainer>
      <ComputersSubNav />

      <WhereAgentsRunSection />

      <SettingsSection title={`Uno account on ${label}`}>
        <UnoAgentAccessRow environmentId={environmentId} computerLabel={label} />
      </SettingsSection>

      <SettingsSection title={`Sleep and economy · ${label}`}>
        {economy ? (
          <EconomyCard
            environmentId={environmentId}
            boxId={null}
            className="border-0 bg-transparent"
          />
        ) : (
          <SettingsRow
            title="Sleep and economy"
            description={
              isCloud
                ? "Not offered on this computer's plan."
                : "Sleep and economy are for Uno cloud computers. This one is yours to switch off."
            }
          />
        )}
      </SettingsSection>

      {/* A cloud chat asks to start a chat on this computer (only on the person's own). */}
      <ChatRequestsSettingsSection environmentId={environmentId} isCloud={isCloud} />

      <ChatCopiesCleanupSection environmentId={environmentId} />

      <SettingsSection title="More for this computer">
        <LinkRow
          icon={<FolderKanbanIcon />}
          title="Projects"
          description="Open per-project settings, sync rules and model overrides across your computers."
          onClick={() => void navigate({ to: "/settings/projects" })}
        />
        <LinkRow
          icon={<LockIcon />}
          title="Security"
          description={securityRowDescription(protection)}
          onClick={() => void navigate({ to: "/settings/security" })}
        />
        {environmentId ? (
          <LinkRow
            icon={<ArchiveIcon />}
            title="Archived chats"
            description={`Chats archived on ${label}. Bring them back or delete them.`}
            onClick={() =>
              void navigate({
                to: "/settings/environment/$environmentId/archived",
                params: { environmentId },
              })
            }
          />
        ) : null}
      </SettingsSection>
    </SettingsPageContainer>
  );
}

// ── Developer ────────────────────────────────────────────────────────

export function DeveloperSettings() {
  const navigate = useNavigate();
  const devMode = useDevMode();
  const { environmentId } = useSettingsTargetMachine();
  const rows = useMachineRows();
  const computerLabel =
    rows.find((row) => row.environmentId === environmentId)?.label ?? "this computer";

  return (
    <SettingsPageContainer>
      <SettingsSection title="Developer">
        <SettingsRow
          title="Dev mode"
          description="Unlocks Developer tools in Settings (Source Control, Worktrees, Remote Machines, Machine & API Keys, Apps SDK & AI, Extensions, Diagnostics, Labs) plus git, diff, terminal and raw model pickers in chats."
          control={
            <Switch
              checked={devMode}
              onCheckedChange={(checked) => setDevMode(Boolean(checked))}
              aria-label="Dev mode"
              data-testid="settings-dev-mode-page"
            />
          }
        />
      </SettingsSection>

      {devMode ? (
        <>
          <DeveloperAppPreferencesSections />

          <SettingsSection title="More developer pages">
            {environmentId ? (
              <>
                <LinkRow
                  icon={<PlugIcon />}
                  title="Provider binaries & instances"
                  description={`Binary paths, custom arguments and multiple instances on ${computerLabel}.`}
                  onClick={() =>
                    void navigate({
                      to: "/settings/environment/$environmentId/providers",
                      params: { environmentId },
                    })
                  }
                />
                <LinkRow
                  icon={<TerminalSquareIcon />}
                  title="Custom harnesses"
                  description={`Manage custom ACP agent manifests and install status on ${computerLabel}.`}
                  onClick={() =>
                    void navigate({
                      to: "/settings/environment/$environmentId/harnesses",
                      params: { environmentId },
                    })
                  }
                />
                <LinkRow
                  icon={<BotIcon />}
                  title="Full Telegram & bot configuration"
                  description={`Bot token, chat allow-lists and external MCP brains on ${computerLabel}.`}
                  onClick={() =>
                    void navigate({
                      to: "/settings/environment/$environmentId/assistants",
                      params: { environmentId },
                    })
                  }
                />
              </>
            ) : null}
            <LinkRow
              icon={<SmartphoneIcon />}
              title="Pair a mobile app (T3 Code)"
              description="Direct QR pairing codes for the standalone mobile app."
              onClick={() => void navigate({ to: "/settings/app/phone" })}
            />
          </SettingsSection>
        </>
      ) : null}
    </SettingsPageContainer>
  );
}
