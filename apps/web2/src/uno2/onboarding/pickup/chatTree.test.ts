import { describe, expect, it } from "vitest";

import type { HandoverInventoryThread } from "../handoverTypes";
import { chatTree } from "./chatTree";
import { type PickupReading, planPickup } from "./pickupPlan";

const NOW = Date.parse("2026-12-26T12:00:00.000Z");
const ago = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();
const LONG = ago(24 * 10);

type Over = Partial<HandoverInventoryThread>;
const chat = (id: string, over: Over = {}): HandoverInventoryThread => ({
  thread_id: id,
  title: `Chat ${id}`,
  workspace_root: "/home/ann/work/shop",
  status: "idle",
  pending_approval_count: 0,
  pending_user_input_count: 0,
  has_actionable_plan: false,
  pending_for_you: false,
  pinned: false,
  archived: false,
  agents_closed: false,
  turn_count: 2,
  compacted: false,
  created_at: ago(300),
  updated_at: ago(2),
  last_active_at: ago(2),
  excerpt_bytes: 100,
  deep_included: true,
  ...over,
});
const by = (parent: string, over: Over = {}): Over => ({
  parent: { thread_id: parent },
  by_agent: true,
  ...over,
});
const WORKS: Over = { status: "running" };

const computer = (
  name: string,
  threads: readonly HandoverInventoryThread[],
  old = false,
): PickupReading => ({
  computer: { id: name, environmentId: `env-${name}`, name },
  inventory: {
    schema_version: 1,
    tells_standstill: true,
    ...(old ? {} : { tells_tree: true as const }),
    collected_at: ago(0),
    computer: { environment_id: `env-${name}`, name, platform: "linux", home_dir: "/home/ann" },
    projects: [],
    threads,
    assistant: { present: false },
    automations: [],
    apps: [],
    audit: {} as PickupReading["inventory"]["audit"],
  },
});

/** "id: why > what it started" */
const told = (...readings: readonly PickupReading[]): readonly string[] =>
  [...chatTree(readings, NOW)]
    .map(([thread, place]) =>
      place === "plan"
        ? `${thread.thread_id}: plan`
        : [
            `${thread.thread_id}: ${place.alive.reason}`,
            ...(place.started.length > 0
              ? [place.started.map((one) => `${one.threadId} ${one.reason}`).join(", ")]
              : []),
          ].join(" > "),
    )
    .toSorted();

describe("a chat goes with everything it started", () => {
  it("the one whose own turn is long over is at work while its agents are", () => {
    expect(
      told(
        computer("Cloud", [
          chat("root", { last_active_at: LONG }),
          chat("middle", by("root", { last_active_at: LONG })),
          chat("leaf", by("middle", WORKS)),
          chat("asking", by("root", { asks: "Which one?" })),
          chat("done", by("root")),
        ]),
      ),
    ).toEqual(["root: working > asking asks, done done, leaf working"]);
  });

  it("across computers, whichever of them is read first and also with an older one above", () => {
    const laptop = (old: boolean) => computer("Laptop", [chat("root", { last_active_at: LONG })], old);
    const cloud = computer("Cloud", [
      chat("lead", { parent: { thread_id: "root", computer_name: "Laptop" }, last_active_at: LONG }),
      chat("worker", by("lead", WORKS)),
    ]);
    for (const old of [false, true]) {
      expect(told(laptop(old), cloud)).toEqual(["root: working > worker working"]);
      expect(told(cloud, laptop(old))).toEqual(["root: working > worker working"]);
    }
    // The laptop is asleep: the work here is led from here.
    expect(told(cloud)).toEqual(["lead: working > worker working"]);
  });

  it("is itself what it says when it waits for the person or broke off", () => {
    const child = chat("child", by("root", WORKS));
    const root = (over: Over) => told(computer("Cloud", [chat("root", over), child]));
    expect(root({ pending_approval_count: 1 })).toEqual(["root: allow > child working"]);
    expect(root({ asks: "Which one?" })).toEqual(["root: asks > child working"]);
    expect(root({ status: "error", stopped: "limit" })).toEqual(["root: stopped > child working"]);
    expect(root({ stopped: "unanswered" })).toEqual(["root: working > child working"]);
    expect(root({ has_actionable_plan: true })).toEqual(["root: plan"]);
  });

  it("commands it left behind are work too", () => {
    expect(told(computer("Cloud", [chat("root", { works_behind: true })]))).toEqual([
      "root: working",
    ]);
  });

  it("a finished one is left alone, and with it what only its agents left lying", () => {
    expect(
      told(
        computer("Cloud", [
          chat("root"),
          chat("stopped", by("root", { stopped: "error" })),
          // The person wrote here: theirs, as it always was.
          chat("joined", by("root", { by_agent: false, asks: "Which one?" })),
        ]),
      ),
    ).toEqual(["joined: asks"]);
  });

  it("nobody gets a second leader", () => {
    const child = chat("child", by("root", { by_agent: false, ...WORKS }));
    for (const handler_kind of ["bot", "assistant"] as const) {
      const led = { handler_kind, handler_id: "x" };
      expect(told(computer("Cloud", [chat("root", { ...WORKS, ...led }), child]))).toEqual([]);
      // Led apart already: it isn't in the list of the one that started it.
      expect(told(computer("Cloud", [chat("root", WORKS), { ...child, ...led }]))).toEqual([
        "root: working",
      ]);
    }
  });

  it("a chat handed to another one goes with that one", () => {
    const handed = chat("handed", { ...WORKS, handler_kind: "chat", handler_id: "lead" });
    expect(told(computer("Cloud", [chat("lead"), handed]))).toEqual([
      "lead: working > handed working",
    ]);
    expect(told(computer("Cloud", [handed]))).toEqual([]);
  });

  it("work cut off from the one that started it is not lost, its helpers are", () => {
    const cut = (over: Over, above: readonly HandoverInventoryThread[] = [], old = false) =>
      told(computer("Cloud", [...above, chat("child", by("gone", over))], old));
    expect(cut(WORKS)).toEqual(["child: working"]);
    expect(cut({ pending_user_input_count: 1 })).toEqual(["child: answer"]);
    expect(cut({ asks: "Which one?" })).toEqual([]);
    expect(cut({ ...WORKS, helper: true })).toEqual([]);
    expect(cut(WORKS, [chat("gone", { agents_closed: true })])).toEqual(["child: working"]);
    expect(cut(WORKS, [chat("gone", { project_id: "assistant-home" })])).toEqual([
      "child: working",
    ]);
    // An older computer doesn't say whose it is: left alone, as before.
    expect(cut(WORKS, [], true)).toEqual([]);
  });

  it("chats that name each other are no trouble", () => {
    const both = told(
      computer("Cloud", [chat("a", by("b", WORKS)), chat("b", by("a", WORKS)), chat("c", by("c", WORKS))]),
    );
    expect(both).toHaveLength(2);
  });

  it("two copies of one computer keep their own", () => {
    const threads = [chat("root"), chat("child", by("root", WORKS))];
    expect(told(computer("One", threads), computer("Two", structuredClone(threads)))).toEqual([
      "root: working > child working",
      "root: working > child working",
    ]);
  });
});

