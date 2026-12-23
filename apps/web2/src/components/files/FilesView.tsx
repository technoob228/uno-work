/**
 * Files — the computer's files, like Finder or Google Drive: browse the home
 * folder, open anything (see fileOpeners.ts), edit what the browser can edit,
 * upload and download, and share a file or folder by link.
 *
 * Route: `/files?path=<folder>&file=<file>`. Everything goes through this
 * environment's daemon (`files.*` RPCs and `/api/files/raw`).
 */
import type { EnvironmentId, FilesEntry, FilesListResult, FilesShare } from "@t3tools/contracts";
import { useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronRightIcon,
  CloudIcon,
  CopyIcon,
  DownloadIcon,
  EllipsisIcon,
  EyeIcon,
  EyeOffIcon,
  FileSpreadsheetIcon,
  FileTextIcon,
  FolderInputIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  GlobeIcon,
  LinkIcon,
  Loader2Icon,
  MessageSquarePlusIcon,
  PlusIcon,
  PresentationIcon,
  RefreshCwIcon,
  Share2Icon,
  TextCursorInputIcon,
  Trash2Icon,
  UploadIcon,
  XIcon,
} from "lucide-react";
import { memo, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { usePrimaryEnvironmentId } from "../../environments/primary";
import { useIsMobile } from "../../hooks/useMediaQuery";
import { cn } from "../../lib/utils";
import {
  pickFilesForProjectUpload,
  pickFolderForProjectUpload,
  readDroppedUploadFiles,
} from "../../projectUploadPickers";
import { useShallow } from "zustand/react/shallow";

import { selectProjectsAcrossEnvironments, useStore } from "../../store";
import { machineAppsQueryOptions } from "../computer/computerQueries";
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
import { Checkbox } from "../ui/checkbox";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { SidebarInset } from "../ui/sidebar";
import { Skeleton } from "../ui/skeleton";
import { toastManager } from "../ui/toast";
import { writeFileDrag } from "../files2/moveByDrag";
import { DeleteDialog, MoveDialog, NameDialog } from "./FilesDialogs";
import { FileViewer } from "./FileViewer";
import { FilesNavButtons, useFilesHistory, type FilesHistory } from "./filesHistory";
import {
  effectiveFilesViewMode,
  FilesTree,
  FilesViewSwitch,
  useFilesViewMode,
  type FilesViewMode,
} from "./FilesTree";
import { UploadPanel, useFilesUploads } from "./FilesUploads";
import {
  breadcrumbs,
  dirname,
  FILE_KIND_ICON,
  FILE_KIND_TINT,
  fileKindOf,
  formatFileSize,
  formatModified,
  NATURAL_COLLATOR,
  NEW_FILE_TEMPLATES,
  type NewFileKind,
} from "./fileTypes";
import {
  createFile,
  dispatchFilePathChanged,
  dispatchFlushDocumentBuffers,
  downloadFile,
  filesApi,
  isFilesEnvironmentOffline,
  recordFileOpened,
  filesListQueryOptions,
  filesQueryKeys,
  filesSharesQueryOptions,
  invalidateFileMutation,
} from "./filesApi";
import { prefetchFileForView } from "./filesPrefetch";
import { useVirtualWindow } from "./useProgressiveRows";
import { registerBuiltInFileOpeners } from "./openers";
import { activePanelFilePath, filesOpenTarget, filesPanelBeside } from "./filesPanel";
import type { FilesRouteSearch } from "./filesRouteSearch";
import { computerFileTab } from "../../navigation/useOpenComputerFile";
import { detectFileKind, usePreviewPane } from "../preview/PreviewPaneContext";
import { PinPathButton } from "./PinPathButton";
import { useFolderChats } from "../../hooks/useFolderChats";
import { ShareDialog, SharedLinksDialog } from "./ShareDialog";
import { isOfficeFile, officeDocumentType } from "../office/officeFormats";
import { useFeatureFlag } from "../../hooks/useFeatureFlags";
import { isElectron } from "../../env";
import { untitledFileName } from "./untitledName";
import { CloudBrowser } from "./CloudBrowser";
import { CopyToCloudDialog } from "./CopyToCloudDialog";
import { FilesLocationSwitch, useFilesComputers } from "./FilesLocationSwitch";
import {
  FilesSearchField,
  filesSearchScope,
  focusFilesSearchOnFind,
  notSearchedText,
  resultLocation,
  useFilesSearch,
} from "./FilesSearch";
import { folderTagOf, folderTags, type FolderTag } from "./folderTags";
import { prewarmOfficeEngine, readUsedKinds } from "../office/officePrewarm";
import { SidebarShowButton, SidebarShowButtonHidden } from "../sidebar/SidebarShowButton";

/** Let the listing load first. */
const FILES_OFFICE_PREWARM_DELAY_MS = 2_000;

registerBuiltInFileOpeners();

const INTERNAL_DRAG_TYPE = "application/x-uno-files";
type SortKey = "name" | "modified" | "size";

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong.";
}

function sortEntries(
  entries: ReadonlyArray<FilesEntry>,
  key: SortKey,
  ascending: boolean,
): FilesEntry[] {
  const direction = ascending ? 1 : -1;
  if (key === "modified") {
    const decorated = entries.map((entry) => ({
      entry,
      time: Date.parse(entry.modifiedAt) || 0,
    }));
    decorated.sort((left, right) => {
      if (left.entry.kind !== right.entry.kind) return left.entry.kind === "directory" ? -1 : 1;
      return (
        (left.time - right.time) * direction ||
        NATURAL_COLLATOR.compare(left.entry.name, right.entry.name)
      );
    });
    return decorated.map((item) => item.entry);
  }
  return entries.toSorted((left, right) => {
    if (left.kind !== right.kind) return left.kind === "directory" ? -1 : 1;
    const byName = NATURAL_COLLATOR.compare(left.name, right.name);
    if (key === "size") return (left.size - right.size) * direction || byName;
    return byName * direction;
  });
}

export { NEW_FILE_TEMPLATES, type NewFileKind };

/** "Copy path" in a file's actions (Misha 16.10 p.10): the full path, a short "Path copied". */
function copyPath(path: string) {
  if (!navigator.clipboard?.writeText) return;
  void navigator.clipboard.writeText(path).then(
    () => toastManager.add({ type: "success", title: "Path copied", description: path }),
    (error: unknown) =>
      toastManager.add({ type: "error", title: "Couldn't copy", description: errorText(error) }),
  );
}

type DialogState =
  | { type: "none" }
  | { type: "newFolder" }
  | { type: "rename"; entry: FilesEntry }
  | { type: "move"; entries: FilesEntry[] }
  | { type: "delete"; entries: FilesEntry[] }
  | { type: "share"; entry: FilesEntry }
  | { type: "links" }
  | { type: "toCloud"; entries: FilesEntry[] };

/** The Files screen: the place is the URL (`/files?path=…&file=…`). */
export function FilesView() {
  const search = useSearch({ from: "/_chat/files" });
  const navigate = useNavigate({ from: "/files" });
  const setSearch = useCallback(
    (next: FilesRouteSearch) => void navigate({ search: next }),
    [navigate],
  );
  return <FilesBrowser search={search} setSearch={setSearch} />;
}

