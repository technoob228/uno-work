/**
 * Everything the pickup needs from the account, in one place, for the entry
 * and for finishing a press later (`PickupResume`): the computers as they are
 * read, the plan made of them, and the press itself.
 *
 * @module components/onboarding/pickup/usePickupSetup
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useShallow } from "zustand/react/shallow";

import { aiHoursSummary } from "../../../account/aiHours";
import { setThreadBotHandler } from "../../../agentsAccess";
import { readEnvironmentApi } from "../../../environmentApi";
import { usePrimaryEnvironmentId } from "../../../environments/primary";
import { useSavedEnvironmentRuntimeStore } from "../../../environments/runtime";
import { useUpdateSettings } from "../../../hooks/useSettings";
import { newCommandId, newProjectId } from "../../../lib/utils";
import { unoCloudStateQueryOptions } from "../../../lib/workspaceReactQuery";
import { selectProjectsAcrossEnvironments, useStore } from "../../../store";
import { useVisibleComputers } from "../../../uno2/baseHosts";
import { getSharedFluidBotsClient } from "../../../uno2/fluidBotsClient";
import { canonAccountKey } from "../../../uno2/onboarding/canon/canonDraft";
import {
  canonAiReady,
  canonWorkingStyle,
  mergeSetupScans,
} from "../../../uno2/onboarding/canon/canonFlow";
import { CANON_IMPORT_ROWS } from "../../../uno2/onboarding/canon/canonLaunch";
import { withDefaultModelPicks } from "../../../uno2/onboarding/canon/canonModelDefaults";
import { profileRequest } from "../../../uno2/onboarding/canon/canonSetupRun";
import { buildConnectedOnboardingEnvironments } from "../../../uno2/onboarding/connectedEnvironments";
import {
  applyMagicImport,
  languageName,
  localUndoStorage,
} from "../../../uno2/onboarding/magic/importPlan";
import {
  fetchOnboardingProfile,
  fetchSetupScan,
} from "../../../uno2/onboarding/magic/setupScanClient";
import { setupComputers } from "../../../uno2/onboarding/newBotComputers";
import {
  applyOnboardingProposal,
  buildInitialReviewSelections,
} from "../../../uno2/onboarding/onboardingApply";
import type { OnboardingConnectedAiSourceRef } from "../../../uno2/onboarding/onboardingContract";
import {
  buildComputerEnvironmentMap,
  createOnboardingProjectSyncDeps,
} from "../../../uno2/onboarding/onboardingProjectSync";
import {
  type NewBots,
  type PickupJob,
  savePickupJob,
  updatePickupJob,
} from "../../../uno2/onboarding/pickup/pickupJob";
import {
  type PickupPlan,
  type PickupProject,
  planPickup,
} from "../../../uno2/onboarding/pickup/pickupPlan";
import { keepOffCloud, syncPickupProjects } from "../../../uno2/onboarding/pickup/pickupProjects";
import {
  MORNING,
  pickupProposal,
  pickupQuiz,
  projectKey,
  projectsToSync,
} from "../../../uno2/onboarding/pickup/pickupProposal";
import { PickupReader, type PickupReaderState } from "../../../uno2/onboarding/pickup/pickupReader";
import { handOver, type HandOverDeps, sayUntold } from "../../../uno2/onboarding/pickup/pickupRun";
import { withoutKept } from "../../../uno2/onboarding/pickup/pickupScreen";
import {
  finishRest,
  type PickupStart,
  type RestDeps,
  startPickup,
} from "../../../uno2/onboarding/pickup/pickupStart";
import { connectorTitle, joinNames } from "../../../uno2/onboarding/teamDesign";
import type { ConnectedComputer } from "../../../uno2/types";
import { useAccountAiSetup } from "../../../uno2/useAiSetup";
import { uno2QueryKeys, useFluidBots, useWorkConnectors } from "../../../uno2/useUno2Data";
import { accountReachable, balanceQuery, subscriptionQuery } from "../../myuno/myUnoQueries";
import { projectsAgreed } from "../../projectSync/ProjectSyncWelcome";
import { toastManager } from "../../ui/toast";
import { useNowTick } from "../../uno2/AISourcesView";
import { buildBotConnectorChoices, connectorGrantsByAccount } from "../../uno2/BotSettingsChoices";

const PROVIDER: Readonly<Record<string, OnboardingConnectedAiSourceRef["provider"]>> = {
  claude: "anthropic",
  chatgpt: "openai",
  gemini: "gemini",
};

/** The plans' models decide what a new bot thinks with; a slow list isn't waited for longer. */
const PLANS_WAIT_MS = 6_000;

