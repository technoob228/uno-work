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
  ArrowUpIcon,
  CheckIcon,
  ChevronDownIcon,
  CloudIcon,
  ExternalLinkIcon,
  EyeIcon,
  LoaderCircleIcon,
  MicIcon,
  MonitorIcon,
  MousePointerClickIcon,
  Settings2Icon,
  ShieldAlertIcon,
  SquareIcon,
  Volume2Icon,
  VolumeXIcon,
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
  useAllBotTasksMap,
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
import { useBotNeedsYouItems } from "./HomeBotSections";
import {
  buildJarvisWorkspaceContext,
  describeComputerAction,
  getJarvisOrchestratorBridge,
  requiresActionConfirmation,
  resolveDelegatedBot,
  streamJarvisRequest,
  type JarvisContextTurn,
} from "./jarvisContract";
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
  readonly kind: "screen" | "microphone" | "accessibility";
  readonly message: string;
}

interface DirectReplyState {
  readonly text: string;
  readonly model: string;
  readonly transcript?: string;
  readonly prompt?: string;
  readonly streaming?: boolean;
  readonly ttftMs?: number | null;
  readonly totalMs?: number | null;
  readonly delegatedBotId?: string;
  readonly delegatedBotName?: string;
  readonly actionSummary?: string;
}

const SPACE_PTT_ARM_DELAY_MS = 180;
const VOICE_REPLY_STORAGE_KEY = "uno-work:summon:voice-reply";
const PERM_SETUP_DISMISSED_KEY = "uno-work:summon:perm-setup-dismissed";

