import JSZip from "jszip";
import { describe, expect, it, vi } from "vitest";
import * as XLSX from "xlsx";

import type { TurnDiffSummary } from "../../types";

import {
  __clearCodeHighlightCacheForTests,
  analyzeCodeForHighlight,
  extractShikiLineHtmls,
  MAX_HIGHLIGHT_LINE_LENGTH,
} from "../../lib/codeHighlighter";
import {
  extractYamlFrontmatter,
  serializeEditedMarkdown,
  type MarkdownEditedBlock,
  type MarkdownSourceBlock,
} from "../files/openers/markdownDocumentEdit";
import { clearOfficeEngineProbeCache, probeOfficeEngine } from "../office/officeEngine";
import { buildOfficePreview } from "../office/officePreviewModel";
import { writeOfficeBytesAtomic } from "../office/officeSave";
import { turnDiffTouchesPath } from "./PreviewDocumentEditor";
import {
  collectLiveNonBrowserTabs,
  PREVIEW_KEEP_ALIVE_MAX,
  updateKeepAlivePool,
} from "./PreviewKeepAlivePool";
import { DEFAULT_PREVIEW_BUCKET_STATE, type PreviewFile } from "./PreviewPaneContext";
import { coerceXlsxCellValue, inspectXlsxWorkbook } from "./TableEditor";

describe("2,000-line Markdown editing performance & YAML frontmatter", () => {
  it("preserves YAML frontmatter byte-for-byte outside the editable markdown body", () => {
    const md = "---\ntitle: Spec\ntags: [work, v2]\n---\n\n# Heading\n\nBody text\n";
    const split = extractYamlFrontmatter(md);
    expect(split.frontmatter).toBe("---\ntitle: Spec\ntags: [work, v2]\n---\n");
    expect(split.body).toBe("\n# Heading\n\nBody text\n");
  });

  it("serializes a 2,000-line (500-block) Markdown document after editing 1 block in < 25ms", () => {
    const paragraphs: string[] = [];
    for (let i = 0; i < 500; i += 1) {
      paragraphs.push(
        `Paragraph ${i} line 1 with **bold** and *italic*.\nLine 2 of block ${i}.\nLine 3 of block ${i}.`,
      );
    }
    const source = paragraphs.join("\n\n") + "\n";
    expect(source.split("\n").length).toBeGreaterThanOrEqual(2_000);

    let offset = 0;
    const blocks: MarkdownSourceBlock[] = paragraphs.map((p) => {
      const start = source.indexOf(p, offset);
      offset = start + p.length;
      return { start, end: offset, html: `<p>${p}</p>` };
    });

    // Simulate MutationObserver fast path: 499 untouched blocks + 1 edited block.
    const edited: MarkdownEditedBlock[] = blocks.map((_b, index) =>
      index === 250
        ? {
            index,
            innerHtml: "P\nEdited paragraph 250",
            outerHtml: "<p>Edited <strong>paragraph</strong> 250</p>",
          }
        : {
            index,
            innerHtml: "",
            outerHtml: "",
            untouched: true,
          },
    );

    const t0 = performance.now();
    const result = serializeEditedMarkdown({ source, blocks, edited });
    const elapsedMs = performance.now() - t0;

    expect(result).toContain("Edited **paragraph** 250");
    expect(result).toContain("Paragraph 0 line 1");
    expect(result).toContain("Paragraph 499 line 1");
    expect(elapsedMs).toBeLessThan(25);
  });
});

describe("CodeFileView / codeHighlighter 5,000-line & minified single-line safety", () => {
  it("analyzes a 5,000-line TypeScript file in < 15ms and enables virtualized highlighting", () => {
    const lines: string[] = [];
    for (let i = 0; i < 5_000; i += 1) {
      lines.push(`export const item_${i}: number = ${i} * 2; // generated line`);
    }
    const code = lines.join("\n");

    const t0 = performance.now();
    const analysis = analyzeCodeForHighlight(code);
    const elapsedMs = performance.now() - t0;

    expect(analysis.plainOnly).toBe(false);
    expect(analysis.lineCount).toBe(5_000);
    expect(analysis.maxLineLength).toBeLessThan(100);
    expect(elapsedMs).toBeLessThan(15);
  });

  it("blocks Shiki immediately on 500 KB single-line minified bundles (> 2000 chars/line)", () => {
    const minified = `const a="${"x".repeat(500_000)}";`;
    const t0 = performance.now();
    const analysis = analyzeCodeForHighlight(minified);
    const elapsedMs = performance.now() - t0;

    expect(analysis.plainOnly).toBe(true);
    expect(analysis.reason).toBe("minified-line");
    expect(analysis.maxLineLength).toBeGreaterThan(MAX_HIGHLIGHT_LINE_LENGTH);
    expect(elapsedMs).toBeLessThan(15);
  });

  it("extracts per-line HTML accurately from nested Shiki spans", () => {
    __clearCodeHighlightCacheForTests();
    const shikiHtml =
      '<pre class="shiki"><code>' +
      '<span class="line"><span style="color:#fff">const</span> <span style="color:#0ff">x</span> = 1;</span>\n' +
      '<span class="line"><span style="color:#888">// comment</span></span>' +
      "</code></pre>";
    const extracted = extractShikiLineHtmls(shikiHtml);
    expect(extracted).toEqual([
      '<span style="color:#fff">const</span> <span style="color:#0ff">x</span> = 1;',
      '<span style="color:#888">// comment</span>',
    ]);
  });
});

