import { describe, expect, it } from "vitest";

import { isPhantomSentence, stripPhantomLines } from "./dictationPhantoms";

describe("stripPhantomLines", () => {
  it("drops the stock lines a model invents on silence", () => {
    expect(stripPhantomLines("Продолжение следует...")).toBe("");
    expect(stripPhantomLines("Продолжение следует…")).toBe("");
    expect(stripPhantomLines("Субтитры сделал DimaTorzok")).toBe("");
    expect(stripPhantomLines("Thanks for watching!")).toBe("");
    expect(stripPhantomLines("Цены растут. Продолжение следует...")).toBe("Цены растут.");
  });

  it("keeps real words", () => {
    expect(stripPhantomLines("Продолжение следует в понедельник.")).toBe(
      "Продолжение следует в понедельник.",
    );
    expect(stripPhantomLines("Сохрани документ.")).toBe("Сохрани документ.");
    expect(isPhantomSentence("Спасибо, Купер")).toBe(false);
  });
});
