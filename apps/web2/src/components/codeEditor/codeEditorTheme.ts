/**
 * The code editor's look, light and dark: the chrome follows the app's own
 * tokens (`--background`, `--border`, `--primary`…), so an accent or theme
 * change recolours it without a reload; token colours are a calm IDE palette
 * tuned for each theme.
 *
 * Part of the editor's lazy chunk — never import from always-loaded code.
 *
 * @module components/codeEditor/codeEditorTheme
 */
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";

const MONO_FONT =
  '"SF Mono", "SFMono-Regular", ui-monospace, Menlo, Consolas, "Liberation Mono", monospace';

interface Palette {
  readonly keyword: string;
  readonly string: string;
  readonly comment: string;
  readonly number: string;
  readonly fn: string;
  readonly type: string;
  readonly property: string;
  readonly tag: string;
  readonly attribute: string;
  readonly regexp: string;
  readonly heading: string;
  readonly invalid: string;
  readonly inserted: string;
  readonly deleted: string;
}

const LIGHT: Palette = {
  keyword: "#cf222e",
  string: "#0a3069",
  comment: "#6e7781",
  number: "#0550ae",
  fn: "#8250df",
  type: "#953800",
  property: "#0550ae",
  tag: "#116329",
  attribute: "#0550ae",
  regexp: "#116329",
  heading: "#0550ae",
  invalid: "#82071e",
  inserted: "#116329",
  deleted: "#82071e",
};

const DARK: Palette = {
  keyword: "#ff7b72",
  string: "#a5d6ff",
  comment: "#8b949e",
  number: "#79c0ff",
  fn: "#d2a8ff",
  type: "#ffa657",
  property: "#79c0ff",
  tag: "#7ee787",
  attribute: "#79c0ff",
  regexp: "#7ee787",
  heading: "#79c0ff",
  invalid: "#ffa198",
  inserted: "#7ee787",
  deleted: "#ffa198",
};

function highlightStyle(p: Palette): HighlightStyle {
  return HighlightStyle.define([
    { tag: [t.keyword, t.operatorKeyword, t.modifier, t.controlKeyword], color: p.keyword },
    { tag: [t.definitionKeyword, t.moduleKeyword, t.self, t.null, t.bool], color: p.keyword },
    { tag: [t.string, t.special(t.string), t.character, t.docString], color: p.string },
    { tag: [t.regexp, t.escape], color: p.regexp },
    { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: p.comment },
    { tag: t.meta, color: p.comment },
    { tag: [t.number, t.integer, t.float, t.unit, t.atom, t.constant(t.name)], color: p.number },
    {
      tag: [t.function(t.variableName), t.function(t.propertyName), t.macroName],
      color: p.fn,
    },
    { tag: [t.typeName, t.className, t.namespace, t.annotation], color: p.type },
    { tag: [t.definition(t.typeName), t.standard(t.typeName)], color: p.type },
    { tag: [t.propertyName, t.labelName], color: p.property },
    { tag: [t.tagName, t.angleBracket], color: p.tag },
    { tag: t.attributeName, color: p.attribute },
    { tag: t.attributeValue, color: p.string },
    { tag: [t.heading, t.heading1, t.heading2, t.heading3], color: p.heading, fontWeight: "600" },
    { tag: t.strong, fontWeight: "600" },
    { tag: t.emphasis, fontStyle: "italic" },
    { tag: t.strikethrough, textDecoration: "line-through" },
    { tag: [t.link, t.url], color: p.string, textDecoration: "underline" },
    { tag: t.monospace, color: p.string },
    { tag: t.inserted, color: p.inserted },
    { tag: t.deleted, color: p.deleted },
    { tag: t.invalid, color: p.invalid },
  ]);
}

const LIGHT_STYLE = highlightStyle(LIGHT);
const DARK_STYLE = highlightStyle(DARK);

