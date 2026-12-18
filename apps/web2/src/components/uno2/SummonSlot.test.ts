import { describe, expect, it } from "vitest";

import { deriveSummonSlotState } from "./SummonSlot";

const idle = {
  permissionNeed: null,
  pendingActionTitle: null,
  isListening: false,
  isTranscribing: false,
  actionStatusLabel: null,
  readingScreen: false,
  waiting: false,
  passingTo: null,
} as const;

describe("deriveSummonSlotState", () => {
  it("shows the field when nothing else is going on", () => {
    expect(deriveSummonSlotState(idle)).toEqual({ kind: "input" });
  });

  it("shows one state at a time, permission first", () => {
    expect(
      deriveSummonSlotState({
        ...idle,
        permissionNeed: { kind: "screen", message: "" },
        isListening: true,
        waiting: true,
      }).kind,
    ).toBe("permission");
    expect(deriveSummonSlotState({ ...idle, isListening: true, waiting: true }).kind).toBe(
      "listening",
    );
  });

  it("names the running step and lets it be stopped", () => {
    expect(deriveSummonSlotState({ ...idle, actionStatusLabel: "Open Gmail…" })).toEqual({
      kind: "working",
      label: "Open Gmail…",
      stoppable: true,
    });
  });

  it("says who the task went to while waiting", () => {
    expect(deriveSummonSlotState({ ...idle, waiting: true, passingTo: "Cooper" })).toEqual({
      kind: "working",
      label: "Passing to Cooper…",
      stoppable: false,
    });
  });
});
