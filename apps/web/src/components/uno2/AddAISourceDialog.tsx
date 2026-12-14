/**
 * "Connect" (Settings → AI, Misha 14.12): Claude · ChatGPT · Gemini · API key.
 *
 * - A plan (Claude, ChatGPT, Gemini): sign in for real (`ProviderSetupPane`)
 *   where Uno keeps the sign-in — Uno picks the place itself (the account's
 *   own place in Uno cloud first, then the person's Mac, then another
 *   computer) and says it in one small line with "Change"; with nowhere yet,
 *   one "Set up" makes it. Only places that can open a sign-in from here are
 *   offered. Every state ends in a working sign-in or one sentence with an
 *   action (Turn on, Choose another place, Add an API key instead). Connect is
 *   on only once the plan is signed in; it saves a `harness_host` source so
 *   bots can use it.
 * - An API key: provider, key, model — saved as an `api_key` source.
 *
 * The account's name (blank = Personal), the plan's name and what it is used
 * for are folded under "Name and use", with defaults. The words never show
 * the system's insides, and never "this computer": always the place's name.
 *
 * @module components/uno2/AddAISourceDialog
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { CheckCircle2Icon, ChevronRightIcon } from "lucide-react";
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
  useTurnOnAgent,
} from "../settings/AiProvidersSignIn";
import type { SubscriptionRowState } from "../settings/simpleSubscriptionRow.logic";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Radio, RadioGroup } from "../ui/radio-group";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { toastManager } from "../ui/toast";
import { useCreateUnoBoxFlow } from "../useCreateUnoBoxFlow";
import { SegmentedTabs } from "./unifiedSettingsLayout";
import { PrimaryButton, QuietButton, TextAction } from "./uno2Layout";

// ── Shared bits ──────────────────────────────────────────────────────────────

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
            className="flex cursor-pointer items-center gap-2 text-sm text-foreground"
          >
            <Checkbox
              data-testid={`${props.idPrefix}-role-${role}`}
              checked={props.roles.includes(role)}
              onCheckedChange={() => props.onToggle(role)}
            />
            {AI_SOURCE_ROLE_META[role].label}
          </label>
        ))}
      </div>
    </div>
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

/**
 * Where the sign-in stands, so every path ends in a working sign-in or one
 * sentence with an action (Misha 14.12: "что-то оно не работает"):
 *
 * - `no-computer` — nowhere to sign in;
 * - `waiting` — the place is known but hasn't answered yet (just made, asleep);
 * - `off` — the agent is switched off there: "Turn on";
 * - `blocked` — on, but it can't run there: pick another place;
 * - `pane` — the real sign-in (or install);
 * - `connected` — signed in, Connect can save it.
 */
export type SignInPanelState =
  | { readonly kind: "no-computer" }
  | { readonly kind: "waiting" }
  | { readonly kind: "off" }
  | { readonly kind: "blocked" }
  | { readonly kind: "pane"; readonly paneKind: "install" | "signin" }
  | { readonly kind: "connected"; readonly detail: string | null };

export function signInPanelState(input: {
  readonly environmentId: string | null;
  /** The computer's settings are known (it answered). */
  readonly reachable: boolean;
  readonly entry: { readonly enabled: boolean } | null;
  readonly row: Pick<SubscriptionRowState, "state" | "paneKind" | "detail"> | null;
}): SignInPanelState {
  if (input.environmentId === null) return { kind: "no-computer" };
  if (input.entry === null || !input.entry.enabled) {
    return input.reachable ? { kind: "off" } : { kind: "waiting" };
  }
  if (input.row?.state === "connected") return { kind: "connected", detail: input.row.detail };
  if (input.row?.paneKind) return { kind: "pane", paneKind: input.row.paneKind };
  return { kind: "blocked" };
}

