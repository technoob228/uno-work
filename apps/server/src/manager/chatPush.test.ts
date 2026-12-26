import type { ManagerRemoteChatStatus, OrchestrationCommandOrigin } from "@t3tools/contracts";
import { parseUnoWorkNote } from "@t3tools/shared/secretRequestCopy";
import { describe, expect, it } from "vitest";

import {
  decideTurnStart,
  dueBatches,
  EMPTY_PUSH_STATE,
  formatPushNotice,
  noticeFromProbe,
  noticeFromRemoteStatus,
  pruneWatches,
  PUSH_CHAT_TURN_CHARS,
  type PushNotice,
  type PushState,
  type PushWatch,
} from "./assistantPush.ts";
import {
  adoptableRemoteChats,
  awaitsChats,
  leadsRunningChats,
  dropReadNotices,
  noteWroteToStarter,
  reportedItself,
  settleChatWatch,
} from "./chatPush.ts";
import { applyChatRead } from "./chatReads.ts";

const T0 = "2026-12-21T10:00:00.000Z";
const at = (minutes: number) => new Date(Date.parse(T0) + minutes * 60_000).toISOString();
const ms = (minutes: number) => Date.parse(T0) + minutes * 60_000;

const local: PushWatch = {
  threadId: "child",
  assistantProjectId: "",
  conversationThreadId: "parent",
  via: null,
  since: T0,
  startedAt: T0,
  chat: true,
};
const remote: PushWatch = { ...local, remote: { boxId: 395, computerName: "uno-work" } };
const watching = (watch: PushWatch): PushState => ({ ...EMPTY_PUSH_STATE, watches: [watch] });

const done = (extra: Record<string, unknown> = {}) => ({
  state: "done",
  title: "Fix the build",
  lastMessage: "Done: tests pass.",
  updatedAt: at(4),
  turnId: "turn-1",
  ...extra,
});
const read = (
  watch: PushWatch,
  status: ReturnType<typeof done>,
  sentKeys: ReadonlyArray<string> = [],
) => noticeFromRemoteStatus({ watch, status, sentKeys: new Set(sentKeys), nowMs: ms(5) });

const settled = (status: "completed" | "error" | "interrupted", turnId: string, minutes: number) =>
  ({
    verdict: {
      settled: true,
      status,
      turn: {
        turnId,
        state: status,
        requestedAt: at(minutes),
        startedAt: at(minutes),
        completedAt: at(minutes + 1),
        assistantMessageId: null,
        checkpointStatus: null,
        checkpointFiles: [],
      },
      error: null,
    },
    reply: { id: "m", role: "assistant", text: "Done.", streaming: false, createdAt: at(minutes) },
    pendingRequest: null,
    pendingApprovals: [],
  }) as unknown as Parameters<typeof noticeFromProbe>[0]["probe"];

describe("which turns an ordinary chat hears about", () => {
  const thread = (id: string, spawnedByThreadId: string | null = null) => ({
    id,
    projectId: "project-shop",
    spawnedByThreadId,
  });
  const decide = (target: ReturnType<typeof thread>, origin?: OrchestrationCommandOrigin) =>
    decideTurnStart({
      target,
      origin,
      assistantOfToken: () => null,
      threadById: (id) => (id === "parent" ? thread("parent") : null),
    });
  const fromParent = { kind: "agent", threadId: "parent" } as OrchestrationCommandOrigin;

  it("a chat it started, not a peer", () => {
    expect(decide(thread("child", "parent"), fromParent)).toEqual({
      kind: "watch-chat",
      conversationThreadId: "parent",
    });
    expect(decide(thread("peer"), fromParent)).toEqual({ kind: "ignore" });
    expect(decide(thread("child", "parent"))).toEqual({ kind: "drop" });
  });
});

