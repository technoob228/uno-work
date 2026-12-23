/**
 * OpenCodeDriver — `ProviderDriver` for the OpenCode runtime.
 *
 * Mirrors the Codex / Claude drivers: a plain value whose `create()`
 * bundles `snapshot` / `adapter` / `textGeneration` closures over the
 * per-instance `OpenCodeSettings`.
 *
 * Two instances with different `serverUrl`s therefore talk to independent
 * OpenCode servers; when no `serverUrl` is set, the adapter + text-generation
 * shares spin up their own scoped child processes, and those child
 * processes are released when the registry scope closes.
 *
 * @module provider/Drivers/OpenCodeDriver
 */
import { OpenCodeSettings, ProviderDriverKind, type ServerProvider } from "@t3tools/contracts";
import { Duration, Effect, FileSystem, Option, Path, Schema, Stream } from "effect";
import { ChildProcessSpawner } from "effect/unstable/process";

import { makeOpenCodeTextGeneration } from "../../textGeneration/OpenCodeTextGeneration.ts";
import { ServerConfig } from "../../config.ts";
import { BrowserBridge } from "../../browserBridge.ts";
import { UnoAgentAccess } from "../../unoAgentAccess.ts";
import { UnoGatewayKey } from "../../unoGatewayKey.ts";
import { writeUnoWorkBriefFile } from "../../agentContext/unoWorkBrief.ts";
import { ProviderDriverError } from "../Errors.ts";
import { makeOpenCodeAdapter } from "../Layers/OpenCodeAdapter.ts";
import {
  customMcpServersGetter,
  sessionMcpServers,
  withOpenCodeMcpServers,
} from "../../mcp/customMcpServers.ts";
import {
  checkOpenCodeProviderStatus,
  makePendingOpenCodeProvider,
} from "../Layers/OpenCodeProvider.ts";
import { ProviderEventLoggers } from "../Layers/ProviderEventLoggers.ts";
import { makeManagedServerProvider } from "../makeManagedServerProvider.ts";
import { knownModelsFile } from "../openCodeKnownModels.ts";
import { OpenCodeRuntime } from "../opencodeRuntime.ts";
import {
  defaultProviderContinuationIdentity,
  type ProviderDriver,
  type ProviderInstance,
} from "../ProviderDriver.ts";
import type { ServerProviderDraft } from "../providerSnapshot.ts";
import { mergeProviderInstanceEnvironment } from "../ProviderInstanceEnvironment.ts";
import { currentHarnessBudget } from "../harnessBudget.ts";
import {
  fetchUnoModelsCatalogWithRetry,
  UNO_GATEWAY_OPENCODE_PROVIDER_ID,
  unoGatewayProviderForOpenCode,
  withOpenCodeProvider,
} from "./UnoDriver.ts";

const DRIVER_KIND = ProviderDriverKind.make("opencode");
/**
 * The periodic look is a few file checks while nothing here has changed; a
 * change (settings, sign-in, a new version) or a day since the last answer
 * starts a whole `serve` process to read the models again
 * (`openCodeKnownModels.ts`). "Refresh", a finished install and a sign-in
 * through Uno Work always ask at once.
 */
export const SNAPSHOT_REFRESH_INTERVAL = Duration.minutes(30);

export type OpenCodeDriverEnv =
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
  | OpenCodeRuntime
  | Path.Path
  | ProviderEventLoggers
  | BrowserBridge
  | UnoAgentAccess
  | ServerConfig;

const withInstanceIdentity =
  (input: {
    readonly instanceId: ProviderInstance["instanceId"];
    readonly displayName: string | undefined;
    readonly accentColor: string | undefined;
    readonly continuationGroupKey: string;
  }) =>
  (snapshot: ServerProviderDraft): ServerProvider => ({
    ...snapshot,
    instanceId: input.instanceId,
    driver: DRIVER_KIND,
    ...(input.displayName ? { displayName: input.displayName } : {}),
    ...(input.accentColor ? { accentColor: input.accentColor } : {}),
    continuation: { groupKey: input.continuationGroupKey },
  });

