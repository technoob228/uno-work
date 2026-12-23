/**
 * AssistantPush — the daemon side of "your thread is done" (decisions in
 * `manager/assistantPush.ts`).
 *
 * - Listens to the orchestration events: a turn the assistant asked for
 *   starts a watch; any event of a watched chat marks it for a look.
 * - A tick looks at marked chats (and every watched chat now and then, which
 *   also covers a missed event and a daemon restart) with the same probe as
 *   `wait_for_thread` (`threadSettlement.ts`), and turns outcomes into
 *   notices.
 * - Notices go out per conversation, coalesced: into a Telegram / Slack chat
 *   the request came from as a system turn of that chat's reply path (queued
 *   behind its turns, answered there), else straight into the conversation
 *   once it is idle (the desktop).
 *
 * - Ordinary chats hear the outcome of chats they started the same way
 *   (`manager/chatPush.ts`).
 * - Chats on other computers are read by a loop of their own, each computer
 *   apart and outside the state lock: one that doesn't answer holds nobody.
 *
 * State (watches, outbox, dedupe keys) is persisted in the daemon's state dir
 * (`assistants/push-state.json`), so a restart loses nothing.
 *
 * @module manager/Layers/AssistantPush
 */
import {
  ASSISTANT_PROJECT_ID,
  CommandId,
  MessageId,
  ProjectId,
  ThreadId,
  TurnId,
  assistantTokenLabel,
  type OrchestrationEvent,
  type OrchestrationThreadShell,
} from "@t3tools/contracts";
import {
  formatHandedBrief,
  formatHandedNote,
  formatHandedReply,
  type HandedNoteKind,
} from "@t3tools/shared/handedChat";
import { Clock, Duration, Effect, Layer, Option, Ref, Semaphore, Stream } from "effect";
import * as crypto from "node:crypto";
import * as os from "node:os";

import { readReports, reportOfThread } from "../../sites/reports.ts";
import { carryLetters, OutsideThreads } from "../../automations/outsideThreads.ts";

import { ServerConfig } from "../../config.ts";
import { ServerEnvironment } from "../../environment/Services/ServerEnvironment.ts";
import { systemCommandOrigin } from "../../orchestration/commandOrigin.ts";
import {
  HANDED_READY_UNCLAIMED_MS,
  handedReadyUnclaimedReason,
} from "../../orchestration/threadHandler.ts";
import { OrchestrationEngineService } from "../../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../../orchestration/Services/ProjectionSnapshotQuery.ts";
import { ManagerConnectorPendingReplyRepositoryLive } from "../../persistence/Layers/ManagerConnectorPendingReplies.ts";
import { ProjectionTurnRepositoryLive } from "../../persistence/Layers/ProjectionTurns.ts";
import { ManagerCapabilityTokenRepository } from "../../persistence/Services/ManagerCapabilityTokens.ts";
import { ManagerConnectorPendingReplyRepository } from "../../persistence/Services/ManagerConnectorPendingReplies.ts";
import { ProjectionTurnRepository } from "../../persistence/Services/ProjectionTurns.ts";
import { remoteComputersOption } from "../../remoteComputers/RemoteComputers.ts";
import { readHandedIn } from "../../remoteComputers/handedRemote.ts";
import {
  BOT_PULL_EVERY_MS,
  BOT_PULL_PAUSED_EVERY_MS,
  buildBotThreadEvent,
  daemonComputerId,
  extractPendingApprovalRequest,
  extractPendingUserInputRequest,
  makeBotHandedHost,
  pullBotHandedReplies,
  sendBotThreadEvent,
  type BotHandedFetchLike,
} from "../../remoteComputers/botHandedHttp.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { parseSettingsBoxId } from "../../unoBoxIdentity.ts";
import { accountWideKeyFor } from "../../workspaceRegistry/unoComputer.ts";
import { makeHandedRemotePush, type HandedRemotePush } from "../handedRemotePush.ts";
import { makePlanResumeRepository } from "../../planResume/planResumeRepository.ts";
import {
  assistantPushEnabled,
  batchTurnId,
  decideTurnStart,
  dropLetter,
  dropWatch,
  dueBatches,
  EMPTY_PUSH_STATE,
  formatPushFallback,
  formatPushNotice,
  guessConversation,
  handedWatchOf,
  isAssistantConversationThread,
  markBatchSent,
  markSending,
  markUnclaimedShown,
  noticeFromProbe,
  pruneWatches,
  queueLetter,
  PUSH_CALLER_ROUTE_TTL_MS,
  rememberSent,
  renewHanded,
  unclaimedHandedNotices,
  upsertWatch,
  watchHanded,
  type HandlerComputer,
  type PushBatch,
  type PushLetter,
  type PushNotice,
  type PushState,
  type PushThreadShell,
  type PushVia,
  type PushWatch,
} from "../assistantPush.ts";
import {
  awaitsChats,
  forgetStarter,
  noteWroteToStarter,
  reportedItself,
  settleChatWatch,
} from "../chatPush.ts";
import { countSelfTurn, makeChatHold, noteHoldEvent, noteStarterAsk } from "../chatHold.ts";
import { makeBotChatsLook } from "../botChatsLook.ts";
import { makeChatReads } from "../chatReads.ts";
import { makeIsStarter } from "../chatStarter.ts";
import { pushStateFile, readPushState, writePushState } from "../pushStateFile.ts";
import { makeRemoteWatches, makeTroubleHold } from "../remoteWatches.ts";
import { isThreadBusyForNewTurn, SYSTEM_TURN_ORIGIN_COMPONENT } from "../connectorReplies.ts";
import { detectReplyLanguage } from "../connectorReplyText.ts";
import {
  decideLaunchTruth,
  LAUNCH_CHECK_ORIGIN_COMPONENT,
  launchCheckPromptText,
  notLaunchedText,
} from "../launchTruth.ts";
import { makeThreadSettlementProbe } from "../threadSettlement.ts";
import { eventTouchesThreads } from "../threadWait.ts";
import { AssistantPushService, type AssistantPushServiceShape } from "../Services/AssistantPush.ts";
import { ManagerSlackService } from "./SlackConnector.ts";
import { ManagerTelegramService } from "./TelegramConnector.ts";

/** How often the loop looks at marked chats and the outbox. */
const TICK = Duration.seconds(1);
/** Every watched chat is looked at this often even without an event. */
const PROBE_EVERY_MS = 10_000;
/** ...and one whose turn is over this often: a probe reads the whole chat, an event marks it anyway. */
const PROBE_SETTLED_EVERY_MS = 5 * 60_000;
/** A reported chat stays "reported by its assistant" this long (late per-chat notices). */
const REPORTED_HOLD_MS = 10 * 60_000;
/** Uno's final text must sit still this long before the launch check reads it. */
const LAUNCH_SETTLE_MS = 3_000;
/** A Uno turn the launch check still has no answer for after this long is let go. */
const LAUNCH_WATCH_MS = 3 * 60_000;
/** Bounded retries for Bot 2.0 thread-events on transient network/console failures. */
const BOT_EVENT_MAX_RETRIES = 5;
const BOT_EVENT_RETRY_BASE_MS = 2_000;
const BOT_EVENT_RETRY_MAX_MS = 60_000;
const BOT_EVENT_ATTEMPTS_CAP = 512;
const BOT_LIFECYCLE_MAX_ATTEMPTS = 3;

/**
 * A Uno turn in the app (not a Telegram / Slack message: their reply path
 * checks those itself) whose answer the launch check reads (launchTruth.ts).
 */
interface LaunchWatch {
  readonly messageId: string;
  /** The person's message the chain started from (its text, once read). */
  readonly original: string | null;
  readonly checksMade: number;
  readonly sinceMs: number;
}

const toPushShell = (shell: OrchestrationThreadShell): PushThreadShell => ({
  id: shell.id,
  projectId: shell.projectId,
  assistantRole: shell.assistantRole ?? null,
  spawnedByThreadId: shell.spawnedByThreadId ?? null,
  archivedAt: shell.archivedAt,
  updatedAt: shell.updatedAt,
  session: shell.session == null ? null : { status: shell.session.status },
});

export interface AssistantPushOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly tick?: Duration.Input;
  readonly botEventFetch?: BotHandedFetchLike | undefined;
  readonly botEventBaseUrl?: string | undefined;
  readonly botEventRetryBaseMs?: number | undefined;
  readonly botPullPausedEveryMs?: number | undefined;
}

