/**
 * Automatic self-updates for Uno Work on a cloud computer.
 *
 * Pure decisions and a small state file (`self-update-auto.json` in stateDir)
 * live here; the periodic loop runs from `selfUpdateTurnsRuntime.ts`.
 *
 * A new release waits out a soak window (2 h + a per-computer 0..4 h offset
 * from its release) so a bad release can be pulled and machines do not all
 * update together. It counts from the release, not from the first look here: a
 * computer that is on for half an hour a day would otherwise start over with
 * every release and never update. Once the soak has passed, the update waits for a quiet moment: nothing at work
 * (agents, their background tasks, commands left running) for 2 min, and the
 * person away for 15 min. An economy computer falls asleep before that, so
 * there the person's silence is a part of its own idle time
 * ({@link personQuietMs}). On machines that are never quiet, background work
 * stops holding it after 24 h, and after 72 h it starts while agents work, as
 * soon as the person is away: the snapshot + continuation path
 * (selfUpdateTurns.ts) goes on with what was cut off. One version is tried at
 * most once a day.
 */
import * as crypto from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { SelfUpdateStatus } from "./selfUpdate.ts";
import {
  workingTurnsOf,
  type DeferredUpdate,
  type TurnThreadView,
  type WorkingTurn,
} from "./selfUpdateTurns.ts";

/** Env opt-out switch ("0", "off", or "false" disables automatic updates). */
export const SELF_UPDATE_AUTO_ENV = "UNO_WORK_AUTO_UPDATE";

/** Minimum soak before installing so a bad release can be pulled first. */
export const AUTO_UPDATE_MIN_SOAK_MS = 2 * 60 * 60_000;
/** Max per-computer deterministic offset so computers do not update at once. */
export const AUTO_UPDATE_MAX_STAGGER_MS = 4 * 60 * 60_000;
/** Nothing at work for this long: a manager agent starts its next turn a moment after the last. */
export const AUTO_UPDATE_QUIET_MS = 2 * 60_000;
/** The person away for this long: no message, no typing, no window opened. */
export const AUTO_UPDATE_PERSON_QUIET_MS = 15 * 60_000;
/** An economy computer updates this far into its idle time, before it falls asleep. */
const ECONOMY_QUIET_SHARE = 0.4;
/** …but never sooner than this after the person. */
export const AUTO_UPDATE_PERSON_QUIET_MIN_MS = 2 * 60_000;
/** Past soak end: long-running background tasks stop delaying the update. */
export const AUTO_UPDATE_IGNORE_BACKGROUND_AFTER_MS = 24 * 60 * 60_000;
/** Past soak end: update proceeds anyway and cut-off turns are continued. */
export const AUTO_UPDATE_FORCE_AFTER_MS = 72 * 60 * 60_000;
/** An update that came to nothing (no network, a full disk) is not tried again sooner. */
export const AUTO_UPDATE_RETRY_AFTER_MS = 24 * 60 * 60_000;

const AUTO_STATE_FILE = "self-update-auto.json";
const DISABLED_VALUES: ReadonlySet<string> = new Set(["0", "off", "false"]);

export interface AutoUpdateState {
  readonly version: string;
  readonly firstSeenAt: string;
  /** When this computer last started updating to it by itself. */
  readonly triedAt?: string;
}

export interface AutoUpdateDecisionInput {
  readonly status: SelfUpdateStatus;
  readonly deferred: DeferredUpdate | null;
  readonly state: AutoUpdateState | null;
  readonly staggerMs: number;
  readonly threads: ReadonlyArray<TurnThreadView>;
  readonly backgroundTaskCount: (threadId: string) => number;
  /** A command someone left running (economy/commandScan.ts). */
  readonly commandsRunning: boolean;
  /** When the person was last here; null: not seen since this daemon started. */
  readonly personSeenAt: number | null;
  /** How soon this computer sleeps when idle; null: it doesn't. */
  readonly idleSleepMs: number | null;
  /** Since when nothing has been at work here; null if something was. */
  readonly quietSince: number | null;
  readonly now: number;
}

