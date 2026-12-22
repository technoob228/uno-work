/**
 * What waiting for chats on other computers costs the console, in requests an
 * hour, counted on the real services: the watches, the remote client with its
 * pairing, the account's cached list. The console and the other computers are
 * one fake `fetch`, and the hours are played by hand (`Date` only).
 *
 * The bounds are a contract: in the night of 22.12 a client in a loop put the
 * console's database at 300 %.
 */
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Clock, Effect, Layer, References } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ServerConfig } from "../config.ts";
import {
  makeRemoteComputersService,
  type RemoteComputersServiceShape,
} from "../remoteComputers/RemoteComputers.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import {
  ACCOUNT_READ_TIMEOUT_MS,
  UnoCloudService,
  UnoCloudServiceLive,
} from "../workspaceRegistry/UnoCloudService.ts";
import { EMPTY_PUSH_STATE, type PushState, type PushWatch } from "./assistantPush.ts";
import { makeRemoteWatches, makeTroubleHold } from "./remoteWatches.ts";

const T0 = Date.parse("2026-12-22T00:00:00.000Z");
const SECOND = 1_000;
const HOUR = 60 * 60 * SECOND;
const iso = (ms: number) => new Date(ms).toISOString();

type Console = "up" | "down" | "without-boxes";
type Daemon = "answers" | "dead" | "starting" | "never-answers";

const stage = {
  console: "up" as Console,
  /** How long the console takes for one refresh of the list. */
  takesMs: 0,
  daemonOf: (_boxId: number): Daemon => "answers",
  /** The list, box id → status; absent: not in the list. */
  boxes: new Map<number, string>(),
  chatState: "waiting-for-you",
  requests: [] as Array<string>,
  chatReads: [] as Array<string>,
  signals: 0,
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const fakeFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const url = new URL(String(input));
  const box = /^box-(\d+)\.test$/.exec(url.hostname)?.[1];
  if (box !== undefined) {
    const daemon = stage.daemonOf(Number(box));
    if (daemon === "dead") throw new TypeError("fetch failed");
    if (url.pathname === "/api/auth/bootstrap/bearer") {
      return json({ sessionToken: "s", expiresAt: iso(Date.now() + 30 * 24 * HOUR) });
    }
    stage.chatReads.push(url.pathname.split("/").pop()!);
    if (daemon === "never-answers") return new Promise<Response>(() => undefined);
    return json({
      state: stage.chatState,
      title: "t",
      lastMessage: "Fixed.",
      updatedAt: iso(T0),
      turnId: "turn-1",
    });
  }
  stage.requests.push(`${init?.method ?? "GET"} ${url.pathname}`);
  if (stage.console === "down") return json({ error: "busy" }, 503);
  if (url.pathname === "/auth/me") {
    if (init?.signal) stage.signals += 1;
    vi.setSystemTime(Date.now() + stage.takesMs);
    return json({ id: 1, username: "u" });
  }
  if (url.pathname === "/api/v1/boxes") {
    if (init?.signal) stage.signals += 1;
    if (stage.console === "without-boxes") return json({ boxes: [] });
    return json({
      boxes: [...stage.boxes].map(([id, status]) => ({ id, name: `box-${id}`, status })),
    });
  }
  const session = /^\/api\/v1\/boxes\/(\d+)\/work\/session$/.exec(url.pathname)?.[1];
  if (session !== undefined) {
    return stage.daemonOf(Number(session)) === "starting"
      ? json({ code: "WORK_MACHINE_STARTING" }, 409)
      : json({ url: `https://box-${session}.test/pair#token=one`, hostname: "h" });
  }
  throw new Error(`not in this stage: ${url.href}`);
};

const chatWatch = (
  index: number,
  boxId: number,
  ageMs: number,
  extra: Partial<PushWatch> = {},
) => ({
  threadId: `chat-${index}`,
  assistantProjectId: "",
  conversationThreadId: "parent",
  via: null,
  since: iso(T0 - ageMs),
  startedAt: iso(T0 - ageMs),
  chat: true as const,
  remote: { boxId, computerName: `box-${boxId}` },
  ...extra,
});

