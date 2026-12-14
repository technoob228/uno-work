/**
 * "Connect" (Settings → AI, Misha 14.12): Claude · ChatGPT · Gemini · API key.
 *
 * - A plan (Claude, ChatGPT, Gemini): sign in for real (`ProviderSetupPane`)
 *   where Uno keeps the sign-in — Uno picks the place itself (the account's
 *   own cloud machine first, then the person's Mac, then another computer)
 *   and says it in one small line with "Change"; with nowhere yet, one "Set up"
 *   makes it. Saved as a `harness_host` source so bots can use it.
 * - An API key: provider, key, model — saved as an `api_key` source.
 *
 * Whose account it is, the plan's name and what it is used for are under
 * "Options", with defaults. The words never show the system's insides.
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
import { normalizeUnoBoxName } from "../../unoBoxCreation";
import {
  AI_SOURCE_DEFAULT_MODELS,
  AI_SOURCE_PROVIDER_SHORT,
  AI_SOURCE_ROLE_META,
  AI_SOURCES_ROLES,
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
  "Connect a computer in Settings → Computers to sign in with an AI plan, or add an API key instead.";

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
      <div className={cn("flex flex-wrap gap-1.5", offered.length < 2 && "hidden")}>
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

// ── A plan: Claude, ChatGPT, Gemini ──────────────────────────────────────────

type SubscriptionDriver = "claudeAgent" | "codex" | "antigravity";

const SUBSCRIPTION_PROVIDER: Readonly<
  Record<SubscriptionDriver, { readonly provider: AISourceProvider; readonly label: string }>
> = {
  claudeAgent: { provider: "anthropic", label: "Claude" },
  codex: { provider: "openai", label: "ChatGPT" },
  antigravity: { provider: "gemini", label: "Gemini" },
};

/** What "Connect" offers, in its order. */
export type ConnectChoice = "claude" | "chatgpt" | "gemini" | "api";

export const CONNECT_CHOICES: readonly {
  readonly id: ConnectChoice;
  readonly label: string;
  /** The plan's sign-in; null — an API key. */
  readonly driver: SubscriptionDriver | null;
}[] = [
  { id: "claude", label: "Claude", driver: "claudeAgent" },
  { id: "chatgpt", label: "ChatGPT", driver: "codex" },
  { id: "gemini", label: "Gemini", driver: "antigravity" },
  { id: "api", label: "API key", driver: null },
];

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

/** `Uno cloud · own IP`, `Your Mac`, `Cloud computer`, `Server`. */
export function describeSubscriptionHost(kind: SubscriptionHost["kind"]): string {
  if (kind === "token_vm") return "Uno cloud · own IP";
  if (kind === "mac") return "Your Mac";
  if (kind === "cloud_vm") return "Cloud computer";
  return "Server";
}

/** The one small line under the sign-in: where Uno keeps it. */
export function subscriptionPlaceLine(host: SubscriptionHost | null): string {
  if (!host) return "Uno keeps this sign-in in Uno cloud once it is set up.";
  if (host.kind === "token_vm") return "Uno keeps this sign-in in Uno cloud.";
  return `Uno keeps this sign-in on ${host.name}.`;
}

const HOST_ORDER: Readonly<Record<SubscriptionHost["kind"], number>> = {
  token_vm: 0,
  mac: 1,
  cloud_vm: 2,
  other: 3,
};

/** The account's own sign-in machines first, then Macs, then other cloud computers and servers. */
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
 * One "Set up" makes the place for the sign-in (the same billed flow as every
 * Create button): a medium Uno computer with its own IP that only keeps AI
 * sign-ins. Its name is picked for the person.
 */
