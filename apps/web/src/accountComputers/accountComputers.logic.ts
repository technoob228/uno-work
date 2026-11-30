/**
 * Which of the account's computers connect by themselves (Misha 30.11: a
 * computer made by an agent "should connect itself").
 *
 * Only Uno Work computers of the signed-in account, only while they run, never
 * one the person removed or disconnected on this device. A computer connected
 * this way stays in the background until the person opens it: it is not woken
 * and does not drive this device (environments/runtime/backgroundComputers.ts).
 *
 * Pure: the sync (AccountComputersSync.tsx) feeds it and runs the answer.
 *
 * @module accountComputers/logic
 */
import type { EnvironmentId, UnoBox, UnoCloudState } from "@t3tools/contracts";

import { isBoxDead, isBoxRunning } from "../unoBoxConnect";

/** Each connected computer is a live link: past this many the rest stay one click away. */
export const MAX_BACKGROUND_COMPUTERS = 8;

/**
 * Removals made before this feature were not recorded. On a device that
 * already has computers, the first run connects only computers newer than
 * this; an older one was seen and left out, or removed.
 */
export const FIRST_RUN_LOOKBACK_MS = 7 * 24 * 60 * 60_000;

const RETRY_BASE_MS = 60_000;
const RETRY_MAX_MS = 30 * 60_000;

export interface AccountComputerRecord {
  readonly environmentId: EnvironmentId;
  readonly unoBoxId?: number | undefined;
  readonly autoConnected?: boolean | undefined;
}

export interface AccountComputersInput {
  readonly cloud: UnoCloudState;
  /** Boxes some computer in the list already is (by id, or the best match). */
  readonly knownBoxIds: ReadonlySet<number>;
  readonly records: ReadonlyArray<AccountComputerRecord>;
  readonly declined: ReadonlySet<number>;
  /** ISO time; older computers are left alone. */
  readonly since: string;
  /** Boxes that failed lately → when to try again. */
  readonly retryAt: ReadonlyMap<number, number>;
  readonly now: number;
}

export interface AccountComputersPlan {
  /** Not connected yet: connect in the background, in this order. */
  readonly connect: ReadonlyArray<UnoBox>;
  /** Background computers that run: their link may be up. */
  readonly resume: ReadonlyArray<EnvironmentId>;
  /** Background computers asleep (or declined): no link, no retries. */
  readonly park: ReadonlyArray<EnvironmentId>;
  /** Background computers no longer on the account: out of the list. */
  readonly forget: ReadonlyArray<EnvironmentId>;
}

const NOTHING: AccountComputersPlan = { connect: [], resume: [], park: [], forget: [] };

function isGone(box: UnoBox | undefined): boolean {
  return box === undefined || isBoxDead(box.status) || isArchived(box);
}

function isArchived(box: UnoBox): boolean {
  return box.status.trim().toLowerCase() === "archived";
}

function createdSince(box: UnoBox, since: string): boolean {
  const from = Date.parse(since);
  if (!Number.isFinite(from) || from <= 0) return true;
  const created = box.createdAt === null ? Number.NaN : Date.parse(box.createdAt);
  return Number.isFinite(created) && created >= from;
}

function recency(box: UnoBox): number {
  const times = [box.lastActiveAt, box.createdAt].map((iso) => (iso ? Date.parse(iso) : 0));
  return Math.max(0, ...times.filter(Number.isFinite));
}

export function planAccountComputers(input: AccountComputersInput): AccountComputersPlan {
  // Signed out, or the list didn't arrive: an empty list proves nothing.
  if (!input.cloud.connected || input.cloud.error !== null) return NOTHING;

  const boxById = new Map(input.cloud.boxes.map((box) => [box.id, box]));
  const recordBoxIds = new Set(input.records.map((record) => record.unoBoxId));
  const resume: EnvironmentId[] = [];
  const park: EnvironmentId[] = [];
  const forget: EnvironmentId[] = [];
  for (const record of input.records) {
    if (record.autoConnected !== true || record.unoBoxId === undefined) continue;
    const box = boxById.get(record.unoBoxId);
    if (isGone(box)) forget.push(record.environmentId);
    else if (box && isBoxRunning(box.status) && !input.declined.has(box.id)) {
      resume.push(record.environmentId);
    } else park.push(record.environmentId);
  }

  const room = MAX_BACKGROUND_COMPUTERS - resume.length - park.length;
  const connect = input.cloud.boxes
    .filter(
      (box) =>
        box.workMachine === true &&
        isBoxRunning(box.status) &&
        !input.knownBoxIds.has(box.id) &&
        !recordBoxIds.has(box.id) &&
        !input.declined.has(box.id) &&
        createdSince(box, input.since) &&
        (input.retryAt.get(box.id) ?? 0) <= input.now,
    )
    .toSorted((left, right) => recency(right) - recency(left))
    .slice(0, Math.max(0, room));

  return { connect, resume, park, forget };
}

/** Set once per device, on the first run. */
export function firstRunSince(savedComputers: number, now: number): string {
  return new Date(savedComputers === 0 ? 0 : now - FIRST_RUN_LOOKBACK_MS).toISOString();
}

export function retryDelayMs(failures: number): number {
  return Math.min(RETRY_BASE_MS * 2 ** Math.max(0, failures - 1), RETRY_MAX_MS);
}
