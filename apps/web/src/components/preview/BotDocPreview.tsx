/**
 * A bot's cloud doc in the right panel (BOT_WORKSPACE_CANVAS_SPEC §2): a quiet
 * bar — what kind, the title, `v3`, Saving…/Saved, Preview ↔ Source, Edit,
 * Copy, Download — and the editor for documents, pages and code. Tables edit
 * in `TableEditor`. Saving goes to the bot service (`PATCH …/docs/:id`, as
 * `updated_by: "user"`), never to a computer: a bot doc needs no computer.
 *
 * @module components/preview/BotDocPreview
 */
import { useQueryClient } from "@tanstack/react-query";
import {
  CheckIcon,
  Code2Icon,
  CodeXmlIcon,
  CopyIcon,
  DownloadIcon,
  EyeIcon,
  FileCode2Icon,
  FileTextIcon,
  Loader2Icon,
  PencilIcon,
  TableIcon,
} from "lucide-react";
import {
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { getSharedFluidBotsClient } from "../../uno2/fluidBotsClient";
import type { BotDoc, BotDocKind } from "../../uno2/types";
import { uno2QueryKeys } from "../../uno2/useUno2Data";
import {
  MarkdownDocumentEditor,
  type MarkdownDocumentEditorHandle,
} from "../files/openers/MarkdownDocumentEditor";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  DUAL_VIEW_KINDS,
  isBotDocTab,
  type PreviewBotDocMeta,
  type PreviewFile,
  usePreviewPane,
} from "./PreviewPaneContext";
import { PreviewPinButton } from "./PreviewPinButton";

// ── Save status per tab (the bar and the editor are siblings) ────────────────

type BotDocSaveStatus = "saving" | "saved";

const saveStatusByTab = new Map<string, BotDocSaveStatus>();
const saveStatusListeners = new Set<() => void>();
const savedTimers = new Map<string, ReturnType<typeof setTimeout>>();

function setSaveStatus(tabId: string, status: BotDocSaveStatus | null): void {
  const timer = savedTimers.get(tabId);
  if (timer) clearTimeout(timer);
  savedTimers.delete(tabId);
  if (status === null) saveStatusByTab.delete(tabId);
  else saveStatusByTab.set(tabId, status);
  if (status === "saved") {
    savedTimers.set(
      tabId,
      setTimeout(() => setSaveStatus(tabId, null), 2_400),
    );
  }
  for (const listener of saveStatusListeners) listener();
}

function subscribeSaveStatus(listener: () => void): () => void {
  saveStatusListeners.add(listener);
  return () => saveStatusListeners.delete(listener);
}

function useBotDocSaveStatus(tabId: string): BotDocSaveStatus | null {
  return useSyncExternalStore(
    subscribeSaveStatus,
    () => saveStatusByTab.get(tabId) ?? null,
    () => null,
  );
}

// ── Saving ───────────────────────────────────────────────────────────────────

/** The tab after a save: the new text, version and author, the same id. */
export function applySavedBotDoc(file: PreviewFile, doc: BotDoc): PreviewFile {
  const meta: PreviewBotDocMeta = {
    ...(file.botDoc as PreviewBotDocMeta),
    version: doc.version,
    updatedBy: doc.updated_by,
  };
  return { ...file, name: doc.title, content: doc.content, botDoc: meta };
}

/**
 * Save the person's text of a bot doc tab: PATCH it to the bot service, show
 * the new version in the tab, leave edit mode. Returns false when it failed
 * (a toast says why; the editor stays open with the text).
 */
export function useSaveBotDoc(): (file: PreviewFile, content: string) => Promise<boolean> {
  const { updateFile, cancelEditing } = usePreviewPane();
  const queryClient = useQueryClient();
  return useCallback(
    async (file, content) => {
      if (!isBotDocTab(file)) return false;
      const { botId, docId } = file.botDoc;
      setSaveStatus(file.id, "saving");
      try {
        const doc = await getSharedFluidBotsClient().updateDoc(botId, docId, {
          content,
          updated_by: "user",
        });
        updateFile(file.id, (prev) => applySavedBotDoc(prev, doc));
        cancelEditing();
        queryClient.setQueryData(uno2QueryKeys.botDoc(botId, docId), doc);
        void queryClient.invalidateQueries({ queryKey: uno2QueryKeys.botDocs(botId) });
        setSaveStatus(file.id, "saved");
        return true;
      } catch (error) {
        setSaveStatus(file.id, null);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Couldn't save",
            description: error instanceof Error ? error.message : "Error",
          }),
        );
        return false;
      }
    },
    [cancelEditing, queryClient, updateFile],
  );
}

