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

function isMostlyRussian(text: string): boolean {
  return CYRILLIC_RE.test(text);
}

function shortDomainFromUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return parsed.hostname.replace(/^www\./i, "");
  } catch {
    return rawUrl.replace(/^https?:\/\//i, "").split("/")[0] ?? rawUrl;
  }
}

function shortFileName(rawPath: string): string {
  const cleaned = rawPath.replace(/[),.;:]+$/, "");
  const parts = cleaned.split("/").filter(Boolean);
  return parts.at(-1) ?? cleaned;
}

/**
 * Normalizes LLM/Markdown output into clean, natural spoken prose.
 * Never splits mixed RU+EN sentences; strips raw URLs, code blocks, and long paths.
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

  // 4. Bare URLs → speak only the domain (e.g. "mail.google.com"), never "https colon slash slash...".
  text = text.replace(/https?:\/\/[^\s)<>]+/gi, (match) => shortDomainFromUrl(match));

  // 5. Long Unix/macOS paths (/Users/.../file.ts or ~/uno-project/...) → short filename.
  text = text.replace(/(?:~|\/[A-Za-z0-9._-]+)(?:\/[A-Za-z0-9._-]+){2,}/g, (match) => {
    const file = shortFileName(match);
    return ru ? `файл ${file}` : `file ${file}`;
  });

  // 6. Inline code backticks → keep short identifiers, drop punctuation noise.
  text = text.replace(/`([^`]+)`/g, "$1");

  // 7. ISO dates (YYYY-MM-DD) → spoken DD.MM.YYYY (more natural for both RU and EN TTS).
  text = text.replace(/\b(20\d{2})-(\d{2})-(\d{2})\b/g, "$3.$2.$1");

  // 8. Common math & arrow symbols.
  text = text.replace(/\s*→\s*/g, ", ");
  text = text.replace(/(\d)\s*[×x*]\s*(\d)/gi, ru ? "$1 на $2" : "$1 times $2");

  // 9. Strip Markdown headings, bold/italic markers, blockquotes, and bullet prefixes.
  text = text.replace(/^\s{0,3}#{1,6}\s+/gm, "");
  text = text.replace(/^\s*[-*•]\s+/gm, "");
  text = text.replace(/^\s*>\s?/gm, "");
  text = text.replace(/[*_~]{1,3}([^*_~]+)[*_~]{1,3}/g, "$1");

  // 10. Collapse whitespace & trailing artifacts.
  return text.replace(/\s+/g, " ").trim();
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
    // Prefer crisp sentence boundaries (. ! ? followed by space or newline)
    const sentenceMatch = buf.match(/^(.*?[.!?…])(?:\s+|\n)/);
    if (sentenceMatch && sentenceMatch[1] && sentenceMatch[1].trim().length >= (this.emittedAny ? 10 : 8)) {
      return sentenceMatch[0].length;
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
