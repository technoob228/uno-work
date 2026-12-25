/**
 * What a task made, shown whole: a stored file as text, table, picture or video,
 * a page as it is, the report. In the panel each has its own tab
 * (`tasks/TaskResultTab`); without a panel the task's page shows it in its place
 * (`TaskResultView`), with the way back around it.
 *
 * @module components/uno2/TaskResultView
 */
import { useQuery } from "@tanstack/react-query";
import { DownloadIcon } from "lucide-react";
import { lazy, type ReactNode, Suspense } from "react";

import {
  loadBotArtifactFile,
  resolveBotArtifactFetchUrl,
  useBotArtifactImageSrc,
} from "../../uno2/botArtifactImage";
import { getSharedFluidBotsClient } from "../../uno2/fluidBotsClient";
import {
  fileNameOf,
  reportSource,
  reportTitle,
  type TaskArtifact,
} from "../../uno2/taskWork.logic";
import type { BotTask } from "../../uno2/types";
import { useBotDoc } from "../../uno2/useUno2Data";
import { CodeFileView } from "../preview/CodeFileView";
import { HtmlBody, MarkdownBody, PanelAppFrame, SvgBody } from "../preview/PreviewBodyRenderers";
import { detectFileKind, type PreviewFile } from "../preview/PreviewPaneContext";
import { MemoizedScrollArea } from "../preview/previewScrollArea";
import { Spinner } from "../ui/spinner";
import { useFullTask } from "./tasks/fullTask";
import { saveArtifact, showsHere } from "./tasks/useOpenArtifact";
import { storedTextKey } from "./tasks/usePanelContext";
import { QuietButton } from "./uno2Layout";

const LazyTable = lazy(() =>
  import("../preview/TableEditor").then((mod) => ({ default: mod.CsvNativeTableEditor })),
);

/** Instead of a body: what is going on, and what can be done about it. */
export function ResultNote(props: {
  readonly children: ReactNode;
  readonly action?: { readonly label: string; readonly run: () => void };
}) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center text-[0.8125rem] text-muted-foreground">
      <p className="max-w-72">{props.children}</p>
      {props.action ? (
        <QuietButton onClick={props.action.run} data-testid="result-again">
          {props.action.label}
        </QuietButton>
      ) : null}
    </div>
  );
}

export function ResultLoading() {
  return (
    <div className="flex h-full items-center justify-center">
      <Spinner className="size-5 text-muted-foreground" />
    </div>
  );
}

function PictureBody(props: { readonly url: string; readonly name: string }) {
  const { src, error } = useBotArtifactImageSrc(props.url);
  if (error) return <LostFile url={props.url} name={props.name} />;
  return (
    <div className="h-full overflow-auto bg-muted/30 p-4">
      {src ? (
        <img
          src={src}
          alt={props.name}
          className="mx-auto max-w-full rounded-lg border border-border/70"
        />
      ) : null}
    </div>
  );
}

function VideoBody(props: { readonly url: string; readonly name: string }) {
  const { src, error } = useBotArtifactImageSrc(props.url);
  if (error) return <LostFile url={props.url} name={props.name} />;
  return (
    <div className="flex h-full items-center justify-center bg-muted/30 p-4">
      <video
        src={src ?? undefined}
        controls
        playsInline
        preload="metadata"
        aria-label={`Video: ${props.name}`}
        className="max-h-full max-w-full rounded-lg border border-border bg-muted"
      />
    </div>
  );
}

function LostFile(props: { readonly url: string; readonly name: string }) {
  return (
    <ResultNote action={{ label: "Save the file", run: () => saveArtifact(props.url, props.name) }}>
      Couldn't show this file.
    </ResultNote>
  );
}

