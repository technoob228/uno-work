import { describe, expect, it } from "vitest";

import {
  chatPassesFilters,
  chatProjectFilterAction,
  chatRowShowsComputer,
  effectiveLevels,
  headerPresetOf,
  groupSidebarChats,
  levelsForPreset,
  levelsLabel,
  livePicks,
  moveLevel,
  orderComputers,
  orderDProjectKeys,
  placeShown,
  projectMoveNeighbours,
  presetOf,
  projectRowComputers,
  resolveGroupLevels,
  sidebarDTitle,
  sortDComputers,
  toggleFilter,
  toggleLevel,
  dProjectDisplayName,
  HOME_FOLDER_GROUP_KEY,
} from "./sidebarDView.logic";
import { resolveStatusOrder } from "./sidebarD.logic";

describe("group levels", () => {
  it("is By status until chosen (T65), and the choice once made", () => {
    expect(resolveGroupLevels(null)).toEqual(["status"]);
    expect(resolveGroupLevels(["project"])).toEqual(["project"]);
    expect(resolveGroupLevels([])).toEqual([]);
  });
  it("drops Computer with one computer in view, and repeats", () => {
    expect(effectiveLevels(["computer", "project"], 1)).toEqual(["project"]);
    expect(effectiveLevels(["computer", "project", "computer"], 3)).toEqual([
      "computer",
      "project",
    ]);
  });
  it("toggles a level to the end, moves it, names the order", () => {
    expect(toggleLevel(["project"], "computer")).toEqual(["project", "computer"]);
    expect(toggleLevel(["project", "computer"], "project")).toEqual(["computer"]);
    expect(moveLevel(["project", "computer"], "computer", -1)).toEqual(["computer", "project"]);
    expect(moveLevel(["project", "computer"], "project", -1)).toEqual(["project", "computer"]);
    expect(levelsLabel(["computer", "project"])).toBe("Computer → Project");
    expect(levelsLabel([])).toBe("One list, newest first");
  });
  it("maps the Settings presets both ways, keeping Computer", () => {
    expect(presetOf([])).toBe("list");
    expect(presetOf(["computer", "project"])).toBe("projects");
    expect(presetOf(["status"])).toBe("inbox");
    expect(presetOf(["status", "project"])).toBeNull();
    expect(levelsForPreset("inbox", true)).toEqual(["computer", "status"]);
    expect(levelsForPreset("list", false)).toEqual([]);
  });
});

describe("filters", () => {
  const all = ["landing", "fishcode", "home-folder"];
  it("the first pick narrows to it; none or all again is all", () => {
    expect(toggleFilter(null, "landing", all)).toEqual(["landing"]);
    expect(toggleFilter(["landing"], "fishcode", all)).toEqual(["landing", "fishcode"]);
    expect(toggleFilter(["landing"], "landing", all)).toBeNull();
    expect(toggleFilter(["landing", "fishcode"], "home-folder", all)).toBeNull();
  });
  it("keeps a saved pick that is not in the list right now", () => {
    expect(toggleFilter(["away"], "landing", all)).toEqual(["landing", "away"]);
  });
  it("forgets picks that are gone", () => {
    expect(livePicks(["gone"], all)).toBeNull();
    expect(livePicks(["gone", "landing"], all)).toEqual(["landing"]);
  });
});

describe("title, presets, place", () => {
  it("the title says which chats are shown", () => {
    expect(sidebarDTitle({ projectNames: null, computerNames: null })).toBe("All chats");
    expect(sidebarDTitle({ projectNames: ["landing"], computerNames: null })).toBe(
      "Chats · landing",
    );
    expect(sidebarDTitle({ projectNames: ["a", "b"], computerNames: ["MacBook"] })).toBe(
      "Chats · 2 projects · MacBook",
    );
  });
  it("says My chats while the agents' chats are behind their button", () => {
    expect(sidebarDTitle({ projectNames: null, computerNames: null, onlyMine: true })).toBe(
      "My chats",
    );
    expect(sidebarDTitle({ projectNames: ["landing"], computerNames: null, onlyMine: true })).toBe(
      "My chats · landing",
    );
  });
  it("knows the four ready ways, anything else is custom", () => {
    expect(headerPresetOf([])).toBe("list");
    expect(headerPresetOf(["computer", "project"])).toBe("computer");
    expect(headerPresetOf(["project", "computer"])).toBeNull();
  });
  it("a row names its project unless grouped by project, its computer unless by computer", () => {
    expect(placeShown([], true)).toEqual({ project: true, computer: true });
    expect(placeShown(["status"], false)).toEqual({ project: true, computer: false });
    expect(placeShown(["computer", "project"], true)).toEqual({
      project: false,
      computer: false,
    });
  });
});

