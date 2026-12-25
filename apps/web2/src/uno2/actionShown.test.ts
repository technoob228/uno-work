import { describe, expect, it } from "vitest";

import { actionShownOf, allowsAction, isLongText, linkOfRow, showsOfQuestion } from "./actionShown";
import type { BotMessage } from "./types";

const shows = {
  ask: "Send this email?",
  kind: "mail" as const,
  lang: "en" as const,
  rows: [["To", "anna@kim.example"]] as const,
  texts: [["Message", "Hi"]] as const,
};

describe("actionShownOf", () => {
  it("reads the approval itself and a question shown once more", () => {
    expect(actionShownOf({ meta: { shows } })).toEqual(shows);
    expect(actionShownOf({ shows })).toEqual(shows);
    expect(actionShownOf({})).toBeNull();
  });

  it("draws nothing when one of its parts can't be read", () => {
    const bad = [
      { ...shows, rows: [["To", "a@b.example"], ["Bcc"]] },
      { ...shows, rows: [["To", 5]] },
      { ...shows, texts: "Hi" },
      { ...shows, ask: " " },
      { ...shows, rows: [], texts: [] },
      "Send?",
    ];
    for (const value of bad) expect(actionShownOf({ meta: { shows: value as never } })).toBeNull();
  });
});

it("folds only what is long", () => {
  expect(isLongText("Hi Anna,\n\nMonday at 12:00 works.")).toBe(false);
  expect(isLongText("a ".repeat(400))).toBe(true);
  expect(isLongText("line\n".repeat(13))).toBe(true);
});

it("makes a link only of a file or a page", () => {
  expect(linkOfRow("https://drive.google.com/open?id=1")).toBe("https://drive.google.com/open?id=1");
  expect(linkOfRow("https://drive.google.com.evil.example/x")).toBeNull();
  expect(linkOfRow("see https://www.notion.so/1")).toBeNull();
});

it("folds sooner in the panel", () => {
  const letter = "Hi Anna,\n\nMonday at 12:00 works.\n\nBest,\nMark";
  expect([isLongText(letter), isLongText(letter, true)]).toEqual([false, true]);
});

describe("showsOfQuestion: the parts of a task's question, from its card in the chat", () => {
  const question = "Send this email?\nTo: anna@kim.example";
  const said = (...cards: object[]) => ({ cards }) as unknown as Pick<BotMessage, "cards">;
  const card = { kind: "choice", id: "card_1", question, options: [], meta: { shows } };

  it("by its number, shown again or not", () => {
    expect(showsOfQuestion([said(card), said()], "card_1", question)).toEqual(shows);
    const { meta: _meta, ...bare } = card;
    const again = { ...bare, id: "card_9", question_id: "card_1", shows };
    expect(showsOfQuestion([said(again)], "card_1", question)).toEqual(shows);
  });

  it("nothing for another question, other words or a card without parts", () => {
    expect(showsOfQuestion([said(card)], "card_2", question)).toBeNull();
    expect(showsOfQuestion([said(card)], "card_1", `${question}, bob@x.example`)).toBeNull();
    expect(showsOfQuestion([said({ ...card, meta: {} })], "card_1", question)).toBeNull();
    expect(showsOfQuestion([], "card_1", question)).toBeNull();
  });
});

it("knows the button that lets a service do it, numbered too", () => {
  const button = (value: string) => [{ label: "Allow once", value }];
  expect(allowsAction(button("approve_connector_action@card_1"))).toBe(true);
  expect(allowsAction(button("yes@card_1"))).toBe(false);
  expect(allowsAction([{ label: "Allow once" }])).toBe(false);
});
