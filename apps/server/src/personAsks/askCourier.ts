/**
 * Carries this computer's open requests to the console and the person's
 * answers back.
 *
 * - **Out.** Every open request is filed (`POST /work/asks`) under a random
 *   id of its own, kept on disk first: a daemon that dies half-way files the
 *   same request again, not a second one.
 * - **Back.** While an Allow / Decline is out there, one long-poll waits for
 *   decisions and hands them to the request's owner (the tool's card or the
 *   chat's harness).
 * - **Answered here.** {@link AskCourier.close} tells the console and returns
 *   what counts: the console's answer when the person was faster there, but a
 *   refusal from either side always wins.
 * - **One consent, one run.** Before an Allow from elsewhere runs anything it
 *   is written down here and then taken at the console, which gives it out
 *   once: a computer restored from a snapshot, or its copy, finds it used. An
 *   Allow found on filing a request again (after a restart) also has to name
 *   the person as its author, and the call must never have started here
 *   ({@link AskRuns}). This computer's own earlier Allow was used already; an
 *   Allow by nobody in particular is asked again.
 * - **The time is up.** The console gets a last look: an Allow given in time
 *   still counts. With no network for longer than that it does not: the chat
 *   hears that no answer came, and later, should there have been an Allow,
 *   that it came to nothing ({@link AskNotice}). It is used up unrun.
 * - **No feature, no network, too many requests.** The request simply stays
 *   on this computer, as before; nothing fails and nothing is logged. The
 *   network coming back files it.
 *
 * Plain promises with an injected clock, so the tests can drive it.
 *
 * @module personAsks/askCourier
 */
import { createHash, randomUUID } from "node:crypto";

import { redactOnboardingText } from "../onboarding/secretRedactor.ts";
import type { AskRun, AskRuns } from "./askRuns.ts";
import type { AskRecord, AskStore, AskToolCall } from "./askStore.ts";
import {
  isPerson,
  type AskCallProblem,
  type AskCaller,
  type AskFinalStatus,
  type AskKind,
  type AskParent,
  type AskStatus,
  type AskTelegram,
  type CreateAskBody,
  type FiledAsk,
  type PersonAsksClient,
  type SettleAskResult,
  type TakeAskResult,
} from "./consoleClient.ts";

export type AsksAvailability = "on" | "off" | "unknown";

export interface OpenAskInput {
  readonly key: string;
  readonly source: AskRecord["source"];
  readonly kind: AskKind;
  readonly threadId: string;
  readonly threadTitle: string;
  readonly title: string;
  readonly detail: string;
  readonly openPath: string | null;
  readonly parent: AskParent | null;
  readonly sentByOwnBot: boolean;
  readonly lang: "ru" | "en";
  readonly expiresAtMs: number;
  readonly call: AskToolCall | null;
}

/** Where the person can see a filed request besides this computer. */
export interface AskReach {
  readonly telegram: AskTelegram;
  readonly consoleUrl: string | null;
}

export type AskDecisionHandler = (
  ask: AskRecord,
  status: "allowed" | "declined" | "expired",
) => void;

export interface AskCourier {
  /** Does the account have this? Cached; asks the console at most once in a while. */
  readonly availability: () => Promise<AsksAvailability>;
  /** Remember the request on disk. Nothing leaves the computer yet. */
  readonly remember: (input: OpenAskInput) => Promise<void>;
  /** Start filing a remembered request (at once, or when the console answers again). */
  readonly send: (key: string, options?: { readonly sentByOwnBot?: boolean }) => Promise<void>;
  /** Where a request got to, after the first try to file it; null — only here. */
  readonly reach: (key: string, waitMs: number) => Promise<AskReach | null>;
  /**
   * The request is over on this computer. Returns the answer that counts:
   * the console's when it was given there first, else `status`; "declined"
   * whoever declined, and "withdrawn" (the call is gone) stays that. An
   * unreachable console hears about it later.
   */
  readonly close: (
    key: string,
    status: AskFinalStatus,
    options?: { readonly waitMs?: number },
  ) => Promise<AskFinalStatus>;
  readonly get: (key: string) => AskRecord | null;
  readonly list: () => ReadonlyArray<AskRecord>;
  readonly updateCall: (key: string, patch: Partial<AskToolCall>) => Promise<void>;
  /**
   * An allowed call starts now: on disk before it runs, so a restart never
   * runs it twice. False: it could not be written, and the console knows the
   * request, so running it would not be safe. `finished` once it is over.
   */
  readonly started: (key: string) => Promise<boolean>;
  readonly finished: (key: string) => Promise<void>;
  /** Calls the previous run of the daemon started and never finished (once). */
  readonly interrupted: () => Promise<ReadonlyArray<AskRun>>;
  /** The person allowed it, but that Allow must not run anything any more: why. */
  readonly inVain: (key: string) => AllowInVain | null;
  /** Who tells the chat what it has to hear apart from a decision. */
  readonly onNotice: (handler: (ask: AskRecord, notice: AskNotice) => void) => void;
  /** Who gets the decisions of a kind of requests. */
  readonly onDecision: (source: AskRecord["source"], handler: AskDecisionHandler) => void;
  /** Requests of the daemon's previous run nobody took over yet. */
  readonly leftovers: () => Promise<ReadonlyArray<AskRecord>>;
  /** The request is waiting here again: keep it filed, hand its decision over. */
  readonly adopt: (key: string) => Promise<void>;
  /** Forget a request without telling anyone. */
  readonly forget: (key: string) => Promise<void>;
  readonly stop: () => void;
}

