import { describe, expect, it } from "vitest";

import {
  DEFAULT_HOME_WIDGETS,
  approvalQuestion,
  attentionThreads,
  canMarkHomeChatDone,
  greeting,
  homeThreadStatus,
  normalizeHomeWidgets,
  pickContinueItems,
  pickContinueThreads,
  recentHomeEntries,
  recentThreads,
  shortAgo,
  type HomeThread,
} from "./homeModel";

const NOW = Date.parse("2026-10-05T12:00:00Z");
const minutesAgo = (m: number) => new Date(NOW - m * 60_000).toISOString();

function thread(id: string, patch: Partial<HomeThread> = {}): HomeThread {
  return {
    id,
    environmentId: "env-1",
    projectId: "project-1",
    title: `Chat ${id}`,
    interactionMode: "default",
    session: null,
    createdAt: minutesAgo(600),
    archivedAt: null,
    pinnedAt: null,
    updatedAt: minutesAgo(300),
    latestTurn: null,
    branch: null,
    worktreePath: null,
    latestUserMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    ...patch,
  } as HomeThread;
}

const running = { status: "running" } as HomeThread["session"];
const doneTurn = (m: number) =>
  ({
    turnId: "t",
    state: "completed",
    requestedAt: minutesAgo(m + 1),
    startedAt: minutesAgo(m + 1),
    completedAt: minutesAgo(m),
    assistantMessageId: null,
  }) as unknown as HomeThread["latestTurn"];

describe("pickContinueThreads", () => {
  it("puts approvals, questions, working and unseen results first", () => {
    const threads = [
      thread("old", { updatedAt: minutesAgo(1) }),
      thread("done", { latestTurn: doneTurn(30), updatedAt: minutesAgo(30) }),
      thread("failed", {
        session: { status: "error" } as HomeThread["session"],
        updatedAt: minutesAgo(40),
      }),
      thread("working", { session: running, updatedAt: minutesAgo(50) }),
      thread("asks", { hasPendingUserInput: true, updatedAt: minutesAgo(90) }),
      thread("approve", { hasPendingApprovals: true, updatedAt: minutesAgo(200) }),
    ];
    expect(pickContinueThreads(threads, { now: NOW }).map((t) => t.id)).toEqual([
      "approve",
      "asks",
      "working",
    ]);
    expect(pickContinueThreads(threads, { now: NOW, limit: 6 }).map((t) => t.id)).toEqual([
      "approve",
      "asks",
      "working",
      "done",
      "failed",
      "old",
    ]);
  });

  it("fills up with the most recent chats and skips archived, Helper and snoozed ones", () => {
    const threads = [
      thread("a", { updatedAt: minutesAgo(10) }),
      thread("b", { updatedAt: minutesAgo(5) }),
      thread("archived", { updatedAt: minutesAgo(1), archivedAt: minutesAgo(1) }),
      thread("helper", { updatedAt: minutesAgo(1), projectId: "assistant-home" as never }),
      thread("snoozed", {
        updatedAt: minutesAgo(1),
        snoozedUntil: new Date(NOW + 60_000).toISOString(),
      }),
      thread("settled", { updatedAt: minutesAgo(2), settledOverride: "settled" }),
      thread("c", { updatedAt: minutesAgo(20) }),
    ];
    expect(pickContinueThreads(threads, { now: NOW }).map((t) => t.id)).toEqual(["b", "a", "c"]);
  });

  it("a result already looked at still waits for the person", () => {
    const seen = thread("seen", {
      latestTurn: doneTurn(30),
      lastVisitedAt: minutesAgo(10),
      updatedAt: minutesAgo(30),
    });
    const newer = thread("newer", { updatedAt: minutesAgo(20) });
    expect(pickContinueThreads([seen, newer], { now: NOW }).map((t) => t.id)).toEqual([
      "seen",
      "newer",
    ]);
  });
});

