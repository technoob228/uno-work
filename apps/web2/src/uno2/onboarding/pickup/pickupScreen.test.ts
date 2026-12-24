import { describe, expect, it } from "vitest";

import type { LiveChat, PickupBot, PickupPlan } from "./pickupPlan";
import {
  botLine,
  cloudLine,
  countOf,
  pickedChats,
  pickupScreen,
  pressLabel,
  restLines,
  shownBots,
  withoutKept,
} from "./pickupScreen";

const chat = (id: string, reason: LiveChat["reason"] = "working"): LiveChat => ({
  key: id,
  environmentId: "e",
  computerId: "e",
  computerName: "Cloud",
  threadId: id,
  title: `Chat ${id}`,
  project: "shop",
  projectTitle: "Shop",
  reason,
  lastActiveAt: "",
});
const bot = (over: Partial<PickupBot> = {}): PickupBot => ({
  key: "k",
  botId: null,
  isMain: false,
  name: "Shop",
  emoji: "",
  projects: [],
  chats: [],
  ...over,
});
const uno = (over: Partial<PickupBot> = {}) => bot({ key: "main", isMain: true, name: "Uno", ...over });
const plan = (...bots: PickupBot[]): PickupPlan => ({ bots, projects: [], plansWaiting: 0 });

describe("which screen it is", () => {
  it("chats first, then bots to make, then Uno alone, then nothing to do", () => {
    expect(pickupScreen(null)).toBe("reading");
    expect(pickupScreen(plan(bot({ chats: [chat("a")] }), uno()))).toBe("chats");
    expect(pickupScreen(plan(bot(), uno({ botId: "u" })))).toBe("bots");
    expect(pickupScreen(plan(uno()))).toBe("meet");
    expect(pickupScreen(plan(bot({ botId: "s" }), uno({ botId: "u" })))).toBe("nothing");
  });

  it("shows only bots the press changes", () => {
    const shown = shownBots(
      plan(bot({ botId: "s", name: "Idle" }), bot({ botId: "b", chats: [chat("a")] }), uno()),
    );
    expect(shown.map((one) => one.name)).toEqual(["Shop", "Uno"]);
  });
});

describe("what it says", () => {
  const shop = bot({ chats: [chat("a", "allow"), chat("b", "asks"), chat("c"), chat("d", "stopped")] });

  it("how many chats a bot gets and how many of them wait for the person", () => {
    expect(countOf(shop, new Set())).toEqual({ chats: "4 chats", needYou: "2 need you" });
    expect(countOf(shop, new Set(["a", "c", "d"]))).toEqual({
      chats: "1 chat",
      needYou: "1 needs you",
    });
    expect(countOf(shop, new Set(["a", "b"]))).toEqual({ chats: "2 chats", needYou: null });
    expect(countOf(uno(), new Set())).toEqual({ chats: "", needYou: null });
  });

  it("a chat the person keeps is not in the press", () => {
    const all = plan(shop, uno());
    expect(pickedChats(all, new Set(["b"]))).toHaveLength(3);
    expect(withoutKept(all, new Set(["b"])).bots[0]!.chats.map((one) => one.key)).toEqual([
      "a",
      "c",
      "d",
    ]);
  });

  it("under a bot: its chats by name, or what it is for and what it may use", () => {
    expect(botLine(shop, { alone: false, apps: [] })).toBe("Chat a, Chat b, Chat c, Chat d");
    expect(botLine(uno(), { alone: false, apps: ["Gmail", "GitHub"] })).toBe(
      "Takes any other task and sends a short summary at 9:00 every morning. Can use Gmail and GitHub.",
    );
    expect(botLine(uno(), { alone: true, apps: [] })).toBe(
      "Takes any task and sends a short summary at 9:00 every morning.",
    );
  });

  it("the keys are named whenever a project leaves the computer", () => {
    expect(cloudLine(0)).toBeNull();
    expect(cloudLine(1)).toContain("the keys from its .env files");
    expect(cloudLine(3)).toMatch(/^3 projects go to your private Uno cloud with the keys/);
    expect(cloudLine(3)).toContain("without asking");
  });

  it("what is left out is said, once each", () => {
    expect(restLines({ later: [], outdated: [], plansWaiting: 0 })).toEqual([]);
    expect(restLines({ later: ["Studio"], outdated: ["Office"], plansWaiting: 1 })).toEqual([
      "Studio isn’t answering. Its chats join when it’s back.",
      "Office needs an Uno Work update first. Its chats stay with you.",
      "One chat waits for you to approve its plan. It stays with you.",
    ]);
    expect(
      restLines({ later: ["A", "B", "C", "D", "E"], outdated: [], plansWaiting: 2 }),
    ).toEqual([
      "A, B and 3 more aren’t answering. Their chats join when they’re back.",
      "2 chats wait for you to approve their plans. They stay with you.",
    ]);
  });

  it("the button names what it does", () => {
    expect(pressLabel("chats", 6, false)).toBe("Hand over 6 chats");
    expect(pressLabel("chats", 1, false)).toBe("Hand over 1 chat");
    expect(pressLabel("chats", 0, false)).toBe("Start");
    expect(pressLabel("chats", 6, true)).toBe("Handing over…");
    expect(pressLabel("meet", 0, false)).toBe("Start");
    expect(pressLabel("nothing", 0, false)).toBe("Open Uno");
  });
});
