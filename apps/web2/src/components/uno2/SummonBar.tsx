/**
 * Quick Bar (`/summon`) — frameless floating overlay summoned from anywhere on
 * macOS/desktop via a global hotkey. Talks to the exact same Fluid Bot
 * conversations as Uno Work 2.0, reuses `useDictation` (with Wispr-Flow-style
 * hold-to-talk), attaches explicit screen captures, and renders interactive
 * Choice & Report cards right inside the bar.
 *
 * Calm Uno Work 2.0 style: shared primitives, accent via `primary`, zero
 * colored side stripes, zero px font sizes.
 *
 * @module components/uno2/SummonBar
 */
import type {
  DesktopComputerAction,
  DesktopFrontmostAppInfo,
  DesktopSummonCaptureMode,
  DesktopSummonEvent,
  DesktopSummonState,
} from "@t3tools/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type FormEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { refreshAccountQueries } from "../../account/unoAccount";
import { useDevMode } from "../../devMode";
import { isElectron } from "../../env";
import { usePrimaryEnvironmentId } from "../../environments/primary";
import { isMicDenied } from "../../hooks/dictationDraft";
import {
  type RecordedAudioClip,
  isDictationSupported,
  useDictation,
} from "../../hooks/useDictation";
import { cn } from "../../lib/utils";
import { resolveBotProjectCwd } from "../../mediaCapture/rawMediaRuntime";
import { selectEnvironmentState, useStore } from "../../store";
import {
  holdWarmMicrophone,
  prewarmPcmCapture,
  releaseWarmMicrophone,
} from "../../hooks/pcmCapture";
import { useIsStageChannel } from "../../unoChannel";
import {
  maxMessageSeq,
  mergeStreamWithOptimistic,
  type OptimisticUserMessage,
} from "../../uno2/botStreamState";
import { getSharedFluidBotsClient, isActiveBotTask } from "../../uno2/fluidBotsClient";
import { useAccountSharedBoard } from "../../uno2/sharedBoardApi";
import type { BotChoiceCard, BotChoiceOption, BotTask } from "../../uno2/types";
import {
  readLastBotId,
  uno2QueryKeys,
  useAllBotTasksMap,
  useBotStream,
  useConnectedComputers,
  useFluidBots,
  writeLastBotId,
} from "../../uno2/useUno2Data";
import { DictationRetryChip } from "../chat/DictationRetry";
import { choiceAnswer } from "./BotCards";
import {
  DESKTOP_ACCOUNT_STATUS_QUERY_KEY,
  shouldUseDesktopStageSignInGate,
} from "./DesktopSignInGate";
import { useBotNeedsYouItems } from "./HomeBotSections";
import {
  buildSharedBoardOrchestratorSummary,
  describeComputerAction,
  readPersistedJarvisTurns,
  writePersistedJarvisTurns,
  type JarvisContextTurn,
} from "./jarvisContract";
import {
  orderSummonBots,
  cycleSummonBot,
  extractSummonExchange,
  PTT_HOLD_THRESHOLD_MS,
  resolveArrowBotSwitchDelta,
  resolveSummonBot,
  resolveSummonBotJumpIndex,
  shouldAutoSendVoice,
  shouldSuppressSummonTriggerKey,
  shouldTypeCancelListening,
  SUMMON_PILL_COMPACT_WIDTH,
  SUMMON_PILL_WIDE_WIDTH,
  summonInputPlaceholder,
  type SummonTriggerKeyGuard,
} from "./summonBar.logic";
import {
  type ScreenPermissionBanner,
  SummonBoardDot,
  SummonBotPill,
  SummonCamera,
  SummonControls,
  SummonMorePanel,
  SummonSignInCard,
} from "./SummonChrome";
import { firstBotInput } from "./BotDialogs";
import { OwnComputersChoice, useOwnComputersGrant } from "./OwnComputersChoice";
import { createSummonPcmAudioPlayer, type SummonPcmAudioPlayer } from "./summonAudioPlayer";
import {
  type DirectReplyState,
  lastReplyLine,
  SummonLastReplyChip,
  SummonReplyPane,
  useSummonReplyCollapse,
} from "./SummonReplyPane";
import {
  isPermissionRefused,
  readVoiceReplyPref,
  replyMaxHeightPx,
  VOICE_REPLY_STORAGE_KEY,
  writePref,
} from "./SummonPrefs";
import { runSummonActionQueue, type SummonPendingAction } from "./SummonActions";
import { deriveSummonSlotState, SummonSlot } from "./SummonSlot";
import { pillCommandHandled, pillExactCommand, runPillCommand } from "./summonExactCommand";
import { TextAction } from "./uno2Layout";
import { useReportSummonProjectRoot } from "./useReportSummonProjectRoot";
import { takeOpensEyes, turnLooksAtScreen, useSummonEyes } from "./useSummonEyes";
import type { ScreenPicture } from "./summonScreenSummary";
import { BotAttachmentChips } from "./BotAttachmentChips";
import { useSummonFiles } from "./useSummonFiles";
import { forgetUnsentQuickTurn } from "./quickBarUnsent";
import { saveQuickBarVoice } from "./quickBarVoice";
import { type ScreenCaptureSuccess, useSummonTurn } from "./useSummonTurn";

const SPACE_PTT_ARM_DELAY_MS = 180;
const QUICK_FALLBACK_MEMORY_KEY = "__quick__";
const SCREEN_PERMISSION_OFF = "Screen Recording is off for Uno Work in System Settings";

/** What the eyes saw in one take. */
interface TakePictures {
  readonly screen: ScreenCaptureSuccess | null;
  readonly camera: ScreenPicture | null;
}

