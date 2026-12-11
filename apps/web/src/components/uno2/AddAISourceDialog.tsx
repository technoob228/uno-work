/**
 * "Add source": one fork between the two rails (STERILE_TOKEN_VM_SPEC §0).
 *
 * - API key / Uno AI: provider, account, key, model, roles — saved as an
 *   `api_key` source. Tasks run in disposable cloud sandboxes; no computer.
 * - Personal subscription: pick (or create in one click) the host the plan
 *   lives on — a Sterile Token VM with its own IP, or the person's Mac — sign
 *   in for real there (`ProviderSetupPane`), then save it as a `harness_host`
 *   source so routing can use and spill over between accounts.
 *
 * @module components/uno2/AddAISourceDialog
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { CheckCircle2Icon, PlusIcon } from "lucide-react";
import { type FormEvent, type ReactNode, useCallback, useEffect, useMemo, useState } from "react";

import { usePrimaryEnvironmentId } from "../../environments/primary";
import { useActiveMachine } from "../../hooks/useActiveMachine";
import { cn } from "../../lib/utils";
import { describeMachineError } from "../../machineErrors";
import type { CreateUnoBoxResult } from "../../unoBoxCreation";
import { normalizeUnoBoxName, UNO_BOX_NAME_MAX_LENGTH } from "../../unoBoxCreation";
import {
  AI_SOURCE_DEFAULT_MODELS,
  AI_SOURCE_PROVIDER_SHORT,
  AI_SOURCE_ROLE_META,
  AI_SOURCES_ROLES,
  type AISourceRail,
  hostKindForComputer,
  validateCreateAISourceInput,
} from "../../uno2/aiSourcesClient";
import type {
  AISourceKind,
  AISourceProvider,
  AISourceRole,
  ConnectedComputer,
  CreateAISourceInput,
} from "../../uno2/types";
import { useAISourcesMutations, useConnectedComputers } from "../../uno2/useUno2Data";
import { ProviderSetupPane } from "../chat/ProviderSetupPane";
import { useHarnessSetup } from "../harness/useHarnessSetup";
import {
  type AgentDriver,
  useAgentRows,
  useRecheckWhileSigningIn,
} from "../settings/AiProvidersSignIn";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { toastManager } from "../ui/toast";
import { useCreateUnoBoxFlow } from "../useCreateUnoBoxFlow";
import { PrimaryButton, QuietButton, TextAction } from "./uno2Layout";

// ── Shared bits ──────────────────────────────────────────────────────────────

const FIELD_CLASS =
  "h-9 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground outline-none placeholder:text-muted-foreground/70 focus:border-foreground/25";

function Field(props: {
  readonly label: string;
  readonly htmlFor?: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <label className="text-xs font-medium text-foreground" htmlFor={props.htmlFor}>
        {props.label}
      </label>
      {props.children}
    </div>
  );
}

function StepLabel(props: { readonly step: number; readonly children: ReactNode }) {
  return (
    <p className="text-xs font-medium text-foreground">
      <span className="text-muted-foreground">{props.step} · </span>
      {props.children}
    </p>
  );
}

function RolesPicker(props: {
  readonly roles: readonly AISourceRole[];
  readonly onToggle: (role: AISourceRole) => void;
  readonly idPrefix: string;
}) {
  return (
    <div className="flex flex-col gap-2">
      <span className="text-xs font-medium text-foreground">Use it for</span>
      <div className="grid grid-cols-2 gap-x-4 gap-y-2">
        {AI_SOURCES_ROLES.map((role) => (
          <label
            key={role}
            className="flex cursor-pointer items-center gap-2 text-[13px] text-foreground"
          >
            <input
              type="checkbox"
              data-testid={`${props.idPrefix}-role-${role}`}
              checked={props.roles.includes(role)}
              onChange={() => props.onToggle(role)}
              className="size-3.5 accent-foreground"
            />
            {AI_SOURCE_ROLE_META[role].label}
          </label>
        ))}
      </div>
    </div>
  );
}

/** Calm full-border choice: raised when picked, never a side stripe. */
const CHOICE_CLASS =
  "cursor-pointer rounded-xl border text-left transition-colors disabled:cursor-default disabled:opacity-60";
const CHOICE_ACTIVE = "border-foreground/30 bg-muted/40";
const CHOICE_IDLE = "border-border bg-background hover:bg-muted/30";

