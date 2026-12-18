import { describe, expect, it } from "vitest";

import type { CloudHand, CloudProject } from "../../uno2/projectStoreClient";
import {
  cloudApiPath,
  cloudChildPath,
  joinCloudProjects,
  opensFromCloud,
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

  it("opens from the cloud in the web always, in the desktop app unless the copy is here", () => {
    expect(opensFromCloud({ inCloud: true, desktop: false, localHere: true })).toBe(true);
    expect(opensFromCloud({ inCloud: true, desktop: true, localHere: false })).toBe(true);
    expect(opensFromCloud({ inCloud: true, desktop: true, localHere: true })).toBe(false);
    expect(opensFromCloud({ inCloud: false, desktop: false, localHere: false })).toBe(false);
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
