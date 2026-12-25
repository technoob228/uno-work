/**
 * What the Tasks tab puts on the screen, out of the rows of `taskApp.logic`: what
 * needs the person first, one row for one thing to do however many tasks stand on
 * it, then the work by its directions. And what a card says of one task: the
 * outcome, what was handed over, who worked on it.
 *
 * Rows keep their places while the work goes on: only a new task moves them, so
 * nothing slips from under the pointer.
 *
 * @module uno2/taskBoard.logic
 */
import {
  askingTasks,
  groupPause,
  hasProof,
  linkLabel,
  outcomeTone,
  resultLead,
  type TaskAppGroup,
  taskOutcome,
} from "./taskApp.logic";
import {
  directionOf,
  handedOver,
  headlineOf,
  isPullRequest,
  mainRun,
  type ModelMaker,
  type Need,
  needOf,
  oneLine,
  openableAddress,
  type RunLine,
  type TaskArtifact,
} from "./taskWork.logic";
import type { BotProfile, BotTask } from "./types";

// ── Needs you ───────────────────────────────────────────────────────────────

export interface NeedRow {
  readonly key: string;
  readonly bot: BotProfile;
  readonly need: Need;
  /** Everything that goes on after the one press, the longest waiting first. */
  readonly tasks: readonly { readonly group: TaskAppGroup; readonly task: BotTask }[];
}

/** One row for one thing to do. What holds up the most work comes first. */
export function needRows(groups: readonly TaskAppGroup[]): readonly NeedRow[] {
  const rows = new Map<string, NeedRow>();
  for (const group of groups) {
    for (const task of askingTasks(group)) {
      const need = needOf(task)!;
      const key = `${group.bot.id} ${need.id}`;
      const row = rows.get(key);
      rows.set(key, {
        key,
        bot: group.bot,
        // The newest words about it are the ones that hold.
        need: row && row.need.sinceMs >= need.sinceMs ? row.need : need,
        tasks: [...(row?.tasks ?? []), { group, task }],
      });
    }
  }
  return [...rows.values()]
    .map((row) => ({
      ...row,
      tasks: row.tasks.toSorted((a, b) => createdMs(a.task) - createdMs(b.task)),
    }))
    .toSorted(
      (a, b) =>
        b.tasks.length - a.tasks.length ||
        a.need.sinceMs - b.need.sinceMs ||
        a.key.localeCompare(b.key),
    );
}

// ── Directions of work ──────────────────────────────────────────────────────

export interface WorkStream {
  readonly id: string;
  /** Null: the tasks without a direction. */
  readonly title: string | null;
  readonly groups: readonly TaskAppGroup[];
}

const createdMs = (task: BotTask) => Date.parse(task.created_at) || 0;

const byNewest = (a: TaskAppGroup, b: TaskAppGroup) =>
  createdMs(b.task) - createdMs(a.task) || a.task.id.localeCompare(b.task.id);

function streamOf(task: BotTask): { readonly id: string; readonly title: string } | null {
  const id = oneLine(task.workstream?.id, 300);
  const title = directionOf(task);
  return id && title ? { id, title } : null;
}

/** The rows by direction, by its `id`; the last asked for first, those without one at the end. */
export function workStreams(groups: readonly TaskAppGroup[]): readonly WorkStream[] {
  const streams = new Map<string, WorkStream>();
  const others: TaskAppGroup[] = [];
  for (const group of groups.toSorted(byNewest)) {
    const own = streamOf(group.task) ?? group.parts.map(streamOf).find((found) => found !== null);
    if (!own) {
      others.push(group);
      continue;
    }
    const stream = streams.get(own.id);
    // Renamed on the way: the newest task knows its name.
    streams.set(own.id, {
      id: own.id,
      title: stream?.title ?? own.title,
      groups: [...(stream?.groups ?? []), group],
    });
  }
  return others.length > 0
    ? [...streams.values(), { id: "", title: null, groups: others }]
    : [...streams.values()];
}

/**
 * `2 working · 1 ready`: where a direction stands. Its tasks that wait for the
 * person count too: they themselves are in Needs you, not under the direction.
 */
