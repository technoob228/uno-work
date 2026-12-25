/**
 * The canonical Work 2.0 first-run setup (UNO_WORK_2_CANONICAL_SCENARIO.md
 * §2) wired to the account: Hello → AI → Computers → Apps → Setup → Bots →
 * Start → their keys → the first chat. While the space is being set up, a few
 * questions made from the person's own work; every one can be skipped.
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
import { answersFor, EMPTY_DRAFT, type KeysDraft } from "../../../projectKeys/keysDraft";
import { useProjectKeys } from "../../../projectKeys/useProjectKeys";
import { useVisibleComputers } from "../../../uno2/baseHosts";
import { setupComputers } from "../../../uno2/onboarding/newBotComputers";
import { useOwnComputersGrant } from "../../uno2/OwnComputersChoice";
import { getSharedFluidBotsClient } from "../../../uno2/fluidBotsClient";
import { useWorkConnectorSignInWatch } from "../../../uno2/useConnectorSignInWatch";
import {
  agentUsage,
  buildCanonPhases,
  buildComputerRows,
  buildConnectorRows,
  type CanonAiSourceRow,
  botsUseOwnComputer,
  UNO_AI_STATE_LINE,
  canonAiReady,
  type CanonComputeHours,
  type CanonConnectorId,
  type CanonAnswers,
  canonQuizAnswers,
  type CanonStepId,
  canonWorkingStyle,
  canShowBotsByItself,
  canReachStep,
  failedReads,
  type FocusBot,
  focusBot,
  focusCandidates,
  focusProject,
  mergeSetupScans,
  readFailureText,
  phasesBeforeBotsKnown,
  plansSettling,
  readsSettled,
  setupRunKey,
  subscriptionNudges,
  unoAiState,
} from "../../../uno2/onboarding/canon/canonFlow";
import {
  launchCanonWorkspace,
  unfinishedStartText,
} from "../../../uno2/onboarding/canon/canonLaunch";
import {
  canonAccountKey,
  clearCanonDraft,
  hasCanonDraft,
  readCanonDraft,
  saveCanonDraft,
} from "../../../uno2/onboarding/canon/canonDraft";
import {
  type CanonQuestion,
  type CanonQuestionId,
  canonQuestions,
  familyToConnect,
  INTRO_MAX_MS,
  INTRO_MS,
  READY_MS,
  setupFinds,
  setupScreen,
  withAnswer,
  withAnswersInBots,
} from "../../../uno2/onboarding/canon/canonQuestions";
import { joinNames, newBotsIn } from "../../../uno2/onboarding/teamDesign";
import {
  canonSetupHasProposal,
  canonSetupStartedWith,
  forgetCanonSetup,
  openCanonSetupFor,
  useCanonSetup,
} from "../../../uno2/onboarding/canon/useCanonSetup";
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
  onboardingProjectSelectionKey,
  type OnboardingConnectedAiSourceRef,
  type OnboardingQuizAnswers,
} from "../../../uno2/onboarding/onboardingContract";
import {
  buildComputerEnvironmentMap,
  createOnboardingProjectSyncDeps,
} from "../../../uno2/onboarding/onboardingProjectSync";
import { getSharedProactiveClient } from "../../../uno2/proactive/proactiveClient";
import { useAccountAiSetup } from "../../../uno2/useAiSetup";
import {
  SUMMON_STATE_QUERY_KEY,
  useSummonShortcuts,
} from "../../../uno2/useSummonShortcuts";
import { botHandIdForComputer } from "../../../uno2/useUno2Computers";
import type { ExistingBotRef } from "../../../uno2/onboarding/teamDesign";
import { uno2QueryKeys, useFluidBots, useWorkConnectors } from "../../../uno2/useUno2Data";
import { useUnoSignIn } from "../../account/useUnoSignIn";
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
import { buildBotConnectorChoices, connectorGrantsByAccount } from "../../uno2/BotSettingsChoices";
import { formatUnoAiStatusLine } from "../v2/StepConnectAi";
import { AdvancedSshServers } from "../v2/StepEnvironments";
import type { ThisMacOffer } from "./CanonComputersStep";
import { CanonOnboardingView } from "./CanonOnboardingView";
import type { CanonFace } from "./CanonStartStep";
import { useCanonKeys } from "./useCanonKeys";

const PROVIDER: Readonly<Record<string, OnboardingConnectedAiSourceRef["provider"]>> = {
  claude: "anthropic",
  chatgpt: "openai",
  gemini: "gemini",
};

/** Opened again right where it stopped: give the computers this long to show up. */
const RESUME_WAIT_MS = 4_000;

