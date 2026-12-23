/**
 * Unified Google Docs-style native editor & viewer for computer files inside PreviewPane.
 *
 * - Opens Markdown, plain text, code, JSON, YAML, HTML, Mermaid, SVG, CSV, and
 *   UTF-8 extensionless files directly editable with zero Edit/Save gate
 *   (HTML, Mermaid and SVG show the page first; the path bar opens their source).
 * - Backed by `DocumentBufferStore` (800ms autosave, 4s maxWait, crash-proof
 *   draftJournal, external conflict protection, scroll memory, ⌘S immediate flush).
 * - Never unmounts a live editor on background refetch errors.
 * - Refuses editing truncated (>5 MB) or binary files, offering safe full load.
 * - Lazy-loads heavy dependencies (`MarkdownDocumentEditor`, `TableEditor`,
 *   `SpreadsheetPreviewBody`, `DocxPreviewBody`) out of the initial root bundle.
 * - Only invalidates `previewReadFile` when `turnDiffSummaryByThreadId` actually
 *   changes after mount AND touches this file's path.
 */
import { FILESYSTEM_READ_FILE_HARD_MAX_BYTES, type EnvironmentId } from "@t3tools/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2Icon } from "lucide-react";
import {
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
  markDocumentDirtyPending,
  openDocumentBuffer,
  receiveExternalDocumentContent,
  registerDocumentSaver,
  registerDocumentSnapshot,
  saveComputerTextFile,
  setDocumentViewport,
  updateDocumentDraft,
  useDocumentBufferStore,
} from "../../documentBuffer/documentBufferStore";
import { fsDocId } from "../../documentBuffer/draftJournal";
import {
  DocumentConflictBanner,
  DocumentTruncatedBanner,
} from "../../documentBuffer/DocumentStatusPill";
import { readEnvironmentApi } from "../../environmentApi";
import { isPrimaryEnvironmentId } from "../../environments/http/target";
import { reconnectSavedEnvironment } from "../../environments/runtime";
import { useSavedEnvironmentRuntimeStore } from "../../environments/runtime/catalog";
import { analyzeCodeForHighlight } from "../../lib/codeHighlighter";
import { fileEditorOwnsSave } from "../../lib/editableFocus";
import { isMacPlatform, isWindowsPlatform } from "../../lib/utils";
import { useStore } from "../../store";
import type { TurnDiffSummary } from "../../types";
import { codeEditorFits, previewKindEditsAsCode } from "../codeEditor/codeEditorPolicy";
import { LazyCodeEditor } from "../codeEditor/LazyCodeEditor";
import type { MarkdownDocumentEditorHandle } from "../files/openers/MarkdownDocumentEditor";
import { ScrollArea } from "../ui/scroll-area";
import { CodeFileView } from "./CodeFileView";
import { HtmlFileFrame } from "./HtmlFileFrame";
import {
  base64ToBlobUrl,
  HtmlBody,
  MarkdownBody,
  MermaidBody,
  MetadataPlaceholder,
  SvgBody,
  wrapHtmlForPreview,
} from "./PreviewBodyRenderers";
import type { PreviewFile } from "./PreviewPaneContext";
import {
  isLikelyBinaryContent,
  NATIVE_TEXT_EDITABLE_KINDS,
  resolveWriteTarget,
} from "./previewFileUtils";
import { attachScrollMemory, MemoizedScrollArea } from "./previewScrollArea";

const LazyMarkdownDocumentEditor = lazy(() =>
  import("../files/openers/MarkdownDocumentEditor").then((mod) => ({
    default: mod.MarkdownDocumentEditor,
  })),
);
const LazyCsvNativeTableEditor = lazy(() =>
  import("./TableEditor").then((mod) => ({ default: mod.CsvNativeTableEditor })),
);
const LazySpreadsheetPreviewBody = lazy(() => import("./SpreadsheetPreviewBody"));
const LazyDocxPreviewBody = lazy(() => import("./DocxPreviewBody"));

const LIVE_PREVIEW_DEBOUNCE_MS = 300;
const COMPUTER_FILE_READ_TIMEOUT_MS = 12_000;
export const COMPUTER_OFFLINE_LABEL = "Computer is offline or unreachable";
export const CLOUD_COMPUTER_DISCONNECTED_LABEL =
  "This file is on a cloud computer that isn't connected right now";

