/**
 * Home — "start work first". Every part of it is a block of one layout the
 * person arranges (homeLayout.ts): the greeting, the composer with its
 * suggestions, Continue (chats and notifications that need you), the
 * built-in widgets and apps' own widgets. Customize lives on the page itself,
 * next to "Add a widget"; the computer lives in the header pill.
 */
import { UnoAiChatsCard } from "../../../unoai/UnoAiChatsList";
import { isAssistantProjectId, type EnvironmentId, type UnoMachineApp } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  CheckIcon,
  ChevronDownIcon,
  PaletteIcon,
  PencilIcon,
  PlusIcon,
  RotateCcwIcon,
  SlidersHorizontalIcon,
  XIcon,
} from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import * as Schema from "effect/Schema";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";

import { getLocalStorageItem, useLocalStorage } from "../../../hooks/useLocalStorage";
import { accountReachable } from "../../myuno/myUnoQueries";
import { Button } from "../../ui/button";
import { toastManager } from "../../ui/toast";
import type { BuiltInPrograms } from "../ComputerPrograms";
import { programRemoval, type ProgramTile } from "../programModel";
import { ComputerDetails, type HomeComputer } from "./ComputerPill";
import { useFirstSnapshotGraceOver, useFirstSnapshotPending } from "../../../lib/firstSnapshot";
import { HomeAppWidget, HomeAppWidgetOpen } from "./HomeAppWidget";
import { HomeComposer, type HomeStartOptions } from "./HomeComposer";
import { goalState } from "../../setup/goals";
import { useSetupProgress } from "../../setup/useSetupProgress";
import { HomeGoalButtons, useGoalWatcher } from "./HomeGoals";
import { HomeNextStepCard, isAgentOnServerPlan, useNextStep } from "./HomeNextStep";
import { isWebLite } from "../../../lite/webLite";
import { isWebApp } from "../../../webMode";
import { SelfUpdateCard } from "../../../selfUpdate/SelfUpdateNotice";
import { HomeAppWidgetPin, HomeWidgetPin } from "./HomeWidgetPin";
import { HomeUnoEntry } from "./HomeUnoEntry";
import {
  ContinueCards,
  NeedsYouPill,
  NeedsYouWidget,
  RecentChatsWidget,
  useHomeThreads,
  useSkippedQuestionThreads,
} from "./HomeThreads";
import { useSpaceScope } from "../../../spaces";
import {
  AiSpendWidget,
  AppsWidget,
  CloudUsageLink,
  CloudWidget,
  FilesWidget,
  PlanLimitsWidget,
  SitesWidget,
} from "./HomeWidgetBodies";
import {
  AddWidgetDialog,
  HOME_FIXED_BLOCK_META,
  HOME_WIDGETS,
  HomeWidgetGrid,
  type AddableAppWidget,
  type WidgetMeta,
} from "./HomeWidgets";
import {
  HOME_APP_WIDGETS_SEEN_KEY,
  HOME_FIXED_BLOCKS,
  HOME_LAYOUT_KEY,
  HOME_LAYOUT_V2_KEY,
  HOME_WIDGETS_V1_KEY,
  appIdOfBlock,
  appWidgetBlockId,
  appWidgetSpan,
  customWidgetIdeas,
  hideInProgress,
  homeLayoutReducer,
  inProgressShown,
  isAppWidgetBlockId,
  isHomeFixedBlockId,
  migrateHomeLayout,
  newAppWidgetBlocks,
  normalizeHomeLayout,
  showInProgress,
  type HomeBlockId,
  type HomeLayoutAction,
} from "./homeLayout";
import { HOME_WIDGET_IDS, attentionThreads, greeting, type HomeWidgetId } from "./homeModel";
import { useDevMode } from "../../../devMode";
import { usePersonFirstName, usePlanLimitsAvailable } from "./useHomeInfo";
import { useHomeStarters } from "./useHomeStarters";
import { useBuiltInWidgetsOnHome } from "./useBuiltInWidgetsOnHome";
import {
  selectBootstrapCompleteForActiveEnvironment,
  selectProjectsAcrossEnvironments,
  useStore,
} from "../../../store";
import { useSetupHome, type SetupHome } from "../../setup/useSetupHome";
import { useOpenDevWay } from "../../setup/useOpenDevWay";
import { AddEnvModal } from "../../AddEnvModal";
import { OwnToolsDialog, type OwnToolsTab } from "../../setup/OwnToolsDialog";
import { ConnectChoiceDialog } from "./ConnectChoiceDialog";
import type { ProjectUploadFile } from "../../../projectUpload";
import { readDroppedUploadFiles } from "../../../projectUploadPickers";
import { AssistantQuiz } from "../../assistants/AssistantQuiz";
import { planFromHermes, quizPlanHandoff } from "../../assistants/assistantQuizApi";
import { useAssistantsAvailability } from "../../assistants/useAssistants";
import { openUploadAndAsk } from "../../newProject/uploadAndAsk";
import { useDeployLiveCount } from "../../../deployApprovals/deployApprovalsStore";
import { useChatRequestsWaitingCount } from "../../../chatRequests/chatRequestsStore";
import { useFeatureFlag } from "../../../hooks/useFeatureFlags";
import { useUnifiedNeedsYouSummary } from "../../../uno2/useUnifiedNeedsYou";
import { HomePinnedWidget } from "../../../blocks/PinnedBlock";
import { QuickPinPopover } from "../../../blocks/QuickPinPopover";
import { selectPinnedItems, useWorkspaceUiStore } from "../../../uno2/workspaceUiStore";
import { BotInProgressCards, useActiveBotTasks } from "../../uno2/HomeBotSections";
import { HomeUniversalComposer } from "../../uno2/HomeUniversalComposer";
import { useHomeV2Layout } from "./useHomeV2Layout";

