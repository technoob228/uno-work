import { EditorState } from "@codemirror/state";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  __resetDocumentBufferStoreForTests,
  AUTOSAVE_DEBOUNCE_MS,
  markDocumentDirtyPending,
  openDocumentBuffer,
  receiveExternalDocumentContent,
  registerDocumentSaver,
  registerDocumentSnapshot,
  resolveConflictLoadExternal,
  useDocumentBufferStore,
} from "../../documentBuffer/documentBufferStore";
import { resolveCodeLanguage } from "./codeEditorLanguages";
import {
  codeEditorFits,
  filesKindEditsAsCode,
  previewFileHasCodeEditor,
  previewKindEditsAsCode,
} from "./codeEditorPolicy";
import { detectIndentUnit, detectLineSeparator, minimalReplace } from "./codeEditorText";

describe("which files open in the code editor", () => {
  it("edits code, config, markup and logs as code in Files", () => {
    expect(filesKindEditsAsCode("code", "app.ts")).toBe(true);
    expect(filesKindEditsAsCode("code", ".env")).toBe(true);
    expect(filesKindEditsAsCode("html", "index.html")).toBe(true);
    expect(filesKindEditsAsCode("text", "server.log")).toBe(true);
  });

  it("keeps prose text a calm page", () => {
    expect(filesKindEditsAsCode("text", "notes.txt")).toBe(false);
    expect(previewKindEditsAsCode("text", "Notes.TXT")).toBe(false);
    expect(filesKindEditsAsCode("markdown", "README.md")).toBe(false);
  });

  it("opens the panel's code files in the editor, without a view switch", () => {
    expect(previewKindEditsAsCode("text", "main.go")).toBe(true);
    expect(previewKindEditsAsCode("json", "package.json")).toBe(true);
    expect(previewKindEditsAsCode("unknown", "Procfile")).toBe(true);
    expect(previewFileHasCodeEditor({ kind: "text", name: "app.ts", path: "/p/app.ts" })).toBe(
      true,
    );
    // A pasted snippet has no file to edit: it keeps its read-only views.
    expect(previewFileHasCodeEditor({ kind: "json", name: "data.json" })).toBe(false);
    expect(previewFileHasCodeEditor({ kind: "md", name: "a.md", path: "/p/a.md" })).toBe(false);
  });

  it("keeps minified and huge files out of the editor", () => {
    expect(codeEditorFits("const a = 1;\nexport default a;\n")).toBe(true);
    expect(codeEditorFits(`var a=${"1+".repeat(3_000)}1;`)).toBe(false);
    expect(codeEditorFits("x\n".repeat(3 * 1024 * 1024))).toBe(false);
  });
});

describe("the file's habits", () => {
  it("keeps Windows line endings", () => {
    expect(detectLineSeparator("a\r\nb\r\n")).toBe("\r\n");
    expect(detectLineSeparator("a\nb\n")).toBe("\n");
    expect(detectLineSeparator("one line")).toBe("\n");
  });

  it("indents the way the file does", () => {
    expect(detectIndentUnit("fn() {\n\treturn 1;\n}\n")).toBe("\t");
    expect(detectIndentUnit("def f():\n    if x:\n        return 1\n")).toBe("    ");
    expect(detectIndentUnit('{\n  "a": {\n    "b": 1\n  }\n}\n')).toBe("  ");
    expect(detectIndentUnit("/**\n * doc\n */\nconst a = 1;\n")).toBe("  ");
  });

  it("replaces only the changed middle", () => {
    expect(minimalReplace("same", "same")).toBeNull();
    expect(minimalReplace("const a = 1;\n", "const a = 2;\n")).toEqual({
      from: 10,
      to: 11,
      insert: "2",
    });
    expect(minimalReplace("abc", "abXYc")).toEqual({ from: 2, to: 2, insert: "XY" });
    expect(minimalReplace("abc", "")).toEqual({ from: 0, to: 3, insert: "" });
  });
});

