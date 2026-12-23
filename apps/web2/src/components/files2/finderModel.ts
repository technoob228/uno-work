/**
 * Files in Work 2.0, Finder-like — the pure part: where the person is
 * (a place in the left column and a folder inside it), how that is written
 * in the URL, the path above the files, the columns of the Columns view and
 * what the arrow keys do there.
 *
 * Files belong to the person, not to a computer (Misha 14.12): the places
 * are their projects, Uno Drive, bot docs, Recents and Shared links; a
 * computer is one more place lower down ("uno-work", "MacBook Pro"), never
 * where Files opens by default.
 *
 * @module components/files2/finderModel
 */
import { NATURAL_COLLATOR } from "../files/fileTypes";
import type { FilesRouteSearch } from "../files/filesRouteSearch";
import type { PanelFilesReturnTarget } from "../files/filesPanelTab";
import type { PreviewTabScope } from "../preview/PreviewPaneContext";

export type FinderPlace = "projects" | "drive" | "docs" | "recents" | "shared" | "computer";
export type FinderViewMode = "icons" | "list" | "columns";

export interface FinderLocation {
  readonly place: FinderPlace;
  /** Projects: the open project (logical key, the same on every computer). */
  readonly projectKey?: string | undefined;
  /** Computer place, or the computer a project is opened on. */
  readonly environmentId?: string | undefined;
  /** Folder on that computer (absolute). None = the project's or the home folder. */
  readonly path?: string | undefined;
  /** Uno Drive: folder inside it, ending in "/". */
  readonly prefix?: string | undefined;
  /** Bot docs: the bot whose docs are open. */
  readonly botId?: string | undefined;
}

export const PROJECTS_LOCATION: FinderLocation = { place: "projects" };

const PLACES: ReadonlySet<string> = new Set([
  "projects",
  "drive",
  "docs",
  "recents",
  "shared",
  "computer",
]);

export function isFinderPlace(value: unknown): value is FinderPlace {
  return typeof value === "string" && PLACES.has(value);
}

/**
 * The URL → where the person is. Old links (`?path=`, `?file=`, `?cloud=1`)
 * still land where they pointed; no place at all → `fallback` (the place of
 * the last visit, or Projects).
 */
export function locationFromSearch(
  search: FilesRouteSearch,
  fallback: FinderLocation = PROJECTS_LOCATION,
): FinderLocation {
  const place = search.place;
  if (place === "projects") {
    return search.project
      ? {
          place,
          projectKey: search.project,
          ...(search.computer ? { environmentId: search.computer } : {}),
          ...(search.path ? { path: search.path } : {}),
        }
      : PROJECTS_LOCATION;
  }
  if (place === "drive") return { place, prefix: search.prefix ?? "" };
  if (place === "docs") return search.bot ? { place, botId: search.bot } : { place };
  if (place === "recents" || place === "shared") return { place };
  if (place === "computer" || search.path || search.file || search.computer) {
    return {
      place: "computer",
      ...(search.computer ? { environmentId: search.computer } : {}),
      ...(search.path ? { path: search.path } : search.file ? { path: parentOf(search.file) } : {}),
    };
  }
  if (search.cloud === "1") return { place: "drive", prefix: search.prefix ?? "" };
  return fallback;
}

/** Where the person is → the URL (`file` = a file open on top of the folder). */
export function searchFromLocation(
  location: FinderLocation,
  file?: string,
  fileEnvironmentId?: string,
): FilesRouteSearch {
  const withFile = file ? { file } : {};
  const withComputer = fileEnvironmentId ? { computer: fileEnvironmentId } : {};
  switch (location.place) {
    case "projects":
      return location.projectKey
        ? {
            place: "projects",
            project: location.projectKey,
            ...(location.environmentId ? { computer: location.environmentId } : {}),
            ...(location.path ? { path: location.path } : {}),
            ...withFile,
          }
        : { place: "projects" };
    case "drive":
      return { place: "drive", ...(location.prefix ? { prefix: location.prefix } : {}) };
    case "docs":
      return { place: "docs", ...(location.botId ? { bot: location.botId } : {}) };
    case "recents":
    case "shared":
      return { place: location.place, ...(file ? { ...withComputer, ...withFile } : {}) };
    case "computer":
      return {
        place: "computer",
        ...(location.environmentId ? { computer: location.environmentId } : {}),
        ...(location.path ? { path: location.path } : {}),
        ...withFile,
      };
  }
}

