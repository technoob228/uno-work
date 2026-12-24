/**
 * Updating Uno Work must not silently kill what agents are doing.
 *
 * The root updater (deploy/install.sh) ends with `systemctl stop uno-work`,
 * and every harness lives in that unit's cgroup: an agent mid-turn dies with
 * the daemon. A customer's Claude stopped mid-work right when "Uno Work is
 * updated to 0.0.161" appeared, and the chat looked frozen (28.10.2026).
 * So, around an update:
 *
 * 1. **Ask first.** The status route says how many agents work right now
 *    ({@link workingTurnsOf}); the app offers "Update when they finish".
 * 2. **Wait for them.** That request is a file in the daemon's state
 *    ({@link DeferredUpdate}); the daemon asks the root updater itself once
 *    no agent has worked for a moment, or after
 *    {@link DEFERRED_UPDATE_MAX_WAIT_MS} anyway ({@link decideDeferredUpdate}).
 * 3. **Remember who was cut off.** While an update is on its way the daemon
 *    that is about to be stopped keeps a snapshot of the working turns
 *    ({@link TurnsSnapshot}, refreshed every few seconds — taken BEFORE the
 *    stop: a harness dies at the same moment as the daemon, so whatever the
 *    projections say afterwards is not to be trusted).
 * 4. **Continue them.** The new daemon, started by that update
 *    ({@link isSelfUpdateRestart}), sends each of those chats one short
 *    continuation ({@link threadsToContinue}) — once per chat per update.
 *
 * Any other clean stop works the same way: the stopping daemon remembers who
 * was working ({@link readRestartTurns}) and the next one continues them,
 * unless it came back too late or just did that for the chat
 * ({@link restartTurnsToContinue}). A crash leaves nothing to read: the chat
 * shows "Stopped by a restart" and the person decides. A turn that brings the
 * daemon down can't loop this way.
 *
 * Pure decisions and the small state files live here; the daemon loop and
 * the dispatch are in selfUpdateTurnsRuntime.ts.
 */
import { ORPHANED_PROVIDER_SESSION_ERROR } from "@t3tools/shared/turnErrorRetry";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
  DESKTOP_RESTART_INTENT_FILE,
  parseDesktopRestartIntent,
  type DesktopRestartIntent,
} from "@t3tools/shared/desktopRestartIntent";

import type { UpdaterStatus } from "./selfUpdate.ts";

/** Command ids of the continuations sent after an update restart. */
export const SELF_UPDATE_CONTINUE_COMMAND_PREFIX = "self-update-continue:";

/** "Update when they finish" never waits longer than this. */
export const DEFERRED_UPDATE_MAX_WAIT_MS = 30 * 60_000;
/**
 * No agent working for this long counts as "they finished": a manager agent
 * or a connector starts its next turn a moment after the last one ends.
 */
export const DEFERRED_UPDATE_IDLE_MS = 10_000;
/** The updater's own limit is 30 min; a run older than that did not restart us. */
const RUN_MAX_MS = 40 * 60_000;
/** A request waits up to 2 min for the updater; the snapshot may be that much older. */
const SNAPSHOT_LEAD_MS = 5 * 60_000;
/** Whole-second timestamps of the updater vs. our milliseconds. */
const CLOCK_SLACK_MS = 5_000;

const DEFERRED_FILE = "self-update-deferred.json";
const SNAPSHOT_FILE = "self-update-working-turns.json";
const CONTINUED_FILE = "self-update-continued.json";
const RESTART_TURNS_FILE = "restart-working-turns.json";
const RESTART_CONTINUED_FILE = "restart-continued.json";

/** Back later than this, nobody expects the turn to go on by itself. */
export const RESTART_CONTINUE_MAX_AGE_MS = 30 * 60_000;
/** One continuation per chat in this long: restarts in a row don't restart the work. */
export const RESTART_CONTINUE_COOLDOWN_MS = 10 * 60_000;

// ── Who is working ──────────────────────────────────────────────────────

export interface WorkingTurn {
  readonly threadId: string;
  /** The turn that runs; null while it starts (or between auto-retries). */
  readonly turnId: string | null;
}

/** What the decisions need of a thread (`OrchestrationThread` fits). */
export interface TurnThreadView {
  readonly id: string;
  readonly archivedAt: string | null;
  readonly deletedAt?: string | null;
  readonly session: {
    readonly status: string;
    readonly activeTurnId: string | null;
    readonly lastError?: string | null;
  } | null;
  readonly latestTurn?: {
    readonly turnId: string;
    readonly state: string;
    readonly requestedAt: string;
  } | null;
}

