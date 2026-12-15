import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";
import { describe, expect, it } from "vitest";

import { normalizeTextForSpeech, SpeechPhraseChunker } from "./ttsSpeechNormalizer.ts";
import { readEnvValueFromDotenvFile } from "./ttsVoiceService.ts";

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
