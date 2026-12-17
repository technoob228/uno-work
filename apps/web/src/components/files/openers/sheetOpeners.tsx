/**
 * CSV and Excel: a real grid to look at, and Google Docs-style instant
 * click-to-edit with debounced autosave and calm status pill for CSV/TSV and
 * safe Excel files. Parsed workbooks are cached in React Query keyed by
 * [environmentId, path, modifiedAt] so switching modes is 0 ms.
 */
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { CheckIcon, Loader2Icon, PlusIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { cn } from "../../../lib/utils";
import { Button } from "../../ui/button";
import { toastManager } from "../../ui/toast";
import type { FileEditorProps, FileOpener, FileSource, FileViewProps } from "../fileOpeners";
import { FLUSH_DOCUMENT_BUFFERS_EVENT, createFile, filesQueryKeys } from "../filesApi";
import { dirname, numberedCopyName } from "../fileTypes";
import { ViewerLoading, ViewerMessage, viewerErrorText } from "./common";
import { SheetGrid, type SheetGridHandle } from "./SheetGrid";
import {
  EMPTY_SHEET_CELL,
  editKey,
  isEditableSheetFormat,
  makeSheetCell,
  markFullCalcOnLoad,
  parseWorkbook,
  sheetFormatOf,
  SHEET_VIEW_MAX_COLS,
  SHEET_VIEW_MAX_ROWS,
  type SheetCell,
  type SheetEdits,
  type WorkbookData,
  writeWorkbookWithEdits,
} from "./sheetModel";

const SHEET_MAX_BYTES = 30 * 1024 * 1024;
const AUTOSAVE_DEBOUNCE_MS = 800;
const SAVED_PILL_LINGER_MS = 2_400;

type AutoSaveStatus = "idle" | "saving" | "saved" | "error";

/**
 * Shared parsed-workbook React Query cache keyed by [environmentId, path, modifiedAt].
 * Switching between View and Editor reads the cached WorkbookData in 0 ms with
 * no second XLSX.read.
 */
function useWorkbook(source: FileSource) {
  const query = useQuery({
    queryKey: filesQueryKeys.workbook(source.environmentId, source.path, source.modifiedAt),
    queryFn: async () => parseWorkbook(source.name, await source.readBytes()),
    staleTime: Infinity,
    gcTime: 5 * 60_000,
    retry: 1,
    placeholderData: keepPreviousData,
  });
  return {
    data: query.data ?? null,
    error: query.error ?? null,
    pending: query.isPending && query.data === undefined,
  };
}

function SheetTabs({
  names,
  active,
  onSelect,
}: {
  names: ReadonlyArray<string>;
  active: number;
  onSelect: (index: number) => void;
}) {
  if (names.length <= 1) return null;
  return (
    <div className="scrollbar-hide flex shrink-0 gap-1 overflow-x-auto border-t border-border bg-card px-2 py-1">
      {names.map((name, index) => (
        <button
          key={`${name}:${index}`}
          type="button"
          role="tab"
          aria-selected={index === active}
          onClick={() => onSelect(index)}
          className={cn(
            "h-7 shrink-0 rounded-md px-3 text-xs",
            index === active
              ? "bg-accent font-medium text-accent-foreground"
              : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
          )}
        >
          {name}
        </button>
      ))}
    </div>
  );
}

function truncationNote(data: WorkbookData, sheetIndex: number): string | null {
  const sheet = data.sheets[sheetIndex];
  if (!sheet) return null;
  const rowsCut = sheet.totalRows > SHEET_VIEW_MAX_ROWS;
  const colsCut = sheet.totalCols > SHEET_VIEW_MAX_COLS;
  if (!rowsCut && !colsCut) return null;
  return `Showing the first ${Math.min(sheet.totalRows, SHEET_VIEW_MAX_ROWS)} rows and ${Math.min(sheet.totalCols, SHEET_VIEW_MAX_COLS)} columns of ${sheet.totalRows} × ${sheet.totalCols}. Download it to see everything.`;
}

function buildEditedCells(
  sheet: WorkbookData["sheets"][number] | undefined,
  active: number,
  edits: SheetEdits,
  addedRows: ReadonlyMap<number, number>,
  addedCols: ReadonlyMap<number, number>,
): ReadonlyArray<ReadonlyArray<SheetCell>> {
  if (!sheet) return [];
  const extraRows = addedRows.get(active) ?? 0;
  const extraCols = addedCols.get(active) ?? 0;
  if (edits.size === 0 && extraRows === 0 && extraCols === 0) return sheet.cells;
  const width = (sheet.cells[0]?.length ?? 1) + extraCols;
  const base = [...sheet.cells, ...Array.from({ length: extraRows }, () => [] as SheetCell[])];
  return base.map((row, rowIndex) => {
    let next: SheetCell[] | null = null;
    for (let col = 0; col < width; col += 1) {
      const edited = edits.get(editKey(active, rowIndex, col));
      if (edited === undefined && col < row.length) continue;
      next ??= [...row];
      next[col] = edited === undefined ? EMPTY_SHEET_CELL : makeSheetCell(edited, edited);
    }
    return next ?? row;
  });
}

function editedCellsForSheet(
  active: number,
  edits: SheetEdits,
): ReadonlyMap<number, ReadonlySet<number>> {
  const map = new Map<number, Set<number>>();
  for (const key of edits.keys()) {
    const [sheetIndex, row, col] = key.split(":").map(Number);
    if (sheetIndex !== active) continue;
    let cols = map.get(row!);
    if (!cols) {
      cols = new Set();
      map.set(row!, cols);
    }
    cols.add(col!);
  }
  return map;
}

/**
 * Shared debounced autosave engine for Google Docs-style spreadsheet editing.
 * Single-flight queue with revision tracking: edits typed mid-flight trigger a
 * follow-up save and never clear dirty state prematurely.
 */
function useSheetAutoSave(input: {
  readonly source: FileSource;
  readonly data: WorkbookData | null;
  readonly enabled: boolean;
  readonly edits: Map<string, string>;
  readonly addedRows: Map<number, number>;
  readonly addedCols: Map<number, number>;
  readonly revision: number;
  readonly gridRef: React.RefObject<SheetGridHandle | null>;
  readonly onSavedSynced: () => void;
}) {
  const [status, setStatus] = useState<AutoSaveStatus>("idle");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const inFlightRef = useRef(false);
  const flushedRevisionRef = useRef(0);
  const timerRef = useRef<number | null>(null);
  const lingerRef = useRef<number | null>(null);
  const latestRef = useRef(input);
  latestRef.current = input;

  // Once the refreshed WorkbookData arrives after our save, clear the overlaid edit maps cleanly.
  const prevDataRef = useRef<WorkbookData | null>(input.data);
  useEffect(() => {
    if (
      input.data &&
      prevDataRef.current &&
      input.data !== prevDataRef.current &&
      flushedRevisionRef.current > 0 &&
      flushedRevisionRef.current === latestRef.current.revision
    ) {
      latestRef.current.onSavedSynced();
    }
    prevDataRef.current = input.data;
  }, [input.data]);

  const flushNow = useCallback(async () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const current = latestRef.current;
    if (!current.enabled || !current.data) return;
    // Commit any active in-cell text synchronously before reading edits.
    current.gridRef.current?.commitPendingEdit();
    // Wait one microtask if commitPendingEdit queued a React state update.
    await Promise.resolve();
    const fresh = latestRef.current;
    if (!fresh.enabled || !fresh.data) return;
    const hasChanges = fresh.edits.size > 0 || fresh.addedRows.size > 0 || fresh.addedCols.size > 0;
    if (!hasChanges || fresh.revision <= flushedRevisionRef.current) return;
    if (inFlightRef.current) return;

    inFlightRef.current = true;
    const targetRevision = fresh.revision;
    const format = sheetFormatOf(fresh.source.name);
    setStatus("saving");
    setErrorMessage(null);
    try {
      const written = writeWorkbookWithEdits(fresh.data, fresh.edits, {
        rows: fresh.addedRows,
        cols: fresh.addedCols,
      });
      const bytes =
        format === "xlsx" || format === "xlsm" ? await markFullCalcOnLoad(written) : written;
      await fresh.source.save(bytes);
      flushedRevisionRef.current = targetRevision;
      setStatus("saved");
      if (lingerRef.current !== null) window.clearTimeout(lingerRef.current);
      lingerRef.current = window.setTimeout(() => {
        setStatus((s) => (s === "saved" ? "idle" : s));
      }, SAVED_PILL_LINGER_MS);
    } catch (error) {
      setStatus("error");
      setErrorMessage(viewerErrorText(error));
    } finally {
      inFlightRef.current = false;
      // Coalesce edits typed while the save was in flight.
      if (latestRef.current.revision > targetRevision) {
        void flushNow();
      }
    }
  }, []);

  // Debounced autosave after every edit revision.
  useEffect(() => {
    if (!input.enabled || input.revision === 0 || input.revision <= flushedRevisionRef.current) {
      return;
    }
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      void flushNow();
    }, AUTOSAVE_DEBOUNCE_MS);
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [flushNow, input.enabled, input.revision]);

  // Flush on global `uno:flush-document-buffers` event and on ⌘S / Ctrl+S.
  useEffect(() => {
    if (!input.enabled || typeof window === "undefined") return;
    const onFlushEvent = (event: Event) => {
      const detail = (event as CustomEvent<{ path?: string | null }>).detail;
      if (detail?.path && detail.path !== latestRef.current.source.path) return;
      void flushNow();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void flushNow();
      }
    };
    window.addEventListener(FLUSH_DOCUMENT_BUFFERS_EVENT, onFlushEvent);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener(FLUSH_DOCUMENT_BUFFERS_EVENT, onFlushEvent);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [flushNow, input.enabled]);

  // Safety-net flush on unmount so navigating away never drops unsaved cell edits.
  useEffect(() => {
    return () => {
      if (lingerRef.current !== null) window.clearTimeout(lingerRef.current);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      const current = latestRef.current;
      if (
        current.enabled &&
        current.data &&
        current.revision > flushedRevisionRef.current &&
        (current.edits.size > 0 || current.addedRows.size > 0 || current.addedCols.size > 0)
      ) {
        const format = sheetFormatOf(current.source.name);
        try {
          const written = writeWorkbookWithEdits(current.data, current.edits, {
            rows: current.addedRows,
            cols: current.addedCols,
          });
          void (
            format === "xlsx" || format === "xlsm"
              ? markFullCalcOnLoad(written).then((bytes) => current.source.save(bytes))
              : current.source.save(written)
          ).catch(() => undefined);
        } catch {
          // Best-effort flush on unmount.
        }
      }
    };
  }, []);

  return { status, errorMessage, flushNow };
}

