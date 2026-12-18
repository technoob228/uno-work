/**
 * The table surface for CSV and Excel: column letters and row numbers, a cell
 * cursor, a formula bar, sheet tabs. Virtualized over fixed-height rows (and
 * columns when > 30) so 2,000-row sheets only mount ~35 visible rows, with
 * referentially stable row callbacks so typing in one cell repaints 1 row.
 */
import {
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
  type RefObject,
} from "react";

import { cn } from "../../../lib/utils";
import { spreadsheetColumnLabel } from "../../preview/previewFileUtils";
import { computeVirtualWindow } from "../useProgressiveRows";
import { cellAddress, isNumericCellDisplay, type SheetCell } from "./sheetModel";

export const SHEET_ROW_HEIGHT = 28;
export const SHEET_COL_WIDTH = 120;
export const SHEET_COL_VIRTUALIZE_THRESHOLD = 30;
const ROW_OVERSCAN = 8;
const COL_OVERSCAN = 4;
const DEFAULT_VIEWPORT_HEIGHT = 560;
const DEFAULT_VIEWPORT_WIDTH = 960;

export interface GridCursor {
  readonly row: number;
  readonly col: number;
}

export interface SheetGridHandle {
  /** Commit any active in-cell or formula-bar edit synchronously; returns true if an edit was committed. */
  readonly commitPendingEdit: () => boolean;
}

export interface EditingState {
  readonly row: number;
  readonly col: number;
  readonly value: string;
  /** Typing in the formula bar rather than in the cell itself. */
  readonly inBar: boolean;
}

/**
 * Pure ref-backed edit controller for `SheetGrid`. Because every callback reads
 * `editingRef` instead of closing over `editing` state, row callbacks remain
 * 100% referentially stable across keystrokes — `React.memo(GridRow)` repaints
 * only the 1 edited row instead of all rows.
 */
export function createSheetEditController(deps: {
  readonly editingRef: RefObject<EditingState | null>;
  readonly cellsRef: RefObject<ReadonlyArray<ReadonlyArray<SheetCell>>>;
  readonly editableRef: RefObject<boolean>;
  readonly clickToEditRef: RefObject<boolean>;
  readonly onCommitRef: RefObject<((row: number, col: number, input: string) => void) | undefined>;
  readonly setEditing: React.Dispatch<React.SetStateAction<EditingState | null>>;
  readonly setCursor: React.Dispatch<React.SetStateAction<GridCursor>>;
  readonly move: (row: number, col: number) => void;
  readonly focusContainer: () => void;
}) {
  const startEdit = (row: number, col: number, initial?: string, inBar = false) => {
    if (!deps.editableRef.current) return;
    const nextState: EditingState = {
      row,
      col,
      value: initial ?? deps.cellsRef.current[row]?.[col]?.input ?? "",
      inBar,
    };
    deps.editingRef.current = nextState;
    deps.setEditing(nextState);
  };

  const commit = (): boolean => {
    const active = deps.editingRef.current;
    if (!active) return false;
    deps.editingRef.current = null;
    deps.setEditing(null);
    const original = deps.cellsRef.current[active.row]?.[active.col]?.input ?? "";
    if (active.value !== original) {
      deps.onCommitRef.current?.(active.row, active.col, active.value);
      return true;
    }
    return false;
  };

  const onEditBlur = () => {
    commit();
  };

  const onSelect = (row: number, col: number, dbl: boolean) => {
    if (deps.editingRef.current) commit();
    deps.setCursor({ row, col });
    if (deps.editableRef.current && (dbl || deps.clickToEditRef.current)) {
      startEdit(row, col);
    } else {
      deps.focusContainer();
    }
  };

  const onEditKey = (
    event: Pick<React.KeyboardEvent<HTMLInputElement>, "key" | "shiftKey" | "preventDefault">,
  ) => {
    const active = deps.editingRef.current;
    if (!active) return;
    if (event.key === "Enter" || event.key === "Tab") {
      event.preventDefault();
      commit();
      if (event.key === "Enter") deps.move(active.row + (event.shiftKey ? -1 : 1), active.col);
      else deps.move(active.row, active.col + (event.shiftKey ? -1 : 1));
      deps.focusContainer();
    } else if (event.key === "Escape") {
      event.preventDefault();
      deps.editingRef.current = null;
      deps.setEditing(null);
      deps.focusContainer();
    }
  };

  const setEditValue = (value: string) => {
    deps.setEditing((previous) => {
      if (!previous) return previous;
      const next = { ...previous, value };
      deps.editingRef.current = next;
      return next;
    });
  };

  return { startEdit, commit, onEditBlur, onSelect, onEditKey, setEditValue };
}