describe("languages", () => {
  it("picks the language from the name, then from the hint", () => {
    expect(resolveCodeLanguage("app.tsx")?.name).toBe("TSX");
    expect(resolveCodeLanguage("src/server.ts")?.name).toBe("TypeScript");
    expect(resolveCodeLanguage("main.go")?.name).toBe("Go");
    expect(resolveCodeLanguage("Script.PY")?.name).toBe("Python");
    expect(resolveCodeLanguage("Dockerfile")?.name).toBe("Dockerfile");
    expect(resolveCodeLanguage(".env.local")?.name).toBe("Properties files");
    expect(resolveCodeLanguage("deploy.zsh")?.name).toBe("Shell");
    expect(resolveCodeLanguage("tsconfig.jsonc")?.name).toBe("JSON");
    expect(resolveCodeLanguage("snippet", "python")?.name).toBe("Python");
    expect(resolveCodeLanguage("LICENSE")).toBeNull();
  });
});

/**
 * The editor's contract with the buffer, played on a headless CodeMirror
 * state (the view itself needs a browser; see CodeEditor.browser.tsx).
 */
describe("code editor ↔ document buffer", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    __resetDocumentBufferStoreForTests();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("autosaves what was typed through the registered snapshot", async () => {
    const docId = "fs:env-1:/repo/app.ts";
    openDocumentBuffer({ docId, kind: "file", content: "const a = 1;\n", path: "/repo/app.ts" });
    let state = EditorState.create({ doc: "const a = 1;\n" });
    registerDocumentSnapshot(docId, () => state.sliceDoc());
    const saver = vi.fn(async ({ content }: { content: string }) => ({
      ok: true as const,
      savedContent: content,
    }));
    registerDocumentSaver(docId, saver);

    state = state.update({ changes: { from: 10, to: 11, insert: "2" } }).state;
    markDocumentDirtyPending(docId);
    expect(useDocumentBufferStore.getState().entries[docId]?.dirty).toBe(true);

    await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS + 50);
    expect(saver).toHaveBeenCalledTimes(1);
    expect(saver.mock.calls[0]?.[0].content).toBe("const a = 2;\n");
    expect(useDocumentBufferStore.getState().entries[docId]?.dirty).toBe(false);
  });

  it("raises a conflict instead of overwriting edits, then loads theirs on request", () => {
    const docId = "fs:env-1:/repo/main.go";
    openDocumentBuffer({ docId, kind: "file", content: "package main\n", path: "/repo/main.go" });
    let state = EditorState.create({ doc: "package main\n" });
    registerDocumentSnapshot(docId, () => state.sliceDoc());
    state = state.update({ changes: { from: 13, insert: "\nfunc mine() {}\n" } }).state;
    markDocumentDirtyPending(docId);

    receiveExternalDocumentContent(docId, { content: "package main\n\nfunc theirs() {}\n" });
    const conflicted = useDocumentBufferStore.getState().entries[docId];
    expect(conflicted?.status).toBe("conflict");
    expect(conflicted?.draftContent).toBe("package main\n\nfunc mine() {}\n");

    resolveConflictLoadExternal(docId);
    const loaded = useDocumentBufferStore.getState().entries[docId];
    expect(loaded?.hasPendingSnapshot).toBe(false);
    const change = minimalReplace(state.doc.toString(), loaded!.draftContent);
    state = state.update({ changes: change! }).state;
    expect(state.sliceDoc()).toBe("package main\n\nfunc theirs() {}\n");
  });

  it("saves a CRLF file with its CRLF line endings", () => {
    const text = "a = 1\r\nb = 2\r\n";
    const state = EditorState.create({
      doc: text,
      extensions: EditorState.lineSeparator.of(detectLineSeparator(text)),
    });
    const edited = state.update({ changes: { from: 4, to: 5, insert: "9" } }).state;
    expect(edited.sliceDoc()).toBe("a = 9\r\nb = 2\r\n");
  });
});