function TextBody(props: { readonly url: string; readonly fileName: string }) {
  const { url, fileName } = props;
  const text = useQuery({
    queryKey: storedTextKey(url),
    queryFn: async () => (await loadBotArtifactFile(url)).text(),
    staleTime: 60_000,
    retry: 1,
  });
  if (text.isError && text.data === undefined) {
    return (
      <ResultNote action={{ label: "Try again", run: () => void text.refetch() }}>
        Couldn't open this file.
      </ResultNote>
    );
  }
  if (text.data === undefined) return <ResultLoading />;
  const kind = detectFileKind(fileName);
  const file: PreviewFile = { id: `task-result:${url}`, name: fileName, kind, content: text.data };
  switch (kind) {
    case "md":
      return (
        <MemoizedScrollArea fileId={file.id} className="h-full">
          <MarkdownBody file={file} content={text.data} />
        </MemoizedScrollArea>
      );
    case "html":
      return <HtmlBody file={file} />;
    case "svg":
      return <SvgBody file={file} content={text.data} />;
    case "csv":
      return (
        <Suspense fallback={<ResultLoading />}>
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

/** A file the bot service keeps. What can't be shown here is offered to save. */
export function StoredFileBody(props: { readonly url: string }) {
  const { url } = props;
  const fileName = fileNameOf(url);
  // Only the service's own files are read with its access.
  if (resolveBotArtifactFetchUrl(url, getSharedFluidBotsClient().getBaseUrl()) === null) {
    return <ResultNote>Couldn't open this file.</ResultNote>;
  }
  if (!showsHere(fileName)) {
    return (
      <ResultNote action={{ label: "Save the file", run: () => saveArtifact(url, fileName) }}>
        This kind of file opens in its own program.
      </ResultNote>
    );
  }
  const kind = detectFileKind(fileName);
  if (kind === "image") return <PictureBody url={url} name={fileName} />;
  if (/\.(?:mp4|webm|mov|m4v)$/i.test(fileName)) return <VideoBody url={url} name={fileName} />;
  return <TextBody url={url} fileName={fileName} />;
}

function PageBody(props: { readonly url: string; readonly name: string }) {
  return <PanelAppFrame url={props.url} name={props.name} icon={null} environmentId={null} />;
}

function DocBody(props: { readonly botId: string; readonly docId: string }) {
  const doc = useBotDoc(props.botId, props.docId);
  if (doc.isError && !doc.data) {
    return (
      <ResultNote action={{ label: "Try again", run: () => void doc.refetch() }}>
        Couldn't open this document.
      </ResultNote>
    );
  }
  if (!doc.data) return <ResultLoading />;
  const { id, title, kind, content } = doc.data;
  const file: PreviewFile = { id: `task-result:${id}`, name: title, kind: "md", content };
  if (kind === "html") return <HtmlBody file={file} />;
  return kind === "markdown" ? (
    <MemoizedScrollArea fileId={file.id} className="h-full">
      <MarkdownBody file={file} content={content} />
    </MemoizedScrollArea>
  ) : (
    <CodeFileView fileId={file.id} fileName={title} content={content} />
  );
}

/**
 * The report of a task, wherever it is kept. Its own words come only with the
 * whole task. `listed`: the task as the list has it.
 */
export function ReportBody(props: {
  readonly botId: string;
  readonly taskId: string;
  readonly listed: BotTask | undefined;
  readonly shown: boolean;
}) {
  const { botId, taskId, listed } = props;
  const { task, loading, failed, again } = useFullTask({ botId, taskId }, listed, props.shown);
  const source = task ? reportSource(task) : null;
  if (!source) {
    if (loading) return <ResultLoading />;
    return failed ? (
      <ResultNote action={{ label: "Try again", run: again }}>Couldn't load the report.</ResultNote>
    ) : (
      <ResultNote>There is no report on this task yet.</ResultNote>
    );
  }
  switch (source.type) {
    case "doc":
      return <DocBody botId={botId} docId={source.docId} />;
    case "page":
      return <PageBody url={source.url} name={listed ? reportTitle(listed) : "Report"} />;
    case "file":
      return <StoredFileBody url={source.url} />;
    default: {
      const id = `task-report:${taskId}`;
      return (
        <MemoizedScrollArea fileId={id} className="h-full">
          <MarkdownBody
            file={{ id, name: "Report", kind: "md", content: source.text }}
            content={source.text}
          />
        </MemoizedScrollArea>
      );
    }
  }
}

/** The same inside a task's page, where there are no tabs. */
export function TaskResultView(props: { readonly task: BotTask; readonly artifact: TaskArtifact }) {
  const { task, artifact } = props;
  const { target } = artifact;
  return (
    <div className="min-h-0 flex-1 overflow-hidden bg-background" data-testid="task-result-view">
      {target?.type === "page" ? (
        <PageBody url={target.url} name={artifact.title} />
      ) : target?.type === "file" ? (
        <StoredFileBody url={target.url} />
      ) : target?.type === "doc" ? (
        <DocBody botId={task.bot_id} docId={target.docId} />
      ) : (
        <ReportBody botId={task.bot_id} taskId={task.id} listed={task} shown />
      )}
    </div>
  );
}

/** Beside a file: saves it to where the person's downloads go. */
export function SaveFileAction(props: { readonly url: string }) {
  return (
    <button
      type="button"
      onClick={() => saveArtifact(props.url, fileNameOf(props.url))}
      aria-label="Save the file"
      title="Save the file"
      data-testid="result-save"
      // ui-primitives-ok: an icon in the thin bar above a file, like the panel's other bars
      className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
    >
      <DownloadIcon className="size-3.5" />
    </button>
  );
}
