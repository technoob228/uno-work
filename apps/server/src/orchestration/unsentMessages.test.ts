import { CommandId, MessageId } from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import { workedOn } from "./unsentMessages.ts";

/** Asked for in this order: "note" is Uno Work's own, "tg-…" comes from Telegram. */
const cut = (asked: ReadonlyArray<string>, waiting: ReadonlyArray<string> = []) =>
  workedOn(
    asked
      .map((name, index) => ({
        sequence: index + 1,
        messageId: MessageId.make(name),
        commandId: CommandId.make(
          name.startsWith("note")
            ? `self-update-continue:${name}`
            : name.startsWith("tg-")
              ? `telegram:${name}`
              : name,
        ),
      }))
      .toReversed(),
    new Set(waiting),
  )?.messageId;

describe("the message a cut-off turn worked on", () => {
  it("is the last one that no longer waits", () => {
    expect(cut(["a"])).toBe("a");
    expect(cut(["a", "b", "c"], ["b", "c"])).toBe("a");
    expect(cut(["a"], ["a"])).toBeUndefined();
  });

  it("is the person's own when the turn went on by a note, once or again", () => {
    expect(cut(["a", "b", "note", "b"], ["b"])).toBe("a");
    expect(cut(["a", "note", "note 2"])).toBe("a");
  });

  it("is never a connector's, which runs again by itself", () => {
    expect(cut(["a", "tg-1"])).toBeUndefined();
    expect(cut(["a", "tg-1", "d"], ["d"])).toBeUndefined();
  });

  it("is found behind a connector's that waited for the same turn", () => {
    expect(cut(["a", "tg-1", "d", "note", "d"], ["d"])).toBe("a");
    expect(cut(["a", "tg-1", "note", "tg-2", "d"], ["tg-2", "d"])).toBe("a");
  });
});
