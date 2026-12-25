/**
 * Drawings a bot makes in the conversation: a diagram, a page, a table of
 * figures. "No, not like that" makes the next version of the same drawing, not
 * one more drawing: blocks with the same `card_key` are one object with
 * versions, and the chat shows it once.
 *
 * Two kinds of blocks are drawings: `html`, a page the bot service has always
 * been able to send, and `sketch`, from a newer one. They come from outside, so
 * a version that can't be read is still a version: it is there, and says so.
 *
 * @module uno2/botSketches
 */
import { cardBlockRef, cardRef } from "./cardVersions";
import type { BotBlock, BotHtmlBlock, BotMessage } from "./types";

/** In `ui_can`: this app draws blocks of the kind `sketch`. */
export const SKETCH = "sketch";

export interface SketchTable {
  readonly columns: readonly string[];
  readonly rows: readonly (readonly string[])[];
}

export type SketchDrawing =
  | { readonly kind: "page"; readonly block: BotHtmlBlock }
  | { readonly kind: "diagram"; readonly source: string }
  | { readonly kind: "table"; readonly table: SketchTable };

export interface SketchVersion {
  /** Its message and block: the same version shown again is another one. */
  readonly id: string;
  readonly number: number;
  readonly messageId: string;
  readonly title: string;
  /** Null: this app can't draw it. */
  readonly drawing: SketchDrawing | null;
  readonly block: BotBlock;
  /** How many messages of the person come before it. */
  readonly asked: number;
}

export interface Sketch {
  readonly key: string;
  /** By number, each once. */
  readonly versions: readonly SketchVersion[];
  /** The one the bot has shown last. */
  readonly current: SketchVersion;
  /** Every message that shows it, in their order. */
  readonly messageIds: readonly string[];
}

export type Sketches = ReadonlyMap<string, Sketch>;

const SOURCE_CHARS = 50_000;
const MAX_ROWS = 400;
const MAX_COLUMNS = 30;

const words = (value: unknown): string =>
  typeof value === "string"
    ? value
    : typeof value === "number" && Number.isFinite(value)
      ? String(value)
      : "";

function readTable(value: unknown): SketchTable | null {
  const { columns, rows } = (value ?? {}) as Readonly<Record<string, unknown>>;
  if (!Array.isArray(columns) || !Array.isArray(rows) || rows.length === 0) return null;
  const width = Math.max(
    columns.length,
    ...rows.map((row) => (Array.isArray(row) ? row.length : 0)),
  );
  if (width === 0 || width > MAX_COLUMNS || rows.length > MAX_ROWS) return null;
  const filled = (cells: readonly unknown[]) =>
    Array.from({ length: width }, (_, index) => words(cells[index]));
  return {
    columns: filled(columns),
    rows: rows.filter((row) => Array.isArray(row)).map((row) => filled(row as unknown[])),
  };
}

/** A diagram's text, also when it came in a fence. */
function readSource(value: unknown): string | null {
  if (typeof value !== "string" || value.length > SOURCE_CHARS) return null;
  const lines = value.trim().split("\n");
  const fenced = /^```[a-z]*$/i.test(lines[0]!.trim()) && lines.at(-1)!.trim() === "```";
  return (fenced ? lines.slice(1, -1).join("\n").trim() : value.trim()) || null;
}

/** What to draw; null when there is nothing this app can. */
export function sketchDrawing(block: BotBlock): SketchDrawing | null {
  const raw = block as unknown as Readonly<Record<string, unknown>>;
  if (raw.kind === "html") {
    return typeof raw.html === "string" && raw.html.trim()
      ? { kind: "page", block: block as BotHtmlBlock }
      : null;
  }
  if (raw.format === "mermaid") {
    const source = readSource(raw.source);
    return source ? { kind: "diagram", source } : null;
  }
  if (raw.format === "table") {
    const table = readTable(raw.table);
    return table ? { kind: "table", table } : null;
  }
  return null;
}

