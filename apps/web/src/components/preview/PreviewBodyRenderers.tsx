/**
 * Lightweight shared renderers, icons, plugin panel host, and download helpers
 * extracted from `PreviewPane.tsx` so the main pane stays modular and fast.
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { isComputerLocalUrl } from "@t3tools/shared/portPreview";
import {
  AppWindowIcon,
  BracesIcon,
  FileCode2Icon,
  FileIcon,
  FileSpreadsheetIcon,
  FileTextIcon,
  FolderIcon,
  GlobeIcon,
  ImageIcon,
  ListTodoIcon,
  MonitorIcon,
  PuzzleIcon,
  RefreshCwIcon,
  TableIcon,
  WorkflowIcon,
} from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useRef, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

import { openInPreferredEditor } from "../../editorPreferences";
import { isElectron } from "../../env";
import { isPrimaryEnvironmentId } from "../../environments/http/target";
import { usePrimaryEnvironmentId } from "../../environments/primary";
import { getPrimaryEnvironmentConnection } from "../../environments/runtime";
import { subscribeShellEvents } from "../../environments/runtime/shellEventBus";
import { openUntrustedLinkExternally, toExternalHttpUrl } from "../../lib/externalLinks";
import { isMacPlatform, isWindowsPlatform } from "../../lib/utils";
import { readLocalApi } from "../../localApi";
import { AppFrame } from "../apps/AppFrame";
import { useIsNotetakerAddress } from "../apps/appConnectBridge";
import { ComputerAppFrame } from "../apps/ComputerAppFrame";
import { extractCodeBlock } from "../chat/markdownCodeBlock";
import { MarkdownMermaidCodeBlock } from "../chat/MarkdownMermaidCodeBlock";
import { readFileBytes } from "../files/filesApi";
import { extractYamlFrontmatter } from "../files/openers/markdownDocumentEdit";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  attachPanelPortHost,
  createPanelBridge,
  createPanelSendConfirmer,
  shellEventToPanelEvent,
} from "./panelBridge";
import { usePluginPanelSignedUrl } from "./pluginPanelUrl";
import { PluginPanelChat, PluginPanelSplit, usePluginPanels } from "./PluginPanelChat";
import {
  detectFileKind,
  pluginIdFromPanelFile,
  type PreviewFile,
  type PreviewFileKind,
  usePreviewPane,
  usePreviewPaneActions,
  usePreviewPaneSelector,
} from "./PreviewPaneContext";
import { type PreviewDownloadSource, resolveRelativeFilePath } from "./previewFileUtils";

export const KIND_ICON: Record<PreviewFileKind, typeof FileIcon> = {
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

export const KIND_LABEL: Record<PreviewFileKind, string> = {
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

const HTML_EDIT_INJECT_ATTR = "data-preview-edit-inject";
const HTML_PREVIEW_STYLE_TAG = `<style ${HTML_EDIT_INJECT_ATTR}>html,body{overflow:auto !important;margin:0;}body{min-width:max-content;}</style>`;

export function wrapHtmlForPreview(content: string): string {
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

export function openFileInEditor(path: string) {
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

export function MermaidBody({ file, content }: { file: PreviewFile; content: string }) {
  return (
    <Suspense fallback={<div className="h-full w-full bg-background" />}>
      <MermaidViewer key={`${file.id}:${content.length}`} text={content} />
    </Suspense>
  );
}

export function MarkdownBody({ file, content }: { file: PreviewFile; content: string }) {
  const { openFile } = usePreviewPaneActions();
  const currentChatEnvironmentId = usePreviewPaneSelector((s) => s.currentChatEnvironmentId);
  const fileEnv = file.environmentId ?? currentChatEnvironmentId ?? null;
  const { body } = useMemo(() => extractYamlFrontmatter(content), [content]);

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
        if (isExternal) {
          return <UntrustedExternalLink href={href}>{children}</UntrustedExternalLink>;
        }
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

  if (body.trim().length === 0) {
    return (
      <div className="px-5 py-4 text-sm italic text-muted-foreground">This document is empty.</div>
    );
  }

  return (
    <div className="preview-markdown px-5 py-4">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {body}
      </ReactMarkdown>
    </div>
  );
}

export function HtmlBody({ file, content }: { file: PreviewFile; content?: string }) {
  const src = file.blobUrl;
  if (src) {
    return <iframe title={file.name} src={src} sandbox="" className="h-full w-full border-0" />;
  }
  return (
    <iframe
      title={file.name}
      srcDoc={wrapHtmlForPreview(content ?? file.content)}
      sandbox=""
      className="h-full w-full border-0"
    />
  );
}

export function SvgBody({
  file,
  content,
  blobUrl,
}: {
  file: PreviewFile;
  content?: string;
  blobUrl?: string;
}) {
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

/**
 * True when a Linux `/home/...` path is being inspected from a macOS or Windows
 * desktop host — e.g. a saved cloud-computer pin opened while the local desktop
 * environment is active. That path cannot be opened in a local macOS/Windows editor.
 */