describe("one outcome, told once", () => {
  it("a finished chat ends the watch; the same outcome is never queued again", () => {
    const result = read(remote, done())!;
    expect(result.endsWatch).toBe(true);
    const state = settleChatWatch(watching(remote), remote, result, {
      nowMs: ms(5),
      silent: false,
    });
    expect(state.watches).toEqual([]);
    expect(state.outbox).toHaveLength(1);
    expect(read(remote, done(), state.sentKeys)).toBeNull();
  });

  it("a turn that left work running is told, and so is the turn that follows it", () => {
    const first = read(remote, done({ stillWorking: true }))!;
    expect(first.endsWatch).toBe(false);
    const state = settleChatWatch(watching(remote), remote, first, {
      nowMs: ms(5),
      silent: false,
    });
    expect(state.watches[0]?.toldAt).toBe(at(5));
    expect(read(remote, done({ stillWorking: true }), state.sentKeys)).toBeNull();
    const second = read(remote, done({ turnId: "turn-2" }), state.sentKeys)!;
    expect(second.endsWatch).toBe(true);
    expect(formatPushNotice([first.notice])).toContain("still runs there");
    expect(formatPushNotice([second.notice])).not.toContain("still runs there");
  });

  it("a failure is told and still watched: a plan limit resets, the chat goes on", () => {
    const failed = noticeFromProbe({
      watch: local,
      probe: settled("error", "turn-1", 1),
      title: "Tests",
      project: null,
      sentKeys: new Set(),
      nowMs: ms(3),
    })!;
    expect(failed.endsWatch).toBe(false);
    const state = settleChatWatch(watching(local), local, failed, { nowMs: ms(3), silent: false });
    const later = noticeFromProbe({
      watch: state.watches[0]!,
      probe: settled("completed", "turn-2", 60),
      title: "Tests",
      project: null,
      sentKeys: new Set(state.sentKeys),
      nowMs: ms(61),
    })!;
    expect(later.endsWatch).toBe(true);
    expect(later.notice.outcome).toBe("completed");
  });

  it("a chat that keeps waking itself is told once, and once more at its clean end", () => {
    let state = watching(remote);
    const see = (status: ReturnType<typeof done>, minutes: number) => {
      const watch = state.watches[0]!;
      const result = read(watch, status, state.sentKeys);
      if (result !== null) {
        state = settleChatWatch(state, watch, result, { nowMs: ms(minutes), silent: false });
      }
      return result;
    };
    for (let turn = 1; turn <= 5; turn += 1) {
      see(done({ turnId: `turn-${turn}`, stillWorking: true }), 5 + turn);
    }
    expect(state.outbox).toHaveLength(1);
    see(done({ turnId: "turn-6" }), 20);
    expect(state.outbox).toHaveLength(2);
    expect(state.watches).toEqual([]);
  });

  it("a server it left on: the answer can be taken now, and its end is told once", () => {
    const first = read(remote, done({ stillWorking: true }))!;
    expect(formatPushNotice([first.notice])).toContain("take it as the result and go on");
    const state = settleChatWatch(watching(remote), remote, first, {
      nowMs: ms(5),
      silent: false,
    });
    const over = read(state.watches[0]!, done(), state.sentKeys)!;
    expect(over.endsWatch).toBe(true);
    expect(over.notice.workEnded).toBe(true);
    expect(formatPushNotice([over.notice])).toContain("did nothing more");
    // Nothing had been left running: the same turn stays told.
    expect(read(remote, done(), [read(remote, done())!.notice.key])).toBeNull();
  });

  it("Claude's limit line is not the end: here and on another computer, the real one follows", () => {
    const line = "You've hit your limit · resets 3pm (Europe/Berlin)";
    const there = read(remote, done({ lastMessage: line }))!;
    const probe = settled("completed", "turn-1", 1);
    const here = noticeFromProbe({
      watch: local,
      probe: { ...probe, reply: { ...probe.reply!, text: line } },
      title: "Tests",
      project: null,
      sentKeys: new Set(),
      nowMs: ms(3),
    })!;
    for (const { endsWatch, notice } of [there, here]) {
      expect(endsWatch).toBe(false);
      expect(notice).toMatchObject({ outcome: "failed", planLimit: true, excerpt: null });
      expect(formatPushNotice([notice])).toContain("may go on by itself after the reset");
      expect(formatPushNotice([notice])).not.toContain("finished");
    }
    const state = settleChatWatch(watching(remote), remote, there, {
      nowMs: ms(5),
      silent: false,
    });
    const end = read(state.watches[0]!, done({ turnId: "turn-2" }), state.sentKeys)!;
    expect(end).toMatchObject({ endsWatch: true, notice: { outcome: "completed" } });
    // An older turn that ended on the line is not this ask's outcome.
    expect(
      noticeFromProbe({
        watch: { ...local, since: at(30) },
        probe: { ...probe, reply: { ...probe.reply!, text: line } },
        title: "Tests",
        project: null,
        sentKeys: new Set(),
        nowMs: ms(31),
      }),
    ).toBeNull();
  });

  it("a question keeps the outcome owed", () => {
    const asks = read(remote, done({ state: "waiting-for-you" }))!;
    const state = settleChatWatch(watching(remote), remote, asks, { nowMs: ms(5), silent: false });
    expect(state.watches[0]?.toldAt).toBeUndefined();
  });

  it("read with chat_status: nothing in the outbox, nothing later", () => {
    const result = read(remote, done())!;
    const queued = settleChatWatch(watching(remote), remote, result, {
      nowMs: ms(5),
      silent: false,
    });
    expect(
      dropReadNotices(queued, {
        threadId: "child",
        conversationThreadId: "parent",
        seenAt: at(5),
      }).outbox,
    ).toEqual([]);
    expect(
      dropReadNotices(queued, {
        threadId: "child",
        conversationThreadId: "someone",
        seenAt: at(5),
      }),
    ).toBe(queued);
    const silent = settleChatWatch(watching(remote), remote, result, {
      nowMs: ms(5),
      silent: true,
    });
    expect(silent.outbox).toEqual([]);
    expect(silent.watches).toEqual([]);
  });

  it("read with chat_status while the push looks too: the same end is not told, a later one is", () => {
    // The question went out at 5 min, the push noticed that end a moment later.
    const queued = (status: ReturnType<typeof done>, before = watching(remote)) =>
      settleChatWatch(
        before,
        before.watches[0]!,
        read(before.watches[0]!, status, before.sentKeys)!,
        {
          nowMs: ms(5),
          silent: false,
        },
      );
    const seen = (status: ReturnType<typeof done>) => ({
      threadId: "child",
      conversationThreadId: "parent",
      seen: { at: at(4.99), remoteStatus: status as unknown as ManagerRemoteChatStatus },
    });
    expect(queued(done()).outbox).toHaveLength(1);
    expect(applyChatRead(queued(done()), seen(done()), ms(5)).outbox).toEqual([]);
    // What it saw was the failure before: the turn that followed is news.
    const failed = seen(done({ state: "failed" }));
    expect(applyChatRead(queued(done({ turnId: "turn-2" })), failed, ms(5)).outbox).toHaveLength(1);
    // It saw the turn's end with work left running; that the work is over is news.
    const working = done({ stillWorking: true });
    const ended = queued(done(), { ...queued(working), outbox: [] });
    expect(ended.outbox[0]).toMatchObject({ workEnded: true });
    expect(applyChatRead(ended, seen(working), ms(5)).outbox).toHaveLength(1);
    expect(applyChatRead(ended, seen(done()), ms(5)).outbox).toEqual([]);
  });

  it("a chat that wrote to its starter right before it ended has reported itself", () => {
    const state = noteWroteToStarter(watching(local), { from: "child", to: "parent", at: at(9.8) });
    const turn = (from: number, to: number) => ({ requestedAt: at(from), completedAt: at(to) });
    expect(reportedItself(state.watches[0]!, turn(1, 10))).toBe(true);
    // "Started" a minute before the end, or a message in an earlier turn, is no report.
    expect(reportedItself(state.watches[0]!, turn(1, 11))).toBe(false);
    expect(reportedItself(state.watches[0]!, turn(9.9, 10))).toBe(false);
    expect(reportedItself(local, turn(1, 10))).toBe(false);
    expect(noteWroteToStarter(state, { from: "child", to: "peer", at: at(9) })).toBe(state);
  });
});

