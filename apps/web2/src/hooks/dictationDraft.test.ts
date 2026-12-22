import { describe, expect, it } from "vitest";

import {
  dictationErrorMessage,
  joinDictationSegments,
  resolveDictationInsert,
  resolveLiveDictationRevert,
  resolveLiveDictationUpdate,
  startLiveDictation,
  tidyDictationText,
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
    const startAnchor = startLiveDictation(draft("Привет", 6));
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
    const anchor = startLiveDictation(draft("", 0));
    expect(resolveLiveDictationUpdate(anchor, draft("", 0, "chat-b"), "hello")).toEqual({
      kind: "elsewhere",
    });
  });

  it("joins committed segments and partial without duplicating overlap", () => {
    expect(joinDictationSegments(["Первая фраза."], "вторая")).toBe("Первая фраза. вторая");
    expect(joinDictationSegments(["Первая фраза."], "Первая фраза.")).toBe("Первая фраза.");
  });
});

describe("live dictation in a box the person also uses", () => {
  /** A chat box: `say` is a new version of the phrase, `edit` is the person's own change. */
  const box = (text = "", cursor = text.length) => {
    let current = text;
    let anchor = startLiveDictation(draft(text, cursor));
    return {
      say(transcript: string) {
        const update = resolveLiveDictationUpdate(anchor, draft(current, 0), transcript);
        if (update.kind !== "replace") return;
        current = current.slice(0, update.start) + update.insertion + current.slice(update.end);
        anchor = update.nextAnchor;
        expect(current).toBe(anchor.text);
      },
      edit(change: (text: string) => string) {
        current = change(current);
      },
      cancel() {
        const revert = resolveLiveDictationRevert(anchor, draft(current));
        if (revert.kind === "revert") {
          current = current.slice(0, revert.start) + current.slice(revert.end);
        }
      },
      text: () => current,
    };
  };

  it("writes each new version over the last one, wherever the caret is", () => {
    const chat = box();
    chat.say("We can try to o");
    chat.say("We can try to other——");
    chat.say("We can try to understand the New York Times effect.");
    expect(chat.text()).toBe("We can try to understand the New York Times effect.");
  });

  it("follows the words when the person types before or after them", () => {
    const chat = box("Note: ");
    chat.say("buy milk");
    chat.edit((text) => `Important! ${text}`);
    chat.say("buy milk and bread");
    chat.edit((text) => `${text}, thanks`);
    chat.say("buy milk and bread tomorrow");
    expect(chat.text()).toBe("Important! Note: buy milk and bread tomorrow, thanks");
  });

  it("adds only the new words once the person has edited what was heard", () => {
    const chat = box();
    chat.say("Fix the login bug in");
    chat.edit((text) => text.replace("login", "sign-in"));
    chat.say("Fix the login bug in the app");
    chat.say("Fix the login bug in the app today.");
    expect(chat.text()).toBe("Fix the sign-in bug in the app today.");
  });

  it("does not bring back a message that was sent mid-phrase", () => {
    const chat = box();
    chat.say("Deploy it now");
    chat.edit(() => "");
    chat.say("Deploy it now");
    expect(chat.text()).toBe("");
    chat.say("Deploy it now and tell Andrey");
    expect(chat.text()).toBe("and tell Andrey");
  });

  it("takes the words back on cancel and leaves the person's text", () => {
    const chat = box("Hello");
    chat.say("wor");
    chat.edit((text) => `Oh. ${text}`);
    chat.cancel();
    expect(chat.text()).toBe("Oh. Hello");
  });
});

describe("tidyDictationText", () => {
  it("replaces Chinese punctuation in Russian and English speech", () => {
    expect(tidyDictationText("Well，  you can tell。Music loud，  and slow。")).toBe(
      "Well, you can tell. Music loud, and slow.",
    );
    expect(tidyDictationText("Привет， как дела？")).toBe("Привет, как дела?");
  });

  it("leaves Chinese text as it is", () => {
    expect(tidyDictationText("你好，世界。")).toBe("你好，世界。");
  });
});
