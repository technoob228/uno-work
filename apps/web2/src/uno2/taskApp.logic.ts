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
import {
  handedOver,
  headlineOf,
  isKnownStatus,
  needLabel,
  needOf,
  type Pause,
  pauseOf,
} from "./taskWork.logic";
import type { BotProfile, BotTask } from "./types";

const DAY_MS = 86_400_000;
/** A result or a failure nobody looked at stays in Now this long, then waits in Later. */
export const FRESH_MS = 3 * DAY_MS;

export type TaskOutcomeState =
  | "waiting"
  | "working"
  /** There is a page, a file or a picture to look at. */
  | "ready"
  /** Finished in words alone: the person has read them in the chat, nothing to accept. */
  | "answered"
  /** Finished, but neither words nor anything to look at. */
  | "no_proof"
  | "failed"
  | "stopped";

export interface TaskOutcome {
  readonly state: TaskOutcomeState;
  /** The result, the question, the reason of a failure or the current step. */
  readonly text: string | null;
  readonly images: readonly string[];
  readonly videos: readonly string[];
  readonly links: readonly string[];
  /** Stored files that aren't pictures or videos. */
  readonly files: readonly string[];
  /** What the bot called a link or a file (`Price page: https://…`), by address. */
  readonly names: Readonly<Record<string, string>>;
}

export interface TaskAppGroup {
  /** The newest attempt: what the row and the page show. */
  readonly task: BotTask;
  readonly bot: BotProfile;
  /** Earlier attempts at the same wish, newest first. */
  readonly attempts: readonly BotTask[];
  /** Parallel parts of one job (a burst), when the row stands for several tasks. */
  readonly parts: readonly BotTask[];
  /** What it started that the list doesn't show and that can't go on without the person. */
  readonly helpers?: readonly BotTask[];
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
const VIDEO_RE = /\.(?:mp4|webm|mov|m4v)(?:$|[?#])/i;
const MD_IMAGE_RE = /!\[[^\]]*\]\(([^)\s]+)\)/g;
const URL_RE = /https?:\/\/[^\s<>"'`)\]]+/g;
const MD_LINK_RE = /(?<!!)\[([^\]\n]+)\]\((https?:\/\/[^)\s]+|\/v1\/[^)\s]+)\)/g;
/** A line that is only an address, with or without its name: `Page: https://…`. */
const LINK_LINE_RE = /^[\s*_-]*(?:([^\n:]{1,60}):[\s*_]*)?(https?:\/\/\S+)[\s*_]*$/gm;
/** `Sources:` right over such lines: it goes with them. */
const SOURCES_HEAD_RE =
  /^[ \t#*_]*(?:sources?|references|links|источники|ссылки)[ \t*_]*:?[ \t*_]*\n(?=[\s*_-]*(?:[^\n:]{1,60}:[\s*_]*)?https?:\/\/\S+[\s*_]*$)/gim;
const INTERNAL_FILE_RE = /(?:\/|%2F)(?:traces|logs)(?:\/|%2F)/i;
/** `shop/letter.md`: a file the bot made and only named, without an address. */
const FILE_NAME_RE =
  /(?:^|[\s(`"'«:/])[\p{L}\p{N}_][\p{L}\p{N}_.-]*\.(?:html?|md|txt|pdf|docx?|xlsx?|csv|pptx?|png|jpe?g|svg|mp4|webm|zip)(?![\p{L}\p{N}])/iu;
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

type TaskProof = Pick<TaskOutcome, "images" | "videos" | "links" | "files" | "names">;

const cleanUrl = (raw: string) => raw.trim().replace(/[.,;:!?*_]+$/, "");

/** Pictures, videos, links and files of a task, without the bot's own trace files. */
export function taskProof(task: BotTask): TaskProof {
  const images = new Set<string>();
  const videos = new Set<string>();
  const links = new Set<string>();
  const files = new Set<string>();
  const result = task.result ?? "";
  const words = `${result}\n${task.summary ?? ""}`;
  const add = (raw: string, picture = false) => {
    const url = cleanUrl(raw);
    if (!isSafeLink(url) || INTERNAL_FILE_RE.test(url)) return;
    if (picture || isImageUrl(url)) images.add(url);
    else if (VIDEO_RE.test(decoded(url))) videos.add(url);
    else if (url.includes("/v1/artifacts/")) files.add(url);
    else links.add(url);
  };
  for (const url of task.artifact_urls ?? []) add(url);
  for (const match of words.matchAll(MD_IMAGE_RE)) add(match[1]!, true);
  const noPictures = words.replace(MD_IMAGE_RE, "");
  for (const match of noPictures.matchAll(URL_RE)) add(match[0]);
  const names: Record<string, string> = {};
  const name = (url: string, raw: string | undefined) => {
    const text = raw?.replace(/[*_`]+/g, "").trim();
    if (text && !EMPTY_RESULT_RE.test(text) && !/^https?:/i.test(text))
      names[cleanUrl(url)] ??= text;
  };
  for (const match of noPictures.matchAll(MD_LINK_RE)) name(match[2]!, match[1]);
  for (const match of noPictures.matchAll(LINK_LINE_RE)) name(match[2]!, match[1]);
  return {
    images: [...images],
    videos: [...videos],
    links: [...links],
    files: [...files],
    names,
  };
}

