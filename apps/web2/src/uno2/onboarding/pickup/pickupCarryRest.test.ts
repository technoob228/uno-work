import { describe, expect, it } from "vitest";

import type { CarryBots, CarryComputer, CarryEntry, CarryLook } from "./pickupCarry";
import { carriedLine, carryRest, readStayed, saveStayed, takeAllBack } from "./pickupCarryRest";

const memoryStore = () => {
  const kept = new Map<string, string>();
  return {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  };
};
const lookOf = (over: Partial<CarryLook>): CarryLook => ({
  present: true,
  computer_id: "c",
  known: true,
  schedules: [],
  stays: { count: 0, titles: [] },
  entries: [],
  has_memory: false,
  memory_sum: "",
  memory_in: null,
  ...over,
});
const secret = {
  key: "k",
  title: "Log in",
  prompt: "",
  cron: "",
  timezone: "",
  next_run_at: "",
  stays: "secret" as const,
};
const bots: CarryBots = {
  name: async () => "Uno",
  has: async () => true, carry: async () => ({}) };
const computer = (look: () => Promise<CarryLook>): CarryComputer => ({
  name: "Cloud",
  look,
  entries: async () => [],
  step: async () => ({ state: "" }),
});

describe("behind the press", () => {
  it("one that is away or not over is kept for later, and what stayed is said once", async () => {
    const told: string[] = [];
    const store = memoryStore();
    let now = 1_000_000;
    const there: Record<string, () => Promise<CarryLook>> = {
      done: async () => lookOf({ schedules: [secret] }),
      waits: async () => lookOf({ known: false, schedules: [secret] }),
      broken: () => Promise.reject(new Error("down")),
    };
    const deps = {
      computer: (id: string) => (there[id] ? computer(there[id]) : null),
      bots,
      store,
      now: () => now,
      tell: (words: { title: string }) => void told.push(words.title),
    };
    // Without the bots' service the words are still said.
    const mute = { ...deps, store: memoryStore(), bots: { ...bots, name: () => Promise.reject(new Error("down")) } };
    there["other"] = async () => lookOf({ schedules: [{ ...secret, title: "Other" }] });
    await carryRest({ botId: "uno", computers: ["other"] }, mute);
    expect(told.splice(0)).toEqual(["1 schedule stays in Uno 1.x"]);
    const left = { botId: "uno", computers: ["done", "away", "waits", "broken"] };
    const after = await carryRest(left, deps);
    expect(after).toEqual({ botId: "uno", computers: ["away", "waits", "broken"] });
    expect(told).toHaveLength(1);
    expect(readStayed(store).map((one) => one.title)).toContain("Log in");
    // Half a minute later nobody is asked again.
    now += 30_000;
    there["waits"] = async () => lookOf({});
    expect(await carryRest(after!, deps)).toEqual(after);
    now += 120_000;
    there["broken"] = async () => lookOf({ schedules: [secret] });
    expect(await carryRest(after!, deps)).toEqual({ botId: "uno", computers: ["away"] });
    expect(told).toHaveLength(1);
  });
});

describe("the way back", () => {
  it("forgets those that never left, so that Settings say nothing more", async () => {
    const store = memoryStore();
    saveStayed([{ title: "Log in", why: "secret" }], store);
    expect(await takeAllBack([], bots, store)).toBe("back");
    expect(carriedLine([], readStayed(store))).toBeNull();
  });
});

describe("the line in Settings", () => {
  const entry = (state: CarryEntry["state"]): CarryEntry => ({
    key: state,
    title: state,
    bot_id: "uno",
    state,
  });
  it("tells what runs with the bot, what goes back and what stayed", () => {
    expect(carriedLine([], [])).toBeNull();
    expect(carriedLine([entry("moved")], [{ title: "Log in", why: "secret" }])).toEqual({
      title: "Your assistant’s schedules",
      description: "1 schedule from Uno 1.x runs with your main bot. Still in Uno 1.x: “Log in”.",
      canGiveBack: true,
    });
    expect(carriedLine([entry("returning")], [])).toMatchObject({
      description: "1 schedule goes back after the next run.",
      canGiveBack: false,
    });
  });
});
