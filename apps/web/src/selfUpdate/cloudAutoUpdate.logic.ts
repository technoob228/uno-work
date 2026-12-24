/**
 * Quietly brings older online cloud computers up to date without asking the
 * person. From 0.0.236 onward a cloud computer updates itself on the server;
 * older ones cannot, so while the owner's app is open it asks each reachable
 * own cloud below 0.0.236 (with a newer release on offer) to update.
 *
 * An update restarts Uno Work there, and an older one stops waiting for its
 * agents after half an hour. So it is asked only in a quiet moment, as the app
 * sees it: no chat there works, waits for an answer or left something running,
 * and the person hasn't touched this window for a few minutes.
 *
 * Never wakes sleeping boxes, never touches archived or non-owned computers,
 * never repeats within 24 hours for the same computer and version, and never
 * repeats when the last attempt to that same version failed.
 *
 * @module selfUpdate/cloudAutoUpdate.logic
 */
import {
  compareCliVersions,
  type EnvironmentId,
  extractNumericCliVersion,
} from "@t3tools/contracts";

import type { SidebarThreadSummary } from "../types";
import { type SelfUpdateStatus, workingAgentsOf } from "./selfUpdate";

/** From this version onward the cloud computer updates itself on the server. */
export const CLOUD_SELF_UPDATE_SINCE = "0.0.236";

/** At most once a day per computer and target version. */
export const CLOUD_AUTO_UPDATE_COOLDOWN_MS = 24 * 60 * 60_000;

export const CLOUD_AUTO_UPDATE_STORAGE_KEY = "uno:cloud-auto-update:v1";

/** The person hasn't touched this window for this long: a short reconnect goes unnoticed. */
export const PERSON_QUIET_MS = 3 * 60_000;

const SELF_UPDATE_SINCE = extractNumericCliVersion(CLOUD_SELF_UPDATE_SINCE)!;
const MAX_STORED_ATTEMPTS = 50;
const RETENTION_MS = 7 * CLOUD_AUTO_UPDATE_COOLDOWN_MS;

export interface AutoUpdateCloudCandidate {
  /** Stable per-computer key (e.g. `box:123` or `environmentId`). */
  readonly id: string;
  readonly environmentId: EnvironmentId;
  /** The person's own cloud computer: not a service machine or plain server. */
  readonly own: boolean;
  readonly archived: boolean;
  readonly online: boolean;
  /** A chat there is busy, or its chats aren't loaded here yet. */
  readonly busy: boolean;
  readonly status: SelfUpdateStatus | null | undefined;
}

export interface AutoUpdateCloudPick {
  readonly id: string;
  readonly environmentId: EnvironmentId;
  readonly targetVersion: string;
}

export function autoUpdateAttemptKey(computerId: string, targetVersion: string): string {
  return `${computerId}:${targetVersion}`;
}

type ChatActivity = Pick<
  SidebarThreadSummary,
  "hasPendingApprovals" | "hasPendingUserInput" | "session" | "backgroundWork"
>;

/** A restart would cut this chat off: it works, asks the person something, or left something running. */
export function isChatBusy(chat: ChatActivity): boolean {
  if (chat.hasPendingApprovals || chat.hasPendingUserInput) return true;
  if (chat.backgroundWork != null && chat.backgroundWork.count > 0) return true;
  const session = chat.session;
  return (
    session?.status === "running" ||
    session?.status === "connecting" ||
    session?.orchestrationStatus === "running" ||
    session?.orchestrationStatus === "starting"
  );
}

export function isPersonQuiet(input: {
  readonly now: number;
  /** When this window started looking: before that nothing is known about the person. */
  readonly openedAt: number;
  readonly lastInputAt: number | null;
}): boolean {
  return input.now - Math.max(input.openedAt, input.lastInputAt ?? 0) >= PERSON_QUIET_MS;
}

export function shouldAutoUpdateCloud(
  candidate: AutoUpdateCloudCandidate,
  options: {
    readonly now: number;
    readonly attempts: Readonly<Record<string, number>>;
  },
): AutoUpdateCloudPick | null {
  if (!candidate.own || candidate.archived || !candidate.online || candidate.busy) return null;

  const status = candidate.status;
  if (!status || !status.supported || !status.canUpdate) return null;
  if (status.state === "updating" || status.waiting) return null;
  if (workingAgentsOf(status) > 0) return null;
  if (!status.available || !status.latestVersion) return null;

  const current = extractNumericCliVersion(status.currentVersion);
  const latest = extractNumericCliVersion(status.latestVersion);
  if (current === null || latest === null) return null;
  if (compareCliVersions(current, SELF_UPDATE_SINCE) >= 0) return null;
  if (compareCliVersions(latest, current) <= 0) return null;

  // Do not repeat when the previous update to this same version failed (or never started).
  if (status.state === "failed") {
    const failedTarget =
      status.toVersion === null ? null : extractNumericCliVersion(status.toVersion);
    if (failedTarget === null || compareCliVersions(failedTarget, latest) === 0) {
      return null;
    }
  }

  const key = autoUpdateAttemptKey(candidate.id, status.latestVersion);
  const lastAt = options.attempts[key];
  if (
    typeof lastAt === "number" &&
    Number.isFinite(lastAt) &&
    options.now - lastAt < CLOUD_AUTO_UPDATE_COOLDOWN_MS
  ) {
    return null;
  }

  return {
    id: candidate.id,
    environmentId: candidate.environmentId,
    targetVersion: status.latestVersion,
  };
}

export function pickCloudsToAutoUpdate(
  candidates: readonly AutoUpdateCloudCandidate[],
  options: {
    readonly now: number;
    readonly attempts: Readonly<Record<string, number>>;
  },
): readonly AutoUpdateCloudPick[] {
  const seen = new Set<string>();
  const picks: AutoUpdateCloudPick[] = [];
  for (const candidate of candidates) {
    const pick = shouldAutoUpdateCloud(candidate, options);
    if (!pick || seen.has(pick.environmentId)) continue;
    seen.add(pick.environmentId);
    picks.push(pick);
  }
  return picks;
}

type StorageLike = Pick<Storage, "getItem" | "setItem">;

function defaultStorage(): StorageLike | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function readAutoUpdateAttempts(
  storage: Pick<Storage, "getItem"> | null = defaultStorage(),
): Record<string, number> {
  if (!storage) return {};
  try {
    const raw = storage.getItem(CLOUD_AUTO_UPDATE_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    const out: Record<string, number> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === "number" && Number.isFinite(value)) out[key] = value;
    }
    return out;
  } catch {
    return {};
  }
}

export function recordAutoUpdateAttempt(
  computerId: string,
  targetVersion: string,
  now: number,
  storage: StorageLike | null = defaultStorage(),
): Record<string, number> {
  const existing = readAutoUpdateAttempts(storage);
  const entries = Object.entries(existing).filter(
    ([, timestamp]) => now - timestamp < RETENTION_MS,
  );
  const key = autoUpdateAttemptKey(computerId, targetVersion);
  const next = Object.fromEntries(
    [...entries.filter(([entryKey]) => entryKey !== key), [key, now] as const]
      .toSorted((a, b) => a[1] - b[1])
      .slice(-MAX_STORED_ATTEMPTS),
  );
  if (storage) {
    try {
      storage.setItem(CLOUD_AUTO_UPDATE_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Best-effort client cooldown.
    }
  }
  return next;
}
