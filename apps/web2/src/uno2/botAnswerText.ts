/**
 * How a bot's answer is laid out before Markdown draws it. The words are never
 * changed, added or dropped: Copy, quotes and the next request to the model all
 * work with the message as it came.
 *
 * - A single line break is a line break. Markdown makes one paragraph of such
 *   lines, and an answer of ten short lines turned into a wall of text.
 * - The lines the bot service puts under the bot's own words ("Still in
 *   progress: …", "It didn't work out: … - why.") are read as what they are: a
 *   status, names and a reason, so the same reason is said once for all of them.
 *
 * @module uno2/botAnswerText
 */

// ── Line breaks ──────────────────────────────────────────────────────────────

const BLANK = /^\s*$/;
const FENCE = /^\s*(`{3,}|~{3,})/;
const QUOTE = /^ {0,3}> ?/;
const HEADING = /^ {0,3}#{1,6}(?:\s|$)/;
/** `---`, `***`, and the underline of a heading. */
const RULE = /^ {0,3}(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,}|=+\s*|-+\s*)$/;
const LIST_ITEM = /^ {0,3}(?:[-*+]|\d{1,9}[.)])\s+\S/;
/** What may start a list in the middle of a paragraph: `- a` and `1. a`, but not `24. a`. */
const LIST_IN_TEXT = /^ {0,3}(?:[-*+]|1[.)])\s+\S/;
const HTML_BLOCK = /^ {0,3}<(?:!--|\/?[a-z][a-z0-9-]*(?:\s|\/?>|$))/i;
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
/** Code by indentation, or a paragraph inside a list item. */
const INDENTED = /^(?: {2,}|\t)/;

/** Shorter lines than this are not a text folded at a fixed width. */
const FOLDED_AT = 56;
const SENTENCE_END = /[.!?…:;。！？：；؟؛।۔]["'»”’)\]*_]*$/u;
/** Goes on from the line above: a small letter, or a script without capitals. */
const GOES_ON = /^[\p{Ll}\p{Lo}]/u;

/** A paragraph folded at a fixed width, as in letters and notes: its breaks mean nothing. */
function isFolded(lines: readonly string[]): boolean {
  let folded = 0;
  for (let index = 0; index + 1 < lines.length; index += 1) {
    const line = lines[index]!.trim();
    const next = lines[index + 1]!.trim();
    if (line.length >= FOLDED_AT && !SENTENCE_END.test(line) && GOES_ON.test(next)) folded += 1;
  }
  return folded * 2 >= lines.length - 1;
}

function breakParagraph(lines: readonly string[]): readonly string[] {
  if (lines.length < 2 || isFolded(lines)) return lines;
  let ticks = 0;
  return lines.map((line, index) => {
    ticks += line.split("`").length - 1;
    // The last line needs no break; inside `code` it would become a part of the code.
    if (index === lines.length - 1 || ticks % 2 === 1) return line;
    return line.endsWith("\\") ? line : `${line.trimEnd()}  `;
  });
}

