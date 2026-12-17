/**
 * Virtualized, single-input spreadsheet & CSV/TSV editor for PreviewPane.
 *
 * - Replaces 100,000 simultaneous `<input>` DOM nodes with virtualized rows +
 *   ONE active cell `<input>` overlay (matching `SheetGrid`).
 * - CSV / TSV / BotDoc CSV open directly click-to-edit with 800ms autosave,
 *   crash-proof `draftJournal`, `⌘S` flush, and conflict protection via `DocumentBufferStore`.
 * - Lazy-imports `xlsx` so SheetJS never enters the initial root bundle.
 * - Protects `.xlsx` formula, merge, date, and leading-zero integrity: workbooks
 *   with formulas/merges open read-only with an "Open in Office" button instead of
 *   silently destroying formulas.
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ExternalLinkIcon, Loader2Icon, LockIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import {
  flushDocument,
  openDocumentBuffer,
  receiveExternalDocumentContent,
  registerDocumentSaver,
  registerDocumentSnapshot,
  saveBotDocText,
  saveComputerTextFile,
  updateDocumentDraft,
  useDocumentBufferStore,
} from "../../documentBuffer/documentBufferStore";
import { botDocId, fsDocId } from "../../documentBuffer/draftJournal";
import {
  DocumentConflictBanner,
  DocumentStatusPill,
  DocumentTruncatedBanner,
} from "../../documentBuffer/DocumentStatusPill";
import { readEnvironmentApi } from "../../environmentApi";
import { fileEditorOwnsSave } from "../../lib/editableFocus";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipProvider, TooltipTrigger } from "../ui/tooltip";
import { applySavedBotDoc } from "./BotDocPreview";
import { isBotDocTab, type PreviewFile, useOptionalPreviewPaneActions } from "./PreviewPaneContext";
import {
  delimiterForFileName,
  parseDelimitedRows,
  resolveWriteTarget,
  serializeDelimitedRows,
  spreadsheetColumnLabel,
} from "./previewFileUtils";
import { attachScrollMemory } from "./previewScrollArea";

export const TABLE_ROW_HEIGHT_PX = 28;
const TABLE_OVERSCAN_ROWS = 15;
const TABLE_DEFAULT_VIEWPORT_HEIGHT = 480;
const TABLE_MAX_EDIT_ROWS = 10_000;
const TABLE_MAX_EDIT_COLS = 200;

export interface EditableSheet {
  readonly name: string;
  readonly rows: string[][];
}

export interface XlsxInspectionResult {
  readonly sheets: EditableSheet[];
  readonly hasFormulas: boolean;
  readonly hasMerges: boolean;
  readonly formulaCount: number;
  readonly error: string | null;
}

function normalizeRows(rows: string[][]): string[][] {
  const cols = Math.max(1, ...rows.map((row) => row.length));
  if (rows.length === 0) return [Array.from({ length: cols }, () => "")];
  return rows.map((row) =>
    row.length === cols ? row : [...row, ...Array.from({ length: cols - row.length }, () => "")],
  );
}

/**
 * Coerce a cell string for Excel serialization WITHOUT stripping leading zeros
 * from ZIP codes, SKUs, IDs, or phone numbers (`"00421"` stays `"00421"`).
 */
export function coerceXlsxCellValue(cell: string): string | number | null {
  if (cell === "") return null;
  const trimmed = cell.trim();
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(trimmed)) {
    const numeric = Number(trimmed);
    if (Number.isFinite(numeric) && Math.abs(numeric) <= Number.MAX_SAFE_INTEGER) {
      return numeric;
    }
  }
  return cell;
}

