import { describe, expect, it } from "vitest";

import { parseFilesRouteSearch } from "../files/filesRouteSearch";
import {
  breadcrumbsFor,
  buildPlaces,
  columnChain,
  columnsKey,
  foldersBetween,
  gridKey,
  isRecentsNoiseFile,
  locationFromSearch,
  locationOfColumn,
  placeKeyOf,
  prefixesOf,
  searchFromLocation,
  sortItems,
  type ColumnsSnapshot,
  type FinderLocation,
} from "./finderModel";
import { normalizeMarkdownForDisplay } from "../files/openers/textOpeners";

const PROJECT = { environmentId: "env-work", root: "/home/uno/projects/fishcode" };

describe("where Files opens", () => {
  it("opens on Projects with nothing in the URL and no last place", () => {
    expect(locationFromSearch({})).toEqual({ place: "projects" });
  });

  it("opens where the person was last time", () => {
    const last: FinderLocation = { place: "drive", prefix: "Invoices/" };
    expect(locationFromSearch({}, last)).toEqual(last);
  });

  it("keeps old links: a path or a file opens that computer folder", () => {
    expect(locationFromSearch({ file: "/home/uno/Documents/a.docx" })).toEqual({
      place: "computer",
      path: "/home/uno/Documents",
    });
    expect(locationFromSearch({ computer: "env-mac", path: "/Users/m" })).toEqual({
      place: "computer",
      environmentId: "env-mac",
      path: "/Users/m",
    });
    expect(locationFromSearch({ cloud: "1", prefix: "x/" })).toEqual({
      place: "drive",
      prefix: "x/",
    });
  });

  it("round-trips every place through the URL parser", () => {
    const locations: FinderLocation[] = [
      { place: "projects" },
      { place: "projects", projectKey: "k1", environmentId: "env-work", path: "/home/uno/p/src" },
      { place: "drive", prefix: "a/b/" },
      { place: "docs", botId: "cooper" },
      { place: "recents" },
      { place: "shared" },
      { place: "computer", environmentId: "env-mac", path: "/Users/m/Documents" },
    ];
    for (const location of locations) {
      const search = parseFilesRouteSearch(searchFromLocation(location) as Record<string, unknown>);
      expect(locationFromSearch(search)).toEqual(
        location.place === "drive" ? { place: "drive", prefix: location.prefix } : location,
      );
    }
  });

  it("drops a place the parser doesn't know", () => {
    expect(parseFilesRouteSearch({ place: "trash" })).toEqual({});
  });
});

describe("places", () => {
  const input = {
    computers: [
      { environmentId: "env-work", label: "uno-work", online: true, cloud: true },
      { environmentId: "env-mac", label: "MacBook Pro", online: false, cloud: false },
    ],
    hasDocs: true,
    hasShared: false,
  };

  it("Projects first, account places, then computers by name; projects only inside Projects", () => {
    const places = buildPlaces(input);
    expect(places.map((place) => place.label)).toEqual([
      "Projects",
      "Uno Drive",
      "Bot docs",
      "Recents",
      "uno-work",
      "MacBook Pro",
    ]);
    expect(places.find((place) => place.label === "MacBook Pro")?.unavailable).toBe(true);
    expect(places.filter((place) => place.section === "computers")).toHaveLength(2);
  });

  it("Shared shows only when something is shared", () => {
    const places = buildPlaces({ ...input, hasShared: true });
    expect(places.map((place) => place.key)).toContain("shared");
  });

  it("highlights the right row", () => {
    expect(placeKeyOf({ place: "projects", projectKey: "k1" })).toBe("projects");
    expect(placeKeyOf({ place: "computer", environmentId: "env-mac" })).toBe("computer:env-mac");
    expect(placeKeyOf({ place: "drive", prefix: "a/" })).toBe("drive");
  });
});

