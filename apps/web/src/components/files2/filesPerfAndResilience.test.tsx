import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { EnvironmentId, type FilesEntry } from "@t3tools/contracts";
import { Debouncer } from "@tanstack/react-pacer";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as XLSX from "xlsx";

import { registerFileOpener } from "../files/fileOpeners";
import {
  FILE_PATH_CHANGED_EVENT,
  FLUSH_DOCUMENT_BUFFERS_EVENT,
  buildPrimaryRawFileUrl,
  buildRawFileUrlForTarget,
  dispatchFilePathChanged,
  dispatchFlushDocumentBuffers,
  filesQueryKeys,
  invalidateFileMutation,
  readFileBytes,
  readFileBytesRange,
  resetPutRawSupportCache,
  saveFile,
  tryPutFileRawWithMetadata,
} from "../files/filesApi";
import { breadcrumbs } from "../files/fileTypes";
import { FileViewer } from "../files/FileViewer";
import {
  GridRow,
  SheetGrid,
  createSheetEditController,
  type EditingState,
} from "../files/openers/SheetGrid";
import {
  editKey,
  listZipEntryNamesFast,
  makeSheetCell,
  parseWorkbook,
  writeWorkbookWithEdits,
  type SheetCell,
} from "../files/openers/sheetModel";
import { computeVirtualWindow } from "../files/useProgressiveRows";
import { FinderColumn, IconsView, ListView } from "./FinderBrowsers";
import { ItemPreview, createRevocableBlobUrl, shouldIgnoreQuickLookSpace } from "./FinderPreview";
import { FILES2_SEARCH_DEBOUNCE_MS } from "./Uno2FilesView";
import { breadcrumbsFor, resolveReturnToPanelTarget } from "./finderModel";
import type { FinderItem, FolderListing } from "./useFinderData";

const hoisted = vi.hoisted(() => ({
  primaryEnvId: "env-primary" as EnvironmentId,
  mockReadFile: vi.fn(),
  mockWriteFile: vi.fn(),
  mockRename: vi.fn(),
  mockDelete: vi.fn(),
  mockStat: vi.fn(),
  mockRecentRecord: vi.fn(() => Promise.resolve()),
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
  useSearch: () => ({}),
  useRouter: () => ({ history: { push: vi.fn() } }),
}));

vi.mock("../../environments/primary", () => ({
  getPrimaryKnownEnvironment: () => ({ environmentId: hoisted.primaryEnvId }),
  usePrimaryEnvironmentId: () => hoisted.primaryEnvId,
}));

vi.mock("../../environments/primary/target", () => ({
  resolvePrimaryEnvironmentHttpUrl: (pathname: string, searchParams?: Record<string, string>) => {
    const url = new URL("http://127.0.0.1:13773");
    url.pathname = pathname;
    if (searchParams) url.search = new URLSearchParams(searchParams).toString();
    return url.toString();
  },
}));

vi.mock("../../environmentApi", () => ({
  ensureEnvironmentApi: () => ({
    files: {
      rename: hoisted.mockRename,
      delete: hoisted.mockDelete,
      stat: hoisted.mockStat,
      recentRecord: hoisted.mockRecentRecord,
    },
    projects: {
      writeFile: hoisted.mockWriteFile,
    },
    filesystem: {
      readFile: hoisted.mockReadFile,
    },
  }),
  readEnvironmentApi: () => ({
    files: {
      rename: hoisted.mockRename,
      delete: hoisted.mockDelete,
      stat: hoisted.mockStat,
      recentRecord: hoisted.mockRecentRecord,
    },
    projects: {
      writeFile: hoisted.mockWriteFile,
    },
    filesystem: {
      readFile: hoisted.mockReadFile,
    },
  }),
}));

vi.mock("../files/PinPathButton", () => ({
  PinPathButton: () => null,
}));

function makeEntry(path: string, patch: Partial<FilesEntry> = {}): FilesEntry {
  const name = path.split("/").pop() ?? path;
  return {
    name,
    path,
    kind: "file",
    size: 120,
    modifiedAt: "2026-12-16T10:00:00.000Z",
    hidden: false,
    isSymlink: false,
    ...patch,
  } as FilesEntry;
}

function makeFinderItems(count: number): FinderItem[] {
  return Array.from({ length: count }, (_, index) => {
    const path = `/home/uno/file-${String(index).padStart(4, "0")}.md`;
    const entry = makeEntry(path, { size: 100 + index });
    return {
      id: path,
      name: entry.name,
      isFolder: false,
      kind: "markdown",
      size: entry.size,
      modifiedAt: entry.modifiedAt,
      target: {
        type: "fs",
        environmentId: hoisted.primaryEnvId,
        path,
        entry,
      },
    };
  });
}