/** Files shown as a tab of the right panel, beside a chat (filesPanelTab.ts). */
export interface FilesInPanel {
  readonly environmentId: EnvironmentId | null;
  /**
   * The panel has the whole window (its full-screen mode): Files lays out as
   * on its own screen, a file opening next to the tree. Otherwise the panel
   * is a column: one column at a time, and a file opens as another tab.
   */
  readonly wide: boolean;
  /** False when hosted in a hidden keep-alive tab so popovers/menus close cleanly. */
  readonly active?: boolean;
}

export function FilesBrowser({
  search,
  setSearch: setPlace,
  panel,
}: {
  search: FilesRouteSearch;
  setSearch: (next: FilesRouteSearch) => void;
  panel?: FilesInPanel;
}) {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const activeEnvironmentId = useStore((state) => state.activeEnvironmentId);
  const computers = useFilesComputers();
  // A link can name a computer that is gone: then Files follows the app's, as without one.
  const pickedComputer =
    computers.find((computer) => computer.environmentId === search.computer)?.environmentId ?? null;
  const candidateEnvironmentId =
    pickedComputer ??
    (panel
      ? (panel.environmentId ?? activeEnvironmentId ?? primaryEnvironmentId)
      : (activeEnvironmentId ?? primaryEnvironmentId));
  // Auto-fallback to an online computer when the selected environment is offline/disconnected
  // (e.g. stale saved box) and no specific file was requested.
  const fallbackOnlineComputer = computers[0]?.environmentId ?? null;
  const environmentId =
    !search.file &&
    candidateEnvironmentId !== null &&
    isFilesEnvironmentOffline(candidateEnvironmentId) &&
    fallbackOnlineComputer !== null
      ? fallbackOnlineComputer
      : candidateEnvironmentId;
  const panelActive = panel?.active ?? true;
  // Every step inside Files stays on the picked computer.
  const setSearch = useCallback(
    (next: FilesRouteSearch) =>
      setPlace(pickedComputer && !next.computer ? { ...next, computer: pickedComputer } : next),
    [pickedComputer, setPlace],
  );
  // A path belongs to its computer: a new computer opens at its home folder.
  const pickComputer = useCallback((computer: EnvironmentId) => setPlace({ computer }), [setPlace]);
  // Leaving for another screen (a new Office document) — the panel's Files too.
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const uploads = useFilesUploads(environmentId);
  const [dialog, setDialog] = useState<DialogState>({ type: "none" });
  const closeDialog = useCallback(() => setDialog({ type: "none" }), []);
  // List (the folder as a table), Tree (folders on the left, the file on the
  // right — the default) or Recent (recent files where the tree is). A phone
  // has no room for two columns: the list or Recent, the file over it.
  const [storedViewMode, setViewMode] = useFilesViewMode();
  const isPhone = useIsMobile();
  // A column of the panel has the room of a phone: one column at a time.
  const isMobile = isPhone || (panel !== undefined && !panel.wide);
  const viewMode: FilesViewMode = effectiveFilesViewMode(storedViewMode, isMobile);
  const splitView = !isMobile && (viewMode === "tree" || viewMode === "recent");
  const history = useFilesHistory(search, setSearch);
  const [viewerUnsaved, setViewerUnsaved] = useState(false);
  const [pendingOpen, setPendingOpen] = useState<null | (() => void)>(null);
  // The right panel on screen (Misha 16.10 p.6): files open there, in the
  // Everywhere group, and the middle column steps aside (filesPanel.ts).
  const preview = usePreviewPane();
  // In the panel's column the panel itself is beside: a picked file is one
  // more tab. With the whole window, Files opens it next to the tree.
  const panelBeside = panel
    ? !panel.wide
    : filesPanelBeside({
        isMobile,
        panelOpen: preview.open,
        panelTabCount: preview.files.length,
        inChat: preview.currentChatThreadId !== null,
      });

  // Documents are opened from here: get the office engine into the browser's
  // cache in the background so the first one opens fast (officePrewarm.ts).
  useEffect(() => {
    const timer = window.setTimeout(
      () => void prewarmOfficeEngine(["word", ...readUsedKinds()]),
      FILES_OFFICE_PREWARM_DELAY_MS,
    );
    return () => window.clearTimeout(timer);
  }, []);

  const openFolder = useCallback(
    (path: string | undefined) => {
      if (search.file) dispatchFlushDocumentBuffers(search.file);
      setSearch(path ? { path } : {});
    },
    [search.file, setSearch],
  );
  const openFile = useCallback(
    (entry: Pick<FilesEntry, "path">) => {
      if (search.file && search.file !== entry.path) dispatchFlushDocumentBuffers(search.file);
      setSearch({ path: dirname(entry.path), file: entry.path });
    },
    [search.file, setSearch],
  );
  // A file the person picks (tree, list, Recent, shared links): beside an open
  // panel — a tab of its Everywhere group, made active; otherwise in Files.
  const { openFileForTarget, currentProjectKey, currentChatThreadId } = preview;
  const pickFile = useCallback(
    (entry: Pick<FilesEntry, "path">) => {
      const target = filesOpenTarget({
        panelBeside,
        previewKind: detectFileKind(entry.path.split("/").pop() ?? entry.path),
        hasEnvironment: environmentId !== null,
      });
      if (target === "files" || !environmentId) {
        openFile(entry);
        return;
      }
      openFileForTarget(
        { projectKey: currentProjectKey, threadId: currentChatThreadId },
        "global",
        computerFileTab(entry.path, environmentId),
      );
      recordFileOpened(environmentId, entry.path);
      // One place to look at a file: the middle column lets go of its file.
      if (search.file) setSearch(search.path ? { path: search.path } : {});
    },
    [
      currentChatThreadId,
      currentProjectKey,
      environmentId,
      setSearch,
      openFile,
      openFileForTarget,
      panelBeside,
      search.file,
      search.path,
    ],
  );

  // Another file from the tree while this one has unsaved edits: flush first, then ask if still dirty.
  const openFileGuarded = useCallback(
    (entry: Pick<FilesEntry, "path">) => {
      if (search.file && entry.path !== search.file) {
        dispatchFlushDocumentBuffers(search.file);
      }
      if (viewerUnsaved && entry.path !== search.file) {
        setPendingOpen(() => () => pickFile(entry));
        return;
      }
      pickFile(entry);
    },
    [pickFile, search.file, viewerUnsaved],
  );
  const selectFolder = useCallback(
    (path: string) => setSearch(search.file ? { path, file: search.file } : { path }),
    [setSearch, search.file],
  );

  const renameEntry = async (entry: FilesEntry, newName: string) => {
    dispatchFlushDocumentBuffers(entry.path);
    const renamed = await filesApi(environmentId).rename({ path: entry.path, newName });
    dispatchFilePathChanged({ environmentId, oldPath: entry.path, newPath: renamed.path });
    await invalidateFileMutation(queryClient, {
      environmentId,
      paths: [entry.path, renamed.path],
      directories: [dirname(entry.path), dirname(renamed.path)],
      includeRecent: true,
      includeShares: true,
    });
    if (search.file === entry.path) openFile(renamed);
  };
  /** Several files may stop midway: what is done already has to show. */
  const refreshAndRethrow =
    (entries: ReadonlyArray<FilesEntry>, destination?: string) =>
    (error: unknown): never => {
      const paths = entries.map((entry) => entry.path);
      void invalidateFileMutation(queryClient, {
        environmentId,
        paths,
        directories: [...paths.map(dirname), ...(destination ? [destination] : [])],
        includeRecent: true,
        includeShares: true,
      });
      throw error;
    };
  const moveEntries = async (entries: ReadonlyArray<FilesEntry>, destination: string) => {
    if (search.file) dispatchFlushDocumentBuffers(search.file);
    const result = await filesApi(environmentId)
      .move({ paths: entries.map((entry) => entry.path), destinationPath: destination })
      .catch(refreshAndRethrow(entries, destination));
    for (let i = 0; i < entries.length; i += 1) {
      const sourceEntry = entries[i];
      const movedEntry =
        result.entries[i] ?? result.entries.find((item) => item.name === sourceEntry?.name);
      if (sourceEntry && movedEntry) {
        dispatchFilePathChanged({
          environmentId,
          oldPath: sourceEntry.path,
          newPath: movedEntry.path,
        });
      }
    }
    await invalidateFileMutation(queryClient, {
      environmentId,
      paths: [...entries.map((entry) => entry.path), ...result.entries.map((entry) => entry.path)],
      directories: [...entries.map((entry) => dirname(entry.path)), destination],
      includeRecent: true,
      includeShares: true,
    });
    toastManager.add({
      type: "success",
      title: entries.length === 1 ? `Moved “${entries[0]?.name}”` : `Moved ${entries.length} items`,
    });
    const openedMoved = result.entries.find(
      (entry) => search.file && entry.name === search.file.split("/").pop(),
    );
    if (search.file && openedMoved) openFile(openedMoved);
  };
  const deleteEntries = async (entries: ReadonlyArray<FilesEntry>) => {
    if (search.file) dispatchFlushDocumentBuffers(search.file);
    const result = await filesApi(environmentId)
      .delete({ paths: entries.map((entry) => entry.path) })
      .catch(refreshAndRethrow(entries));
    await invalidateFileMutation(queryClient, {
      environmentId,
      paths: entries.map((entry) => entry.path),
      directories: entries.map((entry) => dirname(entry.path)),
      includeRecent: true,
      includeShares: result.revokedShares > 0,
    });
    toastManager.add({
      type: "success",
      title:
        entries.length === 1 ? `Deleted “${entries[0]?.name}”` : `Deleted ${entries.length} items`,
      ...(result.revokedShares > 0
        ? {
            description: `${result.revokedShares} share ${result.revokedShares === 1 ? "link" : "links"} turned off.`,
          }
        : {}),
    });
    if (search.file && entries.some((entry) => entry.path === search.file)) openFolder(search.path);
  };

  const listing = useQuery(filesListQueryOptions(environmentId, search.path ?? null, false));
  const rootPath = listing.data?.rootPath ?? null;
  const currentPath = listing.data?.path ?? search.path ?? null;

  // New → document: created at once as the first free "Untitled N", opened for
  // editing (Word/Excel/PowerPoint in Office), its name a click to rename.
  const [justCreated, setJustCreated] = useState<string | null>(null);
  // Office's own header renames by its name only for Word with the Docs shell.
  const officeRenamesByName = useFeatureFlag("officeDocsShell");
  // The viewer reads it once, when it opens the new file.
  useEffect(() => {
    if (justCreated && search.file === justCreated) setJustCreated(null);
  }, [justCreated, search.file]);
  const createUntitled = async (kind: NewFileKind) => {
    if (!currentPath || !environmentId) return;
    try {
      const folder = await queryClient.fetchQuery(
        filesListQueryOptions(environmentId, currentPath, true),
      );
      const name = untitledFileName(
        NEW_FILE_TEMPLATES[kind].name,
        folder.entries.map((entry) => entry.name),
      );
      const created = await createFile(
        environmentId,
        currentPath,
        name,
        await NEW_FILE_TEMPLATES[kind].contents(),
      );
      await invalidateFileMutation(queryClient, {
        environmentId,
        paths: [created.path],
        directories: [currentPath],
      });
      const inOffice = !isElectron && isOfficeFile(created.path);
      if (inOffice) {
        void navigate({ to: "/office", search: { path: created.path } });
      } else {
        setJustCreated(created.path);
        openFile(created);
      }
      const renamesByName =
        !inOffice || (officeRenamesByName && officeDocumentType(created.path) === "word");
      toastManager.add({
        type: "success",
        title: `Created “${created.name}”`,
        description: renamesByName
          ? "Click its name to rename it."
          : "You can rename it in Files any time.",
      });
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Couldn't create it",
        description: errorText(error),
      });
    }
  };
  useEffect(() => setViewerUnsaved(false), [search.file]);

  const fileViewer =
    search.file && environmentId ? (
      <FileViewer
        key={search.file}
        environmentId={environmentId}
        path={search.file}
        uploads={uploads}
        embedded={splitView}
        editInline
        onUnsavedChange={setViewerUnsaved}
        startEditing={search.file === justCreated}
        onCopyPath={copyPath}
        viewSwitch={
          viewMode === "list" && !isMobile ? (
            <FilesViewSwitch mode={viewMode} onChange={setViewMode} />
          ) : undefined
        }
        onBack={() =>
          viewMode === "recent"
            ? setSearch(search.path ? { path: search.path } : {})
            : openFolder(search.path ?? dirname(search.file!))
        }
        onShare={(entry) => setDialog({ type: "share", entry })}
        onRename={(entry) => setDialog({ type: "rename", entry })}
        onMove={(entry) => setDialog({ type: "move", entries: [entry] })}
        onDelete={(entry) => setDialog({ type: "delete", entries: [entry] })}
      />
    ) : null;

  // The left column of Tree and Recent (and the whole screen of Recent on a phone).
  const filesTree =
    viewMode === "tree" || viewMode === "recent" ? (
      <FilesTree
        environmentId={environmentId}
        selectedFile={
          search.file ??
          (panelBeside
            ? activePanelFilePath(preview.files, preview.activeFileId, environmentId)
            : undefined)
        }
        currentFolder={search.path}
        onOpenFile={openFileGuarded}
        onSelectFolder={selectFolder}
        history={history}
        viewMode={viewMode}
        onViewModeChange={setViewMode}
        compactSwitch={isMobile}
        onOpenHome={() => openFolder(undefined)}
        onOpenCloud={() => setSearch({ cloud: "1" })}
        onPickComputer={pickComputer}
        panelActive={panelActive}
        onCreate={(kind) =>
          kind === "folder" ? setDialog({ type: "newFolder" }) : void createUntitled(kind)
        }
        onUpload={(files) => {
          if (currentPath) void uploads.start({ targetDir: currentPath, files });
        }}
      />
    ) : null;

  return (
    <FilesRoot inPanel={panel !== undefined}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
        {search.cloud === "1" ? (
          <CloudBrowser
            environmentId={environmentId}
            bucketId={search.bucket ?? null}
            prefix={search.prefix ?? ""}
            uploads={uploads}
            narrow={isMobile}
            panelActive={panelActive}
            onOpenComputer={() => openFolder(undefined)}
            onPickComputer={pickComputer}
            onNavigate={(bucket, prefix) =>
              setSearch({
                cloud: "1",
                ...(bucket !== null ? { bucket } : {}),
                ...(prefix ? { prefix } : {}),
              })
            }
          />
        ) : splitView ? (
          <div className="flex min-h-0 flex-1" data-testid="files-tree-layout">
            {panelBeside && !fileViewer ? (
              // The panel shows the files: no middle column, the tree takes its place.
              <div className="min-w-0 flex-1">{filesTree}</div>
            ) : (
              <>
                <div className="w-72 shrink-0 border-r border-border lg:w-80">{filesTree}</div>
                <div className="min-w-0 flex-1">
                  {fileViewer ?? (
                    <TreeEmptyState
                      folder={viewMode === "recent" ? null : currentPath}
                      recent={viewMode === "recent"}
                    />
                  )}
                </div>
              </>
            )}
          </div>
        ) : viewMode === "recent" ? (
          (fileViewer ?? filesTree)
        ) : fileViewer ? (
          fileViewer
        ) : (
          <FolderBrowser
            environmentId={environmentId}
            listing={listing}
            history={history}
            viewSwitch={
              <FilesViewSwitch
                mode={viewMode}
                onChange={setViewMode}
                compact={isMobile}
                iconsOnly={isMobile}
              />
            }
            narrow={isMobile}
            projectFolder={panel ? preview.currentChatProjectCwd : null}
            onOpenFolder={openFolder}
            onPickComputer={pickComputer}
            onOpenFile={pickFile}
            panelActive={panelActive}
            onlineComputers={computers}
            uploads={uploads}
            onDialog={setDialog}
            onCreateFile={(kind) => void createUntitled(kind)}
            onOpenCloud={() => setSearch({ cloud: "1" })}
            onMoveInto={(entries, destination) =>
              moveEntries(entries, destination).catch((error: unknown) =>
                toastManager.add({
                  type: "error",
                  title: "Couldn't move",
                  description: errorText(error),
                }),
              )
            }
          />
        )}
      </div>

      <UploadPanel batches={uploads.batches} onDismiss={uploads.dismiss} />

      <AlertDialog
        open={pendingOpen !== null}
        onOpenChange={(open) => !open && setPendingOpen(null)}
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
                const action = pendingOpen;
                setPendingOpen(null);
                action?.();
              }}
            >
              Discard changes
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>

      <NameDialog
        open={dialog.type === "newFolder"}
        title="New folder"
        initialName="Untitled folder"
        confirmLabel="Create"
        onOpenChange={(open) => !open && closeDialog()}
        onSubmit={async (name) => {
          if (!currentPath) return;
          await filesApi(environmentId).createFolder({ parentPath: currentPath, name });
          await invalidateFileMutation(queryClient, {
            environmentId,
            directories: [currentPath],
          });
        }}
      />
      <NameDialog
        open={dialog.type === "rename"}
        title="Rename"
        initialName={dialog.type === "rename" ? dialog.entry.name : ""}
        selectBaseName={dialog.type === "rename" && dialog.entry.kind === "file"}
        confirmLabel="Rename"
        onOpenChange={(open) => !open && closeDialog()}
        onSubmit={async (name) => {
          if (dialog.type === "rename" && name !== dialog.entry.name) {
            await renameEntry(dialog.entry, name);
          }
        }}
      />
      <DeleteDialog
        open={dialog.type === "delete"}
        entries={dialog.type === "delete" ? dialog.entries : []}
        onOpenChange={(open) => !open && closeDialog()}
        onConfirm={async () => {
          if (dialog.type === "delete") await deleteEntries(dialog.entries);
        }}
      />
      {rootPath ? (
        <MoveDialog
          open={dialog.type === "move"}
          environmentId={environmentId}
          rootPath={rootPath}
          startPath={currentPath ?? rootPath}
          entries={dialog.type === "move" ? dialog.entries : []}
          onOpenChange={(open) => !open && closeDialog()}
          onMove={async (destination) => {
            if (dialog.type === "move") await moveEntries(dialog.entries, destination);
          }}
        />
      ) : null}
      <ShareDialog
        open={dialog.type === "share"}
        environmentId={environmentId}
        entry={dialog.type === "share" ? dialog.entry : null}
        onOpenChange={(open) => !open && closeDialog()}
      />
      <CopyToCloudDialog
        open={dialog.type === "toCloud"}
        environmentId={environmentId}
        entries={dialog.type === "toCloud" ? dialog.entries : []}
        onOpenChange={(open) => !open && closeDialog()}
      />
      <SharedLinksDialog
        open={dialog.type === "links"}
        environmentId={environmentId}
        onOpenChange={(open) => !open && closeDialog()}
        onOpenItem={(share: FilesShare) =>
          share.kind === "folder" ? openFolder(share.path) : pickFile(share)
        }
      />
    </FilesRoot>
  );
}

