import { describe, expect, it } from "vitest";

import type { CloudHand, CloudProject } from "../../uno2/projectStoreClient";
import {
  cloudApiPath,
  cloudChildPath,
  joinCloudProjects,
  chooseProjectSource,
  cloudProjectForPath,
  projectKeyMap,
  screenAuthorName,
  slugName,
  unsentEditsLine,
} from "./cloudProjects";
import { breadcrumbsFor, columnChain, locationOfFolder } from "./finderModel";

const cloud = (name: string, extra: Partial<CloudProject> = {}): CloudProject => ({
  ref: name,
  name,
  title: name,
  mode: "snapshot",
  head: { version: `v-${name}`, seq: 1, at: null, by: null, message: "", branch: "" },
  sizeBytes: 0,
  team: null,
  hands: [],
  problem: null,
  ...extra,
});

const local = (key: string, name: string, root: string) => ({
  key,
  name,
  updatedAt: null,
  members: [{ root, name }],
});

const hand = (extra: Partial<CloudHand>): CloudHand => ({
  computer: "box-1",
  name: "MacBook Air",
  online: false,
  seq: 1,
  version: "v",
  lastSyncAt: null,
  dirtySince: null,
  problem: null,
  ...extra,
});

describe("projects in the cloud and on computers", () => {
  it("names a folder the way Uno Git does", () => {
    expect(slugName("My Notes")).toBe("my-notes");
    expect(slugName("uno-project")).toBe("uno-project");
    expect(slugName("Отчёт")).toBeNull();
  });

  it("joins a local project with its cloud entry and adds the cloud-only ones", () => {
    const joined = joinCloudProjects(
      [local("k1", "Fishcode", "/Users/m/fishcode"), local("k2", "Scratch", "/Users/m/scratch")],
      [cloud("fishcode"), cloud("notes"), cloud("~7", { name: "scratch" })],
      (entry) => ({ key: `cloud:${entry.ref}`, name: entry.title, updatedAt: null, members: [] }),
    );
    expect(joined.map((project) => [project.key, project.cloud?.ref ?? null])).toEqual([
      ["k1", "fishcode"],
      // A shared project never takes a local folder by name.
      ["k2", null],
      ["cloud:notes", "notes"],
      ["cloud:~7", "~7"],
    ]);
  });

  it("without the cloud, the projects stay as they are", () => {
    const joined = joinCloudProjects([local("k1", "a", "/a")], null, () => {
      throw new Error("no cloud projects");
    });
    expect(joined).toEqual([{ ...local("k1", "a", "/a"), cloud: null }]);
  });

  it("reads from the cloud first, quietly from a computer when the cloud is behind it", () => {
    const base = { inCloud: true, desktop: false, localHere: false, computerOn: true, hands: [] };
    // Every computer off: the cloud.
    expect(chooseProjectSource({ ...base, computerOn: false })).toBe("cloud");
    // A computer on with an older Work (it doesn't report to the cloud): the computer.
    expect(chooseProjectSource(base)).toBe("computer");
    // A computer on that reports, nothing unsent: the cloud.
    expect(chooseProjectSource({ ...base, hands: [hand({ online: true })] })).toBe("cloud");
    // It has edits not yet in the cloud: the computer.
    expect(
      chooseProjectSource({
        ...base,
        hands: [hand({ online: true, dirtySince: "2026-12-18T10:00:00Z" })],
      }),
    ).toBe("computer");
    // Desktop with the copy here: here.
    expect(
      chooseProjectSource({
        ...base,
        desktop: true,
        localHere: true,
        hands: [hand({ online: true })],
      }),
    ).toBe("computer");
    // Not in the cloud: as before.
    expect(chooseProjectSource({ ...base, inCloud: false, computerOn: false })).toBe("computer");
  });

  it("says one quiet line about edits on a computer that is off, none for one that is on", () => {
    const now = new Date("2026-12-18T15:00:00");
    const since = new Date("2026-12-18T14:00:00").toISOString();
    expect(unsentEditsLine([hand({ dirtySince: since })], now)).toMatch(
      /^Edits on MacBook Air since \d{1,2}:00.* arrive when it's back on\.$/,
    );
    expect(unsentEditsLine([hand({ online: true, dirtySince: since })], now)).toBeNull();
    expect(unsentEditsLine([hand({})], now)).toBeNull();
  });

  it("names the screen that wrote a version", () => {
    expect(screenAuthorName("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)", false)).toBe(
      "Edited in the browser (iPhone)",
    );
    expect(screenAuthorName("Mozilla/5.0 (Macintosh)", false)).toBe("Edited in the browser");
    expect(screenAuthorName("", true)).toBe("Edited in Uno Work");
  });

  it("keeps cloud paths from the project's top", () => {
    expect(cloudChildPath("/", "docs")).toBe("/docs");
    expect(cloudChildPath("/docs", "a.md")).toBe("/docs/a.md");
    expect(cloudApiPath("/docs/a.md")).toBe("docs/a.md");
    expect(cloudApiPath("/")).toBe("");
  });
});

describe("a pin on a computer that is off", () => {
  const list = [cloud("uno-engine"), cloud("notes"), cloud("~4", { name: "team" })];

  it("finds the project of a pinned path and the path from its top", () => {
    expect(cloudProjectForPath("/home/unowork/projects/uno-engine/CLAUDE.md", list)).toEqual({
      ref: "uno-engine",
      path: "/CLAUDE.md",
    });
    expect(cloudProjectForPath("/Users/m/Notes/docs/a.md", list)).toEqual({
      ref: "notes",
      path: "/docs/a.md",
    });
    expect(cloudProjectForPath("/home/uno/projects/uno-engine", list, "folder")).toEqual({
      ref: "uno-engine",
      path: "/",
    });
  });

  it("no project, a shared one or the file's own name: nothing", () => {
    expect(cloudProjectForPath("/home/uno/other/a.md", list)).toBeNull();
    expect(cloudProjectForPath("/home/uno/team/a.md", list)).toBeNull();
    expect(cloudProjectForPath("/home/uno/notes", list)).toBeNull();
  });

  it("a link by the cloud key finds the project joined with a computer", () => {
    const byKey = projectKeyMap([
      { ...local("k1", "uno-engine", "/p/uno-engine"), cloud: cloud("uno-engine") },
    ]);
    expect(byKey.get("cloud:uno-engine")?.key).toBe("k1");
  });
});

describe("a cloud project in the columns", () => {
  const context = { project: { environmentId: "", root: "/", cloudRef: "notes" } };
  const location = { place: "projects" as const, projectKey: "k1", path: "/docs/specs" };

  it("lists the project's folders from the cloud, top to the open one", () => {
    const chain = columnChain(location, context);
    expect(chain.folders).toEqual([
      { kind: "projects" },
      { kind: "cloud", ref: "notes", path: "/" },
      { kind: "cloud", ref: "notes", path: "/docs" },
      { kind: "cloud", ref: "notes", path: "/docs/specs" },
    ]);
    expect(chain.links).toEqual(["k1", "/docs", "/docs/specs"]);
  });

  it("walks back up by the path above the files", () => {
    const crumbs = breadcrumbsFor(location, context, { projectName: "Notes" });
    expect(crumbs.map((crumb) => crumb.label)).toEqual(["Projects", "Notes", "docs", "specs"]);
    expect(crumbs[1]?.location).toEqual({ place: "projects", projectKey: "k1" });
    expect(
      locationOfFolder(location, { kind: "cloud", ref: "notes", path: "/docs" }, context),
    ).toEqual({ place: "projects", projectKey: "k1", path: "/docs" });
  });
});
