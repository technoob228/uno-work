/**
 * Uno Work 2.0 handover screen: one screen, one primary action.
 *
 * Replaces the heavy 4-step wizard when moving existing work into Uno Work 2.0:
 * - AI gate (`StepConnectAi`) when no AI source is ready yet.
 * - Start: what to read (Uno Work chats on by default, local CLI sessions off).
 * - Scanning: live counters while chats are read and matched to bots.
 * - Review: bot cards, the chats to hand over (all rows for ≤ 5, a disclosure
 *   with filters above that) and one primary button.
 * - Applying: journaled, idempotent apply, then the main bot opens.
 *
 * No colored side stripes; light and dark themes use tokens only.
 *
 * @module components/onboarding/v2/HandoverScreen
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  AlertCircleIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  LockIcon,
  RefreshCwIcon,
  SparklesIcon,
  WifiOffIcon,
  XIcon,
} from "lucide-react";
import { useMemo } from "react";

import { aiHoursSummary } from "../../../account/aiHours";
import { useUpdateSettings } from "../../../hooks/useSettings";
import { updateAutomation } from "../../../lib/automationsApi";
import { cn } from "../../../lib/utils";
import { useVisibleComputers } from "../../../uno2/baseHosts";
import { setupComputers } from "../../../uno2/onboarding/newBotComputers";
import {
  NewBotsComputers,
  type OwnComputersGrant,
  useOwnComputersGrant,
} from "../../uno2/OwnComputersChoice";
import {
  findHandoverBotNameConflicts,
  type HandoverApplyProgress,
  type HandoverBotNameConflict,
  type HandoverSelections,
  resolveEffectiveDealMode,
} from "../../../uno2/onboarding/handoverApply";
import type { BotProfile } from "../../../uno2/types";
import type {
  HandoverBotProposal,
  HandoverDeal,
  HandoverDealMode,
  HandoverOfflineComputer,
  HandoverPlan,
} from "../../../uno2/onboarding/handoverTypes";
import { canContinueFromAiStep } from "../../../uno2/onboarding/useOnboardingWizard";
import { useAccountAiSetup } from "../../../uno2/useAiSetup";
import { uno2QueryKeys, useFluidBots } from "../../../uno2/useUno2Data";
import { UnoIcon } from "../../Icons";
import { AUTOMATIONS_KEY } from "../../automations/useAutomations";
import { accountReachable, balanceQuery, subscriptionQuery } from "../../myuno/myUnoQueries";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../ui/select";
import { Spinner } from "../../ui/spinner";
import {
  BotMonogram,
  PrimaryButton,
  QuietButton,
  TextAction,
  Uno2Row,
  Uno2Section,
} from "../../uno2/uno2Layout";
import { StepConnectAi, type StepConnectAiReadiness } from "./StepConnectAi";
import {
  type HandoverDealsFilter,
  type HandoverFlowPhase,
  type HandoverScanLiveState,
  useHandoverFlow,
} from "./useHandoverFlow";

const SMALL_DEALS_THRESHOLD = 5;

export const HANDOVER_MODE_LABELS: Readonly<Record<HandoverDealMode, string>> = {
  takeover: "Bot continues",
  drain_and_close: "Finish, then close",
  restart_fresh: "Start a fresh task",
  ignore: "Keep with me",
};

const ALL_DEAL_MODES: readonly HandoverDealMode[] = [
  "takeover",
  "drain_and_close",
  "restart_fresh",
  "ignore",
];

const CLI_DEAL_MODES: readonly HandoverDealMode[] = ["restart_fresh", "ignore"];

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

export function formatHandoverSummaryLine(input: {
  readonly projectBotsCount: number;
  readonly toHandover: number;
  readonly toIgnore: number;
}): string {
  const { projectBotsCount, toHandover, toIgnore } = input;
  const botsPart =
    projectBotsCount > 0
      ? `Main bot + ${plural(projectBotsCount, "project bot", "project bots")}`
      : "Main bot";
  return `${botsPart} · ${plural(toHandover, "chat", "chats")} to hand over · ${toIgnore} stay with you`;
}

export function formatOfflineComputerLine(computer: Pick<HandoverOfflineComputer, "name">): string {
  return `${computer.name} is offline. Its chats will be picked up when it’s back.`;
}

export function formatScanLiveLine(scan: Pick<HandoverScanLiveState, "activeCount" | "projectsCount">): string {
  return `Found ${plural(scan.activeCount, "open chat", "open chats")} in ${plural(scan.projectsCount, "project", "projects")}. Matching them to bots…`;
}

export function filterHandoverDeals(
  deals: readonly HandoverDeal[],
  filter: HandoverDealsFilter,
): readonly HandoverDeal[] {
  if (filter === "waiting_human") {
    return deals.filter((d) => d.state === "waiting_human");
  }
  if (filter === "active") {
    return deals.filter(
      (d) => d.state === "active" || d.state === "finishing" || d.state === "bloated",
    );
  }
  return deals;
}

function dealStateLabel(deal: HandoverDeal): string | null {
  switch (deal.state) {
    case "waiting_human":
      return "Needs you";
    case "active":
      return "Active";
    case "finishing":
      return "Finishing";
    case "bloated":
      return "Long chat";
    case "idle_unfinished":
      return "Unfinished";
    case "active_in_terminal":
      return "Open in terminal";
    case "done":
      return "Done";
    default:
      return null;
  }
}

/**
 * Builds the `disableLegacyAutomation` handler for live handover apply:
 * toggles migrated 1.x automations to `enabled: false` (never deletes them)
 * and throws a descriptive error when the machine is offline or unreachable so
 * `applyHandoverPlan` records a calm warning instead of failing handover.
 */
