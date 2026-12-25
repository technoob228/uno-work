import type { EnvironmentId } from "@t3tools/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";

const own = "env-own" as EnvironmentId;
const studio = "env-studio" as EnvironmentId;

const world = vi.hoisted(() => ({
  phase: "connected",
  studio: "connected",
  activities: [] as { kind: string; createdAt: string; payload: { requestId: string } }[],
  dispatch: vi.fn(),
  released: vi.fn(),
}));

vi.mock("../environmentApi", () => ({
  readEnvironmentApi: (id: string) =>
    id === "env-own" || id === "env-studio"
      ? { orchestration: { dispatchCommand: (command: unknown) => world.dispatch(id, command) } }
      : undefined,
}));
vi.mock("../environments/primary", () => ({
  readPrimaryEnvironmentDescriptor: () => ({ environmentId: "env-own", unoBoxId: 7 }),
}));
vi.mock("../environments/runtime", () => ({
  listSavedEnvironmentRecords: () => [{ environmentId: "env-studio" }],
  getSavedEnvironmentRuntimeState: () => ({
    connectionState: world.studio,
    descriptor: { unoBoxId: 9 },
  }),
}));
vi.mock("../environments/runtime/service", () => ({
  retainThreadDetailSubscription: () => world.released,
}));
vi.mock("../rpc/wsConnectionState", () => ({
  getWsConnectionStatus: () => ({ phase: world.phase }),
}));
vi.mock("../store", () => ({ useStore: { getState: () => ({}), subscribe: () => () => {} } }));
vi.mock("../storeSelectors", () => ({
  createThreadSelectorByRef: () => () => ({ activities: world.activities }),
}));

import { answerChatRequest, computerOfChat } from "./answerChatRequest";
import { PlainWordsError } from "./botErrorText";

const request = { requestId: "apr-1", threadId: "thread-1", computerId: "computer:7", boxId: 7 };

describe("which computer a chat runs on", () => {
  const known = [
    { environmentId: own, boxId: 7 },
    { environmentId: studio, boxId: null },
  ];
  it("by its box, by its own id, and never a guess", () => {
    expect(computerOfChat({ computerId: "computer:7", boxId: null }, known)).toBe(own);
    expect(computerOfChat({ computerId: "whatever", boxId: 7 }, known)).toBe(own);
    expect(computerOfChat({ computerId: "env-studio", boxId: null }, known)).toBe(studio);
    expect(computerOfChat({ computerId: "computer:8", boxId: 8 }, known)).toBeNull();
    expect(computerOfChat({ computerId: "other", boxId: null }, known)).toBeNull();
  });
});

describe("a press on a request", () => {
  beforeEach(() => {
    vi.stubGlobal("window", globalThis);
    world.phase = world.studio = "connected";
    world.activities = [];
    world.released.mockClear();
    world.dispatch.mockReset().mockImplementation(async (_id, command: { createdAt: string }) => {
      world.activities.push({
        kind: "approval.resolved",
        createdAt: command.createdAt,
        payload: { requestId: "apr-1" },
      });
    });
  });

  it("is the command of the chat's own button, on the chat's computer", async () => {
    await answerChatRequest(request, "accept");
    expect(world.dispatch).toHaveBeenCalledExactlyOnceWith(
      "env-own",
      expect.objectContaining({
        type: "thread.approval.respond",
        threadId: "thread-1",
        requestId: "apr-1",
        decision: "accept",
      }),
    );
    expect(world.released).toHaveBeenCalledTimes(1);
  });

  it("is not kept for later when the computer is away or not connected here", async () => {
    world.studio = "reconnecting";
    const away = answerChatRequest({ ...request, computerId: "env-studio", boxId: null }, "accept");
    await expect(away).rejects.toBeInstanceOf(PlainWordsError);
    const unknown = answerChatRequest({ ...request, computerId: "other", boxId: 3 }, "accept");
    await expect(unknown).rejects.toBeInstanceOf(PlainWordsError);
    expect(world.dispatch).not.toHaveBeenCalled();
  });

  it("says so when the agent no longer waits, and an old failure does not count", async () => {
    const failed = (createdAt: string) => ({
      kind: "provider.approval.respond.failed",
      createdAt,
      payload: { requestId: "apr-1" },
    });
    world.activities.push(failed("2026-01-01T00:00:00.000Z"));
    await answerChatRequest(request, "accept");

    world.activities = [];
    world.dispatch.mockImplementation(async (_id, command: { createdAt: string }) => {
      world.activities.push(failed(command.createdAt));
    });
    await expect(answerChatRequest(request, "accept")).rejects.toThrow("isn’t waiting");
  });
});
