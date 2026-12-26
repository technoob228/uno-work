/**
 * What the push loop tells a Bot 2.0 of the chats it leads (Contract B):
 * a step is over, the chat asks the person, it stopped — and that a request it
 * told of waits no longer. The bot shows it to the person in its own chat;
 * this chat stays quiet meanwhile (`asksFor`). When the bot can't be told, the
 * chat speaks to the person itself again (`unreached`).
 *
 * @module manager/botEvents
 */
import {
  CommandId,
  EventId,
  ThreadId,
  type BotThreadLimit,
  type OrchestrationThreadShell,
  type ProjectId,
  type ServerProvider,
  type ThreadHandler,
} from "@t3tools/contracts";
import { chatStandstill } from "@t3tools/shared/chatStandstill";
import { isPlanLimitText, pendingPlanResume } from "@t3tools/shared/planLimitRules";
import { isRestartCutOffError } from "@t3tools/shared/turnErrorRetry";
import { Clock, Duration, Effect, Option, PubSub, Ref, Stream } from "effect";
import * as crypto from "node:crypto";

import type { ServerEnvironmentShape } from "../environment/Services/ServerEnvironment.ts";
import type { OrchestrationEngineShape } from "../orchestration/Services/OrchestrationEngine.ts";
import type { ProjectionSnapshotQueryShape } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { isWithinReach } from "../orchestration/threadHandler.ts";
import type { ProjectionTurnRepositoryShape } from "../persistence/Services/ProjectionTurns.ts";
import { canGoElsewhere, harnessOfDriver, startersOf } from "../remoteComputers/botChatMove.ts";
import {
  answeredSoFar,
  botEventIdOf,
  buildBotThreadEvent,
  couldNotMove,
  daemonComputerId,
  extractPendingApprovalRequest,
  extractPendingUserInputRequest,
  lostRequests,
  postBotThreadEvent,
  resolvedRequestOf,
  type BotHandedFetchLike,
  type BotHandedHost,
  type BuildBotThreadEventInput,
} from "../remoteComputers/botHandedHttp.ts";
import type { ServerSettingsShape } from "../serverSettings.ts";
import { parseSettingsBoxId } from "../unoBoxIdentity.ts";
import { accountWideKeyFor } from "../workspaceRegistry/unoComputer.ts";
import { botQuestionKey, LIMIT_KEY, openBotRequests } from "./botEventKeys.ts";
import type { StartedChats } from "./startedChats.ts";
import type { SettledProbe } from "./threadSettlement.ts";

/** After so many tries in a row the chat asks the person itself; the bot is told on, once a minute. */
const MAX_RETRIES = 5;
const RETRY_BASE_MS = 2_000;
const RETRY_MAX_MS = 60_000;
/** A bot that talks with the person is asked again soon; after two minutes of that the chat speaks itself too. */
const SOON_MS = 3_000;
const SOON_RETRIES = 40;
const ATTEMPTS_CAP = 512;
const LIFECYCLE_MAX_ATTEMPTS = 3;
/** A chat stopped by its plan's limit learns when it goes on a moment later (PlanResumeService). */
const LIMIT_SETTLE_MS = 8_000;
/** A turn is over a moment before its last words are written down: the bot is told with them. */
const LAST_WORDS_SETTLE_MS = 1_500;
/** After Stop the person often writes at once: then the chat is theirs, and there is nothing to tell. */
const STOP_SETTLE_MS = 3_000;
/** A chat somebody stopped, as the bot hears it: without a step count, so it does not send the chat on. */
const STOPPED_BY_PERSON = "Stopped by the person";
const STOPPED = "The step was stopped";
/** The bot has to know first that its request is over: looked at again this soon. */
const RESOLVED_FIRST_MS = 1_000;
/**
 * A chat cut off by a restart is sent on by the daemon itself, with a note that
 * what it had asked is gone (selfUpdateTurnsRuntime): the bot does it only when
 * that did not happen.
 */
const RESTART_SETTLE_MS = 90_000;
/**
 * A chat that has ended its turn while chats or commands it started still run
 * is not done: they wake it again, and the bot hears of the turn after that.
 * Looked at this often meanwhile; once nothing runs any more it has this long
 * to wake. A command may be a server that never ends, a chat may work for days:
 * waited for a while only.
 */
