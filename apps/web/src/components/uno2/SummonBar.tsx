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
  DesktopSummonCaptureMode,
  DesktopSummonCaptureResult,
  DesktopSummonEvent,
  DesktopSummonState,
} from "@t3tools/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowUpIcon,
  ChevronDownIcon,
  CloudIcon,
  ExternalLinkIcon,
  EyeIcon,
  LoaderCircleIcon,
  MicIcon,
  MonitorIcon,
  Settings2Icon,
  SquareIcon,
  XIcon,
} from "lucide-react";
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
  useBotStream,
  useFluidBots,
  writeLastBotId,
} from "../../uno2/useUno2Data";
import { DictationRetryChip } from "../chat/DictationRetry";
import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";
import { BotModelLine } from "./AiModelPicker";
import { BotCards, choiceAnswer } from "./BotCards";
import { BotMessageContent } from "./BotMessageContent";
import { DESKTOP_ACCOUNT_STATUS_QUERY_KEY } from "./DesktopSignInGate";
import { BotThinkingIndicator } from "./FluidBotView";
import {
  buildScreenActivePanel,
  cycleSummonBot,
  extractSummonExchange,
  formatSummonShortcutLabel,
  PTT_HOLD_THRESHOLD_MS,
  resolveSummonBot,
  shouldAutoSendVoice,
} from "./summonBar.logic";
import { BotMonogram, PrimaryButton, QuietButton } from "./uno2Layout";

type ScreenCaptureSuccess = Extract<DesktopSummonCaptureResult, { ok: true }>;

interface ScreenPermissionBanner {
  readonly kind: "screen" | "microphone";
  readonly message: string;
}

const SPACE_PTT_ARM_DELAY_MS = 180;

