/**
 * The canonical Work 2.0 first-run setup (UNO_WORK_2_CANONICAL_SCENARIO.md
 * §2) wired to the account: AI → Computers → Apps → Auto-setup with a live
 * quiz → Review → the desk with the first chat.
 *
 * Everything visual lives in `CanonOnboardingView`; this file only reads the
 * account, runs the setup and launches the workspace.
 *
 * @module components/onboarding/canon/CanonOnboarding
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";

import { aiHoursSummary } from "../../../account/aiHours";
import { lifecycleBackend } from "../../../computersLifecycle/backend";
import { useComputersLifecycleDesktop } from "../../../computersLifecycle/desktop";
import { errorText, useOwnComputers } from "../../../computersLifecycle/useComputers";
import { isElectron } from "../../../env";
import { usePrimaryEnvironmentId } from "../../../environments/primary";
import { readEnvironmentApi } from "../../../environmentApi";
import { useFeatureFlag } from "../../../hooks/useFeatureFlags";
import { useIsMobile } from "../../../hooks/useMediaQuery";
import { useUpdateSettings } from "../../../hooks/useSettings";
import { connectGithubAccount, openAuthWindow, startConnector } from "../../../lib/setupApi";
import { newCommandId, newProjectId } from "../../../lib/utils";
import { useAddComputer } from "../../../localComputer/useAddComputer";
import { useRefreshMyComputers } from "../../../localComputer/useMyComputers";
import { selectProjectsAcrossEnvironments, useStore } from "../../../store";
import { useVisibleComputers } from "../../../uno2/baseHosts";
import { getSharedFluidBotsClient } from "../../../uno2/fluidBotsClient";
import { useWorkConnectorSignInWatch } from "../../../uno2/useConnectorSignInWatch";
import {
  agentUsage,
  buildCanonPhases,
  buildComputerRows,
  buildConnectorRows,
  buildQuizQuestion,
  type CanonAiFamily,
  type CanonAiSourceRow,
  UNO_AI_STATE_LINE,
  canonAiReady,
  type CanonComputeHours,
  type CanonConnectorId,
  type CanonQuizAnswers,
  type CanonQuizId,
  type CanonStepId,
  canonWorkingStyle,
  canShowBotsByItself,
  canReachStep,
  applyQuizAnswer,
  failedReads,
  focusBotTempId,
  focusCandidates,
  focusName,
  mergeSetupScans,
  nextQuizQuestion,
  quizPicked,
  quizToOnboardingAnswers,
  readChipState,
  readFailureText,
  phasesBeforeBotsKnown,
  setupRunKey,
  subscriptionNudges,
  unoAiState,
} from "../../../uno2/onboarding/canon/canonFlow";
import { launchCanonWorkspace } from "../../../uno2/onboarding/canon/canonLaunch";
import { joinNames } from "../../../uno2/onboarding/teamDesign";
import { useCanonSetup } from "../../../uno2/onboarding/canon/useCanonSetup";
import { languageName, localUndoStorage } from "../../../uno2/onboarding/magic/importPlan";
import {
  collectOccupiedSummonShortcuts,
  type OnboardingApplyProgress,
} from "../../../uno2/onboarding/onboardingApply";
import {
  fetchComputePoolState,
  type ScanEnvironmentTarget,
} from "../../../uno2/onboarding/onboardingClient";
import {
  buildConnectedOnboardingEnvironments,
  onboardingEnvironmentKind,
} from "../../../uno2/onboarding/connectedEnvironments";
import {
  createDefaultQuizAnswers,
  type OnboardingConnectedAiSourceRef,
  type OnboardingQuizAnswers,
} from "../../../uno2/onboarding/onboardingContract";
import {
  buildComputerEnvironmentMap,
  createOnboardingProjectSyncDeps,
} from "../../../uno2/onboarding/onboardingProjectSync";
import { getSharedProactiveClient } from "../../../uno2/proactive/proactiveClient";
import { useAccountAiSetup } from "../../../uno2/useAiSetup";
import { SUMMON_STATE_QUERY_KEY, useSummonShortcuts } from "../../../uno2/useSummonShortcuts";
import { botHandIdForComputer } from "../../../uno2/useUno2Computers";
import type { BotProfile } from "../../../uno2/types";
import { uno2QueryKeys, useFluidBots, useWorkConnectors } from "../../../uno2/useUno2Data";
import { useThisMacHelper } from "../../computersLifecycle/WhereAgentsRun";
import {
  accountReachable,
  balanceQuery,
  computersQuery,
  subscriptionQuery,
} from "../../myuno/myUnoQueries";
import { withOwnComputerSpecs } from "../../localComputer/addComputer.logic";
import { toastManager } from "../../ui/toast";
import { AddAISourceDialog, type ConnectChoice } from "../../uno2/AddAISourceDialog";
import { planStateLine, useNowTick } from "../../uno2/AISourcesView";
import { formatUnoAiStatusLine } from "../v2/StepConnectAi";
import { AdvancedSshServers } from "../v2/StepEnvironments";
import { CanonOnboardingView } from "./CanonOnboardingView";
import type { ThisMacOffer } from "./CanonComputersStep";

const PROVIDER: Readonly<Record<string, OnboardingConnectedAiSourceRef["provider"]>> = {
  claude: "anthropic",
  chatgpt: "openai",
  gemini: "gemini",
};

export function CanonOnboarding(props: { readonly rerun?: boolean }) {
  const rerun = props.rerun === true;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { updateSettings } = useUpdateSettings();
  const proactivityEnabled = useFeatureFlag("proactivity");
  const phone = useIsMobile();
  const [step, setStep] = useState<CanonStepId>("ai");

  // ── Step 1: AI ─────────────────────────────────────────────────────────────
  const nowMs = useNowTick();
  const aiAccount = useAccountAiSetup({ nowMs });
  const yourAi = aiAccount.yourAi;
  const reachable = accountReachable();
  const subscriptionAsk = useQuery({ ...subscriptionQuery(), enabled: reachable });
  const balanceAsk = useQuery({ ...balanceQuery(), enabled: reachable });
  const subscription = subscriptionAsk.data ?? null;
  const balance = balanceAsk.data ?? null;
  const hours = aiHoursSummary({ subscription, balance });
  // Not reachable (a local build without an account): never lock the person out.
  const unoAiReady = Boolean(
    hours !== null ||
    (balance && (balance.balanceUsd > 0 || balance.aiBalanceUsd > 0)) ||
    subscription?.status === "active" ||
    subscription?.status === "trialing" ||
    !reachable,
  );
  const unoAi = unoAiState({
    ready: unoAiReady,
    pending: subscriptionAsk.isPending || balanceAsk.isPending,
    error: subscriptionAsk.error ?? balanceAsk.error,
  });
  const aiSources = useMemo<readonly CanonAiSourceRow[]>(
    () => [
      ...yourAi.plans.map(
        (plan): CanonAiSourceRow => ({
          key: plan.key,
          family: plan.family,
          title: plan.title,
          account: plan.account,
          state: plan.state,
          line: planStateLine(plan, nowMs),
        }),
      ),
      ...yourAi.keys.map(
        (key): CanonAiSourceRow => ({
          key: key.key,
          family: "key",
          title: key.title,
          account: null,
          state: key.state,
          line: key.hint,
        }),
      ),
    ],
    [nowMs, yourAi.keys, yourAi.plans],
  );
  const [aiDialog, setAiDialog] = useState<ConnectChoice | null>(null);

  // ── Step 2: Computers ──────────────────────────────────────────────────────
  const computers = useVisibleComputers();
  const boxesData = useQuery({ ...computersQuery(), enabled: reachable }).data;
  const boxes = useMemo(() => boxesData ?? [], [boxesData]);
  const own = useOwnComputers();
  const computerRows = useMemo(
    () => withOwnComputerSpecs(buildComputerRows(computers, boxes), own.computers),
    [boxes, computers, own.computers],
  );
  const alwaysOnNames = useMemo(() => boxes.filter((b) => b.alwaysOn).map((b) => b.name), [boxes]);
  const pool = useQuery({
    queryKey: ["uno2", "onboarding", "compute-pool", alwaysOnNames.join(",")],
    queryFn: () => fetchComputePoolState({ alwaysOnNames }),
    staleTime: 30_000,
    retry: false,
  }).data;
  // Only real numbers: the fallback is an estimate and would promise hours that aren't there.
  const computeHours = useMemo<CanonComputeHours | null>(
    () =>
      pool?.source === "live"
        ? {
            freeHours: pool.free_cu_hours,
            monthlyHours: pool.monthly_cu_hours,
            reservedHours: pool.always_on_reserved_cu_hours,
            usedHours: pool.used_cu_hours,
            parallel: pool.ephemeral_concurrency_cap,
          }
        : null,
    [pool],
  );

  const desktop = useComputersLifecycleDesktop();
  const helper = useThisMacHelper();
  const refreshMyComputers = useRefreshMyComputers();
  const [authorizing, setAuthorizing] = useState(false);
  const thisMacIsOne =
    helper.computerId !== null && own.computers.some((one) => one.id === helper.computerId);
  const thisMac: ThisMacOffer =
    desktop &&
    own.hostId !== null &&
    own.enabled &&
    own.settled &&
    !thisMacIsOne &&
    lifecycleBackend.canInstallHere()
      ? authorizing
        ? "authorizing"
        : "ask"
      : "hidden";
  const authorizeThisMac = useCallback(async () => {
    if (own.hostId === null || authorizing) return;
    setAuthorizing(true);
    try {
      await lifecycleBackend.installHere(own.hostId);
      await Promise.all([
        refreshMyComputers(),
        queryClient.invalidateQueries({ queryKey: ["computers", "this-mac-helper"] }),
      ]);
    } catch (cause) {
      toastManager.add({
        type: "error",
        /* this-computer-ok: desktop only — the row shows only in the desktop app */
        title: errorText(cause, "Couldn’t set up this Mac. Try again."),
      });
    } finally {
      setAuthorizing(false);
    }
  }, [authorizing, own.hostId, queryClient, refreshMyComputers]);
  // The person's own Mac, Windows or Linux computer, with one command (open by
  // itself in the browser; the desktop app has "This Mac" in one click).
  const addComputer = useAddComputer({
    onScreen: step === "computers",
    openByDefault: !desktop,
  });

  // ── Step 3: Apps ───────────────────────────────────────────────────────────
  const primaryEnvId = usePrimaryEnvironmentId();
  const { connectors } = useWorkConnectors();
  const { watch: watchSignIn, stop: stopWatching } = useWorkConnectorSignInWatch();
  const connectorRows = useMemo(
    () =>
      buildConnectorRows(
        connectors.map((c) => ({
          provider: c.provider,
          connected: c.connected,
          available: c.available,
          account: c.account,
          label: c.label ?? undefined,
        })),
      ),
    [connectors],
  );
  const [connectorBusy, setConnectorBusy] = useState<CanonConnectorId | null>(null);
  const connectApp = useCallback(
    async (id: CanonConnectorId) => {
      if (connectorBusy) return;
      if (!primaryEnvId) {
        toastManager.add({
          type: "info",
          title: "Connect it later in Settings → Connectors",
          description: "Sign-in needs your Uno cloud online.",
        });
        return;
      }
      setConnectorBusy(id);
      // The row flips to Connected on its own once the sign-in lands.
      watchSignIn(id);
      try {
        const { authorizeUrl } =
          id === "github"
            ? await connectGithubAccount({ environmentId: primaryEnvId })
            : await startConnector({ environmentId: primaryEnvId, provider: id });
        void openAuthWindow(authorizeUrl, "uno-connector");
      } catch (error) {
        stopWatching(id);
        toastManager.add({
          type: "error",
          title: "Couldn’t open the sign-in",
          description: error instanceof Error ? error.message : String(error),
        });
      } finally {
        setConnectorBusy(null);
      }
    },
    [connectorBusy, primaryEnvId, stopWatching, watchSignIn],
  );

  // ── Step 4: Auto-setup ─────────────────────────────────────────────────────
  const {
    data: existingBots,
    errorUpdateCount: botsErrors,
    refetch: refetchBots,
  } = useFluidBots();
  const summon = useSummonShortcuts();
  const occupiedShortcuts = useMemo(
    () => collectOccupiedSummonShortcuts(summon.state?.shortcuts),
    [summon.state?.shortcuts],
  );
  const setup = useCanonSetup({
    occupiedShortcuts,
    aiPlans: aiAccount.plans,
    aiPrefs: aiAccount.prefs,
  });
  const snap = setup.snapshot;

  const targets = useMemo<readonly ScanEnvironmentTarget[]>(
    () =>
      computers.flatMap((c): ScanEnvironmentTarget[] =>
        c.status === "online" && c.environmentId
          ? [
              {
                id: c.id,
                environmentId: c.environmentId as EnvironmentId,
                label: c.name,
                kind: onboardingEnvironmentKind(c.kind),
              },
            ]
          : [],
      ),
    [computers],
  );
  const connectedAiSources = useMemo<readonly OnboardingConnectedAiSourceRef[]>(() => {
    const list: OnboardingConnectedAiSourceRef[] = yourAi.plans.flatMap((p) => {
      const provider = PROVIDER[p.family];
      return p.state === "ready" && provider
        ? [
            {
              id: p.sourceId ?? p.key,
              provider,
              label: p.title,
              default_model: p.models[0]?.id ?? "",
            },
          ]
        : [];
    });
    if (unoAiReady) {
      list.push({ id: "uno-ai", provider: "uno", label: "Uno AI", default_model: "uno/smart" });
    }
    return list;
  }, [unoAiReady, yourAi.plans]);

  const [answers, setAnswers] = useState<CanonQuizAnswers>({});
  const [editing, setEditing] = useState<CanonQuizId | null>(null);
  const baseQuiz = useRef<OnboardingQuizAnswers>(createDefaultQuizAnswers());
  const projects = useMemo(() => focusCandidates(snap.manifests, 3), [snap.manifests]);
  const mergedScan = useMemo(() => mergeSetupScans(snap.setupScans), [snap.setupScans]);
  const languageCode = snap.profile?.language ?? mergedScan?.language_hint?.code;
  const quizNow = useCallback(
    () => quizToOnboardingAnswers(baseQuiz.current, answers, projects, languageCode),
    [answers, languageCode, projects],
  );
  // The model reads the quiz when it starts designing, not when the run starts.
  const quizNowRef = useRef(quizNow);
  quizNowRef.current = quizNow;

  // The bots the person had when setup started: a retried launch must not list
  // the bots it has just created as "already yours".
  const [botsBefore, setBotsBefore] = useState<readonly BotProfile[]>([]);
  const existingBotNames = useMemo(() => botsBefore.map((bot) => bot.name), [botsBefore]);
  const launchTried = useRef(false);

  const startSetup = useCallback(() => {
    const mine = launchTried.current ? botsBefore : existingBots;
    // Two Google accounts are still one Gmail.
    const connected = [...new Set(connectors.filter((c) => c.connected).map((c) => c.provider))];
    const key = setupRunKey({
      computerIds: targets.map((t) => t.id),
      connectors: connected,
      botIds: mine?.map((bot) => bot.id) ?? null,
    });
    if (key === null || !mine) return;
    const started = setup.ensureStarted(key, {
      targets,
      connectedAiSources,
      connectedEnvironments: buildConnectedOnboardingEnvironments(computers),
      connectedConnectors: connected,
      existingBots: mine,
      quiz: () => quizNowRef.current(),
    });
    if (started) setBotsBefore(mine);
  }, [botsBefore, computers, connectedAiSources, connectors, existingBots, setup, targets]);
  // Opened before the bots were known: setup starts by itself once they are.
  const waitingForBots = step === "setup" && !snap.started;
  useEffect(() => {
    if (waitingForBots && existingBots) startSetup();
  }, [existingBots, startSetup, waitingForBots]);
  const [botsRetrying, setBotsRetrying] = useState(false);
  const botsUnread = waitingForBots && !existingBots && botsErrors > 0 && !botsRetrying;
  const retryBots = useCallback(() => {
    setBotsRetrying(true);
    void refetchBots().finally(() => setBotsRetrying(false));
  }, [refetchBots]);

  const connectedFamilies = useMemo(
    () => new Set<string>(yourAi.plans.map((p) => p.family)),
    [yourAi.plans],
  );
  const [dismissedNudges, setDismissedNudges] = useState<ReadonlySet<CanonAiFamily>>(new Set());
  const nudges = useMemo(
    () =>
      subscriptionNudges({
        usage: agentUsage(mergedScan, snap.manifests),
        connected: connectedFamilies,
        dismissed: dismissedNudges,
      }),
    [connectedFamilies, dismissedNudges, mergedScan, snap.manifests],
  );

  const questionId = editing ?? nextQuizQuestion(answers);
  const quizView = {
    question: questionId ? buildQuizQuestion(questionId, projects) : null,
    answer: focusName(answers, projects) ?? null,
    picked: questionId ? quizPicked(questionId, answers) : null,
  };

  const phases = snap.started
    ? buildCanonPhases({
        reads: snap.reads,
        scan: mergedScan,
        manifests: snap.manifests,
        designing: snap.designing,
        proposal: snap.proposal,
        designError: snap.designError,
        nothingToRead: snap.reads.length === 0,
      })
    : phasesBeforeBotsKnown(botsUnread);
  const failures = botsUnread
    ? ["Uno couldn’t check which bots you already have."]
    : failedReads(snap.reads).flatMap((r) => readFailureText(r) ?? []);

  // ── Review ─────────────────────────────────────────────────────────────────
  const storeProjects = useStore(useShallow(selectProjectsAcrossEnvironments));
  const computerEnvMap = useMemo(() => buildComputerEnvironmentMap(computers), [computers]);
  const computerLabels = useMemo(() => {
    const labels: Record<string, string> = {};
    for (const c of computers) {
      labels[c.id] = c.name;
      if (c.environmentId) labels[c.environmentId] = c.name;
      const hand = botHandIdForComputer(c);
      if (hand) labels[hand] = c.name;
    }
    return labels;
  }, [computers]);
  const unavailableSyncProjects = useMemo(() => {
    if (!snap.proposal) return [];
    const names = snap.proposal.projects
      .filter((p) => !computerEnvMap.has(p.environment_id))
      .map((p) => p.name);
    return [...new Set(names)];
  }, [computerEnvMap, snap.proposal]);

  const [launching, setLaunching] = useState(false);
  const [applyProgress, setApplyProgress] = useState<OnboardingApplyProgress | null>(null);
  const [applyError, setApplyError] = useState<string | null>(null);

  const launch = useCallback(async () => {
    const proposal = snap.proposal;
    const selections = setup.selections;
    // Plans still loading: the bots' models aren't final yet.
    if (!proposal || !selections || launching || yourAi.isLoading) return;
    launchTried.current = true;
    setLaunching(true);
    setApplyError(null);
    try {
      const profile = await setup.profileSettled();
      const main = proposal.bots.find((bot) => bot.is_main);
      const routines = main?.starter_schedules.filter((s) => s.enabled) ?? [];
      const dropped = main ? (selections.bots[main.temp_id]?.skipped_schedules ?? []) : [];
      const noBrief = routines.length > 0 && routines.every((s) => dropped.includes(s.name));
      const asked = quizNow();
      const quiz = noBrief
        ? { ...asked, enable_morning_brief: false, morning_brief_time: "off" as const }
        : asked;
      const { apply, importWarnings } = await launchCanonWorkspace({
        proposal,
        selections,
        quiz,
        manifests: snap.manifests,
        rerun,
        existingBotIds: botsBefore.map((bot) => bot.id),
        onProgress: setApplyProgress,
        applyDeps: {
          accountAiSetup: aiAccount.setup,
          aiPlans: aiAccount.plans,
          ...createOnboardingProjectSyncDeps({
            storeProjects,
            computers,
            manifests: snap.manifests,
            readEnvApi: readEnvironmentApi,
            createProjectId: newProjectId,
            createCommandId: newCommandId,
          }),
          syncProactivePreferences: async ({ primaryBotId, quiz: q }) => {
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
              enabled: q.enable_morning_brief && q.morning_brief_time !== "off",
              primary_bot_id: primaryBotId,
              timezone: q.timezone,
              morning_brief_hour: hourMap[q.morning_brief_time],
              morning_brief_minute: 0,
              quiet_hours: quietMap[q.quiet_hours],
            });
          },
          completeOnboardingSettings: async () => {
            await updateSettings({ onboardingCompleted: true, machineOnboarded: true });
          },
        },
        setupImport: {
          client: getSharedFluidBotsClient(),
          undo: localUndoStorage(),
          scan: mergedScan,
          profile,
          style: canonWorkingStyle(answers, projects, languageName(languageCode ?? "en")),
          focusTempId: focusBotTempId(proposal, answers),
        },
      });

      await queryClient.invalidateQueries({ queryKey: uno2QueryKeys.bots });
      await queryClient.invalidateQueries({ queryKey: SUMMON_STATE_QUERY_KEY });

      if (!apply.completed) {
        // The bots are there; a project that can't move must never hold the person here.
        setApplyError(
          apply.skippedProjects.length > 0
            ? `${joinNames([...new Set(apply.skippedProjects)])} didn’t move to the cloud. Try again, or take ${new Set(apply.skippedProjects).size === 1 ? "it" : "them"} out above.`
            : "Some setup steps didn’t finish. Try again to complete them.",
        );
        return;
      }
      if (importWarnings.length > 0) {
        toastManager.add({
          type: "info",
          title: "Some of your setup didn’t carry over",
          description: importWarnings.join(" "),
        });
      }
      void navigate({
        to: "/bots/$botId",
        params: { botId: apply.mainBotId },
        // On a phone the panel covers the chat: the plan waits as a card in the greeting.
        ...(apply.starterDocId && !phone ? { search: { doc: apply.starterDocId } } : {}),
        replace: true,
      });
    } catch (error) {
      setApplyError(
        error instanceof Error && error.message.trim()
          ? error.message
          : "Couldn’t launch your workspace. Try again.",
      );
    } finally {
      setLaunching(false);
    }
  }, [
    aiAccount.plans,
    aiAccount.setup,
    answers,
    botsBefore,
    computers,
    languageCode,
    launching,
    mergedScan,
    navigate,
    phone,
    proactivityEnabled,
    projects,
    queryClient,
    quizNow,
    rerun,
    setup,
    snap.manifests,
    snap.proposal,
    storeProjects,
    updateSettings,
    yourAi.isLoading,
  ]);

  const later = useCallback(async () => {
    if (!rerun) await updateSettings({ onboardingCompleted: true, machineOnboarded: true });
    void navigate({ to: "/", replace: true });
  }, [navigate, rerun, updateSettings]);

  const shownProposal = useRef<unknown>(null);

  // ── Navigation ─────────────────────────────────────────────────────────────
  const gate = {
    aiReady: canonAiReady({ unoAiReady, sources: aiSources }),
    proposalReady: Boolean(snap.proposal && setup.selections),
  };
  const go = (target: CanonStepId) => {
    if (!canReachStep(target, gate)) return;
    if (target === "setup") startSetup();
    if (target === "review") shownProposal.current = snap.proposal;
    setStep(target);
  };
  // A proposal that went away (a new run) can't stay on Review.
  useEffect(() => {
    if (step === "review" && !gate.proposalReady && !launching) setStep("setup");
  }, [gate.proposalReady, launching, step]);

  // The question is answered and the bots are ready: show them, no extra click.
  // Once per proposal, so Back to this step stays here. While the question is
  // open, a subscription is offered or something couldn't be read, the person
  // moves on by the button.
  const readyToShow =
    step === "setup" &&
    canShowBotsByItself({
      proposalReady: gate.proposalReady,
      questionOpen: questionId !== null,
      nudges: nudges.length,
      reads: snap.reads,
      designing: snap.designing,
      designError: snap.designError,
    });
  useEffect(() => {
    if (!readyToShow || shownProposal.current === snap.proposal) return;
    const timer = window.setTimeout(() => {
      shownProposal.current = snap.proposal;
      setStep("review");
    }, 900);
    return () => window.clearTimeout(timer);
  }, [readyToShow, snap.proposal]);

  return (
    <>
      <CanonOnboardingView
        step={step}
        desktop={isElectron}
        rerun={rerun}
        gate={gate}
        onGo={go}
        onLater={() => void later()}
        ai={{
          unoAi: {
            state: unoAi,
            line:
              unoAi === "ready"
                ? formatUnoAiStatusLine({ hours, balance, subscription })
                : UNO_AI_STATE_LINE[unoAi],
          },
          onRecheck: () => {
            void subscriptionAsk.refetch();
            void balanceAsk.refetch();
          },
          sources: aiSources,
          onConnect: setAiDialog,
        }}
        computers={{
          computers: computerRows,
          thisMac,
          hours: computeHours,
          onAuthorizeThisMac: () => void authorizeThisMac(),
          addComputer: {
            open: addComputer.open,
            state: addComputer.state,
            os: addComputer.os,
            phone: addComputer.phone,
            onOs: addComputer.setOs,
            onHide: addComputer.hide,
          },
          onAddComputer: addComputer.openRow,
          advanced: <AdvancedSshServers />,
        }}
        connectors={{
          rows: connectorRows,
          busy: connectorBusy,
          onConnect: (id) => void connectApp(id),
        }}
        setup={{
          phases,
          computers: snap.reads.map((r) => ({
            id: r.computerId,
            label: r.label,
            state: readChipState(r),
          })),
          failures,
          blocked: snap.blocked,
          designError: snap.designError,
          designing: snap.designing,
          nudges,
          quiz: quizView,
          onAnswer: (id, optionId, text) => {
            setAnswers((prev) => applyQuizAnswer(prev, id, optionId, text));
            setEditing(null);
          },
          onChangeAnswer: setEditing,
          onRetry: botsUnread ? retryBots : setup.retry,
          onContinueWithout: setup.continueWithout,
          onConnectNudge: setAiDialog,
          onDismissNudge: (family) => setDismissedNudges((prev) => new Set([...prev, family])),
        }}
        review={
          snap.proposal && setup.selections
            ? {
                proposal: snap.proposal,
                selections: setup.selections,
                manifests: snap.manifests,
                computerLabels,
                unavailableSyncProjects,
                existingBotNames,
                accountSetup: aiAccount.setup,
                aiPlans: aiAccount.plans,
                modelsLoading: yourAi.isLoading,
                shortcutConflicts: setup.shortcutConflicts,
                launching,
                applyProgress,
                applyError,
                onUpdateBot: setup.updateBot,
                onPickBotModel: setup.pickBotModel,
                onToggleProject: setup.toggleProject,
                onLaunch: () => void launch(),
              }
            : null
        }
      />
      <AddAISourceDialog
        open={aiDialog !== null}
        initialChoice={aiDialog ?? "claude"}
        onOpenChange={(open) => {
          if (open) return;
          setAiDialog(null);
          yourAi.refetch();
        }}
      />
    </>
  );
}
