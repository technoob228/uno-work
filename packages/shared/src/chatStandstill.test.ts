import { describe, expect, it } from "vitest";

import { chatStandstill, questionAtEnd } from "./chatStandstill.ts";

const answer = (text: string) => ({ role: "assistant" as const, text });

describe("questionAtEnd", () => {
  it("takes only the question, not the report before it", () => {
    expect(
      questionAtEnd(
        "Письмо готово, лежит в drafts/letter.md. С какого адреса отправлять: shop@ или hello@?",
      ),
    ).toBe("С какого адреса отправлять: shop@ или hello@?");
    expect(questionAtEnd("Done.\n\n**Which region should it run in?** 🙂")).toBe(
      "Which region should it run in?",
    );
  });

  it("keeps the choices listed under the question", () => {
    expect(
      questionAtEnd(
        "I found two ways.\n\nWhich one do you prefer?\n- Keep the old page\n- Replace it",
      ),
    ).toBe("Which one do you prefer?\n- Keep the old page\n- Replace it");
  });

  it("does not break a question at a version or an address", () => {
    expect(questionAtEnd("Ship version 1.5 to shop.example.com today?")).toBe(
      "Ship version 1.5 to shop.example.com today?",
    );
  });

  it("finds none in an ordinary answer", () => {
    expect(questionAtEnd("Why was it slow? The images were not compressed. Fixed.")).toBeNull();
    expect(questionAtEnd("")).toBeNull();
  });
});

describe("chatStandstill", () => {
  it("a chat at work or with an open request says so itself", () => {
    expect(chatStandstill({ status: "running", last: answer("Which one?") })).toEqual({});
    expect(chatStandstill({ status: "waiting", last: answer("Which one?") })).toEqual({});
  });

  it("the plan's limit, as an error or as the last answer", () => {
    expect(
      chatStandstill({ status: "idle", last: answer("You've hit your usage limit · resets 3pm") }),
    ).toEqual({ stopped: "limit" });
    expect(
      chatStandstill({ status: "error", lastError: "You've hit your usage limit.", last: null }),
    ).toEqual({ stopped: "limit" });
  });

  it("broken off, or left without an answer", () => {
    expect(chatStandstill({ status: "error", lastError: "exit 1", last: null })).toEqual({
      stopped: "error",
    });
    expect(chatStandstill({ status: "idle", last: { role: "user", text: "Сожми фото" } })).toEqual({
      stopped: "unanswered",
    });
  });

  it("stopped by the person stays stopped", () => {
    expect(
      chatStandstill({
        status: "idle",
        stoppedByPerson: true,
        last: { role: "user", text: "Fix it" },
      }),
    ).toEqual({});
  });

  it("tells a question from an offer and from politeness", () => {
    expect(chatStandstill({ status: "idle", last: answer("Готово. Куда выложить?") })).toEqual({
      asks: "Куда выложить?",
    });
    expect(chatStandstill({ status: "idle", last: answer("Done. Want me to add tests?") })).toEqual(
      {
        asks: "Want me to add tests?",
        offer: true,
      },
    );
    expect(chatStandstill({ status: "idle", last: answer("Готово. Что-нибудь ещё?") })).toEqual({});
    expect(chatStandstill({ status: "idle", last: answer("Готово, всё сделано.") })).toEqual({});
  });
});
