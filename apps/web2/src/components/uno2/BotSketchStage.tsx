/**
 * The drawings of a conversation, each in one place. A new version is drawn
 * where the drawing stands while the person sees it there; when it has gone out
 * of sight, it comes down to the new answer. The other messages with a version
 * of it have one quiet line that leads to the drawing.
 *
 * @module components/uno2/BotSketchStage
 */
import { PenLineIcon } from "lucide-react";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import {
  growth,
  loneSketch,
  moveHome,
  pickVersion,
  redrawn,
  sameSketches,
  type Shelf,
  shelfWith,
  sketchesOf,
  sketchKey,
  type SketchVersion,
} from "../../uno2/botSketches";
import type { BotBlock, BotMessage } from "../../uno2/types";
import { distanceFromEnd } from "../chat/timelineFollow";
import { Button } from "../ui/button";
import type { BotPromptSender } from "./BotCards";
import { BotSketch, type LastSeen } from "./BotSketch";

interface Stage {
  readonly shelf: Shelf;
  /** The drawing the bot is at work on, by its key. */
  readonly redrawing: string | null;
  readonly pick: (key: string, number: number | null) => void;
  /** Turns the drawing to a version and brings it on screen. */
  readonly goTo: (key: string, number: number) => void;
  /** The element a drawing stands in, or null when it is gone. */
  readonly hold: (key: string, element: HTMLElement | null) => void;
  readonly seen: Map<string, LastSeen>;
}

const StageContext = createContext<Stage | null>(null);

/** How much of it is in the window of the chat, 0 to 1; once the chat has moved up by so many pixels. */
function inSight(element: HTMLElement, scroller: HTMLElement, movedUp = 0): number {
  const box = element.getBoundingClientRect();
  const view = scroller.getBoundingClientRect();
  const seen = Math.min(box.bottom - movedUp, view.bottom) - Math.max(box.top - movedUp, view.top);
  return Math.max(0, seen) / Math.max(1, Math.min(box.height, view.height));
}

/**
 * Whether the new version is drawn where the drawing stands. At the end of the
 * chat only when all of it will still be there once the answer has come.
 * Someone who reads further up, or has turned to an earlier version, never has
 * it taken from under their eyes.
 */
function staysPut(
  place: HTMLElement,
  scroller: HTMLElement,
  { follows, taller }: { readonly follows: boolean; readonly taller: number },
): boolean {
  if (follows) return inSight(place, scroller, distanceFromEnd(scroller) + taller) > 0.9;
  if (inSight(place, scroller) > 0) return true;
  // Taking it away from above would move the text being read, where the browser doesn't hold it.
  return (
    place.getBoundingClientRect().top < scroller.getBoundingClientRect().top &&
    !CSS.supports("overflow-anchor: auto")
  );
}

export function BotSketchStage(props: {
  readonly messages: readonly BotMessage[];
  readonly scroller: HTMLElement | null;
  /** The chat keeps its end in view, the person is not reading further up. */
  readonly isAtEnd: () => boolean;
  /** The person goes to a drawing somewhere in the chat: its end is let go. */
  readonly onLeaveEnd: () => void;
  readonly redrawing?: string | null | undefined;
  readonly children: ReactNode;
}) {
  const { messages, scroller } = props;
  const read = useMemo(() => sketchesOf(messages), [messages]);
  const [shelf, setShelf] = useState(() => shelfWith(read));
  if (read !== shelf.sketches && !sameSketches(read, shelf.sketches)) {
    setShelf(shelfWith(read, shelf));
  }

  const places = useRef(new Map<string, HTMLElement>());
  const [seen] = useState(() => new Map<string, LastSeen>());
  const settled = useRef(shelf.sketches);

  // Before the person sees the new answer: is the drawing in front of them?
  const atEnd = useEffectEvent(() => props.isAtEnd());
  useLayoutEffect(() => {
    const before = settled.current;
    settled.current = shelf.sketches;
    if (!scroller || before === shelf.sketches) return;
    const away = redrawn(before, shelf.sketches).filter((key) => {
      const place = places.current.get(key);
      const taller = growth(before.get(key)?.current, shelf.sketches.get(key)!.current);
      const follows = atEnd() && !shelf.picked.has(key);
      return !place || !staysPut(place, scroller, { follows, taller });
    });
    if (away.length > 0) setShelf((now) => moveHome(now, away));
  }, [scroller, shelf.picked, shelf.sketches]);

  const sentRef = useRef(0);
  useLayoutEffect(() => {
    sentRef.current = messages.filter((message) => message.sender === "user").length;
  }, [messages]);
  const { onLeaveEnd } = props;
  const pick = useCallback(
    (key: string, number: number | null) => {
      // The next version may be taller: it grows down, not up from under the pointer.
      onLeaveEnd();
      const sent = sentRef.current;
      setShelf((now) => pickVersion(now, key, number, sent));
    },
    [onLeaveEnd],
  );
  const hold = useCallback((key: string, element: HTMLElement | null) => {
    if (element) places.current.set(key, element);
    else places.current.delete(key);
  }, []);
  const bring = useEffectEvent((key: string) => {
    const place = places.current.get(key);
    if (!place || !scroller || inSight(place, scroller) > 0.99) return;
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    place.scrollIntoView({ block: "center", behavior: still ? "auto" : "smooth" });
  });
  const [asked, setAsked] = useState<{ readonly key: string } | null>(null);
  useLayoutEffect(() => {
    if (asked) bring(asked.key);
  }, [asked]);
  const goTo = useCallback(
    (key: string, number: number) => {
      pick(key, number);
      setAsked({ key });
    },
    [pick],
  );

  const redrawing = props.redrawing ?? null;
  const stage = useMemo(
    () => ({ shelf, redrawing, pick, goTo, hold, seen }),
    [shelf, redrawing, pick, goTo, hold, seen],
  );
  return <StageContext.Provider value={stage}>{props.children}</StageContext.Provider>;
}

