/**
 * A question answered, or a plan reset, on another computer while nobody here
 * looked (`chatRemoteReads.ts`): its end is told, and its computer is not
 * kept up or woken for nothing. On the stage of `chatPushTestkit.ts`: a
 * pairing and a wake count as use there, a read over a session doesn't.
 */
import { beforeEach, expect, it } from "@effect/vitest";
import { Effect } from "effect";

import {
  clockAt,
  notices,
  powerNow,
  resetWorld,
  run,
  status,
  useThere,
  watchRemote,
  world,
} from "./chatPushTestkit.ts";
import { MINUTE } from "./connectorRepliesTestkit.ts";

beforeEach(resetWorld);

it.live("answered there, finished, fell asleep: the outcome came, and nothing was woken", () => {
  const { now, clock, wait } = clockAt(600);
  world.now = now;
  world.sleepsAfterMs = 10 * MINUTE;
  world.there = () => status("waiting-for-you");
  return run(
    Effect.gen(function* () {
      useThere();
      yield* watchRemote;
      yield* wait(5 * MINUTE);
      expect(notices()).toHaveLength(1);
      // The person answers there; ten minutes of work, then nobody touches it.
      for (let minute = 0; minute < 10; minute += 1) {
        useThere();
        world.there = () => status("running");
        yield* wait(MINUTE);
      }
      useThere();
      world.there = () => status("done", { turnId: "turn-1" });
      yield* wait(8 * MINUTE);
      expect(notices()).toHaveLength(2);
      expect(notices()[1]?.text).toContain("Fixed, tests pass.");
      yield* wait(30 * MINUTE);
      expect({ power: powerNow(), wakes: world.wakes }).toEqual({ power: "asleep", wakes: 0 });
    }),
    clock,
  );
});

it.live("reads every three minutes don't keep an idle economy computer up", () => {
  const { now, clock, wait } = clockAt(600);
  world.now = now;
  world.sleepsAfterMs = 20 * MINUTE;
  world.there = () => status("waiting-for-you");
  return run(
    Effect.gen(function* () {
      useThere();
      yield* watchRemote;
      yield* wait(15 * MINUTE);
      expect(world.reads).toBeGreaterThan(5);
      yield* wait(10 * MINUTE);
      const { reads } = world;
      yield* wait(30 * MINUTE);
      expect(world.reads).toBe(reads);
      expect(world.wakes).toBe(0);
    }),
    clock,
  );
});

for (const saysLastUse of [true, false]) {
  it.live(
    `answered and finished while this computer was off (the console ${saysLastUse ? "says" : "doesn't say"} when it was used): one wake, one outcome`,
    () => {
      const { now, clock, wait } = clockAt(600);
      world.now = now;
      world.saysLastUse = saysLastUse;
      world.sleepsAfterMs = 15 * MINUTE;
      world.there = () => status("waiting-for-you");
      return Effect.gen(function* () {
        yield* run(
          Effect.gen(function* () {
            useThere();
            yield* watchRemote;
            yield* wait(6 * MINUTE);
            expect(notices()).toHaveLength(1);
            expect(world.wakes).toBe(0);
          }),
          clock,
        );
        // This computer sleeps; there the person answers, it ends, it falls asleep.
        yield* wait(20 * MINUTE);
        useThere();
        world.there = () => status("done", { turnId: "turn-1" });
        yield* wait(30 * MINUTE);
        yield* run(
          Effect.gen(function* () {
            yield* wait(15 * MINUTE);
            expect(notices()).toHaveLength(2);
            expect(notices()[1]?.text).toContain("Fixed, tests pass.");
            yield* wait(60 * MINUTE);
            expect(world.wakes).toBe(1);
          }),
          clock,
        );
      });
    },
  );
}

it.live("a plan's limit, a reset, an end, all unseen: the end is told", () => {
  const { now, clock, wait } = clockAt(600);
  world.now = now;
  world.sleepsAfterMs = 10 * MINUTE;
  world.there = () => status("done", { lastMessage: "You've hit your limit \u00b7 resets 3pm" });
  return Effect.gen(function* () {
    yield* run(
      Effect.gen(function* () {
        useThere();
        yield* watchRemote;
        yield* wait(6 * MINUTE);
        expect(notices()).toHaveLength(1);
        // It went on by itself, seen running, then this computer goes off.
        useThere();
        world.there = () => status("running", { turnId: "turn-2" });
        yield* wait(6 * MINUTE);
      }),
      clock,
    );
    useThere();
    world.there = () => status("done", { turnId: "turn-2" });
    yield* wait(30 * MINUTE);
    yield* run(wait(15 * MINUTE), clock);
    expect(notices()).toHaveLength(2);
    expect(world.wakes).toBe(1);
  });
});
