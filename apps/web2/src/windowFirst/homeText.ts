/**
 * What is typed in Home's box, kept while the window waits for the server ("window first").
 *
 * With this window people type before the server is there, and the page can start over under them
 * (it turned out to be another computer), or they look into Settings meanwhile. Kept for this
 * window only: two windows don't write over each other. Without "window first" nothing is kept.
 */
import { isWindowFirst } from "./hands";

const KEY = "uno:window-first:home-text";

/** Sent from Home and still waiting: not typed text any more, yet not to be lost either. */
let onItsWay: string | null = null;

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

/** For a box that opens: what was typed before. A message on its way isn't offered to send twice. */
export function keptHomeText(): string {
  if (!isWindowFirst()) return "";
  const text = read();
  return text === onItsWay ? "" : text;
}

export function keepHomeText(text: string): void {
  if (!isWindowFirst()) return;
  // An empty box opened meanwhile says nothing about the message on its way.
  if (!text && onItsWay !== null) return;
  write(text);
}

/** Start was pressed. Until the returned call the text is kept: a page that starts over has it. */
export function homeTextGoesOut(text: string): (sent: boolean) => void {
  if (!isWindowFirst()) return () => {};
  onItsWay = text;
  return (sent) => {
    onItsWay = null;
    if (sent && read() === text) write("");
  };
}