const GOES_ON_LOOK_MS = 15_000;
const WAKES_WITHIN_MS = 60_000;
const GOES_ON_WAIT_MS = 30 * 60_000;

export interface BotEventsOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly botEventFetch?: BotHandedFetchLike | undefined;
  readonly botEventBaseUrl?: string | undefined;
  readonly botEventRetryBaseMs?: number | undefined;
}

type BotHandler = ThreadHandler & { readonly botId: string };

/** Its agent called the person, or left them a card: the bot brings it to them. */
const needsPersonOf = (shell: OrchestrationThreadShell): string | undefined => {
  const cards = (shell.pendingForYou?.items ?? []).filter((item) => item.kind === "card");
  const words = [
    ...(shell.personCalledAt ? [shell.personCallReason ?? ""] : []),
    ...cards.map((card) => card.title),
  ].filter((line) => line.trim().length > 0);
  return words.length === 0 ? undefined : words.join("\n");
};

/** Its last words ask something: the bot has to hear that at once. */
const asksSomething = (text: string | undefined): boolean => {
  const said = chatStandstill({ status: "idle", last: { role: "assistant", text: text ?? "" } });
  return said.asks !== undefined && said.offer !== true;
};

const NOTHING_STARTED: StartedChats = { works: false, stands: [] };

/** One more that stands is news, the same ones are not. */
const standsKey = (stands: StartedChats["stands"]): string =>
  `stands ${crypto
    .createHash("sha256")
    .update(
      stands
        .map((one) => `${one.chat} ${one.state}`)
        .toSorted()
        .join("|"),
    )
    .digest("hex")
    .slice(0, 16)}`;

/** The line of a plan's limit a step ended with: Claude Code ends it well, with that as its answer; Codex with an error. */
const limitLineOf = (settled: SettledProbe): string | undefined => {
  const { status, error } = settled.verdict;
  return status === "completed" || status === "error"
    ? ([error, settled.reply?.text].find((line) => isPlanLimitText(line)) ?? undefined)
    : undefined;
};

/** A bot leads this chat now: not paused by the person's own message there, nor closed by them to agents. */
export const botLeads = (
  shell: OrchestrationThreadShell,
): shell is OrchestrationThreadShell & { readonly handler: BotHandler } =>
  shell.handler?.kind === "bot" &&
  typeof shell.handler.botId === "string" &&
  shell.handler.pausedByHuman !== true &&
  (shell.agentsClosedAt ?? null) === null;

type BotShell = OrchestrationThreadShell & { readonly handler: BotHandler };

