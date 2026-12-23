/**
 * Is the person being recorded right now: the screen, or their voice into a
 * text box. What was captured lives in this page until it is sent, so the page
 * must not reload meanwhile. The one answer for everything that restarts the
 * window by itself (an update, a new interface).
 */
import { useSyncExternalStore } from "react";

import { useScreenRecordingStore } from "./recordingStore";

const holds = new Set<symbol>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());

/** Something captured is still on its way (a microphone on, a recording being sent). Call the result when it's over. */
export function holdCapturing(): () => void {
  const hold = Symbol("capturing");
  holds.add(hold);
  changed();
  return () => {
    if (holds.delete(hold)) changed();
  };
}

/**
 * True from the start of a recording until it was sent or removed (its card
 * waits in the box and is only in this page), and while words are dictated,
 * recognized or kept for Retry.
 */
export function isCapturing(): boolean {
  const { session, items } = useScreenRecordingStore.getState();
  return holds.size > 0 || session.phase !== "idle" || Object.keys(items).length > 0;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const unsubscribe = useScreenRecordingStore.subscribe(listener);
  return () => {
    listeners.delete(listener);
    unsubscribe();
  };
}

export function useCapturing(): boolean {
  return useSyncExternalStore(subscribe, isCapturing, () => false);
}
