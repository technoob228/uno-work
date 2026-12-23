/**
 * One Quick Bar turn: the pill is a window into a real dialogue with the
 * selected bot, plus hands on the Mac.
 *
 * 1. The words show at once, a fast router (native tool calls) decides in
 *    ~1 s: conversation, doing something on the Mac, a picture, Uno Work, a
 *    cloud microthread — or several at once — and says one short phrase.
 * 2. Conversation goes to the REAL bot (same history as Work and Telegram)
 *    with `active_panel` = what is on screen + the pill's recent actions.
 *    Its reply streams in; a queued reply is polled every 0.5 s.
 * 3. Doing runs the look → 1–3 steps → look loop (`SummonActions`) with a
 *    live step list and an honest last line, which is then written quietly
 *    into the bot's history (`messages/record`, no new bot turn).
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

import { takeLastFirstFrameMs } from "../../hooks/pcmCapture";
import { readLocalApi } from "../../localApi";
import { appendVoiceRecordingsToPrompt } from "../../mediaCapture/voiceRecording";
import { maxMessageSeq, type OptimisticUserMessage } from "../../uno2/botStreamState";
import { getSharedFluidBotsClient } from "../../uno2/fluidBotsClient";
import { PERSONAL_REPLY, repeatsPersonal } from "../../uno2/personalMessage";
import type {
  BotInboxItem,
  BotMemoryResponse,
  BotMessage,
  BotProfile,
  BotTask,
  RecordBotMessageItem,
} from "../../uno2/types";
import { uno2QueryKeys, writeLastBotId } from "../../uno2/useUno2Data";
import {
  appendActionJournal,
  buildJarvisWorkspaceContext,
  buildPillActivePanel,
  buildShortcutHints,
  describeComputerAction,
  getJarvisOrchestratorBridge,
  type JarvisContextTurn,
  type JarvisDirective,
  type JarvisPlannedStep,
  type JarvisRichCard,
  JarvisStreamError,
  mergeBotAndSessionTurns,
  readActionJournal,
  requestJarvisVisual,
  resolveDelegatedBot,
  streamJarvisRequest,
} from "./jarvisContract";
import { ACCESS_CARD } from "./accessCard.logic";
import { CREATE_BOT_CARD } from "./preparedBot.logic";
import {
  detectPillLang,
  type PillLoopResult,
  plannerReplyFromDirectives,
  runPillActionLoop,
  type SummonPendingAction,
} from "./SummonActions";
import type { SummonPcmAudioPlayer } from "./summonAudioPlayer";
import type { ScreenPermissionBanner } from "./SummonChrome";
import type { DirectReplyState, SummonReplyVisual } from "./SummonReplyPane";
import { runPillCommand } from "./summonExactCommand";
import {
  askWithLiveFallback,
  cancelRunningBotTasks,
  EMPTY_BRAIN_REPLY,
  isSummonLiveBrainOn,
} from "./summonLiveBrain";
import {
  historyWithTasks,
  keepUnsentQuickTurn,
  newQuickMark,
  type QuickMessage,
  takeUnsentQuickTurn,
  wordsForBox,
} from "./quickBarUnsent";
import { takeQuickBarVoice } from "./quickBarVoice";
import { readCameraSummary, readScreenSummary, type ScreenPicture } from "./summonScreenSummary";
import { samplesOnly } from "../../uno2/sampleData";
import { visualToChatBlock } from "./summonVisualStore";
import { turnLooksAtScreen } from "./useSummonEyes";

export type ScreenCaptureSuccess = Extract<DesktopSummonCaptureResult, { ok: true }>;

const BOTS_UNAVAILABLE_LINE = "Bots are unavailable right now — try again in a moment.";
const QUEUED_POLL_MS = 500;
const QUEUED_POLL_MAX_MS = 90_000;
/** Longer than this, the router's "one short phrase" is an explanation, not a phrase. */
const INSTANT_PHRASE_MAX_CHARS = 48;

