/**
 * Speech-to-text models invent a few stock lines on silence or noise
 * ("Продолжение следует…", "Thanks for watching!"): subtitles they were trained
 * on. A take that is nothing but such lines heard nothing: it never reaches the
 * brain or the screen. A take with any real words is kept whole — "Корректор
 * нашёл три ошибки" or "Subtitles by default are off" are speech.
 *
 * @module hooks/dictationPhantoms
 */

/** A stock line, whole; a credit line may carry one or two name words. */
const PHANTOM_LINES: readonly RegExp[] = [
  /^продолжение следует$/,
  /^спасибо за просмотр$/,
  /^благодарю за просмотр$/,
  /^подписывайтесь на (?:наш )?канал$/,
  /^ставьте лайки?(?: и подписывайтесь(?: на канал)?)?$/,
  /^субтитры (?:сделал|создавал|делал|подготовил)(?: [\p{L}\p{N}_-]+){1,2}$/u,
  /^редактор субтитров(?: [\p{L}\p{N}_-]+){1,2}$/u,
  /^корректор(?: [\p{L}\p{N}_-]+){1,2}$/u,
  /^thanks? (?:you )?for watching$/,
  /^please subscribe(?: to (?:my|our|the) channel)?$/,
  /^subtitles by(?: [\p{L}\p{N}_-]+){1,2}$/u,
  /^to be continued$/,
];

function normalize(sentence: string): string {
  return sentence
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[«»"“”„'`!?.…,:;()[\]—–]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function isPhantomSentence(sentence: string): boolean {
  const key = normalize(sentence);
  return key.length > 0 && PHANTOM_LINES.some((line) => line.test(key));
}

/** "" when the whole take is stock silence lines; otherwise the take, untouched. */
export function stripPhantomLines(text: string): string {
  if (!text.trim()) return "";
  if (isPhantomSentence(text)) return "";
  // "Субтитры сделал А. Егорова" has a dot inside the name: split only where a sentence ends.
  const sentences = text.match(/[^.!?…]+(?:[.!?…]+["»”)]*|$)/gu) ?? [text];
  return sentences.every((sentence) => !sentence.trim() || isPhantomSentence(sentence))
    ? ""
    : text;
}
