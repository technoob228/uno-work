/**
 * When a chat on another computer is read for the chat that started it
 * (`remoteWatches.ts` runs the reads).
 *
 * Reading may cost the person's computer: pairing through the console wakes a
 * sleeping one, starts one they turned off, and counts as use, so an economy
 * computer stays up. What the account's computer list says is free. So:
 *
 * - **Off** (stopped, suspended, archived…): never read; it goes on once the
 *   person starts it.
 * - **Asleep**: nothing runs on a computer that sleeps (economy waits for the
 *   turn to end), so an outcome still owed is there to be read. Read once.
 *   That it is up afterwards is our doing and no reason to read again. Only
 *   work asked for anew, or a turn really running there, starts this over, and
 *   a chat's computer is woken {@link CHAT_REMOTE_MAX_WAKES} times at most.
 * - **Awake**: often while its turn runs, or while chats and work it started
 *   go on (they keep the computer up themselves, and the end is still owed);
 *   once nothing runs there and that is told ("at rest"), at most hourly.
 *
 * @module manager/chatRemoteReads
 */
import { CHAT_TROUBLE_HOLD_MS } from "./chatPush.ts";
import { remotePollEveryMs, type PushState, type PushWatch } from "./assistantPush.ts";

/** A chat at rest is read at most this often, and only while its computer is up. */
export const CHAT_REMOTE_REST_MS = 60 * 60_000;
/** A computer that doesn't answer is asked at most this rarely: asking keeps it up. */
export const CHAT_REMOTE_RETRY_MAX_MS = 60 * 60_000;
/** One chat's reads wake its computer at most this many times between two asks. */
export const CHAT_REMOTE_MAX_WAKES = 3;
/** A chat with no turn at all this long after the ask is at rest, not about to start. */
const CHAT_REMOTE_IDLE_MS = 5 * 60_000;

/** What the account's list says of a computer; `unknown`: no list, or it is starting. */
export type ComputerPower = "awake" | "asleep" | "off" | "unknown";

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

/** How long to leave a computer alone after `failures` unanswered reads in a row. */
export const remoteRetryMs = (everyMs: number, failures: number): number =>
  Math.min(
    Math.max(everyMs, CHAT_REMOTE_RETRY_MAX_MS),
    everyMs * 2 ** Math.min(Math.max(0, failures), 10),
  );

/** Is it time to look at the chat (its computer's power first, which costs nothing)? */
export const remoteReadDue = (input: {
  readonly watch: PushWatch;
  readonly nowMs: number;
  /** The last look, 0: none since this daemon started. */
  readonly readAtMs: number;
  readonly failures: number;
  /** Trouble seen there, not told yet (it must hold). */
  readonly troublePending: boolean;
}): boolean => {
  const { watch, nowMs } = input;
  const since = (atMs: number) => nowMs - atMs;
  if (watch.chat !== true) {
    return since(input.readAtMs) >= remotePollEveryMs(since(toMs(watch.startedAt)));
  }
  // Work asked for again is young again.
  const every = remotePollEveryMs(since(toMs(watch.since)));
  if (input.troublePending) {
    return since(input.readAtMs) >= Math.min(every, CHAT_TROUBLE_HOLD_MS / 2);
  }
  if (watch.restAt !== undefined) {
    return since(Math.max(input.readAtMs, toMs(watch.restAt))) >= CHAT_REMOTE_REST_MS;
  }
  return since(input.readAtMs) >= remoteRetryMs(every, input.failures);
};

/** May the chat be read while its computer is like that? */
export const mayReadRemote = (watch: PushWatch, power: ComputerPower): boolean => {
  if (power === "off") return false;
  // An assistant's hand-off (at most 12 h, one outcome) is read as before.
  if (watch.chat !== true || power === "awake") return true;
  return (
    power === "asleep" &&
    // From before this version: its computer is not woken for old news.
    watch.adopted !== true &&
    watch.toldAt === undefined &&
    watch.restAt === undefined &&
    (watch.wakes ?? 0) < CHAT_REMOTE_MAX_WAKES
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

/** Nothing runs there and what it showed is dealt with. */
export const atRest = (state: PushState, threadId: string, nowMs: number): PushState =>
  withWatch(state, threadId, ({ adopted: _adopted, ...watch }) => ({
    ...watch,
    restAt: new Date(nowMs).toISOString(),
  }));

/** A turn, or work it started, really runs there. */
export const notAtRest = (state: PushState, threadId: string): PushState =>
  state.watches.some(
    (watch) =>
      watch.threadId === threadId && (watch.restAt !== undefined || watch.adopted === true),
  )
    ? withWatch(state, threadId, ({ restAt: _restAt, adopted: _adopted, ...watch }) => watch)
    : state;

/** No turn there at all, long after it was asked for. */
export const idleForGood = (watch: PushWatch, nowMs: number): boolean =>
  nowMs - toMs(watch.since) >= CHAT_REMOTE_IDLE_MS;
