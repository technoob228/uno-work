/**
 * The window of its own the desktop app gives the recording bar, so Pause,
 * Done and Discard are over every app and over full-screen ones. The page
 * draws the bar into it with a portal: the same state, the same buttons.
 *
 * The desktop side (apps/desktop/src/recordingBarWindow.ts) allows only this
 * name, keeps it on top and places it. Older desktop apps refuse it and a
 * browser has no such window: then the bar stays in the page.
 */
import { useEffect, useState } from "react";

import { isElectron } from "../env";

export const RECORDING_BAR_FRAME_NAME = "uno-recording-bar";

/** The app's look: its style sheets, theme class and theme variables. */
function copyLook(from: Document, to: Document): void {
  for (const node of from.querySelectorAll('link[rel="stylesheet"], style')) {
    const copy = to.importNode(node, true);
    if (node instanceof HTMLLinkElement) (copy as HTMLLinkElement).href = node.href;
    to.head.append(copy);
  }
  for (const { name, value } of from.documentElement.attributes) {
    to.documentElement.setAttribute(name, value);
  }
}

/** The page behind the bar is see-through, and never larger than the bar. */
const BARE_PAGE =
  "html,body{background:transparent!important;margin:0!important;overflow:hidden!important;width:max-content!important;min-width:0!important;height:auto!important;min-height:0!important}";

function openBarWindow(): Window | null {
  if (!isElectron || !window.desktopBridge?.fitRecordingBar) return null;
  try {
    const bar = window.open("about:blank", RECORDING_BAR_FRAME_NAME, "popup,width=320,height=48");
    if (!bar) return null;
    copyLook(document, bar.document);
    const bare = bar.document.createElement("style");
    bare.textContent = BARE_PAGE;
    bar.document.head.append(bare);
    bar.document.title = "Recording";
    return bar;
  } catch {
    return null;
  }
}

/** The bar's window while `wanted`; null: draw it in the page. */
export function useRecordingBarWindow(wanted: boolean): Window | null {
  const [bar, setBar] = useState<Window | null>(null);
  useEffect(() => {
    if (!wanted) return;
    const opened = openBarWindow();
    if (!opened) return;
    setBar(opened);
    // The window takes the bar's size, whatever it shows (zoom, "Discard?").
    const fit = () => {
      const { width, height } = opened.document.body.getBoundingClientRect();
      if (width > 0 && height > 0) void window.desktopBridge?.fitRecordingBar?.({ width, height });
    };
    // Its own observer: one of the page's sleeps while the page is behind other apps.
    const observer = new (opened as Window & typeof globalThis).ResizeObserver(fit);
    observer.observe(opened.document.body);
    // Gone without us (the system closed it): the bar is back in the page.
    const watch = setInterval(() => {
      if (opened.closed) setBar(null);
    }, 500);
    return () => {
      clearInterval(watch);
      observer.disconnect();
      setBar(null);
      opened.close();
    };
  }, [wanted]);
  return bar;
}