/** The sign-in for one plan on one place, as `signInPanelState` reads it. */
function useSignInState(environmentId: EnvironmentId | null, driver: AgentDriver) {
  const rows = useAgentRows(environmentId);
  const turnOn = useTurnOnAgent(environmentId);
  const chosen = rows.find((item) => item.agent.driver === driver) ?? null;
  const state = signInPanelState({
    environmentId,
    reachable: turnOn.ready,
    entry: chosen?.entry ?? null,
    row: chosen?.row ?? null,
  });
  return { state, entry: chosen?.entry ?? null, turnOn };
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
  /** The place's name in the sentences ("Office box", "Uno cloud"). */
  readonly placeName?: string;
  /** False while the place is known to be asleep or offline. */
  readonly placeOnline?: boolean;
  /** "Choose another place", where a place can't take the sign-in. */
  readonly onChangePlace?: () => void;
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
  const place = props.placeName ?? "your computer";
  const setup = useHarnessSetup(props.environmentId);
  const { state, entry, turnOn } = useSignInState(props.environmentId, driver);
  useRecheckWhileSigningIn(
    props.environmentId,
    state.kind === "pane" && state.paneKind === "signin",
  );
  const elsewhere = props.onChangePlace ? (
    <TextAction onClick={props.onChangePlace} data-testid="ai-source-signin-elsewhere">
      Choose another place
    </TextAction>
  ) : null;
  const note = (testId: string, text: string, action: ReactNode = null) => (
    <p
      className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground"
      data-testid={testId}
    >
      <span>{text}</span>
      {action}
    </p>
  );

  return (
    <div className="flex flex-col gap-3" data-testid="ai-source-signin-panel">
      {offered.length > 1 ? (
        <SegmentedTabs
          label="Which plan"
          testId="signin-provider"
          tabs={offered.map((provider) => ({ id: provider.driver, label: provider.label }))}
          value={driver}
          onChange={pick}
        />
      ) : null}
      {state.kind === "no-computer" ? (
        note("ai-source-signin-unavailable", props.unavailableNote ?? NO_COMPUTER_NOTE)
      ) : state.kind === "waiting" ? (
        props.placeOnline === false ? (
          note(
            "ai-source-signin-waiting",
            `${place} is asleep or offline. Wake it in Computers, or keep the sign-in elsewhere.`,
            elsewhere,
          )
        ) : (
          note("ai-source-signin-waiting", `Connecting to ${place}…`, elsewhere)
        )
      ) : state.kind === "off" ? (
        note(
          "ai-source-signin-off",
          `${activeLabel} is off on ${place}.`,
          <QuietButton
            data-testid="ai-source-signin-turn-on"
            disabled={turnOn.turningOn !== null}
            onClick={() => void turnOn.turnOn(driver)}
          >
            {turnOn.turningOn === driver ? "Turning on…" : "Turn on"}
          </QuietButton>,
        )
      ) : state.kind === "blocked" ? (
        note(
          "ai-source-signin-blocked",
          `${activeLabel} can't run on ${place} right now.`,
          elsewhere,
        )
      ) : state.kind === "connected" ? (
        <p
          className="inline-flex items-center gap-1.5 text-sm text-foreground"
          data-testid="ai-source-signin-connected"
        >
          <CheckCircle2Icon className="size-3.5 text-success" />
          Signed in{state.detail ? ` · ${state.detail}` : ""}
        </p>
      ) : entry && props.environmentId ? (
        <div className="overflow-hidden rounded-xl border border-border">
          <ProviderSetupPane
            entry={entry}
            kind={state.paneKind}
            setup={setup}
            environmentId={props.environmentId}
          />
        </div>
      ) : null}
    </div>
  );
}

// ── Rail A: API key / Uno AI ─────────────────────────────────────────────────

/** Provider names as people know their API keys. */
export const API_PROVIDERS: readonly {
  readonly provider: AISourceProvider;
  readonly label: string;
}[] = [
  { provider: "anthropic", label: "Anthropic" },
  { provider: "openai", label: "OpenAI" },
  { provider: "gemini", label: "Gemini" },
  { provider: "openrouter", label: "OpenRouter" },
  { provider: "uno", label: "Uno AI" },
  { provider: "custom", label: "Custom" },
];

/**
 * `Personal` when left blank: every source belongs to someone. The dialog
 * never shows the word up front — it is the account name's placeholder.
 */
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
  /** False when the place is known to be asleep or offline. */
  readonly online?: boolean;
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

/** `Uno cloud`, `Your Mac`, `Cloud computer`, `Server`. */
export function describeSubscriptionHost(kind: SubscriptionHost["kind"]): string {
  if (kind === "token_vm") return "Uno cloud";
  if (kind === "mac") return "Your Mac";
  if (kind === "cloud_vm") return "Cloud computer";
  return "Server";
}

/** How the place is called in sentences: the account's own sign-in place is just `Uno cloud`. */
export function subscriptionPlaceName(host: SubscriptionHost): string {
  return host.kind === "token_vm" ? "Uno cloud" : host.name;
}

/** The one small line under the sign-in: where Uno keeps it. */
export function subscriptionPlaceLine(host: SubscriptionHost | null): string {
  if (!host) return "Uno keeps this sign-in in Uno cloud once it is set up.";
  if (host.kind === "token_vm") return "Uno keeps this sign-in in Uno cloud.";
  return `Uno keeps this sign-in on ${host.name}.`;
}

/**
 * Only places where a sign-in can actually open from here: those with an Uno
 * Work connection (the active one counts). A computer seen only through the
 * local helper or a thin hand has none — picking it led nowhere ("Sign-in
 * opens here once … is connected", forever).
 */
