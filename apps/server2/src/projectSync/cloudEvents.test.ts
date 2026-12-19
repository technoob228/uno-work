import { describe, expect, it } from "vitest";

import { CloudCallFailed, CloudUnsupported, type CloudEvent } from "./cloudApi.ts";
import {
  createSseParser,
  reconnectDelay,
  subscribeCloudEvents,
  RECONNECT_MAX_MS,
} from "./cloudEvents.ts";

const realTimers = {
  setTimeout: (run: () => void, ms: number) => setTimeout(run, ms),
  clearTimeout: (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  now: () => Date.now(),
};

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const stream = (chunks: ReadonlyArray<string>, keepOpen = false) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
      if (!keepOpen) controller.close();
    },
  });

describe("reading the event stream", () => {
  it("reads events across any chunking, skips pings, keeps the cursor of id-only frames", () => {
    const parser = createSseParser();
    const text =
      'id: c1\nevent: version\ndata: {"ref":"notes","name":"notes","version":"v1","seq":1}\n\n' +
      ": ping\n\n" +
      "id: c2\n\n" +
      "id: c3\r\nevent: reset\r\ndata: {}\r\n\r\n";
    const messages = [];
    for (let i = 0; i < text.length; i += 3) messages.push(...parser.feed(text.slice(i, i + 3)));
    expect(messages).toEqual([
      {
        id: "c1",
        event: "version",
        data: '{"ref":"notes","name":"notes","version":"v1","seq":1}',
      },
      { id: "c2", event: "message", data: "" },
      { id: "c3", event: "reset", data: "{}" },
    ]);
  });

  it("waits longer after each failure, never past a minute, with some randomness", () => {
    expect(reconnectDelay(1, () => 0.5)).toBe(1_000);
    expect(reconnectDelay(2, () => 0.5)).toBe(2_000);
    expect(reconnectDelay(3, () => 0.5)).toBe(4_000);
    expect(reconnectDelay(30, () => 0.5)).toBe(RECONNECT_MAX_MS);
    expect(reconnectDelay(1, () => 0)).toBe(700);
    expect(reconnectDelay(1, () => 1)).toBe(1_300);
  });
});

describe("the subscription", { timeout: 20_000 }, () => {
  it("delivers versions, follows the cursor across a drop, and a reset", async () => {
    const sinces: Array<string | null> = [];
    const events: CloudEvent[] = [];
    let resets = 0;
    const subscription = subscribeCloudEvents({
      api: {
        openEvents: async (since) => {
          sinces.push(since);
          if (sinces.length === 1) {
            return stream([
              'id: 7\nevent: version\ndata: {"ref":"a","name":"a","version":"x","seq":3}\n\n',
            ]);
          }
          if (sinces.length === 2) return stream(["id: 9\nevent: reset\ndata: {}\n\n"]);
          return stream([": ping\n\n"], true);
        },
        pollEvents: async () => ({ events: [], cursor: null, reset: false }),
      },
      timers: realTimers,
      onEvent: (event) => events.push(event),
      onReset: () => (resets += 1),
      onUnsupported: () => undefined,
      log: () => undefined,
      random: () => 0,
    });
    await wait(2_500);
    subscription.stop();
    expect(events.map((event) => [event.name, event.seq])).toEqual([["a", 3]]);
    expect(resets).toBe(1);
    expect(sinces).toEqual([null, "7", "9"]);
    expect(subscription.cursor()).toBe("9");
  });

  it("a console that keeps failing isn't stormed: the pauses grow", async () => {
    let calls = 0;
    const subscription = subscribeCloudEvents({
      api: {
        openEvents: async () => {
          calls += 1;
          throw new CloudCallFailed("Uno answered 502.", 502);
        },
        pollEvents: async () => {
          calls += 1;
          throw new CloudCallFailed("Uno answered 502.", 502);
        },
      },
      timers: realTimers,
      onEvent: () => undefined,
      onReset: () => undefined,
      onUnsupported: () => undefined,
      log: () => undefined,
      random: () => 0.5,
    });
    // Tries at 0, 1 s, 3 s, 7 s: three in 4 seconds, not hundreds.
    await wait(4_000);
    subscription.stop();
    expect(calls).toBe(3);
  });

  it("waits as long as the console asks (too many streams)", async () => {
    let calls = 0;
    const subscription = subscribeCloudEvents({
      api: {
        openEvents: async () => {
          calls += 1;
          throw new CloudCallFailed("Uno answered 429 RATE_LIMITED.", 429, 30_000);
        },
        pollEvents: async () => ({ events: [], cursor: null, reset: false }),
      },
      timers: realTimers,
      onEvent: () => undefined,
      onReset: () => undefined,
      onUnsupported: () => undefined,
      log: () => undefined,
    });
    await wait(2_000);
    subscription.stop();
    expect(calls).toBe(1);
    expect(subscription.mode()).toBe("stream");
  });

  it("streams that never get through fall back to long polls", async () => {
    const polls: Array<string | null> = [];
    const events: CloudEvent[] = [];
    const subscription = subscribeCloudEvents({
      api: {
        openEvents: async () => {
          throw new CloudCallFailed("Uno's event stream answered with something else.", 200);
        },
        pollEvents: async (since) => {
          polls.push(since);
          return {
            events:
              polls.length === 1
                ? [{ ref: "a", name: "a", version: "y", seq: 4, by: null, at: null }]
                : [],
            cursor: `p${polls.length}`,
            reset: false,
          };
        },
      },
      timers: realTimers,
      onEvent: (event) => events.push(event),
      onReset: () => undefined,
      onUnsupported: () => undefined,
      log: () => undefined,
      random: () => 0,
    });
    await wait(6_000);
    subscription.stop();
    expect(subscription.mode()).toBe("poll");
    expect(events.map((event) => event.seq)).toEqual([4]);
    expect(polls[0]).toBeNull();
    expect(polls[1]).toBe("p1");
    // Polls that answer at once still come at most once a second.
    expect(polls.length).toBeLessThanOrEqual(4);
  });

  it("a console without the stream ends it quietly", async () => {
    let unsupported = 0;
    let calls = 0;
    const levels: string[] = [];
    subscribeCloudEvents({
      api: {
        openEvents: async () => {
          calls += 1;
          throw new CloudUnsupported(404, "");
        },
        pollEvents: async () => ({ events: [], cursor: null, reset: false }),
      },
      timers: realTimers,
      onEvent: () => undefined,
      onReset: () => undefined,
      onUnsupported: () => (unsupported += 1),
      log: (level) => levels.push(level),
    });
    await wait(1_500);
    expect(unsupported).toBe(1);
    expect(calls).toBe(1);
    expect(levels.every((level) => level === "info")).toBe(true);
  });
});
