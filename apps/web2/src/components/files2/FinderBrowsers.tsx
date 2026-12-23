/**
 * Files 2.0 — the three ways to look at a folder, as in Finder: Icons, List
 * and Columns. All three are viewport-virtualized (Icons by visual row chunks,
 * List and Columns by fixed 28px rows) so folders with 2,000+ entries render
 * only the visible slice. Each reports the order of what it shows so the arrow
 * keys walk the same order the eye does (finderModel `gridKey` / `columnsKey`).
 *
 * One click picks, a double click opens. In Columns a click on a folder
 * opens it in the next column at once (that's what columns are for).
 *
 * @module components/files2/FinderBrowsers
 */
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  CircleIcon,
  Loader2Icon,
} from "lucide-react";
import {
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type DragEvent,
} from "react";

import { cn } from "../../lib/utils";
import { isCloudPreparing, isCloudTooBig } from "../../uno2/projectStoreClient";
import { Skeleton } from "../ui/skeleton";
import { formatFileSize, formatModified } from "../files/fileTypes";
import { useVirtualWindow } from "../files/useProgressiveRows";
import {
  FinderItemIcon,
  ResizeHandle,
  useElementWidth,
  type ResizeCssVarTarget,
} from "./FinderChrome";
import { kindLabel } from "./FinderPreview";
import { FILE_DRAG_TYPE, readFileDrag, writeFileDrag, type DraggedFiles } from "./moveByDrag";
import { sortItems, type SortKey } from "./finderModel";
import type { FinderItem, FolderListing } from "./useFinderData";
import type { MarkedMap } from "./useMarkedItems";

export interface ItemHandlers {
  readonly onPick: (item: FinderItem, event: ReactMouseEvent) => void;
  readonly onOpen: (item: FinderItem) => void;
  readonly onMenu: (item: FinderItem, event: ReactMouseEvent) => void;
  /** Pointer hover / down / focus prefetch so opening a file feels instant. */
  readonly onPrefetch?: (item: FinderItem) => void;
  /** Items dragged onto a folder of the same computer. */
  readonly onMoveInto?: (moved: DraggedFiles, folder: FinderItem) => void;
  /** Several picked at once (⌘-click): they are dragged together. */
  readonly marked?: MarkedMap;
}

/** Files and folders on a computer are picked up with the mouse and dropped onto a folder. */
function dragProps(item: FinderItem, handlers: ItemHandlers) {
  const target = item.target;
  if (target.type !== "fs" || !handlers.onMoveInto) return {};
  const mark = (event: DragEvent<HTMLElement>, on: boolean) =>
    event.currentTarget.toggleAttribute("data-drop-target", on);
  return {
    draggable: true,
    onDragStart: (event: DragEvent<HTMLElement>) => {
      const together = handlers.marked?.has(item.id) ? [...handlers.marked.values()] : [item];
      const pathOf = (one: FinderItem) => (one.target.type === "fs" ? [one.target.path] : []);
      writeFileDrag(event.dataTransfer, {
        environmentId: target.environmentId,
        paths: together.flatMap(pathOf),
        folders: together.filter((one) => one.isFolder).flatMap(pathOf),
      });
    },
    ...(item.isFolder
      ? {
          onDragOver: (event: DragEvent<HTMLElement>) => {
            if (!event.dataTransfer.types.includes(FILE_DRAG_TYPE)) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
            mark(event, true);
          },
          onDragLeave: (event: DragEvent<HTMLElement>) => mark(event, false),
          onDrop: (event: DragEvent<HTMLElement>) => {
            if (!event.dataTransfer.types.includes(FILE_DRAG_TYPE)) return;
            event.preventDefault();
            event.stopPropagation();
            mark(event, false);
            const moved = readFileDrag(event.dataTransfer, item);
            if (moved) handlers.onMoveInto?.(moved, item);
          },
        }
      : {}),
  };
}

const DROP_TARGET_CLASS = "data-drop-target:bg-primary/15 data-drop-target:ring-1 data-drop-target:ring-primary/60";

