/**
 * A task's result opened inside its page: a web page as it is, a stored file
 * as text, table or document. The way back and the decision stay around it
 * (`TaskPage`), so nobody has to look for the task again.
 *
 * @module components/uno2/TaskResultView
 */
import { useQuery } from "@tanstack/react-query";
import { lazy, Suspense } from "react";

import { loadBotArtifactFile } from "../../uno2/botArtifactImage";
import { CodeFileView } from "../preview/CodeFileView";
import { HtmlBody, MarkdownBody, PanelAppFrame, SvgBody } from "../preview/PreviewBodyRenderers";
import {
  detectFileKind,
  type PreviewFile,
  type PreviewFileKind,
} from "../preview/PreviewPaneContext";
import { Spinner } from "../ui/spinner";

const LazyTable = lazy(() =>
  import("../preview/TableEditor").then((mod) => ({ default: mod.CsvNativeTableEditor })),
);

export interface TaskResultItem {
  readonly kind: "page" | "file";
  readonly url: string;
  readonly name: string;
  /** The file's own name, with its ending. */
  readonly fileName: string;
}

const SHOWN_KINDS: ReadonlySet<PreviewFileKind> = new Set<PreviewFileKind>([
  "md",
  "csv",
  "json",
  "text",
  "html",
  "svg",
]);

/** Files that can be read here; the rest (a PDF, a spreadsheet) are saved to the computer. */
export function canReadHere(fileName: string): boolean {
  return SHOWN_KINDS.has(detectFileKind(fileName));
}

function Centered(props: { readonly children: React.ReactNode }) {
  return (
    <div className="flex h-full items-center justify-center px-6 text-center text-[0.8125rem] text-muted-foreground">
      {props.children}
    </div>
  );
}

function FileBody(props: { readonly item: TaskResultItem }) {
  const { url, fileName } = props.item;
  const text = useQuery({
    queryKey: ["uno2", "bot-file-text", url],
    queryFn: async () => (await loadBotArtifactFile(url)).text(),
    staleTime: 60_000,
    retry: 1,
  });
  if (text.isError) return <Centered>Couldn't open this file. Go back and try again.</Centered>;
  if (text.data === undefined) {
    return (
      <Centered>
        <Spinner className="size-5" />
      </Centered>
    );
  }
  const kind = detectFileKind(fileName);
  const file: PreviewFile = { id: `task-result:${url}`, name: fileName, kind, content: text.data };
  switch (kind) {
    case "md":
      return <MarkdownBody file={file} content={text.data} />;
    case "html":
      return <HtmlBody file={file} />;
    case "svg":
      return <SvgBody file={file} content={text.data} />;
    case "csv":
      return (
        <Suspense fallback={null}>
          <LazyTable
            key={url}
            file={file}
            effectiveEnvironmentId={null}
            initialContent={text.data}
          />
        </Suspense>
      );
    default:
      return <CodeFileView fileId={file.id} fileName={fileName} content={text.data} />;
  }
}

export function TaskResultView(props: { readonly item: TaskResultItem }) {
  const { item } = props;
  return (
    <div className="min-h-0 flex-1 overflow-auto bg-background" data-testid="task-result-view">
      {item.kind === "page" ? (
        <PanelAppFrame url={item.url} name={item.name} icon={null} environmentId={null} />
      ) : (
        <FileBody item={item} />
      )}
    </div>
  );
}
