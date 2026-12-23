import { describe, expect, it } from "vitest";

import { telegramHasIt, whereToAnswer, type ApprovalPlace } from "./askWords.ts";

const place = (over: Partial<ApprovalPlace>): ApprovalPlace => ({
  reach: null,
  startedFrom: null,
  messaged: false,
  onlyInApp: false,
  ...over,
});
const reach = (telegram: "sent" | "digest" | "own_bot" | "not_linked" | "failed") => ({
  telegram,
  consoleUrl: "https://console.example/asks/1",
});

describe("whereToAnswer", () => {
  it("nothing to add when the request lives where the person is", () => {
    expect(whereToAnswer(place({}))).toBeNull();
  });

  it("never sends the person to an Inbox on another computer", () => {
    const text = whereToAnswer(place({ startedFrom: "Laptop" }))!;
    expect(text).toContain('not on "Laptop"');
    expect(text).toContain("may not see it");
    expect(text).toContain("Don't say it is in their Inbox");
    expect(whereToAnswer(place({ startedFrom: "Laptop", messaged: true }))).toContain(
      "got it in their messenger",
    );
  });

  it("says Telegram only when Telegram has it", () => {
    expect(whereToAnswer(place({ reach: reach("sent") }))).toContain("They have it in Telegram");
    expect(whereToAnswer(place({ reach: reach("own_bot") }))).toContain("their Telegram bot");
    expect(whereToAnswer(place({ reach: reach("digest") }))).toContain("only counted in a summary");
    expect(whereToAnswer(place({ reach: reach("not_linked") }))).toContain("nothing was sent");
    expect(whereToAnswer(place({ reach: reach("failed") }))).toContain("did not reach Telegram");
    for (const telegram of ["sent", "own_bot", "digest", "not_linked", "failed"] as const) {
      const text = whereToAnswer(place({ reach: reach(telegram) }))!;
      expect(text).toContain("https://console.example/asks/1");
      expect(text).not.toContain("Inbox");
    }
  });

  it("a step only the app can do is answered in the chat", () => {
    const text = whereToAnswer(place({ reach: reach("sent"), onlyInApp: true }))!;
    expect(text).toContain("only in this chat");
  });

  it("knows when another message with buttons would be the second one", () => {
    expect(telegramHasIt(null)).toBe(false);
    expect(telegramHasIt(reach("failed"))).toBe(false);
    expect(telegramHasIt(reach("not_linked"))).toBe(false);
    expect(telegramHasIt(reach("sent"))).toBe(true);
  });
});
