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
import type { DesktopUno2PendingSwitch } from "@t3tools/contracts";
import { parseScopedThreadKey } from "@t3tools/client-runtime";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { useAssistantChannels } from "../../assistant/useAssistantChannels";
import { setDevMode, useDevMode } from "../../devMode";
import { isElectron } from "../../env";
import { readPrimaryEnvironmentDescriptor } from "../../environments/primary";
import { resolveFeatureFlag } from "../../featureFlags";
import { useActiveMachine } from "../../hooks/useActiveMachine";
import { useFeatureFlag, useFeatureFlagOverrides } from "../../hooks/useFeatureFlags";
import { useMachineRows } from "../../hooks/useMachineRows";
import { useOutboxStore } from "../../outbox/outboxStore";
import {
  claimQueuedMessages,
  QUEUED_MESSAGE_HOLD_AFTER_MS,
  useQueuedMessageStore,
} from "../../queuedMessageStore";
import { selectEnvironmentState, useStore } from "../../store";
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

function collectLocalBusyThreadIds(): string[] {
  const primaryEnvironmentId = readPrimaryEnvironmentDescriptor()?.environmentId ?? null;
  const ids = new Set<string>();
  const now = Date.now();

  if (primaryEnvironmentId) {
    const envState = selectEnvironmentState(useStore.getState(), primaryEnvironmentId);
    for (const [threadId, session] of Object.entries(envState.threadSessionById)) {
      if (
        session &&
        (session.orchestrationStatus === "running" ||
          session.orchestrationStatus === "starting" ||
          Boolean(session.activeTurnId))
      ) {
        ids.add(threadId);
      }
    }
  }

  for (const entry of useOutboxStore.getState().entries) {
    if (entry.status !== "waiting" && entry.status !== "sending") continue;
    if (primaryEnvironmentId && entry.environmentId !== primaryEnvironmentId) continue;
    ids.add(entry.threadId);
  }

  for (const [threadKey, queue] of Object.entries(
    useQueuedMessageStore.getState().queuesByThreadKey,
  )) {
    if (queue.length === 0) continue;
    const ref = parseScopedThreadKey(threadKey);
    if (primaryEnvironmentId && ref && ref.environmentId !== primaryEnvironmentId) continue;
    const hasPending = queue.some((msg) => {
      if (msg.hold) return false;
      const createdAt = Date.parse(msg.createdAt);
      return !Number.isFinite(createdAt) || now - createdAt < QUEUED_MESSAGE_HOLD_AFTER_MS;
    });
    if (hasPending) {
      ids.add(ref ? ref.threadId : threadKey);
    }
  }

  return Array.from(ids);
}