interface RowProps {
  readonly rowIndex: number;
  readonly cells: ReadonlyArray<SheetCell>;
  readonly colStart: number;
  readonly colEnd: number;
  readonly leftColPad: number;
  readonly rightColPad: number;
  readonly edited: ReadonlySet<number> | undefined;
  readonly cursorCol: number | null;
  readonly editingCol: number | null;
  readonly editValue: string;
  readonly onSelect: (row: number, col: number, startEdit: boolean) => void;
  readonly onEditValue: (value: string) => void;
  readonly onEditKey: (event: React.KeyboardEvent<HTMLInputElement>) => void;
  readonly onEditBlur: () => void;
  readonly onRowRender?: ((rowIndex: number) => void) | undefined;
}

export const GridRow = memo(function GridRow({
  rowIndex,
  cells,
  colStart,
  colEnd,
  leftColPad,
  rightColPad,
  edited,
  cursorCol,
  editingCol,
  editValue,
  onSelect,
  onEditValue,
  onEditKey,
  onEditBlur,
  onRowRender,
}: RowProps) {
  onRowRender?.(rowIndex);
  const visibleCols: React.ReactNode[] = [];
  for (let colIndex = colStart; colIndex < colEnd; colIndex += 1) {
    const cell = cells[colIndex];
    if (!cell) continue;
    const isCursor = cursorCol === colIndex;
    const isEditing = editingCol === colIndex;
    const numeric = cell.numeric ?? isNumericCellDisplay(cell.display);
    visibleCols.push(
      <td
        key={colIndex}
        data-cell={`${rowIndex}:${colIndex}`}
        onMouseDown={(event) => {
          if (isEditing) return;
          event.preventDefault();
          onSelect(rowIndex, colIndex, event.detail >= 2);
        }}
        className={cn(
          "relative h-7 max-w-80 min-w-24 border-r border-b border-border px-2 align-middle text-[0.8125rem] whitespace-nowrap",
          numeric ? "text-right tabular-nums" : "text-left",
          edited?.has(colIndex) ? "bg-warning/10" : "",
          isCursor ? "outline-2 -outline-offset-2 outline-primary" : "",
        )}
      >
        {isEditing ? (
          <input
            autoFocus
            value={editValue}
            onChange={(event) => onEditValue(event.target.value)}
            onKeyDown={onEditKey}
            onBlur={onEditBlur}
            spellCheck={false}
            className="absolute inset-0 w-full min-w-24 border-0 bg-background px-2 text-[0.8125rem] outline-2 -outline-offset-2 outline-primary"
          />
        ) : (
          <span className="block overflow-hidden text-ellipsis">{cell.display}</span>
        )}
      </td>,
    );
  }
  return (
    <tr data-row-index={rowIndex} style={{ height: SHEET_ROW_HEIGHT }}>
      <th className="sticky left-0 z-10 h-7 min-w-11 border-r border-b border-border bg-muted px-2 text-right text-2xs font-normal text-muted-foreground tabular-nums">
        {rowIndex + 1}
      </th>
      {leftColPad > 0 ? (
        <td
          aria-hidden
          className="border-0 p-0"
          style={{ width: leftColPad, minWidth: leftColPad }}
        />
      ) : null}
      {visibleCols}
      {rightColPad > 0 ? (
        <td
          aria-hidden
          className="border-0 p-0"
          style={{ width: rightColPad, minWidth: rightColPad }}
        />
      ) : null}
    </tr>
  );
});

