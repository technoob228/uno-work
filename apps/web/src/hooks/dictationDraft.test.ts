import { describe, expect, it } from "vitest";

import {
  dictationErrorMessage,
  joinDictationSegments,
  resolveDictationInsert,
  resolveLiveDictationRevert,
  resolveLiveDictationUpdate,
} from "./dictationDraft";

const draft = (text: string, cursor = text.length, owner = "chat-a") => ({ owner, text, cursor });

describe("resolveDictationInsert", () => {
  it("puts the words at the caret they were recorded at", () => {
    expect(
      resolveDictationInsert(draft("Fix  please", 4), draft("Fix  please", 4), "the bug"),
    ).toEqual({ kind: "insert", at: 4, insertion: "the bug" });
    expect(resolveDictationInsert(draft("Hello"), draft("Hello"), " world ")).toEqual({
      kind: "insert",
      at: 5,
      insertion: " world",
    });
  });

  it("adds a space after when the caret sits before a word", () => {
    expect(resolveDictationInsert(draft("please", 0), draft("please", 0), "Fix it")).toEqual({
      kind: "insert",
      at: 0,
      insertion: "Fix it ",
    });
  });

  it("never splits what the person typed while it transcribed: the words go at the end", () => {
    expect(
      resolveDictationInsert(draft("Make a report", 5), draft("Make a sales report", 2), "for May"),
    ).toEqual({ kind: "insert", at: "Make a sales report".length, insertion: " for May" });
  });

  it("keeps the words out of another chat", () => {
    expect(resolveDictationInsert(draft("", 0, "chat-a"), draft("", 0, "chat-b"), "hello")).toEqual(
      { kind: "elsewhere" },
    );
    expect(resolveDictationInsert(draft(""), null, "hello")).toEqual({ kind: "elsewhere" });
  });

  it("ignores an empty transcript", () => {
    expect(resolveDictationInsert(draft(""), draft(""), "   ")).toEqual({ kind: "empty" });
  });
});

describe("dictationErrorMessage", () => {
  it("says what to check when nothing was heard", () => {
    expect(
      dictationErrorMessage("Transcription failed: transcription response contained no text"),
    ).toBe("Didn't hear anything — check microphone access");
    expect(dictationErrorMessage("No speech was recognized.")).toBe(
      "Didn't hear anything — check microphone access",
    );
  });

  it("keeps the gateway's own sentence", () => {
    expect(dictationErrorMessage("You've used today's free dictation.")).toBe(
      "You've used today's free dictation.",
    );
  });

  it("says the recording is kept when it can be sent again", () => {
    expect(
      dictationErrorMessage("Transcription failed: transcription request failed with status 502", {
        kept: true,
      }),
    ).toBe("Voice service didn't respond — recording kept, click Retry");
    expect(dictationErrorMessage("fetch failed", { kept: true })).toBe(
      "Voice service didn't respond — recording kept, click Retry",
    );
    expect(dictationErrorMessage("You've used today's free dictation.", { kept: true })).toBe(
      "You've used today's free dictation. Recording kept — click Retry",
    );
    expect(dictationErrorMessage("No speech was recognized.", { kept: true })).toBe(
      "Didn't hear anything — check microphone access",
    );
  });
});

describe("live dictation range helpers", () => {
  it("streams incremental partial updates cleanly and reverts on cancel", () => {
    const startAnchor = { owner: "chat-a", start: 6, end: 6, lastInsertion: "" };
    const u1 = resolveLiveDictationUpdate(startAnchor, draft("Привет", 6), "почини");
    expect(u1.kind).toBe("replace");
    if (u1.kind !== "replace") return;
    expect(u1.insertion).toBe(" почини");

    const textAfter1 = "Привет" + u1.insertion;
    const u2 = resolveLiveDictationUpdate(u1.nextAnchor, draft(textAfter1), "почини диктовку");
    expect(u2.kind).toBe("replace");
    if (u2.kind !== "replace") return;
    expect(u2.start).toBe(6);
    expect(u2.end).toBe(13);
    expect(u2.insertion).toBe(" почини диктовку");

    const textAfter2 = textAfter1.slice(0, u2.start) + u2.insertion + textAfter1.slice(u2.end);
    expect(textAfter2).toBe("Привет почини диктовку");
    expect(resolveLiveDictationRevert(u2.nextAnchor, draft(textAfter2))).toEqual({
      kind: "revert",
      start: 6,
      end: 22,
    });
  });

  it("refuses to write live updates into a different chat", () => {
    const anchor = { owner: "chat-a", start: 0, end: 0, lastInsertion: "" };
    expect(resolveLiveDictationUpdate(anchor, draft("", 0, "chat-b"), "hello")).toEqual({
      kind: "elsewhere",
    });
  });

  it("joins committed segments and partial without duplicating overlap", () => {
    expect(joinDictationSegments(["Первая фраза."], "вторая")).toBe("Первая фраза. вторая");
    expect(joinDictationSegments(["Первая фраза."], "Первая фраза.")).toBe("Первая фраза.");
  });
});
