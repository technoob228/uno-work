/**
 * Pure domain logic for a bot's right work panel:
 * - Workstream grouping (stable by `workstream.id`, "Other" last)
 * - `needs_you` deduplication & clustering by `needs_you.id`
 * - Calm `waiting` handling (never leaks into Needs you)
 * - Active & latest model labels from `runs[]`
 * - Safe deliverable & report resolution (`https:` or `/v1/...` only)
 * - Resource & usage summaries (never shows fake `$0`)
 *
 * All new fields are optional: tasks from older engines render cleanly using
 * legacy fields.
 *
 * @module uno2/workPanel.logic
 */
import { taskNeed, taskWait } from "./botTaskSignals";
import { friendlyModelLabel } from "../components/uno2/BotTaskTrace";
import { plainHumanTaskLine } from "./humanTasksApi";
import {
  fileLabel,
  linkLabel,
  resultLead,
  type TaskAppGroup,
  taskOutcome,
} from "./taskApp.logic";
import type {
  BotProfile,
  BotTask,
  TaskDeliverable,
  TaskNeedsYou,
  TaskReportRef,
  TaskRun,
  TaskRunUsage,
  TaskWorkstream,
} from "./types";

export const OTHER_WORKSTREAM_ID = "__other__";
export const OTHER_WORKSTREAM: TaskWorkstream = { id: OTHER_WORKSTREAM_ID, title: "Other" };

/**
 * Only `https:` URLs and same-service `/v1/...` paths are safe to open from
 * untrusted task deliverables and reports.
 */
export function isSafeDeliverableUrl(raw: string | undefined | null): raw is string {
  const url = raw?.trim() ?? "";
  if (!url) return false;
  return /^https:\/\/\S+$/i.test(url) || /^\/v1\/\S+$/.test(url);
}

/** GitHub PR / external web pages that usually forbid iframe embedding. */
export function prefersExternalOpen(url: string, kind?: string): boolean {
  if (kind === "pr") return true;
  try {
    const parsed = new URL(url, "https://uno.place");
    const host = parsed.hostname.toLowerCase();
    return host === "github.com" || host === "gitlab.com" || host === "linear.app";
  } catch {
    return false;
  }
}

export function workstreamOf(task: Pick<BotTask, "workstream">): TaskWorkstream {
  const ws = task.workstream;
  if (ws && ws.id.trim()) {
    return { id: ws.id.trim(), title: ws.title.trim() || ws.id.trim() };
  }
  return OTHER_WORKSTREAM;
}

export interface NeedsYouCluster {
  readonly id: string;
  readonly needsYou: TaskNeedsYou;
  readonly bot: BotProfile;
  /** The tasks that stand on it: of a parallel job, the very parts that asked. */
  readonly tasks: readonly BotTask[];
  readonly count: number;
}

/** Synthesize a calm `NeedsYou` for legacy `waiting_user` tasks lacking `needs_you`. */
export function effectiveNeedsYou(task: BotTask): TaskNeedsYou | null {
  if (taskWait(task) || task.closed_at) return null;
  if (task.needs_you && taskNeed(task)) return task.needs_you;
  if (task.status === "waiting_user") {
    const text =
      plainHumanTaskLine(task.waiting_question) ??
      plainHumanTaskLine(task.summary) ??
      "Needs your answer to continue";
    return {
      // The next question of the same task is another need.
      id: ["legacy", task.bot_id, task.id, task.question_id].filter(Boolean).join(":"),
      kind: "answer",
      text,
      since: task.updated_at,
      action: {
        type: "answer",
        ...(task.question_id ? { question_id: task.question_id } : {}),
        ...(task.waiting_options?.length ? { options: task.waiting_options } : {}),
      },
    };
  }
  return null;
}

/** The task of a group that waits for the person: of a parallel job, the part that asked. */
export function askingTaskOf(group: TaskAppGroup): BotTask | null {
  const candidates = group.parts.length > 0 ? group.parts : [group.task];
  return candidates.find((task) => effectiveNeedsYou(task) !== null) ?? null;
}

/** What the group needs from the person, whichever part of it asked. */
export function groupNeed(group: TaskAppGroup): TaskNeedsYou | null {
  const task = askingTaskOf(group);
  return task ? effectiveNeedsYou(task) : null;
}

/**
 * Groups all open tasks needing the person strictly by `needs_you.id`.
 * Eight tasks waiting for the same permission become ONE cluster with count 8.
 * Parts of parallel jobs count one by one, so no question is ever lost and an
 * answer goes to the part that asked. Tasks with `waiting` never enter it.
 */
