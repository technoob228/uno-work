/**
 * "A new version is in the cloud": this computer listens to the console's
 * event stream so a change made elsewhere (a phone, the web, a cloud bot,
 * another computer) comes here in seconds instead of at the next 3-minute look.
 *
 * - One stream per computer, for every project the person sees.
 * - Dropped: it comes back by itself, from where it stopped (the cursor), with
 *   a growing pause and some randomness, so a console restart isn't met by
 *   every computer at the same second.
 * - A stream that never gets through (a proxy that holds it back) falls back
 *   to long polls; the 3-minute look stays under both.
 * - A console without the stream (`CloudUnsupported`) ends the subscription:
 *   nothing changes for the person.
 *
 * @module projectSync/cloudEvents
 */
import {
  CloudCallFailed,
  CloudUnsupported,
  eventFrom,
  type CloudEvent,
  type CloudProjectsApi,
} from "./cloudApi.ts";
import type { SchedulerTimers } from "./projectSyncRules.ts";

/** The console pings every 25 s: twice that without a byte means the stream is dead. */
export const STREAM_SILENCE_MS = 60_000;
/** The pause after the first failure; doubles up to `RECONNECT_MAX_MS`. */
export const RECONNECT_BASE_MS = 1_000;
export const RECONNECT_MAX_MS = 60_000;
/** A connection that ended this soon without anything in it counts as a failure. */
const SHORT_LIVED_MS = 5_000;
/** Streams that never delivered a byte before the long polls take over. */
const STREAM_FAILURES_BEFORE_POLLING = 3;
export const LONG_POLL_WAIT_S = 25;
/** Long polls that answer at once are still at most this often. */
const LONG_POLL_MIN_GAP_MS = 1_000;

export interface SseMessage {
  readonly id: string | null;
  readonly event: string;
  readonly data: string;
}

/** A Server-Sent Events reader fed with text as it comes (any chunking). */
export function createSseParser() {
  let buffer = "";
  let event = "";
  let data: string[] = [];
  let id: string | null = null;
  let sawId = false;
  return {
    feed(text: string): SseMessage[] {
      buffer += text;
      const out: SseMessage[] = [];
      for (;;) {
        const match = /\r\n|\r|\n/.exec(buffer);
        if (!match) break;
        // A lone \r at the end may be the first half of \r\n: wait for more.
        if (match[0] === "\r" && match.index === buffer.length - 1) break;
        const line = buffer.slice(0, match.index);
        buffer = buffer.slice(match.index + match[0].length);
        if (line === "") {
          // A frame with only `id:` moves the cursor: it is dispatched too.
          if (data.length > 0 || event !== "" || sawId) {
            out.push({ id: sawId ? id : null, event: event || "message", data: data.join("\n") });
          }
          event = "";
          data = [];
          sawId = false;
          continue;
        }
        if (line.startsWith(":")) continue;
        const colon = line.indexOf(":");
        const field = colon === -1 ? line : line.slice(0, colon);
        let value = colon === -1 ? "" : line.slice(colon + 1);
        if (value.startsWith(" ")) value = value.slice(1);
        if (field === "event") event = value;
        else if (field === "data") data.push(value);
        else if (field === "id" && !value.includes("\0")) {
          id = value;
          sawId = true;
        }
      }
      return out;
    },
  };
}

export interface CloudEventsDeps {
  readonly api: Pick<CloudProjectsApi, "openEvents" | "pollEvents">;
  readonly timers: SchedulerTimers;
  readonly onEvent: (event: CloudEvent) => void;
  /** The cursor was too old: everything has to be looked at again. */
  readonly onReset: () => void;
  /** The console has no stream for this person: the subscription ended. */
  readonly onUnsupported: () => void;
  readonly log: (level: "info" | "warn", message: string, data?: Record<string, unknown>) => void;
  readonly random?: () => number;
}

export interface CloudEventsSubscription {
  readonly stop: () => void;
  readonly cursor: () => string | null;
  /** Tests and diagnostics: how many times it connected. */
  readonly connections: () => number;
  readonly mode: () => "stream" | "poll";
}

/** The pause before the next try after `failures` failures in a row. */
export function reconnectDelay(failures: number, random: () => number = Math.random): number {
  const base = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** Math.max(0, failures - 1));
  return Math.round(base * (0.7 + 0.6 * random()));
}

