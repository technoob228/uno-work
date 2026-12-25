/**
 * "Add AI plan" (Settings → AI; Misha 14.12: "где это авторизовывается? …
 * на специальном компьютере, который невидимый для логинов… Это должно быть
 * именно так"). One way in:
 *
 * - Claude, ChatGPT or Gemini signs in ONCE in the account's personal cloud
 *   session — never one of the person's computers, never a choice of where.
 *   "Sign in" makes the session when there is none and opens the real
 *   sign-in through a one-time link (`uno2/useCloudSession.ts`).
 * - Only the desktop app offers, quietly, to keep the plan on the Mac it runs
 *   on instead. The browser has no such choice at all.
 * - An API key is a quiet link at the bottom ("Use an API key instead").
 * - An optional name (work, personal) tells two plans of one kind apart.
 *
 * Until the console runs the cloud session for the account (`legacy`), the
 * session is the account's one hidden sign-in machine of the old way: "Set
 * up" makes it once, by name; no other computer is ever offered.
 *
 * The plan is saved by itself once its sign-in here is done
 * (`uno2/planAutoSave.logic.ts`); "Add plan" stays for a retry and for a plan
 * that was signed in before.
 *
 * @module components/uno2/AddAISourceDialog
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { ChevronLeftIcon, CheckCircle2Icon } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import {
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { consoleLinks } from "../../account/accountOverview";
import { useComputersLifecycleDesktop } from "../../computersLifecycle/desktop";
import { usePrimaryEnvironmentId } from "../../environments/primary";
import { describeMachineError } from "../../machineErrors";
import type { CreateUnoBoxResult } from "../../unoBoxCreation";
import { normalizeUnoBoxName } from "../../unoBoxCreation";
import {
  AI_SOURCE_DEFAULT_MODELS,
  AI_SOURCE_PROVIDER_SHORT,
  validateCreateAISourceInput,
} from "../../uno2/aiSourcesClient";
import { botErrorText } from "../../uno2/botErrorText";
import {
  CLOUD_SESSION_PROBLEM_TEXT,
  type CloudSession,
  type CloudSessionProblem,
  type CloudSessionSourceBody,
  cloudSessionProblem,
  cloudSessionStateLine,
  ensureCloudSession,
} from "../../uno2/cloudSession.logic";
import type {
  AISourceKind,
  AISourceProvider,
  AISourceRole,
  ConnectedComputer,
  CreateAISourceInput,
} from "../../uno2/types";
import {
  accountCloudSessionRequest,
  closeCloudSessionSignIn,
  closeLeftoverCloudSessionSignIns,
  openCloudSessionSignIn,
  useCloudSessionPath,
} from "../../uno2/useCloudSession";
import { findSavedPlan, shouldAutoSavePlan } from "../../uno2/planAutoSave.logic";
import {
  uno2QueryKeys,
  useAISources,
  useAISourcesMutations,
  useConnectedComputers,
} from "../../uno2/useUno2Data";
import { ProviderSetupPane } from "../chat/ProviderSetupPane";
import { isAuthableDriver } from "../harness/harnessSetupState";
import { useHarnessSetup } from "../harness/useHarnessSetup";
import {
  type AgentDriver,
  useAgentRows,
  useRecheckWhileSigningIn,
  useTurnOnAgent,
} from "../settings/AiProvidersSignIn";
import type { SubscriptionRowState } from "../settings/simpleSubscriptionRow.logic";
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
import { useCreateUnoBoxFlow } from "../useCreateUnoBoxFlow";
import { SegmentedTabs } from "./unifiedSettingsLayout";
import { PrimaryButton, QuietButton, TextAction } from "./uno2Layout";
import { openExternal } from "./usePanelOpener";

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

// ── The real sign-in ─────────────────────────────────────────────────────────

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
  { driver: "antigravity", label: "Antigravity" },
  { driver: "grok", label: "Grok" },
];

const NO_PLACE_NOTE = "Sign in to your Uno account to add an AI plan, or use an API key instead.";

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
  /**
   * When the person already clicked "Sign in" to open their cloud session, start
   * the OAuth sign-in flow automatically once the session answers instead of
   * asking for a second click on "Sign in with your account".
   */
  readonly autoStartSignIn?: boolean;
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
  const place = props.placeName ?? "your cloud session";
  const setup = useHarnessSetup(props.environmentId);
  const { state, entry, turnOn } = useSignInState(props.environmentId, driver);
  const autoStartedRef = useRef(new Set<string>());
  useEffect(() => {
    if (
      !props.autoStartSignIn ||
      !props.environmentId ||
      !entry ||
      state.kind !== "pane" ||
      state.paneKind !== "signin" ||
      !isAuthableDriver(entry.driverKind)
    ) {
      return;
    }
    const authDriver = entry.driverKind;
    if (setup.authJobs[authDriver]) return;
    const key = `${props.environmentId}:${authDriver}`;
    if (autoStartedRef.current.has(key)) return;
    autoStartedRef.current.add(key);
    void setup.startAuth({ driver: authDriver, method: "oauth" });
  }, [entry, props.autoStartSignIn, props.environmentId, setup, state]);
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
        note("ai-source-signin-unavailable", props.unavailableNote ?? NO_PLACE_NOTE)
      ) : state.kind === "waiting" ? (
        props.placeOnline === false ? (
          note(
            "ai-source-signin-waiting",
            `${place} isn't answering. Try again in a minute.`,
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
          `${activeLabel} can't sign in in ${place} right now. Try again in a minute.`,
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
  antigravity: { provider: "gemini", label: "Antigravity" },
};

/** What the dialog opens on: a plan, or straight to an API key. */
export type ConnectChoice = "claude" | "chatgpt" | "gemini" | "api";

export const CONNECT_CHOICES: readonly {
  readonly id: Exclude<ConnectChoice, "api">;
  readonly label: string;
  readonly driver: SubscriptionDriver;
}[] = [
  { id: "claude", label: "Claude", driver: "claudeAgent" },
  { id: "chatgpt", label: "ChatGPT", driver: "codex" },
  { id: "gemini", label: "Antigravity", driver: "antigravity" },
];

/** Every plan is used for every job; how is "How Uno uses them". */
const ALL_ROLES: readonly AISourceRole[] = ["voice", "coder", "deep", "distill"];

/** A plan's name, provider, owner and model — the same wherever it signs in. */
function subscriptionSourceBasics(input: {
  readonly driver: SubscriptionDriver;
  readonly accountTag: string;
}): CloudSessionSourceBody {
  const { provider, label } = SUBSCRIPTION_PROVIDER[input.driver];
  const who = accountWho(input.accountTag);
  return {
    label: `${label} · ${who}`,
    provider,
    account_tag: who.toLowerCase(),
    roles: ALL_ROLES,
    default_model: input.driver === "antigravity" ? "" : AI_SOURCE_DEFAULT_MODELS[provider],
  };
}

/** The plan saved on the personal cloud session (`POST …/token-vm` with `provider`). */
export function buildCloudSessionSourceBody(input: {
  readonly driver: SubscriptionDriver;
  readonly accountTag: string;
}): CloudSessionSourceBody {
  return subscriptionSourceBasics(input);
}

/** Where a plan signs in when it isn't the console's cloud session. */
export interface SignInHost {
  readonly id: string;
  readonly name: string;
  readonly environmentId: EnvironmentId | null;
  readonly boxId: number | null;
}

/** The plan saved on a sign-in machine: the old way's hidden one, or the desktop's own Mac. */
export function buildSubscriptionSourceInput(input: {
  readonly driver: SubscriptionDriver;
  readonly accountTag: string;
  readonly host: SignInHost;
}): CreateAISourceInput {
  return {
    ...subscriptionSourceBasics(input),
    kind: "harness_host",
    priority: 10,
    harness_host_box_id: input.host.boxId,
    computer_id: input.host.id,
    harness_host_label: input.host.name,
  };
}

const TOKEN_VM_NAME_PATTERN = /(^|[^a-z])(token[-_\s]?vm|harness)([^a-z]|$)/i;

/** The old way's hidden sign-in machine of the account, if it has one. */
export function legacySignInHost(
  computers: readonly Pick<
    ConnectedComputer,
    "id" | "name" | "isHarnessHost" | "capabilities" | "environmentId" | "boxId"
  >[],
): SignInHost | null {
  const host = computers.find(
    (computer) =>
      computer.environmentId &&
      (computer.isHarnessHost === true ||
        computer.capabilities.includes("harness-host") ||
        TOKEN_VM_NAME_PATTERN.test(computer.name)),
  );
  return host
    ? {
        id: host.id,
        name: host.name,
        environmentId: (host.environmentId as EnvironmentId | null | undefined) ?? null,
        boxId: host.boxId ?? null,
      }
    : null;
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
  creating: "Setting up…",
  starting: "Starting…",
  connecting: "Connecting…",
  retrying: "Connecting…",
};

/** A quiet line with its actions after it. */
function NoteLine(props: {
  readonly testId: string;
  readonly text: string;
  readonly children?: ReactNode;
}) {
  return (
    <p
      className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground"
      data-testid={props.testId}
    >
      <span>{props.text}</span>
      {props.children}
    </p>
  );
}

/**
 * The old way's "Set up": the account's hidden sign-in place, made once (the
 * same flow as every Create button), named for the person.
 */
function LegacyCloudCreator(props: {
  readonly environmentId: EnvironmentId | null;
  readonly defaultName: string;
  readonly onCreated: (host: SignInHost) => void;
  readonly onBusyChange: (busy: boolean) => void;
}) {
  const { onCreated, onBusyChange } = props;
  const handleCreated = useCallback(
    ({ status, record }: CreateUnoBoxResult) =>
      onCreated({
        id: record.environmentId,
        name: record.label,
        environmentId: record.environmentId,
        boxId: status.boxId ?? null,
      }),
    [onCreated],
  );
  const flow = useCreateUnoBoxFlow(props.environmentId, handleCreated);
  useEffect(() => onBusyChange(flow.isPending), [flow.isPending, onBusyChange]);
  useEffect(() => () => onBusyChange(false), [onBusyChange]);
  const name = normalizeUnoBoxName(props.defaultName);
  if (props.environmentId === null) {
    return <NoteLine testId="cloud-session-signed-out" text={NO_PLACE_NOTE} />;
  }
  return (
    <div className="flex flex-col gap-2" data-testid="cloud-session-legacy-set-up">
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs text-muted-foreground">
          Uno sets up your personal cloud session for it once.
        </p>
        <QuietButton
          data-testid="cloud-session-set-up"
          disabled={flow.isPending || flow.stillStarting !== null || name === ""}
          onClick={() => {
            flow.clearError();
            void flow.submit({ name, preset: "medium" });
          }}
        >
          {flow.stage ? CREATE_STAGE_LABEL[flow.stage] : "Set up"}
        </QuietButton>
      </div>
      {flow.stillStarting ? (
        <NoteLine testId="cloud-session-still-starting" text="It is still starting.">
          <TextAction onClick={flow.retryNow} disabled={flow.retrying}>
            Try again now
          </TextAction>
        </NoteLine>
      ) : null}
      {flow.error ? (
        <p className="text-xs text-destructive-foreground">
          {describeMachineError(flow.error).title}
        </p>
      ) : null}
    </div>
  );
}

/** A refusal from the console: one sentence and the ways out. */
function CloudSessionProblemLine(props: {
  readonly problem: CloudSessionProblem;
  readonly keepOnMac: (() => void) | null;
}) {
  const { problem } = props;
  return (
    <NoteLine
      testId={`cloud-session-problem-${problem}`}
      text={CLOUD_SESSION_PROBLEM_TEXT[problem]}
    >
      {problem === "not_in_plan" ? (
        <>
          {props.keepOnMac ? (
            <TextAction onClick={props.keepOnMac} data-testid="cloud-session-keep-on-mac">
              {/* this-computer-ok: desktop only — keepOnMac is set only in the desktop app */}
              Keep it on this Mac
            </TextAction>
          ) : null}
          <TextAction
            onClick={() => openExternal(consoleLinks.plan("plus"))}
            data-testid="cloud-session-upgrade"
          >
            Move to Plus
          </TextAction>
        </>
      ) : problem === "plan_paused" ? (
        <TextAction
          onClick={() => openExternal(consoleLinks.plans)}
          data-testid="cloud-session-renew"
        >
          Renew plan
        </TextAction>
      ) : null}
    </NoteLine>
  );
}

/**
 * Before the sign-in opens: one "Sign in". It makes the cloud session when
 * there is none, waits while it starts, then opens the real sign-in through
 * a one-time link (asked for on a click only: every opening is a visit Uno
 * records in the person's Security journal).
 */
function CloudSessionSignInStarter(props: {
  readonly session: CloudSession | null;
  readonly planLabel: string;
  readonly onOpened: (environmentId: EnvironmentId) => void;
  readonly onChanged: () => void;
  readonly keepOnMac: (() => void) | null;
  readonly onBusyChange: (busy: boolean) => void;
}) {
  const { onBusyChange } = props;
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(false);
  const [problem, setProblem] = useState<CloudSessionProblem | null>(null);
  useEffect(() => onBusyChange(busy), [busy, onBusyChange]);
  useEffect(() => () => onBusyChange(false), [onBusyChange]);
  const stateLine = props.session ? cloudSessionStateLine(props.session.state) : null;
  if (stateLine) {
    return <NoteLine testId={`cloud-session-${props.session?.state}`} text={stateLine} />;
  }
  const signIn = async () => {
    setBusy(true);
    setCreating(props.session === null);
    setProblem(null);
    try {
      if (props.session === null) {
        await ensureCloudSession(accountCloudSessionRequest);
        props.onChanged();
      }
      props.onOpened(await openCloudSessionSignIn());
    } catch (cause) {
      const next = cloudSessionProblem(cause);
      if (next === "missing" || next === "not_enabled" || next === "starting") props.onChanged();
      if (next !== "not_enabled") setProblem(next);
    } finally {
      setBusy(false);
      setCreating(false);
    }
  };
  return (
    <div className="flex flex-col gap-2" data-testid="cloud-session-sign-in">
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs text-muted-foreground">
          {busy
            ? creating
              ? "Setting up your personal cloud session (first time takes ~30 s)…"
              : "Connecting to your cloud session…"
            : `Sign in to ${props.planLabel} once. Uno keeps it in your personal cloud session.`}
        </p>
        {problem === "not_in_plan" ? null : (
          <PrimaryButton
            data-testid="cloud-session-open-sign-in"
            disabled={busy}
            onClick={() => void signIn()}
          >
            {problem ? "Try again" : "Sign in"}
          </PrimaryButton>
        )}
      </div>
      {problem ? <CloudSessionProblemLine problem={problem} keepOnMac={props.keepOnMac} /> : null}
    </div>
  );
}

/**
 * The sign-in connection to the cloud session lives only as long as the
 * dialog: dropped when it closes (the plan stays signed in there), and any
 * left over from a reload is dropped when the dialog opens.
 */
function useCloudSessionSignInCleanup(environmentId: EnvironmentId | null) {
  const current = useRef<EnvironmentId | null>(null);
  useEffect(() => {
    void closeLeftoverCloudSessionSignIns(null);
    return () => {
      if (current.current) void closeCloudSessionSignIn(current.current).catch(() => undefined);
    };
  }, []);
  useEffect(() => {
    current.current = environmentId;
  }, [environmentId]);
}

// ── The form ─────────────────────────────────────────────────────────────────

const FORM_ID = "uno2-add-ai-source-form";

/**
 * Connect is on only when saving gives the bots something that works: a plan
 * signed in, or an API key typed in.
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

/** Where the plan signs in now: the cloud session (both ways), or — desktop only — the Mac. */
type SignInPlace = "cloud" | "mac";

/**
 * Everything inside the dialog below its title. Rendered on its own in tests
 * (no portal).
 */
export function AddAISourceBody(props: {
  readonly initialChoice?: ConnectChoice;
  readonly onClose: () => void;
  /** Hears the switch between a plan's sign-in and an API key (the dialog's subtitle). */
  readonly onApiModeChange?: (apiMode: boolean) => void;
}) {
  const desktop = useComputersLifecycleDesktop();
  const accountEnvironmentId = usePrimaryEnvironmentId();
  const { createSource } = useAISourcesMutations();
  const { sources } = useAISources();
  const computers = useConnectedComputers();
  const queryClient = useQueryClient();

  const [apiMode, setApiModeState] = useState(props.initialChoice === "api");
  const setApiMode = (next: boolean) => {
    setApiModeState(next);
    props.onApiModeChange?.(next);
  };
  const [plan, setPlan] = useState<Exclude<ConnectChoice, "api">>(
    props.initialChoice && props.initialChoice !== "api" ? props.initialChoice : "claude",
  );
  const driver = CONNECT_CHOICES.find((option) => option.id === plan)!.driver;
  const planLabel = SUBSCRIPTION_PROVIDER[driver].label;
  // Blank means "Personal": the word is the placeholder, not a value to puzzle over.
  const [accountTag, setAccountTag] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // An API key.
  const [provider, setProvider] = useState<AISourceProvider>("anthropic");
  const [defaultModel, setDefaultModel] = useState(AI_SOURCE_DEFAULT_MODELS.anthropic);
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState("");

  // Where it signs in: the cloud session; the Mac only in the desktop app, only on a click.
  const [place, setPlace] = useState<SignInPlace>("cloud");
  const keepOnMac = desktop && accountEnvironmentId ? () => setPlace("mac") : null;

  // Which way Uno cloud works for this account — the one switch (cloudSession.logic.ts).
  const cloud = useCloudSessionPath();
  const sessionWay = cloud.path?.kind === "session" ? cloud.path : null;
  const [signInEnvironmentId, setSignInEnvironmentId] = useState<EnvironmentId | null>(null);
  useCloudSessionSignInCleanup(signInEnvironmentId);
  const [createdHost, setCreatedHost] = useState<SignInHost | null>(null);
  const legacyHost = useMemo(
    () => createdHost ?? legacySignInHost(computers),
    [computers, createdHost],
  );
  const tokenVmName = useMemo(
    () => nextTokenVmName(computers.map((computer) => computer.name)),
    [computers],
  );

  const macHost: SignInHost | null =
    place === "mac" && accountEnvironmentId
      ? {
          id: accountEnvironmentId,
          name:
            computers.find((computer) => computer.environmentId === accountEnvironmentId)?.name ??
            "Mac",
          environmentId: accountEnvironmentId,
          boxId: null,
        }
      : null;
  const legacyWay = cloud.path?.kind === "legacy";
  const signInAt: EnvironmentId | null =
    place === "mac"
      ? (macHost?.environmentId ?? null)
      : sessionWay
        ? signInEnvironmentId
        : legacyWay
          ? (legacyHost?.environmentId ?? null)
          : null;
  const signIn = useSignInState(apiMode ? null : signInAt, driver);
  const signedIn = !apiMode && signInAt !== null && signIn.state.kind === "connected";
  const { refresh: refreshCloud } = cloud;

  const save = async () => {
    setError(null);
    if (!apiMode && !signedIn) {
      setError("Sign in above first.");
      return;
    }
    if (!apiMode && place === "cloud" && sessionWay) {
      setBusy(true);
      try {
        // The session holds one sign-in per plan: without a new name it is the
        // plan already saved there, not a second one called "Personal".
        const known = findSavedPlan(sources, {
          provider: SUBSCRIPTION_PROVIDER[driver].provider,
          host: null,
          accountTag,
        });
        const body = buildCloudSessionSourceBody({
          driver,
          accountTag: known?.account_tag ?? accountTag,
        });
        const saved = await ensureCloudSession(accountCloudSessionRequest, body);
        await queryClient.invalidateQueries({ queryKey: uno2QueryKeys.aiSources });
        toastManager.add({ type: "success", title: `${saved.source?.label ?? body.label} added` });
        props.onClose();
      } catch (cause) {
        const problem = cloudSessionProblem(cause);
        if (problem === "not_enabled" || problem === "missing") void refreshCloud();
        setError(CLOUD_SESSION_PROBLEM_TEXT[problem]);
      } finally {
        setBusy(false);
      }
      return;
    }
    const host = place === "mac" ? macHost : legacyHost;
    const payload: CreateAISourceInput | null = apiMode
      ? buildApiSourceInput({
          provider,
          accountTag,
          apiKey,
          defaultModel,
          baseUrl,
          roles: ALL_ROLES,
        })
      : host
        ? buildSubscriptionSourceInput({ driver, accountTag, host })
        : null;
    if (!payload) return;
    const already =
      !apiMode && host ? findSavedPlan(sources, { provider: payload.provider, host, accountTag }) : null;
    if (already) {
      await queryClient.invalidateQueries({ queryKey: uno2QueryKeys.aiSources });
      toastManager.add({ type: "success", title: `${already.label} is already added` });
      props.onClose();
      return;
    }
    const validationError = validateCreateAISourceInput(payload);
    if (validationError) {
      setError(validationError);
      return;
    }
    try {
      const created = await createSource.mutateAsync(payload);
      toastManager.add({ type: "success", title: `${created.label} added` });
      props.onClose();
    } catch (cause) {
      setError(botErrorText(cause));
    }
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    void save();
  };

  // Signed in here: save it without a second button (once; then "Add plan" retries).
  const signInKey = signInAt === null ? null : `${signInAt}:${driver}`;
  const askedKeys = useRef(new Set<string>());
  const signingInKeys = useRef(new Set<string>());
  const triedKeys = useRef(new Set<string>());
  const signInKind = signIn.state.kind;
  useEffect(() => {
    if (signInKey === null || apiMode) return;
    if (signInKind === "pane") signingInKeys.current.add(signInKey);
    if (
      !shouldAutoSavePlan({
        signedIn,
        askedHere: askedKeys.current.has(signInKey),
        sawSigningIn: signingInKeys.current.has(signInKey),
        alreadyTried: triedKeys.current.has(signInKey),
      })
    ) {
      return;
    }
    triedKeys.current.add(signInKey);
    void save();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the form as it is when the sign-in lands
  }, [apiMode, signInKey, signInKind, signedIn]);

  const canSubmit = canSubmitConnect({
    isApiKey: apiMode,
    apiKey,
    signedIn,
    busy: createSource.isPending || busy,
  });

  const cloudSignIn =
    cloud.path === null ? (
      <NoteLine testId="cloud-session-checking" text="One moment…" />
    ) : sessionWay ? (
      signInEnvironmentId === null ? (
        <CloudSessionSignInStarter
          session={sessionWay.session}
          planLabel={planLabel}
          onOpened={(environmentId) => {
            askedKeys.current.add(`${environmentId}:${driver}`);
            setSignInEnvironmentId(environmentId);
          }}
          onChanged={() => void refreshCloud()}
          keepOnMac={keepOnMac}
          onBusyChange={setBusy}
        />
      ) : (
        <SignInProviderPanel
          environmentId={signInEnvironmentId}
          drivers={[driver]}
          driver={driver}
          placeName="your cloud session"
          autoStartSignIn
        />
      )
    ) : legacyHost ? (
      <SignInProviderPanel
        environmentId={legacyHost.environmentId}
        drivers={[driver]}
        driver={driver}
        placeName="your cloud session"
        placeOnline={
          computers.find((computer) => computer.id === legacyHost.id)?.status !== "offline"
        }
      />
    ) : (
      <LegacyCloudCreator
        environmentId={accountEnvironmentId}
        defaultName={tokenVmName}
        onCreated={setCreatedHost}
        onBusyChange={setBusy}
      />
    );

  return (
    <>
      <form
        id={FORM_ID}
        className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 pb-4"
        data-testid="add-ai-source-form"
        onSubmit={handleSubmit}
      >
        {apiMode ? (
          <div className="flex flex-col gap-4" data-testid="add-source-api">
            <TextAction
              onClick={() => setApiMode(false)}
              className="w-fit"
              data-testid="add-source-back"
            >
              <ChevronLeftIcon />
              Back to AI plans
            </TextAction>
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
            <SegmentedTabs
              label="Which AI plan"
              testId="connect-choice"
              tabs={CONNECT_CHOICES.map((option) => ({ id: option.id, label: option.label }))}
              value={plan}
              onChange={(next) => {
                setPlan(next);
                setError(null);
              }}
            />
            {place === "mac" ? (
              <SignInProviderPanel
                environmentId={macHost?.environmentId ?? null}
                drivers={[driver]}
                driver={driver}
                // this-computer-ok: desktop only — place "mac" is set only in the desktop app
                placeName="this Mac"
              />
            ) : (
              cloudSignIn
            )}
            {place === "mac" ? (
              <TextAction
                onClick={() => setPlace("cloud")}
                className="w-fit"
                data-testid="add-source-use-cloud"
              >
                Keep it in your cloud session instead
              </TextAction>
            ) : keepOnMac ? (
              <TextAction
                onClick={keepOnMac}
                className="w-fit"
                data-testid="add-source-keep-on-mac"
              >
                {/* this-computer-ok: desktop only — keepOnMac exists only in the desktop app */}
                Keep it on this Mac instead
              </TextAction>
            ) : null}
          </div>
        )}

        <Field label="Name (optional)" htmlFor="aisrc-tag">
          <Input
            id="aisrc-tag"
            value={accountTag}
            onChange={(event) => setAccountTag(event.target.value)}
            placeholder="Personal, work…"
          />
        </Field>

        {apiMode ? null : (
          <TextAction
            onClick={() => setApiMode(true)}
            className="w-fit"
            data-testid="add-source-use-key"
          >
            Use an API key instead
          </TextAction>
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
          disabled={!canSubmit}
        >
          {createSource.isPending || busy ? "Saving…" : apiMode ? "Add key" : "Add plan"}
        </PrimaryButton>
      </DialogFooter>
    </>
  );
}

export function AddAISourceDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly initialChoice?: ConnectChoice;
}) {
  const initialChoice = props.initialChoice ?? "claude";
  // A fresh form on every open (not on close, so the fade-out shows no reset).
  const [openCount, setOpenCount] = useState(0);
  const [wasOpen, setWasOpen] = useState(props.open);
  // The title follows the form: a plan's sign-in, or an API key.
  const [apiMode, setApiMode] = useState(initialChoice === "api");
  const [shownChoice, setShownChoice] = useState(initialChoice);
  if (props.open !== wasOpen || initialChoice !== shownChoice) {
    setWasOpen(props.open);
    setShownChoice(initialChoice);
    const opening = props.open !== wasOpen && props.open;
    if (opening) setOpenCount((count) => count + 1);
    if (opening || initialChoice !== shownChoice) setApiMode(initialChoice === "api");
  }
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPopup
        className="max-h-[calc(100dvh-3rem)] max-w-[540px]"
        data-testid="add-ai-source-dialog"
      >
        <DialogHeader>
          <DialogTitle>{apiMode ? "Add API key" : "Add AI plan"}</DialogTitle>
          <DialogDescription>
            {apiMode
              ? "Paste a key from the provider. Requests on it are billed there."
              : "Sign in once. Every bot on your account can use it."}
          </DialogDescription>
        </DialogHeader>
        <AddAISourceBody
          key={`${openCount}-${initialChoice}`}
          initialChoice={initialChoice}
          onClose={() => props.onOpenChange(false)}
          onApiModeChange={setApiMode}
        />
      </DialogPopup>
    </Dialog>
  );
}

/** A plan whose sign-in has ended, on the computer it lives on. */
export interface SignInPlaceOnComputer {
  readonly environmentId: EnvironmentId;
  readonly computerName: string;
  readonly driver: AgentDriver;
  readonly planTitle: string;
  /** The saved plan, if the account has it. */
  readonly sourceId: string | null;
}

/**
 * "Sign in" next to such a plan: the provider's own sign-in on that very
 * computer, begun at once. Nothing is added to the account: the plan is there
 * already. It closes by itself when the computer says "signed in".
 */
export function SignInOnComputerDialog(props: {
  readonly place: SignInPlaceOnComputer | null;
  readonly onClose: () => void;
}) {
  // Kept through the fade-out, so the dialog doesn't lose its words. Until it
  // is asked for, nothing is mounted and no computer is asked anything.
  const [shown, setShown] = useState(props.place);
  if (props.place !== null && props.place !== shown) setShown(props.place);
  return shown ? <SignInThere {...props} shown={shown} /> : null;
}

function SignInThere(props: {
  readonly place: SignInPlaceOnComputer | null;
  readonly shown: SignInPlaceOnComputer;
  readonly onClose: () => void;
}) {
  const { place, shown, onClose } = props;
  const { state } = useSignInState(place?.environmentId ?? null, shown.driver);
  const signedIn = place !== null && state.kind === "connected";
  const title = shown.planTitle;
  const { reportQuota } = useAISourcesMutations();
  useEffect(() => {
    if (!signedIn) return;
    // The account may still remember that the sign-in had ended.
    if (place?.sourceId) reportQuota.mutate({ id: place.sourceId, input: { clear: true } });
    toastManager.add({ type: "success", title: `${title} is signed in` });
    onClose();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the sign-in lands
  }, [signedIn]);
  return (
    <Dialog open={place !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogPopup
        className="max-h-[calc(100dvh-3rem)] max-w-[540px]"
        data-testid="sign-in-on-computer-dialog"
      >
        <DialogHeader>
          <DialogTitle>Sign in to {title}</DialogTitle>
          <DialogDescription>
            The sign-in on {shown.computerName} has ended. Sign in again, and bots and chats there
            go on.
          </DialogDescription>
        </DialogHeader>
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-6 pb-6">
            <SignInProviderPanel
              key={shown.environmentId}
              environmentId={shown.environmentId}
              drivers={[shown.driver]}
              driver={shown.driver}
              placeName={shown.computerName}
              autoStartSignIn
            />
          </div>
      </DialogPopup>
    </Dialog>
  );
}
