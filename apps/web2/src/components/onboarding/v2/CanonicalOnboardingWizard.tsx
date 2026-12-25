/**
 * Canonical 4-Step Onboarding & Frontier-Model Auto-Setup Wizard for Uno Work 2.0.
 *
 * Unified across Web and Desktop when `unoWorkV2` is enabled. Also reachable
 * anytime via Settings → App → "Re-run AI workspace setup" (`/onboarding?rerun=1`)
 * in safe additive mode that never deletes existing bots or projects.
 *
 * Zero colored side stripes; Light & Dark theme ready.
 *
 * @module components/onboarding/v2/CanonicalOnboardingWizard
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ArrowLeftIcon, ArrowRightIcon, CheckIcon, XIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";

import { aiHoursSummary } from "../../../account/aiHours";
import { useFeatureFlag } from "../../../hooks/useFeatureFlags";
import { getClientSettings, useSettings, useUpdateSettings } from "../../../hooks/useSettings";
import { hasSeenWork2Setup, work2SetupSeenPatch } from "../work2SetupOnce";
import { cn, newCommandId, newProjectId } from "../../../lib/utils";
import { readEnvironmentApi } from "../../../environmentApi";
import { selectProjectsAcrossEnvironments, useStore } from "../../../store";
import { useVisibleComputers } from "../../../uno2/baseHosts";
import { setupComputers } from "../../../uno2/onboarding/newBotComputers";
import { useOwnComputersGrant } from "../../uno2/OwnComputersChoice";
import {
  applyOnboardingProposal,
  collectOccupiedSummonShortcuts,
  type OnboardingApplyProgress,
} from "../../../uno2/onboarding/onboardingApply";
import {
  buildConnectedOnboardingEnvironments,
  onboardingEnvironmentKind,
} from "../../../uno2/onboarding/connectedEnvironments";
import {
  buildComputerEnvironmentMap,
  createOnboardingProjectSyncDeps,
} from "../../../uno2/onboarding/onboardingProjectSync";
import type { ScanEnvironmentTarget } from "../../../uno2/onboarding/onboardingClient";
import type {
  OnboardingConnectedAiSourceRef,
  OnboardingConnectedEnvRef,
} from "../../../uno2/onboarding/onboardingContract";
import {
  canContinueFromAiStep,
  ONBOARDING_WIZARD_STEPS,
  useOnboardingWizard,
} from "../../../uno2/onboarding/useOnboardingWizard";
import { getSharedProactiveClient } from "../../../uno2/proactive/proactiveClient";
import { useAccountAiSetup } from "../../../uno2/useAiSetup";
import { SUMMON_STATE_QUERY_KEY, useSummonShortcuts } from "../../../uno2/useSummonShortcuts";
import { uno2QueryKeys, useFluidBots, useWorkConnectors } from "../../../uno2/useUno2Data";
import { UnoIcon } from "../../Icons";
import { accountReachable, balanceQuery, subscriptionQuery } from "../../myuno/myUnoQueries";
import { PrimaryButton, QuietButton, TextAction } from "../../uno2/uno2Layout";
import { CanonOnboarding } from "../canon/CanonOnboarding";
import { MagicOnboarding } from "../magic/MagicOnboarding";
import { PickupOnboarding } from "../pickup/PickupOnboarding";
import { HandoverScreen } from "./HandoverScreen";
import { StepAutoSetup } from "./StepAutoSetup";
import { StepConnectAi } from "./StepConnectAi";
import { StepConnectors } from "./StepConnectors";
import { StepEnvironments } from "./StepEnvironments";
import { StepReviewLaunch } from "./StepReviewLaunch";

export { buildConnectedOnboardingEnvironments };

type OnboardingFlowMode = "pickup" | "canon" | "magic" | "handover" | "classic";

/**
 * One screen that hands the person's open chats to their bots is the default;
 * the earlier flows stay reachable with `?mode=canon|magic|handover|classic`
 * while they are compared.
 */
