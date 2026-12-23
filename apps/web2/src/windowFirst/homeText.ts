/**
 * What is typed in Home's box, kept while the window waits for the server ("window first").
 *
 * With this window people type before the server is there, and the page can start over under them
 * (it turned out to be another computer), or they look into Settings meanwhile. Kept for this
 * window only: two windows don't write over each other. Without "window first" nothing is kept.
 *
 * A message on its way is still Home's: whoever comes back sees it there, waiting. An empty box
 * would take a second message, and both would land in the same new chat, one over the other.
 */
import { useEffect } from "react";
import { create } from "zustand";

import { isWindowFirst } from "./hands";

const KEY = "uno:window-first:home-text";

interface HomeTextStore {
  /** Start was pressed and the message is not out yet. */
  readonly onItsWay: string | null;
  /** The last one that went out; a new object each time. */
  readonly wentOut: { readonly text: string } | null;
}

export const useHomeTextStore = create<HomeTextStore>()(() => ({ onItsWay: null, wentOut: null }));

const read = (): string => {
  try {
    return sessionStorage.getItem(KEY) ?? "";
  } catch {
    return "";
  }
};

const write = (text: string): void => {
  try {
    if (text) sessionStorage.setItem(KEY, text);
    else sessionStorage.removeItem(KEY);
  } catch {
    // No storage: the text lives as long as the box does, as without "window first".
  }
};

/** For a box that opens: what was typed before, also when it is on its way. */
export const keptHomeText = (): string => (isWindowFirst() ? read() : "");

export function keepHomeText(text: string): void {
  if (isWindowFirst()) write(text);
}

/** Start was pressed. The returned call says how it ended; until then the text is kept. */
export function homeTextGoesOut(text: string): (sent: boolean) => void {
  if (!isWindowFirst()) return () => {};
  useHomeTextStore.setState({ onItsWay: text });
  return (sent) => {
    if (sent && read() === text) write("");
    useHomeTextStore.setState(sent ? { onItsWay: null, wentOut: { text } } : { onItsWay: null });
  };
}

/** Whether a message from Home is on its way; `onSent` hears that it went out. */
export function useHomeTextOnItsWay(onSent: (text: string) => void): boolean {
  useEffect(
    () =>
      useHomeTextStore.subscribe((now, before) => {
        if (now.wentOut && now.wentOut !== before.wentOut) onSent(now.wentOut.text);
      }),
    [onSent],
  );
  return useHomeTextStore((store) => store.onItsWay !== null);
}
