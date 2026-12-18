/**
 * Which files open in the IDE-grade code editor (CodeMirror, lazy chunk) and
 * which keep the plain writing surface. Pure and tiny: the Files openers and
 * the right panel import it without pulling the editor into the main bundle.
 *
 * - Code, config, markup and logs edit as code: line numbers, highlighting,
 *   brackets, ⌘F find and replace.
 * - Prose text (`.txt`, `.text`, `.rtf`) stays a calm sans-serif page.
 * - A file with a minified line (> 2,000 chars) or over 5 MB keeps the plain
 *   textarea (Files) or the view-only guard (panel): smooth beats colourful.
 *
 * @module components/codeEditor/codeEditorPolicy
 */
import { analyzeCodeForHighlight } from "../../lib/codeHighlighter";

/** Above this the editor falls back to the plain surface (the panel shows ≤ 5 MB anyway). */
export const CODE_EDITOR_MAX_CHARS = 5 * 1024 * 1024;

const PROSE_TEXT_NAME = /\.(txt|text|rtf)$/i;

/** `.txt` notes read and write like a page, not like code. */
export function isProseTextFileName(name: string): boolean {
  return PROSE_TEXT_NAME.test(name);
}

/** Whether the content is small and line-shaped enough for the code editor. */
export function codeEditorFits(content: string): boolean {
  if (content.length > CODE_EDITOR_MAX_CHARS) return false;
  return analyzeCodeForHighlight(content).reason !== "minified-line";
}

/** Files app kinds (`fileTypes.ts`) that edit as code. */
export function filesKindEditsAsCode(kind: string, name: string): boolean {
  if (kind === "code" || kind === "html") return true;
  return kind === "text" && !isProseTextFileName(name);
}

/** Right panel kinds (`PreviewFileKind`) whose computer files edit as code. */
export function previewKindEditsAsCode(kind: string, name: string): boolean {
  if (kind === "json" || kind === "unknown") return true;
  return kind === "text" && !isProseTextFileName(name);
}

/**
 * A computer file in the panel that edits as code has nothing to toggle: the
 * editor already highlights, so the "Highlighted view" switch goes away.
 */
export function previewFileHasCodeEditor(file: {
  readonly kind: string;
  readonly name: string;
  readonly path?: string | null | undefined;
}): boolean {
  return Boolean(file.path) && previewKindEditsAsCode(file.kind, file.name);
}
