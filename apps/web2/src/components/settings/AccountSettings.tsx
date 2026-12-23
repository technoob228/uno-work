/**
 * Settings → Account (overhaul 09.12, Misha: "account management is a mess").
 * Everything about the Uno account in one place and visible at once: who is
 * signed in, the plan and balance, billing, sign out / switch account, and
 * what lives on the account (connectors, computers, assistants). The app's own
 * preferences (theme, sidebar) moved to Settings → General: they belong to
 * this device, not to the account.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  ArrowUpRightIcon,
  BlocksIcon,
  BotIcon,
  CreditCardIcon,
  LayersIcon,
  LogOutIcon,
  RepeatIcon,
  SparklesIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import { CONSOLE_URL, consoleLinks } from "../../account/accountOverview";
import { planTitle } from "../../account/billingModel";
import { accountTransport, refreshAccountQueries, signOutWebAccount } from "../../account/unoAccount";
import { useActiveMachine } from "../../hooks/useActiveMachine";
import { useFeatureFlag } from "../../hooks/useFeatureFlags";
import { useMachineRows } from "../../hooks/useMachineRows";
import { isLoopbackHostname } from "../../environments/primary";
import { isWebApp } from "../../webMode";
import { AccountSignInCta } from "../account/AccountSignInCta";
import { connectedSummary } from "../connectors/connectorsCatalog.logic";
import { useConnectorItems } from "../assistants/TeammateAccess";
import { balanceQuery, subscriptionQuery } from "../myuno/myUnoQueries";
import { openExternal, SidebarDAvatar } from "../sidebar/SidebarDAccountButton";
import { leaveSamples } from "../../uno2/leaveSamples";
import { samplesOnly } from "../../uno2/sampleData";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { useEnvironmentSettings } from "../../environments/settings/serverSettings";
import { UnoGatewayBalance } from "./SettingsPanels";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { accountSignOutKind } from "./accountSettings.logic";

function LinkRow(props: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly description: string;
  readonly onClick: () => void;
  readonly testId?: string;
}) {
  return (
    <button
      type="button"
      onClick={props.onClick}
      data-testid={props.testId}
      className="flex w-full cursor-pointer items-center gap-3 border-t border-border/60 px-4 py-3 text-left transition-colors first:border-t-0 hover:bg-accent/40 sm:px-5"
    >
      <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground [&_svg]:size-4">
        {props.icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[13px] font-semibold">{props.title}</span>
        <span className="block truncate text-xs text-muted-foreground/80">{props.description}</span>
      </span>
    </button>
  );
}

export function AccountSettings() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const transport = accountTransport();
  const hasAccount = transport !== "none";
  const balance = useQuery({ ...balanceQuery(), enabled: hasAccount });
  const subscription = useQuery({ ...subscriptionQuery(), enabled: hasAccount });
  const who = balance.data?.email ?? balance.data?.username ?? null;
  const name = balance.data?.name ?? null;
  const signedIn = hasAccount && who !== null;
  const plan = subscription.isPending
    ? null
    : subscription.data
      ? planTitle(subscription.data.limits, subscription.data.plan)
      : "Free";
  const signOut = accountSignOutKind({
    transport,
    signedIn,
    isWebApp,
    loopback: isWebApp && isLoopbackHostname(window.location.hostname),
  });
  const { environmentId } = useActiveMachine();
  const apiKey = useEnvironmentSettings(environmentId)?.uno?.apiKey ?? "";
  const unoWorkV2 = useFeatureFlag("unoWorkV2");

  const signOutOfDesktop = async (then: "stay" | "sign-in") => {
    if (then === "stay" && !window.confirm("Sign out of your Uno account in this app?")) return;
    try {
      await window.desktopBridge?.unoAccount?.signOut();
      await refreshAccountQueries(queryClient, "signed-out");
      // Switch account: the sign-in page opens right away for the other one.
      if (then === "sign-in") {
        const status = await window.desktopBridge?.unoAccount?.signIn();
        if (status?.signedIn) await refreshAccountQueries(queryClient, "signed-in");
      }
    } catch (error) {
      toastManager.add({
        type: "error",
        title: then === "sign-in" ? "Couldn't switch account" : "Couldn't sign out",
        description: error instanceof Error ? error.message : String(error),
      });
    }
  };

  return (
    <SettingsPageContainer>
      <div className="flex flex-col gap-1 px-1" data-testid="settings-account">
        <h1 className="text-lg font-semibold">Account</h1>
        <p className="text-sm text-muted-foreground">
          {unoWorkV2
            ? "Your Uno account, plan and balance."
            : "Your Uno account is the same on every computer and in every app: plan, balance, connectors and assistants belong to it."}
        </p>
      </div>

      <SettingsSection title="Signed in as">
        {signedIn ? (
          <SettingsRow
            title={
              <span className="inline-flex min-w-0 items-center gap-2.5">
                <SidebarDAvatar who={who} className="size-8 text-xs" />
                <span className="min-w-0">
                  <span className="block truncate" data-testid="settings-account-who">
                    {name ? `${name} · ${who}` : who}
                  </span>
                  <span className="block text-xs font-normal text-muted-foreground">
                    {plan ? `${plan} plan` : "Uno account"}
                  </span>
                </span>
              </span>
            }
            description={
              signOut === "web"
                ? "To use another account, sign out and sign in with it."
                : signOut === "none"
                  ? "To sign out or switch accounts, use app.uno4.work or the desktop app."
                  : undefined
            }
            control={
              signOut === "desktop" ? (
                <span className="flex flex-wrap gap-2">
                  <Button
                    size="xs"
                    variant="outline"
                    data-testid="settings-account-switch"
                    onClick={() => void signOutOfDesktop("sign-in")}
                  >
                    <RepeatIcon className="size-3.5" />
                    Switch account
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    data-testid="settings-account-sign-out"
                    onClick={() => void signOutOfDesktop("stay")}
                  >
                    <LogOutIcon className="size-3.5" />
                    Sign out
                  </Button>
                </span>
              ) : signOut === "web" ? (
                <Button
                  size="xs"
                  variant="outline"
                  data-testid="settings-account-sign-out"
                  onClick={() => {
                    void signOutWebAccount("/logout");
                  }}
                >
                  <LogOutIcon className="size-3.5" />
                  Sign out
                </Button>
              ) : null
            }
          />
        ) : samplesOnly() ? (
          <SettingsRow
            title="This tab shows samples"
            description="Your Uno account isn't read here. Leave the samples to see your plan, connectors and assistants."
            control={
              <Button size="xs" variant="outline" onClick={leaveSamples}>
                Leave samples
              </Button>
            }
          />
        ) : transport === "none" ? (
          <SettingsRow
            title="This address can't reach your Uno account"
            description="You opened the computer by its own address. Sign in at app.uno4.work or in the desktop app to see your plan, connectors and assistants."
            control={
              <Button
                size="xs"
                variant="outline"
                onClick={() => openExternal("https://app.uno4.work")}
              >
                Open app.uno4.work
                <ArrowUpRightIcon className="size-3.5" />
              </Button>
            }
          />
        ) : balance.isPending ? (
          <SettingsRow title="Checking your account…" description="One moment." />
        ) : (
          <div className="px-4 py-4 sm:px-5">
            <AccountSignInCta />
          </div>
        )}
      </SettingsSection>

      {hasAccount ? (
        <SettingsSection title="Plan and balance">
          <SettingsRow
            title={plan ? `Plan: ${plan}` : "Plan"}
            description="Change the plan, add money, see payments and invoices."
            control={
              <span className="flex flex-wrap gap-2">
                <Button
                  size="xs"
                  variant="outline"
                  data-testid="settings-account-billing"
                  onClick={() => void navigate({ to: "/my-uno", search: { tab: "billing" } })}
                >
                  <CreditCardIcon className="size-3.5" />
                  Plan &amp; billing
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => openExternal(consoleLinks.addMoney)}
                >
                  Add money
                  <ArrowUpRightIcon className="size-3.5" />
                </Button>
              </span>
            }
          />
          {apiKey ? (
            <SettingsRow
              title="AI time and balance"
              description="Smart and Fast come from your AI time; Premium models from premium credit, then your balance."
              control={<UnoGatewayBalance apiKey={apiKey} />}
            />
          ) : balance.data ? (
            <SettingsRow
              title="Balance"
              description="Pays for AI past your AI time and for extras."
              control={
                <span className="text-sm font-medium tabular-nums">
                  ${balance.data.balanceUsd.toLocaleString("en-US", {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })}
                </span>
              }
            />
          ) : null}
          <SettingsRow
            title="Uno console"
            description="The full account: computers, sites, databases, API keys."
            control={
              <Button size="xs" variant="outline" onClick={() => openExternal(CONSOLE_URL)}>
                Open console
                <ArrowUpRightIcon className="size-3.5" />
              </Button>
            }
          />
        </SettingsSection>
      ) : null}

      {/* Work 2.0: the Settings nav itself lists AI, Computers and Connectors. */}
      {unoWorkV2 ? null : <OnThisAccountSection />}
    </SettingsPageContainer>
  );
}

