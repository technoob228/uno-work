/**
 * The code editor (CodeMirror 6) for code, config and markup files in Files
 * and in the right panel: open and type, like a document — no Edit button.
 * Line numbers, syntax colours, current line, bracket matching and closing,
 * folding, Tab / Shift-Tab indent, undo / redo, multi-cursor, ⌘F find and
 * replace, soft wrap (⌥Z) and the app's light / dark theme.
 *
 * Lazy chunk: always-loaded code reaches it only through `LazyCodeEditor`, so
 * the main bundle doesn't carry CodeMirror; each language parser is its own
 * chunk on top (`@codemirror/language-data`).
 *
 * Bound to `DocumentBufferStore` like the other in-app editors, uncontrolled:
 * - The editor owns its text. A keystroke marks the buffer dirty in O(1)
 *   (`markDocumentDirtyPending`); 250 ms after typing stops the text is
 *   captured into the buffer (live previews, crash journal). Autosave, ⌘S and
 *   every flush read it synchronously through the registered snapshot, and
 *   unmount captures one last time — switching tabs or chats never loses edits.
 * - A new `draftContent` with no local edits pending (disk hot-reload,
 *   "Load theirs", a restored draft) replaces only the changed middle, so the
 *   cursor, scroll and undo stay where they were. A disk change while edits
 *   are pending becomes the store's conflict banner, never a silent overwrite.
 * - Line endings are kept as the file has them (CRLF stays CRLF).
 *
 * @module components/codeEditor/CodeEditor
 */
import { closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import {
  bracketMatching,
  foldGutter,
  foldKeymap,
  indentOnInput,
  indentUnit,
} from "@codemirror/language";
import {
  highlightSelectionMatches,
  openSearchPanel,
  search,
  searchKeymap,
} from "@codemirror/search";
import { Annotation, Compartment, EditorSelection, EditorState } from "@codemirror/state";
import {
  crosshairCursor,
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
} from "@codemirror/view";
import { SearchIcon, WrapTextIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import {
  captureDocumentSnapshot,
  getLiveDocumentContent,
  markDocumentDirtyPending,
  registerDocumentSnapshot,
  setDocumentViewport,
  updateDocumentDraft,
  useDocumentBufferStore,
} from "../../documentBuffer/documentBufferStore";
import { useTheme } from "../../hooks/useTheme";
import { cn, isMacPlatform } from "../../lib/utils";
import { Button } from "../ui/button";
import { resolveCodeLanguage } from "./codeEditorLanguages";
import { detectIndentUnit, detectLineSeparator, minimalReplace } from "./codeEditorText";
import { codeEditorTheme } from "./codeEditorTheme";

/** Marks text the editor didn't type itself (disk reload, conflict resolution). */
const External = Annotation.define<boolean>();

/** After typing stops, the text lands in the buffer (previews, crash journal). */
const CAPTURE_IDLE_MS = 250;
const VIEWPORT_SAVE_MS = 200;
const WRAP_STORAGE_KEY = "uno:code-editor:wrap";

/** The find panel speaks like the rest of the app (CodeMirror's words are lowercase). */
const PHRASES = EditorState.phrases.of({
  next: "Next",
  previous: "Previous",
  all: "All",
  "match case": "Match case",
  regexp: "Regex",
  "by word": "Whole word",
  replace: "Replace",
  "replace all": "Replace all",
  Replace: "Replace with",
  close: "Close",
});

export interface CodeEditorProps {
  /** The `DocumentBufferStore` document; its owner opens it and registers the saver. */
  readonly docId: string;
  /** What to show when the buffer isn't there yet. */
  readonly initialValue: string;
  /** Picks the language (`app.tsx`, `Dockerfile`, `.env.local`). */
  readonly fileName: string;
  /** Language name when the file name says nothing (a bot doc's language, `"json"`). */
  readonly language?: string | undefined;
  /** Accessible name of the text area. */
  readonly label: string;
  /** Put the cursor in the file when it opens (Files: yes; the side panel: no). */
  readonly autoFocus?: boolean | undefined;
  readonly className?: string | undefined;
}

function readWrapPreference(): boolean {
  try {
    return window.localStorage.getItem(WRAP_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function writeWrapPreference(wrap: boolean): void {
  try {
    window.localStorage.setItem(WRAP_STORAGE_KEY, wrap ? "1" : "0");
  } catch {
    // Storage unavailable: the choice lasts for this session.
  }
}

/** Replace the editor's text with `next`, touching only what changed. */
function applyExternalText(view: EditorView, next: string): void {
  const separator = view.state.lineBreak;
  const normalizedNext = separator === "\n" ? next : next.replaceAll(separator, "\n");
  const change = minimalReplace(view.state.doc.toString(), normalizedNext);
  if (!change) return;
  view.dispatch({
    changes: {
      from: change.from,
      to: change.to,
      insert: separator === "\n" ? change.insert : change.insert.replaceAll("\n", separator),
    },
    annotations: External.of(true),
  });
}

interface CursorInfo {
  readonly line: number;
  readonly column: number;
  readonly selected: number;
}

function cursorOf(state: EditorState): CursorInfo {
  const main = state.selection.main;
  const line = state.doc.lineAt(main.head);
  return { line: line.number, column: main.head - line.from + 1, selected: main.to - main.from };
}

export default function CodeEditor({
  docId,
  initialValue,
  fileName,
  language,
  label,
  autoFocus = false,
  className,
}: CodeEditorProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  /** The text the buffer and the editor last agreed on. */
  const lastSyncedRef = useRef<string | null>(null);
  /** Typed before the owner opened the buffer: hand it over instead of reloading. */
  const editedWithoutBufferRef = useRef(false);
  const [compartments] = useState(() => ({
    theme: new Compartment(),
    language: new Compartment(),
    wrap: new Compartment(),
  }));
  const { resolvedTheme } = useTheme();
  const [wrap, setWrap] = useState(readWrapPreference);
  const [cursor, setCursor] = useState<CursorInfo>({ line: 1, column: 1, selected: 0 });
  const languageDescription = useMemo(
    () => resolveCodeLanguage(fileName, language),
    [fileName, language],
  );

  // One CodeMirror view per document.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const entry = useDocumentBufferStore.getState().entries[docId];
    const doc = getLiveDocumentContent(docId) ?? initialValue;
    lastSyncedRef.current = doc;
    editedWithoutBufferRef.current = false;

    let captureTimer: ReturnType<typeof setTimeout> | null = null;
    let viewportTimer: ReturnType<typeof setTimeout> | null = null;
    let cursorFrame: number | null = null;
    let restoreFrame: number | null = null;

    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc,
        extensions: [
          EditorState.lineSeparator.of(detectLineSeparator(doc)),
          indentUnit.of(detectIndentUnit(doc)),
          lineNumbers(),
          highlightActiveLineGutter(),
          foldGutter(),
          highlightSpecialChars(),
          history(),
          drawSelection(),
          dropCursor(),
          EditorState.allowMultipleSelections.of(true),
          indentOnInput(),
          bracketMatching(),
          closeBrackets(),
          rectangularSelection(),
          crosshairCursor(),
          highlightActiveLine(),
          highlightSelectionMatches(),
          search({ top: true }),
          PHRASES,
          keymap.of([
            {
              key: "Alt-z",
              run: () => {
                setWrap((current) => !current);
                return true;
              },
            },
            ...closeBracketsKeymap,
            ...defaultKeymap,
            ...searchKeymap,
            ...historyKeymap,
            ...foldKeymap,
            indentWithTab,
          ]),
          compartments.theme.of(codeEditorTheme(resolvedTheme)),
          compartments.language.of([]),
          compartments.wrap.of(wrap ? EditorView.lineWrapping : []),
          EditorView.contentAttributes.of({
            "aria-label": label,
            "data-testid": "code-editor-content",
            spellcheck: "false",
            autocorrect: "off",
            autocapitalize: "off",
          }),
          EditorView.updateListener.of((update) => {
            const typed =
              update.docChanged && !update.transactions.some((tr) => tr.annotation(External));
            if (typed) {
              if (useDocumentBufferStore.getState().entries[docId]) {
                markDocumentDirtyPending(docId);
              } else {
                editedWithoutBufferRef.current = true;
              }
              if (captureTimer !== null) clearTimeout(captureTimer);
              captureTimer = setTimeout(() => {
                captureTimer = null;
                captureDocumentSnapshot(docId);
              }, CAPTURE_IDLE_MS);
            }
            if (update.selectionSet || update.docChanged) {
              if (cursorFrame === null) {
                cursorFrame = requestAnimationFrame(() => {
                  cursorFrame = null;
                  setCursor(cursorOf(view.state));
                });
              }
              scheduleViewportSave();
            }
          }),
        ],
      }),
    });
    viewRef.current = view;

    const saveViewport = () => {
      const main = view.state.selection.main;
      setDocumentViewport(docId, {
        scrollTop: view.scrollDOM.scrollTop,
        selectionStart: main.anchor,
        selectionEnd: main.head,
      });
    };
    function scheduleViewportSave() {
      if (viewportTimer !== null) return;
      viewportTimer = setTimeout(() => {
        viewportTimer = null;
        saveViewport();
      }, VIEWPORT_SAVE_MS);
    }
    const onScroll = () => scheduleViewportSave();
    view.scrollDOM.addEventListener("scroll", onScroll, { passive: true });

    // Back where the person left this file: cursor, then scroll.
    if (entry && entry.selectionStart !== null && entry.selectionEnd !== null) {
      const length = view.state.doc.length;
      view.dispatch({
        selection: EditorSelection.single(
          Math.min(entry.selectionStart, length),
          Math.min(entry.selectionEnd, length),
        ),
      });
    }
    const savedScrollTop = entry?.scrollTop ?? 0;
    if (savedScrollTop > 0) {
      restoreFrame = requestAnimationFrame(() => {
        restoreFrame = null;
        view.scrollDOM.scrollTop = savedScrollTop;
      });
    }
    setCursor(cursorOf(view.state));
    if (autoFocus) view.focus();

    // Autosave, ⌘S and every flush read the live text from here.
    const unregisterSnapshot = registerDocumentSnapshot(docId, () => {
      const text = view.state.sliceDoc();
      lastSyncedRef.current = text;
      return text;
    });

    return () => {
      if (captureTimer !== null) clearTimeout(captureTimer);
      if (viewportTimer !== null) clearTimeout(viewportTimer);
      if (cursorFrame !== null) cancelAnimationFrame(cursorFrame);
      if (restoreFrame !== null) cancelAnimationFrame(restoreFrame);
      view.scrollDOM.removeEventListener("scroll", onScroll);
      if (restoreFrame === null) saveViewport();
      // Captures the last keystrokes into the buffer before the view goes away.
      unregisterSnapshot();
      view.destroy();
      if (viewRef.current === view) viewRef.current = null;
    };
    // The view is built once per document; theme, wrap and language reconfigure it below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compartments, docId]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: compartments.theme.reconfigure(codeEditorTheme(resolvedTheme)),
    });
  }, [compartments, docId, resolvedTheme]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: compartments.wrap.reconfigure(wrap ? EditorView.lineWrapping : []),
    });
    writeWrapPreference(wrap);
  }, [compartments, docId, wrap]);

  useEffect(() => {
    if (!languageDescription) {
      viewRef.current?.dispatch({ effects: compartments.language.reconfigure([]) });
      return;
    }
    let cancelled = false;
    languageDescription.load().then(
      (support) => {
        if (cancelled) return;
        viewRef.current?.dispatch({ effects: compartments.language.reconfigure(support) });
      },
      () => {
        // The parser chunk didn't load (offline): the file stays plain but editable.
      },
    );
    return () => {
      cancelled = true;
    };
  }, [compartments, docId, languageDescription]);

  // Text that changed outside the editor while nothing was typed here.
  const bufferDraft = useDocumentBufferStore((state) => state.entries[docId]?.draftContent);
  const bufferPending = useDocumentBufferStore(
    (state) => state.entries[docId]?.hasPendingSnapshot ?? false,
  );
  useEffect(() => {
    const view = viewRef.current;
    if (!view || bufferDraft === undefined || bufferPending) return;
    if (bufferDraft === lastSyncedRef.current) return;
    if (editedWithoutBufferRef.current) {
      editedWithoutBufferRef.current = false;
      const text = view.state.sliceDoc();
      lastSyncedRef.current = text;
      updateDocumentDraft(docId, text);
      return;
    }
    applyExternalText(view, bufferDraft);
    lastSyncedRef.current = bufferDraft;
  }, [bufferDraft, bufferPending, docId]);

  const findShortcut =
    typeof navigator !== "undefined" && isMacPlatform(navigator.platform) ? "⌘F" : "Ctrl+F";

  return (
    <div
      className={cn("flex h-full min-h-0 flex-col bg-background", className)}
      data-testid="code-editor"
      data-language={languageDescription?.name ?? "Plain text"}
    >
      <div ref={hostRef} className="min-h-0 flex-1 overflow-hidden" />
      <div
        className="flex h-7 shrink-0 items-center gap-3 border-t border-border bg-card ps-3 pe-1 text-2xs text-muted-foreground"
        data-testid="code-editor-status"
      >
        <span className="shrink-0 tabular-nums">
          Ln {cursor.line}, Col {cursor.column}
          {cursor.selected > 0 ? ` · ${cursor.selected} selected` : ""}
        </span>
        <span className="min-w-0 truncate">{languageDescription?.name ?? "Plain text"}</span>
        <span className="flex-1" />
        <Button
          size="xs"
          variant="ghost"
          className="text-muted-foreground"
          title={`Find and replace (${findShortcut})`}
          data-testid="code-editor-find"
          onClick={() => {
            const view = viewRef.current;
            if (view) openSearchPanel(view);
          }}
        >
          <SearchIcon />
          Find
        </Button>
        <Button
          size="xs"
          variant={wrap ? "secondary" : "ghost"}
          className={wrap ? undefined : "text-muted-foreground"}
          aria-pressed={wrap}
          title="Wrap long lines (⌥Z)"
          data-testid="code-editor-wrap"
          onClick={() => setWrap((current) => !current)}
        >
          <WrapTextIcon />
          Wrap
        </Button>
      </div>
    </div>
  );
}
