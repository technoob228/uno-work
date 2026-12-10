/**
 * Settings → AI & Agents → Connections & accounts.
 *
 * Manages any number of AI provider connections (1, 2, 3, N) across every
 * multi-instance harness (Claude, ChatGPT/Codex, Antigravity, Gemini CLI, Grok,
 * Cursor, OpenCode, Uno Hermes, custom harnesses) — mixing subscriptions, API
 * keys, AWS Bedrock, Google Vertex / Cloud, and custom endpoints side by side.
 *
 * Each connection (including the default slot) can be named, tagged with a
 * color dot, and pinned to a specific Network exit (proxy or tunnel) with
 * fail-closed enforcement on the daemon.
 */
import {
  defaultInstanceIdForDriver,
  isProviderDriverKind,
  ProviderDriverKind,
  type EnvironmentId,
  type ProviderAuthDriver,
  type ProviderConnectionAuthPreset,
  type ProviderInstanceConfig,
  type ProviderInstanceEnvironmentVariable,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import { isSecondAccountInstance } from "@t3tools/shared/planLimitRules";
import { useQueryClient } from "@tanstack/react-query";
import { PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { ensureEnvironmentApi } from "../../environmentApi";
import {
  refreshEnvironmentProviders,
  useEnvironmentProviders,
  useEnvironmentSettings,
  useUpdateEnvironmentSettings,
} from "../../environments/settings/serverSettings";
import { cn } from "../../lib/utils";
import { normalizeProviderAccentColor } from "../../providerInstances";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { HarnessSignInDialog } from "../harness/HarnessSignInDialog";
import { useHarnessSetup } from "../harness/useHarnessSetup";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { toastManager } from "../ui/toast";
import { ConnectionNetworkExitSelect } from "./ConnectionNetworkExitSelect";
import { DRIVER_OPTION_BY_VALUE, DRIVER_OPTIONS } from "./providerDriverMeta";
import { PROVIDER_STATUS_STYLES, type ProviderStatusKey } from "./providerStatus";
import { buildProviderInstanceUpdatePatch } from "./SettingsPanels.logic";
import { SettingsRow } from "./settingsLayout";

export { isSecondAccountInstance };

const ACCENT_SWATCHES = ["#2563eb", "#16a34a", "#ea580c", "#dc2626", "#7c3aed", "#0891b2"] as const;

export const MULTI_CONNECTION_DRIVERS = DRIVER_OPTIONS.filter((option) => option.value !== "uno");

const AUTH_CAPABLE_DRIVERS = new Set<string>([
  "claudeAgent",
  "codex",
  "antigravity",
  "gemini",
  "grok",
]);

function asAuthCapableDriver(driver: ProviderDriverKind): ProviderAuthDriver | null {
  return AUTH_CAPABLE_DRIVERS.has(driver) ? (driver as unknown as ProviderAuthDriver) : null;
}

export function isAuthCapableDriver(driver: ProviderDriverKind): boolean {
  return asAuthCapableDriver(driver) !== null;
}

const PRESET_LABELS: Readonly<Record<ProviderConnectionAuthPreset, string>> = {
  oauth: "Subscription",
  apiKey: "API key",
  bedrock: "AWS Bedrock",
  vertex: "Google Vertex",
  customEndpoint: "Custom URL",
};

function presetLabel(driver: ProviderDriverKind, preset: ProviderConnectionAuthPreset): string {
  if (driver === "antigravity" && preset === "vertex") return "Google Cloud";
  return PRESET_LABELS[preset];
}

export function presetsForDriver(
  driver: ProviderDriverKind,
): ReadonlyArray<ProviderConnectionAuthPreset> {
  if (driver === "claudeAgent") {
    return ["oauth", "apiKey", "bedrock", "vertex", "customEndpoint"];
  }
  if (driver === "antigravity") {
    return ["oauth", "apiKey", "vertex"];
  }
  if (isAuthCapableDriver(driver)) {
    return ["oauth", "apiKey", "customEndpoint"];
  }
  return ["apiKey", "customEndpoint"];
}

function defaultBaseUrlEnvName(driver: ProviderDriverKind): string {
  switch (driver) {
    case "claudeAgent":
      return "ANTHROPIC_BASE_URL";
    case "gemini":
      return "GEMINI_BASE_URL";
    case "grok":
      return "XAI_BASE_URL";
    default:
      return "OPENAI_BASE_URL";
  }
}

export function defaultApiKeyEnvName(driver: ProviderDriverKind): string {
  switch (driver) {
    case "claudeAgent":
      return "ANTHROPIC_API_KEY";
    case "antigravity":
      return "ANTIGRAVITY_GEMINI_API_KEY";
    case "gemini":
      return "GEMINI_API_KEY";
    case "grok":
      return "XAI_API_KEY";
    default:
      return "OPENAI_API_KEY";
  }
}

function namePlaceholderForPreset(
  driver: ProviderDriverKind,
  preset: ProviderConnectionAuthPreset,
): string {
  switch (preset) {
    case "bedrock":
      return "e.g. AWS Bedrock Prod";
    case "vertex":
      return driver === "antigravity" ? "e.g. Work Google Cloud" : "e.g. Google Vertex";
    case "customEndpoint":
      return "e.g. OpenRouter or Local";
    case "apiKey":
      return "e.g. Work API Key";
    default:
      return "e.g. Work or Personal";
  }
}

export function detectAuthTag(
  provider: ServerProvider,
  instance: ProviderInstanceConfig | undefined,
): string | null {
  const envNames = new Set((instance?.environment ?? []).map((entry) => entry.name));
  if (envNames.has("CLAUDE_CODE_USE_BEDROCK")) return "AWS Bedrock";
  if (
    envNames.has("CLAUDE_CODE_USE_VERTEX") ||
    envNames.has("ANTIGRAVITY_GCP_PROJECT") ||
    envNames.has("ANTIGRAVITY_AUTH_METHOD") ||
    provider.auth.type === "agent-platform"
  ) {
    return provider.driver === "antigravity" ? "Google Cloud" : "Google Vertex";
  }
  if (
    envNames.has("ANTHROPIC_BASE_URL") ||
    envNames.has("OPENAI_BASE_URL") ||
    envNames.has("GEMINI_BASE_URL") ||
    envNames.has("XAI_BASE_URL")
  ) {
    return "Custom endpoint";
  }
  if (provider.auth.type === "apiKey" || provider.auth.type === "gemini-api-key") {
    return "API key";
  }
  return null;
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

function baseConfigForInstance(
  settings: ServerSettings,
  instanceId: ProviderInstanceId,
  driver: ProviderDriverKind,
): { readonly instance: ProviderInstanceConfig; readonly isDefault: boolean } {
  const defaultId = defaultInstanceIdForDriver(driver);
  const isDefault = instanceId === defaultId;
  const explicit = settings.providerInstances?.[instanceId];
  if (explicit) {
    return { instance: explicit, isDefault };
  }
  const legacyProviders = settings.providers as Record<
    string,
    ServerSettings["providers"][keyof ServerSettings["providers"]] | undefined
  >;
  const legacy = legacyProviders[driver];
  return {
    isDefault,
    instance: {
      driver,
      enabled: legacy?.enabled ?? true,
      ...(legacy ? { config: legacy } : {}),
    },
  };
}

function ColorSwatchPicker({
  value,
  onChange,
  disabled,
}: {
  readonly value: string;
  readonly onChange: (color: string) => void;
  readonly disabled?: boolean;
}) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {ACCENT_SWATCHES.map((swatch) => {
        const selected = value.toLowerCase() === swatch;
        return (
          <button
            key={swatch}
            type="button"
            disabled={disabled}
            className={cn(
              "size-5 cursor-pointer rounded-full border transition disabled:opacity-50",
              selected
                ? "scale-110 border-foreground ring-2 ring-ring ring-offset-1 ring-offset-background"
                : "border-black/10 hover:scale-105 dark:border-white/20",
            )}
            style={{ backgroundColor: swatch }}
            onClick={() => onChange(swatch)}
            aria-label={`Color ${swatch}`}
          />
        );
      })}
      {value ? (
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={disabled}
          className="h-6 px-1.5 text-[11px] text-muted-foreground"
          onClick={() => onChange("")}
        >
          Clear
        </Button>
      ) : null}
    </div>
  );
}

function AccountSignIn({
  environmentId,
  driver,
  instanceId,
  name,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly driver: ProviderAuthDriver;
  readonly instanceId: ProviderInstanceId;
  readonly name: string;
  readonly onClose: () => void;
}) {
  const setup = useHarnessSetup(environmentId, { instanceId });
  const queryClient = useQueryClient();
  const signedIn = setup.authJobs[driver]?.state === "succeeded";
  useEffect(() => {
    if (signedIn) void queryClient.invalidateQueries({ queryKey: ["home", "plan-limits"] });
  }, [queryClient, signedIn]);
  return (
    <HarnessSignInDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      driver={driver}
      label={name}
      job={setup.authJobs[driver]}
      onStart={(input) => void setup.startAuth({ driver, ...input })}
      onCancel={() => void setup.cancelAuth(driver)}
      onSubmitCode={(code) => void setup.submitAuthCode({ driver, code })}
      onReset={() => setup.clearAuth(driver)}
    />
  );
}

function AddConnectionDialog({
  environmentId,
  initialDriver,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly initialDriver?: ProviderDriverKind;
  readonly onClose: () => void;
}) {
  const [driver, setDriver] = useState<ProviderDriverKind>(
    initialDriver ?? ProviderDriverKind.make("claudeAgent"),
  );
  const availablePresets = useMemo(() => presetsForDriver(driver), [driver]);
  const [preset, setPreset] = useState<ProviderConnectionAuthPreset>(
    availablePresets[0] ?? "oauth",
  );
  const [name, setName] = useState("");
  const [accentColor, setAccentColor] = useState<string>(ACCENT_SWATCHES[0]);
  const [networkExitId, setNetworkExitId] = useState<string | undefined>(undefined);

  // Preset-specific optional env fields.
  const [awsRegion, setAwsRegion] = useState("us-east-1");
  const [awsProfile, setAwsProfile] = useState("");
  const [awsAccessKeyId, setAwsAccessKeyId] = useState("");
  const [awsSecretAccessKey, setAwsSecretAccessKey] = useState("");
  const [vertexRegion, setVertexRegion] = useState("us-east5");
  const [antigravityLocation, setAntigravityLocation] = useState("global");
  const [vertexProjectId, setVertexProjectId] = useState("");
  const [gcpCredentialsPath, setGcpCredentialsPath] = useState("");
  const [customBaseUrl, setCustomBaseUrl] = useState("");
  const [inlineApiKey, setInlineApiKey] = useState("");
  const [overrideModel, setOverrideModel] = useState("");

  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState<{
    readonly instanceId: ProviderInstanceId;
    readonly displayName: string;
    readonly driver: ProviderAuthDriver;
  } | null>(null);

  useEffect(() => {
    if (!availablePresets.includes(preset)) {
      setPreset(availablePresets[0] ?? "apiKey");
    }
  }, [availablePresets, preset]);

  const driverLabel = DRIVER_OPTION_BY_VALUE[driver]?.label ?? String(driver);

  const buildEnvironment = (): ProviderInstanceEnvironmentVariable[] => {
    const vars: ProviderInstanceEnvironmentVariable[] = [];
    const push = (envName: string, rawValue: string, sensitive: boolean) => {
      const trimmed = rawValue.trim();
      if (!trimmed) return;
      vars.push({ name: envName, value: trimmed, sensitive });
    };
    if (preset === "bedrock") {
      push("AWS_REGION", awsRegion, false);
      push("AWS_PROFILE", awsProfile, false);
      push("AWS_ACCESS_KEY_ID", awsAccessKeyId, true);
      push("AWS_SECRET_ACCESS_KEY", awsSecretAccessKey, true);
      push("ANTHROPIC_MODEL", overrideModel, false);
    } else if (preset === "vertex") {
      if (driver === "antigravity") {
        push("ANTIGRAVITY_GCP_LOCATION", antigravityLocation, false);
        push("ANTIGRAVITY_GCP_PROJECT", vertexProjectId, false);
        push("ANTIGRAVITY_GOOGLE_APPLICATION_CREDENTIALS", gcpCredentialsPath, false);
      } else {
        push("CLOUD_ML_REGION", vertexRegion, false);
        push("ANTHROPIC_VERTEX_PROJECT_ID", vertexProjectId, false);
        push("ANTHROPIC_MODEL", overrideModel, false);
      }
    } else if (preset === "customEndpoint") {
      push(defaultBaseUrlEnvName(driver), customBaseUrl, false);
      push(defaultApiKeyEnvName(driver), inlineApiKey, true);
    } else if (preset === "apiKey") {
      push(defaultApiKeyEnvName(driver), inlineApiKey, true);
    }
    return vars;
  };

  const add = async () => {
    const trimmedName = name.trim();
    if (busy || trimmedName.length === 0) return;
    setBusy(true);
    try {
      const environment = buildEnvironment();
      const normalizedAccent = normalizeProviderAccentColor(accentColor);
      const result = await ensureEnvironmentApi(environmentId).unoComputer.providerAccountAdd({
        driver,
        name: trimmedName,
        preset,
        ...(normalizedAccent ? { accentColor: normalizedAccent } : {}),
        ...(networkExitId ? { networkExitId } : {}),
        ...(environment.length > 0 ? { environment } : {}),
      });
      await refreshEnvironmentProviders(environmentId, result.instanceId).catch(() => undefined);

      const authDriver = asAuthCapableDriver(driver);
      const shouldOpenSignIn =
        authDriver !== null &&
        (preset === "oauth" || (preset === "apiKey" && inlineApiKey.trim().length === 0));
      if (shouldOpenSignIn && authDriver) {
        setAdded({
          instanceId: result.instanceId,
          displayName: result.displayName,
          driver: authDriver,
        });
        return;
      }

      toastManager.add({
        type: "success",
        title: `${result.displayName} added`,
        description: "Available in the model picker and project defaults.",
      });
      onClose();
    } catch (error) {
      toastManager.add({
        type: "error",
        title: `Couldn't add ${driverLabel} connection`,
        description: errorText(error),
      });
    } finally {
      setBusy(false);
    }
  };

  if (added) {
    return (
      <AccountSignIn
        environmentId={environmentId}
        driver={added.driver}
        instanceId={added.instanceId}
        name={added.displayName}
        onClose={onClose}
      />
    );
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Add connection</DialogTitle>
          <DialogDescription>
            Each connection keeps its own credentials, color dot, and optional network exit.
          </DialogDescription>
        </DialogHeader>
        <form
          id="add-provider-connection"
          className="flex flex-col gap-3.5 px-4 pb-2 sm:px-6"
          onSubmit={(event) => {
            event.preventDefault();
            void add();
          }}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <label className="text-xs font-medium" htmlFor="add-connection-driver">
                Agent / Harness
              </label>
              <Select
                value={driver}
                onValueChange={(value) => {
                  if (value && isProviderDriverKind(value)) setDriver(value);
                }}
                disabled={busy}
              >
                <SelectTrigger id="add-connection-driver" size="sm" className="w-full">
                  <SelectValue>{driverLabel}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="start" alignItemWithTrigger={false}>
                  {MULTI_CONNECTION_DRIVERS.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>

            <div className="grid gap-1.5">
              <label className="text-xs font-medium" htmlFor="add-connection-name">
                Name <span className="text-destructive">*</span>
              </label>
              <Input
                id="add-connection-name"
                size="sm"
                value={name}
                maxLength={48}
                disabled={busy}
                onChange={(event) => setName(event.target.value)}
                placeholder={namePlaceholderForPreset(driver, preset)}
                data-testid="add-provider-account-name"
              />
            </div>
          </div>

          <div className="grid gap-1.5">
            <span className="text-xs font-medium text-foreground">Connection type</span>
            <div className="flex flex-wrap gap-1.5">
              {availablePresets.map((option) => {
                const active = preset === option;
                return (
                  <button
                    key={option}
                    type="button"
                    disabled={busy}
                    onClick={() => setPreset(option)}
                    className={cn(
                      "rounded-md border px-2 py-1 text-[11.5px] font-medium transition",
                      active
                        ? "border-primary bg-primary/10 text-foreground"
                        : "border-border bg-background text-muted-foreground hover:text-foreground",
                    )}
                    data-testid={`connection-preset-${option}`}
                  >
                    {presetLabel(driver, option)}
                  </button>
                );
              })}
            </div>
          </div>

          {preset === "bedrock" ? (
            <div className="grid gap-2.5 rounded-lg border border-border/70 bg-muted/20 p-3">
              <div className="grid gap-2 sm:grid-cols-2">
                <label className="grid gap-1">
                  <span className="text-[11px] font-medium text-muted-foreground">AWS Region</span>
                  <Input
                    value={awsRegion}
                    disabled={busy}
                    onChange={(event) => setAwsRegion(event.target.value)}
                    placeholder="us-east-1"
                  />
                </label>
                <label className="grid gap-1">
                  <span className="text-[11px] font-medium text-muted-foreground">
                    AWS Profile (optional)
                  </span>
                  <Input
                    value={awsProfile}
                    disabled={busy}
                    onChange={(event) => setAwsProfile(event.target.value)}
                    placeholder="default"
                  />
                </label>
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                <label className="grid gap-1">
                  <span className="text-[11px] font-medium text-muted-foreground">
                    Access Key ID (optional)
                  </span>
                  <Input
                    value={awsAccessKeyId}
                    disabled={busy}
                    onChange={(event) => setAwsAccessKeyId(event.target.value)}
                    placeholder="AKIA…"
                    autoComplete="off"
                  />
                </label>
                <label className="grid gap-1">
                  <span className="text-[11px] font-medium text-muted-foreground">
                    Secret Access Key (optional)
                  </span>
                  <Input
                    type="password"
                    value={awsSecretAccessKey}
                    disabled={busy}
                    onChange={(event) => setAwsSecretAccessKey(event.target.value)}
                    placeholder="Stored securely on this machine"
                    autoComplete="off"
                  />
                </label>
              </div>
              <label className="grid gap-1">
                <span className="text-[11px] font-medium text-muted-foreground">
                  Model ID override (optional)
                </span>
                <Input
                  value={overrideModel}
                  disabled={busy}
                  onChange={(event) => setOverrideModel(event.target.value)}
                  placeholder="us.anthropic.claude-sonnet-4-6"
                />
              </label>
            </div>
          ) : null}

          {preset === "vertex" && driver === "antigravity" ? (
            <div className="grid gap-2.5 rounded-lg border border-border/70 bg-muted/20 p-3">
              <div className="grid gap-2 sm:grid-cols-2">
                <label className="grid gap-1">
                  <span className="text-[11px] font-medium text-muted-foreground">
                    GCP Project ID
                  </span>
                  <Input
                    value={vertexProjectId}
                    disabled={busy}
                    onChange={(event) => setVertexProjectId(event.target.value)}
                    placeholder="my-gcp-project"
                    spellCheck={false}
                  />
                </label>
                <label className="grid gap-1">
                  <span className="text-[11px] font-medium text-muted-foreground">Location</span>
                  <Input
                    value={antigravityLocation}
                    disabled={busy}
                    onChange={(event) => setAntigravityLocation(event.target.value)}
                    placeholder="global"
                    spellCheck={false}
                  />
                </label>
              </div>
              <label className="grid gap-1">
                <span className="text-[11px] font-medium text-muted-foreground">
                  Credentials JSON path (optional)
                </span>
                <Input
                  value={gcpCredentialsPath}
                  disabled={busy}
                  onChange={(event) => setGcpCredentialsPath(event.target.value)}
                  placeholder="Leave blank to use gcloud ADC"
                  spellCheck={false}
                />
                <span className="text-[10.5px] text-muted-foreground">
                  Uses <code className="font-mono">gcloud auth application-default login</code> on
                  this computer when left blank.
                </span>
              </label>
            </div>
          ) : null}

          {preset === "vertex" && driver !== "antigravity" ? (
            <div className="grid gap-2.5 rounded-lg border border-border/70 bg-muted/20 p-3">
              <div className="grid gap-2 sm:grid-cols-2">
                <label className="grid gap-1">
                  <span className="text-[11px] font-medium text-muted-foreground">
                    Cloud ML Region
                  </span>
                  <Input
                    value={vertexRegion}
                    disabled={busy}
                    onChange={(event) => setVertexRegion(event.target.value)}
                    placeholder="us-east5"
                  />
                </label>
                <label className="grid gap-1">
                  <span className="text-[11px] font-medium text-muted-foreground">
                    GCP Project ID
                  </span>
                  <Input
                    value={vertexProjectId}
                    disabled={busy}
                    onChange={(event) => setVertexProjectId(event.target.value)}
                    placeholder="my-gcp-project"
                  />
                </label>
              </div>
              <label className="grid gap-1">
                <span className="text-[11px] font-medium text-muted-foreground">
                  Model ID override (optional)
                </span>
                <Input
                  value={overrideModel}
                  disabled={busy}
                  onChange={(event) => setOverrideModel(event.target.value)}
                  placeholder="claude-sonnet-4-6@default"
                />
              </label>
            </div>
          ) : null}

          {preset === "customEndpoint" ? (
            <div className="grid gap-2.5 rounded-lg border border-border/70 bg-muted/20 p-3">
              <label className="grid gap-1">
                <span className="text-[11px] font-medium text-muted-foreground">
                  Base URL ({defaultBaseUrlEnvName(driver)})
                </span>
                <Input
                  value={customBaseUrl}
                  disabled={busy}
                  onChange={(event) => setCustomBaseUrl(event.target.value)}
                  placeholder="https://api.example.com/v1"
                  spellCheck={false}
                />
              </label>
              <label className="grid gap-1">
                <span className="text-[11px] font-medium text-muted-foreground">
                  API Key ({defaultApiKeyEnvName(driver)}, optional)
                </span>
                <Input
                  type="password"
                  value={inlineApiKey}
                  disabled={busy}
                  onChange={(event) => setInlineApiKey(event.target.value)}
                  placeholder="sk-…"
                  autoComplete="off"
                />
              </label>
            </div>
          ) : null}

          {preset === "apiKey" ? (
            <label className="grid gap-1.5">
              <span className="text-xs font-medium text-foreground">
                API Key ({defaultApiKeyEnvName(driver)})
              </span>
              <Input
                type="password"
                value={inlineApiKey}
                disabled={busy}
                onChange={(event) => setInlineApiKey(event.target.value)}
                placeholder={
                  isAuthCapableDriver(driver)
                    ? "Paste key now, or leave blank to enter in next step"
                    : "sk-…"
                }
                autoComplete="off"
              />
            </label>
          ) : null}

          <div className="grid gap-1.5">
            <span className="text-xs font-medium text-foreground">Color tag</span>
            <ColorSwatchPicker value={accentColor} onChange={setAccentColor} disabled={busy} />
          </div>

          <ConnectionNetworkExitSelect
            environmentId={environmentId}
            value={networkExitId}
            onChange={setNetworkExitId}
            disabled={busy}
          />
        </form>
        <DialogFooter>
          <Button size="sm" variant="ghost" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button
            size="sm"
            type="submit"
            form="add-provider-connection"
            disabled={busy || name.trim().length === 0}
            data-testid="add-provider-account-continue"
          >
            {busy
              ? "Adding…"
              : preset === "oauth" && isAuthCapableDriver(driver)
                ? "Add & sign in"
                : "Add connection"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function EditConnectionDialog({
  environmentId,
  settings,
  instanceId,
  driver,
  currentName,
  currentAccentColor,
  currentNetworkExitId,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly settings: ServerSettings;
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly currentName: string;
  readonly currentAccentColor: string | undefined;
  readonly currentNetworkExitId: string | undefined;
  readonly onClose: () => void;
}) {
  const { updateSettings } = useUpdateEnvironmentSettings(environmentId);
  const [name, setName] = useState(currentName);
  const [accentColor, setAccentColor] = useState(currentAccentColor ?? "");
  const [networkExitId, setNetworkExitId] = useState<string | undefined>(currentNetworkExitId);
  const [saving, setSaving] = useState(false);

  const driverLabel = DRIVER_OPTION_BY_VALUE[driver]?.label ?? String(driver);

  const save = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const { instance, isDefault } = baseConfigForInstance(settings, instanceId, driver);
      const trimmedName = name.trim();
      const normalizedAccent = normalizeProviderAccentColor(accentColor);
      const {
        displayName: _oldName,
        accentColor: _oldColor,
        networkExitId: _oldExit,
        ...rest
      } = instance;
      const nextInstance: ProviderInstanceConfig = {
        ...rest,
        ...(trimmedName.length > 0 ? { displayName: trimmedName } : {}),
        ...(normalizedAccent ? { accentColor: normalizedAccent } : {}),
        ...(networkExitId ? { networkExitId } : {}),
      };
      await updateSettings(
        buildProviderInstanceUpdatePatch({
          settings,
          instanceId,
          instance: nextInstance,
          driver,
          isDefault,
        }),
      );
      onClose();
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Couldn't save connection",
        description: errorText(error),
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>Edit {driverLabel} connection</DialogTitle>
          <DialogDescription>
            Customize how this connection appears in the model picker and choose its Network exit.
          </DialogDescription>
        </DialogHeader>
        <form
          id="edit-provider-connection"
          className="flex flex-col gap-3.5 px-4 pb-2 sm:px-6"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <label className="grid gap-1.5">
            <span className="text-xs font-medium text-foreground">Display name</span>
            <Input
              value={name}
              maxLength={48}
              disabled={saving}
              onChange={(event) => setName(event.target.value)}
              placeholder={driverLabel}
            />
          </label>
          <div className="grid gap-1.5">
            <span className="text-xs font-medium text-foreground">Color tag</span>
            <ColorSwatchPicker value={accentColor} onChange={setAccentColor} disabled={saving} />
          </div>
          <ConnectionNetworkExitSelect
            environmentId={environmentId}
            value={networkExitId}
            onChange={setNetworkExitId}
            disabled={saving}
          />
        </form>
        <DialogFooter>
          <Button size="sm" variant="ghost" disabled={saving} onClick={onClose}>
            Cancel
          </Button>
          <Button size="sm" type="submit" form="edit-provider-connection" disabled={saving}>
            {saving ? "Saving…" : "Save"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function ConnectionRow({
  environmentId,
  settings,
  provider,
  instance,
  isDefault,
  onNetworkExitChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly settings: ServerSettings;
  readonly provider: ServerProvider;
  readonly instance: ProviderInstanceConfig | undefined;
  readonly isDefault: boolean;
  readonly onNetworkExitChange: (nextExitId: string | undefined) => void;
}) {
  const [signingIn, setSigningIn] = useState(false);
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);

  const driver = provider.driver;
  const driverOption = DRIVER_OPTION_BY_VALUE[driver];
  const displayName =
    instance?.displayName?.trim() ||
    provider.displayName?.trim() ||
    driverOption?.label ||
    String(driver);
  const accentColor = normalizeProviderAccentColor(instance?.accentColor ?? provider.accentColor);
  const statusKey: ProviderStatusKey = (provider.status as ProviderStatusKey) ?? "warning";
  const statusStyle = PROVIDER_STATUS_STYLES[statusKey];
  const signedIn = provider.auth.status === "authenticated";
  const authTag = detectAuthTag(provider, instance);
  const detail = signedIn
    ? (provider.auth.email ?? provider.auth.label ?? "Signed in")
    : authTag
      ? (provider.message ?? "Configured")
      : "Not signed in";

  const remove = async () => {
    const confirmed = window.confirm(
      `Remove ${displayName} from this computer? It signs out here. Existing chats on it stay readable until you switch model.`,
    );
    if (!confirmed) return;
    setRemoving(true);
    try {
      const result = await ensureEnvironmentApi(environmentId).unoComputer.providerAccountRemove({
        instanceId: provider.instanceId,
      });
      if (result.error) {
        toastManager.add({
          type: "warning",
          title: "Removed, but it didn't sign out cleanly",
          description: result.error,
        });
      }
      await refreshEnvironmentProviders(environmentId).catch(() => undefined);
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Couldn't remove connection",
        description: errorText(error),
      });
    } finally {
      setRemoving(false);
    }
  };

  return (
    <li
      className="flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-border/70 bg-background/60 px-3 py-2.5 text-xs"
      data-testid={isDefault ? "default-connection" : "second-account"}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        <ProviderInstanceIcon
          driverKind={driver}
          displayName={displayName}
          accentColor={accentColor}
          showBadge={Boolean(accentColor)}
          statusDotClassName={statusStyle.dot}
          className="size-5 shrink-0"
          iconClassName="size-4 text-foreground/80"
          badgeClassName="right-[-0.125rem] bottom-[-0.125rem] h-2.5 min-w-2.5 text-[6px]"
        />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="truncate font-medium text-foreground">{displayName}</span>
            {authTag ? (
              <Badge variant="outline" size="sm" className="shrink-0 text-[10px]">
                {authTag}
              </Badge>
            ) : null}
          </div>
          <div className="truncate text-[11px] text-muted-foreground">
            {driverOption?.label ?? String(driver)} · {detail}
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <ConnectionNetworkExitSelect
          environmentId={environmentId}
          value={instance?.networkExitId}
          onChange={onNetworkExitChange}
          compact
          ariaLabel={`Network exit for ${displayName}`}
        />
        {isAuthCapableDriver(driver) && !signedIn && authTag !== "Google Cloud" ? (
          <Button size="xs" variant="outline" onClick={() => setSigningIn(true)}>
            Sign in
          </Button>
        ) : null}
        <Button
          size="icon-xs"
          variant="ghost"
          className="size-6 text-muted-foreground hover:text-foreground"
          onClick={() => setEditing(true)}
          aria-label={`Edit ${displayName}`}
        >
          <PencilIcon className="size-3" />
        </Button>
        {isDefault ? null : (
          <Button
            size="icon-xs"
            variant="ghost"
            className="size-6 text-muted-foreground hover:text-destructive"
            disabled={removing}
            onClick={() => void remove()}
            aria-label={`Remove ${displayName}`}
            data-testid="second-account-remove"
          >
            <Trash2Icon className="size-3" />
          </Button>
        )}
      </div>

      {signingIn && asAuthCapableDriver(driver) ? (
        <AccountSignIn
          environmentId={environmentId}
          driver={asAuthCapableDriver(driver)!}
          instanceId={provider.instanceId}
          name={displayName}
          onClose={() => setSigningIn(false)}
        />
      ) : null}

      {editing ? (
        <EditConnectionDialog
          environmentId={environmentId}
          settings={settings}
          instanceId={provider.instanceId}
          driver={driver}
          currentName={instance?.displayName ?? ""}
          currentAccentColor={accentColor}
          currentNetworkExitId={instance?.networkExitId}
          onClose={() => setEditing(false)}
        />
      ) : null}
    </li>
  );
}

export function selectAdditionalConnections(
  providers: ReadonlyArray<ServerProvider>,
  configured: Readonly<Record<string, ProviderInstanceConfig | undefined>>,
): ReadonlyArray<ServerProvider> {
  return providers
    .filter((provider) => {
      if (provider.driver === "uno") return false;
      const defaultId = defaultInstanceIdForDriver(provider.driver);
      const isDefault = provider.instanceId === defaultId;
      if (!isDefault) return true;
      const cfg = configured[provider.instanceId];
      if (
        cfg?.displayName ||
        cfg?.accentColor ||
        cfg?.networkExitId ||
        (cfg?.environment?.length ?? 0) > 0
      ) {
        return true;
      }
      return provider.auth.status === "authenticated" || provider.status === "ready";
    })
    .toSorted((a, b) => {
      if (a.driver !== b.driver) return String(a.driver).localeCompare(String(b.driver));
      const aDefault = a.instanceId === defaultInstanceIdForDriver(a.driver);
      const bDefault = b.instanceId === defaultInstanceIdForDriver(b.driver);
      if (aDefault !== bDefault) return aDefault ? -1 : 1;
      return (a.displayName ?? a.instanceId).localeCompare(b.displayName ?? b.instanceId);
    });
}

export function MultipleAccountsRows({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const settings = useEnvironmentSettings(environmentId);
  const providers = useEnvironmentProviders(environmentId);
  const { updateSettings, canMutate } = useUpdateEnvironmentSettings(environmentId);
  const [adding, setAdding] = useState(false);

  const connections = useMemo(
    () => selectAdditionalConnections(providers, settings?.providerInstances ?? {}),
    [providers, settings?.providerInstances],
  );

  const updateNetworkExit = (provider: ServerProvider, nextExitId: string | undefined) => {
    if (!settings) return;
    const { instance, isDefault } = baseConfigForInstance(
      settings,
      provider.instanceId,
      provider.driver,
    );
    const { networkExitId: _omit, ...rest } = instance;
    const nextInstance: ProviderInstanceConfig = {
      ...rest,
      ...(nextExitId ? { networkExitId: nextExitId } : {}),
    };
    void updateSettings(
      buildProviderInstanceUpdatePatch({
        settings,
        instanceId: provider.instanceId,
        instance: nextInstance,
        driver: provider.driver,
        isDefault,
      }),
    ).catch((error: unknown) => {
      toastManager.add({
        type: "error",
        title: "Couldn't update Network exit",
        description: errorText(error),
      });
    });
  };

  return (
    <SettingsRow
      title="Work, personal, Bedrock & API keys"
      description="Run multiple connections side by side across any provider — each with its own label, color dot, and optional network exit."
      control={
        <Button
          size="xs"
          variant="outline"
          disabled={!canMutate || settings === null}
          onClick={() => setAdding(true)}
          data-testid="add-provider-connection"
        >
          <PlusIcon className="mr-1 size-3.5" aria-hidden />
          Add connection
        </Button>
      }
    >
      <div className="mt-3 flex flex-col gap-2.5 pb-4" data-testid="multiple-accounts">
        {connections.length > 0 && settings ? (
          <ul className="flex flex-col gap-2">
            {connections.map((provider) => {
              const isDefault = provider.instanceId === defaultInstanceIdForDriver(provider.driver);
              const instance = settings.providerInstances?.[provider.instanceId];
              return (
                <ConnectionRow
                  key={provider.instanceId}
                  environmentId={environmentId}
                  settings={settings}
                  provider={provider}
                  instance={instance}
                  isDefault={isDefault}
                  onNetworkExitChange={(nextExitId) => updateNetworkExit(provider, nextExitId)}
                />
              );
            })}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground">No extra connections yet.</p>
        )}
      </div>

      {adding ? (
        <AddConnectionDialog environmentId={environmentId} onClose={() => setAdding(false)} />
      ) : null}
    </SettingsRow>
  );
}