/** The Files screen beside the sidebar, or a panel tab (no "Show sidebar" there). */
function FilesRoot({ inPanel, children }: { inPanel: boolean; children: ReactNode }) {
  const className = "min-h-0 overflow-hidden overscroll-y-none bg-background text-foreground";
  if (!inPanel) return <SidebarInset className={cn("h-dvh", className)}>{children}</SidebarInset>;
  return (
    <SidebarShowButtonHidden.Provider value={true}>
      <div className={cn("relative flex h-full w-full min-w-0 flex-col", className)}>
        {children}
      </div>
    </SidebarShowButtonHidden.Provider>
  );
}

function FolderBrowser({
  environmentId,
  listing,
  history,
  viewSwitch,
  narrow,
  projectFolder,
  onOpenFolder,
  onPickComputer,
  onOpenFile,
  uploads,
  onDialog,
  onCreateFile,
  onMoveInto,
  onOpenCloud,
  panelActive = true,
  onlineComputers = [],
}: {
  environmentId: EnvironmentId | null;
  listing: UseQueryResult<FilesListResult>;
  history: FilesHistory;
  viewSwitch?: React.ReactNode;
  /** A phone or the panel's column: search on a row of its own, fewer buttons. */
  narrow: boolean;
  /** The chat's project, when Files sits beside a chat: search covers all of it. */
  projectFolder: string | null;
  onOpenFolder: (path: string | undefined) => void;
  onPickComputer: (environmentId: EnvironmentId) => void;
  onOpenFile: (entry: FilesEntry) => void;
  uploads: ReturnType<typeof useFilesUploads>;
  onDialog: (dialog: DialogState) => void;
  /** New → document: created at once as "Untitled N" and opened. */
  onCreateFile: (kind: NewFileKind) => void;
  onMoveInto: (entries: FilesEntry[], destination: string) => void;
  onOpenCloud: () => void;
  panelActive?: boolean;
  onlineComputers?: ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly label: string }>;
}) {
  const queryClient = useQueryClient();
  const [showHidden, setShowHidden] = useState(false);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<{ key: SortKey; ascending: boolean }>({
    key: "name",
    ascending: true,
  });
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const dragDepth = useRef(0);

  const hidden = useQuery({
    ...filesListQueryOptions(environmentId, listing.data?.path ?? null, true),
    enabled: showHidden && listing.data !== undefined,
  });
  const data = showHidden ? (hidden.data ?? listing.data) : listing.data;
  const currentPath = data?.path ?? null;
  const rootPath = data?.rootPath ?? null;
  const parentFolder =
    rootPath && currentPath && currentPath !== rootPath ? dirname(currentPath) : null;
  const onUp = parentFolder
    ? () =>
        onOpenFolder(
          parentFolder === rootPath || !parentFolder.startsWith(rootPath ?? "")
            ? undefined
            : parentFolder,
        )
    : null;
  // Nothing in the project: the person can widen the search to all their files.
  const [searchEverywhere, setSearchEverywhere] = useState(false);
  const searchScope = filesSearchScope({
    currentPath,
    rootPath,
    projectFolder: searchEverywhere ? null : projectFolder,
  });
  const search = useFilesSearch({
    environmentId,
    folderEntries: data?.entries,
    scope: searchScope,
    query,
  });
  const trimmedQuery = search.query;
  const searchInput = useRef<HTMLInputElement>(null);
  const shares = useQuery(filesSharesQueryOptions(environmentId, null));
  // What a folder is beyond a folder: a project the agents work in, an app's code.
  const projects = useStore(useShallow(selectProjectsAcrossEnvironments));
  const machineApps = useQuery({
    ...machineAppsQueryOptions(environmentId),
    // Files only needs the folders once in a while, not Home's live poll.
    refetchInterval: false as const,
    staleTime: 60_000,
  });
  const tags = useMemo(
    () =>
      folderTags({
        projectFolders: projects
          .filter((project) => project.environmentId === environmentId)
          .map((project) => project.cwd),
        appFolders: (machineApps.data?.apps ?? []).map((app) => app.codeDir),
        home: rootPath,
      }),
    [environmentId, machineApps.data, projects, rootPath],
  );
  const sharedPaths = useMemo(
    () => new Set((shares.data?.shares ?? []).map((share) => share.path)),
    [shares.data],
  );

  useEffect(() => {
    setSelected(new Set());
    setQuery("");
    setSearchEverywhere(false);
  }, [currentPath]);

  const entries = useMemo(() => {
    const source = trimmedQuery ? search.entries : (data?.entries ?? []);
    return sortEntries(source, sort.key, sort.ascending);
  }, [data?.entries, search.entries, sort, trimmedQuery]);
  const selectedEntries = useMemo(
    () => entries.filter((entry) => selected.has(entry.path)),
    [entries, selected],
  );
  const listScrollRef = useRef<HTMLDivElement | null>(null);
  const rowHeight = trimmedQuery ? 60 : 48;
  const virtualRows = useVirtualWindow(listScrollRef, {
    count: entries.length,
    rowHeight,
    overscan: 8,
    headerOffset: 36,
  });
  const [rowMenu, setRowMenu] = useState<{
    readonly entry: FilesEntry;
    readonly anchor: HTMLElement;
  } | null>(null);
  const openRowMenu = useCallback((entry: FilesEntry, anchor: HTMLElement) => {
    setRowMenu({ entry, anchor });
  }, []);

  const upload = (files: Parameters<typeof uploads.start>[0]["files"], targetDir = currentPath) => {
    if (!targetDir) return;
    void uploads.start({ targetDir, files });
  };

  // "Start chat here" (01.10): the folder becomes a project and a chat opens in it.
  const { chatInFolder } = useFolderChats(environmentId);
  const startChatIn = (path: string) =>
    void chatInFolder(path).catch((error: unknown) =>
      toastManager.add({
        type: "error",
        title: "Couldn't start a chat here",
        description: errorText(error),
      }),
    );

  const onDownload = (entry: FilesEntry) =>
    environmentId &&
    void downloadFile(environmentId, entry.path).catch((error: unknown) =>
      toastManager.add({
        type: "error",
        title: "Couldn't download",
        description: errorText(error),
      }),
    );

  const draggedEntries = (event: React.DragEvent): FilesEntry[] | null => {
    const raw = event.dataTransfer.getData(INTERNAL_DRAG_TYPE);
    if (!raw) return null;
    try {
      const paths = new Set(JSON.parse(raw) as string[]);
      return entries.filter((entry) => paths.has(entry.path));
    } catch {
      return null;
    }
  };

  const onDropInto = (event: React.DragEvent, destination: string) => {
    event.preventDefault();
    event.stopPropagation();
    setDropTarget(null);
    setDraggingFiles(false);
    dragDepth.current = 0;
    const moving = draggedEntries(event);
    if (moving && moving.length > 0) {
      if (moving.some((entry) => entry.path === destination)) return;
      onMoveInto(moving, destination);
      return;
    }
    void readDroppedUploadFiles(event.dataTransfer).then((files) => upload(files, destination));
  };

  const createNew = onCreateFile;

  const actions = (
    <>
      <Menu>
        <MenuTrigger render={<Button size="sm" variant="outline" disabled={!currentPath} />}>
          <PlusIcon />
          <span className={narrow ? "sr-only" : "hidden sm:inline"}>New</span>
        </MenuTrigger>
        <MenuPopup align="end" className="w-52">
          <MenuItem onClick={() => onDialog({ type: "newFolder" })}>
            <FolderPlusIcon />
            Folder
          </MenuItem>
          <MenuSeparator />
          <MenuItem onClick={() => createNew("word")}>
            <FileTextIcon />
            Word document
          </MenuItem>
          <MenuItem onClick={() => createNew("spreadsheet")}>
            <FileSpreadsheetIcon />
            Spreadsheet
          </MenuItem>
          <MenuItem onClick={() => createNew("presentation")}>
            <PresentationIcon />
            Presentation
          </MenuItem>
          <MenuItem onClick={() => createNew("document")}>
            <FileTextIcon />
            Text (Markdown)
          </MenuItem>
          <MenuItem onClick={() => createNew("page")}>
            <GlobeIcon />
            Web page
          </MenuItem>
        </MenuPopup>
      </Menu>
      <Menu>
        <MenuTrigger render={<Button size="sm" disabled={!currentPath} />}>
          <UploadIcon />
          <span className={narrow ? "sr-only" : "hidden sm:inline"}>Upload</span>
        </MenuTrigger>
        <MenuPopup align="end" className="w-48">
          <MenuItem onClick={() => pickFilesForProjectUpload((files) => upload(files))}>
            <UploadIcon />
            Files…
          </MenuItem>
          <MenuItem onClick={() => pickFolderForProjectUpload((files) => upload(files))}>
            <FolderInputIcon />
            Folder…
          </MenuItem>
        </MenuPopup>
      </Menu>
      <Menu>
        <MenuTrigger render={<Button size="icon-sm" variant="ghost" aria-label="View options" />}>
          <EllipsisIcon />
        </MenuTrigger>
        <MenuPopup align="end" className="w-52">
          {narrow && currentPath ? (
            <MenuItem onClick={() => startChatIn(currentPath)} data-testid="files-start-chat-here">
              <MessageSquarePlusIcon />
              Start chat here
            </MenuItem>
          ) : null}
          {narrow ? (
            <MenuItem onClick={() => onDialog({ type: "links" })}>
              <LinkIcon />
              Shared links
            </MenuItem>
          ) : null}
          <MenuItem onClick={() => setShowHidden((value) => !value)}>
            {showHidden ? <EyeOffIcon /> : <EyeIcon />}
            {showHidden ? "Hide hidden files" : "Show hidden files"}
          </MenuItem>
          <MenuItem
            onClick={() => void queryClient.invalidateQueries({ queryKey: filesQueryKeys.all })}
          >
            <RefreshCwIcon />
            Refresh
          </MenuItem>
        </MenuPopup>
      </Menu>
    </>
  );

  return (
    <div
      className="relative flex h-full min-h-0 flex-col outline-none"
      // Clicking anywhere in Files puts the keyboard here, for ⌘F.
      tabIndex={-1}
      onKeyDown={(event) => focusFilesSearchOnFind(event, searchInput.current)}
      onDragEnter={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        dragDepth.current += 1;
        setDraggingFiles(true);
      }}
      onDragLeave={() => {
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) setDraggingFiles(false);
      }}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes("Files")) event.preventDefault();
        // Let go over this list, a file stays where it was: the chat is not the target here.
        if (event.dataTransfer.types.includes(INTERNAL_DRAG_TYPE) && !event.defaultPrevented) {
          event.preventDefault();
          event.dataTransfer.dropEffect = "none";
        }
      }}
      onDrop={(event) => currentPath && onDropInto(event, currentPath)}
    >
      <header className="shrink-0 border-b border-border px-3 py-2 sm:px-5 sm:py-3">
        <div className="flex items-center gap-2">
          <SidebarShowButton />
          <FilesNavButtons history={history} onUp={onUp} />
          <FilesLocationSwitch
            location="computer"
            environmentId={environmentId}
            onPickComputer={onPickComputer}
            onComputer={() => onOpenFolder(undefined)}
            onCloud={() => onOpenCloud()}
            narrow={narrow}
            active={panelActive}
          />
          {viewSwitch}
          <span className="flex-1" />
          {narrow ? null : (
            <FilesSearchField
              value={query}
              onChange={setQuery}
              inputRef={searchInput}
              className="w-44 2xl:w-56"
            />
          )}
          {narrow ? null : (
            <>
              {currentPath ? <PinPathButton kind="folder" path={currentPath} /> : null}
              {currentPath ? (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => startChatIn(currentPath)}
                  data-testid="files-start-chat-here"
                >
                  <MessageSquarePlusIcon />
                  <span className="hidden 2xl:inline">Start chat here</span>
                </Button>
              ) : null}
              <Button size="sm" variant="ghost" onClick={() => onDialog({ type: "links" })}>
                <LinkIcon />
                <span className="hidden 2xl:inline">Shared links</span>
              </Button>
            </>
          )}
          {narrow ? null : actions}
        </div>
        <div className="mt-1.5 flex items-center">
          <nav
            className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto text-sm [scrollbar-width:none]"
            aria-label="Folder"
          >
            {rootPath && currentPath ? (
              breadcrumbs(rootPath, currentPath).map((crumb, index, all) => (
                <span key={crumb.path} className="flex shrink-0 items-center gap-0.5">
                  <button
                    type="button"
                    onClick={() => onOpenFolder(index === 0 ? undefined : crumb.path)}
                    onDragOver={(event) => {
                      if (event.dataTransfer.types.includes(INTERNAL_DRAG_TYPE)) {
                        event.preventDefault();
                        setDropTarget(crumb.path);
                      }
                    }}
                    onDragLeave={() => setDropTarget(null)}
                    onDrop={(event) => onDropInto(event, crumb.path)}
                    className={cn(
                      "whitespace-nowrap rounded-md px-1.5 py-0.5 hover:bg-accent",
                      index === all.length - 1
                        ? "font-medium text-foreground"
                        : "text-muted-foreground",
                      dropTarget === crumb.path ? "bg-primary/15 ring-1 ring-primary" : "",
                    )}
                  >
                    {index === 0 ? "Files" : crumb.label}
                  </button>
                  {index < all.length - 1 ? (
                    <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground/70" />
                  ) : null}
                </span>
              ))
            ) : (
              <span className="font-medium">Files</span>
            )}
          </nav>
        </div>
        {narrow ? (
          <div className="mt-2 flex items-center gap-1.5">
            <FilesSearchField
              value={query}
              onChange={setQuery}
              inputRef={searchInput}
              className="min-w-0 flex-1"
            />
            {actions}
          </div>
        ) : null}
      </header>

      {selectedEntries.length > 0 ? (
        <div className="flex shrink-0 items-center gap-2 border-b border-border bg-primary/5 px-3 py-1.5 sm:px-5">
          <span className="text-sm font-medium">{selectedEntries.length} selected</span>
          <span className="flex-1" />
          <Button
            size="xs"
            variant="outline"
            onClick={() => onDialog({ type: "move", entries: selectedEntries })}
          >
            <FolderInputIcon />
            Move
          </Button>
          <Button
            size="xs"
            variant="outline"
            disabled={selectedEntries.some((entry) => entry.kind === "directory")}
            onClick={() => selectedEntries.forEach((entry) => onDownload(entry))}
          >
            <DownloadIcon />
            Download
          </Button>
          <Button
            size="xs"
            variant="destructive-outline"
            onClick={() => onDialog({ type: "delete", entries: selectedEntries })}
          >
            <Trash2Icon />
            Delete
          </Button>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="Clear selection"
            onClick={() => setSelected(new Set())}
          >
            <XIcon />
          </Button>
        </div>
      ) : null}

      {/* @container: the columns follow the width of this list, not of the window. */}
      <div ref={listScrollRef} className="@container min-h-0 flex-1 overflow-y-auto">
        {listing.isPending && !isFilesEnvironmentOffline(environmentId) ? (
          <div className="flex flex-col gap-2 p-5">
            {Array.from({ length: 6 }, (_, index) => (
              <Skeleton key={index} className="h-10 w-full rounded-lg" />
            ))}
          </div>
        ) : listing.isError || isFilesEnvironmentOffline(environmentId) ? (
          <EmptyState
            title={
              isFilesEnvironmentOffline(environmentId)
                ? "Computer offline"
                : "Files can't reach this folder"
            }
            detail={
              isFilesEnvironmentOffline(environmentId)
                ? "Switch to an online computer or retry once it reconnects."
                : errorText(listing.error)
            }
            action={
              <div className="flex flex-wrap items-center justify-center gap-2">
                {onlineComputers.find((c) => c.environmentId !== environmentId) ? (
                  <Button
                    size="sm"
                    onClick={() => {
                      const next = onlineComputers.find((c) => c.environmentId !== environmentId);
                      if (next) onPickComputer(next.environmentId);
                    }}
                  >
                    Switch to {onlineComputers.find((c) => c.environmentId !== environmentId)!.label}
                  </Button>
                ) : null}
                <Button size="sm" variant="outline" onClick={() => void listing.refetch()}>
                  <RefreshCwIcon />
                  Retry
                </Button>
                {!isFilesEnvironmentOffline(environmentId) ? (
                  <Button size="sm" variant="outline" onClick={() => onOpenFolder(undefined)}>
                    Go to Home
                  </Button>
                ) : null}
              </div>
            }
          />
        ) : trimmedQuery && entries.length === 0 && search.searching ? (
          <div className="flex items-center justify-center gap-2 p-10 text-sm text-muted-foreground">
            <Loader2Icon className="size-4 animate-spin" />
            Searching…
          </div>
        ) : entries.length === 0 ? (
          trimmedQuery ? (
            <EmptyState
              title={`Nothing called “${trimmedQuery}” here`}
              detail={
                projectFolder && searchScope === projectFolder
                  ? "Search looked through this whole project."
                  : "Search looked through all your files."
              }
              action={
                projectFolder && searchScope === projectFolder ? (
                  <Button size="sm" variant="outline" onClick={() => setSearchEverywhere(true)}>
                    Search all files
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <EmptyState
              title="This folder is empty"
              detail="Drop files here from your computer, or use Upload. You can also create a document, a spreadsheet or a web page."
              action={
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    onClick={() => pickFilesForProjectUpload((files) => upload(files))}
                  >
                    <UploadIcon />
                    Upload files
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => createNew("document")}>
                    <FileTextIcon />
                    New document
                  </Button>
                </div>
              }
            />
          )
        ) : (
          <table className="w-full table-fixed text-sm">
            <thead className="sticky top-0 z-10 bg-background/95 backdrop-blur">
              <tr className="border-b border-border text-left text-xs text-muted-foreground">
                <th className="w-10 py-2 pl-3 sm:pl-5">
                  <Checkbox
                    aria-label="Select all"
                    checked={
                      selectedEntries.length > 0 && selectedEntries.length === entries.length
                    }
                    indeterminate={
                      selectedEntries.length > 0 && selectedEntries.length < entries.length
                    }
                    onCheckedChange={(checked) =>
                      setSelected(
                        checked === true ? new Set(entries.map((entry) => entry.path)) : new Set(),
                      )
                    }
                  />
                </th>
                <SortHeader label="Name" sortKey="name" sort={sort} onSort={setSort} />
                <SortHeader
                  label="Modified"
                  sortKey="modified"
                  sort={sort}
                  onSort={setSort}
                  className="hidden w-36 pr-3 @2xl:table-cell"
                />
                <SortHeader
                  label="Size"
                  sortKey="size"
                  sort={sort}
                  onSort={setSort}
                  className="hidden w-24 text-right @xl:table-cell"
                />
                <th className="w-12 pr-3 sm:pr-5 @md:w-28" />
              </tr>
            </thead>
            <tbody>
              {virtualRows.topPadding > 0 ? (
                <tr aria-hidden>
                  <td
                    colSpan={5}
                    className="border-0 p-0"
                    style={{ height: virtualRows.topPadding }}
                  />
                </tr>
              ) : null}
              {entries.slice(virtualRows.start, virtualRows.end).map((entry) => (
                <FileRow
                  key={entry.path}
                  entry={entry}
                  onPress={
                    entry.kind === "directory"
                      ? undefined
                      : () => prefetchFileForView(queryClient, environmentId, entry)
                  }
                  shared={sharedPaths.has(entry.path)}
                  tag={entry.kind === "directory" ? folderTagOf(tags, entry.path) : null}
                  selected={selected.has(entry.path)}
                  dropTarget={dropTarget === entry.path}
                  locationHint={trimmedQuery ? resultLocation(searchScope, entry.path) : null}
                  onToggle={(value) =>
                    setSelected((previous) => {
                      const next = new Set(previous);
                      if (value) next.add(entry.path);
                      else next.delete(entry.path);
                      return next;
                    })
                  }
                  onOpen={() =>
                    entry.kind === "directory" ? onOpenFolder(entry.path) : onOpenFile(entry)
                  }
                  onDragStart={(event) => {
                    const paths = selected.has(entry.path) ? [...selected] : [entry.path];
                    event.dataTransfer.setData(INTERNAL_DRAG_TYPE, JSON.stringify(paths));
                    if (!environmentId) return;
                    // The chat beside the panel takes them as attachments.
                    writeFileDrag(event.dataTransfer, {
                      environmentId,
                      paths,
                      folders: entries
                        .filter((one) => one.kind === "directory" && paths.includes(one.path))
                        .map((one) => one.path),
                    });
                  }}
                  onDragOverFolder={(event) => {
                    if (entry.kind !== "directory") return;
                    const types = event.dataTransfer.types;
                    if (types.includes(INTERNAL_DRAG_TYPE) || types.includes("Files")) {
                      event.preventDefault();
                      event.stopPropagation();
                      setDropTarget(entry.path);
                    }
                  }}
                  onDragLeave={() =>
                    setDropTarget((current) => (current === entry.path ? null : current))
                  }
                  onDrop={(event) => entry.kind === "directory" && onDropInto(event, entry.path)}
                  onShare={() => onDialog({ type: "share", entry })}
                  onDownload={() => onDownload(entry)}
                  onOpenMenu={openRowMenu}
                />
              ))}
              {virtualRows.bottomPadding > 0 ? (
                <tr aria-hidden>
                  <td
                    colSpan={5}
                    className="border-0 p-0"
                    style={{ height: virtualRows.bottomPadding }}
                  />
                </tr>
              ) : null}
            </tbody>
          </table>
        )}
        {search.truncated ? (
          <p className="px-5 py-3 text-xs text-muted-foreground">
            Showing the first matches. Type more of the name to narrow it down.
          </p>
        ) : null}
        {search.notSearched.length > 0 ? (
          <p className="px-5 py-3 text-xs text-muted-foreground">
            {notSearchedText(search.notSearched)}
          </p>
        ) : null}
      </div>

      {/* One shared row menu instead of mounting a MenuPopup per table row. */}
      <Menu open={rowMenu !== null} onOpenChange={(open) => !open && setRowMenu(null)}>
        {rowMenu ? (
          <MenuPopup align="end" anchor={rowMenu.anchor} className="w-48">
            {rowMenu.entry.kind === "directory" ? (
              <MenuItem
                onClick={() => {
                  const target = rowMenu.entry;
                  setRowMenu(null);
                  startChatIn(target.path);
                }}
                data-testid="files-row-start-chat"
              >
                <MessageSquarePlusIcon />
                Start chat here
              </MenuItem>
            ) : null}
            <MenuItem
              onClick={() => {
                const target = rowMenu.entry;
                setRowMenu(null);
                if (target.kind === "directory") onOpenFolder(target.path);
                else onOpenFile(target);
              }}
            >
              <FolderOpenIcon />
              Open
            </MenuItem>
            <MenuItem
              onClick={() => {
                const target = rowMenu.entry;
                setRowMenu(null);
                onDialog({ type: "share", entry: target });
              }}
            >
              <Share2Icon />
              Share
            </MenuItem>
            {rowMenu.entry.kind === "file" ? (
              <MenuItem
                onClick={() => {
                  const target = rowMenu.entry;
                  setRowMenu(null);
                  onDownload(target);
                }}
              >
                <DownloadIcon />
                Download
              </MenuItem>
            ) : null}
            <MenuSeparator />
            <MenuItem
              onClick={() => {
                const target = rowMenu.entry;
                setRowMenu(null);
                onDialog({ type: "rename", entry: target });
              }}
            >
              <TextCursorInputIcon />
              Rename
            </MenuItem>
            <MenuItem
              onClick={() => {
                const target = rowMenu.entry;
                setRowMenu(null);
                copyPath(target.path);
              }}
            >
              <CopyIcon />
              Copy path
            </MenuItem>
            <MenuItem
              onClick={() => {
                const target = rowMenu.entry;
                setRowMenu(null);
                onDialog({ type: "move", entries: [target] });
              }}
            >
              <FolderInputIcon />
              Move
            </MenuItem>
            <MenuItem
              onClick={() => {
                const target = rowMenu.entry;
                setRowMenu(null);
                onDialog({ type: "toCloud", entries: [target] });
              }}
            >
              <CloudIcon />
              Copy to Cloud storage
            </MenuItem>
            <MenuItem
              variant="destructive"
              onClick={() => {
                const target = rowMenu.entry;
                setRowMenu(null);
                onDialog({ type: "delete", entries: [target] });
              }}
            >
              <Trash2Icon />
              Delete
            </MenuItem>
          </MenuPopup>
        ) : null}
      </Menu>

      {draggingFiles ? (
        <div className="pointer-events-none absolute inset-2 z-20 flex items-center justify-center rounded-2xl border-2 border-dashed border-primary bg-primary/5">
          <div className="rounded-xl bg-popover px-4 py-3 text-sm font-medium shadow-lg">
            <UploadIcon className="mr-2 inline size-4" />
            Drop to upload into {dropTarget ? `“${dropTarget.split("/").pop()}”` : "this folder"}
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** The right side of the Tree view while no file is picked. */
function TreeEmptyState({ folder, recent = false }: { folder: string | null; recent?: boolean }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-1 px-6 text-center">
      <FileTextIcon className="mb-1 size-8 text-muted-foreground/40" />
      <p className="text-sm font-medium">Pick a file to see it here</p>
      <p className="max-w-xs text-xs text-muted-foreground">
        {recent ? "Pick a recent file on the left." : "Open folders on the left."} A file opens on
        this side, and you can edit it right here.
        {folder ? ` New files and uploads go to “${folder.split("/").pop() || folder}”.` : ""}
      </p>
    </div>
  );
}

function SortHeader({
  label,
  sortKey,
  sort,
  onSort,
  className,
}: {
  label: string;
  sortKey: SortKey;
  sort: { key: SortKey; ascending: boolean };
  onSort: (sort: { key: SortKey; ascending: boolean }) => void;
  className?: string;
}) {
  const active = sort.key === sortKey;
  const Arrow = sort.ascending ? ArrowUpIcon : ArrowDownIcon;
  return (
    <th className={cn("py-2 font-normal", className)}>
      <button
        type="button"
        onClick={() =>
          onSort({ key: sortKey, ascending: active ? !sort.ascending : sortKey === "name" })
        }
        className={cn(
          "inline-flex items-center gap-1 hover:text-foreground",
          active && "text-foreground",
        )}
      >
        {label}
        {active ? <Arrow className="size-3" /> : null}
      </button>
    </th>
  );
}

const FileRow = memo(function FileRow({
  entry,
  shared,
  tag,
  selected,
  dropTarget,
  locationHint,
  onToggle,
  onOpen,
  onPress,
  onDragStart,
  onDragOverFolder,
  onDragLeave,
  onDrop,
  onShare,
  onDownload,
  onOpenMenu,
}: {
  entry: FilesEntry;
  shared: boolean;
  /** "Project" / "App" for the folders that are one. */
  tag: FolderTag | null;
  selected: boolean;
  dropTarget: boolean;
  locationHint: string | null;
  onToggle: (value: boolean) => void;
  onOpen: () => void;
  /** A press on the row, before the click: start reading the file. */
  onPress?: (() => void) | undefined;
  onDragStart: (event: React.DragEvent) => void;
  onDragOverFolder: (event: React.DragEvent) => void;
  onDragLeave: () => void;
  onDrop: (event: React.DragEvent) => void;
  onShare: () => void;
  onDownload: () => void;
  onOpenMenu: (entry: FilesEntry, anchor: HTMLElement) => void;
}) {
  const kind = fileKindOf(entry.name, entry.kind === "directory");
  const Icon = kind === "folder" ? FolderOpenIcon : FILE_KIND_ICON[kind];
  return (
    <tr
      draggable
      onDragStart={onDragStart}
      onDragOver={onDragOverFolder}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      onDoubleClick={onOpen}
      className={cn(
        "group border-b border-border/60 transition-colors hover:bg-accent/40",
        selected && "bg-primary/5",
        dropTarget && "bg-primary/10 outline-2 -outline-offset-2 outline-primary",
        entry.hidden && "opacity-60",
      )}
    >
      <td className="py-1.5 pl-3 sm:pl-5">
        <Checkbox
          aria-label={`Select ${entry.name}`}
          checked={selected}
          onCheckedChange={(checked) => onToggle(checked === true)}
        />
      </td>
      <td className="overflow-hidden py-1.5">
        <button
          type="button"
          onClick={onOpen}
          onPointerDown={onPress}
          onPointerEnter={onPress}
          className="flex w-full min-w-0 items-center gap-3 text-left"
        >
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted/60">
            <Icon className={cn("size-4.5", FILE_KIND_TINT[kind])} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5">
              <span
                className="truncate font-medium text-foreground group-hover:underline"
                title={entry.name}
              >
                {entry.name}
              </span>
              {tag ? (
                <span
                  className="shrink-0 rounded-full bg-muted px-1.5 py-px text-3xs font-medium text-muted-foreground"
                  title={
                    tag === "Project"
                      ? "A project folder: chats and agents work here"
                      : "The code of an app on your Home"
                  }
                  data-testid="files-folder-tag"
                >
                  {tag}
                </span>
              ) : null}
              {shared ? (
                <span title="Shared by link" className="shrink-0 text-primary">
                  <LinkIcon className="size-3.5" />
                </span>
              ) : null}
            </span>
            {locationHint ? (
              <span className="block truncate text-xs text-muted-foreground">
                in {locationHint}
              </span>
            ) : null}
            {/* Narrow list: Modified (and Size) move under the name instead of taking columns. */}
            <span className="block truncate text-xs text-muted-foreground @2xl:hidden">
              {formatModified(entry.modifiedAt)}
              {entry.kind === "directory" ? null : (
                <span className="@xl:hidden"> · {formatFileSize(entry.size)}</span>
              )}
            </span>
          </span>
        </button>
      </td>
      <td className="hidden py-1.5 pr-3 whitespace-nowrap text-muted-foreground @2xl:table-cell">
        {formatModified(entry.modifiedAt)}
      </td>
      <td className="hidden py-1.5 text-right whitespace-nowrap text-muted-foreground tabular-nums @xl:table-cell">
        {entry.kind === "directory" ? "—" : formatFileSize(entry.size)}
      </td>
      <td className="py-1.5 pr-3 sm:pr-5">
        <div className="flex items-center justify-end gap-0.5">
          {/* Share/Download are also in the menu: a narrow list keeps only the menu. */}
          <span className="hidden items-center gap-0.5 @md:flex">
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={`Share ${entry.name}`}
              onClick={onShare}
              className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
            >
              <Share2Icon />
            </Button>
            {entry.kind === "file" ? (
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={`Download ${entry.name}`}
                onClick={onDownload}
                className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
              >
                <DownloadIcon />
              </Button>
            ) : null}
          </span>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={`More actions for ${entry.name}`}
            aria-haspopup="menu"
            onClick={(event) => onOpenMenu(entry, event.currentTarget)}
          >
            <EllipsisIcon />
          </Button>
        </div>
      </td>
    </tr>
  );
});

function EmptyState({
  title,
  detail,
  action,
}: {
  title: string;
  detail: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 px-6 py-16 text-center">
      <div className="flex size-14 items-center justify-center rounded-2xl bg-muted/60">
        <FolderOpenIcon className="size-7 text-sky-500" />
      </div>
      <div className="text-base font-medium">{title}</div>
      <p className="max-w-sm text-sm text-muted-foreground">{detail}</p>
      {action}
    </div>
  );
}
