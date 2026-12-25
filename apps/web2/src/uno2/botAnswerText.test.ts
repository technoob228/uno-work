import { describe, expect, it } from "vitest";

import { answerParts, ownWords, withLineBreaks } from "./botAnswerText";

/** `·` stands for the break: a text file with spaces at the end of a line is hard to read. */
const broken = (text: string) => withLineBreaks(text).replace(/ {2}$/gm, "·");
const bare = (text: string) => text.replace(/[ \t]+$/gm, "");

describe("a line break in an answer", () => {
  it("stays a line break", () => {
    expect(broken("Сделал три вещи:\nпереписал заголовок\nубрал лишнее\nпоменял кнопку")).toBe(
      "Сделал три вещи:·\nпереписал заголовок·\nубрал лишнее·\nпоменял кнопку",
    );
    expect(broken("Shop: open\nKitchen: closed\n\nBack at 9")).toBe(
      "Shop: open·\nKitchen: closed\n\nBack at 9",
    );
  });

  it("stays one in a quote, and the author of the quote gets a line of their own", () => {
    expect(broken("> Came at eleven, no brioche left.\n> A review, Saturday\n\nNoted.")).toBe(
      "> Came at eleven, no brioche left.·\n> A review, Saturday\n\nNoted.",
    );
    expect(broken("> - one\n> - two\n>\n> a\n> b")).toBe("> - one\n> - two\n>\n> a·\n> b");
  });

  it("is kept where it is written already, and nothing is added at the end", () => {
    expect(withLineBreaks("one  \ntwo\\\nthree")).toBe("one  \ntwo\\\nthree");
    expect(withLineBreaks("one line")).toBe("one line");
    expect(withLineBreaks("")).toBe("");
    expect(withLineBreaks("a\r\nb")).toBe("a  \nb");
  });

  it.each([
    ["code", "```js\nif (left <= 10)\n  show(left)\n```"],
    ["code that never ends", "Look:\n\n~~~\na\nb"],
    ["code with a fence inside", "````md\n```js\na\n```\nb\n````"],
    ["code by indentation", "Run:\n\n    npm i\n    npm test"],
    ["code in a list", "1. Run\n   ```sh\n   a\n   b\n   ```\n2. Done"],
    ["code that goes over a line", "Call `make\nbuild` first"],
    ["a list", "- one\n- two\n  and more of two\n- three"],
    ["a numbered list with details", "1. **Rye**\n   64 orders\n2. **Brioche**\n   sold out"],
    ["a list right after its title", "What I did:\n- one\n- two"],
    ["a paragraph inside a list item", "- one\n\n  goes on\n  here\n\n- two"],
    ["a table", "| Bread | Sold |\n|:--|--:|\n| Rye | 186 |\n| Brioche | 94 |"],
    ["a table without side lines", "Bread | Sold\n--- | ---\nRye | 186\nBrioche | 94"],
    ["headings", "# Week\n## Sales\nUp by 9 %\n\nRye\n---"],
    ["a rule between lines", "one\n\n***\n\ntwo"],
    ["HTML", "<details>\n<summary>More</summary>\nText\n</details>"],
    [
      "a text folded at a fixed width",
      "The shop window photos are ready and two of them are picked for the front\npage, the rest wait for the evening light. I will send the new ones on\nMonday together with the poster.",
    ],
    [
      "a folded text in Russian",
      "Картинки для витрины готовы, и две из них уже стоят на главной странице, а\nостальные ждут вечернего света. Новые пришлю в понедельник вместе с\nплакатом.",
    ],
    [
      "a folded text without capitals",
      "تم تجهيز صور واجهة المتجر وتم اختيار اثنتين منها للصفحة الأولى من الموقع الجديد\nوالباقي ينتظر ضوء المساء وسأرسل الصور الجديدة يوم الاثنين مع الملصق الجديد للعيد\nإن شاء الله",
    ],
  ])("is left alone in %s", (_what, text) => {
    expect(withLineBreaks(text)).toBe(text);
  });

  it("is a break in any language", () => {
    expect(broken("今天的订单\n一共六个\n全部付款")).toBe("今天的订单·\n一共六个·\n全部付款");
    expect(broken("الطلبات اليوم\nستة طلبات")).toBe("الطلبات اليوم·\nستة طلبات");
  });

  it("goes on after a list, a table and code", () => {
    expect(
      broken("- one\n- two\n\na\nb\n\n| x |\n|---|\n| y |\n\nc\nd\n\n```\n1\n2\n```\ne\nf"),
    ).toBe("- one\n- two\n\na·\nb\n\n| x |\n|---|\n| y |\n\nc·\nd\n\n```\n1\n2\n```\ne·\nf");
    // A list in the middle of a text starts only with 1: this is a date.
    expect(broken("Открываемся\n24. декабря")).toBe("Открываемся·\n24. декабря");
  });

  it("never changes a word", () => {
    const text = [
      "# A\nb\nc",
      "> q\n> w\nlazy\nend",
      "1. a\n   b\n\n   c\n   d",
      "x | y\nno table",
      "\\\n*a\nb*",
      "```\nopen",
      "a\n\n\n\nb\nc\n",
    ].join("\n\n");
    expect(bare(withLineBreaks(text))).toBe(bare(text));
    expect(bare(withLineBreaks(withLineBreaks(text)))).toBe(bare(text));
  });
});

