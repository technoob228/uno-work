import { beforeEach, describe, expect, it, vi } from "vitest";

import { mergeStreamWithOptimistic } from "./botStreamState";
import { dropUnsentMessage, keepUnsentMessage, readUnsentMessages } from "./unsentBotMessages";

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

  it("one that arrived after all is no longer shown as unsent", () => {
    const { unresolved } = mergeStreamWithOptimistic(
      [{ id: "m5", seq: 5, sender: "user", text: "first", created_at: "2026-12-22T01:22:01Z" }],
      [unsent("a", "first"), unsent("b", "second")],
    );
    expect(unresolved.map((item) => item.id)).toEqual(["b"]);
  });
});
