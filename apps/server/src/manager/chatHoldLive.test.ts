/**
 * When an outcome does not start a turn (`chatHold.ts`): the person stopped
 * or put away the chat that waits, its plan is at the limit, the turn has
 * started already. In the running push service, on `chatPushTestkit.ts`.
 */
import { beforeEach, expect, it } from "@effect/vitest";
import { Effect } from "effect";

import { makePlanResumeRepository } from "../planResume/planResumeRepository.ts";
import {
  ask,
  byParent,
  childId,
  heard,
  makeShell,
  notices,
  parentId,
  pause,
  publish,
  resetWorld,
  run,
  status,
  turn,
  watchRemote,
  world,
} from "./chatPushTestkit.ts";
import { iso, MINUTE, real } from "./connectorRepliesTestkit.ts";

beforeEach(resetWorld);

it.live("the chat that waits is put away: nothing is read for it any more", () =>
  run(
    Effect.gen(function* () {
      yield* watchRemote;
      yield* pause(real(MINUTE));
      expect(world.reads).toBeGreaterThan(0);
      // Its event was missed (this computer was off): seen at the next read.
      world.shells.set(parentId, makeShell(parentId, { archivedAt: iso() }));
      yield* pause(real(MINUTE));
      const before = world.reads;
      world.there = () => status("done");
      yield* pause(real(3 * MINUTE));
      expect(world.reads).toBe(before);
      // Here too, by the event.
      world.shells.set(parentId, makeShell(parentId));
      yield* watchRemote;
      yield* publish({
        aggregateKind: "thread",
        aggregateId: parentId,
        occurredAt: iso(),
        type: "thread.deleted",
        payload: { threadId: parentId, deletedAt: iso() },
        metadata: {},
      });
      const reads = world.reads;
      yield* pause(real(3 * MINUTE));
      expect(world.reads).toBe(reads);
      expect(notices()).toHaveLength(0);
    }),
  ),
);

/** The parent's own turn, asked for by the person, that ended like that. */
const parentTurn = (id: string, state: "completed" | "interrupted") => {
  const at = iso();
  world.shells.set(parentId, { ...world.shells.get(parentId)!, latestPersonMessageAt: at });
  return turn(id, at, state, parentId);
};
const parentIs = (extra: Record<string, unknown>) =>
  world.shells.set(parentId, { ...world.shells.get(parentId)!, ...extra });

it.live("Stop in the chat that waits: the outcome waits for the person's next message", () =>
  run(
    Effect.gen(function* () {
      yield* watchRemote;
      yield* parentTurn("parent-1", "interrupted");
      world.there = () => status("done");
      yield* pause(real(4 * MINUTE));
      expect(notices()).toHaveLength(0);
      yield* parentTurn("parent-2", "completed");
      expect(yield* heard(1)).toBe(true);
      expect(notices()[0]?.text).toContain("Fixed, tests pass.");
    }),
  ),
);

it.live("done and put off by the person hold it; done after a merge doesn't", () =>
  run(
    Effect.gen(function* () {
      yield* watchRemote;
      yield* parentTurn("parent-1", "completed");
      const settledAt = iso();
      parentIs({ settledOverride: "settled", settledAt });
      world.there = () => status("done");
      yield* pause(real(3 * MINUTE));
      expect(notices()).toHaveLength(0);
      parentIs({ settledOverride: null, snoozedUntil: iso() });
      yield* pause(real(2 * MINUTE));
      expect(notices()).toHaveLength(0);
      parentIs({ settledOverride: "settled", settledAt, snoozedUntil: null });
      yield* publish({
        aggregateKind: "thread",
        aggregateId: parentId,
        occurredAt: settledAt,
        type: "thread.settled",
        payload: { threadId: parentId, settledAt, updatedAt: settledAt },
        metadata: { origin: { kind: "system", component: "thread-pull-requests" } },
      });
      expect(yield* heard(1)).toBe(true);
    }),
  ),
);

it.live(
  "its plan is at the limit: the outcome waits for the continuation, and doesn't end it",
  () =>
    run(
      Effect.gen(function* () {
        const resumes = yield* makePlanResumeRepository;
        yield* resumes.insert({
          resumeId: "resume-1",
          threadId: parentId,
          stoppedTurnId: null,
          lastUserMessageId: null,
          resumeAt: iso(),
          now: iso(),
        });
        yield* watchRemote;
        world.there = () => status("done");
        yield* pause(real(4 * MINUTE));
        expect(notices()).toHaveLength(0);
        expect(yield* resumes.pendingForThread(parentId)).not.toBeNull();
        yield* resumes.end({
          resumeId: "resume-1",
          status: "dispatched",
          reason: "resumed",
          now: iso(),
        });
        expect(yield* heard(1)).toBe(true);
      }),
    ),
);

it.live("a crash between the turn and the note about it starts no second turn", () =>
  Effect.gen(function* () {
    world.there = () => status("done");
    // The turn started; the daemon dies before it writes that down.
    world.onAsk = () => Effect.never;
    yield* run(watchRemote.pipe(Effect.andThen(heard(1))));
    expect(world.asked).toBe(1);
    world.onAsk = () => Effect.void;
    // Another chat ends meanwhile: its outcome is a turn of its own.
    const at = iso();
    yield* run(
      Effect.gen(function* () {
        yield* ask(childId, byParent, at);
        yield* turn("turn-a", at, "completed");
        expect(yield* heard(2)).toBe(true);
      }),
    );
    expect(world.asked).toBe(3);
    expect(notices()).toHaveLength(2);
    expect(notices()[1]?.text).toContain("«Write tests»");
    expect(notices()[1]?.text).not.toContain("Fix the build");
  }),
);