/** The same Markdown, where a line break inside a paragraph stays a line break. */
export function withLineBreaks(text: string): string {
  if (!/\S[^\n]*\n[^\n]*\S/.test(text)) return text;
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let paragraph: string[] = [];
  let fence: string | null = null;
  /** Inside a list, a table or indented code: left alone until an empty line. */
  let block = false;
  const flush = () => {
    out.push(...breakParagraph(paragraph));
    paragraph = [];
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    const mark = FENCE.exec(line)?.[1];
    if (fence) {
      out.push(line);
      const closes = mark?.startsWith(fence) && line.trim() === mark;
      if (closes) fence = null;
      continue;
    }
    if (mark) {
      flush();
      fence = mark;
      out.push(line);
      continue;
    }
    if (BLANK.test(line)) {
      flush();
      block = false;
      out.push(line);
      continue;
    }
    if (QUOTE.test(line)) {
      flush();
      const quoted: string[] = [];
      while (index < lines.length && QUOTE.test(lines[index]!)) {
        quoted.push(lines[index]!);
        index += 1;
      }
      index -= 1;
      const inner = withLineBreaks(quoted.map((row) => row.replace(QUOTE, "")).join("\n"));
      out.push(
        ...inner.split("\n").map((row, at) => `${QUOTE.exec(quoted[at] ?? "")?.[0] ?? "> "}${row}`),
      );
      // A line right after a quote still belongs to it.
      block = true;
      continue;
    }
    if (HEADING.test(line)) {
      flush();
      block = false;
      out.push(line);
      continue;
    }
    if (block) {
      out.push(line);
      continue;
    }
    const inText = paragraph.length > 0;
    const next = lines[index + 1];
    const table = line.includes("|") && next?.includes("|") && TABLE_RULE.test(next);
    if (table || HTML_BLOCK.test(line) || (inText ? LIST_IN_TEXT : LIST_ITEM).test(line)) {
      flush();
      block = true;
      out.push(line);
      continue;
    }
    if (!inText && INDENTED.test(line)) {
      block = true;
      out.push(line);
      continue;
    }
    if (RULE.test(line)) {
      flush();
      out.push(line);
      continue;
    }
    paragraph.push(line);
  }
  flush();
  return out.join("\n");
}

// ── What the service writes under the bot's words ────────────────────────────

export interface WorkNote {
  /** As the service wrote it: `Не вышло`. */
  readonly label: string;
  readonly names: readonly string[];
}

/** Tasks that stand together: they have the same reason, or none. */
export interface WorkNoteGroup {
  readonly notes: readonly WorkNote[];
  /** Empty when the service gave none. */
  readonly reason: string;
}

export type AnswerPart =
  | { readonly kind: "words"; readonly text: string }
  | { readonly kind: "work"; readonly groups: readonly WorkNoteGroup[] };

/** The names of tasks in one line, up to five of them: `Photos, Holiday poster and 2 more`. */
const NAMES_LABELS = [
  "Still in progress",
  "Waiting for your answer",
  "Ещё в работе",
  "Ждёт твоего ответа",
];
/** Names and why: `Update prices - to work on “…” I need your permission`. */
const REASON_LABELS = ["Not all of it is done", "It didn't work out", "Сделано не всё", "Не вышло"];
/** What the person has to do stands before the names: `Waiting for your press (Allow commands): Photos`. */
const NEED_LABELS = ["Waiting for your press", "Ждёт твоего нажатия"];
const NOTE = new RegExp(`^(${[...NAMES_LABELS, ...REASON_LABELS].join("|")}): (\\S.*)$`);
const NEED_NOTE = new RegExp(`^(${NEED_LABELS.join("|")}) \\((\\S.*)\\): (\\S.*)$`);
/** Of several reasons each is a line of a list under the label. */
const NOTE_HEAD = new RegExp(`^(${REASON_LABELS.join("|")}):$`);

interface NoteLine {
  readonly label: string;
  /** The names and, after `mark`, the reason. */
  readonly rest: string;
  /** Null: there is no reason in it. */
  readonly mark: " - " | ": " | null;
  /** Said apart from the names. */
  readonly need?: string;
}

const unstopped = (text: string) => text.replace(/\.$/, "");

function noteLine(line: string): NoteLine | null {
  const [, label, rest] = NOTE.exec(line.trim()) ?? [];
  if (label && rest) {
    return { label, rest: unstopped(rest), mark: REASON_LABELS.includes(label) ? " - " : null };
  }
  const [, asks, need, names] = NEED_NOTE.exec(line.trim()) ?? [];
  return asks && need && names ? { label: asks, rest: unstopped(names), mark: null, need } : null;
}