describe("the path and the columns", () => {
  it("walks folders from a root", () => {
    expect(foldersBetween("/a", "/a/b/c")).toEqual(["/a", "/a/b", "/a/b/c"]);
    expect(foldersBetween("/a", "/elsewhere")).toEqual(["/a"]);
    expect(prefixesOf("x/y/")).toEqual(["", "x/", "x/y/"]);
  });

  it("a project: Projects › project › folders, never the computer's path", () => {
    const location: FinderLocation = {
      place: "projects",
      projectKey: "k1",
      path: "/home/uno/projects/fishcode/back/cmd",
    };
    const chain = columnChain(location, { project: PROJECT });
    expect(chain.folders).toHaveLength(4);
    expect(chain.links).toEqual([
      "k1",
      "/home/uno/projects/fishcode/back",
      "/home/uno/projects/fishcode/back/cmd",
    ]);
    const crumbs = breadcrumbsFor(location, { project: PROJECT }, { projectName: "fishcode" });
    expect(crumbs.map((crumb) => crumb.label)).toEqual(["Projects", "fishcode", "back", "cmd"]);
    expect(crumbs[1]!.location).toEqual({ place: "projects", projectKey: "k1" });
    expect(crumbs[0]!.location).toEqual({ place: "projects" });
  });

  it("a computer: its name, then folders under its home", () => {
    const location: FinderLocation = {
      place: "computer",
      environmentId: "env-work",
      path: "/home/uno/Documents/Reports",
    };
    const context = { homePath: "/home/uno" };
    const crumbs = breadcrumbsFor(location, context, { computerName: "uno-work" });
    expect(crumbs.map((crumb) => crumb.label)).toEqual(["uno-work", "Documents", "Reports"]);
    expect(crumbs[0]!.location).toEqual({ place: "computer", environmentId: "env-work" });
    expect(columnChain(location, context).folders[0]).toEqual({
      kind: "fs",
      environmentId: "env-work",
      path: null,
    });
  });

  it("Uno Drive: its name, then folders", () => {
    const crumbs = breadcrumbsFor({ place: "drive", prefix: "Invoices/2026/" }, {}, {});
    expect(crumbs.map((crumb) => crumb.label)).toEqual(["Uno Drive", "Invoices", "2026"]);
  });

  it("a column's own location, for a click in an earlier column", () => {
    const location: FinderLocation = {
      place: "projects",
      projectKey: "k1",
      path: "/home/uno/projects/fishcode/back",
    };
    expect(locationOfColumn(location, { project: PROJECT }, 1)).toEqual({
      place: "projects",
      projectKey: "k1",
    });
    expect(locationOfColumn(location, { project: PROJECT }, 0)).toEqual({ place: "projects" });
  });
});

describe("keys in Columns", () => {
  // Projects | fishcode (back, README.md) | back (cmd, go.mod)
  const snap = (selected: string | null): ColumnsSnapshot => ({
    columns: [
      { ids: ["k0", "k1", "k2"], folders: new Set(["k0", "k1", "k2"]) },
      { ids: ["/p/back", "/p/README.md"], folders: new Set(["/p/back"]) },
      { ids: ["/p/back/cmd", "/p/back/go.mod"], folders: new Set(["/p/back/cmd"]) },
    ],
    links: ["k1", "/p/back"],
    selected,
  });

  it("→ goes into the open folder's first item", () => {
    expect(columnsKey("ArrowRight", snap(null))).toEqual({
      type: "enter",
      column: 2,
      id: "/p/back/cmd",
    });
  });

  it("↓ moves to the next sibling of the open folder; a file gets picked there", () => {
    expect(columnsKey("ArrowDown", snap(null))).toEqual({
      type: "selectIn",
      column: 1,
      id: "/p/README.md",
    });
    expect(columnsKey("ArrowUp", snap(null))).toEqual({ type: "none" });
  });

  it("↓ with a file picked walks the last column", () => {
    expect(columnsKey("ArrowUp", snap("/p/back/go.mod"))).toEqual({
      type: "enter",
      column: 2,
      id: "/p/back/cmd",
    });
  });

  it("← lets go of the file, then goes up a folder", () => {
    expect(columnsKey("ArrowLeft", snap("/p/back/go.mod"))).toEqual({ type: "select", id: null });
    expect(columnsKey("ArrowLeft", snap(null))).toEqual({ type: "up", reselect: false });
  });

  it("Enter opens the picked file; Space looks at it", () => {
    expect(columnsKey("Enter", snap("/p/back/go.mod"))).toEqual({
      type: "open",
      id: "/p/back/go.mod",
    });
    expect(columnsKey(" ", snap("/p/back/go.mod"))).toEqual({
      type: "quickLook",
      id: "/p/back/go.mod",
    });
    expect(columnsKey(" ", snap(null))).toEqual({ type: "quickLook", id: "/p/back" });
  });

  it("at the top with nothing picked, ↓ takes the first item", () => {
    const top: ColumnsSnapshot = {
      columns: [{ ids: ["k0", "k1"], folders: new Set(["k0", "k1"]) }],
      links: [],
      selected: null,
    };
    expect(columnsKey("ArrowDown", top)).toEqual({ type: "enter", column: 0, id: "k0" });
    expect(columnsKey("ArrowLeft", top)).toEqual({ type: "none" });
  });
});