export const makeBotEvents = (deps: {
  readonly options: BotEventsOptions | undefined;
  readonly host: BotHandedHost;
  readonly dispatch: OrchestrationEngineShape["dispatch"];
  /** When the agent of a chat that lives now was started, null when there is none. Absent in test wirings. */
  readonly agentSince: ((threadId: ThreadId) => Effect.Effect<string | null>) | null;
  /** The agents on this computer, and whether the person chose a chat's model: null in test wirings. */
  readonly providers: Effect.Effect<ReadonlyArray<ServerProvider>> | null;
  readonly chosenByPerson: ((chat: OrchestrationThreadShell) => Effect.Effect<boolean>) | null;
  readonly projections: ProjectionSnapshotQueryShape;
  readonly turnRepository: ProjectionTurnRepositoryShape;
  readonly serverSettings: ServerSettingsShape | null;
  readonly serverEnvironment: ServerEnvironmentShape | null;
  /** Keeps the key of an event the bot has, with the push state. */
  readonly remember: (botKey: string) => Effect.Effect<void>;
}) =>
  Effect.gen(function* () {
    const { options, projections } = deps;
    const retryBaseMs = Math.max(1, options?.botEventRetryBaseMs ?? RETRY_BASE_MS);
    const inFlightRef = yield* Ref.make<ReadonlySet<string>>(new Set());
    const attemptsRef = yield* Ref.make<
      ReadonlyMap<string, { readonly attempts: number; readonly nextRetryAtMs: number }>
    >(new Map());
    /** When a chat is looked at next because of its bot, by chat. */
    const dueRef = yield* Ref.make<ReadonlyMap<string, number>>(new Map());
    const unreachedRef = yield* Ref.make<ReadonlySet<string>>(new Set());
    const unreachedNews = yield* PubSub.unbounded<ThreadId>();
    /** When a chat whose turn is over was last seen with work of its own still running. */
    const goesOnRef = yield* Ref.make<
      ReadonlyMap<string, { readonly turnId: string | undefined; readonly atMs: number }>
    >(new Map());
    /** When a chat was last seen in the middle of a step. */
    const atWorkRef = yield* Ref.make<
      ReadonlyMap<string, { readonly turnId: string; readonly atMs: number }>
    >(new Map());
    const goesOnLookMs = Math.min(GOES_ON_LOOK_MS, retryBaseMs * 8);
    const wakesWithinMs = Math.min(WAKES_WITHIN_MS, retryBaseMs * 30);
    /** Requests taken back here, each once. */
    const dropped = new Set<string>();

    const identity = Effect.gen(function* () {
      const environmentId =
        deps.serverEnvironment === null
          ? null
          : yield* deps.serverEnvironment.getEnvironmentId.pipe(Effect.orElseSucceed(() => null));
      if (deps.serverSettings === null) {
        return {
          token: "",
          boxId: null as number | null,
          computerId: daemonComputerId(null, options?.env, environmentId),
        };
      }
      const current = yield* deps.serverSettings.getSettings.pipe(Effect.orElseSucceed(() => null));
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

    const activitiesOf = (threadId: ThreadId) =>
      projections.getThreadDetailById(threadId).pipe(
        Effect.map((detail) => (Option.isSome(detail) ? detail.value.activities : null)),
        Effect.orElseSucceed(() => null),
      );

    const post = (event: ReturnType<typeof buildBotThreadEvent>) =>
      Effect.gen(function* () {
        const { token } = yield* identity;
        if (token.length === 0) return "again" as const;
        return yield* postBotThreadEvent({
          event,
          token,
          ...(options?.botEventBaseUrl !== undefined ? { baseUrl: options.botEventBaseUrl } : {}),
          ...(options?.botEventFetch !== undefined ? { fetchImpl: options.botEventFetch } : {}),
        });
      });

    /** The chat was taken over, given back or let go: a few tries, nobody waits for it. */
    const tellInPassing = (event: ReturnType<typeof buildBotThreadEvent>) =>
      Effect.forkScoped(
        Effect.gen(function* () {
          for (let attempt = 1; attempt <= LIFECYCLE_MAX_ATTEMPTS; attempt += 1) {
            const outcome = yield* post(event);
            const later = outcome === "again" || outcome === "soon";
            if (!later || attempt >= LIFECYCLE_MAX_ATTEMPTS) return;
            const delayMs = Math.min(RETRY_MAX_MS, retryBaseMs * 2 ** (attempt - 1));
            yield* Effect.sleep(Duration.millis(delayMs));
          }
        }),
      );

    const lookAgainAt = (threadId: string, atMs: number) =>
      Ref.update(dueRef, (map) => {
        const existing = map.get(threadId);
        return existing !== undefined && existing <= atMs ? map : new Map(map).set(threadId, atMs);
      });

    /** Its bot has not heard what the chat asks: the chat speaks to the person itself (Inbox). */
    const markUnreached = (threadId: string) =>
      Effect.gen(function* () {
        const known = yield* Ref.modify(unreachedRef, (set) => [
          set.has(threadId),
          new Set(set).add(threadId),
        ]);
        if (!known) yield* PubSub.publish(unreachedNews, ThreadId.make(threadId));
        return !known;
      });
    const markReached = (threadId: string) =>
      Ref.update(unreachedRef, (set) => {
        if (!set.has(threadId)) return set;
        const next = new Set(set);
        next.delete(threadId);
        return next;
      });

    const delivered = (botKey: string, threadId: string, botId: string, closed: boolean) =>
      Effect.gen(function* () {
        yield* deps.remember(botKey);
        // What waited for it (`tellResolved`) is told now.
        yield* lookAgainAt(threadId, yield* Clock.currentTimeMillis);
        yield* markReached(threadId);
        yield* Ref.update(attemptsRef, (map) => {
          if (!map.has(botKey)) return map;
          const next = new Map(map);
          next.delete(botKey);
          return next;
        });
        // The work was stopped in the bot, or the bot is gone: nobody leads
        // this chat any more, so it is the person's again.
        if (closed) {
          yield* deps.host.reply(threadId, {
            bot_id: botId,
            action: "release",
            reason: "The bot no longer leads this chat.",
          });
        }
      });

    const failed = (input: {
      readonly botKey: string;
      readonly threadId: string;
      readonly event: ReturnType<typeof buildBotThreadEvent>;
      readonly outcome: "soon" | "again" | "refused";
    }) =>
      Effect.gen(function* () {
        const { botKey, threadId, event, outcome } = input;
        const attempts = ((yield* Ref.get(attemptsRef)).get(botKey)?.attempts ?? 0) + 1;
        const nowMs = yield* Clock.currentTimeMillis;
        const enough = attempts >= (outcome === "soon" ? SOON_RETRIES : MAX_RETRIES);
        const delayMs =
          outcome === "soon" && !enough
            ? Math.min(SOON_MS, retryBaseMs * attempts)
            : Math.min(RETRY_MAX_MS, retryBaseMs * 2 ** Math.min(attempts - 1, 20));
        // What the service won't take is not sent for ever; a line that is down comes back.
        const nextRetryAtMs =
          outcome === "refused" && enough ? Number.POSITIVE_INFINITY : nowMs + delayMs;
        yield* Ref.update(attemptsRef, (map) => {
          const next = new Map(map).set(botKey, { attempts, nextRetryAtMs });
          if (next.size > ATTEMPTS_CAP) {
            const oldest = next.keys().next().value;
            if (oldest !== undefined) next.delete(oldest);
          }
          return next;
        });
        if (Number.isFinite(nextRetryAtMs)) yield* lookAgainAt(threadId, nextRetryAtMs);
        if (!enough || !(yield* markUnreached(threadId))) return;
        yield* Effect.logWarning("bot-handed: the bot can't be told, the chat asks itself").pipe(
          Effect.annotateLogs({
            botId: event.bot_id,
            threadId,
            eventType: event.event_type,
            attempts,
          }),
        );
      });

    /** Sent until the bot has it, one at a time, always under the same id: the bot does it once. */
    const tell = (input: {
      readonly botKey: string;
      readonly threadId: string;
      readonly event: Omit<BuildBotThreadEventInput, "eventId">;
      readonly nowMs: number;
    }) =>
      Effect.gen(function* () {
        const { botKey, threadId } = input;
        if ((yield* Ref.get(inFlightRef)).has(botKey)) return;
        const attempt = (yield* Ref.get(attemptsRef)).get(botKey);
        if (attempt !== undefined && input.nowMs < attempt.nextRetryAtMs) return;
        const event = buildBotThreadEvent({ ...input.event, eventId: botEventIdOf(botKey) });
        yield* Ref.update(inFlightRef, (set) => new Set(set).add(botKey));
        yield* Effect.forkScoped(
          Effect.gen(function* () {
            const outcome = yield* post(event);
            yield* outcome === "sent" || outcome === "closed"
              ? delivered(botKey, threadId, event.bot_id, outcome === "closed")
              : failed({ botKey, threadId, event, outcome });
          }).pipe(
            Effect.ensuring(
              Ref.update(inFlightRef, (set) => {
                if (!set.has(botKey)) return set;
                const next = new Set(set);
                next.delete(botKey);
                return next;
              }),
            ),
          ),
        );
      });

    const aboutChat = (shell: BotShell, nowMs: number) =>
      Effect.gen(function* () {
        const { boxId, computerId } = yield* identity;
        return {
          botId: shell.handler.botId,
          threadId: shell.id,
          mode: shell.handler.mode ?? "takeover",
          attachedTaskId: shell.handler.attachedTaskId ?? null,
          computerId,
          boxId,
          title: shell.title,
          projectName: yield* projectNameOf(shell.projectId),
          timestamp: new Date(nowMs).toISOString(),
        } satisfies Partial<BuildBotThreadEventInput>;
      });

    /**
     * Requests the bot was told of and that wait no longer — allowed in the
     * bot's chat, answered in this one, taken back: its card closes and its
     * work goes on. A chat at work waits for no limit either.
     *
     * True while the bot has not heard it yet: how the step ended is told after
     * that, or "its request is over, it goes on" would come on top of "it stopped".
     */
    const tellResolved = (input: {
      readonly shell: BotShell;
      readonly sentKeys: ReadonlySet<string>;
      readonly working: boolean;
      readonly nowMs: number;
    }) =>
      Effect.gen(function* () {
        const { shell, nowMs } = input;
        const open = openBotRequests(input.sentKeys, shell.handler.botId, shell.id).filter(
          (request) => input.working || request.kind !== "limit",
        );
        if (open.length === 0) return false;
        const activities = yield* activitiesOf(shell.id);
        if (activities === null) return false;
        let untold = false;
        for (const request of open) {
          const resolvedRequest =
            request.kind === "limit"
              ? ({ request_id: "limit", kind: "question" } as const)
              : resolvedRequestOf(activities, request.requestId, request.kind);
          if (resolvedRequest === null) continue;
          yield* tell({
            botKey: request.resolvedKey,
            threadId: shell.id,
            event: {
              ...(yield* aboutChat(shell, nowMs)),
              eventType: "human_resumed",
              resolvedRequest,
            },
            nowMs,
          });
          // What the service never takes holds nothing up.
          const next = (yield* Ref.get(attemptsRef)).get(request.resolvedKey)?.nextRetryAtMs;
          if (next !== Number.POSITIVE_INFINITY) untold = true;
        }
        return untold;
      });

    /** What an agent asked before a restart took it: no answer can reach it, so it is taken back. */
    const dropLost = (threadId: ThreadId, nowMs: number) =>
      Effect.gen(function* () {
        if (deps.agentSince === null) return false;
        const lost = lostRequests(
          (yield* activitiesOf(threadId)) ?? [],
          yield* deps.agentSince(threadId),
        ).filter((request) => !dropped.has(request.requestId));
        for (const request of lost) dropped.add(request.requestId);
        const createdAt = new Date(nowMs).toISOString();
        yield* Effect.forEach(lost, ({ requestId, kind }) =>
          deps
            .dispatch({
              type: "thread.activity.append",
              commandId: CommandId.make(`bot-handed:lost:${requestId}`),
              threadId,
              activity: {
                id: EventId.make(crypto.randomUUID()),
                tone: "info",
                kind: kind === "approval" ? "approval.resolved" : "user-input.resolved",
                summary: "Uno Work restarted, the question is gone",
                payload: {
                  requestId,
                  ...(kind === "approval" ? { decision: "cancel" } : { answers: {} }),
                },
                turnId: null,
                createdAt,
              },
              createdAt,
            })
            .pipe(Effect.ignore),
        );
        return lost.length > 0;
      });

    /** What the bot may do about a limit. `chat` is the led one, or one it has started. */
    const limitOf = (root: BotShell, chat: OrchestrationThreadShell) =>
      Effect.gen(function* () {
        const driver = chat.session?.providerName ?? null;
        const harness = harnessOfDriver(driver);
        if (driver === null || harness === null || deps.providers === null) return undefined;
        const canMove =
          root.handler.mode !== "drain_and_close" &&
          !couldNotMove(chat.id, chat.latestTurn?.turnId ?? null) &&
          canGoElsewhere(driver, yield* deps.providers);
        const byPerson =
          canMove && deps.chosenByPerson !== null && (yield* deps.chosenByPerson(chat));
        return {
          can_move: canMove,
          harness,
          model: chat.modelSelection.model,
          ...(byPerson ? { by_person: true } : {}),
          ...(chat.id === root.id ? {} : { chat: chat.id, chat_title: chat.title }),
        } satisfies BotThreadLimit;
      });

    const sawAtWork = (shell: OrchestrationThreadShell, atMs: number) => {
      const turnId = shell.session?.activeTurnId ?? null;
      return turnId === null
        ? Effect.void
        : Ref.update(atWorkRef, (map) => new Map(map).set(shell.id, { turnId, atMs }));
    };

    /**
     * The step with the time it really ended. Its row takes the end of its
     * first words where the folder is not under git, and the step may go on for
     * long after them: one that was running when the bot got the chat would
     * look over before that, and the bot would never hear of its end.
     */
    const endedTurnOf = (chatId: string, { verdict, reply }: SettledProbe) =>
      Effect.gen(function* () {
        const { turn } = verdict;
        if (turn === null || turn.completedAt === null) return turn;
        const seen = (yield* Ref.get(atWorkRef)).get(chatId);
        const endedMs = Math.max(
          Date.parse(turn.completedAt),
          Date.parse(reply?.updatedAt ?? "") || 0,
          seen?.turnId === turn.turnId ? seen.atMs : 0,
        );
        return { ...turn, completedAt: new Date(endedMs).toISOString() };
      });

    /**
     * A chat that one led by a bot has started stands at its limit: the bot can
     * send it on with another subscription before its starter is told that it
     * failed (chatPush.ts holds that back for a minute). Only when it can be
     * moved: otherwise its starter hears of it, as ever.
     */
    const lookAtStarted = (input: {
      readonly shell: OrchestrationThreadShell;
      readonly settled: SettledProbe;
      readonly sentKeys: ReadonlySet<string>;
      readonly nowMs: number;
    }) =>
      Effect.gen(function* () {
        const { shell, settled, nowMs } = input;
        const limitLine = limitLineOf(settled);
        const turn = yield* endedTurnOf(shell.id, settled);
        if (limitLine === undefined || turn === null || shell.controller !== "agent") return;
        const above = yield* startersOf(projections, shell);
        const root = above.find(botLeads);
        if (root === undefined || !isWithinReach(shell, above, root.id)) return;
        const resumeAt = pendingPlanResume((yield* activitiesOf(shell.id)) ?? [])?.resumeAt;
        // It stopped before the bot had the work, and nothing goes on by itself there: left as it is.
        if (resumeAt === undefined && (turn.completedAt ?? "") < root.handler.handedAt) return;
        const settlesAt = Date.parse(turn.completedAt ?? "") + LIMIT_SETTLE_MS;
        if (resumeAt === undefined && nowMs < settlesAt) {
          yield* lookAgainAt(shell.id, settlesAt);
          return;
        }
        const stays = couldNotMove(shell.id, turn.turnId);
        const botKey = `bot:${root.handler.botId}|${root.id}|${turn.turnId}|error|${LIMIT_KEY}${shell.id}${stays ? " stays" : ""}`;
        if (input.sentKeys.has(botKey)) return;
        const limit = yield* limitOf(root, shell);
        // Nobody else here could take it, and the bot was not told otherwise.
        if (limit === undefined || (!limit.can_move && !stays)) return;
        const turns = yield* deps.turnRepository
          .listByThreadId({ threadId: shell.id })
          .pipe(Effect.orElseSucceed(() => []));
        yield* tell({
          botKey,
          threadId: shell.id,
          event: {
            ...(yield* aboutChat(root, nowMs)),
            eventType: "error",
            lastAssistantText: null,
            errorMessage: limitLine,
            resumeAt,
            limit,
            turnCount: turns.length,
          },
          nowMs,
        });
      });

    /** One look at a chat a bot leads: what is new there goes to the bot, once. */
    const lookAt = (input: {
      readonly shell: BotShell;
      readonly settled: SettledProbe;
      readonly since: string;
      readonly sentKeys: ReadonlySet<string>;
      /** The turn the person stopped last in this chat. */
      readonly stoppedTurn?: string | undefined;
      /** How the chats it has started are doing. */
      readonly started: Effect.Effect<StartedChats>;
      /** The bot doesn't know yet that a request of this chat is over. */
      readonly untold: boolean;
      readonly nowMs: number;
    }) =>
      Effect.gen(function* () {
        const { shell, settled, since, nowMs } = input;
        const { verdict } = settled;
        const turn = yield* endedTurnOf(shell.id, settled);
        const { session } = shell;
        if (isRestartCutOffError(session?.lastError)) {
          const sentOnBy = Date.parse(session?.updatedAt ?? "") + RESTART_SETTLE_MS;
          if (nowMs < sentOnBy) {
            yield* lookAgainAt(shell.id, sentOnBy);
            return;
          }
        }
        if (verdict.status === "needs_user" && (yield* dropLost(shell.id, nowMs))) {
          yield* lookAgainAt(shell.id, nowMs);
          return;
        }
        if (input.untold) {
          yield* lookAgainAt(shell.id, nowMs + Math.min(RESOLVED_FIRST_MS, retryBaseMs));
          return;
        }
        // The row of a stopped step may read "completed" or "error" a moment later: Stop counts.
        const byPerson = turn !== null && input.stoppedTurn === turn.turnId;
        if (verdict.status === "interrupted" || (byPerson && verdict.status !== "needs_user")) {
          const endedAt = turn?.completedAt ?? since;
          // Stopped before the bot had it: the bot was told so when it took the chat.
          if (turn === null || endedAt < since) return;
          const settlesAt = Date.parse(endedAt) + STOP_SETTLE_MS;
          if (nowMs < settlesAt) {
            yield* lookAgainAt(shell.id, settlesAt);
            return;
          }
          const botKey = `bot:${shell.handler.botId}|${shell.id}|${turn.turnId}|error|stopped`;
          if (input.sentKeys.has(botKey)) return;
          yield* tell({
            botKey,
            threadId: shell.id,
            event: {
              ...(yield* aboutChat(shell, nowMs)),
              eventType: "error",
              lastAssistantText: settled.reply?.text ?? null,
              errorMessage: byPerson ? STOPPED_BY_PERSON : STOPPED,
            },
            nowMs,
          });
          return;
        }
        const limitLine = limitLineOf(settled);
        const eventType =
          limitLine || verdict.status === "error"
            ? "error"
            : verdict.status === "completed"
              ? turn !== null &&
                (turn.requestedAt >= since ||
                  (turn.completedAt !== null && turn.completedAt >= since))
                ? "turn_completed"
                : null
              : verdict.status !== "needs_user"
                ? null
                : shell.hasPendingApprovals || settled.pendingApprovals.length > 0
                  ? "approval_required"
                  : shell.hasPendingUserInput
                    ? "waiting_user_input"
                    : null;
        if (eventType === null) return;
        const wordsBy = Date.parse(turn?.completedAt ?? "") + LAST_WORDS_SETTLE_MS;
        if (eventType === "turn_completed" && nowMs < wordsBy) {
          yield* lookAgainAt(shell.id, wordsBy);
          return;
        }
        const needsPerson = eventType === "turn_completed" ? needsPersonOf(shell) : undefined;
        const started = eventType === "turn_completed" ? yield* input.started : NOTHING_STARTED;
        const { stands } = started;
        const waitsYet = nowMs - (Date.parse(turn?.completedAt ?? "") || nowMs) < GOES_ON_WAIT_MS;
        const goesOn =
          started.works ||
          (eventType === "turn_completed" && (shell.backgroundWork?.count ?? 0) > 0 && waitsYet);
        const turnId = turn?.turnId ?? undefined;
        if (goesOn) {
          yield* Ref.update(goesOnRef, (map) =>
            new Map(map).set(shell.id, { turnId, atMs: nowMs }),
          );
        }
        if (
          eventType === "turn_completed" &&
          needsPerson === undefined &&
          stands.length === 0 &&
          !asksSomething(settled.reply?.text)
        ) {
          const seen = (yield* Ref.get(goesOnRef)).get(shell.id);
          // It has woken since: that turn is the news.
          const wakesBy = seen?.turnId === turnId ? (seen?.atMs ?? 0) + wakesWithinMs : 0;
          if (waitsYet && (goesOn || nowMs < wakesBy)) {
            yield* lookAgainAt(shell.id, goesOn ? nowMs + goesOnLookMs : wakesBy);
            return;
          }
        }
        const activities = (yield* activitiesOf(shell.id)) ?? [];
        const userInputRequest =
          eventType === "waiting_user_input"
            ? extractPendingUserInputRequest(activities)
            : undefined;
        const approvalRequest =
          eventType === "approval_required"
            ? extractPendingApprovalRequest(activities, settled.pendingApprovals)
            : undefined;
        const errorMessage = eventType === "error" ? (limitLine ?? verdict.error ?? "error") : null;
        const resumeAt = limitLine ? pendingPlanResume(activities)?.resumeAt : undefined;
        // The limit was hit just now: when the chat goes on is known in a moment.
        const settlesAt = Date.parse(turn?.completedAt ?? "") + LIMIT_SETTLE_MS;
        if (limitLine && resumeAt === undefined && nowMs < settlesAt) {
          yield* lookAgainAt(shell.id, settlesAt);
          return;
        }
        const request = userInputRequest
          ? botQuestionKey(userInputRequest.request_id, answeredSoFar(userInputRequest.request_id))
          : (approvalRequest?.request_id ??
            (limitLine
              ? LIMIT_KEY +
                (resumeAt ?? "") +
                (couldNotMove(shell.id, turnId ?? null) ? " stays" : "")
              : (errorMessage ?? "none").slice(0, 64)));
        const stem = `bot:${shell.handler.botId}|${shell.id}|${turn?.turnId ?? since}|${eventType}|`;
        const botKey = `${stem}${stands.length === 0 ? request : standsKey(stands)}`;
        if (input.sentKeys.has(botKey)) return;
        // Told with what stood then; that it stands no more wakes the chat, and its next turn is the news.
        if (
          eventType === "turn_completed" &&
          stands.length === 0 &&
          [...input.sentKeys].some((key) => key.startsWith(stem))
        ) {
          return;
        }
        const turns = yield* deps.turnRepository
          .listByThreadId({ threadId: shell.id })
          .pipe(Effect.orElseSucceed(() => []));
        yield* tell({
          botKey,
          threadId: shell.id,
          event: {
            ...(yield* aboutChat(shell, nowMs)),
            eventType,
            lastAssistantText: settled.reply?.text ?? null,
            userInputRequest,
            approvalRequest,
            errorMessage,
            resumeAt,
            limit: limitLine ? yield* limitOf(shell, shell) : undefined,
            needsPerson,
            workGoesOn: goesOn,
            stands,
            turnCount: turns.length,
          },
          nowMs,
        });
      });

    /** Is a chat to be looked at again because of its bot? Asked once per time set. */
    const isDue = (threadId: string, nowMs: number) =>
      Ref.modify(dueRef, (map) => {
        const at = map.get(threadId);
        if (at === undefined || nowMs < at) return [false, map];
        const next = new Map(map);
        next.delete(threadId);
        return [true, next];
      });

    /** Chats nobody watches any more are forgotten. */
    const keepOnly = (watched: ReadonlySet<string>) =>
      Effect.gen(function* () {
        yield* Ref.update(dueRef, (map) =>
          [...map.keys()].every((id) => watched.has(id))
            ? map
            : new Map([...map].filter(([id]) => watched.has(id))),
        );
        yield* Ref.update(goesOnRef, (map) =>
          [...map.keys()].every((id) => watched.has(id))
            ? map
            : new Map([...map].filter(([id]) => watched.has(id))),
        );
        yield* Ref.update(atWorkRef, (map) =>
          [...map.keys()].every((id) => watched.has(id))
            ? map
            : new Map([...map].filter(([id]) => watched.has(id))),
        );
        yield* Ref.update(unreachedRef, (set) =>
          [...set].every((id) => watched.has(id))
            ? set
            : new Set([...set].filter((id) => watched.has(id))),
        );
      });

    /** What this chat asks of the person, its bot shows them: the chat itself stays quiet. */
    const asksFor = (threadId: ThreadId) =>
      Effect.gen(function* () {
        if ((yield* Ref.get(unreachedRef)).has(threadId)) return false;
        const shell = yield* projections
          .getThreadShellById(threadId)
          .pipe(Effect.orElseSucceed(() => Option.none()));
        return Option.isSome(shell) && botLeads(shell.value);
      });

    return {
      identity,
      projectNameOf,
      tellInPassing,
      tellResolved,
      sawAtWork,
      lookAt,
      lookAtStarted,
      isDue,
      keepOnly,
      asksFor,
      /** Chats whose bot could not be told of what they ask. */
      unreached: Stream.fromPubSub(unreachedNews),
    };
  });
