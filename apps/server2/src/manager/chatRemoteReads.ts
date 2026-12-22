/**
 * When a chat on another computer is read for the chat that started it
 * (`remoteWatches.ts` runs the reads).
 *
 * What a read costs:
 *
 * - **The computer.** Pairing through the console wakes a sleeping one, starts
 *   one they turned off, and counts as use. A read over the session we already
 *   have (30 days) doesn't: it goes to the computer's own address, past the
 *   console; the daemon there counts connected clients, turns and commands,
 *   not requests (`economy/economyReport.ts`). So an awake economy computer
 *   that is read every few minutes falls asleep when it would anyway. Asleep,
 *   any request wakes it.
 * - **The console.** The account's computer list is not free: one refresh is
 *   two requests (`/auth/me`, `/api/v1/boxes`). All chats are looked at on one
 *   grid of time, so they share a refresh however many they are.
 *
 * So:
 *
 * - **Off** (stopped, suspended, archived…): never read; it goes on once the
 *   person starts it. **Gone** from the account: told once, the watch ends.
 * - **Asleep**: nothing runs on a computer that sleeps (economy waits for the
 *   turn to end), so an outcome still owed is there to be read. Read once.
 *   That it is up afterwards is our doing and no reason to read again; that
 *   it was used since the last read is (someone answered, a plan was reset),
 *   see {@link missedUse}. A chat's computer is woken
 *   {@link CHAT_REMOTE_MAX_WAKES} times at most between two asks.
 * - **Awake**: often while its turn runs, or while chats and work it started
 *   go on; once nothing runs there and that is told ("at rest"), every
 *   {@link CHAT_REMOTE_REST_MS}: the person's answer to a question, or a
 *   plan's reset, starts the turn whose end is owed.
 *
 * @module manager/chatRemoteReads
 */
import { CHAT_TROUBLE_HOLD_MS } from "./chatPush.ts";
import { remotePollEveryMs, type PushState, type PushWatch } from "./assistantPush.ts";

/**
 * A chat at rest is read this often while its computer is up. Below the
 * shortest time an idle economy computer waits before it sleeps (5 minutes on
 * the trial, 10 on plans), so a turn that ends there is seen before that.
 */
export const CHAT_REMOTE_REST_MS = 3 * 60_000;
/** A computer that doesn't answer is asked at least this often: asking pairs, which keeps it up. */
export const CHAT_REMOTE_RETRY_MAX_MS = 60 * 60_000;
/** ...and one an assistant's hand-off runs on, at least this often: it is waited for 12 h only. */
export const ASSISTANT_REMOTE_RETRY_MAX_MS = 15 * 60_000;
/** One chat's reads wake its computer at most this many times between two asks. */
export const CHAT_REMOTE_MAX_WAKES = 3;
/** A chat with no turn at all this long after the ask is at rest, not about to start. */
const CHAT_REMOTE_IDLE_MS = 5 * 60_000;

/** The mark "at rest" is written down again once it is this old (the state file is one file). */
const REST_MARK_MS = 10 * 60_000;
/** Use this shortly after our read may be the read itself: a wake is written down a minute late. */
const OWN_WAKE_MS = 2 * 60_000;
/** ...and with no wake, only the two clocks differ. */
const CLOCK_SKEW_MS = 30_000;
/** With no "last used" in the list: unread this long, the computer may have been used and slept again. */
const CHAT_REMOTE_UNSEEN_MS = 2 * CHAT_REMOTE_REST_MS + 60_000;

/**
 * What the account's list says of a computer; `unknown`: no list, or it is
 * starting; `gone`: a good list without it (deleted, another account).
 */
export type ComputerPower = "awake" | "asleep" | "off" | "gone" | "unknown";

export interface ComputerSeen {
  readonly power: ComputerPower;
  /** When it was last used, by the console; null: the console doesn't say. */
  readonly lastActiveAt: string | null;
}

/** The account's computers as the console listed them. */
export interface ComputersSeen {
  /** False: no list right now (an error, an empty answer, not signed in). */
  readonly known: boolean;
  readonly of: (boxId: number) => ComputerSeen;
}

export const NO_COMPUTERS_SEEN: ComputersSeen = {
  known: false,
  of: () => ({ power: "unknown", lastActiveAt: null }),
};

const POWER_OF: Readonly<Record<string, ComputerPower>> = {
  running: "awake",
  active: "awake",
  on: "awake",
  sleeping: "asleep",
  paused_ram: "asleep",
  provisioning: "unknown",
  starting: "unknown",
};

/** Of a computer's status in the list; a word not known here is not woken either. */
export const computerPowerOf = (status: string): ComputerPower =>
  POWER_OF[status.trim().toLowerCase()] ?? "off";

const toMs = (iso: string | null | undefined): number => {
  const ms = iso ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(ms) ? ms : 0;
};

/** How long to leave a computer (or a chat it refuses) alone after `failures` in a row. */
export const remoteRetryMs = (
  everyMs: number,
  failures: number,
  maxMs: number = CHAT_REMOTE_RETRY_MAX_MS,
): number => Math.min(Math.max(everyMs, maxMs), everyMs * 2 ** Math.min(Math.max(0, failures), 10));