function ChoiceDot(props: { readonly selected: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "grid size-3.5 shrink-0 place-items-center rounded-full border",
        props.selected ? "border-foreground" : "border-border",
      )}
    >
      {props.selected ? <span className="size-1.5 rounded-full bg-foreground" /> : null}
    </span>
  );
}

// ── Real sign-in on a computer ───────────────────────────────────────────────

/**
 * The subscriptions that sign in on a computer (Claude Code, Codex, Antigravity,
 * Grok CLI). Their real login runs there — never a metadata stub on the
 * account that nothing could use.
 */
export const SIGN_IN_PROVIDERS: readonly {
  readonly driver: AgentDriver;
  readonly label: string;
}[] = [
  { driver: "claudeAgent", label: "Claude" },
  { driver: "codex", label: "ChatGPT" },
  { driver: "antigravity", label: "Antigravity (Gemini)" },
  { driver: "grok", label: "Grok" },
];

const NO_COMPUTER_NOTE =
  "Connect a computer in Settings → Computers to sign in with an AI subscription, or add an API key instead.";

/**
 * Whether a kind of source saves an account record. A gateway sign-in does
 * not: it signs the subscription in on a computer, which is what makes it usable.
 */
export function aiSourceKindPostsRecord(kind: AISourceKind): boolean {
  return kind !== "oauth_gateway";
}

export function SignInProviderPanel(props: {
  readonly environmentId: EnvironmentId | null;
  /** Which subscriptions to offer; all four by default. */
  readonly drivers?: readonly AgentDriver[];
  /** Controlled pick (the dialog keeps it in step with the saved provider). */
  readonly driver?: AgentDriver;
  readonly onDriverChange?: (driver: AgentDriver) => void;
  /** Shown instead of the Computers hint when there is nothing to sign in on. */
  readonly unavailableNote?: string;
}) {
  const [ownDriver, setOwnDriver] = useState<AgentDriver>(props.driver ?? "claudeAgent");
  const driver = props.driver ?? ownDriver;
  const pick = (next: AgentDriver) => {
    setOwnDriver(next);
    props.onDriverChange?.(next);
  };
  const offered = props.drivers
    ? SIGN_IN_PROVIDERS.filter((provider) => props.drivers?.includes(provider.driver))
    : SIGN_IN_PROVIDERS;
  const activeLabel = offered.find((provider) => provider.driver === driver)?.label ?? "This agent";
  const rows = useAgentRows(props.environmentId);
  const setup = useHarnessSetup(props.environmentId);
  const chosen = rows.find((item) => item.agent.driver === driver) ?? null;
  useRecheckWhileSigningIn(props.environmentId, chosen?.row.paneKind === "signin");
  const entry = chosen?.entry ?? null;
  const row = chosen?.row ?? null;

  return (
    <div className="flex flex-col gap-3" data-testid="ai-source-signin-panel">
      <div className="flex flex-wrap gap-1.5">
        {offered.map((provider) => (
          <button
            key={provider.driver}
            type="button"
            onClick={() => pick(provider.driver)}
            data-testid={`signin-provider-${provider.driver}`}
            aria-pressed={driver === provider.driver}
            className={cn(
              "h-7 cursor-pointer rounded-lg border px-2.5 text-xs font-medium transition-colors",
              driver === provider.driver
                ? "border-foreground/25 bg-background text-foreground"
                : "border-border text-muted-foreground hover:text-foreground",
            )}
          >
            {provider.label}
          </button>
        ))}
      </div>
      {props.environmentId === null ? (
        <p className="text-xs text-muted-foreground" data-testid="ai-source-signin-unavailable">
          {props.unavailableNote ?? NO_COMPUTER_NOTE}
        </p>
      ) : entry === null || row === null ? (
        <p className="text-xs text-muted-foreground" data-testid="ai-source-signin-unavailable">
          {`${activeLabel} isn't turned on for this computer yet — enable it in Agents below, then sign in.`}
        </p>
      ) : row.state === "connected" ? (
        <p
          className="inline-flex items-center gap-1.5 text-[13px] text-foreground"
          data-testid="ai-source-signin-connected"
        >
          <CheckCircle2Icon className="size-3.5 text-success" />
          Signed in{row.detail ? ` · ${row.detail}` : ""}
        </p>
      ) : (
        <div className="overflow-hidden rounded-xl border border-border">
          <ProviderSetupPane
            entry={entry}
            kind={row.paneKind ?? "signin"}
            setup={setup}
            environmentId={props.environmentId}
          />
        </div>
      )}
    </div>
  );
}