/** The row of the left column this location belongs to (inside a project: Projects). */
export function placeKeyOf(location: FinderLocation): string {
  switch (location.place) {
    case "computer":
      return `computer:${location.environmentId ?? ""}`;
    default:
      return location.place;
  }
}

// ── Places ───────────────────────────────────────────────────────────────────

export type PlaceKind = "projects" | "drive" | "docs" | "recents" | "shared" | "computer";

export interface PlaceEntry {
  readonly key: string;
  readonly kind: PlaceKind;
  readonly label: string;
  readonly location: FinderLocation;
  /** `main` on top; `computers` under their own label. */
  readonly section: "main" | "computers";
  /** A computer that can't be opened now (asleep, offline): shown, not clickable. */
  readonly unavailable?: boolean;
  /** Cloud computer or the person's own: the icon. */
  readonly cloud?: boolean;
}

export interface PlacesInput {
  readonly computers: ReadonlyArray<{
    readonly environmentId: string;
    readonly label: string;
    readonly online: boolean;
    readonly cloud: boolean;
  }>;
  readonly hasDocs: boolean;
  readonly hasShared: boolean;
}

/**
 * The left column: Projects first — the one way in to the projects (they
 * are listed inside it, not a second time here) — then Uno Drive, bot docs,
 * Recents, Shared (only when something is shared), and the computers by
 * name under their own label.
 */
export function buildPlaces(input: PlacesInput): PlaceEntry[] {
  const main: PlaceEntry[] = [
    {
      key: "projects",
      kind: "projects",
      label: "Projects",
      location: PROJECTS_LOCATION,
      section: "main",
    },
    {
      key: "drive",
      kind: "drive",
      label: "Uno Drive",
      location: { place: "drive", prefix: "" },
      section: "main",
    },
  ];
  if (input.hasDocs) {
    main.push({
      key: "docs",
      kind: "docs",
      label: "Bot docs",
      location: { place: "docs" },
      section: "main",
    });
  }
  main.push({
    key: "recents",
    kind: "recents",
    label: "Recents",
    location: { place: "recents" },
    section: "main",
  });
  if (input.hasShared) {
    main.push({
      key: "shared",
      kind: "shared",
      label: "Shared",
      location: { place: "shared" },
      section: "main",
    });
  }
  return [
    ...main,
    ...input.computers.map(
      (computer): PlaceEntry => ({
        key: `computer:${computer.environmentId}`,
        kind: "computer",
        label: computer.label,
        location: { place: "computer", environmentId: computer.environmentId },
        section: "computers",
        unavailable: !computer.online,
        cloud: computer.cloud,
      }),
    ),
  ];
}

// ── Paths ────────────────────────────────────────────────────────────────────

export function parentOf(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  const index = trimmed.lastIndexOf("/");
  return index <= 0 ? "/" : trimmed.slice(0, index);
}

export function isUnder(path: string, root: string): boolean {
  if (path === root) return true;
  const base = root.endsWith("/") ? root : `${root}/`;
  return path.startsWith(base);
}

/** `root` and every folder below it down to `path`: `/a`, `/a/b`, `/a/b/c`. */
export function foldersBetween(root: string, path: string): string[] {
  if (!isUnder(path, root)) return [root];
  const folders = [root];
  let current = root;
  for (const segment of path.slice(root.length).split("/").filter(Boolean)) {
    current = current.endsWith("/") ? `${current}${segment}` : `${current}/${segment}`;
    folders.push(current);
  }
  return folders;
}

/** Drive prefixes from the top: `a/b/` → `""`, `a/`, `a/b/`. */
export function prefixesOf(prefix: string): string[] {
  const out = [""];
  let current = "";
  for (const segment of prefix.split("/").filter(Boolean)) {
    current = `${current}${segment}/`;
    out.push(current);
  }
  return out;
}

// ── Columns ──────────────────────────────────────────────────────────────────

/** One folder the browser can list. */
export type FolderRef =
  | { readonly kind: "projects" }
  | { readonly kind: "fs"; readonly environmentId: string; readonly path: string | null }
  /** A folder of a project in the account's cloud: `path` from the project's top, "/" — the top. */
  | { readonly kind: "cloud"; readonly ref: string; readonly path: string }
  | { readonly kind: "drive"; readonly prefix: string }
  | { readonly kind: "docs" }
  | { readonly kind: "botDocs"; readonly botId: string }
  | { readonly kind: "recents" }
  | { readonly kind: "shared" };

