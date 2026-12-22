/**
 * What waiting for a chat costs its computer (`chatRemoteReads.ts`), in the
 * running push service, hours at a time: an hour here is a real second. A
 * read wakes the stage's computer, as the console does.
 */
import { beforeEach, expect, it } from "@effect/vitest";
import { Effect } from "effect";

import {
  clockAt,
  notices,
  resetWorld,
  run,
  status,
  watchRemote,
  world,
} from "./chatPushTestkit.ts";
import { MINUTE } from "./connectorRepliesTestkit.ts";

beforeEach(resetWorld);

it.live("a sleeping computer is woken once in a day, and a computer turned off never", () => {
  const { now, clock, wait } = clockAt(3600);
  const HOUR = 60 * MINUTE;
  world.now = now;
  // Economy: a read wakes it, ten minutes later it sleeps again.
  world.sleepsAfterMs = 10 * MINUTE;
  world.power = "asleep";
  world.there = () => status("waiting-for-you");
  return run(
    Effect.gen(function* () {
      yield* watchRemote;
      yield* wait(HOUR);
      expect(notices()).toHaveLength(1);
      expect(notices()[0]?.text).toContain("needs the person");
      yield* wait(12 * HOUR);
      expect(world.wakes).toBe(1);
      // The read that woke it, and what fits into the ten minutes it was up.
      expect(world.reads).toBeLessThanOrEqual(6);

      // Someone works there: read every few minutes while it is up.
      world.sleepsAfterMs = null;
      world.power = "awake";
      const idle = world.reads;
      yield* wait(2 * HOUR);
      expect(world.reads - idle).toBeGreaterThan(20);
      expect(world.reads - idle).toBeLessThan(48);

      // A turn runs there again: followed closely, and its end is told.
      world.there = () => status("running");
      yield* wait(1.5 * HOUR);
      world.there = () => status("done");
      yield* wait(0.5 * HOUR);
      expect(notices()).toHaveLength(2);

      // Asked anew, and the person turns the computer off: never read (the
      // stage fails a read then), told once it is on again.
      yield* watchRemote;
      world.power = "off";
      world.there = () => status("done", { turnId: "turn-2" });
      const before = world.reads;
      yield* wait(6 * HOUR);
      expect(world.reads).toBe(before);
      world.power = "awake";
      yield* wait(0.5 * HOUR);
      expect(notices()).toHaveLength(3);
      expect(world.wakes).toBe(1);
    }),
    clock,
  );
});

it.live("a chat stuck in running on a sleeping computer doesn't wake it all day", () => {
  const { now, clock, wait } = clockAt(3600);
  world.now = now;
  world.sleepsAfterMs = 10 * MINUTE;
  world.power = "asleep";
  return run(
    Effect.gen(function* () {
      yield* watchRemote;
      yield* wait(12 * 60 * MINUTE);
      expect(world.wakes).toBeLessThanOrEqual(3);
    }),
    clock,
  );
});

it.live("a plan's limit there: told, and the real end is told after the reset", () => {
  const { now, clock, wait } = clockAt(3600);
  world.now = now;
  world.there = () => status("done", { lastMessage: "You've hit your limit \u00b7 resets 3pm" });
  return run(
    Effect.gen(function* () {
      yield* watchRemote;
      yield* wait(60 * MINUTE);
      expect(notices()).toHaveLength(1);
      expect(notices()[0]?.text).toContain("plan is at the limit");
      // The chat went on by itself there and finished.
      world.there = () => status("done", { turnId: "turn-2" });
      yield* wait(90 * MINUTE);
      expect(notices()).toHaveLength(2);
      expect(notices()[1]?.text).toContain("Fixed, tests pass.");
    }),
    clock,
  );
});
