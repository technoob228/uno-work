/**
 * Files 2.0 — a file of a project in the account's cloud, open on the right.
 * No computer is involved: text comes inline from the console, pictures and
 * PDFs by a signed link that opens in the browser, anything else downloads.
 *
 * @module components/files2/CloudFileViewer
 */
import { useQuery } from "@tanstack/react-query";
import { CodeXmlIcon, DownloadIcon, EyeIcon, Loader2Icon, XIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { fileKindOf, formatFileSize } from "../files/fileTypes";
import { MarkdownDocument } from "../files/openers/textOpeners";
import { HtmlFileFrame } from "../preview/HtmlFileFrame";
import { wrapHtmlForPreview } from "../preview/PreviewBodyRenderers";
import { Button } from "../ui/button";
import { DocumentStatusPill } from "../../documentBuffer/DocumentStatusPill";
import { useDocumentBufferStore } from "../../documentBuffer/documentBufferStore";
import { cloudDocId } from "./cloudProjectSave";
import { CloudTextEditor } from "./CloudTextEditor";
import { isCloudPreparing, isCloudTooBig } from "../../uno2/projectStoreClient";
import { errorLine } from "./FinderBrowsers";
import { cloudFileQueryOptions, preparingLine } from "./useCloudProjects";
import { skipCloudFor } from "./useFinderData";

/** Texts edited in place; every save is a new version in the cloud. */
const EDITABLE: ReadonlySet<string> = new Set(["markdown", "text", "code", "csv", "other"]);

/** "Saving…" / "Saved"; a conflict or a refusal speaks in its own bar over the text. */
function CloudSavePill(props: { readonly docId: string }) {
  const status = useDocumentBufferStore((state) => state.entries[props.docId]?.status);
  return status === "conflict" || status === "error" ? null : (
    <DocumentStatusPill docId={props.docId} />
  );
}

export function CloudFileViewer(props: {
  readonly cloudRef: string;
  /** From the project's top: "/docs/a.md". */
  readonly path: string;
  /** The version to read; null — the current one. */
  readonly version: string | null;
  /** Without it (a tab of the right panel closes itself) there is no close button. */
  readonly onClose?: (() => void) | undefined;
}) {
  const name = props.path.slice(props.path.lastIndexOf("/") + 1);
  const kind = fileKindOf(name);
  const file = useQuery(cloudFileQueryOptions(props.cloudRef, props.path, props.version));
  const data = file.data;
  // Past the cloud's limits: the project goes through a computer that is on.
  const tooBig = isCloudTooBig(file.error);
  useEffect(() => {
    if (tooBig) skipCloudFor(props.cloudRef);
  }, [props.cloudRef, tooBig]);
  const preparing = preparingLine(file.failureReason);
  // A web page opens as the page, like a computer's one; its code comes by the button.
  const [codeOf, setCodeOf] = useState<string | null>(null);
  const isPage = kind === "html" && data?.content != null;
  const showsCode = codeOf === props.path;

  const download = () => {
    if (data?.url) {
      window.open(data.url, "_blank", "noopener");
      return;
    }
    if (data?.content == null) return;
    const blob = new Blob([data.content], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = name;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 5_000);
  };

  let body: ReactNode;
  if (file.isPending) {
    body = (
      <div className="flex h-full items-center justify-center gap-2 text-sm text-muted-foreground">
        <Loader2Icon className="size-4 animate-spin" />
        {preparing}
      </div>
    );
  } else if (!data) {
    body = (
      <div className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground">
        {tooBig || isCloudPreparing(file.error)
          ? errorLine(file.error)
          : "Couldn't open this file. Try again in a moment."}
      </div>
    );
  } else if (data.content !== null) {
    body = EDITABLE.has(kind) ? (
      <CloudTextEditor
        cloudRef={props.cloudRef}
        path={props.path}
        content={data.content}
        fileId={data.id}
        version={data.version || (props.version ?? "")}
      />
    ) : isPage && !showsCode ? (
      <HtmlFileFrame
        name={name}
        environmentId={undefined}
        path={undefined}
        content={data.content}
        fallbackSrcDoc={wrapHtmlForPreview(data.content)}
      />
    ) : kind === "markdown" ? (
      <div className="mx-auto max-w-3xl px-6 py-5">
        <MarkdownDocument markdown={data.content} />
      </div>
    ) : (
      <pre className="min-w-0 px-4 py-3 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap">
        {data.content}
      </pre>
    );
  } else if (data.url && kind === "image") {
    body = (
      <div className="flex h-full items-center justify-center p-4">
        <img src={data.url} alt={name} className="max-h-full max-w-full object-contain" />
      </div>
    );
  } else if (data.url && kind === "pdf") {
    body = (
      <object data={data.url} type="application/pdf" aria-label={name} className="h-full w-full" />
    );
  } else {
    body = (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-sm text-muted-foreground">
        <div>{data.size > 0 ? formatFileSize(data.size) : name}</div>
        <Button size="sm" variant="outline" onClick={download}>
          <DownloadIcon />
          Download
        </Button>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="files2-cloud-file">
      <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border px-4">
        <div className="min-w-0 flex-1 truncate text-sm font-medium">{name}</div>
        <div className="flex shrink-0 items-center gap-1.5">
          <CloudSavePill docId={cloudDocId(props.cloudRef, props.path)} />
          {isPage ? (
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={showsCode ? "Preview only" : "Show source"}
              title={showsCode ? "Preview only" : "Source"}
              onClick={() => setCodeOf(showsCode ? null : props.path)}
            >
              {showsCode ? <EyeIcon /> : <CodeXmlIcon />}
            </Button>
          ) : null}
          {data ? (
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Download"
              title="Download"
              onClick={download}
            >
              <DownloadIcon />
            </Button>
          ) : null}
          {props.onClose ? (
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Close"
              title="Close (Esc)"
              onClick={props.onClose}
            >
              <XIcon />
            </Button>
          ) : null}
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-auto">{body}</div>
    </div>
  );
}
