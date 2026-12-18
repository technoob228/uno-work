import { describe, expect, it } from "vitest";

import { type DictationAction, DictationPlanner } from "./dictationPlanner";

const bots = [{ id: "b-uno", name: "Uno" }];

function planner(nextToBrain = false) {
  let flag = nextToBrain;
  return new DictationPlanner({
    context: () => ({ botNames: bots }),
    takeNextToBrain: () => {
      const value = flag;
      flag = false;
      return value;
    },
  });
}

const notDraft = (actions: DictationAction[]) => actions.filter((action) => action.type !== "draft");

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
    const p = planner();
    p.update([], "Цены растут. Новый абзац.");
    // No pause was seen before "Новый": the whole stretch is one phrase, and it is text.
    expect(notDraft(p.pause())).toEqual([]);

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
    expect(actions).toEqual([{ type: "rollback", commandId: "doc.new_paragraph" }]);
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
      },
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
});
