/**
 * Pure burst ("batch") rollup, progress formatting, and queue-position helpers.
 *
 * Shared across `HomeBotTasksWidget`, `BotTaskTrace`, `humanTasksApi`, and
 * `sharedBoardApi` so bursts never clutter lists with 10 individual child rows
 * and queued tasks always show calm `Queued #N` indicators.
 *
 * @module uno2/botBursts.logic
 */
import type { BotBurst, BotBurstStatus, BotTask, HumanTaskBurst, HumanTaskItem } from "./types";

// Parses `status_text` from the bot server (Russian) and our own label (English).
const QUEUE_POSITION_TEXT_RE = /(?:^|[^\p{L}\p{N}_])(?:в\s+очереди|queued)\s*\(?#(\d+)\)?/iu;

/** Positive 1-based FIFO queue position from a `BotTask`, or `null` when not queued. */
export function taskQueuePosition(
  task: Pick<BotTask, "status" | "queue_position" | "live_snapshot">,
): number | null {
  const isQueued = task.status === "queued" || task.live_snapshot?.phase === "queued";
  if (!isQueued) return null;
  const raw = task.live_snapshot?.queue_position ?? task.queue_position;
  return typeof raw === "number" && Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : null;
}

/** Positive 1-based FIFO queue position from a `HumanTaskItem`, or `null`. */
export function humanTaskQueuePosition(
  item: Pick<HumanTaskItem, "status" | "status_text" | "queue_position">,
): number | null {
  if (
    typeof item.queue_position === "number" &&
    Number.isFinite(item.queue_position) &&
    item.queue_position >= 1
  ) {
    return Math.floor(item.queue_position);
  }
  const match = QUEUE_POSITION_TEXT_RE.exec(item.status_text ?? "");
  if (!match) return null;
  const parsed = Number.parseInt(match[1] ?? "", 10);
  return Number.isFinite(parsed) && parsed >= 1 ? parsed : null;
}

/** Calm queue badge label (`Queued #2`), or `null` when no queue position is set. */
export function formatQueuePositionLabel(position: number | null | undefined): string | null {
  if (typeof position !== "number" || !Number.isFinite(position) || position < 1) return null;
  return `Queued #${Math.floor(position)}`;
}

export interface BurstProgressMetrics {
  readonly total: number;
  readonly done: number;
  readonly failed: number;
  readonly cancelled: number;
  readonly running: number;
  /** 0..100 percentage of completed (`done`) slices for the progress bar. */
  readonly donePercent: number;
  /** 0..100 percentage of failed slices for the secondary bar segment. */
  readonly failedPercent: number;
  /** Compact progress string, e.g. `Batch: 4/6 done` or `Batch: 4/6 done · 1 failed`. */
  readonly label: string;
}

/** Computes progress bar percentages and calm status text for a burst. */
export function burstProgressMetrics(
  burst: Pick<HumanTaskBurst, "total" | "done" | "failed" | "cancelled" | "running" | "status">,
): BurstProgressMetrics {
  const total = Math.max(0, Math.floor(burst.total));
  const done = Math.max(0, Math.floor(burst.done));
  const failed = Math.max(0, Math.floor(burst.failed));
  const cancelled = Math.max(0, Math.floor(burst.cancelled));
  const running = Math.max(0, Math.floor(burst.running));
  const denom = Math.max(1, total);
  const donePercent = Math.min(100, Math.round((done / denom) * 100));
  const failedPercent = Math.min(100 - donePercent, Math.round((failed / denom) * 100));
  const base = `Batch: ${done}/${total} done`;
  const parts = [base];
  if (failed > 0) parts.push(`${failed} failed`);
  else if (burst.status === "cancelled" && cancelled > 0) parts.push("cancelled");
  return {
    total,
    done,
    failed,
    cancelled,
    running,
    donePercent,
    failedPercent,
    label: parts.join(" · "),
  };
}

/** Computes rolled-up burst counters from a burst record and/or its child tasks. */
export function computeBurstSummary(
  burstId: string,
  children: readonly BotTask[],
  burstMeta?: BotBurst | null,
): HumanTaskBurst {
  let done = 0;
  let failed = 0;
  let cancelled = 0;
  let running = 0;

  if (children.length > 0) {
    for (const child of children) {
      if (child.status === "done") done += 1;
      else if (child.status === "failed") failed += 1;
      else if (child.status === "cancelled") cancelled += 1;
      else running += 1;
    }
  } else if (burstMeta) {
    done = burstMeta.done;
    failed = burstMeta.failed;
    cancelled = burstMeta.cancelled;
    running = Math.max(0, burstMeta.total - done - failed - cancelled);
  }

  const total = Math.max(
    burstMeta?.total ?? 0,
    children[0]?.burst_total ?? 0,
    children.length,
    done + failed + cancelled + running,
  );
  const status: BotBurstStatus =
    running > 0
      ? "running"
      : total > 0 && cancelled >= total
        ? "cancelled"
        : failed > 0
          ? "partial_failed"
          : "done";
  const title =
    burstMeta?.title?.trim() ||
    children.find((child) => child.burst_title?.trim())?.burst_title?.trim() ||
    children[0]?.title ||
    "Parallel batch";

  return {
    id: burstId,
    title,
    total,
    done,
    failed,
    cancelled,
    running,
    status,
  };
}

export interface RolledUpBurstGroup {
  readonly burst: HumanTaskBurst;
  readonly tasks: readonly BotTask[];
  readonly updatedAt: string;
}

export interface RolledUpBotWork {
  readonly bursts: readonly RolledUpBurstGroup[];
  readonly standaloneTasks: readonly BotTask[];
}

/**
 * Rolls child tasks sharing a `burst_id` into single burst groups while keeping
 * standalone tasks (and any burst child currently `waiting_user` if requested)
 * visible without cluttering the list with 10 child rows.
 */
export function rollupBotTasksAndBursts(
  tasks: readonly BotTask[],
  bursts: readonly BotBurst[] = [],
  options?: { readonly surfaceWaitingChildren?: boolean },
): RolledUpBotWork {
  const burstMetaById = new Map(bursts.map((burst) => [burst.id, burst] as const));
  const childrenByBurst = new Map<string, BotTask[]>();
  const standaloneTasks: BotTask[] = [];

  for (const task of tasks) {
    if (task.burst_id) {
      const list = childrenByBurst.get(task.burst_id) ?? [];
      list.push(task);
      childrenByBurst.set(task.burst_id, list);
      if (options?.surfaceWaitingChildren && task.status === "waiting_user") {
        standaloneTasks.push(task);
      }
      continue;
    }
    standaloneTasks.push(task);
  }

  const allBurstIds = new Set<string>([...burstMetaById.keys(), ...childrenByBurst.keys()]);
  const rolledBursts: RolledUpBurstGroup[] = [];

  for (const burstId of allBurstIds) {
    const meta = burstMetaById.get(burstId) ?? null;
    const rawChildren = childrenByBurst.get(burstId) ?? [];
    const sortedChildren = rawChildren.toSorted(
      (a, b) =>
        (a.burst_index ?? Number.MAX_SAFE_INTEGER) - (b.burst_index ?? Number.MAX_SAFE_INTEGER),
    );
    const summary = computeBurstSummary(burstId, sortedChildren, meta);
    if (summary.total === 0) continue;
    let updatedAt = meta?.updated_at ?? "";
    for (const child of sortedChildren) {
      if (child.updated_at && child.updated_at > updatedAt) updatedAt = child.updated_at;
    }
    rolledBursts.push({
      burst: summary,
      tasks: sortedChildren,
      updatedAt,
    });
  }

  rolledBursts.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return { bursts: rolledBursts, standaloneTasks };
}