export function SummonBar() {
  const summonBridge = typeof window !== "undefined" ? window.desktopBridge?.summon : undefined;
  const queryClient = useQueryClient();
  const stageChannel = useIsStageChannel();
  const gateDesktopSignIn = shouldUseDesktopStageSignInGate({
    isElectron,
    stageChannel,
    hasDesktopAccount: Boolean(window.desktopBridge?.unoAccount),
  });
  const desktopAccountQuery = useQuery({
    queryKey: DESKTOP_ACCOUNT_STATUS_QUERY_KEY,
    queryFn: () => window.desktopBridge!.unoAccount!.status(),
    enabled: gateDesktopSignIn,
    staleTime: 0,
  });
  const refetchDesktopAccount = desktopAccountQuery.refetch;
  const needsUnoSignIn = gateDesktopSignIn && desktopAccountQuery.data?.signedIn === false;
  const [signingIn, setSigningIn] = useState(false);
  const {
    bots: serverBots,
    isLoading: botsLoading,
    isError: botsError,
    connecting: botsConnecting,
  } = useFluidBots({ enabled: !needsUnoSignIn });
  // The ONE place the pill orders its bots (← / →, Tab, ⌘1…9 follow it).
  const bots = useMemo(() => orderSummonBots(serverBots), [serverBots]);
  const botsUnavailable = botsError || botsConnecting;

  const [selectedBotId, setSelectedBotId] = useState<string | null>(() => readLastBotId());
  const [pickerOpen, setPickerOpen] = useState(false); // the "⋯" panel
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [readingScreen, setReadingScreen] = useState(false);
  const [awaitingSince, setAwaitingSince] = useState<string | null>(null);
  const [sessionBaselineSeq, setSessionBaselineSeq] = useState<number | null>(null);
  const [optimisticUser, setOptimisticUser] = useState<OptimisticUserMessage | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [permissionBanner, setPermissionBanner] = useState<ScreenPermissionBanner | null>(null);
  const [capturedScreen, setCapturedScreen] = useState<ScreenCaptureSuccess | null>(null);
  const [capturingScreen, setCapturingScreen] = useState(false);
  const [directReply, setDirectReply] = useState<DirectReplyState | null>(null);
  const [pendingAction, setPendingAction] = useState<SummonPendingAction | null>(null);
  const [runningAction, setRunningAction] = useState(false);
  const [actionStatusLabel, setActionStatusLabel] = useState<string | null>(null);
  const [partialTranscript, setPartialTranscript] = useState<string>("");
  const [handsFreeListening, setHandsFreeListening] = useState(false);
  const [showBotCue, setShowBotCue] = useState(false);
  const botCueTimerRef = useRef<number | null>(null);
  const [creatingBot, setCreatingBot] = useState(false);
  const [voiceReplyEnabled, setVoiceReplyEnabled] = useState<boolean>(() => readVoiceReplyPref());
  // "Not now" on a permission state holds until the next open.
  const [permissionDeferred, setPermissionDeferred] = useState(false);
  const showTimings = useDevMode();
  const [frontmostApp, setFrontmostApp] = useState<DesktopFrontmostAppInfo | null>(null);
  const [recentTurns, setRecentTurns] = useState<readonly JarvisContextTurn[]>(() =>
    readPersistedJarvisTurns(readLastBotId()),
  );
  const [summonState, setSummonState] = useState<DesktopSummonState | null>(null);

  const allBotTasksQuery = useAllBotTasksMap(bots);
  const refetchAllBotTasks = allBotTasksQuery.refetch;
  const needsYouItems = useBotNeedsYouItems(!needsUnoSignIn);
  const sharedBoard = useAccountSharedBoard({ enabled: !needsUnoSignIn });
  const connectedComputers = useConnectedComputers();
  const orchestratorState = useMemo(
    () =>
      buildSharedBoardOrchestratorSummary({
        board: sharedBoard.board,
        computers: connectedComputers,
      }),
    [connectedComputers, sharedBoard.board],
  );
  const totalRunningTasks = useMemo(() => {
    let count = 0;
    for (const list of Object.values(allBotTasksQuery.data ?? {})) {
      for (const task of list) {
        if (isActiveBotTask(task) && task.status !== "waiting_user") count += 1;
      }
    }
    return count;
  }, [allBotTasksQuery.data]);
  const lastKeydownAtRef = useRef<number | null>(null);
  const lastKeyupAtRef = useRef<number | null>(null);
  const planAbortRef = useRef<boolean>(false);
  const audioPlayerRef = useRef<SummonPcmAudioPlayer | null>(null);
  const onFirstTtsAudioRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const player = createSummonPcmAudioPlayer();
    audioPlayerRef.current = player;
    return () => {
      player.dispose();
      audioPlayerRef.current = null;
    };
  }, []);

  // Hotkey gesture (tap / hold / send) is decided by the desktop main process; the bar follows.
  const triggerKeyGuardRef = useRef<SummonTriggerKeyGuard | null>(null);
  const autoSendNextTranscriptRef = useRef(false);
  const spaceHoldTimerRef = useRef<number | null>(null);
  const spaceHoldActiveRef = useRef(false);
  const pointerHoldStartedAtRef = useRef<number | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const replyScrollRef = useRef<HTMLDivElement | null>(null);

  const activeBot = useMemo(
    () =>
      resolveSummonBot(bots, {
        currentBotId: selectedBotId,
        lastBotId: readLastBotId(),
      }),
    [bots, selectedBotId],
  );
  const activeBotId = activeBot?.id ?? null;
  const memoryKey = activeBotId ?? QUICK_FALLBACK_MEMORY_KEY;
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const primaryProjectById = useStore(
    (state) => selectEnvironmentState(state, primaryEnvironmentId).projectById,
  );
  const activeBotProjectRoot = useMemo(
    () => resolveBotProjectCwd(activeBot, primaryEnvironmentId, Object.values(primaryProjectById)),
    [activeBot, primaryEnvironmentId, primaryProjectById],
  );
  useReportSummonProjectRoot(summonBridge, activeBotProjectRoot);

  // Keep per-bot Quick Bar dialogue memory persisted across hide/reopen and restarts.
  useEffect(() => {
    setRecentTurns(readPersistedJarvisTurns(memoryKey));
  }, [memoryKey]);

  const appendSessionTurns = useCallback(
    (botId: string | null, nextEntries: readonly JarvisContextTurn[]) => {
      if (!botId || nextEntries.length === 0) return;
      setRecentTurns((prev) => {
        const merged = [...prev, ...nextEntries].slice(-16);
        writePersistedJarvisTurns(botId, merged);
        return merged;
      });
    },
    [],
  );

  const streamQuery = useBotStream(activeBotId, {
    fastPoll: awaitingSince !== null || sending,
  });

  const mergedMessages = useMemo(
    () =>
      mergeStreamWithOptimistic(
        streamQuery.data?.messages ?? [],
        optimisticUser ? [optimisticUser] : [],
      ).messages,
    [optimisticUser, streamQuery.data?.messages],
  );

  const taskById = useMemo(() => {
    const map = new Map<string, BotTask>();
    for (const task of streamQuery.data?.active_tasks ?? []) {
      map.set(task.id, task);
    }
    return map;
  }, [streamQuery.data?.active_tasks]);

  const exchange = useMemo(
    () => extractSummonExchange(mergedMessages, sessionBaselineSeq),
    [mergedMessages, sessionBaselineSeq],
  );

  // Stop the thinking spinner once a new bot reply lands after our baseline.
  useEffect(() => {
    if (awaitingSince !== null && exchange.botMessages.length > 0 && !sending) {
      setAwaitingSince(null);
      setOptimisticUser(null);
    }
  }, [awaitingSince, exchange.botMessages.length, sending]);

  // Transparent page canvas so the floating card has clean rounded corners over any app.
  useLayoutEffect(() => {
    const html = document.documentElement;
    const body = document.body;
    const prevHtmlBg = html.style.background;
    const prevBodyBg = body.style.background;
    html.style.background = "transparent";
    body.style.background = "transparent";
    return () => {
      html.style.background = prevHtmlBg;
      body.style.background = prevBodyBg;
    };
  }, []);

  // Refresh shortcut metadata so bot picker chips can display custom bot hotkeys.
  useEffect(() => {
    if (!summonBridge) return;
    void summonBridge
      .getState()
      .then((next) => setSummonState(next))
      .catch(() => undefined);
  }, [summonBridge]);

  const triggerBotCue = useCallback(() => {
    setShowBotCue(true);
    if (botCueTimerRef.current !== null) {
      window.clearTimeout(botCueTimerRef.current);
    }
    botCueTimerRef.current = window.setTimeout(() => {
      botCueTimerRef.current = null;
      setShowBotCue(false);
    }, 1_800);
  }, []);

  useEffect(
    () => () => {
      if (botCueTimerRef.current !== null) {
        window.clearTimeout(botCueTimerRef.current);
      }
    },
    [],
  );

  // Auto-fit textarea height (skipped while hidden: it would measure 0).
  const fitTextarea = useCallback(() => {
    const el = textareaRef.current;
    if (!el || el.offsetParent === null) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 96)}px`;
  }, []);
  useLayoutEffect(() => {
    fitTextarea();
  }, [draft, fitTextarea]);

  const needsWidePill =
    Boolean(directReply?.cards && directReply.cards.length > 0) ||
    Boolean(directReply?.visuals && directReply.visuals.length > 0) ||
    exchange.botMessages.some((msg) => Boolean(msg.cards && msg.cards.length > 0));
  const pillTargetWidth = needsWidePill ? SUMMON_PILL_WIDE_WIDTH : SUMMON_PILL_COMPACT_WIDTH;

  // Keep the Electron overlay window tightly fitted to the glass pill's actual size.
  useEffect(() => {
    if (!summonBridge) return;
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const reportSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.height > 0) {
        void summonBridge.resize({ height: Math.ceil(rect.height), width: pillTargetWidth });
      }
    };
    reportSize();
    const observer = new ResizeObserver(reportSize);
    observer.observe(el);
    // Each open starts the window compact; the content may not change size then (the reply
    // already collapsed to the "Last" chip while hidden), so say the size again.
    const stopEvents = summonBridge.onEvent((event) => {
      if (event.type === "open" || event.type === "ptt-start") requestAnimationFrame(reportSize);
    });
    return () => {
      observer.disconnect();
      stopEvents();
    };
  }, [pillTargetWidth, summonBridge]);

  // Follow the reply as it streams, unless the person scrolled up to read.
  const stickToBottomRef = useRef(true);
  const [replyMaxHeight, setReplyMaxHeight] = useState<number>(() => replyMaxHeightPx());
  useEffect(() => {
    const update = () => setReplyMaxHeight(replyMaxHeightPx());
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  const replyQuestion = directReply?.transcript ?? directReply?.prompt ?? null;
  useEffect(() => {
    stickToBottomRef.current = true;
  }, [replyQuestion]);
  useEffect(() => {
    const scroller = replyScrollRef.current;
    if (!scroller || !stickToBottomRef.current) return;
    // A card to be read before a press opens at its name, not at its buttons.
    const card = scroller.querySelector("[data-read-from-top]");
    scroller.scrollTop = card
      ? scroller.scrollTop +
        card.getBoundingClientRect().top -
        scroller.getBoundingClientRect().top -
        8
      : scroller.scrollHeight;
  }, [
    exchange.botMessages.length,
    awaitingSince,
    directReply?.text,
    directReply?.cards?.length,
    directReply?.visuals?.length,
  ]);
  const handleReplyScroll = useCallback(() => {
    const scroller = replyScrollRef.current;
    if (!scroller) return;
    stickToBottomRef.current =
      scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 24;
  }, []);

  // A step waiting for the person's one tap: Run/Enter resolves it, Cancel/Esc declines.
  const pendingResolverRef = useRef<((ok: boolean) => void) | null>(null);
  useEffect(() => {
    if (pendingAction?.resolve) {
      pendingResolverRef.current = pendingAction.resolve;
      return;
    }
    if (!pendingAction && pendingResolverRef.current) {
      const decline = pendingResolverRef.current;
      pendingResolverRef.current = null;
      decline(false);
    }
  }, [pendingAction]);

  const executeActionQueue = useCallback(
    async (
      steps: readonly DesktopComputerAction[],
      options?: { readonly skipFirstConfirm?: boolean; readonly note?: string },
    ) => {
      const resolver = pendingResolverRef.current;
      if (options?.skipFirstConfirm && resolver) {
        pendingResolverRef.current = null;
        setPendingAction(null);
        resolver(true);
        return;
      }
      await runSummonActionQueue(summonBridge, steps, options, {
        abortRef: planAbortRef,
        setStatusError,
        setPendingAction,
        setPermissionBanner,
        setRunningAction,
        setActionStatusLabel,
      });
    },
    [summonBridge],
  );

  const { runJarvisTurn } = useSummonTurn({
    summonBridge,
    queryClient,
    bots,
    botsUnavailable,
    activeBot,
    activeBotId,
    memoryKey,
    streamMessages: streamQuery.data?.messages ?? [],
    tasksByBotId: allBotTasksQuery.data ?? {},
    needsYouItems,
    orchestratorState,
    frontmostApp,
    setFrontmostApp,
    summonState,
    recentTurns,
    appendSessionTurns,
    sending,
    setSending,
    setReadingScreen,
    setDraft,
    setStatusError,
    setPendingAction,
    setPickerOpen,
    setCapturedScreen,
    setDirectReply,
    setSessionBaselineSeq,
    setOptimisticUser,
    setAwaitingSince,
    setActionStatusLabel,
    setRunningAction,
    setPermissionBanner,
    planAbortRef,
    lastKeydownAtRef,
    lastKeyupAtRef,
    audioPlayerRef,
    onFirstTtsAudioRef,
    voiceReplyEnabled,
  });
  // Words that didn't go out are back in the box; once they change there, they are a new message.
  useEffect(() => {
    if (!sending) forgetUnsentQuickTurn(draft);
  }, [draft, sending]);

  // The turn carries the window when the eyes are on, or when the words name the screen.
  const screenRefused = isPermissionRefused(summonState?.permissions.screen);
  const eyesRef = useRef<ReturnType<typeof useSummonEyes> | null>(null);
  const grabScreenForTurn = useCallback(
    async (
      text: string,
    ): Promise<{ screen: ScreenCaptureSuccess | null; unseen: string | null }> => {
      if (capturedScreen) return { screen: capturedScreen, unseen: null };
      const looks = turnLooksAtScreen({ eyesOpen: Boolean(eyesRef.current?.isOpen()), text });
      if (!looks || !summonBridge) return { screen: null, unseen: null };
      // The bar shows what is missing with a button to that very setting; the bot says it too.
      const refused = (message: string) => {
        if (!permissionDeferred) setPermissionBanner({ kind: "screen", message });
        return { screen: null, unseen: message || SCREEN_PERMISSION_OFF };
      };
      if (screenRefused) return refused("");
      try {
        const result = await summonBridge.captureScreen("window");
        if (result.ok) return { screen: result, unseen: null };
        if (result.reason === "permission-denied") return refused(result.message);
        return { screen: null, unseen: result.message };
      } catch (error) {
        // A turn without the screen is better than no turn, as long as the bot knows it.
        return { screen: null, unseen: error instanceof Error ? error.message : String(error) };
      }
    },
    [capturedScreen, permissionDeferred, screenRefused, summonBridge],
  );

  const sendToBot = useCallback(
    async (
      rawText: string,
      options?: {
        readonly cardId?: string;
        readonly shownText?: string;
        readonly includeScreen?: boolean;
        readonly forceBotDirect?: boolean;
        /** What a failed take had seen: its Retry says the same words about the same things. */
        readonly pictures?: TakePictures | null;
      },
    ): Promise<boolean> => {
      if (!rawText.trim() && !capturedScreen && !options?.cardId) return false;
      // An exact phrase runs in Uno Work at once; anything else is the brain's.
      const command =
        options?.cardId || options?.pictures || capturedScreen
          ? null
          : pillExactCommand(rawText, bots);
      if (command) {
        // A slow window (a new document in the cloud): show it is under way, not an empty bar.
        const progress = setTimeout(() => {
          setDirectReply({
            text: "",
            status: "Working on it in Uno Work…",
            model: "app",
            transcript: rawText.trim(),
          });
        }, 400);
        const run = await runPillCommand(summonBridge, command, rawText.trim(), {
          botId: activeBotId,
          stopLocally: () => {
            planAbortRef.current = true;
            setActionStatusLabel(null);
            audioPlayerRef.current?.stop();
            void summonBridge?.stopSpeaking?.();
            void summonBridge?.cancelComputerAction?.();
          },
        }).finally(() => clearTimeout(progress));
        if (pillCommandHandled(run)) {
          eyesRef.current?.closeEyes();
          setDraft("");
          setStatusError(null);
          setDirectReply({
            text: run.result.ok ? `Done: ${run.result.summary}` : "Stopped",
            model: "app",
            transcript: rawText.trim(),
            totalMs: run.ms,
          });
          return true;
        }
      }
      const eyes = eyesRef.current;
      const looks = options?.includeScreen !== false;
      const kept = options?.pictures ?? null;
      const pointed = kept !== null || (looks && Boolean(eyes?.isOpen()));
      const camera = kept?.camera ?? (pointed ? (eyes?.cameraStill() ?? null) : null);
      const taken =
        !kept?.screen && looks
          ? await grabScreenForTurn(rawText)
          : { screen: kept?.screen ?? null, unseen: null };
      eyes?.closeEyes();
      return await runJarvisTurn({
        text: rawText,
        screen: taken.screen,
        unseen: taken.unseen,
        camera,
        pointed,
        newPicture: capturedScreen !== null,
        ...(options?.cardId ? { cardId: options.cardId } : {}),
        ...(options?.shownText ? { shownText: options.shownText } : {}),
        ...(options?.forceBotDirect ? { forceBotDirect: true } : {}),
      });
    },
    [activeBotId, bots, capturedScreen, grabScreenForTurn, runJarvisTurn, summonBridge],
  );

  const files = useSummonFiles<TakePictures>(sendToBot);
  /** Said words go the way typed ones do: with the files that wait in the bar. */
  const sendSaidRef = useRef(files.sendWithFiles);
  sendSaidRef.current = files.sendWithFiles;

  const sendTyped = () =>
    void files.sendWithFiles(draft, { eyesOpen: eyesRef.current?.isOpen() === true });

  // A take that failed while auto-sending is sent as soon as Retry hears it.
  const retrySendRef = useRef(false);
  const retryPicturesRef = useRef<TakePictures | null>(null);
  /** The take came to nothing: camera off, and its picture never joins the next one. */
  const dropEyes = useCallback(() => {
    eyesRef.current?.closeEyes();
    setCapturedScreen(null);
  }, []);
  /** The phrase that couldn't be heard: Retry or Save, as the person says. */
  const [unheard, setUnheard] = useState<{ clip: RecordedAudioClip; saved: boolean } | null>(null);
  const saveUnheard = async () => {
    if (!unheard || !primaryEnvironmentId) return;
    const { clip } = unheard;
    if (await saveQuickBarVoice(clip, primaryEnvironmentId, activeBotProjectRoot)) {
      setUnheard((now) => (now?.clip === clip ? { clip, saved: true } : now));
    } else {
      setStatusError("Couldn't save the recording.");
    }
  };
  const dictation = useDictation({
    micPermissionStatus: summonState?.permissions.microphone,
    onClipSettled: (clip, outcome) =>
      setUnheard(outcome === "failed" ? { clip, saved: false } : null),
    onLiveStart: () => {
      setUnheard(null);
      retryPicturesRef.current = null;
      setPartialTranscript("");
      setStatusError(null);
      setPermissionBanner(null);
    },
    onLiveUpdate: (liveText) => {
      setPartialTranscript(liveText);
    },
    onLiveCancel: () => {
      setPartialTranscript("");
    },
    onTranscript: (text) => {
      setPartialTranscript("");
      setStatusError(null);
      setPermissionBanner(null);
      const autoSend = autoSendNextTranscriptRef.current || retrySendRef.current;
      const pictures = retryPicturesRef.current;
      autoSendNextTranscriptRef.current = false;
      retrySendRef.current = false;
      retryPicturesRef.current = null;
      if (autoSend) {
        const typed = draft.trim();
        const combined = typed ? `${typed} ${text}` : text;
        const eyesOpen = eyesRef.current?.isOpen() === true;
        void sendSaidRef.current(combined, { pictures, eyesOpen }).then((sent) => {
          // The bar was busy with the message before: nothing said is lost.
          if (!sent) setDraft((prev) => (prev.trim() === typed ? combined : prev));
        });
      } else {
        setDraft((prev) => (prev.trim() ? `${prev.trim()} ${text}` : text));
        textareaRef.current?.focus();
      }
    },
    onError: (message, retry, heard) => {
      setPartialTranscript("");
      // Never guess words: a failed take waits for Retry (and is then sent).
      retrySendRef.current = autoSendNextTranscriptRef.current && retry !== null;
      autoSendNextTranscriptRef.current = false;
      // Silence, no microphone, a failed transcript: nobody is talking to the camera any more.
      const eyes = eyesRef.current;
      if (eyes?.isOpen()) {
        retryPicturesRef.current = retrySendRef.current
          ? { screen: capturedScreen, camera: eyes.cameraStill() }
          : null;
        dropEyes();
      }
      // A microphone that never started doesn't change `dictation.state`: say it is over, or
      // the next press of the key would "send" this take instead of starting a new one.
      void summonBridge?.setListening?.(false);
      if (isMicDenied(message)) {
        setPermissionBanner({
          kind: "microphone",
          message:
            "Microphone access is off for Uno Work. Allow it in System Settings → Privacy & Security → Microphone.",
        });
      } else {
        const missed = heard
          ? "Only part of it was heard. Tap Retry."
          : "Couldn't hear that — tap Retry.";
        setStatusError(retry ? missed : message);
      }
    },
  });

  // Microphone: the audio graph is built once; while the pill is on screen the
  // mic stays warm so a take starts at the press with a short pre-roll.
  const micAllowed = !isPermissionRefused(summonState?.permissions.microphone);
  useEffect(() => {
    prewarmPcmCapture();
  }, []);
  useEffect(() => {
    if (!summonBridge || !micAllowed || summonState?.permissions.microphone !== "granted") return;
    let held = false;
    const hold = () => {
      if (held) return;
      held = true;
      void holdWarmMicrophone();
    };
    const release = () => {
      if (!held) return;
      held = false;
      releaseWarmMicrophone();
    };
    // Only real opens warm the mic: the pill window is preloaded hidden, and a
    // mic held from app start would keep the orange dot on for nothing.
    const stop = summonBridge.onEvent((event) => {
      if (event.type === "open" || event.type === "ptt-start") hold();
      else if (event.type === "hide") release();
    });
    return () => {
      stop();
      release();
    };
  }, [micAllowed, summonBridge, summonState?.permissions.microphone]);

  const dictationSupported = isDictationSupported();

  const captureScreen = useCallback(
    async (mode: DesktopSummonCaptureMode = "window") => {
      if (!summonBridge || capturingScreen) return;
      setCapturingScreen(true);
      setStatusError(null);
      setPermissionBanner(null);
      try {
        const result = await summonBridge.captureScreen(mode);
        // The eyes closed while the picture was on its way: it belongs to no take.
        if (!eyesRef.current?.isOpen()) return;
        if (result.ok) {
          setCapturedScreen(result);
        } else if (result.reason === "permission-denied") {
          setPermissionBanner({ kind: "screen", message: result.message });
        } else {
          setStatusError(result.message);
        }
      } catch (error) {
        setStatusError(error instanceof Error ? error.message : String(error));
      } finally {
        setCapturingScreen(false);
        textareaRef.current?.focus();
      }
    },
    [capturingScreen, summonBridge],
  );

  const lookAtScreen = useCallback(() => {
    if (!screenRefused && !capturedScreen) void captureScreen("window");
  }, [captureScreen, capturedScreen, screenRefused]);
  const eyes = useSummonEyes({ listening: dictation.state === "recording", lookAtScreen });
  eyesRef.current = eyes;
  const { openEyes, isOpen: eyesAreOpen, mode: eyesMode, refreshMode } = eyes;
  const seesScreen = eyes.open;
  /** The mic button and the held Space start a take too. */
  const startTake = useCallback(() => {
    if (takeOpensEyes({ mode: "voice" }, eyesMode.current)) openEyes();
    void dictation.start();
  }, [dictation, eyesMode, openEyes]);

  const toggleSeesScreen = useCallback(() => {
    if (eyesAreOpen()) {
      dropEyes();
      if (permissionBanner?.kind === "screen") setPermissionBanner(null);
      return;
    }
    openEyes();
    if (screenRefused) {
      setPermissionDeferred(false);
      setPermissionBanner({ kind: "screen", message: "" });
    }
  }, [dropEyes, eyesAreOpen, openEyes, permissionBanner?.kind, screenRefused]);

  // One permission at a time, as its own state of the bar (never a banner on top).
  const micRefused = isPermissionRefused(summonState?.permissions.microphone);
  const screenNeedsAsking =
    !permissionDeferred && seesScreen && screenRefused && Boolean(summonBridge);
  const permissionNeed = useMemo<ScreenPermissionBanner | null>(
    () => permissionBanner ?? (screenNeedsAsking ? { kind: "screen", message: "" } : null),
    [permissionBanner, screenNeedsAsking],
  );
  const deferPermission = useCallback(() => {
    setPermissionBanner(null);
    setPermissionDeferred(true);
    textareaRef.current?.focus();
  }, []);

  const toggleVoiceReply = useCallback(() => {
    setVoiceReplyEnabled((prev) => {
      const next = !prev;
      if (!next) void summonBridge?.stopSpeaking?.();
      writePref(VOICE_REPLY_STORAGE_KEY, next);
      return next;
    });
  }, [summonBridge]);

  // ⌘P pins the bar: it then stays after a reply even on a click elsewhere.
  const [userPinned, setUserPinned] = useState(false);
  // Keep the bar while something is going on; a finished reply alone does not pin it
  // (a click elsewhere hides it, unless the person pinned it).
  const isPinned =
    userPinned ||
    draft.trim().length > 0 ||
    sending ||
    readingScreen ||
    runningAction ||
    pendingAction !== null ||
    awaitingSince !== null ||
    dictation.state !== "idle" ||
    Boolean(directReply?.streaming) ||
    permissionBanner !== null ||
    pickerOpen;

  useEffect(() => {
    void summonBridge?.setPinned(isPinned);
  }, [isPinned, summonBridge]);

  useEffect(() => {
    void summonBridge?.setListening?.(dictation.state === "recording");
  }, [dictation.state, summonBridge]);

  // Listen to Electron main-process open / hide / push-to-talk key-up events.
  useEffect(() => {
    if (!summonBridge) return;
    return summonBridge.onEvent((event: DesktopSummonEvent) => {
      if (event.type === "tts-audio") {
        audioPlayerRef.current?.pushChunk(event.chunk, () => {
          onFirstTtsAudioRef.current?.();
        });
        return;
      }

      if (event.type === "tts-stop") {
        audioPlayerRef.current?.stop();
        return;
      }

      if (event.type === "hide") {
        planAbortRef.current = true;
        retryPicturesRef.current = null;
        dropEyes();
        setHandsFreeListening(false);
        audioPlayerRef.current?.stop();
        void summonBridge.stopSpeaking?.();
        setPickerOpen(false);
        setUserPinned(false);
        autoSendNextTranscriptRef.current = false;
        if (dictation.state === "recording") {
          dictation.cancel();
        }
        return;
      }

      if (event.type === "stt-partial") {
        setPartialTranscript(event.text);
        return;
      }

      if (event.type === "add-screen") {
        openEyes();
        return;
      }

      if (event.type === "ptt-hands-free") {
        if (dictation.state === "recording") setHandsFreeListening(true);
        return;
      }

      if (event.type === "ptt-start") {
        // Also sent mid-take when another bot's hotkey switches the target: keep recording.
        setHandsFreeListening(false);
        if (event.botId && event.botId !== selectedBotId) {
          setSelectedBotId(event.botId);
          writeLastBotId(event.botId);
          if (!event.deferReveal) triggerBotCue();
        }
        if (dictation.state === "idle") {
          setPartialTranscript("");
          lastKeydownAtRef.current = event.triggeredAtMs;
          triggerKeyGuardRef.current = { openedAtMs: Date.now(), triggerKey: null };
          void dictation.start();
        }
        return;
      }

      if (event.type === "ptt-release") {
        setHandsFreeListening(false);
        lastKeyupAtRef.current = Date.now();
        autoSendNextTranscriptRef.current = dictation.state === "recording";
        // Also aborts a microphone that is still opening, so nothing records in the background:
        // no words will come from that take, so its camera goes off here.
        if (dictation.state === "idle") dropEyes();
        dictation.stop();
        return;
      }

      if (event.type === "ptt-cancel") {
        // The hotkey was part of another shortcut (Right ⌘ + C): drop the take quietly.
        setHandsFreeListening(false);
        setPartialTranscript("");
        autoSendNextTranscriptRef.current = false;
        dropEyes();
        if (dictation.state !== "idle") dictation.cancel();
        return;
      }

      if (event.type === "ptt-key-up") {
        // Older desktop builds only; tap vs hold is decided in the main process now.
        return;
      }

      // event.type === "open"
      lastKeydownAtRef.current = event.triggeredAtMs;
      triggerKeyGuardRef.current = {
        openedAtMs: Date.now(),
        triggerKey: event.triggerKey ?? null,
      };
      setPartialTranscript("");
      setStatusError(null);
      setPermissionBanner(null);
      setPermissionDeferred(false);
      setPickerOpen(false);
      void queryClient.invalidateQueries({ queryKey: uno2QueryKeys.bots });
      void queryClient.invalidateQueries({ queryKey: uno2QueryKeys.inbox });
      void refetchAllBotTasks();

      if (event.botId && event.botId !== selectedBotId) {
        setSelectedBotId(event.botId);
        writeLastBotId(event.botId);
        triggerBotCue();
        setSessionBaselineSeq(null);
        setOptimisticUser(null);
        setAwaitingSince(null);
      }

      // Refresh global shortcut labels, frontmost Mac app, and desktop sign-in status in background.
      if (gateDesktopSignIn) {
        void refetchDesktopAccount();
      }
      void summonBridge
        .getState()
        .then((next) => setSummonState(next))
        .catch(() => undefined);
      void summonBridge
        .getFrontmostApp?.()
        .then((info) => {
          if (info) setFrontmostApp(info);
        })
        .catch(() => undefined);

      // Focus input synchronously + report exact open-to-focus latency after paint.
      textareaRef.current?.focus();
      requestAnimationFrame(() => {
        textareaRef.current?.focus();
        const elapsedMs = Math.max(0, Date.now() - event.triggeredAtMs);
        void summonBridge.reportReadyMetric(elapsedMs);
      });

      // Eyes first: the window the person is looking at now, before they speak.
      if (takeOpensEyes(event, refreshMode())) openEyes();

      if (event.mode === "voice") {
        // The main process already decided this is a "start": open the mic (no-op if it is on).
        if (dictation.state === "idle") {
          setHandsFreeListening(false);
          void dictation.start();
        }
      }
    });
  }, [
    dictation,
    dropEyes,
    gateDesktopSignIn,
    openEyes,
    queryClient,
    refreshMode,
    refetchAllBotTasks,
    refetchDesktopAccount,
    selectedBotId,
    summonBridge,
    triggerBotCue,
  ]);

  const handleClose = useCallback(() => {
    setHandsFreeListening(false);
    if (dictation.state === "recording") {
      dictation.cancel();
    }
    setPickerOpen(false);
    void summonBridge?.clearAnnotations?.();
    void summonBridge?.hide();
  }, [dictation, summonBridge]);

  const handleResetSession = useCallback(() => {
    setSessionBaselineSeq(null);
    setOptimisticUser(null);
    setAwaitingSince(null);
    setDirectReply(null);
    setPendingAction(null);
    setRecentTurns([]);
    writePersistedJarvisTurns(activeBotId, []);
    setStatusError(null);
    setCapturedScreen(null);
    setDraft("");
    textareaRef.current?.focus();
  }, [activeBotId]);

  const selectBot = useCallback(
    (botId: string, options?: { readonly preserveListening?: boolean }) => {
      setSelectedBotId(botId);
      writeLastBotId(botId);
      triggerBotCue();
      setPickerOpen(false);
      setSessionBaselineSeq(null);
      setOptimisticUser(null);
      setAwaitingSince(null);
      setDirectReply(null);
      setPendingAction(null);
      setRecentTurns(readPersistedJarvisTurns(botId));
      setStatusError(null);
      if (!options?.preserveListening) {
        textareaRef.current?.focus();
      }
    },
    [triggerBotCue],
  );

  const noBotsYet = !botsLoading && !botsUnavailable && !activeBot;
  const firstBotOwn = useOwnComputersGrant(noBotsYet);
  const handleCreateFirstBot = useCallback(async () => {
    if (creatingBot) return;
    setCreatingBot(true);
    setStatusError(null);
    try {
      const created = await getSharedFluidBotsClient().createBot(firstBotInput(firstBotOwn.kept));
      setSelectedBotId(created.id);
      writeLastBotId(created.id);
      void summonBridge?.notifyBotUpdated(created.id);
      await queryClient.invalidateQueries({ queryKey: uno2QueryKeys.bots });
    } catch {
      setStatusError("Couldn't create bot right now — try again.");
    } finally {
      setCreatingBot(false);
    }
  }, [creatingBot, firstBotOwn.kept, queryClient, summonBridge]);

  const handleOpenInMain = useCallback(() => {
    if (!activeBotId) return;
    void summonBridge?.openInMainWindow(activeBotId);
  }, [activeBotId, summonBridge]);

  // Global keyboard shortcuts while the Quick Bar window is focused.
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (shouldSuppressSummonTriggerKey(event, triggerKeyGuardRef.current, Date.now())) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        planAbortRef.current = true;
        void summonBridge?.stopSpeaking?.();
        void summonBridge?.clearAnnotations?.();
        if (runningAction) {
          void summonBridge?.cancelComputerAction?.();
          return;
        }
        if (pendingAction) {
          setPendingAction(null);
          textareaRef.current?.focus();
          return;
        }
        if (permissionNeed) {
          deferPermission();
          return;
        }
        if (dictation.state === "recording") {
          autoSendNextTranscriptRef.current = false;
          setHandsFreeListening(false);
          dictation.cancel();
          handleClose();
          return;
        }
        if (pickerOpen) {
          setPickerOpen(false);
          textareaRef.current?.focus();
          return;
        }
        handleClose();
        return;
      }

      // ← / → switch the bot while the field is empty (or listening); ⌘← / ⌘→ stay caret moves.
      const arrowDelta = resolveArrowBotSwitchDelta(event, {
        draft,
        isListening: dictation.state === "recording",
        botCount: bots.length,
      });
      if (arrowDelta !== null) {
        event.preventDefault();
        event.stopPropagation();
        const next = cycleSummonBot(bots, activeBotId, arrowDelta);
        if (next) {
          selectBot(next.id, { preserveListening: dictation.state === "recording" });
        }
        return;
      }

      // Enter while listening (even when textarea is hidden in listening slot) stops & sends!
      if (
        event.key === "Enter" &&
        dictation.state === "recording" &&
        !event.shiftKey &&
        !event.metaKey &&
        !event.ctrlKey
      ) {
        event.preventDefault();
        lastKeyupAtRef.current = Date.now();
        setHandsFreeListening(false);
        autoSendNextTranscriptRef.current = true;
        dictation.stop();
        return;
      }

      // Typing characters while listening smoothly cancels mic and switches into text input!
      if (dictation.state === "recording" && shouldTypeCancelListening(event)) {
        event.preventDefault();
        autoSendNextTranscriptRef.current = false;
        setHandsFreeListening(false);
        dictation.cancel();
        setDraft((prev) => `${prev}${event.key}`);
        requestAnimationFrame(() => {
          const el = textareaRef.current;
          if (!el) return;
          el.focus();
          const len = el.value.length;
          el.setSelectionRange(len, len);
        });
        return;
      }

      // Typing over a permission state means "not now": the keys go to the field.
      if (
        permissionNeed &&
        event.key.length === 1 &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey
      ) {
        deferPermission();
      }

      if (
        event.key === "Enter" &&
        pendingAction &&
        !event.shiftKey &&
        !event.metaKey &&
        !event.ctrlKey
      ) {
        event.preventDefault();
        void executeActionQueue([pendingAction.action, ...pendingAction.remainingSteps], {
          skipFirstConfirm: true,
          note: pendingAction.note,
        });
        return;
      }

      const mod = event.metaKey || event.ctrlKey;
      if (mod && event.key === "Enter") {
        event.preventDefault();
        handleOpenInMain();
        return;
      }
      if (mod && event.shiftKey && event.code === "KeyS") {
        event.preventDefault();
        toggleSeesScreen();
        return;
      }
      if (mod && event.shiftKey && event.code === "KeyM") {
        event.preventDefault();
        toggleVoiceReply();
        return;
      }
      if (mod && (event.key === "[" || event.key === "]")) {
        event.preventDefault();
        const next = cycleSummonBot(bots, activeBotId, event.key === "]" ? 1 : -1);
        if (next) selectBot(next.id);
        return;
      }
      if (mod && !event.shiftKey && !event.altKey && event.code === "KeyP") {
        event.preventDefault();
        setUserPinned((prev) => !prev);
        return;
      }
      const jumpIndex = resolveSummonBotJumpIndex(event);
      if (jumpIndex !== null) {
        const target = bots[jumpIndex];
        if (target) {
          event.preventDefault();
          selectBot(target.id, { preserveListening: dictation.state === "recording" });
        }
      }
    };

    const onKeyUp = (event: globalThis.KeyboardEvent) => {
      const guardKey = triggerKeyGuardRef.current?.triggerKey?.toLowerCase();
      if (guardKey && event.key.toLowerCase() === guardKey) {
        triggerKeyGuardRef.current = null;
      }
      if (event.key === " ") {
        if (spaceHoldTimerRef.current !== null) {
          window.clearTimeout(spaceHoldTimerRef.current);
          spaceHoldTimerRef.current = null;
        }
        if (spaceHoldActiveRef.current) {
          spaceHoldActiveRef.current = false;
          if (dictation.state === "recording") {
            lastKeyupAtRef.current = Date.now();
            autoSendNextTranscriptRef.current = true;
            dictation.stop();
          }
        }
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
    };
  }, [
    activeBotId,
    bots,
    deferPermission,
    dictation,
    draft,
    executeActionQueue,
    handleClose,
    handleOpenInMain,
    pendingAction,
    permissionNeed,
    pickerOpen,
    runningAction,
    selectBot,
    summonBridge,
    toggleSeesScreen,
    toggleVoiceReply,
  ]);

  const onTextareaKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;

    // Hold Space when input is empty → Wispr Flow push-to-talk!
    if (
      event.key === " " &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.shiftKey &&
      draft.length === 0 &&
      dictationSupported
    ) {
      if (event.repeat) {
        event.preventDefault();
        return;
      }
      if (dictation.state === "idle" && spaceHoldTimerRef.current === null) {
        event.preventDefault();
        lastKeydownAtRef.current = Date.now();
        spaceHoldTimerRef.current = window.setTimeout(() => {
          spaceHoldTimerRef.current = null;
          spaceHoldActiveRef.current = true;
          startTake();
        }, SPACE_PTT_ARM_DELAY_MS);
        return;
      }
    }

    if (event.key === "Tab" && draft.trim().length === 0 && bots.length > 1) {
      event.preventDefault();
      const next = cycleSummonBot(bots, activeBotId, event.shiftKey ? -1 : 1);
      if (next) selectBot(next.id);
      return;
    }

    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (dictation.state === "recording") {
        lastKeyupAtRef.current = Date.now();
        autoSendNextTranscriptRef.current = true;
        dictation.stop();
        return;
      }
      sendTyped();
    }
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    sendTyped();
  };

  const handleChooseCardOption = useCallback(
    async (card: BotChoiceCard, option: BotChoiceOption) => {
      await sendToBot(choiceAnswer(option), {
        cardId: card.id,
        shownText: option.label,
        includeScreen: false,
      });
    },
    [sendToBot],
  );

  const handleMicPointerDown = () => {
    if (!dictationSupported || dictation.state === "transcribing") return;
    if (dictation.state === "recording") {
      pointerHoldStartedAtRef.current = null;
      lastKeyupAtRef.current = Date.now();
      autoSendNextTranscriptRef.current = true;
      dictation.stop();
      return;
    }
    const now = Date.now();
    pointerHoldStartedAtRef.current = now;
    lastKeydownAtRef.current = now;
    startTake();
  };

  const handleMicPointerUp = () => {
    if (pointerHoldStartedAtRef.current === null) return;
    const now = Date.now();
    const heldMs = now - pointerHoldStartedAtRef.current;
    pointerHoldStartedAtRef.current = null;
    if (dictation.state === "recording" && shouldAutoSendVoice(heldMs, PTT_HOLD_THRESHOLD_MS)) {
      lastKeyupAtRef.current = now;
      autoSendNextTranscriptRef.current = true;
      dictation.stop();
    }
  };

  const hasContent = draft.trim().length > 0 || files.items.length > 0;
  const canSend = !sending && dictation.state !== "transcribing" && hasContent;

  // The reply column opens only when there is something to read in it.
  const hasExchange =
    exchange.userMessage !== null || exchange.botMessages.length > 0 || directReply !== null;

  const isListening = dictation.state === "recording";
  const isTranscribing = dictation.state === "transcribing";
  const botShortcutsMap = summonState?.shortcuts.botShortcuts ?? {};
  const activeBotName = activeBot?.name ?? "";
  // Once the reply area shows something (the instant phrase, steps, text), the field is free again.
  const replyHasText =
    Boolean(directReply?.text) ||
    Boolean(directReply?.phrase) ||
    (directReply?.steps?.length ?? 0) > 0 ||
    (directReply?.cards?.length ?? 0) > 0 ||
    (directReply?.visuals?.length ?? 0) > 0;

  const slotState = deriveSummonSlotState({
    permissionNeed,
    pendingActionTitle: pendingAction ? describeComputerAction(pendingAction.action) : null,
    isListening,
    handsFree: handsFreeListening,
    partialTranscript,
    isTranscribing,
    actionStatusLabel,
    readingScreen,
    waiting:
      (sending && !replyHasText) ||
      (awaitingSince !== null && exchange.botMessages.length === 0 && !replyHasText),
    passingTo:
      directReply?.delegatedBotName && directReply.delegatedBotName !== activeBotName
        ? directReply.delegatedBotName
        : null,
  });

  // Back to the field after any other state: size and focus follow.
  useLayoutEffect(() => {
    if (slotState.kind !== "input") return;
    fitTextarea();
    textareaRef.current?.focus();
  }, [fitTextarea, slotState.kind]);

  const stopActions = useCallback(() => {
    planAbortRef.current = true;
    setActionStatusLabel(null);
    void summonBridge?.cancelComputerAction?.();
  }, [summonBridge]);

  const runPendingAction = useCallback(() => {
    if (!pendingAction) return;
    void executeActionQueue([pendingAction.action, ...pendingAction.remainingSteps], {
      skipFirstConfirm: true,
      note: pendingAction.note,
    });
  }, [executeActionQueue, pendingAction]);

  const replyCollapse = useSummonReplyCollapse(summonBridge, sending);

  if (needsUnoSignIn) {
    return (
      <SummonSignInCard
        containerRef={containerRef}
        signingIn={signingIn}
        onSignIn={() => {
          const bridge = window.desktopBridge?.unoAccount;
          if (!bridge || signingIn) return;
          setSigningIn(true);
          void bridge
            .signIn()
            .then(async (status) => {
              if (status.signedIn) {
                await refreshAccountQueries(queryClient, "signed-in");
                await desktopAccountQuery.refetch();
              }
            })
            .finally(() => setSigningIn(false));
        }}
        onClose={handleClose}
      />
    );
  }

  const screenSource = capturedScreen?.sourceTitle ?? frontmostApp?.appName ?? null;
  const showFirstBotOwn = noBotsYet && firstBotOwn.computers.length > 0;
  const isExpanded = pickerOpen || hasExchange || Boolean(statusError) || showFirstBotOwn;

  return (
    <div ref={containerRef} className="w-full p-2 select-none">
      <div
        className={cn(
          "summon-card drag-region mx-auto flex w-full flex-col overflow-hidden",
          files.dragging && "ring-2 ring-primary/50",
        )}
        style={{ maxWidth: pillTargetWidth }}
        data-expanded={isExpanded ? "true" : "false"}
        data-listening={isListening ? "true" : "false"}
        data-testid="summon-bar"
      >
        <form onSubmit={handleSubmit} className="flex items-center gap-1.5 px-2 py-1">
          <SummonBotPill
            bots={bots}
            botsLoading={botsLoading}
            botsUnavailable={botsUnavailable}
            activeBot={activeBot}
            activeBotId={activeBotId}
            showSwitchCue={showBotCue}
            moreOpen={pickerOpen}
            onToggleMore={() => setPickerOpen((prev) => !prev)}
            onCycleBot={(delta) => {
              const next = cycleSummonBot(bots, activeBotId, delta);
              if (next) selectBot(next.id, { preserveListening: isListening });
            }}
            creatingBot={creatingBot}
            checkingComputers={firstBotOwn.checking}
            onCreateFirstBot={() => void handleCreateFirstBot()}
          />

          <SummonSlot
            state={slotState}
            appNameForPermissions={summonState?.permissions.appNameForPermissions}
            audioLevelRef={dictation.audioLevelRef}
            onStop={stopActions}
            onConfirm={runPendingAction}
            onCancelConfirm={() => {
              setPendingAction(null);
              textareaRef.current?.focus();
            }}
            onAllowPermission={(kind) => {
              void summonBridge?.openPermissionSettings(kind);
              deferPermission();
            }}
            onDismissPermission={deferPermission}
            input={
              <textarea
                ref={textareaRef}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={onTextareaKeyDown}
                rows={1}
                autoFocus
                placeholder={summonInputPlaceholder(activeBot?.name ?? null, bots.length)}
                aria-label={activeBot ? `Message ${activeBot.name}` : "Message"}
                data-testid="summon-input"
                className="block max-h-24 w-full resize-none bg-transparent py-2.5 ps-1 pe-1 text-[0.8125rem] leading-5 text-foreground outline-none placeholder:text-muted-foreground/75 select-text"
              />
            }
          />

          {dictationSupported && dictation.canRetry && dictation.state === "idle" ? (
            <DictationRetryChip
              onRetry={dictation.retry}
              onSave={unheard && primaryEnvironmentId ? () => void saveUnheard() : undefined}
              saved={unheard?.saved === true}
              onDiscard={dictation.discardRetry}
            />
          ) : null}

          <SummonBoardDot
            totalRunningTasks={totalRunningTasks}
            needsYouCount={needsYouItems.length}
            onOpenInMain={handleOpenInMain}
          />

          {eyes.camera ? <SummonCamera stream={eyes.camera} videoRef={eyes.videoRef} /> : null}

          <SummonControls
            dictationSupported={dictationSupported}
            isListening={isListening}
            isTranscribing={isTranscribing}
            hasDraft={hasContent && !isListening}
            canSend={canSend}
            sending={sending}
            micMissing={micRefused}
            onMicPointerDown={handleMicPointerDown}
            onMicPointerUp={handleMicPointerUp}
            showScreenControl={Boolean(summonBridge)}
            seesScreen={seesScreen}
            cameraOn={eyes.camera !== null}
            screenKey={summonState?.shortcuts.screenShortcut}
            listenKey={summonState?.shortcuts.toggleShortcut}
            screenMissing={screenRefused}
            screenSource={screenSource}
            onToggleScreen={toggleSeesScreen}
            moreOpen={pickerOpen}
            onToggleMore={() => setPickerOpen((prev) => !prev)}
          />
        </form>

        {files.items.length > 0 ? (
          <div
            className="flex flex-wrap items-end gap-1.5 px-3.5 pb-2"
            data-testid="summon-attachments"
          >
            <BotAttachmentChips items={files.items} onRemove={files.remove} />
          </div>
        ) : null}

        {showFirstBotOwn ? (
          <div className="summon-state px-3.5 pb-2.5" data-testid="summon-first-bot-computers">
            <OwnComputersChoice
              lang="en"
              computers={firstBotOwn.computers}
              off={firstBotOwn.off}
              onChange={firstBotOwn.setOff}
              disabled={creatingBot}
            />
          </div>
        ) : null}

        {statusError ? (
          <div
            className="summon-state flex items-center gap-2 px-3.5 pb-2 text-xs"
            role="alert"
            data-testid="summon-error"
          >
            <span className="min-w-0 flex-1 truncate text-destructive">{statusError}</span>
            <TextAction onClick={() => setStatusError(null)}>Dismiss</TextAction>
          </div>
        ) : null}

        {pickerOpen ? (
          <>
            <div className="summon-divider" />
            <SummonMorePanel
              bots={bots}
              activeBotId={activeBotId}
              botShortcutsMap={botShortcutsMap}
              onSelectBot={(botId) => selectBot(botId, { preserveListening: isListening })}
              summonBridge={summonBridge}
              showVoiceControl={Boolean(summonBridge?.speak)}
              voiceReplyEnabled={voiceReplyEnabled}
              onToggleVoiceReply={toggleVoiceReply}
              onOpenInMain={handleOpenInMain}
              hasExchange={hasExchange}
              onNewConversation={() => {
                handleResetSession();
                setPickerOpen(false);
              }}
              onClose={handleClose}
            />
          </>
        ) : hasExchange && replyCollapse.collapsed && !sending ? (
          <SummonLastReplyChip
            text={lastReplyLine(directReply, exchange.botMessages)}
            onExpand={replyCollapse.expand}
            onDismiss={() => {
              setDirectReply(null);
              setSessionBaselineSeq(maxMessageSeq(streamQuery.data?.messages ?? []));
            }}
          />
        ) : hasExchange ? (
          <>
            <div className="summon-divider" />
            <SummonReplyPane
              scrollRef={replyScrollRef}
              onScroll={handleReplyScroll}
              maxHeightPx={replyMaxHeight}
              directReply={directReply}
              exchangeUserMessage={exchange.userMessage}
              exchangeBotMessages={exchange.botMessages}
              taskById={taskById}
              activeBotId={activeBotId}
              activeBotName={activeBotName}
              busy={sending}
              showTimings={showTimings}
              summonBridge={summonBridge}
              onChooseBotCard={handleChooseCardOption}
              onSendFollowUp={async (followUpText, opts) => {
                await sendToBot(followUpText, {
                  includeScreen: false,
                  ...(opts?.forceBotDirect ? { forceBotDirect: true } : {}),
                  ...(opts?.shownText ? { shownText: opts.shownText } : {}),
                });
              }}
              onCollapse={() => {
                replyCollapse.collapse();
                textareaRef.current?.focus();
              }}
            />
          </>
        ) : null}
      </div>
    </div>
  );
}
