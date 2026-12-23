/**
 * Settings → Connectors (Misha 16.10): the one place for the apps your AI
 * works in. The four apps in one click (OAuth through your Uno account) and
 * servers of your own by address — the same list as the setup's Connectors
 * step (`ConnectorsList`), plus who can use them: Uno and each teammate pick
 * from what is connected here.
 *
 * Work 2.0 (Misha 14.12): the account's services only — the list, Connect /
 * Disconnect, their state, and which bots use them. Nothing about computers:
 * connecting your own computer lives in Settings → Computers.
 */
import { useNavigate } from "@tanstack/react-router";
import { ChevronRightIcon, CloudIcon, GitBranchIcon, ServerIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useState } from "react";

import { DEMO_PROTOTYPE } from "../../demo/demoFlag";
import { usePrimaryEnvironmentId } from "../../environments/primary";
import { useFeatureFlag } from "../../hooks/useFeatureFlags";
import { useMachineRows } from "../../hooks/useMachineRows";
import { useMyComputers } from "../../localComputer/useMyComputers";
import { connectorName, useFluidBots, useWorkConnectors } from "../../uno2/useUno2Data";
import { AssistantAvatar, avatarImageOf } from "../assistants/AssistantAvatar";
import { accessOf, connectorsLine } from "../assistants/assistantTeam.logic";
import { useConnectorItems } from "../assistants/TeammateAccess";
import { useAssistantTeam } from "../assistants/useAssistantTeam";
import { computerConnectorItems, connectedSummary } from "../connectors/connectorsCatalog.logic";
import { LocalComputerConnector } from "../localComputer/LocalComputerConnector";
import { ConnectorsList } from "../setup/steps/ConnectorsStep";
import { BotMonogram } from "../uno2/uno2Layout";
import { SettingsPageContainer, SettingsSection } from "./settingsLayout";

function WhereTile(props: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly where: string;
  readonly detail: string;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-xl border border-border bg-card px-3.5 py-3">
      <span className="flex items-center gap-2 text-[13px] font-semibold">
        <span className="text-muted-foreground [&_svg]:size-4">{props.icon}</span>
        {props.title}
      </span>
      <span className="text-xs font-medium text-foreground">{props.where}</span>
      <span className="text-xs text-muted-foreground">{props.detail}</span>
    </div>
  );
}

/**
 * Where a connector works, before the list (Misha 09.12: "непонятно где они
 * работают"): apps belong to the account and reach every computer; GitHub is
 * git on the computers; a server of your own stays on one computer.
 */
function WhereConnectorsWork({ computerLabel }: { readonly computerLabel: string }) {
  return (
    <div className="grid gap-2 px-1 sm:grid-cols-3" data-testid="connectors-where">
      <WhereTile
        icon={<CloudIcon />}
        title="Gmail, Drive, Notion"
        where="Your Uno account · every computer"
        detail="Uno and your agents use them on any of your computers. Each assistant gets only the apps you allow it."
      />
      <WhereTile
        icon={<GitBranchIcon />}
        title="GitHub"
        where="Your Uno account · git on every computer"
        detail="Clone, pull and push your repos from any of your computers."
      />
      <WhereTile
        icon={<ServerIcon />}
        title="Your own tools (MCP)"
        where={`Only on ${computerLabel}`}
        detail="A server you add by address works in chats on that computer."
      />
    </div>
  );
}

export function ConnectorsSettings() {
  const unoWorkV2 = useFeatureFlag("unoWorkV2");
  return unoWorkV2 ? <AccountConnectorsSettings /> : <ConnectorsSettingsV1 />;
}

