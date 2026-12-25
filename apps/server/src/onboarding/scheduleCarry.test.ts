import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  type OldRun,
  type OldSchedule,
  oldScheduleKey,
  type OldSchedules,
  ScheduleCarry,
} from "./scheduleCarry.ts";

const MIN = 60_000;
const at = (clock: string) => Date.parse(`2027-01-${clock}:00.000Z`);
const iso = (clock: string) => new Date(at(clock)).toISOString();
const KEY = "computer:env-1/automation:7";

let dir: string;
beforeEach(async () => {
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), "carry-"));
});
afterEach(() => fsp.rm(dir, { recursive: true, force: true }));

/** Every day at 08:00, by a console that keeps it. */
function stand(start = "09T20:00") {
  let now = at(start);
  const next = (from: number) => {
    const day = 24 * 60 * MIN;
    const eight = Math.floor(from / day) * day + 8 * 60 * MIN;
    return new Date(eight > from ? eight : eight + day).toISOString();
  };
  let old: OldSchedule | null = {
    kind: "automation",
    id: 7,
    title: "Morning summary",
    prompt: "Collect the orders",
    cron: "0 8 * * *",
    timezone: "UTC",
    enabled: true,
    nextRunAt: next(now),
  };
  const runs: OldRun[] = [];
  const calls: string[] = [];
  let failing: string | null = null;
  const said = <A>(name: string, work: () => A): Promise<A> => {
    if (failing === name) return Promise.reject(new Error("no answer"));
    calls.push(name);
    return Promise.resolve(work());
  };
  const keeper: OldSchedules = {
    list: () => said("list", () => (old ? [old] : [])),
    setEnabled: (_, enabled) =>
      said(enabled ? "on" : "off", () => {
        old = { ...old!, enabled, nextRunAt: enabled ? next(now) : null };
        return old;
      }),
    runs: () => said("runs", () => [...runs]),
    runNow: () =>
      said("run now", () => {
        runs.push({
          id: 100 + runs.length,
          timed: false,
          waiting: true,
          dropped: false,
          createdAt: new Date(now).toISOString(),
        });
      }),
  };
  const file = path.join(dir, "deep", "journal.json");
  return {
    carry: () => new ScheduleCarry({ file, computerId: "env-1", old: keeper, now: () => now }),
    file,
    runs,
    calls,
    old: () => old,
    set: (change: Partial<OldSchedule> | null) => {
      old = change === null ? null : { ...old!, ...change };
    },
    go: (clock: string) => {
      now = at(clock);
    },
    fail: (name: string | null) => {
      failing = name;
    },
  };
}
const run = (over: Partial<OldRun> & { id: number; createdAt: string }): OldRun => ({
  timed: true,
  waiting: false,
  dropped: false,
  ...over,
});

describe("turning the old one off", () => {
  it("tells the first moment it hasn't covered, and says the same when asked again", async () => {
    const s = stand();
    expect(oldScheduleKey("env-1", { kind: "automation", id: 7 })).toBe(KEY);
    const off = { state: "off", from: iso("10T08:00") };
    expect(await s.carry().turnOff(KEY, "uno")).toEqual(off);
    expect(s.old()?.enabled).toBe(false);
    s.go("12T20:00");
    // Another window, a new start of the computer: the journal is on the disk.
    expect(await s.carry().turnOff(KEY, "uno")).toEqual(off);
    await s.carry().settle(KEY);
    expect((await s.carry().entries())[0]).toMatchObject({ state: "moved", settled: true });
    expect(s.calls.filter((one) => one === "off")).toHaveLength(1);
  });

  it("nothing is touched ten minutes before its time or while a run waits", async () => {
    const s = stand("10T07:50");
    s.go("10T07:51");
    expect(await s.carry().turnOff(KEY, "uno")).toEqual({
      state: "soon",
      next_run_at: iso("10T08:00"),
    });
    s.go("10T07:50");
    s.runs.push(run({ id: 5, waiting: true, createdAt: iso("10T07:49") }));
    expect(await s.carry().turnOff(KEY, "uno")).toEqual({ state: "busy" });
    expect(s.calls).not.toContain("off");
    expect(await s.carry().entries()).toEqual([]);
  });

  it("one the person has turned off or deleted isn't moved", async () => {
    const s = stand();
    s.set({ enabled: false, nextRunAt: null });
    expect(await s.carry().turnOff(KEY, "uno")).toEqual({ state: "paused" });
    s.set(null);
    expect(await s.carry().turnOff(KEY, "uno")).toEqual({ state: "gone" });
  });

  it("the answer to the switch was lost: the same press goes on from there", async () => {
    const s = stand();
    s.fail("off");
    await expect(s.carry().turnOff(KEY, "uno")).rejects.toThrow();
    expect((await s.carry().entries())[0]).toMatchObject({ state: "turning_off" });
    s.fail(null);
    // It had got there after all.
    s.set({ enabled: false, nextRunAt: null });
    s.go("10T21:00");
    expect(await s.carry().turnOff(KEY, "uno")).toEqual({ state: "off", from: iso("10T08:00") });
  });

  it("its moment came meanwhile: run it counts as covered, dropped it doesn't", async () => {
    for (const [dropped, from] of [
      [true, iso("10T08:00")],
      [false, new Date(at("10T08:00") + 13_000).toISOString()],
    ] as const) {
      const s = stand();
      s.fail("off");
      await expect(s.carry().turnOff(KEY, "uno")).rejects.toThrow();
      s.fail(null);
      s.set({ enabled: false, nextRunAt: null });
      const createdAt = new Date(at("10T08:00") + 12_000).toISOString();
      s.runs.push(run({ id: 9, dropped, createdAt }));
      expect(await s.carry().turnOff(KEY, "uno")).toEqual({ state: "off", from });
      await fsp.rm(s.file);
    }
  });

  it("another bot has it: it isn't taken from there, unless that bot is gone", async () => {
    const s = stand();
    await s.carry().turnOff(KEY, "uno");
    await s.carry().settle(KEY);
    s.set({ enabled: true, nextRunAt: iso("10T08:00") });
    expect(await s.carry().turnOff(KEY, "ana")).toEqual({ state: "elsewhere", bot_id: "uno" });
    expect(await s.carry().turnOff(KEY, "ana", "uno")).toEqual({
      state: "off",
      from: iso("10T08:00"),
    });
  });

  it("a journal that can't be read stops everything", async () => {
    const s = stand();
    await s.carry().turnOff(KEY, "uno");
    await fsp.writeFile(s.file, "{ half");
    await expect(s.carry().turnOff(KEY, "uno")).rejects.toThrow();
    await expect(s.carry().takeBack(KEY)).rejects.toThrow();
  });
});

