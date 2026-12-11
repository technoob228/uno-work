/**
 * Pure selection helpers for optional cloud auto-offload on laptop sleep
 * (0.0.208). Kept separate from React/Electron so unit tests exercise the
 * filtering rules directly.
 */
import { isAssistantProjectId, type ProjectId, type ThreadId } from "@t3tools/contracts";

export const AUTO_OFFLOAD_MAX_CHATS = 3;
export const AUTO_OFFLOAD_RECENCY_MS = 6 * 60 * 60 * 1_000;

export interface OffloadCandidateThread {
  readonly id: ThreadId;
  readonly projectId: ProjectId;
  readonly archivedAt: string | null;
  readonly updatedAt: string;
  readonly isRunning: boolean;
}

export interface OffloadCandidateProject {
  readonly id: ProjectId;
  readonly computerComputerId?: string | null;
}

/**
 * Picks active, non-archived, non-assistant threads eligible for auto-offload:
 *   - running right now OR updated within `AUTO_OFFLOAD_RECENCY_MS`
 *   - not already offloaded in this session (`alreadyOffloaded`)
 *   - newest / running first, capped at `AUTO_OFFLOAD_MAX_CHATS`.
 */
export function selectThreadsForAutoOffload(input: {
  readonly threads: ReadonlyArray<OffloadCandidateThread>;
  readonly alreadyOffloaded: ReadonlySet<string>;
  readonly nowMs?: number;
  readonly maxChats?: number;
}): ReadonlyArray<OffloadCandidateThread> {
  const nowMs = input.nowMs ?? Date.now();
  const maxChats = input.maxChats ?? AUTO_OFFLOAD_MAX_CHATS;
  const eligible = input.threads.filter((thread) => {
    if (thread.archivedAt !== null) return false;
    if (isAssistantProjectId(thread.projectId)) return false;
    if (input.alreadyOffloaded.has(thread.id)) return false;
    if (thread.isRunning) return true;
    const updatedMs = Date.parse(thread.updatedAt);
    return Number.isFinite(updatedMs) && nowMs - updatedMs <= AUTO_OFFLOAD_RECENCY_MS;
  });
  return eligible
    .toSorted((a, b) => {
      if (a.isRunning !== b.isRunning) return a.isRunning ? -1 : 1;
      return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
    })
    .slice(0, maxChats);
}

/** Filters cloud-hosted threads whose workspace executes on `localComputerId`. */
export function selectCloudWorkspaceThreadsForComputer(input: {
  readonly threads: ReadonlyArray<OffloadCandidateThread>;
  readonly projectsById: Readonly<Record<string, OffloadCandidateProject | undefined>>;
  readonly localComputerId: string;
  readonly alreadyOffloaded: ReadonlySet<string>;
  readonly nowMs?: number;
}): ReadonlyArray<OffloadCandidateThread> {
  const matching = input.threads.filter(
    (thread) => input.projectsById[thread.projectId]?.computerComputerId === input.localComputerId,
  );
  return selectThreadsForAutoOffload({
    threads: matching,
    alreadyOffloaded: input.alreadyOffloaded,
    ...(input.nowMs !== undefined ? { nowMs: input.nowMs } : {}),
  });
}
