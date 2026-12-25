import { describe, expect, it } from "vitest";

import {
  bringBack,
  type CarryAnswer,
  type CarryBots,
  type CarryComputer,
  type CarryEntry,
  carryLine,
  type CarryLook,
  carryOver,
  carryPlan,
  type CarryStepAnswer,
  carryTold,
  finishHalfWay,
} from "./pickupCarry";

const KEY = "computer:env-1/automation:7";
const FROM = "2027-01-10T08:00:00.000Z";
const look = (over: Partial<CarryLook> = {}): CarryLook => ({
  present: true,
  computer_id: "env-1",
  known: true,
  schedules: [
    {
      key: KEY,
      title: "Morning summary",
      prompt: "Collect the orders",
      cron: "0 9 * * *",
      timezone: "Europe/Lisbon",
      next_run_at: FROM,
    },
  ],
  stays: { count: 2, titles: ["Review PRs", "After a call"] },
  entries: [],
  has_memory: true,
  memory_sum: "sum-1",
  memory_in: null,
  memory: { notes: "Opens at nine", instructions: "Be brief", facts: [], hidden: 1, cut: false },
  ...over,
});
const entry = (state: CarryEntry["state"], key = KEY): CarryEntry => ({
  key,
  title: "Morning summary",
  bot_id: "uno",
  state,
});

