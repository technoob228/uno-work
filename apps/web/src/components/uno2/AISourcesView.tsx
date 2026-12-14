/**
 * "Your AI" (Settings → AI and `/ai-sources`, Misha 14.12): ONE list, a row
 * per AI account — its logo, `Claude · Max`, a small line saying where Uno
 * keeps it, and on the right how much of the plan is used (or `Resting · 14m`
 * while its limit is out), with a `⋯` (Use first / Use later, Pause, Remove).
 * Uno AI is a row too, with the account's balance. One "Connect" adds
 * Claude, ChatGPT, Gemini or an API key; where a plan's sign-in lives, Uno
 * decides itself.
 *
 * The account-wide default routing (four roles with Think levels) is not on
 * the first level any more — routing belongs to each bot; the account's
 * default lives in Settings → AI → Advanced (`AISourcesRoutingSection`).
 *
 * The contract vocabulary (`voice`, `harness_host`, `cooldown`, priorities)
 * never reaches the screen as-is.
 *
 * @module components/uno2/AISourcesView
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { useQuery } from "@tanstack/react-query";
import { ChevronDownIcon, KeyRoundIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { formatUsd } from "../../account/billingModel";
import { planUntilText, poolPlans, type PooledPlanAccount } from "../../planRoom/planRoom.logic";
import { usePlanComputers } from "../../planRoom/usePlanComputers";
import { cn } from "../../lib/utils";
import {
  AI_SOURCE_PROVIDER_SHORT,
  AI_SOURCE_PROVIDERS,
  AI_SOURCE_ROLE_META,
  AI_SOURCES_ROLES,
  DEFAULT_ROUTING_POLICY,
  effectiveSourceStatus,
  findSourceHostComputer,
  matchPlanForSource,
  orderSourcesForList,
  selectSourcesForRole,
  sourcePlaceLine,
  sourceRowTitle,
  sourceStateWords,
} from "../../uno2/aiSourcesClient";
import type {
  AISource,
  AISourceProvider,
  AISourceReasoning,
  AISourceRole,
  ConnectedComputer,
  RoutingPolicy,
} from "../../uno2/types";
import {
  connectionViaWords,
  defaultConnectionRow,
  driverOfSource,
} from "../../uno2/connectionExits.logic";
import { useConnectionExits } from "../../uno2/useConnectionExits";
import { useAISources, useAISourcesMutations } from "../../uno2/useUno2Data";
import { useConnectedComputers } from "../../uno2/useUno2Computers";
import { ClaudeAI, Gemini, OpenAI, UnoIcon } from "../Icons";
import { Meter } from "../computer/computerUi";
import { accountReachable, balanceQuery } from "../myuno/myUnoQueries";
import { SettingsSection } from "../settings/settingsLayout";
import {
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../ui/menu";
import { toastManager } from "../ui/toast";
import { AddAISourceDialog, CONNECT_CHOICES, type ConnectChoice } from "./AddAISourceDialog";
import { pickConnectionExit } from "./NetworkConnectionRows";
import {
  MoreMenuTrigger,
  TextAction,
  Uno2Page,
  Uno2PageHeader,
  Uno2Row,
  Uno2Section,
} from "./uno2Layout";

export {
  AddAISourceBody,
  AddAISourceDialog,
  aiSourceKindPostsRecord,
  SIGN_IN_PROVIDERS,
  SignInProviderPanel,
} from "./AddAISourceDialog";

/** Short provider names for rows and menus. */
export const PROVIDER_SHORT: Readonly<Record<AISourceProvider, string>> = AI_SOURCE_PROVIDER_SHORT;

const REASONING_LABEL: Readonly<Record<AISourceReasoning, string>> = {
  none: "Off",
  low: "Low",
  medium: "Medium",
  high: "High",
};

const REASONING_LEVELS: readonly AISourceReasoning[] = ["none", "low", "medium", "high"];

// ── Pieces ───────────────────────────────────────────────────────────────────

