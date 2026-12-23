/**
 * State machine hook for Uno Work 2.0 Handover (handover).
 *
 * Phases:
 * - `"ai"`       — no AI source connected yet (shows `StepConnectAi`)
 * - `"start"`    — quick-start opt-in toggles (Uno chats on, local CLI off)
 * - `"scanning"` — live cross-computer inventory + SSE handover-plan stream
 * - `"review"`   — single handover screen with bot cards, optional list editor & 1 button
 * - `"applying"` — safe journaled apply (`applyHandoverPlan`) → navigates to Main Bot
 *
 * @module components/onboarding/v2/useHandoverFlow
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { isPrimaryEnvironmentId } from "../../../environments/http/target";
import type { BotProfile, ConnectedComputer } from "../../../uno2/types";
import {
  applyHandoverPlan,
  buildInitialHandoverSelections,
  formatHandoverApplyError,
  type ApplyHandoverPlanResult,
  type HandoverApplyDeps,
  type HandoverApplyProgress,
  type HandoverSelections,
  resolveEffectiveDealMode,
} from "../../../uno2/onboarding/handoverApply";
import {
  collectHandoverInventories,
  discoverHandoverTargets,
  requestHandoverPlan,
} from "../../../uno2/onboarding/handoverInventoryClient";
import type { SetupComputers } from "../../../uno2/onboarding/newBotComputers";
import type {
  HandoverCollectionTarget,
  HandoverDealMode,
  HandoverExistingBotRef,
  HandoverInventoryResponse,
  HandoverOfflineComputer,
  HandoverPlan,
  HandoverPlanPhase,
} from "../../../uno2/onboarding/handoverTypes";

export type HandoverFlowPhase = "ai" | "start" | "scanning" | "review" | "applying";

export type HandoverDealsFilter = "all" | "waiting_human" | "active";

export interface HandoverScanLiveState {
  readonly phase: HandoverPlanPhase;
  readonly activeCount: number;
  readonly projectsCount: number;
  readonly processed: number;
  readonly total: number;
  readonly completedComputers: number;
  readonly totalComputers: number;
  readonly offlineComputers: readonly HandoverOfflineComputer[];
  readonly message: string;
  readonly error: string | null;
}

export interface UseHandoverFlowOptions {
  readonly aiCanContinue: boolean;
  readonly computers: readonly ConnectedComputer[];
  readonly existingBots: readonly BotProfile[];
  readonly connectedAiSources: readonly string[];
  /** What new bots may use, as the review shows it now. */
  readonly newBotComputers?: SetupComputers | undefined;
  readonly applyDeps?: HandoverApplyDeps | undefined;
  readonly onApplied?: ((result: ApplyHandoverPlanResult) => void) | undefined;
}

function isDesktopAppRuntime(): boolean {
  return typeof window !== "undefined" && Boolean(window.desktopBridge);
}

export function buildHandoverTargetsFromComputers(
  computers: readonly ConnectedComputer[],
): readonly HandoverCollectionTarget[] {
  if (computers.length === 0) {
    return discoverHandoverTargets();
  }
  const desktopRuntime = isDesktopAppRuntime();
  const targets: HandoverCollectionTarget[] = [];
  const seen = new Set<string>();
  for (const c of computers) {
    if (c.serviceHost) continue;
    const key = c.environmentId ?? c.id;
    if (seen.has(key)) continue;
    seen.add(key);
    const envId = c.environmentId ? (c.environmentId as EnvironmentId) : undefined;
    targets.push({
      ...(envId ? { environmentId: envId } : {}),
      computerId: c.boxId !== null && c.boxId !== undefined ? `computer:${c.boxId}` : c.id,
      ...(typeof c.boxId === "number" ? { boxId: c.boxId } : {}),
      name: c.name,
      isLocalMachine:
        desktopRuntime &&
        Boolean(envId && isPrimaryEnvironmentId(envId)) &&
        c.boxId == null &&
        !c.connectedViaHelper,
      status: c.status,
    });
  }
  return targets.length > 0 ? targets : discoverHandoverTargets();
}

