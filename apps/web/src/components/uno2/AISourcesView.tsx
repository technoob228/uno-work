/**
 * AI screen (CONTRACTS.md §1), modeled on Settings → AI Providers.
 *
 * - ACCOUNTS: one list of every connected AI account (several per provider
 *   are fine). Each row: name, one muted line, an on/off switch and a `···`
 *   menu (move up / down, test spillover, remove).
 * - ROUTING: four rows (Quick replies, Coding, Deep thinking, Memory), each
 *   with a preferred-provider menu and a reasoning menu inline.
 *
 * The contract vocabulary (`voice`, `harness_host`, `cooldown`, priorities)
 * never reaches the screen as-is.
 *
 * @module components/uno2/AISourcesView
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { CheckCircle2Icon, ChevronDownIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useMemo, useState } from "react";

import { useActiveMachine } from "../../hooks/useActiveMachine";
import { cn } from "../../lib/utils";
import {
  AI_SOURCE_KIND_LABELS,
  AI_SOURCE_PROVIDERS,
  AI_SOURCE_ROLE_META,
  AI_SOURCES_ROLES,
  DEFAULT_ROUTING_POLICY,
  effectiveSourceStatus,
  formatCooldownRemaining,
  groupSourcesByProvider,
  selectSourcesForRole,
  validateCreateAISourceInput,
} from "../../uno2/aiSourcesClient";
import type {
  AISource,
  AISourceKind,
  AISourceProvider,
  AISourceReasoning,
  AISourceRole,
  RoutingPolicy,
} from "../../uno2/types";
import { useAISources, useAISourcesMutations, useConnectedComputers } from "../../uno2/useUno2Data";
import { ProviderSetupPane } from "../chat/ProviderSetupPane";
import { useHarnessSetup } from "../harness/useHarnessSetup";
import {
  type AgentDriver,
  useAgentRows,
  useRecheckWhileSigningIn,
} from "../settings/AiProvidersSignIn";
import { SettingsSection } from "../settings/settingsLayout";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import {
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import {
  CALM_SWITCH_CLASS,
  MoreMenuTrigger,
  PrimaryButton,
  QuietButton,
  StatusDot,
  TextAction,
  Uno2Page,
  Uno2PageHeader,
  Uno2Row,
  Uno2Section,
} from "./uno2Layout";

/** Short provider names for rows and menus. */
export const PROVIDER_SHORT: Readonly<Record<AISourceProvider, string>> = {
  gemini: "Gemini",
  anthropic: "Claude",
  openai: "OpenAI",
  openrouter: "OpenRouter",
  uno: "Uno AI",
  custom: "Custom",
};

const REASONING_LABEL: Readonly<Record<AISourceReasoning, string>> = {
  none: "Off",
  low: "Low",
  medium: "Medium",
  high: "High",
};

const REASONING_LEVELS: readonly AISourceReasoning[] = ["none", "low", "medium", "high"];

const DEFAULT_MODEL_BY_PROVIDER: Readonly<Record<AISourceProvider, string>> = {
  gemini: "gemini-3-flash",
  anthropic: "claude-sonnet-4.5",
  openai: "gpt-5.3-codex",
  openrouter: "google/gemini-3-flash",
  uno: "uno-smart",
  custom: "qwen3-coder-32b",
};

/** `Claude · Work Max` → title `Claude`, detail `Work Max`. */
export function splitSourceLabel(source: AISource): {
  readonly title: string;
  readonly detail: string;
} {
  const [head, ...rest] = source.label.split(" · ");
  const fallbackDetail = source.account_tag
    ? source.account_tag.charAt(0).toUpperCase() + source.account_tag.slice(1)
    : "";
  return {
    title: head?.trim() || PROVIDER_SHORT[source.provider],
    detail: rest.join(" · ").trim() || fallbackDetail,
  };
}

