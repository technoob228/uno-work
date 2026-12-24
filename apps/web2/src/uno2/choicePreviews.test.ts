import { describe, expect, it } from "vitest";

import { choicePreview, hasPreviews, previewRatio } from "./choicePreviews";
import type { BotChoiceOption } from "./types";

const option = (preview?: unknown) => ({ label: "One", preview }) as BotChoiceOption;

describe("choicePreview", () => {
  it("reads a page and a picture", () => {
    expect(
      choicePreview(option({ kind: "html", html: "<b>Hi</b>", width: 390, height: 800 })),
    ).toEqual({ kind: "page", html: "<b>Hi</b>", width: 390, height: 800 });
    expect(choicePreview(option({ kind: "html", html: "<b>Hi</b>" }))).toEqual({
      kind: "page",
      html: "<b>Hi</b>",
      width: 960,
      height: 600,
    });
    expect(
      choicePreview(option({ kind: "image", url: "/v1/artifacts/a/b.png", alt: " A cover " })),
    ).toEqual({ kind: "picture", url: "/v1/artifacts/a/b.png", alt: "A cover" });
    const data = "data:image/png;base64,iVBORw0KGgo=";
    expect(choicePreview(option({ kind: "image", url: data }))).toMatchObject({ url: data });
  });

  it("keeps sizes sane", () => {
    const page = (width: unknown, height: unknown) =>
      choicePreview(option({ kind: "html", html: "x", width, height }));
    expect(page(1e9, -5)).toMatchObject({ width: 1600, height: 160 });
    expect(page("960", Number.NaN)).toMatchObject({ width: 960, height: 600 });
  });

  it.each([
    ["nothing", undefined],
    ["null", null],
    ["words", "<b>Hi</b>"],
    ["an unknown kind", { kind: "video", url: "https://example.com/a.mp4" }],
    ["an empty page", { kind: "html", html: "  " }],
    ["a page that is not text", { kind: "html", html: { a: 1 } }],
    ["a page too big for a chat", { kind: "html", html: "x".repeat(200_001) }],
    ["a picture without an address", { kind: "image" }],
    ["a script for a picture", { kind: "image", url: "javascript:alert(1)" }],
    ["a page for a picture", { kind: "image", url: "data:text/html,<script>1</script>" }],
    ["a drawing with a script", { kind: "image", url: "data:image/svg+xml,<svg onload=x>" }],
  ])("takes %s for an option in words", (_what, preview) => {
    expect(choicePreview(option(preview))).toBeNull();
  });
});

describe("a card with previews", () => {
  const page = { kind: "html", html: "<b>Hi</b>", width: 960, height: 500 };

  it("is one where at least one option can be looked at", () => {
    expect(hasPreviews({ options: [option(page), option()] })).toBe(true);
    expect(hasPreviews({ options: [option(), option({ kind: "new" })] })).toBe(false);
  });

  it("is never a permission or anything else the service itself asks", () => {
    const meta = { kind: "allow_access" } as never;
    expect(hasPreviews({ options: [option(page)], meta })).toBe(false);
  });

  it("has one shape for all, and never a strip or a tower", () => {
    const shape = (...previews: unknown[]) =>
      previewRatio(previews.map((preview) => choicePreview(option(preview))));
    expect(shape(undefined, page)).toBeCloseTo(1.92);
    expect(shape({ ...page, width: 1600, height: 200 })).toBe(2);
    expect(shape({ ...page, width: 390, height: 2000 })).toBe(0.75);
    expect(shape({ kind: "image", url: "/v1/artifacts/a.png" })).toBe(1.6);
  });
});