export function groupNeedsYou(groups: readonly TaskAppGroup[]): readonly NeedsYouCluster[] {
  const byId = new Map<
    string,
    { readonly needsYou: TaskNeedsYou; readonly bot: BotProfile; readonly tasks: BotTask[] }
  >();

  for (const group of groups) {
    for (const task of group.parts.length > 0 ? group.parts : [group.task]) {
      const need = effectiveNeedsYou(task);
      if (!need) continue;
      const key = `${group.bot.id}:${need.id}`;
      const existing = byId.get(key);
      if (existing) existing.tasks.push(task);
      else byId.set(key, { needsYou: need, bot: group.bot, tasks: [task] });
    }
  }

  // Access / sign-in blockers first, then answers; newest first within.
  const rank = (kind: string) =>
    kind === "access" || kind === "sign_in" || kind === "computer" ? 0 : 1;
  return [...byId.values()]
    .map(({ needsYou, bot, tasks }) => ({
      id: needsYou.id,
      needsYou,
      bot,
      tasks,
      count: tasks.length,
    }))
    .toSorted(
      (a, b) =>
        rank(a.needsYou.kind) - rank(b.needsYou.kind) ||
        Date.parse(b.needsYou.since) - Date.parse(a.needsYou.since),
    );
}

export interface WorkstreamSection {
  readonly id: string;
  readonly title: string;
  readonly groups: readonly TaskAppGroup[];
  readonly runningCount: number;
  readonly needsYouCount: number;
  readonly waitingCount: number;
  readonly readyCount: number;
}

function isGroupRunning(group: TaskAppGroup): boolean {
  if (group.task.waiting) return false;
  if (group.parts.length > 0) {
    return group.parts.some((p) => !p.waiting && (p.status === "running" || p.status === "queued"));
  }
  return group.task.status === "running" || group.task.status === "queued";
}

function taskStatePriority(group: TaskAppGroup): number {
  const { task, outcome } = group;
  // Active running work and ready deliverables come first inside workstreams;
  // shared permission blockers are already surfaced in the top "Needs you" card.
  if (isGroupRunning(group)) return 0;
  if (outcome.state === "ready" && !task.closed_at) return 1;
  if (task.waiting) return 2;
  if (groupNeed(group)) return 3;
  if (outcome.state === "failed" && !task.closed_at) return 4;
  return 5;
}

/**
 * Groups tasks by stable `workstream.id`. Workstreams with active work come
 * first; tasks without a workstream land in "Other" at the bottom.
 */
export function groupByWorkstream(groups: readonly TaskAppGroup[]): readonly WorkstreamSection[] {
  const map = new Map<string, { title: string; items: TaskAppGroup[] }>();
  for (const group of groups) {
    const ws = workstreamOf(group.task);
    const bucket = map.get(ws.id);
    if (bucket) {
      bucket.items.push(group);
    } else {
      map.set(ws.id, { title: ws.title, items: [group] });
    }
  }

  const sections: WorkstreamSection[] = [];
  for (const [id, bucket] of map.entries()) {
    const sorted = bucket.items.toSorted(
      (a, b) => taskStatePriority(a) - taskStatePriority(b) || b.updatedMs - a.updatedMs,
    );
    let runningCount = 0;
    let needsYouCount = 0;
    let waitingCount = 0;
    let readyCount = 0;
    for (const g of sorted) {
      if (groupNeed(g)) needsYouCount += 1;
      else if (g.task.waiting) waitingCount += 1;
      else if (isGroupRunning(g)) runningCount += 1;
      else if (g.outcome.state === "ready" && !g.task.closed_at) readyCount += 1;
    }
    sections.push({
      id,
      title: bucket.title,
      groups: sorted,
      runningCount,
      needsYouCount,
      waitingCount,
      readyCount,
    });
  }

  return sections.toSorted((a, b) => {
    if (a.id === OTHER_WORKSTREAM_ID && b.id !== OTHER_WORKSTREAM_ID) return 1;
    if (b.id === OTHER_WORKSTREAM_ID && a.id !== OTHER_WORKSTREAM_ID) return -1;
    // Live running workstreams first, then workstreams with ready deliverables or waiting work,
    // then permission-only workstreams (already shown in the top Needs you card), then finished.
    const tier = (s: WorkstreamSection) => {
      if (s.runningCount > 0) return 0;
      if (s.readyCount > 0 || s.waitingCount > 0) return 1;
      if (s.needsYouCount > 0) return 2;
      return 3;
    };
    const diff = tier(a) - tier(b);
    if (diff !== 0) return diff;
    const aLatest = a.groups[0]?.updatedMs ?? 0;
    const bLatest = b.groups[0]?.updatedMs ?? 0;
    return bLatest - aLatest;
  });
}