function isWorking(session: TurnThreadView["session"]): boolean {
  return (
    session !== null &&
    (session.status === "starting" || session.status === "running" || session.activeTurnId !== null)
  );
}

/** The chats whose agent works right now: the same test as startup reconciliation. */
export function workingTurnsOf(threads: ReadonlyArray<TurnThreadView>): ReadonlyArray<WorkingTurn> {
  return threads
    .filter((thread) => !thread.deletedAt && isWorking(thread.session))
    .map((thread) => ({
      threadId: thread.id,
      turnId:
        thread.session?.activeTurnId ??
        (thread.latestTurn?.state === "running" ? thread.latestTurn.turnId : null),
    }));
}

// ── "Update when they finish" ───────────────────────────────────────────

export interface DeferredUpdate {
  /** When the owner asked. */
  readonly requestedAt: string;
  /** The update starts by then whatever the agents do. */
  readonly deadlineAt: string;
}

export function deferredUpdateFor(now: number): DeferredUpdate {
  return {
    requestedAt: new Date(now).toISOString(),
    deadlineAt: new Date(now + DEFERRED_UPDATE_MAX_WAIT_MS).toISOString(),
  };
}

/**
 * Does an update asked for now wait for the agents first? `turns` is null when
 * they couldn't be counted: then someone may well be working, so it waits too
 * and the next look decides.
 */
export function updateWaitsForAgents(
  when: unknown,
  turns: ReadonlyArray<WorkingTurn> | null,
): boolean {
  return when === "after-agents" && (turns === null || turns.length > 0);
}

/**
 * Start the waiting update now? `idleSince`: since when no agent has been
 * working (null: one works right now).
 */
export function decideDeferredUpdate(input: {
  readonly deferred: DeferredUpdate;
  readonly idleSince: number | null;
  readonly now: number;
}): "wait" | "start" {
  const deadline = Date.parse(input.deferred.deadlineAt);
  if (!Number.isFinite(deadline) || input.now >= deadline) return "start";
  if (input.idleSince !== null && input.now - input.idleSince >= DEFERRED_UPDATE_IDLE_MS) {
    return "start";
  }
  return "wait";
}

// ── The snapshot and the continuation ───────────────────────────────────

export interface TurnsSnapshot {
  readonly takenAt: string;
  readonly turns: ReadonlyArray<WorkingTurn>;
  /** Chats whose agent had finished its turn and left a command running: it dies with the daemon. */
  readonly background?: ReadonlyArray<string>;
}

/**
 * This daemon is the one the update will stop, so it keeps the snapshot:
 * the request still waits for the updater, or the updater started after
 * this process (the daemon it started has nothing to remember).
 */
export function shouldKeepSnapshot(input: {
  readonly inProgress: { readonly phase: "requested" | "updating"; readonly since: number } | null;
  readonly processStartedAt: number;
}): boolean {
  const progress = input.inProgress;
  if (progress === null) return false;
  return progress.phase === "requested" || progress.since > input.processStartedAt;
}

/**
 * This process was started by an update, and the snapshot is what the
 * daemon it replaced saw right before it was stopped.
 */
export function isSelfUpdateRestart(input: {
  readonly snapshot: TurnsSnapshot | null;
  readonly updater: UpdaterStatus | null;
  readonly processStartedAt: number;
}): boolean {
  const { snapshot, updater, processStartedAt } = input;
  if (!snapshot || !updater || updater.state === "current") return false;
  const started = updater.startedAt ? Date.parse(updater.startedAt) : Number.NaN;
  const taken = Date.parse(snapshot.takenAt);
  if (!Number.isFinite(started) || !Number.isFinite(taken)) return false;
  // The run began before this process and not long ago: it restarted us.
  if (started > processStartedAt + CLOCK_SLACK_MS) return false;
  if (processStartedAt - started > RUN_MAX_MS) return false;
  // The snapshot is the previous daemon's, from this run.
  if (taken > processStartedAt + CLOCK_SLACK_MS) return false;
  return taken >= started - SNAPSHOT_LEAD_MS;
}

