/**
 * Files in Work 2.0 — a file manager like Finder over the person's things:
 * places on the left (Projects first, Uno Drive, bot docs, Recents, Shared,
 * then the computers by name), back / forward and the path on top, Icons,
 * List or Columns, a preview on the right, Space for Quick Look.
 *
 * An opened file takes most of the width on the right (the Files viewer:
 * text and code, markdown, pictures, PDF, tables); the browser steps aside
 * into one narrow list of the file's folder, where ↑ ↓ switch the file.
 * × or Esc closes it and the browser comes back as it was (Misha 15.12).
 *
 * Files belongs to the person, not to a computer (Misha 14.12): it opens on
 * Projects, or where the person was last time; a computer's own folders are
 * one more place. Widths of the panes and columns are dragged and kept.
 *
 * Route: `/files?place=projects&project=<key>&path=<folder>&file=<file>` and
 * the like (finderModel). The v1 screen stays as it was without the flag.
 *
 * @module components/files2/Uno2FilesView
 */
import type { EnvironmentId, FilesEntry } from "@t3tools/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useRouter, useSearch } from "@tanstack/react-router";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  Columns3Icon,
  CopyIcon,
  DownloadIcon,
  EllipsisIcon,
  FileSpreadsheetIcon,
  FileTextIcon,
  FolderInputIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  LayoutGridIcon,
  LinkIcon,
  ListIcon,
  MenuIcon,
  PanelLeftIcon,
  PanelRightIcon,
  PencilIcon,
  PlusIcon,
  PresentationIcon,
  SearchIcon,
  Trash2Icon,
  UploadIcon,
  UsersIcon,
  XIcon,
} from "lucide-react";
import {
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";

import { readEnvironmentApi } from "../../environmentApi";
import { isElectron } from "../../env";
import { cn, newCommandId } from "../../lib/utils";
import {
  pickFilesForProjectUpload,
  pickFolderForProjectUpload,
  readDroppedUploadFiles,
} from "../../projectUploadPickers";
import type { ProjectUploadFile } from "../../projectUpload";
import { DriveShareDialog } from "../drive/DriveShareDialog";
import { driveStateQueryOptions } from "../drive/driveApi";
import { useCloudUpload } from "../files/CloudBrowser";
import { DeleteDialog, MoveDialog, NameDialog } from "../files/FilesDialogs";
import { FileViewer } from "../files/FileViewer";
import { UploadPanel, useFilesUploads } from "../files/FilesUploads";
import { NEW_FILE_TEMPLATES, type NewFileKind } from "../files/FilesView";
import { ShareDialog } from "../files/ShareDialog";
import {
  createFile,
  downloadFile,
  filesApi,
  filesListQueryOptions,
  filesQueryKeys,
  filesSearchQueryOptions,
} from "../files/filesApi";
import { formatQuota } from "../files/CloudBrowser";
import { fileKindOf } from "../files/fileTypes";
import { untitledFileName } from "../files/untitledName";
import { isOfficeFile } from "../office/officeFormats";
import {
  ProjectSettingsDialog,
  type ProjectSettingsTarget,
} from "../projectSync/ProjectSettingsDialog";
import { computerFileTab } from "../../navigation/useOpenComputerFile";
import { usePanelFilesStore } from "../files/filesPanelTab";
import { makeFilesTabFile, useOptionalPreviewPane } from "../preview/PreviewPaneContext";
import { useSidebarDRailVisible } from "../sidebar/sidebarDState";
import { SidebarShowButton } from "../sidebar/SidebarShowButton";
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
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { SidebarInset } from "../ui/sidebar";
import { toastManager } from "../ui/toast";
import {
  ColumnsStrip,
  FinderColumn,
  FolderState,
  IconsView,
  ListView,
  type GridLayout,
  type ItemHandlers,
  type ListSort,
} from "./FinderBrowsers";
import {
  PlacesSidebar,
  ResizeHandle,
  clamp,
  readStoredJson,
  useElementWidth,
  useStoredChoice,
  useStoredWidth,
  writeStoredJson,
} from "./FinderChrome";
import { ItemPreview, QuickLook } from "./FinderPreview";
import {
  breadcrumbsFor,
  buildPlaces,
  columnChain,
  columnsKey,
  folderRefKey,
  gridKey,
  isUnder,
  locationFromSearch,
  locationOfColumn,
  parentOf,
  placeKeyOf,
  searchFromLocation,
  type ChainContext,
  type FinderKeyAction,
  type FinderLocation,
  type FinderViewMode,
  type FolderRef,
  type PlaceEntry,
} from "./finderModel";
import {
  projectMemberFor,
  useFinderComputers,
  useFinderDocs,
  useFinderHand,
  useFinderProjects,
  useFolderListing,
  useRecents,
  useShared,
  type FinderItem,
  type FinderProject,
  type FolderListing,
  type WhereNames,
} from "./useFinderData";
import type { FilesRouteSearch } from "../files/filesRouteSearch";
import { visitPlace } from "../files/filesHistory";

const LAST_PLACE_KEY = "uno2:files:last";
const VIEW_MODES = ["icons", "list", "columns"] as const;
const SIDEBAR_DEFAULT = 176;
const SIDEBAR_COMPACT_PX = 44;
const COLUMN_DEFAULT = 196;
/** The folder's list beside an open file. */
const OPEN_LIST_DEFAULT = 240;
/** Under this width the places fold into a menu on the toolbar. */
const NARROW_PX = 640;
/** An open file keeps at least this much room beside the folder's list. */
const MIN_VIEWER_PX = 420;
/** A window narrower than this: an open file takes all of it. */
const NARROW_WINDOW_PX = 900;

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : "Something went wrong.";
const failed = (title: string) => (error: unknown) =>
  toastManager.add({ type: "error", title, description: errorText(error) });

function readLastLocation(): FinderLocation | undefined {
  const stored = readStoredJson(LAST_PLACE_KEY);
  if (!stored || typeof stored !== "object") return undefined;
  const search = stored as FilesRouteSearch;
  return search.place ? locationFromSearch(search) : undefined;
}

/** A key for "this folder" that the selection and history hang on. */
const locationKey = (location: FinderLocation) => JSON.stringify(searchFromLocation(location));

type Dialog =
  | { type: "none" }
  | { type: "newFolder"; environmentId: EnvironmentId; parent: string }
  | { type: "rename"; environmentId: EnvironmentId; entry: FilesEntry }
  | { type: "move"; environmentId: EnvironmentId; entry: FilesEntry }
  | { type: "delete"; environmentId: EnvironmentId; entry: FilesEntry }
  | { type: "share"; environmentId: EnvironmentId; entry: FilesEntry }
  | { type: "driveShare"; key: string; name: string }
  | { type: "driveDelete"; key: string; name: string }
  | { type: "projectRename"; project: FinderProject }
  | { type: "projectSettings"; target: ProjectSettingsTarget };

export function Uno2FilesView() {
  const search = useSearch({ from: "/_chat/files" });
  const navigateFiles = useNavigate({ from: "/files" });
  const navigate = useNavigate();
  const router = useRouter();
  const queryClient = useQueryClient();
  const preview = useOptionalPreviewPane();
  const returnTo = usePanelFilesStore((state) => state.returnTo);
  const railVisible = useSidebarDRailVisible();

  // ── Settings the person picks once ──
  const [viewMode, setViewMode] = useStoredChoice<FinderViewMode>(
    "uno2:files:view",
    VIEW_MODES,
    "columns",
  );
  const [placesShown, setPlacesShown] = useStoredChoice<"1" | "0">(
    "uno2:files:places",
    ["1", "0"],
    "1",
  );
  const [sidebarStored, setSidebarWidth] = useStoredWidth("uno2:files:places-w", SIDEBAR_DEFAULT);
  const [columnWidth, setColumnWidth] = useStoredWidth("uno2:files:col-w", COLUMN_DEFAULT);
  const [openListStored, setOpenListWidth] = useStoredWidth(
    "uno2:files:open-list-w",
    OPEN_LIST_DEFAULT,
  );
  const [fileUnsaved, setFileUnsaved] = useState(false);
  const [openNonFsItem, setOpenNonFsItem] = useState<FinderItem | null>(null);
  const [showHidden, setShowHidden] = useState(false);
  const [sort, setSort] = useState<ListSort>({ key: "name", ascending: true });
  const [query, setQuery] = useState("");

  // ── Data ──
  const computers = useFinderComputers();
  const hand = useFinderHand(computers);
  const projects = useFinderProjects(computers);
  const projectsByKey = useMemo(
    () => new Map(projects.map((project) => [project.key, project])),
    [projects],
  );
  const docs = useFinderDocs(true);
  const driveState = useQuery(driveStateQueryOptions(hand));
  const driveBucket = driveState.data?.available ? driveState.data.bucketId : null;
  const computerLabel = useCallback(
    (environmentId: string) =>
      computers.find((computer) => computer.environmentId === environmentId)?.label ?? "Computer",
    [computers],
  );
  const projectRoots = useMemo(
    () =>
      projects.flatMap((project) =>
        project.members.map((member) => ({
          environmentId: member.environmentId as string,
          root: member.root,
          name: project.name,
        })),
      ),
    [projects],
  );
  const where = useMemo<WhereNames>(
    () => ({
      label: (environmentId, path) =>
        projectRoots.find(
          (root) => root.environmentId === environmentId && isUnder(path, root.root),
        )?.name ?? computerLabel(environmentId),
    }),
    [computerLabel, projectRoots],
  );

  // ── Where the person is ──
  const [lastLocation] = useState(readLastLocation);
  const rawLocation = locationFromSearch(search, lastLocation);
  const location: FinderLocation =
    rawLocation.place === "computer" && !rawLocation.environmentId && hand
      ? { ...rawLocation, environmentId: hand }
      : rawLocation;
  const project =
    location.place === "projects" && location.projectKey
      ? (projectsByKey.get(location.projectKey) ?? null)
      : null;
  const member = projectMemberFor(project, location.environmentId);
  const computerEnvironment =
    location.place === "computer"
      ? ((location.environmentId ?? null) as EnvironmentId | null)
      : null;
  const home = useQuery({
    ...filesListQueryOptions(computerEnvironment, null, false),
    enabled: computerEnvironment !== null,
  });
  const context: ChainContext = {
    project: member ? { environmentId: member.environmentId, root: member.root } : null,
    homePath: home.data?.rootPath ?? null,
  };
  const chain = columnChain(location, context);
  const current = chain.folders[chain.folders.length - 1]!;
  const currentKey = locationKey(location);
  const fsEnvironment = current.kind === "fs" ? (current.environmentId as EnvironmentId) : null;
  const fsPath = current.kind === "fs" ? (current.path ?? home.data?.rootPath ?? null) : null;
  const fsHere = useMemo(
    () => (fsEnvironment ? { environmentId: fsEnvironment, path: fsPath } : null),
    [fsEnvironment, fsPath],
  );
  const fileEnvironment = (
    location.place === "projects"
      ? (member?.environmentId ?? (search.computer as EnvironmentId | undefined) ?? null)
      : location.place === "recents" || location.place === "shared"
        ? ((search.computer as EnvironmentId | undefined) ?? hand)
        : computerEnvironment
  ) as EnvironmentId | null;

  const setPlace = useCallback(
    (next: FilesRouteSearch) => void navigateFiles({ search: next }),
    [navigateFiles],
  );
  // With a file open, walking its project or computer keeps the file on the right.
  const keepsFile = useCallback(
    (next: FinderLocation) =>
      search.file !== undefined &&
      next.place === location.place &&
      next.projectKey === location.projectKey &&
      next.environmentId === location.environmentId,
    [location.environmentId, location.place, location.projectKey, search.file],
  );
  const go = useCallback(
    (next: FinderLocation) => {
      setQuery("");
      setOpenNonFsItem(null);
      setPlace(searchFromLocation(next, keepsFile(next) ? search.file : undefined));
    },
    [keepsFile, search.file, setPlace],
  );
  // The place of this visit is where the next one starts.
  useEffect(() => writeStoredJson(LAST_PLACE_KEY, JSON.parse(currentKey)), [currentKey]);

  // Back / forward walk the folders visited here.
  const [history, setHistory] = useState<{ entries: ReadonlyArray<string>; index: number }>({
    entries: [],
    index: -1,
  });
  useEffect(() => setHistory((stack) => visitPlace(stack, currentKey)), [currentKey]);
  const stepHistory = (delta: -1 | 1) => {
    const target = history.entries[history.index + delta];
    if (target === undefined) return;
    setHistory((stack) => ({ ...stack, index: stack.index + delta }));
    setQuery("");
    const next = locationFromSearch(JSON.parse(target) as FilesRouteSearch);
    setPlace(searchFromLocation(next, keepsFile(next) ? search.file : undefined));
  };

  // ── Selection: one item of the open folder ──
  const [selection, setSelection] = useState<{ key: string; id: string | null }>({
    key: "",
    id: null,
  });
  const selectedId = selection.key === currentKey ? selection.id : null;
  const select = useCallback(
    (id: string | null) => setSelection({ key: currentKey, id }),
    [currentKey],
  );
  const goAndSelect = (next: FinderLocation, id: string | null) => {
    setSelection({ key: locationKey(next), id });
    go(next);
  };

  // ── Layout ──
  const [rootRef, rootWidth] = useElementWidth<HTMLDivElement>();
  const width = rootWidth ?? 1200;
  const narrow = width < NARROW_PX;
  // A file open on the right (`?file=` or a Drive/doc item): Places stays as a compact icon rail
  // + the folder's list sits beside the large rendered preview.
  const openFile = search.file && fileEnvironment ? search.file : null;
  const hasOpenPreview = openFile !== null || openNonFsItem !== null;
  const fileFull =
    hasOpenPreview &&
    (narrow || (typeof window !== "undefined" && window.innerWidth < NARROW_WINDOW_PX));
  const showPlaces = !narrow && placesShown === "1";
  const compactPlaces = hasOpenPreview && !fileFull;
  const sidebarWidth = showPlaces
    ? compactPlaces
      ? SIDEBAR_COMPACT_PX
      : clamp(sidebarStored, 140, Math.min(280, width * 0.3))
    : 0;
  const mainWidth = width - sidebarWidth;
  const openListWidth = clamp(
    openListStored,
    180,
    Math.min(340, mainWidth - MIN_VIEWER_PX, Math.max(180, mainWidth * 0.3)),
  );
  const flat = location.place === "recents" || location.place === "shared" || query.trim() !== "";
  const effectiveMode: FinderViewMode = flat && viewMode === "columns" ? "list" : viewMode;

  // ── The open folder's listing (Icons, List) ──
  const listingInput = { projects, hand, showHidden, docs };
  const listing = useFolderListing(current, listingInput);
  const recents = useRecents(computers, hand, where, location.place === "recents");
  const shared = useShared(computers, where);
  const searchRoot =
    fsHere && query.trim()
      ? location.place === "projects" && member
        ? member.root
        : fsHere.path
      : null;
  const crumbsLabel = location.place === "projects" ? (project?.name ?? null) : null;
  const deepSearch = useQuery({
    ...filesSearchQueryOptions(fsHere?.environmentId ?? null, searchRoot, query.trim()),
    enabled: fsHere !== null && query.trim().length > 0,
  });

  const flatListing: FolderListing = useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    if (trimmed) {
      if (fsHere && deepSearch.data) {
        return {
          items: deepSearch.data.entries.map((entry) => ({
            id: entry.path,
            name: entry.name,
            isFolder: entry.kind === "directory",
            kind: fileKindOf(entry.name, entry.kind === "directory"),
            size: entry.kind === "directory" ? null : entry.size,
            modifiedAt: entry.modifiedAt,
            hidden: entry.hidden,
            // Where under the searched folder: "back/cmd", or the folder itself.
            where:
              searchRoot && parentOf(entry.path) !== searchRoot && isUnder(entry.path, searchRoot)
                ? parentOf(entry.path).slice(searchRoot.length + 1)
                : (crumbsLabel ?? (parentOf(entry.path).split("/").pop() || "/")),
            target: {
              type: "fs" as const,
              environmentId: fsHere.environmentId,
              path: entry.path,
              entry,
            },
          })),
          isPending: false,
          error: null,
          homePath: null,
        };
      }
      const source =
        location.place === "recents"
          ? recents.items
          : location.place === "shared"
            ? shared.items
            : listing.items;
      return {
        ...listing,
        isPending: fsHere ? deepSearch.isPending : listing.isPending,
        items: source.filter((item) => item.name.toLowerCase().includes(trimmed)),
      };
    }
    if (location.place === "recents") {
      return recents;
    }
    if (location.place === "shared") return shared;
    return listing;
  }, [
    deepSearch.data,
    deepSearch.isPending,
    fsHere,
    listing,
    location.place,
    crumbsLabel,
    searchRoot,
    query,
    recents,
    shared,
  ]);

  // ── Places ──
  const places = useMemo(
    () =>
      buildPlaces({
        computers: computers.map((computer) => ({
          environmentId: computer.environmentId,
          label: computer.label,
          online: computer.online,
          cloud: computer.cloud,
        })),
        hasDocs: docs.groups.length > 0,
        hasShared: shared.count > 0,
      }),
    [computers, docs.groups.length, shared.count],
  );
  const activePlace = placeKeyOf(location);
  const pickPlace = (place: PlaceEntry) => go(place.location);

  // ── Uploads, new files ──
  const uploadEnvironment = fsHere?.environmentId ?? (current.kind === "drive" ? hand : null);
  const uploads = useFilesUploads(uploadEnvironment ?? fileEnvironment ?? hand);
  const uploadToDrive = useCloudUpload({
    environmentId: hand,
    bucketId: driveBucket,
    bucketName: "Uno Drive",
    prefix: current.kind === "drive" ? current.prefix : "",
    uploads,
  });
  const refresh = () => void queryClient.invalidateQueries({ queryKey: filesQueryKeys.all });
  const uploadHere = (files: ProjectUploadFile[]) => {
    if (files.length === 0) return;
    if (current.kind === "drive") {
      void uploadToDrive(files);
      return;
    }
    if (fsHere?.path) void uploads.start({ targetDir: fsHere.path, files });
  };
  const canWrite =
    (fsHere !== null && fsHere.path !== null) || (current.kind === "drive" && driveBucket !== null);
  const createNew = async (kind: NewFileKind) => {
    if (!fsHere?.path) return;
    try {
      const folder = await queryClient.fetchQuery(
        filesListQueryOptions(fsHere.environmentId, fsHere.path, true),
      );
      const name = untitledFileName(
        NEW_FILE_TEMPLATES[kind].name,
        folder.entries.map((entry) => entry.name),
      );
      const created = await createFile(
        fsHere.environmentId,
        fsHere.path,
        name,
        await NEW_FILE_TEMPLATES[kind].contents(),
      );
      refresh();
      if (!isElectron && isOfficeFile(created.path)) {
        void navigate({ to: "/office", search: { path: created.path } });
        return;
      }
      setPlace(searchFromLocation(location, created.path));
    } catch (error) {
      failed("Couldn't create it")(error);
    }
  };

  // ── Opening things ──
  /** The place and folder a file on a computer belongs to: its project if it has one. */
  const locationOfFsPath = useCallback(
    (environmentId: string, folder: string): FinderLocation => {
      const owner = projects.find((candidate) =>
        candidate.members.some(
          (entry) => entry.environmentId === environmentId && isUnder(folder, entry.root),
        ),
      );
      const ownerMember = owner?.members.find(
        (entry) => entry.environmentId === environmentId && isUnder(folder, entry.root),
      );
      if (owner && ownerMember && location.place === "projects") {
        return {
          place: "projects",
          projectKey: owner.key,
          ...(location.environmentId ? { environmentId } : {}),
          ...(folder !== ownerMember.root ? { path: folder } : {}),
        };
      }
      return { place: "computer", environmentId, path: folder };
    },
    [location.environmentId, location.place, projects],
  );

  const folderLocation = (item: FinderItem): FinderLocation | null => {
    const target = item.target;
    switch (target.type) {
      case "project":
        return { place: "projects", projectKey: target.project.key };
      case "fs":
        return item.isFolder ? locationOfFsPath(target.environmentId, target.path) : null;
      case "drive":
        return target.folder ? { place: "drive", prefix: target.key } : null;
      case "bot":
        return { place: "docs", botId: target.bot.id };
      case "share":
        return target.share.kind === "folder"
          ? locationOfFsPath(target.environmentId, target.share.path)
          : null;
      case "doc":
        return null;
    }
  };

  const openDriveFile = async (key: string) => {
    if (driveBucket === null || !hand) return;
    if (!isElectron && isOfficeFile(key)) {
      void navigate({ to: "/office", search: { bucket: driveBucket, key } });
      return;
    }
    try {
      const { url } = await filesApi(hand).cloudDownloadUrl({ bucketId: driveBucket, key });
      window.open(url, "_blank", "noopener");
    } catch (error) {
      failed("Couldn't open it")(error);
    }
  };

  const openItem = (item: FinderItem) => {
    const into = folderLocation(item);
    if (into) {
      go(into);
      return;
    }
    const target = item.target;
    switch (target.type) {
      case "fs": {
        setOpenNonFsItem(null);
        // Stay in Recents / Shared so the list stays put and arrows walk it.
        if (location.place === "recents" || location.place === "shared") {
          setPlace(searchFromLocation(location, target.path, target.environmentId));
          return;
        }
        // Already in this folder: update only `?file=` so the folder query stays warm (no flicker).
        if (fsHere && fsHere.environmentId === target.environmentId && parentOf(target.path) === fsHere.path) {
          setPlace(searchFromLocation(location, target.path));
          return;
        }
        const folder = locationOfFsPath(target.environmentId, parentOf(target.path));
        setQuery("");
        setPlace(searchFromLocation(folder, target.path));
        return;
      }
      case "share": {
        setOpenNonFsItem(null);
        if (location.place === "shared") {
          setPlace(searchFromLocation(location, target.share.path, target.environmentId));
          return;
        }
        const folder = locationOfFsPath(target.environmentId, parentOf(target.share.path));
        setPlace(searchFromLocation(folder, target.share.path));
        return;
      }
      case "drive":
        if (search.file) setPlace(searchFromLocation(location));
        setOpenNonFsItem(item);
        return;
      case "doc":
        if (search.file) setPlace(searchFromLocation(location));
        setOpenNonFsItem(item);
        return;
      default:
        return;
    }
  };

  const downloadItem = (item: FinderItem) => {
    if (item.target.type === "fs") {
      void downloadFile(item.target.environmentId, item.target.path).catch(
        failed("Couldn't download"),
      );
    } else if (item.target.type === "drive" && driveBucket !== null && hand) {
      void filesApi(hand)
        .cloudDownloadUrl({ bucketId: driveBucket, key: item.target.key })
        .then(({ url }) => window.open(url, "_blank", "noopener"), failed("Couldn't download"));
    }
  };

  const projectSettingsTarget = (entry: FinderProject): ProjectSettingsTarget | null => {
    const owner = projectMemberFor(entry, location.environmentId);
    return owner
      ? {
          environmentId: owner.environmentId,
          projectId: owner.projectId as ProjectSettingsTarget["projectId"],
          name: entry.name,
          cwd: owner.root,
        }
      : null;
  };

  // ── Dialogs, menus, Quick Look ──
  const [dialog, setDialog] = useState<Dialog>({ type: "none" });
  const closeDialog = () => setDialog({ type: "none" });
  const [menu, setMenu] = useState<{ item: FinderItem; x: number; y: number } | null>(null);
  const [quickLook, setQuickLook] = useState<FinderItem | null>(null);

  const itemActions = (
    item: FinderItem,
  ): Array<{
    id: string;
    label: string;
    icon: ReactNode;
    run: () => void;
    destructive?: boolean;
  }> => {
    const actions: Array<{
      id: string;
      label: string;
      icon: ReactNode;
      run: () => void;
      destructive?: boolean;
    }> = [{ id: "open", label: "Open", icon: <FolderOpenIcon />, run: () => openItem(item) }];
    const target = item.target;
    if (target.type === "project") {
      actions.push({
        id: "rename",
        label: "Rename…",
        icon: <PencilIcon />,
        run: () => setDialog({ type: "projectRename", project: target.project }),
      });
      // Sharing and settings: one way — Share on top, inside the project.
    }
    if (target.type === "fs") {
      const env = target.environmentId;
      actions.push({
        id: "share",
        label: "Share link…",
        icon: <LinkIcon />,
        run: () => setDialog({ type: "share", environmentId: env, entry: target.entry }),
      });
      if (!item.isFolder) {
        actions.push({
          id: "download",
          label: "Download",
          icon: <DownloadIcon />,
          run: () => downloadItem(item),
        });
      }
      actions.push(
        {
          id: "rename",
          label: "Rename…",
          icon: <PencilIcon />,
          run: () => setDialog({ type: "rename", environmentId: env, entry: target.entry }),
        },
        {
          id: "move",
          label: "Move to…",
          icon: <FolderInputIcon />,
          run: () => setDialog({ type: "move", environmentId: env, entry: target.entry }),
        },
        {
          id: "copyPath",
          label: "Copy path",
          icon: <CopyIcon />,
          run: () =>
            void navigator.clipboard
              ?.writeText(target.path)
              .then(() => toastManager.add({ type: "success", title: "Path copied" })),
        },
        {
          id: "delete",
          label: "Delete…",
          icon: <Trash2Icon />,
          destructive: true,
          run: () => setDialog({ type: "delete", environmentId: env, entry: target.entry }),
        },
      );
    }
    if (target.type === "drive" && !target.folder) {
      actions.push(
        {
          id: "download",
          label: "Download",
          icon: <DownloadIcon />,
          run: () => downloadItem(item),
        },
        {
          id: "share",
          label: "Share link…",
          icon: <LinkIcon />,
          run: () => setDialog({ type: "driveShare", key: target.key, name: item.name }),
        },
        {
          id: "delete",
          label: "Delete…",
          icon: <Trash2Icon />,
          destructive: true,
          run: () => setDialog({ type: "driveDelete", key: target.key, name: item.name }),
        },
      );
    }
    if (target.type === "share") {
      const entry: FilesEntry = {
        name: target.share.name,
        path: target.share.path,
        kind: target.share.kind === "folder" ? "directory" : "file",
        size: 0,
        modifiedAt: target.share.createdAt,
        hidden: false,
        isSymlink: false,
      };
      actions.push({
        id: "share",
        label: "Link settings…",
        icon: <LinkIcon />,
        run: () => setDialog({ type: "share", environmentId: target.environmentId, entry }),
      });
    }
    return actions;
  };

  const handlersFor = (column: number | null): ItemHandlers => ({
    onPick: (item) => {
      if (column === null) {
        select(item.id);
        // Single click on a file opens the rendered preview right away (Misha 15.12).
        if (!item.isFolder) openItem(item);
        return;
      }
      // Columns: a folder opens in the next column at once; a file opens the rendered preview right away.
      const into = folderLocation(item);
      if (into) {
        go(into);
        return;
      }
      if (column === chain.folders.length - 1) {
        select(item.id);
      } else {
        setSelection({ key: locationKey(locationOfColumn(location, context, column)), id: item.id });
      }
      openItem(item);
    },
    onOpen: openItem,
    onMenu: (item, event: ReactMouseEvent) => {
      event.preventDefault();
      if (column === null) select(item.id);
      setMenu({ item, x: event.clientX, y: event.clientY });
    },
  });

  // ── A file open on the right: its folder's list beside it ──
  const openListItems = useRef<ReadonlyArray<FinderItem>>([]);
  const openListRef = useRef<HTMLDivElement | null>(null);
  const openPicked = selectedId ?? openFile ?? openNonFsItem?.id ?? null;
  const closeFile = () => {
    if (!hasOpenPreview) return;
    // Back in the browser, the file stays picked: the eye finds where it was.
    setSelection({ key: currentKey, id: openFile ?? openNonFsItem?.id ?? null });
    setFileUnsaved(false);
    setOpenNonFsItem(null);
    if (openFile) setPlace(searchFromLocation(location));
  };
  /** In the list beside a file: a file switches the preview on the right, a folder opens in the list. */
  const pickInOpenList = (item: FinderItem) => {
    const into = folderLocation(item);
    if (into) {
      go(into);
      return;
    }
    select(item.id);
    if (item.id !== openFile && item.id !== openNonFsItem?.id) openItem(item);
  };
  const openListHandlers: ItemHandlers = {
    onPick: pickInOpenList,
    onOpen: pickInOpenList,
    onMenu: (item, event: ReactMouseEvent) => {
      event.preventDefault();
      setMenu({ item, x: event.clientX, y: event.clientY });
    },
  };
  // Opened by a click on a row: keep keyboard focus on the list so ↑ ↓ step through files.
  useEffect(() => {
    if (!hasOpenPreview) return;
    const active = document.activeElement;
    if (!active || active === document.body || !rootRef.current?.contains(active)) {
      openListRef.current?.focus({ preventScroll: true });
    }
  }, [hasOpenPreview, rootRef]);

  // ── Keyboard ──
  const gridLayout = useRef<GridLayout>({ ids: [], perRow: 1 });
  const columnItems = useRef<Map<number, ReadonlyArray<FinderItem>>>(new Map());
  // A column reporting new items redraws the view: the preview column needs them.
  const [, columnsChanged] = useReducer((count: number) => count + 1, 0);
  const chainLength = chain.folders.length;
  useEffect(() => {
    for (const index of columnItems.current.keys()) {
      if (index >= chainLength) columnItems.current.delete(index);
    }
  }, [chainLength]);
  const reportColumn = (index: number, items: ReadonlyArray<FinderItem>) => {
    const before = columnItems.current.get(index);
    const same =
      before !== undefined &&
      before.length === items.length &&
      before.every((item, at) => item.id === items[at]?.id && item.name === items[at]?.name);
    columnItems.current.set(index, items);
    if (!same) columnsChanged();
  };
  const shownItems: ReadonlyArray<FinderItem> = flat ? flatListing.items : listing.items;
  const findItem = (id: string | null): FinderItem | null => {
    if (id === null) return null;
    for (const items of [shownItems, ...columnItems.current.values()]) {
      const found = items.find((item) => item.id === id);
      if (found) return found;
    }
    return null;
  };

  const apply = (action: FinderKeyAction) => {
    switch (action.type) {
      case "none":
        return false;
      case "select":
        select(action.id);
        return true;
      case "enter": {
        const item = columnItems.current.get(action.column)?.find((i) => i.id === action.id);
        const into = item ? folderLocation(item) : null;
        if (into) go(into);
        return true;
      }
      case "selectIn":
        goAndSelect(locationOfColumn(location, context, action.column), action.id);
        return true;
      case "up": {
        if (chain.folders.length < 2) return false;
        const parent = locationOfColumn(location, context, chain.folders.length - 2);
        goAndSelect(parent, action.reselect ? (chain.links[chain.links.length - 1] ?? null) : null);
        return true;
      }
      case "open": {
        const item = findItem(action.id);
        if (item) openItem(item);
        return true;
      }
      case "quickLook":
        setQuickLook(quickLook ? null : findItem(action.id));
        return true;
    }
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    const target = event.target as HTMLElement;
    if (target.closest("input, textarea, [contenteditable='true'], [role='dialog']")) return;
    if (event.key === "." && event.shiftKey && (event.metaKey || event.ctrlKey)) {
      setShowHidden((value) => !value);
      event.preventDefault();
      return;
    }
    if (hasOpenPreview) {
      // Esc closes the file (unsaved edits ask first, through ×).
      if (event.key === "Escape" && !fileUnsaved) {
        closeFile();
        event.preventDefault();
        return;
      }
      // Arrows inside the file scroll the file; in the list they switch the file.
      if (target.closest("[data-files2-viewer]")) return;
      const ids = openListItems.current.map((item) => item.id);
      const at = openPicked ? ids.indexOf(openPicked) : -1;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        const next =
          openListItems.current[
            at < 0 ? 0 : clamp(at + (event.key === "ArrowDown" ? 1 : -1), 0, ids.length - 1)
          ];
        if (next && next.id !== openPicked) {
          if (next.isFolder) select(next.id);
          else pickInOpenList(next);
        }
        event.preventDefault();
      } else if (event.key === "Enter" && at >= 0) {
        pickInOpenList(openListItems.current[at]!);
        event.preventDefault();
      }
      return;
    }
    let action: FinderKeyAction;
    if (effectiveMode === "columns" && !flat) {
      const columns = chain.folders.map((_, index) => {
        const items = columnItems.current.get(index) ?? [];
        return {
          ids: items.map((item) => item.id),
          folders: new Set(items.filter((item) => item.isFolder).map((item) => item.id)),
        };
      });
      action = columnsKey(event.key, { columns, links: chain.links, selected: selectedId });
    } else {
      action = gridKey(
        event.key,
        {
          ids: gridLayout.current.ids,
          selected: selectedId,
          perRow: effectiveMode === "icons" ? gridLayout.current.perRow : 1,
          canGoUp: !flat && chain.folders.length > 1,
        },
        { meta: event.metaKey || event.ctrlKey },
      );
    }
    if (apply(action)) event.preventDefault();
  };

  // ── Drop files in from the desktop ──
  const [dropping, setDropping] = useState(false);
  const dragDepth = useRef(0);

  // ── Pieces ──
  // Breadcrumbs always reflect the opened file's own folder (never a stale subfolder from columns/URL).
  const crumbLocation =
    openFile && fileEnvironment && location.place !== "recents" && location.place !== "shared"
      ? locationOfFsPath(fileEnvironment, parentOf(openFile))
      : location;
  const crumbs = breadcrumbsFor(crumbLocation, context, {
    projectName: project?.name ?? null,
    computerName: computerEnvironment ? computerLabel(computerEnvironment) : null,
    botName: docs.groups.find((group) => group.bot.id === crumbLocation.botId)?.bot.name ?? null,
  });

  // A long path on a narrow window: the top, "…" for the folders between, the last ones.
  // A file open beside the list: the path sits over the narrow list only.
  const fileBeside = hasOpenPreview && !fileFull;
  const crumbRoom = fileBeside ? 1 : width < 900 ? 2 : width < 1300 ? 3 : 6;
  const shownCrumbs: Array<
    { kind: "crumb"; crumb: (typeof crumbs)[number] } | { kind: "more"; hidden: typeof crumbs }
  > =
    crumbs.length > crumbRoom + 1
      ? [
          { kind: "crumb", crumb: crumbs[0]! },
          { kind: "more", hidden: crumbs.slice(1, crumbs.length - crumbRoom) },
          ...crumbs
            .slice(crumbs.length - crumbRoom)
            .map((crumb) => ({ kind: "crumb" as const, crumb })),
        ]
      : crumbs.map((crumb) => ({ kind: "crumb" as const, crumb }));

  const offlineLine =
    location.place === "projects" && project && member && !member.online
      ? `${project.name} is on ${member.environmentLabel}, which is offline.`
      : location.place === "projects" && location.projectKey && !project && projects.length > 0
        ? "This project isn't here anymore."
        : null;

  const emptyLine = (ref: FolderRef): string => {
    switch (ref.kind) {
      case "projects":
        return "No projects yet.";
      case "drive":
        return "Nothing in Uno Drive yet. Drop files here.";
      case "docs":
        return "Bots haven't written any docs yet.";
      case "botDocs":
        return "No docs.";
      case "recents":
        return "Nothing opened lately.";
      case "shared":
        return "Nothing is shared by link.";
      case "fs":
        return "Empty folder";
    }
  };

  const previewActions = (item: FinderItem) => {
    const actions = itemActions(item).filter((action) =>
      ["open", "share", "download"].includes(action.id),
    );
    // Open fills the row; the others share the next one.
    return actions.map((action, index) => (
      <Button
        key={action.id}
        size="xs"
        variant={index === 0 ? "default" : "outline"}
        className={
          index === 0 || (index === actions.length - 1 && index % 2 === 1) ? "col-span-2" : ""
        }
        onClick={action.run}
      >
        {action.icon}
        {action.label.replace(/…$/, "")}
      </Button>
    ));
  };

  const projectDetails = (item: FinderItem) =>
    item.target.type === "project" ? (
      <ul className="space-y-1 text-xs text-muted-foreground" data-testid="files2-project-where">
        {item.target.project.members.map((entry) => (
          <li
            key={`${entry.environmentId}:${entry.root}`}
            className="flex min-w-0 items-center gap-1.5"
          >
            <span
              className={cn(
                "size-1.5 shrink-0 rounded-full",
                entry.online ? "bg-emerald-500" : "bg-muted-foreground/40",
              )}
            />
            <span className="shrink-0 text-foreground">{entry.environmentLabel}</span>
            <span className="min-w-0 truncate" title={entry.root}>
              {entry.root}
            </span>
          </li>
        ))}
      </ul>
    ) : null;

  const viewSwitch = (
    <div
      className="flex shrink-0 items-center rounded-lg bg-muted/60 p-0.5"
      role="radiogroup"
      aria-label="View"
    >
      {(
        [
          ["icons", LayoutGridIcon, "Icons"],
          ["list", ListIcon, "List"],
          ["columns", Columns3Icon, "Columns"],
        ] as const
      ).map(([mode, Icon, label]) => (
        <button
          key={mode}
          type="button"
          role="radio"
          aria-checked={viewMode === mode}
          aria-label={label}
          title={label}
          data-testid={`files2-view-${mode}`}
          onClick={() => setViewMode(mode)}
          className={cn(
            "inline-flex h-6 w-7 cursor-pointer items-center justify-center rounded-md transition-colors [&_svg]:size-3.5",
            viewMode === mode
              ? "bg-background text-foreground shadow-xs"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          <Icon />
        </button>
      ))}
    </div>
  );

  const newMenu = canWrite ? (
    <Menu>
      <MenuTrigger
        render={
          <Button size="icon-sm" variant="ghost" aria-label="New or upload" title="New or upload" />
        }
        data-testid="files2-new"
      >
        <PlusIcon />
      </MenuTrigger>
      <MenuPopup align="end" className="w-52">
        {fsHere?.path ? (
          <>
            <MenuItem
              onClick={() =>
                setDialog({
                  type: "newFolder",
                  environmentId: fsHere.environmentId,
                  parent: fsHere.path!,
                })
              }
            >
              <FolderPlusIcon />
              New folder
            </MenuItem>
            <MenuItem onClick={() => void createNew("word")}>
              <FileTextIcon />
              Word document
            </MenuItem>
            <MenuItem onClick={() => void createNew("spreadsheet")}>
              <FileSpreadsheetIcon />
              Spreadsheet
            </MenuItem>
            <MenuItem onClick={() => void createNew("presentation")}>
              <PresentationIcon />
              Presentation
            </MenuItem>
            <MenuItem onClick={() => void createNew("document")}>
              <FileTextIcon />
              Text
            </MenuItem>
            <MenuSeparator />
          </>
        ) : null}
        <MenuItem onClick={() => pickFilesForProjectUpload(uploadHere)}>
          <UploadIcon />
          Upload files…
        </MenuItem>
        <MenuItem onClick={() => pickFolderForProjectUpload(uploadHere)}>
          <FolderInputIcon />
          Upload folder…
        </MenuItem>
      </MenuPopup>
    </Menu>
  ) : null;

  const shareProject =
    location.place === "projects" && project ? projectSettingsTarget(project) : null;

  const returnToPanel = useCallback(() => {
    if (!returnTo || !preview) return;
    const envId = (fileEnvironment ?? fsHere?.environmentId ?? returnTo.environmentId ?? hand) as
      | EnvironmentId
      | null;
    const targetPath = openFile;
    const folderPath = fsHere?.path ?? (targetPath ? parentOf(targetPath) : undefined);
    if (envId) {
      const filesTab = makeFilesTabFile(envId, returnTo.threadId);
      const nextPlace: FilesRouteSearch = {
        ...(folderPath ? { path: folderPath } : {}),
        ...(targetPath ? { file: targetPath } : {}),
        computer: envId,
      };
      usePanelFilesStore.getState().setPlace(filesTab.id, nextPlace);
      if (targetPath) {
        preview.openFile(computerFileTab(targetPath, envId));
      } else {
        preview.openFile(filesTab);
      }
      preview.setOpen(true);
    }
    const backPath = returnTo.pathname;
    usePanelFilesStore.getState().setReturnTo(null);
    router.history.push(backPath);
  }, [fileEnvironment, fsHere?.environmentId, fsHere?.path, hand, openFile, preview, returnTo, router]);

  const toolbar = (
    <header
      className={cn(
        "flex h-11 shrink-0 items-center gap-1.5 border-b border-border px-2.5",
        isElectron && "drag-region",
        // In Electron with the collapsed sidebar rail, clear the protruding green macOS button.
        isElectron && railVisible && !fileBeside && "pl-[36px] fullscreen:pl-2.5",
        // Over the folder's list only, so nothing here reads as the file's header.
        fileBeside && "border-r",
      )}
      data-testid="files2-toolbar"
    >
      <div className="no-drag flex shrink-0 items-center gap-0.5">
        <SidebarShowButton />
        {!narrow ? (
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={placesShown === "1" ? "Hide places" : "Show places"}
            title={placesShown === "1" ? "Hide places" : "Show places"}
            aria-pressed={placesShown === "1"}
            data-testid="files2-places-toggle"
            onClick={() => setPlacesShown(placesShown === "1" ? "0" : "1")}
          >
            <PanelLeftIcon />
          </Button>
        ) : null}
        {narrow && !hasOpenPreview ? (
          <Menu>
            <MenuTrigger render={<Button size="icon-sm" variant="ghost" aria-label="Places" />}>
              <MenuIcon />
            </MenuTrigger>
            <MenuPopup align="start" className="w-56">
              {places.map((place) => (
                <MenuItem
                  key={place.key}
                  disabled={place.unavailable}
                  onClick={() => pickPlace(place)}
                >
                  {place.label}
                </MenuItem>
              ))}
            </MenuPopup>
          </Menu>
        ) : null}
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Back"
          title="Back"
          disabled={history.index <= 0}
          onClick={() => stepHistory(-1)}
        >
          <ArrowLeftIcon />
        </Button>
        {fileBeside && history.index >= history.entries.length - 1 ? null : (
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Forward"
            title="Forward"
            disabled={history.index >= history.entries.length - 1}
            onClick={() => stepHistory(1)}
          >
            <ArrowRightIcon />
          </Button>
        )}
      </div>
      <nav
        aria-label="Path"
        className="no-drag flex min-w-0 flex-1 items-center gap-0.5 overflow-hidden text-sm"
        data-testid="files2-path"
      >
        {fileBeside && crumbs.length > 1 ? (
          <Menu>
            <MenuTrigger
              render={
                <button
                  type="button"
                  aria-current="location"
                  title={crumbs.map((c) => c.label).join(" / ")}
                  className="inline-flex max-w-full min-w-0 cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 font-semibold text-foreground hover:bg-accent"
                />
              }
            >
              <span className="min-w-0 truncate">{crumbs[crumbs.length - 1]!.label}</span>
              <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
            </MenuTrigger>
            <MenuPopup align="start" className="w-56">
              {crumbs.slice(0, -1).map((crumb) => (
                <MenuItem
                  key={locationKey(crumb.location)}
                  onClick={() => go(crumb.location)}
                >
                  <FolderOpenIcon />
                  {crumb.label}
                </MenuItem>
              ))}
            </MenuPopup>
          </Menu>
        ) : (
          shownCrumbs.map((entry, index) => {
            const last = index === shownCrumbs.length - 1;
            return (
              <span
                key={entry.kind === "more" ? "more" : locationKey(entry.crumb.location)}
                className={cn(
                  "flex min-w-0 items-center gap-0.5",
                  last ? "shrink-[0.3]" : entry.kind === "more" ? "shrink-0" : "shrink-[3]",
                )}
              >
                {index > 0 ? (
                  <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground/60" />
                ) : null}
                {entry.kind === "more" ? (
                  <Menu>
                    <MenuTrigger
                      render={
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          aria-label="Folders above"
                          title="Folders above"
                        />
                      }
                    >
                      <EllipsisIcon />
                    </MenuTrigger>
                    <MenuPopup align="start" className="w-52">
                      {entry.hidden.map((crumb) => (
                        <MenuItem
                          key={locationKey(crumb.location)}
                          onClick={() => go(crumb.location)}
                        >
                          <FolderOpenIcon />
                          {crumb.label}
                        </MenuItem>
                      ))}
                    </MenuPopup>
                  </Menu>
                ) : (
                  <button
                    type="button"
                    aria-current={last ? "location" : undefined}
                    onClick={() => go(entry.crumb.location)}
                    title={entry.crumb.label}
                    className={cn(
                      "min-w-0 cursor-pointer truncate rounded-md px-1.5 py-0.5 hover:bg-accent",
                      last
                        ? "min-w-12 font-semibold text-foreground"
                        : "min-w-8 text-muted-foreground",
                    )}
                  >
                    {entry.crumb.label}
                  </button>
                )}
              </span>
            );
          })
        )}
      </nav>
      <div className="no-drag flex shrink-0 items-center gap-1.5">
        {/* With a file open, Share is the file's (in its header): one Share on screen. */}
        {shareProject && !hasOpenPreview ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => setDialog({ type: "projectSettings", target: shareProject })}
            data-testid="files2-project-share"
          >
            <UsersIcon />
            <span className={cn(width < 900 && "sr-only")}>Share</span>
          </Button>
        ) : null}
        {hasOpenPreview ? null : viewSwitch}
        <div className={cn("relative", hasOpenPreview && "hidden")}>
          <SearchIcon className="pointer-events-none absolute top-1/2 left-2 z-10 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            type="search"
            size="sm"
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") setQuery("");
            }}
            placeholder="Search"
            aria-label="Search"
            className={cn("ps-6", width < 900 ? "w-28" : "w-44")}
            data-testid="files2-search"
          />
        </div>
        {returnTo && preview ? (
          <Button
            size={fileBeside ? "icon-sm" : "sm"}
            variant="outline"
            onClick={returnToPanel}
            aria-label="Return to panel"
            title="Return to panel"
            data-testid="files2-return-to-panel"
          >
            <PanelRightIcon />
            {fileBeside ? null : <span className={cn(width < 900 && "sr-only")}>Return to panel</span>}
          </Button>
        ) : null}
        {newMenu}
      </div>
    </header>
  );

  const fileViewer = (path: string, environmentId: EnvironmentId) => (
    <FileViewer
      environmentId={environmentId}
      path={path}
      uploads={uploads}
      onBack={closeFile}
      {...(fileFull ? {} : { onClose: closeFile })}
      onUnsavedChange={setFileUnsaved}
      onShare={(entry) => setDialog({ type: "share", environmentId, entry })}
      onRename={(entry) => setDialog({ type: "rename", environmentId, entry })}
      onMove={(entry) => setDialog({ type: "move", environmentId, entry })}
      onDelete={(entry) => setDialog({ type: "delete", environmentId, entry })}
      onCopyPath={(copied) => void navigator.clipboard?.writeText(copied)}
    />
  );

  const nonFsViewer = (item: FinderItem) => {
    const target = item.target;
    return (
      <div className="flex h-full min-h-0 flex-col">
        <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border px-4">
          <div className="min-w-0 flex-1 truncate text-sm font-medium">{item.name}</div>
          <div className="flex shrink-0 items-center gap-1.5">
            {target.type === "drive" ? (
              <Button size="sm" variant="outline" onClick={() => void openDriveFile(target.key)}>
                <DownloadIcon />
                Open
              </Button>
            ) : target.type === "doc" ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  void navigate({
                    to: "/bots/$botId",
                    params: { botId: target.bot.id },
                    search: { doc: target.doc.id },
                  })
                }
              >
                <FolderOpenIcon />
                Open in bot
              </Button>
            ) : null}
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Close"
              title="Close (Esc)"
              onClick={closeFile}
            >
              <XIcon />
            </Button>
          </div>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <ItemPreview
            item={item}
            hand={hand}
            driveBucket={driveBucket}
            details={projectDetails(item)}
            actions={previewActions(item)}
            large
          />
        </div>
      </div>
    );
  };

  const openListListing = flat ? flatListing : listing;
  const content = (() => {
    if (hasOpenPreview) {
      const rightPane =
        openFile && fileEnvironment
          ? fileViewer(openFile, fileEnvironment)
          : openNonFsItem
            ? nonFsViewer(openNonFsItem)
            : null;
      if (fileFull) {
        return (
          <div className="h-full min-w-0" data-files2-viewer data-testid="files2-file">
            {rightPane}
          </div>
        );
      }
      return (
        <div className="flex h-full min-h-0">
          {/* The list's width plus its 1px edge: the path squeezes, never widens it. */}
          <div
            className="flex h-full min-h-0 shrink-0 flex-col overflow-hidden"
            style={{ width: openListWidth + 1 }}
          >
            {toolbar}
            <div
              ref={openListRef}
              tabIndex={-1}
              className="flex min-h-0 flex-1 outline-none"
              aria-label="Folder"
              data-testid="files2-open-list"
            >
              <FinderColumn
                listing={openListListing}
                picked={openPicked}
                focused
                width={openListWidth}
                onWidth={setOpenListWidth}
                onResetWidth={() => setOpenListWidth(OPEN_LIST_DEFAULT)}
                handlers={openListHandlers}
                onLayout={(layout) => {
                  const byId = new Map(openListListing.items.map((item) => [item.id, item]));
                  openListItems.current = layout.ids.flatMap((id) => byId.get(id) ?? []);
                }}
                empty={emptyLine(
                  flat ? { kind: location.place === "shared" ? "shared" : "recents" } : current,
                )}
                testId="files2-open-list-items"
              />
            </div>
          </div>
          <div className="h-full min-w-0 flex-1" data-files2-viewer data-testid="files2-file">
            {rightPane}
          </div>
        </div>
      );
    }
    if (offlineLine) {
      return (
        <div
          className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground"
          data-testid="files2-folder-state"
        >
          {offlineLine}
        </div>
      );
    }
    if (effectiveMode === "columns") {
      const last = chain.folders.length - 1;
      const focusedColumn = selectedId !== null ? last : Math.max(0, last - 1);
      return (
        <div className="flex h-full min-h-0">
          <div className="h-full min-w-0 flex-1">
            <ColumnsStrip depth={`${currentKey}|${selectedId ?? ""}`}>
              {chain.folders.map((folder, index) => (
                <ColumnSlot
                  key={folderRefKey(folder)}
                  folder={folder}
                  listingInput={listingInput}
                  picked={index < last ? (chain.links[index] ?? null) : selectedId}
                  focused={index === focusedColumn}
                  width={columnWidth}
                  onWidth={setColumnWidth}
                  onResetWidth={() => setColumnWidth(COLUMN_DEFAULT)}
                  handlers={handlersFor(index)}
                  onItems={(items) => reportColumn(index, items)}
                  empty={emptyLine(folder)}
                  testId={`files2-column-${index}`}
                />
              ))}
              <div className="min-w-8 flex-1" />
            </ColumnsStrip>
          </div>
        </div>
      );
    }
    const shown = flat ? flatListing : listing;
    const body =
      shown.items.length === 0 ? (
        <FolderState
          listing={shown}
          empty={
            query.trim()
              ? `Nothing called “${query.trim()}”.`
              : emptyLine(
                  flat ? { kind: location.place === "shared" ? "shared" : "recents" } : current,
                )
          }
        />
      ) : effectiveMode === "icons" ? (
        <IconsView
          items={shown.items}
          selected={selectedId}
          handlers={handlersFor(null)}
          onLayout={(layout) => {
            gridLayout.current = layout;
          }}
        />
      ) : (
        <ListView
          items={shown.items}
          selected={selectedId}
          handlers={handlersFor(null)}
          onLayout={(layout) => {
            gridLayout.current = layout;
          }}
          sort={sort}
          onSort={setSort}
          showWhere={flat}
          presorted={location.place === "recents" && !query.trim()}
        />
      );
    return (
      <div className="flex h-full min-h-0">
        <div className="min-w-0 flex-1">{body}</div>
      </div>
    );
  })();

  const status = (() => {
    if (search.file) return null;
    const count = (flat ? flatListing : listing).items.length;
    const parts: string[] = [];
    if (effectiveMode !== "columns" || flat)
      parts.push(`${count} ${count === 1 ? "item" : "items"}`);
    if (location.place === "drive" && driveState.data?.available) {
      parts.push(formatQuota(driveState.data.usedBytes, driveState.data.quotaBytes));
    }
    if (showHidden) parts.push("Hidden files shown");
    return parts.length > 0 ? parts.join(" · ") : null;
  })();

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden bg-background text-foreground">
      <div
        ref={rootRef}
        className="group/finder flex h-full min-h-0 min-w-0 flex-col outline-none"
        data-testid="files2-view"
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        {fileBeside ? null : toolbar}
        <div className="flex min-h-0 flex-1">
          {showPlaces ? (
            <>
              <div className="h-full shrink-0" style={{ width: sidebarWidth }}>
                <PlacesSidebar
                  places={places}
                  activeKey={activePlace}
                  onPick={pickPlace}
                  compact={compactPlaces}
                  topClearance={isElectron && railVisible && compactPlaces}
                />
              </div>
              {compactPlaces ? null : (
                <ResizeHandle
                  width={sidebarWidth}
                  min={140}
                  max={280}
                  side="left"
                  onChange={setSidebarWidth}
                  onReset={() => setSidebarWidth(SIDEBAR_DEFAULT)}
                  label="Sidebar width"
                />
              )}
            </>
          ) : null}
          <main
            className="relative flex min-h-0 min-w-0 flex-1 flex-col"
            tabIndex={0}
            aria-label="Files"
            data-testid="files2-main"
            onDragEnter={(event) => {
              if (!canWrite || !event.dataTransfer.types.includes("Files")) return;
              dragDepth.current += 1;
              setDropping(true);
            }}
            onDragLeave={() => {
              dragDepth.current = Math.max(0, dragDepth.current - 1);
              if (dragDepth.current === 0) setDropping(false);
            }}
            onDragOver={(event) => {
              if (canWrite && event.dataTransfer.types.includes("Files")) event.preventDefault();
            }}
            onDrop={(event) => {
              if (!canWrite) return;
              event.preventDefault();
              dragDepth.current = 0;
              setDropping(false);
              void readDroppedUploadFiles(event.dataTransfer).then(uploadHere);
            }}
          >
            <div className="min-h-0 flex-1">{content}</div>
            {status ? (
              <footer
                className="flex h-7 shrink-0 items-center border-t border-border px-4 text-2xs text-muted-foreground"
                data-testid="files2-status"
              >
                <span className="truncate">{status}</span>
              </footer>
            ) : null}
            {dropping ? (
              <div className="pointer-events-none absolute inset-2 z-20 flex items-center justify-center rounded-xl border-2 border-dashed border-primary bg-primary/5">
                <span className="rounded-lg bg-popover px-3 py-2 text-sm font-medium shadow-lg">
                  Drop to upload into {crumbs[crumbs.length - 1]?.label ?? "this folder"}
                </span>
              </div>
            ) : null}
          </main>
        </div>
      </div>

      <UploadPanel batches={uploads.batches} onDismiss={uploads.dismiss} />

      <Menu open={menu !== null} onOpenChange={(open) => !open && setMenu(null)}>
        {menu ? (
          <MenuPopup
            align="start"
            side="bottom"
            sideOffset={2}
            className="w-52"
            anchor={{
              getBoundingClientRect: () =>
                DOMRect.fromRect({ x: menu.x, y: menu.y, width: 0, height: 0 }),
            }}
            data-testid="files2-menu"
          >
            {itemActions(menu.item).map((action) => (
              <MenuItem
                key={action.id}
                variant={action.destructive ? "destructive" : "default"}
                onClick={() => {
                  setMenu(null);
                  action.run();
                }}
              >
                {action.icon}
                {action.label}
              </MenuItem>
            ))}
          </MenuPopup>
        ) : null}
      </Menu>

      <QuickLook
        item={quickLook}
        hand={hand}
        driveBucket={driveBucket}
        actions={quickLook ? previewActions(quickLook) : null}
        onClose={() => setQuickLook(null)}
      />

      <NameDialog
        open={dialog.type === "newFolder"}
        title="New folder"
        initialName="Untitled folder"
        confirmLabel="Create"
        onOpenChange={(open) => !open && closeDialog()}
        onSubmit={async (name) => {
          if (dialog.type !== "newFolder") return;
          await filesApi(dialog.environmentId).createFolder({ parentPath: dialog.parent, name });
          refresh();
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
          if (dialog.type !== "rename" || name === dialog.entry.name) return;
          const renamed = await filesApi(dialog.environmentId).rename({
            path: dialog.entry.path,
            newName: name,
          });
          refresh();
          if (search.file === dialog.entry.path)
            setPlace(searchFromLocation(location, renamed.path));
          else if (selectedId === dialog.entry.path) select(renamed.path);
        }}
      />
      <NameDialog
        open={dialog.type === "projectRename"}
        title="Rename project"
        description="The folder keeps its name."
        initialName={dialog.type === "projectRename" ? dialog.project.name : ""}
        confirmLabel="Rename"
        onOpenChange={(open) => !open && closeDialog()}
        onSubmit={async (name) => {
          if (dialog.type !== "projectRename") return;
          const title = name.trim();
          if (!title || title === dialog.project.name) return;
          // Every computer the project is on gets the new name.
          const reachable = dialog.project.members.filter((entry) => entry.online);
          if (reachable.length === 0) throw new Error("The project's computers are offline.");
          await Promise.all(
            reachable.map((entry) =>
              readEnvironmentApi(entry.environmentId)?.orchestration.dispatchCommand({
                type: "project.meta.update",
                commandId: newCommandId(),
                projectId: entry.projectId as ProjectSettingsTarget["projectId"],
                title,
              }),
            ),
          );
        }}
      />
      <DeleteDialog
        open={dialog.type === "delete"}
        entries={dialog.type === "delete" ? [dialog.entry] : []}
        onOpenChange={(open) => !open && closeDialog()}
        onConfirm={async () => {
          if (dialog.type !== "delete") return;
          await filesApi(dialog.environmentId).delete({ paths: [dialog.entry.path] });
          refresh();
          if (search.file === dialog.entry.path) setPlace(searchFromLocation(location));
          toastManager.add({ type: "success", title: `Deleted “${dialog.entry.name}”` });
        }}
      />
      {dialog.type === "move" ? (
        <MoveFor
          environmentId={dialog.environmentId}
          entry={dialog.entry}
          onClose={closeDialog}
          onMoved={(moved) => {
            refresh();
            if (search.file === dialog.entry.path) setPlace(searchFromLocation(location, moved));
          }}
        />
      ) : null}
      <ShareDialog
        open={dialog.type === "share"}
        environmentId={dialog.type === "share" ? dialog.environmentId : null}
        entry={dialog.type === "share" ? dialog.entry : null}
        onOpenChange={(open) => !open && closeDialog()}
      />
      <DriveShareDialog
        environmentId={hand}
        target={dialog.type === "driveShare" ? { key: dialog.key, name: dialog.name } : null}
        onOpenChange={(open) => !open && closeDialog()}
      />
      <AlertDialog
        open={dialog.type === "driveDelete"}
        onOpenChange={(open) => !open && closeDialog()}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Delete “{dialog.type === "driveDelete" ? dialog.name : ""}”?
            </AlertDialogTitle>
            <AlertDialogDescription>It goes from Uno Drive for good.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>Cancel</AlertDialogClose>
            <Button
              variant="destructive"
              onClick={() => {
                if (dialog.type !== "driveDelete" || driveBucket === null || !hand) return;
                const { key, name } = dialog;
                closeDialog();
                void filesApi(hand)
                  .cloudDelete({ bucketId: driveBucket, key })
                  .then(() => {
                    toastManager.add({ type: "success", title: `Deleted “${name}”` });
                    void queryClient.invalidateQueries({ queryKey: ["files", "cloud"] });
                  }, failed("Couldn't delete"));
              }}
            >
              Delete
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
      <ProjectSettingsDialog
        target={dialog.type === "projectSettings" ? dialog.target : null}
        onClose={closeDialog}
      />
    </SidebarInset>
  );
}

