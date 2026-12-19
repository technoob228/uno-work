/**
 * Uno Work 2.0 Handover Screen ("Приёмка дел" — один экран, одна кнопка).
 *
 * Replaces the heavy 4-step wizard when transitioning into Uno Work 2.0 with
 * existing work:
 * - Step 0: AI gate (`StepConnectAi` if needed) + opt-in toggles
 *           (Uno Work chats ON by default; local CLI sessions OFF by default).
 * - Step 1: Live background inventory + SSE plan counters without an empty spinner.
 * - Step 2: One compact handover screen:
 *           - Summary bar + quiet offline computer notice(s)
 *           - Compact bot cards (name, «уже есть» badge for existing bots, projects,
 *             counters, 1–3 top highlights)
 *           - ≤ 5 deals: all rows shown compactly right away
 *           - > 5 deals: full list collapsed under «Посмотреть и поправить список»
 *             with filters «Все / Ждут решения / Активные» and per-deal mode switch
 *           - One primary CTA: «Передать дела»
 * - Step 3: Safe journaled apply → opens chat with the Main Bot.
 *
 * Zero colored side stripes; Light & Dark theme ready.
 *
 * @module components/onboarding/v2/HandoverScreen
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  AlertCircleIcon,
  BotIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  LockIcon,
  RefreshCwIcon,
  SparklesIcon,
  TerminalIcon,
  WifiOffIcon,
  XIcon,
} from "lucide-react";
import { useMemo } from "react";

import { aiHoursSummary } from "../../../account/aiHours";
import { useUpdateSettings } from "../../../hooks/useSettings";
import { updateAutomation } from "../../../lib/automationsApi";
import { cn } from "../../../lib/utils";
import { useVisibleComputers } from "../../../uno2/baseHosts";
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
  takeover: "Веди как есть",
  drain_and_close: "Дай дойти и закрой",
  restart_fresh: "Возьми заново",
  ignore: "Не трогай",
};

const ALL_DEAL_MODES: readonly HandoverDealMode[] = [
  "takeover",
  "drain_and_close",
  "restart_fresh",
  "ignore",
];

const CLI_DEAL_MODES: readonly HandoverDealMode[] = ["restart_fresh", "ignore"];

function pluralRu(n: number, one: string, few: string, many: string): string {
  const abs = Math.abs(n) % 100;
  const last = abs % 10;
  if (abs > 10 && abs < 20) return many;
  if (last === 1) return one;
  if (last >= 2 && last <= 4) return few;
  return many;
}

export function formatHandoverSummaryLine(input: {
  readonly projectBotsCount: number;
  readonly toHandover: number;
  readonly toIgnore: number;
}): string {
  const { projectBotsCount, toHandover, toIgnore } = input;
  const botsPart =
    projectBotsCount > 0
      ? `Главный бот + ${projectBotsCount} ${pluralRu(projectBotsCount, "бот", "бота", "ботов")} по проектам`
      : "Главный бот";
  const handoverPart = `${toHandover} ${pluralRu(toHandover, "дело", "дела", "дел")} к передаче`;
  const ignorePart = `${toIgnore} не трогаем`;
  return `${botsPart} · ${handoverPart} · ${ignorePart}`;
}

export function formatOfflineComputerLine(computer: Pick<HandoverOfflineComputer, "name">): string {
  return `${computer.name} сейчас не в сети — его дела подхватим, когда появится`;
}

export function formatScanLiveLine(scan: Pick<HandoverScanLiveState, "activeCount" | "projectsCount">): string {
  return `Найдено ${scan.activeCount} активных дел в ${scan.projectsCount} проектах… разбираем цели и последние итоги… собираем команду ботов`;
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
      return "Ждёт решения";
    case "active":
      return "Активное";
    case "finishing":
      return "Завершается";
    case "bloated":
      return "Длинный чат";
    case "idle_unfinished":
      return "Незакрытый хвост";
    case "active_in_terminal":
      return "Открыта в терминале";
    case "done":
      return "Завершено";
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
        `машина «${computerName ?? "компьютер"}» сейчас не в сети — выключите автоматизацию вручную, когда она появится`,
      );
    }
    const trimmed = automationId.trim();
    const numericId = /^\d{1,12}$/.test(trimmed) ? Number(trimmed) : 0;
    if (!(numericId > 0)) {
      throw new Error(`некорректный идентификатор автоматизации (${automationId})`);
    }
    await updateFn({
      environmentId,
      id: numericId,
      patch: { enabled: false },
    });
  };
}

function BotCard(props: {
  readonly bot: HandoverBotProposal;
  readonly editedName: string;
  readonly nameConflict?: HandoverBotNameConflict | undefined;
  readonly onRename: (name: string) => void;
}) {
  const { bot, editedName, nameConflict, onRename } = props;
  const highlights = bot.top_highlights.slice(0, 3);

  return (
    <div
      data-testid={`handover-bot-card-${bot.bot_key}`}
      className={cn(
        "flex flex-col gap-3 rounded-xl border bg-card p-4 text-card-foreground",
        nameConflict ? "border-destructive/60" : "border-border",
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <span className="grid size-8 shrink-0 place-items-center rounded-lg border border-border bg-muted/40 text-foreground">
            <BotIcon aria-hidden className="size-4 text-primary" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              {bot.is_existing ? (
                <span
                  data-testid={`handover-bot-name-${bot.bot_key}`}
                  className="truncate text-sm font-semibold text-foreground"
                >
                  {bot.name}
                </span>
              ) : (
                <input
                  type="text"
                  aria-label={`Имя бота ${bot.name}`}
                  aria-invalid={nameConflict ? true : undefined}
                  data-testid={`handover-bot-name-input-${bot.bot_key}`}
                  value={editedName}
                  onChange={(event) => onRename(event.target.value)}
                  className={cn(
                    "min-w-0 max-w-56 rounded-md border bg-background px-2 py-0.5 text-sm font-semibold text-foreground outline-hidden transition-colors",
                    nameConflict
                      ? "border-destructive focus:border-destructive"
                      : "border-border focus:border-primary",
                  )}
                />
              )}
              {bot.is_main ? (
                <span className="rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-2xs font-medium text-primary">
                  Главный
                </span>
              ) : null}
              {bot.is_existing ? (
                <span
                  data-testid={`handover-bot-existing-badge-${bot.bot_key}`}
                  className="rounded-full border border-border bg-muted/60 px-2 py-0.5 text-2xs font-medium text-muted-foreground"
                >
                  уже есть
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
              <p className="mt-0.5 text-xs text-muted-foreground">{bot.role_summary}</p>
            ) : null}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 text-2xs text-muted-foreground">
          <span className="rounded-full border border-border bg-muted/40 px-2 py-0.5 tabular-nums">
            {bot.active_count} активных
          </span>
          {bot.waiting_count > 0 ? (
            <span className="rounded-full border border-warning/40 bg-warning/10 px-2 py-0.5 font-medium text-foreground tabular-nums">
              {bot.waiting_count} ждут решения
            </span>
          ) : (
            <span className="rounded-full border border-border bg-muted/40 px-2 py-0.5 tabular-nums">
              0 ждут решения
            </span>
          )}
          <span className="rounded-full border border-border bg-muted/40 px-2 py-0.5 tabular-nums">
            {bot.recent_memory_count} в памяти
          </span>
        </div>
      </div>

      {bot.projects.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5" data-testid={`handover-bot-projects-${bot.bot_key}`}>
          {bot.projects.map((project) => (
            <span
              key={project}
              className="rounded-md border border-border bg-muted/30 px-2 py-0.5 text-2xs font-medium text-foreground"
            >
              {project}
            </span>
          ))}
        </div>
      ) : null}

      {highlights.length > 0 ? (
        <ul
          className="flex flex-col gap-1 border-t border-border/70 pt-2.5 text-xs text-foreground"
          data-testid={`handover-bot-highlights-${bot.bot_key}`}
        >
          {highlights.map((line) => (
            <li key={`${bot.bot_key}-hl-${line}`} className="flex items-start gap-2">
              <span aria-hidden className="mt-1.5 size-1.5 shrink-0 rounded-full bg-primary/70" />
              <span className="min-w-0 leading-snug">{line}</span>
            </li>
          ))}
        </ul>
      ) : null}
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

  return (
    <div
      data-testid={`handover-deal-row-${deal.deal_id}`}
      className={cn(
        "flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between",
        locked && "bg-muted/30 opacity-80",
      )}
    >
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <input
          type="checkbox"
          aria-label={`Передать дело ${deal.title}`}
          data-testid={`handover-deal-checkbox-${deal.deal_id}`}
          checked={included}
          disabled={locked}
          onChange={(event) => onToggleIncluded(event.target.checked)}
          className="mt-1 size-4 shrink-0 cursor-pointer rounded border-border accent-primary disabled:cursor-not-allowed"
        />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="truncate text-sm font-medium text-foreground">{deal.title}</span>
            {deal.project_name ? (
              <span className="rounded-md border border-border bg-muted/40 px-1.5 py-0.5 text-2xs text-muted-foreground">
                {deal.project_name}
              </span>
            ) : null}
            {stateBadge ? (
              <span
                className={cn(
                  "rounded-full border px-1.5 py-0.5 text-2xs",
                  deal.state === "waiting_human"
                    ? "border-warning/40 bg-warning/10 font-medium text-foreground"
                    : "border-border bg-muted/30 text-muted-foreground",
                )}
              >
                {stateBadge}
              </span>
            ) : null}
            {locked ? (
              <span
                data-testid={`handover-deal-agents-closed-${deal.deal_id}`}
                className="inline-flex items-center gap-1 rounded-full border border-border bg-muted/60 px-2 py-0.5 text-2xs font-medium text-muted-foreground"
              >
                <LockIcon aria-hidden className="size-2.5" />
                закрыт от агентов
              </span>
            ) : null}
            {deal.source_kind === "cli_session" ? (
              <span className="inline-flex items-center gap-1 rounded-full border border-border bg-muted/40 px-1.5 py-0.5 text-2xs text-muted-foreground">
                <TerminalIcon aria-hidden className="size-2.5" />
                {deal.cli_provider ?? "CLI"}
              </span>
            ) : null}
          </div>
          <p className="mt-0.5 truncate text-xs text-muted-foreground">
            {deal.waiting_for
              ? `Ждёт: ${deal.waiting_for}`
              : deal.last_result || deal.goal}
            {" · "}
            {botName}
          </p>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2 pl-7 sm:pl-0">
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
            aria-label={`Режим передачи для ${deal.title}`}
            data-testid={`handover-deal-mode-${deal.deal_id}`}
            className="w-44 text-xs"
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
  readonly onChangeDealsFilter: (filter: HandoverDealsFilter) => void;
  readonly onToggleDealIncluded: (dealId: string, included: boolean) => void;
  readonly onChangeDealMode: (dealId: string, mode: HandoverDealMode) => void;
  readonly onRenameNewBot: (botKey: string, name: string) => void;
  readonly onApply: () => void;
  readonly onSwitchToClassic: () => void;
  readonly onExit: () => void;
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

  return (
    <div
      className="flex h-dvh min-h-0 flex-col bg-background text-foreground"
      data-testid="handover-screen"
    >
      {/* Top Bar */}
      <header className="shrink-0 border-b border-border bg-background/95 px-4 py-3 backdrop-blur-sm sm:px-6">
        <div className="mx-auto flex w-full max-w-4xl items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <span className="grid size-7 place-items-center rounded-lg border border-border bg-card">
              <UnoIcon className="size-4" />
            </span>
            <span className="text-sm font-semibold tracking-tight text-foreground">
              Приёмка дел · Uno Work 2.0
            </span>
            {rerun ? (
              <span className="rounded-full border border-border bg-muted/50 px-2 py-0.5 text-2xs text-muted-foreground">
                Существующие боты не перезаписываются
              </span>
            ) : null}
          </div>

          <div className="flex items-center gap-2">
            <TextAction
              onClick={props.onSwitchToClassic}
              data-testid="handover-blank-slate-btn"
              className="text-xs"
            >
              Начать с чистого листа
            </TextAction>
            <TextAction
              onClick={props.onExit}
              data-testid="handover-exit-btn"
              className="text-xs"
            >
              <XIcon />
              <span>{rerun ? "Закрыть" : "Пропустить"}</span>
            </TextAction>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-6 sm:py-8">
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
          {/* Step 0A: AI Connect Gate */}
          {phase === "ai" ? (
            <div className="flex flex-col gap-6" data-testid="handover-step-ai">
              <StepConnectAi readiness={aiReadiness} />
              <div className="flex items-center justify-end gap-3">
                <PrimaryButton
                  disabled={!aiReadiness.canContinue}
                  onClick={props.onContinueFromAi}
                  data-testid="handover-ai-continue-btn"
                >
                  Продолжить к описи дел
                </PrimaryButton>
              </div>
            </div>
          ) : null}

          {/* Step 0B: Quick-start consent toggles */}
          {phase === "start" ? (
            <div className="flex flex-col gap-6" data-testid="handover-step-start">
              <div>
                <h1 className="text-xl font-semibold tracking-tight text-foreground">
                  Передайте текущие дела команде ботов
                </h1>
                <p className="mt-1.5 text-sm text-muted-foreground">
                  Главный бот разберёт активные и недавние дела по проектам, соберёт команду ботов
                  и покажет готовый расклад на одном экране. Всё, что не передадите, останется
                  нетронутым.
                </p>
              </div>

              <Uno2Section label="Что посмотреть при описи" testId="handover-start-options">
                <Uno2Row
                  title="Разобрать текущие чаты Uno Work"
                  description="Активные, ждущие и недавние чаты на подключённых компьютерах (только чтение, секреты вырезаются)."
                  trailing={
                    <input
                      type="checkbox"
                      aria-label="Разобрать текущие чаты Uno Work"
                      data-testid="handover-toggle-uno-chats"
                      checked={includeUnoChats}
                      onChange={(event) => props.onChangeIncludeUnoChats(event.target.checked)}
                      className="size-4 cursor-pointer rounded border-border accent-primary"
                    />
                  }
                />
                <Uno2Row
                  title="Заглянуть также в локальные сессии CLI на этом компьютере"
                  description="Claude Code, Codex, Antigravity и Gemini CLI за 14 дней (только чтение; активные в терминале не трогаем)."
                  trailing={
                    <input
                      type="checkbox"
                      aria-label="Заглянуть также в локальные сессии CLI на этом компьютере"
                      data-testid="handover-toggle-cli-history"
                      checked={includeCliHistory}
                      onChange={(event) => props.onChangeIncludeCliHistory(event.target.checked)}
                      className="size-4 cursor-pointer rounded border-border accent-primary"
                    />
                  }
                />
              </Uno2Section>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <QuietButton
                  onClick={props.onSwitchToClassic}
                  data-testid="handover-start-classic-btn"
                >
                  Начать с чистого листа
                </QuietButton>
                <PrimaryButton
                  disabled={!includeUnoChats && !includeCliHistory}
                  onClick={props.onStartScan}
                  data-testid="handover-start-btn"
                >
                  <SparklesIcon />
                  Собрать опись дел
                </PrimaryButton>
              </div>
            </div>
          ) : null}

          {/* Step 1: Live inventory & plan generation */}
          {phase === "scanning" ? (
            <div className="flex flex-col gap-5" data-testid="handover-step-scanning">
              <div className="rounded-xl border border-border bg-card p-6">
                <div className="flex items-start gap-3.5">
                  {scanState.error ? (
                    <AlertCircleIcon className="mt-0.5 size-5 shrink-0 text-destructive" />
                  ) : (
                    <Spinner className="mt-0.5 size-5 shrink-0 text-primary" />
                  )}
                  <div className="min-w-0 flex-1">
                    <h2 className="text-base font-semibold text-foreground">
                      {scanState.error ? "Не удалось завершить опись" : "Разбираем текущие дела"}
                    </h2>
                    <p
                      className="mt-1 text-sm text-muted-foreground"
                      data-testid="handover-scan-live-line"
                    >
                      {scanState.error ??
                        (scanState.message.trim() || formatScanLiveLine(scanState))}
                    </p>
                  </div>
                </div>

                {!scanState.error ? (
                  <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3">
                    <div className="rounded-lg border border-border bg-background px-3.5 py-2.5">
                      <div className="text-2xs text-muted-foreground">Найдено дел</div>
                      <div
                        className="mt-0.5 text-lg font-semibold tabular-nums text-foreground"
                        data-testid="handover-scan-active-count"
                      >
                        {scanState.activeCount}
                      </div>
                    </div>
                    <div className="rounded-lg border border-border bg-background px-3.5 py-2.5">
                      <div className="text-2xs text-muted-foreground">Проектов</div>
                      <div
                        className="mt-0.5 text-lg font-semibold tabular-nums text-foreground"
                        data-testid="handover-scan-projects-count"
                      >
                        {scanState.projectsCount}
                      </div>
                    </div>
                    <div className="col-span-2 rounded-lg border border-border bg-background px-3.5 py-2.5 sm:col-span-1">
                      <div className="text-2xs text-muted-foreground">Компьютеры</div>
                      <div className="mt-0.5 text-lg font-semibold tabular-nums text-foreground">
                        {scanState.completedComputers} / {Math.max(1, scanState.totalComputers)}
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="mt-4 flex flex-wrap items-center gap-2">
                    <PrimaryButton
                      onClick={props.onStartScan}
                      data-testid="handover-retry-scan-btn"
                    >
                      <RefreshCwIcon />
                      Повторить
                    </PrimaryButton>
                    <QuietButton onClick={props.onSwitchToClassic}>
                      Начать с чистого листа
                    </QuietButton>
                  </div>
                )}
              </div>

              {offlineComputers.length > 0 ? (
                <div
                  data-testid="handover-offline-notice"
                  className="flex flex-col gap-1.5 rounded-xl border border-border bg-muted/40 px-4 py-3 text-xs text-muted-foreground"
                >
                  {offlineComputers.map((comp) => (
                    <div
                      key={comp.environment_id ?? comp.computer_id ?? comp.name}
                      className="flex items-center gap-2"
                    >
                      <WifiOffIcon aria-hidden className="size-3.5 shrink-0" />
                      <span>{formatOfflineComputerLine(comp)}</span>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}

          {/* Step 2 & 3: Single Handover Screen + Applying state */}
          {(phase === "review" || phase === "applying") && plan && selections ? (
            <div className="flex flex-col gap-6" data-testid="handover-step-review">
              {/* Top Summary Bar */}
              <div className="flex flex-col gap-2">
                <h1 className="text-xl font-semibold tracking-tight text-foreground">
                  Команда ботов готова принять дела
                </h1>
                <p
                  data-testid="handover-summary-line"
                  className="text-sm font-medium text-foreground"
                >
                  {formatHandoverSummaryLine({
                    projectBotsCount: effectiveSummary.projectBotsCount,
                    toHandover: effectiveSummary.toHandover,
                    toIgnore: effectiveSummary.toIgnore,
                  })}
                </p>
                {plan.summary.skipped_history_count > 0 ? (
                  <p className="text-xs text-muted-foreground">
                    Ещё {plan.summary.skipped_history_count} архивных и старых чатов останутся в
                    истории нетронутыми.
                  </p>
                ) : null}
              </div>

              {/* Quiet offline computer notice(s) */}
              {offlineComputers.length > 0 ? (
                <div
                  data-testid="handover-offline-notice"
                  className="flex flex-col gap-1.5 rounded-xl border border-border bg-muted/40 px-4 py-3 text-xs text-muted-foreground"
                >
                  {offlineComputers.map((comp) => (
                    <div
                      key={comp.environment_id ?? comp.computer_id ?? comp.name}
                      className="flex items-center gap-2"
                    >
                      <WifiOffIcon aria-hidden className="size-3.5 shrink-0" />
                      <span>{formatOfflineComputerLine(comp)}</span>
                    </div>
                  ))}
                </div>
              ) : null}

              {/* Calm apply error with Retry */}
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
                    Повторить
                  </QuietButton>
                </div>
              ) : null}

              {/* Applying live progress */}
              {phase === "applying" && applyProgress ? (
                <div
                  data-testid="handover-apply-progress"
                  className="flex items-center gap-3 rounded-xl border border-border bg-card px-4 py-3 text-sm text-foreground"
                >
                  <Spinner className="size-4 shrink-0 text-primary" />
                  <span className="min-w-0 flex-1 truncate">{applyProgress.label}</span>
                  <span className="text-xs tabular-nums text-muted-foreground">
                    {applyProgress.completed} / {applyProgress.total}
                  </span>
                </div>
              ) : null}

              {/* Bot Cards */}
              <div
                className="grid grid-cols-1 gap-3 md:grid-cols-2"
                data-testid="handover-bot-cards"
              >
                {plan.bots.map((bot) => (
                  <BotCard
                    key={bot.bot_key}
                    bot={bot}
                    editedName={selections.bots[bot.bot_key]?.name ?? bot.name}
                    nameConflict={botNameConflicts[bot.bot_key]}
                    onRename={(name) => props.onRenameNewBot(bot.bot_key, name)}
                  />
                ))}
              </div>

              {/* Empty state if 0 deals */}
              {totalDeals === 0 ? (
                <div
                  data-testid="handover-empty-deals"
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-4 text-sm text-muted-foreground"
                >
                  <span>Активных чатов для передачи не нашлось — можно настроить 2.0 с нуля.</span>
                  <QuietButton onClick={props.onSwitchToClassic}>
                    Начать с чистого листа
                  </QuietButton>
                </div>
              ) : isSmallWorkload ? (
                /* ≤ 5 deals: show all rows compactly right on the main screen */
                <Uno2Section
                  label={`Дела к передаче (${totalDeals})`}
                  testId="handover-compact-deals-list"
                >
                  {plan.deals.map((deal) => (
                    <DealRow
                      key={deal.deal_id}
                      deal={deal}
                      botName={botNameByKey.get(deal.assigned_bot_key) ?? "Главный бот"}
                      effectiveMode={resolveEffectiveDealMode(deal, selections.deals[deal.deal_id])}
                      onToggleIncluded={(inc) => props.onToggleDealIncluded(deal.deal_id, inc)}
                      onChangeMode={(mode) => props.onChangeDealMode(deal.deal_id, mode)}
                    />
                  ))}
                </Uno2Section>
              ) : (
                /* > 5 deals: collapsed by default under «Посмотреть и поправить список» */
                <div className="flex flex-col gap-3" data-testid="handover-deals-disclosure">
                  <button
                    type="button"
                    aria-expanded={dealsExpanded}
                    onClick={props.onToggleDealsExpanded}
                    data-testid="handover-expand-deals-btn"
                    className="inline-flex w-fit cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-muted/60"
                  >
                    {dealsExpanded ? (
                      <ChevronDownIcon aria-hidden className="size-3.5" />
                    ) : (
                      <ChevronRightIcon aria-hidden className="size-3.5" />
                    )}
                    <span>Посмотреть и поправить список ({totalDeals})</span>
                  </button>

                  {dealsExpanded ? (
                    <div
                      className="flex flex-col gap-3"
                      data-testid="handover-expanded-deals-panel"
                    >
                      {/* Filter tabs: Все / Ждут решения / Активные */}
                      <div
                        role="tablist"
                        aria-label="Фильтр дел"
                        data-testid="handover-deals-filter"
                        className="inline-flex w-fit items-center gap-1 rounded-lg border border-border bg-muted/40 p-1"
                      >
                        {(
                          [
                            { id: "all", label: `Все (${totalDeals})` },
                            {
                              id: "waiting_human",
                              label: `Ждут решения (${effectiveSummary.waitingCount})`,
                            },
                            {
                              id: "active",
                              label: `Активные (${effectiveSummary.activeCount})`,
                            },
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

                      <Uno2Section
                        label={`Список дел (${filteredDeals.length})`}
                        testId="handover-expanded-deals-list"
                      >
                        {filteredDeals.length > 0 ? (
                          filteredDeals.map((deal) => (
                            <DealRow
                              key={deal.deal_id}
                              deal={deal}
                              botName={botNameByKey.get(deal.assigned_bot_key) ?? "Главный бот"}
                              effectiveMode={resolveEffectiveDealMode(
                                deal,
                                selections.deals[deal.deal_id],
                              )}
                              onToggleIncluded={(inc) =>
                                props.onToggleDealIncluded(deal.deal_id, inc)
                              }
                              onChangeMode={(mode) => props.onChangeDealMode(deal.deal_id, mode)}
                            />
                          ))
                        ) : (
                          <div className="px-4 py-4 text-xs text-muted-foreground">
                            В этом фильтре дел нет.
                          </div>
                        )}
                      </Uno2Section>
                    </div>
                  ) : null}
                </div>
              )}

              {/* Bottom single primary action */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
                <span className="text-xs text-muted-foreground">
                  {hasBotNameConflicts
                    ? "Исправьте повторяющиеся имена новых ботов перед передачей."
                    : "Любой чат можно вернуть себе в один клик прямо из шапки."}
                </span>
                <PrimaryButton
                  disabled={phase === "applying" || hasBotNameConflicts}
                  onClick={props.onApply}
                  data-testid="handover-submit-btn"
                >
                  {phase === "applying" ? "Передаём дела…" : "Передать дела"}
                </PrimaryButton>
              </div>
            </div>
          ) : null}
        </div>
      </main>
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

  const flow = useHandoverFlow({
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
