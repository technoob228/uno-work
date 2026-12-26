import { describe, expect, it } from "vitest";

import type { PickupJob } from "./pickupJob";
import type { LiveChat, PickupBot, PickupPlan } from "./pickupPlan";
import { projectKey } from "./pickupProposal";
import {
  asListed,
  asideChats,
  asideLine,
  asPressed,
  chatRows,
  keptBeside,
  keptOf,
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
    expect(startedLines(chat("a"))).toBeNull();
    const few = startedLines({
      ...chat("a"),
      started: [
        started("b"),
        started("d", { reason: "done" }),
        started("c", { environmentId: "mac", computerName: "Laptop", reason: "allow" }),
      ],
    })!;
    expect([few.line, few.needYou]).toEqual(["3 more chats", "1 needs you"]);
    expect(few.all.map((one) => [one.title, one.where, one.words])).toEqual([
      ["c", "Laptop", "Needs your OK"],
      ["b", null, "Working"],
      ["d", null, "Done"],
    ]);
    expect(startedLines({ ...chat("a"), started: [started("b")] })).toMatchObject({
      line: "1 more chat",
      needYou: null,
    });
  });

  it("chats begun by one that lives on a computer nobody read are one line, named after it when known", () => {
    const from = (id: string, root: string) => ({
      ...chat(id),
      startedBy: { threadId: root, computerName: "Laptop" },
    });
    const shop = bot({ chats: [from("a", "r1"), chat("b"), from("c", "r1"), from("d", "r2")] });
    const rows = (titleOf?: (id: string) => string | null) =>
      chatRows(shop, titleOf).map((row) =>
        "chat" in row ? row.chat.key : [row.title, row.chats.map((one) => one.key)],
      );
    expect(rows()).toEqual([["Started on Laptop", ["a", "c"]], "b", "d"]);
    expect(rows((id) => (id === "r1" ? "Spring sale" : null))[0]).toEqual(["Spring sale", ["a", "c"]]);
  });
});

describe("chats that stopped at their first step", () => {
  const tried: LiveChat = { ...chat("t", "stopped"), barely: true as const, lastActiveAt: "2" };
  const older: LiveChat = { ...chat("o", "stopped"), barely: true as const, lastActiveAt: "1" };
  const now = plan(bot({ chats: [chat("a"), older] }), uno({ chats: [tried] }));

  it("stand apart, unticked, and don't count as something to hand over", () => {
    expect(asideChats(now).map((one) => one.key)).toEqual(["t", "o"]);
    expect([asideLine(1), asideLine(2)]).toEqual([
      "One chat stopped early and never went on",
      "2 chats stopped early and never went on",
    ]);
    expect(chatRows(now.bots[0]!).map((row) => row.key)).toEqual(["a"]);
    expect(pickedChats(now, keptOf(now, new Set(), new Set())).map((one) => one.key)).toEqual(["a"]);
    expect(pickupScreen(plan(uno({ botId: "u", chats: [tried] })))).toBe("nothing");
  });

  it("go when the person ticks them, and what they took out stays out", () => {
    const kept = keptOf(now, new Set(["a"]), new Set(["t"]));
    expect(pickedChats(now, kept).map((one) => one.key)).toEqual(["t"]);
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
    // A computer that was away then has come back meanwhile: nobody has seen its chats.
    expect(keys(asPressed(now, job(), [{ environmentId: "studio" }]))).toEqual([["a"], [], []]);
  });

  it("chats of a returned computer go alone, also when that is closed half way", () => {
    const office = { ...chat("office"), environmentId: "office", computerId: "office" };
    const read = { ...now, bots: [...now.bots, uno({ chats: [office] })] };
    const handed = job({ handed: true });
    const pressed = asPressed(read, handed, [{ environmentId: "studio" }]);
    const later = [{ id: "office", name: "Office" }];
    const kept = keptBeside(read, pressed, handed, later);
    // The one still to be asked about isn't answered for.
    expect(kept.toSorted()).toEqual(["a", "kept", "newer"]);
    const goesOn = asPressed(read, job({ keptChats: kept, later }), [{ environmentId: "office" }]);
    expect(pickedChats(goesOn, new Set()).map((one) => one.key)).toEqual(["studio"]);
  });

  it("of a computer that fell silent during the press only what was pressed", () => {
    const more = { ...studio, key: "unseen", threadId: "unseen" };
    const read = { ...now, bots: [bot({ key: "shop", chats: [studio, more] })] };
    const back = { environmentId: "studio", pressed: ["studio"] };
    expect(keys(asPressed(read, job({ handed: true }), [back]))).toEqual([["studio"]]);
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
      "Studio isn’t answering. Nothing of it is handed over: Uno shows you its chats and projects when it’s back.",
      "Office needs an Uno Work update first. Its chats stay with you.",
      "One chat waits for you to approve its plan. It stays with you.",
    ]);
    expect(
      restLines({ later: ["A", "B", "C", "D", "E"], outdated: [], plansWaiting: 2 }),
    ).toEqual([
      "A, B and 3 more aren’t answering. Nothing of them is handed over: Uno shows you their chats and projects when they’re back.",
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
