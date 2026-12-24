import { existsSync, mkdirSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { assert, it as effectIt } from "@effect/vitest";
import { ThreadId, TurnId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "vitest";

import * as ProjectionSnapshotQuery from "./orchestration/Services/ProjectionSnapshotQuery.ts";
import { makeSelfUpdateController, type SelfUpdateStatus } from "./selfUpdate.ts";
import {
  AUTO_UPDATE_FORCE_AFTER_MS,
  AUTO_UPDATE_IGNORE_BACKGROUND_AFTER_MS,
  AUTO_UPDATE_MAX_STAGGER_MS,
  AUTO_UPDATE_MIN_SOAK_MS,
  AUTO_UPDATE_PERSON_QUIET_MIN_MS,
  AUTO_UPDATE_PERSON_QUIET_MS,
  AUTO_UPDATE_QUIET_MS,
  AUTO_UPDATE_RETRY_AFTER_MS,
  SELF_UPDATE_AUTO_ENV,
  autoUpdateStaggerMs,
  clearAutoUpdateState,
  decideAutoUpdate,
  isAutoUpdateEnabled,
  personQuietMs,
  readAutoUpdateState,
  writeAutoUpdateState,
  type AutoUpdateDecisionInput,
} from "./selfUpdateAuto.ts";
import {
  deferredUpdateFor,
  readTurnsSnapshot,
  writeDeferredUpdate,
  type TurnThreadView,
} from "./selfUpdateTurns.ts";
import { makeSelfUpdateAutoTick } from "./selfUpdateTurnsRuntime.ts";

const T0 = Date.parse("2026-12-23T10:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();

const SHA = "7a3d3d22cacdcc83ac4c04e2eb58de101c6617248a502dc5bf01d3c4f743bd72";
const SUMS = `${SHA}  uno-work-server-0.0.164.tar.gz\n${SHA}  uno-work-server-latest.tar.gz\n`;

const makeStatus = (patch: Partial<SelfUpdateStatus> = {}): SelfUpdateStatus => ({
  supported: true,
  canUpdate: true,
  currentVersion: "0.0.163",
  latestVersion: "0.0.164",
  available: true,
  state: "idle",
  step: null,
  error: null,
  fromVersion: null,
  toVersion: null,
  rolledBack: false,
  startedAt: null,
  finishedAt: null,
  ...patch,
});

const makeView = (id: string, overrides: Partial<TurnThreadView> = {}): TurnThreadView => ({
  id,
  archivedAt: null,
  deletedAt: null,
  session: { status: "ready", activeTurnId: null, lastError: null },
  latestTurn: { turnId: `turn-${id}`, state: "completed", requestedAt: iso(T0 - 60 * 60_000) },
  ...overrides,
});

const decide = (overrides: Partial<AutoUpdateDecisionInput> = {}) =>
  decideAutoUpdate({
    status: makeStatus(),
    deferred: null,
    state: { version: "0.0.164", firstSeenAt: iso(T0) },
    staggerMs: 30 * 60_000,
    threads: [],
    backgroundTaskCount: () => 0,
    commandsRunning: false,
    personSeenAt: null,
    idleSleepMs: null,
    quietSince: null,
    now: T0,
    ...overrides,
  });

describe("isAutoUpdateEnabled", () => {
  it("is on by default and disabled by 0, off, or false", () => {
    expect(isAutoUpdateEnabled({})).toBe(true);
    expect(isAutoUpdateEnabled({ [SELF_UPDATE_AUTO_ENV]: "1" })).toBe(true);
    expect(isAutoUpdateEnabled({ [SELF_UPDATE_AUTO_ENV]: "true" })).toBe(true);
    expect(isAutoUpdateEnabled({ [SELF_UPDATE_AUTO_ENV]: "0" })).toBe(false);
    expect(isAutoUpdateEnabled({ [SELF_UPDATE_AUTO_ENV]: "off" })).toBe(false);
    expect(isAutoUpdateEnabled({ [SELF_UPDATE_AUTO_ENV]: "FALSE" })).toBe(false);
    expect(isAutoUpdateEnabled({ [SELF_UPDATE_AUTO_ENV]: " off " })).toBe(false);
  });
});

describe("autoUpdateStaggerMs", () => {
  it("is deterministic for a computer and stays within 0..4 hours", () => {
    const first = autoUpdateStaggerMs("/var/lib/uno-work", "box-101");
    expect(autoUpdateStaggerMs("/var/lib/uno-work", "box-101")).toBe(first);
    const seen = new Set<number>();
    for (let i = 0; i < 40; i += 1) {
      const offset = autoUpdateStaggerMs(`/state/${i}`, `host-${i}`);
      expect(offset).toBeGreaterThanOrEqual(0);
      expect(offset).toBeLessThan(AUTO_UPDATE_MAX_STAGGER_MS);
      seen.add(offset);
    }
    expect(seen.size).toBeGreaterThan(20);
  });
});

describe("decideAutoUpdate", () => {
  const staggerMs = 45 * 60_000;
  const soakEnd = T0 + AUTO_UPDATE_MIN_SOAK_MS + staggerMs;

  it("waits out 2 hours plus stagger before starting, then requires a quiet moment", () => {
    const first = decide({ state: null, staggerMs, now: T0 });
    expect(first).toEqual({
      action: "wait",
      reason: "soaking",
      nextState: { version: "0.0.164", firstSeenAt: iso(T0) },
      nextQuietSince: null,
    });

    // Still soaking one millisecond before soak end.
    expect(decide({ staggerMs, now: soakEnd - 1 })).toMatchObject({
      action: "wait",
      reason: "soaking",
    });

    // Soak ended: starts tracking quiet window.
    const settling = decide({ staggerMs, now: soakEnd });
    expect(settling).toMatchObject({
      action: "wait",
      reason: "settling",
      nextQuietSince: soakEnd,
    });

    // Still settling.
    expect(
      decide({ staggerMs, quietSince: soakEnd, now: soakEnd + AUTO_UPDATE_QUIET_MS - 1 }),
    ).toMatchObject({
      action: "wait",
      reason: "settling",
      nextQuietSince: soakEnd,
    });

    // Quiet long enough: starts.
    expect(
      decide({ staggerMs, quietSince: soakEnd, now: soakEnd + AUTO_UPDATE_QUIET_MS }),
    ).toMatchObject({
      action: "start",
      force: false,
      workingTurns: [],
    });
  });

  it("resets the soak clock when a newer version is offered", () => {
    const decision = decide({
      status: makeStatus({ latestVersion: "0.0.165" }),
      state: { version: "0.0.164", firstSeenAt: iso(T0) },
      staggerMs,
      now: soakEnd + 60 * 60_000,
    });
    expect(decision).toEqual({
      action: "wait",
      reason: "soaking",
      nextState: { version: "0.0.165", firstSeenAt: iso(soakEnd + 60 * 60_000) },
      nextQuietSince: null,
    });
  });

  it("forgets the tracked version when a release is pulled", () => {
    const pulled = decide({
      status: makeStatus({ available: false, latestVersion: "0.0.163" }),
      state: { version: "0.0.164", firstSeenAt: iso(T0) },
      staggerMs,
      now: soakEnd,
    });
    expect(pulled).toEqual({
      action: "wait",
      reason: "unavailable",
      nextState: null,
      nextQuietSince: null,
    });
  });

  it("skips a version that failed or rolled back, while a newer version proceeds", () => {
    const readyAt = soakEnd + AUTO_UPDATE_QUIET_MS;
    expect(
      decide({
        status: makeStatus({ state: "failed", toVersion: "0.0.164", rolledBack: false }),
        staggerMs,
        quietSince: soakEnd,
        now: readyAt,
      }),
    ).toMatchObject({ action: "wait", reason: "failed-version" });

    expect(
      decide({
        status: makeStatus({ state: "done", toVersion: "0.0.164", rolledBack: true }),
        staggerMs,
        quietSince: soakEnd,
        now: readyAt,
      }),
    ).toMatchObject({ action: "wait", reason: "failed-version" });

    // A newer release resets firstSeenAt and is not blocked.
    expect(
      decide({
        status: makeStatus({
          latestVersion: "0.0.165",
          state: "failed",
          toVersion: "0.0.164",
          rolledBack: true,
        }),
        state: { version: "0.0.165", firstSeenAt: iso(T0) },
        staggerMs,
        quietSince: soakEnd,
        now: readyAt,
      }),
    ).toMatchObject({ action: "start", force: false });
  });

  it("counts the soak from the release: a computer that is rarely on doesn't start over", () => {
    const status = makeStatus({ latestReleasedAt: iso(T0 - 12 * 60 * 60_000) });
    // Seen for the first time now, half a day after it came out.
    expect(decide({ status, state: null, staggerMs, now: T0 })).toMatchObject({
      action: "wait",
      reason: "settling",
      nextState: { version: "0.0.164", firstSeenAt: iso(T0) },
    });
    expect(
      decide({ status, staggerMs, quietSince: T0, now: T0 + AUTO_UPDATE_QUIET_MS }),
    ).toMatchObject({ action: "start", force: false });
    // A clock ahead of ours doesn't make it wait longer than our own first look.
    expect(
      decide({
        status: makeStatus({ latestReleasedAt: iso(T0 + 60 * 60_000) }),
        staggerMs,
        now: soakEnd,
      }),
    ).toMatchObject({ reason: "settling" });
  });

  it("an old release seen just now doesn't cut agents off at once", () => {
    const busy = makeView("t1", { session: { status: "running", activeTurnId: "turn-1" } });
    expect(
      decide({
        status: makeStatus({ latestReleasedAt: iso(T0 - 30 * 24 * 60 * 60_000) }),
        state: null,
        staggerMs,
        threads: [busy],
        now: T0,
      }),
    ).toMatchObject({ action: "wait", reason: "busy" });
  });

  it("past the 72-hour ceiling still waits until the person is away", () => {
    const forceAt = soakEnd + AUTO_UPDATE_FORCE_AFTER_MS;
    const busy = makeView("t1", { session: { status: "running", activeTurnId: "turn-1" } });
    expect(
      decide({ staggerMs, threads: [busy], personSeenAt: forceAt - 60_000, now: forceAt }),
    ).toMatchObject({ action: "wait", reason: "settling" });
    expect(
      decide({
        staggerMs,
        threads: [busy],
        personSeenAt: forceAt - AUTO_UPDATE_PERSON_QUIET_MS,
        now: forceAt,
      }),
    ).toMatchObject({ action: "start", force: true });
  });

  it("tries one version at most once a day", () => {
    const triedAt = soakEnd;
    const state = { version: "0.0.164", firstSeenAt: iso(T0), triedAt: iso(triedAt) };
    // It failed before it knew the version (no network): nothing else would hold it back.
    const status = makeStatus({ state: "failed", toVersion: null });
    const at = (now: number) => decide({ status, state, staggerMs, quietSince: soakEnd, now });
    expect(at(triedAt + AUTO_UPDATE_RETRY_AFTER_MS - 1)).toMatchObject({
      action: "wait",
      reason: "tried",
      nextState: state,
    });
    expect(at(triedAt + AUTO_UPDATE_RETRY_AFTER_MS)).toMatchObject({ action: "start" });
    // A newer release is its own try.
    expect(
      decide({
        status: makeStatus({ latestVersion: "0.0.165", latestReleasedAt: iso(T0) }),
        state,
        staggerMs,
        quietSince: soakEnd,
        now: triedAt + 60_000,
      }),
    ).toMatchObject({ nextState: { version: "0.0.165" }, reason: "settling" });
  });

  it("waits when an agent is working and resets the quiet streak", () => {
    const busy = makeView("t1", { session: { status: "running", activeTurnId: "turn-1" } });
    expect(
      decide({
        staggerMs,
        threads: [busy],
        quietSince: soakEnd,
        now: soakEnd + AUTO_UPDATE_QUIET_MS,
      }),
    ).toMatchObject({ action: "wait", reason: "busy", nextQuietSince: null });
  });

  it("waits on background tasks in non-archived chats, ignoring archived ones", () => {
    const active = makeView("active");
    const archived = makeView("archived", { archivedAt: iso(T0) });
    const readyAt = soakEnd + AUTO_UPDATE_QUIET_MS;

    expect(
      decide({
        staggerMs,
        threads: [active],
        backgroundTaskCount: (id) => (id === "active" ? 1 : 0),
        quietSince: soakEnd,
        now: readyAt,
      }),
    ).toMatchObject({ action: "wait", reason: "busy", nextQuietSince: null });

    expect(
      decide({
        staggerMs,
        threads: [archived],
        backgroundTaskCount: (id) => (id === "archived" ? 2 : 0),
        quietSince: soakEnd,
        now: readyAt,
      }),
    ).toMatchObject({ action: "start", force: false });
  });

  it("waits when the person wrote within the last 15 minutes", () => {
    const readyAt = soakEnd + AUTO_UPDATE_QUIET_MS;
    const recent = makeView("chat", {
      latestTurn: {
        turnId: "turn-1",
        state: "completed",
        requestedAt: iso(readyAt - AUTO_UPDATE_PERSON_QUIET_MS + 1_000),
      },
    });
    expect(
      decide({ staggerMs, threads: [recent], quietSince: soakEnd, now: readyAt }),
    ).toMatchObject({ action: "wait", reason: "settling", nextQuietSince: soakEnd });

    const oldEnough = makeView("chat", {
      latestTurn: {
        turnId: "turn-1",
        state: "completed",
        requestedAt: iso(readyAt - AUTO_UPDATE_PERSON_QUIET_MS),
      },
    });
    expect(
      decide({ staggerMs, threads: [oldEnough], quietSince: soakEnd, now: readyAt }),
    ).toMatchObject({ action: "start", force: false });
  });

  it("waits while the person is here, even without a message", () => {
    const readyAt = soakEnd + AUTO_UPDATE_QUIET_MS;
    const at = (personSeenAt: number) =>
      decide({ staggerMs, personSeenAt, quietSince: soakEnd, now: readyAt }).action;
    expect(at(readyAt - AUTO_UPDATE_PERSON_QUIET_MS + 1)).toBe("wait");
    expect(at(readyAt - AUTO_UPDATE_PERSON_QUIET_MS)).toBe("start");
  });

  it("an economy computer updates before its idle time puts it to sleep", () => {
    for (const idleSleepMs of [5 * 60_000, 10 * 60_000, 60 * 60_000]) {
      const quiet = personQuietMs(idleSleepMs);
      expect(quiet).toBeGreaterThanOrEqual(AUTO_UPDATE_PERSON_QUIET_MIN_MS);
      // Two looks (30 s apart) and the quiet streak still fit in.
      expect(quiet + 2 * 30_000).toBeLessThan(idleSleepMs);
      expect(AUTO_UPDATE_QUIET_MS + 2 * 30_000).toBeLessThan(idleSleepMs);
      const seen = soakEnd;
      const step = (now: number) =>
        decide({ staggerMs, personSeenAt: seen, idleSleepMs, quietSince: seen, now }).action;
      expect(step(seen + quiet - 1)).toBe("wait");
      expect(step(seen + Math.max(quiet, AUTO_UPDATE_QUIET_MS))).toBe("start");
    }
    expect(personQuietMs(null)).toBe(AUTO_UPDATE_PERSON_QUIET_MS);
  });

  it("a command left running holds it for 24 hours", () => {
    const readyAt = soakEnd + AUTO_UPDATE_QUIET_MS;
    expect(
      decide({ staggerMs, commandsRunning: true, quietSince: soakEnd, now: readyAt }),
    ).toMatchObject({ action: "wait", reason: "busy", nextQuietSince: null });
    const after24h = soakEnd + AUTO_UPDATE_IGNORE_BACKGROUND_AFTER_MS;
    expect(
      decide({ staggerMs, commandsRunning: true, quietSince: soakEnd, now: after24h }).action,
    ).toBe("start");
  });

  it("keeps the soak clock while the console can't be asked", () => {
    const state = { version: "0.0.164", firstSeenAt: iso(T0) };
    expect(
      decide({ status: makeStatus({ available: false, latestVersion: null }), state }),
    ).toMatchObject({ action: "wait", reason: "unavailable", nextState: state });
  });

  it("24 hours past soak end: ignores background tasks, but working agents still hold", () => {
    const after24h = soakEnd + AUTO_UPDATE_IGNORE_BACKGROUND_AFTER_MS;
    const idleWithBg = makeView("bg");
    const working = makeView("busy", { session: { status: "running", activeTurnId: "turn-busy" } });

    expect(
      decide({
        staggerMs,
        threads: [idleWithBg],
        backgroundTaskCount: () => 1,
        quietSince: after24h,
        now: after24h + AUTO_UPDATE_QUIET_MS,
      }),
    ).toMatchObject({ action: "start", force: false });

    expect(
      decide({
        staggerMs,
        threads: [working],
        backgroundTaskCount: () => 1,
        quietSince: after24h,
        now: after24h + AUTO_UPDATE_QUIET_MS,
      }),
    ).toMatchObject({ action: "wait", reason: "busy", nextQuietSince: null });
  });

  it("72 hours past soak end: starts anyway with the working turns list", () => {
    const after72h = soakEnd + AUTO_UPDATE_FORCE_AFTER_MS;
    const working = makeView("busy", {
      session: { status: "running", activeTurnId: "turn-busy" },
      latestTurn: { turnId: "turn-busy", state: "running", requestedAt: iso(after72h - 1_000) },
    });
    expect(
      decide({
        staggerMs,
        threads: [working],
        backgroundTaskCount: () => 3,
        quietSince: null,
        now: after72h,
      }),
    ).toMatchObject({
      action: "start",
      force: true,
      workingTurns: [{ threadId: "busy", turnId: "turn-busy" }],
    });
  });

  it("waits when an update is already deferred or updating", () => {
    const readyAt = soakEnd + AUTO_UPDATE_QUIET_MS;
    expect(
      decide({
        deferred: deferredUpdateFor(readyAt),
        staggerMs,
        quietSince: soakEnd,
        now: readyAt,
      }),
    ).toMatchObject({ action: "wait", reason: "deferred" });

    expect(
      decide({
        status: makeStatus({ state: "updating", available: false }),
        staggerMs,
        quietSince: soakEnd,
        now: readyAt,
      }),
    ).toMatchObject({
      action: "wait",
      reason: "updating",
      nextState: { version: "0.0.164", firstSeenAt: iso(T0) },
    });
  });
});

describe("self-update-auto state file", () => {
  it("round-trips and clears atomically without leaving temp files", async () => {
    const stateDir = mkdtempSync(join(tmpdir(), "uno-self-update-auto-"));
    expect(await readAutoUpdateState(stateDir)).toBeNull();
    const state = { version: "0.0.164", firstSeenAt: iso(T0) };
    await writeAutoUpdateState(stateDir, state);
    expect(await readAutoUpdateState(stateDir)).toEqual(state);
    expect(readdirSync(stateDir).filter((name) => name.endsWith(".tmp"))).toEqual([]);
    await clearAutoUpdateState(stateDir);
    expect(await readAutoUpdateState(stateDir)).toBeNull();
  });
});

// ── Runtime tick tests (modeled on selfUpdateTurnsRuntime.test.ts) ──────

function setupRuntime(
  options: {
    readonly fetchImpl?: typeof fetch;
    readonly nowRef?: { value: number };
  } = {},
) {
  const root = mkdtempSync(join(tmpdir(), "uno-self-update-auto-rt-"));
  mkdirSync(join(root, "status"), { recursive: true });
  const paths = {
    requestFile: join(root, "update", "request"),
    statusFile: join(root, "status", "status.json"),
    baseUrl: "https://console.uno.place/cli/work",
  };
  const nowRef = options.nowRef ?? { value: T0 };
  const controller = makeSelfUpdateController({
    paths,
    currentVersion: "0.0.163",
    now: () => nowRef.value,
    fetchImpl:
      options.fetchImpl ??
      ((async () => new Response(SUMS, { status: 200 })) as unknown as typeof fetch),
  });
  return { stateDir: join(root, "state"), paths, controller, nowRef };
}

const makeRuntimeThread = (
  id: string,
  session: { status: "running" | "ready"; activeTurnId: TurnId | null },
  requestedAt: number,
) => ({
  id: ThreadId.make(id),
  archivedAt: null,
  deletedAt: null,
  runtimeMode: "full-access" as const,
  interactionMode: "default" as const,
  session: {
    threadId: ThreadId.make(id),
    providerName: "claudeAgent",
    runtimeMode: "full-access" as const,
    lastError: null,
    updatedAt: iso(requestedAt),
    ...session,
  },
  latestTurn: {
    turnId: TurnId.make(`turn-${id}`),
    state: session.status === "running" ? ("running" as const) : ("completed" as const),
    requestedAt: iso(requestedAt),
    startedAt: null,
    completedAt: null,
    assistantMessageId: null,
  },
});

const provideThreads =
  (getThreads: () => ReadonlyArray<ReturnType<typeof makeRuntimeThread>>) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(ProjectionSnapshotQuery.ProjectionSnapshotQuery, {
        getCommandReadModel: () => Effect.sync(() => ({ threads: getThreads() }) as never),
      } as unknown as ProjectionSnapshotQuery.ProjectionSnapshotQuery["Service"]),
    );

const alone = {
  commandsRunning: async () => false,
  person: () => ({ seenAt: null, idleSleepMs: null }),
};

/** The loop as it runs: a look every 30 seconds from `from` to `to`. */
const looks = <E, R>(
  tick: (now: number) => Effect.Effect<void, E, R>,
  nowRef: { value: number },
  from: number,
  to: number,
) =>
  Effect.gen(function* () {
    for (let now = from; now <= to; now += 30_000) {
      nowRef.value = now;
      yield* tick(now);
    }
  });

effectIt.effect(
  "runtime tick: waits out soak and quiet window, then starts without writing owner intent",
  () => {
    const { stateDir, paths, controller, nowRef } = setupRuntime();
    const hostname = "box-auto-1";
    const staggerMs = autoUpdateStaggerMs(stateDir, hostname);
    const tick = makeSelfUpdateAutoTick({ stateDir, controller, hostname, env: {}, ...alone });
    const soakEnd = T0 + AUTO_UPDATE_MIN_SOAK_MS + staggerMs;

    return Effect.gen(function* () {
      // First look records firstSeenAt and waits out the soak.
      yield* tick(T0);
      assert.isFalse(existsSync(paths.requestFile));
      assert.deepStrictEqual(yield* Effect.promise(() => readAutoUpdateState(stateDir)), {
        version: "0.0.164",
        firstSeenAt: iso(T0),
      });

      // Back after hours of sleep: whoever woke the computer needs it now.
      const readyAt = soakEnd + AUTO_UPDATE_PERSON_QUIET_MS;
      yield* looks(tick, nowRef, soakEnd, readyAt - 1);
      assert.isFalse(existsSync(paths.requestFile));

      // Quiet long enough: launches by itself, without the owner's note.
      yield* looks(tick, nowRef, readyAt, readyAt);
      assert.isTrue(existsSync(paths.requestFile));
      assert.isFalse(existsSync(join(stateDir, "self-update-intent.json")));
      assert.deepStrictEqual((yield* Effect.promise(() => readTurnsSnapshot(stateDir)))?.turns, []);
      assert.strictEqual(
        (yield* Effect.promise(() => readAutoUpdateState(stateDir)))?.triedAt,
        iso(nowRef.value),
      );
    }).pipe(provideThreads(() => []));
  },
);

effectIt.effect(
  "runtime tick: recounts working turns right before start and postpones if an agent appeared",
  () => {
    const { stateDir, paths, controller, nowRef } = setupRuntime();
    const hostname = "box-recount";
    const staggerMs = autoUpdateStaggerMs(stateDir, hostname);
    const soakEnd = T0 + AUTO_UPDATE_MIN_SOAK_MS + staggerMs;
    const readyAt = soakEnd + AUTO_UPDATE_QUIET_MS;
    let recounting = false;
    const tick = makeSelfUpdateAutoTick({ stateDir, controller, hostname, env: {}, ...alone });
    const working = [
      makeRuntimeThread(
        "busy",
        { status: "running", activeTurnId: TurnId.make("turn-busy") },
        readyAt - 1_000,
      ),
    ];

    // At readyAt the first read (the decision) sees nobody, the second (the recount) an agent.
    let readsAtReady = 0;
    const getThreads = () => {
      if (!recounting) return [];
      readsAtReady += 1;
      return readsAtReady === 1 ? [] : working;
    };

    return Effect.gen(function* () {
      yield* Effect.promise(() =>
        writeAutoUpdateState(stateDir, { version: "0.0.164", firstSeenAt: iso(T0) }),
      );
      yield* looks(tick, nowRef, soakEnd, readyAt - 1);
      recounting = true;
      yield* looks(tick, nowRef, readyAt, readyAt);
      // Postponed because an agent started right before launch.
      assert.isFalse(existsSync(paths.requestFile));
      assert.strictEqual(readsAtReady, 2);
    }).pipe(provideThreads(getThreads));
  },
);

effectIt.effect(
  "runtime tick: 72 hours past soak end starts even when recount finds a working agent",
  () => {
    const { stateDir, paths, controller, nowRef } = setupRuntime();
    const hostname = "box-force-72h";
    const staggerMs = autoUpdateStaggerMs(stateDir, hostname);
    const forceAt = T0 + AUTO_UPDATE_MIN_SOAK_MS + staggerMs + AUTO_UPDATE_FORCE_AFTER_MS;
    const tick = makeSelfUpdateAutoTick({ stateDir, controller, hostname, env: {}, ...alone });
    const working = [
      makeRuntimeThread(
        "busy",
        { status: "running", activeTurnId: TurnId.make("turn-busy") },
        forceAt - 1_000,
      ),
    ];

    return Effect.gen(function* () {
      yield* Effect.promise(() =>
        writeAutoUpdateState(stateDir, { version: "0.0.164", firstSeenAt: iso(T0) }),
      );
      nowRef.value = forceAt;
      yield* tick(forceAt);
      assert.isTrue(existsSync(paths.requestFile));
      assert.deepStrictEqual((yield* Effect.promise(() => readTurnsSnapshot(stateDir)))?.turns, [
        { threadId: "busy", turnId: "turn-busy" },
      ]);
      assert.isFalse(existsSync(join(stateDir, "self-update-intent.json")));
    }).pipe(provideThreads(() => working));
  },
);

effectIt.effect(
  "runtime tick: respects env opt-out, deferred updates, pulled versions, and console outages",
  () => {
    // 1. Disabled via env.
    const disabled = setupRuntime();
    const disabledTick = makeSelfUpdateAutoTick({
      stateDir: disabled.stateDir,
      controller: disabled.controller,
      hostname: "box-off",
      env: { [SELF_UPDATE_AUTO_ENV]: "off" },
    });

    // 2. Console unreachable: fetch rejects, never fails and writes nothing.
    const offline = setupRuntime({
      fetchImpl: (async () => {
        throw new Error("ECONNREFUSED");
      }) as unknown as typeof fetch,
    });
    const offlineTick = makeSelfUpdateAutoTick({
      stateDir: offline.stateDir,
      controller: offline.controller,
      hostname: "box-offline",
      env: {},
    });

    // 3. Deferred update holds auto-update; pulled release clears state file.
    let sums = SUMS;
    const active = setupRuntime({
      fetchImpl: (async () => new Response(sums, { status: 200 })) as unknown as typeof fetch,
    });
    const hostname = "box-deferred";
    const staggerMs = autoUpdateStaggerMs(active.stateDir, hostname);
    const soakEnd = T0 + AUTO_UPDATE_MIN_SOAK_MS + staggerMs;
    const activeTick = makeSelfUpdateAutoTick({
      stateDir: active.stateDir,
      controller: active.controller,
      hostname,
      env: {},
    });

    return Effect.gen(function* () {
      yield* disabledTick(T0);
      assert.isNull(yield* Effect.promise(() => readAutoUpdateState(disabled.stateDir)));

      yield* offlineTick(T0);
      assert.isFalse(existsSync(offline.paths.requestFile));
      assert.isNull(yield* Effect.promise(() => readAutoUpdateState(offline.stateDir)));

      // Deferred update stops automatic start.
      yield* Effect.promise(() =>
        writeAutoUpdateState(active.stateDir, { version: "0.0.164", firstSeenAt: iso(T0) }),
      );
      yield* Effect.promise(() => writeDeferredUpdate(active.stateDir, deferredUpdateFor(soakEnd)));
      active.nowRef.value = soakEnd + AUTO_UPDATE_QUIET_MS;
      yield* activeTick(soakEnd + AUTO_UPDATE_QUIET_MS);
      assert.isFalse(existsSync(active.paths.requestFile));

      // Release pulled: state file is cleared once controller refreshes.
      sums = `${SHA}  uno-work-server-0.0.163.tar.gz\n${SHA}  uno-work-server-latest.tar.gz\n`;
      const later = soakEnd + 60 * 60_000;
      active.nowRef.value = later;
      yield* activeTick(later);
      assert.isNull(yield* Effect.promise(() => readAutoUpdateState(active.stateDir)));
    }).pipe(provideThreads(() => []));
  },
);