export function formatComputerFileError(
  error: unknown,
  offline: boolean,
  options?: {
    readonly path?: string | undefined;
    readonly isPrimaryEnvironment?: boolean | undefined;
    readonly platform?: string | undefined;
  },
): string {
  if (offline) return COMPUTER_OFFLINE_LABEL;
  const raw = error instanceof Error ? error.message.trim() : "";
  if (
    !raw ||
    /^no data$/i.test(raw) ||
    /unavailable|connection lost|transport|socket|timed out|not connected|failed to fetch|offline|unreachable/i.test(
      raw,
    )
  ) {
    return COMPUTER_OFFLINE_LABEL;
  }
  if (/enoent|no such file|file not found/i.test(raw)) {
    const platform =
      options?.platform ?? (typeof navigator !== "undefined" ? navigator.platform : "");
    const isNonLinux = isMacPlatform(platform) || isWindowsPlatform(platform);
    if (
      options?.isPrimaryEnvironment &&
      isNonLinux &&
      options.path &&
      /^\/home\/unowork(?:\/|$)/.test(options.path)
    ) {
      return CLOUD_COMPUTER_DISCONNECTED_LABEL;
    }
    return "File not found";
  }
  return raw;
}

function readFileWithTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(COMPUTER_OFFLINE_LABEL)), timeoutMs);
    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        window.clearTimeout(timer);
        reject(err);
      },
    );
  });
}

interface ExtendedReadFileResult {
  readonly content: string;
  readonly encoding: "utf8" | "base64";
  readonly size: number;
  readonly truncated: boolean;
  readonly mimeType?: string | undefined;
  readonly sha256?: string | undefined;
  readonly mtimeMs?: number | undefined;
  readonly writable?: boolean | undefined;
}

function useDebouncedValue(value: string, delayMs: number): string {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    if (debounced === value) return;
    const timer = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(timer);
  }, [debounced, delayMs, value]);
  return useDeferredValue(debounced);
}

/** Check whether a new `turnDiffSummaryByThreadId` actually touched `filePath`. */
export function turnDiffTouchesPath(
  prev: Readonly<Record<string, Readonly<Record<string, TurnDiffSummary>>>> | undefined,
  next: Readonly<Record<string, Readonly<Record<string, TurnDiffSummary>>>> | undefined,
  filePath: string,
): boolean {
  if (!next || next === prev) return false;
  const normalized = filePath.replaceAll("\\", "/");
  for (const [threadId, turnsById] of Object.entries(next)) {
    const prevTurns = prev?.[threadId];
    if (prevTurns === turnsById) continue;
    for (const [turnId, summary] of Object.entries(turnsById)) {
      if (prevTurns?.[turnId] === summary) continue;
      for (const file of summary.files) {
        const diffPath = file.path.replaceAll("\\", "/").replace(/^\.\//, "");
        if (
          normalized === diffPath ||
          normalized.endsWith(`/${diffPath}`) ||
          diffPath.endsWith(`/${normalized}`)
        ) {
          return true;
        }
      }
    }
  }
  return false;
}

function LoadingFallback({ label = "Loading…" }: { label?: string }) {
  return (
    <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
      <Loader2Icon className="mr-2 size-4 animate-spin" />
      {label}
    </div>
  );
}

/** Directly editable monospace textarea with Tab indent, scroll memory, and placeholder. */
function NativeTextAreaEditor({
  docId,
  fileId,
  value,
  label,
  mono,
  placeholder,
  onChange,
}: {
  readonly docId: string;
  readonly fileId: string;
  readonly value: string;
  readonly label: string;
  readonly mono: boolean;
  readonly placeholder?: string;
  readonly onChange: (next: string) => void;
}) {
  const ref = useRef<HTMLTextAreaElement | null>(null);
  const savedScrollTop = useDocumentBufferStore((s) => s.entries[docId]?.scrollTop ?? 0);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (savedScrollTop > 0 && el.scrollTop === 0) {
      el.scrollTop = savedScrollTop;
    }
    return attachScrollMemory(el, fileId);
    // Restore only on mount / file change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileId]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Tab" && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      const el = event.currentTarget;
      const start = el.selectionStart;
      const end = el.selectionEnd;
      const next = `${value.slice(0, start)}  ${value.slice(end)}`;
      onChange(next);
      requestAnimationFrame(() => {
        el.selectionStart = el.selectionEnd = start + 2;
      });
    }
  };

  return (
    <textarea
      ref={ref}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      onScroll={(event) => setDocumentViewport(docId, { scrollTop: event.currentTarget.scrollTop })}
      onKeyDown={handleKeyDown}
      spellCheck={!mono}
      placeholder={placeholder ?? "Start writing…"}
      aria-label={label}
      data-testid="native-text-editor"
      className={
        mono
          ? "h-full w-full resize-none border-0 bg-background p-4 font-mono text-xs leading-relaxed text-foreground outline-none placeholder:text-muted-foreground/50"
          : "h-full w-full resize-none border-0 bg-background p-4 font-sans text-sm leading-relaxed text-foreground outline-none placeholder:text-muted-foreground/50"
      }
    />
  );
}

