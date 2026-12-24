/**
 * The bot wants to show something on the right by itself. Does it come to the
 * front, or wait beside as one more tab? It never takes the place of what the
 * person writes in or reads right now, and never opens the panel under their
 * hands: that would move the words they are writing.
 *
 * @module uno2/panelOpen.logic
 */

/** After the last key the words are still being thought about this long. */
export const WRITING_MS = 2 * 60_000;
/** After the last touch of a report or a file it is still being read this long. */
export const READING_MS = 3 * 60_000;
/** On the list of tasks only a hand in motion counts. */
export const GLANCE_MS = 3_000;

export interface PanelOpenMoment {
  readonly nowMs: number;
  readonly panelOpen: boolean;
  /** What is on top now: a tab, a task's card, or null for the list of tasks. */
  readonly onTop: string | null;
  /** What the bot wants on top. */
  readonly wanted: string;
  /** Words that haven't been sent, or changes that haven't been saved, are on screen. */
  readonly unsaved: boolean;
  /** A box with words in it holds the cursor: in the panel, or the message to the bot. */
  readonly writing: boolean;
  /** The last key in such a box. */
  readonly keyMs: number | null;
  /** The last press, scroll or key in the panel, or the person opening what is on top. */
  readonly touchMs: number | null;
  /** When the person last wrote to the bot: this may be what they asked for. */
  readonly askedMs: number | null;
}

export type PanelOpenStep =
  | "front"
  | "beside"
  /** The panel is closed and the person writes: when the words are sent, or left alone. */
  | "later";

export function panelOpenStep(moment: PanelOpenMoment): PanelOpenStep {
  const { nowMs, onTop, keyMs, touchMs, askedMs } = moment;
  const within = (atMs: number | null, ms: number) => atMs !== null && nowMs - atMs < ms;
  const writing = moment.writing && within(keyMs, WRITING_MS);
  // Closed by the person it stays closed: that is the panel's own rule, not this one's.
  if (!moment.panelOpen) return writing ? "later" : "front";
  if (onTop === moment.wanted) return "front";
  if (moment.unsaved || writing) return "beside";
  if (onTop === null) return within(touchMs, GLANCE_MS) ? "beside" : "front";
  if (!within(touchMs, READING_MS)) return "front";
  // Asked after the last touch: they are waiting for it, not reading.
  return askedMs !== null && touchMs !== null && askedMs > touchMs ? "front" : "beside";
}
