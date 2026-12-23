import { describe, expect, it } from "vitest";

import type { FileComputer } from "../../navigation/fileComputer.logic";
import type { CloudProject } from "../../uno2/projectStoreClient";
import { cloudFilePlaces, computerFilePlaces } from "./cloudFileMention.logic";

const project = (ref: string, name = ref): CloudProject => ({
  ref,
  name,
  title: name,
  mode: "snapshot",
  head: null,
  sizeBytes: 0,
  team: null,
  hands: [],
  problem: null,
});
const CLOUD = [project("aurora-shop"), project("notes"), project("~12", "shared-shop")];

const computer = (id: string, roots: string[], reachable = true): FileComputer => ({
  environmentId: id,
  label: id,
  status: "online",
  reachable,
  connecting: false,
  os: "linux",
  background: false,
  roots,
  boxId: null,
  savedConnection: true,
});

describe("the cloud file a bot names", () => {
  it("takes a path as one of the bot's projects", () => {
    expect(cloudFilePlaces("docs/delivery.md", CLOUD, ["aurora-shop"])).toEqual([
      { ref: "aurora-shop", path: "/docs/delivery.md" },
    ]);
    expect(cloudFilePlaces("./README.md", CLOUD, ["~12"])).toEqual([
      { ref: "~12", path: "/README.md" },
    ]);
  });

  it("takes the project from the path when it names one", () => {
    expect(cloudFilePlaces("notes/ideas.md", CLOUD, ["aurora-shop"])).toEqual([
      { ref: "aurora-shop", path: "/notes/ideas.md" },
      { ref: "notes", path: "/ideas.md" },
    ]);
  });

  it("finds a computer's path in the cloud copy", () => {
    expect(cloudFilePlaces("/home/uno/projects/aurora-shop/docs/a.md", CLOUD, [])).toEqual([
      { ref: "aurora-shop", path: "/docs/a.md" },
    ]);
    expect(cloudFilePlaces("~/projects/notes/b.md", CLOUD, [])).toEqual([
      { ref: "notes", path: "/b.md" },
    ]);
    expect(cloudFilePlaces("/etc/passwd", CLOUD, ["aurora-shop"])).toEqual([]);
  });

  it("never climbs out of a project", () => {
    expect(cloudFilePlaces("../secrets.md", CLOUD, ["aurora-shop"])).toEqual([]);
    expect(cloudFilePlaces("docs/", CLOUD, ["aurora-shop"])).toEqual([]);
  });

  it("asks only computers that are on, inside the project's folder", () => {
    const computers = [
      computer("workshop", ["/home/uno/projects/aurora-shop", "/home/uno/other"]),
      computer("asleep", ["/home/uno/projects/aurora-shop"], false),
    ];
    expect(computerFilePlaces("docs/new.md", computers, ["aurora-shop"])).toEqual([
      { environmentId: "workshop", path: "/home/uno/projects/aurora-shop/docs/new.md" },
    ]);
    expect(computerFilePlaces("aurora-shop/docs/new.md", computers, [])).toEqual([
      { environmentId: "workshop", path: "/home/uno/projects/aurora-shop/docs/new.md" },
    ]);
    expect(computerFilePlaces("new.md", computers, ["aurora-shop"])).toEqual([]);
  });
});
