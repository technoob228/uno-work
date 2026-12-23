import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import {
  hasNewsSince,
  itemsBesideThreads,
  itemWaitsForYou,
  threadsBesideItems,
  waitingInboxItems,
} from "./inboxNeedsYou.logic";
import type { InboxEntry } from "./inboxStore";

const NOW = Date.parse("2026-12-22T23:00:00.000Z");
const HOUR = 60 * 60_000;
const ago = (ms: number) => new Date(NOW - ms).toISOString();

function entry(id: string, overrides: Partial<InboxEntry> = {}): InboxEntry {
  return {
    environmentId: EnvironmentId.make("env"),
    id,
    kind: "agent.input",
    source: { kind: "agent", id: "t1", name: "Chat", icon: null },
    title: id,
    body: null,
    open: { kind: "thread", threadId: `chat-${id}` },
    createdAt: ago(HOUR),
    updatedAt: ago(HOUR),
    count: 1,
    readAt: null,
    snoozedUntil: null,
    ...overrides,
  } as InboxEntry;
}
const ids = (items: ReadonlyArray<InboxEntry>) => items.map((item) => item.id);

describe("what waits for the person", () => {
  it("an approval waits for a day, a question for three", () => {
    const old = { updatedAt: ago(4 * 24 * HOUR) };
    const approval = (hours: number) =>
      entry("a", { kind: "agent.approval", updatedAt: ago(hours * HOUR) });
    expect(itemWaitsForYou(approval(23), NOW)).toBe(true);
    expect(itemWaitsForYou(approval(25), NOW)).toBe(false);
    expect(itemWaitsForYou(entry("q", old), NOW)).toBe(false);
    expect(itemWaitsForYou(entry("q"), NOW)).toBe(true);
    expect(itemWaitsForYou(entry("read", { readAt: ago(0) }), NOW)).toBe(false);
    expect(itemWaitsForYou(entry("done", { kind: "agent.done" }), NOW)).toBe(false);
    expect(itemWaitsForYou(entry("later", { snoozedUntil: ago(-HOUR) }), NOW)).toBe(false);
  });

  it("lists every approval of a chat and only its newest question", () => {
    const open = { kind: "thread", threadId: "one" } as const;
    const items = [
      entry("a1", { kind: "agent.approval", open }),
      entry("a2", { kind: "agent.approval", open }),
      entry("q-new", { open }),
      entry("q-old", { open }),
      entry("app", { open: null }),
    ];
    expect(ids(waitingInboxItems(items, NOW))).toEqual(["a1", "a2", "q-new", "app"]);
  });

  it("leaves out questions of chats put away, and what an agent answers in its own chats", () => {
    const items = [
      entry("archived"),
      entry("archived-approval", {
        kind: "agent.approval",
        open: { kind: "thread", threadId: "chat-archived" },
      }),
      entry("led", { body: "Waiting for you · 1: The lead decides" }),
      entry("key", {
        body: "Paste the bot token",
        open: { kind: "thread", threadId: "chat-led-2" },
      }),
    ];
    const waiting = waitingInboxItems(items, NOW, {
      putAway: new Set(["env:chat-archived"]),
      ledByAgent: new Set(["env:chat-led", "env:chat-led-2"]),
      gone: new Set(),
    });
    expect(ids(waiting)).toEqual(["archived-approval", "key"]);
  });

  it("an approval of a chat whose agent is gone doesn't call: an Allow reaches nobody", () => {
    const items = [
      entry("dead", { kind: "agent.approval" }),
      entry("live", { kind: "agent.approval" }),
      entry("no-chat", { kind: "agent.approval", open: null }),
    ];
    const waiting = waitingInboxItems(items, NOW, {
      putAway: new Set(),
      ledByAgent: new Set(),
      gone: new Set(["env:chat-dead"]),
    });
    expect(ids(waiting)).toEqual(["live", "no-chat"]);
  });

  it("counts a waiting chat once, by its row or by its item", () => {
    const threads = [
      { environmentId: "env", id: "chat-both" },
      { environmentId: "env", id: "chat-bare" },
    ];
    const items = [entry("both"), entry("only-inbox")];
    expect(ids(itemsBesideThreads(items, threads))).toEqual(["only-inbox"]);
    expect(threadsBesideItems(threads, items).map((thread) => thread.id)).toEqual(["chat-bare"]);
  });

  it("the quiet dot is about news since the list was last opened", () => {
    const items = [entry("old", { kind: "agent.done", updatedAt: ago(2 * HOUR) })];
    expect(hasNewsSince(items, 0, NOW)).toBe(true);
    expect(hasNewsSince(items, NOW - HOUR, NOW)).toBe(false);
    expect(hasNewsSince([entry("read", { readAt: ago(0) })], 0, NOW)).toBe(false);
  });
});