/** The key of one update run: "once per chat per update" counts against it. */
export function updateRunKey(updater: UpdaterStatus | null): string | null {
  return updater?.startedAt ?? null;
}

/**
 * The chats to continue after an update restart. Not the ones somebody
 * already went on with (the person's own message, a connector re-run), not
 * a turn that had finished right before the stop, not a chat that is gone,
 * and never one already continued in this update.
 */
export function threadsToContinue(input: {
  readonly snapshot: TurnsSnapshot;
  readonly threads: ReadonlyArray<TurnThreadView>;
  readonly alreadyContinued: ReadonlySet<string>;
}): ReadonlyArray<WorkingTurn> {
  const taken = Date.parse(input.snapshot.takenAt);
  const byId = new Map(input.threads.map((thread) => [thread.id, thread]));
  const seen = new Set<string>();
  return input.snapshot.turns.filter((turn) => {
    if (seen.has(turn.threadId) || input.alreadyContinued.has(turn.threadId)) return false;
    seen.add(turn.threadId);
    const thread = byId.get(turn.threadId);
    if (!thread || thread.deletedAt || thread.archivedAt !== null) return false;
    if (isWorking(thread.session)) return false;
    const latest = thread.latestTurn ?? null;
    if (latest === null) return true;
    if (turn.turnId !== null && latest.turnId === turn.turnId) {
      // A turn reads `completed` as soon as it has written any text, so that
      // alone doesn't say it had finished: a session still live at the stop
      // (startup reconciliation stamps it) was cut off.
      return (
        latest.state !== "completed" ||
        thread.session?.lastError === ORPHANED_PROVIDER_SESSION_ERROR
      );
    }
    // A turn requested after the snapshot: somebody already went on.
    const requested = Date.parse(latest.requestedAt);
    return !(Number.isFinite(requested) && requested > taken);
  });
}

/**
 * The chats to tell that the update stopped a command they had left running:
 * otherwise the agent waits for it for good. Not the ones continued anyway,
 * gone, at work again, or where somebody wrote after the stop.
 */
export function threadsWithStoppedCommands(input: {
  readonly snapshot: TurnsSnapshot;
  readonly threads: ReadonlyArray<TurnThreadView>;
  readonly alreadyContinued: ReadonlySet<string>;
}): ReadonlyArray<string> {
  const taken = Date.parse(input.snapshot.takenAt);
  const byId = new Map(input.threads.map((thread) => [thread.id, thread]));
  const cutOff = new Set(input.snapshot.turns.map((turn) => turn.threadId));
  return [...new Set(input.snapshot.background ?? [])].filter((threadId) => {
    if (cutOff.has(threadId) || input.alreadyContinued.has(threadId)) return false;
    const thread = byId.get(threadId);
    if (!thread || thread.deletedAt || thread.archivedAt !== null) return false;
    if (isWorking(thread.session)) return false;
    const requested = Date.parse(thread.latestTurn?.requestedAt ?? "");
    return !(Number.isFinite(requested) && requested > taken);
  });
}

/**
 * The chats to continue after a clean restart: {@link threadsToContinue}, with
 * nothing when the daemon came back too late and without the chats continued
 * a moment ago. `continuedAt`: chat id → when it was last continued.
 */
export function restartTurnsToContinue(input: {
  readonly snapshot: TurnsSnapshot;
  readonly threads: ReadonlyArray<TurnThreadView>;
  readonly continuedAt: Readonly<Record<string, number>>;
  readonly now: number;
}): ReadonlyArray<WorkingTurn> {
  const taken = Date.parse(input.snapshot.takenAt);
  if (!Number.isFinite(taken) || input.now - taken > RESTART_CONTINUE_MAX_AGE_MS) return [];
  const recent = Object.entries(input.continuedAt)
    .filter(([, at]) => input.now - at < RESTART_CONTINUE_COOLDOWN_MS)
    .map(([threadId]) => threadId);
  return threadsToContinue({
    snapshot: input.snapshot,
    threads: input.threads,
    alreadyContinued: new Set(recent),
  });
}

// ── State files (the daemon's state dir) ────────────────────────────────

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

export async function readDeferredUpdate(stateDir: string): Promise<DeferredUpdate | null> {
  const raw = await readJson(join(stateDir, DEFERRED_FILE));
  const requestedAt = text(raw?.["requestedAt"]);
  const deadlineAt = text(raw?.["deadlineAt"]);
  return requestedAt && deadlineAt ? { requestedAt, deadlineAt } : null;
}

