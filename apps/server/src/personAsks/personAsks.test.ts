/**
 * One request to the person, end to end on this computer: the card, the
 * Inbox, the messenger, the console, the answer from any of them — and a
 * daemon restart in between.
 */
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { APPROVAL_HOLD_MS, queuedApprovalMessage } from "../personApproval.ts";
import { makeFakeConsole, until, type FakeConsole } from "./fakeConsole.testkit.ts";
import { startDaemon, type TestDaemonInput } from "./testDaemon.testkit.ts";

let stateDir: string;
let fake: FakeConsole;
let running: Array<Awaited<ReturnType<typeof startDaemon>>> = [];

beforeEach(async () => {
  stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "person-asks-daemon-"));
  fake = makeFakeConsole();
});

afterEach(async () => {
  for (const daemon of running) await daemon.stop();
  running = [];
  await fs.rm(stateDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
});

const THREADS = {
  "thread-1": { title: "Landing page" },
};

async function daemon(over: Partial<TestDaemonInput> = {}) {
  const started = await startDaemon({ stateDir, console: fake, threads: THREADS, ...over });
  running.push(started);
  return started;
}

const filed = () => fake.asks.length > 0;
const settles = () => fake.calls.filter((call) => call.endsWith("/settle"));

describe("a request to the person, account-wide", () => {
  it("is filed, the agent says where it is, and an Allow elsewhere runs it once", async () => {
    const work = await daemon();
    const { outcome, late, place } = await work.ask();
    expect(outcome).toBe("queued");
    expect(fake.asks[0]!.body).toMatchObject({
      kind: "approval",
      title: "Publish the site",
      detail: "landing.example",
      thread_id: "thread-1",
      thread_title: "Landing page",
      open_path: "/env-1/thread-1",
      parent: null,
      sent_by_own_bot: false,
    });
    const text = queuedApprovalMessage("Publish the site", place);
    expect(text).toContain("They have it in Telegram");
    expect(text).toContain("https://console.example/asks/ask-1");
    expect(text).not.toContain("Inbox");
    // Uno's bot wrote to them; this computer only looked for a bot of their own.
    expect(work.sent.map((message) => message.ownBotOnly)).toEqual([true]);
    expect(await work.unread()).toHaveLength(1);

    fake.decide("ask-1", "allowed");
    await until(() => late.length > 0);
    expect(late).toEqual(["approved"]);
    expect(await work.unread()).toHaveLength(0);
    expect(settles()).toEqual([]);
    expect(work.asks.list()).toEqual([]);
  });

  it("an answer given here closes it at the console", async () => {
    const work = await daemon();
    const { late } = await work.ask();
    await work.allow(work.openRequestId());
    await until(() => late.length > 0);
    expect(late).toEqual(["approved"]);
    expect(fake.asks[0]!.status).toBe("allowed");
  });

  it("declined elsewhere a moment earlier: the local Allow does not run it", async () => {
    const work = await daemon();
    const { late } = await work.ask();
    fake.asks[0]!.status = "declined"; // the long-poll hasn't brought it yet
    await work.allow(work.openRequestId());
    await until(() => late.length > 0);
    expect(late).toEqual(["denied"]);
  });

  it("the person's own bot has it: Uno's bot is told to stay quiet", async () => {
    const work = await daemon({ messenger: "own-bot" });
    const { place } = await work.ask();
    expect(fake.asks[0]!.body.sent_by_own_bot).toBe(true);
    expect(work.sent).toHaveLength(1);
    expect(queuedApprovalMessage("Publish the site", place)).toContain("their Telegram bot");
    fake.decide("ask-1", "allowed");
    await until(() => work.retired.length > 0);
  });

  it("Telegram isn't linked at the console: this computer's messenger still tries", async () => {
    fake.telegram = "not_linked";
    const work = await daemon({ messenger: "shared-bot" });
    const { place } = await work.ask();
    expect(work.sent.map((message) => message.ownBotOnly ?? false)).toEqual([true, false]);
    expect(queuedApprovalMessage("Publish the site", place)).toContain("nothing was sent there");
  });

  it("a window is open: answered there at once, nothing leaves the computer", async () => {
    const work = await daemon({ windowOpen: true });
    const asking = work.ask({ onLate: undefined });
    await until(() => work.openRequestId() !== "");
    await work.allow(work.openRequestId());
    expect((await asking).outcome).toBe("approved");
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(fake.asks).toEqual([]);
    expect(work.sent).toEqual([]);
  });

  it("a window is open but nobody answers there: filed, and answered elsewhere", async () => {
    const work = await daemon({ windowOpen: true });
    const asking = work.ask({ onLate: undefined });
    await until(filed);
    await until(() => work.asks.list()[0]?.remote != null);
    fake.decide("ask-1", "allowed");
    expect((await asking).outcome).toBe("approved");
  });

  it("the parent is the chat the person talks to, here or on another computer", async () => {
    const work = await daemon({
      threads: {
        "thread-1": { title: "Build", spawnedByThreadId: "thread-2" },
        "thread-2": { title: "Plan", spawnedByThreadId: "thread-3" },
        "thread-3": { title: "Launch" },
      },
    });
    await work.ask();
    expect(fake.asks[0]!.body.parent).toEqual({ computer_id: 7, thread_id: "thread-3" });
  });

  it("the app itself does the step: an Allow from elsewhere is not offered", async () => {
    const work = await daemon();
    await work.ask({ clientAction: { kind: "site-unpublish", site: "landing" } as never });
    expect(fake.asks[0]!.body.kind).toBe("question");
  });
});

describe("without the feature nothing changes", () => {
  it("off for the account: the messenger as before, the same words, no filing", async () => {
    fake.enabled = false;
    const work = await daemon({ messenger: "shared-bot" });
    const { outcome, late, place } = await work.ask();
    expect(outcome).toBe("queued");
    expect(queuedApprovalMessage("Publish the site", place)).toBe(
      queuedApprovalMessage("Publish the site"),
    );
    await until(() => work.sent.length > 0);
    expect(work.sent).toHaveLength(1);
    expect(work.sent[0]!.ownBotOnly).toBeUndefined();
    expect(work.sent[0]!.textWithoutButtons).toContain("open Uno Work");
    await work.allow(work.openRequestId());
    await until(() => late.length > 0);
    expect(late).toEqual(["approved"]);
    // One look per ten minutes, however many requests.
    await work.ask({ title: "Second" });
    expect(fake.calls).toEqual(["GET /api/v1/work/asks"]);
  });

  it("an AI key is not a sign-in: no call at all", async () => {
    const work = await daemon({ uno: { apiKey: "unollm_abc" }, messenger: "shared-bot" });
    const { outcome } = await work.ask();
    expect(outcome).toBe("queued");
    await until(() => work.sent.length > 0);
    expect(fake.calls).toEqual([]);
  });

  it("no network: works here with the usual words, and the request is kept to be filed", async () => {
    fake.online = false;
    const work = await daemon();
    const { outcome, place } = await work.ask();
    expect(outcome).toBe("queued");
    expect(queuedApprovalMessage("Publish the site", place)).toBe(
      queuedApprovalMessage("Publish the site"),
    );
    expect(work.asks.list()[0]).toMatchObject({ remote: null, tried: true });
  });

  it("started from another computer: never 'in your Inbox'", async () => {
    fake.enabled = false;
    const { recordIncomingRemoteChat } = await import("../remoteComputers/remoteChatStore.ts");
    await recordIncomingRemoteChat(stateDir, {
      threadId: "thread-1",
      assistantName: "Uno",
      assistantProjectId: null,
      fromComputerName: "Laptop",
      fromBoxId: null,
      fromThreadId: "there-1",
      startedAt: new Date().toISOString(),
    });
    const work = await daemon();
    const { place } = await work.ask();
    expect(work.asks.list()[0]!.parent).toEqual({ computer_id: null, thread_id: "there-1" });
    const text = queuedApprovalMessage("Publish the site", place);
    expect(text).toContain('not on "Laptop"');
    expect(text).toContain("Don't say it is in their Inbox");
    expect(text).not.toContain("asked in Uno Work, their Inbox and messenger");
  });
});

describe("the daemon restarts while a request waits", () => {
  it("the same card, row and request; an Allow elsewhere runs the call once", async () => {
    const before = await daemon();
    await before.ask();
    const requestId = before.openRequestId();
    await before.stop();

    const after = await daemon();
    await after.restore();
    expect(after.openRequestId()).toBe(requestId);
    expect(await after.unread()).toHaveLength(1);
    await until(() => after.asks.list()[0]?.remote != null);
    expect(fake.asks).toHaveLength(1);

    fake.decide("ask-1", "allowed");
    await until(() => after.told.length > 0);
    expect(after.replayed).toEqual([
      { tool: "site_publish", args: { path: "/site" }, cwd: "/work" },
    ]);
    expect(after.told[0]!.text).toContain('allowed "Publish the site" and it ran');
    expect(after.told[0]!.text).toContain("published");
    expect(await after.unread()).toHaveLength(0);
    await after.stop();

    const third = await daemon();
    await third.restore();
    expect(third.told).toEqual([]);
    expect(third.replayed).toEqual([]);
  });

  it("answered while the daemon was down", async () => {
    const before = await daemon();
    await before.ask();
    await before.stop();
    fake.decide("ask-1", "declined");
    const after = await daemon();
    await after.restore();
    await until(() => after.told.length > 0);
    expect(after.told[0]!.text).toContain('declined "Publish the site"');
    expect(after.replayed).toEqual([]);
  });

  it("works without the feature too: the card comes back, the local Allow runs it", async () => {
    fake.enabled = false;
    const before = await daemon();
    await before.ask();
    await before.stop();
    const after = await daemon();
    await after.restore();
    await after.allow(after.openRequestId());
    await until(() => after.told.length > 0);
    expect(after.replayed).toHaveLength(1);
  });

  it("the call would do something else now: not run, and the chat is told", async () => {
    const before = await daemon();
    await before.ask();
    await before.stop();
    const after = await daemon({ replay: () => ({ kind: "changed" }) });
    await after.restore();
    await after.allow(after.openRequestId());
    await until(() => after.told.length > 0);
    expect(after.told[0]!.text).toContain("would do something else");
  });

  it("can't be run again: taken back everywhere, and the chat is told", async () => {
    const before = await daemon();
    await before.ask({ replay: null });
    await before.stop();
    const after = await daemon();
    await after.restore();
    expect(after.told).toHaveLength(1);
    expect(after.told[0]!.text).toContain("taken back and nothing was done");
    expect(await after.unread()).toHaveLength(0);
    await until(() => fake.asks[0]!.status === "withdrawn");
    expect(after.openRequestId()).toBe("");
  });

  it("allowed and running when the daemon died: never run again, the chat is told", async () => {
    const before = await daemon();
    let started = false;
    await before.ask({
      onLate: () =>
        Effect.sync(() => {
          started = true;
        }).pipe(Effect.andThen(Effect.never)),
    });
    await before.allow(before.openRequestId());
    await until(() => started);
    // Killed: the finalizers of the call never run.
    const state = await fs.readFile(path.join(stateDir, "person-asks.json"), "utf8");
    await before.stop();
    await fs.writeFile(path.join(stateDir, "person-asks.json"), state);

    const after = await daemon();
    await after.restore();
    expect(after.replayed).toEqual([]);
    expect(after.told[0]!.text).toContain("restarted while it was running");
  });

  it("the chat is archived meanwhile: taken back", async () => {
    const before = await daemon();
    await before.ask();
    await before.stop();
    const after = await daemon({
      threads: { "thread-1": { title: "Landing page", archivedAt: "2026-01-01T00:00:00Z" } },
    });
    await after.restore();
    await until(() => fake.asks[0]!.status === "withdrawn");
    expect(after.openRequestId()).toBe("");
  });
});

describe("what a chat's harness asks", () => {
  const approval = (requestId: string) => ({
    threadId: "thread-1",
    activity: {
      kind: "approval.requested",
      summary: "Command approval requested",
      payload: { requestId, requestKind: "command", detail: "rm -rf build" },
    },
  });

  it("is filed, and the answer from elsewhere goes to the harness", async () => {
    const work = await daemon();
    await work.publish("thread.activity-appended", approval("req-1"));
    await until(() => work.asks.list()[0]?.remote != null);
    expect(fake.asks[0]!.body).toMatchObject({
      kind: "approval",
      title: "Run a command",
      detail: "rm -rf build",
    });
    fake.decide("ask-1", "allowed");
    await until(() => work.commands.length > 0);
    expect(work.commands[0]!.command).toMatchObject({
      type: "thread.approval.respond",
      threadId: "thread-1",
      requestId: "req-1",
      decision: "accept",
    });
    expect(work.commands[0]!.origin).toMatchObject({ kind: "system", component: "person-asks" });
    await work.publish("thread.approval-response-requested", {
      threadId: "thread-1",
      requestId: "req-1",
      decision: "accept",
    });
    expect(work.asks.list()).toEqual([]);
  });

  it("answered in the chat: closed at the console with the same answer", async () => {
    const work = await daemon();
    await work.publish("thread.activity-appended", approval("req-1"));
    await until(() => work.asks.list()[0]?.remote != null);
    await work.publish("thread.approval-response-requested", {
      threadId: "thread-1",
      requestId: "req-1",
      decision: "decline",
    });
    await until(() => fake.asks[0]!.status === "declined");
    expect(work.commands).toEqual([]);
  });

  it("a question has no Allow; it closes when the chat gets its answer", async () => {
    const work = await daemon();
    await work.publish("thread.activity-appended", {
      threadId: "thread-1",
      activity: {
        kind: "user-input.requested",
        summary: "Question",
        payload: {
          requestId: "q-1",
          questions: [
            {
              header: "Color",
              question: "Which color?",
              options: [{ label: "Red" }, { label: "Blue" }],
            },
          ],
        },
      },
    });
    await until(() => work.asks.list()[0]?.remote != null);
    expect(fake.asks[0]!.body).toMatchObject({
      kind: "question",
      title: "Which color?",
      detail: "Red / Blue",
    });
    await work.publish("thread.user-input-response-requested", {
      threadId: "thread-1",
      requestId: "q-1",
      answers: {},
    });
    await until(() => fake.asks[0]!.status === "withdrawn");
  });

  it("the turn ends, or the daemon restarts: nothing keeps waiting for a dead turn", async () => {
    const work = await daemon();
    await work.publish("thread.activity-appended", approval("req-1"));
    await until(() => work.asks.list()[0]?.remote != null);
    await work.publish("thread.session-set", {
      threadId: "thread-1",
      session: { status: "interrupted", activeTurnId: null, lastError: null },
    });
    await until(() => fake.asks[0]!.status === "withdrawn");

    await work.publish("thread.activity-appended", approval("req-2"));
    await until(() => work.asks.list()[0]?.remote != null);
    await work.stop();
    await daemon();
    await until(() => fake.asks[1]!.status === "withdrawn");
  });

  it("off for the account: nothing is kept or sent", async () => {
    fake.enabled = false;
    const work = await daemon();
    await work.publish("thread.activity-appended", approval("req-1"));
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(work.asks.list()).toEqual([]);
    expect(fake.calls).toEqual(["GET /api/v1/work/asks"]);
  });
});

it("a request waits a day", () => {
  expect(APPROVAL_HOLD_MS).toBe(24 * 60 * 60 * 1_000);
});
