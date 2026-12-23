/**
 * Bot workspace (`/bots`, `/bots/$botId`) — the conversation is the screen.
 *
 * Modular hybrid shell: keeps Fluid Bots' calm top bar, single-column canvas,
 * interactive cards/blocks, active tasks shelf and co-working right panel,
 * while reusing Uno Work v1's battle-tested chat primitives (`ChatMarkdown`,
 * `timelineFollow`, `MessageCopyButton`, `ReplySelectionToolbar`,
 * `useDictation` + `DictationRetry`, `composerPromptHistory`,
 * `FullscreenChatDock` + `ChatMiniWindow`, `workingReassurance`).
 *
 * Zero colored side stripes, zero pills, zero emoji in the chrome.
 *
 * @module components/uno2/FluidBotView
 */
import { MessageId } from "@t3tools/contracts";
import { registerBrainSender } from "../../appCommands/brainBridge";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  BookOpenIcon,
  CheckIcon,
  ChevronDownIcon,
  KeyRoundIcon,
  ListChecksIcon,
  PlusIcon,
  SearchIcon,
  Settings2Icon,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";

import {
  appendQuotesToPrompt,
  type ChatQuote,
} from "../../lib/chatQuotes";
import { cn } from "../../lib/utils";
import { resolveBotProjectCwd } from "../../mediaCapture/rawMediaRuntime";
import { selectEnvironmentState, useStore } from "../../store";
import {
  clearBotAwaitingReply,
  dedupeChoiceCardText,
  getBotAwaitingReply,
  markBotAwaitingReply,
  maxBotMessageSeq,
  maxMessageSeq,
  mergeMessagePages,
  mergeStreamWithOptimistic,
  messageLanded,
  type OptimisticUserMessage,
  readBotDraft,
  subscribeBotAwaitingReply,
  writeBotDraft,
} from "../../uno2/botStreamState";
import { takeHomeMessages } from "../../uno2/homeMessageHandoff";
import {
  dropUnsentMessage,
  isWorthResending,
  keepUnsentMessage,
  keepWhileSending,
  readUnsentMessages,
  unsentReason,
  watchUnsentMessages,
} from "../../uno2/unsentBotMessages";
import { registerChatResend } from "../../uno2/resendUnsentMessages";
import { type OutgoingBotMessage, outgoingPreview } from "../../uno2/outgoingBotMessage";
import { appendLiveReply } from "../../uno2/botReplyStream";
import { useBotReviewPanelStore } from "../../uno2/botReviewPanelStore";
import { usePanelCornerSlotStore } from "../../uno2/panelCornerSlot";
import {
  getSharedFluidBotsClient,
  isActiveBotTask,
  isProxyBotsBaseUrl,
} from "../../uno2/fluidBotsClient";
import { humanTasksQueryKeys, useBotOnboardingActions } from "../../uno2/humanTasksApi";
import { useCaptureLater } from "../../uno2/laterApi";
import { useBotBursts, useBurstActions } from "../../uno2/sharedBoardApi";
import { resolveDefaultBotId } from "../../uno2/sidebar2.logic";
import type {
  BotActivePanelContext,
  BotBurst,
  BotChoiceCard,
  BotChoiceOption,
  BotMessage,
  BotProfile,
  BotTask,
  VoiceInterimUpdate,
} from "../../uno2/types";
import {
  readLastBotId,
  uno2QueryKeys,
  useBotMutations,
  useBotStream,
  useBotTasks,
  useConnectedComputers,
  useFluidBots,
  useFluidBotsAccessKey,
  writeLastBotId,
} from "../../uno2/useUno2Data";
import { refreshWorkspaceUI } from "../../uno2/workspaceUiStore";
import { chatDockStatus, type ChatDockMode } from "../chat/chatDock.logic";
import { ThreadFindBar } from "../chat/ThreadFindBar";
import { ChatMiniWindow } from "../chat/ChatMiniWindow";
import type { ComposerPromptHistoryMessage } from "../chat/composerPromptHistory";
import { FullscreenChatDockHeader } from "../chat/FullscreenChatDock";
import { MessageCopyButton } from "../chat/MessageCopyButton";
import { workingReassurance } from "../chat/MessagesTimeline.logic";
import { REPLY_QUOTE_SOURCE_ATTRIBUTE, ReplySelectionToolbar } from "../chat/ReplySelectionToolbar";
import {
  createTimelineFollowController,
  distanceFromEnd,
  isNearEnd,
  listenTimelineNavigation,
  navigationReleasesFollow,
} from "../chat/timelineFollow";
import { useChatDockInset } from "../chat/useChatDockInset";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { SidebarInset, useOptionalSidebar } from "../ui/sidebar";
import { toastManager } from "../ui/toast";
import { BotAccessKeyCard, BotAccessKeyDialog, botServiceHost } from "./BotAccessKey";
import { BotCards, type BotPromptSender, choiceAnswer } from "./BotCards";
import { BotModelLine } from "./AiModelPicker";
import { BotComposer, StarterPrompts } from "./BotComposer";
import { CreateBotDialog } from "./BotDialogs";
import { type BotSettingsPart, BotSettingsSheet } from "./BotSettingsSheet";
import { BotPanelToggle, useRegisterBotPanelDocs } from "./BotDocsMenu";
import { botRoleLine } from "./botProfile.logic";
import { CREATE_BOT_CARD } from "./preparedBot.logic";
import { BotDynamicBlocks } from "./BotDynamicBlocks";
import {
  BotInterimStatusLine,
  BotPersistedInterimTag,
  resolveLiveReplyPresentation,
} from "./BotInterimStatus";
import { BotMemoryDrawer } from "./BotMemoryDrawer";
import { BotOnboardingSetupCard } from "./BotOnboardingSetupCard";
import { BotMessageContent } from "./BotMessageContent";
import { BotProjectsContext } from "./botProjectsContext";
import { BotReviewPill, BotSharedBoardPanel } from "./BotSharedBoardPanel";
import { ActiveTasksBar, providerLabel, TASK_STATUS_LABEL } from "./BotTaskTrace";
import { formatTime, type UnsentActions, UserMessageBubble } from "./BotUserMessage";
import { useBotWorkspaceChangeSync } from "./botPanelAutoOpen";
import { SummonLiveVisualStrip } from "./SummonLiveVisualStrip";
import {
  BotMonogram,
  MoreMenuTrigger,
  PrimaryButton,
  QuietButton,
  TextAction,
  Uno2TopBar,
} from "./uno2Layout";
import { BotShortcutHint } from "./BotShortcutHint";
import { tasksOfBot, useTaskApp } from "./useTaskApp";
import { BotLoadErrorCard } from "./BotLoadErrorCard";
import { useBotFind } from "./useBotFind";
import { useBotWorkspacePanel } from "./useBotWorkspacePanel";
import { useWorkspaceEnvironmentId } from "./WorkspaceComputerControls";

export { TASK_STATUS_LABEL } from "./BotTaskTrace";
export { memoryScopeLabel } from "./BotMemoryDrawer";

const STREAM_PAGE_SIZE = 50;

/**
 * The conversation keeps the newest words in view only while the person is
 * this close to the end (Misha 15.12: "когда я скроллю вверх, стриминг не
 * отбрасывал меня вниз"). Further up, nothing pulls them down.
 */
export const BOT_STICK_TO_END_PX = 80;

/** Far from the end, but it is the content that has grown: the view goes on following it. */
export function endMovedAway(at: {
  readonly distance: number;
  readonly contentChanged: boolean;
  readonly mode: string;
}): boolean {
  return at.mode === "following" && at.contentChanged && at.distance > BOT_STICK_TO_END_PX;
}

/** A reply being written: its words so far, any 2s interim update, and once landed, its id. */
interface LiveReply {
  readonly token: number;
  readonly startedAt: string;
  readonly step: number;
  readonly text: string;
  readonly interim: VoiceInterimUpdate | null;
  /** The finished reply's id: the live slot stays until that message is on screen. */
  readonly replyId: string | null;
}

/**
 * The live slot hides in the same render the finished reply appears in — never
 * a frame with neither (the list would shrink and jump) or both.
 */
export function liveReplyVisible(
  live: Pick<LiveReply, "replyId"> | null,
  messages: readonly Pick<BotMessage, "id">[],
): boolean {
  if (!live) return false;
  if (!live.replyId) return true;
  return !messages.some((message) => message.id === live.replyId);
}

function formatElapsedSeconds(elapsedSeconds: number): string {
  if (elapsedSeconds < 60) return `${elapsedSeconds}s`;
  const minutes = Math.floor(elapsedSeconds / 60);
  const seconds = elapsedSeconds % 60;
  return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
}

/** `Claude · 10:42` — the provider in plain words, never raw model ids or gateway slugs. */
export function formatMessageFootnote(msg: BotMessage): string {
  const time = formatTime(msg.created_at);
  if (!msg.route) return time;
  const provider = providerLabel(msg.route.provider, msg.route.model);
  return time ? `${provider} · ${time}` : provider;
}

/**
 * Where an answer came from when it was not the chosen plan (Misha 15.12):
 * "Answered by Uno AI · your plan is resting until 14:20". Null — nothing to say.
 */