/** Plays `hours` with those watches; what the console was asked, hour by hour. */
const play = async (
  watches: ReadonlyArray<PushWatch>,
  input: {
    readonly hours: number;
    readonly stepMs?: number;
    readonly remotes?: (real: RemoteComputersServiceShape) => RemoteComputersServiceShape;
    readonly during?: (nowMs: number) => void;
  },
) => {
  let state: PushState = { ...EMPTY_PUSH_STATE, watches };
  const clock = {
    currentTimeMillisUnsafe: () => Date.now(),
    currentTimeMillis: Effect.sync(() => Date.now()),
    currentTimeNanosUnsafe: () => BigInt(Date.now()) * 1_000_000n,
    currentTimeNanos: Effect.sync(() => BigInt(Date.now()) * 1_000_000n),
    // A timeout of the code under test is no part of these hours.
    sleep: () => Effect.never,
  } satisfies Clock.Clock;
  const services = Layer.mergeAll(
    ServerSettingsService.layerTest({ uno: { apiKey: "account-key" } }),
    ServerConfig.layerTest(process.cwd(), { prefix: "uno-watch-load-" }),
  );
  const perHour: Array<number> = [];
  await Effect.gen(function* () {
    const real = yield* makeRemoteComputersService({ fetch: fakeFetch as typeof fetch });
    const remotes = {
      ...real,
      // Files are no part of this either.
      noteStatus: () => Effect.void,
    } satisfies RemoteComputersServiceShape;
    const loop = yield* makeRemoteWatches({
      remotes: input.remotes?.(remotes) ?? remotes,
      getState: Effect.sync(() => state),
      commit: (next) => Effect.sync(() => void (state = next)),
      exclusive: (effect) => effect,
      shellOf: () => Effect.succeed(null),
      starterGone: () => Effect.succeed(false),
      isAssistantConversation: () => false,
      trouble: yield* makeTroubleHold,
      phaseMs: 0,
    });
    const step = input.stepMs ?? 5 * SECOND;
    for (let hour = 0; hour < input.hours; hour += 1) {
      const before = stage.requests.length;
      const startMs = T0 + hour * HOUR;
      // The loop goes on where a slow console left the clock, as in the daemon.
      for (let at = 0; at < HOUR; at = Math.max(at, Date.now() - startMs) + step) {
        const nowMs = startMs + at;
        vi.setSystemTime(nowMs);
        input.during?.(nowMs);
        yield* loop.read;
        // The reads of each computer go on by themselves: let them end.
        for (let turn = 0; turn < 3; turn += 1) {
          yield* Effect.promise(() => new Promise<void>((done) => setImmediate(done)));
        }
      }
      perHour.push(stage.requests.length - before);
    }
  }).pipe(
    Effect.provide(
      UnoCloudServiceLive.pipe(
        Layer.provideMerge(services),
        Layer.provideMerge(NodeServices.layer),
      ),
    ),
    Effect.provideService(Clock.Clock, clock),
    Effect.provideService(References.MinimumLogLevel, "None"),
    Effect.scoped,
    Effect.runPromise,
  );
  return { perHour, state: () => state };
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: T0 });
  vi.stubGlobal("fetch", fakeFetch);
  Object.assign(stage, {
    console: "up",
    takesMs: 0,
    daemonOf: () => "answers",
    boxes: new Map([[1, "running"]]),
    chatState: "waiting-for-you",
    requests: [],
    chatReads: [],
    signals: 0,
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const DAY = 24 * HOUR;
/** Chats of one computer: told that they wait for the person, a day old. */
const resting = (count: number, boxOf: (index: number) => number = () => 1) =>
  Array.from({ length: count }, (_, index) =>
    chatWatch(index, boxOf(index), DAY, { restAt: iso(T0 - HOUR) }),
  );

describe("requests to the console in an hour", () => {
  const table: Record<string, ReadonlyArray<number>> = {};
  for (const count of [1, 20, 200]) {
    it(`${count} chats on a computer that answers`, async () => {
      const { perHour } = await play(resting(count), { hours: 2 });
      table[`answers, ${count}`] = perHour;
      // Twenty refreshes of the list, two requests each. In the first hour also
      // the pairing, and two looks more while a fresh question must hold.
      expect(perHour[0]).toBeLessThanOrEqual(45);
      expect(perHour[1]).toBeLessThanOrEqual(40);
    });
    it(`${count} chats on a computer that doesn't answer`, async () => {
      stage.daemonOf = () => "dead";
      const { perHour } = await play(resting(count), { hours: 4 });
      table[`dead, ${count}`] = perHour;
      expect(perHour[0]).toBeLessThanOrEqual(16);
      expect(perHour[3]).toBeLessThanOrEqual(4);
    });
    it(`${count} chats just started: the most there can be`, async () => {
      stage.chatState = "running";
      const watches = Array.from({ length: count }, (_, index) => chatWatch(index, 1, 0));
      const { perHour } = await play(watches, { hours: 1 });
      table[`just started, ${count}`] = perHour;
      expect(perHour[0]).toBeLessThanOrEqual(241);
    });
  }

  it("a computer that is up but still starting: one request a try, not twenty", async () => {
    stage.daemonOf = () => "starting";
    const { perHour } = await play(resting(20), { hours: 3 });
    table["starting, 20"] = perHour;
    expect(perHour[0]).toBeLessThanOrEqual(18);
    expect(perHour[2]).toBeLessThanOrEqual(6);
  });

  it("twenty computers at once: the list is shared, only the pairings add up", async () => {
    stage.boxes = new Map(Array.from({ length: 20 }, (_, index) => [index + 1, "running"]));
    const each = resting(20, (index) => index + 1);
    const answers = await play(each, { hours: 2 });
    table["answer, 20 on 20 computers"] = answers.perHour;
    expect(answers.perHour[0]).toBeLessThanOrEqual(64);
    expect(answers.perHour[1]).toBeLessThanOrEqual(40);
    stage.daemonOf = () => "dead";
    const dead = await play(each, { hours: 3 });
    table["dead, 20 on 20 computers"] = dead.perHour;
    expect(dead.perHour[0]).toBeLessThanOrEqual(120);
    expect(dead.perHour[2]).toBeLessThanOrEqual(22);
  });

  it("a console that fails is asked more and more rarely", async () => {
    stage.console = "down";
    const { perHour } = await play(resting(200), { hours: 3 });
    table["console down, 200"] = perHour;
    console.info("requests to the console, hour by hour", JSON.stringify(table));
    expect(perHour[0]).toBeLessThanOrEqual(12);
    expect(perHour[2]).toBeLessThanOrEqual(7);
  });

  for (const seconds of [6, 12, 24]) {
    it(`a console that takes ${seconds} s is asked no more often, and the outcome comes`, async () => {
      stage.takesMs = seconds * SECOND;
      stage.boxes = new Map([[1, "sleeping"]]);
      stage.chatState = "done";
      const told = chatWatch(1, 1, DAY, { toldAt: iso(T0 - HOUR), restAt: iso(T0 - HOUR) });
      const quiet = await play([{ ...told, seenAsleep: true }], { hours: 2, stepMs: SECOND });
      expect(quiet.perHour[0]).toBeLessThanOrEqual(45);
      expect(quiet.perHour[1]).toBeLessThanOrEqual(45);
      expect(stage.chatReads).toHaveLength(0);
      const owed = await play([chatWatch(2, 1, HOUR)], { hours: 1, stepMs: SECOND });
      expect(owed.state().outbox.map((notice) => notice.outcome)).toEqual(["completed"]);
      expect(owed.perHour[0]).toBeLessThanOrEqual(45);
      // Not connected yet, up, and just started: the most there can be.
      stage.boxes = new Map([[1, "running"]]);
      stage.chatState = "running";
      const young = await play([chatWatch(3, 1, 0)], { hours: 1, stepMs: SECOND });
      expect(stage.chatReads.filter((id) => id === "chat-3").length).toBeGreaterThan(20);
      expect(young.perHour[0]).toBeLessThanOrEqual(241);
    });
  }

  it("a failure seen just before the computer is turned off doesn't keep the reads quick", async () => {
    stage.chatState = "failed";
    const { perHour, state } = await play([chatWatch(1, 1, DAY)], {
      hours: 3,
      during: (nowMs) => {
        if (stage.chatReads.length === 1) stage.boxes.set(1, "stopped");
        if (nowMs - T0 >= 2.5 * HOUR) stage.boxes.set(1, "running");
      },
    });
    expect(perHour[0]).toBeLessThanOrEqual(45);
    expect(perHour[1]).toBeLessThanOrEqual(40);
    // Turned on again: it still holds, and is told.
    expect(state().outbox.map((notice) => notice.outcome)).toEqual(["failed"]);
  });

  it("a stream of new chats all day stays under the same bound", async () => {
    stage.chatState = "running";
    const watches = Array.from({ length: 60 }, (_, index) => chatWatch(index, 1, -index * 60_000));
    const { perHour } = await play(watches, { hours: 1 });
    console.info("a stream of new chats", JSON.stringify(perHour));
    expect(perHour[0]).toBeLessThanOrEqual(241);
  });
});

describe("a computer that doesn't answer", () => {
  it("is tried with one chat, and the chats on others don't wait for it", async () => {
    stage.boxes = new Map([
      [1, "running"],
      [2, "running"],
    ]);
    // Its request hangs for good: whoever queues behind it waits for good too.
    stage.daemonOf = (boxId) => (boxId === 1 ? "never-answers" : "answers");
    const watches = resting(40, (index) => (index < 20 ? 1 : 2));
    await play(watches, { hours: 1 });
    const readsOf = (from: number, to: number) =>
      stage.chatReads.filter((id) => {
        const index = Number(id.slice("chat-".length));
        return index >= from && index < to;
      }).length;
    expect(readsOf(0, 20)).toBe(1);
    expect(readsOf(20, 40)).toBeGreaterThanOrEqual(20 * 20);
  });

  it("one pause for the computer, however many chats; all are read once it answers", async () => {
    stage.daemonOf = () => "dead";
    const { state } = await play(resting(200), {
      hours: 3,
      during: (nowMs) => {
        if (nowMs - T0 >= 2 * HOUR) stage.daemonOf = () => "answers";
      },
    });
    const sessions = stage.requests.filter((request) => request.endsWith("/work/session"));
    expect(sessions.length).toBeLessThanOrEqual(16);
    expect(new Set(stage.chatReads).size).toBe(200);
    expect(state().watches).toHaveLength(200);
  });

  it("one chat it refuses doesn't stop the reads of the others", async () => {
    await play(resting(3), {
      hours: 1,
      remotes: (real) => ({
        ...real,
        chatStatus: (input) =>
          input.threadId === "chat-0"
            ? Effect.fail({ code: "refused", status: 500, message: "broken" } as never)
            : real.chatStatus(input),
      }),
    });
    expect(stage.chatReads.filter((id) => id === "chat-1").length).toBeGreaterThanOrEqual(19);
  });
});

describe("a computer the person turns off", () => {
  it("is not started by a read that goes by an older list", async () => {
    stage.chatState = "running";
    // Young: read every ten seconds, the list is asked for less often.
    const { state } = await play([chatWatch(1, 1, 0)], {
      hours: 1,
      during: (nowMs) => {
        if (nowMs - T0 !== 45 * SECOND) return;
        stage.boxes.set(1, "stopped");
        stage.daemonOf = () => "dead";
        stage.requests.push("turned off");
      },
    });
    const after = stage.requests.slice(stage.requests.indexOf("turned off"));
    expect(stage.requests.filter((request) => request.endsWith("/work/session"))).toHaveLength(1);
    expect(after.filter((request) => request.endsWith("/work/session"))).toHaveLength(0);
    expect(state().watches).toHaveLength(1);
  });
});

describe("a computer removed from the account", () => {
  const two = () => [
    chatWatch(1, 1, HOUR),
    chatWatch(2, 2, HOUR),
    chatWatch(3, 2, HOUR, { toldAt: iso(T0 - HOUR / 2), restAt: iso(T0 - HOUR / 2) }),
  ];

  it("is told once per chat, and the watch ends", async () => {
    stage.chatState = "running";
    const { state } = await play(two(), { hours: 1 });
    expect(state().watches.map((watch) => watch.threadId)).toEqual(["chat-1"]);
    expect(state().outbox.map((notice) => [notice.threadId, notice.outcome])).toEqual([
      ["chat-2", "failed"],
      ["chat-3", "failed"],
    ]);
    expect(state().outbox[0]?.error).toContain("box-2 is no longer in the Uno account");
  });

  it("a failed list, an empty one and a single hiccup are not a removal", async () => {
    stage.chatState = "running";
    for (const broken of ["down", "without-boxes"] as const) {
      stage.console = broken;
      const { state } = await play(two(), { hours: 1 });
      expect(state().watches).toHaveLength(3);
      expect(state().outbox).toHaveLength(0);
    }
    stage.console = "up";
    const { state } = await play(two(), {
      hours: 1,
      during: (nowMs) => {
        // Missing for less than a minute.
        const minute = (nowMs - T0) / 60_000;
        stage.boxes = new Map([[1, "running"]]);
        if (minute < 10 || minute > 10.7) stage.boxes.set(2, "running");
      },
    });
    expect(state().watches).toHaveLength(3);
    expect(state().outbox).toHaveLength(0);
    // Two short gaps, the computer turned off or silent between them: no removal either.
    for (const between of ["stopped", "running"]) {
      stage.daemonOf = () => (between === "running" ? "dead" : "answers");
      const gaps = await play([chatWatch(2, 2, HOUR)], {
        hours: 1,
        during: (nowMs) => {
          const minute = (nowMs - T0) / 60_000;
          stage.boxes = new Map([[1, "running"]]);
          const gap = (minute >= 10 && minute < 10.7) || (minute >= 40 && minute < 40.7);
          if (!gap) stage.boxes.set(2, minute < 10 ? "running" : between);
        },
      });
      expect(gaps.state().watches).toHaveLength(1);
      expect(gaps.state().outbox).toHaveLength(0);
    }
  });
});

describe("the account's list", () => {
  it("a console that never answers: given up in seconds, and the reads go on later", async () => {
    // Time out at once instead of in seconds.
    const timeouts: Array<number> = [];
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      timeouts.push(ms);
      return AbortSignal.abort(new DOMException("timed out", "TimeoutError"));
    });
    vi.stubGlobal("fetch", (_url: string, init?: RequestInit) =>
      init?.signal?.aborted === true
        ? Promise.reject(init.signal.reason)
        : new Promise<Response>(() => undefined),
    );
    const state = await Effect.gen(function* () {
      const cloud = yield* UnoCloudService;
      return yield* cloud.getState({ refresh: true });
    }).pipe(
      Effect.provide(
        UnoCloudServiceLive.pipe(
          Layer.provide(ServerSettingsService.layerTest({ uno: { apiKey: "account-key" } })),
        ),
      ),
      Effect.runPromise,
    );
    expect(state.connected).toBe(false);
    expect(state.error).not.toBeNull();
    expect(timeouts).toEqual([ACCOUNT_READ_TIMEOUT_MS]);
    expect(ACCOUNT_READ_TIMEOUT_MS).toBeGreaterThanOrEqual(10_000);
    expect(ACCOUNT_READ_TIMEOUT_MS).toBeLessThanOrEqual(15_000);
    vi.restoreAllMocks();
  });
});
