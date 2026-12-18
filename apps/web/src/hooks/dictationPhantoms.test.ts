import { describe, expect, it } from "vitest";

import { isPhantomSentence, stripPhantomLines } from "./dictationPhantoms";

describe("stripPhantomLines", () => {
  it("a take that is only stock silence lines heard nothing", () => {
    expect(stripPhantomLines("Продолжение следует...")).toBe("");
    expect(stripPhantomLines("Продолжение следует…")).toBe("");
    expect(stripPhantomLines("Субтитры сделал DimaTorzok")).toBe("");
    expect(stripPhantomLines("Субтитры сделал DimaTorzok. Продолжение следует...")).toBe("");
    expect(stripPhantomLines("Thanks for watching!")).toBe("");
  });

  it("a take with real words is kept whole", () => {
    expect(stripPhantomLines("Корректор нашёл три ошибки в договоре. Исправь их.")).toBe(
      "Корректор нашёл три ошибки в договоре. Исправь их.",
    );
    expect(stripPhantomLines("Subtitles by default are off in the player.")).toBe(
      "Subtitles by default are off in the player.",
    );
    expect(stripPhantomLines("Редактор субтитров тормозит, посмотри почему.")).toBe(
      "Редактор субтитров тормозит, посмотри почему.",
    );
    expect(stripPhantomLines("Цены растут. Продолжение следует...")).toBe(
      "Цены растут. Продолжение следует...",
    );
    expect(stripPhantomLines("Продолжение следует в понедельник.")).toBe(
      "Продолжение следует в понедельник.",
    );
    expect(stripPhantomLines("Сохрани документ.")).toBe("Сохрани документ.");
    expect(isPhantomSentence("Спасибо, Купер")).toBe(false);
    expect(isPhantomSentence("Корректор нашёл три ошибки")).toBe(false);
  });
});
