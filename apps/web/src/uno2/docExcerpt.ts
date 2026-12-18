/**
 * A doc's one-line excerpt as plain text. The bot service cuts it from a
 * doc's HTML, so it can carry entities ("Git &amp; agent activity") that the
 * panel and Files would otherwise print as is (night QA 18.12). Decoded only
 * where an excerpt is shown as a line of text, never in the doc's content.
 *
 * @module uno2/docExcerpt
 */

const NAMED: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  laquo: "«",
  raquo: "»",
};

/** Decode the HTML entities a stripped excerpt may still hold; unknown ones stay as they are. */
export function decodeExcerptEntities(text: string): string;
export function decodeExcerptEntities(text: string | undefined): string | undefined;
export function decodeExcerptEntities(text: string | undefined): string | undefined {
  if (!text || !text.includes("&")) return text;
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
    if (body[0] === "#") {
      const code =
        body[1] === "x" || body[1] === "X"
          ? Number.parseInt(body.slice(2), 16)
          : Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : whole;
    }
    return NAMED[body.toLowerCase()] ?? whole;
  });
}
