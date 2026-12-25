import { describe, expect, it } from "vitest";

import { actionShownOf, isLongText, linkOfRow } from "./actionShown";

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
