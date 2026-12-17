/**
 * Small text facts the code editor needs before it shows a file: which line
 * ending the file uses (so a save never rewrites every CRLF), how it indents
 * (Tab inserts the same), and the smallest change between two versions (a
 * disk reload keeps the cursor, scroll and undo where they were).
 *
 * Pure, no CodeMirror: unit-tested in Node.
 *
 * @module components/codeEditor/codeEditorText
 */

/** How many leading lines are enough to tell the file's habits. */
const SAMPLE_LINES = 400;

/** `"\r\n"` when the file uses Windows line endings, else `"\n"`. */
export function detectLineSeparator(text: string): "\n" | "\r\n" {
  const lf = text.indexOf("\n");
  if (lf <= 0) return "\n";
  return text.charCodeAt(lf - 1) === 13 ? "\r\n" : "\n";
}

/** The file's indent: a tab, or 2 / 4 spaces (2 when nothing tells). */
export function detectIndentUnit(text: string): "\t" | "  " | "    " {
  let tabs = 0;
  let spaces = 0;
  let notByFour = 0;
  let lineStart = 0;
  for (let line = 0; line < SAMPLE_LINES && lineStart < text.length; line += 1) {
    const next = text.indexOf("\n", lineStart);
    const end = next === -1 ? text.length : next;
    const first = text.charCodeAt(lineStart);
    if (first === 9) {
      tabs += 1;
    } else if (first === 32) {
      let width = 0;
      while (lineStart + width < end && text.charCodeAt(lineStart + width) === 32) width += 1;
      // A lone space continues a block comment (` * text`), it says nothing.
      if (width >= 2 && lineStart + width < end) {
        spaces += 1;
        if (width % 4 !== 0) notByFour += 1;
      }
    }
    if (next === -1) break;
    lineStart = next + 1;
  }
  if (tabs > spaces) return "\t";
  if (spaces > 0 && notByFour === 0) return "    ";
  return "  ";
}

/**
 * The one replacement that turns `prev` into `next` (common start and end
 * kept), or null when they are equal.
 */
export function minimalReplace(
  prev: string,
  next: string,
): { readonly from: number; readonly to: number; readonly insert: string } | null {
  if (prev === next) return null;
  const shorter = Math.min(prev.length, next.length);
  let start = 0;
  while (start < shorter && prev.charCodeAt(start) === next.charCodeAt(start)) start += 1;
  let endPrev = prev.length;
  let endNext = next.length;
  while (
    endPrev > start &&
    endNext > start &&
    prev.charCodeAt(endPrev - 1) === next.charCodeAt(endNext - 1)
  ) {
    endPrev -= 1;
    endNext -= 1;
  }
  return { from: start, to: endPrev, insert: next.slice(start, endNext) };
}
