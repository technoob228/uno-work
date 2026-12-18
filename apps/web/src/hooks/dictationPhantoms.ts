/**
 * Speech-to-text models invent a few stock lines on silence or noise
 * ("Продолжение следует…", "Thanks for watching!"): subtitles they were trained
 * on. Until the live brain moves to Scribe everywhere (stage 2), they never
 * reach the brain or the screen: whole sentences that are only such a line
 * are dropped; if nothing is left, the take heard nothing.
 *
 * @module hooks/dictationPhantoms
 */

const PHANTOM_LINES: readonly RegExp[] = [
  /^продолжение следует$/,
  /^спасибо за просмотр$/,
  /^благодарю за просмотр$/,
  /^подписывайтесь на (?:наш )?канал$/,
  /^ставьте лайки?(?: и подписывайтесь(?: на канал)?)?$/,
  /^субтитры (?:сделал|создавал|делал|подготовил)[\p{L}\s.-]*$/u,
  /^редактор субтитров[\p{L}\s.-]*$/u,
  /^корректор[\p{L}\s.-]*$/u,
  /^thanks? (?:you )?for watching$/,
  /^please subscribe(?: to (?:my|our|the) channel)?$/,
  /^subtitles? by[\p{L}\s.-]*$/u,
  /^to be continued$/,
];

function normalize(sentence: string): string {
  return sentence
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[«»"“”„'`!?.…,:;()[\]—–-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function isPhantomSentence(sentence: string): boolean {
  const key = normalize(sentence);
  return key.length > 0 && PHANTOM_LINES.some((line) => line.test(key));
}

/** The text without sentences that are only a stock silence line. */
export function stripPhantomLines(text: string): string {
  if (!text.trim()) return "";
  const sentences = text.match(/[^.!?…]+(?:[.!?…]+["»”)]*|$)/gu) ?? [text];
  const kept = sentences.filter((sentence) => !isPhantomSentence(sentence));
  if (kept.length === sentences.length) return text;
  return kept.join("").replace(/\s+/g, " ").trim();
}
