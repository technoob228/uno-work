import { beforeEach, describe, expect, it, vi } from "vitest";

import type { FileComputer } from "../navigation/fileComputer.logic";

const findComputerWithFile =
  vi.fn<(path: string, order: ReadonlyArray<string>) => Promise<string | null>>();
vi.mock("../navigation/useFileComputers", () => ({
  findComputerWithFile: (path: string, order: ReadonlyArray<string>) =>
    findComputerWithFile(path, order),
  useFileComputers: () => [],
}));

const { likelyPathComputer, pinnedPathComputer } = await import("./useOpenPinnedItem");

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

const MAC = computer({ environmentId: "mac", os: "darwin", roots: ["/Users/mikhail"] });
const UNO_WORK = computer({
  environmentId: "uno-work",
  roots: ["/home/unowork", "/home/unowork/projects/uno-engine"],
});
const NINJA = computer({ environmentId: "ninja", roots: ["/home/unowork"] });
const COMPUTERS = [MAC, UNO_WORK, NINJA];
const CLAUDE_MD = "/home/unowork/projects/uno-engine/CLAUDE.md";

describe("pinnedPathComputer", () => {
  beforeEach(() => findComputerWithFile.mockReset());

  it("opens a cloud file pinned with the Mac's id on the computer that has it (17.12)", async () => {
    findComputerWithFile.mockResolvedValue("uno-work");
    await expect(
      pinnedPathComputer({ kind: "file", path: CLAUDE_MD, env_id: "mac" }, "mac", COMPUTERS),
    ).resolves.toBe("uno-work");
    expect(findComputerWithFile).toHaveBeenCalledWith(CLAUDE_MD, ["uno-work", "ninja"]);
  });

  it("keeps the pin's own computer when it can hold the file, without asking anyone", async () => {
    await expect(
      pinnedPathComputer({ kind: "file", path: CLAUDE_MD, env_id: "uno-work" }, "mac", COMPUTERS),
    ).resolves.toBe("uno-work");
    expect(findComputerWithFile).not.toHaveBeenCalled();
  });

  it("falls back to the project's computer when nobody answers", async () => {
    findComputerWithFile.mockResolvedValue(null);
    await expect(
      pinnedPathComputer({ kind: "file", path: CLAUDE_MD, env_id: "mac" }, "mac", COMPUTERS),
    ).resolves.toBe("uno-work");
  });

  it("places a folder without reading it", async () => {
    await expect(
      pinnedPathComputer(
        { kind: "folder", path: "/home/unowork/projects/uno-engine", env_id: "mac" },
        "mac",
        COMPUTERS,
      ),
    ).resolves.toBe("uno-work");
    expect(findComputerWithFile).not.toHaveBeenCalled();
    expect(likelyPathComputer({ path: "/Users/mikhail/x" }, "mac", COMPUTERS)).toBe("mac");
  });
});