const LAYOUT_SCHEMA = Schema.Array(Schema.String);
/** "Everything else on Home" opened by the person (remembered per device). */
const HOME_MORE_KEY = "uno-work:home:more-open";

/** The pill that opens the assistant quiz instead of pre-filling a prompt. */
export const ASSISTANT_STARTER_ID = "example-assistant";

/**
 * The hint pills under a simple Home's box (Misha 01.10: "simple hint
 * buttons") — the same three as the console's /start. A click puts `prompt`
 * in the box and focuses it; it never sends. "I have a project" follows them.
 */
export const FIRST_SCREEN_EXAMPLES = [
  {
    id: "example-site",
    label: "A site for my business",
    prompt: "A site for my business that takes orders and sends them to me",
  },
  {
    id: "example-bot",
    label: "A Telegram bot",
    prompt: "A Telegram bot that answers my customers",
  },
  {
    // No ready-made prompt (Misha 05.10: "maybe my assistant isn't about
    // email"): the pill opens "What should your assistant do?" (AssistantQuiz).
    id: ASSISTANT_STARTER_ID,
    label: "An AI assistant",
    prompt: "",
  },
] as const;

/** The first screen's box, empty (static — no rotating examples). */
export const FIRST_SCREEN_PLACEHOLDER = "Describe it in your own words…";

/** What this place is, in one line (Misha 27.09: Uno Work + a computer + an assistant read as a pile). */
export const HOME_PLACE_LINE =
  "Your own computer in the cloud. Uno and your agents work here, even when your laptop is closed.";

/** The layout (per device) and the Customize mode. */
export function useHomeLayout() {
  // Was there a Home layout on this device before this visit? (App widgets
  // land on Home by themselves — but on an updated device not the ones that
  // already existed: see newAppWidgetBlocks.)
  const [layoutSaved] = useState(() => hasStored(HOME_LAYOUT_KEY));
  // Migration from the 0.0.82 layout (or the 0.0.81 widget list) happens once,
  // when there's no v3 layout yet.
  const [initial] = useState(() =>
    migrateHomeLayout(
      readStored(HOME_LAYOUT_V2_KEY) ?? undefined,
      readStored(HOME_WIDGETS_V1_KEY) ?? undefined,
    ),
  );
  const [stored, setStored] = useLocalStorage<ReadonlyArray<string>, ReadonlyArray<string>>(
    HOME_LAYOUT_KEY,
    initial,
    LAYOUT_SCHEMA,
  );
  const blocks = useMemo(() => normalizeHomeLayout(stored), [stored]);
  const dispatch = useCallback(
    (action: HomeLayoutAction) =>
      setStored((previous) => homeLayoutReducer(normalizeHomeLayout(previous), action)),
    [setStored],
  );
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);
  return { blocks, dispatch, editing, setEditing, adding, setAdding, layoutSaved };
}

function hasStored(key: string): boolean {
  try {
    return typeof window !== "undefined" && window.localStorage.getItem(key) !== null;
  } catch {
    return true;
  }
}

const SEEN_SCHEMA = Schema.NullOr(Schema.Array(Schema.String));

/**
 * New app widgets land on Home by themselves, once per device
 * (newAppWidgetBlocks). Runs once the computer's apps are known.
 */
