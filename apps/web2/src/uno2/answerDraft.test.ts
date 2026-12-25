import { describe, expect, it } from "vitest";

import { type AnswerDraft, draftBack, NO_DRAFT } from "./answerDraft";

const written = (text: string, question = "card_1"): AnswerDraft => ({ text, seen: { question } });

describe("words that weren't taken", () => {
  it("come back as they were, for the same question", () => {
    expect(draftBack(written("to the first ten"), NO_DRAFT, "failed")).toEqual(
      written("to the first ten"),
    );
  });

  it("stand before what was written while they were on their way", () => {
    expect(draftBack(written("the photos"), written("and lighter"), "failed").text).toBe(
      "the photos\nand lighter",
    );
  });

  it("go to whatever is asked by then when their question is over", () => {
    expect(draftBack(written("yes"), NO_DRAFT, "refused")).toEqual({ text: "yes", seen: null });
  });
});
