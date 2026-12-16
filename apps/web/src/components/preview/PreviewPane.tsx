import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  BracesIcon,
  CheckIcon,
  ChevronRightIcon,
  CodeXmlIcon,
  CopyIcon,
  DownloadIcon,
  ExternalLinkIcon,
  EyeIcon,
  FileCode2Icon,
  FileIcon,
  FileSpreadsheetIcon,
  FileTextIcon,
  WorkflowIcon,
  FolderIcon,
  GlobeIcon,
  ImageIcon,
  MonitorIcon,
  Loader2Icon,
  ChevronDownIcon,
  ExpandIcon,
  Maximize2Icon,
  Minimize2Icon,
  PanelLeftOpenIcon,
  PencilIcon,
  PinIcon,
  PlusIcon,
  PuzzleIcon,
  TableIcon,
  XIcon,
  AppWindowIcon,
  ArrowLeftIcon,
  ListTodoIcon,
} from "lucide-react";
import {
  Fragment,
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { EnvironmentId } from "@t3tools/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import * as XLSX from "xlsx";

import { extractCodeBlock } from "../chat/markdownCodeBlock";
import { MarkdownMermaidCodeBlock } from "../chat/MarkdownMermaidCodeBlock";
import { sanitizeDocumentHtml } from "../../lib/safeHtml";
import { useOpenApp } from "../../navigation/useOpenApp";
import { cn } from "../../lib/utils";
import { openUntrustedLinkExternally, toExternalHttpUrl } from "../../lib/externalLinks";
import { openInPreferredEditor } from "../../editorPreferences";
import { readEnvironmentApi } from "../../environmentApi";
import { usePrimaryEnvironmentId } from "../../environments/primary";
import { getPrimaryEnvironmentConnection } from "../../environments/runtime";
import { subscribeShellEvents } from "../../environments/runtime/shellEventBus";
import { readLocalApi } from "../../localApi";
import { useStore } from "../../store";
import {
  MarkdownDocumentEditor,
  type MarkdownDocumentEditorHandle,
} from "../files/openers/MarkdownDocumentEditor";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { ScrollArea } from "../ui/scroll-area";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipProvider, TooltipTrigger } from "../ui/tooltip";
import {
  detectFileKind,
  DUAL_VIEW_KINDS,
  isAppTab,
  isBotDocTab,
  isBrowserTab,
  isFilesTab,
  isLiveBrowserTab,
  isPluginPanelTab,
  isTasksTab,
  makeFilesTabFile,
  pluginIdFromPanelFile,
  type PreviewFile,
  type PreviewFileKind,
  usePreviewPane,
} from "./PreviewPaneContext";
import {
  PREVIEW_TAB_SCOPES,
  SCOPE_LABEL,
  SCOPE_MENU_LABEL,
  type PreviewTabScope,
} from "./previewTabScopes";
import {
  attachPanelPortHost,
  createPanelBridge,
  createPanelSendConfirmer,
  shellEventToPanelEvent,
} from "./panelBridge";
import { usePluginPanelSignedUrl } from "./pluginPanelUrl";
import { PluginPanelChat, PluginPanelSplit, usePluginPanels } from "./PluginPanelChat";
import { AppFrame } from "../apps/AppFrame";
import { ComputerAppFrame } from "../apps/ComputerAppFrame";
import { useBotReviewPanelStore } from "../../uno2/botReviewPanelStore";
import { usePanelCornerSlotStore } from "../../uno2/panelCornerSlot";
import { BotSharedBoardPanel } from "../uno2/BotSharedBoardPanel";
import { useIsNotetakerAddress } from "../apps/appConnectBridge";
import { isComputerLocalUrl } from "@t3tools/shared/portPreview";
import { LiveBrowserView } from "./LiveBrowserView";
import { TasksTabBody, TasksTabName } from "./TasksTabBody";
import { PanelFilesTab } from "../files/PanelFilesTab";
import { usePanelFilesStore } from "../files/filesPanelTab";
import { PanelLauncher } from "./PanelLauncher";
import { PanelTabStrip } from "./PanelTabStrip";
import { PreviewPinButton } from "./PreviewPinButton";
import { FileOpenShareButton } from "./FileShareMenu";
import { useCurrentProjectName } from "./usePanelChats";
import { CHAT_DOCK_INSET_VAR } from "../chat/chatDock.logic";
import { useFeatureFlag } from "../../hooks/useFeatureFlags";
import { BrowserViews } from "./BrowserPane";
import { useSidebar } from "../ui/sidebar";
import { CodeFileView } from "./CodeFileView";
import { HtmlFileFrame } from "./HtmlFileFrame";
import { MemoizedScrollArea, useScrollMemoryRef } from "./previewScrollArea";
import { BotDocEditableBody, BotDocPathBar } from "./BotDocPreview";
import { TableEditableBody } from "./TableEditor";
import {
  parseDelimitedRows,
  type PreviewDownloadSource,
  previewDownloadSource,
  canEditFile,
  KIND_EDITABLE,
  resolveWriteTarget,
  spreadsheetColumnLabel,
} from "./previewFileUtils";
import { readFileBytes } from "../files/filesApi";

const KIND_ICON: Record<PreviewFileKind, typeof FileIcon> = {
  md: FileTextIcon,
  mermaid: WorkflowIcon,
  html: FileCode2Icon,
  pdf: FileIcon,
  xlsx: FileSpreadsheetIcon,
  docx: FileTextIcon,
  csv: TableIcon,
  json: BracesIcon,
  image: ImageIcon,
  svg: ImageIcon,
  text: FileCode2Icon,
  browser: GlobeIcon,
  "live-browser": MonitorIcon,
  "plugin-panel": PuzzleIcon,
  app: AppWindowIcon,
  tasks: ListTodoIcon,
  files: FolderIcon,
  unknown: FileIcon,
};

const KIND_LABEL: Record<PreviewFileKind, string> = {
  md: "Markdown",
  mermaid: "Diagram",
  html: "HTML",
  pdf: "PDF",
  xlsx: "Spreadsheet",
  docx: "Word",
  csv: "Table",
  json: "JSON",
  image: "Image",
  svg: "SVG",
  text: "Text",
  browser: "Browser",
  "live-browser": "Computer browser",
  "plugin-panel": "Plugin panel",
  app: "App",
  tasks: "Tasks",
  files: "Files",
  unknown: "File",
};

/**
 * Значок уровня вкладки. У вкладок чата значка нет: это уровень по умолчанию, и
 * иконка на каждой вкладке была бы шумом — подсвечиваем только то, что живёт
 * дольше треда. (Ряд вкладок 0.0.137 — без флага `panelTabGroups`.)
 */
const SCOPE_ICON: Record<PreviewTabScope, typeof FileIcon | null> = {
  chat: null,
  project: FolderIcon,
  global: PinIcon,
};

const PREVIEW_WIDTH_STORAGE_KEY = "preview_pane_width";
const DEFAULT_PREVIEW_WIDTH = 24 * 16;
const MIN_PREVIEW_WIDTH = 22 * 16;
const SPREADSHEET_MAX_ROWS = 500;
const SPREADSHEET_MAX_COLS = 80;

function readStoredWidth(): number {
  if (typeof window === "undefined") return DEFAULT_PREVIEW_WIDTH;
  const raw = window.localStorage.getItem(PREVIEW_WIDTH_STORAGE_KEY);
  if (!raw) return DEFAULT_PREVIEW_WIDTH;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : DEFAULT_PREVIEW_WIDTH;
}

function resolveRelativeFilePath(baseAbsolutePath: string, href: string): string | null {
  const parentMatch = baseAbsolutePath.match(/^(.*)[\\/][^\\/]+$/);
  if (!parentMatch) return null;
  const baseDir = parentMatch[1] ?? "";
  const cleanHref = href.split(/[?#]/)[0] ?? "";
  if (!cleanHref) return null;
  const segments = `${baseDir}/${cleanHref}`.split(/[\\/]+/);
  const resolved: string[] = [];
  for (const seg of segments) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      resolved.pop();
      continue;
    }
    resolved.push(seg);
  }
  if (resolved.length === 0) return null;
  return (baseAbsolutePath.startsWith("/") ? "/" : "") + resolved.join("/");
}

/**
 * A link from a previewed document: http(s) opens in the system browser,
 * anything else (file:, javascript:, custom schemes) is inert. The app
 * window is never navigated.
 */
function UntrustedExternalLink({
  href,
  children,
}: {
  href?: string | undefined;
  children: ReactNode;
}) {
  const safeUrl = toExternalHttpUrl(href);
  return (
    <a
      href={safeUrl ?? undefined}
      title={safeUrl ? undefined : href}
      onClick={(event) => {
        event.preventDefault();
        openUntrustedLinkExternally(safeUrl);
      }}
    >
      {children}
    </a>
  );
}

const MermaidViewer = lazy(() => import("../files/MermaidViewer"));

function MermaidBody({ file, content }: { file: PreviewFile; content: string }) {
  return (
    <Suspense fallback={<div className="h-full w-full bg-background" />}>
      <MermaidViewer key={`${file.id}:${content.length}`} text={content} />
    </Suspense>
  );
}

function MarkdownBody({ file, content }: { file: PreviewFile; content: string }) {
  const { openFile, currentChatEnvironmentId } = usePreviewPane();
  const fileEnv = file.environmentId ?? currentChatEnvironmentId ?? null;

  const components = useMemo<Components>(
    () => ({
      pre({ node: _node, children, ...rest }) {
        const block = extractCodeBlock(children);
        if (!block?.className?.split(/\s+/).includes("language-mermaid")) {
          return <pre {...rest}>{children}</pre>;
        }
        return (
          <div className="relative [&>button]:absolute [&>button]:top-2 [&>button]:right-2">
            <MarkdownMermaidCodeBlock code={block.code} isStreaming={false}>
              <pre {...rest}>{children}</pre>
            </MarkdownMermaidCodeBlock>
          </div>
        );
      },
      a({ href, children, ...rest }) {
        const isExternal = !!href && /^[a-z][a-z0-9+.-]*:/i.test(href);
        const isAnchor = !!href && href.startsWith("#");
        if (isExternal)
          return <UntrustedExternalLink href={href}>{children}</UntrustedExternalLink>;
        if (!href || isAnchor) {
          return (
            <a href={href} {...rest}>
              {children}
            </a>
          );
        }
        const handleClick = (event: React.MouseEvent<HTMLAnchorElement>) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          if (!file.path) return;
          const absolute = resolveRelativeFilePath(file.path, href);
          if (!absolute) return;
          event.preventDefault();
          const name = absolute.split(/[\\/]/).pop() ?? absolute;
          openFile({
            id: absolute,
            name,
            kind: detectFileKind(name),
            content: "",
            path: absolute,
            ...(fileEnv ? { environmentId: fileEnv } : {}),
            ...(file.projectCwd ? { projectCwd: file.projectCwd } : {}),
          });
        };
        return (
          <a href={href} onClick={handleClick} {...rest}>
            {children}
          </a>
        );
      },
    }),
    [file.path, file.projectCwd, fileEnv, openFile],
  );

  return (
    <div className="preview-markdown px-5 py-4">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {content}
      </ReactMarkdown>
    </div>
  );
}

