/**
 * The chat-list sidebar: every chat in one flat list, newest first, not
 * grouped by project. Ported from upstream T3 Code's Sidebar v2 (#4026, made
 * default in #5672, header row #11315, bottom shelves #11595); the old
 * project-grouped sidebar lives on as `LegacySidebar.tsx` behind the Labs
 * "Sidebar (legacy)" switch, like upstream.
 *
 * Layout, top to bottom: search row (search + project scope + new project +
 * new chat), then Pinned and Active chats as cards (project / title / branch),
 * then the Snoozed shelf and the paged Settled tail, which sit at the bottom
 * while the list is short.
 *
 * What differs from upstream, and why:
 * - Data comes from this fork's zustand store (`selectSidebarThreads*`), not
 *   upstream's client-runtime atoms, and honours the fork's machine scope
 *   (Labs "All machines in one sidebar").
 * - Sections come from `Sidebar.sections.ts`: idle auto-settle is computed on
 *   the client, manual settle is server-backed (`thread.settle`).
 * - No drag between sections, no drafts block, no compact rail: the fork has
 *   no pin/active order keys, and upstream reverted the rail (#11685).
 * - Fork features kept: machine chips and offline marks on remote chats, the
 *   bot mark on agent-spawned chats, Helper (assistant) chats kept out of the
 *   main list and reachable through the project scope and the footer,
 *   "Continue on another machine", the snooze "Pick time" dialog.
 */
import { useSpaceScope } from "../spaces";
import {
  AlarmClockIcon,
  AlarmClockOffIcon,
  BotIcon,
  CheckIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  CirclePauseIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CloudOffIcon,
  EyeIcon,
  FolderGit2Icon,
  ChevronRightIcon,
  FolderIcon,
  GitBranchIcon,
  HouseIcon,
  MessageCircleQuestionIcon,
  MoreHorizontalIcon,
  PinIcon,
  PinOffIcon,
  PlusIcon,
  ShieldQuestionIcon,
  TerminalIcon,
  Undo2Icon,
} from "lucide-react";
import * as Schema from "effect/Schema";
import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type SyntheticEvent,
} from "react";
import { createPortal } from "react-dom";
import { useShallow } from "zustand/react/shallow";
import { useLocation, useParams, useRouter } from "@tanstack/react-router";
import {
  isAssistantProjectId,
  type ContextMenuItem,
  type EnvironmentId,
  type ProjectId,
  type ProjectSyncElsewhere,
  type ProviderDriverKind,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import {
  parseScopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime";

import { AGENTS_ACCESS_COPY, describeSpawnedThreadOrigin } from "../agentThreads.logic";
import { useCommandPaletteStore } from "../commandPaletteStore";
import { isElectron } from "../env";
import {
  readEnvironmentSupportsAgentThreads,
  readEnvironmentSupportsChatHandoff,
  useEnvironmentSupportsAgentThreads,
} from "../environments/agentThreadsSupport";
import { usePrimaryEnvironmentId } from "../environments/primary";
import {
  useSavedEnvironmentRegistryStore,
  useSavedEnvironmentRuntimeStore,
} from "../environments/runtime";
import { retainThreadDetailSubscription } from "../environments/runtime/service";
import { readEnvironmentApi } from "../environmentApi";
import {
  readEnvironmentSupportsThreadSettlement,
  useEnvironmentSupportsThreadSettlement,
} from "../environments/threadSettlementSupport";
import {
  readEnvironmentSupportsThreadSnooze,
  useEnvironmentSupportsThreadSnooze,
} from "../environments/threadSnoozeSupport";
import { useCopyToClipboard } from "../hooks/useCopyToClipboard";
import { useFeatureFlag } from "../hooks/useFeatureFlags";
import { NO_PROJECT_TITLE, isNoProjectRoot } from "@t3tools/shared/noProject";

import { HOME_FOLDER_TITLE, useFolderChats, useHomeFolderPath } from "../hooks/useFolderChats";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { useMinuteClock } from "../hooks/useMinuteClock";
import { useSettings, useUpdateSettings } from "../hooks/useSettings";
import { newChatEnvMode } from "../newChatDefaults";
import { useThreadActions } from "../hooks/useThreadActions";
import { useThreadTitle } from "../hooks/useThreadTitle";
import {
  resolveShortcutCommand,
  shortcutLabelForCommand,
  shouldShowThreadJumpHintsForModifiers,
  threadJumpCommandForIndex,
  threadJumpIndexFromCommand,
  threadTraversalDirectionFromCommand,
} from "../keybindings";
import { startNewThreadFromContext } from "../lib/chatThreadActions";
import { useGitStatus } from "../lib/gitStatusState";
import { useFirstSnapshotPending, useOtherComputersPending } from "../lib/firstSnapshot";
import { isTerminalFocused } from "../lib/terminalFocus";
import { cn, isMacPlatform, newCommandId } from "../lib/utils";
import { getProjectOrderKey } from "../logicalProject";
import { readLocalApi } from "../localApi";
import { useModelPickerOpen } from "../modelPickerOpenState";
import { useServerKeybindings, useServerProviders } from "../rpc/serverState";
import { useShortcutModifierState } from "../shortcutModifierState";
import {
  buildSidebarProjectSnapshots,
  type SidebarProjectSnapshot,
} from "../sidebarProjectGrouping";
import {
  selectEnvironmentState,
  selectProjectsAcrossEnvironments,
  selectProjectsForEnvironment,
  selectSidebarThreadsAcrossEnvironments,
  selectSidebarThreadsForEnvironment,
  useStore,
} from "../store";
import { openNewProject } from "../navigation/newProjectStore";
import { selectThreadTerminalState, useTerminalStateStore } from "../terminalStateStore";
import { useThreadSelectionStore } from "../threadSelectionStore";
import { buildThreadRouteParams, resolveThreadRouteRef } from "../threadRoutes";
import { formatRelativeTimeLabel } from "../timestampFormat";
import { Skeleton } from "./ui/skeleton";
import type { Project, SidebarThreadSummary } from "../types";
import { useUiStateStore } from "../uiStateStore";
import { formatWorktreePathForDisplay } from "../worktreeCleanup";
import { CONTINUE_ON_MACHINE_COPY } from "../continueOnMachineCopy";
import { ContinueOnMachineDialog } from "./ContinueOnMachineDialog";
import { HandToDialog } from "./HandToDialog";
import { MoveProjectToBoxDialog } from "./MoveProjectToBoxDialog";
import { pickProjectMoveChat } from "../continueOnMachine";
import { MOVE_PROJECT_COPY } from "../continueOnMachineCopy";
import { MachineChip } from "./MachineChip";
import { MachineIdentityProvider, useMachineIdentity } from "./MachineIdentityContext";
import { ProjectFavicon } from "./ProjectFavicon";
import {
  compactSidebarTimeLabel,
  filterSidebarProjectScopeItems,
  getSidebarThreadIdsToPrewarm,
  hasUnseenCompletion,
  isSidebarNestedLinkClick,
  isTrailingDoubleClick,
  orderItemsByPreferredIds,
  reduceSidebarProjectScopeMenuState,
  resolveAdjacentThreadId,
  resolveSidebarProjectScope,
  resolveSidebarThreadEnvironmentAvailability,
  resolveSidebarThreadStatus,
  isInBackground,
  resolveWorkingStartedAt,
  formatWorkingDurationLabel,
  searchSidebarThreads,
  shouldClearThreadSelectionOnMouseDown,
  shouldCreateNewThreadInCurrentProject,
  shouldRecedeSidebarThread,
  useThreadJumpHintVisibility,
} from "./Sidebar.logic";
import {
  partitionSidebarThreads,
  resolveSettledThreadTimestamp,
  resolveThreadActivityMs,
  type SidebarSection,
} from "./Sidebar.sections";
import { threadOwnerWithStarter } from "./Sidebar.owner";
import {
  AGENT_CHAT_KIND_LABEL,
  SIDEBAR_INLINE_AGENT_THREADS_KEY,
  SIDEBAR_INLINE_SUBAGENTS_KEY,
  agentChatsShelfLabel,
  agentTaskDescendants,
  archiveWithTasksPrompt,
  groupAgentChats,
  handoffAction,
  nestHandedChats,
  sidebarAgentPlacement,
  takeLedChats,
} from "../agentTasks.logic";
import { setThreadHandedTo, setThreadHandler } from "../agentsAccess";
import { HAND_TO_COPY, useHandToStore } from "../handTo.logic";
import { readEnvironmentSupportsHandTo } from "../environments/handToSupport";

import { isYourTurn, yourTurnKind } from "./Sidebar.yourTurn";
import { getThreadSortTimestamp, toSortableTimestamp } from "../lib/threadSort";
import {
  canSnoozeThread,
  formatSnoozePickerValue,
  parseSnoozePickerValue,
  resolveSnoozePresets,
  isSnoozedUntilOpened,
  snoozeWakeDescription,
  snoozeWakeLabel,
  threadNeedsUser,
} from "./Sidebar.snooze";
import { ProviderInstanceIcon } from "./chat/ProviderInstanceIcon";
import { SidebarPendingCount } from "./chat/SidebarPendingCount";
import { PROVIDER_ICON_BY_PROVIDER } from "./chat/providerIconUtils";
import { SettingsSidebarNav } from "./settings/SettingsSidebarNav";
import { HandedChatLines } from "./sidebar/HandedChatLines";
import { useEnvironmentIdByBoxId } from "../hooks/useHandToComputers";
import { SidebarChromeHeader } from "./sidebar/SidebarChrome";
import { SidebarSetupRow } from "./sidebar/SidebarSetupRow";
import { threadDisplayTitle } from "./sidebar/threadDisplayTitle";
import { SidebarEmptyProjects, useSetupProjectPreview } from "./sidebar/SidebarEmptyProjects";
import { SidebarMyUnoRow } from "./sidebar/SidebarMyUnoRow";
import { ProjectRenameDialog, type ProjectRenameTarget } from "./sidebar/ProjectRenameDialog";
import {
  ProjectSettingsDialog,
  type ProjectSettingsTarget,
} from "./projectSync/ProjectSettingsDialog";
import { ProjectInvites } from "./projectSync/ProjectInvites";
import { ProjectSyncMark, ProjectsElsewhere, mostUrgent } from "./projectSync/ProjectSyncParts";
import { ProjectSyncWelcome } from "./projectSync/ProjectSyncWelcome";
import { toggleMenuLabel } from "./projectSync/projectSync.logic";
import { useProjectSyncStatuses, useRefreshProjectSync } from "./projectSync/useProjectSync";
import { useSharedArrivals } from "./projectSync/useSharedArrivals";
import { doneShelfLabel, threadContextMenuItems } from "./sidebar/simpleSidebar.logic";
import { setThreadAgentsClosed } from "../agentsAccess";
import { readEnvironmentSupportsAgentsCloseChat } from "../environments/agentsCloseChatSupport";
import { useDevMode } from "../devMode";
import { usePins } from "../navigation/usePins";
import { SidebarAppsList } from "./sidebar/SidebarAppsList";
import { SidebarUnoAiChats } from "../unoai/UnoAiChatsList";
import { SidebarFilesTree } from "./sidebar/SidebarFilesTree";
import { SidebarPinned, useAppPinsInRow } from "./sidebar/SidebarPinned";
import { type SidebarMode, useNavStore } from "../navigation/navStore";
import { useNavLayout } from "../navigation/useNavLayout";
import { InboxNeedsYouList, InboxPanel } from "./inbox/InboxPanel";
import { canOfferChatDone } from "../inbox/openRequests.logic";
import { RailPanelHeader } from "./sidebar/NavRail";
import { SidebarAddMenu } from "./sidebar/SidebarNewButton";
import {
  ASSISTANT_CHAT_NAME,
  isEmptyAutoChat,
  isFromAssistant,
  isOlderAssistantChat,
  isRegularListChat,
} from "../assistant/assistantChat.logic";
import { useAssistantChat } from "../assistant/useAssistantChat";
import { SidebarComputerUpdatePill } from "./sidebar/SidebarComputerUpdatePill";
import { SidebarUpdatePill } from "./sidebar/SidebarUpdatePill";
import { SidebarThreadUndoNotice } from "./sidebar/SidebarThreadUndoNotice";
import { backgroundWorkLabel, chatAgeLabel, chatAgeTitle } from "./sidebar/chatAgeLabel";
import {
  offerThreadUndo,
  snapshotThreadForUndo,
  withdrawThreadUndo,
} from "../hooks/threadUndoActions";
import {
  SIDEBAR_D_RAIL_WIDTH,
  SidebarDHeader,
  SidebarDPlaces,
  UnoFace,
} from "./sidebar/SidebarDParts";
import { Uno2SidebarNav } from "./uno2/Uno2SidebarNav";
import { chatsForBots } from "../uno2/onboarding/pickup/pickupOffer";
import { isUno2ThreadsChat, resolveChatListExtras } from "../uno2/sidebar2.logic";
import {
  LegacySidebarDChatsBar,
  SidebarDChatsBar,
  SidebarDNewChatButton,
  type SidebarDPickOption,
} from "./sidebar/SidebarDChatsBar";
import { SidebarAddProjectButton } from "./sidebar/SidebarAddProjectButton";
import { countOwnProjects, showSidebarAddProject } from "./sidebar/sidebarAddProject.logic";
import {
  SidebarDComputerChip,
  SidebarDComputerHeader,
  SidebarDComputerIcon,
  SidebarDComputersProvider,
  useHomeFolderPaths,
  useSidebarDComputers,
} from "./sidebar/SidebarDComputers";
import {
  HOME_FOLDER_GROUP_KEY,
  HOME_FOLDER_GROUP_NAME,
  chatRowShowsComputer,
  effectiveLevels,
  placeShown,
  groupSidebarChats,
  isComputerDimmed,
  chatPassesFilters,
  chatProjectFilterAction,
  dProjectDisplayName,
  livePicks,
  orderDProjectKeys,
  passes,
  projectMoveNeighbours,
  projectRowComputers,
  resolveGroupLevels,
  sidebarDTitle,
  sortDComputers,
  type SidebarDGroupNode,
  type SidebarGroupLevel,
} from "./sidebar/sidebarDView.logic";
import { DEMO, demoHooks, useDemoSwitch } from "../demo/demoFlag";
import { sidebarDPanel, useSidebarDPanelDismiss, useSidebarDStore } from "./sidebar/sidebarDState";
import { SidebarAssistants } from "./sidebar/SidebarAssistants";
import { StartedByFace, type StartedByView, useStartedBy } from "./sidebar/useStartedBy";
import { startedByElsewhere, startedByKey } from "./sidebar/startedBy.logic";
import { isTeamConversation } from "./assistants/assistantTeam.logic";
import { useTeamShown } from "./assistants/useAssistantTeam";
import {
  type DRowMark,
  dRowMark,
  foldedGroupChats,
  foldedProjectMark,
  groupChatsForSidebarD,
  isRunningStatus,
  previewDGroup,
  groupChatsByStatusForSidebarD,
  DEFAULT_STATUS_ORDER,
  moveStatusSection,
  resolveStatusOrder,
  withoutWorkingChats,
  statusSectionLabel,
  statusSectionOf,
  type DGroupPreview,
  SIDEBAR_D_FOLDED_PROJECTS_KEY,
  SIDEBAR_D_STATUS_ORDER_KEY,
  SIDEBAR_D_UNO_FOLDED_KEY,
  unoRunningLabel,
} from "./sidebar/sidebarD.logic";
import { SidebarDStatusSection, SidebarDStatusSortable } from "./sidebar/SidebarDStatusSortable";
import { SidebarHeaderIconButton, SidebarThreadHeader } from "./sidebar/SidebarThreadHeader";
import {
  useSidebarEnvironmentLabelResolver,
  useSidebarMachineIdentities,
} from "./sidebar/useSidebarMachineIdentities";
import {
  ChangeRequestStatusIcon,
  prStatusIndicator,
  resolveThreadPr,
  terminalStatusFromRunningIds,
} from "./ThreadStatusIndicators";
import { Button } from "./ui/button";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
  useComboboxFilter,
} from "./ui/combobox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";
import { Input } from "./ui/input";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "./ui/menu";
import { SidebarContent, SidebarFooter, SidebarGroup, useSidebar } from "./ui/sidebar";
import { regenerateThreadTitle } from "../hooks/threadTitleActions";
import { chatProjectOffer, isSameFolder, turnChatIntoProject } from "../hooks/turnChatIntoProject";
import { resolveHomeFolder } from "../hooks/useFolderChats";
import { ChatInFolderDialog } from "./computer/ChatInFolderDialog";
import { SidebarDraftsBlock } from "./sidebar/SidebarDraftsBlock";
import { SidebarChatRequests } from "./sidebar/SidebarChatRequests";
import { SidebarSharedWithMe } from "./team/SidebarSharedWithMe";
import { useSidebarChatDrag } from "./sidebar/useSidebarChatDrag";
import { stackedThreadToast, toastManager } from "./ui/toast";
import { Tooltip, TooltipPopup, TooltipProvider, TooltipTrigger } from "./ui/tooltip";

// Settled-tail paging: recent history is the common lookup; the deep tail
// stays behind an explicit Show more.
const SETTLED_TAIL_INITIAL_COUNT = 10;
const SETTLED_TAIL_PAGE_COUNT = 25;
// Shelves start collapsed; the choice persists per device like upstream.
const SETTLED_SHELF_EXPANDED_KEY = "uno-work:sidebar:settled-expanded";
const SNOOZED_SHELF_EXPANDED_KEY = "uno-work:sidebar:snoozed-expanded";
/** The "Agents' chats" button under the list, unfolded or not (this device). */
const AGENTS_SHELF_EXPANDED_KEY = "uno-work:sidebar:agents-expanded";
// The project scope survives routes that unmount the sidebar and restarts.
const PROJECT_SCOPE_KEY = "uno-work:sidebar:project-scope";
/** Scope value for the Helper (assistant) chats, which stay out of "All projects". */
const HELPER_SCOPE = "helper";
const ALL_SCOPE = "all";

const EMPTY_THREADS: readonly SidebarThreadSummary[] = [];
const NO_PROJECTS: readonly Project[] = [];

function threadKeyOf(thread: Pick<SidebarThreadSummary, "environmentId" | "id">): string {
  return scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
}

function projectKeyOf(thread: Pick<SidebarThreadSummary, "environmentId" | "projectId">): string {
  return `${thread.environmentId}:${thread.projectId}`;
}

function threadTimeLabel(thread: SidebarThreadSummary): string {
  const timestamp = thread.latestUserMessageAt ?? thread.updatedAt ?? thread.createdAt;
  return compactSidebarTimeLabel(formatRelativeTimeLabel(timestamp));
}

// Settled rows read "how long ago did this wrap up", matching their sort key.
function settledTimeLabel(thread: SidebarThreadSummary): string {
  const timestamp = resolveSettledThreadTimestamp(thread);
  return timestamp === null ? "" : compactSidebarTimeLabel(formatRelativeTimeLabel(timestamp));
}

// Floats at the row's right edge while the jump modifier is held, without
// displacing the status label or shifting layout.
function JumpHintBadge(props: { label: string }) {
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute right-1.5 top-1/2 z-10 inline-flex h-5 -translate-y-1/2 items-center rounded-full border border-border/80 bg-background/95 px-1.5 font-mono text-[10px] font-medium tracking-tight text-foreground shadow-sm"
    >
      {props.label}
    </span>
  );
}

// Self-ticking so only this span re-renders each second, not the whole row.
function WorkingDuration(props: { startedAt: string | null }) {
  const startedMs = props.startedAt !== null ? Date.parse(props.startedAt) : Number.NaN;
  const [, setTick] = useState(0);
  useEffect(() => {
    if (Number.isNaN(startedMs)) return;
    const id = window.setInterval(() => setTick((tick) => tick + 1), 1_000);
    return () => window.clearInterval(id);
  }, [startedMs]);
  if (Number.isNaN(startedMs)) return null;
  return <span className="tabular-nums">{formatWorkingDurationLabel(Date.now() - startedMs)}</span>;
}

function resolveProviderDriverKind(
  thread: SidebarThreadSummary,
  providerDriverByInstanceId: ReadonlyMap<string, ProviderDriverKind>,
): ProviderDriverKind | null {
  const instanceId = thread.session?.providerInstanceId ?? thread.modelSelection?.instanceId;
  const fromInstance =
    instanceId !== undefined ? providerDriverByInstanceId.get(instanceId) : undefined;
  if (fromInstance !== undefined) return fromInstance;
  if (thread.session?.provider) return thread.session.provider;
  // Default instance ids are driver slugs ("codex", "claudeAgent"), which is
  // all a chat on another machine can tell us without that machine's config.
  if (instanceId !== undefined && instanceId in PROVIDER_ICON_BY_PROVIDER) {
    return instanceId as ProviderDriverKind;
  }
  return null;
}

/**
 * Bot mark on a chat another chat's agent created, naming that chat. Hidden
 * when the chat's machine does not advertise `agentThreads`.
 */
/** "Uno" pill on a chat the assistant started (the "from Uno" label). */
const SidebarFromUnoBadge = memo(function SidebarFromUnoBadge(props: { threadId: ThreadId }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            role="img"
            aria-label="Started by Uno"
            data-testid={`thread-from-uno-${props.threadId}`}
            className="inline-flex shrink-0 items-center rounded-full bg-primary/12 px-1.5 text-[10px] leading-4 font-medium text-primary"
          />
        }
      >
        {ASSISTANT_CHAT_NAME}
      </TooltipTrigger>
      <TooltipPopup side="top">Started by Uno</TooltipPopup>
    </Tooltip>
  );
});

const SidebarSpawnedThreadBadge = memo(function SidebarSpawnedThreadBadge(props: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  spawnedByThreadId: ThreadId;
}) {
  const supported = useEnvironmentSupportsAgentThreads(props.environmentId);
  const parentTitle = useThreadTitle(props.environmentId, props.spawnedByThreadId);
  // A chat Uno's own agent spawned reads "from Uno", like the ones it starts.
  const parentIsUno = useStore(
    (state) =>
      selectEnvironmentState(state, props.environmentId).sidebarThreadSummaryById[
        props.spawnedByThreadId
      ]?.assistantRole === "chat",
  );
  if (parentIsUno) return <SidebarFromUnoBadge threadId={props.threadId} />;
  if (!supported) return null;
  const label = describeSpawnedThreadOrigin(parentTitle);
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            role="img"
            aria-label={label}
            data-testid={`thread-spawned-badge-${props.threadId}`}
            className="inline-flex shrink-0 items-center justify-center text-muted-foreground/70"
          />
        }
      >
        <BotIcon className="size-3.5" />
      </TooltipTrigger>
      <TooltipPopup side="top" className="max-w-80 whitespace-normal leading-tight">
        {label}
      </TooltipPopup>
    </Tooltip>
  );
});

/** Snooze presets behind the clock on a hovered card. */
function SnoozeMenuButton(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSnooze: (snoozedUntil: string) => void;
  onPickTime: () => void;
}) {
  const { open, onOpenChange, onSnooze, onPickTime } = props;
  // Presets resolve at open time so "In 1 hour" is relative to the click.
  const presets = useMemo(() => (open ? resolveSnoozePresets(new Date()) : []), [open]);
  const stop = useCallback((event: SyntheticEvent) => event.stopPropagation(), []);
  return (
    <Menu open={open} onOpenChange={onOpenChange}>
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              aria-label="Snooze chat"
              onClick={stop}
              onDoubleClick={stop}
              className="inline-flex h-full cursor-pointer items-center gap-0.5 rounded-md bg-transparent px-1.5 text-xs text-muted-foreground hover:text-foreground"
            />
          }
        >
          <AlarmClockIcon className="size-3.5" />
        </TooltipTrigger>
        <TooltipPopup side="top">Snooze chat</TooltipPopup>
      </Tooltip>
      <MenuPopup align="end" side="bottom" className="min-w-44" onClick={stop}>
        <div className="px-2 py-1 text-xs font-medium text-muted-foreground">Snooze until</div>
        {presets.map((preset) => (
          <MenuItem key={preset.id} onClick={() => onSnooze(preset.snoozedUntil)}>
            <span className="flex-1">{preset.label}</span>
            <span className="font-mono text-[10px] text-muted-foreground/60 tabular-nums">
              {snoozeWakeDescription(preset.snoozedUntil, new Date())}
            </span>
          </MenuItem>
        ))}
        <MenuSeparator />
        <MenuItem onClick={onPickTime}>Pick time…</MenuItem>
      </MenuPopup>
    </Menu>
  );
}

// Structural shelf header: label, hairline, chevron. Snoozed reads blue.
function SidebarSectionHeader(props: {
  kind: "snoozed" | "settled" | "agents" | "bots";
  label: string;
  className?: string;
  expanded: boolean;
  onToggle: () => void;
}) {
  const snoozed = props.kind === "snoozed";
  return (
    <li data-thread-selection-safe className={cn("mx-0.5 h-8 list-none", props.className)}>
      <button
        type="button"
        onClick={props.onToggle}
        aria-expanded={props.expanded}
        data-testid={`sidebar-${props.kind}-shelf-toggle`}
        className={cn(
          "flex h-full w-full cursor-pointer items-center gap-2 px-2 text-left text-xs font-medium",
          snoozed ? "text-blue-600 dark:text-blue-400" : "text-sidebar-muted-foreground/60",
        )}
      >
        <span className="shrink-0">{props.label}</span>
        <span
          aria-hidden
          className={cn(
            "h-px min-w-2 flex-1",
            snoozed ? "bg-blue-500/20 dark:bg-blue-400/15" : "bg-border",
          )}
        />
        <ChevronDownIcon
          aria-hidden
          className={cn("size-3 shrink-0 transition-transform", props.expanded && "rotate-180")}
        />
      </button>
    </li>
  );
}

/** Sidebar D: a computer's chip on a row, grey while it sleeps or can't be reached. */
const dChipFor = (environmentId: string) => (
  <SidebarDComputerChip key={environmentId} environmentId={environmentId} />
);

/** Flag off: no other computer is asked for its home folder. */
const NO_ENVIRONMENT_IDS: ReadonlyArray<EnvironmentId> = [];
const NO_ELSEWHERE: ReadonlyArray<ProjectSyncElsewhere> = [];

/** One list shows this many chats before "Show N more". */
const SIDEBAR_D_LIST_PREVIEW_LIMIT = 15;

/** The title menu's filters, choices of this device (null — all). */
const SIDEBAR_D_PROJECT_FILTER_KEY = "uno-work:sidebar:project-filter";
const SIDEBAR_D_COMPUTER_FILTER_KEY = "uno-work:sidebar:computer-filter";

/** Sidebar D: "Projects", "Recents" — quiet labels between the groups. */
function SidebarDSectionLabel(props: { label: string }) {
  return (
    <li
      aria-hidden
      className="list-none px-2.5 pt-3 pb-1 text-xs font-medium text-sidebar-muted-foreground/70"
    >
      {props.label}
    </li>
  );
}

/** Sidebar D: "Show 12 more" / "Show less" under a group cut to its first chats. */
function SidebarDShowMoreRow(props: {
  hiddenCount: number;
  nested?: boolean;
  testId: string;
  onToggle: () => void;
}) {
  return (
    <li className="list-none">
      <button
        type="button"
        onClick={props.onToggle}
        data-testid={props.testId}
        className={cn(
          "flex h-6 w-full cursor-pointer items-center rounded-md pr-2 text-left text-xs text-sidebar-muted-foreground/55 outline-hidden hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring",
          props.nested ? "pl-8" : "pl-2.5",
        )}
      >
        {props.hiddenCount > 0 ? `Show ${props.hiddenCount} more` : "Show less"}
      </button>
    </li>
  );
}