/** One column of the Columns view: its folder's listing, reported up for the keys. */
function ColumnSlot(props: {
  readonly folder: FolderRef;
  readonly listingInput: Parameters<typeof useFolderListing>[1];
  readonly picked: string | null;
  readonly focused: boolean;
  readonly width: number;
  readonly onWidth: (next: number) => void;
  readonly onResetWidth: () => void;
  readonly handlers: ItemHandlers;
  readonly onItems: (items: ReadonlyArray<FinderItem>) => void;
  readonly empty: string;
  readonly testId: string;
}) {
  const listing = useFolderListing(props.folder, props.listingInput);
  const { onItems } = props;
  return (
    <FinderColumn
      listing={listing}
      picked={props.picked}
      focused={props.focused}
      width={props.width}
      onWidth={props.onWidth}
      onResetWidth={props.onResetWidth}
      handlers={props.handlers}
      onLayout={(layout) => {
        const byId = new Map(listing.items.map((item) => [item.id, item]));
        onItems(layout.ids.flatMap((id) => byId.get(id) ?? []));
      }}
      empty={props.empty}
      testId={props.testId}
    />
  );
}

/** Move to…: the folder picker of Files, from the computer's home. */
function MoveFor(props: {
  readonly environmentId: EnvironmentId;
  readonly entry: FilesEntry;
  readonly onClose: () => void;
  readonly onMoved: (path: string) => void;
}) {
  const home = useQuery(filesListQueryOptions(props.environmentId, null, false));
  const root = home.data?.rootPath;
  if (!root) return null;
  return (
    <MoveDialog
      open
      environmentId={props.environmentId}
      rootPath={root}
      startPath={parentOf(props.entry.path)}
      entries={[props.entry]}
      onOpenChange={(open) => !open && props.onClose()}
      onMove={async (destination) => {
        const result = await filesApi(props.environmentId).move({
          paths: [props.entry.path],
          destinationPath: destination,
        });
        props.onMoved(result.entries[0]?.path ?? props.entry.path);
      }}
    />
  );
}
