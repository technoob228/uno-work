/**
 * The summary a bot keeps up to date in one message while the person is away
 * (`digest`), as it is read: a row per task, and one row for all the tasks that
 * stand the same way for the same reason, so that the reason is said once.
 *
 * It all comes from outside: what is missing or unknown is left out, nothing
 * here throws.
 *
 * @module uno2/botDigest
 */
import { fieldsOf, phrase } from "./botTaskSignals";
import type { BotMessage } from "./types";

export type DigestState = "done" | "failed" | "needs_you" | "working";

export interface DigestItem {
  readonly taskId: string;
  readonly title: string;
  /** Null for a state this app does not know: the row stands without a mark. */
  readonly state: DigestState | null;
  /** What came of it or why, without Markdown. */
  readonly line: string;
}

export interface DigestRow {
  readonly state: DigestState | null;
  /** One task, or several that stand the same way. */
  readonly items: readonly DigestItem[];
  /** Said once for all of them. */
  readonly line: string;
  /** The same in Markdown: the service's words have a link, and a line of `digest` can't. */
  readonly linked: string | null;
}

export interface DigestView {
  /** The message without the list that the rows say again. */
  readonly words: string;
  readonly rows: readonly DigestRow[];
}

/** The service cuts a line at 200; longer ones are of a newer one. */
const LINE_CHARS = 400;
/** So many rows are read at a glance. */
const GLANCE = 12;

const STATES: ReadonlySet<string> = new Set(["done", "failed", "needs_you", "working"]);

/** The tasks of a message's summary; empty when it has none. */
export function messageDigest(message: Pick<BotMessage, "id">): readonly DigestItem[] {
  const digest = fieldsOf((message as { readonly digest?: unknown }).digest);
  if (!digest || !Array.isArray(digest.items)) return [];
  const items = new Map<string, DigestItem>();
  for (const raw of digest.items) {
    const item = fieldsOf(raw);
    const taskId = phrase(item?.task_id);
    const title = phrase(item?.title);
    if (!item || !taskId || !title) continue;
    const state = phrase(item.state);
    items.set(taskId, {
      taskId,
      title,
      state: STATES.has(state) ? (state as DigestState) : null,
      line: phrase(item.line, LINE_CHARS),
    });
  }
  return [...items.values()];
}

// ── The same list in the text ────────────────────────────────────────────────

const LIST_LINE = /^\s*(?:[-*•+]|\d{1,3}[.)])\s+/;
const LINK = /\[[^\]\n]+\]\(https:\/\/[^\s)]+\)/;
/** What may stand round a name: bold, quotes. */
const ROUND = "[\\s*_`«»\"“”'‘’]";
const BEFORE_NAME = new RegExp(`${ROUND}+$`, "u");
const AFTER_NAME = new RegExp(`^${ROUND}*[:.\\-–—]?${ROUND}*`, "u");

const LETTER = /[\p{L}\p{N}]/u;

/** Where a name stands in a line as a word of its own; -1 when it doesn't. */
function placeOf(name: string, line: string): number {
  for (let at = line.indexOf(name); at >= 0; at = line.indexOf(name, at + 1)) {
    if (!LETTER.test(line[at - 1] ?? "") && !LETTER.test(line[at + name.length] ?? "")) return at;
  }
  return -1;
}

interface ListLine {
  /** The one task the line begins with; null for a line of several after a label. */
  readonly taskId: string | null;
  /** What it says after the name. */
  readonly rest: string;
}

/**
 * A line of the service's list, `- **Price page**: ready` or `- Didn't work
 * out: **Letter, Banner** - no network`. Null for any other: one that only
 * mentions a task on its way, or names a task the rows don't have.
 */
function listLine(line: string, items: readonly DigestItem[]): ListLine | null {
  if (!LIST_LINE.test(line)) return null;
  const body = line.replace(LIST_LINE, "");
  const low = body.toLowerCase();
  let at = -1;
  let first: DigestItem | null = null;
  const named: string[] = [];
  for (const item of items) {
    const found = placeOf(item.title.toLowerCase(), low);
    if (found < 0) continue;
    named.push(item.title.toLowerCase());
    // Of `Menu` and `Menu for autumn` in one place it is the longer one.
    if (!first || found < at || (found === at && item.title.length > first.title.length)) {
      at = found;
      first = item;
    }
  }
  if (!first) return null;
  const label = body.slice(0, at).replace(BEFORE_NAME, "");
  if (label && !label.endsWith(":")) return null;
  if (body.slice(0, at).endsWith("**")) {
    const [names = ""] = low.slice(at).split("**", 1);
    const others = named
      .toSorted((one, two) => two.length - one.length)
      .reduce((left, name) => left.replaceAll(name, " "), names);
    if (LETTER.test(others)) return null;
  }
  return {
    taskId: label ? null : first.taskId,
    rest: body.slice(at + first.title.length).replace(AFTER_NAME, ""),
  };
}

const sameWords = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/**
 * A message as its words and its rows. The service writes the same summary in
 * the text for whoever can't draw rows: that list is taken out, any other line
 * stays. The bot's own words (`own`) stay whole, whatever they name.
 */
export function digestView(
  message: Pick<BotMessage, "id">,
  text: string,
  own: string | null,
): DigestView {
  const items = messageDigest(message);
  if (items.length === 0) return { words: text, rows: [] };

  const ownAt = own?.trim() ? text.indexOf(own) : -1;
  const kept = ownAt < 0 ? "" : text.slice(0, ownAt + own!.length);
  const linked = new Map<string, string>();
  const left = text
    .slice(kept.length)
    .split("\n")
    .filter((line) => {
      const said = listLine(line, items);
      if (said?.taskId && LINK.test(said.rest)) linked.set(said.taskId, said.rest);
      return said === null;
    });

  const rows = new Map<string, { items: DigestItem[]; linked: string | null }>();
  for (const item of items) {
    const link = linked.get(item.taskId) ?? null;
    // Work with a result of its own to open is a row of its own.
    const key = link ? item.taskId : `${item.state} ${sameWords(item.line)}`;
    const row = rows.get(key) ?? { items: [], linked: link };
    row.items.push(item);
    rows.set(key, row);
  }
  return {
    words: `${kept}${left.join("\n").replace(/\n{3,}/g, "\n\n")}`.trim(),
    rows: [...rows.values()].map((row) => ({
      ...row,
      state: row.items[0]!.state,
      line: row.items[0]!.line,
    })),
  };
}

/**
 * A long summary before it is opened: its first rows, and whatever needs the
 * person or fell, wherever it stands. One or two rows are not worth hiding.
 */
export function digestAtAGlance(rows: readonly DigestRow[]): readonly DigestRow[] {
  if (rows.length <= GLANCE + 2) return rows;
  return rows.filter(
    ({ state }, index) => index < GLANCE || state === "needs_you" || state === "failed",
  );
}
