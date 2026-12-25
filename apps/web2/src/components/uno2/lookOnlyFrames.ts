/**
 * Pages that are only looked at never have the focus. A page can still get it,
 * say by a dialog that opens, and `inert` does not stop that: the person would go
 * on typing and the message box would stay empty. The focus goes straight back
 * to where it was, and a page that goes on taking it is stopped.
 *
 * @module components/uno2/lookOnlyFrames
 */

/** An honest page may put the cursor in a field of its own as it opens. */
const FORGIVEN = 3;

interface Watched {
  taken: number;
  readonly onInsists: () => void;
}

const frames = new Map<Element, Watched>();
let last: HTMLElement | null = null;

function remember(event: FocusEvent): void {
  if (event.target instanceof HTMLElement && !frames.has(event.target)) last = event.target;
}

function giveBack(): void {
  const frame = document.activeElement;
  const watched = frame ? frames.get(frame) : undefined;
  if (!watched) return;
  (frame as HTMLIFrameElement).blur();
  // When nothing had it before, it belongs to the window alone.
  window.focus();
  if (last?.isConnected) last.focus({ preventScroll: true });
  watched.taken += 1;
  if (watched.taken > FORGIVEN) watched.onInsists();
}

/** After the event, not in it: the browser is still moving the focus then. */
const onWindowBlur = () => setTimeout(giveBack, 0);

/** Keeps the focus out of this frame until the returned function is called. */
export function keepFocusOut(frame: HTMLIFrameElement, onInsists: () => void): () => void {
  if (frames.size === 0) {
    last = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    document.addEventListener("focusin", remember, true);
    window.addEventListener("blur", onWindowBlur);
  }
  frames.set(frame, { taken: 0, onInsists });
  return () => {
    frames.delete(frame);
    if (frames.size > 0) return;
    document.removeEventListener("focusin", remember, true);
    window.removeEventListener("blur", onWindowBlur);
    last = null;
  };
}
