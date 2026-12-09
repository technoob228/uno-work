import { describe, expect, it } from "vitest";

import { isSecondaryHarness, showHarnessUpFront } from "./secondaryHarnesses";

describe("Gemini CLI behind Antigravity (09.12)", () => {
  it("keeps Antigravity up front and Gemini CLI out of sight until it is used", () => {
    expect(isSecondaryHarness("gemini")).toBe(true);
    expect(isSecondaryHarness("antigravity")).toBe(false);
    expect(showHarnessUpFront({ driver: "antigravity", inUse: false })).toBe(true);
    expect(showHarnessUpFront({ driver: "claudeAgent", inUse: false })).toBe(true);
    expect(showHarnessUpFront({ driver: "gemini", inUse: false })).toBe(false);
    expect(showHarnessUpFront({ driver: "gemini", inUse: true })).toBe(true);
  });
});