export function messageFallbackLine(msg: Pick<BotMessage, "route">): string | null {
  const fallback = msg.route?.fallback;
  if (!fallback || fallback.mode !== "auto") return null;
  const until = /until\s+([0-9]{1,2}:[0-9]{2})/i.exec(fallback.reason ?? "")?.[1];
  return until
    ? `Answered by Uno AI · your plan is resting until ${until}`
    : "Answered by Uno AI · your plan couldn't answer";
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

// ── Live thinking indicator (v1 WorkingTimer cadence + reassurance) ──────────

function BotWorkingTimer(props: { readonly startedAt: string }) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1_000);
    return () => window.clearInterval(id);
  }, [props.startedAt]);
  const startedMs = Date.parse(props.startedAt);
  const elapsedSeconds = Number.isFinite(startedMs)
    ? Math.max(0, Math.floor((nowMs - startedMs) / 1_000))
    : 0;
  const reassurance = workingReassurance(elapsedSeconds);
  return (
    <>
      {formatElapsedSeconds(elapsedSeconds)}
      {reassurance ? ` · ${reassurance}` : null}
    </>
  );
}

export function BotThinkingIndicator(props: { readonly startedAt: string }) {
  return (
    <div
      className="flex min-w-0 shrink-0 items-center gap-2 text-xs text-muted-foreground"
      data-testid="bot-thinking-indicator"
      role="status"
    >
      <span className="inline-flex shrink-0 items-center gap-[3px]" aria-hidden>
        <span className="size-1.5 rounded-full bg-muted-foreground/45 animate-pulse" />
        <span className="size-1.5 rounded-full bg-muted-foreground/45 animate-pulse [animation-delay:200ms]" />
        <span className="size-1.5 rounded-full bg-muted-foreground/45 animate-pulse [animation-delay:400ms]" />
      </span>
      <span className="tabular-nums">
        Thinking · <BotWorkingTimer startedAt={props.startedAt} />
      </span>
    </div>
  );
}

// ── Messages ─────────────────────────────────────────────────────────────────

/** The newest attempt at this task: itself, or the one that was started again after it. */
export function latestAttempt(taskId: string, taskById: ReadonlyMap<string, BotTask>): string {
  for (const task of taskById.values()) {
    if (task.retry_of === taskId && task.id !== taskId) {
      // Each step is a later task, so the walk ends.
      return latestAttempt(task.id, taskById);
    }
  }
  return taskId;
}

