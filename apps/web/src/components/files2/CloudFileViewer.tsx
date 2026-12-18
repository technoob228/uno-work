/**
 * Files 2.0 — a file of a project in the account's cloud, open on the right.
 * No computer is involved: text comes inline from the console, pictures and
 * PDFs by a signed link that opens in the browser, anything else downloads.
 *
 * @module components/files2/CloudFileViewer
 */
import { useQuery } from "@tanstack/react-query";
import { DownloadIcon, Loader2Icon, XIcon } from "lucide-react";
import type { ReactNode } from "react";

import { fileKindOf, formatFileSize } from "../files/fileTypes";
import { MarkdownDocument } from "../files/openers/textOpeners";
import { Button } from "../ui/button";
import { cloudFileQueryOptions } from "./useCloudProjects";

export function CloudFileViewer(props: {
  readonly cloudRef: string;
  /** From the project's top: "/docs/a.md". */
  readonly path: string;
  /** The version to read; null — the current one. */
  readonly version: string | null;
  readonly onClose: () => void;
  /** Editing in place (U2): replaces the read-only body for texts. */
  readonly editor?: ((content: string, fileId: string) => ReactNode) | undefined;
}) {
  const name = props.path.slice(props.path.lastIndexOf("/") + 1);
  const kind = fileKindOf(name);
  const file = useQuery(cloudFileQueryOptions(props.cloudRef, props.path, props.version));
  const data = file.data;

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
      <div className="flex h-full items-center justify-center text-muted-foreground">
        <Loader2Icon className="size-4 animate-spin" />
      </div>
    );
  } else if (!data) {
    body = (
      <div className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground">
        Couldn't open this file. Try again in a moment.
      </div>
    );
  } else if (data.content !== null) {
    body = props.editor ? (
      props.editor(data.content, data.id)
    ) : kind === "markdown" ? (
      <div className="mx-auto max-w-3xl px-6 py-5">
        <MarkdownDocument markdown={data.content} />
      </div>
    ) : (
      <pre className="min-w-0 px-4 py-3 font-mono text-xs leading-relaxed whitespace-pre-wrap">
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
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Close"
            title="Close (Esc)"
            onClick={props.onClose}
          >
            <XIcon />
          </Button>
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-auto">{body}</div>
    </div>
  );
}
