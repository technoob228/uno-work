import { describe, expect, it } from "vitest";

import {
  addressedBot,
  classifyDictationPhrase,
  matchExactCommand,
  soundKey,
  spokenUrl,
} from "./commandGrammar";
import {
  APP_COMMANDS,
  appCommandIdFromToolName,
  appCommandToolName,
  appCommandToolSpecs,
} from "@t3tools/shared/appCommands";

const bots = [
  { id: "b-cooper", name: "Cooper" },
  { id: "b-uno", name: "Uno" },
];

describe("matchExactCommand — Russian", () => {
  it.each([
    ["Сделай документ про январский запуск.", "doc.new", { title: "Январский запуск" }],
    ["Новый документ", "doc.new", {}],
    ["Заголовок: цели на январь.", "doc.heading", { text: "Цели на январь", level: 2 }],
    ["Подзаголовок — риски", "doc.heading", { text: "Риски", level: 3 }],
    ["Новый абзац.", "doc.new_paragraph", {}],
    ["Удали последнее предложение", "doc.delete_last", { unit: "sentence" }],
    ["удали последнее слово!", "doc.delete_last", { unit: "word" }],
    ["Удали последний абзац", "doc.delete_last", { unit: "paragraph" }],
    ["Сохрани.", "doc.mark_version", {}],
    ["Отмени", "app.undo", {}],
    ["Верни", "app.redo", {}],
    ["Стоп!", "app.stop", {}],
    ["Диктую", "doc.dictate", { on: true }],
    ["Стоп диктовка", "doc.dictate", { on: false }],
    ["Открой доску", "nav.open", { place: "board" }],
    ["Закрой панель", "panel.close", {}],
    ["К Куперу", "nav.bot", { bot: "b-cooper" }],
    ["Открой gmail.com", "browser.open", { url: "https://gmail.com/" }],
    ["Открой uno точка place", "browser.open", { url: "https://uno.place/" }],
  ])("%s", (phrase, id, args) => {
    expect(matchExactCommand(phrase, { botNames: bots })).toEqual({ id, args });
  });
});

describe("matchExactCommand — English", () => {
  it.each([
    ["New document about the launch", "doc.new", { title: "The launch" }],
    ["Heading: January goals.", "doc.heading", { text: "January goals", level: 2 }],
    ["New paragraph", "doc.new_paragraph", {}],
    ["Delete the last sentence.", "doc.delete_last", { unit: "sentence" }],
    ["Save", "doc.mark_version", {}],
    ["Undo", "app.undo", {}],
    ["Redo.", "app.redo", {}],
    ["Stop", "app.stop", {}],
    ["Dictate", "doc.dictate", { on: true }],
    ["Stop dictation", "doc.dictate", { on: false }],
    ["Open Cooper", "nav.bot", { bot: "b-cooper" }],
    ["Open the board", "nav.open", { place: "board" }],
    ["Close the panel", "panel.close", {}],
  ])("%s", (phrase, id, args) => {
    expect(matchExactCommand(phrase, { botNames: bots })).toEqual({ id, args });
  });
});

describe("matchExactCommand — text that only looks like a command", () => {
  it.each([
    "И тогда мы сохраним отчёт до пятницы",
    "Сохрани это в памяти и напомни завтра",
    "Заголовок у этой статьи слишком длинный",
    "Heading is too long here",
    "Новый документ уже лежит в папке",
    "Отмени встречу с Андреем",
    "Открой почту",
    "Купер сказал, что всё готово",
    "",
  ])("%s", (phrase) => {
    expect(matchExactCommand(phrase, { botNames: bots })).toBeNull();
  });

  it("opens a recent doc only on a single exact match", () => {
    const recentDocs = [
      { id: "d1", title: "Launch plan.md" },
      { id: "d2", title: "Launch plan v2.md" },
    ];
    expect(matchExactCommand("Open launch plan", { recentDocs })).toEqual({
      id: "doc.open",
      args: { doc: "d1" },
    });
    expect(matchExactCommand("Open launch", { recentDocs })).toBeNull();
  });
});

describe("names", () => {
  it("hears Cooper in Russian cases", () => {
    expect(soundKey("Cooper")).toBe(soundKey("Купер"));
    expect(matchExactCommand("Перейди к Куперу", { botNames: bots })?.args).toEqual({
      bot: "b-cooper",
    });
  });

  it("rule (б): an address goes to the bot", () => {
    expect(addressedBot("Уно, сократи этот абзац", bots)).toEqual({
      id: "b-uno",
      rest: "сократи этот абзац",
    });
    expect(addressedBot("Уно сократи этот абзац", bots)).toBeNull();
  });
});

