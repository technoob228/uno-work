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
  DesktopJarvisTelemetryEntry,
  DesktopSummonCaptureMode,
  DesktopSummonCaptureResult,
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
import { readLocalApi } from "../../localApi";
import { useIsStageChannel } from "../../unoChannel";
import {
  maxMessageSeq,
  mergeStreamWithOptimistic,
  type OptimisticUserMessage,
} from "../../uno2/botStreamState";
import { getSharedFluidBotsClient, isActiveBotTask } from "../../uno2/fluidBotsClient";
import type { BotChoiceCard, BotChoiceOption, BotTask } from "../../uno2/types";
import {
  readLastBotId,
  uno2QueryKeys,
  useAllBotTasksMap,
  useBotStream,
  useFluidBots,
  writeLastBotId,
} from "../../uno2/useUno2Data";
import { DictationRetryChip } from "../chat/DictationRetry";
import { choiceAnswer } from "./BotCards";
import { DESKTOP_ACCOUNT_STATUS_QUERY_KEY } from "./DesktopSignInGate";
import { useBotNeedsYouItems } from "./HomeBotSections";
import {
  buildJarvisWorkspaceContext,
  buildQuickBarRecordItems,
  describeComputerAction,
  getJarvisOrchestratorBridge,
  mergeBotAndSessionTurns,
  readPersistedJarvisTurns,
  resolveDelegatedBot,
  streamJarvisRequest,
  writePersistedJarvisTurns,
  type JarvisContextTurn,
  type JarvisExecutedStepSummary,
  type JarvisRichCard,
} from "./jarvisContract";
import {
  buildScreenActivePanel,
  cycleSummonBot,
  extractSummonExchange,
  PTT_HOLD_THRESHOLD_MS,
  resolveSummonBot,
  shouldAutoSendVoice,
  shouldSuppressSummonTriggerKey,
  type SummonTriggerKeyGuard,
} from "./summonBar.logic";
import {
  type ScreenPermissionBanner,
  SummonControls,
  SummonHeader,
  SummonMorePanel,
  SummonSignInCard,
} from "./SummonChrome";
import { createSummonPcmAudioPlayer, type SummonPcmAudioPlayer } from "./summonAudioPlayer";
import { type DirectReplyState, SummonReplyPane } from "./SummonReplyPane";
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

type ScreenCaptureSuccess = Extract<DesktopSummonCaptureResult, { ok: true }>;

const MAX_JARVIS_LOOP_ROUNDS = 10;
const MAX_JARVIS_LOOP_MS = 60_000;
const MAX_CONSECUTIVE_STEP_FAILURES = 2;

