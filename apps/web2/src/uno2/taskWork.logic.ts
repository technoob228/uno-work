/**
 * Reads what a task says about its own work: what it needs from the person, why
 * it stands, who worked on it and where, what it handed over. The bot service
 * fills these fields one by one, an older one sends none of them, and the words
 * and addresses in them come from models and from other people's sites. So every
 * reader here takes anything: what it can't read is left out, a kind it has never
 * heard of keeps its words and gets no button.
 *
 * @module uno2/taskWork.logic
 */
import { allowsAction } from "./actionShown";
import type { BotChoiceOption, BotTask, BotTaskStatus, TaskReportRef, TaskRun } from "./types";

// ── Words and addresses ─────────────────────────────────────────────────────

/** Line breaks, control marks and the ones that turn the reading order around. */
const NOT_IN_A_LINE = /[\p{Cc}\u200E\u200F\u202A-\u202E\u2066-\u2069]+/gu;

/** One line of somebody's words; "" when there are none. */
export function oneLine(value: unknown, max = 200): string {
  if (typeof value !== "string") return "";
  const text = value.replace(NOT_IN_A_LINE, " ").replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/** Somebody's words with their paragraphs. */
function paragraphs(value: unknown, max = 2_000): string {
  if (typeof value !== "string") return "";
  const text = value
    .split(/\r?\n/)
    .map((line) => line.replace(NOT_IN_A_LINE, " ").trimEnd())
    .join("\n")
    .trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/** An id that goes back to the bot service: exactly as it came, or not at all. */
function idOf(value: unknown): string {
  return typeof value === "string" && value.length <= 300 && /^\S+$/.test(value) ? value : "";
}

type Fields = Readonly<Record<string, unknown>>;

const fieldsOf = (value: unknown): Fields | null =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Fields) : null;

const listOf = (value: unknown): readonly Fields[] =>
  Array.isArray(value) ? value.map(fieldsOf).filter((item): item is Fields => item !== null) : [];

/** Rows are told apart by their ids: one sent twice would lose a row. */
function withOwnIds<T extends { readonly id: string }>(items: readonly T[]): readonly T[] {
  const taken = new Set<string>();
  return items.map((item, index) => {
    const id = taken.has(item.id) ? `${item.id}#${index}` : item.id;
    taken.add(id);
    return id === item.id ? item : { ...item, id };
  });
}

const amount = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;

const time = (value: unknown): number | null => {
  const ms = typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isFinite(ms) ? ms : null;
};

export type OpenableAddress =
  | { readonly type: "page"; readonly url: string }
  /** Kept by the bot service itself, read with its access. */
  | { readonly type: "file"; readonly url: string; readonly fileName: string };

const NOWHERE = "https://bot.invalid";
/** The bot service's files, asked through Uno's own proxy as well. */
const STORED = /^(?:\/_bots)?(\/v1\/artifacts\/.+)$/;

/**
 * The only addresses that open: `https:` and the files the bot service keeps
 * (`/v1/artifacts/…`). Everything else (`javascript:`, `http:`, `data:`,
 * `//host`, a way out of that folder, a name and password before the host)
 * stays words.
 */
export function openableAddress(raw: unknown): OpenableAddress | null {
  if (typeof raw !== "string") return null;
  const address = raw.trim();
  if (!address || address.length > 2_000 || /[\p{Cc}\s\\]/u.test(address)) return null;
  const relative = address.startsWith("/");
  if (!relative && !/^https:\/\//i.test(address)) return null;
  let parsed: URL;
  try {
    parsed = relative ? new URL(address, NOWHERE) : new URL(address);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" || !parsed.hostname) return null;
  if (parsed.username || parsed.password) return null;
  // `//host` is relative to nothing: it is another site without its protocol.
  if (relative && parsed.origin !== NOWHERE) return null;
  const stored = STORED.exec(parsed.pathname)?.[1];
  if (stored) {
    // `..%2f`: a way out the address parser leaves in place.
    if (/(?:^|\/)\.\.?(?:\/|$)/.test(decoded(stored))) return null;
    return { type: "file", url: `${stored}${parsed.search}`, fileName: fileNameOf(stored) };
  }
  return relative ? null : { type: "page", url: parsed.toString() };
}

function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** `/v1/artifacts/nova/files/price-list.csv` → `price-list.csv`. */
export function fileNameOf(url: string): string {
  return oneLine(decoded(url.split(/[?#]/, 1)[0]!).split("/").at(-1), 120) || "File";
}

const PULL_REQUEST = /^\/[^/]+\/[^/]+\/(?:pull|-\/merge_requests|pull-requests)\/(\d+)/;

/** `12` for a pull request by its address, whatever the bot service called it; else null. */
export function pullRequestNumber(url: string): string | null {
  try {
    const { pathname, protocol } = new URL(url);
    return protocol === "https:" ? (PULL_REQUEST.exec(pathname)?.[1] ?? null) : null;
  } catch {
    return null;
  }
}

export function isPullRequest(url: string): boolean {
  return pullRequestNumber(url) !== null;
}

const NEW_FIELDS = [
  "headline",
  "workstream",
  "needs_you",
  "waiting",
  "runs",
  "runs_total",
  "deliverables",
  "report",
] as const satisfies readonly (keyof BotTask)[];

/**
 * The bot service knows "about this task" beside a message (`active_panel` with
 * the source `task`). An older one drops it without a word; what gives it away
 * is that none of its tasks has any of the new fields.
 */
export function knowsTaskOnScreen(tasks: readonly BotTask[]): boolean {
  return tasks.some((task) => NEW_FIELDS.some((field) => task[field] !== undefined));
}

// ── The outcome in one line ─────────────────────────────────────────────────

export function headlineOf(task: BotTask): string | null {
  return oneLine(task.headline, 200) || null;
}

/** The direction of work it belongs to, by name. */
export function directionOf(task: BotTask): string | null {
  return oneLine(fieldsOf(task.workstream)?.["title"], 120) || null;
}

const OPEN: ReadonlySet<BotTaskStatus> = new Set(["queued", "running", "waiting_user"]);
const OVER: ReadonlySet<BotTaskStatus> = new Set(["done", "failed", "cancelled"]);

/** Not over, a state this version doesn't know included. */
export function isOpenTask(task: Pick<BotTask, "status" | "closed_at">): boolean {
  return !task.closed_at && !OVER.has(task.status);
}

export function isKnownStatus(status: string): boolean {
  return OPEN.has(status as BotTaskStatus) || OVER.has(status as BotTaskStatus);
}

// ── What it needs from the person ───────────────────────────────────────────

export type NeedStep =
  /** One press here lets every task with this need go on. */
  | {
      readonly type: "press";
      readonly cardId: string;
      readonly label: string;
      readonly value: string;
      readonly decline: { readonly label: string; readonly value: string } | null;
    }
  /** Its card in the chat does it. */
  | { readonly type: "show"; readonly cardId: string; readonly label: string }
  | {
      readonly type: "answer";
      readonly questionId: string | undefined;
      readonly options: readonly BotChoiceOption[];
    }
  /** Only the words: nothing here can do it. */
  | { readonly type: "none" };

export interface Need {
  /** The same for all tasks one press sets free. */
  readonly id: string;
  readonly kind: "access" | "sign_in" | "answer" | "computer" | "other";
  readonly text: string;
  /** Shown whole: a press allows exactly this. */
  readonly detail: string | null;
  /** A service does it on Allow: the task's question to the letter, and the words over it. */
  readonly allows?: { readonly question: string; readonly about: string | null };
  readonly sinceMs: number;
  readonly step: NeedStep;
}

const NEED_KINDS: ReadonlySet<string> = new Set(["access", "sign_in", "answer", "computer"]);

function optionsOf(value: unknown): readonly BotChoiceOption[] {
  return listOf(value).flatMap((option) => {
    const label = oneLine(option["label"], 160);
    if (!label) return [];
    const description = oneLine(option["description"], 300);
    return [
      {
        label,
        ...(typeof option["value"] === "string" ? { value: option["value"] } : {}),
        ...(description ? { description } : {}),
        ...(option["recommended"] === true ? { recommended: true } : {}),
      },
    ];
  });
}

function stepOf(raw: unknown, task: BotTask): NeedStep {
  const action = fieldsOf(raw);
  if (!action) return { type: "none" };
  const cardId = idOf(action["card_id"]);
  const label = oneLine(action["label"], 60);
  switch (action["type"]) {
    case "press_card": {
      const value = action["value"];
      if (!cardId || !label || typeof value !== "string" || !value) return { type: "none" };
      const decline = fieldsOf(action["decline"]);
      const no = oneLine(decline?.["label"], 60);
      const noValue = decline?.["value"];
      return {
        type: "press",
        cardId,
        label,
        value,
        decline:
          no && typeof noValue === "string" && noValue ? { label: no, value: noValue } : null,
      };
    }
    case "show_card":
      return cardId ? { type: "show", cardId, label: label || "Show in chat" } : { type: "none" };
    case "answer":
      return {
        type: "answer",
        questionId: idOf(action["question_id"]) || task.question_id,
        options: optionsOf(action["options"]),
      };
    default:
      return { type: "none" };
  }
}

/**
 * What a service will do on Allow, from the task's own question: the detail beside
 * it may come reworded, and a letter is never cut. Words before the question are
 * known by the lines the detail has more. Null: another kind of question.
 */
function allowedBy(
  task: BotTask,
  text: string,
  rawDetail: unknown,
  step: NeedStep,
): Pick<Need, "detail" | "allows"> | null {
  const question = task.waiting_question;
  if (step.type !== "answer" || !allowsAction(step.options)) return null;
  if (typeof question !== "string" || task.status !== "waiting_user") return null;
  const [ask = "", ...rest] = question.trim().split("\n");
  const body = rest.join("\n").trim();
  if (!body || oneLine(ask) !== text) return null;
  const lines = typeof rawDetail === "string" ? rawDetail.trim().split("\n") : [];
  const before = paragraphs(
    lines.slice(0, Math.max(0, lines.length - body.split("\n").length)).join("\n"),
  );
  const about = before && before !== text ? before : null;
  const whole = paragraphs(body, Number.POSITIVE_INFINITY);
  return {
    detail: about ? `${about}\n\n${whole}` : whole,
    allows: { question, about },
  };
}

/** What this task can't go on without, or null while it goes on by itself. */
export function needOf(task: BotTask): Need | null {
  if (!isOpenTask(task)) return null;
  const raw = fieldsOf(task.needs_you);
  const text = oneLine(raw?.["text"], 200);
  if (raw && text) {
    const kind = String(raw["kind"]);
    const detail = paragraphs(raw["detail"]);
    const step = stepOf(raw["action"], task);
    return {
      id: idOf(raw["id"]) || `task:${task.id}`,
      kind: NEED_KINDS.has(kind) ? (kind as Need["kind"]) : "other",
      text,
      detail: detail && detail !== text ? detail : null,
      ...allowedBy(task, text, raw["detail"], step),
      sinceMs: time(raw["since"]) ?? time(task.updated_at) ?? 0,
      step,
    };
  }
  if (task.status !== "waiting_user") return null;
  // An older bot service: only its question.
  const question = paragraphs(task.waiting_question);
  const line = oneLine(question, 200);
  return {
    id: `task:${task.id}`,
    kind: "answer",
    text: line || "The bot can't go on without you.",
    detail: question && question !== line ? question : null,
    sinceMs: time(task.updated_at) ?? 0,
    step: {
      type: "answer",
      questionId: task.question_id,
      options: optionsOf(task.waiting_options),
    },
  };
}

/** Where it stands while the need is there, in two or three words. */
export function needLabel(need: Pick<Need, "kind">): string {
  switch (need.kind) {
    case "access":
      return "Needs your OK";
    case "sign_in":
      return "Needs a sign-in";
    case "computer":
      return "Needs your computer";
    case "answer":
      return "Needs your answer";
    default:
      return "Needs you";
  }
}

// ── Why it stands without needing anybody ───────────────────────────────────

export interface Pause {
  /** `limit`, `subscription`, `computer`, `queue`, or something newer. */
  readonly reason: string;
  readonly label: string;
  readonly text: string;
}

const PAUSE_LABEL: Readonly<Record<string, string>> = {
  computer: "Waits for the computer",
  limit: "Waits for the limit",
  subscription: "Waits for the plan",
  queue: "In line",
};

/** It goes on by itself later. A need of the person's always comes first. */
export function pauseOf(task: BotTask): Pause | null {
  if (!isOpenTask(task) || task.status === "waiting_user" || needOf(task)) return null;
  const raw = fieldsOf(task.waiting);
  const text = oneLine(raw?.["text"], 200);
  if (!raw || !text) return null;
  const reason = String(raw["reason"]);
  const label = Object.hasOwn(PAUSE_LABEL, reason) ? PAUSE_LABEL[reason]! : "Paused";
  return { reason, label, text };
}

// ── Who worked on it, and where ─────────────────────────────────────────────

/** `anthropic/claude-opus-5.5` → `Opus 5.5`; null for a name nobody here knows. */
export function friendlyModelLabel(model?: string): string | null {
  const raw = model?.trim() ?? "";
  if (!raw) return null;
  const m = raw.toLowerCase();
  for (const [word, name] of [
    ["opus", "Opus"],
    ["fable", "Fable"],
    ["sonnet", "Sonnet"],
    ["haiku", "Haiku"],
    ["neon", "Neon"],
  ] as const) {
    const version = new RegExp(`${word}[-_ ]?(\\d{1,2})[.-](\\d{1,2})(?!\\d)`).exec(m);
    if (version) return `${name} ${version[1]}.${version[2]}`;
    if (m.includes(word)) return name;
  }
  if (m.includes("carbon")) return "Carbon";
  if (m.includes("hydrogen")) return "Hydrogen";
  if (m.includes("orchestrator")) return "Orchestrator";
  if (m.includes("claude")) return "Claude";
  if (m.includes("gemini")) return "Gemini";
  const gpt = m.match(/gpt[-_ ]?(\d+(?:\.\d+)?(?:[-_ ][a-z]+)?)/);
  if (gpt) {
    const tail = (gpt[1] ?? "")
      .replace(/[-_]/g, " ")
      .replace(/\b([a-z])/g, (ch) => ch.toUpperCase());
    return `GPT-${tail}`;
  }
  if (m.startsWith("openai/")) return "OpenAI";
  if (m.includes("grok")) return "Grok";
  return null;
}

/** The model's name for people; an unknown one is said as it came. */
export function modelName(model: unknown): string | null {
  const id = oneLine(model, 80);
  return id ? (friendlyModelLabel(id) ?? id.split("/").at(-1)!) : null;
}

/** Whose model it is: the picture next to the work. */
export type ModelMaker = "claude" | "openai" | "gemini" | "grok" | "uno";

export function modelMaker(model: unknown): ModelMaker | null {
  const id = oneLine(model, 80).toLowerCase();
  if (!id) return null;
  if (/claude|opus|fable|sonnet|haiku|anthropic/.test(id)) return "claude";
  if (/gpt|codex|openai|^o\d/.test(id)) return "openai";
  if (/gemini|neon|carbon|hydrogen|google/.test(id)) return "gemini";
  if (/grok|xai/.test(id)) return "grok";
  if (/\buno\b|mimo/.test(id)) return "uno";
  return null;
}

export interface RunLine {
  readonly id: string;
  readonly state: "running" | "waiting" | "done" | "failed" | "stopped" | "unknown";
  /** The part of the work, when the bot service named it. */
  readonly part: string | null;
  readonly model: string | null;
  readonly maker: ModelMaker | null;
  readonly plan: string | null;
  readonly computer: string | null;
  readonly temporary: boolean;
  /** Why it ended without success. */
  readonly note: string | null;
  /** How long it took; null while it goes on. */
  readonly tookMs: number | null;
  readonly tokensIn: number | null;
  readonly tokensOut: number | null;
  readonly cost: number | null;
}

const RUN_STATE: Readonly<Record<TaskRun["status"], RunLine["state"]>> = {
  running: "running",
  waiting: "waiting",
  done: "done",
  failed: "failed",
  cancelled: "stopped",
};

/** Its goes, oldest first. A list has the last one only; the full form has them all. */
export function runsOf(task: BotTask): readonly RunLine[] {
  const lines = listOf(task.runs).map((run, index): RunLine => {
    const usage = fieldsOf(run["usage"]);
    const computer = fieldsOf(run["computer"]);
    const status = String(run["status"]);
    const from = time(run["started_at"]);
    const to = time(run["ended_at"]);
    return {
      id: idOf(run["id"]) || `run-${index}`,
      state: Object.hasOwn(RUN_STATE, status) ? RUN_STATE[status as TaskRun["status"]] : "unknown",
      part: oneLine(run["part"], 120) || null,
      model: modelName(run["model"]),
      maker: modelMaker(run["model"]),
      plan: oneLine(fieldsOf(run["subscription"])?.["label"], 80) || null,
      computer: oneLine(computer?.["name"], 80) || null,
      temporary: computer?.["kind"] === "temporary",
      note: oneLine(run["note"], 300) || null,
      tookMs: from !== null && to !== null && to >= from ? to - from : null,
      tokensIn: amount(usage?.["tokens_in"]),
      tokensOut: amount(usage?.["tokens_out"]),
      cost: amount(usage?.["cost_usd"]),
    };
  });
  return withOwnIds(lines);
}

/** The go that says who does the work: the one running now, else the last. */
export function mainRun(task: BotTask): RunLine | null {
  const runs = runsOf(task);
  return runs.findLast((run) => run.state === "running") ?? runs.at(-1) ?? null;
}

const once = (names: readonly (string | null)[]) => [
  ...new Set(names.filter((name): name is string => name !== null)),
];

/** More of them than this are a number: nobody reads forty names. */
const COMPUTERS_NAMED = 3;

/** `demo-work, mill` or `40 computers`. */
function computersOf(runs: readonly RunLine[]): string {
  const names = once(runs.map((run) => run.computer));
  return names.length > COMPUTERS_NAMED ? `${names.length} computers` : names.join(", ");
}

/** `Opus 5.6, Neon · demo-work`: who and where, for the folded Details. */
export function workersLine(runs: readonly RunLine[]): string {
  const models = once(runs.map((run) => run.model));
  return [models.join(", "), computersOf(runs)].filter(Boolean).join(" · ");
}

/** Everything one model did on one plan. */
export interface Crew {
  readonly id: string;
  readonly model: string | null;
  readonly maker: ModelMaker | null;
  readonly plan: string | null;
  readonly computers: string;
  readonly goes: number;
  /** How many of them stand how. */
  readonly states: Readonly<Partial<Record<RunLine["state"], number>>>;
  readonly tokens: number;
}

/** Who worked on it when the goes are too many to be read one by one; the busiest first. */
export function crewsOf(runs: readonly RunLine[]): readonly Crew[] {
  const crews = new Map<string, RunLine[]>();
  for (const run of runs) {
    const id = JSON.stringify([run.model, run.plan]);
    const goes = crews.get(id);
    if (goes) goes.push(run);
    else crews.set(id, [run]);
  }
  return [...crews]
    .map(([id, goes]) => ({
      id,
      model: goes[0]!.model,
      maker: goes[0]!.maker,
      plan: goes[0]!.plan,
      computers: computersOf(goes),
      goes: goes.length,
      states: goes.reduce<Partial<Record<RunLine["state"], number>>>(
        (all, { state }) => Object.assign(all, { [state]: (all[state] ?? 0) + 1 }),
        {},
      ),
      tokens: goes.reduce((sum, run) => sum + (run.tokensIn ?? 0) + (run.tokensOut ?? 0), 0),
    }))
    .toSorted((a, b) => b.goes - a.goes);
}

export interface Spend {
  readonly tokensIn: number | null;
  readonly tokensOut: number | null;
  /** Dollars somebody is really charged; null: unknown or nothing beside the plans. */
  readonly cost: number | null;
  /** The price of some of the work isn't known. */
  readonly atLeast: boolean;
  /** Part of the work went on the person's plans. */
  readonly onPlans: boolean;
}

/** What the whole task took. The service's own sum counts; without it, the goes together. */
export function spendOf(task: BotTask, runs: readonly RunLine[] = runsOf(task)): Spend | null {
  const total = fieldsOf(task.usage_summary);
  const sum = (pick: (run: RunLine) => number | null) => {
    const values = runs.flatMap((run) => pick(run) ?? []);
    return values.length > 0 ? values.reduce((all, value) => all + value, 0) : null;
  };
  const whole = amount(total?.["cost_usd"]);
  const spend: Spend = {
    tokensIn: amount(total?.["tokens_in"]) ?? sum((run) => run.tokensIn),
    tokensOut: amount(total?.["tokens_out"]) ?? sum((run) => run.tokensOut),
    cost: whole ?? sum((run) => run.cost),
    atLeast: whole === null && runs.some((run) => run.plan === null && run.cost === null),
    onPlans: runs.some((run) => run.plan !== null),
  };
  return spend.tokensIn === null && spend.tokensOut === null && spend.cost === null ? null : spend;
}

/** What the parts of a job took together. */
export function spendOfAll(tasks: readonly BotTask[]): Spend | null {
  const all = tasks.flatMap((task) => spendOf(task) ?? []);
  if (all.length === 0) return null;
  const sum = (pick: (spend: Spend) => number | null) => {
    const values = all.flatMap((spend) => pick(spend) ?? []);
    return values.length > 0 ? values.reduce((total, value) => total + value, 0) : null;
  };
  return {
    tokensIn: sum((spend) => spend.tokensIn),
    tokensOut: sum((spend) => spend.tokensOut),
    cost: sum((spend) => spend.cost),
    atLeast: all.some((spend) => spend.atLeast),
    onPlans: all.some((spend) => spend.onPlans),
  };
}

/** `182000` → `182K`, `1250000` → `1.3M`. */
export function tokensText(count: number): string {
  if (count < 1_000) return String(Math.round(count));
  if (count < 999_500) {
    const thousands = count / 1_000;
    return `${thousands < 9.95 ? thousands.toFixed(1).replace(/\.0$/, "") : Math.round(thousands)}K`;
  }
  return `${(count / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}

export function costText(cost: number): string {
  return cost < 0.01 ? "less than $0.01" : `$${cost.toFixed(2)}`;
}

/** `251K tokens in, 13K out · $0.42, the rest on your plans`. */
export function spendText(spend: Spend): string {
  const { tokensIn, tokensOut, cost, atLeast, onPlans } = spend;
  const tokens =
    tokensIn !== null && tokensOut !== null
      ? `${tokensText(tokensIn)} tokens in, ${tokensText(tokensOut)} out`
      : tokensIn !== null
        ? `${tokensText(tokensIn)} tokens in`
        : tokensOut !== null
          ? `${tokensText(tokensOut)} tokens out`
          : null;
  const money =
    cost !== null
      ? `${atLeast && cost >= 0.01 ? "at least " : ""}${costText(cost)}${onPlans ? ", the rest on your plans" : ""}`
      : onPlans
        ? "on your plans"
        : null;
  return [tokens, money].filter(Boolean).join(" · ");
}

/** `21 min`, `1 h 5 min`: how long one go took. */
export function tookText(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return "under a minute";
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return rest ? `${Math.floor(minutes / 60)} h ${rest} min` : `${minutes / 60} h`;
}

// ── What it handed over ─────────────────────────────────────────────────────

export type ArtifactKind = "pr" | "report" | "doc" | "file" | "site" | "image" | "video" | "other";

export type ArtifactTarget =
  /** A doc of the bot: opens editable. */
  | { readonly type: "doc"; readonly docId: string }
  | OpenableAddress
  /** The report on the task, wherever it is kept. */
  | { readonly type: "report" };

export interface TaskArtifact {
  readonly id: string;
  readonly kind: ArtifactKind;
  readonly title: string;
  /** Null: there is nothing here that may be opened, the title is all. */
  readonly target: ArtifactTarget | null;
}

const PICTURE = /\.(?:png|jpe?g|gif|webp|avif|svg)$/i;
const VIDEO = /\.(?:mp4|webm|mov|m4v)$/i;

/** What to draw it as: what the service said, set right by what it really is. */
function kindOf(said: unknown, target: ArtifactTarget | null): ArtifactKind {
  if (said === "report") return "report";
  if (target?.type === "page" && isPullRequest(target.url)) return "pr";
  if (target?.type === "file") {
    if (VIDEO.test(target.fileName)) return "video";
    if (said === "image" || PICTURE.test(target.fileName)) return "image";
    return "file";
  }
  if (target?.type === "doc") return "doc";
  if (said === "pr" || said === "site" || said === "image" || said === "file") {
    return target?.type === "page" && said === "file" ? "site" : said;
  }
  return target ? "site" : "other";
}

function targetOf(value: Fields): Exclude<ArtifactTarget, { type: "report" }> | null {
  const docId = idOf(value["doc_id"]);
  return docId ? { type: "doc", docId } : openableAddress(value["url"]);
}

const sameTarget = (a: ArtifactTarget | null, b: ArtifactTarget | null) =>
  a !== null && b !== null && JSON.stringify(a) === JSON.stringify(b);

const reportWords = (report: Fields) =>
  typeof report["text"] === "string" && report["text"].trim() ? report["text"] : null;

/** Whether the task has a report that can be shown. */
export function hasReport(task: BotTask): boolean {
  const report = fieldsOf(task.report);
  if (!report) return false;
  if (targetOf(report) || reportWords(report)) return true;
  // In a list its words are left out: a report with no address has them in the full form.
  return !oneLine(report["url"], 2_000);
}

export type ReportSource =
  | { readonly type: "doc"; readonly docId: string }
  | OpenableAddress
  | { readonly type: "text"; readonly text: string };

/** Where to read the report: its doc, then its address, then its own words. */
export function reportSource(task: BotTask): ReportSource | null {
  const report = fieldsOf(task.report);
  if (!report) return null;
  const text = reportWords(report);
  return targetOf(report) ?? (text ? { type: "text", text } : null);
}

export function reportTitle(task: BotTask): string {
  return oneLine(fieldsOf(task.report)?.["title"], 160) || "Report";
}

/**
 * What the new fields say was handed over, in their order, the report last. The
 * same thing named twice stands once. Null: an older task, which has none of them.
 */
export function handedOver(task: BotTask): readonly TaskArtifact[] | null {
  const report = fieldsOf(task.report);
  if (!Array.isArray(task.deliverables) && !report) return null;
  const reportAt = report ? targetOf(report) : null;
  const list: TaskArtifact[] = [];
  for (const [index, item] of listOf(task.deliverables).entries()) {
    const target = targetOf(item);
    // The report is in its own field as well: one row, the report's.
    const again = target ? sameTarget(target, reportAt) : item["kind"] === "report";
    if (again && hasReport(task)) continue;
    if (target && list.some((other) => sameTarget(other.target, target))) continue;
    const kind = kindOf(item["kind"], target);
    const title =
      oneLine(item["title"], 160) ||
      (target?.type === "file" ? target.fileName : target?.type === "page" ? target.url : "");
    if (!title) continue;
    list.push({ id: idOf(item["id"]) || `item-${index}`, kind, title, target });
  }
  if (hasReport(task)) {
    list.push({
      id: "report",
      kind: "report",
      title: reportTitle(task),
      target: { type: "report" },
    });
  } else if (report && oneLine(report["title"])) {
    list.push({ id: "report", kind: "report", title: reportTitle(task), target: null });
  }
  return withOwnIds(list);
}

// ── A task whole ────────────────────────────────────────────────────────────

/**
 * The task as the list has it, with what only its full form tells: every go at it
 * and the words of its report. The list moves on faster, so whatever both of them
 * say is taken from the list.
 */
export function withWhole(listed: BotTask, whole: BotTask): BotTask {
  const last = listOf(listed.runs).at(-1);
  const before = listOf(whole.runs);
  const known = last !== undefined && before.some((run) => run["id"] === last["id"]);
  const runs = known
    ? before.map((run) => (run["id"] === last["id"] ? last : run))
    : [...before, ...(last ? [last] : [])];
  const report = { ...fieldsOf(whole.report), ...fieldsOf(listed.report) };
  return {
    ...listed,
    ...(runs.length > 0 ? { runs: runs as unknown as readonly TaskRun[] } : {}),
    ...(Object.keys(report).length > 0 ? { report: report as unknown as TaskReportRef } : {}),
    ...(!listed.usage_summary && whole.usage_summary ? { usage_summary: whole.usage_summary } : {}),
  };
}