function renderWithQuery(client: QueryClient, node: ReactNode): string {
  return renderToStaticMarkup(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

describe("virtualization for 2,000+ rows (SheetGrid & Files 2.0 browsers)", () => {
  it("computes bounded visible row windows for 2,000 rows", () => {
    const top = computeVirtualWindow({
      count: 2000,
      rowHeight: 28,
      scrollTop: 0,
      viewportHeight: 560,
      overscan: 8,
    });
    expect(top.start).toBe(0);
    expect(top.end).toBe(28);
    expect(top.topPadding).toBe(0);
    expect(top.bottomPadding).toBe((2000 - 28) * 28);

    const mid = computeVirtualWindow({
      count: 2000,
      rowHeight: 28,
      scrollTop: 28_000,
      viewportHeight: 560,
      overscan: 8,
    });
    expect(mid.start).toBe(992);
    expect(mid.end).toBe(1028);
    expect(mid.end - mid.start).toBe(36);
  });

  it("SheetGrid mounts only the visible window for 2,000 rows × 40 columns", () => {
    const rows: SheetCell[][] = Array.from({ length: 2000 }, (_, r) =>
      Array.from({ length: 40 }, (_, c) =>
        makeSheetCell(c === 0 ? `Row ${r}` : String(r * 10 + c), String(r * 10 + c)),
      ),
    );
    const renderedRows: number[] = [];
    const html = renderToStaticMarkup(
      <SheetGrid cells={rows} editable onRowRender={(rowIndex) => renderedRows.push(rowIndex)} />,
    );
    // Only ~28 rows mounted out of 2,000 (not 2,000 rows!).
    expect(renderedRows.length).toBeGreaterThan(15);
    expect(renderedRows.length).toBeLessThan(60);
    expect(html).toContain('data-spacer="bottom"');
    // Column virtualization (>30 cols): column AN (index 39) is NOT mounted at scrollLeft=0.
    expect(html).toContain(">A<");
    expect(html).not.toContain(">AN<");
  });

  it("SheetGrid GridRow React.memo repaints ONLY 1 row across 2,000 rows while typing", () => {
    // 1. GridRow is wrapped in React.memo.
    expect((GridRow as unknown as { $$typeof?: symbol }).$$typeof).toBe(Symbol.for("react.memo"));

    const rows: SheetCell[][] = Array.from({ length: 2000 }, (_, r) => [
      makeSheetCell(`Row ${r}`, `Row ${r}`),
      makeSheetCell(String(r), String(r)),
    ]);
    let editingState: EditingState | null = null;
    const editingRef = { current: editingState as EditingState | null };
    const cellsRef = { current: rows as ReadonlyArray<ReadonlyArray<SheetCell>> };
    const editableRef = { current: true };
    const clickToEditRef = { current: true };
    const committed: Array<[number, number, string]> = [];
    const onCommitRef = {
      current: (row: number, col: number, value: string) => {
        committed.push([row, col, value]);
      },
    };
    const setEditing: React.Dispatch<React.SetStateAction<EditingState | null>> = (next) => {
      editingState = typeof next === "function" ? next(editingState) : next;
      editingRef.current = editingState;
    };
    const controller = createSheetEditController({
      editingRef,
      cellsRef,
      editableRef,
      clickToEditRef,
      onCommitRef,
      setEditing,
      setCursor: () => undefined,
      move: () => undefined,
      focusContainer: () => undefined,
    });

    const propsForRow = (rowIndex: number) => ({
      rowIndex,
      cells: rows[rowIndex],
      colStart: 0,
      colEnd: 2,
      leftColPad: 0,
      rightColPad: 0,
      edited: undefined,
      cursorCol: rowIndex === 0 ? 0 : null,
      editingCol:
        editingState && !editingState.inBar && editingState.row === rowIndex
          ? editingState.col
          : null,
      editValue: editingState?.row === rowIndex ? editingState.value : "",
      onSelect: controller.onSelect,
      onEditValue: controller.setEditValue,
      onEditKey: controller.onEditKey,
      onEditBlur: controller.onEditBlur,
    });

    // Click cell (0,0) and snapshot every row's props across all 2,000 rows.
    controller.onSelect(0, 0, false);
    expect(editingState).toEqual({ row: 0, col: 0, value: "Row 0", inBar: false });
    const beforeTyping = rows.map((_, idx) => propsForRow(idx));

    // Type several characters into cell (0, 0).
    controller.setEditValue("Row 0A");
    controller.setEditValue("Row 0AB");
    controller.setEditValue("Row 0ABC");
    const afterTyping = rows.map((_, idx) => propsForRow(idx));

    // Compare props with React.memo's shallow Object.is comparator across ALL 2,000 rows!
    const repaintedRows: number[] = [];
    for (let r = 0; r < rows.length; r += 1) {
      const prev = beforeTyping[r]!;
      const next = afterTyping[r]!;
      const changed = (Object.keys(prev) as Array<keyof typeof prev>).some(
        (key) => !Object.is(prev[key], next[key]),
      );
      if (changed) repaintedRows.push(r);
    }
    expect(repaintedRows).toEqual([0]);

    // Committing flushes the typed value synchronously.
    expect(controller.commit()).toBe(true);
    expect(committed).toEqual([[0, 0, "Row 0ABC"]]);
  });

  it("Files 2.0 ListView, FinderColumn, and IconsView virtualize 2,000-file folders", () => {
    const items = makeFinderItems(2000);
    const listing: FolderListing = { items, isPending: false, error: null, homePath: "/home/uno" };
    const noopHandlers = {
      onPick: () => undefined,
      onOpen: () => undefined,
      onMenu: () => undefined,
    };

    const listHtml = renderToStaticMarkup(
      <ListView
        items={items}
        selected={null}
        handlers={noopHandlers}
        onLayout={() => undefined}
        sort={{ key: "name", ascending: true }}
        onSort={() => undefined}
      />,
    );
    const listMatches = listHtml.match(/data-item-id="/g) ?? [];
    expect(listMatches.length).toBeGreaterThan(15);
    expect(listMatches.length).toBeLessThan(65);

    const colHtml = renderToStaticMarkup(
      <FinderColumn
        listing={listing}
        picked={null}
        focused
        width={220}
        onWidth={() => undefined}
        onResetWidth={() => undefined}
        handlers={noopHandlers}
        onLayout={() => undefined}
        empty="Empty"
      />,
    );
    const colMatches = colHtml.match(/data-item-id="/g) ?? [];
    expect(colMatches.length).toBeGreaterThan(15);
    expect(colMatches.length).toBeLessThan(65);

    const iconsHtml = renderToStaticMarkup(
      <IconsView
        items={items}
        selected={null}
        handlers={noopHandlers}
        onLayout={() => undefined}
      />,
    );
    const iconMatches = iconsHtml.match(/data-item-id="/g) ?? [];
    expect(iconMatches.length).toBeGreaterThan(10);
    expect(iconMatches.length).toBeLessThan(120);
  });
});

describe("spreadsheet model safety, precomputed numeric, and lazy bundle isolation", () => {
  it("precomputes numeric flag once without mutating enumerable {display, input} shape", () => {
    const num = makeSheetCell("$1,234.50", "1234.5");
    const txt = makeSheetCell("Coffee", "Coffee");
    expect(num.numeric).toBe(true);
    expect(txt.numeric).toBe(false);
    expect(Object.keys(num)).toEqual(["display", "input"]);
    expect(txt).toEqual({ display: "Coffee", input: "Coffee" });
  });

  it("reads ZIP central directory fast without JSZip and never mutates cached workbook on write", async () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.aoa_to_sheet([
        ["SKU", "Price"],
        ["00421", 10],
      ]),
      "Data",
    );
    const raw = XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer;

    const names = listZipEntryNamesFast(raw);
    expect(names).not.toBeNull();
    expect(names).toContain("xl/workbook.xml");

    const parsed = await parseWorkbook("inventory.xlsx", raw);
    const originalPrice = parsed.workbook?.Sheets["Data"]?.["B2"]?.v;
    expect(originalPrice).toBe(10);

    const out = writeWorkbookWithEdits(
      parsed,
      new Map([
        [editKey(0, 1, 0), "00999"],
        [editKey(0, 1, 1), "25"],
      ]),
      { rows: new Map(), cols: new Map() },
    );
    // Cached workbook MUST remain untouched (safe if save fails!).
    expect(parsed.workbook?.Sheets["Data"]?.["B2"]?.v).toBe(10);
    expect(parsed.workbook?.Sheets["Data"]?.["A2"]?.v).toBe("00421");

    // Output preserves leading zeros on "00999" and updates numeric 25.
    const saved = XLSX.read(out, { type: "array" });
    expect(saved.Sheets["Data"]?.["A2"]?.v).toBe("00999");
    expect(saved.Sheets["Data"]?.["A2"]?.t).toBe("s");
    expect(saved.Sheets["Data"]?.["B2"]?.v).toBe(25);
  });

  it("keeps xlsx and jszip out of static top-level runtime imports in openers and Files views", () => {
    const filesToAudit = [
      "../files/openers/sheetModel.ts",
      "../files/openers/formulaEval.ts",
      "../files/openers/sheetOpeners.tsx",
      "../files/openers/pptxModel.ts",
      "../files/FilesView.tsx",
      "./Uno2FilesView.tsx",
    ];
    for (const rel of filesToAudit) {
      const src = readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
      expect(src, `${rel} must not statically import xlsx at runtime`).not.toMatch(
        /^import\s+(?!type\b)[^;\n]*from\s+["']xlsx["']/m,
      );
      expect(src, `${rel} must not statically import jszip at runtime`).not.toMatch(
        /^import\s+(?!type\b)[^;\n]*from\s+["']jszip["']/m,
      );
    }
  });
});

describe("Russian, #, ?, %, + and space URL encoding & breadcrumb safety", () => {
  const trickyPath = "/Users/misha/Отчёт #2 (финал)/100% готов? +итог.md";

  it("encodes and round-trips special characters cleanly in /api/files/raw URLs", () => {
    const primaryUrl = buildPrimaryRawFileUrl(trickyPath, { v: "2026-12-16T10:00:00.000Z" });
    expect(primaryUrl).not.toContain("#2");
    expect(primaryUrl).not.toContain("100% ");
    const parsedPrimary = new URL(primaryUrl);
    expect(parsedPrimary.searchParams.get("path")).toBe(trickyPath);
    expect(parsedPrimary.searchParams.get("v")).toBe("2026-12-16T10:00:00.000Z");

    const remoteUrl = buildRawFileUrlForTarget(
      {
        kind: "saved",
        environmentId: EnvironmentId.make("env-cloud"),
        httpBaseUrl: "https://box.uno4.work",
        bearerToken: "secret",
      },
      trickyPath,
    );
    const parsedRemote = new URL(remoteUrl);
    expect(parsedRemote.origin).toBe("https://box.uno4.work");
    expect(parsedRemote.searchParams.get("path")).toBe(trickyPath);
  });

  it("fixes breadcrumbs() prefix collision and preserves Russian/#/spaces/%/? segments", () => {
    expect(breadcrumbs("/Users/misha", "/Users/misha2/doc.md")).toEqual([
      { label: "Home", path: "/Users/misha" },
    ]);
    expect(breadcrumbs("/Users/misha", trickyPath)).toEqual([
      { label: "Home", path: "/Users/misha" },
      { label: "Отчёт #2 (финал)", path: "/Users/misha/Отчёт #2 (финал)" },
      { label: "100% готов? +итог.md", path: trickyPath },
    ]);

    const finderCrumbs = breadcrumbsFor(
      {
        place: "computer",
        environmentId: "env-1",
        path: "/Users/misha/Отчёт #2 (финал)/100% итог?",
      },
      { homePath: "/Users/misha" },
      { computerName: "Mac" },
    );
    expect(finderCrumbs.map((crumb) => crumb.label)).toEqual([
      "Mac",
      "Отчёт #2 (финал)",
      "100% итог?",
    ]);
  });
});

describe("targeted cache invalidation (never nukes unrelated caches)", () => {
  it("invalidates only affected directory listings, file stat/bytes/views, and env search", async () => {
    const env1 = EnvironmentId.make("env-1");
    const env2 = EnvironmentId.make("env-2");
    const client = new QueryClient();

    const affectedList = filesQueryKeys.list(env1, "/home/docs", false);
    const unrelatedList = filesQueryKeys.list(env1, "/home/other", false);
    const otherEnvList = filesQueryKeys.list(env2, "/home/docs", false);
    const affectedStat = filesQueryKeys.stat(env1, "/home/docs/report.md");
    const unrelatedStat = filesQueryKeys.stat(env1, "/home/other/keep.md");
    const affectedBytes = filesQueryKeys.bytes(env1, "/home/docs/report.md", "t1");
    const affectedWorkbook = filesQueryKeys.workbook(env1, "/home/docs/report.md", "t1");
    const unrelatedBytes = filesQueryKeys.bytes(env1, "/home/other/keep.md", "t1");
    const cloudState = filesQueryKeys.cloudState(env1);

    client.setQueryData(affectedList, {
      path: "/home/docs",
      rootPath: "/home",
      parentPath: "/home",
      entries: [],
    });
    client.setQueryData(unrelatedList, {
      path: "/home/other",
      rootPath: "/home",
      parentPath: "/home",
      entries: [],
    });
    client.setQueryData(otherEnvList, {
      path: "/home/docs",
      rootPath: "/home",
      parentPath: "/home",
      entries: [],
    });
    client.setQueryData(affectedStat, makeEntry("/home/docs/report.md"));
    client.setQueryData(unrelatedStat, makeEntry("/home/other/keep.md"));
    client.setQueryData(affectedBytes, new ArrayBuffer(8));
    client.setQueryData(affectedWorkbook, {
      format: "csv",
      sheets: [],
      unsupportedParts: [],
      workbook: null,
    });
    client.setQueryData(unrelatedBytes, new ArrayBuffer(8));
    client.setQueryData(cloudState, { available: true, buckets: [] });

    await invalidateFileMutation(client, {
      environmentId: env1,
      paths: ["/home/docs/report.md"],
      directories: ["/home/docs"],
    });

    expect(client.getQueryState(affectedList)?.isInvalidated).toBe(true);
    expect(client.getQueryState(affectedStat)?.isInvalidated).toBe(true);
    expect(client.getQueryState(affectedBytes)?.isInvalidated).toBe(true);
    expect(client.getQueryState(affectedWorkbook)?.isInvalidated).toBe(true);

    // Unrelated folders, other computers, unrelated files, and cloud state stay warm!
    expect(client.getQueryState(unrelatedList)?.isInvalidated).toBe(false);
    expect(client.getQueryState(otherEnvList)?.isInvalidated).toBe(false);
    expect(client.getQueryState(unrelatedStat)?.isInvalidated).toBe(false);
    expect(client.getQueryState(unrelatedBytes)?.isInvalidated).toBe(false);
    expect(client.getQueryState(cloudState)?.isInvalidated).toBe(false);
  });
});

describe("HTTP fast PUT /api/files/raw with WS fallback, Range preview & 404 handling", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    resetPutRawSupportCache();
    hoisted.mockReadFile.mockReset();
    hoisted.mockWriteFile.mockReset();
    hoisted.mockRename.mockReset();
    hoisted.mockDelete.mockReset();
    hoisted.mockStat.mockReset();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("saves via fast PUT /api/files/raw when server supports it", async () => {
    const entry = makeEntry("/home/uno/notes.md", { size: 5 });
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(entry), { status: 200 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const saved = await saveFile(hoisted.primaryEnvId, "/home/uno/notes.md", "hello");
    expect(saved.path).toBe("/home/uno/notes.md");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1]?.method).toBe("PUT");
    expect(hoisted.mockWriteFile).not.toHaveBeenCalled();
  });

  it("falls back cleanly to WS staged write on 405 and remembers capability", async () => {
    const entry = makeEntry("/home/uno/notes.md", { size: 5 });
    const fetchMock = vi.fn(async () => new Response("Method Not Allowed", { status: 405 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    hoisted.mockWriteFile.mockResolvedValue(undefined);
    hoisted.mockRename.mockResolvedValue(entry);

    const first = await saveFile(hoisted.primaryEnvId, "/home/uno/notes.md", "hello");
    expect(first.path).toBe("/home/uno/notes.md");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(hoisted.mockWriteFile).toHaveBeenCalledTimes(1);
    expect(hoisted.mockRename).toHaveBeenCalledTimes(1);

    // Second save skips PUT straight to WS without paying another 405.
    await saveFile(hoisted.primaryEnvId, "/home/uno/notes.md", "world");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(hoisted.mockWriteFile).toHaveBeenCalledTimes(2);
  });

  it("does not fall back to WS on clean HTTP 404 and handles Range 206 + 416 empty files", async () => {
    globalThis.fetch = vi.fn(
      async () => new Response(JSON.stringify({ error: "File not found." }), { status: 404 }),
    ) as unknown as typeof fetch;

    await expect(readFileBytes(hoisted.primaryEnvId, "/home/uno/gone.md")).rejects.toThrow(
      "File not found.",
    );
    expect(hoisted.mockReadFile).not.toHaveBeenCalled();

    const rangeFetch = vi.fn(async (_url: string, init?: RequestInit) => {
      expect((init?.headers as Record<string, string>)?.range).toBe("bytes=0-12287");
      return new Response(new Uint8Array([65, 66, 67]), { status: 206 });
    });
    globalThis.fetch = rangeFetch as unknown as typeof fetch;
    const partial = await readFileBytesRange(hoisted.primaryEnvId, "/home/uno/big.txt", 12_288);
    expect(new TextDecoder().decode(partial)).toBe("ABC");

    // 416 Range Not Satisfiable (0-byte file) returns empty buffer cleanly.
    globalThis.fetch = vi.fn(
      async () => new Response(null, { status: 416 }),
    ) as unknown as typeof fetch;
    const empty = await readFileBytesRange(hoisted.primaryEnvId, "/home/uno/empty.txt", 12_288);
    expect(empty.byteLength).toBe(0);
  });
});

describe("Files 2.0 returnToPanel scope, Quick Look guard, and FileViewer resilience", () => {
  it("resolves returnToPanel to the originating chat/bot/project scope (never Everywhere)", () => {
    expect(
      resolveReturnToPanelTarget(
        {
          pathname: "/env-1/thread-a",
          environmentId: hoisted.primaryEnvId,
          threadId: "thread-a",
          projectKey: "proj-1",
          scope: "chat",
        },
        "__no_project__",
      ),
    ).toEqual({
      target: { projectKey: "proj-1", threadId: "thread-a" },
      scope: "chat",
    });

    // Returning to a bot route without explicit threadId targets the bot's chat bucket, not global.
    expect(
      resolveReturnToPanelTarget(
        {
          pathname: "/bots/cooper",
          environmentId: hoisted.primaryEnvId,
          threadId: null,
        },
        "__no_project__",
      ),
    ).toEqual({
      target: { projectKey: "__no_project__", threadId: "bot:cooper" },
      scope: "chat",
    });

    // Project scope preserved when originating tab was project-scoped.
    expect(
      resolveReturnToPanelTarget(
        {
          pathname: "/env-1/thread-a",
          environmentId: hoisted.primaryEnvId,
          threadId: "thread-a",
          projectKey: "proj-1",
          scope: "project",
        },
        "__no_project__",
      ),
    ).toEqual({
      target: { projectKey: "proj-1", threadId: "thread-a" },
      scope: "project",
    });
  });

  it("keeps FileViewer mounted on transient stat.isError when cached data exists", () => {
    const unregister = registerFileOpener({
      id: "test.resilience.md",
      label: "Test Markdown",
      match: (file) => (file.name.endsWith(".md") ? 500 : 0),
      View: ({ source }) => <div data-testid="live-viewer">OPEN:{source.path}</div>,
      Editor: ({ source }) => <div data-testid="live-editor">EDIT:{source.path}</div>,
    });
    try {
      const client = new QueryClient();
      const path = "/home/uno/notes.md";
      const entry = makeEntry(path);
      // Populate cached stat data AND simulate a failed background refetch (`isError: true`).
      client.setQueryData(filesQueryKeys.stat(hoisted.primaryEnvId, path), entry);
      const query = client
        .getQueryCache()
        .find({ queryKey: filesQueryKeys.stat(hoisted.primaryEnvId, path) });
      query?.setState({
        status: "error",
        error: new Error("WebSocket disconnected"),
        data: entry,
      });

      const html = renderWithQuery(
        client,
        <FileViewer
          environmentId={hoisted.primaryEnvId}
          path={path}
          uploads={{ batches: [], start: vi.fn(), enqueue: vi.fn(), dismiss: vi.fn() }}
          editInline
          onBack={() => undefined}
          onShare={() => undefined}
          onRename={() => undefined}
          onMove={() => undefined}
          onDelete={() => undefined}
        />,
      );

      // Live editor stays mounted and calm transient banner appears (NOT "This file isn't there anymore"!).
      expect(html).toContain("EDIT:/home/uno/notes.md");
      expect(html).toContain('data-testid="file-viewer-transient-error"');
      expect(html).not.toContain("This file isn&#x27;t there anymore");
    } finally {
      unregister();
    }
  });

  it("renders a 0-byte empty file cleanly without crashing and guards QuickLook space", () => {
    const unregister = registerFileOpener({
      id: "test.empty.txt",
      label: "Test Text",
      match: (file) => (file.name.endsWith(".txt") ? 500 : 0),
      View: ({ source }) => <div data-testid="empty-file-viewer">SIZE:{source.size}</div>,
    });
    try {
      const client = new QueryClient();
      const path = "/home/uno/empty.txt";
      const emptyEntry = makeEntry(path, { size: 0 });
      client.setQueryData(filesQueryKeys.stat(hoisted.primaryEnvId, path), emptyEntry);

      const html = renderWithQuery(
        client,
        <FileViewer
          environmentId={hoisted.primaryEnvId}
          path={path}
          uploads={{ batches: [], start: vi.fn(), enqueue: vi.fn(), dismiss: vi.fn() }}
          onBack={() => undefined}
          onShare={() => undefined}
          onRename={() => undefined}
          onMove={() => undefined}
          onDelete={() => undefined}
        />,
      );
      expect(html).toContain("SIZE:0");
      expect(html).toContain("0 B");
      expect(shouldIgnoreQuickLookSpace(null)).toBe(false);
    } finally {
      unregister();
    }
  });

  it("debounces Uno2FilesView deep search by 200ms, dispatches flush event, and guards Spacebar on editable elements", () => {
    vi.useFakeTimers();
    try {
      expect(FILES2_SEARCH_DEBOUNCE_MS).toBe(200);
      const calls: string[] = [];
      const debouncer = new Debouncer((value: string) => calls.push(value), {
        wait: FILES2_SEARCH_DEBOUNCE_MS,
      });
      for (const partial of ["r", "re", "rep", "repo", "repor", "report"]) {
        debouncer.maybeExecute(partial);
        vi.advanceTimersByTime(30);
      }
      // 0 searches fired while typing rapidly.
      expect(calls).toEqual([]);
      vi.advanceTimersByTime(FILES2_SEARCH_DEBOUNCE_MS);
      // Exactly 1 search fired 200ms after the final keystroke!
      expect(calls).toEqual(["report"]);
    } finally {
      vi.useRealTimers();
    }

    // Verify `dispatchFlushDocumentBuffers` emits `uno:flush-document-buffers` with `{ path }`.
    const events: Array<CustomEvent<{ path: string | null }>> = [];
    const originalWindow = globalThis.window;
    const fakeWindow = {
      dispatchEvent: (event: Event) => {
        events.push(event as CustomEvent<{ path: string | null }>);
        return true;
      },
    };
    (globalThis as unknown as { window: unknown }).window = fakeWindow;
    try {
      dispatchFlushDocumentBuffers("/home/uno/report.md");
      expect(events).toHaveLength(1);
      expect(events[0]?.type).toBe(FLUSH_DOCUMENT_BUFFERS_EVENT);
      expect(events[0]?.detail).toEqual({ path: "/home/uno/report.md" });
    } finally {
      (globalThis as unknown as { window: unknown }).window = originalWindow;
    }

    // Verify QuickLook Spacebar guard rejects input, textarea, contenteditable="", true, plaintext-only, and buttons.
    const originalElement = globalThis.Element;
    const originalHtmlElement = globalThis.HTMLElement;
    class FakeElement {
      constructor(private readonly matched: ReadonlySet<string>) {}
      closest(selector: string): FakeElement | null {
        for (const part of selector.split(",").map((s) => s.trim())) {
          if (this.matched.has(part)) return this;
        }
        return null;
      }
    }
    (globalThis as unknown as { Element: unknown }).Element = FakeElement;
    (globalThis as unknown as { HTMLElement: unknown }).HTMLElement = FakeElement;
    try {
      expect(
        shouldIgnoreQuickLookSpace(new FakeElement(new Set(["input"])) as unknown as EventTarget),
      ).toBe(true);
      expect(
        shouldIgnoreQuickLookSpace(
          new FakeElement(new Set(["textarea"])) as unknown as EventTarget,
        ),
      ).toBe(true);
      expect(
        shouldIgnoreQuickLookSpace(
          new FakeElement(new Set(['[contenteditable=""]'])) as unknown as EventTarget,
        ),
      ).toBe(true);
      expect(
        shouldIgnoreQuickLookSpace(
          new FakeElement(new Set(['[contenteditable="true"]'])) as unknown as EventTarget,
        ),
      ).toBe(true);
      expect(
        shouldIgnoreQuickLookSpace(
          new FakeElement(
            new Set(['[contenteditable="plaintext-only"]']),
          ) as unknown as EventTarget,
        ),
      ).toBe(true);
      expect(
        shouldIgnoreQuickLookSpace(new FakeElement(new Set(["button"])) as unknown as EventTarget),
      ).toBe(true);
      expect(shouldIgnoreQuickLookSpace(new FakeElement(new Set()) as unknown as EventTarget)).toBe(
        false,
      );
    } finally {
      (globalThis as unknown as { Element: unknown }).Element = originalElement;
      (globalThis as unknown as { HTMLElement: unknown }).HTMLElement = originalHtmlElement;
    }
  });

  it("FinderPreview streams primary-env images via /api/files/raw and cleanly revokes Blob URLs on release", () => {
    const created: string[] = [];
    const revoked: string[] = [];
    const createSpy = vi.spyOn(URL, "createObjectURL").mockImplementation(() => {
      const url = `blob:preview-${created.length + 1}`;
      created.push(url);
      return url;
    });
    const revokeSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation((url) => {
      revoked.push(url);
    });

    try {
      // 1. Primary-env image uses HTTP streaming URL directly (0 Blob URLs allocated!).
      const client = new QueryClient();
      const photoEntry = makeEntry("/home/uno/Отчёт #2.png", { size: 1024 });
      const photoItem: FinderItem = {
        id: photoEntry.path,
        name: photoEntry.name,
        isFolder: false,
        kind: "image",
        size: photoEntry.size,
        modifiedAt: photoEntry.modifiedAt,
        target: {
          type: "fs",
          environmentId: hoisted.primaryEnvId,
          path: photoEntry.path,
          entry: photoEntry,
        },
      };
      const html = renderWithQuery(
        client,
        <ItemPreview item={photoItem} hand={hoisted.primaryEnvId} driveBucket={null} />,
      );
      expect(html).toContain("/api/files/raw?");
      expect(html).toContain("%232.png");
      expect(created).toEqual([]);

      // 2. Remote-env image Blob URL handle revokes idempotently on cleanup (0 leaks!).
      const handle1 = createRevocableBlobUrl(new Uint8Array([1, 2, 3]).buffer, "image/png");
      const handle2 = createRevocableBlobUrl(new Uint8Array([4, 5, 6]).buffer, "image/svg+xml");
      expect(created).toEqual(["blob:preview-1", "blob:preview-2"]);
      handle1.revoke();
      handle1.revoke(); // Idempotent.
      handle2.revoke();
      expect(revoked).toEqual(["blob:preview-1", "blob:preview-2"]);
    } finally {
      createSpy.mockRestore();
      revokeSpy.mockRestore();
    }
  });

  it("FileViewer keys rendered openers and Uno2FilesView keys FileViewer by env+path and flushes on every switch", () => {
    const viewerSrc = readFileSync(
      fileURLToPath(new URL("../files/FileViewer.tsx", import.meta.url)),
      "utf8",
    );
    expect(viewerSrc).toContain("<Editor key={fileKey}");
    expect(viewerSrc).toContain("<opener.View key={fileKey}");
    expect(viewerSrc).toContain("dispatchFlushDocumentBuffers(path)");

    const files2Src = readFileSync(
      fileURLToPath(new URL("./Uno2FilesView.tsx", import.meta.url)),
      "utf8",
    );
    expect(files2Src).toContain("key={`${environmentId}:${path}`}");
    expect(files2Src).toContain(
      "useDebouncedValue(trimmedQuery, { wait: FILES2_SEARCH_DEBOUNCE_MS })",
    );
    expect(files2Src).toContain("isEditableFocused(event.target)");
    expect(files2Src).toContain("preview.openFileForTarget(resolved.target, resolved.scope, tab)");

    const dialogsSrc = readFileSync(
      fileURLToPath(new URL("./Uno2FilesDialogs.tsx", import.meta.url)),
      "utf8",
    );
    expect(dialogsSrc).toContain("dispatchFilePathChanged(");

    const filesViewSrc = readFileSync(
      fileURLToPath(new URL("../files/FilesView.tsx", import.meta.url)),
      "utf8",
    );
    expect(filesViewSrc).toContain("dispatchFilePathChanged(");
  });

  it("parses Track 1 PUT /api/files/raw { entry, sha256, mtimeMs } + 409 CONFLICT JSON and dispatches uno:file-path-changed", async () => {
    const originalFetch = globalThis.fetch;
    const originalWindow = globalThis.window;
    try {
      resetPutRawSupportCache();
      const entry = makeEntry("/home/uno/report.md", { size: 12 });
      globalThis.fetch = vi.fn(async (_url: string, init?: RequestInit) => {
        expect((init?.headers as Record<string, string>)?.["x-expected-sha256"]).toBe("sha-old");
        return new Response(
          JSON.stringify({
            entry,
            sha256: "sha-new",
            mtimeMs: 1_700_000_555,
            etag: 'W/"12-1700000555"',
          }),
          { status: 200 },
        );
      }) as unknown as typeof fetch;

      const result = await tryPutFileRawWithMetadata(
        hoisted.primaryEnvId,
        "/home/uno/report.md",
        new TextEncoder().encode("updated text"),
        { expectedSha256: "sha-old" },
      );
      expect(result).toMatchObject({
        entry: { path: "/home/uno/report.md" },
        sha256: "sha-new",
        mtimeMs: 1_700_000_555,
      });
      expect(hoisted.mockStat).not.toHaveBeenCalled();

      // 409 JSON attaches code: "CONFLICT" and conflict metadata onto EnvironmentHttpError.
      globalThis.fetch = vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              error: "File changed on disk since it was read.",
              code: "CONFLICT",
              conflict: {
                currentSha256: "sha-disk",
                currentMtimeMs: 1_700_000_999,
                size: 99,
              },
            }),
            { status: 409 },
          ),
      ) as unknown as typeof fetch;

      let caught: unknown;
      try {
        await tryPutFileRawWithMetadata(
          hoisted.primaryEnvId,
          "/home/uno/report.md",
          new TextEncoder().encode("stale edit"),
          { expectedSha256: "sha-old" },
        );
      } catch (err) {
        caught = err;
      }
      expect(caught).toMatchObject({
        status: 409,
        code: "CONFLICT",
        conflict: {
          currentSha256: "sha-disk",
          currentMtimeMs: 1_700_000_999,
          size: 99,
        },
      });

      // dispatchFilePathChanged emits CustomEvent("uno:file-path-changed", { detail }) cleanly.
      const received: Array<{ environmentId: string; oldPath: string; newPath: string }> = [];
      const target = new EventTarget();
      (globalThis as unknown as { window: EventTarget }).window = target;
      target.addEventListener(FILE_PATH_CHANGED_EVENT, (ev) => {
        received.push(
          (ev as CustomEvent<{ environmentId: string; oldPath: string; newPath: string }>).detail,
        );
      });
      dispatchFilePathChanged({
        environmentId: hoisted.primaryEnvId,
        oldPath: "/home/uno/old.md",
        newPath: "/home/uno/new.md",
      });
      expect(received).toEqual([
        {
          environmentId: hoisted.primaryEnvId,
          oldPath: "/home/uno/old.md",
          newPath: "/home/uno/new.md",
        },
      ]);
    } finally {
      globalThis.fetch = originalFetch;
      (globalThis as unknown as { window: unknown }).window = originalWindow;
    }
  });
});
