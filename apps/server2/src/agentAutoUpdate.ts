/**
 * Keeps Claude Code and Codex at npm's `latest` with nobody doing anything
 * (Misha, 21.12: "let Claude in Uno Work update itself"; 17.12: automation
 * belongs under the hood, not in a warning or a button). A model that came
 * out today is in the list today.
 *
 * Work downloads its own copy beside the person's install and switches to it
 * once it passed a check without tokens (agentCli/agentCliUpdater.ts); every
 * launch picks the newer of the two (agentCli/agentCliStore.ts). One switch,
 * Settings → About → "Keep Claude and Codex up to date"
 * (`agentAutoUpdate.enabled`, on by default); off, it looks for nothing and
 * new launches are the person's own CLI again.
 *
 * Not here: Gemini CLI and Grok (the Update button, as before) — each needs a
 * check without a sign-in of its own (ACP) and its launches routed through the
 * store; nobody has written those. OpenCode is pinned. Windows:
 * `agentCliSupported`.
 *
 * Downloads use the network exit of the connection they are for, like the
 * Update button; an exit that is down fails the look, nothing goes around it.
 *
 * The loop wakes once a minute and compares with the clock, so a laptop that
 * slept through its look has it right after waking. On the same tick it
 * notices a version the other daemon on this computer switched to
 * (`apps/server` and `apps/server2` share the copies) and re-reads the
 * provider, so its models are there without a restart.
 *
 * @module agentAutoUpdate
 */
import {
  defaultInstanceIdForDriver,
  ProviderDriverKind,
  type ProviderInstanceConfig,
  ProviderInstanceId,
  type ServerSettings,
} from "@t3tools/contracts";
import { Duration, Effect, Layer, Option } from "effect";

import { probeAgentCli } from "./agentCli/agentCliProbe.ts";
import {
  activeOwnCli,
  AGENT_CLI_KINDS,
  type AgentCliKind,
  agentCliSupported,
  agentCliUpdatesItself,
  isDefaultAgentCli,
  ownAgentClisEnabled,
} from "./agentCli/agentCliStore.ts";
import { type AgentCliUpdateResult, updateAgentCli } from "./agentCli/agentCliUpdater.ts";
import { type NetworkExitEnvironment, NetworkService } from "./network/NetworkService.ts";
import { createProxiedFetch } from "./network/proxiedFetch.ts";
import { deriveProviderInstanceConfigMap } from "./provider/Layers/ProviderInstanceRegistryHydration.ts";
import { mergeProviderInstanceEnvironment } from "./provider/ProviderInstanceEnvironment.ts";
import { ProviderRegistry } from "./provider/Services/ProviderRegistry.ts";
import { ServerSettingsService } from "./serverSettings.ts";

/** The start of the daemon is busy enough: providers are checked, chats reopen. */
const FIRST_LOOK_MS = 2 * 60_000;
const LOOK_EVERY_MS = 30 * 60_000;
/** The other daemon is at it, or a pause is running: see how it went before long. */
const LOOK_AGAIN_MS = 2 * 60_000;
const TICK = Duration.minutes(1);

const DRIVER_BY_KIND = {
  claude: ProviderDriverKind.make("claudeAgent"),
  codex: ProviderDriverKind.make("codex"),
} as const satisfies Record<AgentCliKind, ProviderDriverKind>;

export interface AutoUpdatedConnection {
  readonly instanceId: ProviderInstanceId;
  readonly instance: ProviderInstanceConfig;
}

/** The connections that run the default CLI: enabled, no path of their own. The main one first. */
export function autoUpdatedConnections(
  kind: AgentCliKind,
  settings: ServerSettings,
): ReadonlyArray<AutoUpdatedConnection> {
  const main = defaultInstanceIdForDriver(DRIVER_BY_KIND[kind]);
  return Object.entries(deriveProviderInstanceConfigMap(settings))
    .map(([id, instance]) => ({ instanceId: ProviderInstanceId.make(id), instance }))
    .filter(({ instance }) => {
      if (instance.driver !== DRIVER_BY_KIND[kind] || instance.enabled === false) return false;
      const config = (instance.config ?? {}) as {
        readonly enabled?: unknown;
        readonly binaryPath?: unknown;
      };
      return (
        config.enabled !== false &&
        isDefaultAgentCli(
          kind,
          typeof config.binaryPath === "string" ? config.binaryPath : undefined,
        )
      );
    })
    .toSorted((a, b) => Number(b.instanceId === main) - Number(a.instanceId === main));
}

