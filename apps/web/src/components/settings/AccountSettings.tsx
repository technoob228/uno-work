/**
 * Settings → Account: who is signed in, switching/signing out on both desktop
 * and web, current plan, AI time & balance, and quick links to the rest of
 * your Uno account (Connectors, Computers, Security).
 *
 * Device-local app preferences (Theme, Sidebar, Notifications, About) live on
 * Settings → App & Appearance — never mixed in here.
 *
 * @module components/settings/AccountSettings
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  ArrowLeftRightIcon,
  ArrowUpRightIcon,
  BlocksIcon,
  ChevronRightIcon,
  CreditCardIcon,
  LockIcon,
  LogOutIcon,
  MonitorIcon,
  SparklesIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { CONSOLE_URL, consoleLinks } from "../../account/accountOverview";
import { formatAiMinutes } from "../../account/aiHours";
import {
  AccountSignInRequiredError,
  accountTransport,
  refreshAccountQueries,
  signOutWebAccount,
} from "../../account/unoAccount";
import { isElectron } from "../../env";
import { isLoopbackHostname } from "../../environments/primary";
import { useEnvironmentSettings } from "../../environments/settings/serverSettings";
import { useActiveMachine } from "../../hooks/useActiveMachine";
import { useMachineRows } from "../../hooks/useMachineRows";
import { isWebApp } from "../../webMode";
import { AccountSignInCta } from "../account/AccountSignInCta";
import { useConnectorItems } from "../assistants/TeammateAccess";
import { balanceQuery, subscriptionQuery } from "../myuno/myUnoQueries";
import { openInstallDocs } from "../onboarding/harnessInstallLinks";
import { SidebarDAvatar } from "../sidebar/SidebarDAccountButton";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { accountSignOutKind } from "./accountSettings.logic";
import { securityRowDescription } from "./security/protectionStatus";
import { useProtectionStatus } from "./security/useProtection";
import { UnoGatewayBalance } from "./SettingsPanels";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";

function openExternal(url: string) {
  if (isElectron) openInstallDocs(url);
  else window.open(url, "_blank", "noopener,noreferrer");
}

function planLabel(planSlug: string, limitName: string | undefined): string {
  if (limitName && limitName.trim().length > 0) return limitName;
  return planSlug.replace(
    /(^|-)([a-z])/g,
    (_m, dash: string, c: string) => (dash ? " " : "") + c.toUpperCase(),
  );
}

function formatDate(iso: string | null): string | null {
  if (!iso) return null;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return null;
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(parsed);
}

function OverviewLinkRow({
  icon,
  title,
  description,
  badge,
  onClick,
  testId,
}: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly description: string;
  readonly badge?: string | null;
  readonly onClick: () => void;
  readonly testId?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      data-testid={testId}
      className="flex w-full cursor-pointer items-center gap-3 border-t border-border/60 px-4 py-3.5 text-left transition-colors first:border-t-0 hover:bg-accent/40 sm:px-5"
    >
      <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground [&_svg]:size-4">
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[13px] font-semibold">{title}</span>
        <span className="block text-xs text-muted-foreground/80">{description}</span>
      </span>
      {badge ? (
        <Badge variant="outline" size="sm" className="shrink-0">
          {badge}
        </Badge>
      ) : null}
      <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground/60" />
    </button>
  );
}

export function AccountSettings() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const transport = accountTransport();
  const hasAccount = transport !== "none";
  const { environmentId } = useActiveMachine();
  const apiKey = useEnvironmentSettings(environmentId)?.uno?.apiKey ?? "";

  const balance = useQuery(balanceQuery());
  const subscription = useQuery(subscriptionQuery());
  const { items: connectorItems } = useConnectorItems();
  const machines = useMachineRows();
  const protection = useProtectionStatus();

  const [authBusy, setAuthBusy] = useState<"signout" | "switch" | null>(null);

  const me = balance.data ?? null;
  const sub = subscription.data ?? null;
  const signedOut =
    !hasAccount ||
    balance.error instanceof AccountSignInRequiredError ||
    subscription.error instanceof AccountSignInRequiredError;

  const who = me?.email ?? me?.username ?? null;
  const displayName = me?.name?.trim() || me?.username?.trim() || me?.email || null;
  const secondaryLine =
    me?.email && me.email !== displayName
      ? me.email
      : me?.username && me.username !== displayName
        ? `@${me.username}`
        : null;

  const signOutKind = accountSignOutKind({
    transport,
    signedIn: !signedOut,
    isWebApp,
    loopback: isLoopbackHostname(window.location.hostname),
  });
  const showWebLogout = signOutKind === "web";
  const canDesktopAuth = signOutKind === "desktop" && Boolean(window.desktopBridge?.unoAccount);

  const handleDesktopSignOut = async () => {
    const bridge = window.desktopBridge?.unoAccount;
    if (!bridge) return;
    setAuthBusy("signout");
    try {
      await bridge.signOut();
      await refreshAccountQueries(queryClient, "signed-out");
      toastManager.add({ type: "success", title: "Signed out of Uno" });
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Couldn't sign out",
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setAuthBusy(null);
    }
  };

  const handleDesktopSwitchAccount = async () => {
    const bridge = window.desktopBridge?.unoAccount;
    if (!bridge) return;
    setAuthBusy("switch");
    try {
      await bridge.signOut();
      await refreshAccountQueries(queryClient, "signed-out");
      const status = await bridge.signIn();
      if (status.signedIn) {
        await refreshAccountQueries(queryClient, "signed-in");
        toastManager.add({ type: "success", title: "Account switched" });
      }
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Couldn't switch account",
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setAuthBusy(null);
    }
  };

  const connectedAppsCount = connectorItems.filter(
    (item) => item.kind === "app" && item.connected,
  ).length;
  const totalAppsCount = connectorItems.filter((item) => item.kind === "app").length;
  const onlineMachinesCount = machines.filter((row) => row.status === "online").length;

  // Build plain-language plan & AI balance summary from account queries when
  // gateway apiKey is not present on the active machine.
  const aiMinutes = sub?.aiHours?.balanceMinutes ?? me?.aiHoursMinutes ?? null;
  const aiUnlimited = sub?.aiHours?.unlimited === true;
  const aiHoursSummary = aiUnlimited
    ? "Unlimited AI time"
    : aiMinutes !== null
      ? `${formatAiMinutes(aiMinutes)} AI time left`
      : null;

  const renewalDate = formatDate(sub?.nextBillingAt ?? null);
  const planStatusText = sub
    ? [
        sub.priceUsd > 0 ? `$${sub.priceUsd}/mo` : "Free",
        sub.cancelledAt && renewalDate
          ? `Ends ${renewalDate}`
          : renewalDate
            ? `Renews ${renewalDate}`
            : sub.status !== "active"
              ? sub.status
              : null,
      ]
        .filter(Boolean)
        .join(" · ")
    : "Plan, payments and invoices live in the Uno console.";

  return (
    <SettingsPageContainer>
      <div className="contents" data-testid="settings-account">
        <SettingsSection title="Uno account">
          {signedOut ? (
            <div className="px-4 py-4 sm:px-5" data-testid="settings-account-signed-out">
              <AccountSignInCta />
            </div>
          ) : balance.isPending && !me ? (
            <SettingsRow title="Loading account…" description="Checking your Uno session." />
          ) : (
            <div
              className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-5"
              data-testid="settings-account-profile"
            >
              <div className="flex min-w-0 items-center gap-3">
                <SidebarDAvatar who={who} className="size-10 text-sm" />
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate text-sm font-semibold text-foreground">
                      {displayName ?? "Uno account"}
                    </span>
                    <Badge variant="success" size="sm">
                      Signed in
                    </Badge>
                  </div>
                  <p className="truncate text-xs text-muted-foreground">
                    {[
                      secondaryLine,
                      transport === "desktop" ? "Desktop app keychain" : "Web session",
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {canDesktopAuth ? (
                  <>
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={authBusy !== null}
                      onClick={() => void handleDesktopSwitchAccount()}
                      data-testid="settings-account-switch"
                    >
                      <ArrowLeftRightIcon className="size-3.5" />
                      {authBusy === "switch" ? "Switching…" : "Switch account"}
                    </Button>
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={authBusy !== null}
                      onClick={() => void handleDesktopSignOut()}
                      data-testid="settings-account-sign-out"
                    >
                      <LogOutIcon className="size-3.5" />
                      {authBusy === "signout" ? "Signing out…" : "Sign out"}
                    </Button>
                  </>
                ) : null}
                {showWebLogout ? (
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      void signOutWebAccount("/logout");
                    }}
                    data-testid="settings-account-logout"
                  >
                    <LogOutIcon className="size-3.5" />
                    Sign out
                  </Button>
                ) : null}
              </div>
            </div>
          )}
        </SettingsSection>

        <SettingsSection title="Plan, AI time & balance">
          <SettingsRow
            title={
              sub ? (
                <span className="inline-flex items-center gap-2">
                  <span>{planLabel(sub.plan, sub.limits?.name)} plan</span>
                  {sub.status === "active" ? (
                    <Badge variant="outline" size="sm">
                      Active
                    </Badge>
                  ) : null}
                </span>
              ) : (
                "Your plan"
              )
            }
            description={planStatusText}
            control={
              <div className="flex flex-wrap gap-2">
                {hasAccount && !signedOut ? (
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => void navigate({ to: "/my-uno", search: { tab: "billing" } })}
                    data-testid="settings-account-billing"
                  >
                    <CreditCardIcon className="size-3.5" />
                    Plan &amp; billing
                  </Button>
                ) : null}
                <Button size="xs" variant="outline" onClick={() => openExternal(CONSOLE_URL)}>
                  Open console
                  <ArrowUpRightIcon className="size-3.5" />
                </Button>
              </div>
            }
          />

          {apiKey ? (
            <SettingsRow
              title="AI time & balance"
              description="Smart and Fast come from your AI time; Premium models from premium credit, then your balance."
              control={<UnoGatewayBalance apiKey={apiKey} />}
            />
          ) : me ? (
            <SettingsRow
              title="AI time & balance"
              description="Smart and Fast use your AI time first; extra usage and premium models draw from your wallet."
              control={
                <div className="flex flex-wrap items-center gap-3">
                  {aiHoursSummary ? (
                    <span className="text-sm font-semibold tabular-nums text-foreground">
                      {aiHoursSummary}
                    </span>
                  ) : null}
                  <span className="text-sm font-semibold tabular-nums text-foreground">
                    ${me.balanceUsd.toFixed(2)}
                  </span>
                  {!me.oneWallet && me.aiBalanceUsd > 0 ? (
                    <span className="text-xs tabular-nums text-muted-foreground">
                      +${me.aiBalanceUsd.toFixed(2)} AI credit
                    </span>
                  ) : null}
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => openExternal(consoleLinks.addMoney)}
                  >
                    Top up
                    <ArrowUpRightIcon className="size-3.5" />
                  </Button>
                </div>
              }
            />
          ) : null}
        </SettingsSection>

        <SettingsSection title="Across your account">
          <OverviewLinkRow
            icon={<BlocksIcon />}
            title="Connectors"
            description="Gmail & Calendar, Google Drive, Notion and GitHub — connect once and use on every computer."
            badge={totalAppsCount > 0 ? `${connectedAppsCount} connected` : null}
            onClick={() => void navigate({ to: "/settings/connectors" })}
            testId="account-link-connectors"
          />
          <OverviewLinkRow
            icon={<MonitorIcon />}
            title="Computers"
            description="Manage your cloud computers, this Mac/PC, sleep rules and account permissions."
            badge={machines.length > 0 ? `${onlineMachinesCount}/${machines.length} online` : null}
            onClick={() => void navigate({ to: "/settings/computer" })}
            testId="account-link-computers"
          />
          <OverviewLinkRow
            icon={<SparklesIcon />}
            title="AI Providers & connections"
            description="Connect Claude, ChatGPT, Antigravity, Grok, AWS Bedrock or API keys — configured per computer, separate from your Uno account."
            onClick={() => void navigate({ to: "/settings/ai" })}
            testId="account-link-ai-providers"
          />
          <OverviewLinkRow
            icon={<LockIcon />}
            title="Security"
            description={securityRowDescription(protection)}
            onClick={() => void navigate({ to: "/settings/security" })}
            testId="account-link-security"
          />
        </SettingsSection>
      </div>
    </SettingsPageContainer>
  );
}