// ── Rail A: API key / Uno AI ─────────────────────────────────────────────────

/** Provider names as people know their API keys. */
const API_PROVIDERS: readonly { readonly provider: AISourceProvider; readonly label: string }[] = [
  { provider: "anthropic", label: "Anthropic" },
  { provider: "openai", label: "OpenAI" },
  { provider: "gemini", label: "Gemini" },
  { provider: "openrouter", label: "OpenRouter" },
  { provider: "uno", label: "Uno AI" },
  { provider: "custom", label: "Custom" },
];

/** `Personal` when left blank: every source belongs to someone. */
function accountWho(raw: string): string {
  return raw.trim() || "Personal";
}

export function buildApiSourceInput(input: {
  readonly provider: AISourceProvider;
  readonly accountTag: string;
  readonly apiKey: string;
  readonly defaultModel: string;
  readonly baseUrl: string;
  readonly roles: readonly AISourceRole[];
}): CreateAISourceInput {
  const who = accountWho(input.accountTag);
  const baseUrl = input.provider === "custom" ? input.baseUrl.trim() : "";
  return {
    label: `${AI_SOURCE_PROVIDER_SHORT[input.provider]} · ${who}`,
    provider: input.provider,
    kind: "api_key",
    account_tag: who.toLowerCase(),
    priority: 10,
    roles: input.roles,
    default_model: input.defaultModel.trim(),
    api_key: input.apiKey.trim(),
    ...(baseUrl ? { base_url: baseUrl } : {}),
  };
}

// ── Rail B: personal subscription ────────────────────────────────────────────

type SubscriptionDriver = "claudeAgent" | "codex";

const SUBSCRIPTION_DRIVERS: readonly SubscriptionDriver[] = ["claudeAgent", "codex"];

const SUBSCRIPTION_PROVIDER: Readonly<
  Record<SubscriptionDriver, { readonly provider: AISourceProvider; readonly label: string }>
> = {
  claudeAgent: { provider: "anthropic", label: "Claude" },
  codex: { provider: "openai", label: "ChatGPT" },
};

export interface SubscriptionHost {
  readonly id: string;
  readonly name: string;
  readonly kind: "token_vm" | "mac" | "cloud_vm" | "other";
  readonly environmentId: EnvironmentId | null;
  readonly boxId: number | null;
}

const TOKEN_VM_NAME_PATTERN = /(^|[^a-z])(token[-_\s]?vm|harness)([^a-z]|$)/i;

function isDedicatedTokenVm(
  computer: Pick<ConnectedComputer, "name" | "isHarnessHost" | "capabilities">,
): boolean {
  return (
    computer.isHarnessHost === true ||
    computer.capabilities.includes("harness-host") ||
    TOKEN_VM_NAME_PATTERN.test(computer.name)
  );
}

/** `Sterile Token VM · Dedicated IP`, `Your Mac · Residential IP`, `Cloud computer`, `Server`. */
export function describeSubscriptionHost(kind: SubscriptionHost["kind"]): string {
  if (kind === "token_vm") return "Sterile Token VM · Dedicated IP";
  if (kind === "mac") return "Your Mac · Residential IP";
  if (kind === "cloud_vm") return "Cloud computer";
  return "Server";
}

const HOST_ORDER: Readonly<Record<SubscriptionHost["kind"], number>> = {
  token_vm: 0,
  mac: 1,
  cloud_vm: 2,
  other: 3,
};

/** Sterile Token VMs first, then Macs, then general cloud computers and servers. */
export function subscriptionHostsFrom(
  computers: readonly ConnectedComputer[],
): readonly SubscriptionHost[] {
  return computers
    .map((computer): SubscriptionHost => {
      let kind: SubscriptionHost["kind"];
      if (computer.kind === "mac") {
        kind = "mac";
      } else if (isDedicatedTokenVm(computer)) {
        kind = "token_vm";
      } else if (computer.kind === "cloud_vm") {
        kind = "cloud_vm";
      } else {
        kind = hostKindForComputer(computer);
      }
      return {
        id: computer.id,
        name: computer.name,
        kind,
        environmentId: (computer.environmentId as EnvironmentId | null | undefined) ?? null,
        boxId: computer.boxId ?? null,
      };
    })
    .toSorted((a, b) => HOST_ORDER[a.kind] - HOST_ORDER[b.kind]);
}

