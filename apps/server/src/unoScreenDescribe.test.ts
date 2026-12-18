import { describe, expect, it } from "vitest";

import {
  extractVisionContent,
  normalizeScreenMimeType,
  postDescribeScreen,
} from "./unoScreenDescribe.ts";

describe("unoScreenDescribe", () => {
  it("normalizes allowed image mime types and rejects others", () => {
    expect(normalizeScreenMimeType("image/jpeg")).toBe("image/jpeg");
    expect(normalizeScreenMimeType("image/png; charset=binary")).toBe("image/png");
    expect(normalizeScreenMimeType("image/webp")).toBe("image/webp");
    expect(normalizeScreenMimeType("application/pdf")).toBeNull();
  });

  it("extracts text from string or structured OpenAI message content", () => {
    expect(
      extractVisionContent({
        choices: [{ message: { content: "  Terminal showing a build error  " } }],
      }),
    ).toBe("Terminal showing a build error");

    expect(
      extractVisionContent({
        choices: [
          {
            message: {
              content: [
                { type: "text", text: "Line 1" },
                { type: "text", text: "Line 2" },
              ],
            },
          },
        ],
      }),
    ).toBe("Line 1\nLine 2");

    expect(extractVisionContent({ choices: [] })).toBeNull();
  });

  it("posts multimodal request with image data URL and returns description", async () => {
    let capturedUrl = "";
    let capturedAuth = "";
    let capturedBody: Record<string, unknown> | null = null;

    const result = await postDescribeScreen({
      baseUrl: "https://api.getuno.xyz/v1",
      apiKey: "uno_test_key",
      imageBase64: "AAAA",
      mimeType: "image/jpeg",
      sourceTitle: "Safari — Pricing",
      promptHint: "Why is the button cut off?",
      fetchImpl: async (url, init) => {
        capturedUrl = url;
        capturedAuth = (init?.headers as Record<string, string>)?.authorization ?? "";
        capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: "Safari shows the pricing page; CTA is clipped." } }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });

    expect(capturedUrl).toBe("https://api.getuno.xyz/v1/chat/completions");
    expect(capturedAuth).toBe("Bearer uno_test_key");
    expect(result.description).toBe("Safari shows the pricing page; CTA is clipped.");
    const messages = (capturedBody as { messages?: unknown[] } | null)?.messages ?? [];
    expect(messages).toHaveLength(2);
    const userContent = (
      messages[1] as { content: Array<{ type: string; image_url?: { url: string } }> }
    ).content;
    expect(userContent[1]?.image_url?.url).toBe("data:image/jpeg;base64,AAAA");
  });
});
