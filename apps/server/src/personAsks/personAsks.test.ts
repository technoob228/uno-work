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
import { PERSON_ASK_RUNS_FILE } from "./askRuns.ts";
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
const asksFile = () => path.join(stateDir, "person-asks.json");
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

  it("allowed elsewhere, then declined here before that arrived: nothing runs", async () => {
    const work = await daemon();
    const { late } = await work.ask();
    fake.asks[0]!.status = "allowed"; // the long-poll hasn't brought it yet
    fake.asks[0]!.decidedBy = "console";
    await work.decline(work.openRequestId());
    await until(() => late.length > 0);
    expect(late).toEqual(["denied"]);
  });

  it("the run can't be written down: not run, or a restart could run it twice", async () => {
    const work = await daemon();
    const { late } = await work.ask();
    await fs.mkdir(path.join(stateDir, PERSON_ASK_RUNS_FILE));
    fake.decide("ask-1", "allowed");
    await until(() => late.length > 0);
    expect(late).toEqual(["not_saved"]);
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

describe("the chat is stopped while its call waits", () => {
  it("before the request left: it never does, and the card is gone", async () => {
    const work = await daemon({ windowOpen: true, answerHereFirstMs: 60 });
    const stop = new AbortController();
    const asking = work.ask({}, stop.signal).catch(() => "stopped");
    await until(() => work.openRequestId() !== "");
    const requestId = work.openRequestId();
    stop.abort();
    expect(await asking).toBe("stopped");
    await until(() => work.openRequestId() === "");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(fake.asks).toEqual([]);
    expect(await work.allow(requestId)).toBe(false);
    expect(await work.unread()).toHaveLength(0);
  });

  it("after it left: withdrawn everywhere, and nobody wakes the stopped chat", async () => {
    const work = await daemon({ windowOpen: true });
    const stop = new AbortController();
    const late: string[] = [];
    const onLate = (outcome: string) => Effect.sync(() => void late.push(outcome));
    const asking = work.ask({ onLate }, stop.signal).catch(() => "stopped");
    await until(() => work.asks.list()[0]?.remote != null);
    stop.abort();
    expect(await asking).toBe("stopped");
    await until(() => fake.asks[0]!.status === "withdrawn");
    await until(() => work.openRequestId() === "");
    expect(late).toEqual([]);
  });

  it("the harness keeps the call open after Stop: taken back all the same", async () => {
    const work = await daemon({ windowOpen: true });
    const asking = work.ask();
    await until(() => work.asks.list()[0]?.remote != null);
    await work.publish("thread.turn-interrupt-requested", { threadId: "thread-1" });
    await until(() => fake.asks[0]!.status === "withdrawn");
    expect((await asking).outcome).toBe("timeout");
  });

  it("a request whose turn is over stays: Stop is about the turn", async () => {
    const work = await daemon();
    const { outcome } = await work.ask();
    expect(outcome).toBe("queued");
    await work.publish("thread.turn-interrupt-requested", { threadId: "thread-1" });
    expect(fake.asks[0]!.status).toBe("pending");
    expect(work.openRequestId()).not.toBe("");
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

  it("without the feature a call's arguments never touch the disk: the chat hears it is over", async () => {
    fake.enabled = false;
    const before = await daemon();
    await before.ask();
    expect(await fs.readFile(asksFile(), "utf8")).not.toContain("/site");
    await before.stop();
    const after = await daemon();
    await after.restore();
    expect(after.openRequestId()).toBe("");
    expect(after.told[0]!.text).toContain("taken back and nothing was done");
    expect(after.replayed).toEqual([]);
  });

  it("the file went back to before the run: an Allow already used does not run it again", async () => {
    const before = await daemon();
    const { late } = await before.ask();
    const old = await fs.readFile(asksFile(), "utf8");
    fake.decide("ask-1", "allowed");
    await until(() => late.length > 0);
    await until(() => before.asks.list().length === 0);
    await before.stop();
    await fs.writeFile(asksFile(), old);

    const after = await daemon();
    await after.restore();
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(after.replayed).toEqual([]);
    expect(after.openRequestId()).toBe("");
  });

  /** The whole state folder as it is now; put back, it is the machine from a snapshot. */
  const snapshot = async () => {
    const copy = await fs.mkdtemp(path.join(os.tmpdir(), "person-asks-snapshot-"));
    await fs.cp(stateDir, copy, { recursive: true });
    return async (into = stateDir) => {
      await fs.rm(into, { recursive: true, force: true });
      await fs.cp(copy, into, { recursive: true });
      await fs.rm(copy, { recursive: true, force: true });
    };
  };
  const takes = () => fake.calls.filter((call) => call.endsWith("/take"));

  it("restored from a snapshot made before the answer: the person's Allow runs nothing again", async () => {
    fake = makeFakeConsole({ pollMs: 1_200 });
    const before = await daemon();
    const { late } = await before.ask();
    const restore = await snapshot();
    fake.decide("ask-1", "allowed");
    await until(() => late.length > 0);
    expect(late).toEqual(["approved"]);
    await before.stop();
    await restore();

    const after = await daemon();
    await after.restore();
    await until(() => after.told.length > 0);
    expect(after.replayed).toEqual([]);
    expect(after.told[0]!.text).toContain("may be done or not");
    expect(after.openRequestId()).toBe("");
    expect(await after.unread()).toHaveLength(0);
    // The request is over: nobody is asked about it once more.
    expect(fake.asks).toHaveLength(1);
  });

  it("allowed elsewhere but declined here, then restored: the refusal still holds", async () => {
    fake = makeFakeConsole({ pollMs: 1_200 });
    const before = await daemon();
    const { late } = await before.ask();
    const restore = await snapshot();
    fake.asks[0]!.status = "allowed"; // the long-poll hasn't brought it yet
    fake.asks[0]!.decidedBy = "telegram";
    await before.decline(before.openRequestId());
    await until(() => late.length > 0);
    expect(late).toEqual(["denied"]);
    await before.stop();
    await restore();

    const after = await daemon();
    await after.restore();
    await until(() => after.told.length > 0);
    expect(after.replayed).toEqual([]);
  });

  it("a copy of the machine next to it, with its own token: asks for itself, gets no answer", async () => {
    fake = makeFakeConsole({ pollMs: 1_200 });
    const work = await daemon();
    const { late } = await work.ask();
    const beside = `${stateDir}-copy`;
    await (
      await snapshot()
    )(beside);
    const copy = await daemon({
      stateDir: beside,
      uno: { boxToken: "copy-token", boxId: 8 },
    });
    await copy.restore();
    await until(() => fake.asks.length === 2);
    await until(() => copy.asks.list()[0]?.remote?.id === "ask-2");
    fake.decide("ask-1", "allowed");
    await until(() => late.length > 0);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(copy.replayed).toEqual([]);
    expect(copy.openRequestId()).not.toBe("");
    expect(fake.asks[1]!.status).toBe("pending");
    await copy.stop();
    await fs.rm(beside, { recursive: true, force: true });
  });

  it("a copy that still has the first machine's token: one of the two runs it", async () => {
    fake = makeFakeConsole({ pollMs: 1_200 });
    const work = await daemon();
    const { late } = await work.ask();
    const beside = `${stateDir}-copy`;
    await (
      await snapshot()
    )(beside);
    const copy = await daemon({ stateDir: beside });
    await copy.restore();
    await until(() => copy.asks.list()[0]?.remote?.id === "ask-1");
    fake.decide("ask-1", "allowed");
    await until(() => late.length > 0 && copy.told.length > 0);
    const ran = late.filter((outcome) => outcome === "approved").length + copy.replayed.length;
    expect(ran).toBe(1);
    expect(fake.asks).toHaveLength(1);
    await copy.stop();
    await fs.rm(beside, { recursive: true, force: true });
  });

  it("the console's answer to the take is lost: asked again, and it runs once", async () => {
    fake = makeFakeConsole({ pollMs: 1_200 });
    fake.loseTakes = 1;
    const work = await daemon();
    const { late } = await work.ask();
    fake.decide("ask-1", "allowed");
    await until(() => late.length > 0, 4_000);
    expect(late).toEqual(["approved"]);
    expect(takes()).toHaveLength(2);
  });

  it("the daemon dies between the answer and its use: the answer is not lost", async () => {
    fake = makeFakeConsole({ pollMs: 1_200 });
    const before = await daemon();
    await before.ask();
    let onDisk: unknown = null;
    const real = fake.fetch;
    // Dead right at the take: it never reaches the console.
    const dying: FakeConsole = {
      ...fake,
      fetch: async (input, init) => {
        if (String(input).endsWith("/take")) {
          onDisk = JSON.parse(await fs.readFile(asksFile(), "utf8"));
          return new Promise(() => undefined);
        }
        return real(input, init);
      },
    };
    await before.stop();
    const between = await daemon({ console: dying });
    await between.restore();
    fake.decide("ask-1", "allowed");
    await until(() => onDisk !== null);
    // Written down before the console is told that it got here.
    expect(onDisk).toMatchObject({ asks: [{ decision: "allowed" }] });
    expect(between.replayed).toEqual([]);
    await between.stop();

    const after = await daemon();
    await after.restore();
    await until(() => after.told.length > 0);
    expect(after.replayed).toHaveLength(1);
    expect(after.told[0]!.text).toContain("and it ran");
  });

  /** The time is up with no network, and the daemon dies while it still waits for one. */
  const diesAtTheDeadline = async () => {
    fake = makeFakeConsole({ pollMs: 1_200 });
    const before = await daemon();
    const { late } = await before.ask();
    fake.online = false;
    await Effect.runPromise(
      before.bridge.expireToolApproval({ requestId: before.openRequestId() }),
    );
    await until(() => before.asks.list()[0]?.settle === "expired");
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(late).toEqual([]);
    await before.stop();
    fake.online = true;
  };

  it("dies at the deadline, and nobody had answered: the chat hears just that", async () => {
    await diesAtTheDeadline();
    fake.asks[0]!.status = "expired";
    fake.asks[0]!.decidedBy = "system";

    const after = await daemon();
    await after.restore();
    await until(() => after.told.length > 0);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(after.told).toHaveLength(1);
    expect(after.told[0]!.text).toContain('No answer to "Publish the site"');
    expect(after.told[0]!.text).not.toContain("allowed");
    expect(after.replayed).toEqual([]);
    await after.stop();

    const third = await daemon();
    await third.restore();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(third.told).toEqual([]);
  });

  it("dies at the deadline, but the person had allowed it in time: runs once", async () => {
    await diesAtTheDeadline();
    fake.asks[0]!.status = "allowed";
    fake.asks[0]!.decidedBy = "telegram";

    const after = await daemon();
    await after.restore();
    await until(() => after.told.length > 0);
    expect(after.replayed).toHaveLength(1);
    expect(after.told.map((one) => one.text)).toEqual([expect.stringContaining("and it ran")]);
  });

  it("the time is up and the Allow comes at the last look: the run is written down", async () => {
    fake = makeFakeConsole({ pollMs: 1_200 });
    const work = await daemon();
    let onDisk = "";
    const late: string[] = [];
    await work.ask({
      onLate: (outcome) =>
        Effect.promise(async () => {
          onDisk = await fs.readFile(path.join(stateDir, PERSON_ASK_RUNS_FILE), "utf8");
          late.push(outcome);
        }),
    });
    fake.asks[0]!.status = "allowed"; // the long-poll hasn't brought it yet
    fake.asks[0]!.decidedBy = "telegram";
    await Effect.runPromise(work.bridge.expireToolApproval({ requestId: work.openRequestId() }));
    await until(() => late.length > 0);
    expect(late).toEqual(["approved"]);
    expect(onDisk).toContain('"started"');
    expect(onDisk).not.toContain('"finished"');
    await until(() => work.asks.list().length === 0);
  });

  it("the console can't give the Allow out: the chat says where to press, and that works", async () => {
    fake = makeFakeConsole({ pollMs: 1_200 });
    fake.noTake = 404;
    const work = await daemon();
    await work.restore();
    const { late } = await work.ask();
    fake.decide("ask-1", "allowed");
    await until(() => work.told.length > 0);
    expect(work.told[0]!.text).toContain("still waits for their Allow on this computer");
    expect(late).toEqual([]);
    expect(await work.unread()).toHaveLength(1);
    await work.allow(work.openRequestId());
    await until(() => late.length > 0);
    expect(late).toEqual(["approved"]);
    expect(work.told).toHaveLength(1);
  });

  it("this computer's own earlier Allow is no consent: not run, the chat is told to check", async () => {
    const before = await daemon();
    const { late } = await before.ask();
    const old = await fs.readFile(asksFile(), "utf8");
    await before.allow(before.openRequestId());
    await until(() => late.length > 0);
    await until(() => fake.asks[0]!.status === "allowed");
    await before.stop();
    // The whole folder went back: no trace of the run is left here.
    await fs.rm(path.join(stateDir, PERSON_ASK_RUNS_FILE), { force: true });
    await fs.writeFile(asksFile(), old);

    const after = await daemon();
    await after.restore();
    await until(() => after.told.length > 0);
    expect(after.replayed).toEqual([]);
    expect(after.told[0]!.text).toContain("may be done or not");
    expect(after.openRequestId()).toBe("");
  });

  it("the console doesn't say who allowed it: asked again under a new id", async () => {
    fake.saysWho = false;
    const before = await daemon();
    await before.ask();
    await before.stop();
    fake.decide("ask-1", "allowed");
    const after = await daemon();
    await after.restore();
    await until(() => fake.asks.length === 2);
    expect(after.replayed).toEqual([]);
    expect(fake.asks[1]!.body.title).toBe("Publish the site");
    expect(fake.asks[1]!.body.request_id).not.toBe(fake.asks[0]!.body.request_id);
    fake.saysWho = true;
    await until(() => after.asks.list()[0]?.remote?.id === "ask-2");
    fake.decide("ask-2", "allowed");
    await until(() => after.told.length > 0);
    expect(after.replayed).toHaveLength(1);
  });

  it("'allowed' in the file alone is no consent: the console has to say so", async () => {
    fake = makeFakeConsole({ pollMs: 1_200 });
    const before = await daemon();
    await before.ask();
    await before.stop();
    const state = JSON.parse(await fs.readFile(asksFile(), "utf8"));
    state.asks[0].decision = "allowed";
    await fs.writeFile(asksFile(), JSON.stringify(state));

    const after = await daemon();
    await after.restore();
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(after.replayed).toEqual([]);
    expect(after.openRequestId()).not.toBe("");
    fake.decide("ask-1", "allowed", "console");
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
    await before.stop();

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