export function createLegacyAutomationDisabler(
  updateFn: typeof updateAutomation = updateAutomation,
) {
  return async (input: {
    readonly automationId: string;
    readonly environmentId?: import("@t3tools/contracts").EnvironmentId | undefined;
    readonly title?: string | undefined;
    readonly computerName?: string | undefined;
  }): Promise<void> => {
    const { automationId, environmentId, computerName } = input;
    if (!environmentId) {
      throw new Error(
        `${computerName ?? "The computer"} is offline. Turn this automation off by hand when it’s back.`,
      );
    }
    const trimmed = automationId.trim();
    const numericId = /^\d{1,12}$/.test(trimmed) ? Number(trimmed) : 0;
    if (!(numericId > 0)) {
      throw new Error(`Invalid automation id (${automationId})`);
    }
    await updateFn({
      environmentId,
      id: numericId,
      patch: { enabled: false },
    });
  };
}


const CHIP = "rounded-full border border-border bg-muted/40 px-2 py-0.5 text-2xs font-medium text-muted-foreground";

function BotCard(props: {
  readonly bot: HandoverBotProposal;
  readonly editedName: string;
  readonly nameConflict?: HandoverBotNameConflict | undefined;
  readonly onRename: (name: string) => void;
}) {
  const { bot, editedName, nameConflict, onRename } = props;
  const highlights = bot.top_highlights.slice(0, 3);
  const displayName = bot.is_existing ? bot.name : editedName || bot.name;
  const meta = [
    ...bot.projects,
    plural(bot.active_count, "active chat", "active chats"),
    bot.waiting_count > 0 ? `${bot.waiting_count} need${bot.waiting_count === 1 ? "s" : ""} you` : null,
  ].filter(Boolean);

  return (
    <div
      data-testid={`handover-bot-card-${bot.bot_key}`}
      className={cn(
        "flex min-w-0 items-start gap-3 px-4 py-3.5",
        nameConflict && "bg-destructive/5",
      )}
    >
        <BotMonogram name={displayName} size="md" className="mt-0.5" />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            {bot.is_existing ? (
              <span
                data-testid={`handover-bot-name-${bot.bot_key}`}
                className="min-w-0 truncate text-sm font-semibold text-foreground"
              >
                {bot.name}
              </span>
            ) : (
              <input
                type="text"
                aria-label={`Name for ${bot.name}`}
                title="Rename"
                aria-invalid={nameConflict ? true : undefined}
                data-testid={`handover-bot-name-input-${bot.bot_key}`}
                value={editedName}
                onChange={(event) => onRename(event.target.value)}
                className={cn(
                  "-mx-1.5 min-w-0 flex-1 appearance-none rounded-md border-0 bg-transparent px-1.5 py-0.5 text-sm font-semibold text-foreground shadow-none outline-hidden ring-0 transition-colors hover:bg-muted/60 focus:bg-muted/60",
                  nameConflict && "bg-destructive/10 text-destructive",
                )}
              />
            )}
            {bot.is_main ? (
              <span className="shrink-0 rounded-full bg-primary/10 px-2 py-0.5 text-2xs font-medium text-primary">
                Main
              </span>
            ) : null}
            {bot.is_existing ? (
              <span data-testid={`handover-bot-existing-badge-${bot.bot_key}`} className={cn(CHIP, "shrink-0")}>
                Already yours
              </span>
            ) : null}
          </div>
          {nameConflict ? (
            <p
              role="alert"
              data-testid={`handover-bot-name-error-${bot.bot_key}`}
              className="mt-1 text-2xs font-medium text-destructive"
            >
              {nameConflict.message}
            </p>
          ) : null}
          {bot.role_summary ? (
            <p className="mt-0.5 text-xs leading-snug text-muted-foreground">{bot.role_summary}</p>
          ) : null}
          <p className="mt-1 text-2xs tabular-nums text-muted-foreground">{meta.join(" · ")}</p>


      {highlights.length > 0 ? (
        <ul
          className="mt-2 flex flex-col gap-1 text-xs text-foreground"
          data-testid={`handover-bot-highlights-${bot.bot_key}`}
        >
          {highlights.map((line) => (
            <li key={`${bot.bot_key}-hl-${line}`} className="flex items-start gap-2">
              <span aria-hidden className="mt-1.5 size-1 shrink-0 rounded-full bg-muted-foreground/60" />
              <span className="min-w-0 leading-snug">{line}</span>
            </li>
          ))}
        </ul>
      ) : null}
        </div>
    </div>
  );
}

