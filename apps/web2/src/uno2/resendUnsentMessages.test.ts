import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";

import { rememberPersonal } from "./personalMessage";
import { registerChatResend, RESEND_FOR_MS, resendWaiting } from "./resendUnsentMessages";
import type { BotMessage, BotStreamResponse } from "./types";
import {
  isWorthResending,
  keepUnsentMessage,
  keepWhileSending,
  leaveUnsentMessages,
  readUnsentMessages,
  takeLeftUnsentMessages,
} from "./unsentBotMessages";

const T0 = Date.parse("2026-12-22T01:22:00.000Z");
const waiting = (id: string, text: string) => ({
  id,
  text,
  created_at: new Date(T0).toISOString(),
  baselineMaxSeq: 4,
  notSent: true as const,
  retry: true,
});
const stream = (texts: readonly string[] = []): BotStreamResponse => ({
  messages: texts.map(
    (text, index): BotMessage => ({
      id: `m${index}`,
      seq: 5 + index,
      sender: "user",
      text,
      created_at: new Date(T0).toISOString(),
    }),
  ),
  active_tasks: [],
});

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    key: (index: number) => [...data.keys()][index] ?? null,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
    clear: () => data.clear(),
  };
}

beforeEach(() => {
  vi.stubGlobal("sessionStorage", memoryStorage());
  vi.stubGlobal("localStorage", memoryStorage());
});

type Deps = Parameters<typeof resendWaiting>[0];

function deps(over: { readStream?: Mock<Deps["readStream"]>; post?: Mock<Deps["post"]> } = {}) {
  let now = T0 + 5_000;
  return {
    readStream: over.readStream ?? vi.fn<Deps["readStream"]>(async () => stream()),
    post: over.post ?? vi.fn<Deps["post"]>(async () => undefined),
    onLanded: vi.fn(),
    onPosted: vi.fn(),
    isOffline: () => false,
    now: () => now,
    wait: (ms: number) => void (now += ms),
  };
}

