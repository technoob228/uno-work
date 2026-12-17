import { describe, expect, it } from "vitest";

import { detectTranscriptLang, resolveDictationLanguageHint } from "./dictationLanguage";

describe("dictation language hint", () => {
  it("reads the script of a transcript", () => {
    expect(detectTranscriptLang("Открой мою почту")).toBe("ru");
    expect(detectTranscriptLang("open my mail")).toBe("en");
    expect(detectTranscriptLang("Открой Gmail")).toBe("ru");
    expect(detectTranscriptLang("123 !")).toBeNull();
  });

  it("follows what the person said recently, then the locale", () => {
    expect(resolveDictationLanguageHint({ recent: ["en", "ru", "ru"], locales: ["en-US"] })).toBe(
      "ru",
    );
    expect(resolveDictationLanguageHint({ recent: ["ru", "en", "en"], locales: ["ru-RU"] })).toBe(
      "en",
    );
    expect(resolveDictationLanguageHint({ recent: [], locales: ["ru-RU", "en-US"] })).toBe("ru");
    expect(resolveDictationLanguageHint({ recent: [], locales: ["en-US"] })).toBe("en");
    // A Russian speaker on an English Mac: no forced hint, the model detects.
    expect(resolveDictationLanguageHint({ recent: ["ru"], locales: ["en-US"] })).toBeUndefined();
    expect(resolveDictationLanguageHint({ recent: [], locales: ["de-DE"] })).toBeUndefined();
  });
});
