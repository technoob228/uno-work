import { describe, expect, it } from "vitest";

import {
  type FileComputer,
  fileComputerMissingText,
  pathFitsOs,
  placeComputerFile,
} from "./fileComputer.logic";

const computer = (over: Partial<FileComputer> & { environmentId: string }): FileComputer => ({
  label: over.environmentId,
  status: "online",
  reachable: true,
  connecting: false,
  os: "linux",
  background: false,
  roots: [],
  boxId: null,
  savedConnection: true,
  ...over,
});

const MAC = computer({
  environmentId: "mac",
  label: "MacBook Air",
  os: "darwin",
  roots: ["/Users/mikhail", "/Users/mikhail/uno-project"],
  savedConnection: false,
});
const UNO_WORK = computer({
  environmentId: "uno-work",
  label: "uno-work",
  roots: ["/home/unowork", "/home/unowork/projects", "/home/unowork/projects/uno-engine"],
  boxId: 395,
});
const NINJA = computer({
  environmentId: "ninja",
  label: "ninjasurfer-work",
  roots: ["/home/unowork", "/home/unowork/projects/ninja"],
  boxId: 46356,
});
const TEMP = computer({
  environmentId: "temp",
  label: "gemini-engine-tmp",
  background: true,
  roots: ["/home/unowork/UnoWork/Assistants/home"],
});
const CANARY = computer({
  environmentId: "canary",
  label: "work-canary",
  status: "sleeping",
  reachable: false,
  os: null,
  roots: [],
  boxId: 2534,
});
const ALL = [MAC, UNO_WORK, NINJA, TEMP, CANARY];

const CLAUDE_MD = "/home/unowork/projects/uno-engine/CLAUDE.md";

describe("pathFitsOs", () => {
  it("keeps cloud paths off a Mac and Mac paths off Linux", () => {
    expect(pathFitsOs(CLAUDE_MD, "darwin")).toBe(false);
    expect(pathFitsOs("/root/notes.md", "darwin")).toBe(false);
    expect(pathFitsOs("/Users/mikhail/a.md", "linux")).toBe(false);
    expect(pathFitsOs("/Users/mikhail/a.md", "darwin")).toBe(true);
    expect(pathFitsOs(CLAUDE_MD, "linux")).toBe(true);
    expect(pathFitsOs("/tmp/a.md", "darwin")).toBe(true);
    expect(pathFitsOs("/tmp/a.md", "linux")).toBe(true);
  });

  it("treats an unknown system as able to hold anything", () => {
    expect(pathFitsOs(CLAUDE_MD, null)).toBe(true);
    expect(pathFitsOs(CLAUDE_MD, "unknown")).toBe(true);
  });

  it("matches Windows paths to Windows only", () => {
    expect(pathFitsOs("C:\\Users\\a.md", "windows")).toBe(true);
    expect(pathFitsOs("C:\\Users\\a.md", "linux")).toBe(false);
    expect(pathFitsOs("/home/a.md", "windows")).toBe(false);
  });
});

describe("placeComputerFile", () => {
  it("reads from the named computer when it is connected and can hold the path", () => {
    expect(
      placeComputerFile({ path: CLAUDE_MD, environmentId: "uno-work", computers: ALL }),
    ).toEqual({
      kind: "here",
    });
    expect(
      placeComputerFile({ path: "/Users/mikhail/a.md", environmentId: "mac", computers: ALL }),
    ).toEqual({ kind: "here" });
  });

  it("sends a cloud path pinned on the Mac to the computer whose project holds it (17.12)", () => {
    const placement = placeComputerFile({ path: CLAUDE_MD, environmentId: "mac", computers: ALL });
    expect(placement.kind).toBe("search");
    if (placement.kind !== "search") return;
    // uno-work has the project; then the other cloud computers, the person's own before temporary ones.
    expect(placement.order).toEqual(["uno-work", "ninja", "temp"]);
    expect(placement.home?.environmentId).toBe("uno-work");
    expect(placement.waiting).toBe(false);
  });

  it("names the asleep computer and only looks for the same project elsewhere", () => {
    const inProject = placeComputerFile({
      path: CLAUDE_MD,
      environmentId: "canary",
      computers: ALL,
    });
    expect(inProject).toMatchObject({ kind: "search", order: ["uno-work"] });
    if (inProject.kind === "search") expect(inProject.home?.environmentId).toBe("canary");

    // A file in a home folder is that computer's own: another home folder doesn't count.
    const homeFile = placeComputerFile({
      path: "/home/unowork/notes.md",
      environmentId: "canary",
      computers: ALL,
    });
    expect(homeFile).toMatchObject({ kind: "search", order: [] });
    if (homeFile.kind === "search") {
      expect(fileComputerMissingText(homeFile.home)).toBe("It's on work-canary, which is asleep.");
    }
  });

  it("finds the project's computer for a computer this app doesn't know (another device's pin)", () => {
    const placement = placeComputerFile({
      path: CLAUDE_MD,
      environmentId: "someone-elses-mac",
      computers: [UNO_WORK, NINJA],
    });
    expect(placement).toMatchObject({ kind: "search", order: ["uno-work"] });
  });

  it("waits for a computer that is still connecting", () => {
    const connecting = {
      ...UNO_WORK,
      reachable: false,
      status: "offline" as const,
      connecting: true,
    };
    const placement = placeComputerFile({
      path: CLAUDE_MD,
      environmentId: "mac",
      computers: [MAC, connecting, NINJA],
    });
    expect(placement).toMatchObject({ kind: "search", order: ["ninja"], waiting: true });
  });

  it("says plainly when nobody has the file", () => {
    expect(fileComputerMissingText(null)).toBe("None of your connected computers has this file.");
    expect(fileComputerMissingText(UNO_WORK)).toBe("uno-work doesn't have this file anymore.");
    expect(fileComputerMissingText({ ...UNO_WORK, status: "offline", reachable: false })).toBe(
      "No copy in the cloud yet. It opens here when uno-work is back on.",
    );
  });
});
