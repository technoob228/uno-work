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

/** Tracks the provisional slice of text written into a composer during live dictation. */
export interface DictationLiveAnchor {
  readonly owner: string;
  readonly start: number;
  readonly end: number;
  readonly lastInsertion: string;
}

export type DictationLiveUpdate =
  | {
      readonly kind: "replace";
      readonly start: number;
      readonly end: number;
      readonly insertion: string;
      readonly nextAnchor: DictationLiveAnchor;
    }
  | { readonly kind: "elsewhere" }
  | { readonly kind: "noop" };

/** Combine committed live segments with the current in-progress partial text. */
export function joinDictationSegments(
  committedSegments: readonly string[],
  partial: string,
): string {
  const parts: string[] = [];
  for (const seg of committedSegments) {
    const trimmed = seg.trim();
    if (trimmed.length > 0) parts.push(trimmed);
  }
  const trimmedPartial = partial.trim();
  if (trimmedPartial.length > 0) {
    const last = parts[parts.length - 1];
    if (last === undefined || !last.endsWith(trimmedPartial)) {
      parts.push(trimmedPartial);
    }
  }
  return parts.join(" ");
}

/**
 * Compute an in-place replacement for live streaming dictation while respecting
 * composer ownership (never writes into another chat) and surrounding spacing.
 */
export function resolveLiveDictationUpdate(
  anchor: DictationLiveAnchor | null,
  current: DictationDraft | null,
  transcript: string,
): DictationLiveUpdate {
  if (!current || (anchor && anchor.owner !== current.owner)) {
    return { kind: "elsewhere" };
  }
  const words = transcript.trim();
  const anchorIntact =
    anchor !== null &&
    anchor.start <= anchor.end &&
    anchor.end <= current.text.length &&
    current.text.slice(anchor.start, anchor.end) === anchor.lastInsertion;

  if (anchorIntact) {
    if (words.length === 0) {
      if (anchor.lastInsertion.length === 0) return { kind: "noop" };
      return {
        kind: "replace",
        start: anchor.start,
        end: anchor.end,
        insertion: "",
        nextAnchor: {
          owner: anchor.owner,
          start: anchor.start,
          end: anchor.start,
          lastInsertion: "",
        },
      };
    }
    const before = current.text[anchor.start - 1];
    const after = current.text[anchor.end];
    const insertion = `${needsSpace(before) ? " " : ""}${words}${needsSpace(after) ? " " : ""}`;
    if (insertion === anchor.lastInsertion) return { kind: "noop" };
    return {
      kind: "replace",
      start: anchor.start,
      end: anchor.end,
      insertion,
      nextAnchor: {
        owner: anchor.owner,
        start: anchor.start,
        end: anchor.start + insertion.length,
        lastInsertion: insertion,
      },
    };
  }

  if (words.length === 0) return { kind: "noop" };
  const at = Math.max(0, Math.min(current.cursor, current.text.length));
  const before = current.text[at - 1];
  const after = current.text[at];
  const insertion = `${needsSpace(before) ? " " : ""}${words}${needsSpace(after) ? " " : ""}`;
  return {
    kind: "replace",
    start: at,
    end: at,
    insertion,
    nextAnchor: {
      owner: current.owner,
      start: at,
      end: at + insertion.length,
      lastInsertion: insertion,
    },
  };
}

/** Roll back provisional live text when dictation is cancelled or ends empty. */
export function resolveLiveDictationRevert(
  anchor: DictationLiveAnchor | null,
  current: DictationDraft | null,
):
  | { readonly kind: "revert"; readonly start: number; readonly end: number }
  | { readonly kind: "noop" } {
  if (
    anchor &&
    current &&
    anchor.owner === current.owner &&
    anchor.lastInsertion.length > 0 &&
    anchor.end <= current.text.length &&
    current.text.slice(anchor.start, anchor.end) === anchor.lastInsertion
  ) {
    return { kind: "revert", start: anchor.start, end: anchor.end };
  }
  return { kind: "noop" };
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
