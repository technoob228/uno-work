import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const html = readFileSync(fileURLToPath(new URL("../index.html", import.meta.url)), "utf8");

describe("index.html", () => {
  // A stylesheet or script from someone else's server holds the first paint
  // and the app itself until that server answers (Google Fonts, 22.12.2026:
  // the window opened after 15–27 s on a network that drops Google).
  it("starts without asking any other server", () => {
    const loads = [...html.matchAll(/<(?:link|script|img)\b[^>]*\b(?:href|src)="([^"]+)"/g)];
    expect(loads.length).toBeGreaterThan(0);
    expect(loads.map((match) => match[1]).filter((url) => !url!.startsWith("/"))).toEqual([]);
  });
});
