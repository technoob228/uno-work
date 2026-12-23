/**
 * A message with words read on the person's own computer: the engine keeps them
 * in `private`, and `text` holds only a note. Everything that reads `text`
 * (history, the quick bar's brain, notifications, storage) has just the note;
 * the words themselves are shown by `PersonalText` and nothing else.
 *
 * Words shown once are remembered on this device as hashes, so a message that
 * says them again is sent as personal too. The engine checks it once more.
 *
 * @module uno2/personalMessage
 */
import { extractQuotes } from "../lib/chatQuotes";
import { ownStorage } from "./ownStorage";
import type { BotMessage } from "./types";

/** What stands for a personal reply outside its own message: the folded chat, the journal. */
export const PERSONAL_PLACEHOLDER = "Personal reply in the chat";

/** In `ui_can`: this app shows `private.text`, as plain text. */
export const PERSONAL_REPLY = "personal_reply";

type Words = Pick<BotMessage, "text" | "private">;

/** What the person sees as this message. Never for storage, a model or a notice. */
export const seenText = (message: Words): string => message.private?.text ?? message.text;

const KEY = "uno2:personal-marks";
const RUN = 5;
const MAX_MARKS = 8_000;
const HIDDEN = /[\p{Cf}\p{Variation_Selector}]/gu;

const plain = (text: string) => text.normalize("NFKC").replace(HIDDEN, "").toLowerCase();
const wordsOf = (text: string) => plain(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
/** Keys, order numbers, links with a code: one such word is enough. */
const rareOf = (text: string) =>
  plain(text)
    .split(/[\s"'`«»“”()<>[\]{},;]+/u)
    .map((word) => word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ""))
    .filter((word) => word.length >= 12 && /\p{L}/u.test(word) && /\d.*\d.*\d/.test(word));

function hash(text: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    a = Math.imul(a ^ code, 2_654_435_761);
    b = Math.imul(b ^ code, 1_597_334_677);
  }
  a = Math.imul(a ^ (a >>> 16), 2_246_822_507) ^ Math.imul(b ^ (b >>> 13), 3_266_489_909);
  b = Math.imul(b ^ (b >>> 16), 2_246_822_507) ^ Math.imul(a ^ (a >>> 13), 3_266_489_909);
  return (4_294_967_296 * (2_097_151 & b) + (a >>> 0)).toString(36);
}

const runs = (words: readonly string[], size: number) =>
  words
    .slice(0, Math.max(0, words.length - size + 1))
    .map((_word, index) => hash(words.slice(index, index + size).join(" ")));

const marksOf = (text: string): readonly string[] => {
  const words = wordsOf(text);
  const whole = words.join("");
  // A short answer is known only by a number in it: "No chats today" must not make the next request personal.
  const short = whole.length >= (words.length > 1 ? 12 : 6) && /\d/.test(whole);
  const said = words.length >= RUN ? runs(words, RUN) : short ? runs(words, words.length) : [];
  return [...said, ...rareOf(text).map(hash)];
};

function readMarks(): readonly string[] {
  try {
    const raw: unknown = JSON.parse(ownStorage()?.getItem(KEY) ?? "[]");
    return Array.isArray(raw) ? raw.filter((mark) => typeof mark === "string") : [];
  } catch {
    return [];
  }
}

/** Personal words are on screen: from here they can be copied or quoted. */
export function rememberPersonal(text: string): void {
  const before = readMarks();
  const known = new Set(before);
  const fresh = [...new Set(marksOf(text))].filter((mark) => !known.has(mark));
  if (fresh.length === 0) return;
  try {
    ownStorage()?.setItem(KEY, JSON.stringify([...fresh, ...before].slice(0, MAX_MARKS)));
  } catch {
    // No room or no storage: the engine still knows them.
  }
}

/** Does a message to be sent say personal words again? */
export function repeatsPersonal(text: string, messages: readonly Words[] = []): boolean {
  const { text: own, quotes } = extractQuotes(text);
  // A quote may be one word: look for it where it was taken from.
  const seen = messages.flatMap((message) =>
    message.private ? [wordsOf(message.private.text).join(" ")] : [],
  );
  if (
    quotes.some((quote) => {
      const passage = wordsOf(quote.text).join(" ");
      return passage !== "" && seen.some((words) => words.includes(passage));
    })
  ) {
    return true;
  }
  const marks = new Set(readMarks());
  if (marks.size === 0) return false;
  return [own, ...quotes.flatMap((quote) => [quote.text, quote.comment])].some((part) => {
    const words = wordsOf(part);
    const said = Array.from({ length: RUN }, (_item, index) => runs(words, index + 1)).flat();
    return [...said, ...rareOf(part).map(hash)].some((mark) => marks.has(mark));
  });
}

export interface PersonalPart {
  readonly text: string;
  /** The whole address, as a browser would open it. */
  readonly href?: string;
}

/** Signs that hide or turn around what is written next to them. */
const DISGUISE = /[\u00ad\u061c\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g;
const ADDRESS = /https?:\/\/[^\s<>"'`«»“”]+/gi;

/** The same words without them. */
export const undisguised = (text: string): string => text.replace(DISGUISE, "");

/** Plain text with web addresses told apart; an address reads the way it opens. */
export function personalParts(text: string): readonly PersonalPart[] {
  const clean = undisguised(text);
  const parts: PersonalPart[] = [];
  let from = 0;
  for (const match of clean.matchAll(ADDRESS)) {
    const raw = match[0].replace(/[).,;:!?\]}*_]+$/, "");
    let href: string;
    try {
      href = new URL(raw).href;
    } catch {
      continue;
    }
    if (match.index > from) parts.push({ text: clean.slice(from, match.index) });
    parts.push({ text: href, href });
    from = match.index + raw.length;
  }
  if (from < clean.length) parts.push({ text: clean.slice(from) });
  return parts;
}
