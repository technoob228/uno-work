import { afterEach, describe, expect, it } from "vitest";

import {
  computerInUse,
  noteIdleSleep,
  notePersonSeen,
  noteWorkGoingOn,
  resetPersonSignal,
} from "./personSignal.ts";

afterEach(resetPersonSignal);

describe("computerInUse", () => {
  it("is always so where the computer does not sleep when idle", () => {
    expect(computerInUse(1_000_000, 60_000)).toBe(true);
  });

  it("follows the person and the work where it does", () => {
    noteIdleSleep(600_000);
    expect(computerInUse(1_000_000, 60_000)).toBe(false);
    notePersonSeen(1_000_000);
    expect(computerInUse(1_060_000, 60_000)).toBe(true);
    expect(computerInUse(1_060_001, 60_000)).toBe(false);
    noteWorkGoingOn(1_050_000);
    expect(computerInUse(1_100_000, 60_000)).toBe(true);
    expect(computerInUse(1_200_000, 60_000)).toBe(false);
  });
});
