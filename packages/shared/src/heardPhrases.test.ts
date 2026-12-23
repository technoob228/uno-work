import { describe, expect, it } from "vitest";

import { joinHeardPhrases } from "./heardPhrases.ts";

describe("joinHeardPhrases", () => {
  it("puts phrases and the words so far one after another", () => {
    expect(joinHeardPhrases(["Первая фраза."], "вторая")).toBe("Первая фраза. вторая");
    expect(joinHeardPhrases([], "привет")).toBe("привет");
    expect(joinHeardPhrases([" ", "Привет."], " ")).toBe("Привет.");
  });

  it("drops the words so far that come after their finished phrase", () => {
    const phrase = "Давай проверим длинную речь с паузами.";
    expect(joinHeardPhrases([phrase], "давай проверим длинную речь с паузами")).toBe(phrase);
    expect(joinHeardPhrases([phrase], "давай проверим длин")).toBe(phrase);
    expect(joinHeardPhrases([phrase], "речь с паузами")).toBe(phrase);
  });

  it("drops a phrase sent twice and the start that repeats the previous end", () => {
    expect(joinHeardPhrases(["Открой отчёт за декабрь.", "открой отчет за декабрь"])).toBe(
      "Открой отчёт за декабрь.",
    );
    expect(
      joinHeardPhrases(["Потом посмотри, сколько людей пришло", "сколько людей пришло на сайт."]),
    ).toBe("Потом посмотри, сколько людей пришло на сайт.");
  });

  it("takes a longer version of everything heard so far once", () => {
    expect(
      joinHeardPhrases([
        "Please open the release notes.",
        "Please open the release notes. А потом закрой их.",
      ]),
    ).toBe("Please open the release notes. А потом закрой их.");
  });

  it("keeps what the person says twice, similar phrases and numbers", () => {
    expect(joinHeardPhrases(["Да, да.", "Да."], "нет")).toBe("Да, да. Да. нет");
    expect(joinHeardPhrases(["Открой отчёт за декабрь."], "Открой отчёт за январь")).toBe(
      "Открой отчёт за декабрь. Открой отчёт за январь",
    );
    expect(joinHeardPhrases(["12 12 12", "12 12 12"])).toBe("12 12 12 12 12 12");
    expect(joinHeardPhrases(["Открой почту."], "Открой")).toBe("Открой почту. Открой");
  });

  it("keeps a dash with the word before it", () => {
    expect(joinHeardPhrases(["Отчёт - это файл."], "")).toBe("Отчёт - это файл.");
  });
});