export function subscribeCloudEvents(
  deps: CloudEventsDeps,
  startCursor: string | null = null,
): CloudEventsSubscription {
  let cursor = startCursor;
  let stopped = false;
  let mode: "stream" | "poll" = "stream";
  let connections = 0;
  let current: AbortController | null = null;
  let wake: (() => void) | null = null;
  let sleepTimer: unknown = null;
  const random = deps.random ?? Math.random;

  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      if (stopped) return resolve();
      wake = resolve;
      sleepTimer = deps.timers.setTimeout(() => {
        sleepTimer = null;
        wake = null;
        resolve();
      }, ms);
    });

  const deliver = (message: SseMessage) => {
    if (message.id !== null) cursor = message.id;
    if (message.event === "reset") {
      deps.onReset();
      return;
    }
    if (message.event !== "version" && message.event !== "message") return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(message.data);
    } catch {
      return;
    }
    const event = eventFrom(parsed);
    if (event) deps.onEvent(event);
  };

  /** One stream, read to its end. Returns whether anything came through it. */
  const readStream = async (controller: AbortController): Promise<boolean> => {
    let received = false;
    let silence: unknown = null;
    const arm = () => {
      if (silence !== null) deps.timers.clearTimeout(silence);
      silence = deps.timers.setTimeout(() => controller.abort(), STREAM_SILENCE_MS);
    };
    arm();
    try {
      const body = await deps.api.openEvents(cursor, controller.signal);
      connections += 1;
      const reader = body.getReader();
      const decoder = new TextDecoder();
      const parser = createSseParser();
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done || stopped) break;
          received = true;
          arm();
          for (const message of parser.feed(decoder.decode(value, { stream: true }))) {
            deliver(message);
          }
        }
      } finally {
        reader.releaseLock();
        await body.cancel().catch(() => undefined);
      }
      return received;
    } catch (error) {
      if (error instanceof CloudUnsupported) throw error;
      // Something did arrive before it broke: the next try starts afresh.
      if (received) return true;
      throw error;
    } finally {
      if (silence !== null) deps.timers.clearTimeout(silence);
    }
  };

  const pollOnce = async (controller: AbortController) => {
    const page = await deps.api.pollEvents(cursor, LONG_POLL_WAIT_S, controller.signal);
    connections += 1;
    if (page.reset) {
      if (page.cursor) cursor = page.cursor;
      deps.onReset();
      return;
    }
    for (const event of page.events) deps.onEvent(event);
    if (page.cursor) cursor = page.cursor;
  };

  void (async () => {
    let failures = 0;
    let silentStreams = 0;
    /** What the console asked to wait (429, 503) before the next try. */
    let retryAfter = 0;
    while (!stopped) {
      const controller = new AbortController();
      current = controller;
      const startedAt = deps.timers.now();
      try {
        if (mode === "stream") {
          const received = await readStream(controller);
          if (received || deps.timers.now() - startedAt >= SHORT_LIVED_MS) {
            failures = 0;
            silentStreams = 0;
          } else {
            failures += 1;
          }
        } else {
          await pollOnce(controller);
          failures = 0;
        }
      } catch (error) {
        if (stopped) break;
        if (error instanceof CloudCallFailed && error.retryAfterMs !== null) {
          retryAfter = error.retryAfterMs;
        }
        if (error instanceof CloudUnsupported) {
          deps.log("info", "project sync: the cloud has no event stream here", {
            status: error.status,
          });
          stopped = true;
          deps.onUnsupported();
          break;
        }
        failures += 1;
        // Too many streams or a console starting: not a sign the stream can't get through.
        const busy = error instanceof CloudCallFailed && [429, 503].includes(error.status);
        if (mode === "stream" && !busy) {
          silentStreams += 1;
          if (silentStreams >= STREAM_FAILURES_BEFORE_POLLING) {
            mode = "poll";
            deps.log(
              "info",
              "project sync: the event stream doesn't get through; long polls instead",
            );
          }
        }
        if (failures === 3) {
          deps.log("info", "project sync: the cloud's events keep failing; trying again", {
            reason: error instanceof Error ? error.message : String(error),
          });
        }
      } finally {
        current = null;
      }
      if (stopped) break;
      const pause =
        failures === 0
          ? mode === "poll"
            ? Math.max(0, LONG_POLL_MIN_GAP_MS - (deps.timers.now() - startedAt))
            : reconnectDelay(1, random)
          : reconnectDelay(failures, random);
      const wait = Math.max(pause, retryAfter);
      retryAfter = 0;
      if (wait > 0) await sleep(wait);
    }
  })();

  return {
    stop: () => {
      stopped = true;
      current?.abort();
      if (sleepTimer !== null) deps.timers.clearTimeout(sleepTimer);
      wake?.();
    },
    cursor: () => cursor,
    connections: () => connections,
    mode: () => mode,
  };
}
