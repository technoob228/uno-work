/**
 * Top path bar for file tabs in PreviewPane.
 *
 * - Fixes "Back to <folder> in Files" so it opens the file's actual parent folder
 *   instead of jumping to `~` Home.
 * - Displays the calm Google Docs-style `DocumentStatusPill` (no clunky Edit button).
 * - Flushes active dirty buffers before Download so downloaded files match live edits.
 */
import {
  ArrowLeftIcon,
  CheckIcon,
  ChevronRightIcon,
  CodeXmlIcon,
  CopyIcon,
  DownloadIcon,
  ExternalLinkIcon,
  EyeIcon,
  FolderIcon,
  Loader2Icon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { flushDocument, getLiveDocumentContent } from "../../documentBuffer/documentBufferStore";
import { DocumentStatusPill } from "../../documentBuffer/DocumentStatusPill";
import { useFeatureFlag } from "../../hooks/useFeatureFlags";
import { cn } from "../../lib/utils";
import { previewFileHasCodeEditor } from "../codeEditor/codeEditorPolicy";
import { Tooltip, TooltipPopup, TooltipProvider, TooltipTrigger } from "../ui/tooltip";
import { FileOpenShareButton } from "./FileShareMenu";
import {
  canOpenInLocalEditor,
  downloadPreviewFile,
  openFileInEditor,
} from "./PreviewBodyRenderers";
import {
  DUAL_VIEW_KINDS,
  type PreviewFile,
  usePreviewPaneActions,
  usePreviewPaneSelector,
} from "./PreviewPaneContext";
import { previewDownloadSource, previewFileDocId } from "./previewFileUtils";
import { PreviewPinButton } from "./PreviewPinButton";

interface PathSegment {
  readonly label: string;
  readonly path: string;
  readonly key: string;
}

export function buildPathSegments(rawPath: string): PathSegment[] {
  const homeMatch = rawPath.match(/^\/(?:Users|home)\/[^/]+/);
  const homePrefix = homeMatch ? homeMatch[0] : null;
  const remainder = homePrefix ? rawPath.slice(homePrefix.length) : rawPath;
  const remainderParts = remainder.split(/[\\/]/).filter(Boolean);
  const segments: PathSegment[] = [];
  let acc = "";
  if (homePrefix) {
    acc = homePrefix;
    segments.push({ label: "~", path: acc, key: "~" });
  } else if (rawPath.startsWith("/")) {
    acc = "";
  }
  remainderParts.forEach((label, index) => {
    acc = `${acc}/${label}`;
    segments.push({ label, path: acc, key: `${label}-${index}` });
  });
  return segments;
}

/** Parent folder target for the PathBar back button (never collapses to `~`). */
export function resolveParentFolderTarget(
  rawPath: string,
  projectCwd?: string | undefined,
): string | null {
  const segments = buildPathSegments(rawPath);
  const dirSegments = segments.slice(0, -1);
  if (dirSegments.length > 0) {
    return dirSegments[dirSegments.length - 1]!.path;
  }
  if (rawPath.startsWith("/")) return "/";
  return projectCwd ?? null;
}

export function PathBar({
  file,
  onOpenAt,
}: {
  readonly file: PreviewFile;
  readonly onOpenAt: (path: string | null) => void;
}) {
  const { toggleSourceView } = usePreviewPaneActions();
  const currentChatEnvironmentId = usePreviewPaneSelector((s) => s.currentChatEnvironmentId);
  const sourceViewFileIds = usePreviewPaneSelector((s) => s.sourceViewFileIds);

  const rawPath = file.path ?? file.name;
  const segments = useMemo(() => buildPathSegments(rawPath), [rawPath]);
  const fileSegment = segments.length > 0 ? segments[segments.length - 1]! : null;
  const dirSegments = segments.slice(0, -1);
  const folderTarget = useMemo(
    () => resolveParentFolderTarget(rawPath, file.projectCwd),
    [file.projectCwd, rawPath],
  );
  const docId = useMemo(
    () => previewFileDocId(file, currentChatEnvironmentId ?? null),
    [currentChatEnvironmentId, file],
  );

  const [copied, setCopied] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const isSourceView = sourceViewFileIds.includes(file.id);
  // A computer's code file is highlighted and editable at once: nothing to toggle.
  const canToggleView =
    (DUAL_VIEW_KINDS.has(file.kind) || file.kind === "text") &&
    (Boolean(file.content) || Boolean(file.path)) &&
    !previewFileHasCodeEditor(file);

  const toggleLabels = useMemo(() => {
    if (file.kind === "html" || file.kind === "mermaid" || file.kind === "svg") {
      return isSourceView
        ? { aria: "Show editor and preview", tip: "Edit", showEye: false }
        : { aria: "Preview only", tip: "Preview only", showEye: true };
    }
    if (file.kind === "text" || file.kind === "json") {
      return isSourceView
        ? { aria: "Back to editor", tip: "Edit", showEye: false }
        : { aria: "Syntax highlighted view", tip: "Highlighted view", showEye: true };
    }
    return isSourceView
      ? { aria: "Show document", tip: "Document", showEye: true }
      : { aria: "Show source", tip: "Source", showEye: false };
  }, [file.kind, isSourceView]);

  useEffect(() => {
    if (!copied) return;
    const timeout = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timeout);
  }, [copied]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [rawPath]);

  const handleCopyPath = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(rawPath);
      setCopied(true);
    } catch {
      // ignore copy failures
    }
  }, [rawPath]);

  const downloadSource = useMemo(
    () => previewDownloadSource(file, currentChatEnvironmentId ?? null),
    [file, currentChatEnvironmentId],
  );
  const [downloading, setDownloading] = useState(false);
  const fileShareOn = useFeatureFlag("fileShareButton");

  const handleDownload = useCallback(async () => {
    if (!downloadSource) return;
    setDownloading(true);
    try {
      // Flush active edits first so downloaded bytes match what's on screen.
      if (docId) {
        const flushed = await flushDocument(docId, { reason: "download" });
        if (!flushed) {
          const liveText = getLiveDocumentContent(docId);
          if (liveText !== null) {
            await downloadPreviewFile(file, { kind: "content", content: liveText });
            return;
          }
        }
      }
      await downloadPreviewFile(file, downloadSource);
    } finally {
      setDownloading(false);
    }
  }, [docId, downloadSource, file]);

  return (
    <div
      className={cn(
        "flex h-8 shrink-0 items-center gap-1 border-b border-border bg-card px-2 text-xs",
        fileShareOn && "relative z-10",
      )}
      title={rawPath}
    >
      <button
        type="button"
        onClick={() => onOpenAt(folderTarget)}
        aria-label={
          dirSegments.length > 0
            ? `Back to ${dirSegments[dirSegments.length - 1]!.label} in Files`
            : "Back to Files"
        }
        title={
          dirSegments.length > 0
            ? `Back to ${dirSegments[dirSegments.length - 1]!.label} in Files`
            : "Back to Files"
        }
        data-testid="preview-back-to-folder"
        className="flex shrink-0 cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
      >
        <ArrowLeftIcon className="size-3" />
        <FolderIcon className="size-3.5" />
      </button>
      <div
        ref={scrollRef}
        className="scrollbar-hide flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto font-mono text-2xs text-muted-foreground"
      >
        {dirSegments.map((entry) => (
          <span key={entry.key} className="flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              onClick={() => onOpenAt(entry.path)}
              className="rounded px-1 py-0.5 hover:bg-accent hover:text-foreground"
            >
              {entry.label}
            </button>
            <ChevronRightIcon className="size-3 opacity-40" />
          </span>
        ))}
        <span className="shrink-0 px-1 py-0.5 font-medium text-foreground">
          {fileSegment?.label ?? file.name}
        </span>
      </div>
      <DocumentStatusPill docId={docId} className="mr-0.5" />
      <TooltipProvider delay={0} closeDelay={0}>
        {canToggleView ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  onClick={() => toggleSourceView(file.id)}
                  aria-label={toggleLabels.aria}
                  data-testid="preview-toggle-view"
                  className="inline-flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  {toggleLabels.showEye ? (
                    <EyeIcon className="size-3.5" />
                  ) : (
                    <CodeXmlIcon className="size-3.5" />
                  )}
                </button>
              }
            />
            <TooltipPopup side="bottom">{toggleLabels.tip}</TooltipPopup>
          </Tooltip>
        ) : null}
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                onClick={handleCopyPath}
                aria-label="Copy path"
                className="inline-flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                {copied ? (
                  <CheckIcon className="size-3.5 text-emerald-500" />
                ) : (
                  <CopyIcon className="size-3.5" />
                )}
              </button>
            }
          />
          <TooltipPopup side="bottom">{copied ? "Copied!" : "Copy path"}</TooltipPopup>
        </Tooltip>
        <PreviewPinButton file={file} />
        {downloadSource ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  onClick={handleDownload}
                  disabled={downloading}
                  aria-label="Download"
                  data-testid="preview-download"
                  className="inline-flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {downloading ? (
                    <Loader2Icon className="size-3.5 animate-spin" />
                  ) : (
                    <DownloadIcon className="size-3.5" />
                  )}
                </button>
              }
            />
            <TooltipPopup side="bottom">Download</TooltipPopup>
          </Tooltip>
        ) : null}
        {fileShareOn ? (
          <FileOpenShareButton
            file={file}
            environmentId={currentChatEnvironmentId}
            onOpenInEditor={openFileInEditor}
          />
        ) : canOpenInLocalEditor(file, currentChatEnvironmentId) ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  onClick={() => file.path && openFileInEditor(file.path)}
                  disabled={!file.path}
                  aria-label="Open file in default editor"
                  className="inline-flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <ExternalLinkIcon className="size-3.5" />
                </button>
              }
            />
            <TooltipPopup side="bottom">Open file</TooltipPopup>
          </Tooltip>
        ) : null}
      </TooltipProvider>
    </div>
  );
}