export interface PickupSetup {
  /** Whose it is; null while the account isn't known. */
  readonly account: string | null;
  readonly accountPending: boolean;
  /** "none": no plan, no key, no Uno AI. */
  readonly ai: "ready" | "none";
  readonly recheckAi: () => void;
  readonly botsProblem: "sign-in" | "unread" | null;
  readonly retryBots: () => void;
  readonly reading: PickupReaderState;
  /** Null until enough is known to show it. */
  readonly plan: PickupPlan | null;
  readonly computers: readonly ConnectedComputer[];
  /** Names of the connected apps the main bot gets. */
  readonly apps: readonly string[];
  /** The chats as they are now, for a plan that has been on the screen for a while. */
  readonly planNow: () => Promise<PickupPlan | null>;
  readonly start: (job: PickupJob, plan: PickupPlan, options?: StartOptions) => PickupStart;
  /** What a closed window left behind the chats, and nothing else. */
  readonly finishRest: (job: PickupJob) => Promise<void>;
}

interface StartOptions {
  readonly onGiven?: ((key: string) => void) | undefined;
  /** Chats that join later: nobody sums up again. */
  readonly quiet?: boolean | undefined;
}

export function usePickupSetup(input: {
  readonly rerun: boolean;
  /** Only these computers; all of the person's without it. */
  readonly only?: ((computer: ConnectedComputer) => boolean) | undefined;
}): PickupSetup {
  const { rerun, only } = input;
  const queryClient = useQueryClient();
  const { updateSettings } = useUpdateSettings();

  // ── The account and its AI ────────────────────────────────────────────────
  const reachable = accountReachable();
  const subscriptionAsk = useQuery({ ...subscriptionQuery(), enabled: reachable });
  const balanceAsk = useQuery({ ...balanceQuery(), enabled: reachable });
  const subscription = subscriptionAsk.data ?? null;
  const balance = balanceAsk.data ?? null;
  const unoAiReady =
    !reachable ||
    aiHoursSummary({ subscription, balance }) !== null ||
    (balance !== null && (balance.balanceUsd > 0 || balance.aiBalanceUsd > 0)) ||
    subscription?.status === "active" ||
    subscription?.status === "trialing";
  const ai = useAccountAiSetup({ nowMs: useNowTick() });
  const { yourAi } = ai;
  const aiPending =
    yourAi.isLoading || (reachable && (subscriptionAsk.isPending || balanceAsk.isPending));
  const aiReady = canonAiReady({
    unoAiReady,
    sources: [
      ...yourAi.plans.map((plan) => ({ state: plan.state })),
      ...yourAi.keys.map((key) => ({ state: key.state })),
    ],
  });
  const [plansLate, setPlansLate] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setPlansLate(true), PLANS_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, []);

  // ── Computers, apps, bots ─────────────────────────────────────────────────
  const all = useVisibleComputers();
  const computers = useMemo(() => (only ? all.filter(only) : all), [all, only]);
  const primaryId = usePrimaryEnvironmentId();
  const listed = useQuery(unoCloudStateQueryOptions(primaryId)).isFetched;
  const connecting = useSavedEnvironmentRuntimeStore((state) =>
    Object.values(state.byId).some((one) => one.connectionState === "connecting"),
  );
  const { connectors } = useWorkConnectors();
  const connected = useMemo(
    () => [...new Set(connectors.filter((one) => one.connected).map((one) => one.provider))],
    [connectors],
  );
  const bots = useFluidBots();
  const existing = bots.data;

  const [reader] = useState(() => new PickupReader());
  const reading = useSyncExternalStore(reader.subscribe, reader.snapshot);
  useEffect(
    () => reader.see(computers, !listed || connecting),
    [computers, connecting, listed, reader],
  );

  const modelsKnown = !aiPending || plansLate;
  const plan = useMemo(
    () =>
      reading.ready && existing && modelsKnown
        ? planPickup({ readings: reading.readings, existingBots: existing, now: Date.now() })
        : null,
    [existing, modelsKnown, reading.readings, reading.ready],
  );

  const storeProjects = useStore(useShallow(selectProjectsAcrossEnvironments));
  // What the press goes by is what is true when it is pressed.
  const now = {
    ai,
    all,
    connected,
    connectors,
    existing: existing ?? [],
    reading,
    storeProjects,
    unoAiReady,
    updateSettings,
  };
  const nowRef = useRef(now);
  nowRef.current = now;

  const { refetch: refetchBots } = bots;
  const planNow = useCallback(async (): Promise<PickupPlan | null> => {
    const [fresh, state] = await Promise.all([refetchBots(), reader.refresh()]);
    return fresh.data
      ? planPickup({ readings: state.readings, existingBots: fresh.data, now: Date.now() })
      : null;
  }, [reader, refetchBots]);

  const start = useCallback(
    (job: PickupJob, whole: PickupPlan, options: StartOptions = {}): PickupStart => {
      const at = nowRef.current;
      const plan = withoutKept(whole, new Set(job.keptChats));
      const existingBots = at.existing;
      const manifests = at.reading.readings.flatMap((one) => one.manifest ?? []);
      const quiz = pickupQuiz(job.lang);
      const sources: OnboardingConnectedAiSourceRef[] = at.ai.yourAi.plans.flatMap((one) => {
        const provider = PROVIDER[one.family];
        return one.state === "ready" && provider
          ? [
              {
                id: one.sourceId ?? one.key,
                provider,
                label: one.title,
                default_model: one.models[0]?.id ?? "",
              },
            ]
          : [];
      });
      if (at.unoAiReady) {
        sources.push({ id: "uno-ai", provider: "uno", label: "Uno AI", default_model: "uno/smart" });
      }
      const proposal = pickupProposal({
        plan,
        quiz,
        manifests,
        connectedAiSources: sources,
        connectedEnvironments: buildConnectedOnboardingEnvironments(at.all),
        connectedConnectors: at.connected,
        existingBots,
      });
      const selections = withDefaultModelPicks(
        buildInitialReviewSelections(proposal),
        proposal,
        at.ai.plans,
        new Set(),
        at.ai.prefs,
      );
      const client = botsClient();
      const settled = () =>
        at.updateSettings({ onboardingCompleted: true, machineOnboarded: true }).catch(() => undefined);
      const mainIsNew = plan.bots.some((bot) => bot.isMain && bot.botId === null);
      // Those of a press that broke off, and what is found now.
      const projects = new Map(
        [...(job.projects ?? []), ...projectsToSync(plan)].map((one) => [projectKey(one), one]),
      );
      // The entry has just said what goes to the cloud: nothing asks or tells it again.
      if (projects.size > 0) projectsAgreed();
      if (job.keptProjects.length > 0) {
        void keepOff([...projects.values()], new Set(job.keptProjects), at);
      }

      const started = startPickup({
        job: { ...job, projects: [...projects.values()] },
        plan,
        had: new Set(existingBots.map((bot) => bot.id)),
        hello: mainIsNew || job.hello ? { brief: MORNING } : undefined,
        quiet: options.quiet,
        makeBots: (onBots) =>
          applyOnboardingProposal({
            proposal,
            selections,
            quiz,
            manifests,
            rerun,
            keepBotIds: new Set(existingBots.map((bot) => bot.id)),
            // The person's own computers are not opened to bots here: a chat there keeps
            // running under its own rules, and a bot that needs more asks for it.
            computers: setupComputers(at.all, [], new Set()),
            withoutGreeting: true,
            onBots: (made) => {
              void queryClient.invalidateQueries({ queryKey: uno2QueryKeys.bots });
              onBots(made);
            },
            deps: {
              botsClient: client,
              accountAiSetup: at.ai.setup,
              aiPlans: at.ai.plans,
              connectorGrants: (ids) =>
                connectorGrantsByAccount(ids, buildBotConnectorChoices(at.connectors)),
              completeOnboardingSettings: async () => void (await settled()),
            },
          }),
        giveChats: (chats) =>
          handOver({
            ...chats,
            deps: {
              client,
              setHandler: setThreadBotHandler,
              online: (environmentId) =>
                nowRef.current.all.some(
                  (one) => one.environmentId === environmentId && one.status === "online",
                ),
            },
          }),
        save: savePickupJob,
        rest: restOf(job, at),
        onGiven: (chat) => options.onGiven?.(chat.key),
      });

      // The chats are with the bots: an entry that ends here never comes back by itself.
      void started.landed.then(settled, () => undefined);
      void started.done.then(
        ({ result }) => {
          void queryClient.invalidateQueries({ queryKey: uno2QueryKeys.bots });
          tellStayed(result.stayed.length);
        },
        () => undefined,
      );
      return {
        ...started,
        // The list has to know the bot before its chat opens.
        landed: started.landed.then(async (botId) => {
          await queryClient.refetchQueries({ queryKey: uno2QueryKeys.bots });
          return botId;
        }),
      };
    },
    [queryClient, rerun],
  );

  const rest = useCallback(
    (job: PickupJob) => finishRest(job, restOf(job, nowRef.current)),
    [],
  );
  const retryBots = useCallback(() => void refetchBots(), [refetchBots]);
  return {
    account: canonAccountKey(balance?.userId, reachable),
    accountPending: reachable && balanceAsk.isPending,
    ai: aiReady || aiPending ? "ready" : "none",
    recheckAi: yourAi.refetch,
    botsProblem:
      existing || bots.errorUpdateCount === 0
        ? null
        : bots.signInNeeded || bots.authRequired
          ? "sign-in"
          : "unread",
    retryBots,
    reading,
    plan,
    computers: all,
    apps: connected.map(connectorTitle),
    planNow,
    start,
    finishRest: rest,
  };
}

