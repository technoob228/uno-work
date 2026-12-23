import { describe, expect, it } from "vitest";

import { looksLikeStaleScreenGrant } from "./screenGrant.ts";

const sources = (...names: string[]) => [
  { id: "screen:1:0", name: "Entire screen" },
  ...names.map((name, index) => ({ id: `window:${index}:0`, name })),
];

describe("a Screen Recording grant that doesn't work", () => {
  it("other apps' windows have no names, ours keep theirs", () => {
    expect(looksLikeStaleScreenGrant(sources("", "", "Uno Work"), "uno work")).toBe(true);
    expect(looksLikeStaleScreenGrant(sources("", " ", "Quick Bar"), "uno work")).toBe(true);
  });

  it("one named foreign window, or too few windows, is a working grant", () => {
    expect(looksLikeStaleScreenGrant(sources("", "", "Report.pdf"), "uno work")).toBe(false);
    expect(looksLikeStaleScreenGrant(sources("", "Uno Work"), "uno work")).toBe(false);
    expect(looksLikeStaleScreenGrant(sources(), "uno work")).toBe(false);
  });
});
