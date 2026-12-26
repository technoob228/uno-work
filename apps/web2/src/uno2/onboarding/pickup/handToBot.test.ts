import { describe, expect, it, vi } from "vitest";

import type { HandoverInventoryResponse, HandoverInventoryThread } from "../handoverTypes";
import { handToBot, type HandToBotInput } from "./handToBot";

const NOW = Date.parse("2026-12-26T12:00:00.000Z");
const AT = "2026-12-26T10:00:00.000Z";
const thread = (over: Partial<HandoverInventoryThread> = {}): HandoverInventoryThread => ({
  thread_id: "t1",
  title: "Spring menu",
  workspace_root: "/home/ann/shop",
  status: "idle",
  pending_approval_count: 0,
  pending_user_input_count: 0,
  has_actionable_plan: false,
  pending_for_you: false,
  pinned: false,
  archived: false,
  agents_closed: false,
  turn_count: 1,
  compacted: false,
  created_at: AT,
  updated_at: AT,
  last_active_at: AT,
  excerpt_bytes: 0,
  deep_included: true,
  ...over,
});

const give = async (
  threads: readonly HandoverInventoryThread[] | "silent" | "outdated",
  more: { readonly words?: string; readonly taken?: boolean; readonly deaf?: boolean } = {},
) => {
  const client = {
    createTask: vi.fn(async () => ({ id: "task-1" })),
    handoverImport: vi.fn(async () => ({})),
    steerTask: vi.fn(async () => ({})),
    sendMessage: vi.fn(async () => {
      if (more.deaf) throw new Error("HTTP 500");
      return {};
    }),
  };
  const setHandler = vi.fn(async () => more.taken ?? true);
  const done = handToBot({
    bot: { id: "b1", name: "Uno" },
    computer: {
      id: "c",
      environmentId: "env",
      name: "Cloud",
      kind: "cloud_vm",
      status: "online",
      boxId: 7,
    } as unknown as HandToBotInput["computer"],
    chat: { id: "t1", title: "Spring menu", createdAt: AT },
    words: more.words ?? "",
    now: NOW,
    deps: {
      client: client as unknown as HandToBotInput["deps"]["client"],
      setHandler,
      online: () => true,
      wait: async () => undefined,
      readChats: async () =>
        typeof threads === "string"
          ? threads
          : ({
              tells_standstill: true,
              tells_tree: true,
              computer: { name: "Cloud", computer_id: "computer:7", box_id: 7 },
              projects: [],
              threads,
            } as unknown as HandoverInventoryResponse),
    },
  });
  await done.catch(() => undefined);
  const pickup = (client.handoverImport.mock.calls as unknown as [string, { pickup: { chats: unknown } }][])[0]?.[1];
  return { done, client, setHandler, chats: pickup?.pickup.chats };
};

describe("any chat can be handed to a bot", () => {
  it("one that is led, started by another, put away: the bot gets it with a note", async () => {
    const { done, client, setHandler, chats } = await give([
      thread({
        status: "running",
        handler_kind: "chat",
        handler_id: "x",
        by_agent: true,
        parent: { thread_id: "x" },
        agents_closed: true,
        branch: "menu",
      }),
      thread({ thread_id: "x", title: "Lead" }),
      thread({ thread_id: "child", title: "Photos", status: "running", parent: { thread_id: "t1" } }),
    ]);
    await done;
    expect(setHandler).toHaveBeenCalledWith(
      expect.objectContaining({
        threadId: "t1",
        handler: expect.objectContaining({ kind: "bot", botId: "b1", attachedTaskId: "task-1" }),
      }),
    );
    const [, task] = client.createTask.mock.calls[0] as unknown as [
      string,
      { attached_thread: { note: string; computer_id: string } },
    ];
    expect(task.attached_thread).toMatchObject({ computer_id: "computer:7", thread_id: "t1" });
    expect(task.attached_thread.note).toContain("branch menu");
    expect(task.attached_thread.note).toContain("- Photos (working)");
    expect(chats).toEqual([{ task_id: "task-1" }]);
    expect(client.sendMessage).not.toHaveBeenCalled();
  });

  it("a finished one is sent on, or goes by the person's words when there are some", async () => {
    expect((await give([thread()])).chats).toEqual([{ task_id: "task-1", state: "dropped" }]);
    const { chats, client } = await give([thread()], { words: " Take it to launch " });
    expect(chats).toEqual([{ task_id: "task-1" }]);
    expect(client.sendMessage).toHaveBeenCalledWith("b1", {
      text: "Spring menu: Take it to launch",
    });
  });

  it("one its computer no longer lists goes too", async () => {
    const { done } = await give([]);
    expect(await done).toMatchObject({ threadId: "t1", title: "Spring menu" });
  });

  it("says why it didn't work, and then nobody leads it", async () => {
    await expect((await give("silent")).done).rejects.toThrow("Cloud isn’t answering.");
    await expect((await give("outdated")).done).rejects.toThrow("needs an Uno Work update");
    const refused = await give([thread()], { taken: false, words: "Go" });
    await expect(refused.done).rejects.toThrow("Cloud isn’t answering.");
    expect(refused.client.steerTask).toHaveBeenCalled();
    expect(refused.client.sendMessage).not.toHaveBeenCalled();
    await expect((await give([thread()], { words: "Go", deaf: true })).done).rejects.toThrow(
      "Uno has the chat, but not your words.",
    );
  });
});
