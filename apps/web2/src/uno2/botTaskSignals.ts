/**
 * What a newer bot service says about its tasks beside their status: what it
 * needs from the person (`needs_you`), what a task waits for by itself
 * (`waiting`), and the summary it keeps up to date in one message (`digest`).
 *
 * Every field is optional and comes from outside: what is missing or unknown is
 * left out and the chat works as before, nothing here throws.
 *
 * @module uno2/botTaskSignals
 */
import type { BotMessage, BotTask } from "./types";

const PHRASE_CHARS = 160;
/** So many rows of a summary are read at a glance. */
const DIGEST_GLANCE = 12;

const fieldsOf = (value: unknown): Readonly<Record<string, unknown>> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : null;

/** One line of somebody else's text; empty when it is not text. */
export function phrase(value: unknown, max = PHRASE_CHARS): string {
  if (typeof value !== "string") return "";
  const line = value.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

// ── Needs the person ─────────────────────────────────────────────────────────

export interface TaskNeed {
  /** The same for every task that needs the same thing. */
  readonly id: string;
  /** In the person's language: `Allow commands on “demo-work”`. */
  readonly text: string;
}

export function taskNeed(task: BotTask): TaskNeed | null {
  const need = fieldsOf((task as { readonly needs_you?: unknown }).needs_you);
  if (!need) return null;
  const id = phrase(need.id);
  const text = phrase(need.text);
  return id && text ? { id, text } : null;
}

// ── Waits by itself ──────────────────────────────────────────────────────────

export interface TaskWait {
  /** `limit`, `subscription`, `computer`, `queue`, or something newer. */
  readonly reason: string;
  /** In the person's language: `Claude's limit, I go on at 18:00`. */
  readonly text: string;
}

/** Null for a task that works, and for one that waits for the person: that is a need. */
export function taskWait(task: BotTask): TaskWait | null {
  const wait = fieldsOf((task as { readonly waiting?: unknown }).waiting);
  if (!wait || taskNeed(task)) return null;
  const text = phrase(wait.text);
  return text ? { reason: phrase(wait.reason), text } : null;
}

// ── The summary in one message ───────────────────────────────────────────────

export type DigestState = "done" | "failed" | "needs_you" | "working";

export interface DigestItem {
  readonly taskId: string;
  readonly title: string;
  /** Null for a state this app does not know: the row stands without a mark. */
  readonly state: DigestState | null;
  readonly line: string;
}

const DIGEST_STATES: ReadonlySet<string> = new Set(["done", "failed", "needs_you", "working"]);

/** The rows of a message's summary; empty when it has none. */
export function messageDigest(message: Pick<BotMessage, "id">): readonly DigestItem[] {
  const digest = fieldsOf((message as { readonly digest?: unknown }).digest);
  if (!digest || !Array.isArray(digest.items)) return [];
  const rows = new Map<string, DigestItem>();
  for (const raw of digest.items) {
    const item = fieldsOf(raw);
    const taskId = phrase(item?.task_id);
    const title = phrase(item?.title);
    if (!item || !taskId || !title) continue;
    const state = phrase(item.state);
    rows.set(taskId, {
      taskId,
      title,
      state: DIGEST_STATES.has(state) ? (state as DigestState) : null,
      line: phrase(item.line),
    });
  }
  return [...rows.values()];
}

/**
 * A long summary before it is opened: its first rows, and whatever needs the
 * person or fell, wherever it stands. One or two rows are not worth hiding.
 */
export function digestAtAGlance(items: readonly DigestItem[]): readonly DigestItem[] {
  if (items.length <= DIGEST_GLANCE + 2) return items;
  return items.filter(
    ({ state }, index) => index < DIGEST_GLANCE || state === "needs_you" || state === "failed",
  );
}

const LIST_LINE = /^\s*(?:[-*•+]|\d{1,3}[.)])\s+/;
const letters = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/**
 * The words of a summary message without the lines its rows already say. The
 * service writes the same summary in `text` for whoever can't draw rows; any
 * line that is not one of them (the gist on top, a question at the end) stays.
 */
export function wordsBesideDigest(text: string, items: readonly DigestItem[]): string {
  if (items.length === 0) return text;
  const titles = items.map((item) => letters(item.title)).filter(Boolean);
  const lines = items.map((item) => letters(item.line)).filter(Boolean);
  return text
    .split("\n")
    .filter((line) => {
      if (!LIST_LINE.test(line)) return true;
      const said = letters(line);
      // A question about a task is not its row, unless the row asks the very same.
      if (/[?？]\W*$/u.test(line) && !lines.some((row) => said.includes(row))) return true;
      return !titles.some((title) => said.includes(title));
    })
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