/** The provider's mark on a calm tile (a key for a custom endpoint). */
export function ProviderLogo(props: { readonly provider: AISourceProvider | "uno" }) {
  const glyph =
    props.provider === "anthropic" ? (
      <ClaudeAI className="size-4" />
    ) : props.provider === "openai" ? (
      <OpenAI className="size-4" />
    ) : props.provider === "gemini" ? (
      <Gemini className="size-4" />
    ) : props.provider === "uno" ? (
      <UnoIcon className="size-4" />
    ) : (
      <KeyRoundIcon className="size-4 text-muted-foreground" />
    );
  return (
    <span
      aria-hidden
      className="grid size-8 shrink-0 place-items-center rounded-lg border border-border bg-background"
    >
      {glyph}
    </span>
  );
}

/** Cooldown countdowns stay live; 15 seconds is enough for "14m". */
function useNowTick(): number {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, []);
  return nowMs;
}

/** `Connect ▾`: Claude · ChatGPT · Gemini · API key. */
export function ConnectAIMenu(props: { readonly onPick: (choice: ConnectChoice) => void }) {
  return (
    <Menu>
      <MenuTrigger
        data-testid="connect-ai-btn"
        className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-background px-3 text-[13px] font-medium text-foreground transition-colors hover:bg-muted/50 data-[popup-open]:bg-muted/50"
      >
        <PlusIcon className="size-3.5" />
        Connect
        <ChevronDownIcon className="size-3.5 text-muted-foreground" />
      </MenuTrigger>
      <MenuPopup align="end" side="bottom" className="min-w-44">
        {CONNECT_CHOICES.map((option) => (
          <MenuItem
            key={option.id}
            data-testid={`connect-ai-${option.id}`}
            onClick={() => props.onPick(option.id)}
          >
            {option.id === "claude" ? (
              <ClaudeAI />
            ) : option.id === "chatgpt" ? (
              <OpenAI />
            ) : option.id === "gemini" ? (
              <Gemini />
            ) : (
              <KeyRoundIcon />
            )}
            {option.label}
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}

/** A Claude or ChatGPT plan's numbers, from the same source as Home's "AI plan limits". */
type PooledAccount = PooledPlanAccount;

/** How much of a Claude or ChatGPT plan is used (Home's "AI plan limits" numbers, matched to the row). */
function PlanUsage(props: {
  readonly source: AISource;
  readonly computers: readonly ConnectedComputer[];
  readonly pooled: readonly PooledAccount[];
  readonly nowMs: number;
}) {
  const host = findSourceHostComputer(props.source, props.computers);
  const entry = matchPlanForSource(props.source, host?.environmentId ?? null, props.pooled);
  if (!entry) return null;
  if (entry.hit) {
    const until = planUntilText(entry.hit.resetsAt, props.nowMs);
    return (
      <span
        className="text-xs font-medium text-warning-foreground"
        data-testid={`ai-source-usage-${props.source.id}`}
      >
        {until ? `Full until ${until}` : "Full"}
      </span>
    );
  }
  if (entry.roomPercent === null) return null;
  const used = 100 - entry.roomPercent;
  return (
    <span
      className="flex w-24 items-center gap-2 text-[11px] text-muted-foreground tabular-nums"
      title={`${used}% of the plan used`}
      data-testid={`ai-source-usage-${props.source.id}`}
    >
      <Meter value={used} className="h-1 flex-1" />
      {used}%
    </span>
  );
}

/**
 * A plan signed in on a computer goes out the way that computer's connection
 * for it does (`networkExitId`, Uno Work 0.0.207+): the quiet "via …" and the
 * ⋯ → "Goes out through" choice. Nothing for API keys, Uno-kept sign-ins and
 * computers this app isn't connected to.
 */
function useSourceExit(source: AISource, computers: readonly ConnectedComputer[]) {
  const host = source.kind === "harness_host" ? findSourceHostComputer(source, computers) : null;
  const driver = driverOfSource(source.provider);
  const environmentId = (
    host?.environmentId && driver ? host.environmentId : null
  ) as EnvironmentId | null;
  const exits = useConnectionExits(environmentId);
  const row = driver && environmentId ? defaultConnectionRow(exits.rows, driver) : null;
  return { exits, row, via: connectionViaWords(row, exits.network) };
}

function AccountRow(props: {
  readonly source: AISource;
  readonly nowMs: number;
  readonly computers: readonly ConnectedComputer[];
  readonly pooled: readonly PooledAccount[];
  readonly busy: boolean;
  readonly canMoveUp: boolean;
  readonly onToggleEnabled: (enabled: boolean) => void;
  readonly onShiftPriority: (delta: number) => void;
  readonly onTestSpillover: () => void;
  readonly onDelete: () => void;
}) {
  const { source } = props;
  const words = sourceStateWords(source, props.nowMs);
  const status = effectiveSourceStatus(source, props.nowMs);
  const exit = useSourceExit(source, props.computers);
  const place = sourcePlaceLine(source, props.computers);
  return (
    <Uno2Row
      testId={`ai-source-row-${source.id}`}
      leading={<ProviderLogo provider={source.provider} />}
      title={sourceRowTitle(source)}
      description={exit.via ? `${place} · ${exit.via}` : place}
      trailing={
        <>
          {words ? (
            <span
              className={cn(
                "text-xs",
                status === "auth_required" ? "text-warning-foreground" : "text-muted-foreground",
              )}
              data-testid={status === "cooldown" ? `cooldown-timer-${source.id}` : undefined}
            >
              {words}
            </span>
          ) : (
            <PlanUsage
              source={source}
              computers={props.computers}
              pooled={props.pooled}
              nowMs={props.nowMs}
            />
          )}
          <Menu>
            <MoreMenuTrigger label={`${source.label} options`} />
            <MenuPopup align="end" side="bottom" className="min-w-52">
              <MenuItem disabled={!props.canMoveUp} onClick={() => props.onShiftPriority(-5)}>
                Use first
              </MenuItem>
              <MenuItem onClick={() => props.onShiftPriority(5)}>Use later</MenuItem>
              <MenuItem
                disabled={props.busy}
                onClick={() => props.onToggleEnabled(!source.enabled)}
              >
                {source.enabled ? "Pause" : "Resume"}
              </MenuItem>
              {status === "ready" ? (
                <MenuItem onClick={props.onTestSpillover}>Test switching to backup</MenuItem>
              ) : null}
              {exit.row ? (
                <MenuSub>
                  <MenuSubTrigger data-testid={`ai-source-exit-${source.id}`}>
                    Goes out through
                  </MenuSubTrigger>
                  <MenuSubPopup className="min-w-52">
                    <MenuRadioGroup
                      value={exit.row.value}
                      onValueChange={(value) => {
                        if (exit.row) pickConnectionExit(exit.exits, exit.row, String(value));
                      }}
                    >
                      {exit.exits.options.map((option) => (
                        <MenuRadioItem
                          key={option.value}
                          value={option.value}
                          disabled={!exit.exits.canChange || exit.exits.pending}
                        >
                          {option.label}
                        </MenuRadioItem>
                      ))}
                    </MenuRadioGroup>
                  </MenuSubPopup>
                </MenuSub>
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

/** Uno AI: always there with an Uno account, with the account's balance. */
function UnoAiRow() {
  const reachable = accountReachable();
  const balance = useQuery({ ...balanceQuery(), enabled: reachable }).data ?? null;
  if (!reachable) return null;
  return (
    <Uno2Row
      testId="ai-source-uno"
      leading={<ProviderLogo provider="uno" />}
      title="Uno AI"
      description="Steps in when your own plans are busy"
      trailing={
        balance ? (
          <span
            className="text-xs text-muted-foreground tabular-nums"
            data-testid="ai-source-uno-balance"
          >
            {formatUsd(balance.balanceUsd)} balance
          </span>
        ) : null
      }
    />
  );
}

// ── Your AI ──────────────────────────────────────────────────────────────────

/**
 * One section: the calm Work 2.0 card on its own screen, the Settings card
 * inside Settings (so a page never mixes two section styles).
 */
function SourcesSection(props: {
  readonly inSettings: boolean;
  readonly label: string;
  readonly testId: string;
  readonly aside?: ReactNode;
  readonly children: ReactNode;
}) {
  if (!props.inSettings) {
    return (
      <Uno2Section label={props.label} aside={props.aside} testId={props.testId}>
        {props.children}
      </Uno2Section>
    );
  }
  return (
    <div data-testid={props.testId}>
      <SettingsSection title={props.label} headerAction={props.aside}>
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

interface YourAIProps extends SourcesSectionProps {
  /** "Connect" — in the empty state (the page's header has the main one). */
  readonly onConnect?: (choice: ConnectChoice) => void;
}

/** Every AI account on the Uno account, one row each: priority, pause, remove. */
export function YourAISection(props: YourAIProps = {}) {
  const { sources, isLoading, isError, refetch, isRefetching } = useAISources();
  const { updateSource, deleteSource, reportQuota } = useAISourcesMutations();
  const computers = useConnectedComputers();
  const nowMs = useNowTick();
  // The numbers Home's "AI plan limits" shows, read from every computer that has them.
  const planComputers = usePlanComputers().computers;
  const pooled = poolPlans(planComputers, nowMs).flatMap((plan) => plan.accounts);
  const busy = updateSource.isPending || deleteSource.isPending || reportQuota.isPending;
  const inSettings = props.inSettings === true;
  const label = props.label ?? "Your AI";

  if (isLoading || isError) {
    return (
      <SourcesSection inSettings={inSettings} label={label} testId="your-ai-section">
        {isLoading ? (
          <Uno2Row title="Loading your AI accounts" description="One moment." />
        ) : (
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
        )}
      </SourcesSection>
    );
  }

  const ordered = orderSourcesForList(sources);
  const onConnect = props.onConnect;

  return (
    <SourcesSection inSettings={inSettings} label={label} testId="your-ai-section">
      {ordered.map((source, index) => (
        <AccountRow
          key={source.id}
          source={source}
          nowMs={nowMs}
          computers={computers}
          pooled={pooled}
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
      ))}
      <UnoAiRow />
      {ordered.length === 0 ? (
        <Uno2Row
          testId="your-ai-empty"
          title="Connect your Claude, ChatGPT or Gemini plan, or an API key."
          trailing={
            onConnect ? (
              <TextAction onClick={() => onConnect("claude")} data-testid="your-ai-empty-connect">
                <PlusIcon />
                Connect
              </TextAction>
            ) : null
          }
        />
      ) : null}
    </SourcesSection>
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

/**
 * The account's default routing — four roles, each with a preferred provider,
 * a backup switch and reasoning. A bot's own "How it works" comes first; this
 * is what a bot without one falls back to (Settings → AI → Advanced).
 */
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
      label={props.label ?? "Default routing"}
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
  const connect = useConnectDialog();
  return (
    <Uno2Page testId="ai-sources-view" overlay={connect.dialog}>
      <Uno2PageHeader
        title="AI"
        description="Connect your AI once. Every bot on your account can use it."
        action={<ConnectAIMenu onPick={connect.open} />}
      />
      <YourAISection onConnect={connect.open} />
    </Uno2Page>
  );
}

/** "Connect" and its dialog, remembering the choice through the dialog's fade-out. */
export function useConnectDialog() {
  const [isOpen, setIsOpen] = useState(false);
  const [choice, setChoice] = useState<ConnectChoice>("claude");
  return {
    open: (next: ConnectChoice) => {
      setChoice(next);
      setIsOpen(true);
    },
    dialog: <AddAISourceDialog open={isOpen} initialChoice={choice} onOpenChange={setIsOpen} />,
  };
}