const HTML_EDIT_INJECT_ATTR = "data-preview-edit-inject";

const HTML_PREVIEW_STYLE_TAG = `<style ${HTML_EDIT_INJECT_ATTR}>html,body{overflow:auto !important;margin:0;}body{min-width:max-content;}</style>`;

function wrapHtmlForPreview(content: string): string {
  if (/<head[^>]*>/i.test(content)) {
    return content.replace(/<head[^>]*>/i, (match) => `${match}${HTML_PREVIEW_STYLE_TAG}`);
  }
  if (/<html[^>]*>/i.test(content)) {
    return content.replace(
      /<html[^>]*>/i,
      (match) => `${match}<head>${HTML_PREVIEW_STYLE_TAG}</head>`,
    );
  }
  return HTML_PREVIEW_STYLE_TAG + content;
}

const HTML_EDIT_MARKED_ATTR = "data-preview-edit-marked";

function setupEditableHtmlFrame(iframe: HTMLIFrameElement): void {
  const doc = iframe.contentDocument;
  if (!doc || !doc.body) return;
  if (doc.body.hasAttribute(HTML_EDIT_MARKED_ATTR)) return;
  doc.body.setAttribute(HTML_EDIT_MARKED_ATTR, "");
  const style = doc.createElement("style");
  style.setAttribute(HTML_EDIT_INJECT_ATTR, "");
  style.textContent =
    "[contenteditable]:focus{outline:1px dashed rgba(99,102,241,.6);outline-offset:-1px;}";
  doc.head.appendChild(style);

  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  const seen = new Set<Element>();
  let node: Node | null = walker.nextNode();
  while (node) {
    if ((node.textContent ?? "").trim()) {
      const parent = node.parentElement;
      if (
        parent &&
        !seen.has(parent) &&
        parent.tagName !== "SCRIPT" &&
        parent.tagName !== "STYLE" &&
        !parent.hasAttribute("contenteditable")
      ) {
        seen.add(parent);
        parent.setAttribute("contenteditable", "plaintext-only");
        parent.setAttribute(HTML_EDIT_MARKED_ATTR, "");
      }
    }
    node = walker.nextNode();
  }
}

function extractEditedHtml(doc: Document): string {
  doc.querySelectorAll(`[${HTML_EDIT_MARKED_ATTR}]`).forEach((el) => {
    el.removeAttribute("contenteditable");
    el.removeAttribute(HTML_EDIT_MARKED_ATTR);
  });
  doc.querySelectorAll(`[${HTML_EDIT_INJECT_ATTR}]`).forEach((node) => node.remove());
  const doctype = doc.doctype ? `<!DOCTYPE ${doc.doctype.name}>\n` : "";
  return doctype + doc.documentElement.outerHTML;
}

function HtmlBody({ file }: { file: PreviewFile }) {
  const src = file.blobUrl;
  if (src) {
    return <iframe title={file.name} src={src} sandbox="" className="h-full w-full border-0" />;
  }
  return (
    <iframe
      title={file.name}
      srcDoc={wrapHtmlForPreview(file.content)}
      sandbox=""
      className="h-full w-full border-0"
    />
  );
}

function openFileInEditor(path: string) {
  const api = readLocalApi();
  if (!api) {
    toastManager.add({ type: "error", title: "Open in editor is unavailable" });
    return;
  }
  void openInPreferredEditor(api, path).catch((error) => {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: "Unable to open file",
        description: error instanceof Error ? error.message : "An error occurred.",
      }),
    );
  });
}

function MetadataPlaceholder({ file, label }: { file: PreviewFile; label: string }) {
  const Icon = KIND_ICON[file.kind];
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
      <div className="rounded-lg bg-muted p-3 text-muted-foreground">
        <Icon className="size-8" />
      </div>
      <div className="text-sm font-medium">{file.name}</div>
      {file.path ? (
        <div className="max-w-full truncate font-mono text-xs text-muted-foreground">
          {file.path}
        </div>
      ) : null}
      <div className="text-xs text-muted-foreground">{label}</div>
      {file.path ? (
        <Button size="sm" variant="outline" onClick={() => openFileInEditor(file.path!)}>
          Open in editor
        </Button>
      ) : null}
      {file.blobUrl ? (
        <Button
          size="sm"
          variant="outline"
          render={<a href={file.blobUrl} target="_blank" rel="noreferrer" download={file.name} />}
        >
          Open in another app
        </Button>
      ) : null}
    </div>
  );
}

function base64ToBlob(base64: string, mimeType: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
}

function base64ToBlobUrl(base64: string, mimeType: string): string {
  return URL.createObjectURL(base64ToBlob(base64, mimeType));
}

/**
 * The bytes behind a tab's Download button. A file of a computer comes over
 * the Files raw route (streamed, any size up to what Files serves, falling
 * back to the socket reader); a picture pinned from a chat from its blob.
 */
async function resolveDownloadBlob(source: PreviewDownloadSource): Promise<Blob> {
  switch (source.kind) {
    case "computer":
      return new Blob([await readFileBytes(source.environmentId, source.path)]);
    case "blob":
      return (await fetch(source.blobUrl)).blob();
    case "content":
      return new Blob([source.content], { type: "text/plain;charset=utf-8" });
  }
}

/**
 * Save the tab's file in the person's downloads: a plain `<a download>` —
 * the browser's download bar on the web; in the desktop app Electron's own
 * download handling (no will-download hook: it asks where to save).
 */