/** This message has a version of a drawing that stands somewhere else in the chat. */
function SketchLine(props: { readonly version: SketchVersion; readonly onOpen: () => void }) {
  const { version } = props;
  return (
    <Button
      size="xs"
      variant="ghost"
      onClick={props.onOpen}
      data-testid="bot-sketch-line"
      className="-ml-2 max-w-full gap-2 self-start text-muted-foreground hover:text-foreground"
    >
      <PenLineIcon />
      <span className="min-w-0 truncate">{version.title}</span>
      <span className="-ml-1 shrink-0">· version {version.number}</span>
    </Button>
  );
}

/** Whether this chat keeps its drawings in one place; without it a block is drawn where it came. */
export function useHasSketchStage(): boolean {
  return useContext(StageContext) !== null;
}

interface PlaceProps {
  readonly block: BotBlock;
  readonly messageId: string;
  readonly onSendPrompt?: BotPromptSender | undefined;
  readonly onOpenDoc?: ((docId: string) => void) | undefined;
}

/** Away from the chat (a task's result): this one version, with nothing to turn to. */
function LoneSketch(props: PlaceProps) {
  const { block, messageId } = props;
  const sketch = useMemo(() => loneSketch(block, messageId), [block, messageId]);
  return (
    <section aria-label={sketch.current.title} data-testid="bot-sketch">
      <BotSketch
        sketch={sketch}
        choice={undefined}
        redrawing={false}
        last={undefined}
        onSeen={() => {}}
        onPick={() => {}}
        onSendPrompt={props.onSendPrompt}
        onOpenDoc={props.onOpenDoc}
      />
    </section>
  );
}

/** A block that is a version of a drawing: the drawing itself, or the line that leads to it. */
export function BotSketchPlace(props: PlaceProps) {
  const { block, messageId } = props;
  const stage = useContext(StageContext);
  const key = sketchKey(block, messageId);
  const sketch = key === null ? undefined : stage?.shelf.sketches.get(key);
  const hold = stage?.hold;
  const holdPlace = useCallback(
    (element: HTMLElement | null) => {
      if (!hold || key === null) return;
      hold(key, element);
      return () => hold(key, null);
    },
    [hold, key],
  );
  if (key === null) return null;
  if (!stage || !sketch) return <LoneSketch {...props} />;
  if (stage.shelf.homes.get(key) !== messageId) {
    const number = (block as { readonly card_version?: number }).card_version ?? 1;
    const version = sketch.versions.find((item) => item.number === number);
    return version ? (
      <SketchLine version={version} onOpen={() => stage.goTo(key, version.number)} />
    ) : null;
  }
  return (
    <section ref={holdPlace} aria-label={sketch.current.title} data-testid="bot-sketch">
      <BotSketch
        sketch={sketch}
        choice={stage.shelf.picked.get(key)}
        redrawing={stage.redrawing === key}
        last={stage.seen.get(key)}
        onSeen={(seen) => stage.seen.set(key, seen)}
        onPick={(number) => stage.pick(key, number)}
        onSendPrompt={props.onSendPrompt}
        onOpenDoc={props.onOpenDoc}
      />
    </section>
  );
}