function DealRow(props: {
  readonly deal: HandoverDeal;
  readonly botName: string;
  readonly effectiveMode: HandoverDealMode;
  readonly onToggleIncluded: (included: boolean) => void;
  readonly onChangeMode: (mode: HandoverDealMode) => void;
}) {
  const { deal, botName, effectiveMode, onToggleIncluded, onChangeMode } = props;
  const locked = deal.agents_closed;
  const included = !locked && effectiveMode !== "ignore";
  const modes = deal.source_kind === "cli_session" ? CLI_DEAL_MODES : ALL_DEAL_MODES;
  const stateBadge = dealStateLabel(deal);
  const detail = deal.waiting_for ? `Waiting on: ${deal.waiting_for}` : deal.last_result || deal.goal;

  return (
    <div
      data-testid={`handover-deal-row-${deal.deal_id}`}
      className={cn(
        "flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4",
        (locked || !included) && "text-muted-foreground",
      )}
    >
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <input
          type="checkbox"
          aria-label={`Hand over ${deal.title}`}
          data-testid={`handover-deal-checkbox-${deal.deal_id}`}
          checked={included}
          disabled={locked}
          onChange={(event) => onToggleIncluded(event.target.checked)}
          className="mt-0.5 size-4 shrink-0 cursor-pointer rounded border-border accent-primary disabled:cursor-not-allowed"
        />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <span
              className={cn(
                "min-w-0 truncate text-sm font-medium",
                included ? "text-foreground" : "text-muted-foreground",
              )}
            >
              {deal.title}
            </span>
            {stateBadge ? (
              <span
                className={cn(
                  "shrink-0 rounded-full px-2 py-0.5 text-2xs font-medium",
                  deal.state === "waiting_human"
                    ? "bg-warning/15 text-foreground"
                    : "bg-muted/60 text-muted-foreground",
                )}
              >
                {stateBadge}
              </span>
            ) : null}
            {locked ? (
              <span
                data-testid={`handover-deal-agents-closed-${deal.deal_id}`}
                className="inline-flex shrink-0 items-center gap-1 text-2xs text-muted-foreground"
              >
                <LockIcon aria-hidden className="size-3" />
                Private
              </span>
            ) : null}
          </div>
          <p className="mt-0.5 truncate text-xs text-muted-foreground">
            {[
              deal.source_kind === "cli_session" ? (deal.cli_provider ?? "Terminal") : null,
              deal.project_name || null,
              botName,
              detail || null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
      </div>

      <div className="flex shrink-0 items-center pl-7 sm:pl-0">
        <Select
          value={locked ? "ignore" : effectiveMode}
          disabled={locked}
          onValueChange={(value) => {
            if (typeof value === "string") {
              onChangeMode(value as HandoverDealMode);
            }
          }}
        >
          <SelectTrigger
            size="sm"
            aria-label={`What happens to ${deal.title}`}
            data-testid={`handover-deal-mode-${deal.deal_id}`}
            className="w-40 text-xs"
          >
            <SelectValue>{HANDOVER_MODE_LABELS[locked ? "ignore" : effectiveMode]}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end">
            {modes.map((m) => (
              <SelectItem key={m} value={m}>
                {HANDOVER_MODE_LABELS[m]}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>
    </div>
  );
}

export interface HandoverScreenViewProps {
  readonly rerun?: boolean | undefined;
  readonly phase: HandoverFlowPhase;
  readonly aiReadiness: StepConnectAiReadiness;
  readonly includeUnoChats: boolean;
  readonly includeCliHistory: boolean;
  readonly scanState: HandoverScanLiveState;
  readonly plan: HandoverPlan | null;
  readonly selections: HandoverSelections | null;
  readonly existingBots?: readonly Pick<BotProfile, "id" | "name">[] | undefined;
  readonly dealsExpanded: boolean;
  readonly dealsFilter: HandoverDealsFilter;
  readonly applyProgress: HandoverApplyProgress | null;
  readonly applyError: string | null;
  readonly onChangeIncludeUnoChats: (value: boolean) => void;
  readonly onChangeIncludeCliHistory: (value: boolean) => void;
  readonly onContinueFromAi: () => void;
  readonly onStartScan: () => void;
  readonly onToggleDealsExpanded: () => void;
  /** The person's own computers the new bots get, each with one press to take it off. */
  readonly ownComputers?: Pick<OwnComputersGrant, "computers" | "off" | "setOff"> | undefined;
  readonly onChangeDealsFilter: (filter: HandoverDealsFilter) => void;
  readonly onToggleDealIncluded: (dealId: string, included: boolean) => void;
  readonly onChangeDealMode: (dealId: string, mode: HandoverDealMode) => void;
  readonly onRenameNewBot: (botKey: string, name: string) => void;
  readonly onApply: () => void;
  readonly onSwitchToClassic: () => void;
  readonly onExit: () => void;
}


function OfflineNotice(props: { readonly computers: readonly HandoverOfflineComputer[] }) {
  if (props.computers.length === 0) return null;
  return (
    <div
      data-testid="handover-offline-notice"
      className="flex flex-col gap-1.5 rounded-xl bg-muted/50 px-4 py-3 text-xs text-muted-foreground"
    >
      {props.computers.map((comp) => (
        <div key={comp.environment_id ?? comp.computer_id ?? comp.name} className="flex items-center gap-2">
          <WifiOffIcon aria-hidden className="size-3.5 shrink-0" />
          <span>{formatOfflineComputerLine(comp)}</span>
        </div>
      ))}
    </div>
  );
}

function ScanStat(props: { readonly label: string; readonly value: string; readonly testId?: string }) {
  return (
    <div className="min-w-0">
      <div className="text-2xs text-muted-foreground">{props.label}</div>
      <div className="mt-0.5 text-lg font-semibold tabular-nums text-foreground" data-testid={props.testId}>
        {props.value}
      </div>
    </div>
  );
}

export function HandoverScreenView(props: HandoverScreenViewProps) {
  const {
    rerun = false,
    phase,
    aiReadiness,
    includeUnoChats,
    includeCliHistory,
    scanState,
    plan,
    selections,
    existingBots = [],
    dealsExpanded,
    dealsFilter,
    applyProgress,
    applyError,
  } = props;

  const botNameConflicts = useMemo(
    () =>
      plan && selections
        ? findHandoverBotNameConflicts({ plan, selections, existingBots })
        : {},
    [existingBots, plan, selections],
  );
  const hasBotNameConflicts = Object.keys(botNameConflicts).length > 0;

  const botNameByKey = useMemo(() => {
    const map = new Map<string, string>();
    if (!plan) return map;
    for (const bot of plan.bots) {
      const edited = !bot.is_existing ? selections?.bots[bot.bot_key]?.name?.trim() : "";
      map.set(bot.bot_key, edited || bot.name);
    }
    return map;
  }, [plan, selections]);

  const effectiveSummary = useMemo(() => {
    if (!plan || !selections) {
      return { projectBotsCount: 0, toHandover: 0, toIgnore: 0, waitingCount: 0, activeCount: 0 };
    }
    let toHandover = 0;
    let toIgnore = 0;
    let waitingCount = 0;
    let activeCount = 0;
    for (const deal of plan.deals) {
      const mode = resolveEffectiveDealMode(deal, selections.deals[deal.deal_id]);
      if (mode === "ignore") toIgnore += 1;
      else toHandover += 1;
      if (deal.state === "waiting_human") waitingCount += 1;
      if (deal.state === "active" || deal.state === "finishing" || deal.state === "bloated") {
        activeCount += 1;
      }
    }
    const projectBotsCount = plan.bots.filter((b) => !b.is_main).length;
    return { projectBotsCount, toHandover, toIgnore, waitingCount, activeCount };
  }, [plan, selections]);

  const totalDeals = plan?.deals.length ?? 0;
  const isSmallWorkload = totalDeals > 0 && totalDeals <= SMALL_DEALS_THRESHOLD;
  const filteredDeals = useMemo(
    () => (plan ? filterHandoverDeals(plan.deals, dealsFilter) : []),
    [dealsFilter, plan],
  );

  const offlineComputers =
    phase === "review" && plan
      ? plan.summary.offline_computers
      : scanState.offlineComputers;

  const renderDeal = (deal: HandoverDeal) => (
    <DealRow
      key={deal.deal_id}
      deal={deal}
      botName={botNameByKey.get(deal.assigned_bot_key) ?? "Main bot"}
      effectiveMode={resolveEffectiveDealMode(deal, selections?.deals[deal.deal_id])}
      onToggleIncluded={(inc) => props.onToggleDealIncluded(deal.deal_id, inc)}
      onChangeMode={(mode) => props.onChangeDealMode(deal.deal_id, mode)}
    />
  );

  return (
    <div
      className="flex h-dvh min-h-0 flex-col bg-background text-foreground"
      data-testid="handover-screen"
    >
      <header className="shrink-0 border-b border-border bg-background/95 px-4 py-3 backdrop-blur-sm sm:px-6">
        <div className="mx-auto flex w-full max-w-3xl items-center justify-between gap-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="grid size-7 shrink-0 place-items-center rounded-lg border border-border bg-card">
              <UnoIcon className="size-4" />
            </span>
            <span className="truncate text-sm font-semibold tracking-tight text-foreground">
              Hand over your work
            </span>
          </div>
          <TextAction onClick={props.onExit} data-testid="handover-exit-btn" className="text-xs">
            <XIcon />
            <span>{rerun ? "Close" : "Skip"}</span>
          </TextAction>
        </div>
      </header>

      <main className="min-h-0 flex-1 overflow-y-auto px-4 py-8 sm:px-6 sm:py-10">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
          {phase === "ai" ? (
            <div className="flex flex-col gap-6" data-testid="handover-step-ai">
              <StepConnectAi readiness={aiReadiness} />
              <div className="flex items-center justify-end gap-3">
                <PrimaryButton
                  disabled={!aiReadiness.canContinue}
                  onClick={props.onContinueFromAi}
                  data-testid="handover-ai-continue-btn"
                >
                  Continue
                </PrimaryButton>
              </div>
            </div>
          ) : null}

          {phase === "start" ? (
            <div className="flex flex-col gap-6" data-testid="handover-step-start">
              <div>
                <h1 className="text-xl font-semibold tracking-tight text-foreground">
                  Hand your current work to bots
                </h1>
                <p className="mt-1.5 max-w-xl text-sm text-muted-foreground">
                  Uno reads your open chats, groups them by project and suggests a bot for each.
                  Nothing changes until you confirm.
                  {rerun ? " Your current bots stay as they are." : ""}
                </p>
              </div>

              <Uno2Section label="What to read" testId="handover-start-options">
                <Uno2Row
                  title="Uno Work chats"
                  description="Open and recent chats on your computers. Read-only, secrets are left out."
                  trailing={
                    <input
                      type="checkbox"
                      aria-label="Read Uno Work chats"
                      data-testid="handover-toggle-uno-chats"
                      checked={includeUnoChats}
                      onChange={(event) => props.onChangeIncludeUnoChats(event.target.checked)}
                      className="size-4 cursor-pointer rounded border-border accent-primary"
                    />
                  }
                />
                <Uno2Row
                  title="Terminal sessions"
                  description="Claude Code, Codex, Antigravity and Gemini CLI from the last 14 days. Read-only."
                  trailing={
                    <input
                      type="checkbox"
                      aria-label="Read terminal sessions"
                      data-testid="handover-toggle-cli-history"
                      checked={includeCliHistory}
                      onChange={(event) => props.onChangeIncludeCliHistory(event.target.checked)}
                      className="size-4 cursor-pointer rounded border-border accent-primary"
                    />
                  }
                />
              </Uno2Section>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <TextAction
                  onClick={props.onSwitchToClassic}
                  data-testid="handover-start-classic-btn"
                  className="text-xs"
                >
                  Start from scratch instead
                </TextAction>
                <PrimaryButton
                  disabled={!includeUnoChats && !includeCliHistory}
                  onClick={props.onStartScan}
                  data-testid="handover-start-btn"
                >
                  <SparklesIcon />
                  Find my work
                </PrimaryButton>
              </div>
            </div>
          ) : null}

          {phase === "scanning" ? (
            <div className="flex flex-col gap-4" data-testid="handover-step-scanning">
              <div className="rounded-xl border border-border bg-card p-5">
                <div className="flex items-start gap-3">
                  {scanState.error ? (
                    <AlertCircleIcon className="mt-0.5 size-5 shrink-0 text-destructive" />
                  ) : (
                    <Spinner className="mt-0.5 size-5 shrink-0 text-primary" />
                  )}
                  <div className="min-w-0 flex-1">
                    <h2 className="text-base font-semibold text-foreground">
                      {scanState.error ? "Couldn’t finish reading your chats" : "Reading your chats"}
                    </h2>
                    <p
                      className="mt-1 text-sm text-muted-foreground"
                      data-testid="handover-scan-live-line"
                    >
                      {scanState.error ?? formatScanLiveLine(scanState)}
                    </p>
                  </div>
                </div>

                {!scanState.error ? (
                  <div className="mt-5 grid grid-cols-3 gap-4 border-t border-border pt-4 pl-8">
                    <ScanStat label="Chats" value={String(scanState.activeCount)} testId="handover-scan-active-count" />
                    <ScanStat label="Projects" value={String(scanState.projectsCount)} testId="handover-scan-projects-count" />
                    <ScanStat
                      label="Computers"
                      value={`${scanState.completedComputers} of ${Math.max(1, scanState.totalComputers)}`}
                    />
                  </div>
                ) : (
                  <div className="mt-4 flex flex-wrap items-center gap-2 pl-8">
                    <PrimaryButton onClick={props.onStartScan} data-testid="handover-retry-scan-btn">
                      <RefreshCwIcon />
                      Try again
                    </PrimaryButton>
                    <QuietButton onClick={props.onSwitchToClassic}>Start from scratch</QuietButton>
                  </div>
                )}
              </div>
              <OfflineNotice computers={offlineComputers} />
            </div>
          ) : null}

          {(phase === "review" || phase === "applying") && plan && selections ? (
            <div className="flex flex-col gap-6" data-testid="handover-step-review">
              <div className="flex flex-col gap-1.5">
                <h1 className="text-xl font-semibold tracking-tight text-foreground">
                  Your bots are ready to take over
                </h1>
                <p data-testid="handover-summary-line" className="text-sm text-muted-foreground">
                  {formatHandoverSummaryLine({
                    projectBotsCount: effectiveSummary.projectBotsCount,
                    toHandover: effectiveSummary.toHandover,
                    toIgnore: effectiveSummary.toIgnore,
                  })}
                  {plan.summary.skipped_history_count > 0
                    ? `. ${plan.summary.skipped_history_count} older chats stay in history.`
                    : ""}
                </p>
              </div>

              <OfflineNotice computers={offlineComputers} />

              {applyError ? (
                <div
                  role="alert"
                  data-testid="handover-apply-error"
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-xs text-foreground"
                >
                  <div className="flex items-center gap-2">
                    <AlertCircleIcon className="size-4 shrink-0 text-destructive" />
                    <span>{applyError}</span>
                  </div>
                  <QuietButton onClick={props.onApply} data-testid="handover-retry-apply-btn">
                    <RefreshCwIcon />
                    Try again
                  </QuietButton>
                </div>
              ) : null}

              {phase === "applying" && applyProgress ? (
                <div
                  data-testid="handover-apply-progress"
                  className="flex items-center gap-3 rounded-xl border border-border bg-card px-4 py-3 text-sm text-foreground"
                >
                  <Spinner className="size-4 shrink-0 text-primary" />
                  <span className="min-w-0 flex-1 truncate">{applyProgress.label}</span>
                  <span className="text-xs tabular-nums text-muted-foreground">
                    {applyProgress.completed} of {applyProgress.total}
                  </span>
                </div>
              ) : null}

              {props.ownComputers && plan.bots.some((bot) => !bot.is_existing) ? (
                <NewBotsComputers grant={props.ownComputers} disabled={phase === "applying"} />
              ) : null}

              <Uno2Section label={`Bots (${plan.bots.length})`} testId="handover-bot-cards">
                  {plan.bots.map((bot) => (
                    <BotCard
                      key={bot.bot_key}
                      bot={bot}
                      editedName={selections.bots[bot.bot_key]?.name ?? bot.name}
                      nameConflict={botNameConflicts[bot.bot_key]}
                      onRename={(name) => props.onRenameNewBot(bot.bot_key, name)}
                    />
                  ))}
              </Uno2Section>

              {totalDeals === 0 ? (
                <div
                  data-testid="handover-empty-deals"
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-4 text-sm text-muted-foreground"
                >
                  <span>No open chats to hand over. You can set up 2.0 from scratch.</span>
                  <QuietButton onClick={props.onSwitchToClassic}>Start from scratch</QuietButton>
                </div>
              ) : isSmallWorkload ? (
                <Uno2Section label={`Chats (${totalDeals})`} testId="handover-compact-deals-list">
                  {plan.deals.map(renderDeal)}
                </Uno2Section>
              ) : (
                <div className="flex flex-col gap-3" data-testid="handover-deals-disclosure">
                  <button
                    type="button"
                    aria-expanded={dealsExpanded}
                    onClick={props.onToggleDealsExpanded}
                    data-testid="handover-expand-deals-btn"
                    className="inline-flex w-fit cursor-pointer items-center gap-1.5 rounded-lg px-1 py-1 text-sm font-medium text-foreground transition-colors hover:text-primary"
                  >
                    {dealsExpanded ? (
                      <ChevronDownIcon aria-hidden className="size-4" />
                    ) : (
                      <ChevronRightIcon aria-hidden className="size-4" />
                    )}
                    <span>Review all {totalDeals} chats</span>
                  </button>

                  {dealsExpanded ? (
                    <div className="flex flex-col gap-3" data-testid="handover-expanded-deals-panel">
                      <div
                        role="tablist"
                        aria-label="Filter chats"
                        data-testid="handover-deals-filter"
                        className="inline-flex w-fit items-center gap-1 rounded-lg bg-muted/50 p-1"
                      >
                        {(
                          [
                            { id: "all", label: `All (${totalDeals})` },
                            { id: "waiting_human", label: `Need you (${effectiveSummary.waitingCount})` },
                            { id: "active", label: `Active (${effectiveSummary.activeCount})` },
                          ] as const
                        ).map((tab) => {
                          const selected = dealsFilter === tab.id;
                          return (
                            <button
                              key={tab.id}
                              type="button"
                              role="tab"
                              aria-selected={selected}
                              data-testid={`handover-filter-${tab.id}`}
                              onClick={() => props.onChangeDealsFilter(tab.id)}
                              className={cn(
                                "cursor-pointer rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                                selected
                                  ? "bg-background text-foreground shadow-xs"
                                  : "text-muted-foreground hover:text-foreground",
                              )}
                            >
                              {tab.label}
                            </button>
                          );
                        })}
                      </div>

                      <Uno2Section label={`Chats (${filteredDeals.length})`} testId="handover-expanded-deals-list">
                        {filteredDeals.length > 0 ? (
                          filteredDeals.map(renderDeal)
                        ) : (
                          <div className="px-4 py-4 text-xs text-muted-foreground">Nothing here.</div>
                        )}
                      </Uno2Section>
                    </div>
                  ) : null}
                </div>
              )}

            </div>
          ) : null}
        </div>
      </main>
      {(phase === "review" || phase === "applying") && plan && selections ? (
              <footer className="shrink-0 border-t border-border bg-background px-4 py-3 sm:px-6">
<div className="mx-auto flex w-full max-w-3xl flex-wrap items-center justify-between gap-3">
                <span className="text-xs text-muted-foreground">
                  {hasBotNameConflicts
                    ? "Two bots have the same name. Rename one to continue."
                    : "You can take any chat back from its header."}
                </span>
                <PrimaryButton
                  disabled={phase === "applying" || hasBotNameConflicts}
                  onClick={props.onApply}
                  data-testid="handover-submit-btn"
                >
                  {phase === "applying"
                    ? "Handing over…"
                    : effectiveSummary.toHandover > 0
                      ? `Hand over ${plural(effectiveSummary.toHandover, "chat", "chats")}`
                      : "Continue"}
                </PrimaryButton>
</div>
</footer>
      ) : null}
    </div>
  );
}

export function HandoverScreen(props: {
  readonly rerun?: boolean | undefined;
  readonly onSwitchToClassic: () => void;
}) {
  const rerun = props.rerun === true;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { updateSettings } = useUpdateSettings();

  const reachable = accountReachable();
  const subscription = useQuery({ ...subscriptionQuery(), enabled: reachable }).data ?? null;
  const balance = useQuery({ ...balanceQuery(), enabled: reachable }).data ?? null;
  const aiAccount = useAccountAiSetup();
  const computers = useVisibleComputers();
  const { data: existingBots } = useFluidBots();

  const hours = aiHoursSummary({ subscription, balance });
  const unoAiReady = Boolean(
    hours !== null ||
      (balance && (balance.balanceUsd > 0 || balance.aiBalanceUsd > 0)) ||
      subscription?.status === "active" ||
      subscription?.status === "trialing" ||
      !reachable,
  );
  const readyPlansCount = aiAccount.yourAi.plans.filter((p) => p.state === "ready").length;
  const readyKeysCount = aiAccount.yourAi.keys.filter((k) => k.state === "ready").length;
  const aiCanContinue = canContinueFromAiStep({
    unoAiReady,
    readyPlansCount,
    readyKeysCount,
  });

  const connectedAiSources = useMemo(() => {
    const sources: string[] = [];
    if (unoAiReady) sources.push("uno-ai");
    for (const plan of aiAccount.yourAi.plans) {
      if (plan.state !== "ready") continue;
      const id = plan.sourceId ?? plan.key;
      if (id && !sources.includes(id)) sources.push(id);
    }
    return sources;
  }, [aiAccount.yourAi.plans, unoAiReady]);

  const disableLegacyAutomation = useMemo(() => createLegacyAutomationDisabler(), []);

  const ownGrant = useOwnComputersGrant();
  const flow = useHandoverFlow({
    newBotComputers: setupComputers(computers, ownGrant.computers, ownGrant.off),
    aiCanContinue,
    computers,
    existingBots: existingBots ?? [],
    connectedAiSources,
    applyDeps: {
      disableLegacyAutomation,
      completeOnboardingSettings: async () => {
        await updateSettings({ onboardingCompleted: true, machineOnboarded: true });
      },
    },
    onApplied: (result) => {
      void queryClient.invalidateQueries({ queryKey: uno2QueryKeys.bots });
      void queryClient.invalidateQueries({ queryKey: AUTOMATIONS_KEY });
      void navigate({
        to: "/bots/$botId",
        params: { botId: result.mainBotId },
        replace: true,
      });
    },
  });

  const handleExit = () => {
    if (!rerun) {
      void updateSettings({ onboardingCompleted: true, machineOnboarded: true });
    }
    void navigate({ to: "/", replace: true });
  };

  return (
    <HandoverScreenView
      rerun={rerun}
      phase={flow.phase}
      aiReadiness={{
        unoAiReady,
        readyPlansCount,
        readyKeysCount,
        canContinue: aiCanContinue,
      }}
      includeUnoChats={flow.includeUnoChats}
      includeCliHistory={flow.includeCliHistory}
      scanState={flow.scanState}
      plan={flow.plan}
      selections={flow.selections}
      existingBots={existingBots ?? []}
      ownComputers={ownGrant}
      dealsExpanded={flow.dealsExpanded}
      dealsFilter={flow.dealsFilter}
      applyProgress={flow.applyProgress}
      applyError={flow.applyError}
      onChangeIncludeUnoChats={flow.setIncludeUnoChats}
      onChangeIncludeCliHistory={flow.setIncludeCliHistory}
      onContinueFromAi={() => flow.setPhase("start")}
      onStartScan={() => void flow.startScan()}
      onToggleDealsExpanded={() => flow.setDealsExpanded((prev) => !prev)}
      onChangeDealsFilter={flow.setDealsFilter}
      onToggleDealIncluded={flow.toggleDealIncluded}
      onChangeDealMode={flow.setDealMode}
      onRenameNewBot={flow.renameNewBot}
      onApply={() => void flow.applyHandover()}
      onSwitchToClassic={props.onSwitchToClassic}
      onExit={handleExit}
    />
  );
}