/** HTML, Mermaid, and SVG: the rendered page alone, or (source view) with its live editable source below. */
function LiveVisualSplitEditor({
  file,
  docId,
  value,
  unsaved,
  previewOnly,
  codeFits,
  onChange,
}: {
  readonly file: PreviewFile;
  readonly docId: string;
  readonly value: string;
  /** `value` has edits the file on disk doesn't have yet. */
  readonly unsaved: boolean;
  readonly previewOnly: boolean;
  /** The source edits in the code editor (else the plain textarea). */
  readonly codeFits: boolean;
  readonly onChange: (next: string) => void;
}) {
  const debounced = useDebouncedValue(value, LIVE_PREVIEW_DEBOUNCE_MS);

  const previewNode =
    file.kind === "html" ? (
      <HtmlBody file={file} content={debounced} />
    ) : file.kind === "mermaid" ? (
      <MermaidBody file={file} content={debounced} />
    ) : (
      <SvgBody file={file} content={debounced} />
    );

  if (previewOnly) {
    // The folder-served page is the file on disk: until edits are saved, draw their text.
    if (file.kind === "html" && !unsaved) {
      return (
        <HtmlFileFrame
          name={file.name}
          environmentId={file.environmentId}
          path={file.path}
          content={value}
          fallbackSrcDoc={wrapHtmlForPreview(value)}
        />
      );
    }
    return <div className="h-full min-h-0">{previewNode}</div>;
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1 border-b border-border">{previewNode}</div>
      <div className="min-h-0 flex-1">
        {codeFits ? (
          <LazyCodeEditor
            key={docId}
            docId={docId}
            initialValue={value}
            fileName={file.name}
            label={`Source of ${file.name}`}
          />
        ) : (
          <NativeTextAreaEditor
            docId={docId}
            fileId={`${file.id}#source`}
            value={value}
            label={`Source of ${file.name}`}
            mono
            onChange={onChange}
          />
        )}
      </div>
    </div>
  );
}

