import { describe, expect, it, vi } from "vitest";

import type { BotTask, HandoverImportInput } from "../../types";
import type { LiveChat } from "./pickupPlan";
import {
  type GivingBot,
  handOver,
  type HandOverDeps,
  type HandOverInput,
  type PickupWords,
} from "./pickupRun";

const chat = (id: string, over: Partial<LiveChat> = {}): LiveChat => ({
  key: `env-1:${id}`,
  environmentId: "env-1",
  computerId: "computer:7",
  boxId: 7,
  computerName: "Cloud",
  threadId: id,
  title: `Chat ${id}`,
  project: "shop",
  projectTitle: "Магазин",
  reason: "working",
  createdAt: "2026-12-24T09:00:00.000Z",
  lastActiveAt: "2026-12-24T10:00:00.000Z",
  ...over,
});

/** Every bot hears which press it is and what to speak. */
const PRESS = { id: "press-1", lang: "ru" } as const;

const bot = (botId: string, chats: readonly LiveChat[], isMain = false): GivingBot => ({
  botId,
  name: botId.toUpperCase(),
  isMain,
  chats,
});

function world(over: Partial<HandOverDeps> = {}) {
  const said: { botId: string; pickup: PickupWords }[] = [];
  const createTask = vi.fn(
    async (_botId: string, input: { attached_thread?: { thread_id: string } | undefined }) =>
      ({ id: `task-${input.attached_thread?.thread_id}` }) as BotTask,
  );
  const steerTask = vi.fn(async () => ({}) as BotTask);
  const setHandler = vi.fn(async () => true);
  const deps: HandOverDeps = {
    client: {
      createTask,
      steerTask,
      handoverImport: async (botId: string, input: HandoverImportInput) => {
        said.push({ botId, pickup: (input as { pickup: PickupWords }).pickup });
        return { ok: true };
      },
    },
    setHandler,
    online: () => true,
    wait: async () => undefined,
    ...over,
  };
  const go = (bots: readonly GivingBot[], hello?: HandOverInput["hello"]) =>
    handOver({ ...PRESS, bots, later: [], hello, deps });
  return { said, createTask, steerTask, setHandler, deps, go };
}

