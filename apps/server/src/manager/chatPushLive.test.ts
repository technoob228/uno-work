/**
 * An ordinary chat hears how chats it started ended, end to end in the push
 * service (`chatPush.ts`). The stage is `chatPushTestkit.ts`.
 */
import { beforeEach, expect, it } from "@effect/vitest";
import { Effect } from "effect";

import { ORPHANED_PROVIDER_SESSION_ERROR } from "../orchestration/orphanedSession.ts";
import type { OutgoingRemoteChat } from "../remoteComputers/remoteChatStore.ts";
import { remoteError } from "../remoteComputers/remoteDaemonClient.ts";
import {
  ask,
  byParent,
  childId,
  heard,
  notices,
  parentId,
  pause,
  REMOTE,
  resetWorld,
  run,
  session,
  status,
  touch,
  turn,
  watchRemote,
  world,
} from "./chatPushTestkit.ts";
import { iso, MINUTE, real, virtualNow } from "./connectorRepliesTestkit.ts";
import { AssistantPushService } from "./Services/AssistantPush.ts";

beforeEach(resetWorld);

/** The app went down in the middle of that turn and started again (`serverRuntimeStartup.ts`). */
const cutOff = (id: string, requestedAt: string, row: "running" | "completed") =>
  Effect.gen(function* () {
    yield* turn(id, requestedAt, row, childId, "running");
    world.shells.set(childId, {
      ...world.shells.get(childId)!,
      session: {
        status: "error",
        activeTurnId: null,
        lastError: ORPHANED_PROVIDER_SESSION_ERROR,
        updatedAt: iso(),
      },
    });
    yield* touch(childId, "thread.session-set");
  });

it.live("another computer: the result starts one turn in the chat, once it is free", () =>
  run(
    Effect.gen(function* () {
      yield* watchRemote;
      session(parentId, "running");
      yield* pause(real(MINUTE));
      world.there = () => status("done");
      yield* pause(real(2 * MINUTE));
      expect(notices()).toHaveLength(0);
      session(parentId, "ready");
      expect(yield* heard(1)).toBe(true);
      expect(notices()[0]?.origin).toMatchObject({ kind: "system", component: "assistant-push" });
      expect(notices()[0]?.text).toContain("Fixed, tests pass.");
      yield* pause(real(3 * MINUTE));
      expect(notices()).toHaveLength(1);
    }),
  ),
);

for (const row of ["running", "completed"] as const) {
  it.live(`cut off by a restart (its turn reads "${row}"), went on, finished: told once`, () =>
    run(
      Effect.gen(function* () {
        const asked = iso();
        yield* ask(childId, byParent, asked);
        yield* cutOff("turn-1", asked, row);
        world.answers.set(childId, "Let me look at the files first.");
        // An update is checked for a while before the chats go on.
        yield* pause(real(2 * MINUTE));
        expect(notices()).toHaveLength(0);
        const again = iso();
        yield* ask(childId, { kind: "system", component: "self-update-continue" }, again);
        world.answers.set(childId, "All 12 tests pass.");
        yield* turn("turn-2", again, "completed");
        expect(yield* heard(1)).toBe(true);
        yield* pause(real(5 * MINUTE));
        expect(notices()).toHaveLength(1);
        expect(notices()[0]?.text).toContain("All 12 tests pass.");
        expect(notices()[0]?.text).toContain("— finished");
      }),
    ),
  );
}

it.live("cut off by a restart and never went on: told as a failure, not as finished", () =>
  run(
    Effect.gen(function* () {
      const asked = iso();
      yield* ask(childId, byParent, asked);
      yield* cutOff("turn-1", asked, "completed");
      expect(yield* heard(1, 8)).toBe(true);
      expect(notices()).toHaveLength(1);
      expect(notices()[0]?.text).toContain("— failed");
    }),
  ),
);

it.live("a restart in the middle loses nothing and repeats nothing", () =>
  Effect.gen(function* () {
    yield* run(watchRemote.pipe(Effect.andThen(pause(100))));
    expect(notices()).toHaveLength(0);
    // It ended while this computer was off.
    world.there = () => status("done");
    yield* run(heard(1));
    expect(notices()).toHaveLength(1);
    yield* run(pause(real(2 * MINUTE)));
    expect(notices()).toHaveLength(1);
  }),
);