export function streamSummary(groups: readonly TaskAppGroup[]): string {
  const count = (test: (group: TaskAppGroup) => boolean) => groups.filter(test).length;
  const paused = count((group) => groupPause(group) !== null);
  return [
    [count(({ outcome }) => outcome.state === "working") - paused, "working"],
    [count(({ outcome }) => outcome.state === "waiting"), "waiting"],
    [paused, "paused"],
    [count(({ outcome }) => outcome.state === "ready"), "ready"],
    [count(({ outcome }) => outcome.state === "failed"), "didn't finish"],
  ]
    .filter(([number]) => Number(number) > 0)
    .map(([number, word]) => `${number} ${word}`)
    .join(" · ");
}

/** A long list shows this many rows at once. */
const ROWS_SEEN = 6;
/** Of a direction's rows, work that goes on: results don't hide that something is being done. */
const WORK_SEEN = 2;

/** The start of a long list. A row or two is never hidden to save a line. */
export function firstOf<T>(rows: readonly T[], count = ROWS_SEEN): readonly T[] {
  return rows.length <= count + 2 ? rows : rows.slice(0, count);
}

/** What can't wait goes first: a question, then what didn't work out. */
const urgency = ({ outcome }: TaskAppGroup) =>
  outcome.state === "waiting" ? 0 : outcome.state === "failed" ? 1 : 2;

/**
 * The rows of a long direction (or of a job in many parts) that are seen at once, so it
 * doesn't push the rest out of sight: what there is to look at and the newest work, in the
 * list's own order.
 */
export function rowsInSight(rows: readonly TaskAppGroup[]): readonly TaskAppGroup[] {
  if (firstOf(rows) === rows) return rows;
  const goesOn = ({ outcome }: TaskAppGroup) => outcome.state === "working";
  const work = rows.filter(goesOn);
  const toLookAt = rows
    .filter((row) => !goesOn(row))
    .toSorted((a, b) => urgency(a) - urgency(b))
    .slice(0, ROWS_SEEN - Math.min(WORK_SEEN, work.length));
  const seen = new Set([...toLookAt, ...work.slice(0, ROWS_SEEN - toLookAt.length)]);
  return rows.filter((row) => seen.has(row));
}

// ── One row ─────────────────────────────────────────────────────────────────

/** The dot beside the work: goes on, stands, done, didn't work out. */
export type WorkMark = "working" | "paused" | "needs" | "ready" | "failed" | "off";

export function workMark(group: TaskAppGroup): WorkMark {
  switch (group.outcome.state) {
    case "waiting":
      return "needs";
    case "working":
      return groupPause(group) ? "paused" : "working";
    case "failed":
      return "failed";
    default:
      return outcomeTone(group.outcome) === "ok" ? "ready" : "off";
  }
}

export interface RowModel {
  readonly name: string;
  readonly maker: ModelMaker | null;
  /** It is at work right now; otherwise it was the last one. */
  readonly now: boolean;
}

/** The model of a row: the one at work, of whichever part is going on. */
export function rowModel(group: TaskAppGroup): RowModel | null {
  const tasks = group.parts.length > 0 ? [...group.parts, group.task] : [group.task];
  const runs = tasks.flatMap((task) => mainRun(task) ?? []);
  const run = runs.findLast(({ state }) => state === "running") ?? runs.at(-1);
  if (!run?.model) return null;
  return {
    name: run.model,
    maker: run.maker,
    now: run.state === "running" && group.outcome.state === "working" && !groupPause(group),
  };
}

/** Whose models work on it: the pictures beside it. A job in parts may have several. */
export function rowMakers(group: TaskAppGroup): readonly (ModelMaker | null)[] {
  const tasks = group.parts.length > 0 ? group.parts : [group.task];
  const makers = new Set(tasks.map((task) => mainRun(task)?.maker ?? null));
  // Nobody knows about some of them: the ones that are known say enough.
  if (makers.size > 1) makers.delete(null);
  return [...makers];
}

