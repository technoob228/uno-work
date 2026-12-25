/**
 * A bot's cloud doc in the right panel (BOT_WORKSPACE_CANVAS_SPEC §2):
 * Google Docs-style instant native click-to-edit backed by `DocumentBufferStore`.
 *
 * - Opens directly editable for markdown, html, code, and csv (zero Edit/Save gate).
 * - 800ms debounced autosave, crash-proof `draftJournal`, `⌘S` instant flush,
 *   and external bot-version conflict protection.
 * - Lazy-imports `MarkdownDocumentEditor` and `TableEditor` so heavy libraries
 *   stay out of the initial root bundle.
 *
 * @module components/preview/BotDocPreview
 */
import { useQueryClient } from "@tanstack/react-query";
import {
  CheckIcon,
  Code2Icon,
  CodeXmlIcon,
  CopyIcon,
  DownloadIcon,
  EyeIcon,
  FileCode2Icon,
  FileTextIcon,
  Loader2Icon,
  TableIcon,
} from "lucide-react";
import {
  type ReactNode,
  Suspense,
  lazy,
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import {
  flushDocument,
  getLiveDocumentContent,
  markDocumentDirtyPending,
  openDocumentBuffer,
  receiveExternalDocumentContent,
  registerDocumentSaver,
  registerDocumentSnapshot,
  saveBotDocText,
  setDocumentViewport,
  updateDocumentDraft,
  useDocumentBufferStore,
} from "../../documentBuffer/documentBufferStore";
import { botDocId } from "../../documentBuffer/draftJournal";
import {
  DocumentConflictBanner,
  DocumentStatusPill,
} from "../../documentBuffer/DocumentStatusPill";
import { fileEditorOwnsSave } from "../../lib/editableFocus";
import { getSharedFluidBotsClient } from "../../uno2/fluidBotsClient";
import type { BotDoc, BotDocKind } from "../../uno2/types";
import { uno2QueryKeys } from "../../uno2/useUno2Data";
import { codeEditorFits } from "../codeEditor/codeEditorPolicy";
import { LazyCodeEditor } from "../codeEditor/LazyCodeEditor";
import type { MarkdownDocumentEditorHandle } from "../files/openers/MarkdownDocumentEditor";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  DUAL_VIEW_KINDS,
  isBotDocTab,
  type PreviewBotDocMeta,
  type PreviewFile,
  usePreviewPaneActions,
  usePreviewPaneSelector,
} from "./PreviewPaneContext";
import { PreviewPinButton } from "./PreviewPinButton";
import { attachScrollMemory } from "./previewScrollArea";

const LazyMarkdownDocumentEditor = lazy(() =>
  import("../files/openers/MarkdownDocumentEditor").then((mod) => ({
    default: mod.MarkdownDocumentEditor,
  })),
);
const LazyCsvNativeTableEditor = lazy(() =>
  import("./TableEditor").then((mod) => ({ default: mod.CsvNativeTableEditor })),
);

const HTML_PREVIEW_DEBOUNCE_MS = 300;

// ── Saving helpers (exported for backwards compatibility & tests) ────────────

/** The tab after a save: the new text, version and author, the same id. */
export function applySavedBotDoc(file: PreviewFile, doc: BotDoc): PreviewFile {
  const meta: PreviewBotDocMeta = {
    ...(file.botDoc as PreviewBotDocMeta),
    version: doc.version,
    updatedBy: doc.updated_by,
  };
  return { ...file, name: doc.title, content: doc.content, botDoc: meta };
}

/** Imperative save hook for BotDoc callers (kept backwards-compatible). */
export function useSaveBotDoc(): (file: PreviewFile, content: string) => Promise<boolean> {
  const { updateFile, cancelEditing } = usePreviewPaneActions();
  const queryClient = useQueryClient();
  return useCallback(
    async (file, content) => {
      if (!isBotDocTab(file)) return false;
      const { botId, docId } = file.botDoc;
      try {
        const doc = await getSharedFluidBotsClient().updateDoc(botId, docId, {
          content,
          updated_by: "user",
        });
        updateFile(file.id, (prev) => applySavedBotDoc(prev, doc));
        cancelEditing();
        queryClient.setQueryData(uno2QueryKeys.botDoc(botId, docId), doc);
        void queryClient.invalidateQueries({ queryKey: uno2QueryKeys.botDocs(botId) });
        return true;
      } catch (error) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Couldn't save",
            description: error instanceof Error ? error.message : "Error",
          }),
        );
        return false;
      }
    },
    [cancelEditing, queryClient, updateFile],
  );
}

// ── The bar ──────────────────────────────────────────────────────────────────

const KIND_ICON: Readonly<Record<BotDocKind, typeof FileTextIcon>> = {
  markdown: FileTextIcon,
  html: FileCode2Icon,
  csv: TableIcon,
  code: Code2Icon,
};