export function SheetGrid({
  cells,
  editable,
  clickToEdit = false,
  editedCells,
  onCommit,
  onEditingChange,
  onRowRender,
  gridRef,
  formulaBarExtra,
  footer,
}: {
  readonly cells: ReadonlyArray<ReadonlyArray<SheetCell>>;
  readonly editable: boolean;
  /** Instant Google Docs-style editing: a single click on a cell opens it for typing. */
  readonly clickToEdit?: boolean;
  /** Row → edited column indexes (highlighted). */
  readonly editedCells?: ReadonlyMap<number, ReadonlySet<number>>;
  readonly onCommit?: (row: number, col: number, input: string) => void;
  /** Fires when the user starts or finishes typing in a cell (even before blur). */
  readonly onEditingChange?: (editing: boolean) => void;
  /** Optional diagnostic hook invoked when a GridRow renders (used by perf tests). */
  readonly onRowRender?: (rowIndex: number) => void;
  readonly gridRef?: Ref<SheetGridHandle>;
  /** Extra calm controls/status pill rendered at the right end of the formula bar. */
  readonly formulaBarExtra?: React.ReactNode;
  readonly footer?: React.ReactNode;
}) {
  const [cursor, setCursor] = useState<GridCursor>({ row: 0, col: 0 });
  const [editing, setEditing] = useState<EditingState | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const rowCount = cells.length;
  const colCount = cells[0]?.length ?? 0;
  const current = cells[cursor.row]?.[cursor.col];

  // Keep volatile inputs in refs so row callbacks stay 100% referentially stable
  // across keystrokes (typing repaints 1 GridRow instead of all visible rows).
  const editingRef = useRef<EditingState | null>(editing);
  editingRef.current = editing;
  const cellsRef = useRef(cells);
  cellsRef.current = cells;
  const onCommitRef = useRef(onCommit);
  onCommitRef.current = onCommit;
  const editableRef = useRef(editable);
  editableRef.current = editable;
  const clickToEditRef = useRef(clickToEdit);
  clickToEditRef.current = clickToEdit;

  useEffect(() => {
    onEditingChange?.(editing !== null);
  }, [editing, onEditingChange]);

  // ── Viewport virtualization (rows always; columns when > 30) ──
  const [viewport, setViewport] = useState({
    scrollTop: 0,
    scrollLeft: 0,
    height: 0,
    width: 0,
  });
  const virtualizeCols = colCount > SHEET_COL_VIRTUALIZE_THRESHOLD;

  const rowWindow = computeVirtualWindow({
    count: rowCount,
    rowHeight: SHEET_ROW_HEIGHT,
    scrollTop: viewport.scrollTop,
    viewportHeight: viewport.height,
    overscan: ROW_OVERSCAN,
    defaultViewportHeight: DEFAULT_VIEWPORT_HEIGHT,
  });
  const colWindow = virtualizeCols
    ? computeVirtualWindow({
        count: colCount,
        rowHeight: SHEET_COL_WIDTH,
        scrollTop: viewport.scrollLeft,
        viewportHeight: viewport.width,
        overscan: COL_OVERSCAN,
        defaultViewportHeight: DEFAULT_VIEWPORT_WIDTH,
      })
    : {
        start: 0,
        end: colCount,
        totalHeight: colCount * SHEET_COL_WIDTH,
        topPadding: 0,
        bottomPadding: 0,
      };

  const windowRangeRef = useRef({
    rowStart: rowWindow.start,
    rowEnd: rowWindow.end,
    colStart: colWindow.start,
    colEnd: colWindow.end,
  });
  windowRangeRef.current = {
    rowStart: rowWindow.start,
    rowEnd: rowWindow.end,
    colStart: colWindow.start,
    colEnd: colWindow.end,
  };
  const countsRef = useRef({ rowCount, colCount, virtualizeCols });
  countsRef.current = { rowCount, colCount, virtualizeCols };

  useLayoutEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const sync = () => {
      const nextScrollTop = element.scrollTop;
      const nextScrollLeft = element.scrollLeft;
      const nextHeight = element.clientHeight;
      const nextWidth = element.clientWidth;
      const { rowCount: rc, colCount: cc, virtualizeCols: vc } = countsRef.current;
      const nextRows = computeVirtualWindow({
        count: rc,
        rowHeight: SHEET_ROW_HEIGHT,
        scrollTop: nextScrollTop,
        viewportHeight: nextHeight,
        overscan: ROW_OVERSCAN,
        defaultViewportHeight: DEFAULT_VIEWPORT_HEIGHT,
      });
      const nextCols = vc
        ? computeVirtualWindow({
            count: cc,
            rowHeight: SHEET_COL_WIDTH,
            scrollTop: nextScrollLeft,
            viewportHeight: nextWidth,
            overscan: COL_OVERSCAN,
            defaultViewportHeight: DEFAULT_VIEWPORT_WIDTH,
          })
        : { start: 0, end: cc };
      setViewport((previous) => {
        const cur = windowRangeRef.current;
        if (
          previous.height === nextHeight &&
          previous.width === nextWidth &&
          cur.rowStart === nextRows.start &&
          cur.rowEnd === nextRows.end &&
          cur.colStart === nextCols.start &&
          cur.colEnd === nextCols.end
        ) {
          return previous;
        }
        return {
          scrollTop: nextScrollTop,
          scrollLeft: nextScrollLeft,
          height: nextHeight,
          width: nextWidth,
        };
      });
    };

    sync();

    let rafId = 0;
    const onScroll = () => {
      if (rafId !== 0) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        sync();
      });
    };
    element.addEventListener("scroll", onScroll, { passive: true });
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => sync());
      observer.observe(element);
    }
    return () => {
      element.removeEventListener("scroll", onScroll);
      if (rafId !== 0) window.cancelAnimationFrame(rafId);
      observer?.disconnect();
    };
  }, []);

  const move = useCallback(
    (row: number, col: number) => {
      const next = {
        row: Math.max(0, Math.min(rowCount - 1, row)),
        col: Math.max(0, Math.min(colCount - 1, col)),
      };
      setCursor(next);
      const container = containerRef.current;
      if (!container) return;
      const existing = container.querySelector<HTMLElement>(
        `[data-cell="${next.row}:${next.col}"]`,
      );
      if (existing) {
        existing.scrollIntoView({ block: "nearest", inline: "nearest" });
        return;
      }
      // Target row/col is currently virtualized off-screen: scroll directly to its position.
      const rowTop = next.row * SHEET_ROW_HEIGHT;
      const visibleHeight = Math.max(SHEET_ROW_HEIGHT, container.clientHeight - SHEET_ROW_HEIGHT);
      if (rowTop < container.scrollTop) {
        container.scrollTop = rowTop;
      } else if (rowTop + SHEET_ROW_HEIGHT > container.scrollTop + visibleHeight) {
        container.scrollTop = Math.max(0, rowTop + SHEET_ROW_HEIGHT - visibleHeight);
      }
      if (countsRef.current.virtualizeCols) {
        const colLeft = next.col * SHEET_COL_WIDTH;
        const visibleWidth = Math.max(SHEET_COL_WIDTH, container.clientWidth - 44);
        if (colLeft < container.scrollLeft) {
          container.scrollLeft = colLeft;
        } else if (colLeft + SHEET_COL_WIDTH > container.scrollLeft + visibleWidth) {
          container.scrollLeft = Math.max(0, colLeft + SHEET_COL_WIDTH - visibleWidth);
        }
      }
    },
    [colCount, rowCount],
  );

  const editController = useMemo(
    () =>
      createSheetEditController({
        editingRef,
        cellsRef,
        editableRef,
        clickToEditRef,
        onCommitRef,
        setEditing,
        setCursor,
        move,
        focusContainer: () => containerRef.current?.focus(),
      }),
    [move],
  );
  const { startEdit, commit, onEditBlur, onSelect, onEditKey, setEditValue } = editController;

  useImperativeHandle(
    gridRef,
    () => ({
      commitPendingEdit: commit,
    }),
    [commit],
  );

  const onGridKey = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (editingRef.current) return;
    const { row, col } = cursor;
    const keyMoves: Record<string, [number, number]> = {
      ArrowUp: [row - 1, col],
      ArrowDown: [row + 1, col],
      ArrowLeft: [row, col - 1],
      ArrowRight: [row, col + 1],
      Tab: [row, col + (event.shiftKey ? -1 : 1)],
      Enter: [row + (event.shiftKey ? -1 : 1), col],
    };
    const target = keyMoves[event.key];
    if (target && !(event.key === "Enter" && editable)) {
      event.preventDefault();
      move(target[0], target[1]);
      return;
    }
    if (!editable) return;
    if (event.key === "Enter" || event.key === "F2") {
      event.preventDefault();
      startEdit(row, col);
    } else if (event.key === "Backspace" || event.key === "Delete") {
      event.preventDefault();
      if ((cells[row]?.[col]?.input ?? "") !== "") onCommit?.(row, col, "");
    } else if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      startEdit(row, col, event.key);
    }
  };

  useEffect(() => {
    setCursor((previous) => ({
      row: Math.min(previous.row, Math.max(0, rowCount - 1)),
      col: Math.min(previous.col, Math.max(0, colCount - 1)),
    }));
  }, [colCount, rowCount]);

  const visibleHeaders: React.ReactNode[] = [];
  for (let colIndex = colWindow.start; colIndex < colWindow.end; colIndex += 1) {
    visibleHeaders.push(
      <th
        key={colIndex}
        className={cn(
          "sticky top-0 z-20 h-7 min-w-24 border-r border-b border-border bg-muted px-2 text-center text-2xs font-normal text-muted-foreground",
          cursor.col === colIndex ? "bg-primary/10 text-foreground" : "",
        )}
        style={virtualizeCols ? { width: SHEET_COL_WIDTH } : undefined}
      >
        {spreadsheetColumnLabel(colIndex)}
      </th>,
    );
  }

  const visibleRows: React.ReactNode[] = [];
  for (let rowIndex = rowWindow.start; rowIndex < rowWindow.end; rowIndex += 1) {
    const row = cells[rowIndex];
    if (!row) continue;
    visibleRows.push(
      <GridRow
        key={rowIndex}
        rowIndex={rowIndex}
        cells={row}
        colStart={colWindow.start}
        colEnd={colWindow.end}
        leftColPad={colWindow.topPadding}
        rightColPad={colWindow.bottomPadding}
        edited={editedCells?.get(rowIndex)}
        cursorCol={cursor.row === rowIndex ? cursor.col : null}
        editingCol={editing && !editing.inBar && editing.row === rowIndex ? editing.col : null}
        editValue={editing?.row === rowIndex ? editing.value : ""}
        onSelect={onSelect}
        onEditValue={setEditValue}
        onEditKey={onEditKey}
        onEditBlur={onEditBlur}
        onRowRender={onRowRender}
      />,
    );
  }

  const totalColSpan =
    1 +
    (colWindow.topPadding > 0 ? 1 : 0) +
    (colWindow.end - colWindow.start) +
    (colWindow.bottomPadding > 0 ? 1 : 0);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-border bg-card px-3 py-1.5">
        <span className="w-14 shrink-0 rounded border border-border bg-background px-2 py-0.5 text-center font-mono text-xs text-muted-foreground">
          {cellAddress(cursor.row, cursor.col)}
        </span>
        <span className="text-xs text-muted-foreground italic">fx</span>
        <input
          value={editing ? editing.value : (current?.input ?? "")}
          readOnly={!editable}
          onFocus={() => {
            if (editable && !editingRef.current) startEdit(cursor.row, cursor.col, undefined, true);
          }}
          onChange={(event) => setEditValue(event.target.value)}
          onKeyDown={onEditKey}
          onBlur={onEditBlur}
          spellCheck={false}
          aria-label="Cell contents"
          className="h-7 min-w-0 flex-1 rounded border border-transparent bg-transparent px-2 font-mono text-xs text-foreground outline-none focus:border-border focus:bg-background"
        />
        {formulaBarExtra}
      </div>
      <div
        ref={containerRef}
        tabIndex={0}
        onKeyDown={onGridKey}
        data-testid="sheet-grid-scroller"
        className="min-h-0 flex-1 overflow-auto outline-none"
      >
        <table className="border-separate border-spacing-0 bg-background">
          <thead>
            <tr>
              <th className="sticky top-0 left-0 z-30 h-7 min-w-11 border-r border-b border-border bg-muted" />
              {colWindow.topPadding > 0 ? (
                <th
                  aria-hidden
                  className="border-0 p-0"
                  style={{ width: colWindow.topPadding, minWidth: colWindow.topPadding }}
                />
              ) : null}
              {visibleHeaders}
              {colWindow.bottomPadding > 0 ? (
                <th
                  aria-hidden
                  className="border-0 p-0"
                  style={{ width: colWindow.bottomPadding, minWidth: colWindow.bottomPadding }}
                />
              ) : null}
            </tr>
          </thead>
          <tbody>
            {rowWindow.topPadding > 0 ? (
              <tr aria-hidden data-spacer="top">
                <td
                  colSpan={totalColSpan}
                  className="border-0 p-0"
                  style={{ height: rowWindow.topPadding }}
                />
              </tr>
            ) : null}
            {visibleRows}
            {rowWindow.bottomPadding > 0 ? (
              <tr aria-hidden data-spacer="bottom">
                <td
                  colSpan={totalColSpan}
                  className="border-0 p-0"
                  style={{ height: rowWindow.bottomPadding }}
                />
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
      {footer}
    </div>
  );
}