describe("how long, how often", () => {
  it("an owed outcome is waited for 7 days (a chat of ours outlives 12 h), what follows 2", () => {
    const day = 24 * 60;
    expect(pruneWatches(watching(remote), ms(6 * day)).watches).toHaveLength(1);
    expect(pruneWatches(watching(remote), ms(8 * day)).watches).toHaveLength(0);
    const told = { ...remote, toldAt: at(6 * day) };
    expect(pruneWatches(watching(told), ms(7.5 * day)).watches).toHaveLength(1);
    expect(pruneWatches(watching(told), ms(8.5 * day)).watches).toHaveLength(0);
  });

  it("two days are counted from the first outcome told, not the last", () => {
    const day = 24 * 60;
    let state = watching(local);
    for (const days of [0, 1, 1.9]) {
      const failed = noticeFromProbe({
        watch: state.watches[0]!,
        probe: settled("error", `turn-${days}`, days * day),
        title: "Tests",
        project: null,
        sentKeys: new Set(state.sentKeys),
        nowMs: ms(days * day),
      })!;
      state = settleChatWatch(state, state.watches[0]!, failed, {
        nowMs: ms(days * day),
        silent: false,
      });
    }
    expect(state.watches[0]?.toldAt).toBe(at(0));
    expect(pruneWatches(state, ms(2.1 * day)).watches).toEqual([]);
  });

  it("a chat waits for chats it started while their outcome is owed", () => {
    expect(awaitsChats(watching(local), "parent")).toBe(true);
    expect(awaitsChats(watching(local), "child")).toBe(false);
    expect(awaitsChats(watching({ ...local, toldAt: at(1) }), "parent")).toBe(false);
    // Told once that it goes on: its clean end is still to come.
    const goesOn = { ...local, toldAt: at(1), toldWorking: true as const };
    expect(awaitsChats(watching(goesOn), "parent")).toBe(false);
    expect(leadsRunningChats(watching(goesOn), "parent")).toBe(true);
    expect(leadsRunningChats(watching(goesOn), "child")).toBe(false);
    expect(leadsRunningChats(watching({ ...local, toldAt: at(1) }), "parent")).toBe(false);
  });
});

