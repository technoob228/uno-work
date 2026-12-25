/**
 * A page in the chat has the focus only when the person gave it: by a press
 * inside or by Tab. A page that takes it by itself, as it opens or by a timer,
 * gives it back to where it was, so what the person types stays in their
 * message box.
 *
 * The browser tells the app only that the focus went into a frame, not why, so
 * the page is asked: a press is always told before the answer. Tab is seen here.
 *
 * @module components/chat/pageFocus
 */
import { HTML_RENDER_FOCUS_QUESTION } from "@t3tools/shared/htmlRender";

/** A page answers within a few milliseconds; a stuck one is not waited for longer. */
const ANSWERS_MS = 500;
/** The focus follows Tab, and a press, at once; this only allows for a busy computer. */
const FOLLOWS_MS = 500;

export interface PageFocus {
  /** What the page's frame says of its focus (`readHtmlRenderFocus`). */
  readonly heard: (what: "pressed" | "answered") => void;
  readonly stop: () => void;
}

const pages = new Set<Element>();
/** The page the person is in, until the focus is back in the app. */
let entered: Element | null = null;
/** The page that has the focus and was asked why. */
let asked: Element | null = null;
let press: { readonly page: Element; readonly at: number } | null = null;
let last: HTMLElement | null = null;
let tabAt = -Infinity;
let timer: ReturnType<typeof setTimeout> | undefined;

function settle(): void {
  clearTimeout(timer);
  asked = null;
}

function onFocusIn(event: FocusEvent): void {
  const target = event.target;
  if (!(target instanceof HTMLElement) || pages.has(target)) return;
  last = target;
  tabAt = -Infinity;
}

function onKeyDown(event: KeyboardEvent): void {
  tabAt = event.key === "Tab" ? performance.now() : -Infinity;
}

/** The focus is back in the app: the next page has to be entered anew. */
function onWindowFocus(): void {
  settle();
  entered = null;
  press = null;
}

function giveBack(): void {
  const page = asked;
  settle();
  if (!page || document.activeElement !== page) return;
  (page as HTMLElement).blur();
  // When nothing had it before, it belongs to the window alone.
  window.focus();
  if (last?.isConnected) last.focus({ preventScroll: true });
}

function ask(): void {
  const page = document.activeElement;
  if (!(page instanceof HTMLIFrameElement) || !pages.has(page) || entered === page) return;
  const now = performance.now();
  if ((press?.page === page && now - press.at < FOLLOWS_MS) || now - tabAt < FOLLOWS_MS) {
    entered = page;
    return;
  }
  asked = page;
  timer = setTimeout(giveBack, ANSWERS_MS);
  page.contentWindow?.postMessage(HTML_RENDER_FOCUS_QUESTION, "*");
}

/** After the event, not in it: the browser is still moving the focus then. */
function onWindowBlur(): void {
  settle();
  timer = setTimeout(ask, 0);
}

/** Watches this page's frame until `stop`. */
export function watchPageFocus(page: HTMLIFrameElement): PageFocus {
  if (pages.size === 0) {
    last = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    document.addEventListener("focusin", onFocusIn, true);
    document.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("focus", onWindowFocus);
    window.addEventListener("blur", onWindowBlur);
  }
  pages.add(page);
  return {
    heard: (what) => {
      if (what === "answered") {
        if (asked === page) giveBack();
        return;
      }
      press = { page, at: performance.now() };
      if (document.activeElement !== page) return;
      settle();
      entered = page;
    },
    stop: () => {
      pages.delete(page);
      if (asked === page) settle();
      if (entered === page) entered = null;
      if (press?.page === page) press = null;
      if (pages.size > 0) return;
      settle();
      document.removeEventListener("focusin", onFocusIn, true);
      document.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("focus", onWindowFocus);
      window.removeEventListener("blur", onWindowBlur);
      last = null;
    },
  };
}
