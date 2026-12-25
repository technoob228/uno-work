import { beforeEach, describe, expect, it } from "vitest";

import { type AnswerDraft, NO_DRAFT, writeDraft } from "./answerDraft";
import { draftAfterSend, panelDraft, usePanelDrafts } from "./panelDrafts";

const draft = (text: string, question?: string): AnswerDraft => ({ text, seen: { question } });

describe("words written in the panel", () => {
  beforeEach(() => usePanelDrafts.setState({ drafts: {} }));

  it("stay with their bot and place", () => {
    const { write } = usePanelDrafts.getState();
    write("scout|task:t1", (now) => writeDraft(now, "make it shorter", undefined));
    expect(panelDraft("scout|task:t1").text).toBe("make it shorter");
    expect(panelDraft("fern|task:t1")).toBe(NO_DRAFT);
    write("scout|task:t1", () => NO_DRAFT);
    expect(usePanelDrafts.getState().drafts).toEqual({});
  });

  it("are gone once sent, but not what was added meanwhile", () => {
    const sent = draft("first", "card_1");
    expect(draftAfterSend(sent, sent, "sent")).toBe(NO_DRAFT);
    expect(draftAfterSend(draft("first and second"), sent, "sent").text).toBe("and second");
    expect(draftAfterSend(draft("another"), sent, "sent").text).toBe("another");
  });

  it("come back when they didn't go out", () => {
    const sent = draft("first", "card_1");
    expect(draftAfterSend(NO_DRAFT, sent, "failed")).toEqual(sent);
    expect(draftAfterSend(draft("second"), sent, "failed").text).toBe("first\nsecond");
    expect(draftAfterSend(sent, sent, "refused")).toEqual({ text: "first", seen: null });
  });
});
