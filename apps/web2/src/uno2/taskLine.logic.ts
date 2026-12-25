/**
 * The one line about a bot's tasks under its message box, in plain words.
 * Tasks are not shown in the conversation itself, so this line is where the
 * person hears of them: what needs them first, then what fell, what is ready to
 * look at, and only then what is going on. Absent when there is nothing to say.
 * It reads the same rows as the task list, so its numbers are the list's.
 *
 * @module uno2/taskLine.logic
 */
import { taskNeed, taskWait } from "./botTaskSignals";
import { ownStorage } from "./ownStorage";
import { groupKey, type TaskAppGroup, tryingAgain } from "./taskApp.logic";

export interface TaskLine {
  /** What matters most now, in words. */
  readonly text: string;
  /** The rest of it, shorter: `8 tasks`, `2 working`. */
  readonly more: readonly string[];
  readonly tone: "quiet" | "ready" | "attention";
  /**
   * The one task the words name: a click opens it. Null: the whole list, also
   * when the line has more news than this one, or that news would be passed by.
   */
  readonly taskId: string | null;
}

/** An older failure is history, not news. */
const NEWS_MS = 24 * 60 * 60 * 1000;
/** The bot tells a result in its own words within this long; until then the line waits for them. */
export const BOT_TELLS_MS = 45_000;

/** Tasks that fell and the person has not looked at yet. */
export function freshFailures(
  now: readonly TaskAppGroup[],
  seenIds: ReadonlySet<string>,
  nowMs: number,
): readonly TaskAppGroup[] {
  return now.filter(
    ({ outcome, task, updatedMs }) =>
      outcome.state === "failed" && !seenIds.has(task.id) && nowMs - updatedMs < NEWS_MS,
  );
}

/** Results waiting to be looked at that the person has not opened yet. */
export function freshResults(
  now: readonly TaskAppGroup[],
  seenIds: ReadonlySet<string>,
): readonly TaskAppGroup[] {
  return now.filter(({ outcome, task }) => outcome.state === "ready" && !seenIds.has(task.id));
}

/** The end of a task as the chat heard of it. */
export interface TaskEnd {
  readonly group: TaskAppGroup;
  readonly atMs: number;
}

/** Finished tasks nobody has said a word about in the chat: without this they would end in silence. */
export function untoldResults(
  ends: readonly TaskEnd[],
  seenIds: ReadonlySet<string>,
  nowMs: number,
): readonly TaskAppGroup[] {
  return ends
    .filter(({ group, atMs }) => {
      const age = nowMs - atMs;
      return !seenIds.has(group.task.id) && age >= BOT_TELLS_MS && age < NEWS_MS;
    })
    .map(({ group }) => group);
}

/** What the panel shows: the whole list, one task's page or its report, or nothing about tasks. */
export type TasksOnScreen = "list" | { readonly taskId: string; readonly report?: boolean } | null;

/** A report open beside Tasks says what came of its task, as a page in Tasks does. */
export function tasksOnScreen(
  botId: string | null,
  tasks: TasksOnScreen,
  report: { readonly botId: string; readonly taskId: string } | null,
): TasksOnScreen {
  if (tasks) return tasks;
  return report && report.botId === botId ? { taskId: report.taskId, report: true } : null;
}

/**
 * The news the person is looking at. A page opened on an earlier try shows the
 * newest one; a report is of its own try only.
 */
export function newsOnScreen(
  news: readonly TaskAppGroup[],
  shown: TasksOnScreen,
): readonly string[] {
  if (!shown) return [];
  return news
    .filter(({ task, attempts, parts }) => {
      if (shown === "list" || task.id === shown.taskId) return true;
      return !shown.report && [...attempts, ...parts].some(({ id }) => id === shown.taskId);
    })
    .map(({ task }) => task.id);
}

/** One thing the person has to do, with every task that waits for it. */
interface Ask {
  readonly text: string;
  readonly groups: TaskAppGroup[];
  /** The bot service says what it needs; otherwise it is a question of the one task. */
  readonly named: boolean;
}

/** Eight tasks that wait for one permission are one ask. */
function asksOf(waiting: readonly TaskAppGroup[]): readonly Ask[] {
  const asks = new Map<string, Ask>();
  for (const group of waiting) {
    const tasks = group.parts.length > 0 ? group.parts : [group.task];
    const needs = tasks.map(taskNeed).filter((need) => need !== null);
    // One part of a job may wait for a permission while another has a question.
    const asksInWords = tasks.some((task) => task.status === "waiting_user" && !taskNeed(task));
    if (needs.length === 0 || asksInWords) {
      asks.set(`task:${groupKey(group)}`, { text: group.title, groups: [group], named: false });
    }
    for (const need of needs) {
      const ask = asks.get(need.id) ?? { text: need.text, groups: [], named: true };
      if (!ask.groups.includes(group)) ask.groups.push(group);
      asks.set(need.id, ask);
    }
  }
  return [...asks.values()];
}

/** Waits by itself, for a limit or a free computer: nobody has to do a thing. */
const isPaused = ({ outcome, task, parts }: TaskAppGroup) =>
  outcome.state === "working" && parts.length === 0 && taskWait(task) !== null;
const isWorking = (group: TaskAppGroup) => group.outcome.state === "working" && !isPaused(group);

const one = (groups: readonly TaskAppGroup[]) => (groups.length === 1 ? groups[0]!.task.id : null);

