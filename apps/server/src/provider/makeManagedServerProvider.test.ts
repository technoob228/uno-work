import { describe, it, assert } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { createModelCapabilities } from "@t3tools/shared/model";
import { Deferred, Duration, Effect, Fiber, PubSub, Ref, Stream } from "effect";
import { TestClock } from "effect/testing";

import {
  CREATION_PROBE_REUSE_WINDOW,
  makeManagedServerProvider,
  SIGN_IN_WATCH_INTERVAL,
} from "./makeManagedServerProvider.ts";

const emptyCapabilities = createModelCapabilities({ optionDescriptors: [] });
const fastModeCapabilities = createModelCapabilities({
  optionDescriptors: [
    {
      id: "fastMode",
      label: "Fast Mode",
      type: "boolean",
    },
  ],
});

interface TestSettings {
  readonly enabled: boolean;
}

const initialSnapshot: ServerProvider = {
  instanceId: ProviderInstanceId.make("codex"),
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: null,
  status: "warning",
  auth: { status: "unknown" },
  checkedAt: "2026-04-10T00:00:00.000Z",
  message: "Checking provider availability...",
  models: [],
  slashCommands: [],
  skills: [],
};

const refreshedSnapshot: ServerProvider = {
  instanceId: ProviderInstanceId.make("codex"),
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-04-10T00:00:01.000Z",
  models: [],
  slashCommands: [],
  skills: [],
};

const enrichedSnapshot: ServerProvider = {
  ...refreshedSnapshot,
  checkedAt: "2026-04-10T00:00:02.000Z",
  models: [
    {
      slug: "composer-2",
      name: "Composer 2",
      isCustom: false,
      capabilities: fastModeCapabilities,
    },
  ],
};

const refreshedSnapshotSecond: ServerProvider = {
  ...refreshedSnapshot,
  checkedAt: "2026-04-10T00:00:03.000Z",
  message: "Refreshed provider availability again.",
};

const enrichedSnapshotSecond: ServerProvider = {
  ...refreshedSnapshotSecond,
  checkedAt: "2026-04-10T00:00:04.000Z",
  models: [
    {
      slug: "gpt-5.4",
      name: "GPT-5.4",
      isCustom: false,
      capabilities: emptyCapabilities,
    },
  ],
};