describe("computers", () => {
  it("a project row names computers only when it lives elsewhere", () => {
    expect(
      projectRowComputers({ computers: ["work"], thisComputer: "mac", multiComputer: false }),
    ).toEqual([]);
    expect(
      projectRowComputers({
        computers: ["mac", "product"],
        thisComputer: "mac",
        multiComputer: true,
      }),
    ).toEqual([]);
    expect(
      projectRowComputers({
        computers: ["product", "product"],
        thisComputer: "mac",
        multiComputer: true,
      }),
    ).toEqual(["product"]);
  });
  it("a chat row carries its computer when it is not said above", () => {
    const base = { thisComputer: "mac", multiComputer: true, underComputerHeader: false } as const;
    expect(chatRowShowsComputer({ ...base, chatComputer: "mac", projectComputers: null })).toBe(
      false,
    );
    expect(chatRowShowsComputer({ ...base, chatComputer: "work", projectComputers: null })).toBe(
      true,
    );
    expect(
      chatRowShowsComputer({ ...base, chatComputer: "work", projectComputers: ["work"] }),
    ).toBe(false);
    expect(
      chatRowShowsComputer({
        ...base,
        chatComputer: "product",
        projectComputers: ["mac", "product"],
      }),
    ).toBe(true);
    expect(
      chatRowShowsComputer({
        ...base,
        underComputerHeader: true,
        chatComputer: "work",
        projectComputers: null,
      }),
    ).toBe(false);
  });
  it("orders this computer first and the sleeping ones last", () => {
    const order = orderComputers(
      [
        { environmentId: null, key: "box", label: "spark-lab", status: "sleeping" },
        { environmentId: "work", key: "work", label: "uno-work", status: "online" },
        { environmentId: "mac", key: "mac", label: "MacBook", status: "online" },
      ],
      "mac",
    );
    expect(order.map((computer) => computer.label)).toEqual(["MacBook", "uno-work", "spark-lab"]);
  });
});

describe("groupSidebarChats", () => {
  const chats = [
    { id: 1, env: "mac", project: "landing", status: "working" },
    { id: 2, env: "product", project: "landing", status: "needs-you" },
    { id: 3, env: "mac", project: "fishcode", status: "idle" },
  ];
  const keyOf = {
    computer: (chat: (typeof chats)[number]) => chat.env,
    project: (chat: (typeof chats)[number]) => chat.project,
    status: (chat: (typeof chats)[number]) => chat.status,
  };
  it("no level is one list", () => {
    expect(groupSidebarChats({ chats, levels: [], keyOf })).toBeNull();
  });
  it("groups computer → project, seeding the ones without chats", () => {
    const tree = groupSidebarChats({
      chats,
      levels: ["computer", "project"],
      keyOf,
      orderOf: { computer: ["mac", "product", "spark"] },
      seedOf: { computer: () => ["spark"] },
    })!;
    expect(tree.map((node) => node.id)).toEqual(["mac", "product", "spark"]);
    expect(tree[0]!.children!.map((node) => node.id)).toEqual(["landing", "fishcode"]);
    expect(tree[0]!.children![0]!.path).toBe("computer:mac/project:landing");
    expect(tree[2]!.chats).toEqual([]);
  });
  it("orders statuses as given and seeds nothing under a status", () => {
    const tree = groupSidebarChats({
      chats,
      levels: ["status", "project"],
      keyOf,
      orderOf: { status: ["needs-you", "working", "idle"] },
      seedOf: { project: () => ["empty"] },
    })!;
    expect(tree.map((node) => node.id)).toEqual(["needs-you", "working", "idle"]);
    expect(tree[0]!.children!.map((node) => node.id)).toEqual(["landing"]);
  });
  it("orders statuses by the person's saved order, missing ones in their default place", () => {
    const tree = groupSidebarChats({
      chats,
      levels: ["status"],
      keyOf,
      orderOf: { status: resolveStatusOrder(["idle", "needs-you"]) },
    })!;
    expect(tree.map((node) => node.id)).toEqual(["idle", "needs-you", "working"]);
  });
});