describe("chats started before this version", () => {
  const entry = (threadId: string, startedAt: string, extra: Record<string, unknown> = {}) => ({
    threadId,
    boxId: 395,
    computerName: "uno-work",
    title: threadId,
    assistantProjectId: "",
    conversationThreadId: "parent",
    startedAt,
    state: "running",
    lastMessage: null,
    checkedAt: null,
    ...extra,
  });

  it("the last day's unread ones are picked up; old, read and watched ones are not", () => {
    const now = ms(0);
    const ledger = [
      entry("fresh", at(-60)),
      entry("old", at(-25 * 60)),
      entry("read", at(-60), { checkedAt: at(-30), state: "running" }),
      entry("child", at(-60)),
    ];
    expect(
      adoptableRemoteChats(ledger, watching(remote), now).map((found) => found.threadId),
    ).toEqual(["fresh"]);
  });
});

describe("what is read", () => {
  it("the chat gets its own words, the person one quiet line", () => {
    const notice = read(remote, done())!.notice;
    const text = formatPushNotice([notice, { ...notice, threadId: "b", title: "Docs" }]);
    expect(text).toContain("2 chats you started have news.");
    expect(text).toContain("Done: tests pass.");
    expect(text).not.toContain("NO_REPLY");
    expect(text).not.toContain("Telegram");
    const line = parseUnoWorkNote(text);
    expect(line?.kind).toBe("work-update");
    expect(line?.text).toContain("«Fix the build» finished, after 5 min, on the computer uno-work");
    expect(line?.text).not.toContain("assistant");
  });

  it("a long answer keeps its end", () => {
    const text = formatPushNotice([
      read(remote, done({ lastMessage: `START ${"x".repeat(20_000)} THE END` }))!.notice,
    ]);
    expect(text).toContain("THE END");
    expect(text.length).toBeLessThan(6_000);
  });
});

describe("many outcomes at once", () => {
  const answered = (count: number, chars: number) =>
    Array.from({ length: count }, (_, index): PushNotice => {
      const watch: PushWatch = Object.assign({}, remote, { threadId: `child-${index}` });
      const status = done({ lastMessage: `ANSWER-${index} ${"x".repeat(chars)}` });
      return read(watch, status)!.notice;
    });

  it("one turn has a limit: past it a chat is named, with how to read it whole", () => {
    const text = formatPushNotice(answered(30, 10_000));
    expect(text.length).toBeLessThan(PUSH_CHAT_TURN_CHARS + 12_000);
    expect(text).toContain("ANSWER-0 ");
    expect(text).not.toContain("ANSWER-29 ");
    // Named all the same, each by the id it is read with.
    for (let index = 0; index < 30; index += 1) expect(text).toContain(`(threadId child-${index})`);
    expect(text).toContain("read each one you need with chat_status");
  });

  it("short ones all fit, and nothing is said of a limit", () => {
    const text = formatPushNotice(answered(20, 50));
    expect(text).toContain("ANSWER-19 ");
    expect(text).not.toContain("chat_status");
  });

  it("two hundred go in several turns, none lost", () => {
    const all = answered(200, 4_000);
    const told = new Set<string>();
    const left = () => {
      const outbox = all.filter((notice) => !told.has(notice.key));
      return dueBatches({ ...EMPTY_PUSH_STATE, outbox }, ms(60));
    };
    for (let turn = 0; turn < 4; turn += 1) {
      const { notices } = left()[0]!;
      expect(formatPushNotice(notices).length).toBeLessThan(45_000);
      for (const notice of notices) told.add(notice.key);
    }
    expect(told.size).toBe(200);
    expect(left()).toHaveLength(0);
  });
});