async function downloadPreviewFile(
  file: PreviewFile,
  source: PreviewDownloadSource,
): Promise<void> {
  try {
    const blob = await resolveDownloadBlob(source);
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = file.name;
    anchor.rel = "noopener";
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (error) {
    toastManager.add({
      type: "error",
      title: "Couldn't download the file",
      description: error instanceof Error ? error.message : undefined,
    });
  }
}

const CSV_MAX_ROWS = 500;

function keyedCsvEntries<T extends ReadonlyArray<string>>(entries: ReadonlyArray<T>) {
  const seen = new Map<string, number>();
  return entries.map((entry) => {
    const signature = entry.join("\u0000");
    const count = seen.get(signature) ?? 0;
    seen.set(signature, count + 1);
    return {
      key: count === 0 ? signature : `${signature}\u0000${count}`,
      entry,
    };
  });
}

function CsvBody({ file, content }: { file: PreviewFile; content: string }) {
  const ext = file.name.toLowerCase().split(".").pop() ?? "";
  const delimiter = ext === "tsv" ? "\t" : ",";
  const rows = useMemo(() => parseDelimitedRows(content, delimiter), [content, delimiter]);
  if (rows.length === 0) {
    return <MetadataPlaceholder file={file} label="Empty table" />;
  }
  const header = rows[0]!;
  const columns = useMemo(
    () =>
      keyedCsvEntries([header]).flatMap(({ entry }) =>
        entry.map((cell, columnIndex) => ({
          key: `${cell}\u0000${columnIndex}`,
          label: cell,
          columnIndex,
        })),
      ),
    [header],
  );
  const body = rows.slice(1, CSV_MAX_ROWS + 1);
  const bodyRows = keyedCsvEntries(body);
  const truncated = rows.length - 1 > CSV_MAX_ROWS;
  return (
    <MemoizedScrollArea fileId={file.id} className="h-full">
      <div className="p-3 text-xs">
        <table className="w-full border-collapse">
          <thead>
            <tr className="bg-muted">
              {columns.map((column) => (
                <th
                  key={column.key}
                  className="border border-border px-2 py-1.5 text-left font-medium text-foreground"
                >
                  {column.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {bodyRows.map(({ key, entry }) => (
              <tr key={key} className="hover:bg-muted/50">
                {columns.map((column) => (
                  <td
                    key={column.key}
                    className="border border-border px-2 py-1 align-top text-muted-foreground"
                  >
                    {entry[column.columnIndex] ?? ""}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {truncated ? (
          <div className="mt-2 text-center text-[10px] text-muted-foreground">
            Showing the first {CSV_MAX_ROWS} of {rows.length - 1} rows.
          </div>
        ) : null}
      </div>
    </MemoizedScrollArea>
  );
}

function JsonBody({ file, content }: { file: PreviewFile; content: string }) {
  const formatted = useMemo(() => {
    try {
      return JSON.stringify(JSON.parse(content), null, 2);
    } catch {
      return content;
    }
  }, [content]);
  return <CodeFileView fileId={file.id} fileName={file.name} content={formatted} language="json" />;
}

/** Язык исходника для форматов с двойным представлением (превью ↔ код). */
const SOURCE_VIEW_LANGUAGE: Partial<Record<PreviewFileKind, string>> = {
  md: "md",
  mermaid: "text",
  html: "html",
  svg: "xml",
  csv: "csv",
  json: "json",
};

function decodeBase64Utf8(base64: string): string | null {
  try {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

function SourceCodeBody({ file, content }: { file: PreviewFile; content: string }) {
  return (
    <CodeFileView
      fileId={`${file.id}#source`}
      fileName={file.name}
      content={content}
      language={SOURCE_VIEW_LANGUAGE[file.kind]}
    />
  );
}

function SvgBody({
  file,
  content,
  blobUrl,
}: {
  file: PreviewFile;
  content?: string;
  blobUrl?: string;
}) {
  // sandbox="" блокирует JS внутри SVG (XSS-risk), srcDoc показывает как картинку.
  if (blobUrl) {
    return (
      <iframe
        title={file.name}
        src={blobUrl}
        sandbox=""
        className="h-full w-full border-0 bg-white"
      />
    );
  }
  if (content) {
    return (
      <iframe
        title={file.name}
        srcDoc={content}
        sandbox=""
        className="h-full w-full border-0 bg-white"
      />
    );
  }
  return <MetadataPlaceholder file={file} label="SVG content unavailable" />;
}

function DocxBody({ file, base64 }: { file: PreviewFile; base64: string }) {
  const { data, isPending, error } = useQuery({
    queryKey: ["docxPreview", file.id, base64.length],
    queryFn: async () => {
      const mammoth = await import("mammoth/mammoth.browser");
      const binary = atob(base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      const result = await mammoth.convertToHtml({ arrayBuffer: bytes.buffer });
      // mammoth passes hyperlink targets through verbatim (a `javascript:`
      // link runs in the app's origin on click), so sanitize before render.
      return sanitizeDocumentHtml(result.value);
    },
    staleTime: Infinity,
  });

  if (isPending) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
        <Loader2Icon className="mr-2 size-4 animate-spin" />
        Converting document...
      </div>
    );
  }
  if (error || !data) {
    return (
      <MetadataPlaceholder
        file={file}
        label={error instanceof Error ? error.message : "Couldn't read the .docx file"}
      />
    );
  }
  return (
    <MemoizedScrollArea fileId={file.id} className="h-full">
      <div
        className="preview-markdown px-5 py-4"
        // HTML прошёл sanitizeDocumentHtml (DOMPurify): без скриптов, on*-обработчиков
        // и javascript:/data:-ссылок; внешние ссылки открываются в системном браузере.
        dangerouslySetInnerHTML={{ __html: data }}
      />
    </MemoizedScrollArea>
  );
}

interface SpreadsheetSheetPreview {
  name: string;
  rows: Array<{
    key: string;
    number: number;
    cells: string[];
  }>;
  totalRows: number;
  totalCols: number;
  renderedCols: number;
}

interface SpreadsheetPreview {
  sheets: SpreadsheetSheetPreview[];
}

function spreadsheetCellText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toLocaleString();
  return String(value);
}

function sheetDimensions(sheet: XLSX.WorkSheet, fallbackRows: number, fallbackCols: number) {
  const ref = sheet["!ref"];
  if (!ref) {
    return { totalRows: fallbackRows, totalCols: fallbackCols };
  }
  const range = XLSX.utils.decode_range(ref);
  return {
    totalRows: Math.max(fallbackRows, range.e.r - range.s.r + 1),
    totalCols: Math.max(fallbackCols, range.e.c - range.s.c + 1),
  };
}

function parseSpreadsheetPreview(content: string): SpreadsheetPreview {
  const workbook = XLSX.read(content, {
    type: "base64",
    cellDates: true,
    sheetRows: SPREADSHEET_MAX_ROWS + 1,
  });
  const sheets = workbook.SheetNames.map((name) => {
    const sheet = workbook.Sheets[name];
    if (!sheet) return null;
    const rawRows = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
      header: 1,
      raw: false,
      defval: "",
      blankrows: false,
    });
    const fallbackCols = rawRows.reduce((max, row) => Math.max(max, row.length), 0);
    const dimensions = sheetDimensions(sheet, rawRows.length, fallbackCols);
    const renderedCols = Math.min(
      SPREADSHEET_MAX_COLS,
      Math.max(1, Math.min(dimensions.totalCols, fallbackCols || dimensions.totalCols)),
    );
    const rows = rawRows.slice(0, SPREADSHEET_MAX_ROWS).map((row, index) => ({
      key: `${name}:${index + 1}`,
      number: index + 1,
      cells: Array.from({ length: renderedCols }, (_, cellIndex) =>
        spreadsheetCellText(row[cellIndex]),
      ),
    }));
    return {
      name,
      rows,
      renderedCols,
      totalRows: dimensions.totalRows,
      totalCols: dimensions.totalCols,
    } satisfies SpreadsheetSheetPreview;
  }).filter((sheet): sheet is SpreadsheetSheetPreview => sheet !== null);

  return { sheets };
}

function SpreadsheetBody({
  file,
  content,
  sourceTruncated,
}: {
  file: PreviewFile;
  content: string;
  sourceTruncated?: boolean | undefined;
}) {
  const parsed = useMemo(() => {
    try {
      return { preview: parseSpreadsheetPreview(content), error: null };
    } catch (error) {
      return {
        preview: null,
        error: error instanceof Error ? error.message : "Couldn't read the Excel file",
      };
    }
  }, [content]);
  const tableScrollRef = useScrollMemoryRef<HTMLDivElement>(file.id);
  const [activeSheet, setActiveSheet] = useState<string | null>(null);
  const sheets = parsed.preview?.sheets ?? [];
  const selectedSheet = sheets.find((sheet) => sheet.name === activeSheet) ?? sheets[0];

  if (parsed.error) {
    return <MetadataPlaceholder file={file} label={parsed.error} />;
  }
  if (!selectedSheet) {
    return <MetadataPlaceholder file={file} label="No sheets to preview" />;
  }

  const rowCount = selectedSheet.rows.length;
  const truncatedRows = selectedSheet.totalRows > rowCount;
  const truncatedCols = selectedSheet.totalCols > selectedSheet.renderedCols;

  return (
    <div className="flex h-full flex-col bg-background">
      {sheets.length > 1 ? (
        <div className="scrollbar-hide flex shrink-0 gap-1 overflow-x-auto border-b border-border bg-card px-2 py-1">
          {sheets.map((sheet) => (
            <button
              key={sheet.name}
              type="button"
              onClick={() => setActiveSheet(sheet.name)}
              className={cn(
                "h-7 shrink-0 rounded px-2 text-xs",
                sheet.name === selectedSheet.name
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
      {rowCount === 0 ? (
        <div className="min-h-0 flex-1">
          <MetadataPlaceholder file={file} label="Empty sheet" />
        </div>
      ) : (
        <div ref={tableScrollRef} className="min-h-0 flex-1 overflow-auto">
          <table className="min-w-full border-separate border-spacing-0 text-xs">
            <thead>
              <tr>
                <th className="sticky left-0 top-0 z-20 h-7 min-w-10 border-b border-r border-border bg-muted px-2 text-muted-foreground" />
                {Array.from({ length: selectedSheet.renderedCols }, (_, index) => {
                  const label = spreadsheetColumnLabel(index);
                  return (
                    <th
                      key={label}
                      className="sticky top-0 z-10 h-7 min-w-24 border-b border-r border-border bg-muted px-2 text-left font-medium text-muted-foreground"
                    >
                      {label}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {selectedSheet.rows.map((row) => (
                <tr key={row.key} className="hover:bg-muted/40">
                  <th className="sticky left-0 z-10 h-7 min-w-10 border-b border-r border-border bg-muted px-2 text-right font-medium text-muted-foreground">
                    {row.number}
                  </th>
                  {Array.from({ length: selectedSheet.renderedCols }, (_, colIndex) => {
                    const columnLabel = spreadsheetColumnLabel(colIndex);
                    return (
                      <td
                        key={`${row.key}:${columnLabel}`}
                        className="max-w-80 border-b border-r border-border px-2 py-1 align-top text-foreground"
                        title={row.cells[colIndex] ?? ""}
                      >
                        <span className="line-clamp-3 whitespace-pre-wrap break-words">
                          {row.cells[colIndex] ?? ""}
                        </span>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {rowCount > 0 && (sourceTruncated || truncatedRows || truncatedCols) ? (
        <div className="shrink-0 border-t border-border bg-card px-3 py-2 text-[11px] text-muted-foreground">
          {sourceTruncated ? "The file was cut off while reading. " : null}
          {truncatedRows
            ? `Showing the first ${rowCount} of ${selectedSheet.totalRows} rows. `
            : null}
          {truncatedCols
            ? `Showing the first ${selectedSheet.renderedCols} of ${selectedSheet.totalCols} columns.`
            : null}
        </div>
      ) : null}
    </div>
  );
}

interface LoadedFileData {
  content: string;
  encoding: "utf8" | "base64";
  mimeType?: string | undefined;
  blobUrl?: string | undefined;
  size?: number | undefined;
  truncated?: boolean | undefined;
}

function renderLoadedBody(file: PreviewFile, data: LoadedFileData, sourceView: boolean) {
  if (sourceView && DUAL_VIEW_KINDS.has(file.kind)) {
    const sourceText = data.encoding === "utf8" ? data.content : decodeBase64Utf8(data.content);
    if (sourceText !== null) {
      return <SourceCodeBody file={file} content={sourceText} />;
    }
  }

  if (data.encoding === "utf8") {
    if (file.kind === "md") {
      return (
        <MemoizedScrollArea fileId={file.id} className="h-full">
          <MarkdownBody file={file} content={data.content} />
        </MemoizedScrollArea>
      );
    }
    if (file.kind === "mermaid") {
      return <MermaidBody file={file} content={data.content} />;
    }
    if (file.kind === "html") {
      return (
        <HtmlFileFrame
          name={file.name}
          environmentId={file.environmentId}
          path={file.path}
          content={data.content}
          fallbackSrcDoc={wrapHtmlForPreview(data.content)}
        />
      );
    }
    if (file.kind === "csv") {
      return <CsvBody file={file} content={data.content} />;
    }
    if (file.kind === "json") {
      return <JsonBody file={file} content={data.content} />;
    }
    if (file.kind === "text" || file.kind === "unknown") {
      return <CodeFileView fileId={file.id} fileName={file.name} content={data.content} />;
    }
    if (file.kind === "svg") {
      return <SvgBody file={file} content={data.content} />;
    }
  }

  if (data.encoding === "base64" && data.blobUrl) {
    if (file.kind === "xlsx") {
      return (
        <SpreadsheetBody file={file} content={data.content} sourceTruncated={data.truncated} />
      );
    }
    if (file.kind === "docx") {
      return <DocxBody file={file} base64={data.content} />;
    }
    if (file.kind === "svg") {
      return <SvgBody file={file} blobUrl={data.blobUrl} />;
    }
    if (file.kind === "pdf") {
      return <iframe title={file.name} src={data.blobUrl} className="h-full w-full border-0" />;
    }
    if (file.kind === "html") {
      return (
        <iframe
          title={file.name}
          src={data.blobUrl}
          sandbox=""
          className="h-full w-full border-0"
        />
      );
    }
    if (file.kind === "image") {
      return (
        <ScrollArea className="h-full">
          <div className="flex h-full items-center justify-center p-4">
            <img
              src={data.blobUrl}
              alt={file.name}
              className="max-h-full max-w-full object-contain"
            />
          </div>
        </ScrollArea>
      );
    }
  }

  return <MetadataPlaceholder file={file} label="This format isn't supported yet" />;
}

/**
 * Подписка на изменения файла на диске: пока превью открыто, сервер шлёт
 * события fs.watch и кэш чтения инвалидируется — превью всегда свежее.
 */
function useFileWatchInvalidation(
  environmentId: EnvironmentId | undefined,
  path: string | undefined,
) {
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!path || !environmentId) return;
    const api = readEnvironmentApi(environmentId);
    if (!api) return;
    const invalidate = () => {
      void queryClient.invalidateQueries({ queryKey: ["previewReadFile", environmentId, path] });
    };
    return api.filesystem.watchFile({ path }, invalidate, { onResubscribe: invalidate });
  }, [environmentId, path, queryClient]);
}

function LoadedBody({ file, sourceView }: { file: PreviewFile; sourceView: boolean }) {
  const path = file.path;
  const environmentId = file.environmentId;
  const queryClient = useQueryClient();
  const turnDiffSummaryByThreadId = useStore((s) =>
    environmentId ? s.environmentStateById[environmentId]?.turnDiffSummaryByThreadId : undefined,
  );

  useFileWatchInvalidation(environmentId, path);

  const { data, isPending, isError, error } = useQuery({
    queryKey: ["previewReadFile", environmentId, path],
    queryFn: async () => {
      if (!path || !environmentId) return null;
      const api = readEnvironmentApi(environmentId);
      if (!api) throw new Error("Computer unavailable");
      return api.filesystem.readFile({ path });
    },
    enabled: Boolean(path && environmentId),
    staleTime: 30_000,
  });

  useEffect(() => {
    if (!path || !environmentId) return;
    queryClient.invalidateQueries({ queryKey: ["previewReadFile", environmentId, path] });
  }, [turnDiffSummaryByThreadId, environmentId, path, queryClient]);

  const blobUrl = useMemo(() => {
    if (!data || data.encoding !== "base64") return undefined;
    // A "PDF" is always rendered as a PDF: a file named .pdf whose bytes or
    // reported type say HTML must never run as a page in the app's origin.
    // (No sandbox attribute on the PDF frame: Chromium refuses to show its
    // PDF viewer inside sandboxed frames.)
    const mime =
      file.kind === "pdf" ? "application/pdf" : (data.mimeType ?? "application/octet-stream");
    return base64ToBlobUrl(data.content, mime);
  }, [data, file.kind]);

  useEffect(() => {
    return () => {
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, [blobUrl]);

  if (isPending) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
        <Loader2Icon className="mr-2 size-4 animate-spin" />
        Loading file...
      </div>
    );
  }
  if (isError) {
    return (
      <MetadataPlaceholder
        file={file}
        label={error instanceof Error ? error.message : "Couldn't read the file"}
      />
    );
  }
  if (!data) {
    return <MetadataPlaceholder file={file} label="No data" />;
  }

  return renderLoadedBody(file, { ...data, ...(blobUrl ? { blobUrl } : {}) }, sourceView);
}

/** The panel's editor has no "unsaved" mark: Save writes what the document reads now. */
const noop = () => {};

function EditableBody({
  file,
  effectiveEnvironmentId,
}: {
  file: PreviewFile;
  effectiveEnvironmentId: EnvironmentId;
}) {
  const { applyEditedContent, cancelEditing } = usePreviewPane();
  const queryClient = useQueryClient();
  const editorRef = useRef<MarkdownDocumentEditorHandle | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [saving, setSaving] = useState(false);

  const path = file.path;
  const hasInlineContent = Boolean(file.content);

  const {
    data: loaded,
    isPending,
    isError,
    error,
  } = useQuery({
    queryKey: ["previewReadFile", effectiveEnvironmentId, path],
    queryFn: async () => {
      if (!path) return null;
      const api = readEnvironmentApi(effectiveEnvironmentId);
      if (!api) throw new Error("Environment is unavailable");
      return api.filesystem.readFile({ path });
    },
    enabled: Boolean(path && !hasInlineContent),
    staleTime: 30_000,
  });

  const initialContent = useMemo(() => {
    if (hasInlineContent) return file.content;
    if (loaded && loaded.encoding === "utf8") return loaded.content;
    return null;
  }, [file.content, hasInlineContent, loaded]);

  const handleCancel = useCallback(() => {
    cancelEditing();
  }, [cancelEditing]);

  const handleSave = useCallback(async () => {
    const target = resolveWriteTarget(file);
    if (!path || !target) return;
    let newContent = "";
    if (file.kind === "md" && editorRef.current) {
      // Block by block: what the person didn't touch is saved as it was written.
      newContent = editorRef.current.read();
    } else if (file.kind === "html") {
      const doc = iframeRef.current?.contentDocument;
      if (!doc) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Failed to save file",
            description: "Editor iframe is not ready",
          }),
        );
        return;
      }
      newContent = extractEditedHtml(doc);
    } else if (file.kind === "text" && textareaRef.current) {
      newContent = textareaRef.current.value;
    } else {
      return;
    }
    setSaving(true);
    try {
      const api = readEnvironmentApi(effectiveEnvironmentId);
      if (!api) throw new Error("Environment is unavailable");
      await api.projects.writeFile({
        cwd: target.cwd,
        relativePath: target.relativePath,
        contents: newContent,
      });
      queryClient.setQueryData<LoadedFileData | null>(
        ["previewReadFile", effectiveEnvironmentId, path],
        (prev) => (prev ? { ...prev, content: newContent, encoding: "utf8" } : prev),
      );
      // Inline-контент обновляем только если он был: файлы, открытые по path,
      // должны продолжать читаться с диска (и обновляться по fs.watch).
      if (hasInlineContent) {
        applyEditedContent(file.id, newContent);
      } else {
        cancelEditing();
      }
      toastManager.add({ type: "success", title: "Saved", description: file.name });
    } catch (err) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Failed to save file",
          description: err instanceof Error ? err.message : "Error",
        }),
      );
    } finally {
      setSaving(false);
    }
  }, [
    applyEditedContent,
    cancelEditing,
    effectiveEnvironmentId,
    file,
    hasInlineContent,
    path,
    queryClient,
  ]);

  if (!hasInlineContent && isPending) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
        <Loader2Icon className="mr-2 size-4 animate-spin" />
        Loading file...
      </div>
    );
  }
  if (isError) {
    return (
      <MetadataPlaceholder
        file={file}
        label={error instanceof Error ? error.message : "Failed to read file"}
      />
    );
  }
  if (initialContent === null) {
    return <MetadataPlaceholder file={file} label="No content available to edit" />;
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center justify-end gap-2 border-b border-border bg-card px-3 py-2">
        <span className="mr-auto text-xs text-muted-foreground">
          {file.kind === "md"
            ? "Edit mode — click text to change"
            : file.kind === "html"
              ? "Edit mode — click text inside HTML to change"
              : "Edit mode — raw source"}
        </span>
        <Button size="sm" variant="outline" onClick={handleCancel} disabled={saving}>
          Cancel
        </Button>
        <Button size="sm" onClick={handleSave} disabled={saving}>
          {saving ? <Loader2Icon className="mr-1.5 size-3.5 animate-spin" /> : null}
          Save
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {file.kind === "md" ? (
          <MarkdownDocumentEditor
            ref={editorRef}
            markdown={initialContent}
            onInput={noop}
            label={`Contents of ${file.name}`}
            className="px-5 py-4 focus:outline-none focus:ring-1 focus:ring-primary/40"
          />
        ) : null}
        {file.kind === "html" ? (
          <iframe
            ref={iframeRef}
            title={file.name}
            srcDoc={wrapHtmlForPreview(initialContent)}
            sandbox="allow-same-origin"
            onLoad={(e) => setupEditableHtmlFrame(e.currentTarget)}
            className="h-full w-full border-0"
          />
        ) : null}
        {file.kind === "text" ? (
          <textarea
            ref={textareaRef}
            defaultValue={initialContent}
            spellCheck={false}
            className="h-full w-full resize-none border-0 bg-transparent p-3 font-mono text-xs outline-none"
          />
        ) : null}
      </div>
    </div>
  );
}

/** Абсолютный путь для `openFile` из панели: относительный резолвим от cwd проекта. */
function resolvePanelFilePath(rawPath: string, projectCwd: string | null): string {
  const trimmed = rawPath.trim();
  if (trimmed.length === 0) throw new Error("Path is empty");
  if (trimmed.split(/[\\/]/).includes("..")) throw new Error('Path can\'t contain ".."');
  if (trimmed.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(trimmed)) return trimmed;
  if (!projectCwd) throw new Error("Relative path needs an open project");
  return `${projectCwd.replace(/\/+$/, "")}/${trimmed.replace(/^\.\//, "")}`;
}

/**
 * Панель плагина: статические файлы демона в изолированном iframe.
 * `sandbox="allow-scripts"` БЕЗ `allow-same-origin` — origin документа
 * непрозрачный, поэтому у панели нет доступа ни к DOM приложения, ни к его
 * кукам и хранилищу. Сессию панель не несёт, поэтому все её запросы идут по
 * подписанному URL с токеном в пути (`pluginPanelUrl.ts`,
 * `apps/server/src/plugins/http.ts`).
 *
 * Общение с приложением — только через MessagePort-мост (`panelBridge.ts`):
 * порт выдаётся документу на первый `load` iframe, window-сообщения не
 * принимаются, после навигации фрейма порт закрывается и не перевыдаётся.
 */
function PluginPanelBody({ file }: { file: PreviewFile }) {
  const {
    currentProjectKey,
    currentChatProjectCwd,
    currentChatProjectId,
    currentChatEnvironmentId,
    currentChatThreadId,
    openFileForTarget,
    openUrlForTarget,
  } = usePreviewPane();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const panels = usePluginPanels();
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const pluginId = pluginIdFromPanelFile(file);
  const panelTitleRef = useRef(file.name);
  panelTitleRef.current = file.name;
  // Чат объявляет манифест (`panel.chat`). Жизненный цикл моста от него НЕ
  // зависит: мост создаётся в эффекте ниже по pluginId/url, а чат — просто
  // соседний элемент split-раскладки.
  const panelChat = panels.find((panel) => panel.id === pluginId)?.chat;
  // Подписанный URL (токен в пути) — см. `pluginPanelUrl.ts`; `file.url` без
  // токена демон не отдаст.
  const panelUrl = usePluginPanelSignedUrl(pluginId);
  const url = panelUrl.status === "ready" ? panelUrl.url : null;

  // Мост живёт ровно столько же, сколько документ панели: пересоздать его на
  // смене контекста значило бы молча потерять подписки, оформленные панелью
  // (перевыпустить их она не может — про перезапуск моста ей никто не скажет).
  // Поэтому актуальный контекст читается из ref в момент вызова.
  const contextRef = useRef({
    currentProjectKey,
    currentChatProjectCwd,
    currentChatProjectId,
    currentChatEnvironmentId,
    currentChatThreadId,
    primaryEnvironmentId,
    openFileForTarget,
    openUrlForTarget,
  });
  contextRef.current = {
    currentProjectKey,
    currentChatProjectCwd,
    currentChatProjectId,
    currentChatEnvironmentId,
    currentChatThreadId,
    primaryEnvironmentId,
    openFileForTarget,
    openUrlForTarget,
  };

  useEffect(() => {
    const frame = iframeRef.current;
    if (!frame || !pluginId) return;

    // Каждая отправка агенту — только после явного клика пользователя.
    const localApi = readLocalApi();
    const confirmSend = createPanelSendConfirmer(
      localApi ? (message) => localApi.dialogs.confirm(message) : undefined,
    );
    // Порт выдаётся документу панели на первый `load`, window-сообщения не
    // слушаем (см. `attachPanelPortHost`); `bridge` объявлен ниже, но до
    // первого `load` сообщений быть не может.
    const portHost = attachPanelPortHost({
      frame,
      onMessage: (data) => bridge.handleMessage(data),
    });
    const bridge = createPanelBridge({
      post: (message) => portHost.post(message),
      methods: {
        openFile: ({ path }) => {
          const context = contextRef.current;
          const absolute = resolvePanelFilePath(path, context.currentChatProjectCwd);
          const name = absolute.split(/[\\/]/).pop() ?? absolute;
          context.openFileForTarget(
            { projectKey: context.currentProjectKey, threadId: context.currentChatThreadId },
            "chat",
            {
              id: absolute,
              name,
              kind: detectFileKind(name),
              content: "",
              path: absolute,
              ...(context.currentChatEnvironmentId
                ? { environmentId: context.currentChatEnvironmentId }
                : {}),
              ...(context.currentChatProjectCwd
                ? { projectCwd: context.currentChatProjectCwd }
                : {}),
            },
          );
        },
        openUrl: ({ url: target }) => {
          const context = contextRef.current;
          context.openUrlForTarget(
            { projectKey: context.currentProjectKey, threadId: context.currentChatThreadId },
            "chat",
            target,
          );
        },
        sendToThread: async ({ text, threadTag }) => {
          const context = contextRef.current;
          if (!context.currentChatProjectId) {
            throw new Error("No open project. Open a project chat and try again.");
          }
          // Панель раздаёт демон основного окружения (URL вкладки
          // относительный), поэтому и плагин, и тред живут там же. Проект
          // удалённого окружения этому демону неизвестен — честно отказываем.
          if (
            context.currentChatEnvironmentId !== null &&
            context.primaryEnvironmentId !== null &&
            context.currentChatEnvironmentId !== context.primaryEnvironmentId
          ) {
            throw new Error("The panel works only with projects on your main computer");
          }
          await confirmSend({ panelTitle: panelTitleRef.current, text, threadTag });
          const result = await getPrimaryEnvironmentConnection().client.server.sendPluginToThread({
            pluginId,
            projectId: context.currentChatProjectId,
            text,
            ...(threadTag !== undefined ? { threadTag } : {}),
          });
          toastManager.add(
            stackedThreadToast({
              type: "info",
              title: `Plugin ${result.pluginName} sent a task to the agent`,
              description: text.length > 120 ? `${text.slice(0, 120)}…` : text,
            }),
          );
          return { threadId: result.threadId, created: result.created };
        },
      },
    });

    const unsubscribe = subscribeShellEvents((notice) => {
      const context = contextRef.current;
      if (
        context.currentChatEnvironmentId !== null &&
        notice.environmentId !== context.currentChatEnvironmentId
      ) {
        return;
      }
      const panelEvent = shellEventToPanelEvent(notice);
      // События только проекта вкладки: панель не должна видеть чужую работу.
      if (!panelEvent || panelEvent.projectId !== context.currentChatProjectId) return;
      bridge.emitEvent(panelEvent);
    });

    return () => {
      portHost.dispose();
      unsubscribe();
    };
  }, [pluginId, url]);

  if (!url) {
    return (
      <MetadataPlaceholder
        file={file}
        label={panelUrl.status === "error" ? panelUrl.message : "Loading panel…"}
      />
    );
  }
  return (
    <PluginPanelSplit
      panel={
        <iframe
          ref={iframeRef}
          title={file.name}
          src={url}
          sandbox="allow-scripts"
          className="h-full w-full border-0 bg-white"
        />
      }
      chat={
        panelChat && pluginId ? (
          <PluginPanelChat
            pluginId={pluginId}
            threadTag={panelChat.threadTag}
            visibility={panelChat.visibility}
            projectId={currentChatProjectId}
            environmentId={currentChatEnvironmentId}
            primaryEnvironmentId={primaryEnvironmentId}
          />
        ) : null
      }
    />
  );
}

/** An app in the right panel; Uno Notetaker's Connect reaches Uno Work from here too. */
function PanelAppFrame({
  url,
  name,
  icon,
  environmentId,
}: {
  url: string;
  name: string;
  icon: string | null;
  environmentId: EnvironmentId | null;
}) {
  const notetaker = useIsNotetakerAddress(url);
  // An app only the computer reaches (open_in_panel with appId, "Beside a
  // chat"): from its port's address, never the computer's browser (P16).
  if (isComputerLocalUrl(url)) {
    return (
      <ComputerAppFrame
        environmentId={environmentId}
        url={url}
        name={name}
        icon={icon}
        compact
        connectRequests={notetaker}
      />
    );
  }
  return <AppFrame url={url} name={name} icon={icon} compact connectRequests={notetaker} />;
}

function Body({ file }: { file: PreviewFile }) {
  const { currentChatEnvironmentId, editingFileId, sourceViewFileIds } = usePreviewPane();
  const effectiveEnvironmentId = file.environmentId ?? currentChatEnvironmentId ?? undefined;

  if (file.kind === "plugin-panel") {
    return <PluginPanelBody file={file} />;
  }
  if (file.kind === "app" && file.url) {
    return (
      <PanelAppFrame
        url={file.url}
        name={file.name}
        icon={file.content || null}
        environmentId={effectiveEnvironmentId ?? null}
      />
    );
  }
  if (file.kind === "live-browser") {
    return <LiveBrowserView file={file} />;
  }
  if (file.kind === "tasks") {
    return <TasksTabBody file={file} />;
  }
  if (isFilesTab(file)) {
    return <PanelFilesTab file={file} />;
  }
  const hasInlineContent = Boolean(file.content) || Boolean(file.blobUrl);
  const sourceView = DUAL_VIEW_KINDS.has(file.kind) && sourceViewFileIds.includes(file.id);

  if (editingFileId === file.id && isBotDocTab(file) && KIND_EDITABLE.has(file.kind)) {
    if (file.kind === "csv") {
      return (
        <TableEditableBody file={file} effectiveEnvironmentId={effectiveEnvironmentId ?? null} />
      );
    }
    return <BotDocEditableBody file={file} />;
  }

  if (editingFileId === file.id && effectiveEnvironmentId && KIND_EDITABLE.has(file.kind)) {
    if (file.kind === "csv" || file.kind === "xlsx") {
      return <TableEditableBody file={file} effectiveEnvironmentId={effectiveEnvironmentId} />;
    }
    return <EditableBody file={file} effectiveEnvironmentId={effectiveEnvironmentId} />;
  }

  if (!hasInlineContent && file.path && effectiveEnvironmentId) {
    const fileWithEnv =
      file.environmentId === effectiveEnvironmentId
        ? file
        : { ...file, environmentId: effectiveEnvironmentId };
    return <LoadedBody file={fileWithEnv} sourceView={sourceView} />;
  }

  if (!hasInlineContent) {
    return <MetadataPlaceholder file={file} label="Nothing to preview" />;
  }

  if (sourceView && file.content) {
    return <SourceCodeBody file={file} content={file.content} />;
  }

  switch (file.kind) {
    case "md":
      return (
        <MemoizedScrollArea fileId={file.id} className="h-full">
          <MarkdownBody file={file} content={file.content} />
        </MemoizedScrollArea>
      );
    case "mermaid":
      return <MermaidBody file={file} content={file.content} />;
    case "html":
      return <HtmlBody file={file} />;
    case "text":
      return (
        <CodeFileView
          fileId={file.id}
          fileName={file.name}
          content={file.content}
          language={file.botDoc?.language}
        />
      );
    case "csv":
      return <CsvBody file={file} content={file.content} />;
    case "json":
      return <JsonBody file={file} content={file.content} />;
    case "svg":
      return <SvgBody file={file} content={file.content} />;
    case "pdf":
      return (
        <MetadataPlaceholder file={file} label="PDF preview works only for files on the computer" />
      );
    case "xlsx":
      return (
        <MetadataPlaceholder
          file={file}
          label="Excel preview works only for files on the computer"
        />
      );
    case "docx":
      return (
        <MetadataPlaceholder
          file={file}
          label="Word preview works only for files on the computer"
        />
      );
    default:
      if (file.content) {
        return <CodeFileView fileId={file.id} fileName={file.name} content={file.content} />;
      }
      return <MetadataPlaceholder file={file} label="Format not supported" />;
  }
}

interface PathSegment {
  readonly label: string;
  readonly path: string;
  readonly key: string;
}

function buildPathSegments(rawPath: string): PathSegment[] {
  const homeMatch = rawPath.match(/^\/(?:Users|home)\/[^/]+/);
  const homePrefix = homeMatch ? homeMatch[0] : null;
  const remainder = homePrefix ? rawPath.slice(homePrefix.length) : rawPath;
  const remainderParts = remainder.split(/[\\/]/).filter(Boolean);
  const segments: PathSegment[] = [];
  let acc = "";
  if (homePrefix) {
    acc = homePrefix;
    segments.push({ label: "~", path: acc, key: "~" });
  } else if (rawPath.startsWith("/")) {
    acc = "";
  }
  remainderParts.forEach((label, index) => {
    acc = `${acc}/${label}`;
    segments.push({ label, path: acc, key: `${label}-${index}` });
  });
  return segments;
}

function PathBar({
  file,
  onOpenAt,
}: {
  file: PreviewFile;
  onOpenAt: (path: string | null) => void;
}) {
  const {
    currentChatEnvironmentId,
    editingFileId,
    startEditing,
    sourceViewFileIds,
    toggleSourceView,
  } = usePreviewPane();
  const rawPath = file.path ?? file.name;
  const segments = useMemo(() => buildPathSegments(rawPath), [rawPath]);
  const fileSegment = segments.length > 0 ? segments[segments.length - 1]! : null;
  const dirSegments = segments.slice(0, -1);
  const homeSegment = dirSegments[0]?.label === "~" ? dirSegments[0]! : null;
  const folderTarget = homeSegment?.path ?? file.projectCwd ?? null;
  const [copied, setCopied] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const canEdit = canEditFile(file, currentChatEnvironmentId) && editingFileId !== file.id;
  const isSourceView = sourceViewFileIds.includes(file.id);
  const canToggleView =
    DUAL_VIEW_KINDS.has(file.kind) &&
    (Boolean(file.content) || Boolean(file.path)) &&
    editingFileId !== file.id;

  useEffect(() => {
    if (!copied) return;
    const timeout = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timeout);
  }, [copied]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [rawPath]);

  const handleCopyPath = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(rawPath);
      setCopied(true);
    } catch {
      // ignore copy failures
    }
  }, [rawPath]);

  const downloadSource = useMemo(
    () => previewDownloadSource(file, currentChatEnvironmentId ?? null),
    [file, currentChatEnvironmentId],
  );
  const [downloading, setDownloading] = useState(false);
  // ↗: open in the editor or share with a link (flag `fileShareButton`);
  // without the flag — "Open file" as in 0.0.137.
  const fileShareOn = useFeatureFlag("fileShareButton");
  const handleDownload = useCallback(async () => {
    if (!downloadSource) return;
    setDownloading(true);
    try {
      await downloadPreviewFile(file, downloadSource);
    } finally {
      setDownloading(false);
    }
  }, [file, downloadSource]);

  return (
    <div
      className={cn(
        "flex h-8 shrink-0 items-center gap-1 border-b border-border bg-card px-2 text-xs",
        // Over the page below, for the share popover's anchor.
        fileShareOn && "relative z-10",
      )}
      title={rawPath}
    >
      <button
        type="button"
        onClick={() => onOpenAt(folderTarget)}
        aria-label={
          dirSegments.length > 0
            ? `Back to ${dirSegments[dirSegments.length - 1]!.label} in Files`
            : "Back to Files"
        }
        title={
          dirSegments.length > 0
            ? `Back to ${dirSegments[dirSegments.length - 1]!.label} in Files`
            : "Back to Files"
        }
        data-testid="preview-back-to-folder"
        className="flex shrink-0 cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
      >
        <ArrowLeftIcon className="size-3" />
        <FolderIcon className="size-3.5" />
      </button>
      <div
        ref={scrollRef}
        className="scrollbar-hide flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto font-mono text-[11px] text-muted-foreground"
      >
        {dirSegments.map((entry) => (
          <span key={entry.key} className="flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              onClick={() => onOpenAt(entry.path)}
              className="rounded px-1 py-0.5 hover:bg-accent hover:text-foreground"
            >
              {entry.label}
            </button>
            <ChevronRightIcon className="size-3 opacity-40" />
          </span>
        ))}
        <span className="shrink-0 px-1 py-0.5 font-medium text-foreground">
          {fileSegment?.label ?? file.name}
        </span>
      </div>
      <TooltipProvider delay={0} closeDelay={0}>
        {canToggleView ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  onClick={() => toggleSourceView(file.id)}
                  aria-label={isSourceView ? "Show preview" : "Show source"}
                  className="inline-flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  {isSourceView ? (
                    <EyeIcon className="size-3.5" />
                  ) : (
                    <CodeXmlIcon className="size-3.5" />
                  )}
                </button>
              }
            />
            <TooltipPopup side="bottom">{isSourceView ? "Preview" : "Source"}</TooltipPopup>
          </Tooltip>
        ) : null}
        {canEdit ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  onClick={() => startEditing(file.id)}
                  aria-label="Edit file"
                  className="inline-flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  <PencilIcon className="size-3.5" />
                </button>
              }
            />
            <TooltipPopup side="bottom">Edit file</TooltipPopup>
          </Tooltip>
        ) : null}
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                onClick={handleCopyPath}
                aria-label="Copy path"
                className="inline-flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                {copied ? (
                  <CheckIcon className="size-3.5 text-emerald-500" />
                ) : (
                  <CopyIcon className="size-3.5" />
                )}
              </button>
            }
          />
          <TooltipPopup side="bottom">{copied ? "Copied!" : "Copy path"}</TooltipPopup>
        </Tooltip>
        <PreviewPinButton file={file} />
        {downloadSource ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  onClick={handleDownload}
                  disabled={downloading}
                  aria-label="Download"
                  data-testid="preview-download"
                  className="inline-flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {downloading ? (
                    <Loader2Icon className="size-3.5 animate-spin" />
                  ) : (
                    <DownloadIcon className="size-3.5" />
                  )}
                </button>
              }
            />
            <TooltipPopup side="bottom">Download</TooltipPopup>
          </Tooltip>
        ) : null}
        {fileShareOn ? (
          <FileOpenShareButton
            file={file}
            environmentId={currentChatEnvironmentId}
            onOpenInEditor={openFileInEditor}
          />
        ) : (
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  onClick={() => file.path && openFileInEditor(file.path)}
                  disabled={!file.path}
                  aria-label="Open file in default editor"
                  className="inline-flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <ExternalLinkIcon className="size-3.5" />
                </button>
              }
            />
            <TooltipPopup side="bottom">Open file</TooltipPopup>
          </Tooltip>
        )}
      </TooltipProvider>
    </div>
  );
}