it.live("a failure is told only once it holds; an update that goes on is not one", () =>
  run(
    Effect.gen(function* () {
      yield* watchRemote;
      world.there = () => status("failed", { error: "The daemon restarted." });
      yield* pause(real(MINUTE / 2));
      world.there = () => status("running");
      yield* pause(real(2 * MINUTE));
      expect(notices()).toHaveLength(0);
      world.there = () => status("failed", { error: "You've hit your limit." });
      expect(yield* heard(1)).toBe(true);
      expect(notices()[0]?.text).toContain("You've hit your limit.");
    }),
  ),
);

it.live("read with chat_status: the chat is not woken for it", () =>
  run(
    Effect.gen(function* () {
      yield* watchRemote;
      const push = yield* AssistantPushService;
      world.there = () => status("done");
      yield* push.noteRead!({
        threadId: REMOTE,
        conversationThreadId: parentId,
        seen: { at: iso(), remoteStatus: yield* status("done") },
      });
      yield* pause(real(3 * MINUTE));
      expect(notices()).toHaveLength(0);
    }),
  ),
);

it.live("a chat that wakes itself five times: told once, and once more at the end", () =>
  run(
    Effect.gen(function* () {
      const at = iso();
      yield* ask(childId, byParent, at);
      const backgroundWork = { count: 1, since: at };
      world.shells.set(childId, { ...world.shells.get(childId)!, backgroundWork });
      for (let wake = 0; wake < 5; wake += 1) {
        yield* turn(`turn-${wake}`, iso(), "completed");
        yield* pause(real(MINUTE));
      }
      expect(notices()).toHaveLength(1);
      expect(notices()[0]?.text).toContain("still runs there");
      // What it left running ends, and no turn follows.
      world.shells.set(childId, { ...world.shells.get(childId)!, backgroundWork: null });
      yield* touch(childId, "thread.background-work-set");
      expect(yield* heard(2, 3)).toBe(true);
      expect(notices()[1]?.text).toContain("did nothing more");
      yield* pause(real(2 * MINUTE));
      expect(notices()).toHaveLength(2);
    }),
  ),
);

it.live("another computer: its own chats still work, and its end is not an hour late", () =>
  run(
    Effect.gen(function* () {
      yield* watchRemote;
      world.there = () => status("done", { stillWorking: true });
      expect(yield* heard(1)).toBe(true);
      yield* pause(real(5 * MINUTE));
      world.there = () => status("done", { turnId: "turn-2", stillWorking: true });
      yield* pause(real(3 * MINUTE));
      expect(notices()).toHaveLength(1);
      // It fell asleep meanwhile: not woken for what is told already.
      world.power = "asleep";
      const before = world.reads;
      yield* pause(real(5 * MINUTE));
      expect(world.reads).toBe(before);
      world.power = "awake";
      world.there = () => status("done", { turnId: "turn-6" });
      expect(yield* heard(2)).toBe(true);
    }),
  ),
);

it.live("a finished chat still watched is read whole by an event, not every ten seconds", () =>
  run(
    Effect.gen(function* () {
      const at = iso();
      yield* ask(childId, byParent, at);
      yield* turn("turn-a", at, "error");
      expect(yield* heard(1)).toBe(true);
      yield* pause(real(MINUTE));
      const before = world.detailReads;
      yield* pause(real(4 * MINUTE));
      expect(world.detailReads - before).toBeLessThanOrEqual(1);
      // Its next turn is seen at once.
      yield* turn("turn-b", iso(), "completed");
      expect(yield* heard(2, 1)).toBe(true);
    }),
  ),
);

it.live("a computer that doesn't answer holds up nobody; a chat deleted there is told", () =>
  run(
    Effect.gen(function* () {
      yield* watchRemote;
      world.there = () => Effect.never;
      yield* pause(real(MINUTE / 2));
      // A chat of this computer goes on meanwhile.
      const requestedAt = iso();
      yield* ask(childId, byParent, requestedAt);
      yield* turn("turn-a", requestedAt, "completed");
      expect(yield* heard(1, 1)).toBe(true);
      expect(notices()[0]?.text).toContain("«Write tests»");
      world.there = () => Effect.fail(remoteError("refused", "gone", 404));
      expect(yield* heard(2, 6)).toBe(true);
      expect(notices()[1]?.text).toContain("no longer on uno-work");
    }),
  ),
);

