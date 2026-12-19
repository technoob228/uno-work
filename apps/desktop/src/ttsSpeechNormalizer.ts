/**
 * Pre-speech text normalization & streaming phrase chunker for Quick Bar TTS.
 *
 * Keeps mixed-language phrases (e.g. "запусти Claude Code") intact for
 * multilingual voice models, while turning URLs, file paths, code blocks,
 * Markdown formatting, and ISO dates into natural spoken text.
 *
 * @module ttsSpeechNormalizer
 */

const CYRILLIC_RE = /[А-Яа-яЁё]/;

const RU_MONTHS_GENITIVE = [
  "",
  "января",
  "февраля",
  "марта",
  "апреля",
  "мая",
  "июня",
  "июля",
  "августа",
  "сентября",
  "октября",
  "ноября",
  "декабря",
] as const;

const EN_MONTHS = [
  "",
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

function isMostlyRussian(text: string): boolean {
  return CYRILLIC_RE.test(text);
}

function ruPlural(n: number, one: string, few: string, many: string): string {
  const abs = Math.abs(Math.trunc(n)) % 100;
  const last = abs % 10;
  if (abs > 10 && abs < 20) return many;
  if (last === 1) return one;
  if (last >= 2 && last <= 4) return few;
  return many;
}

const RU_ONES_M = [
  "",
  "один",
  "два",
  "три",
  "четыре",
  "пять",
  "шесть",
  "семь",
  "восемь",
  "девять",
] as const;
const RU_ONES_F = [
  "",
  "одна",
  "две",
  "три",
  "четыре",
  "пять",
  "шесть",
  "семь",
  "восемь",
  "девять",
] as const;
const RU_TEENS = [
  "десять",
  "одиннадцать",
  "двенадцать",
  "тринадцать",
  "четырнадцать",
  "пятнадцать",
  "шестнадцать",
  "семнадцать",
  "восемнадцать",
  "девятнадцать",
] as const;
const RU_TENS = [
  "",
  "",
  "двадцать",
  "тридцать",
  "сорок",
  "пятьдесят",
  "шестьдесят",
  "семьдесят",
  "восемьдесят",
  "девяносто",
] as const;
const RU_HUNDREDS = [
  "",
  "сто",
  "двести",
  "триста",
  "четыреста",
  "пятьсот",
  "шестьсот",
  "семьсот",
  "восемьсот",
  "девятьсот",
] as const;

function ruUnderThousand(n: number, feminine: boolean): string {
  const parts: string[] = [];
  const h = Math.floor(n / 100);
  const rem = n % 100;
  if (h > 0) parts.push(RU_HUNDREDS[h]!);
  if (rem >= 10 && rem < 20) {
    parts.push(RU_TEENS[rem - 10]!);
  } else {
    const t = Math.floor(rem / 10);
    const o = rem % 10;
    if (t > 0) parts.push(RU_TENS[t]!);
    if (o > 0) parts.push((feminine ? RU_ONES_F : RU_ONES_M)[o]!);
  }
  return parts.join(" ");
}

/** Converts a non-negative integer (< 1,000,000) into Russian cardinal words. */
export function numberToRussianWords(n: number, feminine = false): string {
  if (!Number.isFinite(n) || n < 0 || n >= 1_000_000) return String(n);
  const intVal = Math.trunc(n);
  if (intVal === 0) return "ноль";
  const parts: string[] = [];
  const thousands = Math.floor(intVal / 1000);
  const rest = intVal % 1000;
  if (thousands > 0) {
    parts.push(ruUnderThousand(thousands, true));
    parts.push(ruPlural(thousands, "тысяча", "тысячи", "тысяч"));
  }
  if (rest > 0) {
    parts.push(ruUnderThousand(rest, feminine));
  }
  return parts.join(" ");
}

function shortFileName(rawPath: string): string {
  const cleaned = rawPath.replace(/[),.;:]+$/, "");
  const parts = cleaned.split("/").filter(Boolean);
  return parts.at(-1) ?? cleaned;
}

const COMMON_CODE_EXT_RE =
  /\b([A-Za-z0-9_-]{2,40})\.(md|tsx?|jsx?|json|ya?ml|toml|py|go|rs|sh|css|html|sql|txt|log|env)\b/gi;