export function buildSubscriptionSourceInput(input: {
  readonly driver: SubscriptionDriver;
  readonly accountTag: string;
  readonly plan: string;
  readonly roles: readonly AISourceRole[];
  readonly host: SubscriptionHost;
}): CreateAISourceInput {
  const { provider, label } = SUBSCRIPTION_PROVIDER[input.driver];
  const who = accountWho(input.accountTag);
  const detail = [who, input.plan.trim()].filter(Boolean).join(" ");
  return {
    label: `${label} · ${detail}`,
    provider,
    kind: "harness_host",
    account_tag: who.toLowerCase(),
    priority: 10,
    roles: input.roles,
    default_model: AI_SOURCE_DEFAULT_MODELS[provider],
    harness_host_box_id: input.host.boxId,
    computer_id: input.host.id,
    harness_host_label: input.host.name,
  };
}

/** `token-vm`, or `token-vm-2` when that name is taken. */
export function nextTokenVmName(takenNames: readonly string[]): string {
  const taken = new Set(takenNames.map((name) => name.trim().toLowerCase()));
  if (!taken.has("token-vm")) return "token-vm";
  for (let index = 2; index < 100; index += 1) {
    const candidate = `token-vm-${index}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `token-vm-${Date.now().toString(36).slice(-4)}`;
}

const CREATE_STAGE_LABEL: Readonly<Record<string, string>> = {
  creating: "Creating…",
  starting: "Starting…",
  connecting: "Connecting…",
  retrying: "Connecting…",
};

/**
 * One click makes the Token VM (the same billed flow as every Create button):
 * a medium Uno computer with its own IP that only holds AI sign-ins.
 */
function TokenVmCreator(props: {
  readonly environmentId: EnvironmentId | null;
  readonly defaultName: string;
  readonly onCreated: (host: SubscriptionHost) => void;
  readonly onBusyChange: (busy: boolean) => void;
}) {
  const { onCreated, onBusyChange } = props;
  const [name, setName] = useState(props.defaultName);
  const handleCreated = useCallback(
    ({ status, record }: CreateUnoBoxResult) => {
      onCreated({
        id: record.environmentId,
        name: record.label,
        kind: "token_vm",
        environmentId: record.environmentId,
        boxId: status.boxId ?? null,
      });
    },
    [onCreated],
  );
  const flow = useCreateUnoBoxFlow(props.environmentId, handleCreated);
  useEffect(() => onBusyChange(flow.isPending), [flow.isPending, onBusyChange]);
  useEffect(() => () => onBusyChange(false), [onBusyChange]);
  const normalized = normalizeUnoBoxName(name);
  const canCreate =
    props.environmentId !== null &&
    !flow.isPending &&
    flow.stillStarting === null &&
    normalized.length > 0;

  if (props.environmentId === null) {
    return (
      <p className="px-1 text-xs text-muted-foreground" data-testid="token-vm-creator-signed-out">
        Sign in to your Uno account to create a Sterile Token VM, or pick an existing host above.
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-2 px-1" data-testid="token-vm-creator">
      <div className="flex items-center gap-2">
        <input
          aria-label="Token VM name"
          value={name}
          maxLength={UNO_BOX_NAME_MAX_LENGTH}
          disabled={flow.isPending}
          onChange={(event) => setName(event.target.value)}
          className={cn(FIELD_CLASS, "h-8 flex-1")}
        />
        <QuietButton
          data-testid="create-token-vm-btn"
          disabled={!canCreate}
          onClick={() => {
            flow.clearError();
            void flow.submit({ name: normalized, preset: "medium" });
          }}
        >
          {flow.stage ? CREATE_STAGE_LABEL[flow.stage] : "Create Sterile Token VM"}
        </QuietButton>
      </div>
      <p className="text-xs text-muted-foreground">
        Dedicated clean IP · always-on · runs AI auth only
      </p>
      {flow.stillStarting ? (
        <p className="text-xs text-muted-foreground">
          {flow.stillStarting.name} is created and still starting.{" "}
          <TextAction onClick={flow.retryNow} disabled={flow.retrying}>
            Try again now
          </TextAction>
        </p>
      ) : null}
      {flow.error ? (
        <p className="text-xs text-destructive-foreground">
          {describeMachineError(flow.error).title}
        </p>
      ) : null}
    </div>
  );
}

const CREATE_HOST = "__create_token_vm__";

function HostPicker(props: {
  readonly hosts: readonly SubscriptionHost[];
  readonly selected: string;
  readonly locked: boolean;
  readonly onSelect: (id: string) => void;
  readonly creator: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5" data-testid="subscription-host-picker">
      {props.hosts.map((host) => {
        const selected = props.selected === host.id;
        return (
          <button
            key={host.id}
            type="button"
            disabled={props.locked}
            aria-pressed={selected}
            data-testid={`subscription-host-${host.id}`}
            onClick={() => props.onSelect(host.id)}
            className={cn(
              CHOICE_CLASS,
              "flex items-center gap-3 rounded-lg px-3 py-2",
              selected ? CHOICE_ACTIVE : CHOICE_IDLE,
            )}
          >
            <ChoiceDot selected={selected} />
            <span className="min-w-0 flex-1 truncate text-[13px]">
              <span className="font-medium text-foreground">{host.name}</span>
              <span className="text-muted-foreground">
                {" "}
                · {describeSubscriptionHost(host.kind)}
              </span>
            </span>
          </button>
        );
      })}
      <button
        type="button"
        disabled={props.locked}
        aria-pressed={props.selected === CREATE_HOST}
        data-testid="subscription-host-create"
        onClick={() => props.onSelect(CREATE_HOST)}
        className={cn(
          CHOICE_CLASS,
          "flex items-center gap-3 rounded-lg px-3 py-2",
          props.selected === CREATE_HOST ? CHOICE_ACTIVE : CHOICE_IDLE,
        )}
      >
        <PlusIcon className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="text-[13px] font-medium text-foreground">Create Sterile Token VM</span>
      </button>
      {props.selected === CREATE_HOST ? props.creator : null}
    </div>
  );
}

// ── The form ─────────────────────────────────────────────────────────────────

const RAILS: readonly {
  readonly rail: AISourceRail;
  readonly title: string;
  readonly subtitle: string;
}[] = [
  { rail: "api", title: "API key / Uno AI", subtitle: "0 VMs · disposable sandboxes" },
  {
    rail: "subscription",
    title: "Personal subscription",
    subtitle: "Sterile Token VM · dedicated IP, or your Mac",
  },
];

const FORM_ID = "uno2-add-ai-source-form";

/**
 * Everything inside the dialog below its title: the rail fork, the rail's
 * form and the footer. Rendered on its own in tests (no portal).
 */
export function AddAISourceBody(props: {
  readonly initialRail?: AISourceRail;
  readonly onClose: () => void;
}) {
  const { environmentId: activeEnvironmentId } = useActiveMachine();
  const accountEnvironmentId = usePrimaryEnvironmentId();
  const { createSource } = useAISourcesMutations();
  const computers = useConnectedComputers();

  const [rail, setRail] = useState<AISourceRail>(props.initialRail ?? "api");
  const [roles, setRoles] = useState<readonly AISourceRole[]>(["voice", "coder", "deep"]);
  const [accountTag, setAccountTag] = useState("Personal");
  const [error, setError] = useState<string | null>(null);

  // Rail A.
  const [provider, setProvider] = useState<AISourceProvider>("anthropic");
  const [defaultModel, setDefaultModel] = useState(AI_SOURCE_DEFAULT_MODELS.anthropic);
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState("");

  // Rail B.
  const [driver, setDriver] = useState<SubscriptionDriver>("claudeAgent");
  const [plan, setPlan] = useState("");
  const [createdHost, setCreatedHost] = useState<SubscriptionHost | null>(null);
  const [creating, setCreating] = useState(false);
  const hosts = useMemo(() => {
    const listed = subscriptionHostsFrom(computers);
    if (!createdHost || listed.some((host) => host.id === createdHost.id)) return listed;
    return [createdHost, ...listed];
  }, [computers, createdHost]);
  const [hostChoice, setHostChoice] = useState<string | null>(null);
  const selectedHostId = hostChoice ?? hosts[0]?.id ?? CREATE_HOST;
  const host = hosts.find((item) => item.id === selectedHostId) ?? null;
  const signInEnvironmentId =
    host?.environmentId ?? (host && host.id === activeEnvironmentId ? activeEnvironmentId : null);
  const tokenVmName = useMemo(
    () => nextTokenVmName(computers.map((computer) => computer.name)),
    [computers],
  );
  const handleCreated = useCallback((created: SubscriptionHost) => {
    setCreatedHost(created);
    setHostChoice(created.id);
  }, []);

  const toggleRole = (role: AISourceRole) =>
    setRoles((prev) => (prev.includes(role) ? prev.filter((r) => r !== role) : [...prev, role]));

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    let payload: CreateAISourceInput;
    if (rail === "api") {
      payload = buildApiSourceInput({
        provider,
        accountTag,
        apiKey,
        defaultModel,
        baseUrl,
        roles,
      });
    } else {
      if (!host) {
        setError("Pick the computer your subscription lives on, or create a Token VM.");
        return;
      }
      payload = buildSubscriptionSourceInput({ driver, accountTag, plan, roles, host });
    }
    const validationError = validateCreateAISourceInput(payload);
    if (validationError) {
      setError(validationError);
      return;
    }
    setError(null);
    try {
      const created = await createSource.mutateAsync(payload);
      toastManager.add({ type: "success", title: `${created.label} added` });
      props.onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  return (
    <>
      <form
        id={FORM_ID}
        className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 pb-4"
        data-testid="add-ai-source-form"
        onSubmit={(event) => void handleSubmit(event)}
      >
        <div className="grid grid-cols-2 gap-2.5" role="radiogroup" aria-label="Kind of source">
          {RAILS.map((option) => {
            const active = rail === option.rail;
            return (
              <button
                key={option.rail}
                type="button"
                role="radio"
                aria-checked={active}
                data-testid={`source-rail-${option.rail}`}
                onClick={() => {
                  setRail(option.rail);
                  setError(null);
                }}
                className={cn(
                  CHOICE_CLASS,
                  "flex flex-col gap-0.5 px-3.5 py-3",
                  active ? CHOICE_ACTIVE : CHOICE_IDLE,
                )}
              >
                <span className="text-[13px] font-medium text-foreground">{option.title}</span>
                <span className="text-xs text-muted-foreground">{option.subtitle}</span>
              </button>
            );
          })}
        </div>

        {rail === "api" ? (
          <div className="flex flex-col gap-4" data-testid="add-source-api">
            <div className="grid grid-cols-2 gap-3">
              <Field label="Provider" htmlFor="aisrc-provider">
                <select
                  id="aisrc-provider"
                  value={provider}
                  onChange={(event) => {
                    const next = event.target.value as AISourceProvider;
                    setProvider(next);
                    setDefaultModel(AI_SOURCE_DEFAULT_MODELS[next]);
                  }}
                  className={FIELD_CLASS}
                >
                  {API_PROVIDERS.map((option) => (
                    <option key={option.provider} value={option.provider}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Account label" htmlFor="aisrc-tag">
                <input
                  id="aisrc-tag"
                  value={accountTag}
                  onChange={(event) => setAccountTag(event.target.value)}
                  placeholder="Personal or Work"
                  className={FIELD_CLASS}
                />
              </Field>
            </div>
            <Field label="API key" htmlFor="aisrc-key">
              <input
                id="aisrc-key"
                type="password"
                autoComplete="off"
                value={apiKey}
                onChange={(event) => setApiKey(event.target.value)}
                placeholder="sk-… (stored encrypted)"
                className={FIELD_CLASS}
              />
            </Field>
            <div
              className={cn("grid gap-3", provider === "custom" ? "grid-cols-2" : "grid-cols-1")}
            >
              <Field label="Default model" htmlFor="aisrc-model">
                <input
                  id="aisrc-model"
                  value={defaultModel}
                  onChange={(event) => setDefaultModel(event.target.value)}
                  className={FIELD_CLASS}
                />
              </Field>
              {provider === "custom" ? (
                <Field label="Base URL" htmlFor="aisrc-base-url">
                  <input
                    id="aisrc-base-url"
                    value={baseUrl}
                    onChange={(event) => setBaseUrl(event.target.value)}
                    placeholder="https://…/v1"
                    className={FIELD_CLASS}
                  />
                </Field>
              ) : null}
            </div>
            <RolesPicker roles={roles} onToggle={toggleRole} idPrefix="api" />
          </div>
        ) : (
          <div className="flex flex-col gap-4" data-testid="add-source-subscription">
            <p className="-mt-1 text-xs text-muted-foreground">
              Zero user code runs on your Token VM — bash, builds, and files run in isolated cloud
              sandboxes.
            </p>

            <div className="flex flex-col gap-2">
              <StepLabel step={1}>Where it runs</StepLabel>
              <HostPicker
                hosts={hosts}
                selected={selectedHostId}
                locked={creating}
                onSelect={(id) => {
                  setHostChoice(id);
                  setError(null);
                }}
                creator={
                  <TokenVmCreator
                    environmentId={accountEnvironmentId}
                    defaultName={tokenVmName}
                    onCreated={handleCreated}
                    onBusyChange={setCreating}
                  />
                }
              />
            </div>

            <div className="flex flex-col gap-2">
              <StepLabel step={2}>Sign in</StepLabel>
              {host ? (
                <SignInProviderPanel
                  environmentId={signInEnvironmentId}
                  drivers={SUBSCRIPTION_DRIVERS}
                  driver={driver}
                  onDriverChange={(next) => {
                    if (next === "claudeAgent" || next === "codex") setDriver(next);
                  }}
                  unavailableNote={`Sign-in opens here once ${host.name} is connected to Uno Work.`}
                />
              ) : (
                <p className="text-xs text-muted-foreground">
                  Pick a host or create a Token VM first.
                </p>
              )}
            </div>

            <div className="flex flex-col gap-3">
              <StepLabel step={3}>Save for routing</StepLabel>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Account label" htmlFor="aisrc-sub-tag">
                  <input
                    id="aisrc-sub-tag"
                    value={accountTag}
                    onChange={(event) => setAccountTag(event.target.value)}
                    placeholder="Personal or Work"
                    className={FIELD_CLASS}
                  />
                </Field>
                <Field label="Plan (optional)" htmlFor="aisrc-plan">
                  <input
                    id="aisrc-plan"
                    value={plan}
                    onChange={(event) => setPlan(event.target.value)}
                    placeholder="Max, Pro"
                    className={FIELD_CLASS}
                  />
                </Field>
              </div>
              <RolesPicker roles={roles} onToggle={toggleRole} idPrefix="subscription" />
            </div>
          </div>
        )}

        {error ? <p className="text-xs text-destructive-foreground">{error}</p> : null}
      </form>

      <DialogFooter>
        <QuietButton onClick={props.onClose} disabled={createSource.isPending}>
          Cancel
        </QuietButton>
        <PrimaryButton
          type="submit"
          form={FORM_ID}
          data-testid="add-ai-source-submit"
          disabled={createSource.isPending || (rail === "subscription" && (!host || creating))}
        >
          {createSource.isPending
            ? "Saving…"
            : rail === "api"
              ? "Add source"
              : "Save subscription source"}
        </PrimaryButton>
      </DialogFooter>
    </>
  );
}

export function AddAISourceDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** Which rail the fork opens on (`+ Add API key` vs `+ Connect subscription`). */
  readonly initialRail?: AISourceRail;
}) {
  const initialRail = props.initialRail ?? "api";
  // A fresh form on every open (not on close, so the fade-out shows no reset).
  const [openCount, setOpenCount] = useState(0);
  const [wasOpen, setWasOpen] = useState(props.open);
  if (props.open !== wasOpen) {
    setWasOpen(props.open);
    if (props.open) setOpenCount((count) => count + 1);
  }
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPopup
        className="max-h-[calc(100dvh-3rem)] max-w-[540px]"
        data-testid="add-ai-source-dialog"
      >
        <DialogHeader>
          <DialogTitle>Add an AI source</DialogTitle>
          <DialogDescription>
            Every bot and computer on your Uno account can use it.
          </DialogDescription>
        </DialogHeader>
        <AddAISourceBody
          key={`${openCount}-${initialRail}`}
          initialRail={initialRail}
          onClose={() => props.onOpenChange(false)}
        />
      </DialogPopup>
    </Dialog>
  );
}