describe("PreviewKeepAlivePool LRU", () => {
  const makeTab = (id: string, kind: PreviewFile["kind"] = "md"): PreviewFile => ({
    id,
    name: `${id}.md`,
    kind,
    content: `# ${id}`,
  });

  it("keeps up to 8 visited non-browser tabs across chats and evicts closed tabs immediately", () => {
    const tabs = Array.from({ length: 10 }, (_, i) => makeTab(`tab-${i}`));
    const browserTab = makeTab("browser-1", "browser");
    const states = {
      "chat:a": { ...DEFAULT_PREVIEW_BUCKET_STATE, files: [...tabs.slice(0, 5), browserTab] },
      "chat:b": { ...DEFAULT_PREVIEW_BUCKET_STATE, files: tabs.slice(5) },
    };
    const liveMap = collectLiveNonBrowserTabs(tabs.slice(0, 5), states);
    expect(liveMap.has("browser-1")).toBe(false);

    let pool: ReadonlyArray<string> = [];
    for (const tab of tabs) {
      pool = updateKeepAlivePool(pool, tab, liveMap);
    }
    // Bounded at PREVIEW_KEEP_ALIVE_MAX (8), oldest 2 evicted.
    expect(pool).toHaveLength(PREVIEW_KEEP_ALIVE_MAX);
    expect(pool).toEqual(["tab-2", "tab-3", "tab-4", "tab-5", "tab-6", "tab-7", "tab-8", "tab-9"]);

    // Browser tab is ignored and does not disturb pool.
    expect(updateKeepAlivePool(pool, browserTab, liveMap)).toBe(pool);

    // Closing tab-5 evicts it immediately on next update.
    liveMap.delete("tab-5");
    const afterClose = updateKeepAlivePool(pool, tabs[9], liveMap);
    expect(afterClose).not.toContain("tab-5");
    expect(afterClose).toHaveLength(7);
  });
});

describe("TableEditor Excel formula & leading-zero integrity", () => {
  it("preserves leading zeros on ZIP codes, SKUs, and IDs", () => {
    expect(coerceXlsxCellValue("00421")).toBe("00421");
    expect(coerceXlsxCellValue("0123456789")).toBe("0123456789");
    expect(coerceXlsxCellValue("-007")).toBe("-007");
    expect(coerceXlsxCellValue("0")).toBe(0);
    expect(coerceXlsxCellValue("0.5")).toBe(0.5);
    expect(coerceXlsxCellValue("42")).toBe(42);
    expect(coerceXlsxCellValue("")).toBeNull();
  });

  it("detects Excel formulas and merges in inspectXlsxWorkbook without clobbering", async () => {
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([
      ["Item", "Qty", "Price", "Total"],
      ["SKU-00421", 2, 15, { t: "n", f: "B2*C2", v: 30 }],
    ]);
    ws["!merges"] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 1 } }];
    XLSX.utils.book_append_sheet(wb, ws, "Budget");
    const base64 = XLSX.write(wb, { type: "base64", bookType: "xlsx" }) as string;

    const inspected = await inspectXlsxWorkbook(base64);
    expect(inspected.error).toBeNull();
    expect(inspected.hasFormulas).toBe(true);
    expect(inspected.formulaCount).toBe(1);
    expect(inspected.hasMerges).toBe(true);
    expect(inspected.sheets[0]?.name).toBe("Budget");
    expect(inspected.sheets[0]?.rows[1]?.[0]).toBe("SKU-00421");
  });
});