/** v1 only: what lives on the account, as links (Work 2.0 has them in the nav). */
function OnThisAccountSection() {
  const navigate = useNavigate();
  const computerCount = useMachineRows().length;
  const { items: connectorItems, loading: connectorsLoading } = useConnectorItems();
  return (
    <SettingsSection title="On this account">
      <LinkRow
        icon={<BotIcon />}
        title="Bots"
        description="Assistants that live in the cloud, with background tasks and memory."
        testId="settings-account-bots"
        onClick={() => void navigate({ to: "/bots" })}
      />
      <LinkRow
        icon={<SparklesIcon />}
        title="AI"
        description="Your AI accounts, connected once and shared by every bot and computer."
        testId="settings-account-ai-sources"
        onClick={() => void navigate({ to: "/ai-sources" })}
      />
      <LinkRow
        icon={<BlocksIcon />}
        title="Connectors"
        description={
          connectorsLoading
            ? "Gmail, Google Drive, Calendar, Notion, GitHub"
            : `Gmail, Google Drive, Calendar, Notion, GitHub · ${connectedSummary(connectorItems)}`
        }
        testId="settings-account-connectors"
        onClick={() => void navigate({ to: "/settings/connectors" })}
      />
      <LinkRow
        icon={<LayersIcon />}
        title="Computers"
        description={
          computerCount === 1 ? "1 computer connected" : `${computerCount} computers connected`
        }
        onClick={() => void navigate({ to: "/computers" })}
      />
      <LinkRow
        icon={<BotIcon />}
        title="Assistants & phone (legacy)"
        description="Uno and your assistants, Telegram, Slack, Uno Work on your phone."
        onClick={() => void navigate({ to: "/settings/assistants-phone" })}
      />
    </SettingsSection>
  );
}