/** Which drawing this block is a version of; null for a block that is not a drawing with versions. */
export function sketchKey(block: BotBlock, messageId: string): string | null {
  const kind = (block as { readonly kind: string }).kind;
  if (kind !== "html" && kind !== SKETCH) return null;
  const ref = cardRef(block);
  if (ref) return ref.key;
  // A page without a key is a page as before; a new drawing is a drawing of one version.
  return kind === SKETCH ? cardBlockRef(messageId, block.id) : null;
}

function sketchVersion(block: BotBlock, messageId: string, asked: number): SketchVersion {
  const title = (block as { readonly title?: unknown }).title;
  return {
    id: cardBlockRef(messageId, block.id),
    number: cardRef(block)?.version ?? 1,
    messageId,
    title: (typeof title === "string" && title.trim()) || "Drawing",
    drawing: sketchDrawing(block),
    block,
    asked,
  };
}

/** A block drawn by itself, away from the conversation it is in. */
export function loneSketch(block: BotBlock, messageId: string): Sketch {
  const version = sketchVersion(block, messageId, 0);
  return { key: version.id, versions: [version], current: version, messageIds: [messageId] };
}

/** All drawings of a conversation, by their key. */
export function sketchesOf(messages: readonly BotMessage[]): Sketches {
  const found = new Map<
    string,
    { byNumber: Map<number, SketchVersion>; current: SketchVersion; messageIds: Set<string> }
  >();
  let asked = 0;
  for (const message of messages.toSorted((a, b) => a.seq - b.seq)) {
    if (message.sender === "user") asked += 1;
    // Nothing is drawn in an answer read from the person's own computer.
    if (message.private) continue;
    for (const block of message.blocks ?? []) {
      const key = sketchKey(block, message.id);
      if (key === null) continue;
      const version = sketchVersion(block, message.id, asked);
      const sketch = found.get(key) ?? {
        byNumber: new Map(),
        current: version,
        messageIds: new Set(),
      };
      sketch.byNumber.set(version.number, version);
      sketch.current = version;
      sketch.messageIds.add(message.id);
      found.set(key, sketch);
    }
  }
  return new Map(
    [...found].map(([key, { byNumber, current, messageIds }]) => [
      key,
      {
        key,
        current,
        versions: [...byNumber.values()].toSorted((a, b) => a.number - b.number),
        messageIds: [...messageIds],
      },
    ]),
  );
}

/** The drawing the bot is at work on: its key in what the service says of the work, if it does. */
export function drawnNow(interim: object): string | null {
  const key = (interim as { readonly card_key?: unknown }).card_key;
  return typeof key === "string" && key.trim() ? key.trim() : null;
}

/** Whether nothing was drawn between two readings of the conversation. */
export function sameSketches(a: Sketches, b: Sketches): boolean {
  if (a.size !== b.size) return false;
  for (const [key, sketch] of a) {
    const other = b.get(key);
    if (
      !other ||
      other.current.id !== sketch.current.id ||
      other.versions.length !== sketch.versions.length ||
      other.messageIds.length !== sketch.messageIds.length ||
      other.versions.some((version, index) => {
        const mine = sketch.versions[index]!;
        return (
          version.id !== mine.id || version.block !== mine.block || version.asked !== mine.asked
        );
      })
    ) {
      return false;
    }
  }
  return true;
}

/**
 * The version to show when nobody has turned to another one: the last the bot
 * has shown, or the one before it while that one can't be drawn.
 */
export function versionToShow(sketch: Sketch, failed: ReadonlySet<string>): SketchVersion {
  const good = (version: SketchVersion) => version.drawing !== null && !failed.has(version.id);
  if (good(sketch.current)) return sketch.current;
  return (
    sketch.versions.findLast(
      (version) => version.number < sketch.current.number && good(version),
    ) ?? sketch.current
  );
}

// ── Where a drawing stands ───────────────────────────────────────────────────

