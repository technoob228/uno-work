/** Start pressed before the computer told its projects ("window first"). */
import type { DesktopHandsState, EnvironmentId, ProjectId } from "@t3tools/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const dispatchCommand = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("../environmentApi", () => ({
  ensureEnvironmentApi: () => ({
    filesystem: { browse: async () => ({ parentPath: "/home/u" }) },
    orchestration: { dispatchCommand },
  }),
}));
vi.mock("../environments/http/target", () => ({
  isPrimaryEnvironmentId: (environmentId: string) => environmentId === "env-1",
}));
const server = vi.hoisted(() => ({ tellConfig: () => {} }));
vi.mock("../rpc/serverState", async (original) => {
  const config = new Promise<void>((resolve) => (server.tellConfig = resolve));
  return { ...(await original<object>()), whenServerConfigReady: () => config };
});

import { useStore } from "../store";
import { COMPUTER_KNOWN_MAX_WAIT_MS } from "../windowFirst/computerKnown";
import { __resetHandsForTests } from "../windowFirst/hands";
import { ensureFolderProjectOn, resetHomeFolderCacheForTests } from "./useFolderChats";

const environmentId = "env-1" as EnvironmentId;
const state = (status: DesktopHandsState["status"]): DesktopHandsState => ({
  status,
  since: 0,
  attempt: 0,
  reason: null,
});
let tellHands: (next: DesktopHandsState) => void;

function tellProjects(): void {
  const empty = useStore.getInitialState();
  useStore.setState({
    environmentStateById: {
      ...empty.environmentStateById,
      [environmentId]: {
        projectIds: ["home" as ProjectId],
        projectById: { home: { id: "home", environmentId, cwd: "/home/u", name: "Home folder" } },
        bootstrapComplete: true,
      },
    } as never,
  });
}

describe("a chat started before the computer told its projects", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    dispatchCommand.mockClear();
    resetHomeFolderCacheForTests();
    __resetHandsForTests();
    useStore.setState(useStore.getInitialState(), true);
    vi.stubGlobal("window", {
      desktopBridge: {
        hands: {
          getState: () => state("starting"),
          onState: (listener: typeof tellHands) => void (tellHands = listener),
        },
      },
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("goes to the home folder that is there, not to a second one", async () => {
    const started = ensureFolderProjectOn(environmentId, "/home/u", "Home folder");
    await vi.advanceTimersByTimeAsync(COMPUTER_KNOWN_MAX_WAIT_MS * 2);
    expect(dispatchCommand).not.toHaveBeenCalled();
    tellHands(state("ready"));
    await vi.advanceTimersByTimeAsync(5_000);
    server.tellConfig();
    tellProjects();
    await expect(started).resolves.toEqual({ environmentId, projectId: "home" });
    expect(dispatchCommand).not.toHaveBeenCalled();
  });

  it("says so when the projects never come, instead of guessing", async () => {
    const started = ensureFolderProjectOn(environmentId, "/home/u", "Home folder");
    const outcome = expect(started).rejects.toThrow("still loading");
    tellHands(state("ready"));
    await vi.advanceTimersByTimeAsync(COMPUTER_KNOWN_MAX_WAIT_MS);
    await outcome;
    expect(dispatchCommand).not.toHaveBeenCalled();
  });

  it("doesn't wait for another computer", async () => {
    await ensureFolderProjectOn("env-2" as EnvironmentId, "/home/u", "Home folder");
    expect(dispatchCommand).toHaveBeenCalledOnce();
  });
});
