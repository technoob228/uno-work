/**
 * When a chat that waits for others is NOT woken by their outcome: the turn
 * would go against the person, or cost them for nothing. The outcome stays in
 * the outbox and goes out, with whatever else came, once nothing holds it.
 *
 * - **stopped**: they pressed Stop there, or its last turn was interrupted.
 *   Their next message lets it go on; another agent's message doesn't. A hung
 *   turn that Uno Work stopped itself is not a Stop.
 * - **settled**, **snoozed**: they marked it done or put it off (a turn would
 *   take the mark away). Their next message, taking the mark back, or the end
 *   of the time it was put off for lets it go on. Done that Uno Work set by
 *   itself (its pull request merged) holds nothing: such a chat may well wait
 *   for another one.
 * - **plan-limit**: its own AI plan is at the limit. A turn now fails and
 *   cancels the continuation waiting for the reset (`PlanResumeService`).
 * - **self-turns**: it was woken {@link CHAT_SELF_TURNS_MAX} times since the
 *   person last wrote: chats that keep waking each other end here. The person
 *   is called there, once.
 *
 * A chat that another chat started, or that the person handed to another one,
 * is led by that one, and the person may never write there: its message (that
 * one's only, and not a notice of ours) counts as the person's for Stop and for
 * own turns (`chatStarter.ts`).
 *
 * A chat that simply ended its turn to wait is none of these.
 *
 * @module manager/chatHold
 */
import {
  CommandId,
  type OrchestrationEvent,
  type OrchestrationThreadShell,
  type ThreadId,
} from "@t3tools/contracts";
import { Clock, Effect, Ref } from "effect";

import {
  isPersonOrigin,
  SESSION_REAPER_ORIGIN_COMPONENT,
  systemCommandOrigin,
} from "../orchestration/commandOrigin.ts";
import type { OrchestrationEngineShape } from "../orchestration/Services/OrchestrationEngine.ts";
import type { ProjectionTurn } from "../persistence/Services/ProjectionTurns.ts";
import type { PlanResumeRepository } from "../planResume/planResumeRepository.ts";
import { FRESH_STOP_MS, stopLineOf } from "../planResume/planResumeRules.ts";
import type { ChatHoldState, PushBatch, PushState } from "./assistantPush.ts";
import { SYSTEM_TURN_ORIGIN_COMPONENT } from "./connectorReplies.ts";

/** Turns a chat takes on others' outcomes by itself between two messages of the person. */
export const CHAT_SELF_TURNS_MAX = 30;
/** Chats remembered in each list (newest). */
const KEPT = 300;
/** What holds a chat is looked at again this often. */
const RECHECK_MS = 5_000;

export type ChatHoldReason = "stopped" | "settled" | "snoozed" | "plan-limit" | "self-turns";

const EMPTY: ChatHoldState = { stops: {}, autoSettled: {}, selfTurns: {} };

const toMs = (iso: string | null | undefined): number => {
  const ms = iso ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(ms) ? ms : 0;
};

const put = <A>(record: Readonly<Record<string, A>>, key: string, value: A | undefined) => {
  const { [key]: _before, ...others } = record;
  if (value === undefined) return others;
  return Object.fromEntries([...Object.entries(others), [key, value] as const].slice(-KEPT));
};

const change = (state: PushState, next: Partial<ChatHoldState>): PushState => ({
  ...state,
  hold: { ...EMPTY, ...state.hold, ...next },
});