describe("Office .xlsx early-break preview, atomic save & turnDiff filtering", () => {
  it("breaks early on 10,000-row xlsx preview and marks truncated", async () => {
    const rowXml: string[] = [];
    for (let r = 1; r <= 10_000; r += 1) {
      rowXml.push(
        `<row r="${r}"><c r="A${r}"><v>${r}</v></c><c r="B${r}"><v>${r * 10}</v></c></row>`,
      );
    }
    const zip = new JSZip();
    zip.file(
      "xl/workbook.xml",
      '<workbook xmlns:r="r"><sheets><sheet name="Big" sheetId="1" r:id="rId1"/></sheets></workbook>',
    );
    zip.file(
      "xl/_rels/workbook.xml.rels",
      '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
    );
    zip.file(
      "xl/worksheets/sheet1.xml",
      `<worksheet><sheetData>${rowXml.join("")}</sheetData></worksheet>`,
    );
    const bytes = await zip.generateAsync({ type: "uint8array" });

    const t0 = performance.now();
    const model = await buildOfficePreview(bytes, "xlsx");
    const elapsedMs = performance.now() - t0;

    expect(model?.truncated).toBe(true);
    expect(model?.blocks[0]?.kind).toBe("table");
    if (model?.blocks[0]?.kind === "table") {
      expect(model.blocks[0].rows).toHaveLength(40);
      expect(model.blocks[0].rows[0]).toEqual(["1", "10"]);
    }
    expect(elapsedMs).toBeLessThan(250);
  });

  it("writes Office bytes atomically via staged temp file + rename and cleans up on error", async () => {
    const writes: Array<{ cwd: string; relativePath: string }> = [];
    const renames: Array<{ path: string; newName: string; onConflict: string }> = [];
    const deleted: string[][] = [];

    await writeOfficeBytesAtomic(
      {
        writeFile: async (input) => {
          writes.push({ cwd: input.cwd, relativePath: input.relativePath });
        },
        rename: async (input) => {
          renames.push(input);
        },
        deletePaths: async (input) => {
          deleted.push(input.paths);
        },
      },
      "/home/u/report.docx",
      new Uint8Array([1, 2, 3, 4]),
    );

    expect(writes).toHaveLength(1);
    expect(writes[0]?.relativePath).toMatch(/^\.report\.docx\.uno-saving-/);
    expect(renames).toEqual([
      {
        path: `/home/u/${writes[0]!.relativePath}`,
        newName: "report.docx",
        onConflict: "replace",
      },
    ]);
    expect(deleted).toHaveLength(0);

    // Rename failure must clean up the staged temp file.
    await expect(
      writeOfficeBytesAtomic(
        {
          writeFile: async () => undefined,
          rename: async () => {
            throw new Error("disk full");
          },
          deletePaths: async (input) => {
            deleted.push(input.paths);
          },
        },
        "/home/u/report.docx",
        new Uint8Array([1, 2, 3]),
      ),
    ).rejects.toThrow("disk full");
    expect(deleted).toHaveLength(1);
  });

  it("turnDiffTouchesPath skips mount & unrelated files, triggers only on matching path", () => {
    const summary = (turnId: string, paths: string[]): TurnDiffSummary =>
      ({
        turnId,
        completedAt: "2026-12-16T00:00:00Z",
        status: "ready",
        files: paths.map((path) => ({ path })),
      }) as unknown as TurnDiffSummary;

    const prev = { "thread-1": { "t-1": summary("t-1", ["README.md"]) } };
    const nextUnrelated = {
      "thread-1": { ...prev["thread-1"], "t-2": summary("t-2", ["src/other.ts"]) },
    };
    const nextMatching = {
      "thread-1": { ...prev["thread-1"], "t-2": summary("t-2", ["docs/spec.md"]) },
    };

    expect(turnDiffTouchesPath(prev, prev, "/work/docs/spec.md")).toBe(false);
    expect(turnDiffTouchesPath(prev, nextUnrelated, "/work/docs/spec.md")).toBe(false);
    expect(turnDiffTouchesPath(prev, nextMatching, "/work/docs/spec.md")).toBe(true);
  });

  it("caches default office engine probe cleanly via sessionStorage and clears on install", async () => {
    const store = new Map<string, string>();
    const originalWindow = globalThis.window;
    const originalFetch = globalThis.fetch;
    const mockFetch = vi.fn(
      async () =>
        ({
          ok: true,
          status: 200,
          headers: new Headers({
            "content-type": "application/json",
          }),
          json: async () => ({ installed: true, version: "abcdef012345" }),
        }) as Response,
    );
    Object.defineProperty(globalThis, "window", {
      value: {
        sessionStorage: {
          getItem: (k: string) => store.get(k) ?? null,
          setItem: (k: string, v: string) => {
            store.set(k, v);
          },
          removeItem: (k: string) => {
            store.delete(k);
          },
        },
      },
      configurable: true,
      writable: true,
    });
    globalThis.fetch = mockFetch as unknown as typeof fetch;
    try {
      clearOfficeEngineProbeCache();
      const first = await probeOfficeEngine();
      const second = await probeOfficeEngine();
      expect(first).toEqual({ installed: true, version: "abcdef012345" });
      expect(second).toEqual({ installed: true, version: "abcdef012345" });
      expect(mockFetch).toHaveBeenCalledTimes(1);

      clearOfficeEngineProbeCache();
      await probeOfficeEngine();
      expect(mockFetch).toHaveBeenCalledTimes(2);
    } finally {
      globalThis.fetch = originalFetch;
      if (originalWindow === undefined) Reflect.deleteProperty(globalThis, "window");
      else
        Object.defineProperty(globalThis, "window", {
          value: originalWindow,
          configurable: true,
          writable: true,
        });
    }
  });
});