/** The version a person has turned a drawing to. */
export interface VersionChoice {
  readonly number: number;
  /** The last version there was then. */
  readonly newest: string;
  /** How many messages the person had sent by then since that last version. */
  readonly asked: number;
}

/**
 * A drawing stands in one message of the chat; the other messages that have a
 * version of it have a line that leads to it.
 */
export interface Shelf {
  readonly sketches: Sketches;
  /** Key of a drawing → the message it stands in. */
  readonly homes: ReadonlyMap<string, string>;
  readonly picked: ReadonlyMap<string, VersionChoice>;
}

const EMPTY_SHELF: Shelf = { sketches: new Map(), homes: new Map(), picked: new Map() };

/**
 * Whether a drawing stays at the version the person has turned it to. A new one
 * doesn't take it away while they look; but it does when they stood at the last
 * one, or have asked for a change after they had looked.
 */
function staysTurned(choice: VersionChoice, before: Sketch | undefined, now: Sketch): boolean {
  if (!now.versions.some((version) => version.number === choice.number)) return false;
  if (!before || before.current.id === now.current.id) return true;
  const old = now.versions.find((version) => version.id === before.current.id);
  return (
    choice.number !== before.current.number &&
    old !== undefined &&
    now.current.asked - old.asked <= choice.asked
  );
}

/**
 * The shelf after the conversation has changed. A drawing stays where it is:
 * whether it should move to the new answer depends on what the person sees
 * (`moveHome`), and that is known only on the screen.
 */
export function shelfWith(sketches: Sketches, before: Shelf = EMPTY_SHELF): Shelf {
  const homes = new Map<string, string>();
  const picked = new Map<string, VersionChoice>();
  for (const [key, sketch] of sketches) {
    const home = before.homes.get(key);
    const there = home !== undefined && sketch.messageIds.includes(home);
    homes.set(key, there ? home : sketch.current.messageId);
    const choice = before.picked.get(key);
    if (choice && staysTurned(choice, before.sketches.get(key), sketch)) picked.set(key, choice);
  }
  return { sketches, homes, picked };
}

/** These drawings go to the answer that has their last version, and show it. */
export function moveHome(shelf: Shelf, keys: readonly string[]): Shelf {
  const homes = new Map(shelf.homes);
  const picked = new Map(shelf.picked);
  for (const key of keys) {
    const sketch = shelf.sketches.get(key);
    if (!sketch) continue;
    homes.set(key, sketch.current.messageId);
    picked.delete(key);
  }
  return { ...shelf, homes, picked };
}

/**
 * The person turns a drawing to a version; null: they follow the last one
 * again. `sent` is how many messages of theirs the conversation has now.
 */
export function pickVersion(shelf: Shelf, key: string, number: number | null, sent: number): Shelf {
  const sketch = shelf.sketches.get(key);
  const picked = new Map(shelf.picked);
  if (!sketch || number === null) picked.delete(key);
  else {
    const newest = sketch.current;
    picked.set(key, { number, newest: newest.id, asked: sent - newest.asked });
  }
  return { ...shelf, picked };
}

const TABLE_ROW_PX = 38;
/** A picture's height is known only when it is drawn: room for one more line in it. */
const PICTURE_PX = 40;

/** One more step in a diagram drawn from the top down: the step and its arrow. */
const DIAGRAM_STEP_PX = 85;

/** How much taller the new version may be than the one on screen, as far as one can tell beforehand. */
export function growth(before: SketchVersion | undefined, now: SketchVersion): number {
  const was = before?.drawing;
  const is = now.drawing;
  if (was?.kind === "table" && is?.kind === "table") {
    return (is.table.rows.length - was.table.rows.length) * TABLE_ROW_PX;
  }
  if (was?.kind === "diagram" && is?.kind === "diagram") {
    const lines = (source: string) => source.split("\n").filter((line) => line.trim()).length;
    const steps = lines(is.source) - lines(was.source);
    // One drawn sideways gets wider, not taller.
    const sideways = /^\s*(?:flowchart|graph)\s+(?:LR|RL)\b/m.test(is.source);
    return Math.max(PICTURE_PX, sideways ? 0 : steps * DIAGRAM_STEP_PX);
  }
  return PICTURE_PX;
}

