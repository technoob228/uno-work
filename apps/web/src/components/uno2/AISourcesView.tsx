/**
 * AI screen (CONTRACTS.md §1), modeled on Settings → AI Providers.
 *
 * - TWO RAILS (STERILE_TOKEN_VM_SPEC §0): "API & Uno AI" (keys and Uno AI,
 *   no always-on computer) and "Personal subscription" (Claude / ChatGPT plans
 *   on a Sterile Token VM with its own IP, or the person's Mac). Each row:
 *   name, one muted line, an on/off switch and a `···` menu (move up / down,
 *   test spillover, remove). Several accounts per provider are fine.
 * - ROUTING: four rows (Quick replies, Coding, Deep thinking, Memory), each
 *   with a preferred-provider menu and a reasoning menu inline.
 *
 * The contract vocabulary (`voice`, `harness_host`, `cooldown`, priorities)
 * never reaches the screen as-is.
 *
 * @module components/uno2/AISourcesView
 */
import { ChevronDownIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";

import { cn } from "../../lib/utils";
import {
  AI_SOURCE_PROVIDER_SHORT,
  AI_SOURCE_PROVIDERS,
  AI_SOURCE_ROLE_META,
  AI_SOURCES_ROLES,
  type AISourceRail,
  DEFAULT_ROUTING_POLICY,
  describeSourceAttention,
  describeTokenVmStatus,
  effectiveSourceStatus,
  partitionSourcesByRail,
  selectSourcesForRole,
} from "../../uno2/aiSourcesClient";
import type {
  AISource,
  AISourceProvider,
  AISourceReasoning,
  AISourceRole,
  ConnectedComputer,
  RoutingPolicy,
} from "../../uno2/types";
import { useAISources, useAISourcesMutations, useConnectedComputers } from "../../uno2/useUno2Data";
import { SettingsSection } from "../settings/settingsLayout";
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
import { AddAISourceDialog } from "./AddAISourceDialog";
import {
  CALM_SWITCH_CLASS,
  MoreMenuTrigger,
  QuietButton,
  StatusDot,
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

/**
 * One concise muted line: `Work Max · harness-box · Dedicated IP · Sterile ·
 * Remote sandbox`, `Personal Pro · MacBook Pro · Cooling down, 14m left`,
 * `Work · API key ···k9a2`.
 */
export function describeSource(
  source: AISource,
  nowMs: number,
  computers: readonly ConnectedComputer[] = [],
): string {
  const { detail } = splitSourceLabel(source);
  let tail: string;
  if (source.kind === "harness_host" && source.provider !== "uno") {
    tail = describeTokenVmStatus(source, computers, nowMs);
  } else {
    const attention = describeSourceAttention(source, nowMs);
    if (attention) tail = attention;
    else if (source.kind === "api_key") {
      tail = source.secret_hint
        ? `API key ${source.secret_hint.replace(/^\.+/, "···")}`
        : "API key";
    } else if (source.kind === "harness_host") {
      tail = `Runs on ${source.harness_host_label || source.computer_id || "your computer"}`;
    } else {
      tail = "Signed in";
    }
  }
  return detail ? `${detail} · ${tail}` : tail;
}

// ── Rows ─────────────────────────────────────────────────────────────────────

function AccountRow(props: {
  readonly source: AISource;
  readonly nowMs: number;
  readonly computers: readonly ConnectedComputer[];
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
          {describeSource(props.source, props.nowMs, props.computers)}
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
  /** Quiet muted words + one text action on the right of the title. */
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

/** `0 VMs   + Add API key`: muted words, then one quiet text action. */
function RailAside(props: {
  readonly note: string;
  readonly action: string;
  readonly testId: string;
  readonly onAction?: (() => void) | undefined;
}) {
  return (
    <span className="inline-flex items-center gap-3 normal-case tracking-normal">
      <span className="text-xs font-normal text-muted-foreground">{props.note}</span>
      {props.onAction ? (
        <TextAction onClick={props.onAction} data-testid={props.testId}>
          <PlusIcon />
          {props.action}
        </TextAction>
      ) : null}
    </span>
  );
}

/** The one explaining line under a rail's title, inside its card. */
function RailIntro(props: { readonly children: ReactNode }) {
  return (
    <p className="bg-muted/25 px-5 py-2.5 text-xs leading-snug text-muted-foreground">
      {props.children}
    </p>
  );
}

const RAIL_COPY: Readonly<
  Record<
    AISourceRail,
    {
      readonly label: string;
      readonly note: string;
      readonly action: string;
      readonly intro: string;
      readonly emptyTitle: string;
    }
  >
> = {
  api: {
    label: "API & Uno AI",
    note: "0 VMs",
    action: "Add API key",
    intro:
      "No always-on computer needed — tasks run directly in disposable cloud sandboxes with temporary tokens.",
    emptyTitle: "No API keys yet",
  },
  subscription: {
    label: "Personal subscription",
    note: "Token VM or Mac",
    action: "Connect subscription",
    intro:
      "Claude or ChatGPT plans on a Sterile Token VM (dedicated IP) or your Mac — zero user code runs here.",
    emptyTitle: "No personal subscriptions yet",
  },
};

interface SourcesSectionProps {
  readonly label?: string;
  /** Rendered inside Settings (Work 2.0 Settings → AI). */
  readonly inSettings?: boolean;
}

interface AccountsSectionProps extends SourcesSectionProps {
  /** Opens "Add source" on a rail (`+ Add API key`, `+ Connect subscription`). */
  readonly onAdd?: (rail: AISourceRail) => void;
  /** An extra first row on the API rail: the Uno AI balance of the picked computer. */
  readonly unoAiRow?: ReactNode;
}

/**
 * Every AI account on the Uno account, split into the two rails: switch,
 * priority, spillover test, remove.
 */
export function AISourcesAccountsSection(props: AccountsSectionProps = {}) {
  const { sources, isLoading, isError, refetch, isRefetching } = useAISources();
  const { updateSource, deleteSource, reportQuota } = useAISourcesMutations();
  const computers = useConnectedComputers();
  const nowMs = useNowTick();
  const byRail = useMemo(() => partitionSourcesByRail(sources), [sources]);
  const busy = updateSource.isPending || deleteSource.isPending || reportQuota.isPending;
  const inSettings = props.inSettings === true;

  if (isLoading || isError) {
    return (
      <SourcesSection
        inSettings={inSettings}
        label={props.label ?? "AI sources"}
        testId="ai-sources-list-section"
      >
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

  const renderRow = (source: AISource, index: number) => (
    <AccountRow
      key={source.id}
      source={source}
      nowMs={nowMs}
      computers={computers}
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
  );

  const renderRail = (rail: AISourceRail) => {
    const copy = RAIL_COPY[rail];
    const list = byRail[rail];
    const extra = rail === "api" ? (props.unoAiRow ?? null) : null;
    const onAdd = props.onAdd;
    return (
      <SourcesSection
        inSettings={inSettings}
        label={copy.label}
        testId={`ai-rail-${rail}`}
        aside={
          <RailAside
            note={copy.note}
            action={copy.action}
            testId={`ai-rail-${rail}-add`}
            onAction={onAdd ? () => onAdd(rail) : undefined}
          />
        }
      >
        <RailIntro>{copy.intro}</RailIntro>
        {extra}
        {list.length === 0 && extra === null ? (
          <Uno2Row
            testId={`ai-rail-${rail}-empty`}
            title={copy.emptyTitle}
            trailing={
              onAdd ? <TextAction onClick={() => onAdd(rail)}>{copy.action}</TextAction> : null
            }
          />
        ) : (
          list.map(renderRow)
        )}
      </SourcesSection>
    );
  };

  return (
    <div
      className={cn("flex flex-col", inSettings ? "gap-8" : "gap-9")}
      data-testid="ai-sources-list-section"
    >
      {renderRail("api")}
      {renderRail("subscription")}
    </div>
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
  const [addRail, setAddRail] = useState<AISourceRail>("api");
  const openAdd = (rail: AISourceRail) => {
    setAddRail(rail);
    setAddOpen(true);
  };

  return (
    <Uno2Page
      testId="ai-sources-view"
      overlay={<AddAISourceDialog open={addOpen} initialRail={addRail} onOpenChange={setAddOpen} />}
    >
      <Uno2PageHeader
        title="AI"
        description="Connect your accounts once and use them across every bot and computer."
        action={
          <QuietButton onClick={() => openAdd("api")} data-testid="add-ai-source-btn">
            <PlusIcon />
            Add source
          </QuietButton>
        }
      />
      <AISourcesAccountsSection onAdd={openAdd} />
      <AISourcesRoutingSection />
    </Uno2Page>
  );
}
