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
import { useDictation, isDictationSupported } from "../../hooks/useDictation";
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
import { DESKTOP_ACCOUNT_STATUS_QUERY_KEY } from "./DesktopSignInGate";
import { useBotNeedsYouItems } from "./HomeBotSections";
import {
  buildSharedBoardOrchestratorSummary,
  describeComputerAction,
  readPersistedJarvisTurns,
  writePersistedJarvisTurns,
  type JarvisContextTurn,
} from "./jarvisContract";
import {
  cycleSummonBot,
  extractSummonExchange,
  PTT_HOLD_THRESHOLD_MS,
  resolveArrowBotSwitchDelta,
  resolveSummonBot,
  shouldAutoSendVoice,
  shouldSuppressSummonTriggerKey,
  shouldTypeCancelListening,
  SUMMON_PILL_COMPACT_WIDTH,
  SUMMON_PILL_WIDE_WIDTH,
  type SummonTriggerKeyGuard,
} from "./summonBar.logic";
import {
  type ScreenPermissionBanner,
  SummonBoardDot,
  SummonBotPill,
  SummonControls,
  SummonMorePanel,
  SummonSignInCard,
} from "./SummonChrome";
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
  readSeesScreenPref,
  readVoiceReplyPref,
  replyMaxHeightPx,
  SEES_SCREEN_STORAGE_KEY,
  VOICE_REPLY_STORAGE_KEY,
  writePref,
} from "./SummonPrefs";
import { runSummonActionQueue, type SummonPendingAction } from "./SummonActions";
import { deriveSummonSlotState, SummonSlot } from "./SummonSlot";
import { TextAction } from "./uno2Layout";
import { type ScreenCaptureSuccess, useSummonTurn } from "./useSummonTurn";

const SPACE_PTT_ARM_DELAY_MS = 180;
const QUICK_FALLBACK_MEMORY_KEY = "__quick__";