/** The lines of a paragraph that is made of them alone; null for any other paragraph. */
function noteLines(lines: readonly string[], marked: boolean): readonly NoteLine[] | null {
  const label = NOTE_HEAD.exec(lines[0]?.trim() ?? "")?.[1];
  const under = lines.slice(1);
  if (marked && label && under.length > 0 && under.every((line) => line.startsWith("- "))) {
    return under.map((line) => ({ label, rest: unstopped(line.slice(2).trim()), mark: ": " }));
  }
  const notes = lines.map(noteLine);
  const all = notes.length >= (marked ? 1 : 2) && notes.every((note) => note !== null);
  return all ? (notes as readonly NoteLine[]) : null;
}

/** Every way to read `names - reason`: both may have the mark inside. */
function readings({ rest, mark }: NoteLine) {
  const found: { name: string; reason: string }[] = [];
  if (!mark) return found;
  for (let at = rest.indexOf(mark); at >= 0; at = rest.indexOf(mark, at + 1)) {
    const name = rest.slice(0, at).trim();
    const reason = rest.slice(at + mark.length).trim();
    if (name && reason) found.push({ name, reason });
  }
  return found;
}

function groupNotes(lines: readonly NoteLine[]): readonly WorkNoteGroup[] {
  const said = new Map<string, number>();
  for (const line of lines) {
    for (const { reason } of readings(line)) said.set(reason, (said.get(reason) ?? 0) + 1);
  }
  const groups = new Map<string, { notes: Map<string, string[]>; reason: string }>();
  for (const line of lines) {
    const { label, rest, need } = line;
    const ways = readings(line);
    // The reason other tasks have too is surely a reason. Else the service starts it with a small letter.
    const read = need
      ? { name: rest, reason: need }
      : (ways.find((way) => (said.get(way.reason) ?? 0) > 1) ??
        ways.find((way) => /^\p{Ll}/u.test(way.reason)));
    const name = read?.name ?? rest;
    const reason = read ? `${unstopped(read.reason)}.` : "";
    const key = reason || (REASON_LABELS.includes(label) ? "" : label);
    const group = groups.get(key) ?? { notes: new Map<string, string[]>(), reason };
    group.notes.set(label, [...(group.notes.get(label) ?? []), name]);
    groups.set(key, group);
  }
  return [...groups.values()].map(({ notes, reason }) => ({
    notes: [...notes].map(([label, names]) => ({ label, names })),
    reason,
  }));
}

/**
 * An answer as its words and the service's lines about work. `own` is what of
 * it the bot itself wrote; an older service does not say, and then only a
 * paragraph made of such lines alone, two or more, is taken for one.
 */
export function answerParts(text: string, own?: string | null): readonly AnswerPart[] {
  const marked = typeof own === "string" && text.startsWith(own);
  const head = marked ? own : "";
  const parts: AnswerPart[] = [];
  let words = head;
  let notes: readonly NoteLine[] = [];
  let fenced = false;
  const push = () => {
    if (notes.length > 0) parts.push({ kind: "work", groups: groupNotes(notes) });
    if (words.trim()) parts.push({ kind: "words", text: words.replace(/^\n+|\s+$/g, "") });
    notes = [];
    words = "";
  };
  for (const piece of text.slice(head.length).split(/(\n(?:[ \t]*\n)+)/)) {
    const lines = piece.split("\n").filter((line) => line.trim());
    const more = fenced ? null : noteLines(lines, marked);
    if (more) {
      // Paragraphs of them one after another are one list: a reason may be common to all.
      if (words.trim()) push();
      words = "";
      notes = [...notes, ...more];
      continue;
    }
    if (lines.length > 0 && notes.length > 0) push();
    words += piece;
    if (lines.filter((line) => FENCE.test(line)).length % 2 === 1) fenced = !fenced;
  }
  push();
  return parts;
}

/** What of a message the bot itself wrote, when the service says so. */
export function ownWords(message: object): string | null {
  const own = (message as { readonly own?: unknown }).own;
  return typeof own === "string" ? own : null;
}
