import { describe, expect, it } from "vitest";

import type { BotProfile, BotSchedule, BotTask } from "../../uno2/types";
import { groupHomeTasks, homeTaskRows, synthesizeHumanTasks } from "./HomeBotTasksWidget";

const bot = (id: string) => ({ id, name: id, emoji: "avatar:orbit" }) as BotProfile;
const task = (id: string, status: BotTask["status"], updated: string, extra?: Partial<BotTask>) =>
  ({ id, title: id, status, updated_at: updated, created_at: updated, ...extra }) as BotTask;
const schedule = (id: string, enabled: boolean, updated: string) =>
  ({
    id,
    bot_id: "a",
    name: id,
    cron: "0 6 * * *",
    prompt: "Check mail",
    enabled,
    created_at: updated,
    updated_at: updated,
  }) as BotSchedule;

describe("Home's Tasks", () => {
  it("lists what's going on: needs you first, then working, then up next; never done", () => {
    const rows = homeTaskRows([bot("a"), bot("b")], {
      a: [
        task("run-old", "running", "2026-12-15T10:00:00Z"),
        task("done", "done", "2026-12-15T12:00:00Z"),
      ],
      b: [
        task("next", "queued", "2026-12-15T12:00:00Z"),
        task("ask", "waiting_user", "2026-12-15T09:00:00Z"),
        task("run-new", "running", "2026-12-15T11:00:00Z"),
      ],
    });
    expect(rows.map((row) => row.task.id)).toEqual(["ask", "run-new", "run-old", "next"]);
    expect(rows[0]!.bot.id).toBe("b");
    expect(homeTaskRows([bot("a")], undefined)).toEqual([]);
  });

  it("groups tasks into Needs you, In progress, Scheduled and Done this week (<= 7 days)", () => {
    const now = Date.parse("2026-12-15T15:00:00Z");
    const a = bot("a");
    const b = bot("b");
    const grouped = groupHomeTasks({
      bots: [a, b],
      tasksByBot: {
        a: [
          task("ask-1", "waiting_user", "2026-12-15T14:00:00Z"),
          task("done-recent", "done", "2026-12-13T10:00:00Z"),
          task("done-old", "done", "2026-12-01T10:00:00Z"),
          task("child-hidden", "running", "2026-12-15T14:30:00Z", { parent_task_id: "ask-1" }),
        ],
        b: [
          task("queued-1", "queued", "2026-12-15T14:10:00Z"),
          task("run-1", "running", "2026-12-15T14:05:00Z"),
          task("failed-recent", "failed", "2026-12-14T09:00:00Z"),
          task("cancelled-1", "cancelled", "2026-12-15T12:00:00Z"),
        ],
      },
      scheduleGroups: [
        {
          bot: a,
          schedules: [
            schedule("sched-paused", false, "2026-12-15T10:00:00Z"),
            schedule("sched-active", true, "2026-12-15T08:00:00Z"),
          ],
        },
      ],
      now,
    });

    expect(grouped.needsYou.map((r) => r.task.id)).toEqual(["ask-1"]);
    expect(grouped.inProgress.map((r) => r.task.id)).toEqual(["run-1", "queued-1"]);
    expect(grouped.scheduled.map((r) => r.schedule.id)).toEqual(["sched-active", "sched-paused"]);
    expect(grouped.doneThisWeek.map((r) => r.task.id)).toEqual(["failed-recent", "done-recent"]);
  });

  it("synthesizes HumanTasksResponse with wish wording, hidden closed/silent/child items, and per-bot filter", () => {
    const now = Date.parse("2026-12-15T15:00:00Z");
    const a = bot("a");
    const b = bot("b");
    const res = synthesizeHumanTasks({
      bots: [a, b],
      tasksByBot: {
        a: [
          task("ask-1", "waiting_user", "2026-12-15T14:00:00Z", {
            wish: "Publish our landing page",
            waiting_question: "Which domain?",
          }),
          task("done-1", "done", "2026-12-14T10:00:00Z", { summary: "Opened PR #12" }),
          task("closed-1", "done", "2026-12-14T11:00:00Z", { closed_at: "2026-12-14T12:00:00Z" }),
          task("silent-1", "done", "2026-12-15T09:00:00Z", { schedule_id: "s1", silent: true }),
          task("sub-1", "running", "2026-12-15T14:30:00Z", { parent_task_id: "ask-1" }),
        ],
        b: [task("run-b", "running", "2026-12-15T14:20:00Z")],
      },
      scheduleGroups: [{ bot: a, schedules: [schedule("s1", true, "2026-12-15T08:00:00Z")] }],
      now,
    });

    expect(res.counts).toEqual({ needs_you: 1, in_progress: 1, recurring: 1, done_week: 1 });
    expect(res.groups.needs_you[0]?.wish).toBe("Publish our landing page");
    expect(res.groups.done_week[0]?.actions).toEqual(["close", "retry", "not_right"]);
    expect(res.groups.recurring[0]?.actions).toEqual(["pause", "run_now", "delete"]);

    const onlyA = synthesizeHumanTasks({
      bots: [a, b],
      tasksByBot: {
        a: [task("done-1", "done", "2026-12-14T10:00:00Z")],
        b: [task("run-b", "running", "2026-12-15T14:20:00Z")],
      },
      botId: "a",
      now,
    });
    expect(onlyA.counts).toEqual({ needs_you: 0, in_progress: 0, recurring: 0, done_week: 1 });
  });

  it("filters internal /v1/artifacts trace URLs out of synthesized tasks", () => {
    const now = Date.parse("2026-12-15T15:00:00Z");
    const a = bot("uno");
    const res = synthesizeHumanTasks({
      bots: [a],
      tasksByBot: {
        uno: [
          task("done-trace", "done", "2026-12-15T10:00:00Z", {
            summary: "Done (trace: /v1/artifacts/bots%2Funo%2Ftraces%2Ftsk_6e1b869f3f1e4c5f.json)",
            artifact_urls: [
              "/v1/artifacts/bots%2Funo%2Ftraces%2Ftsk_6e1b869f3f1e4c5f.json",
              "https://uno.place/report/ok",
            ],
          }),
        ],
      },
      now,
    });
    expect(res.groups.done_week[0]?.result_line).toBe("Done");
    expect(res.groups.done_week[0]?.result_links).toEqual(["https://uno.place/report/ok"]);
  });

  it("rolls burst children into one HumanTaskItem and carries queue_position for queued tasks", () => {
    const now = Date.parse("2026-12-16T12:00:00Z");
    const cooper = bot("cooper");
    const res = synthesizeHumanTasks({
      bots: [cooper],
      tasksByBot: {
        cooper: [
          task("b1", "done", "2026-12-16T11:50:00Z", {
            burst_id: "burst_audit",
            burst_title: "Аудит 4 сервисов",
            burst_index: 1,
            burst_total: 4,
          }),
          task("b2", "done", "2026-12-16T11:52:00Z", {
            burst_id: "burst_audit",
            burst_title: "Аудит 4 сервисов",
            burst_index: 2,
            burst_total: 4,
          }),
          task("b3", "running", "2026-12-16T11:58:00Z", {
            burst_id: "burst_audit",
            burst_title: "Аудит 4 сервисов",
            burst_index: 3,
            burst_total: 4,
          }),
          task("b4", "queued", "2026-12-16T11:58:00Z", {
            burst_id: "burst_audit",
            burst_title: "Аудит 4 сервисов",
            burst_index: 4,
            burst_total: 4,
          }),
          task("q1", "queued", "2026-12-16T11:59:00Z", {
            wish: "Проверить биллинг",
            live_snapshot: {
              phase: "queued",
              step: 0,
              current_action: "Queued",
              queue_position: 2,
              updated_at: "2026-12-16T11:59:00Z",
            },
          }),
        ],
      },
      now,
    });

    expect(res.groups.in_progress).toHaveLength(2);
    const burstRow = res.groups.in_progress.find((item) => item.burst?.id === "burst_audit");
    expect(burstRow?.burst).toMatchObject({
      id: "burst_audit",
      title: "Аудит 4 сервисов",
      total: 4,
      done: 2,
      running: 2,
      status: "running",
    });
    expect(burstRow?.status_text).toBe("Залп: 2/4 готово");

    const queuedRow = res.groups.in_progress.find((item) => item.id === "q1");
    expect(queuedRow?.queue_position).toBe(2);
    expect(queuedRow?.status_text).toBe("В очереди #2");
  });
});
