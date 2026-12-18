import { describe, expect, it, vi } from "vitest";

import { retryWithoutLanguageHint } from "./dictationRetry";

const clip = { audioBase64: "AAAA", mimeType: "audio/wav", fileName: "take.wav" };

describe("retryWithoutLanguageHint", () => {
  it("asks once more without a language", async () => {
    const transcribeAudio = vi.fn(async () => ({ text: "Open my work email." }));
    expect(await retryWithoutLanguageHint({ server: { transcribeAudio } }, clip)).toBe(
      "Open my work email.",
    );
    expect(transcribeAudio).toHaveBeenCalledWith(clip);
  });

  it("a stock silence line or a failure is nothing heard", async () => {
    const phantom = vi.fn(async () => ({ text: "Продолжение следует..." }));
    expect(await retryWithoutLanguageHint({ server: { transcribeAudio: phantom } }, clip)).toBe("");
    const failing = vi.fn(async () => {
      throw new Error("busy");
    });
    expect(await retryWithoutLanguageHint({ server: { transcribeAudio: failing } }, clip)).toBe("");
  });
});