/** What an event says about the person's wish for that chat. */
export const noteHoldEvent = (state: PushState, event: OrchestrationEvent): PushState => {
  const hold = state.hold ?? EMPTY;
  const { origin } = event.metadata;
  const byPerson = isPersonOrigin(origin);
  if (event.type === "thread.turn-interrupt-requested") {
    const { threadId, turnId } = event.payload;
    if (origin?.kind === "system" && origin.component === SESSION_REAPER_ORIGIN_COMPONENT) {
      return turnId === undefined
        ? state
        : change(state, { autoStops: put(hold.autoStops ?? {}, threadId, turnId) });
    }
    return byPerson
      ? change(state, {
          stops: put(hold.stops, threadId, event.payload.createdAt),
          stoppedTurns: put(hold.stoppedTurns ?? {}, threadId, turnId),
        })
      : state;
  }
  if (event.type === "thread.settled") {
    const { threadId, settledAt } = event.payload;
    if (byPerson && hold.autoSettled[threadId] === undefined) return state;
    return change(state, {
      autoSettled: put(hold.autoSettled, threadId, byPerson ? undefined : settledAt),
    });
  }
  return state;
};

/** The chat that started or handles this one wrote there. */
export const noteStarterAsk = (state: PushState, threadId: string, at: string): PushState =>
  change(state, { starterAsks: put(state.hold?.starterAsks ?? {}, threadId, at) });

/**
 * The last message there of who leads the chat: the person (or an automation
 * they set up), or the chat that started it.
 */
const lastAsk = (shell: OrchestrationThreadShell, hold: ChatHoldState | undefined): string => {
  const persons = shell.latestPersonMessageAt ?? "";
  const starters = hold?.starterAsks?.[shell.id] ?? "";
  return toMs(starters) > toMs(persons) ? starters : persons;
};

/** What the person reads when a chat is over its limit. */
export const selfTurnsCallReason = `It went on ${CHAT_SELF_TURNS_MAX} times without you. Write here to let it continue.`;

/** The chat took a turn on others' outcomes. */
export const countSelfTurn = (state: PushState, shell: OrchestrationThreadShell): PushState => {
  const selfTurns = (state.hold ?? EMPTY).selfTurns;
  const since = lastAsk(shell, state.hold);
  const before = selfTurns[shell.id];
  const count = before !== undefined && before.since === since ? before.count + 1 : 1;
  return change(state, { selfTurns: put(selfTurns, shell.id, { since, count }) });
};

export const holdReason = (input: {
  readonly shell: OrchestrationThreadShell;
  readonly turns: ReadonlyArray<Pick<ProjectionTurn, "turnId" | "state" | "requestedAt">>;
  readonly hold: ChatHoldState | undefined;
  readonly planLimited: boolean;
  readonly nowMs: number;
}): ChatHoldReason | null => {
  const { shell } = input;
  const { stops, autoSettled, selfTurns, autoStops } = input.hold ?? EMPTY;
  const asked = lastAsk(shell, input.hold);
  const newest = input.turns
    .filter((turn) => turn.turnId !== null)
    .toSorted((a, b) => b.requestedAt.localeCompare(a.requestedAt))[0];
  const interrupted =
    newest?.state === "interrupted" && autoStops?.[shell.id] !== (newest.turnId as string);
  if (interrupted || toMs(stops[shell.id]) > toMs(asked)) return "stopped";
  if (shell.settledOverride === "settled" && autoSettled[shell.id] !== shell.settledAt) {
    return "settled";
  }
  // The time passes with no event: the mark stays until the next message.
  if (toMs(shell.snoozedUntil) > input.nowMs) return "snoozed";
  if (input.planLimited) return "plan-limit";
  const own = selfTurns[shell.id];
  return own !== undefined && own.since === asked && own.count >= CHAT_SELF_TURNS_MAX
    ? "self-turns"
    : null;
};

export interface ChatHoldDeps {
  readonly getState: Effect.Effect<PushState>;
  readonly commit: (state: PushState) => Effect.Effect<void>;
  readonly engine: Pick<OrchestrationEngineShape, "dispatch">;
  readonly shellOf: (threadId: string) => Effect.Effect<OrchestrationThreadShell | null>;
  readonly turnsOf: (threadId: ThreadId) => Effect.Effect<ReadonlyArray<ProjectionTurn>>;
  readonly planResumes: Pick<PlanResumeRepository, "pendingForThread" | "threadTail">;
}

