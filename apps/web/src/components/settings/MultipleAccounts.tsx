/**
 * Settings → AI & Agents → "AI provider accounts": unified list of ALL
 * connections & authorizations across multi-instance harnesses on the selected
 * computer (Claude, Codex, Gemini, Grok, Cursor, OpenCode, Hermes, Custom).
 *
 * Supports unlimited connections side by side (e.g. Work subscription,
 * Personal subscription, AWS Bedrock, Google Vertex, API keys) — no 2-account
 * cap and no anti-abuse gate. Every connection (including the primary one) can
 * be named and color-tagged with a dot badge.
 *
 * Extension slots for sibling work (`networkExitId` per connection & quick
 * project binding picker) sit cleanly in `ConnectionRow`.
 */
import {
  defaultInstanceIdForDriver,
  type EnvironmentId,
  type ProviderAuthDriver,
  ProviderDriverKind,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { isSecondAccountInstance } from "@t3tools/shared/planLimitRules";
import { useQueryClient } from "@tanstack/react-query";
import { PencilIcon, PlusIcon } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { ensureEnvironmentApi } from "../../environmentApi";
import { useEnvironmentPlanFeatures } from "../../environments/planLimitsSupport";
import {
  refreshEnvironmentProviders,
  useEnvironmentProviders,
  useEnvironmentSettings,
  useUpdateEnvironmentSettings,
} from "../../environments/settings/serverSettings";
import { normalizeProviderAccentColor } from "../../providerInstances";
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
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { toastManager } from "../ui/toast";
import { AddProviderInstanceDialog } from "./AddProviderInstanceDialog";
import { getDriverOption } from "./providerDriverMeta";
import { buildProviderInstanceUpdatePatch } from "./SettingsPanels.logic";
import { SettingsRow } from "./settingsLayout";

export { isSecondAccountInstance };

/** Drivers that cannot have multiple independent instances (account-level / single-daemon). */
const SINGLE_INSTANCE_DRIVERS: ReadonlySet<string> = new Set(["uno", "antigravity"]);

const CONNECTION_ACCENT_SWATCHES = [
  "#2563eb",
  "#16a34a",
  "#ea580c",
  "#7c3aed",
  "#0891b2",
  "#dc2626",
] as const;

const PROVIDER_LABEL: Readonly<Record<ProviderAuthDriver, string>> = {
  claudeAgent: "Claude",
  codex: "ChatGPT",
  gemini: "Gemini",
  grok: "Grok",
  antigravity: "Google",
};

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

function authModeBadge(
  provider: ServerProvider,
  config: ProviderInstanceConfig | undefined,
): string | null {
  const envNames = new Set((config?.environment ?? []).map((entry) => entry.name));
  if (envNames.has("CLAUDE_CODE_USE_BEDROCK")) return "AWS Bedrock";
  if (envNames.has("CLAUDE_CODE_USE_VERTEX")) return "Google Vertex";
  if (provider.auth.type === "apiKey") return "API key";
  if (provider.auth.type === "subscription") return "Subscription";
  if (provider.auth.status === "authenticated") return "Signed in";
  return null;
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
      accountOnly
      onStart={(input) => void setup.startAuth({ driver, ...input })}
      onCancel={() => void setup.cancelAuth(driver)}
      onSubmitCode={(code) => void setup.submitAuthCode({ driver, code })}
      onReset={() => setup.clearAuth(driver)}
    />
  );
}

