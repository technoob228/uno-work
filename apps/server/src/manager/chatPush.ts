/**
 * "Your chat is done" for ordinary chats — the rules on top of
 * `manager/assistantPush.ts` (Misha 21.12: a chat on the Mac started one in
 * the cloud, ended its turn as the tool told it to, and never woke).
 *
 * A chat that starts another one (`chat_create`, here or with a `computerId`)
 * or writes into it (`chat_message`) hears how that turn ended as a new turn
 * of its own, once it is free. What differs from an assistant's hand-off:
 *
 * - **An outcome, not every turn.** A chat whose turn ended while its
 *   background work or its own chats still run may wake again by itself: that
 *   is told once, then nothing until a turn ends with nothing left running,
 *   or what it left running ends with no new turn (a server it had started).
 *   A failure goes on too — a plan limit resets, an update continues it. What
 *   follows is waited for two days from the first outcome told.
 * - **The person there.** They may write into the chat while an outcome is
 *   owed: it is still told. After that the chat is theirs: their next message
 *   ends the watch, so their turns don't wake the starter.
 * - **Already read.** An outcome the starter read itself (`chat_status`), or
 *   that the chat wrote to its starter itself (`chat_message`) right before
 *   it ended, is not told again.
 * - **Trouble must hold.** A failure, a stop or a question is told only when
 *   it is still there after {@link CHAT_TROUBLE_HOLD_MS}: a restart continues
 *   the turn, the person answers.
 * - **Other computers** are read as `chatRemoteReads.ts` says, and an outcome
 *   waits while the person has stopped or put away the starter (`chatHold.ts`).
 *
 * @module manager/chatPush
 */
import type { OutgoingRemoteChat } from "../remoteComputers/remoteChatStore.ts";
import {
  dropWatch,
  rememberSent,
  type PushNotice,
  type PushState,
  type PushWatch,
} from "./assistantPush.ts";

/** A failure, a stop or a question is told once it has held this long. */
export const CHAT_TROUBLE_HOLD_MS = 60_000;
/**
 * A chat that wrote to its starter this shortly before its turn ended has
 * reported itself. Seconds: "started, looking" a minute before the end is not
 * the result, and a result told twice costs less than one never told.
 */
export const CHAT_SELF_REPORT_MS = 15_000;
/** Chats started before this version are picked up when they are at most this old. */
export const CHAT_ADOPT_MAX_AGE_MS = 24 * 60 * 60_000;

const toMs = (iso: string | null | undefined): number => {
  const ms = iso ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(ms) ? ms : 0;
};

/**
 * An outcome of a `chat` watch is dealt with: told (into the outbox) or
 * `silent` (the starter knows it). The watch ends, or goes on for what
 * follows by itself; a question leaves the outcome owed.
 */
export const settleChatWatch = (
  state: PushState,
  watch: PushWatch,
  result: { readonly notice: PushNotice; readonly endsWatch: boolean },
  input: { readonly nowMs: number; readonly silent: boolean },
): PushState => {
  const remembered = rememberSent(state, result.notice.key);
  const working = result.notice.stillWorking === true;
  const queued =
    input.silent || (working && watch.toldWorking === true)
      ? remembered
      : { ...remembered, outbox: [...remembered.outbox, result.notice] };
  if (result.endsWatch) return dropWatch(queued, watch.threadId);
  if (result.notice.outcome === "needs_you") return queued;
  const toldAt = new Date(input.nowMs).toISOString();
  return {
    ...queued,
    watches: queued.watches.map((entry) =>
      entry.threadId === watch.threadId
        ? {
            ...entry,
            toldAt: entry.toldAt ?? toldAt,
            ...(working ? { toldWorking: true as const } : {}),
          }
        : entry,
    ),
  };
};

/** A chat on another computer runs again: its next question is news. */
export const forgetQuestion = (state: PushState, threadId: string): PushState => {
  const sentKeys = state.sentKeys.filter(
    (key) => !(key.startsWith(`${threadId}|remote:`) && key.endsWith("|needs_you|asks")),
  );
  return sentKeys.length === state.sentKeys.length ? state : { ...state, sentKeys };
};