export type AutoUpdateWaitReason =
  | "unsupported"
  | "updating"
  | "unavailable"
  | "deferred"
  | "failed-version"
  | "tried"
  | "soaking"
  | "busy"
  | "settling";

export type AutoUpdateDecision =
  | {
      readonly action: "wait";
      readonly reason: AutoUpdateWaitReason;
      readonly nextState: AutoUpdateState | null;
      readonly nextQuietSince: number | null;
    }
  | {
      readonly action: "start";
      /** True past the 72-hour ceiling: proceed even if agents are working (the person is away). */
      readonly force: boolean;
      readonly nextState: AutoUpdateState;
      readonly nextQuietSince: number | null;
      readonly workingTurns: ReadonlyArray<WorkingTurn>;
    };

export function isAutoUpdateEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env[SELF_UPDATE_AUTO_ENV]?.trim().toLowerCase();
  return raw === undefined || !DISABLED_VALUES.has(raw);
}

/** Deterministic 0..4 h offset from stateDir and hostname (no randomness). */
export function autoUpdateStaggerMs(stateDir: string, hostname: string): number {
  const digest = crypto.createHash("sha256").update(`${stateDir}\u0000${hostname}`).digest();
  const fraction = digest.readUInt32BE(0) / 0x1_0000_0000;
  return Math.floor(fraction * AUTO_UPDATE_MAX_STAGGER_MS);
}

/** Skip a version that already failed or rolled back; newer versions proceed. */
export function isVersionBlockedByLastRun(
  status: Pick<SelfUpdateStatus, "state" | "toVersion" | "rolledBack" | "latestVersion">,
): boolean {
  if (status.latestVersion === null) return false;
  if (status.toVersion !== status.latestVersion) return false;
  return status.state === "failed" || status.rolledBack;
}

/** True when any non-archived, non-deleted chat has a live background task. */
export function hasActiveBackgroundTasks(
  threads: ReadonlyArray<TurnThreadView>,
  backgroundTaskCount: (threadId: string) => number,
): boolean {
  return threads.some(
    (thread) =>
      !thread.deletedAt && thread.archivedAt === null && backgroundTaskCount(thread.id) > 0,
  );
}

/** How long the person must be away on this computer. */
export function personQuietMs(idleSleepMs: number | null): number {
  if (idleSleepMs === null) return AUTO_UPDATE_PERSON_QUIET_MS;
  return Math.min(
    AUTO_UPDATE_PERSON_QUIET_MS,
    Math.max(AUTO_UPDATE_PERSON_QUIET_MIN_MS, idleSleepMs * ECONOMY_QUIET_SHARE),
  );
}

/** True when a person was here, or a chat got a message, within `quietMs`. */
export function isPersonRecentlyActive(
  threads: ReadonlyArray<TurnThreadView>,
  personSeenAt: number | null,
  quietMs: number,
  now: number,
): boolean {
  if (personSeenAt !== null && now - personSeenAt < quietMs) return true;
  for (const thread of threads) {
    if (thread.deletedAt || !thread.latestTurn) continue;
    const requestedMs = Date.parse(thread.latestTurn.requestedAt);
    if (Number.isFinite(requestedMs) && now - requestedMs < quietMs) {
      return true;
    }
  }
  return false;
}

export function sameAutoUpdateState(a: AutoUpdateState | null, b: AutoUpdateState | null): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  return a.version === b.version && a.firstSeenAt === b.firstSeenAt && a.triedAt === b.triedAt;
}