export function SummonBar() {
  const summonBridge = typeof window !== "undefined" ? window.desktopBridge?.summon : undefined;
  const queryClient = useQueryClient();
  const stageChannel = useIsStageChannel();
  const gateDesktopSignIn = isElectron && stageChannel && Boolean(window.desktopBridge?.unoAccount);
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
    bots,
    isLoading: botsLoading,
    isError: botsError,
    connecting: botsConnecting,
  } = useFluidBots({ enabled: !needsUnoSignIn });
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
  const [seesScreen, setSeesScreen] = useState<boolean>(() => readSeesScreenPref());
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

  // Push-to-talk coordination refs
  const pttStartedAtRef = useRef<number | null>(null);
  const pttTriggerKeyRef = useRef<string | null>(null);
  const botHoldTimerRef = useRef<number | null>(null);
  const botHoldKeyRef = useRef<string | null>(null);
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
    return () => observer.disconnect();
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
    scroller.scrollTop = scroller.scrollHeight;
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
    setSelectedBotId,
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

  // "Sees your screen": every turn carries the active window unless it is off.
  const screenRefused = isPermissionRefused(summonState?.permissions.screen);
  const grabScreenForTurn = useCallback(async (): Promise<ScreenCaptureSuccess | null> => {
    if (capturedScreen) return capturedScreen;
    if (!seesScreen || screenRefused || !summonBridge) return null;
    try {
      const result = await summonBridge.captureScreen("window");
      if (result.ok) return result;
      if (result.reason === "permission-denied") {
        setPermissionBanner({ kind: "screen", message: result.message });
      }
    } catch {
      // A turn without the screen is better than no turn.
    }
    return null;
  }, [capturedScreen, screenRefused, seesScreen, summonBridge]);

  const sendToBot = useCallback(
    async (
      rawText: string,
      options?: {
        readonly cardId?: string;
        readonly includeScreen?: boolean;
        readonly forceBotDirect?: boolean;
      },
    ): Promise<boolean> => {
      if (!rawText.trim() && !capturedScreen && !options?.cardId) return false;
      return await runJarvisTurn({
        text: rawText,
        screen: options?.includeScreen === false ? null : await grabScreenForTurn(),
        ...(options?.cardId ? { cardId: options.cardId } : {}),
        ...(options?.forceBotDirect ? { forceBotDirect: true } : {}),
      });
    },
    [capturedScreen, grabScreenForTurn, runJarvisTurn],
  );

  const sendToBotRef = useRef(sendToBot);
  sendToBotRef.current = sendToBot;

  // A take that failed while auto-sending is sent as soon as Retry hears it.
  const retrySendRef = useRef(false);
  const dictation = useDictation({
    micPermissionStatus: summonState?.permissions.microphone,
    onLiveStart: () => {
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
      autoSendNextTranscriptRef.current = false;
      retrySendRef.current = false;
      if (autoSend) {
        const combined = draft.trim() ? `${draft.trim()} ${text}` : text;
        void sendToBotRef.current(combined);
      } else {
        setDraft((prev) => (prev.trim() ? `${prev.trim()} ${text}` : text));
        textareaRef.current?.focus();
      }
    },
    onError: (message, retry) => {
      setPartialTranscript("");
      // Never guess words: a failed take waits for Retry (and is then sent).
      retrySendRef.current = autoSendNextTranscriptRef.current && retry !== null;
      autoSendNextTranscriptRef.current = false;
      if (/denied|microphone access/i.test(message)) {
        setPermissionBanner({
          kind: "microphone",
          message:
            "Microphone access is off for Uno Work. Allow it in System Settings → Privacy & Security → Microphone.",
        });
      } else {
        setStatusError(retry ? "Couldn't hear that — tap Retry." : message);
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

  const toggleSeesScreen = useCallback(() => {
    const next = !seesScreen;
    setSeesScreen(next);
    writePref(SEES_SCREEN_STORAGE_KEY, next);
    if (!next) {
      setCapturedScreen(null);
      if (permissionBanner?.kind === "screen") setPermissionBanner(null);
      return;
    }
    if (screenRefused) {
      setPermissionDeferred(false);
      setPermissionBanner({ kind: "screen", message: "" });
      return;
    }
    void captureScreen("window");
  }, [captureScreen, permissionBanner?.kind, screenRefused, seesScreen]);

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

  // Pin window open whenever conversation, draft, recording, transcribing, action, or drawer is active.
  const isPinned =
    draft.trim().length > 0 ||
    sending ||
    readingScreen ||
    runningAction ||
    pendingAction !== null ||
    awaitingSince !== null ||
    dictation.state !== "idle" ||
    exchange.userMessage !== null ||
    exchange.botMessages.length > 0 ||
    directReply !== null ||
    permissionBanner !== null ||
    statusError !== null ||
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
        setCapturedScreen(null);
        setHandsFreeListening(false);
        audioPlayerRef.current?.stop();
        void summonBridge.stopSpeaking?.();
        setPickerOpen(false);
        if (botHoldTimerRef.current !== null) {
          window.clearTimeout(botHoldTimerRef.current);
          botHoldTimerRef.current = null;
        }
        botHoldKeyRef.current = null;
        pttStartedAtRef.current = null;
        pttTriggerKeyRef.current = null;
        if (dictation.state === "recording") {
          dictation.cancel();
        }
        return;
      }

      if (event.type === "stt-partial") {
        setPartialTranscript(event.text);
        return;
      }

      if (event.type === "ptt-hands-free") {
        if (dictation.state === "recording") {
          setHandsFreeListening(true);
          pttStartedAtRef.current = null;
          pttTriggerKeyRef.current = null;
        }
        return;
      }

      if (event.type === "ptt-start") {
        setPartialTranscript("");
        setHandsFreeListening(false);
        if (seesScreen && !screenRefused && !capturedScreen) void captureScreen("window");
        if (event.botId && event.botId !== selectedBotId) {
          setSelectedBotId(event.botId);
          writeLastBotId(event.botId);
          triggerBotCue();
        }
        lastKeydownAtRef.current = event.triggeredAtMs;
        triggerKeyGuardRef.current = { openedAtMs: Date.now(), triggerKey: null };
        if (botHoldTimerRef.current !== null) {
          window.clearTimeout(botHoldTimerRef.current);
          botHoldTimerRef.current = null;
        }
        botHoldKeyRef.current = null;
        if (dictation.state === "idle") {
          pttStartedAtRef.current = event.triggeredAtMs;
          pttTriggerKeyRef.current = null;
          void dictation.start();
        }
        return;
      }

      if (event.type === "ptt-release") {
        setHandsFreeListening(false);
        if (botHoldTimerRef.current !== null) {
          window.clearTimeout(botHoldTimerRef.current);
          botHoldTimerRef.current = null;
        }
        botHoldKeyRef.current = null;
        if (dictation.state === "recording") {
          lastKeyupAtRef.current = Date.now();
          pttStartedAtRef.current = null;
          pttTriggerKeyRef.current = null;
          autoSendNextTranscriptRef.current = true;
          dictation.stop();
        } else {
          // Abort if getUserMedia is still opening so a quick tap never records in the background.
          dictation.stop();
        }
        return;
      }

      if (event.type === "ptt-key-up") {
        // Released before the hold threshold → quick tap on a bot shortcut: stay in text mode.
        if (
          botHoldTimerRef.current !== null &&
          (botHoldKeyRef.current === null ||
            event.key === botHoldKeyRef.current ||
            event.key === " ")
        ) {
          window.clearTimeout(botHoldTimerRef.current);
          botHoldTimerRef.current = null;
          botHoldKeyRef.current = null;
          return;
        }
        if (
          dictation.state === "recording" &&
          pttStartedAtRef.current !== null &&
          (pttTriggerKeyRef.current === null ||
            event.key === pttTriggerKeyRef.current ||
            event.key === " ")
        ) {
          const heldMs = Date.now() - pttStartedAtRef.current;
          lastKeyupAtRef.current = Date.now();
          if (shouldAutoSendVoice(heldMs)) {
            pttStartedAtRef.current = null;
            pttTriggerKeyRef.current = null;
            autoSendNextTranscriptRef.current = true;
            dictation.stop();
          } else {
            // Short tap (<280ms): stay in hands-free mode until Enter or second press.
            setHandsFreeListening(true);
            pttStartedAtRef.current = null;
            pttTriggerKeyRef.current = null;
          }
        }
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

      if (botHoldTimerRef.current !== null) {
        window.clearTimeout(botHoldTimerRef.current);
        botHoldTimerRef.current = null;
      }
      botHoldKeyRef.current = null;

      // "Sees your screen": grab the window the person is looking at now, before they speak or type.
      if (event.mode !== "screen" && seesScreen && !screenRefused && !capturedScreen) {
        void captureScreen("window");
      }

      if (event.mode === "voice") {
        if (dictation.state === "recording") {
          // Second tap of the voice hotkey in hands-free mode stops and sends!
          setHandsFreeListening(false);
          pttStartedAtRef.current = null;
          pttTriggerKeyRef.current = null;
          autoSendNextTranscriptRef.current = true;
          dictation.stop();
        } else if (dictation.state === "idle") {
          setHandsFreeListening(false);
          pttStartedAtRef.current = Date.now();
          pttTriggerKeyRef.current = event.triggerKey ?? "Alt";
          void dictation.start();
        }
      } else if (event.mode === "screen") {
        void captureScreen("window");
      } else if (event.holdToTalkArmed && dictation.state === "idle") {
        // Per-bot global hotkey: quick tap stays in text mode; holding past threshold starts voice PTT.
        botHoldKeyRef.current = event.triggerKey ?? null;
        botHoldTimerRef.current = window.setTimeout(() => {
          botHoldTimerRef.current = null;
          pttStartedAtRef.current = Date.now() - PTT_HOLD_THRESHOLD_MS;
          pttTriggerKeyRef.current = botHoldKeyRef.current;
          botHoldKeyRef.current = null;
          void dictation.start();
        }, PTT_HOLD_THRESHOLD_MS);
      }
    });
  }, [
    captureScreen,
    capturedScreen,
    dictation,
    gateDesktopSignIn,
    screenRefused,
    seesScreen,
    queryClient,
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

  const handleCreateFirstBot = useCallback(async () => {
    if (creatingBot) return;
    setCreatingBot(true);
    setStatusError(null);
    try {
      const created = await getSharedFluidBotsClient().createBot({
        name: "Nova",
        role: "Personal assistant",
      });
      setSelectedBotId(created.id);
      writeLastBotId(created.id);
      void summonBridge?.notifyBotUpdated(created.id);
      await queryClient.invalidateQueries({ queryKey: uno2QueryKeys.bots });
    } catch {
      setStatusError("Couldn't create bot right now — try again.");
    } finally {
      setCreatingBot(false);
    }
  }, [creatingBot, queryClient, summonBridge]);

  const handleOpenInMain = useCallback(() => {
    if (!activeBotId) return;
    void summonBridge?.openInMainWindow(activeBotId);
  }, [activeBotId, summonBridge]);

  // Global keyboard shortcuts while the Quick Bar window is focused.
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (
        shouldSuppressSummonTriggerKey(event, triggerKeyGuardRef.current, Date.now(), {
          holdTriggerKey: botHoldKeyRef.current ?? pttTriggerKeyRef.current,
        })
      ) {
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
          pttStartedAtRef.current = null;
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

      // Instant bot switching with ArrowLeft / ArrowRight when input is empty or listening,
      // and always with Cmd+ArrowLeft / Cmd+ArrowRight!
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
        pttStartedAtRef.current = null;
        pttTriggerKeyRef.current = null;
        setHandsFreeListening(false);
        autoSendNextTranscriptRef.current = true;
        dictation.stop();
        return;
      }

      // Typing characters while listening smoothly cancels mic and switches into text input!
      if (dictation.state === "recording" && shouldTypeCancelListening(event)) {
        event.preventDefault();
        pttStartedAtRef.current = null;
        pttTriggerKeyRef.current = null;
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
      if (mod && !event.shiftKey && !event.altKey && /^[1-9]$/.test(event.key)) {
        const index = Number(event.key) - 1;
        const target = bots[index];
        if (target) {
          event.preventDefault();
          selectBot(target.id);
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
      if (
        dictation.state === "recording" &&
        pttStartedAtRef.current !== null &&
        (event.key === pttTriggerKeyRef.current || event.key === "Alt" || event.key === "Control")
      ) {
        const heldMs = Date.now() - pttStartedAtRef.current;
        pttStartedAtRef.current = null;
        pttTriggerKeyRef.current = null;
        if (shouldAutoSendVoice(heldMs)) {
          lastKeyupAtRef.current = Date.now();
          autoSendNextTranscriptRef.current = true;
          dictation.stop();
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
    // Typing any key immediately confirms text mode and cancels pending hold-to-talk arm.
    if (botHoldTimerRef.current !== null && !event.repeat) {
      window.clearTimeout(botHoldTimerRef.current);
      botHoldTimerRef.current = null;
      botHoldKeyRef.current = null;
    }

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
          void dictation.start();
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
      void sendToBot(draft);
    }
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    void sendToBot(draft);
  };

  const handleChooseCardOption = useCallback(
    async (card: BotChoiceCard, option: BotChoiceOption) => {
      await sendToBot(choiceAnswer(option), { cardId: card.id, includeScreen: false });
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
    void dictation.start();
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

  const canSend = !sending && dictation.state !== "transcribing" && draft.trim().length > 0;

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
  const isExpanded = pickerOpen || hasExchange || Boolean(statusError);

  return (
    <div ref={containerRef} className="w-full p-2 select-none">
      <div
        className="summon-card drag-region mx-auto flex w-full flex-col overflow-hidden"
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
                placeholder={activeBot ? `Ask ${activeBot.name}…` : "Ask anything…"}
                aria-label={activeBot ? `Message ${activeBot.name}` : "Message"}
                data-testid="summon-input"
                className="block max-h-24 w-full resize-none bg-transparent py-2.5 ps-1 pe-1 text-[0.8125rem] leading-5 text-foreground outline-none placeholder:text-muted-foreground/75 select-text"
              />
            }
          />

          {dictationSupported && dictation.canRetry && dictation.state === "idle" ? (
            <DictationRetryChip onRetry={dictation.retry} onDiscard={dictation.discardRetry} />
          ) : null}

          <SummonBoardDot
            totalRunningTasks={totalRunningTasks}
            needsYouCount={needsYouItems.length}
            onOpenInMain={handleOpenInMain}
          />

          <SummonControls
            dictationSupported={dictationSupported}
            isListening={isListening}
            isTranscribing={isTranscribing}
            hasDraft={draft.trim().length > 0 && !isListening}
            canSend={canSend}
            sending={sending}
            micMissing={micRefused}
            onMicPointerDown={handleMicPointerDown}
            onMicPointerUp={handleMicPointerUp}
            showScreenControl={Boolean(summonBridge)}
            seesScreen={seesScreen}
            screenMissing={screenRefused}
            screenSource={screenSource}
            onToggleScreen={toggleSeesScreen}
            moreOpen={pickerOpen}
            onToggleMore={() => setPickerOpen((prev) => !prev)}
          />
        </form>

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