/** Marks of Markdown would stand in a plain line as they are. */
function withoutMarks(text: string): string {
  return text
    .replace(/!?\[([^\]\n]*)\]\([^)\s]*\)/g, "$1")
    .replace(/[*_`~]{1,3}(\S[^*_`~\n]*?)[*_`~]{1,3}/g, "$1")
    .replace(/^\s*(?:#{1,6}|>|[-*+]|\d+[.)])\s+/gm, "");
}

/** What is going on with it, or what came of it, in one plain line. */
export function rowLine(group: TaskAppGroup): string | null {
  const { task, outcome } = group;
  if (group.parts.length > 0) return outcome.text;
  if (outcome.state !== "waiting" && outcome.state !== "working") {
    const headline = headlineOf(task);
    if (headline) return headline;
  }
  return oneLine(withoutMarks(outcome.text ?? ""), 240) || null;
}

// ── One card ────────────────────────────────────────────────────────────────

/** What the task handed over: what the bot service says, or what an older one left in the words. */
export function artifactsOf(group: TaskAppGroup): readonly TaskArtifact[] {
  const { task, outcome, parts } = group;
  if (parts.length > 0) {
    const seen = new Set<string>();
    return parts
      .flatMap((part) =>
        artifactsOfTask(part).map((artifact) => ({ ...artifact, id: `${part.id}:${artifact.id}` })),
      )
      .filter(({ target, title }) => {
        if (target?.type === "report") return true;
        const key = target ? JSON.stringify(target) : title;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
  }
  return handedOver(task) ?? provenBy(outcome);
}

/** The task that made it: one of the parts, when the row stands for several. */
export function makerOf(group: TaskAppGroup, artifact: Pick<TaskArtifact, "id">): BotTask {
  const made = (part: BotTask) =>
    artifactsOfTask(part).some(({ id }) => `${part.id}:${id}` === artifact.id);
  return group.parts.find(made) ?? group.task;
}

/** The same for one task on its own. */
export function artifactsOfTask(task: BotTask): readonly TaskArtifact[] {
  return handedOver(task) ?? provenBy(taskOutcome(task));
}

/** Pictures, files and pages an older task only named. */
function provenBy(outcome: TaskAppGroup["outcome"]): readonly TaskArtifact[] {
  if (!hasProof(outcome)) return [];
  const { names } = outcome;
  const item = (kind: TaskArtifact["kind"]) => (url: string) => {
    const target = openableAddress(url);
    const name = names[url] ?? (target?.type === "file" ? target.fileName : linkLabel(url));
    return { id: url, kind, title: oneLine(name, 160) || "File", target };
  };
  return [
    ...outcome.links.map((url) => item(isPullRequest(url) ? "pr" : "site")(url)),
    ...outcome.images.map(item("image")),
    ...outcome.videos.map(item("video")),
    ...outcome.files.map(item("file")),
  ];
}

export interface CardWords {
  /** The outcome in one phrase. */
  readonly lead: string | null;
  /** The phrase is a headline: plain words, whatever marks are in them. Otherwise Markdown. */
  readonly leadIsPlain: boolean;
  /** What more the bot said of it; Markdown. */
  readonly rest: string | null;
}

const plain = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** The same words, whatever stands between and after them. */
export const sameWords = (a: string, b: string): boolean => plain(a) === plain(b);

/** The words of a finished task: the headline, and the rest only if it adds something. */
export function cardWords(group: TaskAppGroup): CardWords {
  const text = group.outcome.text?.trim() ?? "";
  const headline = group.parts.length > 0 ? null : headlineOf(group.task);
  if (!headline) {
    const { lead, rest } = resultLead(text);
    return { lead: lead || null, leadIsPlain: false, rest: rest || null };
  }
  const { lead, rest } = resultLead(text);
  // The first sentence often says the same in other words.
  const repeats =
    plain(headline).startsWith(plain(lead)) || plain(lead).startsWith(plain(headline));
  const more = lead && repeats ? rest : text;
  return {
    lead: headline,
    leadIsPlain: true,
    rest: more && !sameWords(more, headline) ? more : null,
  };
}

/** The goes of a task, or of every part of a parallel job. */
export function namedRuns(
  tasks: readonly { readonly title: string; readonly runs: readonly RunLine[] }[],
): readonly RunLine[] {
  const several = tasks.length > 1;
  return tasks.flatMap(({ title, runs }, index) =>
    runs.map((run) => ({
      ...run,
      id: several ? `${index}:${run.id}` : run.id,
      part: several ? [title, run.part].filter(Boolean).join(" · ") : run.part,
    })),
  );
}