describe("Continue and settled / Inbox state", () => {
  const failed = (id: string, patch: Partial<HomeThread> = {}) =>
    thread(id, {
      session: { status: "error" } as HomeThread["session"],
      updatedAt: minutesAgo(5),
      ...patch,
    });

  it("a settled chat stays out, even failed or with an unseen result", () => {
    const threads = [
      failed("failed-settled", { settledOverride: "settled" }),
      thread("done-settled", {
        latestTurn: doneTurn(3),
        updatedAt: minutesAgo(3),
        settledOverride: "settled",
      }),
      thread("other", { updatedAt: minutesAgo(30) }),
    ];
    expect(pickContinueThreads(threads, { now: NOW }).map((t) => t.id)).toEqual(["other"]);
  });

  it("a settled chat that asks for an approval or an answer comes back", () => {
    const threads = [
      thread("approve", { hasPendingApprovals: true, settledOverride: "settled" }),
      thread("asks", { hasPendingUserInput: true, settledOverride: "settled" }),
    ];
    expect(pickContinueThreads(threads, { now: NOW }).map((t) => t.id)).toEqual([
      "approve",
      "asks",
    ]);
  });

  it("a chat snoozed in the Inbox stays out", () => {
    const threads = [failed("snoozed-in-inbox"), thread("other", { updatedAt: minutesAgo(30) })];
    const inbox = [
      {
        id: "i1",
        kind: "agent.error",
        updatedAt: minutesAgo(5),
        readAt: null,
        snoozedUntil: new Date(NOW + 3_600_000).toISOString(),
        open: { kind: "thread", threadId: "snoozed-in-inbox" },
      },
    ];
    expect(pickContinueItems(threads, inbox, { now: NOW }).map((c) => c.key)).toEqual([
      "chat:env-1:other",
    ]);
  });

  it("mixes unread app notifications in by urgency and time", () => {
    const note = (id: string, patch: Record<string, unknown> = {}) => ({
      id,
      kind: "app",
      updatedAt: minutesAgo(10),
      readAt: null,
      snoozedUntil: null,
      open: { kind: "app" },
      ...patch,
    });
    const threads = [
      thread("approve", { hasPendingApprovals: true, updatedAt: minutesAgo(200) }),
      failed("failed", { updatedAt: minutesAgo(20) }),
      thread("quiet", { updatedAt: minutesAgo(1) }),
    ];
    const inbox = [
      note("fresh", { updatedAt: minutesAgo(2) }),
      note("read", { readAt: minutesAgo(1) }),
      note("snoozed", { snoozedUntil: new Date(NOW + 60_000).toISOString() }),
      note("agent", { kind: "agent.done" }),
    ];
    expect(pickContinueItems(threads, inbox, { now: NOW }).map((c) => c.key)).toEqual([
      "chat:env-1:approve",
      "inbox:fresh",
      "chat:env-1:failed",
      "chat:env-1:quiet",
    ]);
    // Work 2.0: "In progress" has no chats that are simply there.
    expect(
      pickContinueItems(threads, inbox, { now: NOW, withoutQuiet: true }).map((c) => c.key),
    ).toEqual(["chat:env-1:approve", "inbox:fresh", "chat:env-1:failed"]);
    expect(pickContinueItems(threads, inbox, { now: NOW, limit: 2 })).toHaveLength(2);
  });
});

describe("attentionThreads", () => {
  it("lists approvals before questions, newest first", () => {
    const threads = [
      thread("q-new", { hasPendingUserInput: true, updatedAt: minutesAgo(1) }),
      thread("a-old", { hasPendingApprovals: true, updatedAt: minutesAgo(100) }),
      thread("a-new", { hasPendingApprovals: true, updatedAt: minutesAgo(5) }),
      thread("quiet", { updatedAt: minutesAgo(0) }),
      thread("archived", { hasPendingApprovals: true, archivedAt: minutesAgo(1) }),
    ];
    expect(attentionThreads(threads, NOW).map((t) => t.id)).toEqual(["a-new", "a-old", "q-new"]);
  });

  it("leaves out what a bot leads: it asks the person itself, unless they took over", () => {
    const handler = { threadId: "bot:shop", kind: "bot", botId: "shop", handedAt: minutesAgo(9) };
    const threads = [
      thread("led", { hasPendingApprovals: true, handler: handler as HomeThread["handler"] }),
      thread("mine", { hasPendingApprovals: true }),
      thread("paused", {
        hasPendingApprovals: true,
        updatedAt: minutesAgo(400),
        handler: { ...handler, pausedByHuman: true } as HomeThread["handler"],
      }),
    ];
    expect(attentionThreads(threads, NOW).map((t) => t.id)).toEqual(["mine", "paused"]);
    expect(recentThreads(threads, { now: NOW }).map((t) => t.id)).toEqual(["mine", "paused"]);
  });

  it("leaves out a question skipped for now, never an approval", () => {
    const threads = [
      thread("q", { hasPendingUserInput: true, updatedAt: minutesAgo(1) }),
      thread("a", { hasPendingApprovals: true, updatedAt: minutesAgo(5) }),
    ];
    const skipped = new Set(["env-1:q", "env-1:a"]);
    expect(attentionThreads(threads, NOW, skipped).map((t) => t.id)).toEqual(["a"]);
  });

  it("counts an agent's chat only while its agent is there or it called the person", () => {
    const session = (orchestrationStatus: string) =>
      ({ status: "closed", orchestrationStatus }) as unknown as HomeThread["session"];
    const threads = [
      // Night QA 18.12: six-week-old chats agents started, sessions stopped.
      thread("agent-stopped", {
        hasPendingApprovals: true,
        startedBy: "agent",
        spawnedByThreadId: "parent" as HomeThread["id"],
        session: session("stopped"),
        updatedAt: minutesAgo(1),
      }),
      thread("agent-no-session", { hasPendingUserInput: true, startedBy: "app", updatedAt: minutesAgo(2) }),
      thread("agent-live", {
        hasPendingApprovals: true,
        startedBy: "agent",
        session: session("running"),
        updatedAt: minutesAgo(3),
      }),
      thread("agent-called", {
        hasPendingUserInput: true,
        startedBy: "assistant",
        session: session("stopped"),
        personCalledAt: minutesAgo(10),
        updatedAt: minutesAgo(4),
      }),
      thread("mine-stopped", { hasPendingApprovals: true, session: session("stopped"), updatedAt: minutesAgo(5) }),
    ];
    expect(attentionThreads(threads, NOW).map((t) => t.id)).toEqual([
      "agent-live",
      "mine-stopped",
      "agent-called",
    ]);
  });
});