export function folderRefKey(ref: FolderRef): string {
  switch (ref.kind) {
    case "fs":
      return `fs:${ref.environmentId}:${ref.path ?? "~"}`;
    case "cloud":
      return `cloud:${ref.ref}:${ref.path}`;
    case "drive":
      return `drive:${ref.prefix}`;
    case "botDocs":
      return `bot:${ref.botId}`;
    default:
      return ref.kind;
  }
}

/** What an empty folder of each place says. */
export function emptyFolderLine(ref: FolderRef): string {
  switch (ref.kind) {
    case "projects":
      return "No projects yet. Press + to add one.";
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
    case "cloud":
      return "Empty folder";
  }
}

/** A folder of the open cloud project ("/" — its top) as a location. */
export function cloudFolderIn(projectKey: string | undefined, path: string): FinderLocation {
  return {
    place: "projects",
    ...(projectKey ? { projectKey } : {}),
    ...(path !== "/" ? { path } : {}),
  };
}

export interface ChainContext {
  /**
   * The open project (Projects place): its folder and computer, or — read
   * from the account's cloud — its `cloudRef`, with paths from its top ("/").
   */
  readonly project?: {
    readonly environmentId: string;
    readonly root: string;
    readonly cloudRef?: string;
  } | null;
  /** The computer's home folder, once its first listing told it. */
  readonly homePath?: string | null;
}

/**
 * The folders of the Columns view, from the place's top down to where the
 * person is: each column lists one, the next column is the item picked in it.
 * `links[i]` is the id (in column i) of the folder column i + 1 shows.
 */
export function columnChain(
  location: FinderLocation,
  context: ChainContext,
): { readonly folders: FolderRef[]; readonly links: string[] } {
  switch (location.place) {
    case "projects": {
      const project = context.project;
      if (!location.projectKey || !project) return { folders: [{ kind: "projects" }], links: [] };
      const path =
        location.path && isUnder(location.path, project.root) ? location.path : project.root;
      const paths = foldersBetween(project.root, path);
      const cloudRef = project.cloudRef;
      return {
        folders: [
          { kind: "projects" },
          ...paths.map(
            (folder): FolderRef =>
              cloudRef !== undefined
                ? { kind: "cloud", ref: cloudRef, path: folder }
                : { kind: "fs", environmentId: project.environmentId, path: folder },
          ),
        ],
        links: [location.projectKey, ...paths.slice(1)],
      };
    }
    case "computer": {
      const environmentId = location.environmentId ?? "";
      const home = context.homePath ?? null;
      if (!location.path)
        return { folders: [{ kind: "fs", environmentId, path: null }], links: [] };
      const root = home && isUnder(location.path, home) ? home : home ? "/" : location.path;
      const paths = foldersBetween(root, location.path);
      return {
        folders: paths.map(
          (folder): FolderRef => ({
            kind: "fs",
            environmentId,
            // The home folder is the computer's top: listed as "no path".
            path: folder === home ? null : folder,
          }),
        ),
        links: paths.slice(1),
      };
    }
    case "drive": {
      const prefixes = prefixesOf(location.prefix ?? "");
      return {
        folders: prefixes.map((prefix): FolderRef => ({ kind: "drive", prefix })),
        links: prefixes.slice(1),
      };
    }
    case "docs":
      return location.botId
        ? {
            folders: [{ kind: "docs" }, { kind: "botDocs", botId: location.botId }],
            links: [location.botId],
          }
        : { folders: [{ kind: "docs" }], links: [] };
    case "recents":
      return { folders: [{ kind: "recents" }], links: [] };
    case "shared":
      return { folders: [{ kind: "shared" }], links: [] };
  }
}

/** The folder the person is in: the last column. */
export function currentFolder(location: FinderLocation, context: ChainContext): FolderRef {
  const { folders } = columnChain(location, context);
  return folders[folders.length - 1]!;
}

/**
 * The location column `index` of the chain stands for — what a click on an
 * item in an earlier column, or on a part of the path, goes back to.
 */