describe("keys in Icons and List", () => {
  const ids = ["a", "b", "c", "d", "e"];
  it("arrows move by one in the list and by a row in Icons", () => {
    expect(gridKey("ArrowDown", { ids, selected: "a", perRow: 1, canGoUp: true })).toEqual({
      type: "select",
      id: "b",
    });
    expect(gridKey("ArrowDown", { ids, selected: "a", perRow: 3, canGoUp: true })).toEqual({
      type: "select",
      id: "d",
    });
    expect(gridKey("ArrowRight", { ids, selected: "a", perRow: 1, canGoUp: true })).toEqual({
      type: "none",
    });
    expect(gridKey("ArrowRight", { ids, selected: "a", perRow: 3, canGoUp: true })).toEqual({
      type: "select",
      id: "b",
    });
  });

  it("nothing picked: ↓ takes the first", () => {
    expect(gridKey("ArrowDown", { ids, selected: null, perRow: 1, canGoUp: false })).toEqual({
      type: "select",
      id: "a",
    });
  });

  it("Enter and ⌘↓ open, ⌘↑ and Backspace go up", () => {
    const snap = { ids, selected: "c", perRow: 1, canGoUp: true };
    expect(gridKey("Enter", snap)).toEqual({ type: "open", id: "c" });
    expect(gridKey("ArrowDown", snap, { meta: true })).toEqual({ type: "open", id: "c" });
    expect(gridKey("ArrowUp", snap, { meta: true })).toEqual({ type: "up", reselect: true });
    expect(gridKey("Backspace", { ...snap, canGoUp: false })).toEqual({ type: "none" });
  });
});

describe("lists", () => {
  it("folders first, names in natural order", () => {
    const items = [
      { name: "file10.txt", isFolder: false, size: 1, modifiedAt: null },
      { name: "file2.txt", isFolder: false, size: 5, modifiedAt: null },
      { name: "zeta", isFolder: true, size: null, modifiedAt: null },
    ];
    expect(sortItems(items, "name", true).map((item) => item.name)).toEqual([
      "zeta",
      "file2.txt",
      "file10.txt",
    ]);
    expect(sortItems(items, "size", false).map((item) => item.name)).toEqual([
      "zeta",
      "file2.txt",
      "file10.txt",
    ]);
  });
});

describe("Recents noise filter and Markdown display normalization", () => {
  it("filters out agent internals, QA captures, state JSONs and dotfiles from Recents", () => {
    expect(isRecentsNoiseFile("CLAUDE.local.md", "/home/uno/projects/app/CLAUDE.local.md")).toBe(
      true,
    );
    expect(isRecentsNoiseFile("AGENTS.md", "/home/uno/projects/app/AGENTS.md")).toBe(true);
    expect(isRecentsNoiseFile("MEMORY.md", "/home/uno/.claude/MEMORY.md")).toBe(true);
    expect(isRecentsNoiseFile("395.json", "/home/uno/state/395.json")).toBe(true);
    expect(isRecentsNoiseFile("qa-pass-v8.mjs", "/home/uno/reports/qa-pass-v8.mjs")).toBe(true);
    expect(
      isRecentsNoiseFile("00a-open-settings-ai.txt", "/home/uno/reports/00a-open-settings-ai.txt"),
    ).toBe(true);
    expect(
      isRecentsNoiseFile(
        "20261215T192435Z-sessions.json",
        "/home/uno/reports/20261215T192435Z-sessions.json",
      ),
    ).toBe(true);
    expect(isRecentsNoiseFile("com.apple.WebKit.WebContent", "/tmp/x")).toBe(true);
    expect(isRecentsNoiseFile("notes.md", "/home/uno/.claude/projects/notes.md")).toBe(true);

    // Real user files stay visible.
    expect(isRecentsNoiseFile("REPORT.md", "/home/uno/projects/uno-team/REPORT.md")).toBe(false);
    expect(isRecentsNoiseFile("README.md", "/home/uno/projects/uno-team/README.md")).toBe(false);
    expect(isRecentsNoiseFile("Q4-plan.md", "/home/uno/Documents/Q4-plan.md")).toBe(false);
    expect(isRecentsNoiseFile("budget.xlsx", "/home/uno/Documents/budget.xlsx")).toBe(false);
  });

  it("keeps file and computer in Recents/Shared URLs when a file is previewed", () => {
    expect(searchFromLocation({ place: "recents" }, "/home/uno/REPORT.md", "env-work")).toEqual({
      place: "recents",
      computer: "env-work",
      file: "/home/uno/REPORT.md",
    });
    expect(searchFromLocation({ place: "recents" })).toEqual({ place: "recents" });
  });

  it("unwraps Google Docs double-escaped H1 markdown while leaving normal markdown untouched", () => {
    const broken = [
      "# \\# Боевые вводные к Sprint 1",
      "",
      "#",
      "",
      "# 1\\. \\*\\*Независимая валидация:\\*\\* Uno включен в бенчмарк.",
      "",
      "# 2\\. \\*\\*Собственный бенчмарк:\\*\\* Черновик в \\`01-product/draft.md\\`.",
    ].join("\n");
    const fixed = normalizeMarkdownForDisplay(broken);
    expect(fixed).toContain("# Боевые вводные к Sprint 1");
    expect(fixed).toContain("1. **Независимая валидация:** Uno включен в бенчмарк.");
    expect(fixed).toContain("`01-product/draft.md`");
    expect(fixed).not.toContain("\\#");
    expect(fixed).not.toContain("\\*\\*");

    const normal = "# Real Title\n\nNormal paragraph with **bold** and \\# escaped hash.\n";
    expect(normalizeMarkdownForDisplay(normal)).toBe(normal);
  });
});