it.live("this computer: a chat it started comes back; the person's own turns there don't", () =>
  run(
    Effect.gen(function* () {
      const first = iso();
      yield* ask(childId, byParent, first);
      // The person adds a line while the outcome is still owed: it is told.
      yield* ask(childId, undefined, iso());
      yield* turn("turn-a", first, "completed");
      expect(yield* heard(1)).toBe(true);
      expect(notices()[0]?.text).toContain("All 12 tests pass.");
      // Now the person goes on there.
      const theirs = iso();
      yield* ask(childId, undefined, theirs);
      yield* turn("turn-b", theirs, "completed");
      yield* pause(real(2 * MINUTE));
      expect(notices()).toHaveLength(1);
      // The parent asks again: it hears again.
      const again = iso();
      yield* ask(childId, byParent, again);
      yield* turn("turn-c", again, "completed");
      expect(yield* heard(2)).toBe(true);
    }),
  ),
);

it.live(
  "this computer: read inside the turn, or reported by the chat itself — not told again",
  () =>
    run(
      Effect.gen(function* () {
        const push = yield* AssistantPushService;
        session(parentId, "running");
        const first = iso();
        yield* ask(childId, byParent, first);
        yield* turn("turn-a", first, "completed");
        // Noticed already, waiting for the parent's turn to end.
        yield* pause(real(MINUTE));
        const seen = yield* push.outcomeOf!(childId);
        yield* push.noteRead!({
          threadId: childId,
          conversationThreadId: parentId,
          seen: seen!,
        });
        session(parentId, "ready");
        yield* pause(real(2 * MINUTE));
        expect(notices()).toHaveLength(0);

        const second = iso();
        yield* ask(childId, byParent, second);
        yield* ask(parentId, { kind: "agent", threadId: childId }, iso());
        yield* turn("turn-b", second, "completed");
        yield* pause(real(2 * MINUTE));
        expect(notices()).toHaveLength(0);
      }),
    ),
);

it.live("read while it still ran: the end that comes right after is told", () =>
  run(
    Effect.gen(function* () {
      const push = yield* AssistantPushService;
      const at = iso();
      yield* ask(childId, byParent, at);
      session(childId, "running");
      const seen = yield* push.outcomeOf!(childId);
      expect(seen?.settled).toBeNull();
      // It ends between the look and the note about it.
      yield* turn("turn-a", at, "completed");
      yield* push.noteRead!({ threadId: childId, conversationThreadId: parentId, seen: seen! });
      expect(yield* heard(1)).toBe(true);

      yield* watchRemote;
      const early = { at: iso(), remoteStatus: yield* status("running") };
      world.there = () => status("done");
      yield* push.noteRead!({ threadId: REMOTE, conversationThreadId: parentId, seen: early });
      expect(yield* heard(2)).toBe(true);
    }),
  ),
);

it.live("chats started before the update: one still running comes back, the rest is silent", () =>
  Effect.gen(function* () {
    const entry = (threadId: string, minutesAgo: number): OutgoingRemoteChat => ({
      threadId,
      boxId: 395,
      computerName: "uno-work",
      title: threadId,
      assistantProjectId: "",
      conversationThreadId: parentId,
      startedAt: new Date(virtualNow() - minutesAgo * MINUTE).toISOString(),
      state: "running",
      lastMessage: null,
      checkedAt: null,
    });
    // Its computer sleeps: not woken for this.
    world.ledger = [entry("three-days-old", 3 * 24 * 60), entry("over", 300)];
    world.there = () => status("done");
    world.power = "asleep";
    yield* run(pause(real(4 * MINUTE)));
    expect(world.reads).toBe(0);
    // It is up: over by the first read, so nothing is told, now or later.
    world.power = "awake";
    yield* run(pause(real(4 * MINUTE)));
    expect(world.reads).toBe(1);
    expect(notices()).toHaveLength(0);

    world.ledger = [entry("running", 300), ...world.ledger];
    world.there = () => status("running");
    yield* run(
      Effect.gen(function* () {
        yield* pause(real(MINUTE));
        world.there = () => status("done");
        expect(yield* heard(1, 6)).toBe(true);
      }),
    );
    expect(notices()).toHaveLength(1);
    // The next start finds nothing new.
    yield* run(pause(real(MINUTE)));
    expect(notices()).toHaveLength(1);
  }),
);

for (const marked of [true, false]) {
  it.live(
    marked
      ? "the result of a chat that read someone's letter brings its mark into the chat it tells"
      : "the result of a chat without the mark leaves the chat it tells without one",
    () =>
      run(
        Effect.gen(function* () {
          if (marked) world.letters.add(childId);
          const asked = iso();
          yield* ask(childId, byParent, asked);
          yield* turn("turn-1", asked, "completed");
          expect(yield* heard(1)).toBe(true);
          expect(world.letters.has(parentId)).toBe(marked);
        }),
      ),
  );
}