describe("messages the connection swallowed", () => {
  it("go out by themselves, one at a time and in order", async () => {
    keepUnsentMessage("scout", waiting("a", "first"));
    keepUnsentMessage("scout", waiting("b", "second"));
    const d = deps();
    const tries = new Map();
    await resendWaiting(d, tries);
    await resendWaiting(d, tries);
    await resendWaiting(d, tries);
    expect(d.post.mock.calls).toEqual([
      ["scout", "first", "a"],
      ["scout", "second", "b"],
    ]);
    expect(readUnsentMessages("scout")).toEqual([]);
  });

  it("never go twice: one that arrived without its answer is only taken off the list", async () => {
    keepUnsentMessage("scout", waiting("a", "first"));
    const d = deps({ readStream: vi.fn(async () => stream(["first"])) });
    await resendWaiting(d, new Map());
    expect(d.post).not.toHaveBeenCalled();
    expect(d.onLanded).toHaveBeenCalledOnce();
    expect(readUnsentMessages("scout")).toEqual([]);
  });

  it("wait while the conversation can't be read, and are tried less and less often", async () => {
    keepUnsentMessage("scout", waiting("a", "first"));
    const d = deps({ readStream: vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))) });
    const tries = new Map();
    for (let second = 0; second < 60; second += 1) {
      await resendWaiting(d, tries);
      d.wait(1_000);
    }
    expect(d.post).not.toHaveBeenCalled();
    expect(d.readStream.mock.calls.length).toBeLessThan(6);
    expect(readUnsentMessages("scout")).toHaveLength(1);
  });

  it("are left to the person when old, refused in words, or never marked for it", async () => {
    keepUnsentMessage("scout", waiting("a", "yesterday's words"));
    const old = deps();
    old.wait(RESEND_FOR_MS);
    await resendWaiting(old, new Map(), true);
    expect(old.post).not.toHaveBeenCalled();
    expect(readUnsentMessages("scout")[0]?.retry).toBe(false);

    keepUnsentMessage("halo", waiting("b", "no money"));
    const refused = deps({
      post: vi.fn(() => Promise.reject(new Error('HTTP 402: {"error":"Add credit to go on"}'))),
    });
    await resendWaiting(refused, new Map());
    await Promise.resolve();
    expect(readUnsentMessages("halo")[0]).toMatchObject({
      retry: false,
      reason: "Add credit to go on",
    });
  });

  it("go from the bot's chat when it is on screen", async () => {
    keepUnsentMessage("scout", waiting("a", "first"));
    const resend = vi.fn();
    const stop = registerChatResend("scout", resend);
    const d = deps();
    await resendWaiting(d, new Map());
    stop();
    expect(resend).toHaveBeenCalledWith("a");
    expect(d.post).not.toHaveBeenCalled();
  });

  it("cut off by a reload may still arrive: looked for first, sent only when it didn't", async () => {
    const left = { ...waiting("a", "first"), leftAt: T0 + 5_000 };
    const reloaded = () =>
      sessionStorage.setItem("uno2:unsent-messages:scout", JSON.stringify([left]));
    const look = async (d: ReturnType<typeof deps>, seconds: number) => {
      const tries = new Map();
      for (let second = 0; second < seconds; second += 1) {
        await resendWaiting(d, tries, second === 0);
        d.wait(1_000);
      }
    };

    // The slow first copy lands four seconds after the reload.
    reloaded();
    let looks = 0;
    const slow = deps({
      readStream: vi.fn(async () => stream((looks += 1) > 2 ? ["first"] : [])),
    });
    await look(slow, 30);
    expect(slow.post).not.toHaveBeenCalled();
    expect(readUnsentMessages("scout")).toEqual([]);

    // It never left the computer.
    reloaded();
    const lost = deps();
    await look(lost, 14);
    expect(lost.post).not.toHaveBeenCalled();
    expect(readUnsentMessages("scout")[0]?.leftAt).toBe(left.leftAt);
    lost.wait(1_000);
    await look(lost, 5);
    expect(lost.post).toHaveBeenCalledOnce();
  });

  it("are handed to the next window when this one closes", async () => {
    keepWhileSending("scout", waiting("a", "first"));
    leaveUnsentMessages();
    sessionStorage.clear();
    vi.resetModules();
    const next = await import("./unsentBotMessages");
    next.takeLeftUnsentMessages();
    expect(next.readUnsentMessages("scout").map((item) => item.text)).toEqual(["first"]);
    // Only once.
    sessionStorage.clear();
    takeLeftUnsentMessages();
    expect(readUnsentMessages("scout")).toEqual([]);
  });

  it("of two windows closed together are both handed on", async () => {
    // The app quits: every window leaves its own, one after another.
    keepWhileSending("scout", waiting("a", "from the main window"));
    leaveUnsentMessages();
    sessionStorage.clear();
    keepWhileSending("scout", waiting("b", "from the small one"));
    keepWhileSending("halo", waiting("c", "to another bot"));
    leaveUnsentMessages();
    // Leaving twice (a reload, then the close) doesn't double anything.
    leaveUnsentMessages();
    sessionStorage.clear();

    vi.resetModules();
    const next = await import("./unsentBotMessages");
    next.takeLeftUnsentMessages();
    expect(next.readUnsentMessages("scout").map((item) => item.id)).toEqual(["a", "b"]);
    expect(next.readUnsentMessages("halo").map((item) => item.id)).toEqual(["c"]);
  });

  it("keeps personal unsent messages out of localStorage when leaving the window", () => {
    const secret = "Перешли договор по квартире номер 4815162342 в пятницу";
    rememberPersonal(secret);
    keepUnsentMessage("scout", waiting("p1", secret));
    keepUnsentMessage("scout", waiting("n1", "обычное сообщение"));
    leaveUnsentMessages();
    const left = localStorage.getItem("uno2:unsent-left") ?? "";
    expect(left).toContain("обычное сообщение");
    expect(left).not.toContain("4815162342");
  });

  it("tells the road from a refusal", () => {
    for (const error of [
      new TypeError("Failed to fetch"),
      new Error("HTTP 503"),
      new Error("HTTP 429: slow down"),
      new Error("Bot stream ended without a reply."),
    ]) {
      expect(isWorthResending(error)).toBe(true);
    }
    expect(isWorthResending(new Error("HTTP 402"))).toBe(false);
    expect(isWorthResending(new Error("Only the owner can write to this bot"))).toBe(false);
  });
});
