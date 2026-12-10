/**
 * Settings → Connectors: the one place for apps & tools your AI can work in.
 *
 * Clearly split by scope so it is always obvious where each connector lives
 * and where it works:
 *  1. Account apps (Google Drive, Gmail & Calendar, Notion, GitHub, Outlook):
 *     connected once to your Uno account, available to agents on every
 *     connected computer (within each assistant's permissions).
 *  2. Who can use them: live summary of which assistants can access each app.
 *  3. Tools on <selected computer>: agent email & custom MCP servers, scoped
 *     to one computer (with a picker when you have 2+ computers).
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { ChevronRightIcon, CloudIcon, GitBranchIcon, MonitorIcon } from "lucide-react";
import { useState } from "react";

import { usePrimaryEnvironmentId } from "../../environments/primary";
import { useMyComputers } from "../../localComputer/useMyComputers";
import { AssistantAvatar, avatarImageOf } from "../assistants/AssistantAvatar";
import { accessOf, connectorsLine } from "../assistants/assistantTeam.logic";
import { useConnectorItems } from "../assistants/TeammateAccess";
import { useAssistantTeam } from "../assistants/useAssistantTeam";
import { computerConnectorItems } from "../connectors/connectorsCatalog.logic";
import { ConnectorsList } from "../setup/steps/ConnectorsStep";
import { Badge } from "../ui/badge";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { useOptionalSettingsScope, useSettingsTargetMachine } from "./SettingsScopeContext";
import { SettingsPageContainer, SettingsSection } from "./settingsLayout";

export function ConnectorsSettings() {
  const navigate = useNavigate();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const scope = useOptionalSettingsScope();
  const allEnvironments = scope?.allEnvironments ?? [];
  const singleComputer = scope?.singleComputer ?? true;
  const { environmentId: defaultTargetId } = useSettingsTargetMachine();
  const [pickedEnvId, setPickedEnvId] = useState<EnvironmentId | null>(null);
  const computerEnvId =
    pickedEnvId && allEnvironments.some((env) => env.environmentId === pickedEnvId)
      ? pickedEnvId
      : (defaultTargetId ?? primaryEnvironmentId);
  const computerLabel =
    allEnvironments.find((entry) => entry.environmentId === computerEnvId)?.label ??
    "this computer";

  const { items, loading } = useConnectorItems();
  const myComputers = useMyComputers(primaryEnvironmentId);
  const team = useAssistantTeam().filter((member) => !member.revoked);
  const [details, setDetails] = useState(false);

  const appItems = items.filter((item) => item.kind === "app");
  const connectedAppNames = appItems
    .filter((item) => item.connected)
    .map((item) => ({ id: item.id, name: item.name }));

  return (
    <SettingsPageContainer>
      <div className="grid gap-2.5 sm:grid-cols-3" data-testid="settings-connectors">
        <div className="flex min-w-0 flex-col gap-1 rounded-xl border border-border bg-card px-3.5 py-3">
          <span className="flex items-center gap-2 text-[13px] font-semibold">
            <span className="text-muted-foreground">
              <CloudIcon className="size-4" />
            </span>
            Gmail, Drive, Notion
          </span>
          <span className="text-xs font-medium text-foreground">
            Your Uno account · every computer
          </span>
          <span className="text-xs leading-relaxed text-muted-foreground">
            Connect once on your account. Agents use them on any connected computer within the
            permissions you set below.
          </span>
        </div>
        <div className="flex min-w-0 flex-col gap-1 rounded-xl border border-border bg-card px-3.5 py-3">
          <span className="flex items-center gap-2 text-[13px] font-semibold">
            <span className="text-muted-foreground">
              <GitBranchIcon className="size-4" />
            </span>
            GitHub
          </span>
          <span className="text-xs font-medium text-foreground">
            Your Uno account · git on every computer
          </span>
          <span className="text-xs leading-relaxed text-muted-foreground">
            Clone, pull and push your repositories from any of your connected computers.
          </span>
        </div>
        <div className="flex min-w-0 flex-col gap-1 rounded-xl border border-border bg-card px-3.5 py-3">
          <span className="flex items-center gap-2 text-[13px] font-semibold">
            <span className="text-muted-foreground">
              <MonitorIcon className="size-4" />
            </span>
            Custom MCP &amp; agent email
          </span>
          <span className="text-xs font-medium text-foreground">Only on {computerLabel}</span>
          <span className="text-xs leading-relaxed text-muted-foreground">
            MCP servers added by URL and the AI mailbox live on one computer and reach chats running
            there.
          </span>
        </div>
      </div>

      <SettingsSection
        title="Account apps"
        headerAction={
          <Badge variant="outline" size="sm">
            {loading ? "All computers" : `${connectedAppNames.length} connected · All computers`}
          </Badge>
        }
      >
        <ConnectorsList
          section="account"
          environmentId={computerEnvId}
          className="rounded-none border-0"
        />
      </SettingsSection>

      {team.length > 0 ? (
        <SettingsSection
          title="Who can use these apps"
          headerAction={
            <span className="text-[11px] text-muted-foreground">Click an assistant to edit</span>
          }
        >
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
                <span className="w-28 shrink-0 truncate text-sm font-medium">
                  {member.profile.name}
                </span>
                <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                  {connectedAppNames.length === 0
                    ? "Connect an app above first"
                    : connectorsLine(access.connectors, connectedAppNames)}
                </span>
                <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
              </button>
            );
          })}
        </SettingsSection>
      ) : null}

      <SettingsSection
        title={`Tools on ${computerLabel}`}
        headerAction={
          !singleComputer && computerEnvId ? (
            <Select
              value={computerEnvId}
              onValueChange={(value) => {
                if (typeof value === "string") setPickedEnvId(value as EnvironmentId);
              }}
            >
              <SelectTrigger
                size="xs"
                className="h-6 min-w-32 text-xs"
                aria-label="Select computer"
              >
                <SelectValue>{computerLabel}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {allEnvironments.map((env) => (
                  <SelectItem key={env.environmentId} value={env.environmentId}>
                    {env.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : (
            <Badge variant="outline" size="sm">
              {computerLabel}
            </Badge>
          )
        }
      >
        <ConnectorsList
          section="computer"
          environmentId={computerEnvId}
          className="rounded-none border-0"
        />
      </SettingsSection>

      <div className="px-1">
        <button
          type="button"
          onClick={() => setDetails((value) => !value)}
          aria-expanded={details}
          className="inline-flex cursor-pointer items-center gap-0.5 text-xs text-muted-foreground hover:text-foreground"
        >
          <ChevronRightIcon className={details ? "size-3 rotate-90" : "size-3"} />
          How connectors &amp; permissions work
        </button>
        {details ? (
          <div className="mt-2 flex flex-col gap-1.5 rounded-xl border border-border px-4 py-3 text-xs">
            <p className="text-muted-foreground">
              Account apps stay in your Uno account: OAuth tokens remain in the console and never
              land on a computer. Agents on every computer get the tools through the built-in MCP
              server <code className="font-mono">uno-work</code>; for each assistant, Uno Work
              enforces its level (none / read / read+write) on every call.
            </p>
            <p className="text-muted-foreground">
              Custom MCP servers (<code className="font-mono">settings.mcpServers</code>) live on
              the selected computer only and reach chats on it (except sandboxed assistants held to
              their own projects — add an assistant-only server on that assistant&apos;s page).
              Addresses show the host only so embedded tokens stay hidden.
            </p>
            <p className="text-muted-foreground">
              GitHub connected through the Uno GitHub App provides git access (clone, pull, push) on
              your computers. Terminal CLIs like <code className="font-mono">gh</code> or custom API
              keys are governed separately in Credentials &amp; AI keys.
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
