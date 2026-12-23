/** The disk is full for a moment while an agent works: that is no failure of its turn. */
import {
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  TurnId,
  type ProviderSession,
} from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import { Effect, Layer, Option, Stream } from "effect";

import { toPersistenceSqlError } from "../../persistence/Errors.ts";
import { ProviderSessionRuntimeRepositoryLive } from "../../persistence/Layers/ProviderSessionRuntime.ts";
import { SqlitePersistenceMemory } from "../../persistence/Layers/Sqlite.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { AnalyticsService } from "../../telemetry/Services/AnalyticsService.ts";
import { ProviderSessionDirectoryPersistenceError } from "../Errors.ts";
import type { ProviderAdapterError } from "../Errors.ts";
import type { ProviderAdapterShape } from "../Services/ProviderAdapter.ts";
import { ProviderAdapterRegistry } from "../Services/ProviderAdapterRegistry.ts";
import { ProviderService } from "../Services/ProviderService.ts";
import { ProviderSessionDirectory } from "../Services/ProviderSessionDirectory.ts";
import { makeAdapterRegistryMock } from "../testUtils/providerAdapterRegistryMock.ts";
import { NoOpProviderEventLoggers, ProviderEventLoggers } from "./ProviderEventLoggers.ts";
import { makeProviderServiceLive } from "./ProviderService.ts";
import { ProviderSessionDirectoryLive } from "./ProviderSessionDirectory.ts";

const directoryLayer = ProviderSessionDirectoryLive.pipe(
  Layer.provide(ProviderSessionRuntimeRepositoryLive.pipe(Layer.provide(SqlitePersistenceMemory))),
);
const codex = ProviderDriverKind.make("codex");
const threadId = ThreadId.make("thread-1");

const diskFull = new ProviderSessionDirectoryPersistenceError({
  operation: "ProviderSessionDirectory.upsert:upsert",
  detail: "Failed to execute",
  cause: toPersistenceSqlError("upsert")(
    Object.assign(new Error("database or disk is full"), { errno: 13 }),
  ),
});

it.live("a message the agent took is not told as an error when the disk is full", () =>
  Effect.gen(function* () {
    const directory = yield* ProviderSessionDirectory;
    let fullFor = 0;
    let taken = 0;
    const sessions: ProviderSession[] = [];
    const adapter = {
      provider: codex,
      capabilities: { sessionModelSwitch: "in-session" },
      startSession: (input: { readonly runtimeMode: ProviderSession["runtimeMode"] }) =>
        Effect.sync(() => {
          const now = new Date().toISOString();
          const session: ProviderSession = {
            provider: codex,
            providerInstanceId: ProviderInstanceId.make("codex"),
            status: "ready",
            runtimeMode: input.runtimeMode,
            threadId,
            cwd: process.cwd(),
            createdAt: now,
            updatedAt: now,
          };
          sessions.push(session);
          return session;
        }),
      sendTurn: () =>
        Effect.sync(() => {
          taken += 1;
          fullFor = 1;
          return { threadId, turnId: TurnId.make("turn-1") };
        }),
      hasSession: () => Effect.succeed(sessions.length > 0),
      listSessions: () => Effect.succeed(sessions),
      stopAll: () => Effect.void,
      streamEvents: Stream.empty,
    } as unknown as ProviderAdapterShape<ProviderAdapterError>;

    yield* Effect.gen(function* () {
      const provider = yield* ProviderService;
      yield* provider.startSession(threadId, {
        provider: codex,
        providerInstanceId: ProviderInstanceId.make("codex"),
        threadId,
        cwd: process.cwd(),
        runtimeMode: "full-access",
      });
      const turn = yield* provider.sendTurn({ threadId, input: "hello", attachments: [] });
      assert.strictEqual(turn.turnId, "turn-1");
      assert.strictEqual(taken, 1);
      // Written after all: the next server knows which conversation to go on with.
      const binding = Option.getOrThrow(yield* directory.getBinding(threadId));
      assert.deepInclude(binding.runtimePayload, { activeTurnId: "turn-1" });
    }).pipe(
      Effect.provide(
        makeProviderServiceLive().pipe(
          Layer.provide(
            Layer.succeed(ProviderAdapterRegistry, makeAdapterRegistryMock({ [codex]: adapter })),
          ),
          Layer.provide(
            Layer.succeed(ProviderSessionDirectory, {
              ...directory,
              upsert: (binding) =>
                Effect.suspend(() =>
                  fullFor-- > 0 ? Effect.fail(diskFull) : directory.upsert(binding),
                ),
            }),
          ),
          Layer.provide(ServerSettingsService.layerTest()),
          Layer.provide(AnalyticsService.layerTest),
          Layer.provide(Layer.succeed(ProviderEventLoggers, NoOpProviderEventLoggers)),
        ),
      ),
    );
  }).pipe(Effect.provide(directoryLayer)),
);