/** Lazy-parse an `.xlsx` workbook and inspect formulas/merges so integrity is never silently lost. */
export async function inspectXlsxWorkbook(base64: string): Promise<XlsxInspectionResult> {
  try {
    const XLSX = await import("xlsx");
    const workbook = XLSX.read(base64, { type: "base64", cellDates: true, cellFormula: true });
    let formulaCount = 0;
    let hasMerges = false;

    const sheets: EditableSheet[] = [];
    for (const name of workbook.SheetNames) {
      const sheet = workbook.Sheets[name];
      if (!sheet) continue;
      if (Array.isArray(sheet["!merges"]) && sheet["!merges"].length > 0) {
        hasMerges = true;
      }
      for (const [addr, cellObj] of Object.entries(sheet)) {
        if (addr.startsWith("!")) continue;
        const cell = cellObj as { f?: string } | undefined;
        if (cell?.f) formulaCount += 1;
      }
      const rawRows = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
        header: 1,
        raw: false,
        defval: "",
        blankrows: true,
      });
      const rows = normalizeRows(
        rawRows.map((row) =>
          row.map((val) => {
            if (val === null || val === undefined) return "";
            if (val instanceof Date) return val.toISOString();
            return String(val);
          }),
        ),
      );
      sheets.push({ name, rows });
    }

    if (sheets.length === 0) {
      return {
        sheets: [{ name: "Sheet1", rows: [[""]] }],
        hasFormulas: false,
        hasMerges: false,
        formulaCount: 0,
        error: null,
      };
    }

    return {
      sheets,
      hasFormulas: formulaCount > 0,
      hasMerges,
      formulaCount,
      error: null,
    };
  } catch (error) {
    return {
      sheets: [],
      hasFormulas: false,
      hasMerges: false,
      formulaCount: 0,
      error: error instanceof Error ? error.message : "Couldn't read the Excel file",
    };
  }
}

interface ActiveCellEdit {
  readonly row: number;
  readonly col: number;
  readonly value: string;
  readonly inBar: boolean;
}

interface VirtualTableRowProps {
  readonly rowIndex: number;
  readonly row: ReadonlyArray<string>;
  readonly colCount: number;
  readonly canDeleteRow: boolean;
  readonly editable: boolean;
  readonly cursorCol: number | null;
  readonly editingCol: number | null;
  readonly editValue: string;
  readonly onSelect: (row: number, col: number, startEdit: boolean) => void;
  readonly onEditChange: (value: string) => void;
  readonly onEditKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => void;
  readonly onEditBlur: () => void;
  readonly onDeleteRow: (rowIndex: number) => void;
}

const VirtualTableRow = memo(function VirtualTableRow({
  rowIndex,
  row,
  colCount,
  canDeleteRow,
  editable,
  cursorCol,
  editingCol,
  editValue,
  onSelect,
  onEditChange,
  onEditKeyDown,
  onEditBlur,
  onDeleteRow,
}: VirtualTableRowProps) {
  return (
    <tr className="group/row" style={{ height: `${TABLE_ROW_HEIGHT_PX}px` }}>
      <th className="sticky left-0 z-10 h-7 min-w-10 border-b border-r border-border bg-muted px-1 text-right font-medium text-muted-foreground tabular-nums">
        <span className="flex items-center justify-end gap-0.5">
          {editable && canDeleteRow ? (
            <button
              type="button"
              tabIndex={-1}
              aria-label={`Delete row ${rowIndex + 1}`}
              onClick={() => onDeleteRow(rowIndex)}
              className="rounded p-0.5 opacity-0 hover:bg-accent hover:text-destructive group-hover/row:opacity-70"
            >
              <Trash2Icon className="size-3" />
            </button>
          ) : null}
          {rowIndex + 1}
        </span>
      </th>
      {Array.from({ length: colCount }, (_, colIndex) => {
        const cellText = row[colIndex] ?? "";
        const isCursor = cursorCol === colIndex;
        const isEditing = editingCol === colIndex;
        return (
          <td
            key={colIndex}
            data-cell={`${rowIndex}:${colIndex}`}
            onMouseDown={(event) => {
              if (isEditing) return;
              event.preventDefault();
              onSelect(rowIndex, colIndex, event.detail >= 2);
            }}
            className={cn(
              "relative h-7 max-w-72 min-w-24 border-b border-r border-border px-2 align-middle text-xs whitespace-nowrap text-foreground",
              isCursor ? "outline-2 -outline-offset-2 outline-primary" : "",
            )}
          >
            {isEditing ? (
              <input
                autoFocus
                value={editValue}
                data-active-cell-input={`${rowIndex}:${colIndex}`}
                spellCheck={false}
                onChange={(event) => onEditChange(event.target.value)}
                onKeyDown={onEditKeyDown}
                onBlur={onEditBlur}
                className="absolute inset-0 h-full w-full min-w-24 border-0 bg-background px-2 text-xs text-foreground outline-2 -outline-offset-2 outline-primary"
              />
            ) : (
              <span className="block overflow-hidden text-ellipsis">{cellText}</span>
            )}
          </td>
        );
      })}
    </tr>
  );
});

