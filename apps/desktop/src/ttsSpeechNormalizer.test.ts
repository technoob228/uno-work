import { describe, expect, it } from "vitest";

import { normalizeTextForSpeech, SpeechPhraseChunker } from "./ttsSpeechNormalizer.ts";

describe("normalizeTextForSpeech", () => {
  it("keeps mixed Russian and English phrases intact without splitting", () => {
    expect(normalizeTextForSpeech("Запусти Claude Code и проверь PR в GitHub.")).toBe(
      "Запусти Claude Code и проверь PR в GitHub.",
    );
  });

  it("converts Markdown links and bare URLs to spoken labels/domains", () => {
    expect(
      normalizeTextForSpeech(
        "Открываю [Gmail](https://mail.google.com/mail/u/0/#inbox) и https://console.uno4.dev/api/v1/bots",
      ),
    ).toBe("Открываю Gmail и console.uno4.dev");
  });

  it("replaces fenced code blocks and long Unix paths with concise spoken text", () => {
    const input =
      "Поправил `/Users/mikhail/uno-project/wt/uno2/apps/web/SummonBar.tsx`:\n```ts\nconst x = 1;\n```\nГотово!";
    const out = normalizeTextForSpeech(input);
    expect(out).toContain("файл SummonBar.tsx");
    expect(out).toContain("фрагмент кода");
    expect(out).not.toContain("const x = 1");
    expect(out).not.toContain("/Users/mikhail");
  });

  it("normalizes ISO dates, math symbols, and Markdown bullets", () => {
    expect(normalizeTextForSpeech("- Релиз 2026-12-15\n- 15 × 4 = 60")).toBe(
      "Релиз 15.12.2026 15 на 4 = 60",
    );
  });
});

describe("SpeechPhraseChunker", () => {
  it("flushes first phrase immediately on sentence boundary while streaming", () => {
    const chunker = new SpeechPhraseChunker();
    expect(chunker.push("Открываю Gmail ")).toEqual([]);
    expect(chunker.push("в браузере. Если нужна ")).toEqual(["Открываю Gmail в браузере."]);
    expect(chunker.push("Яндекс Почта — скажи.")).toEqual([]);
    expect(chunker.flush()).toBe("Если нужна Яндекс Почта — скажи.");
  });
});
