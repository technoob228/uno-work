/**
 * Live dictation as one text. The recognizer sends finished phrases and, for
 * the one being said, its words so far; around a phrase's end the same words
 * often come twice: a late "so far" after the finished phrase (other case, no
 * punctuation), a phrase that starts with the end of the previous one, or
 * everything heard so far again. Those repeats are left out here; what the
 * person really said twice ("да, да") stays.
 */

const wordsOf = (text: string) => text.split(/\s+/).filter((word) => word.length > 0);
const keyOf = (word: string) =>
  word
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[^\p{L}\p{N}]+/gu, "");

interface Heard {
  readonly words: string[];
  readonly keys: string[];
}

function heard(text: string): Heard {
  const words: string[] = [];
  const keys: string[] = [];
  for (const word of wordsOf(text)) {
    const key = keyOf(word);
    // A lone dash or dot belongs to the word before it.
    if (key.length === 0 && words.length > 0) words[words.length - 1] += ` ${word}`;
    else {
      words.push(word);
      keys.push(key);
    }
  }
  return { words, keys };
}

/** Fewer or shorter words than this can be said twice on purpose. */
const REPEAT_MIN_WORDS = 3;
const REPEAT_MIN_LETTERS = 10;
const canBeRepeat = (keys: readonly string[]) =>
  keys.length >= REPEAT_MIN_WORDS &&
  keys.join("").replace(/\p{N}+/gu, "").length >= REPEAT_MIN_LETTERS;

const sameAt = (keys: readonly string[], from: number, other: readonly string[]) =>
  other.every((key, index) => keys[from + index] === key);

/** How many words at the start of `next` are the end of `before` again. */
function repeatedStart(before: readonly string[], next: readonly string[]): number {
  for (let count = Math.min(before.length, next.length); count >= REPEAT_MIN_WORDS; count -= 1) {
    const start = next.slice(0, count);
    if (canBeRepeat(start) && sameAt(before, before.length - count, start)) return count;
  }
  return 0;
}

/** The words so far of a phrase that is finished already: they came late. */
function isLatePartial(last: readonly string[], partial: readonly string[]): boolean {
  if (partial.length === 0) return true;
  if (partial.length > last.length) return false;
  if (sameAt(last, last.length - partial.length, partial)) return true;
  if (partial.length < 2) return false;
  // Its last word may be cut short: «давай проверим длин».
  const cut = partial.length - 1;
  return sameAt(last, 0, partial.slice(0, cut)) && last[cut]!.startsWith(partial[cut]!);
}

/** The finished phrases and the words so far of the one being said, without repeats. */
export function joinHeardPhrases(phrases: readonly string[], partial = ""): string {
  const words: string[] = [];
  const keys: string[] = [];
  let last: readonly string[] = [];
  const add = (next: Heard) => {
    // Everything so far once more, and on: the longer version takes its place.
    const everything =
      canBeRepeat(keys) && next.keys.length > keys.length && sameAt(next.keys, 0, keys);
    if (everything) {
      words.length = 0;
      keys.length = 0;
    }
    const skip = repeatedStart(keys, next.keys);
    words.push(...next.words.slice(skip));
    keys.push(...next.keys.slice(skip));
  };
  for (const phrase of phrases) {
    const next = heard(phrase);
    if (next.words.length === 0) continue;
    add(next);
    last = next.keys;
  }
  const soFar = heard(partial);
  if (soFar.words.length > 0 && !(last.length > 0 && isLatePartial(last, soFar.keys))) add(soFar);
  return words.join(" ");
}