/** Work 2.0: the account's connected services, worded without computers. */
function AccountConnectorsSettings() {
  const [details, setDetails] = useState(false);
  return (
    <SettingsPageContainer>
      <div className="flex flex-col gap-1 px-1" data-testid="settings-connectors">
        <h1 className="text-lg font-semibold">Connectors</h1>
        <p className="text-sm text-muted-foreground">
          Apps your AI can work in. Connect once, approve on the app’s own page, disconnect any
          time.
        </p>
      </div>

      <SettingsSection title="Apps">
        <ConnectorsList accountLevel className="rounded-none border-0" />
      </SettingsSection>

      <BotsWhoCanUseConnectors />

      <div className="px-1">
        <button
          type="button"
          onClick={() => setDetails((value) => !value)}
          aria-expanded={details}
          data-testid="connectors-details-toggle"
          className="inline-flex cursor-pointer items-center gap-0.5 text-xs text-muted-foreground hover:text-foreground"
        >
          <ChevronRightIcon className={details ? "size-3 rotate-90" : "size-3"} />
          Details
        </button>
        {details ? (
          <div className="mt-2 flex flex-col gap-1.5 rounded-xl border border-border px-4 py-3 text-xs text-muted-foreground">
            <p>
              Apps belong to your Uno account: the sign-in stays with Uno, and each bot gets only
              the apps you allow it.
            </p>
            <p>
              A server you add by address runs on the computer you add it on, and chats there get
              its tools.
            </p>
          </div>
        ) : null}
      </div>
    </SettingsPageContainer>
  );
}

