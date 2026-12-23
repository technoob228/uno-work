/**
 * The one line about a bot's tasks under its message box, in plain words.
 *
 * Quiet while the bot just works, noticeable only when it waits for the person
 * or a task failed, absent when there is nothing to say. It reads the same rows
 * as the task list, so its numbers are the list's.
 *
 * @module uno2/taskLine.logic
 */
import { type TaskAppGroup, tryingAgain } from "./taskApp.logic";
import { ownStorage } from "./ownStorage";

export interface TaskLine {
  readonly text: string;
  readonly tone: "quiet" | "attention";
}

/** An older failure is history, not news. */
const FAILURE_IS_NEWS_MS = 24 * 60 * 60 * 1000;

/** Failed tasks the person has not looked at yet. */
export function freshFailures(
  now: readonly TaskAppGroup[],
  seenIds: ReadonlySet<string>,
  nowMs: number,
): readonly TaskAppGroup[] {
  return now.filter(
    ({ outcome, task, updatedMs }) =>
      outcome.state === "failed" && !seenIds.has(task.id) && nowMs - updatedMs < FAILURE_IS_NEWS_MS,
  );
}

/** What the panel shows: the whole list, one task's page, or nothing about tasks. */
export type TasksOnScreen = "list" | { readonly taskId: string } | null;

/** The failures the person is looking at. A page opened on an earlier try shows the newest one. */
export function failuresOnScreen(
  failures: readonly TaskAppGroup[],
  shown: TasksOnScreen,
): readonly string[] {
  if (!shown) return [];
  return failures
    .filter(
      ({ task, attempts, parts }) =>
        shown === "list" || [task, ...attempts, ...parts].some(({ id }) => id === shown.taskId),
    )
    .map(({ task }) => task.id);
}

/** `Needs your answer: Rollout`, `Didn't finish: Deploy`, `Working on 3 tasks`; null = no line. */
export function describeTaskLine(
  now: readonly TaskAppGroup[],
  failures: readonly TaskAppGroup[],
): TaskLine | null {
  const waiting = now.filter(({ outcome }) => outcome.state === "waiting");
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
  const working = now.filter(({ outcome }) => outcome.state === "working");
  if (working.length === 0) return null;
  if (working.length > 1) return { tone: "quiet", text: `Working on ${working.length} tasks` };
  const { task, parts, title, outcome } = working[0]!;
  if (parts.length > 0) {
    return {
      tone: "quiet",
      text: `Working on: ${title}${outcome.text ? ` (${outcome.text})` : ""}`,
    };
  }
  const verb = tryingAgain(working[0]!)?.fell
    ? "Trying again"
    : task.status === "queued"
      ? "Starting soon"
      : "Working on";
  return {
    tone: "quiet",
    text: `${verb}: ${title}`,
  };
}

const SEEN_KEY_PREFIX = "uno2:seen-failed-tasks:";
const SEEN_LIMIT = 100;

export function readSeenFailures(botId: string): ReadonlySet<string> {
  try {
    const parsed: unknown = JSON.parse(ownStorage()?.getItem(SEEN_KEY_PREFIX + botId) ?? "[]");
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
    ownStorage()?.setItem(SEEN_KEY_PREFIX + botId, JSON.stringify(next));
  } catch {
    // Private mode or a full disk: seen for this visit only.
  }
  return new Set(next);
}