describe("chatPassesFilters", () => {
  const chat = {
    projectPicks: ["landing"],
    computerPicks: null,
    projectKey: "api",
    computer: "mac",
    isOpen: false,
    inSpace: false,
  };

  it("lets through what the picks let through", () => {
    expect(chatPassesFilters(chat)).toBe(false);
    expect(chatPassesFilters({ ...chat, projectKey: "landing" })).toBe(true);
    expect(chatPassesFilters({ ...chat, projectPicks: null })).toBe(true);
    expect(chatPassesFilters({ ...chat, projectPicks: null, computerPicks: ["cloud"] })).toBe(
      false,
    );
  });

  it("keeps the open chat out of any filter", () => {
    expect(chatPassesFilters({ ...chat, isOpen: true })).toBe(true);
    expect(chatPassesFilters({ ...chat, computerPicks: ["cloud"], isOpen: true })).toBe(true);
  });

  it("in a space the open chat beats the project filter, not the computer", () => {
    const inSpace = { ...chat, computerPicks: ["mac"], isOpen: true, inSpace: true };
    expect(chatPassesFilters(inSpace)).toBe(true);
    expect(chatPassesFilters({ ...inSpace, computer: "cloud" })).toBe(false);
  });
});

describe("chatProjectFilterAction", () => {
  const all = ["landing", "api"];
  const landing = { key: "landing", name: "landing" };

  it("offers the chat's project while all are shown", () => {
    expect(chatProjectFilterAction({ picked: null, project: landing, all })).toEqual({
      label: "Filter by landing",
      picks: ["landing"],
    });
  });

  it("goes back to all while any filter is on, from any chat", () => {
    const back = { label: "Show all projects", picks: null };
    expect(chatProjectFilterAction({ picked: ["api"], project: landing, all })).toEqual(back);
    expect(chatProjectFilterAction({ picked: ["api"], project: null, all })).toEqual(back);
  });

  it("offers nothing with one project, or for a chat in none", () => {
    expect(
      chatProjectFilterAction({ picked: null, project: landing, all: ["landing"] }),
    ).toBeNull();
    expect(chatProjectFilterAction({ picked: null, project: null, all })).toBeNull();
    expect(
      chatProjectFilterAction({ picked: null, project: { key: "gone", name: "gone" }, all }),
    ).toBeNull();
  });
});

describe("chatRowShowsComputer: one computer in the list (25.11)", () => {
  const base = {
    chatComputer: "uno-work",
    thisComputer: "mac",
    multiComputer: true,
    underComputerHeader: false,
    projectComputers: null,
  } as const;
  it("hides the chip when every chat in the list is on the same computer", () => {
    expect(chatRowShowsComputer({ ...base, listComputerCount: 1 })).toBe(false);
  });
  it("shows it when the list spans several computers", () => {
    expect(chatRowShowsComputer({ ...base, listComputerCount: 2 })).toBe(true);
  });
  it("keeps the old rule when the count is unknown", () => {
    expect(chatRowShowsComputer(base)).toBe(true);
  });
});