/** v1: apps, your own computer, and where each kind of connector works. */
function ConnectorsSettingsV1() {
  const { items, loading } = useConnectorItems();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const myComputers = useMyComputers(primaryEnvironmentId);
  const primaryLabel =
    useMachineRows().find((row) => row.environmentId === primaryEnvironmentId)?.label ??
    "your computer";
  const [details, setDetails] = useState(false);
  const connected = items.filter((item) => item.connected);
  const names = connected
    .filter((item) => item.kind === "app")
    .map((item) => ({ id: item.id, name: item.name }));

  return (
    <SettingsPageContainer>
      <div className="flex flex-col gap-1 px-1" data-testid="settings-connectors">
        <h1 className="text-lg font-semibold">Connectors</h1>
        <p className="text-sm text-muted-foreground">
          Apps your AI can work in: Gmail and Calendar, Google Drive, Notion, GitHub. Connect once,
          approve on the app’s own page, disconnect any time.
        </p>
      </div>

      <WhereConnectorsWork computerLabel={primaryLabel} />

      <SettingsSection title={loading ? "Apps" : `Apps · ${connectedSummary(items)}`}>
        <ConnectorsList className="rounded-none border-0" />
      </SettingsSection>

      {myComputers.enabled ? (
        <SettingsSection title="Your own computer">
          <LocalComputerConnector />
        </SettingsSection>
      ) : null}

      {/* Per-teammate access ships with the team (Misha 16.10); the mock shows it already. */}
      {DEMO_PROTOTYPE ? <TeamWhoCanUseConnectors names={names} /> : null}

      <div className="px-1">
        <button
          type="button"
          onClick={() => setDetails((value) => !value)}
          aria-expanded={details}
          className="inline-flex cursor-pointer items-center gap-0.5 text-xs text-muted-foreground hover:text-foreground"
        >
          <ChevronRightIcon className={details ? "size-3 rotate-90" : "size-3"} />
          Details for developers
        </button>
        {details ? (
          <div className="mt-2 flex flex-col gap-1.5 rounded-xl border border-border px-4 py-3 text-xs">
            <p className="text-muted-foreground">
              Apps belong to your Uno account: the OAuth token stays in the console and never lands
              on a computer. Agents on every computer of the account get the tools through the
              built-in MCP server <code className="font-mono">uno-work</code>; for an assistant the
              computer’s Uno Work checks its level (none / read / read+write) on every call.
            </p>
            <p className="text-muted-foreground">
              Servers you add here (<code className="font-mono">settings.mcpServers</code>) live on{" "}
              {primaryLabel} only and reach every chat on it, except an assistant held to its
              projects. A server for one assistant only is added on that assistant’s page: its chats
              get it, in its sandbox too. Addresses show the host only: one may carry a token.
            </p>
            <p className="text-muted-foreground">
              GitHub connected through the Uno GitHub App gives git on your computers (clone, pull,
              push). It isn’t a tool in chats unless the console offers GitHub’s tools — then it
              shows in the apps above like the others.
            </p>
            <p className="text-muted-foreground">
              Not covered: a chat can still use the <code className="font-mono">gh</code> CLI or a
              key from the terminal — that goes by Keys & tokens, not by these levels.
            </p>
            {[...items, ...computerConnectorItems(myComputers.computers)].map((item) => (
              <div key={item.id} className="flex gap-2">
                <span className="w-32 shrink-0 truncate">{item.name}</span>
                <span className="min-w-0 truncate font-mono text-muted-foreground">
                  {item.tech}
                </span>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </SettingsPageContainer>
  );
}

/** v1 (prototype only): each assistant and the apps it may use. */
function TeamWhoCanUseConnectors({
  names,
}: {
  readonly names: ReadonlyArray<{ readonly id: string; readonly name: string }>;
}) {
  const navigate = useNavigate();
  const team = useAssistantTeam().filter((member) => !member.revoked);
  if (team.length === 0) return null;
  return (
    <SettingsSection title="Who can use them">
      {team.map((member) => {
        const access = accessOf(member.profile);
        return (
          <button
            key={member.key}
            type="button"
            onClick={() =>
              void navigate({
                to: "/assistants",
                search: {
                  view: "profile",
                  env: member.environmentId,
                  project: member.projectId,
                  // Its apps are on that tab (29.10).
                  tab: "apps",
                },
              })
            }
            className="flex w-full cursor-pointer items-center gap-3 border-t border-border/60 px-4 py-2.5 text-left first:border-t-0 hover:bg-accent/40 sm:px-5"
          >
            <AssistantAvatar
              emoji={member.profile.emoji}
              image={avatarImageOf(member.profile)}
              tone={member.profile.tone}
              className="size-6"
              emojiClassName="text-xs"
            />
            <span className="w-24 shrink-0 truncate text-sm font-medium">
              {member.profile.name}
            </span>
            <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
              {names.length === 0 ? "—" : connectorsLine(access.connectors, names)}
            </span>
            <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
          </button>
        );
      })}
    </SettingsSection>
  );
}

/**
 * `Gmail & Calendar (a@x, b@y), Notion`: each app once; or that the bot has
 * none yet. A bot with the whole app reads every account of it, so when there
 * are several (`severalAccounts`) the line says `(all accounts)`.
 */
export function botConnectorsLine(
  connectors: readonly string[] | undefined,
  severalAccounts: ReadonlySet<string> = new Set(),
): string {
  if (!connectors || connectors.length === 0) return "No connectors yet";
  const accounts = new Map<string, string[]>();
  const whole = new Set<string>();
  for (const key of connectors) {
    const colon = key.startsWith("mcp:") ? -1 : key.indexOf(":");
    const app = connectorName(colon > 0 ? key.slice(0, colon) : key);
    accounts.set(app, [...(accounts.get(app) ?? []), ...(colon > 0 ? [key.slice(colon + 1)] : [])]);
    if (severalAccounts.has(key)) whole.add(app);
  }
  return [...accounts]
    .map(([app, mine]) =>
      whole.has(app)
        ? `${app} (all accounts)`
        : mine.length > 0
          ? `${app} (${mine.join(", ")})`
          : app,
    )
    .join(", ");
}

/** Work 2.0: live bots and the connectors each may use; a row opens its Access tab. */
function BotsWhoCanUseConnectors() {
  const navigate = useNavigate();
  const { bots, isError } = useFluidBots();
  const { connectors } = useWorkConnectors();
  const connected = connectors.filter((item) => item.connected).map((item) => item.provider);
  const severalAccounts = new Set(
    connected.filter((provider, index) => connected.indexOf(provider) !== index),
  );
  if (isError || bots.length === 0) return null;
  return (
    <SettingsSection title="Who can use them">
      {bots.map((bot) => (
        <button
          key={bot.id}
          type="button"
          data-testid={`connectors-bot-${bot.id}`}
          onClick={() =>
            void navigate({
              to: "/bots/$botId/settings",
              params: { botId: bot.id },
              search: { tab: "access" },
            })
          }
          className="flex w-full cursor-pointer items-center gap-3 border-t border-border/60 px-4 py-2.5 text-left first:border-t-0 hover:bg-accent/40 sm:px-5"
        >
          <BotMonogram name={bot.name} size="md" />
          <span className="w-28 shrink-0 truncate text-sm font-medium sm:w-44">{bot.name}</span>
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
            {botConnectorsLine(bot.connectors, severalAccounts)}
          </span>
          <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
        </button>
      ))}
    </SettingsSection>
  );
}
