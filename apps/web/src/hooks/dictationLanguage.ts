/**
 * dictationLanguage — the language hint sent with every dictation take.
 *
 * Speech models guess worse on short phrases without a hint. We remember the
 * script of the last few transcripts (Cyrillic → "ru", Latin → "en") and fall
 * back to the app/OS locale; mixed or unknown → no hint (the model detects).
 *
 * @module hooks/dictationLanguage
 */

const STORAGE_KEY = "uno-work:dictation:recent-langs";
const KEEP = 6;

export type DictationLang = "ru" | "en";

export function detectTranscriptLang(text: string): DictationLang | null {
  const cyr = (text.match(/[а-яё]/gi) ?? []).length;
  const lat = (text.match(/[a-z]/gi) ?? []).length;
  if (cyr === 0 && lat === 0) return null;
  return cyr >= lat ? "ru" : "en";
}

function readRecent(): DictationLang[] {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "[]") as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((v): v is DictationLang => v === "ru" || v === "en").slice(-KEEP)
      : [];
  } catch {
    return [];
  }
}

/** Remember what was just said so the next take gets the right hint. */
export function rememberDictationLanguage(text: string): void {
  const lang = detectTranscriptLang(text);
  if (!lang || typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify([...readRecent(), lang].slice(-KEEP)));
  } catch {
    // ignore storage errors
  }
}

/**
 * "ru" / "en" when recent takes or the locale make it clear, otherwise
 * `undefined` (automatic detection).
 */
export function resolveDictationLanguageHint(input?: {
  readonly recent?: readonly DictationLang[];
  readonly locales?: readonly string[];
}): DictationLang | undefined {
  const recent =
    input?.recent ?? (typeof window !== "undefined" ? readRecent() : ([] as DictationLang[]));
  const lastThree = recent.slice(-3);
  if (lastThree.length >= 2) {
    const ru = lastThree.filter((l) => l === "ru").length;
    const en = lastThree.length - ru;
    if (ru >= 2) return "ru";
    if (en >= 2) return "en";
  }
  const locales =
    input?.locales ??
    (typeof navigator !== "undefined" ? [...(navigator.languages ?? []), navigator.language] : []);
  for (const locale of locales) {
    const primary = locale?.toLowerCase().split(/[-_]/)[0];
    if (primary === "ru" || primary === "uk" || primary === "be") return "ru";
    if (primary === "en") return recent.includes("ru") ? undefined : "en";
  }
  return undefined;
}
