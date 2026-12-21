import type { OrchestrationCommandOrigin } from "@t3tools/contracts";
import { parseUnoWorkNote } from "@t3tools/shared/secretRequestCopy";
import { describe, expect, it } from "vitest";

import {
  decideTurnStart,
  EMPTY_PUSH_STATE,
  formatPushNotice,
  noticeFromProbe,
  noticeFromRemoteStatus,
  pruneWatches,
  type PushState,
  type PushWatch,
} from "./assistantPush.ts";
import {
  adoptableRemoteChats,
  awaitsChats,
  CHAT_REMOTE_RETRY_MAX_MS,
  dropReadNotices,
  isOldNews,
  noteWroteToStarter,
  remoteRetryMs,
  reportedItself,
  settleChatWatch,
} from "./chatPush.ts";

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
    expect(formatPushNotice([first.notice])).toContain("still running");
    expect(formatPushNotice([second.notice])).not.toContain("still running");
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
      dropReadNotices(queued, { threadId: "child", conversationThreadId: "parent" }).outbox,
    ).toEqual([]);
    expect(dropReadNotices(queued, { threadId: "child", conversationThreadId: "someone" })).toBe(
      queued,
    );
    const silent = settleChatWatch(watching(remote), remote, result, {
      nowMs: ms(5),
      silent: true,
    });
    expect(silent.outbox).toEqual([]);
    expect(silent.watches).toEqual([]);
  });

  it("a chat that wrote to its starter right before it ended has reported itself", () => {
    const state = noteWroteToStarter(watching(local), { from: "child", to: "parent", at: at(9) });
    const turn = (from: number, to: number) => ({ requestedAt: at(from), completedAt: at(to) });
    expect(reportedItself(state.watches[0]!, turn(1, 10))).toBe(true);
    // An interim question long before the end, or in an earlier turn, is no report.
    expect(reportedItself(state.watches[0]!, turn(1, 40))).toBe(false);
    expect(reportedItself(state.watches[0]!, turn(9.5, 10))).toBe(false);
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

  it("a computer that doesn't answer is asked more rarely, at most every 10 minutes", () => {
    expect(remoteRetryMs(10_000, 0)).toBe(10_000);
    expect(remoteRetryMs(10_000, 3)).toBe(80_000);
    expect(remoteRetryMs(180_000, 50)).toBe(CHAT_REMOTE_RETRY_MAX_MS);
  });

  it("a chat waits for chats it started while their outcome is owed", () => {
    expect(awaitsChats(watching(local), "parent")).toBe(true);
    expect(awaitsChats(watching(local), "child")).toBe(false);
    expect(awaitsChats(watching({ ...local, toldAt: at(1) }), "parent")).toBe(false);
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

  it("one that ended before its starter's latest turn is old news", () => {
    const adopted = { ...remote, adopted: true as const };
    expect(isOldNews(adopted, at(4), at(30))).toBe(true);
    expect(isOldNews(adopted, at(40), at(30))).toBe(false);
    expect(isOldNews(remote, at(4), at(30))).toBe(false);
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
