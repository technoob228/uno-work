import { beforeEach, describe, expect, it, vi } from "vitest";

import type { FileComputer } from "../navigation/fileComputer.logic";
import type { PinnedItem } from "../uno2/types";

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

// ── A click from Home (no right panel) vs. beside a bot ───────────────────────

const routerState = vi.hoisted(() => ({ pathname: "/", navigate: vi.fn() }));
const panelSpies = vi.hoisted(() => ({
  openFile: vi.fn(),
  openInPanel: vi.fn(),
  openHere: vi.fn(),
  openExternal: vi.fn(),
}));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => routerState.navigate,
  useLocation: (options: { select: (location: { pathname: string }) => unknown }) =>
    options.select({ pathname: routerState.pathname }),
}));
vi.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({}) }));
vi.mock("../components/preview/PreviewPaneContext", () => ({
  detectFileKind: (name: string) => (name.endsWith(".md") ? "md" : "unknown"),
  makeBotDocFile: vi.fn(),
  makeFilesTabFile: vi.fn(),
  useOptionalPreviewPane: () => ({
    openFile: panelSpies.openFile,
    currentChatThreadId: "bot:juniper",
    currentProjectKey: "bot:juniper",
  }),
}));
vi.mock("../components/uno2/usePanelOpener", () => ({
  absoluteUrl: (url: string) => url,
  openExternal: panelSpies.openExternal,
  usePanelOpener: () => panelSpies.openInPanel,
}));
vi.mock("../navigation/useOpenApp", () => ({
  useOpenApp: () => ({ openHere: panelSpies.openHere }),
}));
vi.mock("../hooks/useActiveMachine", () => ({
  useActiveMachine: () => ({ environmentId: "mac" }),
}));
vi.mock("../hooks/useFeatureFlags", () => ({ useFeatureFlag: () => true }));
vi.mock("./catalog", () => ({ liveAppUrl: () => null, useConnectedMachineApps: () => [] }));

async function clickPin(pathname: string, item: PinnedItem) {
  routerState.pathname = pathname;
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { useOpenPinnedItem } = await import("./useOpenPinnedItem");
  let open: ((pin: PinnedItem) => void) | null = null;
  function Probe() {
    open = useOpenPinnedItem();
    return null;
  }
  renderToStaticMarkup(createElement(Probe));
  open!(item);
  await Promise.resolve();
  await Promise.resolve();
}

describe("useOpenPinnedItem — where a click lands", () => {
  beforeEach(() => {
    routerState.navigate.mockReset();
    for (const spy of Object.values(panelSpies)) spy.mockReset();
    findComputerWithFile.mockReset();
  });

  const file = {
    id: "p1",
    kind: "file" as const,
    label: "CLAUDE.md",
    path: CLAUDE_MD,
    env_id: "uno-work",
    created_at: "2026-12-17T00:00:00Z",
  };

  it("opens a pinned file full size in Files on Home, never into the hidden panel (17.12)", async () => {
    await clickPin("/", file);
    expect(panelSpies.openFile).not.toHaveBeenCalled();
    expect(routerState.navigate).toHaveBeenCalledWith({
      to: "/files",
      search: {
        computer: "uno-work",
        path: "/home/unowork/projects/uno-engine",
        file: CLAUDE_MD,
      },
    });
  });

  it("opens it in the panel beside a bot", async () => {
    await clickPin("/bots/juniper", file);
    expect(panelSpies.openFile).toHaveBeenCalledTimes(1);
    expect(routerState.navigate).not.toHaveBeenCalled();
  });

  it("opens a site in a new tab on Home and in the panel beside a bot", async () => {
    const site = {
      id: "s1",
      kind: "site" as const,
      label: "Uno",
      url: "https://uno.place",
      created_at: "2026-12-17T00:00:00Z",
    };
    await clickPin("/", site);
    expect(panelSpies.openExternal).toHaveBeenCalledWith("https://uno.place");
    expect(panelSpies.openInPanel).not.toHaveBeenCalled();
    await clickPin("/bots/juniper", site);
    expect(panelSpies.openInPanel).toHaveBeenCalledWith({ url: "https://uno.place", name: "Uno" });
  });

  it("opens an app on its own screen from Home", async () => {
    const app = {
      id: "a1",
      kind: "app" as const,
      label: "Board",
      url: "https://board.app.uno4.dev/",
      created_at: "2026-12-17T00:00:00Z",
    };
    await clickPin("/", app);
    expect(panelSpies.openHere).toHaveBeenCalledWith({
      url: "https://board.app.uno4.dev/",
      name: "Board",
    });
    expect(panelSpies.openInPanel).not.toHaveBeenCalled();
  });

  it("never navigates away for pinned built-in widgets (plan-limits, ai-spend, cloud, sites)", async () => {
    for (const [widgetId, label] of [
      ["plan-limits", "AI plan limits"],
      ["ai-spend", "Uno AI"],
      ["cloud", "Cloud"],
      ["sites", "Sites"],
    ] as const) {
      const pin: PinnedItem = {
        id: `w-${widgetId}`,
        kind: "app",
        app_id: `uno-widget:${widgetId}`,
        label,
        created_at: "2026-12-24T00:00:00Z",
      };
      await clickPin("/bots/juniper", pin);
      await clickPin("/", pin);
      expect(routerState.navigate).not.toHaveBeenCalled();
      expect(panelSpies.openInPanel).not.toHaveBeenCalled();
      expect(panelSpies.openHere).not.toHaveBeenCalled();
      expect(panelSpies.openExternal).not.toHaveBeenCalled();
    }
  });
});
