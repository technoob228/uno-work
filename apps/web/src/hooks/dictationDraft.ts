/**
 * Dictation's two decisions that need no microphone: where a finished
 * transcript goes, and what an error says to the person.
 */

/** Text the person typed while transcription ran is never replaced. */
export interface DictationDraft {
  /** Which composer the words were for (a draft id / thread key / "home"). */
  readonly owner: string;
  readonly text: string;
  /** Caret position (a collapsed selection) in `text`. */
  readonly cursor: number;
}

export type DictationInsert =
  /** Insert `insertion` at `at` in the current text (spaces included). */
  | { readonly kind: "insert"; readonly at: number; readonly insertion: string }
  /** The composer now shows another chat: don't put the words there. */
  | { readonly kind: "elsewhere" }
  | { readonly kind: "empty" };

const needsSpace = (char: string | undefined) => char !== undefined && !/\s/.test(char);

/**
 * Where a finished transcript goes (idea from upstream's voice input
 * `resolveTranscriptCommit`, kinder to the person): into the caret it was
 * recorded at when the box is as it was; at the end when the person kept
 * typing meanwhile (their text is never overwritten or split); nowhere when
 * the box now belongs to another chat.
 */
export function resolveDictationInsert(
  captured: DictationDraft | null,
  current: DictationDraft | null,
  transcript: string,
): DictationInsert {
  const words = transcript.trim();
  if (words.length === 0) return { kind: "empty" };
  if (!current || (captured && captured.owner !== current.owner)) return { kind: "elsewhere" };
  const unchanged = captured !== null && captured.text === current.text;
  const at = unchanged
    ? Math.max(0, Math.min(captured.cursor, current.text.length))
    : current.text.length;
  const before = current.text[at - 1];
  const after = current.text[at];
  return {
    kind: "insert",
    at,
    insertion: `${needsSpace(before) ? " " : ""}${words}${needsSpace(after) ? " " : ""}`,
  };
}

const NOTHING_HEARD = /contained no text|no speech|nothing was recorded/i;

/** The voice service didn't answer (502/503/504, a dropped connection, a timeout). */
const SERVICE_DOWN =
  /\b50[234]\b|bad gateway|service unavailable|gateway time-?out|fetch failed|network|timed? ?out|timeout|ECONNRESET|socket hang up/i;

/** Nothing worth sending again: the clip was silent or empty. */
export function isNothingHeard(message: string): boolean {
  return NOTHING_HEARD.test(message);
}

/**
 * The dictation error a person can act on (the gateway's own words otherwise).
 * `kept`: the recording is kept for Retry — the message says so (08.12: a 502
 * used to lose a long dictation).
 */
export function dictationErrorMessage(
  message: string,
  options?: { readonly kept?: boolean },
): string {
  if (NOTHING_HEARD.test(message)) return "Didn't hear anything — check microphone access";
  if (!options?.kept) return message;
  if (SERVICE_DOWN.test(message)) {
    return "Voice service didn't respond — recording kept, click Retry";
  }
  return `${message.replace(/[.\s]+$/, "")}. Recording kept — click Retry`;
}
