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

/** Long pauses (backoff, a minute for Telegram) take a few milliseconds here. */
const quickSleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(resolve, Math.min(ms, 20));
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
    expect(await courier.reach("bridge-1", 1_000)).toEqual({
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
    await courier.reach("bridge-1", 1_000);
    console_.decide("ask-1", "declined");
    await until(() => decisions.length > 0);
    expect(decisions).toEqual([{ key: "bridge-1", status: "declined" }]);
    expect(await courier.close("bridge-1", "allowed")).toBe("declined");
    expect(courier.list()).toEqual([]);
    expect(console_.calls.some((call) => call.endsWith("/settle"))).toBe(false);
  });

  it("an answer given here closes the request at the console", async () => {
    const { courier } = start();
    await open(courier, ask());
    await courier.reach("bridge-1", 1_000);
    expect(await courier.close("bridge-1", "allowed")).toBe("allowed");
    expect(console_.asks[0]!.status).toBe("allowed");
    expect(courier.list()).toEqual([]);
  });

  it("declined here after an Allow elsewhere: the refusal wins", async () => {
    const { courier } = start();
    await open(courier, ask());
    await courier.reach("bridge-1", 1_000);
    const entry = console_.asks[0]!;
    entry.status = "allowed"; // the long-poll hasn't said so yet
    entry.decidedBy = "console";
    expect(await courier.close("bridge-1", "declined")).toBe("declined");

    await open(courier, ask({ key: "bridge-2", title: "Second" }));
    await courier.reach("bridge-2", 1_000);
    console_.decide("ask-2", "allowed");
    await until(() => courier.get("bridge-2")?.decision === "allowed");
    expect(await courier.close("bridge-2", "declined")).toBe("declined");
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
    await courier.reach("bridge-1", 1_000);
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
    await before.courier.reach("bridge-1", 1_000);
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
    await courier.reach("bridge-1", 1_000);
    console_.asks[0]!.status = "allowed";
    console_.asks[0]!.decidedBy = "computer";
    expect(await courier.close("bridge-1", "expired")).toBe("expired");

    await open(courier, ask({ key: "bridge-2", title: "Second" }));
    await courier.reach("bridge-2", 1_000);
    console_.asks[1]!.status = "allowed";
    console_.asks[1]!.decidedBy = "telegram";
    expect(await courier.close("bridge-2", "expired")).toBe("allowed");
  });

  it("409 on closing: the console's answer counts", async () => {
    // Never polls in time: the decision is only met by the settle call.
    const { courier, decisions } = start();
    await open(courier, ask({ kind: "approval" }));
    await courier.reach("bridge-1", 1_000);
    const entry = console_.asks[0]!;
    entry.status = "declined"; // decided, the long-poll hasn't said so yet
    expect(await courier.close("bridge-1", "allowed")).toBe("declined");
    expect(decisions).toEqual([]);
  });

  it("closing before the filing came back still closes it at the console", async () => {
    const { courier } = start();
    console_.loseAnswers = true;
    await open(courier, ask());
    await until(() => console_.asks.length === 1);
    const closing = courier.close("bridge-1", "declined", { waitMs: 1_000 });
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
    expect(await courier.reach("bridge-1", 1_000)).toBeNull();
    expect(await courier.close("bridge-1", "allowed")).toBe("allowed");
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(console_.calls).toHaveLength(2);
    expect(log.join("\n")).not.toContain("Publish");
  });

  it("no sign-in: nothing leaves the computer", async () => {
    caller = null;
    const { courier } = start();
    expect(await courier.availability()).toBe("off");
    await open(courier, ask());
    expect(await courier.reach("bridge-1", 1_000)).toBeNull();
    expect(await courier.close("bridge-1", "allowed")).toBe("allowed");
    expect(console_.calls).toEqual([]);
  });

  it("the network drops: the request waits here and is filed once it is back", async () => {
    console_.online = false;
    const { courier, decisions } = start();
    expect(await courier.availability()).toBe("unknown");
    await open(courier, ask());
    expect(await courier.reach("bridge-1", 1_000)).toBeNull();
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
    await courier.reach("bridge-1", 1_000);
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
    expect(await courier.reach("bridge-1", 1_000)).toBeNull();
    console_.tooMany = false;
    await until(() => console_.asks.length === 1);
  });

  it("another text under the same id gets an id of its own", async () => {
    const { courier } = start();
    await open(courier, ask());
    await courier.reach("bridge-1", 1_000);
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
    expect((await courier.reach("bridge-1", 1_000))?.telegram).toBe("failed");
    console_.telegram = "sent";
    await until(() => courier.get("bridge-1")?.remote?.telegram === "sent");
    expect(console_.asks).toHaveLength(1);
  });

  it("a question answered in the chat is withdrawn at the console", async () => {
    const { courier } = start();
    await open(courier, ask({ kind: "question", title: "Which plan?" }));
    await courier.reach("bridge-1", 1_000);
    expect(await courier.close("bridge-1", "allowed")).toBe("allowed");
    await until(() => console_.asks[0]!.status === "withdrawn");
  });

  it("the daemon restarts: the same request goes on, and an answer given meanwhile arrives", async () => {
    const before = start();
    await open(before.courier, ask());
    await before.courier.reach("bridge-1", 1_000);
    before.courier.stop();
    console_.decide("ask-1", "allowed");

    const after = start();
    expect((await after.courier.leftovers()).map((one) => one.key)).toEqual(["bridge-1"]);
    await after.courier.adopt("bridge-1");
    await until(() => after.decisions.length === 1);
    expect(after.decisions).toEqual([{ key: "bridge-1", status: "allowed" }]);
    expect(console_.asks).toHaveLength(1);
    expect(await after.courier.close("bridge-1", "allowed")).toBe("allowed");
    expect(await after.courier.leftovers()).toEqual([]);
  });

  it("answered here right before a restart: the console still hears it", async () => {
    const before = start();
    await open(before.courier, ask());
    await before.courier.reach("bridge-1", 1_000);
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
    await before.courier.reach("bridge-1", 1_000);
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
    await courier.reach("bridge-1", 1_000);
    caller = { token: "another-token", computerId: null };
    await until(() => console_.asks.length === 2);
    console_.decide("ask-2", "allowed");
    await until(() => decisions.length === 1);
  });

  it("the console withdrew it: it still waits here", async () => {
    const { courier, decisions } = start();
    await open(courier, ask());
    await courier.reach("bridge-1", 1_000);
    console_.decide("ask-1", "withdrawn");
    await until(() => courier.get("bridge-1")?.remote === null);
    expect(decisions).toEqual([]);
    expect(await courier.close("bridge-1", "allowed")).toBe("allowed");
  });

  it("a cut text says so: the person must not take the visible part for all of it", async () => {
    const { courier } = start();
    await open(courier, ask({ detail: `echo ${"y".repeat(3_000)} && rm -rf /` }));
    await courier.reach("bridge-1", 1_000);
    const { detail } = console_.asks[0]!.body;
    expect(detail.length).toBeLessThanOrEqual(1_500);
    expect(detail).toMatch(/…\n\[Cut: the full text is in the chat\.\]$/);
    await open(courier, ask({ key: "bridge-2", title: `Run ${"x".repeat(400)}`, lang: "ru" }));
    await courier.reach("bridge-2", 1_000);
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
    await courier.reach("bridge-1", 1_000);
    const { title, detail } = console_.asks[0]!.body;
    expect(title).toHaveLength(200);
    expect(title).not.toContain("\n");
    expect(detail.length).toBeLessThanOrEqual(1_500);
    expect(detail).not.toContain("sk-ant-api03");
    const stat = await fs.stat(path.join(dir, PERSON_ASKS_FILE));
    expect(stat.mode & 0o077).toBe(0);
  });
});