describe("turning it on again", () => {
  const moved = async (s: ReturnType<typeof stand>) => {
    await s.carry().turnOff(KEY, "uno");
    await s.carry().settle(KEY);
  };

  it("goes on by itself from the moment the bot gives back", async () => {
    const s = stand();
    await moved(s);
    expect(await s.carry().takeBack(KEY)).toEqual({ state: "returning", bot_id: "uno" });
    // Nobody moves it to the bot again meanwhile.
    expect(await s.carry().turnOff(KEY, "uno")).toEqual({ state: "returning" });
    expect(await s.carry().turnOn(KEY, iso("10T08:00"))).toEqual({ state: "on", late: false });
    expect(s.old()).toMatchObject({ enabled: true, nextRunAt: iso("10T08:00") });
    expect(s.calls).not.toContain("run now");
    expect(await s.carry().entries()).toEqual([]);
  });

  it("a moment that passed meanwhile is run once, however often it is asked", async () => {
    const s = stand();
    await moved(s);
    await s.carry().takeBack(KEY);
    s.go("10T09:00");
    s.fail("run now");
    await expect(s.carry().turnOn(KEY, iso("10T08:00"))).rejects.toThrow();
    s.fail(null);
    // It may be on its way: a minute is given to it.
    expect(await s.carry().turnOn(KEY, iso("10T08:00"))).toEqual({ state: "wait" });
    s.go("10T09:02");
    expect(await s.carry().turnOn(KEY, iso("10T08:00"))).toEqual({ state: "on", late: true });
    expect(s.calls.filter((one) => one === "run now")).toHaveLength(1);
    expect(await s.carry().turnOn(KEY, iso("10T08:00"))).toEqual({ state: "gone" });
  });

  it("cut off after it was on, and it has come by itself since: not a second time", async () => {
    const s = stand();
    await moved(s);
    await s.carry().takeBack(KEY);
    s.fail("on");
    await expect(s.carry().turnOn(KEY, iso("10T08:00"))).rejects.toThrow();
    s.fail(null);
    s.set({ enabled: true, nextRunAt: iso("11T08:00") });
    s.runs.push(run({ id: 9, createdAt: iso("10T08:00") }));
    s.go("10T08:30");
    await s.carry().turnOn(KEY, iso("10T08:00"));
    expect(s.calls).not.toContain("run now");
  });

  it("the bot was never told to begin: the moment it was to begin with is still nobody's", async () => {
    const s = stand();
    await s.carry().turnOff(KEY, "uno");
    expect(await s.carry().takeBack(KEY)).toEqual({
      state: "returning",
      bot_id: "uno",
      from: iso("10T08:00"),
    });
  });

  it("deleted at the bot it stays off here", async () => {
    const s = stand();
    await moved(s);
    await s.carry().takeBack(KEY);
    await s.carry().leaveOff(KEY);
    expect(s.old()?.enabled).toBe(false);
    expect(await s.carry().entries()).toEqual([]);
  });
});