/**
 * The starter read the chat itself, as it stood at `seenAt`: what waited in
 * the outbox about it by then is old news. A later notice stays, unless it
 * says just what was seen (`isSeen`): the push looked at the same end a moment
 * after the starter did.
 */
export const dropReadNotices = (
  state: PushState,
  input: {
    readonly threadId: string;
    readonly conversationThreadId: string;
    readonly seenAt: string;
    readonly isSeen?: (notice: PushNotice) => boolean;
  },
): PushState => {
  const outbox = state.outbox.filter(
    (notice) =>
      notice.chat !== true ||
      notice.threadId !== input.threadId ||
      notice.conversationThreadId !== input.conversationThreadId ||
      (toMs(notice.at) > toMs(input.seenAt) && input.isSeen?.(notice) !== true),
  );
  return outbox.length === state.outbox.length ? state : { ...state, outbox };
};

/** The watched chat writes to its starter itself (`chat_message`). */
export const noteWroteToStarter = (
  state: PushState,
  input: { readonly from: string; readonly to: string; readonly at: string },
): PushState => {
  const writes = (watch: PushWatch) =>
    watch.chat === true && watch.threadId === input.from && watch.conversationThreadId === input.to;
  if (!state.watches.some(writes)) return state;
  return {
    ...state,
    watches: state.watches.map((watch) =>
      writes(watch) ? { ...watch, wroteAt: input.at } : watch,
    ),
  };
};

/** Its finished turn was reported by the chat itself: written during it, right before its end. */
export const reportedItself = (
  watch: PushWatch,
  turn: { readonly requestedAt: string; readonly completedAt: string | null } | null,
): boolean => {
  if (watch.wroteAt === undefined || turn === null) return false;
  const wrote = toMs(watch.wroteAt);
  return wrote >= toMs(turn.requestedAt) && toMs(turn.completedAt) - wrote < CHAT_SELF_REPORT_MS;
};

/** Whether `threadId` itself waits for chats it started (their outcome will wake it). */
export const awaitsChats = (state: PushState, threadId: string): boolean =>
  state.watches.some(
    (watch) =>
      watch.chat === true && watch.toldAt === undefined && watch.conversationThreadId === threadId,
  ) ||
  state.outbox.some((notice) => notice.chat === true && notice.conversationThreadId === threadId);

/** The same, also after it heard of one that ended a turn with work of its own still running. */
export const leadsRunningChats = (state: PushState, threadId: string): boolean =>
  awaitsChats(state, threadId) ||
  state.watches.some(
    (watch) =>
      watch.chat === true && watch.toldWorking === true && watch.conversationThreadId === threadId,
  );

/**
 * Chats started on other computers before this version, whose outcome nobody
 * waits for: recent, never read, not watched yet. Whose chats they are is
 * checked by the caller.
 */
export const adoptableRemoteChats = (
  ledger: ReadonlyArray<OutgoingRemoteChat>,
  state: PushState,
  nowMs: number,
): ReadonlyArray<OutgoingRemoteChat> => {
  const watched = new Set(state.watches.map((watch) => watch.threadId));
  return ledger.filter(
    (entry) =>
      entry.checkedAt === null &&
      entry.state === "running" &&
      !watched.has(entry.threadId) &&
      nowMs - toMs(entry.startedAt) < CHAT_ADOPT_MAX_AGE_MS,
  );
};

/** The chat that waits is gone (deleted, archived): nothing is read or kept for it. */
export const forgetStarter = (state: PushState, conversationThreadId: string): PushState => {
  const waits = (entry: PushWatch | PushNotice) =>
    entry.conversationThreadId === conversationThreadId && entry.handed !== true;
  if (!state.watches.some(waits) && !state.outbox.some(waits)) return state;
  return {
    ...state,
    watches: state.watches.filter((watch) => !waits(watch)),
    outbox: state.outbox.filter((notice) => !waits(notice)),
  };
};
