import { describe, expect, it } from "vitest";

import { isOtherComputerPending } from "./firstSnapshot";

describe("isOtherComputerPending", () => {
  const pending = (
    connectionState: "connecting" | "connected" | "disconnected" | "error" | undefined,
    bootstrapComplete = false,
    graceOver = false,
  ) => isOtherComputerPending({ computers: [{ connectionState, bootstrapComplete }], graceOver });

  it("waits while another computer's chats are on their way", () => {
    expect(pending(undefined)).toBe(true);
    expect(pending("connecting")).toBe(true);
    expect(pending("connected")).toBe(true);
    expect(pending("error")).toBe(true);
  });

  it("doesn't wait for one that sent its chats, sleeps, or took too long", () => {
    expect(pending("connected", true)).toBe(false);
    expect(pending("disconnected")).toBe(false);
    expect(pending("connecting", false, true)).toBe(false);
    expect(isOtherComputerPending({ computers: [], graceOver: false })).toBe(false);
  });
});
