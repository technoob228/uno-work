import { describe, expect, it } from "vitest";

import { mergeStreamWithOptimistic, messageLanded } from "./botStreamState";
import { handOffHomeMessage, takeHomeMessages } from "./homeMessageHandoff";
import type { BotMessage } from "./types";

const AT = "2026-12-22T10:00:00Z";
const user = (seq: number, text: string, created_at = AT): BotMessage => ({
  seq,
  id: `m${seq}`,
  sender: "user",
  text,
  created_at,
});
const sent = (text: string, baselineMaxSeq: number | null) => ({
  id: "optimistic_1",
  text,
  created_at: AT,
  baselineMaxSeq,
});

describe("a message typed on Home", () => {
  it("is handed to its bot's chat once", () => {
    handOffHomeMessage("cooper", "hi");
    expect(takeHomeMessages("mia")).toEqual([]);
    expect(takeHomeMessages("cooper")).toEqual(["hi"]);
    expect(takeHomeMessages("cooper")).toEqual([]);
  });
});

describe("messageLanded", () => {
  it("finds the message the lost answer was about", () => {
    expect(messageLanded([user(4, "old"), user(5, "ship it ")], sent("ship it", 4))).toBe(true);
  });

  it("finds a pressed button by its label, too", () => {
    const pressed = sent("approve_update", 4);
    expect(messageLanded([user(5, "Обновить")], pressed, "Обновить")).toBe(true);
    expect(messageLanded([user(5, "approve_update")], pressed, "Обновить")).toBe(true);
    expect(messageLanded([user(3, "Обновить")], pressed, "Обновить")).toBe(false);
    expect(messageLanded([user(5, "Обновить")], pressed)).toBe(false);
  });

  it("never takes an older message with the same words, or the bot's, for it", () => {
    expect(messageLanded([user(3, "ok")], sent("ok", 4))).toBe(false);
    expect(messageLanded([{ ...user(5, "ok"), sender: "bot" }], sent("ok", 4))).toBe(false);
  });
});

describe("a message sent before the history was read", () => {
  it("is not swallowed by an old message with the same words", () => {
    const old = user(40, "ok", "2026-12-20T10:00:00Z");
    const merged = mergeStreamWithOptimistic([old], [sent("ok", null)]);
    expect(merged.messages.map((msg) => msg.id)).toEqual(["m40", "optimistic_1"]);
  });

  it("gives way to the server's copy, even when the clocks disagree", () => {
    expect(mergeStreamWithOptimistic([user(41, "ok")], [sent("ok", null)]).unresolved).toEqual([]);
    const skewed = user(41, "ok", "2026-12-22T09:00:00Z");
    expect(
      mergeStreamWithOptimistic([skewed], [{ ...sent("ok", null), landedId: "m41" }]).messages,
    ).toEqual([skewed]);
  });
});