describe("classifyDictationPhrase", () => {
  const context = { botNames: bots };
  it("a command needs the whole phrase and a pause", () => {
    expect(classifyDictationPhrase("Новый абзац.", { context, pauseAfterMs: 500 }).kind).toBe(
      "command",
    );
    expect(classifyDictationPhrase("Новый абзац.", { context, pauseAfterMs: 120 }).kind).toBe(
      "text",
    );
    expect(
      classifyDictationPhrase("Мы начинаем новый абзац истории компании.", {
        context,
        pauseAfterMs: 900,
      }).kind,
    ).toBe("text");
  });

  it("navigation does not end dictation mid-text", () => {
    expect(classifyDictationPhrase("Открой доску", { context, pauseAfterMs: 900 }).kind).toBe(
      "text",
    );
  });

  it("rules (б) and (в) go to the brain", () => {
    expect(
      classifyDictationPhrase("Уно, найди продажи за декабрь", { context, pauseAfterMs: 0 }),
    ).toEqual({
      kind: "brain",
      botId: "b-uno",
      text: "найди продажи за декабрь",
    });
    expect(
      classifyDictationPhrase("сократи вступление", {
        context,
        pauseAfterMs: 0,
        nextPhraseToBrain: true,
      }).kind,
    ).toBe("brain");
  });
});

describe("registry", () => {
  it("has every row of §4.8 and unique ids", () => {
    const ids = APP_COMMANDS.map((spec) => spec.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(29);
  });

  it("tool names round-trip and not-built tools say so", () => {
    for (const spec of APP_COMMANDS) {
      expect(appCommandIdFromToolName(appCommandToolName(spec.id))).toBe(spec.id);
    }
    const withAll = appCommandToolSpecs({ includeNotBuilt: true });
    const board = withAll.find((tool) => tool.function.name === "app_board_move_card");
    expect(board?.function.description).toContain("NOT BUILT YET");
    expect(appCommandToolSpecs().some((tool) => tool.function.name === "app_board_move_card")).toBe(
      false,
    );
  });

  it("spoken urls", () => {
    expect(spokenUrl("gmail точка com")).toBe("https://gmail.com/");
    expect(spokenUrl("почту")).toBeNull();
    // A file name is never a site (https://readme.md/ is somebody's real domain).
    expect(spokenUrl("readme.md")).toBeNull();
    expect(spokenUrl("index.html")).toBeNull();
    expect(spokenUrl("package.json")).toBeNull();
    expect(spokenUrl("plan.md")).toBeNull();
    expect(spokenUrl("uno.place")).toBe("https://uno.place/");
    expect(spokenUrl("notes.app")).toBeNull();
    expect(spokenUrl("logo.ai")).toBeNull();
    expect(spokenUrl("uno точка app")).toBe("https://uno.app/");
    expect(spokenUrl("https://example.md")).toBe("https://example.md/");
  });

  it("the title ends where a request to the bot starts", () => {
    expect(matchExactCommand("Сделай документ по продажам и пришли мне", {})).toEqual({
      id: "doc.new",
      args: { title: "Продажам" },
    });
    expect(matchExactCommand("Make a doc about sales and send it to me", {})?.args).toEqual({
      title: "Sales",
    });
  });

  it("«открой README.md» opens the document or goes to the brain, never a site", () => {
    expect(matchExactCommand("Открой README.md", {})).toBeNull();
    expect(matchExactCommand("open package.json", {})).toBeNull();
    expect(matchExactCommand("Открой index.html", {})).toBeNull();
    expect(
      matchExactCommand("открой plan.md", { recentDocs: [{ id: "p1", title: "plan.md" }] }),
    ).toEqual({ id: "doc.open", args: { doc: "p1" } });
  });

  it("outside dictation a heading needs a colon, a full stop or a dash after the keyword", () => {
    expect(matchExactCommand("Заголовок придумай для статьи про кофе", {})).toBeNull();
    expect(matchExactCommand("Title ideas for my post", {})).toBeNull();
    expect(matchExactCommand("Heading. January goals.", {})?.id).toBe("doc.heading");
    // Dictating: the pause before the words decides (the planner), not the punctuation.
    expect(matchExactCommand("Подзаголовок риски", { dictating: true })).toEqual({
      id: "doc.heading",
      args: { text: "Риски", level: 3 },
    });
    expect(
      classifyDictationPhrase("Заголовок, цели на январь", { pauseAfterMs: 600 }),
    ).toMatchObject({ kind: "command", command: { id: "doc.heading" } });
  });

  it('"Сохрани её" saves (live run 18.12)', () => {
    expect(matchExactCommand("Сохрани её.", {})?.id).toBe("doc.mark_version");
    expect(matchExactCommand("Сохраним отчёт до пятницы", {})).toBeNull();
  });
});