describe("a chat that works in passes", () => {
  const between: Over = { passes: true };

  it("goes on between two of them, whether a step or a schedule woke it last", () => {
    expect(
      told(
        computer("Cloud", [
          chat("lead", between),
          chat("weekly", { ...between, last_active_at: ago(24 * 6) }),
          chat("finished"),
        ]),
      ),
    ).toEqual(["lead: working", "weekly: working"]);
  });

  it("is itself what it says when it asks or broke off", () => {
    expect(
      told(
        computer("Cloud", [
          chat("asks", { ...between, asks: "Which one?" }),
          chat("fell", { ...between, status: "error", stopped: "error" }),
        ]),
      ),
    ).toEqual(["asks: asks", "fell: stopped"]);
  });

  it("goes with the one that leads it, with those that have just finished there", () => {
    expect(
      told(
        computer("Cloud", [
          chat("lead", between),
          chat("a", by("lead", between)),
          chat("b", by("a", { ...between, last_active_at: ago(12) })),
          chat("done", by("lead", { last_active_at: ago(30) })),
          chat("long done", by("lead", { last_active_at: ago(60) })),
          chat("helper", by("lead", { helper: true })),
        ]),
      ),
    ).toEqual(["lead: working > a working, done done, b working"]);
  });

  it("one closed to agents keeps nobody at work", () => {
    const under = (over: Over) =>
      told(computer("Cloud", [chat("lead"), chat("a", by("lead", { ...between, ...over }))]));
    expect(under({})).toEqual(["lead: working > a working"]);
    expect(under({ agents_closed: true })).toEqual([]);
    // Handed to it: that is its work.
    expect(under({ handler_kind: "chat", handler_id: "lead" })).toEqual([
      "lead: working > a working",
    ]);
  });

  it("the one above has been silent for days: each stands for itself, with what it started", () => {
    const cloud = (over: Over = {}) =>
      told(
        computer("Cloud", [
          chat("old", { last_active_at: LONG }),
          chat("lead", by("old", { by_agent: false, ...between })),
          chat("other", by("old", between)),
          chat("worker", by("lead", { ...between, ...over })),
        ]),
      );
    expect(cloud()).toEqual(["lead: working > worker working", "other: working"]);
    // Work that runs now is led by the first one still.
    expect(cloud(WORKS)).toEqual([
      "old: working > lead working, other working, worker working",
    ]);
  });

  it("names the chat above on a computer that wasn't read, for those of one to go together", () => {
    const [place] = chatTree(
      [
        computer("Cloud", [
          chat("a", by("root", { ...between, parent: { thread_id: "root", computer_name: "Mac" } })),
        ]),
      ],
      NOW,
    ).values();
    expect(place).toMatchObject({ startedBy: { threadId: "root", computerName: "Mac" } });
  });
});

describe("the plan", () => {
  it("has one chat for the bot, with those it started and where the work is", () => {
    const { bots } = planPickup({
      now: NOW,
      existingBots: [],
      readings: [
        computer("Laptop", [
          chat("root", {
            worktree_path: "/home/ann/wt/menu",
            branch: "menu",
            pull_requests: [{ number: 7, title: "Menu", state: "open" }],
            last_messages: [
              { role: "assistant", text: "Two agents work on it." },
              { role: "user", text: "ok" },
            ] as unknown as NonNullable<Over["last_messages"]>,
          }),
        ]),
        computer("Cloud", [
          chat("worker", { ...WORKS, parent: { thread_id: "root", computer_name: "Laptop" } }),
        ]),
      ],
    });
    const chats = bots.flatMap((bot) => bot.chats);
    expect(chats).toHaveLength(1);
    expect(chats[0]).toMatchObject({
      threadId: "root",
      reason: "working",
      started: [{ threadId: "worker", computerName: "Cloud", title: "Chat worker" }],
      state: {
        folder: "/home/ann/wt/menu",
        branch: "menu",
        lastWords: "Two agents work on it.",
        pullRequests: ["#7 Menu (open)"],
      },
    });
  });
});