/** The shared client, with what the pickup needs of it. */
function botsClient(): HandOverDeps["client"] & ReturnType<typeof getSharedFluidBotsClient> {
  return getSharedFluidBotsClient() as ReturnType<typeof botsClient>;
}

/** A bot that got its chats before the window closed says so first. */
export const sayWhatWasLeft = (job: PickupJob): Promise<void> =>
  sayUntold({ client: botsClient() }, job, savePickupJob);

type AtPress = {
  readonly all: readonly ConnectedComputer[];
  readonly reading: PickupReaderState;
  readonly storeProjects: Parameters<typeof createOnboardingProjectSyncDeps>[0]["storeProjects"];
};

const restOf = (job: PickupJob, at: AtPress): RestDeps => ({
  syncProjects: (projects) => syncProjects(projects, new Set(job.keptProjects), at),
  bringSetup: (bots) => bringSetup(bots, job.lang, at),
  update: updatePickupJob,
});

function tellStayed(count: number): void {
  if (count === 0) return;
  toastManager.add({
    type: "info",
    title: count === 1 ? "One chat stays with you" : `${count} chats stay with you`,
    description: "They couldn’t be handed over. Open them as usual.",
  });
}

/** The computers of the projects, as they are at this moment. */
function projectsAt(projects: readonly PickupProject[], kept: ReadonlySet<string>, at: AtPress) {
  const environments = buildComputerEnvironmentMap(at.all);
  const sync = createOnboardingProjectSyncDeps({
    storeProjects: at.storeProjects,
    computers: at.all,
    manifests: at.reading.readings.flatMap((one) => one.manifest ?? []),
    readEnvApi: readEnvironmentApi,
    createProjectId: newProjectId,
    createCommandId: newCommandId,
  });
  return {
    projects,
    kept,
    deps: sync as Required<typeof sync>,
    environmentOf: (computerId: string) => environments.get(computerId) ?? null,
    syncApi: (environmentId: EnvironmentId) => readEnvironmentApi(environmentId)?.projectSync,
  };
}

