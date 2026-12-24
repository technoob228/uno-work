/**
 * The bot wants to show something on the right by itself. Does it come to the
 * front, or wait beside as one more tab? It never takes the place of what the
 * person writes in or reads right now.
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

export type PanelOpenStep = "front" | "beside";

export function panelOpenStep(moment: PanelOpenMoment): PanelOpenStep {
  const { nowMs, onTop, keyMs, touchMs, askedMs } = moment;
  // Closed: the panel has its own rule (closed by the person, it stays closed).
  if (!moment.panelOpen || onTop === moment.wanted) return "front";
  const within = (atMs: number | null, ms: number) => atMs !== null && nowMs - atMs < ms;
  if (moment.unsaved) return "beside";
  if (moment.writing && within(keyMs, WRITING_MS)) return "beside";
  if (onTop === null) return within(touchMs, GLANCE_MS) ? "beside" : "front";
  if (!within(touchMs, READING_MS)) return "front";
  // Asked after the last touch: they are waiting for it, not reading.
  return askedMs !== null && touchMs !== null && askedMs > touchMs ? "front" : "beside";
}
