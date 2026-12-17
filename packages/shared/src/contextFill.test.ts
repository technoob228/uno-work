import { describe, expect, it } from "vitest";

import {
  CONTEXT_NEARLY_FULL_TOKENS,
  type ContextFillObservation,
  formatCompactionTokens,
  INITIAL_CONTEXT_FILL_STATE,
  observeContextFill,
  readContextCompactionDetail,
} from "./contextFill.ts";

/** Every observation of a run of counters, from a fresh session. */
const run = (counters: ReadonlyArray<number>): ContextFillObservation[] => {
  let state = INITIAL_CONTEXT_FILL_STATE;
  return counters.map((used) => {
    const observation = observeContextFill(state, used);
    state = observation.state;
    return observation;
  });
};
const compactions = (counters: ReadonlyArray<number>) =>
  run(counters).flatMap((observation) => (observation.compacted ? [observation.compacted] : []));
const warnings = (counters: ReadonlyArray<number>) =>
  run(counters).flatMap((observation) => (observation.nearlyFull ? [observation.nearlyFull] : []));

// Chat 09319b5e on the Mac, 16.12.2026 16:27–17:29 UTC: `session/new` (0), the
// counter of one 208-step turn, agy's compaction at 17:27:13–17:27:23, more work.
const RECORDED = [
  0, 22_276, 27_912, 32_936, 386_896, 396_166, 400_196, 404_231, 408_270, 412_764, 416_675, 433_209,
  459_572, 479_922, 499_585, 508_585, 511_289, 520_877, 27_368, 38_309, 42_992, 44_993, 50_191,
  57_573, 62_882,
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

  it("says nothing while the counter grows or wobbles", () => {
    expect(compactions([22_276, 120_000, 260_000, 255_000, 380_000, 379_000, 399_000])).toEqual([]);
    expect(warnings([22_276, 120_000, 260_000, 255_000, 380_000, 379_000, 399_000])).toEqual([]);
  });

  it("takes a small context halving for no compaction", () => {
    expect(compactions([100_000, 30_000])).toEqual([]);
  });

  it("starts each session from its first counter: a new or loaded session is no drop", () => {
    // A loaded chat that is already big, then smaller numbers of a new session.
    expect(compactions([480_000])).toEqual([]);
    expect(warnings([480_000, 490_000])).toEqual([]);
    expect(compactions([0, 21_000, 25_000])).toEqual([]);
  });

  it("warns once when the counter passes the mark, and again after a compaction", () => {
    expect(warnings(RECORDED)).toEqual([{ usedTokens: 400_196 }]);
    expect(warnings([390_000, 410_000, 395_000, 420_000])).toEqual([{ usedTokens: 410_000 }]);
    expect(warnings([390_000, 410_000, 520_000, 30_000, 380_000, 401_000])).toEqual([
      { usedTokens: 410_000 },
      { usedTokens: 401_000 },
    ]);
    expect(CONTEXT_NEARLY_FULL_TOKENS).toBe(400_000);
  });

  it("takes the mark as a parameter", () => {
    let state = INITIAL_CONTEXT_FILL_STATE;
    state = observeContextFill(state, 90_000, 100_000).state;
    expect(observeContextFill(state, 101_000, 100_000).nearlyFull).toEqual({
      usedTokens: 101_000,
    });
  });
});

describe("compaction numbers", () => {
  it("formats them for the chat and reads them back from an event", () => {
    expect(formatCompactionTokens(520_877, 27_368)).toBe("521k → 27k tokens");
    expect(readContextCompactionDetail({ beforeTokens: 520_877, afterTokens: 27_368 })).toEqual({
      beforeTokens: 520_877,
      afterTokens: 27_368,
    });
    // Claude's own `compact_boundary` message is no counter drop.
    expect(readContextCompactionDetail({ type: "system", subtype: "compact_boundary" })).toBe(null);
    expect(readContextCompactionDetail(undefined)).toBe(null);
  });
});
