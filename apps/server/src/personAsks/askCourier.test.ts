import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { makeAskCourier, type AskCourier, type OpenAskInput } from "./askCourier.ts";
import { makeFileAskRuns } from "./askRuns.ts";
import { makeFileAskStore, PERSON_ASKS_FILE, type AskRecord } from "./askStore.ts";
import { makePersonAsksClient, type AskCaller } from "./consoleClient.ts";
import { makeFakeConsole, until, type FakeConsole } from "./fakeConsole.testkit.ts";

let dir: string;
let console_: FakeConsole;
let caller: AskCaller | null;
const couriers: AskCourier[] = [];

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "person-asks-"));
  console_ = makeFakeConsole();
  caller = { token: "machine-token", computerId: 7 };
});

afterEach(async () => {
  for (const courier of couriers.splice(0)) courier.stop();
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
});

/** How long these tests let the courier wait for the console. */
const WAIT_MS = 1_999;

/**
 * Pauses between tries (backoff, a minute for Telegram) take a few
 * milliseconds here. Waiting for an answer is as long as asked: cut short it
 * would lose to a slow disk.
 */
const quickSleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(resolve, ms === WAIT_MS ? ms : Math.min(ms, 20));
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    });
  });

function start(options?: {
  readonly sleep?: typeof quickSleep;
  readonly caller?: () => Promise<AskCaller | null>;
}) {
  const decisions: Array<{ readonly key: string; readonly status: string }> = [];
  const log: string[] = [];
  const courier = makeAskCourier({
    client: makePersonAsksClient({
      fetchImpl: console_.fetch,
      baseUrl: () => "https://console.example",
    }),
    store: makeFileAskStore(dir),
    runs: makeFileAskRuns(dir),
    caller: options?.caller ?? (async () => caller),
    sleep: options?.sleep ?? quickSleep,
    log: (message, fields) => log.push(`${message} ${JSON.stringify(fields)}`),
  });
  courier.onDecision("tool", (ask: AskRecord, status) => decisions.push({ key: ask.key, status }));
  couriers.push(courier);
  return { courier, decisions, log };
}

const ask = (over: Partial<OpenAskInput> = {}): OpenAskInput => ({
  key: "bridge-1",
  source: "tool",
  kind: "approval",
  threadId: "thread-1",
  threadTitle: "Landing page",
  title: "Publish the site",
  detail: "landing.example",
  openPath: "/env-1/thread-1",
  parent: { computer_id: 3, thread_id: "parent-1" },
  sentByOwnBot: false,
  lang: "en",
  expiresAtMs: Date.now() + 24 * 3_600_000,
  call: null,
  ...over,
});

const open = async (courier: AskCourier, input: OpenAskInput) => {
  await courier.remember(input);
  await courier.send(input.key);
};