/** For "Update everything": is this driver one that needs no button on this computer? */
export function driverUpdatesItself(driver: string, settings: ServerSettings): boolean {
  const kind = AGENT_CLI_KINDS.find((candidate) => DRIVER_BY_KIND[candidate] === driver);
  if (kind === undefined) return false;
  const main = autoUpdatedConnections(kind, settings)[0];
  return (
    main?.instanceId === defaultInstanceIdForDriver(DRIVER_BY_KIND[kind]) &&
    agentCliUpdatesItself({
      kind,
      binaryPath: undefined,
      enabled: settings.agentAutoUpdate.enabled,
    })
  );
}

/** When to look next, on the wall clock. A clock set back must not postpone it for hours. */
export function isLookDue(nextLook: number, now: number): boolean {
  return now >= nextLook || nextLook - now > LOOK_EVERY_MS;
}

export function nextLookAfter(outcome: AgentCliUpdateResult["outcome"], now: number): number {
  return now + (outcome === "busy" || outcome === "paused" ? LOOK_AGAIN_MS : LOOK_EVERY_MS);
}

/** Where a chat of this connection looks for its CLI (ClaudeDriver.ts, CodexDriver.ts): PATH, exit, own variables. */
export function connectionEnvironment(
  instance: ProviderInstanceConfig,
  networkEnvironment?: NetworkExitEnvironment,
): NodeJS.ProcessEnv {
  return mergeProviderInstanceEnvironment(instance.environment, undefined, networkEnvironment);
}

const lookFor = (kind: AgentCliKind, { instance }: AutoUpdatedConnection) =>
  Effect.gen(function* () {
    const networkService = Option.getOrUndefined(yield* Effect.serviceOption(NetworkService));
    const networkEnvironment =
      networkService && instance.networkExitId
        ? yield* networkService.acquireExitEnvironment(instance.networkExitId)
        : undefined;
    const env = connectionEnvironment(instance, networkEnvironment);
    return yield* Effect.tryPromise(() =>
      updateAgentCli(kind, { env, fetch: createProxiedFetch(() => env), probe: probeAgentCli }),
    );
  }).pipe(Effect.scoped);

const report = (kind: AgentCliKind, result: AgentCliUpdateResult) => {
  switch (result.outcome) {
    case "updated":
      return Effect.logInfo("agent CLI updated", { kind, ...result });
    case "rejected":
      return Effect.logWarning("agent CLI: the new build failed its check, staying", {
        kind,
        ...result,
      });
    case "failed":
      return Effect.logWarning("agent CLI: update put off", { kind, ...result });
    default:
      return Effect.void;
  }
};

export const AgentAutoUpdateLive = Layer.effectDiscard(
  Effect.gen(function* () {
    if (!agentCliSupported()) return;
    const registry = yield* ProviderRegistry;
    const serverSettings = yield* ServerSettingsService;
    const startedAt = Date.now();
    const nextLook: Record<AgentCliKind, number> = {
      claude: startedAt + FIRST_LOOK_MS,
      codex: startedAt + FIRST_LOOK_MS,
    };
    // What new launches run; the switch changes it like an update does.
    const activeVersion = (kind: AgentCliKind) =>
      ownAgentClisEnabled() ? activeOwnCli(kind)?.version : undefined;
    const seenVersion: Record<AgentCliKind, string | undefined> = {
      claude: activeVersion("claude"),
      codex: activeVersion("codex"),
    };

    const tick = (kind: AgentCliKind) =>
      Effect.gen(function* () {
        const settings = yield* serverSettings.getSettings;
        const connections = autoUpdatedConnections(kind, settings);
        const main = connections[0];
        if (!main) return;
        if (settings.agentAutoUpdate.enabled && isLookDue(nextLook[kind], Date.now())) {
          // Moved on first: a look that dies is not repeated every minute.
          nextLook[kind] = Date.now() + LOOK_EVERY_MS;
          const result = yield* lookFor(kind, main);
          nextLook[kind] = nextLookAfter(result.outcome, Date.now());
          yield* report(kind, result);
        }
        const version = activeVersion(kind);
        if (version === seenVersion[kind]) return;
        seenVersion[kind] = version;
        yield* Effect.forEach(
          connections,
          ({ instanceId }) => registry.refreshInstance(instanceId),
          {
            discard: true,
          },
        );
      }).pipe(
        // The cause, not just the error: nothing that goes wrong in one look may end the loop.
        Effect.catchCause((cause) => Effect.logWarning("agent CLI: look failed", { kind, cause })),
      );

    yield* Effect.sleep(TICK).pipe(
      Effect.andThen(Effect.forEach(AGENT_CLI_KINDS, tick, { discard: true })),
      Effect.forever,
      Effect.forkScoped,
    );
  }),
);