/** One concise muted line: `Work Max · Runs on harness-box`, `Personal Pro · Cooling down, 14m left`. */
export function describeSource(source: AISource, nowMs: number): string {
  const { detail } = splitSourceLabel(source);
  const status = effectiveSourceStatus(source, nowMs);
  let tail: string;
  if (status === "disabled") tail = "Off";
  else if (status === "auth_required") tail = "Sign in again";
  else if (status === "cooldown") {
    const left = formatCooldownRemaining(source.cooldown_until, nowMs);
    tail = left ? `Cooling down, ${left.split(" ")[0]} left` : "Cooling down";
  } else if (source.kind === "harness_host") {
    tail = `Runs on ${source.harness_host_label || source.computer_id || "your computer"}`;
  } else if (source.kind === "api_key") {
    tail = source.secret_hint ? `API key ${source.secret_hint.replace(/^\.+/, "···")}` : "API key";
  } else {
    tail = "Signed in";
  }
  return detail ? `${detail} · ${tail}` : tail;
}

// ── Add account ──────────────────────────────────────────────────────────────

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

/**
 * The subscriptions that sign in on a computer (Claude Code, Codex, Antigravity,
 * Grok CLI). The "Sign-in" tab runs their real login there — never a metadata
 * stub on the account that nothing could use.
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
 * Whether a tab of "Add source" saves an account record. Sign-in does not: it
 * signs the subscription in on a computer, which is what makes it usable.
 */
export function aiSourceKindPostsRecord(kind: AISourceKind): boolean {
  return kind !== "oauth_gateway";
}