/**
 * Sidebar D: Uno, pinned first among the chats. A click opens Uno's chat;
 * "N running" folds open the chats it started and is watching. Labs
 * "Uno's chats in the sidebar" off (0.0.137); on — SidebarAssistants.
 */
const SidebarDUnoRow = memo(function SidebarDUnoRow(props: {
  runningCount: number;
  folded: boolean;
  onToggleFolded: () => void;
  isActive: boolean;
}) {
  const { environmentId, opening, open } = useAssistantChat();
  const { isMobile, setOpenMobile } = useSidebar();
  const running = unoRunningLabel(props.runningCount);
  return (
    <li className="list-none" data-testid="sidebar-uno-group">
      <div
        className={cn(
          "group/uno flex h-8 w-full items-center rounded-md transition-colors",
          props.isActive ? "bg-sidebar-row-active" : "hover:bg-sidebar-row-hover",
        )}
      >
        <button
          type="button"
          onClick={() => {
            if (isMobile) setOpenMobile(false);
            sidebarDPanel.closeNow();
            void open();
          }}
          disabled={environmentId === null || opening}
          aria-current={props.isActive ? "page" : undefined}
          data-testid="sidebar-uno"
          className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md pl-2 text-left outline-hidden focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default"
        >
          <UnoFace className="size-5" online />
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
            {ASSISTANT_CHAT_NAME}
          </span>
        </button>
        {running ? (
          <button
            type="button"
            onClick={props.onToggleFolded}
            aria-expanded={!props.folded}
            data-testid="sidebar-uno-running"
            className="flex h-full shrink-0 cursor-pointer items-center gap-1 rounded-md pr-2 pl-1 text-xs text-primary outline-hidden hover:text-primary/80 focus-visible:ring-2 focus-visible:ring-ring"
          >
            {running}
            <ChevronDownIcon
              aria-hidden
              className={cn("size-3 transition-transform", props.folded && "-rotate-90")}
            />
          </button>
        ) : null}
      </div>
    </li>
  );
});

/** Sidebar D: a project — folds its chats away; folded, it shows its most urgent mark. */
function SidebarDProjectRow(props: {
  name: string;
  /** The Home folder: chats outside any project folder. */
  home?: boolean;
  /** Whose icon it shows (its favicon, else two letters, as on the chat rows); none — a folder. */
  iconProject?: Project | null;
  /** Computer chips of a project that lives elsewhere. */
  computers?: ReactNode;
  folded: boolean;
  mark: DRowMark;
  onToggle: () => void;
  onMainChat?: (() => void) | undefined;
  onNewChat: (() => void) | null;
  /** The project's menu (Rename, Copy path) at a point; null for the Home folder. */
  onMenu?: ((position: { x: number; y: number }) => void) | null;
  /** Double-click on the name renames the project. */
  onRename?: (() => void) | null;
  /** "On all my computers": ✓ / ↻ / ⚠ after the name. */
  sync?: ReactNode;
}) {
  const { onMenu, onRename } = props;
  return (
    <li className="group/project list-none" data-testid="sidebar-project-row">
      <div className="flex h-8 w-full items-center rounded-md transition-colors hover:bg-sidebar-row-hover">
        <button
          type="button"
          onClick={props.onToggle}
          {...(onMenu
            ? {
                onContextMenu: (event: React.MouseEvent<HTMLButtonElement>) => {
                  event.preventDefault();
                  onMenu({ x: event.clientX, y: event.clientY });
                },
              }
            : {})}
          {...(onRename ? { onDoubleClick: () => onRename() } : {})}
          aria-expanded={!props.folded}
          className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md pl-2.5 text-left text-sm text-sidebar-foreground/90 outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="relative flex size-4 shrink-0 items-center justify-center">
            {props.home ? (
              <HouseIcon className="size-4 text-muted-foreground transition-opacity group-hover/project:opacity-0" />
            ) : props.iconProject ? (
              <span className="inline-flex transition-opacity group-hover/project:opacity-0">
                <ProjectFavicon
                  environmentId={props.iconProject.environmentId}
                  cwd={props.iconProject.cwd}
                  name={props.name}
                  className="size-4"
                />
              </span>
            ) : (
              <FolderIcon className="size-4 text-muted-foreground transition-opacity group-hover/project:opacity-0" />
            )}
            <ChevronRightIcon
              aria-hidden
              className={cn(
                "absolute size-3.5 text-muted-foreground opacity-0 transition group-hover/project:opacity-100",
                !props.folded && "rotate-90",
              )}
            />
          </span>
          <span className="min-w-0 truncate">{props.name}</span>
          {props.sync ?? null}
          {props.computers ? (
            <span className="inline-flex shrink-0 items-center gap-0.5">{props.computers}</span>
          ) : null}
          <span className="flex-1" />
          {props.folded ? (
            <span className="mr-1.5 inline-flex shrink-0 items-center">
              <SidebarDMark mark={props.mark} />
            </span>
          ) : null}
        </button>
        {onMenu ? (
          <button
            type="button"
            aria-label={`More for ${props.name}`}
            data-testid="sidebar-project-row-menu"
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              onMenu({ x: rect.left, y: rect.bottom + 4 });
            }}
            className={cn(
              "inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity group-hover/project:opacity-100 hover:bg-accent hover:text-foreground focus-visible:opacity-100",
              !props.onNewChat && "mr-1",
            )}
          >
            <MoreHorizontalIcon className="size-3.5" />
          </button>
        ) : null}
        {props.onMainChat ? (
          <Button
            variant="ghost"
            size="xs"
            type="button"
            className="rounded-md px-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
            title="Открыть основной разговор проекта"
            onClick={props.onMainChat}
          >
            Главный
          </Button>
        ) : null}
        {props.onNewChat ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-label={`New chat in ${props.name}`}
                  onClick={props.onNewChat}
                  className="mr-1 inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity group-hover/project:opacity-100 hover:bg-accent hover:text-foreground focus-visible:opacity-100"
                />
              }
            >
              <PlusIcon className="size-3.5" />
            </TooltipTrigger>
            <TooltipPopup side="top">New chat in {props.name}</TooltipPopup>
          </Tooltip>
        ) : null}
      </div>
    </li>
  );
}

/** The one mark at the end of a D row: working, needs you, error, or Your turn. */
/**
 * Sidebar D row, hover / focus / open Snooze menu: the actions take over the
 * right part of the row. The project chip, the computer mark and the status
 * ("Ready") step out of the way (display: none, so the title gets their room),
 * and the title fades out under the buttons instead of being cut by them. The
 * fade is a mask, so it matches the row in any theme and any hover colour.
 * `--row-actions-w` (set on the content box) is the width of the buttons.
 */
const D_ROW_TAIL_HIDE =
  "group-hover/sidebar-row:hidden group-focus-within/sidebar-row:hidden group-data-[menu-open]/sidebar-row:hidden";
// Literal class strings on purpose: Tailwind finds classes by scanning the source.
const D_ROW_FADE =
  "group-hover/sidebar-row:[mask-image:linear-gradient(to_right,black,black_calc(100%_-_var(--row-actions-w)_-_1.25rem),transparent_calc(100%_-_var(--row-actions-w)_-_0.25rem))] group-focus-within/sidebar-row:[mask-image:linear-gradient(to_right,black,black_calc(100%_-_var(--row-actions-w)_-_1.25rem),transparent_calc(100%_-_var(--row-actions-w)_-_0.25rem))] group-data-[menu-open]/sidebar-row:[mask-image:linear-gradient(to_right,black,black_calc(100%_-_var(--row-actions-w)_-_1.25rem),transparent_calc(100%_-_var(--row-actions-w)_-_0.25rem))]";

function SidebarDMark(props: { mark: DRowMark; callReason?: string | null }) {
  switch (props.mark) {
    case "working":
      return (
        <CircleDashedIcon
          role="img"
          aria-label="Working"
          className="size-3.5 animate-spin text-sky-500 [animation-duration:2.4s]"
        />
      );
    case "approval":
      return (
        <span role="img" aria-label="Needs your OK" className="size-2 rounded-full bg-amber-500" />
      );
    case "input":
      return (
        <span role="img" aria-label="Asks you" className="size-2 rounded-full bg-indigo-500" />
      );
    case "failed":
      return <span role="img" aria-label="Failed" className="size-2 rounded-full bg-red-500" />;
    case "stopped":
      return (
        <span
          role="img"
          aria-label="Stopped"
          data-testid="sidebar-row-stopped"
          className="size-2 rounded-full bg-muted-foreground/50"
        />
      );
    case "called":
      return (
        <span
          role="status"
          data-testid="sidebar-row-called"
          title={props.callReason ? `Needs you: ${props.callReason}` : "An agent called you here"}
          className="text-[11px] font-medium whitespace-nowrap text-indigo-600 dark:text-indigo-300"
        >
          Needs you
        </span>
      );
    case "your-turn":
      return (
        <span
          role="status"
          data-testid="sidebar-row-your-turn"
          className="text-[11px] font-medium whitespace-nowrap text-emerald-700 dark:text-emerald-300"
        >
          Ready
        </span>
      );
    default:
      return null;
  }
}

interface SidebarThreadRowProps {
  thread: SidebarThreadSummary;
  /** "d": sidebar D's one-line row (32 px, a mark at the end, Done on hover). */
  variant: "card" | "slim" | "d";
  /** Sidebar D: inside a group (Uno's running chats, a project). */
  nested?: boolean;
  /** Sidebar D: started by Uno — its small face before the title. */
  fromUno?: boolean;
  /**
   * Sidebar D with the assistants (28.10): who started the chat — its face
   * before the title, "Started by Mia" on hover. Wins over `fromUno`.
   */
  startedBy?: StartedByView | null;
  /** Sidebar D: an agent drives the chat now (Sidebar.owner) — a small bot at its end. */
  agentLed?: boolean;
  /** Sidebar D: whether the computer's mark shows (default: on any other computer). */
  showMachine?: boolean;
  /**
   * Sidebar D, Labs "Sidebar view menu": the computer's mark is its icon
   * (SidebarDComputerChip); off — the 0.0.137 machine chip.
   */
  computerIcon?: boolean;
  /**
   * Sidebar D: the project, when the list is not grouped by it — its icon
   * before the title, the name in a tooltip (Misha 28.10, as in T3 Code; it
   * was a muted label after the title). Plain values: the row is memoized.
   */
  placeName?: string | null;
  /** Sidebar D: the place is the home folder (chats outside any project). */
  placeHome?: boolean;
  /**
   * Sidebar D: the time the list is sorted by (ms) — the row ends with how
   * long ago that was ("5m", "2h", "Oct 12"), small and muted (30.10, instead
   * of the Today / Yesterday groups). Absent: no age.
   */
  activityAtMs?: number;
  section: SidebarSection;
  isActive: boolean;
  jumpLabel: string | null;
  now: string;
  project: Project | null;
  projectDisplayName: string | null;
  primaryEnvironmentId: EnvironmentId | null;
  providerDriverByInstanceId: ReadonlyMap<string, ProviderDriverKind>;
  isRenaming: boolean;
  renamingTitle: string;
  onThreadClick: (event: ReactMouseEvent, threadRef: ScopedThreadRef) => void;
  onThreadActivate: (threadRef: ScopedThreadRef) => void;
  onStartRename: (threadRef: ScopedThreadRef, title: string) => void;
  onRenameTitleChange: (title: string) => void;
  onCommitRename: (threadRef: ScopedThreadRef, title: string, originalTitle: string) => void;
  onCancelRename: () => void;
  onContextMenu: (threadRef: ScopedThreadRef, position: { x: number; y: number }) => void;
  onSettle: (threadRef: ScopedThreadRef) => void;
  onUnsettle: (threadRef: ScopedThreadRef) => void;
  onSnooze: (threadRef: ScopedThreadRef, snoozedUntil: string) => void;
  onPickSnoozeTime: (threadRef: ScopedThreadRef) => void;
  onUnsnooze: (threadRef: ScopedThreadRef) => void;
  onUnpin: (threadRef: ScopedThreadRef) => void;
  onOpenPrLink: (event: ReactMouseEvent<HTMLElement>, url: string) => void;
  /** Without Dev mode: no snooze, and "Settle" reads "Done". */
  simple: boolean;
}

async function turnChatIntoProjectWithNotice(
  threadRef: ScopedThreadRef,
  folder: string,
  title: string,
): Promise<void> {
  try {
    await turnChatIntoProject(threadRef, folder, title);
    toastManager.add(stackedThreadToast({ type: "success", title: "The chat is a project now" }));
  } catch (error) {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: "Couldn't make the project",
        description: error instanceof Error ? error.message : undefined,
      }),
    );
  }
}