describe("project and computer order (the old sidebar's settings)", () => {
  const projects = [
    { key: "fishcode", name: "fishcode", createdAt: "2026-01-01T00:00:00Z" },
    { key: "landing", name: "landing", createdAt: "2026-02-01T00:00:00Z" },
    { key: "home-folder", name: "Home folder" },
  ];
  const chats = [
    {
      projectKey: "fishcode",
      createdAt: "2026-03-01T00:00:00Z",
      updatedAt: "2026-03-05T00:00:00Z",
      latestUserMessageAt: "2026-03-05T00:00:00Z",
    },
    {
      projectKey: "landing",
      createdAt: "2026-03-03T00:00:00Z",
      updatedAt: "2026-03-04T00:00:00Z",
      latestUserMessageAt: "2026-03-04T00:00:00Z",
    },
    {
      projectKey: "home-folder",
      createdAt: "2026-03-02T00:00:00Z",
      updatedAt: "2026-03-06T00:00:00Z",
      latestUserMessageAt: "2026-03-06T00:00:00Z",
    },
  ];
  it("sorts projects by newest reply, newest chat, or keeps the person's order", () => {
    expect(orderDProjectKeys({ projects, chats, sortOrder: "updated_at" })).toEqual([
      "home-folder",
      "fishcode",
      "landing",
    ]);
    expect(orderDProjectKeys({ projects, chats, sortOrder: "created_at" })).toEqual([
      "landing",
      "home-folder",
      "fishcode",
    ]);
    expect(orderDProjectKeys({ projects, chats, sortOrder: "manual" })).toEqual([
      "fishcode",
      "landing",
      "home-folder",
    ]);
  });
  it("feeds the tree's project order", () => {
    const tree = groupSidebarChats({
      chats: [
        { id: 1, project: "landing" },
        { id: 2, project: "fishcode" },
      ],
      levels: ["project"],
      keyOf: { computer: () => "mac", project: (chat) => chat.project, status: () => "idle" },
      orderOf: { project: ["fishcode", "landing"] },
    });
    expect(tree?.map((node) => node.id)).toEqual(["fishcode", "landing"]);
  });
  it("moves a project past its neighbour row, never past the Home folder", () => {
    const rows = ["home-folder", "fishcode", "landing", "notes"];
    expect(projectMoveNeighbours(rows, "fishcode")).toEqual({ up: null, down: "landing" });
    expect(projectMoveNeighbours(rows, "landing")).toEqual({ up: "fishcode", down: "notes" });
    expect(projectMoveNeighbours(rows, "notes")).toEqual({ up: "landing", down: null });
    expect(projectMoveNeighbours(rows, "gone")).toEqual({ up: null, down: null });
  });
  const computers = [
    { environmentId: null, key: "box", label: "spark-lab", status: "sleeping" as const },
    { environmentId: "work", key: "work", label: "uno-work", status: "online" as const },
    { environmentId: "mac", key: "mac", label: "MacBook", status: "online" as const },
    { environmentId: "prod", key: "prod", label: "alpha", status: "online" as const },
  ];
  const activity: Record<string, string> = {
    work: "2026-03-05T00:00:00Z",
    prod: "2026-03-06T00:00:00Z",
    mac: "2026-03-01T00:00:00Z",
  };
  const sort = (sortOrder: "activity" | "name" | "manual") =>
    sortDComputers({
      computers,
      thisComputer: "mac",
      sortOrder,
      manualOrder: ["work", "box", "mac", "prod"],
      lastActivityAt: (key) => activity[key] ?? null,
    }).map((computer) => computer.key);
  it("sorts computers: recently active (this one first, asleep last), by name, or as added", () => {
    expect(sort("activity")).toEqual(["mac", "prod", "work", "box"]);
    expect(sort("name")).toEqual(["prod", "mac", "box", "work"]);
    expect(sort("manual")).toEqual(["work", "box", "mac", "prod"]);
  });
});

describe("dProjectDisplayName", () => {
  it("never shows a project's internal key as its name", () => {
    const key = "19a92dd5-1581-4c3e-9d2a-000000000000:f3e21f60-0000-4000-8000-000000000000";
    expect(dProjectDisplayName(key, undefined)).toBe("Other chats");
    expect(dProjectDisplayName(key, "  ")).toBe("Other chats");
    expect(dProjectDisplayName(key, "landing")).toBe("landing");
    expect(dProjectDisplayName(HOME_FOLDER_GROUP_KEY, undefined)).toBe("Home folder");
  });
});
