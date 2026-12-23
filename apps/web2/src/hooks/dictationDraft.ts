/**
 * Dictation's two decisions that need no microphone: where a finished
 * transcript goes, and what an error says to the person.
 */

/** Text the person typed while transcription ran is never replaced. */
export interface DictationDraft {
  /** Which composer the words were for (a draft id / thread key / "home"). */
  readonly owner: string;
  readonly text: string;
  /** Caret position (a collapsed selection) in `text`, counted in its characters. */
  readonly cursor: number;
}

export type DictationInsert =
  /** Insert `insertion` at `at` in the current text (spaces included). */
  | { readonly kind: "insert"; readonly at: number; readonly insertion: string }
  /** The composer now shows another chat: don't put the words there. */
  | { readonly kind: "elsewhere" }
  | { readonly kind: "empty" };

const needsSpace = (char: string | undefined) => char !== undefined && !/\s/.test(char);
const needsSpaceBefore = (char: string | undefined) => needsSpace(char) && !/[.,!?;:)]/.test(char!);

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
    insertion: `${needsSpace(before) ? " " : ""}${words}${needsSpaceBefore(after) ? " " : ""}`,
  };
}

/** Tracks the provisional slice of text written into a composer during live dictation. */
export interface DictationLiveAnchor {
  readonly owner: string;
  readonly start: number;
  readonly end: number;
  readonly lastInsertion: string;
  /** The whole box right after the last write: tells what the person changed since. */
  readonly text: string;
  /** Everything heard so far, as of the last write. */
  readonly transcript: string;
  /** The part of the transcript the person has edited or sent: theirs, never written again. */
  readonly settled: string;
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

/** Where live words will go: the caret the recording started at. */
export function startLiveDictation(captured: DictationDraft | null): DictationLiveAnchor | null {
  if (!captured) return null;
  const at = Math.max(0, Math.min(captured.cursor, captured.text.length));
  return {
    owner: captured.owner,
    start: at,
    end: at,
    lastInsertion: "",
    text: captured.text,
    transcript: "",
    settled: "",
  };
}

const CJK = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;
const FULLWIDTH_PUNCTUATION: Readonly<Record<string, string>> = {
  "，": ",",
  "、": ",",
  "。": ".",
  "！": "!",
  "？": "?",
  "：": ":",
  "；": ";",
};

/**
 * The live model sometimes puts Chinese punctuation into Russian and English
 * speech ("walk，  no one's back"). Text that really is Chinese, Japanese or
 * Korean keeps its own.
 */
export function tidyDictationText(text: string): string {
  if (CJK.test(text)) return text;
  return text
    .replace(
      /\s*([，、。！？：；])\s*/g,
      (_, mark: string) => `${FULLWIDTH_PUNCTUATION[mark] ?? mark} `,
    )
    .trim();
}

/**
 * Where the provisional words are in the box now. The person may have typed
 * before or after them; null when they changed the words themselves.
 */
function locateLiveInsertion(anchor: DictationLiveAnchor, text: string): number | null {
  if (text === anchor.text) return anchor.start;
  if (text.endsWith(anchor.text.slice(anchor.start))) {
    return text.length - (anchor.text.length - anchor.start);
  }
  if (text.startsWith(anchor.text.slice(0, anchor.end))) return anchor.start;
  if (anchor.lastInsertion.trim().length === 0) return null;
  const first = text.indexOf(anchor.lastInsertion);
  return first >= 0 && first === text.lastIndexOf(anchor.lastInsertion) ? first : null;
}

const wordsOf = (text: string) => text.split(/\s+/).filter((word) => word.length > 0);
const wordKey = (word: string) => word.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
/** The model still rewrites the last few words of a phrase; the ones before them stay. */
const REVISED_TAIL_WORDS = 3;

/** What was heard after the words the person already took over. */
function wordsAfterSettled(settled: string, transcript: string): string {
  if (settled.length === 0) return transcript;
  const taken = wordsOf(settled);
  const heard = wordsOf(transcript);
  let common = 0;
  while (
    common < taken.length &&
    common < heard.length &&
    wordKey(taken[common]!) === wordKey(heard[common]!)
  ) {
    common += 1;
  }
  return heard.slice(Math.max(common, taken.length - REVISED_TAIL_WORDS)).join(" ");
}

/**
 * Compute an in-place replacement for live streaming dictation while respecting
 * composer ownership (never writes into another chat) and surrounding spacing.
 *
 * `transcript` is everything heard so far, so it is only ever written over its
 * own earlier version. When that version can't be found (the person edited the
 * words or sent the message), only what was heard since is added, at the end.
 */
export function resolveLiveDictationUpdate(
  anchor: DictationLiveAnchor | null,
  current: DictationDraft | null,
  transcript: string,
): DictationLiveUpdate {
  if (!current || (anchor && anchor.owner !== current.owner)) {
    return { kind: "elsewhere" };
  }
  const base = anchor ?? startLiveDictation(current)!;
  const heard = transcript.trim();
  const located = locateLiveInsertion(base, current.text);
  const lost = located === null;
  const settled = lost ? base.transcript : base.settled;
  const start = located ?? current.text.length;
  const end = lost ? start : start + base.lastInsertion.length;
  const shown = lost ? "" : base.lastInsertion;

  const words = wordsAfterSettled(settled, heard);
  const before = current.text[start - 1];
  const after = current.text[end];
  const insertion =
    words.length === 0
      ? ""
      : `${needsSpace(before) ? " " : ""}${words}${needsSpaceBefore(after) ? " " : ""}`;
  if (insertion === shown) return { kind: "noop" };
  return {
    kind: "replace",
    start,
    end,
    insertion,
    nextAnchor: {
      owner: base.owner,
      start,
      end: start + insertion.length,
      lastInsertion: insertion,
      text: current.text.slice(0, start) + insertion + current.text.slice(end),
      transcript: heard,
      settled,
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
  if (!anchor || !current || anchor.owner !== current.owner || anchor.lastInsertion.length === 0) {
    return { kind: "noop" };
  }
  const start = locateLiveInsertion(anchor, current.text);
  return start === null
    ? { kind: "noop" }
    : { kind: "revert", start, end: start + anchor.lastInsertion.length };
}

const NOTHING_HEARD = /contained no text|no speech|nothing was recorded/i;

/** The voice service didn't answer (502/503/504, a dropped connection, a timeout). */
const SERVICE_DOWN =
  /\b50[234]\b|bad gateway|service unavailable|gateway time-?out|fetch failed|network|timed? ?out|timeout|ECONNRESET|socket hang up/i;

/** Nothing worth sending again: the clip was silent or empty. */
export function isNothingHeard(message: string): boolean {
  return NOTHING_HEARD.test(message);
}

/** The system refused the microphone: the only take error that asks for the permission. */
export const MIC_DENIED_MESSAGE = "Microphone access was denied.";

/** Not a word match: "Didn't hear anything — check microphone access" is silence, not a refusal. */
export function isMicDenied(message: string): boolean {
  return message === MIC_DENIED_MESSAGE;
}

/** The live words stopped halfway and the recording couldn't be heard whole: some are missing. */
export const PART_HEARD_MESSAGE =
  "Only part of it was heard. Recording kept, click Retry to hear it whole";

/**
 * The dictation error a person can act on (the gateway's own words otherwise).
 * `kept`: the recording is kept for Retry — the message says so (08.12: a 502
 * used to lose a long dictation).
 * `sound`: the microphone gave sound, so it works and there is no access to check.
 */
export function dictationErrorMessage(
  message: string,
  options?: { readonly kept?: boolean; readonly sound?: boolean },
): string {
  if (NOTHING_HEARD.test(message)) {
    return options?.sound
      ? "Didn't catch any words. Try again"
      : "Didn't hear anything — check microphone access";
  }
  if (!options?.kept) return message;
  if (SERVICE_DOWN.test(message)) {
    return "Voice service didn't respond — recording kept, click Retry";
  }
  return `${message.replace(/[.\s]+$/, "")}. Recording kept — click Retry`;
}