// ── The bar ──────────────────────────────────────────────────────────────────

const KIND_ICON: Readonly<Record<BotDocKind, typeof FileTextIcon>> = {
  markdown: FileTextIcon,
  html: FileCode2Icon,
  csv: TableIcon,
  code: Code2Icon,
};

const DOWNLOAD_EXTENSION: Readonly<Record<BotDocKind, string>> = {
  markdown: "md",
  html: "html",
  csv: "csv",
  code: "txt",
};

const DOWNLOAD_MIME: Readonly<Record<BotDocKind, string>> = {
  markdown: "text/markdown",
  html: "text/html",
  csv: "text/csv",
  code: "text/plain",
};

const CODE_EXTENSION: Readonly<Record<string, string>> = {
  typescript: "ts",
  javascript: "js",
  python: "py",
  bash: "sh",
  shell: "sh",
  yaml: "yml",
  markdown: "md",
};

/** `Launch Plan.md`: the title, with the kind's extension unless it has one. */
export function botDocDownloadName(
  title: string,
  meta: Pick<PreviewBotDocMeta, "docKind" | "language">,
): string {
  const base = title.trim().replace(/[\\/:*?"<>|]+/g, "-") || "Document";
  if (/\.[a-z0-9]{1,5}$/i.test(base)) return base;
  const language = meta.language?.toLowerCase();
  const extension =
    meta.docKind === "code" && language
      ? (CODE_EXTENSION[language] ?? language)
      : DOWNLOAD_EXTENSION[meta.docKind];
  return `${base}.${extension}`;
}

function downloadText(name: string, mime: string, text: string): void {
  if (typeof document === "undefined") return;
  const url = URL.createObjectURL(new Blob([text], { type: `${mime};charset=utf-8` }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.rel = "noopener";
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

const BAR_BUTTON =
  "inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground";

export function BotDocPathBar({ file }: { file: PreviewFile }) {
  const { editingFileId, startEditing, sourceViewFileIds, toggleSourceView } = usePreviewPane();
  const status = useBotDocSaveStatus(file.id);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timeout = window.setTimeout(() => setCopied(false), 1_400);
    return () => window.clearTimeout(timeout);
  }, [copied]);

  if (!isBotDocTab(file)) return null;
  const meta = file.botDoc;
  const Icon = KIND_ICON[meta.docKind] ?? FileTextIcon;
  const editing = editingFileId === file.id;
  const sourceView = sourceViewFileIds.includes(file.id);
  const canToggleView = DUAL_VIEW_KINDS.has(file.kind) && !editing;

  const copy = () => {
    void navigator.clipboard?.writeText(file.content).then(() => setCopied(true));
  };

  return (
    <div
      className="flex h-8 shrink-0 items-center gap-1 border-b border-border bg-card px-2 text-xs"
      data-testid="bot-doc-bar"
    >
      <Icon className="ms-1 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-0 truncate px-1 font-medium text-foreground">{file.name}</span>
      <span className="shrink-0 text-muted-foreground tabular-nums" data-testid="bot-doc-version">
        v{meta.version}
      </span>
      <span className="ms-1 min-w-0 flex-1 truncate text-muted-foreground" aria-live="polite">
        {status === "saving" ? "Saving…" : status === "saved" ? "Saved" : null}
      </span>
      {canToggleView ? (
        <button
          type="button"
          onClick={() => toggleSourceView(file.id)}
          aria-label={sourceView ? "Show preview" : "Show source"}
          title={sourceView ? "Preview" : "Source"}
          className={BAR_BUTTON}
        >
          {sourceView ? <EyeIcon className="size-3.5" /> : <CodeXmlIcon className="size-3.5" />}
        </button>
      ) : null}
      <PreviewPinButton file={file} />
      {!editing ? (
        <button
          type="button"
          onClick={() => startEditing(file.id)}
          aria-label="Edit"
          title="Edit"
          data-testid="bot-doc-edit"
          className={BAR_BUTTON}
        >
          <PencilIcon className="size-3.5" />
        </button>
      ) : null}
      <button
        type="button"
        onClick={copy}
        aria-label="Copy"
        title={copied ? "Copied" : "Copy"}
        className={BAR_BUTTON}
      >
        {copied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
      </button>
      <button
        type="button"
        onClick={() =>
          downloadText(
            botDocDownloadName(file.name, meta),
            DOWNLOAD_MIME[meta.docKind],
            file.content,
          )
        }
        aria-label="Download"
        title="Download"
        className={BAR_BUTTON}
      >
        <DownloadIcon className="size-3.5" />
      </button>
    </div>
  );
}

// ── The editor (documents, pages, code) ──────────────────────────────────────

const noop = () => {};

function SourceEditor(props: {
  readonly textareaRef: RefObject<HTMLTextAreaElement | null>;
  readonly initial: string;
  readonly label: string;
  readonly onChange?: (text: string) => void;
}) {
  return (
    <textarea
      ref={props.textareaRef}
      defaultValue={props.initial}
      spellCheck={false}
      aria-label={props.label}
      onChange={props.onChange ? (event) => props.onChange?.(event.target.value) : undefined}
      className="h-full w-full resize-none border-0 bg-transparent p-4 font-mono text-xs leading-relaxed text-foreground outline-none"
    />
  );
}

export function BotDocEditableBody({ file }: { file: PreviewFile }) {
  const { cancelEditing } = usePreviewPane();
  const save = useSaveBotDoc();
  const editorRef = useRef<MarkdownDocumentEditorHandle | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [saving, setSaving] = useState(false);
  // A page edits as source; Preview shows what it will look like.
  const [htmlPreview, setHtmlPreview] = useState(false);
  const [htmlDraft, setHtmlDraft] = useState(file.content);
  const docKind = file.botDoc?.docKind ?? "code";

  const handleSave = async () => {
    const content =
      docKind === "markdown"
        ? (editorRef.current?.read() ?? file.content)
        : docKind === "html"
          ? htmlDraft
          : (textareaRef.current?.value ?? file.content);
    setSaving(true);
    try {
      await save(file, content);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="bot-doc-editor">
      <div className="flex shrink-0 items-center justify-end gap-2 border-b border-border bg-card px-3 py-2">
        {docKind === "html" ? (
          <div className="me-auto flex items-center gap-0.5 rounded-md border border-border p-0.5 text-xs">
            {(["Source", "Preview"] as const).map((label) => {
              const active = (label === "Preview") === htmlPreview;
              return (
                <button
                  key={label}
                  type="button"
                  onClick={() => setHtmlPreview(label === "Preview")}
                  aria-pressed={active}
                  className={
                    active
                      ? "cursor-pointer rounded px-2 py-0.5 bg-muted text-foreground"
                      : "cursor-pointer rounded px-2 py-0.5 text-muted-foreground hover:text-foreground"
                  }
                >
                  {label}
                </button>
              );
            })}
          </div>
        ) : (
          <span className="me-auto text-xs text-muted-foreground">
            {docKind === "markdown" ? "Click text to change" : "Source"}
          </span>
        )}
        <Button size="sm" variant="outline" onClick={cancelEditing} disabled={saving}>
          Cancel
        </Button>
        <Button size="sm" onClick={() => void handleSave()} disabled={saving}>
          {saving ? <Loader2Icon className="mr-1.5 size-3.5 animate-spin" /> : null}
          Save
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {docKind === "markdown" ? (
          <MarkdownDocumentEditor
            ref={editorRef}
            markdown={file.content}
            onInput={noop}
            label={`Contents of ${file.name}`}
            className="px-5 py-4 focus:outline-none"
          />
        ) : docKind === "html" ? (
          htmlPreview ? (
            <iframe
              title={file.name}
              srcDoc={htmlDraft}
              sandbox=""
              className="h-full w-full border-0 bg-white"
            />
          ) : (
            <SourceEditor
              textareaRef={textareaRef}
              initial={htmlDraft}
              label={`Source of ${file.name}`}
              onChange={setHtmlDraft}
            />
          )
        ) : (
          <SourceEditor
            textareaRef={textareaRef}
            initial={file.content}
            label={`Contents of ${file.name}`}
          />
        )}
      </div>
    </div>
  );
}