export function isMismatchedLinuxPathOnDesktop(
  filePath: string | undefined,
  platform: string = typeof navigator !== "undefined" ? navigator.platform : "",
): boolean {
  if (!filePath) return false;
  return (isMacPlatform(platform) || isWindowsPlatform(platform)) && filePath.startsWith("/home/");
}

/**
 * True only when the file actually lives on the local desktop machine where OS
 * `openInPreferredEditor` can open it — never for remote cloud boxes (e.g.
 * `/home/unowork/...` on a remote environment or mismatched Linux path on macOS/Windows)
 * or pure web sessions.
 */
export function canOpenInLocalEditor(
  file: Pick<PreviewFile, "path" | "environmentId">,
  environmentId?: EnvironmentId | null,
  options?: { readonly platform?: string | undefined },
): boolean {
  if (!file.path) return false;
  if (!isElectron || readLocalApi() === null) return false;
  if (isMismatchedLinuxPathOnDesktop(file.path, options?.platform)) return false;
  const resolvedEnvId = file.environmentId ?? environmentId ?? null;
  if (!resolvedEnvId) return false;
  return isPrimaryEnvironmentId(resolvedEnvId);
}

export function MetadataPlaceholder({
  file,
  label,
  environmentId,
  allowOpenInEditor = false,
  onRetry,
  retrying = false,
  actions,
}: {
  file: PreviewFile;
  label: string;
  environmentId?: EnvironmentId | null | undefined;
  /** Only set true when the file was confirmed to exist locally (e.g. binary/unsupported format). */
  allowOpenInEditor?: boolean | undefined;
  onRetry?: (() => void) | undefined;
  retrying?: boolean | undefined;
  /** More buttons after Retry (e.g. "Wake uno-work"). */
  actions?: ReactNode;
}) {
  const Icon = KIND_ICON[file.kind] ?? FileIcon;
  const allowLocalEditor = allowOpenInEditor && canOpenInLocalEditor(file, environmentId);
  return (
    <div
      className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center"
      data-testid="preview-metadata-placeholder"
    >
      <div className="rounded-lg bg-muted p-3 text-muted-foreground">
        <Icon className="size-8" />
      </div>
      <div className="text-sm font-medium">{file.name}</div>
      {file.path ? (
        <div className="max-w-full truncate font-mono text-xs text-muted-foreground">
          {file.path}
        </div>
      ) : null}
      <div className="max-w-xs text-xs text-muted-foreground">{label}</div>
      <div className="flex flex-wrap items-center justify-center gap-2">
        {onRetry ? (
          <Button
            size="sm"
            variant="outline"
            disabled={retrying}
            onClick={onRetry}
            data-testid="preview-file-retry"
          >
            <RefreshCwIcon className={retrying ? "size-3.5 animate-spin" : "size-3.5"} />
            {retrying ? "Retrying…" : "Retry"}
          </Button>
        ) : null}
        {actions}
        {allowLocalEditor ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => openFileInEditor(file.path!)}
            data-testid="preview-open-in-editor"
          >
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
    </div>
  );
}

export function base64ToBlobUrl(base64: string, mimeType: string): string {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return URL.createObjectURL(new Blob([bytes], { type: mimeType }));
}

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

export async function downloadPreviewFile(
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

function resolvePanelFilePath(rawPath: string, projectCwd: string | null): string {
  const trimmed = rawPath.trim();
  if (trimmed.length === 0) throw new Error("Path is empty");
  if (trimmed.split(/[\\/]/).includes("..")) throw new Error('Path can\'t contain ".."');
  if (trimmed.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(trimmed)) return trimmed;
  if (!projectCwd) throw new Error("Relative path needs an open project");
  return `${projectCwd.replace(/\/+$/, "")}/${trimmed.replace(/^\.\//, "")}`;
}

export function PluginPanelBody({ file }: { file: PreviewFile }) {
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
  const panelChat = panels.find((panel) => panel.id === pluginId)?.chat;
  const panelUrl = usePluginPanelSignedUrl(pluginId);
  const url = panelUrl.status === "ready" ? panelUrl.url : null;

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

    const localApi = readLocalApi();
    const confirmSend = createPanelSendConfirmer(
      localApi ? (message) => localApi.dialogs.confirm(message) : undefined,
    );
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

export function PanelAppFrame({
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
