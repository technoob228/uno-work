import { describe, expect, it } from "vitest";

import { EMPTY_PUSH_STATE, type PushState, type PushWatch } from "./assistantPush.ts";
import {
  atRest,
  CHAT_REMOTE_MAX_WAKES,
  CHAT_REMOTE_REST_MS,
  CHAT_REMOTE_RETRY_MAX_MS,
  computerPowerOf,
  mayReadRemote,
  type ComputerPower,
  notAtRest,
  noteAsleep,
  noteWake,
  remoteReadDue,
  remoteRetryMs,
} from "./chatRemoteReads.ts";

const T0 = Date.parse("2026-12-21T10:00:00.000Z");
const MINUTE = 60_000;
const at = (minutes: number) => new Date(T0 + minutes * MINUTE).toISOString();

const watch: PushWatch = {
  threadId: "child",
  assistantProjectId: "",
  conversationThreadId: "parent",
  via: null,
  since: at(0),
  startedAt: at(0),
  chat: true,
  remote: { boxId: 395, computerName: "uno-work" },
};
const state: PushState = { ...EMPTY_PUSH_STATE, watches: [watch] };
const due = (entry: PushWatch, minutes: number, readAt = 0, extra = {}) =>
  remoteReadDue({
    watch: entry,
    nowMs: T0 + minutes * MINUTE,
    readAtMs: T0 + readAt * MINUTE,
    failures: 0,
    troublePending: false,
    phaseMs: T0,
    ...extra,
  });
/** Read last at minute `readAt`; the console says "last used" at minute `usedAt` (null: nothing). */
const may = (
  entry: PushWatch,
  power: ComputerPower,
  { now = 60, readAt = 0, usedAt = null as number | null } = {},
) =>
  mayReadRemote({
    watch: entry,
    seen: { power, lastActiveAt: usedAt === null ? null : at(usedAt) },
    nowMs: T0 + now * MINUTE,
    answeredAtMs: T0 + readAt * MINUTE,
  });

describe("which computers a read may touch", () => {
  it("the console's words: up, asleep, off", () => {
    expect(computerPowerOf("running")).toBe("awake");
    for (const status of ["sleeping", "paused_ram"]) expect(computerPowerOf(status)).toBe("asleep");
    for (const status of ["stopped", "stopping", "suspended", "archived", "error", "new-word"]) {
      expect(computerPowerOf(status)).toBe("off");
    }
    expect(computerPowerOf("starting")).toBe("unknown");
  });

  it("one turned off or gone is never started, an assistant's neither", () => {
    const { chat: _chat, ...assistants } = watch;
    for (const power of ["off", "gone"] as const) {
      expect(may(watch, power)).toBe(false);
      expect(may(assistants, power)).toBe(false);
    }
    expect(may(watch, "unknown")).toBe(false);
    expect(may(watch, "awake")).toBe(true);
    expect(may(assistants, "asleep")).toBe(true);
  });

  it("a sleeping one is woken for an owed outcome only, and never without end", () => {
    expect(may(watch, "asleep")).toBe(true);
    const unused = { now: 61, readAt: 60, usedAt: 50 };
    expect(may({ ...watch, toldAt: at(1) }, "asleep", unused)).toBe(false);
    expect(may({ ...watch, adopted: true }, "asleep")).toBe(false);
    const rested = atRest(state, "child", T0 + 60 * MINUTE).watches[0]!;
    expect(may(rested, "asleep", unused)).toBe(false);
    let woken = state;
    for (let wake = 0; wake < CHAT_REMOTE_MAX_WAKES; wake += 1) woken = noteWake(woken, "child");
    expect(may(woken.watches[0]!, "asleep")).toBe(false);
    expect(may(woken.watches[0]!, "awake")).toBe(true);
    // Used since, but its three wakes are spent.
    const spent = atRest(woken, "child", T0).watches[0]!;
    expect(may(spent, "asleep", { usedAt: 30 })).toBe(false);
  });

  it("at rest and asleep again: read once more only if it was used since the last read", () => {
    const rested = atRest(state, "child", T0).watches[0]!;
    expect(may(rested, "asleep", { usedAt: 25 })).toBe(true);
    expect(may(rested, "asleep", { usedAt: 0 })).toBe(false);
    // Our own wake is written down up to a minute after it.
    const woke = atRest(state, "child", T0, true).watches[0]!;
    expect(may(woke, "asleep", { usedAt: 1 })).toBe(false);
    expect(may(woke, "asleep", { usedAt: 25 })).toBe(true);
    // A plan's limit was told, then it ran again when last read.
    const resumed = notAtRest(atRest(state, "child", T0), "child").watches[0]!;
    expect(may({ ...resumed, toldAt: at(0) }, "asleep", { usedAt: 25 })).toBe(true);
  });

  it("a console that doesn't say when it was used: a gap in the reads, once", () => {
    const rested = atRest(state, "child", T0);
    // Reads go on every 3 minutes while it is up: a small gap hides nothing.
    expect(may(rested.watches[0]!, "asleep", { now: 4 })).toBe(false);
    expect(may(rested.watches[0]!, "asleep", { now: 60 })).toBe(true);
    const slept = noteAsleep(rested, "child", true);
    expect(may(slept.watches[0]!, "asleep", { now: 600 })).toBe(false);
    const up = noteAsleep(slept, "child", false);
    expect(may(up.watches[0]!, "asleep", { now: 600 })).toBe(true);
  });
});

describe("how often", () => {
  it("at rest: every 3 minutes, below the shortest sleep timer; a running turn starts it over", () => {
    const rested = atRest(state, "child", T0);
    const entry = rested.watches[0]!;
    expect(CHAT_REMOTE_REST_MS).toBe(3 * MINUTE);
    expect(due(entry, 62, 60)).toBe(false);
    expect(due(entry, 63, 60)).toBe(true);
    expect(due(notAtRest(rested, "child").watches[0]!, 20, 19)).toBe(true);
    // Trouble must hold a minute: looked at again soon.
    expect(due(entry, 1, 0, { troublePending: true })).toBe(true);
  });

  it("chats of any age are due together: one refresh of the console's list serves them all", () => {
    const phaseMs = T0 - 77_000;
    const ages = [1, 9, 40, 100, 500, 3000];
    const looks = new Set<number>();
    for (const [index, age] of ages.entries()) {
      const entry = { ...watch, since: at(-age), startedAt: at(-age) };
      let readAtMs = T0 + index * 7_000;
      for (let nowMs = readAtMs; nowMs < T0 + 60 * MINUTE; nowMs += 1_000) {
        const input = {
          watch: entry,
          nowMs,
          readAtMs,
          failures: 0,
          troublePending: false,
          phaseMs,
        };
        if (!remoteReadDue(input)) continue;
        readAtMs = nowMs;
        looks.add(nowMs);
      }
    }
    // Every look is at the start of a 10 s cell of one grid.
    for (const nowMs of looks) expect((nowMs - phaseMs) % 10_000).toBe(0);
  });

  it("the state is not written on every read at rest", () => {
    const rested = atRest(state, "child", T0);
    expect(atRest(rested, "child", T0 + 3 * MINUTE)).toBe(rested);
    expect(atRest(rested, "child", T0 + 11 * MINUTE)).not.toBe(rested);
  });

  it("a computer that doesn't answer is asked more rarely, at most hourly", () => {
    expect(remoteRetryMs(10_000, 0)).toBe(10_000);
    expect(remoteRetryMs(10_000, 3)).toBe(80_000);
    expect(remoteRetryMs(180_000, 50)).toBe(CHAT_REMOTE_RETRY_MAX_MS);
  });
});