function SaveStatusPill({
  status,
  errorMessage,
  onRetry,
}: {
  readonly status: AutoSaveStatus;
  readonly errorMessage: string | null;
  readonly onRetry: () => void;
}) {
  if (status === "idle") return null;
  if (status === "saving") {
    return (
      <span
        data-testid="sheet-save-status"
        className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-muted/70 px-2.5 py-0.5 text-2xs text-muted-foreground"
      >
        <Loader2Icon className="size-3 animate-spin" />
        Сохраняется…
      </span>
    );
  }
  if (status === "saved") {
    return (
      <span
        data-testid="sheet-save-status"
        className="inline-flex shrink-0 items-center gap-1 rounded-full bg-muted/60 px-2.5 py-0.5 text-2xs text-muted-foreground"
      >
        <CheckIcon className="size-3 text-success" />
        Сохранено
      </span>
    );
  }
  return (
    <Button
      size="xs"
      variant="outline"
      title={errorMessage ?? "Не удалось сохранить"}
      onClick={onRetry}
      data-testid="sheet-save-status"
    >
      Повторить сохранение
    </Button>
  );
}

function SheetView({ source }: FileViewProps) {
  const { data, error, pending } = useWorkbook(source);
  const [active, setActive] = useState(0);
  const [edits, setEdits] = useState<Map<string, string>>(() => new Map());
  const [addedRows, setAddedRows] = useState<Map<number, number>>(() => new Map());
  const [addedCols, setAddedCols] = useState<Map<number, number>>(() => new Map());
  const [revision, setRevision] = useState(0);
  const gridRef = useRef<SheetGridHandle | null>(null);

  const format = sheetFormatOf(source.name);
  const truncated =
    data?.sheets.some(
      (entry) => entry.totalRows > SHEET_VIEW_MAX_ROWS || entry.totalCols > SHEET_VIEW_MAX_COLS,
    ) ?? false;
  const risky = (data?.unsupportedParts.length ?? 0) > 0;
  const canInlineEdit =
    data !== null &&
    isEditableSheetFormat(format) &&
    !risky &&
    !(truncated && (format === "csv" || format === "tsv")) &&
    (format === "csv" || format === "tsv" || data.workbook !== null);

  const clearEdits = useCallback(() => {
    setEdits(new Map());
    setAddedRows(new Map());
    setAddedCols(new Map());
  }, []);

  const autoSave = useSheetAutoSave({
    source,
    data,
    enabled: canInlineEdit,
    edits,
    addedRows,
    addedCols,
    revision,
    gridRef,
    onSavedSynced: clearEdits,
  });

  const sheet = data?.sheets[Math.min(active, Math.max(0, (data?.sheets.length ?? 1) - 1))];
  const cells = useMemo(
    () => buildEditedCells(sheet, active, edits, addedRows, addedCols),
    [active, addedCols, addedRows, edits, sheet],
  );
  const editedCells = useMemo(() => editedCellsForSheet(active, edits), [active, edits]);

  const onCommit = useCallback(
    (row: number, col: number, input: string) => {
      setEdits((previous) => new Map(previous).set(editKey(active, row, col), input));
      setRevision((r) => r + 1);
    },
    [active],
  );

  if (pending) return <ViewerLoading />;
  if (error || !data) {
    return (
      <ViewerMessage kind={source.kind} title="Couldn't open this spreadsheet" tone="error">
        {viewerErrorText(error)}
      </ViewerMessage>
    );
  }
  if (!sheet) {
    return <ViewerMessage kind={source.kind} title="This spreadsheet has no sheets" />;
  }
  const note = truncationNote(data, active);
  return (
    <div
      className="flex h-full min-h-0 flex-col"
      data-file-editor={canInlineEdit ? "true" : undefined}
    >
      <div className="min-h-0 flex-1">
        <SheetGrid
          key={active}
          gridRef={gridRef}
          cells={cells}
          editable={canInlineEdit}
          clickToEdit={canInlineEdit}
          {...(canInlineEdit ? { editedCells, onCommit } : {})}
          formulaBarExtra={
            canInlineEdit ? (
              <div className="flex shrink-0 items-center gap-1.5">
                <SaveStatusPill
                  status={autoSave.status}
                  errorMessage={autoSave.errorMessage}
                  onRetry={() => void autoSave.flushNow()}
                />
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    setAddedRows((previous) =>
                      new Map(previous).set(active, (previous.get(active) ?? 0) + 1),
                    );
                    setRevision((r) => r + 1);
                  }}
                >
                  <PlusIcon />
                  Row
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    setAddedCols((previous) =>
                      new Map(previous).set(active, (previous.get(active) ?? 0) + 1),
                    );
                    setRevision((r) => r + 1);
                  }}
                >
                  <PlusIcon />
                  Column
                </Button>
              </div>
            ) : null
          }
          footer={
            note ? (
              <div className="shrink-0 border-t border-border bg-card px-3 py-1.5 text-2xs text-muted-foreground">
                {note}
              </div>
            ) : null
          }
        />
      </div>
      <SheetTabs
        names={data.sheets.map((entry) => entry.name)}
        active={active}
        onSelect={setActive}
      />
    </div>
  );
}

