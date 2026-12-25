/**
 * What the person is busy with in the right panel, so the bot doesn't push
 * something else over it: when they last pressed, scrolled or wrote there.
 * Nothing on the screen is drawn from this.
 *
 * @module components/uno2/tasks/panelAttention
 */

interface PanelAttention {
  /** The last press, scroll or key in the panel, or the person opening a tab. */
  touchMs: number | null;
  /** The last key in any box on the screen. */
  keyMs: number | null;
  /** The pointer is over a page of its own: its presses and scrolls don't reach us. */
  overFrame: boolean;
  /** What the bot itself put on top last: its coming is no touch of the person's. */
  byBot: string | null;
}

export const panelAttention: PanelAttention = {
  touchMs: null,
  keyMs: null,
  overFrame: false,
  byBot: null,
};

export function notePanelTouch(): void {
  panelAttention.touchMs = Date.now();
}

/** The last touch, counting a page that is being read inside its own frame. */
export function lastPanelTouch(nowMs: number): number | null {
  const frame = typeof document !== "undefined" && document.hasFocus() && panelAttention.overFrame;
  return frame ? nowMs : panelAttention.touchMs;
}

const isFrame = (target: EventTarget | null) => target instanceof HTMLIFrameElement;

/** Handlers for the whole panel, all of them on the way down: no body can swallow them. */
export const PANEL_ATTENTION_HANDLERS = {
  onPointerDownCapture: notePanelTouch,
  onWheelCapture: notePanelTouch,
  onTouchMoveCapture: notePanelTouch,
  onKeyDownCapture: notePanelTouch,
  onPointerOverCapture: (event: { readonly target: EventTarget }) => {
    panelAttention.overFrame = isFrame(event.target);
    if (panelAttention.overFrame) notePanelTouch();
  },
  onPointerLeave: () => {
    if (panelAttention.overFrame) notePanelTouch();
    panelAttention.overFrame = false;
  },
} as const;

/** The words in the box that holds the cursor, "" when there is none. */
function wordsAtCursor(): string {
  if (typeof document === "undefined") return "";
  const box = document.activeElement;
  if (box instanceof HTMLTextAreaElement) return box.value;
  if (box instanceof HTMLInputElement) {
    return /^(?:text|search|url|email|tel|number|)$/.test(box.type) ? box.value : "";
  }
  return box instanceof HTMLElement && box.isContentEditable ? (box.textContent ?? "") : "";
}

/** A box with words in it holds the cursor, in the panel or in the chat beside it. */
export function isWriting(): boolean {
  return wordsAtCursor().trim() !== "";
}

/** Keys count wherever they are typed: a message to the bot is often about what is on the right. */
export function listenToKeys(): () => void {
  if (typeof window === "undefined") return () => undefined;
  const onInput = () => {
    panelAttention.keyMs = Date.now();
  };
  window.addEventListener("input", onInput, true);
  return () => window.removeEventListener("input", onInput, true);
}