export function decideAutoUpdate(input: AutoUpdateDecisionInput): AutoUpdateDecision {
  const { status, deferred, state, staggerMs, threads, backgroundTaskCount, quietSince, now } =
    input;

  if (!status.supported) {
    return { action: "wait", reason: "unsupported", nextState: null, nextQuietSince: null };
  }
  if (status.state === "updating") {
    return { action: "wait", reason: "updating", nextState: state, nextQuietSince: null };
  }
  if (!status.available || status.latestVersion === null) {
    // The console didn't say (a daemon that started offline): keep the soak clock.
    const nextState = status.latestVersion === null ? state : null;
    return { action: "wait", reason: "unavailable", nextState, nextQuietSince: null };
  }

  const sameVersion =
    state !== null &&
    state.version === status.latestVersion &&
    Number.isFinite(Date.parse(state.firstSeenAt));
  const nextState: AutoUpdateState = sameVersion
    ? state
    : { version: status.latestVersion, firstSeenAt: new Date(now).toISOString() };

  if (deferred !== null) {
    return { action: "wait", reason: "deferred", nextState, nextQuietSince: null };
  }
  if (isVersionBlockedByLastRun(status)) {
    return { action: "wait", reason: "failed-version", nextState, nextQuietSince: null };
  }

  const triedAt = Date.parse(nextState.triedAt ?? "");
  if (Number.isFinite(triedAt) && now - triedAt < AUTO_UPDATE_RETRY_AFTER_MS) {
    return { action: "wait", reason: "tried", nextState, nextQuietSince: null };
  }

  const firstSeenMs = Date.parse(nextState.firstSeenAt);
  const releasedMs = Date.parse(status.latestReleasedAt ?? "");
  const outSinceMs = Number.isFinite(releasedMs) ? Math.min(releasedMs, firstSeenMs) : firstSeenMs;
  const soakEndMs = outSinceMs + AUTO_UPDATE_MIN_SOAK_MS + staggerMs;
  if (now < soakEndMs) {
    return { action: "wait", reason: "soaking", nextState, nextQuietSince: null };
  }

  // An old release seen just now (the computer slept for days) hasn't waited here yet.
  const pastSoakMs = now - Math.max(soakEndMs, firstSeenMs);
  const quietMs = personQuietMs(input.idleSleepMs);
  const workingTurns = workingTurnsOf(threads);
  if (pastSoakMs >= AUTO_UPDATE_FORCE_AFTER_MS) {
    const personAway = input.personSeenAt === null || now - input.personSeenAt >= quietMs;
    return personAway
      ? { action: "start", force: true, nextState, nextQuietSince: null, workingTurns }
      : { action: "wait", reason: "settling", nextState, nextQuietSince: null };
  }

  const ignoreBackground = pastSoakMs >= AUTO_UPDATE_IGNORE_BACKGROUND_AFTER_MS;
  const atWork =
    workingTurns.length > 0 ||
    (!ignoreBackground &&
      (input.commandsRunning || hasActiveBackgroundTasks(threads, backgroundTaskCount)));
  if (atWork) {
    return { action: "wait", reason: "busy", nextState, nextQuietSince: null };
  }

  const nextQuietSince = quietSince ?? now;
  if (
    now - nextQuietSince < AUTO_UPDATE_QUIET_MS ||
    isPersonRecentlyActive(threads, input.personSeenAt, quietMs, now)
  ) {
    return { action: "wait", reason: "settling", nextState, nextQuietSince };
  }

  return { action: "start", force: false, nextState, nextQuietSince, workingTurns };
}

// ── State file (the daemon's state dir) ────────────────────────────────

async function readJson(path: string): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

async function writeJson(stateDir: string, file: string, value: unknown): Promise<void> {
  await mkdir(stateDir, { recursive: true });
  const path = join(stateDir, file);
  const temp = `${path}.tmp`;
  await writeFile(temp, `${JSON.stringify(value)}\n`, { mode: 0o600 });
  await rename(temp, path);
}

const text = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 ? value : null;

export async function readAutoUpdateState(stateDir: string): Promise<AutoUpdateState | null> {
  const raw = await readJson(join(stateDir, AUTO_STATE_FILE));
  const version = text(raw?.["version"]);
  const firstSeenAt = text(raw?.["firstSeenAt"]);
  const triedAt = text(raw?.["triedAt"]);
  if (!version || !firstSeenAt || !Number.isFinite(Date.parse(firstSeenAt))) return null;
  return { version, firstSeenAt, ...(triedAt ? { triedAt } : {}) };
}

export function writeAutoUpdateState(stateDir: string, state: AutoUpdateState): Promise<void> {
  return writeJson(stateDir, AUTO_STATE_FILE, state);
}

export async function clearAutoUpdateState(stateDir: string): Promise<void> {
  await rm(join(stateDir, AUTO_STATE_FILE), { force: true });
}