/**
 * Контекстное меню вкладки: перенос между уровнями (чат / проект / везде) и
 * закрытие. Уровень определяет, в каких чатах вкладка вообще видна.
 * (Ряд вкладок 0.0.137 — без флага `panelTabGroups`.)
 */
async function showTabScopeMenu(input: {
  file: PreviewFile;
  scope: PreviewTabScope;
  /**
   * Можно ли перенести вкладку на другой уровень. Вне чата видны только
   * закреплённые вкладки — переносить их там некуда; вкладка задач — всегда
   * про свой тред. Иначе — только закрыть.
   */
  movable: boolean;
  position: { x: number; y: number };
  setTabScope: (id: string, scope: PreviewTabScope) => void;
  closeFile: (id: string) => void;
}): Promise<void> {
  const items = [
    ...(input.movable ? PREVIEW_TAB_SCOPES : [])
      .filter((scope) => scope !== input.scope)
      .map((scope) => ({
        id: `scope:${scope}`,
        label: SCOPE_MENU_LABEL[scope],
      })),
    { id: "close", label: "Close tab" },
  ];
  const choice = await readLocalApi()?.contextMenu.show(items, input.position);
  if (!choice) return;
  if (choice === "close") {
    input.closeFile(input.file.id);
    return;
  }
  if (choice.startsWith("scope:")) {
    input.setTabScope(input.file.id, choice.slice("scope:".length) as PreviewTabScope);
  }
}

