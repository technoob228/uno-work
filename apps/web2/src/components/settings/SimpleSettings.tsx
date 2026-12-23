/**
 * The everyday Settings pages (01.10, regrouped 09.12): Account, AI,
 * Assistants & phone, Computer settings, Developer. They are made of the
 * pieces the old pages already had; the raw per-machine pages are still
 * there and show in the nav with Dev mode (Settings → Developer).
 */
import { WhereAgentsRunSection } from "../computersLifecycle/WhereAgentsRun";
import { useNavigate } from "@tanstack/react-router";
import {
  ArchiveIcon,
  BotIcon,
  CheckCircle2Icon,
  ChevronRightIcon,
  LayersIcon,
  LockIcon,
  ShieldCheckIcon,
} from "lucide-react";
import type { DesktopUno2State } from "@t3tools/contracts";
import { readPrimaryEnvironmentDescriptor } from "../../environments/primary";
import { selectEnvironmentState, useStore } from "../../store";
import { useEffect, useMemo, useState, type ReactNode } from "react";

import { useAssistantChannels } from "../../assistant/useAssistantChannels";
import { setDevMode, useDevMode } from "../../devMode";
import { isElectron } from "../../env";
import { resolveFeatureFlag } from "../../featureFlags";
import { useActiveMachine } from "../../hooks/useActiveMachine";
import { useFeatureFlag, useFeatureFlagOverrides } from "../../hooks/useFeatureFlags";
import { useMachineRows } from "../../hooks/useMachineRows";
import { isWebApp } from "../../webMode";
import { ConnectChannelDialog, type ConnectChannel } from "../assistant/ConnectChannelDialog";
import { useTeamShown } from "../assistants/useAssistantTeam";
import { DefaultModelRoles } from "./DefaultModelRoles";
import { NewChatAccessRow, NewChatModelRow } from "./NewChatDefaultsRows";
import { useSettingsScope, useSettingsTargetMachine } from "./SettingsScopeContext";
import { EconomyCard, useComputerEconomy } from "../computer/EconomyControl";
import { SlackBrandMark, TelegramMark } from "../setup/brandMarks";
import { Button } from "../ui/button";
import { QRCodeSvg } from "../ui/qr-code";
import { Switch } from "../ui/switch";
import { AiProviderKeysSection } from "./AiProviderKeysSection";
import { AskBeforeRow } from "./AskBeforeRow";
import { AiPlansSection } from "./AiPlansSection";
import { AiAgentsSection, UnoAiBalanceSection } from "./AiProvidersSignIn";
import { HarnessesSettingsPanel } from "./HarnessesSettingsPanel";
import { ChatCopiesCleanupSection } from "./ChatCopiesCleanup";
import { AccountSettings } from "./AccountSettings";
import { UnoAgentAccessRow } from "./UnoAgentAccessRow";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { ChatRequestsSettingsSection } from "./ChatRequestsSettings";
import { securityRowDescription } from "./security/protectionStatus";
import { useProtectionStatus } from "./security/useProtection";
import { buildSettingsNavGroups } from "./settingsNavGroups";

/** Where Uno Work opens in a phone's browser. */
const PHONE_WORK_URL = "https://app.uno4.work";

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

/**
 * Kept under its old name for the route: Settings → Account is the account
 * itself now (AccountSettings, 09.12); this app's preferences moved to
 * Settings → General.
 */
export function AccountPlanSettings() {
  return <AccountSettings />;
}

// ── AI ───────────────────────────────────────────────────────────────

export function AiSettings() {
  const { singleComputer, allEnvironments } = useSettingsScope();
  // The computer picked in the menu above, not always this one.
  const { environmentId, isCloud } = useSettingsTargetMachine();
  const activeComputerLabel =
    allEnvironments.find((entry) => entry.environmentId === environmentId)?.label ?? "the computer";

  return (
    <SettingsPageContainer>
      {/* The one place a model is chosen (13.11 v2); a chat's own picker changes only that chat. */}
      <SettingsSection title="Model">
        {environmentId ? (
          <DefaultModelRoles environmentId={environmentId} />
        ) : (
          <NewChatModelRow environmentId={environmentId} />
        )}
      </SettingsSection>

      <SettingsSection title="New chats">
        <NewChatAccessRow />
        <AskBeforeRow />
      </SettingsSection>

      {singleComputer ? null : (
        <p className="px-1 text-sm text-muted-foreground">
          Everything below is on {activeComputerLabel}.
        </p>
      )}

      <UnoAiBalanceSection environmentId={environmentId} />

      <AiPlansSection environmentId={environmentId} isCloud={isCloud} />

      <AiAgentsSection environmentId={environmentId} computerLabel={activeComputerLabel} />

      {environmentId ? (
        <>
          {/* Any other agent: the guide says what it must speak and where its file goes. */}
          <HarnessesSettingsPanel environmentId={environmentId} embedded />
          <AiProviderKeysSection environmentId={environmentId} />
        </>
      ) : null}
    </SettingsPageContainer>
  );
}