function TokenVmCreator(props: {
  readonly environmentId: EnvironmentId | null;
  readonly defaultName: string;
  readonly onCreated: (host: SubscriptionHost) => void;
  readonly onBusyChange: (busy: boolean) => void;
}) {
  const { onCreated, onBusyChange } = props;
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
  const name = normalizeUnoBoxName(props.defaultName);
  const canCreate =
    props.environmentId !== null && !flow.isPending && flow.stillStarting === null && name !== "";

  if (props.environmentId === null) {
    return (
      <p className="px-1 text-xs text-muted-foreground" data-testid="token-vm-creator-signed-out">
        Sign in to your Uno account to set this up, or pick one of your computers above.
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-2 px-1" data-testid="token-vm-creator">
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs text-muted-foreground">
          A small always-on place in Uno cloud, with its own IP, that only keeps your sign-in.
        </p>
        <QuietButton
          data-testid="create-token-vm-btn"
          disabled={!canCreate}
          onClick={() => {
            flow.clearError();
            void flow.submit({ name, preset: "medium" });
          }}
        >
          {flow.stage ? CREATE_STAGE_LABEL[flow.stage] : "Set up"}
        </QuietButton>
      </div>
      {flow.stillStarting ? (
        <p className="text-xs text-muted-foreground">
          It is made and still starting.{" "}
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
        <span className="text-[13px] font-medium text-foreground">Set up in Uno cloud</span>
      </button>
      {props.selected === CREATE_HOST ? props.creator : null}
    </div>
  );
}

// ── The form ─────────────────────────────────────────────────────────────────

const FORM_ID = "uno2-add-ai-source-form";

/**
 * Everything inside the dialog below its title: the four choices, the
 * choice's form and the footer. Rendered on its own in tests (no portal).
 */
export function AddAISourceBody(props: {
  readonly initialChoice?: ConnectChoice;
  readonly onClose: () => void;
}) {
  const { environmentId: activeEnvironmentId } = useActiveMachine();
  const accountEnvironmentId = usePrimaryEnvironmentId();
  const { createSource } = useAISourcesMutations();
  const computers = useConnectedComputers();

  const [choice, setChoice] = useState<ConnectChoice>(props.initialChoice ?? "claude");
  const driver = CONNECT_CHOICES.find((option) => option.id === choice)?.driver ?? null;
  const [roles, setRoles] = useState<readonly AISourceRole[]>(["voice", "coder", "deep"]);
  const [accountTag, setAccountTag] = useState("Personal");
  const [error, setError] = useState<string | null>(null);

  // An API key.
  const [provider, setProvider] = useState<AISourceProvider>("anthropic");
  const [defaultModel, setDefaultModel] = useState(AI_SOURCE_DEFAULT_MODELS.anthropic);
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState("");

  // A plan: where Uno keeps the sign-in is picked for the person ("Change" to pick another).
  const [plan, setPlan] = useState("");
  const [createdHost, setCreatedHost] = useState<SubscriptionHost | null>(null);
  const [creating, setCreating] = useState(false);
  const [changingHost, setChangingHost] = useState(false);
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
    setChangingHost(false);
  }, []);
  const showHostPicker = changingHost || hosts.length === 0;

  const toggleRole = (role: AISourceRole) =>
    setRoles((prev) => (prev.includes(role) ? prev.filter((r) => r !== role) : [...prev, role]));

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    let payload: CreateAISourceInput;
    if (driver === null) {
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
        setError("Pick where to keep this sign-in, or set it up in Uno cloud.");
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
      toastManager.add({ type: "success", title: `${created.label} connected` });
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
        <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="What to connect">
          {CONNECT_CHOICES.map((option) => {
            const active = choice === option.id;
            return (
              <button
                key={option.id}
                type="button"
                role="radio"
                aria-checked={active}
                data-testid={`connect-choice-${option.id}`}
                onClick={() => {
                  setChoice(option.id);
                  setError(null);
                }}
                className={cn(
                  CHOICE_CLASS,
                  "h-8 rounded-lg px-3 text-[13px] font-medium",
                  active ? CHOICE_ACTIVE : CHOICE_IDLE,
                )}
              >
                {option.label}
              </button>
            );
          })}
        </div>

        {driver === null ? (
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
              <Field label="Model" htmlFor="aisrc-model">
                <input
                  id="aisrc-model"
                  value={defaultModel}
                  onChange={(event) => setDefaultModel(event.target.value)}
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
        ) : (
          <div className="flex flex-col gap-3" data-testid="add-source-subscription">
            {host ? (
              <SignInProviderPanel
                environmentId={signInEnvironmentId}
                drivers={[driver]}
                driver={driver}
                unavailableNote={`Sign-in opens here once ${host.name} is connected to Uno Work.`}
              />
            ) : null}
            <p
              className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground"
              data-testid="subscription-place"
            >
              {subscriptionPlaceLine(host)}
              {hosts.length > 0 && !changingHost ? (
                <TextAction
                  onClick={() => setChangingHost(true)}
                  data-testid="subscription-place-change"
                >
                  Change
                </TextAction>
              ) : null}
            </p>
            {showHostPicker ? (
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
            ) : null}
          </div>
        )}

        <details className="group/options" data-testid="add-source-options">
          <summary className="cursor-pointer text-xs text-muted-foreground select-none hover:text-foreground">
            Options
          </summary>
          <div className="mt-3 flex flex-col gap-3">
            <div className="grid grid-cols-2 gap-3">
              <Field label="Whose account" htmlFor="aisrc-tag">
                <input
                  id="aisrc-tag"
                  value={accountTag}
                  onChange={(event) => setAccountTag(event.target.value)}
                  placeholder="Personal or Work"
                  className={FIELD_CLASS}
                />
              </Field>
              {driver !== null ? (
                <Field label="Plan (optional)" htmlFor="aisrc-plan">
                  <input
                    id="aisrc-plan"
                    value={plan}
                    onChange={(event) => setPlan(event.target.value)}
                    placeholder="Max, Pro"
                    className={FIELD_CLASS}
                  />
                </Field>
              ) : null}
            </div>
            <RolesPicker roles={roles} onToggle={toggleRole} idPrefix={choice} />
          </div>
        </details>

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
          disabled={createSource.isPending || (driver !== null && (!host || creating))}
        >
          {createSource.isPending ? "Saving…" : driver === null ? "Add key" : "Connect"}
        </PrimaryButton>
      </DialogFooter>
    </>
  );
}

export function AddAISourceDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** Which of Claude · ChatGPT · Gemini · API key the dialog opens on. */
  readonly initialChoice?: ConnectChoice;
}) {
  const initialChoice = props.initialChoice ?? "claude";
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
          <DialogTitle>Connect AI</DialogTitle>
          <DialogDescription>Every bot on your Uno account can use it.</DialogDescription>
        </DialogHeader>
        <AddAISourceBody
          key={`${openCount}-${initialChoice}`}
          initialChoice={initialChoice}
          onClose={() => props.onOpenChange(false)}
        />
      </DialogPopup>
    </Dialog>
  );
}
