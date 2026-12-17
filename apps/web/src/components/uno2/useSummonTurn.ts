/**
 * Turn orchestration hook for the Quick Bar Glass Pill (`/summon`):
 * handles direct Fluid Bot dispatch, fast streaming Jarvis turns, TTS stream
 * playback, iterative Mac action loops, and per-bot history persistence.
 *
 * @module components/uno2/useSummonTurn
 */
import type {
  DesktopComputerAction,
  DesktopFrontmostAppInfo,
  DesktopJarvisTelemetryEntry,
  DesktopSummonBridge,
  DesktopSummonCaptureResult,
  DesktopSummonState,
} from "@t3tools/contracts";
import type { QueryClient } from "@tanstack/react-query";
import { type Dispatch, type RefObject, type SetStateAction, useCallback } from "react";

import { readLocalApi } from "../../localApi";
import { maxMessageSeq, type OptimisticUserMessage } from "../../uno2/botStreamState";
import { getSharedFluidBotsClient } from "../../uno2/fluidBotsClient";
import type { BotInboxItem, BotMessage, BotProfile, BotTask } from "../../uno2/types";
import { uno2QueryKeys, writeLastBotId } from "../../uno2/useUno2Data";
import {
  buildJarvisWorkspaceContext,
  buildQuickBarRecordItems,
  getJarvisOrchestratorBridge,
  mergeBotAndSessionTurns,
  requestJarvisVisual,
  resolveDelegatedBot,
  streamJarvisRequest,
  type JarvisContextTurn,
  type JarvisDirective,
  type JarvisRichCard,
} from "./jarvisContract";
import {
  extractActionDirective,
  runJarvisActionLoop,
  type SummonActionOutcome,
  type SummonPendingAction,
} from "./SummonActions";
import type { SummonPcmAudioPlayer } from "./summonAudioPlayer";
import { buildScreenActivePanel } from "./summonBar.logic";
import type { DirectReplyState, SummonReplyVisual } from "./SummonReplyPane";

export type ScreenCaptureSuccess = Extract<DesktopSummonCaptureResult, { ok: true }>;

const BOTS_UNAVAILABLE_LINE = "Боты сейчас недоступны, попробую позже";

