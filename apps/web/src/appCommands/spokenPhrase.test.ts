import { APP_COMMANDS } from "@t3tools/shared/appCommands";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./brainBridge", () => ({
  sendToBrain: vi.fn(async () => true),
  alreadyDoneNote: (lines: readonly string[]) => lines.join("; "),
}));

import { __resetAppCommandBusForTests, registerAppCommandHandler } from "./commandBus";
import {
  answerPillCommand,
  isChatVoiceCommand,
  isSpokenStop,
  routeSpokenPhrase,
  setGrammarContextProvider,
} from "./spokenPhrase";

const ran: string[] = [];

beforeEach(() => {
  __resetAppCommandBusForTests();
  ran.length = 0;
  setGrammarContextProvider(() => ({ botNames: [{ id: "cooper", name: "Cooper" }] }));
  // Everything could run on screen: only the chat's own filter decides.
  for (const spec of APP_COMMANDS) {
    registerAppCommandHandler(spec.id, () => {
      ran.push(spec.id);
      return { ok: true, summary: spec.id };
    });
  }
});

afterEach(() => __resetAppCommandBusForTests());

const inChat = (phrase: string) =>
  routeSpokenPhrase(phrase, { source: "voice", botId: "cooper", allow: isChatVoiceCommand });

describe("voice in a bot's chat", () => {
  it.each([
    "Стоп.",
    "Хватит",
    "Stop",
    "Отмени.",
    "Файлы.",
    "Настройки.",
    "Home.",
    "Доска.",
    "Сохрани.",
    "Удали последнее предложение",
    "Заголовок придумай для статьи про кофе",
    "Title ideas for my post",
    "Открой index.html",
    "open package.json",
    "Корректор нашёл три ошибки в договоре. Исправь их.",
  ])("«%s» goes to the bot as said", (phrase) => {
    expect(inChat(phrase)).toBe(false);
    expect(ran).toEqual([]);
  });

  it("making or opening a document and the panel still run at once", () => {
    expect(inChat("Сделай документ про январский запуск")).toBe(true);
    expect(inChat("Закрой панель")).toBe(true);
    expect(ran).toEqual(["doc.new", "panel.close"]);
  });

  it("«Стоп» is recognised so the chat can stop the bot's work", () => {
    expect(isSpokenStop("Стоп.")).toBe(true);
    expect(isSpokenStop("Stop")).toBe(true);
    expect(isSpokenStop("Стоп диктовка")).toBe(false);
    expect(isSpokenStop("Остановись на минутку и подумай")).toBe(false);
  });
});

describe("the window's side of a pill command", () => {
  it("takes the command before running it", async () => {
    const accept = vi.fn(() => true);
    const result = await answerPillCommand(
      {
        id: "nav.open",
        args: { place: "files" },
        phrase: "открой файлы",
        botId: null,
        reveal: true,
      },
      accept,
    );
    expect(accept).toHaveBeenCalledOnce();
    expect(result.ok).toBe(true);
    expect(ran).toEqual(["nav.open"]);
  });

  it("a command the pill already gave up on is not run (it went to the brain)", async () => {
    const result = await answerPillCommand(
      { id: "doc.new", args: {}, phrase: "сделай документ", botId: "cooper", reveal: true },
      () => false,
    );
    expect(result).toEqual({ ok: false, reason: "timeout" });
    expect(ran).toEqual([]);
  });

  it("nothing to run it: back to the brain without taking it", async () => {
    __resetAppCommandBusForTests();
    const accept = vi.fn(() => true);
    const result = await answerPillCommand(
      {
        id: "doc.heading",
        args: { text: "x" },
        phrase: "заголовок: x",
        botId: null,
        reveal: false,
      },
      accept,
    );
    expect(result).toEqual({ ok: false, reason: "no-handler" });
    expect(accept).not.toHaveBeenCalled();
  });
});
