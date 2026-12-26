import { describe, expect, it } from "vitest";

import type { PickupJob } from "./pickupJob";
import type { LiveChat, PickupBot, PickupPlan } from "./pickupPlan";
import { projectKey } from "./pickupProposal";
import {
  asListed,
  asPressed,
  botLine,
  cloudLine,
  stayLine,
  countOf,
  learnsLine,
  pickedChats,
  pickupScreen,
  pressLabel,
  restLines,
  shownBots,
  startedLines,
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
  createdAt: "2026-12-24T09:00:00Z",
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

describe("what a chat has started", () => {
  const started = (id: string, over = {}) => ({
    threadId: id,
    environmentId: "e",
    computerName: "Cloud",
    title: id,
    reason: "working" as const,
    ...over,
  });
  it("who needs the person first, where it runs when that is elsewhere, and no long lists", () => {
    expect(startedLines(chat("a"))).toEqual({ shown: [], more: null });
    const few = startedLines({
      ...chat("a"),
      started: [
        started("b"),
        started("c", { environmentId: "mac", computerName: "Laptop", reason: "allow" }),
      ],
    });
    expect(few.shown.map((one) => [one.title, one.where])).toEqual([
      ["c", "Laptop"],
      ["b", null],
    ]);
    const many = (count: number) =>
      startedLines({ ...chat("a"), started: Array.from({ length: count }, (_, at) => started(`${at}`)) });
    expect([many(5).shown.length, many(5).more]).toEqual([5, null]);
    expect([many(6).shown.length, many(6).more]).toEqual([4, "and 2 more"]);
  });
});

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

describe("a press finished later", () => {
  const AT = Date.parse("2026-12-24T12:00:00Z");
  const project = (slug: string, computerId = "cloud") => ({
    slug,
    title: slug,
    computerId,
    path: `/work/${slug}`,
    canSync: true,
  });
  const job = (over: Partial<PickupJob> = {}): PickupJob => ({
    id: "press-1",
    at: AT,
    account: "42",
    lang: "en",
    handed: false,
    later: [],
    projects: [project("shop")],
    keptChats: ["kept"],
    keptProjects: [],
    ...over,
  });
  const newer = { ...chat("newer"), createdAt: "2026-12-24T12:05:00Z" };
  const studio = { ...chat("studio"), environmentId: "studio" };
  const now: PickupPlan = {
    ...plan(
      bot({ key: "shop", chats: [chat("a"), chat("kept"), newer, studio] }),
      bot({ key: "blog", name: "Blog", chats: [newer] }),
      uno({ botId: "u" }),
    ),
    projects: [project("shop"), project("blog"), project("reports", "row-2")],
  };
  const keys = (one: PickupPlan) => one.bots.map((each) => each.chats.map((c) => c.key));

  it("closed half way: what the screen showed, not what came up since", () => {
    const pressed = asPressed(now, job(), []);
    expect(keys(pressed)).toEqual([["a", "studio"], [], []]);
    expect(pressed.projects.map((one) => one.slug)).toEqual(["shop"]);
  });

  it("a computer that is back brings its chats; its projects nobody has seen in the list stay there", () => {
    const pressed = asPressed(now, job({ handed: true }), [{ environmentId: "studio" }]);
    // No bot is made for a project that came up after the press.
    expect(pressed.bots.map((one) => one.key)).toEqual(["shop", "main"]);
    expect(keys(pressed)).toEqual([["studio"], []]);
    expect(pressed.projects.map((one) => one.slug)).toEqual(["shop"]);
    // Nothing was agreed to go: nothing goes.
    const none = asPressed(now, job({ handed: true, projects: undefined }), [
      { environmentId: "studio" },
    ]);
    expect(none.projects).toEqual([]);
    // One they said no to comes along, for its computer to hear the no.
    const no = asPressed(now, job({ handed: true, keptProjects: [projectKey(project("reports", "row-2"))] }), [
      { environmentId: "studio" },
    ]);
    expect(no.projects.map((one) => one.slug)).toEqual(["shop", "reports"]);
  });

  it("read anew after the press: a project that wasn't in the list stays", () => {
    const listed = asListed(now, new Set([projectKey(project("shop"))]));
    expect(listed.projects.map((one) => one.slug)).toEqual(["shop"]);
    expect(listed.bots).toBe(now.bots);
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
    expect(cloudLine(0, 0)).toBeNull();
    expect(cloudLine(1, 0)).toBe("One project goes to your private Uno cloud.");
    expect(cloudLine(3, 2)).toMatch(/^3 projects go to your private Uno cloud\. Bots can use the keys/);
    expect(cloudLine(3, 2)).toContain("without asking");
  });

  it("what is true of a project taken out: one that went before keeps its copy in the cloud", () => {
    const shop = { title: "Shop", on: false, inCloud: true };
    const blog = { title: "Blog", on: false };
    const course = { title: "Course", on: true };
    expect(stayLine([])).toBeNull();
    expect(stayLine([course, blog])).toBeNull();
    expect(stayLine([blog])).toBe("Your projects stay on their computers.");
    expect(stayLine([shop, course])).toBe(
      "Shop: the earlier copy stays in the cloud, new changes don’t go.",
    );
    expect(stayLine([shop, { ...shop, title: "Site" }])).toBe(
      "Shop and Site: the earlier copies stay in the cloud, new changes don’t go.",
    );
    expect(stayLine([shop, blog])).toBe(
      "Shop: the earlier copy stays in the cloud, new changes don’t go. Other projects stay on their computers.",
    );
  });

  it("what new bots learn from is said, and only when there are new ones", () => {
    expect(learnsLine(plan(uno()))).toMatch(/rules, skills, memory and some of your messages/);
    expect(learnsLine(plan(bot({ botId: "s", chats: [chat("a")] }), uno({ botId: "u" })))).toBeNull();
  });

  it("what is left out is said, once each", () => {
    expect(restLines({ later: [], outdated: [], plansWaiting: 0 })).toEqual([]);
    expect(restLines({ later: ["Studio"], outdated: ["Office"], plansWaiting: 1 })).toEqual([
      "Studio isn’t answering. Its chats join when it’s back, its projects are asked about separately.",
      "Office needs an Uno Work update first. Its chats stay with you.",
      "One chat waits for you to approve its plan. It stays with you.",
    ]);
    expect(
      restLines({ later: ["A", "B", "C", "D", "E"], outdated: [], plansWaiting: 2 }),
    ).toEqual([
      "A, B and 3 more aren’t answering. Their chats join when they’re back, their projects are asked about separately.",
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