export const makeChatHold = (deps: ChatHoldDeps) =>
  Effect.gen(function* () {
    const heldRef = yield* Ref.make<
      ReadonlyMap<string, { readonly reason: ChatHoldReason; readonly atMs: number }>
    >(new Map());

    /** Waiting for its plan's reset, or just stopped at the limit (the wait is being written). */
    const planLimited = (shell: OrchestrationThreadShell, nowMs: number) =>
      Effect.gen(function* () {
        if ((yield* deps.planResumes.pendingForThread(shell.id)) !== null) return true;
        const sessionError =
          nowMs - toMs(shell.session?.updatedAt) < FRESH_STOP_MS
            ? (shell.session?.lastError ?? null)
            : null;
        const line = stopLineOf({
          state: {
            archived: shell.archivedAt !== null,
            sessionStatus: shell.session?.status ?? null,
            activeTurnId: shell.session?.activeTurnId ?? null,
            latestTurnId: shell.latestTurn?.turnId ?? null,
            latestTurnState: shell.latestTurn?.state ?? null,
          },
          tail: yield* deps.planResumes.threadTail(shell.id),
          sessionError,
          now: nowMs,
        });
        return line !== null;
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("chat push: could not look at the plan's wait").pipe(
            Effect.annotateLogs({ threadId: shell.id, cause }),
            // Unknown: better later than a turn that cancels the wait.
            Effect.as(true),
          ),
        ),
      );

    /** Over the limit on own turns: the person hears of it, once until someone writes there. */
    const callOnce = (shell: OrchestrationThreadShell) =>
      Effect.gen(function* () {
        const state = yield* deps.getState;
        const since = lastAsk(shell, state.hold);
        const called = state.hold?.called ?? {};
        if (called[shell.id] === since) return;
        yield* deps.engine.dispatch(
          {
            type: "thread.person.call",
            commandId: CommandId.make(`chat-push:self-turns:${shell.id}:${since}`),
            threadId: shell.id,
            reason: selfTurnsCallReason,
            createdAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
          },
          { origin: systemCommandOrigin(SYSTEM_TURN_ORIGIN_COMPONENT, "own turns limit") },
        );
        yield* deps.commit(change(yield* deps.getState, { called: put(called, shell.id, since) }));
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("chat push: could not call the person").pipe(
            Effect.annotateLogs({ threadId: shell.id, cause }),
          ),
        ),
      );

    const reasonFor = (threadId: string, nowMs: number) =>
      Effect.gen(function* () {
        const held = (yield* Ref.get(heldRef)).get(threadId);
        if (held !== undefined && nowMs - held.atMs < RECHECK_MS) return held.reason;
        const shell = yield* deps.shellOf(threadId);
        // Gone: the delivery drops the notice.
        const reason =
          shell === null
            ? null
            : holdReason({
                shell,
                turns: yield* deps.turnsOf(shell.id),
                hold: (yield* deps.getState).hold,
                planLimited: yield* planLimited(shell, nowMs),
                nowMs,
              });
        if (shell !== null && reason === "self-turns") yield* callOnce(shell);
        yield* Ref.update(heldRef, (map) => {
          const next = new Map(map);
          if (reason === null) next.delete(threadId);
          else next.set(threadId, { reason, atMs: nowMs });
          return next;
        });
        if (reason !== null && reason !== held?.reason) {
          yield* Effect.logInfo("chat push: outcome held").pipe(
            Effect.annotateLogs({ conversation: threadId, reason }),
          );
        }
        return reason;
      });

    /** What of a batch may go out now: ordinary chats' outcomes wait, the rest doesn't. */
    const release = (batch: PushBatch, nowMs: number) =>
      Effect.gen(function* () {
        if (!batch.notices.some((notice) => notice.chat === true)) return batch;
        if ((yield* reasonFor(batch.conversationThreadId, nowMs)) === null) return batch;
        const notices = batch.notices.filter((notice) => notice.chat !== true);
        return notices.length === 0 ? null : { ...batch, notices };
      });

    return { release };
  });