/** Codes and transport errors, in words a person can use. The raw text stays in Details. */
const FAILURE_WORDS: readonly (readonly [RegExp, string])[] = [
  [
    /exited with (?:code|status)|\bSIG(?:KILL|TERM)\b|out of memory/i,
    "The program doing the work closed before the end.",
  ],
  [/step[_ ]budget|лимит шагов/i, "It ran out of steps before it got to the end."],
  [
    /heartbeat|exceeded \d+-minute|harness dispatch|COMPUTER_OFFLINE|HARNESS_TARGET|\/boxes\/\d+\/run|uno-connect exec/i,
    "The computer it was working on stopped answering.",
  ],
  [
    /(?:issue with|find|access to) the (?:selected )?model|model .*(?:may not exist|not found)/i,
    "The AI model picked for it isn't available.",
  ],
  [/rate.?limit|usage limit|quota|\b429\b|overloaded/i, "The AI plan it works on hit its limit."],
  [
    /signed in somewhere other|not (?:logged|signed) in|unauthori[sz]ed|\b401\b/i,
    "The AI plan it works on isn't signed in there.",
  ],
];
/** `NATIVE_X_TIMEOUT`, `HTTP 502`, `TypeError: …`: made for a log, not for a person. */
const TECHNICAL_RE =
  /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b|\bHTTP \d{3}\b|\b[A-Z]\w*(?:Error|Exception)\b|^\s*at \S+ \(/m;

/** Why a task failed, in plain words; null when nobody said. */
export function failureReason(task: BotTask): string | null {
  const raw = [task.error, task.result, task.summary].map((text) => text ?? "");
  for (const text of raw) {
    const known = FAILURE_WORDS.find(([pattern]) => pattern.test(text));
    if (known) return known[1];
  }
  for (const text of raw) {
    const words = meaningfulText(text);
    if (words && !TECHNICAL_RE.test(words)) return words;
  }
  return null;
}

const TITLE_CHARS = 60;
const EMPTY_TITLE_RE = /^(?:(?:new|untitled)\s+)?task$|^(?:новая\s+)?задача$/i;

/** At most one short line: a long request is cut at its first thought, else at a word. */
export function shortTitle(raw: string): string {
  const text = raw.replace(/\s+/g, " ").trim();
  if (text.length <= TITLE_CHARS) return text;
  const thought = /^.{12,60}?(?=[.!?…;,](?:\s|$)|:\s|\s[-–—]\s)/u.exec(text)?.[0];
  const cut =
    thought ??
    `${text
      .slice(0, TITLE_CHARS)
      .replace(/\s+\S*$/, "")
      .replace(/[\s,;:-]+$/, "")}…`;
  return cut.charAt(0).toUpperCase() + cut.slice(1);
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

/** What the task is about, in a few words. The person's own words are in its Details. */
export function taskTitle(task: BotTask): string {
  const own = task.title?.trim() ?? "";
  return shortTitle(own && !EMPTY_TITLE_RE.test(own) ? own : task.wish || own) || "Task";
}

/** `Step 1/8: analyzing next action`, `Dispatched claude (…) on …`, `Read src/app.ts`: for the log. */
const KITCHEN_STEP_RE =
  /^step \d+\/\d+: analyzing|^(?:dispatched|resuming) \w+ \(|^(?:read|edit|multiedit|write|grep|glob|webfetch)\s+\S*[/.*]\S*/i;

/** What it is doing right now, when that says something to a person. */
function workingStep(task: BotTask): string | null {
  const step = meaningfulText(task.live_snapshot?.current_action);
  if (!step || KITCHEN_STEP_RE.test(step)) return null;
  return step.replace(/^applying steering:.*$/is, "Working your last note in.");
}

export function taskOutcome(task: BotTask): TaskOutcome {
  const proof = taskProof(task);
  const outcome = (state: TaskOutcomeState, text: string | null): TaskOutcome => ({
    state,
    text,
    ...proof,
  });
  const need = needOf(task);
  if (need) {
    return outcome("waiting", task.needs_you ? need.text : meaningfulText(task.waiting_question));
  }
  const headline = headlineOf(task);
  switch (task.status) {
    case "waiting_user":
      // Closed while it asked.
      return outcome("waiting", meaningfulText(task.waiting_question));
    case "queued":
    case "running":
      return outcome("working", pauseOf(task)?.text ?? workingStep(task));
    case "failed":
      return outcome("failed", headline ?? failureReason(task));
    case "done": {
      const own = new Set([task.title, task.wish ?? ""].map(normalized));
      const text = [task.result, task.summary]
        .map((raw) => meaningfulText(withoutBareLinks(raw ?? "")))
        // Repeating the request back is not a result.
        .find((candidate) => candidate !== null && !own.has(normalized(candidate)));
      const stoppedEarly = /reached step budget/i.test(`${task.result ?? ""} ${task.summary}`);
      if (stoppedEarly) return outcome("failed", text ?? null);
      // Only looking answers a question: a file or an address in the words is a source, not something made.
      const made =
        Boolean(handedOver(task)?.length) ||
        (task.mode === "micro" || task.only_looked
          ? hasProof({ ...proof, links: [] })
          : hasProof(proof) || FILE_NAME_RE.test(text ?? ""));
      const words = text ?? headline;
      if (made) return outcome("ready", words);
      return outcome(words || hasProof(proof) ? "answered" : "no_proof", words);
    }
    default:
      // A state a newer bot service has: it isn't over, and what it says of itself stands.
      return isKnownStatus(task.status) || task.closed_at
        ? outcome("stopped", null)
        : outcome("working", headline ?? workingStep(task));
  }
}

/** Something to open or look at, besides the words. */
export function hasProof(proof: Omit<TaskProof, "names">): boolean {
  return [proof.images, proof.videos, proof.links, proof.files].some((list) => list.length > 0);
}

/** The words without lines that are only an address: the link is right below as proof. */
function withoutBareLinks(text: string): string {
  return text
    .replace(SOURCES_HEAD_RE, "")
    .replace(LINK_LINE_RE, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const LEAD_CHARS = 200;

/** The first sentence of a result ("what was done") and the rest of it. */
export function resultLead(text: string): { readonly lead: string; readonly rest: string } {
  const paragraph = text.split(/\n/, 1)[0]!.trim();
  // A list, a table or code has no first sentence to take out.
  if (/^(?:[-*+>|#]|\d+[.)]\s|```)/.test(paragraph)) return { lead: "", rest: text };
  const sentence = /^[\s\S]*?[.!?…](?=\s+[\p{Lu}\p{N}«"*[`])/u.exec(paragraph)?.[0] ?? paragraph;
  if (sentence.length > LEAD_CHARS) return { lead: "", rest: text };
  return { lead: sentence, rest: text.slice(sentence.length).trim() };
}

/** `5 lines` of a longer text, cut where a paragraph ends if it can. */
export function textStart(text: string, chars: number): string | null {
  if (text.length <= chars) return null;
  const start = text.slice(0, chars);
  const paragraph = start.lastIndexOf("\n\n");
  if (paragraph > chars / 3) return start.slice(0, paragraph);
  return `${start.replace(/\s+\S*$/, "")}…`;
}

/** "Accept" is offered only when there is a result to look at. */
export function canAccept(group: TaskAppGroup): boolean {
  return group.outcome.state === "ready" && !group.task.closed_at;
}

function burstTitle(task: BotTask): string {
  return shortTitle(task.burst_title ?? "") || taskTitle(task);
}

const FINISHED: ReadonlySet<TaskOutcomeState> = new Set(["ready", "answered", "no_proof"]);

function burstOutcome(parts: readonly BotTask[]): TaskOutcome {
  const outcomes = parts.map(taskOutcome);
  const has = (state: TaskOutcomeState) => outcomes.some((outcome) => outcome.state === state);
  const finished = outcomes.filter(({ state }) => FINISHED.has(state)).length;
  const failed = outcomes.filter(({ state }) => state === "failed").length;
  const state: TaskOutcomeState = has("waiting")
    ? "waiting"
    : has("working")
      ? "working"
      : has("ready")
        ? "ready"
        : failed > 0
          ? "failed"
          : has("answered")
            ? "answered"
            : has("no_proof")
              ? "no_proof"
              : "stopped";
  return {
    state,
    text: `${finished} of ${parts.length} parts done${failed > 0 ? `, ${failed} didn't finish` : ""}`,
    images: [...new Set(outcomes.flatMap((outcome) => outcome.images))],
    videos: [...new Set(outcomes.flatMap((outcome) => outcome.videos))],
    links: [...new Set(outcomes.flatMap((outcome) => outcome.links))],
    files: [...new Set(outcomes.flatMap((outcome) => outcome.files))],
    names: Object.assign({}, ...outcomes.map((outcome) => outcome.names)),
  };
}

/** The same words sent twice in a row: one request, whatever came out of each. */
const TWICE_MS = 3_600_000;

/** What makes two tasks one request: the person's words, or what the bot called it. */
function requestKeys(task: BotTask): readonly string[] {
  if (task.schedule_id) return [`schedule:${task.schedule_id}`];
  const words = [task.wish, task.title].map((text) => normalized(text ?? ""));
  return [...new Set(words)].filter((text) => text !== "" && !EMPTY_TITLE_RE.test(text));
}

/** One message can start several jobs: they come this close together, each with its own name. */
const ONE_MESSAGE_MS = 120_000;

/** The same thing asked again, not another job from the same message or a second "yes, do it". */
function asksTheSame(newer: BotTask, older: BotTask, words: string): boolean {
  if (older.schedule_id || normalized(newer.title) === normalized(older.title)) return true;
  const apart = parseMs(newer.created_at) - parseMs(older.created_at);
  return apart > ONE_MESSAGE_MS && words.split(" ").length >= 3;
}

/** One row of the list, whichever of its tasks is asked about. */
export function groupKey(group: TaskAppGroup): string {
  return group.parts.length > 0 ? `burst:${group.task.burst_id}` : group.task.id;
}

const OPEN_STATUSES: ReadonlySet<BotTask["status"]> = new Set([
  "waiting_user",
  "running",
  "queued",
]);

/** Work of the bot's own: a task started by another one, or one that reports only what is new. */
function isHidden(task: BotTask): boolean {
  return Boolean(task.parent_task_id?.trim() || task.silent);
}

/** The task the person knows this one by, however deep it was started. */
function rootOf(task: BotTask, byId: ReadonlyMap<string, BotTask>): BotTask {
  const passed = new Set([task.id]);
  let root = task;
  for (;;) {
    const above = byId.get(root.parent_task_id?.trim() ?? "");
    if (!above || passed.has(above.id)) return root;
    passed.add(above.id);
    root = above;
  }
}

/**
 * Hidden work can stand on the person too. The row they know it by asks for it; without one
 * at work it has a row of its own. Unasked, it would stand for ever and nobody would know.
 */
function withHelpers(
  groups: readonly TaskAppGroup[],
  bot: BotProfile,
  tasks: readonly BotTask[],
): readonly TaskAppGroup[] {
  // Only what the service itself says is needed: an older one asks for its helpers in the chat.
  const asking = tasks.filter((task) => isHidden(task) && task.needs_you && needOf(task));
  if (asking.length === 0) return groups;
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const helpers = new Map<TaskAppGroup, BotTask[]>();
  const alone: TaskAppGroup[] = [];
  for (const task of asking) {
    const root = findTaskGroup(groups, bot.id, rootOf(task, byId).id);
    const atWork = root?.outcome.state === "working" || root?.outcome.state === "waiting";
    if (root && atWork) helpers.set(root, [...(helpers.get(root) ?? []), task]);
    else alone.push(singleGroup(bot, task));
  }
  return [
    ...groups.map((group) => {
      const own = helpers.get(group);
      return own ? { ...group, helpers: own } : group;
    }),
    ...alone,
  ];
}

/** One group per wish: repeated attempts and parallel parts fold into one row. */
export function groupTasks(
  bots: readonly BotProfile[],
  tasksByBot: Readonly<Record<string, readonly BotTask[]>> | undefined,
): readonly TaskAppGroup[] {
  const all: TaskAppGroup[] = [];
  for (const bot of bots) {
    const groups: TaskAppGroup[] = [];
    const tasks = (tasksByBot?.[bot.id] ?? [])
      .filter((task) => !isHidden(task))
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

    // Newest first, so the first task seen for a request is the one that counts.
    const headById = new Map<string, BotTask>();
    const byRequest = new Map<string, { readonly head: BotTask; readonly task: BotTask }>();
    const attempts = new Map<string, BotTask[]>();
    for (const task of singles) {
      const keys = requestKeys(task);
      const same = keys
        .filter((key) => byRequest.has(key) && asksTheSame(byRequest.get(key)!.task, task, key))
        .map((key) => byRequest.get(key)!.head)[0];
      const empty =
        task.status === "failed" ||
        task.status === "cancelled" ||
        (task.status === "done" && taskOutcome(task).state === "no_proof");
      const twice =
        same !== undefined &&
        !task.closed_at &&
        parseMs(same.created_at) - parseMs(task.created_at) < TWICE_MS;
      // Yesterday's run that still asks or works is current: folded away, nobody would answer it.
      const open = OPEN_STATUSES.has(task.status) && !task.closed_at;
      // Started again under a new id, it is that one, whatever is still said about this.
      const head =
        headById.get(task.id) ??
        (!open && (empty || twice || task.schedule_id) ? same : undefined) ??
        task;
      if (head === task) attempts.set(task.id, []);
      else attempts.get(head.id)!.push(task);
      for (const key of keys) if (!byRequest.has(key)) byRequest.set(key, { head, task });
      if (task.retry_of) headById.set(task.retry_of, head);
    }
    for (const head of singles) {
      const folded = attempts.get(head.id);
      if (!folded) continue;
      // Sent twice and only one came back with something: that one is the answer.
      const answered =
        head.status === "failed" && !head.retry_of
          ? folded.find(
              (other) =>
                !other.closed_at && ["ready", "answered"].includes(taskOutcome(other).state),
            )
          : undefined;
      const task = answered ?? head;
      groups.push({
        task,
        bot,
        attempts: answered ? [head, ...folded.filter((other) => other !== answered)] : folded,
        parts: [],
        title: taskTitle(task),
        outcome: taskOutcome(task),
        updatedMs: parseMs(task.updated_at),
      });
    }
    all.push(...withHelpers(groups, bot, tasksByBot?.[bot.id] ?? []));
  }
  return all;
}

const NOW_ORDER: Readonly<Record<TaskOutcomeState, number>> = {
  waiting: 0,
  ready: 1,
  failed: 2,
  working: 3,
  answered: 4,
  no_proof: 5,
  stopped: 6,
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
    } else if (isClosed(group) || (state !== "ready" && state !== "failed")) {
      // Only something to look at, or a failure, waits for the person: words were read in the chat.
      done.push(group);
    } else if (options.parked?.has(group.task.id) || options.now - group.updatedMs > FRESH_MS) {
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

/** A run that is another go at the same task. */
export interface AnotherGo {
  /** The go before it fell; otherwise the person asked for a correction. */
  readonly fell: boolean;
  /** What stopped the go before it, in plain words. */
  readonly reason: string | null;
}

/** This run is another go at a task that didn't work out, whoever started it. */
export function tryingAgain(group: TaskAppGroup): AnotherGo | null {
  const { task, outcome, attempts } = group;
  if (outcome.state !== "working") return null;
  if (task.second_try) {
    const { error } = task.second_try;
    return { fell: true, reason: failureReason({ ...task, error, result: "", summary: "" }) };
  }
  const before = attempts.find(({ id }) => id === task.retry_of);
  if (!before) return null;
  // The bot service calls a fallen task running until the bot has set it right.
  const fell = before.status !== "done" || taskOutcome(before).state === "failed";
  const error = before.error ?? before.second_try?.error;
  return { fell, reason: fell ? failureReason({ ...before, ...(error ? { error } : {}) }) : null };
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
  return decoded(url.split(/[?#]/, 1)[0]!).split("/").at(-1) || "File";
}

/** Why it stands until its time. A job in parts stands only when none of them goes on. */
export function groupPause(group: TaskAppGroup): Pause | null {
  if (group.outcome.state !== "working") return null;
  const tasks = group.parts.length > 0 ? group.parts : [group.task];
  const pauses = tasks
    .filter((task) => taskOutcome(task).state === "working")
    .map((task) => pauseOf(task));
  return pauses.includes(null) ? null : (pauses[0] ?? null);
}

/** The state of a row or a page, in a few words. */
export function groupLabel(group: TaskAppGroup, closed: boolean): string {
  const { task, outcome } = group;
  const pause = groupPause(group);
  if (pause) return pause.label;
  const again = tryingAgain(group);
  if (again) return again.fell ? "Trying again" : "Fixing it";
  const need = outcome.state === "waiting" ? needOf(task) : null;
  return need ? needLabel(need) : outcomeLabel(outcome, closed);
}

export function outcomeLabel(outcome: TaskOutcome, closed: boolean): string {
  switch (outcome.state) {
    case "waiting":
      return "Needs your answer";
    case "working":
      return "Working on it";
    case "ready":
      return closed ? "Done" : "Ready to look at";
    case "answered":
      return "Done";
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
  if (["working", "ready", "answered"].includes(outcome.state)) return "ok";
  return "off";
}

/** Every task of a row that stands on the person: a parallel job can have several. */
export function askingTasks(group: TaskAppGroup): readonly BotTask[] {
  const own = group.parts.length > 0 ? group.parts : [group.task];
  const asking = own.filter((task) => needOf(task) !== null);
  // However many of its helpers stand on one thing, for the person it is this one task.
  const known = new Set(asking.map((task) => needOf(task)?.id));
  for (const helper of group.helpers ?? []) {
    const id = needOf(helper)?.id;
    if (id === undefined || known.has(id)) continue;
    known.add(id);
    asking.push(helper);
  }
  return asking;
}

/** The task as the person knows it: a helper's need is one of the task it works for. */
export function knownAs(group: TaskAppGroup, asking: BotTask): Pick<BotTask, "id" | "title"> {
  return group.helpers?.includes(asking)
    ? { id: group.task.id, title: group.title }
    : { id: asking.id, title: taskTitle(asking) };
}

/** How many different things the person has to do: one press may set many tasks free. */
export function needCount(groups: readonly TaskAppGroup[]): number {
  return new Set(
    groups.flatMap((group) =>
      askingTasks(group).map((task) => `${group.bot.id} ${needOf(task)!.id}`),
    ),
  ).size;
}

/**
 * The quiet line in the bot's header: what goes on, and what waits for the person. A result to
 * look at is said only when nothing else is asked of them. Null when there is nothing in Now.
 */
export function taskPillLabel(now: readonly TaskAppGroup[]): string | null {
  const count = (states: readonly TaskOutcomeState[]) =>
    now.filter((group) => states.includes(group.outcome.state)).length;
  const paused = now.filter((group) => groupPause(group) !== null).length;
  const working = count(["working"]) - paused;
  const needs = needCount(now);
  const toLookAt = count(["ready", "failed"]);
  const parts = [
    // What stands until its time is no work going on; it is said when nothing else goes on.
    working > 0 ? `${working} working` : paused > 0 ? `${paused} paused` : null,
    needs > 0
      ? `${needs} ${needs === 1 ? "needs" : "need"} you`
      : toLookAt > 0
        ? `${toLookAt} to look at`
        : null,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : null;
}

export interface FocusHeaderPillState {
  readonly working: number;
  readonly paused: number;
  readonly needsYou: number;
  readonly ready: number;
  readonly label: string | null;
  readonly tone: "attention" | "ok" | "off";
}

/**
 * Quiet all-bots status pill in the Focus header (`N working · M needs you · K ready`).
 * Surfaces all three calm counts together without hiding ready deliverables when a
 * question is waiting, and disappears cleanly when everything is quiet.
 */
export function focusHeaderPillState(
  now: readonly TaskAppGroup[],
  options?: { readonly extraReadyCount?: number },
): FocusHeaderPillState {
  const paused = now.filter((group) => groupPause(group) !== null).length;
  const working = now.filter((group) => group.outcome.state === "working").length - paused;
  const needsYou = needCount(now);
  const readyTasks = now.filter(
    (group) => group.outcome.state === "ready" || group.outcome.state === "failed",
  ).length;
  const ready = Math.max(readyTasks, options?.extraReadyCount ?? 0);
  const parts = [
    working > 0 ? `${working} working` : paused > 0 ? `${paused} paused` : null,
    needsYou > 0 ? `${needsYou} ${needsYou === 1 ? "needs" : "need"} you` : null,
    ready > 0 ? `${ready} ready` : null,
  ].filter(Boolean);
  return {
    working,
    paused,
    needsYou,
    ready,
    label: parts.length > 0 ? parts.join(" · ") : null,
    tone: needsYou > 0 ? "attention" : working > 0 || ready > 0 ? "ok" : "off",
  };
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