/** Friendly label for a raw model string (falls back to clean slug when custom). */
export function formatRunModel(raw: string | undefined): string | null {
  const text = raw?.trim() ?? "";
  if (!text) return null;
  const tail = text.includes("/") ? text.slice(text.lastIndexOf("/") + 1) : text;
  // `gemini-4-neon-xhigh`: the name people know it by, not only the family.
  const named = tail.match(/^gemini[-_ ]?(\d+(?:\.\d+)?)[-_ ]?(neon|carbon|hydrogen)/i);
  if (named) {
    return `Gemini ${named[1]} ${named[2]!.charAt(0).toUpperCase()}${named[2]!.slice(1).toLowerCase()}`;
  }
  const sonnet = tail.match(/sonnet[-_ ]?(\d+)[.-](\d+)/i);
  if (sonnet) return `Sonnet ${sonnet[1]}.${sonnet[2]}`;
  const haiku = tail.match(/haiku[-_ ]?(\d+)[.-](\d+)/i);
  if (haiku) return `Haiku ${haiku[1]}.${haiku[2]}`;
  const gemini = tail.match(/gemini[-_ ]?(\d+(?:\.\d+)?)(?:[-_ ]?(pro|flash))?/i);
  if (gemini) {
    const variant = gemini[2]
      ? ` ${gemini[2].charAt(0).toUpperCase()}${gemini[2].slice(1).toLowerCase()}`
      : "";
    return `Gemini ${gemini[1]}${variant}`;
  }
  const known = friendlyModelLabel(text);
  if (known) return known;
  return tail.length > 24 ? `${tail.slice(0, 23)}…` : tail;
}

/** Currently running model for a task (latest run with `status: "running"`). */
export function activeModelOf(task: Pick<BotTask, "runs" | "status">): string | null {
  const runs = task.runs ?? [];
  for (let i = runs.length - 1; i >= 0; i -= 1) {
    const run = runs[i]!;
    if (run.status === "running") return formatRunModel(run.model);
  }
  return null;
}

/** Active running model(s) of a task group, checking parallel burst workers too. */
export function groupActiveModel(group: TaskAppGroup): string | null {
  const direct = activeModelOf(group.task);
  if (direct) return direct;
  for (const part of group.parts) {
    const m = activeModelOf(part);
    if (m) return m;
  }
  return null;
}

/** Latest run's model (running or finished), for secondary display. */
export function latestModelOf(task: Pick<BotTask, "runs">): string | null {
  const runs = task.runs ?? [];
  const last = runs.at(-1);
  return last ? formatRunModel(last.model) : null;
}

/** Clean one-line summary for a task row or header. */
export function taskHeadline(group: TaskAppGroup): string | null {
  const { task, outcome } = group;
  const waits = taskWait(task);
  if (waits) return waits.text;
  const need = groupNeed(group);
  if (need) {
    // Avoid repeating the same full permission prompt across every blocked row
    // when the shared Needs you block already explains it on top.
    if (need.kind === "access") return "Waiting for computer permission";
    if (need.kind === "sign_in") return "Waiting for sign-in";
    if (need.kind === "computer") return "Waiting for computer connection";
    return need.text.trim();
  }
  if (task.headline?.trim()) return task.headline.trim();
  return plainHumanTaskLine(outcome.text ?? undefined) ?? null;
}

/** Status of a row or a page in a word or two (calm, zero jargon). */
export function workTaskStatusLabel(group: TaskAppGroup): {
  readonly label: string;
  readonly tone: "working" | "needs_you" | "waiting" | "done" | "failed" | "off";
} {
  const { task, outcome } = group;
  if (groupNeed(group)) {
    return { label: "Needs you", tone: "needs_you" };
  }
  if (task.waiting) {
    return { label: "Waiting", tone: "waiting" };
  }
  if (isGroupRunning(group)) {
    return { label: "Working", tone: "working" };
  }
  if (task.status === "queued") {
    return { label: "Queued", tone: "waiting" };
  }
  if (outcome.state === "ready") {
    return { label: task.closed_at ? "Done" : "Ready", tone: "done" };
  }
  if (outcome.state === "answered") {
    return { label: "Done", tone: "done" };
  }
  if (outcome.state === "failed") {
    return { label: "Didn't finish", tone: "failed" };
  }
  if (outcome.state === "no_proof") {
    return { label: "Done", tone: "off" };
  }
  return { label: "Stopped", tone: "off" };
}

