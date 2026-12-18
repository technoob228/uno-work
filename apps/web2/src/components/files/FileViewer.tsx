/**
 * A file opened in Files: the header (name, what it is, actions) and the
 * opener picked for it — viewer by default, the opener's editor after Edit
 * (beside the tree, text-like files open straight in the editor).
 *
 * Reliability invariants:
 * - Always keys `<Editor>` and `<opener.View>` by `${environmentId}:${path}`
 *   so switching files never reuses stale uncontrolled DOM/refs.
 * - Never unmounts a live viewer/editor on a transient background `stat.isError`
 *   when cached `entry` data already exists (e.g. cloud box sleep / reconnect).
 * - Dispatches `uno:flush-document-buffers` synchronously before every file
 *   switch, close, mode transition, download, share, rename, move, or delete.
 */
import type { EnvironmentId, FilesEntry } from "@t3tools/contracts";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeftIcon,
  CopyIcon,
  DownloadIcon,
  EllipsisIcon,
  FolderInputIcon,
  PencilIcon,
  RefreshCwIcon,
  Share2Icon,
  TextCursorInputIcon,
  Trash2Icon,
  UploadIcon,
  WifiOffIcon,
  XIcon,
} from "lucide-react";
import { useNavigate } from "@tanstack/react-router";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import { isElectron } from "../../env";
import { isOfficeFile } from "../office/officeFormats";
import { PinPathButton } from "./PinPathButton";

import { cn } from "../../lib/utils";
import { uploadFilesFromFileList } from "../../projectUploadPickers";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { toastManager } from "../ui/toast";
import { fileOpenersVersion, resolveFileOpener, subscribeFileOpeners } from "./fileOpeners";
import {
  FILE_KIND_ICON,
  FILE_KIND_LABEL,
  FILE_KIND_TINT,
  fileExtension,
  fileKindOf,
  formatFileSize,
  editsInline,
  formatModified,
} from "./fileTypes";
import {
  dispatchFlushDocumentBuffers,
  downloadFile,
  filesStatQueryOptions,
  isFilesEnvironmentOffline,
  recordFileOpened,
} from "./filesApi";
import { makeFileSource } from "./fileSource";
import { statFromListings } from "./filesPrefetch";
import { ViewerLoading, ViewerMessage } from "./openers/common";
import type { useFilesUploads } from "./FilesUploads";

function isMissingFileError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /not found|enoent|no such file|404|isn't there|does not exist/i.test(message);
}

