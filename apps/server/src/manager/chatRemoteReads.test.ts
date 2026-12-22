import { describe, expect, it } from "vitest";

import { EMPTY_PUSH_STATE, type PushState, type PushWatch } from "./assistantPush.ts";
import {
  atRest,
  CHAT_REMOTE_MAX_WAKES,
  CHAT_REMOTE_REST_MS,
  CHAT_REMOTE_RETRY_MAX_MS,
  computerPowerOf,
  mayReadRemote,
  notAtRest,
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
    ...extra,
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

  it("one turned off is never started, an assistant's neither", () => {
    const { chat: _chat, ...assistants } = watch;
    expect(mayReadRemote(watch, "off")).toBe(false);
    expect(mayReadRemote(assistants, "off")).toBe(false);
    expect(mayReadRemote(watch, "unknown")).toBe(false);
    expect(mayReadRemote(watch, "awake")).toBe(true);
    expect(mayReadRemote(assistants, "asleep")).toBe(true);
  });

  it("a sleeping one is woken for an owed outcome only, and never without end", () => {
    expect(mayReadRemote(watch, "asleep")).toBe(true);
    expect(mayReadRemote({ ...watch, toldAt: at(1) }, "asleep")).toBe(false);
    expect(mayReadRemote({ ...watch, adopted: true }, "asleep")).toBe(false);
    expect(mayReadRemote(atRest(state, "child", T0).watches[0]!, "asleep")).toBe(false);
    let woken = state;
    for (let wake = 0; wake < CHAT_REMOTE_MAX_WAKES; wake += 1) woken = noteWake(woken, "child");
    expect(mayReadRemote(woken.watches[0]!, "asleep")).toBe(false);
    expect(mayReadRemote(woken.watches[0]!, "awake")).toBe(true);
  });
});

describe("how often", () => {
  it("at rest: hourly, across a restart too; a running turn there starts it over", () => {
    const rested = atRest(state, "child", T0);
    const entry = rested.watches[0]!;
    // No read since the daemon started: the mark in the state still counts.
    expect(due(entry, 59, -1e9)).toBe(false);
    expect(due(entry, 60, -1e9)).toBe(true);
    expect(due(entry, 100, 60)).toBe(false);
    expect(due(entry, 120, 60)).toBe(true);
    expect(CHAT_REMOTE_REST_MS).toBe(60 * MINUTE);
    expect(due(notAtRest(rested, "child").watches[0]!, 20, 17)).toBe(true);
    // Trouble must hold a minute: looked at again soon.
    expect(due(entry, 1, 0, { troublePending: true })).toBe(true);
  });

  it("a computer that doesn't answer is asked more rarely, at most hourly", () => {
    expect(remoteRetryMs(10_000, 0)).toBe(10_000);
    expect(remoteRetryMs(10_000, 3)).toBe(80_000);
    expect(remoteRetryMs(180_000, 50)).toBe(CHAT_REMOTE_RETRY_MAX_MS);
  });
});
