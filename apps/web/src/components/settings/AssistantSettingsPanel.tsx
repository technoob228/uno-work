/**
 * App-level assistant settings: environment-wide compute runtime defaults
 * (Instant VM sizing, network exit, Bot-protected Persistent VM confirmation,
 * and startup environment passport) plus capability tokens for EXTERNAL brains
 * (e.g. a Hermes sidecar over MCP).
 * Everything about a specific assistant (access, connectors, context files)
 * lives in that assistant's own settings: sidebar -> Assistants -> gear.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { BotIcon, CpuIcon, KeyRoundIcon, ShieldCheckIcon } from "lucide-react";
import {
  COMPUTE_NETWORK_EXIT_PATTERN,
  type InstantVmProfilePreset,
  type ManagerCapabilityTokenDescriptor,
  type ManagerTokenId,
  isAssistantProjectId,
} from "@t3tools/contracts";

import { useSettings, useUpdateSettings } from "../../hooks/useSettings";
import { listManagerTokens, ManagerApiError, revokeManagerToken } from "../../lib/managerApi";
import { useServerProviders } from "../../rpc/serverState";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { classifyAiExecutionMode } from "./aiExecutionMode";
import {
  BotProtectedConfirmDialog,
  type BotProtectedConfirmTarget,
} from "./BotProtectedConfirmDialog";
import {
  INSTANT_VM_NETWORK_EXIT_OPTIONS,
  INSTANT_VM_PROFILE_OPTIONS,
  describeInstantVmNetworkExit,
  selectInstantVmProfile,
} from "./instantVmProfile";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { TaskEnvironmentPassport } from "./TaskEnvironmentPassport";

const isAssistantOwnedToken = (token: ManagerCapabilityTokenDescriptor): boolean =>
  token.label.startsWith("assistant:") ||
  token.label === "assistant-inapp" ||
  isAssistantProjectId(token.label.replace(/^assistant:/, ""));

type NetworkExitSelectKind = "any" | "account:default" | "none";

function toNetworkExitSelectKind(value: string): NetworkExitSelectKind {
  if (value === "none") return "none";
  if (value.startsWith("account:") || value.startsWith("clean:") || value.startsWith("proxy:")) {
    return "account:default";
  }
  return "any";
}

export function AssistantSettingsPanel() {
  const settings = useSettings();
  const { updateSettings } = useUpdateSettings();
  const serverProviders = useServerProviders();

  const [tokens, setTokens] = useState<ReadonlyArray<ManagerCapabilityTokenDescriptor> | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [customImageDraft, setCustomImageDraft] = useState(
    () => settings.compute?.customInstantImage ?? "",
  );
  const [accountExitDraft, setAccountExitDraft] = useState(() => {
    const exit = settings.compute?.defaultNetworkExit ?? "any";
    return exit.startsWith("account:") ? exit.slice("account:".length) : "default";
  });
  const [previewConfirmTarget, setPreviewConfirmTarget] =
    useState<BotProtectedConfirmTarget | null>(null);

  const computeSettings = settings.compute;
  const profilePreset = computeSettings.instantVmProfile;
  const networkExit = computeSettings.defaultNetworkExit;
  const botProtectedEnabled = computeSettings.requireConfirmationForBotProtected;
  const networkExitKind = toNetworkExitSelectKind(networkExit);

  useEffect(() => {
    setCustomImageDraft(computeSettings.customInstantImage);
  }, [computeSettings.customInstantImage]);

  useEffect(() => {
    if (networkExit.startsWith("account:")) {
      setAccountExitDraft(networkExit.slice("account:".length));
    }
  }, [networkExit]);

  const refresh = useCallback(async () => {
    try {
      const result = await listManagerTokens();
      setTokens(result.tokens);
      setError(null);
    } catch (cause) {
      setError(
        cause instanceof ManagerApiError ? cause.message : "Failed to load assistant tokens.",
      );
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleRevoke = useCallback(
    (tokenId: ManagerTokenId) => {
      void revokeManagerToken(tokenId).finally(() => void refresh());
    },
    [refresh],
  );

  const primaryAiExecutionMode = useMemo(() => {
    const selectedInstanceId = settings.textGenerationModelSelection.instanceId;
    const configuredInstance = settings.providerInstances?.[selectedInstanceId];
    const liveProvider = serverProviders.find(
      (provider) => provider.instanceId === selectedInstanceId,
    );
    return classifyAiExecutionMode({
      driver: String(configuredInstance?.driver ?? liveProvider?.driver ?? selectedInstanceId),
      executionMode: configuredInstance?.executionMode,
      auth: liveProvider?.auth,
      environment: configuredInstance?.environment,
      config: configuredInstance?.config,
    });
  }, [
    serverProviders,
    settings.providerInstances,
    settings.textGenerationModelSelection.instanceId,
  ]);

  const sampleProfile = useMemo(
    () =>
      selectInstantVmProfile({
        preset: profilePreset,
        customImage: computeSettings.customInstantImage,
        description: "Run coding task and unit tests",
      }),
    [profilePreset, computeSettings.customInstantImage],
  );

  const selectedProfileMeta =
    INSTANT_VM_PROFILE_OPTIONS.find((option) => option.value === profilePreset) ??
    INSTANT_VM_PROFILE_OPTIONS[0]!;
  const selectedNetworkMeta = describeInstantVmNetworkExit(networkExit);

  const externalTokens = (tokens ?? []).filter(
    (token) => token.revokedAt === null && !isAssistantOwnedToken(token),
  );

  const updateComputeSettings = useCallback(
    (patch: Partial<typeof computeSettings>) => {
      updateSettings({ compute: { ...computeSettings, ...patch } });
    },
    [computeSettings, updateSettings],
  );

  const commitAccountExit = (rawSlug: string) => {
    const slug = rawSlug.trim() || "default";
    const candidate = `account:${slug}`;
    if (!COMPUTE_NETWORK_EXIT_PATTERN.test(candidate)) return;
    updateComputeSettings({ defaultNetworkExit: candidate });
  };

  return (
    <SettingsPageContainer>
      {error ? (
        <div className="rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3 text-xs text-destructive">
          {error}
        </div>
      ) : null}

      <SettingsSection title="Assistants" icon={<BotIcon className="size-3.5" />}>
        <SettingsRow
          title="Per-assistant settings moved"
          description="Access, permissions, Telegram bots, instructions and skills are configured per assistant."
          control={
            <Button size="xs" variant="outline" render={<Link to="/assistant" />}>
              Open assistants
            </Button>
          }
        />
      </SettingsSection>

      <SettingsSection title="Instant VM runtime" icon={<CpuIcon className="size-3.5" />}>
        <SettingsRow
          title="Default Instant VM size"
          description={selectedProfileMeta.description}
          control={
            <Select
              value={profilePreset}
              onValueChange={(value) => {
                updateComputeSettings({ instantVmProfile: value as InstantVmProfilePreset });
              }}
            >
              <SelectTrigger className="w-full sm:w-56" aria-label="Default Instant VM size">
                <SelectValue>{selectedProfileMeta.label}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {INSTANT_VM_PROFILE_OPTIONS.map((option) => (
                  <SelectItem key={option.value} hideIndicator value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />

        {profilePreset === "custom_image" ? (
          <SettingsRow
            title="Custom project image"
            description="Snapshot or container image used when starting Instant VMs for bot tasks."
            control={
              <Input
                className="w-full sm:w-56"
                value={customImageDraft}
                placeholder="e.g. uno-project-dev:latest"
                aria-label="Custom project image"
                onChange={(event) => setCustomImageDraft(event.target.value)}
                onBlur={() =>
                  updateComputeSettings({ customInstantImage: customImageDraft.trim() })
                }
              />
            }
          />
        ) : null}

        <SettingsRow
          title="Instant VM network"
          description={selectedNetworkMeta.description}
          control={
            <Select
              value={networkExitKind}
              onValueChange={(value) => {
                const nextValue = value as NetworkExitSelectKind;
                updateComputeSettings({
                  defaultNetworkExit:
                    nextValue === "account:default"
                      ? `account:${accountExitDraft.trim() || "default"}`
                      : nextValue,
                });
              }}
            >
              <SelectTrigger className="w-full sm:w-56" aria-label="Instant VM network">
                <SelectValue>{selectedNetworkMeta.label}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {INSTANT_VM_NETWORK_EXIT_OPTIONS.map((option) => (
                  <SelectItem key={option.value} hideIndicator value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />

        {networkExitKind === "account:default" ? (
          <SettingsRow
            title="Account exit ID"
            description="Identifier of your Clean IP or saved proxy exit (routed via a one-time relay token, never static credentials)."
            control={
              <Input
                className="w-full sm:w-56"
                value={accountExitDraft}
                placeholder="default"
                aria-label="Account exit ID"
                onChange={(event) => setAccountExitDraft(event.target.value)}
                onBlur={() => commitAccountExit(accountExitDraft)}
              />
            }
          />
        ) : null}

        <SettingsRow
          title="Bot-protected Persistent VMs"
          description="Require explicit human confirmation whenever a bot or assistant targets a Bot-protected Persistent VM (never executes silently)."
          status={
            <span className="inline-flex items-center gap-1.5 text-[11px]">
              <ShieldCheckIcon className="size-3.5 text-muted-foreground" aria-hidden />
              <span>
                {botProtectedEnabled
                  ? "Enabled — bots prompt before touching Persistent VMs"
                  : "Disabled for local preview — server-side Bot-protected flag still applies"}
              </span>
            </span>
          }
          control={
            <div className="flex items-center gap-2">
              <Button
                size="xs"
                variant="outline"
                onClick={() =>
                  setPreviewConfirmTarget({
                    boxId: 395,
                    vmName: "uno-work",
                    command: "systemctl status app",
                    reason: "Assistant requested a health check on your Persistent VM.",
                  })
                }
              >
                Preview prompt
              </Button>
              <Switch
                checked={botProtectedEnabled}
                onCheckedChange={(checked) =>
                  updateComputeSettings({
                    requireConfirmationForBotProtected: Boolean(checked),
                  })
                }
                aria-label="Require confirmation for Bot-protected Persistent VMs"
              />
            </div>
          }
        />

        <div className="border-t border-border/60 px-4 py-3.5 sm:px-5">
          <TaskEnvironmentPassport
            title="Startup environment passport preview"
            vmMode="instant"
            profile={sampleProfile}
            networkExit={networkExit}
            aiExecutionMode={primaryAiExecutionMode}
            botProtected={botProtectedEnabled}
          />
        </div>
      </SettingsSection>

      <SettingsSection
        title="External brains (advanced)"
        icon={<KeyRoundIcon className="size-3.5" />}
      >
        {tokens === null ? (
          <SettingsRow title="Loading…" description="" />
        ) : externalTokens.length === 0 ? (
          <SettingsRow
            title="No external tokens"
            description="Capability tokens let an external agent (e.g. a Hermes sidecar) use the manager tools over MCP at /api/manager/mcp. Assistants manage their own tokens automatically."
          />
        ) : (
          externalTokens.map((token) => (
            <SettingsRow
              key={token.tokenId}
              title={token.label}
              description={`created ${new Date(token.createdAt).toLocaleString()}`}
              status={
                <span className="flex gap-1">
                  {token.scopes.map((scope) => (
                    <Badge key={scope} variant="outline">
                      {scope}
                    </Badge>
                  ))}
                </span>
              }
              control={
                <Button
                  size="xs"
                  variant="destructive-outline"
                  onClick={() => handleRevoke(token.tokenId)}
                >
                  Revoke
                </Button>
              }
            />
          ))
        )}
      </SettingsSection>

      <BotProtectedConfirmDialog
        open={previewConfirmTarget !== null}
        target={previewConfirmTarget}
        onOpenChange={(open) => {
          if (!open) setPreviewConfirmTarget(null);
        }}
        onConfirm={() => setPreviewConfirmTarget(null)}
      />
    </SettingsPageContainer>
  );
}
