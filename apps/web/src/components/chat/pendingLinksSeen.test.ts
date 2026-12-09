import { describe, expect, it } from "vitest";

import {
  EMPTY_PENDING_SEEN_TRACKER,
  stepPendingSeen,
  type PendingSeenTracker,
} from "./pendingLinksSeen";

/** Looks every 500 ms; returns what was read at each look. */
function run(
  looks: ReadonlyArray<{ inSight?: string[]; atEnd?: boolean; active?: boolean }>,
  waiting = ["links:a1"],
): string[][] {
  let tracker: PendingSeenTracker = EMPTY_PENDING_SEEN_TRACKER;
  const read: string[] = [];
  return looks.map((look, index) => {
    const step = stepPendingSeen(tracker, {
      now: index * 500,
      active: look.active ?? true,
      waiting: waiting.filter((id) => !read.includes(id)),
      inSight: new Set(look.inSight ?? []),
      atEnd: look.atEnd ?? false,
    });
    tracker = step.tracker;
    read.push(...step.seen);
    return [...step.seen];
  });
}

describe("pendingLinksSeen", () => {
  it("links in sight for a moment are read", () => {
    const sight = { inSight: ["links:a1"] };
    expect(run([sight, sight, sight, sight])).toEqual([[], [], [], ["links:a1"]]);
  });

  it("a glance, or a window in the background, reads nothing", () => {
    const sight = { inSight: ["links:a1"] };
    expect(run([sight, {}, sight, {}, sight, sight])).toEqual([[], [], [], [], [], []]);
    expect(
      run([sight, { ...sight, active: false }, sight, sight, { ...sight, active: false }]),
    ).toEqual([[], [], [], [], []]);
  });

  it("links passed by on the way to the end of the chat are read there", () => {
    expect(
      run([
        { inSight: ["links:a1"] },
        { atEnd: true },
        { atEnd: true },
        { atEnd: true },
        { atEnd: true },
      ]),
    ).toEqual([[], [], [], [], ["links:a1"]]);
    // Never in sight (far up, or folded in a turn): the end alone reads nothing.
    expect(run([{ atEnd: true }, { atEnd: true }, { atEnd: true }, { atEnd: true }])).toEqual([
      [],
      [],
      [],
      [],
    ]);
  });

  it("each item is read on its own", () => {
    const both = { inSight: ["links:a1", "links:a2"] };
    const one = { inSight: ["links:a2"] };
    expect(run([one, both, both, both, both], ["links:a1", "links:a2"])).toEqual([
      [],
      [],
      [],
      ["links:a2"],
      ["links:a1"],
    ]);
  });
});
