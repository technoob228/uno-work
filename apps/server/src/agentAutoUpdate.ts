/**
 * Quietly keeps Claude Code, Codex, Gemini CLI and Grok at npm's `latest` —
 * a new model (Claude Opus 5.6 and Sonnet 5.6, 21.12) should show up in
 * Uno Work the day it ships, with nobody touching Settings (Misha, 09.11:
 * "names should pull themselves in"; 17.12: automation belongs under the
 * hood, not in a warning or a button). OpenCode is pinned
 * (`UPDATABLE_AGENTS`) and never touched here. Settings → Agents has one
 * switch, on by default (`agentAutoUpdate.enabled`); a person's own
 * "Install" / "Update" click in Settings ignores all of this.
 *
 * Safety, in the order it matters:
 *
 * 1. One driver at a time, one install at a time — HarnessSetupService's own
 *    per-driver job lock (a manual click while this runs is refused with
 *    "already running", same as two manual clicks would be) plus, since
 *    server and server2 (Work 2.0) can run side by side on one machine and
 *    share one global npm-managed CLI, a cross-process lock on disk
 *    (`acquireCrossProcessInstallLock`) so the two daemons never both start
 *    installing the same driver at once; the daemon that loses just skips
 *    this look and tries again next time.
 * 2. A version that already failed its post-install probe is never
 *    installed again by itself ({@link AgentAutoUpdateBlock.version}); any
 *    failure pauses that driver for {@link AUTO_UPDATE_PAUSE_AFTER_FAILURE}
 *    before the next look ({@link AgentAutoUpdateBlock.pausedUntil}) — no
 *    retry loop on a build that just broke.
 * 3. After a successful install, the same no-token local probe every
 *    provider already runs on its own timer (ClaudeProvider.ts and
 *    friends — one local CLI start for the account and model list, no
 *    request to a model) decides whether the new build is healthy. Not
 *    healthy → reinstall {@link AgentAutoUpdateSettings.lastGood} and record
 *    the failure; nothing recorded yet (first run) → just record the
 *    failure and move on, nothing to roll back to.
 * 4. Every look: `agentUpdateStatuses` only ever proposes a version for an
 *    agent `installed` and `managed` here (npm's own tree) — a Claude Code
 *    put down by its own native installer, Homebrew, or anything else not
 *    under `node_modules` is left alone; its provider card lights "Update"
 *    on its own (`behindNpmLatest`, ClaudeProvider.ts) for a person to run
 *    by hand.
 * 5. Downloads go through `latestNpmVersion`'s existing proxied fetch and
 *    through the install job's own per-instance network exit
 *    (`resolveInstallEnvironment`, HarnessSetupService.ts) — the same path
 *    Settings → Agents → Update already uses, no new way around a clean IP.
 *
 * Not guarded here: a turn already running on the driver being updated.
 * `npm install -g` extracts to a temp folder and renames it into place — a
 * process that already started keeps its own open file on Linux/macOS, so
 * an update in flight does not kill it (unlike Uno Work updating itself,
 * which stops the whole daemon — see selfUpdateTurns.ts, a different and
 * much bigger problem). The narrow risk left is a turn that starts in the
 * same instant as the rename; not worth wiring in turn tracking for an
 * install that takes a few seconds.
 *
 * @module agentAutoUpdate
 */
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import {
  ProviderDriverKind,
  type ProviderSetupJobId,
  type ServerProvider,
} from "@t3tools/contracts";
import { UPDATABLE_AGENTS, type UpdatableAgentDriver } from "@t3tools/shared/agentVersions";
import { Duration, Effect, Layer, Option, Result, Schedule } from "effect";

import {
  agentUpdateStatuses,
  findInstalledBin,
  makeNetworkAwareLatest,
  type AgentUpdateDeps,
} from "./agentUpdates.ts";
import { NetworkService } from "./network/NetworkService.ts";
import { deriveProviderInstanceConfigMap } from "./provider/Layers/ProviderInstanceRegistryHydration.ts";
import { HarnessSetup } from "./provider/setup/HarnessSetupService.ts";
import { ProviderRegistry } from "./provider/Services/ProviderRegistry.ts";
import { ServerSettingsService } from "./serverSettings.ts";

/** How often the quiet check looks for a newer build. */
export const AUTO_UPDATE_CHECK_INTERVAL = Duration.minutes(30);
/** A driver whose last auto-update failed sits out this long before the next try. */
export const AUTO_UPDATE_PAUSE_AFTER_FAILURE = Duration.hours(6);
const INSTALL_POLL_INTERVAL = Duration.seconds(2);
/** Slightly over HarnessSetupService's own INSTALL_JOB_TIMEOUT_MS (15 min). */
const INSTALL_POLL_MAX = Duration.minutes(16);