/** Marked or not, shown only while something is marked. */
function MarkIcon(props: { readonly item: FinderItem; readonly marked: MarkedMap | undefined }) {
  if (!props.marked || props.marked.size === 0 || props.item.target.type !== "fs") return null;
  return props.marked.has(props.item.id) ? (
    <CircleCheckIcon className="size-4 shrink-0 text-primary" data-testid="files2-mark-on" />
  ) : (
    <CircleIcon className="size-4 shrink-0 text-muted-foreground/50" />
  );
}

const MARKED_CLASS = "bg-primary/10";

export interface GridLayout {
  readonly ids: ReadonlyArray<string>;
  readonly perRow: number;
}

/** "Couldn't open…" / "Empty" / loading — one calm line where the files would be. */
export function FolderState(props: {
  readonly listing: FolderListing;
  readonly empty: string;
  readonly compact?: boolean;
  readonly action?: ReactNode;
}) {
  if (props.listing.isPending) {
    const line = props.listing.pendingLine ?? null;
    if (line) {
      return (
        <div
          className={cn(
            "flex items-center justify-center gap-2 text-muted-foreground",
            props.compact ? "px-3 py-6 text-xs" : "p-10 text-sm",
          )}
          data-testid="files2-folder-preparing"
        >
          <Loader2Icon className="size-4 animate-spin" />
          {line}
        </div>
      );
    }
    return props.compact ? (
      <div className="flex flex-col gap-1.5 p-2">
        {Array.from({ length: 5 }, (_, index) => (
          <Skeleton key={index} className="h-6 w-full rounded-md" />
        ))}
      </div>
    ) : (
      <div className="flex items-center justify-center gap-2 p-10 text-sm text-muted-foreground">
        <Loader2Icon className="size-4 animate-spin" />
        Loading…
      </div>
    );
  }
  const text = props.listing.error ? errorLine(props.listing.error) : props.empty;
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center gap-3 text-center text-sm text-muted-foreground",
        props.compact ? "px-3 py-6 text-xs" : "px-6 py-16",
      )}
      data-testid="files2-folder-state"
    >
      <span>{text}</span>
      {props.listing.error ? null : props.action}
    </div>
  );
}

/** A project whose history is past the cloud's limits, with no computer on. */
export const TOO_BIG_LINE = "This project opens only on a computer for now.";

