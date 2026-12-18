import { describe, expect, it, vi } from "vitest";

import { generateJarvisVisual } from "./jarvisVisual.ts";

describe("generateJarvisVisual", () => {
  it("returns inline HTML/SVG immediately without calling upstream", async () => {
    const fetchMock = vi.fn();
    const res = await generateJarvisVisual({
      baseUrl: "https://api.uno.place/v1",
      apiKey: "test-key",
      isOpenRouter: false,
      body: {
        kind: "diagram",
        title: "4-Hand Flow",
        html: "<svg><rect width='10' height='10'/></svg>",
      },
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(res).toEqual({
      ok: true,
      kind: "diagram",
      title: "4-Hand Flow",
      html: "<svg><rect width='10' height='10'/></svg>",
    });
  });

  it("synthesizes diagram HTML via chat completions and strips markdown fences", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            choices: [{ message: { content: "```html\n<div><svg></svg></div>\n```" } }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    );

    const res = await generateJarvisVisual({
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: "or-key",
      isOpenRouter: true,
      body: {
        kind: "diagram",
        title: "Architecture",
        prompt: "Draw client -> gateway -> worker diagram",
      },
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(res.ok).toBe(true);
    expect(res.html).toBe("<div><svg></svg></div>");
  });

  it("generates an image via OpenRouter multimodal message.images response", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: "Here is your visual.",
                  images: [
                    {
                      type: "image_url",
                      image_url: { url: "data:image/png;base64,iVBORw0KGgo=" },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    );

    const res = await generateJarvisVisual({
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: "or-key",
      isOpenRouter: true,
      body: {
        kind: "image",
        title: "Glass Pill Concept",
        prompt: "Minimalist macOS translucent glass overlay pill",
      },
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(res).toMatchObject({
      ok: true,
      kind: "image",
      title: "Glass Pill Concept",
      imageUrl: "data:image/png;base64,iVBORw0KGgo=",
    });
  });

  it("generates an image via Uno Gateway /images/generations and returns a data URL", async () => {
    // Minimal PNG header bytes so avatarFormat detects PNG cleanly
    const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            data: [{ b64_json: pngHeader.toString("base64") }],
            model: "imagen-fast",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    );

    const res = await generateJarvisVisual({
      baseUrl: "https://api.uno.place/v1",
      apiKey: "uno-key",
      isOpenRouter: false,
      body: {
        kind: "image",
        title: "Gateway Visual",
        prompt: "Clean architecture sketch",
      },
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(res.ok).toBe(true);
    expect(res.imageUrl).toBe(`data:image/png;base64,${pngHeader.toString("base64")}`);
    expect(res.model).toBe("imagen-fast");
  });
});
