import { beforeEach, describe, expect, it } from "vitest";

import { useBotWorkPanelStore } from "./botWorkPanelStore";

describe("a press in Needs you", () => {
  beforeEach(() => useBotWorkPanelStore.getState().reset());

  it("goes once for a double click, and again after it failed", () => {
    const { pressNeed, settleNeed } = useBotWorkPanelStore.getState();
    expect(pressNeed("scout:access-1")).toBe(true);
    expect(pressNeed("scout:access-1")).toBe(false);
    // The other bot's need with the same number is its own.
    expect(pressNeed("fern:access-1")).toBe(true);
    settleNeed("scout:access-1", false);
    expect(useBotWorkPanelStore.getState().pressedNeeds).toEqual({ "fern:access-1": "sending" });
    expect(pressNeed("scout:access-1")).toBe(true);
    settleNeed("scout:access-1", true);
    expect(pressNeed("scout:access-1")).toBe(false);
  });
});