/** One short line for a person, whatever went wrong underneath. */
export function errorLine(error: unknown): string {
  if (isCloudTooBig(error)) return TOO_BIG_LINE;
  if (isCloudPreparing(error)) return "Still preparing the project. Try again in a few minutes.";
  const message = error instanceof Error ? error.message : "";
  if (message === "offline" || /not connected|isn't connected/i.test(message)) {
    return "Can't reach it right now. Try again in a moment.";
  }
  if (message && message.length <= 120 && !/[{}<>]|Error:|at \w+ \(/.test(message)) {
    return message;
  }
  return "Couldn't open this folder.";
}

function useReportLayout(
  items: ReadonlyArray<FinderItem>,
  perRow: number,
  onLayout: (layout: GridLayout) => void,
) {
  const key = items.map((item) => item.id).join("\n");
  const latest = useRef(onLayout);
  latest.current = onLayout;
  useEffect(() => {
    latest.current({ ids: key ? key.split("\n") : [], perRow });
  }, [key, perRow]);
}

// ── Icons ────────────────────────────────────────────────────────────────────

const TILE_MIN_PX = 96;
const TILE_GAP_PX = 8;
const ICON_ROW_HEIGHT = 112; // 104px fixed tile + 8px gap
const LIST_ROW_HEIGHT = 28; // h-7
const COLUMN_ROW_HEIGHT = 28; // h-7

export function IconsView(props: {
  readonly items: ReadonlyArray<FinderItem>;
  readonly selected: string | null;
  readonly handlers: ItemHandlers;
  readonly onLayout: (layout: GridLayout) => void;
}) {
  const [measure, width] = useElementWidth<HTMLDivElement>();
  const scroller = useRef<HTMLDivElement | null>(null);
  const perRow = Math.max(
    1,
    Math.floor(((width ?? 600) - 24 + TILE_GAP_PX) / (TILE_MIN_PX + TILE_GAP_PX)),
  );
  useReportLayout(props.items, perRow, props.onLayout);

  const rowCount = Math.ceil(props.items.length / perRow);
  const virtual = useVirtualWindow(scroller, {
    count: rowCount,
    rowHeight: ICON_ROW_HEIGHT,
    overscan: 4,
  });

  const selectedIndex = useMemo(
    () =>
      props.selected === null
        ? -1
        : props.items.findIndex((candidate) => candidate.id === props.selected),
    [props.items, props.selected],
  );
  const { scrollToIndex } = virtual;
  useEffect(() => {
    if (selectedIndex >= 0) scrollToIndex(Math.floor(selectedIndex / perRow));
  }, [perRow, scrollToIndex, selectedIndex]);

  const startItem = virtual.start * perRow;
  const endItem = Math.min(props.items.length, virtual.end * perRow);
  const visibleItems = props.items.slice(startItem, endItem);

  return (
    <div ref={scroller} className="h-full min-h-0 overflow-y-auto" data-testid="files2-icons">
      <div
        ref={measure}
        className="grid content-start gap-2 px-3"
        style={{
          gridTemplateColumns: `repeat(${perRow}, minmax(${TILE_MIN_PX}px, 1fr))`,
          paddingTop: virtual.topPadding + 12,
          paddingBottom: virtual.bottomPadding + 12,
        }}
      >
        {visibleItems.map((item) => {
          const marked = props.handlers.marked?.has(item.id) === true;
          const selected = item.id === props.selected && !props.handlers.marked?.size;
          return (
            <button
              key={item.id}
              type="button"
              role="option"
              aria-selected={selected || marked}
              data-item-id={item.id}
              {...dragProps(item, props.handlers)}
              onPointerEnter={() => props.handlers.onPrefetch?.(item)}
              onPointerDown={() => props.handlers.onPrefetch?.(item)}
              onFocus={() => props.handlers.onPrefetch?.(item)}
              onClick={(event) => props.handlers.onPick(item, event)}
              onDoubleClick={() => props.handlers.onOpen(item)}
              onContextMenu={(event) => props.handlers.onMenu(item, event)}
              className={cn(
                "group/tile relative flex h-[104px] min-w-0 cursor-default flex-col items-center gap-1 rounded-lg p-1.5 outline-none",
                marked && MARKED_CLASS,
                DROP_TARGET_CLASS,
              )}
              title={item.where ? `${item.name} — ${item.where}` : item.name}
            >
              <span className="absolute top-1 left-1">
                <MarkIcon item={item} marked={props.handlers.marked} />
              </span>
              <span
                className={cn(
                  "flex size-14 shrink-0 items-center justify-center rounded-lg transition-colors",
                  selected ? "bg-muted" : "group-hover/tile:bg-muted/50",
                )}
              >
                <FinderItemIcon item={item} size="md" />
              </span>
              <span
                className={cn(
                  "line-clamp-2 max-w-full rounded px-1 text-center text-xs leading-snug break-words",
                  selected
                    ? "bg-muted text-foreground group-focus-within/finder:bg-primary group-focus-within/finder:text-primary-foreground group-focus-within/finder:[&_svg]:text-primary-foreground"
                    : "text-foreground",
                  item.hidden && "opacity-60",
                )}
              >
                {item.name}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

// ── List ─────────────────────────────────────────────────────────────────────

export interface ListSort {
  readonly key: SortKey;
  readonly ascending: boolean;
}

function SortHeader(props: {
  readonly label: string;
  readonly sortKey: SortKey;
  readonly sort: ListSort;
  readonly onSort: (sort: ListSort) => void;
  readonly className?: string;
}) {
  const active = props.sort.key === props.sortKey;
  const Arrow = props.sort.ascending ? ArrowUpIcon : ArrowDownIcon;
  return (
    <th className={cn("py-1.5 font-normal", props.className)}>
      <button
        type="button"
        aria-pressed={active}
        onClick={() =>
          props.onSort({
            key: props.sortKey,
            ascending: active ? !props.sort.ascending : props.sortKey === "name",
          })
        }
        className={cn(
          "inline-flex cursor-pointer items-center gap-1 hover:text-foreground",
          active && "text-foreground",
        )}
      >
        {props.label}
        {active ? <Arrow className="size-3" /> : null}
      </button>
    </th>
  );
}

export function ListView(props: {
  readonly items: ReadonlyArray<FinderItem>;
  readonly selected: string | null;
  readonly handlers: ItemHandlers;
  readonly onLayout: (layout: GridLayout) => void;
  readonly sort: ListSort;
  readonly onSort: (sort: ListSort) => void;
  /** Recents, Shared, search: the "Where" column instead of "Kind". */
  readonly showWhere?: boolean;
  /** Keep the order given (Recents: newest first). */
  readonly presorted?: boolean;
}) {
  const items = useMemo(
    () =>
      props.presorted ? props.items : sortItems(props.items, props.sort.key, props.sort.ascending),
    [props.items, props.presorted, props.sort],
  );
  useReportLayout(items, 1, props.onLayout);
  const scroller = useRef<HTMLDivElement | null>(null);
  const virtual = useVirtualWindow(scroller, {
    count: items.length,
    rowHeight: LIST_ROW_HEIGHT,
    overscan: 10,
    headerOffset: 28,
  });

  const selectedIndex = useMemo(
    () =>
      props.selected === null
        ? -1
        : items.findIndex((candidate) => candidate.id === props.selected),
    [items, props.selected],
  );
  const { scrollToIndex } = virtual;
  useEffect(() => {
    if (selectedIndex >= 0) scrollToIndex(selectedIndex);
  }, [scrollToIndex, selectedIndex]);

  const visibleItems = items.slice(virtual.start, virtual.end);

  return (
    <div
      ref={scroller}
      className="@container h-full min-h-0 overflow-y-auto"
      data-testid="files2-list"
    >
      <table className="w-full table-fixed text-sm">
        <thead className="sticky top-0 z-10 bg-background/95 backdrop-blur">
          <tr className="border-b border-border text-left text-xs text-muted-foreground">
            {props.presorted ? (
              <th className="py-1.5 pl-3 font-normal">Name</th>
            ) : (
              <SortHeader
                label="Name"
                sortKey="name"
                sort={props.sort}
                onSort={props.onSort}
                className="pl-3"
              />
            )}
            {props.presorted ? (
              <th className="hidden w-32 py-1.5 font-normal @lg:table-cell">Modified</th>
            ) : (
              <SortHeader
                label="Modified"
                sortKey="modified"
                sort={props.sort}
                onSort={props.onSort}
                className="hidden w-32 @lg:table-cell"
              />
            )}
            {props.presorted ? (
              <th className="hidden w-20 py-1.5 pr-3 text-right font-normal @md:table-cell">
                Size
              </th>
            ) : (
              <SortHeader
                label="Size"
                sortKey="size"
                sort={props.sort}
                onSort={props.onSort}
                className="hidden w-20 pr-3 text-right @md:table-cell"
              />
            )}
            <th className="hidden w-36 py-1.5 pr-4 font-normal @2xl:table-cell">Kind</th>
          </tr>
        </thead>
        <tbody>
          {virtual.topPadding > 0 ? (
            <tr aria-hidden>
              <td colSpan={4} className="border-0 p-0" style={{ height: virtual.topPadding }} />
            </tr>
          ) : null}
          {visibleItems.map((item, offset) => {
            const index = virtual.start + offset;
            const marked = props.handlers.marked?.has(item.id) === true;
            const selected = item.id === props.selected && !props.handlers.marked?.size;
            return (
              <tr
                key={item.id}
                data-item-id={item.id}
                {...dragProps(item, props.handlers)}
                aria-selected={selected || marked}
                onPointerEnter={() => props.handlers.onPrefetch?.(item)}
                onPointerDown={() => props.handlers.onPrefetch?.(item)}
                onClick={(event) => props.handlers.onPick(item, event)}
                onDoubleClick={() => props.handlers.onOpen(item)}
                onContextMenu={(event) => props.handlers.onMenu(item, event)}
                className={cn(
                  "h-7 cursor-default select-none",
                  DROP_TARGET_CLASS,
                  selected
                    ? "bg-muted group-focus-within/finder:bg-primary group-focus-within/finder:text-primary-foreground group-focus-within/finder:[&_svg]:text-primary-foreground"
                    : marked
                      ? MARKED_CLASS
                      : index % 2 === 0
                        ? "bg-muted/25 hover:bg-muted/50"
                        : "hover:bg-muted/50",
                )}
              >
                <td className="overflow-hidden pr-3 pl-3">
                  <span className="flex min-w-0 items-center gap-2">
                    <MarkIcon item={item} marked={props.handlers.marked} />
                    <FinderItemIcon item={item} />
                    <span
                      className={cn("min-w-0 truncate", item.hidden && "opacity-60")}
                      title={item.name}
                    >
                      {item.name}
                    </span>
                    {props.showWhere && item.where ? (
                      <span
                        className={cn(
                          "min-w-0 shrink-[2] truncate text-xs",
                          selected ? "opacity-80" : "text-muted-foreground",
                        )}
                        title={item.where}
                      >
                        {item.where}
                      </span>
                    ) : null}
                  </span>
                </td>
                <td
                  className={cn(
                    "hidden truncate text-xs whitespace-nowrap @lg:table-cell",
                    selected ? "opacity-80" : "text-muted-foreground",
                  )}
                >
                  {item.modifiedAt ? formatModified(item.modifiedAt) : "—"}
                </td>
                <td
                  className={cn(
                    "hidden pr-3 text-right text-xs whitespace-nowrap tabular-nums @md:table-cell",
                    selected ? "opacity-80" : "text-muted-foreground",
                  )}
                >
                  {item.size === null || item.isFolder ? "—" : formatFileSize(item.size)}
                </td>
                <td
                  className={cn(
                    "hidden truncate pr-4 text-xs @2xl:table-cell",
                    selected ? "opacity-80" : "text-muted-foreground",
                  )}
                >
                  {kindLabel(item)}
                </td>
              </tr>
            );
          })}
          {virtual.bottomPadding > 0 ? (
            <tr aria-hidden>
              <td colSpan={4} className="border-0 p-0" style={{ height: virtual.bottomPadding }} />
            </tr>
          ) : null}
        </tbody>
      </table>
    </div>
  );
}

// ── Columns ──────────────────────────────────────────────────────────────────

export interface ColumnLayout {
  readonly ids: ReadonlyArray<string>;
  readonly folders: ReadonlySet<string>;
}

/** One column: one folder, A→Z, its picked item highlighted, virtualized for 2,000+ rows. */
export function FinderColumn(props: {
  readonly listing: FolderListing;
  /** The item of this column that is open (a folder in the next column, or the picked file). */
  readonly picked: string | null;
  /** The keyboard is in this column. */
  readonly focused: boolean;
  readonly width: number;
  readonly onWidth: (next: number) => void;
  readonly onResetWidth: () => void;
  /** Optional CSS custom property target so resizing updates column width at 120fps without React re-renders. */
  readonly resizeCssVar?: ResizeCssVarTarget;
  readonly handlers: ItemHandlers;
  readonly onLayout: (layout: ColumnLayout) => void;
  readonly empty: string;
  readonly testId?: string;
}) {
  const items = useMemo(() => sortItems(props.listing.items, "name", true), [props.listing.items]);
  const key = items.map((item) => `${item.isFolder ? "d" : "f"}${item.id}`).join("\n");
  const latest = useRef(props.onLayout);
  latest.current = props.onLayout;
  useLayoutEffect(() => {
    const rows = key ? key.split("\n") : [];
    latest.current({
      ids: rows.map((row) => row.slice(1)),
      folders: new Set(rows.filter((row) => row.startsWith("d")).map((row) => row.slice(1))),
    });
  }, [key]);

  const scroller = useRef<HTMLDivElement | null>(null);
  const virtual = useVirtualWindow(scroller, {
    count: items.length,
    rowHeight: COLUMN_ROW_HEIGHT,
    overscan: 10,
  });

  const pickedIndex = useMemo(
    () =>
      props.picked === null ? -1 : items.findIndex((candidate) => candidate.id === props.picked),
    [items, props.picked],
  );
  const { scrollToIndex } = virtual;
  useEffect(() => {
    if (pickedIndex >= 0) scrollToIndex(pickedIndex);
  }, [pickedIndex, scrollToIndex]);

  const visibleItems = items.slice(virtual.start, virtual.end);
  const columnStyle = props.resizeCssVar
    ? { width: `var(${props.resizeCssVar.name}, ${props.width}px)` }
    : { width: props.width };

  return (
    <>
      <div
        ref={scroller}
        className="h-full min-h-0 shrink-0 overflow-y-auto py-1"
        style={columnStyle}
        data-testid={props.testId ?? "files2-column"}
      >
        {items.length === 0 ? (
          <FolderState listing={props.listing} empty={props.empty} compact />
        ) : (
          <div style={{ paddingTop: virtual.topPadding, paddingBottom: virtual.bottomPadding }}>
            {visibleItems.map((item) => {
              const marked = props.handlers.marked?.has(item.id) === true;
              const picked = item.id === props.picked;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  aria-selected={picked || marked}
                  data-item-id={item.id}
                  {...dragProps(item, props.handlers)}
                  onPointerEnter={() => props.handlers.onPrefetch?.(item)}
                  onPointerDown={() => props.handlers.onPrefetch?.(item)}
                  onFocus={() => props.handlers.onPrefetch?.(item)}
                  onClick={(event) => props.handlers.onPick(item, event)}
                  onDoubleClick={() => props.handlers.onOpen(item)}
                  onContextMenu={(event) => props.handlers.onMenu(item, event)}
                  title={item.name}
                  className={cn(
                    "mx-1 flex h-7 w-[calc(100%-0.5rem)] cursor-default items-center gap-2 rounded-md px-2 text-left text-sm select-none",
                    DROP_TARGET_CLASS,
                    picked
                      ? props.focused
                        ? "bg-muted group-focus-within/finder:bg-primary group-focus-within/finder:text-primary-foreground group-focus-within/finder:[&_svg]:text-primary-foreground"
                        : "bg-muted"
                      : marked
                        ? MARKED_CLASS
                        : "hover:bg-muted/50",
                  )}
                >
                  <MarkIcon item={item} marked={props.handlers.marked} />
                  <FinderItemIcon item={item} />
                  <span className={cn("min-w-0 flex-1 truncate", item.hidden && "opacity-60")}>
                    {item.name}
                  </span>
                  {item.isFolder ? (
                    <ChevronRightIcon className="size-3.5 shrink-0 opacity-60" />
                  ) : null}
                </button>
              );
            })}
          </div>
        )}
      </div>
      <ResizeHandle
        width={props.width}
        min={150}
        max={480}
        side="left"
        onChange={props.onWidth}
        onReset={props.onResetWidth}
        {...(props.resizeCssVar ? { cssVar: props.resizeCssVar } : { targetRef: scroller })}
        label="Column width"
      />
    </>
  );
}

/** The columns scroll sideways; a new column at the end comes into view. */
export function ColumnsStrip(props: {
  readonly depth: string;
  readonly stripRef?: RefObject<HTMLDivElement | null>;
  readonly columnWidth?: number;
  readonly children: ReactNode;
}) {
  const localRef = useRef<HTMLDivElement | null>(null);
  const ref = props.stripRef ?? localRef;
  // Only when the open folder or the picked file changes (`depth`), not on every render.
  useLayoutEffect(() => {
    const element = ref.current;
    if (element) element.scrollLeft = element.scrollWidth;
  }, [props.depth, ref]);
  return (
    <div
      ref={ref}
      className="flex h-full min-h-0 min-w-0 overflow-x-auto overflow-y-hidden"
      style={
        props.columnWidth !== undefined
          ? ({ ["--files2-col-w" as string]: `${props.columnWidth}px` } as React.CSSProperties)
          : undefined
      }
      data-testid="files2-columns"
    >
      {props.children}
    </div>
  );
}