/**
 * server and server2 (Work 2.0) can run side by side on one machine and
 * share one global, npm-managed Claude/Codex/Gemini/Grok — two daemons, two
 * heaps, so HarnessSetupService's own per-driver job lock (an in-memory
 * `Map`) never sees the other process. `mkdir` without `recursive` is atomic
 * on POSIX even across processes, so a lock directory under the shared
 * `os.tmpdir()` (one machine, one /tmp) is a real cross-process mutex.
 */
export const CROSS_PROCESS_LOCK_DIR = path.join(os.tmpdir(), "uno-work-agent-autoupdate-locks");
/** Comfortably over INSTALL_POLL_MAX — a lock this old is a dead process's leftover. */
const CROSS_PROCESS_LOCK_STALE_AFTER = Duration.minutes(20);

interface CrossProcessLockOwner {
  readonly pid: number;
  readonly startedAt: number;
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Best-effort: a lock whose owner can't be read or is gone/stale is reclaimed, not trusted. */
async function readLockOwner(dir: string): Promise<CrossProcessLockOwner | undefined> {
  try {
    return JSON.parse(
      await readFile(path.join(dir, "owner.json"), "utf8"),
    ) as CrossProcessLockOwner;
  } catch {
    return undefined;
  }
}

/**
 * The lock directory's own age, for the brief window between `mkdir`
 * succeeding and `owner.json` landing in it — a missing owner file there
 * means "being claimed right now", not "stale"; only an old missing file is.
 */
async function lockDirAgeMs(dir: string): Promise<number> {
  try {
    return Date.now() - (await stat(dir)).ctimeMs;
  } catch {
    return 0; // raced away entirely — treat as freshly gone, not stale
  }
}

/**
 * Acquire the machine-wide lock for installing `driver`, or report that
 * another Work daemon on this same machine already holds it. One retry
 * after clearing a stale lock (dead PID or past
 * {@link CROSS_PROCESS_LOCK_STALE_AFTER}) — never a loop.
 */
export async function acquireCrossProcessInstallLock(
  driver: UpdatableAgentDriver,
  retrying = false,
): Promise<boolean> {
  const dir = path.join(CROSS_PROCESS_LOCK_DIR, driver);
  try {
    await mkdir(CROSS_PROCESS_LOCK_DIR, { recursive: true });
    await mkdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    if (retrying) return false; // already cleared one stale lock this call — don't loop
    const owner = await readLockOwner(dir);
    const staleMs = Duration.toMillis(CROSS_PROCESS_LOCK_STALE_AFTER);
    const stale = owner
      ? Date.now() - owner.startedAt > staleMs || !isProcessAlive(owner.pid)
      : (await lockDirAgeMs(dir)) > staleMs; // no owner file yet: being claimed, not stale
    if (!stale) return false;
    await rm(dir, { recursive: true, force: true });
    return acquireCrossProcessInstallLock(driver, true);
  }
  const owner: CrossProcessLockOwner = { pid: process.pid, startedAt: Date.now() };
  await writeFile(path.join(dir, "owner.json"), JSON.stringify(owner));
  return true;
}

export async function releaseCrossProcessInstallLock(driver: UpdatableAgentDriver): Promise<void> {
  await rm(path.join(CROSS_PROCESS_LOCK_DIR, driver), { recursive: true, force: true }).catch(
    () => {},
  );
}

/** OpenCode is pinned (UPDATABLE_AGENTS) — every other driver auto-update may touch. */
export const AUTO_UPDATE_DRIVERS: ReadonlyArray<UpdatableAgentDriver> = UPDATABLE_AGENTS.filter(
  (agent) => agent.driver !== "opencode",
).map((agent) => agent.driver);

export interface AutoUpdateBlockedEntry {
  readonly version: string;
  readonly pausedUntil: string;
}

/**
 * Which drivers to leave alone right now, pure: a driver sits out while
 * `now < pausedUntil`, whatever version npm offers next; once the pause is
 * over, only its exact failed version stays excluded.
 */
export function isAutoUpdatePaused(
  blocked: AutoUpdateBlockedEntry | undefined,
  target: string | null,
  now: number,
): boolean {
  if (!blocked) return false;
  if (new Date(blocked.pausedUntil).getTime() > now) return true;
  return target !== null && target === blocked.version;
}

/**
 * Which of this look's agent statuses are due a quiet update right now:
 * installed, managed (npm's own tree), really behind `target`, and not
 * sitting out a previous failure. Pure — the effect loop below does the
 * installing and the rollback.
 */
export function agentsDueForAutoUpdate(input: {
  readonly statuses: ReadonlyArray<{
    readonly driver: UpdatableAgentDriver;
    readonly managed: boolean;
    readonly behind: boolean;
    readonly target: string | null;
  }>;
  readonly blocked: Readonly<Record<string, AutoUpdateBlockedEntry>>;
  readonly now: number;
}): ReadonlyArray<UpdatableAgentDriver> {
  return input.statuses
    .filter((status) => AUTO_UPDATE_DRIVERS.includes(status.driver))
    .filter((status) => status.managed && status.behind)
    .filter((status) => !isAutoUpdatePaused(input.blocked[status.driver], status.target, input.now))
    .map((status) => status.driver);
}

const isHealthy = (provider: ServerProvider | undefined): boolean =>
  provider !== undefined && provider.installed && provider.status !== "error";

const providerFor = (
  providers: ReadonlyArray<ServerProvider>,
  driver: UpdatableAgentDriver,
): ServerProvider | undefined =>
  providers.find((entry) => entry.driver === driver && entry.instanceId === driver);

/** Poll an install job until it settles (or we give up waiting this tick). */
const waitForInstall = (jobId: ProviderSetupJobId) =>
  Effect.gen(function* () {
    const harnessSetup = yield* HarnessSetup;
    const deadline = Date.now() + Duration.toMillis(INSTALL_POLL_MAX);
    while (true) {
      const status = yield* harnessSetup.installStatus({ jobId });
      if (status.state === "succeeded" || status.state === "failed") return status;
      if (Date.now() >= deadline) return status;
      yield* Effect.sleep(INSTALL_POLL_INTERVAL);
    }
  });

/**
 * One driver: install `target` (or `pinVersion` for a rollback), wait,
 * report what happened. Holds the cross-process lock for the whole attempt —
 * the other Work daemon on this machine (server vs. server2) sees "skipped"
 * and tries again next look, same as a manual click already in flight.
 */
const runInstall = (driver: UpdatableAgentDriver, pinVersion?: string) =>
  Effect.gen(function* () {
    const gotLock = yield* Effect.promise(() => acquireCrossProcessInstallLock(driver));
    if (!gotLock) {
      return {
        outcome: "skipped" as const,
        reason: "another Work daemon on this machine is already installing this driver",
      };
    }
    return yield* Effect.gen(function* () {
      const harnessSetup = yield* HarnessSetup;
      const started = yield* harnessSetup
        .installStart({
          driver: ProviderDriverKind.make(driver),
          ...(pinVersion ? { pinVersion } : {}),
        })
        .pipe(Effect.result);
      if (Result.isFailure(started)) {
        // "conflict": a manual click is already installing this driver — next look tries again.
        return { outcome: "skipped" as const, reason: started.failure.message };
      }
      const status = yield* waitForInstall(started.success.jobId);
      if (status.state !== "succeeded") {
        return {
          outcome: "failed" as const,
          reason: status.error ?? "timed out waiting for the install",
        };
      }
      return { outcome: "succeeded" as const };
    }).pipe(Effect.ensuring(Effect.promise(() => releaseCrossProcessInstallLock(driver))));
  });

/** Settings → Agents toggle and the per-driver history, read once per look. */
const readAutoUpdateState = Effect.gen(function* () {
  const serverSettings = yield* ServerSettingsService;
  const settings = yield* serverSettings.getSettings;
  return settings.agentAutoUpdate;
});

const recordLastGood = (driver: UpdatableAgentDriver, version: string) =>
  Effect.gen(function* () {
    const serverSettings = yield* ServerSettingsService;
    yield* serverSettings.updateSettings({
      agentAutoUpdate: { lastGood: { [driver]: version } },
    });
  }).pipe(Effect.catch(() => Effect.void));

const recordFailure = (driver: UpdatableAgentDriver, failedVersion: string) =>
  Effect.gen(function* () {
    const serverSettings = yield* ServerSettingsService;
    const now = new Date();
    yield* serverSettings.updateSettings({
      agentAutoUpdate: {
        blocked: {
          [driver]: {
            version: failedVersion,
            failedAt: now.toISOString(),
            pausedUntil: new Date(
              now.getTime() + Duration.toMillis(AUTO_UPDATE_PAUSE_AFTER_FAILURE),
            ).toISOString(),
          },
        },
      },
    });
  }).pipe(Effect.catch(() => Effect.void));

/** The driver's version right now, straight from the provider registry. */
const currentVersion = (providers: ReadonlyArray<ServerProvider>, driver: UpdatableAgentDriver) =>
  providerFor(providers, driver)?.version ?? null;

/**
 * One driver that `agentUpdateStatuses` says is behind: install the target,
 * check the new build is healthy, roll back and record the failure if not.
 * Never fails — a driver's trouble must not stop the others' turn.
 */
const updateOneDriver = (input: {
  readonly driver: UpdatableAgentDriver;
  readonly target: string;
  readonly lastGood: string | undefined;
}) =>
  Effect.gen(function* () {
    const result = yield* runInstall(input.driver);
    if (result.outcome === "skipped") return;
    if (result.outcome === "succeeded") {
      const registry = yield* ProviderRegistry;
      const providers = yield* registry.getProviders;
      if (isHealthy(providerFor(providers, input.driver))) {
        yield* recordLastGood(input.driver, input.target);
        yield* Effect.logInfo("agent auto-update: installed a newer build", {
          driver: input.driver,
          version: input.target,
        });
        return;
      }
      yield* Effect.logWarning("agent auto-update: the new build failed its probe — rolling back", {
        driver: input.driver,
        version: input.target,
        lastGood: input.lastGood,
      });
    } else {
      yield* Effect.logWarning("agent auto-update: install failed", {
        driver: input.driver,
        version: input.target,
        reason: result.reason,
      });
    }
    yield* recordFailure(input.driver, input.target);
    if (input.lastGood) {
      yield* runInstall(input.driver, input.lastGood).pipe(
        Effect.catch((error: unknown) =>
          Effect.logWarning("agent auto-update: rollback install failed", {
            driver: input.driver,
            error: String(error),
          }),
        ),
      );
    }
  }).pipe(
    Effect.catch((error: unknown) =>
      Effect.logWarning("agent auto-update: driver update failed", {
        driver: input.driver,
        error: String(error),
      }),
    ),
  );

/** One look: who's behind, who is due, update them one at a time. Never fails. */
export const agentAutoUpdateTick = Effect.gen(function* () {
  const autoUpdate = yield* readAutoUpdateState;
  if (!autoUpdate.enabled) return;

  const registry = yield* ProviderRegistry;
  const serverSettings = yield* ServerSettingsService;
  const networkService = Option.getOrUndefined(yield* Effect.serviceOption(NetworkService));
  const runtimeContext = yield* Effect.context<never>();
  const runPromise = Effect.runPromiseWith(runtimeContext);

  const providers = yield* registry.getProviders;
  const settings = yield* serverSettings.getSettings;
  const instances = deriveProviderInstanceConfigMap(settings);
  const latest = makeNetworkAwareLatest({ networkService, instances, runPromise });
  const deps: AgentUpdateDeps = { latest, binPath: findInstalledBin };
  const statuses = yield* Effect.promise(() => agentUpdateStatuses(providers, deps));

  // Healthy, managed drivers teach the rollback target — learned every look,
  // not only right before an update, so the very first auto-update already
  // has somewhere safe to go back to.
  for (const status of statuses) {
    if (status.managed && !status.behind) {
      const provider = providerFor(providers, status.driver);
      if (isHealthy(provider) && provider?.version) {
        yield* recordLastGood(status.driver, provider.version);
      }
    }
  }

  const now = Date.now();
  const due = agentsDueForAutoUpdate({ statuses, blocked: autoUpdate.blocked, now });
  for (const driver of due) {
    const status = statuses.find((entry) => entry.driver === driver);
    const target = status?.target;
    if (!target) continue;
    yield* updateOneDriver({
      driver,
      target,
      lastGood: autoUpdate.lastGood[driver] ?? currentVersion(providers, driver) ?? undefined,
    });
  }
}).pipe(
  Effect.catch((error: unknown) =>
    Effect.logWarning("agent auto-update: look failed", { error: String(error) }),
  ),
);

/** Background loop: starts at daemon boot, looks every {@link AUTO_UPDATE_CHECK_INTERVAL}. */
export const AgentAutoUpdateLive = Layer.effectDiscard(
  Effect.forkScoped(
    agentAutoUpdateTick.pipe(Effect.repeat(Schedule.spaced(AUTO_UPDATE_CHECK_INTERVAL))),
  ),
);
