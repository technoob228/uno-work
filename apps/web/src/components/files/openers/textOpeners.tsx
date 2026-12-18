/**
 * Text-like files: markdown reads as a document, text and code with syntax
 * colours; all of them (plus web pages) edit natively with 800ms autosave,
 * crash-proof local draft recovery, and instant ⌘S / Ctrl+S flush.
 * Markdown edits as the document it reads as, or — the person's switch — as
 * code with a debounced live preview next to it; HTML as source with a
 * debounced live preview.
 */
import { CodeIcon, ColumnsIcon, FileTextIcon } from "lucide-react";
import {
  Suspense,
  lazy,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

import {
  captureDocumentSnapshot,
  flushDocument,
  markDocumentDirtyPending,
  openDocumentBuffer,
  receiveExternalDocumentContent,
  registerDocumentSaver,
  registerDocumentSnapshot,
  setDocumentViewport,
  updateDocumentDraft,
  useDocumentBufferStore,
  isOfflineLikeError,
} from "../../../documentBuffer/documentBufferStore";
import { fsDocId } from "../../../documentBuffer/draftJournal";
import {
  DocumentConflictBanner,
  DocumentStatusPill,
} from "../../../documentBuffer/DocumentStatusPill";
import { fileEditorOwnsSave } from "../../../lib/editableFocus";
import { cn } from "../../../lib/utils";
import { codeEditorFits, filesKindEditsAsCode } from "../../codeEditor/codeEditorPolicy";
import { LazyCodeEditor } from "../../codeEditor/LazyCodeEditor";
import { CodeFileView } from "../../preview/CodeFileView";
import { Button } from "../../ui/button";
import type { FileEditorProps, FileOpener, FileViewProps } from "../fileOpeners";
import { useFileText } from "../fileSource";
import { Paper, ViewerLoading, ViewerMessage, viewerErrorText } from "./common";
import type { MarkdownDocumentEditorHandle } from "./MarkdownDocumentEditor";
import {
  MARKDOWN_EDIT_MODE_KEY,
  type MarkdownEditMode,
  extractYamlFrontmatter,
  parseMarkdownEditMode,
} from "./markdownDocumentEdit";

const LazyMarkdownDocumentEditor = lazy(() =>
  import("./MarkdownDocumentEditor").then((mod) => ({ default: mod.MarkdownDocumentEditor })),
);

const TEXT_MAX_BYTES = 10 * 1024 * 1024;
const MD_PREVIEW_DEBOUNCE_MS = 150;
const HTML_PREVIEW_DEBOUNCE_MS = 300;

const markdownComponents: Components = {
  a({ href, children, ...rest }) {
    const external = !!href && /^[a-z][a-z0-9+.-]*:/i.test(href);
    return (
      <a href={href} {...rest} {...(external ? { target: "_blank", rel: "noreferrer" } : {})}>
        {children}
      </a>
    );
  },
};

const DOUBLE_ESCAPED_MD_RE = /\\[#*`[\]]|\d+\\\./;
const GOOGLE_DOCS_ESCAPES_RE = /\\([#*_.`[\]()!+-])/g;

/**
 * Google Docs exports documents whose text was pasted as raw Markdown with
 * Heading 1 applied to every paragraph as `# \# Title` / `# 1\. \*\*Bold\*\*`.
 * When that exact pattern is present across the document, unwrap the bogus
 * outer `# ` prefix and unescape the Markdown markers so the reader sees the
 * intended document instead of huge bold raw syntax. Normal Markdown is
 * returned byte-for-byte unchanged.
 */
export function normalizeMarkdownForDisplay(markdown: string): string {
  const lines = markdown.replaceAll("\r\n", "\n").split("\n");
  const nonEmpty = lines.filter((line) => line.trim().length > 0);
  if (nonEmpty.length < 2) return markdown;
  const h1Lines = nonEmpty.filter((line) => /^#(?:\s|$)/.test(line));
  if (h1Lines.length < 2 || h1Lines.length / nonEmpty.length < 0.6) return markdown;
  const escapedCount = h1Lines.filter((line) => DOUBLE_ESCAPED_MD_RE.test(line)).length;
  if (escapedCount < 2) return markdown;
  return lines
    .map((line) => {
      const trimmed = line.trim();
      if (trimmed === "#") return "";
      if (/^#\s+/.test(line)) {
        return line.slice(2).replaceAll(GOOGLE_DOCS_ESCAPES_RE, "$1");
      }
      return line;
    })
    .join("\n");
}

export function MarkdownDocument({ markdown }: { markdown: string }) {
  const { body } = useMemo(() => extractYamlFrontmatter(markdown), [markdown]);
  const normalized = useMemo(() => normalizeMarkdownForDisplay(body), [body]);
  return (
    <div className="preview-markdown">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
        {normalized}
      </ReactMarkdown>
    </div>
  );
}

function useDebouncedPreviewValue(value: string, delayMs: number, enabled: boolean): string {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    if (!enabled) return;
    if (debounced === value) return;
    const timer = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(timer);
  }, [debounced, delayMs, enabled, value]);
  return useDeferredValue(debounced);
}

function MarkdownView({ source }: FileViewProps) {
  const { data, error, isPending } = useFileText(source, { keepPrevious: true });
  if (isPending && data === undefined) return <ViewerLoading />;
  if (error && data === undefined) {
    return (
      <ViewerMessage kind="markdown" title="Couldn't open this file" tone="error">
        {viewerErrorText(error)}
      </ViewerMessage>
    );
  }
  const text = data ?? "";
  return (
    <div className="h-full overflow-y-auto bg-muted/30">
      <Paper>
        {text.trim().length === 0 ? (
          <p className="italic text-muted-foreground">Empty document</p>
        ) : (
          <MarkdownDocument markdown={text} />
        )}
      </Paper>
    </div>
  );
}

function TextView({ source }: FileViewProps) {
  const { data, error, isPending } = useFileText(source, { keepPrevious: true });
  if (isPending && data === undefined) return <ViewerLoading />;
  if (error && data === undefined) {
    return (
      <ViewerMessage kind={source.kind} title="Couldn't open this file" tone="error">
        {viewerErrorText(error)}
      </ViewerMessage>
    );
  }
  const text = data ?? "";
  if (source.kind === "text") {
    return (
      <div className="h-full overflow-y-auto bg-muted/30">
        <Paper>
          {text.length === 0 ? (
            <p className="italic text-muted-foreground">Empty file</p>
          ) : (
            <pre className="font-sans text-sm leading-relaxed whitespace-pre-wrap break-words text-foreground">
              {text}
            </pre>
          )}
        </Paper>
      </div>
    );
  }
  return (
    <div className="h-full min-h-0">
      <CodeFileView fileId={`files:${source.path}`} fileName={source.name} content={text} />
    </div>
  );
}

function readMarkdownEditMode(): MarkdownEditMode {
  try {
    return parseMarkdownEditMode(window.localStorage.getItem(MARKDOWN_EDIT_MODE_KEY));
  } catch {
    return "document";
  }
}

function TextEditor({ source, onClose, onDirtyChange }: FileEditorProps) {
  const docId = fsDocId(source.environmentId, source.path);
  const { data, error, isPending } = useFileText(source, { keepPrevious: true });
  const buffer = useDocumentBufferStore((state) => state.entries[docId]);

  const withPreview = source.kind === "markdown" || source.kind === "html";
  const [showPreview, setShowPreview] = useState(withPreview);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const isMarkdown = source.kind === "markdown";
  const [markdownMode, setMarkdownMode] = useState<MarkdownEditMode>(readMarkdownEditMode);
  const asDocument = isMarkdown && markdownMode === "document";
  const [docSwitchVersion, setDocSwitchVersion] = useState(0);
  const documentRef = useRef<MarkdownDocumentEditorHandle | null>(null);

  // Sync loaded file content into the unified DocumentBufferStore.
  const initializedRef = useRef<string | null>(null);
  useEffect(() => {
    if (data === undefined) return;
    if (initializedRef.current !== docId) {
      initializedRef.current = docId;
      openDocumentBuffer({
        docId,
        kind: "file",
        content: data,
        environmentId: source.environmentId,
        path: source.path,
      });
    } else {
      receiveExternalDocumentContent(docId, { content: data });
    }
  }, [data, docId, source.environmentId, source.path]);

  // Register saver for autosave + ⌘S + lifecycle flushes.
  const sourceRef = useRef(source);
  sourceRef.current = source;
  useEffect(() => {
    return registerDocumentSaver(docId, async ({ content }) => {
      try {
        await sourceRef.current.save(content);
        return { ok: true, savedContent: content };
      } catch (saveError) {
        return {
          ok: false,
          kind: isOfflineLikeError(saveError) ? "offline" : "error",
          message: viewerErrorText(saveError),
        };
      }
    });
  }, [docId]);

  // Register synchronous snapshot reader for uncontrolled MarkdownDocumentEditor.
  useEffect(() => {
    if (!asDocument) return;
    return registerDocumentSnapshot(docId, () => documentRef.current?.read() ?? null);
  }, [asDocument, docId]);

  // Flush synchronously when leaving this editor / switching files.
  useEffect(() => {
    return () => {
      void flushDocument(docId, { reason: "text-editor-unmount" });
    };
  }, [docId]);

  // Restore scroll position when returning to this document.
  useEffect(() => {
    const el = asDocument ? scrollContainerRef.current : textareaRef.current;
    const savedScrollTop = useDocumentBufferStore.getState().entries[docId]?.scrollTop ?? 0;
    if (!el || savedScrollTop <= 0) return;
    if (el.scrollTop === 0) {
      el.scrollTop = savedScrollTop;
    }
  }, [asDocument, docId]);

  const value = buffer?.draftContent ?? data ?? "";
  const dirty = buffer?.dirty ?? false;
  // Code, config, markup and logs (and Markdown as code) edit in the code
  // editor; prose `.txt` and minified or huge files keep the plain textarea.
  // Decided by what was loaded, so typing a long line never swaps editors.
  const loadedFitsCodeEditor = useMemo(() => codeEditorFits(data ?? ""), [data]);
  const inCodeEditor =
    !asDocument &&
    loadedFitsCodeEditor &&
    (isMarkdown || filesKindEditsAsCode(source.kind, source.name));
  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);

  const saveRef = useRef<() => Promise<void>>(async () => undefined);
  saveRef.current = async () => {
    await flushDocument(docId, { reason: "manual-cmd-s" });
  };

  // Stable keydown listener — never re-bound on keystrokes.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "s") return;
      if (event.shiftKey || event.altKey || !fileEditorOwnsSave()) return;
      event.preventDefault();
      void saveRef.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  useEffect(() => {
    if (!isPending && !asDocument) textareaRef.current?.focus();
  }, [asDocument, isPending]);

  const switchMarkdownMode = useCallback(
    (mode: MarkdownEditMode) => {
      if (mode === markdownMode) return;
      // Synchronously capture live edits (the document's contentEditable or the
      // code editor's last keystrokes) before the other mode mounts.
      captureDocumentSnapshot(docId);
      if (markdownMode !== "document") {
        setDocSwitchVersion((v) => v + 1);
      }
      setMarkdownMode(mode);
      try {
        window.localStorage.setItem(MARKDOWN_EDIT_MODE_KEY, mode);
      } catch {
        // Storage unavailable; keep mode for this session.
      }
    },
    [docId, markdownMode],
  );

  // Skip computing split preview completely when in Document mode!
  const previewActive = withPreview && !asDocument && showPreview;
  const debouncedPreviewText = useDebouncedPreviewValue(
    value,
    source.kind === "html" ? HTML_PREVIEW_DEBOUNCE_MS : MD_PREVIEW_DEBOUNCE_MS,
    previewActive,
  );

  const preview = useMemo(() => {
    if (!previewActive) return null;
    if (source.kind === "markdown") {
      return (
        <div className="h-full overflow-y-auto bg-muted/30">
          <Paper>
            <MarkdownDocument markdown={debouncedPreviewText} />
          </Paper>
        </div>
      );
    }
    return (
      <iframe
        title="Preview"
        srcDoc={debouncedPreviewText}
        sandbox="allow-scripts"
        className="h-full w-full border-0 bg-white"
      />
    );
  }, [debouncedPreviewText, previewActive, source.kind]);

  // Never unmount a live/dirty editor on background refetch errors!
  if (isPending && data === undefined && !buffer) return <ViewerLoading />;
  if (error && data === undefined && !buffer) {
    return (
      <ViewerMessage kind={source.kind} title="Couldn't open this file" tone="error">
        {viewerErrorText(error)}
      </ViewerMessage>
    );
  }

  const handleClose = () => {
    void flushDocument(docId, { reason: "close-editor" }).finally(() => {
      onClose(true);
    });
  };

  return (
    <div data-file-editor="true" className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-border bg-card px-3 py-1.5">
        <DocumentStatusPill docId={docId} />
        <span className="hidden text-xs text-muted-foreground sm:inline">Auto-saves · ⌘S</span>
        <span className="flex-1" />
        {isMarkdown ? (
          <span className="flex items-center gap-0.5 rounded-lg border border-border p-0.5">
            <Button
              size="xs"
              variant={asDocument ? "secondary" : "ghost"}
              aria-pressed={asDocument}
              onClick={() => switchMarkdownMode("document")}
              data-testid="markdown-edit-mode-document"
            >
              <FileTextIcon />
              Document
            </Button>
            <Button
              size="xs"
              variant={asDocument ? "ghost" : "secondary"}
              aria-pressed={!asDocument}
              onClick={() => switchMarkdownMode("code")}
              data-testid="markdown-edit-mode-code"
            >
              <CodeIcon />
              Code
            </Button>
          </span>
        ) : null}
        {withPreview && !asDocument ? (
          <Button
            size="xs"
            variant={showPreview ? "secondary" : "ghost"}
            onClick={() => setShowPreview((current) => !current)}
          >
            <ColumnsIcon />
            Preview
          </Button>
        ) : null}
        <Button size="xs" variant="ghost" onClick={handleClose}>
          Done
        </Button>
      </div>
      <DocumentConflictBanner docId={docId} />
      {asDocument ? (
        <div
          ref={scrollContainerRef}
          onScroll={(event) =>
            setDocumentViewport(docId, { scrollTop: event.currentTarget.scrollTop })
          }
          className="min-h-0 flex-1 overflow-y-auto bg-muted/30"
        >
          <Paper>
            <Suspense fallback={<ViewerLoading />}>
              <LazyMarkdownDocumentEditor
                key={`${docId}:${buffer?.externalRevision ?? 0}:${docSwitchVersion}`}
                ref={documentRef}
                markdown={value}
                docId={docId}
                onInput={() => markDocumentDirtyPending(docId)}
                label={`Contents of ${source.name}`}
                autoFocus
              />
            </Suspense>
          </Paper>
        </div>
      ) : inCodeEditor ? (
        <div className="flex min-h-0 flex-1">
          <div
            className={cn(
              "min-w-0 flex-1",
              previewActive && preview ? "border-r border-border" : "",
            )}
          >
            <LazyCodeEditor
              key={docId}
              docId={docId}
              initialValue={value}
              fileName={source.name}
              label={`Contents of ${source.name}`}
              autoFocus
            />
          </div>
          {previewActive && preview ? (
            <div className="hidden min-w-0 flex-1 md:block">{preview}</div>
          ) : null}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1">
          <textarea
            ref={textareaRef}
            value={value}
            onChange={(event) => updateDocumentDraft(docId, event.target.value)}
            onScroll={(event) =>
              setDocumentViewport(docId, { scrollTop: event.currentTarget.scrollTop })
            }
            spellCheck={source.kind === "markdown" || source.kind === "text"}
            aria-label={`Contents of ${source.name}`}
            className={cn(
              "h-full min-w-0 flex-1 resize-none border-0 bg-background p-4 text-[0.8125rem] leading-relaxed text-foreground outline-none",
              source.kind === "text" || source.kind === "markdown"
                ? "font-sans text-sm"
                : "font-mono",
              previewActive && preview ? "border-r border-border" : "",
            )}
          />
          {previewActive && preview ? (
            <div className="hidden min-w-0 flex-1 md:block">{preview}</div>
          ) : null}
        </div>
      )}
    </div>
  );
}

export const textOpeners: ReadonlyArray<FileOpener> = [
  {
    id: "builtin.markdown",
    label: "Document",
    match: (file) => (file.kind === "markdown" ? 10 : 0),
    View: MarkdownView,
    Editor: TextEditor,
    editLabel: "Edit",
    maxBytes: TEXT_MAX_BYTES,
  },
  {
    id: "builtin.text",
    label: "Text",
    match: (file) => (file.kind === "text" || file.kind === "code" ? 10 : 0),
    View: TextView,
    Editor: TextEditor,
    editLabel: "Edit",
    maxBytes: TEXT_MAX_BYTES,
  },
];

/** HTML edits as source with a live preview; viewing stays in mediaOpeners. */
export const htmlEditor = TextEditor;