export function DeveloperSettings() {
  const navigate = useNavigate();
  const devMode = useDevMode();
  const [switchingBack, setSwitchingBack] = useState(false);
  const [blockedChats, setBlockedChats] = useState<number | null>(null);
  const [pendingSwitch, setPendingSwitch] = useState<DesktopUno2PendingSwitch | null>(null);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const claimedReleasesRef = useRef<Array<() => void>>([]);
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
  const desktopUno2 = typeof window !== "undefined" ? window.desktopBridge?.uno2 : undefined;

  const releaseClaimedQueues = () => {
    for (const release of claimedReleasesRef.current.splice(0)) {
      release();
    }
  };

  const holdQueuedSendsDuringSwitch = () => {
    releaseClaimedQueues();
    const keys = Object.keys(useQueuedMessageStore.getState().queuesByThreadKey);
    for (const key of keys) {
      claimedReleasesRef.current.push(claimQueuedMessages(key));
    }
  };

  useEffect(() => {
    return () => {
      releaseClaimedQueues();
    };
  }, []);

  useEffect(() => {
    if (!desktopUno2) return;
    let cancelled = false;
    void desktopUno2
      .getState?.()
      .then((state) => {
        if (cancelled || !state) return;
        setPendingSwitch(state.pendingSwitch ?? null);
        setSwitchingBack(state.switching === true);
        setSwitchError(state.lastError ?? null);
      })
      .catch(() => undefined);
    const unsub = desktopUno2.onStateChanged?.((nextState) => {
      if (cancelled) return;
      setPendingSwitch(nextState.pendingSwitch ?? null);
      setSwitchingBack(nextState.switching === true);
      setSwitchError(nextState.lastError ?? null);
      if (nextState.pendingSwitch || nextState.switching) {
        setBlockedChats(null);
      }
      if (!nextState.switching) {
        releaseClaimedQueues();
      }
    });
    return () => {
      cancelled = true;
      unsub?.();
    };
  }, [desktopUno2]);

  const handleBackToClassic = async (when: "immediate" | "wait") => {
    if (switchingBack || !desktopUno2) return;
    setSwitchError(null);
    const clientBusyThreadIds = collectLocalBusyThreadIds();

    if (desktopUno2.requestSwitch) {
      if (when === "immediate") {
        setSwitchingBack(true);
        holdQueuedSendsDuringSwitch();
      }
      try {
        const result = await desktopUno2.requestSwitch(false, {
          when,
          clientBusyThreadIds,
        });
        if (result.blockedReason === "active-chats" && (result.activeChats ?? 0) > 0) {
          releaseClaimedQueues();
          setSwitchingBack(false);
          if (result.waiting) {
            setBlockedChats(null);
            setPendingSwitch({
              targetEnabled: false,
              activeChats: result.activeChats ?? 1,
            });
          } else {
            setBlockedChats(result.activeChats ?? 1);
          }
          return;
        }
        setBlockedChats(null);
        if (result.error) {
          setSwitchError(result.error);
        }
        if (!result.switched) {
          releaseClaimedQueues();
          setSwitchingBack(false);
        }
      } catch (error) {
        releaseClaimedQueues();
        setSwitchingBack(false);
        setSwitchError(error instanceof Error ? error.message : "Could not switch back to classic Uno Work.");
      }
      return;
    }

    setSwitchingBack(true);
    holdQueuedSendsDuringSwitch();
    try {
      const stillEnabled = await desktopUno2.setEnabled(false);
      if (stillEnabled) {
        releaseClaimedQueues();
        setSwitchingBack(false);
      }
    } catch {
      releaseClaimedQueues();
      setSwitchingBack(false);
    }
  };

  const handleCancelBackToClassic = async () => {
    setBlockedChats(null);
    setPendingSwitch(null);
    releaseClaimedQueues();
    await desktopUno2?.cancelPendingSwitch?.().catch(() => undefined);
  };

  return (
    <SettingsPageContainer>
      <SettingsSection title="Developer">
        {desktopUno2 ? (
          <SettingsRow
            title="Back to classic Uno Work"
            description="Return to the classic Uno Work interface without losing any chats, projects, or settings."
            control={
              <Button
                size="xs"
                variant="outline"
                disabled={switchingBack || pendingSwitch !== null}
                onClick={() => void handleBackToClassic("immediate")}
                data-testid="uno2-back-to-classic"
              >
                Switch back
              </Button>
            }
          >
            {blockedChats !== null ? (
              <div
                className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-foreground"
                data-testid="uno2-switch-busy-prompt"
              >
                <span>
                  {blockedChats === 1
                    ? "1 chat is working. Switching will stop it."
                    : `${blockedChats} chats are working. Switching will stop them.`}
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => void handleBackToClassic("wait")}
                    data-testid="uno2-switch-when-done"
                  >
                    Switch when they finish
                  </Button>
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => void handleCancelBackToClassic()}
                    data-testid="uno2-switch-cancel"
                  >
                    Cancel
                  </Button>
                </div>
              </div>
            ) : null}
            {pendingSwitch ? (
              <div
                className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-foreground"
                data-testid="uno2-switch-waiting"
              >
                <span>
                  {pendingSwitch.activeChats === 1
                    ? "Waiting for 1 chat to finish before switching…"
                    : `Waiting for ${pendingSwitch.activeChats} chats to finish before switching…`}
                </span>
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => void handleCancelBackToClassic()}
                  data-testid="uno2-switch-cancel-waiting"
                >
                  Cancel
                </Button>
              </div>
            ) : null}
            {switchError ? (
              <div
                className="mt-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                data-testid="uno2-switch-error"
              >
                {switchError}
              </div>
            ) : null}
          </SettingsRow>
        ) : null}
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