export const makeAssistantPush = (options?: AssistantPushOptions) =>
  Effect.gen(function* () {
    const enabled = assistantPushEnabled(options?.env);
    const engine = yield* OrchestrationEngineService;
    const projections = yield* ProjectionSnapshotQuery;
    const turnRepository = yield* ProjectionTurnRepository;
    const tokens = yield* ManagerCapabilityTokenRepository;
    const pendingReplies = yield* ManagerConnectorPendingReplyRepository;
    const telegram = yield* ManagerTelegramService;
    const slack = yield* ManagerSlackService;
    const { probe } = yield* makeThreadSettlementProbe;
    // Chats on other computers of the account (assistants D): polled there.
    const remoteComputers = yield* remoteComputersOption;
    const serverConfig = Option.getOrNull(yield* Effect.serviceOption(ServerConfig));
    const serverEnvironment = Option.getOrNull(yield* Effect.serviceOption(ServerEnvironment));
    const serverSettings = Option.getOrNull(yield* Effect.serviceOption(ServerSettingsService));
    const outsideThreads = Option.getOrNull(yield* Effect.serviceOption(OutsideThreads));
    const file = serverConfig === null ? null : pushStateFile(serverConfig.stateDir);
    const botHandedHost = makeBotHandedHost({ engine, projections });
    const lastBotPullAtRef = yield* Ref.make<number>(0);
    const botChats = yield* makeBotChatsLook(
      projections.getShellSnapshot().pipe(
        Effect.map((snapshot) => snapshot.threads),
        Effect.orElseSucceed(() => []),
      ),
    );
    const botEventsInFlightRef = yield* Ref.make<ReadonlySet<string>>(new Set());
    const botEventAttemptsRef = yield* Ref.make<
      ReadonlyMap<string, { readonly attempts: number; readonly nextRetryAtMs: number }>
    >(new Map());
    const botRetryDueByThreadRef = yield* Ref.make<ReadonlyMap<string, number>>(new Map());
    const botEventRetryBaseMs = Math.max(
      1,
      options?.botEventRetryBaseMs ?? BOT_EVENT_RETRY_BASE_MS,
    );
    const botPullPausedEveryMs = Math.max(
      BOT_PULL_EVERY_MS,
      options?.botPullPausedEveryMs ?? BOT_PULL_PAUSED_EVERY_MS,
    );

    const readBotConsoleIdentity = Effect.gen(function* () {
      const environmentId =
        serverEnvironment === null
          ? null
          : yield* serverEnvironment.getEnvironmentId.pipe(Effect.orElseSucceed(() => null));
      if (serverSettings === null) {
        return {
          token: "",
          boxId: null as number | null,
          computerId: daemonComputerId(null, options?.env, environmentId),
        };
      }
      const current = yield* serverSettings.getSettings.pipe(Effect.orElseSucceed(() => null));
      const credential = accountWideKeyFor({
        accountKey: current?.uno.apiKey ?? "",
        boxToken: current?.uno.boxToken ?? "",
      });
      const boxId = parseSettingsBoxId(current?.uno.boxId);
      return {
        token: credential.key,
        boxId,
        computerId: daemonComputerId(boxId, options?.env, environmentId),
      };
    });

    const projectNameOf = (projectId: ProjectId | null | undefined) =>
      projectId == null
        ? Effect.succeed(null as string | null)
        : projections.getProjectShellById(projectId).pipe(
            Effect.map((value) => (Option.isSome(value) ? value.value.title : null)),
            Effect.orElseSucceed(() => null),
          );

    const emitBotEventNonBlocking = (event: ReturnType<typeof buildBotThreadEvent>) =>
      Effect.forkScoped(
        Effect.gen(function* () {
          for (let attempt = 1; attempt <= BOT_LIFECYCLE_MAX_ATTEMPTS; attempt += 1) {
            const { token } = yield* readBotConsoleIdentity;
            const ok =
              token.length === 0
                ? false
                : yield* sendBotThreadEvent({
                    event,
                    token,
                    ...(options?.botEventBaseUrl !== undefined
                      ? { baseUrl: options.botEventBaseUrl }
                      : {}),
                    ...(options?.botEventFetch !== undefined
                      ? { fetchImpl: options.botEventFetch }
                      : {}),
                  });
            if (ok || attempt >= BOT_LIFECYCLE_MAX_ATTEMPTS) return;
            const delayMs = Math.min(
              BOT_EVENT_RETRY_MAX_MS,
              botEventRetryBaseMs * 2 ** (attempt - 1),
            );
            yield* Effect.sleep(Duration.millis(delayMs));
          }
        }),
      );

    const initial =
      file === null ? EMPTY_PUSH_STATE : yield* Effect.promise(() => readPushState(file));
    const stateRef = yield* Ref.make<PushState>(initial);
    const dirtyRef = yield* Ref.make<ReadonlySet<string>>(new Set());
    const probedAtRef = yield* Ref.make<ReadonlyMap<string, number>>(new Map());
    /** Watched chats whose turn was over at the last probe, with nothing new to tell. */
    const settledRef = yield* Ref.make<ReadonlySet<string>>(new Set());
    const reportedRef = yield* Ref.make<ReadonlyMap<string, number>>(new Map());
    const routesRef = yield* Ref.make<
      ReadonlyMap<
        string,
        { readonly assistant: string; readonly conversation: string; readonly atMs: number }
      >
    >(new Map());
    const tokenAssistantRef = yield* Ref.make<ReadonlyMap<string, string | null>>(new Map());
    const launchWatchesRef = yield* Ref.make<ReadonlyMap<string, LaunchWatch>>(new Map());
    // The event handler and the tick both change the state: one at a time.
    const lock = yield* Semaphore.make(1);
    const exclusive = lock.withPermits(1);

    const persist = (state: PushState) =>
      file === null
        ? Effect.void
        : Effect.tryPromise(() => writePushState(file, state)).pipe(
            Effect.catch((cause) =>
              Effect.logWarning("assistant push: state not saved").pipe(
                Effect.annotateLogs({ cause: String(cause) }),
              ),
            ),
          );

    const commit = (next: PushState) =>
      Effect.gen(function* () {
        yield* Ref.set(stateRef, next);
        yield* persist(next);
      });

    /** The assistant a manager token belongs to (`assistant:<projectId>`), cached. */
    const assistantOfToken = (tokenId: string) =>
      Effect.gen(function* () {
        const cached = (yield* Ref.get(tokenAssistantRef)).get(tokenId);
        if (cached !== undefined) return cached;
        const prefix = assistantTokenLabel("");
        const label = yield* tokens.list().pipe(
          Effect.map((all) => all.find((token) => token.tokenId === tokenId)?.label ?? ""),
          Effect.orElseSucceed(() => ""),
        );
        const assistant = label.startsWith(prefix) ? label.slice(prefix.length) : null;
        yield* Ref.update(tokenAssistantRef, (map) => new Map(map).set(tokenId, assistant));
        return assistant;
      });

    const shellOf = (threadId: string) =>
      projections.getThreadShellById(ThreadId.make(threadId)).pipe(
        Effect.map(Option.getOrNull),
        Effect.orElseSucceed(() => null),
      );

    /** The chat the request came from: a reply of that conversation still in flight. */
    const viaOf = (conversationThreadId: string) =>
      pendingReplies
        .listByThread({ threadId: ThreadId.make(conversationThreadId), limit: 10 })
        .pipe(
          Effect.map((rows): PushVia | null => {
            const waiting = rows.findLast((row) => row.status === "waiting");
            return waiting === undefined
              ? null
              : {
                  kind: waiting.kind,
                  connectorProjectId: waiting.connectorProjectId,
                  replyKey: waiting.replyKey,
                };
          }),
          Effect.orElseSucceed(() => null),
        );

    const chatHold = yield* makeChatHold({
      getState: Ref.get(stateRef),
      commit,
      engine,
      shellOf,
      turnsOf: (threadId) =>
        turnRepository.listByThreadId({ threadId }).pipe(Effect.orElseSucceed(() => [])),
      planResumes: yield* makePlanResumeRepository,
    });

    // ── watches ──

    const isStarter = makeIsStarter({
      assistantOfToken,
      stateDir: serverConfig?.stateDir ?? null,
    });

    const onTurnStart = (
      event: Extract<OrchestrationEvent, { type: "thread.turn-start-requested" }>,
    ) =>
      Effect.gen(function* () {
        const threadId = event.payload.threadId;
        const target = yield* shellOf(threadId);
        if (event.metadata.origin?.kind === "agent") {
          const state = yield* Ref.get(stateRef);
          const next = noteWroteToStarter(state, {
            from: event.metadata.origin.threadId,
            to: threadId,
            at: event.payload.createdAt,
          });
          if (next !== state) yield* commit(next);
        }
        if (yield* isStarter(target, event.metadata.origin)) {
          yield* commit(
            noteStarterAsk(yield* Ref.get(stateRef), threadId, event.payload.createdAt),
          );
        }
        // A chat handed to someone (T63) or a Bot 2.0 handler: every turn there is theirs to hear.
        if (target !== null && (target.handler ?? null) !== null) {
          const state = yield* Ref.get(stateRef);
          const handler = target.handler!;
          if (handler.kind === "bot" && handler.pausedByHuman === true) {
            const dropped = dropWatch(state, threadId);
            if (dropped !== state) yield* commit(dropped);
            return;
          }
          const next =
            handedWatchOf(state, threadId)?.conversationThreadId === handler.threadId
              ? renewHanded(state, threadId, event.payload.createdAt)
              : yield* handedWatchFor(
                  state,
                  threadId,
                  handler.threadId,
                  event.payload.createdAt,
                  handler.kind === "bot" ? null : handler.computer,
                );
          if (next !== state) yield* commit(next);
          return;
        }
        const origin = event.metadata.origin;
        const tokenAssistant =
          origin?.kind === "manager" ? yield* assistantOfToken(origin.tokenId) : null;
        const sender = origin?.kind === "agent" ? yield* shellOf(origin.threadId) : null;
        const decision = decideTurnStart({
          target: target === null ? null : toPushShell(target),
          origin,
          assistantOfToken: () => tokenAssistant,
          threadById: (id) => (sender !== null && sender.id === id ? toPushShell(sender) : null),
        });
        if (decision.kind === "ignore") return;
        if (decision.kind === "drop") {
          const state = yield* Ref.get(stateRef);
          const watch = state.watches.find((entry) => entry.threadId === threadId);
          // An ordinary chat is still owed the outcome of what it asked for.
          if (watch?.chat === true && watch.toldAt === undefined) return;
          const next = dropWatch(state, threadId);
          if (next !== state) yield* commit(next);
          return;
        }
        if (decision.kind === "watch-chat") {
          const state = yield* Ref.get(stateRef);
          const watch = state.watches.find((entry) => entry.threadId === threadId);
          // An assistant waits for this chat: its watch stays.
          if (watch !== undefined && watch.chat !== true) return;
          yield* commit(
            upsertWatch(state, {
              threadId,
              assistantProjectId: "",
              conversationThreadId: decision.conversationThreadId,
              via: yield* viaOf(decision.conversationThreadId),
              since: event.payload.createdAt,
              startedAt: event.payload.createdAt,
              chat: true,
            }),
          );
          return;
        }
        const nowMs = yield* Clock.currentTimeMillis;
        let conversation = decision.conversationThreadId;
        if (conversation === null) {
          const route = (yield* Ref.get(routesRef)).get(threadId);
          if (
            route !== undefined &&
            route.assistant === decision.assistantProjectId &&
            nowMs - route.atMs < PUSH_CALLER_ROUTE_TTL_MS
          ) {
            conversation = route.conversation;
          }
        }
        if (conversation === null) {
          const snapshot = yield* projections.getShellSnapshot().pipe(
            Effect.orElseSucceed(() => ({
              threads: [] as ReadonlyArray<OrchestrationThreadShell>,
            })),
          );
          conversation = guessConversation(
            snapshot.threads.map(toPushShell),
            decision.assistantProjectId,
          );
        }
        if (conversation === null) return;
        const via = yield* viaOf(conversation);
        yield* commit(
          upsertWatch(yield* Ref.get(stateRef), {
            threadId,
            assistantProjectId: decision.assistantProjectId,
            conversationThreadId: conversation,
            via,
            since: event.payload.createdAt,
            startedAt: new Date(nowMs).toISOString(),
          }),
        );
        yield* Effect.logInfo("assistant push: watching a handed-off chat").pipe(
          Effect.annotateLogs({
            threadId,
            assistant: decision.assistantProjectId,
            conversation,
            via: via?.kind ?? "desktop",
          }),
        );
      });

    // ── handed chats (T63 "Hand to…") ──

    /** How the account names this computer (the brief to a handler on another one says it). */
    const selfName =
      remoteComputers === null
        ? Effect.succeed("another computer")
        : remoteComputers.self.pipe(Effect.map((self) => self.name));

    /** Watch `threadId` for `handlerThreadId` (its project names the watcher). */
    const handedWatchFor = (
      state: PushState,
      threadId: string,
      handlerThreadId: string,
      at: string,
      computer?: HandlerComputer | null,
    ) =>
      Effect.gen(function* () {
        // On another computer (T63-C): nothing of it is here.
        const handler = computer ? null : yield* shellOf(handlerThreadId);
        return watchHanded(state, {
          threadId,
          handlerThreadId,
          handlerProjectId: handler?.projectId ?? "",
          at,
          computer: computer ?? null,
        });
      });

    const letterFor = (
      state: PushState,
      input: {
        readonly key: string;
        readonly handlerThreadId: string;
        readonly text: string;
        readonly at: string;
        /** A handler on another computer (T63-C): the letter goes there. */
        readonly remote?: PushLetter["remote"];
      },
    ) =>
      queueLetter(state, {
        key: input.key,
        conversationThreadId: input.handlerThreadId,
        text: input.text,
        at: input.at,
        ...(input.remote ? { remote: input.remote } : {}),
      });

    const remoteOf = (
      computer: HandlerComputer | null | undefined,
      chatThreadId: string,
      kind: "brief" | "update" | "off",
    ): PushLetter["remote"] =>
      computer
        ? { computer: { boxId: computer.boxId, name: computer.name }, chatThreadId, kind }
        : undefined;

    const noteFor = (
      kind: HandedNoteKind,
      threadId: string,
      title: string,
      text?: string,
    ): string => formatHandedNote({ kind, threadId, title, text });

    /** The brief: the chat's first request, its latest answer, the person's note. */
    const briefOf = (
      threadId: string,
      title: string,
      note: string | null,
      computer?: string | null,
    ) =>
      Effect.gen(function* () {
        const detail = Option.getOrNull(
          yield* projections
            .getThreadDetailById(ThreadId.make(threadId))
            .pipe(Effect.orElseSucceed(() => Option.none())),
        );
        const messages = detail?.messages ?? [];
        const first = messages.find(
          (message) => message.role === "user" && message.text.trim().length > 0,
        );
        const last = messages.findLast(
          (message) => message.role === "assistant" && message.text.trim().length > 0,
        );
        return formatHandedBrief({
          threadId,
          title,
          about: first?.text ?? "",
          now: last?.text ?? "",
          expected: note,
          computer: computer ?? null,
        });
      });

    const onHandlerChanged = (
      event: Extract<OrchestrationEvent, { type: "thread.handler-changed" }>,
    ) =>
      Effect.gen(function* () {
        const { threadId, handler, previousHandler, reason } = event.payload;
        const shell = yield* shellOf(threadId);
        const title = shell?.title ?? "a chat";
        let state = yield* Ref.get(stateRef);
        const at = event.payload.updatedAt;

        // Bot 2.0 handler lifecycle (Contract B): emit cloud events, never local chat letters.
        if (previousHandler?.kind === "bot" || handler?.kind === "bot") {
          const { boxId, computerId } = yield* readBotConsoleIdentity;
          const projectName = yield* projectNameOf(shell?.projectId);
          if (previousHandler?.kind === "bot" && previousHandler.botId) {
            const sameBot = handler?.kind === "bot" && handler.botId === previousHandler.botId;
            if (sameBot) {
              if (!previousHandler.pausedByHuman && handler.pausedByHuman === true) {
                state = dropWatch(state, threadId);
                yield* commit(state);
                yield* emitBotEventNonBlocking(
                  buildBotThreadEvent({
                    eventType: "human_took_over",
                    botId: previousHandler.botId,
                    threadId,
                    mode: handler.mode ?? previousHandler.mode ?? "takeover",
                    attachedTaskId:
                      handler.attachedTaskId ?? previousHandler.attachedTaskId ?? null,
                    computerId,
                    boxId,
                    title,
                    projectName,
                    summary: "Human wrote in the chat; bot handling paused.",
                    timestamp: at,
                  }),
                );
                return;
              }
              if (previousHandler.pausedByHuman === true && !handler.pausedByHuman) {
                state = yield* handedWatchFor(state, threadId, handler.threadId, at, null);
                yield* commit(state);
                yield* Ref.update(dirtyRef, (set) => new Set(set).add(threadId));
                yield* emitBotEventNonBlocking(
                  buildBotThreadEvent({
                    eventType: "human_resumed",
                    botId: previousHandler.botId,
                    threadId,
                    mode: handler.mode ?? previousHandler.mode ?? "takeover",
                    attachedTaskId:
                      handler.attachedTaskId ?? previousHandler.attachedTaskId ?? null,
                    computerId,
                    boxId,
                    title,
                    projectName,
                    summary: "Human resumed bot handling for the chat.",
                    timestamp: at,
                  }),
                );
                return;
              }
              return;
            }
            // Detached from previous bot (released, taken back, or reassigned).
            state = dropWatch(state, threadId);
            yield* emitBotEventNonBlocking(
              buildBotThreadEvent({
                eventType: "released",
                botId: previousHandler.botId,
                threadId,
                mode: previousHandler.mode ?? "takeover",
                attachedTaskId: previousHandler.attachedTaskId ?? null,
                computerId,
                boxId,
                title,
                projectName,
                summary:
                  reason === "bot-released"
                    ? "Bot released the chat."
                    : "Chat handler was removed or changed.",
                timestamp: at,
              }),
            );
          }
          if (handler?.kind === "bot") {
            if (handler.pausedByHuman !== true) {
              state = yield* handedWatchFor(state, threadId, handler.threadId, at, null);
              yield* Ref.update(dirtyRef, (set) => new Set(set).add(threadId));
            }
            yield* commit(state);
            return;
          }
          if (previousHandler?.kind === "bot" && handler === null) {
            yield* commit(state);
            return;
          }
        }

        // Chats of other computers handled here (T63-C): rules only this
        // computer's ledger knows. Refused: back to the person, no letters.
        if (handler !== null && handedRemote !== null) {
          const snapshot = yield* projections.getShellSnapshot().pipe(
            Effect.orElseSucceed(() => ({
              threads: [] as ReadonlyArray<OrchestrationThreadShell>,
            })),
          );
          const why = yield* handedRemote.refusalFor({
            threads: snapshot.threads,
            threadId,
            handler,
          });
          if (why !== null) {
            yield* handedRemote.refuseHere(threadId, handler.threadId, why);
            return;
          }
        }
        // A handing that was refused (here or there) owes no "taken back".
        const refusedNow =
          handler === null && handedRemote !== null && handedRemote.takeRefused(threadId);
        if (previousHandler !== null && previousHandler.threadId !== handler?.threadId) {
          // The old handler is off it (unless it is gone itself).
          if (reason !== "handler-gone" && !refusedNow) {
            state = letterFor(state, {
              key: `handed:${event.eventId}:off`,
              handlerThreadId: previousHandler.threadId,
              text: noteFor(handler === null ? "taken-back" : "handed-elsewhere", threadId, title),
              at,
              remote: remoteOf(previousHandler.computer, threadId, "off"),
            });
          }
          state = dropWatch(state, threadId);
        }
        if (handler !== null) {
          state = yield* handedWatchFor(state, threadId, handler.threadId, at, handler.computer);
          if (previousHandler?.threadId !== handler.threadId) {
            const here = handler.computer ? yield* selfName : null;
            state = letterFor(state, {
              key: `handed:${event.eventId}:brief`,
              handlerThreadId: handler.threadId,
              text: yield* briefOf(threadId, title, handler.note ?? null, here),
              at,
              remote: remoteOf(handler.computer, threadId, "brief"),
            });
          }
        }
        yield* commit(state);
        yield* Effect.logInfo("hand to: handler changed").pipe(
          Effect.annotateLogs({
            threadId,
            handler: handler?.threadId ?? null,
            previous: previousHandler?.threadId ?? null,
            reason,
          }),
        );
      });

    /** The person wrote in a handed chat: it stays with the handler, who hears it. */
    const onMessageSent = (event: Extract<OrchestrationEvent, { type: "thread.message-sent" }>) =>
      Effect.gen(function* () {
        const payload = event.payload;
        if (payload.role !== "user" || (payload.sentByThreadId ?? null) !== null) return;
        const origin = event.metadata.origin;
        if (origin !== undefined && origin.kind !== "connector") return;
        const watch = handedWatchOf(yield* Ref.get(stateRef), payload.threadId);
        if (watch === null) return;
        const shell = yield* shellOf(payload.threadId);
        if (shell === null || (shell.handler ?? null) === null) return;
        // Bot 2.0 handlers pause via decider (`human-paused` → `human_took_over`).
        if (shell.handler?.kind === "bot") return;
        yield* commit(
          letterFor(yield* Ref.get(stateRef), {
            key: `handed:${payload.messageId}:wrote`,
            handlerThreadId: watch.conversationThreadId,
            text: noteFor("person-wrote", payload.threadId, shell.title, payload.text),
            at: payload.createdAt,
            remote: remoteOf(watch.handlerComputer, payload.threadId, "update"),
          }),
        );
      });

    /** A handler deleted or archived: the chats it handled go back to the person. */
    const releaseHandledBy = (handlerThreadId: string) =>
      Effect.gen(function* () {
        const snapshot = yield* projections.getShellSnapshot().pipe(
          Effect.orElseSucceed(() => ({
            threads: [] as ReadonlyArray<OrchestrationThreadShell>,
          })),
        );
        for (const chat of snapshot.threads) {
          if (chat.handler?.threadId !== handlerThreadId) continue;
          yield* engine
            .dispatch(
              {
                type: "thread.handler.set",
                commandId: CommandId.make(`hand-to:gone:${crypto.randomUUID()}`),
                threadId: chat.id,
                handler: null,
                reason: "handler-gone",
                createdAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
              },
              { origin: systemCommandOrigin("hand-to", "handler deleted or archived") },
            )
            .pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("hand to: could not give a chat back").pipe(
                  Effect.annotateLogs({ threadId: chat.id, cause }),
                ),
              ),
            );
        }
      });

    /**
     * After a restart: every handed chat has its watch, and no watch outlives
     * its handing (events missed while the daemon was down).
     */
    const reconcileHanded = Effect.gen(function* () {
      const snapshot = yield* projections
        .getShellSnapshot()
        .pipe(
          Effect.orElseSucceed(() => ({ threads: [] as ReadonlyArray<OrchestrationThreadShell> })),
        );
      let state = yield* Ref.get(stateRef);
      const handed = new Map(
        snapshot.threads
          .filter(
            (chat) =>
              (chat.handler ?? null) !== null &&
              chat.archivedAt === null &&
              !(chat.handler?.kind === "bot" && chat.handler.pausedByHuman === true),
          )
          .map((chat) => [chat.id as string, chat.handler!] as const),
      );
      for (const watch of state.watches) {
        if (
          watch.handed === true &&
          handed.get(watch.threadId)?.threadId !== watch.conversationThreadId
        ) {
          state = dropWatch(state, watch.threadId);
        }
      }
      const at = new Date(yield* Clock.currentTimeMillis).toISOString();
      for (const [threadId, handler] of handed) {
        if (handedWatchOf(state, threadId)?.conversationThreadId === handler.threadId) continue;
        state = yield* handedWatchFor(state, threadId, handler.threadId, at, handler.computer);
      }
      if (state !== (yield* Ref.get(stateRef))) yield* commit(state);
    }).pipe(
      exclusive,
      Effect.catchCause((cause) =>
        Effect.logWarning("hand to: reconcile failed").pipe(Effect.annotateLogs({ cause })),
      ),
    );

    // ── the Uno chat's launch check (the app) ──

    /** A turn of the Uno chat starts: watch its answer when it runs for the app. */
    const noteUnoTurn = (
      event: Extract<OrchestrationEvent, { type: "thread.turn-start-requested" }>,
    ) =>
      Effect.gen(function* () {
        const threadId = event.payload.threadId;
        const origin = event.metadata.origin;
        const component = origin?.kind === "system" ? origin.component : null;
        const known = (yield* Ref.get(launchWatchesRef)).get(threadId);
        if (known !== undefined && known.messageId === event.payload.messageId) return;
        const forTheApp =
          origin === undefined ||
          component === SYSTEM_TURN_ORIGIN_COMPONENT ||
          component === LAUNCH_CHECK_ORIGIN_COMPONENT;
        const shell = forTheApp ? yield* shellOf(threadId) : null;
        const watched =
          shell !== null &&
          shell.projectId === ASSISTANT_PROJECT_ID &&
          isAssistantConversationThread(toPushShell(shell));
        const nowMs = yield* Clock.currentTimeMillis;
        yield* Ref.update(launchWatchesRef, (map) => {
          const next = new Map(map);
          // Any other turn (Telegram, the person again) ends the old watch.
          if (!watched) next.delete(threadId);
          else
            next.set(threadId, {
              messageId: event.payload.messageId,
              original: null,
              checksMade: 0,
              sinceMs: nowMs,
            });
          return next;
        });
      });

    const forgetLaunchWatch = (threadId: string) =>
      Ref.update(launchWatchesRef, (map) => {
        if (!map.has(threadId)) return map;
        const next = new Map(map);
        next.delete(threadId);
        return next;
      });

    /** Look at one watched Uno turn: still running, fine, or a claim with no launch. */
    const checkUnoTurn = (threadId: string, watch: LaunchWatch, nowMs: number) =>
      Effect.gen(function* () {
        if (nowMs - watch.sinceMs > LAUNCH_WATCH_MS) return yield* forgetLaunchWatch(threadId);
        const id = ThreadId.make(threadId);
        const turns = yield* turnRepository
          .listByThreadId({ threadId: id })
          .pipe(Effect.orElseSucceed(() => []));
        const turn = turns.find(
          (entry) => entry.pendingMessageId === watch.messageId && entry.turnId !== null,
        );
        if (turn === undefined || turn.turnId === null) return;
        if (turn.state === "pending" || turn.state === "running") return;
        if (turn.state !== "completed") return yield* forgetLaunchWatch(threadId);
        // A Telegram / Slack row owns it: their reply path checks it.
        const rows = yield* pendingReplies
          .listByThread({ threadId: id, limit: 20 })
          .pipe(Effect.orElseSucceed(() => []));
        if (rows.some((row) => row.userMessageId === watch.messageId)) {
          return yield* forgetLaunchWatch(threadId);
        }
        const detail = Option.getOrNull(
          yield* projections
            .getThreadDetailById(id)
            .pipe(Effect.orElseSucceed(() => Option.none())),
        );
        if (detail === null) return yield* forgetLaunchWatch(threadId);
        const session = detail.session;
        if (
          session !== null &&
          (session.status === "running" || session.status === "starting") &&
          session.activeTurnId === turn.turnId
        ) {
          return;
        }
        const own = detail.messages.filter(
          (message) =>
            message.role === "assistant" &&
            message.turnId === turn.turnId &&
            message.text.trim().length > 0,
        );
        if (own.some((message) => message.streaming)) return;
        const final = own.at(-1);
        if (final === undefined) {
          if (nowMs - Date.parse(turn.completedAt ?? turn.requestedAt) > 45_000) {
            yield* forgetLaunchWatch(threadId);
          }
          return;
        }
        if (
          nowMs - Math.max(Date.parse(final.updatedAt), Date.parse(turn.completedAt ?? "")) <
          LAUNCH_SETTLE_MS
        ) {
          return;
        }
        const original =
          watch.original ??
          detail.messages.find((message) => message.id === watch.messageId)?.text ??
          "";
        const truth = decideLaunchTruth({
          text: final.text,
          activities: detail.activities,
          turnId: turn.turnId,
          checksMade: watch.checksMade,
        });
        if (truth.kind === "ok") return yield* forgetLaunchWatch(threadId);
        if (truth.kind === "check") {
          if (!(yield* conversationFree(id))) return;
          const messageId = MessageId.make(crypto.randomUUID());
          yield* Ref.update(launchWatchesRef, (map) =>
            new Map(map).set(threadId, {
              messageId,
              original,
              checksMade: watch.checksMade + 1,
              sinceMs: nowMs,
            }),
          );
          yield* engine.dispatch(
            {
              type: "thread.turn.start",
              commandId: CommandId.make(`${LAUNCH_CHECK_ORIGIN_COMPONENT}:${crypto.randomUUID()}`),
              threadId: id,
              message: {
                messageId,
                role: "user",
                text: launchCheckPromptText(original),
                attachments: [],
              },
              runtimeMode: detail.runtimeMode,
              interactionMode: detail.interactionMode,
              createdAt: new Date(nowMs).toISOString(),
            },
            { origin: systemCommandOrigin(LAUNCH_CHECK_ORIGIN_COMPONENT, "launch claim, no call") },
          );
          yield* Effect.logInfo("uno launch check: a claim with no launch; asked Uno once").pipe(
            Effect.annotateLogs({ threadId, turnId: turn.turnId }),
          );
          return;
        }
        // Claimed again with no call: the person reads the honest line.
        const at = new Date(nowMs).toISOString();
        const messageId = MessageId.make(crypto.randomUUID());
        const turnId = TurnId.make(turn.turnId);
        yield* engine.dispatch({
          type: "thread.message.assistant.delta",
          commandId: CommandId.make(
            `${LAUNCH_CHECK_ORIGIN_COMPONENT}:delta:${crypto.randomUUID()}`,
          ),
          threadId: id,
          messageId,
          delta: notLaunchedText(detectReplyLanguage(original, null)),
          turnId,
          createdAt: at,
        });
        yield* engine.dispatch({
          type: "thread.message.assistant.complete",
          commandId: CommandId.make(`${LAUNCH_CHECK_ORIGIN_COMPONENT}:done:${crypto.randomUUID()}`),
          threadId: id,
          messageId,
          turnId,
          createdAt: at,
        });
        yield* Effect.logWarning("uno launch check: claimed again with no launch; said so").pipe(
          Effect.annotateLogs({ threadId, turnId: turn.turnId }),
        );
        yield* forgetLaunchWatch(threadId);
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("uno launch check failed on a turn").pipe(
            Effect.annotateLogs({ threadId, cause }),
            Effect.andThen(forgetLaunchWatch(threadId)),
          ),
        ),
      );

    const lookAtLaunches = (nowMs: number) =>
      Effect.gen(function* () {
        const watches = yield* Ref.get(launchWatchesRef);
        for (const [threadId, watch] of watches) yield* checkUnoTurn(threadId, watch, nowMs);
      });

    const handleEvent = (event: OrchestrationEvent) =>
      Effect.gen(function* () {
        yield* botChats.noteEvent(event);
        if (event.type === "thread.turn-start-requested") {
          yield* exclusive(onTurnStart(event));
          yield* noteUnoTurn(event);
          return;
        }
        if (event.type === "thread.handler-changed") {
          yield* exclusive(onHandlerChanged(event));
          return;
        }
        if (event.type === "thread.turn-interrupt-requested" || event.type === "thread.settled") {
          yield* exclusive(
            Effect.gen(function* () {
              const state = yield* Ref.get(stateRef);
              const next = noteHoldEvent(state, event);
              if (next !== state) yield* commit(next);
            }),
          );
        }
        if (event.type === "thread.message-sent") {
          yield* exclusive(onMessageSent(event));
          // ...and on: a watched chat's message marks it for a look.
        }
        if (event.type === "thread.archived" || event.type === "thread.deleted") {
          // The person put it away: nothing to report.
          yield* exclusive(
            Effect.gen(function* () {
              const state = yield* Ref.get(stateRef);
              // ...and nobody to report to: what it waited for is not looked at either.
              let next = forgetStarter(
                dropWatch(state, event.payload.threadId),
                event.payload.threadId,
              );
              // Handled on another computer (T63-C): it forgets the chat there.
              const watch = handedWatchOf(state, event.payload.threadId);
              const shell = yield* shellOf(event.payload.threadId);
              if (shell?.handler?.kind === "bot" && shell.handler.botId) {
                const { boxId, computerId } = yield* readBotConsoleIdentity;
                const projectName = yield* projectNameOf(shell.projectId);
                yield* emitBotEventNonBlocking(
                  buildBotThreadEvent({
                    eventType: "released",
                    botId: shell.handler.botId,
                    threadId: event.payload.threadId,
                    mode: shell.handler.mode ?? "takeover",
                    attachedTaskId: shell.handler.attachedTaskId ?? null,
                    computerId,
                    boxId,
                    title: shell.title,
                    projectName,
                    summary: "Chat was archived or deleted.",
                    timestamp: event.occurredAt,
                  }),
                );
              } else if (watch?.handlerComputer !== undefined) {
                next = letterFor(next, {
                  key: `handed:${event.eventId}:put-away`,
                  handlerThreadId: watch.conversationThreadId,
                  text: noteFor("taken-back", event.payload.threadId, shell?.title ?? "a chat"),
                  at: event.occurredAt,
                  remote: remoteOf(watch.handlerComputer, event.payload.threadId, "off"),
                });
              }
              if (next !== state) yield* commit(next);
            }),
          );
          // A handler gone: its chats go back to the person (T63).
          yield* releaseHandledBy(event.payload.threadId);
          return;
        }
        const watched = new Set((yield* Ref.get(stateRef)).watches.map((watch) => watch.threadId));
        if (watched.size === 0 || !eventTouchesThreads(event, watched)) return;
        const id = event.aggregateId;
        const payloadThreadId = (event.payload as { readonly threadId?: unknown } | null)?.threadId;
        const threadId = watched.has(id)
          ? id
          : typeof payloadThreadId === "string"
            ? payloadThreadId
            : id;
        yield* Ref.update(dirtyRef, (set) => new Set(set).add(threadId));
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("assistant push failed on an event").pipe(
            Effect.annotateLogs({ eventType: event.type, cause }),
          ),
        ),
      );

    const emitBotProbeEvent = (input: {
      readonly botKey: string;
      readonly threadId: string;
      readonly event: ReturnType<typeof buildBotThreadEvent>;
      readonly nowMs: number;
    }) =>
      Effect.gen(function* () {
        const inFlight = yield* Ref.get(botEventsInFlightRef);
        if (inFlight.has(input.botKey)) return;
        const attemptInfo = (yield* Ref.get(botEventAttemptsRef)).get(input.botKey);
        if (attemptInfo !== undefined) {
          if (attemptInfo.attempts >= BOT_EVENT_MAX_RETRIES) return;
          if (input.nowMs < attemptInfo.nextRetryAtMs) return;
        }
        yield* Ref.update(botEventsInFlightRef, (set) => new Set(set).add(input.botKey));
        yield* Effect.forkScoped(
          Effect.gen(function* () {
            const { token } = yield* readBotConsoleIdentity;
            const ok =
              token.length === 0
                ? false
                : yield* sendBotThreadEvent({
                    event: input.event,
                    token,
                    ...(options?.botEventBaseUrl !== undefined
                      ? { baseUrl: options.botEventBaseUrl }
                      : {}),
                    ...(options?.botEventFetch !== undefined
                      ? { fetchImpl: options.botEventFetch }
                      : {}),
                  });
            if (ok) {
              yield* exclusive(
                Effect.gen(function* () {
                  const current = yield* Ref.get(stateRef);
                  const next = rememberSent(current, input.botKey);
                  if (next !== current) yield* commit(next);
                }),
              );
              yield* Ref.update(botEventAttemptsRef, (map) => {
                if (!map.has(input.botKey)) return map;
                const next = new Map(map);
                next.delete(input.botKey);
                return next;
              });
              return;
            }
            const prevAttempts =
              (yield* Ref.get(botEventAttemptsRef)).get(input.botKey)?.attempts ?? 0;
            const nextAttempts = prevAttempts + 1;
            const delayMs = Math.min(
              BOT_EVENT_RETRY_MAX_MS,
              botEventRetryBaseMs * 2 ** (nextAttempts - 1),
            );
            const failedAtMs = yield* Clock.currentTimeMillis;
            const nextRetryAtMs = failedAtMs + delayMs;
            yield* Ref.update(botEventAttemptsRef, (map) => {
              const next = new Map(map);
              next.set(input.botKey, { attempts: nextAttempts, nextRetryAtMs });
              if (next.size > BOT_EVENT_ATTEMPTS_CAP) {
                const oldest = next.keys().next().value;
                if (oldest !== undefined) next.delete(oldest);
              }
              return next;
            });
            if (nextAttempts < BOT_EVENT_MAX_RETRIES) {
              yield* Ref.update(botRetryDueByThreadRef, (map) => {
                const existing = map.get(input.threadId);
                if (existing !== undefined && existing <= nextRetryAtMs) return map;
                return new Map(map).set(input.threadId, nextRetryAtMs);
              });
            } else {
              yield* Effect.logWarning("bot-handed: giving up after max thread-event retries").pipe(
                Effect.annotateLogs({
                  botId: input.event.bot_id,
                  threadId: input.threadId,
                  eventType: input.event.event_type,
                  attempts: nextAttempts,
                }),
              );
            }
          }).pipe(
            Effect.ensuring(
              Ref.update(botEventsInFlightRef, (set) => {
                if (!set.has(input.botKey)) return set;
                const next = new Set(set);
                next.delete(input.botKey);
                return next;
              }),
            ),
          ),
        );
      });

    // ── outcomes ──

    const trouble = yield* makeTroubleHold;
    const remoteWatches =
      remoteComputers === null
        ? null
        : yield* makeRemoteWatches({
            remotes: remoteComputers,
            getState: Ref.get(stateRef),
            commit,
            exclusive,
            shellOf,
            starterGone: (threadId) =>
              projections.getThreadShellById(ThreadId.make(threadId)).pipe(
                Effect.map((shell) => Option.isNone(shell) || shell.value.archivedAt !== null),
                Effect.orElseSucceed(() => false),
              ),
            isAssistantConversation: (shell) => isAssistantConversationThread(toPushShell(shell)),
            trouble,
          });

    const lookAtWatches = (nowMs: number) =>
      Effect.gen(function* () {
        let state = pruneWatches(yield* Ref.get(stateRef), nowMs);
        const dirty = yield* Ref.getAndSet(dirtyRef, new Set());
        const probedAt = yield* Ref.get(probedAtRef);
        const retryDueByThread = yield* Ref.get(botRetryDueByThreadRef);
        const nextProbedAt = new Map(probedAt);
        const settledChats = new Set(yield* Ref.get(settledRef));
        const pendingTrouble = yield* trouble.pending;
        const sentKeys = new Set(state.sentKeys);
        let changed = state !== (yield* Ref.get(stateRef));
        for (const watch of state.watches) {
          if (watch.remote !== undefined) continue;
          const retryAt = retryDueByThread.get(watch.threadId);
          const retryDue = retryAt !== undefined && nowMs >= retryAt;
          const due =
            dirty.has(watch.threadId) ||
            retryDue ||
            nowMs - (probedAt.get(watch.threadId) ?? 0) >=
              (settledChats.has(watch.threadId) && !pendingTrouble.has(watch.threadId)
                ? PROBE_SETTLED_EVERY_MS
                : PROBE_EVERY_MS);
          if (!due) continue;
          if (retryDue) {
            yield* Ref.update(botRetryDueByThreadRef, (map) => {
              if (!map.has(watch.threadId)) return map;
              const next = new Map(map);
              next.delete(watch.threadId);
              return next;
            });
          }
          nextProbedAt.set(watch.threadId, nowMs);
          const settled = yield* probe(ThreadId.make(watch.threadId)).pipe(
            Effect.orElseSucceed(() => null),
          );
          if (settled === null) {
            settledChats.delete(watch.threadId);
            yield* trouble.forget(watch.threadId);
            continue;
          }
          // The turn it was asked for is over (an older one, or none yet: look often).
          const asked = settled.verdict.turn;
          const over = watch.chat === true && asked !== null && asked.requestedAt >= watch.since;
          settledChats[over ? "add" : "delete"](watch.threadId);
          const shell = yield* shellOf(watch.threadId);
          if (shell !== null && shell.archivedAt !== null) {
            state = dropWatch(state, watch.threadId);
            changed = true;
            continue;
          }
          // Bot 2.0 handler: emit Contract B BotThreadEvent to console instead of local outbox.
          if (shell?.handler?.kind === "bot" && typeof shell.handler.botId === "string") {
            const botHandler = shell.handler;
            const botId: string = shell.handler.botId;
            if (botHandler.pausedByHuman === true) continue;
            const verdict = settled.verdict;
            let botEventType:
              | "turn_completed"
              | "waiting_user_input"
              | "approval_required"
              | "error"
              | null = null;
            if (verdict.status === "completed") {
              const turn = verdict.turn;
              const isOurs =
                turn !== null &&
                (turn.requestedAt >= watch.since ||
                  (turn.completedAt !== null && turn.completedAt >= watch.since));
              if (isOurs) botEventType = "turn_completed";
            } else if (verdict.status === "error") {
              botEventType = "error";
            } else if (verdict.status === "needs_user") {
              if (shell.hasPendingApprovals || settled.pendingApprovals.length > 0) {
                botEventType = "approval_required";
              } else if (shell.hasPendingUserInput) {
                botEventType = "waiting_user_input";
              }
            }
            if (botEventType === null) continue;
            const detail = Option.getOrNull(
              yield* projections
                .getThreadDetailById(ThreadId.make(watch.threadId))
                .pipe(Effect.orElseSucceed(() => Option.none())),
            );
            const activities = detail?.activities ?? [];
            const userInputRequest =
              botEventType === "waiting_user_input"
                ? extractPendingUserInputRequest(activities)
                : undefined;
            const approvalRequest =
              botEventType === "approval_required"
                ? extractPendingApprovalRequest(activities, settled.pendingApprovals)
                : undefined;
            const reqKey =
              userInputRequest?.request_id ??
              approvalRequest?.request_id ??
              (botEventType === "error" ? (verdict.error ?? "error").slice(0, 64) : "none");
            const turnKey = verdict.turn?.turnId ?? watch.since;
            const botKey = `bot:${botId}|${watch.threadId}|${turnKey}|${botEventType}|${reqKey}`;
            if (sentKeys.has(botKey)) continue;
            const project = yield* projectNameOf(shell.projectId);
            const turns = yield* turnRepository
              .listByThreadId({ threadId: ThreadId.make(watch.threadId) })
              .pipe(Effect.orElseSucceed(() => []));
            const { boxId, computerId } = yield* readBotConsoleIdentity;
            const botEvent = buildBotThreadEvent({
              eventType: botEventType,
              botId,
              threadId: watch.threadId,
              mode: botHandler.mode ?? "takeover",
              attachedTaskId: botHandler.attachedTaskId ?? null,
              computerId,
              boxId,
              title: shell.title,
              projectName: project,
              lastAssistantText: settled.reply?.text ?? null,
              userInputRequest,
              approvalRequest,
              errorMessage: botEventType === "error" ? verdict.error : null,
              turnCount: turns.length,
              timestamp: new Date(nowMs).toISOString(),
            });
            yield* emitBotProbeEvent({
              botKey,
              threadId: watch.threadId,
              event: botEvent,
              nowMs,
            });
            continue;
          }
          const project =
            shell === null
              ? null
              : yield* projections.getProjectShellById(shell.projectId).pipe(
                  Effect.map((value) => (Option.isSome(value) ? value.value.title : null)),
                  Effect.orElseSucceed(() => null),
                );
          const report = yield* Effect.promise(() => readReports(os.homedir())).pipe(
            Effect.map((reports) =>
              reportOfThread(reports, watch.threadId, {
                sinceMs: Date.parse(watch.since) || 0,
                nowMs,
              }),
            ),
          );
          const result = noticeFromProbe({
            watch,
            probe: settled,
            title: shell?.title ?? watch.threadId,
            project,
            sentKeys,
            nowMs,
            report: report === null ? undefined : { title: report.title, url: report.url },
            stillWorking:
              watch.chat === true &&
              ((shell?.backgroundWork ?? null) !== null || awaitsChats(state, watch.threadId)),
          });
          if (result === null) {
            yield* trouble.forget(watch.threadId);
            continue;
          }
          if (watch.chat === true) {
            if (yield* trouble.held(watch.threadId, result.notice, nowMs)) continue;
            const silent =
              result.notice.outcome === "completed" && reportedItself(watch, settled.verdict.turn);
            sentKeys.add(result.notice.key);
            state = settleChatWatch(state, watch, result, { nowMs, silent });
            changed = true;
            yield* Effect.logInfo("chat push: outcome noticed").pipe(
              Effect.annotateLogs({
                threadId: watch.threadId,
                outcome: result.notice.outcome,
                conversation: watch.conversationThreadId,
                silent,
              }),
            );
            continue;
          }
          sentKeys.add(result.notice.key);
          state = rememberSent(state, result.notice.key);
          state = { ...state, outbox: [...state.outbox, result.notice] };
          if (result.endsWatch) state = dropWatch(state, watch.threadId);
          changed = true;
          yield* Ref.update(reportedRef, (map) =>
            new Map(map).set(watch.threadId, nowMs + REPORTED_HOLD_MS),
          );
          yield* Effect.logInfo("assistant push: outcome noticed").pipe(
            Effect.annotateLogs({
              threadId: watch.threadId,
              outcome: result.notice.outcome,
              conversation: watch.conversationThreadId,
            }),
          );
        }
        // Forget probe times and pending retries of chats no longer watched.
        const live = new Set(state.watches.map((watch) => watch.threadId));
        for (const key of nextProbedAt.keys()) if (!live.has(key)) nextProbedAt.delete(key);
        for (const key of settledChats) if (!live.has(key)) settledChats.delete(key);
        yield* Ref.set(probedAtRef, nextProbedAt);
        yield* Ref.update(botRetryDueByThreadRef, (map) => {
          let pruned: Map<string, number> | null = null;
          for (const key of map.keys()) {
            if (!live.has(key)) {
              if (pruned === null) pruned = new Map(map);
              pruned.delete(key);
            }
          }
          return pruned ?? map;
        });
        yield* Ref.set(settledRef, settledChats);
        if (changed) yield* commit(state);
      });

    // ── delivery ──

    /** The conversation can take a turn now (nothing running, nothing queued for it). */
    const conversationFree = (threadId: ThreadId) =>
      Effect.gen(function* () {
        const shell = yield* projections
          .getThreadShellById(threadId)
          .pipe(Effect.orElseSucceed(() => Option.none()));
        const rows = yield* pendingReplies
          .listByThread({ threadId, limit: 50 })
          .pipe(Effect.orElseSucceed(() => []));
        const turns = yield* turnRepository
          .listByThreadId({ threadId })
          .pipe(Effect.orElseSucceed(() => []));
        const busy = isThreadBusyForNewTurn({
          rows,
          selfRowId: null,
          selfCreatedAt: null,
          session: Option.isSome(shell) ? shell.value.session : null,
          turns,
          nowMs: yield* Clock.currentTimeMillis,
        });
        return !busy.busy;
      });

    // "Hand to…" across computers (T63-C): needs the bridge to other computers.
    const handedRemote: HandedRemotePush | null =
      remoteComputers === null
        ? null
        : makeHandedRemotePush({
            remote: remoteComputers,
            engine,
            projections,
            getState: Ref.get(stateRef),
            commit,
            chatFree: conversationFree,
            handledHere:
              serverConfig === null
                ? Effect.succeed({})
                : Effect.promise(() => readHandedIn(serverConfig.stateDir)).pipe(
                    Effect.orElseSucceed(() => ({})),
                  ),
          });

    /** Turns the engine refused, by {@link batchTurnId}: how many times. */
    const refusedRef = yield* Ref.make<ReadonlyMap<string, number>>(new Map());

    /** The marks of the chats whose words a batch holds go to `to` first. `false`: not saved. */
    const carryNoticeLetters = (batch: PushBatch, to: string) =>
      outsideThreads === null
        ? Effect.succeed(true)
        : Effect.forEach(
            batch.notices.filter(
              (notice) =>
                notice.computer === undefined &&
                (notice.excerpt !== null || notice.request !== null),
            ),
            (notice) => carryLetters(outsideThreads, notice.threadId, to),
            { discard: true },
          ).pipe(
            Effect.as(true),
            Effect.catchDefect((defect) =>
              Effect.logError("assistant push: the letters mark wasn't carried", { defect }).pipe(
                Effect.as(false),
              ),
            ),
          );

    /** Hand one batch over. `true`: out of the outbox (sent, queued, or not deliverable). */
    const deliverBatch = (batch: PushBatch) =>
      Effect.gen(function* () {
        // The handler is on another computer (T63-C): the update goes there.
        if (batch.notices[0]?.handlerComputer !== undefined) {
          return handedRemote === null
            ? true
            : yield* handedRemote.deliverBatch(batch, yield* Clock.currentTimeMillis);
        }
        const conversation = yield* shellOf(batch.conversationThreadId);
        if (conversation === null || conversation.archivedAt !== null) {
          yield* Effect.logWarning("assistant push: conversation gone; notice dropped").pipe(
            Effect.annotateLogs({ conversation: batch.conversationThreadId }),
          );
          return true;
        }
        // The notices hand over their chats' own words: a chat that read
        // someone's letter passes its mark on first. Not saved: tried again later.
        if (!(yield* carryNoticeLetters(batch, conversation.id))) return false;
        const turnKey = batchTurnId(batch);
        const text = formatPushNotice(batch.notices);
        const fallbackText = formatPushFallback(batch.notices);
        if (batch.via !== null) {
          const via = batch.via;
          const row = yield* pendingReplies
            .get({
              kind: via.kind,
              connectorProjectId: ProjectId.make(via.connectorProjectId),
              replyKey: via.replyKey,
            })
            .pipe(Effect.orElseSucceed(() => Option.none()));
          if (Option.isSome(row)) {
            const input = {
              from: row.value,
              replyKey: `push:${turnKey}`,
              text,
              fallbackText,
              runtimeMode: conversation.runtimeMode,
              interactionMode: conversation.interactionMode,
            };
            const outcome =
              via.kind === "telegram"
                ? yield* telegram.enqueueSystemTurn(input)
                : yield* slack.enqueueSystemTurn(input);
            yield* Effect.logInfo("assistant push: notice queued for the chat").pipe(
              Effect.annotateLogs({
                conversation: batch.conversationThreadId,
                chat: via.kind,
                outcome,
                notices: batch.notices.length,
              }),
            );
            return outcome !== "failed";
          }
          // The chat's rows are gone (pruned): the conversation itself still hears it.
        }
        if (!(yield* conversationFree(conversation.id))) return false;
        // Known before the turn starts: after a crash right here this very
        // turn is asked for again, and the engine knows it by its id.
        yield* commit(markSending(yield* Ref.get(stateRef), conversation.id, batch));
        // Refused for sure (not a crash): that id is spent, the next try has its own.
        const refused = (yield* Ref.get(refusedRef)).get(turnKey) ?? 0;
        const turnId = refused === 0 ? turnKey : `${turnKey}:${refused}`;
        yield* engine
          .dispatch(
            {
              type: "thread.turn.start",
              commandId: CommandId.make(`assistant-push:${turnId}`),
              threadId: conversation.id,
              message: {
                messageId: MessageId.make(`assistant-push:${turnId}`),
                role: "user",
                text,
                attachments: [],
              },
              runtimeMode: conversation.runtimeMode,
              interactionMode: conversation.interactionMode,
              createdAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
            },
            { origin: systemCommandOrigin(SYSTEM_TURN_ORIGIN_COMPONENT, "work update") },
          )
          .pipe(
            Effect.tapError(() =>
              Effect.gen(function* () {
                yield* Ref.update(refusedRef, (map) => new Map(map).set(turnKey, refused + 1));
                yield* commit(markSending(yield* Ref.get(stateRef), conversation.id, null));
              }),
            ),
          );
        yield* Effect.logInfo("assistant push: notice turn started").pipe(
          Effect.annotateLogs({
            conversation: batch.conversationThreadId,
            notices: batch.notices.length,
          }),
        );
        return true;
      });

    /** Letters to handlers (T63): one turn each, oldest first, when the handler is free. */
    const deliverLetters = Effect.gen(function* () {
      const letters = (yield* Ref.get(stateRef)).letters ?? [];
      const busy = new Set<string>();
      for (const letter of letters) {
        if (busy.has(letter.conversationThreadId)) continue;
        // To another computer (T63-C), in order: one that doesn't answer holds the rest.
        if (letter.remote !== undefined) {
          const done =
            handedRemote === null ||
            (yield* handedRemote.deliverLetter(letter, yield* Clock.currentTimeMillis));
          if (done) yield* commit(dropLetter(yield* Ref.get(stateRef), letter.key));
          else busy.add(letter.conversationThreadId);
          continue;
        }
        const conversation = yield* shellOf(letter.conversationThreadId);
        if (conversation === null || conversation.archivedAt !== null) {
          yield* commit(dropLetter(yield* Ref.get(stateRef), letter.key));
          continue;
        }
        if (!(yield* conversationFree(conversation.id))) {
          busy.add(letter.conversationThreadId);
          continue;
        }
        yield* engine.dispatch(
          {
            type: "thread.turn.start",
            commandId: CommandId.make(`hand-to:${crypto.randomUUID()}`),
            threadId: conversation.id,
            message: {
              messageId: MessageId.make(crypto.randomUUID()),
              role: "user",
              text: letter.text,
              attachments: [],
            },
            runtimeMode: conversation.runtimeMode,
            interactionMode: conversation.interactionMode,
            createdAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
          },
          { origin: systemCommandOrigin(SYSTEM_TURN_ORIGIN_COMPONENT, "hand to") },
        );
        // One turn per conversation per tick: the next waits for it to end.
        busy.add(letter.conversationThreadId);
        yield* commit(dropLetter(yield* Ref.get(stateRef), letter.key));
      }
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("hand to: a letter was not delivered; retrying").pipe(
          Effect.annotateLogs({ cause }),
        ),
      ),
    );

    const flushOutbox = (nowMs: number) =>
      Effect.gen(function* () {
        yield* deliverLetters;
        for (const due of dueBatches(yield* Ref.get(stateRef), nowMs)) {
          const batch = yield* chatHold.release(due, nowMs);
          if (batch === null) continue;
          const handed = yield* deliverBatch(batch).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("assistant push: delivery failed; retrying").pipe(
                Effect.annotateLogs({ conversation: batch.conversationThreadId, cause }),
                Effect.as(false),
              ),
            ),
          );
          if (handed) {
            const sent = markBatchSent(yield* Ref.get(stateRef), batch, nowMs);
            const starter = batch.notices.some((notice) => notice.chat === true)
              ? yield* shellOf(batch.conversationThreadId)
              : null;
            // At once: a restart must not deliver the batch again.
            yield* commit(starter === null ? sent : countSelfTurn(sent, starter));
          }
        }
      });

    /**
     * A handed chat's Ready its handler hasn't picked up in 2 h (T63): the
     * person sees it in Needs you. The handler still gets it when free.
     */
    const showUnclaimed = (nowMs: number) =>
      Effect.gen(function* () {
        const unclaimed = unclaimedHandedNotices(
          yield* Ref.get(stateRef),
          nowMs,
          HANDED_READY_UNCLAIMED_MS,
        );
        for (const notice of unclaimed) {
          const shell = yield* shellOf(notice.threadId);
          const handler = shell?.handler ?? null;
          if (
            shell !== null &&
            shell.archivedAt === null &&
            handler !== null &&
            handler.threadId === notice.conversationThreadId
          ) {
            const handlerShell = yield* shellOf(handler.threadId);
            yield* engine
              .dispatch(
                {
                  type: "thread.person.call",
                  commandId: CommandId.make(`hand-to:unclaimed:${crypto.randomUUID()}`),
                  threadId: shell.id,
                  reason: handedReadyUnclaimedReason(handlerShell?.title ?? handler.title ?? null),
                  createdAt: new Date(nowMs).toISOString(),
                },
                { origin: systemCommandOrigin("hand-to", "ready not picked up") },
              )
              .pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("hand to: could not show an unclaimed Ready").pipe(
                    Effect.annotateLogs({ threadId: notice.threadId, cause }),
                  ),
                ),
              );
          }
          yield* commit(markUnclaimedShown(yield* Ref.get(stateRef), notice.threadId));
        }
      });

    /**
     * Personal Mac (no cloud boxId): poll the console's pull queue for bot
     * replies while at least one non-archived bot-handed thread exists
     * (including paused threads at a slower interval so `release` still lands).
     */
    const pollBotRepliesForMac = (nowMs: number) =>
      Effect.gen(function* () {
        const lastPull = yield* Ref.get(lastBotPullAtRef);
        if (nowMs - lastPull < BOT_PULL_EVERY_MS) return;
        const { token, boxId, computerId } = yield* readBotConsoleIdentity;
        if (boxId !== null || token.length === 0) return;
        const chats = yield* botChats.look(nowMs);
        if (chats === "none") return;
        if (chats === "paused" && nowMs - lastPull < botPullPausedEveryMs) return;
        yield* Ref.set(lastBotPullAtRef, nowMs);
        yield* Effect.forkScoped(
          pullBotHandedReplies({
            host: botHandedHost,
            token,
            computerId,
            ...(options?.botEventBaseUrl !== undefined ? { baseUrl: options.botEventBaseUrl } : {}),
            ...(options?.botEventFetch !== undefined ? { fetchImpl: options.botEventFetch } : {}),
          }).pipe(Effect.ignore),
        );
      });

    const tick = Effect.gen(function* () {
      const nowMs = yield* Clock.currentTimeMillis;
      yield* lookAtWatches(nowMs);
      yield* flushOutbox(nowMs);
      if (handedRemote !== null) yield* handedRemote.pull(nowMs);
      yield* pollBotRepliesForMac(nowMs);
      yield* showUnclaimed(nowMs);
      yield* lookAtLaunches(nowMs);
    }).pipe(
      exclusive,
      Effect.catchCause((cause) =>
        Effect.logWarning("assistant push tick failed").pipe(Effect.annotateLogs({ cause })),
      ),
    );

    if (enabled) {
      yield* Effect.forkScoped(reconcileHanded);
      yield* Effect.forkScoped(engine.streamDomainEvents.pipe(Stream.runForEach(handleEvent)));
      yield* Effect.forkScoped(
        Effect.forever(tick.pipe(Effect.andThen(Effect.sleep(options?.tick ?? TICK)))),
      );
      if (remoteWatches !== null) {
        yield* Effect.forkScoped(
          remoteWatches.adopt.pipe(
            Effect.andThen(
              Effect.forever(
                remoteWatches.read.pipe(Effect.andThen(Effect.sleep(options?.tick ?? TICK))),
              ),
            ),
          ),
        );
      }
    }

    // ── the service ──

    const noteCaller: AssistantPushServiceShape["noteCaller"] = (input) =>
      enabled
        ? Effect.flatMap(Clock.currentTimeMillis, (nowMs) =>
            Ref.update(routesRef, (map) => {
              const next = new Map(
                [...map].filter(([, route]) => nowMs - route.atMs < PUSH_CALLER_ROUTE_TTL_MS),
              );
              next.set(input.threadId, {
                assistant: input.assistantProjectId,
                conversation: input.conversationThreadId,
                atMs: nowMs,
              });
              return next;
            }),
          )
        : Effect.void;

    const watchRemote: AssistantPushServiceShape["watchRemote"] = (input) =>
      enabled
        ? exclusive(
            Effect.gen(function* () {
              const nowMs = yield* Clock.currentTimeMillis;
              const at = new Date(nowMs).toISOString();
              const via = yield* viaOf(input.conversationThreadId);
              yield* commit(
                upsertWatch(yield* Ref.get(stateRef), {
                  threadId: input.threadId,
                  assistantProjectId: input.assistantProjectId,
                  conversationThreadId: input.conversationThreadId,
                  via,
                  since: at,
                  startedAt: at,
                  remote: { boxId: input.boxId, computerName: input.computerName },
                  ...(input.chat === true ? { chat: true as const } : {}),
                }),
              );
              if (remoteWatches !== null) {
                yield* remoteWatches.askedAnew(input.threadId, input.boxId, nowMs);
              }
            }),
          )
        : Effect.void;

    const { outcomeOf, noteRead } = makeChatReads({
      remotes: remoteComputers,
      getState: Ref.get(stateRef),
      commit,
      exclusive,
      shellOf,
      probe,
    });

    const chatOf: AssistantPushServiceShape["chatOf"] = (threadId) => viaOf(threadId);

    const queueHandedLetter: NonNullable<AssistantPushServiceShape["queueHandedLetter"]> = (
      letter,
    ) =>
      exclusive(
        Effect.gen(function* () {
          const state = yield* Ref.get(stateRef);
          const next = queueLetter(state, {
            key: letter.key,
            conversationThreadId: letter.handlerThreadId,
            text: letter.text,
            at: letter.at,
          });
          if (next !== state) yield* commit(next);
        }),
      );

    const tellRemoteHandler: NonNullable<AssistantPushServiceShape["tellRemoteHandler"]> = (
      input,
    ) =>
      exclusive(
        Effect.gen(function* () {
          if (handedRemote === null) return null;
          const state = yield* Ref.get(stateRef);
          const watch = handedWatchOf(state, input.chatThreadId);
          if (
            watch?.handlerComputer === undefined ||
            watch.conversationThreadId !== input.handlerThreadId
          ) {
            return null;
          }
          const shell = yield* shellOf(input.chatThreadId);
          const nowMs = yield* Clock.currentTimeMillis;
          const next = letterFor(state, {
            key: `handed:reply:${input.chatThreadId}:${crypto.randomUUID()}`,
            handlerThreadId: watch.conversationThreadId,
            text: formatHandedReply({
              threadId: input.chatThreadId,
              title: shell?.title ?? "a chat",
              computer: yield* selfName,
              text: input.text,
            }),
            at: new Date(nowMs).toISOString(),
            remote: remoteOf(watch.handlerComputer, input.chatThreadId, "update"),
          });
          yield* commit(next);
          return { computer: watch.handlerComputer.name };
        }),
      );

    const tellViaChat: AssistantPushServiceShape["tellViaChat"] = (input) =>
      Effect.gen(function* () {
        const conversation = yield* shellOf(input.threadId);
        if (conversation === null || conversation.archivedAt !== null) return false;
        const row = yield* pendingReplies
          .get({
            kind: input.chat.kind,
            connectorProjectId: ProjectId.make(input.chat.connectorProjectId),
            replyKey: input.chat.replyKey,
          })
          .pipe(Effect.orElseSucceed(() => Option.none()));
        if (Option.isNone(row)) return false;
        const turn = {
          from: row.value,
          replyKey: `note:${crypto.randomUUID()}`,
          text: input.text,
          fallbackText: input.fallbackText,
          runtimeMode: conversation.runtimeMode,
          interactionMode: conversation.interactionMode,
        };
        const outcome =
          input.chat.kind === "telegram"
            ? yield* telegram.enqueueSystemTurn(turn)
            : yield* slack.enqueueSystemTurn(turn);
        return outcome !== "failed";
      }).pipe(Effect.orElseSucceed(() => false));

    const reportsOutcomeOf: AssistantPushServiceShape["reportsOutcomeOf"] = (threadId) =>
      Effect.gen(function* () {
        if (!enabled) return false;
        const state = yield* Ref.get(stateRef);
        // An ordinary chat's own notices (Inbox) stay as they are.
        const reports = (entry: PushWatch | PushNotice) =>
          entry.threadId === threadId && entry.chat !== true;
        if (state.watches.some(reports) || state.outbox.some(reports)) return true;
        const until = (yield* Ref.get(reportedRef)).get(threadId);
        return until !== undefined && until > (yield* Clock.currentTimeMillis);
      });

    const watchedBy: AssistantPushServiceShape["watchedBy"] = (assistantProjectId) =>
      Ref.get(stateRef).pipe(
        Effect.map((state) => {
          const pending = new Set(
            state.outbox
              .filter((notice) => notice.assistantProjectId === assistantProjectId)
              .map((notice) => notice.threadId),
          );
          const ids = new Set([
            ...state.watches
              .filter((watch) => watch.assistantProjectId === assistantProjectId)
              .map((watch) => watch.threadId),
            ...pending,
          ]);
          return [...ids].map((id) => ({
            threadId: ThreadId.make(id),
            reportPending: pending.has(id),
          }));
        }),
      );

    return {
      enabled,
      noteCaller,
      watchRemote,
      ...(enabled ? { noteRead } : {}),
      outcomeOf,
      chatOf,
      queueHandedLetter,
      tellRemoteHandler,
      tellViaChat,
      reportsOutcomeOf,
      watchedBy,
    } satisfies AssistantPushServiceShape;
  });

export const AssistantPushServiceLive = Layer.effect(
  AssistantPushService,
  makeAssistantPush(),
).pipe(
  Layer.provide(
    Layer.mergeAll(ProjectionTurnRepositoryLive, ManagerConnectorPendingReplyRepositoryLive),
  ),
);