const SidebarThreadRow = memo(function SidebarThreadRow(props: SidebarThreadRowProps) {
  const {
    thread,
    variant,
    section,
    isRenaming,
    renamingTitle,
    onCancelRename,
    onCommitRename,
    onContextMenu,
    onRenameTitleChange,
    onSettle,
    onSnooze,
    onPickSnoozeTime,
    onStartRename,
    onThreadActivate,
    onThreadClick,
    onUnsettle,
    onUnsnooze,
    onUnpin,
    onOpenPrLink,
  } = props;
  const threadRef = useMemo(
    () => scopeThreadRef(thread.environmentId, thread.id),
    [thread.environmentId, thread.id],
  );
  const threadKey = scopedThreadKey(threadRef);
  const lastVisitedAt = useUiStateStore((state) => state.threadLastVisitedAtById[threadKey]);
  const isSelected = useThreadSelectionStore((state) => state.selectedThreadKeys.has(threadKey));
  const runningTerminalIds = useTerminalStateStore(
    (state) =>
      selectThreadTerminalState(state.terminalStateByThreadKey, threadRef).runningTerminalIds,
  );
  const terminalStatus = terminalStatusFromRunningIds(runningTerminalIds);
  const settlementSupported = useEnvironmentSupportsThreadSettlement(thread.environmentId);
  const snoozeSupported = useEnvironmentSupportsThreadSnooze(thread.environmentId);
  const setThreadReadAt = useStore((state) => state.setThreadReadAt);

  // Machine awareness: a chat on another machine carries that machine's chip,
  // and a warning when the machine is unreachable.
  const isRemote =
    props.primaryEnvironmentId !== null && thread.environmentId !== props.primaryEnvironmentId;
  const machineIdentity = useMachineIdentity(thread.environmentId);
  const environmentLabel = useSavedEnvironmentRuntimeStore(
    (s) => s.byId[thread.environmentId]?.descriptor?.label ?? null,
  );
  const savedEnvironmentLabel = useSavedEnvironmentRegistryStore(
    (s) => s.byId[thread.environmentId]?.label ?? null,
  );
  const connectionState = useSavedEnvironmentRuntimeStore(
    (s) => s.byId[thread.environmentId]?.connectionState ?? null,
  );
  const lastSynchronizedAt = useSavedEnvironmentRuntimeStore(
    (s) => s.byId[thread.environmentId]?.lastSynchronizedAt ?? null,
  );
  const availability = useMemo(
    () =>
      resolveSidebarThreadEnvironmentAvailability({
        isPrimaryEnvironment: !isRemote,
        environmentLabel: environmentLabel ?? savedEnvironmentLabel ?? "Remote",
        connectionState,
        lastSynchronizedAt,
      }),
    [connectionState, environmentLabel, isRemote, lastSynchronizedAt, savedEnvironmentLabel],
  );

  // PR state comes from the checkout's git status, only for cards (slim
  // history rows would open a watcher per settled chat).
  const gitCwd = thread.worktreePath ?? props.project?.cwd ?? null;
  const gitStatus = useGitStatus({
    environmentId: thread.environmentId,
    cwd: variant === "card" && thread.branch != null ? gitCwd : null,
  });
  const pr = resolveThreadPr(thread.branch, gitStatus.data);
  const prStatus = prStatusIndicator(pr, gitStatus.data?.sourceControlProvider);

  const isUnread = hasUnseenCompletion({ ...thread, lastVisitedAt });
  const status = resolveSidebarThreadStatus(thread);
  // Finished and waiting on the person until they reply or press Done;
  // opening the chat doesn't clear it (unlike isUnread).
  // A working chat can be theirs too: agents talk after an answer they have
  // not seen yet (Sidebar.yourTurn).
  const turnKind =
    status === "ready" || status === "working" ? yourTurnKind(thread, props.now) : null;
  const yourTurn = turnKind !== null;
  // Pinned chats sit with the other pins and never recede like history.
  const isPinnedRow = section === "pinned";
  const shouldRecede =
    !isPinnedRow &&
    shouldRecedeSidebarThread({
      status,
      isUnread: isUnread || yourTurn,
      isActive: props.isActive,
      isSelected,
    });
  // Status hues follow the system-wide convention: amber approval, indigo
  // input, sky working, red failed, emerald for a chat waiting on the person.
  const topStatus =
    status === "working"
      ? { label: "Working", icon: "working" as const, className: "text-sky-600 dark:text-sky-400" }
      : status === "approval"
        ? {
            label: "Approval",
            icon: "approval" as const,
            className: "text-amber-700 dark:text-amber-300",
          }
        : status === "input"
          ? {
              label: "Input",
              icon: "input" as const,
              className: "text-indigo-600 dark:text-indigo-300",
            }
          : status === "failed"
            ? {
                label: "Failed",
                icon: "failed" as const,
                className: "text-red-700 dark:text-red-300",
              }
            : status === "stopped"
              ? {
                  label: "Stopped",
                  icon: "stopped" as const,
                  className: "text-muted-foreground",
                }
              : turnKind === "called"
                ? {
                    label: "Needs you",
                    icon: "input" as const,
                    className: "text-indigo-600 dark:text-indigo-300",
                  }
                : yourTurn
                  ? {
                      label: "Ready",
                      icon: "your-turn" as const,
                      className: "text-emerald-700 dark:text-emerald-300",
                    }
                  : null;

  const driverKind = resolveProviderDriverKind(thread, props.providerDriverByInstanceId);
  const [snoozeMenuOpenRaw, setSnoozeMenuOpen] = useState(false);
  // Snooze is offered only where it can succeed: capability-gated and never
  // on blocked-on-you work or queued turns (the server rejects both).
  // Sidebar D rows always offer it (Misha 13.10): Read / Snooze are the main hover actions there.
  const showSnoozeButton =
    (variant === "d" || !props.simple) && snoozeSupported && canSnoozeThread(thread, props.now);
  const snoozeMenuOpen = snoozeMenuOpenRaw && showSnoozeButton;
  useEffect(() => {
    if (!showSnoozeButton) setSnoozeMenuOpen(false);
  }, [showSnoozeButton]);
  // Never Done while it works or waits for an Allow / an answer (WG-13).
  const canSettle = settlementSupported && canOfferChatDone(status);

  const chatDragProps = useSidebarChatDrag(threadRef);
  const handleClick = useCallback(
    (event: ReactMouseEvent) => onThreadClick(event, threadRef),
    [onThreadClick, threadRef],
  );
  const handleContextMenu = useCallback(
    (event: ReactMouseEvent) => {
      event.preventDefault();
      onContextMenu(threadRef, { x: event.clientX, y: event.clientY });
    },
    [onContextMenu, threadRef],
  );
  const handleKeyDown = useCallback(
    (event: ReactKeyboardEvent) => {
      if (event.target !== event.currentTarget) return;
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      onThreadActivate(threadRef);
    },
    [onThreadActivate, threadRef],
  );
  const handleDoubleClick = useCallback(
    (event: ReactMouseEvent) => {
      if (isRenaming || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      if ((event.target as HTMLElement).closest("button, a, input")) return;
      event.preventDefault();
      onStartRename(threadRef, thread.title);
    },
    [isRenaming, onStartRename, thread.title, threadRef],
  );
  const renameCommittedRef = useRef(false);
  useEffect(() => {
    if (isRenaming) renameCommittedRef.current = false;
  }, [isRenaming]);
  const handleRenameKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLInputElement>) => {
      event.stopPropagation();
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
      if (event.key === "Enter") {
        event.preventDefault();
        renameCommittedRef.current = true;
        onCommitRename(threadRef, renamingTitle, thread.title);
      } else if (event.key === "Escape") {
        event.preventDefault();
        renameCommittedRef.current = true;
        onCancelRename();
      }
    },
    [onCancelRename, onCommitRename, renamingTitle, thread.title, threadRef],
  );
  const handleRenameBlur = useCallback(() => {
    if (!renameCommittedRef.current) onCommitRename(threadRef, renamingTitle, thread.title);
  }, [onCommitRename, renamingTitle, thread.title, threadRef]);
  const stopAnd = useCallback(
    (action: (threadRef: ScopedThreadRef) => void) => (event: ReactMouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      action(threadRef);
    },
    [threadRef],
  );
  const handlePrClick = useCallback(
    (event: ReactMouseEvent<HTMLElement>) => {
      if (prStatus) onOpenPrLink(event, prStatus.url);
    },
    [onOpenPrLink, prStatus],
  );

  // One surface model for every row: status lives in the content, surface is
  // reserved for interaction (hover, multi-select, route).
  const rowSurfaceClassName = cn(
    "group/sidebar-row relative w-full cursor-pointer overflow-hidden rounded-md text-left outline-none select-none focus-visible:ring-1 focus-visible:ring-ring data-[chat-drop-target]:ring-2 data-[chat-drop-target]:ring-inset data-[chat-drop-target]:ring-primary/60",
    section === "settled" && "[&:not(:hover):not(:focus-within)_*]:text-secondary-label/70",
    props.isActive
      ? "bg-sidebar-row-active text-sidebar-foreground"
      : isSelected
        ? "bg-sidebar-row-selected text-sidebar-foreground ring-1 ring-inset ring-primary/30"
        : shouldRecede
          ? "text-sidebar-muted-foreground/75 hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
          : "bg-transparent text-sidebar-foreground hover:bg-sidebar-row-hover",
  );

  const title = isRenaming ? (
    <input
      autoFocus
      value={renamingTitle}
      aria-label="Chat title"
      onChange={(event) => onRenameTitleChange(event.target.value)}
      onFocus={(event) => event.currentTarget.select()}
      onKeyDown={handleRenameKeyDown}
      onBlur={handleRenameBlur}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      className="min-w-0 flex-1 rounded-sm border border-input bg-card px-1 text-sm font-medium text-card-foreground outline-none focus:border-foreground"
    />
  ) : (
    <span
      data-testid={`thread-title-${thread.id}`}
      title={threadDisplayTitle(thread.title)}
      className={cn(
        "min-w-0 flex-1 truncate text-sm",
        shouldRecede ? "font-normal" : "font-medium",
        variant === "card"
          ? shouldRecede
            ? "text-secondary-label"
            : isUnread || yourTurn || status === "input"
              ? "text-foreground"
              : "text-foreground/90"
          : cn(
              "group-focus-within/sidebar-row:text-foreground group-hover/sidebar-row:text-foreground",
              props.isActive || status === "input"
                ? "text-foreground"
                : isPinnedRow
                  ? "text-sidebar-foreground/90"
                  : isUnread || yourTurn
                    ? "text-muted-foreground"
                    : "text-secondary-label/70",
            ),
      )}
    >
      {threadDisplayTitle(thread.title)}
    </span>
  );

  const spawnedBadge = isFromAssistant(thread, null) ? (
    <SidebarFromUnoBadge threadId={thread.id} />
  ) : thread.spawnedByThreadId ? (
    <SidebarSpawnedThreadBadge
      environmentId={thread.environmentId}
      threadId={thread.id}
      spawnedByThreadId={thread.spawnedByThreadId}
    />
  ) : null;
  const pinIndicator =
    thread.pinnedAt != null ? (
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              aria-label="Unpin chat"
              onClick={stopAnd(onUnpin)}
              className="inline-flex cursor-pointer items-center rounded-sm text-muted-foreground/65 outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            />
          }
        >
          <PinIcon aria-hidden className="size-3 shrink-0" />
        </TooltipTrigger>
        <TooltipPopup>Unpin chat</TooltipPopup>
      </Tooltip>
    ) : null;
  const terminalStatusIcon = terminalStatus ? (
    <span
      role="img"
      aria-label={terminalStatus.label}
      title={terminalStatus.label}
      className={cn("inline-flex shrink-0 items-center justify-center", terminalStatus.colorClass)}
    >
      <TerminalIcon className={cn("size-3.5", terminalStatus.pulse && "animate-pulse")} />
    </span>
  ) : null;
  const prBadge = prStatus ? (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={prStatus.tooltip}
            onClick={handlePrClick}
            className={cn(
              "inline-flex shrink-0 cursor-pointer items-center gap-0.5 whitespace-nowrap border-b border-transparent text-xs tabular-nums hover:border-current focus-visible:outline-2 focus-visible:outline-ring",
              prStatus.colorClass,
            )}
          />
        }
      >
        <ChangeRequestStatusIcon className="size-3" />
        {pr?.number}
      </TooltipTrigger>
      <TooltipPopup side="top">{prStatus.tooltip}</TooltipPopup>
    </Tooltip>
  ) : null;
  const machineMark =
    (props.showMachine ?? isRemote) ? (
      <span className="inline-flex shrink-0 items-center gap-0.5">
        <MachineChip
          className={availability.status === "live" ? undefined : "opacity-60"}
          detail={availability.reason}
          identity={machineIdentity}
          size="sm"
        />
        {availability.status === "offline" ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <span aria-label={availability.reason} className="inline-flex items-center" />
              }
            >
              <CloudOffIcon className="block size-3 text-warning" />
            </TooltipTrigger>
            <TooltipPopup side="top">{availability.reason}</TooltipPopup>
          </Tooltip>
        ) : null}
      </span>
    ) : null;

  if (variant === "d") {
    const mark = dRowMark(status, turnKind);
    // Its turn is over, its work isn't (T71): a quiet line, no spinner.
    const background =
      mark === "working" && isInBackground(thread) && thread.backgroundWork
        ? backgroundWorkLabel(Date.parse(thread.backgroundWork.since), Date.parse(props.now))
        : null;
    const markWantsPerson =
      mark === "your-turn" || mark === "called" || mark === "input" || mark === "approval";
    const parked = section === "settled" || section === "snoozed";
    // Read and Snooze come first: the chat stays or comes back. Done is the
    // quiet one, an icon that just takes the chat out of the list.
    // A pinned chat is kept at hand (Misha 30.10): Read and Unpin, no more.
    const pinnedRow = section === "pinned";
    const showRead = yourTurn && !parked;
    const showDSnooze = showSnoozeButton && !parked && !pinnedRow;
    const showDone = canSettle && !parked && !pinnedRow;
    const hasActions = showRead || showDSnooze || showDone || pinnedRow;
    const dActionClassName =
      "inline-flex h-6 cursor-pointer items-center rounded-md px-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground";
    // Buttons are h-6 px-1.5 (1.625rem wide) with gap-0.5 between them.
    const actionCount = [showRead, showDSnooze, showDone, pinnedRow].filter(Boolean).length;
    const actionsWidthRem = actionCount * 1.625 + Math.max(0, actionCount - 1) * 0.125;
    const tailHide = hasActions ? D_ROW_TAIL_HIDE : undefined;
    // Every row says its age; only the working spinner stands in for it
    // (it already means "now"). "Ready" and the dots sit after the age.
    const ageLabel =
      props.activityAtMs === undefined || mark === "working"
        ? ""
        : chatAgeLabel(props.activityAtMs, Date.parse(props.now));
    return (
      <li data-thread-item className="list-none">
        <div
          {...chatDragProps}
          role="button"
          tabIndex={0}
          data-testid="sidebar-row-d"
          data-open-chat={props.isActive ? "" : undefined}
          data-sidebar-section={section}
          data-thread-mark={mark ?? undefined}
          data-menu-open={snoozeMenuOpen ? "" : undefined}
          className={cn(
            rowSurfaceClassName,
            "flex h-8 items-center gap-2 pr-1.5",
            props.nested ? "pl-8" : "pl-2.5",
          )}
          onClick={handleClick}
          onDoubleClick={handleDoubleClick}
          onKeyDown={handleKeyDown}
          onContextMenu={handleContextMenu}
        >
          <div
            data-testid="sidebar-row-content"
            style={
              hasActions
                ? ({ "--row-actions-w": `${actionsWidthRem}rem` } as React.CSSProperties)
                : undefined
            }
            className={cn(
              "@container/sidebar-row-content flex min-w-0 flex-1 items-center gap-2",
              hasActions && D_ROW_FADE,
            )}
          >
            {props.placeName ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <span
                      className="inline-flex shrink-0 items-center"
                      aria-label={props.placeName}
                      data-testid="sidebar-row-place"
                    />
                  }
                >
                  {props.placeHome || !props.project ? (
                    <HouseIcon className="size-3.5 shrink-0 text-muted-foreground/60" />
                  ) : (
                    <ProjectFavicon
                      environmentId={props.project.environmentId}
                      cwd={props.project.cwd}
                      name={props.placeName}
                    />
                  )}
                </TooltipTrigger>
                <TooltipPopup side="top">{props.placeName}</TooltipPopup>
              </Tooltip>
            ) : null}
            {props.startedBy ? (
              <StartedByFace startedBy={props.startedBy} threadId={thread.id} />
            ) : props.fromUno ? (
              <UnoFace className="size-3.5" title="Started by Uno" />
            ) : null}
            {isRenaming ? (
              title
            ) : (
              <span
                data-testid={`thread-title-${thread.id}`}
                title={threadDisplayTitle(thread.title)}
                className={cn(
                  // Basis = its text, so it gives way last: the computer's
                  // name shrinks before the title does (25.11).
                  "min-w-0 flex-[1_1_auto] truncate text-sm",
                  props.isActive || markWantsPerson
                    ? "text-foreground"
                    : shouldRecede
                      ? "text-sidebar-foreground/70"
                      : "text-sidebar-foreground/90",
                  markWantsPerson && "font-medium",
                )}
              >
                {threadDisplayTitle(thread.title)}
              </span>
            )}
            {/* Pinned chats lead the list (T65): a quiet pin says why; Unpin
                is the row's hover action. */}
            {pinnedRow ? (
              <PinIcon
                aria-label="Pinned"
                data-testid="sidebar-row-pinned-mark"
                className="size-3 shrink-0 text-sidebar-muted-foreground/55"
              />
            ) : (
              pinIndicator
            )}
            {props.computerIcon ? (
              (props.showMachine ?? isRemote) ? (
                <span className={cn("contents", tailHide)}>
                  <SidebarDComputerChip environmentId={thread.environmentId} />
                </span>
              ) : null
            ) : machineMark ? (
              <span className={cn("contents", tailHide)}>{machineMark}</span>
            ) : null}
            <span
              className={cn(
                "ml-auto flex h-6 shrink-0 items-center justify-end gap-1.5",
                mark ? "min-w-4" : null,
                tailHide,
              )}
            >
              {props.agentLed && !markWantsPerson ? (
                <span
                  role="img"
                  aria-label="An agent is driving this chat"
                  title="An agent is driving this chat — you'll see Ready or Needs you when it's your turn"
                  data-testid="sidebar-row-agent-led"
                  className="inline-flex items-center"
                >
                  <BotIcon className="size-3 text-sidebar-muted-foreground/60" />
                </span>
              ) : null}
              {ageLabel ? (
                <span
                  data-testid="sidebar-row-age"
                  title={chatAgeTitle(props.activityAtMs ?? Number.NaN)}
                  className="hidden text-[11px] whitespace-nowrap tabular-nums text-sidebar-muted-foreground/60 @[12rem]/sidebar-row-content:inline"
                >
                  {ageLabel}
                </span>
              ) : null}
              <SidebarPendingCount count={thread.pendingForYouCount ?? 0} />
              {background !== null ? (
                <span
                  role="status"
                  data-testid="sidebar-row-background"
                  title="The agent finished its turn but left work running in the background. It reports back when it's done; you can write to it meanwhile."
                  className="text-[11px] whitespace-nowrap tabular-nums text-sidebar-muted-foreground/70"
                >
                  {background}
                </span>
              ) : (
                <SidebarDMark mark={mark} callReason={thread.personCallReason ?? null} />
              )}
            </span>
          </div>
          {hasActions ? (
            <span
              data-testid="sidebar-row-actions"
              className={cn(
                "pointer-events-none absolute top-1/2 right-1.5 flex h-6 -translate-y-1/2 items-center gap-0.5 opacity-0 transition-opacity group-hover/sidebar-row:pointer-events-auto group-hover/sidebar-row:opacity-100 group-focus-within/sidebar-row:pointer-events-auto group-focus-within/sidebar-row:opacity-100",
                snoozeMenuOpen && "pointer-events-auto opacity-100",
              )}
            >
              {showRead ? (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        aria-label="Mark chat as read"
                        data-testid="sidebar-row-read"
                        onClick={stopAnd((ref) => setThreadReadAt(ref, new Date().toISOString()))}
                        className={dActionClassName}
                      />
                    }
                  >
                    <EyeIcon className="size-3.5" />
                  </TooltipTrigger>
                  <TooltipPopup side="top">Mark as read — it stays in the list</TooltipPopup>
                </Tooltip>
              ) : null}
              {showDSnooze ? (
                <SnoozeMenuButton
                  open={snoozeMenuOpen}
                  onOpenChange={setSnoozeMenuOpen}
                  onSnooze={(snoozedUntil) => onSnooze(threadRef, snoozedUntil)}
                  onPickTime={() => onPickSnoozeTime(threadRef)}
                />
              ) : null}
              {showDone ? (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        aria-label="Mark chat done"
                        data-testid="sidebar-row-done"
                        onClick={stopAnd(onSettle)}
                        className={dActionClassName}
                      />
                    }
                  >
                    <CheckIcon className="size-3.5" />
                  </TooltipTrigger>
                  <TooltipPopup side="top">Done — take it out of the list</TooltipPopup>
                </Tooltip>
              ) : null}
              {pinnedRow ? (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        aria-label="Unpin chat"
                        data-testid="sidebar-row-unpin"
                        onClick={stopAnd(onUnpin)}
                        className={dActionClassName}
                      />
                    }
                  >
                    <PinOffIcon className="size-3.5" />
                  </TooltipTrigger>
                  <TooltipPopup side="top">Unpin chat</TooltipPopup>
                </Tooltip>
              ) : null}
            </span>
          ) : null}
          {props.jumpLabel ? <JumpHintBadge label={props.jumpLabel} /> : null}
        </div>
      </li>
    );
  }

  if (variant === "slim") {
    const isSnoozedRow = section === "snoozed";
    const slimActionClassName =
      "pointer-events-none absolute inset-y-0 right-0 -mr-1 inline-flex cursor-pointer items-center gap-1 rounded-md bg-transparent px-1.5 text-xs text-muted-foreground opacity-0 transition-opacity hover:text-foreground focus-visible:pointer-events-auto focus-visible:opacity-100 group-hover/sidebar-row:pointer-events-auto group-hover/sidebar-row:opacity-100";
    return (
      <li data-thread-item className="list-none">
        <div
          {...chatDragProps}
          role="button"
          tabIndex={0}
          data-testid="sidebar-row-slim"
          data-sidebar-section={section}
          className={cn(rowSurfaceClassName, "flex h-9 items-center gap-2.5 px-2.5")}
          onClick={handleClick}
          onDoubleClick={handleDoubleClick}
          onKeyDown={handleKeyDown}
          onContextMenu={handleContextMenu}
        >
          {/* History recedes: dimmed favicon at rest, restored on hover. */}
          <span
            className={cn(
              "flex shrink-0 transition-opacity",
              !isPinnedRow &&
                (!props.isActive || section === "settled") &&
                "opacity-40 grayscale group-focus-within/sidebar-row:opacity-100 group-focus-within/sidebar-row:grayscale-0 group-hover/sidebar-row:opacity-100 group-hover/sidebar-row:grayscale-0",
            )}
          >
            {props.project ? (
              <ProjectFavicon
                environmentId={props.project.environmentId}
                cwd={props.project.cwd}
                className="size-4"
              />
            ) : (
              <FolderIcon className="size-4 text-muted-foreground/50" />
            )}
          </span>
          {spawnedBadge}
          {title}
          {pinIndicator}
          {terminalStatusIcon}
          {machineMark}
          <span className="relative ml-auto flex h-6 min-w-8 shrink-0 items-center justify-end">
            <span className="inline-flex justify-end tabular-nums text-secondary-label transition-opacity group-hover/sidebar-row:opacity-0">
              {isSnoozedRow &&
              thread.snoozedUntil != null &&
              !isSnoozedUntilOpened(thread.snoozedUntil) ? (
                // Snoozed rows show when they come back, not when last touched.
                <span
                  className="text-xs text-blue-600 tabular-nums dark:text-blue-400"
                  title={`Snoozed until ${snoozeWakeDescription(thread.snoozedUntil, new Date(props.now))}`}
                >
                  {snoozeWakeLabel(thread.snoozedUntil, props.now)}
                </span>
              ) : (
                <span className="text-xs">
                  {section === "settled" ? settledTimeLabel(thread) : threadTimeLabel(thread)}
                </span>
              )}
            </span>
            {isSnoozedRow ? (
              snoozeSupported ? (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        aria-label="Wake chat now"
                        onClick={stopAnd(onUnsnooze)}
                        className={slimActionClassName}
                      />
                    }
                  >
                    <AlarmClockOffIcon className="mb-px size-3.5" />
                  </TooltipTrigger>
                  <TooltipPopup side="top">Wake now</TooltipPopup>
                </Tooltip>
              ) : null
            ) : settlementSupported ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      aria-label={props.simple ? "Move back from Done" : "Un-settle chat"}
                      onClick={stopAnd(onUnsettle)}
                      className={slimActionClassName}
                    />
                  }
                >
                  <Undo2Icon className="mb-px size-3.5" />
                </TooltipTrigger>
                <TooltipPopup side="top">
                  {props.simple ? "Move back from Done" : "Un-settle chat"}
                </TooltipPopup>
              </Tooltip>
            ) : null}
          </span>
          {props.jumpLabel ? <JumpHintBadge label={props.jumpLabel} /> : null}
        </div>
      </li>
    );
  }

  return (
    <li data-thread-item className="list-none py-0.5">
      <div
        {...chatDragProps}
        role="button"
        tabIndex={0}
        data-testid="sidebar-row-card"
        data-sidebar-section={section}
        className={rowSurfaceClassName}
        onClick={handleClick}
        onDoubleClick={handleDoubleClick}
        onKeyDown={handleKeyDown}
        onContextMenu={handleContextMenu}
      >
        <div className="relative z-10 h-[4.875rem] px-[var(--sidebar-row-content-inset)] py-[var(--sidebar-content-inset)]">
          <div className="flex h-5 min-w-0 items-center gap-1.5">
            {props.project ? (
              <ProjectFavicon
                environmentId={props.project.environmentId}
                cwd={props.project.cwd}
                className="size-4 shrink-0"
              />
            ) : null}
            {props.projectDisplayName ? (
              <span
                className={cn(
                  "min-w-0 flex-1 truncate text-xs text-secondary-label",
                  shouldRecede ? "font-normal" : "font-medium",
                )}
              >
                {props.projectDisplayName}
              </span>
            ) : (
              <span className="flex-1" />
            )}
            {pinIndicator}
            {/* The visible state owns this slot's width: status at rest,
                actions on hover / keyboard focus or while the menu is open. */}
            <span className="group/sidebar-status-slot relative ml-auto flex h-5 min-w-8 shrink-0 items-stretch justify-end text-xs">
              <span
                className={cn(
                  "pointer-events-none flex items-center self-center justify-self-end tabular-nums text-secondary-label transition-opacity",
                  (canSettle || showSnoozeButton) &&
                    "group-has-[:focus-visible]/sidebar-status-slot:absolute group-has-[:focus-visible]/sidebar-status-slot:right-0 group-has-[:focus-visible]/sidebar-status-slot:opacity-0 group-hover/sidebar-row:absolute group-hover/sidebar-row:right-0 group-hover/sidebar-row:opacity-0",
                  snoozeMenuOpen && "absolute right-0 opacity-0",
                )}
              >
                {topStatus ? (
                  <span
                    className={cn(
                      "inline-flex items-center gap-1 font-medium",
                      topStatus.className,
                    )}
                  >
                    {topStatus.icon === "working" ? (
                      <CircleDashedIcon aria-hidden className="size-4 shrink-0" />
                    ) : topStatus.icon === "input" ? (
                      <MessageCircleQuestionIcon aria-hidden className="size-4 shrink-0" />
                    ) : topStatus.icon === "approval" ? (
                      <ShieldQuestionIcon aria-hidden className="size-4 shrink-0" />
                    ) : topStatus.icon === "failed" ? (
                      <CircleAlertIcon aria-hidden className="size-4 shrink-0" />
                    ) : topStatus.icon === "stopped" ? (
                      <CirclePauseIcon aria-hidden className="size-4 shrink-0" />
                    ) : (
                      <CircleCheckIcon aria-hidden className="size-4 shrink-0" />
                    )}
                    <span role="status">{topStatus.label}</span>
                    {status === "working" ? (
                      <span aria-hidden>
                        <WorkingDuration startedAt={resolveWorkingStartedAt(thread)} />
                      </span>
                    ) : null}
                  </span>
                ) : (
                  threadTimeLabel(thread)
                )}
              </span>
              {canSettle || showSnoozeButton ? (
                <span
                  className={cn(
                    "pointer-events-none absolute inset-y-0 right-0 flex items-stretch opacity-0 transition-opacity has-[:focus-visible]:pointer-events-auto has-[:focus-visible]:static has-[:focus-visible]:opacity-100 group-hover/sidebar-row:pointer-events-auto group-hover/sidebar-row:static group-hover/sidebar-row:opacity-100",
                    snoozeMenuOpen && "pointer-events-auto static opacity-100",
                  )}
                >
                  {showSnoozeButton ? (
                    <SnoozeMenuButton
                      open={snoozeMenuOpen}
                      onOpenChange={setSnoozeMenuOpen}
                      onSnooze={(snoozedUntil) => onSnooze(threadRef, snoozedUntil)}
                      onPickTime={() => onPickSnoozeTime(threadRef)}
                    />
                  ) : null}
                  {canSettle ? (
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <button
                            type="button"
                            aria-label={props.simple || yourTurn ? "Mark chat done" : "Settle chat"}
                            onClick={stopAnd(onSettle)}
                            className="-mr-1 inline-flex cursor-pointer items-center gap-1 rounded-md bg-transparent px-1.5 text-xs text-muted-foreground hover:text-foreground"
                          />
                        }
                      >
                        <CheckIcon className="size-3.5" />
                        {props.simple || yourTurn ? "Done" : "Settle"}
                      </TooltipTrigger>
                      <TooltipPopup>
                        {props.simple
                          ? "Done: move it to the Done list"
                          : yourTurn
                            ? "Done: nothing more to answer — move it to the settled list"
                            : "Settle chat: move it to the settled list"}
                      </TooltipPopup>
                    </Tooltip>
                  ) : null}
                </span>
              ) : null}
            </span>
          </div>
          <div className="mt-1 flex min-w-0 items-center gap-1.5">
            {spawnedBadge}
            {title}
          </div>
          <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-secondary-label">
            {/* Always the branch: the row's most stable identifier. */}
            {thread.branch ? (
              <>
                {thread.worktreePath ? (
                  <span
                    role="img"
                    aria-label={`Worktree: ${formatWorktreePathForDisplay(thread.worktreePath)}`}
                    title={`Worktree: ${formatWorktreePathForDisplay(thread.worktreePath)}`}
                    className="inline-flex items-center justify-center"
                  >
                    <FolderGit2Icon className="size-3 text-muted-foreground/40" />
                  </span>
                ) : (
                  <GitBranchIcon aria-hidden className="size-3 shrink-0 text-muted-foreground/40" />
                )}
                <span className="min-w-0 flex-1 truncate whitespace-nowrap text-muted-foreground/40">
                  {thread.branch}
                </span>
              </>
            ) : (
              <span className="flex-1" />
            )}
            {terminalStatusIcon}
            {prBadge}
            <span className="ml-auto inline-flex shrink-0 items-center gap-1">
              {machineMark}
              {driverKind ? (
                <ProviderInstanceIcon
                  driverKind={driverKind}
                  displayName={thread.modelSelection?.model ?? driverKind}
                  iconClassName="size-3.5 opacity-60"
                />
              ) : null}
            </span>
          </div>
        </div>
        {props.jumpLabel ? <JumpHintBadge label={props.jumpLabel} /> : null}
      </div>
    </li>
  );
});

const SidebarSearchResultRow = memo(function SidebarSearchResultRow(props: {
  thread: SidebarThreadSummary;
  project: Project | null;
  isHighlighted: boolean;
  isRouteActive: boolean;
  resultId: string;
  onHighlight: () => void;
  onSelect: () => void;
}) {
  const { thread, project } = props;
  return (
    <li role="presentation" className="list-none">
      <button
        id={props.resultId}
        type="button"
        role="option"
        // aria-activedescendant options: focus stays on the search input.
        tabIndex={-1}
        aria-selected={props.isHighlighted}
        aria-current={props.isRouteActive ? "page" : undefined}
        onMouseMove={props.onHighlight}
        onClick={props.onSelect}
        className={cn(
          "flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-left text-sm outline-none",
          props.isHighlighted || props.isRouteActive
            ? "bg-sidebar-row-active text-sidebar-foreground"
            : "text-sidebar-muted-foreground/75 hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
        )}
      >
        {project ? (
          <ProjectFavicon
            environmentId={project.environmentId}
            cwd={project.cwd}
            className="size-4 shrink-0"
          />
        ) : null}
        <span className="min-w-0 flex-1 truncate" title={threadDisplayTitle(thread.title)}>
          {threadDisplayTitle(thread.title)}
        </span>
        <span className="shrink-0 text-xs text-muted-foreground/55 tabular-nums">
          {threadTimeLabel(thread)}
        </span>
      </button>
    </li>
  );
});

function useErrorToast() {
  return useCallback((title: string, error: unknown) => {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title,
        description: error instanceof Error ? error.message : "An error occurred.",
      }),
    );
  }, []);
}

function SidebarChatsLoading() {
  return (
    <div
      className="flex flex-col gap-2 px-2.5 py-3"
      aria-busy="true"
      aria-label="Loading chats"
      data-testid="sidebar-chats-loading"
    >
      <Skeleton className="h-4 w-4/5 rounded" />
      <Skeleton className="h-4 w-3/5 rounded" />
      <Skeleton className="h-4 w-2/3 rounded" />
    </div>
  );
}