describe("askCourier", () => {
  it("files a request and says where the person can see it", async () => {
    const { courier } = start();
    await open(courier, ask());
    expect(await courier.reach("bridge-1", WAIT_MS)).toEqual({
      telegram: "sent",
      consoleUrl: "https://console.example/asks/ask-1",
    });
    expect(console_.asks[0]!.body).toMatchObject({
      kind: "approval",
      thread_id: "thread-1",
      thread_title: "Landing page",
      open_path: "/env-1/thread-1",
      parent: { computer_id: 3, thread_id: "parent-1" },
      title: "Publish the site",
      detail: "landing.example",
      sent_by_own_bot: false,
      lang: "en",
    });
    // Not the bridge's own id: that one opens the card on this computer.
    expect(console_.asks[0]!.body.request_id).not.toContain("bridge-1");
  });

  it("an answer given elsewhere comes back, and closing agrees with it", async () => {
    const { courier, decisions } = start();
    await open(courier, ask());
    await courier.reach("bridge-1", WAIT_MS);
    console_.decide("ask-1", "declined");
    await until(() => decisions.length > 0);
    expect(decisions).toEqual([{ key: "bridge-1", status: "declined" }]);
    expect(await courier.close("bridge-1", "allowed", { waitMs: WAIT_MS })).toBe("declined");
    expect(courier.list()).toEqual([]);
    expect(console_.calls.some((call) => call.endsWith("/settle"))).toBe(false);
  });

  it("an answer given here closes the request at the console", async () => {
    const { courier } = start();
    await open(courier, ask());
    await courier.reach("bridge-1", WAIT_MS);
    expect(await courier.close("bridge-1", "allowed", { waitMs: WAIT_MS })).toBe("allowed");
    expect(console_.asks[0]!.status).toBe("allowed");
    expect(courier.list()).toEqual([]);
  });

  it("declined here after an Allow elsewhere: the refusal wins", async () => {
    const { courier } = start();
    await open(courier, ask());
    await courier.reach("bridge-1", WAIT_MS);
    const entry = console_.asks[0]!;
    entry.status = "allowed"; // the long-poll hasn't said so yet
    entry.decidedBy = "console";
    expect(await courier.close("bridge-1", "declined", { waitMs: WAIT_MS })).toBe("declined");

    await open(courier, ask({ key: "bridge-2", title: "Second" }));
    await courier.reach("bridge-2", WAIT_MS);
    console_.decide("ask-2", "allowed");
    await until(() => courier.get("bridge-2")?.decision === "allowed");
    expect(await courier.close("bridge-2", "declined", { waitMs: WAIT_MS })).toBe("declined");
  });

  it("signed out while a request waits: no spinning, and it goes on after the sign-in", async () => {
    let looks = 0;
    const { courier, decisions } = start({
      caller: async () => {
        looks += 1;
        // A spin on promises alone would hang the test (and the daemon) for good.
        if (looks > 2_000) courier.stop();
        return caller;
      },
    });
    await open(courier, ask());
    await courier.reach("bridge-1", WAIT_MS);
    caller = null;
    looks = 0;
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(looks).toBeLessThan(50);
    caller = { token: "machine-token", computerId: 7 };
    console_.decide("ask-1", "allowed");
    await until(() => decisions.length === 1);
  });

  it("signed out over a restart: the request is looked up after the sign-in", async () => {
    const before = start();
    await open(before.courier, ask());
    await before.courier.reach("bridge-1", WAIT_MS);
    before.courier.stop();
    console_.decide("ask-1", "allowed", "console");
    caller = null;
    const after = start();
    await after.courier.leftovers();
    await after.courier.adopt("bridge-1");
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(after.decisions).toEqual([]);
    caller = { token: "machine-token", computerId: 7 };
    await until(() => after.decisions.length === 1);
    expect(after.decisions[0]!.status).toBe("allowed");
  });

  it("time is up and the console has an Allow by nobody known: it doesn't count", async () => {
    const { courier } = start();
    await open(courier, ask());
    await courier.reach("bridge-1", WAIT_MS);
    console_.asks[0]!.status = "allowed";
    console_.asks[0]!.decidedBy = "computer";
    expect(await courier.close("bridge-1", "expired", { waitMs: WAIT_MS })).toBe("expired");

    await open(courier, ask({ key: "bridge-2", title: "Second" }));
    await courier.reach("bridge-2", WAIT_MS);
    console_.asks[1]!.status = "allowed";
    console_.asks[1]!.decidedBy = "telegram";
    expect(await courier.close("bridge-2", "expired", { waitMs: WAIT_MS })).toBe("allowed");
  });

  const takes = () => console_.calls.filter((call) => call.endsWith("/take"));

  it("time is up here, allowed elsewhere just before: taken first, then it counts", async () => {
    const { courier, decisions } = start();
    await open(courier, ask());
    await courier.reach("bridge-1", WAIT_MS);
    console_.asks[0]!.status = "allowed"; // the long-poll hasn't brought it yet
    console_.asks[0]!.decidedBy = "telegram";
    expect(await courier.close("bridge-1", "expired", { waitMs: WAIT_MS })).toBe("allowed");
    expect(takes()).toHaveLength(1);
    expect(console_.asks[0]!.takenBy).not.toBeNull();
    expect(decisions).toEqual([]);
    expect(courier.list()).toEqual([]);
  });

  it("time is up here, and that Allow was used before: it doesn't count", async () => {
    const { courier } = start();
    await open(courier, ask());
    await courier.reach("bridge-1", WAIT_MS);
    console_.asks[0]!.status = "allowed";
    console_.asks[0]!.decidedBy = "telegram";
    console_.asks[0]!.takenBy = "somebody else";
    expect(await courier.close("bridge-1", "expired", { waitMs: WAIT_MS })).toBe("expired");
    expect(courier.inVain("bridge-1")).toBe("used");
  });

  /** A tool call that already answered "waiting": nobody holds for it. */
  const queued = (): OpenAskInput =>
    ask({
      call: {
        tool: "site_publish",
        title: "Publish the site",
        detail: "landing.example",
        sensitive: false,
        askerName: "Landing page",
        inboxItemId: null,
        replay: { tool: "site_publish", args: { path: "/site" }, cwd: "/work" },
        queued: true,
      },
    });
  const withNotices = (started: ReturnType<typeof start>) => {
    const notices: string[] = [];
    started.courier.onNotice((one, notice) => notices.push(`${one.key} ${notice}`));
    return { ...started, notices };
  };

  it("time is up with no network: an Allow found later runs nothing, and the chat hears of it", async () => {
    const { courier, decisions, notices } = withNotices(start());
    await open(courier, queued());
    await courier.reach("bridge-1", WAIT_MS);
    console_.online = false;
    console_.asks[0]!.status = "allowed";
    console_.asks[0]!.decidedBy = "telegram";
    expect(await courier.close("bridge-1", "expired", { waitMs: 30 })).toBe("expired");
    expect(courier.inVain("bridge-1")).toBeNull();
    expect(notices).toEqual([]);

    console_.online = true;
    await until(() => courier.list().length === 0);
    expect(notices).toEqual(["bridge-1 missed"]);
    expect(decisions).toEqual([]);
    expect(takes()).toEqual([]);
    // Used up unrun: the chat may ask anew, and this one must not run besides.
    expect(console_.asks[0]!.takenBy).toBe("settled");
  });

  it("time is up with no network and nobody had answered: no second message", async () => {
    const { courier, notices } = withNotices(start());
    await open(courier, queued());
    await courier.reach("bridge-1", WAIT_MS);
    console_.online = false;
    expect(await courier.close("bridge-1", "expired", { waitMs: 30 })).toBe("expired");
    console_.online = true;
    await until(() => courier.list().length === 0);
    expect(console_.asks[0]!.status).toBe("expired");
    expect(notices).toEqual([]);
  });

  it("the chat heard that the time was up, then a restart: only the late Allow is news", async () => {
    const before = start();
    await open(before.courier, queued());
    await before.courier.reach("bridge-1", WAIT_MS);
    console_.online = false;
    await before.courier.close("bridge-1", "expired", { waitMs: 30 });
    before.courier.stop();
    console_.asks[0]!.status = "allowed";
    console_.asks[0]!.decidedBy = "console";
    console_.online = true;

    const after = start();
    expect(await after.courier.leftovers()).toEqual([]);
    // Found out before anybody could tell the chat: kept until then.
    await until(() => after.courier.list().length === 0);
    expect(withNotices(after).notices).toEqual(["bridge-1 missed"]);
  });

  it("allowed in time, but the network goes before it is taken: said so, used up unrun", async () => {
    const real = console_.fetch;
    let asked = false;
    console_ = {
      ...console_,
      fetch: async (input, init) => {
        if (!input.endsWith("/take")) return real(input, init);
        asked = true;
        throw new TypeError("fetch failed");
      },
    };
    const { courier, decisions, notices } = withNotices(start());
    await open(courier, queued());
    await courier.reach("bridge-1", WAIT_MS);
    console_.decide("ask-1", "allowed");
    await until(() => asked);
    expect(await courier.close("bridge-1", "expired", { waitMs: 30 })).toBe("expired");
    expect(courier.inVain("bridge-1")).toBe("missed");
    await until(() => courier.list().length === 0);
    expect(console_.asks[0]!.takenBy).toBe("settled");
    expect(decisions).toEqual([]);
    // Whoever closed it says so; once is enough.
    expect(notices).toEqual([]);
  });

  it("closed twice while the Allow is being taken: nobody is left waiting", async () => {
    const door = heldTakes();
    const { courier } = start();
    await open(courier, queued());
    await courier.reach("bridge-1", WAIT_MS);
    console_.decide("ask-1", "allowed");
    await until(door.asked);
    const first = courier.close("bridge-1", "expired", { waitMs: 30 });
    const second = courier.close("bridge-1", "withdrawn", { waitMs: WAIT_MS });
    expect(await first).toBe("expired");
    door.open();
    expect(await second).toBe("withdrawn");
    await until(() => courier.list().length === 0);
  });

  for (const status of [404, 405]) {
    it(`the console doesn't know "take" (${status}): asked once, then it waits here only`, async () => {
      console_.noTake = status;
      const { courier, decisions, notices } = withNotices(start());
      await open(courier, queued());
      await courier.reach("bridge-1", WAIT_MS);
      console_.decide("ask-1", "allowed");
      await until(() => notices.length > 0);
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(notices).toEqual(["bridge-1 only_here"]);
      expect(takes()).toHaveLength(1);
      expect(console_.asks).toHaveLength(1);
      expect(decisions).toEqual([]);
      expect(await courier.reach("bridge-1", WAIT_MS)).toBeNull();
      // Their Allow on this computer is an answer like before.
      expect(await courier.close("bridge-1", "allowed", { waitMs: WAIT_MS })).toBe("allowed");
    });
  }

  /** Every `take` waits at the door until `open`; the console hears it only then. */
  const heldTakes = () => {
    const real = console_.fetch;
    let open = () => {};
    let seen = false;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    console_ = {
      ...console_,
      fetch: async (input, init) => {
        if (!String(input).endsWith("/take")) return real(input, init);
        seen = true;
        await gate;
        return real(input, init);
      },
    };
    return { open, asked: () => seen };
  };

  it("declined here while the Allow is being taken: the refusal wins", async () => {
    const door = heldTakes();
    const fake = console_;
    const { courier, decisions } = start();
    await open(courier, ask());
    await courier.reach("bridge-1", WAIT_MS);
    fake.decide("ask-1", "allowed");
    await until(door.asked);
    expect(await courier.close("bridge-1", "declined", { waitMs: WAIT_MS })).toBe("declined");
    door.open();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(decisions).toEqual([]);
    expect(courier.list()).toEqual([]);
    // Used up: a machine restored from before this moment can't run it.
    expect(console_.asks[0]!.takenBy).not.toBeNull();
  });

  it("time is up while the Allow is being taken: waits for it", async () => {
    const door = heldTakes();
    const { courier, decisions } = start();
    await open(courier, ask());
    await courier.reach("bridge-1", WAIT_MS);
    console_.decide("ask-1", "allowed");
    await until(door.asked);
    const closing = courier.close("bridge-1", "expired", { waitMs: WAIT_MS });
    door.open();
    expect(await closing).toBe("allowed");
    expect(decisions).toEqual([]);
  });

  it("used up, and the daemon restarts before the chat heard of it: still known as used", async () => {
    const first = start();
    await open(first.courier, ask());
    await first.courier.reach("bridge-1", WAIT_MS);
    const asked = console_.asks[0]!;
    asked.status = "allowed";
    asked.decidedBy = "telegram";
    asked.takenBy = "somebody else";
    first.courier.stop();
    const file = path.join(dir, PERSON_ASKS_FILE);
    const state = JSON.parse(await fs.readFile(file, "utf8")) as { asks: Array<object> };
    state.asks = state.asks.map((one) => ({ ...one, decision: "expired" }));
    await fs.writeFile(file, JSON.stringify(state));

    const second = start();
    expect(await second.courier.leftovers()).toHaveLength(1);
    await second.courier.adopt("bridge-1");
    await until(() => second.decisions.length > 0);
    expect(second.decisions).toEqual([{ key: "bridge-1", status: "expired" }]);
    expect(second.courier.inVain("bridge-1")).toBe("used");
  });

  it("409 on closing: the console's answer counts", async () => {
    // Never polls in time: the decision is only met by the settle call.
    const { courier, decisions } = start();
    await open(courier, ask({ kind: "approval" }));
    await courier.reach("bridge-1", WAIT_MS);
    const entry = console_.asks[0]!;
    entry.status = "declined"; // decided, the long-poll hasn't said so yet
    expect(await courier.close("bridge-1", "allowed", { waitMs: WAIT_MS })).toBe("declined");
    expect(decisions).toEqual([]);
  });

  it("closing before the filing came back still closes it at the console", async () => {
    const { courier } = start();
    console_.loseAnswers = true;
    await open(courier, ask());
    await until(() => console_.asks.length === 1);
    const closing = courier.close("bridge-1", "declined", { waitMs: WAIT_MS });
    console_.loseAnswers = false;
    expect(await closing).toBe("declined");
    await until(() => console_.asks[0]!.status === "declined");
    expect(console_.asks).toHaveLength(1);
  });

  it("the feature is off: one look, nothing filed, no log, the local answer counts", async () => {
    console_.enabled = false;
    const { courier, log } = start();
    expect(await courier.availability()).toBe("off");
    expect(await courier.availability()).toBe("off");
    expect(console_.calls).toEqual(["GET /api/v1/work/asks"]);
    await open(courier, ask());
    expect(await courier.reach("bridge-1", WAIT_MS)).toBeNull();
    expect(await courier.close("bridge-1", "allowed", { waitMs: WAIT_MS })).toBe("allowed");
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(console_.calls).toHaveLength(2);
    expect(log.join("\n")).not.toContain("Publish");
  });

  it("no sign-in: nothing leaves the computer", async () => {
    caller = null;
    const { courier } = start();
    expect(await courier.availability()).toBe("off");
    await open(courier, ask());
    expect(await courier.reach("bridge-1", WAIT_MS)).toBeNull();
    expect(await courier.close("bridge-1", "allowed", { waitMs: WAIT_MS })).toBe("allowed");
    expect(console_.calls).toEqual([]);
  });

  it("the network drops: the request waits here and is filed once it is back", async () => {
    console_.online = false;
    const { courier, decisions } = start();
    expect(await courier.availability()).toBe("unknown");
    await open(courier, ask());
    expect(await courier.reach("bridge-1", WAIT_MS)).toBeNull();
    console_.online = true;
    await until(() => console_.asks.length === 1);
    await until(() => courier.get("bridge-1")?.remote != null);
    // …and a drop while waiting for the answer is survived too.
    console_.online = false;
    await new Promise((resolve) => setTimeout(resolve, 80));
    console_.decide("ask-1", "allowed");
    console_.online = true;
    await until(() => decisions.length === 1);
    expect(decisions[0]!.status).toBe("allowed");
  });

  it("closed while offline: the local answer counts and the console hears it later", async () => {
    const { courier } = start();
    await open(courier, ask());
    await courier.reach("bridge-1", WAIT_MS);
    console_.online = false;
    expect(await courier.close("bridge-1", "allowed", { waitMs: 10 })).toBe("allowed");
    expect(console_.asks[0]!.status).toBe("pending");
    console_.online = true;
    await until(() => console_.asks[0]!.status === "allowed");
    await until(() => courier.list().length === 0);
  });

  it("too many open requests: stays here, filed when there is room", async () => {
    console_.tooMany = true;
    const { courier } = start();
    await open(courier, ask());
    expect(await courier.reach("bridge-1", WAIT_MS)).toBeNull();
    console_.tooMany = false;
    await until(() => console_.asks.length === 1);
  });

  it("another text under the same id gets an id of its own", async () => {
    const { courier } = start();
    await open(courier, ask());
    await courier.reach("bridge-1", WAIT_MS);
    const first = courier.get("bridge-1")!.requestId;
    // The console already keeps this id for something else.
    console_.asks[0] = {
      ...console_.asks[0]!,
      body: { ...console_.asks[0]!.body, title: "Other" },
    };
    await courier.adopt("bridge-1");
    await until(() => console_.asks.length === 2);
    expect(console_.asks[1]!.body.title).toBe("Publish the site");
    expect(console_.asks[1]!.body.request_id).not.toBe(first);
  });

  it("Telegram failed: tries again and then says it was sent", async () => {
    console_.telegram = "failed";
    const { courier } = start();
    await open(courier, ask());
    expect((await courier.reach("bridge-1", WAIT_MS))?.telegram).toBe("failed");
    console_.telegram = "sent";
    await until(() => courier.get("bridge-1")?.remote?.telegram === "sent");
    expect(console_.asks).toHaveLength(1);
  });

  it("a question answered in the chat is withdrawn at the console", async () => {
    const { courier } = start();
    await open(courier, ask({ kind: "question", title: "Which plan?" }));
    await courier.reach("bridge-1", WAIT_MS);
    expect(await courier.close("bridge-1", "allowed", { waitMs: WAIT_MS })).toBe("allowed");
    await until(() => console_.asks[0]!.status === "withdrawn");
  });

  it("the daemon restarts: the same request goes on, and an answer given meanwhile arrives", async () => {
    const before = start();
    await open(before.courier, ask());
    await before.courier.reach("bridge-1", WAIT_MS);
    before.courier.stop();
    console_.decide("ask-1", "allowed");

    const after = start();
    expect((await after.courier.leftovers()).map((one) => one.key)).toEqual(["bridge-1"]);
    await after.courier.adopt("bridge-1");
    await until(() => after.decisions.length === 1);
    expect(after.decisions).toEqual([{ key: "bridge-1", status: "allowed" }]);
    expect(console_.asks).toHaveLength(1);
    expect(await after.courier.close("bridge-1", "allowed", { waitMs: WAIT_MS })).toBe("allowed");
    expect(await after.courier.leftovers()).toEqual([]);
  });

  it("answered here right before a restart: the console still hears it", async () => {
    const before = start();
    await open(before.courier, ask());
    await before.courier.reach("bridge-1", WAIT_MS);
    console_.online = false;
    await before.courier.close("bridge-1", "declined", { waitMs: 1 });
    before.courier.stop();
    console_.online = true;
    const after = start();
    await until(() => console_.asks[0]!.status === "declined");
    expect(await after.courier.leftovers()).toEqual([]);
  });

  it("a restart in the middle of an allowed call: told once, never run again", async () => {
    const before = start();
    await open(before.courier, ask());
    await before.courier.reach("bridge-1", WAIT_MS);
    await before.courier.started("bridge-1");
    before.courier.stop();

    const after = start();
    expect(await after.courier.leftovers()).toEqual([]);
    expect(await after.courier.interrupted()).toMatchObject([
      { key: "bridge-1", threadId: "thread-1", title: "Publish the site" },
    ]);
    expect(await after.courier.interrupted()).toEqual([]);
    after.courier.stop();
    expect(await start().courier.interrupted()).toEqual([]);
  });

  it("signed in again (a new computer for the console): filed anew", async () => {
    const { courier, decisions } = start();
    await open(courier, ask());
    await courier.reach("bridge-1", WAIT_MS);
    caller = { token: "another-token", computerId: null };
    await until(() => console_.asks.length === 2);
    console_.decide("ask-2", "allowed");
    await until(() => decisions.length === 1);
  });

  it("the console withdrew it: it still waits here", async () => {
    const { courier, decisions } = start();
    await open(courier, ask());
    await courier.reach("bridge-1", WAIT_MS);
    console_.decide("ask-1", "withdrawn");
    await until(() => courier.get("bridge-1")?.remote === null);
    expect(decisions).toEqual([]);
    expect(await courier.close("bridge-1", "allowed", { waitMs: WAIT_MS })).toBe("allowed");
  });

  it("a cut text says so: the person must not take the visible part for all of it", async () => {
    const { courier } = start();
    await open(courier, ask({ detail: `echo ${"y".repeat(3_000)} && rm -rf /` }));
    await courier.reach("bridge-1", WAIT_MS);
    const { detail } = console_.asks[0]!.body;
    expect(detail.length).toBeLessThanOrEqual(1_500);
    expect(detail).toMatch(/…\n\[Cut: the full text is in the chat\.\]$/);
    await open(courier, ask({ key: "bridge-2", title: `Run ${"x".repeat(400)}`, lang: "ru" }));
    await courier.reach("bridge-2", WAIT_MS);
    expect(console_.asks[1]!.body.detail).toMatch(/^landing\.example\n\[Обрезано: /);
  });

  it("no secrets leave, long texts are cut, the file is the owner's only", async () => {
    const { courier } = start();
    await open(
      courier,
      ask({
        title: `Run\nexport ${"x".repeat(400)}`,
        detail: `curl -H "authorization: Bearer sk-ant-api03-${"a".repeat(60)}" ${"y".repeat(3_000)}`,
      }),
    );
    await courier.reach("bridge-1", WAIT_MS);
    const { title, detail } = console_.asks[0]!.body;
    expect(title).toHaveLength(200);
    expect(title).not.toContain("\n");
    expect(detail.length).toBeLessThanOrEqual(1_500);
    expect(detail).not.toContain("sk-ant-api03");
    const stat = await fs.stat(path.join(dir, PERSON_ASKS_FILE));
    expect(stat.mode & 0o077).toBe(0);
  });
});