// ── Assistants & phone ───────────────────────────────────────────────

export function AssistantsPhoneSettings() {
  const navigate = useNavigate();
  const devMode = useDevMode();
  const { environmentId } = useActiveMachine();
  const channels = useAssistantChannels(environmentId);
  const teamShown = useTeamShown();
  const helpers = teamShown ? " Your helpers' own bots are on their pages." : "";
  const [connecting, setConnecting] = useState<ConnectChannel | null>(null);
  const phoneUrl = isWebApp && !isElectron ? window.location.origin : PHONE_WORK_URL;
  return (
    <SettingsPageContainer>
      <SettingsSection title="Assistants">
        <LinkRow
          icon={<BotIcon />}
          title={teamShown ? "Your assistants" : "Assistants"}
          description={
            teamShown
              ? "Uno and your helpers. Open one to change its name, permission level, computer, apps, AI, Telegram and instructions."
              : "Bots that answer in Telegram or Slack 24/7. Create, pause or delete them."
          }
          onClick={() => void navigate({ to: "/assistants" })}
        />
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
            description="The old phone pairing, for developers."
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

// ── Computer ─────────────────────────────────────────────────────────

export function ComputerSettings() {
  const navigate = useNavigate();
  const unoWorkV2 = useFeatureFlag("unoWorkV2");
  // The computer picked in the sentence above (09.12), not only the active one.
  const { environmentId, isCloud } = useSettingsTargetMachine();
  const rows = useMachineRows();
  // A browser has no "this computer" (2.0): the name, or "Your computer" until it's known.
  const label =
    rows.find((row) => row.environmentId === environmentId)?.label ??
    (unoWorkV2 ? "Your computer" : "The computer");
  const { economy } = useComputerEconomy(environmentId, null);
  const protection = useProtectionStatus();
  return (
    <SettingsPageContainer>
      <WhereAgentsRunSection />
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
                ? "Not offered on this plan."
                : "Sleep and economy are for Uno cloud computers. This one is yours to switch off."
            }
          />
        )}
      </SettingsSection>

      <SettingsSection title={`Uno account on ${label}`}>
        <UnoAgentAccessRow environmentId={environmentId} computerLabel={label} />
        {isCloud ? (
          <LinkRow
            icon={<ShieldCheckIcon />}
            title="What cloud computers may do in your account"
            description="See, wake and add your other computers — per computer, or revoke it."
            onClick={() => void navigate({ to: "/settings/computer-access" })}
          />
        ) : null}
      </SettingsSection>

      {/* A cloud chat asks to start a chat on this computer (only on the person's own). */}
      <ChatRequestsSettingsSection environmentId={environmentId} isCloud={isCloud} />

      <ChatCopiesCleanupSection environmentId={environmentId} />

      <SettingsSection title="More">
        {environmentId ? (
          <LinkRow
            icon={<ArchiveIcon />}
            title="Archived chats"
            description={`Chats you archived on ${label}. Bring them back or delete them.`}
            onClick={() =>
              void navigate({
                to: "/settings/environment/$environmentId/archived",
                params: { environmentId },
              })
            }
          />
        ) : null}
        <LinkRow
          icon={<LockIcon />}
          title="Security"
          description={securityRowDescription(protection)}
          onClick={() => void navigate({ to: "/settings/security" })}
        />
        <LinkRow
          icon={<LayersIcon />}
          title="All computers"
          description="Every computer on your account, and which one opens first."
          onClick={() =>
            void navigate({ to: unoWorkV2 ? "/settings/computers" : "/settings/workspace" })
          }
        />
      </SettingsSection>
    </SettingsPageContainer>
  );
}