function stand(
  over: {
    look?: CarryLook | null;
    entries?: readonly CarryEntry[];
    steps?: Record<string, CarryStepAnswer | Error>;
    bot?: (body: Record<string, unknown>) => CarryAnswer | null | Error | undefined;
    has?: readonly string[];
  } = {},
) {
  const did: string[] = [];
  const answers: Record<string, CarryStepAnswer | Error> = {
    off: { state: "off", from: FROM },
    settle: { state: "moved" },
    take_back: { state: "returning", bot_id: "uno" },
    on: { state: "on" },
    leave: { state: "gone" },
    remembered: { state: "kept" },
    ...over.steps,
  };
  const computer: CarryComputer = {
    name: "Cloud",
    look: async () => (over.look === undefined ? look() : over.look),
    entries: async () => over.entries ?? [],
    step: async (step) => {
      did.push(step.action === "on" ? `on ${step.from}` : step.action);
      const answer = answers[step.action]!;
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
  const bots: CarryBots = {
    has: async (id) => (over.has ?? ["uno"]).includes(id),
    carry: async (_, body) => {
      const what = Object.keys(body)[0]!;
      did.push(`bot ${what}`);
      const said = over.bot?.(body as Record<string, unknown>);
      if (said instanceof Error) throw said;
      if (said !== undefined) return said;
      if (what === "memory") return { memory: { saved: true, hidden: 0 } };
      if (what === "prepare") return { schedules: [{ key: KEY, state: "ready" }] };
      return what === "begin" ? { state: "on" } : { state: "off", from: FROM };
    },
  };
  return { computer, bots, did };
}

describe("carrying over", () => {
  it("the old one goes off only after the bot has it written down, and the bot begins only after that", async () => {
    const s = stand();
    const result = await carryOver({ ...s, botId: "uno" });
    expect(s.did).toEqual([
      "bot memory",
      "remembered",
      "bot prepare",
      "off",
      "bot begin",
      "settle",
    ]);
    expect(result).toEqual({
      moved: [{ title: "Morning summary", late: false }],
      stayed: [],
      hidden: 1,
      memory: true,
      again: false,
    });
  });

  it("what the bot can't repeat exactly, and what has a secret in it, stays on and is named", async () => {
    const secret = { ...look().schedules[0]!, key: "k2", title: "Log in", stays: "secret" as const };
    const s = stand({
      look: look({ schedules: [...look().schedules, secret] }),
      bot: (body) =>
        "prepare" in body
          ? { schedules: [{ key: KEY, state: "refused", reason: "time" }] }
          : undefined,
    });
    const result = await carryOver({ ...s, botId: "uno" });
    expect(s.did).not.toContain("off");
    expect(result).toMatchObject({
      moved: [],
      again: false,
      stayed: [
        { title: "Morning summary", why: "time" },
        { title: "Log in", why: "secret" },
      ],
    });
  });

  it("too close to its time, or a run waits: nothing is switched, it is tried again", async () => {
    for (const state of ["soon", "busy"]) {
      const s = stand({ steps: { off: { state } } });
      expect(await carryOver({ ...s, botId: "uno" })).toMatchObject({ moved: [], again: true });
      expect(s.did).not.toContain("bot begin");
    }
  });

  it("the bot knows nothing of it when it is to begin: the old one works again", async () => {
    const s = stand({
      bot: (body) =>
        "begin" in body ? { state: "unknown" } : "give_back" in body ? { state: "gone" } : undefined,
      steps: { take_back: { state: "returning", bot_id: "uno", from: FROM } },
    });
    expect(await carryOver({ ...s, botId: "uno" })).toMatchObject({ moved: [], again: true });
    expect(s.did.slice(-3)).toEqual(["take_back", "bot give_back", `on ${FROM}`]);
  });

  it("an older Uno Work or an older bots’ service changes nothing", async () => {
    const old = stand({ look: null });
    expect(await carryOver({ ...old, botId: "uno" })).toMatchObject({ again: false, memory: false });
    expect(old.did).toEqual([]);
    for (const has_memory of [true, false]) {
      const s = stand({ look: look({ has_memory }), bot: () => null });
      expect(await carryOver({ ...s, botId: "uno" })).toMatchObject({ moved: [], again: true });
      expect(s.did).not.toContain("off");
    }
  });

  it("the memory it has already isn't sent, nor are its secrets counted again", async () => {
    const s = stand({ look: look({ memory_in: "uno", schedules: [] }) });
    expect(await carryOver({ ...s, botId: "uno" })).toMatchObject({ hidden: 0, again: false });
    expect(s.did).toEqual([]);
  });

  it("nobody knows its schedules while the console is silent: tried again", async () => {
    const s = stand({ look: look({ known: false, schedules: [] }) });
    expect((await carryOver({ ...s, botId: "uno" })).again).toBe(true);
  });

  it("another bot has it: only one that is gone gives it up", async () => {
    const steps = { off: { state: "elsewhere", bot_id: "old" } };
    const there = stand({ steps, has: ["uno", "old"] });
    await carryOver({ ...there, botId: "uno" });
    expect(there.did.filter((one) => one === "off")).toHaveLength(1);
    const gone = stand({ steps });
    await carryOver({ ...gone, botId: "uno" });
    expect(gone.did.filter((one) => one === "off")).toHaveLength(2);
  });
});

describe("the way back", () => {
  it("the bot stops first, then the old one goes on from the moment it gives back", async () => {
    const s = stand({ entries: [entry("moved")] });
    expect(await bringBack(s)).toEqual({ again: false });
    expect(s.did).toEqual(["take_back", "bot give_back", `on ${FROM}`]);
  });

  it("deleted or on hold at the bot, it stays off", async () => {
    for (const state of ["gone", "paused"]) {
      const s = stand({ entries: [entry("moved")], bot: () => ({ state }) });
      expect(await bringBack(s)).toEqual({ again: false });
      expect(s.did.at(-1)).toBe("leave");
    }
  });

  it("no answer about the bot isn't “the bot is gone”", async () => {
    const s = stand({ entries: [entry("moved")] });
    const bots = { ...s.bots, has: () => Promise.reject(new Error("no answer")) };
    expect(await bringBack({ computer: s.computer, bots })).toEqual({ again: true });
    expect(s.did).toEqual(["take_back"]);
  });

  it("a step cut off elsewhere is ended the way it was going", async () => {
    const s = stand({ entries: [entry("off"), entry("moved", "k2"), entry("returning", "k3")] });
    expect(await finishHalfWay(s)).toEqual({ again: false });
    expect(s.did).toEqual(["off", "bot begin", "settle", "take_back", "bot give_back", `on ${FROM}`]);
  });
});

describe("the words", () => {
  it("say what moves and what goes on as before", () => {
    const plan = carryPlan([look(), null, look({ present: false })], null)!;
    expect(plan).toEqual({ moves: 1, stays: 2, memory: true });
    expect(carryLine(plan)).toBe(
      "Your assistant’s memory and 1 schedule move too. 2 more automations keep working as before.",
    );
    expect(carryLine({ moves: 3, stays: 1, memory: false })).toBe(
      "Your assistant’s 3 schedules move too. 1 more automation keeps working as before.",
    );
    expect(carryLine({ moves: 0, stays: 0, memory: true })).toBe("Your assistant’s memory moves too.");
    expect(carryPlan([look({ memory_in: "uno", schedules: [] })], "uno")).toBeNull();
    expect(carryPlan([look({ memory_in: "uno", schedules: [] })], "ana")?.memory).toBe(true);
  });

  it("afterwards name what stayed, what comes late, and only the number of secrets", () => {
    expect(
      carryTold({
        moved: [{ title: "A", late: true }],
        stayed: [{ title: "B", why: "secret" }],
        hidden: 2,
      }),
    ).toEqual({
      title: "1 schedule moved to your main bot",
      description:
        "“B” still runs in Uno 1.x: it has a password or key in it. “A” runs a little later this time. 2 passwords or keys left out of the memory.",
    });
    expect(carryTold({ moved: [], stayed: [], hidden: 0 })).toBeNull();
    expect(carryTold({ moved: [{ title: "A", late: false }], stayed: [], hidden: 0 }, "Uno")?.title).toBe(
      "1 schedule moved to Uno",
    );
  });
});
