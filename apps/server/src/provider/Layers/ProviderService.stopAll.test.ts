/** The server stops: the desktop gives it about two seconds, however many chats there are. */
import { ProviderDriverKind, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import { Effect, Layer, Option } from "effect";

import { SqlitePersistenceMemory } from "../../persistence/Layers/Sqlite.ts";
import { ProviderSessionRuntimeRepositoryLive } from "../../persistence/Layers/ProviderSessionRuntime.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { AnalyticsService } from "../../telemetry/Services/AnalyticsService.ts";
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

it.effect("a stop writes down the chats that had an agent, not every chat there ever was", () =>
  Effect.gen(function* () {
    const directory = yield* ProviderSessionDirectory;
    const written: string[] = [];
    const add = (id: string, status: "running" | "stopped", activeTurnId: string | null) =>
      directory.upsert({
        threadId: ThreadId.make(id),
        provider: ProviderDriverKind.make("codex"),
        providerInstanceId: ProviderInstanceId.make("codex"),
        status,
        runtimePayload: { activeTurnId },
      });
    yield* add("long over", "stopped", null);
    yield* add("works", "running", "turn-1");
    yield* add("idle", "running", null);
    // Left by a server that was killed in between.
    yield* add("half stopped", "stopped", "turn-2");

    yield* Effect.gen(function* () {
      yield* ProviderService;
    }).pipe(
      Effect.provide(
        makeProviderServiceLive().pipe(
          Layer.provide(Layer.succeed(ProviderAdapterRegistry, makeAdapterRegistryMock({}))),
          Layer.provide(
            Layer.succeed(ProviderSessionDirectory, {
              ...directory,
              upsert: (binding) =>
                Effect.suspend(() => {
                  written.push(binding.threadId);
                  return directory.upsert(binding);
                }),
            }),
          ),
          Layer.provide(ServerSettingsService.layerTest()),
          Layer.provide(AnalyticsService.layerTest),
          Layer.provide(Layer.succeed(ProviderEventLoggers, NoOpProviderEventLoggers)),
        ),
      ),
    );

    assert.sameMembers(written, ["works", "idle", "half stopped"]);
    for (const id of ["long over", "works", "idle", "half stopped"]) {
      const binding = Option.getOrThrow(yield* directory.getBinding(ThreadId.make(id)));
      assert.strictEqual(binding.status, "stopped");
      assert.strictEqual(
        (binding.runtimePayload as { readonly activeTurnId: string | null }).activeTurnId,
        null,
      );
    }
  }).pipe(Effect.provide(directoryLayer)),
);
