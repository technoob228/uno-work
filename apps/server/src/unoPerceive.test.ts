import { describe, expect, it } from "vitest";

import {
  audioFormatFromMime,
  DEFAULT_NATIVE_PERCEIVE_MODEL,
  parsePerceiveJson,
  postPerceiveMultimodal,
  supportsNativeAudioVision,
} from "./unoPerceive.ts";

describe("unoPerceive", () => {
  it("identifies natively multimodal audio+vision models", () => {
    expect(supportsNativeAudioVision("google/gemini-3.1-flash-lite")).toBe(true);
    expect(supportsNativeAudioVision("neon")).toBe(true);
    expect(supportsNativeAudioVision("openai/gpt-6.3-astra")).toBe(true);
    expect(supportsNativeAudioVision("anthropic/claude-opus-5.5")).toBe(false);
    expect(supportsNativeAudioVision("uno/smart")).toBe(false);
  });

  it("maps mime types to OpenAI/OpenRouter audio formats", () => {
    expect(audioFormatFromMime("audio/webm;codecs=opus")).toBe("webm");
    expect(audioFormatFromMime("audio/mp4")).toBe("mp4");
    expect(audioFormatFromMime("audio/wav")).toBe("wav");
  });

  it("parses structured JSON perception response", () => {
    const parsed = parsePerceiveJson(
      '{"transcript":"What error is this?","reply":"Type mismatch on line 12.","screen_summary":"VS Code showing TS2322.","needs_bot_work":false}',
      DEFAULT_NATIVE_PERCEIVE_MODEL,
    );
    expect(parsed).toEqual({
      mode: "native",
      model: DEFAULT_NATIVE_PERCEIVE_MODEL,
      transcript: "What error is this?",
      reply: "Type mismatch on line 12.",
      screenSummary: "VS Code showing TS2322.",
      needsBotWork: false,
    });
  });

  it("posts raw input_audio and image_url together in a single gateway call", async () => {
    let capturedBody: Record<string, unknown> | null = null;

    const result = await postPerceiveMultimodal({
      baseUrl: "https://api.getuno.xyz/v1",
      apiKey: "uno_key",
      audioBase64: "UklGRg==",
      audioMimeType: "audio/webm",
      imageBase64: "AAAA",
      imageMimeType: "image/jpeg",
      sourceTitle: "Terminal",
      fetchImpl: async (_url, init) => {
        capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    transcript: "Fix the failing test",
                    reply: "Passing this to your bot to fix.",
                    screen_summary: "Terminal shows failing test in summonShortcuts.test.ts",
                    needs_bot_work: true,
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });

    expect(result.mode).toBe("native");
    expect(result.needsBotWork).toBe(true);
    expect(result.transcript).toBe("Fix the failing test");
    const messages = (capturedBody as { messages?: Array<{ content: unknown }> } | null)?.messages;
    const parts = (messages?.[1]?.content ?? []) as Array<{ type: string }>;
    expect(parts.map((part) => part.type)).toEqual(["text", "input_audio", "image_url"]);
  });
});