export interface AskCourierDeps {
  readonly client: PersonAsksClient;
  readonly store: AskStore;
  readonly runs: AskRuns;
  /** This computer's sign-in, or null when it has none (then all stays local). */
  readonly caller: () => Promise<AskCaller | null>;
  readonly now?: () => number;
  /** Resolves after `ms`, or as soon as `signal` aborts. */
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  /** Ids and states only — never a request's words. */
  readonly log?: (message: string, fields: Record<string, string>) => void;
}

/**
 * Why the person's Allow runs nothing. `used`: it ran the call before, here or
 * by a copy of this computer. `missed`: it couldn't be used before the time was
 * up. `not_saved`: the run could not be written down.
 */
export type AllowInVain = "used" | "missed" | "not_saved";

/**
 * For the chat of a call nobody holds for. `only_here`: the console can't give
 * the person's Allow out, so they have to press it on this computer. The rest:
 * it came after the chat had heard that nobody answered.
 */
export type AskNotice = "only_here" | "missed" | "used";

/** What the console says became of a request. */
interface Decided {
  readonly status: AskFinalStatus;
  readonly received?: boolean;
}

const KNOWN_FOR_MS: Readonly<Record<AsksAvailability, number>> = {
  on: 10 * 60_000,
  off: 10 * 60_000,
  unknown: 30_000,
};
const OFF_RECHECK_MS = 10 * 60_000;
const BUSY_RETRY_MS = 5 * 60_000;
const FILE_BACKOFF_START_MS = 5_000;
const FILE_BACKOFF_MAX_MS = 5 * 60_000;
const POLL_BACKOFF_START_MS = 2_000;
const POLL_BACKOFF_MAX_MS = 60_000;
/** A console that answers an empty long-poll at once is not spun on. */
const FAST_EMPTY_MS = 1_000;
const FAST_EMPTY_PAUSE_MS = 5_000;
/** The console takes another try at Telegram no sooner than after a minute. */
const TELEGRAM_RETRY_MS = 65_000;
const TELEGRAM_TRIES = 5;
const REUSED_TRIES = 3;
/** How long a local answer waits for the console before it counts as is. */
export const CLOSE_WAIT_MS = 4_000;
/**
 * The same when the time is up and nobody holds for the call. A laptop that
 * slept past the deadline needs a moment to get online, and the person may
 * have allowed it in time.
 */
const LATE_EXPIRY_WAIT_MS = 60_000;

const MAX_TITLE = 200;
const MAX_THREAD_TITLE = 120;
const MAX_DETAIL = 1_500;
const MAX_OPEN_PATH = 300;
const ASK_ID = /^[A-Za-z0-9._:/@+=-]{1,200}$/;
const OPEN_PATH = /^\/([A-Za-z0-9._~%-]+(\/[A-Za-z0-9._~%-]+)*)?$/;

const backoff = (failures: number, startMs: number, maxMs: number): number =>
  Math.min(maxMs, startMs * 2 ** Math.max(0, failures - 1));