function TaskLinks(props: {
  readonly message: BotMessage;
  readonly taskById: ReadonlyMap<string, BotTask>;
  readonly latestTaskMessageByTaskId?: ReadonlyMap<string, string>;
  readonly onOpenTask: (taskId: string) => void;
}) {
  const shownIn = props.latestTaskMessageByTaskId;
  const taskIds = (props.message.task_ids ?? [])
    .filter((taskId) => !shownIn || shownIn.get(taskId) === props.message.id)
    .flatMap((taskId) => {
      // Started again, the work goes on in a new task: a failure it got over is not news.
      const now = latestAttempt(taskId, props.taskById);
      return now !== taskId && shownIn?.has(now) ? [] : [now];
    });
  if (taskIds.length === 0) return null;
  return (
    <div className="mt-3 flex flex-wrap gap-2">
      {taskIds.map((taskId) => {
        const task = props.taskById.get(taskId);
        return (
          <button
            key={taskId}
            type="button"
            onClick={() => props.onOpenTask(taskId)}
            className="inline-flex max-w-full cursor-pointer items-center gap-2 rounded-lg border border-border px-2.5 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <ListChecksIcon className="size-3.5 shrink-0" />
            <span className="truncate text-foreground/85">{task?.title ?? "Task"}</span>
            {task ? <span className="shrink-0">· {TASK_STATUS_LABEL[task.status]}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

function MessageItem(props: {
  readonly message: BotMessage;
  readonly taskById: ReadonlyMap<string, BotTask>;
  readonly latestTaskMessageByTaskId?: ReadonlyMap<string, string>;
  readonly onOpenTask: (taskId: string) => void;
  readonly onChoose: (card: BotChoiceCard, option: BotChoiceOption) => Promise<void>;
  readonly onConfirmOnboarding?:
    | ((card: BotChoiceCard, instruction: string) => Promise<void>)
    | undefined;
  readonly onSendPrompt: BotPromptSender;
  readonly onOpenDoc: (docId: string) => void;
  readonly openDocId: string | null;
  readonly botId: string;
  readonly botOnboardingStatus?: string | null | undefined;
  /** The person's own line that didn't go out. */
  readonly notSent?: UnsentActions | undefined;
}) {
  const { message } = props;
  const navigate = useNavigate();
  const hasCards = Boolean(message.cards && message.cards.length > 0);
  const hasBlocks = Boolean(message.blocks && message.blocks.length > 0);
  const hasTaskLinks = Boolean(message.task_ids && message.task_ids.length > 0);

  if (message.sender === "user") {
    return <UserMessageBubble message={message} notSent={props.notSent} />;
  }

  const displayText = dedupeChoiceCardText(message.text, message.cards);

  // Bare system caption with no cards, blocks, or task links stays a quiet centered line.
  if (message.sender === "system" && !hasCards && !hasBlocks && !hasTaskLinks) {
    return (
      <div className="text-center text-xs text-muted-foreground">
        <BotMessageContent
          text={message.text}
          className="text-xs leading-5 text-muted-foreground [&>p]:my-0"
        />
      </div>
    );
  }

  // Blocks render before cards (BOT_WORKSPACE_CANVAS_SPEC §2.2).
  const extras = (
    <>
      {hasBlocks ? (
        <BotDynamicBlocks
          blocks={message.blocks ?? []}
          botId={props.botId}
          messageId={message.id}
          onSendPrompt={props.onSendPrompt}
          onOpenDoc={props.onOpenDoc}
          openDocId={props.openDocId}
        />
      ) : null}
      {hasCards ? (
        <BotCards
          cards={message.cards ?? []}
          messageText={message.text}
          botOnboardingStatus={props.botOnboardingStatus}
          taskById={props.taskById}
          onChoose={props.onChoose}
          onConfirmOnboarding={props.onConfirmOnboarding}
          onSendPrompt={props.onSendPrompt}
          onOpenBot={(id) => void navigate({ to: "/bots/$botId", params: { botId: id } })}
        />
      ) : null}
    </>
  );

  if (message.sender === "system") {
    // Strip legacy robotic `[Task done] Title: ` debug prefixes when rendering system notices.
    let systemText = displayText.replace(/^\[Task\s+[a-z_ -]+\]\s*/i, "").trim();
    const linkedTitles = (message.task_ids ?? [])
      .map((id) => props.taskById.get(id)?.title?.trim())
      .filter((t): t is string => Boolean(t));
    for (const title of linkedTitles) {
      if (systemText.startsWith(`${title}:`)) {
        systemText = systemText.slice(title.length + 1).trim();
        break;
      }
    }
    // Humanize raw mixed-language cancel logs ("отменено Cancelled by user: ... Branch: ...")
    if (/cancelled by user:/i.test(systemText)) {
      systemText = "Task cancelled";
    }
    return (
      <div data-testid={`bot-message-${message.id}`} data-message-id={message.id}>
        {systemText ? (
          <div className="mb-2 text-xs text-muted-foreground" data-thread-find-text>
            <BotMessageContent
              text={systemText}
              className="text-[13px] leading-6 text-muted-foreground"
            />
          </div>
        ) : null}
        {extras}
        <TaskLinks
          message={message}
          taskById={props.taskById}
          {...(props.latestTaskMessageByTaskId
            ? { latestTaskMessageByTaskId: props.latestTaskMessageByTaskId }
            : {})}
          onOpenTask={props.onOpenTask}
        />
      </div>
    );
  }

  const footnote = formatMessageFootnote(message);
  const fallbackLine = messageFallbackLine(message);
  return (
    <div
      className="group"
      data-testid={`bot-message-${message.id}`}
      data-message-id={message.id}
    >
      {displayText ? (
        <div {...{ [REPLY_QUOTE_SOURCE_ATTRIBUTE]: "true" }} data-thread-find-text>
          <BotMessageContent text={displayText} />
        </div>
      ) : null}
      {fallbackLine ? (
        <p data-testid="bot-message-fallback" className="mt-1 text-xs text-muted-foreground">
          {fallbackLine}
        </p>
      ) : null}
      <BotPersistedInterimTag message={message} taskById={props.taskById} />
      {extras}
      <TaskLinks
        message={message}
        taskById={props.taskById}
        {...(props.latestTaskMessageByTaskId
          ? { latestTaskMessageByTaskId: props.latestTaskMessageByTaskId }
          : {})}
        onOpenTask={props.onOpenTask}
      />
      {footnote || message.text.trim() ? (
        <div className="mt-1.5 flex items-center gap-1.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100">
          {footnote ? (
            <p data-testid="bot-message-route" className="text-xs text-muted-foreground">
              {footnote}
            </p>
          ) : null}
          {message.text.trim() ? (
            <MessageCopyButton text={message.text} size="icon-xs" variant="ghost" />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** Behind the `/_bots` proxy a 401 means the Work session ended — no key to type. */
function SessionEndedCard() {
  return (
    <div
      className="mx-auto mt-[14vh] flex max-w-[420px] flex-col items-center gap-3 text-center"
      data-testid="bot-session-ended"
    >
      <p className="text-[15px] text-foreground">Your session ended.</p>
      <p className="text-[13px] text-muted-foreground">Sign in again to reach your bots.</p>
      <PrimaryButton onClick={() => window.location.reload()}>Reload</PrimaryButton>
    </div>
  );
}

/** Nobody is signed in to Uno here (never, or the sign-in ran out): say so, once. */
function SignInToUnoCard(props: { readonly onSignIn: () => void }) {
  return (
    <div
      className="mx-auto mt-[14vh] flex max-w-[420px] flex-col items-center gap-3 text-center"
      data-testid="bot-sign-in-to-uno"
    >
      <p className="text-base text-foreground">Sign in to Uno to see your bots.</p>
      <PrimaryButton onClick={props.onSignIn}>Sign in</PrimaryButton>
    </div>
  );
}

// ── Screen ───────────────────────────────────────────────────────────────────

export function FluidBotView(props: {
  readonly botId?: string | undefined;
  /** Open this doc in the right panel once the bot is ready (`?doc=`). */
  readonly initialDocId?: string | undefined;
  /** Prefill the composer once the bot is ready (`?draft=`). */
  readonly initialDraft?: string | undefined;
  /** Open and focus this task's trace once the bot is ready (`?task=`). */
  readonly initialTaskId?: string | undefined;
  /** `initialDocId` / `initialDraft` / `initialTaskId` were used: clear them from the address. */
  readonly onInitialSearchConsumed?: (() => void) | undefined;
  /** Open with the settings sheet open (`/bots/$botId/settings`), on that part. */
  readonly initialSettings?: BotSettingsPart | "main" | undefined;
  /** The sheet opened by the address was closed: back to the conversation's address. */
  readonly onSettingsClosed?: (() => void) | undefined;
}) {
  const navigate = useNavigate();
  const sidebar = useOptionalSidebar();
  const sidebarVisible = sidebar ? (sidebar.isMobile ? sidebar.openMobile : sidebar.open) : false;

  const {
    bots,
    isLoading,
    isError,
    isFetching,
    error: botsError,
    connecting,
    signInNeeded,
    authRequired,
    keyRejected,
    baseUrl,
    mode,
    hasApiKey,
  } = useFluidBots();
  const { reload } = useFluidBotsAccessKey();
  const viaProxy = isProxyBotsBaseUrl(baseUrl);
  const showingSamples = Boolean(baseUrl) && mode === "demo" && !isLoading && !isError;

  const activeBot: BotProfile | null = useMemo(() => {
    const requested = props.botId ? bots.find((bot) => bot.id === props.botId) : undefined;
    if (requested) return requested;
    const fallbackId = resolveDefaultBotId(bots, readLastBotId());
    return bots.find((bot) => bot.id === fallbackId) ?? null;
  }, [bots, props.botId]);
  const botId = activeBot?.id ?? null;

  useEffect(() => {
    if (botId) writeLastBotId(botId);
  }, [botId]);

  // Subscribe to queued-reply waiting state (survives Home → Bot navigation, 120s cap).
  const awaitingReply = useSyncExternalStore(
    subscribeBotAwaitingReply,
    () => getBotAwaitingReply(botId),
    () => getBotAwaitingReply(botId),
  );

  const [inFlightCount, setInFlightCount] = useState(0);
  const inFlightCountRef = useRef(0);
  const [inFlightStartedAt, setInFlightStartedAt] = useState<string | null>(null);
  const [optimisticMessages, setOptimisticMessages] = useState<readonly OptimisticUserMessage[]>(
    [],
  );
  const optimisticNonceRef = useRef(0);
  const resentIdsRef = useRef(new Set<string>());
  const [olderMessages, setOlderMessages] = useState<readonly BotMessage[]>([]);
  const [hasMoreEarlier, setHasMoreEarlier] = useState(true);
  const [loadingEarlier, setLoadingEarlier] = useState(false);

  const isThinking = inFlightCount > 0 || awaitingReply !== null;
  const thinkingStartedAt = awaitingReply?.startedAt ?? inFlightStartedAt;

  const streamQuery = useBotStream(botId, { fastPoll: isThinking });
  const queryClient = useQueryClient();
  const tasksQuery = useBotTasks(botId);
  const burstsQuery = useBotBursts(botId);
  const onboardingActions = useBotOnboardingActions(botId);
  const computers = useConnectedComputers();
  const { sendMessage, steerTask } = useBotMutations();
  const { closeOrCancelBurst } = useBurstActions();
  const workspaceEnvironmentId = useWorkspaceEnvironmentId();
  const envProjectById = useStore(
    (state) => selectEnvironmentState(state, workspaceEnvironmentId).projectById,
  );
  const activeBotProjectCwd = useMemo(
    () => resolveBotProjectCwd(activeBot, workspaceEnvironmentId, Object.values(envProjectById)),
    [activeBot, envProjectById, workspaceEnvironmentId],
  );
  const reviewOpen = useBotReviewPanelStore((state) => state.open);
  const openedPaneWithReview = useBotReviewPanelStore((state) => state.openedPaneWithReview);
  const openReview = useBotReviewPanelStore((state) => state.openReview);
  const openTaskPage = useBotReviewPanelStore((state) => state.openTask);
  const closeReview = useBotReviewPanelStore((state) => state.closeReview);

  const liveStreamMessages = useMemo(
    () => streamQuery.data?.messages ?? [],
    [streamQuery.data?.messages],
  );
  const serverMessages = useMemo(
    () => mergeMessagePages(olderMessages, liveStreamMessages),
    [olderMessages, liveStreamMessages],
  );
  const { messages: displayMessages, unresolved: unresolvedOptimistic } = useMemo(
    () => mergeStreamWithOptimistic(serverMessages, optimisticMessages),
    [serverMessages, optimisticMessages],
  );

  const panel = useBotWorkspacePanel({
    botId,
    environmentId: workspaceEnvironmentId,
    messages: streamQuery.data?.messages,
  });

  const [draft, setDraftState] = useState(() => readBotDraft(botId));
  const [quotes, setQuotes] = useState<readonly ChatQuote[]>([]);
  const [composerFocusNonce, setComposerFocusNonce] = useState(0);
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(props.initialSettings !== undefined);
  const [accessKeyOpen, setAccessKeyOpen] = useState(false);
  const [focusChatMode, setFocusChatMode] = useState<ChatDockMode>("peek");
  const [focusDockEl, setFocusDockEl] = useState<HTMLDivElement | null>(null);

  const [timelineFollow] = useState(createTimelineFollowController);
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  const streamInnerRef = useRef<HTMLDivElement | null>(null);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const lastScrollTopRef = useRef(0);
  const lastContentHeightRef = useRef(0);
  const [liveReply, setLiveReply] = useState<LiveReply | null>(null);
  const liveTokenRef = useRef(0);
  const pendingDeltasRef = useRef<{ step: number; delta: string }[]>([]);
  const deltaFrameRef = useRef<number | null>(null);

  const setDraft = useCallback(
    (next: string) => {
      setDraftState(next);
      writeBotDraft(botId, next);
    },
    [botId],
  );

  // Switch bot cleanly: restore per-bot draft, reset transient UI & pagination state.
  useEffect(() => {
    setDraftState(readBotDraft(botId));
    setQuotes([]);
    setMemoryOpen(false);
    setOptimisticMessages(readUnsentMessages(botId));
    setOlderMessages([]);
    setHasMoreEarlier(true);
    setLoadingEarlier(false);
    setInFlightCount(0);
    inFlightCountRef.current = 0;
    setInFlightStartedAt(null);
    setLiveReply(null);
    pendingDeltasRef.current = [];
    setFocusChatMode("peek");
    timelineFollow.followEnd();
  }, [botId, timelineFollow]);

  // Expire awaiting-reply indicator automatically after the 120s timeout window.
  useEffect(() => {
    if (!botId || !awaitingReply) return;
    const remaining = awaitingReply.expiresAtMs - Date.now();
    if (remaining <= 0) {
      clearBotAwaitingReply(botId);
      return;
    }
    const timer = window.setTimeout(() => clearBotAwaitingReply(botId), remaining);
    return () => window.clearTimeout(timer);
  }, [botId, awaitingReply]);

  // Clear awaiting-reply as soon as a newer bot reply arrives in the stream.
  useEffect(() => {
    if (!botId || !awaitingReply) return;
    if (maxBotMessageSeq(liveStreamMessages) > awaitingReply.baselineBotSeq) {
      clearBotAwaitingReply(botId);
    }
  }, [botId, awaitingReply, liveStreamMessages]);

  // Prune optimistic entries that have landed in the server stream.
  useEffect(() => {
    if (unresolvedOptimistic.length < optimisticMessages.length) {
      // One said to be "not sent" arrived after all.
      for (const item of optimisticMessages) {
        if (botId && item.notSent && !unresolvedOptimistic.includes(item)) {
          dropUnsentMessage(botId, item.id);
        }
      }
      setOptimisticMessages(unresolvedOptimistic);
    }
  }, [botId, optimisticMessages, unresolvedOptimistic]);
  const unsentIds = useMemo(
    () => new Set(optimisticMessages.filter((item) => item.notSent).map((item) => item.id)),
    [optimisticMessages],
  );

  // The bot changed the sidebar, Home or look: morph them live.
  useBotWorkspaceChangeSync({
    botId,
    messages: streamQuery.data?.messages,
    onWorkspaceChange: () => void refreshWorkspaceUI(),
  });

  // `?draft=` / `?doc=` / `?task=`: after the bot switch reset above, so state survives it.
  const { initialDraft, initialDocId, initialTaskId, onInitialSearchConsumed } = props;
  const consumeInitialSearch = useEffectEvent(() => onInitialSearchConsumed?.());
  useEffect(() => {
    if (!botId || !initialDraft) return;
    setDraftState(initialDraft);
    writeBotDraft(botId, initialDraft);
    consumeInitialSearch();
  }, [botId, initialDraft]);
  const openInitialDoc = useEffectEvent((docId: string) => void panel.openDoc(docId, "person"));
  useEffect(() => {
    if (!botId || !initialDocId || !panel.available) return;
    openInitialDoc(initialDocId);
    consumeInitialSearch();
  }, [botId, initialDocId, panel.available]);
  const openInitialTask = useEffectEvent((taskId: string) => openTask(taskId));
  useEffect(() => {
    if (!botId || !initialTaskId) return;
    openInitialTask(initialTaskId);
    consumeInitialSearch();
  }, [botId, initialTaskId]);

  const allTasks = useMemo(
    () => tasksQuery.data ?? streamQuery.data?.active_tasks ?? [],
    [streamQuery.data?.active_tasks, tasksQuery.data],
  );
  const allBursts = useMemo(() => {
    const byId = new Map<string, BotBurst>();
    for (const burst of burstsQuery.data ?? []) byId.set(burst.id, burst);
    for (const burst of streamQuery.data?.bursts ?? []) byId.set(burst.id, burst);
    return [...byId.values()];
  }, [burstsQuery.data, streamQuery.data?.bursts]);
  const activeTasks = useMemo(() => allTasks.filter(isActiveBotTask), [allTasks]);
  const finishedTasks = useMemo(
    () => allTasks.filter((task) => !isActiveBotTask(task)),
    [allTasks],
  );
  const taskById = useMemo(
    () => new Map(allTasks.map((task) => [task.id, task] as const)),
    [allTasks],
  );

  // Tasks whose unanswered choice card is already shown in the latest non-user message:
  // keep ActiveTasksBar calm instead of auto-expanding a duplicate question/buttons box.
  const inlineChoiceTaskIds = useMemo(() => {
    const ids = new Set<string>();
    const latestNonUser = displayMessages.findLast((msg) => msg.sender !== "user");
    if (!latestNonUser?.cards) return ids;
    for (const card of latestNonUser.cards) {
      if (card.kind === "choice" && card.task_id && !card.selected && !card.closed) {
        ids.add(card.task_id);
      }
    }
    return ids;
  }, [displayMessages]);

  // ── Timeline follow (v1 timelineFollow + ResizeObserver) ───────────────────

  // Instant, never smooth: a smooth scroll passes "far from the end" on its
  // way down, which reads as the person scrolling away.
  const pinToEnd = useCallback((el: HTMLDivElement) => {
    el.scrollTop = el.scrollHeight;
    lastScrollTopRef.current = el.scrollTop;
    lastContentHeightRef.current = el.scrollHeight;
  }, []);
  const scrollToEnd = useCallback(() => {
    timelineFollow.followEnd();
    setShowScrollToBottom(false);
    if (scrollEl) pinToEnd(scrollEl);
  }, [pinToEnd, scrollEl, timelineFollow]);

  // Reader navigation (wheel, touch, scrollbar, keyboard) lets go of follow.
  useEffect(() => {
    if (!scrollEl) return;
    return listenTimelineNavigation(scrollEl, (navigation) => {
      if (timelineFollow.get().mode !== "following") return;
      const releases = navigationReleasesFollow(navigation, {
        contentScrollsUp: scrollEl.scrollHeight - scrollEl.clientHeight > 1,
        awayFromEnd: !isNearEnd(scrollEl),
      });
      if (releases) timelineFollow.dispatch({ type: "navigated" });
    });
  }, [scrollEl, timelineFollow]);

  // Any way the person moves away (wheel, scrollbar, selecting text, keys)
  // lets go once they are more than BOT_STICK_TO_END_PX from the end; only
  // moving back down near it takes follow back. The event of our own pin comes a
  // frame later: if another answer has landed by then (the cards of several tasks
  // and the bot's words come one after another), the end moved, not the person.
  const handleStreamScroll = useCallback(() => {
    if (!scrollEl) return;
    const distance = distanceFromEnd(scrollEl);
    const contentChanged = scrollEl.scrollHeight !== lastContentHeightRef.current;
    lastContentHeightRef.current = scrollEl.scrollHeight;
    if (endMovedAway({ distance, contentChanged, mode: timelineFollow.get().mode })) {
      pinToEnd(scrollEl);
      return;
    }
    const movedDown = scrollEl.scrollTop > lastScrollTopRef.current + 0.5;
    lastScrollTopRef.current = scrollEl.scrollTop;
    if (distance > BOT_STICK_TO_END_PX) {
      timelineFollow.release();
    } else if (timelineFollow.get().mode !== "following" && (movedDown || distance <= 1)) {
      timelineFollow.followEnd();
    }
    setShowScrollToBottom(
      distance > BOT_STICK_TO_END_PX && scrollEl.scrollHeight - scrollEl.clientHeight > 80,
    );
  }, [pinToEnd, scrollEl, timelineFollow]);

  const polledInterim = streamQuery.data?.live_interim ?? null;
  const lastMessage = displayMessages.at(-1);
  const tailKey = `${botId ?? ""}:${lastMessage?.id ?? ""}:${lastMessage?.seq ?? 0}:${unresolvedOptimistic.length}`;

  useEffect(() => {
    if (!scrollEl) return;
    if (timelineFollow.get().mode !== "following") return;
    pinToEnd(scrollEl);
  }, [pinToEnd, scrollEl, tailKey, timelineFollow]);

  // Keep bottom pinned as Shiki, Mermaid, images or HtmlRenderDocument resize while following.
  useEffect(() => {
    const inner = streamInnerRef.current;
    if (!scrollEl || !inner || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (timelineFollow.get().mode === "following") {
        pinToEnd(scrollEl);
      } else {
        setShowScrollToBottom(distanceFromEnd(scrollEl) > BOT_STICK_TO_END_PX);
      }
    });
    observer.observe(inner);
    return () => observer.disconnect();
  }, [pinToEnd, scrollEl, timelineFollow]);

  // ── Pagination: load earlier messages preserving scroll position ───────────

  const loadEarlier = async () => {
    if (!botId || loadingEarlier || serverMessages.length === 0) return;
    const firstSeq = serverMessages[0]?.seq;
    if (firstSeq === undefined) return;
    setLoadingEarlier(true);
    timelineFollow.release();
    const prevScrollHeight = scrollEl?.scrollHeight ?? 0;
    const prevScrollTop = scrollEl?.scrollTop ?? 0;
    try {
      const page = await getSharedFluidBotsClient().getStream(botId, {
        limit: STREAM_PAGE_SIZE,
        before: firstSeq,
      });
      if (page.messages.length < STREAM_PAGE_SIZE) {
        setHasMoreEarlier(false);
      }
      if (page.messages.length > 0) {
        setOlderMessages((prev) => mergeMessagePages(page.messages, prev));
        requestAnimationFrame(() => {
          if (!scrollEl) return;
          const delta = scrollEl.scrollHeight - prevScrollHeight;
          if (delta > 0) scrollEl.scrollTop = prevScrollTop + delta;
        });
      }
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Couldn't load earlier messages",
        description: errorText(error),
      });
    } finally {
      setLoadingEarlier(false);
    }
  };

  const find = useBotFind({
    botId,
    container: scrollEl,
    messages: displayMessages,
    hasEarlier: hasMoreEarlier && serverMessages.length >= STREAM_PAGE_SIZE,
    loadingEarlier,
    loadEarlier: () => void loadEarlier(),
  });

  // ── Sending, steering, quoting ─────────────────────────────────────────────

  const addOptimisticUserMessage = (
    text: string,
    again?: OptimisticUserMessage,
  ): OptimisticUserMessage => {
    // The same message once more: its place, its time and its history stay.
    if (again) {
      const { notSent: _notSent, reason: _reason, leftAt: _leftAt, ...entry } = again;
      setOptimisticMessages((prev) => [...prev.filter((item) => item.id !== entry.id), entry]);
      return entry;
    }
    optimisticNonceRef.current += 1;
    const id = `optimistic_${Date.now()}_${optimisticNonceRef.current}`;
    const entry: OptimisticUserMessage = {
      id,
      text,
      created_at: new Date().toISOString(),
      baselineMaxSeq: streamQuery.data ? maxMessageSeq(serverMessages) : null,
    };
    setOptimisticMessages((prev) => [...prev, entry]);
    return entry;
  };

  const patchOptimistic = (id: string, patch: Partial<OptimisticUserMessage>) =>
    setOptimisticMessages((prev) =>
      prev.map((item) => (item.id === id ? { ...item, ...patch } : item)),
    );

  const removeOptimisticUserMessage = (id: string) => {
    setOptimisticMessages((prev) => prev.filter((item) => item.id !== id));
  };

  const dispatchMessage = async (
    message: OutgoingBotMessage,
    options?: {
      readonly cardId?: string | undefined;
      readonly displayText?: string | undefined;
      readonly restoreDraftOnError?: string | undefined;
      /** Didn't go out: it stays in the chat as "Not sent" with Send again. */
      readonly keepUnsent?: boolean | undefined;
      readonly restoreQuotesOnError?: readonly ChatQuote[] | undefined;
      /** This message didn't go out before: the same line goes again. */
      readonly again?: OptimisticUserMessage | undefined;
      /** A failure is not worth a word to the person. */
      readonly quiet?: boolean | undefined;
      /** Instead of the tab on screen (the instant layer's "already done" note). */
      readonly activePanel?: BotActivePanelContext | null | undefined;
    },
  ): Promise<boolean> => {
    const preview = outgoingPreview(message);
    if (!botId || !preview) return false;
    let text: string | null = typeof message === "string" ? preview : null;
    const targetBotId = botId;
    const baselineBotSeq = maxBotMessageSeq(liveStreamMessages);
    const optimistic = addOptimisticUserMessage(
      options?.displayText?.trim() || preview,
      options?.again,
    );
    const startedAt = new Date().toISOString();
    inFlightCountRef.current += 1;
    setInFlightCount(inFlightCountRef.current);
    setInFlightStartedAt((prev) => prev ?? startedAt);
    // The person's line and "the bot is on it" show at once, in this frame.
    liveTokenRef.current += 1;
    const token = liveTokenRef.current;
    pendingDeltasRef.current = [];
    setLiveReply({ token, startedAt, step: 0, text: "", interim: null, replyId: null });
    timelineFollow.followEnd();
    if (scrollEl) scrollEl.scrollTop = scrollEl.scrollHeight;

    // Words come many per frame: one render per frame.
    const flushDeltas = () => {
      deltaFrameRef.current = null;
      const pending = pendingDeltasRef.current;
      if (pending.length === 0) return;
      pendingDeltasRef.current = [];
      setLiveReply((prev) => {
        if (!prev || prev.token !== token) return prev;
        let next: { step: number; text: string } = prev;
        for (const item of pending) next = appendLiveReply(next, item.step, item.delta);
        return { ...prev, step: next.step, text: next.text };
      });
    };
    const onDelta = (step: number, delta: string) => {
      if (liveTokenRef.current !== token) return;
      pendingDeltasRef.current.push({ step, delta });
      if (deltaFrameRef.current === null) {
        deltaFrameRef.current =
          typeof requestAnimationFrame === "function"
            ? requestAnimationFrame(flushDeltas)
            : (setTimeout(flushDeltas, 16) as unknown as number);
      }
    };
    const onInterim = (interim: VoiceInterimUpdate) => {
      if (liveTokenRef.current !== token) return;
      setLiveReply((prev) => (prev && prev.token === token ? { ...prev, interim } : prev));
    };
    const endLive = (replyId: string | null) => {
      flushDeltas();
      setLiveReply((prev) => {
        if (!prev || prev.token !== token) return prev;
        return replyId ? { ...prev, replyId } : null;
      });
    };

    let activePanel = options?.activePanel ?? panel.activePanel;
    try {
      if (typeof message !== "string") {
        const typed = message.typed?.trim();
        if (typed) keepWhileSending(targetBotId, { ...optimistic, text: typed, retry: false });
        try {
          text = (await message.text)?.trim() || null;
        } finally {
          dropUnsentMessage(targetBotId, optimistic.id);
        }
        if (text === null) {
          endLive(null);
          removeOptimisticUserMessage(optimistic.id);
          return true;
        }
        patchOptimistic(optimistic.id, { text });
        activePanel = (await message.seen?.catch(() => undefined)) ?? activePanel;
      }
      // Written down until the bot has it: a reload must not lose the words.
      if (options?.keepUnsent) {
        keepWhileSending(targetBotId, { ...optimistic, text: text ?? preview, retry: true });
        // Offline the request would hang in silence: say it now, send it when the network is back.
        if (globalThis.navigator?.onLine === false) throw new TypeError("offline");
      }
      const res = await sendMessage.mutateAsync({
        botId: targetBotId,
        input: {
          text: text ?? preview,
          sent_id: optimistic.id,
          ...(options?.cardId ? { card_id: options.cardId } : {}),
          ui_can: [CREATE_BOT_CARD],
          ...(activePanel ? { active_panel: activePanel } : {}),
        },
        onDelta,
        onInterim,
      });
      dropUnsentMessage(targetBotId, optimistic.id);
      patchOptimistic(optimistic.id, { landedId: res.user_message?.id });
      endLive(res.reply?.id ?? null);
      if (res.drain_scheduled?.scheduled === true) {
        markBotAwaitingReply(targetBotId, {
          baselineBotSeq: Math.max(baselineBotSeq, res.reply?.seq ?? 0),
          startedAt,
        });
      } else if ((res.queued === true || res.reply === null) && res.mode !== "no_reply") {
        markBotAwaitingReply(targetBotId, { baselineBotSeq, startedAt });
      } else if (res.mode === "no_reply" || inFlightCountRef.current <= 1) {
        clearBotAwaitingReply(targetBotId);
      }
      return true;
    } catch (error) {
      endLive(null);
      // The answer was lost, the message may not be: look before saying "not sent".
      if (text !== null) {
        const stream = await getSharedFluidBotsClient()
          .getStream(targetBotId, { limit: 50 })
          .catch(() => null);
        if (stream && messageLanded(stream.messages, { ...optimistic, text }, options?.displayText)) {
          dropUnsentMessage(targetBotId, optimistic.id);
          queryClient.setQueryData(uno2QueryKeys.botStream(targetBotId), stream);
          if (maxBotMessageSeq(stream.messages) <= baselineBotSeq) {
            markBotAwaitingReply(targetBotId, { baselineBotSeq, startedAt });
          }
          return true;
        }
      }
      if (options?.keepUnsent && text !== null) {
        const retry = isWorthResending(error);
        const unsent = {
          ...optimistic,
          text,
          notSent: true as const,
          retry,
          reason: retry ? undefined : unsentReason(error),
        };
        // Its chat isn't on screen by now, so the line isn't either: say it.
        if (!keepUnsentMessage(targetBotId, unsent)) {
          toastManager.add({
            type: "error",
            title: "Message not sent",
            description: "It waits in that bot's chat.",
          });
        }
        return true;
      }
      removeOptimisticUserMessage(optimistic.id);
      const draftBack = options?.restoreDraftOnError;
      if (draftBack) {
        setDraftState((current) => {
          if (current.trim().length > 0) return current;
          writeBotDraft(targetBotId, draftBack);
          return draftBack;
        });
      }
      if (options?.restoreQuotesOnError && options.restoreQuotesOnError.length > 0) {
        setQuotes((current) => (current.length === 0 ? options.restoreQuotesOnError! : current));
      }
      if (!options?.quiet) {
        toastManager.add({ type: "error", title: "Message not sent", description: errorText(error) });
      }
      return false;
    } finally {
      inFlightCountRef.current = Math.max(0, inFlightCountRef.current - 1);
      setInFlightCount(inFlightCountRef.current);
      if (inFlightCountRef.current === 0) setInFlightStartedAt(null);
    }
  };

  const send = async (message: OutgoingBotMessage): Promise<boolean> => {
    const previousDraft = draft;
    const previousQuotes = quotes;
    setDraft("");
    setQuotes([]);
    return dispatchMessage(message, {
      restoreDraftOnError: previousDraft,
      restoreQuotesOnError: previousQuotes,
      keepUnsent: true,
    });
  };

  const discardUnsent = (id: string) => {
    if (botId) dropUnsentMessage(botId, id);
    removeOptimisticUserMessage(id);
  };
  const sendAgain = (id: string) => {
    const unsent = optimisticMessages.find((item) => item.id === id && item.notSent);
    // Two quick clicks are one message.
    if (!botId || !unsent || resentIdsRef.current.has(id)) return;
    resentIdsRef.current.add(id);
    void dispatchMessage(unsent.text, { keepUnsent: true, again: unsent }).finally(() =>
      resentIdsRef.current.delete(id),
    );
  };
  // The connection is back: what waited here goes out from here, with its live answer.
  const resendRef = useRef(sendAgain);
  resendRef.current = sendAgain;
  useEffect(
    () => (botId ? registerChatResend(botId, (id) => resendRef.current(id)) : undefined),
    [botId],
  );

  // Also one sent before the person looked elsewhere and came back.
  useEffect(() => {
    if (!botId) return;
    return watchUnsentMessages(botId, (message) =>
      setOptimisticMessages((prev) => [
        ...prev.filter((item) => item.id !== message.id),
        message,
      ]),
    );
  }, [botId]);

  // The instant layer (voice commands, dictation's "Uno, …") speaks through this chat.
  const dispatchRef = useRef(dispatchMessage);
  dispatchRef.current = dispatchMessage;
  useEffect(() => {
    if (!botId) return;
    return registerBrainSender(botId, (message) =>
      dispatchRef.current(message.text, { activePanel: message.activePanel ?? null }),
    );
  }, [botId]);

  // A message typed on Home: this chat was opened to send it.
  useEffect(() => {
    if (!botId) return;
    for (const message of takeHomeMessages(botId)) {
      void dispatchRef.current(message, { keepUnsent: true });
    }
  }, [botId]);

  const steer = async (taskId: string, text: string) => {
    if (!botId) return;
    await steerTask.mutateAsync({ botId, taskId, input: { text } });
  };

  const stopTask = async (task: BotTask) => {
    if (!botId) return;
    try {
      await steerTask.mutateAsync({
        botId,
        taskId: task.id,
        input: { text: "Stopped by you", cancel: true },
      });
      toastManager.add({ type: "info", title: `Stopped “${task.title}”` });
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Couldn't stop task",
        description: errorText(error),
      });
    }
  };

  const choose = async (card: BotChoiceCard, option: BotChoiceOption) => {
    const answer = choiceAnswer(option);
    if (card.task_id) {
      const { id: optimisticId } = addOptimisticUserMessage(option.label.trim() || answer);
      timelineFollow.followEnd();
      if (scrollEl) scrollEl.scrollTop = scrollEl.scrollHeight;
      try {
        await steer(card.task_id, answer);
      } catch (error) {
        removeOptimisticUserMessage(optimisticId);
        toastManager.add({
          type: "error",
          title: "Answer not sent",
          description: errorText(error),
        });
        throw error;
      }
      return;
    }
    const ok = await dispatchMessage(answer, {
      cardId: card.id,
      displayText: option.label,
      // The bot is already made by then: "Message not sent" would read as if it weren't.
      quiet: card.meta?.kind === CREATE_BOT_CARD && answer === CREATE_BOT_CARD,
    });
    if (!ok) {
      throw new Error("Answer not sent");
    }
    const kind = card.meta?.kind;
    if (kind === "confirm_schedule" || kind === "pause_schedule") {
      void queryClient.invalidateQueries({ queryKey: uno2QueryKeys.allBotSchedules });
      void queryClient.invalidateQueries({ queryKey: humanTasksQueryKeys.list() });
      if (botId) {
        void queryClient.invalidateQueries({ queryKey: uno2QueryKeys.botSchedules(botId) });
        void queryClient.invalidateQueries({ queryKey: humanTasksQueryKeys.list(botId) });
      }
    }
    if (kind === "grant_secrets" && botId) {
      void queryClient.invalidateQueries({ queryKey: uno2QueryKeys.bots });
      void queryClient.invalidateQueries({ queryKey: humanTasksQueryKeys.botSecrets(botId) });
      if (card.meta?.project) {
        void queryClient.invalidateQueries({
          queryKey: humanTasksQueryKeys.projectSecretsAccess(card.meta.project),
        });
      }
    }
  };

  /** A button in a card or block answers for the person: the prompt goes as their message. */
  const sendPrompt: BotPromptSender = async (text) => {
    const ok = await dispatchMessage(text);
    if (!ok) throw new Error("Message not sent");
  };

  /** Save/Edit card at the end of onboarding: saves instruction via POST /v1/bots/{id}/onboarding/confirm. */
  const confirmOnboarding = async (_card: BotChoiceCard, instruction: string) => {
    const trimmed = instruction.trim();
    try {
      await onboardingActions.confirm.mutateAsync(trimmed ? { instruction: trimmed } : {});
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Instructions not saved",
        description: errorText(error),
      });
      throw error;
    }
  };

  const handleQuote = (quote: { text: string; comment: string }) => {
    const next: ChatQuote = {
      id: `quote_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      text: quote.text,
      comment: quote.comment,
      page: null,
    };
    setQuotes((prev) => [...prev, next]);
    setComposerFocusNonce((n) => n + 1);
  };

  const handleQuoteAndSend = (quote: { text: string; comment: string }) => {
    const payload = appendQuotesToPrompt("", [
      { id: "quote_immediate", text: quote.text, comment: quote.comment, page: null },
    ]);
    void dispatchMessage(payload, { keepUnsent: true });
  };

  const openDoc = (docId: string) => void panel.openDoc(docId, "person");

  /** Tasks open in the right panel: the list, or one task with its result. */
  const showInPanel = (show: (options: { readonly openedPane: boolean }) => void) => {
    const wasClosed = panel.available && !panel.open;
    if (wasClosed) panel.setOpen(true);
    show({ openedPane: wasClosed });
  };
  const openTask = (taskId: string) => {
    if (botId) showInPanel((options) => openTaskPage({ botId, taskId }, options));
  };

  // A sheet over the conversation, not another screen: × / Esc and you're back.
  // Close the right panel first and defer opening past the closing Menu's
  // click/mouseup/focus-restore turn so Base UI's Dialog useDismiss never
  // immediately dismisses the sheet on the very click that triggered it.
  const openSettingsTimerRef = useRef<number | null>(null);
  useEffect(() => {
    return () => {
      if (openSettingsTimerRef.current !== null) {
        window.clearTimeout(openSettingsTimerRef.current);
      }
    };
  }, []);
  const openSettings = () => {
    if (reviewOpen) closeReview();
    if (panel.open) panel.setOpen(false);
    if (openSettingsTimerRef.current !== null) {
      window.clearTimeout(openSettingsTimerRef.current);
    }
    openSettingsTimerRef.current = window.setTimeout(() => {
      openSettingsTimerRef.current = null;
      setSettingsOpen(true);
    }, 0);
  };
  // Settings and Memory take the right side: close the panel and review overlay so they never collide.
  const closePanelForOverlay = useEffectEvent(() => {
    if (reviewOpen) closeReview();
    if (panel.open) panel.setOpen(false);
  });
  useEffect(() => {
    if (settingsOpen || memoryOpen) closePanelForOverlay();
  }, [settingsOpen, memoryOpen]);
  const changeSettingsOpen = (open: boolean) => {
    setSettingsOpen(open);
    if (!open) props.onSettingsClosed?.();
  };

  const pickStarter = (prompt: string) => {
    setDraft(prompt);
    setComposerFocusNonce((n) => n + 1);
  };

  // ── Prompt history & FullscreenChatDock state ──────────────────────────────

  const promptHistoryMessages = useMemo<readonly ComposerPromptHistoryMessage[]>(
    () =>
      displayMessages.map((msg) => ({
        id: msg.id,
        role: msg.sender === "user" ? "user" : "assistant",
        text: msg.text,
      })),
    [displayMessages],
  );

  const latestTaskMessageByTaskId = useMemo(() => {
    const map = new Map<string, string>();
    for (const msg of displayMessages) {
      // The person's own words may carry the task they started; its link is on the bot's line.
      if (msg.sender === "user") continue;
      for (const id of msg.task_ids ?? []) map.set(id, msg.id);
    }
    return map;
  }, [displayMessages]);

  // The reply being written: "Thinking" or the 2s interim status + ETA while
  // slow tools run, then the streamed words, then the persisted reply.
  const showLive = liveReplyVisible(liveReply, displayMessages);
  const liveStartedAt = showLive
    ? liveReply!.startedAt
    : (thinkingStartedAt ?? polledInterim?.at ?? null);
  const livePresentation = resolveLiveReplyPresentation({
    liveStep: showLive ? liveReply!.step : 0,
    liveText: showLive ? liveReply!.text : "",
    sseInterim: showLive ? liveReply!.interim : null,
    polledInterim,
  });
  const showLiveSlot = (showLive || isThinking || polledInterim !== null) && Boolean(botId);
  // Only the reply's own words go into the conversation. "Thinking" and what the
  // bot is doing stand in the quiet line under the message box: coming and
  // going in the conversation they moved the text being read.
  const liveSlot =
    showLiveSlot && botId && livePresentation.kind === "streamed" ? (
      <div key="bot-live-reply" data-testid="bot-live-reply">
        <MessageItem
          message={{
            seq: Number.MAX_SAFE_INTEGER,
            id: "live-reply",
            sender: "bot",
            text: livePresentation.text,
            created_at: liveStartedAt ?? new Date().toISOString(),
          }}
          taskById={taskById}
          onOpenTask={openTask}
          onChoose={choose}
          onSendPrompt={sendPrompt}
          onOpenDoc={openDoc}
          openDocId={panel.openDocId}
          botId={botId}
        />
      </div>
    ) : null;
  const liveStatus =
    streamQuery.isError && displayMessages.length > 0 ? (
      <span className="flex min-w-0 items-center gap-1.5" data-testid="bot-stream-refresh-error">
        <span className="truncate">Couldn't refresh messages.</span>
        <TextAction
          disabled={streamQuery.isFetching}
          onClick={() => void streamQuery.refetch()}
          className="shrink-0"
        >
          Retry
        </TextAction>
      </span>
    ) : !showLiveSlot ? null : livePresentation.kind === "interim" ? (
      <BotInterimStatusLine interim={livePresentation.interim} />
    ) : livePresentation.kind === "thinking" && liveStartedAt ? (
      <BotThinkingIndicator startedAt={liveStartedAt} />
    ) : null;

  // A finished reply that never reached the list (its page was not loaded): let go.
  useEffect(() => {
    if (!liveReply?.replyId) return;
    const timer = window.setTimeout(
      () => setLiveReply((prev) => (prev?.token === liveReply.token ? null : prev)),
      5_000,
    );
    return () => window.clearTimeout(timer);
  }, [liveReply?.replyId, liveReply?.token]);

  const ready = Boolean(activeBot) && !authRequired;
  const { sections: taskSections } = tasksOfBot(useTaskApp(ready), botId ?? null);
  // What was said here and became no task is kept in Later.
  useCaptureLater(ready ? botId : null, streamQuery.data?.messages);
  const toggleReviewBoard = () => {
    if (!reviewOpen) return showInPanel(openReview);
    closeReview();
    if (panel.available && openedPaneWithReview) panel.setOpen(false);
  };

  // If review/deliverables overlay was requested before entering this bot view
  // (e.g. from Home's "While you were away" strip), ensure the right panel opens.
  useEffect(() => {
    if (ready && reviewOpen && panel.available && !panel.open) {
      panel.setOpen(true);
    }
  }, [panel, ready, reviewOpen]);
  // The bot's docs are listed inside the right panel (its launcher), not in the top bar.
  useRegisterBotPanelDocs({
    botId: ready && activeBot && panel.available ? activeBot.id : null,
    openDocId: panel.openDocId,
    openDoc,
    newDoc: () => void panel.createAndOpenDoc(),
  });
  const isFocusMode = ready && panel.previewLayoutMode === "focus";
  const isFocusMinimized = isFocusMode && focusChatMode === "minimized";

  useEffect(() => {
    if (!isFocusMode) setFocusChatMode("peek");
  }, [isFocusMode]);

  useChatDockInset(focusDockEl, { active: isFocusMode, mode: focusChatMode });

  const dockMessages = useMemo(
    () =>
      displayMessages.slice(-8).map((msg) => ({
        id: MessageId.make(msg.id),
        role: msg.sender === "user" ? ("user" as const) : ("assistant" as const),
        text: msg.text,
        streaming: false,
      })),
    [displayMessages],
  );

  const dockStatus = chatDockStatus({
    isWorking:
      isThinking || activeTasks.some((t) => t.status === "running" || t.status === "queued"),
    hasPendingApproval: false,
    hasPendingUserInput: activeTasks.some((t) => t.status === "waiting_user"),
  });

  const latestDockStep = useMemo(() => {
    if (livePresentation.kind === "interim") return livePresentation.interim.text;
    if (isThinking) return "Thinking…";
    const last = displayMessages.at(-1);
    return last?.text ?? "";
  }, [displayMessages, isThinking, livePresentation]);

  const activePanelProp = panel.activePanel
    ? {
        title: panel.activePanel.title,
        ...(panel.activePanel.kind ? { kind: panel.activePanel.kind } : {}),
        onDetach: panel.detach,
      }
    : null;

  const cornerNode = usePanelCornerSlotStore((state) => state.node);
  const portalCornerActions = Boolean(
    ready && activeBot && panel.available && panel.open && cornerNode,
  );
  const useCornerSyncEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;
  useCornerSyncEffect(() => {
    const store = usePanelCornerSlotStore.getState();
    store.setClaimed(portalCornerActions);
    return () => {
      store.setClaimed(false);
    };
  }, [portalCornerActions]);

  const topBarCornerActions = (
    <>
      <Menu>
        <MoreMenuTrigger label="Bot options" testId="bot-options-menu" />
        <MenuPopup align="end" side="bottom" className="min-w-52">
          {ready && activeBot ? (
            <>
              <MenuItem onClick={find.openFind} data-testid="bot-find-in-chat">
                <SearchIcon />
                Find in chat
              </MenuItem>
              <MenuItem onClick={openSettings} data-testid="open-bot-settings">
                <Settings2Icon />
                Settings
              </MenuItem>
              <MenuItem
                onClick={() => setMemoryOpen((prev) => !prev)}
                data-testid="toggle-bot-memory"
              >
                <BookOpenIcon />
                {memoryOpen ? "Hide memory" : "Memory"}
              </MenuItem>
              <MenuItem onClick={toggleReviewBoard} data-testid="toggle-bot-review-board">
                <ListChecksIcon />
                {reviewOpen ? "Hide tasks" : "Tasks"}
              </MenuItem>
              <MenuSeparator />
            </>
          ) : null}
          <MenuItem
            onClick={() => window.setTimeout(() => setCreateOpen(true), 0)}
            data-testid="open-create-bot"
          >
            <PlusIcon />
            New bot
          </MenuItem>
          {baseUrl && !viaProxy ? (
            <>
              <MenuSeparator />
              <MenuItem
                onClick={() => window.setTimeout(() => setAccessKeyOpen(true), 0)}
                data-testid="open-bot-access-key"
              >
                <KeyRoundIcon />
                Access key
              </MenuItem>
            </>
          ) : null}
        </MenuPopup>
      </Menu>
      {/* Panel toggle stays rightmost in the exact same corner whether the panel is closed or open. */}
      {ready && activeBot && panel.available ? (
        <BotPanelToggle
          open={panel.open}
          tabCount={panel.tabCount}
          unseenCount={panel.unseenCount}
          onToggle={panel.toggle}
        />
      ) : null}
    </>
  );

  return (
    <SidebarInset className="relative h-full min-h-0 overflow-hidden bg-background text-foreground">
      {portalCornerActions && cornerNode ? createPortal(topBarCornerActions, cornerNode) : null}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="fluid-bot-view">
        <Uno2TopBar bordered actions={portalCornerActions ? undefined : topBarCornerActions}>
          {ready && activeBot ? (
            <div className="flex min-w-0 flex-1 items-center gap-2.5">
              {bots.length > 1 ? (
                <Menu>
                  <MenuTrigger
                    data-testid="bot-header-switcher"
                    className="no-drag inline-flex h-8 shrink-0 cursor-pointer items-center gap-2 rounded-lg px-1.5 pe-2 transition-colors hover:bg-muted data-[popup-open]:bg-muted"
                  >
                    <BotMonogram name={activeBot.name} bot={activeBot} size="md" />
                    <span className="whitespace-nowrap text-sm font-semibold text-foreground">
                      {activeBot.name}
                    </span>
                    <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  </MenuTrigger>
                  <MenuPopup align="start" side="bottom" className="w-[340px] max-w-[90vw]">
                    {bots.map((entry) => {
                      const isCurrent = entry.id === activeBot.id;
                      return (
                        <MenuItem
                          key={entry.id}
                          onClick={() => {
                            writeLastBotId(entry.id);
                            void navigate({ to: "/bots/$botId", params: { botId: entry.id } });
                          }}
                          className={cn("items-start gap-2.5 py-2", isCurrent && "bg-accent/70")}
                        >
                          <BotMonogram name={entry.name} bot={entry} size="md" className="mt-0.5" />
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[13px] font-semibold text-foreground">
                              {entry.name}
                            </div>
                            {botRoleLine(entry) ? (
                              <div className="mt-0.5 truncate text-[11.5px] leading-snug text-muted-foreground">
                                {botRoleLine(entry)}
                              </div>
                            ) : null}
                          </div>
                          {isCurrent ? (
                            <CheckIcon className="mt-1 size-4 shrink-0 text-primary" />
                          ) : null}
                        </MenuItem>
                      );
                    })}
                    <MenuSeparator className="my-1.5" />
                    <MenuItem onClick={() => setCreateOpen(true)} className="font-medium">
                      <PlusIcon />
                      New bot
                    </MenuItem>
                  </MenuPopup>
                </Menu>
              ) : (
                <div className="flex shrink-0 items-center gap-2">
                  <BotMonogram name={activeBot.name} bot={activeBot} size="md" />
                  <h1 className="whitespace-nowrap text-sm font-semibold">{activeBot.name}</h1>
                </div>
              )}
              <BotShortcutHint botId={activeBot.id} />
              <span className="min-w-0 flex-1" />
              <BotReviewPill
                now={taskSections.now}
                reviewOpen={reviewOpen}
                onToggle={toggleReviewBoard}
              />
            </div>
          ) : (
            <h1 className="text-sm font-semibold">Bots</h1>
          )}
        </Uno2TopBar>

        <div
          className={cn(
            "relative flex min-h-0 flex-1 flex-col",
            settingsOpen && "pointer-events-none invisible",
          )}
        >
          {ready ? (
            <ReplySelectionToolbar
              viewport={scrollEl}
              onQuote={handleQuote}
              onQuoteAndSend={handleQuoteAndSend}
            />
          ) : null}
          {find.bar ? <ThreadFindBar {...find.bar} /> : null}
          <div
            ref={setScrollEl}
            onScroll={handleStreamScroll}
            className="scrollbar-hide min-h-0 flex-1 overflow-y-auto"
            data-testid="bot-stream"
          >
            <div
              ref={streamInnerRef}
              className={cn(
                "mx-auto flex w-full max-w-[720px] flex-col gap-8 px-6 pb-10",
                find.bar ? "pt-16" : "pt-6",
              )}
            >
              {showingSamples ? (
                <p
                  className="text-center text-xs text-muted-foreground"
                  data-testid="bot-service-unreachable"
                >
                  Can't reach {viaProxy ? "your bots" : botServiceHost(baseUrl)} — showing sample
                  bots.{" "}
                  <TextAction
                    className="inline"
                    disabled={isFetching}
                    onClick={() => void reload()}
                  >
                    Try again
                  </TextAction>
                </p>
              ) : null}
              {isLoading ? null : connecting && !activeBot ? (
                <div
                  className="mx-auto mt-[18vh] flex max-w-[360px] flex-col items-center gap-2 text-center"
                  data-testid="bot-service-connecting"
                >
                  <p className="text-sm text-muted-foreground">Connecting your bots…</p>
                </div>
              ) : signInNeeded && !activeBot ? (
                <SignInToUnoCard onSignIn={() => void navigate({ to: "/settings/account" })} />
              ) : authRequired ? (
                viaProxy ? (
                  <SessionEndedCard />
                ) : (
                  <BotAccessKeyCard baseUrl={baseUrl} rejected={keyRejected} />
                )
              ) : isError && !activeBot ? (
                <BotLoadErrorCard
                title="Couldn't reach your bots."
                testId="bot-service-error"
                retryTestId="bot-retry"
                  error={botsError}
                  retrying={isFetching}
                  onRetry={() => void reload()}
                />
              ) : !activeBot ? (
                <div className="flex flex-col items-center gap-4 pt-[18vh] text-center">
                  <p className="text-[15px] text-muted-foreground">
                    A bot answers right away and works in the background.
                  </p>
                  <PrimaryButton onClick={() => setCreateOpen(true)}>
                    <PlusIcon />
                    New bot
                  </PrimaryButton>
                  {/* Setup shows by itself only once; with no bots this is the way back to it. */}
                  <TextAction
                    onClick={() => void navigate({ to: "/onboarding", search: { rerun: "1" } })}
                    data-testid="bots-empty-setup"
                  >
                    Set up bots for my projects
                  </TextAction>
                </div>
              ) : streamQuery.isLoading && displayMessages.length === 0 ? (
                <div
                  className="flex flex-col gap-5 pt-4"
                  aria-busy="true"
                  data-testid="bot-stream-loading"
                >
                  <div className="ms-auto h-10 w-56 animate-pulse rounded-2xl bg-muted/60" />
                  <div className="h-24 w-3/4 animate-pulse rounded-xl bg-muted/40" />
                  <div className="h-14 w-1/2 animate-pulse rounded-xl bg-muted/30" />
                </div>
              ) : streamQuery.isError && displayMessages.length === 0 ? (
                <BotLoadErrorCard
                title="Couldn't load this conversation."
                testId="bot-stream-error"
                retryTestId="bot-stream-retry"
                  error={streamQuery.error}
                  retrying={streamQuery.isFetching}
                  onRetry={() => void streamQuery.refetch()}
                />
              ) : displayMessages.length === 0 ? (
                activeBot.onboarding?.status === "in_progress" ? (
                  <BotOnboardingSetupCard
                    bot={activeBot}
                    skipping={onboardingActions.skip.isPending}
                    onSkip={() => void onboardingActions.skip.mutateAsync(activeBot.id)}
                    onOpenSettings={openSettings}
                  />
                ) : (
                  <StarterPrompts bot={activeBot} onPick={pickStarter} />
                )
              ) : (
                <BotProjectsContext.Provider value={activeBot.projects}>
                  {hasMoreEarlier && serverMessages.length >= STREAM_PAGE_SIZE ? (
                    <div className="flex justify-center">
                      <QuietButton
                        disabled={loadingEarlier}
                        onClick={() => void loadEarlier()}
                        data-testid="bot-load-earlier"
                      >
                        {loadingEarlier ? "Loading…" : "Load earlier messages"}
                      </QuietButton>
                    </div>
                  ) : null}
                  {displayMessages.map((message) => (
                    <MessageItem
                      key={message.id}
                      message={message}
                      taskById={taskById}
                      latestTaskMessageByTaskId={latestTaskMessageByTaskId}
                      onOpenTask={openTask}
                      onChoose={choose}
                      onConfirmOnboarding={confirmOnboarding}
                      onSendPrompt={sendPrompt}
                      onOpenDoc={openDoc}
                      openDocId={panel.openDocId}
                      botId={activeBot.id}
                      botOnboardingStatus={activeBot.onboarding?.status}
                      notSent={
                        unsentIds.has(message.id)
                          ? {
                              reason: optimisticMessages.find((item) => item.id === message.id)
                                ?.reason,
                              onItsWay: optimisticMessages.some(
                                (item) =>
                                  item.id === message.id &&
                                  item.retry === true &&
                                  item.leftAt !== undefined,
                              ),
                              retrying: optimisticMessages.some(
                                (item) => item.id === message.id && item.retry === true,
                              ),
                              onSendAgain: () => sendAgain(message.id),
                              onDiscard: () => discardUnsent(message.id),
                            }
                          : undefined
                      }
                    />
                  ))}
                  {activeBot.onboarding?.status === "in_progress" ? (
                    <BotOnboardingSetupCard
                      bot={activeBot}
                      skipping={onboardingActions.skip.isPending}
                      onSkip={() => void onboardingActions.skip.mutateAsync(activeBot.id)}
                      onOpenSettings={openSettings}
                    />
                  ) : null}
                  {liveSlot}
                </BotProjectsContext.Provider>
              )}
            </div>
          </div>

          {showScrollToBottom ? (
            <button
              type="button"
              aria-label="Scroll to bottom"
              title="Scroll to bottom"
              data-testid="bot-scroll-to-bottom"
              onClick={() => scrollToEnd()}
              className="absolute right-4 bottom-3 z-20 flex size-8 cursor-pointer items-center justify-center rounded-full border border-border bg-card/95 text-foreground/80 shadow-sm backdrop-blur-md transition-colors hover:bg-muted hover:text-foreground"
            >
              <ChevronDownIcon className="size-4" />
            </button>
          ) : null}
        </div>

        {isFocusMinimized && activeBot ? (
          <ChatMiniWindow
            key={activeBot.id}
            variant="mini"
            title={activeBot.name}
            status={dockStatus}
            messages={dockMessages}
            pendingApproval={null}
            approvalResponding={false}
            onRespondToApproval={async () => undefined}
            onRestore={() => setFocusChatMode("peek")}
            onReply={() => {
              setFocusChatMode("peek");
              setComposerFocusNonce((n) => n + 1);
            }}
            onOpenChat={panel.exitFocusMode}
          />
        ) : null}

        {ready && activeBot ? (
          <div
            ref={isFocusMode ? setFocusDockEl : undefined}
            className={cn(
              "shrink-0 px-6 pb-5",
              settingsOpen && "pointer-events-none invisible",
              isFocusMode &&
                "pointer-events-none fixed right-0 bottom-2 z-[70] px-4 pb-0 sm:bottom-3 sm:px-6",
              isFocusMinimized && "hidden",
            )}
            style={
              isFocusMode ? { left: sidebarVisible ? "var(--sidebar-width)" : "0px" } : undefined
            }
          >
            <div
              className={cn(
                "mx-auto w-full",
                isFocusMode
                  ? "pointer-events-auto max-w-208 rounded-2xl border border-border/70 bg-card/95 shadow-xl shadow-black/10 backdrop-blur-xl"
                  : "relative max-w-[720px]",
              )}
              data-chat-dock={isFocusMode ? "true" : undefined}
            >
              {isFocusMode ? (
                <FullscreenChatDockHeader
                  status={dockStatus}
                  latestStep={latestDockStep}
                  expanded={focusChatMode === "expanded"}
                  messages={dockMessages}
                  onToggleExpanded={() =>
                    setFocusChatMode((prev) => (prev === "expanded" ? "peek" : "expanded"))
                  }
                  onMinimize={() => setFocusChatMode("minimized")}
                />
              ) : null}
              <BotComposer
                key={activeBot.id}
                botId={activeBot.id}
                botName={activeBot.name}
                takesSidebarDrops
                projectCwd={activeBotProjectCwd}
                draft={draft}
                onDraftChange={setDraft}
                busy={inFlightCount > 0}
                onSend={send}
                onVoiceStop={() => {
                  // "Стоп" by voice: the same as Stop on each running task of this bot.
                  const running = activeTasks.filter(
                    (t) => t.status === "running" || t.status === "queued",
                  );
                  for (const task of running) void stopTask(task);
                  return running.length > 0;
                }}
                autoFocus
                focusNonce={composerFocusNonce}
                activePanel={activePanelProp}
                promptHistoryMessages={promptHistoryMessages}
                quotes={quotes}
                onRemoveQuote={(id) => setQuotes((prev) => prev.filter((item) => item.id !== id))}
                docked={isFocusMode}
              />
              {isFocusMode ? (
                // The setup card lives in the hidden stream: in focus the dock offers the skip,
                // for as long as the card itself would be there.
                activeBot.onboarding?.status === "in_progress" &&
                !displayMessages.some((message) => message.sender === "user") ? (
                  <div className="flex justify-end px-3 pb-2">
                    <TextAction
                      disabled={onboardingActions.skip.isPending}
                      onClick={() => void onboardingActions.skip.mutateAsync(activeBot.id)}
                      data-testid="bot-onboarding-skip"
                      className="shrink-0 text-xs text-muted-foreground hover:text-foreground"
                    >
                      {onboardingActions.skip.isPending ? "Skipping…" : "Skip setup"}
                    </TextAction>
                  </div>
                ) : null
              ) : (
                // Always this tall, whatever is in it: nothing here moves the conversation.
                <div className="flex h-7 items-center gap-3" data-testid="bot-quiet-line">
                  <div className="shrink-0">
                    <BotModelLine bot={activeBot} placement="above-box" />
                  </div>
                  <div className="ms-auto flex min-w-0 items-center gap-3 pt-1 text-xs text-muted-foreground">
                    {liveStatus}
                    <SummonLiveVisualStrip
                      botId={activeBot.id}
                      activeTabId={panel.activeTab?.id ?? null}
                      panelOpen={panel.open}
                    />
                    <ActiveTasksBar
                      botId={activeBot.id}
                      botName={activeBot.name}
                      botEmoji={activeBot.emoji}
                      activeTasks={activeTasks}
                      finishedTasks={finishedTasks}
                      bursts={allBursts}
                      computers={computers}
                      expanded={false}
                      opensPanel
                      onExpandedChange={() => showInPanel(openReview)}
                      focusTaskId={null}
                      inlineChoiceTaskIds={inlineChoiceTaskIds}
                      busy={steerTask.isPending || closeOrCancelBurst.isPending}
                      onCloseOrCancelBurst={(burstId, mode, fallbackTaskIds) => {
                        void closeOrCancelBurst
                          .mutateAsync({
                            botId: activeBot.id,
                            burstId,
                            mode,
                            fallbackTaskIds,
                          })
                          .catch((error) => {
                            toastManager.add({
                              type: "error",
                              title: mode === "cancel" ? "Couldn't stop burst" : "Couldn't close burst",
                              description: errorText(error),
                            });
                          });
                      }}
                      onSteer={async (task, text) => {
                        try {
                          await steer(task.id, text);
                          toastManager.add({
                            type: "success",
                            title: task.status === "waiting_user" ? "Answer sent" : "Sent to the task",
                          });
                        } catch (error) {
                          toastManager.add({
                            type: "error",
                            title: "Not sent",
                            description: errorText(error),
                          });
                          throw error;
                        }
                      }}
                      onStop={stopTask}
                    />
                  </div>
                </div>
              )}
            </div>
          </div>
        ) : null}
      </div>

      {memoryOpen && activeBot && !authRequired ? (
        <BotMemoryDrawer
          botId={activeBot.id}
          botName={activeBot.name}
          projects={activeBot.projects}
          onClose={() => setMemoryOpen(false)}
        />
      ) : null}

      {reviewOpen && ready && !panel.available ? (
        <aside
          aria-label="Tasks"
          className="fixed inset-y-0 right-0 z-40 w-[380px] max-w-[92vw] border-l border-border bg-background shadow-lg"
        >
          <BotSharedBoardPanel onClose={closeReview} />
        </aside>
      ) : null}

      <CreateBotDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        // A new bot opens its conversation straight to its onboarding question.
        onCreated={(newBotId) => void navigate({ to: "/bots/$botId", params: { botId: newBotId } })}
      />
      {!viaProxy ? (
        <BotAccessKeyDialog
          open={accessKeyOpen}
          onOpenChange={setAccessKeyOpen}
          baseUrl={baseUrl}
          hasKey={hasApiKey}
        />
      ) : null}
      <BotSettingsSheet
        bot={ready ? activeBot : null}
        open={settingsOpen}
        onOpenChange={changeSettingsOpen}
        initialPart={props.initialSettings === "main" ? null : (props.initialSettings ?? null)}
      />
    </SidebarInset>
  );
}