export default function Sidebar() {
  const sidebarMode = useNavStore((state) => state.sidebarMode);
  // Rail layout: this sidebar is the panel next to the rail and shows one
  // section at a time. Standard layout: "Home" lives in the main area, so a
  // "home" left over from the rail reads as Chats.
  const railLayout = useNavLayout() === "rail";
  // Standard layout (0.0.83): "Home" lives in the main area and the Inbox is
  // the bell's popover, so a "home" or "inbox" left over from the rail (or an
  // older version) reads as Chats — the chat list never disappears behind the
  // Inbox, and Home and Inbox are never highlighted together.
  const listMode: SidebarMode = railLayout
    ? sidebarMode
    : sidebarMode === "home" || sidebarMode === "inbox"
      ? "chats"
      : sidebarMode;
  // Simplification 01.10: without Dev mode the chat menu has four items and
  // the history is one "Done" shelf; Dev mode brings back the rest.
  const devMode = useDevMode();
  const simple = !devMode;
  const { pins } = usePins();
  const appPinsInRow = useAppPinsInRow();
  const pathname = useLocation({ select: (location) => location.pathname });
  const isOnSettings = pathname.startsWith("/settings");
  const router = useRouter();
  const { isMobile, setOpenMobile, open: sidebarOpen, setOpen } = useSidebar();
  const showErrorToast = useErrorToast();

  // ── Data: projects and chats in the machine scope ────────────────────
  const activeEnvironmentId = useStore((store) => store.activeEnvironmentId);
  // E1 (flows v2, [life-work-full/2]): until the computer's first snapshot
  // arrives the list is unknown, not empty — grey rows instead of a flash of
  // "No chats yet". Capped, so a computer that never answers still ends on
  // the empty state with its "New chat" button.
  // S6 29.10: one rule with "/" (lib/firstSnapshot) — also while the active
  // computer isn't picked yet, which drew "Add a project" before the grey rows.
  const firstSnapshotPending = useFirstSnapshotPending();
  const otherComputersPending = useOtherComputersPending();
  // The setup's project being made shows in the empty list (SidebarEmptyProjects).
  const setupPreviewName = useSetupProjectPreview((state) => state.name);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const allMachinesSidebar = useFeatureFlag("allMachinesSidebar");
  const unoWorkV2 = useFeatureFlag("unoWorkV2");
  // Labs "Sidebar view menu" (w0138 p5): the title menu, One list / Inbox
  // with the project on each row, computers. Off — the 0.0.137 sidebar.
  const sidebarViewMenu = useFeatureFlag("sidebarViewMenu");
  // Labs "Uno's chats in the sidebar" (w0138 p6–p7): the assistants on top,
  // each unfolding its chats. Off — the 0.0.137 Uno row. With the team of
  // assistants on the account (22.10) the block is there regardless.
  const teamShown = useTeamShown();
  const assistantChatsInSidebar = useFeatureFlag("assistantChatsInSidebar") || teamShown;
  const environmentScopeSetting = useSettings((s) => s.sidebarEnvironmentScope);
  const machineScope = useMemo(
    () =>
      resolveSidebarProjectScope({
        // Sidebar D with the view menu honours the setting itself: every
        // computer in one sidebar when the person chose "Chats from all computers".
        scope:
          allMachinesSidebar || (sidebarViewMenu && !railLayout)
            ? environmentScopeSetting
            : "active",
        activeEnvironmentId,
        primaryEnvironmentId,
      }),
    [
      activeEnvironmentId,
      allMachinesSidebar,
      environmentScopeSetting,
      primaryEnvironmentId,
      railLayout,
      sidebarViewMenu,
    ],
  );
  const chatsLoading =
    firstSnapshotPending || (machineScope.kind === "all-environments" && otherComputersPending);
  const projects = useStore(
    useShallow((store) =>
      machineScope.kind === "all-environments"
        ? selectProjectsAcrossEnvironments(store)
        : selectProjectsForEnvironment(
            store,
            machineScope.kind === "environment" ? machineScope.environmentId : null,
          ),
    ),
  );
  const scopeThreads = useStore(
    useShallow((store) =>
      machineScope.kind === "all-environments"
        ? selectSidebarThreadsAcrossEnvironments(store)
        : selectSidebarThreadsForEnvironment(
            store,
            machineScope.kind === "environment" ? machineScope.environmentId : null,
          ),
    ),
  );
  // Assistants D (Misha 28.10): the chats an assistant started sit in the
  // common list with "started by <name>"; with one computer in view, the
  // ones started on the other computers come along with their computer.
  // Gating (28.10): only with the assistants update — not for Labs alone.
  const dStartedByInList = !railLayout && teamShown;
  const startedBy = useStartedBy(dStartedByInList);
  const startedByOutOfView = useMemo(
    () =>
      dStartedByInList
        ? startedByElsewhere({
            threads: startedBy.threads,
            startedBy: startedBy.byKey,
            inView: machineScope.kind === "environment" ? machineScope.environmentId : null,
          })
        : EMPTY_THREADS,
    [dStartedByInList, machineScope, startedBy],
  );
  const threads = useMemo(
    () =>
      startedByOutOfView.length === 0 ? scopeThreads : [...scopeThreads, ...startedByOutOfView],
    [scopeThreads, startedByOutOfView],
  );
  // Their projects name them (the list's own projects stay this computer's).
  const allProjectsForOutOfView = useStore(
    useShallow((store) =>
      startedByOutOfView.length > 0 ? selectProjectsAcrossEnvironments(store) : NO_PROJECTS,
    ),
  );
  const projectOrder = useUiStateStore((store) => store.projectOrder);
  const reorderProjects = useUiStateStore((store) => store.reorderProjects);
  const sidebarThreadSortOrder = useSettings((s) => s.sidebarThreadSortOrder);
  const confirmThreadDelete = useSettings((s) => s.confirmThreadDelete);
  const confirmThreadArchive = useSettings((s) => s.confirmThreadArchive);
  const projectGroupingSettings = useSettings(
    useShallow((settings) => ({
      sidebarProjectGroupingMode: settings.sidebarProjectGroupingMode,
      sidebarProjectGroupingOverrides: settings.sidebarProjectGroupingOverrides,
    })),
  );
  const keybindings = useServerKeybindings();
  const serverProviders = useServerProviders();
  const providerDriverByInstanceId = useMemo(
    () =>
      new Map<string, ProviderDriverKind>(
        serverProviders.map((provider) => [provider.instanceId, provider.driver]),
      ),
    [serverProviders],
  );
  const resolveEnvironmentLabel = useSidebarEnvironmentLabelResolver();
  const projectEnvironmentIds = useMemo(
    () => [...new Set(projects.map((project) => project.environmentId))],
    [projects],
  );
  const machineIdentities = useSidebarMachineIdentities({
    primaryEnvironmentId,
    projectEnvironmentIds,
    resolveEnvironmentLabel,
  });

  const orderedProjects = useMemo(
    () =>
      orderItemsByPreferredIds({
        items: projects,
        preferredIds: projectOrder,
        getId: getProjectOrderKey,
      }),
    [projectOrder, projects],
  );
  // Logical groups (one repository on several machines is one project) name
  // the rows and fill the scope picker. Helper projects stay out of it.
  const projectGroups = useMemo(
    () =>
      buildSidebarProjectSnapshots({
        projects: orderedProjects,
        settings: projectGroupingSettings,
        primaryEnvironmentId,
        resolveEnvironmentLabel,
      }).filter((group) => !isAssistantProjectId(group.id)),
    [orderedProjects, primaryEnvironmentId, projectGroupingSettings, resolveEnvironmentLabel],
  );
  // The Uno chat (pinned on top) and the assistant's other chats, which the
  // "Older Uno chats" scope lists when there are any.
  const assistantChatId = useAssistantChat().chat?.id ?? null;
  // The assistants are back on top of the sidebar (w0138 p6–p7, Labs): each
  // one unfolds its own conversations, so they never show twice in the list.
  // Off — as in 0.0.137: the Uno row left the sidebar (01.10), the assistant
  // lives under Assistants, its conversations are not folded under a row.
  const showAssistantRow = assistantChatsInSidebar;
  const hasHelperProjects = useMemo(
    () =>
      threads.some(
        (thread) =>
          thread.archivedAt === null &&
          isOlderAssistantChat(thread, assistantChatId) &&
          !isEmptyAutoChat(thread),
      ),
    [assistantChatId, threads],
  );
  const projectByKey = useMemo(() => {
    const map = new Map<string, Project>(
      projects.map((project) => [`${project.environmentId}:${project.id}`, project]),
    );
    if (startedByOutOfView.length > 0) {
      const wanted = new Set(startedByOutOfView.map(projectKeyOf));
      for (const project of allProjectsForOutOfView) {
        const key = `${project.environmentId}:${project.id}`;
        if (wanted.has(key) && !map.has(key)) map.set(key, project);
      }
    }
    return map;
  }, [allProjectsForOutOfView, projects, startedByOutOfView]);
  const projectDisplayNameByKey = useMemo(() => {
    const map = new Map<string, string>();
    for (const group of projectGroups) {
      for (const member of group.memberProjects) {
        map.set(`${member.environmentId}:${member.id}`, group.displayName);
      }
    }
    for (const project of projects) {
      if (isAssistantProjectId(project.id)) {
        map.set(`${project.environmentId}:${project.id}`, ASSISTANT_CHAT_NAME);
      }
    }
    return map;
  }, [projectGroups, projects]);
  // Sidebar D: a project on several computers is one project (its group key).
  const projectGroupKeyByKey = useMemo(() => {
    const map = new Map<string, string>();
    for (const group of projectGroups) {
      for (const member of group.memberProjects) {
        map.set(`${member.environmentId}:${member.id}`, group.projectKey);
      }
    }
    return map;
  }, [projectGroups]);

  // ── Project scope ─────────────────────────────────────────────────────
  const [projectScopeKey, setProjectScopeKey] = useLocalStorage<string | null, string | null>(
    PROJECT_SCOPE_KEY,
    null,
    Schema.NullOr(Schema.String),
  );
  const projectScopeItems = useMemo(
    () => [
      { value: ALL_SCOPE, label: "All projects" },
      ...(hasHelperProjects ? [{ value: HELPER_SCOPE, label: "Uno conversations" }] : []),
      ...projectGroups.map((group) => ({ value: group.projectKey, label: group.displayName })),
    ],
    [hasHelperProjects, projectGroups],
  );
  const projectGroupByScopeKey = useMemo(
    () => new Map(projectGroups.map((group) => [group.projectKey, group] as const)),
    [projectGroups],
  );
  // Sidebar D groups chats by project itself: the project filter (and its
  // stored choice) only applies in the Labs rail layout.
  const scopedProjectGroup: SidebarProjectSnapshot | null =
    railLayout && projectScopeKey !== null
      ? (projectGroupByScopeKey.get(projectScopeKey) ?? null)
      : null;
  const isHelperScope = railLayout && projectScopeKey === HELPER_SCOPE && hasHelperProjects;
  const selectedProjectScopeItem =
    projectScopeItems.find((item) => item.value === (projectScopeKey ?? ALL_SCOPE)) ??
    projectScopeItems[0]!;
  const scopedProjectKeys = useMemo(
    () =>
      scopedProjectGroup === null
        ? null
        : new Set(
            scopedProjectGroup.memberProjectRefs.map(
              (projectRef) => `${projectRef.environmentId}:${projectRef.projectId}`,
            ),
          ),
    [scopedProjectGroup],
  );
  const [projectScopeMenuState, dispatchProjectScopeMenu] = useReducer(
    reduceSidebarProjectScopeMenuState,
    { open: false, query: "" },
  );
  const projectScopeFilter = useComboboxFilter();
  const filteredProjectScopeItems = useMemo(
    () =>
      filterSidebarProjectScopeItems({
        items: projectScopeItems,
        query: projectScopeMenuState.query,
        matches: (item, query) =>
          projectScopeFilter.contains(item, query, (candidate) => candidate.label),
      }),
    [projectScopeFilter, projectScopeItems, projectScopeMenuState.query],
  );
  // A scope whose project is gone (removed, or on a machine now out of scope)
  // falls back to all projects once projects have loaded.
  useEffect(() => {
    if (!railLayout || projectScopeKey === null || projects.length === 0) return;
    if (projectScopeKey === HELPER_SCOPE ? !hasHelperProjects : scopedProjectGroup === null) {
      setProjectScopeKey(null);
    }
  }, [
    hasHelperProjects,
    projectScopeKey,
    projects.length,
    railLayout,
    scopedProjectGroup,
    setProjectScopeKey,
  ]);
  const headerSearchRef = useRef<HTMLDivElement | null>(null);

  // ── Route and selection ───────────────────────────────────────────────
  const routeThreadRef = useParams({
    strict: false,
    select: (params) => resolveThreadRouteRef(params),
  });
  const routeThreadKey = routeThreadRef ? scopedThreadKey(routeThreadRef) : null;
  const routeThreadKeyRef = useRef(routeThreadKey);
  routeThreadKeyRef.current = routeThreadKey;
  const clearSelection = useThreadSelectionStore((s) => s.clearSelection);
  const setSelectionAnchor = useThreadSelectionStore((s) => s.setAnchor);
  const toggleThreadSelection = useThreadSelectionStore((s) => s.toggleThread);
  const rangeSelectTo = useThreadSelectionStore((s) => s.rangeSelectTo);
  const removeFromSelection = useThreadSelectionStore((s) => s.removeFromSelection);
  const selectedThreadCount = useThreadSelectionStore((s) => s.selectedThreadKeys.size);
  const markThreadUnread = useUiStateStore((s) => s.markThreadUnread);
  const setThreadReadAt = useStore((s) => s.setThreadReadAt);
  // Scope flips drop the selection: bulk actions must never touch hidden rows.
  useEffect(() => {
    clearSelection();
  }, [clearSelection, projectScopeKey]);

  // ── Sections ──────────────────────────────────────────────────────────
  const now = useMinuteClock();
  // Agents' chats (Misha 13.11, v2 14.11): a chat an agent handles is not in
  // the list but behind the "Agents' chats" button — threads, then subagents
  // — unless it needs the person or is pinned; the view menu's switches put
  // threads and/or subagents back inline (this device). Without the view menu
  // (or in the rail layout) there is no button: inline, as before.
  const [dInlineAgentThreadsChoice, setDInlineAgentThreads] = useLocalStorage<boolean, boolean>(
    SIDEBAR_INLINE_AGENT_THREADS_KEY,
    false,
    Schema.Boolean,
  );
  const [dInlineSubagentsChoice, setDInlineSubagents] = useLocalStorage<boolean, boolean>(
    SIDEBAR_INLINE_SUBAGENTS_KEY,
    false,
    Schema.Boolean,
  );
  const dAgentsShelfOff = !sidebarViewMenu || railLayout;
  const dInlineAgentChats = useMemo(
    () => ({
      threads: dInlineAgentThreadsChoice || dAgentsShelfOff,
      subagents: dInlineSubagentsChoice || dAgentsShelfOff,
    }),
    [dAgentsShelfOff, dInlineAgentThreadsChoice, dInlineSubagentsChoice],
  );
  // Chats handled on another computer sit under their handler there (T63-C).
  const environmentIdByBoxId = useEnvironmentIdByBoxId();
  const threadByKey = useMemo(
    () => new Map(threads.map((thread) => [threadKeyOf(thread), thread] as const)),
    [threads],
  );
  // Uno Work 2.0: the chats bots lead are behind a line of their own.
  const { led: ledChats, rest: listedThreads } = useMemo(
    () =>
      unoWorkV2 && !railLayout && !isHelperScope
        ? takeLedChats(threads)
        : { led: EMPTY_THREADS, rest: threads },
    [isHelperScope, railLayout, threads, unoWorkV2],
  );
  const { pinnedThreads, activeThreads, snoozedThreads, settledThreads, agentChats, handedUnder } =
    useMemo(() => {
      const agentHandled: SidebarThreadSummary[] = [];
      // The assistants' chats drawn in the Assistants section (Hand to…, T63).
      const assistantHosts = new Set<string>();
      const nowMs = Date.parse(now);
      const inScope = (thread: SidebarThreadSummary) =>
        scopedProjectKeys === null ||
        scopedProjectKeys.has(projectKeyOf(thread)) ||
        threadKeyOf(thread) === routeThreadKey;
      // Behind the "Agents' chats" button, in the scope the list is in: the
      // chats an agent handles and those that answer to an agent now (once
      // "Only mine"'s, 0.0.204). Uno's running chats stay under Uno's row.
      const toAgentsShelf = (thread: SidebarThreadSummary) => {
        if (dAgentsShelfOff) return false;
        const underUnoRow =
          !dStartedByInList &&
          isFromAssistant(thread, assistantChatId) &&
          isRunningStatus(resolveSidebarThreadStatus(thread));
        const placement = sidebarAgentPlacement({
          thread,
          parent:
            thread.spawnedByThreadId == null
              ? undefined
              : threadByKey.get(
                  threadKeyOf({
                    environmentId: thread.environmentId,
                    id: thread.spawnedByThreadId,
                  }),
                ),
          assistantChatId,
          inline: dInlineAgentChats,
          ...(underUnoRow
            ? {}
            : {
                owner: threadOwnerWithStarter(
                  thread,
                  startedBy.byKey.has(startedByKey(thread.environmentId, thread.id)),
                  nowMs,
                ),
              }),
        });
        if (placement !== "agents") return false;
        if (!isHelperScope && inScope(thread)) agentHandled.push(thread);
        return true;
      };
      const visible = listedThreads.filter((thread) => {
        if (thread.archivedAt !== null) return false;
        if (thread.controller === "agent" && toAgentsShelf(thread)) return false;
        // A chat Uno opened by itself that nobody wrote in yet is noise.
        if (isEmptyAutoChat(thread) && threadKeyOf(thread) !== routeThreadKey) return false;
        const byAssistant =
          dStartedByInList && startedBy.byKey.has(startedByKey(thread.environmentId, thread.id));
        // The Uno chat is pinned on top of the sidebar, never in the list.
        if (assistantChatId !== null && thread.id === assistantChatId) {
          if (showAssistantRow) assistantHosts.add(threadKeyOf(thread));
          return false;
        }
        // Uno Work 2.0: the assistants are the bots; Threads keeps the
        // person's own threads only, the open one included.
        if (unoWorkV2 && !isUno2ThreadsChat(thread)) return false;
        const isOlderUnoChat = isOlderAssistantChat(thread, assistantChatId);
        if (isHelperScope) return isOlderUnoChat;
        // The assistant's other chats (older ones, Telegram / Slack chats) live
        // behind the "Older Uno chats" scope; the open one stays visible.
        if (!isRegularListChat(thread, assistantChatId)) {
          // A conversation with Uno shows under the Uno row (unfolded while
          // it is open), never twice.
          if (showAssistantRow && isTeamConversation(thread)) {
            assistantHosts.add(threadKeyOf(thread));
            return false;
          }
          // A chat an assistant started in its own folder: in the list, "started by".
          if (byAssistant) return !toAgentsShelf(thread);
          return threadKeyOf(thread) === routeThreadKey;
        }
        // The open chat stays listed even when the scope is another project.
        return inScope(thread) && !toAgentsShelf(thread);
      });
      // Chats handed to a listed chat sit under it (Hand to…, T63).
      const handed = nestHandedChats({
        listed: visible,
        shelf: agentHandled,
        keyOf: threadKeyOf,
        hosts: assistantHosts,
        environmentOfBox: (boxId) => environmentIdByBoxId.get(boxId) ?? null,
      });
      const sections = partitionSidebarThreads([...handed.listed], {
        now,
        sortOrder: sidebarThreadSortOrder,
      });
      return {
        pinnedThreads: sections.pinned,
        activeThreads: sections.active,
        snoozedThreads: sections.snoozed,
        settledThreads: sections.settled,
        agentChats: groupAgentChats(handed.shelf),
        handedUnder: handed.nested,
      };
    }, [
      assistantChatId,
      dAgentsShelfOff,
      dInlineAgentChats,
      dStartedByInList,
      isHelperScope,
      listedThreads,
      now,
      routeThreadKey,
      showAssistantRow,
      scopedProjectKeys,
      sidebarThreadSortOrder,
      startedBy.byKey,
      threadByKey,
      environmentIdByBoxId,
      unoWorkV2,
    ]);

  const [settledVisibleCount, setSettledVisibleCount] = useState(SETTLED_TAIL_INITIAL_COUNT);
  const settledResetKey = projectScopeKey ?? ALL_SCOPE;
  const lastSettledResetKeyRef = useRef(settledResetKey);
  if (lastSettledResetKeyRef.current !== settledResetKey) {
    lastSettledResetKeyRef.current = settledResetKey;
    setSettledVisibleCount(SETTLED_TAIL_INITIAL_COUNT);
  }
  const [settledShelfExpanded, setSettledShelfExpanded] = useLocalStorage(
    SETTLED_SHELF_EXPANDED_KEY,
    false,
    Schema.Boolean,
  );
  const [snoozedShelfExpanded, setSnoozedShelfExpanded] = useLocalStorage(
    SNOOZED_SHELF_EXPANDED_KEY,
    false,
    Schema.Boolean,
  );
  const [agentsShelfExpanded, setAgentsShelfExpanded] = useLocalStorage(
    AGENTS_SHELF_EXPANDED_KEY,
    false,
    Schema.Boolean,
  );
  const agentChatCount = agentChats.threads.length + agentChats.subagents.length;
  const [ledShelfExpanded, setLedShelfExpanded] = useState(false);
  const offerBots = useMemo(
    () => unoWorkV2 && chatsForBots(threads, Date.parse(now)),
    [now, threads, unoWorkV2],
  );
  // Folded, the button still shows the open chat, like the shelves below.
  const renderedAgentChats = useMemo(() => {
    if (agentsShelfExpanded) return agentChats;
    const open = (list: ReadonlyArray<SidebarThreadSummary>) =>
      list.filter((thread) => threadKeyOf(thread) === routeThreadKey);
    return { threads: open(agentChats.threads), subagents: open(agentChats.subagents) };
  }, [agentChats, agentsShelfExpanded, routeThreadKey]);
  const visibleSettledThreads = useMemo(() => {
    if (settledThreads.length <= settledVisibleCount) return settledThreads;
    const visible = settledThreads.slice(0, settledVisibleCount);
    // The open chat never hides under "Show more".
    const routeThread = settledThreads
      .slice(settledVisibleCount)
      .find((thread) => threadKeyOf(thread) === routeThreadKey);
    if (routeThread !== undefined) visible.push(routeThread);
    return visible;
  }, [routeThreadKey, settledThreads, settledVisibleCount]);
  const hiddenSettledCount = settledThreads.length - visibleSettledThreads.length;
  const renderedSettledThreads = useMemo(() => {
    if (settledShelfExpanded) return visibleSettledThreads;
    const routeThread = visibleSettledThreads.find(
      (thread) => threadKeyOf(thread) === routeThreadKey,
    );
    return routeThread === undefined ? EMPTY_THREADS : [routeThread];
  }, [routeThreadKey, settledShelfExpanded, visibleSettledThreads]);
  const renderedSnoozedThreads = useMemo(() => {
    if (simple && railLayout ? settledShelfExpanded : snoozedShelfExpanded) return snoozedThreads;
    const routeThread = snoozedThreads.find((thread) => threadKeyOf(thread) === routeThreadKey);
    return routeThread === undefined ? EMPTY_THREADS : [routeThread];
  }, [
    railLayout,
    routeThreadKey,
    settledShelfExpanded,
    simple,
    snoozedShelfExpanded,
    snoozedThreads,
  ]);

  // ── Sidebar D: Uno's running chats, Projects, Recents ───────────────
  const sidebarD = !railLayout;
  const dHomeFolderPath = useHomeFolderPath(activeEnvironmentId ?? primaryEnvironmentId);
  const [foldedProjectKeys, setFoldedProjectKeys] = useLocalStorage<
    ReadonlyArray<string>,
    ReadonlyArray<string>
  >(SIDEBAR_D_FOLDED_PROJECTS_KEY, [], Schema.Array(Schema.String));
  const [unoFolded, setUnoFolded] = useLocalStorage(
    SIDEBAR_D_UNO_FOLDED_KEY,
    false,
    Schema.Boolean,
  );
  // Status sections in the order the person dragged them (Misha 02.11), this
  // device's choice like the folds; null — the default order.
  const [dStoredStatusOrder, setDStoredStatusOrder] = useLocalStorage<
    ReadonlyArray<string> | null,
    ReadonlyArray<string> | null
  >(SIDEBAR_D_STATUS_ORDER_KEY, null, Schema.NullOr(Schema.Array(Schema.String)));
  const dStatusOrder = useMemo(() => resolveStatusOrder(dStoredStatusOrder), [dStoredStatusOrder]);
  const moveDStatusSection = useCallback(
    (moved: string, onto: string) => {
      const next = moveStatusSection(dStatusOrder, moved, onto);
      // Dragged back to the default: nothing of the person's to keep or reset.
      setDStoredStatusOrder(next.join() === DEFAULT_STATUS_ORDER.join() ? null : [...next]);
    },
    [dStatusOrder, setDStoredStatusOrder],
  );
  // Grouping (0.0.138, Misha 16.10): Project / Status / Computer in the order
  // picked, none — one list, newest first. Never chose: by status (T65, 24.11).
  const dInboxSetting = useSettings((settings) => settings.sidebarInboxMode);
  const dStoredLevels = useSettings((settings) => settings.sidebarGroupLevels);
  const dLevelsChosen = useMemo(() => resolveGroupLevels(dStoredLevels), [dStoredLevels]);
  // Where grouping is picked: the title's menu (A) or only Settings (B).
  const dGroupInHeader = useDemoSwitch("sidebarViewSwitch") === "header";
  const { updateSettings: updateSidebarSettings } = useUpdateSettings();
  // Computers are only spoken of when the sidebar shows more than one.
  const dThisComputer: string | null = activeEnvironmentId ?? primaryEnvironmentId;
  const dKnownComputers = useSidebarDComputers();
  // Every connected computer, with projects here or not (Misha 01.11: "show them all").
  const dComputerIds = useMemo(
    () => [
      ...new Set([
        ...dKnownComputers.flatMap((computer) =>
          computer.environmentId === null ? [] : [computer.environmentId as EnvironmentId],
        ),
        ...projects
          .filter((project) => !isAssistantProjectId(project.id))
          .map((project) => project.environmentId),
      ]),
    ],
    [dKnownComputers, projects],
  );
  // Group by computer: every computer, the ones asleep too.
  const dComputers = useMemo(() => {
    const missing = dComputerIds.filter(
      (environmentId) =>
        !dKnownComputers.some((computer) => computer.environmentId === environmentId),
    );
    return [
      ...dKnownComputers,
      ...missing.map((environmentId) => ({
        environmentId,
        key: environmentId,
        label: resolveEnvironmentLabel(environmentId) ?? "Computer",
        status: "online" as const,
      })),
    ];
  }, [dComputerIds, dKnownComputers, resolveEnvironmentLabel]);
  const dMultiComputer = machineScope.kind === "all-environments" && dComputers.length > 1;
  // Only the view menu asks the other computers for their home folders.
  const dHomePaths = useHomeFolderPaths(sidebarViewMenu ? dComputerIds : NO_ENVIRONMENT_IDS);
  // A computer's home folder: its chats are the "Home folder" group, not a project.
  const dIsHomeProject = useCallback(
    (project: Project) => {
      const home =
        dHomePaths.get(project.environmentId) ??
        (project.environmentId === dThisComputer
          ? (dHomeFolderPath?.replace(/\/+$/, "") ?? null)
          : null);
      if (home !== null) {
        return project.cwd.replace(/\/+$/, "") === home || isNoProjectRoot(project.cwd, home);
      }
      // Computer not answering yet: the home folder's project carries its name.
      return project.name === HOME_FOLDER_TITLE || project.name === NO_PROJECT_TITLE;
    },
    [dHomeFolderPath, dHomePaths, dThisComputer],
  );
  // What a chat is listed under: its project (one per repository across
  // computers), or the Home folder for a chat outside any project folder.
  const dGroupOf = useCallback(
    (thread: SidebarThreadSummary): { key: string; name: string } => {
      const key = projectKeyOf(thread);
      const project = projectByKey.get(key);
      if (!project || isAssistantProjectId(project.id) || dIsHomeProject(project)) {
        return { key: HOME_FOLDER_GROUP_KEY, name: HOME_FOLDER_GROUP_NAME };
      }
      return {
        key: projectGroupKeyByKey.get(key) ?? key,
        name: projectDisplayNameByKey.get(key) ?? project.name,
      };
    },
    [dIsHomeProject, projectByKey, projectDisplayNameByKey, projectGroupKeyByKey],
  );
  const dRowPlace = useCallback(
    (thread: SidebarThreadSummary) => {
      const group = dGroupOf(thread);
      return { name: group.name, home: group.key === HOME_FOLDER_GROUP_KEY };
    },
    [dGroupOf],
  );
  // Every project the person added, by group, with the computers it lives on.
  const dProjectInfo = useMemo(() => {
    const map = new Map<
      string,
      { name: string; computers: ReadonlyArray<string>; members: ReadonlyArray<Project> }
    >();
    for (const group of projectGroups) {
      const members = group.memberProjects.filter((member) => !dIsHomeProject(member));
      if (members.length === 0) continue;
      map.set(group.projectKey, {
        name: group.displayName,
        computers: [...new Set(members.map((member) => member.environmentId))],
        members,
      });
    }
    return map;
  }, [dIsHomeProject, projectGroups]);
  const dGroups = useMemo(() => {
    const legacyHome = dHomeFolderPath?.replace(/\/+$/, "") ?? null;
    const activeKeys = new Set(activeThreads.map(threadKeyOf));
    // Uno's running chats may live in the assistant's own folder, which the
    // main list keeps out: they still show under Uno while they run.
    // With the assistants (28.10) they are in the list instead, "started by".
    const unoRunningElsewhere = threads.filter(
      (thread) =>
        !unoWorkV2 &&
        !dStartedByInList &&
        thread.archivedAt === null &&
        thread.id !== assistantChatId &&
        !activeKeys.has(threadKeyOf(thread)) &&
        !pinnedThreads.some((pinned) => threadKeyOf(pinned) === threadKeyOf(thread)) &&
        isFromAssistant(thread, assistantChatId) &&
        isRunningStatus(resolveSidebarThreadStatus(thread)),
    );
    return groupChatsForSidebarD({
      chats: [...activeThreads, ...unoRunningElsewhere],
      // 2.0: no Uno row to fold them under — a chat Uno started in a
      // project is one more thread there.
      isFromUno: (thread) =>
        !unoWorkV2 && !dStartedByInList && isFromAssistant(thread, assistantChatId),
      isRunning: (thread) => isRunningStatus(resolveSidebarThreadStatus(thread)),
      projectOf: sidebarViewMenu
        ? dGroupOf
        : (thread) => {
            // 0.0.137: this computer's home folder is Recents, not a project.
            const key = projectKeyOf(thread);
            const project = projectByKey.get(key);
            if (!project || isAssistantProjectId(project.id)) return null;
            if (legacyHome !== null && project.cwd.replace(/\/+$/, "") === legacyHome) return null;
            return { key, name: projectDisplayNameByKey.get(key) ?? project.name };
          },
      activityMs: (thread) =>
        resolveThreadActivityMs(thread) ?? toSortableTimestamp(thread.updatedAt ?? undefined) ?? 0,
      // Every project the person added keeps its row, live chats or not.
      allProjects: sidebarViewMenu
        ? [...dProjectInfo.entries()].map(([key, info]) => ({ key, name: info.name }))
        : projects
            .filter(
              (project) =>
                !isAssistantProjectId(project.id) &&
                !(legacyHome !== null && project.cwd.replace(/\/+$/, "") === legacyHome),
            )
            .map((project) => {
              const key = `${project.environmentId}:${project.id}`;
              return { key, name: projectDisplayNameByKey.get(key) ?? project.name };
            }),
    });
  }, [
    activeThreads,
    assistantChatId,
    dGroupOf,
    dStartedByInList,
    dHomeFolderPath,
    dProjectInfo,
    pinnedThreads,
    projectByKey,
    projectDisplayNameByKey,
    projects,
    sidebarViewMenu,
    threads,
    unoWorkV2,
  ]);
  // Flag off (0.0.137): Classic (projects always in the sidebar) or inbox
  // (chats by status), as the "Inbox sidebar" setting says.
  const dLegacyInbox = !sidebarViewMenu && dInboxSetting;
  // Uno's running chats name their computer only when they are not all on one
  // (critics 16.10: "UW" on every row under Uno said nothing).
  const dUnoComputerCount = useMemo(
    () => new Set(dGroups.unoRunning.map((thread) => thread.environmentId)).size,
    [dGroups.unoRunning],
  );
  const dUnoShowsComputer = useCallback(
    (thread: SidebarThreadSummary) =>
      dMultiComputer && dUnoComputerCount > 1 && thread.environmentId !== dThisComputer,
    [dMultiComputer, dThisComputer, dUnoComputerCount],
  );
  // The live chats outside Uno's row: what the views below lay out.
  const dLiveChats = useMemo(() => {
    const underUno = new Set(dGroups.unoRunning.map(threadKeyOf));
    return activeThreads.filter((thread) => !underUno.has(threadKeyOf(thread)));
  }, [activeThreads, dGroups.unoRunning]);
  // How many computers the live chats are on: one — no row names it (25.11).
  const dLiveComputerCount = useMemo(
    () => new Set(dLiveChats.map((thread) => thread.environmentId)).size,
    [dLiveChats],
  );
  // Flag off, inbox: the same live chats by status (0.0.137).
  const dHideWorkingChats = useSettings((settings) => settings.sidebarHideWorkingChats);
  const dStatusViewChats = useCallback(
    (chats: ReadonlyArray<SidebarThreadSummary>) =>
      dHideWorkingChats
        ? withoutWorkingChats({
            chats,
            markOf: (thread) =>
              dRowMark(resolveSidebarThreadStatus(thread), yourTurnKind(thread, now)),
            isOpen: (thread) => threadKeyOf(thread) === routeThreadKey,
          })
        : chats,
    [dHideWorkingChats, now, routeThreadKey],
  );
  const dLegacyStatusSections = useMemo(() => {
    if (!dLegacyInbox) return [];
    return groupChatsByStatusForSidebarD({
      chats: dStatusViewChats(dLiveChats),
      markOf: (thread) => dRowMark(resolveSidebarThreadStatus(thread), yourTurnKind(thread, now)),
      order: dStatusOrder,
    });
  }, [dLegacyInbox, dLiveChats, dStatusOrder, dStatusViewChats, now]);
  // Filters (a choice of this device): some projects, some computers; null — all.
  const [dStoredProjectPicks, setDProjectPicks] = useLocalStorage<
    ReadonlyArray<string> | null,
    ReadonlyArray<string> | null
  >(SIDEBAR_D_PROJECT_FILTER_KEY, null, Schema.NullOr(Schema.Array(Schema.String)));
  const [dStoredComputerPicks, setDComputerPicks] = useLocalStorage<
    ReadonlyArray<string> | null,
    ReadonlyArray<string> | null
  >(SIDEBAR_D_COMPUTER_FILTER_KEY, null, Schema.NullOr(Schema.Array(Schema.String)));
  // The list holds the person's chats alone while the agents' ones are all
  // behind "Agents' chats" (0.0.204: Only mine became that button): the
  // title says "My chats" then.
  const dListIsMine =
    sidebarViewMenu && !dAgentsShelfOff && !dInlineAgentThreadsChoice && !dInlineSubagentsChoice;
  const dHasHomeChats = useMemo(
    () => dLiveChats.some((thread) => dGroupOf(thread).key === HOME_FOLDER_GROUP_KEY),
    [dGroupOf, dLiveChats],
  );
  const dProjectKeys = useMemo(
    () => [...dProjectInfo.keys(), ...(dHasHomeChats ? [HOME_FOLDER_GROUP_KEY] : [])],
    [dHasHomeChats, dProjectInfo],
  );
  const dProjectPicks = useMemo(
    () => livePicks(dStoredProjectPicks, dProjectKeys),
    [dProjectKeys, dStoredProjectPicks],
  );
  // Spaces on (Misha 28.10): the sidebar shows the space's computer only, never a mix.
  const dSpace = useSpaceScope();
  const dComputerPicks = useMemo(
    () =>
      dSpace !== null
        ? [dSpace]
        : dMultiComputer
          ? livePicks(dStoredComputerPicks, dComputerIds)
          : null,
    [dComputerIds, dMultiComputer, dSpace, dStoredComputerPicks],
  );
  const dComputersInView = dComputerPicks ?? dComputers;
  // What the funnel offers: the projects on the computers in view.
  const dFilterProjectKeys = useMemo(
    () =>
      dProjectKeys.filter(
        (key) =>
          key === HOME_FOLDER_GROUP_KEY ||
          dProjectInfo.get(key)?.computers.some((computer) => passes(dComputerPicks, computer)),
      ),
    [dComputerPicks, dProjectInfo, dProjectKeys],
  );
  // Computer drops out of the grouping while one computer is in view.
  const dLevels = useMemo(
    () => effectiveLevels(dLevelsChosen, dMultiComputer ? dComputersInView.length : 1),
    [dComputersInView.length, dLevelsChosen, dMultiComputer],
  );
  // The old sidebar's project and computer settings (QA 14.12), same defaults.
  const dProjectSortOrder = useSettings((settings) => settings.sidebarProjectSortOrder);
  const dComputerSortOrder = useSettings((settings) => settings.sidebarMachineSortOrder);
  const dComputerFirstSeen = useSettings((settings) => settings.sidebarMachineOrder);
  const dComputerActivity = useMemo(() => {
    const latest = new Map<string, string>();
    for (const thread of threads) {
      if (thread.archivedAt !== null) continue;
      const at = thread.updatedAt ?? thread.latestUserMessageAt ?? thread.createdAt ?? null;
      const before = latest.get(thread.environmentId);
      if (at !== null && (before === undefined || at > before))
        latest.set(thread.environmentId, at);
    }
    return latest;
  }, [threads]);
  const dOrderedComputers = useMemo(
    () =>
      sortDComputers({
        computers: dComputers,
        thisComputer: dThisComputer,
        sortOrder: dComputerSortOrder,
        manualOrder: dComputerFirstSeen,
        lastActivityAt: (key) => dComputerActivity.get(key) ?? null,
      }),
    [dComputerActivity, dComputerFirstSeen, dComputerSortOrder, dComputers, dThisComputer],
  );
  // The project rows' order: newest reply / newest chat / the person's own.
  const dProjectOrder = useMemo(() => {
    const projectsInOrder = [...dProjectInfo.entries()].map(([key, info]) => ({
      key,
      name: info.name,
      createdAt: info.members[0]?.createdAt,
      updatedAt: info.members[0]?.updatedAt,
    }));
    return orderDProjectKeys({
      projects: [...projectsInOrder, { key: HOME_FOLDER_GROUP_KEY, name: HOME_FOLDER_GROUP_NAME }],
      chats: threads
        .filter((thread) => thread.archivedAt === null)
        .map((thread) => ({ ...thread, projectKey: dGroupOf(thread).key })),
      sortOrder: dProjectSortOrder,
    });
  }, [dGroupOf, dProjectInfo, dProjectSortOrder, threads]);
  const dProjectName = useCallback(
    (key: string) => dProjectDisplayName(key, dProjectInfo.get(key)?.name),
    [dProjectInfo],
  );
  const dPickedProjectNames = useMemo(
    () => dProjectPicks?.map(dProjectName) ?? null,
    [dProjectName, dProjectPicks],
  );
  const dPickedComputerNames = useMemo(
    () =>
      dComputerPicks?.map(
        (id) => dComputers.find((computer) => computer.environmentId === id)?.label ?? id,
      ) ?? null,
    [dComputerPicks, dComputers],
  );
  // The live chats the filters let through (the chip under the title says so).
  // The agents' chats are behind their button already (toAgentsShelf above).
  const dShownChats = useMemo(
    () =>
      dLiveChats.filter((thread) =>
        chatPassesFilters({
          projectPicks: dProjectPicks,
          computerPicks: dComputerPicks,
          projectKey: dGroupOf(thread).key,
          computer: thread.environmentId,
          isOpen: threadKeyOf(thread) === routeThreadKey,
          inSpace: dSpace !== null,
        }),
      ),
    [dComputerPicks, dGroupOf, dLiveChats, dProjectPicks, dSpace, routeThreadKey],
  );
  // A filter change must not leave hidden rows in the selection (as with the scope).
  const dProjectPicksKey = dProjectPicks?.join("\n") ?? null;
  useEffect(() => {
    clearSelection();
  }, [clearSelection, dProjectPicksKey]);
  // ⌘K, a link or history can open a chat the filters would hide: the list
  // keeps it (chatPassesFilters), wherever it landed, and scrolls to it.
  const dOpenChatOutsideFilters = dLiveChats.some(
    (thread) =>
      threadKeyOf(thread) === routeThreadKey &&
      !(
        passes(dProjectPicks, dGroupOf(thread).key) && passes(dComputerPicks, thread.environmentId)
      ),
  );
  useEffect(() => {
    if (!dOpenChatOutsideFilters) return;
    document
      .querySelector('[data-testid="sidebar-d-chats"] [data-open-chat]')
      ?.scrollIntoView({ block: "nearest" });
  }, [dOpenChatOutsideFilters, routeThreadKey]);
  // The groups, in the order picked; null — one list, newest first.
  const dTree = useMemo(
    () =>
      // Flag off: the 0.0.137 lists below lay the chats out, not the tree.
      !sidebarViewMenu
        ? null
        : groupSidebarChats({
            chats: dLevels.includes("status") ? dStatusViewChats(dShownChats) : dShownChats,
            levels: dLevels,
            keyOf: {
              computer: (thread) => thread.environmentId,
              project: (thread) => dGroupOf(thread).key,
              status: (thread) =>
                statusSectionOf(
                  dRowMark(resolveSidebarThreadStatus(thread), yourTurnKind(thread, now)),
                ),
            },
            orderOf: {
              computer: dOrderedComputers.map((computer) => computer.key),
              project: dProjectOrder,
              status: dStatusOrder,
            },
            seedOf: {
              // Every computer keeps its header, the ones asleep too (grey) —
              // with a project filter, only the ones that project lives on.
              computer: () =>
                dOrderedComputers
                  .filter((computer) =>
                    computer.environmentId === null
                      ? dComputerPicks === null && dProjectPicks === null
                      : passes(dComputerPicks, computer.environmentId) &&
                        (dProjectPicks === null ||
                          dProjectPicks.some((key) =>
                            dProjectInfo.get(key)?.computers.includes(computer.environmentId!),
                          )),
                  )
                  .map((computer) => computer.key),
              // Every project the person added keeps its row, live chats or not.
              project: (trail) =>
                [...dProjectInfo.entries()]
                  .filter(
                    ([key, info]) =>
                      passes(dProjectPicks, key) &&
                      (trail.computer === undefined
                        ? info.computers.some((computer) => passes(dComputerPicks, computer))
                        : info.computers.includes(trail.computer)),
                  )
                  .map(([key]) => key),
            },
          }),
    [
      dComputerPicks,
      dGroupOf,
      dLevels,
      dOrderedComputers,
      dProjectInfo,
      dProjectOrder,
      dProjectPicks,
      dShownChats,
      dStatusOrder,
      dStatusViewChats,
      now,
      sidebarViewMenu,
    ],
  );
  // What a project row of the tree says and where its "+" starts a chat.
  const dProjectBlock = useCallback(
    (key: string, chats: ReadonlyArray<SidebarThreadSummary>, computer: string | null) => {
      const isHome = key === HOME_FOLDER_GROUP_KEY;
      const info = dProjectInfo.get(key);
      const here = computer ?? dThisComputer;
      const computers = isHome
        ? [...new Set(chats.map((thread) => thread.environmentId as string))]
        : computer !== null
          ? [computer]
          : (info?.computers ?? []).filter((id) => passes(dComputerPicks, id));
      const members = (info?.members ?? []).filter(
        (member) => computer === null || member.environmentId === computer,
      );
      const newChatProject = isHome
        ? (projects.find((project) => project.environmentId === here && dIsHomeProject(project)) ??
          null)
        : (members.find((member) => member.environmentId === here) ?? members[0] ?? null);
      return { name: dProjectName(key), isHome, computers, newChatProject, members };
    },
    [dComputerPicks, dIsHomeProject, dProjectInfo, dProjectName, dThisComputer, projects],
  );
  // The mock's "Show" buttons put the list into a state (demo only).
  useEffect(() => {
    if (!DEMO) return;
    demoHooks.sidebarD = {
      setLevels: (levels: ReadonlyArray<SidebarGroupLevel>) =>
        void updateSidebarSettings({ sidebarGroupLevels: [...levels] }),
      setProjectPicks: setDProjectPicks,
      setComputerPicks: setDComputerPicks,
      projectKeyByName: (name: string) =>
        dProjectKeys.find((key) => dProjectName(key) === name) ?? null,
    };
  });
  const foldedProjectKeySet = useMemo(() => new Set(foldedProjectKeys), [foldedProjectKeys]);
  // Flag off (the 0.0.137 lists): a folded project opens while its chat is open.
  const isProjectFolded = useCallback(
    (project: { key: string; chats: ReadonlyArray<SidebarThreadSummary> }) =>
      foldedProjectKeySet.has(project.key) &&
      !project.chats.some((thread) => threadKeyOf(thread) === routeThreadKey),
    [foldedProjectKeySet, routeThreadKey],
  );
  const unoChildrenFolded =
    unoFolded && !dGroups.unoRunning.some((thread) => threadKeyOf(thread) === routeThreadKey);
  // The collapsed rail's chats panel: hides on a click into the page or Esc.
  const dRailShown = sidebarD && !sidebarOpen && !isMobile;
  const dPanelOpen = useSidebarDStore((state) => state.panelOpen);
  const dPanelRef = useRef<HTMLDivElement | null>(null);
  useSidebarDPanelDismiss({ active: dRailShown && dPanelOpen, panelRef: dPanelRef });
  const toggleProjectFolded = useCallback(
    (key: string) =>
      setFoldedProjectKeys((keys) =>
        keys.includes(key) ? keys.filter((entry) => entry !== key) : [...keys, key],
      ),
    [setFoldedProjectKeys],
  );

  // Each group shows its first few chats; the rest wait behind "Show N more"
  // (this window only — a fresh window starts short again).
  const [dExpandedGroupKeys, setDExpandedGroupKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const toggleDGroupExpanded = useCallback((key: string) => {
    setDExpandedGroupKeys((keys) => {
      const next = new Set(keys);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);
  // The groups that list chats (the last level), each cut to its first few.
  const dLeaves = useMemo(() => {
    const leaves: SidebarDGroupNode<SidebarThreadSummary>[] = [];
    const walk = (nodes: ReadonlyArray<SidebarDGroupNode<SidebarThreadSummary>>) => {
      for (const node of nodes) {
        if (node.children) walk(node.children);
        else leaves.push(node);
      }
    };
    if (dTree) walk(dTree);
    return leaves;
  }, [dTree]);
  const dPreviews = useMemo(() => {
    const preview = (key: string, chats: ReadonlyArray<SidebarThreadSummary>, limit?: number) =>
      previewDGroup({
        chats,
        expanded: dExpandedGroupKeys.has(key),
        // The open chat and one waiting on the person never hide.
        keepVisible: (thread) => threadKeyOf(thread) === routeThreadKey || threadNeedsUser(thread),
        ...(limit !== undefined ? { limit } : {}),
      });
    if (!sidebarViewMenu) {
      // Flag off: the 0.0.137 groups — projects, Recents, or status sections.
      return {
        leaves: new Map<string, DGroupPreview<SidebarThreadSummary>>(),
        list: null,
        legacy: {
          projects: new Map(
            dGroups.projects.map((project) => [
              project.key,
              preview(`project:${project.key}`, project.chats),
            ]),
          ),
          recents: preview("recents", dGroups.recents),
          status: new Map(
            dLegacyStatusSections.map((section) => [
              section.id,
              preview(`status:${section.id}`, section.chats),
            ]),
          ),
        },
      };
    }
    return {
      leaves: new Map(dLeaves.map((node) => [node.path, preview(node.path, node.chats)])),
      // One list is the whole list: a longer first page than a group's.
      list: dTree === null ? preview("list", dShownChats, SIDEBAR_D_LIST_PREVIEW_LIMIT) : null,
      legacy: null,
    };
  }, [
    dExpandedGroupKeys,
    dGroups,
    dLeaves,
    dLegacyStatusSections,
    dShownChats,
    dTree,
    routeThreadKey,
    sidebarViewMenu,
  ]);
  // Computers and projects fold; a status is a label. Folded is always
  // folded: only the open chat, when it is in the group, stays under its row
  // (null — the group is open).
  const dFoldedChats = useCallback(
    (node: SidebarDGroupNode<SidebarThreadSummary>) =>
      foldedGroupChats({
        chats: node.chats,
        folded: node.level !== "status" && foldedProjectKeySet.has(node.path),
        isOpen: (thread) => threadKeyOf(thread) === routeThreadKey,
      }),
    [foldedProjectKeySet, routeThreadKey],
  );
  const dVisibleChats = useMemo(() => {
    const legacy = dPreviews.legacy;
    if (legacy !== null) {
      return dLegacyInbox
        ? dLegacyStatusSections.flatMap(
            (section) => legacy.status.get(section.id)?.visible ?? section.chats,
          )
        : [
            ...dGroups.projects.flatMap((project) =>
              isProjectFolded(project)
                ? []
                : (legacy.projects.get(project.key)?.visible ?? project.chats),
            ),
            ...legacy.recents.visible,
          ];
    }
    if (dTree === null) return dPreviews.list?.visible ?? dShownChats;
    const walk = (
      nodes: ReadonlyArray<SidebarDGroupNode<SidebarThreadSummary>>,
    ): SidebarThreadSummary[] =>
      nodes.flatMap(
        (node) =>
          dFoldedChats(node) ??
          (node.children
            ? walk(node.children)
            : [...(dPreviews.leaves.get(node.path)?.visible ?? node.chats)]),
      );
    return walk(dTree);
  }, [
    dFoldedChats,
    dGroups.projects,
    dLegacyInbox,
    dLegacyStatusSections,
    dPreviews,
    dShownChats,
    dTree,
    isProjectFolded,
  ]);

  const orderedThreads = useMemo(
    () =>
      sidebarD
        ? [
            ...pinnedThreads,
            ...(unoChildrenFolded ? [] : dGroups.unoRunning),
            ...dVisibleChats,
            ...renderedSnoozedThreads,
            ...renderedSettledThreads,
          ]
        : [
            ...pinnedThreads,
            ...activeThreads,
            ...renderedSnoozedThreads,
            ...renderedSettledThreads,
          ],
    [
      activeThreads,
      dGroups,
      dVisibleChats,
      pinnedThreads,
      renderedSettledThreads,
      renderedSnoozedThreads,
      sidebarD,
      unoChildrenFolded,
    ],
  );
  const orderedThreadKeys = useMemo(() => orderedThreads.map(threadKeyOf), [orderedThreads]);
  const orderedThreadKeysRef = useRef(orderedThreadKeys);
  orderedThreadKeysRef.current = orderedThreadKeys;
  const threadByKeyRef = useRef(threadByKey);
  threadByKeyRef.current = threadByKey;
  const sectionByKey = useMemo(
    () =>
      new Map<string, SidebarSection>([
        ...pinnedThreads.map((thread) => [threadKeyOf(thread), "pinned"] as const),
        ...activeThreads.map((thread) => [threadKeyOf(thread), "active"] as const),
        ...snoozedThreads.map((thread) => [threadKeyOf(thread), "snoozed"] as const),
        ...settledThreads.map((thread) => [threadKeyOf(thread), "settled"] as const),
      ]),
    [activeThreads, pinnedThreads, settledThreads, snoozedThreads],
  );
  // Handlers read these through refs so rows keep stable callback props.
  const sectionByKeyRef = useRef(sectionByKey);
  sectionByKeyRef.current = sectionByKey;

  // Keep the chats near the top warm so opening one reuses a live subscription.
  const prewarmedThreadRefs = useMemo(
    () =>
      getSidebarThreadIdsToPrewarm(orderedThreadKeys).flatMap((threadKey) => {
        const ref = parseScopedThreadKey(threadKey);
        return ref ? [ref] : [];
      }),
    [orderedThreadKeys],
  );
  useEffect(() => {
    const releases = prewarmedThreadRefs.map((ref) =>
      retainThreadDetailSubscription(ref.environmentId, ref.threadId),
    );
    return () => {
      for (const release of releases) release();
    };
  }, [prewarmedThreadRefs]);

  // ── Navigation ────────────────────────────────────────────────────────
  const navigateToThread = useCallback(
    (threadRef: ScopedThreadRef) => {
      if (useThreadSelectionStore.getState().selectedThreadKeys.size > 0) clearSelection();
      setSelectionAnchor(scopedThreadKey(threadRef));
      if (isMobile) setOpenMobile(false);
      sidebarDPanel.closeNow();
      void router.navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(threadRef),
      });
    },
    [clearSelection, isMobile, router, setOpenMobile, setSelectionAnchor],
  );
  const handleThreadClick = useCallback(
    (event: ReactMouseEvent, threadRef: ScopedThreadRef) => {
      if (isSidebarNestedLinkClick(event.target)) return;
      const isModClick = isMacPlatform(navigator.platform) ? event.metaKey : event.ctrlKey;
      const threadKey = scopedThreadKey(threadRef);
      if (isModClick) {
        event.preventDefault();
        toggleThreadSelection(threadKey);
        return;
      }
      if (event.shiftKey) {
        event.preventDefault();
        rangeSelectTo(threadKey, orderedThreadKeysRef.current);
        return;
      }
      if (isTrailingDoubleClick(event.detail)) return;
      navigateToThread(threadRef);
    },
    [navigateToThread, rangeSelectTo, toggleThreadSelection],
  );
  useEffect(() => {
    const onMouseDown = (event: globalThis.MouseEvent) => {
      if (selectedThreadCount === 0) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (!shouldClearThreadSelectionOnMouseDown(target)) return;
      clearSelection();
    };
    window.addEventListener("mousedown", onMouseDown);
    return () => window.removeEventListener("mousedown", onMouseDown);
  }, [clearSelection, selectedThreadCount]);

  // ── Search ────────────────────────────────────────────────────────────
  const threadSearchInputRef = useRef<HTMLInputElement>(null);
  const [threadSearchQuery, setThreadSearchQuery] = useState("");
  const [activeSearchResultIndex, setActiveSearchResultIndex] = useState(0);
  const isSearchingThreads = threadSearchQuery.trim().length > 0;
  const threadSearchResults = useMemo(
    () =>
      searchSidebarThreads(
        [...pinnedThreads, ...activeThreads, ...snoozedThreads, ...settledThreads],
        threadSearchQuery,
      ),
    [activeThreads, pinnedThreads, settledThreads, snoozedThreads, threadSearchQuery],
  );
  const threadSearchResultOrderKey = threadSearchResults.map(threadKeyOf).join("\0");
  useEffect(() => {
    setActiveSearchResultIndex(0);
  }, [threadSearchResultOrderKey]);
  useEffect(() => {
    if (!isSearchingThreads) return;
    document
      .getElementById(`sidebar-thread-search-result-${activeSearchResultIndex}`)
      ?.scrollIntoView({ block: "nearest" });
  }, [activeSearchResultIndex, isSearchingThreads, threadSearchResultOrderKey]);
  const clearThreadSearch = useCallback(() => {
    setThreadSearchQuery("");
    setActiveSearchResultIndex(0);
  }, []);
  const selectThreadSearchResult = useCallback(
    (thread: SidebarThreadSummary) => {
      clearThreadSearch();
      navigateToThread(scopeThreadRef(thread.environmentId, thread.id));
    },
    [clearThreadSearch, navigateToThread],
  );
  const handleThreadSearchKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLInputElement>) => {
      // IME composition uses the same keys.
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape" && isSearchingThreads) {
        event.preventDefault();
        event.stopPropagation();
        clearThreadSearch();
        return;
      }
      if (threadSearchResults.length === 0) return;
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setActiveSearchResultIndex((index) => (index + 1) % threadSearchResults.length);
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        setActiveSearchResultIndex(
          (index) => (index - 1 + threadSearchResults.length) % threadSearchResults.length,
        );
      } else if (event.key === "Enter") {
        event.preventDefault();
        const result = threadSearchResults[activeSearchResultIndex];
        if (result) selectThreadSearchResult(result);
      }
    },
    [
      activeSearchResultIndex,
      clearThreadSearch,
      isSearchingThreads,
      selectThreadSearchResult,
      threadSearchResults,
    ],
  );

  // ── Thread actions ────────────────────────────────────────────────────
  const { archiveThread, archiveAgentTasks, deleteThread } = useThreadActions();
  const dispatch = useCallback(
    async (
      threadRef: ScopedThreadRef,
      command: Parameters<
        NonNullable<ReturnType<typeof readEnvironmentApi>>["orchestration"]["dispatchCommand"]
      >[0],
    ) => {
      const api = readEnvironmentApi(threadRef.environmentId);
      if (!api) throw new Error("The computer is not connected.");
      await api.orchestration.dispatchCommand(command);
    },
    [],
  );
  const [renamingThreadKey, setRenamingThreadKey] = useState<string | null>(null);
  const [renamingTitle, setRenamingTitle] = useState("");
  const startThreadRename = useCallback((threadRef: ScopedThreadRef, title: string) => {
    setRenamingThreadKey(scopedThreadKey(threadRef));
    setRenamingTitle(title);
  }, []);
  const cancelThreadRename = useCallback(() => setRenamingThreadKey(null), []);
  const commitThreadRename = useCallback(
    (threadRef: ScopedThreadRef, title: string, originalTitle: string) => {
      const trimmed = title.trim();
      setRenamingThreadKey(null);
      if (trimmed.length === 0) {
        toastManager.add({ type: "warning", title: "Chat title cannot be empty" });
        return;
      }
      if (trimmed === originalTitle) return;
      dispatch(threadRef, {
        type: "thread.meta.update",
        commandId: newCommandId(),
        threadId: threadRef.threadId,
        title: trimmed,
      }).catch((error) => showErrorToast("Failed to rename chat", error));
    },
    [dispatch, showErrorToast],
  );
  const setThreadPinned = useCallback(
    (threadRef: ScopedThreadRef, pinned: boolean) => {
      const before = snapshotThreadForUndo(threadRef);
      dispatch(threadRef, {
        type: "thread.meta.update",
        commandId: newCommandId(),
        threadId: threadRef.threadId,
        pinnedAt: pinned ? new Date().toISOString() : null,
      })
        // Unpinned · ⌘Z to undo (29.10); pinning by hand drops a stale Undo.
        .then(() =>
          pinned
            ? withdrawThreadUndo("unpin", threadRef)
            : offerThreadUndo("unpin", threadRef, before),
        )
        .catch((error) =>
          showErrorToast(pinned ? "Failed to pin chat" : "Failed to unpin chat", error),
        );
    },
    [dispatch, showErrorToast],
  );
  const attemptUnpin = useCallback(
    (threadRef: ScopedThreadRef) => setThreadPinned(threadRef, false),
    [setThreadPinned],
  );
  const attemptUnsnooze = useCallback(
    (threadRef: ScopedThreadRef) => {
      withdrawThreadUndo("snooze", threadRef);
      dispatch(threadRef, {
        type: "thread.unsnooze",
        commandId: newCommandId(),
        threadId: threadRef.threadId,
        reason: "user",
      }).catch((error) => showErrorToast("Failed to wake chat", error));
    },
    [dispatch, showErrorToast],
  );
  // Parking the chat you are looking at (settle or snooze) moves you forward
  // to the next remaining card, like upstream. Background parks stay put.
  const planForwardNavigation = useCallback(
    (threadKey: string, coParkingKeys?: ReadonlySet<string>): (() => void) | null => {
      if (routeThreadKeyRef.current !== threadKey) return null;
      const orderedKeys = orderedThreadKeysRef.current;
      const sections = sectionByKeyRef.current;
      const currentIndex = orderedKeys.indexOf(threadKey);
      if (currentIndex === -1) return null;
      const nextKey =
        [...orderedKeys.slice(currentIndex + 1), ...orderedKeys.slice(0, currentIndex)].find(
          (key) =>
            (sections.get(key) === "active" || sections.get(key) === "pinned") &&
            !coParkingKeys?.has(key),
        ) ?? null;
      const nextThread = nextKey ? threadByKeyRef.current.get(nextKey) : undefined;
      return nextThread
        ? () => navigateToThread(scopeThreadRef(nextThread.environmentId, nextThread.id))
        : null;
    },
    [navigateToThread],
  );
  const attemptSnooze = useCallback(
    (threadRef: ScopedThreadRef, snoozedUntil: string, coParkingKeys?: ReadonlySet<string>) => {
      const threadKey = scopedThreadKey(threadRef);
      const navigateAfter = planForwardNavigation(threadKey, coParkingKeys);
      const before = snapshotThreadForUndo(threadRef);
      dispatch(threadRef, {
        type: "thread.snooze",
        commandId: newCommandId(),
        threadId: threadRef.threadId,
        snoozedUntil,
      })
        .then(() => {
          if (routeThreadKeyRef.current === threadKey) navigateAfter?.();
          // Snooze hides the row: "Snoozed · ⌘Z to undo" at the bottom of
          // the sidebar is the confirmation and the escape hatch (29.10).
          offerThreadUndo("snooze", threadRef, before);
        })
        .catch((error) => showErrorToast("Failed to snooze chat", error));
    },
    [dispatch, planForwardNavigation, showErrorToast],
  );
  const settlingThreadKeysRef = useRef(new Set<string>());
  const attemptSettle = useCallback(
    (threadRef: ScopedThreadRef, coParkingKeys?: ReadonlySet<string>) => {
      const threadKey = scopedThreadKey(threadRef);
      // One settle per chat at a time: a double click must not toast a false error.
      if (settlingThreadKeysRef.current.has(threadKey)) return;
      settlingThreadKeysRef.current.add(threadKey);
      const navigateAfter = planForwardNavigation(threadKey, coParkingKeys);
      const before = snapshotThreadForUndo(threadRef);
      dispatch(threadRef, {
        type: "thread.settle",
        commandId: newCommandId(),
        threadId: threadRef.threadId,
      })
        .then(() => {
          if (routeThreadKeyRef.current === threadKey) navigateAfter?.();
          offerThreadUndo("settle", threadRef, before);
        })
        .catch((error) => showErrorToast("Failed to settle chat", error))
        .finally(() => settlingThreadKeysRef.current.delete(threadKey));
    },
    [dispatch, planForwardNavigation, showErrorToast],
  );
  const attemptUnsettle = useCallback(
    (threadRef: ScopedThreadRef) => {
      withdrawThreadUndo("settle", threadRef);
      dispatch(threadRef, {
        type: "thread.unsettle",
        commandId: newCommandId(),
        threadId: threadRef.threadId,
        reason: "user",
      }).catch((error) => showErrorToast("Failed to un-settle chat", error));
    },
    [dispatch, showErrorToast],
  );
  const openPrLink = useCallback((event: ReactMouseEvent<HTMLElement>, url: string) => {
    event.preventDefault();
    event.stopPropagation();
    const api = readLocalApi();
    if (!api) {
      toastManager.add({ type: "error", title: "Link opening is unavailable." });
      return;
    }
    void api.shell.openExternal(url).catch((error: unknown) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Unable to open pull request link",
          description: error instanceof Error ? error.message : "An error occurred.",
        }),
      );
    });
  }, []);

  const [snoozePickerTarget, setSnoozePickerTarget] = useState<ScopedThreadRef | null>(null);
  const [snoozePickerValue, setSnoozePickerValue] = useState("");
  const openSnoozePicker = useCallback((threadRef: ScopedThreadRef) => {
    const defaultWake = new Date(Date.now() + 2 * 60 * 60 * 1_000);
    defaultWake.setMinutes(0, 0, 0);
    setSnoozePickerValue(formatSnoozePickerValue(defaultWake));
    setSnoozePickerTarget(threadRef);
  }, []);
  const snoozePickerWake = useMemo(
    () => parseSnoozePickerValue(snoozePickerValue, new Date()),
    [snoozePickerValue],
  );
  const submitSnoozePicker = useCallback(() => {
    if (!snoozePickerTarget || snoozePickerWake === null) return;
    attemptSnooze(snoozePickerTarget, snoozePickerWake);
    setSnoozePickerTarget(null);
  }, [attemptSnooze, snoozePickerTarget, snoozePickerWake]);
  const [continueThreadTarget, setContinueThreadTarget] = useState<ScopedThreadRef | null>(null);
  const [moveProjectChat, setMoveProjectChat] = useState<ScopedThreadRef | null>(null);
  const [moveEmptyProject, setMoveEmptyProject] = useState<Project | null>(null);
  const [projectFolderTarget, setProjectFolderTarget] = useState<ScopedThreadRef | null>(null);
  const [projectRenameTarget, setProjectRenameTarget] = useState<ProjectRenameTarget | null>(null);
  // "On all my computers": each computer's daemon syncs its own projects.
  const [projectSettingsTarget, setProjectSettingsTarget] = useState<ProjectSettingsTarget | null>(
    null,
  );
  // The computer the person is on, even with no project on it: a shared one may be coming.
  const projectSyncHere = activeEnvironmentId ?? primaryEnvironmentId;
  const projectSyncEnvironments = useMemo(
    () => [
      ...projects.map((project) => project.environmentId),
      ...(projectSyncHere ? [projectSyncHere] : []),
    ],
    [projects, projectSyncHere],
  );
  const projectSync = useProjectSyncStatuses(projectSyncEnvironments);
  const projectSyncHereStatus = projectSync.statuses.find(
    (item) => item.environmentId === projectSyncHere,
  );
  // Here and not next to the list: it runs on every panel of the sidebar.
  const arrivingTeam = useSharedArrivals(
    projectSyncHereStatus?.environmentId ?? null,
    projectSyncHereStatus?.status?.elsewhere ?? NO_ELSEWHERE,
  );
  const refreshProjectSync = useRefreshProjectSync();
  const syncEntryOf = useCallback(
    (project: Project) => projectSync.entries.get(`${project.environmentId}:${project.id}`) ?? null,
    [projectSync.entries],
  );
  const openProjectSettings = useCallback(
    (project: Project) =>
      setProjectSettingsTarget({
        environmentId: project.environmentId,
        projectId: project.id,
        name: project.name,
        cwd: project.cwd,
      }),
    [],
  );
  const openProjectSettingsById = useCallback(
    (environmentId: EnvironmentId, projectId: ProjectId) => {
      const project = projects.find(
        (item) => item.environmentId === environmentId && item.id === projectId,
      );
      if (project) openProjectSettings(project);
    },
    [projects, openProjectSettings],
  );
  const toggleProjectSync = useCallback(
    async (project: Project) => {
      const api = readEnvironmentApi(project.environmentId);
      if (!api) return;
      const enabled = !(syncEntryOf(project)?.enabled ?? false);
      const current = syncEntryOf(project);
      if (enabled) {
        refreshProjectSync(project.environmentId, {
          projectId: project.id,
          enabled: true,
          name: current?.name ?? null,
          mode: current?.mode ?? null,
          state: "syncing",
          message: "",
          lastSyncedAt: current?.lastSyncedAt ?? null,
          conflict: null,
        });
      }
      try {
        const entry = await api.projectSync.setEnabled({ projectId: project.id, enabled });
        refreshProjectSync(project.environmentId, entry);
        if (enabled && (entry.keysWaiting ?? 0) > 0) {
          const waiting = entry.keysWaiting ?? 0;
          toastManager.add({
            type: "info",
            title: waiting === 1 ? "Its key stays on the computer" : `Its ${waiting} keys stay on the computer`,
            description: "Choose which of them go to your private Uno vault.",
            actionProps: {
              children: "Choose keys",
              onClick: () => openProjectSettings(project),
            },
          });
        }
        if (enabled && entry.state !== "synced" && entry.state !== "empty") {
          toastManager.add({
            type: entry.state === "conflict" ? "warning" : "error",
            title:
              entry.state === "conflict" ? "Synced with a conflict" : `${project.name} didn't sync`,
            description: entry.message,
          });
        }
      } catch (error) {
        refreshProjectSync(project.environmentId);
        toastManager.add({
          type: "error",
          title: enabled ? "Couldn't put it on all your computers" : "Couldn't turn it off",
          description: error instanceof Error ? error.message : String(error),
        });
      }
    },
    [openProjectSettings, refreshProjectSync, syncEntryOf],
  );

  const { copyToClipboard: copyPathToClipboard } = useCopyToClipboard<{ path: string }>({
    onCopy: ({ path }) =>
      toastManager.add({ type: "success", title: "Path copied", description: path }),
    onError: (error) => showErrorToast("Failed to copy path", error),
  });
  const { copyToClipboard: copyThreadIdToClipboard } = useCopyToClipboard<{ threadId: ThreadId }>({
    onCopy: ({ threadId }) =>
      toastManager.add({ type: "success", title: "Chat ID copied", description: threadId }),
    onError: (error) => showErrorToast("Failed to copy chat ID", error),
  });

  const handleMultiSelectContextMenu = useCallback(
    async (position: { x: number; y: number }) => {
      const api = readLocalApi();
      if (!api) return;
      // Only keys whose rows exist: selections can outlive their rows.
      const threadKeys = [...useThreadSelectionStore.getState().selectedThreadKeys].filter((key) =>
        threadByKeyRef.current.has(key),
      );
      if (threadKeys.length === 0) return;
      const count = threadKeys.length;
      const selectedThreads = threadKeys.flatMap((key) => {
        const thread = threadByKeyRef.current.get(key);
        return thread ? [thread] : [];
      });
      const canSettleSelection = selectedThreads.every((thread) =>
        readEnvironmentSupportsThreadSettlement(thread.environmentId),
      );
      const nowIso = new Date().toISOString();
      const canSnoozeSelection = selectedThreads.every(
        (thread) =>
          readEnvironmentSupportsThreadSnooze(thread.environmentId) &&
          canSnoozeThread(thread, nowIso),
      );
      const snoozePresets = resolveSnoozePresets(new Date());
      const clicked = await api.contextMenu.show(
        [
          ...(canSettleSelection ? [{ id: "settle", label: `Settle (${count})` }] : []),
          ...(canSnoozeSelection
            ? [
                {
                  id: "snooze",
                  label: `Snooze (${count})`,
                  children: snoozePresets.map((preset) => ({
                    id: `snooze:${preset.id}`,
                    label: preset.label,
                  })),
                },
              ]
            : []),
          ...(selectedThreads.some((thread) => isYourTurn(thread, nowIso))
            ? [{ id: "mark-read", label: `Mark as read (${count})` }]
            : []),
          { id: "mark-unread", label: `Mark unread (${count})` },
          { id: "delete", label: `Delete (${count})`, destructive: true },
        ],
        position,
      );
      const coParkingKeys = new Set(threadKeys);
      if (typeof clicked === "string" && clicked.startsWith("snooze:")) {
        const preset = snoozePresets.find((entry) => `snooze:${entry.id}` === clicked);
        if (preset) {
          clearSelection();
          for (const thread of selectedThreads) {
            attemptSnooze(
              scopeThreadRef(thread.environmentId, thread.id),
              preset.snoozedUntil,
              coParkingKeys,
            );
          }
        }
        return;
      }
      if (clicked === "settle") {
        clearSelection();
        for (const thread of selectedThreads) {
          if (thread.settledOverride === "settled") continue;
          attemptSettle(scopeThreadRef(thread.environmentId, thread.id), coParkingKeys);
        }
        return;
      }
      if (clicked === "mark-read") {
        for (const thread of selectedThreads) {
          if (!isYourTurn(thread, nowIso)) continue;
          setThreadReadAt(scopeThreadRef(thread.environmentId, thread.id), nowIso);
        }
        clearSelection();
        return;
      }
      if (clicked === "mark-unread") {
        for (const thread of selectedThreads) {
          setThreadReadAt(scopeThreadRef(thread.environmentId, thread.id), null);
          markThreadUnread(threadKeyOf(thread), thread.latestTurn?.completedAt);
        }
        clearSelection();
        return;
      }
      if (clicked !== "delete") return;
      if (confirmThreadDelete) {
        const confirmed = await api.dialogs.confirm(
          [
            `Delete ${count} chat${count === 1 ? "" : "s"}?`,
            "This permanently clears the conversation history of these chats.",
          ].join("\n"),
        );
        if (!confirmed) return;
      }
      const deletedThreadKeys = new Set(threadKeys);
      for (const thread of selectedThreads) {
        await deleteThread(scopeThreadRef(thread.environmentId, thread.id), { deletedThreadKeys });
      }
      removeFromSelection(threadKeys);
    },
    [
      attemptSettle,
      attemptSnooze,
      clearSelection,
      confirmThreadDelete,
      deleteThread,
      markThreadUnread,
      setThreadReadAt,
      removeFromSelection,
    ],
  );

  const handleThreadContextMenu = useCallback(
    (threadRef: ScopedThreadRef, position: { x: number; y: number }) => {
      void (async () => {
        const api = readLocalApi();
        if (!api) return;
        const threadKey = scopedThreadKey(threadRef);
        const selection = useThreadSelectionStore.getState().selectedThreadKeys;
        if (selection.size > 0 && selection.has(threadKey)) {
          await handleMultiSelectContextMenu(position);
          return;
        }
        if (selection.size > 0) clearSelection();
        const thread = threadByKeyRef.current.get(threadKey);
        if (!thread) return;
        const section = sectionByKeyRef.current.get(threadKey) ?? "active";
        const project = projectByKey.get(projectKeyOf(thread)) ?? null;
        const workspacePath = thread.worktreePath ?? project?.cwd ?? null;
        const isPinned = thread.pinnedAt != null;
        const nowDate = new Date();
        const supportsSettlement = readEnvironmentSupportsThreadSettlement(thread.environmentId);
        const supportsSnooze = readEnvironmentSupportsThreadSnooze(thread.environmentId);
        const supportsAgentsAccess = readEnvironmentSupportsAgentsCloseChat(thread.environmentId);
        const agentsClosed = thread.agentsClosedAt != null;
        // Who handles it (Misha 14.11): Join / Hand to agent.
        const handoff = readEnvironmentSupportsAgentThreads(thread.environmentId)
          ? handoffAction(thread, {
              ownChats: readEnvironmentSupportsChatHandoff(thread.environmentId),
            })
          : null;
        // "Hand to…" (T63): replaces Hand to agent / Join on daemons that have it.
        const handTo = readEnvironmentSupportsHandTo(thread.environmentId);
        const handed = thread.handler != null;
        const takeBack = handTo && (handed || handoff?.nextController === "human");
        const status = resolveSidebarThreadStatus(thread);
        const snoozePresets = resolveSnoozePresets(nowDate);
        const projectOffer = chatProjectOffer({
          worktreePath: thread.worktreePath,
          branch: thread.branch,
          projectRoot: project?.cwd ?? null,
          homeFolder: await resolveHomeFolder(thread.environmentId),
          isAssistantChat: thread.assistantRole === "chat",
        });
        const projectFilter =
          sidebarD && sidebarViewMenu
            ? chatProjectFilterAction({
                picked: dProjectPicks,
                project:
                  project === null || isAssistantProjectId(project.id) ? null : dGroupOf(thread),
                all: dFilterProjectKeys,
              })
            : null;
        const lifecycleItems: ContextMenuItem[] = [];
        if (supportsSettlement) {
          lifecycleItems.push(
            section === "settled"
              ? { id: "unsettle", label: devMode ? "Un-settle chat" : "Move back from Done" }
              : {
                  id: "settle",
                  label: devMode ? "Settle chat" : "Done",
                  disabled: status === "working" || status === "approval",
                },
          );
        }
        if (supportsSnooze) {
          lifecycleItems.push(
            section === "snoozed" && thread.snoozedUntil != null
              ? {
                  id: "unsnooze",
                  label: `Wake now (snoozed until ${snoozeWakeDescription(thread.snoozedUntil, nowDate)})`,
                }
              : {
                  id: "snooze",
                  label: "Snooze",
                  disabled: !canSnoozeThread(thread, nowDate.toISOString()),
                  children: [
                    ...snoozePresets.map((preset) => ({
                      id: `snooze:${preset.id}`,
                      label: preset.label,
                    })),
                    { id: "snooze:pick", label: "Pick time…" },
                  ],
                },
          );
        }
        const clicked = await api.contextMenu.show(
          threadContextMenuItems<ContextMenuItem>(
            [
              { id: "rename", label: "Rename chat" },
              ...(thread.assistantRole === "chat"
                ? []
                : [{ id: "regenerate-title", label: "Regenerate title" }]),
              ...(projectFilter ? [{ id: "filter-by-project", label: projectFilter.label }] : []),
              ...(projectOffer
                ? [
                    {
                      id: "turn-into-project",
                      label: "Turn into project",
                      disabled: status === "working",
                    },
                  ]
                : []),
              { id: "pin", label: isPinned ? "Unpin chat" : "Pin chat" },
              ...(handTo && thread.assistantRole !== "chat"
                ? [{ id: "hand-to", label: HAND_TO_COPY.action }]
                : []),
              ...(takeBack ? [{ id: "take-back", label: HAND_TO_COPY.takeBack }] : []),
              ...lifecycleItems,
              // Read: seen, nothing to add — the chat stops asking for "Ready".
              ...(isYourTurn(thread, nowDate.toISOString())
                ? [{ id: "mark-read", label: "Mark as read" }]
                : []),
              { id: "mark-unread", label: "Mark unread" },
              { id: "copy-path", label: "Copy Path" },
              { id: "copy-thread-id", label: "Copy chat ID" },
              // Desktop app only, like the chat header's button.
              ...(isElectron
                ? [{ id: "continue-on-machine", label: CONTINUE_ON_MACHINE_COPY.action }]
                : []),
              ...(handoff && !handTo
                ? [
                    {
                      id: "handoff",
                      label:
                        handoff.nextController === "human" ? "Join chat" : "Hand chat to agent",
                    },
                  ]
                : []),
              ...(supportsAgentsAccess
                ? [
                    {
                      id: "agents-access",
                      label: agentsClosed ? AGENTS_ACCESS_COPY.open : AGENTS_ACCESS_COPY.close,
                    },
                  ]
                : []),
              { id: "archive", label: "Archive" },
              { id: "delete", label: "Delete", destructive: true },
            ],
            devMode,
          ),
          position,
        );
        if (clicked === "snooze:pick") {
          openSnoozePicker(threadRef);
          return;
        }
        if (typeof clicked === "string" && clicked.startsWith("snooze:")) {
          const preset = snoozePresets.find((entry) => `snooze:${entry.id}` === clicked);
          if (preset) attemptSnooze(threadRef, preset.snoozedUntil);
          return;
        }
        switch (clicked) {
          case "rename":
            startThreadRename(threadRef, thread.title);
            return;
          case "regenerate-title":
            void regenerateThreadTitle(threadRef);
            return;
          case "filter-by-project":
            if (projectFilter) setDProjectPicks(projectFilter.picks);
            return;
          case "turn-into-project":
            if (projectOffer?.kind === "pick-folder") {
              setProjectFolderTarget(threadRef);
            } else if (projectOffer?.kind === "own-folder") {
              void turnChatIntoProjectWithNotice(threadRef, projectOffer.folder, thread.title);
            }
            return;
          case "pin":
            setThreadPinned(threadRef, !isPinned);
            return;
          case "settle":
            attemptSettle(threadRef);
            return;
          case "unsettle":
            attemptUnsettle(threadRef);
            return;
          case "unsnooze":
            attemptUnsnooze(threadRef);
            return;
          case "mark-read":
            setThreadReadAt(threadRef, new Date().toISOString());
            return;
          case "handoff":
            if (handoff) {
              void setThreadHandler({
                environmentId: thread.environmentId,
                threadId: thread.id,
                controller: handoff.nextController,
              });
            }
            return;
          case "hand-to":
            useHandToStore.getState().open({
              environmentId: thread.environmentId,
              threadId: thread.id,
              title: thread.title,
            });
            return;
          case "take-back":
            if (handed) {
              void setThreadHandedTo({
                environmentId: thread.environmentId,
                threadId: thread.id,
                handler: null,
              });
            } else {
              void setThreadHandler({
                environmentId: thread.environmentId,
                threadId: thread.id,
                controller: "human",
              });
            }
            return;
          case "mark-unread":
            setThreadReadAt(threadRef, null);
            markThreadUnread(threadKey, thread.latestTurn?.completedAt);
            return;
          case "copy-path":
            if (!workspacePath) {
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: "Path unavailable",
                  description: "This chat does not have a project folder to copy.",
                }),
              );
              return;
            }
            copyPathToClipboard(workspacePath, { path: workspacePath });
            return;
          case "copy-thread-id":
            copyThreadIdToClipboard(thread.id, { threadId: thread.id });
            return;
          case "continue-on-machine":
            setContinueThreadTarget(threadRef);
            return;
          case "agents-access":
            await setThreadAgentsClosed({
              environmentId: thread.environmentId,
              threadId: thread.id,
              closed: !agentsClosed,
            });
            return;
          case "archive": {
            // Its agent tasks go with it; asked first while some still work.
            const tasks = agentTaskDescendants(
              thread.id,
              selectSidebarThreadsForEnvironment(useStore.getState(), thread.environmentId),
            );
            const tasksPrompt = archiveWithTasksPrompt(thread.title, tasks);
            if (tasksPrompt !== null || confirmThreadArchive) {
              const confirmed = await api.dialogs.confirm(
                tasksPrompt ?? `Archive chat "${thread.title}"?`,
              );
              if (!confirmed) return;
            }
            try {
              // A running chat refuses to archive: then its tasks stay too.
              const parentRunning =
                thread.session?.status === "running" && thread.session.activeTurnId != null;
              if (!parentRunning && tasks.length > 0) {
                await archiveAgentTasks(thread.environmentId, tasks);
              }
              await archiveThread(threadRef);
            } catch (error) {
              showErrorToast("Failed to archive chat", error);
            }
            return;
          }
          case "delete": {
            if (confirmThreadDelete) {
              const confirmed = await api.dialogs.confirm(
                [
                  `Delete chat "${thread.title}"?`,
                  "This permanently clears the conversation history of this chat.",
                ].join("\n"),
              );
              if (!confirmed) return;
            }
            await deleteThread(threadRef);
            return;
          }
          default:
            return;
        }
      })();
    },
    [
      archiveAgentTasks,
      archiveThread,
      attemptSettle,
      attemptSnooze,
      attemptUnsettle,
      attemptUnsnooze,
      clearSelection,
      confirmThreadArchive,
      confirmThreadDelete,
      copyPathToClipboard,
      copyThreadIdToClipboard,
      dFilterProjectKeys,
      dGroupOf,
      dProjectPicks,
      deleteThread,
      devMode,
      handleMultiSelectContextMenu,
      markThreadUnread,
      setDProjectPicks,
      setThreadReadAt,
      openSnoozePicker,
      projectByKey,
      setThreadPinned,
      showErrorToast,
      sidebarD,
      sidebarViewMenu,
      startThreadRename,
    ],
  );

  // ── Keyboard: jump (mod+1..9) and previous/next traversal ─────────────
  const modelPickerOpen = useModelPickerOpen();
  const platform = navigator.platform;
  const routeTerminalOpen = useTerminalStateStore((state) =>
    routeThreadRef
      ? selectThreadTerminalState(state.terminalStateByThreadKey, routeThreadRef).terminalOpen
      : false,
  );
  // The person's own chat.new binding (⌘N / ⌘⇧O by default) for the New chat
  // tooltip, resolved like the Panel button's.
  const newChatShortcutLabel = useMemo(
    () =>
      shortcutLabelForCommand(keybindings, "chat.new", {
        platform,
        context: { terminalFocus: false, terminalOpen: false },
      }),
    [keybindings, platform],
  );
  const jumpLabelByKey = useMemo(() => {
    const mapping = new Map<string, string>();
    for (const [index, threadKey] of orderedThreadKeys.entries()) {
      const jumpCommand = threadJumpCommandForIndex(index);
      if (!jumpCommand) break;
      const label = shortcutLabelForCommand(keybindings, jumpCommand, {
        platform,
        context: { terminalFocus: false, terminalOpen: routeTerminalOpen },
      });
      if (label) mapping.set(threadKey, label);
    }
    return mapping;
  }, [keybindings, orderedThreadKeys, platform, routeTerminalOpen]);
  const { showThreadJumpHints, updateThreadJumpHintsVisibility } = useThreadJumpHintVisibility();
  const shortcutModifiers = useShortcutModifierState();
  const shouldShowJumpHintsNow = shouldShowThreadJumpHintsForModifiers(
    shortcutModifiers,
    keybindings,
    {
      platform,
      context: { terminalFocus: false, terminalOpen: routeTerminalOpen, modelPickerOpen },
    },
  );
  useEffect(() => {
    updateThreadJumpHintsVisibility(shouldShowJumpHintsNow);
  }, [shouldShowJumpHintsNow, updateThreadJumpHintsVisibility]);
  useEffect(() => {
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat) return;
      const command = resolveShortcutCommand(event, keybindings, {
        platform,
        context: {
          terminalFocus: isTerminalFocused(),
          terminalOpen: routeTerminalOpen,
          modelPickerOpen,
        },
      });
      const navigateToThreadKey = (targetThreadKey: string | null) => {
        if (!targetThreadKey) return;
        const targetThread = threadByKeyRef.current.get(targetThreadKey);
        if (!targetThread) return;
        event.preventDefault();
        event.stopPropagation();
        navigateToThread(scopeThreadRef(targetThread.environmentId, targetThread.id));
      };
      const traversalDirection = threadTraversalDirectionFromCommand(command);
      if (traversalDirection !== null) {
        navigateToThreadKey(
          resolveAdjacentThreadId({
            threadIds: orderedThreadKeys,
            currentThreadId: routeThreadKey,
            direction: traversalDirection,
          }),
        );
        return;
      }
      const jumpIndex = threadJumpIndexFromCommand(command ?? "");
      if (jumpIndex === null) return;
      navigateToThreadKey(orderedThreadKeys[jumpIndex] ?? null);
    };
    window.addEventListener("keydown", onWindowKeyDown);
    return () => window.removeEventListener("keydown", onWindowKeyDown);
  }, [
    keybindings,
    modelPickerOpen,
    navigateToThread,
    orderedThreadKeys,
    platform,
    routeTerminalOpen,
    routeThreadKey,
  ]);

  // ── New chat / new project ────────────────────────────────────────────
  const newThreadContext = useHandleNewThread();
  const openAddProject = useCommandPaletteStore((store) => store.openAddProject);
  const openNewThreadIn = useCommandPaletteStore((store) => store.openNewThreadIn);
  const folderChats = useFolderChats(newThreadContext.activeEnvironmentId);
  const handleNewThreadClick = useCallback(
    (event?: ReactMouseEvent) => {
      if (isMobile) setOpenMobile(false);
      // Scoped to a project: the new chat belongs there.
      const scopedMember = scopedProjectGroup?.memberProjects[0];
      if (scopedMember) {
        const projectRef = scopeProjectRef(scopedMember.environmentId, scopedMember.id);
        void newThreadContext.handleNewThread(projectRef, { envMode: newChatEnvMode(projectRef) });
        return;
      }
      const startInCurrentProject = () =>
        startNewThreadFromContext({
          activeDraftThread: newThreadContext.activeDraftThread,
          activeThread: newThreadContext.activeThread ?? undefined,
          defaultProjectRef: newThreadContext.defaultProjectRef,
          defaultThreadEnvMode: newChatEnvMode,
          handleNewThread: newThreadContext.handleNewThread,
          activeEnvironmentId: newThreadContext.activeEnvironmentId,
          createStarterProject: newThreadContext.createStarterProject,
          onMissingProject: openAddProject,
        });
      // Shift: a new chat in the project of the chat that's open.
      if (event?.shiftKey) {
        void startInCurrentProject();
        return;
      }
      // New chat starts right away in the home folder; the folder chip on the
      // chat picks another folder.
      void folderChats.chatInHomeFolder().then((started) => {
        if (started) return;
        // Home folder unreachable: the pre-0.0.82 behaviour.
        if (shouldCreateNewThreadInCurrentProject(false, projectGroups.length)) {
          void startInCurrentProject();
        } else {
          openNewThreadIn();
        }
      });
    },
    [
      folderChats,
      isMobile,
      newThreadContext,
      openAddProject,
      openNewThreadIn,
      projectGroups.length,
      scopedProjectGroup,
      setOpenMobile,
    ],
  );
  // "New chat" on the rail: this sidebar knows which project it goes to.
  const newChatRequest = useNavStore((state) => state.newChatRequest);
  const handledNewChatRequest = useRef(newChatRequest);
  useEffect(() => {
    if (newChatRequest === handledNewChatRequest.current) return;
    handledNewChatRequest.current = newChatRequest;
    handleNewThreadClick();
  }, [handleNewThreadClick, newChatRequest]);
  // "New ▾ → New chat in a project": every project on this computer, the
  // ones chatted in last first (a project's own updatedAt barely moves, so it
  // alone buried the project the person works in all day).
  const homeFolderPath = useHomeFolderPath(newThreadContext.activeEnvironmentId);
  const lastChatMsByProjectKey = useMemo(() => {
    const map = new Map<string, number>();
    for (const thread of threads) {
      if (thread.archivedAt !== null) continue;
      const activityMs =
        resolveThreadActivityMs(thread) ?? toSortableTimestamp(thread.updatedAt ?? undefined);
      if (activityMs === null) continue;
      const key = projectKeyOf(thread);
      if (activityMs > (map.get(key) ?? Number.NEGATIVE_INFINITY)) map.set(key, activityMs);
    }
    return map;
  }, [threads]);
  const newMenuProjects = useMemo(() => {
    const home = homeFolderPath?.replace(/\/+$/, "") ?? null;
    const lastUsedMs = (project: (typeof projects)[number]) =>
      Math.max(
        lastChatMsByProjectKey.get(`${project.environmentId}:${project.id}`) ??
          Number.NEGATIVE_INFINITY,
        toSortableTimestamp(project.updatedAt ?? undefined) ?? Number.NEGATIVE_INFINITY,
      );
    return projects
      .filter(
        (project) =>
          !isAssistantProjectId(project.id) &&
          project.environmentId === newThreadContext.activeEnvironmentId &&
          project.cwd.replace(/\/+$/, "") !== home,
      )
      .toSorted((a, b) => lastUsedMs(b) - lastUsedMs(a))
      .map((project) => ({
        key: `${project.environmentId}:${project.id}`,
        name: projectDisplayNameByKey.get(`${project.environmentId}:${project.id}`) ?? project.name,
        onSelect: () => {
          if (isMobile) setOpenMobile(false);
          void newThreadContext.handleNewThread(
            scopeProjectRef(project.environmentId, project.id),
            { envMode: newChatEnvMode(scopeProjectRef(project.environmentId, project.id)) },
          );
        },
      }));
  }, [
    homeFolderPath,
    isMobile,
    lastChatMsByProjectKey,
    newThreadContext,
    projectDisplayNameByKey,
    projects,
    setOpenMobile,
  ]);

  if (isOnSettings) {
    return (
      <MachineIdentityProvider identities={machineIdentities}>
        {unoWorkV2 ? (
          <SidebarDHeader isElectron={isElectron} hideNetwork inbox />
        ) : (
          <SidebarChromeHeader isElectron={isElectron} />
        )}
        <SettingsSidebarNav pathname={pathname} />
      </MachineIdentityProvider>
    );
  }

  // The age at the end of a D row is the time the list is sorted by, so the
  // ages only grow reading down (30.10: instead of Today / Yesterday groups).
  const dTimeOf = (thread: SidebarThreadSummary) =>
    getThreadSortTimestamp(thread, sidebarThreadSortOrder);
  const renderRow = (
    thread: SidebarThreadSummary,
    section: SidebarSection,
    options?: {
      readonly d?: boolean;
      readonly nested?: boolean;
      readonly underUno?: boolean;
      /** Sidebar D: the computer's mark (see chatRowShowsComputer). */
      readonly showMachine?: boolean;
      /** Sidebar D: the project's icon before the title (see placeShown). */
      readonly place?: { readonly name: string; readonly home: boolean } | null;
    },
  ) => {
    const threadKey = threadKeyOf(thread);
    // Pinned chats are compact rows in the Pinned group.
    // Sidebar D: every live chat is one line, a pinned one too.
    const variant = options?.d ? "d" : section === "active" ? "card" : "slim";
    const projectKey = projectKeyOf(thread);
    const handed = handedUnder.get(threadKey);
    const row = (
      <SidebarThreadRow
        key={`${threadKey}:${variant}`}
        thread={thread}
        variant={variant}
        nested={options?.nested ?? false}
        {...(options?.showMachine !== undefined
          ? { showMachine: options.showMachine }
          : options?.underUno && sidebarViewMenu
            ? { showMachine: dUnoShowsComputer(thread) }
            : {})}
        {...(options?.place
          ? { placeName: options.place.name, placeHome: options.place.home }
          : {})}
        {...(options?.d ? { activityAtMs: dTimeOf(thread) } : {})}
        computerIcon={sidebarViewMenu}
        fromUno={
          options?.d === true && !options.underUno
            ? isFromAssistant(thread, assistantChatId)
            : false
        }
        startedBy={
          options?.d === true && dStartedByInList
            ? (startedBy.byKey.get(startedByKey(thread.environmentId, thread.id)) ?? null)
            : null
        }
        agentLed={
          options?.d === true &&
          threadOwnerWithStarter(
            thread,
            startedBy.byKey.has(startedByKey(thread.environmentId, thread.id)),
            Date.parse(now),
          ) === "agent"
        }
        section={section}
        isActive={routeThreadKey === threadKey}
        jumpLabel={showThreadJumpHints ? (jumpLabelByKey.get(threadKey) ?? null) : null}
        now={now}
        project={projectByKey.get(projectKey) ?? null}
        projectDisplayName={projectDisplayNameByKey.get(projectKey) ?? null}
        primaryEnvironmentId={primaryEnvironmentId}
        providerDriverByInstanceId={providerDriverByInstanceId}
        isRenaming={renamingThreadKey === threadKey}
        renamingTitle={renamingThreadKey === threadKey ? renamingTitle : ""}
        onThreadClick={handleThreadClick}
        onThreadActivate={navigateToThread}
        onStartRename={startThreadRename}
        onRenameTitleChange={setRenamingTitle}
        onCommitRename={commitThreadRename}
        onCancelRename={cancelThreadRename}
        onContextMenu={handleThreadContextMenu}
        onSettle={attemptSettle}
        onUnsettle={attemptUnsettle}
        onSnooze={attemptSnooze}
        onPickSnoozeTime={openSnoozePicker}
        onUnsnooze={attemptUnsnooze}
        onUnpin={attemptUnpin}
        onOpenPrLink={openPrLink}
        simple={simple}
      />
    );
    if (handed === undefined) return row;
    return (
      <Fragment key={`${threadKey}:${variant}`}>
        {row}
        <HandedChatLines
          chats={handed}
          nestedOf={(chat) => handedUnder.get(threadKeyOf(chat)) ?? []}
          isActive={(chat) => threadKeyOf(chat) === routeThreadKey}
          onOpen={navigateToThread}
          onContextMenu={handleThreadContextMenu}
        />
      </Fragment>
    );
  };
  // Pinned chats render in the Pinned group, not in the list below.
  const totalThreadCount = activeThreads.length + snoozedThreads.length + settledThreads.length;

  const projectScopePicker: ReactNode = (
    <Combobox
      items={projectScopeItems}
      filteredItems={filteredProjectScopeItems}
      autoHighlight
      itemToStringLabel={(item) => item.label}
      isItemEqualToValue={(a, b) => a.value === b.value}
      open={projectScopeMenuState.open}
      onOpenChange={(open) => dispatchProjectScopeMenu({ type: "open-changed", open })}
      value={selectedProjectScopeItem}
      onValueChange={(item) => {
        if (!item) return;
        setProjectScopeKey(item.value === ALL_SCOPE ? null : item.value);
      }}
    >
      <ComboboxTrigger
        render={
          <SidebarHeaderIconButton
            label={
              scopedProjectGroup
                ? `Filter chats by project: ${scopedProjectGroup.displayName}`
                : isHelperScope
                  ? "Filter chats by project: Uno conversations"
                  : "Filter chats by project"
            }
          />
        }
      >
        {scopedProjectGroup ? (
          // Wrapped so the button's svg color rule cannot override the favicon.
          <span className="flex shrink-0">
            <ProjectFavicon
              environmentId={scopedProjectGroup.environmentId}
              cwd={scopedProjectGroup.cwd}
              className="size-4"
            />
          </span>
        ) : isHelperScope ? (
          <BotIcon className="size-4 text-foreground" />
        ) : (
          <FolderIcon className="size-4" />
        )}
      </ComboboxTrigger>
      <ComboboxPopup
        align="start"
        // Anchored to the search field so the popup is at least as wide as it.
        anchor={headerSearchRef}
        className="max-w-[min(18rem,var(--available-width))] overflow-hidden"
      >
        <ComboboxSearchInput
          aria-label="Search projects"
          placeholder="Search projects..."
          value={projectScopeMenuState.query}
          onChange={(event) =>
            dispatchProjectScopeMenu({ type: "query-changed", query: event.target.value })
          }
        />
        <ComboboxEmpty>No matching projects.</ComboboxEmpty>
        <ComboboxList className="p-1" scrollAreaClassName="max-h-72">
          {(item: (typeof projectScopeItems)[number]) => {
            const group = projectGroupByScopeKey.get(item.value) ?? null;
            return (
              <ComboboxItem
                key={item.value}
                hideIndicator
                value={item}
                className="h-8 min-h-8 py-0 font-medium"
                contentClassName="flex min-w-0 items-center gap-2"
              >
                {group ? (
                  <ProjectFavicon
                    environmentId={group.environmentId}
                    cwd={group.cwd}
                    className="size-4 shrink-0"
                  />
                ) : item.value === HELPER_SCOPE ? (
                  <BotIcon className="size-4 shrink-0" />
                ) : (
                  <FolderIcon className="size-4 shrink-0" />
                )}
                <span className="min-w-0 flex-1 truncate text-sm">{item.label}</span>
                {group && group.environmentPresence !== "local-only" ? (
                  <span className="shrink-0 text-[10px] text-muted-foreground/70">
                    {group.remoteEnvironmentLabels.join(", ")}
                  </span>
                ) : null}
              </ComboboxItem>
            );
          }}
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>
  );

  const pinnedGroup = (
    <SidebarGroup
      className={cn(
        "shrink-0 overflow-y-auto px-[var(--sidebar-content-inset)] pt-1 pb-1",
        !railLayout && "max-h-[40%]",
      )}
    >
      <SidebarPinned
        hasPinnedChats={pinnedThreads.length > 0}
        pinnedChats={pinnedThreads.map((thread) => renderRow(thread, "pinned"))}
      />
    </SidebarGroup>
  );

  const sharedDialogs = (
    <>
      <ProjectRenameDialog
        target={projectRenameTarget}
        onClose={() => setProjectRenameTarget(null)}
      />
      <ProjectSettingsDialog
        target={projectSettingsTarget}
        onClose={() => setProjectSettingsTarget(null)}
      />
      <ProjectSyncWelcome
        statuses={projectSync.statuses}
        onOpenSettings={openProjectSettingsById}
      />
      <ChatInFolderDialog
        environmentId={projectFolderTarget?.environmentId ?? null}
        open={projectFolderTarget !== null}
        onOpenChange={(open) => {
          if (!open) setProjectFolderTarget(null);
        }}
        title="Turn this chat into a project"
        description="Pick the folder with this chat's work. The chat keeps its history and goes on working as before."
        actionLabel={(folderName) => `Make ${folderName} a project`}
        actionIcon={<FolderIcon />}
        errorFallback="Couldn't make the project."
        onStart={async (folder) => {
          if (!projectFolderTarget) return;
          const home = await resolveHomeFolder(projectFolderTarget.environmentId);
          if (isSameFolder(folder, home)) {
            throw new Error("Pick a folder inside your home folder.");
          }
          await turnChatIntoProject(projectFolderTarget, folder);
          setProjectFolderTarget(null);
          toastManager.add(
            stackedThreadToast({ type: "success", title: "The chat is a project now" }),
          );
        }}
      />
      <HandToDialog />
      <ContinueOnMachineDialog
        threadRef={continueThreadTarget}
        open={continueThreadTarget !== null}
        onOpenChange={(open) => {
          if (!open) setContinueThreadTarget(null);
        }}
      />
      <ContinueOnMachineDialog
        moveProject
        threadRef={moveProjectChat}
        open={moveProjectChat !== null}
        onOpenChange={(open) => {
          if (!open) setMoveProjectChat(null);
        }}
      />
      <MoveProjectToBoxDialog
        project={moveEmptyProject}
        open={moveEmptyProject !== null}
        onOpenChange={(open) => {
          if (!open) setMoveEmptyProject(null);
        }}
      />
      <Dialog
        open={snoozePickerTarget !== null}
        onOpenChange={(open) => {
          if (!open) setSnoozePickerTarget(null);
        }}
      >
        <DialogPopup className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Snooze until…</DialogTitle>
            <DialogDescription>
              The chat moves to Snoozed and comes back at this time, or sooner if the agent needs
              you.
            </DialogDescription>
          </DialogHeader>
          <DialogPanel className="space-y-2">
            <Input
              type="datetime-local"
              aria-label="Wake up time"
              value={snoozePickerValue}
              min={formatSnoozePickerValue(new Date())}
              onChange={(event) => setSnoozePickerValue(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  submitSnoozePicker();
                }
              }}
            />
            {snoozePickerValue !== "" && snoozePickerWake === null ? (
              <p className="text-xs text-destructive">Pick a time in the future.</p>
            ) : null}
          </DialogPanel>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSnoozePickerTarget(null)}>
              Cancel
            </Button>
            <Button disabled={snoozePickerWake === null} onClick={submitSnoozePicker}>
              Snooze
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );

  // ── Sidebar D (the standard layout) ──────────────────────────────────
  const handleAddProject = () => {
    if (isMobile) setOpenMobile(false);
    sidebarDPanel.closeNow();
    openNewProject();
  };
  // No project of the person's own yet (Uno's folder and the home folder
  // don't count): a full-width "Add a project" under the chats bar, not only
  // the small icon (Misha 28.10).
  const dShowAddProject = showSidebarAddProject({
    ownProjectCount: countOwnProjects(projects, dIsHomeProject),
    loading: chatsLoading,
    projectBeingSetUp: setupPreviewName !== null,
  });
  // The chats' view menu: the line over the list, or (2.0) an icon on Threads.
  const dChatsBar = (variant: "bar" | "icon") => (
    <SidebarDChatsBar
      variant={variant}
      threadSortOrder={sidebarThreadSortOrder}
      onThreadSortOrderChange={(order) =>
        void updateSidebarSettings({ sidebarThreadSortOrder: order })
      }
      projectSortOrder={dProjectSortOrder}
      onProjectSortOrderChange={(order) =>
        void updateSidebarSettings({ sidebarProjectSortOrder: order })
      }
      projectGroupingMode={projectGroupingSettings.sidebarProjectGroupingMode}
      onProjectGroupingModeChange={(mode) =>
        void updateSidebarSettings({ sidebarProjectGroupingMode: mode })
      }
      computerSortOrder={dComputerSortOrder}
      onComputerSortOrderChange={(order) =>
        void updateSidebarSettings({ sidebarMachineSortOrder: order })
      }
      // Inside a space, or with one computer, there is nothing more to show;
      // the rail layout reads the setting only with the Labs all-computers flag.
      showAllComputers={environmentScopeSetting === "all"}
      onShowAllComputersChange={
        dSpace === null && dComputers.length > 1 && (allMachinesSidebar || !railLayout)
          ? (all) => void updateSidebarSettings({ sidebarEnvironmentScope: all ? "all" : "active" })
          : undefined
      }
      title={sidebarDTitle({
        projectNames: dPickedProjectNames,
        computerNames: dPickedComputerNames,
        onlyMine: dListIsMine,
      })}
      groupInHeader={dGroupInHeader}
      levels={dLevelsChosen}
      // Inside a space there is one computer: no computer filter or grouping.
      multiComputer={dMultiComputer && dSpace === null}
      onLevelsChange={(levels) => void updateSidebarSettings({ sidebarGroupLevels: [...levels] })}
      onResetStatusOrder={dStoredStatusOrder === null ? null : () => setDStoredStatusOrder(null)}
      projects={dProjectOptions}
      filterProjects={dProjectOptions.filter((option) => dFilterProjectKeys.includes(option.key))}
      pickedProjects={dProjectPicks}
      savedProjects={dStoredProjectPicks}
      onProjectsChange={setDProjectPicks}
      computers={dComputerOptions}
      asleepComputers={dAsleepComputerOptions}
      pickedComputers={dComputerPicks}
      savedComputers={dStoredComputerPicks}
      onComputersChange={setDComputerPicks}
      onlyMine={dListIsMine}
      inlineAgentThreads={dInlineAgentThreadsChoice}
      onInlineAgentThreadsChange={setDInlineAgentThreads}
      inlineSubagents={dInlineSubagentsChoice}
      onInlineSubagentsChange={setDInlineSubagents}
      onOpenSettings={() => {
        if (isMobile) setOpenMobile(false);
        void router.navigate({ to: "/settings" });
      }}
      snoozedCount={snoozedThreads.length}
      onShowSnoozed={() => {
        setSnoozedShelfExpanded(true);
        // The shelf sits under the whole list, often below the fold.
        requestAnimationFrame(() =>
          document
            .querySelector('[data-testid="sidebar-snoozed-shelf-toggle"]')
            ?.scrollIntoView({ block: "start" }),
        );
      }}
      onOpenArchive={() => void router.navigate({ to: "/settings/archived" })}
      onClearFilters={() => {
        setDProjectPicks(null);
        setDComputerPicks(null);
      }}
      onAddProject={handleAddProject}
    />
  );
  // What a chat row still says about its place: the project unless grouped by it.
  const dPlace = placeShown(dLevels, dMultiComputer);
  const dRowChips = (computers: ReadonlyArray<string>, underComputer: boolean) => {
    const shown = projectRowComputers({
      computers,
      thisComputer: dThisComputer,
      multiComputer: dMultiComputer && !underComputer,
    });
    return shown.length > 0 ? shown.map(dChipFor) : null;
  };
  const dChatChip = (
    thread: SidebarThreadSummary,
    underComputer: boolean,
    projectComputers: ReadonlyArray<string> | null,
  ) =>
    // A chat an assistant started on another computer, while one is in view.
    (dStartedByInList &&
      !dMultiComputer &&
      dThisComputer !== null &&
      thread.environmentId !== dThisComputer) ||
    chatRowShowsComputer({
      chatComputer: thread.environmentId,
      thisComputer: dThisComputer,
      multiComputer: dMultiComputer,
      underComputerHeader: underComputer,
      projectComputers,
      listComputerCount: dLiveComputerCount,
    });
  const mainKey = (p: Project) => JSON.stringify(["uno.mainChat", p.environmentId, p.id]);
  const mainCandidates = (p: Project) =>
    [...pinnedThreads, ...activeThreads].filter(
      (t) => t.projectId === p.id && t.environmentId === p.environmentId && t.archivedAt === null,
    );
  const dMainChat = (p: Project) => () => {
    const choices = mainCandidates(p);
    const remembered = localStorage.getItem(mainKey(p));
    const first =
      (remembered
        ? threads.find(
            (t) =>
              t.projectId === p.id &&
              t.environmentId === p.environmentId &&
              t.archivedAt === null &&
              threadKeyOf(t) === remembered,
          )
        : undefined) ?? choices[0];
    if (!first) {
      dNewChatIn(p)();
      return;
    }
    localStorage.setItem(mainKey(p), threadKeyOf(first));
    if (isMobile) setOpenMobile(false);
    sidebarDPanel.closeNow();
    selectThreadSearchResult(first);
  };
  const dNewChatIn = (project: Project) => () => {
    if (isMobile) setOpenMobile(false);
    sidebarDPanel.closeNow();
    // On all my computers: bring the other computers' changes before work starts here.
    if (syncEntryOf(project)?.enabled) {
      void readEnvironmentApi(project.environmentId)
        ?.projectSync.opened({ projectId: project.id })
        .catch(() => undefined);
    }
    const projectRef = scopeProjectRef(project.environmentId, project.id);
    void newThreadContext.handleNewThread(projectRef, { envMode: newChatEnvMode(projectRef) });
  };
  const toRenameTarget = (project: Project): ProjectRenameTarget => ({
    id: project.id,
    environmentId: project.environmentId,
    name: project.name,
    cwd: project.cwd,
    environmentLabel: resolveEnvironmentLabel(project.environmentId),
  });
  const dRenameProject = (project: Project | null) =>
    project ? () => setProjectRenameTarget(toRenameTarget(project)) : null;
  // A chat carries the project across; a project with none only has its remote to go on.
  const openProjectMove = (project: Project) => {
    const chat = pickProjectMoveChat(
      selectSidebarThreadsAcrossEnvironments(useStore.getState()).filter(
        (thread) =>
          thread.environmentId === project.environmentId && thread.projectId === project.id,
      ),
    );
    if (chat) {
      setMoveProjectChat(scopeThreadRef(chat.environmentId, chat.id));
    } else {
      setMoveEmptyProject(project);
    }
  };
  // My order (Sort projects → My order): a project moves past its neighbour row.
  const dMoveProject = (key: string, past: string) => {
    const keysOf = (group: string) =>
      (dProjectInfo.get(group)?.members ?? []).map((member) => getProjectOrderKey(member));
    reorderProjects(keysOf(key), keysOf(past));
  };
  // A project row's menu. A project on several computers is one row: each
  // action then asks which computer's entry it is about. In My order it also
  // offers Move up / Move down.
  const dProjectMenu =
    (members: ReadonlyArray<Project>, move: { key: string; rows: ReadonlyArray<string> } | null) =>
    (position: { x: number; y: number }): void => {
      const api = readLocalApi();
      if (!api) return;
      const handlers = new Map<string, () => void>();
      const actions = [
        {
          id: "rename",
          label: "Rename project",
          run: (member: Project) => setProjectRenameTarget(toRenameTarget(member)),
        },
        {
          id: "main-chat",
          label: "Сделать текущий чат главным",
          run: (member: Project) => {
            const current = mainCandidates(member).find((t) => threadKeyOf(t) === routeThreadKey);
            if (!current) {
              toastManager.add({ type: "info", title: "Открой активный чат этого проекта" });
              return;
            }
            localStorage.setItem(mainKey(member), threadKeyOf(current));
            toastManager.add({ type: "info", title: "Главный чат проекта сохранён" });
          },
        },
        {
          id: "copy-path",
          label: "Copy path",
          run: (member: Project) => copyPathToClipboard(member.cwd, { path: member.cwd }),
        },
        {
          id: "sync",
          label: "On all my computers",
          labelFor: (member: Project) => toggleMenuLabel(syncEntryOf(member)?.enabled ?? false),
          run: (member: Project) => void toggleProjectSync(member),
        },
        {
          id: "move",
          label: MOVE_PROJECT_COPY.action,
          // A bare computer name here would read as the destination.
          memberLabel: MOVE_PROJECT_COPY.from,
          run: (member: Project) => openProjectMove(member),
        },
        {
          id: "settings",
          label: "Project settings…",
          run: (member: Project) => openProjectSettings(member),
        },
      ];
      const items: ContextMenuItem<string>[] = actions.map((action) => {
        if (members.length === 1) {
          const only = members[0]!;
          handlers.set(action.id, () => action.run(only));
          return {
            id: action.id,
            label: "labelFor" in action ? action.labelFor(only) : action.label,
          };
        }
        return {
          id: `${action.id}:submenu`,
          label: action.label,
          children: members.map((member) => {
            const id = `${action.id}:${member.environmentId}:${member.id}`;
            handlers.set(id, () => action.run(member));
            const where = resolveEnvironmentLabel(member.environmentId) ?? member.environmentId;
            return {
              id,
              label:
                "memberLabel" in action
                  ? action.memberLabel(where)
                  : "labelFor" in action && syncEntryOf(member)?.enabled
                    ? `✓ ${where}`
                    : where,
            };
          }),
        };
      });
      const neighbours = move ? projectMoveNeighbours(move.rows, move.key) : null;
      if (move && neighbours?.up) {
        const up = neighbours.up;
        handlers.set("move-up", () => dMoveProject(move.key, up));
        items.push({ id: "move-up", label: "Move up" });
      }
      if (move && neighbours?.down) {
        const down = neighbours.down;
        handlers.set("move-down", () => dMoveProject(move.key, down));
        items.push({ id: "move-down", label: "Move down" });
      }
      void api.contextMenu.show(items, position).then((clicked) => {
        if (clicked) handlers.get(clicked)?.();
      });
    };
  const dChatRows = (
    key: string,
    chats: ReadonlyArray<SidebarThreadSummary>,
    preview: DGroupPreview<SidebarThreadSummary> | null | undefined,
    place: {
      readonly nested: boolean;
      readonly underComputer: boolean;
      readonly projectComputers: ReadonlyArray<string> | null;
    },
  ) => {
    const row = (thread: SidebarThreadSummary) =>
      renderRow(thread, "active", {
        d: true,
        nested: place.nested,
        showMachine: dChatChip(thread, place.underComputer, place.projectComputers),
        place: dPlace.project ? dRowPlace(thread) : null,
      });
    const rows = preview?.visible ?? chats;
    return (
      <>
        {rows.map(row)}
        {preview && (preview.hiddenCount > 0 || preview.canCollapse) ? (
          <SidebarDShowMoreRow
            nested={place.nested}
            hiddenCount={preview.hiddenCount}
            testId={`sidebar-d-show-more-${key}`}
            onToggle={() => toggleDGroupExpanded(key)}
          />
        ) : null}
      </>
    );
  };
  const dRenderNodes = (nodes: ReadonlyArray<SidebarDGroupNode<SidebarThreadSummary>>): ReactNode =>
    // Status sections are siblings of one level: they drag among themselves.
    nodes[0]?.level === "status" ? (
      <SidebarDStatusSortable ids={nodes.map((node) => node.id)} onMove={moveDStatusSection}>
        {dRenderNodeList(nodes)}
      </SidebarDStatusSortable>
    ) : (
      dRenderNodeList(nodes)
    );
  const dRenderNodeList = (
    nodes: ReadonlyArray<SidebarDGroupNode<SidebarThreadSummary>>,
  ): ReactNode =>
    nodes.map((node, index) => {
      const underComputer = node.trail.computer !== undefined;
      const foldedChats = dFoldedChats(node);
      const folded = foldedChats !== null;
      if (node.level === "computer") {
        const computer = dComputers.find((entry) => entry.key === node.id) ?? {
          environmentId: node.id,
          key: node.id,
          label: resolveEnvironmentLabel(node.id as EnvironmentId) ?? "Computer",
          status: "online" as const,
        };
        return (
          <li
            key={node.path}
            className={cn("list-none", index > 0 && "mt-2")}
            data-testid="sidebar-d-computer-section"
          >
            <ul role="list" className="flex flex-col gap-px">
              <SidebarDComputerHeader
                computer={computer}
                // 2.0 in a browser has no "this computer": the name alone says which one.
                isThis={
                  (isElectron || !unoWorkV2) &&
                  computer.environmentId !== null &&
                  computer.environmentId === dThisComputer
                }
                dimmed={isComputerDimmed(computer)}
                folded={folded}
                onToggle={() => toggleProjectFolded(node.path)}
              />
              {foldedChats
                ? dChatRows(node.path, foldedChats, undefined, {
                    nested: false,
                    underComputer: true,
                    projectComputers: null,
                  })
                : dRenderBelow(node, null)}
            </ul>
          </li>
        );
      }
      if (node.level === "status") {
        return (
          <SidebarDStatusSection
            key={node.path}
            id={node.id}
            label={statusSectionLabel(node.id)}
            testId={`sidebar-d-status-${node.id}`}
          >
            {dRenderBelow(node, null)}
          </SidebarDStatusSection>
        );
      }
      const block = dProjectBlock(node.id, node.chats, node.trail.computer ?? null);
      return (
        <li key={node.path} className="list-none">
          <ul role="list" className="flex flex-col gap-px">
            <SidebarDProjectRow
              name={block.name}
              home={block.isHome}
              sync={
                block.isHome ? null : (
                  <ProjectSyncMark
                    entry={mostUrgent(
                      block.members.map(syncEntryOf).filter((entry) => entry !== null),
                    )}
                    onOpen={() => {
                      const member =
                        block.members.find((item) => {
                          const state = syncEntryOf(item)?.state;
                          return (
                            state === "conflict" ||
                            state === "blocked" ||
                            state === "error" ||
                            state === "too-big"
                          );
                        }) ?? block.members[0];
                      if (member) openProjectSettings(member);
                    }}
                  />
                )
              }
              iconProject={block.newChatProject ?? block.members[0] ?? null}
              computers={dRowChips(block.computers, underComputer)}
              folded={folded}
              mark={foldedProjectMark(
                node.chats.map((thread) =>
                  dRowMark(resolveSidebarThreadStatus(thread), yourTurnKind(thread, now)),
                ),
              )}
              onToggle={() => toggleProjectFolded(node.path)}
              onMainChat={
                block.newChatProject && !block.isHome ? dMainChat(block.newChatProject) : undefined
              }
              onNewChat={block.newChatProject ? dNewChatIn(block.newChatProject) : null}
              onMenu={
                block.isHome || block.members.length === 0
                  ? null
                  : dProjectMenu(
                      block.members,
                      dProjectSortOrder === "manual"
                        ? { key: node.id, rows: nodes.map((sibling) => sibling.id) }
                        : null,
                    )
              }
              onRename={
                block.isHome
                  ? null
                  : dRenameProject(block.newChatProject ?? block.members[0] ?? null)
              }
            />
            {foldedChats
              ? dChatRows(node.path, foldedChats, undefined, {
                  nested: true,
                  underComputer,
                  projectComputers: block.computers,
                })
              : dRenderBelow(node, block.computers)}
          </ul>
        </li>
      );
    });
  const dRenderBelow = (
    node: SidebarDGroupNode<SidebarThreadSummary>,
    projectComputers: ReadonlyArray<string> | null,
  ): ReactNode =>
    node.children
      ? dRenderNodes(node.children)
      : dChatRows(node.path, node.chats, dPreviews.leaves.get(node.path), {
          nested: node.level === "project",
          underComputer: node.trail.computer !== undefined,
          projectComputers: node.level === "project" ? projectComputers : null,
        });
  const dProjectList =
    dTree === null
      ? dChatRows("list", dShownChats, dPreviews.list, {
          nested: false,
          underComputer: false,
          projectComputers: null,
        })
      : dRenderNodes(dTree);
  // The title menu's picks: projects (with where they live), computers.
  const dProjectOptions: ReadonlyArray<SidebarDPickOption> = dProjectKeys.map((key) => {
    const members = dProjectInfo.get(key)?.members ?? [];
    const iconProject = members.find((member) => member.environmentId === dThisComputer);
    const project = iconProject ?? members[0];
    const label = dProjectName(key);
    return {
      key,
      label,
      adornment: dRowChips(dProjectInfo.get(key)?.computers ?? [], false),
      projectIcon: (className: string) =>
        project ? (
          <ProjectFavicon
            environmentId={project.environmentId}
            cwd={project.cwd}
            name={label}
            className={className}
          />
        ) : (
          <HouseIcon className={cn(className, "text-muted-foreground")} />
        ),
    };
  });
  const dComputerOptions: ReadonlyArray<SidebarDPickOption> = dOrderedComputers.flatMap(
    (computer) =>
      computer.environmentId === null
        ? []
        : [
            {
              key: computer.environmentId,
              label: computer.label,
              icon: <SidebarDComputerIcon computer={computer} />,
            },
          ],
  );
  const dAsleepComputerOptions: ReadonlyArray<SidebarDPickOption> = dOrderedComputers.flatMap(
    (computer) =>
      computer.environmentId === null
        ? [
            {
              key: computer.key,
              label: computer.label,
              icon: <SidebarDComputerIcon computer={computer} />,
            },
          ]
        : [],
  );
  // Flag off: the 0.0.137 lists — Projects then Recents, or chats by status.
  const dLegacyProjectList = (
    <>
      {dGroups.projects.length > 0 ? <SidebarDSectionLabel label="Projects" /> : null}
      {dGroups.projects.map((group) => {
        const folded = isProjectFolded(group);
        const project = projectByKey.get(group.key) ?? null;
        const preview = dPreviews.legacy?.projects.get(group.key);
        return (
          <li key={group.key} className="list-none">
            <ul role="list" className="flex flex-col gap-px">
              <SidebarDProjectRow
                name={group.name}
                sync={
                  project ? (
                    <ProjectSyncMark
                      entry={syncEntryOf(project)}
                      onOpen={() => openProjectSettings(project)}
                    />
                  ) : null
                }
                iconProject={project}
                folded={folded}
                mark={foldedProjectMark(
                  group.chats.map((thread) =>
                    dRowMark(resolveSidebarThreadStatus(thread), yourTurnKind(thread, now)),
                  ),
                )}
                onToggle={() => toggleProjectFolded(group.key)}
                onMainChat={project ? dMainChat(project) : undefined}
                onNewChat={project ? dNewChatIn(project) : null}
                onMenu={project ? dProjectMenu([project], null) : null}
                onRename={dRenameProject(project)}
              />
              {folded ? null : (
                <>
                  {(preview?.visible ?? group.chats).map((thread) =>
                    renderRow(thread, "active", { d: true, nested: true }),
                  )}
                  {preview && (preview.hiddenCount > 0 || preview.canCollapse) ? (
                    <SidebarDShowMoreRow
                      nested
                      hiddenCount={preview.hiddenCount}
                      testId={`sidebar-d-show-more-project-${group.key}`}
                      onToggle={() => toggleDGroupExpanded(`project:${group.key}`)}
                    />
                  ) : null}
                </>
              )}
            </ul>
          </li>
        );
      })}
      {dGroups.recents.length > 0 ? <SidebarDSectionLabel label="Recents" /> : null}
      {(dPreviews.legacy?.recents.visible ?? []).map((thread) =>
        renderRow(thread, "active", { d: true }),
      )}
      {dPreviews.legacy &&
      (dPreviews.legacy.recents.hiddenCount > 0 || dPreviews.legacy.recents.canCollapse) ? (
        <SidebarDShowMoreRow
          hiddenCount={dPreviews.legacy.recents.hiddenCount}
          testId="sidebar-d-show-more-recents"
          onToggle={() => toggleDGroupExpanded("recents")}
        />
      ) : null}
    </>
  );
  const dLegacyStatusList = (
    <>
      {dLegacyStatusSections.map((section) => {
        const preview = dPreviews.legacy?.status.get(section.id);
        return (
          <li key={section.id} className="list-none" data-testid={`sidebar-d-status-${section.id}`}>
            <ul role="list" className="flex flex-col gap-px">
              <SidebarDSectionLabel label={section.label} />
              {(preview?.visible ?? section.chats).map((thread) =>
                renderRow(thread, "active", { d: true }),
              )}
              {preview && (preview.hiddenCount > 0 || preview.canCollapse) ? (
                <SidebarDShowMoreRow
                  hiddenCount={preview.hiddenCount}
                  testId={`sidebar-d-show-more-status-${section.id}`}
                  onToggle={() => toggleDGroupExpanded(`status:${section.id}`)}
                />
              ) : null}
            </ul>
          </li>
        );
      })}
      {snoozedThreads.length > 0 ? (
        // Snoozed is a status too: in the inbox it sits in the list, not on a shelf.
        <li className="list-none" data-testid="sidebar-d-status-snoozed">
          <ul role="list" className="flex flex-col gap-px">
            <SidebarDSectionLabel label="Snoozed" />
            {snoozedThreads.map((thread) => renderRow(thread, "snoozed"))}
          </ul>
        </li>
      ) : null}
    </>
  );
  // 2.0's Threads drawer carries threads only: no assistants, Uno row,
  // pinned links/files or Uno AI chats — those are the bots and places above.
  const dChatListExtras = resolveChatListExtras({ unoWorkV2, assistantChatsInSidebar });
  const dChatList = (inPanel: boolean) => {
    const body = (
      <SidebarGroup className="min-h-full flex-1 px-[var(--sidebar-content-inset)] pt-1 pb-1">
        {/* A cloud chat asks to start a chat here (chatRequests/): above everything else.
            2.0 shows these requests in Home → Needs you, not in Threads. */}
        {unoWorkV2 ? null : <SidebarChatRequests />}
        <SidebarSharedWithMe />
        <SidebarDraftsBlock />
        <TooltipProvider delay={150} closeDelay={0} timeout={400}>
          <ul
            role="list"
            className="relative flex flex-1 flex-col gap-px"
            data-testid={inPanel ? "sidebar-panel-chats" : "sidebar-d-chats"}
          >
            {dChatListExtras.assistants === "team" ? (
              <SidebarAssistants
                routeThreadKey={routeThreadKey}
                unoRunning={dGroups.unoRunning}
                renderChat={(thread) =>
                  renderRow(thread, "active", { d: true, nested: true, underUno: true })
                }
                renderHandedFor={(hosts) => {
                  const chats = hosts.flatMap((host) => handedUnder.get(threadKeyOf(host)) ?? []);
                  return chats.length === 0 ? null : (
                    <HandedChatLines
                      chats={chats}
                      nestedOf={(chat) => handedUnder.get(threadKeyOf(chat)) ?? []}
                      isActive={(chat) => threadKeyOf(chat) === routeThreadKey}
                      onOpen={navigateToThread}
                      onContextMenu={handleThreadContextMenu}
                    />
                  );
                }}
              />
            ) : dChatListExtras.assistants === "uno-row" ? (
              <>
                <SidebarDUnoRow
                  runningCount={dGroups.unoRunning.length}
                  folded={unoChildrenFolded}
                  onToggleFolded={() => setUnoFolded((value) => !value)}
                  isActive={
                    assistantChatId !== null && routeThreadRef?.threadId === assistantChatId
                  }
                />
                {unoChildrenFolded
                  ? null
                  : dGroups.unoRunning.map((thread) =>
                      renderRow(thread, "active", { d: true, nested: true, underUno: true }),
                    )}
              </>
            ) : null}
            {/* Pinned sits under the assistants (Misha 30.10) and scrolls with
                the chats: a block of its own held 40% of the sidebar. Links,
                folders and files only: pinned chats lead the chats (T65,
                24.11). With only chats pinned it is the bare header, for + Link. */}
            {/* Apps and widgets may live in the icon row: nothing to list then. */}
            {dChatListExtras.pinnedItems &&
            (pins.some((item) => !appPinsInRow || item.kind !== "app") ||
              pinnedThreads.length > 0) ? (
              <li className="mt-2 list-none" data-testid="sidebar-d-pinned">
                <SidebarPinned hasPinnedChats={false} pinnedChats={null} emptyHint={false} />
              </li>
            ) : null}
            {/* 2.0's Threads: no bar over the list — the same menu sits as a
                quiet icon beside the + on the Threads header (Uno2SidebarNav). */}
            {unoWorkV2 ? null : !sidebarViewMenu ? (
              <LegacySidebarDChatsBar onAddProject={handleAddProject} />
            ) : (
              dChatsBar("bar")
            )}
            {unoWorkV2 ? null : (
              <SidebarDNewChatButton
                onNewChat={handleNewThreadClick}
                newChatShortcutLabel={newChatShortcutLabel}
              />
            )}
            {dShowAddProject ? <SidebarAddProjectButton onAddProject={handleAddProject} /> : null}
            {/* Pinned chats lead the chats, in any grouping (T65, Misha 24.11);
                not grouped, so each says its project (Misha 30.10). */}
            {pinnedThreads.map((thread) =>
              renderRow(thread, "pinned", { d: true, place: dRowPlace(thread) }),
            )}
            {sidebarViewMenu ? dProjectList : dLegacyInbox ? dLegacyStatusList : dLegacyProjectList}
            {agentChatCount > 0 ? (
              // The chats agents handle (Misha 14.11): one button, threads
              // and subagents apart; Join in a chat brings it into the list.
              <>
                <SidebarSectionHeader
                  kind="agents"
                  className="mt-2"
                  label={agentChatsShelfLabel(agentChatCount, agentsShelfExpanded)}
                  expanded={agentsShelfExpanded}
                  onToggle={() => setAgentsShelfExpanded((value) => !value)}
                />
                {(["threads", "subagents"] as const).map((group) =>
                  renderedAgentChats[group].length > 0 ? (
                    <li key={group} className="list-none" data-testid={`sidebar-agents-${group}`}>
                      <ul role="list" className="flex flex-col gap-px">
                        {agentsShelfExpanded ? (
                          <SidebarDSectionLabel
                            label={`${AGENT_CHAT_KIND_LABEL[group === "threads" ? "thread" : "subagent"]} · ${agentChats[group].length}`}
                          />
                        ) : null}
                        {renderedAgentChats[group].map((thread) =>
                          renderRow(thread, "active", { d: true, place: dRowPlace(thread) }),
                        )}
                      </ul>
                    </li>
                  ) : null,
                )}
              </>
            ) : null}
            {ledChats.length > 0 ? (
              <>
                <SidebarSectionHeader
                  kind="bots"
                  className="mt-2"
                  label={ledShelfExpanded ? "With your bots" : `With your bots (${ledChats.length})`}
                  expanded={ledShelfExpanded}
                  onToggle={() => setLedShelfExpanded((value) => !value)}
                />
                {ledChats
                  .filter((thread) => ledShelfExpanded || threadKeyOf(thread) === routeThreadKey)
                  .map((thread) =>
                    renderRow(thread, "active", { d: true, place: dRowPlace(thread) }),
                  )}
              </>
            ) : null}
            <ProjectInvites environmentId={projectSyncHereStatus?.environmentId ?? null} />
            {projectSyncHereStatus?.status ? (
              <ProjectsElsewhere
                environmentId={projectSyncHereStatus.environmentId}
                projects={projectSyncHereStatus.status.elsewhere}
                arrivingTeam={arrivingTeam}
              />
            ) : null}
            {!dLegacyInbox && snoozedThreads.length > 0 ? (
              <SidebarSectionHeader
                kind="snoozed"
                className="mt-auto pt-2"
                label={snoozedShelfExpanded ? "Snoozed" : `Snoozed (${snoozedThreads.length})`}
                expanded={snoozedShelfExpanded}
                onToggle={() => setSnoozedShelfExpanded((value) => !value)}
              />
            ) : null}
            {dLegacyInbox
              ? null
              : renderedSnoozedThreads.map((thread) => renderRow(thread, "snoozed"))}
            {settledThreads.length > 0 ? (
              <SidebarSectionHeader
                kind="settled"
                className={cn((dLegacyInbox || snoozedThreads.length === 0) && "mt-auto pt-2")}
                label={doneShelfLabel(settledThreads.length, settledShelfExpanded)}
                expanded={settledShelfExpanded}
                onToggle={() => setSettledShelfExpanded((value) => !value)}
              />
            ) : null}
            {renderedSettledThreads.map((thread) => renderRow(thread, "settled"))}
            {settledShelfExpanded && hiddenSettledCount > 0 ? (
              <li className="list-none">
                <button
                  type="button"
                  onClick={() => setSettledVisibleCount((count) => count + SETTLED_TAIL_PAGE_COUNT)}
                  className="flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-left text-sm text-sidebar-muted-foreground/55 hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                >
                  <PlusIcon aria-hidden className="size-4 shrink-0" />
                  Show {Math.min(hiddenSettledCount, SETTLED_TAIL_PAGE_COUNT)} more
                </button>
              </li>
            ) : null}
          </ul>
        </TooltipProvider>
        {dChatListExtras.unoAiChats ? <SidebarUnoAiChats /> : null}
        {totalThreadCount === 0 && pinnedThreads.length === 0 && ledChats.length === 0 ? (
          chatsLoading ? (
            <SidebarChatsLoading />
          ) : projectGroups.length === 0 && setupPreviewName === null ? (
            // No folders of the person's own yet. (The assistant's project is
            // always there, so this used to test `projects` and never showed:
            // a fresh computer had an empty sidebar — 08.10.)
            <div className="flex flex-col items-center gap-2 px-2 py-6 text-center text-xs text-muted-foreground/60">
              <span>No chats yet</span>
              {/* New chat and Add a project: the full-width buttons under the
                  chats bar — always there in this case. */}
            </div>
          ) : (sidebarViewMenu ? dLevels.includes("project") : !dInboxSetting) ? null : (
            <SidebarEmptyProjects
              projects={projectGroups.map((group) => ({
                key: group.projectKey,
                name: group.displayName,
              }))}
              onOpen={(key) => {
                const member = projectGroupByScopeKey.get(key)?.memberProjects[0];
                if (!member) return;
                if (isMobile) setOpenMobile(false);
                sidebarDPanel.closeNow();
                void newThreadContext.handleNewThread(
                  scopeProjectRef(member.environmentId, member.id),
                  { envMode: newChatEnvMode(scopeProjectRef(member.environmentId, member.id)) },
                );
              }}
            />
          )
        ) : null}
      </SidebarGroup>
    );
    // 2.0 embeds the list in its own sidebar column (and the rail panel
    // scrolls itself): one scroller, never a box scrolling inside the sidebar.
    return unoWorkV2 ? body : <SidebarContent className="min-h-full gap-0">{body}</SidebarContent>;
  };

  if (sidebarD) {
    const showPanel = dRailShown && dPanelOpen && typeof document !== "undefined";
    return (
      <MachineIdentityProvider identities={machineIdentities}>
        <SidebarDComputersProvider computers={dComputers}>
          <SidebarDHeader
            isElectron={isElectron}
            compactNetwork={unoWorkV2}
            // Work 2.0: Network lives in Settings → Network (keeps sidebar header uncluttered).
            hideNetwork={unoWorkV2}
            inbox={unoWorkV2}
          />
          {unoWorkV2 ? (
            <>
              <SidebarGroup className="shrink-0 px-[var(--sidebar-content-inset)] pt-0.5 pb-0 empty:hidden">
                <SidebarSetupRow />
              </SidebarGroup>
              <Uno2SidebarNav
                workbenchSlot={dChatList(false)}
                threadsControls={sidebarViewMenu ? dChatsBar("icon") : null}
                onNewThread={() => handleNewThreadClick()}
                ledChats={ledChats.length}
                offerBots={offerBots}
              />
            </>
          ) : (
            <>
              <SidebarGroup className="shrink-0 px-[var(--sidebar-content-inset)] pt-0.5 pb-1">
                {/* Sidebar D (0.0.105): Files, Apps & sites, Needs you when something
                  waits; the chats below with Uno pinned first. Settings and the
                  account live in the menu on top. */}
                <SidebarSetupRow />
                <SidebarDPlaces />
              </SidebarGroup>
              {dChatList(false)}
            </>
          )}
          <SidebarFooter className="gap-1 px-[var(--sidebar-content-inset)] py-1 empty:hidden">
            <SidebarThreadUndoNotice />
            {unoWorkV2 ? <SidebarComputerUpdatePill /> : null}
            <SidebarUpdatePill />
          </SidebarFooter>
          {showPanel
            ? createPortal(
                <div
                  ref={dPanelRef}
                  role="dialog"
                  aria-label="Chats"
                  data-testid="sidebar-chats-panel"
                  onPointerEnter={() => sidebarDPanel.enterPanel()}
                  onPointerLeave={() => sidebarDPanel.leave()}
                  className={cn(
                    // Opaque like the expanded sidebar (bg-card): the page header
                    // must not show through.
                    "fixed inset-y-0 z-40 flex w-72 flex-col border-r border-border bg-card text-foreground shadow-xl animate-in slide-in-from-left-2 fade-in-0 duration-150",
                    isElectron && "pt-[44px] fullscreen:pt-0",
                  )}
                  style={{ left: SIDEBAR_D_RAIL_WIDTH }}
                >
                  <div className="flex h-11 shrink-0 items-center gap-2 px-4 pt-1">
                    <span className="flex-1 text-sm font-semibold">Chats</span>
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <button
                            type="button"
                            aria-label="Keep the sidebar open"
                            data-testid="sidebar-panel-pin"
                            onClick={() => setOpen(true)}
                            className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-sidebar-row-hover hover:text-foreground"
                          />
                        }
                      >
                        <PinIcon className="size-4" />
                      </TooltipTrigger>
                      <TooltipPopup side="bottom">Keep the sidebar open · ⌘B</TooltipPopup>
                    </Tooltip>
                  </div>
                  <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
                    {dChatList(true)}
                  </div>
                </div>,
                document.body,
              )
            : null}
          {sharedDialogs}
        </SidebarDComputersProvider>
      </MachineIdentityProvider>
    );
  }

  // Labs "Layout options" → rail: the panel next to the rail shows one
  // section at a time (the standard layout is sidebar D above).
  return (
    <MachineIdentityProvider identities={machineIdentities}>
      <RailPanelHeader mode={listMode} isElectron={isElectron} />
      {listMode === "home" ? (
        <SidebarGroup className="shrink-0 px-[var(--sidebar-content-inset)] pt-1 pb-0">
          <SidebarSetupRow />
          <SidebarMyUnoRow />
        </SidebarGroup>
      ) : null}
      {listMode === "home" ? pinnedGroup : null}
      {listMode === "home" ? (
        <SidebarContent className="min-h-full gap-0 border-t border-border/50">
          <SidebarGroup className="px-[var(--sidebar-content-inset)] pt-1.5 pb-1">
            <InboxNeedsYouList />
          </SidebarGroup>
        </SidebarContent>
      ) : listMode === "inbox" ? (
        <SidebarContent className="min-h-full gap-0">
          <SidebarGroup className="min-h-full flex-1 px-[var(--sidebar-content-inset)] pt-1 pb-1">
            <InboxPanel showTitle={false} />
          </SidebarGroup>
        </SidebarContent>
      ) : listMode === "files" ? (
        <SidebarContent className="min-h-full gap-0 border-t border-border/50">
          <SidebarGroup className="px-[var(--sidebar-content-inset)] pt-1.5 pb-1">
            <SidebarFilesTree />
          </SidebarGroup>
        </SidebarContent>
      ) : listMode === "apps" ? (
        <SidebarContent className="min-h-full gap-0 border-t border-border/50">
          <SidebarGroup className="min-h-full flex-1 px-[var(--sidebar-content-inset)] pt-1.5 pb-1">
            <SidebarAppsList />
          </SidebarGroup>
        </SidebarContent>
      ) : (
        <>
          <SidebarGroup className="shrink-0 border-t border-border/50 px-[var(--sidebar-content-inset)] pt-1.5 pb-1">
            <SidebarThreadHeader
              searchFieldRef={headerSearchRef}
              hasProjects={projects.length > 0}
              projectScope={projectScopePicker}
              newButton={
                <SidebarAddMenu
                  disabled={projects.length === 0 && newThreadContext.activeEnvironmentId === null}
                  recentProjects={newMenuProjects}
                />
              }
              searchInputRef={threadSearchInputRef}
              searchQuery={threadSearchQuery}
              onSearchQueryChange={(value) => {
                setThreadSearchQuery(value);
                setActiveSearchResultIndex(0);
              }}
              onSearchKeyDown={handleThreadSearchKeyDown}
              isSearching={isSearchingThreads}
              searchResultCount={threadSearchResults.length}
              activeSearchResultIndex={activeSearchResultIndex}
              onClearSearch={clearThreadSearch}
            />
          </SidebarGroup>
          <SidebarContent className="min-h-full gap-0">
            <SidebarGroup className="min-h-full flex-1 ps-[calc(var(--sidebar-content-inset)+1px)] pe-[var(--sidebar-content-inset)] pt-0 pb-1">
              {isSearchingThreads ? (
                threadSearchResults.length > 0 ? (
                  <ul
                    id="sidebar-thread-search-results"
                    role="listbox"
                    aria-label="Chat search results"
                    className="flex flex-col gap-px"
                  >
                    {threadSearchResults.map((thread, index) => {
                      const threadKey = threadKeyOf(thread);
                      return (
                        <SidebarSearchResultRow
                          key={threadKey}
                          thread={thread}
                          project={projectByKey.get(projectKeyOf(thread)) ?? null}
                          isHighlighted={activeSearchResultIndex === index}
                          isRouteActive={routeThreadKey === threadKey}
                          resultId={`sidebar-thread-search-result-${index}`}
                          onHighlight={() => setActiveSearchResultIndex(index)}
                          onSelect={() => selectThreadSearchResult(thread)}
                        />
                      );
                    })}
                  </ul>
                ) : (
                  <p
                    role="status"
                    className="px-2 py-6 text-center text-xs text-sidebar-muted-foreground"
                  >
                    No chats found
                  </p>
                )
              ) : (
                <TooltipProvider delay={150} closeDelay={0} timeout={400}>
                  <ul
                    role="list"
                    className={cn(
                      "relative flex flex-col gap-px",
                      totalThreadCount > 0 && "flex-1",
                    )}
                  >
                    {activeThreads.map((thread) => renderRow(thread, "active"))}
                    {simple && snoozedThreads.length + settledThreads.length > 0 ? (
                      <SidebarSectionHeader
                        kind="settled"
                        className="mt-auto"
                        label={doneShelfLabel(
                          snoozedThreads.length + settledThreads.length,
                          settledShelfExpanded,
                          snoozedThreads.length > 0,
                        )}
                        expanded={settledShelfExpanded}
                        onToggle={() => setSettledShelfExpanded((value) => !value)}
                      />
                    ) : null}
                    {!simple && snoozedThreads.length > 0 ? (
                      <SidebarSectionHeader
                        kind="snoozed"
                        className="mt-auto"
                        label={
                          snoozedShelfExpanded ? "Snoozed" : `Snoozed (${snoozedThreads.length})`
                        }
                        expanded={snoozedShelfExpanded}
                        onToggle={() => setSnoozedShelfExpanded((value) => !value)}
                      />
                    ) : null}
                    {renderedSnoozedThreads.map((thread) => renderRow(thread, "snoozed"))}
                    {!simple && settledThreads.length > 0 ? (
                      <SidebarSectionHeader
                        kind="settled"
                        className={cn(snoozedThreads.length === 0 && "mt-auto")}
                        label={doneShelfLabel(settledThreads.length, settledShelfExpanded)}
                        expanded={settledShelfExpanded}
                        onToggle={() => setSettledShelfExpanded((value) => !value)}
                      />
                    ) : null}
                    {renderedSettledThreads.map((thread) => renderRow(thread, "settled"))}
                    {settledShelfExpanded && hiddenSettledCount > 0 ? (
                      <li className="list-none">
                        <button
                          type="button"
                          onClick={() =>
                            setSettledVisibleCount((count) => count + SETTLED_TAIL_PAGE_COUNT)
                          }
                          className="flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-left text-sm text-sidebar-muted-foreground/55 hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                        >
                          <PlusIcon aria-hidden className="size-4 shrink-0" />
                          Show {Math.min(hiddenSettledCount, SETTLED_TAIL_PAGE_COUNT)} more
                        </button>
                      </li>
                    ) : null}
                  </ul>
                </TooltipProvider>
              )}
              {!isSearchingThreads ? <SidebarUnoAiChats /> : null}
              {!isSearchingThreads &&
              !chatsLoading &&
              totalThreadCount === 0 &&
              pinnedThreads.length === 0 &&
              !scopedProjectGroup &&
              !isHelperScope ? (
                <SidebarEmptyProjects
                  projects={projectGroups.map((group) => ({
                    key: group.projectKey,
                    name: group.displayName,
                  }))}
                  onOpen={(key) => {
                    const member = projectGroupByScopeKey.get(key)?.memberProjects[0];
                    if (!member) return;
                    if (isMobile) setOpenMobile(false);
                    void newThreadContext.handleNewThread(
                      scopeProjectRef(member.environmentId, member.id),
                      { envMode: newChatEnvMode(scopeProjectRef(member.environmentId, member.id)) },
                    );
                  }}
                />
              ) : null}
              {!isSearchingThreads &&
              totalThreadCount === 0 &&
              pinnedThreads.length === 0 &&
              chatsLoading ? (
                <SidebarChatsLoading />
              ) : null}
              {!isSearchingThreads &&
              !chatsLoading &&
              totalThreadCount === 0 &&
              pinnedThreads.length === 0 &&
              (projects.length === 0 || scopedProjectGroup || isHelperScope) ? (
                <div className="flex flex-col items-center gap-2 px-2 py-6 text-center text-xs text-muted-foreground/60">
                  {projects.length === 0 ? (
                    <>
                      <span>No chats yet</span>
                      <Button size="xs" variant="outline" onClick={() => handleNewThreadClick()}>
                        <PlusIcon className="-mx-0.5 size-3" />
                        New chat in your home folder
                      </Button>
                      <Button size="xs" variant="ghost" onClick={openAddProject}>
                        Add project
                      </Button>
                    </>
                  ) : scopedProjectGroup ? (
                    `No chats in ${scopedProjectGroup.displayName} yet`
                  ) : isHelperScope ? (
                    "No older Uno chats"
                  ) : (
                    "No chats yet"
                  )}
                </div>
              ) : null}
            </SidebarGroup>
          </SidebarContent>
        </>
      )}
      <SidebarFooter className="gap-1 px-[var(--sidebar-content-inset)] py-1.5">
        <SidebarThreadUndoNotice />
        <SidebarUpdatePill />
      </SidebarFooter>

      {sharedDialogs}
    </MachineIdentityProvider>
  );
}