function clip(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join("")}…`;
}

/** What leaves this computer: no secrets, one line for titles, the console's lengths. */
function outgoingText(text: string, max: number): string {
  return clip(redactOnboardingText(text).text.trim(), max);
}
const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

const CUT_NOTE = {
  en: "[Cut: the full text is in the chat.]",
  ru: "[Обрезано: весь текст в чате.]",
} as const;

/** The title and the details as the person reads them elsewhere; a cut one says so. */
export function outgoingAsk(input: {
  readonly title: string;
  readonly detail: string;
  readonly lang: "ru" | "en";
}): { readonly title: string; readonly detail: string } {
  const title = redactOnboardingText(oneLine(input.title)).text.trim();
  const detail = redactOnboardingText(input.detail).text.trim();
  const cut = Array.from(title).length > MAX_TITLE || Array.from(detail).length > MAX_DETAIL;
  const note = CUT_NOTE[input.lang];
  return {
    title: clip(title, MAX_TITLE) || "A request",
    detail: cut
      ? [clip(detail, MAX_DETAIL - note.length - 1), note].filter(Boolean).join("\n")
      : detail,
  };
}

/** A refusal always wins; a call that is gone is not brought back by an Allow. */
function whatCounts(here: AskFinalStatus, there: AskFinalStatus): AskFinalStatus {
  if (here === "declined" || there === "declined") return "declined";
  return here === "withdrawn" || there === "withdrawn" ? here : there;
}

/** Tells one sign-in from another without keeping the token on disk again. */
export function callerKeyOf(caller: AskCaller): string {
  return createHash("sha256").update(caller.token).digest("hex").slice(0, 16);
}

export function askBody(ask: AskRecord): CreateAskBody {
  return {
    request_id: ask.requestId,
    kind: ask.kind,
    thread_id: ask.threadId,
    thread_title: ask.threadTitle,
    ...(ask.openPath !== null ? { open_path: ask.openPath } : {}),
    parent: ask.parent,
    title: ask.title,
    detail: ask.detail,
    sent_by_own_bot: ask.sentByOwnBot,
    lang: ask.lang,
  };
}

const defaultSleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    timer.unref();
    signal.addEventListener("abort", done);
  });

export function makeAskCourier(deps: AskCourierDeps): AskCourier {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? defaultSleep;
  const { client, store, runs } = deps;

  const asks = new Map<string, AskRecord>();
  /** Requests somebody on this computer waits for right now. */
  const live = new Set<string>();
  const handlers = new Map<AskRecord["source"], AskDecisionHandler>();
  const filing = new Set<string>();
  const again = new Set<string>();
  const alarms = new Map<string, AbortController>();
  /** Keys whose first try to file is over, one way or another. */
  const triedOnce = new Set<string>();
  const reachWaiters = new Map<string, Array<() => void>>();
  const closeWaiters = new Map<string, (status: AskFinalStatus) => void>();
  /** Of these, the ones whose answer is known or being written down right now. */
  const answering = new WeakSet<(status: AskFinalStatus) => void>();
  const stopController = new AbortController();
  let rev = 0;
  let polling = false;
  let known: { state: AsksAvailability; atMs: number; callerKey: string } | null = null;

  const whoAmI = () => deps.caller().catch(() => null);

  /** Allowed calls that run now, by key. */
  const running = new Map<string, AskRun>();
  /** Requests whose call ever started here. */
  const usedAllows = new Set<string>();
  let interrupted: ReadonlyArray<AskRun> = [];
  const inVain = new Map<string, AllowInVain>();
  /** The console can't give their Allow out: they are answered on this computer. */
  const onlyHere = new Set<string>();
  /** Nobody tells the chats yet (the daemon is starting): kept until somebody does. */
  const notices: Array<readonly [AskRecord, AskNotice]> = [];
  let onNotice: ((ask: AskRecord, notice: AskNotice) => void) | null = null;
  const notice = (ask: AskRecord, kind: AskNotice) => {
    if (onNotice === null) notices.push([ask, kind]);
    else onNotice(ask, kind);
  };
  /** Requests whose decision went to their owner (an Allow — once it was taken). */
  const handed = new Set<string>();
  /** From before a restart: the console has to say again how they stand. */
  const unconfirmed = new Set<string>();

  /** The account really has this: the console keeps the request, or would. */
  const accountHasIt = (ask: AskRecord): boolean => ask.remote !== null || known?.state === "on";

  // A call's arguments are kept only for a request that can be answered
  // elsewhere: without the feature they never touch the disk.
  const onDisk = (ask: AskRecord): AskRecord =>
    ask.call === null || ask.call.replay === null || accountHasIt(ask)
      ? ask
      : { ...ask, call: { ...ask.call, replay: null } };

  const persist = () => store.save({ rev, asks: [...asks.values()].map(onDisk) });

  const loaded: Promise<void> = Promise.all([store.load(), runs.load()]).then(([state, ran]) => {
    rev = Math.max(rev, state.rev);
    interrupted = ran.unfinished;
    for (const requestId of ran.started) usedAllows.add(requestId);
    const cutShort = new Set(ran.unfinished.map((run) => run.requestId));
    for (const kept of state.asks) {
      if (asks.has(kept.key)) continue;
      // The daemon died before the chat heard that the time was up: the request
      // comes back once more, for the console's last word or for that news.
      const unheard = kept.settle === "expired" && kept.call?.queued === true && !kept.told;
      const ask = unheard ? { ...kept, settle: null } : kept;
      // The file is older than the run: that Allow is used up.
      const used = usedAllows.has(ask.requestId) && ask.settle === null;
      if (used && !ask.tried) continue;
      const settle = cutShort.has(ask.requestId) ? "allowed" : "withdrawn";
      asks.set(ask.key, used ? { ...ask, settle } : ask);
    }
    // Answered before the restart, and the console never heard it.
    for (const ask of asks.values()) if (ask.settle !== null) file(ask.key);
  });

  const patch = (key: string, change: Partial<AskRecord>): AskRecord | null => {
    const current = asks.get(key);
    if (current === undefined) return null;
    const next = { ...current, ...change };
    asks.set(key, next);
    return next;
  };

  const drop = (key: string): Promise<void> => {
    asks.delete(key);
    live.delete(key);
    unconfirmed.delete(key);
    handed.delete(key);
    onlyHere.delete(key);
    triedOnce.delete(key);
    for (const wake of reachWaiters.get(key) ?? []) wake();
    reachWaiters.delete(key);
    alarms.get(key)?.abort();
    return persist();
  };

  const firstTryOver = (key: string) => {
    if (asks.has(key)) triedOnce.add(key);
    for (const wake of reachWaiters.get(key) ?? []) wake();
    reachWaiters.delete(key);
  };

  const learned = (state: AsksAvailability, callerKey: string) => {
    if (known?.state !== state) deps.log?.("person asks: console", { state });
    known = { state, atMs: now(), callerKey };
  };

  /** Pause one request's filing; a local answer or a stop cuts it short. */
  const pause = async (key: string, ms: number): Promise<void> => {
    const alarm = new AbortController();
    alarms.set(key, alarm);
    await sleep(ms, AbortSignal.any([alarm.signal, stopController.signal]));
    if (alarms.get(key) === alarm) alarms.delete(key);
  };

  /** The console's request is no use any more; it still waits here, under an id of its own. */
  const startOver = (key: string) => {
    unconfirmed.delete(key);
    patch(key, { remote: null, tried: false, decision: null, requestId: randomUUID() });
    void persist();
  };

  /** The Allow was used already, by this computer or its copy: it runs nothing here. */
  const usedUp = (key: string) => {
    inVain.set(key, "used");
    handOver(key, "expired");
  };

  const decided = (
    key: string,
    { status, decidedBy: by, received }: Pick<FiledAsk, "decidedBy"> & Decided,
    from: "filing" | "decisions",
  ): void => {
    const ask = asks.get(key);
    // Answered here meanwhile: the settle call brings the console's word.
    if (ask === undefined || ask.decision !== null || ask.settle !== null) return;
    if (received === true) return usedUp(key);
    // The console dropped it (a laptop signed in again).
    if (status === "withdrawn") return startOver(key);
    // Nobody can press Allow for a question remotely; it ends in the chat.
    if (ask.kind === "question") return;
    if (status === "allowed") {
      if (by === "computer" || usedAllows.has(ask.requestId)) return usedUp(key);
      const sure = isPerson(by) || (by === null && from === "decisions" && !unconfirmed.has(key));
      if (!sure) {
        if (ask.expiresAtMs <= now()) return handOver(key, "expired");
        startOver(key);
        return file(key);
      }
      patch(key, { decision: "allowed" });
      void take(key).catch(() => undefined);
      return;
    }
    handOver(key, status);
  };

  /** The person's Allow is given out once: run only what was taken here. */
  const take = async (key: string): Promise<void> => {
    // On disk first: a daemon that dies now finds the Allow still waiting for it.
    await persist();
    // New every time, never on disk: a copy of this computer must not pass for it.
    const taker = randomUUID();
    let failures = 0;
    for (;;) {
      const caller = await whoAmI();
      const ask = asks.get(key);
      if (ask?.decision !== "allowed" || ask.remote === null || stopController.signal.aborted) {
        return;
      }
      const signedInAnew = caller !== null && ask.remote.callerKey !== callerKeyOf(caller);
      const result: TakeAskResult =
        caller === null
          ? { kind: "unreachable" }
          : signedInAnew
            ? { kind: "not_found" }
            : await client.take(caller, ask.remote.id, taker);
      // Answered here meanwhile: that answer counts, and it used the Allow up.
      if (asks.get(key)?.decision !== "allowed") return;
      if (result.kind === "ok") {
        const answer = closeWaiters.get(key);
        if (answer === undefined) return handOver(key, "allowed");
        // From now on `close` waits for this, however long it takes.
        answering.add(answer);
        closeWaiters.delete(key);
        answer(await allowedAfterAll(ask));
        return drop(key);
      }
      if (result.kind === "taken") return usedUp(key);
      if (result.kind === "unsupported") return answerHereOnly(key);
      if (result.kind === "not_found") {
        // Not this sign-in's request any more: ask the person again.
        if (closeWaiters.has(key)) return finishClose(key, "expired");
        startOver(key);
        return file(key);
      }
      failures += 1;
      await pause(
        key,
        result.kind === "busy"
          ? POLL_BACKOFF_MAX_MS
          : backoff(failures, POLL_BACKOFF_START_MS, POLL_BACKOFF_MAX_MS),
      );
    }
  };

  /** No use asking again: the request goes on waiting, but only on this computer. */
  const answerHereOnly = async (key: string): Promise<void> => {
    if (closeWaiters.has(key)) {
      inVain.set(key, "missed");
      return finishClose(key, "expired");
    }
    onlyHere.add(key);
    const ask = patch(key, { remote: null, tried: false, decision: null })!;
    await persist();
    if (ask.call?.queued === true) notice(ask, "only_here");
  };

  const startRun = async (ask: AskRecord): Promise<boolean> => {
    const { requestId, key, threadId } = ask;
    const run: AskRun = { requestId, key, threadId, title: ask.call?.title ?? ask.title };
    const written = await runs.start(run);
    if (!written && accountHasIt(ask)) return false;
    running.set(key, run);
    return true;
  };

  /**
   * The time was up here, but the person had allowed it in time. When that runs
   * a call by itself, the run is written down first, like any other.
   */
  const allowedAfterAll = async (ask: AskRecord): Promise<AskFinalStatus> => {
    if (ask.call?.queued !== true || (await startRun(ask))) return "allowed";
    inVain.set(ask.key, "not_saved");
    return "expired";
  };

  const handOver = (key: string, status: "allowed" | "declined" | "expired") => {
    const next = patch(key, { decision: status })!;
    handed.add(key);
    void persist();
    deps.log?.("person asks: answered elsewhere", { ask: next.requestId, status });
    // The time was up here, and this is what the last look at the console brought.
    if (closeWaiters.has(key)) return void finishClose(key, status);
    if (live.has(key)) handlers.get(next.source)?.(next, status);
  };

  const finishClose = (key: string, status: AskFinalStatus): Promise<void> => {
    const answer = closeWaiters.get(key);
    closeWaiters.delete(key);
    if (answer !== undefined) {
      answering.add(answer);
      answer(status);
    }
    return drop(key);
  };

  /** What a request answered here comes to, once the console has spoken. */
  const settledAs = (ask: AskRecord, result: SettleAskResult): AskFinalStatus => {
    const here = ask.settle!;
    if (result.kind !== "decided") return here;
    if (result.received && here === "expired") inVain.set(ask.key, "used");
    // An Allow from elsewhere has to be taken before it counts; not by closing.
    return result.status === "allowed" ? here : whatCounts(here, result.status);
  };

  /** The time was up here, but the person had allowed it elsewhere just before. */
  const allowedInTime = (ask: AskRecord, result: SettleAskResult): boolean =>
    ask.settle === "expired" &&
    result.kind === "decided" &&
    (result.status === "allowed" || result.received) &&
    isPerson(result.decidedBy) &&
    !usedAllows.has(ask.requestId);

  const problemPause = (problem: AskCallProblem, failures: number): number =>
    problem.kind === "busy"
      ? BUSY_RETRY_MS
      : backoff(failures, FILE_BACKOFF_START_MS, FILE_BACKOFF_MAX_MS);

  const fileLoop = async (key: string): Promise<void> => {
    let failures = 0;
    let reused = 0;
    let telegramTries = 0;
    let telegramWaited = false;
    for (;;) {
      const caller = await whoAmI();
      // Read after every wait: the person may have answered meanwhile.
      const ask = asks.get(key);
      if (ask === undefined || onlyHere.has(key) || stopController.signal.aborted) return;
      const callerKey = caller === null ? null : callerKeyOf(caller);
      const filedHere = ask.remote !== null && ask.remote.callerKey === callerKey;

      if (ask.settle !== null) {
        // Never got there, or filed by a sign-in that is gone: nothing to close.
        if (caller === null || (!filedHere && (ask.remote !== null || !ask.tried))) {
          return finishClose(key, ask.settle);
        }
        if (filedHere) {
          const result = await client.settle(caller, ask.remote!.id, ask.settle);
          if (result.kind === "unreachable" || result.kind === "busy") {
            failures += 1;
            await pause(key, problemPause(result, failures));
            continue;
          }
          if (allowedInTime(ask, result)) {
            const received = result.kind === "decided" && result.received;
            if (closeWaiters.has(key) && !received) {
              patch(key, { settle: null, decision: "allowed" });
              return take(key);
            }
            if (ask.told === true) {
              notice(ask, received ? "used" : "missed");
              // The chat may ask anew: this Allow must not run anything later.
              patch(key, { settle: "withdrawn" });
              await persist();
              continue;
            }
          }
          return finishClose(key, settledAs(ask, result));
        }
      }

      if (caller === null || callerKey === null || !ASK_ID.test(ask.threadId)) {
        firstTryOver(key);
        // Filed once, signed out now: it goes on after the next sign-in.
        if (caller !== null || ask.remote === null) return;
        failures += 1;
        await pause(key, backoff(failures, FILE_BACKOFF_START_MS, FILE_BACKOFF_MAX_MS));
        continue;
      }

      const upToDate = filedHere && !unconfirmed.has(key);
      const retryTelegram =
        upToDate &&
        ask.decision === null &&
        !ask.sentByOwnBot &&
        ask.remote!.telegram === "failed" &&
        (telegramWaited || telegramTries < TELEGRAM_TRIES);
      if (upToDate && !retryTelegram) {
        firstTryOver(key);
        return;
      }
      if (retryTelegram && !telegramWaited) {
        firstTryOver(key);
        telegramTries += 1;
        telegramWaited = true;
        await pause(key, TELEGRAM_RETRY_MS * telegramTries);
        continue;
      }
      telegramWaited = false;

      const filed = patch(key, { tried: true });
      if (filed === null) return;
      const body = askBody(filed);
      await persist();
      const result = await client.create(caller, body);
      switch (result.kind) {
        case "ok": {
          failures = 0;
          learned("on", callerKey);
          unconfirmed.delete(key);
          patch(key, {
            remote: {
              id: result.ask.id,
              consoleUrl: result.ask.consoleUrl,
              telegram: result.ask.telegram,
              callerKey,
            },
          });
          await persist();
          if (result.ask.status !== "pending") {
            decided(key, { ...result.ask, status: result.ask.status }, "filing");
          }
          firstTryOver(key);
          startPolling();
          // The console had closed it: it waits only here from now on.
          if (asks.get(key)?.remote === null && asks.get(key)?.settle === null) return;
          continue;
        }
        case "reused":
          learned("on", callerKey);
          reused += 1;
          if (reused > REUSED_TRIES) {
            patch(key, { tried: false });
            firstTryOver(key);
            return;
          }
          patch(key, { requestId: randomUUID() });
          continue;
        case "refused":
        case "off": {
          learned(result.kind === "off" ? "off" : "on", callerKey);
          const closed = patch(key, { tried: false });
          firstTryOver(key);
          if (closed !== null && closed.settle !== null) return finishClose(key, closed.settle);
          return persist();
        }
        case "busy":
        case "unreachable":
          learned(result.kind === "busy" ? "on" : "unknown", callerKey);
          failures += 1;
          firstTryOver(key);
          await pause(key, problemPause(result, failures));
          continue;
      }
    }
  };

  function file(key: string): void {
    if (filing.has(key)) {
      // It may be past its last look already: once more when it ends.
      again.add(key);
      return;
    }
    filing.add(key);
    void fileLoop(key)
      .catch(() => undefined)
      .finally(() => {
        filing.delete(key);
        if (again.delete(key) && asks.has(key) && !stopController.signal.aborted) file(key);
        else firstTryOver(key);
      });
  }

  const awaited = (): ReadonlyArray<AskRecord> =>
    [...asks.values()].filter(
      (ask) =>
        live.has(ask.key) &&
        ask.kind === "approval" &&
        ask.remote !== null &&
        !unconfirmed.has(ask.key) &&
        ask.decision === null &&
        ask.settle === null,
    );

  const pollLoop = async (): Promise<void> => {
    let failures = 0;
    for (;;) {
      if (stopController.signal.aborted || awaited().length === 0) return;
      const caller = await whoAmI();
      if (caller === null) {
        // Signed out: nobody to ask for until the person signs in again.
        failures += 1;
        await sleep(
          backoff(failures, POLL_BACKOFF_START_MS, POLL_BACKOFF_MAX_MS),
          stopController.signal,
        );
        continue;
      }
      const callerKey = callerKeyOf(caller);
      // Signed in again: another computer for the console, so file anew.
      for (const ask of awaited()) if (ask.remote!.callerKey !== callerKey) file(ask.key);
      const startedAt = now();
      const result = await client.decisions(caller, rev);
      if (result.kind === "ok") {
        failures = 0;
        for (const decision of result.decisions) {
          const ask = [...asks.values()].find(
            (one) => one.requestId === decision.requestId || one.remote?.id === decision.id,
          );
          if (ask !== undefined) {
            decided(ask.key, decision, "decisions");
          }
        }
        const nothingNew = result.rev === rev;
        if (!nothingNew) {
          rev = result.rev;
          await persist();
        }
        if (nothingNew && now() - startedAt < FAST_EMPTY_MS) {
          await sleep(FAST_EMPTY_PAUSE_MS, stopController.signal);
        }
        continue;
      }
      failures += 1;
      await sleep(
        result.kind === "off"
          ? OFF_RECHECK_MS
          : result.kind === "busy"
            ? POLL_BACKOFF_MAX_MS
            : backoff(failures, POLL_BACKOFF_START_MS, POLL_BACKOFF_MAX_MS),
        stopController.signal,
      );
    }
  };

  function startPolling(): void {
    if (polling || awaited().length === 0) return;
    polling = true;
    void pollLoop()
      .catch(() => sleep(POLL_BACKOFF_MAX_MS, stopController.signal))
      .finally(() => {
        polling = false;
        if (!stopController.signal.aborted) startPolling();
      });
  }

  let probing: Promise<AsksAvailability> | null = null;

  return {
    availability: async () => {
      const caller = await whoAmI();
      if (caller === null) return "off";
      const callerKey = callerKeyOf(caller);
      if (known?.callerKey === callerKey && now() - known.atMs < KNOWN_FOR_MS[known.state]) {
        return known.state;
      }
      probing ??= client
        .probe(caller)
        .then((state) => {
          learned(state, callerKey);
          return state;
        })
        .finally(() => {
          probing = null;
        });
      return probing;
    },
    remember: async (input) => {
      await loaded;
      if (asks.has(input.key)) return;
      const { title, detail } = outgoingAsk(input);
      const openPath =
        input.openPath !== null &&
        input.openPath.length <= MAX_OPEN_PATH &&
        OPEN_PATH.test(input.openPath)
          ? input.openPath
          : null;
      asks.set(input.key, {
        key: input.key,
        source: input.source,
        requestId: randomUUID(),
        kind: input.kind,
        threadId: input.threadId,
        threadTitle: outgoingText(oneLine(input.threadTitle), MAX_THREAD_TITLE) || "Chat",
        title,
        detail,
        openPath,
        parent: input.parent !== null && ASK_ID.test(input.parent.thread_id) ? input.parent : null,
        sentByOwnBot: input.sentByOwnBot,
        lang: input.lang,
        createdAtMs: now(),
        expiresAtMs: input.expiresAtMs,
        tried: false,
        remote: null,
        decision: null,
        settle: null,
        call: input.call,
      });
      live.add(input.key);
      await persist();
    },
    send: async (key, options) => {
      const ask = asks.get(key);
      if (ask === undefined || ask.settle !== null || ask.decision !== null) return;
      if (options?.sentByOwnBot === true) patch(key, { sentByOwnBot: true });
      file(key);
    },
    reach: async (key, waitMs) => {
      if (!asks.has(key)) return null;
      if (!triedOnce.has(key)) {
        const stopWaiting = new AbortController();
        await Promise.race([
          new Promise<void>((resolve) => {
            const waiters = reachWaiters.get(key) ?? [];
            waiters.push(resolve);
            reachWaiters.set(key, waiters);
          }),
          sleep(waitMs, AbortSignal.any([stopWaiting.signal, stopController.signal])),
        ]);
        stopWaiting.abort();
      }
      const remote = asks.get(key)?.remote ?? null;
      return remote === null ? null : { telegram: remote.telegram, consoleUrl: remote.consoleUrl };
    },
    close: async (key, status, options) => {
      const ask = asks.get(key);
      if (ask === undefined) return status;
      if (ask.decision !== null && handed.has(key)) {
        const both = whatCounts(status, ask.decision);
        const counts =
          status === "expired" && both === "allowed" ? await allowedAfterAll(ask) : both;
        await drop(key);
        return counts;
      }
      if (ask.settle !== null) return ask.settle;
      // Allowed elsewhere and being taken right now: the time being up waits for it.
      const beingTaken = ask.decision === "allowed" && status === "expired";
      live.delete(key);
      if (ask.remote === null && !ask.tried) {
        await drop(key);
        return status;
      }
      // A question is answered in the chat: for the console it is just over.
      const said: AskFinalStatus =
        ask.kind === "question" && status !== "expired" ? "withdrawn" : status;
      let hear: (status: AskFinalStatus) => void = () => {};
      const heard = new Promise<AskFinalStatus>((resolve) => {
        hear = resolve;
        closeWaiters.set(key, resolve);
      });
      if (!beingTaken) {
        patch(key, { settle: said, decision: null });
        await persist();
        alarms.get(key)?.abort();
        file(key);
      }
      if (ask.kind === "question") return status;
      const stopWaiting = new AbortController();
      const nobodyHolds = status === "expired" && ask.call?.queued === true;
      const waitMs = nobodyHolds ? LATE_EXPIRY_WAIT_MS : CLOSE_WAIT_MS;
      const verdict = await Promise.race([
        heard,
        sleep(options?.waitMs ?? waitMs, stopWaiting.signal).then(() => null),
      ]);
      stopWaiting.abort();
      if (verdict !== null) return verdict;
      if (answering.has(hear)) return heard;
      // Closed once more meanwhile: that one has the last word.
      if (closeWaiters.get(key) !== hear) return status;
      closeWaiters.delete(key);
      if (asks.get(key)?.settle === null) {
        // Allowed, but it couldn't be taken. Closed now, so nothing runs it later.
        inVain.set(key, "missed");
        patch(key, { settle: "withdrawn", decision: null });
        await persist();
        alarms.get(key)?.abort();
        file(key);
      } else if (nobodyHolds) {
        patch(key, { told: true });
        await persist();
      }
      return status;
    },
    get: (key) => asks.get(key) ?? null,
    list: () => [...asks.values()],
    updateCall: async (key, change) => {
      const ask = asks.get(key);
      if (ask === undefined || ask.call === null) return;
      patch(key, { call: { ...ask.call, ...change } });
      await persist();
    },
    started: async (key) => {
      const ask = asks.get(key);
      return ask === undefined || startRun(ask);
    },
    finished: async (key) => {
      const run = running.get(key);
      if (run === undefined) return;
      running.delete(key);
      usedAllows.add(run.requestId);
      await runs.finish(run.requestId);
    },
    interrupted: async () => {
      await loaded;
      const found = interrupted;
      interrupted = [];
      for (const { requestId } of found) await runs.finish(requestId);
      return found;
    },
    inVain: (key) => inVain.get(key) ?? null,
    onNotice: (handler) => {
      onNotice = handler;
      for (const [ask, kind] of notices.splice(0)) handler(ask, kind);
    },
    onDecision: (source, handler) => {
      handlers.set(source, handler);
    },
    leftovers: async () => {
      await loaded;
      return [...asks.values()].filter((ask) => !live.has(ask.key) && ask.settle === null);
    },
    adopt: async (key) => {
      await loaded;
      const ask = asks.get(key);
      if (ask === undefined) return;
      live.add(key);
      if (ask.decision === "declined") {
        handed.add(key);
        handlers.get(ask.source)?.(ask, "declined");
        return;
      }
      // Filing it again brings its present state: it may be answered already.
      // An "allowed" that only this file knows of is no consent by itself, and
      // an "expired" may stand for an Allow that was used before.
      if (ask.decision !== null) patch(key, { decision: null });
      unconfirmed.add(key);
      file(key);
    },
    forget: async (key) => {
      if (asks.has(key)) await drop(key);
    },
    stop: () => stopController.abort(),
  };
}

export type { AskStatus };
