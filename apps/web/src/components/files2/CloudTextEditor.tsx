/**
 * Files 2.0 — a text of a cloud project, editable in place. The document
 * buffer keeps the edits (autosave, ⌘S, drafts that survive a reload); every
 * save goes to the cloud as a new version (`cloudProjectSave`). A conflict
 * shows the one choice above the text.
 *
 * @module components/files2/CloudTextEditor
 */
import { useQueryClient } from "@tanstack/react-query";
import { Loader2Icon } from "lucide-react";
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef } from "react";

import {
  flushDocument,
  markDocumentDirtyPending,
  openDocumentBuffer,
  receiveExternalDocumentContent,
  registerDocumentSaver,
  registerDocumentSnapshot,
  updateDocumentDraft,
  useDocumentBufferStore,
} from "../../documentBuffer/documentBufferStore";
import { isElectron } from "../../env";
import { fileEditorOwnsSave } from "../../lib/editableFocus";
import { codeEditorFits } from "../codeEditor/codeEditorPolicy";
import { LazyCodeEditor } from "../codeEditor/LazyCodeEditor";
import { fileKindOf } from "../files/fileTypes";
import type { MarkdownDocumentEditorHandle } from "../files/openers/MarkdownDocumentEditor";
import { CloudConflictChoice } from "./CloudConflictChoice";
import { cloudDocId, makeCloudSaver, noteCloudBase } from "./cloudProjectSave";
import { screenAuthorName } from "./cloudProjects";
import { cloudQueryKeys } from "./useCloudProjects";

const LazyMarkdownDocumentEditor = lazy(() =>
  import("../files/openers/MarkdownDocumentEditor").then((mod) => ({
    default: mod.MarkdownDocumentEditor,
  })),
);

export function CloudTextEditor(props: {
  readonly cloudRef: string;
  readonly path: string;
  /** The text as the cloud has it now, its file id and version. */
  readonly content: string;
  readonly fileId: string;
  readonly version: string;
}) {
  const docId = cloudDocId(props.cloudRef, props.path);
  const name = props.path.slice(props.path.lastIndexOf("/") + 1);
  const kind = fileKindOf(name);
  const buffer = useDocumentBufferStore((state) => state.entries[docId]);
  const editorRef = useRef<MarkdownDocumentEditorHandle | null>(null);

  // Open once; later answers from the cloud only reload a text with no edits —
  // edits in progress are merged by the cloud on the next save instead.
  const openedRef = useRef<string | null>(null);
  useEffect(() => {
    if (openedRef.current !== docId) {
      openedRef.current = docId;
      noteCloudBase(docId, props.version, props.fileId);
      openDocumentBuffer({
        docId,
        kind: "file",
        content: props.content,
        path: props.path,
        sha256: props.fileId,
      });
      return;
    }
    const entry = useDocumentBufferStore.getState().entries[docId];
    if (entry && !entry.dirty && entry.status !== "saving" && entry.status !== "conflict") {
      noteCloudBase(docId, props.version, props.fileId);
      receiveExternalDocumentContent(docId, { content: props.content, sha256: props.fileId });
    }
  }, [docId, props.content, props.fileId, props.path, props.version]);

  useEffect(
    () =>
      registerDocumentSaver(
        docId,
        makeCloudSaver({
          ref: props.cloudRef,
          path: props.path,
          author: {
            kind: "screen",
            name: screenAuthorName(
              typeof navigator === "undefined" ? "" : navigator.userAgent,
              isElectron,
            ),
          },
        }),
      ),
    [docId, props.cloudRef, props.path],
  );

  const markdown = kind === "markdown";
  useEffect(() => {
    if (!markdown) return;
    return registerDocumentSnapshot(docId, () => editorRef.current?.read() ?? null);
  }, [docId, markdown]);

  // Leaving the file saves it; ⌘S saves now.
  useEffect(() => () => void flushDocument(docId, { reason: "cloud-unmount" }), [docId]);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "s") return;
      if (event.shiftKey || event.altKey || !fileEditorOwnsSave()) return;
      event.preventDefault();
      void flushDocument(docId, { reason: "cmd-s" });
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [docId]);

  // A saved version moves the project's head: the list, folders and history follow.
  const queryClient = useQueryClient();
  const savedAt = buffer?.lastSavedAt ?? null;
  useEffect(() => {
    if (savedAt !== null) void queryClient.invalidateQueries({ queryKey: cloudQueryKeys.all });
  }, [queryClient, savedAt]);

  const onChange = useCallback((next: string) => updateDocumentDraft(docId, next), [docId]);
  const codeFits = useMemo(() => codeEditorFits(props.content), [props.content]);
  const live = buffer?.draftContent ?? props.content;

  return (
    <div
      data-file-editor="true"
      data-testid="cloud-text-editor"
      className="flex h-full min-h-0 flex-col"
    >
      <CloudConflictChoice docId={docId} />
      {buffer?.status === "error" && buffer.errorMessage ? (
        <div
          className="shrink-0 border-b border-border bg-muted/50 px-4 py-2 text-sm"
          data-testid="cloud-save-refused"
        >
          {buffer.errorMessage}
        </div>
      ) : null}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {markdown ? (
          <Suspense
            fallback={
              <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
                <Loader2Icon className="size-4 animate-spin" />
              </div>
            }
          >
            <LazyMarkdownDocumentEditor
              key={`${docId}:${buffer?.externalRevision ?? 0}`}
              ref={editorRef}
              markdown={live}
              onInput={() => markDocumentDirtyPending(docId)}
              label={`Contents of ${name}`}
              className="mx-auto max-w-3xl px-6 py-5 focus:outline-none"
            />
          </Suspense>
        ) : codeFits ? (
          <LazyCodeEditor
            key={`${docId}:${buffer?.externalRevision ?? 0}`}
            docId={docId}
            initialValue={live}
            fileName={name}
            label={`Contents of ${name}`}
          />
        ) : (
          <textarea
            value={live}
            spellCheck={false}
            aria-label={`Contents of ${name}`}
            onChange={(event) => onChange(event.target.value)}
            className="h-full w-full resize-none border-0 bg-background p-4 font-mono text-xs leading-relaxed text-foreground outline-none"
          />
        )}
      </div>
    </div>
  );
}