describe("makeManagedServerProvider", () => {
  it.effect(
    "runs the initial provider check in the background and streams the refreshed snapshot",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const checkCalls = yield* Ref.make(0);
          const releaseCheck = yield* Deferred.make<void>();
          const provider = yield* makeManagedServerProvider<TestSettings>({
            getSettings: Effect.succeed({ enabled: true }),
            streamSettings: Stream.empty,
            haveSettingsChanged: (previous, next) => previous.enabled !== next.enabled,
            initialSnapshot: () => initialSnapshot,
            checkProvider: Ref.update(checkCalls, (count) => count + 1).pipe(
              Effect.flatMap(() => Deferred.await(releaseCheck)),
              Effect.as(refreshedSnapshot),
            ),
            refreshInterval: "1 hour",
          });

          const initial = yield* provider.getSnapshot;
          assert.deepStrictEqual(initial, initialSnapshot);

          const updatesFiber = yield* Stream.take(provider.streamChanges, 1).pipe(
            Stream.runCollect,
            Effect.forkChild,
          );
          yield* Effect.yieldNow;

          yield* Deferred.succeed(releaseCheck, undefined);

          const updates = Array.from(yield* Fiber.join(updatesFiber));
          const latest = yield* provider.getSnapshot;

          assert.deepStrictEqual(updates, [refreshedSnapshot]);
          assert.deepStrictEqual(latest, refreshedSnapshot);
          assert.strictEqual(yield* Ref.get(checkCalls), 1);
        }),
      ),
  );

  it.effect("reruns the provider check when streamed settings change", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const settingsRef = yield* Ref.make<TestSettings>({ enabled: true });
        const settingsChanges = yield* PubSub.unbounded<TestSettings>();
        const checkCalls = yield* Ref.make(0);
        const releaseInitialCheck = yield* Deferred.make<void>();
        const releaseSettingsCheck = yield* Deferred.make<void>();
        const provider = yield* makeManagedServerProvider<TestSettings>({
          getSettings: Ref.get(settingsRef),
          streamSettings: Stream.fromPubSub(settingsChanges),
          haveSettingsChanged: (previous, next) => previous.enabled !== next.enabled,
          initialSnapshot: () => initialSnapshot,
          checkProvider: Ref.updateAndGet(checkCalls, (count) => count + 1).pipe(
            Effect.flatMap((count) =>
              count === 1
                ? Deferred.await(releaseInitialCheck).pipe(Effect.as(refreshedSnapshot))
                : Deferred.await(releaseSettingsCheck).pipe(Effect.as(refreshedSnapshotSecond)),
            ),
          ),
          refreshInterval: "1 hour",
        });

        const updatesFiber = yield* Stream.take(provider.streamChanges, 2).pipe(
          Stream.runCollect,
          Effect.forkChild,
        );
        yield* Effect.yieldNow;

        yield* Deferred.succeed(releaseInitialCheck, undefined);
        yield* Ref.set(settingsRef, { enabled: false });
        yield* PubSub.publish(settingsChanges, { enabled: false });
        yield* Deferred.succeed(releaseSettingsCheck, undefined);

        const updates = Array.from(yield* Fiber.join(updatesFiber));
        const latest = yield* provider.getSnapshot;

        assert.deepStrictEqual(updates, [refreshedSnapshot, refreshedSnapshotSecond]);
        assert.deepStrictEqual(latest, refreshedSnapshotSecond);
        assert.strictEqual(yield* Ref.get(checkCalls), 2);
      }),
    ),
  );

  it.effect("streams supplemental snapshot updates after the base provider check completes", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const releaseEnrichment = yield* Deferred.make<void>();
        const releaseCheck = yield* Deferred.make<void>();
        const provider = yield* makeManagedServerProvider<TestSettings>({
          getSettings: Effect.succeed({ enabled: true }),
          streamSettings: Stream.empty,
          haveSettingsChanged: (previous, next) => previous.enabled !== next.enabled,
          initialSnapshot: () => initialSnapshot,
          checkProvider: Deferred.await(releaseCheck).pipe(Effect.as(refreshedSnapshot)),
          enrichSnapshot: ({ publishSnapshot }) =>
            Deferred.await(releaseEnrichment).pipe(
              Effect.flatMap(() => publishSnapshot(enrichedSnapshot)),
            ),
          refreshInterval: "1 hour",
        });

        const updatesFiber = yield* Stream.take(provider.streamChanges, 2).pipe(
          Stream.runCollect,
          Effect.forkChild,
        );
        yield* Effect.yieldNow;

        yield* Deferred.succeed(releaseCheck, undefined);

        yield* Deferred.succeed(releaseEnrichment, undefined);

        const updates = Array.from(yield* Fiber.join(updatesFiber));
        const latest = yield* provider.getSnapshot;

        assert.deepStrictEqual(updates, [refreshedSnapshot, enrichedSnapshot]);
        assert.deepStrictEqual(latest, enrichedSnapshot);
      }),
    ),
  );

  // A new or rebuilt instance is refreshed by the registry right after its
  // own creation probe starts: one probe must serve both.
  it.effect("a refresh during the creation probe reuses it instead of probing again", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const checks = yield* Ref.make(0);
        const releaseCheck = yield* Deferred.make<void>();
        const provider = yield* makeManagedServerProvider<TestSettings>({
          getSettings: Effect.succeed({ enabled: true }),
          streamSettings: Stream.empty,
          haveSettingsChanged: () => false,
          initialSnapshot: () => initialSnapshot,
          checkProvider: Ref.update(checks, (count) => count + 1).pipe(
            Effect.andThen(Deferred.await(releaseCheck)),
            Effect.as(refreshedSnapshot),
          ),
          refreshInterval: "1 hour",
        });
        yield* Effect.yieldNow;
        const refreshing = yield* provider.refresh.pipe(Effect.forkChild);
        yield* Effect.yieldNow;
        yield* Deferred.succeed(releaseCheck, undefined);
        assert.deepStrictEqual(yield* Fiber.join(refreshing), refreshedSnapshot);
        assert.strictEqual(yield* Ref.get(checks), 1);

        // Later refreshes ("Refresh", installs) probe for real.
        yield* TestClock.adjust(CREATION_PROBE_REUSE_WINDOW);
        yield* TestClock.adjust("1 millis");
        yield* provider.refresh;
        assert.strictEqual(yield* Ref.get(checks), 2);
      }),
    ),
  );

  it.effect("ignores stale enrichment callbacks after a newer refresh advances generation", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const publishCallbacks: Array<(snapshot: ServerProvider) => Effect.Effect<void>> = [];
        const refreshCount = yield* Ref.make(0);
        const firstCallbackReady = yield* Deferred.make<void>();
        const secondCallbackReady = yield* Deferred.make<void>();
        const allowFirstRefresh = yield* Deferred.make<void>();
        const provider = yield* makeManagedServerProvider<TestSettings>({
          getSettings: Effect.succeed({ enabled: true }),
          streamSettings: Stream.empty,
          haveSettingsChanged: (previous, next) => previous.enabled !== next.enabled,
          initialSnapshot: () => initialSnapshot,
          checkProvider: Ref.updateAndGet(refreshCount, (count) => count + 1).pipe(
            Effect.flatMap((count) =>
              count === 1
                ? Deferred.await(allowFirstRefresh).pipe(Effect.as(refreshedSnapshot))
                : Effect.succeed(refreshedSnapshotSecond),
            ),
          ),
          enrichSnapshot: ({ publishSnapshot }) =>
            Effect.gen(function* () {
              publishCallbacks.push(publishSnapshot);
              if (publishCallbacks.length === 1) {
                yield* Deferred.succeed(firstCallbackReady, undefined).pipe(Effect.ignore);
              } else if (publishCallbacks.length === 2) {
                yield* Deferred.succeed(secondCallbackReady, undefined).pipe(Effect.ignore);
              }
            }),
          refreshInterval: "1 hour",
        });

        const updatesFiber = yield* Stream.take(provider.streamChanges, 3).pipe(
          Stream.runCollect,
          Effect.forkChild,
        );
        yield* Effect.yieldNow;

        yield* Deferred.succeed(allowFirstRefresh, undefined);
        yield* Deferred.await(firstCallbackReady);

        // Past the window in which a refresh reuses the creation probe.
        yield* TestClock.adjust(CREATION_PROBE_REUSE_WINDOW);
        yield* TestClock.adjust("1 millis");
        yield* provider.refresh;
        yield* Deferred.await(secondCallbackReady);

        yield* publishCallbacks[0]!(enrichedSnapshot);
        yield* publishCallbacks[1]!(enrichedSnapshotSecond);

        const updates = Array.from(yield* Fiber.join(updatesFiber));
        const latest = yield* provider.getSnapshot;

        assert.deepStrictEqual(updates, [
          refreshedSnapshot,
          refreshedSnapshotSecond,
          enrichedSnapshotSecond,
        ]);
        assert.deepStrictEqual(latest, enrichedSnapshotSecond);
      }),
    ),
  );

  it.effect("backs off periodic re-probes while the provider is not installed", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const checkCalls = yield* Ref.make(0);
        const notInstalledSnapshot: ServerProvider = {
          ...refreshedSnapshot,
          installed: false,
          status: "error",
          message: "Codex CLI (`codex`) is not installed or not on PATH.",
        };
        const provider = yield* makeManagedServerProvider<TestSettings>({
          getSettings: Effect.succeed({ enabled: true }),
          streamSettings: Stream.empty,
          haveSettingsChanged: (previous, next) => previous.enabled !== next.enabled,
          initialSnapshot: () => ({ ...initialSnapshot, installed: false }),
          checkProvider: Ref.update(checkCalls, (count) => count + 1).pipe(
            Effect.as(notInstalledSnapshot),
          ),
          refreshInterval: "60 seconds",
        });

        // Let the forked initial probe land.
        yield* TestClock.adjust(Duration.millis(1));
        assert.strictEqual(yield* Ref.get(checkCalls), 1);

        // Nine ticks with a not-installed snapshot: every one is skipped.
        for (let tick = 0; tick < 9; tick++) {
          yield* TestClock.adjust(Duration.seconds(60));
        }
        assert.strictEqual(yield* Ref.get(checkCalls), 1);

        // The tenth tick re-probes.
        yield* TestClock.adjust(Duration.seconds(60));
        assert.strictEqual(yield* Ref.get(checkCalls), 2);

        // Manual refresh is never gated by the backoff.
        yield* provider.refresh;
        assert.strictEqual(yield* Ref.get(checkCalls), 3);
      }),
    ),
  );

  it.effect("sees a sign-in made outside Work in seconds, then stops looking", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const checkCalls = yield* Ref.make(0);
        const looks = yield* Ref.make(0);
        const trace = yield* Ref.make("-");
        const signedOut: ServerProvider = {
          ...refreshedSnapshot,
          status: "error",
          auth: { status: "unauthenticated" },
        };
        const signedIn: ServerProvider = {
          ...refreshedSnapshot,
          auth: { status: "authenticated", type: "antigravity", label: "Antigravity" },
        };
        const provider = yield* makeManagedServerProvider<TestSettings>({
          getSettings: Effect.succeed({ enabled: true }),
          streamSettings: Stream.empty,
          haveSettingsChanged: (previous, next) => previous.enabled !== next.enabled,
          initialSnapshot: () => initialSnapshot,
          checkProvider: Ref.update(checkCalls, (count) => count + 1).pipe(
            Effect.andThen(Ref.get(trace)),
            Effect.map((now) => (now === "-" ? signedOut : signedIn)),
          ),
          refreshInterval: "5 minutes",
          signInWatch: {
            trace: Ref.update(looks, (count) => count + 1).pipe(Effect.andThen(Ref.get(trace))),
          },
        });
        yield* TestClock.adjust(Duration.millis(1));

        // Nothing changed on the disk: a look costs no full check.
        for (let tick = 0; tick < 3; tick++) yield* TestClock.adjust(SIGN_IN_WATCH_INTERVAL);
        assert.strictEqual(yield* Ref.get(checkCalls), 1);
        assert.strictEqual(yield* Ref.get(looks), 3);

        yield* Ref.set(trace, "written");
        yield* TestClock.adjust(SIGN_IN_WATCH_INTERVAL);
        assert.strictEqual(yield* Ref.get(checkCalls), 2);
        assert.strictEqual((yield* provider.getSnapshot).auth.status, "authenticated");

        // Signed in: no more looks.
        const looked = yield* Ref.get(looks);
        for (let tick = 0; tick < 3; tick++) yield* TestClock.adjust(SIGN_IN_WATCH_INTERVAL);
        assert.strictEqual(yield* Ref.get(looks), looked);
      }),
    ),
  );

  it.effect("a heavy check runs only when somebody asks for it", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const calls: string[] = [];
        const check = (name: string) =>
          Effect.sync(() => {
            calls.push(name);
            return refreshedSnapshot;
          });
        const provider = yield* makeManagedServerProvider<TestSettings>({
          getSettings: Effect.succeed({ enabled: true }),
          streamSettings: Stream.empty,
          haveSettingsChanged: (previous, next) => previous.enabled !== next.enabled,
          initialSnapshot: () => initialSnapshot,
          checkProvider: check("asked"),
          checkProviderUnasked: check("unasked"),
          refreshInterval: "60 seconds",
        });
        // The registry's look at a new instance takes the creation check's answer.
        yield* provider.refreshUnasked!;
        assert.deepStrictEqual(calls, ["unasked"]);
        yield* TestClock.adjust(Duration.seconds(60));
        yield* provider.refreshUnasked!;
        assert.deepStrictEqual(calls, ["unasked", "unasked", "unasked"]);
        yield* provider.refresh;
        assert.deepStrictEqual(calls, ["unasked", "unasked", "unasked", "asked"]);
      }),
    ),
  );

  it.effect("keeps the periodic re-probe cadence while the provider is installed", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const checkCalls = yield* Ref.make(0);
        const provider = yield* makeManagedServerProvider<TestSettings>({
          getSettings: Effect.succeed({ enabled: true }),
          streamSettings: Stream.empty,
          haveSettingsChanged: (previous, next) => previous.enabled !== next.enabled,
          initialSnapshot: () => initialSnapshot,
          checkProvider: Ref.update(checkCalls, (count) => count + 1).pipe(
            Effect.as(refreshedSnapshot),
          ),
          refreshInterval: "60 seconds",
        });
        yield* provider.getSnapshot;

        yield* TestClock.adjust(Duration.millis(1));
        const initialCalls = yield* Ref.get(checkCalls);

        yield* TestClock.adjust(Duration.seconds(60));
        assert.strictEqual(yield* Ref.get(checkCalls), initialCalls + 1);

        yield* TestClock.adjust(Duration.seconds(60));
        assert.strictEqual(yield* Ref.get(checkCalls), initialCalls + 2);
      }),
    ),
  );
});