export function CanonicalOnboardingWizard(props: {
  readonly rerun?: boolean;
  readonly mode?: OnboardingFlowMode;
}) {
  const requestedMode = props.mode ?? "pickup";
  const [flowMode, setFlowMode] = useState<OnboardingFlowMode>(requestedMode);

  // Opening the setup (first run, the one-time offer after an update, or
  // Settings) counts as seeing it: the app never sends this device here again.
  const { updateSettings } = useUpdateSettings();
  const work2SetupSeen = useSettings((settings) => hasSeenWork2Setup(settings.featureFlags));
  useEffect(() => {
    if (work2SetupSeen) return;
    void updateSettings(work2SetupSeenPatch(getClientSettings().featureFlags)).catch(() => {});
  }, [updateSettings, work2SetupSeen]);

  useEffect(() => {
    setFlowMode(requestedMode);
  }, [requestedMode]);

  if (flowMode === "pickup") {
    return <PickupOnboarding rerun={props.rerun === true} />;
  }

  if (flowMode === "canon") {
    return <CanonOnboarding rerun={props.rerun === true} />;
  }

  if (flowMode === "magic") {
    return <MagicOnboarding rerun={props.rerun === true} />;
  }

  if (flowMode === "handover") {
    return (
      <HandoverScreen
        rerun={props.rerun === true}
        onSwitchToClassic={() => setFlowMode("classic")}
      />
    );
  }

  return <ClassicOnboardingWizard rerun={props.rerun === true} />;
}

