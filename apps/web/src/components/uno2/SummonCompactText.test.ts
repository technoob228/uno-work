import { describe, expect, it } from "vitest";

import { parseCompactBlocks, parseCompactInline, plainCompactLine } from "./SummonCompactText";

describe("SummonCompactText parsing", () => {
  it("links never swallow JSON around them", () => {
    const nodes = parseCompactInline('{"url":"https://mail.google.com","reason":"почта"}');
    const links = nodes.filter((n) => n.kind === "link");
    expect(links).toEqual([
      { kind: "link", label: "mail.google.com", href: "https://mail.google.com" },
    ]);
  });

  it("keeps sentence punctuation out of bare links and reads markdown links", () => {
    expect(parseCompactInline("Открыл https://github.com/uno.")).toEqual([
      { kind: "text", text: "Открыл " },
      { kind: "link", label: "github.com/uno", href: "https://github.com/uno" },
      { kind: "text", text: "." },
    ]);
    expect(parseCompactInline("[Доска](https://console.uno.place/board) и **важно**")).toEqual([
      { kind: "link", label: "Доска", href: "https://console.uno.place/board" },
      { kind: "text", text: " и " },
      { kind: "bold", text: "важно" },
    ]);
  });

  it("splits paragraphs, lists and code blocks", () => {
    expect(
      parseCompactBlocks("Три задачи:\n\n1. Деплой\n2. Счёт\n- а\n```\ngit status\n```"),
    ).toEqual([
      { kind: "p", text: "Три задачи:" },
      { kind: "ol", items: ["Деплой", "Счёт"] },
      { kind: "ul", items: ["а"] },
      { kind: "code", text: "git status" },
    ]);
  });
});

describe("plainCompactLine", () => {
  it("drops markdown marks for the one-line Last chip", () => {
    expect(plainCompactLine("I navigated Chrome to **mail.google.com** (Gmail).")).toBe(
      "I navigated Chrome to mail.google.com (Gmail).",
    );
    expect(plainCompactLine("- Open [the docs](https://uno.place/docs) and run `bun lint`")).toBe(
      "Open the docs and run bun lint",
    );
  });
});