function AddOAuthAccountDialog({
  environmentId,
  driver,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly driver: ProviderAuthDriver;
  readonly onClose: () => void;
}) {
  const [name, setName] = useState("Work");
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState<{
    readonly instanceId: ProviderInstanceId;
    readonly displayName: string;
  } | null>(null);
  const label = PROVIDER_LABEL[driver];

  const add = async () => {
    if (busy || name.trim().length === 0) return;
    setBusy(true);
    try {
      const result = await ensureEnvironmentApi(environmentId).unoComputer.providerAccountAdd({
        driver,
        name: name.trim(),
      });
      await refreshEnvironmentProviders(environmentId, result.instanceId).catch(() => undefined);
      setAdded(result);
    } catch (error) {
      toastManager.add({
        type: "error",
        title: `Couldn't add a ${label} connection`,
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
        driver={driver}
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
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>Add {label} subscription</DialogTitle>
          <DialogDescription>
            Creates a separate sign-in folder on this computer with its own limits and entry in the
            model picker.
          </DialogDescription>
        </DialogHeader>
        <form
          id="add-provider-account"
          className="flex flex-col gap-1.5 px-4 pb-2 sm:px-6"
          onSubmit={(event) => {
            event.preventDefault();
            void add();
          }}
        >
          <label className="text-xs font-medium" htmlFor="add-provider-account-name">
            Name
          </label>
          <Input
            id="add-provider-account-name"
            value={name}
            maxLength={32}
            disabled={busy}
            onChange={(event) => setName(event.target.value)}
            placeholder="Work, Personal, Client…"
            data-testid="add-provider-account-name"
          />
        </form>
        <DialogFooter>
          <Button size="sm" variant="ghost" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button
            size="sm"
            type="submit"
            form="add-provider-account"
            disabled={busy || name.trim().length === 0}
            data-testid="add-provider-account-continue"
          >
            {busy ? "Adding…" : "Continue"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function EditConnectionIdentityDialog({
  environmentId,
  provider,
  existingConfig,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly provider: ServerProvider;
  readonly existingConfig: ProviderInstanceConfig | undefined;
  readonly onClose: () => void;
}) {
  const settings = useEnvironmentSettings(environmentId);
  const { updateSettings } = useUpdateEnvironmentSettings(environmentId);
  const driverLabel = getDriverOption(provider.driver)?.label ?? provider.driver;
  const [displayName, setDisplayName] = useState(
    existingConfig?.displayName ?? provider.displayName ?? driverLabel,
  );
  const [accentColor, setAccentColor] = useState(
    normalizeProviderAccentColor(existingConfig?.accentColor ?? provider.accentColor) ?? "",
  );
  const [saving, setSaving] = useState(false);

  const save = async () => {
    if (!settings || saving) return;
    setSaving(true);
    try {
      const driver = ProviderDriverKind.make(provider.driver);
      const isDefault = provider.instanceId === defaultInstanceIdForDriver(driver);
      const trimmedName = displayName.trim();
      const base: ProviderInstanceConfig = existingConfig ?? {
        driver,
        enabled: true,
      };
      const nextInstance: ProviderInstanceConfig = {
        ...base,
        ...(trimmedName ? { displayName: trimmedName } : {}),
        ...(accentColor ? { accentColor } : {}),
      };
      await updateSettings(
        buildProviderInstanceUpdatePatch({
          settings,
          instanceId: provider.instanceId,
          instance: nextInstance,
          driver,
          isDefault,
        }),
      );
      await refreshEnvironmentProviders(environmentId, provider.instanceId).catch(() => undefined);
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
          <DialogTitle>Edit connection</DialogTitle>
          <DialogDescription>
            Name and color dot shown in the model picker so you can tell Work, Personal and cloud
            backends apart at a glance.
          </DialogDescription>
        </DialogHeader>
        <form
          id="edit-provider-connection"
          className="flex flex-col gap-4 px-4 pb-2 sm:px-6"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-medium" htmlFor="edit-connection-name">
              Display name
            </label>
            <Input
              id="edit-connection-name"
              value={displayName}
              maxLength={40}
              disabled={saving}
              onChange={(event) => setDisplayName(event.target.value)}
              placeholder={`${driverLabel} · Work`}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium">Color marker</span>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setAccentColor("")}
                className={`inline-flex h-7 cursor-pointer items-center rounded-full border px-2.5 text-xs ${
                  accentColor === ""
                    ? "border-foreground bg-accent font-medium text-foreground"
                    : "border-border text-muted-foreground hover:text-foreground"
                }`}
              >
                None
              </button>
              {CONNECTION_ACCENT_SWATCHES.map((hex) => (
                <button
                  key={hex}
                  type="button"
                  aria-label={`Pick color ${hex}`}
                  aria-pressed={accentColor === hex}
                  onClick={() => setAccentColor(hex)}
                  className={`grid size-7 cursor-pointer place-items-center rounded-full border transition-transform ${
                    accentColor === hex ? "scale-110 border-foreground" : "border-border"
                  }`}
                >
                  <span className="size-4 rounded-full" style={{ backgroundColor: hex }} />
                </button>
              ))}
            </div>
          </div>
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
  provider,
  config,
  isPrimary,
  pinnedProjectCount,
}: {
  readonly environmentId: EnvironmentId;
  readonly provider: ServerProvider;
  readonly config: ProviderInstanceConfig | undefined;
  readonly isPrimary: boolean;
  readonly pinnedProjectCount: number;
}) {
  const [signingIn, setSigningIn] = useState(false);
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);

  const driverOption = getDriverOption(provider.driver);
  const DriverIcon = driverOption?.icon;
  const driverLabel = driverOption?.label ?? provider.driver;
  const displayName = config?.displayName ?? provider.displayName ?? driverLabel;
  const accentColor = normalizeProviderAccentColor(config?.accentColor ?? provider.accentColor);
  const signedIn = provider.auth.status === "authenticated";
  const authBadge = authModeBadge(provider, config);
  const canOAuthSignIn =
    !isPrimary && (provider.driver === "claudeAgent" || provider.driver === "codex");

  const statusParts = [
    driverLabel !== displayName ? driverLabel : null,
    signedIn ? (provider.auth.email ?? provider.auth.label ?? "Connected") : "Not signed in",
    pinnedProjectCount > 0
      ? `${pinnedProjectCount} ${pinnedProjectCount === 1 ? "project" : "projects"}`
      : null,
  ].filter(Boolean);

  const remove = async () => {
    const confirmed = window.confirm(
      `Remove ${displayName} from this computer? Chats using it will ask for another model.`,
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
          title: "Removed, but sign-out didn't finish",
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
      className="flex flex-col gap-2 border-t border-border/60 px-4 py-3 first:border-t-0 sm:flex-row sm:items-center sm:justify-between sm:px-5"
      data-testid={isPrimary ? "primary-account" : "second-account"}
    >
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <span className="relative grid size-8 shrink-0 place-items-center rounded-lg border border-border/70 bg-background text-muted-foreground">
          {DriverIcon ? <DriverIcon className="size-4" /> : null}
          {accentColor ? (
            <span
              aria-hidden
              className="absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ring-2 ring-card"
              style={{ backgroundColor: accentColor }}
            />
          ) : null}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="truncate text-[13px] font-semibold text-foreground">
              {displayName}
            </span>
            {isPrimary ? (
              <Badge variant="outline" size="sm">
                Default
              </Badge>
            ) : null}
            {authBadge ? (
              <Badge variant={signedIn ? "success" : "outline"} size="sm">
                {authBadge}
              </Badge>
            ) : null}
          </div>
          <div className="truncate text-xs text-muted-foreground">{statusParts.join(" · ")}</div>
        </div>
      </div>

      {/* Controls + extension slot for per-connection Network exit & project bindings */}
      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
        <Button
          size="xs"
          variant="ghost"
          onClick={() => setEditing(true)}
          aria-label={`Edit ${displayName}`}
        >
          <PencilIcon className="size-3" />
          Edit
        </Button>
        {canOAuthSignIn && !signedIn ? (
          <Button size="xs" variant="outline" onClick={() => setSigningIn(true)}>
            Sign in
          </Button>
        ) : null}
        {!isPrimary ? (
          <Button
            size="xs"
            variant="ghost"
            disabled={removing}
            onClick={() => void remove()}
            data-testid="second-account-remove"
          >
            {removing ? "Removing…" : "Remove"}
          </Button>
        ) : null}
      </div>

      {signingIn && canOAuthSignIn ? (
        <AccountSignIn
          environmentId={environmentId}
          driver={provider.driver as ProviderAuthDriver}
          instanceId={provider.instanceId}
          name={displayName}
          onClose={() => setSigningIn(false)}
        />
      ) : null}
      {editing ? (
        <EditConnectionIdentityDialog
          environmentId={environmentId}
          provider={provider}
          existingConfig={config}
          onClose={() => setEditing(false)}
        />
      ) : null}
    </li>
  );
}

export function MultipleAccountsRows({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const settings = useEnvironmentSettings(environmentId);
  const providers = useEnvironmentProviders(environmentId);
  const planFeatures = useEnvironmentPlanFeatures(environmentId);
  const [addingOAuth, setAddingOAuth] = useState<ProviderAuthDriver | null>(null);
  const [addingCustom, setAddingCustom] = useState(false);

  const pinnedCountByInstance = useMemo(() => {
    const counts = new Map<string, number>();
    for (const override of Object.values(settings?.projectSettingsOverrides ?? {})) {
      const id = override.defaultModelSelection?.instanceId;
      if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return counts;
  }, [settings?.projectSettingsOverrides]);

  const connections = useMemo(() => {
    return providers
      .filter((provider) => {
        if (SINGLE_INSTANCE_DRIVERS.has(provider.driver)) return false;
        const isDefault =
          provider.instanceId ===
          defaultInstanceIdForDriver(ProviderDriverKind.make(provider.driver));
        const configured = settings?.providerInstances?.[provider.instanceId] !== undefined;
        const active = provider.auth.status === "authenticated" || provider.status === "ready";
        return configured || active || (!isDefault && provider.enabled);
      })
      .toSorted((a, b) => {
        const aIsDefault =
          a.instanceId === defaultInstanceIdForDriver(ProviderDriverKind.make(a.driver));
        const bIsDefault =
          b.instanceId === defaultInstanceIdForDriver(ProviderDriverKind.make(b.driver));
        return (
          a.driver.localeCompare(b.driver) ||
          Number(bIsDefault) - Number(aIsDefault) ||
          (a.displayName ?? a.instanceId).localeCompare(b.displayName ?? b.instanceId)
        );
      });
  }, [providers, settings?.providerInstances]);

  return (
    <>
      <SettingsRow
        title="Connections & authorizations"
        description="Keep as many logins or backends side by side as you need — Work & Personal subscriptions, AWS Bedrock, Google Vertex, or API keys across any harness. Uno Work never rotates accounts automatically."
        control={
          <Menu>
            <MenuTrigger
              render={
                <Button size="xs" variant="outline" data-testid="add-provider-connection">
                  <PlusIcon className="size-3.5" />
                  Add connection
                </Button>
              }
            />
            <MenuPopup align="end" className="min-w-60">
              {planFeatures.providerAccounts ? (
                <>
                  <MenuItem
                    onClick={() => setAddingOAuth("claudeAgent")}
                    data-testid="add-claude-account"
                  >
                    Claude subscription (Work / Personal)
                  </MenuItem>
                  <MenuItem
                    onClick={() => setAddingOAuth("codex")}
                    data-testid="add-chatgpt-account"
                  >
                    ChatGPT / Codex subscription
                  </MenuItem>
                  <MenuSeparator />
                </>
              ) : null}
              <MenuItem
                onClick={() => setAddingCustom(true)}
                data-testid="add-custom-provider-connection"
              >
                Bedrock, Vertex, API key or any harness…
              </MenuItem>
            </MenuPopup>
          </Menu>
        }
      />

      {connections.length > 0 ? (
        <ul className="border-t border-border/60" data-testid="multiple-accounts">
          {connections.map((provider) => {
            const isPrimary =
              provider.instanceId ===
              defaultInstanceIdForDriver(ProviderDriverKind.make(provider.driver));
            return (
              <ConnectionRow
                key={provider.instanceId}
                environmentId={environmentId}
                provider={provider}
                config={settings?.providerInstances?.[provider.instanceId]}
                isPrimary={isPrimary}
                pinnedProjectCount={pinnedCountByInstance.get(provider.instanceId) ?? 0}
              />
            );
          })}
        </ul>
      ) : null}

      {addingOAuth ? (
        <AddOAuthAccountDialog
          environmentId={environmentId}
          driver={addingOAuth}
          onClose={() => setAddingOAuth(null)}
        />
      ) : null}

      <AddProviderInstanceDialog
        open={addingCustom}
        onOpenChange={setAddingCustom}
        environmentId={environmentId}
      />
    </>
  );
}