const WHY = "to work on “demo-work” I need your permission to run commands there. Ask me here";

describe("what the service writes under the bot's words", () => {
  it("is a status, names and one reason for all who share it", () => {
    const own = "The photos are ready.";
    const text = `${own}\n\nStill in progress: Holiday poster, Bread, rolls and more.\nNot all of it is done: Check paying - ${WHY}.\nIt didn't work out: Update prices - ${WHY}.\nNot all of it is done: Letter to regulars - ${WHY}.\nIt didn't work out: Preorder page - the computer was off.\nWaiting for your answer: Opening day.`;
    expect(answerParts(text, own)).toEqual([
      { kind: "words", text: own },
      {
        kind: "work",
        groups: [
          // Names may have commas inside: they stay in one line.
          {
            notes: [
              { label: "Still in progress", names: ["Holiday poster, Bread, rolls and more"] },
            ],
            reason: "",
          },
          {
            notes: [
              { label: "Not all of it is done", names: ["Check paying", "Letter to regulars"] },
              { label: "It didn't work out", names: ["Update prices"] },
            ],
            reason: `${WHY}.`,
          },
          {
            notes: [{ label: "It didn't work out", names: ["Preorder page"] }],
            reason: "the computer was off.",
          },
          { notes: [{ label: "Waiting for your answer", names: ["Opening day"] }], reason: "" },
        ],
      },
    ]);
  });

  it("is read in Russian, and in an answer that has no other words", () => {
    const line = "Не вышло: Обновить цены в меню - закончился лимит.";
    const work = {
      kind: "work",
      groups: [
        {
          notes: [{ label: "Не вышло", names: ["Обновить цены в меню"] }],
          reason: "закончился лимит.",
        },
      ],
    };
    expect(answerParts(line, "")).toEqual([work]);
    expect(answerParts(`Готово.\n\n${line}\n\nВзял в работу: «Плакат».`, "Готово.")).toEqual([
      { kind: "words", text: "Готово." },
      work,
      { kind: "words", text: "Взял в работу: «Плакат»." },
    ]);
  });

  it("may be a paragraph for each kind, with a list of reasons and what the person has to press", () => {
    const own = "Готово не всё.";
    const text = `${own}\n\nЕщё в работе: Обзор цен, Тесты оплаты.\n\nСделано не всё: Перевод - сервер проверок не отвечает.\n\nНе вышло:\n- Письмо, Баннер: сервер проверок не отвечает\n- Карта сайта: нет доступа к папке public\n- Меню\n\nЖдёт твоего ответа: Скидки.\n\nЖдёт твоего нажатия (Разреши выполнять команды на «demo-work»): Вход, Оплата.`;
    expect(answerParts(text, own)).toEqual([
      { kind: "words", text: own },
      {
        kind: "work",
        groups: [
          { notes: [{ label: "Ещё в работе", names: ["Обзор цен, Тесты оплаты"] }], reason: "" },
          {
            notes: [
              { label: "Сделано не всё", names: ["Перевод"] },
              { label: "Не вышло", names: ["Письмо, Баннер"] },
            ],
            reason: "сервер проверок не отвечает.",
          },
          {
            notes: [{ label: "Не вышло", names: ["Карта сайта"] }],
            reason: "нет доступа к папке public.",
          },
          { notes: [{ label: "Не вышло", names: ["Меню"] }], reason: "" },
          { notes: [{ label: "Ждёт твоего ответа", names: ["Скидки"] }], reason: "" },
          {
            notes: [{ label: "Ждёт твоего нажатия", names: ["Вход, Оплата"] }],
            reason: "Разреши выполнять команды на «demo-work».",
          },
        ],
      },
    ]);
  });

  it("a list the bot itself wrote under such a word stays a list", () => {
    const text = "Не вышло:\n- **Письмо**: сервер лежит\n- Баннер: то же";
    expect(answerParts(text)).toEqual([{ kind: "words", text }]);
    expect(answerParts(text, text)).toEqual([{ kind: "words", text }]);
  });

  it("is told apart in an older message only as a paragraph of such lines", () => {
    const lines = "Ещё в работе: Плакат.\nНе вышло: Цены - закончился лимит.";
    expect(
      answerParts(`Вот что есть.\n\n${lines}\n\nПродолжить?`).map((part) => part.kind),
    ).toEqual(["words", "work", "words"]);
    for (const text of [
      "Не вышло: Цены - закончился лимит.",
      `Вот:\n${lines}`,
      `${lines}\nПродолжить?`,
      `\`\`\`\nlog\n\n${lines}\n\nend\n\`\`\``,
      "Не вышло: придумать имя. Не вышло: открыть лавку.",
      "Still in progress\nIt didn't work out",
    ]) {
      expect(answerParts(text)).toEqual([{ kind: "words", text }]);
    }
  });

  it("finds the reason of a task whose name has a dash too", () => {
    const groups = (text: string) =>
      answerParts(text, "").flatMap((part) => (part.kind === "work" ? part.groups : []));
    // The other task has the same reason, so the dash before it is the one.
    expect(
      groups(
        "Не вышло: Сайт - витрина - нет доступа - включи его.\nНе вышло: Меню - нет доступа - включи его.",
      ),
    ).toEqual([
      {
        notes: [{ label: "Не вышло", names: ["Сайт - витрина", "Меню"] }],
        reason: "нет доступа - включи его.",
      },
    ]);
    // No reason at all: it is all a name.
    expect(groups("It didn't work out: Site - New version.")).toEqual([
      { notes: [{ label: "It didn't work out", names: ["Site - New version"] }], reason: "" },
    ]);
  });

  it("loses nothing: every word is in one of the parts", () => {
    const text = `Два слова.\n\nЕщё в работе: А, Б.\nНе вышло: В - нет сети.\nНе вышло: Г.\nЖдёт твоего ответа: Д.\n\nИ хвост.`;
    const said = answerParts(text, "Два слова.").flatMap((part) =>
      part.kind === "words"
        ? [part.text]
        : part.groups.flatMap((group) => [
            ...group.notes.flatMap((note) => [note.label, ...note.names]),
            group.reason,
          ]),
    );
    const words = (from: string) => (from.match(/[\p{L}\p{N}]+/gu) ?? []).toSorted();
    expect(words(said.join(" "))).toEqual(words(text));
  });

  it("does not believe `own` that is not the start of the text", () => {
    const text = "One\n\nTwo";
    expect(answerParts(text, "Other")).toEqual([{ kind: "words", text }]);
    expect(ownWords({ own: "One" })).toBe("One");
    expect(ownWords({ own: "" })).toBe("");
    expect(ownWords({ own: 5 })).toBeNull();
    expect(ownWords({})).toBeNull();
  });
});