/**
 * Ряд вкладок 0.0.137 (флаг `panelTabGroups` выкл.): вкладки подряд, значок
 * уровня у проектных и закреплённых, разделитель на смене уровня, правый клик —
 * перенос между уровнями. С флагом — `PanelTabStrip` (группы Everywhere → Project → This chat, All tabs).
 */
function LegacyTabStrip({
  files,
  activeId,
  onSelect,
}: {
  files: ReadonlyArray<PreviewFile>;
  activeId: string | null;
  onSelect: (id: string) => void;
}) {
  const { tabScopeById, setTabScope, closeFile, toggleSourceView, currentChatThreadId } =
    usePreviewPane();
  return (
    <>
      {files.map((file, index) => {
        const Icon = KIND_ICON[file.kind];
        const isActive = file.id === activeId;
        const dualView = DUAL_VIEW_KINDS.has(file.kind);
        const scope = tabScopeById[file.id] ?? "chat";
        const ScopeIcon = SCOPE_ICON[scope];
        // Границу групп рисуем один раз на переходе уровня: видно, где
        // заканчиваются «постоянные» вкладки и начинаются вкладки чата.
        const previousScope = index > 0 ? (tabScopeById[files[index - 1]!.id] ?? "chat") : scope;
        const startsGroup = index > 0 && previousScope !== scope;
        return (
          <Fragment key={file.id}>
            {startsGroup ? (
              <span aria-hidden className="mx-0.5 h-4 w-px shrink-0 bg-border" />
            ) : null}
            <button
              type="button"
              data-preview-tab={file.id}
              onClick={() => onSelect(file.id)}
              onDoubleClick={() => {
                if (dualView) toggleSourceView(file.id);
              }}
              onContextMenu={(event) => {
                event.preventDefault();
                void showTabScopeMenu({
                  file,
                  scope,
                  movable: currentChatThreadId !== null && !isTasksTab(file),
                  position: { x: event.clientX, y: event.clientY },
                  setTabScope,
                  closeFile,
                });
              }}
              className={cn(
                "group inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs",
                isActive
                  ? "bg-accent text-accent-foreground"
                  : "text-muted-foreground hover:bg-accent/50",
              )}
              title={
                isTasksTab(file)
                  ? "Tasks and plan of this chat"
                  : `${KIND_LABEL[file.kind]} — ${file.name}\nKept in: ${SCOPE_LABEL[scope]} (right-click to change)${dualView ? "\nDouble-click: code ↔ preview" : ""}`
              }
            >
              <Icon className="size-3.5 shrink-0" />
              {ScopeIcon ? (
                <ScopeIcon
                  className={cn(
                    "size-3 shrink-0",
                    scope === "global" ? "text-primary" : "opacity-70",
                  )}
                />
              ) : null}
              <span className="max-w-[8rem] truncate">
                {isTasksTab(file) ? <TasksTabName file={file} /> : file.name}
              </span>
              <span
                role="button"
                tabIndex={0}
                className="rounded p-0.5 opacity-60 hover:bg-accent hover:opacity-100"
                onClick={(e) => {
                  e.stopPropagation();
                  closeFile(file.id);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    e.stopPropagation();
                    closeFile(file.id);
                  }
                }}
              >
                <XIcon className="size-3" />
              </span>
            </button>
          </Fragment>
        );
      })}
    </>
  );
}

