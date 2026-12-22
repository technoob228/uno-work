import { describe, expect, it } from "vitest";

import { takeOpensEyes } from "./useSummonEyes";

describe("takeOpensEyes", () => {
  it("by default only the second key looks", () => {
    expect(takeOpensEyes({ mode: "voice" }, "shortcut")).toBe(false);
    expect(takeOpensEyes({ mode: "voice", withScreen: true }, "shortcut")).toBe(true);
    // Desktop builds before the second key started listening.
    expect(takeOpensEyes({ mode: "screen" }, "shortcut")).toBe(true);
  });

  it("'always with voice' covers every take, not typing", () => {
    expect(takeOpensEyes({ mode: "voice" }, "always")).toBe(true);
    expect(takeOpensEyes({ mode: "type" }, "always")).toBe(false);
  });
});