/**
 * Virtualized single-input table grid. Renders ONLY the visible rows (~35-50 rows)
 * and at most ONE `<input>` DOM node (for the active cell) regardless of table size.
 */
export function VirtualizedTableGrid({
  scrollKey,
  rows,
  editable,
  onCommitCell,
  onDeleteRow,
  onDeleteColumn,
  onActiveEditSnapshot,
}: {
  readonly scrollKey: string;
  readonly rows: ReadonlyArray<ReadonlyArray<string>>;
  readonly editable: boolean;
  readonly onCommitCell: (row: number, col: number, value: string) => void;
  readonly onDeleteRow: (rowIndex: number) => void;
  readonly onDeleteColumn: (colIndex: number) => void;
  readonly onActiveEditSnapshot?: (
    edit: { row: number; col: number; value: string } | null,
  ) => void;
}) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState({ scrollTop: 0, height: TABLE_DEFAULT_VIEWPORT_HEIGHT });
  const [cursor, setCursor] = useState<{ row: number; col: number }>({ row: 0, col: 0 });
  const [editing, setEditing] = useState<ActiveCellEdit | null>(null);
  const rafRef = useRef<number | null>(null);

  const rowCount = rows.length;
  const colCount = rows[0]?.length ?? 1;

  useEffect(() => {
    onActiveEditSnapshot?.(
      editing ? { row: editing.row, col: editing.col, value: editing.value } : null,
    );
  }, [editing, onActiveEditSnapshot]);

  useEffect(() => {
    setCursor((prev) => ({
      row: Math.min(prev.row, Math.max(0, rowCount - 1)),
      col: Math.min(prev.col, Math.max(0, colCount - 1)),
    }));
  }, [colCount, rowCount]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const detach = attachScrollMemory(el, scrollKey);
    const updateSize = () => {
      const h = el.clientHeight || TABLE_DEFAULT_VIEWPORT_HEIGHT;
      setViewport((prev) =>
        prev.height === h && prev.scrollTop === el.scrollTop
          ? prev
          : { scrollTop: el.scrollTop, height: h },
      );
    };
    updateSize();
    const onScroll = () => {
      if (rafRef.current !== null) return;
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = null;
        const nextTop = el.scrollTop;
        const nextHeight = el.clientHeight || TABLE_DEFAULT_VIEWPORT_HEIGHT;
        setViewport((prev) =>
          prev.scrollTop === nextTop && prev.height === nextHeight
            ? prev
            : { scrollTop: nextTop, height: nextHeight },
        );
      });
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(updateSize);
      resizeObserver.observe(el);
    }
    return () => {
      detach();
      el.removeEventListener("scroll", onScroll);
      resizeObserver?.disconnect();
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [scrollKey]);

  const move = useCallback(
    (row: number, col: number) => {
      const next = {
        row: Math.max(0, Math.min(rowCount - 1, row)),
        col: Math.max(0, Math.min(colCount - 1, col)),
      };
      setCursor(next);
      const el = scrollRef.current;
      if (el) {
        const targetTop = next.row * TABLE_ROW_HEIGHT_PX;
        if (targetTop < el.scrollTop) {
          el.scrollTop = targetTop;
        } else if (targetTop + TABLE_ROW_HEIGHT_PX > el.scrollTop + el.clientHeight - 36) {
          el.scrollTop = Math.max(0, targetTop - el.clientHeight + 72);
        }
      }
    },
    [colCount, rowCount],
  );

  const startEdit = useCallback(
    (row: number, col: number, initial?: string, inBar = false) => {
      if (!editable) return;
      setEditing({ row, col, value: initial ?? rows[row]?.[col] ?? "", inBar });
    },
    [editable, rows],
  );

  const commit = useCallback(() => {
    if (!editing) return;
    const prev = rows[editing.row]?.[editing.col] ?? "";
    if (editing.value !== prev) {
      onCommitCell(editing.row, editing.col, editing.value);
    }
    setEditing(null);
  }, [editing, onCommitCell, rows]);

  const onSelect = useCallback(
    (row: number, col: number, dbl: boolean) => {
      if (editing) commit();
      setCursor({ row, col });
      scrollRef.current?.focus();
      if (dbl && editable) startEdit(row, col);
    },
    [commit, editable, editing, startEdit],
  );

  const onEditChange = useCallback((value: string) => {
    setEditing((prev) => (prev ? { ...prev, value } : prev));
  }, []);

  const onEditKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLInputElement>) => {
      if (!editing) return;
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        commit();
        if (event.key === "Enter") {
          move(editing.row + (event.shiftKey ? -1 : 1), editing.col);
        } else {
          move(editing.row, editing.col + (event.shiftKey ? -1 : 1));
        }
        scrollRef.current?.focus();
      } else if (event.key === "Escape") {
        event.preventDefault();
        setEditing(null);
        scrollRef.current?.focus();
      }
    },
    [commit, editing, move],
  );

  const onGridKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (editing) return;
    const { row, col } = cursor;
    const keyMoves: Record<string, [number, number]> = {
      ArrowUp: [row - 1, col],
      ArrowDown: [row + 1, col],
      ArrowLeft: [row, col - 1],
      ArrowRight: [row, col + 1],
      Tab: [row, col + (event.shiftKey ? -1 : 1)],
    };
    const target = keyMoves[event.key];
    if (target) {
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
      if ((rows[row]?.[col] ?? "") !== "") onCommitCell(row, col, "");
    } else if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      startEdit(row, col, event.key);
    }
  };

  const startRow = Math.max(
    0,
    Math.floor(viewport.scrollTop / TABLE_ROW_HEIGHT_PX) - TABLE_OVERSCAN_ROWS,
  );
  const visibleRowCount =
    Math.ceil(viewport.height / TABLE_ROW_HEIGHT_PX) + TABLE_OVERSCAN_ROWS * 2;
  const endRow = Math.min(rowCount, startRow + visibleRowCount);
  const topSpacerPx = startRow * TABLE_ROW_HEIGHT_PX;
  const bottomSpacerPx = Math.max(0, (rowCount - endRow) * TABLE_ROW_HEIGHT_PX);

  const currentCellValue = rows[cursor.row]?.[cursor.col] ?? "";
  const cellLabel = `${spreadsheetColumnLabel(cursor.col)}${cursor.row + 1}`;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-border bg-card px-2.5 py-1">
        <span className="w-12 shrink-0 rounded border border-border bg-background px-1.5 py-0.5 text-center font-mono text-2xs text-muted-foreground tabular-nums">
          {cellLabel}
        </span>
        <input
          value={editing ? editing.value : currentCellValue}
          readOnly={!editable}
          onFocus={() => {
            if (editable && !editing) startEdit(cursor.row, cursor.col, undefined, true);
          }}
          onChange={(event) => onEditChange(event.target.value)}
          onKeyDown={onEditKeyDown}
          onBlur={commit}
          spellCheck={false}
          aria-label="Cell value"
          data-testid="table-cell-bar-input"
          className="h-6 min-w-0 flex-1 rounded border border-transparent bg-transparent px-1.5 font-mono text-xs text-foreground outline-none focus:border-border focus:bg-background"
        />
      </div>
      <div
        ref={scrollRef}
        tabIndex={0}
        onKeyDown={onGridKeyDown}
        data-testid="virtualized-table-grid"
        data-total-rows={rowCount}
        data-rendered-rows={endRow - startRow}
        className="min-h-0 flex-1 overflow-auto outline-none"
      >
        <table className="min-w-full border-separate border-spacing-0 text-xs">
          <thead>
            <tr>
              <th className="sticky left-0 top-0 z-20 h-7 min-w-10 border-b border-r border-border bg-muted px-2 text-muted-foreground" />
              {Array.from({ length: colCount }, (_, colIndex) => (
                <th
                  key={spreadsheetColumnLabel(colIndex)}
                  className={cn(
                    "group sticky top-0 z-10 h-7 min-w-24 border-b border-r border-border bg-muted px-2 text-left font-medium text-muted-foreground",
                    cursor.col === colIndex ? "bg-primary/10 text-foreground" : "",
                  )}
                >
                  <span className="flex items-center justify-between gap-1">
                    {spreadsheetColumnLabel(colIndex)}
                    {editable && colCount > 1 ? (
                      <button
                        type="button"
                        tabIndex={-1}
                        aria-label={`Delete column ${spreadsheetColumnLabel(colIndex)}`}
                        onClick={() => onDeleteColumn(colIndex)}
                        className="rounded p-0.5 opacity-0 hover:bg-accent hover:text-destructive group-hover:opacity-70"
                      >
                        <Trash2Icon className="size-3" />
                      </button>
                    ) : null}
                  </span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {topSpacerPx > 0 ? (
              <tr aria-hidden>
                <td colSpan={colCount + 1} style={{ height: `${topSpacerPx}px`, padding: 0 }} />
              </tr>
            ) : null}
            {rows.slice(startRow, endRow).map((row, offset) => {
              const rowIndex = startRow + offset;
              return (
                <VirtualTableRow
                  key={rowIndex}
                  rowIndex={rowIndex}
                  row={row}
                  colCount={colCount}
                  canDeleteRow={rowCount > 1}
                  editable={editable}
                  cursorCol={cursor.row === rowIndex ? cursor.col : null}
                  editingCol={
                    editing && !editing.inBar && editing.row === rowIndex ? editing.col : null
                  }
                  editValue={editing?.row === rowIndex ? editing.value : ""}
                  onSelect={onSelect}
                  onEditChange={onEditChange}
                  onEditKeyDown={onEditKeyDown}
                  onEditBlur={commit}
                  onDeleteRow={onDeleteRow}
                />
              );
            })}
            {bottomSpacerPx > 0 ? (
              <tr aria-hidden>
                <td colSpan={colCount + 1} style={{ height: `${bottomSpacerPx}px`, padding: 0 }} />
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/**
 * Instant native click-to-edit CSV / TSV / BotDoc CSV editor backed by `DocumentBufferStore`.
 * Zero Edit/Save/Cancel gate; 800ms autosave + crash-proof draft journal + ⌘S flush.
 */
export function CsvNativeTableEditor({
  file,
  effectiveEnvironmentId,
  initialContent,
  truncated = false,
  sizeBytes,
  canLoadFull,
  loadingFull,
  onLoadFull,
}: {
  readonly file: PreviewFile;
  readonly effectiveEnvironmentId: EnvironmentId | null;
  readonly initialContent: string;
  readonly truncated?: boolean;
  readonly sizeBytes?: number | undefined;
  readonly canLoadFull?: boolean | undefined;
  readonly loadingFull?: boolean | undefined;
  readonly onLoadFull?: (() => void) | undefined;
}) {
  const actions = useOptionalPreviewPaneActions();
  const queryClient = useQueryClient();
  const botDoc = isBotDocTab(file);
  const delimiter = botDoc ? "," : delimiterForFileName(file.name);
  const writeTarget = useMemo(() => (botDoc ? null : resolveWriteTarget(file)), [botDoc, file]);
  const writable =
    !truncated && (botDoc || Boolean(file.path && effectiveEnvironmentId && writeTarget));

  const docId = botDoc
    ? botDocId(file.botDoc.botId, file.botDoc.docId)
    : file.path && effectiveEnvironmentId
      ? fsDocId(effectiveEnvironmentId, file.path)
      : `inline::${file.id}`;

  const buffer = useDocumentBufferStore((state) => state.entries[docId]);

  // Initialize / reconcile buffer.
  const openedRef = useRef<string | null>(null);
  useEffect(() => {
    if (openedRef.current !== docId) {
      openedRef.current = docId;
      openDocumentBuffer({
        docId,
        kind: botDoc ? "botDoc" : "file",
        content: initialContent,
        environmentId: effectiveEnvironmentId,
        path: file.path ?? null,
        botId: botDoc ? file.botDoc.botId : null,
        botDocId: botDoc ? file.botDoc.docId : null,
        version: botDoc ? file.botDoc.version : null,
        truncated,
        readonlyReason: truncated
          ? "File > 5 MB (showing beginning) — view only"
          : !writable
            ? "Read-only"
            : null,
      });
    } else {
      receiveExternalDocumentContent(docId, {
        content: initialContent,
        version: botDoc ? file.botDoc.version : null,
        truncated,
      });
    }
  }, [
    botDoc,
    docId,
    effectiveEnvironmentId,
    file.botDoc?.botId,
    file.botDoc?.docId,
    file.botDoc?.version,
    file.path,
    initialContent,
    truncated,
    writable,
  ]);

  // Register saver for CSV computer files or BotDoc CSV.
  useEffect(() => {
    if (!writable) return;
    return registerDocumentSaver(docId, async ({ content, baseSha256, baseVersion, force }) => {
      if (botDoc && file.botDoc) {
        return saveBotDocText({
          botId: file.botDoc.botId,
          botDocId: file.botDoc.docId,
          content,
          baseVersion,
          force,
          queryClient,
          onSaved: (savedDoc) => {
            actions?.updateFile(file.id, (prev) => applySavedBotDoc(prev, savedDoc));
          },
        });
      }
      if (!effectiveEnvironmentId || !file.path) {
        return { ok: false, kind: "error", message: "Computer unavailable" };
      }
      return saveComputerTextFile({
        environmentId: effectiveEnvironmentId,
        path: file.path,
        writeTarget,
        content,
        baseSha256,
        force,
        queryClient,
      });
    });
  }, [
    actions,
    botDoc,
    docId,
    effectiveEnvironmentId,
    file.botDoc,
    file.id,
    file.path,
    queryClient,
    writable,
    writeTarget,
  ]);

  const currentText = buffer?.draftContent ?? initialContent;
  const rows = useMemo(
    () => normalizeRows(parseDelimitedRows(currentText, delimiter)),
    [currentText, delimiter],
  );
  const tooLargeToEdit =
    rows.length > TABLE_MAX_EDIT_ROWS || (rows[0]?.length ?? 0) > TABLE_MAX_EDIT_COLS;
  const canEditCells = writable && !tooLargeToEdit;

  const activeCellEditRef = useRef<{ row: number; col: number; value: string } | null>(null);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;

  // Capture any in-progress typed cell value synchronously on unmount / chat switch / flush!
  useEffect(() => {
    if (!canEditCells) return;
    return registerDocumentSnapshot(docId, () => {
      const pending = activeCellEditRef.current;
      if (!pending) return null;
      const copy = rowsRef.current.map((r) => [...r]);
      if (copy[pending.row]) {
        copy[pending.row]![pending.col] = pending.value;
      }
      return serializeDelimitedRows(copy, delimiter);
    });
  }, [canEditCells, delimiter, docId]);

  // Flush on unmount.
  useEffect(() => {
    return () => {
      void flushDocument(docId, { reason: "csv-unmount" });
    };
  }, [docId]);

  // ⌘S instant flush.
  useEffect(() => {
    if (!canEditCells) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "s") return;
      if (event.shiftKey || event.altKey || !fileEditorOwnsSave()) return;
      event.preventDefault();
      void flushDocument(docId, { reason: "cmd-s" });
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [canEditCells, docId]);

  const commitRows = useCallback(
    (nextRows: string[][]) => {
      const csv = serializeDelimitedRows(nextRows, delimiter);
      updateDocumentDraft(docId, csv);
    },
    [delimiter, docId],
  );

  const handleCommitCell = useCallback(
    (rowIdx: number, colIdx: number, value: string) => {
      const next = rowsRef.current.map((r, idx) =>
        idx === rowIdx ? r.map((cell, ci) => (ci === colIdx ? value : cell)) : r,
      );
      commitRows(next);
    },
    [commitRows],
  );

  const handleAddRow = useCallback(() => {
    const cols = rowsRef.current[0]?.length ?? 1;
    commitRows([...rowsRef.current.map((r) => [...r]), Array.from({ length: cols }, () => "")]);
  }, [commitRows]);

  const handleAddColumn = useCallback(() => {
    commitRows(rowsRef.current.map((r) => [...r, ""]));
  }, [commitRows]);

  const handleDeleteRow = useCallback(
    (rowIdx: number) => {
      if (rowsRef.current.length <= 1) return;
      commitRows(rowsRef.current.filter((_, idx) => idx !== rowIdx));
    },
    [commitRows],
  );

  const handleDeleteColumn = useCallback(
    (colIdx: number) => {
      if ((rowsRef.current[0]?.length ?? 1) <= 1) return;
      commitRows(rowsRef.current.map((r) => r.filter((_, ci) => ci !== colIdx)));
    },
    [commitRows],
  );

  return (
    <div
      data-file-editor={canEditCells ? "true" : undefined}
      className="flex h-full min-h-0 flex-col"
    >
      {truncated ? (
        <DocumentTruncatedBanner
          sizeBytes={sizeBytes}
          canLoadFull={canLoadFull}
          loadingFull={loadingFull}
          onLoadFull={onLoadFull}
        />
      ) : null}
      <DocumentConflictBanner docId={docId} sourceLabel={botDoc ? "bot" : "disk"} />
      <div className="flex shrink-0 items-center gap-1.5 border-b border-border bg-card px-2.5 py-1.5">
        {canEditCells ? (
          <TooltipProvider delay={300} closeDelay={0}>
            <Button size="xs" variant="outline" onClick={handleAddRow}>
              <PlusIcon className="size-3" />
              Row
            </Button>
            <Button size="xs" variant="outline" onClick={handleAddColumn}>
              <PlusIcon className="size-3" />
              Column
            </Button>
            <Tooltip>
              <TooltipTrigger
                render={
                  <span className="ml-1 hidden text-2xs text-muted-foreground tabular-nums sm:inline">
                    {rows.length}×{rows[0]?.length ?? 0}
                  </span>
                }
              />
              <TooltipPopup side="bottom">Rows × columns</TooltipPopup>
            </Tooltip>
          </TooltipProvider>
        ) : (
          <span className="text-2xs text-muted-foreground tabular-nums">
            {rows.length}×{rows[0]?.length ?? 0}
          </span>
        )}
        <span className="flex-1" />
        <DocumentStatusPill docId={docId} />
      </div>
      <VirtualizedTableGrid
        scrollKey={file.id}
        rows={rows}
        editable={canEditCells}
        onCommitCell={handleCommitCell}
        onDeleteRow={handleDeleteRow}
        onDeleteColumn={handleDeleteColumn}
        onActiveEditSnapshot={(edit) => {
          activeCellEditRef.current = edit;
        }}
      />
    </div>
  );
}

/**
 * Safe `.xlsx` viewer/editor: inspects formulas & merges so workbooks with Excel
 * formulas/styles stay read-only with a one-click "Open in Office" button instead
 * of silently stripping formulas or leading zeros.
 */
export function TableEditableBody({
  file,
  effectiveEnvironmentId,
}: {
  file: PreviewFile;
  /** null — no computer: only a bot's cloud table (saved to the bot service) edits then. */
  effectiveEnvironmentId: EnvironmentId | null;
}) {
  const navigate = useNavigate();
  const path = file.path;
  const isXlsx = file.kind === "xlsx";
  const botDoc = isBotDocTab(file);
  const hasInlineContent = !isXlsx && (Boolean(file.content) || botDoc);

  const {
    data: loaded,
    isPending,
    isError,
    error,
  } = useQuery({
    queryKey: ["previewReadFile", effectiveEnvironmentId, path],
    queryFn: async () => {
      if (!path || !effectiveEnvironmentId) return null;
      const api = readEnvironmentApi(effectiveEnvironmentId);
      if (!api) throw new Error("Computer unavailable");
      return api.filesystem.readFile({ path });
    },
    enabled: Boolean(path && !hasInlineContent && effectiveEnvironmentId),
    staleTime: 30_000,
  });

  const [xlsxState, setXlsxState] = useState<XlsxInspectionResult | null>(null);
  const [activeSheetIndex, setActiveSheetIndex] = useState(0);

  useEffect(() => {
    if (!isXlsx || !loaded || loaded.encoding !== "base64" || loaded.truncated) return;
    let cancelled = false;
    void inspectXlsxWorkbook(loaded.content).then((result) => {
      if (!cancelled) {
        setXlsxState(result);
        setActiveSheetIndex(0);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [isXlsx, loaded]);

  if (!isXlsx) {
    if (!hasInlineContent && isPending && !loaded) {
      return (
        <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
          <Loader2Icon className="mr-2 size-4 animate-spin" />
          Loading table…
        </div>
      );
    }
    if (isError && !loaded && !hasInlineContent) {
      return (
        <div className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground">
          {error instanceof Error ? error.message : "Couldn't read the file"}
        </div>
      );
    }
    const text = hasInlineContent
      ? file.content
      : loaded?.encoding === "utf8"
        ? loaded.content
        : "";
    return (
      <CsvNativeTableEditor
        key={file.id}
        file={file}
        effectiveEnvironmentId={effectiveEnvironmentId}
        initialContent={text}
        truncated={Boolean(loaded?.truncated)}
        sizeBytes={loaded?.size}
      />
    );
  }

  if (isPending && !loaded) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
        <Loader2Icon className="mr-2 size-4 animate-spin" />
        Loading spreadsheet…
      </div>
    );
  }
  if (loaded?.truncated) {
    return (
      <div className="flex h-full flex-col">
        <DocumentTruncatedBanner sizeBytes={loaded.size} />
        <div className="flex flex-1 items-center justify-center p-6 text-sm text-muted-foreground">
          Open in Office to view or edit large Excel workbooks safely.
        </div>
      </div>
    );
  }
  if (!xlsxState) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
        <Loader2Icon className="mr-2 size-4 animate-spin" />
        Reading workbook…
      </div>
    );
  }
  if (xlsxState.error || xlsxState.sheets.length === 0) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground">
        {xlsxState.error ?? "No sheets to display"}
      </div>
    );
  }

  const activeSheet = xlsxState.sheets[Math.min(activeSheetIndex, xlsxState.sheets.length - 1)]!;
  const openInOffice = () => {
    if (!path) return;
    void navigate({ to: "/office", search: { path } });
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div
        data-testid="xlsx-integrity-banner"
        className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-muted/50 px-3 py-1.5 text-xs text-muted-foreground"
      >
        <LockIcon className="size-3.5 shrink-0" aria-hidden />
        <span className="min-w-0 flex-1 text-foreground">
          {xlsxState.hasFormulas
            ? `Read-only preview (${xlsxState.formulaCount} Excel formula${xlsxState.formulaCount === 1 ? "" : "s"} preserved).`
            : "Read-only Excel preview to preserve formatting and leading zeros."}
        </span>
        {path ? (
          <Button size="xs" variant="outline" onClick={openInOffice}>
            <ExternalLinkIcon className="size-3" />
            Open in Office
          </Button>
        ) : null}
      </div>
      {xlsxState.sheets.length > 1 ? (
        <div className="scrollbar-hide flex shrink-0 gap-1 overflow-x-auto border-b border-border bg-card px-2 py-1">
          {xlsxState.sheets.map((sheet, index) => (
            <button
              key={`${sheet.name}:${index}`}
              type="button"
              role="tab"
              aria-selected={index === activeSheetIndex}
              onClick={() => setActiveSheetIndex(index)}
              className={cn(
                "h-7 shrink-0 rounded px-2 text-xs",
                index === activeSheetIndex
                  ? "bg-accent text-accent-foreground"
                  : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
              )}
              title={sheet.name}
            >
              <span className="block max-w-32 truncate">{sheet.name}</span>
            </button>
          ))}
        </div>
      ) : null}
      <VirtualizedTableGrid
        key={`${file.id}:${activeSheetIndex}`}
        scrollKey={`${file.id}:sheet:${activeSheetIndex}`}
        rows={activeSheet.rows}
        editable={false}
        onCommitCell={() => undefined}
        onDeleteRow={() => undefined}
        onDeleteColumn={() => undefined}
      />
    </div>
  );
}
