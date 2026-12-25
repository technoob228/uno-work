import { describe, expect, it } from "vitest";

import type { LiveChat, PickupPlan } from "./pickupPlan";
import { pickupLanguage } from "./pickupProposal";

const planOf = (...chats: readonly Pick<LiveChat, "title" | "goal">[]): PickupPlan => ({
  bots: [
    {
      key: "main",
      botId: null,
      isMain: true,
      name: "Uno",
      emoji: "",
      projects: [],
      chats: chats as readonly LiveChat[],
    },
  ],
  projects: [],
  plansWaiting: 0,
});

describe("what the bots talk in", () => {
  it("what most of the person's chats are in, by their own words and not only by titles", () => {
    expect(pickupLanguage(planOf({ title: "Fix the layout" }), "ru-RU")).toBe("en");
    expect(pickupLanguage(planOf({ title: "Fix the layout", goal: "Почини вёрстку" }), "en")).toBe("ru");
    expect(
      pickupLanguage(planOf({ title: "Скидка" }, { title: "Pull request 12" }, { title: "Фото" }), "en"),
    ).toBe("ru");
  });

  it("no chats, or as many in each: the language of their browser", () => {
    const half = planOf({ title: "Скидка" }, { title: "Pull request 12" });
    expect([pickupLanguage(half, "ru"), pickupLanguage(half, "en")]).toEqual(["ru", "en"]);
    expect(pickupLanguage(planOf(), "ru-RU")).toBe("ru");
    expect(pickupLanguage(planOf(), "de")).toBe("en");
  });
});