export function useHandoverFlow(options: UseHandoverFlowOptions) {
  const { aiCanContinue, computers, existingBots, connectedAiSources, newBotComputers, applyDeps, onApplied } =
    options;

  const [phase, setPhase] = useState<HandoverFlowPhase>(aiCanContinue ? "start" : "ai");
  const [includeUnoChats, setIncludeUnoChats] = useState(true);
  const [includeCliHistory, setIncludeCliHistory] = useState(false);

  const [scanState, setScanState] = useState<HandoverScanLiveState>({
    phase: "collecting",
    activeCount: 0,
    projectsCount: 0,
    processed: 0,
    total: 0,
    completedComputers: 0,
    totalComputers: 0,
    offlineComputers: [],
    message: "",
    error: null,
  });

  const [inventories, setInventories] = useState<readonly HandoverInventoryResponse[]>([]);
  const [plan, setPlan] = useState<HandoverPlan | null>(null);
  const [selections, setSelections] = useState<HandoverSelections | null>(null);
  const [dealsExpanded, setDealsExpanded] = useState(false);
  const [dealsFilter, setDealsFilter] = useState<HandoverDealsFilter>("all");
  const [applyProgress, setApplyProgress] = useState<HandoverApplyProgress | null>(null);
  const [applyError, setApplyError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  // If user just connected an AI source while on Step 0 (`ai`), move directly to `"start"`.
  useEffect(() => {
    if (phase === "ai" && aiCanContinue) {
      setPhase("start");
    }
  }, [aiCanContinue, phase]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const targets = useMemo(() => buildHandoverTargetsFromComputers(computers), [computers]);

  const existingBotRefs = useMemo<readonly HandoverExistingBotRef[]>(
    () =>
      existingBots.map((bot, index) => ({
        id: bot.id,
        name: bot.name,
        is_main: index === 0,
        projects: bot.projects,
        allowed_computers: bot.allowed_computers,
      })),
    [existingBots],
  );

  const startScan = useCallback(
    async (overrides?: {
      readonly includeUnoChats?: boolean;
      readonly includeCliHistory?: boolean;
    }) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      const useUno = overrides?.includeUnoChats ?? includeUnoChats;
      const useCli = overrides?.includeCliHistory ?? includeCliHistory;

      setPhase("scanning");
      setApplyError(null);
      setScanState({
        phase: "collecting",
        activeCount: 0,
        projectsCount: 0,
        processed: 0,
        total: 0,
        completedComputers: 0,
        totalComputers: targets.length,
        offlineComputers: [],
        message: "Collecting your chats and projects…",
        error: null,
      });

      try {
        const collected = await collectHandoverInventories({
          targets,
          includeUnoChats: useUno,
          includeCliHistory: useCli,
          signal: controller.signal,
          onProgress: (progress) => {
            if (controller.signal.aborted) return;
            setScanState((prev) => ({
              ...prev,
              phase: "collecting",
              activeCount: progress.foundThreads,
              projectsCount: progress.foundProjects,
              completedComputers: progress.completedComputers,
              totalComputers: progress.totalComputers,
              message: `Found ${progress.foundThreads} open chats in ${progress.foundProjects} projects. Matching them to bots…`,
            }));
          },
        });

        if (controller.signal.aborted) return;

        setInventories(collected.inventories);
        setScanState((prev) => ({
          ...prev,
          phase: "classifying",
          activeCount: collected.stats.foundThreads,
          projectsCount: collected.stats.foundProjects,
          offlineComputers: collected.offline_computers,
          message: `Found ${collected.stats.foundThreads} open chats in ${collected.stats.foundProjects} projects. Matching them to bots…`,
        }));

        const generatedPlan = await requestHandoverPlan({
          inventories: collected.inventories,
          offline_computers: collected.offline_computers,
          existing_bots: existingBotRefs,
          connected_ai_sources: connectedAiSources,
          include_cli_sessions: useCli,
          signal: controller.signal,
          onProgress: (ev) => {
            if (controller.signal.aborted) return;
            setScanState((prev) => ({
              ...prev,
              phase: ev.phase,
              processed: ev.processed,
              total: ev.total,
              activeCount: ev.active_count || prev.activeCount,
              projectsCount: ev.projects_count || prev.projectsCount,
              // Server progress text is not localized; the screen writes its own line.
              message: `Found ${ev.active_count || prev.activeCount} open chats in ${ev.projects_count || prev.projectsCount} projects. Matching them to bots…`,
            }));
          },
        });

        if (controller.signal.aborted) return;

        setPlan(generatedPlan);
        setSelections(buildInitialHandoverSelections(generatedPlan));
        setDealsExpanded(false);
        setDealsFilter("all");
        setPhase("review");
      } catch (error) {
        if (controller.signal.aborted) return;
        const message =
          error instanceof Error && error.message.trim()
            ? error.message.trim()
            : "Couldn’t read your chats. Try again.";
        setScanState((prev) => ({
          ...prev,
          error: message,
        }));
      }
    },
    [connectedAiSources, existingBotRefs, includeCliHistory, includeUnoChats, targets],
  );

  const toggleDealIncluded = useCallback(
    (dealId: string, included: boolean) => {
      if (!plan) return;
      const deal = plan.deals.find((d) => d.deal_id === dealId);
      if (!deal || deal.agents_closed) return;
      setSelections((prev) => {
        if (!prev) return prev;
        const cur = prev.deals[dealId] ?? {
          included: deal.recommended_mode !== "ignore",
          mode: deal.recommended_mode,
          botKey: deal.assigned_bot_key,
        };
        const nextMode: HandoverDealMode = !included
          ? "ignore"
          : cur.mode === "ignore"
            ? deal.recommended_mode !== "ignore"
              ? deal.recommended_mode
              : deal.source_kind === "cli_session"
                ? "restart_fresh"
                : "takeover"
            : cur.mode;
        return {
          ...prev,
          deals: {
            ...prev.deals,
            [dealId]: {
              ...cur,
              included,
              mode: nextMode,
            },
          },
        };
      });
    },
    [plan],
  );

  const setDealMode = useCallback(
    (dealId: string, mode: HandoverDealMode) => {
      if (!plan) return;
      const deal = plan.deals.find((d) => d.deal_id === dealId);
      if (!deal || deal.agents_closed) return;
      // CLI sessions only support restart_fresh or ignore in 0.0.215.
      const safeMode: HandoverDealMode =
        deal.source_kind === "cli_session" && mode !== "ignore" ? "restart_fresh" : mode;
      setSelections((prev) => {
        if (!prev) return prev;
        const cur = prev.deals[dealId] ?? {
          included: safeMode !== "ignore",
          mode: safeMode,
          botKey: deal.assigned_bot_key,
        };
        return {
          ...prev,
          deals: {
            ...prev.deals,
            [dealId]: {
              ...cur,
              included: safeMode !== "ignore",
              mode: safeMode,
            },
          },
        };
      });
    },
    [plan],
  );

  const renameNewBot = useCallback(
    (botKey: string, nextName: string) => {
      if (!plan) return;
      const bot = plan.bots.find((b) => b.bot_key === botKey);
      if (!bot || bot.is_existing) return;
      setSelections((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          bots: {
            ...prev.bots,
            [botKey]: { name: nextName },
          },
        };
      });
    },
    [plan],
  );

  const applyHandover = useCallback(async () => {
    if (!plan || !selections || phase === "applying") return;
    setPhase("applying");
    setApplyError(null);
    setApplyProgress({
      stage: "checking",
      label: "Checking your current bots…",
      completed: 0,
      total: 1,
    });

    try {
      const envByComputerId = new Map<string, EnvironmentId>();
      const envByBoxId = new Map<number, EnvironmentId>();
      for (const c of computers) {
        if (!c.environmentId) continue;
        const envId = c.environmentId as EnvironmentId;
        envByComputerId.set(c.id, envId);
        if (typeof c.boxId === "number") {
          envByBoxId.set(c.boxId, envId);
          envByComputerId.set(`computer:${c.boxId}`, envId);
        }
      }

      const result = await applyHandoverPlan({
        plan,
        selections,
        inventories,
        computers: newBotComputers,
        onProgress: setApplyProgress,
        deps: {
          resolveEnvironmentId: (deal) => {
            if (deal.environment_id) return deal.environment_id as EnvironmentId;
            if (deal.box_id !== undefined && envByBoxId.has(deal.box_id)) {
              return envByBoxId.get(deal.box_id) ?? null;
            }
            if (deal.computer_id && envByComputerId.has(deal.computer_id)) {
              return envByComputerId.get(deal.computer_id) ?? null;
            }
            return null;
          },
          ...applyDeps,
        },
      });

      onApplied?.(result);
    } catch (error) {
      setApplyError(formatHandoverApplyError(error));
      setPhase("review");
    }
  }, [applyDeps, computers, inventories, newBotComputers, onApplied, phase, plan, selections]);

  const effectiveCounts = useMemo(() => {
    if (!plan || !selections) {
      return { toHandover: 0, toIgnore: 0, waitingHuman: 0, active: 0 };
    }
    let toHandover = 0;
    let toIgnore = 0;
    let waitingHuman = 0;
    let active = 0;
    for (const deal of plan.deals) {
      const mode = resolveEffectiveDealMode(deal, selections.deals[deal.deal_id]);
      if (mode === "ignore") {
        toIgnore += 1;
      } else {
        toHandover += 1;
      }
      if (deal.state === "waiting_human") waitingHuman += 1;
      if (deal.state === "active") active += 1;
    }
    return { toHandover, toIgnore, waitingHuman, active };
  }, [plan, selections]);

  return {
    phase,
    setPhase,
    includeUnoChats,
    setIncludeUnoChats,
    includeCliHistory,
    setIncludeCliHistory,
    scanState,
    plan,
    selections,
    dealsExpanded,
    setDealsExpanded,
    dealsFilter,
    setDealsFilter,
    applyProgress,
    applyError,
    effectiveCounts,
    startScan,
    toggleDealIncluded,
    setDealMode,
    renameNewBot,
    applyHandover,
  };
}