/** `4 of 6 parts done` → `4 of 6 done`: the word costs the room of the name. */
const shortParts = (text: string) => text.replace(" parts done", " done");

/** `Needs your answer: Rollout`, `Ready: Price page`, `Working on 3 tasks`; null = no line. */
export function describeTaskLine(
  now: readonly TaskAppGroup[],
  failures: readonly TaskAppGroup[],
  results: readonly TaskAppGroup[] = [],
): TaskLine | null {
  const waiting = now.filter(({ outcome }) => outcome.state === "waiting");
  const paused = now.filter(isPaused);
  const working = now.filter(isWorking);
  const also = {
    failed: failures.length > 0 ? `${failures.length} didn't finish` : null,
    ready: results.length > 0 ? `${results.length} ready` : null,
    working: working.length > 0 ? `${working.length} working` : null,
    paused: paused.length > 0 ? `${paused.length} paused` : null,
  };
  const more = (own: string | null, ...rest: readonly (string | null)[]) =>
    [own, ...rest].filter((part) => part !== null).slice(0, 2);

  const asks = asksOf(waiting);
  if (asks.length > 0) {
    const rest = [also.failed, also.ready, also.working] as const;
    const [ask] = asks;
    if (asks.length > 1) {
      const text = asks.some(({ named }) => named)
        ? `${asks.length} things need you`
        : `${asks.length} tasks need your answer`;
      return { tone: "attention", text, more: more(null, ...rest), taskId: null };
    }
    const count = ask!.groups.length;
    return {
      tone: "attention",
      text: `${ask!.named ? "Needs you" : "Needs your answer"}: ${ask!.text}`,
      more: more(count > 1 ? `${count} tasks` : null, ...rest),
      taskId: also.failed || also.ready ? null : one(ask!.groups),
    };
  }
  if (failures.length > 0) {
    return {
      tone: "attention",
      text:
        failures.length === 1
          ? `Didn't finish: ${failures[0]!.title}`
          : `${failures.length} tasks didn't finish`,
      more: more(null, also.ready, also.working, also.paused),
      taskId: also.ready ? null : one(failures),
    };
  }
  if (results.length > 0) {
    return {
      tone: "ready",
      text:
        results.length === 1 ? `Ready: ${results[0]!.title}` : `${results.length} results ready`,
      more: more(null, also.working, also.paused),
      taskId: one(results),
    };
  }
  if (working.length > 1) {
    return {
      tone: "quiet",
      text: `Working on ${working.length} tasks`,
      more: more(null, also.paused),
      taskId: null,
    };
  }
  if (working.length === 1) {
    const { task, parts, title, outcome } = working[0]!;
    const verb =
      parts.length > 0
        ? "Working on"
        : tryingAgain(working[0]!)?.fell
          ? "Trying again"
          : task.status === "queued"
            ? "Starting soon"
            : "Working on";
    return {
      tone: "quiet",
      text: `${verb}: ${title}`,
      more: more(parts.length > 0 && outcome.text ? shortParts(outcome.text) : null, also.paused),
      taskId: task.id,
    };
  }
  if (paused.length === 0) return null;
  const [reason, ...others] = [...new Set(paused.map(({ task }) => taskWait(task)!.text))];
  const queued = paused.every(({ task }) => taskWait(task)!.reason === "queue");
  return {
    tone: "quiet",
    text:
      paused.length === 1
        ? `${queued ? "Starting soon" : "Paused"}: ${paused[0]!.title}`
        : `${paused.length} tasks ${queued ? "start soon" : "paused"}`,
    // Why and until when, in the service's words; different reasons are in the list.
    more: others.length === 0 ? [reason!] : [],
    taskId: one(paused),
  };
}

/** The sign on the bot's face on top of the chat: the line's own news, else whether it is at work. */
export function workFaceState(
  now: readonly TaskAppGroup[],
  line: TaskLine | null,
): "rest" | "working" | "needs_you" | "done" {
  if (line?.tone === "attention") return "needs_you";
  if (line?.tone === "ready") return "done";
  return now.some(isWorking) ? "working" : "rest";
}

// ── What the person has already looked at ────────────────────────────────────

const SEEN_KEY_PREFIX = {
  failed: "uno2:seen-failed-tasks:",
  ready: "uno2:seen-ready-tasks:",
} as const;
export type TaskNews = keyof typeof SEEN_KEY_PREFIX;
const SEEN_LIMIT = 100;

export function readSeen(news: TaskNews, botId: string): ReadonlySet<string> {
  try {
    const parsed: unknown = JSON.parse(
      ownStorage()?.getItem(SEEN_KEY_PREFIX[news] + botId) ?? "[]",
    );
    return new Set(Array.isArray(parsed) ? parsed.filter((id) => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

/** Adds what was looked at; `again` is running once more, so its next end is news. */
export function rememberSeen(
  news: TaskNews,
  botId: string,
  seen: ReadonlySet<string>,
  ids: readonly string[],
  again: readonly string[] = [],
): ReadonlySet<string> {
  const next = [...new Set([...seen, ...ids])]
    .filter((id) => !again.includes(id))
    .slice(-SEEN_LIMIT);
  try {
    ownStorage()?.setItem(SEEN_KEY_PREFIX[news] + botId, JSON.stringify(next));
  } catch {
    // Private mode or a full disk: seen for this visit only.
  }
  return new Set(next);
}