const SPACE_PTT_ARM_DELAY_MS = 180;
const BOTS_UNAVAILABLE_LINE = "Боты сейчас недоступны, попробую позже";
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

  // Auto-fit textarea height (skipped while hidden: it would measure 0).
  const fitTextarea = useCallback(() => {
    const el = textareaRef.current;
    if (!el || el.offsetParent === null) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
  }, []);
  useLayoutEffect(() => {
    fitTextarea();
  }, [draft, fitTextarea]);

  // Keep the Electron overlay window tightly fitted to the card's actual height.
  useEffect(() => {
    if (!summonBridge) return;
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const reportSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.height > 0) {
        void summonBridge.resize({ height: Math.ceil(rect.height) });
      }
    };
    reportSize();
    const observer = new ResizeObserver(reportSize);
    observer.observe(el);
    return () => observer.disconnect();
  }, [summonBridge]);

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
  }, [exchange.botMessages.length, awaitingSince, directReply?.text, directReply?.cards?.length]);
  const handleReplyScroll = useCallback(() => {
    const scroller = replyScrollRef.current;
    if (!scroller) return;
    stickToBottomRef.current =
      scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 24;
  }, []);

  const executeActionQueue = useCallback(
    (
      steps: readonly DesktopComputerAction[],
      options?: {
        readonly skipFirstConfirm?: boolean;
        readonly note?: string;
        readonly telemetry?: { readonly baseAt: number; readonly stepDoneMs: number[] };
      },
    ) =>
      runSummonActionQueue(summonBridge, steps, options, {
        abortRef: planAbortRef,
        setStatusError,
        setPendingAction,
        setPermissionBanner,
        setRunningAction,
        setActionStatusLabel,
        setDirectReply,
      }),
    [summonBridge],
  );

  const dispatchToFluidBot = useCallback(
    async (
      targetBotId: string,
      finalText: string,
      options?: {
        readonly cardId?: string;
        readonly activePanel?: ReturnType<typeof buildScreenActivePanel>;
        readonly switchBot?: boolean;
      },
    ): Promise<boolean> => {
      if (options?.switchBot && targetBotId !== activeBotId) {
        setSelectedBotId(targetBotId);
        writeLastBotId(targetBotId);
        setSessionBaselineSeq(null);
      }
      const isSameBot = targetBotId === activeBotId;
      const currentMaxSeq = isSameBot ? maxMessageSeq(streamQuery.data?.messages ?? []) : 0;
      if (isSameBot) {
        setSessionBaselineSeq((prev) => (prev === null ? currentMaxSeq : prev));
        setOptimisticUser({
          id: `summon-opt-${Date.now()}`,
          text: finalText,
          created_at: new Date().toISOString(),
          baselineMaxSeq: currentMaxSeq,
        });
      }
      setAwaitingSince(new Date().toISOString());

      const client = getSharedFluidBotsClient();
      const streamStepRef = { step: 0, text: "" };
      const response = await client.sendMessageStream(
        targetBotId,
        {
          text: finalText,
          surface: "quick",
          ...(options?.cardId ? { card_id: options.cardId } : {}),
          ...(options?.activePanel ? { active_panel: options.activePanel } : {}),
        },
        {
          onDelta: (step, delta) => {
            if (step !== streamStepRef.step) {
              streamStepRef.step = step;
              streamStepRef.text = delta;
            } else {
              streamStepRef.text += delta;
            }
            const nextText = streamStepRef.text;
            setDirectReply((prev) => ({
              text: nextText,
              model: prev?.model ?? "bot",
              ...(prev?.prompt ? { prompt: prev.prompt } : { prompt: finalText }),
              ...(prev?.delegatedBotId ? { delegatedBotId: prev.delegatedBotId } : {}),
              ...(prev?.delegatedBotName ? { delegatedBotName: prev.delegatedBotName } : {}),
              streaming: true,
            }));
          },
        },
      );
      if (response.reply?.text) {
        const replyText = response.reply.text;
        setDirectReply((prev) =>
          prev
            ? { ...prev, text: replyText, streaming: false }
            : { text: replyText, model: "bot", prompt: finalText, streaming: false },
        );
      }

      writeLastBotId(targetBotId);
      void summonBridge?.notifyBotUpdated(targetBotId);
      await queryClient.invalidateQueries({
        queryKey: uno2QueryKeys.botStream(targetBotId),
      });

      if (!response.queued && response.reply) {
        setAwaitingSince(null);
        setOptimisticUser(null);
      }
      return true;
    },
    [activeBotId, queryClient, streamQuery.data?.messages, summonBridge],
  );

  const runJarvisTurn = useCallback(
    async (input: {
      readonly text?: string;
      readonly audioBase64?: string;
      readonly audioMimeType?: string;
      readonly screen?: ScreenCaptureSuccess | null;
      readonly forceBotDirect?: boolean;
      readonly cardId?: string;
    }): Promise<boolean> => {
      const text = input.text?.trim() ?? "";
      const screenToAttach = input.screen ?? null;
      const hasAudio = Boolean(input.audioBase64);
      if ((!text && !hasAudio && !screenToAttach) || sending) {
        return false;
      }

      setStatusError(null);
      setPendingAction(null);
      setPickerOpen(false);
      setSending(true);
      if (screenToAttach) setReadingScreen(true);

      // Card clicks or explicit "Send to bot" bypass fast perception and go directly to the bot.
      if (input.cardId || input.forceBotDirect) {
        if (!activeBotId || botsUnavailable) {
          setStatusError(BOTS_UNAVAILABLE_LINE);
          setSending(false);
          setReadingScreen(false);
          return false;
        }
        const finalText = text || "What's on my screen right now?";
        setDirectReply(null);
        if (!input.cardId) setDraft("");
        try {
          let activePanel = undefined;
          if (screenToAttach) {
            let description: string | null = null;
            const localApi = readLocalApi();
            if (localApi?.server.describeScreen) {
              try {
                const described = await localApi.server.describeScreen({
                  imageBase64: screenToAttach.imageBase64,
                  mimeType: screenToAttach.mimeType,
                  sourceTitle: screenToAttach.sourceTitle,
                  promptHint: finalText,
                });
                description = described.description;
              } catch {
                // continue without vision summary
              }
            }
            activePanel = buildScreenActivePanel(screenToAttach, description);
            setCapturedScreen(null);
          }
          setReadingScreen(false);
          return await dispatchToFluidBot(activeBotId, finalText, {
            ...(input.cardId ? { cardId: input.cardId } : {}),
            ...(activePanel ? { activePanel } : {}),
          });
        } catch {
          setAwaitingSince(null);
          setOptimisticUser(null);
          setStatusError(BOTS_UNAVAILABLE_LINE);
          return false;
        } finally {
          setSending(false);
          setReadingScreen(false);
        }
      }

      if (!hasAudio) {
        setDraft("");
      }
      setDirectReply({
        text: "",
        model: "anthropic/claude-haiku-5.5",
        ...(text ? { prompt: text } : {}),
        streaming: true,
      });

      const mergedHistory = mergeBotAndSessionTurns(streamQuery.data?.messages ?? [], recentTurns);
      const context = buildJarvisWorkspaceContext({
        bots,
        activeBot,
        tasksByBotId: allBotTasksQuery.data ?? {},
        needsYouItems,
        frontmostApp,
        canControlMac: Boolean(summonBridge?.executeComputerAction),
        accessibilityGranted: summonState?.permissions.accessibility === "granted",
        screenGranted: summonState?.permissions.screen === "granted",
        ...(summonState?.permissions.appNameForPermissions
          ? { permissionAppName: summonState.permissions.appNameForPermissions }
          : {}),
        recentTurns: mergedHistory,
      });

      let delegatedOnce = false;
      let liveTranscript = "";
      let liveDelegatedBot: { id: string; name: string } | null = null;
      const liveCards: JarvisRichCard[] = [];

      // Per-command latency telemetry milestones (JARVIS_ARCHITECTURE.md §7.7).
      // For voice commands every milestone is measured relative to key release (`keyup = 0`).
      const commandStartedAt = Date.now();
      const keydownAt = lastKeydownAtRef.current;
      const keyupAt = hasAudio
        ? (lastKeyupAtRef.current ?? commandStartedAt)
        : lastKeyupAtRef.current;
      lastKeydownAtRef.current = null;
      lastKeyupAtRef.current = null;
      const originAt = hasAudio && keyupAt !== null ? keyupAt : commandStartedAt;
      const commandId = `cmd-${commandStartedAt}`;
      let sttMs: number | null = null;
      let transcriptFinalMs: number | null = null;
      let firstTokenMs: number | null = null;
      let firstTextPaintedMs: number | null = null;
      let firstAudioMs: number | null = null;
      let planReceivedMs: number | null = null;
      const stepDoneMs: number[] = [];
      let loopRounds = 1;
      let paintPromise: Promise<void> | null = null;
      let ttsSessionId: string | null = null;
      let ttsStreamPendingDeltas: string[] = [];
      let ttsStreamEnded = false;

      audioPlayerRef.current?.stop();
      void summonBridge?.stopSpeaking?.();
      onFirstTtsAudioRef.current = () => {
        if (firstAudioMs === null) {
          firstAudioMs = Date.now() - originAt;
        }
      };

      if (voiceReplyEnabled && summonBridge?.speakStreamStart) {
        void summonBridge
          .speakStreamStart()
          .then((id) => {
            ttsSessionId = id;
            for (const queued of ttsStreamPendingDeltas) {
              void summonBridge.speakStreamDelta?.({ sessionId: id, delta: queued });
            }
            ttsStreamPendingDeltas = [];
            if (ttsStreamEnded) {
              void summonBridge.speakStreamFinish?.(id);
            }
          })
          .catch(() => undefined);
      }

      try {
        const result = await streamJarvisRequest(
          {
            ...(text ? { text } : {}),
            ...(input.audioBase64 ? { audioBase64: input.audioBase64 } : {}),
            ...(input.audioMimeType ? { audioMimeType: input.audioMimeType } : {}),
            ...(screenToAttach
              ? {
                  imageBase64: screenToAttach.imageBase64,
                  imageMimeType: screenToAttach.mimeType,
                  sourceTitle: screenToAttach.sourceTitle,
                }
              : {}),
            context,
          },
          {
            onMeta: ({ model, ttftMs }) => {
              setReadingScreen(false);
              if (firstTokenMs === null) firstTokenMs = Date.now() - originAt;
              setDirectReply((prev) => ({
                text: prev?.text ?? "",
                model,
                ttftMs,
                ...(prev?.sttMs !== undefined ? { sttMs: prev.sttMs } : {}),
                ...(prev?.transcript ? { transcript: prev.transcript } : {}),
                ...(prev?.prompt ? { prompt: prev.prompt } : {}),
                ...(prev?.cards ? { cards: prev.cards } : {}),
                streaming: true,
              }));
            },
            onTranscript: (spoken, serverSttMs) => {
              liveTranscript = spoken;
              transcriptFinalMs = Date.now() - originAt;
              if (typeof serverSttMs === "number") sttMs = serverSttMs;
              setDraft("");
              setDirectReply((prev) => ({
                text: prev?.text ?? "",
                model: prev?.model ?? "anthropic/claude-haiku-5.5",
                transcript: spoken,
                ...(typeof serverSttMs === "number" ? { sttMs: serverSttMs } : {}),
                ...(prev?.ttftMs !== undefined ? { ttftMs: prev.ttftMs } : {}),
                ...(prev?.cards ? { cards: prev.cards } : {}),
                streaming: true,
              }));
            },
            onCard: (card) => {
              liveCards.push(card);
              setDirectReply((prev) => ({
                text: prev?.text ?? "",
                model: prev?.model ?? "anthropic/claude-haiku-5.5",
                ...(prev?.transcript ? { transcript: prev.transcript } : {}),
                ...(prev?.prompt ? { prompt: prev.prompt } : {}),
                ...(prev?.sttMs !== undefined ? { sttMs: prev.sttMs } : {}),
                ...(prev?.ttftMs !== undefined ? { ttftMs: prev.ttftMs } : {}),
                ...(prev?.delegatedBotId ? { delegatedBotId: prev.delegatedBotId } : {}),
                ...(prev?.delegatedBotName ? { delegatedBotName: prev.delegatedBotName } : {}),
                cards: [...liveCards],
                streaming: prev?.streaming ?? true,
              }));
            },
            onDirective: (directive) => {
              setReadingScreen(false);
              if (directive.kind === "delegate" && !delegatedOnce) {
                delegatedOnce = true;
                const bridge = getJarvisOrchestratorBridge();
                const targetBot = resolveDelegatedBot(bots, directive.botId, activeBotId);
                const resolvedId = targetBot?.id ?? activeBotId;
                const resolvedName = targetBot?.name ?? activeBot?.name ?? "Bot";
                if (!resolvedId || botsUnavailable) {
                  setStatusError(BOTS_UNAVAILABLE_LINE);
                  return;
                }
                liveDelegatedBot = { id: resolvedId, name: resolvedName };
                const taskText =
                  directive.task.trim() ||
                  [text, liveTranscript].filter(Boolean).join(" ").trim() ||
                  "Help with my request";
                const activePanel = screenToAttach
                  ? buildScreenActivePanel(screenToAttach, directive.screenSummary || null)
                  : undefined;
                setCapturedScreen(null);
                setDirectReply((prev) => ({
                  text: prev?.text ?? "",
                  model: prev?.model ?? "anthropic/claude-haiku-5.5",
                  ...(prev?.transcript ? { transcript: prev.transcript } : {}),
                  ...(prev?.prompt ? { prompt: prev.prompt } : {}),
                  ...(prev?.sttMs !== undefined ? { sttMs: prev.sttMs } : {}),
                  ...(prev?.ttftMs !== undefined ? { ttftMs: prev.ttftMs } : {}),
                  ...(prev?.cards ? { cards: prev.cards } : {}),
                  streaming: true,
                  delegatedBotId: resolvedId,
                  delegatedBotName: resolvedName,
                }));
                void (async () => {
                  const intercepted = bridge?.handleDirective
                    ? await bridge.handleDirective(directive, context).catch(() => false)
                    : false;
                  if (!intercepted) {
                    await dispatchToFluidBot(resolvedId, taskText, {
                      ...(activePanel ? { activePanel } : {}),
                      switchBot: resolvedId !== activeBotId,
                    }).catch(() => {
                      setAwaitingSince(null);
                      setOptimisticUser(null);
                      setStatusError(BOTS_UNAVAILABLE_LINE);
                    });
                  }
                })();
              } else if (directive.kind === "action" || directive.kind === "plan") {
                planReceivedMs = Date.now() - originAt;
              }
            },
            onDelta: (delta) => {
              if (paintPromise === null) {
                paintPromise = new Promise<void>((resolve) => {
                  let done = false;
                  const mark = () => {
                    if (done) return;
                    done = true;
                    if (firstTextPaintedMs === null) {
                      firstTextPaintedMs = Date.now() - originAt;
                    }
                    resolve();
                  };
                  requestAnimationFrame(mark);
                  window.setTimeout(mark, 24);
                });
              }
              if (voiceReplyEnabled) {
                if (firstAudioMs === null && summonState?.ttsStatus?.activeProvider === "system") {
                  firstAudioMs = Date.now() - originAt;
                }
                if (ttsSessionId) {
                  void summonBridge?.speakStreamDelta?.({ sessionId: ttsSessionId, delta });
                } else if (summonBridge?.speakStreamStart) {
                  ttsStreamPendingDeltas.push(delta);
                }
              }
              setDirectReply((prev) => ({
                text: (prev?.text ?? "") + delta,
                model: prev?.model ?? "anthropic/claude-haiku-5.5",
                ...(prev?.transcript ? { transcript: prev.transcript } : {}),
                ...(prev?.prompt ? { prompt: prev.prompt } : {}),
                ...(prev?.sttMs !== undefined ? { sttMs: prev.sttMs } : {}),
                ...(prev?.ttftMs !== undefined ? { ttftMs: prev.ttftMs } : {}),
                ...(prev?.delegatedBotId ? { delegatedBotId: prev.delegatedBotId } : {}),
                ...(prev?.delegatedBotName ? { delegatedBotName: prev.delegatedBotName } : {}),
                ...(prev?.cards ? { cards: prev.cards } : {}),
                streaming: true,
              }));
            },
          },
        );

        setReadingScreen(false);
        setCapturedScreen(null);
        if (result.sttMs !== null && sttMs === null) sttMs = result.sttMs;

        const spokenOrTyped = [text, result.transcript || liveTranscript]
          .filter(Boolean)
          .join(" ")
          .trim();
        let finalAssistantText = result.text;
        const allExecutedSteps: JarvisExecutedStepSummary[] = [];

        if (voiceReplyEnabled) {
          ttsStreamEnded = true;
          if (ttsSessionId) {
            void summonBridge?.speakStreamFinish?.(ttsSessionId);
          } else if (!summonBridge?.speakStreamStart && result.text) {
            if (firstAudioMs === null) firstAudioMs = Date.now() - originAt;
            void summonBridge?.speak?.(result.text);
          }
        }

        setDirectReply((prev) => ({
          text: result.text || prev?.text || "",
          model: result.model,
          ...(result.transcript ? { transcript: result.transcript } : {}),
          ...(text && !result.transcript ? { prompt: text } : {}),
          sttMs,
          ttftMs: result.ttftMs,
          totalMs: result.totalMs,
          ...(liveCards.length > 0 ? { cards: [...liveCards] } : {}),
          ...(liveDelegatedBot
            ? {
                delegatedBotId: liveDelegatedBot.id,
                delegatedBotName: liveDelegatedBot.name,
              }
            : {}),
          streaming: false,
        }));

        // Iterative Observe → Plan → Act → Observe loop until goal is achieved,
        // user confirmation is needed, Esc cancels, or max rounds reached.
        let currentDirective = result.directive;
        let currentGoal =
          currentDirective.kind === "plan" && currentDirective.plan.goal
            ? currentDirective.plan.goal
            : spokenOrTyped;
        let currentRound = 1;
        let consecutiveFailures = 0;
        const loopStartedAt = Date.now();

        while (!planAbortRef.current && currentRound <= MAX_JARVIS_LOOP_ROUNDS) {
          const actionSteps: readonly DesktopComputerAction[] =
            currentDirective.kind === "plan"
              ? currentDirective.plan.steps
              : currentDirective.kind === "action"
                ? [currentDirective.action]
                : [];
          if (actionSteps.length === 0) break;

          const planMarkedDone =
            currentDirective.kind === "plan" ? currentDirective.plan.done !== false : true;
          const execOutcome = await executeActionQueue(actionSteps, {
            note: finalAssistantText,
            telemetry: { baseAt: originAt, stepDoneMs },
          });
          allExecutedSteps.push(...execOutcome.executed);

          if (
            execOutcome.pausedForConfirm ||
            execOutcome.cancelled ||
            execOutcome.permissionDenied
          ) {
            break;
          }
          if (execOutcome.ok) {
            consecutiveFailures = 0;
            if (planMarkedDone) break;
          } else {
            consecutiveFailures += 1;
            if (consecutiveFailures >= MAX_CONSECUTIVE_STEP_FAILURES) {
              const lastFail = allExecutedSteps.at(-1);
              const stuckNote = lastFail
                ? `Stopped after 2 failed attempts on "${lastFail.summary}"${lastFail.error ? ` (${lastFail.error})` : ""}.`
                : "Stopped after 2 failed attempts.";
              finalAssistantText = finalAssistantText
                ? `${finalAssistantText}\n${stuckNote}`
                : stuckNote;
              setDirectReply((prev) =>
                prev ? { ...prev, text: finalAssistantText, streaming: false } : prev,
              );
              break;
            }
          }
          if (
            currentRound >= MAX_JARVIS_LOOP_ROUNDS ||
            Date.now() - loopStartedAt >= MAX_JARVIS_LOOP_MS
          ) {
            const limitNote =
              "Stopped at the action loop limit — tell me if you want me to continue.";
            finalAssistantText = finalAssistantText
              ? `${finalAssistantText}\n${limitNote}`
              : limitNote;
            setDirectReply((prev) =>
              prev ? { ...prev, text: finalAssistantText, streaming: false } : prev,
            );
            break;
          }

          // Re-observe active Mac window (AX tree; screenshot if AX empty and permitted)
          setActionStatusLabel("Checking active window…");
          await new Promise((resolve) => window.setTimeout(resolve, 260));
          const refreshedApp =
            (await summonBridge?.getFrontmostApp?.().catch(() => null)) ?? frontmostApp;
          if (refreshedApp) setFrontmostApp(refreshedApp);

          let observeScreen: ScreenCaptureSuccess | null = null;
          if (
            (!refreshedApp?.axTree || refreshedApp.axTree.length === 0) &&
            summonState?.permissions.screen === "granted" &&
            summonBridge
          ) {
            const shot = await summonBridge.captureScreen("window").catch(() => null);
            if (shot?.ok) observeScreen = shot;
          }

          currentRound += 1;
          loopRounds = currentRound;
          const nextContext = buildJarvisWorkspaceContext({
            bots,
            activeBot,
            tasksByBotId: allBotTasksQuery.data ?? {},
            needsYouItems,
            frontmostApp: refreshedApp,
            canControlMac: Boolean(summonBridge?.executeComputerAction),
            accessibilityGranted: summonState?.permissions.accessibility === "granted",
            recentTurns: [
              ...mergedHistory,
              ...(spokenOrTyped ? [{ role: "user" as const, text: spokenOrTyped }] : []),
            ],
          });

          const followUp = await streamJarvisRequest(
            {
              ...(observeScreen
                ? {
                    imageBase64: observeScreen.imageBase64,
                    imageMimeType: observeScreen.mimeType,
                    sourceTitle: observeScreen.sourceTitle,
                  }
                : {}),
              context: nextContext,
              continuation: {
                goal: currentGoal || "Complete the user's request",
                round: currentRound,
                executedSteps: allExecutedSteps,
              },
            },
            {
              onCard: (card) => {
                liveCards.push(card);
                setDirectReply((prev) => (prev ? { ...prev, cards: [...liveCards] } : prev));
              },
              onDelta: (delta) => {
                setDirectReply((prev) => ({
                  text: (prev?.text ?? "") + delta,
                  model: prev?.model ?? result.model,
                  ...(prev?.transcript ? { transcript: prev.transcript } : {}),
                  ...(prev?.prompt ? { prompt: prev.prompt } : {}),
                  ...(prev?.sttMs !== undefined ? { sttMs: prev.sttMs } : {}),
                  ...(prev?.ttftMs !== undefined ? { ttftMs: prev.ttftMs } : {}),
                  ...(prev?.cards ? { cards: prev.cards } : {}),
                  ...(prev?.actionSummary ? { actionSummary: prev.actionSummary } : {}),
                  streaming: true,
                }));
              },
            },
          );
          setActionStatusLabel(null);
          if (followUp.text) {
            finalAssistantText = finalAssistantText
              ? `${finalAssistantText}\n${followUp.text}`
              : followUp.text;
          }
          setDirectReply((prev) =>
            prev
              ? {
                  ...prev,
                  text: finalAssistantText,
                  ...(liveCards.length > 0 ? { cards: [...liveCards] } : {}),
                  streaming: false,
                }
              : prev,
          );
          currentDirective = followUp.directive;
          if (currentDirective.kind === "plan" && currentDirective.plan.goal) {
            currentGoal = currentDirective.plan.goal;
          }
          if (currentDirective.kind !== "action" && currentDirective.kind !== "plan") {
            break;
          }
        }
        setActionStatusLabel(null);

        // Always persist BOTH user prompt AND assistant reply + executed Mac step results
        // so follow-up questions ("почему ты ничего не сделал?") always have full context!
        const actionRecord =
          allExecutedSteps.length > 0
            ? ` [Executed on Mac: ${allExecutedSteps
                .map((s) => `${s.summary} -> ${s.ok ? "OK" : `FAILED (${s.error ?? "error"})`}`)
                .join("; ")}]`
            : "";
        const recordedAssistant = `${finalAssistantText}${actionRecord}`.trim();
        const turnsToRecord: JarvisContextTurn[] = [];
        if (spokenOrTyped) {
          turnsToRecord.push({ role: "user", text: spokenOrTyped });
        }
        if (recordedAssistant) {
          turnsToRecord.push({ role: "assistant", text: recordedAssistant });
        }
        appendSessionTurns(memoryKey, turnsToRecord);
        if (!delegatedOnce && activeBotId && !botsUnavailable) {
          const recItems = buildQuickBarRecordItems(commandId, spokenOrTyped, recordedAssistant);
          if (recItems.length > 0) {
            void getSharedFluidBotsClient()
              .recordMessages(activeBotId, recItems)
              .then(() => {
                void summonBridge?.notifyBotUpdated(activeBotId);
                void queryClient.invalidateQueries({
                  queryKey: uno2QueryKeys.botStream(activeBotId),
                });
              })
              .catch(() => {});
          }
        }

        if (paintPromise) {
          await paintPromise;
        } else if (finalAssistantText && firstTextPaintedMs === null) {
          firstTextPaintedMs = Date.now() - originAt;
        }

        const telemetryEntry: DesktopJarvisTelemetryEntry = {
          commandId,
          inputKind:
            hasAudio && screenToAttach
              ? "voice+screen"
              : hasAudio
                ? "voice"
                : screenToAttach
                  ? "screen"
                  : "text",
          directiveKind: result.directive.kind,
          model: result.model,
          keydownMs: keydownAt !== null ? keydownAt - originAt : null,
          keyupMs: keyupAt !== null ? keyupAt - originAt : null,
          sttMs,
          transcriptFinalMs,
          firstTokenMs:
            firstTokenMs ??
            (result.ttftMs !== null ? commandStartedAt - originAt + result.ttftMs : null),
          firstTextPaintedMs,
          firstAudioMs,
          planReceivedMs,
          ...(stepDoneMs.length > 0 ? { stepDoneMs } : {}),
          ...(loopRounds > 1 ? { loopRounds } : {}),
          totalMs: Date.now() - originAt,
          createdAt: new Date().toISOString(),
        };
        void summonBridge?.logTelemetry?.(telemetryEntry);

        return true;
      } catch {
        setReadingScreen(false);
        // If audio stream failed, let useDictation fall back cleanly to Whisper STT.
        if (hasAudio) {
          setDirectReply(null);
          return false;
        }
        // For typed messages, fall back to the active Fluid Bot only when bots are reachable.
        setDirectReply(null);
        if (!activeBotId || botsUnavailable) {
          setStatusError(BOTS_UNAVAILABLE_LINE);
          return false;
        }
        try {
          const fallbackText = text || "What's on my screen right now?";
          const activePanel = screenToAttach
            ? buildScreenActivePanel(screenToAttach, null)
            : undefined;
          setCapturedScreen(null);
          return await dispatchToFluidBot(
            activeBotId,
            fallbackText,
            activePanel ? { activePanel } : undefined,
          );
        } catch {
          setAwaitingSince(null);
          setOptimisticUser(null);
          setStatusError(BOTS_UNAVAILABLE_LINE);
          return false;
        }
      } finally {
        setSending(false);
        setReadingScreen(false);
      }
    },
    [
      activeBot,
      activeBotId,
      allBotTasksQuery.data,
      appendSessionTurns,
      bots,
      botsUnavailable,
      dispatchToFluidBot,
      executeActionQueue,
      frontmostApp,
      memoryKey,
      needsYouItems,
      queryClient,
      recentTurns,
      sending,
      streamQuery.data?.messages,
      summonBridge,
      summonState?.permissions.accessibility,
      summonState?.permissions.appNameForPermissions,
      summonState?.permissions.screen,
      summonState?.ttsStatus?.activeProvider,
      voiceReplyEnabled,
    ],
  );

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

  const dictation = useDictation({
    onAudioClip: async (clip) => {
      // Only send raw audio directly on auto-send (push-to-talk); plain click-to-dictate fills the box.
      if (!autoSendNextTranscriptRef.current) {
        return false;
      }
      autoSendNextTranscriptRef.current = false;
      const handled = await runJarvisTurn({
        ...(draft.trim() ? { text: draft.trim() } : {}),
        audioBase64: clip.audioBase64,
        audioMimeType: clip.mimeType,
        screen: await grabScreenForTurn(),
      });
      if (!handled) {
        // Fall back cleanly to Whisper STT if streaming multimodal wasn't available.
        autoSendNextTranscriptRef.current = true;
      }
      return handled;
    },
    onTranscript: (text) => {
      setStatusError(null);
      setPermissionBanner(null);
      const autoSend = autoSendNextTranscriptRef.current;
      autoSendNextTranscriptRef.current = false;
      if (autoSend) {
        const combined = draft.trim() ? `${draft.trim()} ${text}` : text;
        void sendToBotRef.current(combined);
      } else {
        setDraft((prev) => (prev.trim() ? `${prev.trim()} ${text}` : text));
        textareaRef.current?.focus();
      }
    },
    onError: (message) => {
      autoSendNextTranscriptRef.current = false;
      if (/denied|microphone/i.test(message)) {
        setPermissionBanner({
          kind: "microphone",
          message:
            "Microphone access is off for Uno Work. Allow it in System Settings → Privacy & Security → Microphone.",
        });
      } else {
        setStatusError(message);
      }
    },
  });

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

  // Pin window open whenever conversation, draft, recording, action, or screen preview is active.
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
    pickerOpen;

  useEffect(() => {
    void summonBridge?.setPinned(isPinned);
  }, [isPinned, summonBridge]);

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

      if (event.type === "ptt-start") {
        setPartialTranscript("");
        if (seesScreen && !screenRefused && !capturedScreen) void captureScreen("window");
        if (event.botId && event.botId !== selectedBotId) {
          setSelectedBotId(event.botId);
          writeLastBotId(event.botId);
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
          pttStartedAtRef.current = null;
          pttTriggerKeyRef.current = null;
          autoSendNextTranscriptRef.current = true;
          dictation.stop();
        } else if (dictation.state === "idle") {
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
  ]);

  const handleClose = useCallback(() => {
    if (dictation.state === "recording") {
      dictation.cancel();
    }
    setPickerOpen(false);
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

  const selectBot = useCallback((botId: string) => {
    setSelectedBotId(botId);
    writeLastBotId(botId);
    setPickerOpen(false);
    setSessionBaselineSeq(null);
    setOptimisticUser(null);
    setAwaitingSince(null);
    setDirectReply(null);
    setPendingAction(null);
    setRecentTurns(readPersistedJarvisTurns(botId));
    setStatusError(null);
    textareaRef.current?.focus();
  }, []);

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
          dictation.cancel();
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
  const replyHasText = Boolean(directReply?.text) || (directReply?.cards?.length ?? 0) > 0;

  const slotState = deriveSummonSlotState({
    permissionNeed,
    pendingActionTitle: pendingAction ? describeComputerAction(pendingAction.action) : null,
    isListening,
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

  return (
    <div ref={containerRef} className="w-full p-3 select-none">
      <div
        className="summon-card drag-region mx-auto flex w-full max-w-[720px] flex-col overflow-hidden"
        data-testid="summon-bar"
      >
        <SummonHeader
          bots={bots}
          botsLoading={botsLoading}
          botsUnavailable={botsUnavailable}
          activeBot={activeBot}
          activeBotId={activeBotId}
          onSelectBot={selectBot}
          botShortcutsMap={botShortcutsMap}
          totalRunningTasks={totalRunningTasks}
          needsYouCount={needsYouItems.length}
          moreOpen={pickerOpen}
          onToggleMore={() => setPickerOpen((prev) => !prev)}
          onOpenInMain={handleOpenInMain}
          creatingBot={creatingBot}
          onCreateFirstBot={() => void handleCreateFirstBot()}
        />

        <form onSubmit={handleSubmit} className="flex items-center gap-1 pe-2.5">
          <SummonSlot
            state={slotState}
            appNameForPermissions={summonState?.permissions.appNameForPermissions}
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
                placeholder={
                  activeBot
                    ? `Ask ${activeBot.name}, or hold Space to talk`
                    : "Ask anything, or hold Space to talk"
                }
                aria-label={activeBot ? `Message ${activeBot.name}` : "Message"}
                data-testid="summon-input"
                className="block max-h-36 w-full resize-none bg-transparent py-4 ps-4 pe-2 text-[0.9375rem] leading-6 text-foreground outline-none placeholder:text-muted-foreground/80 select-text"
              />
            }
          />

          {dictationSupported && dictation.canRetry && dictation.state === "idle" ? (
            <DictationRetryChip onRetry={dictation.retry} onDiscard={dictation.discardRetry} />
          ) : null}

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
            showVoiceControl={Boolean(summonBridge?.speak)}
            voiceReplyEnabled={voiceReplyEnabled}
            onToggleVoiceReply={toggleVoiceReply}
          />
        </form>

        {statusError ? (
          <div
            className="summon-state flex items-center gap-3 px-4 pb-3 text-xs"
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
              summonBridge={summonBridge}
              hasExchange={hasExchange}
              onNewConversation={() => {
                handleResetSession();
                setPickerOpen(false);
              }}
              onClose={handleClose}
            />
          </>
        ) : hasExchange ? (
          <>
            <div className="summon-divider" />
            <SummonReplyPane
              scrollRef={replyScrollRef}
              onScroll={handleReplyScroll}
              maxHeightPx={replyMaxHeight}
              priorTurns={
                directReply && !directReply.streaming
                  ? recentTurns.slice(0, Math.max(0, recentTurns.length - 2))
                  : recentTurns
              }
              directReply={directReply}
              exchangeUserMessage={exchange.userMessage}
              exchangeBotMessages={exchange.botMessages}
              taskById={taskById}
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
              onClearDirectReply={() => setDirectReply(null)}
            />
          </>
        ) : null}
      </div>
    </div>
  );
}