describe("handing chats over", () => {
  it("a chat named by an address: the bot quotes the name, not a link", async () => {
    const { createTask, go } = world();
    await go([bot("shop", [chat("pr", { title: "Review https://git.example.com/shop/pull/12" })])]);
    expect(createTask.mock.calls[0]![1]).toMatchObject({
      title: "Review git.example.com/shop/pull/12",
      attached_thread: { title: "Review git.example.com/shop/pull/12" },
    });
  });

  it("each chat gets a task and its bot; then the bot says what it needs, once", async () => {
    const { said, createTask, setHandler, go } = world();
    const result = await go([
      bot("shop", [
        chat("ok", { reason: "allow" }),
        chat("letter", { reason: "asks", question: "Which address?" }),
        chat("photos", { reason: "stopped", dropped: true }),
        chat("limit", { reason: "stopped" }),
      ]),
      bot("uno", [], true),
    ]);
    expect(result.given).toHaveLength(4);
    expect(createTask.mock.calls[0]).toEqual([
      "shop",
      expect.objectContaining({
        title: "Chat ok",
        project: "shop",
        attached_thread: {
          computer_id: "computer:7",
          box_id: 7,
          thread_id: "ok",
          mode: "takeover",
          title: "Chat ok",
          project_name: "Магазин",
          pickup_id: "press-1",
          lang: "ru",
          note: "Waits for: the person's permission for its next step\nWhere the work is: on Cloud",
        },
      }),
    ]);
    expect(setHandler).toHaveBeenCalledWith({
      environmentId: "env-1",
      threadId: "ok",
      handler: {
        kind: "bot",
        botId: "shop",
        mode: "takeover",
        attachedTaskId: "task-ok",
        pausedByHuman: false,
        label: "SHOP",
      },
      silent: true,
    });
    expect(said).toEqual([
      {
        botId: "shop",
        pickup: {
          ...PRESS,
          chats: [
            { task_id: "task-ok" },
            { task_id: "task-letter", state: "asks", question: "Which address?" },
            { task_id: "task-photos", state: "dropped" },
            { task_id: "task-limit" },
          ],
        },
      },
      { botId: "uno", pickup: { ...PRESS, chats: [], team: [{ name: "SHOP", chats: 4 }] } },
    ]);
  });

  it("a computer that fell silent: its chats join later, the others are not held up", async () => {
    const { said, steerTask, setHandler, deps, go } = world({
      online: (environmentId) => environmentId !== "env-off",
    });
    setHandler.mockImplementation(async () => true);
    const off = { environmentId: "env-off", computerName: "Studio" };
    const result = await go([
      bot("shop", [chat("a"), chat("b", off)]),
      bot("reports", [chat("c", off)]),
      bot("uno", [], true),
    ]);
    expect(deps.online("env-off")).toBe(false);
    expect(result.given.map((one) => one.threadId)).toEqual(["a"]);
    expect(result.away.map((one) => one.threadId).toSorted()).toEqual(["b", "c"]);
    expect(steerTask).not.toHaveBeenCalled();
    // A bot without a chat says nothing; the main one names the computer once.
    expect(said.map((one) => one.botId)).toEqual(["shop", "uno"]);
    expect(said[1]!.pickup).toEqual({
      ...PRESS,
      chats: [],
      team: [{ name: "SHOP", chats: 1 }],
      later: ["Studio"],
    });
  });

  it("a computer that takes the command and says nothing is away, and its task waits for it", async () => {
    vi.useFakeTimers();
    try {
      const { steerTask, go } = world({ setHandler: () => new Promise(() => undefined) });
      const going = go([bot("shop", [chat("a")])]);
      await vi.advanceTimersByTimeAsync(10_000);
      const result = await going;
      expect(result.away).toHaveLength(1);
      expect(steerTask).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a chat that can't be given stays as it was, and nothing about it hangs in the bot", async () => {
    const { said, setHandler, steerTask, go } = world();
    setHandler.mockImplementation((async (input: { threadId: string }) =>
      input.threadId !== "theirs") as never);
    const result = await go([bot("shop", [chat("mine"), chat("theirs")])]);
    expect(result.stayed.map((one) => one.threadId)).toEqual(["theirs"]);
    expect(steerTask).toHaveBeenCalledWith("shop", "task-theirs", { text: "", cancel: true });
    expect(said[0]!.pickup.chats).toEqual([{ task_id: "task-mine" }]);
  });

  it("a line that is down for a moment is tried again; one bot's trouble stops nobody else", async () => {
    const { said, createTask, go } = world();
    let failures = 2;
    createTask.mockImplementation(async (botId, input) => {
      if (botId === "gone") throw new Error("POST /tasks failed: HTTP 404");
      if (failures-- > 0) throw new TypeError("Failed to fetch");
      return { id: `task-${input.attached_thread?.thread_id}` } as BotTask;
    });
    await expect(
      go([bot("gone", [chat("x")]), bot("shop", [chat("a")]), bot("uno", [], true)]),
    ).rejects.toThrow("HTTP 404");
    // A refusal isn't repeated; the rest is done all the same.
    expect(createTask.mock.calls.filter(([botId]) => botId === "gone")).toHaveLength(1);
    expect(said).toEqual([
      { botId: "shop", pickup: { ...PRESS, chats: [{ task_id: "task-a" }] } },
      { botId: "uno", pickup: { ...PRESS, chats: [], team: [{ name: "SHOP", chats: 1 }] } },
    ]);
  });

  it("a bot that has spoken of what it got isn't made to say it again for the chat that failed", async () => {
    const { said, createTask, deps } = world();
    createTask.mockImplementation(async (_botId, input) => {
      if (input.attached_thread?.thread_id === "bad") throw new Error("POST /tasks failed: HTTP 422");
      return { id: `task-${input.attached_thread?.thread_id}` } as BotTask;
    });
    const told: string[] = [];
    const bots = [bot("shop", [chat("bad")]), bot("uno", [chat("a"), chat("bad")], true)];
    await expect(
      handOver({ ...PRESS, bots, later: ["Office"], deps, onTold: (botId) => told.push(botId) }),
    ).rejects.toThrow("HTTP 422");
    expect(said.map((one) => one.botId)).toEqual(["uno"]);
    // The shop's bot had nothing to say yet.
    expect(told).toEqual(["uno"]);
  });

  it("chats that join later: only the bots that get them speak", async () => {
    const { said, deps } = world();
    const bots = [bot("shop", [chat("a")]), bot("uno", [], true)];
    await handOver({ id: "press-2", bots, later: ["Office"], lang: "ru", quiet: true, deps });
    expect(said.map((one) => one.botId)).toEqual(["shop"]);
  });

  it("nothing to hand over: the main bot still says when its summary comes", async () => {
    const { said, go } = world();
    await go([bot("uno", [], true)], { brief: "09:00" });
    expect(said).toEqual([
      { botId: "uno", pickup: { ...PRESS, chats: [], brief: "09:00" } },
    ]);
  });
});
