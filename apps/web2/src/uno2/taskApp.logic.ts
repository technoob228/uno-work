/**
 * What the Tasks mini-app in the right panel says about the bots' tasks: one
 * line per wish (its attempts folded together), the outcome with its proof
 * (picture, link, words), whether there is anything to accept, and what
 * belongs to Now versus Later. Nothing a person asked for ages out of sight:
 * an old failed or unseen task moves to Later, it never disappears.
 *
 * @module uno2/taskApp.logic
 */
import { sanitizeHumanTaskText } from "./humanTasksApi";
import type { BotProfile, BotTask } from "./types";

const DAY_MS = 86_400_000;
/** A result or a failure nobody looked at stays in Now this long, then waits in Later. */
export const FRESH_MS = 3 * DAY_MS;

export type TaskOutcomeState =
  | "waiting"
  | "working"
  | "ready"
  /** Finished, but left nothing to look at. */
  | "no_proof"
  | "failed"
  | "stopped";

export interface TaskOutcome {
  readonly state: TaskOutcomeState;
  /** The result, the question, the reason of a failure or the current step. */
  readonly text: string | null;
  readonly images: readonly string[];
  readonly links: readonly string[];
  /** Stored files that aren't pictures: saved to the computer on a click. */
  readonly files: readonly string[];
}

export interface TaskAppGroup {
  /** The newest attempt: what the row and the page show. */
  readonly task: BotTask;
  readonly bot: BotProfile;
  /** Earlier attempts at the same wish, newest first. */
  readonly attempts: readonly BotTask[];
  /** Parallel parts of one job (a burst), when the row stands for several tasks. */
  readonly parts: readonly BotTask[];
  readonly title: string;
  readonly outcome: TaskOutcome;
  readonly updatedMs: number;
}

export interface TaskAppSections {
  readonly now: readonly TaskAppGroup[];
  readonly later: readonly TaskAppGroup[];
  readonly done: readonly TaskAppGroup[];
}

const IMAGE_RE = /\.(?:png|jpe?g|gif|webp|avif)(?:$|[?#])/i;
const MD_IMAGE_RE = /!\[[^\]]*\]\(([^)\s]+)\)/g;
const URL_RE = /https?:\/\/[^\s<>"'`)\]]+/g;
const INTERNAL_FILE_RE = /(?:\/|%2F)(?:traces|logs)(?:\/|%2F)/i;
/** Words that only repeat the status: not a result anybody can check. */
const EMPTY_RESULT_RE =
  /^(?:task\s+)?(?:done|completed?|finished|failed|cancelled|canceled|stopped(?: before finishing)?|ok|success(?:ful(?:ly)?)?|ready|готово|сделано|выполнено|завершено|ошибка|запустил ещё раз|поправляю по замечанию)(?:\s+successfully)?[\s.!…✅]*$/i;
/** A raw command, not words for a person. */
const COMMAND_RE =
  /^(?:(?:run(?:ning)?|ran)\s+)?(?:bash|sh|zsh|exec)\b[\s:]|^\$\s|^[A-Z_]+=\/|^(?:cd|git|npm|bun|curl|ssh|python3?|node|sed|grep|cat|ls)\s+\S/;

function parseMs(iso: string | null | undefined): number {
  const ms = iso ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(ms) ? ms : 0;
}

export function looksLikeCommand(text: string): boolean {
  return COMMAND_RE.test(text.trim());
}

function decoded(url: string): string {
  try {
    return decodeURIComponent(url);
  } catch {
    return url;
  }
}

function isImageUrl(url: string): boolean {
  return IMAGE_RE.test(decoded(url));
}

function isSafeLink(url: string): boolean {
  return /^https?:\/\//i.test(url) || /^\/(?!\/)/.test(url);
}

/** Pictures, links and files of a task, without the bot's own trace files. */
export function taskProof(task: BotTask): {
  readonly images: readonly string[];
  readonly links: readonly string[];
  readonly files: readonly string[];
} {
  const images = new Set<string>();
  const links = new Set<string>();
  const files = new Set<string>();
  const result = task.result ?? "";
  const words = `${result}\n${task.summary ?? ""}`;
  const add = (raw: string, picture = false) => {
    const url = raw.trim().replace(/[.,;:!?*_]+$/, "");
    if (!isSafeLink(url) || INTERNAL_FILE_RE.test(url)) return;
    if (picture || isImageUrl(url)) images.add(url);
    else if (url.includes("/v1/artifacts/")) files.add(url);
    else links.add(url);
  };
  for (const url of task.artifact_urls ?? []) add(url);
  for (const match of words.matchAll(MD_IMAGE_RE)) add(match[1]!, true);
  for (const match of words.replace(MD_IMAGE_RE, "").matchAll(URL_RE)) add(match[0]);
  return { images: [...images], links: [...links], files: [...files] };
}

function meaningfulText(raw: string | undefined): string | null {
  // Line breaks carry the shape of a longer result: clean each line on its own.
  const text = (raw ?? "")
    .replace(MD_IMAGE_RE, "")
    .split("\n")
    .map((line) => {
      const indent = /^\s*/.exec(line)?.[0] ?? "";
      const clean = sanitizeHumanTaskText(line);
      return clean ? `${indent}${clean}` : "";
    })
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!text || EMPTY_RESULT_RE.test(text) || looksLikeCommand(text)) return null;
  return text;
}

