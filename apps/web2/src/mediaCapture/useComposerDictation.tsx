/**
 * Dictation in a composer: the words go into the box, the recording only waits
 * beside it (`heldVoice`). One quiet "Save voice" for all takes since the last
 * message; it leaves with them. A recording that never became words stays, with
 * Retry and Save, until the person decides.
 *
 * Shared by the chat's composer, a bot's and Home's.
 *
 * @module mediaCapture/useComposerDictation
 */
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";

import { DictationRetryChip } from "../components/chat/DictationRetry";
import { isDictationSupported, useDictation } from "../hooks/useDictation";
import {
  type HeldVoice,
  isSpare,
  NO_HELD_VOICE,
  saveHeldVoice,
  useHeldVoice,
  type VoiceSaveTarget,
} from "./heldVoice";
import { SaveVoiceButton } from "./SaveVoiceButton";
import { useVoiceRecordingStore } from "./voiceRecordingStore";

type DictationCallbacks = Omit<
  Parameters<typeof useDictation>[0],
  "onRecordedClip" | "onClipSettled" | "onTranscript"
>;

export interface ComposerDictationOptions extends DictationCallbacks {
  /** Whose recordings these are; null: no box yet, nothing is kept. */
  readonly box: string | null;
  /** The words in the box now: when they leave it, so do their recordings. */
  readonly text: string;
  readonly saveTo: VoiceSaveTarget | null;
  /** `false`: the phrase was a command and not a text, its recording is not kept. */
  readonly onTranscript: (
    ...args: Parameters<Parameters<typeof useDictation>[0]["onTranscript"]>
  ) => boolean | void;
}

export function useComposerDictation({
  box,
  text,
  saveTo,
  ...callbacks
}: ComposerDictationOptions): ReturnType<typeof useDictation> & {
  readonly held: ReadonlyArray<HeldVoice>;
  /** "Save voice", or Retry when a recording failed; null when there is nothing to offer. */
  readonly voiceControls: (options?: { readonly compact?: boolean | "narrow" }) => ReactNode;
} {
  const held = useHeldVoice((state) => (box ? state.boxes[box] : undefined)) ?? NO_HELD_VOICE;
  const boxRef = useRef(box);
  boxRef.current = box;
  /** The box the running take was started in: its recording stays with it. */
  const takeBoxRef = useRef<string | null>(null);
  const droppedRef = useRef(false);
  const goneRef = useRef(false);
  const saidRef = useRef<HeldVoice["clip"] | null>(null);
  const [retryBox, setRetryBox] = useState<string | null>(null);

  const dictation = useDictation({
    ...callbacks,
    onRecordedClip: (clip) => {
      if (droppedRef.current || !takeBoxRef.current) return;
      // Nobody waits for its words any more: it is found here on the way back.
      const heard = goneRef.current ? "failed" : "pending";
      useHeldVoice.getState().hold(takeBoxRef.current, clip, heard);
    },
    onClipSettled: (clip, outcome) => {
      saidRef.current = clip;
      // The person is in another box: the words have nowhere to go, the recording has them.
      const astray = goneRef.current || takeBoxRef.current !== boxRef.current;
      if (outcome === "failed") setRetryBox(takeBoxRef.current);
      useHeldVoice.getState().settle(clip, outcome === "words" && astray ? "failed" : outcome);
    },
    onTranscript: (words, captured) => {
      if (callbacks.onTranscript(words, captured) !== false) return;
      const said = saidRef.current;
      if (box) useHeldVoice.getState().drop(box, (item) => item.clip.blob === said?.blob);
    },
  });

  const { start: startTake, cancel: cancelTake, resend, retry, discardRetry } = dictation;
  const start = useCallback(async () => {
    droppedRef.current = false;
    takeBoxRef.current = boxRef.current;
    await startTake();
  }, [startTake]);
  const cancel = useCallback(() => {
    droppedRef.current = true;
    const taken = takeBoxRef.current;
    if (taken) useHeldVoice.getState().drop(taken, (item) => item.heard === "pending");
    cancelTake();
  }, [cancelTake]);

  useEffect(() => {
    goneRef.current = false;
    return () => {
      goneRef.current = true;
      const taken = takeBoxRef.current;
      if (!taken) return;
      for (const item of useHeldVoice.getState().boxes[taken] ?? []) {
        if (item.heard === "pending") useHeldVoice.getState().settle(item.clip, "failed");
      }
    };
  }, []);

  // Sent, set aside or erased: the words left the box, and their recordings go too. Told by
  // the box itself, so every way out of it counts. A finished take is known a moment before
  // its words are drawn, hence "had words" and not "is empty".
  const hadWords = useRef<{ box: string | null; words: boolean }>({ box: null, words: true });
  const empty = text.trim() === "";
  useEffect(() => {
    const before = hadWords.current;
    const left = empty && (before.box !== box || before.words);
    hadWords.current = { box, words: !empty };
    if (left && box) useHeldVoice.getState().drop(box, isSpare);
  }, [box, empty]);

  const failed = held.filter((item) => item.heard === "failed");
  // Saved, a failed recording can still be retried; sent or removed, there is nothing to retry.
  const savedHere = useVoiceRecordingStore((state) =>
    saveTo ? (state.items[saveTo.threadKey]?.length ?? 0) : 0,
  );
  const retryIsOver =
    dictation.canRetry && box !== null && retryBox === box && held.length === 0 && savedHere === 0;
  useEffect(() => {
    if (retryIsOver) discardRetry();
  }, [discardRetry, retryIsOver]);
  const canSave = saveTo?.environmentId != null;
  const save = () => {
    if (box && saveTo) saveHeldVoice(box, saveTo);
  };
  const voiceControls = (options?: { readonly compact?: boolean | "narrow" }) => {
    if (!isDictationSupported()) return null;
    if (failed.length > 0 || (dictation.canRetry && retryBox === box)) {
      if (dictation.state !== "idle") return null;
      return (
        <DictationRetryChip
          onRetry={() => {
            if (!failed[0]) return retry();
            droppedRef.current = false;
            takeBoxRef.current = box;
            resend(failed[0].clip);
          }}
          onSave={failed.length > 0 && canSave ? save : undefined}
          onDiscard={() => {
            if (box) useHeldVoice.getState().drop(box, (item) => item.heard === "failed");
            discardRetry();
          }}
        />
      );
    }
    if (!canSave || !held.some(isSpare)) return null;
    return (
      <SaveVoiceButton
        inProject={saveTo?.projectCwd != null}
        compact={options?.compact}
        onSave={save}
      />
    );
  };

  return { ...dictation, start, cancel, held, voiceControls };
}