export function signInCapableHosts(
  hosts: readonly SubscriptionHost[],
  activeEnvironmentId: EnvironmentId | null,
): readonly SubscriptionHost[] {
  return hosts.flatMap((host) => {
    if (host.environmentId) return [host];
    if (activeEnvironmentId !== null && host.id === activeEnvironmentId) {
      return [{ ...host, environmentId: activeEnvironmentId }];
    }
    return [];
  });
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
        online: computer.status !== "offline",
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
  /** Signed out of Uno: the other way to connect AI. */
  readonly onUseApiKey: () => void;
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
      <p
        className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground"
        data-testid="token-vm-creator-signed-out"
      >
        <span>Sign in to your Uno account to keep a plan in Uno cloud.</span>
        <TextAction onClick={props.onUseApiKey} data-testid="token-vm-creator-use-key">
          Add an API key instead
        </TextAction>
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-2" data-testid="token-vm-creator">
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs text-muted-foreground">
          First, Uno sets up a private place for it in Uno cloud.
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

/** Where to keep the sign-in: the places that can take it, then "Set up in Uno cloud". */
function HostPicker(props: {
  readonly hosts: readonly SubscriptionHost[];
  readonly selected: string;
  readonly locked: boolean;
  readonly onSelect: (id: string) => void;
  readonly creator: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2" data-testid="subscription-host-picker">
      <RadioGroup
        aria-label="Where Uno keeps this sign-in"
        className="gap-2"
        value={props.selected}
        disabled={props.locked}
        onValueChange={(value) => props.onSelect(String(value))}
      >
        {props.hosts.map((host) => (
          <label key={host.id} className="flex cursor-pointer items-center gap-2 text-sm">
            <Radio value={host.id} data-testid={`subscription-host-${host.id}`} />
            <span className="min-w-0 flex-1 truncate">
              <span className="font-medium text-foreground">{subscriptionPlaceName(host)}</span>
              {host.kind === "token_vm" ? null : (
                <span className="text-muted-foreground">
                  {" "}
                  · {describeSubscriptionHost(host.kind)}
                </span>
              )}
            </span>
          </label>
        ))}
        <label className="flex cursor-pointer items-center gap-2 text-sm">
          <Radio value={CREATE_HOST} data-testid="subscription-host-create" />
          <span className="font-medium text-foreground">Set up in Uno cloud</span>
        </label>
      </RadioGroup>
      {props.selected === CREATE_HOST ? props.creator : null}
    </div>
  );
}

// ── The form ─────────────────────────────────────────────────────────────────

const FORM_ID = "uno2-add-ai-source-form";

/**
 * Connect is on only when saving gives the bots something that works: a plan
 * signed in at its place, or an API key typed in (Misha 14.12: Connect used
 * to save a plan nobody had signed in to).
 */
export function canSubmitConnect(input: {
  readonly isApiKey: boolean;
  readonly apiKey: string;
  readonly signedIn: boolean;
  readonly busy: boolean;
}): boolean {
  if (input.busy) return false;
  return input.isApiKey ? input.apiKey.trim() !== "" : input.signedIn;
}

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
  // Blank means "Personal" (`accountWho`): the word is a placeholder, not a value to puzzle over.
  const [accountTag, setAccountTag] = useState("");
  const [detailsOpen, setDetailsOpen] = useState(false);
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
    const listed = signInCapableHosts(subscriptionHostsFrom(computers), activeEnvironmentId);
    if (!createdHost || listed.some((host) => host.id === createdHost.id)) return listed;
    return [createdHost, ...listed];
  }, [activeEnvironmentId, computers, createdHost]);
  const [hostChoice, setHostChoice] = useState<string | null>(null);
  const selectedHostId = hostChoice ?? hosts[0]?.id ?? CREATE_HOST;
  const host = hosts.find((item) => item.id === selectedHostId) ?? null;
  const signInEnvironmentId = host?.environmentId ?? null;
  const signIn = useSignInState(
    driver === null ? null : signInEnvironmentId,
    driver ?? "claudeAgent",
  );
  const signedIn = driver !== null && host !== null && signIn.state.kind === "connected";
  const tokenVmName = useMemo(
    () => nextTokenVmName(computers.map((computer) => computer.name)),
    [computers],
  );
  const handleCreated = useCallback((created: SubscriptionHost) => {
    setCreatedHost(created);
    setHostChoice(created.id);
    setChangingHost(false);
  }, []);

  const toggleRole = (role: AISourceRole) =>
    setRoles((prev) => (prev.includes(role) ? prev.filter((r) => r !== role) : [...prev, role]));
  const pickChoice = (next: ConnectChoice) => {
    setChoice(next);
    setError(null);
  };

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
      if (!host || !signedIn) {
        setError("Sign in above first.");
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

  const tokenVmCreator = (
    <TokenVmCreator
      environmentId={accountEnvironmentId}
      defaultName={tokenVmName}
      onCreated={handleCreated}
      onBusyChange={setCreating}
      onUseApiKey={() => pickChoice("api")}
    />
  );

  const canSubmit = canSubmitConnect({
    isApiKey: driver === null,
    apiKey,
    signedIn,
    busy: createSource.isPending || creating,
  });

  return (
    <>
      <form
        id={FORM_ID}
        className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 pb-4"
        data-testid="add-ai-source-form"
        onSubmit={(event) => void handleSubmit(event)}
      >
        <SegmentedTabs
          label="What to connect"
          testId="connect-choice"
          tabs={CONNECT_CHOICES.map((option) => ({ id: option.id, label: option.label }))}
          value={choice}
          onChange={pickChoice}
        />

        {driver === null ? (
          <div className="flex flex-col gap-4" data-testid="add-source-api">
            <div className="grid grid-cols-2 gap-3">
              <Field label="Provider">
                <Select
                  value={provider}
                  onValueChange={(value) => {
                    const next = API_PROVIDERS.find((option) => option.provider === value);
                    if (!next) return;
                    setProvider(next.provider);
                    setDefaultModel(AI_SOURCE_DEFAULT_MODELS[next.provider]);
                  }}
                >
                  <SelectTrigger aria-label="Provider" data-testid="aisrc-provider">
                    <SelectValue>
                      {API_PROVIDERS.find((option) => option.provider === provider)?.label}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {API_PROVIDERS.map((option) => (
                      <SelectItem hideIndicator key={option.provider} value={option.provider}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </Field>
              <Field label="Model" htmlFor="aisrc-model">
                <Input
                  id="aisrc-model"
                  value={defaultModel}
                  onChange={(event) => setDefaultModel(event.target.value)}
                />
              </Field>
            </div>
            <Field label="API key" htmlFor="aisrc-key">
              <Input
                id="aisrc-key"
                type="password"
                autoComplete="off"
                value={apiKey}
                onChange={(event) => setApiKey(event.target.value)}
                placeholder="sk-… (stored encrypted)"
              />
            </Field>
            {provider === "custom" ? (
              <Field label="Base URL" htmlFor="aisrc-base-url">
                <Input
                  id="aisrc-base-url"
                  value={baseUrl}
                  onChange={(event) => setBaseUrl(event.target.value)}
                  placeholder="https://…/v1"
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
                placeName={subscriptionPlaceName(host)}
                placeOnline={host.online !== false}
                onChangePlace={() => setChangingHost(true)}
              />
            ) : null}
            {hosts.length > 0 ? (
              <p
                className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground"
                data-testid="subscription-place"
              >
                {subscriptionPlaceLine(host)}
                {changingHost ? null : (
                  <TextAction
                    onClick={() => setChangingHost(true)}
                    data-testid="subscription-place-change"
                  >
                    Change
                  </TextAction>
                )}
              </p>
            ) : null}
            {hosts.length === 0 ? (
              tokenVmCreator
            ) : changingHost ? (
              <HostPicker
                hosts={hosts}
                selected={selectedHostId}
                locked={creating}
                onSelect={(id) => {
                  setHostChoice(id);
                  setError(null);
                }}
                creator={tokenVmCreator}
              />
            ) : null}
          </div>
        )}

        <div className="flex flex-col gap-3" data-testid="add-source-options">
          <TextAction
            aria-expanded={detailsOpen}
            onClick={() => setDetailsOpen((open) => !open)}
            data-testid="add-source-options-toggle"
            className="w-fit"
          >
            <ChevronRightIcon className={cn("transition-transform", detailsOpen && "rotate-90")} />
            Name and use
          </TextAction>
          {detailsOpen ? (
            <div className="flex flex-col gap-3">
              <div className="grid grid-cols-2 gap-3">
                <Field label="Account name" htmlFor="aisrc-tag">
                  <Input
                    id="aisrc-tag"
                    value={accountTag}
                    onChange={(event) => setAccountTag(event.target.value)}
                    placeholder="Personal"
                  />
                </Field>
                {driver !== null ? (
                  <Field label="Plan (optional)" htmlFor="aisrc-plan">
                    <Input
                      id="aisrc-plan"
                      value={plan}
                      onChange={(event) => setPlan(event.target.value)}
                      placeholder="Max, Pro"
                    />
                  </Field>
                ) : null}
              </div>
              <RolesPicker roles={roles} onToggle={toggleRole} idPrefix={choice} />
            </div>
          ) : null}
        </div>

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
          disabled={!canSubmit}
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