function normalized(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export function taskTitle(task: BotTask): string {
  const raw = (task.wish || task.title || "").replace(/\s+/g, " ").trim();
  return raw || "Task";
}

export function taskOutcome(task: BotTask): TaskOutcome {
  const proof = taskProof(task);
  const outcome = (state: TaskOutcomeState, text: string | null): TaskOutcome => ({
    state,
    text,
    ...proof,
  });
  switch (task.status) {
    case "waiting_user":
      return outcome("waiting", meaningfulText(task.waiting_question));
    case "queued":
    case "running":
      return outcome("working", meaningfulText(task.live_snapshot?.current_action));
    case "failed":
      return outcome(
        "failed",
        meaningfulText(task.error) ?? meaningfulText(task.result) ?? meaningfulText(task.summary),
      );
    case "done": {
      const own = new Set([task.title, task.wish ?? ""].map(normalized));
      const text = [task.result, task.summary]
        .map((raw) => meaningfulText(withoutBareLinks(raw ?? "")))
        // Repeating the request back is not a result.
        .find((candidate) => candidate !== null && !own.has(normalized(candidate)));
      const stoppedEarly = /reached step budget/i.test(`${task.result ?? ""} ${task.summary}`);
      if (stoppedEarly) return outcome("failed", text ?? null);
      const seen =
        Boolean(text) || [proof.images, proof.links, proof.files].some((list) => list.length > 0);
      return outcome(seen ? "ready" : "no_proof", text ?? null);
    }
    default:
      return outcome("stopped", null);
  }
}

const LEAD_CHARS = 320;

/** The words without lines that are only an address: the link is right below as proof. */
function withoutBareLinks(text: string): string {
  return text.replace(/^[\s*_-]*https?:\/\/\S+\s*$/gm, "").replace(/\n{3,}/g, "\n\n").trim();
}

/** The first words of a result ("what came out of it") and whether there is more to read. */
export function resultLead(text: string): { readonly lead: string; readonly more: boolean } {
  if (text.length <= LEAD_CHARS) return { lead: text, more: false };
  const paragraph = text.split(/\n\s*\n/, 1)[0]!.trim();
  if (paragraph.length <= LEAD_CHARS) return { lead: paragraph, more: true };
  const start = paragraph.slice(0, LEAD_CHARS);
  const sentence = /^[\s\S]*[.!?…](?=\s)/.exec(start)?.[0];
  return { lead: sentence ?? `${start.replace(/\s+\S*$/, "")}…`, more: true };
}

/** What exactly "Accept" accepts, in one line. */
export function acceptLine(outcome: TaskOutcome): string {
  const named = (list: readonly string[], one: string) =>
    list.length === 0 ? null : list.length === 1 ? one : `${one}s`;
  const parts = [
    named(outcome.links, "page"),
    named(outcome.images, "picture"),
    named(outcome.files, "file"),
  ].filter((part) => part !== null);
  const what = parts.length > 0 ? parts.join(", ").replace(/, ([^,]*)$/, " and $1") : "answer";
  return `You're accepting the ${what} above. The task then moves to Done.`;
}

/** "Accept" is offered only when there is a result to look at. */
export function canAccept(group: TaskAppGroup): boolean {
  return group.outcome.state === "ready" && !group.task.closed_at;
}

function burstTitle(task: BotTask): string {
  return task.burst_title?.trim() || taskTitle(task);
}

function burstOutcome(parts: readonly BotTask[]): TaskOutcome {
  const outcomes = parts.map(taskOutcome);
  const has = (state: TaskOutcomeState) => outcomes.some((outcome) => outcome.state === state);
  const finished = outcomes.filter(({ state }) => state === "ready" || state === "no_proof").length;
  const failed = outcomes.filter(({ state }) => state === "failed").length;
  const state: TaskOutcomeState = has("waiting")
    ? "waiting"
    : has("working")
      ? "working"
      : has("ready")
        ? "ready"
        : failed > 0
          ? "failed"
          : has("no_proof")
            ? "no_proof"
            : "stopped";
  return {
    state,
    text: `${finished} of ${parts.length} parts done${failed > 0 ? `, ${failed} didn't finish` : ""}`,
    images: [...new Set(outcomes.flatMap((outcome) => outcome.images))],
    links: [...new Set(outcomes.flatMap((outcome) => outcome.links))],
    files: [...new Set(outcomes.flatMap((outcome) => outcome.files))],
  };
}

const OPEN_STATUSES: ReadonlySet<BotTask["status"]> = new Set(["waiting_user", "running", "queued"]);

/** One group per wish: repeated attempts and parallel parts fold into one row. */
export function groupTasks(
  bots: readonly BotProfile[],
  tasksByBot: Readonly<Record<string, readonly BotTask[]>> | undefined,
): readonly TaskAppGroup[] {
  const groups: TaskAppGroup[] = [];
  for (const bot of bots) {
    const tasks = (tasksByBot?.[bot.id] ?? [])
      .filter((task) => !task.parent_task_id?.trim() && !task.silent)
      .toSorted((a, b) => parseMs(b.created_at) - parseMs(a.created_at));
    const bursts = new Map<string, BotTask[]>();
    const singles: BotTask[] = [];
    for (const task of tasks) {
      if (!task.burst_id) singles.push(task);
      else bursts.set(task.burst_id, [...(bursts.get(task.burst_id) ?? []), task]);
    }
    for (const newestFirst of bursts.values()) {
      const parts = newestFirst.toSorted((a, b) => (a.burst_index ?? 0) - (b.burst_index ?? 0));
      groups.push({
        // Open while any part is open.
        task: parts.find((part) => !part.closed_at) ?? parts[0]!,
        bot,
        attempts: [],
        parts,
        title: burstTitle(parts[0]!),
        outcome: burstOutcome(parts),
        updatedMs: Math.max(...parts.map((part) => parseMs(part.updated_at))),
      });
    }

    // Newest first, so the first task seen for a wish is the one that counts.
    const headById = new Map<string, BotTask>();
    const headByWish = new Map<string, BotTask>();
    const attempts = new Map<string, BotTask[]>();
    for (const task of singles) {
      const wish = task.schedule_id ? `schedule:${task.schedule_id}` : normalized(taskTitle(task));
      const sameWish = headByWish.get(wish);
      const gaveUp = task.status === "failed" || task.status === "cancelled";
      // Yesterday's run that still asks or works is current: folded away, nobody would answer it.
      const open = OPEN_STATUSES.has(task.status) && !task.closed_at;
      const head = open
        ? task
        : (headById.get(task.id) ??
          (sameWish && (gaveUp || task.schedule_id) ? sameWish : undefined) ??
          task);
      if (head === task) {
        attempts.set(task.id, []);
        if (!headByWish.has(wish)) headByWish.set(wish, task);
      } else {
        attempts.get(head.id)!.push(task);
      }
      if (task.retry_of) headById.set(task.retry_of, head);
    }
    for (const task of singles) {
      const earlier = attempts.get(task.id);
      if (!earlier) continue;
      groups.push({
        task,
        bot,
        attempts: earlier,
        parts: [],
        title: taskTitle(task),
        outcome: taskOutcome(task),
        updatedMs: parseMs(task.updated_at),
      });
    }
  }
  return groups;
}

const NOW_ORDER: Readonly<Record<TaskOutcomeState, number>> = {
  waiting: 0,
  ready: 1,
  failed: 2,
  working: 3,
  no_proof: 4,
  stopped: 5,
};

function byImportance(a: TaskAppGroup, b: TaskAppGroup): number {
  return NOW_ORDER[a.outcome.state] - NOW_ORDER[b.outcome.state] || b.updatedMs - a.updatedMs;
}

function isClosed(group: TaskAppGroup): boolean {
  return group.parts.length > 0
    ? group.parts.every((part) => part.closed_at)
    : Boolean(group.task.closed_at);
}

/** `parked`: ids of tasks the person moved to Later. */
export function taskSections(
  groups: readonly TaskAppGroup[],
  options: { readonly now: number; readonly parked?: ReadonlySet<string> },
): TaskAppSections {
  const now: TaskAppGroup[] = [];
  const later: TaskAppGroup[] = [];
  const done: TaskAppGroup[] = [];
  for (const group of groups) {
    const { state } = group.outcome;
    if (state === "working" || state === "waiting") {
      // A question or a running task is current whatever its age.
      (options.parked?.has(group.task.id) && state === "waiting" ? later : now).push(group);
    } else if (isClosed(group) || state === "stopped") {
      done.push(group);
    } else if (state === "no_proof") {
      // "Finished" with nothing to show is worth one look, not a place in Later.
      (options.now - group.updatedMs > FRESH_MS ? done : now).push(group);
    } else if (
      options.parked?.has(group.task.id) ||
      options.now - group.updatedMs > FRESH_MS
    ) {
      later.push(group);
    } else {
      now.push(group);
    }
  }
  const newest = (a: TaskAppGroup, b: TaskAppGroup) => b.updatedMs - a.updatedMs;
  return {
    now: now.toSorted(byImportance),
    later: later.toSorted(newest),
    done: done.toSorted(newest),
  };
}

/** One task as a page of its own: a part of a parallel job, or a helper's task. */
export function singleGroup(bot: BotProfile, task: BotTask): TaskAppGroup {
  return {
    task,
    bot,
    attempts: [],
    parts: [],
    title: taskTitle(task),
    outcome: taskOutcome(task),
    updatedMs: parseMs(task.updated_at),
  };
}

/**
 * The group that holds this task: itself, an earlier attempt or a part of a job. A task the
 * list doesn't show (a helper's, a silent one) still opens when a link leads to it.
 */
export function findTaskGroup(
  groups: readonly TaskAppGroup[],
  botId: string,
  taskId: string,
  all?: {
    readonly bots: readonly BotProfile[];
    readonly tasksByBot: Readonly<Record<string, readonly BotTask[]>> | undefined;
  },
): TaskAppGroup | null {
  const listed = groups.find(
    (group) =>
      group.bot.id === botId &&
      (group.task.id === taskId ||
        group.attempts.some((task) => task.id === taskId) ||
        group.parts.some((task) => task.id === taskId)),
  );
  if (listed) return listed;
  const bot = all?.bots.find((candidate) => candidate.id === botId);
  const task = all?.tasksByBot?.[botId]?.find((candidate) => candidate.id === taskId);
  return bot && task ? singleGroup(bot, task) : null;
}

/** `/v1/artifacts/nova/files/price-list.csv` → `price-list.csv`. */
export function fileLabel(url: string): string {
  return decoded(url.split(/[?#]/, 1)[0]!.split("/").at(-1) ?? "") || "File";
}

export function outcomeLabel(outcome: TaskOutcome, closed: boolean): string {
  switch (outcome.state) {
    case "waiting":
      return "Needs your answer";
    case "working":
      return "Working on it";
    case "ready":
      return closed ? "Done" : "Ready to look at";
    case "no_proof":
      return "Finished, no result shown";
    case "failed":
      return "Didn't finish";
    default:
      return "Stopped";
  }
}

export function outcomeTone(outcome: TaskOutcome): "ok" | "attention" | "off" {
  if (outcome.state === "waiting" || outcome.state === "failed") return "attention";
  if (outcome.state === "working" || outcome.state === "ready") return "ok";
  return "off";
}

/** The quiet line in the bot's header; null when there is nothing to say. */
export function taskPillLabel(now: readonly TaskAppGroup[]): string | null {
  const count = (...states: readonly TaskOutcomeState[]) =>
    now.filter((group) => states.includes(group.outcome.state)).length;
  const working = count("working");
  const forYou = count("waiting", "ready", "failed");
  const parts = [
    working > 0 ? `${working} working` : null,
    forYou > 0 ? `${forYou} for you` : null,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : null;
}

export function linkLabel(url: string): string {
  try {
    const parsed = new URL(url, "https://uno.place");
    const path = decoded(parsed.pathname).replace(/\/$/, "");
    return `${parsed.host}${path}`;
  } catch {
    return url;
  }
}