export function writeDeferredUpdate(stateDir: string, deferred: DeferredUpdate): Promise<void> {
  return writeJson(stateDir, DEFERRED_FILE, deferred);
}

export async function clearDeferredUpdate(stateDir: string): Promise<void> {
  await rm(join(stateDir, DEFERRED_FILE), { force: true });
}

export async function readTurnsSnapshot(stateDir: string): Promise<TurnsSnapshot | null> {
  return parseTurnsSnapshot(await readJson(join(stateDir, SNAPSHOT_FILE)));
}

function parseTurnsSnapshot(raw: Record<string, unknown> | null): TurnsSnapshot | null {
  const takenAt = text(raw?.["takenAt"]);
  const turns = raw?.["turns"];
  if (!takenAt || !Array.isArray(turns)) return null;
  const background = raw?.["background"];
  return {
    takenAt,
    ...(Array.isArray(background)
      ? { background: background.filter((id): id is string => typeof id === "string") }
      : {}),
    turns: turns.flatMap((turn: unknown) => {
      if (typeof turn !== "object" || turn === null) return [];
      const record = turn as Record<string, unknown>;
      const threadId = text(record["threadId"]);
      return threadId ? [{ threadId, turnId: text(record["turnId"]) }] : [];
    }),
  };
}

export function writeTurnsSnapshot(
  stateDir: string,
  turns: ReadonlyArray<WorkingTurn>,
  now: number,
  background: ReadonlyArray<string> = [],
): Promise<void> {
  return writeJson(stateDir, SNAPSHOT_FILE, {
    takenAt: new Date(now).toISOString(),
    turns,
    ...(background.length > 0 ? { background } : {}),
  } satisfies TurnsSnapshot);
}

export async function clearTurnsSnapshot(stateDir: string): Promise<void> {
  await rm(join(stateDir, SNAPSHOT_FILE), { force: true });
}

/** Who was working when this daemon was told to stop. */
export function writeRestartTurns(
  stateDir: string,
  turns: ReadonlyArray<WorkingTurn>,
  now: number,
): Promise<void> {
  return writeJson(stateDir, RESTART_TURNS_FILE, {
    takenAt: new Date(now).toISOString(),
    turns,
  } satisfies TurnsSnapshot);
}

/** What the daemon before this one remembered; read once, it is gone after that. */
export async function readRestartTurns(stateDir: string): Promise<TurnsSnapshot | null> {
  const path = join(stateDir, RESTART_TURNS_FILE);
  const snapshot = parseTurnsSnapshot(await readJson(path));
  await rm(path, { force: true });
  return snapshot;
}

/** What the desktop left before it stopped the last server; read once, it is gone after that. */
export async function readDesktopRestartIntent(
  stateDir: string,
): Promise<DesktopRestartIntent | null> {
  const path = join(stateDir, DESKTOP_RESTART_INTENT_FILE);
  const raw = await readFile(path, "utf8").catch(() => null);
  if (raw === null) return null;
  await rm(path, { force: true });
  return parseDesktopRestartIntent(raw);
}

export async function readRestartContinued(stateDir: string): Promise<Record<string, number>> {
  const raw = await readJson(join(stateDir, RESTART_CONTINUED_FILE));
  return Object.fromEntries(
    Object.entries(raw ?? {}).filter(
      (entry): entry is [string, number] => typeof entry[1] === "number",
    ),
  );
}

export function writeRestartContinued(
  stateDir: string,
  continuedAt: Readonly<Record<string, number>>,
): Promise<void> {
  return writeJson(stateDir, RESTART_CONTINUED_FILE, continuedAt);
}

/** The chats already continued in the update run `runKey`. */
export async function readContinuedThreads(
  stateDir: string,
  runKey: string,
): Promise<ReadonlySet<string>> {
  const raw = await readJson(join(stateDir, CONTINUED_FILE));
  if (raw?.["run"] !== runKey || !Array.isArray(raw["threadIds"])) return new Set();
  return new Set(raw["threadIds"].filter((id): id is string => typeof id === "string"));
}

export function writeContinuedThreads(
  stateDir: string,
  runKey: string,
  threadIds: ReadonlySet<string>,
): Promise<void> {
  return writeJson(stateDir, CONTINUED_FILE, { run: runKey, threadIds: [...threadIds] });
}
