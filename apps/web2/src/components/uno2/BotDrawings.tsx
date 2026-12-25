/**
 * What a bot draws in the chat: a page, a diagram, a table of figures. Each is
 * drawn out of sight first and tells when it can be looked at, so that the
 * version before it stays on screen until then, or that it can't be drawn.
 *
 * @module components/uno2/BotDrawings
 */
import {
  Component,
  type CSSProperties,
  type ReactNode,
  Suspense,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { cn } from "../../lib/utils";
import {
  changedCells,
  figureColumns,
  type SketchTable,
  type SketchVersion,
} from "../../uno2/botSketches";
import type { BotHtmlBlock } from "../../uno2/types";
import { HtmlRenderDocument } from "../chat/HtmlRenderDocument";
import { MermaidDiagram } from "../chat/MermaidDiagram";
import { Button } from "../ui/button";
import { TableCellText, withContentKeys } from "./BotMessageContent";
import { botPageDocument, clampHtmlBlockHeight } from "./botPage";
import "./botSketch.css";

/** How a version came out: drawn, or not at all; `cramped`: it could do with more room. */
export interface Drawn {
  readonly ok: boolean;
  readonly cramped?: boolean;
}

/** A page that never says how tall it is has been drawn all the same. */
const SILENT_PAGE_MS = 2_000;

function PageDrawing(props: {
  readonly block: BotHtmlBlock;
  readonly title: string;
  readonly lastHeight: number;
  readonly onDone: (drawn: Drawn) => void;
  readonly onSend: ((text: string) => Promise<void>) | undefined;
}) {
  const { block } = props;
  const page = useMemo(() => botPageDocument(block.html), [block.html]);
  const [height, setHeight] = useState(() =>
    clampHtmlBlockHeight(props.lastHeight || block.height),
  );
  const done = useEffectEvent(() => props.onDone({ ok: true }));
  useEffect(() => {
    const timer = setTimeout(() => done(), SILENT_PAGE_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div style={{ height }}>
      <HtmlRenderDocument
        html={page}
        title={props.title}
        className="block size-full"
        onContentHeight={(next) => {
          setHeight(clampHtmlBlockHeight(next));
          props.onDone({ ok: true });
        }}
        {...(props.onSend ? { onSend: props.onSend } : {})}
      />
    </div>
  );
}

/** Made smaller than this, a diagram asks for more room (it never gets smaller than botSketch.css says). */
const COMFORTABLE = 0.85;

/**
 * Next to the diagram, inside of the same `Suspense`: it is there when the
 * diagram's code is. The renderer then puts either a picture or its complaint
 * into the box, at once or when the fonts have come.
 */
function DiagramCheck(props: {
  /** `width`: how wide the diagram is made for. */
  readonly onDone: (drawn: Drawn, width: number) => void;
}) {
  const markRef = useRef<HTMLElement>(null);
  const look = useEffectEvent((box: HTMLElement): boolean => {
    const picture = box.querySelector("[data-markdown-mermaid] svg.pele");
    if (!picture && !box.querySelector(".pele-error")) return false;
    const width = Number(picture?.getAttribute("width")) || 0;
    const room = picture?.closest("[data-markdown-mermaid]")?.clientWidth ?? width;
    props.onDone({ ok: Boolean(picture), cramped: width * COMFORTABLE > room }, width);
    return true;
  });
  useLayoutEffect(() => {
    // Not a ref of the box itself: that one is not set yet when its children are.
    const box = markRef.current?.parentElement;
    if (!box || look(box)) return;
    const observer = new MutationObserver(() => {
      if (look(box)) observer.disconnect();
    });
    observer.observe(box, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);
  return <i ref={markRef} hidden />;
}

/** A renderer that throws is a diagram that can't be drawn. */
class DiagramBoundary extends Component<
  { readonly onError: () => void; readonly children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override componentDidCatch() {
    this.props.onError();
  }
  override render() {
    return this.state.failed ? null : this.props.children;
  }
}

function DiagramDrawing(props: {
  readonly source: string;
  readonly lastHeight: number;
  readonly onDone: (drawn: Drawn) => void;
  readonly onExpand: (imageUrl: string) => void;
}) {
  const [broken, setBroken] = useState(false);
  const [made, setMade] = useState(0);
  const done = (drawn: Drawn, width = 0) => {
    if (!drawn.ok) setBroken(true);
    setMade(width);
    props.onDone(drawn);
  };
  if (broken) return <NotDrawn code={props.source} />;
  return (
    <div className="bot-diagram p-4" style={{ "--made-for": `${made}px` } as CSSProperties}>
      <DiagramBoundary onError={() => done({ ok: false })}>
        <Suspense
          fallback={<div aria-hidden style={{ height: Math.max(120, props.lastHeight - 32) }} />}
        >
          <MermaidDiagram source={props.source} onExpand={props.onExpand} />
          <DiagramCheck onDone={done} />
        </Suspense>
      </DiagramBoundary>
    </div>
  );
}

const NO_CHANGES: ReadonlySet<string> = new Set();

function TableDrawing(props: {
  readonly table: SketchTable;
  /** The table that stood here before: what differs from it is marked for a moment. */
  readonly before: SketchTable | null;
  readonly title: string;
  readonly onDone: (drawn: Drawn) => void;
}) {
  const { table, before } = props;
  const figures = figureColumns(table);
  const changed = before ? changedCells(before, table) : NO_CHANGES;
  const done = useEffectEvent(() => props.onDone({ ok: true }));
  useLayoutEffect(() => done(), []);
  const headed = table.columns.some((column) => column.trim());
  return (
    <div className="overflow-x-auto">
      <table className="bot-figures w-full text-sm" aria-label={props.title}>
        {headed ? (
          <thead>
            <tr>
              {withContentKeys(table.columns, (column) => column).map(
                ({ key, item: column }, index) => (
                  <th key={key} scope="col" className={cn(figures[index] && "text-right")}>
                    <TableCellText text={column} />
                  </th>
                ),
              )}
            </tr>
          </thead>
        ) : null}
        <tbody>
          {withContentKeys(table.rows, (row) => row[0] ?? "").map(({ key, item: row }, r) => (
            <tr key={key}>
              {withContentKeys(row, (_cell) => "cell").map(({ key: cellKey, item: cell }, c) => (
                <td
                  key={cellKey}
                  data-changed={changed.has(`${r}:${c}`) || undefined}
                  className={cn(figures[c] && "text-right whitespace-nowrap tabular-nums")}
                >
                  <TableCellText text={cell} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Instead of a drawing: in plain words, and the code of it for who wants to see. */
function NotDrawn(props: { readonly code?: string; readonly onDone?: (drawn: Drawn) => void }) {
  const { code } = props;
  const [open, setOpen] = useState(false);
  const done = useEffectEvent(() => props.onDone?.({ ok: false }));
  useLayoutEffect(() => done(), []);
  return (
    <div className="px-4 py-6 text-sm text-muted-foreground">
      <p className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-center">
        {code ? "This drawing didn't come out" : "This drawing can't be shown here"}
        {code ? (
          <Button size="xs" variant="outline" onClick={() => setOpen((value) => !value)}>
            {open ? "Hide code" : "Show code"}
          </Button>
        ) : null}
      </p>
      {open ? (
        <pre className="mt-4 max-h-72 overflow-auto rounded-lg bg-muted p-3 font-mono text-xs whitespace-pre-wrap text-foreground">
          {code}
        </pre>
      ) : null}
    </div>
  );
}

export function BotDrawing(props: {
  readonly version: SketchVersion;
  /** What stood in its place. */
  readonly before: SketchVersion | null;
  /** How tall the drawing was the last time: it takes as much room while it loads. */
  readonly lastHeight: number;
  /** Once it can be looked at, or it turns out that it can't be. */
  readonly onDone: (drawn: Drawn) => void;
  readonly onExpand: (imageUrl: string) => void;
  readonly onSend: ((text: string) => Promise<void>) | undefined;
}) {
  const { version, before, onDone, lastHeight } = props;
  const { drawing, title } = version;
  switch (drawing?.kind) {
    case "page":
      return (
        <PageDrawing
          block={drawing.block}
          title={title}
          lastHeight={lastHeight}
          onDone={onDone}
          onSend={props.onSend}
        />
      );
    case "diagram":
      return (
        <DiagramDrawing
          source={drawing.source}
          lastHeight={lastHeight}
          onDone={onDone}
          onExpand={props.onExpand}
        />
      );
    case "table":
      return (
        <TableDrawing
          table={drawing.table}
          before={before?.drawing?.kind === "table" ? before.drawing.table : null}
          title={title}
          onDone={onDone}
        />
      );
    case undefined:
      return <NotDrawn onDone={onDone} />;
  }
}