/** Native Google Docs-style UTF-8 document editor bound to `DocumentBufferStore`. */
function NativeUtf8DocumentBody({
  file,
  environmentId,
  data,
  sourceView,
  isActive,
  canLoadFull,
  loadingFull,
  onLoadFull,
}: {
  readonly file: PreviewFile;
  readonly environmentId: EnvironmentId;
  readonly data: ExtendedReadFileResult;
  readonly sourceView: boolean;
  readonly isActive: boolean;
  readonly canLoadFull: boolean;
  readonly loadingFull: boolean;
  readonly onLoadFull: () => void;
}) {
  const queryClient = useQueryClient();
  const path = file.path!;
  const docId = fsDocId(environmentId, path);
  const buffer = useDocumentBufferStore((s) => s.entries[docId]);
  const writeTarget = useMemo(() => resolveWriteTarget(file), [file]);
  const binary = useMemo(() => isLikelyBinaryContent(data.content), [data.content]);
  const minifiedAnalysis = useMemo(
    () => (file.kind === "md" ? null : analyzeCodeForHighlight(data.content)),
    [data.content, file.kind],
  );
  const isMinified = minifiedAnalysis?.reason === "minified-line";
  // Code, config and markup (and Markdown or HTML source) edit in the code
  // editor; prose `.txt` and files over 5 MB (after "Load full file") keep the
  // plain textarea. Decided by what was loaded, never mid-typing.
  const codeFits = useMemo(() => codeEditorFits(data.content), [data.content]);
  const editsAsCode = codeFits && previewKindEditsAsCode(file.kind, file.name);
  const readonlyReason = data.truncated
    ? "File > 5 MB (showing beginning) — view only"
    : binary
      ? "Binary file — view only"
      : data.writable === false
        ? "File is read-only"
        : !writeTarget
          ? "Cannot write to this path"
          : null;
  const writable = readonlyReason === null && !isMinified;

  const mdEditorRef = useRef<MarkdownDocumentEditorHandle | null>(null);
  const mdScrollRef = useRef<HTMLDivElement | null>(null);

  // Initialize or reconcile buffer with disk content.
  const initializedRef = useRef<string | null>(null);
  useEffect(() => {
    if (initializedRef.current !== docId) {
      initializedRef.current = docId;
      openDocumentBuffer({
        docId,
        kind: "file",
        content: data.content,
        environmentId,
        path,
        sha256: data.sha256 ?? null,
        mtimeMs: data.mtimeMs ?? null,
        truncated: data.truncated,
        readonlyReason,
      });
    } else {
      receiveExternalDocumentContent(docId, {
        content: data.content,
        sha256: data.sha256 ?? null,
        mtimeMs: data.mtimeMs ?? null,
        truncated: data.truncated,
        readonlyReason,
      });
    }
  }, [
    data.content,
    data.mtimeMs,
    data.sha256,
    data.truncated,
    docId,
    environmentId,
    path,
    readonlyReason,
  ]);

  // Register saver for 800ms autosave + flushes.
  useEffect(() => {
    if (!writable) return;
    return registerDocumentSaver(docId, ({ content, baseSha256, force }) =>
      saveComputerTextFile({
        environmentId,
        path,
        writeTarget,
        content,
        baseSha256,
        force,
        queryClient,
      }),
    );
  }, [docId, environmentId, path, queryClient, writable, writeTarget]);

  // Register synchronous snapshot reader while MarkdownDocumentEditor is active.
  const usingMarkdownDocEditor = file.kind === "md" && writable && !sourceView;
  useEffect(() => {
    if (!usingMarkdownDocEditor) return;
    return registerDocumentSnapshot(docId, () => mdEditorRef.current?.read() ?? null);
  }, [docId, usingMarkdownDocEditor]);

  // Snapshot capture on sourceView toggle happens synchronously inside PreviewPaneContext.toggleSourceView
  // and in registerDocumentSnapshot cleanup.

  // Flush synchronously when this tab is hidden or unmounted.
  const prevActiveRef = useRef(isActive);
  useEffect(() => {
    if (prevActiveRef.current && !isActive) {
      void flushDocument(docId, { reason: "tab-deactivated" });
    }
    prevActiveRef.current = isActive;
  }, [docId, isActive]);

  useEffect(() => {
    return () => {
      void flushDocument(docId, { reason: "editor-unmount" });
    };
  }, [docId]);

  // Attach scroll memory to Markdown editor scroll container.
  useLayoutEffect(() => {
    if (!usingMarkdownDocEditor) return;
    const el = mdScrollRef.current;
    if (!el) return;
    const saved = useDocumentBufferStore.getState().entries[docId]?.scrollTop ?? 0;
    if (saved > 0 && el.scrollTop === 0) el.scrollTop = saved;
    return attachScrollMemory(el, file.id);
  }, [docId, file.id, usingMarkdownDocEditor]);

  // ⌘S instant manual flush for the currently active visible editor.
  useEffect(() => {
    if (!isActive || !writable) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "s") return;
      if (event.shiftKey || event.altKey || !fileEditorOwnsSave()) return;
      event.preventDefault();
      void flushDocument(docId, { reason: "cmd-s" });
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [docId, isActive, writable]);

  const handleDraftChange = useCallback(
    (next: string) => updateDocumentDraft(docId, next),
    [docId],
  );

  if (binary) {
    return (
      <MetadataPlaceholder
        file={file}
        environmentId={environmentId}
        label="Binary file — cannot edit as text"
        allowOpenInEditor
      />
    );
  }

  const liveContent = buffer?.draftContent ?? data.content;

  // Read-only or truncated (>5 MB) or minified single-line bundle: safe read-only render!
  if (!writable) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        {data.truncated ? (
          <DocumentTruncatedBanner
            sizeBytes={data.size}
            canLoadFull={canLoadFull}
            loadingFull={loadingFull}
            onLoadFull={onLoadFull}
          />
        ) : null}
        <div className="min-h-0 flex-1">
          {file.kind === "md" && !sourceView ? (
            <MemoizedScrollArea fileId={file.id} className="h-full">
              <MarkdownBody file={file} content={liveContent} />
            </MemoizedScrollArea>
          ) : file.kind === "html" && !sourceView ? (
            <HtmlFileFrame
              name={file.name}
              environmentId={file.environmentId}
              path={file.path}
              content={liveContent}
              fallbackSrcDoc={wrapHtmlForPreview(liveContent)}
            />
          ) : file.kind === "mermaid" && !sourceView ? (
            <MermaidBody file={file} content={liveContent} />
          ) : file.kind === "svg" && !sourceView ? (
            <SvgBody file={file} content={liveContent} />
          ) : (
            <CodeFileView fileId={file.id} fileName={file.name} content={liveContent} />
          )}
        </div>
      </div>
    );
  }

  return (
    <div data-file-editor="true" className="flex h-full min-h-0 flex-col">
      <DocumentConflictBanner docId={docId} sourceLabel="disk" />
      <div className="min-h-0 flex-1">
        {file.kind === "md" ? (
          sourceView ? (
            codeFits ? (
              <LazyCodeEditor
                key={docId}
                docId={docId}
                initialValue={liveContent}
                fileName={file.name}
                label={`Source of ${file.name}`}
              />
            ) : (
              <NativeTextAreaEditor
                docId={docId}
                fileId={`${file.id}#source`}
                value={liveContent}
                label={`Source of ${file.name}`}
                mono
                onChange={handleDraftChange}
              />
            )
          ) : (
            <div
              ref={mdScrollRef}
              onScroll={(event) =>
                setDocumentViewport(docId, { scrollTop: event.currentTarget.scrollTop })
              }
              className="h-full overflow-y-auto"
            >
              <Suspense fallback={<LoadingFallback label="Loading editor…" />}>
                <LazyMarkdownDocumentEditor
                  key={`${docId}:${buffer?.externalRevision ?? 0}`}
                  ref={mdEditorRef}
                  markdown={liveContent}
                  docId={docId}
                  onInput={() => markDocumentDirtyPending(docId)}
                  label={`Contents of ${file.name}`}
                  className="px-5 py-4 focus:outline-none"
                />
              </Suspense>
            </div>
          )
        ) : file.kind === "html" || file.kind === "mermaid" || file.kind === "svg" ? (
          <LiveVisualSplitEditor
            file={file}
            docId={docId}
            value={liveContent}
            unsaved={buffer?.dirty ?? false}
            previewOnly={!sourceView}
            codeFits={codeFits}
            onChange={handleDraftChange}
          />
        ) : editsAsCode || (codeFits && file.kind === "csv") ? (
          // Highlighted and editable at once: no "Highlighted view" switch.
          <LazyCodeEditor
            key={docId}
            docId={docId}
            initialValue={liveContent}
            fileName={file.name}
            language={file.kind === "json" ? "json" : undefined}
            label={`Contents of ${file.name}`}
          />
        ) : (
          <NativeTextAreaEditor
            docId={docId}
            fileId={file.id}
            value={liveContent}
            label={`Contents of ${file.name}`}
            mono={file.kind !== "text" || !/\.txt$/i.test(file.name)}
            onChange={handleDraftChange}
          />
        )}
      </div>
    </div>
  );
}