/** Drawings that have got a new version since. */
export function redrawn(before: Sketches, now: Sketches): readonly string[] {
  return [...now].flatMap(([key, sketch]) => {
    const old = before.get(key);
    return old && old.current.id !== sketch.current.id ? [key] : [];
  });
}

// ── One version over another ─────────────────────────────────────────────────

/** A drawing being shown, one made ready behind it, one on its way out. */
export interface SketchLayer {
  readonly version: SketchVersion;
  readonly phase: "coming" | "shown" | "going";
  /** What stood there when this one was asked for. */
  readonly before: SketchVersion | null;
}

/** Another version is wanted: it is made ready behind the one on screen. */
export function layersFor(
  layers: readonly SketchLayer[],
  wanted: SketchVersion,
): readonly SketchLayer[] {
  const there = layers.find((layer) => layer.version.id === wanted.id);
  // One that was on its way and is not wanted any more has never been seen.
  const seen = layers.filter((layer) => layer.phase !== "coming" || layer === there);
  if (there?.phase === "shown") return seen.length === layers.length ? layers : seen;
  if (there?.phase === "coming") return seen.length === layers.length ? layers : seen;
  if (there) {
    return seen.map((layer) => ({ ...layer, phase: layer === there ? "shown" : "going" }) as const);
  }
  const shown = layers.find((layer) => layer.phase === "shown");
  return [
    ...seen,
    { version: wanted, phase: shown ? "coming" : "shown", before: shown?.version ?? null },
  ];
}

/** The one behind is ready: it takes the place. */
export function layerReady(layers: readonly SketchLayer[], id: string): readonly SketchLayer[] {
  if (!layers.some((layer) => layer.version.id === id && layer.phase === "coming")) return layers;
  return layers.map(
    (layer) => ({ ...layer, phase: layer.version.id === id ? "shown" : "going" }) as const,
  );
}

/** Out of sight by now. */
export function layersSettled(layers: readonly SketchLayer[]): readonly SketchLayer[] {
  return layers.some((layer) => layer.phase === "going")
    ? layers.filter((layer) => layer.phase !== "going")
    : layers;
}

// ── A table ──────────────────────────────────────────────────────────────────

const FIGURE =
  /^[\s*_]*[~≈<>+\-−–]?\s*[$€£¥₽]?\s*[\d][\d\s.,:/–-]*\s*[^\d\s]{0,6}(?:\s*\/\s*\S{1,6})?[\s*_]*$/;

const isFigure = (cell: string) => cell.length <= 40 && FIGURE.test(cell);

/** Columns of figures stand on the right. */
export function figureColumns(table: SketchTable): readonly boolean[] {
  return table.columns.map((_, index) => {
    const cells = table.rows
      .map((row) => row[index]!.trim())
      .filter((cell) => cell && cell !== "-");
    return cells.length > 0 && cells.every(isFigure);
  });
}

/**
 * Cells that say something else than before, as `row:column`. Rows and columns
 * are found by their names, so one more row is one new row and not a change of
 * all rows below it.
 */
export function changedCells(before: SketchTable, now: SketchTable): ReadonlySet<string> {
  const changed = new Set<string>();
  const rowBefore = new Map(before.rows.map((row) => [row[0], row] as const));
  now.rows.forEach((row, r) => {
    const old = rowBefore.get(row[0]);
    row.forEach((cell, c) => {
      const column = now.columns[c] ? before.columns.indexOf(now.columns[c]) : c;
      if (!old || column < 0 || (old[column] ?? "") !== cell) changed.add(`${r}:${c}`);
    });
  });
  // Another table altogether: marking all of it would say nothing.
  return changed.size * 2 > now.rows.length * now.columns.length ? new Set() : changed;
}