function readVoiceReplyPref(): boolean {
  try {
    return window.localStorage.getItem(VOICE_REPLY_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function readPermSetupDismissed(): boolean {
  try {
    return window.localStorage.getItem(PERM_SETUP_DISMISSED_KEY) === "1";
  } catch {
    return false;
  }
}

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
  const [directReply, setDirectReply] = useState<DirectReplyState | null>(null);
  const [pendingAction, setPendingAction] = useState<{
    readonly action: DesktopComputerAction;
    readonly remainingSteps: readonly DesktopComputerAction[];
    readonly note: string;
  } | null>(null);
  const [runningAction, setRunningAction] = useState(false);
  const [voiceReplyEnabled, setVoiceReplyEnabled] = useState<boolean>(() => readVoiceReplyPref());
  const [permSetupDismissed, setPermSetupDismissed] = useState<boolean>(() =>
    readPermSetupDismissed(),
  );
  const [frontmostApp, setFrontmostApp] = useState<DesktopFrontmostAppInfo | null>(null);
  const [recentTurns, setRecentTurns] = useState<readonly JarvisContextTurn[]>([]);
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
  }, [exchange.botMessages.length, awaitingSince, directReply?.text]);

  const executeActionQueue = useCallback(
    async (
      steps: readonly DesktopComputerAction[],
      options?: {
        readonly skipFirstConfirm?: boolean;
        readonly note?: string;
        readonly telemetry?: { readonly baseAt: number; readonly stepDoneMs: number[] };
      },
    ): Promise<boolean> => {
      if (!summonBridge?.executeComputerAction) {
        setStatusError("On-screen actions require the desktop app.");
        return false;
      }
      setPendingAction(null);
      setStatusError(null);
      setPermissionBanner(null);
      planAbortRef.current = false;

      for (let i = 0; i < steps.length; i += 1) {
        if (planAbortRef.current) return false;
        const step = steps[i]!;
        const mustConfirm = !(i === 0 && options?.skipFirstConfirm) && requiresActionConfirmation(step);
        if (mustConfirm) {
          setPendingAction({
            action: step,
            remainingSteps: steps.slice(i + 1),
            note: options?.note ?? describeComputerAction(step),
          });
          return true;
        }
        setRunningAction(true);
        try {
          const result = await summonBridge.executeComputerAction(step);
          if (result.ok) {
            options?.telemetry?.stepDoneMs.push(Date.now() - options.telemetry.baseAt);
            setDirectReply((prev) => ({
              text: prev?.text || result.summary,
              model: prev?.model ?? "jarvis",
              ...(prev?.transcript ? { transcript: prev.transcript } : {}),
              ...(prev?.prompt ? { prompt: prev.prompt } : {}),
              ...(prev?.ttftMs !== undefined ? { ttftMs: prev.ttftMs } : {}),
              ...(prev?.totalMs !== undefined ? { totalMs: prev.totalMs } : {}),
              actionSummary: result.summary,
            }));
          } else {
            if (result.reason === "permission-denied" && result.permission) {
              setPermissionBanner({ kind: result.permission, message: result.message });
            } else if (result.reason === "cancelled") {
              setDirectReply((prev) =>
                prev ? { ...prev, actionSummary: "Cancelled." } : { text: "Action cancelled.", model: "jarvis" },
              );
            } else {
              setStatusError(result.message);
            }
            return false;
          }
        } catch (error) {
          setStatusError(error instanceof Error ? error.message : String(error));
          return false;
        } finally {
          setRunningAction(false);
        }
      }
      return true;
    },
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
      const response = await client.sendMessage(targetBotId, {
        text: finalText,
        ...(options?.cardId ? { card_id: options.cardId } : {}),
        ...(options?.activePanel ? { active_panel: options.activePanel } : {}),
      });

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
      if ((!text && !hasAudio && !screenToAttach) || !activeBotId || sending) {
        return false;
      }

      setStatusError(null);
      setPendingAction(null);
      setPickerOpen(false);
      setSending(true);
      if (screenToAttach) setReadingScreen(true);

      // Card clicks or explicit "Send to bot" bypass fast perception and go directly to the bot.
      if (input.cardId || input.forceBotDirect) {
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
        } catch (error) {
          setAwaitingSince(null);
          setOptimisticUser(null);
          setStatusError(error instanceof Error ? error.message : String(error));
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
        model: "google/gemini-2.5-flash-lite",
        ...(text ? { prompt: text } : {}),
        streaming: true,
      });

      const context = buildJarvisWorkspaceContext({
        bots,
        activeBot,
        tasksByBotId: allBotTasksQuery.data ?? {},
        needsYouItems,
        frontmostApp,
        canControlMac: Boolean(summonBridge?.executeComputerAction),
        accessibilityGranted: summonState?.permissions.accessibility === "granted",
        recentTurns,
      });

      let delegatedOnce = false;
      let liveTranscript = "";
      let liveDelegatedBot: { id: string; name: string } | null = null;

      // Per-command latency telemetry milestones (JARVIS_ARCHITECTURE.md §7.7).
      // For voice commands every milestone is measured relative to key release (`keyup = 0`).
      const commandStartedAt = Date.now();
      const keydownAt = lastKeydownAtRef.current;
      const keyupAt = hasAudio ? (lastKeyupAtRef.current ?? commandStartedAt) : lastKeyupAtRef.current;
      lastKeydownAtRef.current = null;
      lastKeyupAtRef.current = null;
      const originAt = hasAudio && keyupAt !== null ? keyupAt : commandStartedAt;
      const commandId = `cmd-${commandStartedAt}`;
      let transcriptFinalMs: number | null = null;
      let firstTokenMs: number | null = null;
      let firstTextPaintedMs: number | null = null;
      let firstAudioMs: number | null = null;
      let planReceivedMs: number | null = null;
      const stepDoneMs: number[] = [];
      let spokenBuffer = "";
      let spokeOnce = false;
      let paintPromise: Promise<void> | null = null;

      void summonBridge?.stopSpeaking?.();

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
                ...(prev?.transcript ? { transcript: prev.transcript } : {}),
                ...(prev?.prompt ? { prompt: prev.prompt } : {}),
                streaming: true,
              }));
            },
            onTranscript: (spoken) => {
              liveTranscript = spoken;
              transcriptFinalMs = Date.now() - originAt;
              setDraft("");
              setDirectReply((prev) => ({
                text: prev?.text ?? "",
                model: prev?.model ?? "google/gemini-2.5-flash-lite",
                transcript: spoken,
                ...(prev?.ttftMs !== undefined ? { ttftMs: prev.ttftMs } : {}),
                streaming: true,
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
                  model: prev?.model ?? "google/gemini-2.5-flash-lite",
                  ...(prev?.transcript ? { transcript: prev.transcript } : {}),
                  ...(prev?.prompt ? { prompt: prev.prompt } : {}),
                  ...(prev?.ttftMs !== undefined ? { ttftMs: prev.ttftMs } : {}),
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
                    }).catch((err) => {
                      setStatusError(err instanceof Error ? err.message : String(err));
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
              spokenBuffer += delta;
              if (voiceReplyEnabled && !spokeOnce && /[.!?]\s|\n/.test(spokenBuffer) && spokenBuffer.trim().length >= 12) {
                spokeOnce = true;
                firstAudioMs = Date.now() - originAt;
                void summonBridge?.speak?.(spokenBuffer.trim());
              }
              setDirectReply((prev) => ({
                text: (prev?.text ?? "") + delta,
                model: prev?.model ?? "google/gemini-2.5-flash-lite",
                ...(prev?.transcript ? { transcript: prev.transcript } : {}),
                ...(prev?.prompt ? { prompt: prev.prompt } : {}),
                ...(prev?.ttftMs !== undefined ? { ttftMs: prev.ttftMs } : {}),
                ...(prev?.delegatedBotId ? { delegatedBotId: prev.delegatedBotId } : {}),
                ...(prev?.delegatedBotName ? { delegatedBotName: prev.delegatedBotName } : {}),
                streaming: true,
              }));
            },
          },
        );

        setReadingScreen(false);
        setCapturedScreen(null);

        const spokenOrTyped = [text, result.transcript].filter(Boolean).join(" ").trim();
        if (spokenOrTyped && result.text) {
          setRecentTurns((prev) => [
            ...prev.slice(-4),
            { role: "user", text: spokenOrTyped },
            { role: "assistant", text: result.text },
          ]);
        }

        if (voiceReplyEnabled && !spokeOnce && result.text) {
          spokeOnce = true;
          firstAudioMs = Date.now() - originAt;
          void summonBridge?.speak?.(result.text);
        }

        setDirectReply((prev) => ({
          text: result.text || prev?.text || "",
          model: result.model,
          ...(result.transcript ? { transcript: result.transcript } : {}),
          ...(text && !result.transcript ? { prompt: text } : {}),
          ttftMs: result.ttftMs,
          totalMs: result.totalMs,
          ...(liveDelegatedBot
            ? {
                delegatedBotId: liveDelegatedBot.id,
                delegatedBotName: liveDelegatedBot.name,
              }
            : {}),
          streaming: false,
        }));

        // Handle desktop action or multi-step plan directive after the brief explanation streams in.
        const actionSteps: readonly DesktopComputerAction[] =
          result.directive.kind === "plan"
            ? result.directive.plan.steps
            : result.directive.kind === "action"
              ? [result.directive.action]
              : [];
        if (actionSteps.length > 0) {
          await executeActionQueue(actionSteps, {
            note: result.text,
            telemetry: { baseAt: originAt, stepDoneMs },
          });
        }

        if (paintPromise) {
          await paintPromise;
        } else if (result.text && firstTextPaintedMs === null) {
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
          transcriptFinalMs,
          firstTokenMs: firstTokenMs ?? (result.ttftMs !== null ? commandStartedAt - originAt + result.ttftMs : null),
          firstTextPaintedMs,
          firstAudioMs,
          planReceivedMs,
          ...(stepDoneMs.length > 0 ? { stepDoneMs } : {}),
          totalMs: Date.now() - originAt,
          createdAt: new Date().toISOString(),
        };
        void summonBridge?.logTelemetry?.(telemetryEntry);

        return true;
      } catch (error) {
        setReadingScreen(false);
        // If audio stream failed, let useDictation fall back cleanly to Whisper STT.
        if (hasAudio) {
          setDirectReply(null);
          return false;
        }
        // For typed messages, fall back seamlessly straight to the active Fluid Bot!
        setDirectReply(null);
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
        } catch (fallbackError) {
          setAwaitingSince(null);
          setOptimisticUser(null);
          setStatusError(
            fallbackError instanceof Error
              ? fallbackError.message
              : error instanceof Error
                ? error.message
                : String(error),
          );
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
      bots,
      dispatchToFluidBot,
      executeActionQueue,
      frontmostApp,
      needsYouItems,
      recentTurns,
      sending,
      summonBridge,
      summonState?.permissions.accessibility,
      voiceReplyEnabled,
    ],
  );

  const sendToBot = useCallback(
    async (
      rawText: string,
      options?: {
        readonly cardId?: string;
        readonly includeScreen?: boolean;
        readonly forceBotDirect?: boolean;
      },
    ): Promise<boolean> => {
      return await runJarvisTurn({
        text: rawText,
        screen: options?.includeScreen === false ? null : capturedScreen,
        ...(options?.cardId ? { cardId: options.cardId } : {}),
        ...(options?.forceBotDirect ? { forceBotDirect: true } : {}),
      });
    },
    [capturedScreen, runJarvisTurn],
  );

  const sendToBotRef = useRef(sendToBot);
  sendToBotRef.current = sendToBot;

  const dictation = useDictation({
    onAudioClip: async (clip) => {
      // Only send raw audio directly on auto-send (push-to-talk); plain click-to-dictate fills the box.
      if (!autoSendNextTranscriptRef.current || !activeBotId) {
        return false;
      }
      autoSendNextTranscriptRef.current = false;
      const handled = await runJarvisTurn({
        ...(draft.trim() ? { text: draft.trim() } : {}),
        audioBase64: clip.audioBase64,
        audioMimeType: clip.mimeType,
        screen: capturedScreen,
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

  // Pin window open whenever conversation, draft, recording, action, or screen preview is active.
  const isPinned =
    draft.trim().length > 0 ||
    sending ||
    readingScreen ||
    runningAction ||
    pendingAction !== null ||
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
        planAbortRef.current = true;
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
      setStatusError(null);
      setPermissionBanner(null);
      setPickerOpen(false);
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
    dictation,
    gateDesktopSignIn,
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
    setPendingAction(null);
    setRecentTurns([]);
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

      if (event.key === "Enter" && pendingAction && !event.shiftKey && !event.metaKey && !event.ctrlKey) {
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
    captureScreen,
    capturedScreen?.mode,
    dictation,
    executeActionQueue,
    handleClose,
    handleOpenInMain,
    pendingAction,
    pickerOpen,
    runningAction,
    selectBot,
    summonBridge,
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
  const missingSetupPermissions = useMemo(() => {
    const perms = summonState?.permissions;
    if (!perms) return [] as ReadonlyArray<{ readonly kind: "microphone" | "screen" | "accessibility"; readonly label: string }>;
    const list: Array<{ readonly kind: "microphone" | "screen" | "accessibility"; readonly label: string }> = [];
    if (perms.microphone !== "granted") list.push({ kind: "microphone", label: "Microphone" });
    if (perms.screen !== "granted") list.push({ kind: "screen", label: "Screen Recording" });
    if (perms.accessibility !== undefined && perms.accessibility !== "granted") {
      list.push({ kind: "accessibility", label: "Accessibility" });
    }
    return list;
  }, [summonState?.permissions]);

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
            ) : runningAction ? (
              <span
                className="inline-flex items-center gap-1.5 rounded-full bg-primary/12 px-2 py-0.5 text-xs font-medium text-primary"
                role="status"
                data-testid="summon-acting-badge"
              >
                <MousePointerClickIcon className="size-3 animate-pulse" />
                Acting… Esc to stop
              </span>
            ) : capturedScreen ? (
              <span
                className="inline-flex items-center gap-1.5 rounded-full bg-primary/12 px-2 py-0.5 text-xs font-medium text-primary"
                data-testid="summon-screen-badge"
              >
                <EyeIcon className="size-3" />
                Seeing {capturedScreen.mode === "window" ? "window" : "screen"}
              </span>
            ) : totalRunningTasks > 0 || needsYouItems.length > 0 ? (
              <span
                className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"
                data-testid="summon-board-status"
              >
                {needsYouItems.length > 0 ? (
                  <span aria-hidden className="size-1.5 rounded-full bg-primary" />
                ) : (
                  <CloudIcon className="size-3" />
                )}
                {[
                  totalRunningTasks > 0 ? `Running ${totalRunningTasks}` : null,
                  needsYouItems.length > 0 ? `Needs you ${needsYouItems.length}` : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            ) : frontmostApp?.appName ? (
              <span
                className="max-w-44 truncate text-xs text-muted-foreground"
                data-testid="summon-frontmost-app"
              >
                Over {frontmostApp.appName}
              </span>
            ) : null}
          </div>

          <div className="no-drag flex shrink-0 items-center gap-1">
            {summonBridge?.speak ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-pressed={voiceReplyEnabled}
                aria-label={voiceReplyEnabled ? "Mute spoken replies" : "Speak replies aloud"}
                title={voiceReplyEnabled ? "Voice reply on (click to mute)" : "Speak replies aloud"}
                data-testid="summon-voice-reply-toggle"
                onClick={() => {
                  setVoiceReplyEnabled((prev) => {
                    const next = !prev;
                    if (!next) void summonBridge.stopSpeaking?.();
                    try {
                      window.localStorage.setItem(VOICE_REPLY_STORAGE_KEY, next ? "1" : "0");
                    } catch {
                      // ignore storage errors
                    }
                    return next;
                  });
                }}
                className={voiceReplyEnabled ? "text-primary" : "text-muted-foreground"}
              >
                {voiceReplyEnabled ? (
                  <Volume2Icon className="size-3.5" />
                ) : (
                  <VolumeXIcon className="size-3.5" />
                )}
              </Button>
            ) : null}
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

        {/* First-use non-blocking permissions setup strip for screen & desktop actions */}
        {!permissionBanner &&
        !permSetupDismissed &&
        !hasExchange &&
        missingSetupPermissions.length > 0 ? (
          <div
            className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-muted/35 px-3.5 py-2 text-xs"
            data-testid="summon-permissions-setup"
          >
            <span className="text-muted-foreground">
              {missingSetupPermissions.length === 1
                ? "Enable 1 permission for full desktop mode:"
                : `Enable ${missingSetupPermissions.length} permissions for screen & Mac actions:`}
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              {missingSetupPermissions.map((perm) => (
                <QuietButton
                  key={perm.kind}
                  type="button"
                  data-testid={`summon-setup-perm-${perm.kind}`}
                  onClick={() => void summonBridge?.openPermissionSettings(perm.kind)}
                >
                  <Settings2Icon className="size-3" />
                  {perm.label}
                </QuietButton>
              ))}
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="Hide permissions setup"
                onClick={() => {
                  setPermSetupDismissed(true);
                  try {
                    window.localStorage.setItem(PERM_SETUP_DISMISSED_KEY, "1");
                  } catch {
                    // ignore storage errors
                  }
                }}
              >
                <XIcon className="size-3" />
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

        {/* Action confirmation card for irreversible desktop actions */}
        {pendingAction ? (
          <div
            className="flex items-center justify-between gap-3 border-t border-border/60 bg-muted/45 px-4 py-2.5 text-xs"
            role="alertdialog"
            data-testid="summon-action-confirm"
          >
            <div className="flex min-w-0 items-center gap-2">
              <ShieldAlertIcon className="size-4 shrink-0 text-primary" />
              <div className="min-w-0">
                <div className="truncate font-medium text-foreground">
                  {describeComputerAction(pendingAction.action)}
                </div>
                <div className="truncate text-muted-foreground">
                  Confirm before running · Enter to run, Esc to cancel
                </div>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <QuietButton
                type="button"
                onClick={() => {
                  setPendingAction(null);
                  textareaRef.current?.focus();
                }}
              >
                Cancel
              </QuietButton>
              <PrimaryButton
                type="button"
                data-testid="summon-action-confirm-run"
                onClick={() =>
                  void executeActionQueue([pendingAction.action, ...pendingAction.remainingSteps], {
                    skipFirstConfirm: true,
                    note: pendingAction.note,
                  })
                }
              >
                <CheckIcon className="size-3" />
                Run
              </PrimaryButton>
            </div>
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
                {directReply.transcript || directReply.prompt ? (
                  <div className="mb-2 flex justify-end">
                    <div className="max-w-[86%] rounded-xl border border-border/60 bg-secondary px-3 py-1.5 text-[0.8125rem] leading-relaxed text-foreground [overflow-wrap:anywhere]">
                      {directReply.transcript ?? directReply.prompt}
                    </div>
                  </div>
                ) : null}
                <div className="text-sm leading-relaxed text-foreground">
                  {directReply.text ? (
                    <BotMessageContent text={directReply.text} />
                  ) : directReply.streaming ? (
                    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                      <LoaderCircleIcon className="size-3 animate-spin" />
                      Thinking…
                    </span>
                  ) : null}
                </div>
                {directReply.actionSummary ? (
                  <div
                    className="mt-1.5 inline-flex items-center gap-1.5 rounded-full bg-primary/10 px-2.5 py-0.5 text-xs font-medium text-primary"
                    data-testid="summon-action-result"
                  >
                    <CheckIcon className="size-3" />
                    {directReply.actionSummary}
                  </div>
                ) : null}
                <div className="mt-1.5 flex items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span>
                    {directReply.delegatedBotName
                      ? `Sent to ${directReply.delegatedBotName}`
                      : "Instant"}
                    {typeof directReply.ttftMs === "number"
                      ? ` · ${directReply.ttftMs} ms`
                      : ""}
                    {directReply.streaming ? " · streaming…" : ""}
                  </span>
                  <div className="flex items-center gap-1">
                    {directReply.delegatedBotId ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        onClick={() => void summonBridge?.openInMainWindow(directReply.delegatedBotId!)}
                      >
                        Open {directReply.delegatedBotName ?? "bot"}
                      </Button>
                    ) : directReply.transcript || directReply.prompt ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        onClick={() => {
                          const text = directReply.transcript ?? directReply.prompt ?? "";
                          setDirectReply(null);
                          void sendToBot(text, { includeScreen: false, forceBotDirect: true });
                        }}
                      >
                        Continue with {activeBot?.name ?? "bot"}
                      </Button>
                    ) : null}
                  </div>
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
