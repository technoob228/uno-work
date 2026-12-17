import { describe, expect, it } from "vitest";

import {
  burstProgressMetrics,
  formatQueuePositionLabel,
  humanTaskQueuePosition,
  rollupBotTasksAndBursts,
  taskQueuePosition,
} from "./botBursts.logic";
import type { BotBurst, BotTask, HumanTaskItem } from "./types";

const makeTask = (id: string, status: BotTask["status"], extra?: Partial<BotTask>): BotTask => ({
  id,
  bot_id: "cooper",
  title: `Task ${id}`,
  mode: "focused",
  status,
  role_tier: "coder",
  rules: [],
  summary: "",
  created_at: "2026-12-16T10:00:00Z",
  updated_at: "2026-12-16T10:05:00Z",
  ...extra,
});

describe("botBursts.logic", () => {
  it("computes burst progress metrics and compact Russian labels", () => {
    expect(
      burstProgressMetrics({
        total: 6,
        done: 4,
        failed: 0,
        cancelled: 0,
        running: 2,
        status: "running",
      }),
    ).toEqual({
      total: 6,
      done: 4,
      failed: 0,
      cancelled: 0,
      running: 2,
      donePercent: 67,
      failedPercent: 0,
      label: "Batch: 4/6 done",
    });

    expect(
      burstProgressMetrics({
        total: 5,
        done: 3,
        failed: 2,
        cancelled: 0,
        running: 0,
        status: "partial_failed",
      }),
    ).toMatchObject({
      donePercent: 60,
      failedPercent: 40,
      label: "Batch: 3/5 done · 2 failed",
    });
  });

  it("rolls up burst child tasks into a single burst group and keeps standalone/waiting tasks", () => {
    const tasks: BotTask[] = [
      makeTask("s1", "done", {
        burst_id: "b1",
        burst_title: "Проверка 6 сервисов",
        burst_index: 1,
        burst_total: 6,
      }),
      makeTask("s2", "done", {
        burst_id: "b1",
        burst_title: "Проверка 6 сервисов",
        burst_index: 2,
        burst_total: 6,
      }),
      makeTask("s3", "done", {
        burst_id: "b1",
        burst_title: "Проверка 6 сервисов",
        burst_index: 3,
        burst_total: 6,
      }),
      makeTask("s4", "done", {
        burst_id: "b1",
        burst_title: "Проверка 6 сервисов",
        burst_index: 4,
        burst_total: 6,
      }),
      makeTask("s5", "running", {
        burst_id: "b1",
        burst_title: "Проверка 6 сервисов",
        burst_index: 5,
        burst_total: 6,
      }),
      makeTask("s6", "waiting_user", {
        burst_id: "b1",
        burst_title: "Проверка 6 сервисов",
        burst_index: 6,
        burst_total: 6,
      }),
      makeTask("solo", "running", { title: "Standalone deploy" }),
    ];
    const meta: BotBurst = {
      id: "b1",
      bot_id: "cooper",
      title: "Проверка 6 сервисов",
      task_ids: ["s1", "s2", "s3", "s4", "s5", "s6"],
      total: 6,
      done: 4,
      failed: 0,
      cancelled: 0,
      status: "running",
      created_at: "2026-12-16T10:00:00Z",
      updated_at: "2026-12-16T10:06:00Z",
    };

    const rolled = rollupBotTasksAndBursts(tasks, [meta], { surfaceWaitingChildren: true });
    expect(rolled.bursts).toHaveLength(1);
    expect(rolled.bursts[0]!.burst).toEqual({
      id: "b1",
      title: "Проверка 6 сервисов",
      total: 6,
      done: 4,
      failed: 0,
      cancelled: 0,
      running: 2,
      status: "running",
    });
    expect(rolled.bursts[0]!.tasks.map((t) => t.id)).toEqual(["s1", "s2", "s3", "s4", "s5", "s6"]);
    // Standalone task + waiting_user slice surfaced; the other 5 burst slices do not clutter the list.
    expect(rolled.standaloneTasks.map((t) => t.id)).toEqual(["s6", "solo"]);
  });

  it("extracts and formats queue_position calmly from tasks and human task items", () => {
    expect(
      taskQueuePosition(
        makeTask("q1", "queued", {
          live_snapshot: {
            phase: "queued",
            step: 0,
            current_action: "Waiting in queue",
            queue_position: 2,
            updated_at: "2026-12-16T10:05:00Z",
          },
        }),
      ),
    ).toBe(2);
    expect(taskQueuePosition(makeTask("q2", "queued", { queue_position: 3 }))).toBe(3);
    expect(taskQueuePosition(makeTask("r1", "running", { queue_position: 2 }))).toBeNull();

    expect(
      humanTaskQueuePosition({
        status: "queued",
        status_text: "В очереди (#2)",
      } as Pick<HumanTaskItem, "status" | "status_text" | "queue_position">),
    ).toBe(2);
    expect(
      humanTaskQueuePosition({
        status: "queued",
        status_text: formatQueuePositionLabel(3) ?? "",
      } as Pick<HumanTaskItem, "status" | "status_text" | "queue_position">),
    ).toBe(3);
    expect(formatQueuePositionLabel(2)).toBe("Queued #2");
    expect(formatQueuePositionLabel(null)).toBeNull();
  });
});