function emptyReply(): DirectReplyState {
  return { text: "", model: "" };
}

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
  readonly setPermissionBanner: Dispatch<SetStateAction<ScreenPermissionBanner | null>>;
  readonly setPickerOpen: Dispatch<SetStateAction<boolean>>;
  readonly setCapturedScreen: Dispatch<SetStateAction<ScreenCaptureSuccess | null>>;
  readonly setDirectReply: Dispatch<SetStateAction<DirectReplyState | null>>;
  readonly setSessionBaselineSeq: Dispatch<SetStateAction<number | null>>;
  readonly setOptimisticUser: Dispatch<SetStateAction<OptimisticUserMessage | null>>;
  readonly setAwaitingSince: Dispatch<SetStateAction<string | null>>;
  readonly setActionStatusLabel: Dispatch<SetStateAction<string | null>>;
  readonly setRunningAction: Dispatch<SetStateAction<boolean>>;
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
    setPermissionBanner,
    setPickerOpen,
    setCapturedScreen,
    setDirectReply,
    setSessionBaselineSeq,
    setOptimisticUser,
    setAwaitingSince,
    setActionStatusLabel,
    setRunningAction,
    planAbortRef,
    lastKeydownAtRef,
    lastKeyupAtRef,
    audioPlayerRef,
    onFirstTtsAudioRef,
    voiceReplyEnabled,
  } = deps;

  const patchReply = useCallback(
    (
      patch: Partial<DirectReplyState> | ((prev: DirectReplyState) => Partial<DirectReplyState>),
    ) => {
      setDirectReply((prev) => {
        const base = prev ?? emptyReply();
        return { ...base, ...(typeof patch === "function" ? patch(base) : patch) };
      });
    },
    [setDirectReply],
  );

  /** Speaks streamed text when voice replies are on (ElevenLabs stream or the system voice). */
  const startSpeech = useCallback(() => {
    if (!voiceReplyEnabled || !summonBridge) return null;
    audioPlayerRef.current?.stop();
    void summonBridge.stopSpeaking?.();
    let sessionId: string | null = null;
    let ended = false;
    const pending: string[] = [];
    if (summonBridge.speakStreamStart) {
      void summonBridge
        .speakStreamStart()
        .then((id) => {
          sessionId = id;
          for (const delta of pending.splice(0))
            void summonBridge.speakStreamDelta?.({ sessionId: id, delta });
          if (ended) void summonBridge.speakStreamFinish?.(id);
        })
        .catch(() => undefined);
    }
    let whole = "";
    return {
      push(delta: string) {
        whole += delta;
        if (sessionId) void summonBridge.speakStreamDelta?.({ sessionId, delta });
        else if (summonBridge.speakStreamStart) pending.push(delta);
      },
      finish() {
        ended = true;
        if (sessionId) void summonBridge.speakStreamFinish?.(sessionId);
        else if (!summonBridge.speakStreamStart && whole.trim()) void summonBridge.speak?.(whole);
      },
    };
  }, [audioPlayerRef, summonBridge, voiceReplyEnabled]);

  /** Waits for a queued bot reply by reading its feed every 0.5 s. */
  const pollForBotReply = useCallback(
    async (botId: string, afterSeq: number): Promise<BotMessage | null> => {
      const client = getSharedFluidBotsClient();
      const deadline = Date.now() + QUEUED_POLL_MAX_MS;
      while (Date.now() < deadline && !planAbortRef.current) {
        await new Promise((r) => setTimeout(r, QUEUED_POLL_MS));
        const feed = await client.getStream(botId, { limit: 12 }).catch(() => null);
        if (feed?.live_interim?.text) patchReply({ status: feed.live_interim.text });
        const reply = feed?.messages.find(
          (m) => m.sender === "bot" && m.seq > afterSeq && m.text.trim(),
        );
        if (reply) return reply;
      }
      return null;
    },
    [patchReply, planAbortRef],
  );

  /** Sends a message to a real bot and streams its answer into the pill. */
  const dispatchToFluidBot = useCallback(
    async (
      message: QuickMessage,
    ): Promise<{ readonly text: string; readonly taskIds: readonly string[] }> => {
      const { botId: targetBotId, mirror } = message;
      const isSameBot = targetBotId === activeBotId;
      const currentMaxSeq = isSameBot ? maxMessageSeq(streamMessages) : 0;
      if (isSameBot) {
        setSessionBaselineSeq((prev) => (prev === null ? currentMaxSeq : prev));
        setOptimisticUser({
          id: message.sentId,
          text: message.shownText ?? message.text,
          created_at: new Date().toISOString(),
          baselineMaxSeq: currentMaxSeq,
        });
      }
      setAwaitingSince(new Date().toISOString());
      const speech = mirror ? startSpeech() : null;

      const step = { n: -1, text: "" };
      const response = await getSharedFluidBotsClient().sendMessageStream(
        targetBotId,
        {
          text: message.text,
          sent_id: message.sentId,
          surface: "quick",
          // The reply pane draws the same card as the chat; without this the bot answers "make it yourself".
          ui_can: [CREATE_BOT_CARD, ACCESS_CARD, PERSONAL_REPLY],
          ...(repeatsPersonal(message.text, streamMessages) ? { personal: true as const } : {}),
          ...(message.cardId ? { card_id: message.cardId } : {}),
          ...(message.activePanel ? { active_panel: message.activePanel } : {}),
        },
        {
          onDelta: (n, delta) => {
            if (!mirror) return;
            if (n !== step.n) {
              step.n = n;
              step.text = delta;
            } else {
              step.text += delta;
            }
            speech?.push(delta);
            const text = step.text;
            patchReply({ text, fromBot: true, status: undefined, streaming: true });
          },
          onInterim: (interim) => {
            if (mirror && interim.text) patchReply({ status: interim.text });
          },
        },
      );

      let replyText = response.reply?.text ?? "";
      if (!replyText && (response.queued || !response.reply) && mirror) {
        patchReply({ status: "Waiting for the bot…" });
        const late = await pollForBotReply(
          targetBotId,
          response.user_message?.seq ?? currentMaxSeq,
        );
        replyText = late?.text ?? "";
      }
      speech?.finish();
      if (mirror && replyText) {
        patchReply({ text: replyText, fromBot: true, status: undefined, streaming: false });
      }

      writeLastBotId(targetBotId);
      void summonBridge?.notifyBotUpdated(targetBotId);
      void queryClient.invalidateQueries({ queryKey: uno2QueryKeys.botStream(targetBotId) });
      setAwaitingSince(null);
      setOptimisticUser(null);
      return {
        text: replyText,
        taskIds: [
          ...(response.spawned_tasks ?? []).map((task) => task.id),
          ...(response.steered_tasks ?? []),
        ],
      };
    },
    [
      activeBotId,
      patchReply,
      pollForBotReply,
      queryClient,
      setAwaitingSince,
      setOptimisticUser,
      setSessionBaselineSeq,
      startSpeech,
      streamMessages,
      summonBridge,
    ],
  );

  /** Writes lines into a bot's history without starting a bot turn. */
  const recordToBot = useCallback(
    (botId: string, items: readonly RecordBotMessageItem[]) => {
      if (items.length === 0 || botsUnavailable) return;
      void getSharedFluidBotsClient()
        .recordMessages(
          botId,
          items.map((item) => (repeatsPersonal(item.text) ? { ...item, personal: true } : item)),
        )
        .then(() => {
          void summonBridge?.notifyBotUpdated(botId);
          void queryClient.invalidateQueries({ queryKey: uno2QueryKeys.botStream(botId) });
        })
        .catch(() => undefined);
    },
    [botsUnavailable, queryClient, summonBridge],
  );

  const shortcutHintsFor = useCallback(
    (botId: string | null): string | null => {
      if (!botId) return null;
      const key = uno2QueryKeys.botMemory(botId);
      const cached = queryClient.getQueryData<BotMemoryResponse>(key);
      if (!cached) {
        void queryClient
          .prefetchQuery({
            queryKey: key,
            queryFn: () => getSharedFluidBotsClient().getMemory(botId),
            staleTime: 10 * 60_000,
          })
          .catch(() => undefined);
      }
      return buildShortcutHints(cached);
    },
    [queryClient],
  );

  const runJarvisTurn = useCallback(
    async (input: {
      readonly text?: string;
      readonly audioBase64?: string;
      readonly audioMimeType?: string;
      readonly language?: string;
      readonly screen?: ScreenCaptureSuccess | null;
      /** Why the screen could not be pictured, when the words are about it. */
      readonly unseen?: string | null;
      /** A still from the camera, when the take had eyes. */
      readonly camera?: ScreenPicture | null;
      /** The take had eyes: the pictures are what it is about. */
      readonly pointed?: boolean;
      /** A picture was attached to these very words: they are a new message, also when they repeat. */
      readonly newPicture?: boolean;
      readonly forceBotDirect?: boolean;
      readonly cardId?: string;
      /** The words on the pressed button: a card's answer goes out as a code ("create_bot"). */
      readonly shownText?: string;
    }): Promise<boolean> => {
      const typed = input.text?.trim() ?? "";
      const screen = input.screen ?? null;
      const hasAudio = Boolean(input.audioBase64);
      if ((!typed && !hasAudio && !screen) || sending) return false;

      planAbortRef.current = false;
      setStatusError(null);
      setPendingAction(null);
      setPickerOpen(false);
      setSending(true);
      void summonBridge?.clearAnnotations?.();
      if (!hasAudio) setDraft("");
      /** What of this turn got no answer from its bot. */
      const unsent: QuickMessage[] = [];
      const send = async (message: QuickMessage) => {
        try {
          return await dispatchToFluidBot(message);
        } catch (error) {
          unsent.push(message);
          throw error;
        }
      };
      // It didn't go out: the words are back in the box, unless something new is typed there.
      // The bot may have them all the same, so Enter on them sends the same message again.
      const wordsBack = (history?: readonly RecordBotMessageItem[]) => {
        if (!typed) return;
        if (unsent.length > 0) {
          keepUnsentQuickTurn({
            typed,
            botId: activeBotId,
            ...(input.cardId ? { cardId: input.cardId } : {}),
            messages: [...unsent],
            ...(history ? { history } : {}),
          });
        }
        if (!input.cardId) setDraft((prev) => (prev.trim() ? prev : wordsForBox(typed)));
      };
      const again = takeUnsentQuickTurn({ typed, botId: activeBotId, cardId: input.cardId });

      const commandStartedAt = Date.now();
      const keydownAt = lastKeydownAtRef.current;
      const keyupAt = lastKeyupAtRef.current;
      lastKeydownAtRef.current = null;
      lastKeyupAtRef.current = null;
      const originAt = keyupAt ?? commandStartedAt;
      const commandId = `q-${commandStartedAt}`;

      // The same words after a lost answer: only what didn't go out, exactly as it was.
      if (again && !input.newPicture && !input.pointed) {
        setDirectReply({ ...emptyReply(), prompt: input.shownText ?? typed, streaming: true });
        const taskIds: string[] = [];
        const sendAgain = async (message: QuickMessage) => {
          taskIds.push(...(await send(message)).taskIds);
          const other = message.botId === activeBotId ? null : message.botId;
          if (other)
            patchReply({
              delegatedBotId: other,
              delegatedBotName: bots.find((bot) => bot.id === other)?.name ?? other,
              phrase: again.history?.find((item) => item.sender === "bot")?.text ?? "Sent",
            });
        };
        if (botsUnavailable) unsent.push(...again.messages);
        else await Promise.allSettled(again.messages.map(sendAgain));
        const history = again.history ? historyWithTasks(again.history, taskIds) : undefined;
        if (unsent.length > 0) {
          setAwaitingSince(null);
          setOptimisticUser(null);
          setDirectReply(null);
          setStatusError(BOTS_UNAVAILABLE_LINE);
          wordsBack(history);
        } else {
          patchReply({ streaming: false, status: undefined });
          if (history && activeBotId) {
            recordToBot(activeBotId, history);
            appendSessionTurns(
              memoryKey,
              history.map((item) => ({
                role: item.sender === "user" ? ("user" as const) : ("assistant" as const),
                text: item.sender === "user" ? typed : item.text,
              })),
            );
          }
        }
        setCapturedScreen(null);
        setSending(false);
        return unsent.length === 0;
      }
      const stepDoneMs: number[] = [];
      let firstTokenMs: number | null = null;
      /** End of speech (key up / send) → the first real words or action of the brain. */
      let firstRealMs: number | null = null;
      const markReal = () => {
        if (firstRealMs === null) firstRealMs = Date.now() - originAt;
      };
      let brainCalls = 0;
      let planReceivedMs: number | null = null;
      let firstAudioMs: number | null = null;
      onFirstTtsAudioRef.current = () => {
        if (firstAudioMs === null) firstAudioMs = Date.now() - originAt;
      };

      // Words read on the person's computer go only to the bot that keeps them apart, not to the fast brain.
      const personal = repeatsPersonal(typed, streamMessages);
      const looksAtScreen = (text: string) =>
        turnLooksAtScreen({ eyesOpen: input.pointed === true, text });
      const journalBefore = readActionJournal(activeBotId);
      const voice = takeQuickBarVoice();
      /** A message of this turn, whole. `spoken`: the sound of the person's words goes with it. */
      const compose = async (
        botId: string,
        text: string,
        options: {
          readonly activePanel: ReturnType<typeof buildPillActivePanel>;
          readonly mirror?: boolean;
          readonly spoken?: boolean;
          readonly cardId?: string | undefined;
          readonly shownText?: string | undefined;
        },
      ): Promise<QuickMessage> => ({
        botId,
        text: appendVoiceRecordingsToPrompt(text, options.spoken ? await voice() : []),
        sentId: newQuickMark(),
        shownText: options.shownText ?? text,
        mirror: options.mirror !== false,
        ...(options.cardId ? { cardId: options.cardId } : {}),
        ...(options.activePanel ? { activePanel: options.activePanel } : {}),
      });
      const describe = samplesOnly() ? undefined : readLocalApi()?.server.describeScreen;
      const screenSummaryPromise = Promise.all(personal ? [] : [
        readScreenSummary({
          text: typed,
          frontmost: frontmostApp,
          screen,
          describe,
          pointed: input.pointed === true,
          unseen: input.unseen ?? null,
        }),
        readCameraSummary({ text: typed, camera: input.camera ?? null, describe }),
      ]).then((parts) => parts.filter(Boolean).join("\n") || null);
      const panelFor = async (journal: readonly string[]) =>
        buildPillActivePanel({
          frontmost: frontmostApp,
          screenSummary: await screenSummaryPromise,
          sourceTitle: screen?.sourceTitle ?? null,
          journal,
        });

      // Card taps and "Ask the bot" go straight to the bot.
      if (input.cardId || input.forceBotDirect || personal) {
        if (!activeBotId || botsUnavailable) {
          setStatusError(BOTS_UNAVAILABLE_LINE);
          wordsBack();
          setSending(false);
          return false;
        }
        setDirectReply({ ...emptyReply(), prompt: input.shownText ?? typed, streaming: true });
        try {
          await send(
            await compose(activeBotId, typed || "What's on my screen right now?", {
              activePanel: await panelFor(journalBefore),
              cardId: input.cardId,
              shownText: input.shownText,
              spoken: true,
            }),
          );
          return true;
        } catch {
          setAwaitingSince(null);
          setOptimisticUser(null);
          setDirectReply(null);
          setStatusError(BOTS_UNAVAILABLE_LINE);
          wordsBack();
          return false;
        } finally {
          setCapturedScreen(null);
          setSending(false);
        }
      }

      const micMs = takeLastFirstFrameMs();
      setDirectReply({
        ...emptyReply(),
        ...(typed ? { prompt: typed } : {}),
        ...(micMs !== null ? { micMs } : {}),
        streaming: true,
        status: "Thinking…",
      });

      const contextFor = (frontmost: DesktopFrontmostAppInfo | null, journal: readonly string[]) =>
        buildJarvisWorkspaceContext({
          bots: botsUnavailable ? [] : bots,
          activeBot,
          tasksByBotId,
          needsYouItems,
          frontmostApp: frontmost,
          canControlMac: Boolean(summonBridge?.executeComputerAction),
          accessibilityGranted: summonState?.permissions.accessibility === "granted",
          screenGranted: summonState?.permissions.screen === "granted",
          ...(summonState?.permissions.appNameForPermissions
            ? { permissionAppName: summonState.permissions.appNameForPermissions }
            : {}),
          ...(orchestratorState ? { orchestratorState } : {}),
          recentTurns: mergeBotAndSessionTurns(streamMessages, recentTurns, activeBotId).slice(-8),
          actionJournal: journal,
          shortcutHints: shortcutHintsFor(activeBotId),
        });

      const liveVisuals: SummonReplyVisual[] = [];
      const handledVisualIds = new Set<string>();
      let openedWork = false;
      const upsertVisual = (next: SummonReplyVisual) => {
        const idx = liveVisuals.findIndex((v) => v.id === next.id);
        if (idx >= 0) liveVisuals[idx] = next;
        else liveVisuals.push(next);
        patchReply({ visuals: [...liveVisuals] });
      };

      /** open_work / visual act at once, even mid-stream; the rest waits for the router. */
      let appCommandsRun = 0;
      const handleInstantDirective = (directive: JarvisDirective) => {
        markReal();
        if (directive.kind === "app_command") {
          appCommandsRun += 1;
          void runPillCommand(summonBridge, { id: directive.id, args: directive.args }, typed, {
            botId: activeBotId,
            // "Остановись" understood by the brain stops what the exact "стоп" stops, and the
            // bot's running work too.
            stopLocally: () => {
              planAbortRef.current = true;
              setActionStatusLabel(null);
              audioPlayerRef.current?.stop();
              void summonBridge?.stopSpeaking?.();
              void summonBridge?.cancelComputerAction?.();
              if (activeBotId && !botsUnavailable) {
                void cancelRunningBotTasks(getSharedFluidBotsClient(), activeBotId);
              }
            },
            fromBrain: true,
          }).then((run) => {
            patchReply({
              resultLine: run.result.ok
                ? `Done: ${run.result.summary}`
                : `Couldn't ${directive.id.replace(/^[a-z]+\./, "").replace(/_/g, " ")}`,
            });
          });
          return;
        }
        if (directive.kind === "open_work" && !openedWork) {
          openedWork = true;
          const target = resolveDelegatedBot(bots, directive.botId, activeBotId);
          const id = target?.id ?? activeBotId;
          if (id) {
            void summonBridge?.openInMainWindow(id, {
              ...(directive.focus ? { focus: directive.focus } : {}),
              keepOverlayOpen: true,
            });
          }
          return;
        }
        if (directive.kind !== "visual" || handledVisualIds.has(directive.id)) return;
        handledVisualIds.add(directive.id);
        const target = resolveDelegatedBot(bots, directive.botId, activeBotId);
        const botId = target?.id ?? activeBotId;
        if (!botId) return;
        const openWork = directive.openWork === true;
        const show = (v: {
          kind: SummonReplyVisual["kind"];
          title: string;
          imageUrl?: string;
          html?: string;
        }) => {
          upsertVisual({ id: directive.id, botId, ...v });
          void summonBridge?.showVisualInMainWindow?.({
            id: directive.id,
            botId,
            kind: v.kind,
            title: v.title,
            ...(v.imageUrl ? { imageUrl: v.imageUrl } : {}),
            ...(v.html ? { html: v.html } : {}),
            openWork,
            createdAt: new Date().toISOString(),
          });
          // Keep the picture in the bot's chat so it survives a reload.
          void visualToChatBlock({ id: directive.id, ...v }).then((block) => {
            if (!block) return;
            recordToBot(botId, [
              {
                id: `vis-${directive.id}`.replace(/[^\w-]/g, "").slice(0, 80),
                sender: "bot",
                text: v.title,
                surface: "quick",
                blocks: [block],
              },
            ]);
          });
        };
        const inlineHtml = directive.html?.trim();
        if ((directive.visualKind === "html" || directive.visualKind === "diagram") && inlineHtml) {
          show({ kind: directive.visualKind, title: directive.title, html: inlineHtml });
          return;
        }
        upsertVisual({
          id: directive.id,
          botId,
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
          .then((g) =>
            show({
              kind: g.kind,
              title: g.title,
              ...(g.imageUrl ? { imageUrl: g.imageUrl } : {}),
              ...(g.html ? { html: g.html } : {}),
            }),
          )
          .catch((error: unknown) =>
            upsertVisual({
              id: directive.id,
              botId,
              kind: directive.visualKind,
              title: directive.title,
              error: error instanceof Error ? error.message : String(error),
            }),
          );
      };

      try {
        // 1) Instant fork + one phrase.
        let phrase = "";
        // The phrase is said to the person: a router that explains its routing is cut to the default.
        const routing = !botsUnavailable && Boolean(activeBotId);
        // Stage 2: one live brain answers and acts itself; the router + planner + bot chain is gone.
        let live = isSummonLiveBrainOn();
        const instantPhrase = (raw: string, said: string) => {
          const clean = raw.trim();
          // Without bots, or with the live brain, the quick bar's text is the reply: never cut.
          if (live || !routing || clean.length <= INSTANT_PHRASE_MAX_CHARS) return clean;
          const name = activeBot?.name ?? "the bot";
          return detectPillLang(said || clean) === "ru" ? `Спрошу у ${name}…` : `Asking ${name}…`;
        };
        const liveCards: JarvisRichCard[] = [];
        // The window snapshot goes to the model only without bots (as before) or, for the live
        // brain, when the turn is about the screen: mail or a bank may be on it.
        const sendScreen = (useLive: boolean) =>
          Boolean(screen) &&
          (botsUnavailable || !activeBotId || (useLive && looksAtScreen(typed)));
        const ask = (useLive: boolean) => {
          brainCalls += 1;
          if (!useLive) {
            phrase = "";
            liveCards.length = 0;
          }
          return streamJarvisRequest(
            {
              mode: useLive ? "live" : routing ? "route" : "answer",
              ...(typed ? { text: typed } : {}),
              ...(input.audioBase64 ? { audioBase64: input.audioBase64 } : {}),
              ...(input.audioMimeType ? { audioMimeType: input.audioMimeType } : {}),
              ...(input.language ? { language: input.language } : {}),
              ...(sendScreen(useLive) && screen
                ? {
                    imageBase64: screen.imageBase64,
                    imageMimeType: screen.mimeType,
                    sourceTitle: screen.sourceTitle,
                  }
                : {}),
              context: contextFor(frontmostApp, journalBefore),
            },
            {
              onMeta: () => {
                if (firstTokenMs === null) firstTokenMs = Date.now() - originAt;
              },
              onTranscript: (spoken) => {
                setDraft("");
                patchReply({ transcript: spoken });
              },
              onDelta: (delta) => {
                if (delta.trim()) markReal();
                phrase += delta;
                patchReply({ phrase: instantPhrase(phrase, typed), status: undefined });
              },
              onDirective: handleInstantDirective,
              // A choice the brain asks for (form_ask): shown in the bar at once.
              onCard: (card) => {
                markReal();
                liveCards.push(card);
                patchReply({ cards: [...liveCards] });
              },
            },
          );
        };
        // The live model refused (400/404, limit, timeout): the same words go the old way, silently.
        const asked = await askWithLiveFallback(
          live,
          ask,
          (error) => error instanceof JarvisStreamError && error.code === "stt_failed",
        );
        const routed = asked.result;
        live = asked.live;
        phrase = routed.text;
        const words = [typed, routed.transcript].filter(Boolean).join(" ").trim();
        phrase = instantPhrase(phrase, words);
        patchReply({ phrase, model: routed.model, ttftMs: routed.ttftMs, sttMs: routed.sttMs });

        // No bot reachable: the fast model's own answer is the reply (the live brain goes on: it may act).
        if (!live && (botsUnavailable || !activeBotId)) {
          patchReply({ text: phrase, phrase: undefined, status: undefined, streaming: false });
          appendSessionTurns(memoryKey, [
            ...(words ? [{ role: "user" as const, text: words }] : []),
            ...(phrase ? [{ role: "assistant" as const, text: phrase }] : []),
          ]);
          return true;
        }

        const directives = routed.directives;
        const steps: JarvisPlannedStep[] = [];
        let lookAgain = false;
        let converse = false;
        const delegates: Array<Extract<JarvisDirective, { kind: "delegate" }>> = [];
        for (const d of directives) {
          if (d.kind === "converse" || d.kind === "answer") converse = true;
          else if (d.kind === "action")
            steps.push({ action: d.action, ...(d.expect ? { expect: d.expect } : {}) });
          else if (d.kind === "plan") {
            steps.push(...d.steps);
            if (d.done === false) lookAgain = true;
          } else if (d.kind === "look_again") lookAgain = true;
          else if (d.kind === "delegate") delegates.push(d);
        }
        const doesSomething =
          steps.length > 0 ||
          lookAgain ||
          delegates.length > 0 ||
          handledVisualIds.size > 0 ||
          appCommandsRun > 0 ||
          openedWork;
        // The router said nothing actionable: that is conversation. The live brain already answered.
        if (!doesSomething && !live) converse = true;
        if (live) converse = false;
        if (steps.length > 0 || lookAgain) planReceivedMs = Date.now() - originAt;

        const jobs: Promise<unknown>[] = [];
        /** Tasks this turn started: its words in the history carry them, so nobody starts them again. */
        const startedTaskIds: string[] = [];
        const saidItem = async (): Promise<RecordBotMessageItem> => ({
          id: `${commandId}-u`,
          sender: "user",
          text: appendVoiceRecordingsToPrompt(words, await voice()),
          surface: "quick",
          ...(startedTaskIds.length > 0 ? { task_ids: [...new Set(startedTaskIds)] } : {}),
        });

        /** What was said both ways, for the bot's history. */
        const exchange = async (): Promise<readonly RecordBotMessageItem[]> => [
          await saidItem(),
          ...(phrase
            ? [
                {
                  id: `${commandId}-b`,
                  sender: "bot" as const,
                  text: phrase.slice(0, 4_000),
                  surface: "quick" as const,
                },
              ]
            : []),
        ];

        /** Gives a task to a bot; one that doesn't go out is not "passed", and the words are back. */
        const handOver = async (botId: string, task: string, mirror: boolean) => {
          const message = await compose(botId, task, {
            activePanel: await panelFor(journalBefore),
            mirror,
          });
          try {
            startedTaskIds.push(...(await send(message)).taskIds);
          } catch {
            patchReply({ delegatedBotId: undefined, delegatedBotName: undefined });
            setStatusError(BOTS_UNAVAILABLE_LINE);
            wordsBack();
          }
        };

        // 2) Microthreads / other bots.
        for (const d of delegates) {
          const target = resolveDelegatedBot(bots, d.botId, activeBotId);
          if (!target) continue;
          if (target.id === activeBotId && converse) continue; // the conversation already carries it
          patchReply({ delegatedBotId: target.id, delegatedBotName: target.name });
          const bridge = getJarvisOrchestratorBridge();
          jobs.push(
            (async () => {
              const intercepted = bridge?.handleDirective
                ? await bridge
                    .handleDirective(d, contextFor(frontmostApp, journalBefore))
                    .catch(() => false)
                : false;
              if (intercepted) return;
              // "Make a page from this mock-up": the one who does it needs to see it too.
              await handOver(target.id, d.task || words, target.id === activeBotId);
            })().catch(() => setStatusError(BOTS_UNAVAILABLE_LINE)),
          );
        }

        // 3) The real bot answers (same history as Work and Telegram).
        let botReply = "";
        if (converse && words && activeBotId) {
          jobs.push(
            (async () => {
              // The bot answers while the pill acts: tell it the step is already in hand,
              // so it neither refuses ("no mail connector") nor repeats it.
              const plannedLines = steps.map(
                (s) =>
                  `… the quick bar is doing this on the Mac right now (don't refuse or repeat it): ${describeComputerAction(s.action)}`,
              );
              const sent = await send(
                await compose(activeBotId, words, {
                  activePanel: await panelFor([...journalBefore, ...plannedLines]),
                  spoken: true,
                }),
              );
              botReply = sent.text;
            })().catch(() => {
              setAwaitingSince(null);
              setOptimisticUser(null);
              setStatusError(BOTS_UNAVAILABLE_LINE);
              wordsBack();
            }),
          );
        }

        // 4) Hands on the Mac.
        let loop: PillLoopResult | null = null;
        /** Tasks the hands gave to other bots on their way. */
        const handedOver: Promise<unknown>[] = [];
        if (
          (steps.length > 0 || lookAgain) &&
          summonBridge?.executeComputerAction &&
          summonBridge.getFrontmostApp
        ) {
          const bridge = summonBridge;
          jobs.push(
            runPillActionLoop(
              { goal: words, initialSteps: steps, planFirst: lookAgain || steps.length === 0 },
              {
                observe: async () => {
                  const info = await bridge.getFrontmostApp!().catch(() => null);
                  if (info) setFrontmostApp(info);
                  return info;
                },
                execute: async (action: DesktopComputerAction, options) => {
                  setRunningAction(true);
                  try {
                    return await bridge.executeComputerAction!(action, options);
                  } finally {
                    setRunningAction(false);
                  }
                },
                confirm: (action) =>
                  new Promise<boolean>((resolve) => {
                    setActionStatusLabel(null);
                    setPendingAction({ action, remainingSteps: [], note: phrase, resolve });
                  }),
                plan: async ({ goal, round, executed, elapsedMs }) => {
                  setActionStatusLabel("Looking at the screen…");
                  const frontmost = await bridge.getFrontmostApp!().catch(() => null);
                  if (frontmost) setFrontmostApp(frontmost);
                  let shot: ScreenCaptureSuccess | null = null;
                  if (
                    (!frontmost?.axTree ||
                      frontmost.axTree.length === 0 ||
                      looksAtScreen(words)) &&
                    summonState?.permissions.screen === "granted"
                  ) {
                    const r = await bridge.captureScreen("window").catch(() => null);
                    if (r?.ok) shot = r;
                  }
                  brainCalls += 1;
                  const res = await streamJarvisRequest({
                    mode: "plan",
                    // One brain: the live model also looks at the screen between steps.
                    ...(live ? { model: routed.model } : {}),
                    context: contextFor(frontmost, readActionJournal(activeBotId)),
                    continuation: { goal, round, executedSteps: executed, elapsedMs },
                    ...(shot
                      ? {
                          imageBase64: shot.imageBase64,
                          imageMimeType: shot.mimeType,
                          sourceTitle: shot.sourceTitle,
                        }
                      : {}),
                  });
                  return plannerReplyFromDirectives(res.directives, res.text);
                },
                onSteps: (views) => {
                  patchReply({ steps: views });
                  const running = views.find((v) => v.state === "running");
                  setActionStatusLabel(running ? `${running.label}…` : null);
                },
                onOtherDirective: (d) => {
                  if (d.kind === "delegate") {
                    const target = resolveDelegatedBot(bots, d.botId, activeBotId);
                    if (target) {
                      handedOver.push(
                        handOver(target.id, d.task, false).catch(() =>
                          setStatusError(BOTS_UNAVAILABLE_LINE),
                        ),
                      );
                    }
                  } else {
                    handleInstantDirective(d);
                  }
                },
                onStepDone: () => stepDoneMs.push(Date.now() - originAt),
                isAborted: () => planAbortRef.current === true,
              },
            ).then((r) => {
              loop = r;
            }),
          );
        }

        await Promise.all(jobs);
        await Promise.all(handedOver);
        setActionStatusLabel(null);
        setCapturedScreen(null);

        const finished = loop as PillLoopResult | null;
        if (finished) {
          patchReply({ resultLine: finished.finalLine, steps: finished.steps });
          appendActionJournal(activeBotId, [
            `Asked: ${words.slice(0, 120)}`,
            ...finished.journal,
            `Result: ${finished.finalLine}`,
          ]);
          if (finished.permission) {
            setPermissionBanner({ kind: finished.permission, message: finished.finalLine });
          }
          // The bot's history gets one honest line (and the words, when it did not hear them
          // already); the step details stay in the action journal the bot sees next turn.
          if (activeBotId)
            recordToBot(activeBotId, [
              ...(converse ? [] : [await saidItem()]),
              {
                id: `${commandId}-b`,
                sender: "bot",
                text: finished.finalLine.slice(0, 4_000),
                surface: "quick",
              },
            ]);
          if (!converse) {
            const speech = startSpeech();
            speech?.push(finished.finalLine);
            speech?.finish();
          }
        } else if (
          live &&
          !phrase.trim() &&
          liveCards.length === 0 &&
          routed.directives.length === 0 &&
          appCommandsRun === 0
        ) {
          // Nothing said, nothing done: never an empty bar.
          patchReply({ text: EMPTY_BRAIN_REPLY, phrase: undefined });
        } else if (unsent.length > 0 && !converse) {
          // "Passed on" is written to the bot's history once it is true.
          wordsBack(await exchange());
          if (live && phrase) patchReply({ text: phrase, phrase: undefined });
        } else if (live && phrase) {
          // The live brain's answer stays in the bar, goes to the bot's history, is heard if voice replies are on.
          patchReply({ text: phrase, phrase: undefined });
          if (activeBotId) recordToBot(activeBotId, await exchange());
          const speech = startSpeech();
          speech?.push(phrase);
          speech?.finish();
        } else if (
          activeBotId &&
          !converse &&
          (handledVisualIds.size > 0 || openedWork || delegates.length > 0)
        ) {
          // Pictures / Uno Work / microthreads only: keep the exchange in the bot's history.
          recordToBot(activeBotId, await exchange());
        }

        const answer = botReply || finished?.finalLine || phrase;
        const nothingDone =
          !finished &&
          !botReply &&
          !live &&
          !openedWork &&
          handledVisualIds.size === 0 &&
          appCommandsRun === 0;
        // Only the words are back: no "Asking the bot…" over them.
        if (unsent.length > 0 && nothingDone) setDirectReply(null);
        else patchReply({ streaming: false, status: undefined, totalMs: Date.now() - originAt });
        // Words that wait in the box again were not said yet.
        if (unsent.length === 0)
          appendSessionTurns(memoryKey, [
            ...(words ? [{ role: "user" as const, text: words }] : []),
            ...(answer ? [{ role: "assistant" as const, text: answer }] : []),
          ]);

        const telemetry: DesktopJarvisTelemetryEntry = {
          commandId,
          inputKind:
            hasAudio && screen ? "voice+screen" : hasAudio ? "voice" : screen ? "screen" : "text",
          directiveKind: finished
            ? "plan"
            : converse
              ? "answer"
              : delegates.length > 0
                ? "delegate"
                : "visual",
          model: routed.model,
          keydownMs: keydownAt !== null ? keydownAt - originAt : null,
          keyupMs: keyupAt !== null ? keyupAt - originAt : null,
          sttMs: routed.sttMs,
          firstTokenMs,
          firstAudioMs,
          voice: { brain: routed.model, brainCalls, endToFirstRealMs: firstRealMs, live },
          planReceivedMs,
          ...(stepDoneMs.length > 0 ? { stepDoneMs } : {}),
          ...(finished && finished.rounds > 0 ? { loopRounds: finished.rounds } : {}),
          totalMs: Date.now() - originAt,
          createdAt: new Date().toISOString(),
        };
        void summonBridge?.logTelemetry?.(telemetry);
        return unsent.length === 0;
      } catch (error) {
        setActionStatusLabel(null);
        if (error instanceof JarvisStreamError && error.code === "stt_failed") {
          setDirectReply(null);
          setStatusError("Couldn't hear that — try again.");
          return false;
        }
        // The router is down: talk to the bot directly rather than fail.
        if (activeBotId && !botsUnavailable && typed) {
          try {
            await send(
              await compose(activeBotId, typed, {
                activePanel: await panelFor(journalBefore),
                spoken: true,
              }),
            );
            patchReply({ streaming: false, phrase: undefined });
            return true;
          } catch {
            // fall through
          }
        }
        setDirectReply(null);
        setAwaitingSince(null);
        setOptimisticUser(null);
        setStatusError(BOTS_UNAVAILABLE_LINE);
        wordsBack();
        return false;
      } finally {
        setSending(false);
        setReadingScreen(false);
        setRunningAction(false);
      }
    },
    [
      activeBot,
      activeBotId,
      appendSessionTurns,
      bots,
      botsUnavailable,
      dispatchToFluidBot,
      frontmostApp,
      lastKeydownAtRef,
      lastKeyupAtRef,
      memoryKey,
      needsYouItems,
      onFirstTtsAudioRef,
      orchestratorState,
      patchReply,
      audioPlayerRef,
      planAbortRef,
      recentTurns,
      recordToBot,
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
      setPermissionBanner,
      setRunningAction,
      setSending,
      setStatusError,
      shortcutHintsFor,
      startSpeech,
      streamMessages,
      summonBridge,
      summonState?.permissions.accessibility,
      summonState?.permissions.appNameForPermissions,
      summonState?.permissions.screen,
      tasksByBotId,
    ],
  );

  return { runJarvisTurn };
}
