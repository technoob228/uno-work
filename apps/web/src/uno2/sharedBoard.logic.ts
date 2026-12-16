/**
 * Pure Cross-Bot Shared Board helpers:
 * - Client-side fallback synthesis of `AccountSharedBoard` when talking to an
 *   older bot server without `GET /v1/board` (or in demo mode)
 * - Calm Focus ("Разгон") vs Review ("Приёмка") strip label formatting
 * - Partitioning board entries into "Ждут приёмки" and "Идут сейчас (все боты)"
 *
 * Mirrors `getAccountSharedBoard` in `uno-fluid-bot/src/store.ts`.
 *
 * @module uno2/sharedBoard.logic
 */
import { taskQueuePosition } from "./botBursts.logic";
import type {
  AccountSharedBoard,
  BotBurst,
  BotBurstStatus,
  BotProfile,
  BotTask,
  BotTaskStatus,
  SharedBoardBurstEntry,
  SharedBoardTaskEntry,
} from "./types";

const ACTIVE_STATUSES: ReadonlySet<BotTaskStatus> = new Set(["queued", "running", "waiting_user"]);

function parseIsoMs(iso: string | undefined): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

function clampText(text: string, maxChars: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

function waitingReviewPhrase(count: number): string {
  const n = Math.max(0, Math.floor(count));
  const mod10 = n % 10;
  const mod100 = n % 100;
  return mod10 === 1 && mod100 !== 11 ? `${n} ждёт приёмки` : `${n} ждут приёмки`;
}

/**
 * Calm header strip label for Focus ("Разгон") ↔ Review ("Приёмка"):
 * - `3, 2` → `"3 в работе · 2 ждут приёмки"`
 * - `1, 1` → `"1 в работе · 1 ждёт приёмки"`
 * - `2, 0` → `"2 в работе"`
 * - `0, 2` → `"2 ждут приёмки"`
 * - `0, 0` → `null` (completely quiet when nothing is active or waiting)
 */
export function formatFocusReviewStripLabel(
  activeCount: number,
  waitingReviewCount: number,
): string | null {
  const active = Math.max(0, Math.floor(activeCount));
  const review = Math.max(0, Math.floor(waitingReviewCount));
  const parts: string[] = [];
  if (active > 0) parts.push(`${active} в работе`);
  if (review > 0) parts.push(waitingReviewPhrase(review));
  return parts.length > 0 ? parts.join(" · ") : null;
}

export interface PartitionedSharedBoard {
  readonly reviewTasks: readonly SharedBoardTaskEntry[];
  readonly reviewBursts: readonly SharedBoardBurstEntry[];
  readonly activeTasks: readonly SharedBoardTaskEntry[];
  readonly activeBursts: readonly SharedBoardBurstEntry[];
  readonly reviewTotal: number;
  readonly activeTotal: number;
}

/** Splits a shared board into "Ждут приёмки" and "Идут сейчас (все боты)" sections. */
export function partitionSharedBoard(board: AccountSharedBoard): PartitionedSharedBoard {
  const reviewTasks = board.tasks.filter((task) => Boolean(task.needs_review));
  const reviewBursts = board.bursts.filter((burst) => Boolean(burst.needs_review));
  const activeTasks = board.tasks.filter((task) => ACTIVE_STATUSES.has(task.status));
  const activeBursts = board.bursts.filter((burst) => burst.status === "running");
  return {
    reviewTasks,
    reviewBursts,
    activeTasks,
    activeBursts,
    reviewTotal: Math.max(board.waiting_review_count, reviewTasks.length + reviewBursts.length),
    activeTotal: Math.max(board.active_count, activeTasks.length + activeBursts.length),
  };
}

/**
 * Pure client-side fallback that builds an `AccountSharedBoard` from per-bot
 * `BotTask[]` (and optional `BotBurst[]`) when `GET /v1/board` isn't live yet.
 */
export function synthesizeAccountSharedBoard(input: {
  readonly bots: readonly BotProfile[];
  readonly tasksByBot: Readonly<Record<string, readonly BotTask[]>> | undefined;
  readonly burstsByBot?: Readonly<Record<string, readonly BotBurst[]>> | undefined;
  readonly includeAll?: boolean | undefined;
  readonly reviewWindowHours?: number | undefined;
  readonly limit?: number | undefined;
  readonly nowMs?: number | undefined;
}): AccountSharedBoard {
  const nowMs = input.nowMs ?? Date.now();
  const reviewWindowHours = Math.max(1, Math.min(168, input.reviewWindowHours ?? 48));
  const reviewCutoffMs = nowMs - reviewWindowHours * 3_600_000;
  const limit = Math.max(1, Math.min(80, Math.floor(input.limit ?? 30)));
  const tasksOut: SharedBoardTaskEntry[] = [];
  const burstsOut: SharedBoardBurstEntry[] = [];

  for (const bot of input.bots) {
    const botTasks = input.tasksByBot?.[bot.id] ?? [];
    const botBursts = input.burstsByBot?.[bot.id] ?? [];
    const burstMetaById = new Map(botBursts.map((burst) => [burst.id, burst] as const));
    const tasksByBurst = new Map<string, BotTask[]>();

    for (const task of botTasks) {
      if (task.burst_id) {
        const list = tasksByBurst.get(task.burst_id) ?? [];
        list.push(task);
        tasksByBurst.set(task.burst_id, list);
      }
    }

    const seenBurstIds = new Set<string>([...burstMetaById.keys(), ...tasksByBurst.keys()]);
    for (const burstId of seenBurstIds) {
      const meta = burstMetaById.get(burstId);
      const children = tasksByBurst.get(burstId) ?? [];
      let done = 0;
      let failed = 0;
      let cancelled = 0;
      let running = 0;
      let queued = 0;
      let waiting_user = 0;
      let latestUpd = meta?.updated_at ?? "";

      if (children.length > 0) {
        for (const child of children) {
          if (child.status === "done") done += 1;
          else if (child.status === "failed") failed += 1;
          else if (child.status === "cancelled") cancelled += 1;
          else if (child.status === "running") running += 1;
          else if (child.status === "queued") queued += 1;
          else if (child.status === "waiting_user") waiting_user += 1;
          if (child.updated_at && child.updated_at > latestUpd) latestUpd = child.updated_at;
        }
      } else if (meta) {
        done = meta.done;
        failed = meta.failed;
        cancelled = meta.cancelled;
        running = Math.max(0, meta.total - done - failed - cancelled);
      }

      const total = Math.max(meta?.total ?? 0, children[0]?.burst_total ?? 0, children.length);
      if (total === 0) continue;
      const activeKids = running + queued + waiting_user;
      const status: BotBurstStatus =
        activeKids > 0
          ? "running"
          : cancelled >= total
            ? "cancelled"
            : failed > 0
              ? "partial_failed"
              : "done";
      const updMs = parseIsoMs(latestUpd);
      const allClosed = children.length > 0 && children.every((child) => Boolean(child.closed_at));
      const recentDoneReview =
        activeKids === 0 && status !== "cancelled" && !allClosed && updMs >= reviewCutoffMs;
      const needsReview = waiting_user > 0 || recentDoneReview;

      if (activeKids > 0 || needsReview || input.includeAll) {
        const title =
          meta?.title?.trim() ||
          children.find((child) => child.burst_title?.trim())?.burst_title?.trim() ||
          children[0]?.title ||
          "Параллельный залп";
        burstsOut.push({
          bot_id: bot.id,
          bot_name: bot.name,
          bot_emoji: bot.emoji,
          burst_id: burstId,
          title,
          total,
          done,
          failed,
          cancelled,
          running,
          queued,
          waiting_user,
          status,
          ...(needsReview ? { needs_review: true } : {}),
          updated_at: latestUpd || new Date(nowMs).toISOString(),
        });
      }
    }

    for (const task of botTasks) {
      if (task.parent_task_id) continue;
      if (task.burst_id && seenBurstIds.has(task.burst_id) && task.status !== "waiting_user") {
        continue;
      }
      const isActive = ACTIVE_STATUSES.has(task.status);
      const updMs = parseIsoMs(task.updated_at || task.created_at);
      const needsReview =
        task.status === "waiting_user" ||
        ((task.status === "done" || task.status === "failed") &&
          !task.closed_at &&
          !(task.schedule_id && task.silent) &&
          updMs >= reviewCutoffMs);
      if (!isActive && !needsReview && !input.includeAll) continue;

      const rawSummary =
        task.status === "waiting_user"
          ? task.waiting_question || task.summary
          : task.live_snapshot?.current_action || task.result || task.summary;
      const queuePos = taskQueuePosition(task);
      const cleanLinks = (task.artifact_urls ?? []).filter(
        (url) =>
          !/(?:\/|%2F)(?:traces|logs)(?:\/|%2F)/i.test(url) && !/^\/v1\/artifacts\//i.test(url),
      );
      tasksOut.push({
        bot_id: bot.id,
        bot_name: bot.name,
        bot_emoji: bot.emoji,
        task_id: task.id,
        title: clampText(task.wish?.trim() || task.title, 120),
        status: task.status,
        ...(needsReview ? { needs_review: true } : {}),
        ...(task.project ? { project: task.project } : {}),
        summary: clampText(rawSummary || "", 160),
        ...(task.burst_id ? { burst_id: task.burst_id } : {}),
        ...(task.burst_title ? { burst_title: task.burst_title } : {}),
        ...(queuePos ? { queue_position: queuePos } : {}),
        ...(cleanLinks.length > 0 ? { artifact_urls: cleanLinks } : {}),
        updated_at: task.updated_at || task.created_at,
      });
    }
  }

  const rankTask = (task: SharedBoardTaskEntry) =>
    task.status === "waiting_user"
      ? 0
      : task.status === "running"
        ? 1
        : task.status === "queued"
          ? 2
          : task.needs_review
            ? 3
            : 4;
  tasksOut.sort(
    (a, b) => rankTask(a) - rankTask(b) || parseIsoMs(b.updated_at) - parseIsoMs(a.updated_at),
  );

  const rankBurst = (burst: SharedBoardBurstEntry) =>
    burst.waiting_user > 0 ? 0 : burst.status === "running" ? 1 : burst.needs_review ? 2 : 3;
  burstsOut.sort(
    (a, b) => rankBurst(a) - rankBurst(b) || parseIsoMs(b.updated_at) - parseIsoMs(a.updated_at),
  );

  const active_count =
    tasksOut.filter((task) => ACTIVE_STATUSES.has(task.status)).length +
    burstsOut.filter((burst) => burst.status === "running").length;
  const waiting_review_count =
    tasksOut.filter((task) => Boolean(task.needs_review)).length +
    burstsOut.filter((burst) => Boolean(burst.needs_review)).length;

  return {
    updated_at: new Date(nowMs).toISOString(),
    bots_count: input.bots.length,
    active_count,
    waiting_review_count,
    tasks: tasksOut.slice(0, limit),
    bursts: burstsOut.slice(0, 15),
  };
}
