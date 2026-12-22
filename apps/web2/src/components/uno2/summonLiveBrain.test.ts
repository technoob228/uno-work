import { describe, expect, it } from "vitest";

import {
  askWithLiveFallback,
  cancelRunningBotTasks,
  isSummonLiveBrainOn,
  LIVE_BRAIN_STORAGE_KEY,
  refersToScreen,
} from "./summonLiveBrain";

const storage = (value: string | null) => ({
  getItem: (key: string) => (key === LIVE_BRAIN_STORAGE_KEY ? value : null),
});

describe("live brain switch", () => {
  it("is off by default and turns on without a rebuild", () => {
    expect(isSummonLiveBrainOn(storage(null))).toBe(false);
    expect(isSummonLiveBrainOn(storage("0"))).toBe(false);
    expect(isSummonLiveBrainOn(storage("1"))).toBe(true);
    expect(isSummonLiveBrainOn(null)).toBe(false);
    expect(
      isSummonLiveBrainOn({
        getItem: () => {
          throw new Error("blocked");
        },
      }),
    ).toBe(false);
  });
});

describe("screen snapshot only when the phrase names the screen", () => {
  it.each([
    "Переведи текст на экране",
    "Посмотри на мой экран",
    "Что в этом окне?",
    "Look at my screen",
    "What's in this window?",
  ])("«%s» — snapshot", (phrase) => expect(refersToScreen(phrase)).toBe(true));

  it.each([
    "Открой браузер и зайди на мою почту",
    "Скажи Куперу проверить deploy",
    "Open my work email",
    "Сколько у нас платящих клиентов?",
    "Сделай это быстрее",
    "Вот тут поправь и отправь",
    "See if this works here",
    "Open a new window",
  ])("«%s» — no snapshot", (phrase) => expect(refersToScreen(phrase)).toBe(false));
});

describe("stop from the pill", () => {
  it("cancels the bot's running and queued tasks, leaves the rest", async () => {
    const steered: string[] = [];
    const n = await cancelRunningBotTasks(
      {
        listTasks: async () => [
          { id: "t1", status: "running" },
          { id: "t2", status: "queued" },
          { id: "t3", status: "waiting_user" },
          { id: "t4", status: "done" },
        ],
        steerTask: async (_bot, id, input) => {
          if (input.cancel) steered.push(id);
        },
      },
      "cooper",
    );
    expect(n).toBe(2);
    expect(steered).toEqual(["t1", "t2"]);
  });
});

describe("the live brain fails", () => {
  it("the same words go the old way, silently", async () => {
    const modes: boolean[] = [];
    const out = await askWithLiveFallback(
      true,
      async (live) => {
        modes.push(live);
        if (live) throw new Error("404 model not found");
        return "routed";
      },
      () => false,
    );
    expect(out).toEqual({ result: "routed", live: false });
    expect(modes).toEqual([true, false]);
  });

  it("off: one old-way call; a hearing failure is passed on", async () => {
    const modes: boolean[] = [];
    await askWithLiveFallback(
      false,
      async (live) => modes.push(live),
      () => false,
    );
    expect(modes).toEqual([false]);
    await expect(
      askWithLiveFallback(
        true,
        async () => {
          throw new Error("stt");
        },
        () => true,
      ),
    ).rejects.toThrow("stt");
  });
});
