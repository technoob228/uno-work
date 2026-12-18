import { describe, expect, it } from "vitest";

import { appCommandSpec } from "@t3tools/shared/appCommands";

import { type DictationAction, DictationPlanner } from "./dictationPlanner";

const bots = [{ id: "b-uno", name: "Uno" }];

function planner(nextToBrain = false) {
  let flag = nextToBrain;
  return new DictationPlanner({
    context: () => ({ botNames: bots }),
    undoable: (id) => appCommandSpec(id).undoable,
    takeNextToBrain: () => {
      const value = flag;
      flag = false;
      return value;
    },
  });
}

const notDraft = (actions: DictationAction[]) =>
  actions.filter((action) => action.type !== "draft");

describe("DictationPlanner", () => {
  it("words show grey, then go in as text when committed", () => {
    const p = planner();
    expect(p.update([], "Мы запускаемся")).toEqual([{ type: "draft", text: "Мы запускаемся" }]);
    expect(p.pause()).toEqual([]);
    expect(p.update(["Мы запускаемся в январе."], "")).toEqual([
      { type: "text", text: "Мы запускаемся в январе." },
      { type: "draft", text: "" },
    ]);
  });

  it("a command after a pause runs at once on the draft words, the text before it first", () => {
    // The sentence end the stream wrote marks where the speaker paused.
    const p = planner();
    expect(notDraft(p.update([], "Цены растут. Новый абзац."))).toEqual([
      { type: "text", text: "Цены растут." },
      {
        type: "command",
        command: { id: "doc.new_paragraph", args: {} },
        phrase: "Новый абзац.",
        speculative: true,
      },
    ]);

    const q = planner();
    q.update([], "Цены растут.");
    expect(q.pause()).toEqual([]);
    expect(notDraft(q.update([], "Цены растут. Новый абзац."))).toEqual([
      { type: "text", text: "Цены растут." },
      {
        type: "command",
        command: { id: "doc.new_paragraph", args: {} },
        phrase: "Новый абзац.",
        speculative: true,
      },
    ]);
    // The pause confirms it; the stream then commits the same words: nothing twice.
    expect(notDraft(q.pause())).toEqual([]);
    expect(notDraft(q.update(["Цены растут. Новый абзац."], ""))).toEqual([]);
    expect(notDraft(q.update(["Цены растут. Новый абзац."], "Дальше"))).toEqual([]);
  });

  it("more words after a speculative command roll it back; the words are text", () => {
    const p = planner();
    p.update([], "Новый абзац");
    const actions = notDraft(p.update([], "Новый абзац истории компании"));
    expect(actions).toEqual([{ type: "rollback", commandId: "doc.new_paragraph", undo: true }]);
    expect(notDraft(p.update(["Новый абзац истории компании."], ""))).toEqual([
      { type: "text", text: "Новый абзац истории компании." },
    ]);
  });

  it("a heading waits for the pause (its text may go on)", () => {
    const p = planner();
    expect(notDraft(p.update([], "Заголовок: цели на"))).toEqual([]);
    p.update([], "Заголовок: цели на январь.");
    expect(notDraft(p.pause())).toEqual([
      {
        type: "command",
        command: { id: "doc.heading", args: { text: "Цели на январь", level: 2 } },
        phrase: "Заголовок: цели на январь.",
        // The stream may still revise the words: a later change rolls the heading back.
        speculative: true,
      },
    ]);
    expect(notDraft(p.update([], "Заголовок: цели на январь и февраль."))).toEqual([
      { type: "rollback", commandId: "doc.heading", undo: true },
    ]);
  });

  it("a command after a sentence end in one committed segment", () => {
    const p = planner();
    expect(
      notDraft(p.update(["Это лишнее предложение. Удали последнее предложение."], "")),
    ).toEqual([
      { type: "text", text: "Это лишнее предложение." },
      {
        type: "command",
        command: { id: "doc.delete_last", args: { unit: "sentence" } },
        phrase: "Удали последнее предложение.",
      },
    ]);
  });

  it("a command without a way back is never run on words that may change", () => {
    const p = planner();
    p.update([], "Отмени.");
    expect(notDraft(p.pause())).toEqual([
      { type: "command", command: { id: "app.undo", args: {} }, phrase: "Отмени." },
    ]);
  });

  it("a phrase that only contains command words is text", () => {
    const p = planner();
    p.update([], "Мы откроем новый абзац истории.");
    expect(notDraft(p.pause())).toEqual([]);
    expect(notDraft(p.update(["Мы откроем новый абзац истории."], ""))).toEqual([
      { type: "text", text: "Мы откроем новый абзац истории." },
    ]);
  });

  it("a command committed by the stream (its own long pause) runs too", () => {
    const p = planner();
    expect(notDraft(p.update(["Удали последнее предложение."], ""))).toEqual([
      {
        type: "command",
        command: { id: "doc.delete_last", args: { unit: "sentence" } },
        phrase: "Удали последнее предложение.",
      },
    ]);
  });

  it("rule (б): an address to the bot goes to the brain, dictation goes on", () => {
    const p = planner();
    p.update([], "Уно, найди продажи за декабрь.");
    expect(notDraft(p.pause())).toEqual([
      { type: "brain", botId: "b-uno", text: "найди продажи за декабрь." },
    ]);
    p.update(["Уно, найди продажи за декабрь."], "Дальше текст");
    expect(notDraft(p.finish("Уно, найди продажи за декабрь. Дальше текст"))).toEqual([
      { type: "text", text: "Дальше текст" },
    ]);
  });

  it("rule (в): after the key, the next phrase goes to the brain", () => {
    const p = planner(true);
    expect(notDraft(p.update(["сократи вступление"], ""))).toEqual([
      { type: "brain", botId: null, text: "сократи вступление" },
    ]);
  });

  it("finish places the rest", () => {
    const p = planner();
    expect(notDraft(p.update(["Первое."], "второе"))).toEqual([{ type: "text", text: "Первое." }]);
    expect(p.finish(null)).toEqual([
      { type: "text", text: "второе" },
      { type: "draft", text: "" },
    ]);
  });

  it("saving runs on the draft at once; if the words go on, they come back as text, nothing is undone", () => {
    const p = planner();
    expect(notDraft(p.update([], "Сохрани"))).toEqual([
      {
        type: "command",
        command: { id: "doc.mark_version", args: {} },
        phrase: "Сохрани",
        speculative: true,
      },
    ]);
    expect(notDraft(p.update([], "Сохрани отчёт как черновик"))).toEqual([
      { type: "rollback", commandId: "doc.mark_version", undo: false },
    ]);
  });

  it("a pause heard while the words were still changing does not split the phrase (live run 18.12)", () => {
    const p = planner();
    p.update(["Цена остаётся прежней."], "");
    p.update(["Цена остаётся прежней."], "Новый об");
    expect(notDraft(p.pause())).toEqual([]);
    expect(notDraft(p.update(["Цена остаётся прежней."], "Новый абзац."))).toEqual([
      {
        type: "command",
        command: { id: "doc.new_paragraph", args: {} },
        phrase: "Новый абзац.",
        speculative: true,
      },
    ]);
  });

  it('"Стоп-диктовка" the stream writes with a hyphen is the command', () => {
    const p = planner();
    p.update(["Текст."], "");
    p.update(["Текст."], "Стоп-диктовка.");
    const actions = notDraft(p.pause());
    expect(actions).toEqual([
      expect.objectContaining({
        type: "command",
        command: { id: "doc.dictate", args: { on: false } },
      }),
    ]);
  });

  it('a drawn-out vowel after a command ("Сохрани е.") is not text (live run 18.12)', () => {
    const p = planner();
    p.update(["Текст."], "Сохрани.");
    p.pause();
    expect(notDraft(p.update(["Текст.", "Сохрани е."], ""))).toEqual([]);
    expect(notDraft(p.update(["Текст.", "Сохрани е.", "И дальше."], ""))).toEqual([
      { type: "text", text: "И дальше." },
    ]);
  });

  it('"Stop" at a pause, then "dictation": one phrase, dictation off (live run 18.12)', () => {
    const p = planner();
    p.update(["Text."], "Stop");
    expect(notDraft(p.pause())).toEqual([
      { type: "command", command: { id: "app.stop", args: {} }, phrase: "Stop", speculative: true },
    ]);
    const actions = notDraft(p.update(["Text."], "Stop dictation."));
    expect(actions[0]).toEqual({ type: "rollback", commandId: "app.stop", undo: false });
    expect(notDraft(p.pause())).toEqual([
      expect.objectContaining({ command: { id: "doc.dictate", args: { on: false } } }),
    ]);
  });

  it('"Heading. January goals." is a heading, the stop after the keyword is not a sentence end', () => {
    const p = planner();
    p.update(["Text."], "Heading. January goals.");
    expect(notDraft(p.pause())).toEqual([
      expect.objectContaining({
        type: "command",
        command: expect.objectContaining({ id: "doc.heading" }),
      }),
    ]);
  });

  it("a stray full stop committed apart after a command is not text", () => {
    const p = planner();
    p.update(["Цена прежней."], "Новый абзац");
    p.pause();
    expect(notDraft(p.update(["Цена прежней.", "Новый абзац ."], ""))).toEqual([]);
  });
});
