/**
 * Files in Work 2.0 — a file manager like Finder over the person's things:
 * places on the left (Projects first, Uno Drive, bot docs, Recents, Shared,
 * then the computers by name), back / forward and the path on top, Icons,
 * List or Columns, a preview on the right, Space for Quick Look.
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
import { useNavigate, useSearch } from "@tanstack/react-router";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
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
  PanelRightIcon,
  PencilIcon,
  PlusIcon,
  PresentationIcon,
  SearchIcon,
  Trash2Icon,
  UploadIcon,
  UsersIcon,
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
  insideProjects,
  isUnder,
  locationFromSearch,
  locationInFilter,
  locationOfColumn,
  parentOf,
  placeKeyOf,
  searchFromLocation,
  type ChainContext,
  type FinderFilter,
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
const FILTERS = ["all", "projects"] as const;
const SIDEBAR_DEFAULT = 208;
const PREVIEW_DEFAULT = 280;
const COLUMN_DEFAULT = 224;
/** Under this width the places fold into a menu on the toolbar. */
const NARROW_PX = 640;
/** The files keep at least this much room beside the preview. */
const MIN_FILES_PX = 300;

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
  const queryClient = useQueryClient();

  // ── Settings the person picks once ──
  const [filter, setFilter] = useStoredChoice<FinderFilter>("uno2:files:filter", FILTERS, "all");
  const [viewMode, setViewMode] = useStoredChoice<FinderViewMode>(
    "uno2:files:view",
    VIEW_MODES,
    "columns",
  );
  const [previewOpen, setPreviewOpen] = useStoredChoice<"1" | "0">(
    "uno2:files:preview",
    ["1", "0"],
    "1",
  );
  const [sidebarStored, setSidebarWidth] = useStoredWidth("uno2:files:sidebar-w", SIDEBAR_DEFAULT);
  const [previewStored, setPreviewWidth] = useStoredWidth("uno2:files:preview-w", PREVIEW_DEFAULT);
  const [columnWidth, setColumnWidth] = useStoredWidth("uno2:files:column-w", COLUMN_DEFAULT);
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
  const rawLocation = locationInFilter(locationFromSearch(search, lastLocation), filter);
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
    location.place === "projects" ? (member?.environmentId ?? null) : computerEnvironment
  ) as EnvironmentId | null;

  const setPlace = useCallback(
    (next: FilesRouteSearch) => void navigateFiles({ search: next }),
    [navigateFiles],
  );
  const go = useCallback(
    (next: FinderLocation) => {
      setQuery("");
      setPlace(searchFromLocation(next));
    },
    [setPlace],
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
    setPlace(JSON.parse(target) as FilesRouteSearch);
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
  const sidebarWidth = narrow ? 0 : clamp(sidebarStored, 150, Math.min(320, width * 0.32));
  const mainWidth = width - sidebarWidth;
  const previewWidth = clamp(previewStored, 220, Math.min(480, mainWidth - MIN_FILES_PX));
  const flat = location.place === "recents" || location.place === "shared" || query.trim() !== "";
  const effectiveMode: FinderViewMode = flat && viewMode === "columns" ? "list" : viewMode;
  const previewFits = mainWidth - 220 >= MIN_FILES_PX;
  const showPreview = previewOpen === "1" && effectiveMode !== "columns" && previewFits;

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

  const projectRootsForFilter = useMemo(
    () => projectRoots.map(({ environmentId, root }) => ({ environmentId, root })),
    [projectRoots],
  );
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
      return filter === "projects"
        ? {
            ...recents,
            items: insideProjects(
              recents.items,
              (item) =>
                item.target.type === "fs"
                  ? { environmentId: item.target.environmentId, path: item.target.path }
                  : null,
              projectRootsForFilter,
            ),
          }
        : recents;
    }
    if (location.place === "shared") return shared;
    return listing;
  }, [
    deepSearch.data,
    deepSearch.isPending,
    filter,
    fsHere,
    listing,
    location.place,
    crumbsLabel,
    searchRoot,
    projectRootsForFilter,
    query,
    recents,
    shared,
  ]);

  // ── Places ──
  const places = useMemo(
    () =>
      buildPlaces({
        filter,
        projects: projects.map((entry) => ({ key: entry.key, name: entry.name })),
        computers: computers.map((computer) => ({
          environmentId: computer.environmentId,
          label: computer.label,
          online: computer.online,
          cloud: computer.cloud,
        })),
        hasDocs: docs.groups.length > 0,
        hasShared: shared.count > 0,
      }),
    [computers, docs.groups.length, filter, projects, shared.count],
  );
  const activePlace = placeKeyOf(location);
  const highlightedPlace =
    filter === "projects" || location.place !== "projects" ? activePlace : "projects";
  const pickPlace = (place: PlaceEntry) => go(place.location);
  const changeFilter = (next: FinderFilter) => {
    setFilter(next);
    const allowed = locationInFilter(location, next);
    if (allowed !== location) go(allowed);
  };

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
      if (owner && ownerMember && filter === "projects") {
        return {
          place: "projects",
          projectKey: owner.key,
          environmentId,
          ...(folder !== ownerMember.root ? { path: folder } : {}),
        };
      }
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
    [filter, location.environmentId, location.place, projects],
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
        const folder = locationOfFsPath(target.environmentId, parentOf(target.path));
        setQuery("");
        setPlace(searchFromLocation(folder, target.path));
        return;
      }
      case "share": {
        const folder = locationOfFsPath(target.environmentId, parentOf(target.share.path));
        setPlace(searchFromLocation(folder, target.share.path));
        return;
      }
      case "drive":
        void openDriveFile(target.key);
        return;
      case "doc":
        void navigate({
          to: "/bots/$botId",
          params: { botId: target.bot.id },
          search: { doc: target.doc.id },
        });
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
      const settings = projectSettingsTarget(target.project);
      if (settings) {
        actions.push({
          id: "share",
          label: "Sharing and settings…",
          icon: <UsersIcon />,
          run: () => setDialog({ type: "projectSettings", target: settings }),
        });
      }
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
        return;
      }
      // Columns: a folder opens in the next column at once; a file is picked.
      const into = folderLocation(item);
      if (into) {
        go(into);
        return;
      }
      if (column === chain.folders.length - 1) select(item.id);
      else goAndSelect(locationOfColumn(location, context, column), item.id);
    },
    onOpen: openItem,
    onMenu: (item, event: ReactMouseEvent) => {
      event.preventDefault();
      if (column === null) select(item.id);
      setMenu({ item, x: event.clientX, y: event.clientY });
    },
  });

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
  const selectedItem = findItem(selectedId);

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
  const crumbs = breadcrumbsFor(location, context, {
    projectName: project?.name ?? null,
    computerName: computerEnvironment ? computerLabel(computerEnvironment) : null,
    botName: docs.groups.find((group) => group.bot.id === location.botId)?.bot.name ?? null,
  });

  // A long path on a narrow window: the top, "…" for the folders between, the last ones.
  const crumbRoom = width < 900 ? 2 : width < 1300 ? 3 : 6;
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
        return filter === "projects"
          ? "Nothing opened in your projects lately."
          : "Nothing opened lately.";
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

  const preview = (item: FinderItem | null) =>
    item ? (
      <ItemPreview
        item={item}
        hand={hand}
        driveBucket={driveBucket}
        details={projectDetails(item)}
        actions={previewActions(item)}
      />
    ) : (
      <div className="flex h-full items-center justify-center p-6 text-center text-xs text-muted-foreground">
        Pick something to see it here.
      </div>
    );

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

  const toolbar = (
    <header
      className={cn(
        "flex h-12 shrink-0 items-center gap-1.5 border-b border-border px-3",
        isElectron && "drag-region",
      )}
      data-testid="files2-toolbar"
    >
      <div className="no-drag flex shrink-0 items-center gap-0.5">
        <SidebarShowButton />
        {narrow ? (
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
      </div>
      <nav
        aria-label="Path"
        className="no-drag flex min-w-0 flex-1 items-center gap-0.5 overflow-hidden text-sm"
        data-testid="files2-path"
      >
        {shownCrumbs.map((entry, index) => {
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
        })}
      </nav>
      <div className="no-drag flex shrink-0 items-center gap-1.5">
        {shareProject ? (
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
        {viewSwitch}
        <div className="relative">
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
        {newMenu}
        {effectiveMode !== "columns" && previewFits ? (
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={previewOpen === "1" ? "Hide preview" : "Show preview"}
            title={previewOpen === "1" ? "Hide preview" : "Show preview"}
            aria-pressed={previewOpen === "1"}
            onClick={() => setPreviewOpen(previewOpen === "1" ? "0" : "1")}
          >
            <PanelRightIcon />
          </Button>
        ) : null}
      </div>
    </header>
  );

  const content = (() => {
    if (search.file && fileEnvironment) {
      return (
        <FileViewer
          key={search.file}
          environmentId={fileEnvironment}
          path={search.file}
          uploads={uploads}
          onBack={() => setPlace(searchFromLocation(location))}
          onShare={(entry) => setDialog({ type: "share", environmentId: fileEnvironment, entry })}
          onRename={(entry) => setDialog({ type: "rename", environmentId: fileEnvironment, entry })}
          onMove={(entry) => setDialog({ type: "move", environmentId: fileEnvironment, entry })}
          onDelete={(entry) => setDialog({ type: "delete", environmentId: fileEnvironment, entry })}
          onCopyPath={(path) => void navigator.clipboard?.writeText(path)}
        />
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
      const selectedInLast = selectedId !== null ? findItem(selectedId) : null;
      return (
        <ColumnsStrip
          depth={`${currentKey}|${selectedId ?? ""}|${selectedInLast && !selectedInLast.isFolder ? "preview" : ""}`}
        >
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
          {selectedInLast && !selectedInLast.isFolder ? (
            <div
              className="h-full min-w-[260px] flex-1 overflow-y-auto"
              data-testid="files2-preview-column"
            >
              {preview(selectedInLast)}
            </div>
          ) : (
            <div className="min-w-8 flex-1" />
          )}
        </ColumnsStrip>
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
          items={flat ? shown.items : shown.items}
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
    // Icons/List sort the same way the eye reads them.
    return (
      <div className="flex h-full min-h-0">
        <div className="min-w-0 flex-1">{body}</div>
        {showPreview ? (
          <>
            <ResizeHandle
              width={previewWidth}
              min={220}
              max={480}
              side="right"
              onChange={setPreviewWidth}
              onReset={() => setPreviewWidth(PREVIEW_DEFAULT)}
              label="Preview width"
            />
            <aside
              className="h-full shrink-0 overflow-y-auto"
              style={{ width: previewWidth }}
              aria-label="Preview"
            >
              {preview(selectedItem)}
            </aside>
          </>
        ) : null}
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
        {toolbar}
        <div className="flex min-h-0 flex-1">
          {narrow ? null : (
            <>
              <div className="h-full shrink-0" style={{ width: sidebarWidth }}>
                <PlacesSidebar
                  places={places}
                  activeKey={highlightedPlace}
                  filter={filter}
                  onFilter={changeFilter}
                  onPick={pickPlace}
                  projectsByKey={projectsByKey}
                />
              </div>
              <ResizeHandle
                width={sidebarWidth}
                min={150}
                max={320}
                side="left"
                onChange={setSidebarWidth}
                onReset={() => setSidebarWidth(SIDEBAR_DEFAULT)}
                label="Sidebar width"
              />
            </>
          )}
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