export function PreviewPane({ suppressed = false }: { suppressed?: boolean }) {
  const {
    open,
    previewLayoutMode,
    files,
    activeFileId,
    setActiveFile,
    closeFile,
    setOpen,
    togglePreviewLayoutMode,
    openBrowser,
    currentChatEnvironmentId,
    currentChatThreadId,
    currentChatProjectId,
    width: viewWidth,
    setWidth: setViewWidth,
    panelIsSheet: sheet,
    openFile,
    openFileForTarget,
    currentProjectKey,
  } = usePreviewPane();
  const tabStripRef = useRef<HTMLDivElement | null>(null);
  const projectName = useCurrentProjectName(currentChatEnvironmentId, currentChatProjectId);
  // Labs: tab groups (p4) and the full-screen controls (p3); without them the
  // header is the one of 0.0.137.
  const tabGroupsOn = useFeatureFlag("panelTabGroups");
  const chatDockOn = useFeatureFlag("fullscreenChatDock");
  const unoWorkV2 = useFeatureFlag("unoWorkV2");
  const botCornerClaimed = usePanelCornerSlotStore((state) => state.claimed);
  const setCornerSlotNode = usePanelCornerSlotStore((state) => state.setNode);
  const reviewOpen = useBotReviewPanelStore((state) => state.open);
  const openedPaneWithReview = useBotReviewPanelStore((state) => state.openedPaneWithReview);
  const closeReview = useBotReviewPanelStore((state) => state.closeReview);
  const isBotThread = currentChatThreadId?.startsWith("bot:") === true;
  const handleCornerSlotRef = useCallback(
    (node: HTMLDivElement | null) => {
      setCornerSlotNode(node);
    },
    [setCornerSlotNode],
  );
  const prevPaneOpenRef = useRef(open);
  useEffect(() => {
    const wasOpen = prevPaneOpenRef.current;
    prevPaneOpenRef.current = open;
    if ((!isBotThread || (wasOpen && !open)) && reviewOpen) {
      closeReview();
    }
  }, [closeReview, isBotThread, open, reviewOpen]);
  // Live-список панелей: агент может создать плагин прямо сейчас, и он должен
  // появиться в лаунчере (Apps) без переоткрытия (хвост фазы B).
  const panels = usePluginPanels();
  // «+» в полосе вкладок: лаунчер поверх открытых вкладок, пока человек не
  // выберет вкладку или не откроет что-то.
  const [launcherRequested, setLauncherRequested] = useState(false);
  // Лаунчер забирает фокус (буквенные шорткаты), только когда его позвал
  // человек: «+» или открытие пустой панели в этом же чате — не при переходе
  // в чат, где панель уже была открыта.
  const [launcherFocusPending, setLauncherFocusPending] = useState(false);
  const openedRef = useRef({ open, threadId: currentChatThreadId });
  useEffect(() => {
    const previous = openedRef.current;
    openedRef.current = { open, threadId: currentChatThreadId };
    if (open && !previous.open && previous.threadId === currentChatThreadId && files.length === 0) {
      setLauncherFocusPending(true);
    }
  }, [open, currentChatThreadId, files.length]);
  // Открылась/выбрана вкладка (в т.ч. из лаунчера) или сменился чат — «+» сделал своё.
  useEffect(() => {
    setLauncherRequested(false);
    setLauncherFocusPending(false);
  }, [activeFileId, files.length, currentChatThreadId]);

  // Прокручиваем активную вкладку в видимую область: при длинном ряде вкладок
  // новая вкладка открывалась за правым краем и оставалась невидимой.
  useEffect(() => {
    const strip = tabStripRef.current;
    if (!strip) return;
    const id = activeFileId ?? files[0]?.id;
    if (!id) return;
    const el = strip.querySelector(`[data-preview-tab="${CSS.escape(id)}"]`);
    el?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }, [activeFileId, files]);
  const { open: sidebarOpen, openMobile, isMobile, toggleSidebar } = useSidebar();
  const sidebarVisible = isMobile ? openMobile : sidebarOpen;
  const maxWidthRatio = sidebarVisible ? 0.6 : 0.8;
  // Ширина — у каждого чата своя (вид панели), по умолчанию — последняя
  // выбранная где угодно. Во время перетаскивания — локальная, без перерисовки
  // всего контекста на каждый пиксель.
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const [defaultWidth, setDefaultWidth] = useState<number>(() => readStoredWidth());
  const width = dragWidth ?? viewWidth ?? defaultWidth;
  const [maxWidth, setMaxWidth] = useState<number>(() =>
    typeof window !== "undefined"
      ? Math.max(MIN_PREVIEW_WIDTH, window.innerWidth * maxWidthRatio)
      : 800,
  );
  const dragStateRef = useRef<{ startX: number; startWidth: number } | null>(null);

  useEffect(() => {
    const updateMaxWidth = () => {
      setMaxWidth(Math.max(MIN_PREVIEW_WIDTH, window.innerWidth * maxWidthRatio));
    };
    updateMaxWidth();
    window.addEventListener("resize", updateMaxWidth);
    return () => window.removeEventListener("resize", updateMaxWidth);
  }, [maxWidthRatio]);

  const persistWidth = useCallback(
    (next: number) => {
      const rounded = Math.round(next);
      setViewWidth(rounded);
      setDefaultWidth(rounded);
      if (typeof window === "undefined") return;
      window.localStorage.setItem(PREVIEW_WIDTH_STORAGE_KEY, String(rounded));
    },
    [setViewWidth],
  );

  const handleResizePointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return;
      event.preventDefault();
      const handle = event.currentTarget;
      handle.setPointerCapture(event.pointerId);
      dragStateRef.current = { startX: event.clientX, startWidth: width };
      document.body.style.setProperty("cursor", "ew-resize");
      document.body.style.setProperty("user-select", "none");
    },
    [width],
  );

  const handleResizePointerMove = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const state = dragStateRef.current;
      if (!state) return;
      const delta = state.startX - event.clientX;
      const next = Math.min(maxWidth, Math.max(MIN_PREVIEW_WIDTH, state.startWidth + delta));
      setDragWidth(next);
    },
    [maxWidth],
  );

  const handleResizePointerEnd = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const state = dragStateRef.current;
      if (!state) return;
      dragStateRef.current = null;
      const handle = event.currentTarget;
      if (handle.hasPointerCapture(event.pointerId)) {
        handle.releasePointerCapture(event.pointerId);
      }
      document.body.style.removeProperty("cursor");
      document.body.style.removeProperty("user-select");
      persistWidth(width);
      setDragWidth(null);
    },
    [persistWidth, width],
  );

  const clampedWidth = Math.min(maxWidth, Math.max(MIN_PREVIEW_WIDTH, width));
  // A phone (agent flow 25.10): the panel never shares the width with the chat
  // — a full-screen sheet over it with "Back to chat"; no resizing, no focus.
  const isFocusMode = !sheet && previewLayoutMode === "focus";
  const focusLeft = sidebarVisible ? "var(--sidebar-width)" : "0px";

  // Панель может быть скрыта (закрыта, пустая или подавлена настройками), но
  // aside остаётся смонтированным: внутри живут webview всех проектов, и
  // размонтирование убило бы их страницы и сломало команды харнессов.
  // Пустая открытая панель в чате — это лаунчер (кнопка Panel в шапке); вне
  // чата кнопки нет, и пустая панель там не показывается, как раньше.
  const paneVisible = !suppressed && open && (files.length > 0 || currentChatThreadId !== null);
  const showBotReview = paneVisible && isBotThread && reviewOpen;
  const showLauncher = !showBotReview && paneVisible && (files.length === 0 || launcherRequested);

  const underlyingTab = files.find((f) => f.id === activeFileId) ?? files[0];
  const active = showBotReview || showLauncher ? undefined : underlyingTab;
  const handleReturnToFocus = useCallback(() => {
    const shouldClosePane = openedPaneWithReview;
    closeReview();
    if (shouldClosePane) setOpen(false);
  }, [closeReview, openedPaneWithReview, setOpen]);

  // "Open full screen": the app or document in the panel moves to the main
  // area (the app screen / Files), where it has the whole window.
  const navigate = useNavigate();
  const routerPathname = useLocation({ select: (location) => location.pathname });
  const { openHere } = useOpenApp();
  const fullScreenTarget =
    active && isAppTab(active) && active.url
      ? ({ type: "app", url: active.url } as const)
      : active && isFilesTab(active)
        ? ({ type: "files" } as const)
        : active &&
            active.path?.startsWith("/") &&
            !isBrowserTab(active) &&
            !isPluginPanelTab(active) &&
            !isLiveBrowserTab(active)
          ? ({ type: "file", path: active.path } as const)
          : null;
  const openFullScreen = () => {
    if (!active || !fullScreenTarget) return;
    const activeEnvId = active.environmentId ?? currentChatEnvironmentId ?? null;
    if (fullScreenTarget.type === "files" || fullScreenTarget.type === "file") {
      if (!routerPathname.startsWith("/files")) {
        usePanelFilesStore.getState().setReturnTo({
          pathname: routerPathname,
          environmentId: activeEnvId,
          threadId: currentChatThreadId,
        });
      }
      // Close the panel so fullscreen Files and panel Files never appear side by side.
      setOpen(false);
    }
    closeFile(active.id);
    if (fullScreenTarget.type === "app") {
      openHere({ url: fullScreenTarget.url, name: active.name, icon: active.content || null });
      return;
    }
    if (fullScreenTarget.type === "files") {
      // The Files screen at the place the tab shows (transferring computer, folder and open file).
      const place = usePanelFilesStore.getState().byTab[active.id] ?? {};
      const computer = place.computer ?? activeEnvId ?? undefined;
      void navigate({
        to: "/files",
        search: {
          ...(place.place ? {} : { place: "computer" as const }),
          ...(computer ? { computer } : {}),
          ...place,
        },
      });
      return;
    }
    const folder = fullScreenTarget.path.replace(/\/[^/]*$/, "") || "/";
    void navigate({
      to: "/files",
      search: {
        place: "computer",
        ...(activeEnvId ? { computer: activeEnvId } : {}),
        path: folder,
        file: fullScreenTarget.path,
      },
    });
  };

  const handleOpenAt = (path: string | null) => {
    if (!active) return;
    const fallback = active.path ? active.path.replace(/[\\/][^\\/]*$/, "") : null;
    const targetFolder = path ?? fallback ?? null;
    const envId = active.environmentId ?? currentChatEnvironmentId ?? null;
    if (envId) {
      // Switch cleanly to the panel's Files tab at this exact folder instead of
      // opening a separate modal browser that loses the user's place.
      const isBotThread = currentChatThreadId?.startsWith("bot:") === true;
      const existingFilesTab = files.find(
        (candidate) => isFilesTab(candidate) && candidate.environmentId === envId,
      );
      const filesTab =
        existingFilesTab ?? makeFilesTabFile(envId, isBotThread ? null : currentChatThreadId);
      if (targetFolder) {
        usePanelFilesStore.getState().setPlace(filesTab.id, { path: targetFolder });
      }
      if (currentChatThreadId && !isBotThread) {
        openFileForTarget(
          { projectKey: currentProjectKey, threadId: currentChatThreadId },
          "chat",
          filesTab,
        );
      } else {
        openFile(filesTab);
      }
      return;
    }
    openBrowser({
      environmentId: envId,
      startPath: targetFolder,
    });
  };

  return (
    <aside
      aria-hidden={!paneVisible}
      className={cn(
        "flex flex-col border-l border-border bg-background",
        paneVisible &&
          (sheet
            ? "fixed inset-0 z-50 border-l-0 pb-[env(safe-area-inset-bottom)]"
            : isFocusMode
              ? "fixed bottom-0 right-0 top-0 z-50 shadow-2xl"
              : "relative h-full shrink-0"),
        // Скрытая панель уезжает за экран, сохраняя реальные размеры:
        // display:none ломает атачмент новых <webview>, а фоновые вкладки
        // должны оставаться рабочими для команд харнессов.
        !paneVisible && "pointer-events-none fixed top-0 h-dvh opacity-0",
      )}
      style={
        paneVisible
          ? sheet
            ? undefined
            : isFocusMode
              ? chatDockOn
                ? // The chat folded into a column (ChatMiniWindow) takes the right edge.
                  { left: focusLeft, right: "var(--chat-dock-column-width, 0px)" }
                : { left: focusLeft }
              : { width: `${clampedWidth}px` }
          : { left: -10000, width: `${clampedWidth}px` }
      }
    >
      {paneVisible && !isFocusMode && !sheet ? (
        <div
          role="separator"
          aria-orientation="vertical"
          onPointerDown={handleResizePointerDown}
          onPointerMove={handleResizePointerMove}
          onPointerUp={handleResizePointerEnd}
          onPointerCancel={handleResizePointerEnd}
          className="absolute left-0 top-0 z-30 h-full w-1.5 -translate-x-1/2 cursor-ew-resize hover:bg-primary/30 active:bg-primary/50"
        />
      ) : null}
      <header
        className={cn(
          "relative z-40 flex h-9 shrink-0 items-center border-b border-border bg-card pr-2",
          // Work 2.0 bot screens portal [⋯][Panel] into this corner: match Uno2TopBar's
          // 48px height and right padding so neither button shifts when the panel opens.
          unoWorkV2 && botCornerClaimed && !sheet && !isFocusMode && "h-12 pr-4 sm:pr-5",
          // "All tabs" folds to an icon in a narrow panel.
          tabGroupsOn && "@container/panelhead",
          isFocusMode && "h-[52px] fullscreen:h-9 wco:h-[env(titlebar-area-height)]",
          sheet && "h-12 pt-[env(safe-area-inset-top)] pl-1 box-content",
          isFocusMode &&
            !sidebarVisible &&
            "pl-[78px] fullscreen:pl-2 wco:pl-[calc(env(titlebar-area-x)+1em)]",
          !paneVisible && "hidden",
        )}
      >
        {sheet ? (
          <Button
            variant="outline"
            onClick={() => setOpen(false)}
            data-testid="panel-back-to-chat"
            className="ml-1 shrink-0"
          >
            <ArrowLeftIcon />
            Back to chat
          </Button>
        ) : null}
        {isFocusMode && !sidebarVisible ? (
          <Button
            size="icon-xs"
            variant="ghost"
            onClick={toggleSidebar}
            aria-label="Show sidebar"
            title="Show sidebar"
            className="mr-1 shrink-0"
          >
            <PanelLeftOpenIcon />
          </Button>
        ) : null}
        <div
          ref={tabStripRef}
          className={cn(
            "scrollbar-hide flex min-w-0 flex-1 items-center gap-1 overflow-x-auto pl-2",
            isFocusMode && sidebarVisible && "pl-2",
            isFocusMode && !sidebarVisible && "pl-0 fullscreen:pl-2",
          )}
        >
          {tabGroupsOn ? (
            <PanelTabStrip
              files={files}
              activeId={active?.id ?? null}
              projectName={projectName}
              kindIcon={KIND_ICON}
              kindLabel={KIND_LABEL}
              onSelect={(id) => {
                if (reviewOpen) closeReview();
                setLauncherRequested(false);
                setActiveFile(id);
              }}
            />
          ) : (
            <LegacyTabStrip
              files={files}
              activeId={active?.id ?? null}
              onSelect={(id) => {
                if (reviewOpen) closeReview();
                setLauncherRequested(false);
                setActiveFile(id);
              }}
            />
          )}
          {launcherRequested && files.length > 0 ? (
            <span className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-accent px-2 text-xs text-accent-foreground">
              <PlusIcon className="size-3.5 shrink-0" />
              New tab
              <button
                type="button"
                aria-label="Close new tab"
                onClick={() => setLauncherRequested(false)}
                className="rounded p-0.5 opacity-60 hover:bg-accent hover:opacity-100"
              >
                <XIcon className="size-3" />
              </button>
            </span>
          ) : null}
          {files.length > 0 ? (
            <button
              type="button"
              onClick={() => {
                if (reviewOpen) closeReview();
                setLauncherRequested(true);
                setLauncherFocusPending(true);
              }}
              aria-label="Open in the panel"
              title="Open in the panel: browser, files, terminal, apps…"
              data-testid="panel-launcher-open"
              className="sticky right-0 inline-flex size-7 shrink-0 items-center justify-center overflow-hidden rounded-md bg-card text-muted-foreground before:pointer-events-none before:absolute before:inset-0 before:bg-accent before:opacity-0 hover:text-foreground hover:before:opacity-100 sm:size-6"
            >
              <PlusIcon className="relative size-3.5" />
            </button>
          ) : null}
        </div>
        {paneVisible &&
        active &&
        (isAppTab(active) || isBrowserTab(active) || isLiveBrowserTab(active)) ? (
          <PreviewPinButton file={active} className="relative me-1" />
        ) : null}
        {sheet ? (
          // "Back to chat" closes; only "leave the chat for the app / Files" stays.
          fullScreenTarget ? (
            <Button
              size="icon-sm"
              variant="ghost"
              onClick={openFullScreen}
              aria-label="Open full screen"
              title="Open full screen — leave the chat and give this the whole window"
              data-testid="preview-open-full-screen"
              className="relative shrink-0"
            >
              <ExpandIcon />
            </Button>
          ) : null
        ) : chatDockOn ? (
          <>
            {/* For Files / file tabs in the panel: one clear "Full screen" button
                instead of two expand icons side by side; the compact chevron menu
                still offers "Full screen with the chat". */}
            {fullScreenTarget &&
            (fullScreenTarget.type === "files" || fullScreenTarget.type === "file") ? (
              <Button
                size="xs"
                variant="ghost"
                onClick={openFullScreen}
                aria-label="Open full screen"
                title="Open in full-screen Files"
                data-testid="panel-files-expand"
                className="relative shrink-0 gap-1 px-1.5 text-xs text-muted-foreground hover:text-foreground"
              >
                <ExpandIcon className="size-3.5" />
                <span className="hidden @xs/panelhead:inline">Full screen</span>
              </Button>
            ) : (
              <Button
                size="icon-xs"
                variant="ghost"
                onClick={togglePreviewLayoutMode}
                aria-label={isFocusMode ? "Exit full screen" : "Full screen"}
                title={
                  isFocusMode ? "Exit full screen" : "Full screen — the chat stays at the bottom"
                }
                className="relative shrink-0"
              >
                {isFocusMode ? <Minimize2Icon /> : <Maximize2Icon />}
              </Button>
            )}
            {fullScreenTarget ? (
              <Menu>
                <MenuTrigger
                  render={
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label="More ways to open"
                      title="More ways to open"
                      data-testid="preview-open-full-screen-menu"
                      className="relative -ml-1 w-4 shrink-0 sm:w-4"
                    />
                  }
                >
                  <ChevronDownIcon className="size-3" />
                </MenuTrigger>
                <MenuPopup align="end">
                  <MenuItem onClick={togglePreviewLayoutMode}>
                    {isFocusMode ? <Minimize2Icon /> : <Maximize2Icon />}
                    {isFocusMode ? "Exit full screen" : "Full screen with the chat"}
                  </MenuItem>
                  <MenuItem onClick={openFullScreen} data-testid="preview-open-full-screen">
                    <ExpandIcon />
                    {fullScreenTarget.type === "app"
                      ? "Open as an app — leave the chat"
                      : "Open in Files — leave the chat"}
                  </MenuItem>
                </MenuPopup>
              </Menu>
            ) : null}
          </>
        ) : (
          <>
            {fullScreenTarget ? (
              <Button
                size={
                  fullScreenTarget.type === "files" || fullScreenTarget.type === "file"
                    ? "xs"
                    : "icon-xs"
                }
                variant="ghost"
                onClick={openFullScreen}
                aria-label="Open full screen"
                title="Open full screen — move to Files"
                data-testid={
                  fullScreenTarget.type === "files" || fullScreenTarget.type === "file"
                    ? "panel-files-expand"
                    : "preview-open-full-screen"
                }
                className="relative shrink-0 gap-1 text-xs"
              >
                <ExpandIcon className="size-3.5" />
                {fullScreenTarget.type === "files" || fullScreenTarget.type === "file" ? (
                  <span className="hidden sm:inline">Full screen</span>
                ) : null}
              </Button>
            ) : null}
            <Button
              size="icon-xs"
              variant="ghost"
              onClick={togglePreviewLayoutMode}
              aria-label={isFocusMode ? "Show sidebar" : "Focus preview"}
              title={isFocusMode ? "Show sidebar" : "Focus preview"}
              className="relative shrink-0"
            >
              {isFocusMode ? <Minimize2Icon /> : <Maximize2Icon />}
            </Button>
          </>
        )}
        {sheet || (unoWorkV2 && botCornerClaimed && !isFocusMode) ? null : (
          <Button
            size="icon-xs"
            variant="ghost"
            onClick={() => setOpen(false)}
            aria-label="Close panel"
            className="relative shrink-0"
          >
            <XIcon />
          </Button>
        )}
        {unoWorkV2 && !sheet && !isFocusMode && paneVisible ? (
          <>
            {botCornerClaimed ? (
              <span aria-hidden className="mx-1.5 h-4 w-px shrink-0 bg-border" />
            ) : null}
            <div
              ref={handleCornerSlotRef}
              data-testid="panel-corner-slot"
              className="no-drag flex shrink-0 items-center gap-1 empty:hidden"
            />
          </>
        ) : null}
      </header>
      {paneVisible &&
      active &&
      !isBrowserTab(active) &&
      !isPluginPanelTab(active) &&
      !isAppTab(active) &&
      !isLiveBrowserTab(active) &&
      !isTasksTab(active) &&
      !isFilesTab(active) ? (
        isBotDocTab(active) ? (
          <BotDocPathBar file={active} />
        ) : (
          <PathBar file={active} onOpenAt={handleOpenAt} />
        )
      ) : null}
      <div
        className="relative min-h-0 flex-1"
        data-preview-pane-body="true"
        // Full screen: room for the chat dock under the tab — exactly its
        // height while it is shown, nothing while it is folded away (P1, 28.10:
        // a fixed 9rem left a blank strip under a hidden chat). ChatView keeps
        // the variable (CHAT_DOCK_INSET_VAR) up to date.
        style={isFocusMode ? { paddingBottom: `var(${CHAT_DOCK_INSET_VAR}, 0px)` } : undefined}
      >
        {showBotReview ? (
          <BotSharedBoardPanel
            returnLabel={underlyingTab?.name}
            onReturnToFocus={handleReturnToFocus}
          />
        ) : null}
        {showLauncher ? (
          <PanelLauncher
            panels={panels}
            takeFocus={launcherFocusPending}
            onFocusTaken={() => setLauncherFocusPending(false)}
            onOpenedTab={() => setLauncherRequested(false)}
            onOpenedElsewhere={() => {
              // The terminal drawer / Changes open beside the chat: an empty
              // panel has nothing left to show.
              if (files.length === 0) setOpen(false);
              else setLauncherRequested(false);
            }}
            onDismiss={() => {
              if (files.length === 0) setOpen(false);
              else setLauncherRequested(false);
            }}
          />
        ) : null}
        {paneVisible && active && !isBrowserTab(active) ? <Body file={active} /> : null}
        <BrowserViews activeId={active?.id ?? null} />
      </div>
    </aside>
  );
}