export function locationOfColumn(
  location: FinderLocation,
  context: ChainContext,
  index: number,
): FinderLocation {
  const { folders } = columnChain(location, context);
  const folder = folders[Math.max(0, Math.min(index, folders.length - 1))]!;
  return locationOfFolder(location, folder, context);
}

/** A folder of the current place as a location. */
export function locationOfFolder(
  location: FinderLocation,
  folder: FolderRef,
  context: ChainContext,
): FinderLocation {
  switch (folder.kind) {
    case "projects":
      return PROJECTS_LOCATION;
    case "fs":
      if (location.place === "projects" && location.projectKey) {
        const root = context.project?.root;
        return {
          place: "projects",
          projectKey: location.projectKey,
          ...(location.environmentId ? { environmentId: location.environmentId } : {}),
          ...(folder.path && folder.path !== root ? { path: folder.path } : {}),
        };
      }
      return {
        place: "computer",
        environmentId: folder.environmentId,
        ...(folder.path ? { path: folder.path } : {}),
      };
    case "cloud":
      return cloudFolderIn(location.projectKey, folder.path);
    case "drive":
      return { place: "drive", prefix: folder.prefix };
    case "docs":
      return { place: "docs" };
    case "botDocs":
      return { place: "docs", botId: folder.botId };
    case "recents":
      return { place: "recents" };
    case "shared":
      return { place: "shared" };
  }
}

// ── The path above the files ─────────────────────────────────────────────────

export interface Crumb {
  readonly label: string;
  readonly location: FinderLocation;
}

export interface CrumbNames {
  readonly projectName?: string | null;
  readonly computerName?: string | null;
  readonly botName?: string | null;
}

/** "Projects › fishcode › src", "Uno Drive › Invoices", "uno-work › Documents". */
export function breadcrumbsFor(
  location: FinderLocation,
  context: ChainContext,
  names: CrumbNames,
): Crumb[] {
  const label = (folder: FolderRef, index: number): string => {
    switch (folder.kind) {
      case "projects":
        return "Projects";
      case "fs": {
        if (location.place === "projects" && index === 1) return names.projectName ?? "Project";
        if (location.place === "computer" && index === 0) {
          // The computer's top: its name, unless the chain starts at "/".
          if (folder.path === null || folder.path === context.homePath)
            return names.computerName ?? "Computer";
        }
        if (folder.path === "/") return names.computerName ?? "/";
        const path = folder.path ?? "";
        return path.slice(path.replace(/\/+$/, "").lastIndexOf("/") + 1) || path;
      }
      case "cloud":
        if (index === 1) return names.projectName ?? "Project";
        return folder.path.slice(folder.path.lastIndexOf("/") + 1) || folder.path;
      case "drive":
        return folder.prefix ? (folder.prefix.split("/").findLast(Boolean) ?? "") : "Uno Drive";
      case "docs":
        return "Bot docs";
      case "botDocs":
        return names.botName ?? "Bot";
      case "recents":
        return "Recents";
      case "shared":
        return "Shared";
    }
  };
  const { folders } = columnChain(location, context);
  return folders.map((folder, index) => ({
    label: label(folder, index),
    location: locationOfFolder(location, folder, context),
  }));
}

// ── Keyboard ─────────────────────────────────────────────────────────────────

export type FinderKeyAction =
  | { readonly type: "none" }
  /** Select an item of the last column (null = none: the focus goes back a column). */
  | { readonly type: "select"; readonly id: string | null }
  /** Go into folder `id` of column `column` (the columns after it give way). */
  | { readonly type: "enter"; readonly column: number; readonly id: string }
  /** Go to column `column`'s folder and select the file `id` in it. */
  | { readonly type: "selectIn"; readonly column: number; readonly id: string }
  /** One folder up. */
  | { readonly type: "up"; readonly reselect: boolean }
  | { readonly type: "open"; readonly id: string }
  | { readonly type: "quickLook"; readonly id: string | null };

export interface ColumnsSnapshot {
  readonly columns: ReadonlyArray<{
    readonly ids: ReadonlyArray<string>;
    readonly folders: ReadonlySet<string>;
  }>;
  /** `links[i]`: the folder of column i shown in column i + 1. */
  readonly links: ReadonlyArray<string>;
  /** The file picked in the last column, if any. */
  readonly selected: string | null;
}

const NONE: FinderKeyAction = { type: "none" };