export function useSummonTurn(deps: {
  readonly summonBridge: DesktopSummonBridge | undefined;
  readonly queryClient: QueryClient;
  readonly bots: readonly BotProfile[];
  readonly botsUnavailable: boolean;
  readonly activeBot: BotProfile | null;
  readonly activeBotId: string | null;
  readonly memoryKey: string;
  readonly streamMessages: readonly BotMessage[];
  readonly tasksByBotId: Readonly<Record<string, readonly BotTask[]>>;
  readonly needsYouItems: readonly BotInboxItem[];
  readonly orchestratorState?: string | null;
  readonly frontmostApp: DesktopFrontmostAppInfo | null;
  readonly setFrontmostApp: (info: DesktopFrontmostAppInfo) => void;
  readonly summonState: DesktopSummonState | null;
  readonly recentTurns: readonly JarvisContextTurn[];
  readonly appendSessionTurns: (
    botId: string | null,
    nextEntries: readonly JarvisContextTurn[],
  ) => void;
  readonly sending: boolean;
  readonly setSending: Dispatch<SetStateAction<boolean>>;
  readonly setReadingScreen: Dispatch<SetStateAction<boolean>>;
  readonly setDraft: Dispatch<SetStateAction<string>>;
  readonly setStatusError: Dispatch<SetStateAction<string | null>>;
  readonly setPendingAction: Dispatch<SetStateAction<SummonPendingAction | null>>;
  readonly setPickerOpen: Dispatch<SetStateAction<boolean>>;
  readonly setCapturedScreen: Dispatch<SetStateAction<ScreenCaptureSuccess | null>>;
  readonly setDirectReply: Dispatch<SetStateAction<DirectReplyState | null>>;
  readonly setSelectedBotId: Dispatch<SetStateAction<string | null>>;
  readonly setSessionBaselineSeq: Dispatch<SetStateAction<number | null>>;
  readonly setOptimisticUser: Dispatch<SetStateAction<OptimisticUserMessage | null>>;
  readonly setAwaitingSince: Dispatch<SetStateAction<string | null>>;
  readonly setActionStatusLabel: Dispatch<SetStateAction<string | null>>;
  readonly executeActionQueue: (
    steps: readonly DesktopComputerAction[],
    options?: {
      readonly skipFirstConfirm?: boolean;
      readonly note?: string;
      readonly telemetry?: { readonly baseAt: number; readonly stepDoneMs: number[] };
    },
  ) => Promise<SummonActionOutcome>;
  readonly planAbortRef: RefObject<boolean>;
  readonly lastKeydownAtRef: RefObject<number | null>;
  readonly lastKeyupAtRef: RefObject<number | null>;
  readonly audioPlayerRef: RefObject<SummonPcmAudioPlayer | null>;
  readonly onFirstTtsAudioRef: RefObject<(() => void) | null>;
  readonly voiceReplyEnabled: boolean;
}) {
  const {
    summonBridge,
    queryClient,
    bots,
    botsUnavailable,
    activeBot,
    activeBotId,
    memoryKey,
    streamMessages,
    tasksByBotId,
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
    executeActionQueue,
    planAbortRef,
    lastKeydownAtRef,
    lastKeyupAtRef,
    audioPlayerRef,
    onFirstTtsAudioRef,
    voiceReplyEnabled,
  } = deps;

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
      const currentMaxSeq = isSameBot ? maxMessageSeq(streamMessages) : 0;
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
    [
      activeBotId,
      queryClient,
      setAwaitingSince,
      setDirectReply,
      setOptimisticUser,
      setSelectedBotId,
      setSessionBaselineSeq,
      streamMessages,
      summonBridge,
    ],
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
      void summonBridge?.clearAnnotations?.();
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

      const mergedHistory = mergeBotAndSessionTurns(streamMessages, recentTurns);
      const context = buildJarvisWorkspaceContext({
        bots,
        activeBot,
        tasksByBotId,
        needsYouItems,
        frontmostApp,
        canControlMac: Boolean(summonBridge?.executeComputerAction),
        accessibilityGranted: summonState?.permissions.accessibility === "granted",
        screenGranted: summonState?.permissions.screen === "granted",
        ...(summonState?.permissions.appNameForPermissions
          ? { permissionAppName: summonState.permissions.appNameForPermissions }
          : {}),
        ...(orchestratorState ? { orchestratorState } : {}),
        recentTurns: mergedHistory,
      });

      let delegatedOnce = false;
      let liveTranscript = "";
      let liveDelegatedBot: { id: string; name: string } | null = null;
      const liveCards: JarvisRichCard[] = [];
      let liveVisuals: SummonReplyVisual[] = [];
      const handledVisualIds = new Set<string>();
      let openedWorkOnce = false;

      const upsertLiveVisual = (next: SummonReplyVisual) => {
        const idx = liveVisuals.findIndex((item) => item.id === next.id);
        liveVisuals =
          idx >= 0
            ? liveVisuals.map((item, i) => (i === idx ? next : item))
            : [...liveVisuals, next];
        const snapshot = liveVisuals;
        setDirectReply((prev) => ({
          text: prev?.text ?? "",
          model: prev?.model ?? "anthropic/claude-haiku-5.5",
          ...(prev?.transcript ? { transcript: prev.transcript } : {}),
          ...(prev?.prompt ? { prompt: prev.prompt } : {}),
          ...(prev?.sttMs !== undefined ? { sttMs: prev.sttMs } : {}),
          ...(prev?.ttftMs !== undefined ? { ttftMs: prev.ttftMs } : {}),
          ...(prev?.totalMs !== undefined ? { totalMs: prev.totalMs } : {}),
          ...(prev?.delegatedBotId ? { delegatedBotId: prev.delegatedBotId } : {}),
          ...(prev?.delegatedBotName ? { delegatedBotName: prev.delegatedBotName } : {}),
          ...(prev?.actionSummary ? { actionSummary: prev.actionSummary } : {}),
          ...(prev?.cards ? { cards: prev.cards } : {}),
          visuals: snapshot,
          streaming: prev?.streaming ?? true,
        }));
      };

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

      const handleTurnDirective = (directive: JarvisDirective) => {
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
            ...(liveVisuals.length > 0 ? { visuals: liveVisuals } : {}),
            streaming: prev?.streaming ?? true,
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
          return;
        }

        if (directive.kind === "action" || directive.kind === "plan") {
          if (planReceivedMs === null) {
            planReceivedMs = Date.now() - originAt;
          }
          return;
        }

        if (directive.kind === "open_work" && !openedWorkOnce) {
          openedWorkOnce = true;
          const targetBot = resolveDelegatedBot(bots, directive.botId, activeBotId);
          const resolvedId = targetBot?.id ?? activeBotId;
          if (resolvedId) {
            void summonBridge?.openInMainWindow(resolvedId, {
              ...(directive.focus ? { focus: directive.focus } : {}),
              keepOverlayOpen: true,
            });
          }
          return;
        }

        if (directive.kind === "visual" && !handledVisualIds.has(directive.id)) {
          handledVisualIds.add(directive.id);
          const targetBot = resolveDelegatedBot(bots, directive.botId, activeBotId);
          const targetBotId = targetBot?.id ?? activeBotId ?? "cooper";
          const inlineHtml = directive.html?.trim();
          const shouldOpenWork = directive.openWork !== false;

          if (
            (directive.visualKind === "html" || directive.visualKind === "diagram") &&
            inlineHtml
          ) {
            upsertLiveVisual({
              id: directive.id,
              botId: targetBotId,
              kind: directive.visualKind,
              title: directive.title,
              html: inlineHtml,
            });
            void summonBridge?.showVisualInMainWindow?.({
              id: directive.id,
              botId: targetBotId,
              kind: directive.visualKind,
              title: directive.title,
              html: inlineHtml,
              openWork: shouldOpenWork,
              createdAt: new Date().toISOString(),
            });
            return;
          }

          upsertLiveVisual({
            id: directive.id,
            botId: targetBotId,
            kind: directive.visualKind,
            title: directive.title,
            loading: true,
          });
          void requestJarvisVisual({
            kind: directive.visualKind,
            title: directive.title,
            ...(directive.prompt ? { prompt: directive.prompt } : {}),
            ...(inlineHtml ? { html: inlineHtml } : {}),
          })
            .then((generated) => {
              upsertLiveVisual({
                id: directive.id,
                botId: targetBotId,
                kind: generated.kind,
                title: generated.title,
                ...(generated.imageUrl ? { imageUrl: generated.imageUrl } : {}),
                ...(generated.html ? { html: generated.html } : {}),
              });
              void summonBridge?.showVisualInMainWindow?.({
                id: directive.id,
                botId: targetBotId,
                kind: generated.kind,
                title: generated.title,
                ...(generated.imageUrl ? { imageUrl: generated.imageUrl } : {}),
                ...(generated.html ? { html: generated.html } : {}),
                openWork: shouldOpenWork,
                createdAt: new Date().toISOString(),
              });
            })
            .catch((error) => {
              upsertLiveVisual({
                id: directive.id,
                botId: targetBotId,
                kind: directive.visualKind,
                title: directive.title,
                error: error instanceof Error ? error.message : String(error),
              });
            });
        }
      };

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
                ...(liveVisuals.length > 0 ? { visuals: liveVisuals } : {}),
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
                ...(liveVisuals.length > 0 ? { visuals: liveVisuals } : {}),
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
                ...(liveVisuals.length > 0 ? { visuals: liveVisuals } : {}),
                cards: [...liveCards],
                streaming: prev?.streaming ?? true,
              }));
            },
            onDirective: handleTurnDirective,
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
                ...(liveVisuals.length > 0 ? { visuals: liveVisuals } : {}),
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
          ...(liveVisuals.length > 0 ? { visuals: liveVisuals } : {}),
          ...(liveDelegatedBot
            ? {
                delegatedBotId: liveDelegatedBot.id,
                delegatedBotName: liveDelegatedBot.name,
              }
            : {}),
          streaming: false,
        }));

        const loopResult = await runJarvisActionLoop({
          initialDirective: extractActionDirective(result.directives),
          initialText: result.text,
          initialModel: result.model,
          spokenOrTyped,
          originAt,
          stepDoneMs,
          liveCards,
          summonBridge,
          frontmostApp,
          setFrontmostApp,
          bots,
          activeBot,
          tasksByBotId,
          needsYouItems,
          ...(orchestratorState ? { orchestratorState } : {}),
          accessibilityGranted: summonState?.permissions.accessibility === "granted",
          screenGranted: summonState?.permissions.screen === "granted",
          mergedHistory,
          onFollowUpDirective: handleTurnDirective,
          executeActionQueue,
          abortRef: planAbortRef,
          setActionStatusLabel,
          setDirectReply,
        });
        const finalAssistantText = loopResult.finalAssistantText;
        const allExecutedSteps = loopResult.allExecutedSteps;
        loopRounds = loopResult.loopRounds;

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
        if (hasAudio) {
          setDirectReply(null);
          return false;
        }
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
      appendSessionTurns,
      audioPlayerRef,
      bots,
      botsUnavailable,
      dispatchToFluidBot,
      executeActionQueue,
      frontmostApp,
      lastKeydownAtRef,
      lastKeyupAtRef,
      memoryKey,
      needsYouItems,
      onFirstTtsAudioRef,
      orchestratorState,
      planAbortRef,
      queryClient,
      recentTurns,
      sending,
      setActionStatusLabel,
      setAwaitingSince,
      setCapturedScreen,
      setDirectReply,
      setDraft,
      setFrontmostApp,
      setOptimisticUser,
      setPendingAction,
      setPickerOpen,
      setReadingScreen,
      setSending,
      setStatusError,
      streamMessages,
      summonBridge,
      summonState?.permissions.accessibility,
      summonState?.permissions.appNameForPermissions,
      summonState?.permissions.screen,
      summonState?.ttsStatus?.activeProvider,
      tasksByBotId,
      voiceReplyEnabled,
    ],
  );

  return { runJarvisTurn };
}