function useNewAppWidgetsOnHome(input: {
  readonly layout: HomeLayout;
  readonly widgetAppIds: ReadonlyArray<string>;
  readonly ready: boolean;
}) {
  const { layout, widgetAppIds, ready } = input;
  const [seen, setSeen] = useLocalStorage<
    ReadonlyArray<string> | null,
    ReadonlyArray<string> | null
  >(HOME_APP_WIDGETS_SEEN_KEY, null, SEEN_SCHEMA);
  const idsKey = widgetAppIds.join(",");
  const { dispatch, layoutSaved } = layout;
  useEffect(() => {
    if (!ready) return;
    const next = newAppWidgetBlocks({ widgetAppIds, seen, layoutSaved });
    for (const id of next.add) dispatch({ type: "add", id });
    if (seen === null || next.seen.length !== seen.length) setSeen(next.seen);
    // widgetAppIds by value (idsKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, idsKey, seen, layoutSaved, dispatch, setSeen]);
}

function readStored(key: string): ReadonlyArray<string> | null {
  try {
    return getLocalStorageItem(key, LAYOUT_SCHEMA);
  } catch {
    return null;
  }
}

export type HomeLayout = ReturnType<typeof useHomeLayout>;

function appManifestId(app: UnoMachineApp): string | null {
  return app.source === "manifest" && app.id.startsWith("manifest:")
    ? app.id.slice("manifest:".length)
    : null;
}

export function HomeStart({
  environmentId,
  layout,
  computer,
  notices,
  builtIns,
  tiles,
  machineApps,
  appsLoading,
  machineAppsLoaded = false,
  onOpenTile,
  onTileDetails,
  hiddenApps,
  unhidingId,
  onUnhide,
  onStartTask,
  onAskUno,
}: {
  environmentId: EnvironmentId | null;
  layout: HomeLayout;
  computer: HomeComputer | null;
  /** Account / linking notices, the "your Uno computers" picker, errors. */
  notices: ReactNode;
  builtIns: BuiltInPrograms;
  tiles: ReadonlyArray<ProgramTile>;
  /** This computer's apps as the daemon reports them (widgets come from their manifests). */
  machineApps: ReadonlyArray<UnoMachineApp>;
  appsLoading: boolean;
  /** The daemon answered with this computer's apps (not loading, not failed). */
  machineAppsLoaded?: boolean;
  onOpenTile: (tile: ProgramTile) => void;
  onTileDetails: (tile: ProgramTile) => void;
  /** Found programs hidden from Home, listed under the Apps widget with "Show on Home". */
  hiddenApps: ReadonlyArray<UnoMachineApp>;
  unhidingId: string | null;
  onUnhide: (appId: string) => void;
  onStartTask: (prompt: string, options: HomeStartOptions) => Promise<void>;
  /** A new chat with `prompt` typed in, not sent. */
  onAskUno: (prompt: string) => Promise<void>;
}) {
  const { threads: allThreads, now } = useHomeThreads();
  // Spaces on (Misha 28.10): Home is the space's — only its computer's chats.
  const space = useSpaceScope();
  const threads = useMemo(
    () => (space ? allThreads.filter((thread) => thread.environmentId === space) : allThreads),
    [allThreads, space],
  );
  const skippedQuestions = useSkippedQuestionThreads(now);
  // Deploy-window requests: Home's Needs you shows for them too (13.11).
  const deployLive = useDeployLiveCount();
  // Chat requests from the cloud waiting for Start / Decline (20.11): the same.
  const chatRequestsWaiting = useChatRequestsWaitingCount();
  const bootstrapped = useStore(selectBootstrapCompleteForActiveEnvironment);
  // The computer's chats haven't come yet: "Needs you" / "In progress" would
  // appear above the widgets a moment later and push them down (S6 flicker
  // recipe c). Until then the widgets wait, so everything below the box lands
  // at once. Capped (FIRST_SNAPSHOT_MAX_WAIT_MS) for a computer that never answers.
  const firstSnapshotPending = useFirstSnapshotPending();
  // 01.10: the simple start screen unless Dev mode is on. Work 2.0 has one
  // calm Home for everyone (Dev mode's extras live in Settings → Advanced).
  const v2 = useFeatureFlag("unoWorkV2");
  const devMode = useDevMode();
  // The sidebar's Home count, item for item: Home's Needs you shows when it does.
  const needsYou = useUnifiedNeedsYouSummary({ bots: v2 });
  // The same box takes a project (Misha 01.10): Upload a project or a dropped
  // folder / .zip → New project → Upload; once it's on the computer, Uno looks
  // at it and offers to put it online. (The console's ?do=upload: WorkIntentBridge.)
  const openUpload = useCallback(
    (files?: ReadonlyArray<ProjectUploadFile>) => openUploadAndAsk(onStartTask, files),
    [onStartTask],
  );
  const dropProject = useCallback(
    (data: DataTransfer) =>
      void readDroppedUploadFiles(data).then((files) => {
        if (files.length > 0) openUpload(files);
      }),
    [openUpload],
  );
  const [ownTools, setOwnTools] = useState<OwnToolsTab | null>(null);
  const [connectChoice, setConnectChoice] = useState(false);
  const [addComputer, setAddComputer] = useState(false);
  // "An AI assistant": the quiz → the "Your assistant" card → "Set it up"
  // sends the answers to Uno on this computer ("set yourself up from these").
  const [assistantQuiz, setAssistantQuiz] = useState(false);
  const goTo = useNavigate();
  // With the assistants flow on, the card's plan opens there (files, app
  // access and the schedule are written by createLocalAssistant); without it,
  // Uno on this computer gets the answers as a message and sets itself up.
  const assistants = useAssistantsAvailability();
  const onStarter = (id: string) => {
    if (id !== ASSISTANT_STARTER_ID) return false;
    setAssistantQuiz(true);
    return true;
  };
  const firstName = usePersonFirstName(environmentId);
  // "AI plan limits" comes with Home (also on layouts saved before it), and
  // shows only where Claude Code or Codex is signed in.
  useBuiltInWidgetsOnHome(layout);
  const { available: planLimitsAvailable, pending: planLimitsPending } =
    usePlanLimitsAvailable(environmentId);
  // The same rule for "AI plan limits": until its sign-in check answers it
  // would pop into the grid later and shift the widgets after it. Same cap.
  const snapshotGraceOver = useFirstSnapshotGraceOver();
  const widgetsWaiting = !v2 && (firstSnapshotPending || (planLimitsPending && !snapshotGraceOver));
  // "A new version of Uno Work is ready · Update" (cloud computers, 0.0.113+).
  const updateNotice = isWebLite ? null : <SelfUpdateCard environmentId={environmentId} />;
  const homeStarters = useHomeStarters({ environmentId, threads, now });
  const projects = useStore(useShallow(selectProjectsAcrossEnvironments));
  const setupProgress = useSetupProgress();
  const setupHome = useSetupHome({
    projectHasChats: (cwd) => {
      const ids = new Set(
        projects.filter((project) => project.cwd === cwd).map((project) => project.id),
      );
      return threads.some((thread) => ids.has(thread.projectId));
    },
  });
  // "Move my projects here" on the first screen: the developer way (13.11).
  const openDevWay = useOpenDevWay();
  // A goal-first newcomer gets the goal buttons instead of suggestion chips.
  const goalFirst = goalState(setupProgress).goal !== null;
  const starters = goalFirst
    ? []
    : setupHome.starters.length > 0
      ? setupHome.starters
      : homeStarters;
  useGoalWatcher({ threads, machineApps });
  const nextStep = useNextStep();
  // A step to push → Home stays calm: greeting, the step, the composer, what
  // needs you. Files, apps, widgets and other goals wait under one row.
  const calm = nextStep.step !== null;
  const [moreOpen, setMoreOpen] = useLocalStorage(HOME_MORE_KEY, false, Schema.Boolean);
  const showAll = !calm || moreOpen || layout.editing;

  const widgetApps = useMemo(() => {
    const out = new Map<string, UnoMachineApp>();
    for (const app of machineApps) {
      const id = appManifestId(app);
      if (id && app.widget) out.set(id, app);
    }
    return out;
  }, [machineApps]);

  const widgetAppIdSet = useMemo(() => new Set(widgetApps.keys()), [widgetApps]);

  useNewAppWidgetsOnHome({
    layout,
    widgetAppIds: [...widgetApps.keys()],
    ready: machineAppsLoaded,
  });

  const available = useMemo<HomeBlockId[]>(
    () => [
      ...HOME_FIXED_BLOCKS,
      ...HOME_WIDGET_IDS.filter(
        (id) =>
          (id !== "sites" || accountReachable()) &&
          (id !== "computer" || computer !== null) &&
          (id !== "plan-limits" || planLimitsAvailable),
      ),
    ],
    [computer, planLimitsAvailable],
  );
  const shown = layout.blocks.filter((id) =>
    isAppWidgetBlockId(id) ? widgetApps.has(appIdOfBlock(id)) : available.includes(id),
  );
  // Calm: the fixed blocks first, the widgets below "Also here" once opened.
  const split = calm && !layout.editing;
  const primaryBlocks = split ? shown.filter(isHomeFixedBlockId) : shown;
  const secondaryBlocks = split && moreOpen ? shown.filter((id) => !isHomeFixedBlockId(id)) : [];
  const appWidgets = useMemo<AddableAppWidget[]>(
    () =>
      [...widgetApps.entries()].map(([id, app]) => ({
        id: appWidgetBlockId(id),
        name: app.name,
        icon: app.icon,
        iconImage: app.iconImage,
        title: app.widget?.title ?? app.name,
      })),
    [widgetApps],
  );
  const ideas = useMemo(
    () =>
      customWidgetIdeas(
        // The person's own apps (built here, from the App Store, containers they
        // started) — not the computer's services.
        tiles.filter((tile) => programRemoval(tile) !== null).map((tile) => tile.name),
      ),
    [tiles],
  );

  const metaOf = (id: HomeBlockId): WidgetMeta => {
    // The simple Home calls the continue block "In progress" (its Hide says so too).
    if (id === "continue" && !devMode) {
      return {
        ...HOME_FIXED_BLOCK_META.continue,
        title: "In progress",
        description: "The chats Uno and your agents are working on",
      };
    }
    if (isHomeFixedBlockId(id)) return HOME_FIXED_BLOCK_META[id];
    if (isAppWidgetBlockId(id)) {
      const app = widgetApps.get(appIdOfBlock(id));
      return {
        title: app?.widget?.title ?? app?.name ?? "App widget",
        description: app ? `A widget of ${app.name}` : "",
        icon: app?.icon ? <span className="text-[13px] leading-none">{app.icon}</span> : null,
        span: appWidgetSpan(app?.widget?.size ?? "medium"),
      };
    }
    // A project just set up names the Files widget (its material is inside).
    if (id === "files" && setupHome.fresh && setupHome.project && !goalFirst) {
      return { ...HOME_WIDGETS.files, title: setupHome.project.name };
    }
    return HOME_WIDGETS[id];
  };

  const renderWidget = (id: HomeWidgetId): { body: ReactNode; action?: ReactNode } => {
    switch (id) {
      case "files":
        return {
          body: (
            <FilesWidget
              environmentId={environmentId}
              folder={setupHome.fresh && !goalFirst ? setupHome.project : null}
            />
          ),
          action: <CloudUsageLink environmentId={environmentId} />,
        };
      case "apps":
        return {
          body: (
            <AppsWidget
              builtIns={builtIns}
              tiles={tiles}
              loading={appsLoading}
              onOpenTile={onOpenTile}
              onTileDetails={onTileDetails}
              hiddenApps={hiddenApps}
              unhidingId={unhidingId}
              onUnhide={onUnhide}
            />
          ),
        };
      case "computer":
        return { body: computer ? <ComputerDetails computer={computer} compact /> : null };
      case "needs-you":
        return { body: <NeedsYouWidget threads={threads} now={now} /> };
      case "recent-chats":
        return {
          body: <RecentChatsWidget threads={threads} now={now} onNewChat={builtIns.onNewChat} />,
        };
      case "cloud":
        return {
          body: <CloudWidget environmentId={environmentId} />,
          action: <HomeWidgetPin id="cloud" />,
        };
      case "sites":
        return { body: <SitesWidget />, action: <HomeWidgetPin id="sites" /> };
      case "ai-spend":
        return {
          body: <AiSpendWidget environmentId={environmentId} />,
          action: <HomeWidgetPin id="ai-spend" />,
        };
      case "plan-limits":
        return {
          body: <PlanLimitsWidget environmentId={environmentId} />,
          action: <HomeWidgetPin id="plan-limits" />,
        };
    }
  };

  const render = (id: HomeBlockId): { body: ReactNode; action?: ReactNode } => {
    if (isAppWidgetBlockId(id)) {
      const app = widgetApps.get(appIdOfBlock(id));
      return app
        ? {
            body: <HomeAppWidget app={app} environmentId={environmentId} />,
            action: (
              <>
                <HomeAppWidgetPin app={app} environmentId={environmentId} />
                <HomeAppWidgetOpen app={app} environmentId={environmentId} />
              </>
            ),
          }
        : { body: null };
    }
    switch (id) {
      case "greeting":
        return {
          body: (
            <div>
              <h1 className="text-[28px] font-semibold tracking-tight" data-testid="home-greeting">
                {greeting(new Date(now).getHours())}
                {firstName ? `, ${firstName}` : null}
              </h1>
              <p className="mt-1 text-sm text-muted-foreground" data-testid="home-subtitle">
                {setupHome.project && !calm ? (
                  <>
                    Working on{" "}
                    <b className="font-medium text-foreground">{setupHome.project.name}</b>. What
                    should we do?
                  </>
                ) : (
                  HOME_PLACE_LINE
                )}
              </p>
              {layout.editing ? null : (
                <div className="mt-5">
                  <HomeNextStepCard
                    state={nextStep}
                    onStartTask={(prompt, folder) =>
                      void onStartTask(prompt, {
                        folder,
                        modelSelection: null,
                        runtimeMode: null,
                      })
                    }
                    onAskUno={(prompt) => void onAskUno(prompt)}
                  />
                </div>
              )}
            </div>
          ),
        };
      case "composer":
        return {
          body: (
            <div className="flex flex-col gap-4">
              <HomeComposer
                environmentId={environmentId}
                starters={starters}
                defaultFolder={setupHome.project}
                onStart={onStartTask}
                onUploadProject={() => openUpload()}
                onDropProject={dropProject}
              />
              <NeedsYouPill threads={threads} now={now} />
            </div>
          ),
        };
      case "continue":
        return {
          body: (
            <div className="flex flex-col gap-4">
              <ContinueCards threads={threads} now={now} />
              <UnoAiChatsCard />
            </div>
          ),
        };
      default:
        return renderWidget(id);
    }
  };

  // Work 2.0: sections and widgets follow the account's `ui.home` (synced, undoable).
  const homeV2 = useHomeV2Layout({
    enabled: v2,
    deviceBlocks: layout.blocks,
    available,
    widgetAppIds: widgetAppIdSet,
    metaOf,
    render,
  });

  if (!devMode || v2) {
    // Work 2.0: Needs you is a section of its own, always there when something
    // waits — not a second copy among the widgets.
    const widgetBlocks = shown.filter(
      (id) => !isHomeFixedBlockId(id) && !(v2 && id === "needs-you"),
    );
    const waiting = attentionThreads(threads, now, skippedQuestions);
    // A newcomer (no chats yet) gets one box, the pills and one quiet line, nothing else:
    // no greeting, next step, empty sections, widgets or Customize.
    // (The assistant's own chats — Telegram & co — don't count: not on Home.)
    // Work 2.0: never — Home is the calm home base from the first visit.
    const firstScreen =
      !v2 &&
      bootstrapped &&
      !layout.editing &&
      !threads.some((thread) => !isAssistantProjectId(thread.projectId));
    // Came to put their own agent on this computer (flow-agent 15.10): the
    // first screen leads with its sign-in and the steps after it.
    const agentStartCard =
      isAgentOnServerPlan(nextStep.plan) && nextStep.step !== null ? (
        <HomeNextStepCard
          state={nextStep}
          onStartTask={(prompt, folder) =>
            void onStartTask(prompt, {
              folder,
              modelSelection: null,
              runtimeMode: null,
            })
          }
          onAskUno={(prompt) => void onAskUno(prompt)}
        />
      ) : null;
    const ownAgentLine = (
      <p className="px-1 text-center text-[13px] text-muted-foreground" data-testid="home-own-ways">
        <button
          type="button"
          onClick={() => setConnectChoice(true)}
          className="hover:text-foreground hover:underline"
          data-testid="home-connect-choice"
        >
          Connect your AI or other computers →
        </button>
      </p>
    );
    const ownToolsDialog = (
      <>
        <ConnectChoiceDialog
          open={connectChoice}
          onOpenChange={setConnectChoice}
          onUseFromAi={() => setOwnTools("agent")}
          onAddComputer={() => setAddComputer(true)}
        />
        <AddEnvModal open={addComputer} onOpenChange={setAddComputer} />
        <OwnToolsDialog
          open={ownTools !== null}
          tab={ownTools ?? "agent"}
          onTabChange={setOwnTools}
          onOpenChange={(open) => {
            if (!open) setOwnTools(null);
          }}
        />
      </>
    );
    if (assistantQuiz) {
      return (
        <div
          className="mx-auto flex w-full max-w-3xl flex-col gap-4 pt-6 pb-16 sm:pt-12"
          data-testid="home-assistant-quiz"
        >
          <button
            type="button"
            onClick={() => setAssistantQuiz(false)}
            className="w-fit text-sm font-medium text-muted-foreground hover:text-foreground"
          >
            ← Back
          </button>
          <AssistantQuiz
            onSetUp={(turn) => {
              setAssistantQuiz(false);
              if (assistants === "on" && turn.hermes) {
                quizPlanHandoff.set(planFromHermes(turn.hermes));
                void goTo({ to: "/assistants", search: { view: "new" } });
                return;
              }
              const message = turn.hermes?.setup_message?.trim();
              if (message) void onAskUno(message);
            }}
            onOwnAgent={() => {
              setAssistantQuiz(false);
              setOwnTools("agent");
            }}
          />
          {ownToolsDialog}
        </div>
      );
    }
    if (firstScreen) {
      return (
        <div
          className="mx-auto flex min-h-full w-full max-w-[680px] flex-col justify-center gap-4 pt-6 pb-[14vh]"
          data-testid="home-simple"
          data-first-screen=""
        >
          {notices}
          {updateNotice}
          {agentStartCard}
          <h1
            className="mb-2 text-center text-[28px] font-semibold tracking-tight"
            data-testid="home-greeting"
          >
            What do you want to build?
          </h1>
          <HomeComposer
            environmentId={environmentId}
            starters={FIRST_SCREEN_EXAMPLES}
            onStarter={onStarter}
            defaultFolder={setupHome.project}
            onStart={onStartTask}
            minimal
            placeholder={FIRST_SCREEN_PLACEHOLDER}
            ariaLabel="What do you want to build?"
            onUploadProject={() => openUpload()}
            // A cloud computer: projects come over from the laptop into it (13.11).
            {...(isWebApp ? { onMoveProjects: () => void openDevWay() } : {})}
            onDropProject={dropProject}
          />
          {ownAgentLine}
          {ownToolsDialog}
        </div>
      );
    }
    return (
      <div
        className="mx-auto flex w-full max-w-3xl flex-col gap-7 pt-6 pb-16 sm:pt-16"
        data-testid="home-simple"
      >
        {notices}
        {updateNotice}
        {setupHome.banner ? <SetupDoneBanner setup={setupHome} /> : null}
        <div className="flex flex-col gap-1">
          <h1 className="text-[28px] font-semibold tracking-tight" data-testid="home-greeting">
            {greeting(new Date(now).getHours())}
            {firstName ? `, ${firstName}` : null}
          </h1>
          {setupHome.project ? (
            <p className="text-sm text-muted-foreground" data-testid="home-subtitle">
              Working on <b className="font-medium text-foreground">{setupHome.project.name}</b>
            </p>
          ) : null}
        </div>
        {v2 || layout.editing || nextStep.step?.id === "pick_goal" ? null : (
          <HomeNextStepCard
            state={nextStep}
            onStartTask={(prompt, folder) =>
              void onStartTask(prompt, {
                folder,
                modelSelection: null,
                runtimeMode: null,
              })
            }
            onAskUno={(prompt) => void onAskUno(prompt)}
          />
        )}
        {v2 ? (
          <div className="flex flex-col gap-3">
            <HomeUniversalComposer
              environmentId={environmentId}
              defaultFolder={setupHome.project}
              onStart={onStartTask}
              onDropProject={dropProject}
            />
            <HomeV2QuickShelf
              editingWidgets={layout.editing}
              onToggleWidgets={() => layout.setEditing(!layout.editing)}
            />
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            <HomeComposer
              environmentId={environmentId}
              starters={[]}
              defaultFolder={setupHome.project}
              onStart={onStartTask}
              placeholder="What do you want to build?"
              onDropProject={dropProject}
            />
            {ownAgentLine}
            {ownToolsDialog}
          </div>
        )}
        {(
          v2
            ? homeV2.needsYouShown && needsYou.total > 0
            : waiting.length > 0 || deployLive > 0 || chatRequestsWaiting > 0
        ) ? (
          <section className="flex flex-col gap-2" data-testid="home-needs-you-section">
            <HomeSectionTitle>Needs you</HomeSectionTitle>
            <NeedsYouWidget threads={threads} now={now} />
          </section>
        ) : null}
        {/* No empty "In progress": the section shows only with something in it.
            A widget like the others (Misha 08.10): "Hide" takes it off Home,
            Customize → Add widget brings it back; the choice is the layout's. */}
        {(v2 ? homeV2.inProgressShown : inProgressShown(layout.blocks)) ? (
          <section
            className="hidden flex-col gap-2 has-[[data-testid=home-bot-in-progress]]:flex has-[[data-testid=home-continue]]:flex"
            data-testid="home-in-progress"
          >
            <div className="flex items-center gap-2">
              <HomeSectionTitle>In progress</HomeSectionTitle>
              <button
                type="button"
                onClick={() => {
                  if (v2) homeV2.hideInProgress();
                  else layout.dispatch(hideInProgress());
                  toastManager.add({
                    type: "success",
                    title: "In progress is off Home",
                    description: "Customize → Add widget brings it back.",
                    actionProps: {
                      children: "Undo",
                      onClick: () =>
                        v2 ? homeV2.showInProgress() : layout.dispatch(showInProgress()),
                    },
                  });
                }}
                aria-label="Hide In progress from Home"
                data-testid="home-in-progress-hide"
                className="ml-auto flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] text-muted-foreground/70 transition-colors hover:bg-accent hover:text-foreground"
              >
                <XIcon className="size-3" />
                Hide
              </button>
            </div>
            {v2 ? <HomeBotInProgress now={now} /> : null}
            <ContinueCards threads={threads} now={now} withoutWaiting hideWhenEmpty />
          </section>
        ) : null}

        {layout.editing ? (
          <div
            className="flex flex-wrap items-center gap-2 rounded-xl bg-muted/50 px-3 py-2"
            data-testid="home-customize-bar"
          >
            <p className="mr-auto text-xs text-muted-foreground">
              Widgets: drag to rearrange, × to hide.
            </p>
            <Button
              size="xs"
              variant="ghost"
              onClick={() => (v2 ? homeV2.reset() : layout.dispatch({ type: "reset" }))}
              data-testid="home-customize-reset"
            >
              <RotateCcwIcon />
              Reset
            </Button>
            <Button size="xs" variant="outline" onClick={() => layout.setAdding(true)}>
              <PlusIcon />
              Add widget
            </Button>
            <Button
              size="xs"
              onClick={() => layout.setEditing(false)}
              data-testid="home-customize-done"
            >
              <CheckIcon />
              Done
            </Button>
          </div>
        ) : null}
        {/* Above the widgets it changes (Misha 11.10), not under them. In Work 2.0,
            Widgets lives inside HomeV2QuickShelf so there are not two separate Customize rows. */}
        {v2 || layout.editing || widgetsWaiting ? null : (
          <button
            type="button"
            onClick={() => layout.setEditing(true)}
            data-testid="home-customize"
            className="flex items-center gap-1 self-end rounded-full px-2 py-0.5 text-[11px] text-muted-foreground/70 transition-colors hover:bg-accent hover:text-foreground"
          >
            <PencilIcon className="size-3" />
            Customize widgets
          </button>
        )}
        {v2 ? (
          homeV2.grid.ids.length > 0 && (layout.editing || !widgetsWaiting) ? (
            <HomeWidgetGrid
              blocks={homeV2.grid.ids}
              editing={layout.editing}
              dispatch={homeV2.grid.dispatch}
              metaOf={homeV2.grid.metaOf}
              render={homeV2.grid.render}
            />
          ) : null
        ) : widgetBlocks.length > 0 && (layout.editing || !widgetsWaiting) ? (
          <HomeWidgetGrid
            blocks={widgetBlocks}
            editing={layout.editing}
            dispatch={layout.dispatch}
            metaOf={metaOf}
            render={render}
          />
        ) : null}
        {v2 ? (
          <AddWidgetDialog
            open={layout.adding}
            onOpenChange={layout.setAdding}
            blocks={homeV2.dialog.blocks}
            available={homeV2.dialog.available}
            metaOf={metaOf}
            appWidgets={appWidgets}
            customIdeas={ideas}
            onAskForWidget={(prompt) => void onAskUno(prompt)}
            dispatch={homeV2.dialog.dispatch}
            extraRows={homeV2.dialog.extraRows}
          />
        ) : (
          <AddWidgetDialog
            open={layout.adding}
            onOpenChange={layout.setAdding}
            blocks={shown}
            available={available}
            metaOf={metaOf}
            appWidgets={appWidgets}
            customIdeas={ideas}
            onAskForWidget={(prompt) => void onAskUno(prompt)}
            dispatch={layout.dispatch}
          />
        )}
      </div>
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 pt-6 pb-16 sm:pt-12">
      {notices}
      {updateNotice}
      {setupHome.banner ? <SetupDoneBanner setup={setupHome} /> : null}

      {layout.editing ? (
        <div
          className="flex flex-wrap items-center gap-2 rounded-xl bg-muted/50 px-3 py-2"
          data-testid="home-customize-bar"
        >
          <p className="mr-auto text-xs text-muted-foreground">
            Drag blocks to rearrange, × to hide. The composer can move but stays.
          </p>
          <Button size="xs" variant="ghost" onClick={() => layout.dispatch({ type: "reset" })}>
            <RotateCcwIcon />
            Reset
          </Button>
          <Button size="xs" variant="outline" onClick={() => layout.setAdding(true)}>
            <PlusIcon />
            Add widget
          </Button>
          <Button
            size="xs"
            onClick={() => layout.setEditing(false)}
            data-testid="home-customize-done"
          >
            <CheckIcon />
            Done
          </Button>
        </div>
      ) : null}

      <HomeWidgetGrid
        blocks={primaryBlocks}
        editing={layout.editing}
        dispatch={layout.dispatch}
        metaOf={metaOf}
        render={render}
      />

      {calm && !layout.editing ? (
        <button
          type="button"
          onClick={() => setMoreOpen(!moreOpen)}
          aria-expanded={moreOpen}
          className="flex items-center gap-1.5 self-start rounded-full px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          data-testid="home-more"
        >
          <ChevronDownIcon
            className={`size-3.5 transition-transform ${moreOpen ? "rotate-180" : ""}`}
          />
          {moreOpen ? "Show less" : "Also here: your files, apps, chats and other things to start"}
        </button>
      ) : null}

      {showAll && !layout.editing ? (
        <HomeAlsoHere
          goalButtons={nextStep.step?.id !== "pick_goal"}
          assistant={nextStep.plan?.aiAvailable !== false && nextStep.step?.id !== "talk_to_uno"}
        />
      ) : null}

      {!showAll || layout.editing ? null : (
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => layout.setAdding(true)}
            className="flex items-center gap-1.5 rounded-full px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <PlusIcon className="size-3.5" />
            Add a widget
          </button>
          <button
            type="button"
            onClick={() => layout.setEditing(true)}
            data-testid="home-customize"
            className="ml-auto flex items-center gap-1.5 rounded-full px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <PencilIcon className="size-3.5" />
            Customize widgets
          </button>
        </div>
      )}

      {secondaryBlocks.length > 0 ? (
        <HomeWidgetGrid
          blocks={secondaryBlocks}
          editing={false}
          dispatch={layout.dispatch}
          metaOf={metaOf}
          render={render}
        />
      ) : null}

      <AddWidgetDialog
        open={layout.adding}
        onOpenChange={layout.setAdding}
        blocks={shown}
        available={available}
        metaOf={metaOf}
        appWidgets={appWidgets}
        customIdeas={ideas}
        onAskForWidget={(prompt) => void onAskUno(prompt)}
        dispatch={layout.dispatch}
      />
    </div>
  );
}

/**
 * The calm, secondary part of Home: other goals to start and the assistant.
 * The assistant only when AI can answer (Rama 26.09: "write in Telegram" with
 * zero AI hours ended in "Insufficient LLM credits").
 */
function HomeAlsoHere({ goalButtons, assistant }: { goalButtons: boolean; assistant: boolean }) {
  if (!goalButtons && !assistant) return null;
  return (
    <section className="flex flex-col gap-3" data-testid="home-also-here">
      {goalButtons ? (
        <div className="flex flex-col gap-2">
          <p className="text-xs text-muted-foreground">Start something else</p>
          <HomeGoalButtons />
        </div>
      ) : null}
      {assistant ? <HomeUnoEntry /> : null}
    </section>
  );
}

function HomeV2QuickShelf(props: {
  readonly editingWidgets: boolean;
  readonly onToggleWidgets: () => void;
}) {
  const navigate = useNavigate();
  const pinnedItems = useWorkspaceUiStore(selectPinnedItems);
  const setEditingSidebar = useWorkspaceUiStore((state) => state.setEditingSidebar);

  return (
    <div className="flex flex-col gap-2.5" data-testid="home-v2-quick-shelf">
      {pinnedItems.length > 0 ? (
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <HomePinnedWidget />
          </div>
          <QuickPinPopover testId="home-shelf-quick-pin" className="mt-1 shrink-0" />
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 px-1 text-xs text-muted-foreground">
        {pinnedItems.length === 0 ? (
          <QuickPinPopover
            testId="home-shelf-pin-empty"
            className="inline-flex h-auto w-auto items-center gap-1.5 rounded-md px-1 py-0.5 text-xs text-muted-foreground hover:bg-transparent hover:text-foreground"
          >
            <PlusIcon className="size-3.5" />
            <span>Pin file, doc or site</span>
          </QuickPinPopover>
        ) : null}
        <button
          type="button"
          onClick={() => setEditingSidebar(true)}
          data-testid="home-quick-customize-sidebar"
          className="inline-flex cursor-pointer items-center gap-1.5 transition-colors hover:text-foreground"
        >
          <SlidersHorizontalIcon className="size-3" />
          Customize sidebar
        </button>
        <button
          type="button"
          onClick={props.onToggleWidgets}
          data-testid="home-customize"
          className="inline-flex cursor-pointer items-center gap-1.5 transition-colors hover:text-foreground"
        >
          <PencilIcon className="size-3" />
          {props.editingWidgets ? "Done widgets" : "Widgets"}
        </button>
        <button
          type="button"
          onClick={() =>
            void navigate({ to: "/settings/app/general", search: { tab: "appearance" } })
          }
          data-testid="home-quick-appearance"
          className="inline-flex cursor-pointer items-center gap-1.5 transition-colors hover:text-foreground"
        >
          <PaletteIcon className="size-3" />
          Appearance
        </button>
      </div>
    </div>
  );
}

/** Work 2.0: the bots' running and queued tasks, above the chats in progress. */
function HomeBotInProgress({ now }: { now: number }) {
  const tasks = useActiveBotTasks(true);
  return <BotInProgressCards tasks={tasks} now={now} />;
}

function HomeSectionTitle({ children }: { children: ReactNode }) {
  return (
    <h2 className="px-0.5 text-[11px] font-semibold tracking-[0.08em] text-muted-foreground/80 uppercase">
      {children}
    </h2>
  );
}

/** "Setup done" on Home after the guided setup, until closed. */
function SetupDoneBanner({ setup }: { setup: SetupHome }) {
  const navigate = useNavigate();
  return (
    <div
      className="flex items-center gap-3 rounded-xl border border-primary/25 bg-primary/[0.05] px-4 py-3 text-sm"
      data-testid="home-setup-done"
    >
      <CheckIcon className="size-4 shrink-0 text-primary" aria-hidden />
      <span className="min-w-0 flex-1">
        Setup done.{" "}
        {setup.skippedCount > 0 ? (
          <button
            type="button"
            className="text-primary hover:underline"
            onClick={() => void navigate({ to: "/setup", search: { step: setup.finishStep } })}
          >
            Finish {setup.skippedCount} skipped {setup.skippedCount === 1 ? "step" : "steps"}
          </button>
        ) : (
          "Change anything in Settings."
        )}
      </span>
      <button
        type="button"
        aria-label="Dismiss"
        onClick={setup.closeBanner}
        className="flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-muted"
      >
        <XIcon className="size-3.5" />
      </button>
    </div>
  );
}
