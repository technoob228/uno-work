/**
 * The one line about a bot's tasks under its message box, in plain words.
 *
 * Quiet while the bot just works, noticeable only when it waits for the person
 * or a task failed, absent when there is nothing to say.
 *
 * @module uno2/taskLine.logic
 */
import { rollupBotTasksAndBursts } from "./botBursts.logic";
import type { BotBurst, BotTask } from "./types";

export interface TaskLine {
  readonly text: string;
  readonly tone: "quiet" | "attention";
}

/** An older failure is history, not news. */
const FAILURE_IS_NEWS_MS = 24 * 60 * 60 * 1000;

/** Failed tasks the person has not looked at yet. */
export function freshFailures(
  tasks: readonly BotTask[],
  seenIds: ReadonlySet<string>,
  nowMs: number,
): readonly BotTask[] {
  return tasks.filter(
    (task) =>
      task.status === "failed" &&
      !task.parent_task_id &&
      !task.closed_at &&
      !seenIds.has(task.id) &&
      nowMs - Date.parse(task.updated_at) < FAILURE_IS_NEWS_MS,
  );
}

/** `Needs your answer: Rollout`, `Didn't finish: Deploy`, `Working on 3 tasks`; null = no line. */
export function describeTaskLine(
  activeTasks: readonly BotTask[],
  bursts: readonly BotBurst[],
  failures: readonly BotTask[],
): TaskLine | null {
  const waiting = activeTasks.filter((task) => task.status === "waiting_user");
  if (waiting.length > 0) {
    return {
      tone: "attention",
      text:
        waiting.length === 1
          ? `Needs your answer: ${waiting[0]!.title}`
          : `${waiting.length} tasks need your answer`,
    };
  }
  if (failures.length > 0) {
    return {
      tone: "attention",
      text:
        failures.length === 1
          ? `Didn't finish: ${failures[0]!.title}`
          : `${failures.length} tasks didn't finish`,
    };
  }
  const rolled = rollupBotTasksAndBursts(
    activeTasks.filter((task) => !task.parent_task_id),
    bursts,
  );
  const batches = rolled.bursts.filter((group) => group.burst.running > 0);
  const count = rolled.standaloneTasks.length + batches.length;
  if (count === 0) return null;
  if (count > 1) return { tone: "quiet", text: `Working on ${count} tasks` };
  const batch = batches[0]?.burst;
  if (batch) {
    return {
      tone: "quiet",
      text: `Working on: ${batch.title} (${batch.done} of ${batch.total} done)`,
    };
  }
  const task = rolled.standaloneTasks[0]!;
  return {
    tone: "quiet",
    text: `${task.status === "queued" ? "Starting soon" : "Working on"}: ${task.title}`,
  };
}

const SEEN_KEY_PREFIX = "uno2:seen-failed-tasks:";
const SEEN_LIMIT = 100;

export function readSeenFailures(botId: string): ReadonlySet<string> {
  try {
    const parsed: unknown = JSON.parse(
      globalThis.localStorage?.getItem(SEEN_KEY_PREFIX + botId) ?? "[]",
    );
    return new Set(Array.isArray(parsed) ? parsed.filter((id) => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

export function rememberSeenFailures(
  botId: string,
  seen: ReadonlySet<string>,
  ids: readonly string[],
): ReadonlySet<string> {
  const next = [...new Set([...seen, ...ids])].slice(-SEEN_LIMIT);
  try {
    globalThis.localStorage?.setItem(SEEN_KEY_PREFIX + botId, JSON.stringify(next));
  } catch {
    // Private mode or a full disk: seen for this visit only.
  }
  return new Set(next);
}