function step(ids: ReadonlyArray<string>, current: string | null, delta: number): string | null {
  if (ids.length === 0) return null;
  const index = current === null ? -1 : ids.indexOf(current);
  if (index === -1) return delta > 0 ? ids[0]! : ids[ids.length - 1]!;
  return ids[Math.max(0, Math.min(ids.length - 1, index + delta))]!;
}

/** Arrow keys, Enter and Space in the Columns view, as Finder has them. */
export function columnsKey(key: string, snap: ColumnsSnapshot): FinderKeyAction {
  const last = snap.columns.length - 1;
  if (last < 0) return NONE;
  const lastColumn = snap.columns[last]!;
  const pick = (column: number, id: string | null): FinderKeyAction => {
    if (id === null) return NONE;
    const isFolder = snap.columns[column]!.folders.has(id);
    if (column === last) return isFolder ? { type: "enter", column, id } : { type: "select", id };
    return isFolder ? { type: "enter", column, id } : { type: "selectIn", column, id };
  };
  const intoLast = (): FinderKeyAction => pick(last, lastColumn.ids[0] ?? null);

  switch (key) {
    case "ArrowDown":
    case "ArrowUp": {
      const delta = key === "ArrowDown" ? 1 : -1;
      if (snap.selected !== null) {
        const next = step(lastColumn.ids, snap.selected, delta);
        return next === snap.selected ? NONE : pick(last, next);
      }
      if (last >= 1) {
        const column = last - 1;
        const current = snap.links[column] ?? null;
        const next = step(snap.columns[column]!.ids, current, delta);
        return next === current ? NONE : pick(column, next);
      }
      return pick(last, step(lastColumn.ids, null, delta));
    }
    case "ArrowRight":
      return snap.selected !== null ? NONE : intoLast();
    case "ArrowLeft":
      if (snap.selected !== null) return { type: "select", id: null };
      return last >= 1 ? { type: "up", reselect: false } : NONE;
    case "Enter":
      return snap.selected !== null ? { type: "open", id: snap.selected } : intoLast();
    case " ":
      return { type: "quickLook", id: snap.selected ?? snap.links[last - 1] ?? null };
    default:
      return NONE;
  }
}

export interface GridSnapshot {
  readonly ids: ReadonlyArray<string>;
  readonly selected: string | null;
  /** Items per row: 1 in the list, more in Icons. */
  readonly perRow: number;
  /** There is a folder above (Backspace / ⌘↑ go there). */
  readonly canGoUp: boolean;
}

/** Keys in the Icons and List views. */
export function gridKey(
  key: string,
  snap: GridSnapshot,
  modifiers: { readonly meta?: boolean } = {},
): FinderKeyAction {
  if ((key === "ArrowUp" && modifiers.meta) || key === "Backspace") {
    return snap.canGoUp ? { type: "up", reselect: true } : NONE;
  }
  if (key === "ArrowDown" && modifiers.meta) {
    return snap.selected !== null ? { type: "open", id: snap.selected } : NONE;
  }
  const move = (delta: number): FinderKeyAction => {
    const next = step(snap.ids, snap.selected, delta);
    return next === null || next === snap.selected ? NONE : { type: "select", id: next };
  };
  switch (key) {
    case "ArrowDown":
      return move(snap.perRow);
    case "ArrowUp":
      return move(-snap.perRow);
    case "ArrowRight":
      return snap.perRow > 1 ? move(1) : NONE;
    case "ArrowLeft":
      return snap.perRow > 1 ? move(-1) : NONE;
    case "Enter":
      return snap.selected !== null ? { type: "open", id: snap.selected } : NONE;
    case " ":
      return { type: "quickLook", id: snap.selected };
    default:
      return NONE;
  }
}

// ── Lists ────────────────────────────────────────────────────────────────────

export type SortKey = "name" | "modified" | "size";

export interface SortableItem {
  readonly name: string;
  readonly isFolder: boolean;
  readonly size: number | null;
  readonly modifiedAt: string | null;
}

