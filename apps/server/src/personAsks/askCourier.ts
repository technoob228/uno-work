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
 *   what counts: the console's answer when the person was faster there.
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
import type { AskRecord, AskStore, AskToolCall, RunningCall } from "./askStore.ts";
import type {
  AskCallProblem,
  AskCaller,
  AskFinalStatus,
  AskKind,
  AskParent,
  AskStatus,
  AskTelegram,
  CreateAskBody,
  PersonAsksClient,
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
   * the console's when it was given there first, else `status`. An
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
   * An allowed call starts now: on disk before it runs, so a restart in the
   * middle never runs it twice. `finished` once it is over.
   */
  readonly started: (key: string) => Promise<void>;
  readonly finished: (key: string) => Promise<void>;
  /** Calls the previous run of the daemon started and never finished (once). */
  readonly interrupted: () => Promise<ReadonlyArray<RunningCall>>;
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
  /** This computer's sign-in, or null when it has none (then all stays local). */
  readonly caller: () => Promise<AskCaller | null>;
  readonly now?: () => number;
  /** Resolves after `ms`, or as soon as `signal` aborts. */
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  /** Ids and states only — never a request's words. */
  readonly log?: (message: string, fields: Record<string, string>) => void;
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
  const { client, store } = deps;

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
  const stopController = new AbortController();
  let rev = 0;
  let polling = false;
  let known: { state: AsksAvailability; atMs: number; callerKey: string } | null = null;

  const whoAmI = () => deps.caller().catch(() => null);

  const running = new Map<string, RunningCall>();
  let interrupted: ReadonlyArray<RunningCall> = [];

  const persist = () =>
    store.save({
      rev,
      asks: [...asks.values()],
      running: [...interrupted, ...running.values()],
    });

  const loaded: Promise<void> = store.load().then((state) => {
    rev = Math.max(rev, state.rev);
    interrupted = state.running;
    for (const ask of state.asks) if (!asks.has(ask.key)) asks.set(ask.key, ask);
    // Answered before the restart, and the console never heard it.
    for (const ask of state.asks) if (ask.settle !== null) file(ask.key);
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

  const decided = (key: string, status: AskFinalStatus) => {
    const ask = asks.get(key);
    // Answered here meanwhile: the settle call brings the console's word.
    if (ask === undefined || ask.decision !== null || ask.settle !== null) return;
    if (status === "withdrawn") {
      // The console dropped it (a laptop signed in again). It still waits here.
      patch(key, { remote: null, tried: false, requestId: randomUUID() });
      void persist();
      return;
    }
    // Nobody can press Allow for a question remotely; it ends in the chat.
    if (ask.kind === "question") return;
    const next = patch(key, { decision: status })!;
    void persist();
    deps.log?.("person asks: answered elsewhere", { ask: next.requestId, status });
    if (live.has(key)) handlers.get(ask.source)?.(next, status);
  };

  const finishClose = (key: string, status: AskFinalStatus): Promise<void> => {
    closeWaiters.get(key)?.(status);
    closeWaiters.delete(key);
    return drop(key);
  };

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
      if (ask === undefined || stopController.signal.aborted) return;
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
          return finishClose(
            key,
            result.kind === "decided" && result.status !== "withdrawn" ? result.status : ask.settle,
          );
        }
      }

      if (caller === null || callerKey === null || !ASK_ID.test(ask.threadId)) {
        firstTryOver(key);
        return;
      }

      const retryTelegram =
        filedHere &&
        ask.decision === null &&
        !ask.sentByOwnBot &&
        ask.remote!.telegram === "failed" &&
        (telegramWaited || telegramTries < TELEGRAM_TRIES);
      if (filedHere && !retryTelegram) {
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
          patch(key, {
            remote: {
              id: result.ask.id,
              consoleUrl: result.ask.consoleUrl,
              telegram: result.ask.telegram,
              callerKey,
            },
          });
          await persist();
          if (result.ask.status !== "pending") decided(key, result.ask.status);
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
        ask.decision === null &&
        ask.settle === null,
    );

  const pollLoop = async (): Promise<void> => {
    let failures = 0;
    for (;;) {
      if (stopController.signal.aborted || awaited().length === 0) return;
      const caller = await whoAmI();
      if (caller === null) return;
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
          if (ask !== undefined) decided(ask.key, decision.status);
        }
        if (result.rev !== rev) {
          rev = result.rev;
          await persist();
        }
        if (result.decisions.length === 0 && now() - startedAt < FAST_EMPTY_MS) {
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
      .catch(() => undefined)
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
      const title = outgoingText(oneLine(input.title), MAX_TITLE);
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
        title: title.length > 0 ? title : "A request",
        detail: outgoingText(input.detail, MAX_DETAIL),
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
      if (ask.decision !== null) {
        await drop(key);
        return ask.decision === "withdrawn" ? status : ask.decision;
      }
      if (ask.settle !== null) return ask.settle;
      live.delete(key);
      if (ask.remote === null && !ask.tried) {
        await drop(key);
        return status;
      }
      // A question is answered in the chat: for the console it is just over.
      const said: AskFinalStatus =
        ask.kind === "question" && status !== "expired" ? "withdrawn" : status;
      const heard = new Promise<AskFinalStatus>((resolve) => closeWaiters.set(key, resolve));
      patch(key, { settle: said });
      await persist();
      alarms.get(key)?.abort();
      file(key);
      if (ask.kind === "question") return status;
      const stopWaiting = new AbortController();
      const verdict = await Promise.race([
        heard,
        sleep(options?.waitMs ?? CLOSE_WAIT_MS, stopWaiting.signal).then(() => null),
      ]);
      stopWaiting.abort();
      return verdict ?? status;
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
      if (ask === undefined) return;
      running.set(key, { key, threadId: ask.threadId, title: ask.call?.title ?? ask.title });
      await persist();
    },
    finished: async (key) => {
      if (running.delete(key)) await persist();
    },
    interrupted: async () => {
      await loaded;
      const found = interrupted;
      if (found.length === 0) return found;
      interrupted = [];
      for (const { key } of found) {
        const ask = asks.get(key);
        if (ask === undefined || ask.settle !== null) continue;
        if (ask.tried && ask.decision === null) {
          patch(key, { settle: "allowed" });
          file(key);
        } else asks.delete(key);
      }
      await persist();
      return found;
    },
    onDecision: (source, handler) => {
      handlers.set(source, handler);
    },
    leftovers: async () => {
      await loaded;
      const started = new Set(interrupted.map((call) => call.key));
      return [...asks.values()].filter(
        (ask) => !live.has(ask.key) && ask.settle === null && !started.has(ask.key),
      );
    },
    adopt: async (key) => {
      await loaded;
      const ask = asks.get(key);
      if (ask === undefined) return;
      live.add(key);
      if (ask.decision !== null) {
        const { decision } = ask;
        if (decision !== "withdrawn") handlers.get(ask.source)?.(ask, decision);
        return;
      }
      // Filing it again brings its present state: it may be answered already.
      patch(key, { remote: null });
      file(key);
    },
    forget: async (key) => {
      if (asks.has(key)) await drop(key);
    },
    stop: () => stopController.abort(),
  };
}

export type { AskStatus };