function SheetEditor({ source, onClose, onDirtyChange }: FileEditorProps) {
  const { data, error, pending } = useWorkbook(source);
  const [active, setActive] = useState(0);
  const [edits, setEdits] = useState<Map<string, string>>(() => new Map());
  const [addedRows, setAddedRows] = useState<Map<number, number>>(() => new Map());
  const [addedCols, setAddedCols] = useState<Map<number, number>>(() => new Map());
  const [saving, setSaving] = useState<"replace" | "copy" | null>(null);
  const [editingCell, setEditingCell] = useState(false);
  const gridRef = useRef<SheetGridHandle | null>(null);
  const format = sheetFormatOf(source.name);
  const dirty = edits.size > 0 || addedRows.size > 0 || addedCols.size > 0;
  useEffect(() => onDirtyChange(dirty || editingCell), [dirty, editingCell, onDirtyChange]);

  const sheet = data?.sheets[Math.min(active, Math.max(0, (data?.sheets.length ?? 1) - 1))];
  const cells = useMemo(
    () => buildEditedCells(sheet, active, edits, addedRows, addedCols),
    [active, addedCols, addedRows, edits, sheet],
  );
  const editedCells = useMemo(() => editedCellsForSheet(active, edits), [active, edits]);

  const editsRef = useRef(edits);
  editsRef.current = edits;
  const addedRowsRef = useRef(addedRows);
  addedRowsRef.current = addedRows;
  const addedColsRef = useRef(addedCols);
  addedColsRef.current = addedCols;

  const onCommit = useCallback(
    (row: number, col: number, input: string) => {
      setEdits((previous) => {
        const next = new Map(previous).set(editKey(active, row, col), input);
        editsRef.current = next;
        return next;
      });
    },
    [active],
  );

  const save = useCallback(
    async (mode: "replace" | "copy") => {
      if (!data) return;
      // Commit active in-cell edit synchronously before writing (fixes double-click Save!).
      gridRef.current?.commitPendingEdit();
      const currentEdits = editsRef.current;
      const currentRows = addedRowsRef.current;
      const currentCols = addedColsRef.current;
      if (currentEdits.size === 0 && currentRows.size === 0 && currentCols.size === 0) return;

      setSaving(mode);
      try {
        const written = writeWorkbookWithEdits(data, currentEdits, {
          rows: currentRows,
          cols: currentCols,
        });
        const bytes =
          format === "xlsx" || format === "xlsm" ? await markFullCalcOnLoad(written) : written;
        if (mode === "replace") {
          await source.save(bytes);
          toastManager.add({ type: "success", title: "Saved", description: source.name });
        } else {
          const copy = await createFile(
            source.environmentId,
            dirname(source.path),
            numberedCopyName(source.name),
            bytes,
          );
          toastManager.add({ type: "success", title: "Saved as a copy", description: copy.name });
        }
        onDirtyChange(false);
        onClose(true);
      } catch (saveError) {
        toastManager.add({
          type: "error",
          title: "Couldn't save",
          description: viewerErrorText(saveError),
        });
      } finally {
        setSaving(null);
      }
    },
    [data, format, onClose, onDirtyChange, source],
  );

  // Support ⌘S / Ctrl+S and `uno:flush-document-buffers` in modal editor too.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        if (data) {
          void save(data.unsupportedParts.length > 0 ? "copy" : "replace");
        }
      }
    };
    const onFlush = (event: Event) => {
      const detail = (event as CustomEvent<{ path?: string | null }>).detail;
      if (detail?.path && detail.path !== source.path) return;
      gridRef.current?.commitPendingEdit();
      if (data && data.unsupportedParts.length === 0) {
        void save("replace");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener(FLUSH_DOCUMENT_BUFFERS_EVENT, onFlush);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener(FLUSH_DOCUMENT_BUFFERS_EVENT, onFlush);
    };
  }, [data, save, source.path]);

  if (pending) return <ViewerLoading />;
  if (error || !data) {
    return (
      <ViewerMessage kind={source.kind} title="Couldn't open this spreadsheet" tone="error">
        {viewerErrorText(error)}
      </ViewerMessage>
    );
  }
  if (!isEditableSheetFormat(format)) {
    return (
      <ViewerMessage kind={source.kind} title="This format can't be edited in the browser">
        Download it, edit it in Excel or Numbers, then upload the new version.
      </ViewerMessage>
    );
  }
  if (!sheet) return <ViewerMessage kind={source.kind} title="This spreadsheet has no sheets" />;
  const truncated = data.sheets.some(
    (entry) => entry.totalRows > SHEET_VIEW_MAX_ROWS || entry.totalCols > SHEET_VIEW_MAX_COLS,
  );
  if (truncated && (format === "csv" || format === "tsv")) {
    return (
      <ViewerMessage kind={source.kind} title="This table is too big to edit here">
        Tables up to {SHEET_VIEW_MAX_ROWS} rows and {SHEET_VIEW_MAX_COLS} columns can be edited in
        the browser. Download it to edit it in Excel.
      </ViewerMessage>
    );
  }
  const risky = data.unsupportedParts.length > 0;
  const canSave = dirty || editingCell;

  return (
    <div className="flex h-full min-h-0 flex-col" data-file-editor="true">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-card px-3 py-2">
        <Button
          size="sm"
          variant="outline"
          onClick={() =>
            setAddedRows((previous) =>
              new Map(previous).set(active, (previous.get(active) ?? 0) + 1),
            )
          }
        >
          <PlusIcon />
          Row
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={() =>
            setAddedCols((previous) =>
              new Map(previous).set(active, (previous.get(active) ?? 0) + 1),
            )
          }
        >
          <PlusIcon />
          Column
        </Button>
        <span className="flex items-center gap-2 text-xs text-muted-foreground">
          <span
            className={cn("size-1.5 rounded-full", canSave ? "bg-warning" : "bg-success")}
            aria-hidden
          />
          {dirty
            ? `${edits.size} ${edits.size === 1 ? "cell" : "cells"} changed`
            : editingCell
              ? "Editing cell…"
              : "No changes yet"}
        </span>
        <span className="flex-1" />
        <Button
          size="sm"
          variant="outline"
          onClick={() => onClose(false)}
          disabled={saving !== null}
        >
          Cancel
        </Button>
        {risky ? (
          <>
            <Button
              size="sm"
              variant="outline"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => void save("replace")}
              disabled={saving !== null || !canSave}
            >
              {saving === "replace" ? <Loader2Icon className="animate-spin" /> : null}
              Overwrite original
            </Button>
            <Button
              size="sm"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => void save("copy")}
              disabled={saving !== null || !canSave}
            >
              {saving === "copy" ? <Loader2Icon className="animate-spin" /> : null}
              Save as a copy
            </Button>
          </>
        ) : (
          <Button
            size="sm"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => void save("replace")}
            disabled={saving !== null || !canSave}
          >
            {saving === "replace" ? <Loader2Icon className="animate-spin" /> : null}
            Save
          </Button>
        )}
      </div>
      {format === "xlsx" || format === "xlsm" ? (
        <div
          className={cn(
            "shrink-0 border-b px-3 py-1.5 text-2xs",
            risky
              ? "border-warning/30 bg-warning/10 text-foreground"
              : "border-border bg-card text-muted-foreground",
          )}
        >
          {risky
            ? `This file has ${data.unsupportedParts.join(", ")}, which the browser editor can't keep. Save a copy, or download and edit it in Excel to keep them.`
            : "Values, formulas and sheets are kept when you save. Type = to start a formula."}
        </div>
      ) : null}
      <div className="min-h-0 flex-1">
        <SheetGrid
          key={active}
          gridRef={gridRef}
          cells={cells}
          editable
          clickToEdit
          editedCells={editedCells}
          onCommit={onCommit}
          onEditingChange={setEditingCell}
        />
      </div>
      <SheetTabs
        names={data.sheets.map((entry) => entry.name)}
        active={active}
        onSelect={setActive}
      />
    </div>
  );
}

export const sheetOpeners: ReadonlyArray<FileOpener> = [
  {
    id: "builtin.sheet",
    label: "Spreadsheet",
    match: (file) => (file.kind === "csv" || file.kind === "spreadsheet" ? 10 : 0),
    View: SheetView,
    Editor: SheetEditor,
    editLabel: "Edit cells",
    maxBytes: SHEET_MAX_BYTES,
  },
];
