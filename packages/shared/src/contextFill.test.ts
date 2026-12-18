import { describe, expect, it } from "vitest";

import {
  CONTEXT_FRESH_SESSION_TOKENS,
  freshSessionTokens,
  INITIAL_CONTEXT_FILL_STATE,
  observeContextFill,
  readContextCompactionDetail,
} from "./contextFill.ts";

const compactions = (counters: ReadonlyArray<number>) => {
  let state = INITIAL_CONTEXT_FILL_STATE;
  return counters.flatMap((used) => {
    const observation = observeContextFill(state, used);
    state = observation.state;
    return observation.compacted ? [observation.compacted] : [];
  });
};

// Chat 09319b5e on the Mac, 16.12.2026 16:27–17:29 UTC: `session/new` (0), the
// counter of one 208-step turn, agy's compaction at 17:27:13–17:27:23, more work.
const RECORDED = [
  0, 22_276, 27_912, 32_936, 386_896, 396_166, 400_196, 404_231, 433_209, 459_572, 479_922, 499_585,
  508_585, 511_289, 520_877, 27_368, 38_309, 42_992, 44_993, 50_191, 57_573, 62_882,
];

describe("observeContextFill", () => {
  it("reads agy's compactions recorded in real chats", () => {
    expect(compactions(RECORDED)).toEqual([{ beforeTokens: 520_877, afterTokens: 27_368 }]);
    expect(compactions([300_000, 522_000, 31_000])).toEqual([
      { beforeTokens: 522_000, afterTokens: 31_000 },
    ]);
    expect(compactions([300_000, 513_000, 45_000])).toEqual([
      { beforeTokens: 513_000, afterTokens: 45_000 },
    ]);
  });

  it("says nothing while the counter grows or wobbles, or halves while small", () => {
    expect(compactions([22_276, 120_000, 260_000, 255_000, 380_000, 379_000])).toEqual([]);
    expect(compactions([100_000, 30_000])).toEqual([]);
  });

  it("starts each session from its first counter: a new or loaded session is no drop", () => {
    expect(compactions([480_000])).toEqual([]);
    expect(compactions([0, 21_000, 25_000])).toEqual([]);
  });
});

describe("fresh session mark", () => {
  it("is one setting, which the environment can lower for a test", () => {
    expect(freshSessionTokens({})).toBe(CONTEXT_FRESH_SESSION_TOKENS);
    expect(freshSessionTokens({ UNO_WORK_CONTEXT_FRESH_SESSION_TOKENS: "60000" })).toBe(60_000);
    expect(freshSessionTokens({ UNO_WORK_CONTEXT_FRESH_SESSION_TOKENS: "x" })).toBe(
      CONTEXT_FRESH_SESSION_TOKENS,
    );
  });
});

describe("compaction numbers", () => {
  it("reads them back from an event", () => {
    expect(readContextCompactionDetail({ beforeTokens: 520_877, afterTokens: 27_368 })).toEqual({
      beforeTokens: 520_877,
      afterTokens: 27_368,
    });
    // Claude's own `compact_boundary` message is no counter drop.
    expect(readContextCompactionDetail({ type: "system", subtype: "compact_boundary" })).toBe(null);
  });
});