function chrome(dark: boolean): Extension {
  return EditorView.theme(
    {
      "&": {
        height: "100%",
        fontSize: "0.75rem",
        color: "var(--foreground)",
        backgroundColor: "var(--background)",
      },
      "&.cm-focused": { outline: "none" },
      ".cm-scroller": {
        fontFamily: MONO_FONT,
        lineHeight: "1.25rem",
        overscrollBehavior: "contain",
      },
      ".cm-content": { padding: "0.75rem 0", caretColor: "var(--foreground)" },
      ".cm-line": { padding: "0 1rem 0 0.5rem" },
      ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--foreground)" },
      ".cm-gutters": {
        backgroundColor: "var(--background)",
        color: "color-mix(in srgb, var(--muted-foreground) 60%, transparent)",
        border: "none",
      },
      ".cm-lineNumbers .cm-gutterElement": { padding: "0 0.25rem 0 0.75rem", minWidth: "2.5rem" },
      ".cm-foldGutter .cm-gutterElement": { padding: "0 0.25rem", cursor: "pointer" },
      ".cm-activeLine": {
        backgroundColor: "color-mix(in srgb, var(--foreground) 4%, transparent)",
      },
      ".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--foreground)" },
      "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection":
        { backgroundColor: "color-mix(in srgb, var(--primary) 24%, transparent)" },
      ".cm-selectionMatch": {
        backgroundColor: "color-mix(in srgb, var(--primary) 12%, transparent)",
      },
      "&.cm-focused .cm-matchingBracket": {
        backgroundColor: "color-mix(in srgb, var(--primary) 18%, transparent)",
        outline: "1px solid color-mix(in srgb, var(--primary) 45%, transparent)",
      },
      "&.cm-focused .cm-nonmatchingBracket": {
        backgroundColor: "color-mix(in srgb, var(--destructive) 20%, transparent)",
      },
      ".cm-searchMatch": {
        backgroundColor: dark ? "rgba(255, 213, 0, 0.22)" : "rgba(255, 213, 0, 0.4)",
        outline: dark ? "1px solid rgba(255, 213, 0, 0.35)" : "1px solid rgba(191, 135, 0, 0.45)",
      },
      ".cm-searchMatch.cm-searchMatch-selected": {
        backgroundColor: dark ? "rgba(255, 166, 0, 0.45)" : "rgba(255, 166, 0, 0.55)",
      },
      ".cm-foldPlaceholder": {
        backgroundColor: "var(--muted)",
        border: "1px solid var(--border)",
        color: "var(--muted-foreground)",
        borderRadius: "4px",
        padding: "0 0.25rem",
      },
      ".cm-tooltip": {
        backgroundColor: "var(--popover)",
        color: "var(--popover-foreground)",
        border: "1px solid var(--border)",
        borderRadius: "6px",
      },
      ".cm-panels": {
        backgroundColor: "var(--card)",
        color: "var(--foreground)",
      },
      ".cm-panels.cm-panels-top": { borderBottom: "1px solid var(--border)" },
      ".cm-panels.cm-panels-bottom": { borderTop: "1px solid var(--border)" },
      ".cm-panel.cm-search": {
        padding: "0.375rem 2rem 0.375rem 0.5rem",
        fontFamily: "inherit",
        fontSize: "0.75rem",
      },
      ".cm-panel.cm-search label": {
        display: "inline-flex",
        alignItems: "center",
        gap: "0.25rem",
        marginInlineEnd: "0.5rem",
        color: "var(--muted-foreground)",
        fontSize: "0.6875rem",
      },
      ".cm-panel.cm-search input[type=checkbox]": { accentColor: "var(--primary)" },
      ".cm-panel.cm-search [name=close]": {
        color: "var(--muted-foreground)",
        fontSize: "1rem",
        right: "0.5rem",
        top: "0.375rem",
        cursor: "pointer",
      },
      ".cm-textfield": {
        backgroundColor: "var(--background)",
        color: "var(--foreground)",
        border: "1px solid var(--input, var(--border))",
        borderRadius: "6px",
        padding: "0.25rem 0.5rem",
        margin: "0.125rem 0.25rem 0.125rem 0",
        fontSize: "0.75rem",
        outline: "none",
      },
      ".cm-textfield:focus": {
        borderColor: "var(--ring)",
        boxShadow: "0 0 0 2px color-mix(in srgb, var(--ring) 25%, transparent)",
      },
      ".cm-button": {
        backgroundImage: "none",
        backgroundColor: "transparent",
        color: "var(--foreground)",
        border: "1px solid var(--border)",
        borderRadius: "6px",
        padding: "0.125rem 0.5rem",
        margin: "0.125rem 0.25rem 0.125rem 0",
        fontSize: "0.6875rem",
        cursor: "pointer",
      },
      ".cm-button:hover": { backgroundColor: "var(--accent)" },
      ".cm-button:active": { backgroundImage: "none", backgroundColor: "var(--accent)" },
      ".cm-specialChar": { color: "var(--destructive)" },
    },
    { dark },
  );
}

const LIGHT_THEME: Extension = [chrome(false), syntaxHighlighting(LIGHT_STYLE)];
const DARK_THEME: Extension = [chrome(true), syntaxHighlighting(DARK_STYLE)];

/** Chrome + token colours for the app's resolved theme. */
export function codeEditorTheme(theme: "light" | "dark"): Extension {
  return theme === "dark" ? DARK_THEME : LIGHT_THEME;
}