export const OpenCodeDriver: ProviderDriver<OpenCodeSettings, OpenCodeDriverEnv> = {
  driverKind: DRIVER_KIND,
  metadata: {
    displayName: "OpenCode",
    supportsMultipleInstances: true,
  },
  configSchema: OpenCodeSettings,
  defaultConfig: (): OpenCodeSettings => Schema.decodeSync(OpenCodeSettings)({}),
  create: ({
    instanceId,
    displayName,
    accentColor,
    environment,
    networkEnvironment,
    enabled,
    config,
  }) =>
    Effect.gen(function* () {
      const openCodeRuntime = yield* OpenCodeRuntime;
      const serverConfig = yield* ServerConfig;
      const eventLoggers = yield* ProviderEventLoggers;
      const browserBridge = yield* BrowserBridge;
      // One brief for every harness (agentContext/unoWorkBrief.md); the long
      // contracts are served on demand by the uno-work MCP server.
      const instructionsFilePath = writeUnoWorkBriefFile(serverConfig.stateDir);
      const unoAgentEnv = yield* (yield* UnoAgentAccess).environment();
      const processEnv: NodeJS.ProcessEnv = {
        ...unoAgentEnv,
        ...browserBridge.applyEnvironment(
          mergeProviderInstanceEnvironment(environment, undefined, networkEnvironment),
        ),
      };
      // Инструкции про браузер задаём через OPENCODE_CONFIG_CONTENT.instructions
      // (путь к файлу). opencode мержит этот источник с пользовательским
      // конфигом, дописывая наш файл к их собственным инструкциям.
      if (instructionsFilePath && !processEnv.OPENCODE_CONFIG_CONTENT) {
        processEnv.OPENCODE_CONFIG_CONTENT = JSON.stringify({
          $schema: "https://opencode.ai/config.json",
          instructions: [instructionsFilePath],
        });
      }
      // Uno AI out of the box: on a computer with a Uno gateway key, OpenCode
      // gets the gateway as one more provider, so it works right after it is
      // installed. Its own providers (a key, `opencode auth login`) stay as
      // they are. `UNO_WORK_OPENCODE_UNO_AI=0` in the instance's environment
      // turns it off. One quick look at the gateway's list: a slow gateway
      // must not hold OpenCode back. When nothing comes (a key minted a
      // second ago, a slow gateway) it still gets Smart and Fast, never no
      // Uno AI at all (walk 29.10: free models above a leftover Smart).
      const gatewayKey = yield* Effect.serviceOption(UnoGatewayKey);
      const unoApiKey = Option.isSome(gatewayKey) ? yield* gatewayKey.value.harnessKey() : "";
      if (unoApiKey.length > 0 && processEnv.UNO_WORK_OPENCODE_UNO_AI !== "0") {
        const catalog = yield* Effect.promise(() =>
          fetchUnoModelsCatalogWithRetry(unoApiKey, { delaysMs: [0] }).catch(() => ({})),
        );
        if (Object.keys(catalog).length === 0) {
          yield* Effect.logWarning("opencode.unoGateway.listUnavailable", {
            instanceId,
            using: "smart+fast",
          });
        }
        const unoProvider = unoGatewayProviderForOpenCode(catalog, { includedWhenEmpty: true });
        if (unoProvider !== null) {
          processEnv.OPENCODE_CONFIG_CONTENT = withOpenCodeProvider(
            processEnv.OPENCODE_CONFIG_CONTENT,
            UNO_GATEWAY_OPENCODE_PROVIDER_ID,
            unoProvider,
          );
          processEnv.UNO_API_KEY = unoApiKey;
        } else {
          yield* Effect.logWarning("opencode.unoGateway.unavailable", { instanceId });
        }
      }
      const continuationIdentity = defaultProviderContinuationIdentity({
        driverKind: DRIVER_KIND,
        instanceId,
      });
      const stampIdentity = withInstanceIdentity({
        instanceId,
        displayName,
        accentColor,
        continuationGroupKey: continuationIdentity.continuationKey,
      });
      const effectiveConfig = { ...config, enabled } satisfies OpenCodeSettings;

      const customMcpServers = yield* customMcpServersGetter;
      const adapter = yield* makeOpenCodeAdapter(effectiveConfig, {
        instanceId,
        environment: processEnv,
        bridgeEnvironment: (context) => {
          const bridge = browserBridge.scopedEnvironment(context);
          // This chat's MCP servers: built-in uno-work (per-thread token)
          // plus the owner's own. Per-thread opencode server, per-chat config.
          const configContent = withOpenCodeMcpServers(
            processEnv.OPENCODE_CONFIG_CONTENT,
            sessionMcpServers({
              bridgeEnvironment: bridge,
              custom: customMcpServers({ threadId: context.threadId }),
            }),
          );
          return configContent === undefined || configContent === processEnv.OPENCODE_CONFIG_CONTENT
            ? bridge
            : { ...bridge, OPENCODE_CONFIG_CONTENT: configContent };
        },
        // One `opencode serve` for all threads (see OpenCodeAdapterLiveOptions).
        shareServer: currentHarnessBudget().shareOpenCodeServer,
        sharedMcpToken: browserBridge.sharedMcpToken,
        ...(eventLoggers.native ? { nativeEventLogger: eventLoggers.native } : {}),
      });
      const textGeneration = yield* makeOpenCodeTextGeneration(effectiveConfig, processEnv);

      const checkProvider = (reuse: boolean) =>
        checkOpenCodeProviderStatus(effectiveConfig, serverConfig.cwd, processEnv, undefined, {
          file: knownModelsFile(serverConfig.providerStatusCacheDir, instanceId),
          reuse,
        }).pipe(Effect.map(stampIdentity), Effect.provideService(OpenCodeRuntime, openCodeRuntime));

      const snapshot = yield* makeManagedServerProvider<OpenCodeSettings>({
        getSettings: Effect.succeed(effectiveConfig),
        streamSettings: Stream.never,
        haveSettingsChanged: () => false,
        initialSnapshot: (settings) => stampIdentity(makePendingOpenCodeProvider(settings)),
        checkProvider: checkProvider(false),
        checkProviderUnasked: checkProvider(true),
        refreshInterval: SNAPSHOT_REFRESH_INTERVAL,
      }).pipe(
        Effect.mapError(
          (cause) =>
            new ProviderDriverError({
              driver: DRIVER_KIND,
              instanceId,
              detail: `Failed to build OpenCode snapshot: ${cause.message ?? String(cause)}`,
              cause,
            }),
        ),
      );

      return {
        instanceId,
        driverKind: DRIVER_KIND,
        continuationIdentity,
        displayName,
        accentColor,
        enabled,
        snapshot,
        adapter,
        textGeneration,
      } satisfies ProviderInstance;
    }),
};