const DOWNLOAD_EXTENSION: Readonly<Record<BotDocKind, string>> = {
  markdown: "md",
  html: "html",
  csv: "csv",
  code: "txt",
};

const DOWNLOAD_MIME: Readonly<Record<BotDocKind, string>> = {
  markdown: "text/markdown",
  html: "text/html",
  csv: "text/csv",
  code: "text/plain",
};

const CODE_EXTENSION: Readonly<Record<string, string>> = {
  typescript: "ts",
  javascript: "js",
  python: "py",
  bash: "sh",
  shell: "sh",
  yaml: "yml",
  markdown: "md",
};

/** `Launch Plan.md`: the title, with the kind's extension unless it has one. */
export function botDocDownloadName(
  title: string,
  meta: Pick<PreviewBotDocMeta, "docKind" | "language">,
): string {
  const base = title.trim().replace(/[\\/:*?"<>|]+/g, "-") || "Document";
  if (/\.[a-z0-9]{1,5}$/i.test(base)) return base;
  const language = meta.language?.toLowerCase();
  const extension =
    meta.docKind === "code" && language
      ? (CODE_EXTENSION[language] ?? language)
      : DOWNLOAD_EXTENSION[meta.docKind];
  return `${base}.${extension}`;
}

function downloadText(name: string, mime: string, text: string): void {
  if (typeof document === "undefined") return;
  const url = URL.createObjectURL(new Blob([text], { type: `${mime};charset=utf-8` }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.rel = "noopener";
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

const BAR_BUTTON =
  "inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground";

export function BotDocPathBar({
  file,
  leading,
}: {
  file: PreviewFile;
  /** Before the name: the way back to where the document came from. */
  leading?: ReactNode;
}) {
  const { toggleSourceView } = usePreviewPaneActions();
  const sourceViewFileIds = usePreviewPaneSelector((s) => s.sourceViewFileIds);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timeout = window.setTimeout(() => setCopied(false), 1_400);
    return () => window.clearTimeout(timeout);
  }, [copied]);

  if (!isBotDocTab(file)) return null;
  const meta = file.botDoc;
  const bufferKey = botDocId(meta.botId, meta.docId);
  const Icon = KIND_ICON[meta.docKind] ?? FileTextIcon;
  const sourceView = sourceViewFileIds.includes(file.id);
  // Code is highlighted and editable at once: nothing to toggle.
  const canToggleView = DUAL_VIEW_KINDS.has(file.kind) && meta.docKind !== "code";

  const copy = () => {
    const live = getLiveDocumentContent(bufferKey) ?? file.content;
    void navigator.clipboard?.writeText(live).then(() => setCopied(true));
  };

  const download = () => {
    const live = getLiveDocumentContent(bufferKey) ?? file.content;
    downloadText(botDocDownloadName(file.name, meta), DOWNLOAD_MIME[meta.docKind], live);
  };

  const toggleTitle =
    meta.docKind === "html"
      ? sourceView
        ? "Preview only"
        : "Source"
      : meta.docKind === "code"
        ? sourceView
          ? "Edit"
          : "Highlighted view"
        : sourceView
          ? "Document"
          : "Source";

  const showEyeIcon = meta.docKind === "code" ? !sourceView : sourceView;

  return (
    <div
      className="flex h-8 shrink-0 items-center gap-1 border-b border-border bg-card px-2 text-xs"
      data-testid="bot-doc-bar"
    >
      {leading}
      <Icon className="ms-1 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-0 truncate px-1 font-medium text-foreground">{file.name}</span>
      <span className="shrink-0 text-muted-foreground tabular-nums" data-testid="bot-doc-version">
        v{meta.version}
      </span>
      <span className="ms-1 flex min-w-0 flex-1 items-center">
        <DocumentStatusPill docId={bufferKey} />
      </span>
      {canToggleView ? (
        <button
          type="button"
          onClick={() => toggleSourceView(file.id)}
          aria-label={toggleTitle}
          title={toggleTitle}
          className={BAR_BUTTON}
        >
          {showEyeIcon ? <EyeIcon className="size-3.5" /> : <CodeXmlIcon className="size-3.5" />}
        </button>
      ) : null}
      <PreviewPinButton file={file} />
      <button
        type="button"
        onClick={copy}
        aria-label="Copy"
        title={copied ? "Copied" : "Copy"}
        className={BAR_BUTTON}
      >
        {copied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
      </button>
      <button
        type="button"
        onClick={download}
        aria-label="Download"
        title="Download"
        className={BAR_BUTTON}
      >
        <DownloadIcon className="size-3.5" />
      </button>
    </div>
  );
}

// ── Native Google Docs-style BotDoc Body ─────────────────────────────────────

function useDebouncedHtml(html: string): string {
  const [debounced, setDebounced] = useState(html);
  useEffect(() => {
    if (debounced === html) return;
    const timer = window.setTimeout(() => setDebounced(html), HTML_PREVIEW_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [debounced, html]);
  return useDeferredValue(debounced);
}

function BotDocHtmlSplit({
  file,
  docId,
  value,
  previewOnly,
  codeFits,
  onChange,
}: {
  readonly file: PreviewFile;
  readonly docId: string;
  readonly value: string;
  readonly previewOnly: boolean;
  /** The source edits in the code editor (else the plain textarea). */
  readonly codeFits: boolean;
  readonly onChange: (next: string) => void;
}) {
  const debounced = useDebouncedHtml(value);
  if (previewOnly) {
    return (
      <iframe
        title={file.name}
        srcDoc={value}
        sandbox=""
        className="h-full w-full border-0 bg-white"
      />
    );
  }
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1 border-b border-border">
        <iframe
          title={file.name}
          srcDoc={debounced}
          sandbox=""
          className="h-full w-full border-0 bg-white"
        />
      </div>
      <div className="min-h-0 flex-1">
        {codeFits ? (
          <LazyCodeEditor
            key={docId}
            docId={docId}
            initialValue={value}
            fileName={file.name.toLowerCase().endsWith(".html") ? file.name : `${file.name}.html`}
            label={`Source of ${file.name}`}
          />
        ) : (
          <textarea
            value={value}
            spellCheck={false}
            aria-label={`Source of ${file.name}`}
            onChange={(event) => onChange(event.target.value)}
            onScroll={(event) =>
              setDocumentViewport(docId, { scrollTop: event.currentTarget.scrollTop })
            }
            className="h-full w-full resize-none border-0 bg-background p-4 font-mono text-xs leading-relaxed text-foreground outline-none"
          />
        )}
      </div>
    </div>
  );
}

export function BotDocNativeBody({
  file,
  sourceView = false,
  isActive = true,
}: {
  readonly file: PreviewFile;
  readonly sourceView?: boolean;
  readonly isActive?: boolean;
}) {
  const { updateFile } = usePreviewPaneActions();
  const queryClient = useQueryClient();
  const meta = file.botDoc;
  const bufferKey = meta ? botDocId(meta.botId, meta.docId) : `botdoc-fallback:${file.id}`;
  const docKind: BotDocKind = meta?.docKind ?? "code";
  const buffer = useDocumentBufferStore((s) => s.entries[bufferKey]);

  const editorRef = useRef<MarkdownDocumentEditorHandle | null>(null);
  const mdScrollRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  // Initialize / reconcile buffer with BotDoc content & version.
  const openedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!meta) return;
    if (openedRef.current !== bufferKey) {
      openedRef.current = bufferKey;
      openDocumentBuffer({
        docId: bufferKey,
        kind: "botDoc",
        content: file.content,
        botId: meta.botId,
        botDocId: meta.docId,
        version: meta.version,
      });
    } else {
      receiveExternalDocumentContent(bufferKey, {
        content: file.content,
        version: meta.version,
      });
    }
  }, [bufferKey, file.content, meta]);

  // Register autosave saver.
  useEffect(() => {
    if (!meta || docKind === "csv") return;
    return registerDocumentSaver(bufferKey, ({ content, baseVersion, force }) =>
      saveBotDocText({
        botId: meta.botId,
        botDocId: meta.docId,
        content,
        baseVersion,
        force,
        queryClient,
        onSaved: (savedDoc) => {
          updateFile(file.id, (prev) => applySavedBotDoc(prev, savedDoc));
        },
      }),
    );
  }, [bufferKey, docKind, file.id, meta, queryClient, updateFile]);

  const usingMarkdownEditor = docKind === "markdown" && !sourceView;
  useEffect(() => {
    if (!usingMarkdownEditor) return;
    return registerDocumentSnapshot(bufferKey, () => editorRef.current?.read() ?? null);
  }, [bufferKey, usingMarkdownEditor]);

  // Flush synchronously when deactivated or unmounted.
  const prevActiveRef = useRef(isActive);
  useEffect(() => {
    if (prevActiveRef.current && !isActive) {
      void flushDocument(bufferKey, { reason: "botdoc-deactivated" });
    }
    prevActiveRef.current = isActive;
  }, [bufferKey, isActive]);

  useEffect(() => {
    return () => {
      void flushDocument(bufferKey, { reason: "botdoc-unmount" });
    };
  }, [bufferKey]);

  // Scroll memory.
  useLayoutEffect(() => {
    const el = usingMarkdownEditor ? mdScrollRef.current : textareaRef.current;
    if (!el) return;
    const saved = useDocumentBufferStore.getState().entries[bufferKey]?.scrollTop ?? 0;
    if (saved > 0 && el.scrollTop === 0) el.scrollTop = saved;
    return attachScrollMemory(el, file.id);
  }, [bufferKey, file.id, usingMarkdownEditor]);

  // ⌘S immediate flush.
  useEffect(() => {
    if (!isActive || docKind === "csv") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "s") return;
      if (event.shiftKey || event.altKey || !fileEditorOwnsSave()) return;
      event.preventDefault();
      void flushDocument(bufferKey, { reason: "cmd-s" });
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [bufferKey, docKind, isActive]);

  const handleDraftChange = useCallback(
    (next: string) => updateDocumentDraft(bufferKey, next),
    [bufferKey],
  );
  // Decided by the bot's version, never mid-typing (a long line doesn't swap editors).
  const codeFits = useMemo(() => codeEditorFits(file.content), [file.content]);

  if (!meta) return null;

  if (docKind === "csv" && !sourceView) {
    return (
      <Suspense
        fallback={
          <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
            <Loader2Icon className="mr-2 size-4 animate-spin" />
            Loading table…
          </div>
        }
      >
        <LazyCsvNativeTableEditor
          key={file.id}
          file={file}
          effectiveEnvironmentId={null}
          initialContent={file.content}
        />
      </Suspense>
    );
  }

  const liveContent = buffer?.draftContent ?? file.content;

  return (
    <div
      data-file-editor="true"
      data-testid="bot-doc-editor"
      className="flex h-full min-h-0 flex-col"
    >
      <DocumentConflictBanner docId={bufferKey} sourceLabel="bot" />
      <div className="min-h-0 flex-1">
        {docKind === "markdown" ? (
          sourceView && codeFits ? (
            <LazyCodeEditor
              key={bufferKey}
              docId={bufferKey}
              initialValue={liveContent}
              fileName={file.name.toLowerCase().endsWith(".md") ? file.name : `${file.name}.md`}
              label={`Source of ${file.name}`}
            />
          ) : sourceView ? (
            <textarea
              ref={textareaRef}
              value={liveContent}
              spellCheck={false}
              aria-label={`Source of ${file.name}`}
              onChange={(event) => handleDraftChange(event.target.value)}
              onScroll={(event) =>
                setDocumentViewport(bufferKey, { scrollTop: event.currentTarget.scrollTop })
              }
              className="h-full w-full resize-none border-0 bg-background p-4 font-mono text-xs leading-relaxed text-foreground outline-none"
            />
          ) : (
            <div
              ref={mdScrollRef}
              onScroll={(event) =>
                setDocumentViewport(bufferKey, { scrollTop: event.currentTarget.scrollTop })
              }
              className="h-full overflow-y-auto"
            >
              <Suspense
                fallback={
                  <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
                    <Loader2Icon className="mr-2 size-4 animate-spin" />
                    Loading editor…
                  </div>
                }
              >
                <LazyMarkdownDocumentEditor
                  key={`${bufferKey}:${buffer?.externalRevision ?? 0}`}
                  ref={editorRef}
                  markdown={liveContent}
                  docId={bufferKey}
                  onInput={() => markDocumentDirtyPending(bufferKey)}
                  label={`Contents of ${file.name}`}
                  className="px-5 py-4 focus:outline-none"
                />
              </Suspense>
            </div>
          )
        ) : docKind === "html" ? (
          <BotDocHtmlSplit
            file={file}
            docId={bufferKey}
            value={liveContent}
            previewOnly={!sourceView}
            codeFits={codeFits}
            onChange={handleDraftChange}
          />
        ) : docKind === "code" && codeFits ? (
          // Highlighted and editable at once.
          <LazyCodeEditor
            key={bufferKey}
            docId={bufferKey}
            initialValue={liveContent}
            fileName={file.name}
            language={meta.language}
            label={`Contents of ${file.name}`}
          />
        ) : (
          <textarea
            ref={textareaRef}
            value={liveContent}
            spellCheck={false}
            placeholder="Start writing…"
            aria-label={`Contents of ${file.name}`}
            onChange={(event) => handleDraftChange(event.target.value)}
            onScroll={(event) =>
              setDocumentViewport(bufferKey, { scrollTop: event.currentTarget.scrollTop })
            }
            className="h-full w-full resize-none border-0 bg-background p-4 font-mono text-xs leading-relaxed text-foreground outline-none placeholder:text-muted-foreground/50"
          />
        )}
      </div>
    </div>
  );
}

/** Backwards-compatible alias for any caller rendering `BotDocEditableBody`. */
export function BotDocEditableBody({ file }: { file: PreviewFile }) {
  return <BotDocNativeBody key={file.id} file={file} isActive />;
}
