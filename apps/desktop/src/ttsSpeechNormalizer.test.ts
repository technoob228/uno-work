import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";
import { describe, expect, it } from "vitest";

import {
  normalizeTextForSpeech,
  numberToRussianWords,
  SpeechPhraseChunker,
} from "./ttsSpeechNormalizer.ts";
import {
  createTtsVoiceService,
  MAX_SPOKEN_SENTENCES,
  readEnvValueFromDotenvFile,
} from "./ttsVoiceService.ts";

describe("normalizeTextForSpeech", () => {
  it("keeps mixed Russian and English phrases intact without splitting", () => {
    expect(normalizeTextForSpeech("Запусти Claude Code и проверь PR в GitHub.")).toBe(
      "Запусти Claude Code и проверь PR в GitHub.",
    );
  });

  it("replaces bare URLs with spoken placeholder and keeps Markdown link labels", () => {
    expect(
      normalizeTextForSpeech(
        "Открываю [Gmail](https://mail.google.com/mail/u/0/#inbox) и https://console.uno4.dev/api/v1/bots",
      ),
    ).toBe("Открываю Gmail и ссылка");
    expect(normalizeTextForSpeech("Open https://console.uno4.dev/docs now.")).toBe(
      "Open link now.",
    );
  });

  it("replaces fenced code blocks, long paths, and strips commit hashes", () => {
    const input =
      "Поправил `/Users/mikhail/uno-project/wt/uno2/apps/web/SummonBar.tsx` (ee54e222b0e):\n```ts\nconst x = 1;\n```\nГотово!";
    const out = normalizeTextForSpeech(input);
    expect(out).toContain("файл SummonBar tsx");
    expect(out).toContain("фрагмент кода");
    expect(out).not.toContain("const x = 1");
    expect(out).not.toContain("/Users/mikhail");
    expect(out).not.toContain("ee54e222b0e");
  });

  it("normalizes thousands-grouped numbers, percents, currency, ISO dates, and filenames", () => {
    expect(
      normalizeTextForSpeech(
        "Сумма — 12 450 рублей 75 копеек, скидка 15%. Релиз 2026-12-15, файл README.md.",
      ),
    ).toBe(
      "Сумма — двенадцать тысяч четыреста пятьдесят рублей 75 копеек, скидка пятнадцать процентов. Релиз 15 декабря 2026 года, файл README md.",
    );
    expect(normalizeTextForSpeech("Discount 15% and $50 on 2026-12-15.")).toBe(
      "Discount 15 percent and 50 dollars on December 15, 2026.",
    );
  });

  it("converts Russian cardinal numbers cleanly", () => {
    expect(numberToRussianWords(12450)).toBe("двенадцать тысяч четыреста пятьдесят");
    expect(numberToRussianWords(1001)).toBe("одна тысяча один");
    expect(numberToRussianWords(2302)).toBe("две тысячи триста два");
  });

  it("normalizes math symbols and Markdown bullets", () => {
    expect(normalizeTextForSpeech("- Шаг 1 → готово\n- 15 × 4 = 60")).toBe(
      "Шаг 1, готово 15 на 4 = 60",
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
  it("splits short leading sentences like 'Готово.' instead of stalling the buffer", () => {
    const chunker = new SpeechPhraseChunker();
    expect(
      chunker.push("Готово. Файл сохранён. Всё проверено. Четвёртая фраза остаётся текстом."),
    ).toEqual(["Готово.", "Файл сохранён.", "Всё проверено."]);
    expect(chunker.flush()).toBe("Четвёртая фраза остаётся текстом.");
  });
});

describe("createTtsVoiceService spend cap and logging", () => {
  it("caps spoken output to MAX_SPOKEN_SENTENCES and emits a single usage log line", () => {
    const logs: Array<{ message: string; details: Record<string, unknown> | undefined }> = [];
    const svc = createTtsVoiceService({
      userDataDir: OS.tmpdir(),
      getPreferredProvider: () => "system",
      emitAudioChunk: () => {},
      log: (message, details) => logs.push({ message, details }),
    });
    const sessionId = svc.startStream();
    svc.pushDelta(
      sessionId,
      "Первая фраза готова. Вторая фраза тоже готова. Третья фраза идёт в голос. Четвёртая фраза остаётся только текстом. Пятая тоже.",
    );
    svc.finishStream(sessionId);
    svc.stop();

    const usageLogs = logs.filter((entry) => entry.message === "[desktop] tts reply usage");
    expect(usageLogs).toHaveLength(1);
    expect(usageLogs[0]?.details?.sentencesSpoken).toBe(MAX_SPOKEN_SENTENCES);
    expect(usageLogs[0]?.details?.truncated).toBe(true);
    expect(Number(usageLogs[0]?.details?.charsSpoken)).toBeGreaterThan(20);
  });
});

describe("readEnvValueFromDotenvFile", () => {
  it("parses quoted, exported, and commented .env entries cleanly", () => {
    const tmp = Path.join(OS.tmpdir(), `uno-tts-env-${Date.now()}.env`);
    FS.writeFileSync(
      tmp,
      '# comment\nOTHER=123\nexport ELEVENLABS_API_KEY="sk_test_dummy_value"\n',
      "utf8",
    );
    try {
      expect(readEnvValueFromDotenvFile(tmp, "ELEVENLABS_API_KEY")).toBe("sk_test_dummy_value");
      expect(readEnvValueFromDotenvFile(tmp, "MISSING_KEY")).toBe("");
    } finally {
      FS.unlinkSync(tmp);
    }
  });
});
