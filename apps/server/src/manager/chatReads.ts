/**
 * A chat read a chat it started itself (`chat_status`): that outcome is not
 * told to it again. Only what it really saw counts: "running" silences
 * nothing, even when the turn ends a moment later, and a later turn's outcome
 * is still told.
 *
 * @module manager/chatReads
 */
import type {
  ManagerRemoteChatStatus,
  OrchestrationThreadShell,
  ThreadId,
} from "@t3tools/contracts";
import { Clock, Effect } from "effect";

import type { RemoteComputersServiceShape } from "../remoteComputers/RemoteComputers.ts";
import {
  noticeFromProbe,
  noticeFromRemoteStatus,
  WORK_ENDED,
  type PushNotice,
  type PushState,
  type PushWatch,
} from "./assistantPush.ts";
import { awaitsChats, dropReadNotices, settleChatWatch } from "./chatPush.ts";
import type { makeThreadSettlementProbe, SettledProbe } from "./threadSettlement.ts";

type ThreadSettlementProbe = Effect.Success<typeof makeThreadSettlementProbe>["probe"];

/** How a chat of this computer stood when it was read. */
export interface ChatOutcomeSeen {
  readonly at: string;
  /** Null: its turn runs. */
  readonly settled: SettledProbe | null;
  /** Its turn ended, but work or chats it started still run. */
  readonly stillWorking: boolean;
}

export interface ChatReadInput {
  readonly threadId: string;
  readonly conversationThreadId: string;
  readonly seen:
    | ChatOutcomeSeen
    /** What the other computer answered to a question asked at `at`. */
    | { readonly at: string; readonly remoteStatus: ManagerRemoteChatStatus };
}

/** What was seen, as the notice it would make for that watch. */
const noticeOf = (
  watch: PushWatch,
  { threadId, seen }: ChatReadInput,
  sentKeys: ReadonlySet<string>,
  nowMs: number,
) =>
  "remoteStatus" in seen
    ? noticeFromRemoteStatus({ watch, status: seen.remoteStatus, sentKeys, nowMs })
    : seen.settled === null
      ? null
      : noticeFromProbe({
          watch,
          probe: seen.settled,
          title: threadId,
          project: null,
          sentKeys,
          nowMs,
          stillWorking: seen.stillWorking,
        });

/** Does a waiting notice say what was seen: the same turn, ended the same way? */
const saysTheSame = (notice: PushNotice, input: ChatReadInput, nowMs: number): boolean => {
  if (notice.since === undefined) return false;
  const watch: PushWatch = {
    threadId: notice.threadId,
    assistantProjectId: notice.assistantProjectId,
    conversationThreadId: notice.conversationThreadId,
    via: notice.via,
    since: notice.since,
    startedAt: notice.since,
    chat: true,
    ...("remoteStatus" in input.seen
      ? { remote: { boxId: 0, computerName: notice.computer ?? "" } }
      : {}),
  };
  const seen = noticeOf(watch, input, new Set(), nowMs)?.notice;
  if (seen === undefined) return false;
  return (
    notice.key === seen.key ||
    // Seen with nothing left running: that its work is over was seen too.
    (seen.stillWorking !== true && notice.key === `${seen.key}|${WORK_ENDED}`)
  );
};

/** The read is dealt with in the state; pure. */
export const applyChatRead = (
  before: PushState,
  input: ChatReadInput,
  nowMs: number,
): PushState => {
  const { seen } = input;
  const over =
    "remoteStatus" in seen ? seen.remoteStatus.state !== "running" : seen.settled !== null;
  if (!over) return before;
  let state = dropReadNotices(before, {
    ...input,
    seenAt: seen.at,
    isSeen: (notice) => saysTheSame(notice, input, nowMs),
  });
  const watch = state.watches.find(
    (entry) =>
      entry.threadId === input.threadId &&
      entry.conversationThreadId === input.conversationThreadId &&
      entry.chat === true &&
      // Asked again since: what it saw is the answer to the earlier ask.
      entry.since <= seen.at,
  );
  if (watch === undefined) return state;
  const result = noticeOf(watch, input, new Set(state.sentKeys), nowMs);
  if (result !== null) state = settleChatWatch(state, watch, result, { nowMs, silent: true });
  return state;
};

export const makeChatReads = (deps: {
  readonly remotes: RemoteComputersServiceShape | null;
  readonly getState: Effect.Effect<PushState>;
  readonly commit: (state: PushState) => Effect.Effect<void>;
  /** The push's state lock. */
  readonly exclusive: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  readonly shellOf: (threadId: string) => Effect.Effect<OrchestrationThreadShell | null>;
  readonly probe: ThreadSettlementProbe;
}) => {
  const outcomeOf = (threadId: ThreadId): Effect.Effect<ChatOutcomeSeen | null> =>
    Effect.gen(function* () {
      const at = new Date(yield* Clock.currentTimeMillis).toISOString();
      const settled = yield* deps.probe(threadId);
      const shell = yield* deps.shellOf(threadId);
      return {
        at,
        settled,
        stillWorking:
          (shell?.backgroundWork ?? null) !== null || awaitsChats(yield* deps.getState, threadId),
      };
    }).pipe(Effect.orElseSucceed(() => null));

  const noteRead = (input: ChatReadInput): Effect.Effect<void> =>
    Effect.gen(function* () {
      const nowMs = yield* Clock.currentTimeMillis;
      if ("remoteStatus" in input.seen && deps.remotes !== null) {
        yield* deps.remotes.noteStatus(input.threadId, input.seen.remoteStatus);
      }
      yield* deps.exclusive(
        Effect.gen(function* () {
          const before = yield* deps.getState;
          const next = applyChatRead(before, input, nowMs);
          if (next !== before) yield* deps.commit(next);
        }),
      );
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("chat push: a read chat was not noted").pipe(
          Effect.annotateLogs({ threadId: input.threadId, cause }),
        ),
      ),
    );

  return { outcomeOf, noteRead };
};
