/**
 * One drawing in the chat: its name, its versions to turn back through, and the
 * picture. A new version is made ready behind the one on screen and takes its
 * place without a flash; one that can't be drawn leaves the last good one there
 * and says so.
 *
 * @module components/uno2/BotSketch
 */
import { ChevronLeftIcon, ChevronRightIcon, Maximize2Icon, PanelRightIcon } from "lucide-react";
import {
  type ReactNode,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

import { cn } from "../../lib/utils";
import {
  layerReady,
  layersFor,
  layersSettled,
  type Sketch,
  type SketchLayer,
  type SketchVersion,
  type VersionChoice,
  versionToShow,
} from "../../uno2/botSketches";
import { ExpandedImageDialog } from "../chat/ExpandedImageDialog";
import { HtmlRenderDialog } from "../chat/HtmlRenderDialog";
import { Button } from "../ui/button";
import type { BotPromptSender } from "./BotCards";
import { BotDrawing, type Drawn } from "./BotDrawings";
import { botPageDocument } from "./botPage";

/** As long as `duration-200` below. */
const FADE_MS = 200;
const NONE: ReadonlySet<string> = new Set();

/** One version on its sheet. It tells how tall it is, for the frame to follow. */
function Sheet(props: {
  readonly phase: SketchLayer["phase"];
  readonly onHeight: (height: number) => void;
  readonly children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const tell = useEffectEvent(() => {
    if (ref.current) props.onHeight(ref.current.offsetHeight);
  });
  useLayoutEffect(() => {
    tell();
    if (!ref.current || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => tell());
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  const shown = props.phase === "shown";
  return (
    <div
      ref={ref}
      data-phase={props.phase}
      inert={!shown}
      className={cn(
        "transition-opacity duration-200 motion-reduce:transition-none",
        shown ? "relative" : "pointer-events-none absolute inset-x-0 top-0 opacity-0",
      )}
    >
      {props.children}
    </div>
  );
}

function VersionPager(props: {
  readonly sketch: Sketch;
  readonly shown: SketchVersion;
  readonly onPick: (number: number) => void;
}) {
  const { versions } = props.sketch;
  const at = versions.findIndex((version) => version.number === props.shown.number);
  const turn = (step: number) => {
    const next = versions[at + step];
    if (next) props.onPick(next.number);
  };
  // Not `disabled` at the ends: the button in use would lose the keyboard.
  const edge = "aria-disabled:cursor-default aria-disabled:opacity-40";
  return (
    <div role="group" aria-label="Versions" className="flex shrink-0 items-center">
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label="Earlier version"
        title="Earlier version"
        aria-disabled={at <= 0}
        className={edge}
        onClick={() => turn(-1)}
      >
        <ChevronLeftIcon />
      </Button>
      <span
        aria-live="polite"
        className="min-w-11 text-center text-xs text-muted-foreground tabular-nums"
      >
        {props.shown.number} of {versions.at(-1)?.number}
      </span>
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label="Later version"
        title="Later version"
        aria-disabled={at >= versions.length - 1}
        className={edge}
        onClick={() => turn(1)}
      >
        <ChevronRightIcon />
      </Button>
    </div>
  );
}

export interface LastSeen {
  readonly version: SketchVersion;
  readonly height: number;
}

export function BotSketch(props: {
  readonly sketch: Sketch;
  /** The version the person has turned to; undefined: they follow the last one. */
  readonly choice: VersionChoice | undefined;
  /** The bot is drawing the next version now. */
  readonly redrawing: boolean;
  /** What was on screen where the drawing stood before it came here. */
  readonly last: LastSeen | undefined;
  readonly onSeen: (seen: LastSeen) => void;
  readonly onPick: (number: number | null) => void;
  readonly onSendPrompt?: BotPromptSender | undefined;
  readonly onOpenDoc?: ((docId: string) => void) | undefined;
}) {
  const { sketch, choice } = props;
  const [failed, setFailed] = useState(NONE);
  const asked = choice && sketch.versions.find((version) => version.number === choice.number);
  const wanted = asked ?? versionToShow(sketch, failed);

  const [layers, setLayers] = useState<readonly SketchLayer[]>(() => [
    { version: wanted, phase: "shown", before: props.last?.version ?? null },
  ]);
  const next = layersFor(layers, wanted);
  if (next !== layers) setLayers(next);
  const leaving = layers.some((layer) => layer.phase === "going");
  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(() => setLayers(layersSettled), FADE_MS);
    return () => clearTimeout(timer);
  }, [leaving, layers]);

  // Once a diagram has needed the margins of the chat, the drawing keeps them:
  // its versions are turned through in a frame of one size.
  const [wide, setWide] = useState(false);
  const done = (version: SketchVersion, drawn: Drawn) => {
    if (drawn.cramped) setWide(true);
    if (!drawn.ok) {
      const without = new Set([...failed, version.id]);
      setFailed((before) => new Set([...before, version.id]));
      // There is a good one to keep on screen, and nobody has asked for this one.
      if (!asked && versionToShow(sketch, without).id !== version.id) return;
    }
    setLayers((before) => layerReady(before, version.id));
  };

  const [heights, setHeights] = useState<ReadonlyMap<string, number>>(new Map());
  const shown = layers.find((layer) => layer.phase === "shown")?.version ?? wanted;
  const height = heights.get(shown.id);
  // While the versions are turned through, the frame gets no lower: the arrows
  // stay under the pointer. It takes its own height again when the mouse leaves.
  const [turning, setTurning] = useState(false);
  const frame = turning ? Math.max(...heights.values()) : height;
  const pick = (number: number | null) => {
    setTurning(true);
    props.onPick(number);
  };
  const tellSeen = useEffectEvent((seen: LastSeen) => props.onSeen(seen));
  useEffect(() => {
    if (height) tellSeen({ version: shown, height });
  }, [shown, height]);

  const canvasRef = useRef<HTMLDivElement>(null);
  const [picture, setPicture] = useState<string | null>(null);
  const [fullPage, setFullPage] = useState(false);
  const { drawing } = shown;
  const docId = drawing?.kind === "page" ? drawing.block.open_in_panel_doc_id : undefined;
  const expand = () => {
    if (drawing?.kind === "page") return setFullPage(true);
    // The diagram makes a picture of itself when it is pressed.
    canvasRef.current
      ?.querySelector<HTMLButtonElement>('[data-phase="shown"] [data-markdown-mermaid] button')
      ?.click();
  };

  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const { onSendPrompt } = props;
  const send = onSendPrompt
    ? async (text: string) => {
        if (sendingRef.current) return;
        sendingRef.current = true;
        setSending(true);
        try {
          await onSendPrompt(
            text,
            drawing?.kind === "page" ? { block_id: drawing.block.id } : undefined,
          );
        } catch {
          // `onSendPrompt` has told the person already.
        } finally {
          sendingRef.current = false;
          setSending(false);
        }
      }
    : undefined;

  const isNews = choice !== undefined && choice.newest !== sketch.current.id;
  const status = sending ? "Sending…" : props.redrawing ? "Redrawing…" : null;
  const missed = !asked && wanted.id !== sketch.current.id ? sketch.current : null;

  return (
    <div
      className={cn(
        "overflow-hidden rounded-xl border border-border bg-card",
        wide && "@[60rem]/bot-stream:-mx-24",
      )}
      onPointerLeave={(event) => {
        if (event.pointerType === "mouse") setTurning(false);
      }}
    >
      <div className="flex min-h-10 items-center gap-1 border-b border-border py-1.5 pr-2 pl-3.5">
        <p className="mr-1 min-w-0 flex-1 truncate text-sm font-medium text-foreground">
          {wanted.title}
        </p>
        {status ? (
          <span role="status" className="shrink-0 px-1 text-xs text-muted-foreground">
            {status}
          </span>
        ) : null}
        {isNews ? (
          <Button size="xs" variant="outline" onClick={() => pick(null)}>
            New version
          </Button>
        ) : null}
        {sketch.versions.length > 1 ? (
          <VersionPager sketch={sketch} shown={wanted} onPick={pick} />
        ) : null}
        {docId && props.onOpenDoc ? (
          <Button
            size="xs"
            variant="ghost"
            aria-label="Open in panel"
            title="Open in panel"
            onClick={() => props.onOpenDoc?.(docId)}
          >
            <PanelRightIcon />
            <span className="hidden @lg/bot-stream:inline">Open in panel</span>
          </Button>
        ) : null}
        {drawing?.kind === "page" || (drawing?.kind === "diagram" && !failed.has(shown.id)) ? (
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="Expand"
            title="Expand"
            onClick={expand}
          >
            <Maximize2Icon />
          </Button>
        ) : null}
      </div>
      <div
        ref={canvasRef}
        className={cn(
          "relative overflow-hidden transition-[height,opacity] duration-200 motion-reduce:transition-none",
          props.redrawing && "opacity-60",
        )}
        style={{ height: frame }}
      >
        {layers.map(({ version, phase, before }) => (
          <Sheet
            key={version.id}
            phase={phase}
            onHeight={(tall) =>
              setHeights((known) =>
                known.get(version.id) === tall ? known : new Map(known).set(version.id, tall),
              )
            }
          >
            <BotDrawing
              version={version}
              before={before}
              lastHeight={props.last?.height ?? 0}
              onDone={(drawn) => done(version, drawn)}
              onExpand={setPicture}
              onSend={send}
            />
          </Sheet>
        ))}
      </div>
      {missed ? (
        <p
          role="status"
          className="border-t border-border px-3.5 py-2 text-xs text-muted-foreground"
        >
          Version {missed.number} couldn't be drawn
        </p>
      ) : null}
      {fullPage && drawing?.kind === "page" ? (
        <HtmlRenderDialog
          html={botPageDocument(drawing.block.html)}
          title={shown.title}
          onClose={() => setFullPage(false)}
          {...(send ? { onSend: send } : {})}
        />
      ) : null}
      {picture
        ? createPortal(
            <ExpandedImageDialog
              preview={{ images: [{ src: picture, name: shown.title }], index: 0 }}
              onClose={() => setPicture(null)}
            />,
            document.body,
          )
        : null}
    </div>
  );
}