export interface ResolvedDeliverable {
  readonly id: string;
  readonly kind: "pr" | "report" | "file" | "site" | "image" | "other";
  readonly kindLabel: string;
  readonly title: string;
  readonly docId?: string;
  readonly url?: string;
  readonly external: boolean;
}

const DELIVERABLE_LABELS: Readonly<Record<string, string>> = {
  pr: "PR",
  report: "Report",
  file: "File",
  site: "Site",
  image: "Image",
};

function normalizeDeliverableKind(kind: string): ResolvedDeliverable["kind"] {
  if (kind === "pr" || kind === "report" || kind === "file" || kind === "site" || kind === "image") {
    return kind;
  }
  return "other";
}

/** What the task handed over; a parallel job hands over what all its parts did. */
export function madeByTask(group: TaskAppGroup): readonly TaskDeliverable[] {
  if (group.parts.length === 0) return group.task.deliverables ?? [];
  return group.parts.flatMap((part) =>
    (part.deliverables ?? []).map((item) => ({ ...item, id: `${part.id}:${item.id}` })),
  );
}

/**
 * Resolves deliverables for a task: prefers structured `deliverables[]`
 * (validating `https:` or `/v1/...` and preferring `doc_id` over `url` when
 * both exist), falling back cleanly to legacy `artifact_urls`/outcome links.
 */
export function resolveDeliverables(group: TaskAppGroup): readonly ResolvedDeliverable[] {
  const { outcome } = group;
  const structured = madeByTask(group);
  if (structured.length > 0) {
    const out: ResolvedDeliverable[] = [];
    for (const item of structured) {
      const docId = item.doc_id?.trim() || undefined;
      const safeUrl = isSafeDeliverableUrl(item.url) ? item.url.trim() : undefined;
      const kind = normalizeDeliverableKind(item.kind);
      out.push({
        id: item.id,
        kind,
        kindLabel: DELIVERABLE_LABELS[kind] ?? "Item",
        title: item.title.trim() || (safeUrl ? linkLabel(safeUrl) : "Deliverable"),
        ...(docId ? { docId } : {}),
        ...(safeUrl ? { url: safeUrl } : {}),
        external: !docId && Boolean(safeUrl && prefersExternalOpen(safeUrl, kind)),
      });
    }
    return out;
  }

  // Fallback to legacy proof extracted from artifact_urls / result text.
  const legacy: ResolvedDeliverable[] = [];
  for (const url of outcome.links) {
    if (!isSafeDeliverableUrl(url)) continue;
    const isPr = /\/pull\/\d+/i.test(url);
    const kind = isPr ? "pr" : "site";
    legacy.push({
      id: `link:${url}`,
      kind,
      kindLabel: DELIVERABLE_LABELS[kind]!,
      title: outcome.names[url] ?? linkLabel(url),
      url,
      external: prefersExternalOpen(url, kind),
    });
  }
  for (const url of outcome.files) {
    if (!isSafeDeliverableUrl(url)) continue;
    legacy.push({
      id: `file:${url}`,
      kind: "file",
      kindLabel: "File",
      title: outcome.names[url] ?? fileLabel(url),
      url,
      external: false,
    });
  }
  for (const url of outcome.images) {
    if (!isSafeDeliverableUrl(url)) continue;
    legacy.push({
      id: `img:${url}`,
      kind: "image",
      kindLabel: "Image",
      title: outcome.names[url] ?? fileLabel(url),
      url,
      external: false,
    });
  }
  return legacy;
}

export interface ResolvedTaskReport {
  readonly title: string;
  readonly updatedAt: string;
  readonly target:
    | { readonly mode: "doc"; readonly docId: string }
    | { readonly mode: "url"; readonly url: string }
    | { readonly mode: "markdown"; readonly text: string };
}

/**
 * Resolves `task.report` in exact contract order: `doc_id` → `url` → `text`.
 * Returns null if no report or no openable target is present.
 */
export function resolveTaskReport(report: TaskReportRef | undefined | null): ResolvedTaskReport | null {
  if (!report) return null;
  const title = report.title?.trim() || "Task report";
  if (report.doc_id?.trim()) {
    return {
      title,
      updatedAt: report.updated_at,
      target: { mode: "doc", docId: report.doc_id.trim() },
    };
  }
  if (isSafeDeliverableUrl(report.url)) {
    return {
      title,
      updatedAt: report.updated_at,
      target: { mode: "url", url: report.url.trim() },
    };
  }
  if (report.text?.trim()) {
    return {
      title,
      updatedAt: report.updated_at,
      target: { mode: "markdown", text: report.text },
    };
  }
  return null;
}