/**
 * Normalizes LLM/Markdown output into clean, natural spoken prose.
 * Never splits mixed RU+EN sentences; replaces raw URLs, file paths, code
 * blocks, and commit hashes with crisp spoken placeholders; normalizes dates,
 * percents, currencies, and thousands-grouped numbers for the reply language.
 */
export function normalizeTextForSpeech(raw: string): string {
  if (!raw || !raw.trim()) return "";
  const ru = isMostlyRussian(raw);

  let text = raw;

  // 1. Replace fenced code blocks with a brief spoken placeholder instead of reading code syntax aloud.
  text = text.replace(/```[\s\S]*?```/g, ru ? " фрагмент кода. " : " code snippet. ");

  // 2. Markdown images → alt text (or drop if empty).
  text = text.replace(/!\[([^\]]*)\]\([^)]+\)/g, (_, alt: string) => alt.trim());

  // 3. Markdown links [label](url) → label only (never read the raw URL).
  text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, "$1");

  // 4. Bare URLs → concise spoken placeholder ("ссылка" / "link"), never raw URL syntax.
  text = text.replace(/https?:\/\/[^\s)<>]+/gi, ru ? "ссылка" : "link");

  // 5. Long Unix/macOS paths (/Users/.../file.ts or ~/uno-project/...) → short filename.
  text = text.replace(/(?:~|\/[A-Za-z0-9._-]+)(?:\/[A-Za-z0-9._-]+){2,}/g, (match) => {
    const file = shortFileName(match);
    return ru ? `файл ${file}` : `file ${file}`;
  });

  // 6. Inline code backticks → keep short identifiers, collapse complex code expressions.
  text = text.replace(/`([^`]+)`/g, (_m, inner: string) => {
    const trimmed = inner.trim();
    if (!trimmed) return "";
    if (trimmed.length > 48 || /[{}();=<>]{2,}|=>/.test(trimmed)) {
      return ru ? "фрагмент кода" : "code snippet";
    }
    return trimmed;
  });

  // 7. Strip UUIDs and git commit hashes (7–40 lowercase/uppercase hex tokens containing both digits and a–f).
  text = text.replace(
    /\(\s*[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\s*\)/gi,
    "",
  );
  text = text.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "");
  text = text.replace(/\(\s*(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{7,40}\s*\)/gi, "");
  text = text.replace(/\b(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b/gi, "");

  // 8. ISO dates (YYYY-MM-DD) → natural spoken date in the reply language.
  text = text.replace(
    /\b(20\d{2})-(\d{2})-(\d{2})\b/g,
    (_m, year: string, mon: string, day: string) => {
      const mIdx = Number.parseInt(mon, 10);
      const dNum = Number.parseInt(day, 10);
      if (mIdx >= 1 && mIdx <= 12 && dNum >= 1 && dNum <= 31) {
        return ru
          ? `${dNum} ${RU_MONTHS_GENITIVE[mIdx]} ${year} года`
          : `${EN_MONTHS[mIdx]} ${dNum}, ${year}`;
      }
      return `${day}.${mon}.${year}`;
    },
  );

  // 9. Thousands-separated numbers (e.g. "12 450") → spoken words in RU so TTS never drops "тысяч",
  //    or comma-grouped in EN ("12,450").
  text = text.replace(/\b(\d{1,3})(?:[\u00A0 ](\d{3}))+\b/g, (match) => {
    const digits = match.replace(/[\u00A0 ]/g, "");
    const value = Number.parseInt(digits, 10);
    if (ru && Number.isFinite(value) && value < 1_000_000) {
      return numberToRussianWords(value);
    }
    return digits;
  });

  // 10. Percentages ("15%", "3.5%") → spoken words/units in reply language.
  text = text.replace(/\b(\d+(?:[.,]\d+)?)\s*%/g, (_m, rawNum: string) => {
    if (!ru) return `${rawNum} percent`;
    if (rawNum.includes(".") || rawNum.includes(",")) {
      return `${rawNum.replace(".", ",")} процента`;
    }
    const n = Number.parseInt(rawNum, 10);
    const unit = ruPlural(n, "процент", "процента", "процентов");
    const words = n < 1_000_000 ? numberToRussianWords(n) : rawNum;
    return `${words} ${unit}`;
  });

  // 11. Currency symbols ("$50", "€20", "500₽") → spoken units in reply language.
  text = text.replace(/\$\s*(\d+(?:[.,]\d+)?)/g, (_m, rawNum: string) => {
    if (!ru) return `${rawNum} dollars`;
    const n = Number.parseInt(rawNum, 10);
    return `${rawNum} ${ruPlural(n, "доллар", "доллара", "долларов")}`;
  });
  text = text.replace(/€\s*(\d+(?:[.,]\d+)?)/g, (_m, rawNum: string) =>
    ru ? `${rawNum} евро` : `${rawNum} euros`,
  );
  text = text.replace(/(\d+(?:[.,]\d+)?)\s*₽/g, (_m, rawNum: string) => {
    if (!ru) return `${rawNum} rubles`;
    const n = Number.parseInt(rawNum, 10);
    return `${rawNum} ${ruPlural(n, "рубль", "рубля", "рублей")}`;
  });

  // 12. Common code/doc filename extensions ("README.md" → "README md") so voices don't slur the dot.
  text = text.replace(COMMON_CODE_EXT_RE, "$1 $2");

  // 13. Common math & arrow symbols.
  text = text.replace(/\s*→\s*/g, ", ");
  text = text.replace(/(\d)\s*[×x*]\s*(\d)/gi, ru ? "$1 на $2" : "$1 times $2");

  // 14. Strip Markdown headings, bold/italic markers, blockquotes, and bullet prefixes.
  text = text.replace(/^\s{0,3}#{1,6}\s+/gm, "");
  text = text.replace(/^\s*[-*•]\s+/gm, "");
  text = text.replace(/^\s*>\s?/gm, "");
  text = text.replace(/[*_~]{1,3}([^*_~]+)[*_~]{1,3}/g, "$1");

  // 15. Collapse whitespace & stray punctuation left by stripped hashes.
  return text
    .replace(/\s+([.,!?;:])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Splits incoming streaming LLM deltas into crisp spoken phrases so TTS can
 * start speaking from the very first sentence without waiting for generation
 * to complete.
 */
export class SpeechPhraseChunker {
  private buffer = "";
  private inCodeFence = false;
  private emittedAny = false;

  push(delta: string): string[] {
    if (!delta) return [];
    this.buffer += delta;
    const phrases: string[] = [];

    // Pause flushing while inside an incomplete fenced code block so it collapses cleanly once closed.
    const fenceMatches = this.buffer.match(/```/g);
    this.inCodeFence = Boolean(fenceMatches && fenceMatches.length % 2 === 1);
    if (this.inCodeFence) return [];

    while (true) {
      const sentenceIdx = this.findSplitIndex(this.buffer);
      if (sentenceIdx < 0) break;
      const rawChunk = this.buffer.slice(0, sentenceIdx).trim();
      this.buffer = this.buffer.slice(sentenceIdx).trimStart();
      const spoken = normalizeTextForSpeech(rawChunk);
      if (spoken.length > 0) {
        this.emittedAny = true;
        phrases.push(spoken);
      }
    }

    return phrases;
  }

  flush(): string | null {
    const remaining = this.buffer.trim();
    this.buffer = "";
    this.inCodeFence = false;
    if (!remaining) return null;
    const spoken = normalizeTextForSpeech(remaining);
    return spoken.length > 0 ? spoken : null;
  }

  private findSplitIndex(buf: string): number {
    // Prefer crisp sentence boundaries (. ! ? … followed by whitespace or newline).
    // Scan past tiny abbreviations (e.g. "т.") rather than giving up on the whole buffer.
    const minLen = this.emittedAny ? 6 : 4;
    const sentenceRe = /[.!?…](?:\s+|\n)/g;
    for (const match of buf.matchAll(sentenceRe)) {
      const endIdx = (match.index ?? 0) + match[0].length;
      if (buf.slice(0, endIdx).trim().length >= minLen) {
        return endIdx;
      }
    }
    // Line break boundary (e.g. step lists)
    const nlIdx = buf.indexOf("\n");
    if (nlIdx >= 12) {
      return nlIdx + 1;
    }
    // For very long first clause without a period, break cleanly at a comma/semicolon after ~90 chars
    if (buf.length >= 96) {
      const clauseMatch = buf.slice(0, 140).match(/^(.{45,}?[,;:])\s+/);
      if (clauseMatch && clauseMatch[0]) {
        return clauseMatch[0].length;
      }
    }
    return -1;
  }
}