function ClassicOnboardingWizard(props: { readonly rerun?: boolean }) {
  const rerun = props.rerun === true;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { updateSettings } = useUpdateSettings();
  const proactivityEnabled = useFeatureFlag("proactivity");

  const reachable = accountReachable();
  const subscription = useQuery({ ...subscriptionQuery(), enabled: reachable }).data ?? null;
  const balance = useQuery({ ...balanceQuery(), enabled: reachable }).data ?? null;
  const aiAccount = useAccountAiSetup();
  const computers = useVisibleComputers();
  const { connectors } = useWorkConnectors();
  const { data: existingBots } = useFluidBots();
  const summon = useSummonShortcuts();
  const occupiedShortcuts = useMemo(
    () => collectOccupiedSummonShortcuts(summon.state?.shortcuts),
    [summon.state?.shortcuts],
  );
  const storeProjects = useStore(useShallow(selectProjectsAcrossEnvironments));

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

  const connectedFamilies = useMemo(() => {
    const set = new Set<"claude" | "chatgpt" | "gemini">();
    for (const plan of aiAccount.yourAi.plans) {
      if (
        plan.state === "ready" &&
        (plan.family === "claude" || plan.family === "chatgpt" || plan.family === "gemini")
      ) {
        set.add(plan.family);
      }
    }
    return set;
  }, [aiAccount.yourAi.plans]);

  const wizard = useOnboardingWizard({ connectedFamilies, occupiedShortcuts });
  const [launching, setLaunching] = useState(false);
  const [applyProgress, setApplyProgress] = useState<OnboardingApplyProgress | null>(null);
  const [applyError, setApplyError] = useState<string | null>(null);
  const [skippedBotNames, setSkippedBotNames] = useState<readonly string[]>([]);

  const selectedScanEnvIds = useMemo(
    () =>
      wizard.selectedScanEnvIds ??
      computers.filter((c) => c.status === "online" && Boolean(c.environmentId)).map((c) => c.id),
    [computers, wizard.selectedScanEnvIds],
  );

  const scanTargets = useMemo<readonly ScanEnvironmentTarget[]>(() => {
    const idSet = new Set(selectedScanEnvIds);
    return computers.flatMap((c): ScanEnvironmentTarget[] => {
      if (!idSet.has(c.id) || !c.environmentId || c.status !== "online") return [];
      return [
        {
          id: c.id,
          environmentId: c.environmentId as EnvironmentId,
          label: c.name,
          kind: onboardingEnvironmentKind(c.kind),
        },
      ];
    });
  }, [computers, selectedScanEnvIds]);

  const connectedAiSources = useMemo<readonly OnboardingConnectedAiSourceRef[]>(() => {
    const list: OnboardingConnectedAiSourceRef[] = aiAccount.yourAi.plans
      .filter((p) => p.state === "ready")
      .map((p) => ({
        id: p.sourceId ?? p.key,
        provider:
          p.family === "claude" ? "anthropic" : p.family === "chatgpt" ? "openai" : "gemini",
        label: p.title,
        default_model: p.models[0]?.id ?? "",
      }));
    if (unoAiReady) {
      list.push({
        id: "uno-ai",
        provider: "uno",
        label: "Uno AI",
        default_model: "uno/smart",
      });
    }
    return list;
  }, [aiAccount.yourAi.plans, unoAiReady]);

  const connectedEnvironments = useMemo<readonly OnboardingConnectedEnvRef[]>(
    () => buildConnectedOnboardingEnvironments(computers),
    [computers],
  );

  const connectedConnectorNames = useMemo(
    () => connectors.filter((c) => c.connected).map((c) => c.provider),
    [connectors],
  );

  const existingBotIds = useMemo(() => (existingBots ?? []).map((b) => b.id), [existingBots]);

  const handleStartAutoSetup = useCallback(
    (mode: "scan_and_quiz" | "quiz_only") => {
      void wizard.startAutoSetup({
        mode,
        scanTargets,
        connectedAiSources,
        connectedEnvironments,
        connectedConnectors: connectedConnectorNames,
        existingBotIds,
      });
    },
    [
      connectedAiSources,
      connectedConnectorNames,
      connectedEnvironments,
      existingBotIds,
      scanTargets,
      wizard,
    ],
  );

  const availableComputerEnvMap = useMemo(
    () => buildComputerEnvironmentMap(computers),
    [computers],
  );

  const computerLabels = useMemo(() => {
    const labels: Record<string, string> = {};
    for (const c of computers) {
      labels[c.id] = c.name;
      if (c.environmentId) labels[c.environmentId] = c.name;
    }
    return labels;
  }, [computers]);

  const unavailableSyncProjects = useMemo(() => {
    if (!wizard.proposal) return [];
    const missing: string[] = [];
    const seen = new Set<string>();
    for (const proj of wizard.proposal.projects) {
      if (availableComputerEnvMap.has(proj.environment_id)) continue;
      if (seen.has(proj.name)) continue;
      seen.add(proj.name);
      missing.push(proj.name);
    }
    return missing;
  }, [availableComputerEnvMap, wizard.proposal]);

  const ownGrant = useOwnComputersGrant();
  const handleLaunch = useCallback(async () => {
    if (!wizard.proposal || !wizard.selections || launching) return;
    setLaunching(true);
    setApplyError(null);
    try {
      const projectSyncDeps = createOnboardingProjectSyncDeps({
        storeProjects,
        computers,
        manifests: wizard.manifests,
        readEnvApi: readEnvironmentApi,
        createProjectId: newProjectId,
        createCommandId: newCommandId,
      });
      const result = await applyOnboardingProposal({
        proposal: wizard.proposal,
        selections: wizard.selections,
        quiz: wizard.quiz,
        manifests: wizard.manifests,
        rerun,
        computers: setupComputers(computers, ownGrant.computers, ownGrant.off),
        onProgress: setApplyProgress,
        deps: {
          accountAiSetup: aiAccount.setup,
          aiPlans: aiAccount.plans,
          ...projectSyncDeps,
          syncProactivePreferences: async ({ primaryBotId, quiz }) => {
            // The proactive service is not live yet: nothing would read these.
            if (!proactivityEnabled) return;
            const hourMap = { "08:00": 8, "09:00": 9, "10:00": 10, off: 9 } as const;
            const quietMap = {
              "22:30-08:30": { start: "22:30", end: "08:30" },
              "21:00-09:00": { start: "21:00", end: "09:00" },
              weekends: { start: "23:00", end: "08:00" },
              none: { start: "00:00", end: "00:00" },
            } as const;
            await getSharedProactiveClient().patchSettings({
              enabled: quiz.enable_morning_brief && quiz.morning_brief_time !== "off",
              primary_bot_id: primaryBotId,
              timezone: quiz.timezone,
              morning_brief_hour: hourMap[quiz.morning_brief_time],
              morning_brief_minute: 0,
              quiet_hours: quietMap[quiz.quiet_hours],
            });
          },
          completeOnboardingSettings: async () => {
            await updateSettings({ onboardingCompleted: true, machineOnboarded: true });
          },
        },
      });

      setSkippedBotNames(result.skippedBots);
      await queryClient.invalidateQueries({ queryKey: uno2QueryKeys.bots });
      await queryClient.invalidateQueries({ queryKey: SUMMON_STATE_QUERY_KEY });

      if (!result.completed) {
        setApplyError("Some setup steps didn't finish. Retry to complete setup.");
        return;
      }

      void navigate({
        to: "/bots/$botId",
        params: { botId: result.mainBotId },
        ...(result.starterDocId ? { search: { doc: result.starterDocId } } : {}),
        replace: true,
      });
    } catch (error) {
      setApplyError(
        error instanceof Error && error.message.trim()
          ? error.message
          : "Couldn't launch your workspace. Try again.",
      );
    } finally {
      setLaunching(false);
    }
  }, [
    ownGrant.computers,
    ownGrant.off,
    aiAccount.plans,
    aiAccount.setup,
    computers,
    launching,
    navigate,
    proactivityEnabled,
    queryClient,
    rerun,
    storeProjects,
    updateSettings,
    wizard.manifests,
    wizard.proposal,
    wizard.quiz,
    wizard.selections,
  ]);

  const handleExit = useCallback(async () => {
    if (!rerun) {
      await updateSettings({ onboardingCompleted: true, machineOnboarded: true });
    }
    void navigate({ to: "/", replace: true });
  }, [navigate, rerun, updateSettings]);

  const showFooterContinue = wizard.step !== "autosetup" && wizard.step !== "review";
  const canClickContinue = wizard.step === "ai" ? aiCanContinue : true;

  return (
    <div
      className="flex h-dvh min-h-0 flex-col bg-background text-foreground"
      data-testid="canonical-onboarding-wizard"
    >
      {/* Top Progress Header */}
      <header className="shrink-0 border-b border-border bg-background/95 px-4 py-3 backdrop-blur-sm sm:px-6">
        <div className="mx-auto flex w-full max-w-4xl items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <span className="grid size-7 place-items-center rounded-lg border border-border bg-card">
              <UnoIcon className="size-4" />
            </span>
            <span className="text-sm font-semibold tracking-tight text-foreground">
              Set up Uno Work
            </span>
            {rerun ? (
              <span
                className="rounded-full border border-border bg-muted/50 px-2 py-0.5 text-2xs text-muted-foreground"
                data-testid="onboarding-rerun-badge"
              >
                Re-run · your bots stay as they are
              </span>
            ) : null}
          </div>

          <nav
            aria-label="Setup steps"
            className="hidden items-center gap-1.5 md:flex"
            data-testid="onboarding-step-nav"
          >
            {ONBOARDING_WIZARD_STEPS.map((s, idx) => {
              const current = s.id === wizard.step;
              const completed = idx < wizard.stepIndex;
              const clickable =
                idx <= wizard.stepIndex ||
                (s.id === "review" && Boolean(wizard.proposal)) ||
                (idx === 1 && aiCanContinue);
              return (
                <button
                  key={s.id}
                  type="button"
                  role="tab"
                  aria-selected={current}
                  disabled={!clickable}
                  onClick={() => clickable && wizard.goToStep(s.id)}
                  className={cn(
                    "inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-2xs font-medium transition-colors disabled:cursor-default disabled:opacity-45",
                    current
                      ? "border-primary bg-primary/10 text-primary"
                      : completed
                        ? "border-border bg-muted/40 text-foreground"
                        : "border-transparent text-muted-foreground",
                  )}
                >
                  {completed ? (
                    <CheckIcon className="size-3" />
                  ) : (
                    <span className="tabular-nums">{s.number}</span>
                  )}
                  <span>{s.shortLabel}</span>
                </button>
              );
            })}
          </nav>

          <TextAction
            onClick={() => void handleExit()}
            data-testid="onboarding-skip-exit"
            className="text-xs"
          >
            <XIcon />
            <span>{rerun ? "Close" : "Skip"}</span>
          </TextAction>
        </div>
      </header>

      {/* Main Content Area */}
      <main className="min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-6 sm:py-8">
        <div className="mx-auto w-full max-w-4xl">
          {wizard.step === "ai" ? (
            <StepConnectAi
              readiness={{
                unoAiReady,
                readyPlansCount,
                readyKeysCount,
                canContinue: aiCanContinue,
              }}
            />
          ) : wizard.step === "environments" ? (
            <StepEnvironments
              selectedScanEnvIds={wizard.selectedScanEnvIds}
              onChangeScanEnvIds={wizard.setSelectedScanEnvIds}
            />
          ) : wizard.step === "connectors" ? (
            <StepConnectors />
          ) : wizard.step === "autosetup" ? (
            <StepAutoSetup
              consent={wizard.consent}
              onChangeConsent={wizard.setConsent}
              scanTargetCount={scanTargets.length}
              status={wizard.autoSetup}
              manifests={wizard.manifests}
              providerUsage={wizard.providerUsage}
              missingAiNudges={wizard.missingAiNudges}
              onDismissNudge={wizard.dismissNudge}
              onAiConnected={aiAccount.yourAi.refetch}
              quiz={wizard.quiz}
              quizSubmitted={wizard.quizSubmitted}
              onUpdateQuiz={wizard.updateQuiz}
              onSubmitQuiz={() => void wizard.submitQuiz()}
              onStartAutoSetup={handleStartAutoSetup}
              onOpenReview={() => wizard.goToStep("review")}
            />
          ) : wizard.proposal && wizard.selections ? (
            <StepReviewLaunch
              proposal={wizard.proposal}
              selections={wizard.selections}
              manifests={wizard.manifests}
              computerLabels={computerLabels}
              unavailableSyncProjects={unavailableSyncProjects}
              skippedBotNames={skippedBotNames}
              accountSetup={aiAccount.setup}
              aiPlans={aiAccount.plans}
              shortcutConflicts={wizard.shortcutConflicts}
              ownComputers={ownGrant}
              launching={launching}
              applyProgress={applyProgress}
              applyError={applyError}
              onUpdateBot={wizard.updateBotOverride}
              onPickBotModel={wizard.setBotModelPick}
              onToggleProject={wizard.toggleProjectAutoUnigit}
              onToggleWidget={wizard.toggleWidgetIncluded}
              onTogglePin={wizard.togglePinIncluded}
              onLaunch={() => void handleLaunch()}
            />
          ) : null}
        </div>
      </main>

      {/* Footer Navigation */}
      <footer className="shrink-0 border-t border-border bg-background/95 px-4 py-3 sm:px-6">
        <div className="mx-auto flex w-full max-w-4xl items-center justify-between gap-3">
          <div>
            {wizard.stepIndex > 0 ? (
              <QuietButton
                disabled={launching}
                onClick={wizard.goBack}
                data-testid="onboarding-back-btn"
              >
                <ArrowLeftIcon />
                Back
              </QuietButton>
            ) : (
              <span className="text-xs text-muted-foreground">
                Step {wizard.stepIndex + 1} of {ONBOARDING_WIZARD_STEPS.length}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            {showFooterContinue ? (
              <PrimaryButton
                disabled={!canClickContinue}
                onClick={wizard.goNext}
                data-testid="onboarding-continue-btn"
              >
                <span>Continue</span>
                <ArrowRightIcon />
              </PrimaryButton>
            ) : null}
            {wizard.step === "autosetup" && wizard.proposal ? (
              <PrimaryButton
                onClick={() => wizard.goToStep("review")}
                data-testid="onboarding-footer-review-btn"
              >
                <span>Review</span>
                <ArrowRightIcon />
              </PrimaryButton>
            ) : null}
          </div>
        </div>
      </footer>
    </div>
  );
}