export function SignInProviderPanel(props: { readonly environmentId: EnvironmentId | null }) {
  const [driver, setDriver] = useState<AgentDriver>("claudeAgent");
  const rows = useAgentRows(props.environmentId);
  const setup = useHarnessSetup(props.environmentId);
  const chosen = rows.find((item) => item.agent.driver === driver) ?? null;
  useRecheckWhileSigningIn(props.environmentId, chosen?.row.paneKind === "signin");
  const entry = chosen?.entry ?? null;
  const row = chosen?.row ?? null;

  return (
    <div className="flex flex-col gap-3" data-testid="ai-source-signin-panel">
      <div className="flex flex-wrap gap-1.5">
        {SIGN_IN_PROVIDERS.map((provider) => (
          <button
            key={provider.driver}
            type="button"
            onClick={() => setDriver(provider.driver)}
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
      {props.environmentId === null || entry === null || row === null ? (
        <p className="text-xs text-muted-foreground" data-testid="ai-source-signin-unavailable">
          {NO_COMPUTER_NOTE}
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

export function AddAISourceDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const { environmentId } = useActiveMachine();
  const { createSource } = useAISourcesMutations();
  const computers = useConnectedComputers();

  const [kind, setKind] = useState<AISourceKind>("oauth_gateway");
  const [provider, setProvider] = useState<AISourceProvider>("anthropic");
  const [accountTag, setAccountTag] = useState("Personal");
  const [plan, setPlan] = useState("");
  const [defaultModel, setDefaultModel] = useState(DEFAULT_MODEL_BY_PROVIDER.anthropic);
  const [apiKey, setApiKey] = useState("");
  const [computerId, setComputerId] = useState<string>(computers[0]?.id ?? "");
  const [roles, setRoles] = useState<readonly AISourceRole[]>(["voice", "coder", "deep"]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!computerId && computers[0]) setComputerId(computers[0].id);
  }, [computerId, computers]);

  const toggleRole = (role: AISourceRole) =>
    setRoles((prev) => (prev.includes(role) ? prev.filter((r) => r !== role) : [...prev, role]));

  const signInTab = !aiSourceKindPostsRecord(kind);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    // Sign-in runs on a computer (SignInProviderPanel); nothing to post here.
    if (signInTab) return;
    const chosen = computers.find((c) => c.id === computerId);
    const who = accountTag.trim();
    const detail = [who, plan.trim()].filter(Boolean).join(" ");
    const payload = {
      label: detail ? `${PROVIDER_SHORT[provider]} · ${detail}` : PROVIDER_SHORT[provider],
      provider,
      kind,
      account_tag: who.toLowerCase(),
      priority: 10,
      roles,
      default_model: defaultModel.trim(),
      ...(kind === "api_key" ? { api_key: apiKey.trim() } : {}),
      ...(kind === "harness_host"
        ? {
            harness_host_box_id: chosen?.boxId ?? null,
            computer_id: computerId,
            harness_host_label: chosen?.name ?? computerId,
          }
        : {}),
    };
    const validationError = validateCreateAISourceInput(payload);
    if (validationError) {
      setError(validationError);
      return;
    }
    setError(null);
    try {
      const created = await createSource.mutateAsync(payload);
      toastManager.add({ type: "success", title: `${created.label} added` });
      props.onOpenChange(false);
      setApiKey("");
      setPlan("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPopup className="max-w-[460px]" data-testid="add-ai-source-dialog">
        <DialogHeader>
          <DialogTitle>Add an AI account</DialogTitle>
          <DialogDescription>
            Every bot and computer on your Uno account can use it.
          </DialogDescription>
        </DialogHeader>

        <form
          id="uno2-add-ai-source-form"
          className="flex flex-col gap-4 px-6 pb-4"
          onSubmit={(event) => void handleSubmit(event)}
        >
          <div className="grid grid-cols-3 gap-1 rounded-lg bg-muted/60 p-1">
            {(["oauth_gateway", "harness_host", "api_key"] as const).map((option) => (
              <button
                key={option}
                type="button"
                onClick={() => setKind(option)}
                data-testid={`source-kind-${option}`}
                className={cn(
                  "h-7 cursor-pointer rounded-md text-xs font-medium transition-colors",
                  kind === option
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {AI_SOURCE_KIND_LABELS[option]}
              </button>
            ))}
          </div>
          {kind === "harness_host" ? (
            <p className="-mt-1 text-xs text-muted-foreground">
              Your subscription signs in once on a computer you pick. That computer only runs the
              AI, never project code.
            </p>
          ) : null}

          {signInTab ? <SignInProviderPanel environmentId={environmentId} /> : null}

          <div className={cn("grid grid-cols-2 gap-3", signInTab && "hidden")}>
            <Field label="Provider" htmlFor="aisrc-provider">
              <select
                id="aisrc-provider"
                value={provider}
                onChange={(event) => {
                  const next = event.target.value as AISourceProvider;
                  setProvider(next);
                  setDefaultModel(DEFAULT_MODEL_BY_PROVIDER[next]);
                }}
                className={FIELD_CLASS}
              >
                {AI_SOURCE_PROVIDERS.map((p) => (
                  <option key={p} value={p}>
                    {PROVIDER_SHORT[p]}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Whose account" htmlFor="aisrc-tag">
              <input
                id="aisrc-tag"
                value={accountTag}
                onChange={(event) => setAccountTag(event.target.value)}
                placeholder="Personal or Work"
                className={FIELD_CLASS}
              />
            </Field>
          </div>

          <div className={cn("grid grid-cols-2 gap-3", signInTab && "hidden")}>
            <Field label="Plan (optional)" htmlFor="aisrc-plan">
              <input
                id="aisrc-plan"
                value={plan}
                onChange={(event) => setPlan(event.target.value)}
                placeholder="Max, Pro, Ultra"
                className={FIELD_CLASS}
              />
            </Field>
            <Field label="Default model" htmlFor="aisrc-model">
              <input
                id="aisrc-model"
                value={defaultModel}
                onChange={(event) => setDefaultModel(event.target.value)}
                className={FIELD_CLASS}
              />
            </Field>
          </div>

          {kind === "api_key" ? (
            <Field label="API key" htmlFor="aisrc-key">
              <input
                id="aisrc-key"
                type="password"
                value={apiKey}
                onChange={(event) => setApiKey(event.target.value)}
                placeholder="Stored encrypted"
                className={FIELD_CLASS}
              />
            </Field>
          ) : kind === "harness_host" ? (
            <Field label="Computer" htmlFor="aisrc-host">
              <select
                id="aisrc-host"
                value={computerId}
                onChange={(event) => setComputerId(event.target.value)}
                className={FIELD_CLASS}
              >
                {computers.map((comp) => (
                  <option key={comp.id} value={comp.id}>
                    {comp.name}
                  </option>
                ))}
              </select>
            </Field>
          ) : null}

          <div className={cn("flex flex-col gap-2", signInTab && "hidden")}>
            <span className="text-xs font-medium text-foreground">Use it for</span>
            <div className="grid grid-cols-2 gap-x-4 gap-y-2">
              {AI_SOURCES_ROLES.map((role) => (
                <label
                  key={role}
                  className="flex cursor-pointer items-center gap-2 text-[13px] text-foreground"
                >
                  <input
                    type="checkbox"
                    checked={roles.includes(role)}
                    onChange={() => toggleRole(role)}
                    className="size-3.5 accent-foreground"
                  />
                  {AI_SOURCE_ROLE_META[role].label}
                </label>
              ))}
            </div>
          </div>

          {error ? <p className="text-xs text-destructive-foreground">{error}</p> : null}
        </form>

        <DialogFooter>
          {signInTab ? (
            <QuietButton onClick={() => props.onOpenChange(false)} data-testid="ai-source-done">
              Done
            </QuietButton>
          ) : (
            <>
              <QuietButton
                onClick={() => props.onOpenChange(false)}
                disabled={createSource.isPending}
              >
                Cancel
              </QuietButton>
              <PrimaryButton
                type="submit"
                form="uno2-add-ai-source-form"
                disabled={createSource.isPending}
              >
                {createSource.isPending ? "Adding…" : "Add account"}
              </PrimaryButton>
            </>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

// ── Rows ─────────────────────────────────────────────────────────────────────

function AccountRow(props: {
  readonly source: AISource;
  readonly nowMs: number;
  readonly busy: boolean;
  readonly canMoveUp: boolean;
  readonly onToggleEnabled: (enabled: boolean) => void;
  readonly onShiftPriority: (delta: number) => void;
  readonly onTestSpillover: () => void;
  readonly onDelete: () => void;
}) {
  const { title } = splitSourceLabel(props.source);
  const status = effectiveSourceStatus(props.source, props.nowMs);
  return (
    <Uno2Row
      testId={`ai-source-row-${props.source.id}`}
      title={
        <span className="inline-flex items-center gap-2">
          {title}
          {status === "cooldown" ? <StatusDot tone="attention" /> : null}
        </span>
      }
      description={
        <span data-testid={status === "cooldown" ? `cooldown-timer-${props.source.id}` : undefined}>
          {describeSource(props.source, props.nowMs)}
        </span>
      }
      trailing={
        <>
          <Switch
            className={CALM_SWITCH_CLASS}
            checked={props.source.enabled}
            disabled={props.busy}
            onCheckedChange={(checked) => props.onToggleEnabled(checked === true)}
            aria-label={`Use ${props.source.label}`}
          />
          <Menu>
            <MoreMenuTrigger label={`${props.source.label} options`} />
            <MenuPopup align="end" side="bottom" className="min-w-52">
              <MenuItem disabled={!props.canMoveUp} onClick={() => props.onShiftPriority(-5)}>
                Use first
              </MenuItem>
              <MenuItem onClick={() => props.onShiftPriority(5)}>Use later</MenuItem>
              {status === "ready" ? (
                <MenuItem onClick={props.onTestSpillover}>Test switching to backup</MenuItem>
              ) : null}
              <MenuSeparator />
              <MenuItem variant="destructive" onClick={props.onDelete}>
                <Trash2Icon />
                Remove
              </MenuItem>
            </MenuPopup>
          </Menu>
        </>
      }
    />
  );
}

const MENU_TRIGGER_CLASS =
  "inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-2 text-[13px] text-foreground transition-colors hover:bg-muted/60 data-[popup-open]:bg-muted/60";

function RoutingRow(props: {
  readonly role: AISourceRole;
  readonly rule: RoutingPolicy[AISourceRole];
  readonly nowLabel: string;
  readonly onChange: (patch: Partial<RoutingPolicy[AISourceRole]>) => void;
}) {
  const preferred = props.rule.prefer_providers[0] ?? null;
  return (
    <Uno2Row
      testId={`policy-role-${props.role}`}
      title={AI_SOURCE_ROLE_META[props.role].label}
      description={props.nowLabel}
      trailing={
        <>
          <Menu>
            <MenuTrigger className={MENU_TRIGGER_CLASS} aria-label="Preferred provider">
              {preferred ? PROVIDER_SHORT[preferred] : "Any"}
              <ChevronDownIcon className="size-3.5 text-muted-foreground" />
            </MenuTrigger>
            <MenuPopup align="end" side="bottom" className="min-w-52">
              <MenuRadioGroup
                value={preferred ?? ""}
                onValueChange={(value) => {
                  const next = String(value) as AISourceProvider;
                  props.onChange({
                    prefer_providers: [
                      next,
                      ...props.rule.prefer_providers.filter((p) => p !== next),
                    ],
                  });
                }}
              >
                {AI_SOURCE_PROVIDERS.map((p) => (
                  <MenuRadioItem key={p} value={p}>
                    {PROVIDER_SHORT[p]}
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
              <MenuSeparator />
              <MenuCheckboxItem
                checked={props.rule.fallback}
                onCheckedChange={(checked) => props.onChange({ fallback: checked === true })}
              >
                Switch to a backup when busy
              </MenuCheckboxItem>
            </MenuPopup>
          </Menu>
          <span aria-hidden className="h-4 w-px bg-border" />
          <Menu>
            <MenuTrigger
              className={cn(MENU_TRIGGER_CLASS, "w-[7.5rem] justify-between whitespace-nowrap")}
              aria-label="Reasoning"
            >
              <span>
                <span className="text-muted-foreground">Think </span>
                {REASONING_LABEL[props.rule.reasoning]}
              </span>
              <ChevronDownIcon className="size-3.5 text-muted-foreground" />
            </MenuTrigger>
            <MenuPopup align="end" side="bottom" className="min-w-40">
              <MenuRadioGroup
                value={props.rule.reasoning}
                onValueChange={(value) =>
                  props.onChange({ reasoning: String(value) as AISourceReasoning })
                }
              >
                {REASONING_LEVELS.map((level) => (
                  <MenuRadioItem key={level} value={level}>
                    {REASONING_LABEL[level]}
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </MenuPopup>
          </Menu>
        </>
      }
    />
  );
}

// ── Sections ─────────────────────────────────────────────────────────────────

/** Cooldown countdowns stay live; 15 seconds is enough for "14m left". */
function useNowTick(): number {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, []);
  return nowMs;
}

/**
 * One section: the calm Work 2.0 card on its own screen, the Settings card
 * inside Settings (so a page never mixes two section styles).
 */
function SourcesSection(props: {
  readonly inSettings: boolean;
  readonly label: string;
  readonly testId: string;
  readonly children: ReactNode;
}) {
  if (!props.inSettings) {
    return (
      <Uno2Section label={props.label} testId={props.testId}>
        {props.children}
      </Uno2Section>
    );
  }
  return (
    <div data-testid={props.testId}>
      <SettingsSection title={props.label}>
        <div className="divide-y divide-border/60">{props.children}</div>
      </SettingsSection>
    </div>
  );
}

interface SourcesSectionProps {
  readonly label?: string;
  /** Rendered inside Settings (Work 2.0 Settings → AI). */
  readonly inSettings?: boolean;
}

/** Every AI account on the Uno account: switch, priority, spillover test, remove. */
export function AISourcesAccountsSection(props: SourcesSectionProps = {}) {
  const { sources, isLoading, isError, refetch, isRefetching } = useAISources();
  const { updateSource, deleteSource, reportQuota } = useAISourcesMutations();
  const nowMs = useNowTick();
  const ordered = useMemo(
    () => groupSourcesByProvider(sources).flatMap((group) => group.sources),
    [sources],
  );
  const busy = updateSource.isPending || deleteSource.isPending || reportQuota.isPending;

  return (
    <SourcesSection
      inSettings={props.inSettings === true}
      label={props.label ?? "Accounts"}
      testId="ai-sources-list-section"
    >
      {isLoading ? (
        <Uno2Row title="Loading your AI accounts" description="One moment." />
      ) : isError ? (
        <Uno2Row
          testId="ai-sources-load-error"
          title="Couldn't load your AI accounts"
          description="Uno didn't answer just now. Nothing was changed."
          trailing={
            <TextAction disabled={isRefetching} onClick={() => void refetch()}>
              Try again
            </TextAction>
          }
        />
      ) : ordered.length === 0 ? (
        <Uno2Row
          testId="ai-sources-empty"
          title="No AI accounts yet"
          description="Add Claude, ChatGPT, Gemini or an API key."
        />
      ) : (
        ordered.map((source, index) => (
          <AccountRow
            key={source.id}
            source={source}
            nowMs={nowMs}
            busy={busy}
            canMoveUp={index > 0 && source.priority > 1}
            onToggleEnabled={(enabled) =>
              void updateSource.mutateAsync({ id: source.id, patch: { enabled } })
            }
            onShiftPriority={(delta) =>
              void updateSource.mutateAsync({
                id: source.id,
                patch: { priority: Math.max(1, source.priority + delta) },
              })
            }
            onTestSpillover={() =>
              void reportQuota
                .mutateAsync({
                  id: source.id,
                  input: { cooldown_seconds: 900, reason: "Usage limit test" },
                })
                .then(() =>
                  toastManager.add({
                    type: "info",
                    title: `${source.label} is resting for 15 minutes`,
                    description: "Requests go to the next account meanwhile.",
                  }),
                )
            }
            onDelete={() =>
              void deleteSource
                .mutateAsync(source.id)
                .then(() => toastManager.add({ type: "info", title: `${source.label} removed` }))
            }
          />
        ))
      )}
    </SourcesSection>
  );
}

/** Four roles, each with a preferred provider, a backup switch and reasoning. */
export function AISourcesRoutingSection(props: SourcesSectionProps = {}) {
  const { sources, policy, isError } = useAISources();
  const { updatePolicy } = useAISourcesMutations();
  const nowMs = useNowTick();
  const activePolicy: RoutingPolicy = policy ?? DEFAULT_ROUTING_POLICY;

  const updateRole = async (role: AISourceRole, patch: Partial<RoutingPolicy[AISourceRole]>) => {
    await updatePolicy.mutateAsync({
      ...activePolicy,
      [role]: { ...activePolicy[role], ...patch },
    });
  };

  if (isError) return null;
  return (
    <SourcesSection
      inSettings={props.inSettings === true}
      label={props.label ?? "Routing"}
      testId="ai-sources-policy-section"
    >
      {AI_SOURCES_ROLES.map((role) => {
        const resolved = selectSourcesForRole(sources, activePolicy, role, nowMs);
        const nowLabel = resolved.primary
          ? `Now using ${resolved.primary.label}`
          : "No account ready";
        return (
          <RoutingRow
            key={role}
            role={role}
            rule={activePolicy[role]}
            nowLabel={nowLabel}
            onChange={(patch) => void updateRole(role, patch)}
          />
        );
      })}
    </SourcesSection>
  );
}

// ── Screen ───────────────────────────────────────────────────────────────────

export function AISourcesView() {
  const [addOpen, setAddOpen] = useState(false);

  return (
    <Uno2Page
      testId="ai-sources-view"
      overlay={<AddAISourceDialog open={addOpen} onOpenChange={setAddOpen} />}
    >
      <Uno2PageHeader
        title="AI"
        description="Connect your accounts once and use them across every bot and computer."
        action={
          <QuietButton onClick={() => setAddOpen(true)} data-testid="add-ai-source-btn">
            <PlusIcon />
            Add source
          </QuietButton>
        }
      />
      <AISourcesAccountsSection />
      <AISourcesRoutingSection />
    </Uno2Page>
  );
}
