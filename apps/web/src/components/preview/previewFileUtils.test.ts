import type { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import type { PreviewFile, PreviewFileKind } from "./PreviewPaneContext";
import { detectFileKind } from "./PreviewPaneContext";
import {
  canEditFile,
  computeRelativePath,
  isLikelyBinaryContent,
  parseDelimitedRows,
  previewDownloadSource,
  resolveRelativeFilePath,
  resolveWriteTarget,
  serializeDelimitedRows,
  spreadsheetColumnLabel,
} from "./previewFileUtils";
import { resolveParentFolderTarget } from "./PreviewPathBar";

describe("previewFileUtils", () => {
  it("round-trips quoted CSV fields through parse + serialize", () => {
    const source = 'name,note\nAlice,"line1\nline2"\nBob,"say ""hi"", ok"\n';
    const rows = parseDelimitedRows(source, ",");
    expect(rows).toEqual([
      ["name", "note"],
      ["Alice", "line1\nline2"],
      ["Bob", 'say "hi", ok'],
    ]);
    expect(parseDelimitedRows(serializeDelimitedRows(rows, ","), ",")).toEqual(rows);
  });

  it("serializes TSV with tab delimiter and quotes only when needed", () => {
    const rows = [
      ["a", "b"],
      ["plain", "with\ttab"],
    ];
    expect(serializeDelimitedRows(rows, "\t")).toBe('a\tb\nplain\t"with\ttab"\n');
  });

  it("labels spreadsheet columns like Excel", () => {
    expect(spreadsheetColumnLabel(0)).toBe("A");
    expect(spreadsheetColumnLabel(25)).toBe("Z");
    expect(spreadsheetColumnLabel(26)).toBe("AA");
    expect(spreadsheetColumnLabel(26 + 26 * 26 - 1)).toBe("ZZ");
  });
});

const tab = (kind: PreviewFileKind, extra: Partial<PreviewFile> = {}): PreviewFile => ({
  id: `tab-${kind}`,
  name: `file.${kind}`,
  kind,
  content: "",
  ...extra,
});

describe("previewDownloadSource", () => {
  const env = "env-1" as EnvironmentId;

  it("offers Download for every file kind the panel shows", () => {
    const fileKinds: PreviewFileKind[] = [
      "image",
      "pdf",
      "docx",
      "xlsx",
      "md",
      "mermaid",
      "text",
      "csv",
      "json",
      "html",
      "svg",
      "unknown",
    ];
    for (const kind of fileKinds) {
      // Opened from Files / the sidebar tree / a chat link: a path on the computer.
      expect(previewDownloadSource(tab(kind, { path: `/home/me/a.${kind}` }), env)).toEqual({
        kind: "computer",
        path: `/home/me/a.${kind}`,
        environmentId: env,
      });
    }
  });

  it("uses the tab's own computer before the chat's", () => {
    const other = "env-2" as EnvironmentId;
    expect(
      previewDownloadSource(tab("pdf", { path: "/home/me/a.pdf", environmentId: other }), env),
    ).toMatchObject({ kind: "computer", environmentId: other });
  });

  it("saves a picture pinned from a chat from its blob, a snippet from its text", () => {
    expect(previewDownloadSource(tab("image", { blobUrl: "blob:x" }), null)).toEqual({
      kind: "blob",
      blobUrl: "blob:x",
    });
    expect(previewDownloadSource(tab("md", { content: "# Hi" }), null)).toEqual({
      kind: "content",
      content: "# Hi",
    });
    // A path but no computer to read it from: the inline bytes still go.
    expect(
      previewDownloadSource(tab("image", { path: "/home/me/a.png", blobUrl: "blob:y" }), null),
    ).toEqual({ kind: "blob", blobUrl: "blob:y" });
  });

  it("has no Download on tabs that are not a file or have nothing to save", () => {
    for (const kind of ["browser", "live-browser", "plugin-panel", "app", "tasks"] as const) {
      expect(previewDownloadSource(tab(kind, { path: "/x", content: "x" }), env)).toBeNull();
    }
    expect(previewDownloadSource(tab("pdf"), env)).toBeNull();
  });
});

describe("path boundary, root writes, relative links, binary sniff, and parent folder", () => {
  const env = "env-1" as EnvironmentId;

  it("enforces path separator boundary in computeRelativePath (app-2 never matches app)", () => {
    expect(computeRelativePath("/home/user/app-2/f.md", "/home/user/app")).toBeNull();
    expect(computeRelativePath("/home/user/app/f.md", "/home/user/app")).toBe("f.md");
    expect(computeRelativePath("/home/user/app/sub/f.md", "/home/user/app/")).toBe("sub/f.md");
    expect(computeRelativePath("/notes.md", "/")).toBe("notes.md");
  });

  it("resolves write target for sibling app-2 directory and root-level files without corrupting path", () => {
    expect(
      resolveWriteTarget({ path: "/home/user/app-2/README.md", projectCwd: "/home/user/app" }),
    ).toEqual({ cwd: "/home/user/app-2", relativePath: "README.md" });
    expect(resolveWriteTarget({ path: "/notes.md" })).toEqual({
      cwd: "/",
      relativePath: "notes.md",
    });
  });

  it("decodes spaces & Cyrillic and preserves # inside filenames in resolveRelativeFilePath", () => {
    expect(resolveRelativeFilePath("/work/docs/index.md", "./my%20spec.md")).toBe(
      "/work/docs/my spec.md",
    );
    expect(
      resolveRelativeFilePath("/work/docs/index.md", "./%D0%BE%D1%82%D1%87%D1%91%D1%82.md"),
    ).toBe("/work/docs/отчёт.md");
    expect(resolveRelativeFilePath("/work/docs/index.md", "./C#.md")).toBe("/work/docs/C#.md");
    expect(resolveRelativeFilePath("/work/docs/index.md", "./guide.md#section-2")).toBe(
      "/work/docs/guide.md",
    );
    expect(resolveRelativeFilePath("/work/docs/index.md", "#local-anchor")).toBeNull();
  });

  it("detects binary NUL bytes while allowing Cyrillic & emoji UTF-8", () => {
    expect(isLikelyBinaryContent("Привет мир 🚀\nLine 2\tindented")).toBe(false);
    expect(isLikelyBinaryContent("ELF\u0000\u0002binary")).toBe(true);
  });

  it("navigates PathBar back button to actual parent folder instead of Home ~", () => {
    expect(resolveParentFolderTarget("/Users/mikhail/work/docs/spec.md", "/Users/mikhail")).toBe(
      "/Users/mikhail/work/docs",
    );
    expect(resolveParentFolderTarget("/Users/mikhail/notes.md", "/Users/mikhail")).toBe(
      "/Users/mikhail",
    );
    expect(resolveParentFolderTarget("/rootfile.md")).toBe("/");
  });

  it("marks json, mermaid, svg, mdx, Dockerfile, Makefile, README, LICENSE as editable", () => {
    expect(detectFileKind("guide.mdx")).toBe("md");
    expect(detectFileKind("Dockerfile")).toBe("text");
    expect(detectFileKind("Makefile")).toBe("text");
    expect(detectFileKind("README")).toBe("text");
    expect(detectFileKind("LICENSE")).toBe("text");
    expect(detectFileKind("schema.prisma")).toBe("text");
    for (const kind of [
      "md",
      "json",
      "mermaid",
      "svg",
      "html",
      "text",
      "csv",
      "unknown",
    ] as const) {
      expect(canEditFile(tab(kind, { path: `/work/a.${kind}` }), env)).toBe(true);
    }
  });
});