/** Folders first, then by the column, names in natural order ("2" before "10"). */
export function sortItems<T extends SortableItem>(
  items: ReadonlyArray<T>,
  key: SortKey,
  ascending: boolean,
): T[] {
  const direction = ascending ? 1 : -1;
  if (key === "modified") {
    const decorated = items.map((item) => ({
      item,
      time: item.modifiedAt ? Date.parse(item.modifiedAt) || 0 : 0,
    }));
    decorated.sort((left, right) => {
      if (left.item.isFolder !== right.item.isFolder) return left.item.isFolder ? -1 : 1;
      return (
        (left.time - right.time) * direction ||
        NATURAL_COLLATOR.compare(left.item.name, right.item.name)
      );
    });
    return decorated.map((entry) => entry.item);
  }
  return items.toSorted((left, right) => {
    if (left.isFolder !== right.isFolder) return left.isFolder ? -1 : 1;
    const byName = NATURAL_COLLATOR.compare(left.name, right.name);
    if (key === "size") return ((left.size ?? 0) - (right.size ?? 0)) * direction || byName;
    return byName * direction;
  });
}

const NO_PROJECT_FALLBACK = "__no_project__";

/**
 * Resolve the PreviewPane target and scope when clicking "Return to panel"
 * from `/files`, so tabs return to their originating chat/bot/project scope
 * instead of being dumped into `Everywhere` ("global").
 */
export function resolveReturnToPanelTarget(
  returnTo: PanelFilesReturnTarget,
  fallbackProjectKey: string,
): {
  readonly target: { readonly projectKey: string; readonly threadId: string | null };
  readonly scope: PreviewTabScope;
} {
  const projectKey = returnTo.projectKey ?? fallbackProjectKey ?? NO_PROJECT_FALLBACK;
  if (returnTo.threadId) {
    const scope: PreviewTabScope =
      returnTo.scope === "project" && projectKey !== NO_PROJECT_FALLBACK
        ? "project"
        : returnTo.scope === "global"
          ? "global"
          : "chat";
    return {
      target: { projectKey, threadId: returnTo.threadId },
      scope,
    };
  }
  // Bot conversation route (`/bots/<botId>`): derive bot panel thread key.
  const botMatch = /^\/bots\/([^/?#]+)/.exec(returnTo.pathname);
  if (botMatch?.[1]) {
    return {
      target: { projectKey, threadId: `bot:${decodeURIComponent(botMatch[1])}` },
      scope: "chat",
    };
  }
  if (projectKey && projectKey !== NO_PROJECT_FALLBACK) {
    return {
      target: { projectKey, threadId: null },
      scope: "project",
    };
  }
  return {
    target: { projectKey: NO_PROJECT_FALLBACK, threadId: null },
    scope: "global",
  };
}

// ── Recents noise filter ─────────────────────────────────────────────────────

const AGENT_NOISE_NAMES = new Set([
  "claude.md",
  "claude.local.md",
  "agents.md",
  "memory.md",
  "soul.md",
  "heartbeat.md",
  "bootstrap.md",
  "tools.md",
  ".ds_store",
  "thumbs.db",
]);

const NOISE_PATH_SEGMENTS = [
  "/.claude/",
  "/.codex/",
  "/.gemini/",
  "/.uno/",
  "/agent-memory/",
  "/.git/",
  "/node_modules/",
  "/library/caches/",
  "/library/saved application state/",
  "/tmp/",
  "/var/folders/",
];

const NOISE_NAME_PATTERNS: ReadonlyArray<RegExp> = [
  /^qa-.*\.(?:m?js|cjs|ts|json|txt)$/i,
  /^\d{2}[a-z]-.*\.(?:txt|json|png|log)$/i,
  /^\d{8}t\d{6}z-/i,
  /^\d+\.json$/i,
  /^com\.apple\./i,
  /^feedback_[a-z0-9_]+\.md$/i,
  /\.(?:state|lock|pid|tmp|swp)$/i,
];

/**
 * Agent internal files, QA capture logs, numeric state JSONs and OS noise
 * that should never clutter a person's Recents list (Misha 15.12).
 */
export function isRecentsNoiseFile(name: string, path?: string): boolean {
  const cleanName = name.trim();
  if (!cleanName || cleanName.startsWith(".")) return true;
  const lowerName = cleanName.toLowerCase();
  if (AGENT_NOISE_NAMES.has(lowerName)) return true;
  if (NOISE_NAME_PATTERNS.some((pattern) => pattern.test(cleanName))) return true;
  if (path) {
    const lowerPath = path.toLowerCase();
    if (NOISE_PATH_SEGMENTS.some((segment) => lowerPath.includes(segment))) return true;
  }
  return false;
}
