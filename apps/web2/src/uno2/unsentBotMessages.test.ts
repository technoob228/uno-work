import { beforeEach, describe, expect, it, vi } from "vitest";

import { mergeStreamWithOptimistic } from "./botStreamState";
import {
  dropUnsentMessage,
  isWorthResending,
  keepUnsentMessage,
  keepWhileSending,
  readUnsentMessages,
  unsentReason,
  watchUnsentMessages,
} from "./unsentBotMessages";

const unsent = (id: string, text: string) => ({
  id,
  text,
  created_at: "2026-12-22T01:22:00.000Z",
  baselineMaxSeq: 4,
  notSent: true as const,
});

beforeEach(() => {
  const data = new Map<string, string>();
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  });
});

describe("unsent bot messages", () => {
  it("wait in their own bot's chat until sent or removed", () => {
    keepUnsentMessage("cooper", unsent("a", "first"));
    keepUnsentMessage("cooper", unsent("b", "second"));
    expect(readUnsentMessages("cooper").map((item) => item.text)).toEqual(["first", "second"]);
    expect(readUnsentMessages("uno")).toEqual([]);
    dropUnsentMessage("cooper", "a");
    expect(readUnsentMessages("cooper").map((item) => item.text)).toEqual(["second"]);
  });

  it("reach the chat on screen, also when another view of it sent them", () => {
    const seen: string[] = [];
    const stop = watchUnsentMessages("cooper", (message) => seen.push(message.text));
    expect(keepUnsentMessage("cooper", unsent("a", "first"))).toBe(true);
    // Another bot's chat isn't on screen: the caller has to say it.
    expect(keepUnsentMessage("uno", unsent("b", "second"))).toBe(false);
    stop();
    expect(keepUnsentMessage("cooper", unsent("c", "third"))).toBe(false);
    expect(seen).toEqual(["first"]);
  });

  it("words whose picture is still being saved survive a reload, and only a reload", async () => {
    keepWhileSending("cooper", unsent("a", "look at this"));
    // Still going out in this tab: not "Not sent", so nobody sends it twice.
    expect(readUnsentMessages("cooper")).toEqual([]);
    vi.resetModules();
    const reloaded = await import("./unsentBotMessages");
    expect(reloaded.readUnsentMessages("cooper").map((item) => item.text)).toEqual([
      "look at this",
    ]);
    dropUnsentMessage("cooper", "a");
    expect(reloaded.readUnsentMessages("cooper")).toEqual([]);
  });

  it("say why in the service's words, never in its codes", () => {
    expect(unsentReason(new Error('HTTP 402: {"error":"Add credit to go on"}'))).toBe(
      "Add credit to go on",
    );
    expect(unsentReason(new Error('HTTP 402: {"error":"payment_required"}'))).toBeUndefined();
    expect(unsentReason(new Error('HTTP 503: {"error":"The gateway is busy"}'))).toBeUndefined();
    expect(unsentReason(new Error("Can't reach bot service"))).toBe("Can't reach bot service");
    // What the bot client says over a lost connection; without one behind it, it is its own refusal.
    const lost = new TypeError("Failed to fetch");
    expect(isWorthResending(new Error("Can't reach bot service", { cause: lost }))).toBe(true);
    expect(isWorthResending(new Error("Can't reach bot service"))).toBe(false);
  });

  it("one that arrived after all is no longer shown as unsent", () => {
    const { unresolved } = mergeStreamWithOptimistic(
      [{ id: "m5", seq: 5, sender: "user", text: "first", created_at: "2026-12-22T01:22:01Z" }],
      [unsent("a", "first"), unsent("b", "second")],
    );
    expect(unresolved.map((item) => item.id)).toEqual(["b"]);
  });
});