export function SummonBar() {
  const summonBridge = typeof window !== "undefined" ? window.desktopBridge?.summon : undefined;
  const queryClient = useQueryClient();
  const stageChannel = useIsStageChannel();
  const gateDesktopSignIn =
    isElectron && stageChannel && Boolean(window.desktopBridge?.unoAccount);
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
    connecting: botsConnecting,
  } = useFluidBots({ enabled: !needsUnoSignIn });

  const [selectedBotId, setSelectedBotId] = useState<string | null>(() => readLastBotId());
  const [pickerOpen, setPickerOpen] = useState(false);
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
  const [directReply, setDirectReply] = useState<{
    readonly text: string;
    readonly model: string;
    readonly transcript?: string;
  } | null>(null);
  const [summonState, setSummonState] = useState<DesktopSummonState | null>(null);

  // Push-to-talk coordination refs
  const pttStartedAtRef = useRef<number | null>(null);
  const pttTriggerKeyRef = useRef<string | null>(null);
  const botHoldTimerRef = useRef<number | null>(null);
  const botHoldKeyRef = useRef<string | null>(null);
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

  const activeTasks = useMemo(
    () => (streamQuery.data?.active_tasks ?? []).filter(isActiveBotTask),
    [streamQuery.data?.active_tasks],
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

  // Auto-fit textarea height cleanly.
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
  }, [draft]);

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

  // Scroll latest reply into view cleanly as answers arrive.
  useEffect(() => {
    const scroller = replyScrollRef.current;
    if (!scroller) return;
    scroller.scrollTop = scroller.scrollHeight;
  }, [exchange.botMessages.length, awaitingSince]);

  const sendToBot = useCallback(
    async (
      rawText: string,
      options?: {
        readonly cardId?: string;
        readonly includeScreen?: boolean;
      },
    ): Promise<boolean> => {
      const text = rawText.trim();
      const screenToAttach = options?.includeScreen === false ? null : capturedScreen;
      if ((!text && !screenToAttach) || !activeBotId || sending) {
        return false;
      }

      const finalText = text || "What's on my screen right now?";
      setStatusError(null);
      setDirectReply(null);
      setSending(true);
      setPickerOpen(false);

      const currentMaxSeq = maxMessageSeq(streamQuery.data?.messages ?? []);
      setSessionBaselineSeq((prev) => (prev === null ? currentMaxSeq : prev));
      setOptimisticUser({
        id: `summon-opt-${Date.now()}`,
        text: finalText,
        created_at: new Date().toISOString(),
        baselineMaxSeq: currentMaxSeq,
      });
      setAwaitingSince(new Date().toISOString());
      if (options?.cardId === undefined) {
        setDraft("");
      }

      try {
        let activePanel = undefined;
        if (screenToAttach) {
          setReadingScreen(true);
          let description: string | null = null;
          let handledDirectly = false;
          const localApi = readLocalApi();
          // Primary path: direct multimodal perception when supported on the gateway.
          if (localApi?.server.perceiveMultimodal && !options?.cardId) {
            try {
              const perceived = await localApi.server.perceiveMultimodal({
                text: finalText,
                imageBase64: screenToAttach.imageBase64,
                imageMimeType: screenToAttach.mimeType,
                sourceTitle: screenToAttach.sourceTitle,
              });
              description = perceived.screenSummary || null;
              if (!perceived.needsBotWork && perceived.reply) {
                setDirectReply({ text: perceived.reply, model: perceived.model });
                handledDirectly = true;
              }
            } catch {
              // Fall back cleanly to describeScreen below.
            }
          }
          // Fallback path: summarize screen separately when direct multimodal isn't available.
          if (!description && !handledDirectly) {
            try {
              if (localApi?.server.describeScreen) {
                const described = await localApi.server.describeScreen({
                  imageBase64: screenToAttach.imageBase64,
                  mimeType: screenToAttach.mimeType,
                  sourceTitle: screenToAttach.sourceTitle,
                  promptHint: finalText,
                });
                description = described.description;
              }
            } catch (visionError) {
              const msg = visionError instanceof Error ? visionError.message : String(visionError);
              setStatusError(msg);
            }
          }
          setReadingScreen(false);
          activePanel = buildScreenActivePanel(screenToAttach, description);
          setCapturedScreen(null);

          if (handledDirectly) {
            setAwaitingSince(null);
            setOptimisticUser(null);
            return true;
          }
        }

        const client = getSharedFluidBotsClient();
        const response = await client.sendMessage(activeBotId, {
          text: finalText,
          ...(options?.cardId ? { card_id: options.cardId } : {}),
          ...(activePanel ? { active_panel: activePanel } : {}),
        });

        writeLastBotId(activeBotId);
        void summonBridge?.notifyBotUpdated(activeBotId);
        await queryClient.invalidateQueries({
          queryKey: uno2QueryKeys.botStream(activeBotId),
        });

        if (!response.queued && response.reply) {
          setAwaitingSince(null);
          setOptimisticUser(null);
        }
        return true;
      } catch (error) {
        setAwaitingSince(null);
        setOptimisticUser(null);
        setStatusError(error instanceof Error ? error.message : String(error));
        return false;
      } finally {
        setSending(false);
        setReadingScreen(false);
      }
    },
    [activeBotId, capturedScreen, queryClient, sending, streamQuery.data?.messages, summonBridge],
  );

  const sendToBotRef = useRef(sendToBot);
  sendToBotRef.current = sendToBot;

  const dictation = useDictation({
    onAudioClip: async (clip) => {
      // Only send raw audio directly on auto-send (push-to-talk); plain click-to-dictate fills the box.
      if (!autoSendNextTranscriptRef.current || !activeBotId) {
        return false;
      }
      const localApi = readLocalApi();
      if (!localApi?.server.perceiveMultimodal) {
        return false;
      }
      autoSendNextTranscriptRef.current = false;
      const screenNow = capturedScreen;
      setStatusError(null);
      setDirectReply(null);
      setSending(true);
      setReadingScreen(Boolean(screenNow));
      try {
        const perceived = await localApi.server.perceiveMultimodal({
          ...(draft.trim() ? { text: draft.trim() } : {}),
          audioBase64: clip.audioBase64,
          audioMimeType: clip.mimeType,
          ...(screenNow
            ? {
                imageBase64: screenNow.imageBase64,
                imageMimeType: screenNow.mimeType,
                sourceTitle: screenNow.sourceTitle,
              }
            : {}),
        });
        setReadingScreen(false);
        const spokenText = perceived.transcript.trim();
        const combinedText = [draft.trim(), spokenText].filter(Boolean).join(" ").trim();
        setDraft("");
        if (!perceived.needsBotWork && perceived.reply) {
          setCapturedScreen(null);
          setDirectReply({
            text: perceived.reply,
            model: perceived.model,
            ...(combinedText ? { transcript: combinedText } : {}),
          });
          return true;
        }
        // Complex request: hand off straight to the bot with verbatim voice + screen context.
        const handoffText = combinedText || "Help with what I just said";
        const activePanel = screenNow
          ? buildScreenActivePanel(screenNow, perceived.screenSummary || null)
          : undefined;
        setCapturedScreen(null);
        const currentMaxSeq = maxMessageSeq(streamQuery.data?.messages ?? []);
        setSessionBaselineSeq((prev) => (prev === null ? currentMaxSeq : prev));
        setOptimisticUser({
          id: `summon-opt-${Date.now()}`,
          text: handoffText,
          created_at: new Date().toISOString(),
          baselineMaxSeq: currentMaxSeq,
        });
        setAwaitingSince(new Date().toISOString());
        const client = getSharedFluidBotsClient();
        const response = await client.sendMessage(activeBotId, {
          text: handoffText,
          ...(activePanel ? { active_panel: activePanel } : {}),
        });
        writeLastBotId(activeBotId);
        void summonBridge?.notifyBotUpdated(activeBotId);
        await queryClient.invalidateQueries({
          queryKey: uno2QueryKeys.botStream(activeBotId),
        });
        if (!response.queued && response.reply) {
          setAwaitingSince(null);
          setOptimisticUser(null);
        }
        return true;
      } catch {
        // Native multimodal unavailable on this gateway/tier — fall back to Whisper STT cleanly.
        autoSendNextTranscriptRef.current = true;
        return false;
      } finally {
        setSending(false);
        setReadingScreen(false);
      }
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
        setPermissionBanner({ kind: "microphone", message });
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

  // Pin window open whenever conversation, draft, recording, or screen preview is active.
  const isPinned =
    draft.trim().length > 0 ||
    sending ||
    readingScreen ||
    awaitingSince !== null ||
    dictation.state !== "idle" ||
    capturedScreen !== null ||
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
      if (event.type === "hide") {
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
      setStatusError(null);
      setPermissionBanner(null);
      setPickerOpen(false);

      if (event.botId && event.botId !== selectedBotId) {
        setSelectedBotId(event.botId);
        writeLastBotId(event.botId);
        setSessionBaselineSeq(null);
        setOptimisticUser(null);
        setAwaitingSince(null);
      }

      // Refresh global shortcut labels and desktop sign-in status in background.
      if (gateDesktopSignIn) {
        void refetchDesktopAccount();
      }
      void summonBridge
        .getState()
        .then((next) => setSummonState(next))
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
  }, [captureScreen, dictation, gateDesktopSignIn, refetchDesktopAccount, selectedBotId, summonBridge]);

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
    setStatusError(null);
    setCapturedScreen(null);
    setDraft("");
    textareaRef.current?.focus();
  }, []);

  const selectBot = useCallback((botId: string) => {
    setSelectedBotId(botId);
    writeLastBotId(botId);
    setPickerOpen(false);
    setSessionBaselineSeq(null);
    setOptimisticUser(null);
    setAwaitingSince(null);
    setDirectReply(null);
    setStatusError(null);
    textareaRef.current?.focus();
  }, []);

  const handleOpenInMain = useCallback(() => {
    if (!activeBotId) return;
    void summonBridge?.openInMainWindow(activeBotId);
  }, [activeBotId, summonBridge]);

  // Global keyboard shortcuts while the Quick Bar window is focused.
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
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

      const mod = event.metaKey || event.ctrlKey;
      if (mod && event.key === "Enter") {
        event.preventDefault();
        handleOpenInMain();
        return;
      }
      if (mod && event.shiftKey && event.code === "KeyS") {
        event.preventDefault();
        void captureScreen(capturedScreen?.mode === "window" ? "screen" : "window");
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
      if (event.key === " ") {
        if (spaceHoldTimerRef.current !== null) {
          window.clearTimeout(spaceHoldTimerRef.current);
          spaceHoldTimerRef.current = null;
        }
        if (spaceHoldActiveRef.current) {
          spaceHoldActiveRef.current = false;
          if (dictation.state === "recording") {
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
    captureScreen,
    capturedScreen?.mode,
    dictation,
    handleClose,
    handleOpenInMain,
    pickerOpen,
    selectBot,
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
      autoSendNextTranscriptRef.current = true;
      dictation.stop();
      return;
    }
    pointerHoldStartedAtRef.current = Date.now();
    void dictation.start();
  };

  const handleMicPointerUp = () => {
    if (pointerHoldStartedAtRef.current === null) return;
    const heldMs = Date.now() - pointerHoldStartedAtRef.current;
    pointerHoldStartedAtRef.current = null;
    if (dictation.state === "recording" && shouldAutoSendVoice(heldMs, PTT_HOLD_THRESHOLD_MS)) {
      autoSendNextTranscriptRef.current = true;
      dictation.stop();
    }
  };

  const canSend =
    Boolean(activeBotId) &&
    !sending &&
    dictation.state !== "transcribing" &&
    (draft.trim().length > 0 || capturedScreen !== null);

  const hasExchange =
    exchange.userMessage !== null ||
    exchange.botMessages.length > 0 ||
    directReply !== null ||
    awaitingSince !== null;

  const isListening = dictation.state === "recording";
  const isTranscribing = dictation.state === "transcribing";
  const botShortcutsMap = summonState?.shortcuts.botShortcuts ?? {};

  if (needsUnoSignIn) {
    return (
      <div ref={containerRef} className="w-full p-3 select-none">
        <div
          className="flex items-center justify-between gap-4 rounded-2xl border border-border/90 bg-card/96 px-4 py-3 text-card-foreground shadow-2xl backdrop-blur-xl"
          data-testid="summon-bar-sign-in"
        >
          <div className="min-w-0">
            <p className="text-sm font-medium text-foreground">Sign in to Uno</p>
            <p className="text-xs text-muted-foreground">
              Sign in with your Uno account to use Quick Bar and voice.
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <PrimaryButton
              type="button"
              disabled={signingIn}
              onClick={() => {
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
            >
              {signingIn ? "Waiting…" : "Sign in to Uno"}
            </PrimaryButton>
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label="Close"
              onClick={handleClose}
            >
              <XIcon className="size-3.5" />
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div ref={containerRef} className="w-full p-3 select-none">
      <div
        className="flex flex-col overflow-hidden rounded-2xl border border-border/90 bg-card/96 text-card-foreground shadow-2xl backdrop-blur-xl"
        data-testid="summon-bar"
      >
        {botsConnecting ? (
          <div className="flex items-center justify-between gap-3 border-b border-border/70 px-3.5 py-2 text-xs text-muted-foreground">
            <span>Connecting your bots…</span>
          </div>
        ) : null}
        {/* Top strip: bot selector + live indicators + Open in Uno Work */}
        <div className="drag-region flex items-center justify-between gap-2 border-b border-border/60 px-3 py-2">
          <div className="no-drag flex min-w-0 items-center gap-2">
            {activeBot ? (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => setPickerOpen((prev) => !prev)}
                data-testid="summon-bot-switcher"
                className="gap-1.5 px-1.5 font-medium"
              >
                <BotMonogram bot={activeBot} name={activeBot.name} size="sm" />
                <span className="max-w-36 truncate text-[0.8125rem]">{activeBot.name}</span>
                {bots.length > 1 ? (
                  <ChevronDownIcon className="size-3.5 text-muted-foreground" />
                ) : null}
              </Button>
            ) : (
              <span className="px-1.5 text-xs text-muted-foreground">
                {botsLoading ? "Loading bots…" : "No bots available"}
              </span>
            )}

            {isListening ? (
              <span
                className="inline-flex items-center gap-1.5 rounded-full bg-destructive/12 px-2 py-0.5 text-xs font-medium text-destructive"
                role="status"
                data-testid="summon-listening-badge"
              >
                <span className="size-1.5 rounded-full bg-destructive animate-pulse" />
                Listening
              </span>
            ) : isTranscribing ? (
              <span
                className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"
                role="status"
              >
                <LoaderCircleIcon className="size-3 animate-spin" />
                Transcribing…
              </span>
            ) : readingScreen ? (
              <span
                className="inline-flex items-center gap-1.5 rounded-full bg-primary/12 px-2 py-0.5 text-xs font-medium text-primary"
                role="status"
                data-testid="summon-reading-screen-badge"
              >
                <EyeIcon className="size-3" />
                Reading screen…
              </span>
            ) : capturedScreen ? (
              <span
                className="inline-flex items-center gap-1.5 rounded-full bg-primary/12 px-2 py-0.5 text-xs font-medium text-primary"
                data-testid="summon-screen-badge"
              >
                <EyeIcon className="size-3" />
                Seeing {capturedScreen.mode === "window" ? "window" : "screen"}
              </span>
            ) : activeTasks.length > 0 ? (
              <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                <CloudIcon className="size-3" />
                {activeTasks.length === 1
                  ? "1 task in cloud"
                  : `${activeTasks.length} tasks in cloud`}
              </span>
            ) : null}
          </div>

          <div className="no-drag flex shrink-0 items-center gap-1">
            {hasExchange ? (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={handleResetSession}
                className="text-muted-foreground"
              >
                New
              </Button>
            ) : null}
            {activeBot ? (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={handleOpenInMain}
                title="Open full conversation in Uno Work (⌘↵)"
                data-testid="summon-open-in-work"
                className="gap-1 text-muted-foreground hover:text-foreground"
              >
                <ExternalLinkIcon className="size-3" />
                <span>Open in Uno Work</span>
              </Button>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              onClick={handleClose}
              aria-label="Hide Quick Bar"
              title="Close (Esc)"
              data-testid="summon-close"
            >
              <XIcon className="size-3.5" />
            </Button>
          </div>
        </div>

        {/* Inline bot picker strip */}
        {pickerOpen && bots.length > 0 ? (
          <div
            className="flex flex-wrap items-center gap-1.5 border-b border-border/60 bg-muted/35 px-3 py-2"
            data-testid="summon-bot-picker"
          >
            {bots.map((bot, index) => {
              const selected = bot.id === activeBotId;
              const customKey = botShortcutsMap[bot.id];
              const shortcutHint = customKey
                ? formatSummonShortcutLabel(customKey)
                : index < 9
                  ? `⌘${index + 1}`
                  : "";
              return (
                <Button
                  key={bot.id}
                  type="button"
                  variant={selected ? "secondary" : "ghost"}
                  size="xs"
                  onClick={() => selectBot(bot.id)}
                  className="gap-1.5"
                >
                  <BotMonogram bot={bot} name={bot.name} size="sm" />
                  <span>{bot.name}</span>
                  {shortcutHint ? <Kbd>{shortcutHint}</Kbd> : null}
                </Button>
              );
            })}
          </div>
        ) : null}

        {/* Attached screen preview strip */}
        {capturedScreen ? (
          <div
            className="flex items-center gap-2.5 border-b border-border/60 bg-muted/30 px-3.5 py-2"
            data-testid="summon-screen-preview"
          >
            <img
              src={`data:${capturedScreen.mimeType};base64,${capturedScreen.imageBase64}`}
              alt={capturedScreen.sourceTitle}
              className="h-9 w-14 shrink-0 rounded-md border border-border object-cover"
            />
            <div className="min-w-0 flex-1">
              <div className="truncate text-xs font-medium text-foreground">
                {capturedScreen.sourceTitle}
              </div>
              <div className="text-xs text-muted-foreground">
                {capturedScreen.mode === "window" ? "Active window" : "Whole screen"} · attached to
                next message
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <QuietButton
                type="button"
                disabled={capturingScreen}
                onClick={() =>
                  void captureScreen(capturedScreen.mode === "window" ? "screen" : "window")
                }
              >
                {capturedScreen.mode === "window" ? "Whole screen" : "Active window"}
              </QuietButton>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="Detach screen capture"
                onClick={() => setCapturedScreen(null)}
              >
                <XIcon className="size-3.5" />
              </Button>
            </div>
          </div>
        ) : null}

        {/* macOS permission guidance banner (shown once on demand, never spams) */}
        {permissionBanner ? (
          <div
            className="flex items-center justify-between gap-3 border-b border-border/60 bg-muted/40 px-3.5 py-2 text-xs"
            role="alert"
            data-testid="summon-permission-banner"
          >
            <span className="min-w-0 text-foreground">{permissionBanner.message}</span>
            <div className="flex shrink-0 items-center gap-1.5">
              <QuietButton
                type="button"
                onClick={() => void summonBridge?.openPermissionSettings(permissionBanner.kind)}
              >
                <Settings2Icon className="size-3" />
                Open Settings
              </QuietButton>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="Dismiss permission message"
                onClick={() => setPermissionBanner(null)}
              >
                <XIcon className="size-3" />
              </Button>
            </div>
          </div>
        ) : null}

        {/* Composer */}
        <form onSubmit={handleSubmit} className="flex flex-col">
          <textarea
            ref={textareaRef}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={onTextareaKeyDown}
            rows={1}
            autoFocus
            placeholder={
              isListening
                ? "Speak now — release key or press Enter to send…"
                : activeBot
                  ? `Ask ${activeBot.name}… (hold Space to talk)`
                  : "Ask your bot…"
            }
            aria-label={activeBot ? `Message ${activeBot.name}` : "Message bot"}
            data-testid="summon-input"
            className="block max-h-36 w-full resize-none bg-transparent px-4 pt-3 pb-1.5 text-sm leading-relaxed text-foreground outline-none placeholder:text-muted-foreground/75 select-text"
          />

          <div className="flex items-center justify-between gap-2 px-3 pb-2.5">
            <div className="flex items-center gap-1">
              {dictationSupported ? (
                <Button
                  type="button"
                  variant={isListening ? "destructive" : "ghost"}
                  size="icon-sm"
                  disabled={isTranscribing}
                  onPointerDown={handleMicPointerDown}
                  onPointerUp={handleMicPointerUp}
                  aria-label={
                    isListening ? "Stop dictation and send" : "Hold to talk or click to dictate"
                  }
                  title={
                    isListening
                      ? "Release or click to send (Esc cancels)"
                      : "Hold to talk, release to send (or hold Space)"
                  }
                  data-testid="summon-mic"
                >
                  {isTranscribing ? (
                    <LoaderCircleIcon className="size-4 animate-spin" />
                  ) : isListening ? (
                    <SquareIcon className="size-3.5 fill-current" />
                  ) : (
                    <MicIcon className="size-4" />
                  )}
                </Button>
              ) : null}

              {dictationSupported && dictation.canRetry && dictation.state === "idle" ? (
                <DictationRetryChip onRetry={dictation.retry} onDiscard={dictation.discardRetry} />
              ) : null}

              {summonBridge ? (
                <Button
                  type="button"
                  variant={capturedScreen ? "secondary" : "ghost"}
                  size="icon-sm"
                  disabled={capturingScreen}
                  onClick={() => void captureScreen("window")}
                  aria-label="Attach current window or screen"
                  title="Attach active window (⌘⇧S)"
                  data-testid="summon-capture-screen"
                >
                  {capturingScreen ? (
                    <LoaderCircleIcon className="size-4 animate-spin" />
                  ) : (
                    <MonitorIcon className="size-4" />
                  )}
                </Button>
              ) : null}

              {activeBot ? (
                <div className="ps-1">
                  <BotModelLine bot={activeBot} />
                </div>
              ) : null}

              <span className="hidden items-center gap-1.5 ps-1.5 text-xs text-muted-foreground sm:inline-flex">
                {isListening ? (
                  <span>Release or press ↵ to send · Esc cancels</span>
                ) : bots.length > 1 && draft.length === 0 ? (
                  <>
                    <Kbd>Tab</Kbd>
                    <span>switch bot</span>
                  </>
                ) : (
                  <>
                    <Kbd>↵</Kbd>
                    <span>send</span>
                  </>
                )}
              </span>
            </div>

            <Button
              type="submit"
              size="icon-sm"
              disabled={!canSend}
              aria-label="Send"
              data-testid="summon-send"
              className="rounded-full"
            >
              {sending ? (
                <LoaderCircleIcon className="size-4 animate-spin" />
              ) : (
                <ArrowUpIcon className="size-4" />
              )}
            </Button>
          </div>
        </form>

        {/* Inline error line */}
        {statusError ? (
          <div
            className="flex items-center justify-between gap-2 border-t border-border/60 bg-destructive/8 px-4 py-2 text-xs text-destructive"
            role="alert"
            data-testid="summon-error"
          >
            <span className="min-w-0 truncate">{statusError}</span>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="Dismiss error"
              onClick={() => setStatusError(null)}
            >
              <XIcon className="size-3" />
            </Button>
          </div>
        ) : null}

        {/* Live reply + interactive cards right inside the Quick Bar */}
        {hasExchange ? (
          <div
            ref={replyScrollRef}
            className="max-h-80 overflow-y-auto border-t border-border/60 bg-background/55 px-4 py-3 select-text"
            data-testid="summon-reply-pane"
          >
            {directReply ? (
              <div className="mb-3 last:mb-0" data-testid="summon-direct-reply">
                {directReply.transcript ? (
                  <div className="mb-2 flex justify-end">
                    <div className="max-w-[86%] rounded-xl border border-border/60 bg-secondary px-3 py-1.5 text-[0.8125rem] leading-relaxed text-foreground [overflow-wrap:anywhere]">
                      {directReply.transcript}
                    </div>
                  </div>
                ) : null}
                <div className="text-sm leading-relaxed text-foreground">
                  <BotMessageContent text={directReply.text} />
                </div>
                <div className="mt-1.5 flex items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span>Direct · {directReply.model}</span>
                  {directReply.transcript ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={() => {
                        const text = directReply.transcript ?? "";
                        setDirectReply(null);
                        void sendToBot(text, { includeScreen: false });
                      }}
                    >
                      Send to {activeBot?.name ?? "bot"}
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : null}

            {exchange.userMessage ? (
              <div className="mb-2.5 flex justify-end">
                <div className="max-w-[86%] rounded-xl border border-border/60 bg-secondary px-3 py-1.5 text-[0.8125rem] leading-relaxed text-foreground [overflow-wrap:anywhere]">
                  {exchange.userMessage.text}
                </div>
              </div>
            ) : null}

            {exchange.botMessages.map((msg) => (
              <div
                key={msg.id}
                className="mb-3 last:mb-0 text-sm leading-relaxed text-foreground"
                data-testid={`summon-bot-reply-${msg.id}`}
              >
                {msg.text ? <BotMessageContent text={msg.text} /> : null}
                {msg.cards && msg.cards.length > 0 ? (
                  <BotCards
                    cards={msg.cards}
                    taskById={taskById}
                    onChoose={handleChooseCardOption}
                    onSendPrompt={async (prompt) => {
                      await sendToBot(prompt, { includeScreen: false });
                    }}
                  />
                ) : null}
              </div>
            ))}

            {awaitingSince ? <BotThinkingIndicator startedAt={awaitingSince} /> : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