describe("recentThreads", () => {
  it("is newest first and capped", () => {
    const threads = [1, 2, 3, 4].map((n) => thread(`t${n}`, { updatedAt: minutesAgo(n) }));
    expect(recentThreads(threads, { now: NOW, limit: 2 }).map((t) => t.id)).toEqual(["t1", "t2"]);
  });
});

describe("words", () => {
  it("says the status plainly, like the sidebar reads it", () => {
    const label = (patch: Partial<HomeThread>) => homeThreadStatus(thread("x", patch))?.label;
    expect(label({ hasPendingApprovals: true })).toBe("Needs approval");
    expect(label({ hasPendingUserInput: true })).toBe("Asks you");
    expect(label({ session: running })).toBe("Working");
    expect(label({ session: { status: "error" } as HomeThread["session"] })).toBe("Failed");
    expect(label({ latestTurn: doneTurn(5) })).toBe("Ready");
    // Looking at it doesn't end it: a reply or Done does.
    expect(label({ latestTurn: doneTurn(5), lastVisitedAt: minutesAgo(1) })).toBe("Ready");
    expect(
      label({ latestTurn: doneTurn(5), settledOverride: "settled", settledAt: minutesAgo(1) }),
    ).toBeUndefined();
    expect(label({ latestTurn: doneTurn(5), latestUserMessageAt: minutesAgo(1) })).toBeUndefined();
  });

  it("says how long ago, short", () => {
    expect(shortAgo(NOW - 20_000, NOW)).toBe("now");
    expect(shortAgo(NOW - 12 * 60_000, NOW)).toBe("12 min");
    expect(shortAgo(NOW - 3 * 3_600_000, NOW)).toBe("3 h");
    expect(shortAgo(NOW - 30 * 3_600_000, NOW)).toBe("yesterday");
    expect(shortAgo(NOW - 80 * 3_600_000, NOW)).toBe("3 d");
    expect(shortAgo(0, NOW)).toBe("");
  });

  it("greets by the time of day", () => {
    expect(greeting(3)).toBe("Good night");
    expect(greeting(9)).toBe("Good morning");
    expect(greeting(14)).toBe("Good afternoon");
    expect(greeting(21)).toBe("Good evening");
  });
});

describe("0.0.81 widget list (read for the migration)", () => {
  it("cleans a stored layout", () => {
    expect(normalizeHomeWidgets(["apps", "nope", "apps", "cloud", 3])).toEqual(["apps", "cloud"]);
    expect(normalizeHomeWidgets([])).toEqual([]);
    expect(normalizeHomeWidgets("garbage")).toEqual([...DEFAULT_HOME_WIDGETS]);
    expect(normalizeHomeWidgets(null)).toEqual([...DEFAULT_HOME_WIDGETS]);
  });
});

describe("recentHomeEntries", () => {
  it("shows the latest visible entries first", () => {
    const entry = (name: string, m: number, hidden = false) => ({
      name,
      hidden,
      modifiedAt: minutesAgo(m),
    });
    const entries = [
      entry("old.txt", 100),
      entry(".cache", 1, true),
      entry(".bashrc", 2),
      entry("new.docx", 5),
      entry("Projects", 10),
      { name: "broken", hidden: false, modifiedAt: "nope" },
    ];
    expect(recentHomeEntries(entries, 3).map((e) => e.name)).toEqual([
      "new.docx",
      "Projects",
      "old.txt",
    ]);
  });
});

describe("approvalQuestion", () => {
  it("asks about the agent's own detail, on one line", () => {
    expect(approvalQuestion({ requestKind: "command", detail: "npm install\n--save" })).toEqual({
      lead: "Run",
      subject: "npm install",
    });
    expect(approvalQuestion({ requestKind: "other", detail: "webfetch https://x.dev" })).toEqual({
      lead: "Allow",
      subject: "webfetch https://x.dev",
    });
    expect(
      approvalQuestion({ requestKind: "command", detail: "x".repeat(200) }).subject,
    ).toHaveLength(80);
  });

  it("says what kind of thing it is when there's no detail", () => {
    expect(approvalQuestion({ requestKind: "file-change" })).toEqual({
      lead: "Change files",
      subject: null,
    });
    expect(approvalQuestion({ requestKind: "other", detail: "  " })).toEqual({
      lead: "Go on",
      subject: null,
    });
  });
});

describe("canMarkHomeChatDone", () => {
  it("hides Done on a chat that waits for an Allow or an answer", () => {
    expect(canMarkHomeChatDone(thread("a", { hasPendingApprovals: true }))).toBe(false);
    expect(canMarkHomeChatDone(thread("q", { hasPendingUserInput: true }))).toBe(false);
    expect(canMarkHomeChatDone(thread("r"))).toBe(true);
  });
});