// ── Developer ────────────────────────────────────────────────────────

function RestartNotice({restart}: {restart: () => void}) {
  const count = useStore((state) => {
    const id = readPrimaryEnvironmentDescriptor()?.environmentId;
    if (!id) return 0;
    const sessions = selectEnvironmentState(state,id).threadSessionById;
    return Object.values(sessions).filter((session) => session &&
      (session.orchestrationStatus === "running" || session.orchestrationStatus === "starting" || session.activeTurnId)
    ).length;
  });
  return (
    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs">
      <div>
        Restart Uno Work to apply
        {count > 0 ? <p className="text-muted-foreground">
          {count === 1 ? "1 chat is working — it goes on by itself after the restart" : `${count} chats are working — they go on by themselves after the restart`}
        </p> : null}
      </div>
      <Button size="xs" variant="outline" onClick={restart} data-testid="uno2-restart">Restart now</Button>
    </div>
  );
}

function BackToClassicRow() {
  const bridge = typeof window === "undefined" ? undefined : window.desktopBridge?.uno2;
  const [state,setState] = useState<DesktopUno2State | null>(null);
  const [saving,setSaving] = useState(false);
  const [error,setError] = useState<string | null>(null);
  useEffect(() => {
    if (!bridge) return;
    let cancelled = false;
    void (async () => {
      const next = await bridge.getState();
      if (!cancelled) setState(next);
    })().catch(() => { if (!cancelled) setState(null); });
    return () => { cancelled = true; };
  }, [bridge]);
  if (!bridge || !state) return null;
  const save = async (enabled:boolean) => {
    setSaving(true);
    setError(null);
    try {
      setState(await bridge.setEnabled(enabled));
    } catch {
      setError("Could not save the change. Check your access and try again.");
    } finally {
      setSaving(false);
    }
  };
  return (
    <SettingsRow
      title="Back to classic Uno Work"
      description="Your chats, projects and settings stay available."
      control={
        <Button size="xs" variant="outline" disabled={saving}
          onClick={() => void save(!state.enabled)} data-testid="uno2-back-to-classic">
          {state.enabled ? "Switch back" : "Cancel"}
        </Button>
      }
    >
      {state.restartRequired && !saving ? (
        <RestartNotice restart={() => void bridge.restart().catch(() => setError("Could not restart Uno Work."))} />
      ) : null}
      {error || state.lastError ? <p role="alert" className="mt-2 text-xs text-destructive">{error ?? state.lastError}</p> : null}
    </SettingsRow>
  );
}

export function DeveloperSettings() {
  const navigate = useNavigate();
  const devMode = useDevMode();
  const { environmentId } = useActiveMachine();
  const rows = useMachineRows();
  const flagOverrides = useFeatureFlagOverrides();
  const groups = useMemo(() => {
    const label = rows.find((row) => row.environmentId === environmentId)?.label ?? "The computer";
    return buildSettingsNavGroups({
      isWebApp,
      isFlagEnabled: (flag) => flag === undefined || resolveFeatureFlag(flagOverrides, flag),
      machine: environmentId ? { environmentId, label } : null,
      mode: "classic",
    });
  }, [environmentId, flagOverrides, rows]);
  return (
    <SettingsPageContainer>
      <SettingsSection title="Developer">
        <BackToClassicRow />
        <SettingsRow
          title="Dev mode"
          description="Adds Developer tools to Settings (credentials, extensions, Labs, remote access, each machine's raw pages) and developer bits elsewhere: git and diff tools in chats, every model and agent in the picker, more chat actions. Everyday settings are the same with it on or off."
          control={
            <Switch
              checked={devMode}
              onCheckedChange={(checked) => setDevMode(Boolean(checked))}
              aria-label="Dev mode"
              data-testid="settings-dev-mode"
            />
          }
        />
      </SettingsSection>
      {devMode
        ? groups.map((group) => (
            <SettingsSection key={group.kind} title={group.heading}>
              {group.entries.map((entry) => {
                const Icon = entry.icon;
                return (
                  <LinkRow
                    key={entry.to}
                    icon={<Icon />}
                    title={entry.label}
                    description={entry.to}
                    onClick={() => void navigate({ to: entry.to })}
                  />
                );
              })}
            </SettingsSection>
          ))
        : null}
    </SettingsPageContainer>
  );
}
