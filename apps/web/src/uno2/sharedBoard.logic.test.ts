import { describe, expect, it } from "vitest";

import {
  formatFocusReviewStripLabel,
  partitionSharedBoard,
  synthesizeAccountSharedBoard,
} from "./sharedBoard.logic";
import type { BotProfile, BotTask } from "./types";

const makeBot = (id: string, name: string, emoji: string): BotProfile =>
  ({
    id,
    name,
    emoji,
    role: "Assistant",
    projects: [],
    allowed_computers: [],
  }) as unknown as BotProfile;

const makeTask = (
  botId: string,
  id: string,
  status: BotTask["status"],
  updatedAt: string,
  extra?: Partial<BotTask>,
): BotTask => ({
  id,
  bot_id: botId,
  title: `Task ${id}`,
  mode: "focused",
  status,
  role_tier: "coder",
  rules: [],
  summary: `Summary ${id}`,
  created_at: updatedAt,
  updated_at: updatedAt,
  ...extra,
});

describe("sharedBoard.logic", () => {
  it("formats Focus/Review strip label cleanly and returns null when 0/0", () => {
    expect(formatFocusReviewStripLabel(0, 0)).toBeNull();
    expect(formatFocusReviewStripLabel(3, 2)).toBe("3 в работе · 2 ждут приёмки");
    expect(formatFocusReviewStripLabel(1, 1)).toBe("1 в работе · 1 ждёт приёмки");
    expect(formatFocusReviewStripLabel(2, 0)).toBe("2 в работе");
    expect(formatFocusReviewStripLabel(0, 4)).toBe("4 ждут приёмки");
    expect(formatFocusReviewStripLabel(0, 11)).toBe("11 ждут приёмки");
    expect(formatFocusReviewStripLabel(0, 21)).toBe("21 ждёт приёмки");
  });

  it("synthesizes AccountSharedBoard across bots as fallback when /v1/board is unavailable", () => {
    const nowMs = Date.parse("2026-12-16T12:00:00Z");
    const cooper = makeBot("cooper", "Cooper", "🧭");
    const seersite = makeBot("seersite", "Seersite", "🔭");

    const board = synthesizeAccountSharedBoard({
      bots: [cooper, seersite],
      tasksByBot: {
        cooper: [
          makeTask("cooper", "t_wait", "waiting_user", "2026-12-16T11:55:00Z", {
            wish: "Подтвердить деплой",
            waiting_question: "Выкатывать на прод?",
          }),
          makeTask("cooper", "t_done", "done", "2026-12-16T11:40:00Z", {
            wish: "Аудит биллинга",
            result: "Всё ровно, отчёт готов",
            artifact_urls: [
              "/v1/artifacts/bots%2Fcooper%2Ftraces%2Ft_done.json",
              "https://report.uno4.me/billing",
            ],
          }),
          makeTask("cooper", "t_closed", "done", "2026-12-16T11:30:00Z", {
            closed_at: "2026-12-16T11:35:00Z",
          }),
          makeTask("cooper", "t_silent", "done", "2026-12-16T11:30:00Z", {
            schedule_id: "sch_1",
            silent: true,
          }),
        ],
        seersite: [
          makeTask("seersite", "t_queue", "queued", "2026-12-16T11:58:00Z", {
            wish: "Прогнать SEO-чеклист",
            live_snapshot: {
              phase: "queued",
              step: 0,
              current_action: "Queued",
              queue_position: 2,
              updated_at: "2026-12-16T11:58:00Z",
            },
          }),
          makeTask("seersite", "b_1", "done", "2026-12-16T11:50:00Z", {
            burst_id: "burst_seo",
            burst_title: "Аудит 3 лендингов",
            burst_index: 1,
            burst_total: 3,
          }),
          makeTask("seersite", "b_2", "done", "2026-12-16T11:51:00Z", {
            burst_id: "burst_seo",
            burst_title: "Аудит 3 лендингов",
            burst_index: 2,
            burst_total: 3,
          }),
          makeTask("seersite", "b_3", "running", "2026-12-16T11:59:00Z", {
            burst_id: "burst_seo",
            burst_title: "Аудит 3 лендингов",
            burst_index: 3,
            burst_total: 3,
          }),
        ],
      },
      nowMs,
    });

    expect(board.bots_count).toBe(2);
    // Active: t_wait (waiting_user) + t_queue (queued) + burst_seo (running) = 3
    expect(board.active_count).toBe(3);
    // Waiting review: t_wait (waiting_user) + t_done (unclosed recent done) = 2
    expect(board.waiting_review_count).toBe(2);
    // Closed, silent scheduled, and non-waiting burst children are filtered out of tasks.
    expect(board.tasks.map((t) => t.task_id)).toEqual(["t_wait", "t_queue", "t_done"]);
    expect(board.tasks[1]?.queue_position).toBe(2);
    expect(board.tasks[2]?.artifact_urls).toEqual(["https://report.uno4.me/billing"]);
    // Burst rolled up cleanly into bursts[].
    expect(board.bursts).toHaveLength(1);
    expect(board.bursts[0]).toMatchObject({
      bot_id: "seersite",
      burst_id: "burst_seo",
      title: "Аудит 3 лендингов",
      total: 3,
      done: 2,
      running: 1,
      status: "running",
    });

    const partitioned = partitionSharedBoard(board);
    expect(partitioned.reviewTasks.map((t) => t.task_id)).toEqual(["t_wait", "t_done"]);
    expect(partitioned.activeTasks.map((t) => t.task_id)).toEqual(["t_wait", "t_queue"]);
    expect(partitioned.activeBursts.map((b) => b.burst_id)).toEqual(["burst_seo"]);
  });
});