/** The agreed projects go to the cloud behind the bot's chat. */
async function syncProjects(
  projects: readonly PickupProject[],
  kept: ReadonlySet<string>,
  at: AtPress,
): Promise<readonly PickupProject[]> {
  const { stuck, untold } = await syncPickupProjects(projectsAt(projects, kept, at));
  if (stuck.length === 0) return untold;
  toastManager.add({
    type: "info",
    title: `${joinNames(stuck)} ${stuck.length === 1 ? "stays" : "stay"} on your computer for now`,
    description: "The copy to the cloud didn’t start. Turn it on later on the project’s page.",
  });
  return untold;
}

/**
 * The first thing a press does: projects sync by themselves, and one the person
 * took out must not leave while the chats are handed over. What a computer
 * doesn't take now is told to it again behind the chats, until it does.
 */
async function keepOff(
  projects: readonly PickupProject[],
  kept: ReadonlySet<string>,
  at: AtPress,
): Promise<void> {
  const untold = await keepOffCloud(projectsAt(projects, kept, at));
  if (untold.length === 0) return;
  toastManager.add({
    type: "warning",
    title: `${joinNames(untold.map((project) => project.title))}: the computer isn’t answering`,
    description:
      "It doesn’t know yet that this stays off the cloud. Keep Uno Work open: it is told as soon as it’s back.",
  });
}

/**
 * The person's own rules, skills and memory from their coding agents, for the
 * bots just made. It takes a model a while to read them, so it comes after
 * the first words and never holds anything up.
 */
async function bringSetup(bots: NewBots, lang: "ru" | "en", at: AtPress): Promise<void> {
  const scans = await Promise.all(
    at.reading.readings.map((one) =>
      fetchSetupScan({ environmentId: one.computer.environmentId as EnvironmentId }).catch(
        () => null,
      ),
    ),
  );
  const scan = mergeSetupScans(scans.filter((one) => one !== null));
  const request = scan ? profileRequest(scan) : null;
  const profile = request ? await fetchOnboardingProfile(request) : null;
  const created = new Set(bots.botIds);
  const client = getSharedFluidBotsClient();
  await applyMagicImport({
    client,
    undo: localUndoStorage(),
    mainBotId: bots.mainBotId,
    createdBotIds: bots.botIds,
    keepBotIds: new Set(
      (await client.listBots()).map((bot) => bot.id).filter((id) => !created.has(id)),
    ),
    enabled: CANON_IMPORT_ROWS,
    scan,
    profile,
    style: canonWorkingStyle(
      null,
      languageName(profile?.language ?? scan?.language_hint?.code ?? lang),
    ),
  }).catch(() => undefined);
}