/** Disk-backed computer file body: reads, watches, hot-reloads, and renders native editor/viewer. */
export function ComputerFileBody({
  file,
  environmentId,
  sourceView,
  isActive,
}: {
  readonly file: PreviewFile;
  readonly environmentId: EnvironmentId;
  readonly sourceView: boolean;
  readonly isActive: boolean;
}) {
  const path = file.path!;
  const docId = fsDocId(environmentId, path);
  const queryClient = useQueryClient();
  const [fullLoadMaxBytes, setFullLoadMaxBytes] = useState<number | null>(null);
  const existingBuffer = useDocumentBufferStore((s) => s.entries[docId]);

  const turnDiffSummaryByThreadId = useStore(
    (s) => s.environmentStateById[environmentId]?.turnDiffSummaryByThreadId,
  );
  const prevTurnDiffRef = useRef(turnDiffSummaryByThreadId);

  // Only invalidate when `turnDiffSummaryByThreadId` actually changes AFTER mount AND touches `path`.
  useEffect(() => {
    const prev = prevTurnDiffRef.current;
    prevTurnDiffRef.current = turnDiffSummaryByThreadId;
    if (prev === turnDiffSummaryByThreadId) return;
    if (turnDiffTouchesPath(prev, turnDiffSummaryByThreadId, path)) {
      void queryClient.invalidateQueries({ queryKey: ["previewReadFile", environmentId, path] });
    }
  }, [environmentId, path, queryClient, turnDiffSummaryByThreadId]);

  // Live watchFile subscription: refreshes cleanly on disk changes (without clobbering dirty edits!).
  useEffect(() => {
    const api = readEnvironmentApi(environmentId);
    if (!api) return;
    const onChanged = () => {
      void queryClient.invalidateQueries({ queryKey: ["previewReadFile", environmentId, path] });
    };
    return api.filesystem.watchFile({ path }, onChanged, { onResubscribe: onChanged });
  }, [environmentId, path, queryClient]);

  const queryKey = useMemo(
    () =>
      fullLoadMaxBytes
        ? (["previewReadFile", environmentId, path, fullLoadMaxBytes] as const)
        : (["previewReadFile", environmentId, path] as const),
    [environmentId, fullLoadMaxBytes, path],
  );

  const savedRuntime = useSavedEnvironmentRuntimeStore((s) => s.byId[environmentId]);
  const isRemoteEnv = !isPrimaryEnvironmentId(environmentId);
  const envKnownOffline =
    isRemoteEnv &&
    (readEnvironmentApi(environmentId) === null ||
      savedRuntime?.connectionState === "disconnected" ||
      savedRuntime?.connectionState === "error");

  const { data, isPending, isError, error, isFetching, refetch } =
    useQuery<ExtendedReadFileResult | null>({
      queryKey,
      queryFn: async () => {
        const api = readEnvironmentApi(environmentId);
        if (!api) throw new Error(COMPUTER_OFFLINE_LABEL);
        if (
          isRemoteEnv &&
          (savedRuntime?.connectionState === "disconnected" ||
            savedRuntime?.connectionState === "error")
        ) {
          throw new Error(COMPUTER_OFFLINE_LABEL);
        }
        const res = await readFileWithTimeout(
          api.filesystem.readFile({
            path,
            ...(fullLoadMaxBytes ? { maxBytes: fullLoadMaxBytes } : {}),
          }),
          COMPUTER_FILE_READ_TIMEOUT_MS,
        );
        return (res as ExtendedReadFileResult | null) ?? null;
      },
      staleTime: 30_000,
      retry: 0,
      refetchOnWindowFocus: false,
    });

  // Retry on a computer known to be offline reconnects it first; a refetch alone
  // would only repeat the same "offline" answer.
  const retry = useCallback(() => {
    if (!envKnownOffline || !savedRuntime) {
      void refetch();
      return;
    }
    void reconnectSavedEnvironment(environmentId)
      .catch(() => undefined)
      .finally(() => void refetch());
  }, [envKnownOffline, environmentId, refetch, savedRuntime]);

  const blobUrl = useMemo(() => {
    if (!data || data.encoding !== "base64") return undefined;
    const mime =
      file.kind === "pdf" ? "application/pdf" : (data.mimeType ?? "application/octet-stream");
    return base64ToBlobUrl(data.content, mime);
  }, [data, file.kind]);

  useEffect(() => {
    return () => {
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, [blobUrl]);

  // NEVER unmount a live/dirty editor when a background refetch fails!
  if (isPending && !data && !existingBuffer) {
    if (envKnownOffline) {
      return (
        <MetadataPlaceholder
          file={file}
          environmentId={environmentId}
          label={COMPUTER_OFFLINE_LABEL}
          onRetry={retry}
          retrying={isFetching}
        />
      );
    }
    return <LoadingFallback label="Loading file…" />;
  }
  if (isError && !data && !existingBuffer) {
    return (
      <MetadataPlaceholder
        file={file}
        environmentId={environmentId}
        label={formatComputerFileError(error, envKnownOffline, {
          path,
          isPrimaryEnvironment: !isRemoteEnv,
        })}
        onRetry={retry}
        retrying={isFetching}
      />
    );
  }
  if (!data) {
    if (existingBuffer) {
      // Keep live buffer mounted even if a reconnect is still loading fresh disk metadata.
      const fallbackData: ExtendedReadFileResult = {
        content: existingBuffer.baseContent,
        encoding: "utf8",
        size: existingBuffer.baseContent.length,
        truncated: existingBuffer.truncated,
      };
      return (
        <NativeUtf8DocumentBody
          key={file.id}
          file={file}
          environmentId={environmentId}
          data={fallbackData}
          sourceView={sourceView}
          isActive={isActive}
          canLoadFull={false}
          loadingFull={false}
          onLoadFull={() => undefined}
        />
      );
    }
    return (
      <MetadataPlaceholder
        file={file}
        environmentId={environmentId}
        label={COMPUTER_OFFLINE_LABEL}
        onRetry={retry}
        retrying={isFetching}
      />
    );
  }

  const canLoadFull =
    data.truncated && fullLoadMaxBytes === null && data.size <= FILESYSTEM_READ_FILE_HARD_MAX_BYTES;
  const handleLoadFull = () => {
    setFullLoadMaxBytes(Math.min(FILESYSTEM_READ_FILE_HARD_MAX_BYTES, Math.max(data.size, 1)));
  };

  if (data.encoding === "utf8") {
    if (file.kind === "csv" && !sourceView) {
      return (
        <Suspense fallback={<LoadingFallback label="Loading table…" />}>
          <LazyCsvNativeTableEditor
            key={file.id}
            file={file}
            effectiveEnvironmentId={environmentId}
            initialContent={data.content}
            truncated={data.truncated}
            sizeBytes={data.size}
            canLoadFull={canLoadFull}
            loadingFull={isFetching && fullLoadMaxBytes !== null}
            onLoadFull={handleLoadFull}
          />
        </Suspense>
      );
    }
    if (NATIVE_TEXT_EDITABLE_KINDS.has(file.kind) || file.kind === "csv") {
      return (
        <NativeUtf8DocumentBody
          key={file.id}
          file={file}
          environmentId={environmentId}
          data={data}
          sourceView={sourceView}
          isActive={isActive}
          canLoadFull={canLoadFull}
          loadingFull={isFetching && fullLoadMaxBytes !== null}
          onLoadFull={handleLoadFull}
        />
      );
    }
  }

  if (data.encoding === "base64" && blobUrl) {
    if (file.kind === "xlsx") {
      return (
        <Suspense fallback={<LoadingFallback label="Loading spreadsheet…" />}>
          <LazySpreadsheetPreviewBody
            key={file.id}
            file={file}
            content={data.content}
            sourceTruncated={data.truncated}
          />
        </Suspense>
      );
    }
    if (file.kind === "docx") {
      return (
        <Suspense fallback={<LoadingFallback label="Loading document…" />}>
          <LazyDocxPreviewBody key={file.id} file={file} base64={data.content} />
        </Suspense>
      );
    }
    if (file.kind === "svg") {
      return <SvgBody file={file} blobUrl={blobUrl} />;
    }
    if (file.kind === "pdf") {
      // oxlint-disable-next-line react/iframe-missing-sandbox -- Chromium refuses to render its built-in PDF viewer inside sandboxed frames
      return <iframe title={file.name} src={blobUrl} className="h-full w-full border-0" />;
    }
    if (file.kind === "html") {
      return (
        <iframe title={file.name} src={blobUrl} sandbox="" className="h-full w-full border-0" />
      );
    }
    if (file.kind === "image") {
      return (
        <ScrollArea className="h-full">
          <div className="flex h-full items-center justify-center p-4">
            <img src={blobUrl} alt={file.name} className="max-h-full max-w-full object-contain" />
          </div>
        </ScrollArea>
      );
    }
  }

  return (
    <MetadataPlaceholder
      file={file}
      environmentId={environmentId}
      label="This format isn't supported yet"
      allowOpenInEditor
    />
  );
}