export function FileViewer({
  environmentId,
  path,
  uploads,
  onBack,
  onShare,
  onRename,
  onMove,
  onDelete,
  embedded = false,
  editInline = false,
  viewSwitch,
  onUnsavedChange,
  onBeforeFlush,
  startEditing = false,
  onCopyPath,
  onClose,
}: {
  environmentId: EnvironmentId;
  path: string;
  uploads: ReturnType<typeof useFilesUploads>;
  onBack: () => void;
  onShare: (entry: FilesEntry) => void;
  onRename: (entry: FilesEntry) => void;
  onMove: (entry: FilesEntry) => void;
  onDelete: (entry: FilesEntry) => void;
  /** Shown beside a tree (Files → Tree): no way back, the tree is the way. */
  embedded?: boolean;
  /**
   * Text, markdown and code open straight in their editor (Files → Tree /
   * Recent, Misha 14.10): no Edit click, ⌘S saves and the editor stays.
   */
  editInline?: boolean;
  /** The List | Tree switch, when the header should carry it. */
  viewSwitch?: ReactNode;
  /** True while the editor holds changes that are not saved yet. */
  onUnsavedChange?: (unsaved: boolean) => void;
  /** Optional hook invoked right before dispatching `uno:flush-document-buffers`. */
  onBeforeFlush?: (path: string) => void;
  /** A document just created: straight into its editor (Misha 16.10 p.9). */
  startEditing?: boolean;
  /** "Copy path" in the file's actions (Misha 16.10 p.10). */
  onCopyPath?: (path: string) => void;
  /**
   * Files 2.0: the file is open beside its folder's list — × at the end of the
   * header closes it (unsaved edits ask first), instead of the back arrow.
   */
  onClose?: () => void;
}) {
  const queryClient = useQueryClient();
  // null = the default: the editor right away for text-like files beside the
  // tree (`editInline`), the viewer otherwise; true/false = the person chose.
  const [editChoice, setEditChoice] = useState<boolean | null>(startEditing ? true : null);
  const [dirty, setDirty] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState<null | (() => void)>(null);

  // Start from the folder listing's entry (no round trip before the file
  // shows); the stat checks it again in the background.
  const listed = statFromListings(queryClient, environmentId, path);
  const stat = useQuery({
    ...filesStatQueryOptions(environmentId, path),
    // Don't kick off background window-focus refetches while actively dirty.
    refetchOnWindowFocus: !dirty,
    ...(listed
      ? { initialData: listed.entry, initialDataUpdatedAt: listed.updatedAt }
      : { placeholderData: keepPreviousData }),
  });
  // Only accept `stat.data` if it belongs to the current `path` (prevents brief
  // cross-file flash when `keepPreviousData` holds the previous file's stat).
  const entry = stat.data && stat.data.path === path ? stat.data : null;

  const onBeforeFlushRef = useRef(onBeforeFlush);
  onBeforeFlushRef.current = onBeforeFlush;

  const flushBuffers = useCallback(() => {
    onBeforeFlushRef.current?.(path);
    dispatchFlushDocumentBuffers(path);
  }, [path]);

  // Safety-net flush when `path` or `environmentId` changes or viewer unmounts.
  useEffect(() => {
    setEditChoice(startEditing ? true : null);
    setDirty(false);
    setConfirmLeave(null);
    return () => {
      onBeforeFlushRef.current?.(path);
      dispatchFlushDocumentBuffers(path);
    };
  }, [path, environmentId, startEditing]);

  useSyncExternalStore(subscribeFileOpeners, fileOpenersVersion, fileOpenersVersion);

  const source = useMemo(
    () => (entry ? makeFileSource({ environmentId, entry, queryClient }) : null),
    // A new modification time means new bytes: rebuild the source.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [environmentId, entry?.path, entry?.modifiedAt, entry?.size, queryClient],
  );
  const opener = source ? resolveFileOpener(source) : null;
  const kind = entry ? fileKindOf(entry.name) : fileKindOf(path.split("/").pop() ?? path);
  const navigate = useNavigate();
  // Word / Excel / PowerPoint edit in Office (the full editor). Office runs from
  // the computer serving the page, so the desktop app keeps the simple editors.
  const inOffice = !isElectron && isOfficeFile(path);
  const Editor = inOffice ? undefined : opener?.Editor;
  const inlineEditor = editInline && Editor !== undefined && editsInline(kind);
  const editing = Editor !== undefined && (editChoice ?? inlineEditor);
  const fileKey = `${environmentId}:${path}`;

  useEffect(() => {
    onUnsavedChange?.(editing && dirty);
  }, [dirty, editing, onUnsavedChange]);

  // Opened in Files: on top of Files → Recent (on this computer, every device).
  useEffect(() => {
    if (entry?.kind === "file") recordFileOpened(environmentId, entry.path);
  }, [entry?.kind, entry?.path, environmentId]);

  const guard = useCallback(
    (action: () => void) => {
      flushBuffers();
      if (editing && dirty) setConfirmLeave(() => action);
      else action();
    },
    [dirty, editing, flushBuffers],
  );

  const closeEditor = useCallback(
    (saved: boolean) => {
      flushBuffers();
      setDirty(false);
      if (saved) void stat.refetch();
      // Edited in place (beside the tree): a save keeps the editor open, like a
      // code editor; Cancel goes back to reading.
      if (saved && inlineEditor) setEditChoice(null);
      else setEditChoice(false);
    },
    [flushBuffers, inlineEditor, stat],
  );

  const uploadNewVersion = () => {
    if (!entry) return;
    const input = document.createElement("input");
    input.type = "file";
    const ext = fileExtension(entry.name);
    if (ext) input.accept = `.${ext}`;
    input.addEventListener("change", () => {
      const picked = input.files ? uploadFilesFromFileList(input.files)[0] : undefined;
      if (!picked) return;
      if (fileExtension(picked.relativePath) !== ext) {
        toastManager.add({
          type: "error",
          title: `Pick a .${ext} file`,
          description: `The new version replaces “${entry.name}”, so it has to be the same kind of file.`,
        });
        return;
      }
      const directory = entry.path.slice(0, entry.path.lastIndexOf("/")) || "/";
      void uploads
        .start({
          targetDir: directory,
          files: [{ ...picked, relativePath: entry.name }],
          onConflict: "replace",
          label: `New version of ${entry.name}`,
        })
        .then((ok) => {
          if (ok) {
            toastManager.add({
              type: "success",
              title: "New version uploaded",
              description: entry.name,
            });
            void stat.refetch();
          }
        });
    });
    input.click();
  };

  const download = () => {
    if (!entry) return;
    flushBuffers();
    void downloadFile(environmentId, entry.path).catch((error: unknown) =>
      toastManager.add({
        type: "error",
        title: "Couldn't download",
        description: error instanceof Error ? error.message : String(error),
      }),
    );
  };

  const Icon = FILE_KIND_ICON[kind];
  const hasEntry = entry !== null && source !== null;
  const envOffline = !hasEntry && isFilesEnvironmentOffline(environmentId);
  const transientStatError = hasEntry && stat.isError;
  const missingFile = !hasEntry && stat.isError && isMissingFileError(stat.error);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="@container flex shrink-0 items-center gap-2 border-b border-border px-3 py-2 sm:px-4">
        {embedded || onClose ? null : (
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Back to folder"
            onClick={() => guard(onBack)}
          >
            <ArrowLeftIcon />
          </Button>
        )}
        <Icon className={cn("size-5 shrink-0", FILE_KIND_TINT[kind])} />
        <div className="min-w-0 flex-1">
          {entry ? (
            // The name is a click to rename it (a new "Untitled N" says so).
            <button
              type="button"
              title="Rename"
              className="block max-w-full cursor-text truncate text-left text-sm font-medium hover:underline"
              onClick={() => guard(() => onRename(entry))}
            >
              {entry.name}
            </button>
          ) : (
            <div className="truncate text-sm font-medium">{path.split("/").pop()}</div>
          )}
          {entry ? (
            <div className="truncate text-xs text-muted-foreground">
              {FILE_KIND_LABEL[kind]} · {formatFileSize(entry.size)} · Updated{" "}
              {formatModified(entry.modifiedAt)}
            </div>
          ) : null}
        </div>
        {viewSwitch}
        {/* Edited in place, the file's actions stay; unsaved edits ask first. */}
        {entry && (!editing || inlineEditor) ? (
          <div className="flex shrink-0 items-center gap-1.5">
            {inOffice ? (
              <Button
                size="sm"
                variant="outline"
                data-testid="files-open-in-office"
                onClick={() => {
                  flushBuffers();
                  void navigate({ to: "/office", search: { path } });
                }}
              >
                <PencilIcon />
                <span className="hidden @xl:inline">Edit in Office</span>
              </Button>
            ) : null}
            {Editor && !editing ? (
              <Button
                size="sm"
                variant="outline"
                title={opener?.editLabel ?? "Edit"}
                aria-label={opener?.editLabel ?? "Edit"}
                onClick={() => {
                  flushBuffers();
                  setEditChoice(true);
                }}
              >
                <PencilIcon />
                <span className="hidden @2xl:inline">{opener?.editLabel ?? "Edit"}</span>
              </Button>
            ) : null}
            <PinPathButton kind="file" path={entry.path} />
            <Button
              size="sm"
              variant="outline"
              title="Download"
              aria-label="Download"
              onClick={download}
            >
              <DownloadIcon />
              <span className="hidden @2xl:inline">Download</span>
            </Button>
            <Button
              size="sm"
              title="Share"
              aria-label="Share"
              onClick={() => {
                flushBuffers();
                onShare(entry);
              }}
            >
              <Share2Icon />
              <span className="hidden @xl:inline">Share</span>
            </Button>
            <Menu>
              <MenuTrigger
                render={<Button size="icon-sm" variant="ghost" aria-label="More actions" />}
              >
                <EllipsisIcon />
              </MenuTrigger>
              <MenuPopup align="end" className="w-56">
                <MenuItem onClick={() => guard(uploadNewVersion)}>
                  <UploadIcon />
                  Upload a new version
                </MenuItem>
                <MenuSeparator />
                <MenuItem onClick={() => guard(() => onRename(entry))}>
                  <TextCursorInputIcon />
                  Rename
                </MenuItem>
                {onCopyPath ? (
                  <MenuItem onClick={() => onCopyPath(entry.path)}>
                    <CopyIcon />
                    Copy path
                  </MenuItem>
                ) : null}
                <MenuItem onClick={() => guard(() => onMove(entry))}>
                  <FolderInputIcon />
                  Move
                </MenuItem>
                <MenuItem variant="destructive" onClick={() => guard(() => onDelete(entry))}>
                  <Trash2Icon />
                  Delete
                </MenuItem>
              </MenuPopup>
            </Menu>
          </div>
        ) : null}
        {onClose ? (
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Close"
            title="Close (Esc)"
            data-testid="file-viewer-close"
            onClick={() => guard(onClose)}
          >
            <XIcon />
          </Button>
        ) : null}
      </header>
      {transientStatError ? (
        <div
          data-testid="file-viewer-transient-error"
          className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-muted/50 px-4 py-1.5 text-xs text-muted-foreground"
        >
          <span className="flex min-w-0 items-center gap-2">
            <WifiOffIcon className="size-3.5 shrink-0" />
            <span className="truncate">
              Connection interrupted — your open file stays right here.
            </span>
          </span>
          <Button size="xs" variant="outline" onClick={() => void stat.refetch()}>
            <RefreshCwIcon />
            Retry
          </Button>
        </div>
      ) : null}
      {entry && !editing && !inOffice && opener?.editOutsideHint ? (
        <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border bg-muted/40 px-4 py-2 text-xs text-muted-foreground">
          <span className="min-w-0 flex-1">{opener.editOutsideHint}</span>
          <span className="flex gap-1.5">
            <Button size="xs" variant="outline" onClick={download}>
              <DownloadIcon />
              Download to edit
            </Button>
            <Button size="xs" variant="outline" onClick={uploadNewVersion}>
              <UploadIcon />
              Upload new version
            </Button>
          </span>
        </div>
      ) : null}
      <div className="min-h-0 flex-1">
        {!hasEntry && stat.isPending && !envOffline ? (
          <ViewerLoading />
        ) : !hasEntry ? (
          <ViewerMessage
            kind={kind}
            title={
              missingFile
                ? "This file isn't there anymore"
                : envOffline
                  ? "Computer is offline or unreachable"
                  : "Couldn't reach this file"
            }
            tone="error"
          >
            <p>
              {envOffline
                ? "Switch to an online computer or retry once it reconnects."
                : stat.error instanceof Error
                  ? stat.error.message
                  : "It may have been moved or deleted."}
            </p>
            <div className="mt-4 flex items-center justify-center gap-2">
              {!missingFile ? (
                <Button size="sm" variant="outline" onClick={() => void stat.refetch()}>
                  <RefreshCwIcon />
                  Try again
                </Button>
              ) : null}
              <Button size="sm" variant="outline" onClick={onClose ?? onBack}>
                {onClose ? "Close" : "Back to folder"}
              </Button>
            </div>
          </ViewerMessage>
        ) : !opener ? (
          <ViewerMessage kind={kind} title="This file is too big to open in the browser">
            Download it to open it on your device.
          </ViewerMessage>
        ) : editing && Editor ? (
          <Editor key={fileKey} source={source} onClose={closeEditor} onDirtyChange={setDirty} />
        ) : (
          <opener.View key={fileKey} source={source} />
        )}
      </div>

      <AlertDialog
        open={confirmLeave !== null}
        onOpenChange={(open) => !open && setConfirmLeave(null)}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>Leave without saving?</AlertDialogTitle>
            <AlertDialogDescription>Your changes to this file will be lost.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>Keep editing</AlertDialogClose>
            <Button
              variant="destructive"
              onClick={() => {
                const action = confirmLeave;
                setConfirmLeave(null);
                setEditChoice(false);
                setDirty(false);
                action?.();
              }}
            >
              Discard changes
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
}