interface LaunchedBot {
  readonly ok: true;
  readonly botId: string;
  readonly docId: string | null;
}
type LaunchEnd = LaunchedBot | { readonly ok: false; readonly error: string };

/** The launch going on in this window. Close doesn't stop it, and a second Start can't double it. */
let launchInFlight: Promise<LaunchEnd> | null = null;

/** A slow account isn't waited for longer: the setup then opens at its start. */
const ACCOUNT_WAIT_MS = 4_000;

/** An unfinished setup on this device opens where it stopped, once the account says it is theirs. */
export function CanonOnboarding(props: { readonly rerun?: boolean }) {
  const reachable = accountReachable();
  const ask = useQuery({ ...balanceQuery(), enabled: reachable });
  const account = canonAccountKey(ask.data?.userId, reachable);
  const [waiting, setWaiting] = useState(() => hasCanonDraft() || canonSetupHasProposal());
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setTimeout(() => setWaiting(false), ACCOUNT_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [waiting]);
  if (waiting && account === null && ask.isPending) {
    return <div className="h-dvh bg-background" aria-busy data-testid="canon-opening" />;
  }
  return <CanonSetup {...props} account={account} />;
}

function CanonSetup(props: { readonly rerun?: boolean; readonly account: string | null }) {
  const rerun = props.rerun === true;
  const { account } = props;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { updateSettings } = useUpdateSettings();
  const proactivityEnabled = useFeatureFlag("proactivity");
  const phone = useIsMobile();
  // Where they stopped last time, with their edits. Bots come first: without
  // them the setup reads the chats again and goes on to that step by itself.
  const [draft] = useState(() => {
    openCanonSetupFor(account);
    return readCanonDraft(account);
  });
  useEffect(() => openCanonSetupFor(account), [account]);
  const [step, setStep] = useState<CanonStepId>(() =>
    (draft?.step === "review" || draft?.step === "start") && !canonSetupHasProposal()
      ? "setup"
      : (draft?.step ?? "hello"),
  );
  const resumeTo = useRef<CanonStepId | null>(draft && step === "setup" ? draft.step : null);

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
  // Not reachable (the computer's own address): the row says "Sign in to Uno",
  // but the setup never locks the person out.
  const unoAiReady = Boolean(
    hours !== null ||
    (balance && (balance.balanceUsd > 0 || balance.aiBalanceUsd > 0)) ||
    subscription?.status === "active" ||
    subscription?.status === "trialing" ||
    !reachable,
  );
  const unoAi = unoAiState({
    reachable,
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
          line: planStateLine(plan, nowMs, yourAi.waits[plan.family] === "checking"),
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
    [nowMs, yourAi.keys, yourAi.plans, yourAi.waits],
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
  const { connectors, isPending: connectorsPending } = useWorkConnectors();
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
    signInNeeded,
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
    edits: draft?.edits,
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

  const [answers, setAnswers] = useState<CanonAnswers>(() => draft?.answers ?? {});
  const [asked, setAsked] = useState<ReadonlySet<CanonQuestionId>>(
    () => new Set((draft?.asked ?? []) as readonly CanonQuestionId[]),
  );
  const [baseQuiz] = useState<OnboardingQuizAnswers>(createDefaultQuizAnswers);
  const projects = useMemo(() => focusCandidates(snap.manifests, 3), [snap.manifests]);
  const focus = focusProject(answers, projects);
  const mergedScan = useMemo(() => mergeSetupScans(snap.setupScans), [snap.setupScans]);
  const languageCode = snap.profile?.language ?? mergedScan?.language_hint?.code;
  // The model reads the answers when it starts designing, not when the run starts. A
  // project nobody has picked yet is left out: the answer may still be another one.
  const quizNow = () =>
    canonQuizAnswers(baseQuiz, answers.focus ? focus : null, languageCode, answers);
  const quizNowRef = useRef(quizNow);
  quizNowRef.current = quizNow;

  // The bots the person had when setup started: a retried launch must not list
  // the bots it has just created as "already yours".
  const [botsBefore, setBotsBefore] = useState<readonly ExistingBotRef[]>(
    () => canonSetupStartedWith() ?? [],
  );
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
  // Opened right on this step after a restart: the computers, apps and plans are
  // still coming in, and a run without them would find nothing. Once they are here,
  // one that shows up late starts it over until the bots are on screen.
  const [waitedForComputers, setWaitedForComputers] = useState(false);
  useEffect(() => {
    if (resumeTo.current === null) return;
    const timer = window.setTimeout(() => setWaitedForComputers(true), RESUME_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, []);
  const plansComing = plansSettling({ loading: yourAi.isLoading, plans: yourAi.plans });
  useEffect(() => {
    if (step !== "setup" || !existingBots) return;
    if (resumeTo.current !== null) {
      const allHere = targets.length > 0 && !connectorsPending && !plansComing;
      if (allHere || waitedForComputers) startSetup();
    } else if (waitingForBots) startSetup();
  }, [
    connectorsPending,
    existingBots,
    plansComing,
    startSetup,
    step,
    targets.length,
    waitedForComputers,
    waitingForBots,
  ]);
  const [botsRetrying, setBotsRetrying] = useState(false);
  const botsUnread = waitingForBots && !existingBots && botsErrors > 0 && !botsRetrying;
  const retryBots = useCallback(() => {
    setBotsRetrying(true);
    void refetchBots().finally(() => setBotsRetrying(false));
  }, [refetchBots]);

  const unoSignIn = useUnoSignIn(retryBots);

  const connectedFamilies = useMemo(
    () => new Set<string>(yourAi.plans.map((p) => p.family)),
    [yourAi.plans],
  );
  const usage = useMemo(
    () => agentUsage(mergedScan, snap.manifests),
    [mergedScan, snap.manifests],
  );
  const nudges = useMemo(
    () => subscriptionNudges({ usage, connected: connectedFamilies, dismissed: new Set() }),
    [connectedFamilies, usage],
  );

  const phases = snap.started
    ? buildCanonPhases({
        reads: snap.reads,
        scan: mergedScan,
        manifests: snap.manifests,
        designing: snap.designing,
        proposal: snap.proposal,
        designError: snap.designError,
        nothingToRead: snap.reads.length === 0,
        existingBotNames: botsBefore.map((bot) => bot.name),
      })
    : phasesBeforeBotsKnown(botsUnread);
  const failures = botsUnread
    ? ["Uno couldn’t check which bots you already have."]
    : failedReads(snap.reads).flatMap((r) => readFailureText(r) ?? []);

  // ── The questions meanwhile ────────────────────────────────────────────────
  const hadBots = botsBefore.length > 0;
  const proposal = useMemo(
    () => (snap.proposal ? withAnswersInBots(snap.proposal, answers, baseQuiz.timezone) : null),
    [answers, baseQuiz.timezone, snap.proposal],
  );
  const problem = snap.blocked || botsUnread || (snap.designError !== null && !proposal);
  const readingDone = snap.started && readsSettled(snap.reads);
  // The first screen can be read in peace; then the first question waits a little
  // longer for one made from the person's own work.
  const [introRead, setIntroRead] = useState(false);
  const [introOver, setIntroOver] = useState(false);
  useEffect(() => {
    if (step !== "setup" || introOver) return;
    const read = window.setTimeout(() => setIntroRead(true), INTRO_MS);
    const over = window.setTimeout(() => setIntroOver(true), INTRO_MAX_MS);
    return () => {
      window.clearTimeout(read);
      window.clearTimeout(over);
    };
  }, [introOver, step]);
  const introDone = introOver || (introRead && (readingDone || proposal !== null));
  const questions = canonQuestions({
    answers,
    asked,
    manifests: snap.manifests,
    projects,
    readingDone,
    nudges,
    hadBots,
  });
  // The one on the screen stays until it is answered, whatever is found meanwhile.
  const [held, setHeld] = useState<CanonQuestion | null>(null);
  const question =
    held !== null && !asked.has(held.id)
      ? held
      : step === "setup" && snap.started && introDone && !problem
        ? (questions[0] ?? null)
        : null;
  if (question !== held) setHeld(question);
  const answer = (id: CanonQuestionId, value: string) => {
    const family = familyToConnect(id, value);
    if (family) setAiDialog(family);
    setAnswers((prev) => withAnswer(prev, id, value));
    setAsked((prev) => new Set([...prev, id]));
  };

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
  const connectorAccounts = useMemo(() => {
    const accounts: Record<string, string[]> = {};
    for (const one of connectors) {
      if (one.connected) (accounts[one.provider] ??= []).push(one.account ?? "");
    }
    return accounts;
  }, [connectors]);
  const unavailableSyncProjects = useMemo(() => {
    if (!proposal) return [];
    const names = proposal.projects
      .filter((p) => !computerEnvMap.has(p.environment_id))
      .map((p) => p.name);
    return [...new Set(names)];
  }, [computerEnvMap, proposal]);

  const [keysDraft, setKeysDraft] = useState<KeysDraft>(EMPTY_DRAFT);
  const projectKeys = useProjectKeys(
    (proposal?.projects ?? []).map((project) => ({
      key: onboardingProjectSelectionKey(project),
      title: project.name,
      environmentId: computerEnvMap.get(project.environment_id) ?? null,
      folder: project.path,
    })),
  );

  const [launching, setLaunching] = useState(false);
  const [startTried, setStartTried] = useState(draft?.startTried === true);
  const [applyProgress, setApplyProgress] = useState<OnboardingApplyProgress | null>(null);
  const [applyError, setApplyError] = useState<string | null>(null);

  const ownGrant = useOwnComputersGrant();

  /** Who has this week's project: shown on the last step, opened after it. */
  const ownerOf = (slug: string | undefined): FocusBot | null =>
    proposal && setup.selections
      ? focusBot({
          slug,
          proposal,
          selections: setup.selections,
          existingBots: botsBefore,
        })
      : null;
  // With bots of their own, "first" means which one opens: only projects somebody has.
  const focusOptions = hadBots ? projects.filter((p) => ownerOf(p.slug) !== null) : projects;
  const focusNow = focusProject(answers, focusOptions);
  const focusOwner = ownerOf(focusNow?.slug);

  const open = useRef(true);
  const finished = useRef(false);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  const goToBot = (end: LaunchedBot) =>
    void navigate({
      to: "/bots/$botId",
      params: { botId: end.botId },
      // On a phone the panel covers the chat: the plan waits as a card in the greeting.
      ...(end.docId && !phone ? { search: { doc: end.docId } } : {}),
      replace: true,
    });
  // The bots are in: their keys first, then the chat.
  const [landed, setLanded] = useState<LaunchedBot | null>(null);
  const before = useMemo(() => new Set(botsBefore.map((bot) => bot.id)), [botsBefore]);
  const keys = useCanonKeys({
    landingBotId: landed?.botId ?? null,
    phone,
    bots: existingBots,
    before,
    onOpen: (botId) =>
      goToBot(landed?.botId === botId ? landed : { ok: true, botId, docId: null }),
  });
  const follow = async (going: Promise<LaunchEnd>) => {
    setLaunching(true);
    setApplyError(null);
    const end = await going;
    if (!open.current) return;
    if (end.ok) {
      setLanded(end);
      return;
    }
    setLaunching(false);
    setApplyError(end.error);
  };

  const runLaunch = async (): Promise<LaunchEnd> => {
    const selections = setup.selections;
    if (!proposal || !selections) return { ok: false, error: "Your bots aren’t ready yet." };
    try {
      const profile = await setup.profileSettled();
      const main = proposal.bots.find((bot) => bot.is_main);
      const routines = main?.starter_schedules.filter((s) => s.enabled) ?? [];
      const dropped = main ? (selections.bots[main.temp_id]?.skipped_schedules ?? []) : [];
      const noBrief = routines.length > 0 && routines.every((s) => dropped.includes(s.name));
      const answered = canonQuizAnswers(baseQuiz, focusNow, languageCode, answers);
      const quiz = noBrief
        ? { ...answered, enable_morning_brief: false, morning_brief_time: "off" as const }
        : answered;
      const launchWith = (projectAutoUnigit: Readonly<Record<string, boolean>>) =>
        launchCanonWorkspace({
          proposal,
          selections: { ...selections, projectAutoUnigit },
          quiz,
          manifests: snap.manifests,
          rerun,
          existingBotIds: botsBefore.map((bot) => bot.id),
          projectKeys: answersFor(keysDraft, projectKeys),
          computers: setupComputers(computers, ownGrant.computers, ownGrant.off),
          onProgress: setApplyProgress,
          applyDeps: {
            accountAiSetup: aiAccount.setup,
            aiPlans: aiAccount.plans,
            connectorGrants: (ids) =>
              connectorGrantsByAccount(ids, buildBotConnectorChoices(connectors)),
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
            style: canonWorkingStyle(focusNow, languageName(languageCode ?? "en"), answers),
            // Bots they already have stay in the order they put them.
            focusTempId:
              !hadBots && focusOwner?.kind === "new" ? focusOwner.tempId : undefined,
          },
        });

      let { apply, importWarnings } = await launchWith(selections.projectAutoUnigit);
      // The bots are there; a project that can't move now must never hold the
      // person here. It stays where it is, and they are told so.
      const stuck = new Set(apply.completed ? [] : apply.skippedProjects);
      if (stuck.size > 0) {
        const off = proposal.projects
          .filter((project) => stuck.has(project.name))
          .flatMap((project) => [onboardingProjectSelectionKey(project), project.slug]);
        ({ apply, importWarnings } = await launchWith({
          ...selections.projectAutoUnigit,
          ...Object.fromEntries(off.map((key) => [key, false])),
        }));
      }

      await queryClient.invalidateQueries({ queryKey: uno2QueryKeys.bots });
      await queryClient.invalidateQueries({ queryKey: SUMMON_STATE_QUERY_KEY });

      if (!apply.completed) {
        return { ok: false, error: unfinishedStartText(apply) };
      }
      if (stuck.size > 0) {
        toastManager.add({
          type: "info",
          title: `${joinNames([...stuck])} ${stuck.size === 1 ? "stays" : "stay"} on your computer for now`,
          description: "The copy to the cloud didn’t start. Turn it on later on the project’s page.",
        });
      }
      if (importWarnings.length > 0) {
        toastManager.add({
          type: "info",
          title: "Some of your setup didn’t carry over",
          description: importWarnings.join(" "),
        });
      }
      const focusBotId =
        focusOwner?.kind === "new" ? apply.botIdByTempId[focusOwner.tempId] : focusOwner?.botId;
      const botId = (hadBots ? focusBotId : undefined) ?? apply.mainBotId;
      return {
        ok: true,
        botId,
        docId: botId === apply.mainBotId ? apply.starterDocId : null,
      };
    } catch (error) {
      return {
        ok: false,
        error:
          error instanceof Error && error.message.trim()
            ? error.message
            : "Couldn’t launch your workspace. Try again.",
      };
    }
  };

  const launch = () => {
    // Plans still loading: the bots' models aren't final yet.
    if (!proposal || !setup.selections || launchInFlight || yourAi.isLoading) return;
    launchTried.current = true;
    setStartTried(true);
    const going = runLaunch().then((end) => {
      launchInFlight = null;
      if (end.ok) {
        finished.current = true;
        clearCanonDraft();
        forgetCanonSetup();
        // Closed meanwhile: the person is somewhere else, so tell them instead of taking them away.
        if (!open.current) {
          const ready = toastManager.add({
            type: "success",
            title: "Your bots are ready",
            actionProps: {
              children: "Open",
              onClick: () => {
                toastManager.close(ready);
                goToBot(end);
              },
            },
          });
        }
      }
      return end;
    });
    launchInFlight = going;
    void follow(going);
  };
  // Closed while it was starting and opened again: wait for the same one.
  const followRef = useRef(follow);
  followRef.current = follow;
  useEffect(() => {
    if (launchInFlight) void followRef.current(launchInFlight);
  }, []);

  // ── Coming back ────────────────────────────────────────────────────────────
  const { edits } = setup;
  const justLooking = step === "hello" || step === "ai";
  useEffect(() => {
    // Nothing chosen yet: just looking in leaves no trace.
    if (finished.current || account === null || (justLooking && !draft)) return;
    saveCanonDraft({
      account,
      step: resumeTo.current ?? step,
      answers,
      asked: [...asked],
      edits,
      ...(startTried ? { startTried } : {}),
    });
  }, [account, answers, asked, draft, edits, justLooking, startTried, step]);

  const later = useCallback(async () => {
    // Also when it was opened from Settings: on a device that never finished a
    // first setup, Close would otherwise lead straight back here.
    await updateSettings({ onboardingCompleted: true, machineOnboarded: true });
    void navigate({ to: "/", replace: true });
    if (!justLooking && !launchInFlight) {
      toastManager.add({
        type: "info",
        title: "Your setup is saved",
        description: "Go on from here any time: Settings, App, Workspace setup.",
      });
    }
  }, [justLooking, navigate, updateSettings]);

  const shownProposal = useRef<unknown>(null);

  // Everybody who will be there after Start, the new ones first.
  const faces = useMemo<readonly CanonFace[]>(() => {
    if (!proposal || !setup.selections) return [];
    const { bots } = setup.selections;
    const names = botsBefore.map((bot) => bot.name);
    return [
      ...newBotsIn(proposal.bots, names).flatMap((bot) => {
        const choice = bots[bot.temp_id];
        return choice && (bot.is_main || choice.included)
          ? [{ id: bot.temp_id, name: choice.name, emoji: bot.emoji }]
          : [];
      }),
      ...botsBefore.map((bot) => ({ id: bot.id, name: bot.name, emoji: bot.emoji ?? null })),
    ];
  }, [botsBefore, proposal, setup.selections]);

  // ── Navigation ─────────────────────────────────────────────────────────────
  const gate = {
    aiReady: canonAiReady({ unoAiReady, sources: aiSources }),
    proposalReady: Boolean(proposal && setup.selections),
  };
  const go = (target: CanonStepId) => {
    if (!canReachStep(target, gate)) return;
    resumeTo.current = null;
    if (target === "setup") startSetup();
    if (target === "review") shownProposal.current = snap.proposal;
    setStep(target);
  };
  // A proposal that went away (a new run) can't stay on Bots or Start. Right
  // after opening, the person's choices take one more moment than the bots.
  const botsGone = !snap.proposal;
  useEffect(() => {
    if ((step === "review" || step === "start") && botsGone && !launching && !finished.current) {
      setStep("setup");
    }
  }, [botsGone, launching, step]);

  // The bots are ready: show them, no extra click. Once per proposal, so Back
  // to this step stays here. While a question or a sign-in is open, or something
  // couldn't be read, the person moves on by the button.
  const readyToShow =
    step === "setup" &&
    canShowBotsByItself({
      proposalReady: gate.proposalReady,
      asking: !introDone || question !== null || aiDialog !== null,
      reads: snap.reads,
      designing: snap.designing,
      designError: snap.designError,
    });
  const goesOn = readyToShow && shownProposal.current !== snap.proposal;
  useEffect(() => {
    if (!readyToShow || shownProposal.current === snap.proposal) return;
    const timer = window.setTimeout(() => {
      shownProposal.current = snap.proposal;
      setStep(resumeTo.current === "start" ? "start" : "review");
      resumeTo.current = null;
    }, READY_MS);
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
        name={balance?.name ?? null}
        keys={keys}
        ai={{
          unoAi: {
            state: unoAi,
            line:
              unoAi === "ready"
                ? formatUnoAiStatusLine({ hours, balance, subscription })
                : UNO_AI_STATE_LINE[unoAi],
          },
          onSignIn: () => void unoSignIn.signIn(),
          onRecheck: () => {
            void subscriptionAsk.refetch();
            void balanceAsk.refetch();
          },
          sources: aiSources,
          waits: yourAi.waits,
          checkingText: yourAi.checkingText,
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
          advanced: <AdvancedSshServers centered />,
        }}
        connectors={{
          rows: connectorRows,
          busy: connectorBusy,
          onConnect: (id) => void connectApp(id),
        }}
        setup={{
          screen: setupScreen({
            blocked: problem,
            introDone,
            question,
            ready: gate.proposalReady && !snap.designing,
          }),
          finds: setupFinds({ manifests: snap.manifests, phases }),
          hadBots: snap.started ? hadBots : (existingBots ?? []).length > 0,
          failures,
          designError: snap.designError,
          goesOn,
          onAnswer: answer,
          onRetry: botsUnread ? retryBots : setup.retry,
          signIn:
            botsUnread && signInNeeded
              ? { onSignIn: () => void unoSignIn.signIn(), busy: unoSignIn.busy }
              : null,
          onContinueWithout: snap.blocked ? setup.continueWithout : null,
        }}
        review={
          proposal && setup.selections
            ? {
                proposal,
                selections: setup.selections,
                manifests: snap.manifests,
                computerLabels,
                connectorAccounts,
                existingBots: botsBefore,
                ownComputers: ownGrant,
                accountSetup: aiAccount.setup,
                aiPlans: aiAccount.plans,
                modelsLoading: yourAi.isLoading,
                shortcutConflicts: setup.shortcutConflicts,
                onUpdateBot: setup.updateBot,
                onPickBotModel: setup.pickBotModel,
                onExtendBot: setup.setExtension,
              }
            : null
        }
        start={
          proposal && setup.selections
            ? {
                proposal,
                selections: setup.selections,
                manifests: snap.manifests,
                faces,
                computerLabels,
                unavailableSyncProjects,
                hasComputer: botsUseOwnComputer({
                  proposal,
                  selections: setup.selections,
                  existingBots: botsBefore,
                }),
                launching,
                startTried,
                applyProgress,
                applyError,
                onToggleProject: setup.toggleProject,
                keys: { projects: projectKeys, draft: keysDraft, onChange: setKeysDraft },
                onLaunch: launch,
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