export function formatTokenCount(count: number | undefined): string | null {
  if (typeof count !== "number" || !Number.isFinite(count) || count <= 0) return null;
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1_000) return `${Math.round(count / 1_000)}k`;
  return String(Math.round(count));
}

/** Formats USD cost; returns null when unknown/subscription (never renders `$0`). */
export function formatUsageCost(costUsd: number | null | undefined): string | null {
  if (typeof costUsd !== "number" || !Number.isFinite(costUsd) || costUsd <= 0) return null;
  if (costUsd < 0.01) return "<$0.01";
  return `$${costUsd.toFixed(2)}`;
}

export function formatRunDuration(startedAt: string, endedAt?: string): string | null {
  const start = Date.parse(startedAt);
  if (!Number.isFinite(start)) return null;
  if (!endedAt) return "Running";
  const end = Date.parse(endedAt);
  if (!Number.isFinite(end) || end < start) return null;
  const sec = Math.max(1, Math.round((end - start) / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  if (min < 60) return rem > 0 ? `${min}m ${rem}s` : `${min}m`;
  const hr = Math.floor(min / 60);
  const remMin = min % 60;
  return remMin > 0 ? `${hr}h ${remMin}m` : `${hr}h`;
}

export function computerKindLabel(kind: string): string {
  switch (kind) {
    case "cloud":
      return "Cloud";
    case "own":
      return "Your computer";
    case "temporary":
      return "Temporary";
    default:
      return kind;
  }
}

export interface RunsSummary {
  readonly models: readonly string[];
  readonly computers: readonly { readonly name: string; readonly kind: string }[];
  readonly totalTokensIn: number;
  readonly totalTokensOut: number;
  readonly totalCostUsd: number | null;
  readonly usedSubscription: boolean;
}

export function summarizeRuns(
  runs: readonly TaskRun[] | undefined,
  usageSummary?: TaskRunUsage,
): RunsSummary {
  const list = runs ?? [];
  const models: string[] = [];
  const modelSet = new Set<string>();
  const computers: { name: string; kind: string }[] = [];
  const compSet = new Set<string>();
  let tokensIn = 0;
  let tokensOut = 0;
  let costAcc = 0;
  let hasCost = false;
  let usedSubscription = false;

  for (const run of list) {
    const label = formatRunModel(run.model);
    if (label && !modelSet.has(label)) {
      modelSet.add(label);
      models.push(label);
    }
    if (run.subscription) usedSubscription = true;
    if (run.computer) {
      const key = `${run.computer.id}:${run.computer.name}`;
      if (!compSet.has(key)) {
        compSet.add(key);
        computers.push({
          name: run.computer.name,
          kind: computerKindLabel(run.computer.kind),
        });
      }
    }
    if (run.usage?.tokens_in) tokensIn += run.usage.tokens_in;
    if (run.usage?.tokens_out) tokensOut += run.usage.tokens_out;
    if (typeof run.usage?.cost_usd === "number" && run.usage.cost_usd > 0) {
      costAcc += run.usage.cost_usd;
      hasCost = true;
    }
  }

  const finalTokensIn = usageSummary?.tokens_in ?? tokensIn;
  const finalTokensOut = usageSummary?.tokens_out ?? tokensOut;
  const finalCost =
    usageSummary?.cost_usd !== undefined
      ? usageSummary.cost_usd && usageSummary.cost_usd > 0
        ? usageSummary.cost_usd
        : null
      : hasCost
        ? costAcc
        : null;

  return {
    models,
    computers,
    totalTokensIn: finalTokensIn,
    totalTokensOut: finalTokensOut,
    totalCostUsd: finalCost,
    usedSubscription,
  };
}

/**
 * The words of a finished task: its one-line headline first, then all it said.
 * The headline sums the result up, it doesn't replace it.
 */
export function resultWords(task: BotTask): { readonly lead: string; readonly rest: string } {
  const { headline, ...own } = task;
  const lead = headline?.trim() ?? "";
  const said = taskOutcome(own).text?.trim() ?? "";
  if (!lead) return resultLead(said);
  if (task.status !== "done" && task.status !== "failed") return { lead, rest: "" };
  const rest = said.startsWith(lead) ? said.slice(lead.length).trim() : said;
  return { lead, rest };
}