/** The step a chat is looked at with, while its computer answers. */
export const remoteStepMs = (
  watch: PushWatch,
  nowMs: number,
  /** Trouble seen there, not told yet (it must hold). */
  troublePending: boolean,
): number => {
  if (watch.chat !== true) return remotePollEveryMs(nowMs - toMs(watch.startedAt));
  // Work asked for again is young again.
  const every = remotePollEveryMs(nowMs - toMs(watch.since));
  if (troublePending) return Math.min(every, CHAT_TROUBLE_HOLD_MS / 2);
  return watch.restAt !== undefined ? Math.max(every, CHAT_REMOTE_REST_MS) : every;
};

/**
 * Is it time to look at the chat? The steps are cells of one grid (each step
 * divides the next), so chats of any age come due together and share one
 * refresh of the console's list. `phaseMs` is this daemon's own shift: the
 * daemons of all people must not ask in the same second.
 */
export const remoteReadDue = (input: {
  readonly watch: PushWatch;
  readonly nowMs: number;
  /** The last look, 0: none since this daemon started. */
  readonly readAtMs: number;
  /** Times in a row its computer answered, but not about this chat. */
  readonly failures: number;
  readonly troublePending: boolean;
  readonly phaseMs: number;
}): boolean => {
  const { nowMs, readAtMs, phaseMs } = input;
  const step = remoteStepMs(input.watch, nowMs, input.troublePending);
  if (input.failures > 0) return nowMs - readAtMs >= remoteRetryMs(step, input.failures);
  return Math.floor((nowMs - phaseMs) / step) > Math.floor((readAtMs - phaseMs) / step);
};

/**
 * A sleeping computer was used since the chat was last read there: what that
 * use left behind has not been seen. The console's "last used" says it; where
 * it doesn't, only a longer time without reads can hide it (this computer was
 * off), and only until the computer is once seen asleep.
 */
export const missedUse = (input: {
  readonly watch: PushWatch;
  readonly seen: ComputerSeen;
  readonly nowMs: number;
  /** The last read that got an answer, 0: none since this daemon started. */
  readonly answeredAtMs: number;
}): boolean => {
  const { watch } = input;
  const last = Math.max(input.answeredAtMs, toMs(watch.restAt), toMs(watch.toldAt));
  if (input.seen.lastActiveAt !== null) {
    const own = watch.restWoke === true ? OWN_WAKE_MS : CLOCK_SKEW_MS;
    return toMs(input.seen.lastActiveAt) - last > own;
  }
  return watch.seenAsleep !== true && input.nowMs - last > CHAT_REMOTE_UNSEEN_MS;
};

/** May the chat be read while its computer is like that? */
export const mayReadRemote = (input: Parameters<typeof missedUse>[0]): boolean => {
  const { watch } = input;
  const { power } = input.seen;
  if (power === "off" || power === "gone") return false;
  // An assistant's hand-off (at most 12 h, one outcome) is read as before.
  if (watch.chat !== true || power === "awake") return true;
  return (
    power === "asleep" &&
    // From before this version: its computer is not woken for old news.
    watch.adopted !== true &&
    (watch.wakes ?? 0) < CHAT_REMOTE_MAX_WAKES &&
    ((watch.toldAt === undefined && watch.restAt === undefined) || missedUse(input))
  );
};

const withWatch = (
  state: PushState,
  threadId: string,
  change: (watch: PushWatch) => PushWatch,
): PushState => ({
  ...state,
  watches: state.watches.map((entry) => (entry.threadId === threadId ? change(entry) : entry)),
});

/** Before a read of a sleeping computer: the read is about to wake it. */
export const noteWake = (state: PushState, threadId: string): PushState =>
  withWatch(state, threadId, (watch) => ({ ...watch, wakes: (watch.wakes ?? 0) + 1 }));

/** Nothing runs there and what it showed is dealt with. `woke`: this read woke its computer. */
export const atRest = (
  state: PushState,
  threadId: string,
  nowMs: number,
  woke = false,
): PushState => {
  const known = state.watches.find((watch) => watch.threadId === threadId);
  if (
    known === undefined ||
    (known.restAt !== undefined &&
      nowMs - toMs(known.restAt) < REST_MARK_MS &&
      known.adopted !== true &&
      known.seenAsleep !== true &&
      (known.restWoke === true) === woke)
  ) {
    return state;
  }
  return withWatch(
    state,
    threadId,
    ({ adopted: _adopted, seenAsleep: _asleep, restWoke: _woke, ...watch }) => ({
      ...watch,
      restAt: new Date(nowMs).toISOString(),
      ...(woke ? { restWoke: true as const } : {}),
    }),
  );
};

/** A turn, or work it started, really runs there. */
export const notAtRest = (state: PushState, threadId: string): PushState =>
  state.watches.some(
    (watch) =>
      watch.threadId === threadId &&
      (watch.restAt !== undefined || watch.adopted === true || watch.seenAsleep === true),
  )
    ? withWatch(
        state,
        threadId,
        ({ restAt: _at, adopted: _adopted, seenAsleep: _asleep, restWoke: _woke, ...watch }) =>
          watch,
      )
    : state;

/** Its computer was looked at and slept (or not any more): see {@link missedUse}. */
export const noteAsleep = (state: PushState, threadId: string, asleep: boolean): PushState =>
  state.watches.some(
    (watch) => watch.threadId === threadId && (watch.seenAsleep === true) !== asleep,
  )
    ? withWatch(state, threadId, ({ seenAsleep: _asleep, ...watch }) =>
        asleep ? { ...watch, seenAsleep: true as const } : watch,
      )
    : state;

/** No turn there at all, long after it was asked for. */
export const idleForGood = (watch: PushWatch, nowMs: number): boolean =>
  nowMs - toMs(watch.since) >= CHAT_REMOTE_IDLE_MS;
