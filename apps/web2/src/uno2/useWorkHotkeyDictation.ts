/**
 * Lets a bot composer follow the desktop hotkey gesture while Uno Work is
 * focused: start listening, stop and send, cancel, or just take focus.
 *
 * Signals arrive through `workDictationStore`, so a composer that mounts right
 * after navigating to the bot's chat still picks up the "start".
 *
 * @module uno2/useWorkHotkeyDictation
 */
import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";

import { liveDocumentHasFocus } from "../documentBuffer/liveDocumentEditor";
import type { DictationState } from "../hooks/useDictation";
import {
  isWorkDictationSignalFor,
  type WorkDictationSignal,
  workDictationStore,
} from "./workHotkeys";

export function useWorkHotkeyDictation(input: {
  readonly botId: string | undefined;
  readonly dictationState: DictationState;
  readonly startDictation: () => Promise<void>;
  readonly stopDictation: () => void;
  readonly cancelDictation: () => void;
  readonly focusComposer: () => void;
  /** A hotkey take began, or the second key joined it: does it see the screen and the camera? */
  readonly onEyes: (signal: "start" | "add-screen") => void;
}): {
  /** True once per hotkey "send": the transcript that lands next should be sent. */
  readonly takeAutoSend: () => boolean;
} {
  const latest = useRef(input);
  latest.current = input;
  const handledSeqRef = useRef(0);
  const hotkeyTakeRef = useRef(false);
  const autoSendRef = useRef(false);
  const signal = useSyncExternalStore(
    workDictationStore.subscribe,
    workDictationStore.get,
    () => null,
  );

  const handle = useCallback((next: WorkDictationSignal | null) => {
    const current = latest.current;
    if (!isWorkDictationSignalFor(next, current.botId, handledSeqRef.current, Date.now())) return;
    handledSeqRef.current = next.seq;
    switch (next.action) {
      case "start":
      case "retarget":
        // The document on screen has the cursor: dictation goes there (DocumentDictationHost).
        if (liveDocumentHasFocus()) return;
        current.focusComposer();
        autoSendRef.current = false;
        if (current.dictationState === "idle") {
          hotkeyTakeRef.current = true;
          current.onEyes("start");
          void current.startDictation();
        }
        return;
      case "add-screen":
        if (hotkeyTakeRef.current) current.onEyes("add-screen");
        return;
      case "focus":
        current.focusComposer();
        return;
      case "send":
        if (current.dictationState === "recording" || hotkeyTakeRef.current) {
          autoSendRef.current = true;
          current.stopDictation();
        }
        return;
      case "cancel":
        autoSendRef.current = false;
        hotkeyTakeRef.current = false;
        current.cancelDictation();
        return;
      case "hands-free":
        return;
    }
  }, []);

  // Also runs on mount: the chat may have opened because of this very signal.
  useEffect(() => {
    handle(signal);
  }, [handle, signal]);

  // The take ended here (Enter, mic button, Esc): tell the desktop shell the gesture is over.
  const previousStateRef = useRef(input.dictationState);
  useEffect(() => {
    const previous = previousStateRef.current;
    previousStateRef.current = input.dictationState;
    if (previous === "recording" && input.dictationState !== "recording" && hotkeyTakeRef.current) {
      hotkeyTakeRef.current = false;
      void window.desktopBridge?.summon?.setListening?.(false);
    }
  }, [input.dictationState]);

  // Esc cancels a hotkey take.
  useEffect(() => {
    if (input.dictationState !== "recording") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !hotkeyTakeRef.current) return;
      event.preventDefault();
      autoSendRef.current = false;
      latest.current.cancelDictation();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [input.dictationState]);

  const takeAutoSend = useCallback(() => {
    const value = autoSendRef.current;
    autoSendRef.current = false;
    return value;
  }, []);

  return { takeAutoSend };
}
